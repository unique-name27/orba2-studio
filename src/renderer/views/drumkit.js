// The My drum kit screen (engines/drumkit.js holds the state and the runs; drumkitscreen.js says what each screen
// shows): one step per screen, the main button always in the same place (bottom right), the other presses in one row
// at the bottom left. A press that cannot run now is hidden and the main button's place says why; nothing is greyed
// out. Every press is an action. Esc goes one step back on the pick and kit screens.
import { h, clear } from '../ui.js';
import { screenModel, sourcesFor, padSound } from '../drumkitscreen.js';
import { PAD_COUNT } from '../../core/drumkit.js';

let el = null, ctx = null, offs = [], escOff = null, lastScreen = null, lastSig = null, lastRows = null, wantMain = false;
const secs = s => (Number.isFinite(s) && s > 0 ? `${s < 10 ? s.toFixed(1) : Math.round(s)} s` : '');
function button(a, cls = '') {
  const b = h('button', { class: `btn ${cls}`, type: 'button', 'data-action': a.id, 'data-k': `${a.id}:${JSON.stringify(a.args || {})}` }, a.label);
  b.addEventListener('click', () => ctx.actions.run(a.id, a.args || {}, { source: 'click' }));
  return b;
}
function padGrid(d, { click = false, mark = -1 } = {}) {
  const grid = h('div', { class: 'dk-pads', role: 'group', 'aria-label': 'The 8 drum pads' });
  for (let k = 0; k < PAD_COUNT; k++) {
    const s = padSound(d, k);
    const label = `Pad ${k + 1}: ${s.name}${s.mine ? '' : ', the Orba 2 Drum sound'}${click ? '. Pick its sound' : ''}`;
    const kids = [h('b', {}, `Pad ${k + 1}`), h('span', { class: 'dk-snd' }, s.name), h('span', { class: 'dk-from' }, s.mine ? 'Your pick' : 'Orba 2 Drum')];
    const cls = `dk-pad${s.mine ? ' mine' : ''}${k === mark ? ' mark' : ''}`;
    if (click) {
      const b = button({ id: 'drumkit.pad', label: '', args: { pad: k + 1 } }, cls);
      b.append(...kids);
      b.setAttribute('aria-label', label);
      grid.append(b);
    } else grid.append(h('div', { class: cls, role: 'img', 'aria-label': label }, ...kids));
  }
  return grid;
}
function pickList(d) {
  const row = h('div', { class: 'dk-folders', role: 'radiogroup', 'aria-label': 'Where the sounds come from' });
  for (const s of sourcesFor({ hasOrbaDrums: d.hasOrbaDrums })) {
    const on = d.src === s.key;
    const b = button({ id: 'drumkit.source', label: s.label, args: { key: s.key } }, on ? 'on' : '');
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(on));
    row.append(b);
  }
  const box = h('div', { class: 'dk-list-box', role: 'listbox', 'aria-label': `Sounds for pad ${d.picking + 1}`, 'data-list': `${d.picking}:${d.src}` });
  if (d.loading) box.append(h('p', { class: 'dk-note' }, 'Reading the list…'));
  else if (!d.rows?.length) box.append(h('p', { class: 'dk-note' }, d.listNote || 'Nothing here.'));
  (d.rows || []).forEach((r, i) => {
    const on = i === d.sel;
    const b = h('button', { type: 'button', class: `dk-row${on ? ' on' : ''}`, role: 'option', 'data-k': `row${i}`, 'aria-selected': String(on) },
      h('span', { class: 'dk-name' }, r.name), h('span', { class: 'dk-meta' }, [r.where, secs(r.seconds)].filter(Boolean).join(' · ')));
    b.addEventListener('click', () => ctx.actions.run('drumkit.select', { index: i }, { source: 'click' }));
    b.addEventListener('dblclick', () => ctx.actions.run('drumkit.hear', {}, { source: 'click' }));
    box.append(b);
  });
  return [row, box];
}
// Each screen's "?" button (ui.help), last in its title.
const screenHelp = sc => (sc === 'pick' ? ctx.ui.help('drumkit.pick') : sc === 'kit' ? ctx.ui.help('drumkit.kit')
  : sc === 'busy' ? ctx.ui.help('drumkit.busy') : sc === 'done' ? ctx.ui.help('drumkit.done') : ctx.ui.help('drumkit.screen'));
function paint() {
  if (!el) return;
  const s = ctx.store.get(), d = s.drumKit || {};
  const eng = ctx.engines.drumkit;
  const m = screenModel(d, {
    blocker: (k, o) => eng?.blocker?.(k, o) ?? null, drumName: s.device?.state?.drumName || '', hasOrbaDrums: !!d.hasOrbaDrums,
    pcPads: !!d.pcPads, pcPadsKnown: !!d.pcPadsKnown, kit: eng?.kitState?.() ?? null,
  });
  // Device and My sounds changes repaint only when what the screen shows changed (as the Pads screen does), so a
  // battery read or a part change never rebuilds the list under the mouse.
  const sig = JSON.stringify([m, d.picking, d.src, d.sel, d.loading, d.listNote, d.hasOrbaDrums, (d.picks || []).map(p => p?.name ?? null)]);
  if (sig === lastSig && d.rows === lastRows) return;
  lastSig = sig; lastRows = d.rows;
  const hadFocus = el.contains(document.activeElement);
  const focusKey = hadFocus ? document.activeElement?.dataset?.k : null;
  const oldBox = el.querySelector('.dk-list-box');
  const turned = lastScreen !== null && lastScreen !== `${m.screen}:${d.picking}`;
  // The same list as before (same pad and place): it keeps where it was scrolled to.
  const keepTop = oldBox && !turned && oldBox.dataset.list === `${d.picking}:${d.src}` ? oldBox.scrollTop : null;
  const body = h('div', { class: `dk-body${m.body === 'list' ? ' dk-body-list' : ''}` });
  if (m.body === 'pads' || m.body === 'kit') body.append(padGrid(d, { click: m.clickPads }));
  if (m.body === 'list') body.append(...pickList(d));
  const foot = h('div', { class: 'dk-foot' },
    h('div', { class: 'dk-side' }, ...m.side.map(a => button(a, 'big'))),
    m.main ? button(m.main, 'primary big dk-main') : h('div', { class: 'dk-main dk-why', role: 'note' }, m.why || ''));
  clear(el).append(
    h('div', { class: 'dk-head' }, h('h1', { class: 'h1' }, h('span', { id: 'dk-title' }, m.title), screenHelp(m.screen)),   // the frame is named by the words, not the ?
      ctx.flags?.mock ? h('div', { class: 'dk-kick' }, h('span', { class: 'mock' }, 'Simulated Orba')) : null),
    h('div', { class: 'dk-text', id: 'dk-text', 'aria-live': m.screen === 'busy' ? 'polite' : null }, ...m.lines.filter(Boolean).map(t => h('p', {}, t)), m.honest ? h('p', { class: 'dk-honest' }, m.honest) : null),
    body, foot);
  escOff?.(); escOff = null;
  if (m.screen === 'pick' || m.screen === 'kit') escOff = ctx.ui.pushEscape?.(() => ctx.actions.run('drumkit.back', {}, { source: 'click' })) || null;
  lastScreen = `${m.screen}:${d.picking}`;
  const box = el.querySelector('.dk-list-box');
  if (box && keepTop != null) box.scrollTop = keepTop;
  // A new screen or pad: the focus goes to the main button once it is there (a pick screen first reads its list),
  // else to the first press, never to the words in the main button's place. A focused press that went away
  // (Use while the pick is kept) leaves the focus on the screen's frame, where Enter presses the main button.
  if (turned) wantMain = true;
  const main = el.querySelector('button.dk-main');
  const settled = !(m.screen === 'pick' && (d.loading || d.busyPick));
  const keep = focusKey && !turned ? el.querySelector(`[data-k="${CSS.escape(focusKey)}"]`) : null;
  if (wantMain && (main || settled)) { wantMain = false; (main || el.querySelector('button:not(.help-q)') || el).focus({ preventScroll: true }); }
  else if (keep) keep.focus({ preventScroll: keepTop != null });
  else if (hadFocus || wantMain) el.focus({ preventScroll: true });
  if (m.body === 'list' && d.sel >= 0 && keepTop == null) el.querySelector(`[data-k="row${d.sel}"]`)?.scrollIntoView?.({ block: 'nearest' });
}
const mainButton = () => el?.querySelector('button.dk-main') || null;

export default {
  id: 'drumkit', title: 'My drum kit', icon: '◫',
  mount(root, c) {
    ctx = c;
    lastScreen = null; lastSig = null; lastRows = null; wantMain = false;
    el = h('div', { class: 'dk', tabindex: '-1', role: 'group', 'aria-labelledby': 'dk-title', 'aria-describedby': 'dk-text' });
    // Enter on the screen's frame presses the main button (as My sounds does); never while a question is open.
    el.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target !== el || ctx.ui.confirmOpen?.()) return;
      e.preventDefault();
      mainButton()?.click();
    });
    root.append(el);
    offs = [ctx.store.subscribe(() => paint(), ['drumKit', 'device', 'addSound']),
      // A question whose opener is gone gives the focus to the main button, else to the frame.
      ctx.ui.setFocusFallback?.(() => mainButton() || el) || null];
    paint();
  },
  unmount() { for (const off of offs) { try { off?.(); } catch { /* */ } } offs = []; escOff?.(); escOff = null; el = null; },
};
