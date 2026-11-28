// OrbaDevice: the single, safety-checked path to an Orba 2 (see docs/ARCHITECTURE.md).
import { REGISTERS, REG, decodeValue, encodeValue, TRANSPORT, TRANSPORT_ACTIONS, SELECT, SELECT_COMMIT, PAD_TABLES, SCALE_COMMIT, PART_KEYS } from './registers.js';
import { filenameBytes } from './vendor/orba-protocol.js';
import { Emitter, OrbaTransport } from './transport.js';
import { padTable, isValidPadTable, keyRegisterValue, PAD_TABLE_ADDR } from './scales.js';

const GET = 0x02, SET = 0x03;
const u16 = a => [(a >> 8) & 0xff, a & 0xff];
// SET acknowledgement. The spec documents `30 20 00 00 00`; the user's unit (verified
// 2026-11-28) answers `01 00 00` and applies the value. Read-back remains the real check.
const isAck = p => Array.isArray(p) && (p[0] === 0x30 || (p.length === 3 && p[0] === 0x01 && p[1] === 0x00 && p[2] === 0x00));
const VOLATILE = new Set(['battery', 'transportState', 'loopPresent']);
const FILE_RE = { preset: /^[\w .()'&!,+-]+_[0-9a-f]{32}\.artipreset$/i, song: /^[\w .()'&!,+-]+_[0-9a-f]{32}\.artisong$/i };

export class OrbaDevice extends Emitter {
  /**
   * @param transport OrbaTransport | MockTransport
   * @param opts.host  persistence bridge ({getBaseline, saveBaseline, appendJournal}); optional in tests
   * @param opts.allowedFiles  Set of preset/song filenames that may be selected (stock list + confirmed)
   */
  constructor(transport = new OrbaTransport(), { host = null, allowedFiles = null } = {}) {
    super();
    this.t = transport;
    this.host = host;
    this.allowedFiles = allowedFiles;
    this.state = {};
    this.status = 'searching';   // searching | connecting | ready | error
    this.mode = 'observe';       // observe (read-only) | control
    this.modeReason = 'Waiting for the safety baseline';
    this.lastError = null;
    this.baseline = null;
    this.journal = [];           // [{t, id, before, after, label}] newest last
    this._pollTimer = null;
    this._resyncTimer = null;
    this._crcWindow = [];
    this._pollPausedUntil = 0;
    this.t.on('connected', () => this._onConnected());
    this.t.on('disconnected', () => this._setStatus('searching'));
    this.t.on('midi', (d, ts) => this._onMidi(d, ts));
  }

  async init() {
    await this.t.init();
    if (!this.t.connected) this._setStatus('searching');
  }

  // ---- status / mode -------------------------------------------------------------------
  _setStatus(s, err = null) {
    this.status = s; this.lastError = err;
    if (s !== 'ready') this._stopPolling();
    this.emit('status', s, err);
  }
  _setMode(mode, reason) {
    this.mode = mode; this.modeReason = reason || '';
    this.emit('mode', mode, reason);
  }
  /** Drop to read-only and say why (anomaly handling). */
  observe(reason) { if (this.mode !== 'observe') this._setMode('observe', reason); }

  async _onConnected() {
    this._setStatus('connecting');
    try {
      await this.readAll();
      this._setStatus('ready');
      await this.ensureBaseline();
      this._startPolling();
    } catch (e) {
      this._setStatus('error', e.message);
    }
  }

  // ---- baseline ------------------------------------------------------------------------
  /** Read everything twice; the first clean, matching pair is saved once and never replaced. */
  async ensureBaseline() {
    if (this.host?.getBaseline) this.baseline = await this.host.getBaseline();
    if (!this.baseline) {
      const a = await this.readAll();
      const b = await this.readAll();
      const diffs = Object.keys(a).filter(k => !VOLATILE.has(k) && a[k] !== b[k]);
      if (diffs.length) { this.observe(`Settings changed while reading the baseline (${diffs.join(', ')}). Try again when the Orba is idle.`); return null; }
      this.baseline = { savedAt: new Date().toISOString(), state: b };
      if (this.host?.saveBaseline) this.baseline = (await this.host.saveBaseline(this.baseline)) || this.baseline;
    }
    if (this.mode === 'observe' && this.modeReason === 'Waiting for the safety baseline') this._setMode('control', '');
    return this.baseline;
  }

  // ---- MIDI / polling -------------------------------------------------------------------
  _onMidi(d, ts) {
    if ((d[0] & 0xf0) === 0xc0) this.scheduleResync(150);   // part changed on the Orba
    this.emit('midi', d, ts);
  }
  scheduleResync(ms = 150) {
    clearTimeout(this._resyncTimer);
    this._resyncTimer = setTimeout(() => this.readAll().catch(() => {}), ms);
  }
  pausePolling(ms) { this._pollPausedUntil = Math.max(this._pollPausedUntil, performance.now() + ms); }
  _startPolling() {
    this._stopPolling();
    let n = 0;
    this._pollTimer = setInterval(async () => {
      if (this.status !== 'ready' || performance.now() < this._pollPausedUntil) return;
      n++;
      try {
        await this.read('transportState');
        await this.read('loopPresent');
        if (n % 5 === 0) await this.read('activePart');
        if (n % 60 === 1) await this.read('battery');
      } catch (e) { this._noteError(e); }
    }, 1000);
  }
  _stopPolling() { clearInterval(this._pollTimer); this._pollTimer = null; }
  _noteError(e) {
    const now = performance.now();
    this._crcWindow = this._crcWindow.filter(t => now - t < 60000);
    this._crcWindow.push(now);
    if (this._crcWindow.length >= 5) this.observe('Several replies from the Orba failed in the last minute. Check the cable; control is paused.');
  }

  // ---- reads -----------------------------------------------------------------------------
  async read(id) {
    const r = REG[id];
    if (!r) throw new Error(`unknown register ${id}`);
    const reply = await this.t.request([GET, r.domain, ...u16(r.addr)]);
    if (reply[0] !== GET || reply[1] !== r.domain || ((reply[2] << 8) | reply[3]) !== r.addr) {
      this.observe(`The Orba answered ${r.label} with an unexpected reply. Control is paused to be safe.`);
      throw new Error(`${id}: unexpected reply`);
    }
    const v = decodeValue(r, reply.slice(4));
    if (this.state[id] !== v) { this.state[id] = v; this.emit('change', id, v); }
    return v;
  }
  async readAll() {
    for (const r of REGISTERS) await this.read(r.id);
    this.emit('synced', { ...this.state });
    return { ...this.state };
  }

  // ---- writes ----------------------------------------------------------------------------
  _assertControl(what) {
    if (this.status !== 'ready') throw new Error('The Orba is not connected');
    if (this.mode !== 'control') throw new Error(`Read-only mode: ${this.modeReason || 'control is paused'} (${what})`);
  }
  async _setRaw(domain, addr, bytes, opts) {
    const reply = await this.t.request([SET, domain, ...u16(addr), ...bytes], opts);
    if (!isAck(reply)) throw new Error('no ACK from the Orba');
  }
  _journal(id, before, after, label) {
    const e = { t: Date.now(), id, before, after, label };
    this.journal.push(e);
    if (this.journal.length > 500) this.journal.shift();
    this.host?.appendJournal?.(e);
    this.emit('journal', e);
  }

  /** Validated write + read-back + journal. */
  async set(id, value, { journal = true } = {}) {
    this._assertControl(id);
    const r = REG[id];
    if (!r) throw new Error(`unknown register ${id}`);
    const bytes = encodeValue(r, value);
    const before = this.state[id];
    await this._setRaw(r.domain, r.addr, bytes);
    const back = await this.read(id);
    if (back !== Math.round(value)) throw new Error(`${r.label}: the Orba kept ${back}, not ${value}`);
    if (journal && before !== back) this._journal(id, before, back, r.label);
    return back;
  }

  /** Undo the newest journal entry (register writes only). */
  async undo() {
    const e = this.journal.at(-1);
    if (!e) return null;
    if (e.id.startsWith('preset.')) {
      const part = e.id.slice(7);
      if (e.before) await this.selectPreset(part, e.before, { journal: false });
    } else if (e.id === 'keyscale') {
      await this.setKeyScale(e.before.root, e.before.scale, { journal: false });
    } else {
      await this.set(e.id, e.before, { journal: false });
    }
    this.journal.pop();
    this.emit('journal', null);
    return e;
  }

  async transport(action) {
    this._assertControl('looper');
    const v = TRANSPORT_ACTIONS[action];
    if (v == null) throw new Error(`unknown transport action ${action}`);
    this.pausePolling(400);
    await this._setRaw(TRANSPORT.domain, TRANSPORT.addr, [v], { priority: true, retries: 0, timeout: 800 });
    setTimeout(() => { this.read('transportState').catch(() => {}); this.read('loopPresent').catch(() => {}); }, 250);
  }

  /** Key (0-11) + scale (0-10): labels plus the pad tables, each committed. */
  async setKeyScale(root, scale, { journal = true } = {}) {
    this._assertControl('key/scale');
    const before = { root: ((this.state.key ?? 24) % 12), scale: this.state.scale ?? 0 };
    const keyVal = keyRegisterValue(this.state.key, root);
    await this.set('key', keyVal, { journal: false });
    await this.set('scale', scale, { journal: false });
    for (const part of ['lead', 'chord', 'bass']) {
      const notes = padTable(part, root, scale);
      if (!isValidPadTable(notes)) throw new Error('internal: bad pad table');
      await this._setRaw(PAD_TABLES.domain, PAD_TABLE_ADDR[part], notes);
      await this._setRaw(SCALE_COMMIT.domain, SCALE_COMMIT.addr, [SCALE_COMMIT.value]);
    }
    this.padTables = { lead: padTable('lead', root, scale), chord: padTable('chord', root, scale), bass: padTable('bass', root, scale) };
    this.emit('padTables', this.padTables);
    if (journal) this._journal('keyscale', before, { root, scale }, 'Key and scale');
  }

  /** Load a sound into a part (or a song). Only allowlisted filenames. */
  async selectPreset(target, filename, { journal = true } = {}) {
    this._assertControl('sound');
    if (!(target in SELECT)) throw new Error(`unknown target ${target}`);
    if (!(target === 'song' ? FILE_RE.song : FILE_RE.preset).test(filename)) throw new Error(`refusing odd filename ${filename}`);
    if (this.allowedFiles && !this.allowedFiles.has(filename)) throw new Error('That sound is not known to be on a stock Orba 2, so it is not loaded.');
    const nameId = { lead: 'leadName', chord: 'chordName', bass: 'bassName', drum: 'drumName', song: 'songName' }[target];
    const beforeFile = this.loadedFiles?.[target] || null;
    await this._setRaw(0x03, SELECT[target], filenameBytes(filename), { timeout: 1500 });
    if (target !== 'song') await this._setRaw(SELECT_COMMIT.domain, SELECT_COMMIT.addr, [0x00], { timeout: 1500 });
    this.loadedFiles = { ...(this.loadedFiles || {}), [target]: filename };
    await new Promise(r => setTimeout(r, 350));
    await this.read(nameId);
    for (const k of ['volume', 'pan', 'reverb', 'delay']) if (target !== 'song') await this.read(`fx.${target}.${k}`);
    if (journal) this._journal(`preset.${target}`, beforeFile, filename, `${target} sound`);
    this.emit('synced', { ...this.state });
    return this.state[nameId];
  }

  /** Play notes on the Orba's own synth: raw MIDI to a part's input port (channel 1). */
  sendToPart(part, bytes, timestamp) {
    if (this.status !== 'ready') return false;
    const b = Array.from(bytes);
    if (!b.length || b[0] === 0xf0 || b[0] >= 0xf0) throw new Error('only channel messages may be sent to part ports');
    this.t.sendToPart(part, b, timestamp);
    return true;
  }

  /** All notes off on every part port (CC123 + CC120 on channel 1, plus note-offs). */
  panic() {
    for (const part of PART_KEYS) {
      try {
        this.t.sendToPart(part, [0xb0, 123, 0]);
        this.t.sendToPart(part, [0xb0, 120, 0]);
      } catch { /* port missing */ }
    }
  }

  /** Snapshot every writable setting (scenes, restore). */
  snapshot() {
    const out = {};
    for (const r of REGISTERS) if (r.writable && !['activePart', 'usbPortLayout', 'midiMode', 'pitchBendRange'].includes(r.id)) out[r.id] = this.state[r.id];
    return out;
  }
  async applySnapshot(snap, { onProgress } = {}) {
    const ids = Object.keys(snap).filter(id => REG[id]?.writable && snap[id] != null && !id.endsWith('.pan'));
    let i = 0;
    for (const id of ids) {
      if (this.state[id] !== snap[id]) await this.set(id, snap[id]);
      onProgress?.(++i, ids.length);
    }
  }
}

export { PART_KEYS };
