// Pads (the Orba's 8 Drum pads play sounds on this PC): the pure model, the engine with a fake device and a
// fake AudioContext, the main-process sample reader, the built-in sounds and the source wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import * as M from '../src/renderer/padsmodel.js';
import { BUILTIN, BUILTIN_IDS, BUILTIN_KIT, builtinSamples } from '../src/renderer/padsounds.js';
import padsEngine, { createPads, SIM_PORT, FILE_NOT_FOUND, AREA, SETS_FILE, MUTE_BODY } from '../src/renderer/engines/pads.js';
import { padsFor, livePadsFor, DEFAULT_TABLES, DRUM_ALT } from '../src/renderer/engines/notes.js';
import { Emitter } from '../src/core/transport.js';
import { writeSmf, msToTicks } from '../src/core/smf.js';
import { createActions } from '../src/renderer/actions.js';

const require = createRequire(import.meta.url);
const KIT = readFileSync(new URL('./fixtures/pads/Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset', import.meta.url), 'utf8');
const src = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

// ---- fakes ------------------------------------------------------------------------------------------
class Param {
  constructor(v) { this.value = v; this.calls = []; }
  setTargetAtTime(v, t, c) { this.calls.push(['target', v, t, c]); this.value = v; }
  cancelScheduledValues(t) { this.calls.push(['cancel', t]); }
  setValueAtTime(v) { this.value = v; }
}
class Node {
  constructor(ctx) { this.ctx = ctx; this.out = []; }
  connect(n) { this.out.push(n); return n; }
  disconnect() { this.out = []; }
}
class FakeAudio {
  constructor(opts) { this.opts = opts; this.currentTime = 0; this.state = 'running'; this.destination = new Node(this); this.sources = []; this.sampleRate = 48000; FakeAudio.last = this; }
  createGain() { const n = new Node(this); n.gain = new Param(1); return n; }
  createBiquadFilter() { const n = new Node(this); n.type = ''; n.frequency = new Param(350); n.Q = new Param(1); return n; }
  createBuffer(ch, len, rate) { const data = new Float32Array(len); return { length: len, sampleRate: rate, numberOfChannels: ch, getChannelData: () => data, copyToChannel(x) { data.set(x); } }; }
  createBufferSource() {
    const n = new Node(this);
    n.playbackRate = new Param(1); n.started = null; n.stopped = null; n.buffer = null;
    n.start = t => { n.started = t ?? this.currentTime; };
    n.stop = t => { n.stopped = t ?? this.currentTime; };
    this.sources.push(n);
    return n;
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
}
/** An offline context that really mixes: each started source's buffer times the gains on its way out. */
class FakeOffline extends FakeAudio {
  constructor(ch, frames, rate) { super(); this.frames = frames; this.rate = rate; FakeOffline.last = this; }
  async startRendering() {
    const out = new Float32Array(this.frames);
    for (const s of this.sources) {
      if (s.started == null || !s.buffer) continue;
      let g = 1, n = s.out[0];
      while (n && n !== this.destination) { g *= n.gain?.value ?? 1; n = n.out[0]; }
      const x = s.buffer.getChannelData(0), at = Math.round(s.started * this.rate);
      for (let i = 0; i < x.length && at + i < out.length; i++) out[at + i] += x[i] * g;
    }
    return { getChannelData: () => out };
  }
}
/** A 16-bit mono WAV -> its samples (what decodeToMono48k gives for one). */
const fakeDecode = async bytes => {
  const b = new Uint8Array(bytes);
  if (String.fromCharCode(...b.slice(0, 4)) !== 'RIFF') throw new Error('not audio');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), n = (b.length - 44) >> 1, mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = v.getInt16(44 + 2 * i, true) / 32767;
  return { mono, channels: 1, seconds: n / 48000 };
};
const tone = (n, a = 0.5) => M.wavBytes(Float32Array.from({ length: n }, (_, i) => a * Math.sin(i / 7)));
const fakeDevice = (state = {}) => { const d = new Emitter(); d.state = { midiMode: 0, activePart: 3, ...state }; d.t = { ports: { input: { id: 'orba-in' }, outputs: [{ id: 'orba-out' }] } }; return d; };
function fakeHost({ kit = KIT, factory = true, missing = [] } = {}) {
  const files = new Map(), saved = [];
  const host = {
    files, saved,
    data: {
      read: async (a, n) => files.get(`${a}/${n}`) ?? null,
      write: async (a, n, t) => { files.set(`${a}/${n}`, String(t)); return true; },
      list: async a => [...files.keys()].filter(k => k.startsWith(`${a}/`)).map(k => k.slice(a.length + 1)),
      remove: async (a, n) => files.delete(`${a}/${n}`),
    },
    readPreset: async (part, name) => (part === 'drum' && name === M.ORBA2DRUMS_FILE ? kit : null),
    pads: {
      listFactory: async () => (factory ? { files: M.kitPadSamples(KIT).map(s => ({ ...s, size: 1000 })), missing: false } : { files: [], missing: true }),
      readFactory: async (pool, sub, file) => (factory && !missing.includes(file) ? tone(480) : null),
    },
    sounds: {
      list: async () => [{ id: `Wobble_${'a'.repeat(32)}`, manifest: { title: 'Wobble bass' } }],
      read: async id => ({ manifest: { title: 'Wobble bass' }, samples: { [`Wobble1_${'b'.repeat(32)}.wav`]: tone(100), [`Wobble0_${'c'.repeat(32)}.wav`]: tone(240) } }),
    },
    listAudio: async key => ({ key, files: [{ token: 'tok1', name: 'My clap', ext: 'wav', where: 'Downloads', seconds: 0.5 }] }),
    openListedAudio: async token => (token === 'tok1' ? { name: 'My clap.wav', size: 100, bytes: tone(9600) } : { refused: { code: 'notListed', text: 'gone' } }),
    saveAuto: async o => { saved.push(o); return `C:\\Users\\x\\Documents\\Orba 2 Studio\\${o.subdir}\\${o.name}`; },
  };
  return host;
}
function settingsStore(init = {}) {
  let s = { padsOn: true, ...init };
  return { get: () => s, save: p => { s = { ...s, ...p }; } };
}
async function make(opts = {}) {
  const device = opts.device || fakeDevice(opts.state);
  const host = opts.host || fakeHost(opts.hostOpts);
  const settings = opts.settings || settingsStore(opts.settingsInit);
  const said = [];
  const api = createPads({ device, host, settings, say: (t, l) => said.push([t, l || 'info']), AudioCtx: FakeAudio, OfflineCtx: FakeOffline, decode: fakeDecode, timers: false, mock: opts.mock ?? false, capture: opts.capture || (() => null), now: () => Date.UTC(2026, 11, 8, 12, 0, 0), ...opts.extra });
  await api.started;
  return { api, device, host, settings, said };
}
const on = (d, note, vel = 64, ch = 9) => d.emit('midi', new Uint8Array([0x90 | ch, note, vel]), 0);
const off = (d, note, ch = 9) => d.emit('midi', new Uint8Array([0x80 | ch, note, 0]), 0);

// ---- the map ----------------------------------------------------------------------------------------
test('pad map: the factory notes 36,38,42,49,43,45,51,70 on the Drum channel; a wrong channel is no pad in per-part mode', () => {
  const m = M.defaultMap();
  assert.deepEqual(m.map(e => e.note), [36, 38, 42, 49, 43, 45, 51, 70]);
  assert.ok(m.every(e => e.ch === 9 && !e.learned));
  assert.equal(M.padForNote(m, 36, 9), 0);
  assert.equal(M.padForNote(m, 70, 9), 7);
  assert.equal(M.padForNote(m, 39, 9), -1, 'bump is no pad');
  assert.equal(M.padForNote(m, 36, 0), -1, 'Lead channel');
  assert.equal(M.padForNote(m, 36, null), 0, 'any channel');
  // MPE / single channel: every part moves off its channel, so a factory entry matches while Drum is active
  assert.equal(M.padForNote(m, 38, 0, { midiMode: 2, drumActive: true }), 1);
  assert.equal(M.padForNote(m, 38, 0, { midiMode: 2, drumActive: false }), -1);
  assert.equal(M.padForNote(m, 38, 3, { midiMode: 1, drumActive: true }), 1);
  // a learned entry: only its own note and channel
  const l = M.learnInto(m, 2, 40, 0);
  assert.equal(M.padForNote(l, 40, 0), 2);
  assert.equal(M.padForNote(l, 40, 9), -1);
  assert.equal(M.padForNote(l, 42, 9, { midiMode: 2, drumActive: true }), -1, 'the old note no longer plays pad 3');
  assert.ok(M.isDefaultMap(m) && !M.isDefaultMap(l));
});

test('learnInto: a note another pad had swaps with it (one tap never plays two pads); a bad saved map falls back per entry', () => {
  const m = M.learnInto(M.defaultMap(), 0, 38, 9);   // pad 1 takes pad 2's note
  assert.deepEqual(m[0], { note: 38, ch: 9, learned: true });
  assert.deepEqual(m[1], { note: 36, ch: 9, learned: true });
  assert.equal(M.padForNote(m, 38, 9), 0);
  assert.equal(M.padForNote(m, 36, 9), 1);
  assert.deepEqual(M.learnInto(M.defaultMap(), 9, 40, 9), M.defaultMap(), 'no pad 10');
  const c = M.cleanMap([{ note: 200, ch: 9 }, { note: 40, ch: 3, learned: true }, null]);
  assert.equal(c[0].note, 36);
  assert.deepEqual(c[1], { note: 40, ch: 3, learned: true });
  assert.equal(c.length, 8);
});

test('velocity: a gentle curve (the Orba hits soft): 1 is still heard, louder hits are louder, 127 is full', () => {
  const g = [1, 15, 35, 64, 92, 127].map(M.velocityGain);
  for (let i = 1; i < g.length; i++) assert.ok(g[i] > g[i - 1]);
  assert.ok(g[0] > 0.12 && g[0] < 0.2, String(g[0]));
  assert.ok(g[2] > 0.5, 'a typical soft hit (35) is over half');
  assert.equal(M.velocityGain(127), 1);
  assert.equal(M.velocityGain(500), 1);
  // gestures: rest values change nothing
  assert.equal(M.pressSwell(0), 1);
  assert.equal(M.radiateCutoff(0), 20000);
  assert.ok(M.radiateCutoff(127) < 400);
  assert.equal(M.bendRate(0), 1);
  assert.ok(Math.abs(M.bendRate(8191) - Math.pow(2, 2 / 12)) < 0.001);
});

// ---- the engine -------------------------------------------------------------------------------------
test('engine: an Orba Drum hit plays its pad on the PC with the velocity gain; Lead notes and an off switch play nothing', async () => {
  const { api, device } = await make();
  assert.ok(api.isReady());
  on(device, 38, 64);
  const ac = FakeAudio.last;
  assert.equal(ac.opts.latencyHint, 'interactive');
  assert.equal(ac.sources.length, 1);
  const s = ac.sources[0];
  assert.equal(s.out[0].gain.value, M.velocityGain(64));
  assert.equal(s.buffer.length, 480, 'pad 2: the snare file');
  on(device, 60, 100, 0);    // a Lead note
  on(device, 39, 100);       // bump
  assert.equal(ac.sources.length, 1);
  assert.equal(api.noteToPad(70, 9), 7);
  assert.equal(api.noteToPad(46, 9), -1);
  api.setOn(false);
  on(device, 36, 100);
  assert.equal(ac.sources.length, 1, 'PC pads off');
  assert.equal(api.hit(0, 100), true, 'a key or a click still plays');
  assert.equal(ac.sources.length, 2);
  assert.equal(api.hit(8, 100), false);
});

test('engine: with a kit made on My drum kit as the Drum sound, the Orba’s taps are read by its pad notes (48-60); a learned pad keeps its note', async () => {
  assert.deepEqual(M.withPadNotes(M.defaultMap(), [48, 50, 52, 53, 55, 57, 59, 60]).map(e => e.note), [48, 50, 52, 53, 55, 57, 59, 60]);
  assert.deepEqual(M.withPadNotes(M.defaultMap(), [1, 2]).map(e => e.note), [36, 38, 42, 49, 43, 45, 51, 70], 'not 8 notes: unchanged');
  const { api, device, settings } = await make({ state: { drumName: 'MyKit1' }, settingsInit: { drumKit: { kitNames: ['Party'] } } });
  assert.equal(api.noteToPad(48, 9), 0, 'the kit’s pad 1');
  assert.equal(api.noteToPad(60, 9), 7);
  assert.equal(api.noteToPad(36, 9), -1);
  assert.equal(api.pads()[0].map.note, 48, 'the screen shows the note it listens to');
  on(device, 50, 64);
  assert.equal(FakeAudio.last.sources.length, 1, 'a tap on the kit’s pad 2 plays PC pad 2');
  device.state.drumName = 'Orba 2 Drum';
  assert.equal(api.noteToPad(36, 9), 0);
  assert.equal(api.noteToPad(48, 9), -1);
  device.state.drumName = 'Party';
  assert.equal(api.noteToPad(50, 9), 1, 'a kit name this app sent');
  api.learnInto(2, 61, 9);
  assert.equal(api.noteToPad(61, 9), 2, 'a learned pad keeps its own note');
  assert.equal(api.noteToPad(52, 9), -1);
  api.learnInto(4, 50, 9);
  assert.equal(api.noteToPad(50, 9), 4, 'learning the kit’s pad 2 note swaps: pad 5 has it now');
  assert.equal(api.noteToPad(55, 9), 1, 'and pad 2 has pad 5’s note');
  assert.deepEqual(api.map().map(e => e.learned), [false, true, true, false, true, false, false, false]);
  assert.equal(api.padSamples(0)?.length > 0, true, 'My drum kit can take a PC pad’s sound');
  assert.equal(api.padSamples(9), null);
  assert.ok(settings);
});

test('engine: at most 32 voices; the oldest is faded out and stopped to make room', async () => {
  const { api, device } = await make();
  for (let i = 0; i < 40; i++) on(device, 36, 100);
  const ac = FakeAudio.last;
  assert.equal(ac.sources.length, 40);
  assert.equal(api.voices(), M.MAX_VOICES);
  const stolen = ac.sources.slice(0, 8);
  for (const s of stolen) { assert.ok(s.stopped != null, 'stopped'); assert.ok(s.out[0].gain.calls.some(c => c[0] === 'target' && c[1] === 0), 'faded'); }
  assert.ok(ac.sources.slice(8).every(s => s.stopped == null));
  // a voice that ends on its own leaves the list
  ac.sources[39].onended();
  assert.equal(api.voices(), M.MAX_VOICES - 1);
});

test('engine: panic stops every PC voice and ends the notes sent to a music program', async () => {
  const { api, device } = await make({ mock: true, settingsInit: { padsDaw: { on: true, port: SIM_PORT } } });
  assert.equal(api.daw.isOpen(), true);
  on(device, 36, 90); on(device, 45, 90); api.hit(2, 100);
  assert.equal(api.voices(), 3);
  assert.equal(api.daw.held(), 3);
  const before = api.daw.log().length;
  api.stopAll();
  assert.equal(api.voices(), 0);
  assert.ok(FakeAudio.last.sources.every(s => s.stopped != null));
  const sent = api.daw.log().slice(before);
  const offs = sent.filter(b => (b[0] & 0xf0) === 0x80);
  assert.deepEqual(offs.map(b => [b[0], b[1]]).sort((a, b) => a[1] - b[1]), [[0x89, 36], [0x89, 38], [0x89, 41]]);
  for (let ch = 0; ch < 16; ch++) {
    assert.ok(sent.some(b => b[0] === (0xb0 | ch) && b[1] === 123), `all notes off on ${ch + 1}`);
    assert.ok(sent.some(b => b[0] === (0xb0 | ch) && b[1] === 120), `all sound off on ${ch + 1}`);
  }
  assert.equal(api.daw.held(), 0);
});

test('engine: gestures (on by default): press swells, radiate darkens, vibrato bends the next hits; off leaves them alone; only from the Drum part', async () => {
  const { api, device, settings } = await make();
  api.hit(0, 100);
  const ac = FakeAudio.last;
  const [swell, lp] = [ac.sources[0].out[0].out[0], ac.sources[0].out[0].out[0].out[0]];
  device.emit('midi', new Uint8Array([0xd9, 127]), 0);
  assert.equal(swell.gain.value, M.pressSwell(127));
  device.emit('midi', new Uint8Array([0xb9, 74, 127]), 0);
  assert.equal(lp.frequency.value, M.radiateCutoff(127));
  device.emit('midi', new Uint8Array([0xe9, 0x7f, 0x7f]), 0);
  api.hit(0, 100);
  assert.ok(Math.abs(ac.sources[1].playbackRate.value - M.bendRate(8191)) < 1e-9);
  device.emit('midi', new Uint8Array([0xd0, 0]), 0);   // Lead channel: not the drums
  assert.equal(swell.gain.value, M.pressSwell(127));
  api.setGestures(false);
  assert.equal(settings.get().padsGestures, false);
  assert.equal(swell.gain.value, 1);
  assert.equal(lp.frequency.value, 20000);
  api.hit(0, 100);
  assert.equal(ac.sources[2].playbackRate.value, 1);
});

test('engine: learn takes the note and the channel of the next tap; bump and shake are not pads', async () => {
  const { api, device, said } = await make();
  api.learn(2);
  on(device, 39, 50);
  assert.match(said.at(-1)[0], /bump/);
  assert.equal(api.map()[2].note, 42);
  on(device, 40, 50, 3);
  assert.deepEqual(api.map()[2], { note: 40, ch: 3, learned: true });
  assert.equal(api.noteToPad(40, 3), 2);
  api.learn(-1);
  assert.equal(api.learning(), null);
  await api.resetMap();
  assert.ok(M.isDefaultMap(api.map()));
});

test('engine: the first start makes the Orba drums set from the PC library (the 8 Orba2Drums samples) and a built-in set; switching is one press', async () => {
  const { api, host } = await make();
  const sets = api.sets();
  assert.deepEqual(sets.map(s => s.name), ['Orba drums', 'Built-in drums']);
  assert.ok(sets[0].current);
  const pads = api.pads();
  assert.deepEqual(pads.map(p => p.slot.file), M.kitPadSamples(KIT).map(s => s.file));
  assert.deepEqual(pads.map(p => p.slot.name), ['Kick', 'Snare 3', 'Closed hi-hat 3', 'Open hi-hat 3', 'Tom', 'Voice: yeah', 'Crash cymbal', 'Shaker']);
  assert.ok(pads.every(p => p.status === 'ok'));
  const saved = JSON.parse(host.files.get(`${AREA}/${SETS_FILE}`));
  assert.deepEqual(M.cleanStore(saved, BUILTIN_IDS), saved, 'the saved file checks out as it is');
  const n = await api.nextSet();
  assert.equal(n.name, 'Built-in drums');
  assert.deepEqual(api.pads().map(p => p.slot.id), BUILTIN_KIT);
  assert.ok(api.pads().every(p => p.status === 'ok'));
  await api.nextSet();
  assert.equal(api.currentSet().name, 'Orba drums');
});

test('engine: no Artiphon library on the PC: the built-in set only, and the factory list says why it is empty', async () => {
  const { api } = await make({ hostOpts: { kit: null, factory: false } });
  assert.deepEqual(api.sets().map(s => s.name), ['Built-in drums']);
  assert.ok(api.pads().every(p => p.status === 'ok'));
  const r = await api.listSource('factory');
  assert.deepEqual(r.rows, []);
  assert.match(r.note, /not on this PC/);
});

test('engine: a missing file leaves its pad silent with "File not found"; the other pads play', async () => {
  const gone = M.kitPadSamples(KIT)[1].file;
  FakeAudio.last = null;
  const { api, device } = await make({ hostOpts: { missing: [gone] } });
  const p = api.pads();
  assert.equal(p[1].status, 'missing');
  assert.equal(p[1].why, FILE_NOT_FOUND);
  assert.equal(FILE_NOT_FOUND, 'File not found');
  on(device, 38, 100);
  assert.equal(FakeAudio.last?.sources?.length ?? 0, 0, 'silent');
  on(device, 36, 100);
  assert.equal(FakeAudio.last.sources.length, 1);
});

test('engine: sets are named, saved, copied, renamed and removed; a sound from a folder is copied into the app and removed with its last set', async () => {
  const { api, host } = await make();
  const s = await api.newSet('  Live\nkit  ');
  assert.equal(s.name, 'Live kit');
  assert.equal(api.currentSet().name, 'Live kit');
  assert.deepEqual(api.pads().map(p => p.slot.file), M.kitPadSamples(KIT).map(x => x.file), 'a copy of the set it came from');
  // pad 3 gets a file from Downloads
  const rows = (await api.listSource('downloads')).rows;
  assert.equal(rows[0].name, 'My clap');
  const slot = await api.slotFor(rows[0]);
  assert.equal(slot.kind, 'copy');
  assert.ok(await api.setPad(2, slot));
  assert.equal(api.pads()[2].status, 'ok');
  assert.equal(api.pads()[2].slot.name, 'My clap');
  const copyName = `copy-${slot.id}.txt`;
  assert.ok(host.files.has(`${AREA}/${copyName}`));
  // pad 4 gets a sound from My sounds (its own pitch: sample 0)
  const mine = (await api.listSource('mine')).rows[0];
  assert.ok(await api.setPad(3, await api.slotFor(mine)));
  assert.equal(api.pads()[3].status, 'ok');
  assert.equal(api.pads()[3].slot.name, 'Wobble bass');
  assert.ok(await api.renameSet(s.id, 'Gig'));
  assert.equal(api.currentSet().name, 'Gig');
  assert.equal(await api.renameSet(s.id, '   '), false, 'an empty name is refused');
  const saved = M.cleanStore(JSON.parse(host.files.get(`${AREA}/${SETS_FILE}`)), BUILTIN_IDS);
  assert.equal(saved.sets.find(x => x.id === s.id).pads[2].kind, 'copy');
  assert.ok(await api.removeSet(s.id));
  assert.deepEqual(api.sets().map(x => x.name), ['Orba drums', 'Built-in drums']);
  await new Promise(r => setTimeout(r, 0));
  assert.ok(!host.files.has(`${AREA}/${copyName}`), 'the copy no set uses is gone');
  await api.removeSet(api.sets()[1].id);
  assert.equal(await api.removeSet(api.sets()[0].id), false, 'the last set stays');
});

test('engine: a saved file that does not check out starts again from the factory set and says so', async () => {
  const host = fakeHost();
  host.files.set(`${AREA}/${SETS_FILE}`, '{"v":1,"sets":[{"id":"x"}]}');
  const { api, said } = await make({ host });
  assert.deepEqual(api.sets().map(s => s.name), ['Orba drums', 'Built-in drums']);
  assert.ok(said.some(([t, l]) => /could not be read/.test(t) && l === 'warn'));
});

// ---- the music program (DAW) ---------------------------------------------------------------------
test('dawMessage: pads as notes 36-43 on channel 10, bump as 44, other channel messages as they are; never Program Change or SysEx', () => {
  assert.deepEqual(M.dawMessage([0x99, 49, 70], 3), [0x99, 39, 70]);
  assert.deepEqual(M.dawMessage([0x93, 49, 70], 3), [0x99, 39, 70], 'a learned pad on another channel still goes out on 10');
  assert.deepEqual(M.dawMessage([0x89, 70, 0], 7), [0x89, 43, 0]);
  assert.deepEqual(M.dawMessage([0x99, 39, 50], -1), [0x99, 44, 50], 'bump');
  assert.deepEqual(M.dawMessage([0x90, 60, 100], -1), [0x90, 60, 100], 'a Lead note');
  assert.deepEqual(M.dawMessage([0xb9, 74, 12], -1), [0xb9, 74, 12]);
  assert.deepEqual(M.dawMessage([0xd9, 40], -1), [0xd9, 40]);
  assert.deepEqual(M.dawMessage([0xe9, 0, 64], -1), [0xe9, 0, 64]);
  assert.equal(M.dawMessage([0xc9, 3], -1), null, 'Program Change');
  assert.equal(M.dawMessage([0xf0, 0x7d, 0x01, 0xf7], -1), null, 'SysEx');
  assert.equal(M.dawMessage([0xf8], -1), null, 'clock');
  assert.equal(M.dawMessage([0x99, 200, 1], 0), null, 'not MIDI');
  assert.equal(M.dawMessage([], -1), null);
  assert.equal(M.dawAllOff().length, 32);
  assert.ok(M.isOrbaPortName('Orba 2') && M.isOrbaPortName('ARTIPHON Orba') && !M.isOrbaPortName('loopMIDI Port'));
});

test('engine: with a music program port on, Orba notes go out mapped (pad notes 36-43) and a pad note the Orba never ends ends after a second', async () => {
  const { api, device } = await make({ mock: true, settingsInit: { padsDaw: { on: true, port: SIM_PORT } } });
  on(device, 49, 80);                                    // pad 4
  device.emit('midi', new Uint8Array([0xc9, 5]), 0);     // a part change burst: dropped
  device.emit('midi', new Uint8Array([0xb9, 74, 30]), 0);
  on(device, 64, 90, 0);                                 // a Lead note
  off(device, 64, 0);
  off(device, 49);
  assert.deepEqual(api.daw.log(), [[0x99, 39, 80], [0xb9, 74, 30], [0x90, 64, 90], [0x80, 64, 0], [0x89, 39, 0]]);
  assert.ok(api.daw.log().every(b => b[0] >= 0x80 && b[0] < 0xf0));
  assert.deepEqual(await api.daw.ports(), [{ id: 'sim-0', name: SIM_PORT }]);
  await api.daw.set({ on: false });
  assert.equal(api.daw.isOpen(), false);
  const n = api.daw.log().length;
  on(device, 36, 80);
  assert.equal(api.daw.log().length, n, 'nothing goes out when it is off');
});

test('engine: music program: a drum note ends after a second, a held Lead note does not (it ends with the Orba’s note off)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { api, device } = await make({ mock: true, settingsInit: { padsDaw: { on: true, port: SIM_PORT } }, extra: { timers: true } });
  on(device, 49, 80);                                    // pad 4 on the Drum channel
  on(device, 64, 90, 0);                                 // a Lead note, held
  t.mock.timers.tick(5000);
  const offs = api.daw.log().filter(b => (b[0] & 0xf0) === 0x80).map(b => [b[0], b[1]]);
  assert.deepEqual(offs, [[0x89, 39]], 'only the drum note was ended');
  assert.equal(api.daw.held(), 1);
  off(device, 64, 0);
  assert.deepEqual(api.daw.log().at(-1), [0x80, 64, 0]);
  assert.equal(api.daw.held(), 0);
  api.stopAll();
});

test('engine: music program: the Orba going away ends held notes (the port stays open); the bump auto-ends; single-channel modes follow the active part, and a part change just now counts as unsure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { api, device } = await make({ mock: true, settingsInit: { padsDaw: { on: true, port: SIM_PORT } }, extra: { timers: true } });
  const since = n => api.daw.log().slice(n);
  const offsSince = n => since(n).filter(b => (b[0] & 0xf0) === 0x80).map(b => [b[0], b[1]]);
  // A held Lead note, then an unplug (searching) or a port change (connecting): its note-off is sent now.
  on(device, 64, 90, 0);
  device.emit('status', 'searching');
  assert.deepEqual(api.daw.log().at(-1), [0x80, 64, 0]);
  assert.equal(api.daw.held(), 0);
  assert.equal(api.daw.isOpen(), true, 'the music program port stays open');
  on(device, 65, 90, 0);
  device.emit('status', 'connecting');
  assert.deepEqual(api.daw.log().at(-1), [0x80, 65, 0]);
  let n = api.daw.log().length;
  device.emit('status', 'ready');
  assert.equal(api.daw.log().length, n, 'ready with nothing held sends nothing');
  // The bump (39 on channel 10) goes out as 44 and ends after a second, as a drum hit.
  on(device, 39, 50);
  t.mock.timers.tick(5000);
  assert.deepEqual(since(n), [[0x99, 44, 50], [0x89, 44, 0]]);
  // Single-channel mode, Drum active: a note on channel 1 is a drum hit and ends by itself.
  device.state.midiMode = 2; device.state.activePart = 3;
  n = api.daw.log().length;
  on(device, 64, 90, 0);
  t.mock.timers.tick(5000);
  assert.deepEqual(offsSince(n), [[0x80, 64]]);
  // Lead active: the note is held until the Orba ends it.
  device.state.activePart = 0;
  n = api.daw.log().length;
  on(device, 66, 90, 0);
  t.mock.timers.tick(5000);
  assert.deepEqual(offsSince(n), [], 'held');
  off(device, 66, 0);
  assert.deepEqual(api.daw.log().at(-1), [0x80, 66, 0]);
  // Right after a part change the part is not known yet: the drum auto-off is kept.
  device.emit('midi', new Uint8Array([0xc0, 3]), 0);
  n = api.daw.log().length;
  on(device, 67, 90, 0);
  t.mock.timers.tick(5000);
  assert.deepEqual(offsSince(n), [[0x80, 67]]);
  api.stopAll();
});

test('engine: the music program list never shows an Orba port (by name or by id); none at all gives an empty list', async () => {
  const outputs = new Map([['orba-out', { id: 'orba-out', name: 'Some name' }], ['a', { id: 'a', name: 'Orba 2 MIDI' }], ['b', { id: 'b', name: 'X', manufacturer: 'Artiphon' }],
    ['c', { id: 'c', name: 'loopMIDI Port' }], ['d', { id: 'd', name: 'Microsoft GS Wavetable Synth' }]]);
  const device = fakeDevice();
  device.t.access = { outputs };
  const { api } = await make({ device });
  assert.deepEqual((await api.daw.ports()).map(p => p.name), ['loopMIDI Port', 'Microsoft GS Wavetable Synth']);
  const sent = [];
  outputs.get('c').send = b => sent.push([...b]);
  assert.ok(await api.daw.set({ on: true, port: 'loopMIDI Port' }));
  api.hit(1, 99);
  assert.deepEqual(sent, [[0x99, 37, 99]]);
  const none = await make({ device: Object.assign(fakeDevice(), { t: { access: { outputs: new Map([['a', { id: 'a', name: 'Orba 2' }]]) } } }) });
  assert.deepEqual(await none.api.daw.ports(), []);
});

// ---- the WAV ---------------------------------------------------------------------------------------
test('wavBytes: a canonical 44-byte header, 48 kHz 16-bit mono, and 2 bytes per sample', () => {
  const b = M.wavBytes(new Float32Array([0, 1, -1, 0.5]));
  const v = new DataView(b.buffer), tag = o => String.fromCharCode(...b.slice(o, o + 4));
  assert.equal(b.length, 44 + 8);
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.equal(v.getUint32(4, true), 36 + 8);
  assert.deepEqual([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true)], [1, 1, 48000, 96000, 2, 16]);
  assert.equal(v.getUint32(40, true), 8);
  assert.deepEqual([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true)], [0, 32767, -32767]);
});

test('save the last 2 minutes as a WAV: the Drum hits of the capture buffer, played with the pad sounds, from the first hit to the last ring out', async () => {
  const bpm = 120, ppq = 480, at = ms => msToTicks(ms, bpm, ppq);
  const smf = writeSmf({ ppq, tempoBpm: bpm, tracks: [
    { name: 'Lead', events: [{ tick: 0, bytes: [0x90, 60, 100] }, { tick: at(100), bytes: [0x80, 60, 0] }] },
    { name: 'Drum', events: [{ tick: at(500), bytes: [0x99, 36, 127] }, { tick: at(1500), bytes: [0x99, 38, 64] }, { tick: at(1600), bytes: [0x99, 39, 64] }] },
  ] });
  const hits = M.hitsFromSmf(smf, (n, c) => M.padForNote(M.defaultMap(), n, c));
  assert.deepEqual(hits.map(h => [Math.round(h.t * 1000), h.pad, h.vel]), [[500, 0, 127], [1500, 1, 64]]);
  let asked = null;
  const capture = () => ({ buildLast: s => { asked = s; return { bytes: smf, notes: 4 }; } });
  const { api, host, said } = await make({ capture });
  const r = await api.saveWav();
  assert.equal(asked, 120);
  assert.equal(r.hits, 2);
  const frames = Math.ceil((1.0 + 480 / 48000 + 0.25) * 48000);   // 1 s between the hits, the snare's 480 frames, the tail
  assert.equal(r.bytes.length, 44 + 2 * frames);
  assert.equal(FakeOffline.last.frames, frames);
  assert.equal(FakeOffline.last.rate, 48000);
  assert.equal(new DataView(r.bytes.buffer).getUint32(40, true), 2 * frames);
  const o = host.saved[0];
  assert.equal(o.subdir, 'Pad recordings');
  assert.equal(o.encoding, 'base64');
  assert.match(o.name, /^Orba pads 2026-12-08 \d\d-\d\d-\d\d \(last 2 min\)\.wav$/);
  assert.deepEqual(M.fromBase64(o.data), r.bytes);
  assert.match(said.at(-1)[0], /^Saved 2 pad hits as Orba pads/);
  // the first hit starts at frame 0 at full level (127), the second at 1 s
  const v = new DataView(r.bytes.buffer);
  assert.equal(v.getInt16(44, true), 0);
  assert.notEqual(v.getInt16(44 + 2 * 7, true), 0);
  assert.notEqual(v.getInt16(44 + 2 * (48000 + 7), true), 0);
  // nothing played: nothing saved
  const empty = await make({ capture: () => ({ buildLast: () => ({ empty: true, seconds: 120 }) }) });
  assert.equal(await empty.api.saveWav(), null);
  assert.match(empty.said.at(-1)[0], /No PC pad hits/);
  assert.equal(empty.host.saved.length, 0);
});

test('renderFrames and limitGain: the length cap and a peak never over 0.99', () => {
  assert.equal(M.renderFrames([], [10]), 0);
  assert.equal(M.renderFrames([{ t: 3, pad: 0 }], [48000], { tail: 0 }), 48000);
  assert.equal(M.renderFrames([{ t: 0, pad: 0 }, { t: 200, pad: 0 }], [48000]), 130 * 48000, 'at most 130 s');
  assert.equal(M.limitGain(new Float32Array([0.5, -0.2])), 1);
  assert.ok(Math.abs(M.limitGain(new Float32Array([0.5, -1.98])) - 0.5) < 1e-6);
});

// ---- the sounds -------------------------------------------------------------------------------------
test('kitPadSamples: the Orba2Drums preset gives its 8 pad samples (pad note -> SampleDrumPatch -> SampledSound)', () => {
  const k = M.kitPadSamples(KIT);
  assert.equal(k.length, 8);
  assert.deepEqual(k.map(s => s.file.replace(/_[0-9a-f]{32}\.wav$/, '')), ['orba2_factory_drums_1_kick', 'orba_snare_withlinn_59cd6c', 'drums_factory_hat_mon_bba7',
    'drums_factory_hatopen_mon_', 'orba2_factory_drums_14_tom', 'yea_3_0a512b49bc8f4f55b50b', 'BROTHERSK_cymbal_crash_bip', 'orba2_factory_drums_8_shak']);
  assert.ok(k.every(s => s.pool === 'ArtiphonBasic' && s.sub === 'FactoryDrums'));
  assert.deepEqual(M.kitPadSamples(''), Array(8).fill(null));
  assert.deepEqual(M.kitPadSamples(KIT.replace(/fileName="orba2_factory_drums_1_kick[^"]*"/, 'fileName="..\\..\\x.wav"'))[0], null, 'a name with a path is refused');
});

test('built-in sounds: 12 sounds, the kit in factory order, each a short non-silent 48 kHz signal within -1..1, the same on every run', () => {
  assert.equal(BUILTIN.length, 12);
  assert.deepEqual(BUILTIN_KIT, ['kick', 'snare', 'hat', 'openhat', 'htom', 'ltom', 'crash', 'shaker']);
  for (const { id } of BUILTIN) {
    const x = builtinSamples(id);
    assert.ok(x.length > 1000 && x.length <= 2 * 48000, id);
    let p = 0; for (const v of x) p = Math.max(p, Math.abs(v));
    assert.ok(p > 0.5 && p <= 0.9 + 1e-6, `${id} peak ${p}`);
  }
  assert.equal(builtinSamples('nope'), null);
  assert.equal(builtinSamples('kick'), builtinSamples('kick'));
});

test('sampleLabel and cleanSlot: plain names; only the slot shapes this app writes', () => {
  assert.equal(M.sampleLabel('orba2_factory_drums_1_kick_6b2ed644a57e4c7cbabdf0fdfb66476a.wav'), 'Kick');
  assert.equal(M.sampleLabel('clap_14_f81dd1b256ef4b399a_1123a1decc0447a0b44677955d84e3e4.wav'), 'Clap');
  assert.equal(M.sampleLabel('new_thing_0123456789abcdef0123456789abcdef.wav'), 'New thing');
  assert.equal(M.cleanSlot({ kind: 'factory', pool: 'ArtiphonBasic', sub: 'FactoryDrums', file: '../x.wav', name: 'x' }), null);
  assert.equal(M.cleanSlot({ kind: 'builtin', id: 'kick' }, BUILTIN_IDS).name, 'Sound');
  assert.equal(M.cleanSlot({ kind: 'builtin', id: 'zzz' }, BUILTIN_IDS), null);
  assert.equal(M.cleanSlot({ kind: 'mine', id: 'x' }), null);
  assert.equal(M.cleanSlot({ kind: 'copy', id: 'abc123def', name: 'A' }).kind, 'copy');
  assert.equal(M.cleanName('x'.repeat(60)).length, 40);
  assert.equal(M.freshSetName([{ name: 'My set 2' }]), 'My set 3');
});

// ---- the Live view's drum lights -------------------------------------------------------------------
test('Live view drum lights: the factory kit notes light pads 1-8 (36,38,42,49,43,45,51,70); 46 and 50 are no pad', () => {
  assert.deepEqual(DEFAULT_TABLES.drum, [36, 38, 42, 49, 43, 45, 51, 70]);
  assert.deepEqual(DRUM_ALT, {});
  for (const [n, i] of [[36, 0], [38, 1], [42, 2], [49, 3], [43, 4], [45, 5], [51, 6], [70, 7]]) assert.deepEqual(padsFor('drum', n), [i], String(n));
  assert.deepEqual(padsFor('drum', 46), []);
  assert.deepEqual(padsFor('drum', 50), []);
});

test('livePadsFor: a note outside the app\'s key lights the nearest pad and says so; drums are never guessed (feedback 2026-12-19)', () => {
  const t = { lead: [60, 62, 64, 65, 67, 69, 71, 72], bass: [36, 38, 40, 41, 43, 45, 47, 48], chord: [48, 50, 52, 53, 55, 57, 59, 60] };
  assert.deepEqual(livePadsFor('lead', 64, t), { pads: [2], offKey: false }, 'a table note: its pad');
  assert.deepEqual(livePadsFor('lead', 76, t), { pads: padsFor('lead', 76, t), offKey: false }, 'the same note an octave up: as padsFor');
  assert.deepEqual(livePadsFor('lead', 63, t), { pads: [1], offKey: true }, 'D#4: D and E are as near, so the lower pad');
  assert.deepEqual(livePadsFor('lead', 66, t), { pads: [3], offKey: true }, 'F#4 -> F (tie, lower pad)');
  assert.deepEqual(livePadsFor('lead', 70, t), { pads: [5], offKey: true }, 'A#4 -> A (tie, lower pad)');
  assert.deepEqual(livePadsFor('chord', 49, t), { pads: [0], offKey: true }, 'chord roots too');
  assert.deepEqual(livePadsFor('bass', 30, t), { pads: [0], offKey: true }, 'below the table: the lowest pad');
  assert.deepEqual(livePadsFor('lead', 102, t), { pads: [7], offKey: true }, 'F#7, above the table: the highest pad');
  assert.deepEqual(livePadsFor('drum', 46, t), { pads: [], offKey: false }, 'a drum note with no pad stays dark');
  assert.deepEqual(livePadsFor('drum', 36, t), { pads: [0], offKey: false });
  assert.deepEqual(livePadsFor('lead', NaN, t), { pads: [], offKey: false });
  assert.deepEqual(livePadsFor('nope', 60, t), { pads: [], offKey: false });
});

// ---- the main-process sample reader ------------------------------------------------------------------
test('padsamples (main): lists and reads only <root>\\SamplePools\\<pool>\\<folder>\\*.wav; a path in a name is refused; nothing is written', () => {
  const { createPadSamples } = require('../src/main/padsamples.js');
  const root = mkdtempSync(path.join(os.tmpdir(), 'pads-test-'));
  try {
    const dir = path.join(root, 'SamplePools', 'ArtiphonBasic', 'FactoryDrums');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'kick_0123.wav'), Buffer.from(tone(10)));
    writeFileSync(path.join(dir, 'notes.txt'), 'x');
    writeFileSync(path.join(root, 'secret.wav'), 'x');
    const ps = createPadSamples({ root });
    const r = ps.list();
    assert.equal(r.missing, false);
    assert.deepEqual(r.files.map(f => [f.pool, f.sub, f.file]), [['ArtiphonBasic', 'FactoryDrums', 'kick_0123.wav']]);
    assert.equal(ps.read('ArtiphonBasic', 'FactoryDrums', 'kick_0123.wav').length, 44 + 20);
    assert.equal(ps.read('ArtiphonBasic', 'FactoryDrums', 'none.wav'), null);
    assert.equal(ps.read('ArtiphonBasic', '..', 'secret.wav'), null);
    assert.equal(ps.read('..', '..', 'secret.wav'), null);
    assert.equal(ps.read('ArtiphonBasic', 'FactoryDrums', '..\\..\\..\\secret.wav'), null);
    assert.equal(ps.read('ArtiphonBasic', 'FactoryDrums', 'notes.txt'), null);
    assert.deepEqual(createPadSamples({ root: path.join(root, 'nope') }).list(), { files: [], missing: true });
    const code = src('main/padsamples.js').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(code, /writeFile|appendFile|mkdir|rename|unlink|rmSync|copyFile/, 'read-only');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- wiring --------------------------------------------------------------------------------------
test('wiring: panic stops the pads; the engine runs before the bridge; the screen comes after Sounds; the pads channels are main-window only', () => {
  const app = src('renderer/app.js');
  const panic = /const panicNow = \(\) => \{\n([\s\S]*?)\n\};/.exec(app)[1];
  assert.match(panic, /ctx\.engines\.pads\?\.stopAll\?\.\(\)/);
  assert.ok(panic.indexOf('pads?.stopAll') < panic.indexOf('notes?.allOff'), 'before the notes off');
  // merged 2026-12-08 (review fix): Pads is the 10th screen (Alt+0), the first after the nine v0.10 screens; its engine comes before the bridge.
  const engIdx = src('renderer/engines/index.js'), list = engIdx.slice(engIdx.indexOf('export const ENGINES'));
  assert.ok(list.indexOf('padsEngine') > 0 && list.indexOf('padsEngine') < list.indexOf('bridgeEngine'));
  assert.match(src('renderer/views/index.js'), /diagnosticsView,\s*padsView,/);
  const html = src('renderer/index.html');
  assert.ok(html.indexOf('<link rel="stylesheet" href="./pads.css">') > html.indexOf('<link rel="stylesheet" href="./look.css">'), 'pads.css after look.css');
  const main = src('main/main.js'), pre = src('main/preload.js');
  for (const ch of ['pads:listFactory', 'pads:readFactory']) {
    assert.equal(main.split(`ipcMain.handle('${ch}', mainOnly(`).length, 2, `${ch} handled once, mainOnly`);
    assert.equal(pre.split(`ipcRenderer.invoke('${ch}'`).length, 2, `${ch} in preload once`);
  }
  // nothing in the pads code sends to the Orba or names a register
  for (const f of ['renderer/engines/pads.js', 'renderer/views/pads.js', 'renderer/padsmodel.js', 'renderer/padsounds.js']) {
    const code = src(f);
    assert.doesNotMatch(code, /sendToPart|sendSysex|device\.set\(|device\.write|registers\.js|\[\s*0xf0\b/i, f);
  }
});

test('actions: pads.hit1..8 on Num 1-8 (any source may run them); muting the Orba drums asks first and runs only from the app window', async () => {
  const actions = createActions({});
  let st = { ui: { view: 'now' }, device: { status: 'ready', mode: 'control', state: {} } };
  const store = { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} };
  const asked = [];
  const ran = [];
  actions.define({ id: 'mix.mute.drum', label: 'Mute Drum', run: () => ran.push('mute') });
  const ctx = { device: fakeDevice(), actions, host: fakeHost(), flags: {}, store, settings: settingsStore(), engines: { mix: { isMuted: () => false } },
    ui: { status() {}, confirm: async o => { asked.push(o); return true; } } };
  ctx.engines.capture = null;
  actions.setContext(ctx);
  const api = await padsEngine.install(ctx);
  await api.started;
  for (let i = 1; i <= 8; i++) {
    const d = actions.get(`pads.hit${i}`);
    assert.deepEqual(d.keys, [`Numpad${i}`]);
    assert.notEqual(d.external, false);
    assert.ok(!d.danger);
  }
  assert.equal(actions.get('pads.muteOrba').external, false);
  assert.equal(await actions.run('pads.muteOrba', {}, { source: 'remote' }), false, 'refused from outside the window');
  assert.equal(await actions.run('pads.muteOrba', {}, { source: 'click' }), true);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].danger, false);
  assert.equal(asked[0].body, MUTE_BODY);
  assert.match(MUTE_BODY, /not been tried on a real Orba/);
  assert.match(MUTE_BODY, /unmute them and turn the Orba’s own volume down instead/);
  assert.deepEqual(ran, ['mute']);
  const ids = actions.list().filter(d => d.group === 'Pads').map(d => d.id);
  for (const id of ['pads.onOff', 'pads.saveWav', 'pads.nextSet', 'pads.change', 'pads.use', 'pads.hear', 'pads.dawOnOff', 'pads.learnAll', 'pads.stopAll']) assert.ok(ids.includes(id), id);
  const keys = actions.list().flatMap(d => d.keys || []);
  for (const k of keys) assert.doesNotMatch(k, /^(F(6|7|8|9|10|11|12)|Home|End|PageDown)$/);
});
