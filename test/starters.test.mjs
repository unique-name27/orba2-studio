// Starter sounds and the simulated file list (src/core/starters.js, redesign spec §5.4 and §5.6): the
// sound builder finds each starter's note and builds a Bass sound from it, sawWav moved there unchanged
// (the old view re-exports it), and each mock row gives what §5.6 says when it goes in through the
// engine's own drop. No Orba and no files: the engine runs with a fake device and host, and a stand-in
// decoder reads a WAV the way the window's decoder does (anything that is not one cannot be read).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STARTERS, starterWav, MOCK_LISTING, mockBytes, sawWav } from '../src/core/starters.js';
import {
  analyzeSource, buildBassSound, wavBytesToFloat, checkStem, checkPresetAgainstTemplate, noteName, newUuid,
  STEM_MAX, MIN_COUNT, MAX_COUNT,
} from '../src/core/soundbuild.js';
import { checkWavCanonical } from '../src/core/install.js';
import { wavSeconds, TOO_LONG } from '../src/renderer/audio.js';

const E = await import('../src/renderer/engines/addsound.js');
const V = await import('../src/renderer/views/addsound.js');
const { createStore } = await import('../src/renderer/store.js');
const { createActions } = await import('../src/renderer/actions.js');

const NOW = new Date(2026, 10, 29, 12, 34);
function seededUuid(seed = 1) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) & 0xff; };
  return () => newUuid(Uint8Array.from({ length: 16 }, next));
}
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
/** The 55 Hz test sound the Orba proved (2 s of a decaying sawtooth, mono 48 kHz), as float samples. It was the
 *  engine's test tone until P1 (4.9) took the setup out; the layout it proved is the one Saw bass A1 keeps. */
function sawFloats(hz = 55, seconds = 2, rate = 48000) {
  const n = Math.round(seconds * rate), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (2 * ((i * hz / rate) % 1) - 1) * Math.exp(-1.5 * i / rate) * 0.8;
  return out;
}

test('starters: four sounds, unique ids and valid stems of at most 9 characters, each name says its note, canonical WAVs, the same bytes every call', () => {
  assert.ok(Object.isFrozen(STARTERS));
  assert.deepEqual(STARTERS.map(s => s.id), ['saw', 'deep', 'square', 'pluck']);
  assert.deepEqual(STARTERS.map(s => s.midi), [33, 28, 36, 40]);
  assert.equal(new Set(STARTERS.map(s => s.stem.toLowerCase())).size, STARTERS.length, 'stems differ');
  for (const s of STARTERS) {
    assert.ok(Object.isFrozen(s), s.id);
    assert.equal(checkStem(s.stem), s.stem);
    assert.ok(s.stem.length <= STEM_MAX, s.stem);
    assert.ok(s.name.endsWith(` ${noteName(s.midi)}`), `${s.name} names ${noteName(s.midi)}`);
    const b = starterWav(s.id);
    assert.ok(b instanceof Uint8Array, s.id);
    assert.equal(checkWavCanonical(b, `${s.stem}.wav`), true);
    assert.equal(b.length, 44 + 2 * Math.round(s.seconds * 48000), s.id);
    assert.equal(wavSeconds(b), s.seconds, s.id);
    const again = starterWav(s.id);
    assert.notEqual(again, b, 'a new array each call');
    assert.deepEqual(again, b, `${s.id}: the same bytes every call`);
  }
  assert.throws(() => starterWav('nope'), { message: 'This starter sound is not offered here.' });
});

test('starters round 3: the first starter (Enter on the file list) has the 9 sound files the 55 Hz test sound proved on the Orba', () => {
  const count = s => analyzeSource(wavBytesToFloat(starterWav(s.id))).count;
  const tone = analyzeSource(sawFloats()).count;   // the 55 Hz test sound (mono 48 kHz samples)
  assert.equal(Object.hasOwn(E, 'makeTestTone'), false, 'P1 (4.9): the engine makes no test tone any more');
  assert.equal(tone, 9);
  assert.equal(count(STARTERS[0]), tone, `${STARTERS[0].id}: the same layout as the test tone`);
  assert.equal(STARTERS[0].name, 'Saw bass A1');
  assert.deepEqual(STARTERS.map(count), [9, 10, 9, 9], 'Deep sub E1 is the one 10-file starter, never first');
});

test('starters: the sound builder finds each starter\'s note (never an octave high) and builds a Bass sound from it that passes its own checks', () => {
  for (const s of STARTERS) {
    const a = analyzeSource(wavBytesToFloat(starterWav(s.id)));
    assert.deepEqual(a.problems, [], s.id);
    assert.equal(a.rootNote, s.midi, `${s.id}: ${a.noteName} (${a.f0} Hz)`);
    assert.equal(a.noteName, noteName(s.midi));
    assert.ok(Math.abs(a.f0 / (440 * 2 ** ((s.midi - 69) / 12)) - 1) < 0.01, `${s.id}: ${a.f0} Hz`);
    assert.ok(a.detected.periodicity > 0.9, `${s.id}: periodicity ${a.detected.periodicity}`);
    assert.ok(a.count >= MIN_COUNT && a.count <= MAX_COUNT, `${s.id}: ${a.count} samples`);
    const built = buildBassSound(a, { name: s.stem, now: NOW, uuid: seededUuid(s.midi) });
    assert.equal(built.T0, s.midi, s.id);
    assert.equal(built.stem, s.stem);
    assert.equal(built.count, a.count);
    assert.equal(checkPresetAgainstTemplate(built.presetBytes, { presetName: built.presetName }).T0, s.midi);
    for (const name of built.sampleNames) assert.equal(checkWavCanonical(built.samples.get(name), name), true, name);
  }
});

test('sawWav moved to core/starters.js unchanged: the old view re-exports the same function, it is the 55 Hz test sound in 16 bits, and the saw starter is it', () => {
  assert.equal(V.sawWav, sawWav, 'the view re-exports the one in core/starters.js');
  const w = sawWav(55, 2);
  assert.equal(w.length, 44 + 2 * 96000);
  assert.equal(checkWavCanonical(w, 'Saw.wav'), true);
  const back = wavBytesToFloat(w), tone = sawFloats();
  assert.equal(back.length, tone.length);
  let worst = 0;
  for (let i = 0; i < tone.length; i++) worst = Math.max(worst, Math.abs(back[i] - tone[i] * 32767 / 32768));
  assert.ok(worst <= 1 / 32768 + 1e-9, `within 1 LSB of the test sound (worst ${worst})`);
  assert.deepEqual(starterWav('saw'), w);
  assert.equal(wavSeconds(sawWav(55, 0.5)), 0.5);
});

// §5.6: filter, row name, where, ext, seconds, MB, day (month, date), and what pressing it gives.
const TABLE = [
  ['toadd', 'Sub bass E1', 'Sounds to add', 'wav', 2, '0.2 MB', [11, 28], { note: 28 }],
  ['downloads', 'Bass pluck A1', 'Downloads', 'wav', 1.5, '0.1 MB', [11, 30], { note: 33 }],
  ['downloads', 'Kick loop', 'Downloads', 'wav', 4, '0.4 MB', [11, 29], { error: 'No clear note was found in this sound.' }],
  ['documents', 'Voice memo', 'Documents › Sound Recordings', 'm4a', null, '0.3 MB', [11, 2], { error: 'This file could not be read as audio.' }],
  // J3: a compressed recording: the list cannot know its length (the real list reads only a WAV's header).
  ['documents', 'Long recording', 'Documents › Audacity', 'mp3', null, null, [11, 1], { error: TOO_LONG }],
  ['music', 'Low hum G1', 'Music', 'wav', 3, '0.3 MB', [10, 15], { note: 31 }],
];
const rowNamed = name => Object.values(MOCK_LISTING).flatMap(l => l.files).find(f => f.name === name);

test('mock listing: the folders and rows of §5.6 in the shape host.listAudio returns; each row\'s size and length match its bytes; the same bytes every call', () => {
  assert.ok(Object.isFrozen(MOCK_LISTING));
  assert.deepEqual(Object.keys(MOCK_LISTING), ['toadd', 'downloads', 'documents', 'music', 'desktop']);
  for (const [key, l] of Object.entries(MOCK_LISTING)) {
    assert.deepEqual(Object.keys(l), ['key', 'files', 'skippedBig', 'truncated'], key);
    assert.equal(l.key, key);
    assert.equal(l.skippedBig, 0);
    assert.equal(l.truncated, false);
    assert.ok(Object.isFrozen(l) && Object.isFrozen(l.files), key);
    assert.deepEqual(l.files.map(f => f.name), TABLE.filter(r => r[0] === key).map(r => r[1]), key);
  }
  assert.deepEqual(MOCK_LISTING.desktop.files, [], 'Desktop is the empty list');
  const all = Object.values(MOCK_LISTING).flatMap(l => l.files);
  assert.equal(new Set(all.map(f => f.token)).size, all.length, 'tokens differ');
  for (const [, name, where, ext, seconds, mb, [month, date]] of TABLE) {
    const f = rowNamed(name);
    assert.ok(Object.isFrozen(f), name);
    assert.deepEqual(Object.keys(f), ['token', 'name', 'where', 'size', 'mtimeMs', 'ext', 'seconds'], name);
    assert.equal(f.where, where, name);
    assert.equal(f.ext, ext, name);
    assert.equal(f.seconds, seconds, name);
    if (mb) assert.equal(E.mbText(f.size), mb, name);
    const d = new Date(f.mtimeMs);
    assert.deepEqual([d.getFullYear(), d.getMonth() + 1, d.getDate()], [2026, month, date], name);
    const b = mockBytes(f.token);
    assert.equal(b.length, f.size, `${name}: the listed size is the bytes' size`);
    assert.equal(wavSeconds(b), name === 'Long recording' ? 720 : ext === 'wav' ? seconds : null, `${name}: the listed length is the header's`);
    assert.ok(b.length <= E.MAX_FILE_BYTES, name);
    assert.deepEqual(mockBytes(f.token), b, `${name}: the same bytes every call`);
  }
  // J3: the long row's length is not listed (as the real list cannot know it for a compressed file); reading it finds 12 minutes.
  assert.equal(rowNamed('Long recording').seconds, null);
  assert.ok(wavSeconds(mockBytes(rowNamed('Long recording').token)) > E.MAX_WAV_SECONDS, 'over the limit once it is read');
  // The voice memo is not audio in any form a decoder knows.
  const memo = mockBytes(rowNamed('Voice memo').token), ascii = o => String.fromCharCode(...memo.subarray(o, o + 4));
  assert.ok(!['RIFF', 'ID3\u0003', 'fLaC', 'OggS'].includes(ascii(0)) && ascii(4) !== 'ftyp' && !(memo[0] === 0xff && (memo[1] & 0xe0) === 0xe0));
  assert.ok(memo.every(c => c === 10 || (c >= 32 && c < 127)), 'plain text');
  assert.throws(() => mockBytes('nope'), { message: 'This file is no longer in the list. Press its folder again.' });
  assert.throws(() => mockBytes('toString'), { message: 'This file is no longer in the list. Press its folder again.' });
});

// The engine with a fake device and host (nothing is sent or saved), and a decoder that reads a
// canonical WAV as the window's decoder does and refuses anything else.
async function dropHarness() {
  const origLog = console.log;
  console.log = (...a) => { if (a[0] !== '[addsound]') origLog(...a); };
  const store = createStore({ device: { status: 'ready', mode: 'control', modeReason: '', state: { battery: 90, bassName: 'Epic', key: 24 } }, looper: { phase: 'idle' } });
  const subs = new Map();
  const dev = {
    status: 'ready', mode: 'control', modeReason: '', held: null,
    on(ev, fn) { if (!subs.has(ev)) subs.set(ev, new Set()); subs.get(ev).add(fn); return () => subs.get(ev).delete(fn); },
    async holdForFiles() { throw new Error('no Orba in this test'); },
    noteBassLoaded() {}, noteTransferStopped() {},
  };
  const statuses = [];
  const actions = createActions({ onStatus: t => statuses.push({ t }), onError: t => statuses.push({ t, level: 'error' }), burstMs: () => 0 });
  const ui = { status: (t, level = 'info') => statuses.push({ t, level }), confirm: async () => false, h: (tag, props, ...kids) => ({ tag, props, kids }), pushEscape: () => () => {} };
  const host = {
    connectCheck: async () => null,
    data: { write: async () => {} },
    transferState: { get: async () => null, set: async () => {}, clear: async () => {} },
    sounds: { list: async () => [], save: async () => { throw new Error('nothing is saved in this test'); }, read: async () => null, update: async () => {}, trash: async () => {}, openFolder: async () => {} },
    setBusy: async () => {}, keepAwake: async () => {}, setPendingBass: async () => {},
  };
  const ctx = { store, device: dev, actions, ui, host, engines: {}, flags: { mock: true }, allowedFiles: new Set() };
  actions.setContext(ctx);
  let api;
  try { api = await E.default.install(ctx); } catch (e) { console.log = origLog; throw e; }
  ctx.engines.addsound = api;
  await tick();
  let decodes = 0;
  const had = Object.hasOwn(globalThis, 'OfflineAudioContext'), prev = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData(buf) {
      decodes++;
      const f = wavBytesToFloat(new Uint8Array(buf));
      return { numberOfChannels: 1, length: f.length, getChannelData: () => f };
    }
  };
  const A = () => store.get().addSound;
  return {
    A, statuses, get decodes() { return decodes; },
    drop: async (name, bytes, size = bytes.length) => { await actions.run('addsound.drop', { name, size, bytes }, { source: 'click' }); return A().draft; },
    done() { console.log = origLog; if (had) globalThis.OfflineAudioContext = prev; else delete globalThis.OfflineAudioContext; },
  };
}

test('pressing a mock row gives what §5.6 says, through the engine\'s own drop: three ready drafts with their notes, and the three problems', async () => {
  const h = await dropHarness();
  try {
    for (const [, name, , ext, , , , want] of TABLE) {
      const f = rowNamed(name), before = h.decodes;
      const d = await h.drop(`${f.name}.${f.ext}`, mockBytes(f.token), f.size);
      if (want.note != null) {
        assert.equal(d.phase, 'ready', `${name}: ${d.error || ''}`);
        assert.equal(d.error, null);
        assert.equal(d.analysis.rootNote, want.note, `${name}: ${d.analysis.noteName}`);
        assert.ok(name.endsWith(` ${noteName(want.note)}`), `${name} names its note`);
      } else {
        assert.equal(d.phase, 'error', name);
        assert.equal(d.error, want.error, name);
        assert.equal(h.statuses.at(-1)?.t, want.error, `${name}: the status says the problem`);
        assert.equal(h.statuses.at(-1)?.level, 'warn');
      }
      if (want.error === TOO_LONG) assert.equal(h.decodes, before, `${name}: refused from its header, never decoded`);
      else assert.equal(h.decodes, before + 1, name);
      assert.equal(ext, f.ext);
    }
  } finally { h.done(); }
});

test('each starter goes in through the engine\'s drop as a ready draft with its note, named after its stem', async () => {
  const h = await dropHarness();
  try {
    for (const s of STARTERS) {
      const d = await h.drop(`${s.stem}.wav`, starterWav(s.id));
      assert.equal(d.phase, 'ready', `${s.id}: ${d.error || ''}`);
      assert.equal(d.analysis.rootNote, s.midi, s.id);
      assert.equal(d.nameStem, s.stem, `${s.id}: the default name is the stem`);
      assert.equal(d.source.seconds, s.seconds, s.id);
    }
  } finally { h.done(); }
});
