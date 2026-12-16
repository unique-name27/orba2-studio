// Settings section "Hands-free gestures": what a Bump or a Shake of the Orba does (engines/gestures.js).
// Each choice runs the gestures.set action (app window only); Off is the default. Styles: ../scenes.css.
import { GESTURE_KINDS, GESTURE_ACTIONS, GESTURE_OFF, GESTURE_GAP_MS, cleanGestureMap } from '../engines/gestures.js';

/** Append the section to the Settings view's element. Returns unmount(). */
export function mountGestureSettings(el, ctx) {
  const { ui, store, actions } = ctx;
  const { h } = ui;
  if (!actions.get('gestures.set')) return () => {};
  const map = () => cleanGestureMap(store.get().settings?.gestures);
  const options = [{ label: 'Off', value: GESTURE_OFF }, ...GESTURE_ACTIONS.map(a => ({ label: a.label, value: a.id }))];
  let paint = () => {};
  const rows = GESTURE_KINDS.map(g => {
    const chips = ui.chips({ label: `What ${g.label} does`, value: map()[g.id], options,
      onChange: v => actions.run('gestures.set', { gesture: g.id, action: v }, { source: 'click' }).then(ok => { if (!ok) paint(); }) });
    const row = h('div', { class: 'set-row gx-row' },
      h('div', { class: 'lbl' }, h('b', {}, g.label), h('small', {}, g.how)),
      h('div', { class: 'ctl' }, chips.el));
    return { g, chips, row };
  });
  // Class gx, not sg: the Songs screen's sheet (songs.css) styles .sg (merged 2026-12-08).
  const section = h('div', { class: 'section gx' }, h('h2', {}, 'Hands-free gestures', ui.help('scenes.gestures')),
    h('p', { class: 'set-note gx-note' }, `Let a gesture on the Orba press one button for you. Both are off at first. A gesture counts once, then only again after a pause of ${GESTURE_GAP_MS / 1000} seconds. It never runs while a question is open on the screen, and it can never run anything that erases or asks first.`),
    h('div', { class: 'card set-card' }, ...rows.map(r => r.row)),
    h('p', { class: 'set-note gx-note' }, 'Bump and Shake still play their sound on the Orba, and a loop that is recording records it. Not tried on a real Orba yet: if a gesture fires by itself while you play, set it to Off.'));
  el.append(section);
  paint = () => { const m = map(); for (const r of rows) r.chips.set(m[r.g.id]); };
  const off = store.subscribe(() => paint(), ['settings']);
  paint();
  // Test hook for --screenshot runs only (simulated Orba): Bump on Next in set list, scrolled into view.
  const shot = ctx.flags?.mock ? String(ctx.flags.screenshot || '') : '';
  if (/settings-gestures/.test(shot)) {
    setTimeout(async () => {
      await actions.run('gestures.set', { gesture: 'bump', action: 'scenes.setlistNext' }, { source: 'click' });
      const main = document.getElementById('main');
      if (main) main.scrollTop += section.getBoundingClientRect().top - main.getBoundingClientRect().top - 8;
    }, 900);
  }
  return () => off();
}
