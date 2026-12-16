// The Sounds grid's pure parts (SPEC 3.4, 8.4): the words it shows, which press sits in Load's spot, why Load
// is hidden, and the check that Load stays clear of the My sounds frame's ten spots. No DOM and no store, so
// test/sounds-grid.test.mjs runs them in node; views/sounds.js and engines/library.js use them.
import { PART_NAMES } from '../core/registers.js';
import { TRANSFER_STOPPED, NO_ANSWER_AFTER_TRANSFER, REPLIES_FAILED } from '../core/device.js';
import { HOLD_REASONS, VERIFY_HOLD_REASON } from './soundtransfer.js';
import { isBassRow, LIST_ORBA_LABEL } from './engines/addsound.js';
import { OWN_PARTS, partOrBass } from '../core/ownparts.js';
import { SPOT_NAMES, frameLayout } from './views/mysounds-model.js';

// ---- the reasons Load is hidden (SPEC 3.4), in the order they are tested ---------------------------------
export const PICK_FIRST = 'Pick a sound first.';
export const PLUG_IN = 'Plug in your Orba to load sounds.';
export const NOT_ON_ORBA = 'This sound is not on your Orba, so it cannot be loaded here.';
/** The sentence that points to the press that lists the Orba's sounds (addsound.listOrba). */
export const LIST_TO_CHECK = `To see what is on it, press ${LIST_ORBA_LABEL}`;
/**
 * Before a listing: a library sound that is not on the stock list (the user's own from Documents\Artiphon\Common\Presets,
 * or a sound pack Connect added). It may well be on the Orba (feedback 2026-12-08, round 2: custom presets showed as
 * "not on your Orba"; the stock list is a 1.1.17 Orba's, and later firmware may have more).
 */
export const NOT_LISTED = `This sound may be on your Orba, but the app has not checked yet. ${LIST_TO_CHECK}`;
export const NOT_LISTED_SHORT = 'Not checked on your Orba yet.';
/** The library's busy reason: a My sounds job (a send, a load, a check or a listing) is using the Orba. */
export const LIB_BUSY = 'Wait until the current job on the Orba finishes.';
const sentenceOf = s => { const t = String(s ?? '').trim().replace(/[.\s]+$/, ''); return t ? `${t}.` : ''; };
/** The first sentence of the no-control reason (line 2 shows it alone only when no short reason fits, P3 fixes 2 L2). */
export const CONTROL_ON = 'Sounds can be loaded when Orba Control is enabled.';
/** No control: the Orba's own reason for read-only (the device's mode reason, for example after a stop), as one sentence. */
export const controlWhy = why => `${CONTROL_ON} ${sentenceOf(why) || 'Waiting for the Orba.'}`;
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
  if (!entry.canLoad) return entry.whyNot === NOT_LISTED ? NOT_LISTED : NOT_ON_ORBA;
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
/** A cover's badge [text, class]: Loaded, On your Orba, In My sounds (a Connect sound), Not checked (NOT_LISTED), else Library only. */
export const badgeFor = (e, inMine = false) => (e?.loaded ? ['Loaded', 'loaded'] : e?.onOrba ? ['On your Orba', 'onorba']
  : inMine ? ['In My sounds', 'mine'] : e?.whyNot === NOT_LISTED ? ['Not checked', 'libonly'] : ['Library only', 'libonly']);

// ---- the header line, the detail panel's words, the page info ------------------------------------------
/**
 * P3 fixes 2 (L3): while a search or a tag is set, how many sounds match: n of `of`, the sounds the grid shows without
 * the search and the tag (the On my Orba and Favorites filters still apply). Round 3: the words name those two filters
 * when they are on, so the second number says what it counts: "13 of 72 sounds match.", "13 of 51 sounds on your Orba
 * match.", "2 of 5 favorites match.", "1 of 3 favorites on your Orba matches."
 */
export const matchLine = ({ n = 0, of = 0, onOrba = false, favorites = false } = {}) =>
  `${n} of ${of} ${favorites ? 'favorite' : 'sound'}${of === 1 ? '' : 's'}${onOrba ? ' on your Orba' : ''} match${n === 1 ? 'es' : ''}.`;
/** The longest match sentence (the grid hook's head fit measures it, and the shortest, at each size). */
export const MATCH_LONGEST = Object.freeze({ n: 1188, of: 1188, onOrba: true, favorites: true });
/** The longest counts sentence before a listing (the head fit measures it too). */
export const COUNTS_LONGEST = Object.freeze({ all: 1188, onOrba: 1188, checked: false, hidden: 1188 });
/**
 * The header line (libLine): "Bass now: {name}, one of your sounds. {n} sounds, {m} on your Orba." when the
 * Orba's sound of the tab's part (Bass, Lead or Chord: name, from its name register) is a My sounds row of that part,
 * else "{n} sounds, {m} on your Orba." (the tab's counts). The Drum tab has no such line. Never "presets".
 * Before a listing (checked false) "{m} on a stock Orba.": the count is the stock list's. hidden: how many sounds the On my
 * Orba filter hides only because no listing checked them yet (NOT_LISTED): "{n} sounds, {m} on a stock Orba, {k} not checked."
 * (kept short: the header is one line beside List what is on my Orba…; the head fit measures it).
 * match ({ n, of }, while a search or a tag is set, L3): the match count instead of the tab's counts, and first,
 * so the one line (it ends in "…" when too long) always shows it in full: "13 of 51 sounds match. Bass now: …".
 */
export function partNowLine({ part = 'bass', name = '', rows = [], all = 0, onOrba = 0, match = null, checked = true, hidden = 0 } = {}) {
  const own = Object.hasOwn(OWN_PARTS, part) ? part : null;
  const mine = own && name ? (rows || []).find(r => partOrBass(r?.part) === own && isBassRow(r, name)) : null;
  const now = mine ? `${OWN_PARTS[own].word} now: ${mine.title}, one of your sounds.` : '';
  if (match) return [matchLine(match), now].filter(Boolean).join(' ');
  // checked: a listing read this Orba's sounds. Until then the count is the stock list's (feedback 2026-12-08).
  const waiting = !checked && hidden > 0 ? `, ${hidden} not checked` : '';
  const counts = `${all} sound${all === 1 ? '' : 's'}, ${onOrba} on ${checked ? 'your' : 'a stock'} Orba${waiting}.`;
  return now ? `${now} ${counts}` : counts;
}
/** The Bass tab's line (partNowLine of the Bass, by its name). */
export const bassNowLine = ({ bassName = '', ...rest } = {}) => partNowLine({ ...rest, part: 'bass', name: bassName });
export const LIBRARY_READING = 'Reading the sound library on this PC…';
export const NO_LIBRARY = 'No Artiphon sound library was found on this PC, so the stock Orba 2 sounds show by name only.';
/** The web version (docs/WEB.md) never reads the computer's folders. */
export const NO_LIBRARY_WEB = 'The stock Orba 2 sounds show by name only on this page.';
/** The detail panel's meta line: part, artist, "uses its own sound files", "your library", "only on your Orba" (a sound a
 * listing found that is not on this PC). */
export const metaLine = e => [PART_NAMES[e?.part] || '', e?.artist ? `by ${e.artist}` : '', e?.usesSamples ? 'uses its own sound files' : '',
  e?.source === 'user' ? 'your library' : e?.source === 'orba' ? 'only on your Orba' : ''].filter(Boolean).join(' · ');
/** The gesture notes under "How to play it". */
export const GESTURE_WORDS = Object.freeze({
  reading: 'Reading the sound file…',
  none: 'The sound file lists no gestures.',
  guide: tuning => `${tuning}Read from the sound file. The format is only partly known, so treat this as a guide.`,
  failed: msg => `Could not read the gestures: ${msg}`,
});
/**
 * Page info line 1: "Page {p} of {n}", or "No sounds". P3 fix W: the counts are the header's ("60 sounds, 41 on
 * your Orba."), so this line is short enough to read in full in the narrowest cell (216 px at 1000x660).
 */
export function pageLine({ page = 0, pages = 1, total = 0 } = {}) {
  if (!total) return 'No sounds';
  return `Page ${page + 1} of ${pages}`;
}
// ---- the page info's line 2 (P3 fix W) --------------------------------------------------------------------
// The cell is 216 px wide at 1000x660, 304 at 1088x688 and 218 at 1360x860 (the grid hook's numbers); its row stays
// 64 px. Line 2 may take two lines of 14 px text, so every text below is read in full at all three sizes: the hook
// measures each one in the cell itself (its "pageinfo fit" line) and test/sounds-grid.test.mjs checks them against
// the narrowest cell. The full sentence of each is the cell's title; I says it, and a refused press puts it on the
// status line.
/** The narrowest page info cell (px, 1000x660), how many lines line 2 may take there, and its font size. */
export const PAGEINFO_MIN_W = 216;
export const LOADWHY_LINES = 2;
export const LOADWHY_PX = 14;
/** Line 2 for a Connect sound My sounds lists (Load's spot is Open in My sounds). */
export const OPEN_LINE = 'Its own screen is in My sounds.';
/** "This sound is not on your Orba, so it cannot be loaded here." in the page info's words. */
export const NOT_ON_ORBA_SHORT = 'This sound is not on your Orba.';

// ---- a wide model of line 2's text (P3 fixes 2, L1 and L2) -------------------------------------------------
// This module has no DOM, so line 2's words are measured with a model of the cell's 14 px font that is wider than the
// real one on purpose: each character's advance in em, rounded up, and a full em for any character not listed (other
// scripts, signs). The grid hook measures the same texts in the real cell at each size ("pageinfo fit").
const emOf = ch => (/[ijlI.,:;'!|]/.test(ch) ? 0.3 : /[ftr]/.test(ch) ? 0.4 : ch === ' ' ? 0.3 : /[mw]/.test(ch) ? 0.9
  : /[MW]/.test(ch) ? 1.0 : /[A-Z]/.test(ch) ? 0.8 : /[a-z\-_]/.test(ch) ? 0.62 : /[0-9]/.test(ch) ? 0.6
    : /[“”‘’"()]/.test(ch) ? 0.45 : /[–—·…]/.test(ch) ? 0.9 : 1.0);
/** A text's width in the model, in px at `px`. */
export const modelWidth = (t, px = LOADWHY_PX) => [...String(t ?? '')].reduce((w, ch) => w + emOf(ch) * px, 0);
/**
 * The lines a text takes in a box `width` px wide, by the model: words wrap at spaces, as the browser does. A word
 * wider than the box gives Infinity: the browser would break it between letters (overflow-wrap), which is never
 * wanted, so a text with such a word never fits.
 */
export function modelLines(text, width = PAGEINFO_MIN_W, px = LOADWHY_PX) {
  const sp = emOf(' ') * px;
  let lines = 1, x = 0;
  for (const word of String(text ?? '').split(' ')) {
    const w = modelWidth(word, px);
    if (w > width) return Infinity;
    if (x > 0 && x + sp + w <= width) { x += sp + w; continue; }
    if (x > 0) lines++;
    x = w;
  }
  return lines;
}
/** Line 2 fits: at most LOADWHY_LINES lines in the narrowest cell, by the model. */
export const fitsLine2 = t => modelLines(t) <= LOADWHY_LINES;
/**
 * L1: make(name), with the end of the name replaced by "…" as far as needed for fits(text) to hold; the whole name
 * when it fits. A name can be up to NAME_MAX characters, with or without spaces.
 */
export function fitName(name, make, fits = fitsLine2) {
  const full = String(name ?? '');
  const whole = make(full);
  if (fits(whole)) return whole;
  const ch = [...full];
  for (let n = ch.length - 1; n > 0; n--) {
    const t = make(`${ch.slice(0, n).join('').trimEnd()}…`);
    if (fits(t)) return t;
  }
  return make('…');
}
/** The longest name a sound of this app can have (the name box's maxlength). */
export const NAME_MAX = 40;
/** L1: names of NAME_MAX characters, with and without spaces, of wide and of plain letters (the fit checks use them). */
export const FIT_NAMES = Object.freeze(['W'.repeat(NAME_MAX), `${'W'.repeat(13)} ${'W'.repeat(13)} ${'W'.repeat(12)}`,
  'Thunderous deep sub bass from the garage', 'abcdefghijklmnopqrstuvwxyzabcdefghijklmn']);

/**
 * L2: the reasons the Orba gives for Control being off (core/device.js's mode reasons, its observe() calls, plain
 * and template ones, the holds of soundtransfer.js, app.js's simulated read-only; a reason is matched by its start, so
 * a template's start is enough), each in short plain words for line 2, after
 * "Control is off.". The full reason stays in the cell's title, in what I says and on the status line.
 */
export const CONTROL_OFF = 'Control disabled.';   // short: the grid's line 2 is narrow (the mode box says Orba Control Disabled)
export const CONTROL_OFF_WORDS = Object.freeze([
  ['Waiting for the safety baseline', 'Waiting for the safety baseline.'],
  ['The saved safety baseline could not be read', 'The safety baseline could not be read.'],
  ['The saved safety baseline file was damaged', 'The safety baseline file was damaged.'],
  ['Settings kept changing while the safety baseline was read', 'The Orba’s settings kept changing.'],
  ['Settings changed while the safety baseline was read', 'Settings changed. Trying again.'],
  ['The safety baseline could not be saved', 'The safety baseline could not be saved.'],
  [TRANSFER_STOPPED, 'A sound transfer stopped early.'],
  [NO_ANSWER_AFTER_TRANSFER, 'No answer after a transfer.'],
  ['Several replies from the Orba failed', 'Replies from the Orba failed.'],
  // core/device.js's _read: `The Orba answered ${label} with an unexpected reply. …` (any register's label).
  ['The Orba answered', 'The Orba gave an unexpected reply.'],
  ['A key/scale change stopped halfway', 'A key change stopped halfway.'],
  ['A sound change stopped halfway', 'A sound change stopped halfway.'],
  ['A group of changes stopped halfway', 'A group of changes stopped halfway.'],
  ...[...Object.values(HOLD_REASONS), VERIFY_HOLD_REASON].map(r => [r, `${r}.`]),
  ['Simulated: read-only', 'The simulated Orba is read-only.'],
  ['Waiting for the Orba', 'Waiting for the Orba.'],
].map(([start, words]) => Object.freeze([start, words])));
/**
 * Line 2 while Control is off, from the reason's own part (`why`, as controlWhy got it): "Control is off." and its
 * short words; a reason not listed gives its first sentence. When that does not fit, CONTROL_ON alone.
 */
export function controlLine(why) {
  const w = String(why ?? '').trim();
  const hit = CONTROL_OFF_WORDS.find(([start]) => w.startsWith(start));
  const words = hit ? hit[1] : sentenceOf(w.split(/(?<=\.)\s/)[0]);
  const line = words ? `${CONTROL_OFF} ${words}` : '';
  return line && fitsLine2(line) ? line : CONTROL_ON;
}
/**
 * A reason Load is hidden, in the page info's words: Control off says so with the Orba's reason in short words
 * (controlLine; L2: the nav's mode box is cut at 1000 and 1088 px wide, so it is not read there), and "not on your
 * Orba" without its second half (Load being hidden says it). Every other reason is short enough already.
 */
export function pageReason(reason) {
  const r = String(reason ?? '');
  if (r.startsWith(CONTROL_ON)) return controlLine(r.slice(CONTROL_ON.length));
  if (r === NOT_ON_ORBA) return NOT_ON_ORBA_SHORT;
  if (r === NOT_LISTED) return NOT_LISTED_SHORT;
  return r;
}
/**
 * The last load's result in the page info's words, from the library's lastResult ({ text, level, name, part }):
 * a load that worked names the sound; one the Orba answered with another name, or one that failed, says so in
 * a short sentence (the status line said the full one, and it is the cell's title). L1: a long name is shortened
 * ("…") so the line never takes more than two lines.
 */
export function lastLine(last) {
  if (!last) return '';
  const part = PART_NAMES[last.part] || 'its part';
  if (last.level === 'info') return last.name ? fitName(last.name, n => `Loaded ${n} into ${part}.`) : String(last.text || '');
  if (last.level === 'warn') {
    // library.js loadWords: a name that did not change, or went blank, is a load that did not happen.
    const t = String(last.text || '');
    if (last.name && / did not load: /.test(t)) return fitName(last.name, n => `${n} did not load.`);
    if (last.name && (/ may not have loaded: /.test(t) || /\. If that is not /.test(t))) return fitName(last.name, n => `${n} may not have loaded.`);
    return `The Orba reports another sound in ${part}.`;
  }
  return last.name ? fitName(last.name, n => `${n} was not loaded.`) : 'The last sound was not loaded.';
}
const pressLine = spot => `Press ${spot?.label || 'Load'}, or Enter on its cover.`;
/** Line 2: why Load is hidden, else (Open in My sounds) where its screen is, else the last load, else what Load does. */
export function pageWhy({ spot = null, reason = null, last = null } = {}) {
  if (reason) return pageReason(reason);
  if (spot?.kind === 'open') return OPEN_LINE;
  return lastLine(last) || pressLine(spot);
}
/** The same in full (the cell's title): the reason as I says it, the last load as the status line said it. */
export function pageWhyFull({ spot = null, reason = null, last = null } = {}) {
  if (reason) return String(reason);
  if (spot?.kind === 'open') return OPEN_LINE;
  return String(last?.text || '') || pressLine(spot);
}
/**
 * Every text the page info can show (P3 fix W), for the fit checks: line 1 at its longest, and line 2 for every
 * reason (L2: each reason the Orba gives for Control off), every part's Load label, and the last-load lines of these
 * sound names (the longest the library has) and of FIT_NAMES (L1: NAME_MAX characters, with and without spaces).
 */
export function pageTexts({ names = [] } = {}) {
  const parts = Object.keys(PART_NAMES);
  const line1 = [pageLine({ page: 98, pages: 99, total: 1188 }), pageLine({ total: 0 })];
  const line2 = new Set([PICK_FIRST, PLUG_IN, controlWhy(REPLIES_FAILED),
    controlWhy(''), NOT_ON_ORBA, NOT_LISTED, LIB_BUSY, ...CONTROL_OFF_WORDS.map(([start]) => controlWhy(start))].map(pageReason));
  line2.add(OPEN_LINE);
  for (const p of parts) {
    line2.add(pageReason(playsNow(p)));
    line2.add(pageWhy({ spot: loadSpotFor(null, [], p) }));
    line2.add(lastLine({ level: 'warn', part: p }));
    line2.add(lastLine({ level: 'error', part: p }));
    for (const name of [...names, ...FIT_NAMES]) {
      for (const level of ['info', 'error']) line2.add(lastLine({ level, name, part: p }));
      for (const text of [' did not load: ', ' may not have loaded: ']) line2.add(lastLine({ level: 'warn', name, part: p, text }));
    }
  }
  return { line1, line2: [...line2].filter(Boolean) };
}

// ---- where the focus goes when its press hides (P3 check A) ------------------------------------------------
/**
 * The press under the focus went hidden (C1: the last page's Next, the first page's Previous, Clear with the box
 * empty, Load, Preview): 'search' for Clear (Enter in the box only searches); for Next or Previous the other arrow
 * when it is shown (shown: { prev, next }; P3 fixes 2 A3: it is in sight and only turns the page), else 'grid' (the
 * grid itself, .snd with tabindex -1, where Enter and Space do nothing). Never a cover: Enter on a cover loads its
 * sound with no confirm, and the cover a page turn chooses is not what the user pressed.
 */
export const focusAfterHide = (name, shown = {}) => (name === 'clear' ? 'search'
  : name === 'next' && shown?.prev ? 'prev' : name === 'prev' && shown?.next ? 'next' : 'grid');
/**
 * P3 fixes 2 (A2): what Load and Preview act on, as the user last saw it: the chosen sound, its part (the tab's
 * when none is chosen) and what Load's spot does ('load' or 'open'). When it changes without a press on them (a
 * key for the next page, the Looper Remote, a part change, a filter, a rescan), a focus on Load or Preview goes to
 * the grid itself: the next Enter must never load a sound the user did not pick.
 */
export const loadTargetKey = ({ file = null, part = null, kind = null } = {}) => `${file || '-'}|${part || '-'}|${kind || '-'}`;
/** A2 for Load and Preview: what they act on changed between two notes (`a` before, `b` now; a missing note: no). */
export const loadTargetChanged = (a, b) => !!a && !!b && loadTargetKey(a) !== loadTargetKey(b);
/**
 * P3 fixes 2, round 2 (N2): what Enter on a cover does, as a paint showed it: `was` and `now` are { file, kind, chosen }
 * (its sound; 'load', or 'open' for a Connect sound My sounds lists; whether it was the chosen sound, the one line 2
 * and Load speak of). It changed when its sound changed, when what Enter does changed (a My sounds rescan dropped or
 * added the Connect row: Enter loads where it opened My sounds), or when it was the chosen sound and the choice moved
 * on (the , and . keys, the Looper Remote, the pipe; line 2 then names another sound). A cover that became the chosen
 * one (a click or an arrow key on it) has not changed. No note before: not changed (the first paint).
 */
export const coverChanged = (was, now) => !!was && (!now || (was.file ?? null) !== (now.file ?? null)
  || (was.kind ?? null) !== (now.kind ?? null) || (!!was.chosen && !now.chosen));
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
/**
 * P3 fixes 2, round 3 (L4, N-d): a key as the keymap holds it ('Comma', 'Shift+KeyJ', or a list: its first one, as the
 * buttons show it) in words a user can read and say: "comma", "period", "Shift+J". '' for no key.
 */
const KEY_WORDS = Object.freeze({ Comma: 'comma', Period: 'period', Slash: 'slash', Semicolon: 'semicolon', Quote: 'quote',
  Backquote: 'backquote', Backslash: 'backslash', BracketLeft: 'left bracket', BracketRight: 'right bracket', Equal: 'equals',
  Minus: 'minus', Space: 'Space', ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', ArrowUp: 'Up arrow', ArrowDown: 'Down arrow' });
export function keyWords(chord) {
  const c = [].concat(chord ?? []).filter(Boolean)[0];
  if (!c) return '';
  return String(c).split('+').map(p => KEY_WORDS[p] || p.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')).join('+');
}
const firstUp = t => (t ? t[0].toUpperCase() + t.slice(1) : t);
/**
 * The grid's hint under the covers (L4; round 3, N-d): the keys in words, and the keys the user set for "previous sound"
 * and "next sound" (the keymap's sound.prev and sound.next), so a remap never leaves the hint naming a key that does
 * nothing. "Arrow keys move between covers. Enter loads. Comma and period change sounds from any screen."
 */
export function gridHint({ prev = 'Comma', next = 'Period' } = {}) {
  const a = keyWords(prev), b = keyWords(next);
  const keys = a && b ? `${firstUp(a)} and ${b} change sounds from any screen.`
    : a ? `${firstUp(a)} goes to the previous sound from any screen.` : b ? `${firstUp(b)} goes to the next sound from any screen.` : '';
  return ['Arrow keys move between covers. Enter loads.', keys].filter(Boolean).join(' ');
}
/** What I says on the grid (after "Sounds screen." and any job); match: the header's count while a search or tag is set (L3). */
export function gridWhere({ part, page = 0, pages = 1, entry = null, badge = null, spot = null, reason = null, match = null } = {}) {
  const p = PART_NAMES[part] || 'All';
  const parts = [`${p} sounds, page ${page + 1} of ${pages}.`];
  if (match) parts.push(matchLine(match));
  if (entry) parts.push(`Chosen: ${entry.name}${badge ? `, ${badge}` : ''}.`);
  if (spot?.kind === 'open') parts.push(`${OPEN_MINE} opens its own screen.`);
  else if (reason) parts.push(`${spot?.label || 'Load'} is hidden: ${reason}`);
  else if (spot) parts.push(`${spot.label} loads it, or press Enter on its cover.`);
  return parts.join(' ');
}

// ---- Load against the frame's spots (SPEC 3.4, 8.4) -----------------------------------------------------
/**
 * My sounds' frame in the window: #main's content box (views/mysounds.js fills it). main: #main's
 * rectangle { x, y, w, h }; pad: its padding { l, t, r, b } (22 / 26 px at the target sizes).
 */
export function frameBox(main, pad = { l: 26, t: 22, r: 26, b: 22 }) {
  if (!main) return null;
  return { x: main.x + pad.l, y: main.y + pad.t, w: Math.max(0, main.w - pad.l - pad.r), h: Math.max(0, main.h - pad.t - pad.b) };
}
/** A spot's rectangle in window pixels, for a frame at { x, y, w, h } in a window winW px wide. */
export const spotRect = (n, frame, winW) => {
  const s = frameLayout(frame.w, frame.h, winW).spots[n];
  return { x: frame.x + s.x, y: frame.y + s.y, w: s.w, h: s.h };
};
const overlaps = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0;
/**
 * The spots Load comes too near (names; none = []): Load's rectangle grown by `margin` on every side
 * overlaps that spot's rectangle in My sounds' frame (the same box on the same window).
 */
export function loadVsSpots(load, frame, winW, margin = 8) {
  if (!load || !(load.w > 0) || !(load.h > 0)) return ['no Load'];
  if (!frame || !(frame.w > 0) || !(frame.h > 0)) return ['no frame'];
  const grown = { x: load.x - margin, y: load.y - margin, w: load.w + 2 * margin, h: load.h + 2 * margin };
  return SPOT_NAMES.filter(n => overlaps(grown, spotRect(n, frame, winW)));
}

// ---- plain words (8.6) ----------------------------------------------------------------------------------
export const PLAIN_WORDS_RE = /\b(presets?|samples?|rungs?|latch|transcripts?)\b|\bSetup \d|INCEPTION check|Add sound screen/i;

/** A generated cover's one flat colour: the part's, except Lead's neutral grey on this page (SPEC 3.4). */
export const artColor = part => (part === 'lead' ? 'var(--lead-flat)' : `var(--${part || 'lead-flat'})`);
