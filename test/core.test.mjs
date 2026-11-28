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

// ---- review fixes: allowlist, transport guard, part allowlist, key/scale checks, snapshots, panic ----
import { readFileSync } from 'node:fs';
import { TRANSPORT_STATE_NAMES, isRecordingState, PART_KEYS } from '../src/core/registers.js';
import { isSnapshotId } from '../src/core/device.js';
import { planTake, validSequence } from '../src/renderer/engines/looper.js';

const stock = JSON.parse(readFileSync(new URL('../src/core/vendor/stock-library.json', import.meta.url), 'utf8'));

const settle = () => new Promise(r => setTimeout(r, 0));
async function controlDevice(opts = {}) {
  const t = new MockTransport();
  const dev = new OrbaDevice(t, opts);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await settle();      // _onConnected starts polling right after control comes on; stop it after that
  dev._stopPolling();
  t.writes.length = 0;
  return { dev, t };
}

test('looper state names: 0 stopped, 2 recording, nothing else named', () => {
  assert.deepEqual({ ...TRANSPORT_STATE_NAMES }, { 0: 'Stopped', 2: 'Recording' });
  assert.equal(TRANSPORT_STATE_NAMES[1], undefined);
  assert.equal(isRecordingState(2), true);
  for (const v of [0, 1, 3, null, undefined, '2']) assert.equal(isRecordingState(v), false);
});

test('speaker, USB layout and pan are read-only; volume/reverb/delay stay writable', () => {
  for (const id of ['speaker', 'usbPortLayout', ...PART_KEYS.map(p => `fx.${p}.pan`)]) {
    assert.equal(REG[id].writable, false, id);
    assert.throws(() => encodeValue(REG[id], 0), /read-only/);
  }
  for (const p of PART_KEYS) for (const k of ['volume', 'reverb', 'delay']) assert.equal(REG[`fx.${p}.${k}`].writable, true);
});

test('erase needs confirmed:true; transport emits and the mock record toggle goes 0 <-> 2', async () => {
  const { dev, t } = await controlDevice();
  const seen = [];
  dev.on('transport', a => seen.push(a));
  await assert.rejects(dev.transport('eraseSong'), /confirm/);
  await assert.rejects(dev.transport('eraseActiveLoop', { confirmed: 'yes' }), /confirm/);
  await assert.rejects(dev.transport('recordFresh'), /unknown/);
  assert.equal(t.writes.length, 0);
  await dev.transport('recordOverdub');
  assert.equal(t.regs.transportState, 2);
  await dev.transport('recordOverdub');
  assert.equal(t.regs.transportState, 0);
  await dev.transport('eraseSong', { confirmed: true });
  assert.deepEqual(seen, ['recordOverdub', 'recordOverdub', 'eraseSong']);
  assert.deepEqual(t.writes.map(w => w.bytes[0]), [0x01, 0x01, 0x03]);
  await new Promise(r => setTimeout(r, 300));   // let the post-command state reads finish
});

test('a sound from another part is refused before anything is sent', async () => {
  const allowedByPart = { song: new Set(stock.songs.map(s => s.filename)) };
  for (const p of PART_KEYS) allowedByPart[p] = new Set(stock.presets[p].map(x => x.filename));
  const allowedFiles = new Set(Object.values(allowedByPart).flatMap(s => [...s]));
  const { dev, t } = await controlDevice({ allowedFiles, allowedByPart });
  const drumFile = stock.presets.drum[0].filename;
  await assert.rejects(dev.selectPreset('lead', drumFile), /does not belong to this part/);
  await assert.rejects(dev.selectPreset('song', stock.presets.lead[0].filename), /odd filename|does not belong/);
  assert.equal(t.writes.length, 0);
  await dev.selectPreset('drum', drumFile);
  assert.ok(t.writes.length >= 2);
});

test('setKeyScale refuses bad input without writing anything; a half-done change is journaled', async () => {
  const { dev, t } = await controlDevice();
  for (const [root, scale] of [[12, 0], [-1, 0], [1.5, 0], ['3', 0], [0, 11], [0, -1], [0, 2.5], [NaN, 0]]) {
    await assert.rejects(dev.setKeyScale(root, scale), /key|scale/i, `${root}/${scale}`);
  }
  assert.equal(t.writes.length, 0);
  assert.equal(dev.journal.length, 0);
  assert.equal(dev.state.key, 24);
  // The chord table write times out after the key, scale and lead table went through.
  const real = t.request.bind(t);
  t.request = async (payload, opts) => {
    if (payload[0] === 0x03 && payload[1] === 0x03 && payload[3] === 0x09) throw new Error('timeout for 03 03 00 09');
    return real(payload, opts);
  };
  await assert.rejects(dev.setKeyScale(2, 6), /timeout/);
  assert.equal(dev.mode, 'observe');
  assert.match(dev.modeReason, /halfway/);
  assert.equal(dev.journal.at(-1).id, 'keyscale');
  assert.deepEqual(dev.journal.at(-1).after, { root: 2, scale: 6 });
  await assert.rejects(dev.set('tempo', 9000), /Read-only/);
});

test('snapshots cover only tempo, metronome, quantize and volume/reverb/delay', async () => {
  const { dev, t } = await controlDevice();
  const expected = ['tempo', 'metronome', ...PART_KEYS.map(p => `quantize.${p}`),
    ...PART_KEYS.flatMap(p => ['volume', 'reverb', 'delay'].map(k => `fx.${p}.${k}`))].sort();
  assert.deepEqual(Object.keys(dev.snapshot()).sort(), expected);
  for (const id of expected) assert.ok(isSnapshotId(id), id);
  for (const id of ['speaker', 'haptics', 'key', 'scale', 'midiMode', 'pitchBendRange', 'usbPortLayout', 'activePart', 'fx.lead.pan']) assert.ok(!isSnapshotId(id), id);
  await dev.applySnapshot({ speaker: 0, haptics: 0, midiMode: 1, key: 30, 'fx.lead.pan': 9, tempo: 9000, 'fx.lead.reverb': 10 });
  assert.equal(t.regs.tempo, 9000);
  assert.equal(t.regs['fx.lead.reverb'], 10);
  assert.equal(t.regs.speaker, 1);
  assert.equal(t.regs.haptics, 1);
  assert.equal(t.regs.midiMode, 0);
  assert.equal(t.regs.key, 24);
  assert.equal(t.regs['fx.lead.pan'], 0);
  assert.deepEqual(t.writes.map(w => `${w.domain}:${w.addr}`), [`${REG.tempo.domain}:${REG.tempo.addr}`, `${REG['fx.lead.reverb'].domain}:${REG['fx.lead.reverb'].addr}`]);
  t.writes.length = 0;
  await assert.rejects(dev.applySnapshot({ tempo: 9100, 'fx.bass.volume': 999 }), />/);
  assert.equal(t.writes.length, 0);   // checked before the first write
});

test('panic sends CC123, CC120 and all 128 note-offs to every part; note-offs pass while connecting', async () => {
  const { dev, t } = await controlDevice();
  t.sentToParts.length = 0;
  dev.panic();
  for (const part of PART_KEYS) {
    const msgs = t.sentToParts.filter(m => m.part === part).map(m => m.bytes.join(','));
    assert.ok(msgs.includes('176,123,0') && msgs.includes('176,120,0'), part);
    for (let n = 0; n < 128; n++) assert.ok(msgs.includes(`128,${n},0`), `${part} ${n}`);
  }
  assert.equal(t.sentToParts.length, 4 * 130);
  dev._setStatus('connecting');
  t.sentToParts.length = 0;
  assert.equal(dev.sendToPart('lead', [0x90, 60, 100]), false);
  assert.equal(dev.sendToPart('lead', [0xb0, 7, 100]), false);
  assert.equal(dev.sendToPart('lead', [0x80, 60, 0]), true);
  assert.equal(dev.sendToPart('lead', [0x90, 60, 0]), true);
  assert.equal(dev.sendToPart('lead', [0xb0, 123, 0]), true);
  assert.equal(dev.sendToPart('lead', [0xb0, 120, 0]), true);
  assert.equal(t.sentToParts.length, 4);
  assert.throws(() => dev.sendToPart('lead', [0xf0, 0, 0xf7]), /channel messages/);
});

test('baseline double read is retried, and control stays off when it keeps changing', async () => {
  // Drum reverb changes on its first reads: the first double read differs, a later one matches.
  const reverb = REG['fx.drum.reverb'];
  const flaky = (flips) => {
    const t = new MockTransport();
    const real = t.request.bind(t);
    let n = 0;
    t.request = async (payload, opts) => {
      if (payload[0] === 0x02 && payload[1] === reverb.domain && ((payload[2] << 8) | payload[3]) === reverb.addr && n < flips) {
        n++;
        t.regs['fx.drum.reverb'] = 100 + (n % 2);
      }
      return real(payload, opts);
    };
    return t;
  };
  const modes = [];
  const dev = new OrbaDevice(flaky(3), { baselineRetryMs: 5 });
  dev.on('mode', (m, why) => modes.push([m, why]));
  const control = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await control;
  await settle();
  dev._stopPolling();
  assert.match(modes[0][1], /Trying again/);
  assert.ok(dev.baseline);

  const dev2 = new OrbaDevice(flaky(1e9), { baselineRetryMs: 5, baselineTries: 2 });
  const gaveUp = new Promise(r => { const off = dev2.on('mode', (m, why) => { if (/kept changing/.test(why || '')) { off(); r(); } }); });
  await dev2.init();
  await gaveUp;
  await new Promise(r => setTimeout(r, 20));
  dev2._stopPolling();
  assert.equal(dev2.mode, 'observe');
  assert.equal(dev2.baseline, null);
});

test('looper timing plan and close-sequence allowlist', () => {
  const p = planTake({ bpm: 120, bars: 4, countInBars: 1, now: 1000, lead: 200 });
  assert.equal(p.beatMs, 500);
  assert.equal(p.downbeat, 1000 + 200 + 4 * 500);
  assert.equal(p.loopMs, 16 * 500);
  assert.deepEqual(validSequence(['recordOverdub', 'eraseSong']), ['recordOverdub', 'recordOverdub']);
  assert.deepEqual(validSequence(['recordOverdub', 'play']), ['recordOverdub', 'play']);
  assert.equal(validSequence([], null), null);
});
