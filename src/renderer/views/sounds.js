// Sounds screen: a paged cover-art browser for the factory library, merged with the stock
// Orba 2 preset list. Everything here runs through actions defined by the library engine,
// so keys, the Looper Remote, the pipe and the CLI can do the same things as a click.
// Layout is fixed: at the default window size the whole page of 12 covers, the pager and the
// Load button are visible without scrolling; only the detail panel's lower part may scroll.
// The Sounds page has two modes (SPEC 3.1, E4): 'all' is this grid, 'mine' is My sounds, the one-step frame of
// views/mysounds.js. Exactly one of them is mounted at a time, as a direct child of the view's element.
import { PART_NAMES } from '../../core/registers.js';
import { soundsModeOf, soundsSwitch } from '../soundsmode.js';
import { mountMySounds, unmountMySounds, openInMySounds } from './mysounds.js';
import {
  FRAME_ORIGIN, gridUnit, loadVsSpots, artColor, badgeFor, mineRowFor, loadSpotFor, loadReason, previewReason, hiddenControls,
  bassNowLine, metaLine, pageLine, pageWhy, pageWhyFull, pageTexts, LOADWHY_LINES, focusAfterHide, gridWhere, GESTURE_WORDS, LIBRARY_READING, NO_LIBRARY,
} from '../soundsgrid.js';

/**
 * P3 check A: after a repaint of the grid, the focus is never left where the next Enter would do what the user
 * did not see coming. Before the repaint the caller notes `before` (the focused element, when it was inside the
 * grid) and `fileBefore` (the sound of its card, when it was a cover or a star). The focus moves, and the element
 * is returned, when:
 *  - the press under it went hidden (C1: the last page's Next, the first page's Previous, Clear, Load, Preview):
 *    Clear hands it to the search box, any other to the grid itself (focusAfterHide);
 *  - it is on a card whose sound changed under it (a page turn, a rescan, a filter, the Orba's list): the grid;
 *  - the repaint took it out of the grid (an emptied card is inert, a tag chip was rebuilt): the grid.
 * The grid itself (.snd, tabindex -1) is where Enter and Space do nothing. Never a cover: Enter on a cover loads
 * its sound with no confirm. -> the element given the focus, or null when it stays.
 */
export function gridRefocus({ root, search = null, slots = [], before = null, fileBefore = null, doc = globalThis.document }) {
  if (!root || !doc) return null;
  const active = doc.activeElement;
  let to = null;
  if (active && active !== root && root.contains(active)) {
    const hid = active.closest?.('.snd-gone');
    if (hid) to = focusAfterHide(hid.dataset?.g) === 'search' && search ? search : root;
    else {
      const card = slots.find(s => s.main === active || s.star === active);
      if (card && card.file !== fileBefore) to = root;
    }
  } else if ((!active || active === doc.body) && before && before !== root) to = root;
  if (!to) return null;
  try { to.focus({ preventScroll: true }); } catch { /* gone */ }
  return to;
}

const STYLE_ID = 'snd-style';
const CSS = `
.snd [hidden] { display: none !important; }
/* P3 check A: the grid itself takes the focus when the press under it hides; Enter and Space do nothing there. */
.snd:focus { outline: none; }
/* Q4 (SPEC 3.4): flat and square on this page; Lead is a neutral grey here (the global --lead is lavender). */
.snd { --radius-sm: 0; --lead-flat: #8f949b; }
.snd .part-lead { --part: var(--lead-flat); }
/* C1: a press that cannot run is hidden in its place (the space kept) and the line beside it says why. */
.snd .snd-gone { visibility: hidden !important; }
.snd .chip { min-height: 64px; padding: 0 18px; font-size: 16px; flex: none; }
.snd-head { display: flex; align-items: baseline; gap: 16px; margin: 0 0 10px; min-width: 0; }
.snd-head .h1 { margin: 0; flex: none; }
.snd-libline { margin: 0; color: var(--text-2); min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* Rows 1 and 2 never wrap (Load's place then depends on the window size only); the search box shrinks to 160 px. */
.snd-bar { display: flex; flex-wrap: nowrap; gap: 12px; align-items: center; margin: 0 0 12px; min-width: 0; }
.snd-tabs { flex: none; flex-wrap: nowrap; }
.snd-tabs .chip { min-width: 100px; border-color: color-mix(in srgb, var(--part) 70%, var(--line)); }
.snd-tabs .chip[aria-checked="true"] { background: var(--part); border-color: var(--part); color: #17131f; }
.snd-search { display: flex; gap: 8px; flex: 1 1 240px; min-width: 160px; }
.snd-search input { flex: 1; min-width: 0; height: 64px; padding: 0 16px; border-radius: var(--radius-sm); border: 2px solid var(--line); background: var(--panel); font-size: 18px; user-select: text; }
.snd-search input::placeholder { color: var(--text-3); }
.snd-search input:focus { border-color: var(--focus); outline: none; }
.snd-filters { display: flex; gap: 8px; flex: none; }
.snd-tags { display: flex; gap: 8px; flex: 1 1 0; min-width: 0; overflow: hidden; padding-left: 12px; border-left: 2px solid var(--line); }
.snd-tags .snd-more { border-style: dashed; }
/* Row 2 gives Load its 200 px: the tag chips are a little narrower, and a tag that alone does not fit ends in "…". */
.snd-tags .chip { padding: 0 12px; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* Q4: Load at the right end of row 2, 200 x 64, clear of every frame spot (SPEC 3.4). */
.snd .snd-load { flex: none; width: 200px; min-width: 0; height: 64px; min-height: 64px; padding: 0 12px; white-space: nowrap; }
.snd-body { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 18px; align-items: start; }
@media (max-width: 1280px) { .snd-body { grid-template-columns: minmax(0, 1fr); } }
/* C2 (SPEC 3.4): [Previous] [page info] [Next] [My sounds]; the row is pinned at 64 px, whatever the text. */
.snd-pager { display: grid; grid-template-columns: auto minmax(0, 1fr) auto 176px; gap: 12px; align-items: start; height: 64px; margin: 0 0 12px; }
.snd-pageinfo { height: 64px; min-width: 0; overflow: hidden; display: flex; flex-direction: column; justify-content: center; gap: 2px; text-align: center; color: var(--text-2); font-weight: 600; }
/* P3 fix W: line 1 (the page) on one line; line 2 (why Load is hidden, or the last load) on at most two lines of 14 px,
   so each is read in full at every target size; 22 + 2 + 2 x 18 = 60 px, the row stays 64 (line 1 is 22 px: the font needs 21,
   so 20 would cut it by a pixel). The texts are short enough
   (soundsgrid.js pageWhy; the hook's "pageinfo fit" measures them); "…" would only show for a sound name too long. */
.snd-pi { min-width: 0; overflow: hidden; }
.snd-pageline { line-height: 22px; white-space: nowrap; text-overflow: ellipsis; }
#main .snd-loadwhy { font-weight: 400; font-size: 14px; line-height: 18px; color: var(--text-3); white-space: normal; overflow-wrap: break-word;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
#main .snd-loadwhy.warn { color: var(--warn); }
.snd-mine { width: 176px; min-width: 0; padding: 0 12px; }
.snd-gridwrap { position: relative; }
.snd-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 1000px) { .snd-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.snd-card { position: relative; min-width: 0; border-radius: var(--radius-sm); background: var(--panel); border: 2px solid var(--line); }
#main .snd-card.sel { border: 4px solid var(--lit); box-shadow: none; }
.snd-card.empty-slot { visibility: hidden; }
.snd-main { display: block; width: 100%; padding: 0; border: 0; background: none; color: inherit; text-align: left; cursor: pointer; border-radius: 0; font: inherit; }
.snd-cover { position: relative; aspect-ratio: 1 / 1; overflow: hidden; background: var(--panel-2); border-radius: 0; }
.snd-art { position: absolute; inset: 0; display: grid; place-items: center; font: 700 34px var(--font-display); color: #151618; letter-spacing: 1px; }
.snd-cover img, .snd-dcover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.snd-badge { position: absolute; left: 6px; bottom: 6px; max-width: calc(100% - 12px); padding: 2px 8px; border-radius: 0; font-size: 11.5px; font-weight: 700; background: rgba(12, 10, 16, .85); color: var(--text-2); border: 1px solid var(--line); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.snd-badge.loaded, .snd-dbadge.loaded { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.snd-badge.onorba, .snd-dbadge.onorba { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 55%, transparent); }
.snd-badge.libonly, .snd-dbadge.libonly { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 55%, transparent); }
#main .snd-badge.mine, #main .snd-dbadge.mine { color: var(--text); }
.snd-text { padding: 6px 8px 8px; }
.snd-name { font-size: 14px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.snd-tagline { min-height: 17px; font-size: 12px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.snd-star { position: absolute; right: 0; top: 0; width: 64px; height: 64px; padding: 6px; border: 0; background: none; cursor: pointer; display: flex; align-items: flex-start; justify-content: flex-end; border-radius: 0; }
.snd-star span { width: 36px; height: 36px; border-radius: 0; display: grid; place-items: center; background: rgba(12, 10, 16, .75); font-size: 19px; color: var(--text-2); }
.snd-star[aria-pressed="true"] span { color: var(--accent); }
.snd-star:hover span { background: rgba(12, 10, 16, .95); }
.snd-gridmsg { position: absolute; left: 0; right: 0; top: 40px; margin: 0 auto; max-width: 520px; }
.snd-hint { margin: 12px 0 0; color: var(--text-3); font-size: 14px; }
.snd-detail { display: flex; flex-direction: column; gap: 10px; }
.snd-dtop { display: grid; grid-template-columns: 132px minmax(0, 1fr); gap: 12px; align-items: start; }
.snd-dcover { position: relative; width: 132px; aspect-ratio: 1 / 1; border-radius: var(--radius-sm); overflow: hidden; background: var(--panel-2); }
.snd-dcover .snd-art { font-size: 44px; }
.snd-dname { margin: 0 0 4px; font: 600 21px var(--font-display); overflow-wrap: anywhere; }
.snd-dmeta { margin: 0 0 8px; color: var(--text-2); font-size: 14px; }
.snd-dbadge { display: inline-block; padding: 3px 10px; border-radius: 0; font-size: 13px; font-weight: 700; border: 1px solid var(--line); color: var(--text-2); }
.snd-why { margin: 0; font-size: 14px; color: var(--text-2); }
.snd-why.warn { color: var(--warn); }
.snd-drow { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.snd-desc { margin: 0; color: var(--text-2); }
.snd-detail h3 { margin: 6px 0 0; font: 600 13px var(--font); color: var(--text-3); text-transform: uppercase; letter-spacing: .8px; }
.snd-gest { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; font-size: 14px; }
.snd-gest dt { font-weight: 700; color: var(--text); }
.snd-gest dd { margin: 0; color: var(--text-2); }
.snd-small { margin: 0; font-size: 13px; color: var(--text-3); }
`;

const coverUrl = cover => 'orbalib://img/' + encodeURIComponent(cover);
const initials = name => {
  const w = String(name || '?').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase();
};
/** Generated cover (Q4): one flat part colour (Lead's neutral grey on this page) with the initials in dark text. */
function paintArt(artEl, e) {
  artEl.style.background = artColor(e.part);
  artEl.style.filter = '';
  artEl.textContent = initials(e.name);
}
/** Show a cover image over the generated art; a missing or broken image leaves the art. */
function setCover(img, holder, cover) {
  const src = cover ? coverUrl(cover) : '';
  if (src === holder.src) return;
  holder.src = src;
  img.dataset.src = src;
  img.style.visibility = 'hidden';
  if (src) img.src = src; else img.removeAttribute('src');
}
function watchCover(img, holder) {
  img.addEventListener('error', () => { if (img.dataset.src === holder.src) img.style.visibility = 'hidden'; });
  img.addEventListener('load', () => { if (img.dataset.src === holder.src) img.style.visibility = ''; });
}

let offs = [];
// ---- the grid hook (--view=sounds --screenshot=<dir>/grid-<shot>[-WxH].png, simulated Orba only) ------------
// P2 starts it with the mount line (SPEC 8.3 item 8): which child is mounted, and #main's padding (22px 26px
// with the grid, the page's own padding). P3 (SPEC 8.4) adds a recipe per shot (GRID_SHOTS: the tab, a search,
// a page, a filter, a sound chosen, a Bass the simulated Orba reports, in this window only) and the audits:
// the named rectangles (tools/check-grid.mjs compares them), Load against the frame's ten spots, greyed
// buttons, cut labels and the pager's height and lines.
export const GRID_SHOT_RE = /grid-([a-z0-9]+(?:-[a-z0-9]+)*)\.png$/i;
const GRID_SIZE_SEGMENT = /^\d{3,4}(x\d{3,4})?$/;
/** A --screenshot path -> { name } (size segments dropped: grid-bass-1088x688.png is "bass"), or null. */
export const parseGridShot = file => {
  const m = GRID_SHOT_RE.exec(String(file ?? ''));
  if (!m) return null;
  const segs = m[1].toLowerCase().split('-').filter(x => !GRID_SIZE_SEGMENT.test(x));
  return segs.length ? { name: segs.join('-') } : null;
};
/**
 * shot -> its recipe: part (the tab), query (a search), page (0-based), connect (--mock-connect=pc: the "On my
 * Orba" filter off and MockConn1 chosen), mineBass (--mock-sounds=1: the simulated Orba reports My sounds' first
 * sound as its Bass, in this window only). bass-nocontrol needs --mock-readonly.
 */
export const GRID_SHOTS = Object.freeze({
  e4: {}, bass: { part: 'bass' }, 'bass-nocontrol': { part: 'bass', say: true }, lead: { part: 'lead' },
  search: { part: 'lead', query: 'acoustic' }, page2: { part: 'lead', page: 1 },
  connect: { part: 'bass', connect: true }, 'mine-bass': { part: 'bass', mineBass: true },
  // Not in the compared set: Open in My sounds pressed (the frame opens on MockConn1's own screen).
  'connect-open': { part: 'bass', connect: true, press: true },
});
/** The rectangles the hook logs, by name (data-g on the grid's own elements; nav = the nav's Stop all sound). */
export const GRID_RECT_NAMES = Object.freeze(['head', 'row1', 'row2', 'tabs', 'search', 'clear', 'filters', 'tags', 'load', 'pager', 'prev',
  'pageinfo', 'next', 'mysounds', 'cover0', 'detail', 'nav']);
/** The labels that must fit their box (SPEC 8.4 cut); the header, page info, cover names and tag lines end in "…" by design. */
const CUT_NAMES = ['load', 'mysounds', 'prev', 'next', 'clear'];
async function runGridHook(el, ctx, want) {
  const { store } = ctx;
  const lib = ctx.engines?.library;
  const recipe = GRID_SHOTS[want.name] || {};
  const log = (...a) => console.log('[grid-hook]', ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms) => { const t0 = performance.now(); while (!fn() && performance.now() - t0 < ms) await wait(50); return !!fn(); };
  const reportAt = Math.max(0, (Number(ctx.flags?.wait) || 2500) - 300);
  const A = () => store.get().addSound || {};
  log(`shot ${want.name}${GRID_SHOTS[want.name] ? '' : ' (no recipe)'}`);
  if (lib && (await until(() => lib.libraryLoaded(), Math.max(500, reportAt - performance.now() - 600)))) {
    try {
      if (recipe.part) lib.showPart(recipe.part);
      if (recipe.query) lib.setQuery(recipe.query);
      for (let i = 0; recipe.page != null && lib.browse().page !== recipe.page && i < 40; i++) lib.turnPage(+1);
      if (recipe.connect) {
        const file = ctx.mockConnectSound?.presetName || '';
        await ctx.actions.run('sounds.onlyOnOrba.off', {}, { source: 'click' });
        if (!file || !lib.select(file)) log('connect: no MockConn1 in the library (--mock-connect=pc)');
        await until(() => (A().mySounds || []).some(r => r.source === 'connect' && r.fileName === file), 3000);
        log('connect: My sounds lists it', (A().mySounds || []).some(r => r.source === 'connect' && r.fileName === file) ? 'yes' : 'no');
      }
      if (recipe.mineBass) {
        await until(() => (A().mySounds || []).some(r => r.source !== 'connect'), 3000);
        const row = (A().mySounds || []).find(r => r.source !== 'connect');
        if (!row) log('mine-bass: no sound of this app in My sounds (--mock-sounds=1)');
        else {
          const dev = store.get().device || {};
          store.set({ device: { ...dev, state: { ...(dev.state || {}), bassName: row.title } } });
          log(`simulated: the Orba reports ${row.title} as its Bass (in this window only)`);
        }
      }
      if (recipe.press) {
        await wait(400);
        const b = el.querySelector('[data-g="load"]');
        log(`press: ${b?.textContent?.trim() || 'no Load'}`);
        b?.click();
        await until(() => !!el.querySelector('.wz .as-title')?.textContent, 3000);
        await wait(300);
        log(`open: mode=${store.get().ui?.soundsMode} title="${el.querySelector('.wz .as-title')?.textContent || '-'}" chosen=${A().selected || '-'}`);
      }
    } catch (e) { log('recipe failed:', e?.message || e); }
  } else log('the sound library was not read in time');
  await wait(Math.max(0, reportAt - performance.now() - (recipe.say ? 600 : 0)));
  if (recipe.say) {
    await ctx.actions.run('addsound.say', {}, { source: 'key' });
    log(`I says: ${document.getElementById('statusLine')?.textContent || '-'}`);
    await wait(Math.max(0, reportAt - performance.now()));
  }
  const main = document.getElementById('main');
  const as = [...el.children].filter(n => n.classList?.contains('as')).length;
  const snd = [...el.children].filter(n => n.classList?.contains('snd')).length;
  log(`mount: as=${as} snd=${snd} padding=${main ? getComputedStyle(main).padding : '-'}`);
  const box = n => { const r = n?.getBoundingClientRect?.(); return r && (r.width || r.height) ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };
  const fmt = r => (r ? [r.x, r.y, r.w, r.h].map(Math.round).join(',') : '-');
  const nodeOf = n => (n === 'nav' ? document.querySelector('#nav #dockExtra .btn') : el.querySelector(`[data-g="${n}"]`));
  const stop = nodeOf('nav');
  log(`nav stop: ${fmt(box(stop))}`);
  log('rects', GRID_RECT_NAMES.map(n => `${n}=${fmt(box(nodeOf(n)))}`).join(' '));
  const hidden = n => !n || !n.isConnected || !n.getClientRects().length || getComputedStyle(n).visibility === 'hidden';
  // Load against the frame's spots: --u by the window size, the origin as the frame's (#main + 16, + 12).
  const mr = main?.getBoundingClientRect();
  const origin = mr ? { x: Math.round(mr.left) + 16, y: Math.round(mr.top) + 12 } : FRAME_ORIGIN;
  const u = gridUnit(innerWidth, innerHeight);
  const loadEl = nodeOf('load');
  const hits = loadVsSpots(box(loadEl), u, origin);
  log(`load-vs-spots: ${hits.length ? hits.join(', ') : 'none'} | --u ${u}px | origin ${origin.x},${origin.y} | load ${hidden(loadEl) ? 'hidden' : 'shown'}: ${loadEl?.textContent?.trim() || '-'}`);
  const root = el.querySelector('.snd');
  const nameOf = b => (b.getAttribute('aria-label') || b.textContent || b.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  const greyed = root ? [...root.querySelectorAll('[aria-disabled="true"]')].map(nameOf) : [];
  log(`greyed: ${greyed.length ? greyed.join(' | ') : 'none'}`);
  const cutList = [...CUT_NAMES.map(nodeOf), ...(root ? root.querySelectorAll('.snd-tabs .chip, .snd-filters .chip, [data-g="preview"], .snd-card:not(.empty-slot) .snd-badge, .snd-dbadge') : [])]
    .filter(n => n && !hidden(n));
  const cut = cutList.filter(n => n.scrollWidth > n.clientWidth + 0.5).map(n => `${nameOf(n)} ${n.scrollWidth}>${n.clientWidth}`);
  log(`cut: ${cut.length ? cut.join(' | ') : 'none'}`);
  const linesOf = n => {
    if (!n || hidden(n) || !n.textContent.trim()) return n && !hidden(n) ? 0 : '-';
    const r = document.createRange();
    r.selectNodeContents(n);
    return new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top))).size;
  };
  const pager = nodeOf('pager');
  log(`pager: h=${pager ? Math.round(pager.getBoundingClientRect().height) : '-'}, lines=${linesOf(el.querySelector('[data-g="pageline"]'))},${linesOf(el.querySelector('[data-g="loadwhy"]'))}`);
  // P3 fix W: every text the page info can show, measured in the cell itself at this size: line 1 on one line, line 2
  // on at most LOADWHY_LINES, nothing cut and nothing over the cell. The cell's own words are put back at once (no
  // paint in between, so the shot shows them). The last-load lines use the three longest names of sounds on the Orba.
  const pl = el.querySelector('[data-g="pageline"]'), lw = el.querySelector('[data-g="loadwhy"]'), pi = nodeOf('pageinfo');
  if (pl && lw && pi && !hidden(pi)) {
    const keep = [pl.textContent, lw.textContent];
    const names = [...new Set((lib?.list?.({ onlyOnOrba: true }) || []).map(e => e.name))].sort((a, b) => b.length - a.length).slice(0, 3);
    const { line1, line2 } = pageTexts({ names });
    const over = n => n.scrollWidth > n.clientWidth + 0.5 || n.scrollHeight > n.clientHeight + 0.5;
    const cellOver = () => pi.scrollHeight > pi.clientHeight + 0.5;
    const bad = [];
    const why = (n, x) => `${n} lines, ${x.scrollWidth}x${x.scrollHeight} in ${x.clientWidth}x${x.clientHeight}, cell ${pi.scrollHeight} in ${pi.clientHeight}`;
    for (const t of line1) { pl.textContent = t; const n = linesOf(pl); if (n !== 1 || over(pl) || cellOver()) bad.push(`line 1 "${t}" (${why(n, pl)})`); }
    pl.textContent = keep[0];
    for (const t of line2) { lw.textContent = t; const n = linesOf(lw); if (n > LOADWHY_LINES || over(lw) || cellOver()) bad.push(`line 2 "${t}" (${why(n, lw)})`); }
    lw.textContent = keep[1];
    log(`pageinfo fit: ${bad.length ? bad.join(' | ') : 'none'} | ${line1.length + line2.length} texts | cell ${fmt(box(pi))} | longest names: ${names.join(', ') || '-'}`);
  } else log('pageinfo fit: no page info');
  const b = lib?.browse?.();
  const sel = b?.selected ? lib.get(b.selected) : null;
  log(`grid: part=${b?.part || '-'} page ${(b?.page ?? 0) + 1} of ${b?.pages ?? '-'} | chosen ${sel ? sel.name : '-'} | query ${b?.query || '-'} | on my Orba only ${b?.onlyOnOrba ? 'yes' : 'no'}`);
  log(`texts: head="${el.querySelector('.snd-libline')?.textContent || ''}" | pageinfo="${el.querySelector('[data-g="pageinfo"]')?.textContent || ''}" | why="${el.querySelector('.snd-why')?.textContent || ''}"`);
  log(`badges: ${root ? [...root.querySelectorAll('.snd-card:not(.empty-slot) .snd-badge')].map(n => n.textContent).join(', ') : '-'} | detail badge ${el.querySelector('.snd-dbadge')?.textContent || '-'}`);
  log(`#main scroll: ${main ? main.scrollHeight - main.clientHeight : '-'} | horizontal: ${main ? main.scrollWidth - main.clientWidth : '-'}`);
  log(`viewport ${innerWidth}x${innerHeight}`);
}

/** The grid (mode 'all'). */
function mountGrid(el, ctx) {
    const { ui, store, actions } = ctx;
    const { h, clear } = ui;
    const lib = ctx.engines.library;
    if (!lib?.browse) { el.append(h('h1', { class: 'h1' }, 'Sounds'), h('div', { class: 'empty' }, 'The sound library did not start. See Diagnostics.')); return; }
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
    const A = () => store.get().addSound || {};
    const mineRows = () => A().mySounds || [];
    const jobBusy = () => { const p = A().job?.phase; return !!p && p !== 'idle'; };
    // C1 (SPEC 3.3, 3.4): a press that cannot run is hidden in its place (visibility: hidden, the space kept); the
    // line beside it says why. Nothing on the grid is ever greyed (aria-disabled), and app.js's syncs skip .snd.
    const gone = (b, on) => b.classList.toggle('snd-gone', !!on);
    const off = b => b.classList.contains('snd-gone');
    const button = (id, o) => ui.actionButton(id, { ...o, aria: false });

    // tabindex -1: the grid itself can hold the focus (P3 check A); it has no key handler, so Enter and Space do nothing there.
    const root = h('div', { class: 'snd', tabindex: '-1', role: 'group', 'aria-label': 'All sounds' });
    el.append(root);

    // ---- header ----
    const libLine = h('p', { class: 'snd-libline' }, '');
    root.append(h('div', { class: 'snd-head', 'data-g': 'head' }, h('h1', { class: 'h1' }, 'Sounds'), libLine));

    // ---- row 1: part tabs + search ----
    const tabs = ui.chips({ label: 'Part', value: lib.browse().part, options: lib.TAB_PARTS.map(p => ({ label: PART_NAMES[p], value: p })),
      onChange: p => run(`sounds.show.${p}`) });
    tabs.el.classList.add('snd-tabs');
    tabs.el.dataset.g = 'tabs';
    [...tabs.el.children].forEach((b, i) => b.classList.add(`part-${lib.TAB_PARTS[i]}`));
    const search = h('input', { 'data-g': 'search', type: 'search', placeholder: 'Search name, tag, description, artist', 'aria-label': 'Search sounds', spellcheck: 'false', autocomplete: 'off' });
    const clearBtn = button('sounds.clearSearch', { label: 'Clear', showKey: false, title: 'Clear the search' });
    clearBtn.dataset.g = 'clear';
    let typeTimer = null;
    // Clear is hidden while the box is empty, also between a key and the search it starts.
    const syncClear = () => gone(clearBtn, hiddenControls({ query: search.value || lib.browse().query }).clear);
    search.addEventListener('input', () => { syncClear(); clearTimeout(typeTimer); typeTimer = setTimeout(() => lib.setQuery(search.value), 140); });
    search.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(typeTimer); lib.setQuery(search.value); } });
    // Esc clears the search, but only while the box has focus and text: the handler is on the
    // Esc stack just for that time, so Esc elsewhere (a take, a replay, a dialog) is not taken.
    let escOff = null;
    const syncEscape = () => {
      const want = document.activeElement === search && !!search.value;
      if (want && !escOff) {
        escOff = ui.pushEscape(() => { search.value = ''; clearTimeout(typeTimer); run('sounds.clearSearch'); syncEscape(); });
      } else if (!want && escOff) { const off = escOff; escOff = null; off(); }
    };
    for (const ev of ['focus', 'blur', 'input']) search.addEventListener(ev, syncEscape);
    offs.push(() => { if (escOff) { const off = escOff; escOff = null; off(); } });
    offs.push(() => clearTimeout(typeTimer));
    // Rows 1 and 2 never wrap (SPEC 3.4): Load's place depends only on the window size.
    root.append(h('div', { class: 'snd-bar', 'data-g': 'row1' }, tabs.el, h('div', { class: 'snd-search', role: 'search' }, search, clearBtn)));

    // ---- row 2: filters + a one-row tag strip ("More tags" pages through the rest) + Load ----
    const mkToggle = (label, onId, offId, isOn) => {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false' }, label);
      b.addEventListener('click', () => run(isOn() ? offId : onId));
      return b;
    };
    const fOrba = mkToggle('On my Orba', 'sounds.onlyOnOrba.on', 'sounds.onlyOnOrba.off', () => lib.browse().onlyOnOrba);
    const fFav = mkToggle('★ Favorites', 'sounds.onlyFavorites.on', 'sounds.onlyFavorites.off', () => lib.browse().onlyFavorites);
    const allChip = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false' }, 'All tags');
    allChip.addEventListener('click', () => run('sounds.tag', { tag: null }));
    const moreChip = h('button', { class: 'chip snd-more', type: 'button', hidden: true }, 'More ▸');
    moreChip.addEventListener('click', () => run('sounds.moreTags'));
    const tagStrip = h('div', { class: 'snd-tags', 'data-g': 'tags', role: 'group', 'aria-label': 'Filter by tag' }, allChip, moreChip);
    let tagKey = null;
    let tagBtns = [];
    const buildTags = (key, tags) => {
      tagKey = key;
      for (const [, b] of tagBtns) b.remove();
      tagBtns = tags.map(t => {
        const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false' }, `#${t}`);
        b.addEventListener('click', () => run('sounds.tag', { tag: t }));
        moreChip.before(b);
        return [t, b];
      });
    };
    // Fit as many tags as the row holds, starting at the engine's tagStart (the chosen tag is
    // always shown). Tells the engine where "More tags" should continue.
    const layoutTags = () => {
      const b = lib.browse();
      const n = tagBtns.length;
      moreChip.hidden = true;
      for (const [, btn] of tagBtns) { btn.hidden = false; btn.style.maxWidth = ''; }
      const W = tagStrip.clientWidth - 12;   // minus padding-left
      if (!n || W <= 0) { lib.setTagWindow({ next: null }); return; }
      const gap = 8;
      const ws = tagBtns.map(([, btn]) => btn.offsetWidth);
      const allW = allChip.offsetWidth;
      if (ws.reduce((a, w) => a + gap + w, allW) <= W) { lib.setTagWindow({ start: 0, next: null }); return; }
      moreChip.hidden = false;
      moreChip.textContent = 'More ▸';
      const room = W - allW - gap - moreChip.offsetWidth - gap;
      const fitFrom = s => { let used = 0, e = s; while (e < n && used + ws[e] + (e > s ? gap : 0) <= room) { used += ws[e] + (e > s ? gap : 0); e++; } return Math.max(e, s + 1); };
      let start = Math.min(Math.max(0, b.tagStart || 0), n - 1);
      let end = fitFrom(start);
      const selIdx = b.tag ? tagBtns.findIndex(([t]) => t === b.tag) : -1;
      if (selIdx >= 0 && (selIdx < start || selIdx >= end)) { start = selIdx; end = fitFrom(start); }
      tagBtns.forEach(([, btn], i) => { btn.hidden = i < start || i >= end; });
      // One tag is shown at least; when even it does not fit, it takes the room there is and ends in "…". A row
      // with no room for a tag at all (a window under the target sizes) shows All tags only; the search still finds tags.
      if (end === start + 1 && ws[start] > room) {
        if (room < 56) { for (const [, btn] of tagBtns) btn.hidden = true; moreChip.hidden = true; lib.setTagWindow({ start: 0, next: null }); return; }
        tagBtns[start][1].style.maxWidth = `${room}px`;
      }
      const next = end >= n ? 0 : end;
      moreChip.textContent = next ? 'More ▸' : '◂ First';
      moreChip.setAttribute('aria-label', `${next ? 'Show more tags' : 'Back to the first tags'}. Showing tags ${start + 1} to ${end} of ${n}.`);
      lib.setTagWindow({ start, next });
    };
    const ro = new ResizeObserver(() => layoutTags());
    ro.observe(tagStrip);
    offs.push(() => ro.disconnect());
    // Q4: Load in a fixed spot, the right end of row 2 (200 x 64), the same on every tab. For a sound My sounds lists
    // as a Connect sound it is Open in My sounds (Q3).
    const loadLabel = h('span', {}, 'Load');
    const loadBtn = h('button', { class: 'btn primary snd-load', 'data-g': 'load', type: 'button' }, loadLabel);
    root.append(h('div', { class: 'snd-bar', 'data-g': 'row2' }, h('div', { class: 'snd-filters', 'data-g': 'filters', role: 'group', 'aria-label': 'Filters' }, fOrba, fFav), tagStrip, loadBtn));

    // ---- pager + grid ----
    // The page info: line 1 the page, line 2 why Load is hidden or the last load (P3 fix W: in words that fit the
    // cell, line 2 on up to two lines; the full text is the cell's title, I says it, and a refused Load, Enter, , or .
    // puts it on the status line).
    const pageLineEl = h('div', { class: 'snd-pi snd-pageline', 'data-g': 'pageline' }, '');
    const loadWhyEl = h('div', { class: 'snd-pi snd-loadwhy', 'data-g': 'loadwhy' }, '');
    const pageInfo = h('div', { class: 'snd-pageinfo', 'data-g': 'pageinfo', 'aria-live': 'off' }, pageLineEl, loadWhyEl);
    const prevBtn = button('sounds.pagePrev', { label: '◀ Previous page' });
    const nextBtn = button('sounds.pageNext', { label: 'Next page ▶' });
    prevBtn.dataset.g = 'prev';
    nextBtn.dataset.g = 'next';
    // C2: My sounds (key A), the same on every tab: the Sounds page in mode 'mine' (app.js sounds.mine).
    const mineBtn = button('sounds.mine', { label: 'My sounds', cls: 'snd-mine' });
    mineBtn.dataset.g = 'mysounds';
    const pager = h('div', { class: 'snd-pager', 'data-g': 'pager' }, prevBtn, pageInfo, nextBtn, mineBtn);
    const grid = h('div', { class: 'snd-grid', role: 'list', 'aria-label': 'Sounds' });
    const gridMsg = h('div', { class: 'empty snd-gridmsg', hidden: true }, '');
    const slots = [];
    for (let i = 0; i < lib.PAGE_SIZE; i++) {
      const img = h('img', { alt: '', 'aria-hidden': 'true', draggable: 'false' });
      const art = h('div', { class: 'snd-art', 'aria-hidden': 'true' });
      const badge = h('span', { class: 'snd-badge', 'aria-hidden': 'true' });
      const name = h('div', { class: 'snd-name' });
      const tagLine = h('div', { class: 'snd-tagline', 'aria-hidden': 'true' });
      const main = h('button', { class: 'snd-main', type: 'button', tabindex: '-1' },
        h('div', { class: 'snd-cover', ...(i === 0 ? { 'data-g': 'cover0' } : {}) }, art, img, badge), h('div', { class: 'snd-text' }, name, tagLine));
      const star = h('button', { class: 'snd-star', type: 'button', tabindex: '-1', 'aria-pressed': 'false' }, h('span', { 'aria-hidden': 'true' }, '☆'));
      const card = h('div', { class: 'snd-card empty-slot', role: 'listitem' }, main, star);
      const slot = { i, card, main, star, img, art, badge, name, tagLine, file: null, src: '' };
      watchCover(img, slot);
      main.addEventListener('click', () => { if (slot.file) run('sounds.select', { fileName: slot.file }); });
      main.addEventListener('focus', () => { if (slot.file) setRoving(slot.i); });
      star.addEventListener('click', () => { if (slot.file) run('sound.favorite', { fileName: slot.file }); });
      slots.push(slot);
      grid.append(card);
    }
    const left = h('div', {}, pager, h('div', { class: 'snd-gridwrap' }, grid, gridMsg),
      h('p', { class: 'snd-hint' }, 'Arrow keys move between covers. Enter loads. , and . change sounds from any screen.'));

    // ---- detail panel ----
    const dImg = h('img', { alt: '', 'aria-hidden': 'true', draggable: 'false' });
    const dArt = h('div', { class: 'snd-art', 'aria-hidden': 'true' });
    const dHolder = { src: '' };
    watchCover(dImg, dHolder);
    const dName = h('h2', { class: 'snd-dname' }, '');
    const dMeta = h('p', { class: 'snd-dmeta' }, '');
    const dBadge = h('span', { class: 'snd-dbadge' }, '');
    const dAka = h('p', { class: 'snd-small', hidden: true, style: { marginTop: '6px' } }, '');
    const why = h('p', { class: 'snd-why' }, '');
    const favBtn = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false' }, h('span', {}, '☆ Favorite'));
    const previewBtn = h('button', { class: 'btn', 'data-g': 'preview', type: 'button', 'data-action': 'sound.audition' }, h('span', {}, '▶ Preview'));
    const auditionChips = ui.chips({ label: 'Preview after loading', value: !!ctx.settings.get().audition,
      options: [{ label: 'Off', value: false }, { label: 'On', value: true }], onChange: v => run(v ? 'sound.auditionOn' : 'sound.auditionOff') });
    const dDesc = h('p', { class: 'snd-desc' }, '');
    const gList = h('dl', { class: 'snd-gest', 'aria-label': 'Gestures' });
    const gNote = h('p', { class: 'snd-small' }, '');
    // Preview stays in its row and is hidden when it cannot run; .snd-why under the row says why (C1).
    const detail = h('aside', { class: 'card snd-detail', 'data-g': 'detail', 'aria-label': 'Chosen sound' },
      h('div', { class: 'snd-dtop' }, h('div', { class: 'snd-dcover' }, dArt, dImg), h('div', {}, dName, dMeta, dBadge, dAka)),
      h('div', { class: 'snd-drow' }, favBtn, previewBtn), why,
      dDesc,
      h('h3', {}, 'How to play it'), gList, gNote,
      h('h3', {}, 'Preview after loading'),
      auditionChips.el,
      h('p', { class: 'snd-small' }, 'When on, the Orba plays a short 2-second phrase after you load a sound, and ▶ Preview plays it again. It stops as soon as you play the Orba. Not tested on a real Orba yet.'));
    const detailEmpty = h('div', { class: 'empty', hidden: true }, 'No sound chosen.');
    root.append(h('div', { class: 'snd-body' }, left, h('div', {}, detail, detailEmpty)));

    // ---- what Load's spot does for an entry (the chosen one, or the cover Enter was pressed on) ----
    const reasonFor = e => loadReason({ entry: e, dev: store.get().device || {}, held: ctx.device?.held || null, busy: jobBusy() });
    const spotFor = e => loadSpotFor(e, mineRows(), lib.browse().part);
    /** Load, Open in My sounds, or the reason on the status line; source 'click' or 'key' (Enter on a cover). */
    const pressLoad = (e, source) => {
      const spot = spotFor(e);
      if (spot.kind === 'open') { openInMySounds(ctx, spot.id); return; }
      const r = reasonFor(e);
      if (r) { ui.status(r, 'warn'); return; }
      actions.run('sound.load', { part: e.part, fileName: e.fileName }, { source });
    };
    let cur = null;   // decorated entry shown in the detail panel
    loadBtn.addEventListener('click', () => { if (!off(loadBtn)) pressLoad(cur, 'click'); });
    favBtn.addEventListener('click', () => { if (cur) run(cur.favorite ? 'sound.favoriteOff' : 'sound.favoriteOn', { fileName: cur.fileName }); });
    previewBtn.addEventListener('click', () => { if (!off(previewBtn)) run('sound.audition', { part: cur?.part || lib.browse().part }); });

    // ---- roving focus in the grid ----
    function setRoving(i) {
      for (const s of slots) s.main.tabIndex = s.i === i && s.file ? 0 : -1;
    }
    const columns = () => {
      const t = getComputedStyle(grid).gridTemplateColumns;
      return Math.max(1, t && t !== 'none' ? t.split(' ').filter(Boolean).length : 6);
    };
    grid.addEventListener('keydown', e => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const slot = slots.find(s => s.main === e.target);
      if (!slot || !slot.file) return;
      const b = lib.browse();
      const at = b.page * lib.PAGE_SIZE + slot.i;
      const cols = columns();
      let to = null;
      if (e.key === 'ArrowRight') to = at + 1;
      else if (e.key === 'ArrowLeft') to = at - 1;
      else if (e.key === 'ArrowDown') to = at + cols;
      else if (e.key === 'ArrowUp') to = at - cols;
      else if (e.key === 'Enter') {
        e.preventDefault();   // no extra click: Enter loads instead of only choosing
        const ent = lib.get(slot.file);
        if (ent) pressLoad(ent, 'key');
        return;
      } else return;
      e.preventDefault();
      if (to < 0 || to >= b.items.length) return;
      lib.select(b.items[to]);                       // repaints (and turns the page if needed)
      const idx = lib.browse().pageItems.indexOf(b.items[to]);
      if (idx >= 0) { setRoving(idx); slots[idx].main.focus(); }
    });

    // ---- painting ----
    let gestFor = null;
    const gestureRow = (term, text) => [h('dt', {}, term), h('dd', {}, text)];
    const paintGestures = e => {
      if (gestFor === e.fileName) return;
      gestFor = e.fileName;
      clear(gList);
      gNote.textContent = e.inLibrary ? GESTURE_WORDS.reading : '';
      lib.gestures(e.part, e.fileName).then(g => {
        if (gestFor !== e.fileName) return;
        clear(gList);
        if (!g.available) { gNote.textContent = g.why || 'Not known for this sound.'; return; }
        for (const it of g.items) gList.append(...gestureRow(it.gesture, it.how));
        if (!g.items.length) gNote.textContent = GESTURE_WORDS.none;
        else gNote.textContent = GESTURE_WORDS.guide(g.tuning ? (g.kit ? `${g.tuning} ` : `Made for ${g.tuning}. `) : '');
      }).catch(err => { if (gestFor === e.fileName) { clear(gList); gNote.textContent = GESTURE_WORDS.failed(err.message); } });
    };

    // The words the page info's second line and I say (where): kept from the last paint.
    let lastWhy = { spot: null, reason: null, badge: null };
    const paintLoad = () => {
      const e = cur;
      const spot = spotFor(e);
      const reason = spot.kind === 'open' ? null : reasonFor(e);
      loadLabel.textContent = spot.label;
      loadBtn.setAttribute('aria-label', e ? `${spot.label}: ${e.name}` : spot.label);
      gone(loadBtn, !!reason);
      // Line 2: the reason Load is hidden, else the last load's result, else what Load does (in the cell's words;
      // the full sentence is the title).
      const last = lib.lastResult?.() || null;
      const shown = spot.kind === 'open' ? null : last;
      loadWhyEl.textContent = pageWhy({ spot, reason, last: shown });
      loadWhyEl.className = `snd-pi snd-loadwhy${reason || shown?.level === 'warn' || shown?.level === 'error' ? ' warn' : ''}`;
      pageInfo.title = `${pageLineEl.textContent}\n${pageWhyFull({ spot, reason, last: shown })}`;
      lastWhy = { spot, reason, badge: e ? badgeFor(e, !!mineRowFor(e, mineRows()))[0] : null };
    };

    const paintDetail = () => {
      const b = lib.browse();
      const e = b.selected ? lib.get(b.selected) : null;
      cur = e;
      detail.hidden = !e;
      detailEmpty.hidden = !!e;
      paintLoad();
      if (!e) { gestFor = null; return; }
      const part = PART_NAMES[e.part];
      detail.className = `card snd-detail part-${e.part}`;
      paintArt(dArt, e);
      setCover(dImg, dHolder, e.cover);
      dName.textContent = e.name;
      dMeta.textContent = metaLine(e);
      const [bt, bc] = badgeFor(e, !!mineRowFor(e, mineRows()));
      dBadge.textContent = e.loaded ? `Loaded in ${part}` : bt;
      dBadge.className = `snd-dbadge ${bc}`;
      dAka.hidden = !e.stockName;
      dAka.textContent = e.stockName ? `The Orba calls it “${e.stockName}”.` : '';
      favBtn.setAttribute('aria-pressed', String(e.favorite));
      favBtn.firstChild.textContent = e.favorite ? '★ Favorite' : '☆ Favorite';
      favBtn.setAttribute('aria-label', e.favorite ? `${e.name} is a favorite. Press to remove it.` : `Add ${e.name} to favorites`);
      favBtn.classList.toggle('on', e.favorite);
      const pWhy = previewReason({ dev: store.get().device || {}, held: ctx.device?.held || null, audition: !!ctx.settings.get().audition });
      gone(previewBtn, !!pWhy);
      previewBtn.title = `Play a 2-second preview of the sound loaded in ${part}`;
      why.textContent = pWhy || '';
      why.hidden = !pWhy;
      dDesc.textContent = e.description || (e.inLibrary ? '' : 'This sound is on a stock Orba 2, but its details and cover are not in the sound library on this PC.');
      dDesc.hidden = !dDesc.textContent;
      auditionChips.set(!!ctx.settings.get().audition);
      paintGestures(e);
    };

    const paintSlots = () => {
      const b = lib.browse();
      const items = b.pageItems.map(f => lib.get(f));
      const rows = mineRows();
      let selIdx = -1;
      slots.forEach((s, i) => {
        const e = items[i];
        s.file = e ? e.fileName : null;
        s.card.setAttribute('aria-hidden', String(!e));
        // An empty card of a short last page: inert, never greyed (it is visibility: hidden as well).
        s.main.inert = !e;
        s.star.inert = !e;
        if (!e) { s.card.className = 'snd-card empty-slot'; return; }
        s.card.className = `snd-card part-${e.part}${e.fileName === b.selected ? ' sel' : ''}`;
        if (e.fileName === b.selected) selIdx = i;
        paintArt(s.art, e);
        setCover(s.img, s, e.cover);
        const [bt, bc] = badgeFor(e, !!mineRowFor(e, rows));
        s.badge.textContent = bt;
        s.badge.className = `snd-badge ${bc}`;
        s.name.textContent = e.name;
        s.tagLine.textContent = e.tags.slice(0, 3).map(t => `#${t}`).join(' ');
        s.main.setAttribute('aria-current', e.fileName === b.selected ? 'true' : 'false');
        s.main.setAttribute('aria-label', `${e.name}. ${bt}.${e.favorite ? ' Favorite.' : ''}${e.tags.length ? ` Tags: ${e.tags.slice(0, 3).join(', ')}.` : ''}`);
        s.star.setAttribute('aria-pressed', String(e.favorite));
        s.star.setAttribute('aria-label', e.favorite ? `Remove ${e.name} from favorites` : `Add ${e.name} to favorites`);
        s.star.firstChild.textContent = e.favorite ? '★' : '☆';
      });
      const focusedSlot = slots.findIndex(s => s.main === document.activeElement && s.file);
      setRoving(focusedSlot >= 0 ? focusedSlot : selIdx >= 0 ? selIdx : 0);
      pageLineEl.textContent = pageLine({ page: b.page, pages: b.pages, total: b.total });
      const hide = hiddenControls({ page: b.page, pages: b.pages, query: search.value || b.query });
      gone(prevBtn, hide.prev);
      gone(nextBtn, hide.next);
      gone(clearBtn, hide.clear);
      gridMsg.hidden = !!b.total;
      if (!b.total) {
        gridMsg.textContent = b.onlyFavorites ? 'No favorites here yet. Use the ☆ on a cover to add one, or turn off “Favorites”.'
          : b.query || b.tag ? 'No sounds match. Press Clear, or pick “All tags”.' : 'No sounds for this part.';
      }
    };

    const paintBars = () => {
      const b = lib.browse();
      tabs.set(b.part);
      const tags = lib.topTags(b.part);
      const key = `${b.part}:${tags.join('|')}`;
      if (key !== tagKey) buildTags(key, tags);
      allChip.setAttribute('aria-pressed', String(!b.tag));
      for (const [t, btn] of tagBtns) btn.setAttribute('aria-pressed', String(t === b.tag));
      layoutTags();
      fOrba.setAttribute('aria-pressed', String(b.onlyOnOrba));
      fOrba.setAttribute('aria-label', b.onlyOnOrba ? 'Only sounds on my Orba: on' : 'Only sounds on my Orba: off');
      fFav.setAttribute('aria-pressed', String(b.onlyFavorites));
      fFav.setAttribute('aria-label', b.onlyFavorites ? 'Only favorites: on' : 'Only favorites: off');
      if (document.activeElement !== search && search.value !== b.query) search.value = b.query;
      const c = lib.counts(b.part);
      libLine.textContent = !lib.libraryLoaded() ? LIBRARY_READING : !lib.libraryCount() ? NO_LIBRARY
        : bassNowLine({ bassName: store.get().device?.state?.bassName || '', rows: mineRows(), all: c.all, onOrba: c.onOrba });
      libLine.title = libLine.textContent;
    };

    const paint = () => {
      // P3 check A: what the focus is on before the repaint (inside the grid only), and the sound of its card.
      const ae = document.activeElement;
      const before = ae && ae !== root && root.contains(ae) ? ae : null;
      const fileBefore = before ? slots.find(s => s.main === before || s.star === before)?.file ?? null : null;
      paintBars();
      paintSlots();
      paintDetail();
      // A press that went hidden under the focus, a card whose sound changed under it, or a focus the repaint took:
      // the search box (Clear) or the grid itself, where Enter does nothing. Never a cover, never the nav.
      gridRefocus({ root, search, slots, before, fileBefore });
    };
    offs.push(lib.onChange(paint));
    offs.push(store.subscribe(paint, ['device', 'settings', 'library']));
    // My sounds' rows ("In My sounds", Open in My sounds, the Bass now line) and its job (Load's busy reason).
    let mineSeen = [A().mySounds, A().job?.phase];
    offs.push(store.subscribe(s => {
      const k = [s.addSound?.mySounds, s.addSound?.job?.phase];
      if (k[0] === mineSeen[0] && k[1] === mineSeen[1]) return;
      mineSeen = k;
      paint();
    }, ['addSound']));
    // I (addsound.say) on the grid: the page, the chosen sound and what Load's spot does or why it is hidden.
    const eng = ctx.engines?.addsound;
    offs.push(eng?.setGridWhere?.(() => {
      const b = lib.browse();
      return gridWhere({ part: b.part, page: b.page, pages: b.pages, entry: cur, badge: lastWhy.badge, spot: lastWhy.spot, reason: lastWhy.reason });
    }) || (() => {}));
    paint();
    // P3 check A: a switch from My sounds (its frame left the page and took the focus with it) leaves the focus on
    // the grid itself, never on <body> and never on a cover. A nav button that has the focus keeps it.
    if (!document.activeElement || document.activeElement === document.body) root.focus({ preventScroll: true });
}
function unmountGrid() { offs.forEach(f => { try { f(); } catch (e) { console.error(e); } }); offs = []; }

// The view: one child at a time, by store.ui.soundsMode (changed through ctx.showSounds).
let pageOffs = [];
export default {
  id: 'sounds', title: 'Sounds', icon: '◎',
  mount(el, ctx) {
    const { store, ui } = ctx;
    const sw = soundsSwitch({
      empty: () => ui.clear(el),
      children: {
        grid: { mount: () => { el.setAttribute('aria-label', 'Sounds'); mountGrid(el, ctx); }, unmount: unmountGrid },
        frame: { mount: () => { el.setAttribute('aria-label', 'My sounds'); mountMySounds(el, ctx); }, unmount: unmountMySounds },
      },
    });
    sw.sync(soundsModeOf(store.get()));
    pageOffs.push(store.subscribe(s => { sw.sync(soundsModeOf(s)); }, ['ui']));
    pageOffs.push(() => sw.stop());
    const want = ctx.flags?.mock ? parseGridShot(ctx.flags.screenshot) : null;
    if (want) runGridHook(el, ctx, want).catch(e => console.log('[grid-hook] failed:', e?.message || e));
  },
  unmount() { pageOffs.forEach(f => { try { f(); } catch (e) { console.error(e); } }); pageOffs = []; },
};
