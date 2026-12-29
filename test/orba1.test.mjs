// The first Orba ("Orba 1", docs/ORBA1.md): the raw serial frames, the serial link, the transport's model switch, the
// device's Orba 1 profile (registers, sounds, refusals), the wire guard and the desktop permission rule. Everything
// here runs against stand-ins: no real Orba 1 is ever opened by a test.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildCommandRaw, buildCommand } from '../src/core/vendor/orba-protocol.js';
import {
  ORBA1_USB, isOrba1Usb, isOrba1PortName, ORBA1_REGISTER_IDS, modelRegisters, modelHas, rawFrame, createRawParser, answers,
  createOrba1Sounds, orba1SoundId, orba1SoundPayload, orba1NamePayload, orba1SoundKind, SYNTH_BASE,
} from '../src/core/orba1.js';
import { Orba1Serial } from '../src/core/serial.js';
import { OrbaTransport, findOrbaPorts } from '../src/core/transport.js';
import { OrbaDevice, ORBA1_NO_FILES, ORBA1_OTHER_SOUND } from '../src/core/device.js';
import { MockTransport } from '../src/core/mock.js';
import { REGISTERS, REG } from '../src/core/registers.js';
import { webAllows, guardRequests } from '../src/core/webguard.js';

const require = createRequire(import.meta.url);
const permissions = require('../src/main/permissions.js');
const DATA = JSON.parse(readFileSync(new URL('../src/core/vendor/orba1-sounds.json', import.meta.url), 'utf8'));
const stock = JSON.parse(readFileSync(new URL('../src/core/vendor/stock-library.json', import.meta.url), 'utf8'));
const sounds = createOrba1Sounds(DATA);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (fn()) return true; await sleep(5); } return false; };

// ---- frames ---------------------------------------------------------------------------------------------------
test('orba1: a raw frame is 82 01 id len payload crc, with 7-bit ids and no SysEx packing', () => {
  const f = [...rawFrame([0x02, 0x01, 0x00, 0x03], 0x85)];
  assert.deepEqual(f.slice(0, 5), [0x82, 0x01, 0x05, 0x00, 0x04]);
  assert.deepEqual(f, buildCommandRaw([0x02, 0x01, 0x00, 0x03], 0x05));
  assert.notEqual(f[0], 0xf0);
  assert.equal(buildCommand([0x02, 0x01, 0x00, 0x03], 5)[0], 0xf0, 'the Orba 2 path still frames SysEx');
});

test('orba1: the parser finds frames in a split, noisy stream and reports a bad CRC without losing the next frame', () => {
  const p = createRawParser();
  const a = buildCommandRaw([0x02, 0x03, 0x00, 0x12, 0x18], 7), b = buildCommandRaw([0x01, 0x00, 0x00], 8);
  const stream = [0x00, 0xff, 0x82, ...a, ...b];
  let got = [];
  for (let i = 0; i < stream.length; i += 3) got = got.concat(p.feed(stream.slice(i, i + 3)));
  assert.deepEqual(got.map(f => [f.msgId, f.crcOk, f.payload]), [[7, true, [0x02, 0x03, 0x00, 0x12, 0x18]], [8, true, [0x01, 0x00, 0x00]]]);
  const bad = [...a]; bad[bad.length - 1] ^= 0xff;
  const after = p.feed([...bad, ...b]);
  assert.equal(after[0].crcOk, false);
  assert.deepEqual(after.at(-1), { msgId: 8, payload: [0x01, 0x00, 0x00], crcOk: true });
  assert.deepEqual(p.feed([0x82, 0x01, 0x00, 0xff, 0xff]), [], 'an impossible length is noise');
});

test('orba1: answers() pairs a reply with its request by shape', () => {
  assert.equal(answers([0x02, 0x03, 0x00, 0x12], [0x02, 0x03, 0x00, 0x12, 0x18]), true);
  assert.equal(answers([0x02, 0x03, 0x00, 0x12], [0x02, 0x03, 0x00, 0x13, 0x00]), false);
  assert.equal(answers([0x02, 0x03, 0x00, 0x12], [0x01, 0x00, 0x00]), false);
  assert.equal(answers([0x03, 0x07, 0x00, 0x07, 0x2e, 0xe0], [0x01, 0x00, 0x00]), true);
  assert.equal(answers([0x03, 0x07, 0x00, 0x07, 0x2e, 0xe0], [0x02, 0x07, 0x00, 0x07, 0x2e, 0xe0]), false);
});

// ---- the register profile -------------------------------------------------------------------------------------
test('orba1: only registers orba-console reads from an Orba 1; no mix, no looper state, nothing new', () => {
  for (const id of ORBA1_REGISTER_IDS) assert.ok(REG[id], `${id} is a documented register`);
  const ids = modelRegisters('orba1').map(r => r.id);
  assert.deepEqual([...ids].sort(), [...ORBA1_REGISTER_IDS].sort());
  for (const id of ['masterVolume', 'speaker', 'haptics', 'metronome', 'transportState', 'loopPresent', 'fx.lead.volume', 'fx.drum.delay']) assert.equal(modelHas('orba1', id), false, id);
  assert.equal(modelRegisters('orba2'), REGISTERS);
  assert.equal(modelHas('orba2', 'fx.lead.volume'), true);
  assert.equal(isOrba1PortName('Artiphon Orba'), true);
  assert.equal(isOrba1PortName('Artiphon Orba 2 USB'), false);
  assert.equal(isOrba1PortName('MIDIOUT2 (Artiphon Orba 2 USB)'), false);
  assert.equal(isOrba1PortName('Some keyboard'), false);
  assert.equal(isOrba1Usb({ usbVendorId: 0, usbProductId: 0x5740 }), true);
  assert.equal(isOrba1Usb({ usbVendorId: 0x34b0, usbProductId: 0x0202 }), false, 'the Orba 2');
  assert.equal(isOrba1Usb({}), false);
  assert.equal(isOrba1Usb(null), false);
});

// ---- sounds ---------------------------------------------------------------------------------------------------
test('orba1: the sound table is complete, and every sound stays inside its own part\'s area', () => {
  assert.deepEqual(['drum', 'bass', 'chord', 'lead'].map(p => sounds.list(p).length), [15, 17, 21, 18]);
  for (const part of ['drum', 'bass', 'chord', 'lead']) {
    for (const s of sounds.list(part)) {
      const w = sounds.writes(s.id);
      assert.equal(w.length, part === 'drum' ? 172 : 99, s.id);
      for (const [addr, val] of w) {
        assert.equal(addr & 0xf000, SYNTH_BASE[part], `${s.id} @${addr.toString(16)}`);
        assert.ok(val >= 0 && val <= 255);
      }
      const payload = orba1SoundPayload(w);
      assert.equal(orba1SoundKind(payload), 'sound', s.id);
      assert.equal(orba1SoundKind(orba1NamePayload(part, s.key)), 'name', s.id);
    }
  }
  assert.equal(sounds.get(orba1SoundId('lead', 'Grapefruit')).name, 'Grapefruit');
  assert.equal(sounds.get(orba1SoundId('song', 'Grapefruit')), null);
  assert.throws(() => sounds.writes('nope'), /not in the Orba 1 list/);
  assert.throws(() => createOrba1Sounds({ ...DATA, drumAddrs: [0x5000] }), /bad drum addresses/);
  assert.throws(() => createOrba1Sounds({ ...DATA, presets: { ...DATA.presets, lead: [{ key: 'x', name: 'x', values: [1, 2] }] } }), /bad entry/);
});

test('orba1: orba1SoundKind refuses the mixer, a mixed message, a broken triple and odd names', () => {
  assert.equal(orba1SoundKind([0x03, 0x02, 0x50, 0x00, 0x10]), null, 'the mixer block 50xx');
  assert.equal(orba1SoundKind([0x03, 0x02, 0x20, 0x00, 1, 0x30, 0x00, 1]), null, 'two parts in one message');
  assert.equal(orba1SoundKind([0x03, 0x02, 0x20, 0x00, 1, 0x20]), null);
  assert.equal(orba1SoundKind([0x03, 0x02, 0x20, 0x80, 1]), null, 'past a melodic part\'s 128 values');
  assert.equal(orba1SoundKind([0x03, 0x02, 0x11, 0x00, 1]), null, 'past the drum area');
  assert.equal(orba1SoundKind([0x02, 0x02, 0x20, 0x00, 1]), null, 'a GET');
  assert.equal(orba1SoundKind([0x03, 0x03, 0x00, 0x19, 0x41]), null, 'a name that is not 63 bytes');
  assert.equal(orba1SoundKind([0x03, 0x03, 0x00, 0x15, ...new Array(63).fill(0)]), null, 'the song name');
  assert.equal(orba1SoundKind([0x03, 0x03, 0x00, 0x19, 0x07, ...new Array(62).fill(0)]), null, 'a control character');
  assert.throws(() => orba1NamePayload('lead', 'bad/name'), /odd sound name/);
  assert.throws(() => orba1NamePayload('song', 'x'), /no name register/);
});

// ---- the serial link ------------------------------------------------------------------------------------------
/** A stand-in for navigator.serial with one port. The "Orba 1" behind it answers frames through `reply`. */
function fakeSerial({ info = ORBA1_USB, reply = () => null, granted = true, echoIds = true } = {}) {
  const listeners = {};
  const port = {
    opened: 0, closed: 0, written: [], signals: null, _push: null,
    getInfo: () => info,
    async open(o) { this.opened++; this.options = o; },
    async setSignals(s) { this.signals = s; },
    async close() { this.closed++; },
    readable: { getReader: () => ({
      read: () => new Promise((resolve, reject) => { port._push = v => resolve({ value: v, done: false }); port._end = () => resolve({ done: true }); port._fail = reject; }),
      async cancel() { port._end?.(); }, releaseLock() {},
    }) },
    writable: { getWriter: () => ({
      async write(bytes) {
        port.written.push([...bytes]);
        const id = bytes[2], payload = [...bytes].slice(5, -2);
        const r = reply(payload);
        if (r) setTimeout(() => port._push?.(Uint8Array.from(buildCommandRaw(r, echoIds ? id : 0x7f))), 1);
      },
      releaseLock() {},
    }) },
  };
  const serial = {
    port, requested: [],
    async getPorts() { return granted ? [port] : []; },
    async requestPort(o) { serial.requested.push(o); return port; },
    addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
    fire(ev, e) { for (const fn of listeners[ev] || []) fn(e); },
  };
  return serial;
}

test('orba1 serial: opens only a port with the Orba 1\'s USB ids, and asks with that filter', async () => {
  const other = fakeSerial({ info: { usbVendorId: 0x34b0, usbProductId: 0x0202 } });
  const l2 = new Orba1Serial(other);
  assert.equal(await l2.openGranted(), false, 'the Orba 2\'s serial port is never opened');
  await assert.rejects(l2.request(), /not an Orba 1/);
  assert.equal(other.port.opened, 0);
  assert.deepEqual(other.requested, [{ filters: [{ usbVendorId: 0, usbProductId: 0x5740 }] }]);

  const serial = fakeSerial({ granted: false });
  const frames = [];
  let changes = 0;
  const link = new Orba1Serial(serial, { onFrame: f => frames.push(f), onChange: () => changes++ });
  assert.equal(await link.openGranted(), false, 'not allowed yet: nothing opens without the user');
  assert.equal(await link.request(), true);
  assert.equal(link.open, true);
  assert.deepEqual(serial.port.options, { baudRate: 115200 });
  assert.deepEqual(serial.port.signals, { dataTerminalReady: true, requestToSend: true });
  serial.port._push(Uint8Array.from(buildCommandRaw([0x01, 0x00, 0x00], 3)));
  await until(() => frames.length === 1);
  assert.deepEqual(frames[0], { msgId: 3, payload: [0x01, 0x00, 0x00], crcOk: true });
  serial.fire('disconnect', { target: serial.port });
  assert.equal(link.open, false);
  assert.equal(changes, 2);
  await assert.rejects(link.send(Uint8Array.of(1)), /not connected/);
  await assert.rejects(new Orba1Serial(null).request(), /no Web Serial/);
  assert.equal(await new Orba1Serial(null).openGranted(), false);
});

// ---- the transport --------------------------------------------------------------------------------------------
const midiPort = name => ({ id: name, name, state: 'connected', sent: [], send(b) { this.sent.push([...b]); }, onmidimessage: null });
function withNavigator(access, fn) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { requestMIDIAccess: async () => access }, configurable: true });
  return Promise.resolve().then(fn).finally(() => { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator; });
}
const accessOf = (ins, outs) => ({ inputs: new Map(ins.map(p => [p.id, p])), outputs: new Map(outs.map(p => [p.id, p])), onstatechange: null });

test('orba1 transport: an Orba 1 is connected only through its serial link, and requests go there as raw frames', async () => {
  const input = midiPort('Artiphon Orba'), output = midiPort('Artiphon Orba');
  assert.equal(findOrbaPorts(accessOf([input], [output])).model, 'orba1');
  assert.equal(findOrbaPorts(accessOf([midiPort('Artiphon Orba 2 USB')], [midiPort('Artiphon Orba 2 USB')])).model, 'orba2');
  const serial = fakeSerial({ granted: false, reply: p => (p[0] === 0x02 ? [...p, 0x02] : [0x01, 0x00, 0x00]) });
  await withNavigator(accessOf([input], [output]), async () => {
    const t = new OrbaTransport({ serial });
    const events = [];
    t.on('connected', p => events.push(['connected', p.model]));
    t.on('disconnected', () => events.push(['disconnected']));
    t.on('orba1', w => events.push(['orba1', w]));
    await t.init();
    await sleep(10);
    assert.equal(t.connected, false, 'its MIDI port alone is not a control link');
    assert.equal(t.orba1Waiting, true);
    assert.equal(output.sent.length, 0, 'no SysEx is ever sent to an Orba 1\'s MIDI port');
    await assert.rejects(t.request([0x02, 0x01, 0x00, 0x03], { retries: 0 }), /not connected/);
    await t.connectOrba1();
    assert.equal(t.connected, true);
    assert.equal(t.model, 'orba1');
    assert.equal(t.orba1Waiting, false);
    assert.deepEqual(await t.request([0x02, 0x01, 0x00, 0x03]), [0x02, 0x01, 0x00, 0x03, 0x02]);
    assert.deepEqual(await t.request([0x03, 0x01, 0x00, 0x03, 0x01]), [0x01, 0x00, 0x00]);
    const w = serial.port.written[0];
    assert.deepEqual(w.slice(0, 2), [0x82, 0x01]);
    assert.ok(w[2] <= 0x7e, '7-bit ids');
    assert.equal(output.sent.length, 0);
    // Notes still go to the Orba 1's MIDI port.
    t.sendToPart('lead', [0x90, 60, 100]);
    assert.deepEqual(output.sent, [[0x90, 60, 100]]);
    // Unplugged: the link closes and the transport reports it.
    serial.fire('disconnect', { target: serial.port });
    assert.equal(t.connected, false);
    assert.deepEqual(events.filter(e => e[0] !== 'orba1'), [['connected', 'orba1'], ['disconnected']]);
    assert.ok(events.some(e => e[0] === 'orba1' && e[1] === true));
  });
});

test('orba1 transport: replies are matched by shape when the Orba 1 does not echo the request id', async () => {
  const serial = fakeSerial({ echoIds: false, reply: p => (p[0] === 0x02 ? [...p, 0x09] : [0x01, 0x00, 0x00]) });
  await withNavigator(accessOf([], []), async () => {
    const t = new OrbaTransport({ serial });
    await t.init();
    await until(() => t.connected);
    assert.equal(t.connected, true, 'an Orba 1 allowed before opens without a question, even with no MIDI port');
    assert.equal(serial.requested.length, 0);
    assert.deepEqual(await t.request([0x02, 0x03, 0x00, 0x0f]), [0x02, 0x03, 0x00, 0x0f, 0x09]);
    assert.deepEqual(await t.request([0x03, 0x07, 0x00, 0x07, 0x2e, 0xe0]), [0x01, 0x00, 0x00]);
    t.sendToPart('lead', [0x90, 60, 100]);   // no MIDI port: nothing to send to, no throw
  });
});

test('orba1 transport: without Web Serial the transport is the Orba 2\'s as before', async () => {
  const input = midiPort('Artiphon Orba 2 USB'), output = midiPort('Artiphon Orba 2 USB');
  await withNavigator(accessOf([input], [output]), async () => {
    const t = new OrbaTransport({ serial: null });
    await t.init();
    assert.equal(t.connected, true);
    assert.equal(t.model, 'orba2');
    assert.equal(t.orba1Possible, false);
    const p = t.request([0x02, 0x01, 0x00, 0x03], { retries: 0, timeout: 30 });
    p.catch(() => {});
    await sleep(2);
    assert.equal(output.sent[0][0], 0xf0, 'SysEx on the control port');
    await assert.rejects(p, /timeout/);
    await assert.rejects(t.connectOrba1(), /no Web Serial/);
  });
});

// ---- the device -----------------------------------------------------------------------------------------------
const made = [];   // every device of this file: its polling timer is stopped at the end, so the run can finish
after(() => { for (const d of made) { d._stopPolling(); clearTimeout(d._resyncTimer); } });
async function orba1Device(opts = {}, mock = {}) {
  const t = new MockTransport({ model: 'orba1', layout: 'single', files: { latencyMs: 0 }, ...mock });
  const d = new OrbaDevice(t, { orba1Sounds: sounds, baselineRetryMs: 5, ...opts });
  made.push(d);
  const logs = [];
  d.on('log', m => logs.push(m));
  await d.init();
  assert.ok(await until(() => d.status === 'ready' && d.mode === 'control', 8000), `ready (${d.status} ${d.modeReason} ${d.lastError})`);
  return { t, d, logs };
}

test('orba1 device: reads only the Orba 1\'s registers and takes its own baseline', async () => {
  const saved = [];
  const { t, d } = await orba1Device({ host: { getBaseline: async () => null, saveBaseline: async b => { saved.push(b); return b; } } });
  assert.equal(d.model, 'orba1');
  assert.deepEqual(Object.keys(d.state).sort(), [...ORBA1_REGISTER_IDS].sort());
  assert.equal(t.rejected.length, 0, 'nothing outside the Orba 1 list was asked');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].model, 'orba1');
  assert.deepEqual(Object.keys(saved[0].state).sort(), [...ORBA1_REGISTER_IDS].sort());
  for (const p of t.requests) assert.ok(webAllows(p, 'orba1'), `the wire guard allows ${p.slice(0, 4)}`);
  await assert.rejects(d.read('fx.lead.volume'), /Lead volume is not on the Orba 1/);
  await assert.rejects(d.set('metronome', 1), /Metronome is not on the Orba 1/);
  assert.equal(t.rejected.length, 0);
});

test('orba1 device: an Orba 2 baseline is never used for an Orba 1, and never replaced', async () => {
  const stored = { savedAt: 'x', state: { tempo: 9999, 'fx.lead.volume': 1 } };   // no model: taken from an Orba 2
  const { d } = await orba1Device({ host: { getBaseline: async () => stored, saveBaseline: async () => stored } });
  assert.notEqual(d.baseline, stored);
  assert.equal(d.baseline.model, 'orba1');
  assert.equal(d.baseline.state.tempo, 12000);
});

test('orba1 device: a register that does not answer is left out; the rest still connects', async () => {
  const { d, logs } = await orba1Device({}, { silent: ['songName', 'usbPortLayout'] });
  assert.equal(d.has('songName'), false);
  assert.equal(d.has('tempo'), true);
  assert.ok(!('songName' in d.state));
  assert.ok(logs.some(m => /did not answer "Song name"/.test(m)));
  assert.equal((await d.readAll()).tempo, 12000);
});

test('orba1 device: an Orba 1 that answers nothing is a connection error, not a hang', async () => {
  const t = new MockTransport({ model: 'orba1', files: { latencyMs: 0 }, silent: ORBA1_REGISTER_IDS });
  const d = new OrbaDevice(t, { orba1Sounds: sounds });
  made.push(d);
  const real = t.request.bind(t);
  t.request = (p, o) => real(p, { ...o, timeout: 5 });
  await d.init();
  assert.ok(await until(() => d.status === 'error'));
  assert.match(d.lastError, /does not answer/);
});

test('orba1 device: a sound is applied as one audio-engine message plus its name, journaled and undone', async () => {
  const { t, d } = await orba1Device();
  const grape = orba1SoundId('lead', 'Grapefruit'), ohm = orba1SoundId('lead', 'Ohm');
  assert.equal(await d.selectPreset('lead', grape), 'Grapefruit');
  const sets = t.writes.filter(w => w.domain === 0x02);
  assert.equal(sets.length, 1, 'one message for the whole sound');
  assert.equal(t.engine.size, 99);
  for (const [addr, val] of sounds.writes(grape)) assert.equal(t.engine.get(addr), val);
  assert.equal(d.state.leadName, 'Grapefruit');
  assert.equal(d.loadedFiles.lead, grape);
  assert.equal(await d.selectPreset('lead', ohm), 'Ohm');
  assert.deepEqual(d.journal.at(-1).before, grape);
  await d.undo();
  assert.equal(d.state.leadName, 'Grapefruit');
  for (const [addr, val] of sounds.writes(grape)) assert.equal(t.engine.get(addr), val);
  // A drum kit: 172 values in the drum area.
  await d.selectPreset('drum', orba1SoundId('drum', 'Orba'));
  assert.equal([...t.engine.keys()].filter(a => (a & 0xf000) === 0x1000).length, 172);
  assert.equal(d.state.drumName, 'Orba');
  for (const p of t.requests) assert.ok(webAllows(p, 'orba1'));
  assert.equal(t.rejected.length, 0);
});

test('orba1 device: Orba 2 sounds, songs, other parts and files are refused before anything is sent', async () => {
  const { t, d } = await orba1Device();
  const before = t.requests.length;
  await assert.rejects(d.selectPreset('lead', stock.presets.lead[0].filename), e => e.message === ORBA1_OTHER_SOUND);
  await assert.rejects(d.selectPreset('song', stock.songs[0].filename), /does not load songs/);
  await assert.rejects(d.selectPreset('bass', orba1SoundId('lead', 'Grapefruit')), /does not belong to this part/);
  await assert.rejects(d.selectPreset('lead', orba1SoundId('lead', 'No Such Sound')), /not in the Orba 1 list/);
  await assert.rejects(d.holdForFiles('a sound transfer'), e => e.message === ORBA1_NO_FILES && e.kind === 'refused');
  assert.equal(t.requests.length, before, 'nothing went out');
  assert.equal(d.mode, 'control', 'a refusal does not pause control');
  assert.equal(d.journal.length, 0);
});

test('orba1 device: key, scale, tempo, quantize, the active part and the looper keys work as on the Orba 2', async () => {
  const { t, d } = await orba1Device();
  await d.set('tempo', 9000);
  await d.set('quantize.bass', 2);
  await d.set('activePart', 3);
  await d.setKeyScale(2, 1);
  assert.equal(d.state.tempo, 9000);
  assert.equal(d.state['quantize.bass'], 2);
  assert.equal(d.state.activePart, 3);
  assert.equal(d.state.key % 12, 2);
  assert.equal(d.state.scale, 1);
  assert.equal(t.scaleCommits, 3);
  await d.transport('recordOverdub');
  assert.deepEqual(t.writes.at(-1), { domain: 0x07, addr: 0x0002, bytes: [0x01] });
  await assert.rejects(d.transport('eraseSong'), /confirm dialog/);
  const snap = d.snapshot();
  assert.deepEqual(Object.keys(snap).sort(), ['quantize.bass', 'quantize.chord', 'quantize.drum', 'quantize.lead', 'tempo']);
  await d.applySnapshot({ tempo: 12000, metronome: 2, 'fx.lead.volume': 3 });
  assert.equal(d.state.tempo, 12000);
  await sleep(300);
  assert.equal(t.rejected.length, 0, 'no looper state, metronome or mix request reached the Orba 1');
  d.sendToPart('lead', [0x90, 60, 100]);
  assert.deepEqual(t.sentToParts.at(-1).part, 'lead');
});

test('orba1 device: the Orba 2 path is unchanged', async () => {
  const t = new MockTransport({ layout: 'single', files: { latencyMs: 0 } });
  const d = new OrbaDevice(t, { orba1Sounds: sounds, baselineRetryMs: 5 });
  made.push(d);
  await d.init();
  assert.ok(await until(() => d.status === 'ready' && d.mode === 'control'));
  assert.equal(d.model, 'orba2');
  assert.equal(Object.keys(d.state).length, REGISTERS.length);
  assert.equal(d.baseline.model, 'orba2');
  await assert.rejects(d.selectPreset('lead', orba1SoundId('lead', 'Grapefruit')), /odd filename/);
  await d.selectPreset('lead', stock.presets.lead[0].filename);
  assert.equal(t.engine.size, 0);
});

// ---- the wire guard and the desktop permission rule -----------------------------------------------------------
test('orba1 web guard: an Orba 1 gets its own list; the Orba 2 list gains nothing', async () => {
  const grape = orba1SoundPayload(sounds.writes(orba1SoundId('lead', 'Grapefruit'))), name = orba1NamePayload('lead', 'Grapefruit');
  assert.equal(webAllows(grape, 'orba1'), true);
  assert.equal(webAllows(name, 'orba1'), true);
  assert.equal(webAllows(grape), false, 'never to an Orba 2');
  assert.equal(webAllows(name), false);
  assert.equal(webAllows(grape, 'orba2'), false);
  assert.equal(webAllows([0x03, 0x03, 0x00, 0x29, ...new Array(129).fill(0)], 'orba1'), false, 'no file select on an Orba 1');
  assert.equal(webAllows([0x03, 0x03, 0x00, 0x29, ...new Array(129).fill(0)]), true);
  assert.equal(webAllows([0x02, 0x07, 0x00, 0x01], 'orba1'), false, 'no looper state');
  assert.equal(webAllows([0x02, 0x02, 0x50, 0x00], 'orba1'), false, 'no mix');
  assert.equal(webAllows([0x03, 0x02, 0x50, 0x00, 1, 0, 1, 4], 'orba1'), false);
  assert.equal(webAllows([0x03, 0x09, 0x00, 0x01, 1], 'orba1'), false, 'no files');
  assert.equal(webAllows([0x03, 0x07, 0x00, 0x02, 0x01], 'orba1'), true, 'the looper keys');
  assert.equal(webAllows([0x03, 0x07, 0x00, 0x07, 0x2e, 0xe0], 'orba1'), true);
  assert.equal(webAllows([0x03, 0x02, 0x20, 0x00, 300], 'orba1'), false, 'not bytes');
  const t = guardRequests(new MockTransport({ model: 'orba1', files: { latencyMs: 0 } }));
  await assert.rejects(t.request([0x03, 0x03, 0x00, 0x29, ...new Array(129).fill(0)]), e => e.kind === 'refused');
  assert.deepEqual(await t.request(name), [0x01, 0x00, 0x00]);
});

test('orba1 desktop: the serial permission opens the Orba 1\'s port only, and nothing in a simulated run', () => {
  const APP = ['file:///C:/app/index.html'];
  assert.equal(permissions.permissionAllowed('serial', { urls: APP }), true);
  assert.equal(permissions.permissionAllowed('serial', { urls: APP, mock: true }), false);
  assert.equal(permissions.permissionAllowed('serial', { urls: ['https://example.com/'] }), false);
  for (const p of ['hid', 'usb']) assert.equal(permissions.permissionAllowed(p, { urls: APP }), false, p);
  const orba1 = { portId: 'A', vendorId: '0', productId: '22336' }, orba2 = { portId: 'B', vendorId: '13488', productId: '514' };
  assert.equal(permissions.pickOrba1Port([orba2, { portId: 'C' }, orba1]), 'A');
  assert.equal(permissions.pickOrba1Port([orba2, { portId: 'C' }]), '', 'no Orba 1: nothing is picked, the Orba 2\'s port least of all');
  assert.equal(permissions.pickOrba1Port([orba1], { mock: true }), '');
  assert.equal(permissions.pickOrba1Port(null), '');
  assert.equal(permissions.isOrba1SerialPort({ productId: 0x5740 }), true, 'vendor 0000 may come as nothing at all');
  assert.equal(permissions.isOrba1SerialPort({ vendorId: 1, productId: 0x5740 }), false);
  assert.equal(permissions.isOrba1SerialPort({ vendorId: '0' }), false);
  const dev = (deviceType, device, origin = 'file://') => permissions.deviceAllowed({ deviceType, device, origin });
  assert.equal(dev('serial', { vendorId: 0, productId: 0x5740 }), true);
  assert.equal(dev('serial', { vendorId: 0x34b0, productId: 0x0202 }), false);
  assert.equal(dev('usb', { vendorId: 0, productId: 0x5740 }), false);
  assert.equal(dev('hid', { vendorId: 0, productId: 0x5740 }), false);
  assert.equal(dev('serial', { vendorId: 0, productId: 0x5740 }, 'https://example.com'), false);
  assert.equal(permissions.deviceAllowed({ deviceType: 'serial', device: { vendorId: 0, productId: 0x5740 }, origin: 'file://' }, { mock: true }), false);
  assert.equal(permissions.ORBA1_USB.productId, ORBA1_USB.usbProductId);
  assert.equal(permissions.ORBA1_USB.vendorId, ORBA1_USB.usbVendorId);
});
