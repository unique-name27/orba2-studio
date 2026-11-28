// Web MIDI transport for the Orba 2: port discovery, SysEx request/response, performance stream.
import { buildCommand, decodeMessage } from './vendor/orba-protocol.js';
import { PART_KEYS } from './registers.js';

const ORBA_RE = /orba/i;

export class Emitter {
  constructor() { this._h = new Map(); }
  on(ev, fn) { if (!this._h.has(ev)) this._h.set(ev, new Set()); this._h.get(ev).add(fn); return () => this.off(ev, fn); }
  off(ev, fn) { this._h.get(ev)?.delete(fn); }
  emit(ev, ...a) { for (const fn of [...(this._h.get(ev) || [])]) { try { fn(...a); } catch (e) { console.error(ev, e); } } }
}

/**
 * Group Orba ports. On Windows the PC sees one input (everything the Orba plays) and four
 * outputs: "Artiphon Orba 2 USB" (Lead + SysEx control) and "MIDIOUT2/3/4 (Artiphon Orba 2 USB)".
 * Default part order Lead, Chord, Bass, Drum — remappable in settings (unverified on Windows).
 */
export function findOrbaPorts(access, partOrder = PART_KEYS) {
  const inputs = [...access.inputs.values()].filter(p => ORBA_RE.test(p.name) && p.state !== 'disconnected');
  const outputs = [...access.outputs.values()].filter(p => ORBA_RE.test(p.name) && p.state !== 'disconnected');
  if (!inputs.length || !outputs.length) return null;
  const rank = n => { const m = /MIDIOUT(\d+)/i.exec(n); return m ? Number(m[1]) : 1; };
  outputs.sort((a, b) => rank(a.name) - rank(b.name));
  const control = outputs[0];
  const parts = {};
  partOrder.forEach((key, i) => { if (outputs[i]) parts[key] = outputs[i]; });
  return { input: inputs[0], control, parts, outputs };
}

export class OrbaTransport extends Emitter {
  constructor() {
    super();
    this.access = null;
    this.ports = null;
    this._pending = new Map();   // msgId -> {resolve, reject, timer}
    this._queue = Promise.resolve();
    this._nextId = 0x40;
    this.stats = { sent: 0, replies: 0, timeouts: 0, crcErrors: 0 };
    this._onMessage = this._onMessage.bind(this);
  }

  async init() {
    if (!navigator.requestMIDIAccess) throw new Error('Web MIDI is not available');
    this.access = await navigator.requestMIDIAccess({ sysex: true });
    this.access.onstatechange = () => this._rescan();
    this._rescan();
  }

  setPartOrder(order) { this._partOrder = order; this._rescan(true); }

  _rescan(force = false) {
    const found = this.access ? findOrbaPorts(this.access, this._partOrder) : null;
    const same = found && this.ports && found.input.id === this.ports.input.id && found.control.id === this.ports.control.id;
    if (same && !force) return;
    if (this.ports?.input) this.ports.input.onmidimessage = null;
    this.ports = found;
    for (const [, p] of this._pending) { clearTimeout(p.timer); p.reject(new Error('port changed')); }
    this._pending.clear();
    if (found) {
      found.input.onmidimessage = this._onMessage;
      this.emit('connected', found);
    } else {
      this.emit('disconnected');
    }
  }

  get connected() { return !!this.ports; }

  _onMessage(ev) {
    const d = ev.data;
    if (d[0] === 0xf0) {
      const m = decodeMessage(d);
      if (!m) return;
      if (!m.crcOk) { this.stats.crcErrors++; return; }
      const p = this._pending.get(m.msgId);
      if (p) {
        this._pending.delete(m.msgId);
        clearTimeout(p.timer);
        this.stats.replies++;
        p.resolve(m.payload);
      } else {
        this.emit('unsolicited', m);
      }
      return;
    }
    this.emit('midi', d, ev.timeStamp);
  }

  _allocId() {
    for (let i = 0; i < 256; i++) {
      const id = this._nextId; this._nextId = (this._nextId + 1) & 0xff;
      if (!this._pending.has(id)) return id;
    }
    throw new Error('no free message ids');
  }

  /** Send a control payload and resolve with the reply payload. Requests are serialized. */
  request(payload, { timeout = 600, retries = 1, priority = false } = {}) {
    const run = async () => {
      let lastErr;
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (!this.ports) throw new Error('Orba not connected');
        const id = this._allocId();
        try {
          return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              this._pending.delete(id); this.stats.timeouts++;
              reject(new Error(`timeout for ${payload.slice(0, 4).map(b => b.toString(16).padStart(2, '0')).join(' ')}`));
            }, timeout);
            this._pending.set(id, { resolve, reject, timer });
            this.ports.control.send(buildCommand(payload, id));
            this.stats.sent++;
          });
        } catch (e) { lastErr = e; }
      }
      throw lastErr;
    };
    // Priority (looper transport) skips the poll queue so timed actions are not delayed.
    if (priority) return run();
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    return p;
  }

  /** Send raw MIDI (notes etc.) to a part's input port so the Orba's own synth plays it. */
  sendToPart(part, bytes, timestamp) {
    const port = this.ports?.parts?.[part];
    if (port) port.send(bytes, timestamp);
  }
}
