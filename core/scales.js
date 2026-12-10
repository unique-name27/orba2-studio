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

/**
 * 8 MIDI notes for a part's pads. root 0-11, scale index 0-10. leadAll: Lead plays every note of a 7-note scale
 * instead of the thinned 5 (feedback 2026-12-08: on Lead, the modes sounded like plain pentatonic). The same register
 * and the same 8-note table shape as holofermes's custom scales, which reach Lead unthinned.
 */
export function padTable(part, root, scale, { leadAll = false } = {}) {
  const iv = SCALE_INTERVALS[scale];
  if (!iv) throw new Error(`bad scale ${scale}`);
  if (!(root >= 0 && root <= 11)) throw new Error(`bad root ${root}`);
  const set = part === 'lead' && leadAll !== true ? leadSet(iv) : iv;
  const out = [];
  for (let i = 0; i < 8; i++) out.push(BASE[part] + root + set[i % set.length] + 12 * Math.floor(i / set.length));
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
