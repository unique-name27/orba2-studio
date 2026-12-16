// Note history screen (id 'capture'): the app keeps the MIDI notes the Orba sends over USB for the
// last 15 minutes (never sound). Three giant "save what I just played" buttons, the paged
// take list (fixed rows) with Save / Save as / Replay / Stop, and crash recovery.
// --- history --- Also (history-view.js): Save one loop pass, a take's notes as a piano roll with beat cuts, and
// the sound recorder (a PC sound input to WAV, only while Record is on). Each opens in place of the take list.
// Everything here runs through actions (capture.*, history.*), so keys, the Remote, the pipe and the CLI work too.
import { PAGE_SIZE, GAP_CHOICES, RETAIN_MS } from '../engines/capture.js';
import { historyEntry, historyTakeCell, mountHistory } from '../history-view.js';   // --- history ---
import { savedPlace } from '../place.js';

const STYLE_ID = 'capture-view-style';
const CSS = `
.cv .chip { min-height: 64px; min-width: 64px; padding: 0 20px; font-size: 16px; }
.cv [aria-disabled="true"] { opacity: .45; cursor: not-allowed; }
.cv-banner { display: none; grid-template-columns: minmax(0, 1fr) auto; gap: 18px; align-items: center; margin: 0 0 22px; border: 2px solid var(--warn); }
.cv-banner.shown { display: grid; }
.cv-banner h3 { margin: 0 0 4px; font: 600 20px var(--font-display); color: var(--warn); }
.cv-banner.done h3 { color: var(--ok); }
.cv-banner p { margin: 0; color: var(--text-2); height: 44px; overflow: hidden; }
.cv-banner .row { flex-wrap: nowrap; }
.cv-banner .gone { visibility: hidden; }
.cv-band { display: grid; grid-template-columns: 48px minmax(0, 1fr); gap: 18px; align-items: center; padding: 14px 22px; }
/* A MIDI activity light: dim when quiet, lit for a moment when a note arrives. Never red. */
.cv-rec { justify-self: center; width: 14px; height: 14px; border-radius: 50%; background: var(--text-3); opacity: .5; transition: opacity .35s, background .35s; }
.cv-rec.hot { opacity: 1; background: var(--ok); transition: none; }
.cv-title { font: 600 22px/1.2 var(--font-display); }
.cv-only { color: var(--text-2); font-size: 15px; margin-top: 2px; }
.cv-facts { font-size: 18px; font-weight: 600; margin-top: 4px; height: 26px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cv-meter { height: 12px; border-radius: 6px; margin: 8px 0 6px; }
.cv-meter > i { background: var(--text-3); }
.cv-safety { font-size: 14px; color: var(--text-2); height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cv-safety.warn { color: var(--warn); }
.cv-saves { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--gap); margin: 14px 0 12px; }
.cv-saves .btn { min-height: 104px; height: 104px; font-size: 24px; flex-direction: column; gap: 4px; }
.cv-saves .btn .kb { font-size: 14px; }
.cv-last { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 16px; align-items: center; }
.cv-last .what { min-width: 0; }
.cv-last .what b, .cv-last .what small { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cv-last .what b { font-size: 17px; }
.cv-last .what small { color: var(--text-2); font-size: 14px; margin-top: 3px; }
.cv-last .row { flex-wrap: nowrap; }
.cv-head { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-bottom: 14px; }
.cv-head .lbl { color: var(--text-2); font-weight: 600; }
.cv-head .grow { flex: 1; }
.cv-list { display: grid; gap: 8px; }
.cv-take { position: relative; display: grid; grid-template-columns: 104px minmax(110px, 1.2fr) 74px 74px minmax(130px, 1.4fr) auto; gap: 12px;
  align-items: center; height: 84px; padding: 0 10px 0 14px; border-radius: var(--radius-sm); background: var(--panel-2); border: 2px solid transparent; }
.cv-take.open { border-color: var(--line); }
.cv-take.playing { border-color: var(--accent); }
.cv-take.empty { background: transparent; border: 2px dashed var(--line); }
.cv-take.empty > :not(.cv-msg) { visibility: hidden; }
.cv-msg { position: absolute; inset: 0; display: none; align-items: center; padding: 0 18px; color: var(--text-2); }
.cv-take.none .cv-msg { display: flex; }
.cv-cell { min-width: 0; }
.cv-cell b { display: block; font: 600 18px var(--font-display); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cv-cell small { display: block; color: var(--text-3); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cv-cell small.live { color: var(--text-2); font-weight: 600; }
.cv-parts { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 14px; color: var(--text-2); max-height: 44px; overflow: hidden; min-width: 0; }
.cv-parts span { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.cv-parts i { width: 14px; height: 14px; border-radius: 50%; display: inline-block; flex: none; }
.cv-btns { display: flex; gap: 8px; }
.cv-btns .btn { padding: 0 14px; }
.cv-btns .btn.on { background: color-mix(in srgb, var(--accent) 22%, var(--panel)); }
.cv-pager { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 14px; align-items: center; margin-top: 12px; }
.cv-pager .info { text-align: center; color: var(--text-2); }
.cv-note { font-size: 14px; color: var(--text-2); margin: 12px 0 0; }
`;

const PART_COLOR = { lead: 'var(--lead)', chord: 'var(--chord)', bass: 'var(--bass)', drum: 'var(--drum)' };
const pad2 = n => String(n).padStart(2, '0');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const clock = ms => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${pad2(s % 60)}`; };
const span = ms => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${(s / 60).toFixed(1)} min`; };
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)} h ${m % 60} min ago`;
}
function when(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return 'an earlier session';
  return new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
const dirOf = p => String(p || '').replace(/[\\/][^\\/]*$/, '');

let offs = [];
export default {
  id: 'capture', title: 'Note history', icon: '♪',
  mount(el, ctx) {
    const { ui, store, device, actions } = ctx;
    const { h } = ui;
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    el.classList.add('cv');
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
    const btn = (label, { cls = '', aria, onClick } = {}) => {
      const b = h('button', { class: `btn ${cls}`, type: 'button', 'aria-label': aria }, label);
      b.addEventListener('click', onClick);
      return b;
    };
    const off = (b, v) => b.setAttribute('aria-disabled', String(!!v));
    // Only touch text that changed: live regions would otherwise re-announce every second.
    const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };

    el.append(h('h1', { class: 'h1' }, 'Note history', ui.help('history.screen')),
      h('p', { class: 'sub' }, `The notes you play on the Orba are kept for ${RETAIN_MS / 60000} minutes, so you can save a good idea after you played it. Only the notes the Orba sends over USB (MIDI): no sound is kept here. Sound is recorded only by Record the sound, while you record.`));   // --- history --- wording

    if (!store.get().capture) {
      el.append(h('div', { class: 'empty' }, 'Note history did not start, so no notes are being kept right now. Restart the app; if this stays, look at Diagnostics.'));
      return;
    }

    // ---- crash recovery banner (stays in place once shown, so buttons never jump) ----
    let bannerShown = false;
    let recName = null;
    const bTitle = h('h3', {}, '');
    const bText = h('p', {}, '');
    const bRecover = btn('Recover and save', { cls: 'primary big', onClick: () => {
      if (recName) run('capture.recover', { name: recName });
      else run('capture.revealLast');
    } });
    const bLater = btn('Ask me next time', { cls: 'big', onClick: () => { if (recName) run('capture.recoverLater'); } });
    const bSkip = btn('Do not recover…', { cls: 'danger big', onClick: () => { if (recName) run('capture.recoverSkip', { name: recName }); } });
    const banner = h('div', { class: 'card cv-banner', role: 'region', 'aria-label': 'Recover after the app closed', 'aria-live': 'polite' },
      h('div', {}, bTitle, bText), h('div', { class: 'row' }, bRecover, bLater, bSkip));
    el.append(banner);

    // ---- note history indicator (a MIDI activity light, not a record light) ----
    const recDot = h('div', { class: 'cv-rec', 'aria-hidden': 'true' });
    const facts = h('div', { class: 'cv-facts' }, '');
    const meterFill = h('i', {});
    const safety = h('div', { class: 'cv-safety' }, '');
    el.append(h('div', { class: 'card cv-band', role: 'region', 'aria-label': 'Note history: MIDI notes only' },   // --- history --- wording
      recDot,
      h('div', { style: { minWidth: 0 } },
        h('div', { class: 'cv-title' }, 'Keeping notes, not sound', ui.help('history.keeping')),
        h('div', { class: 'cv-only' }, 'MIDI notes from the Orba only, no audio. The microphone is used only by Record the sound.'),   // --- history --- wording
        facts,
        h('div', { class: 'meter cv-meter', role: 'img', 'aria-label': 'How much of the 15 minutes is filled' }, meterFill),
        safety)));

    // ---- giant save buttons ----
    const saves = [
      ui.actionButton('capture.saveLast30', { label: 'Save last 30 s', cls: 'primary' }),
      ui.actionButton('capture.saveLast2', { label: 'Save last 2 min', cls: 'primary' }),
      ui.actionButton('capture.saveLast5', { label: 'Save last 5 min', cls: 'primary' }),
    ];
    // Keep the three labels on one line even when a button has no key assigned.
    for (const b of saves) if (!b.querySelector('.kb')) b.append(h('span', { class: 'kb', 'aria-hidden': 'true', style: { visibility: 'hidden' } }, '-'));
    el.append(h('div', { class: 'cv-saves' }, ...saves));
    el.append(...[historyEntry(ctx)].filter(Boolean));   // --- history --- Save one loop pass, a take's notes, Record the sound

    // ---- last saved ----
    const lastName = h('b', {}, '');
    const lastMeta = h('small', {}, '');
    el.append(h('div', { class: 'card cv-last', 'aria-live': 'polite' },
      h('div', { class: 'what' }, lastName, lastMeta),
      h('div', { class: 'row' },
        ui.actionButton('capture.revealLast', { label: 'Show in folder' }),
        ui.actionButton('capture.saveAs', { label: 'Save last 2 min as…', args: { seconds: 120 } }),
        ui.actionButton('capture.openFolder', { label: 'Open captures folder' }))));

    // ---- takes ----
    const gap = ui.chips({ label: 'Pause that starts a new take', options: GAP_CHOICES.map(v => ({ label: `${v} s`, value: v })), value: store.get().capture.gapSec,
      onChange: v => run('capture.setGap', { sec: v }) });
    const rows = [];
    const list = h('div', { class: 'cv-list', role: 'list', 'aria-label': 'Takes, newest first' });
    for (let i = 0; i < PAGE_SIZE; i++) {
      const r = { id: null };
      r.num = h('b', {}, ''); r.tag = h('small', {}, '');
      r.time = h('b', {}, ''); r.ago = h('small', {}, '');
      r.len = h('b', {}, ''); r.notes = h('b', {}, '');
      r.parts = h('div', { class: 'cv-parts' });
      r.save = btn('Save', { onClick: () => { if (r.id != null) run('capture.saveTake', { id: r.id }); } });
      r.saveAs = btn('Save as…', { onClick: () => { if (r.id != null) run('capture.saveAs', { id: r.id }); } });
      r.replay = btn('▶ Replay', { onClick: () => { if (r.id != null) run('capture.replay', { id: r.id }); } });
      r.stop = btn('■ Stop', { onClick: () => run('capture.replayStop') });
      r.msg = h('div', { class: 'cv-msg' }, 'No takes yet. Play the Orba and each phrase shows up here as a take.');
      r.el = h('div', { class: 'cv-take empty', role: 'listitem' },
        (r.cell = ctx.store.get().history ? historyTakeCell(ctx, () => r.id, r.num, r.tag) : h('div', { class: 'cv-cell' }, r.num, r.tag)),   // --- history ---
        h('div', { class: 'cv-cell' }, r.time, r.ago),
        h('div', { class: 'cv-cell' }, r.len, h('small', {}, 'long')),
        h('div', { class: 'cv-cell' }, r.notes, h('small', {}, 'notes')),
        r.parts,
        h('div', { class: 'cv-btns' }, r.save, r.saveAs, r.replay, r.stop),
        r.msg);
      rows.push(r);
      list.append(r.el);
    }
    const pageInfo = h('div', { class: 'info', role: 'status' }, '');
    const newer = btn('◀ Newer takes', { onClick: () => run('capture.takesNewer') });
    const older = btn('Older takes ▶', { onClick: () => run('capture.takesOlder') });
    el.append(h('div', { class: 'section', style: { marginTop: '20px' } }, h('h2', {}, 'Takes', ui.help('history.takes')),
      h('div', { class: 'card' },
        h('div', { class: 'cv-head' }, h('span', { class: 'lbl' }, 'New take after a pause of', ui.help('history.gap')), gap.el, h('span', { class: 'grow' }),
          ui.actionButton('capture.newTake', { label: 'Start a new take now' })),
        list,
        h('div', { class: 'cv-pager' }, newer, pageInfo, older),
        h('p', { class: 'cv-note' }, 'Replay plays a take through the Orba’s own sounds, each part on its own USB port, or on its own MIDI channel when the Orba shows one shared port (firmware 1.1.17 and later). This has not been tried on your Orba yet. Stop, Esc or Stop all sound (X) ends it.'))));

    // ---- paint ----
    const fillRow = (r, tk, c, ready, noTakes) => {
      r.el.classList.toggle('empty', !tk);
      r.el.classList.toggle('none', !tk && noTakes && r === rows[0]);
      r.id = tk ? tk.id : null;
      if (!tk) { r.el.removeAttribute('aria-label'); return; }
      const playing = c.replaying === tk.id;
      r.el.classList.toggle('open', !!tk.open);
      r.el.classList.toggle('playing', playing);
      put(r.num, `Take ${tk.id}`);
      put(r.tag, tk.open ? 'Still playing' : 'Finished');
      r.tag.className = tk.open ? 'live' : '';
      put(r.time, clock(tk.wall));
      put(r.ago, ago(tk.wall));
      put(r.len, dur(tk.durationMs));
      put(r.notes, String(tk.notes));
      const partsText = tk.parts.map(p => p.name).join(', ') || 'no parts';
      if (r.parts.dataset.v !== partsText) {
        r.parts.dataset.v = partsText;
        ui.clear(r.parts).append(...(tk.parts.length ? tk.parts : [{ key: '', name: '—' }]).map(p =>
          h('span', {}, h('i', { style: { background: PART_COLOR[p.key] || 'var(--text-3)' }, 'aria-hidden': 'true' }), p.name)));
      }
      r.el.setAttribute('aria-label', `Take ${tk.id}${tk.open ? ', still playing' : ''}, started ${clock(tk.wall)}, ${dur(tk.durationMs)} long, ${plural(tk.notes, 'note')}, ${partsText}`);
      r.save.setAttribute('aria-label', `Save take ${tk.id}`);
      if (r.cell.tagName === 'BUTTON') r.cell.setAttribute('aria-label', `See the notes of take ${tk.id}${tk.open ? ', still playing' : ''}`);   // --- history ---
      r.saveAs.setAttribute('aria-label', `Save take ${tk.id} as, choose the file name`);
      r.replay.setAttribute('aria-label', `Replay take ${tk.id} on the Orba`);
      r.stop.setAttribute('aria-label', `Stop replaying take ${tk.id}`);
      put(r.replay.firstChild, playing ? '▶ Replaying' : '▶ Replay');
      r.replay.classList.toggle('on', playing);
      off(r.replay, tk.open || !ready);
      off(r.stop, !playing);
    };

    const paint = s => {
      const c = s.capture;
      if (!c) return;
      const ready = s.device?.status === 'ready';

      // banner
      const rec = c.recovery?.[0] || null;
      if (rec) bannerShown = true;
      banner.classList.toggle('shown', bannerShown);
      recName = rec ? rec.name : null;
      banner.classList.toggle('done', bannerShown && !rec && !c.recoveryHidden);
      if (rec) {
        const more = c.recovery.length - 1;
        put(bTitle, 'The app closed unexpectedly. Recover what you played?');
        put(bText, `${plural(rec.notes, 'note')} from ${when(rec.startedAt)} are still in the safety copy. Recover saves them as a MIDI file in Captures.${more > 0 ? ` ${more} more session${more === 1 ? ' is' : 's are'} waiting after this one.` : ''}`);
        put(bRecover.firstChild, 'Recover and save');
        bRecover.classList.remove('gone'); bLater.classList.remove('gone'); bSkip.classList.remove('gone');
      } else if (bannerShown && c.recoveryHidden) {
        put(bTitle, 'Recovery is waiting for next time');
        put(bText, 'You will be asked again the next time the app starts. Nothing was deleted.');
        bRecover.classList.add('gone'); bLater.classList.add('gone'); bSkip.classList.add('gone');
      } else if (bannerShown) {
        put(bTitle, 'Nothing left to recover');
        put(bText, c.lastSaved ? `Last saved: ${c.lastSaved.name}` : 'All sessions that closed unexpectedly are handled.');
        put(bRecover.firstChild, 'Show in folder');
        bRecover.classList.toggle('gone', !c.lastSaved);
        bLater.classList.add('gone'); bSkip.classList.add('gone');
      }

      // indicator
      put(facts, `${span(c.spanMs)} kept · ${plural(c.notes, 'note')} · ${plural(c.takes.length, 'take')} · kept on this PC for ${RETAIN_MS / 60000} min`);
      meterFill.style.width = `${Math.round(100 * Math.min(1, c.spanMs / (c.retainMs || RETAIN_MS)))}%`;
      put(safety, c.journalOk
        ? 'A safety copy of the notes is saved every second, so a crash does not lose what you played.'
        : 'The safety copy could not be written. Saving MIDI files still works.');
      safety.classList.toggle('warn', !c.journalOk);

      // last saved
      if (c.lastSaved) {
        put(lastName, `Last saved: ${c.lastSaved.name}`);
        put(lastMeta, `${plural(c.lastSaved.notes, 'note')} · ${clock(c.lastSaved.at)} · ${dirOf(c.lastSaved.path)}`);
      } else {
        put(lastName, 'Nothing saved yet in this session');
        put(lastMeta, `Saved files go to ${savedPlace(ctx.flags, 'Captures')}.`);
      }

      // takes
      gap.set(c.gapSec);
      const start = c.page * c.pageSize;
      rows.forEach((r, i) => fillRow(r, c.takes[start + i] || null, c, ready, c.takes.length === 0));
      put(pageInfo, c.takes.length ? `Page ${c.page + 1} of ${c.pages} · ${plural(c.takes.length, 'take')}` : 'No takes yet');
      off(newer, c.page <= 0);
      off(older, c.page >= c.pages - 1);

      for (const b of el.querySelectorAll('button[data-action]')) b.setAttribute('aria-disabled', String(!actions.isEnabled(b.dataset.action)));
    };
    offs.push(store.subscribe(paint, ['capture', 'device']));
    paint(store.get());

    // the big dot lights up with every note the Orba plays
    let hotTimer = null;
    offs.push(device.on('midi', d => {
      if ((d[0] & 0xf0) !== 0x90 || d[2] === 0) return;
      recDot.classList.add('hot');
      clearTimeout(hotTimer);
      hotTimer = setTimeout(() => recDot.classList.remove('hot'), 140);
    }));
    offs.push(() => clearTimeout(hotTimer));
    offs.push(mountHistory(el, ctx));   // --- history --- the piano roll and the sound recorder, in place of the list
  },
  unmount() { offs.forEach(f => f()); offs = []; },
};
