// My sounds, one step at a time: the renderer of the screen model (views/mysounds-model.js).
// It is the Sounds page in mode 'mine' (SPEC 3.1): views/sounds.js mounts it through mountMySounds(el, ctx)
// and unmounts it when the mode changes; it is not in VIEWS. Its state V (the place, the filter, the
// focus) is module-level, so it survives a remount. The default place is 'sounds' (MINE, the list).
// mount() builds one frame (.as > .wz) in the Sounds page's look (2026-12-08): a header row, then your
// sounds (or the files to choose from) as cover tiles on the left and the details panel on the right, with
// 10 persistent spot buttons (Main at the bottom right). Every rectangle comes from frameLayout() of the
// frame's size, so the same button is always in the same place at a given window size, on every screen.
// paint() writes whatever screenFor() returns: labels, data-action / data-wz,
// aria-label and .as-gone (hidden, space kept). C1 (SPEC 3.3): a press that cannot run now is hidden with
// its reason on the screen, never dimmed: no frame button ever has aria-disabled="true", and app.js's
// generic aria-disabled loops skip the frame (.wz). Nothing here decides which screen is up.
// Rules kept here (redesign spec §2.6): presses on the screen's own spots are dropped for 700 ms after
// the screen changed (the arm guard); a refused press says why and runs nothing; Enter on the frame
// runs the screen's Enter (Main, or the where line); Esc is escapeFor(); the focus moves only when the
// screen changes and the focus was in the frame (never out of the nav); the question screen keeps
// its answers out of every automatic focus; the view repaints after app.js's aria-disabled sync.
// The view has no confirm of its own: every question is the engine's (the four things are a line in its first one).
// Space is the looper key; Home, End, PageUp, PageDown and F6-F12 belong to the user's tools.
import { prettyKey } from '../input.js';
import { MAX_FILE_BYTES, TOO_BIG, KEEP_WAIT_MS, busyEscText, focusTargetFor } from '../engines/addsound.js';
import { artColor } from '../soundsgrid.js';
import { OWN_PARTS } from '../../core/ownparts.js';
import { sawWav, starterWav, MOCK_LISTING, mockBytes, STARTERS } from '../../core/starters.js';
import {
  SPOT_NAMES, frameLayout, panelFor, LAYOUT, PAGE_MAX, mineList, ARMED_SPOTS, UNARMED_EXTRAS, SCREEN_ARM_MS, screenFor, where, enterSentence, mainSentence, escapeFor, goBackSpot, pressPlan, gridMove,
  FILTERS, fileRows, fileKey, ipcMessage, visibleName, showKeepingFocus, focusStays, CONNECT_UNCHECKED_TITLE, CONFIRMED_IDS, OWN_CONFIRM_IDS,
  canRetry, needsRelist, lastingProblem, listedProblem, triedText, partArmKey, partFocusOf,
} from './mysounds-model.js';

// The screen model (screenFor, frameLayout, the moved helpers and the rest) is re-exported, so the tests that
// load this view find everything here.
export * from './mysounds-model.js';
// The screenshot hook's test sound lives in core/starters.js; re-exported for the tests that load this view.
export { sawWav };

const STYLE_ID = 'as-style';
const CSS = `
/* While My sounds is up, the header's status line holds two lines (the slot is 44px tall, so nothing moves):
   a result said only there ("Check again", the arm guard, a refused press) is read in full, not cut at ~45 characters. */
body:has(.as) #statusLine { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-height: 19px; overflow-wrap: break-word; }
#main > .view:has(> .as) { height: 100%; }
.as { height: 100%; min-height: 0; }
.as .as-gone { visibility: hidden; }
.wz { position: relative; width: 100%; height: 100%; min-width: ${LAYOUT.minW}px; min-height: ${LAYOUT.minH}px; color: var(--text); font-family: var(--font); }
.wz:focus { outline: none; }
.wz.drag { outline: 1px dashed var(--edge); outline-offset: 4px; }
.wz > [data-spot], .wz > [data-area] { position: absolute; box-sizing: border-box; margin: 0; min-width: 0; }
.wz :focus-visible { outline: 3px solid var(--focus); outline-offset: -4px; }

/* the header: My sounds (as the grid's Sounds), the kicker under it */
.as-head { display: flex; flex-direction: column; justify-content: center; gap: 2px; overflow: hidden; container-type: inline-size; }
.as-head .h1 { margin: 0; line-height: 32px; display: flex; align-items: center; min-width: 0; }
.as-head .h1 .as-hw { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }   /* the ? (help.js) stays in view */
.as-head .help-q { width: 40px; height: 40px; min-width: 40px; margin-block: -4px; }   /* fits the 64px head, which clips */
.as-kick { display: flex; align-items: center; gap: 8px; font-size: 15px; line-height: 20px; color: var(--text-2); white-space: nowrap; overflow: hidden; }
.as-kick .k { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.as-kick .mock { flex: none; margin-left: auto; color: var(--text-3); }
/* a narrow header keeps My sounds and the kicker; the app's own header says Simulated Orba too */
@container (max-width: 380px) { .as-kick .mock { display: none; } }
.wz .steps { flex: none; display: inline-flex; align-items: center; gap: 4px; }
.wz .steps i { width: 12px; height: 12px; border: 1px solid var(--edge); display: inline-block; box-sizing: border-box; }
.wz .steps i.done { background: var(--lit); border-color: var(--lit); }
.wz .steps i.now { border: 2px solid var(--lit); }
.wz .steps i.bad { background: var(--warn); border-color: var(--warn); }

/* the pager row's page line (as the grid's) */
.as-info { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; overflow: hidden; }
.as-info span { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.as-info .l1 { font: 600 17px/22px var(--font); }
.as-info .l2 { font-size: 14px; line-height: 18px; color: var(--text-2); }
.as-info span:empty { display: none; }
.as-info.foot { align-items: flex-start; }
.as-info.foot .l1 { font: 400 14px/24px var(--font); color: var(--text-3); }

/* the cover tiles (the grid's cards: initials on the part's colour, a badge, the name and one line). Lead is a
   neutral grey here, as on the Sounds page (the global --lead is lavender). */
.as { --lead-flat: #8f949b; }
.wz .btn.as-cell { display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 0; padding: 0; border: 2px solid var(--line); background: var(--panel); text-align: left; overflow: hidden; }
.wz .as-cover { position: relative; flex: 1 1 auto; min-height: 0; display: grid; place-items: center; background: var(--bass); overflow: hidden; }
.wz .as-art { font: 700 34px var(--font); color: #151618; }
.wz .as-badge { position: absolute; left: 6px; bottom: 6px; max-width: calc(100% - 12px); padding: 2px 7px; box-sizing: border-box; font: 600 12px/16px var(--font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: rgba(18, 19, 21, .86); color: var(--text); }
.wz .as-badge:empty { display: none; }
.wz .as-badge.lit { background: var(--lit); color: var(--lit-ink); }
.wz .as-badge.warn { color: var(--warn); }
.wz .as-ctext { flex: none; height: ${LAYOUT.tileText}px; box-sizing: border-box; display: flex; flex-direction: column; gap: 1px; min-width: 0; padding: 6px 8px 0; }
.wz .as-cell b, .wz .as-cell small { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wz .as-cell b { font: 600 15px/20px var(--font); color: var(--text); }
.wz .as-cell small { font: 400 13px/17px var(--font); color: var(--text-3); }
.wz .as-cell.warn small { color: var(--warn); }
/* the tile the keyboard is on (My sounds), the open sound, or the file Main uses: the grid's mark (4 px, flat, square) */
.wz .btn.as-cell[aria-current="true"], .wz .btn.as-cell[aria-current="true"]:hover:not(:disabled):not([aria-disabled="true"]) { border: 4px solid var(--lit); }
.as-msg { font-size: 16px; line-height: 22px; color: var(--text-2); overflow: hidden; }
.as-hint { font-size: 14px; line-height: 24px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.as-rule { background: var(--line); }

/* FILES: the six places, chips over the tiles (one row, or two of three) */
.wz [data-area="filters"] { display: grid; grid-template-columns: repeat(var(--fc, 6), minmax(0, 1fr)); grid-auto-rows: 64px; gap: 8px 8px; }
.wz .as-filter { padding: 0 8px; font-size: 16px; }
.wz .as-filter[aria-checked="true"] { background: var(--lit); border-color: var(--lit); color: var(--lit-ink); }

/* the details panel: the card's title, text and extras; its answers, Alt and Main are the spots under it */
/* A panel too short for its text and its buttons (a small window, a big Screen size) scrolls as a whole: the
   text keeps at least 64 px, and no button is ever cut off. */
.as-panel { display: flex; flex-direction: column; gap: 10px; overflow-x: hidden; overflow-y: auto; }
.as-panel::-webkit-scrollbar { width: 12px; }
.as-panel::-webkit-scrollbar-track { background: var(--bg-2); }
.as-panel::-webkit-scrollbar-thumb { background: var(--edge); border: 3px solid var(--bg-2); }
.as-panel::-webkit-scrollbar-button { display: none; }
.as-pbody { flex: 1 1 auto; min-height: 64px; display: flex; flex-direction: column; gap: 10px; overflow-x: hidden; overflow-y: auto; }
.as-pbody::-webkit-scrollbar { width: 12px; }
.as-pbody::-webkit-scrollbar-track { background: var(--bg-2); }
.as-pbody::-webkit-scrollbar-thumb { background: var(--edge); border: 3px solid var(--bg-2); }
.as-pbody::-webkit-scrollbar-button { display: none; }
.as-panel > .as-gone, .as-pbody > .as-gone, .as-tools > .as-gone { display: none; }
.as-ptop { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
.as-pcover { flex: none; width: 132px; height: 132px; display: grid; place-items: center; background: var(--bass); }
.as-pcover .as-art { font-size: 44px; }
.as-panel.nocover .as-pcover, .as-panel.fitnocover .as-pcover, .as-pcover:empty, .as-pcover.none { display: none; }
.as-ptitles { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.as-title { margin: 0; font: 600 21px/26px var(--font); color: var(--text); overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.as-tag { align-self: flex-start; padding: 3px 8px; border: 1px solid var(--edge); font: 600 14px/18px var(--font); color: var(--text); }
.as-tag:empty { display: none; }
.as-tag.lit { background: var(--lit); border-color: var(--lit); color: var(--lit-ink); }
.as-tag.warn { color: var(--warn); border-color: var(--warn); }
.as-text { margin: 0; font-size: 16px; line-height: 22px; color: var(--text); white-space: pre-line; overflow-wrap: break-word; }
.as-result { margin: 0; font-size: 15px; line-height: 21px; color: var(--text-2); overflow-wrap: break-word; }
.as-result.warn, .as-facts.warn { color: var(--warn); }
.as-result.bad { color: var(--danger); }
.as-block { margin: 0; font-size: 15px; line-height: 21px; color: var(--text); white-space: pre-line; }
.as-count { margin: 0; font-size: 15px; line-height: 21px; color: var(--text-2); overflow-wrap: break-word; }
.as-facts { margin: 0; flex: none; font-size: 14px; line-height: 20px; color: var(--text-2); overflow-wrap: break-word; }
.as-bar { flex: none; height: 12px; background: var(--panel-2); }
.as-bar > i { display: block; height: 100%; width: 0; background: var(--lit); }
.as-barline { margin: 0; font-size: 15px; line-height: 20px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.as-helpbox { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 8px 4px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: 15px; line-height: 22px; color: var(--text); white-space: pre-line; overflow-wrap: break-word; }
.as-helpbox::-webkit-scrollbar { width: 12px; }
.as-helpbox::-webkit-scrollbar-track { background: var(--bg-2); }
.as-helpbox::-webkit-scrollbar-thumb { background: var(--edge); border: 3px solid var(--bg-2); }
.as-helpbox::-webkit-scrollbar-button { display: none; }
/* the panel's own buttons (Open the folder, the name box and notes, Change name or note, Help's topics): at its foot */
.as-tools { flex: none; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px; container-type: inline-size; }
/* a narrow panel (300 px): the three note buttons drop their arrow and some padding, so their names fit on two lines */
@container (max-width: 330px) {
  .as-tools > [data-area="edLower"], .as-tools > [data-area="edHigher"], .as-tools > [data-area="edDetected"] { padding: 0 6px; }
  .as-tools > [data-area="edLower"] .as-ic, .as-tools > [data-area="edHigher"] .as-ic, .as-tools > [data-area="edDetected"] .as-ic { display: none; }
}
.as-tools > * { grid-column: span 6; height: 64px; box-sizing: border-box; }
.as-tools > [data-area="edLower"] { grid-column: 1 / span 2; }
.as-tools > [data-area="edHigher"] { grid-column: 3 / span 2; }
.as-tools > [data-area="edDetected"] { grid-column: 5 / span 2; }

/* buttons */
.wz .btn { min-height: 0; min-width: 0; padding: 0 12px; gap: 8px; line-height: 1.2; font-size: 16px; }
/* line-height 1.3: the font's own height fits in the line box, so a one-line label never scrolls */
.wz .btn .lab { flex: 1 1 auto; min-width: 0; line-height: 1.3; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; white-space: normal; overflow-wrap: break-word; text-align: center; }
.wz .btn .kb { flex: none; font: 600 13px var(--font); opacity: .75; }
.wz .btn .kb:empty { display: none; }
/* a spot never moves, also while it is pressed (styles.css nudges .btn:active by 1px) */
.wz .btn:active, .wz .btn:active:not(:disabled):not([aria-disabled="true"]) { transform: none; }
.wz [data-spot="ans0"], .wz [data-spot="ans1"] { font-size: 16px; font-weight: 700; border: 2px solid var(--edge); }
.wz [data-spot="alt"], .wz [data-spot="main"] { font-size: 18px; font-weight: 700; }
.wz [data-spot="alt"] { border: 2px solid var(--edge); }
.wz .btn[data-spot="main"] { background: var(--lit); color: var(--lit-ink); border: 2px solid var(--lit); }
.wz .btn[data-spot="main"]:hover:not([aria-disabled="true"]) { background: var(--text); border-color: var(--text); }
.wz .btn[data-spot="stop"] { border: 2px solid var(--danger); }
.wz .btn.danger { color: var(--danger); }
.as-ic { flex: none; width: 12px; height: 12px; background: currentColor; }
.as-ic.none { display: none; }
.as-ic.down { clip-path: polygon(0 18%, 100% 18%, 50% 88%); }
.as-ic.up { clip-path: polygon(50% 12%, 100% 82%, 0 82%); }
.as-ic.play { clip-path: polygon(12% 0, 100% 50%, 12% 100%); }
.as-ic.stop { width: 11px; height: 11px; }
.as-ic.left { clip-path: polygon(100% 0, 100% 100%, 0 50%); }
.as-ic.right { clip-path: polygon(0 0, 100% 50%, 0 100%); }
.wz .as-input { width: 100%; height: 100%; min-width: 0; box-sizing: border-box; padding: 0 12px; border: 1px solid var(--edge); background: var(--bg-2); color: var(--text); font-size: 17px; user-select: text; }
/* F11 + K2: a confirm over this screen sits over the left column, its foot level with the frame's foot (the view
   sets --as-mx, --as-mw, --as-mb from the frame): its Yes and No are over the cover tiles, never over a spot's
   middle, and never under Main, Alt or an answer (the presses that open one). A longer text makes it grow
   upward; once it would pass the top of the window (8px), the text scrolls inside it. */
body:has(.as) .modal { position: absolute; left: var(--as-mx, 50%); width: var(--as-mw, 640px); bottom: var(--as-mb, 24px); max-height: calc(100vh - var(--as-mb, 24px) - 8px); box-sizing: border-box; display: flex; flex-direction: column; }
body:has(.as) .modal > h3, body:has(.as) .modal > .actions { flex: none; }
body:has(.as) .modal > p { flex: 0 1 auto; min-height: 0; overflow-y: auto; }
body:has(.as) .modal .actions { width: min(400px, 100%); margin: 0 auto; }
`;

/** A cover's letters (as the grid's): the first two of one word, else the first of words 1 and 2. */
const initials = name => {
  const w = String(name || '?').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase();
};
const NO_RECT = Object.freeze({ x: 0, y: 0, w: 0, h: 0 });
const WARN_TAG = new Set(['stopped', 'partial', 'failed', 'failedbass', 'notfound', 'removing', 'partlyremoved']);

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
/**
 * The way back a press loads: HEARD's "No. Put X back…" (addsound.heardNo) runs the way back that is on screen (the
 * engine's backWay: the stock sound, else Put back), so the view treats its load as that press's own. Any other press: itself.
 */
export const loadPressOf = (id, backWay = null) => (id === 'addsound.heardNo' ? (backWay === 'stock' ? 'addsound.stockNow' : 'addsound.putBack') : id);
const UNARMED = new Set(UNARMED_EXTRAS);
// The way back of a Bass, Lead or Chord load (Put back, the stock sound): words for every part.
const LIBRARY_BUSY = 'A sound is loading. Wait until it is done.';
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
// the 10 spot rectangles and their drift from frameLayout() of the frame's size, the where line, the focus and
// the layout audits; tools/check-spots.mjs compares the spot lines of every shot of one window size.
export const SHOT_RE = /(?:mysounds|addsound)-([a-z0-9]+(?:-[a-z0-9]+)*)\.png$/i;
const SIZE_SEGMENT = /^\d{3,4}(x\d{3,4})?$/;
/** The shot names from before the one-step screen -> the new ones. */
export const SHOT_ALIASES = Object.freeze({
  ready: 'send', confirm: 'send-confirm', progress: 'run-send', loaded: 'decide', keep: 'donekept',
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
 * must show]. Walks: 'gates' (--mock-gates: the checks before a send, ORBAWAIT), 'add'
 * (Pick, Send and use, Keep), 'files' (the file list's filters and rows on the simulated list), 'help' (Help on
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
  'orbawait-usb': ['gates', 'orbawait-usb'],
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
  // A load that did not work (--mock-fault=load-noanswer): Keep is hidden, and the line says why.
  'decide-failed': ['add', 'decide'],
  'help-space': ['help', 'help-space'], 'help-keys': ['help', 'help-keys'],
  files: ['add', 'files'], part: ['add', 'part'], send: ['add', 'send'], edit: ['add', 'edit'], 'send-confirm': ['add', 'send', true], 'run-send': ['add', 'run-send'],
  'run-stopping': ['add', 'run-stopping'],
  'run-load': ['add', 'run-load'],
  // K2: the load confirm of a sound made of 10 sound files (Deep sub E1: its extra line), and the longest
  // confirm this screen can open: the same one for the widest name the Orba takes (9 letters).
  'deep-confirm': ['add', 'send', true], 'longest-confirm': ['add', 'send', true],
  'decide-wait': ['add', 'decide-wait'], decide: ['add', 'decide'], donekept: ['add', 'donekept'], doneback: ['add', 'doneback'],
  sounds: ['add', 'sounds'], sound: ['add', 'sound'],
  // Help on SEND opens at "What sound to pick" (6.1), so its screen is help-pick.
  help: ['help', 'help-pick'], 'help-update': ['help', 'help-update'], 'help-send': ['add', 'help'],
  'stop-wait': ['stop', 'stop-wait'], 'stop-check': ['stop', 'stop-check'], finish: ['stop', 'finish'],
  // L1: Help over the longest STOP title ("Unplug the Orba, then plug it back in"): its one-line result fits.
  'help-stop-unplug': ['stop', 'help-stop'],
  // P5 (SPEC 6.7, 8.2): a remove on the simulated Orba (REMOVE_SHOTS, from MINE: a starter sound sent as a user
  // does, its screen in My sounds, Remove in ans0, then REMOVE's Main, which removes without asking again).
  // stop-remove needs --mock-fault=delete-noanswer.
  remove: ['mine', 'remove'], 'run-remove-check': ['mine', 'run-remove-check'],
  'run-remove': ['mine', 'run-remove'], removed: ['mine', 'removed'],
  'refused-bass': ['mine', 'refused'], 'refused-song': ['mine', 'refused'],
  'stop-remove': ['mine', 'stop-wait'],
  // SOUND of the Bass: Remove is hidden, and the result line says why (--mock-sounds=5).
  'sound-removehidden': ['mine', 'sound', false, null, 'bass'],
  // Lead and Chord (DESIGN L9): PART for a high note (a 440 Hz file dropped on FILES: only Lead and Chord fit), then the
  // first Lead sound from this app made from it: sent only, FIRST (its confirm left open), then HEARD.
  'part-high': ['add', 'part'], first: ['add', 'first'], 'first-confirm': ['add', 'first', true],
  'heard-wait': ['add', 'heard-wait'], heard: ['add', 'heard'],
  // My sounds with a Bass, a Lead and a Chord sound, each its part's sound now (--mock-sounds=3 --mock-sound-parts=bass,lead,chord).
  'sounds-parts': ['mine', 'sounds'],
});
/** The shots of the first Lead sound from this app (firstWalk). */
const FIRST_SHOTS = Object.freeze(new Set(['first', 'first-confirm', 'heard-wait', 'heard']));
// A WAV's first chunk going out: RxBulkTransfer (03 01 00 04) at buffer offset 0, type FILE_TRANSFER
// (00 0c), file offset 0, data starting with RIFF.
const isWavStart = p => p[0] === 0x03 && p[1] === 0x01 && p[2] === 0x00 && p[3] === 0x04 && p[4] === 0 && p[5] === 0 && p[6] === 0 && p[7] === 0x0c
  && p[12] === 0 && p[13] === 0 && p[14] === 0 && p[15] === 0 && p[16] === 0x52 && p[17] === 0x49 && p[18] === 0x46 && p[19] === 0x46;

/** P5: the shots of a remove (removeWalk); each starts on MINE. */
const REMOVE_SHOTS = Object.freeze(new Set(['remove', 'run-remove-check', 'run-remove', 'removed', 'refused-bass', 'refused-song', 'stop-remove']));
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
  // PART (step 2): the cell of a part, as a user presses it.
  const choosePart = async p => {
    if (!(await screenIs('part', 5000))) return false;
    await armed();
    const cells = view.screen()?.list?.cells || [];
    const i = cells.findIndex(c => c?.args?.part === p);
    const b = i >= 0 ? el.querySelector(`.wz [data-cell="${i}"]`) : null;
    if (!b) { log(`part ${p}: not on ${key()}`); return false; }
    log(`press part ${i} on ${key()}: ${cells[i].label}`);
    pointAt(b);
    b.click();
    return until(() => A().draft?.part === p, 3000);
  };
  // FILES: press the starter row (made in the app, nothing read from disk), then (part) its part on PART.
  // part null stays on PART.
  const useStarter = async (name = 'Saw bass A1', { part = 'bass' } = {}) => {
    await armed();
    const cells = view.screen()?.list?.cells || [];
    const i = cells.findIndex(c => c?.label === name);
    if (i < 0) { log(`row ${name}: not on ${key()}`); return false; }
    log(`press row ${i} on ${key()}: ${name}`);
    el.querySelector(`.wz [data-cell="${i}"]`)?.click();
    await until(() => ['ready', 'error'].includes(A().draft?.phase), 8000);
    log('draft:', A().draft?.phase, A().draft?.analysis?.noteName || '-', 'name', A().draft?.nameStem || '-', A().draft?.error || '');
    if (A().draft?.phase !== 'ready') return false;
    return part ? choosePart(part) : true;
  };
  // FILES: a file dropped on the screen, as a user drops one from a folder. The file is a stand-in made here (a
  // sawtooth of hz), so nothing is read from disk; the drop runs the view's own drop handler.
  const dropSaw = async (hz, name) => {
    if (!(await screenIs('files', 5000))) return false;
    await armed();
    const dt = new DataTransfer();
    dt.items.add(new File([sawWav(hz, 2)], name, { type: 'audio/wav' }));
    log(`drop ${name} (${hz} Hz) on ${key()}`);
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await until(() => A().draft?.source?.name === name && ['ready', 'error'].includes(A().draft?.phase), 8000);
    const d = A().draft || {};
    log('draft:', d.phase || '-', d.analysis?.noteName || '-', 'name', d.nameStem || '-', 'parts', (d.analysis?.parts || []).join(',') || '-', d.error || '');
    return d.phase === 'ready';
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
    if (!(await screenIs('send', 30000))) return;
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
    // PART (step 2): the starter's parts, before one is chosen.
    if (to === 'part') { if (await useStarter('Saw bass A1', { part: null })) await screenIs('part', 5000); return; }
    // PART for a high note (A4, 440 Hz): too high for Bass, so only Lead and Chord are shown.
    if (to === 'part-high') { if (await dropSaw(440, 'Lead A4.wav')) await screenIs('part', 5000); return; }
    if (FIRST_SHOTS.has(to)) return firstWalk(to);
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
    // One press puts it on and uses it: the send's confirm has the load's lines (the first-load line too).
    if (to === 'send-confirm' || tenFiles) { await leaveOpen('send'); return; }
    if (to === 'run-send' || to === 'run-stopping' || to === 'help-send') slow(4);
    await confirmYes('send');
    if (to === 'run-send') { await until(() => A().job?.phase === 'sending', 8000); return; }
    // J1: Help over a running send: Stop stays above the big button (without the Esc key: Esc only closes Help).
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
    // The send goes on to the load by itself (no second confirm).
    if (!(await until(() => A().job?.phase === 'loading' || A().job?.kind === 'load', 120000))) { log('send error:', jobErr()); return; }
    if (to === 'run-load') { slow(40); await until(() => A().job?.phase === 'loading', 8000); return; }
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
    if (!(await screenIs(back ? 'doneback' : 'donekept', 60000)) || to === 'donekept' || to === 'doneback') return;
    // My sounds (Back to my sounds), then the first row: the one sound's own screen.
    await pressSpot('main');
    if (!(await screenIs('sounds', 5000)) || to === 'sounds') return;
    if (await pressCell(0)) await screenIs('sound', 5000);
  }
  // DESIGN D2: the first Lead sound from this app, made from the high note (A4) as a user does: the send only sends,
  // FIRST loads it in its own step (its confirm), then HEARD asks if it plays. The simulated Orba only. From FILES (addWalk).
  async function firstWalk(to) {
    if (!(await dropSaw(440, 'Lead A4.wav')) || !(await choosePart('lead'))) return;
    if (!(await screenIs('send', 10000))) return;
    await pressSpot('main');
    await confirmYes('send');
    if (!(await screenIs('first', 120000))) { log('send error:', jobErr()); return; }
    if (to === 'first') return;
    await pressSpot('main');
    if (to === 'first-confirm') { await leaveOpen('the first load'); return; }
    await confirmYes('the first load');
    if (!(await screenIs(k => k === 'heard-wait' || k === 'heard', 120000))) { log('load error:', jobErr()); return; }
    log('Lead now:', store.get().device?.state?.leadName || '-');
    if (to === 'heard-wait') return;
    // Yes, I hear it shows KEEP_WAIT_MS after the load result.
    await screenIs('heard', KEEP_WAIT_MS + 2000);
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
    // A sound of each part, each on the Orba (its record in the simulated store, this run only) and its part's sound now
    // as the simulated Orba reports it (in this window only), so each row shows its own part's badge.
    if (to === 'sounds-parts') {
      const firstOf = p => (A().mySounds || []).find(r => r.source === 'app' && (r.part || 'bass') === p);
      if (!(await until(() => Object.keys(OWN_PARTS).every(firstOf), 8000))) { log('sounds-parts needs --mock-sounds=3 --mock-sound-parts=bass,lead,chord'); return; }
      const at = new Date().toISOString();
      for (const p of Object.keys(OWN_PARTS)) await ctx.host?.sounds?.update?.(firstOf(p).id, { installedAt: at, lastResult: 'on the Orba' });
      const names = Object.fromEntries(Object.keys(OWN_PARTS).map(p => [OWN_PARTS[p].nameKey, firstOf(p).title]));
      // The simulated Orba's own name registers and the device's copy, so a later state push keeps the names.
      await until(() => store.get().device?.status === 'ready', 5000);
      if (ctx.device?.t?.regs) Object.assign(ctx.device.t.regs, names);
      if (ctx.device?.state) Object.assign(ctx.device.state, names);
      const dev = store.get().device || {};
      store.set({ device: { ...dev, state: { ...(dev.state || {}), ...names } } });
      log('simulated: the Orba reports', JSON.stringify(names), '(in this window only)');
      await ctx.engines.addsound?.refreshList?.();
      await screenIs('sounds', 5000);
      return;
    }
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
    // Simple screens (2026-12-07): the send goes on to the load, and a Bass cannot be removed, so the old Bass is
    // put back first (as a user who did not like the new sound would), then the new sound is removed.
    if (!(await screenIs(k => k === 'decide-wait' || k === 'decide', 120000))) { log('send or load error:', jobErr()); return; }
    if (!(await screenIs('decide', KEEP_WAIT_MS + 2000))) return;
    await pressSpot('ans0'); await confirmYes('put back');
    if (!(await screenIs('doneback', 60000))) { log('put back error:', jobErr()); return; }
    await pressSpot('main');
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
    if (!(await screenIs(k => k === 'removed' || k === 'refused', 30000))) return;
    log('the remove:', A().lastRemove?.outcome || '-', `${A().lastRemove?.deleted ?? '-'} deleted`);
  }

  // ---- what the capture should show, and the layout audits ----
  const report = () => {
    const main = document.getElementById('main'), nav = document.getElementById('nav'), navList = nav?.querySelector('.nav-list');
    const shown = b => !!b.offsetParent && getComputedStyle(b).visibility !== 'hidden';
    // The ? beside the title (help.js) is 44px by design and has no name of its own: not one of the screen's buttons.
    const btns = [...el.querySelectorAll('button:not(.help-q)')].filter(shown);
    const nameOf = b => visibleName(b.querySelector('.lab')?.textContent ?? b.querySelector('b')?.textContent ?? b.textContent);
    const names = btns.map(nameOf);
    const sc = view.screen();
    const frame = el.querySelector('.wz');
    const fr = frame.getBoundingClientRect();
    // Under 1088 x 688 the window is below the target sizes: the small-button audit is skipped there.
    const below = innerWidth < 1088 || innerHeight < 688;
    const layNow = frameLayout(frame.clientWidth, frame.clientHeight, innerWidth, 0);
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
    // Each spot against its frameLayout() rectangle from the frame's origin (0.5 px either way is fine).
    const drift = SPOT_NAMES.map(n => {
      const r = rel(frame.querySelector(`[data-spot="${n}"]`)), s = layNow.spots[n];
      const d = [r.x - s.x, r.y - s.y, r.w - s.w, r.h - s.h].map(v => Math.round(v * 10) / 10);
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
      const a = layNow.spots.ans0, ax = a.x, ay = a.y, aw = a.w, ah = a.h;
      const panelEl = frame.querySelector('.as-panel'), pv = rel(panelEl);
      helpOverAns0 = btns.filter(b => b !== frame.querySelector('[data-spot="ans0"]') && frame.contains(b)).filter(b => {
        let r = rel(b);
        if (panelEl.contains(b)) {
          const y0 = Math.max(r.y, pv.y), y1 = Math.min(r.y + r.h, pv.y + pv.h);
          r = { ...r, y: y0, h: Math.max(0, y1 - y0) };
        }
        return Math.min(r.x + r.w, ax + aw) - Math.max(r.x, ax) > 0.5 && Math.min(r.y + r.h, ay + ah) - Math.max(r.y, ay) > 0.5;
      }).map(nameOf);
      log(`help: topic ${sc.help} | ${(sc.extras || []).map(x => `${vn(x.label)} at ${x.slot}`).join(', ')} | in the ans0 rectangle: ${helpOverAns0.length ? helpOverAns0.join(', ') : 'nothing'}`);
    }
    const vScroll = main.scrollHeight - main.clientHeight, hScroll = main.scrollWidth - main.clientWidth;
    log('#main scroll:', vScroll, '| horizontal:', hScroll, '| viewport', `${innerWidth}x${innerHeight}`, '| frame', `${layNow.W}x${layNow.H}`, `| tiles ${layNow.cols} x ${layNow.rows}`, '| frame at', `${Math.round(fr.left)},${Math.round(fr.top)}`);
    const navOver = nav ? nav.scrollHeight - nav.clientHeight : 0, listOver = navList ? navList.scrollHeight - navList.clientHeight : 0;
    log('nav overflow:', nav ? navOver : 'n/a', '| nav list overflow:', navList ? listOver : 'n/a');
    const small = below ? [] : btns.filter(b => b.offsetHeight < 64 || b.offsetWidth < 64);
    log('buttons under 64px:', below ? 'skipped (below target size)' : small.length, small.slice(0, 6).map(b => `${nameOf(b)} ${b.offsetWidth}x${b.offsetHeight}`).join(' | '));
    const dups = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
    log('duplicate button names:', dups.length, dups.join(' | '));
    const badAria = btns.filter(b => { const l = b.getAttribute('aria-label'); return l != null && !l.startsWith(nameOf(b)); });
    log('aria-labels not starting with the name:', badAria.length, badAria.slice(0, 4).map(b => `${nameOf(b)} / ${b.getAttribute('aria-label')}`).join(' | '));
    const vis = n => n.offsetParent && getComputedStyle(n).visibility !== 'hidden';
    const clamped = [...el.querySelectorAll('.as-title, .as-msg, .wz .btn .lab')]
      .filter(n => vis(n) && n.scrollHeight > n.clientHeight + 1).map(n => `${n.textContent.slice(0, 48)} (${n.scrollHeight}/${n.clientHeight})`);
    // The panel: its text scrolls in a window too small for it (the buttons stay at the foot); in a smaller one
    // the whole panel scrolls (nothing is cut off). Either is a fault only from 1300 x 800 (the app's own
    // window is 1360 x 860).
    const pnl = el.querySelector('.as-panel'), pb = el.querySelector('.as-pbody');
    const big = innerWidth >= 1300 && innerHeight >= 800;
    const pnlScroll = pnl && pnl.scrollHeight > pnl.clientHeight + 1 ? `${pnl.scrollHeight}/${pnl.clientHeight}` : null;
    if (pnlScroll && big) clamped.push(`the panel (${pnlScroll})`);
    const pScroll = pb && pb.scrollHeight > pb.clientHeight + 1 ? `${pb.scrollHeight}/${pb.clientHeight}` : null;
    if (pScroll && big) clamped.push(`the panel's text (${pScroll})`);
    // Help's text box scrolls on its own: at least 4 lines of it show at the target sizes, all of it from 1300 x 800.
    const hb = el.querySelector('.as-helpbox');
    const hbShown = hb && vis(hb) && !hb.classList.contains('as-gone');
    const hScrollTxt = hbShown && hb.scrollHeight > hb.clientHeight + 1 ? `${hb.scrollHeight}/${hb.clientHeight}` : null;
    if (hbShown && !below && hb.clientHeight < 4 * 22) clamped.push(`Help's text shows under 4 lines (${hb.clientHeight}px)`);
    if (hScrollTxt && big) clamped.push(`Help's text (${hScrollTxt})`);
    log(`panel text: ${pScroll ? `scrolls (${pScroll})` : 'fits'}${pnlScroll ? ` | the whole panel scrolls (${pnlScroll})` : ''}${hbShown ? ` | help text: ${hScrollTxt ? `scrolls (${hScrollTxt})` : 'fits'}` : ''}`);
    // A tile's name and line end in "…" as the grid's covers do (its aria-label and the panel say it in full).
    const cutLines = [...el.querySelectorAll('.as-kick .k, .as-barline, .as-info span')]
      .filter(n => vis(n) && n.scrollWidth > n.clientWidth + 1).map(n => `${n.textContent.slice(0, 48)} (${n.scrollWidth}/${n.clientWidth})`);
    log('cut text boxes:', clamped.length, clamped.join(' | '), '| cut lines:', cutLines.length, cutLines.join(' | '));
    // H1: each shown list row's text inside its border: the room above and below its lines (px; * the row
    // Main uses). A row whose text comes within 2 px of its border, or past it, fails the audit.
    const cellRoom = [...el.querySelectorAll('.wz .as-cell')].filter(n => vis(n) && !n.classList.contains('as-gone')).map(n => {
      const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
      // A tile: its cover starts at the border by design, so the room is the name's and the line's: above them
      // the cover's foot, below them the tile's border.
      const cover = n.querySelector('.as-cover'), txt = n.querySelector('.as-ctext');
      const top = cover && vis(cover) ? cover.getBoundingClientRect().bottom : r.top + parseFloat(cs.borderTopWidth), bottom = r.bottom - parseFloat(cs.borderBottomWidth);
      const kids = [...(txt || n).children].filter(k => vis(k) && k.getBoundingClientRect().height > 0).map(k => k.getBoundingClientRect());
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
/**
 * The Sounds screen's List what is on my Orba… (feedback 2026-12-08): My sounds on its sound list, where a listing
 * shows its steps, its result and any problem (and the setup it may need first), then the listing with its confirm.
 */
export function listFromSounds(ctx) {
  openNext = { place: 'sounds' };
  ctx.showSounds?.('mine');
  return ctx.actions.run('addsound.listOrba');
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
    // Every rectangle comes from frameLayout() (the frame's size, in px): placed by layout(), again on a resize.
    const place = (node, r) => {
      const st = node.style, x = `${r.x}px`, y = `${r.y}px`, w = `${r.w}px`, hh = `${r.h}px`;
      if (st.left !== x) st.left = x;
      if (st.top !== y) st.top = y;
      if (st.width !== w) st.width = w;
      if (st.height !== hh) st.height = hh;
      return node;
    };

    // ---- the frame: one box; its spots and areas are placed by layout(), the panel's text flows inside it ----
    const root = h('div', { class: 'as' });
    const frame = h('div', { class: 'wz', tabindex: '-1', role: 'group', 'aria-labelledby': 'as-title', 'aria-describedby': 'as-text' });
    root.append(frame);
    el.append(root);
    const area = (name, tag, attrs = {}, ...kids) => {
      const n = h(tag, { 'data-area': name, ...attrs }, ...kids);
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

    // The header: My sounds (as the grid's Sounds), then where you are, the step boxes, "Simulated Orba".
    const kickText = h('span', { class: 'k' }, '');
    const kickSr = h('span', { class: 'sr-only' }, '');
    const boxes = Array.from({ length: 5 }, () => h('i'));
    const steps = h('span', { class: 'steps', 'aria-hidden': 'true' }, ...boxes);
    const mockTag = h('span', { class: 'mock' }, '');
    const headEl = area('head', 'div', { class: 'as-head' }, h('div', { class: 'h1' }, h('span', { class: 'as-hw' }, 'My sounds'), ui.help('mysounds.screen')), h('div', { class: 'as-kick' }, kickText, kickSr, steps, mockTag));
    // The pager row: Previous page, the page line, Next page (Back is the spot at the row's right end).
    const pager = {};
    for (const n of ['prev', 'next']) { const b = mkBtn('as-x'); b.dataset.area = n; frame.append(b); pager[n] = b; }
    const info1 = h('span', { class: 'l1' }, ''), info2 = h('span', { class: 'l2' }, '');
    const infoEl = area('info', 'div', { class: 'as-info', 'aria-hidden': 'true' }, info1, info2);
    // FILES: the six places (a radio group "Look in"), over the tiles.
    const filtersEl = area('filters', 'div', { role: 'radiogroup', 'aria-label': 'Look in' });
    const filterBtns = [0, 1, 2, 3, 4, 5].map(() => {
      const b = mkBtn('as-filter', { role: 'radio', 'aria-checked': 'false', tabindex: '-1' });
      filtersEl.append(b);
      return b;
    });
    // The list's message: over the tiles while looking; beside the first tile ("Open the Sounds to add folder") when empty.
    const listMsg = area('listMsg', 'p', { class: 'as-msg' });
    const emptyMsg = area('emptyMsg', 'p', { class: 'as-msg' });
    const msgEls = { listMsg, emptyMsg };
    // The cover tiles (your sounds, or the files to choose from): up to PAGE_MAX, made once.
    const cells = Array.from({ length: PAGE_MAX }, (_, i) => {
      const art = h('span', { class: 'as-art' }, ''), badge = h('span', { class: 'as-badge' }, '');
      const t = h('b', {}, ''), sm = h('small', {}, '');
      const b = h('button', { class: 'btn as-cell', type: 'button', 'data-area': `cell${i}`, 'data-cell': String(i), tabindex: '-1' },
        h('span', { class: 'as-cover', 'aria-hidden': 'true' }, art, badge), h('span', { class: 'as-ctext' }, t, sm));
      b._b = t; b._s = sm; b._art = art; b._badge = badge; b._cover = art.parentNode;
      frame.append(b);
      b.addEventListener('focus', () => onCellFocus(i));
      return b;
    });
    const hintEl = area('hint', 'p', { class: 'as-hint' });
    const ruleEl = area('rule', 'div', { class: 'as-rule', 'aria-hidden': 'true' });
    // The details panel: the card's title and state, its text, and its own buttons at its foot.
    const panel = area('panel', 'div', { class: 'as-panel' });
    const pbody = h('div', { class: 'as-pbody', role: 'region', 'aria-label': 'Details' });
    panel.append(pbody);
    const part = (name, tag, attrs = {}, ...kids) => { const n = h(tag, { 'data-area': name, ...attrs }, ...kids); pbody.append(n); return n; };
    const pcoverArt = h('span', { class: 'as-art' }, '');
    const pcover = h('div', { class: 'as-pcover', 'aria-hidden': 'true' }, pcoverArt);
    const titleEl = h('h1', { class: 'as-title', id: 'as-title' });
    const tagEl = h('span', { class: 'as-tag' }, '');
    part('ptop', 'div', { class: 'as-ptop' }, pcover, h('div', { class: 'as-ptitles' }, titleEl, tagEl));
    const textEl = part('text', 'p', { class: 'as-text', id: 'as-text' });
    const resultEl = part('result', 'p', { class: 'as-result' });
    const blockEl = part('block', 'p', { class: 'as-block' });
    const helpBox = part('helpBox', 'div', { class: 'as-helpbox', tabindex: '0', role: 'region', 'aria-label': 'Help text' });
    const countEl = part('count', 'p', { class: 'as-count' });
    // RUN: the progress bar and the line under it.
    const barFill = h('i');
    const barEl = part('bar', 'div', { class: 'as-bar', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, barFill);
    const barLine = part('barLine', 'p', { class: 'as-barline' });
    const factsEl = part('facts', 'p', { class: 'as-facts' });
    // The panel's own buttons, at its foot: Open the folder (My sounds), the screens' extras, one element per slot,
    // made once (EDIT's name box is the one input).
    const tools = h('div', { 'data-area': 'tools', class: 'as-tools' });
    panel.append(tools);
    const folderBtn = mkBtn('as-x');
    folderBtn.dataset.area = 'folder'; tools.append(folderBtn);
    const input = h('input', { class: 'as-input', type: 'text', maxlength: '40', 'aria-label': 'Name for the new sound', spellcheck: 'false', autocomplete: 'off' });
    const edInput = h('div', { 'data-area': 'edInput' }, input);
    tools.append(edInput);
    const EXTRA_SLOTS = ['edLower', 'edHigher', 'edDetected', 'sendEdit', 'helpPrev', 'helpNext'];
    const extra = {};
    // Help's Previous topic and Next topic page its topics as the grid's pager pages sounds: they are the pager
    // row's Previous and Next (the tiles beside Help never page), so Help's text gets the panel's whole height.
    const IN_PAGER = { helpPrev: 'prev', helpNext: 'next' };
    let pagerEnd = pager.next;
    for (const n of EXTRA_SLOTS) {
      const b = mkBtn('as-x'); b.dataset.area = n; extra[n] = b;
      if (IN_PAGER[n]) { pagerEnd.after(b); pagerEnd = b; } else tools.append(b);
    }
    // The 10 spots, each in its one rectangle: Stop, the answers, Alt and Main under the panel; Back at the
    // pager row's end; My sounds, the report, Help and Where am I? at the header's right.
    const spot = {};
    const mkSpot = n => { const b = mkBtn(`as-spot as-${n}`, { 'data-spot': n }); frame.append(b); spot[n] = b; return b; };
    for (const n of SPOT_NAMES) mkSpot(n);

    // ---- the layout: frameLayout() of the frame's size (the tiles lower on FILES, under its places) ----
    let lay = null, layFiles = null, layKey = '', chipRows = 1, onFiles = false;
    const sizeLayout = () => {
      const W = frame.clientWidth, H = frame.clientHeight, key = `${W}x${H}x${innerWidth}`;
      if (key === layKey && lay) return;
      layKey = key;
      lay = frameLayout(W, H, innerWidth, 0);
      chipRows = lay.left >= 6 * 104 + 5 * 8 ? 1 : 2;
      layFiles = frameLayout(W, H, innerWidth, chipRows);
      // The tiles that fit are a page: My sounds' (the engine pages it) and the file list's (V.pageSize).
      V.pageSize = layFiles.pageSize;
      if (started && eng.pageSize?.() !== lay.pageSize) eng.setPageSize?.(lay.pageSize);
      // A confirm sits over the left column, its foot at the frame's foot (the CSS's --as-* above).
      const fr = frame.getBoundingClientRect();
      const bs = document.body.style;
      bs.setProperty('--as-mx', `${Math.round(fr.left)}px`);
      bs.setProperty('--as-mw', `${Math.min(lay.left, 760)}px`);   // the tile column only: never over the panel's spots
      bs.setProperty('--as-mb', `${Math.max(8, Math.round(innerHeight - fr.bottom))}px`);
    };
    offs.push(() => { for (const k of ['--as-mx', '--as-mw', '--as-mb']) document.body.style.removeProperty(k); });
    const layout = (files, sc) => {
      const L = files ? layFiles : lay;
      if (!L) return;
      onFiles = files;
      for (const n of SPOT_NAMES) place(spot[n], L.spots[n]);
      for (const [n, node] of [['head', headEl], ['prev', pager.prev], ['next', pager.next], ['info', infoEl], ['filters', filtersEl], ['listMsg', listMsg], ['emptyMsg', emptyMsg], ['hint', hintEl]]) place(node, L.areas[n]);
      for (const [n, at] of Object.entries(IN_PAGER)) place(extra[n], L.areas[at]);
      const pr = panelFor(L, sc);
      place(panel, pr);
      place(ruleEl, { x: L.W - L.P - Math.round(LAYOUT.colGap / 2) - 1, y: L.top, w: 1, h: Math.max(0, L.H - L.top) });
      filtersEl.style.setProperty('--fc', chipRows === 1 ? '6' : '3');
      cells.forEach((b, i) => place(b, L.cells[i] || NO_RECT));
      // A short panel (a small window) has no room for the sound's cover: its title starts at the top (fitCover
      // also drops it on a screen whose text would not fit beside it).
      panel.classList.toggle('nocover', pr.h < 200);
      infoEl.classList.toggle('foot', !L.wide);
    };
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (alive) paint(); }) : null;
    ro?.observe(frame);
    offs.push(() => ro?.disconnect());

    // ---- view state (spec §3.1): module-level, so a remount keeps the place; this mount's own parts start over ----
    V ||= { place: 'sounds', skipFinish: null, filter: lastFilter, page: 0, focusIdx: 0, tried: lastTried, soundFocus: null, helpTopic: null, helpFrom: 'sounds', mineMainSeen: false };
    Object.assign(V, { filter: lastFilter, tried: lastTried, listing: {}, reading: null, decoding: null, fromList: false, libLoad: null, libError: null });
    if (openNext) { Object.assign(V, openNext); openNext = null; }
    let cur = null, curKey = null, armedAt = mountedAt, lastFocusSeq = A().focusSeq || 0;
    // The tiles beside the card now (tilesFor): their presses are pressOf's, as the screen's own are.
    let tiles = null;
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
      // A name is taken within a part (PART, EDIT: the new sound's part).
      takenBy: (n, p) => eng.takenBy?.(n, p) || null,
      rangeText: () => (typeof eng.rangeText === 'function' ? eng.rangeText() : eng.rangeText),
      rangeHz: () => (typeof eng.rangeHz === 'function' ? eng.rangeHz() : ''),
      // PART: the focus starts on the Sounds screen's tab part when the note fits it.
      tabPart: () => { try { return eng.tabPart?.() ?? null; } catch { return null; } },
      // The first-time checks of a part (later): only when the engine has them.
      ...(typeof eng.firstFor === 'function' ? { firstFor: p => { try { return !!eng.firstFor(p); } catch { return true; } } } : {}),
      ...(typeof eng.firstFailed === 'function' ? { firstFailed: p => { try { return !!eng.firstFailed(p); } catch { return false; } } } : {}),
      // FIRST's result line: the last first load of the part that did not work ({ title, why }), or null.
      ...(typeof eng.firstFailure === 'function' ? { firstFailure: p => { try { return eng.firstFailure(p) || null; } catch { return null; } } } : {}),
      // FIRST's result line: the way back a load of the part has now ('mine', 'library', 'stock' or null).
      ...(typeof eng.firstBackKind === 'function' ? { firstBackKind: p => { try { return eng.firstBackKind(p) || null; } catch { return null; } } } : {}),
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
      const cellAt = ae?.dataset?.cell == null ? null : tiles?.cells?.[Number(ae.dataset.cell)] || null;
      // MINE (SPEC 4.1): the marked cell is the focused one, and Enter presses it: it is named too.
      const other = !!ae && ae !== spot.main && ae !== spot.where && (ae.dataset?.cell == null || (!!cellAt && (!cellAt.current || cur?.id !== 'files'))) && frame.contains(ae) && ae.tagName === 'BUTTON' && !isGone(ae);
      // The ? beside the title (help.js) has no words of its own: say what it is.
      const qName = ae?.classList?.contains('help-q') ? 'the ? button that explains My sounds' : null;
      return other ? whereForFocus(line, vn(qName ?? ae._lab?.textContent ?? ae._b?.textContent ?? ae.textContent), enterSentence(sc), '', mainSentence(sc)) : line;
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

    // The tiles beside a card: FILES' files, My sounds' own list, else your sounds (mineList) to open one from
    // here. While a job, a stop or a question holds My sounds (soundsWhy), none is shown: the message says why.
    function tilesFor(sc) {
      if (!sc || sc.id === 'nostart') return null;
      if (sc.list) return sc.list;
      if (sc.soundsWhy) return { cells: [], msg: sent(sc.soundsWhy), msgSlot: 'listMsg', page: 0, pages: 1, focusIdx: 0, held: true };
      const l = mineList(store.get(), V, env());
      // The open sound (one sound's screen, its remove) is the marked tile; beside any other card none is marked
      // (the keyboard's tile on My sounds' own list means nothing to the card).
      const open = V.place === 'sound' || V.place === 'remove' ? A().selected ?? null : null;
      const cellsNow = (l.cells || []).map(c => (c ? { ...c, current: !!open && c.args?.id === open, focused: (!!open && c.args?.id === open) || c.focused } : c));
      return { ...l, cells: cellsNow, prev: null, next: null, folder: null, held: false };
    }
    // The kicker as shown (its first letter in capitals): without "My sounds" (the header says it), the page and FILES' place (the page line and the chips say them);
    // its title and the where line keep the whole kicker.
    const kickShown = k => {
      const x = String(k || '').replace(/^My sounds(?: · |$)/, '').replace(/^page \d+ of \d+(?: · |$)/, '').replace(/, page \d+ of \d+/, '')
        .replace(/^(New sound 1 of \d) · [^·]+?(?= · |$)/, '$1');
      return x ? x[0].toUpperCase() + x.slice(1) : '';
    };
    // The sound a card is about (its cover and state in the panel): the open sound, else the new sound's name.
    const FLOW_IDS = new Set(['send', 'part', 'edit', 'run', 'heard', 'decide', 'donekept', 'doneback', 'soundfailed', 'use', 'finish', 'orbawait']);
    function subjectOf(sc) {
      if (!sc || sc.id === 'help' || sc.id === 'nostart') return null;
      if (V.place === 'sound' || V.place === 'remove') {
        const row = (A().mySounds || []).find(r => r.id === A().selected);
        if (row) return { title: row.title, row };
      }
      if (!FLOW_IDS.has(sc.id)) return null;
      const d = A().draft || {}, t = d.nameStem || A().lastLoad?.title || '';
      // The cover's colour: the new sound's part (PART: the part the focus is on; none chosen yet: no part colour), else
      // the load's.
      const focusPart = sc.id === 'part' ? (sc.list?.cells || []).find(c => c?.current)?.part || null : null;
      return t ? { title: t, row: null, part: d.nameStem ? focusPart || d.part || null : A().lastLoad?.part || 'bass' } : null;
    }

    function paintScreen(sc) {
      const isFiles = sc.id === 'files' && !!sc.list;
      layout(isFiles, sc);
      // Kicker (the header), title (the panel).
      put(kickText, kickShown(sc.kicker));
      attr(kickText, 'title', sc.kicker || null);
      const st = sc.steps || [];
      boxes.forEach((x, i) => { const b = st[i]; x.style.display = b ? '' : 'none'; klass(x, b?.cls || ''); });
      put(kickSr, st.length ? ` (${st.map((x, i) => (String(x.sr).includes(':') ? x.sr : `${i + 1}: ${x.sr}`)).join(', ')})` : '');
      put(mockTag, sc.mock ? 'Simulated Orba' : '');
      put(titleEl, sc.title);
      attr(titleEl, 'title', sc.title || null);
      // The panel's top: the sound's cover and its state, when the card is about one sound.
      const subj = subjectOf(sc), row = subj?.row || null;
      put(pcoverArt, subj ? initials(subj.title) : '');
      pcover.classList.toggle('none', !subj);
      const coverPart = row ? row.part || 'bass' : subj?.part || null;
      pcover.style.background = coverPart ? artColor(coverPart) : '';
      put(tagEl, row?.state || '');
      klass(tagEl, `as-tag${row?.stateKey === 'bass' ? ' lit' : row && WARN_TAG.has(row.stateKey) ? ' warn' : ''}`);
      // The panel's text: the card's text and result (Help: its text box; My sounds: the part line; FILES: the
      // file Main uses, in full, since its tile shows only the start of it).
      const list = sc.list, isHelp = sc.helpText != null, isSounds = sc.id === 'sounds' && !!list;
      const useCell = isFiles ? (list.cells || []).find(c => c?.current) || null : null;
      const text = isFiles ? (useCell ? `${useCell.label}\n${useCell.sub || ''}`.trim() : '') : isHelp || sc.block ? '' : sc.text;
      put(textEl, text);
      show(textEl, !!text);
      const res = isHelp || sc.block ? '' : sc.result;
      put(resultEl, res);
      klass(resultEl, `as-result${res && sc.resultCls ? ` ${sc.resultCls}` : ''}`);
      show(resultEl, !!res);
      put(blockEl, sc.block ? sc.text : '');
      show(blockEl, !!sc.block);
      if (isHelp) {
        if (helpBox.dataset.topic !== sc.key) { helpBox.dataset.topic = sc.key; helpBox.scrollTop = 0; }
        put(helpBox, sc.helpText);
      }
      show(helpBox, isHelp);
      put(countEl, isSounds ? list.count : '');
      show(countEl, isSounds && !!list.count);
      if (isSounds && list.folder) paintPress(folderBtn, list.folder);
      show(folderBtn, isSounds && live(list.folder, folderBtn));
      // FILES: the six places ("Look in"), one of them chosen.
      show(filtersEl, isFiles);
      filterBtns.forEach((b, i) => {
        const f = isFiles ? list.filters?.[i] : null;
        if (f) { paintPress(b, f); attr(b, 'aria-checked', !!f.checked); b.tabIndex = f.checked ? 0 : -1; }
        show(b, live(f, b));
      });
      // The tiles, their message and the page line.
      const tl = tiles;
      for (const [n, m] of Object.entries(msgEls)) {
        const on = !!tl?.msg && (tl.msgSlot || 'listMsg') === n;
        put(m, on ? tl.msg : '');
        show(m, on);
      }
      cells.forEach((b, i) => {
        const c = tl?.cells?.[i] || null;
        if (c) {
          put(b._b, c.label);
          put(b._s, c.line ?? c.sub ?? '');
          put(b._art, c.wz === 'openToAdd' ? '+' : initials(c.label));
          put(b._badge, c.badge || '');
          // The light is the row's state (its part's sound now: "Bass now", "Lead now"), never the badge's words.
          klass(b._badge, `as-badge${c.lit ? ' lit' : c.cls === 'warn' ? ' warn' : ''}`);
          // A sound's and a part's cover take the part's colour; a file's keeps the default.
          b._cover.style.background = c.part ? artColor(c.part) : '';
          klass(b, `btn as-cell${c.cls ? ` ${c.cls}` : ''}`);
          attr(b, 'aria-label', c.aria || null);
          // The tile Main uses (FILES "Use X"), the open sound, or the one the keyboard is on (My sounds): one mark.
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
      const pages = tl?.pages || 1, pg = (tl?.page | 0) + 1;
      const shownTiles = (tl?.cells || []).filter(Boolean).length;
      // PART: its cells are the parts (no page and no sounds to count).
      const isPart = sc.id === 'part';
      const n1 = !tl || tl.held || isPart ? '' : isFiles ? FILTERS.find(f => f.key === list.filter)?.label || '' : isSounds ? `Page ${pg} of ${pages}` : 'Your sounds';
      const n2 = !tl || tl.held || isPart ? '' : isFiles ? `Page ${pg} of ${pages}` : isSounds ? `${(A().mySounds || []).length === 1 ? '1 sound' : `${(A().mySounds || []).length} sounds`}` : pages > 1 ? `Page ${pg} of ${pages}` : '';
      const atFoot = !(isFiles ? layFiles : lay)?.wide;
      put(info1, atFoot ? [n1, n2].filter(Boolean).join(' · ') : n1);
      put(info2, atFoot ? '' : n2);
      put(hintEl, !shownTiles || atFoot ? '' : isFiles ? 'Arrow keys move between files. Enter on a file uses it.' : isPart ? 'Arrow keys move between the parts. Enter on one chooses it.'
        : 'Arrow keys move between your sounds. Enter on one opens it.');
      // The screen's own extras, each in its own slot.
      const ex = Object.fromEntries((sc.extras || []).filter(x => x?.slot).map(x => [x.slot, x]));
      const inp = ex.edInput;
      if (inp && document.activeElement !== input && input.value !== (inp.value ?? '')) input.value = inp.value ?? '';
      if (inp) attr(input, 'aria-label', inp.aria || 'Name for the new sound');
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
      klass(factsEl, `as-facts${(isHelp ? sc.result && sc.resultCls : sc.factsCls) ? ` ${isHelp ? sc.resultCls : sc.factsCls}` : ''}`);
      show(factsEl, !!facts);
      // The 10 spots.
      for (const n of SPOT_NAMES) {
        const p = sc.spots?.[n] || null;
        if (p) paintPress(spot[n], p, keyOf(n, p, sc));
        show(spot[n], live(p, spot[n]));
      }
      flushHide();
      fitCover();
    }
    // The sound's cover (as the Sounds page's detail panel has it) when the panel's text fits with it; else the
    // title starts at the top, so the text never scrolls for the cover's sake.
    function fitCover() {
      panel.classList.remove('fitnocover');
      if (pcover.classList.contains('none') || panel.classList.contains('nocover')) return;
      if (pbody.scrollHeight > pbody.clientHeight + 1) panel.classList.add('fitnocover');
    }

    // ---- presses ----
    // A spot whose meaning changes with the screen (Main, Alt, the answers, extras, list cells): the arm
    // guard covers it, and it waits while the stock Bass loads.
    // Open the folder is one: it shows on My sounds only, where a tile sat a moment before.
    const armedNode = b => !!b && (ARMED.has(b.dataset.spot) || b.classList.contains('as-cell') || (EXTRA_SLOTS.includes(b.dataset.area) && !UNARMED.has(b.dataset.area)) || b === input || b === folderBtn);
    // The armed buttons whose pressability G2 follows (Help's paging is not one: it is never dropped).
    const ARMED_NODES = [...ARMED_SPOTS.map(n => spot[n]), ...cells, ...EXTRA_SLOTS.filter(n => !UNARMED.has(n)).map(n => extra[n]), folderBtn];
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
      if (b.dataset.cell) return tiles?.cells?.[Number(b.dataset.cell)] || null;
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
      await runPress(p);
    }
    async function runPress(p) {
      if (!p?.id) return;
      if (p.id === 'addsound.say') { sayWhere(); return; }
      const trashed = p.id === 'addsound.trash' ? A().selected ?? null : null;
      // HEARD's No runs the way back on screen: its load is held and shown as that press's (loadPressOf).
      const lp = loadPressOf(p.id, A().backWay);
      const lib = libraryLoad(lp, A().lastLoad);
      // G5: a way back through the library that fails leaves only a status line: kept for DECIDE's result.
      const backLl = lp === 'addsound.putBack' || lp === 'addsound.stockNow' ? A().lastLoad : null;
      const st0 = store.get().status;
      if (backLl) V.libError = null;
      if (lib) {
        libraryBusy = true; V.libLoad = lp;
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
        // Simple screens: Remove {old} from my Orba… after a swap opens the old sound's REMOVE screen (its row chosen first).
        case 'removeOld':
          await clearDraft(); V.soundFocus = a.id || null; await run('addsound.select', { id: a.id });
          if (A().selected === a.id) { V.place = 'remove'; V.removeAfter = Date.now(); }
          break;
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
          // From the page shown (V.page can be past the last page after the list got shorter).
          V.page = Math.max(0, ((cur?.id === 'files' ? cur.list?.page : V.page) | 0) + (a.dir | 0)); V.focusIdx = 0;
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
        // PART: a part cell or Main ("Make it a Lead sound"): the engine sets the draft's part, then the flow goes on.
        case 'partPick': {
          if (!a.part) return;
          V.partFocus = a.part;
          await run('addsound.partPick', { part: a.part });
          if (A().draft?.part === a.part) V.place = 'flow';
          break;
        }
        // One sound opens only when the engine chose that row (a row gone from the list opens nothing).
        case 'openSound':
          // A tile beside the file list opens a sound: the file read ends as on any other way off the list.
          endReadFor('sound');
          V.soundFocus = a.id || null; await run('addsound.select', { id: a.id }); if (A().selected === a.id) V.place = 'sound'; break;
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
      // A new file asks its part again: PART's focus starts over.
      if (d.phase === 'ready') V.partFocus = null;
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

    // ---- the tiles (FILES, My sounds): arrow keys; never PageUp, PageDown, Home, End or Space ----
    // On My sounds' own list the mark follows the keyboard; beside another card it stays on the open sound.
    function onCellFocus(i) {
      const c = tiles?.cells?.[i];
      if (!c) return;
      if (cur?.id === 'files') { if (V.focusIdx !== i) { V.focusIdx = i; paint(); } }
      // PART: Main names the part the keyboard (or the pointer) is on. The user's own move is no change of the screen
      // for the arm guard (curKey first): the click that put the focus on a cell still presses it.
      else if (cur?.id === 'part' && c.args?.part && V.partFocus !== c.args.part) { V.partFocus = c.args.part; curKey = partArmKey(c.args.part); paint(); }
      else if (cur?.id === 'sounds' && c.args?.id && V.soundFocus !== c.args.id) { V.soundFocus = c.args.id; paint(); }
    }
    frame.addEventListener('keydown', e => {
      const b = e.target?.closest?.('[data-cell]');
      if (!b || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !tiles) return;
      const l = tiles, idx = Number(b.dataset.cell), L = onFiles ? layFiles : lay;
      const count = (l.cells || []).filter(Boolean).length;
      const own = cur?.id === 'files' || cur?.id === 'sounds';
      const mv = gridMove(idx, e.key, { count, page: l.page | 0, pages: own ? l.pages || 1 : 1, cols: L?.cols || 2, size: l.cells?.length || count });
      // The tiles beside a card (SOUND, REMOVE, Help, the add flow) never turn My sounds' page: that would
      // change the chosen sound under the card.
      if (!mv || (!own && mv.page !== (l.page | 0))) return;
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
      if (e.key !== 'Enter' || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.target !== frame && e.target !== helpBox && e.target !== pbody && e.target !== panel)) return;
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
      if (A().draft?.phase === 'ready' && A().draft !== draftAtPress) V.partFocus = null;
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
      // The tiles that fit set the page sizes, so the size comes first.
      sizeLayout();
      // A question the engine opened My sounds for (onShowPutBack): it covers every place, so nothing else moves.
      const sc = screenNow();
      // PART: its first focus (the Sounds tab's part, ADDENDUM 4) is kept for this sound, so a change of the Orba's
      // part while PART is open never moves Main to another part under the user.
      const pinned = partFocusOf(sc);
      if (pinned && V.partFocus !== pinned) V.partFocus = pinned;
      // armKey: the key, or (SOUND) the key with its row, so another row under one sound's screen re-arms too; (PART)
      // the key with Main's part, so Main that changed its part by itself re-arms.
      const ak = sc.armKey || sc.key;
      const changed = ak !== curKey;
      const prev = cur;
      cur = sc;
      tiles = tilesFor(sc);
      if (changed) {
        curKey = ak;
        armedAt = performance.now();
        // A new screen's text starts at its top.
        pbody.scrollTop = 0; panel.scrollTop = 0;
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
        const n = [cells[pendingCell], cells[tiles?.focusIdx | 0], ...[...cells].reverse()].find(x => x && !isGone(x));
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
