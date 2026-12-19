// The device hold for file transfers (Add sound): while a FileSession holds the port, the device
// sends nothing of its own and refuses new calls; control comes back only after a clean release.
// Simulated Orba only (MockTransport), never hardware.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OrbaDevice, TRANSFER_STOPPED, NO_ANSWER_AFTER_TRANSFER, NEW_SOUND_NO_UNDO, NEW_KIT_NO_UNDO, newSoundNoUndo } from '../src/core/device.js';
import { MockTransport, mockWav } from '../src/core/mock.js';
import { FileSession } from '../src/core/files.js';
import { REG, REGISTERS, PART_KEYS } from '../src/core/registers.js';
// One full read on the simulated Orba (firmware 1.1.17 or 1.0.8): the registers gated on firmware 1.3 (minFirmware) are
// never read. A (re)connect also reads the firmware version first (device.js _readFirmware, GET 01@0001).
const READ_ALL = REGISTERS.filter(r => !r.minFirmware).length;
const CONNECT_READS = READ_ALL + 1;

const REASON = 'Sending a sound to the Orba';
const CHECK = 'Checking the Orba';
const U = '0123456789abcdef0123456789abcdef';
const BASS_STOCK = 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset';
const wait = (ms = 0) => new Promise(r => setTimeout(r, ms));
const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join(' ');
const addrOf = p => (p[2] << 8) | p[3];
const isGet = (p, id) => p[0] === 0x02 && p[1] === REG[id].domain && addrOf(p) === REG[id].addr;
const stock = JSON.parse(readFileSync(new URL('../src/core/vendor/stock-library.json', import.meta.url), 'utf8'));

async function controlDevice(opts = {}, files = { latencyMs: 0 }) {
  const t = new MockTransport({ files });
  const dev = new OrbaDevice(t, opts);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await wait();        // the connect starts polling right after control comes on
  return { dev, t };
}
const until = async (fn, ms = 3000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting'); await wait(5); }
};

// What may go out while held: group-9 file ops, the group-1 bulk registers, and the state
// commands a FileSession sends (battery, Bass name, preset CRCs, directory counters, the Bass load).
const BULK = new Set([0x0004, 0x0005, 0x000a, 0x0010, 0x0011, 0x0012]);
const STATE_GET = new Set([0x000f, 0x001b, 0x0017, 0x002c, 0x002d, 0x002e, 0x0032]);
const LOAD_SET = new Set([0x0027, 0x0022]);
const allowedWhileHeld = p => {
  if (p[1] === 9) return true;
  if (p[1] === 1) return BULK.has(addrOf(p));
  if (p[1] === 3) return (p[0] === 0x02 && STATE_GET.has(addrOf(p))) || (p[0] === 0x03 && LOAD_SET.has(addrOf(p)));
  return false;
};

test('while held only the sessions\' frames go out; every other sender is refused or silent', async () => {
  const { dev, t } = await controlDevice();
  try {
    assert.ok(dev._pollTimer, 'polling runs before the hold');
    const h = await dev.holdForFiles(REASON);
    assert.equal(dev.held, REASON);
    assert.equal(dev.mode, 'observe');
    assert.equal(dev.modeReason, REASON);
    assert.equal(dev._pollTimer, null, 'polling stopped');
    const from = t.requests.length;
    t.sentToParts.length = 0;

    for (const call of [() => dev.set('tempo', 9000), () => dev.read('battery'), () => dev.readAll(), () => dev.selectPreset('bass', BASS_STOCK),
      () => dev.setKeyScale(2, 6), () => dev.applySnapshot({ tempo: 9000 }), () => dev.transport('play'), () => dev.undo()]) {
      await assert.rejects(call(), { message: `The Orba is busy: ${REASON}` });
    }
    dev.scheduleResync(0);
    t.emit('midi', new Uint8Array([0xc0, 1]), 0);            // a program change normally re-reads everything
    dev._startPolling();
    assert.equal(dev._pollTimer, null, 'polling does not start while held');
    assert.equal(dev.sendToPart('lead', [0x90, 60, 100]), false);
    assert.equal(dev.sendToPart('lead', [0x80, 60, 0]), false);
    dev.panic();
    assert.throws(() => dev.t.setPartOrder(['drum', 'bass', 'chord', 'lead']), /The Orba is busy/);

    const s = new FileSession(h.transport, { readOnly: false });
    const pool = `/SamplePools/User/Hold_${U}`;
    assert.equal(await s.mkdir(pool, { allowWrite: true }), 'created');
    const w = await s.writeFile(pool, `Hold0_${U}.wav`, mockWav(400), { allowWrite: true });
    assert.equal(w.ok, true);
    const preset = Uint8Array.from('<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<PresetEntry name="Hold"/>\r\n', c => c.charCodeAt(0));
    assert.equal((await s.writeFile('/Presets/Bass', `Hold_${U}.artipreset`, preset, { allowWrite: true })).ok, true);
    const ro = new FileSession(h.transport, { readOnly: true });
    assert.equal(await ro.getBattery(), 87);
    assert.equal((await ro.getBassName()).text, 'Orba 2 Bass');
    await ro.getCounters();
    const load = new FileSession(h.transport, { readOnly: true, enableLoadSound: true });
    await load.loadBassPreset(`Hold_${U}.artipreset`, preset, { allowLoad: true });
    await wait(1100);                                         // a poll tick or a resync would have come by now

    const during = t.requests.slice(from);
    assert.equal(during.length, s.counts.framesOut + ro.counts.framesOut + load.counts.framesOut, 'only the sessions sent anything');
    assert.equal(during.filter(p => p[0] === 0x03 && p[1] === 3).length, 2, 'the two Bass load SETs, nothing else from group 3');
    for (const p of during) assert.ok(allowedWhileHeld(p), hex(p));
    assert.equal(t.sentToParts.length, 0, 'no notes while held');
    assert.equal(dev._crcWindow.length, 0, 'busy refusals never count as failed replies');
    assert.equal(dev.mode, 'observe');

    assert.equal(dev.state.bassName, 'Orba 2 Bass', 'the device has not read anything yet');
    await h.release();
    assert.equal(dev.held, null);
    assert.equal(dev.mode, 'control');
    assert.equal(dev.state.bassName, 'Hold', 'the release read the new Bass name');
    assert.equal(t.sentToParts.length, 4 * 130, 'the panic pressed during the hold goes out once, after it');
  } finally { dev._stopPolling(); }
});

test('a call started before the hold runs to completion; new calls are refused while it drains', async () => {
  const { dev, t } = await controlDevice();
  t.fopts.latencyMs = 2;   // every request now waits a timer tick, as on the wire
  try {
    dev._stopPolling();
    const snap = dev.applySnapshot({ tempo: 9000, metronome: 2, 'fx.lead.reverb': 10 });
    const hp = dev.holdForFiles(REASON);
    assert.equal(dev.held, REASON, 'the hold is set at once');
    assert.equal(dev.mode, 'control', 'still draining');
    await assert.rejects(dev.set('tempo', 9100), /The Orba is busy/);
    await snap;
    assert.equal(t.regs.tempo, 9000);
    assert.equal(t.regs.metronome, 2);
    assert.equal(t.regs['fx.lead.reverb'], 10);
    const h = await hp;
    assert.equal(dev._ops, 0);
    assert.equal(dev._inflight, 0);
    assert.equal(dev.modeReason, REASON);
    const n = t.requests.length;
    await wait(20);
    assert.equal(t.requests.length, n, 'nothing after the hold began');
    await h.release();
    assert.equal(dev.mode, 'control');
    dev._stopPolling();

    // A sound change waits 350 ms before its read-back: the hold waits for all of it.
    const n0 = t.requests.length;
    const sel = dev.selectPreset('bass', BASS_STOCK);
    const h2 = await dev.holdForFiles(REASON);
    const sent = t.requests.slice(n0);
    assert.deepEqual(sent.map(p => `${p[0]}:${p[1]}:${addrOf(p)}`),
      ['3:3:39', '3:3:34', ...['bassName', 'fx.bass.volume', 'fx.bass.pan', 'fx.bass.reverb', 'fx.bass.delay'].map(id => `2:${REG[id].domain}:${REG[id].addr}`)],
      'assign, commit and every read-back went out before the hold took the port');
    assert.equal(await sel, 'Orba2Bass');
    assert.equal(dev.mode, 'observe');
    await h2.release();
  } finally { dev._stopPolling(); }
});

test('a poll tick that already started finishes before the hold; nothing reaches the error count', async () => {
  const { dev, t } = await controlDevice();
  t.fopts.latencyMs = 2;
  try {
    dev._stopPolling();
    let hp = null, mark = 0;
    const real = t.request.bind(t);
    t.request = (p, o) => {
      if (!hp && isGet(p, 'transportState')) { mark = t.requests.length; hp = dev.holdForFiles(REASON); }
      return real(p, o);
    };
    dev._startPolling();
    await until(() => hp, 2500);
    const h = await hp;
    const tick = t.requests.slice(mark);
    assert.deepEqual(tick.map(p => REGISTERS.find(r => isGet(p, r.id))?.id), ['transportState', 'loopPresent', 'battery'],
      'the first tick finished its reads while the hold drained');
    assert.equal(dev._ops, 0);
    assert.equal(dev._crcWindow.length, 0);
    assert.equal(dev._pollTimer, null);
    const n = t.requests.length;
    await wait(1100);
    assert.equal(t.requests.length, n, 'no further ticks');
    await h.release();
    assert.ok(dev._pollTimer, 'polling is back after the release');
  } finally { dev._stopPolling(); }
});

test('release reads everything, restores control and polling, and is idempotent; the transport ends', async () => {
  const { dev, t } = await controlDevice();
  try {
    const h = await dev.holdForFiles(REASON);
    const n = t.requests.length;
    const r1 = h.release({ settleMs: 30 });
    await assert.rejects(h.transport.request([0x02, 0x03, 0x00, 0x0f], { timeout: 4000, retries: 0 }), /ended/, 'refused from the start of the release');
    assert.equal(dev.held, REASON, 'still held while it settles');
    await assert.rejects(dev.read('battery'), /The Orba is busy/);
    assert.deepEqual(await r1, { mode: 'control', modeReason: '' }, 'it resolves the mode afterwards');
    const gets = t.requests.slice(n);
    assert.equal(gets.length, READ_ALL, 'one full read (spec R1)');
    assert.ok(gets.every(p => p[0] === 0x02));
    assert.equal(dev.held, null);
    assert.equal(dev.mode, 'control');
    assert.equal(dev.modeReason, '');
    assert.ok(dev._pollTimer);
    assert.equal(h.release(), h.release(), 'the same promise every time');
    await h.release({ stopped: 'too late' });
    assert.equal(dev.mode, 'control', 'a second release changes nothing');
    await assert.rejects(h.transport.request([0x02, 0x03, 0x00, 0x0f], { timeout: 4000, retries: 0 }), /ended/);
    assert.equal(await dev.set('tempo', 9500), 9500);
  } finally { dev._stopPolling(); }
});

test('the held transport sends each request once: retries 0 only, never priority, no resend of a lost reply', async () => {
  const { dev, t } = await controlDevice();
  try {
    const h = await dev.holdForFiles(REASON);
    const seen = [];
    const real = t.request.bind(t);
    t.request = (p, o) => { seen.push(o); return real(p, o); };
    for (const opts of [undefined, {}, { retries: 1 }, { timeout: 4000 }]) {
      await assert.rejects(h.transport.request([0x02, 0x03, 0x00, 0x0f], opts), /retries: 0/);
    }
    assert.equal(seen.length, 0, 'refused before anything is sent');
    assert.deepEqual(await h.transport.request([0x02, 0x03, 0x00, 0x0f], { timeout: 4000, retries: 0, priority: true }), [0x02, 0x03, 0x00, 0x0f, 87]);
    assert.deepEqual(seen.at(-1), { timeout: 4000, retries: 0 });

    const before = seen.length, reqBefore = t.requests.length;
    const s = new FileSession(h.transport, { readOnly: false });
    await s.mkdir(`/SamplePools/User/Once_${U}`, { allowWrite: true });
    assert.equal((await s.writeFile(`/SamplePools/User/Once_${U}`, `Once0_${U}.wav`, mockWav(1500), { allowWrite: true })).ok, true);
    assert.equal(seen.length - before, s.counts.framesOut);
    assert.equal(t.requests.length - reqBefore, s.counts.framesOut, 'every frame reached the Orba exactly once');
    for (const o of seen.slice(before)) assert.deepEqual(o, { timeout: 4000, retries: 0 });

    t.fault(MockTransport.match(0x02, 0x03, 0x000f), { mode: 'drop-reply' });
    const n = t.requests.length;
    await assert.rejects(h.transport.request([0x02, 0x03, 0x00, 0x0f], { timeout: 30, retries: 0 }), /timeout/);
    assert.equal(t.requests.length - n, 1, 'a lost reply is not resent');
    await h.release();
  } finally { dev._stopPolling(); }
});

test('an anomaly during the hold wins at release; one while draining refuses the hold', async () => {
  const { dev, t } = await controlDevice();
  try {
    const h = await dev.holdForFiles(REASON);
    const odd = 'The Orba answered something odd. Control is paused to be safe.';
    dev.observe(odd);
    assert.equal(dev.modeReason, REASON, 'the mode keeps the hold reason while held');
    await h.release();
    assert.equal(dev.held, null);
    assert.equal(dev.mode, 'observe');
    assert.equal(dev.modeReason, odd);
    await assert.rejects(dev.set('tempo', 9000), /Read-only/);
    await assert.rejects(dev.holdForFiles(REASON), /Read-only/);
    await assert.rejects(dev.holdForFiles(CHECK, { forHealthCheck: true }), /Read-only/, 'not a stopped transfer');
  } finally { dev._stopPolling(); }

  // A key change that fails halfway while the hold drains: the hold is refused, nothing more is sent.
  const r = await controlDevice();
  try {
    r.dev._stopPolling();
    const real = r.t.request.bind(r.t);
    r.t.request = async (p, o) => {
      if (p[0] === 0x03 && p[1] === 0x03 && p[3] === 0x09) throw new Error('timeout for 03 03 00 09');
      return real(p, o);
    };
    const ks = r.dev.setKeyScale(2, 6);
    const hp = r.dev.holdForFiles(REASON);
    await assert.rejects(ks, /timeout/);
    await assert.rejects(hp, /Read-only mode: A key\/scale change stopped halfway/);
    assert.equal(r.dev.held, null);
    assert.equal(r.dev.mode, 'observe');
    assert.match(r.dev.modeReason, /halfway/);
    assert.ok(!Object.hasOwn(r.t, 'setPartOrder'), 'the stub is gone');
  } finally { r.dev._stopPolling(); }
});

test('release({ stopped }) keeps read-only with no reads; the health-check hold brings control back', async () => {
  const { dev, t } = await controlDevice();
  try {
    const h = await dev.holdForFiles(REASON);
    dev.panic();
    t.sentToParts.length = 0;
    const n = t.requests.length;
    assert.deepEqual(await h.release({ stopped: 'timeout: ProcessRxBulkTransfer: no reply' }), { mode: 'observe', modeReason: TRANSFER_STOPPED });
    await wait(20);
    assert.equal(t.requests.length, n, 'nothing read after a stop');
    // regressions-4: X pressed during the hold is not lost when the transfer stops.
    assert.equal(t.sentToParts.length, 4 * 130, 'the remembered panic goes out once after a stop too');
    assert.equal(dev.held, null);
    assert.equal(dev.mode, 'observe');
    assert.equal(dev.modeReason, TRANSFER_STOPPED);
    assert.equal(dev._pollTimer, null, 'no polling after a stop');
    await assert.rejects(dev.set('tempo', 9000), /Read-only/);
    await assert.rejects(dev.holdForFiles(REASON), /Read-only/, 'only a health check may hold now');

    const c = await dev.holdForFiles(CHECK, { forHealthCheck: true });
    assert.equal(dev.modeReason, CHECK);
    const ro = new FileSession(c.transport, { readOnly: true });
    await ro.getBattery();
    await ro.getBassName();
    await ro.getCounters();
    const m = t.requests.length;
    await c.release();
    assert.equal(t.requests.slice(m).filter(p => p[0] === 0x02).length, READ_ALL, 'the R1 reads');
    assert.equal(dev.mode, 'control');
    assert.equal(dev._transferStopReason, null);
    assert.ok(dev._pollTimer);
  } finally { dev._stopPolling(); }
});

// device-safety-1: the Orba may be crashing on the new sound, so a replug alone never turns control on.
test('a release whose reads get no answer stays read-only, even after a reconnect that answers; only the health check brings control back', async () => {
  const { dev, t } = await controlDevice();
  try {
    const h = await dev.holdForFiles(REASON);
    let dead = true;
    const real = t.request.bind(t);
    t.request = async (p, o) => { if (dead && p[0] === 0x02) throw new Error('timeout for 02 01 00 03'); return real(p, o); };
    assert.deepEqual(await h.release(), { mode: 'observe', modeReason: NO_ANSWER_AFTER_TRANSFER });
    assert.equal(dev.mode, 'observe');
    assert.equal(dev.modeReason, NO_ANSWER_AFTER_TRANSFER);
    // The mode box says what to do first: wait, then Check the Orba; unplugging only if that fails too.
    // P1 (5.7): the place is named as the user sees it (My sounds), never the Add sound screen.
    assert.equal(NO_ANSWER_AFTER_TRANSFER, 'The Orba did not answer after the sound transfer. Wait 10 seconds, then press Check the Orba in My sounds. If it still does not answer, unplug it and plug it in again.');
    assert.equal(dev._transferStopReason, NO_ANSWER_AFTER_TRANSFER, 'kept like a stopped transfer');
    assert.equal(dev._pollTimer, null, 'no polling against an Orba that does not answer');
    await assert.rejects(dev.set('tempo', 9000), /Read-only/);
    dead = false;
    const modes = [];
    dev.on('mode', m => modes.push(m));
    t.emit('disconnected');
    assert.equal(dev.status, 'searching');
    t.emit('connected', t.ports);
    await until(() => dev.status === 'ready' && dev._pollTimer);
    assert.ok(!modes.includes('control'), 'control never came on');
    assert.equal(dev.mode, 'observe');
    assert.equal(dev.modeReason, TRANSFER_STOPPED, 'the Orba answers again: the plain stop reason');
    await assert.rejects(dev.set('tempo', 9000), /Read-only/);
    await assert.rejects(dev.holdForFiles(REASON), /Read-only/, 'no install or load before the check');
    const c = await dev.holdForFiles(CHECK, { forHealthCheck: true });
    await c.release();
    assert.equal(dev.mode, 'control');
    assert.equal(dev._transferStopReason, null);
    assert.equal(await dev.set('tempo', 9500), 9500);
  } finally { dev._stopPolling(); }
});

// device-safety-3 / regressions-2
test('a replug during the hold is read even when the transfer stopped: ready again, still read-only, the health check may hold', async () => {
  const { dev, t } = await controlDevice();
  try {
    const h = await dev.holdForFiles(REASON);
    dev.panic();
    t.sentToParts.length = 0;
    t.emit('disconnected');
    assert.equal(dev.status, 'searching');
    t.emit('connected', t.ports);
    const n = t.requests.length;
    await wait(20);
    assert.equal(t.requests.length, n, 'nothing read while held');
    assert.equal(dev._reconnectPending, true);
    assert.deepEqual(await h.release({ stopped: 'timeout: port changed' }), { mode: 'observe', modeReason: TRANSFER_STOPPED });
    assert.equal(dev.status, 'ready', 'not left searching while the Orba is plugged in');
    assert.equal(dev._reconnectPending, false);
    const after = t.requests.slice(n);
    assert.equal(after.filter(p => p[0] === 0x02).length, CONNECT_READS, 'only the reconnect read (a stop reads nothing of its own)');
    assert.equal(after.filter(p => p[0] !== 0x02).length, 0, 'nothing written');
    assert.ok(dev._pollTimer, 'polling as after any replug');
    assert.equal(t.sentToParts.length, 4 * 130, 'the panic pressed during the hold goes out');
    assert.equal(dev.mode, 'observe');
    assert.equal(dev.modeReason, TRANSFER_STOPPED);
    await assert.rejects(dev.set('tempo', 9000), /Read-only/);
    await assert.rejects(dev.holdForFiles(REASON), /Read-only/);
    const c = await dev.holdForFiles(CHECK, { forHealthCheck: true });
    await c.release();
    assert.equal(dev.mode, 'control');
  } finally { dev._stopPolling(); }
});

// device-safety-2
test('noteTransferStopped (a stop latched before this start): read-only from the first connect on; only the health check brings control back', async () => {
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const dev = new OrbaDevice(t);
  const modes = [];
  dev.on('mode', m => modes.push(m));
  dev.noteTransferStopped();
  assert.equal(dev.mode, 'observe');
  assert.equal(dev.modeReason, TRANSFER_STOPPED);
  try {
    await dev.init();
    await until(() => dev.status === 'ready' && dev._pollTimer);
    assert.ok(dev.baseline, 'the safety baseline was taken');
    assert.ok(!modes.includes('control'), 'control never came on');
    assert.equal(dev.mode, 'observe');
    assert.equal(dev.modeReason, TRANSFER_STOPPED);
    const n = t.requests.length;
    await assert.rejects(dev.set('tempo', 9000), /Read-only/);
    await assert.rejects(dev.selectPreset('bass', BASS_STOCK), /Read-only/);
    await assert.rejects(dev.transport('play'), /Read-only/);
    assert.equal(t.requests.slice(n).filter(p => p[0] === 0x03).length, 0, 'no SET at all');
    await assert.rejects(dev.holdForFiles(REASON), /Read-only/, 'no install or load before the check');
    dev.noteTransferStopped();                    // the engine calls it at every latch sync
    assert.ok(dev._pollTimer, 'idempotent: polling is left alone');
    assert.equal(modes.filter(m => m === 'observe').length, 1, 'no repeated mode change');
    const c = await dev.holdForFiles(CHECK, { forHealthCheck: true });
    await c.release();
    assert.equal(dev.mode, 'control');
    assert.equal(dev._transferStopReason, null);
  } finally { dev._stopPolling(); }

  // In control: read-only at once. Noted during another hold: its clean release keeps read-only.
  const r = await controlDevice();
  try {
    r.dev.noteTransferStopped();
    assert.equal(r.dev.mode, 'observe');
    assert.equal(r.dev.modeReason, TRANSFER_STOPPED);
    assert.equal(r.dev._pollTimer, null);
    const c = await r.dev.holdForFiles(CHECK, { forHealthCheck: true });
    await c.release();
    assert.equal(r.dev.mode, 'control');
    r.dev._stopPolling();
    const h = await r.dev.holdForFiles(REASON);
    r.dev.noteTransferStopped();
    assert.equal(r.dev.modeReason, REASON, 'the hold reason stays while held');
    assert.deepEqual(await h.release(), { mode: 'observe', modeReason: TRANSFER_STOPPED }, 'not back to control');
  } finally { r.dev._stopPolling(); }

  // A baseline problem stays shown and keeps the check out; once the baseline is taken, the stop still keeps control off.
  let fail = true;
  const host = { getBaseline: async () => { if (fail) throw new Error('disk busy'); return null; }, saveBaseline: async b => b };
  const t2 = new MockTransport({ files: { latencyMs: 0 } });
  const d2 = new OrbaDevice(t2, { host });
  const modes2 = [];
  d2.on('mode', m => modes2.push(m));
  try {
    d2.noteTransferStopped();
    await d2.init();
    await until(() => d2.status === 'ready' && d2._pollTimer);
    assert.match(d2.modeReason, /baseline could not be read/);
    d2.noteTransferStopped();
    assert.match(d2.modeReason, /baseline could not be read/, 'a baseline problem stays shown');
    await assert.rejects(d2.holdForFiles(CHECK, { forHealthCheck: true }), /Read-only/, 'no check without a baseline');
    fail = false;
    t2.emit('disconnected');
    t2.emit('connected', t2.ports);
    await until(() => d2.status === 'ready' && d2.baseline && d2._pollTimer);
    assert.ok(!modes2.includes('control'), 'control never came on');
    assert.equal(d2.modeReason, TRANSFER_STOPPED);
  } finally { d2._stopPolling(); }
});

test('a reconnect during the hold is read only after the release', async () => {
  const { dev, t } = await controlDevice();
  try {
    const h = await dev.holdForFiles(REASON);
    const n = t.requests.length;
    t.emit('connected', t.ports);
    await wait(20);
    assert.equal(t.requests.length, n, 'nothing read while held');
    assert.equal(dev._reconnectPending, true);
    await h.release();
    assert.equal(t.requests.slice(n).filter(p => p[0] === 0x02).length, READ_ALL + CONNECT_READS, 'the release read + the reconnect read');
    assert.equal(dev._reconnectPending, false);
    assert.equal(dev.status, 'ready');
    assert.equal(dev.mode, 'control');
  } finally { dev._stopPolling(); }
});

test('setPartOrder is stubbed while held and restored on release', async () => {
  const { dev, t } = await controlDevice();
  try {
    const calls = [];
    t.setPartOrder = order => calls.push(order);   // a spy as an own property
    const h = await dev.holdForFiles(REASON);
    assert.throws(() => dev.t.setPartOrder(['drum', 'bass', 'chord', 'lead']), { message: `The Orba is busy: ${REASON}` });
    assert.equal(calls.length, 0);
    await h.release();
    dev.t.setPartOrder(['drum', 'bass', 'chord', 'lead']);
    assert.deepEqual(calls, [['drum', 'bass', 'chord', 'lead']]);

    delete t.setPartOrder;                         // the prototype method comes back too
    const h2 = await dev.holdForFiles(REASON);
    assert.ok(Object.hasOwn(t, 'setPartOrder'));
    await h2.release();
    assert.ok(!Object.hasOwn(t, 'setPartOrder'));
    assert.equal(t.setPartOrder, MockTransport.prototype.setPartOrder);
  } finally { dev._stopPolling(); }
});

test('holdForFiles refuses: not connected, read-only, already held, looper timing, calls that never finish', async () => {
  const idle = new OrbaDevice(new MockTransport({ files: { latencyMs: 0 } }));
  await assert.rejects(idle.holdForFiles(REASON), /not connected/);
  assert.equal(idle.held, null);

  const { dev, t } = await controlDevice({ holdDrainMs: 60 });
  try {
    dev._stopPolling();
    await assert.rejects(dev.holdForFiles(''), /reason/);
    dev.pausePolling(500);
    await assert.rejects(dev.holdForFiles(REASON), /The Orba is busy: the looper/);
    assert.equal(dev.held, null);
    dev._pollPausedUntil = 0;
    const h = await dev.holdForFiles(REASON);
    await assert.rejects(dev.holdForFiles(CHECK), { message: `The Orba is busy: ${REASON}` });
    await assert.rejects(dev.holdForFiles(CHECK, { forHealthCheck: true }), /busy/);
    await h.release();
    dev._stopPolling();

    // A write whose reply does not come within holdDrainMs: the hold gives up and nothing changes.
    let answer = null;
    const real = t.request.bind(t);
    t.request = (p, o) => (p[0] === 0x03 ? new Promise(r => { answer = () => r(real(p, o)); }) : real(p, o));
    const pending = dev.set('tempo', 9000);
    await assert.rejects(dev.holdForFiles(REASON), /still running/);
    assert.equal(dev.held, null);
    assert.equal(dev.mode, 'control');
    assert.ok(dev._pollTimer, 'polling is back');
    assert.ok(!Object.hasOwn(t, 'setPartOrder'));
    answer();
    assert.equal(await pending, 9000, 'the write finishes normally');
  } finally { dev._stopPolling(); }
});

test('noteBassLoaded journals the new Bass; U refuses it unless the earlier sound is known', async () => {
  const allowedByPart = { song: new Set(stock.songs.map(s => s.filename)) };
  for (const p of PART_KEYS) allowedByPart[p] = new Set(stock.presets[p].map(x => x.filename));
  const allowedFiles = new Set(Object.values(allowedByPart).flatMap(s => [...s]));
  const mine = `Mine_${U}.artipreset`;
  const pick = e => ({ id: e.id, label: e.label, before: e.before, after: e.after });

  const { dev, t } = await controlDevice({ allowedFiles, allowedByPart });
  try {
    dev._stopPolling();
    await dev.set('tempo', 9500);                  // an older change that U must not reach past the load
    dev.noteBassLoaded({ presetName: mine });
    assert.deepEqual(pick(dev.journal.at(-1)), { id: 'preset.bass', label: 'Bass sound (new)', before: null, after: mine });
    assert.equal(dev.loadedFiles.bass, null);
    t.writes.length = 0;
    await assert.rejects(dev.undo(), { message: NEW_SOUND_NO_UNDO });
    assert.equal(t.writes.length, 0, 'nothing written');
    assert.equal(dev.journal.at(-1).after, mine, 'the entry stays');
    assert.equal(dev.state.tempo, 9500);
    assert.throws(() => dev.noteBassLoaded({}), /preset file name/);
  } finally { dev._stopPolling(); }

  const r = await controlDevice({ allowedFiles, allowedByPart });
  try {
    r.dev._stopPolling();
    const bass = stock.presets.bass.map(x => x.filename).find(f => f === BASS_STOCK) || stock.presets.bass[0].filename;
    await r.dev.selectPreset('bass', bass);
    r.dev.noteBassLoaded({ presetName: mine });
    assert.equal(r.dev.journal.at(-1).before, bass, 'a stock Bass this app loaded can be put back');
    assert.equal(r.dev.loadedFiles.bass, null);
    r.t.regs.bassName = 'Mine';
    const e = await r.dev.undo();
    assert.equal(e.after, mine);
    assert.equal(r.dev.state.bassName, bass.replace(/_[0-9a-f]{32}\.\w+$/i, ''));
    assert.equal(r.dev.loadedFiles.bass, bass);

    r.dev.loadedFiles.bass = `INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset`;   // not allowlisted
    r.dev.noteBassLoaded({ presetName: mine });
    assert.equal(r.dev.journal.at(-1).before, null);
  } finally { r.dev._stopPolling(); }
});

// Own sounds for Lead and Chord (ownparts.js): noteSoundLoaded is noteBassLoaded for any of the three parts.
test('noteSoundLoaded journals a new Lead or Chord sound as preset.<part>; U refuses it in that part\'s words; a later load of the part lifts it', async () => {
  const allowedByPart = { song: new Set(stock.songs.map(s => s.filename)) };
  for (const p of PART_KEYS) allowedByPart[p] = new Set(stock.presets[p].map(x => x.filename));
  const allowedFiles = new Set(Object.values(allowedByPart).flatMap(s => [...s]));
  const mine = `Mine_${U}.artipreset`;
  const pick = e => ({ id: e.id, label: e.label, before: e.before, after: e.after, newSound: e.newSound });
  assert.equal(newSoundNoUndo('bass'), NEW_SOUND_NO_UNDO, 'the Bass words are the ones U always gave');
  assert.equal(newSoundNoUndo('lead'), 'This load cannot be undone with U. Load your old Lead from My sounds or the Sounds screen.');
  assert.equal(newSoundNoUndo('chord'), 'This load cannot be undone with U. Load your old Chord from My sounds or the Sounds screen.');
  for (const [part, word] of [['lead', 'Lead'], ['chord', 'Chord']]) {
    const { dev, t } = await controlDevice({ allowedFiles, allowedByPart });
    try {
      dev._stopPolling();
      const tempo0 = dev.state.tempo;
      await dev.set('tempo', tempo0 === 9500 ? 9600 : 9500);   // an older change that U must not reach past the load
      dev.noteSoundLoaded(part, { presetName: mine });
      assert.deepEqual(pick(dev.journal.at(-1)), { id: `preset.${part}`, label: `${word} sound (new)`, before: null, after: mine, newSound: true }, part);
      assert.equal(dev.loadedFiles[part], null);
      t.writes.length = 0;
      await assert.rejects(dev.undo(), { message: newSoundNoUndo(part) }, part);
      assert.equal(t.writes.length, 0, 'nothing written');
      assert.equal(dev.journal.at(-1).after, mine, 'the entry stays');
      // A load of another part does not lift it; a load of its own part (the way back, sound.load) does.
      await dev.selectPreset('bass', BASS_STOCK);
      assert.equal((await dev.undo()).skipped, true, 'the Bass load (its earlier sound is unknown)');
      await assert.rejects(dev.undo(), { message: newSoundNoUndo(part) }, `${part}: a Bass load does not lift it`);
      const back = stock.presets[part][0].filename;
      await dev.selectPreset(part, back);
      assert.equal(dev.journal.find(j => j.after === mine).newSound, false, 'lifted by the load of its part');
      assert.equal((await dev.undo()).skipped, true, 'the way back: its earlier sound (the new one) cannot be selected');
      const u2 = await dev.undo();
      assert.deepEqual([u2.skipped, u2.after], [true, mine], 'the new-sound entry is passed now');
      assert.equal((await dev.undo()).id, 'tempo', 'the older change is reached again');
      assert.equal(dev.state.tempo, tempo0);
    } finally { dev._stopPolling(); }
  }
  // A Lead this app loaded through selectPreset is the way back for U; the Bass entry is not touched.
  const r = await controlDevice({ allowedFiles, allowedByPart });
  try {
    r.dev._stopPolling();
    const lead = stock.presets.lead[0].filename;
    await r.dev.selectPreset('lead', lead);
    r.dev.noteSoundLoaded('lead', { presetName: mine });
    assert.equal(r.dev.journal.at(-1).before, lead);
    assert.equal(r.dev.loadedFiles.lead, null);
    const e = await r.dev.undo();
    assert.equal(e.after, mine);
    assert.equal(r.dev.loadedFiles.lead, lead, 'U put the Lead back');
    // refused: no part of My sounds, or no preset file name; nothing journaled
    const n = r.dev.journal.length;
    for (const bad of ['drum', 'song', '__proto__', 'Lead', undefined]) assert.throws(() => r.dev.noteSoundLoaded(bad, { presetName: mine }), /needs Bass, Lead or Chord/, String(bad));
    assert.throws(() => r.dev.noteSoundLoaded('chord', {}), /preset file name/);
    assert.equal(r.dev.journal.length, n);
  } finally { r.dev._stopPolling(); }
});

// --- drumkit --- (review fix 2026-12-08)
test('noteDrumLoaded: the stock kit the engine found is the way back for U; with none, U refuses in Drum kit words', async () => {
  const allowedByPart = { song: new Set(stock.songs.map(s => s.filename)) };
  for (const p of PART_KEYS) allowedByPart[p] = new Set(stock.presets[p].map(x => x.filename));
  const allowedFiles = new Set(Object.values(allowedByPart).flatMap(s => [...s]));
  const kit = `MyKit1_${U}.artipreset`;
  const drum = stock.presets.drum[0].filename;
  const { dev, t } = await controlDevice({ allowedFiles, allowedByPart });
  try {
    dev._stopPolling();
    dev.noteDrumLoaded({ presetName: kit });
    assert.equal(dev.journal.at(-1).before, null);
    t.writes.length = 0;
    await assert.rejects(dev.undo(), { message: NEW_KIT_NO_UNDO });
    assert.match(NEW_KIT_NO_UNDO, /Drum kit/);
    assert.doesNotMatch(NEW_KIT_NO_UNDO, /Bass/);
    assert.equal(t.writes.length, 0, 'nothing written');
    dev.noteDrumLoaded({ presetName: kit, before: 'Odd name.artipreset' });
    assert.equal(dev.journal.at(-1).before, null, 'a file that cannot be selected is never the way back');
    dev.noteDrumLoaded({ presetName: kit, before: drum });
    assert.equal(dev.journal.at(-1).before, drum, 'the stock kit the Orba showed before');
    const e = await dev.undo();
    assert.equal(e.after, kit);
    assert.equal(dev.loadedFiles.drum, drum, 'U put the stock kit back');
  } finally { dev._stopPolling(); }
});

// regressions-3
test('U after a new Bass and then a later Bass load: the block lifts, so U reaches older changes again', async () => {
  const allowedByPart = { song: new Set(stock.songs.map(s => s.filename)) };
  for (const p of PART_KEYS) allowedByPart[p] = new Set(stock.presets[p].map(x => x.filename));
  const allowedFiles = new Set(Object.values(allowedByPart).flatMap(s => [...s]));
  const mine = `Mine_${U}.artipreset`;
  const bass = stock.presets.bass.map(x => x.filename).find(f => f === BASS_STOCK) || stock.presets.bass[0].filename;
  const lead = stock.presets.lead[0].filename;
  const { dev } = await controlDevice({ allowedFiles, allowedByPart });
  try {
    dev._stopPolling();
    const tempo0 = dev.state.tempo;
    await dev.set('tempo', tempo0 === 9500 ? 9600 : 9500);   // an older change
    dev.noteBassLoaded({ presetName: mine });
    await dev.selectPreset('lead', lead);                    // another part: the new Bass is still loaded
    assert.equal((await dev.undo()).skipped, true, 'the Lead load (its earlier sound is unknown)');
    await assert.rejects(dev.undo(), { message: NEW_SOUND_NO_UNDO }, 'a load of another part does not lift it');
    await dev.selectPreset('bass', bass);                    // "Put the old Bass back" (sound.load)
    const u1 = await dev.undo();
    assert.equal(u1.skipped, true, 'the put-back: its earlier sound (the new one) cannot be selected');
    const u2 = await dev.undo();
    assert.equal(u2.skipped, true, 'the new-sound entry is passed now');
    assert.equal(u2.after, mine);
    const u3 = await dev.undo();
    assert.equal(u3.id, 'tempo');
    assert.equal(dev.state.tempo, tempo0, 'the older change is undone');
    assert.equal(dev.journal.length, 0);
  } finally { dev._stopPolling(); }
});

// P4b2b (P4B-PLAN 2.15; SPEC 6.4, plan open question 5): the remove's hold reason holds and releases like the others.
test('P4b2b holdForFiles(HOLD_REASONS.remove) holds and releases like every other reason; device.held is that text', async () => {
  const { HOLD_REASONS, VERIFY_HOLD_REASON } = await import('../src/renderer/soundtransfer.js');
  assert.equal(HOLD_REASONS.remove, 'Removing a sound');
  assert.ok(HOLD_REASONS.remove.length <= 28, 'short enough for the grid’s read-only line');
  assert.deepEqual(Object.keys(HOLD_REASONS), ['install', 'load', 'check', 'list', 'remove']);
  const { dev, t } = await controlDevice();
  try {
    for (const reason of [...Object.values(HOLD_REASONS), VERIFY_HOLD_REASON]) {
      assert.ok(dev._pollTimer, `${reason}: polling runs before the hold`);
      const h = await dev.holdForFiles(reason);
      assert.equal(dev.held, reason);
      assert.deepEqual([dev.mode, dev.modeReason, dev._pollTimer], ['observe', reason, null], reason);
      await assert.rejects(dev.set('tempo', 9000), { message: `The Orba is busy: ${reason}` });
      await assert.rejects(dev.holdForFiles(HOLD_REASONS.remove), { message: `The Orba is busy: ${reason}` }, 'one hold at a time');
      assert.equal(dev.sendToPart('lead', [0x90, 60, 100]), false, `${reason}: no notes while held`);
      const r = await h.release();
      assert.equal(r.mode, 'control', reason);
      assert.deepEqual([dev.held, dev.mode], [null, 'control'], reason);
      assert.ok(dev._pollTimer, `${reason}: polling is back`);
      assert.ok(!Object.hasOwn(t, 'setPartOrder'), reason);
    }
  } finally { dev._stopPolling(); }
});
