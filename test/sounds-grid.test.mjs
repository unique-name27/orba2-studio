// The Sounds grid (SPEC 3.3, 3.4, 8.4, P3): its pure parts in src/renderer/soundsgrid.js (the reasons Load is
// hidden, which press sits in Load's spot, the badges, the header and page words, Load against the My sounds
// frame's ten spots, plain words), the grid hook's shot table, tools/check-grid.mjs, the actions' whyNot and the
// library's refusal reasons, and source checks of views/sounds.js (hidden, never greyed; flat and square).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const G = await import('../src/renderer/soundsgrid.js');
const { SPOTS, SPOT_NAMES } = await import('../src/renderer/views/mysounds-model.js');
const { GRID_SHOTS, GRID_SHOT_RE, parseGridShot, GRID_RECT_NAMES } = await import('../src/renderer/views/sounds.js');
const { parseGridLog, auditProblems, compareGrid } = await import('../tools/check-grid.mjs');
const { createActions } = await import('../src/renderer/actions.js');
const src = p => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

const READY = { status: 'ready', mode: 'control', modeReason: '' };
const BASS = { fileName: 'Deep_x.artipreset', part: 'bass', name: 'Deep', canLoad: true, loaded: false, onOrba: true };

test('loadReason (SPEC 3.4): the reasons Load is hidden, in their order; null when Load can run', () => {
  const r = o => G.loadReason({ entry: BASS, dev: READY, ...o });
  assert.equal(r({}), null, 'a sound on the Orba, plugged in, Control on, nothing busy');
  assert.equal(r({ entry: null }), G.PICK_FIRST);
  assert.equal(r({ entry: null, dev: {} }), G.PICK_FIRST, 'pick comes first');
  assert.equal(r({ dev: { status: 'searching' } }), G.PLUG_IN);
  assert.equal(r({ dev: { status: 'searching' }, entry: { ...BASS, canLoad: false } }), G.PLUG_IN, 'plug in before "not on your Orba"');
  // No Control: the nav's own reason, else what holds the Orba, else the wait.
  assert.equal(r({ dev: { ...READY, mode: 'observe', modeReason: 'Simulated: read-only' } }), 'Sounds can be loaded when Control is on. Simulated: read-only.');
  assert.equal(r({ dev: { ...READY, mode: 'observe', modeReason: '' }, held: 'Sending a sound to the Orba' }), 'Sounds can be loaded when Control is on. Sending a sound to the Orba.');
  assert.equal(r({ dev: { ...READY, mode: 'observe' } }), 'Sounds can be loaded when Control is on. Waiting for the Orba.');
  assert.equal(r({ dev: { ...READY, mode: 'observe' }, entry: { ...BASS, canLoad: false } }), 'Sounds can be loaded when Control is on. Waiting for the Orba.', 'Control before "not on your Orba"');
  assert.equal(r({ entry: { ...BASS, canLoad: false } }), G.NOT_ON_ORBA);
  assert.equal(r({ entry: { ...BASS, canLoad: false, loaded: true } }), G.NOT_ON_ORBA, '"not on your Orba" before "plays now"');
  assert.equal(r({ entry: { ...BASS, loaded: true } }), 'This is the sound your Bass plays now.');
  assert.equal(r({ entry: { ...BASS, loaded: true }, busy: true }), 'This is the sound your Bass plays now.', '"plays now" before busy');
  assert.equal(r({ busy: true }), G.LIB_BUSY);
  assert.equal(G.playsNow('lead'), 'This is the sound your Lead plays now.');
  assert.equal(G.playsNow('nope'), 'This is the sound your part plays now.');
  assert.equal(G.controlWhy('Waiting for a stable reading...'), 'Sounds can be loaded when Control is on. Waiting for a stable reading.');
  // deviceReason: the device and the job only (, . and Load before a sound is known; the library's whyNot).
  assert.equal(G.deviceReason({ dev: READY }), null);
  assert.equal(G.deviceReason({ dev: {} }), G.PLUG_IN);
  assert.equal(G.deviceReason({ dev: { ...READY, mode: 'observe', modeReason: 'Busy' } }), 'Sounds can be loaded when Control is on. Busy.');
  assert.equal(G.deviceReason({ dev: READY, busy: true }), G.LIB_BUSY);
  assert.equal(G.deviceReason(), G.PLUG_IN);
  assert.equal(G.modeWhyOf({ modeReason: 'A' }, 'B'), 'A');
  assert.equal(G.modeWhyOf({}, 'B'), 'B');
  assert.equal(G.modeWhyOf(), 'Waiting for the Orba.');
});

test('Load\'s spot (Q3, C5): Open in My sounds for a library sound My sounds lists as a Connect sound, else Load into its part; the badges', () => {
  const CONN = 'MockConn1_4d6f636b436f6e6e3100000000000000.artipreset';
  const rows = [
    { id: 'Bass1_aaaa', source: 'app', fileName: null, title: 'Bass1' },
    { id: `connect:${CONN}`, source: 'connect', fileName: CONN, title: 'MockConn1' },
  ];
  const conn = { ...BASS, fileName: CONN, name: 'MockConn1', canLoad: false, onOrba: false };
  assert.deepEqual(G.mineRowFor(conn, rows), rows[1]);
  assert.equal(G.mineRowFor(BASS, rows), null);
  assert.equal(G.mineRowFor({ ...BASS, fileName: null }, [{ source: 'connect', fileName: null }]), null, 'no file name, no match');
  assert.equal(G.mineRowFor(conn, [{ ...rows[1], source: 'app' }]), null, 'only a Connect row');
  assert.equal(G.mineRowFor(conn, null), null);
  assert.deepEqual(G.loadSpotFor(conn, rows), { kind: 'open', label: 'Open in My sounds', id: `connect:${CONN}` });
  assert.deepEqual(G.loadSpotFor(BASS, rows), { kind: 'load', label: 'Load into Bass' });
  assert.deepEqual(G.loadSpotFor({ ...BASS, part: 'lead' }, rows), { kind: 'load', label: 'Load into Lead' });
  assert.deepEqual(G.loadSpotFor(null, rows, 'chord'), { kind: 'load', label: 'Load into Chord' }, 'nothing chosen: the tab\'s part');
  assert.deepEqual(G.loadSpotFor(null, rows), { kind: 'load', label: 'Load into the part' });
  assert.equal(G.OPEN_MINE, 'Open in My sounds');
  // Badges: Loaded, On your Orba, In My sounds (a Connect sound), Library only, in that order.
  assert.deepEqual(G.badgeFor({ loaded: true, onOrba: true }, true), ['Loaded', 'loaded']);
  assert.deepEqual(G.badgeFor({ onOrba: true }, true), ['On your Orba', 'onorba']);
  assert.deepEqual(G.badgeFor({}, true), ['In My sounds', 'mine']);
  assert.deepEqual(G.badgeFor({}), ['Library only', 'libonly']);
  assert.deepEqual(G.badgeFor(null), ['Library only', 'libonly']);
});

test('the header line: "Bass now" names one of your sounds when the Orba plays it (by title or stem); the counts otherwise', () => {
  const rows = [{ id: 'a', source: 'app', title: 'DeepSubE1', stem: 'DeepSubE1' }, { id: 'b', source: 'connect', title: 'INCEPTION', stem: 'INCEPTION' }];
  assert.equal(G.bassNowLine({ bassName: 'DeepSubE1', rows, all: 60, onOrba: 41 }), 'Bass now: DeepSubE1, one of your sounds. 60 sounds, 41 on your Orba.');
  assert.equal(G.bassNowLine({ bassName: 'deep sub e1', rows, all: 60, onOrba: 41 }), 'Bass now: DeepSubE1, one of your sounds. 60 sounds, 41 on your Orba.', 'compared as the engine does');
  assert.equal(G.bassNowLine({ bassName: 'INCEPTION', rows, all: 1, onOrba: 0 }), 'Bass now: INCEPTION, one of your sounds. 1 sound, 0 on your Orba.');
  assert.equal(G.bassNowLine({ bassName: 'Orba 2 Bass', rows, all: 60, onOrba: 41 }), '60 sounds, 41 on your Orba.');
  assert.equal(G.bassNowLine({ bassName: '', rows, all: 2, onOrba: 2 }), '2 sounds, 2 on your Orba.');
  assert.equal(G.bassNowLine(), '0 sounds, 0 on your Orba.');
});

test('page info, Preview\'s reason, the hidden pager and Clear, and what I says on the grid', () => {
  // P3 fix W: line 1 is the page only (the header has the counts), so it is never cut.
  assert.equal(G.pageLine({ page: 2, pages: 4, total: 41, shown: 12, size: 12 }), 'Page 3 of 4');
  assert.equal(G.pageLine({ page: 0, pages: 1, total: 1 }), 'Page 1 of 1');
  assert.equal(G.pageLine({ page: 3, pages: 4, total: 41 }), 'Page 4 of 4');
  assert.equal(G.pageLine({ total: 0 }), 'No sounds');
  // Line 2 in the cell's words; the full sentence is the title (pageWhyFull), what I says and the status line.
  const spot = G.loadSpotFor(BASS, []);
  const ro = G.controlWhy('Several replies from the Orba failed in the last minute. Check the cable; control is paused.');
  assert.equal(G.pageReason(ro), G.CONTROL_ON, 'the nav\'s mode box beside it says the rest');
  assert.equal(G.pageReason(G.NOT_ON_ORBA), 'This sound is not on your Orba.');
  for (const r of [G.PICK_FIRST, G.PLUG_IN, G.playsNow('chord'), G.LIB_BUSY]) assert.equal(G.pageReason(r), r);
  assert.equal(G.pageReason(null), '');
  assert.equal(G.pageWhy({ spot, reason: ro }), G.CONTROL_ON);
  assert.equal(G.pageWhyFull({ spot, reason: ro }), ro);
  assert.equal(G.pageWhy({ spot: { kind: 'open', label: G.OPEN_MINE, id: 'x' } }), G.OPEN_LINE);
  assert.equal(G.pageWhy({ spot }), 'Press Load into Bass, or Enter on its cover.');
  const warn = { text: 'Asked the Orba to load Deep into Bass; it now reports “Something else”.', level: 'warn', name: 'Deep', part: 'bass' };
  assert.equal(G.pageWhy({ spot, last: warn }), 'The Orba reports another sound in Bass.');
  assert.equal(G.pageWhyFull({ spot, last: warn }), warn.text);
  assert.equal(G.lastLine({ text: 'Loaded Deep into Bass.', level: 'info', name: 'Deep', part: 'bass' }), 'Loaded Deep into Bass.');
  assert.equal(G.lastLine({ text: 'Deep was not loaded: The Orba did not answer.', level: 'error', name: 'Deep', part: 'bass' }), 'Deep was not loaded.');
  assert.equal(G.lastLine({ level: 'error' }), 'The last sound was not loaded.');
  assert.equal(G.lastLine(null), '');
  assert.equal(G.previewReason({ dev: READY, audition: false }), 'Preview plays only when Preview after loading is on (below).');
  assert.equal(G.previewReason({ dev: {}, audition: true }), 'Plug in your Orba to hear a preview.');
  assert.equal(G.previewReason({ dev: READY, held: 'Sending a sound to the Orba', audition: true }), 'The Orba is busy: Sending a sound to the Orba.');
  assert.equal(G.previewReason({ dev: READY, audition: true }), null);
  assert.deepEqual(G.hiddenControls({ page: 0, pages: 1, query: '' }), { prev: true, next: true, clear: true });
  assert.deepEqual(G.hiddenControls({ page: 0, pages: 3, query: 'x' }), { prev: true, next: false, clear: false });
  assert.deepEqual(G.hiddenControls({ page: 1, pages: 3 }), { prev: false, next: false, clear: true });
  assert.deepEqual(G.hiddenControls({ page: 2, pages: 3 }), { prev: false, next: true, clear: true });
  assert.equal(G.gridWhere({ part: 'bass', page: 2, pages: 4, entry: BASS, badge: 'On your Orba', spot, reason: null }),
    'Bass sounds, page 3 of 4. Chosen: Deep, On your Orba. Load into Bass loads it, or press Enter on its cover.');
  assert.equal(G.gridWhere({ part: 'bass', page: 0, pages: 4, entry: BASS, badge: 'Loaded', spot, reason: G.playsNow('bass') }),
    'Bass sounds, page 1 of 4. Chosen: Deep, Loaded. Load into Bass is hidden: This is the sound your Bass plays now.');
  assert.equal(G.gridWhere({ part: 'bass', entry: BASS, spot: { kind: 'open', label: G.OPEN_MINE, id: 'x' } }),
    'Bass sounds, page 1 of 1. Chosen: Deep. Open in My sounds opens its own screen.');
  assert.equal(G.gridWhere({ part: 'lead' }), 'Lead sounds, page 1 of 1.');
  assert.equal(G.gridWhere({}), 'All sounds, page 1 of 1.');
});

test('the detail panel\'s words: meta line, gesture notes, library lines; a generated cover is one flat colour, Lead grey', () => {
  assert.equal(G.metaLine({ part: 'bass', artist: 'Artiphon', usesSamples: true, source: 'user' }), 'Bass · by Artiphon · uses its own sound files · your library');
  assert.equal(G.metaLine({ part: 'lead' }), 'Lead');
  assert.equal(G.metaLine(null), '');
  assert.equal(G.GESTURE_WORDS.reading, 'Reading the sound file…');
  assert.equal(G.GESTURE_WORDS.none, 'The sound file lists no gestures.');
  assert.match(G.GESTURE_WORDS.guide('Made for C. '), /^Made for C\. Read from the sound file\./);
  assert.equal(G.GESTURE_WORDS.failed('bad'), 'Could not read the gestures: bad');
  assert.equal(G.artColor('lead'), 'var(--lead-flat)');
  assert.equal(G.artColor('bass'), 'var(--bass)');
  assert.equal(G.artColor(''), 'var(--lead-flat)');
});

/** Every text the grid's label functions make, over a spread of inputs (SPEC 8.6: "a grid test does the same"). */
function gridTexts() {
  const parts = ['drum', 'bass', 'chord', 'lead', null];
  const devs = [READY, {}, { ...READY, mode: 'observe', modeReason: 'Simulated: read-only' }, { ...READY, mode: 'observe' }];
  const entries = [null, BASS, { ...BASS, canLoad: false }, { ...BASS, loaded: true }, { ...BASS, part: 'lead', usesSamples: true, artist: 'A', source: 'user' }];
  const out = [G.PICK_FIRST, G.PLUG_IN, G.NOT_ON_ORBA, G.LIB_BUSY, G.OPEN_MINE, G.LIBRARY_READING, G.NO_LIBRARY,
    G.GESTURE_WORDS.reading, G.GESTURE_WORDS.none, G.GESTURE_WORDS.guide(''), G.GESTURE_WORDS.guide('Made for C. ')];
  for (const p of parts) out.push(G.playsNow(p), G.loadSpotFor(null, [], p).label);
  for (const dev of devs) {
    for (const held of [null, 'Sending a sound to the Orba']) {
      out.push(G.deviceReason({ dev, held }) || '', G.previewReason({ dev, held, audition: true }) || '', G.previewReason({ dev, held, audition: false }) || '');
      for (const e of entries) for (const busy of [false, true]) {
        const reason = G.loadReason({ entry: e, dev, held, busy });
        out.push(reason || '');
        if (e) out.push(G.metaLine(e), ...G.badgeFor(e).slice(0, 1), G.badgeFor(e, true)[0]);
        out.push(G.gridWhere({ part: e?.part, page: 1, pages: 3, entry: e, badge: e ? G.badgeFor(e)[0] : null, spot: G.loadSpotFor(e, []), reason }));
      }
    }
  }
  out.push(G.bassNowLine({ bassName: 'DeepSubE1', rows: [{ title: 'DeepSubE1', stem: 'DeepSubE1' }], all: 3, onOrba: 1 }), G.bassNowLine({ all: 1, onOrba: 1 }));
  out.push(G.pageLine({ page: 0, pages: 2, total: 13, shown: 12 }), G.pageLine({ total: 0 }));
  const pt = G.pageTexts({ names: LONG_NAMES });
  out.push(...pt.line1, ...pt.line2);
  return out.filter(Boolean);
}
/** The longest names of the stock Orba 2 sounds (core/vendor/stock-library.json): the last-load lines use them. */
const STOCK = JSON.parse(readFileSync(new URL('../src/core/vendor/stock-library.json', import.meta.url), 'utf8'));
const LONG_NAMES = [...new Set(Object.values(STOCK.presets).flat().map(p => p.name))].sort((a, b) => b.length - a.length).slice(0, 3);

test('plain words (8.6): no grid text says preset, sample, rung, latch, transcript, "Setup n", "INCEPTION check" or "Add sound"', () => {
  const texts = gridTexts();
  assert.ok(texts.length > 200, `${texts.length} texts`);
  for (const t of texts) {
    assert.doesNotMatch(t, G.PLAIN_WORDS_RE, t);
    assert.doesNotMatch(t, /Add sound/, t);
    assert.doesNotMatch(t, /undefined|null|NaN|\[object/, t);
  }
  // The pattern is the one of 8.6 and catches what it should.
  for (const bad of ['two presets', 'a Sample', 'rung 3', 'the latch', 'transcripts', 'Setup 2', 'the INCEPTION check', 'the Add sound screen']) assert.match(bad, G.PLAIN_WORDS_RE, bad);
  for (const ok of ['sound files', 'Samplers', 'unlatched', 'presetting']) assert.doesNotMatch(ok, G.PLAIN_WORDS_RE, ok);
  // views/sounds.js: no user string (a literal with a space; comments left out) uses the words either.
  const lits = stripComments(src('renderer/views/sounds.js')).match(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) || [];
  const userish = lits.map(s => s.slice(1, -1)).filter(s => /\s/.test(s) && !/^\s*\./.test(s) && !/[{};]\s*$/.test(s.trim()));
  assert.ok(userish.length > 20);
  for (const s of userish) { assert.doesNotMatch(s, G.PLAIN_WORDS_RE, s); assert.doesNotMatch(s, /Add sound/, s); }
});

// ---- P3 fix W: the page info is read in full ----------------------------------------------------------------
// A width model of the cell's font (Segoe UI), wide on purpose: each character's advance in em, rounded up (the real
// font is about 10 % narrower). Line 1 is 16 px semibold (taken as 16.8 px), line 2 14 px.
const EM = ch => (/[ijlI.,:;'!|]/.test(ch) ? 0.3 : /[ftr]/.test(ch) ? 0.4 : /[mw]/.test(ch) ? 0.9 : /[MW]/.test(ch) ? 1.0
  : /[A-Z]/.test(ch) ? 0.75 : /[0-9]/.test(ch) ? 0.6 : ch === ' ' ? 0.3 : /[“”‘’"()]/.test(ch) ? 0.4 : /[–—·…]/.test(ch) ? 0.9 : 0.62);
const textWidth = (t, px) => [...String(t)].reduce((w, ch) => w + EM(ch) * px, 0);
/** The lines a text takes in a box this wide (greedy word wrap, as the browser does; a word wider than the box: Infinity). */
function wrapLines(text, width, px) {
  let lines = 1, cur = '';
  for (const w of String(text).split(' ')) {
    if (textWidth(w, px) > width) return Infinity;
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, px) <= width) cur = next;
    else { lines++; cur = w; }
  }
  return lines;
}
const LINE1_PX = 16 * 1.05, LINE2_PX = 14;

test('P3 fix W: every text the page info can show is read in full in the narrowest cell (216 px at 1000x660): line 1 on one line, line 2 on at most two', () => {
  const W = G.PAGEINFO_MIN_W;
  assert.equal(W, 216, 'the grid hook\'s page info width at 1000x660 (218 at 1360x860, 304 at 1088x688)');
  assert.equal(G.LOADWHY_LINES, 2);
  assert.equal(LONG_NAMES.length, 3);
  const { line1, line2 } = G.pageTexts({ names: LONG_NAMES });
  for (const t of line1) assert.ok(textWidth(t, LINE1_PX) <= W, `line 1 "${t}": ${Math.round(textWidth(t, LINE1_PX))} px`);
  for (const t of line2) assert.ok(wrapLines(t, W, LINE2_PX) <= G.LOADWHY_LINES, `line 2 "${t}": ${wrapLines(t, W, LINE2_PX)} lines`);
  // pageTexts holds every line 2 the grid can make: each reason, part, device state and chosen sound, the Open line,
  // and the last-load lines (the stock sounds' longest names, as the library names them).
  const set = new Set(line2);
  const devs = [READY, {}, { ...READY, mode: 'observe', modeReason: 'Several replies from the Orba failed in the last minute. Check the cable; control is paused.' }, { ...READY, mode: 'observe' }];
  for (const part of ['drum', 'bass', 'chord', 'lead']) {
    const entries = [null, { ...BASS, part }, { ...BASS, part, canLoad: false }, { ...BASS, part, loaded: true }];
    for (const dev of devs) for (const held of [null, 'Sending a sound to the Orba']) for (const e of entries) for (const busy of [false, true]) {
      const reason = G.loadReason({ entry: e, dev, held, busy });
      const t = G.pageWhy({ spot: G.loadSpotFor(e, [], part), reason });
      assert.ok(set.has(t), `in pageTexts: "${t}"`);
    }
    for (const name of LONG_NAMES) for (const level of ['info', 'warn', 'error']) {
      const t = G.pageWhy({ spot: G.loadSpotFor({ ...BASS, part }, []), last: { text: `x ${name}`, level, name, part } });
      assert.ok(set.has(t), `in pageTexts: "${t}"`);
    }
  }
  assert.ok(set.has(G.pageWhy({ spot: { kind: 'open', label: G.OPEN_MINE, id: 'x' } })));
  // The model is not too kind: P3's line 1 and the full Control reason (as P3 showed them) do not fit (both ended in "…").
  assert.ok(textWidth('Page 3 of 4 · 41 sounds (25–36)', LINE1_PX) > W, 'P3\'s line 1 is cut at 216 px');
  assert.ok(textWidth('Page 3 of 4 · 41 sounds (25–36)', LINE1_PX) > 218, 'and at 218 px (1360x860)');
  assert.ok(textWidth(G.controlWhy('Simulated: read-only'), LINE2_PX) > 304, 'P3\'s one-line Control reason is cut at 304 px (1088x688)');
  assert.ok(wrapLines(G.controlWhy('Several replies from the Orba failed in the last minute. Check the cable; control is paused.'), W, LINE2_PX) > 2);
  // views/sounds.js: line 2 may take two lines (and no more) of 14 px, line 1 one; the row stays 64 px (22 + 2 + 2 x 18;
  // line 1 is 22 px tall because the font's line needs 21: the shot hook measured 21 in 20).
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.match(s, /#main \.snd-loadwhy \{[^}]*font-size: 14px;[^}]*line-height: 18px;[^}]*white-space: normal;[^}]*-webkit-line-clamp: 2;/);
  assert.match(s, /\.snd-pageline \{ line-height: 22px; white-space: nowrap;/);
  assert.match(s, /\.snd-pageinfo \{ height: 64px;[^}]*gap: 2px;/);
  assert.match(s, /\.snd-pager \{[^}]*height: 64px;/);
  assert.match(s, /loadWhyEl\.textContent = pageWhy\(\{ spot, reason, last: shown \}\);/);
  assert.match(s, /pageInfo\.title = `\$\{pageLineEl\.textContent\}\\n\$\{pageWhyFull\(\{ spot, reason, last: shown \}\)\}`;/);
});

test('Load against the frame\'s spots (SPEC 3.4, 8.4): grown by 8 px it overlaps no spot at --u 8 and 10; at --u 7 no spot centre is within 8 px', () => {
  // The frame's unit by window size (its own media queries) and a spot in window pixels.
  assert.equal(G.gridUnit(1360, 860), 10);
  assert.equal(G.gridUnit(1300, 830), 10);
  assert.equal(G.gridUnit(1299, 860), 8);
  assert.equal(G.gridUnit(1360, 829), 8);
  assert.equal(G.gridUnit(1088, 688), 8);
  assert.equal(G.gridUnit(1087, 688), 7);
  assert.equal(G.gridUnit(1088, 687), 7);
  assert.equal(G.gridUnit(1000, 660), 7);
  assert.deepEqual(G.FRAME_ORIGIN, { x: 232, y: 76 });
  assert.deepEqual(G.spotRect('stop', 10), { x: 232 + 840, y: 76, w: 200, h: 80 });
  assert.deepEqual(G.spotRect('main', 8, { x: 0, y: 0 }), { x: SPOTS.main.x * 8, y: SPOTS.main.y * 8, w: SPOTS.main.w * 8, h: SPOTS.main.h * 8 });
  // Load where the grid fixes put it (measured by the grid hook): clear at every size.
  assert.deepEqual(G.loadVsSpots({ x: 1119, y: 207, w: 200, h: 64 }, 10), []);
  assert.deepEqual(G.loadVsSpots({ x: 847, y: 207, w: 200, h: 64 }, 8), []);
  assert.deepEqual(G.loadVsSpots({ x: 759, y: 207, w: 200, h: 64 }, 7), []);
  // Load as it was before (the detail panel's button at 1360 x 860): under two of the frame's spots.
  assert.deepEqual(G.loadVsSpots({ x: 997, y: 427, w: 321, h: 84 }, 10), ['ans1', 'main']);
  // 8 px of margin at --u 8: a gap of 7 is too near, 8 is clear (the stop spot ends at y 76 + 64 = 140).
  assert.deepEqual(G.loadVsSpots({ x: 232 + 84 * 8, y: 147, w: 100, h: 20 }, 8), ['stop']);
  assert.deepEqual(G.loadVsSpots({ x: 232 + 84 * 8, y: 148, w: 100, h: 20 }, 8), []);
  assert.deepEqual(G.loadVsSpots({ x: 232 + 84 * 8, y: 147, w: 100, h: 20 }, 8, G.FRAME_ORIGIN, 6), [], 'the margin is a parameter');
  // --u 7: touching an edge is allowed; covering a spot's centre (or coming within 8 px of it) is not.
  const ans0 = G.spotRect('ans0', 7);
  const cx = ans0.x + ans0.w / 2, cy = ans0.y + ans0.h / 2;
  assert.deepEqual(G.loadVsSpots({ x: ans0.x, y: ans0.y - 60, w: 100, h: 62 }, 7), [], 'its top edge only');
  assert.deepEqual(G.loadVsSpots({ x: cx - 50, y: cy - 20, w: 100, h: 40 }, 7), ['ans0']);
  assert.deepEqual(G.loadVsSpots({ x: cx + 8, y: cy - 20, w: 100, h: 40 }, 7), ['ans0'], '8 px from the centre');
  assert.deepEqual(G.loadVsSpots({ x: cx + 9, y: cy - 20, w: 100, h: 40 }, 7), []);
  // No Load at all (hidden by display, or not there) is a failure of its own.
  assert.deepEqual(G.loadVsSpots(null, 8), ['no Load']);
  assert.deepEqual(G.loadVsSpots({ x: 0, y: 0, w: 0, h: 64 }, 8), ['no Load']);
  assert.equal(SPOT_NAMES.length, 10);
});

test('the grid hook\'s shots (8.4): each name of the set has a recipe; size segments are dropped from the file name', () => {
  for (const n of ['bass', 'bass-nocontrol', 'lead', 'search', 'page2', 'connect', 'mine-bass']) assert.ok(GRID_SHOTS[n], n);
  assert.deepEqual(GRID_SHOTS.connect, { part: 'bass', connect: true });
  assert.deepEqual(GRID_SHOTS['mine-bass'], { part: 'bass', mineBass: true });
  assert.deepEqual(GRID_SHOTS.page2, { part: 'lead', page: 1 });
  assert.ok(Object.isFrozen(GRID_SHOTS));
  assert.deepEqual(parseGridShot('C:/x/grid-bass-1088x688.png'), { name: 'bass' });
  assert.deepEqual(parseGridShot('grid-bass-nocontrol-1360x860.png'), { name: 'bass-nocontrol' });
  assert.deepEqual(parseGridShot('grid-mine-bass.png'), { name: 'mine-bass' });
  assert.deepEqual(parseGridShot('grid-page2-1000.png'), { name: 'page2' });
  assert.equal(parseGridShot('grid-1088x688.png'), null);
  assert.equal(parseGridShot('mysounds-sounds.png'), null);
  assert.equal(parseGridShot(null), null);
  assert.ok(GRID_SHOT_RE.test('grid-e4.png'));
  for (const n of ['load', 'pager', 'pageinfo', 'next', 'mysounds', 'cover0', 'detail', 'nav', 'row1', 'row2']) assert.ok(GRID_RECT_NAMES.includes(n), n);
});

const LOG = (o = {}) => [
  'noise before',
  `[renderer] [grid-hook] shot ${o.shot ?? 'bass'}`,
  `[renderer] [grid-hook] rects head=1,2,3,4 load=${o.load ?? '847,207,200,64'} mysounds=${o.mine ?? '1306,324,264,96'}`,
  `[renderer] [grid-hook] load-vs-spots: ${o.lvs ?? 'none'} | --u 8px | origin 232,76 | load shown: Load into Bass`,
  `[renderer] [grid-hook] greyed: ${o.greyed ?? 'none'}`,
  `[renderer] [grid-hook] cut: ${o.cut ?? 'none'}`,
  `[renderer] [grid-hook] pager: ${o.pager ?? 'h=64, lines=1,1'}`,
  ...(o.fit === null ? [] : [`[renderer] [grid-hook] pageinfo fit: ${o.fit ?? 'none'} | 60 texts | cell 412,283,304,64 | longest names: A`]),
  `[renderer] [grid-hook] viewport ${o.vp ?? '1088x690'}`,
].join('\r\n');
const dirOf = logs => new Map(logs.map((t, i) => { const g = parseGridLog(t); return [`${g.shot}@${g.viewport}`, { ...g, file: `f${i}.txt` }]; }));

test('tools/check-grid.mjs: rectangles by shot and size; a change fails unless listed as moved; a new rectangle is added; the audits from the grid fixes on', () => {
  const g = parseGridLog(LOG());
  assert.equal(g.shot, 'bass');
  assert.equal(g.viewport, '1088x690');
  assert.deepEqual(g.rects, { head: '1,2,3,4', load: '847,207,200,64', mysounds: '1306,324,264,96' });
  assert.deepEqual(g.audits, { loadVsSpots: 'none', greyed: 'none', cut: 'none', pager: 'h=64, lines=1,1', fit: 'none' });
  assert.deepEqual(auditProblems(g), []);
  // P3 fix W: line 2 may take two lines (the row stays 64 px); line 1 one; every text must fit its cell (pageinfo fit).
  assert.deepEqual(auditProblems(parseGridLog(LOG({ pager: 'h=64, lines=1,2' }))), []);
  for (const bad of ['h=64, lines=1,3', 'h=64, lines=2,1', 'h=64, lines=1,0', 'h=63, lines=1,1', 'h=-, lines=-,-']) {
    assert.deepEqual(auditProblems(parseGridLog(LOG({ pager: bad }))), [`pager: ${bad}`], bad);
  }
  assert.deepEqual(auditProblems(parseGridLog(LOG({ fit: 'line 2 "x" (3 lines)' }))), ['pageinfo fit: line 2 "x" (3 lines)']);
  assert.deepEqual(auditProblems(parseGridLog(LOG({ fit: null }))), ['pageinfo fit: missing'], 'a log from before the P3 fixes has no fit line');
  assert.deepEqual(auditProblems(parseGridLog(LOG({ lvs: 'ans1, main', greyed: 'Load', pager: 'h=96, lines=2,1' }))),
    ['load-vs-spots: ans1, main', 'greyed: Load', 'pager: h=96, lines=2,1']);
  assert.deepEqual(auditProblems({ audits: {} }), ['load-vs-spots: missing', 'greyed: missing', 'cut: missing', 'pager: missing', 'pageinfo fit: missing']);
  const before = dirOf([LOG(), LOG({ shot: 'lead' })]);
  // The same: passes.
  assert.equal(compareGrid(before, dirOf([LOG(), LOG({ shot: 'lead' })])).failures, 0);
  // Load moved: fails unless listed.
  const after = dirOf([LOG({ load: '1,1,200,64' }), LOG({ shot: 'lead' })]);
  const r1 = compareGrid(before, after);
  assert.equal(r1.failures, 1);
  assert.match(r1.lines.join('\n'), /FAIL bass@1088x690: load 847,207,200,64 -> 1,1,200,64/);
  const r2 = compareGrid(before, after, { moved: ['load'] });
  assert.equal(r2.failures, 0);
  assert.deepEqual(r2.moved, ['load']);
  // A rectangle that was not there before ('-') is added, not moved.
  const r3 = compareGrid(dirOf([LOG({ mine: '-' })]), dirOf([LOG()]));
  assert.equal(r3.failures, 0);
  assert.match(r3.lines[0], /^add {2}bass@1088x690: mysounds 1306,324,264,96/);
  // A shot of the before set that is missing after fails; a new one is only noted.
  const r4 = compareGrid(before, dirOf([LOG(), LOG({ shot: 'search' })]));
  assert.equal(r4.failures, 1);
  assert.ok(r4.lines.some(l => /^note search@1088x690/.test(l)));
  // The same window size only: a shot at another size is another shot.
  assert.equal(compareGrid(dirOf([LOG()]), dirOf([LOG({ vp: '1360x862' })])).failures, 1);
  // --audits: every after log must pass them.
  assert.equal(compareGrid(before, dirOf([LOG({ cut: 'Load 210>196' }), LOG({ shot: 'lead' })]), { audits: true }).failures, 1);
  assert.equal(compareGrid(before, dirOf([LOG({ cut: 'Load 210>196' }), LOG({ shot: 'lead' })])).failures, 0, 'not without --audits');
});

test('actions: a refused action says its own reason (whyNot) on the status line, else the plain line', async () => {
  const said = [];
  let st = { device: { status: 'ready', mode: 'observe' } };
  const actions = createActions({ onStatus: (t, l) => said.push([t, l]), onError: () => {}, burstMs: () => 0 });
  actions.setContext({ store: { get: () => st } });
  let ran = 0;
  actions.define({ id: 'x.why', label: 'X', enabled: s => s.device.mode === 'control', whyNot: s => (s.device.mode === 'control' ? null : 'Sounds can be loaded when Control is on.'), run: () => { ran++; } });
  actions.define({ id: 'x.plain', label: 'Plain', enabled: () => false, run: () => { ran++; } });
  actions.define({ id: 'x.throws', label: 'Throws', enabled: () => false, whyNot: () => { throw new Error('no'); }, run: () => { ran++; } });
  assert.equal(await actions.run('x.why'), false);
  assert.deepEqual(said.at(-1), ['Sounds can be loaded when Control is on.', 'warn']);
  assert.equal(await actions.run('x.plain'), false);
  assert.deepEqual(said.at(-1), ['Plain is not available right now.', 'warn']);
  assert.equal(await actions.run('x.throws'), false);
  assert.deepEqual(said.at(-1), ['Throws is not available right now.', 'warn'], 'a whyNot that throws: the plain line');
  // P3 check D: actions.refusal() is gone (nothing but this test used it); the reason reaches the user through run().
  // views/sounds.js no longer imports deviceReason (the library's whyNot uses it).
  assert.equal(actions.refusal, undefined);
  assert.doesNotMatch(stripComments(src('renderer/views/sounds.js')), /\bdeviceReason\b/);
  st = { device: { status: 'ready', mode: 'control' } };
  assert.equal(ran, 0);
  assert.equal(await actions.run('x.why'), true);
  assert.equal(ran, 1);
});

test('library: , . and Load say why they are refused (the device and the job), and the last load\'s result is kept for the page info', async () => {
  const library = (await import('../src/renderer/engines/library.js')).default;
  const { STOCK_BASS_FILE } = await import('../src/renderer/engines/addsound.js');
  const defs = {};
  let st = { device: { status: 'ready', mode: 'control', state: {} }, settings: {}, library: { presets: [], songs: [] } };
  let answer = 'Orba 2 Bass', fail = null;
  const said = [];
  const device = { state: {}, held: null, on: () => () => {}, selectPreset: async () => { if (fail) throw new Error(fail); return answer; } };
  const ctx = {
    device, store: { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} },
    actions: { define: d => { defs[d.id] = d; } }, ui: { status: (t, l) => said.push([t, l]), pushEscape: () => () => {} },
    settings: { get: () => ({}), save() {} }, engines: {}, stockFiles: new Set([STOCK_BASS_FILE]), allowedFiles: null,
  };
  const lib = await library.install(ctx);
  const why = id => defs[id].whyNot(st);
  for (const id of ['sound.load', 'sound.next', 'sound.prev']) {
    assert.equal(why(id), null, id);
    st = { ...st, device: { ...st.device, status: 'searching' } };
    assert.equal(why(id), G.PLUG_IN, id);
    st = { ...st, device: { status: 'ready', mode: 'observe', modeReason: 'Simulated: read-only', state: {} } };
    assert.equal(why(id), 'Sounds can be loaded when Control is on. Simulated: read-only.', id);
    st = { ...st, device: { status: 'ready', mode: 'control', modeReason: '', state: {} }, addSound: { job: { phase: 'listing' } } };
    assert.equal(why(id), G.LIB_BUSY, id);
    st = { ...st, addSound: { job: { phase: 'idle' } } };
  }
  // The last load's result: what the status line said, and a failure in its own words.
  assert.equal(lib.lastResult(), null);
  await lib.load('bass', STOCK_BASS_FILE);
  // P3 fix W: with the sound's name and part, so the page info says it in its own words (lastLine).
  assert.deepEqual(lib.lastResult(), { text: 'Loaded Orba 2 Bass into Bass.', level: 'info', name: 'Orba 2 Bass', part: 'bass' });
  assert.equal(G.lastLine(lib.lastResult()), 'Loaded Orba 2 Bass into Bass.');
  answer = 'Something else';
  await lib.load('bass', STOCK_BASS_FILE);
  assert.equal(lib.lastResult().level, 'warn');
  assert.match(lib.lastResult().text, /^Asked the Orba to load Orba 2 Bass into Bass; it now reports “Something else”\.$/);
  assert.equal(G.lastLine(lib.lastResult()), 'The Orba reports another sound in Bass.');
  fail = 'The Orba did not answer.';
  await assert.rejects(lib.load('bass', STOCK_BASS_FILE));
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(lib.lastResult(), { text: 'Orba 2 Bass was not loaded: The Orba did not answer.', level: 'error', name: 'Orba 2 Bass', part: 'bass' });
  assert.equal(G.lastLine(lib.lastResult()), 'Orba 2 Bass was not loaded.');
  // The library still names its "not on your Orba" line (the grid's reason, one text).
  const { NOT_ON_ORBA } = await import('../src/renderer/engines/library.js');
  assert.equal(NOT_ON_ORBA, G.NOT_ON_ORBA);
});

test('views/sounds.js (3.3, 3.4): hidden, never greyed; the grid\'s buttons never take aria-disabled; flat and square; one Load', () => {
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.doesNotMatch(s, /setAttribute\('aria-disabled'/, 'nothing on the grid is greyed');
  assert.doesNotMatch(s, /querySelectorAll\('button\[data-action\]'\)\)\s*btn\.setAttribute/, 'the old per-paint loop is gone');
  assert.match(s, /const button = \(id, o\) => ui\.actionButton\(id, \{ \.\.\.o, aria: false \}\);/);
  assert.equal(s.match(/ui\.actionButton\(/g)?.length, 1, 'every action button of the grid goes through button()');
  assert.match(s, /\.snd \.snd-gone \{ visibility: hidden !important; \}/);
  assert.match(s, /\.snd \{[^}]*--radius-sm: 0;/);
  assert.doesNotMatch(s, /radial-gradient|linear-gradient|hue-rotate|purple|glow/i, 'flat colours');
  for (const m of s.matchAll(/border-radius:\s*([^;]+);/g)) assert.match(m[1].trim(), /^(0|var\(--radius-sm\))$/, m[0]);
  assert.doesNotMatch(s, /box-shadow:(?!\s*none\s*;)[^;]+;/, 'no shadows');
  assert.equal(s.match(/'data-g': 'load'/g)?.length, 1, 'one Load, at the right end of row 2');
  assert.match(s, /\.snd \.snd-load \{[^}]*width: 200px;[^}]*height: 64px;/);
  assert.match(s, /\.snd-bar \{[^}]*flex-wrap: nowrap;/);
  // The grid follows My sounds (rows and job) and gives I its where line while it is mounted.
  assert.match(s, /store\.subscribe\(s => \{\s*const k = \[s\.addSound\?\.mySounds, s\.addSound\?\.job\?\.phase\];/);
  assert.match(s, /eng\?\.setGridWhere\?\.\(/);
  // app.js's generic syncs skip the grid as they skip the frame.
  const app = src('renderer/app.js');
  assert.match(app, /if \(!b\.closest\('\.wz, \.snd'\)\) setActionDisabled\(b, /);
  // soundsgrid.js is pure: no DOM, no store.
  const g = stripComments(src('renderer/soundsgrid.js'));
  assert.doesNotMatch(g, /\bdocument\b|\bwindow\b|store\.|getComputedStyle/);
});

// ---- P3 check A: the focus never jumps onto a cover --------------------------------------------------------
/** A tiny stand-in for the grid's elements: classes, data-g, a parent, focus(); and a document with activeElement. */
function fakeGrid() {
  const doc = { body: null, activeElement: null };
  const el = (g = '', parent = null, cls = []) => {
    const n = {
      parent, classes: new Set(cls), dataset: g ? { g } : {}, tabIndex: -1, focused: 0,
      focus() { n.focused++; doc.activeElement = n; },
      contains(x) { for (let y = x; y; y = y.parent) if (y === n) return true; return false; },
      closest(sel) { const c = sel.replace(/^\./, ''); for (let y = n; y; y = y.parent) if (y.classes.has(c)) return y; return null; },
    };
    return n;
  };
  doc.body = el();
  const root = el('', null, ['snd']);
  const search = el('search', root), clear = el('clear', root), load = el('load', root), prev = el('prev', root), next = el('next', root), preview = el('preview', root);
  const slots = Array.from({ length: 12 }, (_, i) => { const card = el('', root, ['snd-card']); return { i, card, main: el(i ? '' : 'cover0', card, ['snd-main']), star: el('', card, ['snd-star']), file: `S${i}.artipreset` }; });
  const hide = n => n.classes.add('snd-gone');
  const covers = () => slots.flatMap(s => [s.main, s.star]);
  doc.activeElement = doc.body;
  return { doc, root, search, clear, load, prev, next, preview, slots, hide, covers };
}
/** One paint as views/sounds.js does it: note the focus and its card's sound, change the page, then the focus step. */
function paintOnce(f, gridRefocus, change) {
  const ae = f.doc.activeElement;
  const before = ae && ae !== f.root && f.root.contains(ae) ? ae : null;
  const fileBefore = before ? f.slots.find(s => s.main === before || s.star === before)?.file ?? null : null;
  change();
  return gridRefocus({ root: f.root, search: f.search, slots: f.slots, before, fileBefore, doc: f.doc });
}

test('P3 check A: a press that hides under the focus hands it to the grid itself (Clear: the search box), never to a cover; a cover whose sound changed under the focus gives it up too', async () => {
  const { gridRefocus } = await import('../src/renderer/views/sounds.js');
  assert.equal(G.focusAfterHide('clear'), 'search');
  for (const n of ['next', 'prev', 'load', 'preview', 'mysounds', undefined]) assert.equal(G.focusAfterHide(n), 'grid', String(n));
  // The check's case: Enter on Next until the last page. The page turn chose that page's first sound (its cover has
  // tabindex 0, as setRoving gives it), Next hides: the focus goes to the grid, where the next Enter does nothing.
  let f = fakeGrid();
  f.next.focus();
  let to = paintOnce(f, gridRefocus, () => {
    f.slots.forEach((s, i) => { s.file = `P4_${i}.artipreset`; s.main.tabIndex = i === 0 ? 0 : -1; });
    f.hide(f.next);
  });
  assert.equal(to, f.root);
  assert.equal(f.doc.activeElement, f.root, 'the grid itself (.snd, tabindex -1)');
  assert.ok(!f.covers().includes(f.doc.activeElement), 'never a cover');
  assert.equal(f.slots[0].main.focused, 0, 'the chosen cover is never focused');
  // The same with Previous on page 1, with Load (the sound loaded: "plays now") and with Preview.
  for (const name of ['prev', 'load', 'preview']) {
    f = fakeGrid();
    f[name].focus();
    paintOnce(f, gridRefocus, () => { f.slots[0].main.tabIndex = 0; f.hide(f[name]); });
    assert.equal(f.doc.activeElement, f.root, name);
  }
  // Clear: the search box (Enter there only searches, and it is where the user types).
  f = fakeGrid();
  f.clear.focus();
  paintOnce(f, gridRefocus, () => { f.slots[0].main.tabIndex = 0; f.hide(f.clear); });
  assert.equal(f.doc.activeElement, f.search);
  // A shown press keeps the focus: nothing moves.
  f = fakeGrid();
  f.next.focus();
  assert.equal(paintOnce(f, gridRefocus, () => { f.slots.forEach((s, i) => { s.file = `P2_${i}.artipreset`; }); }), null);
  assert.equal(f.doc.activeElement, f.next);
  // A cover (or its star) that shows another sound after the repaint (a page turn, a rescan, a filter): the grid.
  for (const part of ['main', 'star']) {
    f = fakeGrid();
    f.slots[3][part].focus();
    paintOnce(f, gridRefocus, () => { f.slots[3].file = 'Other.artipreset'; });
    assert.equal(f.doc.activeElement, f.root, `${part}: its sound changed`);
    f = fakeGrid();
    f.slots[3][part].focus();
    assert.equal(paintOnce(f, gridRefocus, () => { f.slots[3].main.tabIndex = 0; }), null, `${part}: the same sound keeps the focus`);
    assert.equal(f.doc.activeElement, f.slots[3][part]);
  }
  // The repaint took the focus out of the grid (an emptied card is inert): the grid, never <body>.
  f = fakeGrid();
  f.slots[11].main.focus();
  paintOnce(f, gridRefocus, () => { f.slots[11].file = null; f.doc.activeElement = f.doc.body; });
  assert.equal(f.doc.activeElement, f.root);
  // The focus outside the grid (the nav, the dock) is never taken.
  f = fakeGrid();
  const nav = { focus() {} };
  f.doc.activeElement = nav;
  assert.equal(paintOnce(f, gridRefocus, () => f.hide(f.next)), null);
  assert.equal(f.doc.activeElement, nav);
  f.doc.activeElement = f.doc.body;
  assert.equal(paintOnce(f, gridRefocus, () => {}), null, 'body before and after: not the grid\'s focus');
});

test('P3 check A (the whole renderer): no repaint, hide, mode switch or confirm puts the focus on a cover; Enter does nothing on the grid itself', () => {
  const s = stripComments(src('renderer/views/sounds.js'));
  // paint(): the focus and its card noted before, the one focus step after; the old step (the chosen cover) is gone.
  assert.match(s, /const paint = \(\) => \{\s*const ae = document\.activeElement;\s*const before = ae && ae !== root && root\.contains\(ae\) \? ae : null;\s*const fileBefore = [^\n]+\n\s*paintBars\(\);\s*paintSlots\(\);\s*paintDetail\(\);\s*gridRefocus\(\{ root, search, slots, before, fileBefore \}\);\s*\};/);
  assert.doesNotMatch(s, /x\.main\.tabIndex === 0/, 'P3\'s focus step (to the cover with tabindex 0) is gone');
  assert.doesNotMatch(s, /\(s \? s\.main : root\)\.focus/);
  // Every .focus( in the view: the step's own target, the search box's Esc (none), the arrow keys' cover (the user moved
  // there with an arrow key), and the grid itself at mount. No other place moves the focus to a cover.
  const calls = [...s.matchAll(/([\w.\]\[]+)\.focus\(/g)].map(m => m[1]);
  assert.deepEqual(calls.sort(), ['root', 'slots[idx].main', 'to'].sort(), calls.join(', '));
  assert.match(s, /if \(idx >= 0\) \{ setRoving\(idx\); slots\[idx\]\.main\.focus\(\); \}/, 'only after an arrow key the user pressed');
  // At mount (a switch from My sounds takes the frame and the focus with it): the grid itself, only from <body>.
  assert.match(s, /paint\(\);\s*if \(!document\.activeElement \|\| document\.activeElement === document\.body\) root\.focus\(\{ preventScroll: true \}\);\s*\}/);
  // Enter does nothing on the grid itself: its one key handler is on the list of covers and acts on a cover only.
  assert.doesNotMatch(s, /root\.addEventListener\('key/);
  assert.match(s, /grid\.addEventListener\('keydown', e => \{\s*if \(e\.defaultPrevented[^\n]+\n\s*const slot = slots\.find\(s => s\.main === e\.target\);\s*if \(!slot \|\| !slot\.file\) return;/);
  assert.match(s, /const root = h\('div', \{ class: 'snd', tabindex: '-1'/);
  // The grid sets no confirm fallback (a confirm closing never picks a grid element for it) and opens no confirm.
  assert.doesNotMatch(s, /setFocusFallback|ui\.confirm\(/);
  // ui.js: a confirm gives the focus back only to the element that had it (still shown), the one shown button of the
  // same action, or the screen's own fallback; never a guess among the covers (they have no data-action).
  const u = stripComments(src('renderer/ui.js'));
  assert.match(u, /const twins = focusablesIn\(document\.body\)\.filter\(b => b !== el && b\.dataset\?\.action === id && isShown\(b\)\);\s*if \(twins\.length === 1\) return twins\[0\];/);
  assert.doesNotMatch(s, /class: 'snd-main'[^)]*'data-action'/, 'a cover has no data-action');
  // The frame (views/mysounds.js): a hiding press hands the focus to its pair or the frame, never an answer spot.
  const m = stripComments(src('renderer/views/mysounds.js'));
  assert.match(m, /const fallbackFor = \(except = null\) => \[PAIR\.get\(except\) \|\| null\]\s*\.find\(n => n && n !== except && !isGone\(n\) && !toHide\.includes\(n\)\) \|\| frame;/);
});
