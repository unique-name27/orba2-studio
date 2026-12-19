// Live view: a drawing of the Orba seen from above that lights up with what it plays, big
// gesture meters, the last note, a simple chord name, a held-notes counter and Panic.
// This screen only listens. Data comes from the "notes" engine (ctx.engines.notes).
import { PART_KEYS, PART_NAMES, NOTE_NAMES } from '../../core/registers.js';
import { PARTS_UI } from '../ui.js';
import { GESTURES, noteName, chordName, padsFor, livePadsFor } from '../engines/notes.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CSS_ID = 'live-view-css';
const MIN_ON_MS = 90;            // a short hit stays lit at least this long
const MIN_ON_REDUCED_MS = 160;   // reduced motion: no fade, so keep hits a bit longer
const FADE_MS = 260;
const BUMP_MS = 520;
const BUMP_REDUCED_MS = 240;
const LAMP_FADE_MS = 420;
const STALE_MS = 3000;           // gesture bars dim when they have not changed for this long
const CHORD_CLUSTER_MS = 40;     // notes of one chord pad arrive together
const R_IN = 64, R_OUT = 158;
const KEY_HINT = 'Pad positions are approximate. Pads follow the key this app last set, or C major. The outer ring flashes on a bump.';
// Shown once a note arrived that no pad of the app's key plays (livePadsFor): on firmware 1.3 the Orba's own scale
// setting for each part can override the key this app set.
export const OFF_KEY_HINT = 'Your Orba is playing notes outside the key shown on the pads (the key this app last set, or C major), so those notes light the pad nearest in pitch. On firmware 1.3 the Orba’s own scale setting can do this. The outer ring flashes on a bump.';
/** The pad tables' notes as one string: a new key (or the first one the app sets) starts the off-key hint over. */
const tablesKey = t => ['lead', 'chord', 'bass'].map(k => (t?.[k] || []).join(',')).join('|');

const CSS = `
.lvw-grid { display: grid; grid-template-columns: minmax(320px, 1fr) minmax(380px, 1.15fr); gap: var(--gap); align-items: start; }
@media (max-width: 1100px) { .lvw-grid { grid-template-columns: 1fr; } }
.lvw-col { display: flex; flex-direction: column; gap: var(--gap); min-width: 0; }
.lvw-orba { display: flex; flex-direction: column; align-items: center; gap: 12px; }
.lvw-svg { width: 100%; max-width: 400px; aspect-ratio: 1 / 1; display: block; }
.lvw-svg text { font-family: var(--font); text-anchor: middle; dominant-baseline: central; pointer-events: none; }
.lvw-body { fill: var(--bg-2); stroke: var(--line); stroke-width: 2; }
.lvw-bump { fill: none; stroke: var(--accent); stroke-width: 10; }
.lvw-ring { fill: none; stroke: var(--line); stroke-width: 12; }
.lvw-pad .base { fill: var(--panel-2); stroke: var(--line); stroke-width: 2; stroke-linejoin: round; }
.lvw-pad .glow { stroke: none; fill: var(--accent); }
.lvw-pad .num { font-size: 26px; font-weight: 700; fill: var(--text); }
.lvw-pad .nn { font-size: 13px; fill: var(--text-2); }
.lvw-pad.lit .num, .lvw-pad.lit .nn { fill: #15121b; }
.lvw-center { fill: var(--panel); stroke: var(--line); stroke-width: 2; }
.lvw-cpart { font-size: 13px; font-weight: 700; letter-spacing: 1.5px; fill: var(--text-2); }
.lvw-cnote { font-size: 30px; font-weight: 700; fill: var(--text); }
.lvw-lamps { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; width: 100%; max-width: 460px; }
.lvw-lamp { min-height: 40px; padding: 0 6px; display: flex; align-items: center; justify-content: center; gap: 6px; border-radius: 999px; background: var(--panel-2); border: 2px solid var(--line); font-weight: 600; font-size: 14px; white-space: nowrap; overflow: hidden; }
.lvw-lamp i { flex: none; width: 14px; height: 14px; border-radius: 50%; background: var(--part, var(--accent)); opacity: .18; }
.lvw-hint { color: var(--text-3); font-size: 13px; margin: 0; text-align: center; max-width: 420px; }
.lvw-stats { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr) minmax(0, .8fr); gap: var(--gap); }
.lvw-stat { min-width: 0; }
.lvw-stat .k { color: var(--text-3); font-size: 12px; text-transform: uppercase; letter-spacing: .6px; }
.lvw-stat .v { font: 600 30px var(--font-display); line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lvw-stat .s { color: var(--text-2); font-size: 13px; min-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lvw-mhead { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin: 0 0 8px; }
.lvw-mhead b { font: 600 15px var(--font); color: var(--text-3); text-transform: uppercase; letter-spacing: .8px; }
.lvw-mhead span { color: var(--text-3); font-size: 13px; text-align: right; }
.lvw-meters { display: flex; flex-direction: column; gap: 4px; }
.lvw-meter { display: grid; grid-template-columns: 118px minmax(0, 1fr) 76px; align-items: center; gap: 12px; min-height: 38px; }
.lvw-mname { font-weight: 600; line-height: 1.15; }
.lvw-mname small { display: block; color: var(--text-3); font-size: 12px; font-weight: 400; }
.lvw-bar { position: relative; height: 28px; border-radius: 8px; background: var(--panel-2); overflow: hidden; border: 1px solid var(--line); }
.lvw-bar > i { position: absolute; top: 0; bottom: 0; left: 0; width: 0; background: var(--accent); }
.lvw-bar.center::after { content: ""; position: absolute; left: 50%; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--text-3); }
.lvw-mval { font: 600 18px var(--mono); text-align: right; }
.lvw-meter.stale .lvw-bar > i { opacity: .45; }
.lvw-meter.stale .lvw-mval, .lvw-meter.none .lvw-mval { color: var(--text-3); }
.lvw-foot { display: flex; gap: var(--gap); align-items: center; }
.lvw-foot .btn { flex: none; }
.lvw-mode { color: var(--text-2); font-size: 14px; margin: 0; }
`;

const svg = (tag, attrs = {}, ...kids) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v));
  for (const c of kids) e.append(c);
  return e;
};
const pt = (r, deg) => { const a = deg * Math.PI / 180; return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`; };
const sector = (a0, a1, r0, r1) => `M ${pt(r1, a0)} A ${r1} ${r1} 0 0 1 ${pt(r1, a1)} L ${pt(r0, a1)} A ${r0} ${r0} 0 0 0 ${pt(r0, a0)} Z`;
// Pads 1-8 clockwise, pads 1 and 2 straddling the top (positions approximate).
const padAngle = i => -112.5 + 45 * i;
const velLevel = v => 0.3 + 0.7 * Math.max(0, Math.min(127, v)) / 127;

/** Notes of one chord pad arrive together: group by time, keep the lowest note of each group. */
function chordRoots(list) {
  if (!list.length) return [];
  const byTime = [...list].sort((a, b) => a.at - b.at);
  const groups = [];
  let g = null;
  for (const n of byTime) {
    if (!g || n.at - g.start > CHORD_CLUSTER_MS) { g = { start: n.at, notes: [] }; groups.push(g); }
    g.notes.push(n);
  }
  return groups.map(x => {
    const lo = x.notes.reduce((a, b) => (b.note < a.note ? b : a));
    return { ...lo, vel: Math.max(...x.notes.map(n => n.vel)) };
  });
}

let cleanup = [];

export default {
  id: 'live', title: 'Live view', icon: '✺',
  mount(el, ctx) {
    const { ui, store, device, actions } = ctx;
    const { h } = ui;
    const notes = ctx.engines.notes;

    if (!document.getElementById(CSS_ID)) document.head.append(h('style', { id: CSS_ID }, CSS));

    el.append(h('h1', { class: 'h1' }, 'Live view', ui.help('live.screen')),
      h('p', { class: 'sub' }, 'What your Orba is playing right now: pads, gestures and held notes. This screen only listens; it never changes the Orba.'));

    if (!notes?.held) {
      el.append(h('div', { class: 'empty' }, 'The note tracker did not start, so this screen has nothing to show. Restart the app to try again.'));
      return;
    }

    // ---- the Orba drawing ----
    const bump = svg('circle', { class: 'lvw-bump', r: 189, 'stroke-opacity': 0 });
    const ring = svg('circle', { class: 'lvw-ring', r: 174 });
    const pads = [];
    const padGroup = svg('g', {});
    for (let i = 0; i < 8; i++) {
      const c = padAngle(i);
      const d = sector(c - 20, c + 20, R_IN, R_OUT);
      const glow = svg('path', { class: 'glow', d, 'fill-opacity': 0 });
      const [nx, ny] = pt(102, c).split(' ');
      const [lx, ly] = pt(134, c).split(' ');
      const nn = svg('text', { class: 'nn', x: lx, y: ly });
      const g = svg('g', { class: 'lvw-pad' }, svg('path', { class: 'base', d }), glow, svg('text', { class: 'num', x: nx, y: ny }, String(i + 1)), nn);
      padGroup.append(g);
      pads.push({ g, glow, nn, level: 0, part: null, peak: 0, until: 0, fadeAt: 0, fadeFrom: 0, shown: -1, shownPart: null, lit: false });
    }
    const cPart = svg('text', { class: 'lvw-cpart', x: 0, y: -18 });
    const cNote = svg('text', { class: 'lvw-cnote', x: 0, y: 14 }, '—');
    const drawing = svg('svg', { class: 'lvw-svg', viewBox: '-200 -200 400 400', role: 'img', 'aria-label': 'Drawing of the Orba seen from above' },
      svg('circle', { class: 'lvw-body', r: 197 }), bump, ring, padGroup,
      svg('circle', { class: 'lvw-center', r: 54 }), cPart, cNote);

    const lamps = {};
    const lampRow = h('div', { class: 'lvw-lamps', 'aria-label': 'Part activity' });
    for (const p of PARTS_UI) {
      const dot = h('i', { 'aria-hidden': 'true' });
      lampRow.append(h('div', { class: `lvw-lamp part-${p.key}` }, dot, h('span', {}, p.name)));
      lamps[p.key] = { dot, start: -1e9, shown: -1 };
    }
    const bumpDot = h('i', { 'aria-hidden': 'true' });
    lampRow.append(h('div', { class: 'lvw-lamp' }, bumpDot, h('span', {}, 'Bump')));
    const bumpLamp = { dot: bumpDot, shown: -1 };

    const hintText = h('span', {}, KEY_HINT);
    const orbaCard = h('div', { class: 'card lvw-orba' }, drawing, lampRow,
      h('p', { class: 'lvw-hint' }, hintText, ui.help('live.drawing')));

    // ---- stats ----
    const stat = (k, s) => {
      const v = h('div', { class: 'v' }, '—'), sub = h('div', { class: 's' }, s);
      return { el: h('div', { class: 'lvw-stat' }, h('div', { class: 'k' }, k), v, sub), v, sub };
    };
    const sLast = stat('Last note', 'Play something on your Orba');
    const sChord = stat('Chord', 'Needs 3 or more held notes');
    const sHeld = stat('Notes held', 'all parts');
    sHeld.v.textContent = '0';
    const statsCard = h('div', { class: 'card lvw-stats' }, sLast.el, sChord.el, sHeld.el);

    // ---- gesture meters ----
    const meters = {};
    const meterList = h('div', { class: 'lvw-meters' });
    for (const gd of GESTURES) {
      const fill = h('i', {});
      const bar = h('div', { class: `lvw-bar${gd.centered ? ' center' : ''}`, 'aria-hidden': 'true' }, fill);
      const val = h('div', { class: 'lvw-mval' }, '—');
      const row = h('div', { class: 'lvw-meter none', role: 'meter', 'aria-label': gd.label, 'aria-valuemin': gd.min, 'aria-valuemax': gd.max, 'aria-valuetext': 'no data yet' },
        h('div', { class: 'lvw-mname' }, gd.label, h('small', {}, gd.src)), bar, val);
      meterList.append(row);
      meters[gd.id] = { gd, row, fill, val, v: undefined, part: undefined, stale: null };
    }
    const meterCard = h('div', { class: 'card' },
      h('div', { class: 'lvw-mhead' }, h('b', {}, 'Gestures', ui.help('live.gestures')), h('span', {}, 'Each sound picks which gestures it sends. Dim = no change for 3 s.')),
      meterList);

    // ---- panic + MIDI mode ----
    const panicBtn = ui.actionButton('panic', { label: 'Stop all sound', cls: 'danger' });
    const modeText = h('p', { class: 'lvw-mode' }, '');
    const foot = h('div', { class: 'lvw-foot' }, panicBtn, modeText, ui.help('live.midimode'));

    el.append(h('div', { class: 'lvw-grid' }, h('div', { class: 'lvw-col' }, orbaCard), h('div', { class: 'lvw-col' }, statsCard, meterCard, foot)));

    // ---- static paint (device state: active part, mode, tables) ----
    const activePart = () => PART_KEYS[store.get().device.state.activePart ?? -1] || null;
    const paintStatic = () => {
      const s = store.get();
      const ok = s.device.status === 'ready';
      const part = ok ? activePart() : null;
      ring.style.stroke = part ? `var(--${part})` : '';
      cPart.textContent = part ? PART_NAMES[part].toUpperCase() : (ok ? '' : 'NOT CONNECTED');
      cPart.style.fill = part ? `var(--${part})` : '';
      const tables = notes.tables();
      pads.forEach((p, i) => {
        let label = '';
        if (part === 'lead' || part === 'bass') label = noteName(tables[part][i]);
        else if (part === 'chord') label = NOTE_NAMES[tables.chord[i] % 12];
        if (p.nn.textContent !== label) p.nn.textContent = label;
      });
      drawing.setAttribute('aria-label', `Drawing of the Orba seen from above. ${part ? `Active part: ${PART_NAMES[part]}.` : 'Not connected.'} Pads light up when they play; the outer ring flashes on a bump.`);
      const mode = s.device.state.midiMode;
      modeText.textContent = !ok ? 'Not connected. Plug in your Orba with USB to see it here.'
        : mode === 1 ? 'MPE MIDI mode: every note is shown on the active part.'
        : mode === 2 ? 'Single-channel MIDI mode: every note is shown on the active part.'
        : 'Per-part MIDI mode: Lead channel 1, Chord 16, Bass 9, Drum 10.';
      panicBtn.setAttribute('aria-disabled', String(!actions.isEnabled('panic')));
      want();
    };

    // ---- frame loop: requestAnimationFrame only while mounted and visible ----
    let mounted = true, raf = 0, lastFrame = 0, bumpStart = -1e9;
    let hitsQ = [], bumpFlag = false, offKeySeen = false, shownTables = null;
    const shownText = new Map();
    const setText = (node, text) => { if (shownText.get(node) !== text) { shownText.set(node, text); node.textContent = text; } };

    function want() {
      if (!mounted || raf || document.visibilityState === 'hidden') return;
      raf = requestAnimationFrame(frame);
    }
    function frame(now) {
      raf = 0;
      if (!mounted) return;
      if (render(now)) want();
    }

    function render(now) {
      const rm = document.documentElement.dataset.motion === 'reduced';
      const prevFrame = lastFrame && lastFrame < now ? lastFrame : now - 16;   // a release happened after this
      lastFrame = now;
      const minOn = rm ? MIN_ON_REDUCED_MS : MIN_ON_MS;
      const tables = notes.tables();
      const tk = tablesKey(tables);
      if (tk !== shownTables) { shownTables = tk; offKeySeen = false; }
      const held = notes.held();
      let busy = false;

      // held notes -> target level per pad (brightest part wins)
      const target = new Array(8).fill(null);
      const light = (i, part, vel) => { const lv = velLevel(vel); if (!target[i] || lv > target[i].level) target[i] = { level: lv, part }; };
      // A note no pad of the app's table plays still lights its nearest pad, and the hint says why (livePadsFor).
      const padsOf = (part, note) => { const r = livePadsFor(part, note, tables); if (r.offKey) offKeySeen = true; return r.pads; };
      const chordHeld = [];
      for (const n of held) {
        if (n.part === 'chord') chordHeld.push(n);
        else for (const i of padsOf(n.part, n.note)) light(i, n.part, n.vel);
      }
      for (const n of chordRoots(chordHeld)) for (const i of padsOf('chord', n.note)) light(i, 'chord', n.vel);

      // note-ons since the last frame: keep very short hits visible
      if (hitsQ.length) {
        const q = hitsQ; hitsQ = [];
        // Time-based: a hit is lit for minOn from when it arrived, then fades, at any frame rate.
        const hit = n => {
          if (lamps[n.part]) lamps[n.part].start = Math.max(lamps[n.part].start, n.at);
          if (now - n.at > minOn + (rm ? 0 : FADE_MS)) return;   // already dark by now
          for (const i of padsOf(n.part, n.note)) {
            const p = pads[i];
            p.peak = velLevel(n.vel); p.part = n.part; p.until = n.at + minOn; p.fadeAt = p.until; p.fadeFrom = p.peak;
          }
        };
        const chordHits = [];
        for (const n of q) { if (n.part === 'chord') chordHits.push(n); else hit(n); }
        for (const n of chordRoots(chordHits)) hit(n);
      }
      if (bumpFlag) { bumpFlag = false; bumpStart = now; }
      setText(hintText, offKeySeen ? OFF_KEY_HINT : KEY_HINT);

      // pads
      for (let i = 0; i < 8; i++) {
        const p = pads[i], t = target[i];
        if (t) { p.level = t.level; p.part = t.part; p.peak = t.level; p.fadeAt = 0; }
        else if (now < p.until) { p.level = p.peak; busy = true; }
        else if (p.level > 0 || p.fadeAt) {
          // time-based fade, so it looks the same at any frame rate; reduced motion: straight off
          if (rm) p.level = 0;
          else {
            if (!p.fadeAt) { p.fadeAt = Math.max(p.until, prevFrame); p.fadeFrom = p.level; }
            p.level = Math.max(0, p.fadeFrom * (1 - (now - p.fadeAt) / FADE_MS));
          }
          if (p.level > 0) busy = true; else p.fadeAt = 0;
        }
        if (Math.abs(p.level - p.shown) > 0.004 || p.part !== p.shownPart) {
          p.glow.setAttribute('fill-opacity', p.level.toFixed(3));
          if (p.part && p.part !== p.shownPart) p.glow.style.fill = `var(--${p.part})`;
          const lit = p.level > 0.55;
          if (lit !== p.lit) { p.g.classList.toggle('lit', lit); p.lit = lit; }
          p.shown = p.level; p.shownPart = p.part;
        }
      }

      // bump ring + lamp
      const bDur = rm ? BUMP_REDUCED_MS : BUMP_MS;
      const bAge = now - bumpStart;
      const bo = bAge < bDur ? (rm ? 1 : 1 - bAge / bDur) : 0;
      if (bo > 0) busy = true;
      if (Math.abs(bo - bumpLamp.shown) > 0.004) {
        bump.setAttribute('stroke-opacity', bo.toFixed(3));
        bumpLamp.dot.style.opacity = String(0.18 + 0.82 * bo);
        bumpLamp.shown = bo;
      }

      // part lamps: on while a note is held or just played, then fade to dim
      const heldParts = new Set(held.map(n => n.part));
      for (const [key, l] of Object.entries(lamps)) {
        let o;
        const age = now - l.start;
        if (heldParts.has(key) || age < minOn) o = 1;
        else if (rm) o = 0.18;
        else { o = Math.max(0.18, 1 - (age - minOn) / LAMP_FADE_MS); if (o > 0.18) busy = true; }
        if (age < minOn) busy = true;
        if (Math.abs(o - l.shown) > 0.004) { l.dot.style.opacity = o.toFixed(3); l.shown = o; }
      }

      // center + stats
      const last = notes.last();
      if (last) {
        const isDrum = last.part === 'drum';
        const dp = isDrum ? padsFor('drum', last.note, tables) : [];
        const main = isDrum ? (dp.length ? `Pad ${dp[0] + 1}` : `Note ${last.note}`) : noteName(last.note);
        setText(cNote, main);
        setText(sLast.v, main);
        setText(sLast.sub, isDrum ? `Drum · note ${last.note} · velocity ${last.vel}` : `${PART_NAMES[last.part] || 'Part'} · velocity ${last.vel}`);
      }
      setText(sHeld.v, String(held.length));
      const chordPart = held.filter(n => n.part === 'chord').map(n => n.note);
      const melodic = held.filter(n => n.part !== 'drum').map(n => n.note);
      const chordNotes = chordPart.length >= 3 ? chordPart : melodic;
      const name = chordName(chordNotes);
      setText(sChord.v, name || '—');
      setText(sChord.sub, name ? [...new Set(chordNotes)].sort((a, b) => a - b).map(noteName).join(' ') : 'Needs 3 or more held notes');

      // gesture meters
      const gs = notes.gestures();
      for (const m of Object.values(meters)) {
        const v = gs[m.gd.id];
        const at = gs.at[m.gd.id];
        const stale = v != null && now - at > STALE_MS;
        if (v != null && !stale) busy = true;
        if (v !== m.v) {
          m.v = v;
          if (v == null) { m.fill.style.width = '0'; m.val.textContent = '—'; m.row.setAttribute('aria-valuetext', 'no data yet'); m.row.removeAttribute('aria-valuenow'); }
          else {
            if (m.gd.centered) {
              const f = Math.max(-1, Math.min(1, v / (v < 0 ? 8192 : 8191))) * 50;
              m.fill.style.left = `${f < 0 ? 50 + f : 50}%`;
              m.fill.style.width = `${Math.abs(f)}%`;
              m.val.textContent = v > 0 ? `+${v}` : String(v);
            } else {
              m.fill.style.width = `${(Math.max(0, Math.min(127, v)) / 127) * 100}%`;
              m.val.textContent = String(v);
            }
            m.row.setAttribute('aria-valuenow', String(v));
            m.row.setAttribute('aria-valuetext', String(v));
          }
          m.row.classList.toggle('none', v == null);
        }
        const part = gs.part[m.gd.id];
        if (part !== m.part) { m.part = part; m.fill.style.background = part ? `var(--${part})` : ''; }
        if (stale !== m.stale) { m.row.classList.toggle('stale', stale); m.stale = stale; }
      }
      return busy;
    }

    // ---- wiring ----
    cleanup.push(notes.on(ev => {
      if (ev.hits.length) hitsQ.push(...ev.hits);
      if (hitsQ.length > 256) hitsQ = hitsQ.slice(-256);
      if (ev.bump) bumpFlag = true;
      want();
    }));
    cleanup.push(device.on('padTables', () => paintStatic()));
    cleanup.push(store.subscribe(paintStatic, ['device']));
    const onVis = () => { if (document.visibilityState === 'hidden') { if (raf) cancelAnimationFrame(raf); raf = 0; } else { lastFrame = 0; want(); } };
    document.addEventListener('visibilitychange', onVis);
    cleanup.push(() => document.removeEventListener('visibilitychange', onVis));
    cleanup.push(() => { mounted = false; if (raf) cancelAnimationFrame(raf); raf = 0; });

    // A just-played note should show right away when the screen opens.
    const last = notes.last();
    if (last && performance.now() - last.at < 300) hitsQ.push(last);
    if (performance.now() - (notes.bumpAt() || -1e9) < 300) bumpFlag = true;
    paintStatic();
  },
  unmount() { cleanup.forEach(f => { try { f(); } catch (e) { console.error(e); } }); cleanup = []; },
};
