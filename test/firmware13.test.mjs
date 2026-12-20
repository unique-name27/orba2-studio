// Firmware 1.3 (feedback 2026-12-19, a tester on 1.3.1: every key came out pentatonic). The firmware version read
// (GET 01@0001) and each part's own scale on the Orba (03@0038 Lead, 0039 Chord, 003A Bass), both taken from Artiphon
// Connect 1.0.670 (docs/RESEARCH.md "Firmware 1.3 scale"). The rule under test: nothing gated on firmware 1.3 is ever
// read or written on an Orba that does not report 1.3.0 or later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REG, REGISTERS, SYSTEM_INFO, decodeFirmware, firmwareAtLeast, encodeValue, PART_SCALE_NAMES } from '../src/core/registers.js';
import { OrbaDevice } from '../src/core/device.js';
import { MockTransport } from '../src/core/mock.js';
import { buildCommand } from '../src/core/vendor/orba-protocol.js';
import { webAllows } from '../src/core/webguard.js';
import { partScaleValue, partScaleKind, partScaleWords, PART_SCALE_KINDS } from '../src/renderer/leadwords.js';

const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join(' ');
const settle = () => new Promise(r => setTimeout(r, 0));
const SCALE_ADDRS = [0x0038, 0x0039, 0x003a];
const touchesScale = p => p[1] === 0x03 && SCALE_ADDRS.includes((p[2] << 8) | p[3]);

async function controlDevice(transportOpts = {}) {
  const t = new MockTransport({ layout: 'single', ...transportOpts });
  const dev = new OrbaDevice(t);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await settle();
  dev._stopPolling();
  return { dev, t };
}

test('registers: the version read and the three per-part scale registers, as Connect sends them', () => {
  assert.deepEqual({ ...SYSTEM_INFO }, { domain: 0x01, addr: 0x0001 });
  assert.ok(!REGISTERS.some(r => r.domain === 0x01 && r.addr === 0x0001), 'the version is not a register of the read sweep');
  for (const [p, addr] of [['lead', 0x38], ['chord', 0x39], ['bass', 0x3a]]) {
    const r = REG[`partScale.${p}`];
    assert.equal(r.domain, 0x03);
    assert.equal(r.addr, addr);
    assert.deepEqual([...r.minFirmware], [1, 3, 0]);
    assert.deepEqual(r.values, [1, 2, 3, 4, 5], 'never 0: Connect never writes it');
    assert.throws(() => encodeValue(r, 0), /not in/);
    assert.deepEqual(encodeValue(r, 3), [3]);
  }
  assert.equal(REG['partScale.drum'], undefined, 'Drum has none');
  // Connect's own example: Lead = Major Pentatonic, msgId 0.
  assert.equal(hex(buildCommand([0x03, 0x03, 0x00, 0x38, 0x03], 0)), 'f0 00 02 03 00 00 50 60 40 01 00 70 0c 10 46 17 f7');
  assert.equal(hex(buildCommand([0x02, 0x01, 0x00, 0x01], 0)), 'f0 00 02 03 00 00 40 40 40 00 00 02 48 48 0d f7');
  assert.equal(PART_SCALE_NAMES[5], 'Chromatic');
});

test('decodeFirmware and firmwareAtLeast', () => {
  assert.deepEqual(decodeFirmware([1, 3, 1, 0, 0]), { major: 1, minor: 3, patch: 1, text: '1.3.1' });
  assert.equal(decodeFirmware([1, 3, 1]), null, 'Connect wants exactly 5 bytes');
  assert.equal(decodeFirmware([1, 3, 1, 0, 0, 0]), null);
  assert.equal(decodeFirmware([1, 3, 0x80, 0, 0]), null);
  // The last two bytes are not part of the version (Connect ignores them): any byte, such as a build number (review 2026-12-19).
  assert.equal(decodeFirmware([1, 3, 1, 0x9c, 0xff])?.text, '1.3.1');
  assert.equal(decodeFirmware([1, 3, 1, 0x100, 0]), null);
  assert.equal(decodeFirmware(null), null);
  const v = (major, minor, patch) => ({ major, minor, patch });
  for (const [fw, ok] of [[v(1, 3, 0), true], [v(1, 3, 1), true], [v(2, 0, 0), true], [v(1, 2, 3), false], [v(1, 1, 17), false], [v(0, 9, 9), false]]) {
    assert.equal(firmwareAtLeast(fw, [1, 3, 0]), ok, JSON.stringify(fw));
  }
  assert.equal(firmwareAtLeast(null, [1, 3, 0]), false, 'an unknown version is never enough');
  assert.equal(firmwareAtLeast(v(1, 3, NaN), [1, 3, 0]), false);
});

test('firmware 1.1.17: the version is read first, and nothing about the per-part scale ever goes out', async () => {
  const { dev, t } = await controlDevice();
  assert.deepEqual(t.requests[0], [0x02, 0x01, 0x00, 0x01], 'the version read comes first');
  assert.equal(dev.firmware.text, '1.1.17');
  assert.equal(dev.state.firmware, '1.1.17');
  assert.equal(dev.supports('partScale.lead'), false);
  assert.equal(dev.supports('tempo'), true);
  await dev.readAll();
  await assert.rejects(dev.set('partScale.lead', 3), /needs firmware 1\.3 or later.*nothing was sent/);
  await assert.rejects(dev.read('partScale.bass'), /needs newer firmware/);
  assert.equal(t.requests.filter(touchesScale).length, 0, 'never sent');
  assert.deepEqual(t.rejected, [], 'the simulated Orba refused nothing');
  assert.equal(dev.state['partScale.lead'], undefined);
});

test('an Orba that does not answer the version read: unknown, nothing gated is sent, it still connects', async () => {
  const { dev, t } = await controlDevice({ firmware: 'none' });
  assert.equal(dev.firmware, null);
  assert.equal(dev.state.firmware, null);
  assert.equal(dev.status, 'ready');
  await dev.readAll();
  assert.equal(t.requests.filter(touchesScale).length, 0);
});

test('firmware 1.3.1: the three are read; a change sends one byte, reads it back, and U puts it back', async () => {
  const { dev, t } = await controlDevice({ firmware: [1, 3, 1] });
  assert.equal(dev.firmware.text, '1.3.1');
  for (const p of ['lead', 'chord', 'bass']) { assert.equal(dev.supports(`partScale.${p}`), true); assert.equal(dev.state[`partScale.${p}`], 3); }
  t.writes.length = 0;
  assert.equal(await dev.set('partScale.lead', 1), 1);
  assert.deepEqual(t.writes, [{ domain: 0x03, addr: 0x0038, bytes: [1] }], 'one SET, no commit');
  assert.equal(dev.journal.at(-1).id, 'partScale.lead');
  await dev.undo();
  assert.equal(dev.state['partScale.lead'], 3);
  assert.deepEqual(t.writes.at(-1), { domain: 0x03, addr: 0x0038, bytes: [3] });
  assert.deepEqual(t.rejected, []);
  // Never part of a snapshot, a scene or Restore original settings.
  assert.ok(!Object.keys(dev.snapshot()).some(k => k.startsWith('partScale.')));
});

test('the Play screen choices map to the values Connect sends', () => {
  assert.deepEqual(PART_SCALE_KINDS.map(k => k.value), ['pentatonic', 'diatonic', 'chromatic']);
  assert.deepEqual(['pentatonic', 'diatonic', 'chromatic'].map(k => partScaleValue(k, 0)), [3, 1, 5], 'Major');
  assert.deepEqual(['pentatonic', 'diatonic', 'chromatic'].map(k => partScaleValue(k, 1)), [4, 2, 5], 'Natural Minor');
  assert.deepEqual(['pentatonic', 'diatonic', 'chromatic'].map(k => partScaleValue(k, 6)), [3, 1, 5], 'any other scale: the button id unchanged');
  assert.equal(partScaleValue('nope', 0), null);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(partScaleKind), [null, 'diatonic', 'diatonic', 'pentatonic', 'pentatonic', 'chromatic', null]);
  assert.equal(partScaleWords('chord', 4), 'Chord on the Orba: Minor pentatonic.');
});

test('the web version may read the firmware version', () => {
  assert.equal(webAllows([0x02, 0x01, 0x00, 0x01]), true);
  assert.equal(webAllows([0x03, 0x01, 0x00, 0x01, 0]), false, 'never written');
});

// Review findings, 2026-12-19.
test('U past a part-scale change that cannot be put back: skipped, and older changes undo again', async () => {
  const { dev, t } = await controlDevice({ firmware: [1, 3, 1] });
  t.regs['partScale.lead'] = 0;   // the Orba's own default, never written by the app
  await dev.readAll();
  await dev.set('tempo', 9000);
  await dev.set('partScale.lead', 3);
  const n = t.writes.length;
  const r = await dev.undo();
  assert.equal(r.skipped, true);
  assert.equal(t.writes.length, n, 'nothing written for it');
  await dev.undo();
  assert.equal(t.regs.tempo, 12000, 'the older change undid');
});

test('U past a part-scale change after an older Orba is plugged in: skipped, nothing sent', async () => {
  const { dev, t } = await controlDevice({ firmware: [1, 3, 1] });
  await dev.set('partScale.chord', 5);
  t.firmware = [1, 1, 17];
  t.emit('connected', t.ports);
  await new Promise(r => dev.on('status', s => { if (s === 'ready') r(); }));
  assert.equal(dev.supports('partScale.chord'), false);
  assert.equal(dev.state['partScale.chord'], undefined, 'the earlier Orba’s value is gone');
  const before = t.requests.length;
  assert.equal((await dev.undo()).skipped, true);
  assert.equal(t.requests.slice(before).filter(touchesScale).length, 0);
  assert.deepEqual(t.rejected, []);  dev._stopPolling();
});

test('a port change during a file hold: the release read sends nothing gated to the (maybe other) Orba', async () => {
  const { dev, t } = await controlDevice({ firmware: [1, 3, 1] });
  const h = await dev.holdForFiles('Sending a sound.');
  t.firmware = [1, 1, 17];
  const n = t.requests.length;
  t.emit('connected', t.ports);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(dev.firmware, null, 'forgotten at once');
  await h.release();
  await new Promise(r => setTimeout(r, 50));
  assert.equal(t.requests.slice(n).filter(touchesScale).length, 0);
  assert.deepEqual(t.rejected, []);
  assert.equal(dev.firmware.text, '1.1.17', 'read again by the deferred connect');  dev._stopPolling();
});

test('a connect superseded by a newer one never says ready: only the newest run does', async () => {
  const t = new MockTransport({ layout: 'single' });
  const dev = new OrbaDevice(t);
  const seen = [];
  dev.on('status', s => seen.push(s));
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  t.emit('connected', t.ports);   // a second 'connected' right away, as a 1.0.x Orba's late outputs cause
  await on;
  await new Promise(r => setTimeout(r, 300));
  dev._stopPolling();
  assert.equal(seen.filter(s => s === 'ready').length, 1, seen.join(','));
  assert.equal(dev.status, 'ready');
  // (On the real transport the older run's reads are also refused with 'port changed'; the mock answers them.)
});

test('firmware 1.3.1 that refuses or ignores the per-part scale reads: it still connects in control, with the box hidden (review 2026-12-19)', { timeout: 60000 }, async () => {
  for (const how of ['error reply', 'no reply']) {
    const t = new MockTransport({ layout: 'single', firmware: [1, 3, 1] });
    for (const a of SCALE_ADDRS) {
      t.fault(MockTransport.match(0x02, 0x03, a), how === 'error reply' ? { mode: 'reply', reply: [0x01, 0x00, 0x02], times: Infinity } : { mode: 'drop-reply', times: Infinity });
    }
    const dev = new OrbaDevice(t);
    const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
    await dev.init();
    await on;
    await settle();
    dev._stopPolling();
    assert.equal(dev.status, 'ready', how);
    assert.equal(dev.mode, 'control', how);
    assert.equal(dev.firmware.text, '1.3.1');
    for (const p of ['lead', 'chord', 'bass']) {
      assert.equal(dev.supports(`partScale.${p}`), false, `${how}: ${p} hidden`);
      assert.equal(dev.state[`partScale.${p}`], undefined);
    }
    assert.deepEqual(dev.gatedUnreadable().sort(), ['partScale.bass', 'partScale.chord', 'partScale.lead']);
    const asked = t.requests.filter(touchesScale).length;
    await dev.readAll();
    assert.equal(t.requests.filter(touchesScale).length, asked, `${how}: not asked again until the version is read again`);
    assert.equal(dev.mode, 'control', `${how}: a resync keeps Control on`);
    await assert.rejects(dev.set('partScale.lead', 3), /nothing was sent/);
    assert.equal(t.writes.filter(w => w.domain === 0x03 && SCALE_ADDRS.includes(w.addr)).length, 0);
  }
});
