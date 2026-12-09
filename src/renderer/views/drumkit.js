// The drum kit screen (engines/drumkit.js holds the state and the runs): one step per screen, the main button
// always in the same place (bottom right), the other presses in one row at the bottom left. A press that cannot
// run now is hidden and the line above the buttons says why; nothing is greyed out. Every press is an action.
import { h, clear } from '../ui.js';
import { screenModel, FOLDERS, FILES_PER_PAGE } from '../drumkitscreen.js';
import { PAD_COUNT } from '../../core/drumkit.js';


let el = null, ctx = null, off = null;
function button(a, cls = '') {
  const b = h('button', { class: `btn ${cls}`, type: 'button', 'data-action': a.id, 'data-k': `${a.id}:${JSON.stringify(a.args || {})}` }, a.label);
  b.addEventListener('click', () => ctx.actions.run(a.id, a.args || {}, { source: 'click' }));
  return b;
}
function paint() {
  if (!el) return;
  const s = ctx.store.get(), d = s.drumKit || {};
  const focusKey = el.contains(document.activeElement) ? document.activeElement?.dataset?.k : null;
  const eng = ctx.engines.drumkit;
  const m = screenModel(d, { mock: !!ctx.flags?.mock, blocker: k => eng?.blocker?.(k) ?? null });
  const body = h('div', { class: 'dk-body' });
  if (m.body === 'missing') body.append(h('ul', { class: 'dk-list', 'aria-label': 'Not on your Orba' }, ...d.missing.map(n => h('li', {}, n))));
  if (m.body === 'pads') {
    const grid = h('div', { class: 'dk-pads', role: 'group', 'aria-label': 'The 8 pads' });
    for (let k = 0; k < PAD_COUNT; k++) {
      const p = d.pads?.[k];
      const b = button({ id: 'drumkit.pad', label: '', args: { pad: k + 1 } }, `dk-pad${p ? ' mine' : ''}`);
      b.append(h('b', {}, `Pad ${k + 1}`), h('span', {}, p ? p.name : 'Orba sound'));
      b.setAttribute('aria-label', `Pad ${k + 1}: ${p ? `your sound ${p.name}` : 'Orba sound'}`);
      grid.append(b);
    }
    body.append(grid);
  }
  if (m.body === 'files') {
    const row = h('div', { class: 'dk-folders', role: 'group', 'aria-label': 'Folders' });
    for (const f of FOLDERS) {
      const b = button({ id: 'drumkit.folder', label: f.label, args: { key: f.key } }, d.folder === f.key ? 'on' : '');
      b.setAttribute('aria-pressed', String(d.folder === f.key));
      row.append(b);
    }
    body.append(row);
    const pages = Math.max(1, Math.ceil((d.files || []).length / FILES_PER_PAGE));
    const shown = (d.files || []).slice(d.page * FILES_PER_PAGE, (d.page + 1) * FILES_PER_PAGE);
    const list = h('div', { class: 'dk-files', role: 'group', 'aria-label': 'Sound files' });
    for (const f of shown) {
      const b = button({ id: 'drumkit.file', label: '', args: { token: f.token } }, `dk-file${d.chosen === f.token ? ' on' : ''}`);
      b.append(h('b', {}, `${f.name}.${f.ext}`), h('span', {}, [f.where, f.seconds != null ? `${Number(f.seconds).toFixed(1)} s` : ''].filter(Boolean).join(' · ')));
      b.setAttribute('aria-pressed', String(d.chosen === f.token));
      list.append(b);
    }
    body.append(list);
    if (pages > 1) {
      const pg = h('div', { class: 'dk-pager' });
      if (d.page > 0) pg.append(button({ id: 'drumkit.page', label: 'Previous files', args: { dir: -1 } }));
      pg.append(h('span', {}, `Page ${d.page + 1} of ${pages}`));
      if (d.page < pages - 1) pg.append(button({ id: 'drumkit.page', label: 'Next files', args: { dir: 1 } }));
      body.append(pg);
    }
  }
  if (m.body === 'kit') {
    const grid = h('div', { class: 'dk-pads small', 'aria-label': 'Your kit' });
    for (let k = 0; k < PAD_COUNT; k++) {
      const p = d.kit.pads.find(x => x.index === k);
      grid.append(h('div', { class: `dk-pad${p ? ' mine' : ''}` }, h('b', {}, `Pad ${k + 1}`), h('span', {}, p ? p.name : 'Orba sound')));
    }
    body.append(grid);
  }
  const foot = h('div', { class: 'dk-foot' },
    h('div', { class: 'dk-side' }, ...m.side.map(a => button(a))),
    m.main ? button(m.main, 'primary big dk-main') : h('div', { class: 'dk-main dk-why', role: 'note' }, m.why || ''));
  clear(el).append(
    h('div', { class: 'dk-head' }, h('h1', { class: 'h1', id: 'dk-title' }, m.title),
      h('div', { class: 'dk-kick' }, h('span', {}, m.step), ctx.flags?.mock ? h('span', { class: 'mock' }, 'Simulated Orba') : null)),
    h('div', { class: 'dk-text', id: 'dk-text' }, ...m.lines.filter(Boolean).map(t => h('p', {}, t)), m.honest ? h('p', { class: 'dk-honest' }, m.honest) : null),
    body, foot);
  if (focusKey) el.querySelector(`[data-k="${CSS.escape(focusKey)}"]`)?.focus();
}

export default {
  id: 'drumkit', title: 'Drum kit', icon: '◫',
  mount(root, c) {
    ctx = c;
    el = h('div', { class: 'dk', role: 'group', 'aria-labelledby': 'dk-title', 'aria-describedby': 'dk-text' });
    root.append(el);
    off = ctx.store.subscribe(() => paint(), ['drumKit', 'device', 'addSound']);
    paint();
  },
  unmount() { try { off?.(); } catch { /* */ } off = null; el = null; },
};
