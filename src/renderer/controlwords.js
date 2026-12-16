// Plain words for "Control" (feedback 2026-12-16: "whats with control even mean").
// Control on: the app may change the Orba (its part, key, tempo, sounds, looper). Control off: the app only watches.
// The app turns Control on by itself once it has read the Orba's settings safely, and turns it off to be safe when
// the Orba's replies go wrong.

export const CONTROL_ON_WHY = 'The app can change your Orba. Changes are checked and can be undone (U).';

/** The reason Control is off, in plain words, for the mode box: "" while Control is on. */
export function controlOffReason({ status, mode, modeReason, held } = {}) {
  if (status !== 'ready') return status === 'connecting' ? 'Connecting to your Orba.' : 'Your Orba is not connected.';
  if (mode === 'control') return '';
  if (held) return `The Orba is busy: ${held}.`;
  const r = String(modeReason || '');
  if (!r || /^Waiting for the safety baseline/.test(r)) return 'Reading your Orba’s settings first. This takes a few seconds.';
  return r;
}

/**
 * Why an action that needs Control was refused (actions.js controlWhy). label: the action's label, such as
 * "Chord part". -> a sentence or two.
 */
export function controlRefusal(label, dev = {}) {
  if (dev.status !== 'ready') return `${label}: connect your Orba first.`;
  if (dev.mode === 'control') return null;
  return `${label} can’t change your Orba right now: Orba Control is disabled, so the app can only watch it. ${controlOffReason(dev)}`;
}
