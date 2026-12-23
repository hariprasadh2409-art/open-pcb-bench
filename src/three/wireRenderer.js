import * as THREE from 'three';

/**
 * Renders 3D curved jumper wires between connected pin meshes.
 * Automatically tracks board dragging, exploded layers, and flipped boards.
 */
export class WireRenderer {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    /** @type {Map<string, {mesh: THREE.Mesh, wire: object}>} */
    this.wireObjects = new Map();
    this.curvePoints = 24;
  }

  getWireColor(fromPin, isFaulted) {
    if (isFaulted) return 0xff2b4e;
    if (fromPin?.role === 'GND') return 0x475569;
    if (fromPin?.role === 'PWR_OUT' || fromPin?.role === 'PWR_IN') return 0xef4444;
    if (fromPin?.capabilities?.includes('I2C_SDA') || fromPin?.role === 'I2C_SDA') return 0x38bdf8;
    if (fromPin?.capabilities?.includes('I2C_SCL') || fromPin?.role === 'I2C_SCL') return 0xfbbf24;
    return 0x22d3ee;
  }

  sync(wires, boardMap, faultedWireIds, selectedWireId) {
    const activeIds = new Set(wires.map((w) => w.id));

    // Remove deleted wires
    for (const [id, entry] of this.wireObjects.entries()) {
      if (!activeIds.has(id)) {
        this.group.remove(entry.mesh);
        entry.mesh.geometry.dispose();
        entry.mesh.material.dispose();
        this.wireObjects.delete(id);
      }
    }

    const p1 = new THREE.Vector3();
    const p2 = new THREE.Vector3();

    for (const wire of wires) {
      const b1 = boardMap.get(wire.from[0]);
      const b2 = boardMap.get(wire.to[0]);
      if (!b1 || !b2) continue;

      const m1 = b1.runtimeHandles.pinMeshes.get(wire.from[1]);
      const m2 = b2.runtimeHandles.pinMeshes.get(wire.to[1]);
      if (!m1 || !m2) continue;

      m1.getWorldPosition(p1);
      m2.getWorldPosition(p2);

      const dist = p1.distanceTo(p2);
      const archHeight = Math.min(3.5, Math.max(0.8, dist * 0.28));
      const mid1 = p1.clone().lerp(p2, 0.25);
      const mid2 = p1.clone().lerp(p2, 0.75);
      mid1.y += archHeight;
      mid2.y += archHeight;

      const curve = new THREE.CatmullRomCurve3([p1.clone(), mid1, mid2, p2.clone()]);
      const radius = wire.id === selectedWireId ? 0.052 : 0.036;
      const geom = new THREE.TubeGeometry(curve, this.curvePoints, radius, 8, false);

      const isFaulted = faultedWireIds.has(wire.id);
      const color = this.getWireColor(m1.userData.pin, isFaulted);

      let entry = this.wireObjects.get(wire.id);
      if (!entry) {
        const mat = new THREE.MeshStandardMaterial({
          color,
          roughness: 0.35,
          metalness: 0.1,
          emissive: isFaulted ? 0xff1e42 : 0x000000,
          emissiveIntensity: isFaulted ? 0.75 : 0,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData.isWire = true;
        mesh.userData.wireId = wire.id;
        this.group.add(mesh);
        entry = { mesh, wire };
        this.wireObjects.set(wire.id, entry);
      } else {
        entry.mesh.geometry.dispose();
        entry.mesh.geometry = geom;
        entry.mesh.material.color.setHex(color);
        entry.mesh.material.emissive.setHex(
          isFaulted ? 0xff1e42 : wire.id === selectedWireId ? 0x38bdf8 : 0x000000
        );
        entry.mesh.material.emissiveIntensity = isFaulted ? 0.8 : wire.id === selectedWireId ? 0.5 : 0;
      }
    }
  }
}
