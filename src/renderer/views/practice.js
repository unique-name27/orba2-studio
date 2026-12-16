// Practice screen: one step at a time. The first step lists the five things to practise; each one has its own
// step with Back at the bottom left and one big main button at the bottom right, always in the same place.
// A press that cannot run now is hidden (its space kept) and the line beside it says why; nothing is greyed.
// Everything runs through actions (engines/practice.js), so keys, the Remote and automation tools reach it too.
import { PART_NAMES } from '../../core/registers.js';
import { prettyKey } from '../input.js';
import { controlOffReason } from '../controlwords.js';
import { STEPS, STEP_NAMES, NOT_CHECKED, PAD_KEYS } from '../engines/practice.js';
import { ARP_ORDERS, ARP_DIVISIONS, BEATS, SPEED_LIMITS, speedProblem, pcName } from '../practice-core.js';

const DESCRIPTIONS = {
  speed: 'Start slow. The tempo goes up a bit every few loops.',
  ear: 'Hear a note or a chord. Find it on the pads.',
  pads: 'Play the Orba with 8 big buttons or 8 keys.',
  arp: 'Hold a chord. The app plays it note by note.',
  beats: 'Four ready drum beats on the Drum part.',
};
const SUBS = {
  menu: 'Pick one. Each one has a big button at the bottom right.',
  speed: 'Set where to start and stop, then press Start. Stop puts your old tempo back.',
  ear: 'Press the big button, listen, then play what you heard on the Orba.',
  pads: 'Each pad plays the Orba’s active part. Click a pad or press its key.',
  arp: 'Press Start, then hold a chord on the Orba’s Chord pads.',
  beats: 'Pick a beat and press Start. It plays at the Orba’s tempo.',
};
const SENDS = new Set(['menu', 'pads', 'arp', 'beats']);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const secs = ms => `${Math.max(1, Math.round(ms / 1000))} s`;

let offs = [];
export default {
  id: 'practice', title: 'Practice', icon: '◷',
  mount(el, ctx) {
    const { ui, store, actions } = ctx;
    const { h } = ui;
    const eng = ctx.engines.practice;
    el.classList.add('pr-view');
    if (!eng) { el.append(h('div', { class: 'empty' }, 'Practice could not start. Restart the app.')); return; }
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
    const keyOf = id => prettyKey([].concat(ctx.keymap?.()[id] ?? []).filter(Boolean));

    // ---- the frame: head, body (one step), foot (Back, why, Main) -----------------------------------
    const title = h('h1', { class: 'h1' });
    const sub = h('p', { class: 'sub pr-sub' });
    const note = h('p', { class: 'pr-note' }, NOT_CHECKED);
    const body = h('div', { class: 'pr-body' });
    const back = h('button', { class: 'btn pr-back', type: 'button', 'aria-label': 'Back to the Practice choices' }, h('span', {}, '← Back'));
    back.addEventListener('click', () => run('practice.go.menu'));
    const why = h('p', { class: 'pr-why', 'aria-live': 'polite' });
    const mainLab = h('span', { class: 'lab' }), mainKb = h('span', { class: 'kb' });
    const main = h('button', { class: 'btn primary big pr-main', type: 'button' }, mainLab, mainKb);
    let mainSpec = null;
    main.addEventListener('click', () => { if (mainSpec) run(mainSpec.id, mainSpec.args); });
    const frame = h('div', { class: 'pr', 'data-step': 'menu' },
      h('div', { class: 'pr-head' }, title, sub, note), body, h('div', { class: 'pr-foot' }, back, why, main));
    el.append(frame);

    const show = (node, on) => {
      if (!on && document.activeElement === node) { const to = [main, back, ...body.querySelectorAll('button')].find(b => b !== node && !b.classList.contains('pr-gone')); to?.focus({ preventScroll: true }); }
      node.classList.toggle('pr-gone', !on);
      node.setAttribute('aria-hidden', String(!on));
      node.tabIndex = on ? 0 : -1;
    };
    // A small extra button (Skip, Score back to 0) that only makes sense sometimes: gone with no space kept.
    const drop = (node, on) => {
      if (!on && document.activeElement === node) { try { (main.classList.contains('pr-gone') ? back : main).focus({ preventScroll: true }); } catch { /* gone */ } }
      node.hidden = !on;
    };
    const setMain = spec => {
      mainSpec = spec || null;
      show(main, !!spec);
      if (spec) {
        mainLab.textContent = spec.label;
        mainKb.textContent = keyOf(spec.id);
        main.setAttribute('aria-label', spec.label);
      }
    };

    // ---- step bodies: each returns { el, paint(s) -> { main, why } } ------------------------------------
    const builders = { menu: buildMenu, speed: buildSpeed, ear: buildEar, pads: buildPads, arp: buildArp, beats: buildBeats };
    const STEP_HELP = {
      menu: () => ui.help('practice.screen'), speed: () => ui.help('practice.speed'), ear: () => ui.help('practice.ear'),
      pads: () => ui.help('practice.pads'), arp: () => ui.help('practice.arp'), beats: () => ui.help('practice.beats'),
    };
    let cur = null, curStep = null, cameFrom = null;
    const field = (label, ...kids) => h('div', { class: 'pr-field' }, h('span', { class: 'pr-label' }, label), ...kids);

    function buildMenu() {
      const tiles = {};
      const grid = h('div', { class: 'pr-tiles' });
      for (const step of STEPS.filter(s => s !== 'menu')) {
        const state = h('span', { class: 'pr-state' });
        const b = h('button', { class: 'btn pr-tile', type: 'button', 'data-step': step },
          h('b', {}, STEP_NAMES[step]), h('small', {}, DESCRIPTIONS[step]), state);
        b.addEventListener('click', () => run(`practice.go.${step}`));
        tiles[step] = { b, state };
        grid.append(b);
      }
      return {
        el: grid,
        focus: () => (tiles[cameFrom]?.b || tiles.speed.b),
        paint(s) {
          const p = s.practice || {};
          const sp = p.speed;
          const set = (k, t) => { tiles[k].state.textContent = t; tiles[k].b.classList.toggle('on', !!t); };
          set('speed', sp ? `Running: ${sp.bpm} BPM` : '');
          set('ear', p.ear?.score?.tries ? `Score: ${p.ear.score.right} of ${p.ear.score.tries}` : '');
          set('pads', '');
          set('arp', p.arp?.running ? 'On' : '');
          set('beats', p.beat?.running ? `On: ${BEATS[eng.config().beat.pattern].label}` : '');
          const busy = !!(sp || p.arp?.running || p.beat?.running);
          return busy ? { main: { label: 'Stop everything here', id: 'practice.stopAll' }, why: 'Something here is still running.' } : { main: null, why: '' };
        },
      };
    }

    function buildSpeed() {
      const c0 = eng.config().speed;
      const set = patch => run('practice.speedSet', patch);
      const fmt = v => ({ main: v, sub: 'BPM' });
      const start = ui.stepper({ label: 'Start at', value: c0.start, min: SPEED_LIMITS.bpm[0], max: SPEED_LIMITS.bpm[1], format: fmt, onChange: v => set({ start: v }) });
      const target = ui.stepper({ label: 'Go up to', value: c0.target, min: SPEED_LIMITS.bpm[0], max: SPEED_LIMITS.bpm[1], format: fmt, onChange: v => set({ target: v }) });
      const step = ui.stepper({ label: 'Step', value: c0.step, min: SPEED_LIMITS.step[0], max: SPEED_LIMITS.step[1], format: v => ({ main: `+${v}`, sub: 'BPM' }), onChange: v => set({ step: v }) });
      const unit = ui.chips({ label: 'When it goes up', options: [{ label: 'Every few loops', value: 'loops' }, { label: 'Every few minutes', value: 'minutes' }], value: c0.unit, onChange: v => set({ unit: v }) });
      let everyUnit = c0.unit;
      const mkEvery = u => ui.stepper({ label: u === 'minutes' ? 'Minutes' : 'Loops', value: eng.config().speed.every, min: SPEED_LIMITS[u][0], max: SPEED_LIMITS[u][1],
        format: v => ({ main: v, sub: u === 'minutes' ? (v === 1 ? 'minute' : 'minutes') : (v === 1 ? 'loop' : 'loops') }), onChange: v => set({ every: v }) });
      let everyS = mkEvery(c0.unit);
      const everyBox = h('div', { class: 'pr-every' }, everyS.el);
      const info = h('p', { class: 'pr-info' });
      const setup = h('div', { class: 'pr-col' },
        h('div', { class: 'pr-row' }, field('Start at', start.el), field('Go up to', target.el), field('Step', step.el)),
        h('div', { class: 'pr-row' }, field(['When it goes up', ui.help('practice.speedWhen')], unit.el), field('How often', everyBox)),
        info);
      const big = h('div', { class: 'pr-big' });
      const line = h('p', { class: 'pr-info' });
      const meter = h('div', { class: 'meter pr-meter', role: 'progressbar', 'aria-label': 'Tempo progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i'));
      const running = h('div', { class: 'pr-col' }, big, line, meter);
      const wrap = h('div', { class: 'pr-col' }, setup, running);
      return {
        el: wrap,
        focus: () => null,
        paint(s) {
          const c = eng.config().speed;
          const sp = s.practice?.speed;
          setup.hidden = !!sp; running.hidden = !sp;
          if (sp) {
            big.textContent = `${sp.bpm} BPM`;
            line.textContent = sp.atTarget ? `Target reached: ${sp.cfg.target} BPM. Keep playing, or press Stop.`
              : sp.cfg.unit === 'loops' ? `Going up to ${sp.cfg.target} BPM. Next step in ${plural(sp.loopsLeft || 1, 'loop')} (about ${secs(sp.nextInMs)}).`
                : `Going up to ${sp.cfg.target} BPM. Next step in about ${secs(sp.nextInMs)}.`;
            const pct = Math.round(100 * (sp.bpm - sp.cfg.start) / Math.max(1, sp.cfg.target - sp.cfg.start));
            meter.firstChild.style.width = `${Math.max(0, Math.min(100, pct))}%`;
            meter.setAttribute('aria-valuenow', String(pct));
            return { main: { label: 'Stop', id: 'practice.speedStop' }, why: sp.before != null ? `Stop puts back ${sp.before} BPM.` : '' };
          }
          start.set(c.start); target.set(c.target); step.set(c.step); unit.set(c.unit);
          if (everyUnit !== c.unit) { everyUnit = c.unit; everyS = mkEvery(c.unit); ui.clear(everyBox).append(everyS.el); }
          everyS.set(c.every);
          const bars = eng.loopBars();
          const tempo = s.device?.state?.tempo ? Math.round(s.device.state.tempo / 100) : null;
          info.textContent = `${c.unit === 'loops' ? `A loop here is ${plural(bars, 'bar')} of 4 beats (the Looper screen’s length). ` : ''}`
            + `Stop puts back the tempo you had before Start${tempo ? ` (now ${tempo} BPM)` : ''}.`;
          const problem = speedProblem(c);
          if (problem) return { main: null, why: problem };
          if (!eng.control()) return { main: null, why: `The speed trainer changes your Orba’s tempo, so it needs Orba Control enabled. ${controlOffReason({ ...(s.device || {}), held: ctx.device?.held })}` };
          return { main: { label: `Start at ${c.start} BPM`, id: 'practice.speedStart' }, why: '' };
        },
      };
    }

    function buildEar() {
      const c0 = eng.config().ear;
      const mode = ui.chips({ label: 'What to find', options: [{ label: 'Find the note', value: 'note' }, { label: 'Find the chord', value: 'chord' }], value: c0.mode, onChange: v => run('practice.earSet', { mode: v }) });
      const part = ui.chips({ label: 'Which pads', options: [{ label: 'On Lead pads', value: 'lead' }, { label: 'On Bass pads', value: 'bass' }], value: c0.part, onChange: v => run('practice.earSet', { part: v }) });
      const partBox = field('Which pads', part.el);
      const big = h('p', { class: 'pr-result', 'aria-live': 'polite' });
      const score = h('p', { class: 'pr-info' });
      const skip = h('button', { class: 'btn', type: 'button' }, 'Skip to a new one');
      skip.addEventListener('click', () => run('practice.earNext'));
      const reset = h('button', { class: 'btn', type: 'button' }, 'Score back to 0');
      reset.addEventListener('click', () => run('practice.earReset'));
      const el = h('div', { class: 'pr-col' },
        h('div', { class: 'pr-row' }, field('What to find', mode.el), partBox),
        big, score, h('div', { class: 'pr-row' }, skip, reset));
      return {
        el,
        focus: () => null,
        paint(s) {
          const c = eng.config().ear;
          const e = s.practice?.ear || {};
          mode.set(c.mode); part.set(c.part);
          partBox.hidden = c.mode !== 'note';
          const word = c.mode === 'chord' ? 'chord' : 'note';
          const r = e.round;
          const waiting = !!(r && !r.answered && e.listening);
          if (e.result) { big.textContent = e.result.text; big.dataset.right = String(e.result.right); }
          else { delete big.dataset.right; big.textContent = waiting ? `Listening… Play the ${word} on the Orba’s ${c.mode === 'chord' ? 'Chord' : PART_NAMES[c.part]} pads.` : `Press “Play a ${word}” and listen.`; }
          const sc = e.score || { right: 0, tries: 0 };
          score.textContent = sc.tries ? `Score: ${sc.right} right out of ${sc.tries}.` : 'The PC plays the sound. You answer on the Orba.';
          drop(skip, waiting);
          drop(reset, sc.tries > 0);
          if (c.mode === 'chord' && !eng.padNames().chordKnown) return { main: null, why: 'Find the chord works in Major and Natural Minor for now. Change the scale on the Play screen.' };
          if (s.device?.status !== 'ready') return { main: null, why: 'Connect your Orba 2: you answer on its pads.' };
          if (waiting) return { main: { label: 'Hear it again', id: 'practice.earAgain' }, why: '' };
          return { main: { label: r ? `Next ${word}` : `Play a ${word}`, id: 'practice.earNext' }, why: '' };
        },
      };
    }

    function buildPads() {
      const pads = [];
      const grid = h('div', { class: 'pr-pads' });
      for (let i = 0; i < 8; i++) {
        const lab = h('span', { class: 'pr-padname' }), kb = h('span', { class: 'kb' });
        const b = h('button', { class: 'btn pr-pad', type: 'button' }, h('span', { class: 'pr-padnum' }, String(i + 1)), lab, kb);
        b.addEventListener('click', () => run(`practice.pad${i + 1}`));
        pads.push({ b, lab, kb });
        grid.append(b);
      }
      const el = h('div', { class: 'pr-col pr-fill' }, grid);
      let litTimer = null;
      return {
        el,
        focus: () => pads[0].b,
        paint(s) {
          const ready = eng.ready();
          const part = eng.activePart();
          grid.hidden = !ready;
          for (let i = 0; i < 8; i++) {
            const p = pads[i], name = eng.padLabel(part, i), key = keyOf(`practice.pad${i + 1}`);
            p.lab.textContent = part === 'drum' ? 'Drum' : name;
            p.kb.textContent = key;
            p.b.setAttribute('aria-label', `Pad ${i + 1}, ${name}${key ? `, key ${key}` : ''}`);
            p.b.style.setProperty('--part', `var(--${part})`);
          }
          const lp = s.practice?.lastPad;
          if (lp && performance.now() - lp.at < 400) {
            pads.forEach((p, i) => p.b.classList.toggle('hit', i === lp.pad));
            clearTimeout(litTimer);
            litTimer = setTimeout(() => pads.forEach(p => p.b.classList.remove('hit')), 220);
          }
          const said = `They play the ${PART_NAMES[part]} part, the active part. Keys 1 to 4 change the part.${part === 'chord' ? ' On Chord the app sends each pad’s own note; whether the Orba then plays the whole chord is not checked yet.' : ''}`;
          if (!ready) return { main: null, why: s.device?.status === 'ready' ? 'The Orba is busy with a sound transfer.' : 'Connect your Orba 2 to play it from here.' };
          return { main: { label: s.practice?.demo ? 'Playing…' : 'Play all 8', id: 'practice.padsDemo' }, why: said };
        },
      };
    }

    function buildArp() {
      const c0 = eng.config().arp;
      const order = ui.chips({ label: 'Order', options: ARP_ORDERS.map(o => ({ label: o.label, value: o.id })), value: c0.order, onChange: v => run('practice.arpSet', { order: v }) });
      const div = ui.chips({ label: 'Speed', options: ARP_DIVISIONS.map(o => ({ label: o.label, value: o.id })), value: c0.division, onChange: v => run('practice.arpSet', { division: v }) });
      const big = h('p', { class: 'pr-result' });
      const info = h('p', { class: 'pr-info' }, 'It follows the tempo the app reads from the Orba. The Orba has no clock output, so it does not lock to the Orba’s looper.');
      const el = h('div', { class: 'pr-col' }, h('div', { class: 'pr-row' }, field('Order', order.el), field('Speed', div.el)), big, info);
      return {
        el,
        focus: () => null,
        paint(s) {
          const c = eng.config().arp, a = s.practice?.arp || {};
          order.set(c.order); div.set(c.division);
          const bpm = Math.round(eng.orbaBpm());
          big.textContent = !a.running ? `Off. It will play on Lead, one octave up, at ${bpm} BPM.`
            : a.held?.length ? `Playing ${a.held.map(pcName).join(' ')} on Lead at ${bpm} BPM.`
              : 'On. Hold a chord on the Orba’s Chord pads.';
          if (a.running) return { main: { label: 'Stop', id: 'practice.arpStop' }, why: '' };
          if (!eng.ready()) return { main: null, why: 'Connect your Orba 2 to use the arpeggiator.' };
          return { main: { label: 'Start', id: 'practice.arpStart' }, why: '' };
        },
      };
    }

    function buildBeats() {
      const c0 = eng.config().beat;
      const pick = ui.chips({ label: 'Beat', options: BEATS.map((b, i) => ({ label: b.label, value: i })), value: c0.pattern, onChange: v => run('practice.beatSet', { pattern: v }) });
      const table = h('div', { class: 'pr-beat', role: 'img' });
      const el = h('div', { class: 'pr-col' }, field('Beat', pick.el), table);
      let shown = -1, cells = [];
      const draw = i => {
        shown = i;
        const beat = BEATS[i];
        const used = [...new Set(beat.steps.flat())].sort((a, b) => a - b);
        ui.clear(table);
        cells = [];
        table.style.setProperty('--rows', String(used.length));
        table.setAttribute('aria-label', `${beat.label}: ${used.map(p => `pad ${p} on step${beat.steps.filter(st => st.includes(p)).length > 1 ? 's' : ''} ${beat.steps.map((st, k) => (st.includes(p) ? k + 1 : null)).filter(Boolean).join(', ')}`).join('; ')}.`);
        table.append(h('span', { class: 'pr-bh' }), ...beat.steps.map((_, k) => h('span', { class: 'pr-bh' }, String(k + 1))));
        for (const p of used) {
          table.append(h('span', { class: 'pr-bl' }, `Pad ${p}`));
          beat.steps.forEach((st, k) => { const c = h('span', { class: `pr-bc${st.includes(p) ? ' on' : ''}`, 'data-k': String(k) }); cells.push(c); table.append(c); });
        }
      };
      return {
        el,
        focus: () => null,
        paint(s) {
          const c = eng.config().beat, b = s.practice?.beat || {};
          pick.set(c.pattern);
          if (shown !== c.pattern) draw(c.pattern);
          for (const cell of cells) cell.classList.toggle('now', !!b.running && Number(cell.dataset.k) === b.step);
          const said = `${b.running ? 'Playing' : 'It plays'} on the Orba’s Drum part at ${Math.round(eng.orbaBpm())} BPM. The pads’ sounds depend on the drum kit.`;
          if (b.running) return { main: { label: 'Stop', id: 'practice.beatStop' }, why: said };
          if (!eng.ready()) return { main: null, why: 'Connect your Orba 2 to play a beat on it.' };
          return { main: { label: 'Start', id: 'practice.beatStart' }, why: said };
        },
      };
    }

    // ---- paint ------------------------------------------------------------------------------------
    function paint(s) {
      const step = STEPS.includes(s.practice?.step) ? s.practice.step : 'menu';
      if (step !== curStep) {
        const prev = curStep;
        cameFrom = prev && prev !== 'menu' ? prev : cameFrom;
        curStep = step;
        cur = builders[step]();
        ui.clear(body).append(cur.el);
        frame.dataset.step = step;
        title.textContent = step === 'menu' ? 'Practice' : `Practice: ${STEP_NAMES[step]}`;
        title.append(STEP_HELP[step]());   // the step's "?" button, last in its title
        sub.textContent = SUBS[step];
        note.hidden = !SENDS.has(step);
        show(back, step !== 'menu');
        const r = cur.paint(s);
        setMain(r.main); why.textContent = r.why || '';
        if (prev) {
          const to = (!main.classList.contains('pr-gone') && step !== 'menu') ? (cur.focus() || main) : (cur.focus() || back);
          try { to?.focus({ preventScroll: true }); } catch { /* gone */ }
        }
        return;
      }
      const r = cur.paint(s);
      setMain(r.main);
      why.textContent = r.why || '';
    }
    offs.push(store.subscribe(paint, ['practice', 'device', 'settings', 'library']));
    paint(store.get());
  },
  unmount() { offs.forEach(f => f()); offs = []; },
};

export { PAD_KEYS };
