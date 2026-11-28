// Unit tests for the protocol layer and the safety allowlist (no hardware needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCommand, decodeMessage } from '../src/core/vendor/orba-protocol.js';
import { REG, REGISTERS, encodeValue, decodeValue } from '../src/core/registers.js';
import { OrbaDevice } from '../src/core/device.js';
import { MockTransport } from '../src/core/mock.js';

const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join(' ');

test('SysEx framing matches the spec example', () => {
  assert.equal(hex(buildCommand([0x03, 0x01, 0x00, 0x03, 0x00], 0x60)), 'f0 00 02 03 00 03 50 60 40 00 00 06 00 18 0c 1d f7');
  const m = decodeMessage(buildCommand([0x02, 0x07, 0x00, 0x07], 0x11));
  assert.equal(m.msgId, 0x11);
  assert.deepEqual(m.payload, [0x02, 0x07, 0x00, 0x07]);
  assert.ok(m.crcOk);
});

test('every wire byte inside SysEx has bit 7 clear', () => {
  const msg = buildCommand([0x03, 0x02, 0x50, 0x1b, 0xff, 0x00, 0x01, 0x04], 0xfe);
  for (const b of msg.slice(1, -1)) assert.ok(b < 0x80);
});

test('allowlist has no duplicate addresses', () => {
  const seen = new Set();
  for (const r of REGISTERS) {
    const k = `${r.domain}:${r.addr}`;
    assert.ok(!seen.has(k), `duplicate ${r.id}`);
    seen.add(k);
  }
});

test('encodeValue rejects out-of-range and read-only writes', () => {
  assert.throws(() => encodeValue(REG.battery, 50), /read-only/);
  assert.throws(() => encodeValue(REG.scale, 11), />/);
  assert.throws(() => encodeValue(REG.midiMode, 3), /not in/);
  assert.throws(() => encodeValue(REG.tempo, 100), /</);
  assert.deepEqual(encodeValue(REG.tempo, 12000), [0x2e, 0xe0]);
  assert.deepEqual(encodeValue(REG['fx.drum.reverb'], 255), [0xff, 0x00, 0x01, 0x04]);
});

test('decodeValue handles names with stale bytes after the NUL', () => {
  const bytes = [...'Orba 2 Song'].map(c => c.charCodeAt(0)).concat([0, 0x6c, 0x74]);
  assert.equal(decodeValue(REG.songName, bytes), 'Orba 2 Song');
});

import { padTable, keyRegisterValue, isValidPadTable } from '../src/core/scales.js';

test('pad tables match the captured C-major maps', () => {
  assert.equal(hex(padTable('lead', 0, 0)), '3c 3e 40 43 45 48 4a 4c');
  assert.equal(hex(padTable('chord', 0, 0)), '30 32 34 35 37 39 3b 3c');
  assert.equal(hex(padTable('bass', 0, 0)), '30 32 34 35 37 39 3b 3c');
  for (let s = 0; s < 11; s++) for (let k = 0; k < 12; k++) for (const p of ['lead', 'chord', 'bass']) assert.ok(isValidPadTable(padTable(p, k, s)));
  assert.equal(keyRegisterValue(24, 2), 26);
  assert.equal(keyRegisterValue(0, 7), 7);
});

async function readyDevice() {
  const t = new MockTransport();
  const dev = new OrbaDevice(t);
  await dev.init();
  await new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  return { dev, t };
}

test('no writes before the baseline; key/scale writes labels and committed tables (mock)', async () => {
  const t = new MockTransport();
  const dev = new OrbaDevice(t);
  await assert.rejects(dev.set('tempo', 9000), /not connected|Read-only/);
  dev._stopPolling();
  const r = await readyDevice();
  await r.dev.setKeyScale(2, 6);   // D Dorian
  assert.equal(r.dev.state.key, 26);
  assert.equal(r.dev.state.scale, 6);
  assert.equal(r.t.scaleCommits, 3);
  assert.equal(hex(r.t.padTables[0x0009]), hex(padTable('chord', 2, 6)));
  await r.dev.undo();
  assert.equal(r.dev.state.key, 24);
  assert.equal(r.dev.state.scale, 0);
  r.dev._stopPolling();
});

test('device reads, writes with read-back, and refuses bad filenames (mock)', async () => {
  const { dev } = await readyDevice();
  assert.equal(dev.state.tempo, 12000);
  await dev.set('tempo', 9500);
  assert.equal(dev.state.tempo, 9500);
  await assert.rejects(dev.set('scale', 42));
  await assert.rejects(dev.selectPreset('lead', '../../evil.artipreset'));
  await dev.selectPreset('lead', 'Ambeeant_3e2ee2535c32487ab9f7675d18e6bc31.artipreset');
  assert.equal(dev.state.leadName, 'Ambeeant');
  dev._stopPolling();
});
