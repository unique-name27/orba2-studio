// OrbaDevice: the single, safety-checked path to an Orba 2 (see docs/ARCHITECTURE.md).
import { REGISTERS, REG, decodeValue, encodeValue, TRANSPORT, TRANSPORT_ACTIONS, SELECT, SELECT_COMMIT, PAD_TABLES, SCALE_COMMIT, PART_KEYS, SYSTEM_INFO, decodeFirmware, firmwareAtLeast } from './registers.js';
import { filenameBytes } from './vendor/orba-protocol.js';
import { Emitter, OrbaTransport } from './transport.js';
import { padTables, isValidPadTable, keyRegisterValue, PAD_TABLE_ADDR, DEFAULT_PART_NOTES, resolvePartNotes } from './scales.js';
import { OWN_PARTS, partOrBass } from './ownparts.js';

const GET = 0x02, SET = 0x03;
/** holdForFiles with noFiles (the web version): nothing is read from or written to the Orba's files. */
export const NO_FILES_TEXT = 'The web version does not read or change the files on your Orba. Use the desktop app for that.';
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
 * Registers whose read-back trails the SET's ACK on a real Orba 2. The active part (01@0003): on firmware 1.1.17 the
 * Orba ACKs the switch and does switch, but a read right after it still gives the old part, and a later read gives the
 * new one (seen 2026-12-15 on part switches from the app: "Active part: the Orba kept 0, not 1"). _setValue reads such
 * a register again (readBackGapMs apart, at most readBackTries reads) before it calls the write a mismatch. Every other
 * register gets the short READBACK_SETTLE_MS reads.
 */
export const LAGGING_READBACK = Object.freeze(['activePart']);
// Every other register: extra read-backs after a write whose first read-back still shows the old value (about 300 ms
// in all). The active part (LAGGING_READBACK) has its own, longer wait.
const READBACK_SETTLE_MS = [20, 40, 80, 160];
/** The read-only reason after several failed replies; resumeControl may lift it. */
export const REPLIES_FAILED = 'Several replies from the Orba failed in the last minute. Check the cable, then press Try again.';
// File-transfer hold (holdForFiles). The texts are shown to the user as the read-only reason.
const busy = reason => new Error(`The Orba is busy: ${reason}`);
export const TRANSFER_STOPPED = 'A sound transfer stopped early. Control stays off until Check the Orba passes.';
export const NO_ANSWER_AFTER_TRANSFER = 'The Orba did not answer after the sound transfer. Wait 10 seconds, then press Check the Orba in My sounds. If it still does not answer, unplug it and plug it in again.';
export const NEW_SOUND_NO_UNDO = 'This load cannot be undone with U. Load your old Bass from My sounds or the Sounds screen.';
/** The same refusal in the words of the part (Bass, Lead or Chord); for the Bass it is NEW_SOUND_NO_UNDO. */
export const newSoundNoUndo = part => `This load cannot be undone with U. Load your old ${OWN_PARTS[partOrBass(part)].word} from My sounds or the Sounds screen.`;
// --- drumkit --- the same refusal for one of the user's own drum kits
export const NEW_KIT_NO_UNDO = 'This kit load cannot be undone with U. Load your old Drum kit from the Sounds screen.';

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
   * @param opts.holdDrainMs  how long holdForFiles waits for running calls to finish (5 s)
   * @param opts.readBackGapMs / opts.readBackTries  the read-back of a LAGGING_READBACK register after its SET:
   *                            up to readBackTries reads, readBackGapMs apart (100 ms, 15 reads)
   */
  constructor(transport = new OrbaTransport(), { host = null, allowedFiles = null, allowedByPart = null, baselineRetryMs = 3000, baselineTries = 3, holdDrainMs = 5000, readBackGapMs = 100, readBackTries = 15, noFiles = false } = {}) {
    super();
    // The web version (docs/WEB.md): no file session ever runs, so holdForFiles refuses before anything happens. Fixed
    // for the life of the device (not writable).
    Object.defineProperty(this, 'noFiles', { value: noFiles === true, writable: false, configurable: false, enumerable: true });
    this.t = transport;
    this.host = host;
    this.allowedFiles = allowedFiles;
    this.allowedByPart = allowedByPart;
    this.baselineRetryMs = baselineRetryMs;
    this.baselineTries = Math.max(1, baselineTries | 0);
    this.holdDrainMs = holdDrainMs;
    this.readBackGapMs = Math.max(0, Number(readBackGapMs) || 0);
    this.readBackTries = Math.max(1, readBackTries | 0);
    this._setSeq = Object.create(null);   // per register: how many _setValue calls started (a newer one supersedes)
    // Which notes of the scale each part's pads play (the Play screen's choice, kept in the app's settings):
    // { lead, chord, bass }, each 'pentatonic', 'diatonic' or 'chromatic' (scales.js resolvePartNotes).
    this.partNotes = { ...DEFAULT_PART_NOTES };
    // A file transfer holds the port: { reason, draining, releasing, anomaly, ... } (holdForFiles).
    this._hold = null;
    this._ops = 0;                // public calls running now (a hold waits for them to finish)
    this._inflight = 0;           // this.t.request calls not answered yet
    this._reconnectPending = false;   // a 'connected' came while held: handled after the hold
    this._transferStopReason = null;  // the read-only reason after a stopped transfer (Check the Orba clears it)
    this.state = {};
    this.firmware = null;        // { major, minor, patch, text } from GET 01@0001 at connect, or null (_readFirmware)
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
    this.t.on('disconnected', () => { this._forgetFirmware(); this._setStatus('searching'); });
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
  /**
   * Drop to read-only and say why (anomaly handling). Also replaces a baseline-wait reason.
   * During a hold the first reason is kept as the hold's anomaly, so the release keeps read-only
   * with it. While the hold is still draining the mode changes at once too (calls still running
   * stop at their next check); once held, the mode keeps showing the hold's reason.
   */
  observe(reason) {
    if (this._hold) {
      if (!this._hold.anomaly) this._hold.anomaly = reason;
      if (!this._hold.draining) return;
    }
    if (this.mode !== 'observe' || this._baselineGate) this._setMode('observe', reason);
  }

  async _onConnected() {
    // A port change during a file transfer: nothing is read now; the release runs this afterwards.
    // The ports changed, so this may be another Orba: its version is unknown until read again, and until then
    // nothing gated on a version is read or written (the release read after a hold included).
    this._forgetFirmware();
    if (this._hold) { this._reconnectPending = true; return; }
    this._reconnectPending = false;
    const seq = ++this._connSeq;
    this._setStatus('connecting');
    try {
      await this._readFirmware();   // first: registers gated on a firmware version (minFirmware) depend on it
      if (seq !== this._connSeq) return;   // a newer connect took over (its read swallows 'port changed')
      await this._readAll();
      if (seq !== this._connSeq) return;   // the same, should the reads finish first
      this._setStatus('ready');
      await this.ensureBaseline();
      if (seq === this._connSeq && this.status === 'ready') this._startPolling();
    } catch (e) {
      // A run superseded by a newer connect (its reads rejected with 'port changed') is not an error.
      if (seq === this._connSeq) this._setStatus('error', e.message);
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
        const a = await this._readAll();
        const b = await this._readAll();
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
    // A sound transfer stopped early: control stays off until Check the Orba passes (its release).
    // These reads answered, so "did not answer" becomes the plain stop reason (a replug that answers).
    if (this._transferStopReason) {
      if (this.mode === 'observe' && (this._baselineGate || this.modeReason === NO_ANSWER_AFTER_TRANSFER)) {
        this._transferStopReason = TRANSFER_STOPPED;
        this._setMode('observe', TRANSFER_STOPPED);
      }
    } else if (this.mode === 'observe' && this._baselineGate) this._setMode('control', '');
    return this.baseline;
  }

  // ---- MIDI / polling -------------------------------------------------------------------
  _onMidi(d, ts) {
    if ((d[0] & 0xf0) === 0xc0) this.scheduleResync(150);   // part changed on the Orba
    this.emit('midi', d, ts);
  }
  scheduleResync(ms = 150) {
    clearTimeout(this._resyncTimer);
    if (this._hold) return;   // the release reads everything again
    this._resyncTimer = setTimeout(() => {
      if (this._hold) return;
      this._ops++;
      this._readAll().catch(() => {}).finally(() => { this._ops--; });
    }, ms);
  }
  pausePolling(ms) { this._pollPausedUntil = Math.max(this._pollPausedUntil, performance.now() + ms); }
  _startPolling() {
    if (this._hold) return;   // the release starts it again
    this._stopPolling();
    let n = 0;
    this._pollTimer = setInterval(async () => {
      if (this.status !== 'ready' || this._hold || performance.now() < this._pollPausedUntil) return;
      n++;
      this._ops++;   // a tick that has started finishes before a hold begins
      try {
        await this._read('transportState');
        await this._read('loopPresent');
        if (n % 5 === 0) await this._read('activePart');
        if (n % 60 === 1) await this._read('battery');
      } catch (e) { this._noteError(e); }
      finally { this._ops--; }
    }, 1000);
  }
  _stopPolling() { clearInterval(this._pollTimer); this._pollTimer = null; }
  _noteError(e) {
    const now = performance.now();
    this._crcWindow = this._crcWindow.filter(t => now - t < 60000);
    this._crcWindow.push(now);
    if (this._crcWindow.length >= 5) this.observe(REPLIES_FAILED);
  }
  /** True when Control is off only because replies failed (resumeControl can lift it). */
  get canResume() {
    return this.status === 'ready' && this.mode === 'observe' && !this._hold && !this._baselineGate && !!this.baseline
      && !this._transferStopReason && this.modeReason === REPLIES_FAILED;
  }
  /**
   * Try again after "Several replies failed": read everything once; when every reply comes back, Control goes on
   * again. Never lifts any other read-only reason (a transfer stop, the baseline, an unexpected reply). -> true / false.
   */
  resumeControl() {
    return this._op(async () => {
      if (!this.canResume) return false;
      this._crcWindow = [];
      try { await this._readAll(); } catch { return false; }
      if (!this.canResume || this._crcWindow.length) return false;
      this._setMode('control', '');
      return true;
    });
  }
  /** Count a failed write / read-back once (an error can pass through several layers). */
  _noteFail(e) {
    if (e && typeof e === 'object') { if (e._orbaNoted) return; try { e._orbaNoted = true; } catch { /* frozen */ } }
    this._noteError(e);
  }

  // ---- public calls and the file-transfer hold ---------------------------------------------
  /**
   * Every public call that talks to the Orba runs through here: refused at entry once a hold has
   * begun (busy refusals never reach _noteError / _noteFail), counted while it runs so a hold can
   * wait for it to finish. Calls made inside it use the private methods directly.
   */
  async _op(fn) {
    if (this._hold) throw busy(this._hold.reason);
    this._ops++;
    try { return await fn(); } finally { this._ops--; }
  }
  /** The one place requests go to the transport (counted, so a hold can wait for the answers). */
  async _request(payload, opts) {
    this._inflight++;
    try { return await this.t.request(payload, opts); } finally { this._inflight--; }
  }
  /** The reason of the running file-transfer hold, or null. */
  get held() { return this._hold ? this._hold.reason : null; }

  /**
   * Hold the port for a file transfer (spec K10: nothing else may talk to the Orba meanwhile).
   * Refused unless ready and in control (or, with forHealthCheck, read-only because a transfer
   * stopped), not held already and not while the looper is timing a take. New calls are refused
   * from now on; calls already running finish first (up to holdDrainMs). Then the device goes
   * read-only with `reason` until release().
   * Returns { transport: { request(payload, opts) }, release(opts) }. The transport sends each
   * request once (retries: 0, never priority) and only until release() starts. release() resolves
   * { mode, modeReason } (see _release).
   */
  async holdForFiles(reason, { forHealthCheck = false } = {}) {
    if (this.noFiles) throw Object.assign(new Error(NO_FILES_TEXT), { kind: 'refused' });
    if (typeof reason !== 'string' || !reason.trim()) throw new Error('internal: a hold needs a reason');
    if (this._hold) throw busy(this._hold.reason);
    // A health check brings control back, so it also needs the safety baseline.
    const afterStop = () => forHealthCheck && !!this.baseline && !!this._transferStopReason && this.mode === 'observe' && this.modeReason === this._transferStopReason;
    if (this.status !== 'ready') throw new Error('The Orba is not connected');
    if (this.mode !== 'control' && !afterStop()) throw new Error(`Read-only mode: ${this.modeReason || 'control is paused'} (sound transfer)`);
    if (performance.now() < this._pollPausedUntil) throw busy('the looper is sending a take. Try again when it stops.');
    const hold = { reason, draining: true, releasing: false, anomaly: null, forHealthCheck, panic: false, done: null };
    this._hold = hold;
    this._stopPolling();
    clearTimeout(this._resyncTimer); this._resyncTimer = null;
    // The Port Map Check reaches the transport directly (device.t.setPartOrder), and a part order
    // change rescans the ports, which drops every pending request: refused until the release.
    const own = Object.getOwnPropertyDescriptor(this.t, 'setPartOrder');
    this.t.setPartOrder = () => { throw busy(reason); };
    hold.restore = () => { if (own) Object.defineProperty(this.t, 'setPartOrder', own); else delete this.t.setPartOrder; };
    this.emit('hold', reason);
    const t0 = Date.now();
    while (this._ops > 0 || this._inflight > 0) {
      if (Date.now() - t0 >= this.holdDrainMs) { this._endHold(hold); throw busy('an earlier change is still running. Try again in a moment.'); }
      await sleep(10);
    }
    if (hold.anomaly) { this._endHold(hold); throw new Error(`Read-only mode: ${hold.anomaly} (sound transfer)`); }
    if (this.status !== 'ready') { this._endHold(hold); throw new Error('The Orba is not connected'); }
    if (this.mode !== 'control' && !afterStop()) { this._endHold(hold); throw new Error(`Read-only mode: ${this.modeReason || 'control is paused'} (sound transfer)`); }
    hold.draining = false;
    this._setMode('observe', reason);
    const transport = {
      request: (payload, opts) => {
        if (this._hold !== hold || hold.releasing) return Promise.reject(new Error('The hold on the Orba has ended; nothing was sent.'));
        if (!opts || opts.retries !== 0) return Promise.reject(new Error('refused: a held request is sent once (retries: 0)'));
        return this._request(payload, { timeout: opts.timeout, retries: 0 });
      },
    };
    const release = (opts) => (hold.done ||= this._release(hold, opts || {}).catch(e => { console.error('hold release', e); return { mode: this.mode, modeReason: this.modeReason }; }));
    return { transport, release };
  }

  /** End a hold that never started (drain timeout, anomaly, disconnect): nothing else changes. */
  _endHold(hold) {
    if (this._hold !== hold) return;
    try { hold.restore(); } catch { /* best effort */ }
    this._hold = null;
    this.emit('hold', null);
    if (this.status === 'ready') this._startPolling();
    if (this._reconnectPending) this._onConnected();
    if (hold.panic) { try { this.panic(); } catch { /* no ports */ } }
  }

  /**
   * release({ stopped, settleMs }) never throws and runs once. Waits settleMs first (still held).
   * stopped (a plain reason): no reads of its own and no polling; read-only until Check the Orba
   * passes. A reconnect deferred during the hold still runs (its reads cannot turn control on) and
   * a panic pressed during the hold is sent.
   * Otherwise: read everything again (spec R1). No answer: read-only until Check the Orba passes
   * (a reconnect alone does not bring control back: the Orba may be crashing on a new sound).
   * Control comes back only if the read-only reason is still the hold's (no anomaly) and no
   * transfer stop is waiting for Check the Orba (unless this is that check); polling restarts, a
   * deferred reconnect runs and a remembered panic is sent. Resolves { mode, modeReason } as they
   * are afterwards.
   */
  async _release(hold, { stopped = null, settleMs = 0 } = {}) {
    const after = () => ({ mode: this.mode, modeReason: this.modeReason });
    if (this._hold !== hold) return after();
    hold.releasing = true;   // the held transport refuses from here on
    let answered = false;
    try {
      const wait = Math.max(0, Math.min(60000, Number(settleMs) || 0));
      if (wait) await sleep(wait);
      if (!stopped) {
        for (const t0 = Date.now(); this._inflight > 0 && Date.now() - t0 < this.holdDrainMs;) await sleep(10);
        if (this.status === 'ready' && this._inflight === 0) {
          try { await this._readAll(); answered = true; } catch { answered = false; }
        }
      }
    } catch { /* release never throws */ }
    try { hold.restore(); } catch { /* best effort */ }
    if (this._hold === hold) this._hold = null;
    this.emit('hold', null);
    try {
      if (stopped) {
        this._transferStopReason = TRANSFER_STOPPED;
        this._setMode('observe', TRANSFER_STOPPED);
        // A replug during the hold: read the Orba now, or it stays 'searching' while plugged in.
        // TRANSFER_STOPPED is not a baseline wait, so ensureBaseline keeps it (control stays off).
        if (this._reconnectPending) await this._onConnected();
        if (hold.panic) { try { this.panic(); } catch { /* no ports */ } }
        return after();
      }
      if (hold.anomaly) this._setMode('observe', hold.anomaly);
      else if (!answered) {
        this._transferStopReason = NO_ANSWER_AFTER_TRANSFER;
        this._setMode('observe', NO_ANSWER_AFTER_TRANSFER);
      } else if (this.mode === 'observe' && (this.modeReason === hold.reason || (hold.forHealthCheck && this.modeReason === this._transferStopReason))) {
        if (this._transferStopReason && !hold.forHealthCheck) this._setMode('observe', this._transferStopReason);
        else {
          this._transferStopReason = null;
          this._setMode('control', '');
        }
      }
      // No polling against an Orba that did not answer: its failures would replace that reason.
      if (answered && this.status === 'ready') this._startPolling();
      if (this._reconnectPending) await this._onConnected();
      if (hold.panic) this.panic();
    } catch (e) { console.error('hold release', e); }
    return after();
  }

  /**
   * After a FileSession load of a new sound of the user's (Bass, Lead or Chord; it bypasses selectPreset):
   * journal it as preset.<part> so U knows about it. The earlier sound of that part is kept only if this app
   * loaded it and it can be selected again; otherwise U refuses this entry (newSoundNoUndo).
   */
  noteSoundLoaded(part, { presetName } = {}) {
    if (typeof part !== 'string' || !Object.hasOwn(OWN_PARTS, part)) throw new Error(`internal: noteSoundLoaded needs Bass, Lead or Chord (got ${part})`);
    if (typeof presetName !== 'string' || !presetName) throw new Error('internal: noteSoundLoaded needs the preset file name');
    const prev = this.loadedFiles?.[part];
    const before = this._loadable(part, prev) ? prev : null;
    this.loadedFiles = { ...(this.loadedFiles || {}), [part]: null };   // not an allowlisted file
    this._journal(`preset.${part}`, before, presetName, `${OWN_PARTS[part].word} sound (new)`, { newSound: true });
  }
  /**
   * A load whose name read-back says the Orba did not take it (library.js loadWords): selectPreset recorded the file
   * as loaded once its writes were ACKed, so forget it, or the next Play or Load of the same file would skip the load
   * or call an unchanged name a good load (feedback 2026-12-19). Only clears; never sends anything.
   */
  noteNotTaken(part, file) {
    if (this.loadedFiles?.[part] === file) this.loadedFiles = { ...this.loadedFiles, [part]: null };
  }
  /** noteSoundLoaded for the Bass (the same journal entry as before Lead and Chord sounds existed). */
  noteBassLoaded(o) { return this.noteSoundLoaded('bass', o); }

  // --- drumkit ---
  /**
   * The same for one of the user's own drum kits, loaded through a FileSession (files.js loadDrumPreset).
   * before: the stock kit file the caller found from the name the Orba showed (used when this app did not
   * load the Drum part itself), only if it can be selected again.
   */
  noteDrumLoaded({ presetName, before: guess = null } = {}) {
    if (typeof presetName !== 'string' || !presetName) throw new Error('internal: noteDrumLoaded needs the kit file name');
    const prev = this.loadedFiles?.drum;
    const before = this._loadable('drum', prev) ? prev : this._loadable('drum', guess) ? guess : null;
    this.loadedFiles = { ...(this.loadedFiles || {}), drum: null };
    this._journal('preset.drum', before, presetName, 'Drum kit (yours)', { newSound: true });
  }

  /**
   * The Add sound latch says a sound transfer stopped early and was not checked yet (also after a
   * restart that found a transfer still marked as running, when a file may be open on the Orba):
   * read-only until Check the Orba passes, as after a stop in this session. Idempotent. While held
   * the release keeps it. Any other read-only reason stays shown (an anomaly, a baseline problem,
   * this stop already); ensureBaseline and the release never turn control on while it is set.
   */
  noteTransferStopped() {
    if (!this._transferStopReason) this._transferStopReason = TRANSFER_STOPPED;
    if (this._hold && !this._hold.draining) return;
    // Control on (or a hold still draining), or nothing read yet at start: read-only now.
    if (this.mode === 'control' || (this._baselineGate && this.modeReason === BASELINE_WAIT)) {
      this._stopPolling();
      this._setMode('observe', this._transferStopReason);
    }
  }

  // ---- reads -----------------------------------------------------------------------------
  read(id) { return this._op(() => this._read(id)); }
  async _read(id) {
    const r = REG[id];
    if (!r) throw new Error(`unknown register ${id}`);
    if (!this.supports(id)) throw new Error(`${r.label} needs newer firmware on the Orba, so it is not read.`);
    // Held: only the release's own reads (calls that started before the hold finish while it drains).
    if (this._hold && !this._hold.draining && !this._hold.releasing) throw busy(this._hold.reason);
    const reply = await this._request([GET, r.domain, ...u16(r.addr)]);
    if (reply[0] !== GET || reply[1] !== r.domain || ((reply[2] << 8) | reply[3]) !== r.addr) {
      this.observe(`The Orba answered ${r.label} with an unexpected reply. Control is paused to be safe.`);
      throw new Error(`${id}: unexpected reply`);
    }
    const v = decodeValue(r, reply.slice(4));
    if (this.state[id] !== v) { this.state[id] = v; this.emit('change', id, v); }
    return v;
  }
  /**
   * The main firmware version (registers.js SYSTEM_INFO): Connect sends this read to every Orba while it detects it.
   * Any other answer, or none, leaves it unknown (null), which counts as older than every minFirmware, so nothing gated
   * on a version is ever read or written. Kept as state.firmware ('1.3.1' or null) for the screens.
   */
  async _readFirmware() {
    let fw = null;
    try {
      const reply = await this._request([GET, SYSTEM_INFO.domain, ...u16(SYSTEM_INFO.addr)]);
      if (reply?.[0] === GET && reply[1] === SYSTEM_INFO.domain && ((reply[2] << 8) | reply[3]) === SYSTEM_INFO.addr) fw = decodeFirmware(reply.slice(4));
    } catch { fw = null; }
    this._setFirmware(fw);
    return fw;
  }
  _forgetFirmware() { this._setFirmware(null); }
  /** Sets the version, and drops values of registers this Orba is not known to have (read from an earlier Orba). */
  _setFirmware(fw) {
    this.firmware = fw;
    this._gatedUnreadable = new Set();   // gated registers this Orba did not answer, for this version read only (_readGated)
    const text = fw?.text ?? null;
    if (this.state.firmware !== text) { this.state.firmware = text; this.emit('change', 'firmware', text); }
    for (const r of REGISTERS) {
      if (r.minFirmware && !this.supports(r.id) && r.id in this.state) { delete this.state[r.id]; this.emit('change', r.id, null); }
    }
  }
  /**
   * False for a register gated on a firmware version (minFirmware) this Orba is not known to have, or that it did not
   * answer since its version was read (_readGated).
   */
  supports(id) {
    const r = REG[id];
    return !!r && (!r.minFirmware || (firmwareAtLeast(this.firmware, r.minFirmware) && !this._gatedUnreadable?.has(id)));
  }
  /** The gated registers this Orba did not answer since its version was read (for Diagnostics). */
  gatedUnreadable() { return [...(this._gatedUnreadable ?? [])]; }
  readAll() { return this._op(() => this._readAll()); }
  async _readAll() {
    for (const r of REGISTERS) {
      if (!this.supports(r.id)) continue;
      if (r.minFirmware) await this._readGated(r.id); else await this._read(r.id);
    }
    this.emit('synced', { ...this.state });
    return { ...this.state };
  }
  /**
   * A register gated on a firmware version is optional: its address comes from a study of Artiphon Connect, not from a
   * real Orba (registers.js partScale.*). So a failed read (no answer, an error, an unexpected reply) is not an error:
   * no observe, no failed reply counted, and the connect, resync, baseline and release reads carry on. The register
   * then counts as not supported (hidden on the screens, never written) until the version is read again.
   */
  async _readGated(id) {
    const r = REG[id];
    if (this._hold && !this._hold.draining && !this._hold.releasing) throw busy(this._hold.reason);
    const unreadable = this._gatedUnreadable;   // a newer version read replaces the set; a late failure stays in the old one
    let reply = null;
    try { reply = await this._request([GET, r.domain, ...u16(r.addr)]); } catch { reply = null; }
    if (!reply || reply[0] !== GET || reply[1] !== r.domain || ((reply[2] << 8) | reply[3]) !== r.addr || reply.length < 5) {
      unreadable?.add(id);
      if (unreadable === this._gatedUnreadable && id in this.state) { delete this.state[id]; this.emit('change', id, null); }
      return null;
    }
    const v = decodeValue(r, reply.slice(4));
    if (this.state[id] !== v) { this.state[id] = v; this.emit('change', id, v); }
    return v;
  }

  // ---- writes ----------------------------------------------------------------------------
  _assertControl(what) {
    if (this.status !== 'ready') throw new Error('The Orba is not connected');
    if (this.mode !== 'control') throw new Error(`Read-only mode: ${this.modeReason || 'control is paused'} (${what})`);
  }
  async _setRaw(domain, addr, bytes, opts) {
    // Held (or releasing): no SET at all. While the hold drains, calls that started before still finish.
    if (this._hold && !this._hold.draining) throw busy(this._hold.reason);
    try {
      const reply = await this._request([SET, domain, ...u16(addr), ...bytes], opts);
      if (!isAck(reply)) throw new Error('no ACK from the Orba');
    } catch (e) { this._noteFail(e); throw e; }
  }
  _journal(id, before, after, label, extra = null) {
    const e = { t: Date.now(), id, before, after, label, ...extra };
    this.journal.push(e);
    if (this.journal.length > 500) this.journal.shift();
    try { this.host?.appendJournal?.(e)?.catch?.(() => {}); } catch { /* the journal file is best effort */ }
    this.emit('journal', e);
  }

  /** Validated write + read-back + journal. */
  set(id, value, opts) { return this._op(() => this._setValue(id, value, opts)); }
  async _setValue(id, value, { journal = true } = {}) {
    this._assertControl(id);
    const r = REG[id];
    if (!r) throw new Error(`unknown register ${id}`);
    if (!this.supports(id)) throw new Error(`${r.label} needs firmware 1.3 or later on the Orba, so nothing was sent.`);
    const bytes = encodeValue(r, value);
    const before = this.state[id];
    const seq = (this._setSeq[id] = (this._setSeq[id] || 0) + 1);
    let back;
    const want = Math.round(value);
    // The active part (LAGGING_READBACK): read again until it matches, readBackGapMs apart, at most readBackTries reads.
    // A newer write of the same register (two part keys pressed quickly) takes over: this one stops quietly (no
    // error, no failure counted, no journal entry); the newer write checks its own value.
    const lagging = LAGGING_READBACK.includes(id), superseded = () => lagging && this._setSeq[id] !== seq;
    try {
      await this._setRaw(r.domain, r.addr, bytes);
      back = await this._read(id);
      if (lagging) {
        for (let n = 1; back !== want && n < this.readBackTries; n++) {
          await sleep(this.readBackGapMs);
          if (superseded()) return back;
          back = await this._read(id);
        }
      } else {
        // The Orba ACKs some writes before it has applied them (feedback 2026-12-16: the first press on a part
        // errored, the second worked). Read again a few times before calling it a refusal.
        for (const wait of READBACK_SETTLE_MS) {
          if (back === want) break;
          await sleep(wait);
          back = await this._read(id);
        }
      }
      if (back !== want && superseded()) return back;
    } catch (e) { this._noteFail(e); throw e; }
    // The Orba answered, it just kept another value: not a failed reply, so it does not count toward pausing Control.
    if (back !== want) throw new Error(`${r.label}: the Orba kept ${back}, not ${value}`);
    if (journal && before !== back) this._journal(id, before, back, r.label);
    return back;
  }

  /** Undo the newest journal entry (register writes only). */
  undo() { return this._op(() => this._undo()); }
  async _undo() {
    const e = this.journal.at(-1);
    if (!e) return null;
    // A new sound loaded through a file session (noteSoundLoaded, noteDrumLoaded) with no known earlier sound:
    // refused in the words of its part, and the entry stays, so U never undoes an older change while the new
    // sound is still loaded (a later load of that part through selectPreset lifts this).
    if (e.newSound && !e.before) throw new Error(e.id === 'preset.drum' ? NEW_KIT_NO_UNDO : newSoundNoUndo(e.id.slice(7)));
    // A sound change whose earlier sound is not known cannot be put back. Drop the entry, so the
    // next undo reaches older changes, and report it as skipped (nothing was written).
    // A per-part scale (firmware 1.3) that cannot be put back: the Orba's own default (0, never written) was the
    // earlier value, or this Orba is not known to have the setting (another Orba, or its version unknown).
    const gated = REG[e.id]?.minFirmware && (!this.supports(e.id) || !REG[e.id].values.includes(e.before));
    if ((e.id.startsWith('preset.') && !e.before) || gated) {
      this.journal.pop();
      this.emit('journal', null);
      return { ...e, skipped: true };
    }
    if (e.id.startsWith('preset.')) {
      await this._selectPreset(e.id.slice(7), e.before, { journal: false });
    } else if (e.id === 'keyscale') {
      await this._setKeyScale(e.before.root, e.before.scale, { journal: false });
    } else {
      await this._setValue(e.id, e.before, { journal: false });
    }
    this.journal.pop();
    this.emit('journal', null);
    return e;
  }

  /**
   * Looper transport. Erase loop / erase song only with { confirmed: true }, which only the guarded
   * confirm dialog passes (ARCHITECTURE rule 4). Emits 'transport' (action) after the write.
   */
  transport(action, opts) { return this._op(() => this._transport(action, opts)); }
  async _transport(action, { confirmed = false } = {}) {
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
  setKeyScale(root, scale, opts) { return this._op(() => this._setKeyScale(root, scale, opts)); }
  /** The older Lead choice: true when Lead plays every note of the scale (partNotes.lead 'diatonic'). */
  get leadAllNotes() { return this.partNotes?.lead === 'diatonic'; }
  set leadAllNotes(on) { this.partNotes = { ...resolvePartNotes(this.partNotes), lead: on === true ? 'diatonic' : 'pentatonic' }; }
  /** opts.notes: each part's choice for this call (default: this.partNotes); opts.leadAll (true/false) sets Lead's only. */
  async _setKeyScale(root, scale, { journal = true, notes = this.partNotes, leadAll } = {}) {
    this._assertControl('key/scale');
    if (!Number.isInteger(root) || root < 0 || root > 11) throw new Error(`The key must be 0-11 (got ${root}).`);
    if (!Number.isInteger(scale) || scale < 0 || scale > 10) throw new Error(`The scale must be 0-10 (got ${scale}).`);
    const kinds = resolvePartNotes(notes);
    if (typeof leadAll === 'boolean') kinds.lead = leadAll ? 'diatonic' : 'pentatonic';
    const tables = padTables(root, scale, kinds);
    for (const part of ['lead', 'chord', 'bass']) if (!isValidPadTable(tables[part])) throw new Error('internal: bad pad table');
    const keyVal = keyRegisterValue(this.state.key, root);
    encodeValue(REG.key, keyVal);     // range checks for both labels, before anything is sent
    encodeValue(REG.scale, scale);
    const before = { root: ((this.state.key ?? 24) % 12), scale: this.state.scale ?? 0 };
    let wrote = 0, done = false;
    try {
      await this._setValue('key', keyVal, { journal: false }); wrote++;
      await this._setValue('scale', scale, { journal: false }); wrote++;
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

  /**
   * Load a sound into a part (or a song). Only allowlisted filenames, and only into their own part.
   * opts.before: the caller's best guess at the file loaded now (from the name the Orba reports), so
   * the first change of a session can be undone. Used only when this app has not loaded the part yet.
   */
  selectPreset(target, filename, opts) { return this._op(() => this._selectPreset(target, filename, opts)); }
  /** The same checks selectPreset makes: a file it would refuse is never journaled as 'before', so an undo can never get stuck on it. */
  _loadable(target, f) {
    const fileRe = target === 'song' ? FILE_RE.song : FILE_RE.preset;
    return typeof f === 'string' && fileRe.test(f) && (!this.allowedFiles || this.allowedFiles.has(f)) &&
      (!this.allowedByPart || this.allowedByPart[target]?.has?.(f) === true);
  }
  async _selectPreset(target, filename, { journal = true, before = null } = {}) {
    this._assertControl('sound');
    if (!Object.hasOwn(SELECT, target)) throw new Error(`unknown target ${target}`);
    const fileRe = target === 'song' ? FILE_RE.song : FILE_RE.preset;
    const loadable = f => this._loadable(target, f);
    if (!fileRe.test(filename)) throw new Error(`refusing odd filename ${filename}`);
    if (this.allowedFiles && !this.allowedFiles.has(filename)) throw new Error('That sound is not known to be on a stock Orba 2, so it is not loaded.');
    if (this.allowedByPart && !this.allowedByPart[target]?.has?.(filename)) throw new Error('That sound does not belong to this part.');
    const nameId = { lead: 'leadName', chord: 'chordName', bass: 'bassName', drum: 'drumName', song: 'songName' }[target];
    const beforeFile = this.loadedFiles?.[target] || (loadable(before) ? before : null);
    let wrote = false;
    try {
      await this._setRaw(0x03, SELECT[target], filenameBytes(filename), { timeout: 1500 });
      wrote = true;
      if (target !== 'song') await this._setRaw(SELECT_COMMIT.domain, SELECT_COMMIT.addr, [0x00], { timeout: 1500 });
      this.loadedFiles = { ...(this.loadedFiles || {}), [target]: filename };
      await sleep(350);
      await this._read(nameId);
      for (const k of ['volume', 'pan', 'reverb', 'delay']) if (target !== 'song') await this._read(`fx.${target}.${k}`);
    } catch (e) {
      this._noteFail(e);
      if (wrote) this.observe('A sound change stopped halfway. Control is paused to be safe; check the sound on the Orba.');
      throw e;
    } finally {
      if (journal && wrote) {
        // A new sound loaded earlier (noteSoundLoaded) is no longer loaded: U may pass its entry now
        // (skipped, as any sound whose earlier sound is unknown) and reach older changes.
        for (const j of this.journal) if (j.id === `preset.${target}` && j.newSound) j.newSound = false;
        this._journal(`preset.${target}`, beforeFile, filename, `${target} sound`);
      }
    }
    this.emit('synced', { ...this.state });
    return this.state[nameId];
  }

  /**
   * Play notes on the Orba's own synth: raw channel-1 MIDI addressed to a part. The transport sends
   * it to that part's port (firmware 1.0.x) or puts it on the part's channel on the shared port (1.1.17+).
   * Note-offs (8n, or 9n with velocity 0), CC120 and CC123 go out whenever the ports exist, even
   * while connecting or after an error, so stuck notes can always be released.
   * During a file-transfer hold nothing at all is sent (returns false): the notes would share the
   * USB output with the file frames.
   */
  sendToPart(part, bytes, timestamp) {
    const b = Array.from(bytes);
    if (!b.length || b[0] >= 0xf0) throw new Error('only channel messages may be sent to part ports');
    if (this._hold) return false;
    const hi = b[0] & 0xf0;
    const isOff = hi === 0x80 || (hi === 0x90 && b[2] === 0) || (hi === 0xb0 && (b[1] === 120 || b[1] === 123));
    if (this.status !== 'ready' && !(isOff && this.t.ports)) return false;
    this.t.sendToPart(part, b, timestamp);
    return true;
  }

  /**
   * All notes off for every part (each part's port, or each part's channel on a shared port):
   * CC123 + CC120, then an explicit note-off for all 128 notes (whether the Orba's synth honours
   * CC123 is not tested on hardware). During a hold it is remembered and sent once by the release.
   */
  panic() {
    if (this._hold) { this._hold.panic = true; return; }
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
  applySnapshot(snap, opts) { return this._op(() => this._applySnapshot(snap, opts)); }
  async _applySnapshot(snap, { onProgress } = {}) {
    const ids = Object.keys(snap || {}).filter(id => isSnapshotId(id) && REG[id]?.writable && snap[id] != null);
    for (const id of ids) encodeValue(REG[id], snap[id]);
    let i = 0, wrote = 0;
    for (const id of ids) {
      if (this.state[id] !== snap[id]) {
        try { await this._setValue(id, snap[id]); wrote++; }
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
