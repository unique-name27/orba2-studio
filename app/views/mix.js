// Mix screen: four channel strips (Drum, Bass, Chord, Lead) with volume, reverb and delay as
// 0-100 %, mute / solo / Mix Lock / reset, plus the read-only master volume.
// All logic (coalescing, stash, solo, Mix Lock) lives in engines/mix.js; this file only paints
// and runs actions, so every control here can also be run by keys, the Remote, the pipe or the CLI.
import { PART_NAMES } from '../../core/registers.js';

const STYLE_ID = 'mix-view-css';
const CSS = `
.mx-top { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: var(--gap); align-items: center; margin: 0 0 20px; }
.mx-top .sub { margin: 0; }
.mx-master { display: grid; grid-template-columns: auto auto; gap: 16px; align-items: center; padding: 10px 14px; }
.mx-master .k { color: var(--text-3); font-size: 12px; text-transform: uppercase; letter-spacing: .6px; }
.mx-master .v { font: 600 24px/1.2 var(--font-display); }
.mx-master .note { font-size: 13px; color: var(--text-2); }
.mx-strips { display: grid; gap: var(--gap); grid-template-columns: repeat(4, minmax(0, 1fr)); }
@media (max-width: 1309px) { .mx-strips { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 781px) { .mx-strips { grid-template-columns: minmax(0, 1fr); } .mx-top { grid-template-columns: minmax(0, 1fr); } }
.mx-strip { min-width: 0; padding: 14px; border-top: 6px solid var(--part); display: flex; flex-direction: column; gap: 10px; }
.mx-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px 8px; }
.mx-part { font: 600 14px var(--font); color: var(--part); text-transform: uppercase; letter-spacing: .8px; }
.mx-badges { display: flex; gap: 6px; height: 24px; overflow: hidden; justify-content: flex-end; }
.mx-badge { font: 700 11px/14px var(--font); letter-spacing: .6px; text-transform: uppercase; padding: 4px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--text-2); white-space: nowrap; }
.mx-badge.muted { border-color: var(--danger); color: var(--danger); }
.mx-badge.solo { border-color: var(--accent); color: var(--accent); }
.mx-badge.lock { border-color: var(--part); color: var(--part); }
.mx-sound { grid-column: 1 / -1; font: 600 19px var(--font-display); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mx-info { font-size: 13px; line-height: 18px; height: 36px; overflow: hidden; color: var(--text-2); }
.mx-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.mx-pair .btn { min-width: 0; width: 100%; padding: 0 8px; }
.mx-pair .btn.on { background: color-mix(in srgb, var(--part) 22%, var(--panel)); border-color: var(--part); box-shadow: inset 0 0 0 2px var(--part); }
.mx-param { display: flex; flex-direction: column; gap: 6px; padding-top: 10px; border-top: 1px solid var(--line); }
.mx-param .stepper { display: grid; width: 100%; grid-template-columns: var(--target) minmax(0, 1fr) var(--target); }
.mx-param .stepper .val { padding: 0 6px; text-align: center; line-height: 1.15; }
.mx-param .stepper .val small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.mx-quick { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.mx-quick .chip { min-height: var(--target); min-width: 0; padding: 0 4px; border-radius: var(--radius-sm); }
.mx-quick .chip.on { background: var(--part); border-color: var(--part); color: #14121a; }
.mx-quick .chip[aria-disabled="true"], .mx-param .stepper button[aria-disabled="true"] { opacity: .45; cursor: not-allowed; }
.mx-foot { margin-top: 18px; color: var(--text-2); font-size: 14px; }
.mx-foot p { margin: 0 0 6px; }
`;
const LABEL = { volume: 'Volume', reverb: 'Reverb', delay: 'Delay' };

let offs = [];
let flushQueued = false;
export default {
  id: 'mix', title: 'Mix', icon: '☰',
  mount(el, ctx) {
    const { ui, store, actions, engines } = ctx;
    const { h } = ui;
    const mix = engines.mix;
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    const N = p => PART_NAMES[p];
    const click = (id, args = {}) => actions.run(id, args, { source: 'click' });
    // Buttons are marked aria-disabled (never disabled, so focus never jumps); clicks on them are ignored.
    const off = b => b.getAttribute('aria-disabled') === 'true';

    if (!mix?.PARTS) {
      el.append(h('h1', { class: 'h1' }, 'Mix', ui.help('mix.screen')), h('div', { class: 'empty' }, 'The mix engine did not load, so the mixer is not available right now. The Orba’s own controls still work.'));
      return;
    }

    // A button whose action changes with the state (Mute ⇄ Unmute). Clicks closer together than
    // the burst guard are ignored per button, so a double click cannot mute and unmute again.
    const swapButton = () => {
      const text = h('span', {}, '');
      const b = h('button', { class: 'btn', type: 'button' }, text);
      let last = -1e9;
      b.addEventListener('click', () => {
        const now = performance.now();
        if (off(b) || now - last < (ctx.settings.get().burstMs ?? 350)) return;
        last = now;
        if (b.dataset.action) click(b.dataset.action);
      });
      return {
        el: b,
        set(id, label, aria, on) {
          if (b.dataset.action !== id) b.dataset.action = id;
          if (text.textContent !== label) text.textContent = label;
          b.setAttribute('aria-label', aria);
          b.title = aria;
          b.classList.toggle('on', !!on);
        },
      };
    };

    // ---- top: title, solo off, master volume ----
    const masterV = h('div', { class: 'v' }, '—');
    el.append(h('div', { class: 'mx-top' },
      h('div', {},
        h('h1', { class: 'h1' }, 'Mix', ui.help('mix.screen')),
        h('p', { class: 'sub' }, 'Volume, reverb and delay for each part, shown as 0–100%. Every change is checked on the Orba, and U undoes it.')),
      ui.actionButton('mix.unsolo', { label: 'Solo off', cls: 'big', title: 'Solo off: bring all parts back' }),
      h('div', { class: 'card mx-master', role: 'group', 'aria-label': 'Master volume (read-only)' },
        h('div', {}, h('div', { class: 'k' }, 'Master volume · read-only', ui.help('mix.master')), masterV, h('div', { class: 'note' }, 'Set it on the Orba itself.')),
        ui.actionButton('mix.readMaster', { label: 'Read again', title: 'Read the master volume from the Orba again' }))));

    // ---- channel strips ----
    const strips = {};
    const grid = h('div', { class: 'mx-strips' });
    for (const p of mix.PARTS) {
      const badges = h('div', { class: 'mx-badges', 'aria-hidden': 'true' });
      const sound = h('div', { class: 'mx-sound' }, '—');
      const info = h('div', { class: 'mx-info', 'aria-live': 'off' }, '');
      const mute = swapButton(), solo = swapButton(), lock = swapButton();
      const reset = ui.actionButton(`mix.reset.${p}`, { label: 'Reset', title: `Reset ${N(p)} volume, reverb and delay to the original levels` });
      reset.setAttribute('aria-label', `Reset ${N(p)} levels to the original`);
      const params = {};
      const blocks = mix.PARAMS.map(k => {
        const main = h('span', {}, '—');
        const sub = h('small', {}, LABEL[k]);
        const minus = h('button', { type: 'button', 'data-action': `mix.${k}Down.${p}`, 'aria-label': `${N(p)} ${k} down 5%` }, '−');
        const plus = h('button', { type: 'button', 'data-action': `mix.${k}Up.${p}`, 'aria-label': `${N(p)} ${k} up 5%` }, '+');
        minus.addEventListener('click', () => { if (!off(minus)) click(minus.dataset.action); });
        plus.addEventListener('click', () => { if (!off(plus)) click(plus.dataset.action); });
        const stepper = h('div', { class: 'stepper', role: 'group', 'aria-label': `${N(p)} ${k}` }, minus, h('div', { class: 'val' }, main, sub), plus);
        const quick = h('div', { class: 'mx-quick', role: 'radiogroup', 'aria-label': `${N(p)} ${k} quick levels` });
        const chips = mix.QUICK.map(pct => {
          const c = h('button', { class: 'chip', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-action': 'mix.set', 'aria-label': `${N(p)} ${k} ${pct}%` }, `${pct}%`);
          c.addEventListener('click', () => { if (!off(c)) click('mix.set', { part: p, param: k, pct }); });
          quick.append(c);
          return [pct, c];
        });
        params[k] = { main, sub, minus, plus, chips };
        return h('div', { class: 'mx-param' }, stepper, quick);
      });
      const strip = h('section', { class: `card mx-strip part-${p}`, 'aria-label': `${N(p)} channel` },
        h('div', { class: 'mx-head' }, h('div', { class: 'mx-part' }, N(p), ui.help('mix.part')), badges, sound),
        info,
        h('div', { class: 'mx-pair' }, mute.el, solo.el),
        h('div', { class: 'mx-pair' }, lock.el, reset),
        ...blocks);
      strips[p] = { badges, sound, info, mute, solo, lock, params, badgeKey: '' };
      grid.append(strip);
    }
    el.append(grid);

    el.append(h('div', { class: 'mx-foot' },
      h('p', {}, 'Mute sets the part’s volume to 0 and remembers the level; Unmute puts it back. Solo mutes the other three parts. Mix Lock keeps a part’s levels when you change its sound. Reset goes back to the levels the Orba had when this app first connected to it.'),
      h('p', {}, 'Pan is hidden for now. It will be added after it has been tested on the Orba itself.'),
      h('p', {}, 'Master volume is shown but never changed by the app. Use the Orba’s own volume buttons, then press Read again. Its 0–100 range is not confirmed yet.'),
      h('p', {}, 'Tested on the hardware so far: reverb changes. Volume, delay, mute (volume 0) and Mix Lock use the same kind of setting but have not been checked on a real Orba yet.')));

    // ---- paint ----
    const paint = () => {
      const s = store.get(), ds = s.device.state;
      const ok = s.device.status === 'ready';
      const soloSt = mix.solo();
      for (const p of mix.PARTS) {
        const r = strips[p];
        const muted = mix.isMuted(p), locked = mix.isLocked(p), soloMe = soloSt?.part === p;
        const paused = (muted || locked) && !!mix.holdPaused?.(p);
        const volPct = mix.toPct(mix.shown(p, 'volume'));
        r.sound.textContent = ok ? (ds[`${p}Name`] || '—') : '—';

        const bk = `${soloMe}|${muted}|${locked}|${paused}`;
        if (bk !== r.badgeKey) {
          r.badgeKey = bk;
          ui.clear(r.badges).append(...[
            soloMe && h('span', { class: 'mx-badge solo' }, 'Solo'),
            muted && h('span', { class: 'mx-badge muted' }, 'Muted'),
            locked && h('span', { class: 'mx-badge lock' }, paused ? 'Lock paused' : 'Mix Lock'),
            !locked && paused && h('span', { class: 'mx-badge muted' }, 'Not held'),
          ].filter(Boolean));
        }

        const back = volPct == null ? '' : ` at ${volPct}%`;
        let info = '';
        if (!ok) info = muted ? `Muted. Unmute brings it back${back}.` : '';
        else if (paused && locked) info = 'Mix Lock paused: the Orba kept changing these levels back. Lock again tries once more.';
        else if (paused) info = 'The Orba kept changing the volume back, so the mute is not held. Unmute, then Mute, to retry.';
        else if (soloMe && muted) info = 'On solo, but muted too. Unmute to hear it.';
        else if (soloMe) info = 'On solo: the other parts are muted. Solo off brings them back.';
        else if (muted && mix.soloMuted(p)) info = `Muted by the ${N(soloSt.part)} solo. Solo off brings it back${back}.`;
        else if (muted && mix.restored(p)) info = `Was muted when you closed the app. Unmute brings it back${back}.`;
        else if (muted) info = `Muted. Unmute brings it back${back}.`;
        else if (locked) info = 'Mix Lock on: these levels come back when the sound changes.';
        else info = 'Not muted.';
        if (r.info.textContent !== info) r.info.textContent = info;

        r.mute.set(muted ? `mix.unmute.${p}` : `mix.mute.${p}`, muted ? 'Unmute' : 'Mute', `${muted ? 'Unmute' : 'Mute'} ${N(p)}`, muted);
        r.solo.set(soloMe ? 'mix.unsolo' : `mix.solo.${p}`, soloMe ? 'Solo off' : 'Solo', soloMe ? 'Solo off: bring all parts back' : `Solo ${N(p)}: mute the other parts`, soloMe);
        if (locked && paused) r.lock.set(`mix.lock.${p}`, 'Lock again', `Mix Lock for ${N(p)} is paused. Lock again to try once more`, false);
        else r.lock.set(locked ? `mix.unlock.${p}` : `mix.lock.${p}`, locked ? 'Unlock mix' : 'Lock mix', `${locked ? 'Unlock' : 'Lock'} the ${N(p)} mix`, locked);

        for (const k of mix.PARAMS) {
          const q = r.params[k];
          const pct = ok || (k === 'volume' && muted) ? mix.toPct(mix.shown(p, k)) : null;
          const main = pct == null ? '—' : `${pct}%`;
          if (q.main.textContent !== main) q.main.textContent = main;
          // Short sub-labels: the value box is about 90 px wide in a four-column layout.
          const sub = mix.busy(p, k) ? 'Sending…' : k === 'volume' && muted ? 'Muted' : LABEL[k];
          if (q.sub.textContent !== sub) q.sub.textContent = sub;
          const now = pct == null ? '' : `, now ${pct}%${k === 'volume' && muted ? ' (muted)' : ''}`;
          q.minus.setAttribute('aria-label', `${N(p)} ${k} down 5%${now}`);
          q.plus.setAttribute('aria-label', `${N(p)} ${k} up 5%${now}`);
          for (const [v, c] of q.chips) {
            const on = pct === v;
            c.classList.toggle('on', on);
            c.setAttribute('aria-checked', String(on));
          }
        }
      }
      const mv = ok ? ds.masterVolume : null;
      const mvText = mv == null ? '—' : String(mv);
      if (masterV.textContent !== mvText) masterV.textContent = mvText;
      for (const b of el.querySelectorAll('button[data-action]')) b.setAttribute('aria-disabled', String(!actions.isEnabled(b.dataset.action)));
    };
    // Engine notifications come in bursts (queue, send, done); paint once per burst.
    const paintSoon = () => {
      if (flushQueued) return;
      flushQueued = true;
      queueMicrotask(() => { flushQueued = false; if (offs.length) paint(); });
    };
    offs.push(store.subscribe(paintSoon, ['device', 'settings']));
    offs.push(mix.subscribe(paintSoon));
    paint();
  },
  unmount() { offs.forEach(f => f()); offs = []; flushQueued = false; },
};
