import {
  CPU,
  avrInstruction,
  AVRIOPort,
  portBConfig,
  portCConfig,
  portDConfig,
  AVRTimer,
  timer0Config,
  timer1Config,
  timer2Config,
  AVRUSART,
  usart0Config,
  AVRClock,
  clockConfig,
  PinState,
} from 'avr8js';

const FLASH_WORDS = 0x4000; // 32 KB ATmega328P

export function parseIntelHex(hexText) {
  const flash = new Uint8Array(FLASH_WORDS * 2);
  const lines = hexText.split(/\r?\n/);
  let upperAddr = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith(':') || line.length < 11) continue;
    const byteCount = parseInt(line.slice(1, 3), 16);
    const addr = parseInt(line.slice(3, 7), 16);
    const recordType = parseInt(line.slice(7, 9), 16);

    if (recordType === 0x00) {
      for (let i = 0; i < byteCount; i++) {
        const b = parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);
        const fullAddr = upperAddr + addr + i;
        if (fullAddr < flash.length) {
          flash[fullAddr] = b;
        }
      }
    } else if (recordType === 0x01) {
      break;
    } else if (recordType === 0x02) {
      upperAddr = parseInt(line.slice(9, 13), 16) << 4;
    } else if (recordType === 0x04) {
      upperAddr = parseInt(line.slice(9, 13), 16) << 16;
    }
  }

  return new Uint16Array(flash.buffer);
}

/**
 * Minimal verified ATmega328P instruction encoder for built-in AVR8js firmware.
 */
function buildBuiltInProgram(programId) {
  const words = [];
  const labels = new Map();
  const fixups = [];

  const label = (name) => labels.set(name, words.length);
  const ldi = (rd, k) => {
    const d = rd - 16;
    words.push(0xe000 | ((k & 0xf0) << 4) | (d << 4) | (k & 0x0f));
  };
  const out = (ioAddr, rr) => {
    words.push(0xb800 | ((ioAddr & 0x30) << 5) | ((rr & 0x1f) << 4) | (ioAddr & 0x0f));
  };
  const sts = (memAddr, rr) => {
    words.push(0x9200 | ((rr & 0x1f) << 4));
    words.push(memAddr & 0xffff);
  };
  const dec = (rd) => words.push(0x940a | ((rd & 0x1f) << 4));
  const brne = (target) => {
    fixups.push({ idx: words.length, type: 'brne', target });
    words.push(0xf401);
  };
  const rjmp = (target) => {
    fixups.push({ idx: words.length, type: 'rjmp', target });
    words.push(0xc000);
  };

  // Register addresses on ATmega328P
  const DDRB = 0x04;
  const PORTB = 0x05;
  const DDRD = 0x0a;
  const PORTD = 0x0b;
  const UBRR0L = 0xc4;
  const UCSR0B = 0xc1;
  const UDR0 = 0xc6;

  // Helper: nested delay (~80ms at 16MHz in fast simulation cycles)
  const emitDelay = (tag, outerCount = 120) => {
    ldi(20, outerCount);
    label(`${tag}_o`);
    ldi(21, 250);
    label(`${tag}_i`);
    dec(21);
    brne(`${tag}_i`);
    dec(20);
    brne(`${tag}_o`);
  };

  // Init GPIO & UART TX (9600 baud @ 16MHz -> UBRR0L = 103, TXEN0 = 0x08)
  ldi(16, 0x3f); // PB0..PB5 outputs (D8..D13)
  out(DDRB, 16);
  ldi(16, 0xfc); // PD2..PD7 outputs (D2..D7)
  out(DDRD, 16);
  ldi(16, 103);
  sts(UBRR0L, 16);
  ldi(16, 0x08);
  sts(UCSR0B, 16);

  if (programId === 'blink-d13') {
    label('loop');
    // D13 (PB5=0x20) + D9 (PB1=0x02) HIGH
    ldi(16, 0x22);
    out(PORTB, 16);
    ldi(17, 0x48); // 'H'
    sts(UDR0, 17);
    emitDelay('d1', 150);

    // LOW
    ldi(16, 0x00);
    out(PORTB, 16);
    ldi(17, 0x4c); // 'L'
    sts(UDR0, 17);
    ldi(17, 0x0a); // '\n'
    sts(UDR0, 17);
    emitDelay('d2', 150);
    rjmp('loop');
  } else {
    // 'rgb-chaser': cycles R (PB1/D9), G (PB2/D10), B (PB3/D11), Cyan, Magenta, White + D13 heartbeat
    const steps = [
      { pb: 0x22, pd: 0x08, ch: 0x52 }, // R + D13 + D3
      { pb: 0x04, pd: 0x20, ch: 0x47 }, // G + D5
      { pb: 0x28, pd: 0x40, ch: 0x42 }, // B + D13 + D6
      { pb: 0x06, pd: 0x28, ch: 0x59 }, // Y (R+G)
      { pb: 0x2c, pd: 0x60, ch: 0x43 }, // C (G+B) + D13
      { pb: 0x0a, pd: 0x48, ch: 0x4d }, // M (R+B)
      { pb: 0x2e, pd: 0x68, ch: 0x57 }, // W (R+G+B) + D13
    ];
    label('loop');
    steps.forEach((st, idx) => {
      ldi(16, st.pb);
      out(PORTB, 16);
      ldi(16, st.pd);
      out(PORTD, 16);
      ldi(17, st.ch);
      sts(UDR0, 17);
      if (idx === steps.length - 1) {
        ldi(17, 0x0a);
        sts(UDR0, 17);
      }
      emitDelay(`s${idx}`, 130);
    });
    rjmp('loop');
  }

  // Resolve branch/jump offsets
  for (const fx of fixups) {
    const targetAddr = labels.get(fx.target);
    const offset = targetAddr - (fx.idx + 1);
    if (fx.type === 'brne') {
      words[fx.idx] = 0xf401 | ((offset & 0x7f) << 3);
    } else if (fx.type === 'rjmp') {
      words[fx.idx] = 0xc000 | (offset & 0x0fff);
    }
  }

  const prog = new Uint16Array(FLASH_WORDS);
  prog.set(words, 0);
  return prog;
}

export class AVRRunner {
  constructor() {
    this.programId = 'rgb-chaser';
    this.customHex = null;
    this.onSerialLine = null;
    this.loadProgram('rgb-chaser');
  }

  loadProgram(programId, hexText = null) {
    this.programId = programId;
    this.customHex = hexText;

    const progMem =
      programId === 'custom-hex' && hexText
        ? parseIntelHex(hexText)
        : buildBuiltInProgram(programId);

    this.cpu = new CPU(progMem);
    this.clock = new AVRClock(this.cpu, 16e6, clockConfig);
    this.portB = new AVRIOPort(this.cpu, portBConfig);
    this.portC = new AVRIOPort(this.cpu, portCConfig);
    this.portD = new AVRIOPort(this.cpu, portDConfig);
    this.timer0 = new AVRTimer(this.cpu, timer0Config);
    this.timer1 = new AVRTimer(this.cpu, timer1Config);
    this.timer2 = new AVRTimer(this.cpu, timer2Config);
    this.usart = new AVRUSART(this.cpu, usart0Config, 16e6);

    this._serialBuf = '';
    this.usart.onByteTransmit = (byte) => {
      const ch = String.fromCharCode(byte);
      if (ch === '\n' || this._serialBuf.length >= 48) {
        const line = this._serialBuf.trim();
        this._serialBuf = '';
        if (line && this.onSerialLine) {
          this.onSerialLine(`[AVR8js UART] ${line}`);
        }
      } else if (ch !== '\r') {
        this._serialBuf += ch;
      }
    };
  }

  reset() {
    this.loadProgram(this.programId, this.customHex);
  }

  step(cycles = 45000) {
    const targetCycles = this.cpu.cycles + cycles;
    while (this.cpu.cycles < targetCycles) {
      avrInstruction(this.cpu);
      this.cpu.tick();
    }
  }

  isPinHigh(avrPort, avrBit) {
    const portMap = { B: this.portB, C: this.portC, D: this.portD };
    const port = portMap[avrPort];
    if (!port || typeof avrBit !== 'number') return false;
    return port.pinState(avrBit) === PinState.High;
  }
}
