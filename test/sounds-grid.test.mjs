// The Sounds grid (SPEC 3.3, 3.4, 8.4, P3): its pure parts in src/renderer/soundsgrid.js (the reasons Load is
// hidden, which press sits in Load's spot, the badges, the header and page words, Load against the My sounds
// frame's ten spots, plain words), the grid hook's shot table, tools/check-grid.mjs, the actions' whyNot and the
// library's refusal reasons, and source checks of views/sounds.js (hidden, never greyed; flat and square).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// core/device.js REPLIES_FAILED (kept in step by the L2 test below).
const REPLIES_FAILED_TEXT = 'Several replies from the Orba failed in the last minute. Check the cable, then press Try again.';

const G = await import('../src/renderer/soundsgrid.js');
const M = await import('../src/renderer/views/mysounds-model.js');
const { SPOT_NAMES } = M;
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
  assert.equal(r({ dev: { ...READY, mode: 'observe', modeReason: 'Simulated: read-only' } }), 'Sounds can be loaded when Orba Control is enabled. Simulated: read-only.');
  assert.equal(r({ dev: { ...READY, mode: 'observe', modeReason: '' }, held: 'Sending a sound to the Orba' }), 'Sounds can be loaded when Orba Control is enabled. Sending a sound to the Orba.');
  assert.equal(r({ dev: { ...READY, mode: 'observe' } }), 'Sounds can be loaded when Orba Control is enabled. Waiting for the Orba.');
  assert.equal(r({ dev: { ...READY, mode: 'observe' }, entry: { ...BASS, canLoad: false } }), 'Sounds can be loaded when Orba Control is enabled. Waiting for the Orba.', 'Control before "not on your Orba"');
  assert.equal(r({ entry: { ...BASS, canLoad: false } }), G.NOT_ON_ORBA);
  assert.equal(r({ entry: { ...BASS, canLoad: false, loaded: true } }), G.NOT_ON_ORBA, '"not on your Orba" before "plays now"');
  assert.equal(r({ entry: { ...BASS, loaded: true } }), 'This is the sound your Bass plays now.');
  assert.equal(r({ entry: { ...BASS, loaded: true }, busy: true }), 'This is the sound your Bass plays now.', '"plays now" before busy');
  assert.equal(r({ busy: true }), G.LIB_BUSY);
  assert.equal(G.playsNow('lead'), 'This is the sound your Lead plays now.');
  assert.equal(G.playsNow('nope'), 'This is the sound your part plays now.');
  assert.equal(G.controlWhy('Waiting for a stable reading...'), 'Sounds can be loaded when Orba Control is enabled. Waiting for a stable reading.');
  // deviceReason: the device and the job only (, . and Load before a sound is known; the library's whyNot).
  assert.equal(G.deviceReason({ dev: READY }), null);
  assert.equal(G.deviceReason({ dev: {} }), G.PLUG_IN);
  assert.equal(G.deviceReason({ dev: { ...READY, mode: 'observe', modeReason: 'Busy' } }), 'Sounds can be loaded when Orba Control is enabled. Busy.');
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

test('R2 (DESIGN C5): the header line names the tab\'s part now: "Lead now", "Chord now"; never on the Drum tab; a sound of another part is not it', () => {
  const rows = [{ id: 'a', source: 'app', title: 'Wob', stem: 'Wob', part: 'lead' }, { id: 'b', source: 'app', title: 'Pad', stem: 'Pad', part: 'chord' },
    { id: 'c', source: 'app', title: 'DeepSubE1', stem: 'DeepSubE1' }];
  assert.equal(G.partNowLine({ part: 'lead', name: 'Wob', rows, all: 60, onOrba: 41 }), 'Lead now: Wob, one of your sounds. 60 sounds, 41 on your Orba.');
  assert.equal(G.partNowLine({ part: 'chord', name: 'pad', rows, all: 5, onOrba: 1 }), 'Chord now: Pad, one of your sounds. 5 sounds, 1 on your Orba.');
  // A row with no part is a Bass sound; partNowLine with no part is the Bass.
  assert.equal(G.partNowLine({ name: 'DeepSubE1', rows, all: 60, onOrba: 41 }), 'Bass now: DeepSubE1, one of your sounds. 60 sounds, 41 on your Orba.');
  assert.equal(G.partNowLine({ part: 'bass', name: 'Wob', rows, all: 60, onOrba: 41 }), '60 sounds, 41 on your Orba.', 'a Lead sound is never the Bass now');
  assert.equal(G.partNowLine({ part: 'lead', name: 'DeepSubE1', rows, all: 60, onOrba: 41 }), '60 sounds, 41 on your Orba.', 'a Bass sound is never the Lead now');
  assert.equal(G.partNowLine({ part: 'drum', name: 'Wob', rows, all: 9, onOrba: 9 }), '9 sounds, 9 on your Orba.', 'no own Drum sounds');
  assert.equal(G.partNowLine({ part: 'lead', name: 'Wob', rows, all: 60, onOrba: 41, match: { n: 3, of: 60 } }), '3 of 60 sounds match. Lead now: Wob, one of your sounds.');
  // bassNowLine is partNowLine of the Bass, word for word.
  for (const name of ['DeepSubE1', 'Wob', '']) assert.equal(G.bassNowLine({ bassName: name, rows, all: 2, onOrba: 1 }), G.partNowLine({ part: 'bass', name, rows, all: 2, onOrba: 1 }));
  // views/sounds.js: each tab's line, from that part's name register.
  const v = src('renderer/views/sounds.js');
  assert.match(v, /const nowName = Object\.hasOwn\(OWN_PARTS, b\.part\) \? store\.get\(\)\.device\?\.state\?\.\[OWN_PARTS\[b\.part\]\.nameKey\] \|\| '' : '';/);
});

test('page info, Preview\'s reason, the hidden pager and Clear, and what I says on the grid', () => {
  // P3 fix W: line 1 is the page only (the header has the counts), so it is never cut.
  assert.equal(G.pageLine({ page: 2, pages: 4, total: 41, shown: 12, size: 12 }), 'Page 3 of 4');
  assert.equal(G.pageLine({ page: 0, pages: 1, total: 1 }), 'Page 1 of 1');
  assert.equal(G.pageLine({ page: 3, pages: 4, total: 41 }), 'Page 4 of 4');
  assert.equal(G.pageLine({ total: 0 }), 'No sounds');
  // Line 2 in the cell's words; the full sentence is the title (pageWhyFull), what I says and the status line.
  const spot = G.loadSpotFor(BASS, []);
  const ro = G.controlWhy(REPLIES_FAILED_TEXT);
  // P3 fixes 2 (L2): the Orba's reason in short words, here in line 2 (the nav's mode box is cut at 1000 and 1088 px
  // wide, so it does not show the reason there); the full reason is the cell's title, what I says and the status line.
  assert.equal(G.pageReason(ro), 'Control disabled. Replies from the Orba failed.', 'line 2 says why Control is off');
  assert.equal(G.pageReason(G.NOT_ON_ORBA), 'This sound is not on your Orba.');
  for (const r of [G.PICK_FIRST, G.PLUG_IN, G.playsNow('chord'), G.LIB_BUSY]) assert.equal(G.pageReason(r), r);
  assert.equal(G.pageReason(null), '');
  assert.equal(G.pageWhy({ spot, reason: ro }), 'Control disabled. Replies from the Orba failed.');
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
  // Round 3: the hint (default and remapped keys) and the header's match count with the filters named.
  out.push(G.gridHint(), G.gridHint({ prev: 'Shift+KeyJ', next: null }));
  for (const onOrba of [false, true]) for (const favorites of [false, true]) out.push(G.matchLine({ n: 13, of: 51, onOrba, favorites }));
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
  const devs = [READY, {}, { ...READY, mode: 'observe', modeReason: REPLIES_FAILED_TEXT }, { ...READY, mode: 'observe' }];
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
  assert.ok(wrapLines(G.controlWhy(REPLIES_FAILED_TEXT), W, LINE2_PX) > 2);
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

test('Load against My sounds\' spots (SPEC 3.4, 8.4): grown by 8 px it overlaps no spot of the frame on the same window', () => {
  // The frame is #main's content box: #main at 216,64 (nav 216, header 64), padding 26 / 22.
  const mainAt = (w, h, nav = 216) => ({ x: nav, y: 64, w: w - nav, h: h - 64 - 96 });
  assert.deepEqual(G.frameBox({ x: 216, y: 64, w: 1144, h: 700 }), { x: 242, y: 86, w: 1092, h: 656 });
  assert.deepEqual(G.frameBox({ x: 0, y: 0, w: 100, h: 50 }, { l: 10, t: 5, r: 10, b: 5 }), { x: 10, y: 5, w: 80, h: 40 });
  assert.equal(G.frameBox(null), null);
  const f1360 = G.frameBox(mainAt(1360, 860)), f1088 = G.frameBox(mainAt(1088, 688));
  const L = M.frameLayout(f1360.w, f1360.h, 1360);
  assert.deepEqual(G.spotRect('main', f1360, 1360), { x: f1360.x + L.spots.main.x, y: f1360.y + L.spots.main.y, w: L.spots.main.w, h: L.spots.main.h });
  // Load where the grid puts it (measured by the grid hook): clear at both target sizes.
  assert.deepEqual(G.loadVsSpots({ x: 1119, y: 207, w: 200, h: 64 }, f1360, 1360), []);
  assert.deepEqual(G.loadVsSpots({ x: 847, y: 207, w: 200, h: 64 }, f1088, 1088), []);
  // Load as it was before (the detail panel's button at the panel's foot): over Main.
  assert.ok(G.loadVsSpots({ x: 997, y: 600, w: 321, h: 84 }, f1360, 1360).includes('main'));
  // 8 px of margin: a gap of 7 under a bar spot is too near, 8 is clear (the bar ends at the frame's y + 64).
  const where = G.spotRect('where', f1360, 1360), y0 = where.y + where.h;
  assert.deepEqual(G.loadVsSpots({ x: where.x, y: y0 + 7, w: 100, h: 20 }, f1360, 1360), ['where']);
  assert.deepEqual(G.loadVsSpots({ x: where.x, y: y0 + 8, w: 100, h: 20 }, f1360, 1360), []);
  assert.deepEqual(G.loadVsSpots({ x: where.x, y: y0 + 7, w: 100, h: 20 }, f1360, 1360, 6), [], 'the margin is a parameter');
  // No Load at all (hidden by display, or not there) and no frame are failures of their own.
  assert.deepEqual(G.loadVsSpots(null, f1360, 1360), ['no Load']);
  assert.deepEqual(G.loadVsSpots({ x: 0, y: 0, w: 0, h: 64 }, f1360, 1360), ['no Load']);
  assert.deepEqual(G.loadVsSpots({ x: 0, y: 0, w: 10, h: 64 }, null, 1360), ['no frame']);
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
  ...(o.head === null ? [] : [`[renderer] [grid-hook] head fit: ${o.head ?? 'none'} | header 353,86,606,35 | whole: "60 sounds, 41 on your Orba."`]),
  `[renderer] [grid-hook] viewport ${o.vp ?? '1088x690'}`,
].join('\r\n');
const dirOf = logs => new Map(logs.map((t, i) => { const g = parseGridLog(t); return [`${g.shot}@${g.viewport}`, { ...g, file: `f${i}.txt` }]; }));

test('tools/check-grid.mjs: rectangles by shot and size; a change fails unless listed as moved; a new rectangle is added; the audits from the grid fixes on', () => {
  const g = parseGridLog(LOG());
  assert.equal(g.shot, 'bass');
  assert.equal(g.viewport, '1088x690');
  assert.deepEqual(g.rects, { head: '1,2,3,4', load: '847,207,200,64', mysounds: '1306,324,264,96' });
  assert.deepEqual(g.audits, { loadVsSpots: 'none', greyed: 'none', cut: 'none', pager: 'h=64, lines=1,1', fit: 'none', head: 'none' });
  assert.deepEqual(auditProblems(g), []);
  // P3 fixes 2 (L3): the header's match count must be read in full (head fit), from these fixes on.
  assert.deepEqual(auditProblems(parseGridLog(LOG({ head: '"1188 of 1188 sounds match." 610>606' }))), ['head fit: "1188 of 1188 sounds match." 610>606']);
  assert.deepEqual(auditProblems(parseGridLog(LOG({ head: null }))), ['head fit: missing'], 'a log from before the P3 fixes 2 has no head fit line');
  // P3 fix W: line 2 may take two lines (the row stays 64 px); line 1 one; every text must fit its cell (pageinfo fit).
  assert.deepEqual(auditProblems(parseGridLog(LOG({ pager: 'h=64, lines=1,2' }))), []);
  for (const bad of ['h=64, lines=1,3', 'h=64, lines=2,1', 'h=64, lines=1,0', 'h=63, lines=1,1', 'h=-, lines=-,-']) {
    assert.deepEqual(auditProblems(parseGridLog(LOG({ pager: bad }))), [`pager: ${bad}`], bad);
  }
  assert.deepEqual(auditProblems(parseGridLog(LOG({ fit: 'line 2 "x" (3 lines)' }))), ['pageinfo fit: line 2 "x" (3 lines)']);
  assert.deepEqual(auditProblems(parseGridLog(LOG({ fit: null }))), ['pageinfo fit: missing'], 'a log from before the P3 fixes has no fit line');
  assert.deepEqual(auditProblems(parseGridLog(LOG({ fit: null, head: null }))), ['pageinfo fit: missing', 'head fit: missing']);
  assert.deepEqual(auditProblems(parseGridLog(LOG({ lvs: 'ans1, main', greyed: 'Load', pager: 'h=96, lines=2,1' }))),
    ['load-vs-spots: ans1, main', 'greyed: Load', 'pager: h=96, lines=2,1']);
  assert.deepEqual(auditProblems({ audits: {} }), ['load-vs-spots: missing', 'greyed: missing', 'cut: missing', 'pager: missing', 'pageinfo fit: missing', 'head fit: missing']);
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
  actions.define({ id: 'x.why', label: 'X', enabled: s => s.device.mode === 'control', whyNot: s => (s.device.mode === 'control' ? null : 'Sounds can be loaded when Orba Control is enabled.'), run: () => { ran++; } });
  actions.define({ id: 'x.plain', label: 'Plain', enabled: () => false, run: () => { ran++; } });
  actions.define({ id: 'x.throws', label: 'Throws', enabled: () => false, whyNot: () => { throw new Error('no'); }, run: () => { ran++; } });
  assert.equal(await actions.run('x.why'), false);
  assert.deepEqual(said.at(-1), ['Sounds can be loaded when Orba Control is enabled.', 'warn']);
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
    assert.equal(why(id), 'Sounds can be loaded when Orba Control is enabled. Simulated: read-only.', id);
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
  assert.match(lib.lastResult().text, /^Asked the Orba to load Orba 2 Bass into Bass; it now reports “Something else”\. If your Orba goes silent, press U to undo, or turn the Orba off and on\.$/);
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

test('feedback 2026-12-08: before a listing the count is a stock Orba\'s; a sound only on the Orba is named so; a load the Orba does not confirm says so', async () => {
  // The header: "on your Orba" only once a listing read this Orba's sounds.
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, checked: false }), '72 sounds, 51 on a stock Orba.');
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, checked: true }), '72 sounds, 51 on your Orba.');
  assert.equal(G.metaLine({ part: 'bass', source: 'orba' }), 'Bass · only on your Orba');
  assert.equal(G.metaLine({ part: 'bass', source: 'user' }), 'Bass · your library');
  assert.match(G.LIST_TO_CHECK, /^To see what is on it, press List what is on my Orba…$/);
  // loadWords: the name read back decides.
  const { loadWords, SILENT_HELP } = await import('../src/renderer/engines/library.js');
  const e = { name: 'Orba 2 Bass', stem: 'Orba2Bass', _keys: ['orba2bass'], source: 'stock' };
  assert.deepEqual(loadWords(e, 'bass', 'Other', 'Orba 2 Bass'), { ok: true, text: 'Loaded Orba 2 Bass into Bass.' });
  assert.deepEqual(loadWords(e, 'bass', '', ''), { ok: true, text: 'Loaded Orba 2 Bass into Bass.' }, 'an Orba that names no sound at all: as before');
  assert.deepEqual(loadWords(e, 'bass', 'Other', 'Other'), { ok: false, text: `Orba 2 Bass did not load: Bass still reports “Other”. ${G.LIST_TO_CHECK} ${SILENT_HELP}` });
  assert.deepEqual(loadWords(e, 'bass', 'Other', ''), { ok: false, text: `Orba 2 Bass may not have loaded: your Orba now reports no Bass sound. ${G.LIST_TO_CHECK} ${SILENT_HELP}` });
  assert.deepEqual(loadWords(e, 'bass', 'Other', 'Third'), { ok: false, text: `Asked the Orba to load Orba 2 Bass into Bass; it now reports “Third”. ${SILENT_HELP}` });
  // Every failed load says the way back (feedback 2026-12-19: a load the Orba did not take left it silent).
  assert.equal(SILENT_HELP, 'If your Orba goes silent, press U to undo, or turn the Orba off and on.');
  for (const [b4, got] of [['Other', 'Other'], ['Other', ''], ['Other', 'Third']]) assert.ok(loadWords(e, 'bass', b4, got).text.endsWith(SILENT_HELP), `${b4} -> ${got}`);
  assert.ok(!loadWords(e, 'bass', 'Other', 'Orba 2 Bass').text.includes(SILENT_HELP), 'not on a load that worked');
  assert.equal(loadWords(e, 'bass', 'Other', 'Other', { web: true }).text, `Orba 2 Bass did not load: Bass still reports “Other”. The desktop app can list what is on your Orba. ${SILENT_HELP}`);
  const own = { name: 'MyWob', stem: 'MyWob', _keys: ['mywob'], source: 'orba' };
  assert.equal(loadWords(own, 'bass', 'Other', 'My Wobble Bass').ok, true, 'a sound only on the Orba may be named otherwise in its file');
  assert.equal(loadWords(own, 'bass', 'Other', 'Other').ok, false);
  assert.deepEqual(loadWords(own, 'bass', 'Other', 'Other'), { ok: false, text: `Bass still reports “Other”. If that is not MyWob, it did not load. ${G.LIST_TO_CHECK} ${SILENT_HELP}` },
    'a sound only on the Orba may be the one playing already: the words say both');
  // again: this app loaded the same file into this part last, so an unchanged name is that sound still.
  assert.equal(loadWords(e, 'bass', 'Other', 'Other', { again: true }).ok, true);
  assert.equal(loadWords(own, 'bass', 'My Wob', 'My Wob', { again: true }).ok, true);
  assert.equal(loadWords(e, 'bass', 'Other', '', { again: true }).ok, false, 'a blank name is never a load');
  assert.equal(G.lastLine({ level: 'warn', name: 'MyWob', part: 'bass', text: loadWords(own, 'bass', 'Other', 'Other').text }), 'MyWob may not have loaded.');
  // The page info's short words for them, at most two lines.
  assert.equal(G.lastLine({ level: 'warn', name: 'Orba 2 Bass', part: 'bass', text: loadWords(e, 'bass', 'Other', 'Other').text }), 'Orba 2 Bass did not load.');
  assert.equal(G.lastLine({ level: 'warn', name: 'Orba 2 Bass', part: 'bass', text: loadWords(e, 'bass', 'Other', '').text }), 'Orba 2 Bass may not have loaded.');
  const texts = G.pageTexts({ names: ['Orba 2 Bass'] }).line2;
  assert.ok(texts.includes('Orba 2 Bass did not load.') && texts.includes('Orba 2 Bass may not have loaded.'), 'the fit checks measure them');
  // The library: the listed sounds the PC does not have show as "only on your Orba" and load; the stock sounds the
  // listing did not find are not offered (app.js leaves them out of allowedFiles).
  const library = (await import('../src/renderer/engines/library.js')).default;
  const { STOCK_BASS_FILE } = await import('../src/renderer/engines/addsound.js');
  const OWN = `MyWob_${'d'.repeat(32)}.artipreset`;
  let st = { device: { status: 'ready', mode: 'control', state: { bassName: 'Old' } }, settings: {}, library: { presets: [], songs: [], loaded: true } };
  let answer = 'My Wobble Bass';
  const said = [];
  const ctx = {
    device: { state: {}, held: null, on: () => () => {}, selectPreset: async () => answer }, store: { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} },
    actions: { define: () => {} }, ui: { status: (t, l) => said.push([t, l]), pushEscape: () => () => {} },
    settings: { get: () => ({}), save() {} }, engines: {}, stockFiles: new Set([STOCK_BASS_FILE]), allowedFiles: new Set([OWN]),
    orbaListed: new Map([[OWN, 'bass']]),
  };
  const lib = await library.install(ctx);
  const mine = lib.get(OWN);
  assert.equal(mine.name, 'MyWob');
  assert.equal(mine.source, 'orba');
  assert.equal(mine.onOrba, true);
  assert.equal(mine.canLoad, true);
  assert.equal(G.metaLine(mine), 'Bass · only on your Orba');
  assert.equal(lib.get(STOCK_BASS_FILE).onOrba, false, 'a stock sound the listing did not find');
  assert.deepEqual(lib.list({ part: 'bass', onlyOnOrba: true }).map(x => x.fileName), [OWN]);
  await lib.load('bass', OWN);
  assert.deepEqual(said.at(-1), ['Loaded MyWob into Bass.', 'info']);
  st = { ...st, device: { ...st.device, state: { bassName: 'My Wobble Bass' } } };
  assert.equal(lib.get(OWN).loaded, true, 'the name the Orba reported is kept, so its Loaded badge shows');
  // The Orba keeps its old name: the load did not happen, and the status says how to check.
  st = { ...st, device: { ...st.device, state: { bassName: 'Other' } } };
  answer = 'Other';
  await lib.load('bass', OWN);
  assert.equal(said.at(-1)[1], 'warn');
  assert.match(said.at(-1)[0], /^Bass still reports “Other”\. If that is not MyWob, it did not load\. To see what is on it, press List what is on my Orba… If your Orba goes silent, press U to undo, or turn the Orba off and on\.$/);
});

test('feedback 2026-12-08, round 2: before a listing, library sounds off the stock list are "not checked yet", never "not on your Orba"; the header counts them', async () => {
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, checked: false, hidden: 11 }), '72 sounds, 51 on a stock Orba, 11 not checked.');
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, checked: false, hidden: 0 }), '72 sounds, 51 on a stock Orba.');
  assert.equal(G.bassNowLine(G.COUNTS_LONGEST), '1188 sounds, 1188 on a stock Orba, 1188 not checked.', 'the head fit measures the longest');
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, checked: true, hidden: 11 }), '72 sounds, 51 on your Orba.', 'after a listing nothing is waiting');
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, checked: false, hidden: 11, match: { n: 2, of: 51, onOrba: true } }), '2 of 51 sounds on your Orba match.');
  assert.equal(G.loadReason({ entry: { canLoad: false, whyNot: G.NOT_LISTED }, dev: { status: 'ready', mode: 'control' } }), G.NOT_LISTED);
  assert.equal(G.loadReason({ entry: { canLoad: false, whyNot: G.NOT_ON_ORBA }, dev: { status: 'ready', mode: 'control' } }), G.NOT_ON_ORBA);
  assert.equal(G.loadReason({ entry: { canLoad: false }, dev: { status: 'ready', mode: 'control' } }), G.NOT_ON_ORBA);
  assert.equal(G.pageReason(G.NOT_LISTED), G.NOT_LISTED_SHORT);
  assert.ok(G.pageTexts().line2.includes(G.NOT_LISTED_SHORT), 'the fit checks measure it');
  assert.match(G.NOT_LISTED, /^This sound may be on your Orba, but the app has not checked yet\. To see what is on it, press List what is on my Orba…$/);
  assert.deepEqual(G.badgeFor({ whyNot: G.NOT_LISTED }), ['Not checked', 'libonly']);
  assert.deepEqual(G.badgeFor({ whyNot: G.NOT_LISTED }, true), ['In My sounds', 'mine'], 'a Connect sound keeps its own badge');
  assert.deepEqual(G.badgeFor({ whyNot: G.NOT_ON_ORBA }), ['Library only', 'libonly']);
  // The library: a custom preset in Documents\Artiphon\Common\Presets before and after a listing.
  const library = (await import('../src/renderer/engines/library.js')).default;
  const { STOCK_BASS_FILE } = await import('../src/renderer/engines/addsound.js');
  const OWN = `MyLead_${'e'.repeat(32)}.artipreset`, CONNECT = `MyBass_${'f'.repeat(32)}.artipreset`, GONE = `OldLead_${'a'.repeat(32)}.artipreset`;
  const presets = [{ fileName: OWN, part: 'lead', name: 'My Lead', source: 'user' }, { fileName: GONE, part: 'lead', name: 'Old Lead', source: 'user' },
    { fileName: CONNECT, part: 'bass', name: 'My Bass', source: 'user', usesSamples: true }, { fileName: `Fac_${'b'.repeat(32)}.artipreset`, part: 'lead', name: 'Fac', source: 'factory' }];
  let st = { device: { status: 'ready', mode: 'control', state: {} }, settings: {}, library: { presets, songs: [], loaded: true } };
  const allowed = new Set([STOCK_BASS_FILE]);
  const ctx = {
    device: { state: {}, held: null, on: () => () => {}, selectPreset: async () => '' }, store: { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} },
    actions: { define: () => {} }, ui: { status: () => {}, pushEscape: () => () => {} },
    settings: { get: () => ({}), save() {} }, engines: {}, stockFiles: new Set([STOCK_BASS_FILE]), allowedFiles: allowed, orbaListed: null,
  };
  const lib = await library.install(ctx);
  assert.equal(lib.get(OWN).whyNot, G.NOT_LISTED);
  assert.equal(lib.get(`Fac_${'b'.repeat(32)}.artipreset`).whyNot, G.NOT_LISTED, 'a sound pack off the stock list is not checked either');
  assert.equal(lib.get(STOCK_BASS_FILE).whyNot, '', 'a stock sound counts as on the Orba until a listing');
  assert.equal(lib.notChecked('lead'), 3);
  const rows = [{ source: 'connect', fileName: CONNECT, id: 'c1' }];
  assert.equal(lib.notChecked('bass', rows), 0, 'a Connect sound loads from My sounds, so it is not counted');
  assert.equal(lib.notChecked('bass'), 1);
  await assert.rejects(lib.load('lead', OWN), /has not checked yet/);
  // After a listing that found one of them: it loads; the other is not on the Orba (the listing said so).
  allowed.clear(); allowed.add(OWN);
  ctx.orbaListed = new Map([[OWN, 'lead']]);
  assert.equal(lib.get(OWN).canLoad, true);
  assert.equal(lib.get(OWN).whyNot, '');
  assert.equal(lib.get(GONE).whyNot, G.NOT_ON_ORBA);
  assert.equal(lib.get(STOCK_BASS_FILE).whyNot, G.NOT_ON_ORBA, 'a stock sound the listing did not find');
  assert.equal(lib.notChecked('lead'), 0);
});

test('2026-12-20: each part\'s choice of notes is saved at once and sent only with Control on, from the key and scale the device holds then', async () => {
  const { applyPartNotes, partNotesWords, PART_NOTES_NOTE, PART_SCALE_KINDS } = await import('../src/renderer/leadwords.js');
  const { padTable, DEFAULT_PART_NOTES } = await import('../src/core/scales.js');
  const sent = [], saved = [], said = [];
  const device = { state: { key: 26, scale: 6 }, partNotes: { ...DEFAULT_PART_NOTES }, setKeyScale: async (root, scale, opts) => { sent.push([root, scale, opts]); } };
  const io = { device, save: p => saved.push(p), status: t => said.push(t) };
  assert.equal(await applyPartNotes({ part: 'lead', kind: 'diatonic', control: true, ...io }), true);
  const all7 = { lead: 'diatonic', chord: 'diatonic', bass: 'diatonic' };
  assert.deepEqual(sent.at(-1), [2, 6, { journal: false, notes: all7 }], 'D Dorian again, every part\'s choice, not journaled');
  assert.deepEqual(saved.at(-1), { partNotes: all7, leadAllNotes: true }, 'the older Lead setting agrees');
  assert.deepEqual(device.partNotes, all7);
  assert.equal(said.at(-1), 'Lead plays every note of Dorian now.');
  assert.equal(await applyPartNotes({ part: 'chord', kind: 'chromatic', control: true, ...io }), true);
  assert.deepEqual(sent.at(-1)[2].notes, { lead: 'diatonic', chord: 'chromatic', bass: 'diatonic' }, 'the Lead choice stays');
  assert.equal(said.at(-1), 'Chord plays every note from the key note up now.');
  device.state = { key: 24, scale: 4 };
  assert.equal(await applyPartNotes({ part: 'bass', kind: 'pentatonic', control: true, ...io }), true);
  assert.equal(said.at(-1), 'Bass plays 5 notes of Major Pentatonic now. Major Pentatonic has 5 notes, so Pentatonic and Diatonic sound the same.');
  device.state = { key: 24, scale: 0 };
  assert.equal(await applyPartNotes({ part: 'lead', kind: 'pentatonic', control: false, ...io }), false, 'Control off: saved only');
  assert.equal(said.at(-1), 'Saved. Lead plays 5 notes of Major from the next key or scale change.');
  assert.deepEqual(saved.at(-1), { partNotes: { lead: 'pentatonic', chord: 'chromatic', bass: 'pentatonic' }, leadAllNotes: false });
  device.state = {};
  assert.equal(await applyPartNotes({ part: 'lead', kind: 'chromatic', control: true, ...io }), false, 'no key known yet: saved only');
  assert.equal(said.at(-1), 'Saved. Lead plays every note from the key note up from the next key or scale change.');
  assert.equal(sent.length, 3);
  const before = saved.length;
  await assert.rejects(applyPartNotes({ part: 'drum', kind: 'diatonic', control: true, ...io }), /Pick Lead, Chord or Bass/);
  await assert.rejects(applyPartNotes({ part: 'lead', kind: 'blues', control: true, ...io }), /Pick Pentatonic, Diatonic or Chromatic/);
  assert.equal(saved.length, before, 'a bad choice saves nothing');
  device.state = { key: 24, scale: 0 };
  device.setKeyScale = async () => { throw new Error('The Orba did not answer.'); };
  await assert.rejects(applyPartNotes({ part: 'lead', kind: 'pentatonic', control: true, ...io }), /did not answer/, 'a failed send reaches the action, which says it');
  assert.equal(partNotesWords({ part: 'lead', kind: 'pentatonic', scale: 6, sent: true }), 'Lead plays 5 notes of Dorian now.');
  assert.match(PART_NOTES_NOTE, /have not been checked by ear yet/);
  assert.match(PART_NOTES_NOTE, /chord shape/, 'says what Chord does with these');
  assert.doesNotMatch(PART_NOTES_NOTE, /tried on firmware/, 'no hint that older firmware was checked');
  assert.deepEqual(PART_SCALE_KINDS.map(c => c.value), ['pentatonic', 'diatonic', 'chromatic']);
  assert.notEqual(padTable('lead', 2, 6, { kind: 'diatonic' }).join(), padTable('lead', 2, 6).join());
  // The wiring: Play runs the action; app.js keeps key changes and the choices in one order and hands the device the setting.
  const now = readFileSync(new URL('../src/renderer/views/now.js', import.meta.url), 'utf8');
  assert.match(now, /actions\.run\('key\.partNotes', \{ part: p\.key, kind \}, \{ source: 'click' \}\)/);
  assert.doesNotMatch(now, /device\.setKeyScale/, 'Play never writes the key itself');
  assert.doesNotMatch(now, /notesBox\.hidden|noteGrid\.hidden/, 'the choices are shown on every firmware');
  const app = readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  assert.match(app, /const keyScale = \(root, scale\) => inKeyOrder\(/);
  assert.match(app, /const partNotes = \(part, kind\) => inKeyOrder\(\(\) => applyPartNotes\(/);
  assert.match(app, /id: 'key\.partNotes'[^\n]*burstMs: 0,/, 'a press on another row right after the last is not dropped');
  assert.match(app, /id: 'key\.leadAll'[^\n]*partNotes\('lead', all === true \? 'diatonic' : 'pentatonic'\)/, 'the older Lead action still works');
  assert.match(app, /store\.subscribe\(s => \{ device\.partNotes = partNotesOf\(s\.settings\); \}, \['settings'\]\)/);
  const set = readFileSync(new URL('../src/renderer/views/settings.js', import.meta.url), 'utf8');
  assert.match(set, /await device\.setKeyScale\(rootOf\(b\.key\), b\.scale, \{ notes: DEFAULT_PART_NOTES \}\)/, 'a restore puts back the Orba\'s own notes on every part');
  // The chips and the pad table follow the choice: the chips read the same setting as the device (older Lead choice
  // included), the table's notes get each part's choice, and the table repaints when new tables are written.
  assert.match(now, /const notesNow = \(\) => \{ const s = ctx\.settings\.get\(\); return resolvePartNotes\(s\.partNotes, typeof s\.leadAllNotes === 'boolean' \? s\.leadAllNotes : undefined\); \};/);
  assert.match(app, /const partNotesOf = s => resolvePartNotes\(s\.partNotes, typeof s\.leadAllNotes === 'boolean' \? s\.leadAllNotes : undefined\);/);
  const prac = readFileSync(new URL('../src/renderer/engines/practice.js', import.meta.url), 'utf8');
  assert.match(prac, /const music = \(\) => \(\{[^\n]*notes: device\.partNotes \|\| null,[^\n]*tables: device\.padTables \|\| null/);
});

test('review 2026-12-20: the pad table repaints when new pad tables are written, though no device value changed', async () => {
  const { padNamesBlock } = await import('../src/renderer/padnames.js');
  const listeners = {}, subs = [];
  let calls = 0;
  const device = { on: (ev, fn) => { (listeners[ev] ||= []).push(fn); return () => { listeners[ev] = listeners[ev].filter(f => f !== fn); }; } };
  const names = { lead: Array(8).fill('C'), chord: Array(8).fill('C'), bass: Array(8).fill('C'), root: 0, scale: 0, chordKnown: true, shapesFrom: 'standard' };
  const el = () => ({ textContent: '', hidden: false, append() {} });
  const ui = { h: () => el() };
  const store = { subscribe: (fn) => { subs.push(fn); return () => subs.splice(subs.indexOf(fn), 1); } };
  const ctx = { ui, store, device, engines: { practice: { padNames: () => { calls++; return names; } } } };
  const b = padNamesBlock(ctx);
  const first = calls;
  for (const fn of listeners.padTables || []) fn({});
  assert.equal(calls, first + 1, 'a padTables event repaints');
  b.off();
  assert.equal((listeners.padTables || []).length, 0, 'off() stops listening');
  assert.equal(subs.length, 0);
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
  // P3 fixes 2, round 2 (N4): the pager's My sounds button too.
  const mysounds = el('mysounds', root);
  // Each card as the last paint showed it (N2): its sound, what Enter on it does ('load', or 'open' for a Connect
  // sound My sounds lists) and whether it is the chosen sound (the first one here).
  const slots = Array.from({ length: 12 }, (_, i) => { const card = el('', root, ['snd-card']); return { i, card, main: el(i ? '' : 'cover0', card, ['snd-main']), star: el('', card, ['snd-star']), file: `S${i}.artipreset`, kind: 'load', chosen: i === 0 }; });
  // Outside the grid (N1): a confirm (ui.js's .modal-back) with its two buttons, and the nav.
  const modal = el('', null, ['modal-back']);
  const yes = el('', modal), no = el('', modal);
  const nav = el('', null, ['nav']);
  const hide = n => n.classes.add('snd-gone');
  const covers = () => slots.flatMap(s => [s.main, s.star]);
  doc.activeElement = doc.body;
  return { doc, root, search, clear, load, prev, next, preview, mysounds, slots, modal, yes, no, nav, hide, covers };
}
/**
 * One paint as views/sounds.js does it: note the focus, its card's sound and (N2) the focused cover's { file, kind,
 * chosen }, change the page, then the focus step (with both arrows, and what Load and Preview act on before and after
 * the paint: loadBefore, loadNow).
 */
function paintOnce(f, gridRefocus, change, { loadBefore = null, loadNow = null } = {}) {
  const ae = f.doc.activeElement;
  const before = ae && ae !== f.root && f.root.contains(ae) ? ae : null;
  const fileBefore = before ? f.slots.find(s => s.main === before || s.star === before)?.file ?? null : null;
  const s0 = f.slots.find(s => s.main === before);
  const coverBefore = s0 ? { file: s0.file, kind: s0.kind, chosen: s0.chosen } : null;
  change();
  return gridRefocus({ root: f.root, search: f.search, prev: f.prev, next: f.next, slots: f.slots, before, fileBefore, loadBefore, loadNow, coverBefore, doc: f.doc });
}

test('P3 check A: a press that hides under the focus hands it to the grid itself (Clear: the search box; an arrow: the other arrow when shown), never to a cover; a cover whose sound changed under the focus gives it up too', async () => {
  const { gridRefocus } = await import('../src/renderer/views/sounds.js');
  assert.equal(G.focusAfterHide('clear'), 'search');
  for (const n of ['next', 'prev', 'load', 'preview', 'mysounds', undefined]) assert.equal(G.focusAfterHide(n), 'grid', String(n));
  // The check's case: Enter on Next until the last page. The page turn chose that page's first sound (its cover has
  // tabindex 0, as setRoving gives it), Next hides: the focus goes to Previous (P3 fixes 2 A3: in sight, it only
  // turns the page), never to the cover; with Previous hidden too (one page), to the grid, where Enter does nothing.
  let f = fakeGrid();
  f.next.focus();
  let to = paintOnce(f, gridRefocus, () => {
    f.slots.forEach((s, i) => { s.file = `P4_${i}.artipreset`; s.main.tabIndex = i === 0 ? 0 : -1; });
    f.hide(f.next);
  });
  assert.equal(to, f.prev);
  assert.equal(f.doc.activeElement, f.prev, 'the other arrow, shown');
  assert.ok(!f.covers().includes(f.doc.activeElement), 'never a cover');
  assert.equal(f.slots[0].main.focused, 0, 'the chosen cover is never focused');
  f = fakeGrid();
  f.next.focus();
  to = paintOnce(f, gridRefocus, () => { f.slots[0].main.tabIndex = 0; f.hide(f.prev); f.hide(f.next); });
  assert.equal(to, f.root);
  assert.equal(f.doc.activeElement, f.root, 'the grid itself (.snd, tabindex -1)');
  // The same with Load (the sound loaded: "plays now") and with Preview: the grid itself.
  for (const name of ['load', 'preview']) {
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
  // paint(): the focus, its card and what Load and Preview act on noted before, the one focus step after (with both
  // arrows, P3 fixes 2 A3, and what Load and Preview act on now, A2); the old step (the chosen cover) is gone.
  // P3 fixes 2, round 2 (N2): and the focused cover's { file, kind, chosen } as the last paint showed it (coverBefore).
  // Round 3 (N-c): and whether the repaint is the grid's own arrow key (ownMove).
  assert.match(s, /const paint = \(\) => \{\s*const ae = document\.activeElement;\s*const before = ae && ae !== root && root\.contains\(ae\) \? ae : null;\s*const fileBefore = [^\n]+\n\s*const loadBefore = shownLoad;\s*const coverBefore = coverNote\(slots\.find\(s => s\.main === before\)\);\s*paintBars\(\);\s*paintSlots\(\);\s*paintDetail\(\);\s*shownLoad = loadTarget\(\);\s*gridRefocus\(\{ root, search, prev: prevBtn, next: nextBtn, slots, before, fileBefore, loadBefore, loadNow: shownLoad, coverBefore, ownMove \}\);\s*\};/);
  assert.match(s, /const loadTarget = \(\) => \(\{ file: cur\?\.fileName \?\? null, part: cur\?\.part \|\| lib\.browse\(\)\.part, kind: lastWhy\.spot\?\.kind \?\? null \}\);/);
  assert.doesNotMatch(s, /x\.main\.tabIndex === 0/, 'P3\'s focus step (to the cover with tabindex 0) is gone');
  assert.doesNotMatch(s, /\(s \? s\.main : root\)\.focus/);
  // Every .focus( in the view: the two steps' own target (gridRefocus after a paint, focusBack after a confirm; N1),
  // the search box's Esc (none), the arrow keys' cover (the user moved there with an arrow key), and the grid itself
  // at mount. No other place moves the focus to a cover.
  const calls = [...s.matchAll(/([\w.\]\[]+)\.focus\(/g)].map(m => m[1]);
  assert.deepEqual(calls.sort(), ['root', 'slots[idx].main', 'to', 'to'].sort(), calls.join(', '));
  assert.match(s, /if \(idx >= 0\) \{ setRoving\(idx\); slots\[idx\]\.main\.focus\(\); \}/, 'only after an arrow key the user pressed');
  // At mount (a switch from My sounds takes the frame and the focus with it): the grid itself, only from <body>.
  assert.match(s, /paint\(\);\s*if \(!document\.activeElement \|\| document\.activeElement === document\.body\) root\.focus\(\{ preventScroll: true \}\);\s*\}/);
  // Enter does nothing on the grid itself: its one key handler is on the list of covers and acts on a cover only.
  assert.doesNotMatch(s, /root\.addEventListener\('key/);
  assert.match(s, /grid\.addEventListener\('keydown', e => \{\s*if \(e\.defaultPrevented[^\n]+\n\s*const slot = slots\.find\(s => s\.main === e\.target\);\s*if \(!slot \|\| !slot\.file\) return;/);
  assert.match(s, /const root = h\('div', \{ class: 'snd', tabindex: '-1'/);
  // The grid opens no confirm. Round 3 (N-a): its one confirm fallback (for an opener a hide took while the confirm was
  // open) is gridFallback, the rule of a hide under the focus, never a cover (test "P3 fixes 2, round 3, N-a").
  assert.doesNotMatch(s, /ui\.confirm\(/);
  assert.equal([...s.matchAll(/setFocusFallback/g)].length, 1);
  assert.match(s, /offs\.push\(ui\.setFocusFallback\?\.\(opener => gridFallback\(opener, \{ root, search, prev: prevBtn, next: nextBtn \}\)\) \|\| \(\(\) => \{\}\)\);/);
  // ui.js: a confirm gives the focus back only to the element that had it (still shown), the one shown button of the
  // same action, or the screen's own fallback; never a guess among the covers (they have no data-action).
  const u = stripComments(src('renderer/ui.js'));
  assert.match(u, /const twins = focusablesIn\(document\.body\)\.filter\(b => b !== el && b\.dataset\?\.action === id && isShown\(b\)\);\s*if \(twins\.length === 1\) return twins\[0\];/);
  assert.doesNotMatch(s, /class: 'snd-main'[^)]*'data-action'/, 'a cover has no data-action');
  // The frame (views/mysounds.js): a hiding press hands the focus to its pair or the frame, never an answer spot.
  const m = stripComments(src('renderer/views/mysounds.js'));
  assert.match(m, /const fallbackFor = \(except = null\) => \[PAIR\.get\(except\) \|\| null\]\s*\.find\(n => n && n !== except && !isGone\(n\) && !toHide\.includes\(n\)\) \|\| frame;/);
});

// ---- P3 fixes 2 ------------------------------------------------------------------------------------------------
test('P3 fixes 2 A2: the focus on Load or Preview goes to the grid itself when the chosen sound, its part or what Load\'s spot does changed without a press on them; it stays otherwise', async () => {
  const { gridRefocus } = await import('../src/renderer/views/sounds.js');
  const T = (file, part = 'bass', kind = 'load') => ({ file, part, kind });
  assert.equal(G.loadTargetKey(T('A.artipreset')), 'A.artipreset|bass|load');
  assert.equal(G.loadTargetKey(T(null, 'lead', 'load')), '-|lead|load');
  assert.equal(G.loadTargetKey(), '-|-|-');
  // Each change the check named: Load keeps its spot (and its label, or a new one), so the next Enter would load a
  // sound the user did not pick, with no confirm.
  const CHANGES = {
    'a key the user set to "Sounds: next page" (the new page\'s first sound is chosen)': [T('A.artipreset'), T('M.artipreset')],
    'the Looper Remote or the pipe chose another sound': [T('A.artipreset'), T('B.artipreset')],
    'a part change from the dock, keys 1-4 or the Orba': [T('A.artipreset'), T('L.artipreset', 'lead')],
    'a filter took the chosen sound away': [T('A.artipreset'), T('C.artipreset')],
    'the tab\'s part changed with nothing chosen': [T(null, 'bass'), T(null, 'chord')],
    'a My sounds rescan dropped the Connect row (Open in My sounds becomes Load into Bass)': [T('K.artipreset', 'bass', 'open'), T('K.artipreset', 'bass', 'load')],
    'My sounds now lists it as a Connect sound (Load into Bass becomes Open in My sounds)': [T('K.artipreset', 'bass', 'load'), T('K.artipreset', 'bass', 'open')],
    'nothing is chosen any more': [T('A.artipreset'), T(null)],
  };
  for (const name of ['load', 'preview']) {
    for (const [why, [loadBefore, loadNow]] of Object.entries(CHANGES)) {
      const f = fakeGrid();
      f[name].focus();
      const to = paintOnce(f, gridRefocus, () => { f.slots[0].main.tabIndex = 0; }, { loadBefore, loadNow });
      assert.equal(to, f.root, `${name}: ${why}`);
      assert.equal(f.doc.activeElement, f.root, `${name}: ${why}: the grid itself, where Enter does nothing`);
      assert.ok(!f.covers().includes(f.doc.activeElement), 'never a cover');
    }
    // The same sound, part and spot (a device poll, a badge, the header, the last load's line): the focus stays.
    let f = fakeGrid();
    f[name].focus();
    assert.equal(paintOnce(f, gridRefocus, () => {}, { loadBefore: T('A.artipreset'), loadNow: T('A.artipreset') }), null, `${name}: nothing changed`);
    assert.equal(f.doc.activeElement, f[name]);
    // The first paint (nothing noted yet) never moves it.
    f = fakeGrid();
    f[name].focus();
    assert.equal(paintOnce(f, gridRefocus, () => {}, { loadBefore: null, loadNow: T('A.artipreset') }), null, `${name}: the first paint`);
  }
  // Presses that do not act on the chosen sound keep the focus when it changes (Next, Previous, the search box, Clear,
  // My sounds; round 2, N4: My sounds is in the fake grid and in the loop now).
  for (const name of ['next', 'prev', 'search', 'clear', 'mysounds']) {
    const f = fakeGrid();
    f[name].focus();
    assert.equal(paintOnce(f, gridRefocus, () => {}, { loadBefore: T('A.artipreset'), loadNow: T('B.artipreset') }), null, name);
    assert.equal(f.doc.activeElement, f[name], name);
  }
  // A hidden Load still goes to the grid (C1), whatever changed.
  const f = fakeGrid();
  f.load.focus();
  paintOnce(f, gridRefocus, () => f.hide(f.load), { loadBefore: T('A.artipreset'), loadNow: T('A.artipreset') });
  assert.equal(f.doc.activeElement, f.root);
});

test('P3 fixes 2 A3: when Next or Previous hides under the focus, the focus goes to the other arrow while it is shown, else to the grid itself; Load and Preview to the grid, Clear to the search box', async () => {
  const { gridRefocus } = await import('../src/renderer/views/sounds.js');
  assert.equal(G.focusAfterHide('next', { prev: true, next: false }), 'prev');
  assert.equal(G.focusAfterHide('prev', { prev: false, next: true }), 'next');
  assert.equal(G.focusAfterHide('next', { prev: false }), 'grid');
  assert.equal(G.focusAfterHide('prev', { next: false }), 'grid');
  for (const n of ['load', 'preview']) assert.equal(G.focusAfterHide(n, { prev: true, next: true }), 'grid', n);
  assert.equal(G.focusAfterHide('clear', { prev: true, next: true }), 'search');
  // The last page: Next hides, Previous is shown.
  let f = fakeGrid();
  f.next.focus();
  assert.equal(paintOnce(f, gridRefocus, () => f.hide(f.next)), f.prev);
  assert.equal(f.doc.activeElement, f.prev);
  // The first page (a wrap, a filter, Previous pressed down to page 1): Previous hides, Next is shown.
  f = fakeGrid();
  f.prev.focus();
  assert.equal(paintOnce(f, gridRefocus, () => f.hide(f.prev)), f.next);
  assert.equal(f.doc.activeElement, f.next);
  // One page only (a search): both hidden, the grid itself.
  for (const name of ['next', 'prev']) {
    f = fakeGrid();
    f[name].focus();
    assert.equal(paintOnce(f, gridRefocus, () => { f.hide(f.prev); f.hide(f.next); }), f.root, name);
  }
  // Load and Preview hiding with both arrows shown: still the grid itself; Clear: the search box.
  for (const name of ['load', 'preview']) {
    f = fakeGrid();
    f[name].focus();
    assert.equal(paintOnce(f, gridRefocus, () => f.hide(f[name])), f.root, name);
  }
  f = fakeGrid();
  f.clear.focus();
  assert.equal(paintOnce(f, gridRefocus, () => f.hide(f.clear)), f.search);
  // views/sounds.js hands both arrows to the step.
  assert.match(stripComments(src('renderer/views/sounds.js')), /gridRefocus\(\{ root, search, prev: prevBtn, next: nextBtn, /);
});

// ---- P3 fixes 2, round 2 (the verifiers' nits N1, N2) -----------------------------------------------------------
test('P3 fixes 2 N2: a cover keeps the focus only while Enter on it does what the last paint showed: its sound, Load or Open in My sounds, and (when it was the chosen sound) still the chosen one', async () => {
  const { gridRefocus } = await import('../src/renderer/views/sounds.js');
  const C = (file, kind = 'load', chosen = false) => ({ file, kind, chosen });
  assert.equal(G.coverChanged(null, C('A')), false, 'no note yet (the first paint)');
  assert.equal(G.coverChanged(C('A'), C('A')), false);
  assert.equal(G.coverChanged(C('A', 'load', true), C('A', 'load', true)), false);
  assert.equal(G.coverChanged(C('A', 'load', false), C('A', 'load', true)), false, 'it became the chosen one (a click, Space or an arrow key on it)');
  assert.equal(G.coverChanged(C('A', 'open'), C('A', 'load')), true, 'a rescan dropped the Connect row: Enter now loads');
  assert.equal(G.coverChanged(C('A', 'load'), C('A', 'open')), true, 'Enter now opens My sounds');
  assert.equal(G.coverChanged(C('A', 'load', true), C('A', 'load', false)), true, 'the choice moved to another card');
  assert.equal(G.coverChanged(C('A'), C('B')), true);
  assert.equal(G.coverChanged(C('A'), null), true);
  assert.equal(G.loadTargetChanged(null, { file: 'A' }), false, 'Load: no note yet');
  assert.equal(G.loadTargetChanged({ file: 'A' }, { file: 'B' }), true);
  // (a) The verifiers' case: the focus is on a Connect sound's cover (Enter opens My sounds); a rescan drops the
  // Connect row, so the same cover's Enter would load the sound into the Orba with no confirm: the grid itself.
  let f = fakeGrid();
  f.slots[2].kind = 'open';
  f.slots[2].main.focus();
  assert.equal(paintOnce(f, gridRefocus, () => { f.slots[2].kind = 'load'; }), f.root);
  assert.equal(f.doc.activeElement, f.root, 'the grid itself, where Enter does nothing');
  f = fakeGrid();
  f.slots[2].main.focus();
  assert.equal(paintOnce(f, gridRefocus, () => { f.slots[2].kind = 'open'; }), f.root, 'and the other way');
  // (b) The focus is on cover A, the chosen sound; , or ., the Looper Remote or the pipe choose B on the same page
  // (line 2 then says "Press Load into Bass, or Enter on its cover" about B): the grid itself, never B's cover.
  f = fakeGrid();
  f.slots[0].main.focus();
  assert.equal(paintOnce(f, gridRefocus, () => { f.slots[0].chosen = false; f.slots[5].chosen = true; }), f.root);
  assert.ok(!f.covers().includes(f.doc.activeElement), 'never a cover');
  assert.equal(f.slots[5].main.focused, 0, 'never the newly chosen cover');
  // It stays: nothing changed; a click on a cover chose it; a cover that was not the chosen one when the choice moves
  // between two others (Enter on it loads its own sound, which it shows).
  f = fakeGrid();
  f.slots[0].main.focus();
  assert.equal(paintOnce(f, gridRefocus, () => {}), null);
  f = fakeGrid();
  f.slots[4].main.focus();
  assert.equal(paintOnce(f, gridRefocus, () => { f.slots[0].chosen = false; f.slots[4].chosen = true; }), null, 'a click on it chose it');
  assert.equal(f.doc.activeElement, f.slots[4].main);
  f = fakeGrid();
  f.slots[4].main.focus();
  assert.equal(paintOnce(f, gridRefocus, () => { f.slots[0].chosen = false; f.slots[5].chosen = true; }), null);
  // The star only favorites its own card's sound: it moves only when that sound changed (P3 check A).
  f = fakeGrid();
  f.slots[0].star.focus();
  assert.equal(paintOnce(f, gridRefocus, () => { f.slots[0].chosen = false; f.slots[5].chosen = true; f.slots[0].kind = 'open'; }), null);
  // views/sounds.js: each card carries what the paint showed (Enter's kind from the same loadSpotFor as pressLoad's
  // spotFor, with the same rows and part), and paint hands the focused cover's note to the step.
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.match(s, /const rows = mineRows\(\);[\s\S]{0,400}s\.file = e \? e\.fileName : null;\s*s\.kind = e \? loadSpotFor\(e, rows, b\.part\)\.kind : null;\s*s\.chosen = !!e && e\.fileName === b\.selected;/);
  assert.match(s, /const spotFor = e => loadSpotFor\(e, mineRows\(\), lib\.browse\(\)\.part\);/);
  // Round 3 (N-c): `was` is coverBefore, with the choice moving on left out only for the grid's own arrow key.
  assert.match(s, /const was = ownMove && coverBefore \? \{ \.\.\.coverBefore, chosen: false \} : coverBefore;\s*if \(card && card\.file !== fileBefore\) to = root;\s*else if \(card && card\.main === active && coverChanged\(was, card\)\) to = root;/);
});

test('P3 fixes 2 N1: a focus a confirm gives back to Load, Preview or a cover goes to the grid itself when what it acts on changed while the confirm was open; it stays otherwise, and a move of the user\'s own is never taken', async () => {
  const { gridRefocus, focusBack, awayWatch, coverNote } = await import('../src/renderer/views/sounds.js');
  const T = (file, part = 'bass', kind = 'load') => ({ file, part, kind });
  /** The grid with its two listeners (as mountGrid wires them) and paint's last loadTarget. */
  const setup = () => {
    const f = fakeGrid();
    f.shown = T('A.artipreset');
    // open: a confirm is open (ui.confirmOpen; round 3, N-b).
    f.open = false;
    f.watch = awayWatch({ root: f.root, slots: f.slots, loadNow: () => f.shown, open: () => f.open });
    /** Move the focus to `to` with the events the browser sends: focusout on the old element, focusin on the new. */
    f.move = to => {
      const from = f.doc.activeElement;
      if (from && f.root.contains(from)) f.watch.onOut({ target: from, relatedTarget: to });
      to.focus();
      return f.watch.onBack({ target: to, relatedTarget: from });
    };
    /** A confirm opens (its Cancel takes the focus), `change` runs while it is open (a paint), then it closes and gives the focus back to `back`. */
    f.confirm = (back, change = () => {}) => {
      f.move(f.no);
      f.open = true;
      // A paint while the confirm is open: the focus is not in the grid, so gridRefocus leaves it.
      assert.equal(paintOnce(f, gridRefocus, change, { loadBefore: T('A.artipreset'), loadNow: f.shown }), null, 'a paint under the confirm moves nothing');
      assert.equal(f.doc.activeElement, f.no);
      f.doc.activeElement = f.doc.body;   // the confirm is removed
      f.open = false;
      back.focus();
      return f.watch.onBack({ target: back, relatedTarget: null });
    };
    return f;
  };
  // Load and Preview: while the confirm was open the chosen sound, its part or Load's spot changed (the Orba's own
  // part switch, the Looper Remote or the pipe choosing a sound, a My sounds rescan). ui.js gives the focus back to
  // the element that had it, still shown: without this, the next Enter loads a sound the user did not pick.
  for (const name of ['load', 'preview']) {
    for (const [why, now] of [['another sound', T('B.artipreset')], ['another part', T('L.artipreset', 'lead')], ['the spot', T('A.artipreset', 'bass', 'open')], ['nothing chosen', T(null)]]) {
      const f = setup();
      f.move(f[name]);
      assert.equal(f.confirm(f[name], () => { f.shown = now; }), f.root, `${name}: ${why}`);
      assert.equal(f.doc.activeElement, f.root, `${name}: ${why}: the grid itself, where Enter does nothing`);
    }
    const f = setup();
    f.move(f[name]);
    assert.equal(f.confirm(f[name]), null, `${name}: nothing changed: it stays`);
    assert.equal(f.doc.activeElement, f[name]);
  }
  // A cover: its sound changed, what Enter on it does changed, or it was the chosen one and the choice moved on.
  for (const [why, change] of [
    ['its sound', f => { f.slots[0].file = 'Other.artipreset'; }],
    ['Enter now opens My sounds', f => { f.slots[0].kind = 'open'; }],
    ['the choice moved to another card', f => { f.slots[0].chosen = false; f.slots[6].chosen = true; }],
  ]) {
    const f = setup();
    f.move(f.slots[0].main);
    assert.equal(f.confirm(f.slots[0].main, () => change(f)), f.root, `cover: ${why}`);
    assert.ok(!f.covers().includes(f.doc.activeElement), 'never a cover');
  }
  let f = setup();
  f.move(f.slots[0].main);
  assert.equal(f.confirm(f.slots[0].main, () => { f.slots[3].file = 'Elsewhere.artipreset'; }), null, 'cover: another card changed: it stays');
  f = setup();
  f.move(f.slots[2].star);
  assert.equal(f.confirm(f.slots[2].star, () => { f.slots[2].kind = 'open'; }), null, 'star: its sound is the same');
  f = setup();
  f.move(f.slots[2].star);
  assert.equal(f.confirm(f.slots[2].star, () => { f.slots[2].file = 'Other.artipreset'; }), f.root, 'star: its sound changed');
  // Two confirms, one on top of the other: the note waits until the focus is out of both.
  f = setup();
  f.move(f.load);
  f.move(f.no);
  assert.equal(f.move(f.yes), null, 'inside the confirm: nothing');
  f.shown = T('B.artipreset');
  f.doc.activeElement = f.doc.body;
  f.load.focus();
  assert.equal(f.watch.onBack({ target: f.load, relatedTarget: null }), f.root);
  // Round 3 (N-b): while a confirm is still open, a focus that lands outside it (ui.js pulls it back in at once) does
  // not use the note up: the focus the confirm gives back when it closes is still checked. Before, that focus used the
  // note, so the confirm closed onto a Load whose sound the Looper Remote had changed meanwhile, unchecked.
  f = setup();
  f.move(f.load);
  f.move(f.no);
  f.open = true;
  assert.equal(f.move(f.nav), null, 'a focus outside the open confirm: nothing moves');
  f.move(f.no);                    // ui.js brings it back into the dialog
  f.shown = T('B.artipreset');     // the Looper Remote chose another sound while it was open
  f.doc.activeElement = f.doc.body;
  f.open = false;
  f.load.focus();
  assert.equal(f.watch.onBack({ target: f.load, relatedTarget: null }), f.root, 'the confirm closes onto Load: the grid itself');
  assert.equal(f.doc.activeElement, f.root);
  // The same with nothing changed: Load keeps it.
  f = setup();
  f.move(f.load);
  f.move(f.no);
  f.open = true;
  f.move(f.nav);
  f.move(f.no);
  f.doc.activeElement = f.doc.body;
  f.open = false;
  f.load.focus();
  assert.equal(f.watch.onBack({ target: f.load, relatedTarget: null }), null);
  assert.equal(f.doc.activeElement, f.load);
  // A move of the user's own (the nav, the dock, a click there) drops the note: Tab back to Load, which shows its new
  // label, keeps the focus there.
  f = setup();
  f.move(f.load);
  f.move(f.nav);
  f.shown = T('B.artipreset');
  assert.equal(f.move(f.load), null, 'the user moved it: what they move to, they see');
  assert.equal(f.doc.activeElement, f.load);
  // A move inside the grid takes no note.
  f = setup();
  f.move(f.load);
  f.move(f.slots[0].main);
  f.shown = T('B.artipreset');
  assert.equal(f.move(f.load), null);
  // The window lost the focus and got it back with nothing changed: it stays; with a change: the grid itself.
  f = setup();
  f.move(f.load);
  f.watch.onOut({ target: f.load, relatedTarget: null });
  assert.equal(f.watch.onBack({ target: f.load, relatedTarget: null }), null);
  f.watch.onOut({ target: f.load, relatedTarget: null });
  f.shown = T('B.artipreset');
  assert.equal(f.watch.onBack({ target: f.load, relatedTarget: null }), f.root);
  // The confirm gave the focus outside the grid: nothing moves, and the note is used up.
  f = setup();
  f.move(f.load);
  f.move(f.no);
  f.shown = T('B.artipreset');
  assert.equal(f.move(f.nav), null);
  assert.equal(f.doc.activeElement, f.nav);
  assert.equal(f.move(f.load), null, 'the note is gone: a later Tab into Load is the user\'s own');
  // focusBack by itself: no note, the grid itself, or outside the grid: nothing.
  f = fakeGrid();
  f.load.focus();
  assert.equal(focusBack({ root: f.root, active: f.load, slots: f.slots, away: null, loadNow: T('B') }), null);
  assert.equal(focusBack({ root: f.root, active: f.root, slots: f.slots, away: { load: T('A'), covers: [] }, loadNow: T('B') }), null);
  assert.equal(focusBack({ root: f.root, active: f.nav, slots: f.slots, away: { load: T('A'), covers: [] }, loadNow: T('B') }), null);
  assert.equal(focusBack({ root: f.root, active: f.mysounds, slots: f.slots, away: { load: T('A'), covers: [] }, loadNow: T('B') }), null, 'My sounds does not act on the chosen sound');
  assert.deepEqual(coverNote(f.slots[0]), { file: 'S0.artipreset', kind: 'load', chosen: true });
  assert.equal(coverNote(undefined), null);
  // views/sounds.js wires both listeners (focusout on the grid, focusin on the document, capture) and removes them
  // at unmount; the confirm is ui.js's .modal-back.
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.match(s, /const watch = awayWatch\(\{ root, slots, loadNow: \(\) => shownLoad, open: \(\) => !!ui\.confirmOpen\?\.\(\) \}\);\s*root\.addEventListener\('focusout', watch\.onOut\);\s*document\.addEventListener\('focusin', watch\.onBack, true\);\s*offs\.push\(\(\) => \{ root\.removeEventListener\('focusout', watch\.onOut\); document\.removeEventListener\('focusin', watch\.onBack, true\); \}\);/);
  assert.match(stripComments(src('renderer/ui.js')), /h\('div', \{ class: 'modal-back', role: 'dialog'/);
});

// ---- P3 fixes 2, round 3 (the verifiers' nits N-a, N-c) -------------------------------------------------------
test('P3 fixes 2, round 3, N-a: a confirm that closes onto an opener a hide took gives the focus by the grid\'s own rule (the other arrow, the search box, the grid itself), never <body> or a cover', async () => {
  const { gridFallback, hideTarget } = await import('../src/renderer/views/sounds.js');
  const fb = (f, opener) => gridFallback(opener, { root: f.root, search: f.search, prev: f.prev, next: f.next });
  // The last page was reached while the confirm was open (a remapped looper-erase key opened it on Next): Previous.
  let f = fakeGrid();
  f.hide(f.next);
  assert.equal(fb(f, f.next), f.prev, 'Next hidden: the other arrow, shown');
  f = fakeGrid();
  f.hide(f.prev);
  assert.equal(fb(f, f.prev), f.next, 'Previous hidden: Next');
  f = fakeGrid();
  f.hide(f.prev); f.hide(f.next);
  for (const n of ['prev', 'next']) assert.equal(fb(f, f[n]), f.root, `${n}: both hidden, the grid itself`);
  // Clear: the search box; Load and Preview (Control went off): the grid itself, with both arrows shown.
  f = fakeGrid();
  f.hide(f.clear); f.hide(f.load); f.hide(f.preview);
  assert.equal(fb(f, f.clear), f.search);
  for (const n of ['load', 'preview']) assert.equal(fb(f, f[n]), f.root, n);
  // A cover or a star (a short page emptied its card): the grid itself, never another cover.
  for (const n of [f.slots[11].main, f.slots[11].star, f.slots[0].main]) {
    const to = fb(f, n);
    assert.equal(to, f.root);
    assert.ok(!f.covers().includes(to), 'never a cover');
  }
  // An opener outside the grid (the nav, the dock), none, or the grid itself: the grid itself (never <body>).
  for (const n of [f.nav, null, undefined, f.root, f.doc.body]) assert.equal(fb(f, n), f.root, String(n?.classes ? [...n.classes] : n));
  // hideTarget is the rule gridRefocus uses for a hide under the focus: the same answers.
  f = fakeGrid();
  f.hide(f.next);
  assert.equal(hideTarget('next', { root: f.root, search: f.search, prev: f.prev, next: f.next }), f.prev);
  assert.equal(hideTarget('clear', { root: f.root, search: f.search, prev: f.prev, next: f.next }), f.search);
  assert.equal(hideTarget('load', { root: f.root, search: f.search, prev: f.prev, next: f.next }), f.root);
  // views/sounds.js sets it while the grid is mounted (removed at unmount with the other offs); gridRefocus uses
  // hideTarget too, so the two never differ.
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.match(s, /offs\.push\(ui\.setFocusFallback\?\.\(opener => gridFallback\(opener, \{ root, search, prev: prevBtn, next: nextBtn \}\)\) \|\| \(\(\) => \{\}\)\);/);
  assert.match(s, /if \(hid\) to = hideTarget\(hid\.dataset\?\.g, \{ root, search, prev, next \}\);/);
  // ui.js asks the fallback only for an opener that is hidden or gone and has no one shown twin.
  const u = stripComments(src('renderer/ui.js'));
  assert.match(u, /const fallback = \(\) => \(focusFallback \? focusFallback\(before\) : null\);\s*const to = focusBackTarget\(returnFocus, before, fallback\);/);
});

test('P3 fixes 2, round 3, N-c: an arrow key on the chosen cover moves the focus once, to the new cover; the repaint it runs does not first take it to the grid', async () => {
  const { gridRefocus } = await import('../src/renderer/views/sounds.js');
  /** paintOnce, as paint() runs it inside the arrow key's lib.select (ownMove). */
  const own = (f, change, ownMove = true) => {
    const before = f.doc.activeElement;
    const s0 = f.slots.find(s => s.main === before);
    const coverBefore = s0 ? { file: s0.file, kind: s0.kind, chosen: s0.chosen } : null;
    const fileBefore = s0?.file ?? null;
    change();
    return gridRefocus({ root: f.root, search: f.search, prev: f.prev, next: f.next, slots: f.slots, before, fileBefore, coverBefore, ownMove, doc: f.doc });
  };
  // ArrowRight on cover 0 (the chosen one): lib.select chooses cover 1 and repaints. The focus stays on cover 0 for
  // that repaint (the key handler moves it to cover 1 right after): no stop on the grid itself.
  let f = fakeGrid();
  f.slots[0].main.focus();
  const n0 = f.slots[0].main.focused;
  assert.equal(own(f, () => { f.slots[0].chosen = false; f.slots[1].chosen = true; }), null);
  assert.equal(f.doc.activeElement, f.slots[0].main);
  assert.equal(f.root.focused, 0, 'the grid itself was never focused');
  assert.equal(f.slots[0].main.focused, n0);
  // The same repaint not from the arrow key (, or ., the Looper Remote, the pipe): the grid itself, as before (N2).
  f = fakeGrid();
  f.slots[0].main.focus();
  assert.equal(own(f, () => { f.slots[0].chosen = false; f.slots[1].chosen = true; }, false), f.root);
  // The arrow key's repaint still checks the cover's sound and what Enter on it does (the file and kind rules).
  f = fakeGrid();
  f.slots[0].main.focus();
  assert.equal(own(f, () => { f.slots[0].file = 'Next_page.artipreset'; f.slots[0].chosen = false; }), f.root, 'a page turn: its sound changed');
  f = fakeGrid();
  f.slots[0].main.focus();
  assert.equal(own(f, () => { f.slots[0].kind = 'open'; f.slots[0].chosen = false; }), f.root, 'Enter on it now opens My sounds');
  // A Load or a hidden press under the focus is unchanged by it.
  f = fakeGrid();
  f.load.focus();
  assert.equal(gridRefocus({ root: f.root, slots: f.slots, before: f.load, loadBefore: { file: 'A' }, loadNow: { file: 'B' }, ownMove: true, doc: f.doc }), f.root);
  // views/sounds.js: the grid's arrow keys set the flag around lib.select only (reset in finally), and paint hands it on.
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.match(s, /ownMove = true;\s*try \{ lib\.select\(b\.items\[to\]\); \} finally \{ ownMove = false; \}\s*const idx = lib\.browse\(\)\.pageItems\.indexOf\(b\.items\[to\]\);\s*if \(idx >= 0\) \{ setRoving\(idx\); slots\[idx\]\.main\.focus\(\); \}/);
  assert.equal([...s.matchAll(/ownMove = true/g)].length, 1, 'set in one place only');
  assert.match(s, /const was = ownMove && coverBefore \? \{ \.\.\.coverBefore, chosen: false \} : coverBefore;/);
});

/** Names of 40 characters (the name box's maxlength), with and without spaces, of wide and of plain letters. */
const NAMES_40 = ['W'.repeat(40), 'M'.repeat(40), `${'W'.repeat(19)} ${'W'.repeat(20)}`, 'WWWWWWWWW WWWWWWWWW WWWWWWWWW WWWWWWWWWW',
  'Thunderous deep sub bass from the garage', 'x'.repeat(40), 'Ab'.repeat(20), 'Ω'.repeat(40)];

test('P3 fixes 2 L1: the last-load line never takes more than two lines for a name of up to 40 characters, with or without spaces (shortened with "…"; the full text stays in the title and on the status line)', () => {
  const W = G.PAGEINFO_MIN_W;
  for (const n of NAMES_40) assert.equal([...n].length, 40, n);
  const spot = G.loadSpotFor(BASS, []);
  for (const name of NAMES_40) {
    for (const part of ['drum', 'bass', 'chord', 'lead']) {
      for (const level of ['info', 'error']) {
        const full = level === 'info' ? `Loaded ${name} into ${PART_NAMES_T[part]}.` : `${name} was not loaded: The Orba did not answer.`;
        const last = { text: full, level, name, part };
        const t = G.lastLine(last);
        assert.ok(wrapLines(t, W, LINE2_PX) <= G.LOADWHY_LINES, `"${t}": ${wrapLines(t, W, LINE2_PX)} lines`);
        // The name, or its start and "…": nothing else changes in the line.
        const shown = level === 'info' ? t.slice('Loaded '.length, t.lastIndexOf(` into ${PART_NAMES_T[part]}.`)) : t.slice(0, t.lastIndexOf(' was not loaded.'));
        assert.ok(shown === name || (shown.endsWith('…') && shown.length > 1 && name.startsWith(shown.slice(0, -1))), `"${shown}" from "${name}"`);
        assert.equal(G.pageWhy({ spot, last }), t);
        assert.equal(G.pageWhyFull({ spot, last }), full, 'the cell\'s title: the whole text');
      }
    }
    // The old line (the whole name) is too long for the cell: the model is strict enough to need the shortening.
    if (!name.includes(' ') || /^W/.test(name)) assert.ok(wrapLines(`Loaded ${name} into Chord.`, W, LINE2_PX) > 2, name);
  }
  // A name that fits is never shortened (the stock sounds' longest names, a short one).
  for (const name of [...LONG_NAMES, 'Deep']) {
    assert.equal(G.lastLine({ level: 'info', name, part: 'lead' }), `Loaded ${name} into Lead.`);
    assert.equal(G.lastLine({ level: 'error', name, part: 'lead' }), `${name} was not loaded.`);
  }
  // pageTexts (the fit test above and the grid hook's fit check) has names of 40 characters with and without spaces.
  assert.ok(G.FIT_NAMES.length >= 2);
  for (const n of G.FIT_NAMES) assert.equal([...n].length, G.NAME_MAX, n);
  assert.equal(G.NAME_MAX, 40);
  assert.ok(G.FIT_NAMES.some(n => n.includes(' ')) && G.FIT_NAMES.some(n => !n.includes(' ')), 'with and without spaces');
  const set = new Set(G.pageTexts({}).line2);
  for (const name of G.FIT_NAMES) for (const part of ['drum', 'bass', 'chord', 'lead']) for (const level of ['info', 'error']) {
    assert.ok(set.has(G.lastLine({ level, name, part })), `${name} ${part} ${level}`);
  }
  // The grid hook says it measured them.
  assert.match(src('renderer/views/sounds.js'), /and \$\{FIT_NAMES\.length\} names of 40 characters/);
  // The app's own model (soundsgrid.js) is at least as wide as this test's for every character.
  for (const ch of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:;\'!|-_“”‘’"()–—·…Ω%@&') {
    assert.ok(G.modelWidth(ch, 14) >= textWidth(ch, 14) - 1e-9, ch);
  }
  assert.equal(G.modelLines('W'.repeat(16)), Infinity, 'a word wider than the cell never fits');
  assert.equal(G.modelLines('Page 3 of 4'), 1);
});
const PART_NAMES_T = { drum: 'Drum', bass: 'Bass', chord: 'Chord', lead: 'Lead' };

test('P3 fixes 2 L2: with Control off, line 2 says why in short plain words for each reason the Orba gives (core/device.js, the holds, app.js), on two lines at most; the full reason stays in the title', async () => {
  const dev = readFileSync(new URL('../src/core/device.js', import.meta.url), 'utf8');
  const app = src('renderer/app.js');
  const D = await import('../src/core/device.js');
  const T = await import('../src/renderer/soundtransfer.js');
  // Every reason the device can set for read-only: its constants, the baseline waits, the observe() calls, the holds.
  const reasons = new Set(['']);
  for (const m of dev.matchAll(/const BASELINE_WAIT = '([^']+)'/g)) reasons.add(m[1]);
  // A template's start (up to its first ${…}; one of them holds a template of its own): reasons match by their start.
  for (const m of dev.matchAll(/\bwait\(`([^`$]+)/g)) reasons.add(m[1]);
  for (const m of dev.matchAll(/\bobserve\('([^']+)'\)/g)) reasons.add(m[1]);
  // P3 fixes 2, round 2: observe() with a template too (its start, up to the first ${…}), as for wait().
  for (const m of dev.matchAll(/\bobserve\(`([^`$]+)/g)) reasons.add(m[1]);
  for (const m of dev.matchAll(/_setMode\('observe', '([^']+)'/g)) reasons.add(m[1]);
  for (const m of app.matchAll(/device\.observe\('([^']+)'\)/g)) reasons.add(m[1]);
  for (const m of app.matchAll(/device\.observe\(`([^`$]+)/g)) reasons.add(m[1]);
  assert.equal(D.REPLIES_FAILED, REPLIES_FAILED_TEXT);
  for (const r of [D.TRANSFER_STOPPED, D.NO_ANSWER_AFTER_TRANSFER, D.REPLIES_FAILED, ...Object.values(T.HOLD_REASONS), T.VERIFY_HOLD_REASON]) reasons.add(r);
  // Every observe( and wait( call of the device is one the scans above read (none is left out by its quotes; the
  // lookahead leaves out observe's own definition, observe(reason) {).
  const devCode = stripComments(dev);
  const calls = [...devCode.matchAll(/\b(observe|wait)\((?!reason\))/g)].length;
  const read = [...devCode.matchAll(/\bobserve\('[^']+'\)|\bobserve\(`|\bobserve\(REPLIES_FAILED\)|\bwait\(`/g)].length;
  assert.ok(calls >= 10, `${calls} calls`);
  assert.equal(read, calls, `every observe( and wait( call is read (${read} of ${calls})`);
  // The unexpected reply of _read, in full, for every register the Orba can be asked for (its label in the middle).
  const { REGISTERS } = await import('../src/core/registers.js');
  const unexpected = dev.match(/observe\(`The Orba answered \$\{r\.label\} with an unexpected reply\. Control is paused to be safe\.`\)/);
  assert.ok(unexpected, 'device.js still words the unexpected reply this way');
  for (const r of REGISTERS) if (r.label) reasons.add(`The Orba answered ${r.label} with an unexpected reply. Control is paused to be safe.`);
  assert.ok(reasons.has('The Orba answered '), 'the template observe() is read');
  assert.ok(reasons.has('The Orba answered Tempo (BPM x100) with an unexpected reply. Control is paused to be safe.'));
  assert.ok(reasons.size >= 20, `${reasons.size} reasons`);
  assert.ok([...reasons].some(r => r.startsWith('The saved safety baseline file was damaged')), 'the template with a template inside');
  assert.ok(reasons.has('Simulated: read-only') && reasons.has('Waiting for the safety baseline'));
  const spot = G.loadSpotFor(BASS, []);
  const set = new Set(G.pageTexts({}).line2);
  for (const r of reasons) {
    for (const how of ['mode', 'held']) {
      if (how === 'held' && !r) continue;
      const d = { ...READY, mode: 'observe', modeReason: how === 'mode' ? r : '' };
      const full = G.loadReason({ entry: BASS, dev: d, held: how === 'held' ? r : null });
      assert.ok(full.startsWith(G.CONTROL_ON), full);
      const line = G.pageWhy({ spot, reason: full });
      assert.notEqual(line, G.CONTROL_ON, `"${r}": line 2 says why Control is off`);
      assert.match(line, /^Control disabled\. [A-Z]/, line);
      assert.ok(wrapLines(line, G.PAGEINFO_MIN_W, LINE2_PX) <= G.LOADWHY_LINES, `"${line}": ${wrapLines(line, G.PAGEINFO_MIN_W, LINE2_PX)} lines`);
      assert.doesNotMatch(line, G.PLAIN_WORDS_RE, line);
      assert.ok(set.has(line), `in pageTexts (the hook measures it at each size): "${line}"`);
      assert.equal(G.pageWhyFull({ spot, reason: full }), full, 'the title: the full reason');
    }
  }
  assert.equal(G.pageReason(G.controlWhy('Simulated: read-only')), 'Control disabled. The simulated Orba is read-only.');
  assert.equal(G.pageReason(G.controlWhy(D.TRANSFER_STOPPED)), 'Control disabled. A sound transfer stopped early.');
  // The verifiers' case: before, this fell back to its first sentence, three lines long, so line 2 said no reason.
  for (const label of ['Key', 'Tempo (BPM x100)']) {
    assert.equal(G.pageReason(G.controlWhy(`The Orba answered ${label} with an unexpected reply. Control is paused to be safe.`)), 'Control disabled. The Orba gave an unexpected reply.', label);
  }
  assert.equal(G.pageReason(G.controlWhy('')), 'Control disabled. Waiting for the Orba.');
  // A reason the list does not know: its first sentence when it fits, else the old sentence alone.
  assert.equal(G.pageReason(G.controlWhy('Busy')), 'Control disabled. Busy.');
  assert.equal(G.pageReason(G.controlWhy('Something unusual stopped control on the Orba for a reason this app cannot put in a few words. More.')), G.CONTROL_ON);
  // What is true: soundsgrid.js no longer says the nav's mode box beside the grid shows the reason (it is cut at 1000
  // and 1088 px wide: "Read-only Simulated: rea…"); the comment says so instead.
  const g = src('renderer/soundsgrid.js');
  assert.doesNotMatch(g, /mode box beside it/);
  assert.match(g, /the nav's mode box is cut at 1000 and 1088 px wide/);
});

test('P3 fixes 2 L3: while a search or a tag is set, the header and I say how many match ("13 of 51 sounds match."); with no filter the header stays as it is', async () => {
  assert.equal(G.matchLine({ n: 13, of: 51 }), '13 of 51 sounds match.');
  assert.equal(G.matchLine({ n: 1, of: 51 }), '1 of 51 sounds matches.');
  assert.equal(G.matchLine({ n: 0, of: 51 }), '0 of 51 sounds match.');
  assert.equal(G.matchLine({ n: 1, of: 1 }), '1 of 1 sound matches.');
  // Round 3 (the verifiers' L3-of-number): the second number counts what On my Orba and Favorites leave, so the words
  // name those filters while they are on; the shot "13 of 51 sounds match." said nothing of what 51 is.
  assert.equal(G.matchLine({ n: 13, of: 51, onOrba: true }), '13 of 51 sounds on your Orba match.');
  assert.equal(G.matchLine({ n: 1, of: 51, onOrba: true }), '1 of 51 sounds on your Orba matches.');
  assert.equal(G.matchLine({ n: 2, of: 5, favorites: true }), '2 of 5 favorites match.');
  assert.equal(G.matchLine({ n: 1, of: 1, favorites: true }), '1 of 1 favorite matches.');
  assert.equal(G.matchLine({ n: 1, of: 3, onOrba: true, favorites: true }), '1 of 3 favorites on your Orba matches.');
  assert.equal(G.matchLine({ n: 13, of: 72, onOrba: false, favorites: false }), '13 of 72 sounds match.');
  // The longest sentence is the one the grid hook measures in the header (head fit).
  const lens = [];
  for (const onOrba of [false, true]) for (const favorites of [false, true]) lens.push(G.matchLine({ n: 1188, of: 1188, onOrba, favorites }).length);
  assert.equal(G.matchLine(G.MATCH_LONGEST).length, Math.max(...lens));
  assert.doesNotMatch(G.matchLine(G.MATCH_LONGEST), G.PLAIN_WORDS_RE);
  const rows = [{ id: 'a', source: 'app', title: 'DeepSubE1', stem: 'DeepSubE1' }];
  // With a filter: the match count first (the one line ends in "…" only after it), then the Bass now part.
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, match: { n: 13, of: 51 } }), '13 of 51 sounds match.');
  assert.equal(G.bassNowLine({ bassName: 'DeepSubE1', rows, all: 72, onOrba: 51, match: { n: 13, of: 51 } }), '13 of 51 sounds match. Bass now: DeepSubE1, one of your sounds.');
  // No filter: as before.
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, match: null }), '72 sounds, 51 on your Orba.');
  assert.equal(G.bassNowLine({ bassName: 'DeepSubE1', rows, all: 72, onOrba: 51 }), 'Bass now: DeepSubE1, one of your sounds. 72 sounds, 51 on your Orba.');
  // I says it too, after the page.
  assert.equal(G.gridWhere({ part: 'lead', page: 0, pages: 2, match: { n: 13, of: 51 } }), 'Lead sounds, page 1 of 2. 13 of 51 sounds match.');
  assert.equal(G.gridWhere({ part: 'lead', page: 0, pages: 2 }), 'Lead sounds, page 1 of 2.');
  assert.equal(G.gridWhere({ part: 'lead', page: 0, pages: 2, match: { n: 13, of: 51, onOrba: true } }), 'Lead sounds, page 1 of 2. 13 of 51 sounds on your Orba match.');
  assert.equal(G.bassNowLine({ all: 72, onOrba: 51, match: { n: 13, of: 51, onOrba: true } }), '13 of 51 sounds on your Orba match.');
  // The library keeps the number the grid would show without the search and the tag (the filters On my Orba and
  // Favorites still apply).
  const library = (await import('../src/renderer/engines/library.js')).default;
  const { STOCK_BASS_FILE } = await import('../src/renderer/engines/addsound.js');
  const defs = {};
  let st = { device: { status: 'ready', mode: 'control', state: {} }, settings: {}, library: { presets: [], songs: [], loaded: true } };
  const ctx = {
    device: { state: {}, held: null, on: () => () => {}, selectPreset: async () => 'x' }, store: { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} },
    actions: { define: d => { defs[d.id] = d; } }, ui: { status: () => {}, pushEscape: () => () => {} },
    settings: { get: () => ({}), save() {} }, engines: {}, stockFiles: new Set([STOCK_BASS_FILE]), allowedFiles: null,
  };
  const lib = await library.install(ctx);
  lib.showPart('bass');
  const all = lib.list({ part: 'bass' }).length;
  const onOrba = lib.list({ part: 'bass', onlyOnOrba: true }).length;
  assert.ok(all > onOrba && onOrba >= 1, `${all} bass sounds, ${onOrba} on the Orba`);
  assert.equal(lib.browse().unfiltered, onOrba, 'no search: the shown count');
  lib.setQuery('zzzz no such sound');
  assert.deepEqual([lib.browse().total, lib.browse().unfiltered], [0, onOrba]);
  defs['sounds.onlyOnOrba.off'].run();
  lib.setQuery('bass');
  const b = lib.browse();
  assert.ok(b.total >= 1 && b.total <= all);
  assert.equal(b.unfiltered, all, 'On my Orba off: every bass sound');
  lib.setQuery('');
  assert.equal(lib.browse().unfiltered, lib.browse().total);
  // views/sounds.js: the header and I get the match count while a search or a tag is set.
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.match(s, /const matchOf = b => \(b\.query \|\| b\.tag \? \{ n: b\.total, of: b\.unfiltered \?\? b\.total, onOrba: !!b\.onlyOnOrba, favorites: !!b\.onlyFavorites \} : null\);/);
  assert.match(s, /partNowLine\(\{ part: b\.part, [^\n]*match: matchOf\(b\)(, checked: !!store\.get\(\)\.addSound\?\.orbaFiles,\s+hidden: b\.onlyOnOrba \? lib\.notChecked\(b\.part, mineRows\(\)\) : 0)? \}\)/);
  assert.match(s, /gridWhere\(\{ [^\n]*match: matchOf\(b\) \}\)/);
  // It fits at every size: the grid hook measures the longest match sentence in the header (head fit), and
  // tools/check-grid.mjs requires "head fit: none" (above).
  assert.match(s, /log\(`head fit: \$\{bad\.length \? bad\.join\(' \| '\) : 'none'\}/);
  assert.match(s, /for \(const t of \[matchLine\(MATCH_LONGEST\), matchLine\(\{ n: 1, of: 1 \}\), bassNowLine\(COUNTS_LONGEST\)\]\) \{/);
});

test('P3 fixes 2 L4: the grid hint names the keys in words (round 3, N-d: the keys the user set for the previous and the next sound)', async () => {
  const { DEFAULT_KEYS } = await import('../src/renderer/input.js').catch(() => ({ DEFAULT_KEYS: { 'sound.prev': 'Comma', 'sound.next': 'Period' } }));
  // The defaults (Comma and Period, input.js): in words; "period", as the app's own key name and US English.
  const want = 'Arrow keys move between covers. Enter loads. Comma and period change sounds from any screen.';
  assert.equal(G.gridHint(), want);
  assert.equal(G.gridHint({ prev: DEFAULT_KEYS['sound.prev'], next: DEFAULT_KEYS['sound.next'] }), want);
  assert.equal(G.gridHint({ prev: ['Comma'], next: ['Period', 'NumpadDecimal'] }), want, 'a list: its first key, as the buttons show it');
  // A remap: the hint names the keys that work, never the old ones.
  assert.equal(G.gridHint({ prev: 'Shift+KeyJ', next: 'Shift+KeyH' }), 'Arrow keys move between covers. Enter loads. Shift+J and Shift+H change sounds from any screen.');
  assert.equal(G.gridHint({ prev: 'Ctrl+Comma', next: 'Digit9' }), 'Arrow keys move between covers. Enter loads. Ctrl+comma and 9 change sounds from any screen.');
  assert.equal(G.gridHint({ prev: 'BracketLeft', next: 'BracketRight' }), 'Arrow keys move between covers. Enter loads. Left bracket and right bracket change sounds from any screen.');
  // One key removed: the other one alone; both removed: no key named.
  assert.equal(G.gridHint({ prev: null, next: 'Period' }), 'Arrow keys move between covers. Enter loads. Period goes to the next sound from any screen.');
  assert.equal(G.gridHint({ prev: 'Comma', next: [] }), 'Arrow keys move between covers. Enter loads. Comma goes to the previous sound from any screen.');
  assert.equal(G.gridHint({ prev: '', next: null }), 'Arrow keys move between covers. Enter loads.');
  // Never a key as a bare sign (", and . change sounds" read oddly), never a code name (KeyJ, Digit9).
  for (const k of ['Comma', 'Period', 'Shift+KeyJ', 'Slash', 'Minus', 'Digit9', 'Numpad1']) {
    const t = G.gridHint({ prev: k, next: k });
    assert.doesNotMatch(t, /(^|\s|\+)[,./−-](\s|$)/, t);
    assert.doesNotMatch(t, /\b(Key|Digit|Numpad)[A-Z0-9]/, t);
  }
  assert.equal(G.keyWords(undefined), '');
  // views/sounds.js builds it from the keymap on every paint (a remap saves the settings, which repaints the grid).
  const s = stripComments(src('renderer/views/sounds.js'));
  assert.match(s, /const km = ctx\.keymap\?\.\(\) \|\| \{\};\s*hintEl\.textContent = gridHint\(\{ prev: km\['sound\.prev'\], next: km\['sound\.next'\] \}\);/);
  assert.match(s, /offs\.push\(store\.subscribe\(paint, \['device', 'settings', 'library'\]\)\);/);
  assert.doesNotMatch(s, /full stop|, and \. change sounds|Comma and full stop/);
});
