/**
 * Strict Electrical Netlist Validator.
 * Builds electrical nets from 3D pin-to-pin wires and gates every peripheral's
 * output until power, ground, voltage levels, and protocol pin bindings are valid.
 */

function pinKey(instanceId, pinId) {
  return `${instanceId}::${pinId}`;
}

class UnionFind {
  constructor() {
    this.parent = new Map();
  }
  find(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let root = this.parent.get(x);
    if (root !== x) {
      root = this.find(root);
      this.parent.set(x, root);
    }
    return root;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/**
 * Checks whether an MCU pin supports a given capability or GPIO fallback.
 * @param {object} mcuPin
 * @param {string} requiredCap
 */
function supportsCapability(mcuPin, requiredCap) {
  if (!mcuPin) return false;
  const caps = Array.isArray(mcuPin.capabilities) ? mcuPin.capabilities : [];
  if (requiredCap === 'DATA_GPIO' || requiredCap === 'SIG_IN') {
    return caps.includes('GPIO') || caps.includes('PWM');
  }
  if (requiredCap === 'PWM') {
    return caps.includes('PWM') || caps.includes('GPIO');
  }
  return caps.includes(requiredCap);
}

/**
 * Validates the entire workbench netlist.
 * @param {Array<{instanceId: string, definition: object}>} boards
 * @param {Array<{id: string, from: [string, string], to: [string, string]}>} wires
 */
export function validateWorkbenchNetlist(boards, wires) {
  const boardMap = new Map();
  const pinLookup = new Map();

  for (const board of boards) {
    boardMap.set(board.instanceId, board);
    for (const pin of board.definition.pins) {
      pinLookup.set(pinKey(board.instanceId, pin.id), {
        board,
        pin,
        key: pinKey(board.instanceId, pin.id),
      });
    }
  }

  const uf = new UnionFind();
  for (const key of pinLookup.keys()) {
    uf.find(key);
  }

  // Group internal GND pins per board onto a shared internal GND net for that board,
  // because all GND header pins on a real PCB share a ground plane.
  for (const board of boards) {
    const gndPins = board.definition.pins.filter((p) => p.role === 'GND');
    for (let i = 1; i < gndPins.length; i++) {
      uf.union(
        pinKey(board.instanceId, gndPins[0].id),
        pinKey(board.instanceId, gndPins[i].id)
      );
    }
  }

  // Connect wires
  for (const wire of wires) {
    const k1 = pinKey(wire.from[0], wire.from[1]);
    const k2 = pinKey(wire.to[0], wire.to[1]);
    if (pinLookup.has(k1) && pinLookup.has(k2)) {
      uf.union(k1, k2);
    }
  }

  // Build nets
  /** @type {Map<string, Array<object>>} */
  const nets = new Map();
  for (const entry of pinLookup.values()) {
    const root = uf.find(entry.key);
    if (!nets.has(root)) nets.set(root, []);
    nets.get(root).push(entry);
  }

  const globalFaults = [];
  const faultedNetRoots = new Set();

  // Analyze each electrical net for shorts, rail conflicts, and overvoltage
  /** @type {Map<string, {hasGnd: boolean, powerVoltages: number[], mcus: Set<string>, pins: Array<object>}>} */
  const netInfo = new Map();

  for (const [root, members] of nets.entries()) {
    const hasGnd = members.some((m) => m.pin.role === 'GND');
    const powerOutputs = members
      .filter((m) => m.pin.role === 'PWR_OUT' && typeof m.pin.voltageOut === 'number')
      .map((m) => m.pin.voltageOut);
    const uniqueVoltages = [...new Set(powerOutputs)];
    const mcus = new Set(
      members.filter((m) => m.board.definition.category === 'mcu').map((m) => m.board.instanceId)
    );

    if (hasGnd && uniqueVoltages.length > 0) {
      globalFaults.push(
        `SHORT CIRCUIT: ${uniqueVoltages.join('/')}V power rail is shorted directly to GND.`
      );
      faultedNetRoots.add(root);
    }

    if (uniqueVoltages.length > 1) {
      globalFaults.push(
        `RAIL CONFLICT: Multiple power rails (${uniqueVoltages.join('V & ')}V) are shorted together.`
      );
      faultedNetRoots.add(root);
    }

    // Overvoltage check: e.g. 5V applied to a 3.3V-max GPIO/pin
    const maxPresentV = uniqueVoltages.length > 0
      ? Math.max(...uniqueVoltages)
      : members.reduce((acc, m) => {
          if (m.board.definition.category === 'mcu' && m.pin.role === 'GPIO') {
            return Math.max(acc, m.board.definition.logicVoltage || 3.3);
          }
          return acc;
        }, 0);

    if (maxPresentV > 0) {
      for (const m of members) {
        if (m.pin.role === 'PWR_OUT' || m.pin.role === 'GND') continue;
        const limit = typeof m.pin.maxV === 'number'
          ? m.pin.maxV
          : (Array.isArray(m.pin.voltage) ? m.pin.voltage[1] : 5.5);
        if (maxPresentV > limit + 0.05) {
          globalFaults.push(
            `OVERVOLTAGE: ${maxPresentV.toFixed(1)}V applied to ${m.board.definition.name} (${m.pin.id}, max ${limit.toFixed(1)}V).`
          );
          faultedNetRoots.add(root);
        }
      }
    }

    netInfo.set(root, {
      hasGnd,
      powerVoltages: uniqueVoltages,
      mcus,
      pins: members,
    });
  }

  // Flag faulted wires
  const faultedWireIds = new Set();
  for (const wire of wires) {
    const r1 = uf.find(pinKey(wire.from[0], wire.from[1]));
    const r2 = uf.find(pinKey(wire.to[0], wire.to[1]));
    if (faultedNetRoots.has(r1) || faultedNetRoots.has(r2)) {
      faultedWireIds.add(wire.id);
    }
  }

  // Validate each peripheral PCB independently
  const mcuBoards = boards.filter((b) => b.definition.category === 'mcu');
  const pcbBoards = boards.filter((b) => b.definition.category === 'pcb');

  /** @type {Map<string, {valid: boolean, errors: string[], hostMcuId: string | null, bindings: Record<string, {mcuPin: string, netRoot: string}>, supplyVoltage: number | null}>} */
  const peripheralResults = new Map();

  for (const pcb of pcbBoards) {
    const errors = [];
    const bindings = {};
    let supplyVoltage = null;
    const candidateMcuCounts = new Map();

    const pSpec = pcb.definition.peripheral || { type: 'generic', requires: [] };
    const requires = Array.isArray(pSpec.requires) ? pSpec.requires : [];
    const pcbPinsById = new Map(pcb.definition.pins.map((p) => [p.id, p]));

    // Check if any pin on this PCB sits on a globally faulted net
    for (const pin of pcb.definition.pins) {
      const root = uf.find(pinKey(pcb.instanceId, pin.id));
      if (faultedNetRoots.has(root)) {
        errors.push(`Pin ${pin.id} is on a shorted or overvoltage net.`);
      }
    }

    // Helper to track which MCU owns the net
    const recordMcuOnNet = (root) => {
      const info = netInfo.get(root);
      if (!info) return;
      for (const mcuId of info.mcus) {
        candidateMcuCounts.set(mcuId, (candidateMcuCounts.get(mcuId) || 0) + 1);
      }
    };

    // 1. Validate GND if required
    if (requires.includes('GND')) {
      const gndPin = pcbPinsById.get('GND');
      const gndRoot = gndPin ? uf.find(pinKey(pcb.instanceId, gndPin.id)) : null;
      const gndInfo = gndRoot ? netInfo.get(gndRoot) : null;
      const sharesMcuGnd = gndInfo && gndInfo.pins.some(
        (m) => m.board.definition.category === 'mcu' && m.pin.role === 'GND'
      );
      if (!sharesMcuGnd) {
        errors.push('Missing GND connection to an MCU ground pin.');
      } else {
        recordMcuOnNet(gndRoot);
      }
    }

    // 2. Validate VCC if required
    if (requires.includes('VCC')) {
      const vccPin = pcbPinsById.get('VCC');
      const vccRoot = vccPin ? uf.find(pinKey(pcb.instanceId, vccPin.id)) : null;
      const vccInfo = vccRoot ? netInfo.get(vccRoot) : null;
      if (!vccInfo || vccInfo.powerVoltages.length === 0) {
        errors.push('Missing VCC power supply (connect to MCU 3.3V or 5V).');
      } else {
        const v = vccInfo.powerVoltages[0];
        const [minV, maxV] = Array.isArray(vccPin.voltage) ? vccPin.voltage : [3.0, 5.5];
        if (v < minV - 0.05 || v > maxV + 0.05) {
          errors.push(`VCC is ${v.toFixed(1)}V, outside allowed ${minV}–${maxV}V range.`);
        } else {
          supplyVoltage = v;
          recordMcuOnNet(vccRoot);
        }
      }
    }

    // 3. Validate Signal Pins (requires minus GND/VCC + optional channels for RGB)
    const signalPinIds = [
      ...requires.filter((id) => id !== 'GND' && id !== 'VCC'),
      ...(Array.isArray(pSpec.channels) ? pSpec.channels : []),
    ];

    const usedSignalNets = new Map();
    let connectedChannels = 0;

    for (const sigId of signalPinIds) {
      const sigPin = pcbPinsById.get(sigId);
      if (!sigPin) continue;
      const isOptionalChannel = Array.isArray(pSpec.channels) && pSpec.channels.includes(sigId);
      const sigRoot = uf.find(pinKey(pcb.instanceId, sigId));
      const sigInfo = netInfo.get(sigRoot);

      // Find connected MCU GPIO pins on this net
      const mcuPinsOnNet = sigInfo
        ? sigInfo.pins.filter(
            (m) => m.board.definition.category === 'mcu' && m.pin.role === 'GPIO'
          )
        : [];

      if (mcuPinsOnNet.length === 0) {
        if (!isOptionalChannel) {
          errors.push(`Pin ${sigId} is not connected to an MCU GPIO/bus pin.`);
        }
        continue;
      }

      if (usedSignalNets.has(sigRoot)) {
        errors.push(`Signal short: ${sigId} and ${usedSignalNets.get(sigRoot)} share the same wire/net.`);
        continue;
      }
      usedSignalNets.set(sigRoot, sigId);

      // Check capability match (I2C_SDA, I2C_SCL, UART_TX/RX crossover, GPIO)
      let requiredCap = sigPin.role;
      if (sigPin.role === 'UART_TX') requiredCap = 'UART_RX';
      else if (sigPin.role === 'UART_RX') requiredCap = 'UART_TX';

      const matchingMcuPin = mcuPinsOnNet.find((m) => supportsCapability(m.pin, requiredCap));
      if (!matchingMcuPin) {
        const connectedLabels = mcuPinsOnNet.map((m) => m.pin.id).join(', ');
        errors.push(
          `${sigId} requires ${requiredCap}, but is wired to ${connectedLabels}.`
        );
        continue;
      }

      connectedChannels++;
      recordMcuOnNet(sigRoot);
      bindings[sigId] = {
        mcuId: matchingMcuPin.board.instanceId,
        mcuPin: matchingMcuPin.pin.id,
        netRoot: sigRoot,
      };
    }

    if (Array.isArray(pSpec.channels) && pSpec.channels.length > 0 && connectedChannels === 0) {
      errors.push(`Connect at least one channel (${pSpec.channels.join('/')}) to an MCU GPIO pin.`);
    }

    // Ensure all bound pins come from the same host MCU when multiple MCUs are present
    const boundMcus = [...new Set(Object.values(bindings).map((b) => b.mcuId))];
    if (boundMcus.length > 1) {
      errors.push('Signal pins are split across multiple different microcontrollers.');
    }

    let hostMcuId = boundMcus[0] || null;
    if (!hostMcuId && candidateMcuCounts.size > 0) {
      hostMcuId = [...candidateMcuCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }

    // Verify all signal bindings share the same MCU that supplies power/GND if applicable
    if (hostMcuId && errors.length === 0 && mcuBoards.length > 1) {
      const gndPin = pcbPinsById.get('GND');
      if (requires.includes('GND') && gndPin) {
        const gndInfo = netInfo.get(uf.find(pinKey(pcb.instanceId, 'GND')));
        const hasHostGnd = gndInfo?.pins.some(
          (m) => m.board.instanceId === hostMcuId && m.pin.role === 'GND'
        );
        if (!hasHostGnd) {
          errors.push('GND must connect to the same MCU driving the signals.');
        }
      }
    }

    peripheralResults.set(pcb.instanceId, {
      valid: errors.length === 0 && globalFaults.length === 0,
      errors,
      hostMcuId,
      bindings,
      supplyVoltage,
    });
  }

  return {
    globalFaults,
    faultedWireIds,
    peripheralResults,
    allValid:
      globalFaults.length === 0 &&
      pcbBoards.length > 0 &&
      Array.from(peripheralResults.values()).every((r) => r.valid),
  };
}
