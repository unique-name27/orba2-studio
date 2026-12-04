// Sounds screen: a paged cover-art browser for the factory library, merged with the stock
// Orba 2 preset list. Everything here runs through actions defined by the library engine,
// so keys, the Looper Remote, the pipe and the CLI can do the same things as a click.
// Layout is fixed: at the default window size the whole page of 12 covers, the pager and the
// Load button are visible without scrolling; only the detail panel's lower part may scroll.
// The Sounds page has two modes (SPEC 3.1, E4): 'all' is this grid, 'mine' is My sounds, the one-step frame of
// views/mysounds.js. Exactly one of them is mounted at a time, as a direct child of the view's element.
import { PART_NAMES } from '../../core/registers.js';
import { soundsModeOf, soundsSwitch } from '../soundsmode.js';
import { mountMySounds, unmountMySounds } from './mysounds.js';

const STYLE_ID = 'snd-style';
const CSS = `
.snd [hidden] { display: none !important; }
.snd .chip { min-height: 64px; padding: 0 18px; font-size: 16px; flex: none; }
.snd-head { display: flex; align-items: baseline; gap: 16px; margin: 0 0 10px; min-width: 0; }
.snd-head .h1 { margin: 0; flex: none; }
.snd-libline { margin: 0; color: var(--text-2); min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.snd-bar { display: flex; gap: 12px; align-items: center; margin: 0 0 12px; min-width: 0; }
.snd-bar.wrap { flex-wrap: wrap; }
.snd-tabs { flex: none; flex-wrap: nowrap; }
.snd-tabs .chip { min-width: 100px; border-color: color-mix(in srgb, var(--part) 70%, var(--line)); }
.snd-tabs .chip[aria-checked="true"] { background: var(--part); border-color: var(--part); color: #17131f; }
.snd-search { display: flex; gap: 8px; flex: 1 1 240px; min-width: 240px; }
.snd-search input { flex: 1; min-width: 0; height: 64px; padding: 0 16px; border-radius: var(--radius-sm); border: 2px solid var(--line); background: var(--panel); font-size: 18px; user-select: text; }
.snd-search input::placeholder { color: var(--text-3); }
.snd-search input:focus { border-color: var(--focus); outline: none; }
.snd-filters { display: flex; gap: 8px; flex: none; }
.snd-tags { display: flex; gap: 8px; flex: 1 1 0; min-width: 0; overflow: hidden; padding-left: 12px; border-left: 2px solid var(--line); }
.snd-tags .snd-more { border-style: dashed; }
.snd-body { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 18px; align-items: start; }
@media (max-width: 1280px) { .snd-body { grid-template-columns: minmax(0, 1fr); } }
.snd-pager { display: grid; grid-template-columns: auto 1fr auto; gap: 12px; align-items: center; margin: 0 0 12px; }
.snd-pageinfo { text-align: center; color: var(--text-2); font-weight: 600; }
.snd-gridwrap { position: relative; }
.snd-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 1000px) { .snd-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.snd-card { position: relative; min-width: 0; border-radius: var(--radius-sm); background: var(--panel); border: 2px solid var(--line); }
.snd-card.sel { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent); }
.snd-card.empty-slot { visibility: hidden; }
.snd-main { display: block; width: 100%; padding: 0; border: 0; background: none; color: inherit; text-align: left; cursor: pointer; border-radius: calc(var(--radius-sm) - 2px); font: inherit; }
.snd-cover { position: relative; aspect-ratio: 1 / 1; overflow: hidden; background: var(--panel-2); border-radius: calc(var(--radius-sm) - 2px) calc(var(--radius-sm) - 2px) 0 0; }
.snd-art { position: absolute; inset: 0; display: grid; place-items: center; font: 700 34px var(--font-display); color: rgba(16, 12, 22, .7); letter-spacing: 1px; }
.snd-cover img, .snd-dcover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.snd-badge { position: absolute; left: 6px; bottom: 6px; max-width: calc(100% - 12px); padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 700; background: rgba(12, 10, 16, .85); color: var(--text-2); border: 1px solid var(--line); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.snd-badge.loaded, .snd-dbadge.loaded { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.snd-badge.onorba, .snd-dbadge.onorba { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 55%, transparent); }
.snd-badge.libonly, .snd-dbadge.libonly { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 55%, transparent); }
.snd-text { padding: 6px 8px 8px; }
.snd-name { font-size: 14px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.snd-tagline { min-height: 17px; font-size: 12px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.snd-star { position: absolute; right: 0; top: 0; width: 64px; height: 64px; padding: 6px; border: 0; background: none; cursor: pointer; display: flex; align-items: flex-start; justify-content: flex-end; border-radius: var(--radius-sm); }
.snd-star span { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: rgba(12, 10, 16, .75); font-size: 19px; color: var(--text-2); }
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
.snd-dbadge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 13px; font-weight: 700; border: 1px solid var(--line); color: var(--text-2); }
.snd-load { width: 100%; }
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
const hash = s => { let x = 2166136261; for (const c of String(s)) { x ^= c.codePointAt(0); x = Math.imul(x, 16777619); } return x >>> 0; };
/** Generated cover: the part's color as a lit sphere, placed by a hash of the file name. */
function paintArt(artEl, e) {
  const hv = hash(e.fileName);
  const x = 20 + (hv % 60), y = 15 + ((hv >> 8) % 50), rot = ((hv >> 16) % 50) - 25;
  const c = `var(--${e.part})`;
  artEl.style.background = `radial-gradient(circle at ${x}% ${y}%, color-mix(in srgb, ${c} 55%, white) 0, ${c} 34%, color-mix(in srgb, ${c} 40%, black) 100%)`;
  artEl.style.filter = `hue-rotate(${rot}deg)`;
  artEl.textContent = initials(e.name);
}
const badgeOf = e => (e.loaded ? ['Loaded', 'loaded'] : e.onOrba ? ['On your Orba', 'onorba'] : ['Library only', 'libonly']);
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
// with the grid, the page's own padding). P3 adds the rest.
export const GRID_SHOT_RE = /grid-([a-z0-9]+(?:-[a-z0-9]+)*).png$/i;
export const parseGridShot = file => { const m = GRID_SHOT_RE.exec(String(file ?? '')); return m ? { name: m[1].toLowerCase() } : null; };
function runGridHook(el, ctx, want) {
  const log = (...a) => console.log('[grid-hook]', ...a);
  const report = () => {
    const main = document.getElementById('main');
    const view = el;
    const as = [...view.children].filter(n => n.classList?.contains('as')).length;
    const snd = [...view.children].filter(n => n.classList?.contains('snd')).length;
    log(`shot ${want.name}`);
    log(`mount: as=${as} snd=${snd} padding=${main ? getComputedStyle(main).padding : '-'}`);
    const stop = document.querySelector('#nav #dockExtra .btn');
    const r = stop?.getBoundingClientRect();
    log(`nav stop: ${r ? [r.left, r.top, r.width, r.height].map(Math.round).join(',') : '-'}`);
    log(`viewport ${innerWidth}x${innerHeight}`);
  };
  setTimeout(report, Math.max(0, (Number(ctx.flags?.wait) || 2500) - performance.now() - 300));
}

/** The grid (mode 'all'). */
function mountGrid(el, ctx) {
    const { ui, store, actions } = ctx;
    const { h, clear } = ui;
    const lib = ctx.engines.library;
    if (!lib?.browse) { el.append(h('h1', { class: 'h1' }, 'Sounds'), h('div', { class: 'empty' }, 'The sound library did not start. See Diagnostics.')); return; }
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
    const control = () => { const d = store.get().device; return d.status === 'ready' && d.mode === 'control'; };

    const root = h('div', { class: 'snd' });
    el.append(root);

    // ---- header ----
    const libLine = h('p', { class: 'snd-libline' }, '');
    root.append(h('div', { class: 'snd-head' }, h('h1', { class: 'h1' }, 'Sounds'), libLine));

    // ---- row 1: part tabs + search ----
    const tabs = ui.chips({ label: 'Part', value: lib.browse().part, options: lib.TAB_PARTS.map(p => ({ label: PART_NAMES[p], value: p })),
      onChange: p => run(`sounds.show.${p}`) });
    tabs.el.classList.add('snd-tabs');
    [...tabs.el.children].forEach((b, i) => b.classList.add(`part-${lib.TAB_PARTS[i]}`));
    const search = h('input', { type: 'search', placeholder: 'Search name, tag, description, artist', 'aria-label': 'Search sounds', spellcheck: 'false', autocomplete: 'off' });
    const clearBtn = ui.actionButton('sounds.clearSearch', { label: 'Clear', showKey: false, title: 'Clear the search' });
    let typeTimer = null;
    search.addEventListener('input', () => { clearTimeout(typeTimer); typeTimer = setTimeout(() => lib.setQuery(search.value), 140); });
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
    root.append(h('div', { class: 'snd-bar wrap' }, tabs.el, h('div', { class: 'snd-search', role: 'search' }, search, clearBtn)));

    // ---- row 2: filters + a one-row tag strip ("More tags" pages through the rest) ----
    const mkToggle = (label, onId, offId, isOn) => {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false' }, label);
      b.addEventListener('click', () => run(isOn() ? offId : onId));
      return b;
    };
    const fOrba = mkToggle('On my Orba', 'sounds.onlyOnOrba.on', 'sounds.onlyOnOrba.off', () => lib.browse().onlyOnOrba);
    const fFav = mkToggle('★ Favorites', 'sounds.onlyFavorites.on', 'sounds.onlyFavorites.off', () => lib.browse().onlyFavorites);
    const allChip = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false' }, 'All tags');
    allChip.addEventListener('click', () => run('sounds.tag', { tag: null }));
    const moreChip = h('button', { class: 'chip snd-more', type: 'button', hidden: true }, 'More tags ▸');
    moreChip.addEventListener('click', () => run('sounds.moreTags'));
    const tagStrip = h('div', { class: 'snd-tags', role: 'group', 'aria-label': 'Filter by tag' }, allChip, moreChip);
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
      for (const [, btn] of tagBtns) btn.hidden = false;
      const W = tagStrip.clientWidth - 12;   // minus padding-left
      if (!n || W <= 0) { lib.setTagWindow({ next: null }); return; }
      const gap = 8;
      const ws = tagBtns.map(([, btn]) => btn.offsetWidth);
      const allW = allChip.offsetWidth;
      if (ws.reduce((a, w) => a + gap + w, allW) <= W) { lib.setTagWindow({ start: 0, next: null }); return; }
      moreChip.hidden = false;
      moreChip.textContent = 'More tags ▸';
      const room = W - allW - gap - moreChip.offsetWidth - gap;
      const fitFrom = s => { let used = 0, e = s; while (e < n && used + ws[e] + (e > s ? gap : 0) <= room) { used += ws[e] + (e > s ? gap : 0); e++; } return Math.max(e, s + 1); };
      let start = Math.min(Math.max(0, b.tagStart || 0), n - 1);
      let end = fitFrom(start);
      const selIdx = b.tag ? tagBtns.findIndex(([t]) => t === b.tag) : -1;
      if (selIdx >= 0 && (selIdx < start || selIdx >= end)) { start = selIdx; end = fitFrom(start); }
      tagBtns.forEach(([, btn], i) => { btn.hidden = i < start || i >= end; });
      const next = end >= n ? 0 : end;
      moreChip.textContent = next ? 'More tags ▸' : '◂ First tags';
      moreChip.setAttribute('aria-label', `${next ? 'Show more tags' : 'Back to the first tags'}. Showing tags ${start + 1} to ${end} of ${n}.`);
      lib.setTagWindow({ start, next });
    };
    const ro = new ResizeObserver(() => layoutTags());
    ro.observe(tagStrip);
    offs.push(() => ro.disconnect());
    root.append(h('div', { class: 'snd-bar' }, h('div', { class: 'snd-filters', role: 'group', 'aria-label': 'Filters' }, fOrba, fFav), tagStrip));

    // ---- pager + grid ----
    const pageInfo = h('div', { class: 'snd-pageinfo', 'aria-live': 'off' }, '');
    const pager = h('div', { class: 'snd-pager' },
      ui.actionButton('sounds.pagePrev', { label: '◀ Previous page' }), pageInfo, ui.actionButton('sounds.pageNext', { label: 'Next page ▶' }));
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
        h('div', { class: 'snd-cover' }, art, img, badge), h('div', { class: 'snd-text' }, name, tagLine));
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
    const loadBtn = h('button', { class: 'btn primary big snd-load', type: 'button' }, h('span', {}, 'Load'));
    const why = h('p', { class: 'snd-why' }, '');
    const favBtn = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false' }, h('span', {}, '☆ Favorite'));
    const previewBtn = h('button', { class: 'btn', type: 'button', 'data-action': 'sound.audition' }, h('span', {}, '▶ Preview'));
    const auditionChips = ui.chips({ label: 'Preview after loading', value: !!ctx.settings.get().audition,
      options: [{ label: 'Off', value: false }, { label: 'On', value: true }], onChange: v => run(v ? 'sound.auditionOn' : 'sound.auditionOff') });
    const dDesc = h('p', { class: 'snd-desc' }, '');
    const gList = h('dl', { class: 'snd-gest', 'aria-label': 'Gestures' });
    const gNote = h('p', { class: 'snd-small' }, '');
    const detail = h('aside', { class: 'card snd-detail', 'aria-label': 'Chosen sound' },
      h('div', { class: 'snd-dtop' }, h('div', { class: 'snd-dcover' }, dArt, dImg), h('div', {}, dName, dMeta, dBadge, dAka)),
      loadBtn, why,
      h('div', { class: 'snd-drow' }, favBtn, previewBtn),
      dDesc,
      h('h3', {}, 'How to play it'), gList, gNote,
      h('h3', {}, 'Preview after loading'),
      auditionChips.el,
      h('p', { class: 'snd-small' }, 'When on, the Orba plays a short 2-second phrase after you load a sound, and ▶ Preview plays it again. It stops as soon as you play the Orba. Not tested on a real Orba yet.'));
    const detailEmpty = h('div', { class: 'empty', hidden: true }, 'No sound chosen.');
    root.append(h('div', { class: 'snd-body' }, left, h('div', {}, detail, detailEmpty)));

    let cur = null;   // decorated entry shown in the detail panel
    // aria-disabled (never disabled) keeps focus in place; clicks on a marked button are ignored.
    const off = b => b.getAttribute('aria-disabled') === 'true';
    loadBtn.addEventListener('click', () => { if (cur && !off(loadBtn)) run('sound.load', { part: cur.part, fileName: cur.fileName }); });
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
        if (ent) actions.run('sound.load', { part: ent.part, fileName: ent.fileName }, { source: 'key' });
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
      gNote.textContent = e.inLibrary ? 'Reading the preset file…' : '';
      lib.gestures(e.part, e.fileName).then(g => {
        if (gestFor !== e.fileName) return;
        clear(gList);
        if (!g.available) { gNote.textContent = g.why || 'Not known for this sound.'; return; }
        for (const it of g.items) gList.append(...gestureRow(it.gesture, it.how));
        if (!g.items.length) gNote.textContent = 'The preset file lists no gestures.';
        else gNote.textContent = `${g.tuning ? (g.kit ? `${g.tuning} ` : `Made for ${g.tuning}. `) : ''}Read from the preset file. The format is only partly known, so treat this as a guide.`;
      }).catch(err => { if (gestFor === e.fileName) { clear(gList); gNote.textContent = `Could not read the gestures: ${err.message}`; } });
    };

    const paintDetail = () => {
      const b = lib.browse();
      const e = b.selected ? lib.get(b.selected) : null;
      cur = e;
      detail.hidden = !e;
      detailEmpty.hidden = !!e;
      if (!e) { gestFor = null; return; }
      const part = PART_NAMES[e.part];
      detail.className = `card snd-detail part-${e.part}`;
      paintArt(dArt, e);
      setCover(dImg, dHolder, e.cover);
      dName.textContent = e.name;
      dMeta.textContent = [part, e.artist ? `by ${e.artist}` : '', e.usesSamples ? 'uses samples' : '', e.source === 'user' ? 'your library' : ''].filter(Boolean).join(' · ');
      const [bt, bc] = badgeOf(e);
      dBadge.textContent = e.loaded ? `Loaded in ${part}` : bt;
      dBadge.className = `snd-dbadge ${bc}`;
      dAka.hidden = !e.stockName;
      dAka.textContent = e.stockName ? `The Orba calls it “${e.stockName}”.` : '';
      loadBtn.firstChild.textContent = `Load into ${part}`;
      const d = store.get().device;
      loadBtn.setAttribute('aria-disabled', String(!e.canLoad || !control()));
      loadBtn.setAttribute('aria-label', `Load ${e.name} into ${part}`);
      if (!e.canLoad) { why.textContent = e.whyNot; why.className = 'snd-why warn'; }
      else if (d.status !== 'ready') { why.textContent = 'Connect your Orba with USB to load sounds.'; why.className = 'snd-why warn'; }
      else if (d.mode !== 'control') { why.textContent = `Read-only right now: ${d.modeReason || 'control is paused'}.`; why.className = 'snd-why warn'; }
      else { why.textContent = e.loaded ? `${e.name} is loaded in ${part} now. Loading it again starts it fresh.` : 'Press this button, or Enter on a cover, to load it.'; why.className = 'snd-why'; }
      favBtn.setAttribute('aria-pressed', String(e.favorite));
      favBtn.firstChild.textContent = e.favorite ? '★ Favorite' : '☆ Favorite';
      favBtn.setAttribute('aria-label', e.favorite ? `${e.name} is a favorite. Press to remove it.` : `Add ${e.name} to favorites`);
      favBtn.classList.toggle('on', e.favorite);
      previewBtn.setAttribute('aria-disabled', String(!actions.isEnabled('sound.audition')));
      previewBtn.title = ctx.settings.get().audition ? `Play a 2-second preview of the sound loaded in ${part}` : 'Turn on “Preview after loading” to use this';
      dDesc.textContent = e.description || (e.inLibrary ? '' : 'This sound is on a stock Orba 2, but its details and cover are not in the sound library on this PC.');
      dDesc.hidden = !dDesc.textContent;
      auditionChips.set(!!ctx.settings.get().audition);
      paintGestures(e);
    };

    const paintSlots = () => {
      const b = lib.browse();
      const items = b.pageItems.map(f => lib.get(f));
      let selIdx = -1;
      slots.forEach((s, i) => {
        const e = items[i];
        s.file = e ? e.fileName : null;
        s.card.setAttribute('aria-hidden', String(!e));
        s.main.setAttribute('aria-disabled', String(!e));
        s.star.setAttribute('aria-disabled', String(!e));
        if (!e) { s.card.className = 'snd-card empty-slot'; return; }
        s.card.className = `snd-card part-${e.part}${e.fileName === b.selected ? ' sel' : ''}`;
        if (e.fileName === b.selected) selIdx = i;
        paintArt(s.art, e);
        setCover(s.img, s, e.cover);
        const [bt, bc] = badgeOf(e);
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
      const shown = b.pageItems.length;
      pageInfo.textContent = b.total ? `Page ${b.page + 1} of ${b.pages} · ${b.total} sound${b.total === 1 ? '' : 's'}${shown ? ` (${b.page * lib.PAGE_SIZE + 1}–${b.page * lib.PAGE_SIZE + shown})` : ''}` : 'No sounds';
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
      const n = lib.libraryCount();
      libLine.textContent = !lib.libraryLoaded()
        ? 'Reading the sound library on this PC…'
        : n
          ? `${PART_NAMES[b.part]}: ${c.onOrba} sounds on a stock Orba 2, ${c.all} in all · ${n} presets in the Artiphon library on this PC.`
          : 'No Artiphon sound library was found on this PC, so the stock Orba 2 sounds show by name only.';
    };

    const paint = () => {
      paintBars();
      paintSlots();
      paintDetail();
      for (const btn of root.querySelectorAll('button[data-action]')) btn.setAttribute('aria-disabled', String(!actions.isEnabled(btn.dataset.action)));
    };
    offs.push(lib.onChange(paint));
    offs.push(store.subscribe(paint, ['device', 'settings', 'library']));
    paint();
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
    if (want) runGridHook(el, ctx, want);
  },
  unmount() { pageOffs.forEach(f => { try { f(); } catch (e) { console.error(e); } }); pageOffs = []; },
};
