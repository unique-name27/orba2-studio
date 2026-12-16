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

test('feedback 2026-12-08, round 2: Lead may play all 7 notes of a 7-note scale; 5-note scales are the same either way', async () => {
  assert.equal(hex(padTable('lead', 0, 0, { leadAll: true })), '3c 3e 40 41 43 45 47 48', 'C major, every note, then the octave');
  assert.notEqual(hex(padTable('lead', 2, 6, { leadAll: true })), hex(padTable('lead', 2, 6)), 'D Dorian on Lead is no longer minor pentatonic');
  for (const s of [4, 5]) assert.equal(hex(padTable('lead', 0, s, { leadAll: true })), hex(padTable('lead', 0, s)), 'a pentatonic scale is unchanged');
  for (const p of ['chord', 'bass']) assert.equal(hex(padTable(p, 3, 7, { leadAll: true })), hex(padTable(p, 3, 7)), 'Chord and Bass are unchanged');
  for (let s = 0; s < 11; s++) for (let k = 0; k < 12; k++) assert.ok(isValidPadTable(padTable('lead', k, s, { leadAll: true })));
  const { isSevenNote } = await import('../src/core/scales.js');
  assert.deepEqual([...Array(11).keys()].filter(isSevenNote), [0, 1, 2, 3, 6, 7, 8, 9, 10]);
  // The device writes Lead's pads with its leadAllNotes (the app's setting), or with the call's own leadAll.
  const r = await readyDevice();
  r.dev.leadAllNotes = true;
  await r.dev.setKeyScale(2, 6);
  assert.equal(hex(r.t.padTables[0x0008]), hex(padTable('lead', 2, 6, { leadAll: true })));
  assert.equal(hex(r.dev.padTables.lead), hex(padTable('lead', 2, 6, { leadAll: true })));
  await r.dev.setKeyScale(2, 6, { journal: false, leadAll: false });
  assert.equal(hex(r.t.padTables[0x0008]), hex(padTable('lead', 2, 6)));
  assert.equal(r.dev.journal.at(-1).id, 'keyscale');
  await r.dev.undo();   // the first change; undo writes Lead's pads with the device's choice (all 7)
  assert.equal(r.dev.state.scale, 0);
  assert.equal(hex(r.t.padTables[0x0008]), hex(padTable('lead', 0, 0, { leadAll: true })));
  r.dev._stopPolling();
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
async function controlDevice(opts = {}, transportOpts = {}) {
  const t = new MockTransport(transportOpts);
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

import { findOrbaPorts, onPartChannel } from '../src/core/transport.js';
import { PART_CHANNELS } from '../src/core/registers.js';

// Minimal stand-in for a Web MIDI access object.
const fakeAccess = (inNames, outNames) => {
  const port = (name, i, kind) => ({ id: `${kind}-${i}`, name, state: 'connected', sent: [], send(b, ts) { this.sent.push({ b: [...b], ts }); } });
  return {
    inputs: new Map(inNames.map((n, i) => [`in${i}`, port(n, i, 'input')])),
    outputs: new Map(outNames.map((n, i) => [`out${i}`, port(n, i, 'output')])),
  };
};

test('firmware 1.0.x: four outputs map to parts in order, Lead output carries control', () => {
  const a = fakeAccess(['Artiphon Orba 2 USB'], ['MIDIOUT3 (Artiphon Orba 2 USB)', 'Artiphon Orba 2 USB', 'MIDIOUT4 (Artiphon Orba 2 USB)', 'MIDIOUT2 (Artiphon Orba 2 USB)']);
  const p = findOrbaPorts(a);
  assert.equal(p.layout, 'multi');
  assert.equal(p.control.name, 'Artiphon Orba 2 USB');
  assert.deepEqual(PART_KEYS.map(k => p.parts[k].name), ['Artiphon Orba 2 USB', 'MIDIOUT2 (Artiphon Orba 2 USB)', 'MIDIOUT3 (Artiphon Orba 2 USB)', 'MIDIOUT4 (Artiphon Orba 2 USB)']);
});

test('firmware 1.1.17: one output is shared by every part and the part order is ignored', () => {
  const a = fakeAccess(['Artiphon Orba 2 USB'], ['Artiphon Orba 2 USB', 'Microsoft GS Wavetable Synth']);
  const p = findOrbaPorts(a, ['drum', 'bass', 'chord', 'lead']);
  assert.equal(p.layout, 'single');
  for (const k of PART_KEYS) assert.equal(p.parts[k], p.control, k);
});

test('a shared port moves channel messages to the part channel and leaves system messages alone', () => {
  assert.deepEqual(onPartChannel('lead', [0x90, 60, 80]), [0x90, 60, 80]);
  assert.deepEqual(onPartChannel('chord', [0x90, 60, 80]), [0x9f, 60, 80]);
  assert.deepEqual(onPartChannel('bass', [0x80, 40, 0]), [0x88, 40, 0]);
  assert.deepEqual(onPartChannel('drum', [0xb5, 123, 0]), [0xb9, 123, 0]);   // any source channel
  assert.deepEqual(onPartChannel('drum', [0xe0, 0, 0x40]), [0xe9, 0, 0x40]);
  assert.deepEqual(onPartChannel('chord', [0xf8]), [0xf8]);
  assert.deepEqual(onPartChannel('nope', [0x90, 60, 80]), [0x90, 60, 80]);
  const src = [0x90, 60, 80];
  onPartChannel('chord', src);
  assert.deepEqual(src, [0x90, 60, 80]);                                         // caller's bytes untouched
});

test('OrbaTransport on a shared port sends every part on its own channel, multi ports unchanged', async () => {
  const { OrbaTransport } = await import('../src/core/transport.js');
  for (const [outs, layout] of [[['Artiphon Orba 2 USB'], 'single'], [['Artiphon Orba 2 USB', 'MIDIOUT2 (Artiphon Orba 2 USB)', 'MIDIOUT3 (Artiphon Orba 2 USB)', 'MIDIOUT4 (Artiphon Orba 2 USB)'], 'multi']]) {
    const t = new OrbaTransport();
    t.ports = findOrbaPorts(fakeAccess(['Artiphon Orba 2 USB'], outs));
    assert.equal(t.ports.layout, layout);
    for (const k of PART_KEYS) t.sendToPart(k, [0x90, 60, 80], 5);
    for (const k of PART_KEYS) {
      const sent = t.ports.parts[k].sent.filter(s => s.ts === 5).map(s => s.b[0]);
      if (layout === 'single') assert.ok(sent.includes(0x90 | (PART_CHANNELS[k] - 1)), k);
      else assert.deepEqual(sent, [0x90], k);
    }
  }
});

test('panic on a shared port reaches all four part channels', async () => {
  const { dev, t } = await controlDevice({}, { layout: 'single' });
  t.sentToParts.length = 0;
  dev.panic();
  assert.equal(t.sentToParts.length, 4 * 130);
  for (const part of PART_KEYS) {
    const st = 0xb0 | (PART_CHANNELS[part] - 1);
    const wire = t.sentToParts.filter(m => m.part === part).map(m => m.wire.join(','));
    assert.ok(wire.includes(`${st},123,0`) && wire.includes(`${st},120,0`), part);
    assert.ok(wire.includes(`${0x80 | (PART_CHANNELS[part] - 1)},127,0`), part);
  }
});

// ---- firmware 1.1.17 follow-up fixes ----
const fakeOut = (id, name) => ({ id, name, state: 'connected', sent: [], send(b, ts) { this.sent.push({ b: [...b], ts }); } });

test('a hot-plugged 1.0.x Orba moves from the single to the multi layout as its outputs arrive', async () => {
  const { OrbaTransport } = await import('../src/core/transport.js');
  const t = new OrbaTransport();
  const a = fakeAccess(['Artiphon Orba 2 USB'], ['Artiphon Orba 2 USB']);
  t.access = a;
  const seen = [];
  t.on('connected', p => seen.push(p.layout));
  t._rescan();
  assert.equal(t.ports.layout, 'single');
  t._rescan();                                    // same ports (e.g. an 'open' statechange): no reconnect
  assert.deepEqual(seen, ['single']);
  for (const n of [2, 3, 4]) a.outputs.set(`out${n}`, fakeOut(`output-${n}`, `MIDIOUT${n} (Artiphon Orba 2 USB)`));
  t._rescan();
  assert.equal(t.ports.layout, 'multi');
  assert.deepEqual(PART_KEYS.map(k => t.ports.parts[k].name), ['Artiphon Orba 2 USB', 'MIDIOUT2 (Artiphon Orba 2 USB)', 'MIDIOUT3 (Artiphon Orba 2 USB)', 'MIDIOUT4 (Artiphon Orba 2 USB)']);
  assert.deepEqual(seen, ['single', 'multi']);
  t.sendToPart('drum', [0x90, 36, 100]);
  assert.deepEqual(t.ports.parts.drum.sent.map(s => s.b), [[0x90, 36, 100]], 'drum goes to MIDIOUT4 on channel 1');
});

test('port statechanges are gathered: one rescan after they settle', async () => {
  const { OrbaTransport } = await import('../src/core/transport.js');
  const a = fakeAccess(['Artiphon Orba 2 USB'], []);
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { requestMIDIAccess: async () => a }, configurable: true, writable: true });
  try {
    const t = new OrbaTransport();
    const seen = [];
    t.on('connected', p => seen.push(p.layout));
    await t.init();
    assert.equal(t.ports, null);
    ['Artiphon Orba 2 USB', 'MIDIOUT2 (Artiphon Orba 2 USB)', 'MIDIOUT3 (Artiphon Orba 2 USB)', 'MIDIOUT4 (Artiphon Orba 2 USB)'].forEach((n, i) => {
      a.outputs.set(`out${i}`, fakeOut(`output-${i}`, n));
      a.onstatechange();
    });
    assert.deepEqual(seen, [], 'not while the ports are still arriving');
    await new Promise(r => setTimeout(r, 320));
    assert.deepEqual(seen, ['multi']);
  } finally {
    Object.defineProperty(globalThis, 'navigator', desc);
  }
});

test('undo of a sound whose earlier sound is unknown is skipped; a known earlier sound is put back', async () => {
  const allowedByPart = { song: new Set(stock.songs.map(s => s.filename)) };
  for (const p of PART_KEYS) allowedByPart[p] = new Set(stock.presets[p].map(x => x.filename));
  const allowedFiles = new Set(Object.values(allowedByPart).flatMap(s => [...s]));
  const stem = f => f.replace(/_[0-9a-f]{32}\.\w+$/i, '');
  const [a, b] = stock.presets.lead.map(x => x.filename);

  const { dev, t } = await controlDevice({ allowedFiles, allowedByPart });
  await dev.set('tempo', 9500);                   // an older, unrelated change
  await dev.selectPreset('lead', a);              // first load of the session: earlier sound unknown
  assert.equal(dev.journal.at(-1).before, null);
  t.writes.length = 0;
  const e = await dev.undo();
  assert.equal(e.skipped, true);
  assert.equal(e.id, 'preset.lead');
  assert.equal(t.writes.length, 0, 'nothing written');
  assert.equal(dev.state.leadName, stem(a), 'the new sound stays');
  assert.equal(dev.journal.at(-1).id, 'tempo', 'the entry is gone, older ones stay reachable');
  await dev.undo();
  assert.equal(dev.state.tempo, 12000);

  // The caller's guess of the loaded sound makes the first load undoable; one that could not be
  // loaded into that part is not journaled.
  const r = await controlDevice({ allowedFiles, allowedByPart });
  await r.dev.selectPreset('chord', stock.presets.chord[0].filename, { before: stock.presets.drum[0].filename });
  assert.equal(r.dev.journal.at(-1).before, null);
  await r.dev.selectPreset('lead', b, { before: a });
  assert.equal(r.dev.journal.at(-1).before, a);
  await r.dev.selectPreset('lead', a, { before: 'Other_00000000000000000000000000000000.artipreset' });
  assert.equal(r.dev.journal.at(-1).before, b, 'what this app loaded wins over the guess');
  const u1 = await r.dev.undo();
  assert.ok(!u1.skipped);
  assert.equal(r.dev.state.leadName, stem(b));
  const u2 = await r.dev.undo();
  assert.ok(!u2.skipped);
  assert.equal(r.dev.state.leadName, stem(a));
});

// regressions-5: during a sound transfer hold no note goes out, so nothing may claim one did.
test('Port map check and sound preview while a sound transfer holds the port: off, and refused as busy, nothing sent', async () => {
  const { installDiagnostics } = await import('../src/renderer/views/diagnostics.js');
  const library = (await import('../src/renderer/engines/library.js')).default;
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const dev = new OrbaDevice(t);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  dev._stopPolling();
  const defs = {}, said = [];
  let st = { device: { status: 'ready', mode: 'control', state: { ...dev.state } }, settings: { audition: true }, library: { presets: [], songs: [] } };
  const ctx = {
    device: dev, store: { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} },
    actions: { define: d => { defs[d.id] = d; } },
    ui: { status: m => said.push(m), pushEscape: () => () => {} },
    settings: { get: () => ({}), save() {} }, engines: {}, stockFiles: new Set(), allowedFiles: null,
  };
  installDiagnostics(ctx);
  const lib = await library.install(ctx);
  assert.equal(defs['diag.portCheck.start'].enabled(st), true, 'on before the hold');
  assert.equal(defs['sound.audition'].enabled(st), true);
  const REASON = 'Sending a sound to the Orba';
  const h = await dev.holdForFiles(REASON);
  try {
    t.sentToParts.length = 0;
    assert.equal(defs['diag.portCheck.start'].enabled(st), false, 'the check is off while held');
    assert.equal(defs['diag.portCheck.replay'].enabled(st), false);
    assert.equal(defs['sound.audition'].enabled(st), false, 'the preview is off while held');
    assert.throws(() => defs['diag.portCheck.start'].run(), { message: `The Orba is busy: ${REASON}. Run the check when it finishes.` },
      'never "The Orba is not connected" (which invites unplugging it mid-file)');
    assert.equal(defs['diag.portCheck.cancel'].enabled(st), false, 'the check did not start');
    assert.equal(lib.audition('bass'), false);
    assert.equal(said.at(-1), `The Orba is busy: ${REASON}. No preview was played.`);
    assert.equal(lib.auditioning(), false);
    assert.equal(t.sentToParts.length, 0);
  } finally { await h.release(); dev._stopPolling(); }
  assert.equal(defs['diag.portCheck.start'].enabled(st), true, 'on again after the release');
  assert.equal(defs['sound.audition'].enabled(st), true);
});

// P1 (5.1, B1): the simulated Orba holds its content version file (40 hex digits, no line end, like the real
// one), and --mock-fault names one fault for the next Bass assign only (core/mock.js applyMockFault).
test('P1 (5.1): the simulated Orba has its content version file; each --mock-fault spoils one Bass assign, no more', async () => {
  const { MockFs, MOCK_CONTENT_VERSION, MOCK_VERSION_FILE, MOCK_FAULTS, applyMockFault } = await import('../src/core/mock.js');
  assert.match(MOCK_CONTENT_VERSION, /^[0-9a-f]{40}$/);
  assert.deepEqual({ ...MOCK_VERSION_FILE }, { dir: '/', name: 'temari_factory_content_version.txt' });
  const node = new MockFs().get(MOCK_VERSION_FILE.dir, MOCK_VERSION_FILE.name);
  assert.ok(node && !node.dir, 'seeded');
  assert.equal(String.fromCharCode(...node.data), MOCK_CONTENT_VERSION, 'the 40 characters and nothing else');
  assert.equal(new MockFs({ seed: false }).get('/', MOCK_VERSION_FILE.name), null, 'only in a seeded Orba');
  assert.deepEqual([...MOCK_FAULTS], ['load-noanswer', 'load-error']);
  const name = [...`Bassy_${'a'.repeat(32)}.artipreset`].map(c => c.charCodeAt(0));
  const assign = [0x03, 0x03, 0x00, 0x27, ...name, 0];
  const other = [0x03, 0x03, 0x00, 0x26, ...name, 0];
  // Unknown names set nothing.
  const u = new MockTransport({ files: { latencyMs: 0 } });
  for (const bad of ['load-err', '', null, 'send-error']) assert.equal(applyMockFault(u, bad), false, String(bad));
  assert.deepEqual(u.faults, []);
  // load-error: the next assign is answered with an error and changes nothing; the one after is plain.
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const plain = await new MockTransport({ files: { latencyMs: 0 } }).request(assign);
  assert.equal(applyMockFault(t, 'load-error'), true);
  assert.deepEqual(await t.request(other), await new MockTransport({ files: { latencyMs: 0 } }).request(other), 'another part is not touched');
  assert.deepEqual(await t.request(assign), [0x01, 0x00, 0x16], 'UnableToCreate');
  assert.notEqual(t.regs.bassName, 'Bassy', 'the errored assign did nothing');
  assert.deepEqual(await t.request(assign), plain, 'one load only');
  assert.equal(t.regs.bassName, 'Bassy');
  // load-noanswer: the Orba acts on the next assign, but its answer is lost; the one after answers.
  const n = new MockTransport({ files: { latencyMs: 0 } });
  assert.equal(applyMockFault(n, 'load-noanswer'), true);
  await assert.rejects(n.request(assign, { timeout: 5, retries: 0 }), /^Error: timeout for 03 03 00 27$/);
  assert.equal(n.regs.bassName, 'Bassy', 'acted on');
  assert.deepEqual(await n.request(assign, { timeout: 5, retries: 0 }), plain, 'one load only');
});

// Feedback 2026-12-16 (web version, a real Orba): the first press on a part errored and the second worked, and after a
// few presses every Play control said "not available right now". The Orba can ACK a write before it applies it.
test('a write whose first read-back still shows the old value is read again, and counts as no failed reply (mock)', async () => {
  const { dev, t } = await readyDevice();
  dev._stopPolling();
  const inner = t._handle.bind(t);
  let lagging = 0;
  t._handle = p => {
    if (p[0] === 0x02 && p[1] === 0x01 && p[2] === 0x00 && p[3] === 0x03 && lagging > 0) { lagging--; return [0x02, 0x01, 0x00, 0x03, 0]; }
    return inner(p);
  };
  for (const part of [1, 2, 3, 1, 2, 3]) {
    lagging = 2;                      // two stale read-backs, then the new part
    assert.equal(await dev.set('activePart', part, { journal: false }), part);
  }
  assert.equal(dev.mode, 'control', 'Control stays on');
  assert.equal(dev._crcWindow.length, 0);
  // An Orba that really keeps another value is still refused, and that answer does not pause Control either.
  lagging = 99;
  await assert.rejects(dev.set('activePart', 2, { journal: false }), /kept 0, not 2/);
  assert.equal(dev._crcWindow.length, 0);
  assert.equal(dev.mode, 'control');
});

test('Control off after failed replies: Try again (resumeControl) turns it back on only when the Orba answers (mock)', async () => {
  const { dev } = await readyDevice();
  dev._stopPolling();
  const { REPLIES_FAILED } = await import('../src/core/device.js');
  assert.equal(dev.canResume, false);
  for (let i = 0; i < 5; i++) dev._noteError(new Error('timeout'));
  assert.equal(dev.mode, 'observe');
  assert.equal(dev.modeReason, REPLIES_FAILED);
  assert.equal(dev.canResume, true);
  // Still not answering: Control stays off.
  const req = dev.t.request.bind(dev.t);
  dev.t.request = () => Promise.reject(new Error('timeout'));
  assert.equal(await dev.resumeControl(), false);
  assert.equal(dev.mode, 'observe');
  dev.t.request = req;
  assert.equal(await dev.resumeControl(), true);
  assert.equal(dev.mode, 'control');
  // Any other read-only reason is never lifted by it.
  dev.observe('The Orba answered Tempo (BPM x100) with an unexpected reply. Control is paused to be safe.');
  assert.equal(dev.canResume, false);
  assert.equal(await dev.resumeControl(), false);
  assert.equal(dev.mode, 'observe');
});
