// The parts this app makes the user's own sounds for (My sounds): Bass, Lead and Chord, in the order
// the app shows them. Drum has its own kit (drumkit.js). One row per part:
//  - word: the part in the app's words; mode: PresetEntry mode in the part's presets (Chord's is "Chords");
//  - dir: the part's preset folder on the Orba; nameKey: the register that names the part's sound now
//    (registers.js); stockFile, stockName: the stock sound of the part (vendor/stock-library.json);
//  - counts: [min, max] sound files a sound of this part may have. Connect's count is
//    trunc((149 - T0) / 12) for the root note T0, so Bass 8-10 is F#0 to F3 and 5-10 is F#0 to F6.
// files.js never imports this (the protected layer depends on no new module); it names the folders itself.
// Pure data: no DOM, no Node APIs.

export const OWN_PARTS = Object.freeze({
  bass: Object.freeze({ word: 'Bass', mode: 'Bass', dir: '/Presets/Bass', nameKey: 'bassName', stockFile: 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset', stockName: 'Orba 2 Bass', counts: Object.freeze([8, 10]) }),
  lead: Object.freeze({ word: 'Lead', mode: 'Lead', dir: '/Presets/Lead', nameKey: 'leadName', stockFile: 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset', stockName: 'Orba 2 Lead', counts: Object.freeze([5, 10]) }),
  chord: Object.freeze({ word: 'Chord', mode: 'Chords', dir: '/Presets/Chord', nameKey: 'chordName', stockFile: 'StringSection_2c6abf623de54582aac34e5b7c032989.artipreset', stockName: 'Orba 2 Chord', counts: Object.freeze([5, 10]) }),
});

/** The part whose presets carry this PresetEntry mode ('Bass' -> 'bass', 'Chords' -> 'chord'), or null. */
export const partOfMode = mode => Object.keys(OWN_PARTS).find(p => OWN_PARTS[p].mode === mode) ?? null;
/** A part key as given when it is one of OWN_PARTS, else 'bass' (records made before Lead and Chord have no part). */
export const partOrBass = p => (typeof p === 'string' && Object.hasOwn(OWN_PARTS, p) ? p : 'bass');
/** True when a sound with this many files fits the part's window. */
export const countFits = (part, count) => Object.hasOwn(OWN_PARTS, part) && Number.isInteger(count) && count >= OWN_PARTS[part].counts[0] && count <= OWN_PARTS[part].counts[1];
/** The parts whose window holds this count, in table order ([] when none). */
export const partsForCount = count => Object.keys(OWN_PARTS).filter(p => countFits(p, count));
