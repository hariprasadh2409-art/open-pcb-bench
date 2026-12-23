import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { PartRegistry } from './core/partRegistry.js';
import { validateWorkbenchNetlist } from './core/netlistValidator.js';
import { buildBoardAssembly, applyVisualMode } from './three/pcbMeshFactory.js';
import { WireRenderer } from './three/wireRenderer.js';
import { SimulationEngine } from './sim/simulationEngine.js';

const DEFAULT_CUSTOM_TEMPLATE = {
  id: 'custom-i2c-oled',
  name: 'Custom I2C OLED Module',
  subtitle: 'User Imported PCB · 3.3-5V',
  category: 'pcb',
  dimensionsMm: [30, 26, 1.6],
  pcbColor: '#0e4c6b',
  peripheral: {
    type: 'oled-i2c',
    requires: ['VCC', 'GND', 'SCL', 'SDA'],
  },
  hardware: [
    { type: 'oled-screen', label: '128x64 OLED', posMm: [0, -1.5], sizeMm: [24, 14, 2.2] },
  ],
  pins: [
    { id: 'GND', label: 'GND', role: 'GND', posMm: [-3.81, 10.5] },
    { id: 'VCC', label: 'VCC', role: 'PWR_IN', voltage: [3.0, 5.5], posMm: [-1.27, 10.5] },
    { id: 'SCL', label: 'SCL', role: 'I2C_SCL', maxV: 5.5, posMm: [1.27, 10.5] },
    { id: 'SDA', label: 'SDA', role: 'I2C_SDA', maxV: 5.5, posMm: [3.81, 10.5] },
  ],
};

// State
const registry = new PartRegistry();
const simEngine = new SimulationEngine();

/** @type {Map<string, ReturnType<typeof buildBoardAssembly>>} */
const boards = new Map();
/** @type {Array<{id: string, from: [string, string], to: [string, string]}>} */
let wires = [];
let validationResult = validateWorkbenchNetlist([], []);

let visualMode = 'blueprint';
let explodeFactor = 0;
let selectedBoardId = null;
let selectedWireId = null;
/** @type {{instanceId: string, pinId: string, boardName: string} | null} */
let pendingPin = null;
let instanceCounter = 1;
let wireCounter = 1;
let importedGlbUrl = null;

// DOM references
const canvas = document.getElementById('bench-canvas');
const hudPill = document.getElementById('hud-pill');
const pinTooltip = document.getElementById('pin-tooltip');
const presetSelect = document.getElementById('preset-select');
const mcuCatalogEl = document.getElementById('mcu-catalog');
const pcbCatalogEl = document.getElementById('pcb-catalog');
const gateBannerEl = document.getElementById('gate-banner');
const globalFaultsEl = document.getElementById('global-faults');
const pcbStatusListEl = document.getElementById('pcb-status-list');
const telemetryListEl = document.getElementById('telemetry-list');
const wiresListEl = document.getElementById('wires-list');
const wireCountBadge = document.getElementById('wire-count-badge');
const serialBoxEl = document.getElementById('serial-box');

// Three.js Setup
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
camera.position.set(0, 12.5, 11.5);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.48;
controls.minDistance = 3;
controls.maxDistance = 42;

// Lighting
const ambientLight = new THREE.AmbientLight(0xcbe8ff, 1.0);
const dirLight = new THREE.DirectionalLight(0xffffff, 1.45);
dirLight.position.set(8, 16, 10);
const fillLight = new THREE.DirectionalLight(0x52b6ff, 0.65);
fillLight.position.set(-10, 8, -8);
scene.add(ambientLight, dirLight, fillLight);

// Reference Workbench Grid
const gridHelper = new THREE.GridHelper(40, 40, 0x38bdf8, 0x1e4a9a);
gridHelper.position.y = -0.35;
gridHelper.material.transparent = true;
gridHelper.material.opacity = 0.28;
scene.add(gridHelper);

const wireRenderer = new WireRenderer(scene);

// Drag / Raycast state
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const dragIntersect = new THREE.Vector3();
let draggingBoard = null;
let dragOffset = new THREE.Vector3();
let pointerDownPos = { x: 0, y: 0 };
let pointerMoved = false;

function resizeRenderer() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resizeRenderer);
resizeRenderer();

// Serial monitor callback
simEngine.onSerialUpdate = (lines) => {
  serialBoxEl.textContent = lines.join('\n');
  serialBoxEl.scrollTop = serialBoxEl.scrollHeight;
};

function updateHudMessage() {
  if (pendingPin) {
    hudPill.textContent = `Wiring from ${pendingPin.boardName} [${pendingPin.pinId}] — click destination pin (Esc to cancel)`;
    hudPill.classList.add('wiring');
  } else {
    hudPill.textContent =
      'Click any pin to wire · Drag a board to reposition · Scroll to zoom';
    hudPill.classList.remove('wiring');
  }
}

function revalidateAndRefreshUI() {
  const boardList = Array.from(boards.values()).map((b) => ({
    instanceId: b.instanceId,
    definition: b.definition,
  }));
  validationResult = validateWorkbenchNetlist(boardList, wires);
  wireRenderer.sync(wires, boards, validationResult.faultedWireIds, selectedWireId);
  renderValidationSidebar();
  renderWiresList();
}

function addBoardInstance(partId, customInstanceId = null, position = null) {
  const def = registry.get(partId);
  if (!def) return null;

  const instanceId = customInstanceId || `${partId}-${instanceCounter++}`;
  const boardObj = buildBoardAssembly(instanceId, def);

  if (Array.isArray(position) && position.length === 3) {
    boardObj.root.position.set(position[0], position[1], position[2]);
  } else {
    const count = boards.size;
    const col = (count % 3) - 1;
    const row = Math.floor(count / 3);
    boardObj.root.position.set(col * 5.2, 0, row * 4.2 - 1.5);
  }

  applyVisualMode(boardObj, visualMode);
  scene.add(boardObj.root);
  boards.set(instanceId, boardObj);
  selectBoard(instanceId);
  revalidateAndRefreshUI();
  return boardObj;
}

function selectBoard(instanceId) {
  selectedBoardId = instanceId;
  for (const [id, b] of boards.entries()) {
    const isSel = id === instanceId;
    b.state.selected = isSel;
    b.selectionRing.material.opacity = isSel ? 0.95 : 0;
  }
}

function removeSelectedBoard() {
  if (!selectedBoardId || !boards.has(selectedBoardId)) return;
  const target = boards.get(selectedBoardId);
  scene.remove(target.root);
  boards.delete(selectedBoardId);
  wires = wires.filter(
    (w) => w.from[0] !== selectedBoardId && w.to[0] !== selectedBoardId
  );
  if (pendingPin?.instanceId === selectedBoardId) {
    pendingPin = null;
    updateHudMessage();
  }
  selectedBoardId = boards.keys().next().value || null;
  if (selectedBoardId) selectBoard(selectedBoardId);
  revalidateAndRefreshUI();
}

function clearWorkbench() {
  for (const b of boards.values()) {
    scene.remove(b.root);
  }
  boards.clear();
  wires = [];
  pendingPin = null;
  selectedBoardId = null;
  selectedWireId = null;
  updateHudMessage();
  revalidateAndRefreshUI();
}

function loadPreset(presetId) {
  const preset = registry.presets.find((p) => p.id === presetId);
  if (!preset) return;
  clearWorkbench();
  for (const b of preset.boards) {
    addBoardInstance(b.partId, b.instanceId, b.position);
  }
  for (const w of preset.wires) {
    wires.push({
      id: `wire-${wireCounter++}`,
      from: [...w.from],
      to: [...w.to],
    });
  }
  simEngine.resetAll();
  revalidateAndRefreshUI();
}

let catalogQuery = '';
let catalogGroup = 'all';
const dbCountBadge = document.getElementById('db-count-badge');
const partSearchInput = document.getElementById('part-search');

function renderCatalog() {
  mcuCatalogEl.innerHTML = '';
  pcbCatalogEl.innerHTML = '';

  const allParts = registry.listAll();
  dbCountBadge.textContent = `${allParts.length} parts`;

  const q = catalogQuery.trim().toLowerCase();
  const filtered = allParts.filter((def) => {
    const matchesGroup = catalogGroup === 'all' || def.group === catalogGroup;
    const matchesQuery =
      !q ||
      def.name.toLowerCase().includes(q) ||
      (def.subtitle || '').toLowerCase().includes(q) ||
      def.id.toLowerCase().includes(q);
    return matchesGroup && matchesQuery;
  });

  for (const def of filtered) {
    const card = document.createElement('div');
    card.className = 'part-card';
    card.innerHTML = `
      <div>
        <div class="part-card-title">${def.name}</div>
        <div class="part-card-sub">${def.subtitle || def.id}</div>
      </div>
      <button type="button" class="primary">+ Add</button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      addBoardInstance(def.id);
    });
    if (def.category === 'mcu') {
      mcuCatalogEl.appendChild(card);
    } else {
      pcbCatalogEl.appendChild(card);
    }
  }

  if (mcuCatalogEl.children.length === 0) {
    mcuCatalogEl.innerHTML = '<div style="color:var(--muted); font-size:11px;">No matching MCUs.</div>';
  }
  if (pcbCatalogEl.children.length === 0) {
    pcbCatalogEl.innerHTML = '<div style="color:var(--muted); font-size:11px;">No matching PCBs.</div>';
  }
}

partSearchInput?.addEventListener('input', (ev) => {
  catalogQuery = ev.target.value;
  renderCatalog();
});

document.querySelectorAll('.cat-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.cat-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    catalogGroup = btn.dataset.group || 'all';
    renderCatalog();
  });
});

function renderValidationSidebar() {
  const pcbBoards = Array.from(boards.values()).filter(
    (b) => b.definition.category === 'pcb'
  );

  if (boards.size === 0) {
    gateBannerEl.className = 'gate-banner idle';
    gateBannerEl.textContent = 'ADD AN MCU & PCB TO BEGIN';
  } else if (validationResult.globalFaults.length > 0) {
    gateBannerEl.className = 'gate-banner blocked';
    gateBannerEl.textContent = 'FAULT DETECTED — OUTPUTS DISABLED';
  } else if (pcbBoards.length === 0) {
    gateBannerEl.className = 'gate-banner idle';
    gateBannerEl.textContent = 'ADD A PERIPHERAL PCB TO WIRE';
  } else if (validationResult.allValid) {
    gateBannerEl.className = 'gate-banner ok';
    gateBannerEl.textContent = 'NETLIST VALID — LIVE OUTPUT ACTIVE';
  } else {
    gateBannerEl.className = 'gate-banner blocked';
    gateBannerEl.textContent = 'OUTPUT GATED — FIX WIRING ERRORS';
  }

  globalFaultsEl.innerHTML = '';
  for (const fault of validationResult.globalFaults) {
    const div = document.createElement('div');
    div.className = 'fault-item';
    div.textContent = fault;
    globalFaultsEl.appendChild(div);
  }

  pcbStatusListEl.innerHTML = '';
  for (const pcb of pcbBoards) {
    const res = validationResult.peripheralResults.get(pcb.instanceId);
    const card = document.createElement('div');
    card.className = 'pcb-status-card';
    const isOk = Boolean(res?.valid);
    card.innerHTML = `
      <div class="pcb-status-head">
        <span>${pcb.definition.name}</span>
        <span class="status-tag ${isOk ? 'ok' : 'err'}">${isOk ? 'OUTPUT ON' : 'LOCKED'}</span>
      </div>
    `;
    if (!isOk && res?.errors?.length) {
      const ul = document.createElement('ul');
      ul.className = 'err-list';
      for (const err of res.errors) {
        const li = document.createElement('li');
        li.textContent = err;
        ul.appendChild(li);
      }
      card.appendChild(ul);
    }
    pcbStatusListEl.appendChild(card);
  }
}

function renderWiresList() {
  wireCountBadge.textContent = `${wires.length} wire${wires.length === 1 ? '' : 's'}`;
  wiresListEl.innerHTML = '';
  if (wires.length === 0) {
    wiresListEl.innerHTML =
      '<div style="color:var(--muted); font-size:11px;">Click any two pins in 3D to route a jumper wire.</div>';
    return;
  }

  for (const w of wires) {
    const b1 = boards.get(w.from[0]);
    const b2 = boards.get(w.to[0]);
    const isFault = validationResult.faultedWireIds.has(w.id);
    const row = document.createElement('div');
    row.className = `wire-row ${isFault ? 'fault' : ''}`;
    row.innerHTML = `
      <span title="${w.id}">${b1?.definition.name.split(' ')[0] || w.from[0]}:${w.from[1]} → ${b2?.definition.name.split(' ')[0] || w.to[0]}:${w.to[1]}</span>
      <button type="button" class="danger" style="padding:1px 6px; font-size:10px;">×</button>
    `;
    row.querySelector('button').addEventListener('click', () => {
      wires = wires.filter((item) => item.id !== w.id);
      if (selectedWireId === w.id) selectedWireId = null;
      revalidateAndRefreshUI();
    });
    wiresListEl.appendChild(row);
  }
}

function updateTelemetryUI(telemetry) {
  if (!telemetry || telemetry.length === 0) {
    telemetryListEl.innerHTML =
      '<span style="color:var(--muted);">No active sensor PCBs on bench.</span>';
    return;
  }
  telemetryListEl.innerHTML = telemetry
    .map(
      (t) => `
      <div class="pcb-status-card" style="margin-bottom:4px;">
        <div class="pcb-status-head">
          <span>${t.name}</span>
          <span class="status-tag ${t.valid ? 'ok' : 'err'}">${t.valid ? 'LIVE' : 'OFF'}</span>
        </div>
        <div style="font-family:var(--font-mono); font-size:12px; color:${t.valid ? '#7ce8ff' : '#fca5a5'};">
          ${t.reading}
        </div>
      </div>`
    )
    .join('');
}

// Pointer Picking & Dragging
function updatePointer(ev) {
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
}

function getAllPinMeshes() {
  const list = [];
  for (const b of boards.values()) {
    for (const pm of b.runtimeHandles.pinMeshes.values()) {
      list.push(pm);
    }
  }
  return list;
}

function getAllPcbSubstrates() {
  return Array.from(boards.values()).map((b) => b.pcbMesh);
}

function updatePinHighlights(hoveredPinMesh) {
  for (const b of boards.values()) {
    for (const [pinId, mesh] of b.runtimeHandles.pinMeshes.entries()) {
      const isPending =
        pendingPin && pendingPin.instanceId === b.instanceId && pendingPin.pinId === pinId;
      const isHover = hoveredPinMesh === mesh;
      if (isPending) {
        mesh.material.emissive.setHex(0x38bdf8);
        mesh.material.emissiveIntensity = 1.6;
        mesh.scale.setScalar(1.35);
      } else if (isHover) {
        mesh.material.emissive.setHex(0xffffff);
        mesh.material.emissiveIntensity = 0.9;
        mesh.scale.setScalar(1.25);
      } else {
        mesh.material.emissive.setHex(0x000000);
        mesh.material.emissiveIntensity = 0;
        mesh.scale.setScalar(1.0);
      }
    }
  }
}

canvas.addEventListener('pointerdown', (ev) => {
  pointerDownPos = { x: ev.clientX, y: ev.clientY };
  pointerMoved = false;
  updatePointer(ev);
  raycaster.setFromCamera(pointer, camera);

  // If clicking a pin, do not start dragging a board
  const pinHits = raycaster.intersectObjects(getAllPinMeshes(), false);
  if (pinHits.length > 0) return;

  if (ev.button === 0) {
    const pcbHits = raycaster.intersectObjects(getAllPcbSubstrates(), false);
    if (pcbHits.length > 0) {
      const hitBoardId = pcbHits[0].object.userData.instanceId;
      const boardObj = boards.get(hitBoardId);
      if (boardObj) {
        selectBoard(hitBoardId);
        draggingBoard = boardObj;
        controls.enabled = false;
        if (raycaster.ray.intersectPlane(dragPlane, dragIntersect)) {
          dragOffset.copy(boardObj.root.position).sub(dragIntersect);
        }
      }
    }
  }
});

canvas.addEventListener('pointermove', (ev) => {
  const dx = ev.clientX - pointerDownPos.x;
  const dy = ev.clientY - pointerDownPos.y;
  if (dx * dx + dy * dy > 16) pointerMoved = true;

  updatePointer(ev);
  raycaster.setFromCamera(pointer, camera);

  if (draggingBoard) {
    if (raycaster.ray.intersectPlane(dragPlane, dragIntersect)) {
      draggingBoard.root.position.x = dragIntersect.x + dragOffset.x;
      draggingBoard.root.position.z = dragIntersect.z + dragOffset.z;
      wireRenderer.sync(wires, boards, validationResult.faultedWireIds, selectedWireId);
    }
    pinTooltip.style.display = 'none';
    return;
  }

  const pinHits = raycaster.intersectObjects(getAllPinMeshes(), false);
  if (pinHits.length > 0) {
    const mesh = pinHits[0].object;
    const { instanceId, pin } = mesh.userData;
    const board = boards.get(instanceId);
    updatePinHighlights(mesh);
    canvas.style.cursor = 'crosshair';

    const rect = canvas.parentElement.getBoundingClientRect();
    pinTooltip.style.display = 'block';
    pinTooltip.style.left = `${ev.clientX - rect.left + 14}px`;
    pinTooltip.style.top = `${ev.clientY - rect.top - 10}px`;
    const caps = pin.capabilities?.length ? ` · ${pin.capabilities.join('/')}` : '';
    const voltInfo = pin.voltageOut
      ? ` · ${pin.voltageOut}V OUT`
      : Array.isArray(pin.voltage)
        ? ` · ${pin.voltage[0]}–${pin.voltage[1]}V`
        : ` · max ${pin.maxV ?? 5.5}V`;
    pinTooltip.innerHTML = `<strong>${board?.definition.name || instanceId}</strong><br>${pin.label || pin.id} [${pin.role}${caps}${voltInfo}]`;
  } else {
    updatePinHighlights(null);
    pinTooltip.style.display = 'none';
    canvas.style.cursor = 'default';
  }
});

canvas.addEventListener('pointerup', (ev) => {
  if (draggingBoard) {
    draggingBoard = null;
    controls.enabled = true;
  }
  if (pointerMoved) return;

  updatePointer(ev);
  raycaster.setFromCamera(pointer, camera);

  // 1. Pin click -> start or complete wire
  const pinHits = raycaster.intersectObjects(getAllPinMeshes(), false);
  if (pinHits.length > 0) {
    const { instanceId, pin } = pinHits[0].object.userData;
    const boardName = boards.get(instanceId)?.definition.name || instanceId;
    if (!pendingPin) {
      pendingPin = { instanceId, pinId: pin.id, boardName };
      updateHudMessage();
      updatePinHighlights(pinHits[0].object);
      return;
    }

    if (pendingPin.instanceId === instanceId && pendingPin.pinId === pin.id) {
      pendingPin = null;
      updateHudMessage();
      updatePinHighlights(null);
      return;
    }

    const exists = wires.some(
      (w) =>
        (w.from[0] === pendingPin.instanceId &&
          w.from[1] === pendingPin.pinId &&
          w.to[0] === instanceId &&
          w.to[1] === pin.id) ||
        (w.to[0] === pendingPin.instanceId &&
          w.to[1] === pendingPin.pinId &&
          w.from[0] === instanceId &&
          w.from[1] === pin.id)
    );

    if (!exists) {
      wires.push({
        id: `wire-${wireCounter++}`,
        from: [pendingPin.instanceId, pendingPin.pinId],
        to: [instanceId, pin.id],
      });
    }
    pendingPin = null;
    updateHudMessage();
    updatePinHighlights(null);
    revalidateAndRefreshUI();
    return;
  }

  // 2. Wire click -> select wire
  const wireHits = raycaster.intersectObjects(wireRenderer.group.children, false);
  if (wireHits.length > 0) {
    selectedWireId = wireHits[0].object.userData.wireId;
    wireRenderer.sync(wires, boards, validationResult.faultedWireIds, selectedWireId);
    return;
  }

  selectedWireId = null;
  wireRenderer.sync(wires, boards, validationResult.faultedWireIds, selectedWireId);
});

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && pendingPin) {
    pendingPin = null;
    updateHudMessage();
    updatePinHighlights(null);
  }
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && selectedWireId) {
    if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') {
      return;
    }
    wires = wires.filter((w) => w.id !== selectedWireId);
    selectedWireId = null;
    revalidateAndRefreshUI();
  }
});

// Toolbar Listeners
document.getElementById('btn-load-preset').addEventListener('click', () => {
  loadPreset(presetSelect.value);
});
document.getElementById('btn-clear-bench').addEventListener('click', clearWorkbench);
document.getElementById('btn-remove-board').addEventListener('click', removeSelectedBoard);
document.getElementById('btn-clear-wires').addEventListener('click', () => {
  wires = [];
  selectedWireId = null;
  revalidateAndRefreshUI();
});
document.getElementById('btn-clear-serial').addEventListener('click', () => {
  simEngine.serialLogs = [];
  serialBoxEl.textContent = '';
});

const btnBlueprint = document.getElementById('btn-mode-blueprint');
const btnRealistic = document.getElementById('btn-mode-realistic');
function setVisualMode(mode) {
  visualMode = mode;
  document.body.classList.toggle('mode-realistic', mode === 'realistic');
  btnBlueprint.classList.toggle('active', mode === 'blueprint');
  btnRealistic.classList.toggle('active', mode === 'realistic');
  for (const b of boards.values()) {
    applyVisualMode(b, mode);
  }
}
btnBlueprint.addEventListener('click', () => setVisualMode('blueprint'));
btnRealistic.addEventListener('click', () => setVisualMode('realistic'));

const explodeSlider = document.getElementById('explode-slider');
const explodeValue = document.getElementById('explode-value');
explodeSlider.addEventListener('input', () => {
  explodeFactor = Number(explodeSlider.value) / 100;
  explodeValue.textContent = `${explodeSlider.value}%`;
});

document.getElementById('btn-flip-board').addEventListener('click', () => {
  if (!selectedBoardId || !boards.has(selectedBoardId)) return;
  const b = boards.get(selectedBoardId);
  b.state.flipped = !b.state.flipped;
  b.state.targetFlipX = b.state.flipped ? Math.PI : 0;
});

const btnSimToggle = document.getElementById('btn-sim-toggle');
btnSimToggle.addEventListener('click', () => {
  simEngine.running = !simEngine.running;
  btnSimToggle.textContent = simEngine.running ? 'Pause Sim' : 'Resume Sim';
});

document.getElementById('btn-sim-reset').addEventListener('click', () => {
  simEngine.resetAll();
});

const btnSound = document.getElementById('btn-sound-toggle');
btnSound.addEventListener('click', () => {
  const nextMuted = !simEngine.muted;
  simEngine.setMuted(nextMuted);
  if (!nextMuted) simEngine.ensureAudio();
  btnSound.textContent = nextMuted ? 'Sound: Off' : 'Sound: On';
});

document.getElementById('avr-program-select').addEventListener('change', (ev) => {
  simEngine.setAvrProgram(ev.target.value);
});

document.getElementById('hex-file-input').addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  simEngine.setAvrProgram('custom-hex', text);
});

// Custom Part Importer Modal
const importModal = document.getElementById('import-modal');
const importTextarea = document.getElementById('import-json-text');
const importError = document.getElementById('import-error');

document.getElementById('btn-open-import').addEventListener('click', () => {
  importError.textContent = '';
  importedGlbUrl = null;
  if (!importTextarea.value.trim()) {
    importTextarea.value = JSON.stringify(DEFAULT_CUSTOM_TEMPLATE, null, 2);
  }
  importModal.classList.add('open');
});
document.getElementById('btn-close-import').addEventListener('click', () => {
  importModal.classList.remove('open');
});
document.getElementById('import-json-file').addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  importTextarea.value = await file.text();
});
document.getElementById('import-glb-file').addEventListener('change', (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  importedGlbUrl = URL.createObjectURL(file);
});
document.getElementById('btn-import-submit').addEventListener('click', () => {
  try {
    importError.textContent = '';
    const parsed = JSON.parse(importTextarea.value);
    if (importedGlbUrl) {
      parsed.modelUrl = importedGlbUrl;
    }
    const def = registry.registerDefinition(parsed);
    renderCatalog();
    addBoardInstance(def.id);
    importModal.classList.remove('open');
  } catch (err) {
    importError.textContent = err.message || String(err);
  }
});

// Animation Loop
let lastTime = performance.now();
let lastTelemetryUpdate = 0;
let cameraSweepActive = false;
let cameraSweepProgress = 0;
const cameraSweepStart = new THREE.Vector3(-9.5, 19.5, 20.5);
const cameraSweepEnd = new THREE.Vector3(0, 12.5, 11.5);

// HP INDUSTRIES Cinematic Intro Controller
const introOverlay = document.getElementById('intro-overlay');
const introProgressBar = document.getElementById('intro-progress-bar');
const introStatusEl = document.getElementById('intro-status');
let introTimers = [];

function clearIntroTimers() {
  for (const id of introTimers) clearTimeout(id);
  introTimers = [];
}

function finishIntro() {
  clearIntroTimers();
  if (!introOverlay || introOverlay.classList.contains('hidden')) return;
  introOverlay.classList.add('hidden');
  camera.position.copy(cameraSweepStart);
  controls.target.set(0, 0, 0);
  cameraSweepProgress = 0;
  cameraSweepActive = true;
}

function playCinematicIntro() {
  if (!introOverlay) return;
  clearIntroTimers();
  // Restart CSS animations cleanly on replay
  const frame = introOverlay.querySelector('.intro-frame');
  if (frame) {
    frame.style.animation = 'none';
    frame.offsetHeight; // force reflow
    frame.style.animation = '';
    frame.querySelectorAll('*').forEach((el) => {
      el.style.animation = 'none';
      el.offsetHeight;
      el.style.animation = '';
    });
  }

  introOverlay.classList.remove('hidden');
  introProgressBar.style.width = '12%';
  introStatusEl.textContent = 'HP INDUSTRIES // INITIALIZING 3D BLUEPRINT KERNEL...';

  introTimers.push(
    setTimeout(() => {
      introProgressBar.style.width = '48%';
      introStatusEl.textContent = 'LOADING MICROCONTROLLER MANIFESTS & AVR8JS CORE...';
    }, 850),
    setTimeout(() => {
      introProgressBar.style.width = '82%';
      introStatusEl.textContent = 'ARMING STRICT NETLIST OUTPUT GATE...';
    }, 1800),
    setTimeout(() => {
      introProgressBar.style.width = '100%';
      introStatusEl.textContent = 'HP INDUSTRIES WORKBENCH ONLINE';
    }, 2650),
    setTimeout(finishIntro, 3300)
  );
}

document.getElementById('btn-skip-intro')?.addEventListener('click', finishIntro);
document.getElementById('btn-replay-intro')?.addEventListener('click', playCinematicIntro);

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  if (cameraSweepActive) {
    cameraSweepProgress = Math.min(1, cameraSweepProgress + dt * 0.95);
    const eased = 1 - Math.pow(1 - cameraSweepProgress, 3);
    camera.position.lerpVectors(cameraSweepStart, cameraSweepEnd, eased);
    if (cameraSweepProgress >= 1) {
      cameraSweepActive = false;
    }
  }

  // Smoothly animate exploded layers & board flips
  let needsWireSync = false;
  for (const b of boards.values()) {
    const targetBaseY = -explodeFactor * 0.7;
    const targetCompY = explodeFactor * 0.9;
    const targetCoverY = explodeFactor * 1.85;

    b.layers.layerBase.position.y += (targetBaseY - b.layers.layerBase.position.y) * 0.16;
    b.layers.layerComponents.position.y +=
      (targetCompY - b.layers.layerComponents.position.y) * 0.16;
    b.layers.layerCover.position.y += (targetCoverY - b.layers.layerCover.position.y) * 0.16;

    const flipDelta = b.state.targetFlipX - b.flipGroup.rotation.x;
    if (Math.abs(flipDelta) > 0.002) {
      b.flipGroup.rotation.x += flipDelta * 0.16;
      needsWireSync = true;
    }
    if (Math.abs(targetCompY - b.layers.layerComponents.position.y) > 0.005) {
      needsWireSync = true;
    }
  }

  if (needsWireSync) {
    wireRenderer.sync(wires, boards, validationResult.faultedWireIds, selectedWireId);
  }

  const telemetry = simEngine.update(dt, boards, validationResult);
  if (now - lastTelemetryUpdate > 250) {
    lastTelemetryUpdate = now;
    updateTelemetryUI(telemetry);
  }

  controls.update();
  renderer.render(scene, camera);
}

// Boot
async function boot() {
  playCinematicIntro();
  try {
    await registry.loadCatalog('./parts/catalog.json');
    renderCatalog();

    presetSelect.innerHTML = '';
    for (const p of registry.presets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      presetSelect.appendChild(opt);
    }

    if (registry.presets.length > 0) {
      loadPreset(registry.presets[0].id);
    }
    simEngine.pushLog('HP INDUSTRIES // Open PCB Bench initialized.');
    requestAnimationFrame(animate);
  } catch (err) {
    gateBannerEl.className = 'gate-banner blocked';
    gateBannerEl.textContent = `BOOT ERROR: ${err.message}`;
    console.error(err);
  }
}

boot();
