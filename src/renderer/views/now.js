// Play screen: the four parts, key + all 11 scales, tempo, quantize, metronome and the looper.
import { PART_KEYS, PART_NAMES, SCALES, NOTE_NAMES } from '../../core/registers.js';
import { rootOf, resolvePartNotes } from '../../core/scales.js';
import { PART_NOTES_NOTE, PART_NOTES_TITLE, PART_SCALE_KINDS, PART_SCALE_TITLE, PART_SCALE_NOTE, partScaleKind } from '../leadwords.js';
import { PARTS_UI, setActionDisabled } from '../ui.js';
// --- practice ---
import { padNamesBlock } from '../padnames.js';
// --- end practice ---

const CH_TO_PART = { 0: 'lead', 15: 'chord', 8: 'bass', 9: 'drum' };   // per-part MIDI mode channels
const QNAMES = ['As played', 'Grid', 'Swing'];

let offs = [];
export default {
  id: 'now', title: 'Play', icon: '◉',
  mount(el, ctx) {
    const { ui, store, device, actions } = ctx;
    const { h } = ui;
    const st = () => store.get().device.state;

    el.append(h('h1', { class: 'h1' }, 'Play', ui.help('play.screen')), h('p', { class: 'sub' }, 'Pick a part, set the key and tempo, and run the looper. Every control has a key shown on it.'));

    // ---- parts ----
    const tiles = {};
    // Four across on a normal window; two (or one) across at large UI scales (styles.css .cols-4).
    const partGrid = h('div', { class: 'grid cols-4' });
    for (const p of PARTS_UI) {
      const name = h('div', { class: 'tsound' }, '—');
      const meta = h('div', { class: 'tmeta' }, '');
      const dot = h('i', { class: 'activity', 'aria-hidden': 'true' });
      const t = h('button', { class: `tile part-${p.key}`, type: 'button', 'aria-pressed': 'false', 'aria-label': `${p.name} part` },
        h('span', { class: 'kb' }, String(p.pad)), h('div', { class: 'tname' }, p.name), name, meta, dot);
      t.addEventListener('click', () => actions.run(`part.${p.key}`, {}, { source: 'click' }));
      tiles[p.key] = { t, name, meta, dot };
      partGrid.append(t);
    }
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Parts', ui.help('play.parts')), partGrid));

    // ---- key & scale ----
    const keyChips = ui.chips({ label: 'Key', options: NOTE_NAMES.map((n, i) => ({ label: n, value: i })), value: rootOf(st().key),
      onChange: v => actions.run('key.set', { root: v }, { source: 'click' }) });
    const scaleChips = ui.chips({ label: 'Scale', options: SCALES.map((n, i) => ({ label: n, value: i })), value: st().scale,
      onChange: v => actions.run('key.set', { scale: v }, { source: 'click' }) });
    // Each part's choice of notes (key.partNotes, leadwords.js): saved at once; with Control on, also sent now. Works on
    // any firmware (the pad tables), so it is always shown.
    const notesNow = () => { const s = ctx.settings.get(); return resolvePartNotes(s.partNotes, typeof s.leadAllNotes === 'boolean' ? s.leadAllNotes : undefined); };
    const noteRows = {};
    const noteGrid = h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0, 120px) minmax(0, 1fr)' } });
    for (const p of PARTS_UI.filter(x => x.key !== 'drum')) {
      const c = ui.chips({ label: `${p.name} pads`, options: PART_SCALE_KINDS, value: notesNow()[p.key],
        onChange: kind => actions.run('key.partNotes', { part: p.key, kind }, { source: 'click' }) });
      noteRows[p.key] = c;
      noteGrid.append(h('div', { class: `tname part-${p.key}`, style: { alignSelf: 'center', fontWeight: 600, color: `var(--${p.key})` } }, p.name), c.el);
    }
    const notesBox = h('div', {}, h('h3', { style: { margin: '0 0 8px' } }, PART_NOTES_TITLE), noteGrid);
    // --- practice --- : what each pad plays (chord names on Chord, note names on Lead and Bass), under the choices.
    const padNamesUi = padNamesBlock(ctx);
    offs.push(padNamesUi.off);
    // --- end practice ---
    // Firmware 1.3 and later (partScale.set): each part's own scale on the Orba. Hidden, not greyed, on older firmware.
    const fwRows = {};
    const fwGrid = h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0, 120px) minmax(0, 1fr)' } });
    for (const p of PARTS_UI.filter(x => x.key !== 'drum')) {
      const c = ui.chips({ label: `${p.name} scale on the Orba`, options: PART_SCALE_KINDS, value: partScaleKind(st()[`partScale.${p.key}`]),
        onChange: kind => actions.run('partScale.set', { part: p.key, kind }, { source: 'click' }) });
      fwRows[p.key] = c;
      fwGrid.append(h('div', { class: `tname part-${p.key}`, style: { alignSelf: 'center', fontWeight: 600, color: `var(--${p.key})` } }, p.name), c.el);
    }
    const fwBox = h('div', { style: { margin: '16px 0 0' } }, h('h3', { style: { margin: '0 0 8px' } }, PART_SCALE_TITLE), fwGrid,
      h('p', { class: 'sub', style: { margin: '8px 0 0' } }, PART_SCALE_NOTE));
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Key and scale', ui.help('play.key')),
      h('div', { class: 'card' }, keyChips.el, h('div', { style: { height: '12px' } }), scaleChips.el, h('div', { style: { height: '16px' } }), notesBox, padNamesUi.el,
        h('p', { class: 'sub', style: { margin: '12px 0 0' } }, PART_NOTES_NOTE), fwBox,
        h('p', { class: 'sub', style: { margin: '8px 0 0' } }, 'Keys: K / Shift+K change the key, L / Shift+L change the scale.'))));

    // ---- tempo + timing ----
    const tempo = ui.stepper({ label: 'Tempo', value: Math.round((st().tempo ?? 12000) / 100), min: 50, max: 200,
      format: v => ({ main: v, sub: 'BPM' }),
      // The stepper shows its new value before the write. If the write was refused (repeat-press
      // guard, read-only) or failed, show the Orba's tempo again, so the next click steps from it.
      onChange: v => actions.run('tempo.set', { bpm: v }, { source: 'click' }).then(ok => { if (!ok) tempo.set(Math.round((st().tempo ?? 12000) / 100)); }) });
    const tap = ui.actionButton('tempo.tap', { label: 'Tap tempo', cls: 'big' });
    const metro = ui.chips({ label: 'Metronome', options: [{ label: 'Off', value: 0 }, { label: 'While recording', value: 1 }, { label: 'Always', value: 2 }], value: st().metronome,
      onChange: v => device.set('metronome', v).then(() => ui.status('Metronome changed.')).catch(e => ui.status(e.message, 'error')) });
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Tempo and metronome', ui.help('play.tempo')),
      h('div', { class: 'card row' }, tempo.el, tap, h('div', { style: { width: '20px' } }), metro.el)));

    // ---- quantize per part ----
    const qRows = {};
    const qGrid = h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0, 120px) minmax(0, 1fr)' } });
    for (const p of PARTS_UI) {
      const c = ui.chips({ label: `${p.name} quantize`, options: QNAMES.map((n, i) => ({ label: n, value: i })), value: st()[`quantize.${p.key}`],
        onChange: v => device.set(`quantize.${p.key}`, v).then(() => ui.status(`${p.name} quantize: ${QNAMES[v]}.`)).catch(e => ui.status(e.message, 'error')) });
      qRows[p.key] = c;
      qGrid.append(h('div', { class: `tname part-${p.key}`, style: { alignSelf: 'center', fontWeight: 600, color: `var(--${p.key})` } }, p.name), c.el);
    }
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Quantize (how the looper lines up your playing)', ui.help('play.quantize')), h('div', { class: 'card' }, qGrid)));

    // ---- looper ----
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Looper', ui.help('play.looper')),
      h('div', { class: 'card row' },
        ui.actionButton('looper.recordToggle', { label: '● Record / overdub', cls: 'rec big' }),
        ui.actionButton('transport.play', { label: '▶ Play', cls: 'big' }),
        ui.actionButton('transport.pause', { label: '❚❚ Pause', cls: 'big' }),
        h('div', { style: { flex: 1 } }),
        ui.actionButton('looper.eraseActive', { label: 'Erase part…', cls: 'danger' }),
        ui.actionButton('looper.eraseSong', { label: 'Erase song…', cls: 'danger' }))));

    // ---- paint ----
    const paint = s => {
      const ds = s.device.state;
      for (const p of PARTS_UI) {
        const tl = tiles[p.key];
        tl.t.setAttribute('aria-pressed', String(PART_KEYS[ds.activePart] === p.key));
        tl.name.textContent = ds[`${p.key}Name`] || '—';
        tl.meta.textContent = `Quantize: ${QNAMES[ds[`quantize.${p.key}`]] ?? '—'}`;
        qRows[p.key].set(ds[`quantize.${p.key}`]);
      }
      keyChips.set(rootOf(ds.key));
      scaleChips.set(ds.scale);
      const notes = notesNow();
      for (const [k, c] of Object.entries(noteRows)) c.set(notes[k]);
      const fwOn = ['lead', 'chord', 'bass'].some(k => device.supports?.(`partScale.${k}`));
      fwBox.hidden = !fwOn;
      if (fwOn) for (const [k, c] of Object.entries(fwRows)) c.set(partScaleKind(ds[`partScale.${k}`]));
      metro.set(ds.metronome);
      if (ds.tempo) tempo.set(Math.round(ds.tempo / 100));
      for (const b of el.querySelectorAll('button[data-action]')) setActionDisabled(b, !actions.isEnabled(b.dataset.action));
    };
    offs.push(store.subscribe(paint, ['device', 'settings']));
    paint(store.get());

    // activity lights from the performance stream
    offs.push(device.on('midi', d => {
      if ((d[0] & 0xf0) !== 0x90 || d[2] === 0) return;
      const part = CH_TO_PART[d[0] & 0x0f];
      const tl = part && tiles[part];
      if (!tl) return;
      tl.dot.classList.add('hot');
      clearTimeout(tl.timer);
      tl.timer = setTimeout(() => tl.dot.classList.remove('hot'), 120);
    }));
  },
  unmount() { offs.forEach(f => f()); offs = []; },
};
