// The Play screen's choice of notes for each part (2026-12-20; it grew from the Lead choice of feedback 2026-12-08, round 2):
// Pentatonic, Diatonic or Chromatic for Lead, Chord and Bass, made with the pad tables, so it works on any firmware.
// No DOM here, so the tests can import it.
import { SCALES, PART_NAMES, PART_SCALE_NAMES } from '../core/registers.js';
import { SCALE_INTERVALS, PART_NOTE_KINDS, resolvePartNotes, rootOf } from '../core/scales.js';

/** The Key and scale card's note. Honest about what is known: no scale has been checked by ear on any firmware. */
export const PART_NOTES_NOTE = 'Pentatonic plays 5 notes of the scale, like the Orba’s own Lead. Diatonic plays every note of the scale, '
  + 'like the Orba’s own Chord and Bass, so pick Diatonic on Lead to hear modes such as Dorian. Chromatic plays every note from the key note up, '
  + 'one per pad. With a 5-note scale, Pentatonic and Diatonic are the same. On Chord, each pad still plays the chord shape its sound gives it, '
  + 'so Pentatonic and Chromatic chords may sound unusual. Heard on one Orba 2 on firmware 1.1.17 in A Major; the other scales have not been checked by ear yet. '
  + 'Firmware 1.3 also has its own scale setting for each part on the Orba, which may change what the pads play; when your Orba has it, it is shown below.';
export const PART_NOTES_TITLE = 'Notes on each part’s pads';

// ---- firmware 1.3: each part's own scale on the Orba (registers.js partScale.*) -------------------------------------
/** The three choices, as the official app showed them. */
export const PART_SCALE_KINDS = Object.freeze([{ label: 'Pentatonic', value: 'pentatonic' }, { label: 'Diatonic', value: 'diatonic' }, { label: 'Chromatic', value: 'chromatic' }]);
/**
 * The value the official app sent for a choice: 1/3/5, or 2/4/5 when the key's scale (03@0013) is Natural Minor (1).
 * null for anything else.
 */
export function partScaleValue(kind, scale) {
  const minor = scale === 1;
  return kind === 'chromatic' ? 5 : kind === 'diatonic' ? (minor ? 2 : 1) : kind === 'pentatonic' ? (minor ? 4 : 3) : null;
}
/** The choice a value read back belongs to, or null (0, the Orba's own default, or unknown). */
export const partScaleKind = v => (v === 1 || v === 2 ? 'diatonic' : v === 3 || v === 4 ? 'pentatonic' : v === 5 ? 'chromatic' : null);
/** The line after a change: the part and the name of the value the Orba kept. */
export const partScaleWords = (part, v) => `${PART_NAMES[part]} on the Orba: ${PART_SCALE_NAMES[v] ?? `value ${v}`}.`;
export const PART_SCALE_TITLE = 'The Orba’s own scale for each part (firmware 1.3)';
export const PART_SCALE_NOTE = 'Your Orba has firmware 1.3 or later, which picks each part’s notes with its own setting. '
  + 'These are the official app’s three choices. Diatonic and Pentatonic are minor only when the scale above is Natural Minor '
  + 'and major for every other scale, as in the official app, so press again after changing to or from Natural Minor. '
  + 'This app has not tried them on a real Orba yet.';

// ---- the Play screen's choice for each part -----------------------------------------------------------------------
/** The status after a part's choice changes: sent now, or kept for the next key or scale change. */
export function partNotesWords({ part, kind, scale, sent }) {
  const P = PART_NAMES[part], name = SCALES[scale] ?? 'the scale';
  const what = kind === 'chromatic' ? `${P} plays every note from the key note up`
    : kind === 'diatonic' ? `${P} plays every note of ${name}` : `${P} plays 5 notes of ${name}`;
  const five = kind !== 'chromatic' && SCALE_INTERVALS[scale]?.length === 5 ? ` ${name} has 5 notes, so Pentatonic and Diatonic sound the same.` : '';
  return sent ? `${what} now.${five}` : `Saved. ${what} from the next key or scale change.${five}`;
}

/**
 * The choice is saved at once (partNotes, and leadAllNotes for Lead, so the older setting agrees). With Control on
 * (control) and a known key and scale, it is also sent now: the key and scale the device holds when this runs (not a
 * copy from before), with every part's pads. Not journaled: pressing the earlier choice puts it back. Returns true
 * when it was sent.
 */
export async function applyPartNotes({ part, kind, device, control, save, status }) {
  if (!['lead', 'chord', 'bass'].includes(part)) throw new Error('Pick Lead, Chord or Bass.');
  if (!PART_NOTE_KINDS.includes(kind)) throw new Error('Pick Pentatonic, Diatonic or Chromatic.');
  const next = { ...resolvePartNotes(device.partNotes), [part]: kind };
  save({ partNotes: next, leadAllNotes: next.lead === 'diatonic' });
  device.partNotes = next;
  const ds = device.state || {}, scale = ds.scale;
  const known = Number.isInteger(ds.key) && ds.key >= 0 && Number.isInteger(scale) && scale >= 0 && scale <= 10;
  if (!(control && known)) { status(partNotesWords({ part, kind, scale, sent: false })); return false; }
  await device.setKeyScale(rootOf(ds.key), scale, { journal: false, notes: next });
  status(partNotesWords({ part, kind, scale, sent: true }));
  return true;
}
