// OrbaDevice: high-level, safety-checked access to an Orba 2 over the SysEx transport.
import { REGISTERS, REG, decodeValue, encodeValue, TRANSPORT, TRANSPORT_ACTIONS, SELECT, SELECT_COMMIT, PART_KEYS } from './registers.js';
import { filenameBytes } from './vendor/orba-protocol.js';
import { Emitter, OrbaTransport } from './transport.js';

const GET = 0x02, SET = 0x03;
const u16 = a => [(a >> 8) & 0xff, a & 0xff];
const isAck = p => p && p.length >= 1 && p[0] === 0x30;

export class OrbaDevice extends Emitter {
  constructor(transport = new OrbaTransport()) {
    super();
    this.t = transport;
    this.state = {};            // id -> value
    this.status = 'searching';  // searching | connecting | ready | error
    this.lastError = null;
    this._pollTimer = null;
    this._resyncTimer = null;
    this.log = [];              // recent write log for the activity panel
    this.t.on('connected', () => this._onConnected());
    this.t.on('disconnected', () => this._setStatus('searching'));
    this.t.on('midi', (d, ts) => this._onMidi(d, ts));
  }

  async init() {
    await this.t.init();
    if (!this.t.connected) this._setStatus('searching');
  }

  _setStatus(s, err = null) {
    this.status = s; this.lastError = err;
    if (s !== 'ready') this._stopPolling();
    this.emit('status', s, err);
  }

  async _onConnected() {
    this._setStatus('connecting');
    try {
      await this.readAll();
      this._setStatus('ready');
      this._startPolling();
    } catch (e) {
      this._setStatus('error', e.message);
    }
  }

  _onMidi(d, ts) {
    // A Program Change burst means the part was changed on the device: re-read soon.
    if ((d[0] & 0xf0) === 0xc0) this.scheduleResync(120);
    this.emit('midi', d, ts);
  }

  scheduleResync(ms = 150) {
    clearTimeout(this._resyncTimer);
    this._resyncTimer = setTimeout(() => this.readAll().catch(() => {}), ms);
  }

  _startPolling() {
    this._stopPolling();
    const polled = REGISTERS.filter(r => r.poll);
    let n = 0;
    this._pollTimer = setInterval(async () => {
      if (this.status !== 'ready') return;
      n++;
      try {
        for (const r of polled) {
          if (r.id === 'battery' && n % 30 !== 0) continue;  // battery every ~30 s
          await this.read(r.id);
        }
      } catch { /* transient */ }
    }, 1000);
  }

  _stopPolling() { clearInterval(this._pollTimer); this._pollTimer = null; }

  async read(id) {
    const r = REG[id];
    if (!r) throw new Error(`unknown register ${id}`);
    const reply = await this.t.request([GET, r.domain, ...u16(r.addr)]);
    if (reply[0] !== GET || reply[1] !== r.domain || ((reply[2] << 8) | reply[3]) !== r.addr) {
      throw new Error(`${id}: unexpected reply`);
    }
    const v = decodeValue(r, reply.slice(4));
    if (this.state[id] !== v) {
      this.state[id] = v;
      this.emit('change', id, v);
    }
    return v;
  }

  async readAll() {
    for (const r of REGISTERS) await this.read(r.id);
    this.emit('synced', { ...this.state });
    return { ...this.state };
  }

  /** Validated write + read-back. Throws if the device does not take the value. */
  async set(id, value) {
    const r = REG[id];
    if (!r) throw new Error(`unknown register ${id}`);
    const bytes = encodeValue(r, value);
    const reply = await this.t.request([SET, r.domain, ...u16(r.addr), ...bytes]);
    if (!isAck(reply)) throw new Error(`${id}: no ACK`);
    this._log(`set ${r.label} = ${value}`);
    const back = await this.read(id);
    if (r.kind !== 'ascii' && back !== Math.round(value)) throw new Error(`${r.label}: device kept ${back}, not ${value}`);
    return back;
  }

  async transport(action) {
    const v = TRANSPORT_ACTIONS[action];
    if (v == null) throw new Error(`unknown transport action ${action}`);
    const reply = await this.t.request([SET, TRANSPORT.domain, ...u16(TRANSPORT.addr), v]);
    if (!isAck(reply)) throw new Error(`transport ${action}: no ACK`);
    this._log(`looper ${action}`);
    setTimeout(() => { this.read('transportState').catch(() => {}); this.read('loopPresent').catch(() => {}); }, 150);
  }

  /** Load a sound (by .artipreset filename) into a part, or a song (.artisong). */
  async selectPreset(target, filename) {
    if (!(target in SELECT)) throw new Error(`unknown target ${target}`);
    const ok = target === 'song' ? /^[\w .()'&!,+-]+_[0-9a-f]{32}\.artisong$/i : /^[\w .()'&!,+-]+_[0-9a-f]{32}\.artipreset$/i;
    if (!ok.test(filename)) throw new Error(`refusing odd filename ${filename}`);
    const reply = await this.t.request([SET, 0x03, ...u16(SELECT[target]), ...filenameBytes(filename)], { timeout: 1500 });
    if (!isAck(reply)) throw new Error('preset select: no ACK');
    if (target !== 'song') {
      const c = await this.t.request([SET, SELECT_COMMIT.domain, ...u16(SELECT_COMMIT.addr), 0x00], { timeout: 1500 });
      if (!isAck(c)) throw new Error('preset commit: no ACK');
    }
    this._log(`load ${target}: ${filename}`);
    // FX reset on preset change; names update. Re-read after the engine settles.
    await new Promise(r => setTimeout(r, 400));
    await this.readAll();
  }

  /** Snapshot every writable setting (used for scenes and the safety baseline). */
  snapshot() {
    const out = {};
    for (const r of REGISTERS) if (r.writable && r.id !== 'activePart') out[r.id] = this.state[r.id];
    return out;
  }

  async applySnapshot(snap, { onProgress } = {}) {
    const ids = Object.keys(snap).filter(id => REG[id]?.writable && snap[id] != null);
    let i = 0;
    for (const id of ids) {
      if (this.state[id] !== snap[id]) await this.set(id, snap[id]);
      onProgress?.(++i, ids.length);
    }
  }

  _log(msg) {
    this.log.push({ t: Date.now(), msg });
    if (this.log.length > 200) this.log.shift();
    this.emit('log', msg);
  }
}

export { PART_KEYS };
