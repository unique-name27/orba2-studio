// Songs screen (id 'songs'; the engine is engines/songs.js). One step at a time, with one big main button in the
// same place (bottom right) on every step; while something plays, that button is Stop.
//   list   -> the Orba songs on this PC (saved copies of the Orba's song first), paged; a row opens the song.
//             Main: Save my Orba's song. Up top: Play a MIDI file, Look again.
//   song   -> one song: tempo, key, the four sounds (on the Orba or not) and the loops. Main: Play it on my Orba.
//             Also: Save as MIDI file.
//   save   -> reading the Orba's song, then what happened. Main: Open it (or Try again).
//   midi   -> the MIDI files of the folder pressed (Music, Documents, Downloads, Desktop), paged.
//   routes -> one MIDI file: where each track plays, which tempo, and (when this version has them) the PC pad sounds.
//             Main: Play it.
// A press that cannot run now is hidden, and the line in its place says why. Everything runs through songs.* actions.
import { keyText, loopParts } from '../../core/artisong.js';
import { EAR_NOTE, NOTES_ONLY, SAVE_NOT_TRIED, NO_DROPPED_MIDI, whenText } from '../engines/songs.js';
import { prettyKey } from '../input.js';
import { savedPlace } from '../place.js';

const ROW_H = 88, FILE_H = 72, LANE_H = 92, GAP = 8;
const PART_ORDER = ['drum', 'bass', 'chord', 'lead'];
const CLS = { drum: 'part-drum', bass: 'part-bass', chord: 'part-chord', lead: 'part-lead' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const andList = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const sizeText = n => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
const timeText = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

let el = null, ctx = null, eng = null, offs = [], ro = null, root = null, lastFocusKey = null;

/** Which parts have a loop, and how long: "Loops: Drums, Chords and Lead (4 bars)" or "Loops: Drums 4 bars, Lead 2 bars". */
function loopsText(song) {
  const loops = loopParts(song);
  if (!loops.length) return 'No loops';
  const bars = [...new Set(loops.map(p => p.loop.bars))];
  return bars.length === 1 ? `Loops: ${andList(loops.map(p => p.name))} (${plural(bars[0], 'bar')})`
    : `Loops: ${loops.map(p => `${p.name} ${plural(p.loop.bars, 'bar')}`).join(', ')}`;
}
/** Facts of a song in one line: "60 BPM · G Major · Loops: Drums, Chords and Lead (4 bars)". */
function songFacts(row) {
  const s = row.song;
  return [s.tempo ? `${Math.round(s.tempo * 10) / 10} BPM` : '', keyText(s), loopsText(s)].filter(Boolean).join(' · ');
}
function soundsLine(row) {
  const states = row.song.parts.filter(p => p.preset?.fileName).map(p => eng.soundState(p.part, p.preset));
  const on = states.filter(x => x.onOrba === true).length, off = states.filter(x => x.onOrba === false).length, unk = states.filter(x => x.onOrba === null).length;
  const names = states.map(x => x.name).join(', ') || 'No sounds named';
  const counts = [on ? `${on} on your Orba` : '', off ? `${off} not on it` : '', unk ? `${unk} not checked yet` : ''].filter(Boolean).join(', ');
  return { names, counts };
}

function btn(key, label, onPress, { cls = '', aria, title } = {}) {
  const b = ctx.ui.h('button', { class: `btn ${cls}`, type: 'button', 'data-k': key, 'aria-label': aria || null, title: title || null }, label);
  b.addEventListener('click', onPress);
  return b;
}
const run = (id, args = {}) => () => ctx.actions.run(id, args, { source: 'click' });

function mainSpot(s) {
  const { h } = ctx.ui;
  const play = s.songs.play;
  if (play && play.kind !== 'setup') return btn('main', 'Stop', run('songs.stop'), { cls: 'primary big sg-mainbtn', aria: `Stop ${play.title}` });
  if (play?.kind === 'setup') return h('p', { class: 'sg-why', role: 'status' }, 'Setting up the song on your Orba…');
  const st = s.songs.step;
  if (st === 'list') {
    // The web version never reads the Orba's files, so there is no Save my Orba's song (docs/WEB.md).
    if (ctx.flags?.web) return btn('main', 'Play a MIDI file', run('songs.midi'), { cls: 'primary big sg-mainbtn' });
    const why = eng.saveWhy();
    return why ? h('p', { class: 'sg-why' }, `Save my Orba’s song: ${why}`) : btn('main', 'Save my Orba’s song', run('songs.saveFromOrba'), { cls: 'primary big sg-mainbtn', title: 'Read the song on your Orba and keep a dated copy on this PC' });
  }
  if (st === 'song') {
    const row = eng.openRow();
    if (!row) return h('p', { class: 'sg-why' }, 'Pick a song first.');
    const why = eng.playWhy();
    const label = row.loops ? 'Play it on my Orba' : 'Set it up on my Orba';
    return why ? h('p', { class: 'sg-why' }, `${label}: ${why}`) : btn('main', label, run('songs.play'), { cls: 'primary big sg-mainbtn' });
  }
  if (st === 'save') {
    const sv = s.songs.save;
    if (!sv || sv.phase === 'reading') return h('p', { class: 'sg-why', role: 'status' }, 'This takes a few seconds. It cannot be stopped halfway.');
    if (sv.phase === 'done' && sv.rowId) return btn('main', 'Open it', run('songs.open', { id: sv.rowId }), { cls: 'primary big sg-mainbtn' });
    const why = eng.saveWhy();
    return why ? h('p', { class: 'sg-why' }, why) : btn('main', 'Try again', run('songs.saveFromOrba'), { cls: 'primary big sg-mainbtn' });
  }
  if (st === 'midi') return h('p', { class: 'sg-why' }, s.songs.midi.files.length ? 'Press a file to open it.' : 'Press a folder to see its MIDI files.');
  if (st === 'routes') {
    const why = eng.midiWhy();
    return why ? h('p', { class: 'sg-why' }, `Play it: ${why}`) : btn('main', 'Play it', run('songs.midiPlay'), { cls: 'primary big sg-mainbtn' });
  }
  return h('span', {});
}

function pager(s, { n, page, prev, next, what }) {
  const { h } = ctx.ui;
  if (n <= 1) return [];
  const out = [];
  if (page > 0) out.push(btn('prev', '‹', run(prev), { cls: 'sg-pg', aria: `Previous page of ${what}` }));
  out.push(h('span', { class: 'sg-pageinfo' }, `Page ${page + 1} of ${n}`));   // the status line says the new page
  if (page < n - 1) out.push(btn('next', '›', run(next), { cls: 'sg-pg', aria: `Next page of ${what}` }));
  return out;
}

// ---- the steps ------------------------------------------------------------------------------------
function listStep(s, body, head, left) {
  const { h } = ctx.ui;
  const sg = s.songs;
  head.title.textContent = 'Songs';
  const counts = sg.rows.length ? `${plural(sg.rows.length, 'song')} on this PC` : '';
  head.sub.textContent = sg.scan.phase === 'scanning' ? 'Looking for songs on this PC…'
    : sg.scan.phase === 'failed' ? sg.scan.error
    : ctx.flags?.web ? 'Play a MIDI file on your Orba: drag it from your computer onto this page, then press Play a MIDI file.'
    : `${counts}${counts ? '. ' : ''}Press a song to see it, play it on your Orba or save it as a MIDI file.`;
  // The web version has no song list (it cannot read this computer's folders): Play a MIDI file is its main button.
  if (!ctx.flags?.web) head.tools.append(btn('tomidi', 'Play a MIDI file', run('songs.midi')), btn('rescan', 'Look again', run('songs.rescan'), { title: 'Look for songs on this PC again' }));
  const list = h('div', { class: 'sg-list', role: 'list', 'aria-label': 'Songs on this PC' });
  body.append(list);
  if (sg.scan.phase !== 'done' && !sg.rows.length) {
    list.append(h('div', { class: 'empty sg-empty' }, sg.scan.phase === 'failed' ? 'The songs could not be read. Press Look again.' : 'Looking for songs…'));
  } else if (!sg.rows.length) {
    list.append(h('div', { class: 'empty sg-empty' }, ctx.flags?.web
      ? 'This page cannot see the Orba songs on this computer: the desktop app plays those. You can play a MIDI file here: drop one on this page.'
      : 'No Orba songs on this PC yet. Artiphon Connect keeps them in Documents › Artiphon › Common › Songs. Save my Orba’s song keeps a copy of the song on your Orba here.'));
  }
  const n = eng.pageCount(sg.rows.length, sg.pageSize);
  const page = Math.min(sg.page, n - 1);
  for (const row of sg.rows.slice(page * sg.pageSize, (page + 1) * sg.pageSize)) {
    const { names, counts: on } = soundsLine(row);
    const where = row.kind === 'saved' ? `Saved from my Orba · ${whenText(row.savedAt)}` : row.places.join(' · ');
    const b = btn(`row:${row.id}`, '', run('songs.open', { id: row.id }), { cls: 'sg-row', aria: `${row.title}. ${where}. ${songFacts(row)}. Sounds: ${names}${on ? ` (${on})` : ''}.` });
    b.append(
      h('span', { class: 'sg-r1' }, h('b', {}, row.title), h('span', { class: 'sg-src' }, where)),
      h('span', { class: 'sg-r2' }, songFacts(row)),
      h('span', { class: 'sg-r3' }, `Sounds: ${names}`, on ? h('span', { class: 'sg-on' }, ` · ${on}`) : null));
    list.append(h('div', { role: 'listitem' }, b));
  }
  left.append(...pager(s, { n, page, prev: 'songs.pagePrev', next: 'songs.pageNext', what: 'songs' }));
  return { fit: list, rowH: ROW_H, set: k => eng.setPageSize(k) };
}

function songStep(s, body, head, left, mid) {
  const { h } = ctx.ui;
  const row = eng.openRow();
  if (!row) { head.title.textContent = 'Songs'; head.sub.textContent = 'That song is no longer in the list.'; left.append(btn('back', 'Back', run('songs.back'))); return null; }
  const song = row.song;
  head.title.textContent = row.title;
  head.sub.textContent = `${row.kind === 'saved' ? `Saved from my Orba · ${whenText(row.savedAt)}` : row.places.join(' · ')} · ${songFacts(row)}`;
  const grid = h('div', { class: 'sg-parts', role: 'list', 'aria-label': `The four parts of ${row.title}` });
  for (const part of PART_ORDER) {
    const p = song.parts.find(x => x.part === part);
    const st = eng.soundState(part, p?.preset);
    const loop = p?.loop?.hasLoop ? `Loop: ${plural(p.loop.bars, 'bar')}, ${plural(p.loop.decode.notes.length, 'note')}` : 'No loop';
    grid.append(h('div', { class: 'sg-part', role: 'listitem', 'aria-label': `${p?.name || part}: ${st.name || 'no sound'}, ${st.words}. ${loop}.` },
      h('span', { class: `sg-pn ${CLS[part]}` }, p?.name || part),
      h('span', { class: 'sg-ps' }, st.name || 'No sound named'),
      h('span', { class: `sg-pst ${st.onOrba === true ? 'ok' : st.onOrba === false ? 'off' : 'unk'}` }, st.words),
      h('span', { class: 'sg-pl' }, loop)));
  }
  body.append(grid);
  const undoKey = prettyKey(ctx.keymap?.()?.undo) || 'U';
  const notes = [`${row.loops ? 'Play it' : 'Set it up'} sets your Orba’s sounds, tempo and key to this song’s. Undo (${undoKey}) puts them back, one change for each press.`, EAR_NOTE];
  if (row.loops) notes.push(NOTES_ONLY);
  for (const pr of song.problems.slice(0, 2)) notes.push(pr);
  body.append(h('div', { class: 'sg-notes' }, ...notes.map(t => h('p', {}, t))));
  left.append(btn('back', 'Back', run('songs.back'), { aria: 'Back to the song list' }));
  if (row.loops) mid.append(btn('savemidi', 'Save as MIDI file', run('songs.saveMidi'), { title: `Save the loops as a MIDI file in ${savedPlace(ctx.flags, 'Songs as MIDI')}` }));
  else mid.append(h('p', { class: 'sg-mid-why' }, 'No loops, so there is no MIDI file to save.'));
  return null;
}

function saveStep(s, body, head, left) {
  const { h } = ctx.ui;
  const sv = s.songs.save || { phase: 'reading', text: 'Reading the song on your Orba…' };
  head.title.textContent = 'Save my Orba’s song';
  head.sub.textContent = `The app reads the song your Orba keeps right now and keeps a dated copy on this PC. It only reads. ${SAVE_NOT_TRIED}`;
  body.append(h('div', { class: `sg-state ${sv.phase}`, role: 'status', 'aria-live': 'polite' }, sv.text));
  if (sv.phase !== 'reading') left.append(btn('back', 'Back', run('songs.back'), { aria: 'Back to the song list' }));
  return null;
}

function midiStep(s, body, head, left) {
  const { h } = ctx.ui;
  const m = s.songs.midi;
  head.title.textContent = 'Play a MIDI file';
  head.sub.textContent = ctx.flags?.web ? 'Drag a MIDI file (.mid) from your computer onto this page, then press Dropped on this page.'
    : 'Press a folder. The app shows the MIDI files in it and in the folders inside it (two levels).';
  const folders = h('div', { class: 'sg-folders', role: 'group', 'aria-label': 'Folders' });
  for (const [key, label] of eng.MIDI_FOLDERS) {
    const b = btn(`folder:${key}`, label, run('songs.midiFolder', { key }), { cls: m.folder === key ? 'on' : '' });
    b.setAttribute('aria-pressed', String(m.folder === key));
    folders.append(b);
  }
  body.append(folders);
  const list = h('div', { class: 'sg-list', role: 'list', 'aria-label': 'MIDI files' });
  body.append(list);
  if (m.phase === 'listing') list.append(h('div', { class: 'empty sg-empty' }, 'Looking…'));
  else if (m.phase === 'failed') list.append(h('div', { class: 'empty sg-empty' }, m.error || 'This folder could not be read.'));
  else if (m.phase === 'listed' && !m.files.length) list.append(h('div', { class: 'empty sg-empty' }, m.folder === 'dropped' ? NO_DROPPED_MIDI : 'No MIDI files here. Press another folder.'));
  const n = eng.pageCount(m.files.length, m.pageSize);
  const page = Math.min(m.page, n - 1);
  for (const f of m.files.slice(page * m.pageSize, (page + 1) * m.pageSize)) {
    const b = btn(`file:${f.token}`, '', run('songs.midiOpen', { token: f.token }), { cls: 'sg-row sg-file', aria: `${f.name}, in ${f.where}, ${sizeText(f.size)}` });
    b.append(h('span', { class: 'sg-r1' }, h('b', {}, f.name), h('span', { class: 'sg-src' }, sizeText(f.size))), h('span', { class: 'sg-r2' }, f.where));
    list.append(h('div', { role: 'listitem' }, b));
  }
  left.append(btn('back', 'Back', run('songs.back'), { aria: 'Back to the song list' }), ...pager(s, { n, page, prev: 'songs.midiPagePrev', next: 'songs.midiPageNext', what: 'MIDI files' }));
  return { fit: list, rowH: FILE_H, set: k => eng.setMidiPageSize(k) };
}

function chip(key, label, pressed, onPress, aria) {
  const b = ctx.ui.h('button', { class: 'chip', type: 'button', role: 'radio', 'aria-checked': String(pressed), 'aria-pressed': String(pressed), 'data-k': key, 'aria-label': aria || null }, label);
  b.addEventListener('click', onPress);
  return b;
}

function routesStep(s, body, head, left, mid) {
  const { h } = ctx.ui;
  const m = s.songs.midi;
  const f = m.file;
  if (!f) { head.title.textContent = 'Play a MIDI file'; head.sub.textContent = 'Pick a MIDI file first.'; left.append(btn('back', 'Back', run('songs.back'))); return null; }
  head.title.textContent = f.name;
  head.sub.textContent = `${f.where} · ${plural(f.lanes.length, 'track')} · ${plural(f.notes, 'note')} · ${timeText(f.seconds)} · ${f.tempoBpm} BPM`;
  const lanesBox = h('div', { class: 'sg-lanes', role: 'list', 'aria-label': 'Where each track plays' });
  const side = h('div', { class: 'sg-side' });
  body.append(h('div', { class: 'sg-rgrid' }, lanesBox, side));
  const n = eng.pageCount(f.lanes.length, m.lanePageSize);
  const page = Math.min(m.lanePage, n - 1);
  for (const l of f.lanes.slice(page * m.lanePageSize, (page + 1) * m.lanePageSize)) {
    const cur = eng.routeOf(l.id);
    const group = h('div', { class: 'chips sg-route', role: 'radiogroup', 'aria-label': `${l.name}, channel ${l.channel + 1}: plays on` });
    for (const part of ['drum', 'bass', 'chord', 'lead', 'off']) {
      const c = chip(`route:${l.id}:${part}`, eng.PART_LABEL[part], cur === part, run('songs.midiRoute', { lane: l.id, part }), `${l.name}: ${eng.PART_LABEL[part]}`);
      if (part !== 'off') c.classList.add(CLS[part]);
      group.append(c);
    }
    lanesBox.append(h('div', { class: 'sg-lane', role: 'listitem' }, h('div', { class: 'sg-lane-t' }, h('b', {}, l.name), ` · channel ${l.channel + 1} · ${plural(l.count, 'note')}`), group));
  }
  const opts = h('div', { class: 'sg-opts' });
  const orbaBpm = eng.orbaBpmNow();
  // The two tempo choices share one row, as Play on does, so the side fits at 1088 x 688 (review 2026-12-08).
  const tempo = h('div', { class: 'chips sg-two', role: 'radiogroup', 'aria-label': 'Tempo' }, h('span', { class: 'sg-lbl' }, 'Tempo'),
    chip('tempo:file', `File: ${f.tempoBpm} BPM`, m.tempo !== 'orba' || !orbaBpm, run('songs.midiTempo', { tempo: 'file' }), `The file’s tempo: ${f.tempoBpm} BPM`));
  if (orbaBpm) tempo.append(chip('tempo:orba', `Orba: ${orbaBpm} BPM`, m.tempo === 'orba', run('songs.midiTempo', { tempo: 'orba' }), `The Orba’s tempo: ${orbaBpm} BPM`));
  opts.append(tempo);
  if (eng.padsOk()) {
    opts.append(h('div', { class: 'chips sg-target', role: 'radiogroup', 'aria-label': 'Play on' }, h('span', { class: 'sg-lbl' }, 'Play on'),
      chip('target:orba', 'The Orba', m.target !== 'pc', run('songs.midiTarget', { target: 'orba' })),
      chip('target:pc', 'This PC', m.target === 'pc', run('songs.midiTarget', { target: 'pc' }))));
  }
  side.append(opts);
  const notes = [];
  // The not-checked line sits in the foot's middle, where nothing else is on this step: always in view.
  if (m.target !== 'pc') mid.append(h('p', { class: 'sg-mid-note', role: 'note' }, EAR_NOTE));
  if (!orbaBpm) notes.push('The Orba’s tempo shows here once the Orba is connected.');
  notes.push('A file that changes tempo plays at its first tempo.');
  side.append(h('div', { class: 'sg-notes' }, ...notes.map(t => h('p', {}, t))));
  left.append(btn('back', 'Back', run('songs.back'), { aria: 'Back to the MIDI files' }), ...pager(s, { n, page, prev: 'songs.routePagePrev', next: 'songs.routePageNext', what: 'tracks' }));
  return { fit: lanesBox, rowH: LANE_H, set: k => eng.setLanePageSize(k) };
}

// ---- paint ----------------------------------------------------------------------------------------
let fitter = null, lastSig = null;
// What this screen shows of the store: it repaints only when one of these changes (the device's battery and pad
// polling would otherwise rebuild it every second, and a screen reader would hear it again).
const sigOf = s => [s.songs, s.library, s.settings, s.addSound, s.device?.status, s.device?.mode, s.device?.modeReason, s.device?.state?.tempo, ctx.device?.held ? 1 : 0];
function maybePaint() {
  const sig = sigOf(ctx.store.get());
  if (lastSig && sig.length === lastSig.length && sig.every((v, i) => v === lastSig[i])) return;
  paint();
}
function paint() {
  if (!root) return;
  const { h, clear } = ctx.ui;
  const s = ctx.store.get();
  lastSig = sigOf(s);
  const active = document.activeElement;
  if (active && root.contains(active) && active.dataset?.k) lastFocusKey = active.dataset.k;
  const hadFocus = !!(active && root.contains(active));
  // Focus comes back only when it was in this screen, or nowhere (never taken from a dialog or another panel).
  const nowhere = !active || active === document.body;
  clear(root);
  const st = s.songs.step;
  root.dataset.step = st;
  const head = { title: h('h1', { class: 'h1' }), sub: h('p', { class: 'sg-sub' }), tools: h('div', { class: 'sg-tools' }) };
  const body = h('div', { class: 'sg-body' });
  const left = h('div', { class: 'sg-left' }), mid = h('div', { class: 'sg-midd' });
  const steps = { list: listStep, song: songStep, save: saveStep, midi: midiStep, routes: routesStep };
  fitter = (steps[st] || listStep)(s, body, head, left, mid);
  // The step's "?" button, last in its title (after the step has set the title's words). The words go in a span of
  // their own, so a long song or file name is cut with an ellipsis and the ? stays in view (songs.css .sg-tt).
  head.title.replaceChildren(h('span', { class: 'sg-tt' }, head.title.textContent));
  head.title.append(st === 'song' ? ctx.ui.help('songs.song') : st === 'save' ? ctx.ui.help('songs.save')
    : st === 'midi' ? ctx.ui.help('songs.midi') : st === 'routes' ? ctx.ui.help('songs.routes') : ctx.ui.help('songs.screen'));
  const playing = s.songs.play && s.songs.play.kind !== 'setup' ? h('p', { class: 'sg-playing' }, `Playing: ${s.songs.play.title}${s.songs.play.target === 'pc' ? ' (on this PC)' : ' (on your Orba)'}`) : null;
  root.append(
    h('div', { class: 'sg-head' }, h('div', { class: 'sg-titles' }, head.title, head.sub), head.tools),
    body,
    h('div', { class: 'sg-foot' }, left, h('div', { class: 'sg-midw' }, playing, mid), h('div', { class: 'sg-main' }, mainSpot(s))));
  if (hadFocus || (nowhere && lastFocusKey)) {
    const again = lastFocusKey && root.querySelector(`[data-k="${CSS.escape(lastFocusKey)}"]`);
    if (again) again.focus({ preventScroll: true });
    else if (hadFocus) (root.querySelector('[data-k="main"]') || root.querySelector('button:not(.help-q)'))?.focus({ preventScroll: true });
  }
  fit();
}
function fit() {
  const f = fitter;
  if (!f?.fit || !f.fit.isConnected) return;
  const hgt = f.fit.clientHeight;
  if (!hgt) return;
  const k = Math.max(1, Math.floor((hgt + GAP) / (f.rowH + GAP)));
  f.set(k);
}

export default {
  id: 'songs',
  title: 'Songs',
  icon: '♫',
  mount(container, c) {
    el = container; ctx = c; eng = c.engines.songs;
    if (!eng) { el.append(ctx.ui.h('div', { class: 'empty' }, 'The Songs screen did not start. Restart the app; if this stays, look at Diagnostics.')); return; }
    root = ctx.ui.h('div', { class: 'sg', role: 'region', 'aria-label': 'Songs' });
    el.append(root);
    lastFocusKey = null;
    lastSig = null;
    offs.push(ctx.store.subscribe(() => maybePaint(), ['songs', 'device', 'library', 'settings', 'addSound']));
    ro = new ResizeObserver(() => fit());
    ro.observe(root);
    eng.ensureScan();
    paint();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch { /* gone */ } }
    offs = [];
    try { ro?.disconnect(); } catch { /* gone */ }
    ro = null; root = null; el = null; fitter = null; lastSig = null;
  },
};
