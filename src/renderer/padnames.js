// "What the pads play" on the Play screen: the note of each Lead and Bass pad and the chord of each Chord pad, in
// the key and scale the Orba reports. The names come from the practice engine (ctx.engines.practice.padNames(),
// worked out in practice-core.js). Chord names are known for Major and Natural Minor only: in the other scales the
// Chord row shows the note each chord pad starts on, and the note under the table says so.
import { SCALES, NOTE_NAMES } from '../core/registers.js';

const ROWS = [['lead', 'Lead'], ['chord', 'Chord'], ['bass', 'Bass']];

/** -> { el, paint(), off() }: the block, its paint, and the store subscription's unsubscribe. */
export function padNamesBlock(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  const cells = {};
  const head = h('tr', {}, h('th', { scope: 'col', class: 'pn-part' }, h('span', { class: 'sr-only' }, 'Part')),
    ...Array.from({ length: 8 }, (_, i) => h('th', { scope: 'col' }, String(i + 1))));
  const rows = ROWS.map(([part, name]) => {
    cells[part] = Array.from({ length: 8 }, () => h('td', {}));
    return h('tr', { class: `part-${part}` }, h('th', { scope: 'row', class: 'pn-part' }, name), ...cells[part]);
  });
  const table = h('table', { class: 'pn-table' }, h('caption', { class: 'sr-only' }, 'What each pad plays'), h('thead', {}, head), h('tbody', {}, ...rows));
  const title = h('div', { class: 'pn-title' });
  const note = h('p', { class: 'pn-note' });
  const el = h('div', { class: 'pn' }, title, table, note);

  function paint() {
    const eng = ctx.engines?.practice;
    if (!eng?.padNames) { el.hidden = true; return; }
    let n;
    try { n = eng.padNames(); } catch { el.hidden = true; return; }
    el.hidden = false;
    for (const [part] of ROWS) n[part].forEach((t, i) => { if (cells[part][i].textContent !== t) cells[part][i].textContent = t; });
    const scale = SCALES[n.scale] ?? `Scale ${n.scale}`;
    title.textContent = `What the pads play in ${NOTE_NAMES[n.root] ?? ''} ${scale}`;
    const from = !n.chordKnown
      ? `In ${scale} the Chord row shows the note each chord pad starts on: which chords the Orba plays in this scale is not known yet. Major and Natural Minor show chord names.`
      : n.shapesFrom === 'sound' ? `Chord names come from your Chord sound, ${n.soundName}.`
        : 'Chord names are what most factory Chord sounds play.';
    note.textContent = `${from} Not checked on a real Orba yet.`;
  }
  // Also after new pad tables are written: a part's choice (Play) sends the same key and scale again, so no device value
  // changes and the store alone would leave the table one choice behind (review 2026-12-20).
  const offStore = store.subscribe(paint, ['device', 'settings', 'practice', 'library']);
  const offTables = ctx.device?.on?.('padTables', () => paint());
  const off = () => { offStore?.(); offTables?.(); };
  paint();
  // Simulated runs only (--practice=padnames): scroll the block into view for its screenshot.
  if (ctx.flags?.mock && ctx.flags.practice === 'padnames') setTimeout(() => { try { el.scrollIntoView({ block: 'end' }); } catch { /* gone */ } }, 2500);
  return { el, paint, off };
}
