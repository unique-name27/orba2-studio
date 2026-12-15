// Always-on MIDI capture ("never lose an idea").
// Keeps everything the Orba plays in a ring buffer (last 15 min / 300k events), writes a crash-safe
// journal to userData/capture/ every second, splits the stream into takes at silence, saves
// "the last 30 s / 2 min / 5 min" or a take as a type-1 MIDI file (480 PPQ, one track per part,
// tempo + key signature), and can replay a take through the Orba's own sounds.
// Talks to the device only through ctx.device (on('midi'), sendToPart, panic, state).
import { writeSmf, msToTicks, keySignature } from '../../core/smf.js';
import { PART_KEYS, PART_NAMES, SCALES } from '../../core/registers.js';
import { keyName, rootOf } from '../../core/scales.js';

export const PAGE_SIZE = 5;
export const RETAIN_MS = 15 * 60 * 1000;
export const MAX_EVENTS = 300000;
const PPQ = 480;
const AREA = 'capture';
const FLUSH_MS = 1000;
const LOOKAHEAD_MS = 100;
const PUMP_MS = 25;
const STUCK_MS = 30000;          // a "held" note with no activity this long is treated as released
const ONE_SHOT_MS = 250;         // length given to a drum hit that never got a note-off
const MAX_TAKES = 200;
const KEEP_CLOSED = 10;          // newest cleanly-closed session journals always kept
const KEEP_CLOSED_DAYS = 7;      // older closed journals beyond those are pruned
const RECOVERY_SCAN = 5;         // newest unclosed sessions checked for recovery
const SCAN_WAIT_MS = 1200;       // install() waits at most this long for the recovery scan
const DATA_LEN = { 0x8: 2, 0x9: 2, 0xa: 2, 0xb: 2, 0xc: 1, 0xd: 1, 0xe: 2 };
const CTX_IDS = new Set(['tempo', 'key', 'scale', 'midiMode', 'activePart']);
export const GAP_CHOICES = [2, 4, 8, 15];

// Per-part MIDI mode channels (wire index): Lead 1, Chord 16, Bass 9, Drum 10.
export const CH_TO_PART = { 0: 'lead', 15: 'chord', 8: 'bass', 9: 'drum' };
const PART_ORDER = { lead: 0, chord: 1, bass: 2, drum: 3 };

const isNoteOn = b => (b[0] & 0xf0) === 0x90 && b[2] > 0;
const isNoteOff = b => (b[0] & 0xf0) === 0x80 || ((b[0] & 0xf0) === 0x90 && b[2] === 0);
const noteKey = b => ((b[0] & 0x0f) << 7) | b[1];

/** Which Orba part a channel belongs to (per-part MIDI mode only), else null. */
export function partOf(ch, midiMode) { return (midiMode ?? 0) === 0 ? (CH_TO_PART[ch] || null) : null; }
export function trackInfo(ch, midiMode) {
  const p = partOf(ch, midiMode);
  return p ? { key: p, name: PART_NAMES[p], order: PART_ORDER[p], channel: ch }
           : { key: `ch${ch + 1}`, name: `Channel ${ch + 1}`, order: 10 + ch, channel: ch };
}

const pad2 = n => String(n).padStart(2, '0');
/** Local "2026-11-28 14-05-33" (safe in file names). */
export function fileStamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
}
export const spanLabel = s => (s < 60 ? `${s} s` : `${+(s / 60).toFixed(1)} min`);
const spanWords = s => (s < 60 ? `${s} seconds` : s === 60 ? '1 minute' : `${+(s / 60).toFixed(1)} minutes`);
const dirOf = p => p.replace(/[\\/][^\\/]*$/, '');
const closedName = file => file.replace(/\.jsonl$/, '.closed');
const sessionDate = file => {
  const m = /^session-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d(?:\.\d+)?Z)\.jsonl$/.exec(file);
  return m ? Date.parse(`${m[1]}:${m[2]}:${m[3]}`) : NaN;
};

function toBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  if (typeof btoa === 'function') return btoa(s);
  return globalThis.Buffer.from(u8).toString('base64');   // node tests
}

/** Channels whose notes are one-shots (drum hits): they never hold a take open. */
export const oneShotFor = midiMode => ((midiMode ?? 0) === 0 ? new Set([9]) : null);

/**
 * Gather what a file or a replay needs from a time-ordered list of {t, b} events.
 * @param prior        events before `list` (only used to "chase" controller state)
 * @param opts.until   notes still held at the end are released here (e.g. the moment of saving)
 * @param opts.oneShot Set of channels whose notes are one-shots (a hit with no note-off gets ONE_SHOT_MS)
 */
export function collect(list, prior = [], { until = null, oneShot = null } = {}) {
  const isOneShot = ch => !!oneShot && oneShot.has(ch);
  let first = -1;
  const noteCh = new Set();
  for (let i = 0; i < list.length; i++) {
    if (isNoteOn(list[i].b)) { noteCh.add(list[i].b[0] & 0x0f); if (first < 0) first = i; }
  }
  if (first < 0) return null;
  let last = first;
  for (let i = list.length - 1; i > first; i--) {
    const b = list[i].b;
    if ((isNoteOn(b) || isNoteOff(b)) && noteCh.has(b[0] & 0x0f)) { last = i; break; }
  }
  // "Chase": the controller / bend / pressure state in effect when the first note starts.
  const chase = new Map();
  const feed = b => {
    const ch = b[0] & 0x0f, hi = b[0] & 0xf0;
    if (!noteCh.has(ch)) return;
    const k = hi === 0xb0 ? `cc${b[1]}` : hi === 0xe0 ? 'pb' : hi === 0xd0 ? 'cp' : null;
    if (!k) return;
    if (!chase.has(ch)) chase.set(ch, new Map());
    chase.get(ch).set(k, b);
  };
  for (const e of prior) feed(e.b);
  for (let i = 0; i < first; i++) feed(list[i].b);

  const events = [];
  const held = new Map();          // note key -> start time, for notes sounding right now
  const sustainingOn = ch => { for (const k of held.keys()) if ((ch == null || (k >> 7) === ch) && !isOneShot(k >> 7)) return true; return false; };
  let notes = 0, tEnd = list[first].t;
  for (let i = first; i < list.length; i++) {
    // After the last note event, keep going only while a (non one-shot) note is still held, and
    // only for that note's channel: its bend / pressure / controllers still shape the sound.
    if (i > last && !sustainingOn(null)) break;
    const e = list[i], b = e.b, ch = b[0] & 0x0f;
    if (!noteCh.has(ch) || (b[0] & 0xf0) === 0xc0) continue;   // Program Change = Orba part switch, not a sound
    if (i > last && !sustainingOn(ch)) continue;
    if (isNoteOn(b)) {
      const k = noteKey(b);
      if (held.has(k)) events.push({ t: e.t, b: [0x80 | ch, b[1], 0] });   // struck again without a release
      held.set(k, e.t); notes++;
    } else if (isNoteOff(b)) {
      const k = noteKey(b);
      if (!held.has(k)) continue;                              // started before the range, or already ended
      held.delete(k);
    }
    events.push(e);
    tEnd = e.t;
  }
  const t0 = list[first].t;
  const endAt = until != null && sustainingOn(null) ? Math.max(tEnd, until) : tEnd;
  // Still sounding at the end: sustained notes end at `endAt`; one-shot hits always get
  // ONE_SHOT_MS, even past the last event, so a take that ends on a drum hit keeps a real note
  // (zero-length notes are dropped by some programs). The take's end moves out to cover it.
  let endOut = endAt;
  for (const [k, ts] of held) {
    const t = isOneShot(k >> 7) ? ts + ONE_SHOT_MS : endAt;
    events.push({ t, b: [0x80 | (k >> 7), k & 0x7f, 0] });
    if (t > endOut) endOut = t;
  }
  events.sort((a, b) => a.t - b.t);                            // stable: same-time order is kept
  const chaseList = [];
  for (const m of chase.values()) for (const b of m.values()) chaseList.push(b);
  return { events, chase: chaseList, t0, tEnd: endOut, notes, channels: [...noteCh].sort((a, b) => a - b) };
}

/** Turn collected events into SMF bytes. ctx = { tempo (BPM), key (register), scale, midiMode }. */
export function render(c, ctx, title, { endAt = null } = {}) {   // --- history --- endAt: the file lasts at least to there
  const bpm = Math.max(20, Math.min(300, Number(ctx.tempo) || 120));
  const tick = t => msToTicks(t - c.t0, bpm, PPQ);
  const tracks = new Map();
  const tr = ch => {
    let x = tracks.get(ch);
    if (!x) { x = { info: trackInfo(ch, ctx.midiMode), events: [] }; tracks.set(ch, x); }
    return x;
  };
  for (const ch of c.channels) tr(ch);
  for (const b of c.chase) tr(b[0] & 0x0f).events.push({ tick: 0, bytes: b });
  for (const e of c.events) tr(e.b[0] & 0x0f).events.push({ tick: tick(e.t), bytes: e.b });
  const list = [...tracks.values()].sort((a, b) => a.info.order - b.info.order);
  const bytes = writeSmf({
    ppq: PPQ, tempoBpm: bpm, keySig: keySignature(rootOf(ctx.key), ctx.scale ?? 0), name: title,
    endTick: endAt != null && endAt > c.t0 ? tick(endAt) : 0,   // --- history ---
    tracks: list.map(x => ({ name: x.info.name, events: x.events })),
  });
  return { bytes, notes: c.notes, durationMs: c.tEnd - c.t0, parts: list.map(x => x.info) };
}

/** Parse a capture journal (JSONL). Returns { header, ctx, events, closed }. */
export function parseJournal(text) {
  const out = { header: null, ctx: null, events: [], closed: false, ctxLines: [] };
  for (const line of String(text || '').split('\n')) {
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }   // a crash can cut the last line short
    if (Array.isArray(o.b)) { if (Number.isFinite(o.t) && o.b.length && o.b[0] >= 0x80 && o.b[0] < 0xf0) out.events.push({ t: o.t, b: o.b }); }
    else if (o.session && !out.header) out.header = o;
    else if (o.ctx) out.ctxLines.push(o);
    else if (o.closed) out.closed = true;
  }
  out.events.sort((a, b) => a.t - b.t);
  const h = out.header || {};
  let ctx = { tempo: h.tempo ?? 120, key: h.key ?? 24, scale: h.scale ?? 0, midiMode: h.midiMode ?? 0 };
  const firstNote = out.events.find(e => isNoteOn(e.b));
  for (const l of out.ctxLines) if (!firstNote || l.t <= firstNote.t) ctx = { ...ctx, ...l.ctx };
  out.ctx = ctx;
  return out;
}

/**
 * Create the capture engine. `opts` exist for tests: a fake clock and manual ticking.
 * @param opts.now      () => ms on the performance.now() timeline
 * @param opts.wallNow  () => epoch ms
 * @param opts.timers   false = no intervals; call api._tick() / api._pump() by hand
 */
export function createCapture(ctx, { now = () => performance.now(), wallNow = () => Date.now(), timers = true } = {}) {
  const { device, host, store, actions } = ctx;
  const status = (t, l) => ctx.ui?.status?.(t, l);
  const epoch = wallNow() - now();
  const wallOf = t => epoch + t;
  const gapSec = () => Math.max(1, Math.min(60, Number(ctx.settings?.get?.()?.captureGapSec) || 4));
  const later = (fn, ms) => (timers ? setTimeout(fn, ms) : fn());

  // ---- ring buffer ------------------------------------------------------------------------
  const ring = {
    buf: [], head: 0, notes: 0,
    get size() { return this.buf.length - this.head; },
    get oldest() { return this.head < this.buf.length ? this.buf[this.head].t : null; },
    get newest() { return this.head < this.buf.length ? this.buf[this.buf.length - 1].t : null; },
    push(e) { this.buf.push(e); if (isNoteOn(e.b)) this.notes++; },
    trim(t) {
      const minT = t - RETAIN_MS, len = this.buf.length;
      let h = this.head;
      while (h < len && (len - h > MAX_EVENTS || this.buf[h].t < minT)) { if (isNoteOn(this.buf[h].b)) this.notes--; h++; }
      this.head = h;
      if (h > 50000 && h > len / 2) { this.buf = this.buf.slice(h); this.head = 0; }
    },
    lower(t) { let lo = this.head, hi = this.buf.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.buf[m].t < t) lo = m + 1; else hi = m; } return lo; },
    upper(t) { let lo = this.head, hi = this.buf.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.buf[m].t <= t) lo = m + 1; else hi = m; } return lo; },
  };
  const collectRing = (t0, t1, opts) => {
    const a = ring.lower(t0), b = ring.upper(t1);
    return collect(ring.buf.slice(a, b), ring.buf.slice(ring.head, a), opts);
  };

  // ---- device context timeline (tempo / key / scale / MIDI mode at any moment) -------------
  const snapCtx = () => {
    const s = device.state || {};
    return { tempo: s.tempo ? s.tempo / 100 : 120, key: s.key ?? 24, scale: s.scale ?? 0, midiMode: s.midiMode ?? 0, activePart: s.activePart ?? 0 };
  };
  const ctxLog = [];
  const ctxAt = t => { let c = ctxLog[0]?.c || snapCtx(); for (const x of ctxLog) { if (x.t <= t) c = x.c; else break; } return c; };

  // ---- journal (crash recovery) -------------------------------------------------------------
  let session = null;      // { file, base, t0, startedAt }
  let lineQ = [];          // header / ctx lines waiting for the next flush
  let journalQ = [];       // events waiting for the next flush
  let retryText = '';
  let writing = false;
  let journalOk = true;
  let journalWarned = false;
  let closed = false;

  const ctxJson = c => ({ tempo: c.tempo, key: c.key, keyName: keyName(c.key), scale: c.scale, scaleName: SCALES[c.scale] ?? `Scale ${c.scale}`, midiMode: c.midiMode });
  function startSession(t) {
    const startedAt = new Date(wallOf(t)).toISOString();
    const base = `session-${startedAt.replace(/:/g, '-')}`;
    session = { file: `${base}.jsonl`, base, t0: t, startedAt };
    lineQ.unshift(JSON.stringify({ session: base, startedAt, ...ctxJson(ctxAt(t)), app: 'Orba 2 Studio', v: 1 }));
  }
  function pendingText() {
    let text = retryText;
    for (const l of lineQ) text += `${l}\n`;
    for (const e of journalQ) text += `{"t":${(e.t - session.t0).toFixed(1)},"b":[${e.b.join(',')}]}\n`;
    retryText = ''; lineQ = []; journalQ = [];
    return text;
  }
  async function flush() {
    if (!session || writing || closed) return;
    if (!lineQ.length && !journalQ.length && !retryText) return;
    const text = pendingText();
    writing = true;
    try {
      await host.data.append(AREA, session.file, text);
      journalOk = true;
    } catch (e) {
      journalOk = false;
      retryText = text.length > 8e6 ? '' : text;
      if (!journalWarned) { journalWarned = true; status(`The capture safety journal could not be written (${e?.message || e}). Saving MIDI files still works.`, 'warn'); }
    } finally { writing = false; }
  }
  function logCtx() {
    const c = snapCtx(), last = ctxLog.at(-1)?.c;
    if (last && ['tempo', 'key', 'scale', 'midiMode', 'activePart'].every(k => last[k] === c[k])) return;
    const t = now();
    ctxLog.push({ t, c });
    if (session) lineQ.push(JSON.stringify({ t: +(t - session.t0).toFixed(1), ctx: c }));
  }

  // ---- takes ----------------------------------------------------------------------------------
  let takes = [];          // oldest first
  let open = null;
  let nextId = 1;
  const held = new Set();  // sounding note keys (drum hits excluded: they never hold a take open)
  let lastNote = -Infinity;
  let page = 0;

  function closeTake() { if (open) { open.open = false; open = null; } }
  function noteOn(b, t) {
    if (open && held.size === 0 && t - lastNote > gapSec() * 1000) closeTake();
    if (!open) {
      open = { id: nextId++, start: t, end: t, notes: 0, channels: new Set(), wall: wallOf(t), ctx: ctxAt(t), open: true };
      takes.push(open);
      if (takes.length > MAX_TAKES) takes.shift();
    }
    const ch = b[0] & 0x0f;
    open.notes++;
    open.channels.add(ch);
    if (!oneShotFor(open.ctx.midiMode)?.has(ch)) held.add(noteKey(b));
    open.end = t; lastNote = t;
  }
  function noteOff(b, t) {
    held.delete(noteKey(b));
    if (open) open.end = Math.max(open.end, t);
    lastNote = t;
  }
  const summary = tk => ({
    id: tk.id, wall: tk.wall, durationMs: Math.max(0, tk.end - tk.start), notes: tk.notes, open: tk.open,
    parts: [...tk.channels].map(ch => trackInfo(ch, tk.ctx.midiMode)).sort((a, b) => a.order - b.order).map(({ key, name }) => ({ key, name })),
  });
  const findTake = (id, { finished = false } = {}) => {
    if (id != null && id !== '') return takes.find(t => t.id === Number(id)) || null;
    for (let i = takes.length - 1; i >= 0; i--) if (!finished || !takes[i].open) return takes[i];
    return null;
  };

  // ---- incoming MIDI --------------------------------------------------------------------------
  let lastT = -Infinity;
  const offMidi = device.on('midi', (d, ts) => {
    const st = d?.[0];
    if (st === 0xf8 || st === 0xfe) return;            // clock / active sensing
    if (!(st >= 0x80 && st < 0xf0)) return;            // only channel messages are kept
    const n = DATA_LEN[st >> 4];
    if (d.length < n + 1) return;
    const nowT = now();
    let t = Number.isFinite(ts) && ts > 0 && Math.abs(ts - nowT) < 10000 ? ts : nowT;
    if (t < lastT) t = lastT;                          // keep the buffer time-ordered
    lastT = t;
    const b = Array.from(d).slice(0, n + 1);
    const e = { t, b };
    ring.push(e);
    if (!session && !closed) startSession(t);
    if (!closed) journalQ.push(e);
    if (isNoteOn(b)) { const wasOpen = open; noteOn(b, t); if (open !== wasOpen) push(); }
    else if (isNoteOff(b)) noteOff(b, t);
  });
  const offChange = device.on('change', id => { if (CTX_IDS.has(id)) logCtx(); });
  const offSynced = device.on('synced', () => logCtx());
  logCtx();

  // ---- saving -------------------------------------------------------------------------------
  let lastSaved = null;    // { path, name, notes, at }
  const titleFor = (wall, what) => `Orba 2 capture ${fileStamp(wall).replace(/ (\d\d)-(\d\d)-(\d\d)$/, ' $1:$2:$3')} (${what})`;

  function buildLast(seconds) {
    const s = Math.max(5, Math.min(RETAIN_MS / 1000, Math.round(Number(seconds) || 120)));
    const t1 = now(), c = collectRing(t1 - s * 1000, t1, { until: t1, oneShot: oneShotFor(ctxAt(t1).midiMode) });
    if (!c) return { empty: true, seconds: s };
    const wall = wallNow();
    const built = render(c, ctxAt(c.t0), titleFor(wall, `last ${spanLabel(s)}`));
    return { ...built, seconds: s, name: `Orba ${fileStamp(wall)} (last ${spanLabel(s)}).mid`, what: `the last ${spanWords(s)}` };
  }
  function buildTake(id) {
    const tk = findTake(id);
    if (!tk) return { missing: true };
    const t1 = tk.open ? now() : tk.end;
    const c = collectRing(tk.start, t1, { until: t1, oneShot: oneShotFor(tk.ctx.midiMode) });
    if (!c) return { empty: true, take: tk.id };
    const built = render(c, tk.ctx, titleFor(tk.wall, `take ${tk.id}`));
    return { ...built, take: tk.id, name: `Orba ${fileStamp(tk.wall)} (take ${tk.id}).mid`, what: `take ${tk.id}` };
  }
  const buildFor = ({ id, seconds } = {}) => (id != null && id !== '' ? buildTake(id) : buildLast(seconds ?? 120));
  function explainEmpty(b) {
    if (b.missing) status(takes.length ? 'That take is no longer in the buffer.' : 'No takes yet. Play something on the Orba first.', 'warn');
    else if (b.take != null) status(`Take ${b.take} has no notes left in the buffer.`, 'warn');
    else status(`Nothing was played in the last ${spanWords(b.seconds)}.`, 'warn');
  }
  async function writeAuto(b) {
    const path = await host.saveAuto({ subdir: 'Captures', name: b.name, data: toBase64(b.bytes), encoding: 'base64' });
    lastSaved = { path, name: b.name, notes: b.notes, at: wallNow() };
    status(`Saved ${b.notes} note${b.notes === 1 ? '' : 's'} (${b.what}) as ${b.name} in ${dirOf(path)}`);
    push();
    return { path, name: b.name, bytes: b.bytes, notes: b.notes };
  }
  async function saveLast(seconds) { const b = buildLast(seconds); if (b.empty) { explainEmpty(b); return null; } return writeAuto(b); }
  async function saveTake(id) { const b = buildTake(id); if (b.missing || b.empty) { explainEmpty(b); return null; } return writeAuto(b); }
  async function saveAs(args = {}) {
    const b = buildFor(args);
    if (b.missing || b.empty) { explainEmpty(b); return null; }
    const path = await host.saveFile({ defaultName: b.name, filters: [{ name: 'MIDI file', extensions: ['mid', 'midi'] }], data: toBase64(b.bytes), encoding: 'base64' });
    if (!path) { status('Save cancelled.'); return null; }
    lastSaved = { path, name: path.split(/[\\/]/).pop(), notes: b.notes, at: wallNow() };
    status(`Saved ${b.notes} note${b.notes === 1 ? '' : 's'} (${b.what}) to ${path}`);
    push();
    return { path, name: lastSaved.name, bytes: b.bytes, notes: b.notes };
  }

  // ---- replay through the Orba's own sounds ------------------------------------------------------
  let rp = null;
  let pumpTimer = null;
  // Esc stops a replay, but only while one runs (the newest Esc handler wins).
  let escOff = null;
  const holdEscape = on => {
    if (on && !escOff) escOff = ctx.ui?.pushEscape?.(() => { if (rp) stopReplay(); }) || null;
    else if (!on && escOff) { const off = escOff; escOff = null; off(); }
  };
  function sendSafe(part, bytes, at) { try { return device.sendToPart(part, bytes, at); } catch { return false; } }
  function silence(r) {
    for (const [part, notes] of r.held) for (const note of notes.keys()) sendSafe(part, [0x80, note, 0]);
    for (const part of r.parts) { sendSafe(part, [0xe0, 0x00, 0x40]); sendSafe(part, [0xd0, 0]); }
  }
  function finishReplay(r, { stopped = false, reason = '' } = {}) {
    if (pumpTimer) { clearInterval(pumpTimer); pumpTimer = null; }
    if (rp === r) rp = null;
    if (!rp) holdEscape(false);
    silence(r);
    if (stopped) {
      try { device.panic(); } catch { /* not connected */ }
      // Events already handed to Web MIDI (up to the lookahead) still play: silence again after them.
      later(() => { silence(r); try { device.panic(); } catch { /* ignore */ } }, LOOKAHEAD_MS + 50);
    }
    if (reason) status(reason, stopped ? 'warn' : 'info');
    push();
  }
  function pump() {
    const r = rp;
    if (!r) return;
    const t = now(), horizon = t + LOOKAHEAD_MS;
    while (r.i < r.items.length && r.t0 + r.items[r.i].dt <= horizon) {
      const it = r.items[r.i++];
      const ch = it.b[0] & 0x0f, hi = it.b[0] & 0xf0;
      const part = partOf(ch, r.mode) || r.fallbackPart;
      const bytes = [hi, ...it.b.slice(1)];                       // channel forced to 1 (wire 0)
      if (!sendSafe(part, bytes, Math.max(t, r.t0 + it.dt))) { finishReplay(r, { stopped: true, reason: 'The Orba is not connected, so the replay stopped.' }); return; }
      r.parts.add(part);
      if (!r.held.has(part)) r.held.set(part, new Map());
      const hm = r.held.get(part);
      if (isNoteOn(bytes)) hm.set(bytes[1], (hm.get(bytes[1]) || 0) + 1);
      else if (isNoteOff(bytes)) { const n = hm.get(bytes[1]) || 0; if (n > 1) hm.set(bytes[1], n - 1); else hm.delete(bytes[1]); }
    }
    if (r.i >= r.items.length && t >= r.t0 + r.dur + LOOKAHEAD_MS) finishReplay(r, { reason: `Replay of take ${r.id} finished.` });
  }
  function replay(id) {
    const tk = findTake(id, { finished: true });
    if (!tk) { status(takes.length ? 'That take is still being played or is no longer in the buffer.' : 'No takes yet. Play something on the Orba, then pause for a moment.', 'warn'); return false; }
    if (tk.open) { status('That take is still being recorded. Pause for a moment, then replay it.', 'warn'); return false; }
    if (device.status !== 'ready') { status('Connect your Orba 2 to replay a take.', 'warn'); return false; }
    const c = collectRing(tk.start, tk.end, { until: tk.end, oneShot: oneShotFor(tk.ctx.midiMode) });
    if (!c) { status(`Take ${tk.id} has no notes left in the buffer.`, 'warn'); return false; }
    // Switching from another replay: its delayed clean-up runs at +150 ms, so start after it.
    const startIn = rp ? LOOKAHEAD_MS + 120 : 60;
    if (rp) finishReplay(rp, { stopped: true });
    const items = [...c.chase.map(b => ({ dt: 0, b })), ...c.events.map(e => ({ dt: e.t - c.t0, b: e.b }))];
    rp = { id: tk.id, items, i: 0, t0: now() + startIn, dur: c.tEnd - c.t0, mode: tk.ctx.midiMode, fallbackPart: PART_KEYS[device.state?.activePart ?? 0] || 'lead', held: new Map(), parts: new Set() };
    holdEscape(true);
    if (timers) pumpTimer = setInterval(pump, PUMP_MS);
    pump();
    status(`Replaying take ${tk.id} on the Orba (${Math.max(1, Math.round(rp.dur / 1000))} s). Stop ends it.`);
    push();
    return true;
  }
  function stopReplay() {
    if (rp) { const id = rp.id; finishReplay(rp, { stopped: true, reason: `Replay of take ${id} stopped.` }); return true; }
    try { device.panic(); } catch { /* not connected */ }
    status('Nothing is replaying. Sent all notes off to be sure.');
    return false;
  }

  // ---- crash recovery -------------------------------------------------------------------------
  let recovery = [];       // [{ name, startedAt, notes }]
  let recoveryHidden = false;
  const markClosed = async (file, extra) => {
    try { await host.data.append(AREA, file, `${JSON.stringify({ closed: true, at: new Date(wallNow()).toISOString(), ...extra })}\n`); } catch { /* keep going */ }
    try { await host.data.write(AREA, closedName(file), '1'); } catch { /* keep going */ }
  };
  async function scanRecovery() {
    let files = [];
    try { files = (await host.data.list(AREA)) || []; } catch { return; }
    const have = new Set(files);
    const sessions = files.filter(f => /^session-[\w.-]+\.jsonl$/.test(f) && f !== session?.file).sort();
    const closedOnes = sessions.filter(f => have.has(closedName(f)));
    const unclosed = sessions.filter(f => !have.has(closedName(f)));
    // Housekeeping: journals of cleanly closed sessions are only safety copies. Keep the newest
    // KEEP_CLOSED, and anything younger than KEEP_CLOSED_DAYS; never touch unclosed ones.
    const cutoff = wallNow() - KEEP_CLOSED_DAYS * 86400000;
    for (const f of closedOnes.slice(0, -KEEP_CLOSED)) {
      const d = sessionDate(f);
      if (Number.isFinite(d) && d < cutoff) { try { await host.data.remove(AREA, f); await host.data.remove(AREA, closedName(f)); } catch { /* ignore */ } }
    }
    for (const f of unclosed.slice(-RECOVERY_SCAN).reverse()) {
      let text = null;
      try { text = await host.data.read(AREA, f); } catch { /* unreadable */ }
      if (text == null) continue;
      const j = parseJournal(text);
      const notes = j.events.reduce((n, e) => n + (isNoteOn(e.b) ? 1 : 0), 0);
      if (j.closed) { await host.data.write(AREA, closedName(f), '1').catch(() => {}); continue; }
      if (!notes) { await markClosed(f, { empty: true }); continue; }
      recovery.push({ name: f, startedAt: j.header?.startedAt || null, notes });
    }
    push();
  }
  async function recover(name) {
    const r = recovery.find(x => x.name === name) || (name ? null : recovery[0]);
    if (!r) { status('There is nothing to recover.'); return null; }
    const text = await host.data.read(AREA, r.name);
    const j = parseJournal(text);
    const c = j.events.length ? collect(j.events, [], { until: j.events.at(-1).t, oneShot: oneShotFor(j.ctx.midiMode) }) : null;
    if (!c) {
      await markClosed(r.name, { recovered: true, empty: true });
      recovery = recovery.filter(x => x !== r);
      status('That session had no notes to recover.', 'warn'); push(); return null;
    }
    const wall = Date.parse(j.header?.startedAt || '') || wallNow();
    const built = render(c, j.ctx, titleFor(wall, 'recovered'));
    const out = await writeAuto({ ...built, name: `Orba ${fileStamp(wall)} (recovered).mid`, what: 'recovered after the app closed' });
    await markClosed(r.name, { recovered: true, file: out.path });
    recovery = recovery.filter(x => x !== r);
    push();
    return out;
  }
  async function skipRecovery(name) {
    const r = recovery.find(x => x.name === name) || (name ? null : recovery[0]);
    if (!r) return false;
    await markClosed(r.name, { skipped: true });
    recovery = recovery.filter(x => x !== r);
    status('OK. That session will not be offered again.');
    push();
    return true;
  }

  // ---- store --------------------------------------------------------------------------------
  function push() {
    const t = now(), oldest = ring.oldest;
    const list = takes.slice().reverse().map(summary);
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    page = Math.max(0, Math.min(page, pages - 1));
    store.set({ capture: {
      on: true, events: ring.size, notes: ring.notes, spanMs: oldest == null ? 0 : Math.min(RETAIN_MS, Math.max(0, t - oldest)),
      retainMs: RETAIN_MS, gapSec: gapSec(), takes: list, page, pages, pageSize: PAGE_SIZE,
      replaying: rp ? rp.id : null, lastSaved, journalOk, sessionFile: session?.file || null,
      recovery: recoveryHidden ? [] : recovery.map(r => ({ ...r })), recoveryHidden,
    } });
  }

  // ---- housekeeping tick (1 s) ---------------------------------------------------------------
  function tick() {
    const t = now();
    if (open && held.size && t - lastNote > STUCK_MS) held.clear();
    if (open && held.size === 0 && t - lastNote > gapSec() * 1000) closeTake();
    ring.trim(t);
    const oldest = ring.oldest;
    takes = takes.filter(tk => tk.open || (oldest != null && tk.start >= oldest));
    while (ctxLog.length > 1 && oldest != null && ctxLog[1].t <= oldest) ctxLog.shift();
    flush();
    push();
  }
  let tickTimer = null;
  if (timers) tickTimer = setInterval(tick, FLUSH_MS);

  function close() {
    if (closed) return;
    closed = true;
    if (!session) return;
    // Sent synchronously from the pagehide handler: pending events + the closed marker in one
    // append, then a small ".closed" side file so the next start does not have to read the journal.
    // pagehide, not beforeunload: an unload can still be called off after beforeunload (the "a sound
    // is still being sent" question), and the journal must then keep running.
    const text = pendingText() + `${JSON.stringify({ closed: true, at: new Date(wallNow()).toISOString() })}\n`;
    try { host.data.append(AREA, session.file, text)?.catch?.(() => {}); } catch { /* window is closing */ }
    try { host.data.write(AREA, closedName(session.file), '1')?.catch?.(() => {}); } catch { /* window is closing */ }
  }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', close);

  // ---- actions --------------------------------------------------------------------------------
  const def = d => actions.define({ group: 'Note history', ...d });
  def({ id: 'capture.saveLast30', label: 'Save the last 30 seconds', run: () => saveLast(30) });
  def({ id: 'capture.saveLast2', label: 'Save the last 2 minutes', run: () => saveLast(120) });
  def({ id: 'capture.saveLast5', label: 'Save the last 5 minutes', keys: ['Shift+KeyN'], run: () => saveLast(300) });
  def({ id: 'capture.saveLast', label: 'Save the last N seconds', noKey: true, run: ({ seconds } = {}) => saveLast(seconds) });
  def({ id: 'capture.saveTake', label: 'Save a take (newest if none given)', run: ({ id } = {}) => saveTake(id) });
  def({ id: 'capture.saveAs', label: 'Save as… (choose the file name)', run: (args = {}) => saveAs(args) });
  def({ id: 'capture.replay', label: 'Replay a take on the Orba', enabled: s => s.device?.status === 'ready', run: ({ id } = {}) => replay(id) });
  def({ id: 'capture.replayStop', label: 'Stop the replay', burstMs: 0, run: () => stopReplay() });
  def({ id: 'capture.openFolder', label: 'Open the captures folder', run: async () => { await host.openFolder('Captures'); status('Opened Documents › Orba 2 Studio › Captures.'); } });
  def({ id: 'capture.revealLast', label: 'Show the last saved file in its folder', enabled: s => !!s.capture?.lastSaved,
    run: async () => { if (!lastSaved) { status('Nothing saved yet.'); return; } await host.reveal(lastSaved.path); status(`Showing ${lastSaved.name}.`); } });
  def({ id: 'capture.takesNewer', label: 'Show newer takes', burstMs: 150, enabled: s => (s.capture?.page ?? 0) > 0,
    run: () => { page = Math.max(0, page - 1); push(); status(`Takes page ${page + 1}.`); } });
  def({ id: 'capture.takesOlder', label: 'Show older takes', burstMs: 150, enabled: s => (s.capture?.page ?? 0) < (s.capture?.pages ?? 1) - 1,
    run: () => { page += 1; push(); status(`Takes page ${page + 1}.`); } });
  def({ id: 'capture.newTake', label: 'Start a new take now', run: () => {
    if (!open) { status('The next note you play starts a new take.'); return; }
    const id = open.id;
    closeTake(); held.clear(); push();
    status(`Take ${id} ended here. The next note you play starts a new take.`);
  } });
  // Needs { sec }: a key, the pipe or the CLI pass no arguments, so it refuses instead of
  // silently going back to 4 s.
  def({ id: 'capture.setGap', label: 'Set the pause that starts a new take', noKey: true, run: ({ sec } = {}) => {
    const n = Number(sec);
    if (sec == null || sec === '' || !Number.isFinite(n)) throw new Error('Say how many seconds (1-60).');
    const v = Math.max(1, Math.min(60, Math.round(n)));
    ctx.settings.save({ captureGapSec: v });
    status(`A new take now starts after ${v} seconds without notes.`);
    push();
  } });
  def({ id: 'capture.recover', label: 'Recover what you played before the app closed', run: ({ name } = {}) => recover(name) });
  def({ id: 'capture.recoverLater', label: 'Ask about recovery next time', run: () => { recoveryHidden = true; push(); status('OK. You will be asked again next time the app starts.'); } });
  def({ id: 'capture.recoverSkip', label: 'Do not recover that session', danger: 'confirm', external: false,
    confirmTitle: 'Skip recovering that session?', confirmBody: 'The notes from the session that closed unexpectedly will not be offered again. Its safety journal is cleared out later with the app’s housekeeping.', confirmLabel: 'Do not recover',
    run: ({ name } = {}) => skipRecovery(name) });

  // --- history ---
  // For the Note history additions (engines/history.js): a take's own times, the notes of any span of the buffer
  // as a file (with its own start, so a cut take or one loop pass keeps its rests and beat grid), the save that
  // writes it like every other capture file, and the replay of a span of a take (the same scheduler, Stop, Esc and
  // panic as replay()). Nothing here changes what the functions above do.
  const takeRaw = id => {
    const tk = findTake(id);
    return tk ? { id: tk.id, start: tk.start, end: tk.open ? now() : tk.end, open: tk.open, wall: tk.wall, notes: tk.notes, ctx: { ...tk.ctx } } : null;
  };
  /** The buffer's events from..to (ms); notes still held are released at `until` (default `to`). */
  const rangeOf = (from, to, midiMode, until = to) => collectRing(from, to, { until, oneShot: oneShotFor(midiMode) });
  /** A MIDI file of from..to whose time 0 is t0 (at most the first note), lasting at least to endAt. */
  function buildRange({ from, to, until = to, t0 = from, endAt = null, ctx: c, title, name, what }) {
    const col = rangeOf(from, to, c?.midiMode, until);
    if (!col) return { empty: true };
    const built = render({ ...col, t0: Math.min(t0, col.t0) }, c, title, { endAt });
    return { ...built, name, what };
  }
  function replayRange(id, from, to, { until = to } = {}) {
    const tk = findTake(id, { finished: true });
    if (!tk) { status(takes.length ? 'That take is still being played or is no longer in the buffer.' : 'No takes yet. Play something on the Orba, then pause for a moment.', 'warn'); return false; }
    if (tk.open) { status('That take is still being recorded. Pause for a moment, then replay it.', 'warn'); return false; }
    if (device.status !== 'ready') { status('Connect your Orba 2 to replay a take.', 'warn'); return false; }
    const c = rangeOf(from, to, tk.ctx.midiMode, until);
    if (!c) { status(`No notes of take ${tk.id} are left between the cuts.`, 'warn'); return false; }
    const startIn = rp ? LOOKAHEAD_MS + 120 : 60;
    if (rp) finishReplay(rp, { stopped: true });
    const base = Math.min(from, c.t0);
    const items = [...c.chase.map(b => ({ dt: 0, b })), ...c.events.map(e => ({ dt: e.t - base, b: e.b }))];
    rp = { id: tk.id, items, i: 0, t0: now() + startIn, dur: c.tEnd - base, mode: tk.ctx.midiMode, fallbackPart: PART_KEYS[device.state?.activePart ?? 0] || 'lead', held: new Map(), parts: new Set() };
    holdEscape(true);
    if (timers) pumpTimer = setInterval(pump, PUMP_MS);
    pump();
    status(`Replaying take ${tk.id} as cut on the Orba (${Math.max(1, Math.round(rp.dur / 1000))} s). Stop ends it.`);
    push();
    return true;
  }
  const historyApi = { now: () => now(), wallOf, ctxAt, takeRaw, rangeOf, buildRange, writeAuto, replayRange, replayingId: () => (rp ? rp.id : null) };
  // --- end history ---

  const scanned = scanRecovery().catch(e => console.error('capture recovery scan', e));
  push();

  return {
    ready: scanned,
    history: historyApi,   // --- history ---
    saveLast, saveTake, saveAs, buildLast, buildTake, replay, stopReplay, recover, skipRecovery,
    takes: () => takes.map(summary),
    stats: () => ({ events: ring.size, notes: ring.notes, oldest: ring.oldest, newest: ring.newest, session: session?.file || null, journalOk }),
    isReplaying: () => !!rp,
    close,
    dispose() {
      clearInterval(tickTimer); clearInterval(pumpTimer); offMidi?.(); offChange?.(); offSynced?.();
      holdEscape(false);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', close);
    },
    _tick: tick, _pump: pump, _flush: flush,
  };
}

export default {
  id: 'capture',
  async install(ctx) {
    const api = createCapture(ctx);
    await Promise.race([api.ready, new Promise(r => setTimeout(r, SCAN_WAIT_MS))]);
    return api;
  },
};
