// Scales, keys and the 8-pad note tables the Orba actually plays.
// The key/scale label registers (03@0012/0013) alone do not move the pads; the official app
// also writes per-part 8-note tables (03@0008 Lead, 03@0009 / 03@000a Chord+Bass) and commits
// each with 01@000b 01. Captured C-major tables: Lead 3c 3e 40 43 45 48 4a 4c,
// Chord/Bass 30 32 34 35 37 39 3b 3c (SPEC 4.6).
import { SCALES, NOTE_NAMES } from './registers.js';

export const SCALE_INTERVALS = [
  [0, 2, 4, 5, 7, 9, 11],   // Major
  [0, 2, 3, 5, 7, 8, 10],   // Natural Minor
  [0, 2, 3, 5, 7, 8, 11],   // Harmonic Minor
  [0, 2, 3, 5, 7, 9, 11],   // Melodic Minor
  [0, 2, 4, 7, 9],          // Major Pentatonic
  [0, 3, 5, 7, 10],         // Minor Pentatonic
  [0, 2, 3, 5, 7, 9, 10],   // Dorian
  [0, 1, 3, 5, 7, 8, 10],   // Phrygian
  [0, 2, 4, 6, 7, 9, 11],   // Lydian
  [0, 2, 4, 5, 7, 9, 10],   // Mixolydian
  [0, 1, 3, 5, 6, 8, 10],   // Locrian
];

export const PAD_TABLE_ADDR = { lead: 0x0008, chord: 0x0009, bass: 0x000a };
const BASE = { lead: 60, chord: 48, bass: 48 };

/** Lead thins 7-note scales to a pentatonic set (as the official app does). */
export function leadSet(ivals) {
  if (ivals.length !== 7) return ivals;
  return ivals[2] === 4 ? [ivals[0], ivals[1], ivals[2], ivals[4], ivals[5]]   // major third: drop 4th and 7th
                        : [ivals[0], ivals[2], ivals[3], ivals[4], ivals[6]];  // minor third: drop 2nd and 6th
}

/** True for the scales with 7 notes (the ones Lead thins to 5). */
export const isSevenNote = scale => SCALE_INTERVALS[scale]?.length === 7;

// ---- which notes of the scale each part's pads play (the Play screen's choice, 2026-12-20) -------------------------
// The three choices firmware 1.3 has on the Orba itself (registers.js partScale.*), made here with the pad tables this
// app has always written, so they work on any firmware: Pentatonic = 5 notes of the scale (leadSet), Diatonic = every
// note of the scale, Chromatic = every semitone from the key note up (8 pads: the key note and the 7 above it).
export const PART_NOTE_KINDS = Object.freeze(['pentatonic', 'diatonic', 'chromatic']);
/** What the Orba's own pads play: Lead 5 notes of a 7-note scale, Chord and Bass all 7 (SPEC 4.6). */
export const DEFAULT_PART_NOTES = Object.freeze({ lead: 'pentatonic', chord: 'diatonic', bass: 'diatonic' });
const CHROMATIC = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
const isKind = k => PART_NOTE_KINDS.includes(k);

/**
 * Each part's choice: { lead, chord, bass }, each one of PART_NOTE_KINDS. raw: the saved choices (anything else, or a
 * part missing, takes the default). leadAll: the older saved Lead choice (true = all 7; leave it out when there is
 * none). This version saves both together (leadAll = Lead is Diatonic), and an earlier version changes leadAll only
 * and keeps raw as it was, so when the two disagree the earlier version changed it last, and leadAll wins for Lead.
 */
export function resolvePartNotes(raw, leadAll) {
  const r = raw && typeof raw === 'object' ? raw : {};
  let lead = isKind(r.lead) ? r.lead : leadAll === true ? 'diatonic' : 'pentatonic';
  if (leadAll === true && lead !== 'diatonic') lead = 'diatonic';
  else if (leadAll === false && lead === 'diatonic') lead = 'pentatonic';
  return {
    lead,
    chord: isKind(r.chord) ? r.chord : DEFAULT_PART_NOTES.chord,
    bass: isKind(r.bass) ? r.bass : DEFAULT_PART_NOTES.bass,
  };
}
/** True when every part plays what the Orba's own pads play. */
export const isDefaultPartNotes = notes => ['lead', 'chord', 'bass'].every(p => resolvePartNotes(notes)[p] === DEFAULT_PART_NOTES[p]);

/**
 * 8 MIDI notes for a part's pads. root 0-11, scale index 0-10. kind: one of PART_NOTE_KINDS; without one, Lead plays
 * the thinned 5 and Chord and Bass every note, and leadAll: true makes Lead play every note of a 7-note scale too
 * (feedback 2026-12-08: on Lead, the modes sounded like plain pentatonic). The same register and the same 8-note table
 * shape as holofermes's custom scales, which reach Lead unthinned.
 */
export function padTable(part, root, scale, { leadAll = false, kind = null } = {}) {
  const iv = SCALE_INTERVALS[scale];
  if (!iv) throw new Error(`bad scale ${scale}`);
  if (!(root >= 0 && root <= 11)) throw new Error(`bad root ${root}`);
  if (!Object.hasOwn(BASE, part)) throw new Error(`bad part ${part}`);
  const set = kind === 'chromatic' ? CHROMATIC : kind === 'pentatonic' ? leadSet(iv) : kind === 'diatonic' ? iv
    : part === 'lead' && leadAll !== true ? leadSet(iv) : iv;
  const out = [];
  for (let i = 0; i < 8; i++) out.push(BASE[part] + root + set[i % set.length] + 12 * Math.floor(i / set.length));
  return out;
}
/** The three melodic parts' tables for a key and scale, each with its own choice (resolvePartNotes). */
export function padTables(root, scale, notes) {
  const kinds = resolvePartNotes(notes);
  const out = {};
  for (const part of ['lead', 'chord', 'bass']) out[part] = padTable(part, root, scale, { kind: kinds[part] });
  return out;
}

/** Validator used by the device guard: exactly 8 notes, 0-127, non-decreasing. */
export function isValidPadTable(notes) {
  return Array.isArray(notes) && notes.length === 8 &&
    notes.every((n, i) => Number.isInteger(n) && n >= 0 && n <= 127 && (i === 0 || n >= notes[i - 1]));
}

/** The key register on this unit reads 24 for C (an octave offset); keep it, change the pitch class. */
export function keyRegisterValue(current, root) {
  const octaveBase = Number.isInteger(current) && current >= 0 ? current - (current % 12) : 24;
  return octaveBase + root;
}
export const rootOf = keyReg => (((keyReg ?? 0) % 12) + 12) % 12;
export const keyName = keyReg => NOTE_NAMES[rootOf(keyReg)];
export const scaleName = i => SCALES[i] ?? `Scale ${i}`;
export { SCALES, NOTE_NAMES };
