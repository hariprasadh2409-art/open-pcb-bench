# Open PCB Bench

An open-source 3D microcontroller and PCB workbench featuring **Blueprint & Realistic 3D rendering**, **exploded layer assembly & flip inspection**, **pin-to-pin 3D wiring**, **strict electrical netlist validation**, and **gated live simulation** (output stays off unless your circuit is wired correctly).

## Features
- **Universal Part Manifest System (`parts/*.json`):** Load any microcontroller or breakout PCB via JSON manifests (plus optional `.glb`/`.gltf` 3D models via the built-in **Import Custom PCB / MCU** modal).
- **3D Blueprint & Realistic Modes:** Switch between cobalt technical blueprint wireframes and realistic solder-mask PBR hardware.
- **Exploded Assembly & Flip Inspection:** Separate hardware into `base`, `pcb`, `components`, and `cover` layers along the Z/Y axis, or flip any board 180° to inspect rear pads.
- **Strict Netlist Validator (Output Gate):**
  - Detects `VCC`–`GND` shorts and `5V` → `3.3V` overvoltage faults.
  - Enforces common `GND`, valid supply voltage ranges, `I2C` (`SDA`/`SCL`) bus mapping, `UART` (`TX ↔ RX`), and `GPIO`/`PWM` pin bindings.
  - Peripherals (3D OLED screen, RGB LED, DHT22 telemetry, Piezo buzzer, Serial Monitor) remain **powered off** until every required connection passes validation.
- **Dual Simulation Runtime:**
  - **Behavioral / Preset Simulation** for Arduino Uno, ESP32 DevKit, RP2040 Pico, and custom MCUs.
  - **Real `avr8js` ATmega328P CPU Execution** for Arduino Uno—run built-in AVR machine programs or load your own compiled `.hex` firmware.

## Quick Start (Zero Build Required)

### Option A: Windows PowerShell (No Node.js needed)
```powershell
powershell -ExecutionPolicy Bypass -File .\serve.ps1
```
Then open `http://localhost:4173/`.

### Option B: Python or Node.js
```bash
python -m http.server 4173
# or
npm install && npm run dev
```

## Adding Your Own Microcontroller or PCB
Create a JSON manifest in `parts/` (or paste/upload it in the UI via **+ Import Custom Part**):

```json
{
  "id": "my-custom-sensor",
  "name": "Custom I2C Sensor",
  "category": "pcb",
  "dimensionsMm": [28, 22, 1.6],
  "pcbColor": "#0f5c43",
  "logicVoltage": 3.3,
  "supplyRangeV": [3.0, 5.5],
  "peripheral": {
    "type": "oled-i2c",
    "requires": ["VCC", "GND", "SDA", "SCL"]
  },
  "pins": [
    { "id": "VCC", "label": "VCC", "role": "PWR_IN", "voltage": [3.0, 5.5], "posMm": [-3.81, 8.5] },
    { "id": "GND", "label": "GND", "role": "GND", "posMm": [-1.27, 8.5] },
    { "id": "SCL", "label": "SCL", "role": "I2C_SCL", "maxV": 5.5, "posMm": [1.27, 8.5] },
    { "id": "SDA", "label": "SDA", "role": "I2C_SDA", "maxV": 5.5, "posMm": [3.81, 8.5] }
  ]
}
```

You can also include `"modelUrl": "https://.../board.glb"` (or attach a local `.glb`/`.gltf` file in the importer) to render a custom KiCad/Blender 3D mesh!

## License
MIT
