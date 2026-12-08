// Web MIDI transport for the Orba 2: port discovery, SysEx request/response, performance stream.
import { buildCommand, decodeMessage } from './vendor/orba-protocol.js';
import { PART_KEYS, PART_CHANNELS } from './registers.js';

const ORBA_RE = /orba/i;

export class Emitter {
  constructor() { this._h = new Map(); }
  on(ev, fn) { if (!this._h.has(ev)) this._h.set(ev, new Set()); this._h.get(ev).add(fn); return () => this.off(ev, fn); }
  off(ev, fn) { this._h.get(ev)?.delete(fn); }
  emit(ev, ...a) { for (const fn of [...(this._h.get(ev) || [])]) { try { fn(...a); } catch (e) { console.error(ev, e); } } }
}

/**
 * Group Orba ports. The PC always sees one input (everything the Orba plays).
 * - Firmware 1.0.x ("multi"): four outputs, "Artiphon Orba 2 USB" (Lead + SysEx control) and
 *   "MIDIOUT2/3/4 (Artiphon Orba 2 USB)", one per part. Default part order Lead, Chord, Bass, Drum,
 *   remappable by the Port Map Check.
 * - Firmware 1.1.17 and later ("single", seen 2026-11-29): one output. Every part shares it, and a
 *   part is picked by its own MIDI channel (PART_CHANNELS), so the part order does not apply.
 */
export function findOrbaPorts(access, partOrder = PART_KEYS) {
  const inputs = [...access.inputs.values()].filter(p => ORBA_RE.test(p.name) && p.state !== 'disconnected');
  const outputs = [...access.outputs.values()].filter(p => ORBA_RE.test(p.name) && p.state !== 'disconnected');
  if (!inputs.length || !outputs.length) return null;
  const rank = n => { const m = /MIDIOUT(\d+)/i.exec(n); return m ? Number(m[1]) : 1; };
  outputs.sort((a, b) => rank(a.name) - rank(b.name));
  const control = outputs[0];
  const layout = outputs.length === 1 ? 'single' : 'multi';
  const parts = {};
  if (layout === 'single') for (const key of PART_KEYS) parts[key] = control;
  else partOrder.forEach((key, i) => { if (outputs[i]) parts[key] = outputs[i]; });
  return { input: inputs[0], control, parts, outputs, layout };
}

/**
 * Callers always address a part with channel-1 messages. On a shared port the message is moved to
 * that part's channel (Lead 1, Chord 16, Bass 9, Drum 10); system messages are never changed.
 */
export function onPartChannel(part, bytes) {
  const b = Array.from(bytes);
  const ch = PART_CHANNELS[part];
  if (ch && b.length && b[0] >= 0x80 && b[0] < 0xf0) b[0] = (b[0] & 0xf0) | (ch - 1);
  return b;
}

export class OrbaTransport extends Emitter {
  constructor() {
    super();
    this.access = null;
    this.ports = null;
    this._pending = new Map();   // msgId -> {resolve, reject, timer}
    this._queue = Promise.resolve();
    // A random start (00..FE, all ids Connect uses): two clients on one Orba must never happen (K10),
    // but if they did, they would be unlikely to take each other's replies.
    this._nextId = Math.floor(Math.random() * 0xff);
    this.stats = { sent: 0, replies: 0, timeouts: 0, crcErrors: 0 };
    this._onMessage = this._onMessage.bind(this);
  }

  async init() {
    if (!navigator.requestMIDIAccess) throw new Error('Web MIDI is not available');
    this.access = await navigator.requestMIDIAccess({ sysex: true });
    // A plugged-in Orba adds its ports one statechange at a time: rescan once they have settled,
    // so the app does not connect several times while the outputs arrive.
    this.access.onstatechange = () => { clearTimeout(this._rescanTimer); this._rescanTimer = setTimeout(() => this._rescan(), 250); };
    this._rescan();
  }

  setPartOrder(order) { this._partOrder = order; this._rescan(true); }

  _rescan(force = false) {
    const found = this.access ? findOrbaPorts(this.access, this._partOrder) : null;
    // Compare the whole port set, not just input + control: on a 1.0.x Orba MIDIOUT2-4 can arrive
    // after the first output, and the layout must then change from 'single' to 'multi'.
    const sig = f => (f ? [f.layout, f.input.id, ...f.outputs.map(o => o.id)].join('|') : '');
    const same = found && this.ports && sig(found) === sig(this.ports);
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
  /** Every MIDI port Windows shows (names and states only), for Diagnostics: an Orba that is not found may be
   * there under another name, or not there at all (a cable, a hub, another app holding it). */
  allPorts() {
    const list = m => (m ? [...m.values()].map(p => ({ name: String(p.name || '?'), state: p.state || '?', connection: p.connection || '?' })) : []);
    return { inputs: list(this.access?.inputs), outputs: list(this.access?.outputs) };
  }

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
      // Connect counts 00..FE and never uses FF (docs/SOUND-TRANSFER-SPEC.md §2.1). A file transfer
      // sends thousands of requests, so it would hit FF often; stay inside what the firmware has seen.
      if (id === 0xff) continue;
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

  /**
   * Send raw MIDI (notes etc.) to a part so the Orba's own synth plays it: on its own port, or on
   * the shared port with the part's channel (see findOrbaPorts).
   */
  sendToPart(part, bytes, timestamp) {
    const port = this.ports?.parts?.[part];
    if (!port) return;
    port.send(this.ports.layout === 'single' ? onPartChannel(part, bytes) : bytes, timestamp);
  }
}
