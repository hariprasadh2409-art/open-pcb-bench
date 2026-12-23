/**
 * Part Registry & Custom Manifest Loader.
 * Manages built-in hardware definitions from parts/catalog.json and
 * validates/stores user-imported JSON manifests (+ optional GLB/GLTF models).
 */

const REQUIRED_FIELDS = ['id', 'name', 'category', 'dimensionsMm', 'pins'];

export class PartRegistry {
  constructor() {
    /** @type {Map<string, object>} */
    this.definitions = new Map();
    this.presets = [];
  }

  async loadCatalog(catalogUrl = './parts/catalog.json') {
    const res = await fetch(catalogUrl);
    if (!res.ok) {
      throw new Error(`Failed to load catalog (${res.status})`);
    }
    const catalog = await res.json();
    this.presets = Array.isArray(catalog.presets) ? catalog.presets : [];

    const partPromises = (catalog.parts || []).map(async (partPath) => {
      const partRes = await fetch(`./${partPath}`);
      if (!partRes.ok) {
        throw new Error(`Failed to load part manifest: ${partPath}`);
      }
      const def = await partRes.json();
      this.registerDefinition(def);
    });

    await Promise.all(partPromises);
    return this;
  }

  /**
   * Validates and registers a board or peripheral PCB manifest.
   * @param {object} rawDef
   * @returns {object} Normalized definition
   */
  registerDefinition(rawDef) {
    if (!rawDef || typeof rawDef !== 'object') {
      throw new Error('Manifest must be a JSON object.');
    }
    for (const field of REQUIRED_FIELDS) {
      if (rawDef[field] === undefined || rawDef[field] === null) {
        throw new Error(`Manifest missing required field: "${field}"`);
      }
    }
    if (!['mcu', 'pcb'].includes(rawDef.category)) {
      throw new Error(`"category" must be "mcu" or "pcb" (got "${rawDef.category}")`);
    }
    if (!Array.isArray(rawDef.dimensionsMm) || rawDef.dimensionsMm.length !== 3) {
      throw new Error('"dimensionsMm" must be [width, height, thickness] in mm.');
    }
    if (!Array.isArray(rawDef.pins) || rawDef.pins.length === 0) {
      throw new Error('"pins" must be a non-empty array.');
    }

    const seenPins = new Set();
    const normalizedPins = rawDef.pins.map((pin, idx) => {
      if (!pin.id || !pin.role || !Array.isArray(pin.posMm) || pin.posMm.length < 2) {
        throw new Error(`Pin #${idx} must define id, role, and posMm: [x, y].`);
      }
      if (seenPins.has(pin.id)) {
        throw new Error(`Duplicate pin id "${pin.id}" in "${rawDef.id}".`);
      }
      seenPins.add(pin.id);
      return {
        label: pin.id,
        capabilities: [],
        maxV: 5.5,
        ...pin,
      };
    });

    const normalized = {
      subtitle: rawDef.category === 'mcu' ? 'Custom Microcontroller' : 'Custom PCB Module',
      group: rawDef.group || (rawDef.category === 'mcu' ? 'mcu' : 'sensor'),
      logicVoltage: 3.3,
      pcbColor: '#0e4d3a',
      hardware: [],
      silkscreen: {
        title: rawDef.name.toUpperCase(),
        chipLabel: rawDef.id.toUpperCase(),
        backNote: `${rawDef.dimensionsMm[0]}x${rawDef.dimensionsMm[1]}mm · OPEN PCB BENCH`,
      },
      ...rawDef,
      pins: normalizedPins,
    };

    this.definitions.set(normalized.id, normalized);
    return normalized;
  }

  get(partId) {
    return this.definitions.get(partId) || null;
  }

  listByCategory(category) {
    return Array.from(this.definitions.values()).filter((d) => d.category === category);
  }

  listAll() {
    return Array.from(this.definitions.values());
  }
}
