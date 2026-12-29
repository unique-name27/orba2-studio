// The web version (docs/WEB.md): the wire guard, the device's no-files switch, the browser host (web/web-host.js), the
// web-only choices in the renderer, and the build. Simulated Orba only (MockTransport), never hardware.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webAllows, guardRequests, WEB_REFUSED } from '../src/core/webguard.js';
import { OrbaDevice, NO_FILES_TEXT } from '../src/core/device.js';
import { MockTransport } from '../src/core/mock.js';
import { REGISTERS, TRANSPORT, PAD_TABLES, SCALE_COMMIT, SELECT, SELECT_COMMIT } from '../src/core/registers.js';
import {
  webFlags, readAddress, createMemoryData, createPersistentData, createDropped, createWebHost, startScreen, safeFileName,
  memoryStorage, siteStorage, batchDownloads, zipStore, crc32,
  SETTINGS_KEY, BASELINE_KEY, PENDING_PREFIX, START_WORDS, BROWSER_KEYS, DROPPED_WHERE,
} from '../web/web-host.js';
import { crc32 as zlibCrc32 } from 'node:zlib';
import { webIndexHtml, buildWeb, missingImports, LEAVE_OUT } from '../tools/build-web.mjs';
import { fileFor } from '../tools/serve-web.mjs';
import { refuseReason } from '../src/renderer/views/settings.js';
import { sourcesFor, SOURCES, WEB_SOURCES } from '../src/renderer/engines/pads.js';
import { MIDI_FOLDERS, WEB_MIDI_FOLDERS, NO_DROPPED_MIDI } from '../src/renderer/engines/songs.js';
import { loadWords } from '../src/renderer/engines/library.js';
import { savedPlace, downloadPlace } from '../src/renderer/place.js';
import { browserName } from '../src/renderer/views/diagnostics.js';

const wait = (ms = 0) => new Promise(r => setTimeout(r, ms));
const get = (domain, addr) => [0x02, domain, addr >> 8, addr & 0xff];
const set = (domain, addr, ...data) => [0x03, domain, addr >> 8, addr & 0xff, ...data];
const stock = JSON.parse(fs.readFileSync(new URL('../src/core/vendor/stock-library.json', import.meta.url), 'utf8'));
const STOCK_LEAD = stock.presets.lead[1].filename;

// ---- the wire guard ----------------------------------------------------------------------------------------------
test('webguard: every documented register can be read, and only the writable ones and the commands can be set', () => {
  for (const r of REGISTERS) {
    assert.equal(webAllows(get(r.domain, r.addr)), true, `GET ${r.id}`);
    assert.equal(webAllows(set(r.domain, r.addr, 0)), !!r.writable, `SET ${r.id}`);
  }
  assert.equal(webAllows(set(TRANSPORT.domain, TRANSPORT.addr, 1)), true);
  for (const a of PAD_TABLES.addrs) assert.equal(webAllows(set(PAD_TABLES.domain, a, 0, 2, 4)), true);
  assert.equal(webAllows(set(SCALE_COMMIT.domain, SCALE_COMMIT.addr, SCALE_COMMIT.value)), true);
  for (const a of Object.values(SELECT)) assert.equal(webAllows(set(0x03, a, 0x41, 0x42)), true);
  assert.equal(webAllows(set(SELECT_COMMIT.domain, SELECT_COMMIT.addr, 1)), true);
});

test('webguard: the file group, unknown addresses, other commands and bad payloads are refused', () => {
  for (let addr = 0; addr < 0x40; addr++) {
    assert.equal(webAllows(get(0x09, addr)), false, `GET 09@${addr}`);
    assert.equal(webAllows(set(0x09, addr, 0)), false, `SET 09@${addr}`);
  }
  const known = new Set(REGISTERS.map(r => `${r.domain}:${r.addr}`));
  for (const addr of [0x0004, 0x0005, 0x000a, 0x0010, 0x0011, 0x0012]) if (!known.has(`1:${addr}`)) assert.equal(webAllows(get(0x01, addr)), false, `bulk 01@${addr}`);
  assert.equal(webAllows([0x04, 0x01, 0x00, 0x03]), false);   // not a GET or a SET
  assert.equal(webAllows([0x02, 0x01, 0x00]), false);          // too short
  assert.equal(webAllows([...get(REGISTERS[0].domain, REGISTERS[0].addr), 0]), false);   // a GET carries no data
  assert.equal(webAllows([0x02, 0x01, 0x100, 0x03]), false);   // not a byte
  assert.equal(webAllows(null), false);
});

test('webguard: guardRequests refuses without sending, passes the rest, and cannot be replaced', async () => {
  const sent = [];
  const t = { request: async (p, o) => { sent.push([p, o]); return 'ok'; } };
  guardRequests(t);
  await assert.rejects(t.request(get(0x09, 0x0001)), e => e.message === WEB_REFUSED && e.kind === 'refused');
  assert.equal(sent.length, 0);
  const r = REGISTERS[0];
  assert.equal(await t.request(get(r.domain, r.addr), { timeout: 5 }), 'ok');
  assert.deepEqual(sent, [[get(r.domain, r.addr), { timeout: 5 }]]);
  assert.throws(() => { 'use strict'; t.request = async () => 'bypass'; }, TypeError);
  assert.throws(() => Object.defineProperty(t, 'request', { value: async () => 'bypass' }), TypeError);
});

// ---- the device on the web ----------------------------------------------------------------------------------------
async function webDevice(opts = {}) {
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const seen = [];
  const inner = t.request.bind(t);
  t.request = (p, o) => { seen.push(Array.from(p)); return inner(p, o); };
  guardRequests(t);
  const dev = new OrbaDevice(t, { noFiles: true, ...opts });
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await wait();
  return { dev, t, seen };
}

test('device noFiles: a file hold is refused before anything is sent, and the switch is fixed', async () => {
  const { dev, seen } = await webDevice();
  after(() => dev._stopPolling());
  const n = seen.length;
  await assert.rejects(dev.holdForFiles('Sending a sound to the Orba'), e => e.message === NO_FILES_TEXT && e.kind === 'refused');
  await assert.rejects(dev.holdForFiles('Checking the Orba', { forHealthCheck: true }), e => e.message === NO_FILES_TEXT);
  assert.equal(dev.held, null);
  assert.equal(dev.mode, 'control');
  assert.equal(seen.length, n, 'the refused hold sent nothing');
  assert.throws(() => { dev.noFiles = false; }, TypeError);
  assert.equal(dev.noFiles, true);
  dev.t.close?.();
  dev._stopPolling();
});

test('device noFiles: the desktop default is unchanged (a hold still works)', async () => {
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const dev = new OrbaDevice(t);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  assert.equal(dev.noFiles, false);
  const hold = await dev.holdForFiles('Checking the Orba');
  assert.equal(dev.held, 'Checking the Orba');
  await hold.release();
  dev._stopPolling();
});

test('device on the web: connecting and every play-and-control change pass the guard (nothing it does is refused)', async () => {
  const { dev, seen } = await webDevice({ allowedFiles: new Set([STOCK_LEAD]), allowedByPart: { lead: new Set([STOCK_LEAD]) } });
  try {
    const errors = [];
    dev.on('log', m => { if (/refused|not sent/i.test(String(m))) errors.push(m); });
    for (const r of REGISTERS.filter(x => x.writable && !/^(midiMode|pitchBendRange|haptics)$/.test(x.id))) {
      const now = dev.state[r.id];
      if (typeof now === 'number') await dev.set(r.id, now, { journal: false });
    }
    await dev.set('tempo', dev.state.tempo - 500);
    await dev.undo();
    await dev.transport('play');
    await dev.transport('pause');
    await dev.setKeyScale(2, 1);
    await dev.selectPreset('lead', STOCK_LEAD);
    await dev.readAll();
    await wait(50);
    assert.ok(seen.length > 20, `requests went out (${seen.length})`);
    const kinds = new Set(seen.map(p => `${p[0]}:${p[1]}:${(p[2] << 8) | p[3]}`));
    for (const a of Object.values(SELECT)) if (a === SELECT.lead) assert.ok(kinds.has(`3:3:${a}`), 'the sound select went out');
    assert.ok(kinds.has(`3:${SELECT_COMMIT.domain}:${SELECT_COMMIT.addr}`), 'its commit went out');
    assert.ok(kinds.has(`3:${TRANSPORT.domain}:${TRANSPORT.addr}`), 'the looper transport went out');
    const refused = seen.filter(p => !webAllows(p));
    assert.deepEqual(refused, [], 'every request the device made is one the guard allows');
    assert.deepEqual(errors, []);
  } finally { dev._stopPolling(); }
});

// ---- the browser host --------------------------------------------------------------------------------------------
const fakeStorage = () => memoryStorage();
const pendingOf = st => { const out = []; for (let i = 0; i < st.length; i++) if (st.key(i).startsWith(PENDING_PREFIX)) out.push(JSON.parse(st.getItem(st.key(i)))); return out; };
function fakeBackend(init = []) {
  const m = new Map(init);
  return { m, saves: [], async loadAll() { return [...m.entries()]; }, async save(puts, dels) { this.saves.push({ puts, dels }); for (const [k, v] of puts) m.set(k, v); for (const k of dels) m.delete(k); } };
}
const P = '\u0000';
const hostWith = (mode, extra = {}) => {
  const storage = extra.storage || fakeStorage();
  const downloads = [];
  const h = createWebHost({
    chooseMode: async () => mode, storage, persistentData: () => createPersistentData({ backend: fakeBackend(), storage, setTimer: f => setTimeout(f, 0) }),
    dropped: createDropped(), download: (name, bytes) => { downloads.push({ name, bytes }); return `Downloads/${name}`; }, ...extra,
  });
  return { h, storage, downloads };
};

test('web host: flags come from the start screen choice, never from the address alone for the real Orba', async () => {
  assert.deepEqual(readAddress('?demo&view=songs'), { demo: true, model: null, view: 'songs' });
  assert.deepEqual(readAddress('?view=../x'), { demo: false, model: null, view: null });
  assert.deepEqual(readAddress('?demo=orba1'), { demo: true, model: 'orba1', view: null });
  assert.equal(webFlags('demo', { model: 'orba1' }).mockModel, 'orba1');
  assert.equal(webFlags('real', { model: 'orba1' }).mockModel, null, 'the real Orba is never simulated from the address');
  const real = webFlags('real');
  assert.equal(real.web, true); assert.equal(real.mock, false);
  for (const k of ['screenshot', 'selftest', 'theme']) assert.equal(real[k], null);
  for (const k of ['real', 'allowDeviceWrite', 'allowSoundLoad']) assert.equal(real[k], false);
  const demo = webFlags('demo');
  assert.equal(demo.mock, true); assert.equal(demo.mockLayout, 'single');
  for (const k of ['mockConnect', 'mockSounds', 'mockGates', 'mockFault']) assert.ok(!demo[k], k);
  let pick;
  const h = createWebHost({ chooseMode: () => new Promise(r => { pick = r; }), storage: fakeStorage(), persistentData: () => null, dropped: createDropped(), download: () => '' });
  let done = false;
  const f = h.flags().then(x => { done = true; return x; });
  await wait(5);
  assert.equal(done, false, 'flags wait for the start screen');
  pick('real');
  assert.equal((await f).mock, false);
  assert.equal(h.webMode, 'real');
});

test('web host: no file transfer, backup, outside control or folder members exist', () => {
  const { h } = hostWith('real');
  for (const k of ['transferState', 'connectCheck', 'onAction', 'backup', 'remote', 'vault', 'hotkeys', 'shortcuts', 'reveal', 'openFolder',
    'readLibraryBytes', 'readUserSampleBytes', 'saveReport', 'mockConnect', 'selftestDone']) assert.equal(k in h, false, k);
  assert.equal('save' in h.sounds, false);
  assert.equal('saveOrbaCopy' in h.songs, false);
});

test('web host: real mode keeps settings in storage; the demo keeps them in memory only', async () => {
  const r = hostWith('real');
  await r.h.flags();
  await r.h.setSettings({ uiScale: 1.5, keymap: { undo: 'KeyZ' } });
  assert.deepEqual(JSON.parse(r.storage.getItem(SETTINGS_KEY)), { uiScale: 1.5, keymap: { undo: 'KeyZ' } });
  assert.deepEqual(await r.h.getSettings(), { uiScale: 1.5, keymap: { undo: 'KeyZ' } });
  r.storage.setItem(SETTINGS_KEY, '{bad');
  assert.deepEqual(await r.h.getSettings(), {});
  const d = hostWith('demo');
  await d.h.flags();
  await d.h.setSettings({ uiScale: 2 });
  assert.equal(d.storage.getItem(SETTINGS_KEY), null);
  assert.deepEqual(await d.h.getSettings(), { uiScale: 2 });
});

test('web host: the baseline is written once and never replaced; a damaged one is moved aside', async () => {
  const { h, storage } = hostWith('real');
  await h.flags();
  assert.equal(await h.getBaseline(), null);
  const first = { state: { tempo: 120 }, at: 1 };
  assert.deepEqual(await h.saveBaseline(first), first);
  assert.deepEqual(await h.saveBaseline({ state: { tempo: 90 }, at: 2 }), first, 'the first baseline stays');
  assert.deepEqual(await h.getBaseline(), first);
  await assert.rejects(h.saveBaseline({ nope: 1 }), /not a baseline/);
  storage.setItem(BASELINE_KEY, '{"state":');
  const c = await h.getBaseline();
  assert.equal(c.corrupt, true);
  assert.equal(storage.getItem(BASELINE_KEY), null);
  assert.equal(storage.getItem(c.movedTo), '{"state":');
  storage.setItem(BASELINE_KEY, 'not json');
  await assert.rejects(h.saveBaseline(first), /cannot be read/);
  const d = hostWith('demo');
  await d.h.flags();
  assert.equal(await d.h.getBaseline(), null);
  await d.h.saveBaseline(first);
  assert.equal(d.storage.getItem(BASELINE_KEY), null, 'the demo never stores a baseline');
});

test('web host: saving becomes a download of the right bytes (base64, bytes or text)', async () => {
  const { h, downloads } = hostWith('demo');
  await h.flags();
  assert.equal(await h.saveAuto({ subdir: 'Captures', name: 'a.mid', data: Buffer.from([1, 2, 3]).toString('base64'), encoding: 'base64' }), 'Downloads/a.mid');
  assert.equal(await h.saveAuto({ name: 'b.wav', data: new Uint8Array([9, 8]) }), 'Downloads/b.wav');
  assert.equal(await h.saveFile({ defaultName: 'c.txt', data: 'hi' }), 'Downloads/c.txt');
  assert.deepEqual(downloads.map(d => [d.name, [...d.bytes]]), [['a.mid', [1, 2, 3]], ['b.wav', [9, 8]], ['c.txt', [104, 105]]]);
  await assert.rejects(h.saveAuto({ name: '..', data: 'x' }), /bad file name/);
  assert.equal(safeFileName('C:\\x\\..\\evil:name?.mid'), 'evil_name_.mid');
});

test('web host: app data checks names as the desktop does, in memory for the demo', async () => {
  const mem = createMemoryData();
  await mem.write('scenes', 'my-scenes.json', '[1]');
  await mem.append('capture', 's.jsonl', 'a\n');
  await mem.append('capture', 's.jsonl', 'b\n');
  assert.equal(await mem.read('capture', 's.jsonl'), 'a\nb\n');
  assert.deepEqual(await mem.list('capture'), ['s.jsonl']);
  assert.equal(await mem.remove('capture', 's.jsonl'), true);
  assert.equal(await mem.read('capture', 's.jsonl'), null);
  await assert.rejects(mem.write('../x', 'y', ''), /bad data path/);
  await assert.rejects(mem.write('a', '..', ''), /bad data path/);
  assert.equal(await mem.read('a', 'b/c'), null);
});

test('web host: kept data reaches the backend; an append writes only the new text, and the next start joins the parts', async () => {
  const storage = fakeStorage();
  const backend = fakeBackend([['pads/sets.json', '{"v":1}']]);
  const pd = createPersistentData({ backend, storage, setTimer: () => 0, clearTimer: () => {} });
  assert.equal(await pd.read('pads', 'sets.json'), '{"v":1}');
  await pd.write('scenes', 'my-scenes.json', '[1]');
  await pd.append('capture', 's.jsonl', 'a\n');
  await pd.append('capture', 's.jsonl', 'b\n');
  await pd.flush();
  assert.equal(backend.m.get('scenes/my-scenes.json'), '[1]');
  assert.equal(backend.m.get(`capture/s.jsonl${P}1`), 'a\nb\n', 'appends before one save go out as one part');
  await pd.append('capture', 's.jsonl', 'c\n');
  await pd.flush();
  assert.deepEqual(backend.saves.at(-1).puts, [[`capture/s.jsonl${P}2`, 'c\n']], 'the next save carries only the new text');
  assert.equal(await pd.read('capture', 's.jsonl'), 'a\nb\nc\n');
  assert.deepEqual((await pd.list('capture')), ['s.jsonl']);
  // the next start: the parts are joined into the value, and put back together in the backend once
  const pd2 = createPersistentData({ backend, storage, setTimer: () => 0, clearTimer: () => {} });
  assert.equal(await pd2.read('capture', 's.jsonl'), 'a\nb\nc\n');
  await pd2.flush();
  assert.equal(backend.m.get('capture/s.jsonl'), 'a\nb\nc\n');
  assert.ok(![...backend.m.keys()].some(k => k.includes(P)), 'no parts left');
  await pd2.append('capture', 's.jsonl', 'd\n');
  await pd2.write('capture', 's.jsonl', 'new\n');
  await pd2.flush();
  assert.equal(backend.m.get('capture/s.jsonl'), 'new\n', 'a write replaces the appended parts');
  assert.ok(![...backend.m.keys()].some(k => k.includes(P)));
  assert.equal(await pd2.remove('capture', 's.jsonl'), true);
  await pd2.flush();
  assert.equal(backend.m.has('capture/s.jsonl'), false);
});

test('web host: when the page closes, every change the backend has not confirmed is kept for the next start', async () => {
  const storage = fakeStorage();
  const backend = fakeBackend([['pads/sets.json', '{"v":1}'], ['scenes/my-scenes.json', '[0]']]);
  let release;
  const slow = { loadAll: () => backend.loadAll(), save: (p, d) => new Promise(r => { release = () => { backend.save(p, d).then(r); }; }) };
  const pd = createPersistentData({ backend: slow, storage, setTimer: () => 0, clearTimer: () => {} });
  await pd.write('pads', 'sets.json', '{"v":2}');
  pd.flush();                                   // handed to the backend, not confirmed (the page closes first)
  await pd.write('scenes', 'my-scenes.json', '[1]');
  pd.flush();                                   // queued behind the first save
  await pd.append('capture', 's.jsonl', 'x\n');  // not handed over at all
  pd.unload();
  await pd.append('capture', 's.jsonl', 'closed\n');   // written after pagehide: goes to storage at once
  await pd.remove('scenes', 'old.json');
  assert.ok(pendingOf(storage).length >= 3);
  // the next start (the backend never got any of it) puts it all in before anything is read
  const pd2 = createPersistentData({ backend, storage, setTimer: () => 0, clearTimer: () => {} });
  assert.equal(await pd2.read('pads', 'sets.json'), '{"v":2}');
  assert.equal(await pd2.read('scenes', 'my-scenes.json'), '[1]');
  assert.equal(await pd2.read('capture', 's.jsonl'), 'x\nclosed\n');
  assert.deepEqual(pendingOf(storage), [], 'the kept changes are cleared once the backend has them');
  assert.equal(backend.m.get('pads/sets.json'), '{"v":2}');
  release?.();   // the old page's save finishing late changes nothing
});

test('web host: one change too big for storage at closing time does not lose the others', async () => {
  const inner = memoryStorage();
  const storage = { get length() { return inner.length; }, key: i => inner.key(i), getItem: k => inner.getItem(k), removeItem: k => inner.removeItem(k),
    setItem: (k, v) => { if (String(v).length > 200) throw new Error('QuotaExceededError'); inner.setItem(k, v); } };
  const backend = fakeBackend();
  const errs = [];
  const pd = createPersistentData({ backend, storage, setTimer: () => 0, clearTimer: () => {}, onError: e => errs.push(e.message) });
  await pd.write('pads', 'copy-1.txt', 'x'.repeat(500));
  await pd.write('scenes', 'my-scenes.json', '[1]');
  pd.unload();
  assert.deepEqual(errs, ['QuotaExceededError']);
  assert.deepEqual(pendingOf(storage).map(o => o.k), ['scenes/my-scenes.json']);
});

test('web host: a failed backend save is tried again with the next change', async () => {
  const storage = fakeStorage();
  const backend = fakeBackend();
  let fail = true;
  const real = backend.save.bind(backend);
  backend.save = async (p, d) => { if (fail) throw new Error('quota'); return real(p, d); };
  const errs = [];
  const pd = createPersistentData({ backend, storage, setTimer: () => 0, clearTimer: () => {}, onError: e => errs.push(e.message) });
  await pd.write('a', 'one', '1');
  await pd.append('a', 'log', 'p\n');
  await pd.flush();
  assert.deepEqual(errs, ['quota']);
  fail = false;
  await pd.write('a', 'two', '2');
  await pd.flush();
  assert.equal(backend.m.get('a/one'), '1');
  assert.equal(backend.m.get('a/two'), '2');
  assert.equal(backend.m.get(`a/log${P}1`), 'p\n');
});

test('web host: files asked for together go out as one zip download; one file goes out as it is', async () => {
  const got = [];
  const timers = [];
  const save = batchDownloads((name, bytes) => { got.push({ name, bytes }); return `Downloads/${name}`; }, { setTimer: f => timers.push(f), when: () => new Date(2026, 11, 9, 15, 40, 38) });
  const one = save('take.mid', new Uint8Array([1, 2, 3]));
  timers.shift()();
  assert.equal(await one, 'Downloads/take.mid');
  const wav = save('Orba rec 1.wav', new Uint8Array([9, 9, 9, 9]));
  const mid = save('Orba rec 1.mid', new Uint8Array([4, 5]));
  const dup = save('Orba rec 1.mid', new Uint8Array([6]));
  assert.equal(timers.length, 1, 'one download for the three');
  timers.shift()();
  assert.deepEqual([await wav, await mid, await dup], ['Downloads/Orba rec 1.zip', 'Downloads/Orba rec 1.zip', 'Downloads/Orba rec 1.zip']);
  assert.deepEqual(got.map(g => g.name), ['take.mid', 'Orba rec 1.zip']);
  // read the zip back: three stored entries with the right names, sizes and CRCs
  const z = got[1].bytes, v = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const endAt = z.length - 22;
  assert.equal(v.getUint32(endAt, true), 0x06054b50);
  assert.equal(v.getUint16(endAt + 10, true), 3);
  let at = v.getUint32(endAt + 16, true);
  const names = [];
  for (let i = 0; i < 3; i++) {
    assert.equal(v.getUint32(at, true), 0x02014b50);
    const crc = v.getUint32(at + 16, true), size = v.getUint32(at + 24, true), nl = v.getUint16(at + 28, true), off = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(z.subarray(at + 46, at + 46 + nl));
    assert.equal(v.getUint32(off, true), 0x04034b50);
    const data = z.subarray(off + 30 + v.getUint16(off + 26, true), off + 30 + v.getUint16(off + 26, true) + size);
    assert.equal(crc, zlibCrc32(data));
    names.push([name, [...data]]);
    at += 46 + nl;
  }
  assert.deepEqual(names, [['Orba rec 1.wav', [9, 9, 9, 9]], ['Orba rec 1.mid', [4, 5]], ['Orba rec 1 (2).mid', [6]]]);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.ok(zipStore([]).length === 22);
});

test('web host: a browser that keeps nothing for the site still starts (memory storage)', () => {
  const win = {};
  Object.defineProperty(win, 'localStorage', { get() { throw Object.assign(new Error('blocked'), { name: 'SecurityError' }); } });
  assert.equal(siteStorage(win), null);
  const st = memoryStorage();
  assert.equal(siteStorage({ localStorage: st }), st);
  assert.equal(st.length, 0, 'the check leaves nothing behind');
});


test('web host: dropped files are sorted into MIDI and sound files, with size limits', async () => {
  const file = (name, size, bytes = [1, 2]) => ({ name, size, arrayBuffer: async () => new Uint8Array(bytes).buffer });
  const d = createDropped({ maxAudio: 100, maxMidi: 10 });
  const r = d.add([file('song.MID', 5), file('kick.wav', 50), file('big.mid', 11), file('notes.txt', 3), file('empty.wav', 0), file('huge.mp3', 101)]);
  assert.deepEqual(r, { audio: 1, midi: 1, skipped: ['big.mid', 'notes.txt', 'empty.wav', 'huge.mp3'] });
  const midi = d.list('midi').files;
  assert.equal(midi.length, 1);
  assert.equal(midi[0].where, DROPPED_WHERE);
  assert.deepEqual([...(await d.open(midi[0].token, 'midi')).bytes], [1, 2]);
  assert.equal(await d.open(midi[0].token, 'audio'), null, 'a MIDI token does not open as a sound');
  const { h } = hostWith('real', { dropped: d });
  assert.equal((await h.listAudio('dropped')).files[0].name, 'kick.wav');
  assert.deepEqual(await h.listAudio('downloads'), { files: [], truncated: false });
  assert.ok((await h.openListedAudio('nope')).refused);
  assert.equal((await h.songs.listMidi('dropped')).files[0].name, 'song.MID');
  assert.ok((await h.songs.openMidi('nope')).refused);
});

test('web host: browser keys that reload or open browser help are on the stopped list', () => {
  for (const k of ['F1', 'F3', 'F5', 'Ctrl+KeyR', 'Ctrl+F5']) assert.ok(BROWSER_KEYS.has(k), k);
});

// ---- the start screen (a small stand-in document) ------------------------------------------------------------------
function fakeWin({ midi = async () => ({}) } = {}) {
  const made = [];
  const node = tag => {
    const n = { tag, kids: [], attrs: {}, className: '', textContent: '', handlers: {}, removed: false, focused: false,
      setAttribute(k, v) { this.attrs[k] = v; }, append(...k) { this.kids.push(...k); }, remove() { this.removed = true; },
      addEventListener(t, f) { this.handlers[t] = f; }, focus() { this.focused = true; } };
    made.push(n);
    return n;
  };
  const doc = { createElement: node, body: node('body') };
  return { document: doc, navigator: { requestMIDIAccess: midi }, made };
}
const btnText = (w, t) => w.made.find(n => n.tag === 'button' && n.textContent === t);
const msgOf = w => w.made.find(n => n.className === 'ws-msg');

test('start screen: Connect asks for MIDI in the click, then takes the one-tab lock, and answers real only with both', async () => {
  let midiAsks = 0, allow = false, lockFree = false, lockAsks = 0;
  const w = fakeWin({ midi: async opts => { midiAsks++; assert.deepEqual(opts, { sysex: true }); if (!allow) throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); return {}; } });
  const p = startScreen(w, { midiAvailable: () => null, takeLock: async () => { lockAsks++; return lockFree; } });
  assert.equal(midiAsks, 0, 'nothing is asked before the click');
  const connect = btnText(w, 'Connect my Orba');
  assert.ok(connect.focused);
  await connect.handlers.click();
  assert.equal(msgOf(w).textContent, START_WORDS.denied);
  assert.equal(lockAsks, 0, 'a refused MIDI request never takes the lock (the tab may go on to the demo)');
  allow = true;
  await connect.handlers.click();
  assert.equal(msgOf(w).textContent, START_WORDS.otherTab);
  lockFree = true;
  await connect.handlers.click();
  assert.equal(await p, 'real');
  assert.equal(midiAsks, 3);
  assert.equal(w.made.find(n => n.attrs.id === 'webStart').removed, true);
});

test('start screen: Try it without an Orba answers demo; with no Web MIDI the one button is the demo', async () => {
  const w = fakeWin({ midi: async () => { throw new Error('must not ask'); } });
  const p = startScreen(w, { midiAvailable: () => null, takeLock: async () => true });
  btnText(w, 'Try it without an Orba').handlers.click();
  assert.equal(await p, 'demo');
  const w2 = fakeWin();
  const p2 = startScreen(w2, { midiAvailable: () => 'missing', takeLock: async () => true });
  assert.equal(msgOf(w2).textContent, START_WORDS.noMidi);
  assert.equal(w2.made.filter(n => n.tag === 'button' && !n.removed).length, 1);
  assert.equal(btnText(w2, 'Connect my Orba'), undefined);
  btnText(w2, 'Try it without an Orba').handlers.click();
  assert.equal(await p2, 'demo');
  const w3 = fakeWin();
  startScreen(w3, { midiAvailable: () => 'insecure', takeLock: async () => true });
  assert.equal(msgOf(w3).textContent, START_WORDS.insecure);
  const w4 = fakeWin();
  startScreen(w4, { midiAvailable: () => null, takeLock: async () => true, keepsNothing: true });
  assert.ok(w4.made.some(n => n.textContent === START_WORDS.keepsNothing));
});

// ---- the renderer's web choices ------------------------------------------------------------------------------------
test('web renderer: sources, folders, words and refused remaps', () => {
  assert.equal(sourcesFor({ web: true }), WEB_SOURCES);
  assert.equal(sourcesFor({}), SOURCES);
  assert.deepEqual(WEB_SOURCES.map(s => s.key), ['builtin', 'dropped']);
  assert.deepEqual(WEB_MIDI_FOLDERS.map(f => f[0]), ['dropped']);
  assert.ok(!MIDI_FOLDERS.some(f => f[0] === 'dropped'), 'the desktop folders are unchanged');
  assert.equal(savedPlace({ web: true }, 'Captures'), 'your Downloads folder');
  assert.equal(savedPlace({}, 'Captures'), 'Documents › Orba 2 Studio › Captures');
  assert.equal(downloadPlace('Downloads/x.wav'), 'your Downloads folder');
  assert.equal(downloadPlace('Downloads/Orba rec 1.zip'), 'your Downloads folder, in Orba rec 1.zip');
  assert.match(NO_DROPPED_MIDI, /Drag a MIDI file/);
  const e = { name: 'Pineapple', _keys: ['pineapple'], stem: 'pineapple' };
  assert.match(loadWords(e, 3, 'Old', 'Old').text, /List what is on my Orba/);
  assert.match(loadWords(e, 3, 'Old', 'Old', { web: true }).text, /desktop app can list/);
  assert.doesNotMatch(loadWords(e, 3, 'Old', 'Old', { web: true }).text, /press List/);
  assert.equal(downloadPlace('C:\\Users\\me\\Documents\\Orba 2 Studio\\Captures\\x.wav'), null);
  assert.match(refuseReason('Ctrl+KeyW', { web: true }), /browser keeps/);
  assert.equal(refuseReason('Ctrl+KeyW'), null, 'the desktop app may use it');
  assert.equal(refuseReason('F5', { web: true }), null, 'F5 stays the Note history key on the web');
  assert.equal(browserName('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70'), 'Edge 131');
  assert.equal(browserName('Mozilla/5.0 AppleWebKit/537.36 (KHTML) Chrome/131.0.0.0 Safari/537.36'), 'Chrome 131');
});

// ---- the build ---------------------------------------------------------------------------------------------------
test('build: the web page loads the host before the app, drops orbalib:, and refuses a changed index.html', () => {
  const src = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const out = webIndexHtml(src);
  assert.ok(out.indexOf('web-host.js') > 0 && out.indexOf('web-host.js') < out.indexOf('src="./app.js"'));
  assert.ok(!out.includes('orbalib:'));
  assert.ok(out.includes('href="./web.css"'));
  assert.ok(out.includes("script-src 'self'"));
  assert.throws(() => webIndexHtml(src.replace('<script type="module" src="./app.js"></script>', '')), /index\.html has no/);
});

test('build: dist has app/ and core/ side by side, no self-test or remote files, and every import resolves', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'orba-web-'));
  try {
    const r = buildWeb({ out });
    assert.ok(r.files > 50);
    for (const f of ['index.html', 'go.js', '.nojekyll', 'app/index.html', 'app/app.js', 'app/web-host.js', 'app/web-timers.js', 'app/web.css', 'core/webguard.js', 'core/vendor/stock-library.json']) {
      assert.ok(fs.existsSync(path.join(out, f)), f);
    }
    for (const f of LEAVE_OUT) assert.equal(fs.existsSync(path.join(out, f)), false, f);
    assert.deepEqual(missingImports(out), []);
    const host = fs.readFileSync(path.join(out, 'app/web-host.js'), 'utf8');
    assert.ok(!host.includes('__ORBA_WEB_VERSION__'));
    assert.match(host, /'0\.\d+\.\d+ web/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('publish: importing the publish tool runs nothing, and it publishes to the project\'s GitHub Pages address', async () => {
  const pub = await import('../tools/publish-web.mjs');
  assert.equal(typeof pub.publishWeb, 'function');
  assert.equal(pub.PAGES_BRANCH, 'gh-pages');
  assert.equal(pub.PAGES_URL, 'https://unique-name27.github.io/orba2-studio/', 'https, and the page under its folder');
  assert.doesNotMatch(fs.readFileSync(new URL('../tools/publish-web.mjs', import.meta.url), 'utf8'), /CNAME/, 'no custom address');
});

test('serve: only files inside the build are served; folders serve their index.html', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orba-serve-'));
  try {
    fs.mkdirSync(path.join(root, 'app'));
    fs.writeFileSync(path.join(root, 'app', 'index.html'), 'x');
    fs.writeFileSync(path.join(root, 'go.js'), 'x');
    assert.equal(fileFor(root, '/go.js'), path.join(root, 'go.js'));
    assert.equal(fileFor(root, '/app/'), path.join(root, 'app', 'index.html'));
    assert.equal(fileFor(root, '/app/?demo'), path.join(root, 'app', 'index.html'));
    assert.equal(fileFor(root, '/../package.json'), null);
    assert.equal(fileFor(root, '/%2e%2e/package.json'), null);
    assert.equal(fileFor(root, '/nope.js'), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
