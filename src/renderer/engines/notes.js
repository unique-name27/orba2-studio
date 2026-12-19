// Note tracker: listens to the Orba's performance MIDI (ctx.device.on('midi')) and keeps
// held notes per channel, last velocity, per-part activity times and the latest gesture values.
// Read-only: it never sends anything except through ctx.device.panic() in allOff().
import { PART_KEYS, NOTE_NAMES } from '../../core/registers.js';

// Per-part MIDI mode channels (0-based): Lead 1, Chord 16, Bass 9, Drum 10.
export const CH_TO_PART = { 0: 'lead', 15: 'chord', 8: 'bass', 9: 'drum' };

// Gesture sources (RESEARCH.md "Performance MIDI"). Which gestures a sound sends is set by the preset.
export const GESTURES = [
  { id: 'tilt', label: 'Tilt', src: 'CC1', min: 0, max: 127 },
  { id: 'radiate', label: 'Radiate', src: 'CC74', min: 0, max: 127 },
  { id: 'press', label: 'Press', src: 'Pressure', min: 0, max: 127 },
  { id: 'vibrato', label: 'Vibrato', src: 'Pitch bend', min: -8192, max: 8191, centered: true },
  { id: 'spin', label: 'Spin', src: 'CC112', min: 0, max: 127 },
  { id: 'move', label: 'Move', src: 'CC113', min: 0, max: 127 },
  { id: 'shake', label: 'Shake', src: 'CC2', min: 0, max: 127 },
];
const CC_GESTURE = { 1: 'tilt', 74: 'radiate', 112: 'spin', 113: 'move', 2: 'shake' };

// Default pad tables (C major, as captured from the official app) and the drum kit layout.
export const DEFAULT_TABLES = {
  lead: [60, 62, 64, 67, 69, 72, 74, 76],
  chord: [48, 50, 52, 53, 55, 57, 59, 60],
  bass: [48, 50, 52, 53, 55, 57, 59, 60],
  // --- pads ---
  // The drum pads 1-8 as every factory kit plays them (the kits' TuningEntry, on the PC and on the Orba).
  drum: [36, 38, 42, 49, 43, 45, 51, 70],
  // --- end pads ---
};
// --- pads ---
// Extra drum notes as 0-based pad index. None now: the table above is the kits' own (the old table's
// 46, 50 and the manual's 49/43/51 guesses lit the wrong pads). Kept, empty, for code that reads it.
export const DRUM_ALT = {};
// --- end pads ---
export const BUMP_NOTE = 39;
export const SHAKE_NOTE = 69;     // drum part, sent while pad 8 is held
const DRUM_HOLD_MS = 400;         // drum hits count as "held" until note-off or this long
const FLUSH_MS = 1000 / 60;       // listener notifications: at most ~60 per second
const MAX_PENDING = 256;

/** "C4" for 60. */
export const noteName = n => `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;

/** 0-based pad indexes that play `note` for `part`, given 8-note tables. Exact match first,
 *  then the nearest pad with the same pitch class (melodic parts only). */
export function padsFor(part, note, tables = DEFAULT_TABLES) {
  if (part === 'drum') {
    const out = [];
    DEFAULT_TABLES.drum.forEach((n, i) => { if (n === note) out.push(i); });
    for (const i of DRUM_ALT[note] || []) if (!out.includes(i)) out.push(i);
    return out;
  }
  const t = tables?.[part] || DEFAULT_TABLES[part];
  if (!t) return [];
  const exact = t.indexOf(note);
  if (exact >= 0) return [exact];
  let best = -1, dist = 1e9;
  t.forEach((n, i) => { if (((n - note) % 12 + 12) % 12 === 0 && Math.abs(n - note) < dist) { best = i; dist = Math.abs(n - note); } });
  return best >= 0 ? [best] : [];
}
/**
 * The live drawing's pads for a note: padsFor, and for a Lead, Chord or Bass note that no pad of the table plays
 * (in any octave) the pad whose note is nearest in pitch, ties to the lower pad. offKey says the nearest pad was
 * used. Feedback 2026-12-19 (firmware 1.3.1): the Orba's own scale setting played notes outside the key this app
 * set, and padsFor alone dropped them, so the drawing showed only the app's scale. Drums are never guessed.
 */
export function livePadsFor(part, note, tables = DEFAULT_TABLES) {
  const pads = padsFor(part, note, tables);
  if (pads.length || part === 'drum') return { pads, offKey: false };
  const t = tables?.[part] || DEFAULT_TABLES[part];
  if (!t?.length || !Number.isFinite(note)) return { pads: [], offKey: false };
  let best = 0, dist = Infinity;
  t.forEach((n, i) => { const d = Math.abs(n - note); if (d < dist) { best = i; dist = d; } });
  return { pads: [best], offKey: true };
}
const exactPad = (part, note, tables) => part === 'drum'
  ? DEFAULT_TABLES.drum.includes(note) || note in DRUM_ALT
  : (tables?.[part] || DEFAULT_TABLES[part] || []).includes(note);

// Chord names in plain words. Interval sets are relative to the root.
const CHORDS = [
  ['0,4,7', 'major'], ['0,3,7', 'minor'], ['0,3,6', 'diminished'], ['0,4,8', 'augmented'],
  ['0,2,7', 'sus2'], ['0,5,7', 'sus4'], ['0,4,7,10', '7'], ['0,4,7,11', 'major 7'],
  ['0,3,7,10', 'minor 7'], ['0,3,6,10', 'half-diminished'], ['0,3,6,9', 'diminished 7'],
  ['0,4,7,9', '6'], ['0,3,7,9', 'minor 6'], ['0,2,4,7', 'add9'], ['0,2,3,7', 'minor add9'],
  ['0,3,7,11', 'minor-major 7'], ['0,4,8,10', 'augmented 7'], ['0,5,7,10', '7 sus4'],
];
const CHORD_MAP = new Map(CHORDS);
const TRIADS = CHORDS.slice(0, 6);
const chordLabel = (root, q) => (/^\d/.test(q) ? `${NOTE_NAMES[root]}${q}` : `${NOTE_NAMES[root]} ${q}`);

/** A simple chord name for 3+ notes ("C major", "A minor 7", "C major / E"), or null. */
export function chordName(notes) {
  const sorted = [...new Set(notes)].sort((a, b) => a - b);
  const pcs = [...new Set(sorted.map(n => n % 12))];
  if (pcs.length < 3) return null;
  const bass = sorted[0] % 12;
  const roots = [bass, ...pcs.filter(p => p !== bass)];
  const rel = r => pcs.map(p => (p - r + 12) % 12).sort((a, b) => a - b);
  const slash = r => (r === bass ? '' : ` / ${NOTE_NAMES[bass]}`);
  for (const r of roots) {
    const q = CHORD_MAP.get(rel(r).join(','));
    if (q) return chordLabel(r, q) + slash(r);
  }
  for (const r of roots) {
    const set = new Set(rel(r));
    for (const [ivs, q] of TRIADS) if (ivs.split(',').every(i => set.has(Number(i)))) return `${chordLabel(r, q)}${slash(r)}, plus other notes`;
  }
  return pcs.map(p => NOTE_NAMES[p]).join(' ');
}

export default {
  id: 'notes',
  async install(ctx) {
    const { device } = ctx;
    const held = new Map();                 // "ch:note" -> { ch, part, note, vel, at }
    const activity = { lead: 0, chord: 0, bass: 0, drum: 0 };
    const partVel = { lead: 0, chord: 0, bass: 0, drum: 0 };
    const gVal = Object.fromEntries(GESTURES.map(g => [g.id, null]));
    const gAt = Object.fromEntries(GESTURES.map(g => [g.id, 0]));
    const gPart = Object.fromEntries(GESTURES.map(g => [g.id, null]));
    let last = null, bumpAt = 0, shakeAt = 0;
    const listeners = new Set();
    let pending = [], pendingBump = false, flushTimer = null, pruneTimer = null;

    const tables = () => ({ ...DEFAULT_TABLES, ...(device.padTables || {}) });
    const activePart = () => PART_KEYS[device.state?.activePart ?? 0] || 'lead';
    // Per-part mode (0, or not read yet): channel decides the part. Single / MPE: the active part.
    const partFor = ch => {
      const mode = device.state?.midiMode;
      if (mode == null || mode === 0) return CH_TO_PART[ch] || activePart();
      return activePart();
    };

    const flush = () => {
      flushTimer = null;
      const ev = { hits: pending, bump: pendingBump, at: performance.now() };
      pending = []; pendingBump = false;
      for (const fn of [...listeners]) { try { fn(ev); } catch (e) { console.error('notes listener', e); } }
    };
    const schedule = () => { if (!flushTimer && listeners.size) flushTimer = setTimeout(flush, FLUSH_MS); };

    const pruneDrums = () => {
      pruneTimer = null;
      const now = performance.now();
      let changed = false, next = Infinity;
      for (const [k, n] of held) {
        if (n.part !== 'drum') continue;
        const age = now - n.at;
        if (age >= DRUM_HOLD_MS) { held.delete(k); changed = true; } else next = Math.min(next, DRUM_HOLD_MS - age);
      }
      if (next < Infinity) pruneTimer = setTimeout(pruneDrums, next + 5);
      if (changed) schedule();
    };

    const noteOn = (ch, note, vel, now) => {
      const part = partFor(ch);
      const t = tables();
      if (note === BUMP_NOTE && !exactPad(part, note, t)) {
        bumpAt = now; pendingBump = true; schedule(); return;
      }
      if (part === 'drum' && note === SHAKE_NOTE && !exactPad('drum', note, t)) {
        shakeAt = now; schedule(); return;
      }
      const n = { ch, part, note, vel, at: now };
      held.set(`${ch}:${note}`, n);
      activity[part] = now; partVel[part] = vel;
      last = { ...n };
      if (listeners.size && pending.length < MAX_PENDING) pending.push({ ...n });
      if (part === 'drum' && !pruneTimer) pruneTimer = setTimeout(pruneDrums, DRUM_HOLD_MS + 5);
      schedule();
    };
    const noteOff = (ch, note) => { if (held.delete(`${ch}:${note}`)) schedule(); };
    const clearChannel = ch => { let c = false; for (const [k, n] of held) if (n.ch === ch) { held.delete(k); c = true; } if (c) schedule(); };
    const gesture = (id, v, ch, now) => { gVal[id] = v; gAt[id] = now; gPart[id] = partFor(ch); schedule(); };

    device.on('midi', d => {
      if (!d || !d.length) return;
      const s = d[0];
      if (s >= 0xf0) return;                 // SysEx / system messages are not performance data
      const type = s & 0xf0, ch = s & 0x0f, now = performance.now();
      switch (type) {
        case 0x90: if (d[2] > 0) noteOn(ch, d[1], d[2], now); else noteOff(ch, d[1]); break;
        case 0x80: noteOff(ch, d[1]); break;
        case 0xb0:
          if (d[1] === 123 || d[1] === 120) clearChannel(ch);
          else if (CC_GESTURE[d[1]]) gesture(CC_GESTURE[d[1]], d[2], ch, now);
          break;
        case 0xd0: gesture('press', d[1], ch, now); break;
        case 0xe0: gesture('vibrato', ((d[2] << 7) | d[1]) - 8192, ch, now); break;
        default: break;
      }
    });
    // Lost connection: nothing is held any more.
    device.on('status', s => { if (s !== 'ready' && held.size) { held.clear(); schedule(); } });

    const clearHeld = () => { held.clear(); pending = []; schedule(); };

    return {
      /** Held notes, lowest first: [{ ch (0-15), part, note, vel, at }]. */
      held: () => [...held.values()].map(n => ({ ...n })).sort((a, b) => a.note - b.note || a.ch - b.ch),
      count: () => held.size,
      /** Latest gesture values (null = not seen yet), plus when and from which part. */
      gestures: () => ({ ...gVal, at: { ...gAt }, part: { ...gPart } }),
      /** Last note-on: { ch, part, note, vel, at } or null. */
      last: () => (last ? { ...last } : null),
      lastVelocity: (part = null) => (part ? partVel[part] : last?.vel ?? 0),
      /** performance.now() of each part's last note-on (0 = none yet). */
      activity: () => ({ ...activity }),
      bumpAt: () => bumpAt,
      shakeAt: () => shakeAt,
      /** Pad note tables in use: the ones this app last wrote, else the C defaults. */
      tables,
      padsFor: (part, note) => padsFor(part, note, tables()),
      partFor,
      /** fn({ hits: [note-ons since the last call], bump, at }) at most ~60 times a second. Returns unsubscribe. */
      on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      /** Panic on the Orba's part ports, and forget every held note. */
      allOff() { try { device.panic(); } catch (e) { console.error('panic', e); } clearHeld(); },
      clearHeld,
    };
  },
};
