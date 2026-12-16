// Pads screen: the Orba's 8 Drum pads play sounds on this PC (engines/pads.js). One step at a time, the main
// button always in the same place (bottom right); Esc goes one step back. Every press runs an action.
// Steps: home (the 8 pads), choose ("Tap the pad you want to change"), list (pick its sound), sets, more,
// daw (send to a music program), learn (tap each pad on the Orba).
import { prettyKey } from '../input.js';
import { PARTS_UI } from '../ui.js';
import { PAD_COUNT, DRUM_CH, isDefaultMap } from '../padsmodel.js';
import { sourcesFor, DRUM_ONLY, FILE_NOT_FOUND } from '../engines/pads.js';

const SHORT = { factory: 'Factory', mine: 'My sounds', builtin: 'Built-in', toadd: 'To add', downloads: 'Downloads', documents: 'Documents', music: 'Music', desktop: 'Desktop', dropped: 'Dropped here' };
const partName = idx => PARTS_UI.find(p => p.idx === idx)?.name || null;
const secs = s => (Number.isFinite(s) && s > 0 ? `${s < 10 ? s.toFixed(1) : Math.round(s)} s` : '');

let cleanup = [];
export default {
  id: 'pads', title: 'Pads', icon: '⊞',
  mount(el, ctx) {
    const { ui, actions, store, device } = ctx;
    const { h, clear } = ui;
    const api = ctx.engines.pads;
    el.classList.add('pd-view');
    const root = h('div', { class: 'pd' });
    el.append(root);
    if (!api) { root.append(h('div', { class: 'empty' }, 'The PC pads could not start.')); return; }
    const scr = api.screen;
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
    const key = id => prettyKey(ctx.keymap()[id]);
    // A button that runs an action. Never dimmed: a press that cannot run is left out and the screen says why.
    const btn = (id, label, { args, cls = '', k, aria, pressed, title } = {}) => {
      const b = h('button', { type: 'button', class: `btn ${cls}`, 'data-k': k || id, 'aria-label': aria, title, 'aria-pressed': pressed == null ? null : String(!!pressed) },
        h('span', {}, label), key(id) ? h('span', { class: 'kb' }, key(id)) : null);
      b.addEventListener('click', () => run(id, args));
      return b;
    };
    const control = () => store.get().device.status === 'ready' && store.get().device.mode === 'control';

    // The PC pads stay off until the user presses PC pads: on (review 2026-12-08: opening a screen changes no setting).

    // ---- the drawn pads ----
    const padEls = [];
    function padGrid({ mark = -1, pick = true } = {}) {
      const grid = h('div', { class: 'pd-grid', role: 'group', 'aria-label': 'The 8 drum pads' });
      padEls.length = 0;
      const pads = api.pads();
      pads.forEach((p, i) => {
        const silent = p.status === 'missing' || p.status === 'bad';
        const m = p.map;
        const where = m ? `${m.learned ? 'learned: ' : ''}note ${m.note}${m.ch === DRUM_CH ? '' : `, ch ${m.ch + 1}`}` : '';
        const name = p.slot?.name || 'No sound';
        const label = `Pad ${i + 1}: ${name}${silent ? `, ${p.why || FILE_NOT_FOUND}` : ''}${scr.step === 'choose' ? '. Change it' : '. Hear it'}`;
        const b = h('button', { type: 'button', class: `pd-pad${i === mark ? ' mark' : ''}${silent ? ' silent' : ''}`, 'data-k': `pad${i}`, 'aria-label': label },
          h('span', { class: 'pd-n' }, String(i + 1)),
          h('span', { class: 'pd-name' }, name),
          h('span', { class: 'pd-meta' }, silent ? (p.why || FILE_NOT_FOUND) : p.status === 'loading' ? 'Loading…' : where),
          key(`pads.hit${i + 1}`) && scr.step === 'home' ? h('span', { class: 'kb' }, key(`pads.hit${i + 1}`)) : null);
        if (pick) b.addEventListener('click', () => run('pads.pick', { pad: i }));
        padEls.push(b);
        grid.append(b);
      });
      return grid;
    }
    const flash = i => {
      const b = padEls[i];
      if (!b?.isConnected) return;
      b.classList.add('hot');
      clearTimeout(b._hot);
      b._hot = setTimeout(() => b.classList.remove('hot'), 140);
    };

    // ---- the steps ----
    // q: the step's "?" button (ui.help), last in its title.
    const head = (title, sub, q) => h('div', { class: 'pd-head' }, h('h1', { class: 'h1' }, title, q), sub ? h('p', { class: 'sub' }, sub) : null);
    const foot = (main, ...left) => h('div', { class: 'pd-foot' }, h('div', { class: 'pd-left' }, ...left), main);
    function drumLine() {
      const s = store.get().device;
      if (s.status !== 'ready') return 'The Orba is not connected. The pads still play from the Num keys and from a click here.';
      const part = partName(s.state?.activePart);
      if (part === 'Drum') return `${DRUM_ONLY} The Drum part is active now.`;
      return `${DRUM_ONLY} The active part now is ${part || 'not known yet'}. Pick Drum on the Orba${control() ? `, or press ${key('part.drum') || 'Drum on the Play screen'} here` : ''}.`;
    }

    function home() {
      const set = api.currentSet();
      const mix = ctx.engines.mix;
      const muted = !!mix?.isMuted?.('drum');
      const on = api.isOn();
      const row = h('div', { class: 'pd-row' },
        btn('pads.onOff', on ? 'PC pads: on' : 'PC pads: off', { cls: on ? 'on' : '', pressed: on }),
        control() ? (muted ? btn('pads.unmuteOrba', 'Unmute Orba drums', { cls: 'on', pressed: true }) : btn('pads.muteOrba', 'Mute Orba drums', { pressed: false })) : null,
        btn('pads.nextSet', 'Next set', { aria: `Next pad set (now ${set?.name || 'none'})` }),
        btn('pads.sets', 'Pad sets…'),
        btn('pads.saveWav', scr.busy === 'wav' ? 'Saving…' : 'Save last 2 min (WAV)', { aria: 'Save the last 2 minutes of PC pads as a WAV' }),
        btn('pads.more', 'More…', { aria: 'More PC pad settings' }), ui.help('pads.row'));
      const notes = [];
      if (!control()) notes.push('Mute Orba drums appears when the Orba is connected with Orba Control enabled.');
      // Off (the start, until the user turns them on): the line by the main button says so, in place of the Drum part line.
      const offLine = `PC pads are off: the Orba’s pads play nothing here. Press PC pads: off${key('pads.onOff') ? ` (${key('pads.onOff')})` : ''} to turn them on.`;
      return [
        head(`PC pads: ${set?.name || ''}`, 'The Orba’s 8 Drum pads play these sounds on this PC. Nothing is sent to the Orba. Click a pad to hear it, or press its Num key (with Num Lock on).', ui.help('pads.screen')),
        h('div', { class: 'pd-body' }, padGrid(), row, notes.length ? h('p', { class: 'pd-note' }, notes.join(' ')) : null),
        foot(btn('pads.change', 'Change a pad', { cls: 'primary big pd-main' }), h('p', { class: 'pd-hint' }, on ? drumLine() : offLine)),
      ];
    }
    function choose() {
      const p = scr.pending;
      return [
        head('Tap the pad you want to change', 'Tap it on your Orba, or click it here.', ui.help('pads.choose')),
        h('div', { class: 'pd-body' }, padGrid(),
          p ? h('p', { class: 'pd-note warn' }, `That tap was note ${p.note} on channel ${p.ch + 1}, which no pad has yet. Click the drawn pad it should play.`) : null),
        foot(btn('pads.done', 'Done', { cls: 'primary big pd-main' }), h('p', { class: 'pd-hint' }, drumLine())),
      ];
    }
    function list() {
      const cur = api.pads()[scr.pad];
      const chips = h('div', { class: 'chips pd-src', role: 'radiogroup', 'aria-label': 'Where the sounds come from' });
      for (const s of sourcesFor(ctx.flags)) {
        const b = h('button', { type: 'button', class: 'chip', role: 'radio', 'data-k': `src-${s.key}`, 'aria-checked': String(scr.src === s.key), 'aria-pressed': String(scr.src === s.key), 'aria-label': s.label, title: s.label }, SHORT[s.key]);
        b.addEventListener('click', () => run('pads.source', { key: s.key }));
        chips.append(b);
      }
      const box = h('div', { class: 'pd-list', role: 'listbox', 'aria-label': `Sounds for pad ${scr.pad + 1}` });
      if (scr.loading) box.append(h('p', { class: 'pd-note' }, 'Reading the list…'));
      else if (!scr.rows.length) box.append(h('p', { class: 'pd-note' }, scr.note || 'Nothing here.'));
      scr.rows.forEach((r, i) => {
        const b = h('button', { type: 'button', class: 'pd-rowbtn', role: 'option', 'data-k': `row${i}`, 'aria-selected': String(i === scr.sel), 'aria-pressed': String(i === scr.sel) },
          h('span', { class: 'pd-name' }, r.name), h('span', { class: 'pd-meta' }, [r.where, secs(r.seconds)].filter(Boolean).join(' · ')));
        b.addEventListener('click', () => run('pads.select', { index: i }));
        b.addEventListener('dblclick', () => run('pads.hear'));
        box.append(b);
      });
      const has = scr.sel >= 0 && !scr.loading;
      return [
        head(`Pick a sound for pad ${scr.pad + 1}`, `Now: ${cur?.slot?.name || 'no sound'}${cur && (cur.status === 'missing' || cur.status === 'bad') ? ` (${cur.why})` : ''}. Pick one, hear it, then press Use this sound.`, ui.help('pads.list')),
        h('div', { class: 'pd-body pd-body-list' }, chips, box),
        foot(has ? btn('pads.use', scr.busy === 'use' ? 'Using…' : 'Use this sound', { cls: 'primary big pd-main' }) : h('p', { class: 'pd-hint pd-main' }, 'Pick a sound in the list first.'),
          has ? btn('pads.hear', 'Hear', { cls: 'big', aria: `Hear ${scr.rows[scr.sel]?.name}` }) : null),
      ];
    }
    function sets() {
      const all = api.sets(), cur = all.find(s => s.current);
      const box = h('div', { class: 'pd-list', role: 'group', 'aria-label': 'Pad sets' });
      for (const s of all) {
        const b = h('button', { type: 'button', class: `pd-rowbtn${s.current ? ' on' : ''}`, 'data-k': `set-${s.id}`, 'aria-pressed': String(s.current), 'aria-label': `${s.name}${s.current ? ', in use' : ', use it'}` },
          h('span', { class: 'pd-name' }, s.name), h('span', { class: 'pd-meta' }, s.current ? 'In use' : 'Press to use it'));
        b.addEventListener('click', () => run('pads.useSet', { id: s.id }));
        box.append(b);
      }
      const name = h('input', { type: 'text', class: 'pd-input', 'data-k': 'setname', maxlength: '40', value: cur?.name || '', 'aria-label': 'Name of the set in use' });
      const rename = h('button', { type: 'button', class: 'btn', 'data-k': 'pads.renameSet' }, 'Rename');
      rename.addEventListener('click', () => run('pads.renameSet', { id: cur?.id, name: name.value }));
      name.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); run('pads.renameSet', { id: cur?.id, name: name.value }); } });
      return [
        head('Pad sets', 'Press a set to use it: the pads change at once. Next set (on the first step) goes through them with one press.', ui.help('pads.sets')),
        h('div', { class: 'pd-body pd-body-list' }, box,
          h('div', { class: 'pd-row' }, name, rename, btn('pads.newSet', 'New set (a copy)'),
            all.length > 1 ? btn('pads.removeSet', 'Remove this set…', { args: { id: cur?.id }, cls: 'danger' }) : null),
          all.length > 1 ? null : h('p', { class: 'pd-note' }, 'This is the only set, so it cannot be removed.')),
        foot(btn('pads.back', 'Done', { cls: 'primary big pd-main', k: 'main' })),
      ];
    }
    function more() {
      const g = api.gesturesOn(), d = api.daw.setting();
      const def = isDefaultMap(api.map());
      return [
        head('More PC pad settings', null, ui.help('pads.more')),
        h('div', { class: 'pd-body' },
          h('div', { class: 'pd-line' }, btn('pads.gesturesOnOff', g ? 'Pad feel from the Orba: on' : 'Pad feel from the Orba: off', { cls: g ? 'on' : '', pressed: g }),
            h('p', { class: 'pd-text' }, 'Pressing a pad harder makes ringing hits swell. Sliding your finger out on a pad makes them darker. Vibrato bends the next hits. (Not the same as the hands-free gestures in Settings.)')),
          h('div', { class: 'pd-line' }, h('div', { class: 'pd-vol' }, btn('pads.volumeDown', '−', { aria: 'PC pads quieter' }), h('span', { class: 'pd-val', role: 'status', 'aria-label': `PC pads volume ${api.volume()}%` }, `${api.volume()}%`), btn('pads.volumeUp', '+', { aria: 'PC pads louder' })),
            h('p', { class: 'pd-text' }, 'PC pads volume (on this PC only).')),
          h('div', { class: 'pd-line' }, btn('pads.daw', 'Music program…', { aria: 'Send to a music program' }),
            h('p', { class: 'pd-text' }, d.on && api.daw.isOpen() ? `Sending to ${api.daw.portName()}.` : 'Off: nothing goes to a music program.')),
          h('div', { class: 'pd-line' }, btn('pads.learnAll', 'Learn the pads…', { aria: 'Learn all 8 pads' }),
            def ? h('p', { class: 'pd-text' }, 'The pads use the factory notes. Learn them again if your Orba sends other notes or channels (another MIDI mode).')
              : btn('pads.resetMap', 'Back to factory notes')),
        ),
        foot(btn('pads.back', 'Done', { cls: 'primary big pd-main', k: 'main' })),
      ];
    }
    function daw() {
      const d = api.daw.setting(), ports = scr.dawPorts;
      const parts = [h('p', { class: 'pd-text' }, 'Your music program gets the Orba’s notes: the 8 pads as notes 36 to 43 on channel 10 (bump as 44), everything else as the Orba sends it. Never the Orba’s settings messages.'),
        h('p', { class: 'pd-text' }, 'On Windows a music program needs a virtual MIDI port: install loopMIDI (free) and add a port, then pick it here.')];
      if (ports == null) parts.push(h('p', { class: 'pd-note' }, 'Looking for MIDI ports…'));
      else if (!ports.length) parts.push(h('p', { class: 'pd-note warn' }, 'There is no MIDI port for a music program on this PC yet, so there is nothing to pick. Install loopMIDI, add a port, then press Look again.'));
      else {
        const box = h('div', { class: 'pd-list pd-list-short', role: 'group', 'aria-label': 'MIDI ports' });
        for (const p of ports) {
          const sel = d.on && d.port === p.name && api.daw.isOpen();
          const b = h('button', { type: 'button', class: `pd-rowbtn${sel ? ' on' : ''}`, 'data-k': `port-${p.name}`, 'aria-pressed': String(sel) },
            h('span', { class: 'pd-name' }, p.name), h('span', { class: 'pd-meta' }, sel ? 'Sending here' : 'Press to send here'));
          b.addEventListener('click', () => run('pads.dawPort', { name: p.name }));
          box.append(b);
        }
        parts.push(box);
      }
      return [
        head('Send to a music program', null, ui.help('pads.daw')),
        h('div', { class: 'pd-body' }, ...parts,
          h('div', { class: 'pd-row' }, d.on ? btn('pads.dawOnOff', 'Stop sending', { cls: 'on', pressed: true }) : null, btn('pads.dawLook', 'Look again'))),
        foot(btn('pads.back', 'Done', { cls: 'primary big pd-main', k: 'main' })),
      ];
    }
    function learn() {
      const k = scr.learnAt;
      return [
        head(`Tap pad ${k + 1} on your Orba`, `Pad ${k + 1} of 8. The app takes the note and the channel it sends. ${DRUM_ONLY}`, ui.help('pads.learn')),
        h('div', { class: 'pd-body' }, padGrid({ mark: k, pick: false })),
        foot(btn('pads.back', 'Done', { cls: 'primary big pd-main', k: 'main' }), btn('pads.learnSkip', 'Skip this pad', { cls: 'big' })),
      ];
    }
    const STEP = { home, choose, list, sets, more, daw, learn };

    // ---- painting (the focus stays on the same control) ----
    let escOff = null;
    function paint() {
      if (!root.isConnected) return;
      const had = document.activeElement && root.contains(document.activeElement) ? document.activeElement.dataset?.k : null;
      const wasStep = root.dataset.step;
      clear(root);
      root.dataset.step = scr.step;
      root.append(...(STEP[scr.step] || home)());
      escOff?.(); escOff = null;
      if (scr.step !== 'home') escOff = ui.pushEscape(() => run('pads.back'));
      const focusOn = had && wasStep === scr.step ? root.querySelector(`[data-k="${CSS.escape(had)}"]`) : null;
      if (focusOn) focusOn.focus({ preventScroll: false });
      else if (wasStep && wasStep !== scr.step) (root.querySelector('.pd-main') || root.querySelector('button:not(.help-q)'))?.focus?.({ preventScroll: true });
      if (scr.step === 'list' && scr.sel >= 0) root.querySelector(`[data-k="row${scr.sel}"]`)?.scrollIntoView?.({ block: 'nearest' });
    }
    // Device changes repaint only when what the screen shows changed (status, control, active part, mute).
    const sig = () => { const d = store.get().device; return [d.status, d.mode, d.state?.activePart, d.state?.midiMode, ctx.engines.mix?.isMuted?.('drum')].join('|'); };
    let lastSig = sig();
    cleanup = [
      api.onScreen(paint),
      api.subscribe(ev => {
        if (ev.type === 'change' || ev.type === 'learned') paint();
        else if (ev.type === 'hit' && ev.pad >= 0) flash(ev.pad);
        else if (ev.type === 'tap' && ev.pad >= 0 && api.isOn()) flash(ev.pad);
      }),
      store.subscribe(() => { const s = sig(); if (s !== lastSig) { lastSig = s; paint(); } }, ['device']),
      ctx.engines.mix?.subscribe?.(() => { const s = sig(); if (s !== lastSig) { lastSig = s; paint(); } }),
      () => { escOff?.(); escOff = null; },
    ].filter(Boolean);
    paint();
  },
  unmount() { for (const off of cleanup) { try { off(); } catch { /* gone */ } } cleanup = []; },
};
