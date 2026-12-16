// The set list on the Scenes screen (styles in ../scenes.css). One step at a time, with one big main button in
// a fixed place (bottom right):
//   play    - the scenes in show order, Now and Next, and the main button Next in set list ("3 of 5: <name>").
//   arrange - pick a scene in the list, move it up or down or take it out; the main button is Done.
// All scenes (the normal Scenes screen) gets a button to open the set list (setlistOpenButton) and, in the
// scene preview, Add to the set list (setlistAddRow). Every press runs an action from the set list engine.
// A control that cannot be used is hidden and the screen says why; nothing is greyed out. The buttons here
// carry no data-action, so app.js never dims them.
import { prettyKey } from '../input.js';
import { GESTURE_KINDS, cleanGestureMap } from '../engines/gestures.js';
import { playWindow } from '../engines/setlist.js';

const viewOf = s => (s.setlist?.view === 'arrange' ? 'arrange' : 'play');

/** A plain button that runs an action (the label may be nodes). rec.set(label) changes it only when it differs. */
function makeButton(ctx, id, { label, cls = '', args = () => ({}), aria = null, key = true } = {}) {
  const { h } = ctx.ui;
  const lab = h('span', { class: 'sl-lab' });
  const kb = h('span', { class: 'kb' });
  const b = h('button', { class: `btn ${cls}`, type: 'button' }, lab, kb);
  const rec = { b, id, text: null,
    set(text) { if (text === rec.text) return; rec.text = text; ctx.ui.clear(lab).append(...[].concat(text)); },
    keyHint() { const k = key ? [].concat(ctx.keymap?.()[id] ?? [])[0] : null; const t = k ? prettyKey(k) : ''; if (kb.textContent !== t) kb.textContent = t; },
  };
  rec.set(label ?? ctx.actions.get(id)?.label ?? id);
  rec.keyHint();
  if (aria) b.setAttribute('aria-label', aria);
  b.addEventListener('click', () => ctx.actions.run(id, args(), { source: 'click' }));
  return rec;
}

/** Mount the set list frame into el. Returns unmount(). */
export function mountSetlistFrame(el, ctx) {
  const { ui, store } = ctx;
  const { h, clear } = ui;
  const eng = ctx.engines.setlist;
  if (!eng) { el.append(h('h1', { class: 'h1' }, 'Set list', ui.help('scenes.setlist')), h('div', { class: 'empty' }, 'The set list did not start. See Diagnostics.')); return () => {}; }
  const offs = [];

  const titleText = h('span', {}, 'Set list');   // the title's words, so the "?" beside them stays when they change
  const title = h('h1', { class: 'h1' }, titleText, ui.help('scenes.setlist'));
  const kick = h('p', { class: 'sl-kick' });
  const back = makeButton(ctx, 'scenes.setlistBrowse', { label: 'All scenes', cls: 'sl-back', key: false });
  const listHead = h('div', { class: 'sl-listhead' });
  const rows = h('ol', { class: 'sl-rows', 'aria-label': 'Set list in show order' });
  const emptyBox = h('div', { class: 'empty sl-empty', hidden: true },
    'Your set list is empty. Open All scenes, pick a scene, then press Add to the set list. Add as many as you like, in show order.');

  // side column: what is on now, the step's buttons, then the main button at the bottom
  const nowK = h('span', { class: 'k' });
  const nowB = h('b', {});
  const nowP = h('p', {});
  const nowBox = h('div', { class: 'sl-now', role: 'status', 'aria-live': 'polite' }, nowK, nowB, nowP);
  const prev = makeButton(ctx, 'scenes.setlistPrev', { label: '◀ Previous' });
  const restart = makeButton(ctx, 'scenes.setlistRestart', { label: 'Start again', key: false });
  const change = makeButton(ctx, 'scenes.setlistArrange', { label: 'Change the set list', key: false });
  const up = makeButton(ctx, 'scenes.setlistUp', { label: '▲ Move up', key: false });
  const down = makeButton(ctx, 'scenes.setlistDown', { label: '▼ Move down', key: false });
  const out = makeButton(ctx, 'scenes.setlistRemove', { label: 'Take it out of the set list', key: false });
  const earlier = makeButton(ctx, 'scenes.setlistPage.prev', { label: '◀ Earlier', aria: 'Set list: previous page', key: false });
  const later = makeButton(ctx, 'scenes.setlistPage.next', { label: 'Later ▶', aria: 'Set list: next page', key: false });
  const playBox = h('div', { class: 'sl-group' }, h('div', { class: 'sl-pair' }, prev.b, restart.b), change.b);
  const arrangeBox = h('div', { class: 'sl-group' }, h('div', { class: 'sl-pair' }, up.b, down.b), out.b);
  const pager = h('div', { class: 'sl-pair sl-pager' }, earlier.b, later.b);
  const small = h('p', { class: 'sl-small' });
  const nextMain = makeButton(ctx, 'scenes.setlistNext', { cls: 'sl-main' });
  const doneMain = makeButton(ctx, 'scenes.setlistShow', { label: 'Done', cls: 'sl-main', key: false });
  const addMain = makeButton(ctx, 'scenes.setlistBrowse', { label: 'Pick scenes to add', cls: 'sl-main', key: false });
  const mainWhy = h('div', { class: 'sl-why', role: 'note' });
  const side = h('aside', { class: 'sl-side', 'aria-label': 'Set list controls' },
    nowBox, playBox, arrangeBox, small, h('div', { class: 'sl-spacer' }), nextMain.b, doneMain.b, addMain.b, mainWhy);

  const frame = h('div', { class: 'sl' },
    h('div', { class: 'sl-head' }, h('div', { class: 'sl-titles' }, title, kick), back.b),
    h('div', { class: 'sl-body' }, h('section', { class: 'sl-list', 'aria-label': 'Show order' }, listHead, rows, emptyBox, pager), side));
  el.append(frame);

  // ---- rows: play shows li rows, arrange shows 64 px buttons (fixed count, updated in place) ----
  const playSlots = Array.from({ length: eng.PLAY_ROWS }, () => {
    const num = h('span', { class: 'sl-num' }), name = h('span', { class: 'sl-name' }), tag = h('span', { class: 'sl-tag' });
    return { li: h('li', { class: 'sl-row' }, num, name, tag), num, name, tag };
  });
  const arrSlots = Array.from({ length: eng.ARRANGE_PAGE }, () => {
    const num = h('span', { class: 'sl-num' }), name = h('span', { class: 'sl-name' }), tag = h('span', { class: 'sl-tag' });
    const b = h('button', { class: 'sl-row sl-pickrow', type: 'button', 'aria-pressed': 'false' }, num, name, tag);
    const li = h('li', {}, b);
    const slot = { li, b, num, name, tag, id: null };
    b.addEventListener('click', () => { if (slot.id) ctx.actions.run('scenes.setlistPick', { id: slot.id }, { source: 'click' }); });
    return slot;
  });
  let rowMode = null;
  const fillRow = (slot, e, tagText, cls) => {
    slot.num.textContent = String(e.pos);
    slot.name.textContent = e.name;
    slot.tag.textContent = tagText;
    slot.tag.hidden = !tagText;
    (slot.b || slot.li).className = `sl-row${slot.b ? ' sl-pickrow' : ''}${cls ? ` ${cls}` : ''}`;
  };

  const gone = (rec, off) => rec.b.classList.toggle('sl-gone', !!off);
  let lastFocus = null;
  frame.addEventListener('focusin', e => { lastFocus = e.target; });

  function paint() {
    const st = store.get();
    const s = st.setlist || {};
    const view = viewOf(st);
    const ids = eng.ids();
    const n = ids.length;
    const p = eng.place();
    const t = eng.nextTarget();   // Next passes over scenes that are not ready
    const d = st.device || {};
    const busy = !!st.scenes?.busy;
    frame.dataset.step = view;
    const focusWas = document.activeElement;

    titleText.textContent = view === 'arrange' ? 'Change the set list' : 'Set list';
    kick.textContent = view === 'arrange'
      ? 'Pick a scene in the list, then move it or take it out. To add one, open All scenes.'
      : n ? `${n} scene${n === 1 ? '' : 's'} in show order, saved on this computer. Next in set list applies the next one.` : 'Your scenes in show order, for a show or a practice.';

    // the list
    emptyBox.hidden = n > 0;
    rows.hidden = n === 0;
    if (rowMode !== view) { rowMode = view; clear(rows).append(...(view === 'arrange' ? arrSlots : playSlots).map(x => x.li)); }
    if (view === 'arrange') {
      const pg = eng.page(), pages = eng.pages(), size = eng.ARRANGE_PAGE;
      listHead.textContent = n ? `Show order · page ${pg + 1} of ${pages}` : 'Show order';
      arrSlots.forEach((slot, k) => {
        const i = pg * size + k, id = ids[i];
        slot.li.hidden = !id;
        slot.id = id || null;
        if (!id) return;
        const e = eng.entry(id, i);
        const on = s.pick === id;
        fillRow(slot, e, e.usable ? (e.kind === 'mine' ? 'My scene' : 'Factory') : 'Not ready', `${on ? 'picked' : ''}${e.usable ? '' : ' warn'}`);
        slot.b.setAttribute('aria-pressed', String(on));
        slot.b.setAttribute('aria-label', `${e.pos} of ${n}: ${e.name}${e.usable ? '' : `. ${e.why}`}${on ? '. Picked' : ''}`);
      });
    } else {
      const w = playWindow(n, p.now, eng.PLAY_ROWS);
      listHead.textContent = n ? (w.from > 0 || w.to < n ? `Show order · ${w.from + 1} to ${w.to} of ${n}` : 'Show order') : 'Show order';
      playSlots.forEach((slot, k) => {
        const i = w.from + k, id = ids[i];
        slot.li.hidden = !id || i >= w.to;
        if (slot.li.hidden) return;
        const e = eng.entry(id, i);
        const isNow = i === p.now, isNext = i === t.i && !busy;
        const tag = isNow ? 'Now' : isNext ? 'Next' : e.usable ? '' : 'Not ready';
        fillRow(slot, e, tag, `${isNow ? 'now' : isNext ? 'next' : ''}${e.usable ? '' : ' warn'}`);
        slot.li.setAttribute('aria-label', `${e.pos} of ${n}: ${e.name}${isNow ? ', on now' : isNext ? ', next' : ''}${e.usable ? '' : `. ${e.why}`}`);
      });
    }

    // what is on now / what is picked
    const connected = d.status === 'ready', control = connected && d.mode === 'control';
    let why = '';
    if (view === 'arrange') {
      const id = eng.ids().includes(s.pick) ? s.pick : null;
      const e = id ? eng.entry(id) : null;
      nowK.textContent = e ? 'Picked' : 'Nothing picked';
      nowB.textContent = e ? `${e.pos} of ${n} · ${e.name}` : n ? 'Pick a scene in the list' : 'The set list is empty';
      nowP.textContent = e ? (e.usable ? 'Moving it or taking it out sends nothing to your Orba. It stays in All scenes.' : e.why) : '';
      gone(up, !e || e.i === 0);
      gone(down, !e || e.i === n - 1);
      out.b.hidden = !e;
      const pg = eng.page(), pages = eng.pages();
      pager.hidden = pages < 2;
      gone(earlier, pg === 0);
      gone(later, pg >= pages - 1);
      small.textContent = '';
    } else {
      const prog = st.scenes?.progress;
      if (!n) { nowK.textContent = 'Set list'; nowB.textContent = 'No scenes yet'; nowP.textContent = ''; }
      else if (p.now < 0) { nowK.textContent = 'Not started'; nowB.textContent = `Next applies 1 of ${n}`; nowP.textContent = 'Nothing has been applied from the set list yet.'; }
      else {
        const e = eng.entry(ids[p.now], p.now);
        nowK.textContent = 'Now';
        nowB.textContent = `${e.pos} of ${n} · ${e.name}`;
        nowP.textContent = busy && prog?.text ? prog.text : 'To go back, use Undo recall on All scenes.';
      }
      if (busy && prog?.text && p.now < 0) nowP.textContent = prog.text;
      nowP.classList.toggle('bad', !!prog?.error);
      gone(prev, !(control && p.now > 0));
      gone(restart, p.now < 0);
      change.b.hidden = n === 0;
      if (n && !connected) why = 'Connect your Orba 2 to apply the set list. You can still change the order.';
      else if (n && !control) why = `Orba Control disabled: ${d.modeReason || 'control is paused'}. The set list waits until control is on.`;
      else if (n && t.i < 0) why = 'None of the scenes in the set list can be applied now: they are marked Not ready. Change the set list, or add scenes that are ready.';
      const m = cleanGestureMap(st.settings?.gestures);
      const by = GESTURE_KINDS.filter(g => m[g.id] === 'scenes.setlistNext').map(g => g.label);
      small.textContent = by.length ? `Hands-free: ${by.join(' or ')} presses Next, and so does the Looper Remote.` : 'Hands-free: the Looper Remote has this button too.';
    }
    if (view !== 'arrange') pager.hidden = true;
    playBox.hidden = view !== 'play';
    arrangeBox.hidden = view !== 'arrange';
    small.hidden = !small.textContent;

    // the main button (one at a time, same place); a press that cannot run is hidden and the box says why
    const showNext = view === 'play' && n > 0 && !why;
    nextMain.b.hidden = !showNext;
    doneMain.b.hidden = view !== 'arrange';
    addMain.b.hidden = !(view === 'play' && n === 0);
    mainWhy.hidden = !(view === 'play' && n > 0 && why);
    mainWhy.textContent = why;
    if (showNext) {
      const e = eng.entry(ids[t.i], t.i);
      const sub = busy ? 'Applying…' : `${e.pos} of ${n}: ${e.name}${t.wrapped ? ' (starts again)' : ''}`;
      nextMain.set([h('b', {}, 'Next in set list'), h('small', {}, sub)]);
      nextMain.b.setAttribute('aria-label', `Next in set list: ${sub}`);
      nextMain.keyHint();
    }
    prev.keyHint();

    // A press that hid the focused button: the focus goes to the step's main button (never to the page body).
    const lost = (focusWas && frame.contains(focusWas) && !isVisible(focusWas)) || (document.activeElement === document.body && lastFocus && frame.contains(lastFocus) && !isVisible(lastFocus));
    if (lost) {
      const to = [nextMain.b, doneMain.b, addMain.b, back.b].find(isVisible);
      try { to?.focus({ preventScroll: true }); } catch { /* gone */ }
    }
  }
  offs.push(store.subscribe(paint, ['setlist', 'scenes', 'library', 'device', 'settings']));
  paint();
  // Opened from All scenes: the main button takes the focus, so Enter or Space presses it.
  const first = [nextMain.b, doneMain.b, addMain.b, back.b].find(isVisible);
  if (el.contains(document.activeElement) || document.activeElement === document.body) { try { first?.focus({ preventScroll: true }); } catch { /* gone */ } }
  // Screenshot runs only (simulated Orba): log whether the step fits without scrolling.
  if (ctx.flags?.mock && ctx.flags?.screenshot) {
    const t = setTimeout(() => {
      const main = document.getElementById('main'), side = frame.querySelector('.sl-side'), list = frame.querySelector('.sl-list');
      const over = x => (x ? x.scrollHeight - x.clientHeight : 0);
      if (/bottom/.test(String(ctx.flags.screenshot)) && main) main.scrollTop = main.scrollHeight;   // see the end of a narrow step
      console.log('[shot-hook] set list fit', JSON.stringify({ step: frame.dataset.step, main: over(main), side: over(side), list: over(list), w: main?.clientWidth, h: main?.clientHeight }));
    }, 2500);
    offs.push(() => clearTimeout(t));
  }
  return () => { offs.forEach(f => f()); };
}

function isVisible(b) {
  if (!b || !b.isConnected) return false;
  for (let x = b; x && x.nodeType === 1; x = x.parentNode) if (x.hidden || x.classList?.contains('sl-gone')) return false;
  return true;
}

/** All scenes' header button: opens the set list (play step). -> { el, paint() } */
export function setlistOpenButton(ctx) {
  const rec = makeButton(ctx, 'scenes.setlistShow', { cls: 'sl-open', key: false });
  return {
    el: rec.b,
    paint() {
      const n = ctx.engines.setlist?.ids().length || 0;
      rec.set(n ? `Set list (${n}) ▶` : 'Make a set list ▶');
      rec.b.setAttribute('aria-label', n ? `Open the set list: ${n} scene${n === 1 ? '' : 's'} in show order` : 'Make a set list');
    },
  };
}

/** The scene preview's set list row: Add to the set list, or where it is with Take it out. -> { el, paint(sc) } */
export function setlistAddRow(ctx) {
  const { h } = ctx.ui;
  const add = makeButton(ctx, 'scenes.setlistAdd', { label: '+ Add to the set list', args: () => ({ id: ctx.store.get().scenes?.selected }), key: false });
  const outBtn = makeButton(ctx, 'scenes.setlistRemove', { label: 'Take it out of the set list', args: () => ({ id: ctx.store.get().scenes?.selected }), key: false });
  const line = h('p', {});
  const el = h('div', { class: 'sl-addrow' }, add.b, outBtn.b, line);
  // Screenshot runs only (simulated Orba): bring the row into view once it offers Add.
  let shotDone = !(ctx.flags?.mock && /scenes-browse/.test(String(ctx.flags?.screenshot || '')));
  return {
    el,
    paint(sc) {
      const eng = ctx.engines.setlist;
      el.hidden = !sc || !eng;
      if (!sc || !eng) return;
      const ids = eng.ids();
      const at = ids.indexOf(sc.id);
      const canGo = sc.kind !== 'factory' || sc.ready;
      add.b.hidden = at >= 0 || !canGo;
      outBtn.b.hidden = at < 0;
      line.textContent = at >= 0 ? `In the set list, as ${at + 1} of ${ids.length}.`
        : canGo ? '' : 'Only scenes that are ready on your Orba can go in the set list.';
      line.hidden = !line.textContent;
      if (!shotDone && !add.b.hidden) { shotDone = true; setTimeout(() => { try { el.scrollIntoView({ block: 'center' }); } catch { /* gone */ } }, 400); }
    },
  };
}
