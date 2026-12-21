// Practice: the pure parts (no DOM, no clock of its own, nothing sent), so node tests run all of it.
//   - pad notes and pad names (chord names on the Chord pads, note names on Lead and Bass)
//   - the speed trainer (tempo steps every N loops or N minutes, and the tempo to put back)
//   - the ear game (a note or a chord to find, and its score)
//   - the arpeggiator and the simple beats (a step clock that sends timed notes)
// The engine (engines/practice.js) owns the timers, the Web Audio tones and device.sendToPart.
import { NOTE_NAMES } from '../core/registers.js';
import { padTable, resolvePartNotes } from '../core/scales.js';

/** The Drum pads' notes, pads 1-8: the tuning of every factory kit (research: 32 of 32 kits on the Orba, 48 of 48 on the PC). */
export const KIT_NOTES = Object.freeze([36, 38, 42, 49, 43, 45, 51, 70]);
/** Another kit's 8 pad notes (a kit made on My drum kit sends 48-60), when they are 8 notes 0-127; else null. */
const goodDrumNotes = n => (Array.isArray(n) && n.length === 8 && n.every(x => Number.isInteger(x) && x >= 0 && x <= 127) ? n : null);
export const MELODIC = Object.freeze(['lead', 'chord', 'bass']);
const clampNote = n => Math.max(0, Math.min(127, Math.round(n)));
export const pcName = n => NOTE_NAMES[((n % 12) + 12) % 12];

// ---- chord shapes ------------------------------------------------------------------------------
// A factory Chord sound says which notes each of its 8 pads adds to the pad's own note: ChordModifierParams
// majorChordList / minorChordList, 8 lists of semitones. 58 of the 70 factory Chord sounds share the major list
// below and 62 of 70 share the minor list (C:/Users/Public/Documents/Artiphon/Common/Presets/Chord, 2026-12-08).
// They are fixed shapes per pad, not triads built from the scale: in C Major pad 7 (B) plays G, not B dim.
const shapes = s => Object.freeze(s.split(';').map(x => x.trim()).filter(Boolean).map(x => Object.freeze(x.split(',').map(Number))));
export const STANDARD_SHAPES = Object.freeze({
  major: shapes('0, 7, 12, 16; 0, 7, 12, 15; 0, 7, 12, 15; 0, 4, 7, 16; 0, 4, 7, 12; 0, 3, 7, 12; 0, 3, 12, -4; 0, 4, 7, 12;'),
  minor: shapes('0, 3, 7, 0; 0, 3, 8, 0; 0, 4, 7, 0; 0, 3, 7, 0; 0, 3, 7, 0; 0, 4, 7, 0; 0, 4, 7, 0; 0, 3, 7, 0;'),
});

/** The two chord lists of a preset's XML, or null when it has no usable ChordModifierParams (8 lists of 1-6 numbers each). */
export function parseChordShapes(xml) {
  const tag = /<ChordModifierParams\b[^>]*>/s.exec(String(xml ?? ''))?.[0];
  if (!tag) return null;
  const list = name => {
    const v = new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
    if (v == null) return null;
    const out = v.split(';').map(x => x.trim()).filter(Boolean).map(x => x.split(',').map(y => Number(y.trim())));
    const ok = out.length === 8 && out.every(a => a.length >= 1 && a.length <= 6 && a.every(n => Number.isInteger(n) && n >= -36 && n <= 36));
    return ok ? out : null;
  };
  const major = list('majorChordList'), minor = list('minorChordList');
  return major && minor ? { major, minor } : null;
}

/**
 * Which chord list a scale uses, where that is known: Major uses the major list and Natural Minor the minor list
 * (each list keeps every chord inside its scale). For the other 9 scales the Orba's choice is not known.
 */
export const shapeKindFor = scale => (scale === 0 ? 'major' : scale === 1 ? 'minor' : null);

/** The notes a chord pad plays: its pad note plus each shape step, without repeats, lowest first. */
export function chordNotes(padNote, shape) {
  return [...new Set((shape || [0]).map(i => clampNote(padNote + i)))].sort((a, b) => a - b);
}

// Chord symbols: interval sets above the root (sorted, as a string) -> suffix.
const QUALITIES = new Map([
  ['0,4,7', ''], ['0,3,7', 'm'], ['0,3,6', 'dim'], ['0,4,8', 'aug'], ['0,2,7', 'sus2'], ['0,5,7', 'sus4'],
  ['0,4,7,10', '7'], ['0,4,7,11', 'maj7'], ['0,3,7,10', 'm7'], ['0,3,6,10', 'm7b5'], ['0,3,6,9', 'dim7'],
  ['0,4,7,9', '6'], ['0,3,7,9', 'm6'], ['0,2,4,7', 'add9'], ['0,2,3,7', 'madd9'], ['0,3,7,11', 'mmaj7'],
  ['0,4,8,10', 'aug7'], ['0,5,7,10', '7sus4'], ['0,4,10', '7'], ['0,4,11', 'maj7'], ['0,3,10', 'm7'],
  ['0,2,4,7,11', 'maj9'], ['0,2,4,7,10', '9'], ['0,2,3,7,10', 'm9'], ['0,7', '5'],
]);
/**
 * A short chord symbol for a set of notes: "C", "Dm", "G/B", "Bdim", "Cmaj7". The lowest note is tried as the
 * root first; another root gets a slash with the lowest note. Null when no symbol fits (fewer than 2 notes, or
 * an unusual set).
 */
export function chordSymbol(notes) {
  const sorted = [...new Set((notes || []).filter(Number.isFinite))].sort((a, b) => a - b);
  const pcs = [...new Set(sorted.map(n => ((n % 12) + 12) % 12))];
  if (pcs.length < 2) return null;
  const bass = ((sorted[0] % 12) + 12) % 12;
  for (const r of [bass, ...pcs.filter(p => p !== bass)]) {
    const q = QUALITIES.get(pcs.map(p => (p - r + 12) % 12).sort((a, b) => a - b).join(','));
    if (q != null) return `${NOTE_NAMES[r]}${q}${r === bass ? '' : `/${NOTE_NAMES[bass]}`}`;
  }
  return null;
}
/** The pitch classes of some notes, as a sorted string ("0,4,7"): two chords match when these are the same. */
export const pcsKey = notes => [...new Set((notes || []).map(n => ((n % 12) + 12) % 12))].sort((a, b) => a - b).join(',');

// ---- pad notes and names ---------------------------------------------------------------------------
/**
 * The 8 notes a part's pads play. Drum: the kit tuning. Lead, Chord, Bass: the tables this app wrote to the Orba
 * this session (tables), else the ones it would write for the key and scale the Orba reports.
 */
export function padNotes(part, { root = 0, scale = 0, leadAll = false, notes = null, tables = null, drumNotes = null } = {}) {
  if (part === 'drum') return [...(goodDrumNotes(drumNotes) || KIT_NOTES)];
  const t = tables?.[part];
  if (Array.isArray(t) && t.length === 8 && t.every(Number.isInteger)) return [...t];
  // notes: each part's choice (scales.js resolvePartNotes); without it, the older Lead choice (leadAll).
  return notes ? padTable(part, root, scale, { kind: resolvePartNotes(notes)[part] }) : padTable(part, root, scale, { leadAll });
}

/**
 * The Chord pads in a key and scale: [{ pad (0-7), note, notes, symbol, key (pitch classes) }], or null when the
 * chords of this scale are not known (shapeKindFor). shapes: a sound's own lists (parseChordShapes), else the
 * lists most factory Chord sounds share.
 */
export function chordPads({ root = 0, scale = 0, notes = null, tables = null, shapes: own = null } = {}) {
  const kind = shapeKindFor(scale);
  if (!kind) return null;
  const list = (own && own[kind]) || STANDARD_SHAPES[kind];
  return padNotes('chord', { root, scale, notes, tables }).map((note, pad) => {
    const notes = chordNotes(note, list[pad]);
    return { pad, note, notes, symbol: chordSymbol(notes) || notes.map(pcName).join(' '), key: pcsKey(notes) };
  });
}

/**
 * What the Play screen shows for each melodic part: { lead, chord, bass }, each 8 short labels, plus
 * chordKnown (false: the Chord row shows each pad's own note, because the chords of this scale are not known).
 */
export function padNames({ root = 0, scale = 0, leadAll = false, notes = null, tables = null, shapes: own = null } = {}) {
  const names = part => padNotes(part, { root, scale, leadAll, notes, tables }).map(pcName);
  const chords = chordPads({ root, scale, notes, tables, shapes: own });
  return { lead: names('lead'), bass: names('bass'), chord: chords ? chords.map(c => c.symbol) : names('chord'), chordKnown: !!chords };
}

// ---- speed trainer --------------------------------------------------------------------------------
export const SPEED_LIMITS = Object.freeze({ bpm: [50, 200], step: [1, 10], loops: [1, 16], minutes: [1, 10] });
export const SPEED_DEFAULTS = Object.freeze({ start: 80, target: 120, step: 2, unit: 'loops', every: 2 });
const clampInt = (v, [lo, hi], dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
/** A speed setup with every value in range (unknown values take the defaults). */
export function speedConfig(raw = {}) {
  const r = { ...SPEED_DEFAULTS, ...(raw || {}) };
  const unit = r.unit === 'minutes' ? 'minutes' : 'loops';
  return {
    start: clampInt(r.start, SPEED_LIMITS.bpm, SPEED_DEFAULTS.start),
    target: clampInt(r.target, SPEED_LIMITS.bpm, SPEED_DEFAULTS.target),
    step: clampInt(r.step, SPEED_LIMITS.step, SPEED_DEFAULTS.step),
    unit,
    every: clampInt(r.every, SPEED_LIMITS[unit], SPEED_DEFAULTS.every),
  };
}
/** Why a setup cannot start, or null. */
export const speedProblem = cfg => (cfg.target <= cfg.start ? 'Set “Go up to” higher than “Start at”.' : null);
/** The next tempo: one step up, never past the target. */
export const nextTempo = (bpm, cfg) => Math.min(cfg.target, bpm + cfg.step);
/** Every tempo the trainer will use, start to target. */
export function speedSteps(cfg) {
  const out = [cfg.start];
  while (out.at(-1) < cfg.target && out.length < 400) out.push(nextTempo(out.at(-1), cfg));
  return out;
}

/**
 * The speed trainer's clock. Nothing is sent from here: setTempo(bpm) is the engine's write (a promise).
 * start(cfg, { beforeBpm, loopBars }) writes the start tempo; tick() (the engine calls it every 250 ms) counts
 * beats at the tempo now set (loops) or time (minutes) and steps up when one step's worth has passed. stop()
 * returns the tempo to put back: the one the Orba had before Start.
 */
export function createSpeedTrainer({ now, setTempo }) {
  let run = null;
  const unitBeats = r => r.cfg.every * r.loopBars * 4;
  const api = {
    get running() { return !!run; },
    info() {
      if (!run) return null;
      const r = run;
      const left = r.bpm >= r.cfg.target ? 0
        : r.cfg.unit === 'minutes' ? Math.max(0, r.cfg.every * 60000 - (now() - r.stepAt))
          : Math.max(0, (unitBeats(r) - r.beats) * 60000 / r.bpm);
      return { bpm: r.bpm, cfg: { ...r.cfg }, before: r.before, loopBars: r.loopBars, steps: r.steps, atTarget: r.bpm >= r.cfg.target, nextInMs: left,
        loopsLeft: r.cfg.unit === 'loops' ? Math.max(0, Math.ceil((unitBeats(r) - r.beats) / (r.loopBars * 4))) : null };
    },
    async start(cfgIn, { beforeBpm, loopBars = 4 } = {}) {
      const cfg = speedConfig(cfgIn);
      const p = speedProblem(cfg);
      if (p) throw new Error(p);
      const bars = Number.isInteger(loopBars) && loopBars > 0 ? loopBars : 4;
      run = { cfg, before: beforeBpm ?? null, loopBars: bars, bpm: cfg.start, beats: 0, at: now(), stepAt: now(), steps: 0, busy: false };
      await setTempo(cfg.start);
      return api.info();
    },
    /** Returns the new tempo when it stepped up, else null. */
    async tick() {
      const r = run;
      if (!r || r.busy) return null;
      const t = now();
      r.beats += (t - r.at) * r.bpm / 60000;
      r.at = t;
      if (r.bpm >= r.cfg.target) return null;
      const due = r.cfg.unit === 'minutes' ? t - r.stepAt >= r.cfg.every * 60000 : r.beats >= unitBeats(r);
      if (!due) return null;
      const next = nextTempo(r.bpm, r.cfg);
      r.busy = true;
      try { await setTempo(next); } finally { r.busy = false; }
      if (run !== r) return null;
      r.bpm = next; r.steps++; r.beats = 0; r.stepAt = now(); r.at = now();
      return next;
    },
    /** Ends the run; returns the tempo to put back (null when none is known). */
    stop() { const r = run; run = null; return r ? r.before : null; },
  };
  return api;
}

// ---- ear game -------------------------------------------------------------------------------------
/**
 * The ear game's rounds and score. A note round: one of a part's 8 pad notes; any octave of it counts.
 * A chord round: one of the Chord pads (chordPads); the same notes in any order or octave count.
 * rng() in [0, 1). The same answer twice in a row is avoided when there is a choice.
 */
export function createEarGame({ rng = Math.random } = {}) {
  let round = null, right = 0, tries = 0, last = null;
  const pick = (n, avoid) => {
    let i = Math.floor(rng() * n) % n;
    if (n > 1 && i === avoid) i = (i + 1 + Math.floor(rng() * (n - 1))) % n;
    return i;
  };
  return {
    get round() { return round ? { ...round } : null; },
    score: () => ({ right, tries }),
    reset() { right = 0; tries = 0; round = null; last = null; },
    /** A note round from 8 pad notes: { kind: 'note', part, pad, note, answered: false }. */
    newNote(part, notes) {
      const uniq = [...new Set(notes.map(n => ((n % 12) + 12) % 12))];
      const pc = uniq[pick(uniq.length, last?.kind === 'note' ? uniq.indexOf(last.pc) : -1)];
      const pad = notes.findIndex(n => ((n % 12) + 12) % 12 === pc);
      round = { kind: 'note', part, pad, note: notes[pad], pc, answered: false };
      last = round;
      return { ...round };
    },
    /** A chord round from chordPads(): { kind: 'chord', pad, notes, symbol, key }. Pads with the same chord count once. */
    newChord(pads) {
      const byKey = [...new Map(pads.map(p => [p.key, p])).values()];
      const p = byKey[pick(byKey.length, last?.kind === 'chord' ? byKey.findIndex(x => x.key === last.key) : -1)];
      round = { kind: 'chord', part: 'chord', pad: p.pad, notes: [...p.notes], symbol: p.symbol, key: p.key, answered: false };
      last = round;
      return { ...round };
    },
    /**
     * Check what was played: one note (a note round) or the notes of one chord pad (a chord round). Only the
     * first answer of a round counts. -> { right: bool, played, round } or null (no round, or answered already).
     */
    answer(played) {
      if (!round || round.answered || !played?.length) return null;
      const ok = round.kind === 'note'
        ? ((played[0] % 12) + 12) % 12 === round.pc
        : pcsKey(played) === round.key;
      round.answered = true;
      tries++; if (ok) right++;
      return { right: ok, played: [...played], round: { ...round } };
    },
  };
}

// ---- arpeggiator and beats ------------------------------------------------------------------------
export const ARP_ORDERS = Object.freeze([{ id: 'up', label: 'Up' }, { id: 'down', label: 'Down' }, { id: 'updown', label: 'Up and down' }]);
export const ARP_DIVISIONS = Object.freeze([{ id: 8, label: '1/8 notes' }, { id: 16, label: '1/16 notes' }]);
/** The notes in arpeggio order. Up and down does not repeat the top and bottom note. */
export function arpOrder(notes, order = 'up') {
  const up = [...new Set(notes)].sort((a, b) => a - b);
  if (order === 'down') return up.reverse();
  if (order === 'updown') return up.length > 2 ? [...up, ...up.slice(1, -1).reverse()] : up;
  return up;
}
/** How long one step lasts: a 1/8 note is half a beat, a 1/16 note a quarter. */
export const stepMs = (bpm, division = 8) => 60000 / Math.max(1, bpm) / (division === 16 ? 4 : 2);

// Four ready 8-step beats (1/8 notes) on the Drum pads: pad numbers per step (1 = note 36 ... 8 = note 70).
export const BEATS = Object.freeze([
  { id: 'rock', label: 'Rock', steps: [[1, 3], [3], [2, 3], [3], [1, 3], [1, 3], [2, 3], [3]] },
  { id: 'four', label: 'Four on the floor', steps: [[1], [3], [1, 2], [3], [1], [3], [1, 2], [3]] },
  { id: 'hiphop', label: 'Hip hop', steps: [[1, 3], [], [2, 3], [1], [3], [1], [2, 3], []] },
  { id: 'half', label: 'Half time', steps: [[1, 7], [7], [7], [7], [2, 7], [7], [7], [1, 7]] },
].map(b => Object.freeze({ ...b, steps: Object.freeze(b.steps.map(s => Object.freeze(s))) })));
/** The drum notes of one step of a beat: pad p plays notes[p - 1] (the Drum sound's own pad notes; the stock kits' by default). */
export const beatNotes = (beat, i, notes = KIT_NOTES) => { const n = goodDrumNotes(notes) || KIT_NOTES; return (beat.steps[((i % 8) + 8) % 8] || []).map(p => n[p - 1]); };

/**
 * A step clock that sends timed notes ahead of time (Web MIDI timestamps), like the take replay. Used by the
 * arpeggiator and the beats.
 *   now()                      performance.now()-based ms
 *   send(part, bytes, at)      device.sendToPart; false = nothing went out (the clock stops)
 *   bpm()                      the Orba's tempo, read at every step
 *   next(i) -> [{ note, vel }] the notes of step i ([] = a rest), or null = nothing to play (the clock waits)
 *   division, gate(stepMs) -> note length, lookahead (ms)
 * pump() schedules every step due within the lookahead. kick(delay) starts from now + delay when waiting, and
 * clears an earlier refused send (failed), so the clock can play again once the Orba takes notes; reset() clears it too.
 * stop() sends note-off for every note it started that may still sound, now and again after the lookahead.
 */
export function createStepClock({ now, send, bpm, next, part, division = () => 8, gate = ms => Math.max(30, ms * 0.8), lookahead = 60, later = null }) {
  let nextAt = null, i = 0, failed = false;
  const sounding = new Map();   // note -> offAt
  const api = {
    get waiting() { return nextAt == null; },
    get failed() { return failed; },
    get step() { return i; },
    kick(delay = 0) { if (nextAt == null) { nextAt = now() + delay; i = 0; failed = false; } },
    /** Forget an earlier refused send (a new start). */
    reset() { failed = false; },
    pump() {
      if (failed) return false;
      const t = now();
      for (const [n, off] of sounding) if (off <= t) sounding.delete(n);
      while (nextAt != null && nextAt <= t + lookahead) {
        const notes = next(i);
        if (notes == null) { nextAt = null; break; }
        const len = stepMs(bpm(), division());
        const at = Math.max(t, nextAt), g = gate(len);
        for (const { note, vel = 100 } of notes) {
          if (sounding.has(note)) send(part, [0x80, note, 0], at);
          if (!send(part, [0x90, note, vel], at)) { failed = true; api.stop(); return false; }
          send(part, [0x80, note, 0], at + g);
          sounding.set(note, at + g);
        }
        i++;
        nextAt += len;
      }
      return true;
    },
    /** -> the notes it sent note-offs for. */
    stop() {
      nextAt = null;
      const notes = [...sounding.keys()];
      for (const n of notes) send(part, [0x80, n, 0]);
      sounding.clear();
      if (notes.length && later) later(() => { for (const n of notes) send(part, [0x80, n, 0]); }, lookahead + 30);
      return notes;
    },
  };
  return api;
}
