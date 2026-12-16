// Looper screen: hands-free timed record (count-in -> N bars -> auto close), overdub one pass,
// the Orba's own looper buttons, and what the Orba reported after each command (hardware learning).
import { PART_KEYS, PART_NAMES, TRANSPORT_STATE_NAMES } from '../../core/registers.js';
import { prettyKey } from '../input.js';
import { BARS, CLOSE_PRESETS, STEP_NAMES, timedRecordBlock } from '../engines/looper.js';

const STYLE_ID = 'looper-view-style';
const CSS = `
.lv .chip { min-height: 64px; min-width: 64px; padding: 0 20px; font-size: 16px; }
.lv .chip.part-drum[aria-pressed="true"], .lv .chip.part-bass[aria-pressed="true"],
.lv .chip.part-chord[aria-pressed="true"], .lv .chip.part-lead[aria-pressed="true"] { background: var(--part); border-color: var(--part); color: #14121a; }
.lv-band { display: grid; grid-template-columns: minmax(0, 1fr) 220px; gap: 20px; height: 236px; padding: 18px 20px; border-width: 2px; }
.lv-band[data-phase="countin"] { border-color: var(--accent); }
.lv-band[data-phase="recording"], .lv-band[data-phase="overdub"] { border-color: var(--danger); }
.lv-band[data-phase="closing"] { border-color: var(--warn); }
.lv-main { display: flex; flex-direction: column; min-width: 0; }
.lv-top { display: flex; align-items: center; gap: 14px; height: 44px; flex: none; }
.lv-phase { font: 700 34px/1.1 var(--font-display); white-space: nowrap; }
.lv-band[data-phase="countin"] .lv-phase { color: var(--accent); }
.lv-band[data-phase="recording"] .lv-phase, .lv-band[data-phase="overdub"] .lv-phase { color: var(--danger); }
.lv-band[data-phase="closing"] .lv-phase { color: var(--warn); }
.lv-tag { margin-left: auto; font-size: 13px; font-weight: 700; color: var(--warn); border: 1px solid var(--warn); border-radius: 999px; padding: 3px 12px; white-space: nowrap; }
.lv-detail { font-size: 19px; font-weight: 600; height: 30px; margin-top: 6px; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lv-meter { height: 22px; border-radius: 11px; margin: 10px 0 12px; flex: none; }
.lv-band[data-phase="recording"] .lv-meter > i, .lv-band[data-phase="overdub"] .lv-meter > i { background: var(--danger); }
.lv-band[data-phase="closing"] .lv-meter > i { background: var(--warn); }
.lv-facts { font-size: 15px; color: var(--text-2); height: 22px; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lv-hint { font-size: 15px; color: var(--warn); height: 44px; margin-top: 6px; overflow: hidden; }
.lv-num { display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: var(--radius-sm); background: var(--panel-2); overflow: hidden; }
.lv-num b { font: 700 150px/1 var(--font-display); font-variant-numeric: tabular-nums; color: var(--text-3); }
.lv-num b.key { font-size: 96px; }
.lv-band[data-phase="countin"] .lv-num b { color: var(--accent); }
.lv-band[data-phase="recording"] .lv-num b, .lv-band[data-phase="overdub"] .lv-num b { color: var(--danger); }
.lv-num.accent { background: color-mix(in srgb, var(--accent) 24%, var(--panel-2)); }
.lv-num small { font-size: 13px; color: var(--text-3); text-transform: uppercase; letter-spacing: .7px; margin-top: 6px; height: 18px; }
.lv-controls { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 1.4fr); gap: var(--gap); margin: 16px 0 10px; }
.lv-controls .btn { min-height: 120px; height: 120px; font-size: 22px; }
.lv-controls .lv-start { font-size: 28px; }
.lv-summary { color: var(--text-2); margin: 0 0 24px; height: 44px; overflow: hidden; }
.lv-opts { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px 28px; }
.lv-opt.wide { grid-column: 1 / -1; }
.lv-opt h3 { margin: 0 0 8px; font: 600 13px var(--font); color: var(--text-3); text-transform: uppercase; letter-spacing: .7px; }
.lv-opt p, .lv-note { margin: 8px 0 0; font-size: 14px; color: var(--text-2); }
.lv-obs { margin-top: 16px; }
.lv-obs td { height: 36px; }
.lv-obs td.num { font-family: var(--mono); }
`;

const PHASE_TEXT = { idle: 'Ready', countin: 'Count-in', recording: 'Recording', closing: 'Closing the loop…', overdub: 'Overdub pass' };
const METRO = ['off', 'on while recording', 'always on'];
const OBS_ROWS = 6;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const fmtBpm = t => (t ? String(Number((t / 100).toFixed(2))) : '—');
// 0 and 2 were each seen once on the user's Orba (RESEARCH.md); other values are not learned yet.
const fmtState = v => (v == null ? '—' : TRANSPORT_STATE_NAMES[v] ? `${TRANSPORT_STATE_NAMES[v]} (state ${v})` : `State ${v} (not learned yet)`);
const clamp01 = x => Math.max(0, Math.min(1, x));

function why(o) {
  if (o.source === 'other') return 'Another button';
  const end = o.reason === 'cancel' ? ' (stopped early)' : '';
  if (o.context === 'timedRecord') return o.step === 'start' ? 'Timed record: start' : `Timed record: end, press ${o.step} of ${o.of}${end}`;
  if (o.context === 'overdubPass') return o.step === 'start' ? 'Overdub pass: start' : `Overdub pass: end, press ${o.step} of ${o.of}${end}`;
  if (o.context === 'overdubManual') return 'Overdub (you stop it)';
  return o.context || '';
}

/** Progress 0..1 of the current phase, from the engine's clock times. */
function progress(ls) {
  const now = performance.now();
  if (ls.phase === 'countin') return ls.downbeat > ls.countInStart && ls.countInStart ? clamp01((now - ls.countInStart) / (ls.downbeat - ls.countInStart)) : 0;
  if (ls.phase === 'recording' || ls.phase === 'overdub') return ls.endAt > ls.startAt && ls.startAt ? clamp01((now - ls.startAt) / (ls.endAt - ls.startAt)) : 0;
  if (ls.phase === 'closing') return 1;
  return 0;
}

let offs = [];
let raf = 0;
export default {
  id: 'looper', title: 'Looper', icon: '⟳',
  mount(el, ctx) {
    const { ui, store, actions, engines } = ctx;
    const { h } = ui;
    const eng = engines.looper;
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    el.classList.add('lv');
    el.append(h('h1', { class: 'h1' }, 'Looper', ui.help('looper.screen')),
      h('p', { class: 'sub' }, 'Hands-free looping: press Start, hear the count-in, play, and the loop closes by itself after the bars you chose.'));

    const orbaButtons = () => {
      const remote = actions.get('remote.open') ? ui.actionButton('remote.open', { label: 'Open Looper Remote', cls: 'big' }) : null;
      return h('div', { class: 'section' }, h('h2', {}, 'The Orba’s looper buttons', ui.help('looper.buttons')),
        h('div', { class: 'card' },
          h('div', { class: 'row' },
            ui.actionButton('looper.recordToggle', { label: '● Record / overdub', cls: 'rec big' }),
            ui.actionButton('transport.play', { label: '▶ Play', cls: 'big' }),
            ui.actionButton('transport.pause', { label: '❚❚ Pause', cls: 'big' }),
            remote,
            h('div', { style: { flex: 1 } }),
            ui.actionButton('looper.eraseActive', { label: 'Erase part…', cls: 'danger big' }),
            ui.actionButton('looper.eraseSong', { label: 'Erase song…', cls: 'danger big' })),
          h('p', { class: 'lv-note' }, 'Each of these sends one press to the Orba. Erasing asks first and only works from this window.')));
    };

    if (!eng) {
      el.append(h('div', { class: 'empty' }, 'The looper engine did not load, so timed recording is not available right now. The Orba’s own looper buttons still work.'), orbaButtons());
      return;
    }

    // ---- state band ----
    const phaseEl = h('div', { class: 'lv-phase' }, 'Ready');
    const detailEl = h('div', { class: 'lv-detail' });
    const fill = h('i');
    const meter = h('div', { class: 'meter lv-meter', role: 'progressbar', 'aria-label': 'Take progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill);
    const factsEl = h('div', { class: 'lv-facts' });
    const hintEl = h('div', { class: 'lv-hint' });
    const numEl = h('b', {}, '—');
    const numSub = h('small', {}, '');
    const numBox = h('div', { class: 'lv-num', 'aria-hidden': 'true' }, numEl, numSub);
    const band = h('div', { class: 'card lv-band', role: 'region', 'aria-label': 'Looper state', dataset: { phase: 'idle' } },
      h('div', { class: 'lv-main' },
        h('div', { class: 'lv-top' }, phaseEl, ui.help('looper.state'), h('span', { class: 'lv-tag' }, 'Timed recording: experimental until tested on your Orba')),
        detailEl, meter, factsEl, hintEl),
      numBox);
    el.append(band);

    // ---- big controls ----
    const cancelBtn = ui.actionButton('looper.cancel', { label: 'Cancel', cls: 'lv-tall', title: 'Cancel the count-in, or stop the take early (Esc)' });
    cancelBtn.append(h('span', { class: 'kb' }, 'Esc'));
    el.append(h('div', { class: 'lv-controls' },
      ui.actionButton('looper.timedRecord', { label: '● Start timed record', cls: 'rec lv-start' }),
      cancelBtn,
      ui.actionButton('looper.overdubPass', { label: 'Overdub one pass', cls: 'lv-tall' })));
    const summaryEl = h('p', { class: 'lv-summary' });
    el.append(summaryEl);

    // ---- options ----
    const o0 = eng.options();
    const partChips = ui.chips({ label: 'Part to record',
      options: [{ label: 'Active part', value: 'active' }, ...['drum', 'bass', 'chord', 'lead'].map(k => ({ label: PART_NAMES[k], value: k }))],
      value: o0.part, onChange: v => actions.run('looper.setPart', { part: v }, { source: 'click' }) });
    [...partChips.el.children].forEach((b, i) => { if (i) b.classList.add(`part-${['drum', 'bass', 'chord', 'lead'][i - 1]}`); });
    const activeChip = partChips.el.children[0];
    const barsChips = ui.chips({ label: 'Bars to record', options: BARS.map(b => ({ label: plural(b, 'bar'), value: b })), value: o0.bars,
      onChange: v => actions.run('looper.setBars', { bars: v }, { source: 'click' }) });
    const countChips = ui.chips({ label: 'Count-in', options: [{ label: 'None', value: 0 }, { label: '1 bar', value: 1 }, { label: '2 bars', value: 2 }], value: o0.countIn,
      onChange: v => actions.run('looper.setCountIn', { bars: v }, { source: 'click' }) });
    const snapChips = ui.chips({ label: 'Snap my playing to the grid during the take', options: [{ label: 'Off', value: false }, { label: 'On', value: true }], value: o0.snap,
      onChange: v => actions.run('looper.setSnap', { on: v }, { source: 'click' }) });
    const opt = (title, chips, note, wide, q) => h('div', { class: `lv-opt${wide ? ' wide' : ''}` }, h('h3', {}, title, q), chips.el, note ? h('p', {}, note) : null);
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Timed record options', ui.help('looper.options')),
      h('div', { class: 'card lv-opts' },
        opt('Part', partChips, 'Start switches the Orba to this part first.', true),
        opt('Bars to record', barsChips, 'Bars of 4 beats at the Orba’s tempo.'),
        opt('Count-in', countChips, 'Clicks from this computer, loudest on beat 1. Turn on speech in Settings to hear the count.', false, ui.help('looper.countIn')),
        opt('Snap my playing to the grid during the take', snapChips, 'Sets the part’s quantize to Grid for the take, then puts it back.', true, ui.help('looper.snap')))));

    // ---- the Orba's own buttons ----
    el.append(orbaButtons());

    // ---- hardware learning ----
    const closeChips = ui.chips({ label: 'How a timed take ends', options: CLOSE_PRESETS.map(p => ({ label: p.label, value: p.id })), value: o0.closePreset,
      onChange: v => actions.run('looper.setCloseSequence', { preset: v }, { source: 'click' }) });
    const obsBody = h('tbody');
    const obsRows = Array.from({ length: OBS_ROWS }, () => {
      const cells = Array.from({ length: 5 }, (_, i) => h('td', { class: i >= 3 ? 'num' : '' }, ''));
      obsBody.append(h('tr', {}, cells));
      return cells;
    });
    el.append(h('div', { class: 'section' }, h('h2', {}, 'How a timed take ends (experimental)', ui.help('looper.ending')),
      h('div', { class: 'card' },
        h('p', { class: 'lv-note', style: { margin: '0 0 12px' } }, 'The Orba has one record button. The guide says the 1st press records, the 2nd closes the loop and keeps overdubbing, and the 3rd stops overdubbing. This is not confirmed on hardware yet. If your takes end the wrong way, pick another ending here.'),
        h('p', { class: 'lv-note', style: { margin: '0 0 12px' } }, 'Seen once on your Orba: if nothing is played, the 2nd press throws the take away. So when no notes arrived and the Orba reports no loop, the app sends no more presses, because another press would start a new recording.'),
        closeChips.el,
        h('table', { class: 'data lv-obs', 'aria-label': 'What the Orba reported after each looper command, newest first' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Time'), h('th', {}, 'Sent'), h('th', {}, 'Why'), h('th', {}, 'Orba 0.3 s later'), h('th', {}, 'Loop flag'))),
          obsBody),
        h('p', { class: 'lv-note' }, 'Timed record and Overdub one pass write every command they send, with the state the Orba reported 0.3 s later, to looper/observations.ndjson in the app’s data folder. The state numbers are still being learned.'),
        h('div', { class: 'row', style: { marginTop: '12px' } }, ui.actionButton('looper.revealObservations', { label: 'Show the notes file' })))));

    // ---- paint ----
    let lastObsKey = '';
    const paintObs = ls => {
      const key = ls.observations.map(o => o.t + o.action).join('|');
      if (key === lastObsKey) return;
      lastObsKey = key;
      obsRows.forEach((cells, i) => {
        const o = ls.observations[i];
        const vals = o ? [new Date(o.t).toLocaleTimeString(), STEP_NAMES[o.action] || o.action, why(o), o.stateAfter ?? (o.readError ? 'no reply' : '—'), o.loopPresentAfter ?? '—']
          : [i === 0 ? 'Nothing logged yet.' : '', '', '', '', ''];
        cells.forEach((c, j) => { c.textContent = String(vals[j]); });
      });
    };

    const paintMeter = ls => { fill.style.width = `${(progress(ls) * 100).toFixed(1)}%`; };
    const frame = () => {
      raf = 0;
      const ls = eng.state;
      paintMeter(ls);
      if (ls.phase !== 'idle') raf = requestAnimationFrame(frame);
    };

    const paint = () => {
      const s = store.get();
      const ls = eng.state;
      const ds = s.device.state || {};
      const o = eng.options();
      const ok = s.device.status === 'ready';
      const control = ok && s.device.mode === 'control';
      const active = ls.phase !== 'idle';
      const activeName = PART_NAMES[PART_KEYS[ds.activePart]] || '—';
      const partLabel = o.part === 'active' ? `the active part (${activeName})` : PART_NAMES[o.part];

      band.dataset.phase = ls.phase;
      phaseEl.textContent = PHASE_TEXT[ls.phase] || ls.phase;
      if (ls.phase === 'countin') detailEl.textContent = ls.number ? `Count-in bar ${ls.bar} of ${ls.countInBars} · then ${plural(ls.bars, 'bar')} of ${ls.partName}` : `Getting ready: ${plural(ls.bars, 'bar')} of ${ls.partName}…`;
      else if (ls.phase === 'recording') detailEl.textContent = `Bar ${ls.bar} of ${ls.bars} · beat ${ls.beat} · ${ls.partName}`;
      else if (ls.phase === 'overdub') detailEl.textContent = `Bar ${ls.bar} of ${ls.bars} · beat ${ls.beat} · ${ls.partName}, one pass`;
      else if (ls.phase === 'closing') detailEl.textContent = 'Sending the close presses to the Orba…';
      else detailEl.textContent = ls.loop ? `Last take: ${plural(ls.loop.bars, 'bar')} of ${ls.loop.partName}. Overdub one pass knows its length.` : 'Choose the options below, then press Start.';

      numBox.classList.toggle('accent', ls.phase === 'countin' && ls.beat === 1);
      numEl.classList.remove('key');
      if (ls.phase === 'countin') { numEl.textContent = ls.number ?? '…'; numSub.textContent = ls.number ? `count-in · bar ${ls.bar}/${ls.countInBars}` : 'get ready'; }
      else if (ls.phase === 'recording' || ls.phase === 'overdub') { numEl.textContent = ls.bar || 1; numSub.textContent = `bar of ${ls.bars}`; }
      else if (ls.phase === 'closing') { numEl.textContent = '…'; numSub.textContent = 'closing'; }
      else { const k = prettyKey(ctx.keymap()['looper.timedRecord']); numEl.textContent = k || '—'; numEl.classList.add('key'); numSub.textContent = k ? 'press to start' : ''; }

      factsEl.textContent = ok
        ? `Orba looper: ${fmtState(ds.transportState)} · loop flag: ${ds.loopPresent ?? '—'} · ${fmtBpm(ds.tempo)} BPM · Orba metronome: ${METRO[ds.metronome] ?? '—'}`
        : 'Orba not connected.';
      hintEl.textContent = ls.warning
        || (!control ? 'Connect your Orba with control on to use the looper.' : '')
        || (active ? 'Tempo was read when you pressed Start; changing it during the take throws the timing off. Esc stops.' : '')
        || timedRecordBlock(ds)
        || (ds.metronome === 0 ? 'The Orba’s metronome is off, so after the count-in you will not hear a beat.' : '');

      const bpm = (ds.tempo || 12000) / 100;
      const secs = (o.bars * 4 * 60 / bpm).toFixed(1);
      if (ls.kind === 'timed' && active) summaryEl.textContent = `This take: ${ls.countInBars ? `${plural(ls.countInBars, 'bar')} of count-in, then ` : ''}${plural(ls.bars, 'bar')} of ${ls.partName} at ${Number(ls.bpm.toFixed(2))} BPM (${(ls.bars * 4 * ls.beatMs / 1000).toFixed(1)} s). Esc or Cancel stops it cleanly.`;
      else if (ls.kind === 'overdub' && active) summaryEl.textContent = `This pass: one time round the ${plural(ls.bars, 'bar')} loop on ${ls.partName}, then overdubbing stops by itself. Esc or Cancel stops it early.`;
      else summaryEl.textContent = `Start will ${o.countIn ? `count in ${plural(o.countIn, 'bar')}, then ` : ''}record ${plural(o.bars, 'bar')} of ${partLabel}${o.snap ? ' snapped to the grid' : ''}, close the loop and keep playing. At ${fmtBpm(ds.tempo || 12000)} BPM the take lasts ${secs} s.`;

      activeChip.textContent = `Active part (${activeName})`;
      partChips.set(o.part); barsChips.set(o.bars); countChips.set(o.countIn); snapChips.set(o.snap); closeChips.set(o.closePreset);

      paintMeter(ls);
      meter.setAttribute('aria-valuenow', String(Math.round(progress(ls) * 100)));
      paintObs(ls);
      for (const b of el.querySelectorAll('button[data-action]')) b.setAttribute('aria-disabled', String(!actions.isEnabled(b.dataset.action)));
      if (active && !raf && s.settings.motion !== 'reduced') raf = requestAnimationFrame(frame);
    };
    offs.push(store.subscribe(paint, ['device', 'settings']));
    offs.push(eng.subscribe(paint));
    paint();
  },
  unmount() {
    offs.forEach(f => f());
    offs = [];
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  },
};
