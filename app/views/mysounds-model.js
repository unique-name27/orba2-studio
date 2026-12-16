// My sounds, one step at a time: the screen model (redesign spec §2 to §6, §8.1; My sounds SPEC 4). Pure: no
// DOM, no logging, no `.disabled`, no clock of its own (env.now), so every screen is tested in node.
// The view (views/mysounds.js) creates the 10 fixed spot buttons once and paints whatever screenFor()
// returns: which screen is up, every text on it and every press it offers are decided here. A press is
// { label, id?, args?, wz?, why?, gone?, aria? }: id is an engine action, wz a view-only action, why
// a refusal (null: allowed), gone (C1, SPEC 3.3) a press that cannot run now: the view hides it (space kept)
// and the screen says why; it is never shown dimmed.
// Rectangles come from frameLayout() only; a screen names a slot, never a rectangle.
import {
  RESUME_LABEL, connectResumeName, verifyLabel, TICK_STATEMENTS, SAFETY_LINE, RESTART_TEXT, KEEP_WAIT_TEXT, KEEP_WAIT_MS,
  LOAD_NO_ANSWER, RECOVERY_TEXT, STOP_TEXT, PARTIAL_TEXT, busyEscText, mbText, norm, UPDATE_HELP_TEXT, undecidedNow,
  draftRow, connectUnchecked, MAX_WAV_SECONDS, NO_ANSWER_PLUGGED, LIST_ORBA_LABEL, LISTING_TITLE, LISTING_TEXT,
  sendLabel, sendUsesIt, tryAgainLabel, FOUND_TEXT, FOUND_LATER_TEXT, NOT_FOUND_TEXT, MINE_NOTICE, FAILED_WHY_TEXT, KEEP_FAILED_TEXT, spaceUsed, TRASH_ON_ORBA_WHY,
  RESTARTED_LABEL, RESTART_DUE_TEXT, RESTART_STATE_TEXT, removeKeyText, timeUnreadText, draftParts, partRangeText,
  notTriedLine, firstFailedLine, heardPending, HEARD_WAIT_TEXT, firstGoneText, firstNoKeepText,
} from '../engines/addsound.js';
import { TOO_LONG } from '../audio.js';
import { STARTERS } from '../../core/starters.js';
import { OWN_PARTS, partOrBass } from '../../core/ownparts.js';

// The part of a sound (My sounds makes Bass, Lead and Chord sounds): every screen names the part of what it shows.
// A row or load record with no part is a Bass one (they were made before Lead and Chord sounds).
const partOf = x => partOrBass(x?.part);
const wordOf = p => OWN_PARTS[partOrBass(p)].word;
/** The name the Orba reports now for that part's sound ('' when none was read). */
const nameOfPart = (s, p) => String(s?.device?.state?.[OWN_PARTS[partOrBass(p)].nameKey] ?? '').trim();

const dropDot = t => String(t ?? '').trim().replace(/\.+$/, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
/** One sentence: spaces collapsed, a full stop added unless it ends in . ? ! or …. */
const sentence = t => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return !x ? '' : /[.?!…]$/.test(x) ? x : `${x}.`; };
const madeOn = iso => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
};

// =====================================================================================================
// Helpers moved here unchanged from the old view (it re-exports them; their tests stay as they are)
// =====================================================================================================

/** A button's name: its visible text without a trailing "…" (the key hint is not part of it). */
export const visibleName = text => String(text ?? '').replace(/\s+/g, ' ').trim().replace(/…$/, '').trim();
const vn = visibleName;

/**
 * @deprecated kept for its test; remove in the cleanup (the new view uses escapeFor and screenFor).
 * What Esc does on this screen now: 'stop' (Stop after this file, while sending), 'busy' (a job Esc
 * cannot stop: it only says so), 'name' (clear the name text), 'clear' (clear the chosen file) or
 * null. sideBusy: a looper take, replay or port map check (or a scene) runs; its own Esc handler
 * must keep Esc, so this screen pushes nothing but the send's Stop.
 */
export function escapeKind({ phase = 'idle', stopRequested = false, draftPhase = 'empty', nameFocused = false, nameText = '', sideBusy = false } = {}) {
  if (phase === 'sending' && !stopRequested) return 'stop';
  if (sideBusy) return null;
  if (phase && phase !== 'idle') return 'busy';
  if (nameFocused && nameText) return 'name';
  return draftPhase && draftPhase !== 'empty' ? 'clear' : null;
}

/** Hide (visibility) or show a button; a focused button that hides hands the focus to `fallback` first. */
export function showKeepingFocus(node, on, fallback, doc = globalThis.document) {
  if (!on && doc && doc.activeElement === node && fallback && fallback !== node) {
    try { fallback.focus({ preventScroll: true }); } catch { /* gone */ }
  }
  node.classList.toggle('as-gone', !on);
}

// Step 4 shows the next step after a stop in Send's place while the stop is latched (Check the Orba).
// Once the latch is clear, Finish sending <row> is in step 4's side slot and Send's place is Send again
// (a new sound can be sent). Put back and Keep live in step 5 only.
/** The recovery step's next press, when step 4 shows it in Send's place ({ id, args }), else null. */
export function step4Next(recovery) {
  const n = recovery?.next;
  if (!n?.id) return null;
  if (n.id === 'addsound.check') return { id: n.id, args: n.args || {} };
  return null;
}
/** The recovery step's Finish sending <row> press ({ id, args: { id } }) for step 4's side slot, else null. */
export function step4Side(recovery) {
  const n = recovery?.next;
  return n?.id === 'addsound.resume' && n.args?.id ? { id: n.id, args: { id: n.args.id } } : null;
}
/** The label of that press (rows: the My sounds rows, for Finish sending's title). */
export function step4NextLabel(next, rows = []) {
  if (!next) return '';
  if (next.id === 'addsound.check') return 'Check the Orba';
  if (next.id === 'addsound.resume') {
    const r = (rows || []).find(x => x.id === next.args?.id);
    if (!r) return RESUME_LABEL.stopped;
    return r.source === 'connect' ? `${connectResumeName(r.title)}…` : `Finish sending ${r.title}…`;
  }
  return '';
}
/**
 * @deprecated kept for its test; remove in the cleanup (the new view uses screenFor).
 * The block under steps 4 and 5: 'recovery' (the steps after a stop), 'progress' (a running job,
 * across both) or 'split' (step 4's text | step 5's text). A check run while latched keeps the steps
 * on screen. Once the latch is clear (the next press is no longer Check the Orba), the steps stay only
 * until another job's result is there to read, or a load waits for Keep or Put back (undecided): then
 * steps 4 and 5 say those, and the stopped sound's Finish press waits in step 4's side slot (T).
 */
export function outMode(job = {}, recovery = null, { undecided = false } = {}) {
  const running = !!job.phase && job.phase !== 'idle';
  if (recovery && (!running || (job.phase === 'checking' && job.kind === 'check'))) {
    const latched = recovery.next?.id === 'addsound.check';
    if (latched || running || (!undecided && (!job.kind || job.kind === 'check'))) return 'recovery';
  }
  if (running) return 'progress';
  return 'split';
}
/**
 * Step 5's text while a new sound is undecided and the in-app put back cannot run (the stock sound of its part
 * is shown instead). why is that put back's reason; its own "use the stock Bass" ending is left out,
 * because this text ends with it (J). The part is the load's (ll.part; none: Bass).
 */
export function stockStep5Text(ll = {}, why = '', { lead = true, keep = true } = {}) {
  const w = wordOf(ll?.part);
  const reason = dropDot(String(why || '').replace(/\s*(Or use|Use) the stock (Bass|Lead|Chord) (now|instead)\.$/, ''));
  const back = !ll.bassBefore ? `The old ${w} is not known.` : reason ? `Putting ${ll.bassBefore} back cannot run now: ${reason}.` : `Putting ${ll.bassBefore} back cannot run now.`;
  // lead: false leaves out the first sentence where the title says it (DECIDE: "X is your Bass now"). keep: false, a
  // first sound of a part that was not answered Yes (never kept): only the stock sound is named.
  return `${lead ? `${ll.title} is your ${w} sound now. ` : ''}${back} ${keep ? `Use the stock ${w}, or keep ${ll.title}.` : `Use the stock ${w} now.`}`;
}
/** The My sounds row button for the chosen row: what it runs and says, by the row's state. */
export function rowAction(row) {
  if (!row) return { id: 'addsound.resume', label: RESUME_LABEL.stopped };
  const k = row.stateKey;
  if (k === 'onorba' || k === 'bass' || k === 'failed' || k === 'failedbass') return { id: 'addsound.verify', label: verifyLabel(row.title) };
  if (row.source === 'connect') return { id: 'addsound.resume', label: `${connectResumeName(row.title)}…` };
  // P3 fixes 2 (F1; round 2, N3): a found row's press is Check, as SOUND's Main; Send is not offered while found.
  if (k === 'pc' && row.found) return { id: 'addsound.verify', label: verifyLabel(row.title) };
  if (k === 'pc') return { id: 'addsound.resume', label: sendLabel(row.title) };
  return { id: 'addsound.resume', label: RESUME_LABEL.stopped };
}

// =====================================================================================================
// The page's layout (§2): rectangles in CSS px, frame-relative. The source of truth for the view's placing.
// =====================================================================================================

const rect = (x, y, w, h) => Object.freeze({ x, y, w, h });
/**
 * The page (2026-12-08: My sounds in the Sounds page's look). Sizes in CSS px. A header row (My sounds,
 * the kicker, then the bar spots on the right); under it a left column (the pager row, the cover tiles,
 * the hint) and the details panel on the right (title, text, extras; the answers, Alt and Main at its
 * bottom, so Main is always at the bottom right). frameLayout() turns a frame size into rectangles.
 */
export const LAYOUT = Object.freeze({
  headH: 64, gap: 12, colGap: 18, rowH: 64, mainH: 72, actGap: 8, barGap: 8,
  panelW: 340, panelWNarrow: 300, wideAt: 1300,
  // The bar spots' widths, by frame width: wide (1000 px and up), narrow (under it: the header keeps room for
  // My sounds and the kicker; Save a problem report… takes two lines).
  bar: Object.freeze({
    wide: Object.freeze({ sounds: 150, report: 232, help: 104, where: 168 }),
    narrow: Object.freeze({ sounds: 120, report: 150, help: 90, where: 140 }),
  }),
  prevW: 176, nextW: 150, backW: 176,
  tileGap: 12, tileText: 52, tileMin: 88, maxCols: 6, maxRows: 2, hintH: 24,
  // The smallest frame (the app's smallest window at 100 % gives about 698 x 399): below it (a bigger Screen
  // size) #main scrolls, so the bottom rows never climb into the header row.
  minW: 680, minH: 390,
});
/** The 10 persistent spot buttons, made once in mount(); frameLayout() gives each its one rectangle. */
export const SPOT_NAMES = Object.freeze(['stop', 'ans0', 'ans1', 'alt', 'main', 'back', 'sounds', 'help', 'report', 'where']);
/** At most this many cover tiles a page (6 x 2, as the Sounds grid). */
export const PAGE_MAX = 12;
/**
 * The rectangles of a frame of W x H px (the frame fills #main's content box; winW: the window's width,
 * for the panel's width). chips: the FILES places' rows over the tiles (0, 1 or 2), so the tiles start lower.
 * -> { W, H, P, left, top, spots: { name: rect }, areas: { name: rect }, cells: [rect], cols, rows, pageSize }.
 * Every spot is the same rectangle on every screen of one frame size (only the tiles move, with chips).
 */
export function frameLayout(W, H, winW = 1360, chips = 0) {
  const L = LAYOUT;
  const w = Math.max(L.minW, Math.floor(W) || 0), hgt = Math.max(L.minH, Math.floor(H) || 0);
  const P = winW >= L.wideAt ? L.panelW : L.panelWNarrow;
  const left = Math.max(0, w - P - L.colGap), px = w - P, top = L.headH + L.gap;
  const bar = w >= 1000 ? L.bar.wide : L.bar.narrow;
  const spots = {};
  let x = w;
  for (const n of ['where', 'help', 'report', 'sounds']) { x -= bar[n]; spots[n] = rect(x, 0, bar[n], L.headH); x -= L.barGap; }
  const headW = Math.max(0, x + L.barGap - L.gap);
  // The pager row: Previous page, the page line, Next page, Back (where the grid has My sounds).
  const wide = left >= L.prevW + L.nextW + L.backW + 3 * L.gap + 120;
  const third = Math.max(0, Math.floor((left - 2 * L.gap) / 3));
  const prevW = wide ? L.prevW : third, nextW = wide ? L.nextW : third, backW = wide ? L.backW : third;
  spots.back = rect(left - backW, top, backW, L.rowH);
  const mainY = hgt - L.mainH, altY = mainY - L.actGap - L.rowH, ansY = altY - L.actGap - L.rowH;
  const half = Math.floor((P - L.actGap) / 2);
  spots.main = rect(px, mainY, P, L.mainH);
  spots.alt = rect(px, altY, P, L.rowH);
  spots.ans0 = rect(px, ansY, half, L.rowH);
  spots.ans1 = rect(px + P - half, ansY, half, L.rowH);
  // Stop after this file: Alt's rectangle (no screen shows both), never where an answer goes.
  spots.stop = rect(px, altY, P, L.rowH);
  const infoX = prevW + nextW + 2 * L.gap;
  // The page line: between the arrows; in a narrow column (no room there) it is the column's foot, in the hint's place.
  const foot = rect(0, Math.max(0, hgt - L.hintH), left, L.hintH);
  const areas = {
    head: rect(0, 0, headW, L.headH),
    prev: rect(0, top, prevW, L.rowH),
    next: rect(prevW + L.gap, top, nextW, L.rowH),
    info: wide ? rect(infoX, top, Math.max(0, left - backW - L.gap - infoX), L.rowH) : foot,
    panel: rect(px, top, P, Math.max(0, ansY - L.gap - top)),
    // A card with no answers: the panel reaches down to Alt's row (panelFor()).
    panelTall: rect(px, top, P, Math.max(0, altY - L.gap - top)),
    hint: wide ? foot : rect(0, foot.y, 0, L.hintH),
  };
  const chipRows = Math.max(0, Math.min(2, chips | 0));
  const chipsH = chipRows ? chipRows * L.rowH + (chipRows - 1) * L.actGap : 0;
  areas.filters = rect(0, top + L.rowH + L.gap, left, chipsH);
  const gy = top + L.rowH + L.gap + (chipsH ? chipsH + L.gap : 0);
  const gh = Math.max(0, hgt - L.hintH - L.gap - gy);
  areas.tiles = rect(0, gy, left, gh);
  const cols = clamp(Math.floor((left + L.tileGap) / (L.tileMin + L.tileGap)), 1, L.maxCols);
  const tw = Math.floor((left - (cols - 1) * L.tileGap) / cols), full = tw + L.tileText;
  const rows = clamp(Math.floor((gh + L.tileGap) / (full + L.tileGap)), 1, L.maxRows);
  // A window too short for one whole tile: the tiles keep their width and their name, the cover gets shorter.
  const th = rows === 1 ? Math.min(full, Math.max(L.tileText + 8, gh)) : full;
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push(rect(c * (tw + L.tileGap), gy + r * (th + L.tileGap), tw, th));
  // The list's message: over the tiles while looking; beside the first tile when the folder is empty.
  areas.listMsg = rect(0, gy, left, Math.min(gh, th));
  areas.emptyMsg = rect(Math.min(left, tw + L.tileGap), gy, Math.max(0, left - tw - L.tileGap), Math.min(gh, th));
  return { W: w, H: hgt, P, left, top, spots, areas, cells, cols, rows, wide, pageSize: Math.min(PAGE_MAX, cols * rows) };
}
/**
 * The panel's rectangle for a screen: down to Alt's row when the card has no answers (the answer row would
 * be an empty gap), else ending above the answers. On Help that is only its text: its topic buttons are the
 * pager row's, so nothing to press sits where DECIDE's answer goes (the shot hook checks it).
 */
export const panelFor = (L, sc) => (sc && !sc.ans0 && !sc.ans1 ? L.areas.panelTall : L.areas.panel);
/** The two answer spots: never the automatic focus, never what Enter on the frame presses. */
export const ANSWER_SPOTS = Object.freeze(['ans0', 'ans1']);
/**
 * Spots whose meaning changes with the screen: the arm guard covers them (plus extras and cells). Back
 * is one of them: where it goes changes with the screen, so a double click never goes back two levels.
 */
export const ARMED_SPOTS = Object.freeze(['main', 'alt', 'ans0', 'ans1', 'back']);
/** Extras whose meaning never changes (Help's topic paging): the arm guard leaves them out. */
export const UNARMED_EXTRAS = Object.freeze(['helpPrev', 'helpNext']);
/** The bar spots: a refused one is hidden, never dimmed (as every press is since C1, SPEC 3.3). */
export const BAR_SPOTS = Object.freeze(['back', 'sounds', 'help', 'report', 'where']);
/**
 * The slots a screen names for its extras (never a rectangle): the view puts them in the panel, at its bottom,
 * above the answers. The tiles, the pager and the messages get their rectangles from frameLayout().
 */
export const EXTRA_SLOT_NAMES = Object.freeze(['edInput', 'edLower', 'edHigher', 'edDetected', 'sendEdit', 'helpPrev', 'helpNext']);
/** Presses on the screen's own spots are dropped this long after the screen changed (§2.6). */
export const SCREEN_ARM_MS = 700;
/** Actions whose refusal depends on the button's own row (eng.whyNot(id, args)). */
export const OWN_ARGS = new Set(['addsound.resume', 'addsound.load', 'addsound.verify', 'addsound.tryAgain', 'addsound.remove', 'addsound.finishRemove', 'addsound.listSound']);
/**
 * Every action that changes the Orba. Each one opens the engine's own confirm first (HEARD's No: the confirm of the way
 * back it runs, Put back or the stock sound).
 */
export const CONFIRMED_IDS = Object.freeze(['addsound.send', 'addsound.resume', 'addsound.load', 'addsound.tryAgain', 'addsound.putBack', 'addsound.stockNow', 'addsound.keep', 'addsound.remove', 'addsound.finishRemove', 'addsound.heardNo']);
/**
 * Presses that change nothing on the Orba but still ask first (SPEC 4.3): their run holds the Orba's port. Each one's
 * engine function calls confirmHere( (the same source scan as CONFIRMED_IDS).
 */
export const OWN_CONFIRM_IDS = Object.freeze(['addsound.listOrba', 'addsound.listSound']);
/** The screens with the fixed "Save a problem report…" spot (the R cards of §4). */
export const REPORT_SCREENS = Object.freeze(['heard', 'decide', 'soundfailed', 'finish', 'orbawait', 'stop', 'help']);
const REPORT_ON = new Set(REPORT_SCREENS);
const BAR = Object.freeze({ back: 'Back', sounds: 'My sounds', help: 'Help', report: 'Save a problem report…', where: 'Where am I?' });

const act = (label, id, args = null, o = {}) => ({ label, id, ...(args ? { args } : {}), ...o });
const wz = (label, name, args = null, o = {}) => ({ label, wz: name, ...(args ? { args } : {}), ...o });
const backTo = place => wz(BAR.back, 'place', { place });

// =====================================================================================================
// Facts line (§3.2): the short words of the automatic checks that passed
// =====================================================================================================

/** The checklist kind of a press (NEEDS_FOR / TICK_NEEDS keys). */
const KIND_OF = Object.freeze({
  'addsound.send': 'send', 'addsound.resume': 'resume', 'addsound.load': 'load', 'addsound.tryAgain': 'load', 'addsound.verify': 'verify', 'addsound.listOrba': 'list',
  'addsound.putBack': 'putBack', 'addsound.stockNow': 'putBack',
  'addsound.remove': 'remove', 'addsound.finishRemove': 'remove', 'addsound.listSound': 'list',
});
export const kindOf = id => KIND_OF[id] || null;

// =====================================================================================================
// Help topics (§6.1)
// =====================================================================================================

// The engine's notes and Hz for the draft's part now (before a part is chosen: any part's, F#0 to F6).
const rangeOf = env => (typeof env?.rangeText === 'function' ? env.rangeText() : env?.rangeText) || '';
const hzOf = env => (typeof env?.rangeHz === 'function' ? env.rangeHz() : env?.rangeHz) || '';
// "from F#0 to F6 (about 23 to 1440 Hz)" when the range is known; without it, the windows in plain words.
const rangeLine = env => {
  const rg = String(rangeOf(env)).trim(), hz = String(hzOf(env)).trim();
  return /\S to \S/.test(rg) ? `The note must be from ${rg}${hz ? ` (${hz})` : ''}.` : 'The note must be from about 23 to 1440 Hz. For a Bass sound, up to about 180 Hz.';
};
const topic = (key, title, text) => Object.freeze({ key, title, text });
/**
 * A where line said on Help: its "Press Enter for X." / "Press Enter to Y." become "Press Enter to go back, then
 * press Enter again for X.". Esc on Help only closes Help (J1), so a job's "Press Esc to stop after this file."
 * names the Stop spot instead, which Help keeps above the big button while a sound is sent.
 */
export const onHelp = line => String(line || '').replace(/\bPress Enter (for|to) /g, 'Press Enter to go back, then press Enter again $1 ')
  .replace(/\bPress Esc to stop after this file\./g, 'To stop after this file, press Stop after this file, above the big button.')
  .replace(/\bEsc stops it after the file it is on\./g, 'Stop after this file stops it after the file it is on.');
/** P5 (SPEC 4.7): Help topic 11, "Removing a sound". */
export const REMOVE_HELP_TEXT = 'Open one of your sounds in My sounds and press Remove from my Orba…, then Remove. The app checks first that no song, saved slot or other sound uses it, and removes nothing if one does. A sound that is your Bass, Lead or Chord now cannot be removed: pick another one for that part first. The copy on this PC stays in My sounds, so you can send it again later.';
/**
 * The 11 Help topics (10 in part 1; P5 adds 'remove'), in order. text({ s, env, behind }) -> the topic's text; behind is the screen
 * behind Help (the 'now' topic says its where line).
 */
export const HELP_TOPICS = Object.freeze([
  topic('now', 'What to do now', ({ s, env, behind }) => {
    // The screen behind, without "Simulated Orba." (Help's own kicker row and where line say that once).
    // Its "Press Enter for X" is said as it is true on Help: Enter here goes back first (G4).
    return behind ? onHelp(where({ ...behind, mock: false }, s, { ...env, flags: { ...(env?.flags || {}), mock: false } })) : '';
  }),
  // Part-neutral (the part is chosen after the file): the range is the chosen part's, or any part's before that.
  topic('pick', 'What sound to pick', ({ env }) => `Pick one clear note that rings for 1 to 5 seconds: a bass or synth note, a plucked string, a hum or a sung note. Not a song, a drum loop, chords or talking. ${rangeLine(env)} Each sound is made for one part: Bass, Lead or Chord. WAV works best. Silence at the start and end is cut, and at most 20 seconds is used. Not sure? Try a starter sound.`),
  topic('checks', 'Checks before a change', ({ s }) => {
    const cl = s?.addSound?.checklist || {};
    const lines = (cl.auto || []).map(it => `${it.label}: ${it.ok ? 'yes' : 'no'}. ${it.detail || ''}`.trim());
    const st = cl.tick?.statements?.length === TICK_STATEMENTS.length ? cl.tick.statements : TICK_STATEMENTS;
    return [...lines, `The first send, load or remove each time asks you about these four: ${st.map((t, i) => `${i + 1}. ${t}`).join(' ')}`].join('\n');
  }),
  // P5 (SPEC 4.7, 6.7 C5): "or remove".
  topic('stop', 'If a send, load or remove stops early', () => 'Keep the Orba plugged in and wait 10 seconds. Then press Check the Orba. Unplug the USB cable only when the app asks you to. When the check has passed, press Finish sending: files already on the Orba are checked, not sent again. After a remove, press List what is left: it only reads.'),
  topic('restart', 'If the Orba keeps restarting', () => 'This can happen after a new sound is loaded. Let each restart finish, and do not load that sound again. To switch the Orba off, hold Volume down and Power together for 15 seconds. No fix is known for an Orba that keeps restarting. The copies on this PC (the Orba backup, the Artiphon folder and My sounds) cannot repair it. Press Save a problem report at the top right.'),
  topic('update', 'After an Orba update', () => UPDATE_HELP_TEXT),
  topic('space', 'Space on your Orba', () => 'Your sounds may use at most 200 MB on your Orba. This counts every sound of yours that is on it: the ones this app sent, a send that stopped part way, and sounds made in Artiphon Connect that were checked there. Only a sound with no files on your Orba can go to the Recycle Bin. Removing a sound from your Orba frees its space.'),
  // P5 (SPEC 4.7): the 11th topic, next to the space it frees. The order, what is checked, the restart rule, and
  // that the PC copy stays.
  topic('remove', 'Removing a sound', () => REMOVE_HELP_TEXT),
  topic('backups', 'What is on this PC', ({ s }) => {
    const a = s?.addSound || {};
    const bk = a.checklist?.backup;
    const when = bk?.completedAt ? new Date(bk.completedAt) : null;
    const bkText = !bk ? 'No complete backup of your Orba was found on this PC. To make one, close this app, then open Back up my Orba in the app folder, next to Orba 2 Studio.exe (it only reads the Orba).' : bk.simulated ? 'The simulated Orba needs no backup.'
      : `The Orba backup on this PC is from ${when && !Number.isNaN(when.getTime()) ? when.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : 'an earlier day'}.`;
    // INCEPTION was only the test (P1 check): the Artiphon folder is named for every sound made in Artiphon Connect.
    const conn = (a.mySounds || []).filter(x => x.source === 'connect').length;
    const connText = conn ? `${plural(conn, 'sound')} made in Artiphon Connect ${conn === 1 ? 'is' : 'are'} in the Artiphon folder on this PC.` : '';
    return [bkText, connText, 'Every sound made here is kept in My sounds (Open the folder shows it). None of these can repair an Orba that keeps restarting.'].filter(Boolean).join(' ');
  }),
  topic('report', 'Problem report', () => 'Save a problem report puts the app’s recent log, the Orba’s mode changes, the state of the last transfer, the details of your sounds (not the names of your audio files), what this app knows of your Orba and the checks before a change into a new folder on this PC. The app adds its newest 3 transfer records, which hold parts of the sound data and the names of files on the Orba. Nothing is uploaded.'),
  topic('keys', 'Keys and buttons', () => 'Key A opens My sounds. Enter presses the big button at the bottom right. Esc goes back, or stops a send. On Help, Esc only closes Help. I, or Where am I?, says where you are and what comes next. Stop after this file is above the big button while a sound is sent, also on Help. Space is the looper key.'),
]);
const TOPIC_KEYS = new Set(HELP_TOPICS.map(t => t.key));
const validTopic = k => (TOPIC_KEYS.has(k) ? k : null);

/** The Help topic a screen opens Help at (§6.1, "Topic per screen"). */
export function helpTopicFor(screen = {}, s = {}) {
  const k = screen?.key || '', id = screen?.id || '';
  if (k === 'stop-restart' || id === 'soundfailed') return validTopic(s?.addSound?.helpSection) || 'restart';
  if (id === 'stop') return 'stop';
  if (id === 'files' || id === 'part' || id === 'edit' || id === 'send') return 'pick';
  if (k === 'orbawait-space') return 'space';
  // The `orba` item: Help's "After an Orba update" says why the listing comes first.
  if (k === 'orbawait-orba') return 'update';
  // P5: the remove screens, and the `listed` item (a listing in this app run, which only a remove needs).
  if (k === 'orbawait-listed' || REMOVE_IDS.has(id)) return 'remove';
  if (id === 'orbawait') return 'checks';
  return 'now';
}
/** A topic's text for the state now (the 'now' topic describes the screen behind Help). */
// The places Help can be opened from. Back and "Back to X" on Help go back there, so Help never closes My
// sounds, one sound, the file list, the part or the name screen (§1.8); any other place is the flow.
const HELP_FROM = new Set(['flow', 'files', 'part', 'edit', 'sounds', 'sound', 'remove']);
/** P5: the screens of the remove place (REMOVE, REMOVED, REFUSED). */
const REMOVE_IDS = new Set(['remove', 'removed', 'refused']);
/** The place Help goes back to (V.helpFrom, set by the view when Help opens), else 'flow'. */
export const helpFrom = V => (HELP_FROM.has(V?.helpFrom) ? V.helpFrom : 'flow');
export function helpText(key, s = {}, V = {}, env = {}) {
  const t = HELP_TOPICS.find(x => x.key === key) || HELP_TOPICS[0];
  const behind = t.key === 'now' ? screenFor(s, { ...V, place: helpFrom(V) }, env) : null;
  return t.text({ s, env, behind });
}

// =====================================================================================================
// Choosing a file inside the app (§5): filters and rows
// =====================================================================================================

export const FILTERS = Object.freeze([
  Object.freeze({ key: 'starter', label: 'Starter sounds' }),
  Object.freeze({ key: 'toadd', label: 'Sounds to add' }),
  Object.freeze({ key: 'downloads', label: 'Downloads' }),
  Object.freeze({ key: 'documents', label: 'Documents' }),
  Object.freeze({ key: 'music', label: 'Music' }),
  Object.freeze({ key: 'desktop', label: 'Desktop' }),
]);
const FILTER_LABEL = Object.freeze(Object.fromEntries(FILTERS.map(f => [f.key, f.label])));
export const FILES_PAGE = 4;
/** The files a page shows: the tiles that fit (V.pageSize, set by the view), else FILES_PAGE. */
export const filesPageSize = V => clamp(Math.floor(Number(V?.pageSize)) || FILES_PAGE, 1, PAGE_MAX);
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteOf = m => `${NOTES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
const dayOf = ms => { const t = new Date(Number(ms)); return Number.isFinite(Number(ms)) && !Number.isNaN(t.getTime()) ? t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''; };
/** A file's length: "1.4 s" under a minute, "12 min" from 60 s on (G4). */
export const durText = sec => { const n = Number(sec); return !Number.isFinite(n) ? '' : n >= 60 ? `${Math.round(n / 60)} min` : `${n.toFixed(1)} s`; };
/** Sort groups: WAVs of 20 s or less, then other files, then long files (over 60 s). */
const fileGroup = f => (f.ext === 'wav' && f.seconds != null && f.seconds <= 20 ? 0 : f.seconds != null && f.seconds > 60 ? 2 : 1);
/**
 * A row's key in V.tried (the problem a press on it gave this app session). A folder row's token is new
 * on every listing, so the key is what the row shows (folder, name, type, size, date): a file tried once
 * keeps its problem after the folder is listed again, until the file itself changes.
 */
export const fileKey = f => (!f ? '' : f.starter ? `starter:${f.starter}` : [f.where, f.name, f.ext, f.size, f.mtimeMs].join('|'));
/**
 * A row's problem in V.tried: { text, kind }. kind says where it came from, never its words: 'read' (the
 * file could not be read: busy, locked, only in the cloud, a timeout) can go away on a retry; every kind
 * the engine gives a file it read (empty, tooBig, tooLong, notAudio, sound) cannot (H2). A plain string
 * (an older record) is its text, of no known kind.
 */
export const triedText = t => (t == null ? null : typeof t === 'string' ? t : t.text || null);
const RETRY_KINDS = new Set(['read']);
export const canRetry = t => !!t && typeof t === 'object' && RETRY_KINDS.has(t.kind);
/**
 * J2: the main process's code for a row it no longer lists ('notListed': the token is from an older listing)
 * or a file that is not there any more ('gone'): listing the folder again helps, a retry of the row does not.
 * Main is "Look again" then. Its type and size refusals ('type', 'size') are lasting, as the engine's kinds are.
 */
const RELIST_KINDS = new Set(['notListed', 'gone']);
export const needsRelist = t => !!t && typeof t === 'object' && RELIST_KINDS.has(t.kind);
/** A problem that neither a retry nor a new listing fixes: the mark and Main move on (H2). */
export const lastingProblem = t => !!t && !canRetry(t) && !needsRelist(t);
/**
 * J3: a row whose listed length is already over the app's limit (the engine refuses a file over 10 minutes):
 * its problem is known before it is read, so the row shows it and never gets the mark or Main. The real list
 * leaves such a WAV out; another file's length is only known once it is read.
 */
export const listedProblem = f => (f && f.seconds != null && Number(f.seconds) > MAX_WAV_SECONDS ? { text: TOO_LONG, kind: 'tooLong' } : null);
/**
 * The plain words of an error from the main process: Electron puts "Error invoking remote method
 * '<channel>': Error: " in front. A message that names a path (or is empty) gives `fallback` instead.
 */
export function ipcMessage(e, fallback) {
  const bare = String(e?.message ?? e ?? '').replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '').trim();
  return !bare || /\\|[A-Za-z]:\/|['"`]\//.test(bare) ? fallback : bare.slice(0, 200);
}

/**
 * The rows of a filter, sorted (§5.2): { rows: [{ token, name, where, ext, seconds, size, line2, starter? }],
 * looking, skippedBig, truncated, error }. V.listing[key] is what the view got for that folder ({ looking:
 * true } while it asks; { error } when the folder could not be read); the starter sounds are made in the
 * renderer, so nothing is read for them.
 */
export function fileRows(V = {}, key = V.filter || 'starter') {
  if (key === 'starter') {
    return {
      rows: STARTERS.map(x => ({ token: `starter:${x.id}`, starter: x.id, name: x.name, stem: x.stem, ext: 'wav', where: 'Made by the app', seconds: x.seconds,
        size: null, mtimeMs: null, line2: `Made by the app · note ${noteOf(x.midi)} · ${x.seconds} s` })),
      looking: false, skippedBig: 0, truncated: false, error: null,
    };
  }
  const l = V.listing?.[key];
  if (!l || l.looking) return { rows: [], looking: true, skippedBig: 0, truncated: false, error: null };
  // Line 2 names the place inside the chosen folder ("In orba"; "In Downloads" for a file right in it): the
  // chosen folder is in the kicker, and the whole place ("Documents › orba") would not fit a cell's width.
  // The accessible name and Where am I? say the whole place.
  const root = FILTER_LABEL[key] || '';
  const inside = w => (root && String(w).startsWith(`${root} › `) ? String(w).slice(root.length + 3) : String(w || root));
  const rows = [...(l.files || [])]
    .sort((a, b) => fileGroup(a) - fileGroup(b) || (Number(b.mtimeMs) || 0) - (Number(a.mtimeMs) || 0))
    .map(f => ({ ...f, line2: [`In ${inside(f.where)}`, f.seconds != null ? durText(f.seconds) : '', mbText(f.size), dayOf(f.mtimeMs)].filter(Boolean).join(' · ')
      + (f.ext === 'wav' && f.seconds > 60 ? ' · long' : '') }));
  return { rows, looking: false, skippedBig: Number(l.skippedBig) || 0, truncated: !!l.truncated, error: l.error ? String(l.error) : null };
}

/**
 * Arrow keys in the grid of cover tiles (FILES and SOUNDS), cols wide and size tiles a page (2 x 2 by
 * default): -> { idx, page } or null (nothing to do). Down on the bottom row goes to the next page (same
 * column, top row), Up on the top row to the previous one (same column, bottom row). Never PageUp,
 * PageDown, Home, End (reserved for the user's tools) or Space (the looper key).
 */
export function gridMove(idx, key, { count = 4, page = 0, pages = 1, cols = 2, size = 4 } = {}) {
  const i = idx | 0, c = Math.max(1, cols | 0), col = i % c;
  const full = Math.max(c, Math.ceil(Math.max(size | 0, count | 0) / c) * c);
  if (key === 'ArrowRight') return col < c - 1 && i + 1 < count ? { idx: i + 1, page } : null;
  if (key === 'ArrowLeft') return col > 0 ? { idx: i - 1, page } : null;
  if (key === 'ArrowDown') {
    if (i + c < count) return { idx: i + c, page };
    return i + c >= full && page < pages - 1 ? { idx: col, page: page + 1 } : null;
  }
  if (key === 'ArrowUp') {
    if (i >= c) return { idx: i - c, page };
    return page > 0 && pages > 1 ? { idx: full - c + col, page: page - 1 } : null;
  }
  return null;
}

/**
 * What a press runs, in order: Use, Check and Send / Finish sending of a row that is not the chosen one
 * choose it first (addsound.select), so the engine's enabled rule holds (§2.6). -> [{ id, args }].
 */
export function pressPlan(b, selected = null) {
  if (!b?.id) return [];
  const out = [];
  if (OWN_ARGS.has(b.id) && b.args?.id && selected !== b.args.id) out.push({ id: 'addsound.select', args: { id: b.args.id } });
  out.push({ id: b.id, args: b.args || {} });
  return out;
}

// =====================================================================================================
// Kickers and step boxes
// =====================================================================================================

// A new sound in 4 steps: 1 FILES, 2 PART, 3 SEND or EDIT, 4 USE (and DECIDE, the DONE screens).
const NEW_STEPS = ['Pick', 'Part', 'Send', 'Use'];
const BOX_WORD = { done: 'done', now: 'now', bad: 'did not work', '': 'not yet' };
const newKicker = (n, last = 'now') => ({
  kicker: `New sound ${n} of ${NEW_STEPS.length}`,
  steps: NEW_STEPS.map((w, i) => { const cls = i < n - 1 ? 'done' : i === n - 1 ? last : ''; return { cls, sr: `${w}: ${BOX_WORD[cls]}` }; }),
});
const plainKicker = kicker => ({ kicker, steps: null });
const words = t => String(t ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** text without its sentences that only say `same` again (a title): "Sound saved. You can…" -> "You can…". */
export const dropSentence = (text, same) => String(text ?? '').split(/(?<=[.?!])\s+/).filter(x => x && words(x) !== words(same)).join(' ').trim();

/** A step after a stop, on a line of its own: the engine's leading "Then" goes ("Then press X." -> "Press X."). */
export const stepLine = t => String(t ?? '').replace(/^Then (\w)/, (_, ch) => ch.toUpperCase());


// =====================================================================================================
// Screen cards (§4). Each returns a raw card; finish() adds the bar, the defaults and every refusal.
// =====================================================================================================

// env.now: the time now (ms, the clock of lastLoad.at and latch.endedAt), a number or a function. The
// view passes it; only a caller that passes neither gets the wall clock.
const nowOf = env => { const n = typeof env?.now === 'function' ? env.now() : env?.now; return Number.isFinite(n) ? n : Date.now(); };
function ctxOf(s, V, env) {
  const A = s?.addSound || {}, d = A.draft || {};
  const row = draftRow(A, d.nameStem);
  // The new sound's part: the one chosen on PART, else (a name that is one of My sounds) that sound's own.
  const part = typeof d.part === 'string' && Object.hasOwn(OWN_PARTS, d.part) ? d.part : partOf(row);
  return {
    s: s || {}, V: V || {}, env: env || {}, A, j: A.job || {}, d, dev: s?.device || {}, ll: A.lastLoad || null, rec: A.recovery || null,
    row, now: nowOf(env), part,
    /** The name of that part's sound now, or "your Bass sound" when none was read. */
    nameNow: p => nameOfPart(s, p) || `your ${wordOf(p)} sound`,
  };
}

function NOSTART() {
  return { id: 'nostart', key: 'nostart', ...plainKicker('My sounds'), title: 'My sounds did not start', text: 'See Diagnostics.', nospots: true };
}

// ---- 4.2 adding a sound ---------------------------------------------------------------------------
// Part-neutral: the part is chosen on the next screen (PART).
const FILE_HINT = 'Pick one clear note that rings for 1 to 5 seconds. Not songs, drums or talking.';
const READING = 'Reading the file…';
function FILES(c) {
  const { V, d } = c;
  const key = FILTER_LABEL[V.filter] ? V.filter : 'starter';
  const label = FILTER_LABEL[key];
  const { rows, looking, skippedBig, error } = fileRows(V, key);
  const size = filesPageSize(V);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = clamp(V.page | 0, 0, pages - 1);
  const on = rows.slice(page * size, page * size + size);
  const fi = clamp(V.focusIdx | 0, 0, Math.max(0, on.length - 1));
  const focused = on[fi] || null;
  const reading = d.phase === 'reading' || !!V.reading;
  const empty = !looking && !rows.length;
  const key2 = reading ? 'files-reading' : looking ? 'files-looking' : empty ? 'files-empty' : 'files';
  // A row's problem: the one a press on it gave this app session, else one its listed length shows (J3).
  const triedOf = f => (f ? V.tried?.[fileKey(f)] || listedProblem(f) : null);
  const problemOf = f => triedText(triedOf(f));
  // H2: the row Main uses. The focused row, unless its problem will not go away on a retry or a new listing
  // (too long, too short, not audio, too big, not a sound file): then the next row on this page with no known
  // problem, and none when every other row has one. The row being read is the one Main waits for.
  const readAt = V.reading ? on.findIndex(f => f.token === V.reading) : -1;
  let use = fi;
  if (readAt >= 0) use = readAt;
  else if (focused && lastingProblem(triedOf(focused))) {
    use = -1;
    for (let n = 1; n < on.length; n++) { const i = (fi + n) % on.length; if (!triedOf(on[i])) { use = i; break; } }
  }
  const useRow = use >= 0 ? on[use] || null : null;
  const retry = !!useRow && canRetry(triedOf(useRow));
  // J2: the row is no longer in the main process's list (or not there at all): Main lists the folder again.
  const relist = !!useRow && needsRelist(triedOf(useRow)) && key !== 'starter';
  const cells = Array.from({ length: size }, (_, i) => {
    const f = on[i];
    if (!f) return null;
    const tried = problemOf(f);
    // current: the row Main uses (F3): the view marks it (a thick border, aria-current), also while the
    // focus is on Main or a filter, and while its file is read. focused: the row the keyboard is on.
    // A row's problem is its line 2 (in two lines, so a long one is not cut) and part of its name for a screen reader.
    // The accessible name says what the row shows: its place ("made by the app" for a starter), then line 2's
    // facts (note, length, size, date), then the problem it gave.
    const facts2 = String(f.line2 || '').split(' · ').slice(1).join(', ');
    const aria = `${f.name}, ${f.starter ? 'made by the app' : `in ${f.where}`}${facts2 ? `, ${facts2}` : ''}${tried ? `. ${sentence(tried)}` : ''}`;
    return { label: f.name, sub: V.reading === f.token ? 'Reading…' : tried || f.line2, cls: tried ? 'warn' : '', aria,
      wz: 'useRow', args: { token: f.token }, why: reading ? READING : null, focused: i === fi, current: i === use };
  });
  // The empty folder's one cell: in the Tab order (focused), so the keyboard reaches it.
  if (empty) cells[0] = wz('Open the Sounds to add folder', 'openToAdd', null, { sub: 'Documents › Orba 2 Studio', aria: 'Open the Sounds to add folder', why: reading ? READING : null, focused: true });
  const dropErr = d.phase === 'error' && !V.fromList;
  // The file being read: a row of the list, else the one dropped on the screen.
  const readName = !reading ? '' : rows.find(r => r.token === V.reading)?.name || d.source?.name || '';
  // C1: while a file is read the cells are hidden, and the message over them says which file (SPEC 4.4).
  const readMsg = reading ? (readName ? `Reading ${readName}…` : READING) : '';
  const emptyText = empty ? `${error ? sentence(error) : `No sound files were found in ${label}.`} Put files in Documents › Orba 2 Studio › Sounds to add, or try a starter sound.` : '';
  const msg = readMsg || (looking ? 'Looking for sound files…' : emptyText);
  const prev = page > 0 ? wz('Previous page', 'filesPage', { dir: -1 }, { slot: 'prev' }) : null;
  const next = page < pages - 1 ? wz('Next page', 'filesPage', { dir: 1 }, { slot: 'next' }) : null;
  // H2, D8: no row on this page can be used (each one has a problem a retry does not fix): Main switches the
  // list to the starter sounds, which can always be used.
  const starterMain = !empty && !looking && !useRow;
  const main = empty ? wz('Look again', 'relist', { key }, reading ? { why: readMsg } : {})
    : looking ? wz(focused ? `Use ${focused.name}` : 'Use a sound', 'useRow', null, { why: reading ? readMsg : 'Looking for sound files…' })
      : starterMain ? wz('Use a starter sound', 'filter', { key: 'starter' }, reading ? { why: readMsg } : {})
        // J2: the row is no longer listed: Main lists the same folder again (its rows get new tokens).
        : relist ? wz('Look again', 'relist', { key }, reading ? { why: readMsg } : {})
        // The row gave a problem a retry can fix: Main tries it again, and says so (G4).
          : wz(`${retry ? 'Try' : 'Use'} ${useRow.name}${retry ? ' again' : ''}`, 'useRow', { token: useRow.token }, reading ? { why: readMsg } : {});
  const filesWord = plural(rows.length, 'file');
  const placeOf = f => [f.name, f.where, f.seconds != null ? durText(f.seconds) : ''].filter(Boolean).join(', ');
  // The focused row, said with the problem it gave when it was tried (its line 2 shows that instead); then
  // what Enter does: use it, try it again, use the row Main moved to, or the starter sounds.
  const at = focused ? placeOf(focused) + (problemOf(focused) ? `: ${dropDot(problemOf(focused))}` : '') : '';
  // The Enter sentence alone (enterSay on the screen): Where am I? with the focus on another button takes
  // exactly it out, also when a name or "1.5 s" in it has a dot.
  const enterOnly = starterMain ? 'Press Enter to use a starter sound.'
    : relist ? `Press Enter to look again in ${label}.`
      : use !== fi ? `Press Enter to use ${placeOf(useRow)}.`
        : `Press Enter to ${retry ? 'try it again' : 'use it'}.`;
  const enterSay = starterMain ? `No other file on this page can be used. ${enterOnly}${next ? ' Or press Next page.' : prev ? ' Or press Previous page.' : ''}`
    : enterOnly;
  const factsLine = dropErr ? `${d.source?.name || 'This file'}: ${d.error || 'it could not be read.'}` : FILE_HINT;
  // A file that could not be read is said again by Where am I? (its only place on screen is the facts line).
  const errSay = dropErr ? ` ${sentence(factsLine)}` : '';
  return {
    id: 'files', key: key2, ...newKicker(1),
    kicker: `New sound 1 of ${NEW_STEPS.length} · ${label}, page ${page + 1} of ${pages}${skippedBig > 0 ? ` · ${plural(skippedBig, 'big file')} not shown` : ''}`,
    title: 'Choose a sound',
    list: {
      filters: FILTERS.map((f, i) => wz(f.label, 'filter', { key: f.key }, { slot: `filter${i}`, checked: f.key === key })),
      // msgSlot: the message's area (listMsg over the cells while looking or reading; emptyMsg beside "Open the
      // Sounds to add folder").
      cells, msg, msgSlot: msg ? (empty && !reading ? 'emptyMsg' : 'listMsg') : null,
      // A page spot that cannot be used is gone, never dimmed (F1).
      prev, next,
      page, pages, focusIdx: fi, filter: key,
    },
    facts: factsLine, factsCls: dropErr ? 'warn' : '',
    // D8: no "Other file…" (no Windows file picker): Alt is empty. Back goes to My sounds.
    main, alt: null,
    back: backTo('sounds'), help: 'pick',
    // While a file is read nothing on the list can be pressed: the line says so, never "Press Enter".
    sayLine: reading ? `Choose a sound.${errSay} ${label}. ${readMsg}`
      : looking ? `Choose a sound.${errSay} ${label}: ${msg}`
        // The empty folder: what Enter does (Look again) and the folder button beside the message.
        : empty ? `Choose a sound.${errSay} ${label}: ${msg} Press Enter to look again. Or press Open the Sounds to add folder.`
        : `Choose a sound.${errSay} ${label}, page ${page + 1} of ${pages}, ${filesWord}. ${at}. ${enterSay}`,
    enterSay: reading || looking ? '' : empty ? 'Press Enter to look again.' : enterOnly,
  };
}

const shiftText = sh => (sh ? `${plural(Math.abs(sh), 'semitone')} ${sh < 0 ? 'lower' : 'higher'} than detected` : 'as detected');
const hearBtn = c => (c.A.hearing ? act('Stop hearing', 'addsound.hearStop', null, { icon: 'stop' }) : act('Hear it on this PC', 'addsound.hear', null, { icon: 'play' }));
function EDIT(c) {
  const d = c.d, stem = d.nameStem || '', typed = d.name || '', row = c.row;
  const connectish = !!row && (row.source === 'connect' || row.stateKey === 'partial');
  // A name is taken within the new sound's part (a Lead sound may share a Bass sound's name).
  const t = stem ? c.env.takenBy?.(stem, c.part) || null : null;
  const mine = !!t && !!row && !connectish && norm(t.name) === norm(row.title);
  let result = `Saved as: ${stem}.`, cls = 'info';
  if (connectish) { result = 'Type another name.'; cls = 'warn'; }
  else if (t && !mine) { result = `There is already a sound called ${t.name}. Pick another name.`; cls = 'warn'; }
  else if (t) result = `${t.name} is in My sounds already. Type a new name to make another one.`;
  else if (!stem) { result = 'Use letters or numbers (not “tmp”).'; cls = 'warn'; }
  else if (typed.replace(/[^A-Za-z0-9]/g, '').length > stem.length) result = 'Only the first 9 letters and numbers are kept.';
  else if (typed !== stem) result = 'Spaces and other signs are left out.';
  const cl = c.env.claimed?.() || null;
  return {
    id: 'edit', key: 'edit', ...newKicker(3), title: 'Change name or note',
    text: `Note ${cl?.text || 'not found'}, ${shiftText(d.shift | 0)}. The Orba shows the name: letters and numbers only, up to 9.`,
    result, resultCls: cls,
    extras: [
      { slot: 'edInput', kind: 'input', value: typed, aria: 'Name for the new sound', maxlength: 40 },
      act('Note lower', 'addsound.lower', null, { slot: 'edLower', icon: 'down' }),
      act('Note higher', 'addsound.higher', null, { slot: 'edHigher', icon: 'up' }),
      act('Detected note', 'addsound.detected', null, { slot: 'edDetected' }),
    ],
    alt: hearBtn(c), main: wz('Done', 'editDone'),
    // Done leaves this screen only for a name that can be sent (else it says the name note again).
    editOk: !!stem && !(t && !mine) && !connectish,
    // A usable name: the focus is on Done, so I (Where am I?), X (Stop all sound) and Esc work as on every
    // screen; Tab or a click puts it in the box. Only a name that must be typed opens in the box.
    focus: stem && !(t && !mine) && !connectish ? 'main' : 'input', esc: 'done', help: 'pick',
  };
}
// PART (step 2 of 4): which part the new sound is for. One square cell per part whose window holds the note the
// draft claims now (draftParts): a part that does not fit is not shown, never greyed. Main always names the part.
const PART_LINE = Object.freeze({ bass: 'Low notes, one at a time', lead: 'The tune, one note at a time', chord: 'Plays your sound as chords' });
/** A part no sound of this app was loaded as on this Orba yet (env.firstFor; without it: Lead and Chord). */
const firstOf = (env, p) => (typeof env?.firstFor === 'function' ? !!env.firstFor(p) : p !== 'bass');
/** PART's arm key: Main's target in it, so Main that changed its part re-arms (the view's user moves set it first). */
export const partArmKey = p => (p ? `part:${p}` : 'part');
/**
 * The part PART's Main makes the sound for, or null (another screen). The view keeps it in V.partFocus once PART is
 * shown, so the Sounds tab's part (which follows the Orba's part) chooses the start only once per sound.
 */
export const partFocusOf = sc => (sc?.id === 'part' ? sc.main?.args?.part || null : null);
function PART(c) {
  const { d, V, env } = c, stem = d.nameStem || '';
  const parts = draftParts(d);
  const fits = p => parts.includes(p);
  let tab = null;
  try { tab = typeof env.tabPart === 'function' ? env.tabPart() : null; } catch { tab = null; }
  // The focus: the part the keyboard was on, else the chosen one, else the Sounds tab's, else the first that fits.
  const focus = [V.partFocus, d.part, tab].find(p => p && fits(p)) || parts[0] || null;
  const cells = parts.map(p => {
    const w = wordOf(p);
    const failed = typeof env.firstFailed === 'function' && !!env.firstFailed(p);
    // "your Orba": a sound of this part from this app has played on one real Orba 2 (PART_TRIED), not yet on this one.
    const sub = failed ? 'Did not work on your Orba last time' : firstOf(env, p) ? 'New. Not tried on your Orba yet' : PART_LINE[p];
    return wz(w, 'partPick', { part: p }, { sub, part: p, aria: `${w}. ${sub}.`, why: null, focused: p === focus, current: p === focus });
  });
  const facts = ['A sound is made for one part. For another part, make it again from the same file.'];
  // The note is too high for Bass (no part's window is above Bass's top: a missing Bass is always a high note).
  if (parts.length && !fits('bass')) facts.push(`Too high for Bass: Bass sounds are made from ${partRangeText('bass') || 'F#0 to F3'}.`);
  const w = focus ? wordOf(focus) : '';
  const name = stem || 'the new sound';
  // The focused part's line in full (a tile shows only its start, as on FILES).
  const focusSub = cells.find(x => x.part === focus)?.sub || '';
  return {
    id: 'part', key: 'part', armKey: partArmKey(focus), ...newKicker(2), kicker: `New sound 2 of ${NEW_STEPS.length}${stem ? ` · ${stem}` : ''}`,
    title: `Which part is ${name} for?`,
    // The note decides which parts fit: the panel says it, and what the focused part is.
    text: parts.length ? `Note ${c.env.claimed?.()?.text || d.analysis?.noteName || 'not found'}. ${w}: ${focusSub}.` : 'This note is outside the notes this app can make sounds from. Choose another file.',
    list: { cells, msg: '', msgSlot: null, prev: null, next: null, page: 0, pages: 1, focusIdx: Math.max(0, parts.indexOf(focus)) },
    facts: facts.join(' '), factsCls: '',
    main: focus ? wz(`Make it a ${w} sound`, 'partPick', { part: focus }) : wz('Choose another file', 'place', { place: 'files' }),
    alt: hearBtn(c),
    back: backTo('files'), help: 'pick',
    sayLine: focus ? `Which part is ${name} for? ${w}. Press Enter to make it a ${w} sound.` : `Which part is ${name} for? ${sentence('This note is outside the notes this app can make sounds from')} Press Enter to choose another file.`,
    enterSay: focus ? `Press Enter to make it a ${w} sound.` : 'Press Enter to choose another file.',
  };
}
function SEND(c) {
  const { d, j, row } = c, stem = d.nameStem, t = row?.title;
  const v = !row ? 'send' : row.stateKey === 'stopped' ? 'send-stopped' : 'send-pc';
  const cl = c.env.claimed?.() || null;
  const note = cl?.text || 'not found';
  const secsN = Number(d.analysis?.seconds ?? d.source?.seconds);
  const secs = Number.isFinite(secsN) ? `${secsN.toFixed(1)} s` : '';
  const busy = !!j.phase && j.phase !== 'idle';
  const jobErr = !busy && j.error && j.current?.title && (j.current.title === stem || j.current.title === t) ? `${j.error.text} ${j.error.next}` : null;
  const title = v === 'send' ? `Put ${stem} on your Orba` : v === 'send-stopped' ? `Finish sending ${t}` : `Put ${t} on your Orba`;
  // The part's word (the chosen part for a new sound, the row's own for a sound in My sounds). The first sound of a
  // part the Orba has never loaded from this app loads in its own step (env.firstFor), so nothing is loaded here.
  const w = wordOf(row ? partOf(row) : c.part);
  const first = typeof c.env.firstFor === 'function' && !!c.env.firstFor(row ? partOf(row) : c.part);
  const uses = first ? `Nothing is loaded yet. The first ${w} sound from this app is loaded in its own step.` : `then uses it as your ${w} so you can try it.`;
  const text = v === 'send' ? `Note ${note}${secs ? `, ${secs} of sound` : ''}. The app saves it on this PC, sends every file to the Orba, reads each one back${first ? `. ${uses}` : `, ${uses}`}`
    : v === 'send-stopped' ? 'Part of it is on your Orba. Finish sending checks the files that are there and sends the rest. Nothing is loaded.'
      // The engine's rule (sendUsesIt): only a sound on this PC only that worked goes on to load as its part's sound.
      : sendUsesIt(row) ? `${t} is saved on this PC but not on your Orba yet. The app sends every file to the Orba, reads each one back${first ? `. ${uses}` : `, ${uses}`}`
        : `${t} is saved on this PC but not on your Orba yet. The app sends every file and reads each one back. Nothing is loaded.`;
  const main = v === 'send' ? act(`Put ${stem} on my Orba…`, 'addsound.send')
    : v === 'send-stopped' ? act(`Finish sending ${t}…`, 'addsound.resume', { id: row.id }) : act(sendLabel(t), 'addsound.resume', { id: row.id });
  const line = [`Name ${stem}`, `note ${String(note).replace(/\s*\(.*\)\s*$/, '')}`, secs].filter(Boolean).join(' · ') + (d.analysis?.cappedFrom ? ' · only the first 20 s is used' : '');
  return {
    id: 'send', key: v, ...newKicker(3), title, text,
    result: jobErr || line, resultCls: jobErr ? 'bad' : 'info', resultErr: !!jobErr,
    extras: [wz('Change name or note', 'place', { place: 'edit' }, { slot: 'sendEdit' })],
    alt: hearBtn(c), main,
    // A new sound goes back to its part (PART); a sound in My sounds has its part already.
    back: backTo(v === 'send' ? 'part' : 'files'), help: 'pick',
  };
}
function USE(c) {
  const { row, j } = c, t = row.title;
  const busy = !!j.phase && j.phase !== 'idle';
  const jobErr = !busy && j.error && j.kind === 'load' && j.current?.id === row.id ? `${j.error.text} ${j.error.next}` : null;
  const p = partOf(row), w = wordOf(p);
  return {
    id: 'use', key: 'use', ...newKicker(4), title: `Use ${t} as your ${w}`,
    text: `${t} is on your Orba. Every file was checked. Next, load it as your ${w} sound to try it. You are asked first, with a warning.`,
    result: jobErr || `Your ${w} sound now: ${c.nameNow(p)}.`, resultCls: jobErr ? 'bad' : 'info', resultErr: !!jobErr,
    main: act(`Use ${t} as my ${w}…`, 'addsound.load', { id: row.id }), alt: wz('Do it later', 'later', { title: t }),
  };
}
/**
 * FIRST (step 4 of 4, a USE variant: DESIGN D2, D5): the first sound of a Lead or Chord part from this app, while the
 * engine says the part's first-time step applies (env.firstFor). It says plainly what is known of such sounds on real
 * Orbas (notTriedLine, from PART_TRIED: one played on one real Orba 2, not yet on this one) and what the Orba may do.
 * The result names the way back, or the last first load of the part that did not work. Without a way back the engine
 * refuses the load (gated(): Main keeps its place, with the reason).
 */
function FIRST(c) {
  const { row, j, env } = c, t = row.title;
  const busy = !!j.phase && j.phase !== 'idle';
  const jobErr = !busy && j.error && j.kind === 'load' && j.current?.id === row.id ? `${j.error.text} ${j.error.next}` : null;
  const p = partOf(row), w = wordOf(p);
  let fail = null;
  try { fail = typeof env.firstFailure === 'function' ? env.firstFailure(p) : null; } catch { fail = null; }
  const failLine = fail ? firstFailedLine(fail.title || t, fail.why, p) : null;
  // F2: "one press puts it back" only with a way back by name; with only the stock sound of the part, that press loads
  // the stock sound (HEARD's "No. Use the stock Lead now…"). Without a way back the engine refuses the load (Main's why).
  let backKind = null;
  try { backKind = typeof env.firstBackKind === 'function' ? env.firstBackKind(p) || null : null; } catch { backKind = null; }
  const nowLine = `Your ${w} now: ${c.nameNow(p)}.`;
  const backLine = backKind === 'mine' || backKind === 'library' ? `${nowLine} After the load, one press puts it back.`
    : backKind === 'stock' ? `${nowLine} The app cannot put it back by name. After the load, one press loads the stock ${OWN_PARTS[partOrBass(p)].stockName}.`
      : nowLine;
  return {
    id: 'use', key: 'first', ...newKicker(4), title: `Load ${t}: the first ${w} sound from this app`,
    text: `${t} is on your Orba. Every file was checked. ${notTriedLine(p)} It can make the Orba crash, and if it then keeps restarting, no fix is known.`,
    result: jobErr || failLine || backLine,
    resultCls: jobErr ? 'bad' : failLine ? 'warn' : 'info', resultErr: !!jobErr,
    main: act(`Load ${t} as my ${w}…`, 'addsound.load', { id: row.id }), alt: wz('Do it later', 'later', { title: t }),
  };
}
/** The first-time step applies to the part (the engine's env.firstFor; an env without it has none, as before it). Never a Bass. */
const firstNow = (env, p) => p !== 'bass' && typeof env?.firstFor === 'function' && !!env.firstFor(p);
// HEARD (DESIGN D2, D5): after the first load of a part's sound from this app the Orba named it; does the user hear it?
// Both answers sit in the answer row; Yes waits a moment as Keep does (it is shown after KEEP_WAIT_MS); No runs the way
// back on screen, with its own confirm; Main only says what to do. Bass never gets here (it has no first-time step).
// No words about octaves (ADDENDUM 4): a sound plays at the note pressed.
const HEARD_TEXT = Object.freeze({
  lead: () => 'Play a few Lead pads, also two at once. This is the first Lead sound from this app on your Orba, so your answer counts.',
  chord: t => `Play a few Chord pads. Each pad should play a chord of ${t}.`,
});
function HEARD(c) {
  const ll = c.ll, at = Number(ll.at) || 0, t = ll.title;
  const p = partOf(ll), w = wordOf(p);
  const waiting = c.now < at + KEEP_WAIT_MS;
  const stock = c.A.backWay === 'stock';
  const canBack = !!(ll.bassBefore && ll.backKind);
  const left = Math.max(1, Math.ceil((at + KEEP_WAIT_MS - c.now) / 1000));
  const waitText = `Play it first. Yes shows in ${plural(left, 'second')}.`;
  const ans0 = act(stock || !canBack ? `No. Use the stock ${w} now…` : `No. Put ${ll.bassBefore} back…`, 'addsound.heardNo');
  const yesWhy = waiting ? waitText : c.env.whyNot('addsound.heardYes') || null;
  const ans1 = act('Yes, I hear it', 'addsound.heardYes', null, { why: yesWhy, timed: waiting || yesWhy === HEARD_WAIT_TEXT });
  const result = waiting ? waitText : ll.restored ? 'The app was closed before you answered.' : 'If you close the app before you answer, it asks first.';
  const mine = !!ll.id && !!c.row && ll.id === c.row.id;
  return {
    id: 'heard', key: waiting ? 'heard-wait' : 'heard',
    ...(mine ? newKicker(4) : plainKicker(`Try your new ${w}`)), title: `Do you hear ${t} on the ${w}?`,
    text: (HEARD_TEXT[p] || HEARD_TEXT.lead)(t), result, resultCls: 'info',
    ans0, ans1, main: act('Say what to do', 'addsound.say'),
    esc: 'say', escSay: `Do you hear ${t}? Press Yes, I hear it, or No.`,
    soundsWhy: `Answer first: do you hear ${t}?`, R: true,
    repaintAt: waiting ? at + KEEP_WAIT_MS - (left - 1) * 1000 : null,
  };
}
// DECIDE: keep the new Bass, or put the old one back. Both answers sit in the answer row, the same size
// and style; Main only says what to do (a held click or Enter never keeps or puts back).
// While the way back loads through the library (no job, so no RUN screen), V.libLoad holds its
// press: the screen says so and refuses its own presses until the load is over (F5).
const LIB_BUSY = Object.freeze({ 'addsound.putBack': ll => `Putting ${ll.bassBefore || `your old ${wordOf(ll?.part)}`} back…`, 'addsound.stockNow': ll => `Loading the stock ${wordOf(ll?.part)}…` });
function DECIDE(c) {
  const ll = c.ll, at = Number(ll.at) || 0, j = c.j;
  // The load's part (ll.part; a load record with none is a Bass load).
  const w = wordOf(ll.part);
  const waiting = c.now < at + KEEP_WAIT_MS;
  const stock = c.A.backWay === 'stock';
  const canBack = !!(ll.bassBefore && ll.backKind);
  // C1: the buttons are hidden while the way back loads through the library: the line says when they come back.
  const busyLine = LIB_BUSY[c.V.libLoad] ? `${LIB_BUSY[c.V.libLoad](ll)} The buttons come back when it is done.` : null;
  // A3: a load that did not work is never kept: Keep is hidden, and the line says why.
  const failedRow = (c.A.mySounds || []).some(r => r.id === ll.id && (r.stateKey === 'failed' || r.stateKey === 'failedbass'));
  // The first sound of a part from this app that was not answered Yes, I hear it (the Orba went away while HEARD waited,
  // the load did not end clean, the app was closed): never kept either (the engine's keepBlocker), also after a restart.
  const firstNoYes = ll.first === true && ll.heard != null && ll.heard !== 'yes';
  const gone = ll.first === true && ll.heard === 'gone';
  // Its text names only the way back (DECIDE shows a first sound of a part with no Yes only when Keep is refused).
  const noKeepFirst = ll.first === true && ll.heard !== 'yes';
  const failedLoad = failedRow || firstNoYes;
  const left = Math.max(1, Math.ceil((at + KEEP_WAIT_MS - c.now) / 1000));
  const waitText = `Try the sound first. Keep shows in ${plural(left, 'second')}.`;
  const ans0 = stock ? act(`Use the stock ${w} now…`, 'addsound.stockNow') : canBack ? act(`Put ${ll.bassBefore} back…`, 'addsound.putBack') : null;
  // Keep waits a moment (the 3 s wait, a click burst: KEEP_WAIT_TEXT) or while a Bass sound loads: timed.
  // C1: hidden either way (space kept); the line says why and when it shows (G1).
  const failedWhy = failedRow ? KEEP_FAILED_TEXT : firstNoKeepText(ll.title);
  const keepWhy = failedLoad ? failedWhy : busyLine || (waiting ? waitText : c.env.whyNot('addsound.keep') || null);
  const ans1 = act(`Keep ${ll.title}…`, 'addsound.keep', null, { why: keepWhy, timed: !failedLoad && (!!busyLine || waiting || keepWhy === KEEP_WAIT_TEXT) });
  const backWhy = ans0 ? c.env.whyNot(ans0.id) || null : null;
  if (ans0 && busyLine) Object.assign(ans0, { why: busyLine, timed: true });
  // DECIDE's title says "X is your Bass now": the stock text leaves out its own first sentence (said once).
  // A3: a load that did not work is not offered to keep, so the text names only the way back.
  const text = stock ? (noKeepFirst ? `${stockStep5Text(ll, c.env.whyNot('addsound.putBack'), { lead: false, keep: false })} Do it before you switch the Orba off.`
    : `${stockStep5Text(ll, c.env.whyNot('addsound.putBack'), { lead: false })} Decide before you switch the Orba off.`)
    : failedLoad ? (canBack ? `Put ${ll.bassBefore} back before you switch the Orba off.` : `Pick another ${w} sound on the Sounds screen before you switch the Orba off.`)
      : canBack ? `Play a few notes to try it. Then keep it, or put ${ll.bassBefore} back. Decide before you switch the Orba off.`
        : `Play a few notes to try it. Then keep it, or pick another ${w} sound on the Sounds screen. Decide before you switch the Orba off.`;
  // A put back of this load that failed (its own load job, or reading its copy before the confirm) (F6).
  // The load of the new sound itself may have ended with no clear answer: that is ll.unclear's line.
  const busy = !!j.phase && j.phase !== 'idle';
  const jobErr = !busy && j.error && j.kind === 'load' && j.current?.id
    && (j.current.id === ll.backRef || (j.current.id === ll.id && j.error.text !== LOAD_NO_ANSWER.text)) ? `${j.error.text} ${j.error.next}` : null;
  // G5: a way back through the library (sound.load) that failed has no job error: the view keeps its
  // message (V.libError, for this load only, by ll.at) so this line shows it, as a job error would be.
  const libErr = c.V.libError && c.V.libError.at === ll.at && c.V.libError.text ? sentence(c.V.libError.text) : null;
  let result = 'If you close the app before you decide, it asks first.', cls = 'info', err = false;
  if (busyLine) result = busyLine;
  else if (libErr) { result = libErr; cls = 'bad'; err = true; }
  else if (jobErr) { result = jobErr; cls = 'bad'; err = true; }
  // F8: a load the app was closed in: the Orba was not asked, so "did not answer" would be untrue.
  else if (ll.cut) { result = noKeepFirst ? 'The app was closed while it loaded.' : 'The app was closed while it loaded. Try it, then decide.'; cls = 'warn'; }
  else if (ll.unclear) { result = LOAD_NO_ANSWER.text; cls = 'warn'; }
  else if (gone) { result = firstGoneText(ll.title); cls = 'warn'; }
  else if (failedLoad) { result = failedWhy; cls = 'warn'; }
  else if (waiting) result = waitText;
  // The way back is refused (unplugged, read-only after the load): say why.
  else if (backWhy) { result = backWhy; cls = 'warn'; }
  else if (ll.restored) result = 'The app was closed before you decided.';
  const mine = !!ll.id && !!c.row && ll.id === c.row.id;
  return {
    id: 'decide', key: stock ? 'decide-stock' : waiting ? 'decide-wait' : 'decide',
    ...(mine ? newKicker(4) : plainKicker(`Try your new ${w}`)), title: `${ll.title} is your ${w} now`, text, result, resultCls: cls, resultErr: err,
    ans0, ans1, main: act('Say what to do', 'addsound.say', null, busyLine ? { why: busyLine } : {}),
    // A way back that is gone (G1) is not named: its reason is.
    esc: 'say', escSay: failedLoad ? `${gone ? `${firstGoneText(ll.title)} ` : ''}${sentence(failedWhy)} ${ans0 && backWhy && !busyLine ? sentence(backWhy) : `Next: ${ans0 ? vn(ans0.label) : `pick another ${w} sound on the Sounds screen`}.`}`
      : ans0 && backWhy && !busyLine ? `Choose: keep ${ll.title}. ${sentence(backWhy)}`
        : `Choose: keep ${ll.title}, or ${ans0 ? vn(ans0.label) : `pick another ${w} sound on the Sounds screen`}.`,
    soundsWhy: noKeepFirst ? `First put the old ${w} back.` : `Decide first: keep it, or put the old ${w} back.`, R: true,
    // The seconds left are said: the screen is painted again when the number changes, and when Keep shows.
    repaintAt: waiting ? at + KEEP_WAIT_MS - (left - 1) * 1000 : null,
  };
}
function DONEKEPT(c) {
  const t = c.row.title;
  // Simple screens: the old sound of the same part in My sounds can be removed from here (the swap's second half).
  const old = oldBassOffer(c, c.row);
  return { id: 'donekept', key: 'donekept', ...newKicker(4, 'done'), title: `${t} is your ${wordOf(partOf(c.row))} sound`,
    text: old ? `Your Orba starts with it next time too. ${old.title} is still on your Orba.` : 'Your Orba starts with it next time too.',
    main: wz('Back to my sounds', 'mine'), alt: wz('Add another sound', 'another'), ans0: old ? old.press : null };
}
// The sound of a part the Orba reports now ('' when it named none): DONEKEPT and DONEBACK name only that one (F4).
const reportedBass = (c, p = 'bass') => nameOfPart(c.s, p);
function DONEBACK(c) {
  const p = partOf(c.ll?.part ? c.ll : c.row), w = wordOf(p);
  const t = c.row.title, bn = reportedBass(c, p), before = c.ll?.bassBefore || '';
  // The old sound only when the Orba plays it (the stock sound, or another sound picked on the Orba, by name).
  const title = bn && before && norm(bn) === norm(before) ? `${before} is your ${w} again` : bn ? `${bn} is your ${w} now` : `${t} is not your ${w} now`;
  return {
    id: 'doneback', key: 'doneback', ...newKicker(4, 'done'), title,
    text: `${t} stays on your Orba. You can try it again here or from My sounds.`,
    main: wz('Back to my sounds', 'mine'), alt: act(`Use ${t} as my ${w}…`, 'addsound.load', { id: c.row.id }),
  };
}
function SOUNDFAILED(c) {
  const t = c.row.title;
  return {
    id: 'soundfailed', key: 'soundfailed', ...newKicker(4, 'bad'), title: `${t} did not work on your Orba`, text: 'Do not load it again. Make a different sound.',
    main: wz('Add another sound', 'another'), R: true, help: helpTopicFor({ id: 'soundfailed' }, c.s),
  };
}
/** The last job's error for this row ({ result, resultCls, resultErr }), or {} (F6: as SEND and USE). */
function jobErrOf(c, id) {
  const j = c.j, busy = !!j.phase && j.phase !== 'idle';
  return !busy && j.error && id && j.current?.id === id ? { result: `${j.error.text} ${j.error.next}`, resultCls: 'bad', resultErr: true } : {};
}
function FINISH(c, fin) {
  const fr = (c.A.mySounds || []).find(x => x.id === fin.args.id) || null;
  return {
    id: 'finish', key: 'finish', ...plainKicker('Not finished'), title: `${fr?.title || 'A sound'} is not finished`,
    text: fr?.source === 'connect' ? `The Orba passed the check. Press ${connectResumeName(fr.title)}: it reads every file and writes the ones that are missing. Nothing is loaded.`
      : 'The Orba passed the check. Part of it is on your Orba. Finish sending checks the files that are there and sends the rest. Nothing is loaded.',
    // step4NextLabel ends in "…" already.
    main: act(step4NextLabel(fin, c.A.mySounds), 'addsound.resume', { id: fin.args.id }),
    alt: wz('Add a different sound', 'skipFinish', { id: fin.args.id }),
    // Finish sending of this sound that failed: its job error (F6).
    ...jobErrOf(c, fin.args.id),
    R: true, help: 'stop',
  };
}

// ---- 4.3 gate screens -----------------------------------------------------------------------------
const ORBAWAIT_CARD = Object.freeze({
  // F7: plugged in, but its first reads got no answer (device status 'error'): nothing retries until it is
  // plugged in again, so the screen says that, and goes on by itself only once it is.
  usb: why => (why === NO_ANSWER_PLUGGED ? { title: 'Plug the Orba in again', text: `${NO_ANSWER_PLUGGED} This screen goes on by itself when the Orba answers.`, usesWhy: true }
    : { title: 'Plug in your Orba', text: 'Connect the Orba to this PC with its USB cable, straight into the PC. This screen goes on by itself when the Orba answers.', usesWhy: false }),
  control: why => (String(why).includes(RESTART_TEXT) ? { title: 'Close the app and start it again', text: withoutRestart(why), usesWhy: true }
    : { title: 'Waiting for the Orba', text: `${why} This screen goes on by itself when control is back.`, usesWhy: true }),
  battery: why => ({ title: 'Charge your Orba', text: `${why} This screen goes on by itself at 50 %.`, usesWhy: true }),
  // The check itself did not work (tasklist failed): its own words, never "Connect is open". Only this card
  // has Check again, so only its text names it (the engine's reason, said on other screens, does not).
  connect: why => (connectUnchecked(why) ? { title: CONNECT_UNCHECKED_TITLE, text: CONNECT_UNCHECKED_CARD, usesWhy: true, main: wz('Check again', 'recheck') }
    : { title: 'Close Artiphon Connect', text: 'Artiphon Connect is open. Close it. This screen checks again every 10 seconds, or press Check again.', usesWhy: false, main: wz('Check again', 'recheck') }),
  busy: why => ({ title: 'Something else is using the Orba', text: why, usesWhy: true }),
  backup: () => ({ title: 'No Orba backup on this PC', text: 'There is no complete backup of your Orba on this PC, so nothing is sent. To make one, close this app, then open Back up my Orba in the app folder, next to Orba 2 Studio.exe. It only reads the Orba and takes about a minute.', usesWhy: false }),
  space: why => ({ title: 'No room for new sounds', text: `${why} Help, Space on your Orba, says more.`, usesWhy: true }),
  // B1: this Orba was not listed yet, or it changed (an update, another Orba): the read-only listing first.
  orba: why => ({ title: 'List what is on your Orba first', text: why, usesWhy: true, main: act(LIST_ORBA_LABEL, 'addsound.listOrba') }),
  // P5 (plan 4.5): the `listed` item. Before it removes a sound, the app lists the Orba once in each app run.
  listed: why => ({ title: 'List what is on your Orba first', text: why, usesWhy: true, main: act(LIST_ORBA_LABEL, 'addsound.listOrba') }),
});
/** ORBAWAIT-connect when the Connect check could not run (the view's Check again says it again). */
export const CONNECT_UNCHECKED_TITLE = 'Artiphon Connect was not checked';
export const CONNECT_UNCHECKED_CARD = 'This app could not check whether Artiphon Connect is open. Close Connect if it is open, then press Check again. This screen also checks every 10 seconds.';
/** A text that ends with RESTART_TEXT, under a title that says it: the sentence is left out (said once). */
const withoutRestart = t => String(t ?? '').replace(RESTART_TEXT, '').replace(/\s+/g, ' ').trim() || String(t ?? '');
function ORBAWAIT(X, item, why, s, env, base = why) {
  // An Alt that is the card's own Main (the orba card's List what is on my Orba…) is shown once, as the Main.
  const cardMain = ORBAWAIT_CARD[item](why).main?.id || null;
  const alt = X.alt && (X.alt.wz || !env.whyNot(X.alt.id, X.alt.args)) && !(cardMain && X.alt.id === cardMain) ? X.alt : null;
  // The battery card says "Or use the stock Bass now." (loadBatteryWhy) only where that button is (an Alt).
  const card = ORBAWAIT_CARD[item](item === 'battery' && alt?.id !== 'addsound.stockNow' ? base : why);
  // The text says the check's own reason (base) in its words already: the result line adds only what the
  // engine said after it (a load's "Or use the stock Bass now."), so nothing is shown or said twice.
  const extra = card.usesWhy ? '' : why.startsWith(base) ? why.slice(base.length).trim() : why;
  return {
    id: 'orbawait', key: `orbawait-${item}`, kicker: X.kicker, steps: X.steps || null, title: card.title, text: card.text,
    result: extra, resultCls: 'warn', main: card.main || null, alt, back: X.back || null, R: true,
    // With no Main the automatic focus is the frame (Enter there says where you are), never the guarded
    // screen's Alt or Back: an Alt may change the Orba, and this screen goes on by itself.
    focus: card.main ? 'main' : 'frame',
    help: item === 'space' ? 'space' : item === 'orba' ? 'update' : item === 'listed' ? 'remove' : 'checks', guards: X.key,
  };
}
/**
 * A screen whose Main is one forward step (SEND, USE, FINISH, SOUND), when that step is
 * refused: a failed automatic check -> ORBAWAIT-<item> ("Plug in your Orba"…);
 * any other reason -> the same screen with Main refused and the reason as its result line.
 */
export function gated(X, s = {}, env = {}) {
  if (!X?.main?.id || typeof env.whyNot !== 'function') return X;
  const why = env.whyNot(X.main.id, X.main.args);
  if (!why) return X;
  // The engine's exact texts; startsWith catches loadBatteryWhy ("Charge the Orba … Or use the stock Bass now.").
  const item = (s?.addSound?.checklist?.auto || []).find(x => !x.ok && x.id !== 'latch' && x.why && ORBAWAIT_CARD[x.id]
    && (why === x.why || why.startsWith(`${x.why} `)));
  if (item) return ORBAWAIT(X, item.id, why, s, env, item.why);
  const keep = !!X.resultErr && !!X.result;   // a failed step's or the last job's error stays readable (SEND: the job error comes first)
  // sayAs (P5): the words the screen says for this refusal when its text says what to do already ('' says nothing more).
  const said = X.main.sayAs ?? why;
  return { ...X, main: { ...X.main, why }, result: keep ? X.result : said, resultCls: keep ? 'bad' : said ? 'warn' : X.resultCls };
}

// ---- 4.4 jobs and stops ---------------------------------------------------------------------------
const LOAD_TEXT = 'Do not unplug the Orba or switch it off while it loads. A load cannot be stopped part way.';
const SEND_TEXT = 'Keep the Orba plugged in and this app open until it finishes. To stop after the current file, press Stop after this file or Esc.';
const READ_TEXT = 'It only reads. Nothing is written.';
/** P5: RUN "Removing {t}" (no Stop: a remove cannot be stopped part way, D11). */
export const REMOVE_RUN_TEXT = 'Keep the Orba plugged in and this app open until it finishes. A remove cannot be stopped part way.';
function RUN(c) {
  // A new sound's load is next (loadNext, the send's job already idle): its bar starts, never the send's Done.
  const { j } = c, X = j.current?.title || 'the sound', pr = c.A.loadNext && (!j.phase || j.phase === 'idle') ? null : j.progress || null;
  let k;
  // This draft's job: its row's, or (while it is saved, before the row is listed) its name's.
  const draftJob = (!!j.current?.id && !!c.row && j.current.id === c.row.id)
    || (!c.row && j.kind === 'install' && !!c.d.nameStem && norm(j.current?.title) === norm(c.d.nameStem));
  // "Put X back…" pressed on DECIDE, when X is a sound the app loads itself (one of the user's own):
  // the load of the way back, under DECIDE's own kicker, never "My sounds" (the user never opened it).
  const backJob = j.phase === 'loading' && !!j.current?.putBack;
  const mineLl = !!c.ll?.id && !!c.row && c.ll.id === c.row.id;
  if (backJob) k = mineLl ? newKicker(4) : plainKicker(`Try your new ${wordOf(c.ll?.part)}`);
  // Saving and sending are step 3 (SEND); the load after it is step 4 (USE).
  else if (draftJob && j.phase !== 'checking') k = newKicker(j.phase === 'loading' || c.A.loadNext ? 4 : 3);
  else if (j.kind === 'check') k = plainKicker('Stopped early');
  else k = plainKicker('My sounds');
  let key, title, text;
  if (j.phase === 'saving') { key = 'run-save'; title = `Saving ${X} on this PC`; text = 'Then it is sent to your Orba. Keep the Orba plugged in.'; }
  else if (j.phase === 'sending') {
    key = j.stopRequested ? 'run-stopping' : 'run-send';
    title = `Sending ${X} to your Orba`;
    // The line under the bar says "Keep it plugged in" while the Orba rests after the stop: said once.
    text = j.stopRequested ? (pr?.phase === 'recover' ? 'Stopping after this file.' : 'Stopping after this file. Keep the Orba plugged in.') : SEND_TEXT;
  } else if (j.phase === 'loading' || c.A.loadNext) {
    key = 'run-load';
    title = backJob ? `Putting ${X} back` : `Loading ${X} on your Orba`;
    text = LOAD_TEXT;
  } else if (j.phase === 'listing' && j.kind === 'listSound') {
    // P5 (SPEC 6.4): List what is left of {t}… reads only.
    key = 'run-list'; title = `Listing what is left of ${X}`; text = READ_TEXT;
  } else if (j.phase === 'listing') {
    // SPEC 4.3: the read-only listing (no Stop: it only reads).
    key = 'run-list'; title = LISTING_TITLE; text = LISTING_TEXT;
  } else if (j.phase === 'removing') {
    // P5 (SPEC 6.7 step 4): a bar "File k of n" and no Stop (D11: stopEnabled stays 'sending' only).
    key = 'run-remove'; title = `Removing ${X}`; text = REMOVE_RUN_TEXT;
  } else if (j.kind === 'removeCheck') {
    // P5 (SPEC 6.7 step 2): the read-only pre-check. It is advisory only: the remove checks everything again.
    key = 'run-remove-check'; title = `Checking ${X} on your Orba`; text = READ_TEXT;
  } else {
    key = 'run-check';
    if (j.kind === 'check') { title = 'Checking the Orba'; text = `${READ_TEXT} If it answers, sending and loading are on again.`; }
    else { title = `Checking ${X} on your Orba`; text = READ_TEXT; }
  }
  const withPct = (j.phase === 'sending' || j.phase === 'loading') && pr?.phase !== 'recover';
  // P5: a remove and its pre-check count files in delete order ("File k of n"), never bytes.
  const removeRun = key === 'run-remove' || key === 'run-remove-check';
  if (removeRun) k = plainKicker('Remove 1 of 2');
  if (key === 'run-remove') k = plainKicker('Remove 2 of 2');
  const fileLine = removeRun && pr?.file?.n ? `File ${pr.file.i} of ${pr.file.n}` : '';
  const progress = {
    pct: pr ? (pr.done ? 100 : Math.round((Number(pr.fraction) || 0) * 100)) : 0,
    valueNow: pr ? (pr.done ? 100 : Number(pr.valueNow) || 0) : 0,
    valueText: pr ? (pr.done ? 'Done' : pr.error ? 'Stopped' : pr.valueText || 'Starting') : 'Starting',
    line: withPct ? [`${pr?.valueNow ?? 0} %`, pr?.eta].filter(Boolean).join(', ') : (fileLine || pr?.text || pr?.label || 'Starting'),
  };
  return {
    id: 'run', key, ...k, title, text, progress, focus: 'frame', soundsWhy: 'Wait until the current job on the Orba finishes.',
    // After Stop, while the Orba rests (recover), the line the screen shows, never a time left from the bytes.
    sayLine: `${sentence(title)} ${sentence(pr?.phase === 'recover' ? progress.line : pr?.valueText || 'Starting')} ${j.phase === 'sending' && !j.stopRequested ? 'Press Esc to stop after this file.' : busyEscText(j)}`.trim(),
  };
}
const STOP_TITLE = Object.freeze({ wait: 'Wait 10 seconds', unplug: 'Unplug the Orba, then plug it back in', check: 'Check the Orba', restart: 'Close the app and start it again',
  connect: 'Close Artiphon Connect' });
const STEP_MARK = Object.freeze({ done: 'Done:', now: 'Now:', later: 'Next:' });
const RECOVERY_WAIT_MS = 10000;
/** F6: STOP's step while Artiphon Connect is open (the check refuses until it is closed). */
export const CLOSE_CONNECT_STEP = 'Close Artiphon Connect.';
function STOP(c) {
  let steps = c.rec?.steps || [];
  let nowStep = steps.find(x => x.state === 'now');
  let t = nowStep?.text || '';
  let v = t === RECOVERY_TEXT.wait ? 'wait' : t === RECOVERY_TEXT.unplug ? 'unplug' : t === RECOVERY_TEXT.restart ? 'restart' : 'check';
  // F6: the check is the step now, but Artiphon Connect is open, so the check would only be refused: closing
  // Connect is the step now, and the check comes after it. (The checklist sees Connect every 10 seconds.)
  const conn = (c.A.checklist?.auto || []).find(x => x.id === 'connect');
  if (v === 'check' && conn && !conn.ok && !connectUnchecked(conn.why) && nowStep) {
    const at = steps.indexOf(nowStep);
    steps = [...steps.slice(0, at), { text: CLOSE_CONNECT_STEP, state: 'now' }, { ...nowStep, state: 'later' }, ...steps.slice(at + 1)];
    nowStep = steps[at]; t = CLOSE_CONNECT_STEP; v = 'connect';
  }
  const reason = dropDot(c.A.latch?.reason || c.A.latchStopped);
  const endedAt = Number(c.A.latch?.endedAt) || 0;
  const key = `stop-${v}`;
  const main = v === 'restart' ? null : act('Check the Orba', 'addsound.check', null, v === 'wait' ? { why: RECOVERY_TEXT.wait } : {});
  // F7: Main refused for another reason (the Orba unplugged, or plugged in but not answering): the result
  // line says that reason, as on every screen with a refused Main.
  const mainWhy = main && v !== 'wait' && typeof c.env.whyNot === 'function' ? c.env.whyNot('addsound.check') || null : null;
  return {
    id: 'stop', key, ...plainKicker('Stopped early'), title: STOP_TITLE[v],
    text: steps.slice(0, 3).map((x, i) => `${i + 1}. ${STEP_MARK[x.state] || STEP_MARK.later} ${stepLine(x.text)}`).join('\n'),
    result: `${reason ? `${reason}. ` : ''}${mainWhy ? sentence(mainWhy) : 'Keep the Orba plugged in unless a step says to unplug it.'}`, resultCls: 'warn',
    // Only the 10-second wait is held back by the view; every other step follows the engine, so an
    // unplug the app did not see can never lock Check the Orba for good.
    main,
    esc: 'say', escSay: t || RECOVERY_TEXT.check, soundsWhy: 'Follow the steps on this screen first.', R: true,
    help: v === 'restart' ? helpTopicFor({ key }, c.s) : 'stop', repaintAt: v === 'wait' && endedAt ? endedAt + RECOVERY_WAIT_MS : null,
  };
}

// ---- 4.5 places -----------------------------------------------------------------------------------
// MINE (SPEC 4.1): the part line names the four sounds the Orba plays now, in the frame's own text colour.
const PARTS = Object.freeze([['Drum', 'drumName'], ['Bass', 'bassName'], ['Chord', 'chordName'], ['Lead', 'leadName']]);
/**
 * "On your Orba now: Drum X · Bass Y (yours) · Chord Z · Lead W." Bass, Lead and Chord sounds are made here: a part
 * is "(yours)" when its name is the title of one of My sounds of that part (titles are unique in My sounds).
 */
export function partLine(s = {}) {
  const st = s?.device?.state || {};
  const mine = new Map((s?.addSound?.mySounds || []).map(r => [norm(r.title), partOf(r)]));
  const own = Object.fromEntries(Object.entries(OWN_PARTS).map(([p, o]) => [o.nameKey, p]));
  const words = PARTS.map(([w, k]) => {
    const n = String(st[k] ?? '').trim();
    return `${w} ${n ? `${n}${own[k] && mine.get(norm(n)) === own[k] ? ' (yours)' : ''}` : 'not read yet'}`;
  });
  return `On your Orba now: ${words.join(' · ')}.`;
}
/** A cell's line 2: "{place} · {note} · {files} files, {mb}" (a long place alone, so it is never cut). */
const soundSub = r => {
  const st = r.stateKey === 'partial' ? 'Cannot be finished' : r.state || '';
  if (st.length > 24) return st;
  const size = [r.count ? plural(r.count, 'file') : '', r.totalBytes ? mbText(r.totalBytes) : ''].filter(Boolean).join(', ');
  return [st, r.noteName, size].filter(Boolean).join(' · ');
};
const WARN_KEYS = new Set(['stopped', 'partial', 'failed', 'failedbass']);
/** A cover tile's badge: the sound's state in a few words (its full state is the tile's line 2 and name). */
export const BADGE = Object.freeze({
  pc: 'On this PC', onorba: 'On your Orba', bass: 'Bass now', stopped: 'Not finished', partial: 'Not finished', failed: 'Did not work',
  failedbass: 'Did not work', connect: 'From Connect', notfound: 'Not found', removing: 'Partly removed', partlyremoved: 'Partly removed', sending: 'Sending',
});
// 'bass' is "is its part's sound now": "Lead now" on a Lead sound (BADGE.bass is the Bass words).
const badgeOf = r => (r.stateKey === 'pc' && r.found ? 'On your Orba' : r.stateKey === 'bass' ? `${wordOf(partOf(r))} now` : BADGE[r.stateKey] || '');
/** A Lead or Chord sound's part in words, for its tile and its name to a screen reader (a Bass sound's read as before). */
const partWords = r => (partOf(r) === 'bass' ? '' : wordOf(partOf(r)));
/**
 * A cover tile's line under its name: note and size (the state is its badge). A Lead or Chord sound's says its part and
 * note instead (the size is on its own screen), so the line fits the tile in full.
 */
const tileLine = r => (partWords(r) ? [partWords(r), r.noteName] : [r.noteName, r.totalBytes ? mbText(r.totalBytes) : '']).filter(Boolean).join(' · ');
function SOUNDS(c) {
  const rows = c.A.mySounds || [];
  const size = clamp(Number(c.A.pageSize) || 4, 1, PAGE_MAX);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = clamp(c.A.page | 0, 0, pages - 1);
  const on = rows.slice(page * size, page * size + size);
  // The cell the keyboard is on (SPEC 4.1): marked (a thick border); Enter on it opens it. Main adds a sound.
  const focusRow = on.find(r => r.id === c.V.soundFocus) || null;
  // P2 check B: Tab always reaches exactly one cell of the page (focused: its tabindex is 0): the row the
  // keyboard is on, else the page's first. Only the keyboard's own row is marked (current).
  const tabRow = focusRow || on[0] || null;
  const cells = Array.from({ length: size }, (_, i) => {
    const r = on[i];
    if (!r) return null;
    // part: the cover's colour (the part's own); lit: the badge light, on for the sound its part plays now.
    return { label: r.title, sub: soundSub(r), cls: WARN_KEYS.has(r.stateKey) ? 'warn' : '', badge: badgeOf(r), line: tileLine(r), part: partOf(r), lit: r.stateKey === 'bass',
      aria: `${r.title}.${partWords(r) ? ` ${partWords(r)} sound.` : ''} ${sentence(r.state)}${r.noteName ? ` Note ${r.noteName}.` : ''}`, wz: 'openSound', args: { id: r.id }, why: null,
      focused: r === tabRow, current: r === focusRow };
  });
  const empty = !rows.length;
  const used = Number.isFinite(c.A.checklist?.spaceUsed) ? c.A.checklist.spaceUsed : spaceUsed(rows, { bassName: c.dev.state?.bassName });
  const emptyMsg = empty && !c.A.listError ? 'Sounds you make here are listed here, and sounds made in Artiphon Connect.' : '';
  // Simple screens (2026-12-07): no List what is on my Orba… here (a remove lists by itself; a send or load that needs it has its gate
  // screen with its own List button). The result line: a list error, else the C4 notice (until Main was pressed here once), else nothing.
  // With no sound to open, the notice ("Press a sound in the list to open it") has nothing to point at.
  const notice = rows.length && !c.env.mineMainSeen && !c.V.mineMainSeen ? MINE_NOTICE : '';
  const result = c.A.listError || notice;
  const k = rows.length;
  return {
    id: 'sounds', key: empty ? 'sounds-empty' : 'sounds', ...plainKicker(`My sounds · page ${page + 1} of ${pages} · ${used > 0 ? mbText(used) : '0 MB'} of 200 MB used on your Orba`),
    title: empty ? 'No sounds yet' : 'Your sounds',
    list: {
      count: partLine(c.s), cells, msg: emptyMsg, msgSlot: emptyMsg ? 'listMsg' : null,
      folder: act('Open the folder', 'addsound.openFolder', null, { slot: 'folder', aria: 'Open the folder with your sounds' }),
      // A page spot that cannot be used is gone, never dimmed (F1).
      prev: page > 0 ? act('Previous page', 'addsound.pagePrev', null, { slot: 'prev' }) : null,
      next: page < pages - 1 ? act('Next page', 'addsound.pageNext', null, { slot: 'next' }) : null,
      page, pages, focusIdx: Math.max(0, on.indexOf(focusRow)),
    },
    facts: result, factsCls: c.A.listError ? 'warn' : '',
    alt: null,
    main: wz('Add a sound', 'addSound'), mineMain: true,
    back: act('All sounds', 'sounds.all'), soundsSelf: true,
    sayLine: `My sounds, page ${page + 1} of ${pages}, ${plural(k, 'sound')}. ${partLine(c.s)} ${emptyMsg ? `${emptyMsg} ` : ''}${result ? `${sentence(result)} ` : ''}Press Enter to add a sound.${k && !(notice && result === notice) ? ' Press a sound to open it.' : ''}`,
    enterSay: 'Press Enter to add a sound.',
  };
}
function rowInfo(row) {
  const sz = [row.count ? plural(row.count, 'sound file') : '', row.totalBytes ? mbText(row.totalBytes) : ''].filter(Boolean).join(', ');
  if (row.source === 'connect') return [sz, 'from Artiphon Connect'].filter(Boolean).join(' · ');
  const day = row.createdAt ? madeOn(row.createdAt).replace(/,?\s*\d{1,2}:\d{2}.*$/, '') : '';
  return [sz, day ? `made ${day}` : ''].filter(Boolean).join(' · ');
}
const isoDay = iso => (iso ? madeOn(iso).replace(/,?\s*\d{1,2}:\d{2}.*$/, '') : '');
const failedWords = row => FAILED_WHY_TEXT[row?.failedWhy] || FAILED_WHY_TEXT.error;
/**
 * SOUND (SPEC 4.2, part 1 table): the place sentence, Main, Alt and the ans0 extra of one sound. The place is
 * the record's (a row the last listing did not show keeps its record's Main; its sentence says so).
 */
export function soundPlan(sel, c) {
  const t = sel.title, app = sel.source !== 'connect', id = { id: sel.id };
  // The sound's own part (a row with none is a Bass sound).
  const w = wordOf(partOf(sel));
  const place = sel.stateKey === 'notfound' ? sel.recordKey || 'onorba' : sel.stateKey;
  const check = act(verifyLabel(t), 'addsound.verify', id);
  const hear = app ? (c.A.hearing ? act('Stop hearing', 'addsound.hearStop', null, { icon: 'stop' }) : act('Hear it on this PC', 'addsound.hearRow', id, { icon: 'play' })) : null;
  const checkedOn = isoDay(app ? sel.installedAt : sel.checkedAt);
  let text = '', main = null, alt = null, result = '';
  switch (place) {
    // P3 fixes 2 (F1): while a listing found its files on the Orba, Main is Check (read-only, and the next step: a pass
    // makes it On your Orba, a missing file Stopped part way with Finish sending); Send is not offered then. Round 3
    // (N-e): while Check cannot run (gated() hides Main and says why on the result line), the sentence names no press.
    case 'pc':
      if (sel.found) {
        const later = typeof c.env.whyNot === 'function' && !!c.env.whyNot(check.id, check.args);
        text = later ? FOUND_LATER_TEXT(t) : FOUND_TEXT(t); main = check; alt = hear;
      }
      else { text = 'Saved on this PC. Not on your Orba.'; main = act(sendLabel(t), 'addsound.resume', id); alt = hear; }
      break;
    case 'stopped': text = 'Part of it is on your Orba.'; main = act(`Finish sending ${t}…`, 'addsound.resume', id); break;
    // P2 check D: PARTIAL_TEXT says "Make it again under a new name" already, so the result line does not repeat it.
    case 'partial': text = PARTIAL_TEXT; break;
    // Simple screens (2026-12-07): a sound of this app has Hear it on this PC beside Use; a Connect sound keeps Check.
    case 'onorba': text = checkedOn ? `Every file was checked ${checkedOn}.` : 'Every file was checked.'; main = act(`Use ${t} as my ${w}…`, 'addsound.load', id); alt = hear || check; break;
    case 'bass': {
      // After a swap (this sound kept as its part's sound), the old one of that part in My sounds can be removed from right here.
      const old = oldBassOffer(c, sel);
      text = old ? `${t} is your ${w}. ${old.title} is still on your Orba.` : `${t} is your ${w}.`;
      main = hear || check; alt = null;
      if (old) return { place, text, main, alt, ans0: old.press, result };
      break;
    }
    case 'failed': {
      const on = isoDay(sel.failedAt);
      text = `It did not work as your ${w}${on ? ` on ${on}` : ''}: ${failedWords(sel)}. Do not load it again unless you are at your Orba.`;
      main = check; alt = act(tryAgainLabel(t), 'addsound.tryAgain', id);
      break;
    }
    case 'failedbass': {
      text = `It did not work as your ${w}: ${failedWords(sel)}.`;
      // B2: Put {before} back… when the last load was this one and it may run; else the stock sound of its part, for
      // this row (another part's sound that did not work may be its part's sound too).
      const ll = c.ll;
      const pb = ll && ll.id === sel.id && ll.bassBefore ? act(`Put ${ll.bassBefore} back…`, 'addsound.putBack') : null;
      main = pb && !(typeof c.env.whyNot === 'function' && c.env.whyNot(pb.id)) ? pb : act(`Use the stock ${w} now…`, 'addsound.stockNow', id);
      alt = check;
      break;
    }
    case 'connect': text = 'Made in Artiphon Connect. Not checked on your Orba.'; main = act(`${connectResumeName(t)}…`, 'addsound.resume', id); alt = check; break;
    // P5 (plan 4.1): a remove that did not end (the marker at start): only a listing tells what is left.
    // Simple screens (2026-12-07): My sounds has no listing press, so the odd case has it here, beside List what is left.
    case 'removing': {
      const odd = oddLeft(c, sel.id);
      text = odd ? removingOddText(t) : removingText(t); main = listLeft(t, id);
      if (odd) alt = act(LIST_ORBA_LABEL, 'addsound.listOrba');
      break;
    }
    case 'partlyremoved': {
      const first = firstRemoveOf(sel, c);
      text = first ? firstRemoveText(t, c) : partlyText(sel);
      main = act(`Finish removing ${t}…`, 'addsound.finishRemove', id);
      // The first-remove text says what to do before Finish shows: the line does not say the restart rule again.
      const fk = first && removeOn(c.env) ? keyNow(c.env, 'addsound.finishRemove', id) : null;
      if (fk?.key === 'restartDue' || fk?.key === 'restartState') main.sayAs = `Finish removing ${t} shows after that.`;
      alt = listLeft(t, id);
      break;
    }
    default: text = sentence(sel.state);
  }
  if (sel.stateKey === 'notfound') { text = NOT_FOUND_TEXT; alt = check; }
  // ans0: the Recycle Bin, app sounds only; its rule hides it (with the reason on the result line).
  let ans0 = app ? act('Move to the Recycle Bin…', 'addsound.trash', null, { cls: 'danger' }) : null;
  // P2 check D: a found sound's text names Check {t} on my Orba… already; when the engine hides the Recycle Bin,
  // the line adds only the rule (sayAs: the words the screen shows; the refusal itself stays the engine's).
  if (ans0 && place === 'pc' && sel.found) ans0.sayAs = TRASH_ON_ORBA_WHY;
  // P5 (plan 4.1, SPEC 6.7): with the engine's remove keys, ans0 is the remove's own row. Remove is never Main.
  if (removeOn(c.env)) {
    if (place === 'pc' && sel.removed) text = `${sentence(sel.state)} Not on your Orba.`;
    if (place === 'stopped' || place === 'partial') alt = listLeft(t, id);
    ans0 = soundAns0(sel, place, c) ?? (REMOVE_FROM.has(place) || REMOVE_FORMS.has(place) ? null : ans0);
  }
  // Simple screens (2026-12-07): My sounds has no listing press. While the Orba is not listed (or changed since), a
  // List what is left press would only say "Press List what is on my Orba… first", so that press takes its spot.
  if (orbaStale(c) && (main?.id === 'addsound.listSound' || alt?.id === 'addsound.listSound')) {
    const lo = act(LIST_ORBA_LABEL, 'addsound.listOrba');
    if (main?.id === 'addsound.listSound') { main = lo; if (alt?.id === 'addsound.listOrba') alt = null; }
    if (alt?.id === 'addsound.listSound') alt = main?.id === 'addsound.listOrba' ? null : lo;
  }
  return { place, text, main, alt, ans0, result };
}
/** The `orba` item fails: the Orba was not listed, or changed since (a list of one sound refuses then). */
const orbaStale = c => (c.A?.checklist?.auto || []).some(x => x.id === 'orba' && !x.ok);

// ---- P5: the remove place (SPEC 6.7; plan 4.1-4.4) --------------------------------------------------
/** P5 runs only with the engine's remove keys (env.whyNotKey); without them SOUND is part 1's, as before. */
const removeOn = env => typeof env?.whyNotKey === 'function';
/**
 * Simple screens (2026-12-07): after a swap (a load of this sound that was kept), the sound of the same part before it,
 * when it is one of My sounds that can be removed now (its remove key is one of OPEN_KEYS), as { title, press }: Remove
 * {old} from my Orba… opens that sound's REMOVE screen (removeOld). null otherwise (also for a sound of another part).
 */
export function oldBassOffer(c, sel) {
  const ll = c.ll;
  if (!ll || !sel || ll.id !== sel.id || ll.decision !== 'kept' || ll.backKind !== 'mine' || !ll.backRef || ll.backRef === sel.id) return null;
  const old = (c.A.mySounds || []).find(r => r.id === ll.backRef);
  if (!old || partOf(old) !== partOf(sel) || !REMOVE_FROM.has(old.stateKey) || old.stateKey === 'bass' || old.stateKey === 'failedbass' || !removeOn(c.env)) return null;
  const k = keyNow(c.env, 'addsound.remove', { id: old.id });
  if (!OPEN_KEYS.has(k?.key ?? null)) return null;
  return { title: old.title, press: wz(`Remove ${old.title} from my Orba…`, 'removeOld', { id: old.id }, { cls: 'danger' }) };
}
/** The places a Remove {t}… is offered from (bass and failedbass hide it: "pick another Bass first", or Lead, Chord). */
const REMOVE_FROM = new Set(['onorba', 'stopped', 'partial', 'failed', 'bass', 'failedbass']);
/** The remove forms of a row: only the statement may be in ans0 there. */
const REMOVE_FORMS = new Set(['removing', 'partlyremoved']);
/** The whyNotKey keys that leave Remove {t}… shown: the REMOVE screen's Main then goes through gated() (plan 4.1). */
const OPEN_KEYS = new Set([null, 'device', 'gate', 'orbaNotListed']);
const listLeft = (t, id) => act(`List what is left of ${t}…`, 'addsound.listSound', id);
/** { key, text } of the engine (null: it can run); a throw is a refusal, never a silent yes. */
const keyNow = (env, id, args) => {
  try { const k = env.whyNotKey(id, args); return k ? { key: k.key ?? 'other', text: String(k.text || '') } : null; } catch { return { key: 'other', text: 'This cannot run now. See Diagnostics.' }; }
};
const stateOf = env => { try { return (typeof env?.removeState === 'function' ? env.removeState() : env?.removeState) || null; } catch { return null; } };
const infoOf = (env, id) => { try { return (typeof env?.removeInfo === 'function' ? env.removeInfo(id) : null) || null; } catch { return null; } };
/**
 * SOUND's ans0 with the remove keys (plan 4.1): from a place a remove may start from, Remove from my Orba…. It opens the
 * REMOVE screen; a key that is not one of OPEN_KEYS hides it, with the key's text on the result line. null: no remove
 * press here. Simple removing (2026-12-07): no off-and-on statement is ever offered.
 */
function soundAns0(sel, place, c) {
  if (!REMOVE_FROM.has(place)) return null;
  const t = sel.title, k = keyNow(c.env, 'addsound.remove', { id: sel.id });
  const label = 'Remove from my Orba…';
  return wz(label, 'removeOpen', { id: sel.id }, { cls: 'danger', why: OPEN_KEYS.has(k?.key ?? null) ? null : k.text || 'This cannot run now.' });
}
const removingText = t => `Removing ${t} did not end. Some of its files may still be on your Orba.`;
// 6.9 item 36 (ODD-AND-REMOVED-LISTING): List what is left found files that are not the ones this app has: only a whole
// listing can tell what is left, so the text names it.
const oddLeft = (c, id) => { const l = c.A?.lastListSound; return !!l && l.id === id && l.result === 'odd'; };
const removingOddText = t => `The files of ${t} on your Orba are not the ones this app has, so the app cannot tell what is left of it. Press ${LIST_ORBA_LABEL}`;
const partlyOf = sel => { const m = /^partly removed (\d+) of (\d+)$/.exec(String(sel?.lastResult ?? '')); return m ? { left: +m[1], of: +m[2] } : null; };
const partlyText = sel => { const p = partlyOf(sel); return p ? `${plural(p.left, 'file')} of ${sel.title} ${p.left === 1 ? 'is' : 'are'} still on your Orba.` : `Part of ${sel.title} is still on your Orba.`; };
/** First-remove mode on this row: its settings file went, and Finish removing has not run yet (plan 2.6). */
const firstRemoveOf = (sel, c) => {
  const rs = stateOf(c.env), fr = rs?.firstRemove;
  return !!rs && !rs.removeProven && !!fr && fr.id === sel.id && !!fr.presetGoneAt && !fr.finishedAt;
};
const bassWords = c => String(c.dev.state?.bassName || '').trim() || 'the same Bass';
/** Plan 4.1: the first-remove text, naming both presses. */
export const firstRemoveText = (t, c) => `First time only: play your Orba. Then, with this app open, unplug it, switch it off and on, and plug it back in. If it starts and the Bass still plays ${bassWords(c)}, press ${RESTARTED_LABEL}, then Finish removing ${t}….`;
/** Plan 4.3 heldBack: the settings file is gone already; nothing ran. */
export const heldBackText = t => `${t}’s settings file is already gone. First time only: play your Orba. Then, with this app open, unplug it, switch it off and on, and plug it back in. Then press ${RESTARTED_LABEL}, and Finish removing ${t}….`;
/**
 * REFUSED's text by the refusal's key (SPEC 6.7, plan 4.3 and 4.4). Never a key, an 'internal: …' message or a file
 * name: subject is removeOutcomeOf's plain words. The over-refusals (4.4) say that the app keeps the sound to be safe.
 */
export function refusedText(lr = {}, t = lr?.title || 'the sound', part = lr?.part) {
  const k = lr?.key ?? null, subject = lr?.subject || null;
  // The removed sound's part (REFUSED passes the row's): its "pick another" words name that part.
  const w = wordOf(part);
  if (lr?.outcome === 'heldBack') return heldBackText(t);
  switch (k) {
    case 'notStarted': return [sentence(lr.text) || 'Nothing was sent to your Orba.', sentence(lr.next)].filter(Boolean).join(' ');
    case 'bassUnsure': return lr.hint === 'bassNotPlain' ? `The name of your ${w} now has letters the app cannot compare, so it cannot tell it apart from this sound. Pick another ${w} first.`
      : `The name of your ${w} now starts like ${t}’s, so the app cannot tell them apart. Pick a ${w} whose name does not start like ${t}’s.`;
    case 'otherUnread': return `${removeKeyText(k, t, { subject })} To be safe, ${t} stays.`;
    case 'songUses': return `${subject || 'A song'} uses ${t}, or a sound with the same name. To be safe, ${t} stays.`;
    case 'songUnread': return `${removeKeyText(k, t, { subject })} To be safe, ${t} stays.`;
    case 'stateUses': return `Your Orba keeps ${t} in a saved slot, or its name is also a word in your Orba’s saved settings. To be safe, ${t} stays.`;
    case 'notPlain': return `${t} has signs in its files that this app cannot check, so it cannot remove it.`;
    case 'restartDue': return lr.hint === 'timeUnread' ? timeUnreadText(t) : lr.hint === 'bassNotAnother'
      ? `Before and after the switch off and on, your Orba must play another Bass than ${t}. ${RESTART_DUE_TEXT}` : RESTART_DUE_TEXT;
    case 'restartState': return RESTART_STATE_TEXT;
    case 'internal': return ['The app stopped the remove: something in it was not as expected.', lr.mustList ? `Press List what is left of ${t}… to see what is still there.` : ''].filter(Boolean).join(' ');
    default: return removeKeyText(k, t, { subject, hint: lr?.hint ?? null, part: partOrBass(part) });
  }
}
/** The last remove of this row since the REMOVE place was opened (V.removeAfter, ms), or null. */
function freshRemove(c, sel) {
  const lr = c.A.lastRemove;
  if (!lr || !sel || lr.id !== sel.id) return null;
  const at = Date.parse(String(lr.at ?? ''));
  return Number.isFinite(at) && Number.isFinite(c.V.removeAfter) && at >= c.V.removeAfter ? lr : null;
}
const usedNow = c => {
  const rows = c.A.mySounds || [];
  return Number.isFinite(c.A.checklist?.spaceUsed) ? c.A.checklist.spaceUsed : spaceUsed(rows, { bassName: c.dev.state?.bassName });
};
/** REMOVE, "Remove {t} from your Orba?" (Remove 1 of 2). "up to" where fewer files may be there (plan 4.2). */
function REMOVE(c, sel, lr) {
  const t = sel.title, info = infoOf(c.env, sel.id);
  const bytes = Number(info?.totalBytes) || 0;
  const exact = info?.exact === true;
  const frees = bytes > 0 ? `This frees ${exact ? '' : 'up to '}${mbText(bytes)} on your Orba. ` : '';
  const X = {
    id: 'remove', key: 'remove', armKey: `remove:${sel.id}`, ...plainKicker('Remove 1 of 2'), title: `Remove ${t} from your Orba?`,
    text: `${frees}${t} stays on this PC, so you can send it again later.${c.A.checklist?.tick?.ticked === false ? ` ${SAFETY_LINE}` : ''}`,
    // After a Keep it in a confirm (the pre-check passed): nothing was removed.
    result: lr?.outcome === 'checked' ? 'Nothing was removed.' : '', resultCls: 'info',
    // This screen is the question: the press does not ask again (sure).
    main: act('Remove', 'addsound.remove', { id: sel.id, sure: true }, { cls: 'danger' }),
    alt: wz('Keep it', 'place', { place: 'sound' }), back: backTo('sound'), help: 'remove',
  };
  const g = gated(X, c.s, c.env);
  // A listing in this app run is missing (orbaNotListed): the same card as the `listed` item.
  if (g === X || g.id !== 'remove' || !g.main?.why) return g;
  return keyNow(c.env, 'addsound.remove', { id: sel.id })?.key === 'orbaNotListed' ? ORBAWAIT(X, 'listed', g.main.why, c.s, c.env) : g;
}
/** REMOVED, "{t} is off your Orba" (Remove 2 of 2), and its variants for nothing deleted and a partly removed sound. */
function REMOVED(c, sel, lr) {
  const t = sel.title;
  let title = `${t} is off your Orba`, text, key = 'removed', result = '', main = wz('Back to my sounds', 'place', { place: 'sounds' }), alt = null;
  if (lr.outcome === 'partly') {
    title = `${t} is partly removed`;
    if (lr.firstStop) { key = 'removed-first'; text = firstRemoveText(t, c); result = `Only the settings file of ${t} was deleted.`; }
    else { key = 'removed-partly'; text = lr.left != null ? `${plural(lr.left, 'file')} of ${t} ${lr.left === 1 ? 'is' : 'are'} still on your Orba.` : `Part of ${t} is still on your Orba.`; }
    // The next step is on the sound's own screen (Finish removing {t}…), so Main goes there.
    main = wz(`Back to ${t}`, 'place', { place: 'sound' });
  } else {
    text = lr.outcome === 'nothing' ? `None of ${t}’s files were on your Orba, so nothing was deleted.`
      : `Your sounds now use ${usedNow(c) > 0 ? mbText(usedNow(c)) : '0 MB'} of 200 MB. ${t} stays on this PC, so you can send it again later.`;
    // D5: files left that are not this app's: named by their plain words (never a file name).
    const diff = (lr.leftFiles || []).filter(f => f?.different).map(f => f.words).filter(Boolean);
    const k = diff.length || Number(lr.leftDifferent) || 0;
    if (k) result = `${plural(k, 'sound file')} on your Orba ${k === 1 ? 'was' : 'were'} not the ${k === 1 ? 'one' : 'ones'} this app has, so ${k === 1 ? 'it stays' : 'they stay'}${diff.length ? `: ${diff.slice(0, 3).join(', ')}${diff.length > 3 ? `, and ${diff.length - 3} more` : ''}` : ''}.`;
    const trash = act(`Move ${t} to the Recycle Bin…`, 'addsound.trash', null, { cls: 'danger' });
    if (typeof c.env.whyNot === 'function' && !c.env.whyNot(trash.id)) alt = trash;
  }
  return {
    id: 'removed', key, armKey: `${key}:${sel.id}`, ...plainKicker('Remove 2 of 2'), title, text, result, resultCls: result ? 'warn' : 'info',
    main, alt, ans0: null, back: backTo('sound'), help: 'remove',
  };
}
/** REFUSED, "Nothing was removed": the reason by its key (SPEC 6.7), and heldBack's variant (plan 4.3). */
function REFUSED(c, sel, lr) {
  const t = sel.title;
  return {
    id: 'refused', key: 'refused', armKey: `refused:${sel.id}`, ...plainKicker('My sounds'), title: 'Nothing was removed',
    text: refusedText(lr, t, partOf(sel)), main: wz(`Back to ${t}`, 'place', { place: 'sound' }), ans0: null, back: backTo('sound'), help: 'remove',
  };
}
/**
 * The remove place (V.place 'remove'): REMOVE, then after a run of this row since the place was opened, REMOVED or
 * REFUSED. A stop has its STOP screens first (pick()); after it, and with no remove form to start from, SOUND.
 */
function REMOVE_PLACE(c) {
  const sel = typeof c.env.selectedRow === 'function' ? c.env.selectedRow() : c.env.selectedRow || null;
  if (!sel) return SOUNDS(c);
  if (!removeOn(c.env)) return gated(SOUND(c), c.s, c.env);
  const lr = freshRemove(c, sel);
  if (lr) {
    if (lr.outcome === 'removed' || lr.outcome === 'nothing' || lr.outcome === 'partly') return REMOVED(c, sel, lr);
    if (lr.outcome === 'refused' || lr.outcome === 'heldBack') {
      // Files were deleted before the refusal, or only a listing can tell what is left: never "Nothing was removed".
      // The row's remove form on SOUND says what is next; the refusal's own words go on its result line (the review's
      // REFUSED-AFTER-DELETES).
      if (!(Number(lr.deleted) > 0 || lr.mustList)) return REFUSED(c, sel, lr);
      const g = gated(SOUND(c), c.s, c.env);
      return g.id === 'sound' && !g.result ? { ...g, result: refusedText(lr, sel.title, partOf(sel)), resultCls: 'warn' } : g;
    }
  }
  if (lr?.outcome === 'stopped' || REMOVE_FORMS.has(sel.recordKey || sel.stateKey)) return gated(SOUND(c), c.s, c.env);
  return REMOVE(c, sel, lr);
}
function SOUND(c) {
  const sel = typeof c.env.selectedRow === 'function' ? c.env.selectedRow() : c.env.selectedRow || null;
  if (!sel) return SOUNDS(c);
  const p = soundPlan(sel, c);
  // P5: a sound part way removed says only what is left (its first-remove text is long).
  const short = sel.stateKey === 'partial' || REMOVE_FORMS.has(p.place);
  const info = short ? '' : rowInfo(sel);
  return {
    // armKey: the key the arm guard follows. Another row under this screen (a page turn, a list read) is a
    // new screen for it: the guard re-arms, the title is said and the focus goes to Main.
    id: 'sound', key: 'sound', armKey: `sound:${sel.id}`, ...plainKicker('My sounds'), title: sel.title,
    text: [info ? sentence(info) : '', sel.noteName && !REMOVE_FORMS.has(p.place) ? `Note ${sel.noteName}.` : '', p.text].filter(Boolean).join(' '),
    result: p.result, resultCls: p.result ? 'warn' : 'info', ...jobErrOf(c, sel.id), main: p.main, alt: p.alt, ans0: p.ans0, place: p.place,
    ...(REMOVE_FORMS.has(p.place) ? { help: 'remove' } : {}),
    back: backTo('sounds'),
  };
}
const WAITING_IDS = new Set(['run', 'stop', 'heard', 'decide', 'orbawait']);
// K1: what covers every place until it ends (pick: a job, a stop, the Keep question).
// My sounds pressed on Help would only change the place under it, so the user would land on My sounds, not on
// what comes after it (USE after a send). While one of these is behind Help, Help has no My sounds, and its
// line says when My sounds opens (finish: the hidden rule, said on the result line and in the where line).
export const JOB_WORD = Object.freeze({ saving: 'send', sending: 'send', loading: 'load', checking: 'check', listing: 'list', removing: 'remove' });
const SOUNDS_LATER = Object.freeze({
  run: c => `My sounds opens when the ${JOB_WORD[c.j.phase] || 'job'} ends.`,
  stop: () => 'My sounds opens when the check has passed.',
  heard: () => 'My sounds opens when you have answered.',
  decide: () => 'My sounds opens when you have decided.',
});
function HELP(c) {
  const key = validTopic(c.V.helpTopic) || validTopic(c.A.helpSection) || 'now';
  const i = HELP_TOPICS.findIndex(x => x.key === key);
  const tp = HELP_TOPICS[i];
  // The screen Help covers: the place it was opened from (My sounds, one sound, the file list…), or what
  // covers that place now (a job, a stop, a question). Back and "Back to X" go there.
  const from = helpFrom(c.V);
  const behind = screenFor(c.s, { ...c.V, place: from }, c.env);
  const text = tp.text({ s: c.s, env: c.env, behind });
  const backName = behind.id === 'sounds' ? 'My sounds' : behind.title;
  const at = n => HELP_TOPICS[(i + n + HELP_TOPICS.length) % HELP_TOPICS.length].key;
  const extras = [
    wz('Previous topic', 'helpTopic', { key: at(-1) }, { slot: 'helpPrev', icon: 'left' }),
    wz('Next topic', 'helpTopic', { key: at(1) }, { slot: 'helpNext', icon: 'right' }),
  ];
  return {
    id: 'help', key: key === 'now' ? 'help' : `help-${key}`, ...plainKicker(`Help · ${i + 1} of ${HELP_TOPICS.length}`), title: tp.title,
    helpText: text, topic: key, extras,
    // sentence(): a title that is a question gets no second stop.
    result: WAITING_IDS.has(behind.id) ? `Waiting for you: ${sentence(behind.title)} Press Back to see it.` : '', resultCls: 'warn',
    // My sounds is named by its place (its title says what to do there: "Open one of your sounds").
    main: wz(`Back to ${backName}`, 'place', { place: from }), back: backTo(from), helpSelf: true, R: true,
    focus: 'helpbox', help: key, behind: { key: behind.key, id: behind.id, title: behind.title },
    sayLine: `Help, ${i + 1} of ${HELP_TOPICS.length}: ${sentence(tp.title)} ${sentence(text)} Press Next topic for the next one. Press Back to go back to ${sentence(backName)}`,
    // J7: "What to do now" says the Enter sentence of the screen under Help, as Help says it: named exactly,
    // so Where am I? with the focus on another button takes it out whole ("St. Louis", "1.5 s").
    enterSay: key === 'now' ? onHelp(enterSentence(behind)) : '',
    // K3: with the focus off "Back to X" (a click on Where am I?), Enter no longer goes back: that sentence
    // becomes this one, so the line still says the next step on the screen behind, by its name.
    mainSay: key === 'now' && mainSentence(behind) ? `Press Back to go back, then press ${vn(behind.spots.main.label)}.` : '',
    // L1: the result line is one line (.as-facts). When it says when My sounds opens, "Press Back to see it."
    // gives way to that (Main, "Back to X", and the where line still say the way back), so it fits also
    // under the longest title ("Unplug the Orba, then plug it back in") and a 9-letter name.
    ...(SOUNDS_LATER[behind.id] ? { soundsWhy: SOUNDS_LATER[behind.id](c), soundsSaid: true, soundsResult: `Waiting for you: ${sentence(behind.title)}` } : {}),
  };
}

// =====================================================================================================
// screenFor (§3.2) and the shared defaults
// =====================================================================================================

function pick(c) {
  const { s, V, env, A, j, d, ll, rec, row } = c;
  if (typeof env.whyNot !== 'function') return NOSTART();
  if (V.place === 'help') return HELP(c);                                   // never covered
  if (j.phase && j.phase !== 'idle') return RUN(c);
  if (A.latch || A.latchStopped) return STOP(c);
  // The first sound of a part from this app that the Orba names: first the question whether it plays (HEARD).
  if (undecidedNow(s)) return heardPending(s) ? HEARD(c) : DECIDE(c);
  if (A.loadNext) return RUN(c);                                           // a new sound's load starts after its send
  if (V.place === 'sounds') return SOUNDS(c);
  if (V.place === 'sound') return gated(SOUND(c), s, env);
  if (V.place === 'remove') return REMOVE_PLACE(c);                       // P5 (SPEC 6.7)
  const fin = step4Side(rec);
  if (fin && V.skipFinish !== fin.args.id) return gated(FINISH(c, fin), s, env);
  if (V.place === 'files' || d.phase !== 'ready') return FILES(c);
  // PART (step 2): until a part is chosen; a name that is one of My sounds has its own part. SEND's Back comes here.
  if (V.place === 'part' || (!d.part && !(row && row.source))) return PART(c);
  if (V.place === 'edit' || !d.nameStem) return EDIT(c);
  // The name is taken for the chosen part (a stock or library name, or the part's sound now): EDIT says so.
  if (!row && d.part && typeof env.takenBy === 'function' && env.takenBy(d.nameStem, d.part)) return EDIT(c);
  // Kept, and the Orba still plays it; put back (or another sound of its part since), and the Orba plays another one.
  // Otherwise the row's own state says what is true now (its part's sound changed later on the Sounds screen).
  const nowName = row ? reportedBass(c, partOf(row)) : '';
  const playing = !!row && !!nowName && norm(nowName) === norm(row.title);
  if (ll && row && ll.id === row.id && ll.decision === 'kept' && playing) return DONEKEPT(c);
  // Put back (or "Use the stock Bass now"): DONEBACK names only the Bass the Orba reports, also when it
  // still reports this sound, so a Keep that was never confirmed is never claimed (DONEKEPT) for it.
  if (ll && row && ll.id === row.id && ll.decision === 'putBack') return DONEBACK(c);
  if (row?.stateKey === 'bass') return DONEKEPT(c);
  if (row?.stateKey === 'failed' || row?.stateKey === 'failedbass') return SOUNDFAILED(c);
  // The first sound of its part from this app loads in its own step (FIRST, DESIGN D2).
  if (row?.source === 'app' && row.stateKey === 'onorba') return gated(firstNow(env, partOf(row)) ? FIRST(c) : USE(c), s, env);
  // A name that belongs to a Connect sound (or an unfinished one) is never this app's to send: "Type another name."
  if (row && (row.source === 'connect' || row.stateKey === 'partial')) return EDIT(c);
  return gated(SEND(c), s, env);                                            // no row, or a stopped / pc row
}

/** Every press on a screen: the spots, the extras and the list (cells, filters, pager, folder). */
export function buttonsOf(screen) {
  const out = [];
  if (!screen) return out;
  for (const n of SPOT_NAMES) if (screen.spots?.[n]) out.push(screen.spots[n]);
  for (const x of screen.extras || []) if (x && x.kind !== 'input') out.push(x);
  const l = screen.list;
  if (l) {
    for (const x of [...(l.filters || []), ...(l.cells || []), l.prev, l.next, l.folder]) if (x) out.push(x);
  }
  return out;
}
const shown = b => !!b;
function finish(X, c) {
  const { s, A, j, env } = c;
  const none = !!X.nospots;
  const topic = X.help || helpTopicFor(X, s);
  // Help opens at the card's own topic when it names one (F7); a topic the engine left in helpSection
  // (the restart topic after a sound did not work) only when the card names none.
  const helpAt = X.help ? validTopic(X.help) || topic : validTopic(A.helpSection) || topic;
  const spots = {
    stop: !none && j.phase === 'sending'
      ? act(j.stopRequested ? 'Stopping after this file…' : 'Stop after this file', 'addsound.stop', null, j.stopRequested ? { why: STOP_TEXT } : {}) : null,
    ans0: X.ans0 || null,
    ans1: X.ans1 || null,
    alt: X.alt || null,
    main: X.main || null,
    back: none ? null : X.back || null,
    // G3: a bar spot that opens the screen already shown (My sounds on My sounds, Help on Help), or does
    // exactly what Back does there (My sounds where Back goes to My sounds: one sound, Help opened from
    // My sounds), is gone: two spots for one thing, or one that only says "This is My sounds".
    sounds: none || X.soundsSelf || X.back?.args?.place === 'sounds' ? null
      : wz(BAR.sounds, 'place', { place: 'sounds' }, X.soundsWhy ? { why: X.soundsWhy } : {}),
    help: X.helpSelf ? null : wz(BAR.help, 'help', { topic: helpAt }),
    report: !none && X.R ? act(BAR.report, 'addsound.report') : null,
    where: wz(BAR.where, 'where'),
  };
  const screen = {
    key: X.key || X.id, armKey: X.armKey || X.key || X.id, id: X.id, kicker: X.kicker || '', steps: X.steps || null, mock: !!env.flags?.mock,
    title: X.title || '', text: X.text || '', result: X.result || '', resultCls: X.result ? X.resultCls || 'info' : '',
    facts: X.facts || '', factsCls: X.factsCls || '',
    extras: X.extras || [], list: X.list || null, progress: X.progress || null, helpText: X.helpText ?? null, block: !!X.block,
    editOk: X.editOk, behind: X.behind || null, guards: X.guards || null, repaintAt: X.repaintAt ?? null,
    // SOUND (4.2): the place of the sound shown (the record's for "Not found"); the shot hook checks it.
    place: X.place || null,
    // Why My sounds' list cannot be opened now (a job, a stop, a question): the view's cover tiles say it too.
    soundsWhy: X.soundsWhy || null,
    spots, ...Object.fromEntries(['stop', 'ans0', 'ans1', 'alt', 'main', 'back', 'sounds', 'report'].map(n => [n, spots[n]])),
    help: topic, escSay: X.escSay || '', sayLine: X.sayLine || '', enterSay: X.enterSay || '', mainSay: X.mainSay || '',
  };
  // Every engine press gets its refusal now (null: allowed); a view press is allowed unless the card says why.
  const ask = typeof env.whyNot === 'function';
  for (const b of buttonsOf(screen)) {
    if (b.why !== undefined) continue;
    b.why = b.id && ask ? env.whyNot(b.id, b.args) || null : null;
  }
  // A refused bar spot is gone, never dimmed (F1/F2): only Main and the answers show a refusal. So is a
  // refused Stop ("Stopping after this file…" once it was pressed): it can never be pressed again in this
  // send, and the screen's text says it is stopping.
  for (const n of [...BAR_SPOTS, 'stop']) {
    if (!spots[n]?.why) continue;
    // K1: Help says when its My sounds opens again (a job, a stop or a question behind it covers every place).
    if (n === 'sounds' && X.soundsSaid) {
      const w = sentence(spots[n].why);
      screen.result = [X.soundsResult ?? screen.result, w].filter(Boolean).join(' ');
      if (!screen.resultCls) screen.resultCls = 'warn';
      screen.sayLine = [screen.sayLine, w].filter(Boolean).join(' ');
    }
    spots[n] = null;
    if (n === 'back' || n === 'sounds' || n === 'report' || n === 'stop') screen[n] = null;   // the copies on the screen (screen.help is the topic)
  }
  // C1 (SPEC 3.3): the screen says why a press is hidden, once. On a list screen the cells cover the result
  // rectangle, so the reason goes on the facts line (it replaces the checks there).
  const sayWhy = why => {
    const w = sentence(why);
    if (!w || `${screen.text} ${screen.result} ${screen.facts} ${screen.list?.msg || ''}`.replace(/\s+/g, ' ').includes(w)) return;
    if (screen.list) { screen.facts = w; screen.factsCls = 'warn'; return; }
    screen.result = [screen.result, w].filter(Boolean).join(' ');
    if (!screen.resultCls || screen.resultCls === 'info') screen.resultCls = 'warn';
  };
  // C1: while a Bass sound loads through the library (V.libLoad: DECIDE's or SOUND's way back), the screen's own
  // presses are hidden by the view; the line says what loads and that they come back (DECIDE says it itself).
  if (LIB_BUSY[c.V.libLoad] && X.id !== 'decide') sayWhy(`${LIB_BUSY[c.V.libLoad](c.ll || {})} The buttons come back when it is done.`);
  // A refused Alt is gone (DONEBACK's "Use X as my Bass…" with the Orba unplugged); the line says why.
  if (spots.alt?.why) { sayWhy(spots.alt.why); spots.alt = null; screen.alt = null; }
  // A refused extra is gone too (EDIT's note buttons at the end of the range: the buttons themselves say it).
  screen.extras = screen.extras.filter(x => !x || x.kind === 'input' || !x.why);
  // G1: an answer refused for a reason that is not a wait that ends by itself (timed: the 3 s wait, Keep in
  // a click burst, a Bass sound loading) is gone too, e.g. with the Orba unplugged on DECIDE. The
  // line then says why and what to do: the card's result names the reason, else it is added here.
  for (const n of ANSWER_SPOTS) {
    const b = spots[n];
    if (!b?.why) continue;
    sayWhy(b.sayAs || b.why);
    // C1: a timed answer (the wait, a click burst, a Bass sound loading) is hidden and comes back by itself:
    // it stays on the screen as gone, so the view keeps its place and the where line can name it.
    if (b.timed) { b.gone = true; continue; }
    spots[n] = null;
    screen[n] = null;
  }
  // C1: Main that cannot run now is hidden (gone), never dimmed: Enter then presses nothing, and the line
  // says why. List cells, filters and pages that cannot be pressed now are hidden the same way.
  if (spots.main?.why) { spots.main.gone = true; sayWhy(spots.main.sayAs ?? spots.main.why); }
  for (const b of buttonsOf(screen)) if (b.why && !b.gone && b !== spots.main && !SPOT_NAMES.some(n => spots[n] === b)) b.gone = true;
  const live = b => shown(b) && !b.gone;
  // The focus never lands on a hidden button: with Main gone it is the frame (SPEC 3.3), so a held Enter
  // or a key press never reaches another spot by itself.
  // A screen's own choice (ORBAWAIT-orba's Main) never puts it on a hidden press either.
  const autoFocus = live(spots.main) ? 'main' : spots.main ? 'frame' : live(spots.alt) ? 'alt' : 'frame';
  const hiddenAsk = (X.focus === 'main' && !live(spots.main)) || (X.focus === 'alt' && !live(spots.alt));
  screen.focus = X.focus && !hiddenAsk ? X.focus : autoFocus;
  screen.enter = enterFor(screen);
  screen.esc = X.esc !== undefined ? X.esc : spots.back ? 'back' : null;
  return screen;
}

/**
 * The screen to show (§3.2): a pure function of the store, the view's own few choices (V) and env
 * { whyNot, isEnabled, selectedRow, claimed, takenBy(stem, part), rangeText, rangeHz, tabPart, flags, now }.
 * V: { place: 'flow'|'files'|'part'|'edit'|'sounds'|'sound'|'help', skipFinish, filter, page,
 * focusIdx, tried, listing, reading, fromList, soundFocus, partFocus, helpTopic }.
 */
export function screenFor(s = {}, V = {}, env = {}) {
  const c = ctxOf(s, V, env);
  return finish(pick(c), c);
}
/**
 * The list My sounds shows (SOUNDS' list: count, cells, pager), whatever card is up: the view shows your
 * sounds as cover tiles beside every card but the file list. Its presses are view presses (openSound) and
 * the engine's paging; the view adds the reason they cannot run now (screen.soundsWhy).
 */
export function mineList(s = {}, V = {}, env = {}) {
  return SOUNDS(ctxOf(s, V, env)).list;
}

// =====================================================================================================
// Enter, Esc, "Go back to the app", and the where-am-I line (§2.6, §3.3, §3.4)
// =====================================================================================================

/** What Enter on the frame does: 'main' (Main is shown and does something) or 'where'. Never an answer. */
export function enterFor(screen) {
  const m = screen?.spots?.main ?? screen?.main;
  return m && !m.gone && (m.id || m.wz) ? 'main' : 'where';
}
/**
 * C1 (SPEC 3.3): the where line's sentence while Main is hidden: "Enter does nothing yet: <reason>" ('' when
 * it is not). A reason the screen's text or result line says already (STOP's "Now:" step) is not said again:
 * then it is "Enter does nothing yet." alone, so no sentence is said twice.
 */
export function enterNothing(screen) {
  const m = screen?.spots?.main;
  if (!m?.gone) return '';
  const w = sentence(m.why);
  const said = `${screen.text || ''} ${screen.result || ''} ${screen.list?.msg || ''} ${screen.sayLine || ''}`.replace(/\s+/g, ' ');
  return w && !said.includes(w) ? `Enter does nothing yet: ${w}` : 'Enter does nothing yet.';
}
/**
 * Does the focus stay where it is when the screen changes from prev to next (both screens)? Only when
 * the screen is the same one: Help's topic changed (Next topic, Previous topic), only the short wait
 * of the answer screen ended (decide-wait -> decide), or the file list changed
 * state (a filter pressed, a file read, "Look again": files, files-looking, files-reading, files-empty),
 * so a pressed filter or a row that could not be read keeps the focus (§5.3). The view keeps the focus
 * then only if it is on a shown button in the frame; the arm guard still re-arms (F10, F11).
 */
export function focusStays(prev, next) {
  if (!prev || !next || prev.key === next.key) return false;
  if (prev.id === 'help' && next.id === 'help') return true;
  if (prev.id === 'files' && next.id === 'files') return true;
  return prev.id === next.id && prev.key === `${next.key}-wait`;
}
/**
 * What Esc does now (§3.3): 'stop' | 'busy' | 'back' | 'done' | 'say' | null. A take, replay, scene or
 * port check (sideBusy) keeps Esc, except that a send's Stop wins on every screen but Help. Esc never empties EDIT's name
 * box (that left the user on EDIT with no name and no Back): there it is Done, as Enter and Main are.
 */
export function escapeFor({ phase = 'idle', stopRequested = false, sideBusy = false, screen = null } = {}) {
  // J1: Esc closes the topmost thing. Help covers the job's screen, so Esc there leaves Help (its Back),
  // never stops the job; the Stop spot stays on Help while a sound is sent.
  if (screen?.id === 'help') return sideBusy ? null : screen.esc || null;
  if (phase === 'sending' && !stopRequested) return 'stop';
  if (sideBusy && phase !== 'sending') return null;
  if (screen?.id === 'run') return 'busy';
  return screen?.esc || null;
}
/**
 * The spot "Go back to the app" focuses (§2.6): the one holding the engine's target (Put back also
 * matches Use the stock Bass now). An answer is never focused by itself: then it is the screen's own
 * automatic focus (Main, "Say what to do", on the question screen).
 */
export function goBackSpot(screen, target) {
  const ids = target === 'addsound.putBack' ? ['addsound.putBack', 'addsound.stockNow'] : [target];
  for (const n of ['main', 'alt', 'ans0', 'ans1']) {
    const b = screen?.spots?.[n];
    if (b?.id && ids.includes(b.id)) return ANSWER_SPOTS.includes(n) ? screen.focus : n;
  }
  return screen?.focus || 'frame';
}
/** "Go back to the app": the place becomes the flow; -> { V, screen, focus } for the view. */
export function goBack(s, V = {}, env = {}, target = null) {
  const V2 = { ...V, place: 'flow' };
  const screen = screenFor(s, V2, env);
  return { V: V2, screen, focus: goBackSpot(screen, target) };
}
/**
 * The where line's "Press Enter …" sentence, exactly as it is said. '' when the screen does not name it
 * (a line of its own words): whereForFocus then finds it by its words.
 */
export function enterSentence(screen) {
  if (!screen) return '';
  if (screen.spots?.main?.gone) return enterNothing(screen);
  if (screen.sayLine) return screen.enterSay || '';
  const m = screen.spots?.main;
  return m && m.id !== 'addsound.say' && !m.why ? `Press Enter for ${vn(m.label)}.` : '';
}
/**
 * Where am I? with the focus off Main (a click on Where am I? puts it there): Enter no longer presses Main,
 * so the Enter sentence becomes this one, which names Main by its place, and the line still says the next
 * step. '' when Main is not said as the next step (none, "Say what to do", or one that cannot run now).
 * On Help (K3), whose Main only goes back: the next step of the screen behind it, "Press Back to go back, then
 * press X." (its 'What to do now' topic only; '' when the screen behind has no such step).
 */
export function mainSentence(screen) {
  if (screen?.id === 'help') return screen.mainSay || '';
  const m = screen?.spots?.main;
  if (!m || m.gone || m.id === 'addsound.say' || m.why) return '';
  return `Press ${vn(m.label)} at the bottom right.`;
}
/**
 * The spoken where-am-I line (§3.4): what the screen says, the answers, and what Enter or another
 * press does. No sentence ends with two dots.
 */
export function where(screen, s = {}, env = {}) {
  if (!screen) return '';
  const mock = screen.mock || env?.flags?.mock ? 'Simulated Orba. ' : '';
  // C1: a screen of its own words (FILES while a file is read) with Main hidden still says Enter does nothing yet.
  if (screen.sayLine) return `${mock}${screen.sayLine} ${enterNothing(screen)}`.replace(/\s+/g, ' ').trim();
  const sp = screen.spots || {};
  const parts = [screen.kicker, screen.title, screen.text, screen.result].map(sentence).filter(Boolean);
  // A hidden answer (C1: it comes back by itself) is not named; the result line says when it shows.
  const a0 = sp.ans0?.gone ? null : sp.ans0, a1 = sp.ans1?.gone ? null : sp.ans1;
  // Both hidden for one reason: said once (not again when the result line said it already).
  const both = a0?.why && a1?.why && !sentence(screen.result).includes(sentence(a0.why)) ? ` ${sentence(a0.why)}` : '';
  // "Choose one" once: a text that says "choose one of the two answers" already only names them (G4).
  if (a0 && a1) parts.push(`${/\bchoose one\b/i.test(screen.text) ? 'The two answers:' : 'Choose one:'} ${vn(a0.label)}, or ${vn(a1.label)}.${both}`);
  const m = sp.main;
  const saysMain = !!m && m.id !== 'addsound.say';
  // C1: Main hidden: "Enter does nothing yet: <reason>" (SPEC 3.3); a reason said already is not said again.
  if (saysMain) parts.push(m.gone ? enterNothing(screen) : enterSentence(screen));
  if (sp.alt) parts.push(`Or press ${vn(sp.alt.label)}.`);
  // One answer alone (DECIDE with no way back): named after what Enter does.
  const one = a0 && a1 ? null : a0 || a1;
  if (one) parts.push(`${saysMain || sp.alt ? 'Or press' : 'Press'} ${vn(one.label)}.`);
  if (!m && !sp.alt && !a0 && !a1) parts.push('Nothing to press now.');
  return `${mock}${parts.join(' ')}`.replace(/\s+/g, ' ').trim();
}
