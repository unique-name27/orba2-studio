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
  assert.equal(G.pageLine({ page: 2, pages: 4, total: 41, shown: 12, size: 12 }), 'Page 3 of 4 · 41 sounds (25–36)');
  assert.equal(G.pageLine({ page: 0, pages: 1, total: 1, shown: 1, size: 12 }), 'Page 1 of 1 · 1 sound (1–1)');
  assert.equal(G.pageLine({ page: 3, pages: 4, total: 41, shown: 5, size: 12 }), 'Page 4 of 4 · 41 sounds (37–41)');
  assert.equal(G.pageLine({ total: 0 }), 'No sounds');
  assert.equal(G.previewReason({ dev: READY, audition: false }), 'Preview plays only when Preview after loading is on (below).');
  assert.equal(G.previewReason({ dev: {}, audition: true }), 'Plug in your Orba to hear a preview.');
  assert.equal(G.previewReason({ dev: READY, held: 'Sending a sound to the Orba', audition: true }), 'The Orba is busy: Sending a sound to the Orba.');
  assert.equal(G.previewReason({ dev: READY, audition: true }), null);
  assert.deepEqual(G.hiddenControls({ page: 0, pages: 1, query: '' }), { prev: true, next: true, clear: true });
  assert.deepEqual(G.hiddenControls({ page: 0, pages: 3, query: 'x' }), { prev: true, next: false, clear: false });
  assert.deepEqual(G.hiddenControls({ page: 1, pages: 3 }), { prev: false, next: false, clear: true });
  assert.deepEqual(G.hiddenControls({ page: 2, pages: 3 }), { prev: false, next: true, clear: true });
  const spot = G.loadSpotFor(BASS, []);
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
  return out.filter(Boolean);
}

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
  `[renderer] [grid-hook] viewport ${o.vp ?? '1088x690'}`,
].join('\r\n');
const dirOf = logs => new Map(logs.map((t, i) => { const g = parseGridLog(t); return [`${g.shot}@${g.viewport}`, { ...g, file: `f${i}.txt` }]; }));

test('tools/check-grid.mjs: rectangles by shot and size; a change fails unless listed as moved; a new rectangle is added; the audits from the grid fixes on', () => {
  const g = parseGridLog(LOG());
  assert.equal(g.shot, 'bass');
  assert.equal(g.viewport, '1088x690');
  assert.deepEqual(g.rects, { head: '1,2,3,4', load: '847,207,200,64', mysounds: '1306,324,264,96' });
  assert.deepEqual(g.audits, { loadVsSpots: 'none', greyed: 'none', cut: 'none', pager: 'h=64, lines=1,1' });
  assert.deepEqual(auditProblems(g), []);
  assert.deepEqual(auditProblems(parseGridLog(LOG({ lvs: 'ans1, main', greyed: 'Load', pager: 'h=96, lines=2,1' }))),
    ['load-vs-spots: ans1, main', 'greyed: Load', 'pager: h=96, lines=2,1']);
  assert.deepEqual(auditProblems({ audits: {} }), ['load-vs-spots: missing', 'greyed: missing', 'cut: missing', 'pager: missing']);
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

test('actions: a refused action says its own reason (whyNot) on the status line, else the plain line; refusal() tells it without running', async () => {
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
  assert.equal(actions.refusal('x.why'), 'Sounds can be loaded when Control is on.');
  assert.equal(actions.refusal('x.plain'), 'Plain is not available right now.');
  assert.equal(actions.refusal('nope'), 'Unknown action "nope"');
  st = { device: { status: 'ready', mode: 'control' } };
  assert.equal(actions.refusal('x.why'), null, 'enabled: no refusal');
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
  assert.deepEqual(lib.lastResult(), { text: 'Loaded Orba 2 Bass into Bass.', level: 'info' });
  answer = 'Something else';
  await lib.load('bass', STOCK_BASS_FILE);
  assert.equal(lib.lastResult().level, 'warn');
  assert.match(lib.lastResult().text, /^Asked the Orba to load Orba 2 Bass into Bass; it now reports “Something else”\.$/);
  fail = 'The Orba did not answer.';
  await assert.rejects(lib.load('bass', STOCK_BASS_FILE));
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(lib.lastResult(), { text: 'Orba 2 Bass was not loaded: The Orba did not answer.', level: 'error' });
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
