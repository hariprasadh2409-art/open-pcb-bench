import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export const MM = 0.1; // 10mm = 1 Three.js world unit

const gltfLoader = new GLTFLoader();

function addBlueprintEdges(mesh, blueprintEdgeColor = 0x7fd4ff, realisticEdgeColor = 0x1a2639) {
  const edges = new THREE.EdgesGeometry(mesh.geometry, 24);
  const lineMat = new THREE.LineBasicMaterial({
    color: blueprintEdgeColor,
    transparent: true,
    opacity: 0.9,
  });
  const lines = new THREE.LineSegments(edges, lineMat);
  lines.userData.isBlueprintEdge = true;
  lines.userData.blueprintColor = blueprintEdgeColor;
  lines.userData.realisticColor = realisticEdgeColor;
  lines.raycast = () => {};
  mesh.add(lines);
  return lines;
}

function makePartMesh(geometry, color, { roughness = 0.5, metalness = 0.15, transparent = false, opacity = 1, edgeBlue = 0x7fd4ff, edgeReal = 0x243044 } = {}) {
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    transparent,
    opacity,
  });
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.userData.realisticColor = color;
  addBlueprintEdges(mesh, edgeBlue, edgeReal);
  return mesh;
}

function createSilkscreenTexture(definition, isBack = false) {
  const [wMm, hMm] = definition.dimensionsMm;
  const scale = 14;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(256, Math.round(wMm * scale));
  canvas.height = Math.max(256, Math.round(hMm * scale));
  const ctx = canvas.getContext('2d');

  // Solder mask base
  ctx.fillStyle = definition.pcbColor || '#0c4a3a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle hatched ground-plane texture
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.lineWidth = 1;
  for (let x = 0; x < canvas.width; x += 22) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 24, canvas.height);
    ctx.stroke();
  }

  // 45-degree routed copper traces + via pads
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 2;
  const step = Math.max(14, Math.floor((canvas.height - 60) / 8));
  for (let i = 1; i <= 7; i++) {
    const y0 = 26 + i * step;
    ctx.beginPath();
    ctx.moveTo(28, y0);
    ctx.lineTo(canvas.width * 0.42, y0);
    ctx.lineTo(canvas.width * 0.54, y0 + 14);
    ctx.lineTo(canvas.width - 28, y0 + 14);
    ctx.stroke();

    ctx.fillStyle = 'rgba(220, 190, 90, 0.55)';
    ctx.beginPath();
    ctx.arc(canvas.width * 0.42, y0, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Silkscreen border
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.68)';
  ctx.lineWidth = 3;
  ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);

  // Corner mounting pads
  const holeInset = 18;
  const corners = [
    [holeInset, holeInset],
    [canvas.width - holeInset, holeInset],
    [holeInset, canvas.height - holeInset],
    [canvas.width - holeInset, canvas.height - holeInset],
  ];
  for (const [cx, cy] of corners) {
    ctx.fillStyle = '#d4af37';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#07142b';
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Title & Chip Silkscreen
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = `700 ${Math.max(15, Math.round(canvas.height * 0.062))}px monospace`;
  ctx.fillText(definition.silkscreen?.title || definition.name.toUpperCase(), canvas.width / 2, 38);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
  ctx.font = `600 ${Math.max(11, Math.round(canvas.height * 0.042))}px monospace`;
  if (isBack) {
    ctx.fillText(
      definition.silkscreen?.backNote || `${wMm} x ${hMm} mm · HP INDUSTRIES`,
      canvas.width / 2,
      canvas.height / 2
    );
    for (const pin of definition.pins) {
      const px = (pin.posMm[0] / wMm + 0.5) * canvas.width;
      const py = (pin.posMm[1] / hMm + 0.5) * canvas.height;
      ctx.fillStyle = '#d9b54a';
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#182438';
      ctx.beginPath();
      ctx.arc(px, py, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.fillText(definition.silkscreen?.chipLabel || '', canvas.width / 2, canvas.height - 22);
    ctx.font = `700 11px monospace`;
    for (const pin of definition.pins) {
      const px = (pin.posMm[0] / wMm + 0.5) * canvas.width;
      const py = (pin.posMm[1] / hMm + 0.5) * canvas.height;
      const offsetY = pin.posMm[1] > 0 ? -12 : 16;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fillText(pin.label || pin.id, px, py + offsetY);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildHardwareComponent(item, runtimeHandles) {
  const [wMm, hMm, dMm = 2.0] = item.sizeMm || [6, 6, 2];
  const w = wMm * MM;
  const h = dMm * MM;
  const d = hMm * MM;
  const x = (item.posMm?.[0] || 0) * MM;
  const z = (item.posMm?.[1] || 0) * MM;

  const group = new THREE.Group();
  group.position.set(x, 0, z);

  if (item.type === 'dip-ic') {
    const body = makePartMesh(new THREE.BoxGeometry(w, h * 0.78, d * 0.8), 0x16181f, { roughness: 0.65 });
    body.position.y = h * 0.55;
    group.add(body);

    // Pin-1 notch
    const notch = makePartMesh(new THREE.CylinderGeometry(d * 0.14, d * 0.14, h * 0.2, 12), 0x2b303d);
    notch.position.set(-w * 0.44, h * 0.92, 0);
    group.add(notch);

    // 14 DIP metal legs per side
    const legGeo = new THREE.BoxGeometry(w * 0.032, h * 0.58, d * 0.12);
    for (let i = 0; i < 14; i++) {
      const lx = -w * 0.44 + (i / 13) * (w * 0.88);
      for (const side of [-1, 1]) {
        const leg = makePartMesh(legGeo, 0xcbd5e1, { roughness: 0.25, metalness: 0.85, edgeBlue: 0x9be2ff });
        leg.position.set(lx, h * 0.3, side * d * 0.45);
        group.add(leg);
      }
    }
    return group;
  }

  if (item.type === 'smd-ic') {
    const body = makePartMesh(new THREE.BoxGeometry(w * 0.82, h, d * 0.82), 0x1b1e27, { roughness: 0.55 });
    body.position.y = h / 2;
    group.add(body);

    // Pin-1 marker dot
    const dot = makePartMesh(new THREE.CylinderGeometry(w * 0.06, w * 0.06, 0.02, 10), 0x94a3b8);
    dot.position.set(-w * 0.28, h + 0.01, -d * 0.28);
    group.add(dot);

    // Gull-wing leads on all 4 sides
    const pinCount = 6;
    const leadX = new THREE.BoxGeometry(w * 0.06, h * 0.35, d * 0.12);
    const leadZ = new THREE.BoxGeometry(w * 0.12, h * 0.35, d * 0.06);
    for (let i = 0; i < pinCount; i++) {
      const t = ((i + 0.5) / pinCount - 0.5) * 0.72;
      for (const s of [-1, 1]) {
        const lx = makePartMesh(leadX, 0xd1d5db, { roughness: 0.25, metalness: 0.85 });
        lx.position.set(t * w, h * 0.18, s * d * 0.45);
        group.add(lx);
        const lz = makePartMesh(leadZ, 0xd1d5db, { roughness: 0.25, metalness: 0.85 });
        lz.position.set(s * w * 0.45, h * 0.18, t * d);
        group.add(lz);
      }
    }
    return group;
  }

  if (item.type === 'rf-shield') {
    const can = makePartMesh(new THREE.BoxGeometry(w * 0.82, h, d * 0.9), 0xb8c2ce, { roughness: 0.28, metalness: 0.8 });
    can.position.set(-w * 0.08, h / 2, 0);
    group.add(can);

    // PCB Meander Antenna section protruding on right edge
    const antBase = makePartMesh(new THREE.BoxGeometry(w * 0.24, 0.04, d * 0.85), 0x161a22, { roughness: 0.7 });
    antBase.position.set(w * 0.42, 0.02, 0);
    group.add(antBase);
    for (let i = 0; i < 4; i++) {
      const trace = makePartMesh(new THREE.BoxGeometry(w * 0.16, 0.02, d * 0.08), 0xd4af37, { roughness: 0.3, metalness: 0.85 });
      trace.position.set(w * 0.42, 0.05, ((i - 1.5) / 3) * d * 0.6);
      group.add(trace);
    }
    return group;
  }

  if (item.type === 'usb-b' || item.type === 'usb-c') {
    const shell = makePartMesh(new THREE.BoxGeometry(w, h, d), 0xc7cfd9, { roughness: 0.28, metalness: 0.82 });
    shell.position.y = h / 2;
    group.add(shell);

    const cavity = makePartMesh(new THREE.BoxGeometry(w * 0.22, h * 0.56, d * 0.68), 0x0b0f18, { roughness: 0.8 });
    cavity.position.set(-w * 0.41, h * 0.5, 0);
    group.add(cavity);

    const tongue = makePartMesh(new THREE.BoxGeometry(w * 0.18, h * 0.14, d * 0.48), 0x3b82f6);
    tongue.position.set(-w * 0.4, h * 0.5, 0);
    group.add(tongue);
    return group;
  }

  if (item.type === 'barrel-jack') {
    const body = makePartMesh(new THREE.BoxGeometry(w, h, d), 0x161920, { roughness: 0.65 });
    body.position.y = h / 2;
    group.add(body);
    const sleeve = makePartMesh(new THREE.CylinderGeometry(d * 0.35, d * 0.35, w * 0.25, 16), 0x0c0e13);
    sleeve.rotation.z = Math.PI / 2;
    sleeve.position.set(-w * 0.45, h * 0.52, 0);
    group.add(sleeve);
    const pin = makePartMesh(new THREE.CylinderGeometry(d * 0.1, d * 0.1, w * 0.28, 10), 0xd4af37, { metalness: 0.85, roughness: 0.25 });
    pin.rotation.z = Math.PI / 2;
    pin.position.set(-w * 0.45, h * 0.52, 0);
    group.add(pin);
    return group;
  }

  if (item.type === 'crystal') {
    const can = makePartMesh(new THREE.BoxGeometry(w * 0.72, h, d * 0.88), 0xcfd7e3, { roughness: 0.22, metalness: 0.88 });
    can.position.y = h / 2;
    group.add(can);
    for (const s of [-1, 1]) {
      const cap = makePartMesh(new THREE.CylinderGeometry(d * 0.44, d * 0.44, h, 14), 0xcfd7e3, { roughness: 0.22, metalness: 0.88 });
      cap.position.set(s * w * 0.36, h / 2, 0);
      group.add(cap);
    }
    return group;
  }

  if (item.type === 'tact-button') {
    const base = makePartMesh(new THREE.BoxGeometry(w, h * 0.55, d), 0xc2cbd6, { roughness: 0.35, metalness: 0.7 });
    base.position.y = h * 0.28;
    group.add(base);
    const plunger = makePartMesh(new THREE.CylinderGeometry(Math.min(w, d) * 0.28, Math.min(w, d) * 0.28, h * 0.55, 14), 0xef4444, { roughness: 0.45 });
    plunger.position.y = h * 0.75;
    group.add(plunger);
    return group;
  }

  if (item.type === 'vreg') {
    const tab = makePartMesh(new THREE.BoxGeometry(w * 0.5, h * 0.4, d * 0.9), 0xd4a448, { roughness: 0.3, metalness: 0.85 });
    tab.position.set(-w * 0.18, h * 0.2, 0);
    group.add(tab);
    const body = makePartMesh(new THREE.BoxGeometry(w * 0.65, h, d * 0.85), 0x161920, { roughness: 0.6 });
    body.position.set(w * 0.1, h * 0.5, 0);
    group.add(body);
    return group;
  }

  if (item.type === 'potentiometer') {
    const box = makePartMesh(new THREE.BoxGeometry(w, h * 0.7, d), 0x1d4ed8, { roughness: 0.5 });
    box.position.y = h * 0.35;
    group.add(box);
    const dial = makePartMesh(new THREE.CylinderGeometry(w * 0.34, w * 0.34, h * 0.35, 16), 0xe2e8f0, { roughness: 0.35, metalness: 0.65 });
    dial.position.y = h * 0.85;
    group.add(dial);
    return group;
  }

  if (item.type === 'oled-screen') {
    const bezel = makePartMesh(new THREE.BoxGeometry(w, h, d), 0x090b10, { roughness: 0.4 });
    bezel.position.y = h / 2;
    group.add(bezel);

    const oledCanvas = document.createElement('canvas');
    oledCanvas.width = 256;
    oledCanvas.height = 128;
    const oledCtx = oledCanvas.getContext('2d');
    oledCtx.fillStyle = '#020408';
    oledCtx.fillRect(0, 0, 256, 128);
    const oledTexture = new THREE.CanvasTexture(oledCanvas);
    oledTexture.magFilter = THREE.NearestFilter;

    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.88, d * 0.72),
      new THREE.MeshBasicMaterial({ map: oledTexture })
    );
    screen.rotation.x = -Math.PI / 2;
    screen.position.y = h + 0.015;
    screen.userData.keepMaterialInBlueprint = true;
    group.add(screen);

    runtimeHandles.oledCanvas = oledCanvas;
    runtimeHandles.oledCtx = oledCtx;
    runtimeHandles.oledTexture = oledTexture;
    return group;
  }

  if (item.type === 'lcd-16x2') {
    const frame = makePartMesh(new THREE.BoxGeometry(w, h, d), 0x181d26, { roughness: 0.45 });
    frame.position.y = h / 2;
    group.add(frame);

    const lcdCanvas = document.createElement('canvas');
    lcdCanvas.width = 320;
    lcdCanvas.height = 96;
    const lcdCtx = lcdCanvas.getContext('2d');
    lcdCtx.fillStyle = '#092412';
    lcdCtx.fillRect(0, 0, 320, 96);
    const lcdTexture = new THREE.CanvasTexture(lcdCanvas);

    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.88, d * 0.74),
      new THREE.MeshBasicMaterial({ map: lcdTexture })
    );
    screen.rotation.x = -Math.PI / 2;
    screen.position.y = h + 0.015;
    screen.userData.keepMaterialInBlueprint = true;
    group.add(screen);

    runtimeHandles.lcdCtx = lcdCtx;
    runtimeHandles.lcdTexture = lcdTexture;
    return group;
  }

  if (item.type === 'neopixel-strip') {
    runtimeHandles.neopixels = [];
    for (let i = 0; i < 8; i++) {
      const lx = -w * 0.44 + (i / 7) * (w * 0.88);
      const pkg = makePartMesh(new THREE.BoxGeometry(0.42, h * 0.7, 0.42), 0xe2e8f0, { roughness: 0.35 });
      pkg.position.set(lx, h * 0.35, 0);
      group.add(pkg);

      const ledMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0x000000,
        emissiveIntensity: 0,
        roughness: 0.2,
      });
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, h * 0.45, 14), ledMat);
      lens.position.set(lx, h * 0.75, 0);
      lens.userData.isDynamicLed = true;
      lens.userData.realisticColor = 0xffffff;
      group.add(lens);
      runtimeHandles.neopixels.push(ledMat);
    }
    return group;
  }

  if (item.type === 'seven-seg') {
    const body = makePartMesh(new THREE.BoxGeometry(w, h, d), 0x161920, { roughness: 0.5 });
    body.position.y = h / 2;
    group.add(body);

    const segCanvas = document.createElement('canvas');
    segCanvas.width = 256;
    segCanvas.height = 96;
    const segCtx = segCanvas.getContext('2d');
    segCtx.fillStyle = '#090b10';
    segCtx.fillRect(0, 0, 256, 96);
    const segTexture = new THREE.CanvasTexture(segCanvas);

    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.92, d * 0.82),
      new THREE.MeshBasicMaterial({ map: segTexture })
    );
    face.rotation.x = -Math.PI / 2;
    face.position.y = h + 0.015;
    face.userData.keepMaterialInBlueprint = true;
    group.add(face);

    runtimeHandles.segCtx = segCtx;
    runtimeHandles.segTexture = segTexture;
    return group;
  }

  if (item.type === 'ultrasonic') {
    for (const side of [-1, 1]) {
      const xPos = side * w * 0.34;
      const barrel = makePartMesh(new THREE.CylinderGeometry(d * 0.48, d * 0.48, h, 24), 0xc7d0db, { roughness: 0.28, metalness: 0.8 });
      barrel.position.set(xPos, h / 2, 0);
      group.add(barrel);

      const meshGrille = makePartMesh(new THREE.CylinderGeometry(d * 0.38, d * 0.38, 0.04, 20), 0x171c26, { roughness: 0.8 });
      meshGrille.position.set(xPos, h + 0.01, 0);
      group.add(meshGrille);
    }
    return group;
  }

  if (item.type === 'servo-motor') {
    const body = makePartMesh(new THREE.BoxGeometry(w, h * 0.72, d), 0x1d68c4, { roughness: 0.4, transparent: true, opacity: 0.86 });
    body.position.y = h * 0.36;
    group.add(body);

    const ear = makePartMesh(new THREE.BoxGeometry(w * 1.32, 0.14, d), 0x1d68c4, { roughness: 0.4, transparent: true, opacity: 0.86 });
    ear.position.y = h * 0.52;
    group.add(ear);

    const gearCap = makePartMesh(new THREE.CylinderGeometry(d * 0.45, d * 0.45, h * 0.24, 18), 0x1d68c4, { roughness: 0.4 });
    gearCap.position.set(w * 0.24, h * 0.82, 0);
    group.add(gearCap);

    // Rotating 3D white servo horn
    const hornPivot = new THREE.Group();
    hornPivot.position.set(w * 0.24, h * 0.98, 0);
    const hornArm = makePartMesh(new THREE.BoxGeometry(w * 0.65, 0.09, d * 0.32), 0xf8fafc, { roughness: 0.3 });
    hornArm.position.x = w * 0.22;
    const hornHub = makePartMesh(new THREE.CylinderGeometry(d * 0.28, d * 0.28, 0.14, 14), 0xf8fafc, { roughness: 0.3 });
    hornPivot.add(hornArm, hornHub);
    group.add(hornPivot);
    runtimeHandles.servoHorn = hornPivot;
    return group;
  }

  if (item.type === 'relay-box') {
    const cube = makePartMesh(new THREE.BoxGeometry(w, h, d), 0x1261b5, { roughness: 0.38 });
    cube.position.y = h / 2;
    group.add(cube);

    const terminal = makePartMesh(new THREE.BoxGeometry(w * 0.45, h * 0.65, d * 0.9), 0x16803d, { roughness: 0.5 });
    terminal.position.set(w * 0.78, h * 0.32, 0);
    group.add(terminal);

    for (let i = -1; i <= 1; i++) {
      const screw = makePartMesh(new THREE.CylinderGeometry(0.11, 0.11, 0.06, 12), 0xd4d8e0, { metalness: 0.85, roughness: 0.2 });
      screw.position.set(w * 0.78, h * 0.66, i * d * 0.26);
      group.add(screw);
    }
    return group;
  }

  if (item.type === 'sd-slot') {
    const cage = makePartMesh(new THREE.BoxGeometry(w, h, d), 0xc7d0db, { roughness: 0.28, metalness: 0.85 });
    cage.position.y = h / 2;
    group.add(cage);

    const card = makePartMesh(new THREE.BoxGeometry(w * 0.5, h * 0.45, d * 0.72), 0x181b22, { roughness: 0.6 });
    card.position.set(w * 0.48, h * 0.45, 0);
    group.add(card);
    return group;
  }

  if (item.type === 'glass-cover') {
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x8be0ff,
      transparent: true,
      opacity: 0.24,
      roughness: 0.1,
      metalness: 0.1,
      depthWrite: false,
    });
    const glass = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), glassMat);
    glass.position.y = h / 2;
    glass.userData.isCoverLayer = true;
    glass.userData.realisticColor = 0x8be0ff;
    addBlueprintEdges(glass, 0xa8ecff, 0x6ec3ff);
    group.add(glass);
    return group;
  }

  if (item.type === 'rgb-dome') {
    const rgbMat = new THREE.MeshStandardMaterial({
      color: 0xd9e6f5,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.22,
      transparent: true,
      opacity: 0.88,
    });
    const dome = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.42, w * 0.45, h, 20), rgbMat);
    dome.position.y = h / 2;
    dome.userData.realisticColor = 0xd9e6f5;
    dome.userData.isDynamicLed = true;
    addBlueprintEdges(dome, 0x7fd4ff, 0x667892);
    group.add(dome);

    const pointLight = new THREE.PointLight(0x000000, 0, 4.5);
    pointLight.position.y = h + 0.3;
    group.add(pointLight);

    runtimeHandles.rgbMat = rgbMat;
    runtimeHandles.rgbLight = pointLight;
    return group;
  }

  if (item.type === 'piezo-can') {
    const can = makePartMesh(new THREE.CylinderGeometry(w / 2, w / 2, h, 24), 0x16181f, { roughness: 0.45 });
    can.position.y = h / 2;
    group.add(can);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(w * 0.1, w * 0.16, 16),
      new THREE.MeshBasicMaterial({ color: 0x99b3d6, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = h + 0.01;
    group.add(ring);
    return group;
  }

  if (item.type === 'smd-led') {
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0x3b2c10,
      emissive: item.pinBind ? 0xffaa00 : 0x22c55e,
      emissiveIntensity: 0,
      roughness: 0.3,
    });
    const led = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), ledMat);
    led.position.y = h / 2;
    led.userData.realisticColor = 0x3b2c10;
    led.userData.isDynamicLed = true;
    addBlueprintEdges(led, 0xffd57f, 0x453512);
    group.add(led);
    if (item.pinBind) {
      runtimeHandles.pinLeds.set(item.pinBind, ledMat);
    } else {
      runtimeHandles.statusLedMat = ledMat;
    }
    return group;
  }

  if (item.type === 'dht-housing') {
    const body = makePartMesh(new THREE.BoxGeometry(w, h, d), 0xe8eef7, { roughness: 0.55 });
    body.position.y = h / 2;
    group.add(body);
    for (let r = -1; r <= 1; r++) {
      for (let c = -1; c <= 1; c++) {
        const slot = makePartMesh(new THREE.BoxGeometry(w * 0.18, 0.04, d * 0.16), 0x1e293b);
        slot.position.set(c * w * 0.25, h + 0.01, r * d * 0.25);
        group.add(slot);
      }
    }
    return group;
  }

  const box = makePartMesh(new THREE.BoxGeometry(w, h, d), 0x2a3242);
  box.position.y = h / 2;
  group.add(box);
  return group;
}

/**
 * Builds a complete multi-layer 3D board assembly from a manifest.
 */
export function buildBoardAssembly(instanceId, definition) {
  const [wMm, hMm, tMm] = definition.dimensionsMm;
  const width = wMm * MM;
  const depth = hMm * MM;
  const thickness = Math.max(0.08, tMm * MM);

  const root = new THREE.Group();
  root.userData.instanceId = instanceId;
  root.userData.definition = definition;

  const flipGroup = new THREE.Group();
  root.add(flipGroup);

  const layerBase = new THREE.Group();
  const layerPcb = new THREE.Group();
  const layerComponents = new THREE.Group();
  const layerCover = new THREE.Group();
  flipGroup.add(layerBase, layerPcb, layerComponents, layerCover);

  // Layer 0: Base mounting tray + 4 brass standoffs
  const tray = makePartMesh(
    new THREE.BoxGeometry(width + 0.3, 0.08, depth + 0.3),
    0x0a1c42,
    { transparent: true, opacity: 0.55, roughness: 0.6, edgeBlue: 0x4ca3ff, edgeReal: 0x2d3a54 }
  );
  tray.position.y = -0.22;
  layerBase.add(tray);

  const cornerOffsetX = Math.max(0.2, width / 2 - 0.18);
  const cornerOffsetZ = Math.max(0.2, depth / 2 - 0.18);
  const standoffGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.22, 6);
  const screwGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.06, 10);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const standoff = makePartMesh(standoffGeo, 0xd4af37, { metalness: 0.85, roughness: 0.25 });
      standoff.position.set(sx * cornerOffsetX, -0.1, sz * cornerOffsetZ);
      layerBase.add(standoff);

      const screw = makePartMesh(screwGeo, 0xcbd5e1, { metalness: 0.85, roughness: 0.2 });
      screw.position.set(sx * cornerOffsetX, thickness / 2 + 0.05, sz * cornerOffsetZ);
      layerCover.add(screw);
    }
  }

  // Layer 1: PCB Substrate with front/back silkscreen textures
  const frontTex = createSilkscreenTexture(definition, false);
  const backTex = createSilkscreenTexture(definition, true);
  const sideMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(definition.pcbColor || '#0c4a3a'),
    roughness: 0.55,
  });
  sideMat.userData = { realisticColor: new THREE.Color(definition.pcbColor || '#0c4a3a').getHex() };

  const frontMat = new THREE.MeshStandardMaterial({ map: frontTex, roughness: 0.45 });
  const backMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.45 });

  const pcbMaterials = [sideMat, sideMat, frontMat, backMat, sideMat, sideMat];
  const pcbMesh = new THREE.Mesh(new THREE.BoxGeometry(width, thickness, depth), pcbMaterials);
  pcbMesh.userData.isPcbSubstrate = true;
  pcbMesh.userData.instanceId = instanceId;
  pcbMesh.userData.realisticColor = new THREE.Color(definition.pcbColor || '#0c4a3a').getHex();
  addBlueprintEdges(pcbMesh, 0x9be2ff, 0x183042);
  layerPcb.add(pcbMesh);

  // Runtime handles for dynamic visual outputs
  const runtimeHandles = {
    oledCanvas: null,
    oledCtx: null,
    oledTexture: null,
    lcdCtx: null,
    lcdTexture: null,
    segCtx: null,
    segTexture: null,
    neopixels: null,
    servoHorn: null,
    statusLedMat: null,
    rgbMat: null,
    rgbLight: null,
    pinLeds: new Map(),
    pinMeshes: new Map(),
  };

  // Layer 2 & 3: Hardware & optional custom GLB model
  for (const item of definition.hardware || []) {
    const comp = buildHardwareComponent(item, runtimeHandles);
    comp.position.y += thickness / 2;
    if (item.type === 'glass-cover') {
      layerCover.add(comp);
    } else {
      layerComponents.add(comp);
    }
  }

  if (definition.modelUrl) {
    gltfLoader.load(
      definition.modelUrl,
      (gltf) => {
        const model = gltf.scene;
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        box.getSize(size);
        const maxDim = Math.max(size.x, size.z, 0.001);
        const targetDim = Math.max(width, depth);
        model.scale.setScalar(targetDim / maxDim);
        model.position.y = thickness / 2;
        layerComponents.add(model);
      },
      undefined,
      (err) => console.warn('Failed to load custom GLB model:', err)
    );
  }

  // Pins in Layer 2
  const pinGeom = new THREE.CylinderGeometry(0.045, 0.045, 0.34, 10);
  const shroudGeom = new THREE.BoxGeometry(0.22, 0.14, 0.22);

  for (const pin of definition.pins) {
    const px = pin.posMm[0] * MM;
    const pz = pin.posMm[1] * MM;

    const shroud = makePartMesh(shroudGeom, 0x14171f, { roughness: 0.7, edgeBlue: 0x4b93d6, edgeReal: 0x222938 });
    shroud.position.set(px, thickness / 2 + 0.07, pz);
    layerComponents.add(shroud);

    let pinColor = 0xe3be42;
    if (pin.role === 'PWR_OUT' || pin.role === 'PWR_IN') pinColor = 0xff5a5a;
    else if (pin.role === 'GND') pinColor = 0x7b8ea8;

    const pinMat = new THREE.MeshStandardMaterial({
      color: pinColor,
      metalness: 0.7,
      roughness: 0.25,
      emissive: 0x000000,
    });
    const pinMesh = new THREE.Mesh(pinGeom, pinMat);
    pinMesh.position.set(px, thickness / 2 + 0.22, pz);
    pinMesh.userData.isPin = true;
    pinMesh.userData.instanceId = instanceId;
    pinMesh.userData.pin = pin;
    pinMesh.userData.baseColor = pinColor;
    layerComponents.add(pinMesh);

    runtimeHandles.pinMeshes.set(pin.id, pinMesh);
  }

  const selGeom = new THREE.EdgesGeometry(new THREE.BoxGeometry(width + 0.45, 0.04, depth + 0.45));
  const selMat = new THREE.LineBasicMaterial({ color: 0x47f0ff, transparent: true, opacity: 0 });
  const selectionRing = new THREE.LineSegments(selGeom, selMat);
  selectionRing.position.y = -thickness / 2;
  flipGroup.add(selectionRing);

  return {
    instanceId,
    definition,
    root,
    flipGroup,
    layers: { layerBase, layerPcb, layerComponents, layerCover },
    pcbMesh,
    selectionRing,
    runtimeHandles,
    state: {
      flipped: false,
      targetFlipX: 0,
      explodeFactor: 0,
      selected: false,
    },
  };
}

/**
 * Applies Blueprint or Realistic visual mode to a board assembly.
 */
export function applyVisualMode(boardObj, mode) {
  const isBlueprint = mode === 'blueprint';
  boardObj.root.traverse((obj) => {
    if (obj.userData?.isBlueprintEdge) {
      obj.material.color.setHex(
        isBlueprint ? obj.userData.blueprintColor : obj.userData.realisticColor
      );
      obj.material.opacity = isBlueprint ? 0.92 : 0.22;
      return;
    }

    if (!obj.isMesh || obj.userData?.keepMaterialInBlueprint || obj.userData?.isPin) return;

    if (obj.userData?.isPcbSubstrate && Array.isArray(obj.material)) {
      const sideMat = obj.material[0];
      sideMat.color.setHex(isBlueprint ? 0x042878 : obj.userData.realisticColor);
      obj.material[2].color.setHex(isBlueprint ? 0x3b78d8 : 0xffffff);
      obj.material[3].color.setHex(isBlueprint ? 0x3b78d8 : 0xffffff);
      return;
    }

    if (obj.userData?.isDynamicLed) return;

    if (obj.material && typeof obj.material.color?.setHex === 'function') {
      if (isBlueprint) {
        obj.material.color.setHex(obj.userData?.isCoverLayer ? 0x62d2ff : 0x072c80);
        if (!obj.userData?.isCoverLayer) {
          obj.material.transparent = true;
          obj.material.opacity = 0.78;
        }
      } else {
        obj.material.color.setHex(obj.userData?.realisticColor ?? 0x2a3242);
        if (!obj.userData?.isCoverLayer) {
          obj.material.transparent = false;
          obj.material.opacity = 1.0;
        }
      }
    }
  });
}
