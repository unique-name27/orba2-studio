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


test('2026-12-20: Pentatonic, Diatonic or Chromatic for each part, with the pad tables, on any firmware', async () => {
  const { resolvePartNotes, isDefaultPartNotes, padTables, DEFAULT_PART_NOTES, PART_NOTE_KINDS } = await import('../src/core/scales.js');
  // The three kinds on C major: 5 notes, every note, every semitone from the key note (8 pads).
  assert.equal(hex(padTable('chord', 0, 0, { kind: 'pentatonic' })), '30 32 34 37 39 3c 3e 40');
  assert.equal(hex(padTable('lead', 0, 0, { kind: 'diatonic' })), hex(padTable('lead', 0, 0, { leadAll: true })));
  assert.equal(hex(padTable('bass', 0, 0, { kind: 'chromatic' })), '30 31 32 33 34 35 36 37');
  assert.equal(hex(padTable('lead', 2, 6, { kind: 'chromatic' })), '3e 3f 40 41 42 43 44 45', 'D up, whatever the scale');
  // The defaults are what the Orba's own pads play (and what the app sent before this choice).
  for (let s = 0; s < 11; s++) for (let k = 0; k < 12; k++) {
    const t = padTables(k, s, DEFAULT_PART_NOTES);
    for (const p of ['lead', 'chord', 'bass']) assert.equal(hex(t[p]), hex(padTable(p, k, s)), `${p} ${k} ${s}`);
    for (const p of ['lead', 'chord', 'bass']) for (const kind of PART_NOTE_KINDS) assert.ok(isValidPadTable(padTable(p, k, s, { kind })), `${p} ${kind} ${k} ${s}`);
  }
  for (const s of [4, 5]) assert.equal(hex(padTable('chord', 0, s, { kind: 'pentatonic' })), hex(padTable('chord', 0, s, { kind: 'diatonic' })), 'a 5-note scale: the same');
  assert.throws(() => padTable('drum', 0, 0), /bad part/);
  // The saved choices: anything odd takes the default; the older Lead setting counts only when Lead has no choice.
  assert.deepEqual(resolvePartNotes(undefined), DEFAULT_PART_NOTES);
  assert.deepEqual(resolvePartNotes(null, true), { ...DEFAULT_PART_NOTES, lead: 'diatonic' });
  assert.deepEqual(resolvePartNotes({ lead: 'chromatic', chord: 'blues', bass: 'chromatic' }), { lead: 'chromatic', chord: 'diatonic', bass: 'chromatic' });
  assert.deepEqual(resolvePartNotes({ lead: 'chromatic' }, false), { ...DEFAULT_PART_NOTES, lead: 'chromatic' }, 'saved together: Chromatic with leadAll false');
  assert.deepEqual(resolvePartNotes({ lead: 'diatonic' }, true), { ...DEFAULT_PART_NOTES, lead: 'diatonic' });
  // An earlier version changed only leadAllNotes after this one saved: the earlier version's Lead choice wins.
  assert.equal(resolvePartNotes({ lead: 'pentatonic' }, true).lead, 'diatonic');
  assert.equal(resolvePartNotes({ lead: 'chromatic' }, true).lead, 'diatonic');
  assert.equal(resolvePartNotes({ lead: 'diatonic' }, false).lead, 'pentatonic');
  assert.equal(resolvePartNotes({ lead: 'diatonic' }).lead, 'diatonic', 'no older choice given: the saved one');
  assert.equal(isDefaultPartNotes({ ...DEFAULT_PART_NOTES }), true);
  assert.equal(isDefaultPartNotes(null), true);
  assert.equal(isDefaultPartNotes({ chord: 'chromatic' }), false);
  // The device writes each part's pads with its partNotes, or with the call's own notes; nothing else changes.
  const r = await readyDevice();
  r.dev.partNotes = { lead: 'chromatic', chord: 'pentatonic', bass: 'diatonic' };
  await r.dev.setKeyScale(2, 6);
  assert.equal(hex(r.t.padTables[0x0008]), hex(padTable('lead', 2, 6, { kind: 'chromatic' })));
  assert.equal(hex(r.t.padTables[0x0009]), hex(padTable('chord', 2, 6, { kind: 'pentatonic' })));
  assert.equal(hex(r.t.padTables[0x000a]), hex(padTable('bass', 2, 6)));
  assert.equal(hex(r.dev.padTables.chord), hex(padTable('chord', 2, 6, { kind: 'pentatonic' })));
  assert.equal(r.dev.leadAllNotes, false);
  r.dev.leadAllNotes = true;
  assert.deepEqual(r.dev.partNotes, { lead: 'diatonic', chord: 'pentatonic', bass: 'diatonic' }, 'the older Lead setter changes Lead only');
  await r.dev.setKeyScale(2, 6, { journal: false, notes: DEFAULT_PART_NOTES });
  for (const [a, p] of [[0x0008, 'lead'], [0x0009, 'chord'], [0x000a, 'bass']]) assert.equal(hex(r.t.padTables[a]), hex(padTable(p, 2, 6)));
  await r.dev.setKeyScale(2, 6, { journal: false, notes: { chord: 'chromatic' }, leadAll: true });
  assert.equal(hex(r.t.padTables[0x0008]), hex(padTable('lead', 2, 6, { kind: 'diatonic' })), 'leadAll still sets Lead');
  assert.equal(hex(r.t.padTables[0x0009]), hex(padTable('chord', 2, 6, { kind: 'chromatic' })));
  await assert.rejects(r.dev.setKeyScale(12, 0), /key must be 0-11/);
  r.dev._stopPolling();
});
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
// one), and --mock-fault names one fault for the next Bass, Lead or Chord assign only (core/mock.js applyMockFault).
test('P1 (5.1): the simulated Orba has its content version file; each --mock-fault spoils one Bass, Lead or Chord assign, no more', async () => {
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
  // Own sounds for Lead and Chord: the fault spoils the first assign of Bass, Chord (03/0028) or Lead (03/0029),
  // one assign per load, so a Lead or Chord load gets it as a Bass load does; the Drum assign never.
  for (const [addr, reg] of [[0x0029, 'leadName'], [0x0028, 'chordName']]) {
    const own = [0x03, 0x03, 0x00, addr, ...name, 0];
    const e = new MockTransport({ files: { latencyMs: 0 } });
    assert.equal(applyMockFault(e, 'load-error'), true);
    assert.deepEqual(await e.request(other), await new MockTransport({ files: { latencyMs: 0 } }).request(other), 'the Drum assign is not touched');
    assert.deepEqual(await e.request(own), [0x01, 0x00, 0x16], `${reg}: UnableToCreate`);
    assert.notEqual(e.regs[reg], 'Bassy', `${reg}: the errored assign did nothing`);
    assert.deepEqual(await e.request(own), plain, `${reg}: one load only`);
    assert.equal(e.regs[reg], 'Bassy');
    assert.deepEqual(await e.request(assign), plain, 'the Bass assign after it is plain too: one fault for one load');
    const q = new MockTransport({ files: { latencyMs: 0 } });
    assert.equal(applyMockFault(q, 'load-noanswer'), true);
    await assert.rejects(q.request(own, { timeout: 5, retries: 0 }), new RegExp(`^Error: timeout for 03 03 00 ${addr.toString(16)}$`));
    assert.equal(q.regs[reg], 'Bassy', `${reg}: acted on`);
    assert.equal(q.regs.bassName, 'Orba 2 Bass', 'the Bass is not touched');
    assert.deepEqual(await q.request(assign, { timeout: 5, retries: 0 }), plain, 'one load only');
  }
});

// Own sounds for Lead and Chord (ownparts.js): the simulated Orba's used sound of each part, the Lead and Chord ones
// (and their songs) only when asked for; mockStoreSounds makes Lead and Chord rows only when asked for.
test('mockUsedSound(part) and MockFs usedParts: the Bass seeds are as before; a Lead and a Chord used sound, each named by its own song', async () => {
  const { MockFs, mockUsedSound, MOCK_USED_NAME, MOCK_USED_NAMES, MOCK_SONGS, MOCK_PART_SONGS } = await import('../src/core/mock.js');
  const { crc16arc } = await import('../src/core/files.js');
  const text = b => String.fromCharCode(...b);
  const bass = mockUsedSound();
  assert.deepEqual(bass, mockUsedSound('bass'));
  assert.deepEqual([bass.part, bass.presetDir, bass.title, MOCK_USED_NAMES.bass], ['bass', '/Presets/Bass', MOCK_USED_NAME, MOCK_USED_NAME]);
  // MockUsed1's bytes are the ones every remove test knows (pinned).
  assert.equal(bass.presetName, 'MockUsed1_4d6f636b557365640000000000000001.artipreset');
  assert.equal(bass.poolFolder, 'MockUsed1_4d6f636b557365640000000000000002');
  assert.deepEqual([bass.presetBytes.length, crc16arc(bass.presetBytes)], [919, 55778]);
  assert.match(text(bass.presetBytes), /\r\n {13}mode="Bass" artist="" factory="0">/);
  const ids = new Set();
  for (const [part, mode, dir, title] of [['lead', 'Lead', '/Presets/Lead', 'MockLead1'], ['chord', 'Chords', '/Presets/Chord', 'MockChrd1']]) {
    const u = mockUsedSound(part);
    assert.deepEqual([u.part, u.presetDir, u.title, MOCK_USED_NAMES[part]], [part, dir, title, title], part);
    assert.match(text(u.presetBytes), new RegExp(`<PresetEntry name="${title}" [^>]*\\bmode="${mode}" artist="" factory="0">`), part);
    assert.equal(text(u.presetBytes).replaceAll(title, 'X').replace(/mode="\w+"/, 'M').replace(/[0-9a-f]{32}/g, 'ID'),
      text(bass.presetBytes).replaceAll(MOCK_USED_NAME, 'X').replace(/mode="\w+"/, 'M').replace(/[0-9a-f]{32}/g, 'ID'), `${part}: only its name, ids and mode differ`);
    assert.deepEqual([...u.samples.keys()].map(n => n.slice(0, title.length + 1)), [`${title}0`, `${title}1`]);
    for (const x of [u.presetName.slice(0, -11), u.poolFolder, ...u.samples.keys()]) ids.add(x.match(/[0-9a-f]{32}/)[0]);
  }
  for (const x of [bass.presetName.slice(0, -11), bass.poolFolder, ...bass.samples.keys()]) ids.add(x.match(/[0-9a-f]{32}/)[0]);
  assert.equal(ids.size, 12, 'every id is its own');
  for (const bad of ['drum', 'song', '__proto__', 'Lead', 5]) assert.throws(() => mockUsedSound(bad), /no used sound/, String(bad));
  // The remove seeds without usedParts: as before (MockUsed1 only, three songs and the autosave song).
  const base = new MockFs({ removeSeeds: true });
  const names = (fs, d) => fs.list(d).map(e => e.name).sort();
  assert.deepEqual(names(base, '/Presets/Lead').filter(n => !/^(LeadPiano|1981)_/.test(n)), []);
  assert.deepEqual(names(base, '/Presets/Chord').filter(n => !/^StringSection_/.test(n)), []);
  for (const n of Object.values(MOCK_PART_SONGS)) assert.equal(base.get('/Songs', n), null, n);
  // With usedParts: each used sound in its part's folder and pool, and its own song names it (and no other does).
  const both = new MockFs({ removeSeeds: true, usedParts: ['lead', 'chord'] });
  const plainSongs = [MOCK_SONGS.plain, MOCK_SONGS.uses, MOCK_SONGS.unreadable];
  for (const n of plainSongs) assert.deepEqual(both.get('/Songs', n).data, base.get('/Songs', n).data, `${n} as before`);
  assert.deepEqual(both.get('/Presets/Bass', bass.presetName).data, bass.presetBytes);
  for (const part of ['lead', 'chord']) {
    const u = mockUsedSound(part);
    assert.deepEqual(both.get(u.presetDir, u.presetName).data, u.presetBytes, part);
    assert.equal(both.get(u.presetDir, u.presetName).factory, false);
    for (const [n, b] of u.samples) assert.deepEqual(both.get(`/SamplePools/User/${u.poolFolder}`, n).data, b);
    const song = text(both.get('/Songs', MOCK_PART_SONGS[part]).data);
    assert.match(song, new RegExp(`<PresetRef fileName="${u.presetName}" name="${u.title}"`), part);
    assert.equal((song.match(/<PresetRef /g) || []).length, 4, 'one sound per part');
    assert.doesNotMatch(song, new RegExp(part === 'lead' ? 'LeadPiano_' : 'StringSection_'), `${part}: in place of the stock ${part}`);
    for (const n of [...plainSongs, MOCK_PART_SONGS[part === 'lead' ? 'chord' : 'lead']]) assert.doesNotMatch(text(both.get('/Songs', n).data), new RegExp(u.title), `${n} does not name ${u.title}`);
  }
  const one = new MockTransport({ files: { latencyMs: 0, removeSeeds: true, usedParts: ['lead'] } });
  assert.ok(one.fs.get('/Presets/Lead', mockUsedSound('lead').presetName) && !one.fs.get('/Presets/Chord', mockUsedSound('chord').presetName), 'only the parts asked for');
  assert.equal(new MockFs({ usedParts: ['lead'] }).get('/Presets/Lead', mockUsedSound('lead').presetName), null, 'only with the remove seeds');
  for (const bad of [['bass'], ['drum'], 'lead', [null]]) assert.throws(() => new MockFs({ removeSeeds: true, usedParts: bad }), /usedParts/, JSON.stringify(bad));
});

test('mockStoreSounds: Bass sounds as before unless parts asks for Lead or Chord; each manifest names its part', async () => {
  const { mockStoreSounds } = await import('../src/core/mockconnect.js');
  const { checkPresetAgainstTemplate } = await import('../src/core/soundbuild.js');
  const [a, b, c] = mockStoreSounds(3);
  const [la, lb, lc] = mockStoreSounds(3, { parts: ['bass', 'lead', 'chord'] });
  assert.deepEqual([a, b, c].map(s => s.manifest.part), ['bass', 'bass', 'bass']);
  assert.deepEqual([la, lb, lc].map(s => s.manifest.part), ['bass', 'lead', 'chord']);
  assert.deepEqual(la, a, 'a Bass sound is the same either way');
  for (const [s, part] of [[a, 'bass'], [b, 'bass'], [lb, 'lead'], [lc, 'chord']]) {
    assert.equal(checkPresetAgainstTemplate(s.presetBytes, { presetName: `${s.id}.artipreset`, part }).stem, s.manifest.stem, `${s.id} passes the ${part} gate`);
  }
  assert.throws(() => checkPresetAgainstTemplate(lb.presetBytes, { part: 'bass' }), /does not match the Bass template/);
  assert.deepEqual([lb.manifest.title, lb.manifest.count, lb.poolFolder], [b.manifest.title, b.manifest.count, b.poolFolder], 'the same name, files and ids as the Bass one would have');
  assert.deepEqual(mockStoreSounds(2, { parts: ['lead'] }).map(s => s.manifest.part), ['lead', 'bass'], 'Bass past the end of parts');
  assert.throws(() => mockStoreSounds(1, { parts: ['drum'] }), /drum/);
  assert.throws(() => mockStoreSounds(1, { parts: 'lead' }), /parts/);
});

// ---- the active part's read-back trails its ACK on a real Orba 2 (2026-12-15: "Active part: the Orba kept 0, not 1") ----
test('activePart: a read-back that still gives the old part is read again until it matches; other registers get the short settle reads', async () => {
  const { LAGGING_READBACK } = await import('../src/core/device.js');
  assert.deepEqual([...LAGGING_READBACK], ['activePart']);
  assert.ok(Object.isFrozen(LAGGING_READBACK));
  const partReads = t => t.requests.filter(p => p[0] === 0x02 && p[1] === 0x01 && p[2] === 0x00 && p[3] === 0x03).length;
  // The Orba still answers the old part for 3 reads after the switch: the 4th read matches, and nothing is noted.
  {
    const { dev, t } = await controlDevice({ readBackGapMs: 1 }, { lagReads: { activePart: 3 } });
    const fails0 = dev._crcWindow.length;
    const reads0 = partReads(t);
    assert.equal(await dev.set('activePart', 1, { journal: false }), 1);
    assert.equal(partReads(t) - reads0, 4, 'read until it matched');
    assert.equal(dev.state.activePart, 1);
    assert.equal(dev.mode, 'control');
    assert.equal(dev._crcWindow.length, fails0, 'not counted as a failed reply (5 in a minute would pause control)');
    assert.deepEqual(t.writes.filter(w => w.domain === 0x01 && w.addr === 0x0003).map(w => w.bytes), [[1]], 'the switch is sent once, never again');
    // No lag: one read, as before.
    t.lagReads.activePart = 0;
    const reads1 = partReads(t);
    assert.equal(await dev.set('activePart', 2, { journal: false }), 2);
    assert.equal(partReads(t) - reads1, 1);
    dev._stopPolling();
  }
  // Still the old part after readBackTries reads: the same error as before, after exactly that many reads.
  {
    const { dev, t } = await controlDevice({ readBackGapMs: 1, readBackTries: 5 }, { lagReads: { activePart: 50 } });
    const reads0 = partReads(t);
    const fails0 = dev._crcWindow.length;
    await assert.rejects(dev.set('activePart', 3, { journal: false }), e => e.message === 'Active part: the Orba kept 0, not 3');
    assert.equal(partReads(t) - reads0, 5);
    assert.equal(dev._crcWindow.length, fails0, 'the Orba answered, it kept another value: not a failed reply (0.11.2)');
    dev._stopPolling();
  }
  // Two switches close together (part keys pressed quickly): the older read-back sees the newer part and stops quietly
  // (before: 'the Orba kept 2, not 1' and a failure counted); the newer one checks its own part and wins.
  {
    const { dev, t } = await controlDevice({ readBackGapMs: 1 });
    const fails0 = dev._crcWindow.length;
    const [a, b] = await Promise.all([dev.set('activePart', 1, { journal: false }), dev.set('activePart', 2, { journal: false })]);
    assert.deepEqual([a, b], [2, 2], 'the older one returns what it read; it does not throw');
    assert.equal(dev.state.activePart, 2);
    assert.equal(dev._crcWindow.length, fails0, 'no failure counted');
    assert.deepEqual(t.writes.filter(w => w.domain === 0x01 && w.addr === 0x0003).map(w => w.bytes), [[1], [2]]);
    // Journaled sets: only the newer one is journaled.
    const j0 = dev.journal.length;
    await Promise.all([dev.set('activePart', 0), dev.set('activePart', 3)]);
    assert.deepEqual(dev.journal.slice(j0).map(e => [e.id, e.before, e.after]), [['activePart', 2, 3]]);
    dev._stopPolling();
  }
  // Any other register gets the short settle reads (READBACK_SETTLE_MS: 4 more, about 300 ms), not readBackTries.
  {
    const { dev, t } = await controlDevice({ readBackGapMs: 1, readBackTries: 15 }, { lagReads: { tempo: 2 } });
    const tempoReads = () => t.requests.filter(p => p[0] === 0x02 && p[1] === REG.tempo.domain && ((p[2] << 8) | p[3]) === REG.tempo.addr).length;
    const reads0 = tempoReads();
    assert.equal(await dev.set('tempo', 9500), 9500);
    assert.equal(tempoReads() - reads0, 3, 'matched on the 3rd read');
    t.lagReads.tempo = 50;
    const reads1 = tempoReads();
    await assert.rejects(dev.set('tempo', 9000), /the Orba kept 9500, not 9000/);
    assert.equal(tempoReads() - reads1, 5, 'one read and 4 settle reads, then the mismatch');
    dev._stopPolling();
  }
  // The defaults: 15 reads, 100 ms apart (about 1.5 s at most before a real mismatch is reported).
  const d = new OrbaDevice(new MockTransport());
  assert.deepEqual([d.readBackTries, d.readBackGapMs], [15, 100]);
  d._stopPolling();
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
