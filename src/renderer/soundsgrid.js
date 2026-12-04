// The Sounds grid's pure parts (SPEC 3.4, 8.4): the words it shows, which press sits in Load's spot, why Load
// is hidden, and the check that Load stays clear of the My sounds frame's ten spots. No DOM and no store, so
// test/sounds-grid.test.mjs runs them in node; views/sounds.js and engines/library.js use them.
import { PART_NAMES } from '../core/registers.js';
import { isBassRow } from './engines/addsound.js';
import { SPOTS, SPOT_NAMES } from './views/mysounds-model.js';

// ---- the reasons Load is hidden (SPEC 3.4), in the order they are tested ---------------------------------
export const PICK_FIRST = 'Pick a sound first.';
export const PLUG_IN = 'Plug in your Orba to load sounds.';
export const NOT_ON_ORBA = 'This sound is not on your Orba, so it cannot be loaded here.';
/** The library's busy reason: a My sounds job (a send, a load, a check or a listing) is using the Orba. */
export const LIB_BUSY = 'Wait until the current job on the Orba finishes.';
const sentenceOf = s => { const t = String(s ?? '').trim().replace(/[.\s]+$/, ''); return t ? `${t}.` : ''; };
/** No control: the reason the nav's mode box shows (for example after a stop), as one sentence. */
export const controlWhy = why => `Sounds can be loaded when Control is on. ${sentenceOf(why) || 'Waiting for the Orba.'}`;
/** The chosen sound is the one its part plays now: loading it again is not offered. */
export const playsNow = part => `This is the sound your ${PART_NAMES[part] || 'part'} plays now.`;
/** The nav's mode reason: the device's own, else what holds the Orba, else the wait (app.js paintChrome). */
export const modeWhyOf = (dev = {}, held = null) => dev.modeReason || held || 'Waiting for the Orba.';

/**
 * Why a key or press that changes the sound cannot run now (`,` `.` and Load before a sound is known): the
 * device and the job only. dev: store.device; held: device.held; busy: a My sounds job is not idle.
 */
export function deviceReason({ dev = {}, held = null, busy = false } = {}) {
  if (dev.status !== 'ready') return PLUG_IN;
  if (dev.mode !== 'control') return controlWhy(modeWhyOf(dev, held));
  if (busy) return LIB_BUSY;
  return null;
}
/**
 * Why Load is hidden for the chosen entry (a library entry decorated with canLoad and loaded), or null when
 * Load can run. The order is SPEC 3.4's: pick, plug in, Control, not on the Orba, plays now, busy.
 */
export function loadReason({ entry = null, dev = {}, held = null, busy = false } = {}) {
  if (!entry) return PICK_FIRST;
  if (dev.status !== 'ready') return PLUG_IN;
  if (dev.mode !== 'control') return controlWhy(modeWhyOf(dev, held));
  if (!entry.canLoad) return NOT_ON_ORBA;
  if (entry.loaded) return playsNow(entry.part);
  if (busy) return LIB_BUSY;
  return null;
}

// ---- My sounds on the grid (Q3, C5) ------------------------------------------------------------------
/** The My sounds row of a Connect sound with this library file (matched by file name), or null. */
export const mineRowFor = (entry, rows = []) => (entry?.fileName
  ? (rows || []).find(r => r?.source === 'connect' && r.fileName === entry.fileName) || null : null);
/**
 * What Load's spot holds for the chosen entry: { kind: 'load', label } or, for a library row that My sounds
 * lists as a Connect row, { kind: 'open', label: 'Open in My sounds', id } (it opens that sound's own screen).
 * part: the tab's part when nothing is chosen.
 */
export function loadSpotFor(entry, rows = [], part = null) {
  const row = mineRowFor(entry, rows);
  if (row) return { kind: 'open', label: OPEN_MINE, id: row.id };
  return { kind: 'load', label: `Load into ${PART_NAMES[entry?.part || part] || 'the part'}` };
}
export const OPEN_MINE = 'Open in My sounds';
/** A cover's badge [text, class]: Loaded, On your Orba, In My sounds (a Connect sound), else Library only. */
export const badgeFor = (e, inMine = false) => (e?.loaded ? ['Loaded', 'loaded'] : e?.onOrba ? ['On your Orba', 'onorba']
  : inMine ? ['In My sounds', 'mine'] : ['Library only', 'libonly']);

// ---- the header line, the detail panel's words, the page info ------------------------------------------
/**
 * The header line (libLine): "Bass now: {name}, one of your sounds. {n} sounds, {m} on your Orba." when the
 * Orba's Bass is a My sounds row, else "{n} sounds, {m} on your Orba." (the tab's counts). Never "presets".
 */
export function bassNowLine({ bassName = '', rows = [], all = 0, onOrba = 0 } = {}) {
  const counts = `${all} sound${all === 1 ? '' : 's'}, ${onOrba} on your Orba.`;
  const mine = bassName ? (rows || []).find(r => isBassRow(r, bassName)) : null;
  return mine ? `Bass now: ${mine.title}, one of your sounds. ${counts}` : counts;
}
export const LIBRARY_READING = 'Reading the sound library on this PC…';
export const NO_LIBRARY = 'No Artiphon sound library was found on this PC, so the stock Orba 2 sounds show by name only.';
/** The detail panel's meta line: part, artist, "uses its own sound files", "your library". */
export const metaLine = e => [PART_NAMES[e?.part] || '', e?.artist ? `by ${e.artist}` : '', e?.usesSamples ? 'uses its own sound files' : '',
  e?.source === 'user' ? 'your library' : ''].filter(Boolean).join(' · ');
/** The gesture notes under "How to play it". */
export const GESTURE_WORDS = Object.freeze({
  reading: 'Reading the sound file…',
  none: 'The sound file lists no gestures.',
  guide: tuning => `${tuning}Read from the sound file. The format is only partly known, so treat this as a guide.`,
  failed: msg => `Could not read the gestures: ${msg}`,
});
/** Page info line 1: "Page {p} of {n} · {k} sounds (a–b)", or "No sounds". */
export function pageLine({ page = 0, pages = 1, total = 0, shown = 0, size = 12 } = {}) {
  if (!total) return 'No sounds';
  return `Page ${page + 1} of ${pages} · ${total} sound${total === 1 ? '' : 's'}${shown ? ` (${page * size + 1}–${page * size + shown})` : ''}`;
}
/** Preview's reason when it is hidden (it stays in its row; the reason is the line under it), or null. */
export function previewReason({ dev = {}, held = null, audition = false } = {}) {
  if (!audition) return 'Preview plays only when Preview after loading is on (below).';
  if (dev.status !== 'ready') return 'Plug in your Orba to hear a preview.';
  if (held) return `The Orba is busy: ${sentenceOf(held)}`;
  return null;
}
/** Which pager arrows and Clear are hidden (visibility: hidden, the space kept). */
export const hiddenControls = ({ page = 0, pages = 1, query = '' } = {}) => ({
  prev: page <= 0, next: page >= pages - 1, clear: !String(query || ''),
});
/** What I says on the grid (after "Sounds screen." and any job). */
export function gridWhere({ part, page = 0, pages = 1, entry = null, badge = null, spot = null, reason = null } = {}) {
  const p = PART_NAMES[part] || 'All';
  const parts = [`${p} sounds, page ${page + 1} of ${pages}.`];
  if (entry) parts.push(`Chosen: ${entry.name}${badge ? `, ${badge}` : ''}.`);
  if (spot?.kind === 'open') parts.push(`${OPEN_MINE} opens its own screen.`);
  else if (reason) parts.push(`${spot?.label || 'Load'} is hidden: ${reason}`);
  else if (spot) parts.push(`${spot.label} loads it, or press Enter on its cover.`);
  return parts.join(' ');
}

// ---- Load against the frame's spots (SPEC 3.4, 8.4) -----------------------------------------------------
/** The frame's origin in the window (#main's left + 16, top + 12; SPEC 3.2). */
export const FRAME_ORIGIN = Object.freeze({ x: 232, y: 76 });
/** The frame's --u for a window size, by its own media queries (views/mysounds.js). */
export const gridUnit = (w, h) => (w >= 1300 && h >= 830 ? 10 : w < 1088 || h < 688 ? 7 : 8);
/** A spot's rectangle in window pixels. */
export const spotRect = (n, u, o = FRAME_ORIGIN) => { const s = SPOTS[n]; return { x: o.x + s.x * u, y: o.y + s.y * u, w: s.w * u, h: s.h * u }; };
const overlaps = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0;
const distToRect = (px, py, r) => Math.hypot(Math.max(r.x - px, 0, px - (r.x + r.w)), Math.max(r.y - py, 0, py - (r.y + r.h)));
/**
 * The spots Load comes too near (names; none = []). At --u 8 and 10: Load's rectangle grown by `margin` on every
 * side overlaps no spot rectangle. At --u 7 (the narrow unit, where they may touch): no spot centre lies within
 * `margin` of Load's rectangle.
 */
export function loadVsSpots(load, u, o = FRAME_ORIGIN, margin = 8) {
  if (!load || !(load.w > 0) || !(load.h > 0)) return ['no Load'];
  const grown = { x: load.x - margin, y: load.y - margin, w: load.w + 2 * margin, h: load.h + 2 * margin };
  return SPOT_NAMES.filter(n => {
    const r = spotRect(n, u, o);
    return u >= 8 ? overlaps(grown, r) : distToRect(r.x + r.w / 2, r.y + r.h / 2, load) <= margin;
  });
}

// ---- plain words (8.6) ----------------------------------------------------------------------------------
export const PLAIN_WORDS_RE = /\b(presets?|samples?|rungs?|latch|transcripts?)\b|\bSetup \d|INCEPTION check|Add sound screen/i;

/** A generated cover's one flat colour: the part's, except Lead's neutral grey on this page (SPEC 3.4). */
export const artColor = part => (part === 'lead' ? 'var(--lead-flat)' : `var(--${part || 'lead-flat'})`);
