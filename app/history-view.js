// Note history additions (package history), drawn inside the Note history screen (views/capture.js):
// - historyEntry(): a row of three buttons under the big save buttons: Save one loop pass, See a take's notes,
//   Record the sound.
// - historyTakeCell(): the "Take N" cell of a take row as a button that opens that take's notes.
// - mountHistory(): the two sub-screens that take the place of the take list while open (one step per screen):
//   the piano roll with its beat cuts, and the sound recorder. Each has its main button bottom right.
// The state is the store key `history` (engines/history.js); every press runs an action, so keys work too.
// A control that cannot be used is hidden (never greyed out) and the screen says why.
import { rollLayout, beatsWords, clockOf, noteName, laneOrder, laneName } from './history-math.js';
import { savedPlace } from './place.js';

const PART_VAR = { lead: '--lead', chord: '--chord', bass: '--bass', drum: '--drum' };   // look.css: one colour per part everywhere
const pad2 = n => String(n).padStart(2, '0');
const clock = ms => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const gone = (node, on) => node.classList.toggle('hx-gone', !!on);
const shown = node => !!node && node.isConnected && !node.closest('.hx-gone, [hidden]');

/** The entry row: three presses under the big save buttons. Null when the history engine did not start. */
export function historyEntry(ctx) {
  const { ui, store } = ctx;
  if (!store.get().history) return null;
  const { h } = ui;
  const note = h('p', { class: 'hx-entry-note', 'aria-live': 'polite' }, '');
  const el = h('div', { class: 'hx-entry', role: 'group', 'aria-label': 'More ways to keep what you play' },
    h('div', { class: 'hx-entry-btns' },
      ui.actionButton('history.loopPass', { label: 'Save one loop pass' }),
      ui.actionButton('history.roll', { label: 'See a take’s notes' }),
      ui.actionButton('history.recToggle', { label: 'Record the sound…' })),
    note);
  const paint = s => {
    const lp = s.history?.loop;
    put(note, lp?.known
      ? `Save one loop pass saves the loop the Orba plays: ${plural(lp.bars, 'bar')}, from Timed record.`
      : 'Save one loop pass: the app learns the loop’s length from Timed record. Until then it saves the last 4 bars.');
  };
  paint(store.get());
  el._off = store.subscribe(paint, ['history']);
  return el;
}

/** The "Take N" cell of a take row, as a button that opens the take's notes. getId() is the row's take now. */
export function historyTakeCell(ctx, getId, ...children) {
  const b = ctx.ui.h('button', { class: 'cv-cell hx-takebtn', type: 'button', title: 'See this take’s notes' }, ...children);
  b.addEventListener('click', () => { const id = getId(); if (id != null) ctx.actions.run('history.roll', { id }, { source: 'click' }); });
  return b;
}

// ---- the piano roll ----------------------------------------------------------------------------------------
function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
/** Draw the roll of `m` ({ notes, t0, t1, bpm, cut }) into the canvas at its CSS size. */
export function drawRoll(canvas, m) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, canvas.clientWidth), H = Math.max(1, canvas.clientHeight);
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const C = {
    bg: cssVar('--bg-2', '#151618'), lane: cssVar('--panel', '#232427'), line: cssVar('--line', '#313236'), edge: cssVar('--edge', '#6e7076'),
    text: cssVar('--text', '#f3f3f1'), text2: cssVar('--text-2', '#cacbce'), accent: cssVar('--accent', '#f2a03d'), font: cssVar('--font', 'sans-serif'),
  };
  g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
  if (!m) return null;
  const beatMs = 60000 / m.bpm;
  const t1 = Math.max(m.t1, m.t0 + beatMs);
  const L = rollLayout(m.notes, { width: W, height: H, t0: m.t0, t1, beatMs, labelW: W < 520 ? 60 : 84, axisH: 24, laneGap: 4 });
  const { plot } = L;
  // lanes
  for (const ln of L.lanes) { g.fillStyle = C.lane; g.fillRect(plot.x, ln.top, plot.w, ln.height); }
  // beat and bar lines; bar numbers along the top, as many as fit (every 1, 2, 4, 8… bars on a long take)
  const pxBeat = plot.w / Math.max(1, (t1 - m.t0) / beatMs);
  let every = 1;
  while (pxBeat * 4 * every < 40 && every < 4096) every *= 2;
  g.font = `600 13px ${C.font}`; g.textBaseline = 'middle';
  for (const b of L.beats) {
    const barNo = b.n / 4;
    if (!b.bar && pxBeat < 7) continue;
    if (b.bar && pxBeat * 4 < 5 && barNo % every !== 0) continue;
    g.fillStyle = b.bar ? C.edge : C.line;
    g.fillRect(Math.round(b.x), plot.y, 1, plot.h);
    if (b.bar && barNo % every === 0) { g.fillStyle = C.text2; g.fillText(b.label, Math.round(b.x) + 4, plot.y / 2); }
  }
  // notes, in their part's colour
  const colour = new Map();
  const colourOf = part => { if (!colour.has(part)) colour.set(part, cssVar(PART_VAR[part] || '--text-2', '#cacbce')); return colour.get(part); };
  for (const r of L.rects) {
    g.fillStyle = colourOf(r.part);
    g.fillRect(r.x, r.y, r.w, r.h);
  }
  // what the cuts take away: dimmed, with a line and a word at each kept edge
  const c = m.cut;
  if (c) {
    const xa = L.xOf(c.from), xb = c.endCut > 0 ? L.xOf(c.to) : plot.x + plot.w;
    g.fillStyle = 'rgba(21, 22, 24, 0.78)';
    if (xa > plot.x) g.fillRect(plot.x, plot.y, xa - plot.x, plot.h);
    if (xb < plot.x + plot.w) g.fillRect(xb, plot.y, plot.x + plot.w - xb, plot.h);
    g.fillStyle = C.accent;
    if (c.startCut > 0) { g.fillRect(Math.round(xa) - 1, plot.y, 3, plot.h); g.fillText('Start', Math.round(xa) + 5, plot.y / 2); }
    if (c.endCut > 0) { g.fillRect(Math.round(xb) - 1, plot.y, 3, plot.h); g.textAlign = 'right'; g.fillText('End', Math.round(xb) - 5, plot.y / 2); g.textAlign = 'left'; }
  }
  // the parts' names, in words, with a square of their colour
  g.fillStyle = C.bg; g.fillRect(0, 0, plot.x, H);
  g.font = `600 15px ${C.font}`;
  for (const ln of L.lanes) {
    const cy = ln.top + ln.height / 2;
    g.fillStyle = colourOf(ln.key);
    g.fillRect(6, Math.round(cy - 5), 10, 10);
    g.fillStyle = C.text;
    g.fillText(ln.name, 22, cy, plot.x - 26);
  }
  return L;
}
/** What the roll shows, in words, for a screen reader. */
export function rollWords(m) {
  if (!m) return '';
  const byLane = laneOrder(m.notes.map(n => n.part)).map(k => {
    const own = m.notes.filter(n => n.part === k);
    const lo = Math.min(...own.map(n => n.note)), hi = Math.max(...own.map(n => n.note));
    return `${laneName(k)}: ${plural(own.length, 'note')}${k === 'drum' ? '' : `, ${noteName(lo)} to ${noteName(hi)}`}`;
  });
  return `The notes of take ${m.id}. ${byLane.join('. ')}.`;
}

/** The two sub-screens. Returns a function that takes them away again. */
export function mountHistory(el, ctx) {
  const { ui, store, actions } = ctx;
  if (!store.get().history) return () => {};
  const { h } = ui;
  const offs = [];
  const run = (id, args = {}) => actions.run(id, args, { source: 'click' });
  const plainBtn = (label, kb, onClick, aria) => {
    const b = h('button', { class: 'btn', type: 'button', 'aria-label': aria }, h('span', {}, label), kb ? h('span', { class: 'kb', 'aria-hidden': 'true' }, kb) : null);
    b.addEventListener('click', onClick);
    return b;
  };
  // The take list and everything above it is the first page; a sub-screen takes its place while open.
  const page = h('div', { class: 'cv-page' });
  page.append(...el.childNodes);
  for (const n of page.querySelectorAll('.hx-entry')) if (n._off) offs.push(n._off);

  // ---- roll ----
  const rTitle = h('h1', { class: 'h1', tabindex: '-1' }, '', ui.help('history.roll'));   // the title is its first (text) node
  const rInfo = h('p', { class: 'hx-info' }, '');
  const canvas = h('canvas', { class: 'hx-canvas', role: 'img', 'aria-label': '' });
  const rollBox = h('div', { class: 'hx-rollbox' }, canvas);
  const cutBtn = (id, label) => ui.actionButton(id, { label });
  const sEarlier = cutBtn('history.startEarlier', '◀ Earlier'), sLater = cutBtn('history.startLater', 'Later ▶');
  const eEarlier = cutBtn('history.endEarlier', '◀ Earlier'), eLater = cutBtn('history.endLater', 'Later ▶');
  sEarlier.setAttribute('aria-label', 'Start one beat earlier (put a beat back)');
  sLater.setAttribute('aria-label', 'Start one beat later (cut a beat)');
  eEarlier.setAttribute('aria-label', 'End one beat earlier (cut a beat)');
  eLater.setAttribute('aria-label', 'End one beat later (put a beat back)');
  const sWhere = h('small', {}, ''), eWhere = h('small', {}, '');
  const cuts = h('div', { class: 'hx-cuts' },
    h('div', { class: 'hx-cut', role: 'group', 'aria-label': 'Start of the take' }, h('div', { class: 'hx-cutlbl' }, h('b', {}, 'Start', ui.help('history.cutStart')), sWhere), sEarlier, sLater),
    h('div', { class: 'hx-cut', role: 'group', 'aria-label': 'End of the take' }, h('div', { class: 'hx-cutlbl' }, h('b', {}, 'End', ui.help('history.cutEnd')), eWhere), eEarlier, eLater));
  const rBack = plainBtn('◀ Back to the takes', 'Esc', () => run('history.back'));
  const rReplay = ui.actionButton('history.replayCut', { label: '▶ Replay as cut' });
  const rStop = ui.actionButton('capture.replayStop', { label: '■ Stop', showKey: false });
  const rWhy = h('p', { class: 'hx-why', 'aria-live': 'polite' }, '');
  const rSave = ui.actionButton('history.saveCut', { label: 'Save as MIDI', cls: 'primary hx-main' });
  const rollEl = h('div', { class: 'hx-screen hx-roll', role: 'region', 'aria-label': 'A take’s notes', hidden: '' },
    h('div', { class: 'hx-top' }, rTitle, rInfo), rollBox, cuts,
    h('div', { class: 'hx-foot' }, rBack, rReplay, rStop, rWhy, rSave));

  // ---- recorder ----
  const qTitle = h('h1', { class: 'h1', tabindex: '-1' }, 'Record the sound', ui.help('history.record'));
  const qInfo = h('p', { class: 'hx-info' }, 'Records a sound input of this PC as a WAV file, and the notes you play meanwhile as a MIDI file with the same name. Use a cable from the Orba’s headphone socket to the line in, or a microphone.');
  const inList = h('div', { class: 'hx-inlist', role: 'group', 'aria-label': 'Sound inputs' });
  const inWhy = h('p', { class: 'hx-inwhy', 'aria-live': 'polite' }, '');
  const qLook = ui.actionButton('history.inputs', { label: 'Look again' });
  const qClock = h('div', { class: 'hx-clock', role: 'timer', 'aria-label': 'Recording time' }, '0:00');
  const meterFill = h('i', {});
  const qMeter = h('div', { class: 'hx-level', role: 'img', 'aria-label': 'Sound level' }, meterFill);
  const qState = h('p', { class: 'hx-state', 'aria-live': 'polite' }, '');
  const qLast = h('p', { class: 'hx-last' }, '');
  const qBack = plainBtn('◀ Back to the takes', 'Esc', () => run('history.back'));
  const qShow = ui.actionButton('history.showSaved', { label: 'Show in folder', showKey: false });
  const qWhy = h('p', { class: 'hx-why', 'aria-live': 'polite' }, '');
  const qMain = ui.actionButton('history.recToggle', { label: '● Record', cls: 'primary hx-main' });
  const recEl = h('div', { class: 'hx-screen hx-rec', role: 'region', 'aria-label': 'Record the sound', hidden: '' },
    h('div', { class: 'hx-top' }, qTitle, qInfo),
    h('div', { class: 'hx-recbody' },
      h('div', { class: 'hx-inputs' }, h('div', { class: 'hx-inhead' }, h('b', {}, 'Sound input', ui.help('history.input')), qLook), inList, inWhy),
      h('div', { class: 'hx-readout' }, qClock, qMeter, qState, qLast)),
    h('div', { class: 'hx-foot' }, qBack, qShow, qWhy, qMain));

  el.append(page, rollEl, recEl);
  const main = el.closest('#main') || el.parentElement;

  // ---- paint ----
  let mode = null, rollKey = '', inKey = '', opener = null;
  let model = null;
  const redraw = () => { if (mode === 'roll') drawRoll(canvas, model); };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => redraw()) : null;
  ro?.observe(rollBox);
  offs.push(() => ro?.disconnect());

  const inputButtons = (rec) => {
    const key = JSON.stringify([rec.inputs, rec.inputId]);
    if (key === inKey) return;
    inKey = key;
    const had = inList.contains(document.activeElement);
    ui.clear(inList);
    for (const inp of rec.inputs || []) {
      const b = h('button', { class: 'btn hx-input', type: 'button', 'aria-pressed': String(inp.id === rec.inputId), title: inp.label }, h('span', {}, inp.label));
      if (inp.id === rec.inputId) b.classList.add('on');
      b.addEventListener('click', () => run('history.pickInput', { id: inp.id }));
      inList.append(b);
    }
    if (had) (inList.querySelector('[aria-pressed="true"]') || inList.firstChild || qMain).focus();
  };

  const paint = s => {
    const hs = s.history;
    if (!hs) return;
    const was = mode;
    mode = hs.mode;
    if (was !== mode) {
      if (was === 'list' || was === null) opener = page.contains(document.activeElement) ? document.activeElement : null;
      page.hidden = mode !== 'list';
      rollEl.hidden = mode !== 'roll';
      recEl.hidden = mode !== 'record';
      if (main) main.scrollTop = 0;
    }
    for (const b of [rollEl, recEl].flatMap(x => [...x.querySelectorAll('button[data-action]')])) b.setAttribute('aria-disabled', String(!actions.isEnabled(b.dataset.action)));

    if (mode === 'roll' && hs.roll) {
      const r = hs.roll, c = r.cut;
      put(rTitle.firstChild, `Take ${r.id}: its notes`);   // the text node only, so the ? stays
      const parts = r.parts.map(laneName).join(', ') || 'no parts';
      put(rInfo, `${clock(r.wall)} · ${c.cut ? `keeps ${r.kept} of ${plural(r.notes, 'note')}` : plural(r.notes, 'note')} · ${beatsWords(c.keptBeats)} at ${Math.round(r.bpm)} BPM · ${parts}`);
      put(sWhere, c.startCut ? `Beat ${c.startBeat + 1} (${beatsWords(c.startCut)} cut)` : 'At the first note');
      put(eWhere, c.endCut ? `After beat ${c.endBeat} (${beatsWords(Math.max(0, c.total - c.endBeat))} cut)` : 'After the last note');
      gone(sEarlier, !c.canStartEarlier); gone(sLater, !c.canStartLater);
      gone(eEarlier, !c.canEndEarlier); gone(eLater, !c.canEndLater);
      const replaying = s.capture?.replaying === r.id;
      const canReplay = actions.isEnabled('history.replayCut');
      rReplay.hidden = replaying || !canReplay;
      rStop.hidden = !replaying;
      put(rWhy, replaying ? 'Replaying on the Orba. Stop, Esc or Stop all sound (X) ends it.'
        : !canReplay ? (r.open ? 'Replay: this take was still being played when you opened it. Go back and open it again after a pause.' : 'Replay: connect your Orba 2 first.')
        : c.total < 1.25 ? 'This take is too short to cut.' : 'Replay uses the Orba’s own sounds. Not tried on your Orba yet.');
      const key = JSON.stringify([r.id, c.startCut, c.endCut, r.notes]);
      if (key !== rollKey || was !== mode) {
        rollKey = key;
        model = ctx.engines.history?.rollModel?.() || null;
        if (model) {
          const kept = c.cut ? ` Kept: from beat ${c.startBeat + 1}${c.endCut ? ` to beat ${c.endBeat}` : ' to the end'}.` : '';
          canvas.setAttribute('aria-label', `${rollWords(model)}${kept}`);
        }
        redraw();
      }
      if (was !== mode) rSave.focus();
    }

    if (mode === 'record') {
      const q = hs.rec;
      const busy = q.phase === 'recording' || q.phase === 'saving' || q.phase === 'starting';
      inputButtons(q);
      inList.hidden = busy;
      gone(qLook, q.phase !== 'idle');   // hidden while it looks or records, never greyed out
      put(inWhy, busy ? `Recording from ${q.label}. The input cannot change during a recording.`
        : q.phase === 'looking' ? 'Looking for sound inputs…'
        : q.problem || (hs.simulated ? 'A simulated run: these inputs and the test tone are not real.' : 'Pick the input the Orba is plugged into.'));
      inWhy.classList.toggle('warn', !!q.problem && !busy);
      put(qClock, `${clockOf(q.elapsedMs)}${busy ? ` / ${clockOf(q.maxMs)}` : ''}`);
      meterFill.style.width = `${Math.round(100 * (busy ? q.peak : 0))}%`;
      qMeter.classList.toggle('hot', busy && q.peak >= 0.98);
      put(qState, q.phase === 'recording' ? (q.clipped ? 'Recording. It was too loud in places: turn the Orba down a little.' : `Recording · ${plural(q.notes, 'note')} played so far.`)
        : q.phase === 'saving' ? 'Saving the WAV and MIDI files…'
        : q.phase === 'starting' ? 'Opening the sound input…'
        : 'Not recording. Press Record to start.');
      const ls = q.lastSaved;
      put(qLast, ls ? `Last saved: ${ls.stem}.wav (${clockOf(ls.seconds * 1000)})${ls.mid ? ` and .mid (${plural(ls.notes, 'note')})` : ', no notes, so no MIDI file'}. In ${savedPlace(ctx.flags, 'Captures')}.`
        : `Files go to ${savedPlace(ctx.flags, 'Captures')}. Nothing recorded yet in this session.`);
      qBack.hidden = busy;
      qShow.hidden = !ls || busy || !!ctx.flags?.web;   // the web version has no folder to show
      put(qWhy, busy ? 'Stop and save first, then go back.' : (hs.simulated ? '' : 'Not tried with your Orba yet.'));
      put(qMain.firstChild, q.phase === 'recording' ? '■ Stop and save' : q.phase === 'saving' ? 'Saving…' : q.phase === 'starting' ? 'Starting…' : '● Record');
      qMain.classList.toggle('on', q.phase === 'recording');
      qMain.setAttribute('aria-label', q.phase === 'recording' ? 'Stop and save the recording' : 'Record the sound');
      if (was !== mode) qMain.focus();
    }

    if (was !== mode && mode === 'list' && was !== null) {
      const back = shown(opener) ? opener : page.querySelector('.hx-entry [data-action="history.roll"]');
      back?.focus?.();
      opener = null;
    }
    // A press that just got hidden keeps no focus: it moves to the screen's main button.
    const a = document.activeElement;
    if (a && (rollEl.contains(a) || recEl.contains(a)) && !shown(a)) {
      const sib = a.parentElement?.querySelector('button:not(.hx-gone):not([hidden]):not(.help-q)');
      (sib && sib !== a && shown(sib) ? sib : mode === 'roll' ? rSave : qMain).focus();
    }
  };
  offs.push(store.subscribe(paint, ['history', 'capture', 'device']));
  paint(store.get());
  return () => {
    for (const off of offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    ctx.engines.history?.viewGone?.();
  };
}
