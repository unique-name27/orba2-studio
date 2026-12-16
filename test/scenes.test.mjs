// Scenes package: the set list (order, Next / Previous / Start again, saving) and gestures as hands-free
// buttons (Bump / Shake mapping, the 1.5 s guard, never an asks-first or app-window-only action, never under a
// confirm dialog). Everything runs without a DOM or an Orba: fake scenes engine, fake host files, fake MIDI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStore } from '../src/renderer/store.js';
import { createActions } from '../src/renderer/actions.js';
import { pushEscape } from '../src/renderer/escape.js';
import setlistEngine, { cleanSetlist, placeOf, pickTarget, moveId, playWindow, isMineId, SETLIST_MAX, ARRANGE_PAGE } from '../src/renderer/engines/setlist.js';
import gesturesEngine, {
  gestureOf, createGestureGate, cleanGestureMap, GESTURE_GAP_MS, GESTURE_OFF, GESTURE_ACTIONS, GESTURE_KINDS, SHAKE_CC,
} from '../src/renderer/engines/gestures.js';

const src = p => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const tick = () => new Promise(r => setTimeout(r, 0));

const SCENES = [
  { id: 'my-1-aaaa', kind: 'mine', name: 'Warm up', ready: true },
  { id: 'my-2-bbbb', kind: 'mine', name: 'Slow one', ready: true },
  { id: 'Big_Song_0123456789abcdef0123456789abcdef.artisong', kind: 'factory', name: 'Big Song', ready: true },
  { id: 'Odd_Song_0123456789abcdef0123456789abcdef.artisong', kind: 'factory', name: 'Odd Song', ready: false },
  { id: 'Last_Song_0123456789abcdef0123456789abcdef.artisong', kind: 'factory', name: 'Last Song', ready: true },
];
const [W, S2, BIG, ODD, LAST] = SCENES.map(s => s.id);

/** A scenes engine stand-in: recall(id) records the call and says what it did, as the real one does. */
function fakeScenes(store, list, { failOn = new Set() } = {}) {
  const map = new Map(list.map(s => [s.id, { ...s }]));
  let busy = false;
  const eng = {
    recalls: [],
    get: id => map.get(id) || null,
    mine: () => [...map.values()].filter(s => s.kind === 'mine'),
    isBusy: () => busy,
    setBusy(b) { busy = b; },
    async recall(id) {
      const sc = map.get(id);
      if (!sc) throw new Error('No such scene.');
      if (sc.kind === 'factory' && !sc.ready) throw new Error('Not ready.');
      eng.recalls.push(id);
      if (failOn.has(id)) { store.set({ status: { text: 'Stopped at the bass sound. Undo recall puts back what you had.', level: 'error' } }); return false; }
      store.set({ status: { text: `Applied “${sc.name}”.`, level: 'info' } });
      return true;
    },
    removeMine(id) { map.delete(id); store.set({ scenes: { ...store.get().scenes, mine: eng.mine() } }); },
  };
  return eng;
}

function fakeHost(files = {}) {
  const f = new Map(Object.entries(files));
  return { files: f, data: { read: async (area, name) => f.get(`${area}/${name}`) ?? null, write: async (area, name, body) => { f.set(`${area}/${name}`, body); } } };
}

async function setup({ scenes = SCENES, host = fakeHost(), device = { status: 'ready', mode: 'control' }, failOn } = {}) {
  const store = createStore({ device, scenes: { mine: [], busy: false, selected: null }, library: { loaded: true }, settings: {}, ui: { view: 'scenes' } });
  const said = [], errors = [];
  const ui = {
    status: (text, level = 'info') => { said.push({ text, level }); store.set({ status: { text, level } }); },
    confirm: async () => false,
    confirmOpen: () => null,
  };
  const actions = createActions({ onStatus: (t, l) => ui.status(t, l), onError: t => { errors.push(t); ui.status(t, 'error'); }, burstMs: () => 0 });
  const ctx = { store, actions, host, ui, flags: {}, engines: {}, showView: v => store.set({ ui: { view: v } }),
    settings: { get: () => store.get().settings, save: patch => store.set({ settings: { ...store.get().settings, ...patch } }) } };
  actions.setContext(ctx);
  ctx.engines.scenes = fakeScenes(store, scenes, { failOn });
  store.set({ scenes: { ...store.get().scenes, mine: ctx.engines.scenes.mine() } });
  ctx.engines.setlist = await setlistEngine.install(ctx);
  return { ctx, store, actions, said, errors, host, sl: ctx.engines.setlist, sc: ctx.engines.scenes, last: () => said.at(-1)?.text || '' };
}
const savedOf = host => JSON.parse(host.files.get('scenes/setlist.json'));

// ---- set list: pure helpers ------------------------------------------------------------------

test('cleanSetlist keeps unique, sane ids in order and a nowId only when it is in the list', () => {
  assert.deepEqual(cleanSetlist(null), { ids: [], nowId: null });
  assert.deepEqual(cleanSetlist('nonsense'), { ids: [], nowId: null });
  assert.deepEqual(cleanSetlist({ ids: [W, W, 7, null, '', 'a/b', 'a\\b', 'x\u0001', S2, BIG], nowId: S2 }), { ids: [W, S2, BIG], nowId: S2 });
  assert.deepEqual(cleanSetlist({ ids: [W], nowId: 'my-gone' }), { ids: [W], nowId: null });
  assert.deepEqual(cleanSetlist([W, S2]), { ids: [W, S2], nowId: null }, 'a bare array is read too');
  const many = Array.from({ length: SETLIST_MAX + 20 }, (_, i) => `my-${i}-x`);
  assert.equal(cleanSetlist({ ids: many }).ids.length, SETLIST_MAX);
  assert.equal(cleanSetlist({ ids: ['x'.repeat(161)] }).ids.length, 0);
  assert.equal(isMineId(W), true);
  assert.equal(isMineId(BIG), false);
  assert.equal(isMineId('my-bad id'), false);
});

test('placeOf and pickTarget: Next starts at 1, goes on, starts again after the last; Previous stops at 1', () => {
  const ids = ['a', 'b', 'c'];
  assert.deepEqual(placeOf([], null), { n: 0, now: -1, next: -1, wraps: false });
  assert.deepEqual(placeOf(ids, null), { n: 3, now: -1, next: 0, wraps: false });
  assert.deepEqual(placeOf(ids, 'b'), { n: 3, now: 1, next: 2, wraps: false });
  assert.deepEqual(placeOf(ids, 'c'), { n: 3, now: 2, next: 0, wraps: true });

  assert.equal(pickTarget(ids, null, 1).i, 0);
  assert.deepEqual(pickTarget(ids, 'c', 1), { i: 0, skipped: [], wrapped: true, atStart: false });
  assert.equal(pickTarget(ids, 'a', -1).atStart, true);
  assert.equal(pickTarget(ids, null, -1).atStart, true);
  assert.equal(pickTarget(ids, 'c', -1).i, 1);
  // passing over scenes that cannot be applied
  const usable = id => id !== 'b';
  assert.deepEqual(pickTarget(ids, 'a', 1, usable), { i: 2, skipped: [1], wrapped: false, atStart: false });
  assert.deepEqual(pickTarget(ids, 'c', -1, usable), { i: 0, skipped: [1], wrapped: false, atStart: false });
  assert.equal(pickTarget(ids, 'a', 1, () => false).i, -1, 'nothing usable: no target');
  assert.equal(pickTarget([], null, 1).i, -1);
});

test('moveId swaps one place and refuses the ends; playWindow shows rows around the scene on now', () => {
  assert.deepEqual(moveId(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(moveId(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b']);
  assert.equal(moveId(['a', 'b'], 'a', -1), null);
  assert.equal(moveId(['a', 'b'], 'b', 1), null);
  assert.equal(moveId(['a'], 'z', 1), null);
  assert.deepEqual(playWindow(4, 2, 6), { from: 0, to: 4 });
  assert.deepEqual(playWindow(20, -1, 6), { from: 0, to: 6 });
  assert.deepEqual(playWindow(20, 10, 6), { from: 9, to: 15 });
  assert.deepEqual(playWindow(20, 19, 6), { from: 14, to: 20 });
});

// ---- set list engine -------------------------------------------------------------------------

test('add keeps show order, refuses duplicates and scenes that are not ready', async () => {
  const t = await setup();
  t.sl.add(W); t.sl.add(BIG); t.sl.add(S2);
  assert.deepEqual(t.sl.ids(), [W, BIG, S2]);
  t.sl.add(BIG);
  assert.deepEqual(t.sl.ids(), [W, BIG, S2], 'a scene goes in once');
  assert.match(t.last(), /already in the set list, as 2 of 3/);
  assert.throws(() => t.sl.add(ODD), /needs sounds that are not on your Orba/);
  assert.throws(() => t.sl.add('my-nope'), /Pick a scene first/);
  assert.throws(() => t.sl.add(null), /Pick a scene first/);
  assert.deepEqual(t.store.get().setlist.ids, [W, BIG, S2], 'the store slice follows');
  assert.deepEqual(t.sc.recalls, [], 'changing the list applies nothing');
});

test('move and remove change the order; removing the scene on now keeps Next on the one after it', async () => {
  const t = await setup();
  for (const id of [W, S2, BIG, LAST]) t.sl.add(id);
  t.sl.move(LAST, -1);
  assert.deepEqual(t.sl.ids(), [W, S2, LAST, BIG]);
  assert.throws(() => t.sl.move(W, -1), /already the first/);
  assert.throws(() => t.sl.move(BIG, 1), /already the last/);
  await t.sl.go(1); await t.sl.go(1);            // now = S2 (2 of 4)
  assert.equal(t.sl.nowId(), S2);
  t.sl.remove(S2);
  assert.deepEqual(t.sl.ids(), [W, LAST, BIG]);
  assert.equal(t.sl.nowId(), W, 'the one before it is now on');
  assert.equal(t.sl.place().next, 1, 'so Next applies the scene that came after the removed one');
  assert.match(t.last(), /Your Orba was not changed/);
  t.sl.remove(W);
  assert.equal(t.sl.nowId(), null, 'removing the first one: back to not started');
  assert.throws(() => t.sl.remove('my-x'), /not in the set list/);
  assert.equal(t.sc.recalls.length, 2, 'only the two Next presses applied anything');
});

test('Next applies the scenes in order through the scenes engine, then starts again from 1', async () => {
  const t = await setup();
  for (const id of [W, BIG, S2]) t.sl.add(id);
  assert.equal(await t.sl.go(1), true);
  assert.deepEqual(t.sc.recalls, [W]);
  assert.match(t.last(), /^Set list 1 of 3: Applied “Warm up”/);
  await t.sl.go(1); await t.sl.go(1);
  assert.deepEqual(t.sc.recalls, [W, BIG, S2]);
  assert.equal(t.sl.place().wraps, true);
  assert.deepEqual(t.sl.remoteInfo(), { n: 3, now: 3, nowName: 'Slow one', next: 1, nextName: 'Warm up', wraps: true, ready: true });
  await t.sl.go(1);
  assert.deepEqual(t.sc.recalls, [W, BIG, S2, W]);
  assert.match(t.last(), /started again from 1/);
});

test('Previous goes back one and stops at 1; Start again sends nothing', async () => {
  const t = await setup();
  for (const id of [W, BIG, S2]) t.sl.add(id);
  assert.equal(await t.sl.go(-1), false, 'not started: nothing before');
  assert.match(t.last(), /has not started yet/);
  await t.sl.go(1); await t.sl.go(1);             // now BIG
  assert.equal(await t.sl.go(-1), true);
  assert.equal(t.sl.nowId(), W);
  assert.equal(t.sc.recalls.at(-1), W);
  assert.equal(await t.sl.go(-1), false);
  assert.match(t.last(), /This is 1 of 3, the first scene/);
  const before = t.sc.recalls.length;
  t.sl.restart();
  assert.equal(t.sl.nowId(), null);
  assert.equal(t.sc.recalls.length, before, 'Start again applies nothing');
  assert.match(t.last(), /Nothing was sent to your Orba/);
  await t.sl.go(1);
  assert.equal(t.sc.recalls.at(-1), W, 'after Start again, Next applies 1');
});

test('Next does not move on when the recall stops, passes over scenes that are not ready, and waits while busy', async () => {
  const t = await setup({ failOn: new Set([BIG]) });
  for (const id of [W, BIG, LAST]) t.sl.add(id);
  await t.sl.go(1);
  assert.equal(await t.sl.go(1), false, 'the recall of BIG stopped');
  assert.equal(t.sl.nowId(), W, 'the place stays on the last scene that worked');

  // a factory scene that was ready when added and is not now (sounds removed from the Orba)
  const u = await setup();
  for (const id of [W, BIG, LAST]) u.sl.add(id);
  u.sc.get(BIG).ready = false;
  await u.sl.go(1);
  assert.equal(await u.sl.go(1), true);
  assert.deepEqual(u.sc.recalls, [W, LAST]);
  assert.match(u.last(), /^Set list 3 of 3: .*Skipped 2: not ready\./);
  assert.equal(u.sl.entry(BIG).usable, false);
  assert.match(u.sl.entry(BIG).why, /not on your Orba/);

  const v = await setup();
  v.sl.add(W);
  v.sc.setBusy(true);
  assert.equal(await v.sl.go(1), false);
  assert.deepEqual(v.sc.recalls, []);
  assert.match(v.last(), /still being applied/);

  const e = await setup();
  await assert.rejects(e.sl.go(1), /The set list is empty/);
  assert.throws(() => e.sl.restart(), /The set list is empty/);
});

test('the set list and the place are saved and come back on the next start; a bad file gives an empty list', async () => {
  const host = fakeHost();
  const t = await setup({ host });
  for (const id of [S2, W, BIG]) t.sl.add(id);
  await t.sl.go(1); await t.sl.go(1);
  await tick();
  assert.deepEqual(savedOf(host), { version: 1, ids: [S2, W, BIG], nowId: W });

  const again = await setup({ host });
  assert.deepEqual(again.sl.ids(), [S2, W, BIG]);
  assert.equal(again.sl.nowId(), W);
  await again.sl.go(1);
  assert.deepEqual(again.sc.recalls, [BIG], 'Next goes on where the last session stopped');

  const bad = await setup({ host: fakeHost({ 'scenes/setlist.json': '{ not json' }) });
  assert.deepEqual(bad.sl.ids(), []);
});

test('a deleted My scene leaves the set list, at start-up and while running', async () => {
  const host = fakeHost({ 'scenes/setlist.json': JSON.stringify({ version: 1, ids: ['my-9-gone', W, BIG, S2], nowId: 'my-9-gone' }) });
  const t = await setup({ host });
  assert.deepEqual(t.sl.ids(), [W, BIG, S2], 'pruned at start-up (factory scenes stay)');
  assert.equal(t.sl.nowId(), null);
  await t.sl.go(1); await t.sl.go(1);            // now BIG
  t.sc.removeMine(W);
  await tick();
  assert.deepEqual(t.sl.ids(), [BIG, S2]);
  assert.equal(t.sl.nowId(), BIG);
  await tick();
  assert.deepEqual(savedOf(host).ids, [BIG, S2]);
});

test('the set list actions: S / Shift+S keys, refused without control, open to the Looper Remote; arrange pages', async () => {
  const t = await setup({ device: { status: 'ready', mode: 'readonly', modeReason: 'a test' } });
  t.sl.add(W);
  const next = t.actions.get('scenes.setlistNext');
  assert.deepEqual(next.keys, ['KeyS']);
  assert.deepEqual(t.actions.get('scenes.setlistPrev').keys, ['Shift+KeyS']);
  assert.notEqual(next.external, false, 'Next in set list may be pressed from the Remote');
  assert.ok(!next.danger);
  assert.equal(await t.actions.run('scenes.setlistNext', {}, { source: 'remote' }), false);
  assert.match(t.last(), /Orba Control disabled: a test/);
  assert.deepEqual(t.sc.recalls, []);

  t.store.set({ device: { status: 'ready', mode: 'control' } });
  await tick();
  assert.equal(await t.actions.run('scenes.setlistNext', {}, { source: 'remote' }), true);
  assert.deepEqual(t.sc.recalls, [W]);

  // the keys are not used by the app and not on the avoid list
  const input = src('renderer/input.js');
  assert.doesNotMatch(input.slice(input.indexOf('DEFAULT_KEYS')), /'(Shift\+)?KeyS'/);
  assert.doesNotMatch(input.match(/RESERVED = new Set\(\[[^\]]*\]/)[0], /KeyS/);

  for (const id of [S2, BIG, LAST]) t.sl.add(id);
  t.sl.add('my-1-aaaa');
  assert.equal(t.sl.pages(), Math.ceil(4 / ARRANGE_PAGE));
  t.sl.show('arrange');
  assert.equal(t.store.get().setlist.view, 'arrange');
  assert.equal(t.store.get().setlist.pick, W, 'arrange picks the scene on now');
  t.sl.show('nonsense');
  assert.equal(t.store.get().setlist.view, 'browse');
});

test('remoteInfo: nothing for an empty set list; Next names the scene it will really apply', async () => {
  const t = await setup();
  assert.deepEqual(t.sl.remoteInfo(), { n: 0 });
  for (const id of [W, BIG, LAST]) t.sl.add(id);
  t.sc.get(BIG).ready = false;
  await t.sl.go(1);
  const info = t.sl.remoteInfo();
  assert.equal(info.next, 3);
  assert.equal(info.nextName, 'Last Song');
  t.sc.get(LAST).ready = false;
  t.sc.get(W).ready = true;
  assert.equal(t.sl.remoteInfo().next, 1, 'starts again at 1 when the rest are not ready');
});

// ---- gestures --------------------------------------------------------------------------------

test('gestureOf: Bump is note 39, Shake is note 69 or CC2 on the Drum part; pad notes and note-offs are not gestures', () => {
  const on = (ch, note, vel = 100) => [0x90 | ch, note, vel];
  assert.equal(gestureOf(on(0, 39)), 'bump', 'Lead part');
  assert.equal(gestureOf(on(9, 39)), 'bump', 'Drum part (39 is not a drum pad)');
  assert.equal(gestureOf(on(0, 39, 0)), null, 'velocity 0 is a note-off');
  assert.equal(gestureOf([0x80, 39, 64]), null, 'note-off');
  assert.equal(gestureOf(on(9, 69)), 'shake');
  assert.equal(gestureOf(on(0, 69)), null, 'note 69 on the Lead part is a played note');
  assert.equal(gestureOf([0xb9, SHAKE_CC, 64]), 'shake');
  assert.equal(gestureOf([0xb9, SHAKE_CC, 127]), 'shake');
  assert.equal(gestureOf([0xb9, SHAKE_CC, 63]), null, 'a small CC2 value is not a shake');
  assert.equal(gestureOf([0xb0, SHAKE_CC, 127]), null, 'CC2 on the Lead part');
  assert.equal(gestureOf([0xb9, 1, 127]), null, 'tilt is not a gesture button');
  assert.equal(gestureOf(on(9, 36)), null, 'a drum pad');
  assert.equal(gestureOf(on(0, 39), { padNotes: () => [39] }), null, 'a pad that plays 39 is a pad, not a Bump');
  assert.equal(gestureOf([0xf0, 0x00, 0x21]), null);
  assert.equal(gestureOf([0x90, 39]), null);
  assert.equal(gestureOf(null), null);
  assert.equal(gestureOf(on(3, 39), { partFor: () => 'chord' }), 'bump');
});

test('cleanGestureMap: off by default; only the four safe actions can be chosen', () => {
  assert.deepEqual(cleanGestureMap(undefined), { bump: GESTURE_OFF, shake: GESTURE_OFF });
  assert.deepEqual(cleanGestureMap({ bump: 'scenes.setlistNext', shake: 'panic' }), { bump: 'scenes.setlistNext', shake: GESTURE_OFF });
  assert.deepEqual(cleanGestureMap({ bump: 'scene.remove', shake: 42, other: 'scene.next' }), { bump: GESTURE_OFF, shake: GESTURE_OFF });
  assert.deepEqual(GESTURE_ACTIONS.map(a => a.id), ['scenes.setlistNext', 'scene.next', 'looper.timedRecord', 'transport.playPause']);
  assert.deepEqual(GESTURE_KINDS.map(g => g.id), ['bump', 'shake']);
});

test('the gesture gate: one press, then 1.5 s of quiet; a long shake is one press; a second gesture waits for the gap', () => {
  const def = { id: 'scenes.setlistNext' };
  const g = createGestureGate({ gapMs: 200 });
  assert.equal(g.gapMs, GESTURE_GAP_MS, 'never less than 1.5 s');
  const feed = (kind, now, action = 'scenes.setlistNext') => g.feed(kind, action, { now, def });
  assert.deepEqual(feed('bump', 10000), { run: 'scenes.setlistNext' });
  assert.deepEqual(feed('bump', 10300), { ignore: 'repeat' });
  assert.deepEqual(feed('bump', 11700), { ignore: 'repeat' }, 'still within 1.5 s of the last bump event');
  assert.deepEqual(feed('bump', 13300), { run: 'scenes.setlistNext' }, 'quiet for 1.5 s: counts again');
  assert.deepEqual(feed('shake', 13400), { ignore: 'gap' }, 'another gesture right after a press');
  assert.deepEqual(feed('shake', 14500), { ignore: 'repeat' }, 'the shake went on: it must be quiet first');
  assert.deepEqual(feed('shake', 16600), { run: 'scenes.setlistNext' });

  // a shake that sends CC2 every 50 ms for 4 s is one press
  const h = createGestureGate();
  let runs = 0;
  for (let t = 0; t <= 4000; t += 50) if (h.feed('shake', 'scene.next', { now: 50000 + t, def: { id: 'scene.next' } }).run) runs++;
  assert.equal(runs, 1);
  assert.deepEqual(h.feed('shake', 'scene.next', { now: 54000 + GESTURE_GAP_MS + 1, def: { id: 'scene.next' } }), { run: 'scene.next' });
});

test('the gesture gate refuses danger and app-window-only actions, unknown ones, Off, and runs nothing under a question', () => {
  const g = () => createGestureGate();
  assert.deepEqual(g().feed('bump', 'scene.next', { now: 1e6, def: { id: 'scene.next', danger: true } }), { ignore: 'danger' });
  assert.deepEqual(g().feed('bump', 'scene.next', { now: 1e6, def: { id: 'scene.next', external: false } }), { ignore: 'danger' });
  assert.deepEqual(g().feed('bump', 'panic', { now: 1e6, def: { id: 'panic' } }), { ignore: 'not-allowed' });
  assert.deepEqual(g().feed('bump', 'scene.next', { now: 1e6, def: null }), { ignore: 'not-allowed' }, 'an action that is not defined');
  assert.deepEqual(g().feed('bump', GESTURE_OFF, { now: 1e6, def: null }), { ignore: 'off' });
  assert.deepEqual(g().feed('wiggle', 'scene.next', { now: 1e6, def: { id: 'scene.next' } }), { ignore: 'off' });
  assert.deepEqual(g().feed('bump', 'scene.next', { now: 1e6, modal: true, def: { id: 'scene.next' } }), { ignore: 'modal' });
});

test('the gestures engine: off by default, runs the chosen action with source midi, never under a confirm dialog', async () => {
  const midi = [];
  const t = await setup();
  const ran = [];
  const realRun = t.actions.run.bind(t.actions);
  t.actions.run = (id, args, opts) => { ran.push({ id, source: opts?.source }); return realRun(id, args, opts); };
  t.ctx.device = { on: (ev, fn) => { if (ev === 'midi') midi.push(fn); } };
  t.ctx.engines.gestures = await gesturesEngine.install(t.ctx);
  const send = d => midi.forEach(fn => fn(d));
  t.sl.add(W); t.sl.add(BIG);

  send([0x90, 39, 100]);
  assert.deepEqual(ran, [], 'off by default');

  // turning one on is app-window only
  assert.equal(await realRun('gestures.set', { gesture: 'bump', action: 'scenes.setlistNext' }, { source: 'midi' }), false);
  assert.deepEqual(cleanGestureMap(t.store.get().settings.gestures).bump, GESTURE_OFF);
  assert.equal(await realRun('gestures.set', { gesture: 'bump', action: 'panic' }, { source: 'click' }), false, 'Stop all sound cannot be chosen');
  assert.match(t.errors.at(-1), /can only run Next in set list/);
  assert.equal(await realRun('gestures.set', { gesture: 'bump', action: 'scenes.setlistNext' }, { source: 'click' }), true);
  assert.equal(t.store.get().settings.gestures.bump, 'scenes.setlistNext');
  ran.length = 0;

  send([0x90, 39, 100]);
  send([0x90, 39, 90]);                          // the same knock, a moment later
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(ran, [{ id: 'scenes.setlistNext', source: 'midi' }], 'one knock, one press');
  assert.deepEqual(t.sc.recalls, [W]);

  // under a confirm dialog nothing runs
  ran.length = 0;
  const off = pushEscape(() => {}, { modal: true });
  const r = t.ctx.engines.gestures.onGesture('bump', performance.now() + 60000);
  off();
  assert.deepEqual(r, { ignore: 'modal' });
  assert.deepEqual(ran, []);
  assert.match(t.last(), /a question is open/);
  t.ctx.ui.confirmOpen = () => ({ title: 'Erase?' });
  assert.deepEqual(t.ctx.engines.gestures.onGesture('bump', performance.now() + 120000), { ignore: 'modal' });
  t.ctx.ui.confirmOpen = () => null;

  // a saved map naming an asks-first action is read as off, and Off from any source turns both off
  t.store.set({ settings: { ...t.store.get().settings, gestures: { bump: 'panic', shake: 'scene.next' } } });
  assert.deepEqual(t.ctx.engines.gestures.map(), { bump: GESTURE_OFF, shake: 'scene.next' });
  assert.equal(await realRun('gestures.off', {}, { source: 'remote' }), true);
  assert.deepEqual(t.ctx.engines.gestures.map(), { bump: GESTURE_OFF, shake: GESTURE_OFF });
});

// ---- wiring (source checks) ------------------------------------------------------------------

test('wiring: engines before the bridge, the Remote button through the bridge, the stylesheet after look.css', () => {
  const idx = src('renderer/engines/index.js');
  const list = idx.slice(idx.indexOf('export const ENGINES'));
  assert.ok(list.indexOf('setlistEngine') > 0 && list.indexOf('setlistEngine') < list.indexOf('bridgeEngine'));
  assert.ok(list.indexOf('gesturesEngine') > 0 && list.indexOf('gesturesEngine') < list.indexOf('bridgeEngine'));
  assert.ok(list.indexOf('scenesEngine') < list.indexOf('setlistEngine'), 'after the scenes engine it uses');

  const bridge = src('renderer/engines/bridge.js');
  assert.match(bridge.match(/const REMOTE_BUTTONS = \[[^\]]*\]/)[0], /'scenes\.setlistNext'/);
  assert.match(bridge, /setlist: ctx\.engines\?\.setlist\?\.remoteInfo\?\.\(\) \|\| \{ n: 0 \}/);
  const remote = src('renderer/remote.js');
  assert.match(remote, /id: 'scenes\.setlistNext'/);
  assert.match(remote, /sb\.hidden = !has/);

  for (const page of ['renderer/index.html', 'renderer/remote.html']) {
    const html = src(page);
    assert.ok(html.indexOf('href="./scenes.css"') > html.indexOf('href="./look.css"'), `${page}: scenes.css after look.css`);
  }
  const settings = src('renderer/views/settings.js');
  assert.match(settings, /offs\.push\(mountGestureSettings\(el, ctx\)\)/);
});

test('safety: the new files never talk to the Orba, and the set list buttons are never greyed by app.js', () => {
  for (const f of ['renderer/engines/setlist.js', 'renderer/engines/gestures.js', 'renderer/views/scenes-setlist.js', 'renderer/views/scenes-gestures.js']) {
    const s = src(f);
    assert.doesNotMatch(s, /sendSysex|sendToPart|writeRegister|setRegister|device\.(send|write|set)|0xf0, 0x00/i, `${f} sends nothing`);
    assert.doesNotMatch(s, /['"]data-action['"]|dataset\.action\s*=/, `${f}: no data-action buttons (app.js would dim them)`);
  }
  const gestures = src('renderer/engines/gestures.js');
  assert.match(gestures, /actions\.run\(r\.run, \{\}, \{ source: 'midi' \}\)/, 'a gesture runs as an outside source, so the registry refuses asks-first actions too');
  const css = src('renderer/scenes.css');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /border-radius|box-shadow|text-shadow|purple|violet/i, 'square and flat');
});
