// Unit tests for renderer pieces that run without a DOM: the keyboard layer under a confirm
// dialog, the scenes engine's undo tempo, the Diagnostics report / value labels, and the Sounds
// page's two modes (soundsmode.js, P2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pushEscape, hasModal } from '../src/renderer/escape.js';
import { MockTransport } from '../src/core/mock.js';
import { OrbaDevice } from '../src/core/device.js';
import { buildReport } from '../src/renderer/views/diagnostics.js';
import { fmtValue } from '../src/renderer/views/settings.js';
import scenesEngine from '../src/renderer/engines/scenes.js';

test('with a confirm dialog open only Panic runs from the keyboard; Space is left to the dialog', async () => {
  const listeners = [];
  const had = Object.hasOwn(globalThis, 'window'), prev = globalThis.window;
  globalThis.window = { addEventListener: (_t, fn) => listeners.push(fn), removeEventListener() {} };
  try {
    const { createInput, DEFAULT_KEYS } = await import('../src/renderer/input.js');
    const ran = [];
    const input = createInput({ actions: { run: id => { ran.push(id); return Promise.resolve(true); } }, getKeymap: () => DEFAULT_KEYS });
    const key = (code, extra = {}) => {
      const e = { code, repeat: false, ctrlKey: false, altKey: false, shiftKey: false, target: { tagName: 'BUTTON', dataset: {} }, prevented: false, preventDefault() { this.prevented = true; }, ...extra };
      for (const fn of listeners) fn(e);
      return e;
    };
    const offPlain = pushEscape(() => {});           // a replay or check running: keys still work
    assert.equal(hasModal(), false);
    key('KeyU');
    assert.deepEqual(ran, ['undo']);
    ran.length = 0;

    const off = pushEscape(() => {}, { modal: true });
    assert.equal(hasModal(), true);
    assert.equal(key('Space').prevented, false, 'Space presses the focused dialog button');
    key('Digit1'); key('KeyU'); key('Equal'); key('Digit2', { altKey: true });
    assert.deepEqual(ran, [], 'no shortcut runs under the dialog');
    assert.equal(key('KeyX').prevented, true);
    assert.deepEqual(ran, ['panic']);
    off(); offPlain();
    assert.equal(hasModal(), false);
    key('Space');
    assert.deepEqual(ran, ['panic', 'looper.recordToggle']);
    input.dispose();
  } finally {
    if (had) globalThis.window = prev; else delete globalThis.window;
  }
});

test('Undo recall puts back the saved tempo as it was, even outside 50-200 BPM', async () => {
  const pre = { sceneName: 'Night Drive', savedAt: '2026-11-29T10:00:00.000Z', state: { tempo: 21000 }, presets: {}, presetNames: {}, root: 0, scale: 0, tempo: 21000 };
  const files = { 'undo-recall.json': JSON.stringify({ version: 1, stack: [pre] }) };
  const applied = [];
  const device = {
    status: 'ready', state: { tempo: 12000, key: 24, scale: 0 }, snapshot: () => ({}),
    applySnapshot: async s => { applied.push(s); }, selectPreset: async () => {}, set: async () => {}, setKeyScale: async () => {},
  };
  let st = { library: { presets: [], songs: [] }, settings: {}, device: { state: device.state } };
  const store = { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} };
  const defs = {};
  const ctx = {
    store, device, actions: { define: d => { defs[d.id] = d; }, get: id => defs[id] },
    host: { data: { read: async (_a, n) => files[n] ?? null, write: async (_a, n, t) => { files[n] = t; } } },
    ui: { status() {} }, settings: { get: () => ({}), save() {} }, allowedFiles: new Set(), allowedByPart: {},
  };
  const api = await scenesEngine.install(ctx);
  const preview = api.undoPreview();
  assert.ok(preview.lines.some(l => l.label === 'Tempo' && l.to === '210 BPM'), JSON.stringify(preview.lines));
  assert.equal(await api.undoRecall(), true);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].tempo, 21000);
});

test('Diagnostics marks a port map made on the other port layout; usbPortLayout is shown raw', async () => {
  const multiRecord = { checkedAt: '2026-11-28T10:00:00.000Z', heard: ['chord', 'lead', 'bass', 'drum'], ok: true, order: ['chord', 'lead', 'bass', 'drum'], inferred: null };
  const singleRecord = { checkedAt: '2026-11-29T10:00:00.000Z', heard: ['lead', 'chord', 'bass', 'nothing'], layout: 'single', ok: true, routing: 'channel' };
  const report = (layout, portMap) => {
    const dev = new OrbaDevice(new MockTransport({ layout }));
    dev.state = { usbPortLayout: 0 };
    return buildReport({ device: dev, store: { get: () => ({ settings: { portMap }, library: {} }) }, host: null, flags: {} });
  };
  const OTHER = '[made on the other port layout, not used now]';
  assert.ok((await report('single', multiRecord)).includes(`order chord, lead, bass, drum ${OTHER}`));
  assert.ok(!(await report('multi', multiRecord)).includes(OTHER));
  assert.ok((await report('multi', singleRecord)).includes(OTHER));
  assert.ok(!(await report('single', singleRecord)).includes(OTHER));
  assert.match(await report('single', null), /usbPortLayout: 0 \(Raw 0 \(see Port layout for what Windows shows\)\) · live port layout: single/);
  assert.equal(fmtValue('usbPortLayout', 1), 'Raw 1 (merged, per spec)');
  assert.ok(!/Four ports/.test(fmtValue('usbPortLayout', 0)));
});

// ---- P2 (SPEC 3.1, E4): the Sounds page's two modes ---------------------------------------------------
const { SOUNDS_MODES, soundsModeOf, childFor, startUi, withSoundsMode, soundsSwitch } = await import('../src/renderer/soundsmode.js');
const { createStore } = await import('../src/renderer/store.js');
const src = p => readFileSync(new URL(`../src/renderer/${p}`, import.meta.url), 'utf8');

test('P2 E4: one child per mode: the frame for mine, the grid for all; a second sync of the same mode mounts nothing', () => {
  assert.deepEqual(SOUNDS_MODES, ['all', 'mine']);
  assert.equal(childFor('mine'), 'frame');
  assert.equal(childFor('all'), 'grid');
  assert.equal(childFor(undefined), 'grid');
  assert.equal(soundsModeOf({ ui: { view: 'sounds', soundsMode: 'mine' } }), 'mine');
  assert.equal(soundsModeOf({ ui: { view: 'sounds' } }), 'all');
  assert.equal(soundsModeOf({ ui: { soundsMode: 'odd' } }), 'all');
  assert.equal(soundsModeOf(null), 'all');
  const log = [];
  const kid = name => ({ mount: () => log.push(`mount ${name}`), unmount: () => log.push(`unmount ${name}`) });
  const sw = soundsSwitch({ children: { grid: kid('grid'), frame: kid('frame') }, empty: () => log.push('empty') });
  assert.equal(sw.child, null);
  assert.equal(sw.sync('all'), true);
  assert.deepEqual(log, ['empty', 'mount grid']);
  assert.equal(sw.sync('all'), false, 'the same mode: nothing');
  assert.equal(sw.sync('mine'), true);
  assert.deepEqual(log, ['empty', 'mount grid', 'unmount grid', 'empty', 'mount frame'], 'the old child goes first, then the element is emptied');
  assert.equal(sw.child, 'frame');
  sw.stop();
  assert.equal(sw.child, null);
  assert.equal(log.at(-1), 'unmount frame');
  sw.stop();
  assert.equal(log.filter(x => x === 'unmount frame').length, 1, 'stopped once');
  // A child whose unmount throws: the next one still mounts.
  const errs = [], prev = console.error;
  console.error = e => errs.push(e);
  try {
    const sw2 = soundsSwitch({ children: { grid: { mount() {}, unmount() { throw new Error('boom'); } }, frame: kid('frame2') } });
    sw2.sync('all');
    sw2.sync('mine');
    assert.equal(sw2.child, 'frame');
    assert.equal(errs.length, 1);
  } finally { console.error = prev; }
});

test('P2 E4: the mode lives in the store, so a remount of the Sounds page (or leaving it) keeps My sounds', async () => {
  const flush = () => new Promise(r => setTimeout(r, 0));   // the store tells its subscribers in a microtask
  const store = createStore({ ui: { view: 'sounds', soundsMode: 'all' } });
  const log = [];
  const kid = name => ({ mount: () => log.push(name), unmount() {} });
  // As views/sounds.js: sync at mount and on every ui change; stop at unmount.
  const mount = () => {
    const sw = soundsSwitch({ children: { grid: kid('grid'), frame: kid('frame') } });
    sw.sync(soundsModeOf(store.get()));
    const off = store.subscribe(s => { sw.sync(soundsModeOf(s)); }, ['ui']);
    return () => { off(); sw.stop(); };
  };
  let unmount = mount();
  assert.deepEqual(log, ['grid']);
  // ctx.showSounds('mine'): the ui gets the mode; the view swaps its child without a remount.
  store.set({ ui: withSoundsMode(store.get().ui, 'mine') });
  await flush();
  assert.deepEqual(log, ['grid', 'frame']);
  unmount();
  store.set({ ui: { ...store.get().ui, view: 'mix' } });
  await flush();
  assert.deepEqual(log, ['grid', 'frame'], 'unmounted: no sync');
  store.set({ ui: { ...store.get().ui, view: 'sounds' } });
  await flush();
  unmount = mount();
  assert.deepEqual(log, ['grid', 'frame', 'frame'], 'back on the Sounds page: still My sounds');
  store.set({ ui: withSoundsMode(store.get().ui, 'all') });
  await flush();
  assert.deepEqual(log, ['grid', 'frame', 'frame', 'grid']);
  unmount();
  assert.deepEqual(withSoundsMode({ view: 'sounds', other: 1 }, 'mine'), { view: 'sounds', other: 1, soundsMode: 'mine' });
  assert.deepEqual(withSoundsMode(null, 'odd'), { soundsMode: 'all' });
  // views/sounds.js does exactly this, with the grid and the frame as its children.
  const view = src('views/sounds.js');
  assert.match(view, /sw\.sync\(soundsModeOf\(store\.get\(\)\)\);/);
  assert.match(view, /pageOffs\.push\(store\.subscribe\(s => \{ sw\.sync\(soundsModeOf\(s\)\); \}, \['ui'\]\)\);/);
  assert.match(view, /grid: \{ mount: \(\) => \{[^}]*mountGrid\(el, ctx\); \}, unmount: unmountGrid \}/);
  assert.match(view, /frame: \{ mount: \(\) => \{[^}]*mountMySounds\(el, ctx\); \}, unmount: unmountMySounds \}/);
});

test('P2 3.1: the start mode: --view=mysounds or --view=addsound or a saved Add sound screen opens My sounds; a flag wins over the saved view', () => {
  assert.deepEqual(startUi(undefined, undefined), { view: 'now', soundsMode: 'all' });
  assert.deepEqual(startUi('mysounds', 'mix'), { view: 'sounds', soundsMode: 'mine' });
  assert.deepEqual(startUi('addsound', undefined), { view: 'sounds', soundsMode: 'mine' });
  assert.deepEqual(startUi(undefined, 'addsound'), { view: 'sounds', soundsMode: 'mine' });
  assert.deepEqual(startUi('mix', 'addsound'), { view: 'mix', soundsMode: 'all' });
  assert.deepEqual(startUi(undefined, 'sounds'), { view: 'sounds', soundsMode: 'all' }, 'the Sounds page opens on the grid');
  assert.deepEqual(startUi('sounds', undefined), { view: 'sounds', soundsMode: 'all' });
  // P3 (SPEC 7 item 1): a saved Add sound screen is migrated to lastView 'sounds' with the start mode 'mine' (this
  // start only); a flag still wins, and without the start mode the saved Sounds page opens on the grid.
  assert.deepEqual(startUi(undefined, 'sounds', 'mine'), { view: 'sounds', soundsMode: 'mine' });
  assert.deepEqual(startUi(undefined, 'sounds', null), { view: 'sounds', soundsMode: 'all' });
  assert.deepEqual(startUi('sounds', 'sounds', 'mine'), { view: 'sounds', soundsMode: 'all' }, '--view=sounds is the grid');
  assert.deepEqual(startUi('mix', 'sounds', 'mine'), { view: 'mix', soundsMode: 'all' });
  assert.deepEqual(startUi(undefined, 'mix', 'mine'), { view: 'mix', soundsMode: 'all' }, 'the start mode is for the Sounds page only');
  // app.js starts with it, and ctx.showSounds sets the mode, then shows the Sounds page if it is not up.
  const app = src('app.js');
  assert.match(app, /ui: startUi\(flags\.view, savedSettings\.lastView, uiMigration\.startMode\),/);
  // migrateUi runs on the settings as read, before anything reads them; its patch is saved once, on real runs only.
  assert.match(app, /^const uiMigration = migrateUi\(await host\.getSettings\(\)\);\nconst savedSettings = uiMigration\.settings;$/m);
  assert.equal(app.match(/host\.getSettings\(\)/g)?.length, 1, 'the settings are read once');
  assert.match(app, /^if \(uiMigration\.patch && !flags\.mock\) saveSettings\(uiMigration\.patch\);$/m);
  assert.ok(app.indexOf('if (uiMigration.patch') > app.indexOf('function saveSettings('), 'after saveSettings is defined');
  assert.match(app, /function showSounds\(mode\) \{\n  store\.set\(\{ ui: withSoundsMode\(store\.get\(\)\.ui, mode\) \}\);\n  if \(store\.get\(\)\.ui\.view !== 'sounds' \|\| current\?\.id !== 'sounds'\) showView\('sounds'\);\n\}/);
  assert.match(app, /ctx\.showSounds = showSounds;/);
});

test('P2 3.1: key A is My sounds (sounds.mine); All sounds (sounds.all) has no key; My sounds is no screen of its own', async () => {
  const app = src('app.js');
  assert.match(app, /def\(\{ id: 'sounds\.mine', label: 'My sounds', group: 'Screens', burstMs: 150, run: \(\) => showSounds\('mine'\) \}\);/);
  assert.match(app, /def\(\{ id: 'sounds\.all', label: 'All sounds', group: 'Screens', burstMs: 150, noKey: true, run: \(\) => showSounds\('all'\) \}\);/);
  const index = src('views/index.js');
  assert.doesNotMatch(index, /addsound/);
  // Merged 2026-12-08 (review fix): the first nine screens keep their v0.10 order, so Alt+1..9 open what they did;
  // the feature screens are appended (Pads Alt+0, Songs G, Practice E, Drum kit D). My sounds is still no screen of its own.
  assert.match(index, /export const VIEWS = \[nowView, soundsView, mixView, looperView, captureView, scenesView, liveView, settingsView, diagnosticsView,\s*padsView, songsView, practiceView, drumkitView\];/);
  const listeners = [];
  const had = Object.hasOwn(globalThis, 'window'), prev = globalThis.window;
  globalThis.window = { addEventListener: (_t, fn) => listeners.push(fn), removeEventListener() {} };
  try {
    const { createInput, DEFAULT_KEYS } = await import('../src/renderer/input.js');
    assert.equal(DEFAULT_KEYS['sounds.mine'], 'KeyA');
    assert.equal(DEFAULT_KEYS['view.addsound'], undefined);
    assert.equal(DEFAULT_KEYS['sounds.all'], undefined);
    const ran = [];
    const input = createInput({ actions: { run: id => { ran.push(id); return Promise.resolve(true); } }, getKeymap: () => DEFAULT_KEYS });
    for (const fn of listeners) fn({ code: 'KeyA', repeat: false, ctrlKey: false, altKey: false, shiftKey: false, target: { tagName: 'BUTTON', dataset: {} }, preventDefault() {} });
    assert.deepEqual(ran, ['sounds.mine']);
    assert.equal(DEFAULT_KEYS['view.practice'], 'KeyE');
    assert.ok(!Object.entries(DEFAULT_KEYS).some(([id, k]) => id !== 'view.practice' && [].concat(k).includes('KeyE')), 'E is used once');
    // A Num digit key with Num Lock off is Home, End, Page Down or an arrow for Windows: it never runs an action.
    ran.length = 0;
    const map = { ...DEFAULT_KEYS, 'pads.hit7': ['Numpad7'] };
    const input2 = createInput({ actions: { run: id => { ran.push(id); return Promise.resolve(true); } }, getKeymap: () => map });
    const ev = (code, key) => ({ code, key, repeat: false, ctrlKey: false, altKey: false, shiftKey: false, target: { tagName: 'BUTTON', dataset: {} }, preventDefault() {} });
    for (const fn of listeners) fn(ev('Numpad7', 'Home'));
    assert.deepEqual(ran.filter(x => x === 'pads.hit7'), [], 'Num Lock off: nothing');
    for (const fn of listeners) fn(ev('Numpad7', '7'));
    assert.ok(ran.includes('pads.hit7'), 'Num Lock on: the pad');
    input2.dispose();
    input.dispose();
  } finally {
    if (had) globalThis.window = prev; else delete globalThis.window;
  }
});

// ---- P4b2b (P4B-PLAN 2.13, 2.14, 2.15; SPEC 6.5 D11): the close while removing, source checks (the behaviour is in
// reports.test.mjs M1-M8, where the stand-in electron is; plan open question 6). -----------------------------------
const mainSrc = () => readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
const codeOnly = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('P4b2b main.js: main defers a close only for the busy kind removing (twice: the close and will-prevent-unload); BUSY_KINDS, the 30 s, one app:stopRemove; SPEC 6.5’s words', () => {
  const main = mainSrc(), code = codeOnly(main);
  assert.equal(code.split("busyKind === 'removing'").length - 1, 2, "busyKind === 'removing' exactly twice");
  const close = /\n {2}win\.on\('close', e => \{\n([\s\S]*?)\n {2}\}\);\n/.exec(main)[1];
  assert.ok(close.includes("    if (busyKind === 'removing') { e.preventDefault(); startRemoveClose('close'); return; }"), 'the close: called off, then the remove question');
  const wpu = /\n {2}win\.webContents\.on\('will-prevent-unload', e => \{\n([\s\S]*?)\n {2}\}\);\n/.exec(main)[1];
  assert.ok(wpu.includes("    if (!closeConfirmed && (busyKind === 'removing' || removeClose)) { startRemoveClose('reload'); return; }"), 'will-prevent-unload: the page stays (no preventDefault)');
  assert.ok(wpu.indexOf("startRemoveClose('reload')") < wpu.indexOf('askCloseAnyway()'), 'before today’s question');
  assert.ok(main.includes("\nconst BUSY_KINDS = Object.freeze(['removing']);\n"));
  assert.ok(main.includes('\nconst REMOVE_CLOSE_MS = 30000;\n'));
  assert.equal(code.split('REMOVE_CLOSE_MS').length - 1, 2, 'the 30 s is set once and used once');
  assert.ok(main.includes("removeClose = { action, timer: setTimeout(() => endRemoveClose('timeout'), REMOVE_CLOSE_MS) };"));
  assert.equal(code.split("'app:stopRemove'").length - 1, 1, 'app:stopRemove in one place');
  assert.ok(code.includes("win.webContents.send('app:stopRemove');"));
  assert.ok(code.indexOf('if (!askCloseRemove()) return;') < code.indexOf("win.webContents.send('app:stopRemove');"), 'sent only after Close anyway');
  assert.ok(code.indexOf('if (removeClose) return;') < code.indexOf('if (!askCloseRemove()) return;'), 'asked once');
  // SPEC 6.5 D11, as written: the title, the text and the two buttons; Keep it open is the default (Enter and Esc).
  assert.ok(main.includes('const REMOVE_QUESTION = t => `Close the app while it removes ${t}?`;'));
  assert.ok(main.includes("const REMOVE_DETAIL = 'The app stops after the file it is deleting now. Some files may stay on your Orba. The next start offers to check them.';"));
  assert.ok(main.includes("buttons: ['Keep it open', 'Close anyway'], defaultId: 0, cancelId: 0, noLink: true,"));
  assert.ok(main.includes("ipcMain.handle('app:closeReady', mainOnly(() => endRemoveClose('ready')));"));
  // clearBusy (a crashed or reloaded page, a closed window) ends a close that waits, with its timer.
  assert.ok(main.includes('  if (removeClose) { clearTimeout(removeClose.timer); removeClose = null; }\n}'));
  // The plain-words rules hold for the words added here.
  const words = main.match(/^const REMOVE_(QUESTION|DETAIL) = [^\n]*$/gm);
  assert.equal(words.length, 2);
  for (const w of ['preset', 'sample', 'rung', 'latch', 'transcript']) assert.doesNotMatch(words.join('\n'), new RegExp(w, 'i'), w);
});

test('P4b2b app.js: UNLOAD_GUARDED has removing, and a remove writing its start records (removeStarting) counts as removing', () => {
  const app = src('app.js'), code = codeOnly(app);
  assert.ok(code.includes("const UNLOAD_GUARDED = new Set(['sending', 'loading', 'checking', 'listing', 'removing']);"));
  const m = /\nconst unloadPhase = (as => \([^\n]*\));\n/.exec(code);
  assert.ok(m, 'unloadPhase is one arrow function');
  const unloadPhase = new Function(`return ${m[1]};`)();
  const guarded = new Set(['sending', 'loading', 'checking', 'listing', 'removing']);
  for (const [as, want] of [[{ removeStarting: true, job: { phase: 'idle' } }, 'removing'], [{ removeStarting: true }, 'removing'], [{ job: { phase: 'removing' } }, 'removing'],
    [{ job: { phase: 'sending' }, removeStarting: false }, 'sending'], [{ job: { phase: 'idle' } }, 'idle'], [{ removeStarting: 'yes', job: { phase: 'idle' } }, 'idle'], [undefined, undefined], [null, undefined]]) {
    assert.equal(unloadPhase(as), want, JSON.stringify(as));
  }
  assert.equal(guarded.has(unloadPhase({ removeStarting: true, job: { phase: 'idle' } })), true);
  const bu = code.slice(code.indexOf("window.addEventListener('beforeunload'"));
  assert.match(bu.slice(0, 200), /^window\.addEventListener\('beforeunload', e => \{\n {2}const jp = unloadPhase\(store\.get\(\)\.addSound\);\n {2}if \(UNLOAD_GUARDED\.has\(jp\)\) \{ e\.preventDefault\(\); e\.returnValue = ''; \}/);
  assert.equal(code.split('unloadPhase(').length - 1, 1, 'used once, in beforeunload');
});

test('P5: window.__orba only on a simulated run; while a sound is removed the app says it goes on and cannot be stopped', async () => {
  // app.js (P5, left open by P4b2a): the debugging handle exists only with --mock, never with a real Orba.
  const app = readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const lines = app.split('\n').filter(l => /window\.__orba/.test(l));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /^if \(flags\.mock\) window\.__orba = ctx;/);
  // The words shown and said while a remove runs (the close question itself is main.js's, P4b2b): it goes on, and
  // a remove cannot be stopped part way, also by Esc; the RUN screen says the same.
  const E = await import('../src/renderer/engines/addsound.js');
  const M = await import('../src/renderer/views/mysounds-model.js');
  const job = { phase: 'removing', kind: 'remove', current: { id: 'x', title: 'Bass1' } };
  assert.equal(E.jobGoesOn(job), 'Removing Bass1 goes on.');
  assert.equal(E.busyEscText(job), 'A remove cannot be stopped. Keep your Orba plugged in until it ends.');
  assert.match(M.REMOVE_RUN_TEXT, /A remove cannot be stopped part way\./);
  assert.equal(M.JOB_WORD.removing, 'remove');
  for (const t of [E.jobGoesOn(job), E.busyEscText(job), M.REMOVE_RUN_TEXT]) assert.doesNotMatch(t, /preset|sample|transcript/i, t);
});
