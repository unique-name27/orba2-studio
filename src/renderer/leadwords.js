// The Play screen's Lead choice (feedback 2026-12-08, round 2): Lead plays 5 notes of a 7-note scale, like the Orba's
// own Lead, or all 7, so modes such as Dorian are heard on Lead too. No DOM here, so the tests can import it.
import { SCALES, PART_NAMES, PART_SCALE_NAMES } from '../core/registers.js';
import { isSevenNote, rootOf } from '../core/scales.js';

/** The Key and scale card's note. Honest about what is known: no scale has been checked by ear on any firmware. */
export const LEAD_NOTE = 'The Orba’s Lead plays only 5 notes of a 7-note scale, so on Lead most modes sound like Major or Minor Pentatonic. '
  + 'Choose “Lead: all 7 notes” to hear the mode on Lead too. Chord and Bass always play all 7. '
  + 'The app’s scales have not been checked by ear yet. Firmware 1.3 also has its own scale setting for each part on the Orba, which may change what the pads play; '
  + 'when your Orba has it, it is shown below.';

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
export const LEAD_CHOICES = Object.freeze([{ label: 'Lead: 5 notes, like the Orba', value: false }, { label: 'Lead: all 7 notes', value: true }]);

/** The status after the Lead choice changes: sent now, a 5-note scale (the same either way), or kept for the next change. */
export function leadWords({ all, scale, sent }) {
  const what = all ? 'Lead plays all 7 notes' : 'Lead plays 5 notes';
  if (sent) return `${what} of ${SCALES[scale]} now.`;
  if (scale != null && !isSevenNote(scale)) return `Saved. ${SCALES[scale]} has 5 notes, so Lead sounds the same either way.`;
  return `Saved. ${what} from the next key or scale change.`;
}

/**
 * The choice is saved at once. With Control on (control) and a 7-note scale, it is also sent now: the key and scale
 * the device holds when this runs (not a copy from before), with Lead's pads changed. Not journaled: pressing the other
 * choice puts it back. Returns true when it was sent.
 */
export async function applyLeadAll({ all, device, control, save, status }) {
  const on = all === true;
  save({ leadAllNotes: on });
  device.leadAllNotes = on;
  const ds = device.state || {}, scale = ds.scale;
  if (!(control && ds.key != null && isSevenNote(scale))) { status(leadWords({ all: on, scale, sent: false })); return false; }
  await device.setKeyScale(rootOf(ds.key), scale, { journal: false, leadAll: on });
  status(leadWords({ all: on, scale, sent: true }));
  return true;
}
