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
const ERASE = new Set(['eraseActiveLoop', 'eraseSong']);
const BASELINE_WAIT = 'Waiting for the safety baseline';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * The only registers scenes, snapshots and "Restore original settings" may write as a group:
 * tempo, metronome, quantize per part and each part's volume / reverb / delay. Never speaker,
 * haptics, pan, key/scale (setKeyScale), USB layout, MIDI mode or pitch-bend range.
 */
export const isSnapshotId = id => id === 'tempo' || id === 'metronome' ||
  /^quantize\.(lead|chord|bass|drum)$/.test(id) || /^fx\.(lead|chord|bass|drum)\.(volume|reverb|delay)$/.test(id);

export class OrbaDevice extends Emitter {
  /**
   * @param transport OrbaTransport | MockTransport
   * @param opts.host  persistence bridge ({getBaseline, saveBaseline, appendJournal}); optional in tests
   * @param opts.allowedFiles  Set of preset/song filenames that may be selected (stock list + confirmed)
   * @param opts.allowedByPart  { drum, bass, chord, lead, song }: Sets of filenames per target; a file
   *                            outside its part's set is refused (optional)
   * @param opts.baselineRetryMs / opts.baselineTries  double-read retries for the baseline (3 s, 3 tries)
   */
  constructor(transport = new OrbaTransport(), { host = null, allowedFiles = null, allowedByPart = null, baselineRetryMs = 3000, baselineTries = 3 } = {}) {
    super();
    this.t = transport;
    this.host = host;
    this.allowedFiles = allowedFiles;
    this.allowedByPart = allowedByPart;
    this.baselineRetryMs = baselineRetryMs;
    this.baselineTries = Math.max(1, baselineTries | 0);
    this.state = {};
    this.status = 'searching';   // searching | connecting | ready | error
    this.mode = 'observe';       // observe (read-only) | control
    this.modeReason = BASELINE_WAIT;
    this._baselineGate = true;   // read-only only because the baseline step has not finished
    this._connSeq = 0;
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
  /** gate: this read-only spell is only about the baseline; ensureBaseline may switch control on. */
  _setMode(mode, reason, gate = false) {
    this.mode = mode; this.modeReason = reason || '';
    this._baselineGate = mode === 'observe' && gate;
    this.emit('mode', mode, reason);
  }
  /** Drop to read-only and say why (anomaly handling). Also replaces a baseline-wait reason. */
  observe(reason) { if (this.mode !== 'observe' || this._baselineGate) this._setMode('observe', reason); }

  async _onConnected() {
    const seq = ++this._connSeq;
    this._setStatus('connecting');
    try {
      await this.readAll();
      this._setStatus('ready');
      await this.ensureBaseline();
      if (seq === this._connSeq && this.status === 'ready') this._startPolling();
    } catch (e) {
      this._setStatus('error', e.message);
    }
  }

  // ---- baseline ------------------------------------------------------------------------
  /**
   * Read everything twice; the first clean, matching pair is saved once and never replaced.
   * A mismatching pair is retried (baselineTries, baselineRetryMs apart) with the reason shown.
   * Control goes on only when the baseline exists (saved through the host when there is one).
   */
  async ensureBaseline() {
    const seq = this._connSeq;
    const wait = (reason) => { this._setMode('observe', reason, true); return null; };
    if (!this.baseline && this.host?.getBaseline) {
      let got;
      try { got = await this.host.getBaseline(); }
      catch (e) { return wait(`The saved safety baseline could not be read (${e.message}). Control stays off.`); }
      if (got && got.corrupt) {
        return wait(`The saved safety baseline file was damaged, so it was moved aside${got.movedTo ? ` to ${got.movedTo}` : ''}. Control stays off. Restart the app or reconnect the Orba to take a new baseline.`);
      }
      if (got && typeof got === 'object' && got.state && typeof got.state === 'object') this.baseline = got;
    }
    if (!this.baseline) {
      let taken = null;
      for (let attempt = 1; attempt <= this.baselineTries && !taken; attempt++) {
        const a = await this.readAll();
        const b = await this.readAll();
        const diffs = Object.keys(a).filter(k => !VOLATILE.has(k) && a[k] !== b[k]);
        if (!diffs.length) { taken = { savedAt: new Date().toISOString(), state: b }; break; }
        if (attempt === this.baselineTries) {
          return wait(`Settings kept changing while the safety baseline was read (${diffs.join(', ')}). Control stays off. Leave the Orba idle, then reconnect it to try again.`);
        }
        wait(`Settings changed while the safety baseline was read (${diffs.join(', ')}). Trying again in ${Math.round(this.baselineRetryMs / 1000)} s (try ${attempt + 1} of ${this.baselineTries}); leave the Orba idle.`);
        await sleep(this.baselineRetryMs);
        if (seq !== this._connSeq || this.status !== 'ready') return null;   // reconnected or gone: that run takes over
      }
      if (this.host?.saveBaseline) {
        try { this.baseline = (await this.host.saveBaseline(taken)) || taken; }
        catch (e) { return wait(`The safety baseline could not be saved (${e.message}). Control stays off.`); }
      } else this.baseline = taken;
    }
    if (this.mode === 'observe' && this._baselineGate) this._setMode('control', '');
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
  /** Count a failed write / read-back once (an error can pass through several layers). */
  _noteFail(e) {
    if (e && typeof e === 'object') { if (e._orbaNoted) return; try { e._orbaNoted = true; } catch { /* frozen */ } }
    this._noteError(e);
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
    try {
      const reply = await this.t.request([SET, domain, ...u16(addr), ...bytes], opts);
      if (!isAck(reply)) throw new Error('no ACK from the Orba');
    } catch (e) { this._noteFail(e); throw e; }
  }
  _journal(id, before, after, label) {
    const e = { t: Date.now(), id, before, after, label };
    this.journal.push(e);
    if (this.journal.length > 500) this.journal.shift();
    try { this.host?.appendJournal?.(e)?.catch?.(() => {}); } catch { /* the journal file is best effort */ }
    this.emit('journal', e);
  }

  /** Validated write + read-back + journal. */
  async set(id, value, { journal = true } = {}) {
    this._assertControl(id);
    const r = REG[id];
    if (!r) throw new Error(`unknown register ${id}`);
    const bytes = encodeValue(r, value);
    const before = this.state[id];
    let back;
    try {
      await this._setRaw(r.domain, r.addr, bytes);
      back = await this.read(id);
      if (back !== Math.round(value)) throw new Error(`${r.label}: the Orba kept ${back}, not ${value}`);
    } catch (e) { this._noteFail(e); throw e; }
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

  /**
   * Looper transport. Erase loop / erase song only with { confirmed: true }, which only the guarded
   * confirm dialog passes (ARCHITECTURE rule 4). Emits 'transport' (action) after the write.
   */
  async transport(action, { confirmed = false } = {}) {
    if (!Object.hasOwn(TRANSPORT_ACTIONS, action)) throw new Error(`unknown transport action ${action}`);
    if (ERASE.has(action) && confirmed !== true) throw new Error('Erasing needs the confirm dialog.');
    this._assertControl('looper');
    const v = TRANSPORT_ACTIONS[action];
    this.pausePolling(400);
    await this._setRaw(TRANSPORT.domain, TRANSPORT.addr, [v], { priority: true, retries: 0, timeout: 800 });
    this.emit('transport', action);
    setTimeout(() => { this.read('transportState').catch(() => {}); this.read('loopPresent').catch(() => {}); }, 250);
  }

  /**
   * Key (0-11) + scale (0-10): labels plus the pad tables, each committed. Everything is checked
   * before the first write. If a write fails after an earlier one went through, the half-done change
   * is journaled (before -> attempted) and control is paused.
   */
  async setKeyScale(root, scale, { journal = true } = {}) {
    this._assertControl('key/scale');
    if (!Number.isInteger(root) || root < 0 || root > 11) throw new Error(`The key must be 0-11 (got ${root}).`);
    if (!Number.isInteger(scale) || scale < 0 || scale > 10) throw new Error(`The scale must be 0-10 (got ${scale}).`);
    const tables = {};
    for (const part of ['lead', 'chord', 'bass']) {
      tables[part] = padTable(part, root, scale);
      if (!isValidPadTable(tables[part])) throw new Error('internal: bad pad table');
    }
    const keyVal = keyRegisterValue(this.state.key, root);
    encodeValue(REG.key, keyVal);     // range checks for both labels, before anything is sent
    encodeValue(REG.scale, scale);
    const before = { root: ((this.state.key ?? 24) % 12), scale: this.state.scale ?? 0 };
    let wrote = 0, done = false;
    try {
      await this.set('key', keyVal, { journal: false }); wrote++;
      await this.set('scale', scale, { journal: false }); wrote++;
      for (const part of ['lead', 'chord', 'bass']) {
        await this._setRaw(PAD_TABLES.domain, PAD_TABLE_ADDR[part], tables[part]); wrote++;
        await this._setRaw(SCALE_COMMIT.domain, SCALE_COMMIT.addr, [SCALE_COMMIT.value]); wrote++;
      }
      done = true;
    } catch (e) {
      this._noteFail(e);
      if (wrote) this.observe('A key/scale change stopped halfway. Control is paused to be safe; check the key on the Orba.');
      throw e;
    } finally {
      if (journal && (done || wrote)) this._journal('keyscale', before, { root, scale }, done ? 'Key and scale' : 'Key and scale (stopped halfway)');
    }
    this.padTables = tables;
    this.emit('padTables', this.padTables);
  }

  /** Load a sound into a part (or a song). Only allowlisted filenames, and only into their own part. */
  async selectPreset(target, filename, { journal = true } = {}) {
    this._assertControl('sound');
    if (!Object.hasOwn(SELECT, target)) throw new Error(`unknown target ${target}`);
    if (!(target === 'song' ? FILE_RE.song : FILE_RE.preset).test(filename)) throw new Error(`refusing odd filename ${filename}`);
    if (this.allowedFiles && !this.allowedFiles.has(filename)) throw new Error('That sound is not known to be on a stock Orba 2, so it is not loaded.');
    if (this.allowedByPart && !this.allowedByPart[target]?.has?.(filename)) throw new Error('That sound does not belong to this part.');
    const nameId = { lead: 'leadName', chord: 'chordName', bass: 'bassName', drum: 'drumName', song: 'songName' }[target];
    const beforeFile = this.loadedFiles?.[target] || null;
    let wrote = false;
    try {
      await this._setRaw(0x03, SELECT[target], filenameBytes(filename), { timeout: 1500 });
      wrote = true;
      if (target !== 'song') await this._setRaw(SELECT_COMMIT.domain, SELECT_COMMIT.addr, [0x00], { timeout: 1500 });
      this.loadedFiles = { ...(this.loadedFiles || {}), [target]: filename };
      await sleep(350);
      await this.read(nameId);
      for (const k of ['volume', 'pan', 'reverb', 'delay']) if (target !== 'song') await this.read(`fx.${target}.${k}`);
    } catch (e) {
      this._noteFail(e);
      if (wrote) this.observe('A sound change stopped halfway. Control is paused to be safe; check the sound on the Orba.');
      throw e;
    } finally {
      if (journal && wrote) this._journal(`preset.${target}`, beforeFile, filename, `${target} sound`);
    }
    this.emit('synced', { ...this.state });
    return this.state[nameId];
  }

  /**
   * Play notes on the Orba's own synth: raw MIDI to a part's input port (channel 1).
   * Note-offs (8n, or 9n with velocity 0), CC120 and CC123 go out whenever the ports exist, even
   * while connecting or after an error, so stuck notes can always be released.
   */
  sendToPart(part, bytes, timestamp) {
    const b = Array.from(bytes);
    if (!b.length || b[0] >= 0xf0) throw new Error('only channel messages may be sent to part ports');
    const hi = b[0] & 0xf0;
    const isOff = hi === 0x80 || (hi === 0x90 && b[2] === 0) || (hi === 0xb0 && (b[1] === 120 || b[1] === 123));
    if (this.status !== 'ready' && !(isOff && this.t.ports)) return false;
    this.t.sendToPart(part, b, timestamp);
    return true;
  }

  /**
   * All notes off on every part port, channel 1: CC123 + CC120, then an explicit note-off for all
   * 128 notes (whether the Orba's synth honours CC123 is not tested on hardware).
   */
  panic() {
    for (const part of PART_KEYS) {
      try {
        this.t.sendToPart(part, [0xb0, 123, 0]);
        this.t.sendToPart(part, [0xb0, 120, 0]);
        for (let n = 0; n < 128; n++) this.t.sendToPart(part, [0x80, n, 0]);
      } catch { /* port missing */ }
    }
  }

  /** Snapshot of the safe set only (see isSnapshotId): scenes and restore. */
  snapshot() {
    const out = {};
    for (const r of REGISTERS) if (r.writable && isSnapshotId(r.id)) out[r.id] = this.state[r.id];
    return out;
  }
  /**
   * Write a snapshot: only safe-set ids are used, every value is range-checked before the first
   * write, and a failure after an earlier write went through pauses control.
   */
  async applySnapshot(snap, { onProgress } = {}) {
    const ids = Object.keys(snap || {}).filter(id => isSnapshotId(id) && REG[id]?.writable && snap[id] != null);
    for (const id of ids) encodeValue(REG[id], snap[id]);
    let i = 0, wrote = 0;
    for (const id of ids) {
      if (this.state[id] !== snap[id]) {
        try { await this.set(id, snap[id]); wrote++; }
        catch (e) {
          if (wrote) this.observe('A group of changes stopped halfway. Control is paused to be safe.');
          throw e;
        }
      }
      onProgress?.(++i, ids.length);
    }
  }
}

export { PART_KEYS };
