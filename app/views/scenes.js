// Scenes screen: My scenes (setups you saved) and factory scenes from the song library on this
// PC. Picking a card only previews it: the side panel lists exactly what will change, and the big
// Apply button sends it. Every control runs an action from the scenes engine, so keys, the
// Looper Remote, the pipe and the CLI can do the same things as a click.
import { PART_NAMES } from '../../core/registers.js';
import { prettyKey } from '../input.js';
import { fmtBpm, ksName, SCENE_PARTS, QNAMES } from '../engines/scenes.js';
// --- scenes: set list ---
import { mountSetlistFrame, setlistOpenButton, setlistAddRow } from './scenes-setlist.js';
// --- end scenes: set list ---

const STYLE_ID = 'scn-style';
const CSS = `
.scn [hidden] { display: none !important; }
.scn .chip { min-height: 64px; padding: 0 20px; font-size: 16px; }
.scn-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 16px; align-items: start; margin: 0 0 18px; }
.scn-head .h1 { margin: 0; }
.scn-head .sub { margin: 4px 0 0; max-width: 760px; }
.scn-steps { display: grid; grid-template-columns: auto auto; gap: 10px; }
.scn-body { display: grid; grid-template-columns: minmax(0, 1fr) 400px; gap: 22px; align-items: start; }
@media (max-width: 1180px) { .scn-body { grid-template-columns: minmax(0, 1fr); } .scn-detail { position: static; } }
.scn-sec { margin: 0 0 26px; }
.scn-sechead { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: 10px; align-items: center; margin: 0 0 10px; }
.scn-sechead h2 { font: 600 15px var(--font); color: var(--text-3); text-transform: uppercase; letter-spacing: .8px; margin: 0; }
.scn-count { display: block; margin-top: 2px; font: 14px var(--font); color: var(--text-2); text-transform: none; letter-spacing: 0; }
.scn-pageinfo { min-width: 104px; text-align: center; color: var(--text-2); font-weight: 600; }
.scn-save { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: center; margin: 0 0 12px; }
.scn-input { width: 100%; min-width: 0; height: 64px; padding: 0 16px; border-radius: var(--radius-sm); border: 2px solid var(--line); background: var(--panel); font-size: 18px; user-select: text; }
.scn-input:focus { border-color: var(--focus); outline: none; }
.scn-filters { display: flex; gap: 12px; flex-wrap: wrap; align-items: flex-start; margin: 0 0 12px; }
.scn-tags { display: flex; gap: 8px; flex-wrap: wrap; flex: 1 1 360px; padding-left: 12px; border-left: 2px solid var(--line); }
.scn-gridwrap { position: relative; }
.scn-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 900px) { .scn-grid { grid-template-columns: minmax(0, 1fr); } }
.scn-card { position: relative; display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 12px; align-items: center; min-height: 116px; padding: 8px 12px 8px 8px; border-radius: var(--radius); border: 2px solid var(--line); background: var(--panel); color: inherit; text-align: left; cursor: pointer; font: inherit; }
.scn-card:hover { border-color: var(--text-3); }
.scn-card[aria-pressed="true"] { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent); }
.scn-card.empty-slot { visibility: hidden; }
.scn-card.notready .scn-cover { filter: grayscale(.75) brightness(.7); }
.scn-cover { position: relative; width: 96px; height: 96px; border-radius: var(--radius-sm); overflow: hidden; background: var(--panel-2); flex: none; }
.scn-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.scn-art { position: absolute; inset: 0; display: grid; place-items: center; font: 700 30px var(--font-display); color: rgba(16, 12, 22, .72); letter-spacing: 1px; }
.scn-text { min-width: 0; }
.scn-name { font: 600 18px var(--font-display); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.scn-meta { margin: 2px 0 6px; color: var(--text-2); font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.scn-badge { display: inline-block; max-width: 100%; padding: 2px 10px; border-radius: 12px; font-size: 13px; font-weight: 700; line-height: 1.35; border: 1px solid var(--line); color: var(--text-2); }
.scn-badge.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 55%, transparent); }
.scn-badge.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 55%, transparent); }
.scn-badge.on { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.scn-msg { position: absolute; left: 0; right: 0; top: 16px; margin: 0 auto; max-width: 540px; background: var(--bg); }
.scn-detail { position: sticky; top: 0; display: flex; flex-direction: column; gap: 12px; }
.scn-dtop { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 14px; align-items: start; }
.scn-dtop .scn-cover { width: 88px; height: 88px; }
.scn-dtop .scn-art { font-size: 28px; }
.scn-act { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.scn-act .btn { padding: 0 12px; }
.scn-diffbox { display: grid; gap: 10px; }
.scn-dname { margin: 0 0 4px; font: 600 22px var(--font-display); overflow-wrap: anywhere; }
.scn-dmeta { margin: 0 0 6px; color: var(--text-2); font-size: 14px; }
.scn-desc { margin: 0; color: var(--text-2); font-size: 14px; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.scn-detail h3 { margin: 2px 0 0; font: 600 13px var(--font); color: var(--text-3); text-transform: uppercase; letter-spacing: .8px; }
.scn-diff { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.scn-diff li { color: var(--text-2); overflow-wrap: anywhere; }
.scn-diff li b { color: var(--text); }
.scn-diff .to { color: var(--text); font-weight: 600; }
.scn-note { margin: 0; font-size: 14px; color: var(--text-2); }
.scn-note.warn { color: var(--warn); }
.scn-btn[aria-disabled="true"] { opacity: .45; cursor: not-allowed; }
.scn-wide { width: 100%; }
.scn-progress { min-height: 50px; display: grid; gap: 6px; align-content: start; }
.scn-progress .meter > i { transition: width .15s; }
.scn-progress p { margin: 0; font-size: 14px; color: var(--text-2); }
.scn-progress p.bad { color: var(--danger); }
.scn-row2 { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: center; }
.scn-small { margin: 0; font-size: 13px; color: var(--text-3); }
.scn-tools { display: grid; gap: 10px; padding-top: 12px; border-top: 1px solid var(--line); }
`;

const initials = name => {
  const w = String(name || '?').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase();
};
const hash = s => { let x = 2166136261; for (const c of String(s)) { x ^= c.codePointAt(0); x = Math.imul(x, 16777619); } return x >>> 0; };
/** Generated cover when the song's drum sound has no picture: a lit sphere placed by a hash. */
function paintArt(art, sc) {
  const hv = hash(sc.id);
  const x = 20 + (hv % 60), y = 15 + ((hv >> 8) % 50), rot = ((hv >> 16) % 60) - 30;
  const c = sc.kind === 'factory' ? 'var(--drum)' : 'var(--accent)';
  art.style.background = `radial-gradient(circle at ${x}% ${y}%, color-mix(in srgb, ${c} 55%, white) 0, ${c} 34%, color-mix(in srgb, ${c} 40%, black) 100%)`;
  art.style.filter = `hue-rotate(${rot}deg)`;
  art.textContent = initials(sc.name);
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function keyText(sc) {
  if (sc.root != null && sc.scale != null) return ksName(sc.root, sc.scale);
  if (sc.keyText || sc.scaleText) return `${sc.keyText || ''} ${sc.scaleText || ''}`.trim();
  return null;
}
const metaLine = sc => [sc.tempoRaw != null ? fmtBpm(sc.tempoRaw) : null, keyText(sc)].filter(Boolean).join(' · ') || 'Sounds only';

function badgeOf(sc, applied) {
  if (applied) return ['Applied last', 'on'];
  if (sc.kind === 'factory') return sc.ready ? ['Ready', 'ok'] : ['Needs sounds that are not on your Orba', 'warn'];
  if (sc.partial) return [`Leaves ${plural(sc.missing.length, 'part')} as they are`, 'warn'];
  return ['My scene', ''];
}
const savedText = iso => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

let offs = [];
// --- scenes: set list --- The screen shows All scenes (mountBrowse) or the set list (views/scenes-setlist.js), by
// store.setlist.view: exactly one of them is mounted at a time.
let modeOff = null, downChild = null;
const modeOf = s => (s.setlist?.view === 'play' || s.setlist?.view === 'arrange' ? 'setlist' : 'browse');
export default {
  id: 'scenes', title: 'Scenes', icon: '▦',
  mount(el, ctx) {
    let shown = null;
    const sync = () => {
      const m = modeOf(ctx.store.get());
      if (m === shown) return;
      const back = shown === 'setlist';
      shown = m;
      try { downChild?.(); } catch (e) { console.error(e); }
      downChild = null;
      ctx.ui.clear(el);
      downChild = m === 'setlist' ? mountSetlistFrame(el, ctx) : mountBrowse(el, ctx);
      // Back from the set list: the focus lands on the button that opens it again (not on the page body).
      if (back && (document.activeElement === document.body || !document.activeElement)) {
        try { el.querySelector('.sl-open')?.focus({ preventScroll: true }); } catch { /* gone */ }
      }
    };
    sync();
    modeOff = ctx.store.subscribe(sync, ['setlist']);
  },
  unmount() { modeOff?.(); modeOff = null; try { downChild?.(); } catch (e) { console.error(e); } downChild = null; },
};
// --- end scenes: set list ---

function mountBrowse(el, ctx) {
  {
    const { ui, store, actions } = ctx;
    const { h, clear } = ui;
    const eng = ctx.engines.scenes;
    if (!eng?.plan) { el.append(h('h1', { class: 'h1' }, 'Scenes', ui.help('scenes.screen')), h('div', { class: 'empty' }, 'The scenes feature did not start. See Diagnostics.')); return; }
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
    const S = () => store.get().scenes || {};
    const dev = () => store.get().device || {};

    // ---- buttons bound to actions. aria-disabled (not disabled) keeps keyboard focus in place
    // while a scene is applied, and a press on an unavailable button says why.
    const btns = [];
    function whyNot(id) {
      const d = dev(), s = S();
      if (s.busy) return null;   // the progress line already says what is happening
      const device = ['scene.recall', 'scene.undoRecall', 'scene.next', 'scene.prev'].includes(id);
      if (id === 'scene.saveCurrent' && d.status !== 'ready') return 'Connect your Orba 2 first, so the app can read its current setup.';
      if (device && d.status !== 'ready') return 'Connect your Orba 2 to apply scenes.';
      if (device && d.mode !== 'control') return `Orba Control disabled: ${d.modeReason || 'control is paused'}.`;
      if (id === 'scene.recall') {
        const sc = eng.get(s.selected);
        if (!sc) return 'Pick a scene first.';
        if (!sc.ready) return `“${sc.name}” needs sounds that are not on your Orba, so it cannot be applied.`;
      }
      if (id === 'scene.undoRecall') return 'Nothing to undo: no scene has been applied yet.';
      if (/Page\.next$/.test(id)) return 'This is the last page.';
      if (/Page\.prev$/.test(id)) return 'This is the first page.';
      return `${actions.get(id)?.label || id} is not available right now.`;
    }
    function actBtn(id, { label, cls = '', args = () => ({}), title, extra = null } = {}) {
      const def = actions.get(id);
      const key = ctx.keymap?.()[id];
      const lab = h('span', {}, label ?? def?.label ?? id);
      const b = h('button', { class: `btn scn-btn ${cls}`, type: 'button', title: title || def?.label, 'aria-disabled': 'false' },
        lab, key ? h('span', { class: 'kb' }, prettyKey(key)) : null);
      b.addEventListener('click', () => {
        if (b.getAttribute('aria-disabled') === 'true') { const why = whyNot(id); if (why) ui.status(why, 'warn'); return; }
        run(id, args());
      });
      const rec = { id, b, lab, extra };
      btns.push(rec);
      return rec;
    }
    const paintButtons = () => {
      for (const r of btns) r.b.setAttribute('aria-disabled', String(!(actions.isEnabled(r.id) && (!r.extra || r.extra()))));
    };

    // ---- card slots (fixed count per page, updated in place so focus never jumps) ----
    function makeSlot() {
      const img = h('img', { alt: '', hidden: true, draggable: 'false' });
      img.addEventListener('load', () => { img.hidden = false; });
      img.addEventListener('error', () => { img.hidden = true; });
      const art = h('div', { class: 'scn-art', 'aria-hidden': 'true' });
      const name = h('div', { class: 'scn-name' });
      const meta = h('div', { class: 'scn-meta' });
      const badge = h('span', { class: 'scn-badge' });
      const b = h('button', { class: 'scn-card empty-slot', type: 'button', 'aria-pressed': 'false', tabindex: '-1', 'aria-hidden': 'true' },
        h('div', { class: 'scn-cover' }, art, img), h('div', { class: 'scn-text' }, name, meta, badge));
      const slot = { b, img, art, name, meta, badge, id: null, sig: '' };
      b.addEventListener('click', () => { if (slot.id) run('scene.select', { id: slot.id }); });
      return slot;
    }
    function setCover(img, art, sc) {
      paintArt(art, sc);
      const url = eng.coverFor(sc);
      if (!url) { img.removeAttribute('src'); img.hidden = true; return; }
      if (img.getAttribute('src') !== url) { img.hidden = true; img.src = url; }
    }
    function fillSlot(slot, sc, s) {
      if (!sc) {
        if (slot.id === null && slot.b.classList.contains('empty-slot')) return;
        slot.id = null; slot.sig = '';
        slot.b.classList.add('empty-slot');
        slot.b.tabIndex = -1;
        slot.b.setAttribute('aria-hidden', 'true');
        return;
      }
      slot.b.classList.remove('empty-slot');
      slot.b.removeAttribute('tabindex');
      slot.b.removeAttribute('aria-hidden');
      const sel = s.selected === sc.id, applied = s.lastApplied === sc.id;
      const [bt, bc] = badgeOf(sc, applied);
      const meta = metaLine(sc);
      const sig = [sc.id, sc.name, meta, bt, sel, eng.coverFor(sc)].join('|');
      slot.id = sc.id;
      if (sig === slot.sig) return;
      slot.sig = sig;
      slot.name.textContent = sc.name;
      slot.meta.textContent = meta;
      slot.badge.textContent = bt;
      slot.badge.className = `scn-badge ${bc}`;
      slot.b.classList.toggle('notready', sc.kind === 'factory' && !sc.ready);
      slot.b.setAttribute('aria-pressed', String(sel));
      slot.b.setAttribute('aria-label', `${sc.name}. ${bt}. ${meta}. Shows what it changes; nothing is sent until you press Apply scene.`);
      setCover(slot.img, slot.art, sc);
    }

    const root = h('div', { class: 'scn' });
    el.append(root);

    // ---- header ----
    const prevBtn = actBtn('scene.prev', { label: '◀ Apply previous', title: 'Apply the previous scene (My scenes first, then ready factory scenes)' });
    const nextBtn = actBtn('scene.next', { label: 'Apply next ▶', title: 'Apply the next scene (My scenes first, then ready factory scenes)' });
    const setlistBtn = setlistOpenButton(ctx);   // --- scenes: set list ---
    root.append(h('div', { class: 'scn-head' },
      h('div', {}, h('h1', { class: 'h1' }, 'Scenes', ui.help('scenes.screen')),
        h('p', { class: 'sub' }, 'One press sets all four sounds, the tempo, the key and scale, and quantize. Pick a card to see exactly what will change, then press Apply scene. Undo recall puts back what you had. Scenes never load a song, so they do not load or erase loops.')),
      h('div', { class: 'scn-steps' }, prevBtn.b, nextBtn.b, setlistBtn.el)));

    const lists = h('div', { class: 'scn-lists' });
    const detail = h('aside', { class: 'card scn-detail', 'aria-label': 'Scene preview' });
    root.append(h('div', { class: 'scn-body' }, lists, detail));

    // ---- My scenes ----
    const mineCount = h('span', { class: 'scn-count' });
    const minePage = h('div', { class: 'scn-pageinfo' });
    const minePrev = actBtn('scene.minePage.prev', { label: '◀', title: 'My scenes: previous page' });
    const mineNext = actBtn('scene.minePage.next', { label: '▶', title: 'My scenes: next page' });
    minePrev.b.setAttribute('aria-label', 'My scenes: previous page');
    mineNext.b.setAttribute('aria-label', 'My scenes: next page');
    const saveInput = h('input', { class: 'scn-input', type: 'text', maxlength: '40', 'aria-label': 'Name for the new scene', spellcheck: 'false', autocomplete: 'off' });
    let lastDefault = eng.defaultName();
    saveInput.value = lastDefault;
    const saveBtn = actBtn('scene.saveCurrent', { label: 'Save current as a scene', cls: 'primary', args: () => ({ name: saveInput.value }) });
    saveInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveBtn.b.click(); } });
    const mineSlots = Array.from({ length: eng.MINE_PAGE }, makeSlot);
    const mineMsg = h('div', { class: 'empty', hidden: true }, 'No saved scenes yet. Set up your Orba the way you like it, type a name above (or keep the one shown), then press Save current as a scene.');
    const mineGrid = h('div', { class: 'scn-grid' }, mineSlots.map(x => x.b));
    lists.append(h('section', { class: 'scn-sec', 'aria-label': 'My scenes' },
      h('div', { class: 'scn-sechead' }, h('h2', {}, 'My scenes', ui.help('scenes.mine'), mineCount), minePrev.b, minePage, mineNext.b),
      h('div', { class: 'scn-save' }, saveInput, saveBtn.b),
      h('div', { class: 'scn-gridwrap' }, mineGrid, mineMsg)));

    // ---- Factory scenes ----
    const facCount = h('span', { class: 'scn-count' });
    const facPage = h('div', { class: 'scn-pageinfo' });
    const facPrev = actBtn('scene.factoryPage.prev', { label: '◀', title: 'Factory scenes: previous page' });
    const facNext = actBtn('scene.factoryPage.next', { label: '▶', title: 'Factory scenes: next page' });
    facPrev.b.setAttribute('aria-label', 'Factory scenes: previous page');
    facNext.b.setAttribute('aria-label', 'Factory scenes: next page');
    const readyChips = ui.chips({ label: 'Which factory scenes to show', value: S().readyOnly !== false,
      options: [{ label: 'Ready on my Orba', value: true }, { label: 'All factory scenes', value: false }],
      onChange: v => run(v ? 'scene.filter.readyOnly' : 'scene.filter.all') });
    const tagBox = h('div', { class: 'scn-tags', role: 'radiogroup', 'aria-label': 'Tag' });
    let tagsKey = null, tagBtns = [];
    function paintTags(s) {
      const top = eng.tags().slice(0, 9).map(t => t.tag);
      if (s.tag && !top.includes(s.tag)) top.push(s.tag);
      const key = top.join(',');
      if (key !== tagsKey) {
        tagsKey = key;
        clear(tagBox);
        tagBtns = ['', ...top].map(t => {
          const b = h('button', { class: 'chip', type: 'button', role: 'radio', 'aria-checked': 'false', 'aria-pressed': 'false' }, t ? `#${t}` : 'All tags');
          b.addEventListener('click', () => run('scene.tag', { tag: t }));
          tagBox.append(b);
          return [t, b];
        });
      }
      for (const [t, b] of tagBtns) { const on = String((s.tag || '') === t); b.setAttribute('aria-checked', on); b.setAttribute('aria-pressed', on); }
    }
    const facSlots = Array.from({ length: eng.FACTORY_PAGE }, makeSlot);
    const facMsg = h('div', { class: 'empty scn-msg', hidden: true });
    lists.append(h('section', { class: 'scn-sec', 'aria-label': 'Factory scenes' },
      h('div', { class: 'scn-sechead' }, h('h2', {}, 'Factory scenes', ui.help('scenes.factory'), facCount), facPrev.b, facPage, facNext.b),
      h('div', { class: 'scn-filters' }, readyChips.el, tagBox),
      h('div', { class: 'scn-gridwrap' }, h('div', { class: 'scn-grid' }, facSlots.map(x => x.b)), facMsg)));

    // ---- detail panel ----
    const dImg = h('img', { alt: '', hidden: true, draggable: 'false' });
    dImg.addEventListener('load', () => { dImg.hidden = false; });
    dImg.addEventListener('error', () => { dImg.hidden = true; });
    const dArt = h('div', { class: 'scn-art', 'aria-hidden': 'true' });
    const dName = h('h2', { class: 'scn-dname' });
    const dMeta = h('p', { class: 'scn-dmeta' });
    const dBadge = h('span', { class: 'scn-badge' });
    const dDesc = h('p', { class: 'scn-desc' });
    const diffHead = h('h3', {}, 'Will change');
    const diffList = h('ul', { class: 'scn-diff', 'aria-label': 'What will change' });
    const sameLine = h('p', { class: 'scn-small' });
    const notesBox = h('div', { style: { display: 'grid', gap: '6px' } });
    const applyBtn = actBtn('scene.recall', { label: 'Apply scene', cls: 'primary big', args: () => ({ id: S().selected }),
      extra: () => !!eng.get(S().selected)?.ready });
    const progMeterBar = h('i');
    const progMeter = h('div', { class: 'meter', 'aria-hidden': 'true' }, progMeterBar);
    const progText = h('p', {});
    const progress = h('div', { class: 'scn-progress' }, progMeter, progText);
    const undoBtn = actBtn('scene.undoRecall', { label: '↶ Undo recall', cls: 'big' });
    const undoText = h('p', { class: 'scn-small' });
    const renameInput = h('input', { class: 'scn-input', type: 'text', maxlength: '40', 'aria-label': 'New name for this saved scene', spellcheck: 'false', autocomplete: 'off' });
    const renameBtn = actBtn('scene.rename', { label: 'Rename', args: () => ({ id: S().selected, name: renameInput.value }) });
    renameInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); renameBtn.b.click(); } });
    const deleteBtn = actBtn('scene.delete', { label: 'Delete this saved scene…', cls: 'danger scn-wide', args: () => ({ id: S().selected }) });
    const mineTools = h('div', { class: 'scn-tools', hidden: true },
      h('h3', {}, 'This saved scene'), h('div', { class: 'scn-row2' }, renameInput, renameBtn.b), deleteBtn.b);
    const detailEmpty = h('p', { class: 'scn-note' }, 'Pick a scene to see what it will change.');
    const detailTop = h('div', { class: 'scn-dtop' }, h('div', { class: 'scn-cover' }, dArt, dImg), h('div', {}, dName, dMeta, dBadge, ui.help('scenes.preview')));
    const diffBox = h('div', { class: 'scn-diffbox' }, diffHead, diffList, sameLine, notesBox);
    // Apply and Undo sit at the top of the panel so they never need scrolling to reach.
    const slRow = setlistAddRow(ctx);   // --- scenes: set list ---
    detail.append(detailEmpty, detailTop, h('div', { class: 'scn-act' }, applyBtn.b, undoBtn.b), slRow.el, progress, diffBox, undoText, dDesc, mineTools,
      h('p', { class: 'scn-small' }, 'Each step (sounds, tempo, key and scale, quantize) is checked by reading it back from the Orba. A whole scene in one go has so far been tried only on the simulated Orba.'));

    let renameFor = null, topSig = '';
    function paintDetail(s, st) {
      const sc = eng.get(s.selected);
      const connected = st.device?.status === 'ready';
      detailEmpty.hidden = !!sc;
      detailTop.hidden = !sc;
      diffBox.hidden = !sc;
      let idle = 'Pick a scene first.';
      if (!sc) { dDesc.hidden = true; topSig = ''; if (applyBtn.lab.textContent !== 'Apply scene') applyBtn.lab.textContent = 'Apply scene'; }
      if (sc) {
        const [bt, bc] = badgeOf(sc, s.lastApplied === sc.id);
        const sig = [sc.id, sc.name, bt, eng.coverFor(sc)].join('|');
        if (sig !== topSig) {
          topSig = sig;
          dName.textContent = sc.name;
          const kind = sc.kind === 'factory' ? 'Factory scene' : `My scene${sc.savedAt ? `, saved ${savedText(sc.savedAt)}` : ''}`;
          dMeta.textContent = `${kind} · ${metaLine(sc)}`;
          dBadge.textContent = bt;
          dBadge.className = `scn-badge ${bc}`;
          const tags = sc.tags?.length ? `  ${sc.tags.map(t => `#${t}`).join(' ')}` : '';
          dDesc.textContent = `${sc.description || ''}${tags}`.trim();
          dDesc.hidden = !dDesc.textContent;
          setCover(dImg, dArt, sc);
        }
        clear(diffList); clear(notesBox);
        sameLine.textContent = '';
        let label = 'Apply scene';
        if (sc.kind === 'factory' && !sc.ready) {
          diffHead.textContent = 'Sounds it needs';
          const miss = sc.missing.map(p => `${PART_NAMES[p]} “${sc.parts[p]?.name || 'unknown'}”`);
          diffList.append(h('li', {}, h('b', {}, 'Not on your Orba: '), miss.join(', '), '.'));
          notesBox.append(h('p', { class: 'scn-note' }, 'The app only loads sounds that are known to be on a stock Orba 2, so this scene stays a preview.'));
          label = 'Cannot apply';
          idle = 'Nothing will be sent for this scene.';
        } else {
          const p = eng.plan(sc.id) || { lines: [], steps: [], same: [], notes: [] };
          diffHead.textContent = connected ? 'Will change' : 'This scene sets';
          if (!p.lines.length) diffList.append(h('li', {}, connected ? 'Nothing. Your Orba already matches this scene.' : 'Nothing to set.'));
          for (const l of p.lines) {
            let body;
            if (!connected && l.label === 'Quantize') body = SCENE_PARTS.filter(x => sc.parts[x]?.quantize != null).map(x => `${PART_NAMES[x]} ${QNAMES[sc.parts[x].quantize]}`).join(', ');
            else if (l.text != null) body = l.text;
            else body = connected ? [l.from, ' → ', h('span', { class: 'to' }, l.to)] : h('span', { class: 'to' }, l.to);
            diffList.append(h('li', {}, h('b', {}, `${l.label}: `), body));
          }
          if (connected && p.same.length) sameLine.textContent = `Already the same: ${p.same.join(', ')}.`;
          for (const n of p.notes) notesBox.append(h('p', { class: 'scn-note warn' }, n));
          if (!connected) idle = 'Connect your Orba 2 to see what will change and to apply it.';
          else if (st.device?.mode !== 'control') idle = `Orba Control disabled: ${st.device?.modeReason || 'control is paused'}.`;
          else if (p.steps.length) idle = 'Nothing is sent until you press Apply scene. Then each step is sent, read back to check it, and shown here.';
          else idle = 'Your Orba already matches this scene.';
        }
        if (applyBtn.lab.textContent !== label) applyBtn.lab.textContent = label;
        mineTools.hidden = sc.kind !== 'mine';
        if (sc.kind === 'mine' && renameFor !== sc.id) { renameFor = sc.id; renameInput.value = sc.name; }
      } else {
        mineTools.hidden = true;
      }
      if (!sc || sc.kind !== 'mine') renameFor = null;

      // Progress line: always present (fixed layout); shows the plan until something runs.
      const pr = s.progress;
      progMeter.style.visibility = pr ? 'visible' : 'hidden';
      progMeterBar.style.width = pr?.n ? `${Math.round((pr.i / pr.n) * 100)}%` : '0%';
      progText.textContent = pr ? (pr.text || '') : idle;
      progText.className = pr?.error ? 'bad' : '';
      const up = eng.undoPreview();
      undoText.textContent = up
        ? `Puts back what you had before “${up.sceneName}”${up.lines.length ? `: ${[...new Set(up.lines.map(l => l.label.toLowerCase()))].join(', ')}` : ' (it already matches)'}.`
        : 'Nothing to undo yet. Each time a scene is applied, the app first keeps a copy of your setup.';
    }

    // ---- paint ----
    function paint() {
      const st = store.get();
      const s = st.scenes || {};
      // My scenes
      const mine = eng.mine();
      const mp = eng.pageInfo('mine');
      mineSlots.forEach((slot, i) => fillSlot(slot, mine[mp.page * mp.size + i], s));
      mineMsg.hidden = mine.length > 0;
      mineGrid.hidden = !mine.length;
      mineCount.textContent = mine.length ? `${plural(mine.length, 'saved scene')} on this computer` : 'Saved on this computer';
      minePage.textContent = `Page ${mp.page + 1} of ${mp.pages}`;
      const d = eng.defaultName();
      if (d !== lastDefault) {
        if (!saveInput.value.trim() || saveInput.value === lastDefault) saveInput.value = d;
        lastDefault = d;
      }
      // Factory scenes
      const all = eng.factory();
      const shown = eng.filtered();
      const fp = eng.pageInfo('factory');
      facSlots.forEach((slot, i) => fillSlot(slot, shown[fp.page * fp.size + i], s));
      const readyN = all.filter(x => x.ready).length;
      facCount.textContent = all.length ? `${readyN} of ${all.length} are ready on your Orba${s.tag ? ` · ${shown.length} tagged #${s.tag}` : ''}` : 'From the song library on this PC';
      facPage.textContent = `Page ${fp.page + 1} of ${fp.pages}`;
      readyChips.set(s.readyOnly !== false);
      paintTags(s);
      const lib = st.library || {};
      let msg = '';
      if (!lib.loaded) msg = 'Reading the song library on this PC…';
      else if (!all.length) msg = ctx.flags?.web ? 'Factory scenes come from the Artiphon song files on a computer, which this page cannot read: the desktop app has them. Your own scenes work here.'
        : 'No songs were found in the Artiphon library on this PC (Public Documents\\Artiphon\\Common\\Songs). Factory scenes come from those song files.';
      else if (!shown.length) msg = 'No factory scenes match this filter. Choose All tags or All factory scenes.';
      facMsg.textContent = msg;
      facMsg.hidden = !msg;

      paintDetail(s, st);
      paintButtons();
      setlistBtn.paint(); slRow.paint(eng.get(s.selected));   // --- scenes: set list ---
    }
    offs.push(store.subscribe(paint, ['scenes', 'library', 'device', 'setlist']));   // setlist: scenes package
    paint();
  }
  return () => { offs.forEach(f => f()); offs = []; };
}
