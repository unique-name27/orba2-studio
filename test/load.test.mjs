// The load rungs (spec §4 R11/R12, flag F1: files-load-inception, files-restore-bass) and the gated
// load commands against the simulated Orba: nothing is loaded unless every file of the sound reads
// back byte-identical first, the session cannot write files, the two load commands go out once and in
// Connect's order, and nothing follows a lost or refused load command. No hardware.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc16arc, encodeCommand, field, FileSession, GET, SET, WHITELIST } from '../src/core/files.js';
import { MockTransport } from '../src/core/mock.js';
import { filenameBytes } from '../src/core/vendor/orba-protocol.js';
import { testWav, createFileWriteTests } from '../src/renderer/filewrite.js';
const STOCK_BASS = { name: 'Orba 2 Bass', file: 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset', crc: 64520 };
import { USER_POOLS } from '../src/core/install.js';

const mock = () => new MockTransport({ files: { latencyMs: 0 } });
const isCmd = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;
const count = (t, cmd, group, param) => t.requests.filter(p => isCmd(p, cmd, group, param)).length;
const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
const isAssign = p => isCmd(p, SET, 0x03, 0x0027);
const isSelect = p => isCmd(p, SET, 0x03, 0x0022);
const appSets = t => t.requests.filter(p => p[0] === SET && p[1] === 0x03).map(p => (p[2] << 8) | p[3]);
const fileMutations = t => t.requests.filter(p => (p[0] === SET && p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])) || isCmd(p, SET, 0x01, 0x0005));

const POOL = 'TESTSND_0123456789abcdef0123456789abcdef';
const PRESET = 'TESTSND_fedcba9876543210fedcba9876543210.artipreset';
const WAVS = [['TESTSND0_00000000000000000000000000000000.wav', 3000], ['TESTSND1_11111111111111111111111111111111.wav', 1500]];
const presetXml = () => {
  const ss = WAVS.map(([n], i) => `      <SampledSound sampleIndex="${i}" pitch="${89.7689 * 2 ** i}" loopStart="0" loopEnd="0" name="TESTSND${i}"\r\n                    fileName="${n}" pool="User"\r\n                    subdirectory="${POOL}"/>`).join('\r\n');
  return ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<PresetEntry name="TESTSND" description="test" tagList="#custom" uuid="fedcba9876543210fedcba9876543210" readOnly="0"\r\n             mode="Bass" artist="Artiphon" factory="0">\r\n  <SoundPreset name="TESTSND">\r\n    <Samples>\r\n${ss}\r\n    </Samples>\r\n  </SoundPreset>\r\n  <Compatibility audioEngineMajor="1" audioEngineMinor="4" samplePlayback="1"/>\r\n</PresetEntry>\r\n`);
};
const SAMPLES = Object.fromEntries(WAVS.map(([n, size], i) => [n, testWav(size, 200 + i)]));
const EXPECTED = Object.fromEntries([...WAVS.map(([n]) => [n, { size: SAMPLES[n].length, crc: crc16arc(SAMPLES[n]) }]), [PRESET, { size: presetXml().length, crc: crc16arc(presetXml()) }]]);
const SET_ = { part: 'bass', presetName: PRESET, expected: EXPECTED };
// The simulator names a loaded sound after its file prefix, so its stock Bass reads back as "Orba2Bass".
const SIM_BASS = { ...STOCK_BASS, name: 'Orba2Bass' };

function runner(t, { flags = { allowSoundLoad: true }, host = {} } = {}) {
  const logs = [], slept = [];
  let opened = 0;
  const tests = createFileWriteTests({
    getTransport: async () => { opened++; return t; },
    host: {
      saveTranscript: async () => {},
      readLibraryBytes: async (part, name) => {
        if (part !== 'bass') return null;
        if (name === PRESET) return { bytes: host.preset ?? presetXml() };
        const f = t.fs.get('/Presets/Bass', name);
        return f ? { bytes: host.stock ?? f.data } : null;
      },
      readUserSampleBytes: async (pool, name) => (pool === POOL && SAMPLES[name] ? { bytes: SAMPLES[name] } : null),
    },
    log: s => logs.push(s), flags, sessionOptions: { timeoutMs: 60 }, installSet: SET_, restoreBass: SIM_BASS, sleep: async ms => { slept.push(ms); }, recoveryWaitMs: 10000,
  });
  return { logs, slept, opened: () => opened, go: name => tests[name]().then(r => ({ r }), e => ({ e, r: e.details })) };
}
/** A simulated Orba with the test sound installed, as files-install-inception leaves it. */
function installed() {
  const t = mock();
  for (const [n] of WAVS) t.fs.addFile(`${USER_POOLS}/${POOL}`, n, SAMPLES[n]);
  t.fs.addFile('/Presets/Bass', PRESET, presetXml());
  t.requests.length = 0;
  return t;
}

test('the load rungs need --allow-sound-load: refused before the port opens (also with only --allow-device-write)', async () => {
  for (const flags of [{}, { allowDeviceWrite: true }, { allowSoundLoad: 'yes' }]) {
    for (const name of ['files-load-inception', 'files-restore-bass']) {
      const t = installed();
      const h = runner(t, { flags });
      const { e } = await h.go(name);
      assert.match(e.message, /refused: .* runs only with --allow-sound-load/, name);
      assert.equal(h.opened(), 0, name);
      assert.equal(t.requests.length, 0, name);
    }
  }
});

test('files-load-inception: every file re-read first, then ONE assign 03@0027 and ONE select 03@0022, then the name reads back', async () => {
  const t = installed();
  const h = runner(t);
  const { r, e } = await h.go('files-load-inception');
  assert.equal(e, undefined, e?.message);
  assert.equal(r.pass, true);
  assert.equal(r.bassBefore, 'Orba 2 Bass');
  assert.equal(r.bassAfter, 'TESTSND');
  assert.equal(r.loadSent, true);
  assert.deepEqual(r.verified.length, 3, 'the preset and both samples');
  assert.deepEqual(fileMutations(t), [], 'no write, mkdir, delete or ProcessRx');
  assert.deepEqual(appSets(t), [0x0027, 0x0022], 'exactly the assign, then the select');
  const a = t.requests.find(isAssign), sel = t.requests.find(isSelect);
  assert.deepEqual(a, [SET, 0x03, 0x00, 0x27, ...filenameBytes(PRESET)], "byte for byte the app's own selectPreset payload");
  assert.equal(a.length - 4, 129);
  assert.deepEqual(sel, [SET, 0x03, 0x00, 0x22, 0x00]);
  // the last file op before the assign is the Close of the preset read-back (its read-back came last)
  const ia = t.requests.indexOf(a);
  assert.ok(isCmd(t.requests[ia - 1], SET, 0x09, 0x0002), 'Close of the read-back right before the assign');
  assert.ok(t.requests.slice(0, ia).some(p => isCmd(p, SET, 0x09, 0x0000)), 'reads before');
  assert.deepEqual(h.slept, [350]);
  assert.match(r.restoreHint, /files-restore-bass --allow-sound-load/);
});

test('files-load-inception: a preset or a sample that differs on the Orba, or is missing -> nothing is loaded', async () => {
  const cases = {
    'preset differs': t => { const d = Uint8Array.from(presetXml()); d[200] ^= 1; t.fs.addFile('/Presets/Bass', PRESET, d); },
    'preset partial': t => t.fs.addFile('/Presets/Bass', PRESET, presetXml().slice(0, 500)),
    'preset missing': t => t.fs.remove('/Presets/Bass', PRESET),
    'sample differs': t => { const d = Uint8Array.from(SAMPLES[WAVS[1][0]]); d[900] ^= 1; t.fs.addFile(`${USER_POOLS}/${POOL}`, WAVS[1][0], d); },
    'sample missing': t => t.fs.remove(`${USER_POOLS}/${POOL}`, WAVS[0][0]),
  };
  for (const [label, spoil] of Object.entries(cases)) {
    const t = installed();
    spoil(t);
    const { r, e } = await runner(t).go('files-load-inception');
    assert.ok(e, label);
    assert.equal(r.pass, false, label);
    assert.equal(r.loadSent, false, label);
    assert.deepEqual(appSets(t), [], `${label}: no assign, no select`);
    assert.equal(r.assignSent, false, label);
    assert.equal(r.restoreHint, 'nothing was loaded');
  }
});

test('files-load-inception: the PC copy fails the April check -> refused before the port opens', async () => {
  const t = installed();
  const d = Uint8Array.from(presetXml()); d[300] ^= 1;
  const h = runner(t, { host: { preset: d } });
  const { e } = await h.go('files-load-inception');
  assert.ok(e);
  assert.equal(h.opened(), 0);
  assert.equal(t.requests.length, 0);
});

test('files-load-inception: battery below 50 % -> refused before any read or load', async () => {
  const t = installed();
  t.regs.battery = 30;
  const { r, e } = await runner(t).go('files-load-inception');
  assert.match(e.message, /battery is at 30 %/);
  assert.deepEqual(appSets(t), []);
  assert.equal(count(t, SET, 0x09, 0x0000), 0);
  assert.equal(r.loadSent, false);
});

test('a lost reply to the assign -> the select is never sent, and nothing after it', async () => {
  const t = installed();
  t.fault(isAssign, { mode: 'drop-reply' });
  const { r, e } = await runner(t).go('files-load-inception');
  assert.match(e.message, /AssignBassPreset: no reply/);
  assert.equal(count(t, SET, 0x03, 0x0022), 0);
  assert.ok(isAssign(t.requests[t.requests.length - 1]), 'the assign is the last thing sent');
  assert.equal(r.loadSent, false);
  assert.equal(r.assignSent, true, 'it may have taken effect');
  assert.match(r.restoreHint, /files-restore-bass/);
});

test('an error answer to the assign -> the select is never sent', async () => {
  const t = installed();
  t.fault(isAssign, { mode: 'reply', reply: [0x01, 0x00, 0x0f] });
  const { e } = await runner(t).go('files-load-inception');
  assert.match(e.message, /AssignBassPreset: device answered FileNotFound/);
  assert.equal(count(t, SET, 0x03, 0x0022), 0);
  assert.ok(isAssign(t.requests[t.requests.length - 1]));
});

test('a lost reply to the select -> nothing more is sent (no name read, no retry)', async () => {
  const t = installed();
  t.fault(isSelect, { mode: 'drop-reply' });
  const { r, e } = await runner(t).go('files-load-inception');
  assert.match(e.message, /SelectBassSlot: no reply/);
  assert.ok(isSelect(t.requests[t.requests.length - 1]), 'the select is the last thing sent');
  assert.equal(count(t, SET, 0x03, 0x0022), 1);
  assert.equal(r.bassAfter, undefined);
});

test('files-restore-bass: reads the stock Bass back against the PC copy, then loads it', async () => {
  const t = installed();
  await runner(t).go('files-load-inception');
  t.requests.length = 0;
  const { r, e } = await runner(t).go('files-restore-bass');
  assert.equal(e, undefined, e?.message);
  assert.equal(r.pass, true);
  assert.equal(r.bassBefore, 'TESTSND');
  assert.equal(r.bassAfter, 'Orba2Bass');
  assert.deepEqual(appSets(t), [0x0027, 0x0022]);
  assert.deepEqual(t.requests.find(isAssign), [SET, 0x03, 0x00, 0x27, ...filenameBytes(STOCK_BASS.file)]);
  assert.deepEqual(fileMutations(t), []);
});

test('files-restore-bass: a PC copy with the wrong CRC, or a stock file that differs on the Orba -> nothing loaded', async () => {
  let t = installed();
  let h = runner(t, { host: { stock: ascii('not the stock bass') } });
  let { e } = await h.go('files-restore-bass');
  assert.match(e.message, /refused: the PC copy of .* has CRC/);
  assert.equal(h.opened(), 0);

  t = installed();
  const pc = Uint8Array.from(t.fs.get('/Presets/Bass', STOCK_BASS.file).data);
  const d = Uint8Array.from(pc); d[10] ^= 1;
  t.fs.addFile('/Presets/Bass', STOCK_BASS.file, d);
  ({ e } = await runner(t, { host: { stock: pc } }).go('files-restore-bass'));
  assert.match(e.message, /not byte-identical/);
  assert.deepEqual(appSets(t), []);
});

// ---- the encoder and the session guard ---------------------------------------------------------
test('encoder: the load commands are gated, the part assigns only (never 03@0023/0024), and take exactly [name:128][00] and [00]', () => {
  const okAssign = [...field(PRESET), 0];
  assert.throws(() => encodeCommand(SET, 0x03, 0x0027, okAssign), /AssignBassPreset is gated \(spec §4 R11, flag F1/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0022, [0]), /SelectBassSlot is gated/);
  const ctx = { readOnly: true, gates: { loadSound: true } };
  assert.deepEqual(encodeCommand(SET, 0x03, 0x0027, okAssign, ctx), [SET, 0x03, 0x00, 0x27, ...filenameBytes(PRESET)]);
  assert.deepEqual(encodeCommand(SET, 0x03, 0x0022, [0], ctx), [SET, 0x03, 0x00, 0x22, 0]);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0027, [...field(PRESET), 1], ctx), /slot must be 0/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0027, field(PRESET), ctx), /needs exactly \[name:128\]\[slot\]/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0027, [...field('Orba2Bass.artipreset'), 0], ctx), /not a preset file name/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0027, [...field('../x_0123456789abcdef0123456789abcdef.artipreset'), 0], ctx), /not a preset file name/);
  const spill = [...field(PRESET), 0]; spill[120] = 0x41;
  assert.throws(() => encodeCommand(SET, 0x03, 0x0027, spill, ctx), /bytes after its NUL/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0022, [1], ctx), /takes exactly \[00\]/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0022, [0, 0], ctx), /takes exactly \[00\]/);
  for (const param of [0x0021, 0x0023, 0x0024, 0x0025, 0x002a, 0x0001, 0x0019, 0x001a, 0x001b]) {
    assert.throws(() => encodeCommand(SET, 0x03, param, [0], ctx), /not on the file-transfer whitelist/, `SET 03@${param.toString(16)}`);
  }
  assert.deepEqual(encodeCommand(GET, 0x03, 0x001b, []), [GET, 0x03, 0x00, 0x1b]);
  // drumkit: 03@0026 (the Drum assign) is on the list now, gated the same way, in the assign form only.
  assert.throws(() => encodeCommand(SET, 0x03, 0x0026, [0], ctx), /AssignDrumPreset needs exactly \[name:128\]\[slot\]/);
  // lead and chord: 03@0029 (Lead) and 03@0028 (Chord) too, gated the same way, in the assign form only (loadPartPreset).
  assert.throws(() => encodeCommand(SET, 0x03, 0x0029, [0], ctx), /AssignLeadPreset needs exactly \[name:128\]\[slot\]/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0028, [0], ctx), /AssignChordPreset needs exactly \[name:128\]\[slot\]/);
  assert.equal(WHITELIST.filter(e => e.gate === 'loadSound').length, 5);
});

test('loadBassPreset: refuses without both switches, a bad name or no expected bytes; nothing is sent', async () => {
  const t = installed();
  const bytes = presetXml();
  for (const [opts, call] of [
    [{ readOnly: true }, s => s.loadBassPreset(PRESET, bytes, { allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadBassPreset(PRESET, bytes)],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadBassPreset('Orba2Bass.artipreset', bytes, { allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadBassPreset(PRESET, null, { allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadBassPreset(PRESET, Array.from(bytes), { allowLoad: true })],
  ]) {
    const s = new FileSession(t, opts);
    await assert.rejects(call(s), /refused/);
  }
  assert.equal(t.requests.length, 0);
  const s = new FileSession(t, { readOnly: true, enableLoadSound: true });
  const res = await s.loadBassPreset(PRESET, bytes, { allowLoad: true });
  assert.equal(res.name, PRESET);
  assert.equal(res.listingCrc, crc16arc(bytes));
  assert.equal(t.regs.bassName, 'TESTSND');
});
