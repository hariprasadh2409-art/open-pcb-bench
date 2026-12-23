import * as THREE from 'three';
import { AVRRunner } from './avrRunner.js';

/**
 * Simulation Engine with strict Netlist Output Gate.
 * - Executes AVR8js for ATmega328P MCUs (Uno / Nano) and behavioral timing for ESP32/ESP8266/RP2040/STM32.
 * - Every peripheral PCB ONLY illuminates/renders/moves/outputs telemetry when netlist validation passes.
 */
export class SimulationEngine {
  constructor() {
    this.running = true;
    this.avrProgramId = 'rgb-chaser';
    this.customHex = null;
    this.muted = true;
    this.elapsedSec = 0;

    /** @type {Map<string, AVRRunner>} */
    this.avrRunners = new Map();
    this.serialLogs = [];
    this.onSerialUpdate = null;

    this._audioCtx = null;
    this._osc = null;
    this._gain = null;
    this._lastLogTime = 0;
  }

  pushLog(line) {
    const ts = new Date().toLocaleTimeString([], { hour12: false });
    this.serialLogs.push(`${ts}  ${line}`);
    if (this.serialLogs.length > 60) {
      this.serialLogs.shift();
    }
    if (this.onSerialUpdate) {
      this.onSerialUpdate(this.serialLogs);
    }
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted && this._gain) {
      this._gain.gain.value = 0;
    }
  }

  setAvrProgram(programId, hexText = null) {
    this.avrProgramId = programId;
    this.customHex = hexText;
    for (const runner of this.avrRunners.values()) {
      runner.loadProgram(programId, hexText);
    }
    this.pushLog(`Firmware loaded: ${programId}`);
  }

  resetAll() {
    this.elapsedSec = 0;
    for (const runner of this.avrRunners.values()) {
      runner.reset();
    }
    this.pushLog('MCU simulation reset.');
  }

  ensureAudio() {
    if (this.muted) return null;
    if (!this._audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this._audioCtx = new AudioCtx();
      this._osc = this._audioCtx.createOscillator();
      this._osc.type = 'triangle';
      this._gain = this._audioCtx.createGain();
      this._gain.gain.value = 0;
      this._osc.connect(this._gain);
      this._gain.connect(this._audioCtx.destination);
      this._osc.start();
    }
    if (this._audioCtx.state === 'suspended') {
      this._audioCtx.resume().catch(() => {});
    }
    return { osc: this._osc, gain: this._gain };
  }

  sampleMcuPin(mcuBoard, pinId) {
    if (!this.running || !mcuBoard) return 0;
    const def = mcuBoard.definition;
    const pinDef = def.pins.find((p) => p.id === pinId);

    if (def.mcu?.avr8jsSupported) {
      const runner = this.avrRunners.get(mcuBoard.instanceId);
      if (runner && pinDef?.avrPort) {
        return runner.isPinHigh(pinDef.avrPort, pinDef.avrBit) ? 1 : 0;
      }
    }

    const idx = Math.max(0, def.pins.findIndex((p) => p.id === pinId));
    const phase = Math.floor(this.elapsedSec * 2.2) % 7;
    const mask = (phase + 1) >> (idx % 3);
    return (mask & 1) === 1 ? 1 : 0;
  }

  update(dt, boardMap, validation) {
    if (this.running) {
      this.elapsedSec += dt;
    }

    // Sync AVR8js runners to active ATmega328P MCU instances
    const activeAvrIds = new Set();
    for (const [id, boardObj] of boardMap.entries()) {
      if (boardObj.definition.mcu?.avr8jsSupported) {
        activeAvrIds.add(id);
        if (!this.avrRunners.has(id)) {
          const runner = new AVRRunner();
          runner.loadProgram(this.avrProgramId, this.customHex);
          runner.onSerialLine = (line) => {
            if (validation.globalFaults.length === 0) {
              this.pushLog(line);
            }
          };
          this.avrRunners.set(id, runner);
        }
        if (this.running && validation.globalFaults.length === 0) {
          this.avrRunners.get(id).step(48000);
        }
      }
    }
    for (const id of this.avrRunners.keys()) {
      if (!activeAvrIds.has(id)) {
        this.avrRunners.delete(id);
      }
    }

    // Update onboard MCU LEDs
    for (const boardObj of boardMap.values()) {
      if (boardObj.definition.category !== 'mcu') continue;
      for (const [pinId, ledMat] of boardObj.runtimeHandles.pinLeds.entries()) {
        const high =
          validation.globalFaults.length === 0 && this.sampleMcuPin(boardObj, pinId) > 0.5;
        ledMat.emissiveIntensity = high ? 1.8 : 0.0;
      }
    }

    let buzzerActiveFreq = 0;
    const telemetry = [];
    const shouldEmitTelemetryLog = this.elapsedSec - this._lastLogTime > 3.5;
    if (shouldEmitTelemetryLog) {
      this._lastLogTime = this.elapsedSec;
    }

    for (const [pcbId, pcbObj] of boardMap.entries()) {
      if (pcbObj.definition.category !== 'pcb') continue;
      const res = validation.peripheralResults.get(pcbId);
      const isValid = Boolean(res?.valid) && this.running;
      const hostMcu = res?.hostMcuId ? boardMap.get(res.hostMcuId) : null;
      const pType = pcbObj.definition.peripheral?.type || 'generic';

      if (pcbObj.runtimeHandles.statusLedMat) {
        pcbObj.runtimeHandles.statusLedMat.emissiveIntensity = isValid ? 1.6 : 0;
      }

      if (pType === 'oled-i2c') {
        this._renderOled(pcbObj, isValid, hostMcu, res, boardMap, validation);
      } else if (pType === 'lcd-16x2') {
        this._renderLcd16x2(pcbObj, isValid, hostMcu, res, boardMap, validation);
      } else if (pType === 'rgb-led') {
        this._renderRgbLed(pcbObj, isValid, hostMcu, res);
      } else if (pType === 'neopixel') {
        this._renderNeoPixel(pcbObj, isValid);
      } else if (pType === 'seven-seg') {
        this._renderSevenSeg(pcbObj, isValid);
      } else if (pType === 'servo') {
        this._renderServo(pcbObj, isValid, hostMcu, res);
      } else if (pType === 'relay') {
        const active =
          isValid && hostMcu && res?.bindings?.IN
            ? this.sampleMcuPin(hostMcu, res.bindings.IN.mcuPin) > 0.5
            : false;
        if (pcbObj.runtimeHandles.statusLedMat) {
          pcbObj.runtimeHandles.statusLedMat.emissive.setHex(active ? 0x22c55e : 0xef4444);
          pcbObj.runtimeHandles.statusLedMat.emissiveIntensity = isValid ? 1.8 : 0;
        }
        telemetry.push({
          id: pcbId,
          name: pcbObj.definition.name,
          valid: isValid,
          reading: isValid ? (active ? 'COIL ENERGIZED (NO CLOSED)' : 'COIL IDLE (NC)') : 'OUTPUT BLOCKED',
        });
      } else if (pType === 'buzzer') {
        if (isValid && hostMcu && res?.bindings?.SIG) {
          const sigHigh = this.sampleMcuPin(hostMcu, res.bindings.SIG.mcuPin) > 0.5;
          if (sigHigh) {
            buzzerActiveFreq = 587.33 + ((Math.floor(this.elapsedSec * 2) % 3) * 110);
          }
        }
      } else if (pType === 'dht22') {
        const tempC = (24.2 + Math.sin(this.elapsedSec * 0.6) * 0.8).toFixed(1);
        const hum = (49.5 + Math.cos(this.elapsedSec * 0.4) * 2.1).toFixed(1);
        telemetry.push({
          id: pcbId,
          name: pcbObj.definition.name,
          valid: isValid,
          reading: isValid ? `${tempC} °C  |  ${hum} %RH` : 'OUTPUT BLOCKED (Check wiring)',
        });
        if (isValid && shouldEmitTelemetryLog) {
          this.pushLog(`[DHT22 -> ${res.bindings.DATA?.mcuPin}] ${tempC}C, ${hum}%RH`);
        }
      } else if (pType === 'ultrasonic') {
        const distCm = (42.0 + Math.sin(this.elapsedSec * 1.1) * 26.0).toFixed(1);
        telemetry.push({
          id: pcbId,
          name: pcbObj.definition.name,
          valid: isValid,
          reading: isValid ? `Range: ${distCm} cm` : 'OUTPUT BLOCKED (Check wiring)',
        });
        if (isValid && shouldEmitTelemetryLog) {
          this.pushLog(`[HC-SR04] Distance = ${distCm} cm`);
        }
      } else if (pType === 'bmp280') {
        const hpa = (1013.2 + Math.sin(this.elapsedSec * 0.35) * 1.4).toFixed(2);
        const altM = (118.4 + Math.cos(this.elapsedSec * 0.35) * 2.0).toFixed(1);
        telemetry.push({
          id: pcbId,
          name: pcbObj.definition.name,
          valid: isValid,
          reading: isValid ? `${hpa} hPa  |  ${altM} m` : 'OUTPUT BLOCKED (Check wiring)',
        });
      } else if (pType === 'mpu6050') {
        const gx = (Math.sin(this.elapsedSec * 1.3) * 12.4).toFixed(1);
        const gy = (Math.cos(this.elapsedSec * 0.9) * 8.2).toFixed(1);
        telemetry.push({
          id: pcbId,
          name: pcbObj.definition.name,
          valid: isValid,
          reading: isValid ? `Pitch: ${gx}°  Roll: ${gy}°` : 'OUTPUT BLOCKED (Check wiring)',
        });
      } else if (pType === 'microsd') {
        telemetry.push({
          id: pcbId,
          name: pcbObj.definition.name,
          valid: isValid,
          reading: isValid ? 'SPI FAT32 MOUNTED · LOGGING' : 'SPI LOCKED (Check CS/MOSI/MISO/SCK)',
        });
      }
    }

    if (buzzerActiveFreq > 0 && !this.muted) {
      const audio = this.ensureAudio();
      if (audio) {
        audio.osc.frequency.setTargetAtTime(buzzerActiveFreq, this._audioCtx.currentTime, 0.01);
        audio.gain.gain.setTargetAtTime(0.04, this._audioCtx.currentTime, 0.01);
      }
    } else if (this._gain) {
      this._gain.gain.setTargetAtTime(0, this._audioCtx?.currentTime || 0, 0.02);
    }

    return telemetry;
  }

  _renderRgbLed(pcbObj, isValid, hostMcu, res) {
    const { rgbMat, rgbLight } = pcbObj.runtimeHandles;
    if (!rgbMat) return;
    if (!isValid || !hostMcu) {
      rgbMat.emissive.setHex(0x000000);
      rgbMat.emissiveIntensity = 0;
      if (rgbLight) rgbLight.intensity = 0;
      return;
    }
    const r = res.bindings.R ? this.sampleMcuPin(hostMcu, res.bindings.R.mcuPin) : 0;
    const g = res.bindings.G ? this.sampleMcuPin(hostMcu, res.bindings.G.mcuPin) : 0;
    const b = res.bindings.B ? this.sampleMcuPin(hostMcu, res.bindings.B.mcuPin) : 0;
    rgbMat.emissive.setRGB(r, g, b);
    rgbMat.emissiveIntensity = r || g || b ? 2.2 : 0.0;
    if (rgbLight) {
      rgbLight.color.setRGB(r, g, b);
      rgbLight.intensity = r || g || b ? 1.8 : 0;
    }
  }

  _renderNeoPixel(pcbObj, isValid) {
    const leds = pcbObj.runtimeHandles.neopixels;
    if (!leds) return;
    const color = new THREE.Color();
    for (let i = 0; i < leds.length; i++) {
      if (!isValid) {
        leds[i].emissive.setHex(0x000000);
        leds[i].emissiveIntensity = 0;
      } else {
        const hue = ((this.elapsedSec * 0.45 + i / leds.length) % 1 + 1) % 1;
        color.setHSL(hue, 0.95, 0.5);
        leds[i].emissive.copy(color);
        leds[i].emissiveIntensity = 2.0;
      }
    }
  }

  _renderSevenSeg(pcbObj, isValid) {
    const { segCtx, segTexture } = pcbObj.runtimeHandles;
    if (!segCtx || !segTexture) return;
    segCtx.fillStyle = '#090b10';
    segCtx.fillRect(0, 0, 256, 96);
    if (isValid) {
      const val = String(Math.floor(this.elapsedSec * 10) % 10000).padStart(4, '0');
      segCtx.fillStyle = '#ff2947';
      segCtx.font = 'bold 58px monospace';
      segCtx.textAlign = 'center';
      segCtx.fillText(`${val.slice(0, 2)}:${val.slice(2)}`, 128, 66);
    }
    segTexture.needsUpdate = true;
  }

  _renderServo(pcbObj, isValid, hostMcu, res) {
    const horn = pcbObj.runtimeHandles.servoHorn;
    if (!horn) return;
    if (!isValid || !hostMcu) {
      horn.rotation.y = 0;
      return;
    }
    const pulseBias = res?.bindings?.PWM
      ? this.sampleMcuPin(hostMcu, res.bindings.PWM.mcuPin) * 0.25
      : 0;
    horn.rotation.y = Math.sin(this.elapsedSec * 2.0) * 1.2 + pulseBias;
  }

  _renderLcd16x2(pcbObj, isValid, hostMcu, res, boardMap, validation) {
    const { lcdCtx, lcdTexture } = pcbObj.runtimeHandles;
    if (!lcdCtx || !lcdTexture) return;
    const w = 320;
    const h = 96;
    if (!isValid || !hostMcu) {
      lcdCtx.fillStyle = '#07140d';
      lcdCtx.fillRect(0, 0, w, h);
      lcdTexture.needsUpdate = true;
      return;
    }
    lcdCtx.fillStyle = '#1775d1';
    lcdCtx.fillRect(0, 0, w, h);
    lcdCtx.strokeStyle = '#60a5fa';
    lcdCtx.strokeRect(4, 4, w - 8, h - 8);

    lcdCtx.fillStyle = '#eef8ff';
    lcdCtx.font = 'bold 20px monospace';
    lcdCtx.fillText('HP INDUSTRIES OK', 16, 36);

    let line2 = `I2C:${res.bindings.SDA?.mcuPin}/${res.bindings.SCL?.mcuPin}`;
    for (const [otherId, otherObj] of boardMap.entries()) {
      if (otherObj.definition.peripheral?.type === 'ultrasonic') {
        const otherRes = validation.peripheralResults.get(otherId);
        if (otherRes?.valid && otherRes.hostMcuId === hostMcu.instanceId) {
          const distCm = (42.0 + Math.sin(this.elapsedSec * 1.1) * 26.0).toFixed(1);
          line2 = `DIST: ${distCm} cm`;
        }
      }
    }
    lcdCtx.fillText(line2.slice(0, 16), 16, 72);
    lcdTexture.needsUpdate = true;
  }

  _renderOled(pcbObj, isValid, hostMcu, res, boardMap, validation) {
    const { oledCtx, oledTexture } = pcbObj.runtimeHandles;
    if (!oledCtx || !oledTexture) return;

    const w = 256;
    const h = 128;

    if (!isValid || !hostMcu) {
      oledCtx.fillStyle = '#020408';
      oledCtx.fillRect(0, 0, w, h);
      oledTexture.needsUpdate = true;
      return;
    }

    oledCtx.fillStyle = '#030812';
    oledCtx.fillRect(0, 0, w, h);

    oledCtx.fillStyle = '#ffd15c';
    oledCtx.font = 'bold 14px monospace';
    oledCtx.fillText(`HOST: ${hostMcu.definition.name.slice(0, 18)}`, 10, 19);
    oledCtx.fillRect(8, 26, w - 16, 2);

    oledCtx.fillStyle = '#5eead4';
    oledCtx.font = '13px monospace';
    const sdaPin = res.bindings.SDA?.mcuPin || '-';
    const sclPin = res.bindings.SCL?.mcuPin || '-';
    oledCtx.fillText(`I2C OK  SDA:${sdaPin} SCL:${sclPin}`, 10, 46);
    oledCtx.fillText(`VCC: ${res.supplyVoltage?.toFixed(1) || '3.3'}V  GND: OK`, 10, 64);

    let dhtLine = null;
    for (const [otherId, otherObj] of boardMap.entries()) {
      if (otherObj.definition.peripheral?.type === 'dht22') {
        const otherRes = validation.peripheralResults.get(otherId);
        if (otherRes?.valid && otherRes.hostMcuId === hostMcu.instanceId) {
          const t = (24.2 + Math.sin(this.elapsedSec * 0.6) * 0.8).toFixed(1);
          const rh = (49.5 + Math.cos(this.elapsedSec * 0.4) * 2.1).toFixed(1);
          dhtLine = `DHT22: ${t}C  ${rh}%RH`;
        }
      }
    }

    if (dhtLine) {
      oledCtx.fillStyle = '#7dd3fc';
      oledCtx.fillText(dhtLine, 10, 84);
    } else if (hostMcu.definition.mcu?.avr8jsSupported) {
      const runner = this.avrRunners.get(hostMcu.instanceId);
      const pcHex = runner ? `0x${runner.cpu.pc.toString(16).padStart(4, '0')}` : '0x0000';
      oledCtx.fillStyle = '#7dd3fc';
      oledCtx.fillText(`AVR8JS PC:${pcHex}`, 10, 84);
    } else {
      oledCtx.fillStyle = '#7dd3fc';
      oledCtx.fillText(`STATUS: LIVE OUTPUT`, 10, 84);
    }

    oledCtx.strokeStyle = '#38bdf8';
    oledCtx.lineWidth = 2;
    oledCtx.beginPath();
    for (let x = 10; x < w - 10; x += 6) {
      const y = 106 + Math.sin(x * 0.08 + this.elapsedSec * 6) * 9;
      if (x === 10) oledCtx.moveTo(x, y);
      else oledCtx.lineTo(x, y);
    }
    oledCtx.stroke();

    oledTexture.needsUpdate = true;
  }
}
