// My sounds, one step at a time: the renderer of the screen model (views/mysounds-model.js).
// It is the Sounds page in mode 'mine' (SPEC 3.1): views/sounds.js mounts it through mountMySounds(el, ctx)
// and unmounts it when the mode changes; it is not in VIEWS. Its state V (the place, the filter, the
// focus) is module-level, so it survives a remount. The default place is 'sounds' (MINE, the list).
// mount() builds one fixed frame (.as > .wz) with 10 persistent spot buttons and the text areas, all
// placed once from SPOTS / AREAS in --u units, so the same button is always in the same place at a
// given window size. paint() writes whatever screenFor() returns: labels, data-action / data-wz,
// aria-label and .as-gone (hidden, space kept). C1 (SPEC 3.3): a press that cannot run now is hidden with
// its reason on the screen, never dimmed: no frame button ever has aria-disabled="true", and app.js's
// generic aria-disabled loops skip the frame (.wz). Nothing here decides which screen is up.
// Rules kept here (redesign spec §2.6): presses on the screen's own spots are dropped for 700 ms after
// the screen changed (the arm guard); a refused press says why and runs nothing; Enter on the frame
// runs the screen's Enter (Main, or the where line); Esc is escapeFor(); the focus moves only when the
// screen changes and the focus was in the frame (never out of the nav); the question screen keeps
// its answers out of every automatic focus; the view repaints after app.js's aria-disabled sync.
// One press has a confirm of the view's own: "All four are true".
// Space is the looper key; Home, End, PageUp, PageDown and F6-F12 belong to the user's tools.
import { prettyKey } from '../input.js';
import { MAX_FILE_BYTES, TOO_BIG, TICK_STATEMENTS, KEEP_WAIT_MS, busyEscText, focusTargetFor } from '../engines/addsound.js';
import { sawWav, starterWav, MOCK_LISTING, mockBytes, STARTERS } from '../../core/starters.js';
import {
  SPOTS, SPOT_NAMES, AREAS, ARMED_SPOTS, UNARMED_EXTRAS, SCREEN_ARM_MS, screenFor, where, enterSentence, mainSentence, escapeFor, goBackSpot, pressPlan, gridMove,
  FILTERS, fileRows, fileKey, ipcMessage, visibleName, showKeepingFocus, focusStays, CONNECT_UNCHECKED_TITLE, CONFIRMED_IDS, OWN_CONFIRM_IDS,
  canRetry, needsRelist, lastingProblem, listedProblem, triedText,
} from './mysounds-model.js';

// The screen model (screenFor, SPOTS, the moved helpers and the rest) is re-exported, so the tests that
// load this view find everything here.
export * from './mysounds-model.js';
// The screenshot hook's test sound lives in core/starters.js; re-exported for the tests that load this view.
export { sawWav };

const STYLE_ID = 'as-style';
const u = n => `calc(${n} * var(--u))`;
const CSS = `
#main:has(> .view > .as) { padding: 12px 16px; }
/* While Add sound is up, the header's status line holds two lines (the slot is 44px tall, so nothing moves):
   a result said only there ("Check again", the arm guard, a refused press) is read in full, not cut at ~45 characters. */
body:has(.as) #statusLine { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-height: 19px; overflow-wrap: break-word; }
#main > .view:has(> .as) { height: 100%; }
.as { --u: 8px; height: 100%; min-height: 0; }
@media (min-width: 1300px) and (min-height: 830px) { .as { --u: 10px; } }
@media (max-width: 1087px), (max-height: 687px) { .as { --u: 7px; } }
.as .as-gone { visibility: hidden; }
.wz { position: relative; width: ${u(104)}; height: ${u(62)}; color: var(--text); font-family: var(--font); }
.wz:focus { outline: none; }
.wz.drag { outline: 1px dashed var(--edge); outline-offset: 4px; }
.wz > [data-spot], .wz > [data-area] { position: absolute; box-sizing: border-box; margin: 0; min-width: 0; }
.wz :focus-visible { outline: 3px solid var(--focus); outline-offset: -4px; }

/* text areas */
.as-kick { display: flex; align-items: center; gap: ${u(1.5)}; font-size: ${u(2)}; line-height: ${u(3)}; color: var(--text-2); white-space: nowrap; overflow: hidden; }
.as-kick .k { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.as-kick .mock { flex: none; margin-left: auto; color: var(--text-3); }
.wz .steps { flex: none; display: inline-flex; align-items: center; gap: ${u(0.5)}; }
.wz .steps i { width: ${u(1.75)}; height: ${u(1.75)}; border: 1px solid var(--edge); display: inline-block; box-sizing: border-box; }
.wz .steps i.done { background: var(--lit); border-color: var(--lit); }
.wz .steps i.now { border: 2px solid var(--lit); }
.wz .steps i.bad { background: var(--warn); border-color: var(--warn); }
.as-title { font: 600 ${u(3.5)}/${u(5)} var(--font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text); }
.as-text { font-size: ${u(2.5)}; line-height: ${u(3.25)}; color: var(--text); white-space: pre-line; overflow-wrap: break-word; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.as-result { font-size: ${u(2.25)}; line-height: ${u(2.75)}; color: var(--text-2); overflow-wrap: break-word; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.as-result.warn, .as-facts.warn, .as-cell.warn small { color: var(--warn); }
.as-result.bad { color: var(--danger); }
.as-block { font-size: ${u(2.25)}; line-height: ${u(3)}; color: var(--text); white-space: pre-line; overflow: hidden; }
.as-facts { font-size: ${u(2)}; line-height: ${u(3.5)}; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.as-msg { font-size: ${u(2.25)}; line-height: ${u(3)}; color: var(--text-2); overflow: hidden; }
/* MINE's part line (SPEC 4.1): two lines in the count area, in the frame's own text colour (no part colours) */
.as-count { font-size: ${u(2.25)}; line-height: ${u(3)}; padding-top: ${u(1)}; color: var(--text); overflow-wrap: break-word; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.as-bar { background: var(--panel-2); }
.as-bar > i { display: block; height: 100%; width: 0; background: var(--lit); }
.as-barline { font-size: ${u(2)}; line-height: ${u(3)}; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.as-helpbox { overflow-y: auto; padding: ${u(0.5)} ${u(1)} ${u(0.5)} 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: ${u(2.25)}; line-height: ${u(3)}; color: var(--text); white-space: pre-line; overflow-wrap: break-word; }
.as-helpbox::-webkit-scrollbar { width: 12px; }
.as-helpbox::-webkit-scrollbar-track { background: var(--bg-2); }
.as-helpbox::-webkit-scrollbar-thumb { background: var(--edge); border: 3px solid var(--bg-2); }
.as-helpbox::-webkit-scrollbar-button { display: none; }

/* buttons: every rectangle comes from SPOTS / AREAS (inline left, top, width, height) */
.wz .btn { min-height: 0; min-width: 0; padding: 0 ${u(1.5)}; gap: ${u(1)}; line-height: 1.2; font-size: ${u(2.25)}; }
/* line-height 1.3: the font's own height fits in the line box, so a one-line label never scrolls */
.wz .btn .lab { flex: 1 1 auto; min-width: 0; line-height: 1.3; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; white-space: normal; overflow-wrap: break-word; text-align: center; }
.wz .btn .kb { flex: none; font: 600 ${u(1.75)} var(--font); opacity: .75; }
.wz .btn .kb:empty { display: none; }
/* a spot never moves, also while it is pressed (styles.css nudges .btn:active by 1px) */
.wz .btn:active, .wz .btn:active:not(:disabled):not([aria-disabled="true"]) { transform: none; }
.wz [data-spot="ans0"], .wz [data-spot="ans1"] { font-size: ${u(2.5)}; font-weight: 700; border: 2px solid var(--edge); }
.wz [data-spot="alt"], .wz [data-spot="main"] { font-size: ${u(2.75)}; font-weight: 700; }
.wz [data-spot="alt"] { border: 2px solid var(--edge); }
.wz .btn[data-spot="main"] { background: var(--lit); color: var(--lit-ink); border: 2px solid var(--lit); }
.wz .btn[data-spot="main"]:hover:not([aria-disabled="true"]) { background: var(--text); border-color: var(--text); }
.wz .btn[data-spot="stop"] { border: 1px solid var(--danger); }
.wz .btn.danger { color: var(--danger); }
.as-ic { flex: none; width: ${u(1.5)}; height: ${u(1.5)}; background: currentColor; }
.as-ic.none { display: none; }
.as-ic.down { clip-path: polygon(0 18%, 100% 18%, 50% 88%); }
.as-ic.up { clip-path: polygon(50% 12%, 100% 82%, 0 82%); }
.as-ic.play { clip-path: polygon(12% 0, 100% 50%, 12% 100%); }
.as-ic.stop { width: ${u(1.4)}; height: ${u(1.4)}; }
.as-ic.left { clip-path: polygon(100% 0, 100% 100%, 0 50%); }
.as-ic.right { clip-path: polygon(0 0, 100% 50%, 0 100%); }
.wz .as-input { width: 100%; height: 100%; min-width: 0; padding: 0 ${u(1.5)}; border: 1px solid var(--edge); background: var(--bg-2); color: var(--text); font-size: ${u(2.5)}; user-select: text; }
.wz .as-filter { position: absolute; box-sizing: border-box; padding: 0 ${u(0.5)}; font-size: ${u(2)}; }
.wz .as-filter[aria-checked="true"] { background: var(--lit); border-color: var(--lit); color: var(--lit-ink); }
.wz .as-cell { flex-direction: column; align-items: stretch; justify-content: center; gap: ${u(0.25)}; padding: 0 ${u(1.5)}; text-align: left; }
.wz .as-cell b, .wz .as-cell small { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wz .as-cell b { font-size: ${u(2.25)}; font-weight: 700; }
.wz .as-cell small { font-size: ${u(1.75)}; font-weight: 400; color: var(--text-2); }
/* a row that gave a problem: its line 2 says it in the warning colour (after the rule above, so it wins),
   in up to two lines, so a long reason ("This file is too long (over 10 minutes). Cut it shorter first.") is not cut.
   Its three lines are set closer (no gap, line height 1.1: 6.3u of the cell's 8u), so they sit inside the border
   with room above and below, centred as every row's text is, at every size (H1). The rectangle stays the same. */
.wz .as-cell.warn { gap: 0; }
.wz .as-cell.warn b { line-height: 1.1; }
.wz .as-cell.warn small { color: var(--warn); white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-height: 1.1; }
/* FILES and My sounds: the row Main uses (thick, flat, square); 3px less padding than look.css's 1px edge, so its text stays put */
.wz .btn.as-cell[aria-current="true"], .wz .btn.as-cell[aria-current="true"]:hover:not(:disabled):not([aria-disabled="true"]) { border: 4px solid var(--text); padding: 0 calc(${u(1.5)} - 3px); }
/* J6: the row Main uses with a problem (a file that could not be read, or is no longer listed) inside the 4 px mark:
   its three lines are set at line height 1 (name 2.25u + 2 x 1.75u = 5.75u of the cell's 8u less 8 px), so at least
   5 px of room stays above and below at 1088x688 and 1360x860. The ink of a descender may go past a line box, so
   the clip is moved out by 3 px (overflow-clip-margin), which is still inside the room. The rectangle stays the same. */
.wz .as-cell.warn[aria-current="true"] b, .wz .as-cell.warn[aria-current="true"] small { line-height: 1; overflow: clip; overflow-clip-margin: 3px; }
/* F11 + K2: a confirm over this screen is placed by the frame, never by the window or by the length of its text,
   so neither Yes nor No ever lies over a spot's centre (the shot report checks every spot's centre).
   --fx, --fy: the frame's top left in the window: the nav column (216px; 92px from 900px wide down, 88px from
   600px) and the header row (64px; 60px from 560px high down), plus #main's padding on this screen (16px, 12px).
   --u: the frame's own unit, at the same window sizes as .as. The dialog is centred over the frame's middle
   (52u). Its row of two buttons is centred there too, at most 54u - 32px wide, so it ends 16px or more from
   Alt's and Main's middles (25u and 79u from the frame's left: the answers' are there too). The row's bottom is
   level with Main's bottom (52u from the frame's top): the bar's middles are below it, Stop's above it. 25px:
   the dialog's padding (24px) and border (1px, look.css) under the row. A longer text makes the dialog grow
   upward; once it would pass the top of the window (8px), the text scrolls inside it. */
body:has(.as) .modal-back { --u: 8px; --fx: 232px; --fy: 76px; }
@media (min-width: 1300px) and (min-height: 830px) { body:has(.as) .modal-back { --u: 10px; } }
@media (max-width: 1087px), (max-height: 687px) { body:has(.as) .modal-back { --u: 7px; } }
@media (max-width: 900px) { body:has(.as) .modal-back { --fx: 108px; } }
@media (max-width: 600px) { body:has(.as) .modal-back { --fx: 104px; } }
@media (max-height: 560px) { body:has(.as) .modal-back { --fy: 72px; } }
body:has(.as) .modal { position: absolute; left: calc(var(--fx) + 52 * var(--u) - min(320px, 46vw)); bottom: calc(100% - var(--fy) - 52 * var(--u) - 25px); max-height: calc(var(--fy) + 52 * var(--u) + 25px - 8px); display: flex; flex-direction: column; }
body:has(.as) .modal > h3, body:has(.as) .modal > .actions { flex: none; }
body:has(.as) .modal > p { flex: 0 1 auto; min-height: 0; overflow-y: auto; }
body:has(.as) .modal .actions { width: min(400px, calc(54 * var(--u) - 32px)); margin: 0 auto; }
`;

// A sentence with one full stop (a title that is a question keeps its "?").
const sent = t => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return !x ? '' : /[.?!…]$/.test(x) ? x : `${x}.`; };
const vn = visibleName;
// The last chosen file filter: kept while the app runs, also across leaving the screen and coming back.
let lastFilter = 'starter';
// The problem each file gave when it was pressed this app session (by fileKey), also across leaving the screen.
let lastTried = {};

// ---- the file list's rows and bytes (spec §5): no DOM here, so the tests run it in node --------------
const NO_FOLDER = 'This folder could not be read.';
const NO_FILE = 'This file could not be opened.';
/**
 * Where the file list gets a folder's rows and a row's bytes. With the simulated Orba (mock) nothing is
 * read from disk: the folders are MOCK_LISTING and the bytes mockBytes(token); otherwise host.listAudio
 * and host.openListedAudio (the main process; the page only ever holds opaque tokens, never a path).
 * Starter sounds are made here in both. hold: { list, read } promises a screenshot recipe sets, so a
 * capture can show the looking or reading state (simulated Orba only; never set otherwise).
 * list(key) -> { key, files, skippedBig, truncated, error? } (never throws; error: plain words).
 * read(row) -> { name, size, bytes } (throws an Error with plain words and its kind, J2: 'notListed' or
 * 'gone' (the folder must be listed again), 'type' or 'size' (lasting), 'read' (a retry may work)).
 * hold.fail: a kind the next read gives (a screenshot recipe's stand-in for a row the main process no
 * longer lists; simulated Orba only).
 */
const readError = (message, kind) => Object.assign(new Error(message), { kind });
const NOT_LISTED_TEXT = 'This file is no longer in the list. Press its folder again.';
const READ_KINDS = new Set(['notListed', 'gone', 'type', 'size', 'read']);
export function fileSource({ mock = false, host = null, hold = null } = {}) {
  return {
    async list(key) {
      if (hold?.list) await hold.list;
      if (mock) return MOCK_LISTING[key] || { key, files: [], skippedBig: 0, truncated: false };
      try {
        const res = await host.listAudio(key);
        return { key, skippedBig: 0, truncated: false, ...res, files: Array.isArray(res?.files) ? res.files : [] };
      } catch (e) { return { key, files: [], skippedBig: 0, truncated: false, error: ipcMessage(e, NO_FOLDER) }; }
    },
    async read(f) {
      if (hold?.read) await hold.read;
      if (f?.starter) { const bytes = starterWav(f.starter); return { name: `${f.stem}.wav`, size: bytes.length, bytes }; }
      const name = `${f?.name}.${f?.ext}`;
      if (mock) {
        if (hold?.fail) { const k = hold.fail; hold.fail = null; throw readError(k === 'notListed' ? NOT_LISTED_TEXT : NO_FILE, k); }
        let bytes;
        try { bytes = mockBytes(f?.token); } catch (e) { throw readError(e?.message || NOT_LISTED_TEXT, 'notListed'); }   // a token the list does not have
        return { name, size: bytes.length, bytes };
      }
      let r;
      try { r = await host.openListedAudio(f?.token); } catch (e) { throw readError(ipcMessage(e, NO_FILE), 'read'); }
      // J2: the main process's refusal, with its code (the words are only said).
      if (r?.refused) throw readError(ipcMessage(r.refused.text, NO_FILE), READ_KINDS.has(r.refused.code) ? r.refused.code : 'read');
      if (!r?.bytes) throw readError(NO_FILE, 'read');
      return { name, size: r.size ?? r.bytes.length, bytes: r.bytes };
    },
  };
}
// The newest folder listing of this app session. It outlives the screen (as the last filter does), and
// only the newest one is kept: the main process opens only the newest listing's tokens.
const folders = { seq: 0, key: null, res: null, job: null };
/**
 * List a folder filter; the newest press wins. -> its listing, or null when a newer press overtook it
 * (the screen then waits for that one). state: the listing's record (folders; a test passes its own).
 */
export async function listFolder(source, key, state = folders) {
  const my = ++state.seq;
  const job = source.list(key);
  Object.assign(state, { key, res: null, job });
  const res = await job;
  if (state.seq !== my) return null;
  state.res = res;
  return res;
}
// Spots and areas that are part of the screen's own content: the arm guard covers them.
const ARMED = new Set(ARMED_SPOTS);
// The Orba is changed by these through the library (a stock Bass load, or Put back of a library sound),
// not by an Add sound job, so no RUN screen covers them: while one runs, the screen's own presses wait
// for it, and DECIDE says what loads (V.libLoad). Put back of a sound of this app is a job (RUN covers it).
const LIBRARY_LOADS = new Set(['addsound.stockNow', 'addsound.putBack']);
/**
 * L3: is this press a load through the library? Put back is one only when the way back is a library sound
 * (lastLoad.backKind 'library'). A way back that is a sound of this app or a Connect sound ('mine') reads its
 * copy on this PC, asks, and runs as a load job: RUN says what loads, so DECIDE never says
 * "Putting X back…" before the confirm, and the screen after it (DONEBACK) is never held as a library load.
 */
export const libraryLoad = (id, ll) => LIBRARY_LOADS.has(id) && (id !== 'addsound.putBack' || ll?.backKind === 'library');
const UNARMED = new Set(UNARMED_EXTRAS);
const LIBRARY_BUSY = 'A Bass sound is loading. Wait until it is done.';
// "Check again" (ORBAWAIT-connect): what the status line says.
const CHECKING_CONNECT = 'Checking if Artiphon Connect is open…';
const STILL_CONNECT = 'Artiphon Connect is still open. Close it, then press Check again.';
const STILL_UNCHECKED = 'The app still could not check whether Artiphon Connect is open. Close Connect if it is open, then press Check again.';
// A press whose run (its reads before the confirm, the confirm, the job) is still going: the screen's own
// spots wait for it, so a second press never opens a second confirm of the same step.
const PRESS_BUSY = 'Wait: the app is still doing your last press.';
// The presses that make the screen's own spots wait while they run: each one that opens a confirm or changes
// the Orba (also one that asks first but changes nothing: OWN_CONFIRM_IDS, the listing). Hearing on this PC
// is not one: its run lasts as long as it plays, and Stop hearing works then.
export const HOLDS_PRESSES = new Set([...CONFIRMED_IDS, ...OWN_CONFIRM_IDS, ...LIBRARY_LOADS, 'addsound.verify', 'addsound.trash', 'addsound.report']);
/**
 * Does this press wait for the last one (PRESS_BUSY)? An engine press of the screen's own spots while a
 * holding press runs (it could open a second confirm); never Stop hearing, and never a view-only press
 * (no id: Help's "Back to X", Back, a row of the list), which only changes what is shown, so Help can be
 * left while a send runs.
 */
export const pressWaits = ({ pressing, armed, id }) => !!pressing && !!armed && !!id && id !== 'addsound.hearStop';
/**
 * F: leaving the file list (Back, My sounds) while one of its rows is read is a new choice: that read is
 * dropped, so it never replaces the draft the user went back to (or that draft's send). toScreen: the id
 * of the screen the new place shows. Help is not a leaving (it covers the list, and its "Back to Choose a
 * sound" comes back to it); Help's My sounds is, as the list's own is. decoding (F2): the row whose bytes
 * the engine has already: that draft replaced the earlier one when the bytes arrived, so the read is not
 * dropped; it finishes (its problem is kept, or it is the new draft) and moves no one off where they went.
 */
export const placeEndsRead = ({ reading, decoding = null, toScreen }) => !!reading && decoding !== reading && toScreen !== 'files' && toScreen !== 'help';
/**
 * J4: another filter pressed while a row is read is a new choice too: the read is dropped (as Back and My
 * sounds drop it), unless the engine is decoding its bytes already (F2: then it finishes).
 */
export const filterEndsRead = ({ reading, decoding = null }) => !!reading && decoding !== reading;
/**
 * G2: a spot that becomes pressable without a screen change (a wait ends, the Orba is plugged in again, a
 * load ends) gets the arm guard of its own: -> the time it became pressable now, or the old one. was and
 * now: was the spot pressable in the last paint, and is it now.
 */
export const becamePressable = (was, now, t, old = -1e9) => (now && was === false ? t : old);
/**
 * F: a row of the file list is read (a slow OneDrive or USB file can take seconds) while the user may
 * choose something else. Its bytes are used only when nothing changed meanwhile: this mount is alive,
 * the row is still the one being read, no newer read or pick started, and the draft is the same.
 */
export const readStillWanted = ({ alive, reading, token, seq, mySeq, draftAtPress, draftNow }) =>
  !!alive && reading === token && seq === mySeq && draftNow === draftAtPress;
/**
 * F: the where line said on a screen whose focus is on a button other than Main: its "Press Enter …"
 * sentence names what Enter does there (a filter, an Alt the focus came back to after a Cancel).
 * enter: that sentence exactly (enterSentence), taken out as it is. Without it, the sentence is found by
 * its words; it ends at a dot followed by a new sentence or the end, so "1.5 s" or "v1.2" stays whole.
 */
const ENTER_RE = /\s*Press Enter (for|to) .*?\.(?=\s+[A-Z]|\s*$)/g;
/**
 * F12: how: 'again' (the focus is on Where am I? itself: Enter says the line again), 'outside' (the focus
 * is outside the screen, in the nav or the dock: Enter presses that button, not one of the screen).
 * main: the sentence that takes the Enter sentence's place (mainSentence: "Press <Main> at the bottom
 * right."), so the line still names the next step; '' takes it out only.
 */
export const whereForFocus = (line, focusedName, enter = '', how = '', main = '') => {
  if (!focusedName && how !== 'again') return line;
  const s = String(line || ''), e = String(enter || '').replace(/\s+/g, ' ').trim();
  // A function, so a "$" in a name is never read as a pattern; Main is named once.
  let put = false;
  const swap = () => { const t = put || !main ? ' ' : ` ${main} `; put = true; return t; };
  const rest = (e && s.includes(e) ? s.replace(e, swap) : s.replace(ENTER_RE, swap)).replace(/\s+/g, ' ').trim();
  const tail = how === 'again' ? 'Enter says this again.'
    : how === 'outside' ? `The focus is not on this screen. Enter presses ${focusedName}.` : `Enter presses ${focusedName}.`;
  return `${rest} ${tail}`.trim();
};

// ---- test hooks for --screenshot runs only (simulated Orba) ---------------------------------------
// --screenshot=<dir>/mysounds-<shot>[-<W>x<H>][-focus].png (or the old addsound-<shot>…, SPEC 8.2). Size
// segments (1088x688, 1360, 688…) are dropped, "focus" sets the focus flag, and the old names go through
// SHOT_ALIASES. Every walk starts on MINE (My sounds), the frame's first place. Each recipe walks the
// simulated Orba to its screen by pressing the screen's own spots as a user does (it waits out the arm
// guard) and presses Yes in the confirms like settings.js does; the test sound is the Starter sounds row
// "Saw bass A1" (never the file dialog). The gates walk needs --mock-gates. report() logs the screen,
// the 10 spot rectangles and their drift from SPOTS x --u, the where line, the focus and the layout
// audits; tools/check-spots.mjs compares the spot lines of every shot of one window size.
export const SHOT_RE = /(?:mysounds|addsound)-([a-z0-9]+(?:-[a-z0-9]+)*)\.png$/i;
const SIZE_SEGMENT = /^\d{3,4}(x\d{3,4})?$/;
/** The shot names from before the one-step screen -> the new ones. */
export const SHOT_ALIASES = Object.freeze({
  ready: 'send', confirm: 'send-confirm', progress: 'run-send', sent: 'use', loaded: 'decide', keep: 'donekept', checklist: 'checklist',
  help: 'help', recovery: 'stop-wait', 'recovery-checked': 'finish', mine: 'sounds',
});
/** A --screenshot path -> { name, raw, focus }, or null when it is not a My sounds shot. */
export function parseShot(file) {
  const m = SHOT_RE.exec(String(file ?? ''));
  if (!m) return null;
  let focus = false;
  const segs = m[1].toLowerCase().split('-').filter(x => {
    if (x === 'focus') { focus = true; return false; }
    return !SIZE_SEGMENT.test(x);
  });
  if (!segs.length) return null;
  const raw = segs.join('-');
  return { name: SHOT_ALIASES[raw] || raw, raw, focus };
}
/**
 * shot -> [walk, the screen key the capture must show, a confirm left open over it, the file filter it
 * must show]. Walks: 'gates' (--mock-gates: the checks before a send, CHECKLIST and ORBAWAIT), 'add'
 * (Pick, Send, Use), 'files' (the file list's filters and rows on the simulated list), 'help' (Help on
 * SEND), 'stop' (a send that stops early).
 */
export const SHOTS = Object.freeze({
  'files-documents': ['files', 'files', false, 'documents'], 'files-error': ['files', 'files', false, 'documents'],
  'files-empty': ['files', 'files-empty', false, 'desktop'], 'files-looking': ['files', 'files-looking', false, 'music'],
  'files-reading': ['files', 'files-reading', false, 'downloads'], 'files-long': ['files', 'files', false, 'documents'],
  // J2/J6: a row the main process no longer lists (the marked row with a two-line problem; Main is Look again).
  'files-notlisted': ['files', 'files', false, 'downloads'],
  // --mock-gates: SEND is covered by the checks. orbawait-orba and list-confirm need --mock-orba=new too
  // (this Orba not listed yet); orbawait-connect needs --mock-connect-open.
  checklist: ['gates', 'checklist'], 'checklist-confirm': ['gates', 'checklist', true], 'orbawait-usb': ['gates', 'orbawait-usb'],
  'orbawait-connect': ['gates', 'orbawait-connect'], 'orbawait-orba': ['gates', 'orbawait-orba'], 'list-confirm': ['gates', 'orbawait-orba', true],
  'run-list': ['gates', 'run-list'],
  // P2 (SPEC 8.2): MINE and SOUND. The fifth value is the place SOUND must show. A sound's record is set by
  // the recipe in the simulated store (this run only), or by --mock-connect for the Connect sound.
  'sounds-empty': ['mine', 'sounds-empty'], 'sounds-five': ['mine', 'sounds'], 'sounds-listed': ['mine', 'sounds'],
  'sound-pc': ['mine', 'sound', false, null, 'pc'], 'sound-found': ['mine', 'sound', false, null, 'pc'],
  'sound-stopped': ['mine', 'sound', false, null, 'stopped'], 'sound-partial': ['mine', 'sound', false, null, 'partial'],
  'sound-onorba': ['mine', 'sound', false, null, 'onorba'], 'sound-bass': ['mine', 'sound', false, null, 'bass'],
  'sound-failed': ['mine', 'sound', false, null, 'failed'], 'sound-failedbass': ['mine', 'sound', false, null, 'failedbass'],
  'sound-connect': ['mine', 'sound', false, null, 'connect'], 'sound-connect-onorba': ['mine', 'sound', false, null, 'onorba'],
  'try-confirm': ['mine', 'sound', true, null, 'failed'],
  // FILES with no row that can be used (both Documents rows gave a lasting problem): Main is Use a starter sound.
  'files-nouse': ['files', 'files', false, 'documents'],
  // The load confirm with its first-load line (no sound of that size loaded on this Orba yet).
  'use-confirm-first': ['add', 'use', true],
  // A load that did not work (--mock-fault=load-noanswer): Keep is hidden, and the line says why.
  'decide-failed': ['add', 'decide'],
  'help-space': ['help', 'help-space'], 'help-keys': ['help', 'help-keys'],
  files: ['add', 'files'], send: ['add', 'send'], edit: ['add', 'edit'], 'send-confirm': ['add', 'send', true], 'run-send': ['add', 'run-send'],
  'run-stopping': ['add', 'run-stopping'],
  use: ['add', 'use'], 'use-confirm': ['add', 'use', true], 'run-load': ['add', 'run-load'],
  // K2: the load confirm of a sound made of 10 sound files (Deep sub E1: its extra line), and the longest
  // confirm this screen can open: the same one for the widest name the Orba takes (9 letters).
  'deep-confirm': ['add', 'use', true], 'longest-confirm': ['add', 'use', true],
  'decide-wait': ['add', 'decide-wait'], decide: ['add', 'decide'], donekept: ['add', 'donekept'], doneback: ['add', 'doneback'],
  sounds: ['add', 'sounds'], sound: ['add', 'sound'],
  // Help on SEND opens at "What sound to pick" (6.1), so its screen is help-pick.
  help: ['help', 'help-pick'], 'help-update': ['help', 'help-update'], 'help-send': ['add', 'help'],
  'stop-wait': ['stop', 'stop-wait'], 'stop-check': ['stop', 'stop-check'], finish: ['stop', 'finish'],
  // L1: Help over the longest STOP title ("Unplug the Orba, then plug it back in"): its one-line result fits.
  'help-stop-unplug': ['stop', 'help-stop'],
  // P5 (SPEC 6.7, 8.2): a remove on the simulated Orba (REMOVE_SHOTS, from MINE: a starter sound sent as a user
  // does, its screen in My sounds, Remove in ans0, then REMOVE's Main). A --mock run keeps the remove settings in
  // memory, so its first remove is a first remove. stop-remove needs --mock-fault=delete-noanswer.
  remove: ['mine', 'remove'], 'run-remove-check': ['mine', 'run-remove-check'], 'remove-confirm': ['mine', 'remove', true],
  'run-remove': ['mine', 'run-remove'], 'removed-first': ['mine', 'removed-first'],
  'partly-removed': ['mine', 'sound', false, null, 'partlyremoved'], 'restart-confirm': ['mine', 'sound', true, null, 'partlyremoved'],
  'finish-confirm': ['mine', 'sound', true, null, 'partlyremoved'], removed: ['mine', 'removed'],
  'refused-bass': ['mine', 'refused'], 'refused-song': ['mine', 'refused'], 'refused-restart': ['mine', 'refused'],
  'stop-remove': ['mine', 'stop-wait'],
  // SOUND of the Bass: Remove is hidden, and the result line says why (--mock-sounds=5).
  'sound-removehidden': ['mine', 'sound', false, null, 'bass'],
});
// A WAV's first chunk going out: RxBulkTransfer (03 01 00 04) at buffer offset 0, type FILE_TRANSFER
// (00 0c), file offset 0, data starting with RIFF.
const isWavStart = p => p[0] === 0x03 && p[1] === 0x01 && p[2] === 0x00 && p[3] === 0x04 && p[4] === 0 && p[5] === 0 && p[6] === 0 && p[7] === 0x0c
  && p[12] === 0 && p[13] === 0 && p[14] === 0 && p[15] === 0 && p[16] === 0x52 && p[17] === 0x49 && p[18] === 0x46 && p[19] === 0x46;

/** P5: the shots of a remove (removeWalk); each starts on MINE. */
const REMOVE_SHOTS = Object.freeze(new Set(['remove', 'run-remove-check', 'remove-confirm', 'run-remove', 'removed-first', 'partly-removed', 'restart-confirm',
  'finish-confirm', 'removed', 'refused-bass', 'refused-song', 'refused-restart', 'stop-remove']));
/** The record a P2 recipe gives the first sound of the list (simulated store, this run only); bass: it is the Bass. */
const SOUND_SEEDS = Object.freeze({
  'sound-found': { patch: at => ({ foundAt: at }) },
  'sound-stopped': { patch: () => ({ lastResult: 'stopped 4 of 11' }) },
  'sound-partial': { patch: () => ({ lastResult: 'partial' }) },
  'sound-onorba': { patch: at => ({ installedAt: at, lastResult: 'on the Orba' }) },
  'sound-bass': { patch: at => ({ installedAt: at, lastResult: 'on the Orba' }), bass: true },
  'sound-failed': { patch: at => ({ installedAt: at, lastResult: 'on the Orba', failedAt: at, failedWhy: 'noAnswer' }) },
  'sound-failedbass': { patch: at => ({ installedAt: at, lastResult: 'on the Orba', failedAt: at, failedWhy: 'noAnswer' }), bass: true },
  'try-confirm': { patch: at => ({ installedAt: at, lastResult: 'on the Orba', failedAt: at, failedWhy: 'error' }) },
  'sound-removehidden': { patch: at => ({ installedAt: at, lastResult: 'on the Orba' }), bass: true },
});

async function runShotHook(el, ctx, want, view) {
  const { store } = ctx;
  const [walk, wantKey, wantModal, wantFilter, wantPlace] = SHOTS[want.name] || [null, want.name, false, null, null];
  const log = (...a) => console.log('[shot-hook]', ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms) => { const t0 = performance.now(); while (!fn() && performance.now() - t0 < ms) await wait(50); return !!fn(); };
  const since = () => Math.round(performance.now() - view.mountedAt);
  const A = () => store.get().addSound || {};
  const statusText = () => document.getElementById('statusLine')?.textContent || '-';
  const key = () => view.screen()?.key || '-';
  let doneAt = null;
  if (want.raw !== want.name) log(`shot ${want.raw} is now ${want.name}`);

  // ---- pressing like a user: the screen's own spots, after the arm guard; Yes in the confirm ----
  const armed = () => until(() => performance.now() >= view.armedAt() + SCREEN_ARM_MS + 80, 3000);
  const screenIs = async (w, ms) => {
    const ok = typeof w === 'function' ? w : k => k === w;
    if (await until(() => ok(key()), ms)) return true;
    log(`waited ${ms} ms for ${typeof w === 'function' ? 'the next screen' : w}: the screen is ${key()} | status: ${statusText()}`);
    return false;
  };
  // A press as a user's: a pointerdown in the button's middle first, so a confirm puts Yes on the side away
  // from it (ui.js), as it does after a real click (Main is on the right, so Yes comes up on the left).
  // lastDown: where the last press went down (L4: the report fails a confirm whose Yes lies under it).
  let lastDown = null;
  const pointAt = b => {
    const r = b.getBoundingClientRect();
    lastDown = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: lastDown.x, clientY: lastDown.y }));
  };
  const pressSpot = async n => {
    await armed();
    const sc = view.screen(), p = sc?.spots?.[n], b = el.querySelector(`.wz [data-spot="${n}"]`);
    if (!p || !b || b.classList.contains('as-gone')) { log(`press ${n} on ${key()}: not shown`); return false; }
    if (p.why) { log(`press ${n} on ${key()} (${vn(p.label)}): refused: ${p.why}`); return false; }
    log(`press ${n} on ${key()}: ${vn(p.label)}`);
    pointAt(b);
    b.click();
    return true;
  };
  const modalOpen = () => !!document.querySelector('.modal');
  const leaveOpen = async what => {
    if (!(await until(modalOpen, 4000))) { log(`confirm for ${what}: none opened`); return; }
    await wait(800);   // Yes is armed after 700 ms
    log(`confirm for ${what} left open:`, document.querySelector('.modal h3')?.textContent || '(no title)');
  };
  const confirmYes = async what => {
    if (!(await until(modalOpen, 4000))) { log(`confirm for ${what}: none opened`); return false; }
    await wait(950);
    log(`confirm for ${what}:`, document.querySelector('.modal h3')?.textContent || '(no title)');
    document.querySelector('.modal [data-yes]')?.click();
    await until(() => !modalOpen(), 2000);
    return true;
  };
  const jobErr = () => (A().job?.error ? `${A().job.error.text} ${A().job.error.next}` : 'none');
  // FILES: press the starter row (made in the app, nothing read from disk).
  const useStarter = async (name = 'Saw bass A1') => {
    await armed();
    const cells = view.screen()?.list?.cells || [];
    const i = cells.findIndex(c => c?.label === name);
    if (i < 0) { log(`row ${name}: not on ${key()}`); return false; }
    log(`press row ${i} on ${key()}: ${name}`);
    el.querySelector(`.wz [data-cell="${i}"]`)?.click();
    await until(() => ['ready', 'error'].includes(A().draft?.phase), 8000);
    log('draft:', A().draft?.phase, A().draft?.analysis?.noteName || '-', 'name', A().draft?.nameStem || '-', A().draft?.error || '');
    return A().draft?.phase === 'ready';
  };
  // My sounds: a row of the list, as a user presses it.
  const pressCell = async i => {
    await armed();
    const c = view.screen()?.list?.cells?.[i], b = el.querySelector(`.wz [data-cell="${i}"]`);
    if (!c || !b || b.classList.contains('as-gone')) { log(`row ${i} on ${key()}: not shown`); return false; }
    log(`press row ${i} on ${key()}: ${c.label}`);
    pointAt(b);
    b.click();
    return true;
  };
  // Help's Next topic (it only pages, so the arm guard leaves it out): a short pause, as a user's presses.
  // arm: an extra the arm guard covers (SEND's "Change name or note"): after the guard, as pressSpot.
  const pressExtra = async (slot, { arm = false } = {}) => {
    if (arm) await armed(); else await wait(150);
    const p = (view.screen()?.extras || []).find(x => x?.slot === slot), b = el.querySelector(`.wz [data-area="${slot}"]`);
    if (!p || !b || b.classList.contains('as-gone')) { log(`press ${slot} on ${key()}: not shown`); return false; }
    log(`press ${slot} on ${key()}: ${vn(p.label)}`);
    pointAt(b);
    b.click();
    return true;
  };
  // A job's screen (RUN) lasts only a moment on the simulated Orba: for its capture the simulated Orba
  // answers each request this much later. The job runs as it always does; nothing else is changed.
  const slow = ms => {
    const t = ctx.device?.t;
    if (!t?.fopts) { log('the simulated Orba has no answer delay to set'); return; }
    t.fopts.latencyMs = ms;
    log(`simulated Orba: answers ${ms} ms later, so the capture shows the job running`);
  };

  // ---- the walks; each stops at its shot. Each starts on MINE (the frame's first place) ----
  const onMine = () => screenIs(k => k === 'sounds' || k === 'sounds-empty', 15000);
  // FILES: MINE's Main, "Add a sound".
  const toFiles = async () => {
    if (!(await onMine())) return false;
    await pressSpot('main');
    return screenIs('files', 5000);
  };
  // --mock-gates: a starter sound, then the screen that covers SEND (the four things, or a check that failed).
  async function gatesWalk(to) {
    if (!ctx.flags?.mockGates) { log(`${want.name} needs --mock-gates (the checks on the simulated Orba)`); return; }
    if (!(await toFiles())) return;
    if (!(await useStarter())) return;
    if (to === 'orbawait-connect') {
      if (!ctx.flags?.mockConnectOpen) log('orbawait-connect needs --mock-connect-open');
      await screenIs('orbawait-connect', 30000);
      return;
    }
    if (to === 'orbawait-orba' || to === 'list-confirm' || to === 'run-list') {
      if (ctx.flags?.mockOrba !== 'new' && ctx.flags?.mockOrba !== 'changed') log(`${want.name} needs --mock-orba=new (this Orba not listed yet)`);
      if (!(await screenIs('orbawait-orba', 30000))) return;
      if (to === 'orbawait-orba') return;
      await pressSpot('main');
      if (to === 'list-confirm') { await leaveOpen('the listing'); return; }
      // A listing asks the Orba only a few times: each answer this late keeps RUN up until the capture.
      slow(2500);
      await confirmYes('the listing');
      await screenIs('run-list', 8000);
      return;
    }
    if (!(await screenIs('checklist', 30000))) return;
    if (to === 'checklist') return;
    await pressSpot('main');
    if (to === 'checklist-confirm') { await leaveOpen('the four things'); return; }
    await confirmYes('the four things');
    if (!(await screenIs('send', 5000))) return;
    // The Orba is unplugged on SEND: the USB check fails, so the screen says to plug it in.
    if (to === 'orbawait-usb') {
      const t = ctx.device?.t;
      if (typeof t?.emit !== 'function') { log('the simulated Orba cannot be unplugged'); return; }
      log('simulated Orba: unplugged');
      t.emit('disconnected');
      await screenIs('orbawait-usb', 5000);
    }
  }
  async function addWalk(to) {
    if (!(await toFiles())) return;
    if (to === 'files') return;
    const tenFiles = to === 'deep-confirm' || to === 'longest-confirm';
    if (!(await useStarter(tenFiles ? 'Deep sub E1' : 'Saw bass A1'))) return;
    if (!(await screenIs('send', 10000))) return;
    if (to === 'send' || to === 'help') return;
    if (to === 'edit') { if (await pressExtra('sendEdit', { arm: true })) await screenIs('edit', 3000); return; }
    // K2: the widest name the Orba takes (9 letters), typed in the name box as a user does, then Done.
    if (to === 'longest-confirm') {
      if (!(await pressExtra('sendEdit', { arm: true })) || !(await screenIs('edit', 3000))) return;
      const box = el.querySelector('.wz .as-input');
      box.value = 'WWWWWWWWW';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      log('name typed:', box.value);
      await pressSpot('main');
      if (!(await screenIs('send', 3000))) return;
    }
    await pressSpot('main');
    if (to === 'send-confirm') { await leaveOpen('send'); return; }
    if (to === 'run-send' || to === 'run-stopping' || to === 'help-send') slow(4);
    await confirmYes('send');
    if (to === 'run-send') { await until(() => A().job?.phase === 'sending', 8000); return; }
    // J1: Help over a running send: Stop stays at the top right (without the Esc key: Esc only closes Help).
    if (to === 'help-send') {
      if (!(await until(() => A().job?.phase === 'sending', 8000))) return;
      await pressSpot('help');
      await screenIs(k => k.startsWith('help'), 3000);
      return;
    }
    if (to === 'run-stopping') {
      if (!(await screenIs('run-send', 8000))) return;
      await pressSpot('stop');
      // The file being sent now goes on to its end; slower still, so the capture is on that wait.
      slow(1000);
      await screenIs('run-stopping', 3000);
      return;
    }
    if (!(await screenIs('use', 120000))) { log('send error:', jobErr()); return; }
    if (to === 'use') return;
    // My sounds (the bar spot), then the first row: the one sound's own screen.
    if (to === 'sounds' || to === 'sound') {
      await pressSpot('sounds');
      if (!(await screenIs('sounds', 5000))) return;
      if (to === 'sounds') return;
      if (await pressCell(0)) await screenIs('sound', 5000);
      return;
    }
    await pressSpot('main');
    if (to === 'use-confirm' || to === 'use-confirm-first' || tenFiles) { await leaveOpen('load'); return; }
    if (to === 'run-load') slow(40);
    await confirmYes('load');
    if (to === 'run-load') { await until(() => A().job?.phase === 'loading', 8000); return; }
    // decide-failed (--mock-fault=load-noanswer): the load's answer is lost, so the run stops early. After its
    // 10 s the recipe presses Check the Orba, as a user does; then DECIDE shows the load that did not work.
    if (to === 'decide-failed') {
      if (ctx.flags?.mockFault !== 'load-noanswer') log('decide-failed needs --mock-fault=load-noanswer');
      if (!(await screenIs(k => k === 'stop-check' || k === 'decide-wait' || k === 'decide', 60000))) { log('load error:', jobErr()); return; }
      if (key() === 'stop-check') await pressSpot('main');
    }
    if (!(await screenIs(k => k === 'decide-wait' || k === 'decide', 120000))) { log('load error:', jobErr()); return; }
    log('Bass now:', store.get().device?.state?.bassName || '-');
    if (to === 'decide-failed') log('the load:', jobErr(), '| row', (A().mySounds || []).find(r => r.id === A().lastLoad?.id)?.stateKey || '-');
    if (to === 'decide-wait') return;
    // Keep waits KEEP_WAIT_MS after the load result.
    if (!(await screenIs('decide', KEEP_WAIT_MS + 2000))) return;
    if (to === 'decide' || to === 'decide-failed') return;
    const back = to === 'doneback';
    await pressSpot(back ? 'ans0' : 'ans1'); await confirmYes(back ? 'put back' : 'keep');
    await screenIs(to, 60000);
  }
  async function stopWalk(to) {
    if (!(await toFiles())) return;
    if (!(await useStarter())) return;
    if (!(await screenIs('send', 10000))) return;
    const t = ctx.device?.t;
    if (typeof t?.fault !== 'function') { log('the simulated Orba has no fault hook'); return; }
    // The second WAV's first chunk: its reply is lost, and so is the reply to its one resend, so the
    // session stops with a file open for write.
    let wavs = 0;
    t.fault(p => isWavStart(p) && ++wavs >= 2, { mode: 'drop-reply', times: 2 });
    await pressSpot('main'); await confirmYes('send');
    if (!(await screenIs(k => k.startsWith('stop-'), 30000))) return;
    log('latch:', A().latch?.reason || '-', '| file may be open', A().latch?.fileMayBeOpen);
    if (to === 'stop-wait') return;
    // L1: a file may be open on the Orba (the simulated stop leaves none open): the stop's record says so in this
    // window only, so once the 10 s are over the step now is the unplug. Then Help over it.
    if (to === 'help-stop-unplug') {
      log('simulated: a file may be open on the Orba (the stop\'s record in this window only)');
      store.set({ addSound: { ...A(), latch: { ...A().latch, fileMayBeOpen: true } } });
      if (!(await screenIs('stop-unplug', 15000))) return;
      await pressSpot('help');
      await screenIs(k => k.startsWith('help'), 3000);
      return;
    }
    // "Check the Orba" is ready once its 10 s are over (the app never presses it by itself).
    if (!(await screenIs('stop-check', 15000))) return;
    if (to === 'stop-check') return;
    await pressSpot('main');
    await screenIs('finish', 15000);
  }
  // The file list on the simulated list (MOCK_LISTING): a filter, then a row. The looking and reading
  // states are held open (view.hold) so the capture shows them; nothing else ever sets the hold.
  async function filesWalk(to) {
    if (!(await toFiles())) return;
    const pressFilter = async k => {
      await armed();
      const i = FILTERS.findIndex(f => f.key === k), b = el.querySelectorAll('.wz .as-filter')[i];
      if (!b || b.classList.contains('as-gone')) { log(`filter ${k} on ${key()}: not shown`); return false; }
      log(`press filter ${k} on ${key()}: ${vn(b.querySelector('.lab')?.textContent)}`);
      b.click();
      return true;
    };
    const pressRow = async name => {
      await armed();
      const cells = view.screen()?.list?.cells || [];
      const i = cells.findIndex(c => c?.label === name);
      if (i < 0) { log(`row ${name}: not on ${key()}`); return -1; }
      log(`press row ${i} on ${key()}: ${name}`);
      el.querySelector(`.wz [data-cell="${i}"]`)?.click();
      return i;
    };
    if (to === 'files-looking') view.hold.list = new Promise(() => {});
    if (!(await pressFilter(wantFilter))) return;
    if (!(await screenIs(to === 'files-looking' ? 'files-looking' : to === 'files-empty' ? 'files-empty' : 'files', 5000))) return;
    if (to === 'files-reading') {
      view.hold.read = new Promise(() => {});
      if ((await pressRow('Bass pluck A1')) >= 0) await screenIs('files-reading', 3000);
      return;
    }
    // files-notlisted: the next read is refused as a row the main process no longer lists (view.hold.fail).
    if (to === 'files-notlisted') view.hold.fail = 'notListed';
    // D8: both Documents rows give a problem a retry does not fix (not audio, too long): Main is Use a starter sound.
    if (to === 'files-nouse') {
      for (const [n, name] of ['Voice memo', 'Long recording'].entries()) {
        const i = await pressRow(name);
        if (i < 0) return;
        await until(() => key() === 'files' && view.screen()?.list?.cells?.[i]?.cls === 'warn', 10000);
        log(`row ${n + 1}:`, view.screen()?.list?.cells?.[i]?.sub || '-');
      }
      log('Main:', vn(view.screen()?.spots?.main?.label || '-'));
      return;
    }
    if (to === 'files-error' || to === 'files-long' || to === 'files-notlisted') {
      const i = await pressRow(to === 'files-long' ? 'Long recording' : to === 'files-notlisted' ? 'Bass pluck A1' : 'Voice memo');
      if (i < 0) return;
      await until(() => key() === 'files' && view.screen()?.list?.cells?.[i]?.cls === 'warn', 10000);
      log('draft:', A().draft?.phase, '| row', view.screen()?.list?.cells?.[i]?.sub || '-', '| Main', vn(view.screen()?.spots?.main?.label || '-'));
    }
  }

  // MINE and one sound (P2): the list, a listing, and each place of SOUND (SPEC 4.2).
  async function mineWalk(to) {
    if (REMOVE_SHOTS.has(to)) return removeWalk(to);
    if (!(await onMine())) return;
    if (to === 'sounds-empty') {
      // The Connect-made sounds on this PC are left out of this window's library (the store only), so the list is empty.
      const lib = store.get().library || {};
      log('simulated: the library on this PC without its Artiphon Connect sounds (in this window only)');
      store.set({ library: { ...lib, presets: (lib.presets || []).filter(x => x?.source !== 'user') } });
      await ctx.engines.addsound?.refreshList?.();
      await screenIs('sounds-empty', 5000);
      return;
    }
    // The simulated rows arrive a moment after mount, so wait for them before saying the flag is missing.
    if (to === 'sounds-five') { if (!(await until(() => (A().mySounds || []).length >= 5, 8000))) log('sounds-five needs --mock-sounds=5'); return; }
    if (to === 'sounds-listed') {
      await pressSpot('alt');
      await confirmYes('the listing');
      await until(() => A().job?.phase === 'idle' && !!A().lastList?.text, 30000);
      log('listed:', A().lastList?.text || jobErr());
      await screenIs('sounds', 5000);
      return;
    }
    const connect = to.startsWith('sound-connect');
    const cells = view.screen()?.list?.cells || [];
    const rows = A().mySounds || [];
    const i = cells.findIndex(c => c && rows.some(r => r.id === c.args?.id && (r.source === 'connect') === connect));
    if (i < 0) { log(`${to}: no ${connect ? 'Connect sound (--mock-connect=orba|checked)' : 'sound of this app (--mock-sounds=5)'} on ${key()}`); return; }
    const row = rows.find(r => r.id === cells[i].args.id);
    const seed = SOUND_SEEDS[to];
    if (seed) {
      const at = new Date().toISOString();
      const patch = seed.patch(at);
      await ctx.host?.sounds?.update?.(row.id, patch);
      log(`simulated: ${row.title}'s record in the simulated store (this run only):`, JSON.stringify(patch));
      if (seed.bass) {
        const dev = store.get().device || {};
        store.set({ device: { ...dev, state: { ...(dev.state || {}), bassName: row.title } } });
        log(`simulated: the Orba reports ${row.title} as its Bass (in this window only)`);
      }
      await ctx.engines.addsound?.refreshList?.();
    }
    if (!(await pressCell(i)) || !(await screenIs('sound', 5000))) return;
    if (to === 'try-confirm') { await pressSpot('alt'); await leaveOpen('try again'); }
  }

  // P5 (SPEC 6.7): a remove on the simulated Orba's remove seeds, as a user does it. Only the simulated Orba and
  // this window's store are touched; the refused-* shots set up their reason on the simulated Orba (or, for the
  // restart rule, the remove's record in this window), and log it.
  async function removeWalk(to) {
    const t = ctx.device?.t;
    if (!ctx.flags?.mock || !t?.fs) { log(`${want.name} needs --mock (the simulated Orba)`); return; }
    if (to === 'stop-remove' && !String(ctx.flags?.mockFault || '').startsWith('delete-noanswer')) log('stop-remove needs --mock-fault=delete-noanswer');
    if (!(await toFiles())) return;
    if (!(await useStarter())) return;
    if (!(await screenIs('send', 10000))) return;
    await pressSpot('main'); await confirmYes('send');
    if (!(await screenIs('use', 120000))) { log('send error:', jobErr()); return; }
    await pressSpot('sounds');
    if (!(await screenIs('sounds', 5000))) return;
    const rows = A().mySounds || [], cells = view.screen()?.list?.cells || [];
    const i = cells.findIndex(c => c && rows.some(r => r.id === c.args?.id && r.source === 'app'));
    if (i < 0) { log(`${to}: the sound just sent is not on ${key()}`); return; }
    const row = rows.find(r => r.id === cells[i].args.id);
    if (!(await pressCell(i)) || !(await screenIs('sound', 5000))) return;
    // Remove is in ans0 once the copy on this PC is read (the plan cache).
    const ans0 = () => view.screen()?.spots?.ans0 || null;
    if (!(await until(() => ans0()?.wz === 'removeOpen' && !ans0().why, 10000))) { log(`Remove on ${key()}: ${vn(ans0()?.label || '-')} ${ans0()?.why || ''}`); return; }
    await pressSpot('ans0');
    if (!(await screenIs('remove', 5000))) return;
    log('remove info:', JSON.stringify(ctx.engines.addsound?.removeInfo?.(row.id) || null));
    if (to === 'remove') return;
    if (to === 'refused-restart') {
      // The restart rule refuses at the press (a remove passed, and the Orba was not switched off and on since): set as
      // the engine records it, in this window only.
      const lr = { id: row.id, title: row.title, mode: 'remove', outcome: 'refused', key: 'restartDue', hint: 'bassNotAnother', subject: null, text: null, next: null, n: null,
        deleted: 0, left: null, leftFiles: [], leftDifferent: 0, presetThere: false, wouldDelete: 0, totalBytes: null, at: new Date().toISOString(), mustList: false, firstStop: false, restartDue: true, stopped: false };
      log('simulated: the remove\'s record says the restart rule refused it (in this window only):', lr.key, lr.hint);
      store.set({ addSound: { ...A(), lastRemove: lr } });
      await screenIs('refused', 5000);
      return;
    }
    if (to === 'refused-song') {
      // A song on the simulated Orba that names this sound (made here, on the simulated Orba only).
      const info = ctx.engines.addsound?.removeInfo?.(row.id) || {};
      const attr = t.fs.get('/Songs', 'DefaultSavedSong.artisong')?.attr ?? 0;
      const name = `MockSong4_4d6f636b536f6e67${'4'.padStart(16, '0')}.artisong`;
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<SongEntry name="Mock Song 4" tempo="100.0" tagList="#mock" uuid="0">\r\n  <PresetRef fileName="${info.presetName || ''}" name="${row.title}" fileHash="0"/>\r\n</SongEntry>\r\n`;
      t.fs.addFile('/Songs', name, Uint8Array.from(xml, c => c.charCodeAt(0)), { attr });
      log(`simulated: a song on the simulated Orba uses ${row.title}`);
    }
    if (to === 'refused-bass') {
      // The Orba's Bass becomes this sound as the check starts (the simulated Orba only): the check reads it.
      t.regs.bassName = row.title;
      log(`simulated: the simulated Orba plays ${row.title} as its Bass from now on`);
    }
    if (to === 'run-remove-check') {
      await pressSpot('main');
      if (await until(() => A().job?.phase === 'checking' && A().job?.kind === 'removeCheck', 8000)) slow(2500);
      await screenIs('run-remove-check', 5000);
      return;
    }
    await pressSpot('main');
    if (to === 'refused-bass' || to === 'refused-song') {
      await screenIs('refused', 30000);
      log('the check:', A().lastRemove?.outcome || '-', A().lastRemove?.key || '-', A().lastRemove?.subject || '');
      return;
    }
    if (!(await until(modalOpen, 30000))) { log(`the check: ${A().lastRemove?.outcome || '-'} ${A().lastRemove?.key || '-'} | ${jobErr()}`); return; }
    if (to === 'remove-confirm') { await leaveOpen('remove'); return; }
    await confirmYes('remove');
    if (to === 'run-remove') {
      if (await until(() => A().job?.phase === 'removing', 8000)) slow(2500);
      await screenIs('run-remove', 5000);
      return;
    }
    if (to === 'stop-remove') {
      if (!(await screenIs(k => k.startsWith('stop-'), 60000))) return;
      log('latch:', A().latch?.reason || '-', '| file may be open', A().latch?.fileMayBeOpen);
      return;
    }
    if (!(await screenIs(k => k === 'removed-first' || k === 'removed' || k === 'refused', 30000))) return;
    log('the remove:', A().lastRemove?.outcome || '-', `${A().lastRemove?.deleted ?? '-'} deleted`, '| first stop', !!A().lastRemove?.firstStop);
    if (to === 'removed-first') return;
    // Back to the sound: Partly removed (first time only), Finish removing hidden until the Orba was switched off and on.
    await pressSpot('main');
    if (!(await screenIs('sound', 5000))) return;
    if (to === 'partly-removed') return;
    log('simulated Orba: unplugged, switched off and on, and plugged back in');
    t.emit('disconnected');
    await until(() => store.get().device?.status !== 'ready', 5000);
    await wait(600);
    t.emit('connected', t.ports);
    await until(() => store.get().device?.status === 'ready', 15000);
    if (!(await until(() => ans0()?.id === 'addsound.restarted' && !ans0().why, 15000))) { log(`ans0 on ${key()}: ${vn(ans0()?.label || '-')} ${ans0()?.why || ''}`); return; }
    await wait(SCREEN_ARM_MS + 200);   // a button that just became pressable has its own arm guard
    await pressSpot('ans0');
    if (to === 'restart-confirm') { await leaveOpen('the restart'); return; }
    await confirmYes('the restart');
    const main = () => view.screen()?.spots?.main || null;
    if (!(await until(() => main()?.id === 'addsound.finishRemove' && !main().why && !main().gone, 10000))) { log(`Main on ${key()}: ${vn(main()?.label || '-')} ${main()?.why || ''}`); return; }
    await wait(SCREEN_ARM_MS + 200);
    await pressSpot('main');
    if (to === 'finish-confirm') { await leaveOpen('finish'); return; }
    await confirmYes('finish');
    await screenIs('removed', 30000);
    log('the finish:', A().lastRemove?.outcome || '-', `${A().lastRemove?.deleted ?? '-'} deleted`);
  }

  // ---- what the capture should show, and the layout audits ----
  const report = () => {
    const main = document.getElementById('main'), nav = document.getElementById('nav'), navList = nav?.querySelector('.nav-list');
    const shown = b => !!b.offsetParent && getComputedStyle(b).visibility !== 'hidden';
    const btns = [...el.querySelectorAll('button')].filter(shown);
    const nameOf = b => visibleName(b.querySelector('.lab')?.textContent ?? b.querySelector('b')?.textContent ?? b.textContent);
    const names = btns.map(nameOf);
    const sc = view.screen();
    const frame = el.querySelector('.wz');
    const fr = frame.getBoundingClientRect();
    const uPx = parseFloat(getComputedStyle(el.querySelector('.as')).getPropertyValue('--u')) || 0;
    const below = uPx > 0 && uPx < 8;   // the narrow fallback: not a target size
    const modal = document.querySelector('.modal');
    const ok = sc?.key === wantKey && !!modal === !!wantModal && (!wantFilter || sc?.list?.filter === wantFilter) && (!wantPlace || sc?.place === wantPlace);
    log(`screen=${sc?.key || '-'}${sc?.place ? ` place=${sc.place}` : ''}${wantFilter ? ` filter=${sc?.list?.filter || '-'}` : ''} want=${want.name} ${ok ? 'ok' : 'MISMATCH'}${modal ? ` | confirm open: ${modal.querySelector('h3')?.textContent || '-'}` : ''}${below ? ' | below target size' : ''}`);
    // SPEC 8.3: E4 (one child of the Sounds view: the frame, with its page rule), the frame's origin in the
    // window, C1 (no frame button is greyed), and the nav's Stop all sound (it must not move with the nav).
    log(`mount: as=${document.querySelectorAll('.as').length} snd=${document.querySelectorAll('.snd').length} padding=${getComputedStyle(main).padding}`);
    log(`frame origin: ${Math.round(fr.left)},${Math.round(fr.top)}`);
    const greyed = [...frame.querySelectorAll('[aria-disabled="true"]')].map(b => nameOf(b) || b.dataset.spot || b.dataset.area || b.tagName);
    log(`greyed: ${greyed.length ? greyed.join(', ') : 'none'}`);
    const navStop = document.querySelector('#nav #dockExtra .btn');
    const nr = navStop?.getBoundingClientRect();
    log(`nav stop: ${nr ? `${Math.round(nr.left)},${Math.round(nr.top)},${Math.round(nr.width)},${Math.round(nr.height)} ${visibleName(navStop.textContent)}` : 'none'}`);
    const rel = b => { const r = b.getBoundingClientRect(); return { x: r.left - fr.left, y: r.top - fr.top, w: r.width, h: r.height }; };
    log('spots', SPOT_NAMES.map(n => {
      const b = frame.querySelector(`[data-spot="${n}"]`), r = rel(b);
      const st = b.classList.contains('as-gone') ? 'gone' : b.getAttribute('aria-disabled') === 'true' ? 'off' : 'on';
      return `${n}=${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}|${b.dataset.action || b.dataset.wz || '-'}|${nameOf(b)}|${st}`;
    }).join(' '));
    // Each spot against its SPOTS rectangle x --u from the frame's origin (0.5 px either way is fine).
    const drift = SPOT_NAMES.map(n => {
      const r = rel(frame.querySelector(`[data-spot="${n}"]`)), s = SPOTS[n];
      const d = [r.x - s.x * uPx, r.y - s.y * uPx, r.w - s.w * uPx, r.h - s.h * uPx].map(v => Math.round(v * 10) / 10);
      return d.some(v => Math.abs(v) > 0.5) ? `${n} ${d.join(',')}` : null;
    }).filter(Boolean);
    log(`spot drift: ${drift.length ? drift.join(' | ') : 'none'}`);
    log('where:', view.where());
    // FILES: the filter, the page, where the message is, and each cell (the one Main uses has a *).
    const cellsLine = l => (l.cells || []).map(c => (c ? `${c.label}${c.current ? '*' : ''}: ${c.sub || '-'}` : '-')).join(' / ');
    if (sc?.id === 'files' && sc.list) {
      const l = sc.list;
      log(`list: filter=${l.filter} page ${l.page + 1} of ${l.pages} | message ${l.msgSlot || '-'} | cells ${cellsLine(l)}`);
    }
    // My sounds: the count line, the page and each row (the one Main opens has a *).
    if (sc?.id === 'sounds' && sc.list) log(`list: ${sc.list.count} | page ${sc.list.page + 1} of ${sc.list.pages} | cells ${cellsLine(sc.list)}`);
    // Help: nothing to press may sit in the ans0 rectangle (DECIDE's answer), so a click remembered from
    // Help never answers.
    let helpOverAns0 = [];
    if (sc?.id === 'help') {
      const a = SPOTS.ans0, ax = a.x * uPx, ay = a.y * uPx, aw = a.w * uPx, ah = a.h * uPx;
      helpOverAns0 = btns.filter(b => b !== frame.querySelector('[data-spot="ans0"]') && frame.contains(b)).filter(b => {
        const r = rel(b);
        return Math.min(r.x + r.w, ax + aw) - Math.max(r.x, ax) > 0.5 && Math.min(r.y + r.h, ay + ah) - Math.max(r.y, ay) > 0.5;
      }).map(nameOf);
      log(`help: topic ${sc.help} | ${(sc.extras || []).map(x => `${vn(x.label)} at ${x.slot}`).join(', ')} | in the ans0 rectangle: ${helpOverAns0.length ? helpOverAns0.join(', ') : 'nothing'}`);
    }
    const vScroll = main.scrollHeight - main.clientHeight, hScroll = main.scrollWidth - main.clientWidth;
    log('#main scroll:', vScroll, '| horizontal:', hScroll, '| viewport', `${innerWidth}x${innerHeight}`, '| --u', `${uPx}px`, '| frame at', `${Math.round(fr.left)},${Math.round(fr.top)}`);
    const navOver = nav ? nav.scrollHeight - nav.clientHeight : 0, listOver = navList ? navList.scrollHeight - navList.clientHeight : 0;
    log('nav overflow:', nav ? navOver : 'n/a', '| nav list overflow:', navList ? listOver : 'n/a');
    const small = below ? [] : btns.filter(b => b.offsetHeight < 64 || b.offsetWidth < 64);
    log('buttons under 64px:', below ? 'skipped (below target size)' : small.length, small.slice(0, 6).map(b => `${nameOf(b)} ${b.offsetWidth}x${b.offsetHeight}`).join(' | '));
    const dups = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
    log('duplicate button names:', dups.length, dups.join(' | '));
    const badAria = btns.filter(b => { const l = b.getAttribute('aria-label'); return l != null && !l.startsWith(nameOf(b)); });
    log('aria-labels not starting with the name:', badAria.length, badAria.slice(0, 4).map(b => `${nameOf(b)} / ${b.getAttribute('aria-label')}`).join(' | '));
    const vis = n => n.offsetParent && getComputedStyle(n).visibility !== 'hidden';
    const clamped = [...el.querySelectorAll('.as-text, .as-result, .as-block, .as-msg, .wz .btn .lab')]
      .filter(n => vis(n) && n.scrollHeight > n.clientHeight + 1).map(n => `${n.textContent.slice(0, 48)} (${n.scrollHeight}/${n.clientHeight})`);
    const cutLines = [...el.querySelectorAll('.as-title, .as-facts, .as-kick .k, .as-cell b, .as-cell small, .as-barline, .as-count')]
      .filter(n => vis(n) && n.scrollWidth > n.clientWidth + 1).map(n => `${n.textContent.slice(0, 48)} (${n.scrollWidth}/${n.clientWidth})`);
    log('cut text boxes:', clamped.length, clamped.join(' | '), '| cut lines:', cutLines.length, cutLines.join(' | '));
    // H1: each shown list row's text inside its border: the room above and below its lines (px; * the row
    // Main uses). A row whose text comes within 2 px of its border, or past it, fails the audit.
    const cellRoom = [...el.querySelectorAll('.wz .as-cell')].filter(n => vis(n) && !n.classList.contains('as-gone')).map(n => {
      const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
      const top = r.top + parseFloat(cs.borderTopWidth), bottom = r.bottom - parseFloat(cs.borderBottomWidth);
      const kids = [...n.children].filter(k => vis(k) && k.getBoundingClientRect().height > 0).map(k => k.getBoundingClientRect());
      if (!kids.length) return null;
      const t = Math.min(...kids.map(k => k.top)), b = Math.max(...kids.map(k => k.bottom));
      return { name: visibleName(n.querySelector('b')?.textContent || n.textContent), above: Math.round((t - top) * 10) / 10, below: Math.round((bottom - b) * 10) / 10,
        warn: n.classList.contains('warn'), current: n.getAttribute('aria-current') === 'true' };
    }).filter(Boolean);
    log('cell text room (above/below px):', cellRoom.map(c => `${c.name}${c.current ? '*' : ''}${c.warn ? ' (problem)' : ''} ${c.above}/${c.below}`).join(' | ') || '-');
    const tight = cellRoom.filter(c => c.above < 2 || c.below < 2).map(c => c.name);
    // J6: the row Main uses (its 4 px mark) keeps at least 5 px above and below its text, also with a two-line problem.
    const tightMarked = below ? [] : cellRoom.filter(c => c.current && (c.above < 5 || c.below < 5)).map(c => c.name);
    // F11, K2: a confirm's buttons never lie over the middle of any of the ten spots, shown or hidden (they never
    // move: an auto-click aimed at one, a click remembered for it, or a pointer resting on it would press Yes or
    // No instead). A hidden spot keeps its box (visibility: hidden), so its middle is measured the same way.
    const spotMid = SPOT_NAMES.map(n => frame.querySelector(`[data-spot="${n}"]`)).filter(Boolean)
      .map(b => { const r = b.getBoundingClientRect(); return { n: b.dataset.spot, x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const overMid = modal ? [...modal.querySelectorAll('button')].flatMap(b => {
      const r = b.getBoundingClientRect();
      return spotMid.filter(m => m.x >= r.left && m.x <= r.right && m.y >= r.top && m.y <= r.bottom).map(m => `${visibleName(b.textContent)} over ${m.n}`);
    }) : [];
    // K2: the confirm's text is read in full where it is (it scrolls only past the top of the window).
    const modalText = modal?.querySelector('p') || null;
    const textCut = !!modalText && modalText.scrollHeight > modalText.clientHeight + 1;
    // L4: Yes never opens under the press that opened the confirm (one more click there would say yes).
    const yesBtn = modal?.querySelector('[data-yes]') || null;
    const yr = yesBtn ? yesBtn.getBoundingClientRect() : null;
    const yesUnderPress = !!(yr && lastDown && lastDown.x >= yr.left && lastDown.x <= yr.right && lastDown.y >= yr.top && lastDown.y <= yr.bottom);
    if (modal) log(`confirm covers: ${overMid.length ? overMid.join(', ') : 'none'}`);
    if (modal) {
      log('confirm buttons:', [...modal.querySelectorAll('button')].map(b => { const r = b.getBoundingClientRect(); return `${visibleName(b.textContent)} ${Math.round(r.left)}-${Math.round(r.right)} x ${Math.round(r.top)}-${Math.round(r.bottom)}`; }).join(' | '),
        '| over a spot\'s middle:', overMid.length ? overMid.join(', ') : 'none',
        `| last press at ${lastDown ? `${Math.round(lastDown.x)},${Math.round(lastDown.y)}` : '-'}, Yes under it: ${yesUnderPress ? 'YES' : 'no'}`);
      const mr = modal.getBoundingClientRect();
      log(`confirm box: ${Math.round(mr.left)}-${Math.round(mr.right)} x ${Math.round(mr.top)}-${Math.round(mr.bottom)} | text ${modalText ? `${modalText.scrollHeight}/${modalText.clientHeight}` : '-'}${textCut ? ' (scrolls)' : ''}`);
    }
    // Two shown elements of the frame that overlap (the areas and spots are placed so that none do).
    const boxes = [...frame.children].filter(n => vis(n) && !n.classList.contains('as-gone') && n.getBoundingClientRect().width > 0);
    const over = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let k = i + 1; k < boxes.length; k++) {
        const a = boxes[i].getBoundingClientRect(), b = boxes[k].getBoundingClientRect();
        const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left), iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ix > 0.5 && iy > 0.5) over.push(`${boxes[i].dataset.spot || boxes[i].dataset.area}/${boxes[k].dataset.spot || boxes[k].dataset.area}`);
      }
    }
    log('overlapping boxes:', over.length, over.join(' | '));
    const j = A().job || {};
    log('phases: job', j.phase, j.kind || '-', '| draft', A().draft?.phase,
      '| latch', A().latch ? 'yes' : 'no', '| recovery', (A().recovery?.steps || []).map(x => `${x.state}:${x.text}`).join(' / ') || '-',
      '| last load', A().lastLoad ? `${A().lastLoad.title} ${A().lastLoad.decision ?? 'undecided'}` : '-', '| Bass', store.get().device?.state?.bassName || '-');
    log('buttons:', names.join(' | '));
    const f = document.activeElement;
    const focusName = !f || f === document.body ? 'body' : f.dataset?.spot || (f === frame ? 'frame' : f.classList?.contains('as-input') ? 'input'
      : f.classList?.contains('as-helpbox') ? 'helpbox' : f.dataset?.cell != null ? `cell${f.dataset.cell}` : f.closest?.('.modal') ? `confirm: ${visibleName(f.textContent)}`
        : `${f.tagName} ${visibleName(f.querySelector?.('.lab')?.textContent || f.textContent || '')}`.trim());
    log(`armedAt=${Math.round(view.armedAt() - view.mountedAt)} focus=${focusName}`, '| status:', statusText());
    log('recipe:', walk ? (doneAt != null ? `done at ${doneAt} ms` : 'still running') : `none for ${want.name}`, '| report at', since(), 'ms');
    // One line with every audit that failed (none expected on a target size).
    const audit = [
      !ok && `screen ${sc?.key || '-'} is not ${wantKey}${wantModal ? ' with a confirm open' : ''}${wantFilter ? ` on ${wantFilter}` : ''}`,
      drift.length && `spot drift ${drift.join(', ')}`,
      vScroll > 0 && `#main scrolls ${vScroll}px`, hScroll > 0 && `#main scrolls ${hScroll}px sideways`,
      navOver > 0 && 'nav overflows', listOver > 0 && 'nav list overflows',
      small.length && `${small.length} buttons under 64px`, dups.length && `duplicate names ${dups.join(', ')}`,
      badAria.length && `${badAria.length} aria-labels not starting with the name`,
      clamped.length && `${clamped.length} cut text boxes`, cutLines.length && `${cutLines.length} cut lines`,
      tight.length && `row text touches its border: ${tight.join(', ')}`,
      tightMarked.length && `marked row text within 5 px of its border: ${tightMarked.join(', ')}`,
      overMid.length && `confirm buttons over a spot's middle: ${overMid.join(', ')}`,
      yesUnderPress && 'Yes lies under the press that opened the confirm',
      textCut && 'the confirm\'s text scrolls',
      over.length && `overlap ${over.join(', ')}`, focusName === 'body' && 'focus on body',
      greyed.length && `greyed ${greyed.join(', ')}`,
      helpOverAns0.length && `Help has ${helpOverAns0.join(', ')} in the ans0 rectangle`,
    ].filter(Boolean);
    log(`audit: ${audit.length ? audit.join('; ') : 'none'}`);
  };
  setTimeout(report, Math.max(0, (Number(ctx.flags?.wait) || 2500) - performance.now() - 300));

  log(`recipe ${walk || 'none'} for ${want.name} (want screen ${wantKey}${wantModal ? ' + confirm' : ''}) at ${since()} ms`);
  if (walk === 'gates') await gatesWalk(want.name);
  else if (walk === 'add') await addWalk(want.name);
  else if (walk === 'stop') await stopWalk(want.name);
  else if (walk === 'files') await filesWalk(want.name);
  else if (walk === 'mine') await mineWalk(want.name);
  else if (walk === 'help') {
    await addWalk('help');
    await pressSpot('help');
    await screenIs(k => k.startsWith('help'), 3000);
    // help-<topic>: Next topic until that topic shows (from SEND's "What to do now").
    if (wantKey !== 'help' && wantKey.startsWith('help-')) {
      for (let n = 0; n < 10 && key() !== wantKey; n++) if (!(await pressExtra('helpNext'))) break;
      await screenIs(wantKey, 2000);
    }
  }
  // -focus: what "Go back to the app" does (the close question): one focus target from the engine,
  // taken on the next paint.
  if (want.focus) {
    const eng = ctx.engines.addsound;
    const target = focusTargetFor(A().backWay, A().lastLoad);
    const orig = eng.takeFocusTarget;
    let once = target;
    eng.takeFocusTarget = () => { const t = once; once = null; return t; };
    store.set({ addSound: { ...A(), focusSeq: (A().focusSeq || 0) + 1 } });
    await wait(300);
    eng.takeFocusTarget = orig;
    const f = document.activeElement;
    log('focus target', target, '-> focused:', f?.dataset?.spot || f?.tagName, visibleName(f?.querySelector?.('.lab')?.textContent || ''));
  }
  doneAt = since();
  log(`recipe done at ${doneAt} ms on ${key()}`);
}

let offs = [];
// The view state V (SPEC 3.1): kept across remounts while the app runs.
let V = null;
/** The place the next mount opens on (the grid's Open in My sounds), or null. */
let openNext = null;
/** The frame, mounted by views/sounds.js in mode 'mine' (SPEC 3.1). */
export function mountMySounds(el, ctx) { return mySounds.mount(el, ctx); }
/**
 * P3 (SPEC 3.4, Q3): the grid's Open in My sounds, for a library sound My sounds lists as a Connect row: the
 * engine chooses that row, then the Sounds page shows My sounds on its SOUND place (as pressing its cell does).
 * A row the engine does not choose (gone from the list) opens My sounds on its list.
 */
export async function openInMySounds(ctx, id) {
  const ok = await ctx.actions.run('addsound.select', { id }, { source: 'click' });
  openNext = ok && ctx.store.get().addSound?.selected === id ? { place: 'sound', soundFocus: id } : { place: 'sounds' };
  ctx.showSounds?.('mine');
}
export function unmountMySounds() { return mySounds.unmount(); }
const mySounds = {
  id: 'mysounds', title: 'My sounds', icon: '+',
  mount(el, ctx) {
    const { ui, store, actions } = ctx;
    const { h } = ui;
    const eng = ctx.engines?.addsound || null;
    const started = typeof eng?.whyNot === 'function';
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    if (started) eng.ensureConnectScan?.();
    const A = () => store.get().addSound || {};
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
    const mountedAt = performance.now();
    // A press can end on another screen (Go to the Sounds screen): nothing paints or pushes Esc after that.
    let alive = true;
    offs.push(() => { alive = false; });

    // Only touch what changed: screen readers would otherwise hear every repaint. attr() compares with
    // the DOM itself, so a value app.js changed (its aria-disabled sync) is written back.
    const put = (node, t) => { const x = String(t ?? ''); if (node.textContent !== x) node.textContent = x; };
    const attr = (node, k, v) => { if (v == null) { if (node.hasAttribute(k)) node.removeAttribute(k); return; } const s = String(v); if (node.getAttribute(k) !== s) node.setAttribute(k, s); };
    const klass = (node, c) => { if (node.className !== c) node.className = c; };
    const place = (node, r, dx = 0, dy = 0) => {
      node.style.left = u(r.x - dx); node.style.top = u(r.y - dy); node.style.width = u(r.w); node.style.height = u(r.h);
      return node;
    };

    // ---- the frame: one fixed box; every spot and area is placed in it once, here ----
    const root = h('div', { class: 'as' });
    const frame = h('div', { class: 'wz', tabindex: '-1', role: 'group', 'aria-labelledby': 'as-title', 'aria-describedby': 'as-text' });
    root.append(frame);
    el.append(root);
    const area = (name, tag, attrs = {}, ...kids) => {
      const n = h(tag, { 'data-area': name, ...attrs }, ...kids);
      place(n, AREAS[name]);
      frame.append(n);
      return n;
    };
    // A button: an icon (CSS shape, aria-hidden), its label, its key (aria-hidden; the aria-label says it).
    const mkBtn = (cls, attrs = {}) => {
      const ic = h('span', { class: 'as-ic none', 'aria-hidden': 'true' });
      const lab = h('span', { class: 'lab' }, '');
      const kb = h('span', { class: 'kb', 'aria-hidden': 'true' }, '');
      const b = h('button', { class: `btn ${cls}`, type: 'button', ...attrs }, ic, lab, kb);
      b._ic = ic; b._lab = lab; b._kb = kb;
      return b;
    };

    // Kicker row: where you are, the step boxes, "Simulated Orba".
    const kickText = h('span', { class: 'k' }, '');
    const kickSr = h('span', { class: 'sr-only' }, '');
    const boxes = Array.from({ length: 5 }, () => h('i'));
    const steps = h('span', { class: 'steps', 'aria-hidden': 'true' }, ...boxes);
    const mockTag = h('span', { class: 'mock' }, '');
    area('kicker', 'div', { class: 'as-kick' }, kickText, kickSr, steps, mockTag);
    const titleEl = area('title', 'h1', { class: 'as-title', id: 'as-title' });
    // The stop spot comes early in the Tab order: it is at the top right and only shown while sending.
    const spot = {};
    const mkSpot = n => { const b = mkBtn(`as-spot as-${n}`, { 'data-spot': n }); place(b, SPOTS[n]); frame.append(b); spot[n] = b; return b; };
    mkSpot('stop');
    const textEl = area('text', 'p', { class: 'as-text', id: 'as-text' });
    const resultEl = area('result', 'p', { class: 'as-result' });
    const blockEl = area('block', 'p', { class: 'as-block' });
    const helpBox = area('helpBox', 'div', { class: 'as-helpbox', tabindex: '0', role: 'region', 'aria-label': 'Help text' });
    // The file list: the filters (a radio group "Look in"), the count and folder (My sounds), 4 cells, the pager.
    const filtersEl = area('filters', 'div', { role: 'radiogroup', 'aria-label': 'Look in' });
    const filterBtns = [0, 1, 2, 3, 4, 5].map(i => {
      const b = mkBtn('as-filter', { role: 'radio', 'aria-checked': 'false', tabindex: '-1' });
      place(b, AREAS[`filter${i}`], AREAS.filters.x, AREAS.filters.y);   // inside the radio group's own box
      filtersEl.append(b);
      return b;
    });
    const countEl = area('count', 'p', { class: 'as-count' });
    const folderBtn = mkBtn('as-x');
    place(folderBtn, AREAS.folder); folderBtn.dataset.area = 'folder'; frame.append(folderBtn);
    // The list's message: over the cells while looking; beside cell0 ("Open the Sounds to add folder") when empty.
    const listMsg = area('listMsg', 'p', { class: 'as-msg' });
    const emptyMsg = area('emptyMsg', 'p', { class: 'as-msg' });
    const msgEls = { listMsg, emptyMsg };
    const cells = [0, 1, 2, 3].map(i => {
      const t = h('b', {}, ''), sm = h('small', {}, '');
      const b = h('button', { class: 'btn as-cell', type: 'button', 'data-area': `cell${i}`, 'data-cell': String(i), tabindex: '-1' }, t, sm);
      b._b = t; b._s = sm;
      place(b, AREAS[`cell${i}`]);
      frame.append(b);
      b.addEventListener('focus', () => onCellFocus(i));
      return b;
    });
    const pager = {};
    for (const n of ['prev', 'next']) { const b = mkBtn('as-x'); place(b, AREAS[n]); b.dataset.area = n; frame.append(b); pager[n] = b; }
    // The screens' own extras: one element per slot, made once (EDIT's name box is the one input).
    const input = h('input', { class: 'as-input', type: 'text', maxlength: '40', 'aria-label': 'Name for the new Bass sound', spellcheck: 'false', autocomplete: 'off' });
    const edInput = area('edInput', 'div', {}, input);
    const EXTRA_SLOTS = ['edLower', 'edHigher', 'edDetected', 'sendEdit', 'helpPrev', 'helpNext'];
    const extra = {};
    for (const n of EXTRA_SLOTS) { const b = mkBtn('as-x'); place(b, AREAS[n]); b.dataset.area = n; frame.append(b); extra[n] = b; }
    // RUN: the progress bar and the line under it.
    const barFill = h('i');
    const barEl = area('bar', 'div', { class: 'as-bar', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, barFill);
    const barLine = area('barLine', 'p', { class: 'as-barline' });
    for (const n of ['ans0', 'ans1']) mkSpot(n);
    const factsEl = area('facts', 'p', { class: 'as-facts' });
    for (const n of ['alt', 'main', 'back', 'sounds', 'help', 'report', 'where']) mkSpot(n);

    // ---- view state (spec §3.1): module-level, so a remount keeps the place; this mount's own parts start over ----
    V ||= { place: 'sounds', skipFinish: null, filter: lastFilter, page: 0, focusIdx: 0, tried: lastTried, soundFocus: null, helpTopic: null, helpFrom: 'sounds', mineMainSeen: false };
    Object.assign(V, { filter: lastFilter, tried: lastTried, listing: {}, reading: null, decoding: null, fromList: false, libLoad: null, libError: null });
    if (openNext) { Object.assign(V, openNext); openNext = null; }
    let cur = null, curKey = null, armedAt = mountedAt, lastFocusSeq = A().focusSeq || 0;
    let libraryBusy = false, libPoll = null, repaintAt = null, repaintTimer = null, pendingCell = null;
    // pressing: a holding press's run is going (HOLDS_PRESSES, PRESS_BUSY). readSeq: the newest file read or pick (a row read
    // that is overtaken is dropped). pressable / becameAt: G2's own arm guard per armed node.
    let pressing = false, readSeq = 0;
    const pressable = new Map(), becameAt = new Map();
    // While a library press's own confirm is open nothing loads yet: the screen behind it stays as it was.
    const libNow = () => libraryBusy && !ui.confirmOpen?.();
    const flags = { mock: !!ctx.flags?.mock };
    const env = () => (!started ? { flags } : {
      // A whyNot that fails is a refusal, never a silent yes.
      whyNot: (id, args) => { try { return eng.whyNot(id, args) || null; } catch (e) { console.error(e); return 'This cannot run now. See Diagnostics.'; } },
      isEnabled: id => actions.isEnabled(id),
      selectedRow: () => eng.selectedRow?.() || null,
      claimed: () => eng.claimed?.() || null,
      takenBy: n => eng.takenBy?.(n) || null,
      rangeText: () => (typeof eng.rangeText === 'function' ? eng.rangeText() : eng.rangeText),
      // P5 (plan 4.2): the remove keys, the remove settings and the plan cache entry. A throw is a refusal.
      ...(typeof eng.whyNotKey === 'function' ? {
        whyNotKey: (id, args) => { try { return eng.whyNotKey(id, args) || null; } catch (e) { console.error(e); return { key: 'other', text: 'This cannot run now. See Diagnostics.' }; } },
        removeState: () => { try { return eng.removeState?.() || null; } catch (e) { console.error(e); return null; } },
        removeInfo: id => { try { return eng.removeInfo?.(id) || null; } catch (e) { console.error(e); return null; } },
      } : {}),
      // C4: MINE's notice shows until Main was pressed there once (settings.mineMainSeen).
      mineMainSeen: !!ctx.settings?.get?.()?.mineMainSeen,
      flags, now: Date.now,
    });
    const screenNow = () => screenFor(store.get(), libNow() || !V.libLoad ? V : { ...V, libLoad: null }, env());
    // The where line; with the focus on a frame button other than Main (a filter, an Alt after a Cancel), its
    // Enter sentence names that button, since Enter presses it there.
    // A button outside the frame by its name: its aria-label, the nav's name, else its text without key hints.
    const outsideName = n => {
      const lab = n.getAttribute?.('aria-label');
      if (lab) return vn(lab);
      const nm = n.querySelector?.('.nm');
      if (nm) return vn(nm.textContent);
      return vn([...(n.childNodes || [])].filter(k => !(k.nodeType === 1 && (k.classList?.contains('kb') || k.getAttribute?.('aria-hidden') === 'true'))).map(k => k.textContent).join(''));
    };
    const whereLine = () => {
      const sc = screenNow(), line = where(sc, store.get(), env());
      const ae = document.activeElement;
      // F12: the focus on Where am I? itself (a click puts it there): Enter says the line again, never
      // "Press Enter for <Main>"; Main is named by its place instead (mainSentence), as below.
      if (ae === spot.where && !isGone(ae)) return whereForFocus(line, '', enterSentence(sc), 'again', mainSentence(sc));
      // F12: the focus outside the screen (the nav, the dock): Enter presses that button there.
      if (ae && ae !== document.body && !frame.contains(ae) && !ae.closest?.('.modal') && (ae.tagName === 'BUTTON' || ae.getAttribute?.('role') === 'button')) {
        const nm = outsideName(ae);
        if (nm) return whereForFocus(line, nm, enterSentence(sc), 'outside', mainSentence(sc));
      }
      // (Not the row Main uses: the line names it already. A row Main moved away from (H2: its problem will not
      // go away) is named: Enter there presses that row.)
      const cellAt = ae?.dataset?.cell == null ? null : cur?.list?.cells?.[Number(ae.dataset.cell)] || null;
      // MINE (SPEC 4.1): the marked cell is the focused one, and Enter presses it: it is named too.
      const other = !!ae && ae !== spot.main && ae !== spot.where && (ae.dataset?.cell == null || (!!cellAt && (!cellAt.current || cur?.id === 'sounds'))) && frame.contains(ae) && ae.tagName === 'BUTTON' && !isGone(ae);
      return other ? whereForFocus(line, vn(ae._lab?.textContent ?? ae._b?.textContent ?? ae.textContent), enterSentence(sc), '', mainSentence(sc)) : line;
    };

    // ---- FILES: the folder filters. A folder is read only when its filter is pressed (§5.1). ----
    const shotHold = { list: null, read: null, fail: null };   // set only by the screenshot hook (simulated Orba)
    const files = fileSource({ mock: flags.mock, host: ctx.host || null, hold: shotHold });
    // List a folder: "Looking for sound files…" until it answers; the newest press wins.
    async function showFolder(key) {
      V.listing = { [key]: { looking: true } };
      paint();
      // The list's own states are one screen (no new title is said): the line says what happens instead.
      const label = FILTERS.find(f => f.key === key)?.label || 'the folder';
      ui.status(`Looking in ${label}…`);
      const res = await listFolder(files, key);
      if (!res) return null;   // a newer press: that one paints
      V.listing = { [key]: res };
      // J2: a new listing gives every row a new token, so "no longer in the list" (or not there) is over:
      // a row that is listed again can be pressed again.
      if (!res.error) {
        const keep = Object.entries(V.tried || {}).filter(([, t]) => !needsRelist(t));
        if (keep.length !== Object.keys(V.tried || {}).length) V.tried = lastTried = Object.fromEntries(keep);
      }
      paint();
      if (alive && !res.error) { const n = res.files?.length || 0; ui.status(`${label}: ${n === 1 ? '1 file' : `${n} files`}.`); }
      return res;
    }
    // Back on this screen with a folder chosen last: its listing, or the one still on its way (never a new read).
    if (V.filter !== 'starter') {
      if (folders.key === V.filter && folders.res) V.listing = { [V.filter]: folders.res };
      else if (folders.key === V.filter && folders.job) {
        const my = folders.seq;
        V.listing = { [V.filter]: { looking: true } };
        folders.job.then(res => { if (folders.seq === my && folders.key === V.filter) { V.listing = { [V.filter]: res }; paint(); } });
      } else V.filter = lastFilter = 'starter';
    }

    // ---- focus helpers ----
    const isGone = n => !n || !n.isConnected || n.classList.contains('as-gone') || !!n.closest('.as-gone');
    const nodeOf = name => (name === 'frame' ? frame : name === 'input' ? input : name === 'helpbox' ? helpBox : spot[name] || null);
    // Show now; hide after everything else is shown, so a focused element hands its focus to a shown one.
    let toHide = [];
    // Where the focus goes when its element hides or a dialog's opener is gone (C1, SPEC 3.3): a page or note
    // button that hides at the end of its range hands it to its pair (Note lower to Note higher), so a key
    // held on it never lands on Main; anything else hands it to the frame (never <body>, never the nav).
    // A dialog whose opener is gone gives it to the screen's own focus (setFocusFallback below).
    const PAIR = new Map([[pager.next, pager.prev], [pager.prev, pager.next], [extra.edLower, extra.edHigher], [extra.edHigher, extra.edLower]]);
    const fallbackFor = (except = null) => [PAIR.get(except) || null]
      .find(n => n && n !== except && !isGone(n) && !toHide.includes(n)) || frame;
    const focusNode = n => { try { n?.focus({ preventScroll: true }); } catch { /* gone */ } };
    const focusName = name => { const n = nodeOf(name); focusNode(n && !isGone(n) ? n : fallbackFor()); };
    offs.push(ui.setFocusFallback?.(() => { const n = nodeOf(cur?.focus); return n && !isGone(n) ? n : fallbackFor(); }) || (() => {}));
    const show = (n, on) => { if (on) n.classList.remove('as-gone'); else toHide.push(n); };
    const NOTE_END = new Map([[extra.edLower, 'Lowest note reached. The focus is on Note higher.'], [extra.edHigher, 'Highest note reached. The focus is on Note lower.']]);
    const flushHide = () => {
      const list = toHide;
      for (const n of list) {
        if (n.classList.contains('as-gone')) continue;
        // A focused element inside an area that hides (the name box in its slot) hands its focus on first.
        const ae = document.activeElement;
        if (ae && ae !== n && n.contains(ae)) focusNode(fallbackFor(n));
        const had = document.activeElement === n, to = fallbackFor(n);
        showKeepingFocus(n, false, to);
        // The focus went from a hiding button to another one the user did not choose (Note higher after
        // the lowest note, Main after an Alt): a press on it is dropped for 700 ms, and the move is said.
        if (had && to !== frame && armedNode(to)) {
          becameAt.set(to, performance.now());
          // After the note line the press wrote ("Note F#0 …"), so both are read.
          if (NOTE_END.has(n)) { const was = store.get().status?.text || ''; ui.status(/^Note /.test(was) ? `${was} ${NOTE_END.get(n)}` : NOTE_END.get(n), 'info'); }
        }
      }
      toHide = [];
    };

    // ---- painting one press onto a button ----
    const km = () => ctx.keymap?.() || {};
    function paintPress(b, p, k = '') {
      put(b._lab, p.label);
      attr(b, 'data-action', p.id || null);
      attr(b, 'data-wz', p.wz || null);
      put(b._kb, k);
      const name = vn(p.label);
      attr(b, 'aria-label', p.aria || (k ? `${name}${/[.?!:]$/.test(name) ? '' : '.'} Key ${k}` : null));
      klass(b._ic, p.icon ? `as-ic ${p.icon}` : 'as-ic none');
      b.classList.toggle('danger', p.cls === 'danger');
    }
    // C1: a press is shown only when it can be pressed now: never gone, and not one of the screen's own while
    // a Bass sound loads through the library (the screen's line says when they come back).
    const live = (p, b) => !!p && !p.gone && !(libNow() && libGuarded(b));
    const keyOf = (n, p, sc) => {
      if (n === 'main') return sc.enter === 'main' ? 'Enter' : '';
      // J1: on Help, Esc leaves Help (Stop is still pressed here): the Esc key is shown only where Esc stops.
      if (n === 'stop') return p.id === 'addsound.stop' && !p.why && sc.id !== 'help' ? 'Esc' : '';
      // In EDIT's name box the I key types an i: the spot does not show it then.
      if (n === 'where') return document.activeElement === input ? '' : prettyKey([].concat(km()['addsound.say'] ?? []).filter(Boolean));
      return p.id ? prettyKey([].concat(km()[p.id] ?? []).filter(Boolean)) : '';
    };

    function paintScreen(sc) {
      // Kicker, title.
      put(kickText, sc.kicker);
      const st = sc.steps || [];
      boxes.forEach((x, i) => { const b = st[i]; x.style.display = b ? '' : 'none'; klass(x, b?.cls || ''); });
      put(kickSr, st.length ? ` (${st.map((x, i) => (String(x.sr).includes(':') ? x.sr : `${i + 1}: ${x.sr}`)).join(', ')})` : '');
      put(mockTag, sc.mock ? 'Simulated Orba' : '');
      put(titleEl, sc.title);
      attr(titleEl, 'title', sc.title || null);
      // The content block: the list, Help's text box, the checklist's four lines, or text + result.
      const list = sc.list, isHelp = sc.helpText != null, isFiles = sc.id === 'files' && !!list, isSounds = !!list && !isFiles;
      const plain = !list && !isHelp && !sc.block;
      put(textEl, plain ? sc.text : '');
      put(resultEl, plain ? sc.result : '');
      klass(resultEl, `as-result${plain && sc.resultCls ? ` ${sc.resultCls}` : ''}`);
      show(textEl, plain && !!sc.text);
      show(resultEl, plain && !!sc.result);
      put(blockEl, sc.block ? sc.text : '');
      show(blockEl, !!sc.block);
      if (isHelp) {
        if (helpBox.dataset.topic !== sc.key) { helpBox.dataset.topic = sc.key; helpBox.scrollTop = 0; }
        put(helpBox, sc.helpText);
      }
      show(helpBox, isHelp);
      // FILES: the six filters ("Look in"), one of them chosen.
      show(filtersEl, isFiles);
      filterBtns.forEach((b, i) => {
        const f = isFiles ? list.filters?.[i] : null;
        if (f) { paintPress(b, f); attr(b, 'aria-checked', !!f.checked); b.tabIndex = f.checked ? 0 : -1; }
        show(b, live(f, b));
      });
      put(countEl, isSounds ? list.count : '');
      show(countEl, isSounds);
      if (isSounds && list.folder) paintPress(folderBtn, list.folder);
      show(folderBtn, isSounds && live(list.folder, folderBtn));
      // The message in its own area (a list with no msgSlot has it over the cells).
      for (const [n, m] of Object.entries(msgEls)) {
        const on = !!list?.msg && (list.msgSlot || 'listMsg') === n;
        put(m, on ? list.msg : '');
        show(m, on);
      }
      cells.forEach((b, i) => {
        const c = list?.cells?.[i] || null;
        if (c) {
          put(b._b, c.label);
          put(b._s, c.sub || '');
          klass(b, `btn as-cell${c.cls ? ` ${c.cls}` : ''}`);
          attr(b, 'aria-label', c.aria || null);
          // The row Main uses (FILES "Use X", My sounds "Open X"): one mark, the same on both lists.
          attr(b, 'aria-current', c.current ? 'true' : null);
          attr(b, 'data-action', c.id || null);
          attr(b, 'data-wz', c.wz || null);
          b.tabIndex = c.focused ? 0 : -1;
        } else b.tabIndex = -1;
        show(b, live(c, b));
      });
      for (const n of ['prev', 'next']) {
        const p = list?.[n] || null;
        if (p) paintPress(pager[n], { ...p, icon: n === 'prev' ? 'left' : 'right' });
        show(pager[n], live(p, pager[n]));
      }
      // The screen's own extras, each in its own slot.
      const ex = Object.fromEntries((sc.extras || []).filter(x => x?.slot).map(x => [x.slot, x]));
      const inp = ex.edInput;
      if (inp && document.activeElement !== input && input.value !== (inp.value ?? '')) input.value = inp.value ?? '';
      if (inp) attr(input, 'aria-label', inp.aria || 'Name for the new Bass sound');
      show(edInput, !!inp);
      for (const n of EXTRA_SLOTS) {
        const p = ex[n] || null;
        if (p) paintPress(extra[n], p, keyOf(n, p, sc));
        show(extra[n], live(p, extra[n]));
      }
      // RUN: the progress.
      const pr = sc.progress;
      if (pr) {
        const w = `${Math.max(0, Math.min(100, pr.pct | 0))}%`;
        if (barFill.style.width !== w) barFill.style.width = w;
        attr(barEl, 'aria-valuenow', pr.valueNow ?? 0);
        attr(barEl, 'aria-valuetext', pr.valueText || 'Starting');
        put(barLine, pr.line || '');
      }
      show(barEl, !!pr);
      show(barLine, !!pr);
      // The line above the big buttons; on Help it says what waits behind it.
      const facts = isHelp ? sc.result : sc.facts;
      put(factsEl, facts || '');
      attr(factsEl, 'title', facts || null);
      klass(factsEl, `as-facts${(isHelp ? sc.result && sc.resultCls : sc.factsCls) ? ` ${isHelp ? sc.resultCls : sc.factsCls}` : ''}`);
      show(factsEl, !!facts);
      // The 10 spots.
      for (const n of SPOT_NAMES) {
        const p = sc.spots?.[n] || null;
        if (p) paintPress(spot[n], p, keyOf(n, p, sc));
        show(spot[n], live(p, spot[n]));
      }
      flushHide();
    }

    // ---- presses ----
    // A spot whose meaning changes with the screen (Main, Alt, the answers, extras, list cells): the arm
    // guard covers it, and it waits while the stock Bass loads.
    const armedNode = b => !!b && (ARMED.has(b.dataset.spot) || b.classList.contains('as-cell') || (EXTRA_SLOTS.includes(b.dataset.area) && !UNARMED.has(b.dataset.area)) || b === input);
    // The armed buttons whose pressability G2 follows (Help's paging is not one: it is never dropped).
    const ARMED_NODES = [...ARMED_SPOTS.map(n => spot[n]), ...cells, ...EXTRA_SLOTS.filter(n => !UNARMED.has(n)).map(n => extra[n])];
    // What waits while the library loads: the screen's own presses. Back changes nothing on the Orba, and
    // a bar spot is never shown dimmed (F2); neither does Help's "Back to X" (it only changes the view).
    const libGuarded = b => armedNode(b) && b.dataset.spot !== 'back' && !(cur?.id === 'help' && b.dataset.spot === 'main');
    let lastDown = { t: -1e9, el: null };
    frame.addEventListener('pointerdown', e => { lastDown = { t: performance.now(), el: e.target?.closest?.('button') || null }; }, true);
    // When a button's own guard started: the screen change (armedAt), or later when it became pressable
    // without a screen change (G2: a wait ended, the Orba came back, a load ended; or the focus was moved
    // onto it when another button hid).
    const guardAt = b => Math.max(armedAt, becameAt.get(b) ?? -1e9);
    const dropPress = (e, p, b = null) => {
      e?.stopImmediatePropagation?.();
      e?.preventDefault?.();
      const own = !!b && (becameAt.get(b) ?? -1e9) > armedAt;
      ui.status(`${own ? 'This button just changed.' : 'The screen just changed.'} Press again for ${vn(p?.label || 'it')}.`, 'warn');
    };
    // Is this press too soon after the screen changed, or after the button became pressable? (a click, or
    // Enter / Space on the button). A click whose pointer went down before then is dropped too.
    const tooSoon = (b, e) => {
      if (!armedNode(b)) return false;
      const at = guardAt(b);
      const t = performance.now();
      if (t < at + SCREEN_ARM_MS) return true;
      return !!e && e.type === 'click' && e.detail > 0 && lastDown.el === b && lastDown.t < at;
    };
    frame.addEventListener('keydown', e => {
      const b = e.target?.closest?.('button');
      // A key the app already used (Space is the looper key) never presses a button: nothing to drop.
      if ((e.key !== 'Enter' && e.key !== ' ') || e.defaultPrevented || !b || !frame.contains(b)) return;
      if (tooSoon(b, null)) dropPress(e, pressOf(b), b);
    }, true);
    // The press a button holds now (the screen's own, never a copy from an earlier paint).
    function pressOf(b) {
      if (!cur || !b) return null;
      if (b.dataset.spot) return cur.spots?.[b.dataset.spot] || null;
      if (b.dataset.cell) return cur.list?.cells?.[Number(b.dataset.cell)] || null;
      if (b === folderBtn) return cur.list?.folder || null;
      if (b === pager.prev) return cur.list?.prev || null;
      if (b === pager.next) return cur.list?.next || null;
      const fi = filterBtns.indexOf(b);
      if (fi >= 0) return cur.list?.filters?.[fi] || null;
      const slot = b.dataset.area;
      return (cur.extras || []).find(x => x?.slot === slot && x.kind !== 'input') || null;
    }
    async function press(b, e = null) {
      const p = pressOf(b);
      if (!p || isGone(b)) return;
      if (tooSoon(b, e)) { dropPress(e, p, b); return; }
      // The model's reason, never aria-disabled (app.js may have changed that since the paint).
      if (p.why) { ui.status(p.why, 'warn'); return; }
      if (libraryBusy && libGuarded(b)) { ui.status(LIBRARY_BUSY, 'warn'); return; }
      // The last press still runs (its reads before the confirm, the confirm, the job): a second press of
      // the screen's own spots would open a second confirm of the same step, so it waits.
      if (pressWaits({ pressing, armed: armedNode(b), id: p.id })) { ui.status(PRESS_BUSY, 'warn'); return; }
      if (p.wz) { await doWz(p); return; }
      if (p.confirm === 'tick') { await tick(); return; }
      await runPress(p);
    }
    async function runPress(p) {
      if (!p?.id) return;
      if (p.id === 'addsound.say') { sayWhere(); return; }
      const trashed = p.id === 'addsound.trash' ? A().selected ?? null : null;
      const lib = libraryLoad(p.id, A().lastLoad);
      // G5: a way back through the library that fails leaves only a status line: kept for DECIDE's result.
      const backLl = p.id === 'addsound.putBack' || p.id === 'addsound.stockNow' ? A().lastLoad : null;
      const st0 = store.get().status;
      if (backLl) V.libError = null;
      if (lib) {
        libraryBusy = true; V.libLoad = p.id;
        // The busy line and the waiting spots show once the press's own confirm is closed (F5).
        let open = !!ui.confirmOpen?.();
        clearInterval(libPoll);
        libPoll = setInterval(() => { const o = !!ui.confirmOpen?.(); if (o !== open) { open = o; paint(); } }, 100);
        paint();
      }
      // P5: Finish removing {t}… on SOUND shows its result on the remove place (REMOVED or REFUSED).
      const finishFrom = p.id === 'addsound.finishRemove' && V.place === 'sound' ? A().selected ?? null : undefined;
      if (finishFrom !== undefined) { V.place = 'remove'; V.removeAfter = Date.now(); }
      const holds = HOLDS_PRESSES.has(p.id);
      if (holds) pressing = true;
      try {
        for (const step of pressPlan(p, A().selected ?? null)) await run(step.id, step.args);
      } finally {
        if (holds) pressing = false;
        if (lib) { clearInterval(libPoll); libPoll = null; libraryBusy = false; V.libLoad = null; }
        // A Finish removing that ended with no result of its own (Keep it, or refused before the run): back to SOUND,
        // so a later change of the row never opens a REMOVE screen the user did not ask for (the review's
        // STALE-REMOVE-PLACE-AFTER-FINISH-CANCEL).
        if (finishFrom !== undefined && V.place === 'remove') {
          const lr = A().lastRemove;
          if (!(lr && lr.id === finishFrom && Date.parse(lr.at) >= V.removeAfter)) V.place = 'sound';
        }
      }
      if (backLl) {
        const st = store.get().status, ll = A().lastLoad;
        // An error line written by this press (the library's load threw, or the Orba still reports the new
        // sound), while this same load is still undecided: DECIDE shows it in red.
        if (st && st !== st0 && st.level === 'error' && st.text && ll && ll.at === backLl.at && ll.decision == null) V.libError = { at: ll.at, text: st.text };
      }
      // A sound moved to the Recycle Bin: back to the list. (The engine chose the next row; its own screen
      // would put another sound's "Move to the Recycle Bin…" where this one was.) The engine's line ("Moved X
      // to the Recycle Bin.") is the one left on the status line, not the list's name.
      // P5: from REMOVED (the remove place) as from the sound's own screen.
      if (trashed && V.place === 'remove' && !(A().mySounds || []).some(r => r.id === trashed)) V.place = 'sound';
      if (trashed && V.place === 'sound' && !(A().mySounds || []).some(r => r.id === trashed)) {
        const said = store.get().status;
        V.place = 'sounds'; V.soundFocus = A().selected ?? null;
        paint();
        if (said?.text) ui.status(said.text, said.level || 'info');
        return;
      }
      paint();
    }
    for (const b of [...Object.values(spot), ...cells, folderBtn, pager.prev, pager.next, ...filterBtns, ...Object.values(extra)]) {
      b.addEventListener('click', e => { press(b, e); });
    }
    const sayWhere = () => {
      if (started && actions.get?.('addsound.say')) run('addsound.say');
      else ui.status(whereLine(), 'info', { speak: 'now' });
    };

    // F: a row read ends when the place the user goes to does not show the list (or Help over it), unless the
    // engine is decoding its bytes already (F2: V.decoding; the read then finishes and keeps its problem).
    function endReadFor(place) {
      if (V.reading && placeEndsRead({ reading: V.reading, decoding: V.decoding, toScreen: screenFor(store.get(), { ...V, place }, env()).id })) { readSeq++; V.reading = null; }
    }
    // View-only presses (data-wz).
    async function doWz(p) {
      const a = p.args || {};
      switch (p.wz) {
        case 'place':
          endReadFor(a.place || 'flow');
          V.place = a.place || 'flow'; if (V.place !== 'help') V.helpTopic = null; break;
        case 'help':
          if (cur?.id === 'nostart') { ui.status('My sounds did not start. See Diagnostics.', 'warn'); return; }
          // Back on Help goes to the place it was opened from (My sounds, one sound, the file list…).
          if (V.place !== 'help') V.helpFrom = V.place;
          V.place = 'help'; V.helpTopic = a.topic || null; break;
        case 'helpTopic': V.helpTopic = a.key || null; break;
        // P5 (SPEC 6.7): Remove {t}… opens the REMOVE screen of the chosen sound; a run's result from here on shows.
        case 'removeOpen': if (a.id && A().selected !== a.id) return; V.place = 'remove'; V.removeAfter = Date.now(); break;
        case 'say': ui.status(a.text || '', 'info', { speak: 'now' }); return;
        case 'where': sayWhere(); return;
        case 'recheck': await checkAgain(); return;
        case 'useRow': await useRow(a.token); return;
        // A filter: the starter sounds at once; a folder is listed now (again, when it is the chosen one).
        case 'filter':
          if (!FILTERS.some(f => f.key === a.key)) return;
          // J4: another filter is a new choice: a row still being read is dropped (as Back and My sounds drop it).
          if (filterEndsRead({ reading: V.reading, decoding: V.decoding })) { readSeq++; V.reading = null; }
          V.filter = lastFilter = a.key; V.page = 0; V.focusIdx = 0;
          if (a.key !== 'starter') { await showFolder(a.key); return; }
          // F15: the starter sounds need no listing, but the line says what is shown, as a folder's does.
          paint();
          ui.status(`Starter sounds: ${STARTERS.length === 1 ? '1 file' : `${STARTERS.length} files`}.`);
          return;
        case 'relist': if (V.filter !== 'starter') { V.page = 0; V.focusIdx = 0; await showFolder(V.filter); } return;
        case 'openToAdd': await openToAdd(); return;
        case 'filesPage': {
          V.page = Math.max(0, (V.page | 0) + (a.dir | 0)); V.focusIdx = 0;
          paint();
          // F15: the page is said, so a speech or auto-click user hears that the press did something.
          const l = cur?.list;
          if (l && cur.id === 'files') ui.status(`Page ${(l.page | 0) + 1} of ${l.pages || 1}.`);
          return;
        }
        case 'later': await clearDraft(); ui.status(`${a.title || 'The sound'} is in My sounds.`); V.place = 'sounds'; break;
        case 'another': await clearDraft(); V.place = 'files'; break;
        // DONEKEPT, DONEBACK: Back to my sounds (the finished sound's draft is cleared, as Add another sound does).
        case 'mine': await clearDraft(); V.place = 'sounds'; break;
        // MINE's Main (SPEC 4.1): the file list. C4: the notice about Main goes once Main was pressed here.
        case 'addSound':
          if (!V.mineMainSeen) { V.mineMainSeen = true; try { ctx.settings?.save?.({ mineMainSeen: 1 }); } catch (e) { console.error(e); } }
          V.place = 'files'; V.skipFinish = null; break;
        // "Add a different sound": the file list, also while the draft of the stopped sound is still there.
        case 'skipFinish': V.skipFinish = a.id || null; V.place = 'files'; break;
        case 'editDone': await editDone(); return;
        // One sound opens only when the engine chose that row (a row gone from the list opens nothing).
        case 'openSound': V.soundFocus = a.id || null; await run('addsound.select', { id: a.id }); if (A().selected === a.id) V.place = 'sound'; break;
        default: return;
      }
      paint();
    }

    // The chosen file of a finished sound is cleared (never when there is none: the action would say so).
    const clearDraft = async () => { if ((A().draft?.phase || 'empty') !== 'empty') await run('addsound.clear'); };

    // ---- ORBAWAIT-connect "Check again" (E5): one check at a time ----
    let checking = false;
    async function checkAgain() {
      if (checking) { ui.status(CHECKING_CONNECT); return; }
      checking = true;
      ui.status(CHECKING_CONNECT);
      try { await eng?.recheckConnect?.(); } catch (e) { console.error(e); } finally { checking = false; }
      paint();
      // Closed: the screen goes on by itself (and says its own title). Still open: said here, since the
      // engine says only an item that turns not-ok.
      // Still open, or the check itself still did not work (its own words, never "still open").
      if (alive && cur?.key === 'orbawait-connect') ui.status(cur.title === CONNECT_UNCHECKED_TITLE ? STILL_UNCHECKED : STILL_CONNECT, 'warn');
    }

    // ---- the confirm of the view's own ----
    async function tick() {
      const st = A().checklist?.tick?.statements;
      const lines = st?.length === TICK_STATEMENTS.length ? st : TICK_STATEMENTS;
      const ok = await ui.confirm({
        title: 'Are all four true?',
        body: lines.map((t, i) => `${i + 1}. ${t}`).join(' '),
        confirmLabel: 'All four are true', cancelLabel: 'Not yet', returnFocus: () => (isGone(spot.main) ? null : spot.main),
      });
      if (!ok) { ui.status('Cancelled. Nothing was changed.'); return; }
      await run('addsound.tick', { ticked: true });
      paint();
    }

    // ---- EDIT: the name box ----
    async function editDone() {
      await run('addsound.setName', { name: input.value, announce: true });
      const sc = screenNow();
      if (sc.id === 'edit' && sc.editOk && V.place === 'edit') { V.place = 'flow'; paint(); return; }
      paint();
      // The name cannot be used yet: say the name note (the line under the title).
      if (sc.id === 'edit' && !sc.editOk && sc.result) ui.status(sc.result, sc.resultCls === 'warn' ? 'warn' : 'info', { speak: 'now' });
    }
    input.addEventListener('input', () => { run('addsound.setName', { name: input.value }); syncEscape(); });
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      if (tooSoon(input, null)) { dropPress(null, cur?.spots?.main); return; }
      if (cur?.id === 'edit') editDone();
    });
    for (const ev of ['focus', 'blur']) input.addEventListener(ev, () => { syncEscape(); paint(); });

    // ---- FILES: a row press (spec §5.3): its bytes, then addsound.drop; a ready draft goes on to SEND ----
    const lastUse = new Map();
    // The problem a row gave (null: none), kept for this app session (by fileKey: a listing's tokens are new each
    // time): { text, kind }. H2: the kind says if a retry can help ('read': the file could not be read), never the words.
    const setTried = (k, problem) => {
      const { [k]: _, ...rest } = V.tried;
      V.tried = lastTried = problem?.text ? { ...rest, [k]: problem } : rest;
    };
    async function useRow(token) {
      const f = fileRows(V, V.filter).rows.find(r => r.token === token);
      if (!f || V.reading) return;
      // J3, F1: a row whose problem no press can change (its listed length is over the limit, or a read gave a
      // problem a retry does not fix, and the file is the same): it is not read again (it never gets the mark
      // or Main); its problem is said again.
      const known = V.tried?.[fileKey(f)] || listedProblem(f);
      if (lastingProblem(known)) { ui.status(triedText(known) || NO_FILE, 'warn'); return; }
      const t = performance.now();
      if (t - (lastUse.get(token) ?? -1e9) < 800) return;   // a burst on one row (addsound.drop has none of its own)
      lastUse.set(token, t);
      // The mark (the row Main uses) is on the pressed row while it is read, and after a problem.
      const at = (cur?.list?.cells || []).findIndex(c => c?.args?.token === token);
      if (at >= 0) V.focusIdx = at;
      // F1: after a problem that moves Main to another row, the focus follows Main when it was on this row,
      // so Enter does Main (the Enter key shown on it), never this useless read again.
      const followMain = problem => { if (!canRetry(problem) && at >= 0 && document.activeElement === cells[at]) focusName('main'); };
      V.reading = token; V.fromList = true;
      // F: this read's number, and the draft it would replace. A slow read (a OneDrive file that is
      // downloaded first) is used only if nothing else was chosen meanwhile ("Other file…", a drop, a
      // remount), so it never replaces a newer choice or moves the user off another screen.
      const mySeq = ++readSeq, draftAtPress = A().draft;
      const wanted = () => readStillWanted({ alive, reading: V.reading, token, seq: readSeq, mySeq, draftAtPress, draftNow: A().draft });
      // Not used: the list never stays on "Reading…" for it (a newer read owns V.reading then).
      const dropRead = () => { if (alive && V.reading === token && readSeq === mySeq) { V.reading = null; paint(); } };
      paint();
      ui.status(`Reading ${f.name}…`);
      const k = fileKey(f);
      let file;
      try { file = await files.read(f); } catch (e) {
        if (!wanted()) { dropRead(); return; }
        V.reading = null;
        // The file could not be read. Its kind (J2), never its words, says what helps: 'read' (busy, locked,
        // only in the cloud, a timeout: a retry may work), 'notListed' or 'gone' (Look again), 'type' or 'size' (lasting).
        setTried(k, { text: e?.message || NO_FILE, kind: e?.kind || 'read' });
        ui.status(V.tried[k].text, 'warn');
        paint();
        followMain(V.tried[k]);
        return;
      }
      if (!wanted()) { dropRead(); return; }
      // The user went on to change the old sound's name meanwhile: the typed name is never replaced.
      if (V.place === 'edit') { V.reading = null; paint(); return; }
      const before = A().draft;
      // F2: from here the engine has the bytes (its draft is this file now): leaving the list no longer drops
      // the read; it finishes, and keeps its problem or becomes the draft.
      V.decoding = token;
      try { await run('addsound.drop', file); } finally { if (V.reading === token) V.reading = null; if (V.decoding === token) V.decoding = null; }
      if (!alive || readSeq !== mySeq) return;
      const d = A().draft || {};
      if (d === before) { paint(); return; }   // the press did not run: nothing was tried
      // The add flow goes on only from the list (or the flow), never from another place opened meanwhile.
      if (d.phase === 'ready') { if (V.place === 'files' || V.place === 'flow') V.place = 'flow'; setTried(k, null); }
      else {
        // The engine read the bytes and refused them (too long, too short, not audio…): its kind, which a retry never changes.
        setTried(k, { text: d.error || 'This file could not be read as audio.', kind: d.errorKind || 'file' });
        ui.status(V.tried[k].text, 'warn');
      }
      paint();
      if (d.phase !== 'ready' && V.tried[k]) followMain(V.tried[k]);
    }
    // "Open the Sounds to add folder" (files-empty): Windows opens it (made if it is not there), and the
    // list shows it, so "Look again" lists it once sound files are put there.
    async function openToAdd() {
      let r;
      try { r = await ctx.host?.openFolder?.('Sounds to add'); } catch { r = 'error'; }
      if (typeof r === 'string' && r) { ui.status('The Sounds to add folder could not be opened.', 'warn'); return; }
      V.filter = lastFilter = 'toadd'; V.page = 0; V.focusIdx = 0;
      const res = await showFolder('toadd');
      const none = !res?.files?.length;
      ui.status(`Opened the Sounds to add folder. Put sound files there, then press ${none ? 'Look again' : 'Sounds to add'}.`);
    }

    // ---- the 2 x 2 grid (FILES, My sounds): arrow keys; never PageUp, PageDown, Home, End or Space ----
    function onCellFocus(i) {
      const c = cur?.list?.cells?.[i];
      if (!c) return;
      if (cur.id === 'files') { if (V.focusIdx !== i) { V.focusIdx = i; paint(); } }
      else if (c.args?.id && V.soundFocus !== c.args.id) { V.soundFocus = c.args.id; paint(); }
    }
    frame.addEventListener('keydown', e => {
      const b = e.target?.closest?.('[data-cell]');
      if (!b || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !cur?.list) return;
      const l = cur.list, idx = Number(b.dataset.cell);
      const count = (l.cells || []).filter(Boolean).length;
      const mv = gridMove(idx, e.key, { count, page: l.page | 0, pages: l.pages || 1 });
      if (!mv) return;
      e.preventDefault();
      if (cur.id === 'files') {
        V.page = mv.page; V.focusIdx = mv.idx; pendingCell = mv.idx; paint();
      } else if (mv.page !== (l.page | 0)) {
        pendingCell = mv.idx;
        Promise.resolve(run(mv.page > (l.page | 0) ? 'addsound.pageNext' : 'addsound.pagePrev')).then(() => paint());
      } else focusNode(cells[mv.idx]);
    });
    // The filters: Left / Right move along the shown ones and choose (a radio group).
    filtersEl.addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      const on = filterBtns.filter(b => !isGone(b));
      const i = on.indexOf(document.activeElement);
      const to = on[(Math.max(0, i) + dir + on.length) % on.length];
      if (to && to !== document.activeElement) { focusNode(to); press(to); }
    });

    // ---- Enter on the frame: the screen's Enter (Main, or the where line). Never an answer. ----
    // Help's text box is the automatic focus there: Enter in it is the frame's Enter (Main, "Back to X").
    frame.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.target !== frame && e.target !== helpBox)) return;
      if (ui.confirmOpen?.()) return;
      e.preventDefault();
      // A press in Main's middle (not where the last click was), so its confirm puts Yes away from Main.
      if (cur?.enter === 'main' && !isGone(spot.main)) { ui.notePressAt?.(spot.main); press(spot.main); }
      else sayWhere();
    });

    // ---- drop a file anywhere on the screen: only while a sound is being chosen (FILES or SEND) ----
    const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
    el.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; frame.classList.add('drag'); });
    el.addEventListener('dragleave', e => { if (!el.contains(e.relatedTarget)) frame.classList.remove('drag'); });
    el.addEventListener('drop', async e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      frame.classList.remove('drag');
      if (cur?.id !== 'files' && cur?.id !== 'send') { ui.status('Finish this step first. Then choose a sound.'); return; }
      // One file at a time: a row of the list that is being read is finished first.
      if (V.reading || A().draft?.phase === 'reading') { ui.status('Reading the file…', 'warn'); return; }
      const f = e.dataTransfer.files?.[0];
      if (!f) return;
      if (f.size > MAX_FILE_BYTES) { ui.status(TOO_BIG, 'warn'); return; }
      // A drop is the newest choice: a row of the list still being read is dropped (F).
      const mySeq = ++readSeq, draftAtPress = A().draft;
      let buf;
      try { buf = await f.arrayBuffer(); } catch { if (alive) ui.status('This file could not be read.', 'warn'); return; }
      if (!alive || readSeq !== mySeq || A().draft !== draftAtPress) return;
      V.fromList = false;
      await run('addsound.drop', { name: f.name, size: f.size, bytes: new Uint8Array(buf) });
      if (!alive || readSeq !== mySeq) return;
      if (A().draft?.phase === 'ready' && (V.place === 'files' || V.place === 'flow')) V.place = 'flow';
      paint();
    });

    // ---- Esc (spec §3.3): one handler on the escape stack at a time ----
    let esc = { kind: null, off: null };
    function syncEscape() {
      if (!alive) return;
      const j = A().job || {};
      const want = !cur ? null : escapeFor({ phase: j.phase || 'idle', stopRequested: !!j.stopRequested, sideBusy: !!eng?.sideBusy?.(), screen: cur });
      if (want === esc.kind) return;
      esc.off?.();
      esc = { kind: want, off: want ? ui.pushEscape(() => onEscape(want)) : null };
    }
    function onEscape(kind) {
      switch (kind) {
        case 'stop': actions.run('addsound.stop', {}, { source: 'key' }); break;
        case 'busy': { const t = busyEscText(A().job); if (t) ui.status(t); break; }
        case 'back': if (cur?.back && !cur.back.why) { if (cur.back.wz) doWz(cur.back); else runPress(cur.back); } break;
        case 'done': if (cur?.id === 'edit') editDone(); break;
        case 'say': ui.status(cur?.escSay || whereLine(), 'info', { speak: 'now' }); break;
        default: break;
      }
    }
    offs.push(() => { esc.off?.(); esc = { kind: null, off: null }; });

    // ---- paint ----
    function paintOnce() {
      const s = store.get(), a = s.addSound || {};
      // "Go back to the app" (the close question): the flow, and the spot that holds the way back.
      let backTarget;
      if ((a.focusSeq || 0) !== lastFocusSeq) {
        lastFocusSeq = a.focusSeq || 0;
        backTarget = eng?.takeFocusTarget?.() ?? null;
        endReadFor('flow');
        V.place = 'flow';
      }
      // A question the engine opened My sounds for (onShowPutBack): it covers every place, so nothing else moves.
      const sc = screenNow();
      // armKey: the key, or (SOUND) the key with its row, so another row under one sound's screen re-arms too.
      const ak = sc.armKey || sc.key;
      const changed = ak !== curKey;
      const prev = cur;
      cur = sc;
      if (changed) {
        curKey = ak;
        armedAt = performance.now();
      }
      paintScreen(sc);
      // G2: each armed button that became pressable in this paint without a screen change gets its own guard.
      const tNow = performance.now();
      const mainWas = pressable.get(spot.main);
      for (const n of ARMED_NODES) {
        const now = !isGone(n);
        if (changed) becameAt.delete(n);   // the screen change's own guard covers it
        else becameAt.set(n, becamePressable(pressable.get(n), now, tNow, becameAt.get(n)));
        pressable.set(n, now);
      }
      // C1: Main shows again on the same screen: the focus goes to it only if it is still on the frame.
      if (!changed && mainWas === false && pressable.get(spot.main) && document.activeElement === frame) focusNode(spot.main);
      syncEscape();
      // Said once in the live region (spoken only with "speak all"), unless a warning was just written. The
      // same screen in another state (a wait that ended, the file list looking or reading) says nothing new:
      // the press's own line stays (a where line asked for during the wait is not cut). Help's topics are said.
      if (changed && (!focusStays(prev, sc) || sc.id === 'help')) {
        const stl = s.status;
        const warned = stl && (stl.level === 'warn' || stl.level === 'error') && Date.now() - (Number(stl.at) || 0) < 1000;
        // A kicker that is the title is said once.
        if (!warned) ui.status((vn(sc.kicker) === vn(sc.title) ? sent(sc.title) : `${sent(sc.kicker)} ${sent(sc.title)}`).trim(), 'info');
      }
      if (backTarget !== undefined) focusName(goBackSpot(sc, backTarget));
      else if (changed) {
        const ae = document.activeElement;
        // The same screen (Help's next topic, the end of an answer's short wait): a shown button in the
        // frame keeps the focus (F10, F11). Otherwise the screen's own focus.
        const stays = focusStays(prev, sc) && !!ae && ae !== frame && frame.contains(ae) && !isGone(ae);
        if ((!ae || ae === document.body || frame.contains(ae)) && !stays) focusName(sc.focus);
      }
      if (pendingCell != null) {
        // The arrow keys' cell, or (a last page with fewer rows) the row the list marks: never Main.
        const n = [cells[pendingCell], cells[cur.list?.focusIdx | 0], ...[...cells].reverse()].find(x => x && !isGone(x));
        pendingCell = null;
        if (n) focusNode(n);
      }
      // A screen that changes by the clock (the answers' and Keep's short wait, the 10 s after a stop).
      if (sc.repaintAt !== repaintAt) {
        clearTimeout(repaintTimer);
        repaintAt = sc.repaintAt;
        if (repaintAt) repaintTimer = setTimeout(() => { repaintAt = null; paint(); }, Math.max(0, repaintAt - Date.now()) + 30);
      }
    }
    // A store change made while painting (an action run from here) paints once more afterwards.
    let painting = false, again = false;
    function paint() {
      if (!alive) return;
      if (painting) { again = true; return; }
      painting = true;
      try {
        for (let n = 0; n < 3; n++) {
          again = false;
          try { paintOnce(); } catch (e) { console.error('my sounds paint', e); }
          if (!again) break;
        }
      } finally { painting = false; }
    }
    // Subscribed after app.js's aria-disabled sync (device, settings, the job phase); that sync skips the
    // frame (.wz), so nothing here is ever dimmed by it.
    offs.push(store.subscribe(paint, ['addSound', 'device', 'settings', 'library', 'looper', 'scenes', 'capture', 'ui']));
    if (started) {
      eng.setPageSize?.(4);
      offs.push(eng.setWhere?.(whereLine) || (() => {}));
      offs.push(() => eng.stopPreview?.());   // leaving the screen ends "Hear it on this PC" (a send goes on)
    }
    offs.push(() => { clearTimeout(repaintTimer); clearInterval(libPoll); });
    paint();

    // The screenshot hook: simulated Orba only, 900 ms after mount.
    const want = ctx.flags?.mock ? parseShot(ctx.flags.screenshot) : null;
    if (want) {
      const view = { screen: () => cur, where: whereLine, armedAt: () => armedAt, mountedAt, hold: shotHold };
      setTimeout(() => runShotHook(el, ctx, want, view).catch(e => console.log('[shot-hook] failed:', e?.message || e)), 900);
    }
  },
  unmount() { offs.forEach(f => { try { f(); } catch (e) { console.error(e); } }); offs = []; },
};
export default mySounds;
