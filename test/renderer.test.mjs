// Unit tests for renderer pieces that run without a DOM: the keyboard layer under a confirm
// dialog, the scenes engine's undo tempo, and the Diagnostics report / value labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
