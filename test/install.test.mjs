// R9 (files-write-ramp) and the sound install (src/core/install.js, files-install-inception) against the
// simulated Orba: the checks made before anything is sent, the exact order of operations, never-overwrite,
// resuming over files already there, and the cleanup. No hardware. The real INCEPTION files are used
// too when this PC has them (skipped otherwise).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crc16arc, joinPath, GET, SET } from '../src/core/files.js';
import { MockTransport } from '../src/core/mock.js';
import { fileTestPlanError, FILE_WRITE_TEST_NAMES } from '../src/renderer/filetests.js';
import { planUserPresetInstall, installUserPreset, checkWavCanonical, parseSampleRefs, USER_POOLS } from '../src/core/install.js';
import { createFileWriteTests, testWav, testNames, RAMP_SIZES, INCEPTION } from '../src/renderer/filewrite.js';
import { FileSession } from '../src/core/files.js';
import { planUserPresetRemove, removeUserPreset, REMOVE_REFUSALS, removeStepGuard } from '../src/core/install.js';
import { MOCK_CONTENT_VERSION, MOCK_SONGS, MOCK_AUTOSAVE_SONG, MOCK_FACTORY_LIST_FILE, mockUsedSound, applyMockFault, mockFactoryList } from '../src/core/mock.js';
import { bassNamesSound, BASS_NAME_BYTES } from '../src/core/install.js';
import { bassNameCheck } from '../src/core/install.js';
import { bassIsAnother } from '../src/core/install.js';
import { fileURLToPath } from 'node:url';
import { DELETE_CHANGED_REASONS } from '../src/core/files.js';
import { unXml } from '../src/core/install.js';

const mock = (files = {}) => new MockTransport({ files: { latencyMs: 0, ...files } });
const isCmd = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;
const count = (t, cmd, group, param) => t.requests.filter(p => isCmd(p, cmd, group, param)).length;
const slotText = bytes => { const k = bytes.indexOf(0); return String.fromCharCode(...bytes.slice(0, k < 0 ? bytes.length : k)); };
function mutations(t) {
  return t.requests.filter(p => (p[0] === SET && p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])) || (p[0] === SET && p[1] === 0x03)).map(p => {
    if (p[1] === 0x03) return ['APP SET', (p[2] << 8) | p[3]];
    const param = (p[2] << 8) | p[3];
    if (param === 0x0008) return ['mkdir', slotText(p.slice(4, 132))];
    return [param === 1 ? 'write' : 'delete', joinPath(slotText(p.slice(4, 132)), slotText(p.slice(132, 260)))];
  });
}
const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));

// ---- a small user-sample Bass set, shaped like INCEPTION ------------------------------------------
const POOL = 'TESTSND_0123456789abcdef0123456789abcdef';
const PRESET = 'TESTSND_fedcba9876543210fedcba9876543210.artipreset';
const WAVS = [
  ['TESTSND0_00000000000000000000000000000000.wav', 3000],
  ['TESTSND1_11111111111111111111111111111111.wav', 1500],
  ['TESTSND2_22222222222222222222222222222222.wav', 800],
];
function presetXml({ uuid = 'fedcba9876543210fedcba9876543210', mode = 'Bass', major = '1', playback = '1', pool = 'User', sub = () => POOL, wavs = WAVS } = {}) {
  const ss = wavs.map(([n], i) => `      <SampledSound sampleIndex="${i}" pitch="${89.7689 * 2 ** i}" loopStart="0" loopEnd="0" name="TESTSND${i}"\r\n                    fileName="${n}" pool="${pool}"\r\n                    subdirectory="${sub(i)}"/>`).join('\r\n');
  return ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<PresetEntry name="TESTSND" description="test" tagList="#custom" uuid="${uuid}" readOnly="0"\r\n             mode="${mode}" artist="Artiphon" factory="0">\r\n  <SoundPreset name="TESTSND">\r\n    <Samples>\r\n${ss}\r\n    </Samples>\r\n  </SoundPreset>\r\n  <Compatibility audioEngineMajor="${major}" audioEngineMinor="4" samplePlayback="${playback}"/>\r\n</PresetEntry>\r\n`);
}
const SAMPLES = Object.fromEntries(WAVS.map(([n, size], i) => [n, testWav(size, 100 + i)]));
const EXPECTED = Object.fromEntries([...WAVS.map(([n]) => [n, { size: SAMPLES[n].length, crc: crc16arc(SAMPLES[n]) }]), [PRESET, { size: presetXml().length, crc: crc16arc(presetXml()) }]]);
const SET_ = { part: 'bass', presetName: PRESET, expected: EXPECTED };
const plan = (over = {}) => planUserPresetInstall({ part: 'bass', presetName: PRESET, presetBytes: presetXml(), samples: SAMPLES, ...over });

function runner(t, { flags = { allowDeviceWrite: true }, transport = t, installSet = SET_, host = {}, sessionOptions = { timeoutMs: 60 } } = {}) {
  const logs = [], slept = [];
  let opened = 0;
  const tests = createFileWriteTests({
    getTransport: async () => { opened++; return transport; },
    host: {
      saveTranscript: async () => {},
      readLibraryBytes: async (part, name) => (part === 'bass' && name === installSet.presetName ? { bytes: host.preset ?? presetXml() } : null),
      readUserSampleBytes: async (pool, name) => (pool === POOL && (host.samples ?? SAMPLES)[name] ? { bytes: (host.samples ?? SAMPLES)[name] } : null),
      ...(host.override || {}),
    },
    log: s => logs.push(s), flags, sessionOptions, installSet, sleep: async ms => { slept.push(ms); }, recoveryWaitMs: 10000,
  });
  return { tests, logs, slept, opened: () => opened, go: name => tests[name]().then(r => ({ r }), e => ({ e, r: e.details })) };
}

// ---- R9 ---------------------------------------------------------------------------------------------
test('testWav: exact size, canonical header, a near-silent pattern with no two chunks alike', () => {
  for (const size of RAMP_SIZES) {
    const w = testWav(size, 7);
    assert.equal(w.length, size);
    assert.ok(checkWavCanonical(w));
    const v = new DataView(w.buffer);
    let peak = 0; for (let o = 44; o < size; o += 2) peak = Math.max(peak, Math.abs(v.getInt16(o, true)));
    assert.ok(peak > 0 && peak <= 16, `peak ${peak}`);
    const chunks = new Set(); for (let o = 0; o < size; o += 504) chunks.add(Array.from(w.slice(o, o + 504)).join(','));
    assert.equal(chunks.size, Math.ceil(size / 504), 'every 504-byte chunk differs, so a misplaced chunk cannot read back identical');
  }
  assert.deepEqual(testWav(2000, 1), testWav(2000, 1));
  assert.notDeepEqual(testWav(2000, 1), testWav(2000, 2));
  assert.throws(() => testWav(2001));
});

test('the write rungs run alone and need --allow-device-write', async () => {
  assert.deepEqual(FILE_WRITE_TEST_NAMES, ['files-write-tiny', 'files-write-ramp', 'files-install-inception', 'files-load-inception', 'files-restore-bass']);
  for (const n of FILE_WRITE_TEST_NAMES) {
    assert.equal(fileTestPlanError([n]), null);
    assert.match(fileTestPlanError([n, 'read']), /must run alone/);
    const t = mock();
    const h = runner(t, { flags: {} });
    const { e } = await h.go(n);
    assert.match(e.message, new RegExp(`refused: ${n} ${n === 'files-load-inception' || n === 'files-restore-bass' ? 'loads a sound on' : 'writes to'} the Orba`));
    assert.equal(h.opened(), 0); assert.equal(t.requests.length, 0);
  }
});

test('R9 on the simulated Orba: 2,000 B (4 chunks) then 20,000 B (40 chunks), 504 + 20-byte messages, each read back and deleted', async () => {
  const t = mock();
  const h = runner(t);
  const { r, e } = await h.go('files-write-ramp');
  assert.equal(e, undefined, e?.message);
  assert.equal(r.pass, true);
  assert.deepEqual(r.files.map(f => [f.size, f.write.readBackEqual, f.write.listed, f.deleted]), [[2000, true, true, true], [20000, true, true, true]]);
  const m = mutations(t);
  assert.equal(m.length, 6);
  assert.deepEqual(m.map(x => x[0]), ['mkdir', 'mkdir', 'write', 'delete', 'write', 'delete']);
  assert.ok(m.slice(1).every(x => x[1].startsWith(r.dir)), 'everything after the first mkdir is inside the test folder');
  assert.equal(count(t, SET, 0x01, 0x0005), 44, 'one ProcessRx per chunk');
  const rx = t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004)).map(p => p.length - 1);
  assert.equal(rx.filter(n => n === 504).length, 3 + 39, 'every full chunk opens with a 504-byte message');
  assert.equal(rx.filter(n => n === 20).length, 3 + 39, '... and ends with a 20-byte one (15 chunk bytes)');
  assert.equal(t.rejected.length, 0);
  assert.deepEqual(r.folderAfter, []);
  assert.deepEqual(r.leftOnOrba, [`${r.dir}/ (the test folder; it stays)`]);
  assert.equal(r.maxMessage, 504);
});

test('R9 with --max-message=128 (the spec fallback): same files, more messages, still identical', async () => {
  const t = mock({ maxMessage: 143 });
  const h = runner(t, { flags: { allowDeviceWrite: true, maxMessage: 128 } });
  const { r, e } = await h.go('files-write-ramp');
  assert.equal(e, undefined, e?.message);
  assert.equal(r.maxMessage, 128);
  assert.ok(t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004)).every(p => p.length - 1 <= 143));
});

test('R9: a chunk the Orba garbles is caught by the read-back; the file is deleted', async () => {
  const t = mock();
  let n = 0;
  const wrap = { request: async (payload, opts) => {
    const p = Array.from(payload);
    // corrupt the 10th chunk message of the run (inside the 20 KB file) on its way in
    if (isCmd(p, SET, 0x01, 0x0004) && p.length - 1 === 504 && ++n === 10) p[200] ^= 0x01;
    return t.request(p, opts);
  } };
  const { r, e } = await runner(t, { transport: wrap }).go('files-write-ramp');
  assert.match(e.message, /read-back differs/);
  assert.equal(r.files[0].deleted, true);
  assert.equal(r.files[1].deleted, true, 'the bad file is ours (Close 00), so the cleanup deletes it once');
  assert.deepEqual(r.cleanup.folderAfter, []);
});

// ---- the install: checks before anything is sent ----------------------------------------------------
test('planUserPresetInstall: a good set passes; smallest WAV first; paths and CRCs laid out', () => {
  const p = plan({ expected: EXPECTED });
  assert.equal(p.poolDir, `${USER_POOLS}/${POOL}`);
  assert.equal(p.presetDir, '/Presets/Bass');
  assert.deepEqual(p.wavs.map(w => w.size), [800, 1500, 3000]);
  assert.equal(p.title, 'TESTSND');
  assert.equal(p.totalBytes, 800 + 1500 + 3000 + presetXml().length);
});

test('planUserPresetInstall refuses, before anything is sent: wrong part, names, engine, pools, missing or odd WAVs, expected mismatch', () => {
  const cases = [
    // Lead and Chord sounds can be planned too (ownparts.js); the preset's mode must be the part's.
    [{ part: 'drum' }, /only Bass, Lead or Chord user-sample presets can be installed \(spec §3\.5\); asked for "drum"/],
    [{ part: '__proto__' }, /only Bass, Lead or Chord/],
    [{ part: 'lead' }, /mode is "Bass", not "Lead"/],
    [{ part: 'chord' }, /mode is "Bass", not "Chords"/],
    [{ presetName: 'TEST SND_fedcba9876543210fedcba9876543210.artipreset' }, /preset name/],
    [{ presetBytes: presetXml({ uuid: '0'.repeat(32) }) }, /uuid/],
    [{ presetBytes: presetXml({ mode: 'Lead' }) }, /mode is "Lead"/],
    [{ presetBytes: presetXml({ major: '2' }) }, /engine 2\.x/],
    [{ presetBytes: presetXml({ playback: '0' }) }, /not a sample-playback/],
    [{ presetBytes: presetXml({ pool: 'ArtiphonBasic' }) }, /User pool/],
    [{ presetBytes: presetXml({ sub: i => (i ? POOL : 'OTHER_0123456789abcdef0123456789abcdef') }) }, /one pool folder/],
    [{ samples: { ...SAMPLES, [WAVS[1][0]]: undefined } }, /missing on this PC/],
    [{ samples: { ...SAMPLES, [WAVS[1][0]]: (() => { const w = testWav(1500); w[22] = 2; return w; })() } }, /mono/],
    [{ samples: { ...SAMPLES, [WAVS[1][0]]: (() => { const w = testWav(1500); new DataView(w.buffer).setUint32(24, 44100, true); return w; })() } }, /48000 Hz/],
    [{ expected: { ...EXPECTED, [WAVS[0][0]]: { size: 3000, crc: 1 } } }, /expected 3000 B, CRC 1/],
    [{ expected: { ...EXPECTED, 'EXTRA_00000000000000000000000000000000.wav': { size: 1, crc: 1 } } }, /does not refer to/],
  ];
  for (const [over, re] of cases) assert.throws(() => plan(over), re, JSON.stringify(Object.keys(over)));
  assert.equal(parseSampleRefs(String.fromCharCode(...presetXml())).length, 3);
});

// ---- the install on the simulated Orba ----------------------------------------------------------------
test('install on the simulated Orba: mkdirs, WAVs smallest first, the preset LAST; every file identical; no select, no delete', async () => {
  const t = mock();
  const h = runner(t);
  const { r, e } = await h.go('files-install-inception');
  assert.equal(e, undefined, e?.message);
  assert.equal(r.pass, true);
  const poolDir = `${USER_POOLS}/${POOL}`;
  assert.deepEqual(mutations(t), [
    ['mkdir', USER_POOLS], ['mkdir', poolDir],
    ['write', joinPath(poolDir, WAVS[2][0])], ['write', joinPath(poolDir, WAVS[1][0])], ['write', joinPath(poolDir, WAVS[0][0])],
    ['write', joinPath('/Presets/Bass', PRESET)],
  ]);
  for (const [n] of WAVS) assert.deepEqual(t.fs.get(poolDir, n).data, SAMPLES[n]);
  assert.deepEqual(t.fs.get('/Presets/Bass', PRESET).data, presetXml());
  assert.equal(count(t, SET, 0x09, 0x0003), 0);
  assert.deepEqual(r.onOrba, [`${poolDir}/ with all 3 samples (verified)`, `/Presets/Bass/${PRESET} (verified)`]);
  assert.ok(r.wavs.every(w => w.status === 'written' && w.readBackEqual) && r.preset.readBackEqual);
});

test('install again: everything already there and identical -> nothing written, nothing deleted', async () => {
  const t = mock();
  await runner(t).go('files-install-inception');
  const before = t.requests.length;
  const { r, e } = await runner(t).go('files-install-inception');
  assert.equal(e, undefined, e?.message);
  const again = t.requests.slice(before);
  assert.equal(again.filter(p => isCmd(p, SET, 0x09, 0x0001) || isCmd(p, SET, 0x09, 0x0003)).length, 0, 'no OpenForWrite, no DeleteFile');
  assert.ok(r.wavs.every(w => w.status === 'already there'));
  assert.equal(r.preset.status, 'already there');
});

test('install: resumes over a pool folder with some identical WAVs; refuses one that differs or does not belong', async () => {
  const poolDir = `${USER_POOLS}/${POOL}`;
  let t = mock();
  t.fs.addFile(poolDir, WAVS[2][0], SAMPLES[WAVS[2][0]]);
  let { r, e } = await runner(t).go('files-install-inception');
  assert.equal(e, undefined, e?.message);
  assert.deepEqual(r.wavs.map(w => w.status), ['already there', 'written', 'written']);
  assert.equal(count(t, SET, 0x09, 0x0008), 1, 'only the /SamplePools/User mkdir (the pool folder was there)');

  t = mock();
  t.fs.addFile(poolDir, WAVS[2][0], testWav(800, 999));
  ({ r, e } = await runner(t).go('files-install-inception'));
  assert.match(e.message, /different bytes; files are never overwritten/);
  assert.equal(count(t, SET, 0x09, 0x0001), 0, 'nothing opened for write');

  t = mock();
  t.fs.addFile(poolDir, 'OTHER0_99999999999999999999999999999999.wav', testWav(100));
  ({ e } = await runner(t).go('files-install-inception'));
  assert.match(e.message, /not part of this sound/);
  assert.equal(count(t, SET, 0x09, 0x0001), 0);
});

test('install: a different preset of the same name stops the run BEFORE any WAV is written', async () => {
  const t = mock();
  t.fs.addFile('/Presets/Bass', PRESET, ascii('<?xml version="1.0"?>other'));
  const { r, e } = await runner(t).go('files-install-inception');
  assert.match(e.message, /different bytes; files are never overwritten/);
  assert.deepEqual(t.fs.get('/Presets/Bass', PRESET).data, ascii('<?xml version="1.0"?>other'));
  assert.deepEqual(mutations(t), [], 'no mkdir, no OpenForWrite, no DeleteFile');
  assert.deepEqual(r.cleanup.deletes, []);
});

test('install: a WAV fails halfway (RX status 1) -> the preset is never written; the partial WAV (ours) is deleted, verified ones stay', async () => {
  const t = mock();
  let n = 0;
  t.fault(p => isCmd(p, GET, 0x01, 0x000a) && ++n === 6, { mode: 'reply', reply: [0x02, 0x01, 0x00, 0x0a, 0x01] });
  const { r, e } = await runner(t).go('files-install-inception');
  assert.match(e.message, /RX_OP_FAILED/);
  assert.equal(mutations(t).filter(x => x[0] === 'write' && x[1].startsWith('/Presets')).length, 0, 'no preset without all its samples (K2)');
  assert.equal(r.cleanup.presetOnOrba, false);
  assert.deepEqual(r.cleanup.poolAfter, [WAVS[2][0]], 'the verified 800-byte WAV stays; the partial 1500-byte one is gone');
  assert.deepEqual(r.onOrba, [`${USER_POOLS}/${POOL}/ with 1 of 3 samples verified`]);
  assert.equal(count(t, SET, 0x09, 0x0003), 1);
  // and a second run resumes: the verified WAV is kept, the other two and the preset are written
  const again = await runner(t).go('files-install-inception');
  assert.equal(again.e, undefined, again.e?.message);
  assert.deepEqual(again.r.wavs.map(w => w.status), ['already there', 'written', 'written']);
});

test('install: the preset reads back wrong -> the preset (ours) is deleted once; the verified WAVs stay', async () => {
  const t = mock();
  let reading = false;
  const wrap = { request: async (payload, opts) => {
    const p = Array.from(payload);
    if (isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === PRESET) reading = true;
    const reply = await t.request(payload, opts);
    if (reading && isCmd(p, GET, 0x01, 0x0010) && reply.length > 4 + 8 + 50) { reading = false; const c = Array.from(reply); c[c.length - 1] ^= 0xff; return c; }
    return reply;
  } };
  const { r, e } = await runner(t, { transport: wrap }).go('files-install-inception');
  assert.match(e.message, /read-back differs/);
  assert.deepEqual(r.cleanup.deletes.filter(d => d.deleted).map(d => d.name), [PRESET]);
  assert.equal(t.fs.get('/Presets/Bass', PRESET), null);
  assert.equal(r.cleanup.presetOnOrba, false);
  assert.deepEqual(r.cleanup.poolAfter.sort(), WAVS.map(w => w[0]).sort());
  assert.equal(count(t, SET, 0x09, 0x0003), 1);
});

test('install: a PC file that does not match the expected record is refused before the port opens', async () => {
  const t = mock();
  const bad = { ...SAMPLES, [WAVS[0][0]]: testWav(3000, 5) };
  const h = runner(t, { host: { samples: bad } });
  const { e } = await h.go('files-install-inception');
  assert.match(e.message, /refused: .*expected 3000 B/);
  assert.equal(h.opened(), 0);
});

// ---- the real INCEPTION files (when this PC has them) ---------------------------------------------------
const LIB = join(homedir(), 'OneDrive', 'Documents', 'Artiphon', 'Common');
const incPreset = `${LIB}/Presets/Bass/${INCEPTION.presetName}`;
test('INCEPTION from the PC library: matches the April record, plans, and installs on the simulated Orba', { skip: !existsSync(incPreset) && 'no INCEPTION files on this PC' }, async () => {
  const presetBytes = new Uint8Array(readFileSync(incPreset));
  const refs = parseSampleRefs(String.fromCharCode(...presetBytes));
  const samples = Object.fromEntries(refs.map(r => [r.fileName, new Uint8Array(readFileSync(`${LIB}/SamplePools/User/${r.subdirectory}/${r.fileName}`))]));
  const p = planUserPresetInstall({ part: 'bass', presetName: INCEPTION.presetName, presetBytes, samples, expected: INCEPTION.expected });
  assert.equal(p.wavs.length, 9);
  assert.equal(p.poolDir, '/SamplePools/User/INCEPTION_ec8e4eff10374af990d30cdc01cbcb46');
  assert.equal(Math.max(...p.wavs.map(w => joinPath(w.dir, w.name).length)), 108, 'the longest path is the proven 108');
  const t = mock();
  const s = new FileSession(t, { timeoutMs: 200 });
  const r = await installUserPreset(s, p);
  assert.equal(r.pass, true);
  for (const w of p.wavs) assert.deepEqual(t.fs.get(p.poolDir, w.name).data, w.bytes);
  assert.deepEqual(t.fs.get('/Presets/Bass', INCEPTION.presetName).data, presetBytes);
});

// ---- review round 3: partial files after a lost reply, battery, earlier partials, the report ----------
const PRESET_PATH = joinPath('/Presets/Bass', PRESET);
const isPresetOpen = p => isCmd(p, SET, 0x09, 0x0001) && slotText(p.slice(132, 260)) === PRESET;

test('install: a lost reply WHILE THE PRESET is written -> wait, one Close (00), the partial preset is deleted, a listing confirms', async () => {
  const t = mock();
  let inPreset = false, n = 0;
  const wrap = { request: async (payload, opts) => { const p = Array.from(payload); if (isPresetOpen(p)) inPreset = true; return t.request(payload, opts); } };
  t.fault(p => inPreset && isCmd(p, SET, 0x01, 0x0005) && ++n === 2, { mode: 'drop-reply' });   // the preset's 2nd chunk
  const h = runner(t, { transport: wrap });
  const { r, e } = await h.go('files-install-inception');
  assert.match(e.message, /ProcessRxBulkTransfer: no reply/);
  assert.deepEqual(h.slept, [10000]);
  assert.equal(r.cleanup.closeAfterAbort.code, 0);
  assert.deepEqual(r.cleanup.unfinishedDelete, { deleted: true, dir: '/Presets/Bass', name: PRESET });
  assert.equal(t.fs.get('/Presets/Bass', PRESET), null, 'no partial preset on the Orba');
  assert.equal(r.cleanup.presetOnOrba, false, 'the last look confirms it');
  assert.equal(count(t, SET, 0x09, 0x0003), 1);
  for (const [w] of WAVS) assert.deepEqual(t.fs.get(`${USER_POOLS}/${POOL}`, w).data, SAMPLES[w], 'the verified WAVs stay');
  assert.deepEqual(r.onOrba, [`${USER_POOLS}/${POOL}/ with 3 of 3 samples verified`]);
});

test('install: a lost OpenForWrite reply for the preset -> the empty file the Close commits is deleted', async () => {
  const t = mock();
  t.fault(isPresetOpen, { mode: 'drop-reply' });
  const { r } = await runner(t).go('files-install-inception');
  assert.equal(r.cleanup.closeAfterAbort.code, 0);
  assert.equal(r.cleanup.unfinishedDelete.deleted, true);
  assert.equal(t.fs.get('/Presets/Bass', PRESET), null);
});

test('install: the extra Close after a lost preset reply is lost too -> nothing more, and the report warns never to load it', async () => {
  const t = mock();
  let inPreset = false, n = 0;
  const wrap = { request: async (payload, opts) => { const p = Array.from(payload); if (isPresetOpen(p)) inPreset = true; return t.request(payload, opts); } };
  t.fault(p => inPreset && isCmd(p, SET, 0x01, 0x0005) && ++n === 1, { mode: 'drop-reply' });
  t.fault(p => inPreset && isCmd(p, SET, 0x09, 0x0002), { mode: 'drop-reply' });
  const { r } = await runner(t, { transport: wrap }).go('files-install-inception');
  assert.ok(isCmd(t.requests[t.requests.length - 1], SET, 0x09, 0x0002), 'the extra Close is the last thing sent');
  assert.equal(count(t, SET, 0x09, 0x0003), 0);
  assert.ok(r.onOrba.some(x => x.startsWith(PRESET_PATH) && /may be PARTIAL; never select or load it/.test(x)), JSON.stringify(r.onOrba));
  assert.ok(r.onOrba.some(x => /3 of 3 samples verified/.test(x)));
});

test('install: a lost reply mid-WAV -> the partial WAV is deleted after the Close (00); a second run resumes and completes', async () => {
  const t = mock();
  let n = 0;
  t.fault(p => isCmd(p, SET, 0x01, 0x0005) && ++n === 4, { mode: 'drop-reply' });   // 800 B = 2 chunks, then the 1500 B WAV's 2nd chunk
  const { r } = await runner(t).go('files-install-inception');
  assert.equal(r.cleanup.unfinishedDelete.deleted, true);
  assert.equal(r.cleanup.unfinishedDelete.name, WAVS[1][0]);
  assert.deepEqual(r.cleanup.poolAfter, [WAVS[2][0]]);
  const again = await runner(t).go('files-install-inception');
  assert.equal(again.e, undefined, again.e?.message);
  assert.equal(again.r.pass, true);
});

test('battery below 50 % -> refused before any mkdir or OpenForWrite (R9 and the install)', async () => {
  for (const name of ['files-write-ramp', 'files-install-inception', 'files-write-tiny']) {
    const t = mock();
    t.regs.battery = 20;
    const { r, e } = await runner(t).go(name);
    assert.match(e.message, /refused: the Orba battery is at 20 %/, name);
    assert.deepEqual(mutations(t), [], name);
    assert.equal(r.battery, undefined);
  }
  const t = mock();
  t.regs.battery = 50;
  const { r } = await runner(t).go('files-write-ramp');
  assert.equal(r.battery, 50);
  assert.equal(r.pass, true);
});

test('install: a PARTIAL preset or sample left by an earlier run is named as such, and never overwritten or deleted', async () => {
  let t = mock();
  t.fs.addFile('/Presets/Bass', PRESET, presetXml().slice(0, 300));
  let { r, e } = await runner(t).go('files-install-inception');
  assert.match(e.message, /is 300 of \d+ bytes: a PARTIAL preset left by an earlier run. Never select or load it/);
  assert.deepEqual(mutations(t), []);
  assert.ok(r.onOrba.some(x => x.includes('PARTIAL, left by an earlier run')));

  t = mock();
  t.fs.addFile(`${USER_POOLS}/${POOL}`, WAVS[1][0], SAMPLES[WAVS[1][0]].slice(0, 504));
  ({ r, e } = await runner(t).go('files-install-inception'));
  assert.match(e.message, /is 504 of 1500 bytes: a PARTIAL sample left by an earlier run/);
  assert.equal(count(t, SET, 0x09, 0x0001), 0);
  assert.equal(count(t, SET, 0x09, 0x0003), 0);
});

test('install report: everything written and verified, then a lost reply on the last counters read -> both reported verified', async () => {
  const t = mock();
  let n = 0;
  t.fault(p => isCmd(p, GET, 0x03, 0x002c) && ++n === 2, { mode: 'drop-reply' });   // the 'counters after' read
  const { r, e } = await runner(t).go('files-install-inception');
  assert.match(e.message, /PresetDirCounter: no reply/);
  assert.deepEqual(r.onOrba, [`${USER_POOLS}/${POOL}/ with 3 of 3 samples verified (not checked by a last listing)`, `${PRESET_PATH} (verified)`]);
  assert.equal(count(t, SET, 0x09, 0x0003), 0, 'verified files are never deleted');
});

test('install report: the pool mkdir reply is lost -> the folder is reported as maybe there', async () => {
  const t = mock();
  let n = 0;
  t.fault(p => isCmd(p, SET, 0x09, 0x0008) && ++n === 2, { mode: 'drop-reply' });
  const { r } = await runner(t).go('files-install-inception');
  assert.deepEqual(r.onOrba, [`${USER_POOLS}/${POOL}/ (maybe: its mkdir got no clear answer) with 0 of 3 samples verified (not checked by a last listing)`]);
});

// ---- recheck round: the report for files seen on the Orba before, and a preset that changes mid-run ----
test('install report: an earlier partial preset whose read-back loses a reply is still named, with the never-load warning', async () => {
  const t = mock();
  t.fs.addFile('/Presets/Bass', PRESET, presetXml().slice(0, 400));
  t.fault(p => isCmd(p, SET, 0x09, 0x0000), { mode: 'drop-request' });     // the OpenForRead of the early read-back
  t.fault(p => isCmd(p, SET, 0x09, 0x0002), { mode: 'drop-request' });     // and the recovery Close
  const { r } = await runner(t).go('files-install-inception');
  assert.deepEqual(r.onOrba, [`${PRESET_PATH} (on the Orba from before; NOT verified: it may be PARTIAL; never select or load it)`]);
  assert.deepEqual(mutations(t), []);
});

test('install report: a preset that matched early but reads back different at the end is NOT reported verified', async () => {
  const t = mock();
  t.fs.addFile('/Presets/Bass', PRESET, presetXml());
  const real = t._handle.bind(t);
  let flipped = false;
  t._handle = p => {
    // once the pool is complete (its final listing request goes out), change the preset on the "device"
    if (!flipped && isCmd(p, SET, 0x01, 0x0004) && p.length - 1 === 143 && slotText(p.slice(16, 144)) === '/Presets/Bass' && t.fs.get(`${USER_POOLS}/${POOL}`, WAVS[0][0])) {
      flipped = true; const d = Uint8Array.from(presetXml()); d[100] ^= 1; t.fs.addFile('/Presets/Bass', PRESET, d);
    }
    return real(p);
  };
  const { r, e } = await runner(t).go('files-install-inception');
  assert.ok(flipped);
  assert.match(e.message, /different bytes; files are never overwritten/);
  assert.ok(r.onOrba.some(x => x.startsWith(PRESET_PATH) && /never select or load it/.test(x)), JSON.stringify(r.onOrba));
  assert.ok(!r.onOrba.some(x => x === `${PRESET_PATH} (verified)`));
});

// ---- P4a: removing one of the user's own sounds (spec §5.1 K7b; build SPEC 6.3) ------------------------
// planUserPresetRemove and removeUserPreset with a remove-only FileSession on the simulated Orba with its
// remove seeds (factory list, saved state, songs). TESTSND (above) is the user's sound. No hardware.
const RM_POOL_DIR = `${USER_POOLS}/${POOL}`;
const RM_PRESET_PATH = `/Presets/Bass/${PRESET}`;
const BY_SIZE = WAVS.slice().sort((a, b) => a[1] - b[1]).map(([n]) => n);         // TESTSND2, TESTSND1, TESTSND0
const text = b => String.fromCharCode(...b);
const titled = title => ascii(text(presetXml()).replace('<PresetEntry name="TESTSND"', `<PresetEntry name="${title}"`));
const rmPlan = (bytes = presetXml(), pc = SAMPLES) => planUserPresetRemove(PRESET, bytes, pc);
// P4a hardening round 4 (2026-12-06):
// S4: a settings file whose PresetEntry, SoundPreset and SampleSet names are all 'Deep Sub' (the stem is still TESTSND),
// so 'TESTSND' is the stem's name only (in titled('Deep Sub') the SoundPreset name is TESTSND too)
const deepAll = () => ascii(text(presetXml()).replace('<PresetEntry name="TESTSND"', '<PresetEntry name="Deep Sub"').replace('<SoundPreset name="TESTSND"', '<SoundPreset name="Deep Sub"')
  .replace('<Samples>', '<SampleSet name="Deep Sub">').replace('</Samples>', '</SampleSet>'));
// S1, S3: a sound record made by hand (as a stored record may be), for names a plan now refuses as notPlain
const soundOf = (title, soundNames = ['TESTSND']) => ({ title, stem: 'TESTSND', soundNames });
const keyOf = fn => { try { fn(); return null; } catch (e) { return e.key ?? `no key: ${e.message}`; } };
const bassRaw = s => ({ raw: [...ascii(s), ...new Array(Math.max(0, 63 - s.length)).fill(0)], text: s.trim() });
function rmOrba({ preset = presetXml(), wavs = WAVS.map(([n]) => n), bass = 'Orba 2 Bass' } = {}) {
  const t = new MockTransport({ files: { latencyMs: 0, removeSeeds: true } });
  if (preset) t.fs.addFile('/Presets/Bass', PRESET, preset);
  for (const n of wavs) t.fs.addFile(RM_POOL_DIR, n, SAMPLES[n]);
  t.regs.bassName = bass;
  return t;
}
async function remove(t, { plan = rmPlan(), expectedVersion = MOCK_CONTENT_VERSION, stopAfterPreset = false, onStep = null } = {}) {
  const steps = [];
  const step = async (label, fn, o = {}) => { steps.push({ label, guard: o.guard === true }); if (onStep) await onStep(label, t); return fn(); };
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  const r = {};
  let error = null;
  try { await removeUserPreset(s, plan, { step, r, expectedVersion, stopAfterPreset }); } catch (e) { error = e; }
  return { r, s, error, steps, labels: steps.map(x => x.label) };
}
const deletesOf = t => t.requests.filter(p => isCmd(p, SET, 0x09, 0x0003)).map(p => joinPath(slotText(p.slice(4, 132)), slotText(p.slice(132, 260))));
const listOf = p => (isCmd(p, SET, 0x01, 0x0004) && p.length === 144 && p[7] === 0x0d ? slotText(p.slice(16, 144)) : null);
const opensOf = (t, dir, name) => t.requests.filter(p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(4, 132)) === dir && slotText(p.slice(132, 260)) === name).length;
function refusedNothingSent(o, key) {
  assert.equal(o.error, null, o.error?.message);
  assert.equal(o.r.refused, true, `refused (${key})`);
  assert.equal(o.r.refusedWhy.key, key, o.r.refusedWhy?.text);
  assert.ok(REMOVE_REFUSALS.includes(key));
  assert.equal(o.r.pass, false);
  assert.deepEqual(o.r.deleted, []);
  assert.equal(o.s.stopped == null || o.s.stopKind !== 'timeout', true);
  assert.equal(o.labels.some(l => l.startsWith('delete ')), false, 'no delete step');
}

test('P4a planUserPresetRemove: the settings file, its pool folder and every sound file it names with the PC bytes, smallest first; pure', () => {
  const p = rmPlan();
  assert.deepEqual([p.part, p.presetDir, p.preset.name, p.preset.dir, p.poolFolder, p.poolDir, p.title, p.stem], ['bass', '/Presets/Bass', PRESET, '/Presets/Bass', POOL, RM_POOL_DIR, 'TESTSND', 'TESTSND']);
  assert.deepEqual(p.wavs.map(w => w.name), BY_SIZE);
  assert.deepEqual(p.wavs.map(w => w.dir), [RM_POOL_DIR, RM_POOL_DIR, RM_POOL_DIR]);
  assert.deepEqual(p.wavs.map(w => w.bytes), BY_SIZE.map(n => SAMPLES[n]));
  assert.deepEqual(p.preset.bytes, presetXml());
  assert.equal(p.totalBytes, presetXml().length + WAVS.reduce((n, [x]) => n + SAMPLES[x].length, 0));
  assert.equal(rmPlan(titled('Deep Sub')).title, 'Deep Sub');
  assert.deepEqual(planUserPresetRemove(PRESET, presetXml(), new Map(Object.entries(SAMPLES))).wavs.map(w => w.name), BY_SIZE, 'a Map works too');
  // refused, with its key
  const key = fn => { try { fn(); return null; } catch (e) { return e.key; } };
  const missing = { ...SAMPLES }; delete missing[WAVS[1][0]];
  assert.equal(key(() => rmPlan(presetXml(), missing)), 'noPcCopy');
  assert.equal(key(() => rmPlan(presetXml(), { ...SAMPLES, [WAVS[2][0]]: new Uint8Array(0) })), 'noPcCopy');
  assert.equal(key(() => rmPlan(ascii(text(presetXml()).replace('factory="0"', 'factory="1"')))), 'factory');
  assert.equal(key(() => rmPlan(ascii(text(presetXml()).replace('readOnly="0"', 'readOnly = \'1\'')))), 'factory');
  for (const [why, fn] of Object.entries({
    // Lead and Chord sounds plan in their own folder now (ownparts.js); Drum, "Chord" (the mode is "Chords") and no mode do not
    drum: () => rmPlan(presetXml({ mode: 'Drum' })),
    chordNoS: () => rmPlan(presetXml({ mode: 'Chord' })),
    lowerLead: () => rmPlan(presetXml({ mode: 'lead' })),
    noMode: () => rmPlan(ascii(text(presetXml()).replace('mode="Bass" ', ''))),
    otherPool: () => rmPlan(presetXml({ pool: 'ArtiphonBasic' })),
    twoFolders: () => rmPlan(presetXml({ sub: i => (i ? POOL : 'OTHER_0123456789abcdef0123456789abcdef') })),
    oddFolder: () => rmPlan(presetXml({ sub: () => 'tmp_0123456789abcdef0123456789abcdef' })),
    noSounds: () => rmPlan(presetXml({ wavs: [] })),
    notXml: () => rmPlan(ascii('hello')),
    empty: () => rmPlan(new Uint8Array(0)),
    name: () => planUserPresetRemove('TESTSND.artipreset', presetXml(), SAMPLES),
    tmpName: () => planUserPresetRemove(`tmp_${PRESET}`, presetXml(), SAMPLES),
    oddWav: () => rmPlan(presetXml({ wavs: [['x.wav', 10]] }), { 'x.wav': ascii('RIFF') }),
  })) assert.equal(key(fn), 'notMine', why);
});

test('P4a removeUserPreset: every check before the first delete; the settings file first, then the sound files smallest first, a listing after each delete; delete steps are guarded', async () => {
  const t = rmOrba();
  const o = await remove(t);
  assert.equal(o.error, null, o.error?.message);
  assert.equal(o.r.refused, false, JSON.stringify(o.r.refusedWhy));
  assert.equal(o.r.pass, true);
  assert.equal(o.r.presetGone, true);
  assert.deepEqual(o.r.deleted, [RM_PRESET_PATH, ...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))]);
  assert.deepEqual(deletesOf(t), o.r.deleted, 'exactly these DeleteFile frames, in this order');
  assert.deepEqual(t.deletes.map(d => d.factory), [false, false, false, false]);
  assert.deepEqual(o.r.poolAfter, [], 'the folder is empty');
  assert.ok(t.fs.getDir(RM_POOL_DIR), 'and stays (DeleteDirectory is never sent)');
  assert.deepEqual([o.r.left, o.r.leftBytes, o.r.leftDifferent, o.r.absent], [[], 0, [], []]);
  // every DeleteFile is followed by a listing of its folder
  t.requests.forEach((p, i) => { if (isCmd(p, SET, 0x09, 0x0003)) assert.equal(listOf(t.requests[i + 1]), slotText(p.slice(4, 132))); });
  // the step order (SPEC 6.3, steps 1-13)
  const i = l => { const k = o.labels.indexOf(l); assert.ok(k >= 0, `step "${l}" ran: ${o.labels.join(' | ')}`); return k; };
  const order = ['read the factory list and version', 'read the Bass name', 'list /Presets/Bass', `read back before delete ${PRESET}`, 'list /Presets/Drum', 'list /Presets/Chord', 'list /Presets/Lead',
    `list ${USER_POOLS}`, `list ${RM_POOL_DIR}`, ...BY_SIZE.map(n => `read back before delete ${n}`), 'list /Songs', `read song ${MOCK_SONGS.plain}`, `read song ${MOCK_SONGS.uses}`, `read song ${MOCK_SONGS.unreadable}`,
    'read /PersistentState.xml', 'counters before', 'read the Bass name again', `delete ${PRESET}`, ...BY_SIZE.map(n => `delete ${n}`), `list ${RM_POOL_DIR} (after)`, 'counters after'];
  const at = order.map(i);
  assert.deepEqual(at, at.slice().sort((a, b) => a - b), 'in this order');
  assert.equal(o.labels[i(`delete ${PRESET}`) - 1], 'read the Bass name again', 'the Bass is read again immediately before the first delete (A7)');
  assert.equal(o.labels.at(-1), 'counters after');
  // another user settings file is read (MockUsed1); the factory ones are not; the autosave song is never opened
  const used = mockUsedSound();
  assert.ok(o.labels.includes(`read /Presets/Bass/${used.presetName} (another sound)`));
  assert.equal(o.labels.filter(l => / \(another sound\)$/.test(l)).length, 1, 'only the non-factory one');
  for (const p of ['Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset', '1981_2e7c0249d3f44ff5b098ddb16506e3ec.artipreset']) assert.equal(opensOf(t, '/Presets/Bass', p), 0, p);
  assert.equal(opensOf(t, '/Songs', MOCK_AUTOSAVE_SONG), 0);
  assert.ok(!o.labels.includes(`read song ${MOCK_AUTOSAVE_SONG}`));
  // guard: true on every delete and every read-back just before one; false elsewhere
  for (const x of o.steps) assert.equal(x.guard, /^(delete |read back before delete )/.test(x.label), x.label);
  assert.equal(o.steps.filter(x => x.guard && x.label.startsWith('delete ')).length, 4);
  assert.deepEqual([removeStepGuard(`delete ${PRESET}`), removeStepGuard('read the Bass name again'), removeStepGuard(`list ${RM_POOL_DIR}`)], [true, false, false]);
  // the counters are recorded (not a gate). MOCK-ONLY (P4a hardening H14): no settings-file delete was ever recorded on
  // hardware, so the 002C +1 below is only what the simulated Orba does (its _bump), not a fact about the real Orba.
  // The three sound files moving 002E matches R8/R9, where each WAV delete moved 002E once.
  assert.equal(o.r.countersAfter.preset.value - o.r.countersBefore.preset.value, 1, 'mock-only: the simulated Orba moves 002C for a settings-file delete');
  assert.equal(o.r.countersAfter.samplePool.value - o.r.countersBefore.samplePool.value, 3);
  assert.equal(o.r.contentVersion, MOCK_CONTENT_VERSION);
  assert.deepEqual(o.r.bassNames, ['Orba 2 Bass', 'Orba 2 Bass']);
  // nothing else that changes the Orba
  assert.deepEqual(mutations(t).map(([k]) => k), ['delete', 'delete', 'delete', 'delete']);
  assert.equal(o.s.stopped, null);
  assert.ok(t.fs.get('/Presets/Bass', used.presetName) && t.fs.get('/Presets/Bass', 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset'));
});

test('P4a removeUserPreset refuses when the Bass is this sound now (title or stem), empty or unreadable; nothing deleted (A2)', async () => {
  for (const [bass, key, plan] of [['TESTSND', 'bassIsThis'], ['  testsnd ', 'bassIsThis'], ['Deep Sub', 'bassIsThis', rmPlan(titled('Deep Sub'))], ['TESTSND', 'bassIsThis', rmPlan(titled('Deep Sub'))],
    ['', 'bassUnread'], ['   ', 'bassUnread'],
    // round 4 (S4): the stem alone ('Deep Sub' is the PresetEntry, SoundPreset and SampleSet name), and a Bass name
    // that begins with the stem
    ['TESTSND', 'bassIsThis', rmPlan(deepAll())], [' testsnd', 'bassIsThis', rmPlan(deepAll())], ['TESTSND 2', 'bassUnsure', rmPlan(deepAll())]]) {
    // P4a hardening H2: the settings file on the Orba is the plan's own, so step 3 would pass; only step 2 can refuse
    const t = rmOrba({ bass, preset: (plan ?? rmPlan()).preset.bytes });
    const o = await remove(t, plan ? { plan } : {});
    refusedNothingSent(o, key);
    assert.equal(deletesOf(t).length, 0, JSON.stringify(bass));
    assert.ok(!o.labels.includes('list /Presets/Bass'), 'refused at step 2, before any listing');
  }
  // the Bass name answers an error: unreadable
  const t = rmOrba();
  t.fault(MockTransport.match(GET, 0x03, 0x001b), { mode: 'reply', reply: [0x01, 0x00, 0x02] });
  refusedNothingSent(await remove(t), 'bassUnread');
  // a TESTSND2-like name: round 3 (R9) fails closed (the Orba might mark an edited sound with a suffix), bassUnsure;
  // a name that only shares a start with TESTSND is another sound
  const u = rmOrba({ bass: 'TESTSND2' });
  refusedNothingSent(await remove(u), 'bassUnsure');
  assert.equal((await remove(rmOrba({ bass: 'TEST SND2' }))).r.pass, true);
  // round 4 (S4): with that plan the stem is compared on its own: as a start of the Bass name and the Bass name as a
  // start of it; Orba 2 Bass is another sound
  const da = rmPlan(deepAll());
  assert.deepEqual([da.title, da.stem, da.soundNames], ['Deep Sub', 'TESTSND', ['Deep Sub']]);
  assert.deepEqual(['TESTSND 2', 'TESTS', 'Orba 2 Bass', 'TESTSND'].map(s => bassNameCheck(bassRaw(s), da)), ['unsure', 'unsure', 'other', 'this']);
  assert.equal((await remove(rmOrba({ preset: deepAll() }), { plan: da })).r.pass, true, 'Orba 2 Bass: removed');
});

test('P4a removeUserPreset: the Bass becomes this sound (or unreadable) just before the first delete -> refused, nothing deleted (A7), also when only sound files were left', async () => {
  for (const preset of [presetXml(), null]) {
    for (const [to, key] of [['TESTSND', 'bassChanged'], ['Deep Sub', 'bassChanged'], ['', 'bassUnread']]) {
      const t = rmOrba({ preset: preset && titled('Deep Sub') });
      const o = await remove(t, { plan: rmPlan(titled('Deep Sub')), onStep: label => { if (label === 'read the Bass name again') t.regs.bassName = to; } });
      refusedNothingSent(o, key);
      assert.equal(deletesOf(t).length, 0);
      assert.equal(o.labels.at(-1), 'read the Bass name again');
      assert.deepEqual(o.r.bassNames, ['Orba 2 Bass', to || null]);
      assert.deepEqual(o.r.left, [...(preset ? [RM_PRESET_PATH] : []), ...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))], 'what is still on the Orba');
      assert.ok(t.fs.get(RM_POOL_DIR, WAVS[0][0]));
    }
  }
  // round 4 (S4): the Bass becomes the stem alone (the plan's other names are all 'Deep Sub') just before the first delete
  for (const preset of [deepAll(), null]) {
    const t = rmOrba({ preset });
    const o = await remove(t, { plan: rmPlan(deepAll()), onStep: label => { if (label === 'read the Bass name again') t.regs.bassName = 'TESTSND'; } });
    refusedNothingSent(o, 'bassChanged');
    assert.deepEqual([o.labels.at(-1), deletesOf(t)], ['read the Bass name again', []]);
  }
});

test('P4a removeUserPreset: another settings file that names the pool folder or a sound file refuses (A4); a factory one is never read', async () => {
  const other = 'Other_abcdefabcdefabcdefabcdefabcdef12.artipreset';
  for (const [dir, body] of [['/Presets/Lead', `<x subdirectory="${POOL}"/>`], ['/Presets/Bass', `<x fileName="${WAVS[1][0]}"/>`], ['/Presets/Drum', `<x subdirectory="${POOL.toLowerCase()}"/>`], ['/Presets/Chord', `<x fileName="${WAVS[0][0].toUpperCase()}"/>`]]) {
    for (const preset of [presetXml(), null]) {
      const t = rmOrba({ preset });
      t.fs.addFile(dir, other, ascii(`<?xml version="1.0"?>\r\n<PresetEntry name="Other" mode="Lead">${body}</PresetEntry>\r\n`));
      const o = await remove(t);
      refusedNothingSent(o, 'otherUses');
      assert.equal(o.r.refusedWhy.file, joinPath(dir, other));
      assert.match(o.r.refusedWhy.text, /^Other uses TESTSND’s sound files\.$/);
      assert.equal(o.r.refusedWhy.reason, undefined, 'round 4: found by the name search, not by the bare id (S6)');
      assert.equal(deletesOf(t).length, 0);
    }
  }
  // one that cannot be read refuses too
  const t = rmOrba();
  t.fs.addFile('/Presets/Lead', other, ascii('<?xml version="1.0"?><PresetEntry/>'));
  t.fault(p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === other, { mode: 'reply', reply: [0x01, 0x00, 0x0f] });
  const o = await remove(t);
  refusedNothingSent(o, 'otherUnread');
  assert.equal(o.r.refusedWhy.file, `/Presets/Lead/${other}`);
  // a settings file that names another pool, and one not named .artipreset, are fine (round 4, S6: the other pool has
  // another 32-hex id; one with this pool folder's id names this sound by its id, below)
  const u = rmOrba();
  u.fs.addFile('/Presets/Lead', other, ascii('<?xml version="1.0"?><PresetEntry subdirectory="TESTSNDX_abcdefabcdefabcdefabcdefabcdefab"/>'));
  u.fs.addFile('/Presets/Lead', 'notes.txt', ascii(POOL));
  assert.equal((await remove(u)).r.pass, true);
  // round 4 (S6): another pool folder name that carries this pool folder's 32-hex id (was: removed)
  const ux = rmOrba();
  ux.fs.addFile('/Presets/Lead', other, ascii('<?xml version="1.0"?><PresetEntry subdirectory="TESTSNDX_0123456789abcdef0123456789abcdef"/>'));
  const uxo = await remove(ux);
  refusedNothingSent(uxo, 'otherUses');
  assert.deepEqual([uxo.r.refusedWhy.file, uxo.r.refusedWhy.reason], [`/Presets/Lead/${other}`, 'bareId']);
});

test('P4a removeUserPreset: a song that names the settings file, the pool folder or name="<Stem>" in a PresetRef refuses; an unreadable or non-XML song refuses; the autosave song is skipped (A4)', async () => {
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const xml = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`);
  for (const body of [`<PresetRef fileName="${PRESET}" name="Other" fileHash="0"/>`, `<PresetRef fileName="${PRESET.toUpperCase()}" name="x"/>`, `<Sample subdirectory="${POOL}"/>`,
    `<PresetRef fileName="Gone_00000000000000000000000000000000.artipreset" name="TESTSND"/>`, `<PresetRef fileName="x" NAME = "testsnd"/>`]) {
    const t = rmOrba();
    t.fs.addFile('/Songs', song, xml(body));
    const o = await remove(t);
    refusedNothingSent(o, 'songUses');
    assert.equal(o.r.refusedWhy.file, `/Songs/${song}`);
    assert.equal(o.r.refusedWhy.text, 'Mine uses TESTSND.');
    assert.equal(o.r.refusedWhy.reason, undefined, 'round 4: found by the name search, not by the bare id (S6)');
  }
  // the seeded song that names MockUsed1 refuses that sound, not this one
  const used = mockUsedSound();
  const m = rmOrba();
  const mo = await remove(m, { plan: planUserPresetRemove(used.presetName, used.presetBytes, used.samples) });
  refusedNothingSent(mo, 'songUses');
  assert.equal(mo.r.refusedWhy.file, `/Songs/${MOCK_SONGS.uses}`);
  // the name in a SongEntry, or a longer PresetRef name, is not this sound
  const n = rmOrba();
  n.fs.addFile('/Songs', song, xml('<SongEntry name="TESTSND"/><PresetRef fileName="x" name="TESTSND2"/>'));
  assert.equal((await remove(n)).r.pass, true);
  // --mock-fault=song-unreadable, and a song that is not XML
  const t = rmOrba();
  assert.equal(applyMockFault(t, 'song-unreadable'), true);
  const o = await remove(t);
  refusedNothingSent(o, 'songUnread');
  assert.equal(o.r.refusedWhy.file, `/Songs/${MOCK_SONGS.unreadable}`);
  for (const bytes of [ascii('not a song'), new Uint8Array([0xef, 0xbb, 0xbf, 0x3c])]) {
    const u = rmOrba();
    u.fs.addFile('/Songs', song, bytes);
    refusedNothingSent(await remove(u), 'songUnread');
  }
  // the reserved autosave song is skipped, even if it names the sound (it cannot be read on the Orba)
  const a = rmOrba();
  a.fs.addFile('/Songs', MOCK_AUTOSAVE_SONG, xml(`<PresetRef fileName="${PRESET}" name="TESTSND"/>`));
  a.fs.addFile('/Songs', 'DefaultSavedSong2.artisong', ascii('unreadable'));
  const ao = await remove(a);
  assert.equal(ao.r.pass, true, JSON.stringify(ao.r.refusedWhy));
  assert.equal(opensOf(a, '/Songs', MOCK_AUTOSAVE_SONG), 0);
});

test('P4a removeUserPreset: the saved state refuses when unreadable or when a whole attribute value is the settings file or the stem', async () => {
  const state = attrs => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" ${attrs} usbMode="0"/>\r\n`);
  for (const attrs of [`lastBass="${PRESET}"`, 'bassName="TESTSND"', `x="${PRESET.toUpperCase()}"`, 'y=" testsnd "']) {
    const t = rmOrba();
    t.fs.addFile('/', 'PersistentState.xml', state(attrs));
    const o = await remove(t);
    refusedNothingSent(o, 'stateUses');
    assert.equal(o.r.refusedWhy.file, '/PersistentState.xml');
  }
  for (const attrs of ['songName="TESTSND Song"', 'songFileName="TESTSND_old.artisong"', 'x="TESTSND2"']) {
    const t = rmOrba();
    t.fs.addFile('/', 'PersistentState.xml', state(attrs));
    assert.equal((await remove(t)).r.pass, true, attrs);
  }
  for (const bytes of [null, ascii('TemariState'), ascii('<?xml version="1.0"?>\r\n<Other a="1"/>')]) {
    const t = rmOrba();
    if (bytes) t.fs.addFile('/', 'PersistentState.xml', bytes); else t.fs.remove('/', 'PersistentState.xml');
    const o = await remove(t);
    refusedNothingSent(o, 'stateUnread');
    assert.equal(deletesOf(t).length, 0);
  }
});

test('P4a removeUserPreset: an extra file or folder in the pool folder, or a file named like it, refuses', async () => {
  const cases = [
    t => t.fs.addFile(RM_POOL_DIR, 'Extra_0123456789abcdef0123456789abcdef.wav', ascii('RIFF')),
    t => t.fs.addFile(RM_POOL_DIR, 'notes.txt', ascii('x')),
    t => t.fs.mkdirp(`${RM_POOL_DIR}/Sub_0123456789abcdef0123456789abcdef`),
    t => { const n = WAVS[1][0]; const b = t.fs.get(RM_POOL_DIR, n).data; t.fs.remove(RM_POOL_DIR, n); t.fs.addFile(RM_POOL_DIR, n.toUpperCase(), b); },
  ];
  for (const plant of cases) {
    const t = rmOrba();
    plant(t);
    const o = await remove(t);
    refusedNothingSent(o, 'extraFile');
    assert.match(o.r.refusedWhy.file, new RegExp(`^${RM_POOL_DIR}/`));
    assert.equal(deletesOf(t).length, 0);
  }
  const t = rmOrba({ wavs: [] });
  t.fs.getDir(USER_POOLS).children.delete(POOL.toLowerCase());
  t.fs.addFile(USER_POOLS, POOL, ascii('x'));
  const o = await remove(t);
  refusedNothingSent(o, 'extraFile');
  assert.equal(o.r.refusedWhy.file, RM_POOL_DIR);
});

test('P4a removeUserPreset: a settings file on the Orba that differs refuses the whole remove (D5); a sound file that differs is left and named', async () => {
  const d = Uint8Array.from(presetXml()); d[120] ^= 1;
  for (const preset of [d, presetXml().slice(0, -2)]) {
    const t = rmOrba({ preset });
    const o = await remove(t);
    refusedNothingSent(o, 'presetDiffers');
    assert.equal(o.r.refusedWhy.file, RM_PRESET_PATH);
    assert.equal(deletesOf(t).length, 0, 'not even the identical sound files');
  }
  const c = rmOrba({ preset: null });
  c.fs.addFile('/Presets/Bass', PRESET.replace('TESTSND', 'testsnd'), presetXml());
  refusedNothingSent(await remove(c), 'presetDiffers');
  // D5: a different sound file stays and is named; the others go
  const t = rmOrba();
  const odd = Uint8Array.from(SAMPLES[WAVS[1][0]]); odd[odd.length - 1] ^= 1;
  t.fs.addFile(RM_POOL_DIR, WAVS[1][0], odd);
  t.fs.remove(RM_POOL_DIR, WAVS[0][0]);
  const o = await remove(t);
  assert.equal(o.r.pass, true, JSON.stringify(o.r.refusedWhy));
  assert.deepEqual(o.r.leftDifferent, [{ name: WAVS[1][0], path: joinPath(RM_POOL_DIR, WAVS[1][0]), size: odd.length }]);
  assert.deepEqual(o.r.absent, [WAVS[0][0]]);
  assert.deepEqual(o.r.deleted, [RM_PRESET_PATH, joinPath(RM_POOL_DIR, WAVS[2][0])]);
  assert.deepEqual(deletesOf(t), o.r.deleted);
  assert.deepEqual([o.r.left, o.r.leftBytes], [[joinPath(RM_POOL_DIR, WAVS[1][0])], odd.length]);
  assert.deepEqual(o.r.poolAfter, [WAVS[1][0]]);
  assert.ok(t.fs.get(RM_POOL_DIR, WAVS[1][0]));
});

test('P4a removeUserPreset: a content version that is not the expected one, or factory guards that do not load, refuse before anything is listed', async () => {
  for (const expectedVersion of ['b'.repeat(40), null, '', 42]) {
    const t = rmOrba();
    const o = await remove(t, { expectedVersion });
    refusedNothingSent(o, 'orbaChanged');
    assert.deepEqual(o.labels, ['read the factory list and version']);
    assert.equal(o.r.contentVersion, MOCK_CONTENT_VERSION);
  }
  assert.equal((await remove(rmOrba(), { expectedVersion: ` ${MOCK_CONTENT_VERSION.toUpperCase()} ` })).r.pass, true, 'trimmed, any case');
  for (const plant of [t => t.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList([], 999)), t => t.fs.remove('/', MOCK_FACTORY_LIST_FILE.name), t => t.fs.addFile('/', 'temari_factory_content_version.txt', ascii('1.1.17'))]) {
    const t = rmOrba();
    plant(t);
    const o = await remove(t);
    refusedNothingSent(o, 'guards');
    assert.deepEqual(o.labels, ['read the factory list and version']);
  }
});

test('P4a removeUserPreset: the settings file is not on the Orba -> presetGone "already", step 10 skipped and logged, the Bass read again before the first sound file', async () => {
  const t = rmOrba({ preset: null });
  const o = await remove(t);
  assert.equal(o.r.pass, true, JSON.stringify(o.r.refusedWhy));
  assert.equal(o.r.presetGone, 'already');
  assert.equal(o.r.presetNote, 'The settings file is not on your Orba. Only sound files are removed.');
  assert.deepEqual(o.r.deleted, BY_SIZE.map(n => joinPath(RM_POOL_DIR, n)));
  assert.deepEqual(deletesOf(t), o.r.deleted);
  const k = o.labels.indexOf('skipped: the settings file is not on the Orba');
  assert.ok(k > 0);
  assert.equal(o.steps[k].guard, false);
  assert.deepEqual(o.labels.slice(k - 1, k + 2), ['read the Bass name again', 'skipped: the settings file is not on the Orba', `delete ${BY_SIZE[0]}`]);
  assert.ok(o.labels.includes('list /Presets/Lead'), 'step 4 always runs');
  assert.ok(!o.labels.includes(`read back before delete ${PRESET}`));
  // nothing of the sound on the Orba at all: nothing to delete, no Bass re-read
  const u = rmOrba({ preset: null, wavs: [] });
  const n = await remove(u);
  assert.equal(n.r.pass, true);
  assert.equal(n.r.nothingToDelete, true);
  assert.deepEqual(n.r.absent, BY_SIZE);
  assert.equal(deletesOf(u).length, 0);
  assert.ok(!n.labels.includes('read the Bass name again'));
  // no pool folder at all
  const w = rmOrba({ preset: presetXml(), wavs: [] });
  w.fs.getDir(USER_POOLS).children.delete(POOL.toLowerCase());
  const wo = await remove(w);
  assert.equal(wo.r.pass, true);
  assert.deepEqual(wo.r.deleted, [RM_PRESET_PATH]);
  assert.equal(wo.r.poolAfter, undefined);
});

test('P4a removeUserPreset: stopAfterPreset (first-remove mode) returns partly after the settings file; a second run finishes the sound files', async () => {
  const t = rmOrba();
  const o = await remove(t, { stopAfterPreset: true });
  assert.equal(o.error, null);
  assert.deepEqual([o.r.partly, o.r.pass, o.r.presetGone], [true, false, true]);
  assert.deepEqual(o.r.deleted, [RM_PRESET_PATH]);
  assert.deepEqual(deletesOf(t), [RM_PRESET_PATH]);
  assert.deepEqual(o.r.left, BY_SIZE.map(n => joinPath(RM_POOL_DIR, n)));
  assert.equal(o.r.leftBytes, WAVS.reduce((n, [x]) => n + SAMPLES[x].length, 0));
  assert.equal(o.labels.at(-1), `delete ${PRESET}`);
  const f = await remove(t);
  assert.deepEqual([f.r.pass, f.r.presetGone], [true, 'already']);
  assert.deepEqual(f.r.deleted, BY_SIZE.map(n => joinPath(RM_POOL_DIR, n)));
  assert.deepEqual(deletesOf(t), [RM_PRESET_PATH, ...f.r.deleted]);
  // stopAfterPreset with no settings file on the Orba: nothing to stop after; the sound files go
  const u = rmOrba({ preset: null });
  const uo = await remove(u, { stopAfterPreset: true });
  assert.deepEqual([uo.r.partly, uo.r.pass, uo.r.deleted.length], [false, true, 3]);
});

test('P4a removeUserPreset: a lost DeleteFile reply mid-remove stops it (thrown), never resent; what is left is reported', async () => {
  const t = rmOrba();
  assert.equal(applyMockFault(t, 'delete-noanswer:2'), true);
  const o = await remove(t);
  assert.equal(o.error?.kind, 'timeout');
  assert.equal(o.s.stopKind, 'timeout');
  assert.deepEqual(deletesOf(t), [RM_PRESET_PATH, joinPath(RM_POOL_DIR, BY_SIZE[0])], 'two DeleteFile frames, the second never resent');
  assert.ok(isCmd(t.requests.at(-1), SET, 0x09, 0x0003), 'nothing after it');
  assert.deepEqual(o.r.deleted, [RM_PRESET_PATH]);
  assert.equal(o.r.pass, false);
  assert.equal(o.labels.at(-1), `delete ${BY_SIZE[0]}`);
  // a lost reply on a check (the Bass name, a song, another settings file, the saved state) is a stop too, not a refusal
  const reads = {
    bass: t => t.fault(MockTransport.match(GET, 0x03, 0x001b), { mode: 'drop-reply' }),
    song: t => t.fault(p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === MOCK_SONGS.uses, { mode: 'drop-reply' }),
    other: t => t.fault(p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === mockUsedSound().presetName, { mode: 'drop-reply' }),
    state: t => t.fault(p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === 'PersistentState.xml', { mode: 'drop-reply' }),
  };
  for (const [why, plant] of Object.entries(reads)) {
    const u = rmOrba();
    plant(u);
    const uo = await remove(u);
    assert.equal(uo.error?.kind, 'timeout', why);
    assert.equal(uo.r.refused, false, why);
    assert.equal(deletesOf(u).length, 0, why);
  }
});

test('P4a removeUserPreset: a file that changes on the Orba between the checks and its delete is left (changedAtDelete); nothing after it is deleted', async () => {
  const t = rmOrba();
  const o = await remove(t, { onStep: label => {
    if (label === `delete ${BY_SIZE[1]}`) { const b = Uint8Array.from(SAMPLES[BY_SIZE[1]]); b[50] ^= 1; t.fs.addFile(RM_POOL_DIR, BY_SIZE[1], b); }
  } });
  assert.equal(o.error, null);
  assert.equal(o.r.refusedWhy?.key, 'changedAtDelete');
  assert.equal(o.r.refusedWhy.file, joinPath(RM_POOL_DIR, BY_SIZE[1]));
  assert.deepEqual(o.r.deleted, [RM_PRESET_PATH, joinPath(RM_POOL_DIR, BY_SIZE[0])]);
  assert.deepEqual(deletesOf(t), o.r.deleted);
  assert.deepEqual(o.r.left, [joinPath(RM_POOL_DIR, BY_SIZE[1]), joinPath(RM_POOL_DIR, BY_SIZE[2])]);
  assert.equal(o.s.stopped, null);
  // the settings file changes before its delete: nothing at all is deleted
  const u = rmOrba();
  const uo = await remove(u, { onStep: label => { if (label === `delete ${PRESET}`) { const b = Uint8Array.from(presetXml()); b[200] ^= 1; u.fs.addFile('/Presets/Bass', PRESET, b); } } });
  assert.equal(uo.r.refusedWhy?.key, 'changedAtDelete');
  assert.deepEqual(deletesOf(u), []);
  assert.equal(uo.r.presetGone, false);
});

// ---- P4a hardening (2026-12-04): defence in depth for removeUserPreset (K7b) -------------------------------
// Each test below fails on a copy of the code with its hardening item taken back out (mut-p4ah in the build notes).
async function removeH(t, { plan = rmPlan(), expectedVersion = MOCK_CONTENT_VERSION, onStep = null } = {}) {
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  const steps = [];
  const step = async (label, fn, o = {}) => { steps.push({ label, guard: o.guard === true }); if (onStep) await onStep(label, s); return fn(); };
  const r = {};
  let error = null;
  try { await removeUserPreset(s, plan, { step, r, expectedVersion }); } catch (e) { error = e; }
  return { r, s, error, steps, labels: steps.map(x => x.label) };
}

test('P4a-H5 removeUserPreset makes its plan again from the plan\'s own files: another folder, pool folder, sound file folder, stem, title or file list refuses notMine before anything is sent', async () => {
  const other = mockUsedSound(), otherDir = `${USER_POOLS}/${other.poolFolder}`;
  const [otherWav, otherBytes] = [...other.samples][0];
  const tamper = {
    presetDir: p => ({ ...p, presetDir: '/Presets/Lead', preset: { ...p.preset, dir: '/Presets/Lead' } }),
    presetFileDir: p => ({ ...p, preset: { ...p.preset, dir: '/Presets/Lead' } }),
    poolDir: p => ({ ...p, poolDir: otherDir }),
    poolFolder: p => ({ ...p, poolFolder: other.poolFolder }),
    poolFolderAndDir: p => ({ ...p, poolFolder: other.poolFolder, poolDir: otherDir, wavs: p.wavs.map(w => ({ ...w, dir: otherDir })) }),
    soundFileDir: p => ({ ...p, wavs: p.wavs.map((w, i) => (i ? w : { ...w, dir: otherDir })) }),
    stem: p => ({ ...p, stem: 'TESTSN' }),
    title: p => ({ ...p, title: 'Something Else' }),
    titleOfOtherBytes: p => ({ ...p, preset: { ...p.preset, bytes: titled('Deep Sub') } }),
    extraSoundFile: p => ({ ...p, wavs: [...p.wavs, { name: otherWav, dir: p.poolDir, bytes: otherBytes, size: otherBytes.length }] }),
    missingSoundFile: p => ({ ...p, wavs: p.wavs.slice(1) }),
    twiceSoundFile: p => ({ ...p, wavs: [...p.wavs, p.wavs[0]] }),
    noPlan: () => null,
    emptyPlan: () => ({}),
  };
  for (const [why, f] of Object.entries(tamper)) {
    const t = rmOrba();
    const o = await removeH(t, { plan: f(rmPlan()) });
    refusedNothingSent(o, 'notMine');
    assert.deepEqual([o.labels, t.requests.length], [[], 0], `${why}: refused before anything was sent`);
    assert.equal(o.r.refusedWhy.text, 'This sound’s files on this PC do not match each other, so nothing was removed.');
    assert.ok(o.r.refusedWhy.detail, why);
  }
  // the plan as made passes; the run uses its own copy (bytes too), so a change to the plan object during the run
  // reaches nothing (the plan gets its own sound file bytes here, so the shared SAMPLES stay as they are)
  const t = rmOrba();
  const plan = rmPlan(presetXml(), Object.fromEntries(Object.entries(SAMPLES).map(([n, b]) => [n, Uint8Array.from(b)])));
  const o = await removeH(t, { plan, onStep: label => {
    if (label === 'read the Bass name again') { plan.wavs[0].dir = otherDir; plan.wavs[1].name = otherWav; plan.title = 'X'; plan.preset.dir = '/Presets/Lead'; plan.preset.bytes[200] ^= 1; plan.wavs[2].bytes[60] ^= 1; }
  } });
  assert.equal(o.r.pass, true, JSON.stringify(o.r.refusedWhy));
  assert.deepEqual(deletesOf(t), [RM_PRESET_PATH, ...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))]);
});

test('P4a-H6 a refusal at a delete that is not "the file changed on the Orba" is internal (a program error), not changedAtDelete; an error that is not a refusal is thrown unchanged', async () => {
  const INTERNAL = 'The app stopped the remove: something in it was not as expected. Nothing more was removed.';
  // a file may still be open just before the settings file's delete (deleteCheckedFile: fileOpen)
  const t = rmOrba();
  const o = await removeH(t, { onStep: (label, s) => { if (label === `delete ${PRESET}`) s.openFile = { mode: 'read', dir: '/Presets/Bass', name: PRESET, confirmed: false }; } });
  assert.equal(o.error, null, o.error?.message);
  assert.deepEqual([o.r.refusedWhy?.key, o.r.refusedWhy?.reason, o.r.refusedWhy?.text, o.r.refusedWhy?.file], ['internal', 'fileOpen', INTERNAL, RM_PRESET_PATH]);
  assert.deepEqual([deletesOf(t), o.r.deleted, o.r.presetGone, o.r.pass], [[], [], false, false]);
  // the same in the middle: what was deleted is reported, nothing after it is deleted
  const m = rmOrba();
  const mo = await removeH(m, { onStep: (label, s) => { if (label === `delete ${BY_SIZE[1]}`) s.openFile = { mode: 'read', dir: RM_POOL_DIR, name: BY_SIZE[1], confirmed: false }; } });
  assert.deepEqual([mo.r.refusedWhy?.key, mo.r.refusedWhy?.reason], ['internal', 'fileOpen']);
  assert.deepEqual(mo.r.deleted, [RM_PRESET_PATH, joinPath(RM_POOL_DIR, BY_SIZE[0])]);
  assert.deepEqual(deletesOf(m), mo.r.deleted);
  assert.deepEqual(mo.r.left, [joinPath(RM_POOL_DIR, BY_SIZE[1]), joinPath(RM_POOL_DIR, BY_SIZE[2])]);
  // a refusal with no reason (the session busy) is internal too
  const b = rmOrba();
  const bo = await removeH(b, { onStep: (label, s) => { if (label === `delete ${PRESET}`) s._busy = true; } });
  assert.deepEqual([bo.r.refusedWhy?.key, bo.r.refusedWhy?.reason, deletesOf(b).length], ['internal', null, 0]);
  // what did change on the Orba stays changedAtDelete: grown, gone, or marked read-only just before its delete
  const changed = {
    grown: u => u.fs.addFile(RM_POOL_DIR, BY_SIZE[0], Uint8Array.from([...SAMPLES[BY_SIZE[0]], 0])),
    gone: u => u.fs.remove(RM_POOL_DIR, BY_SIZE[0]),
  };
  for (const [why, plant] of Object.entries(changed)) {
    const u = rmOrba();
    const uo = await removeH(u, { onStep: label => { if (label === `delete ${BY_SIZE[0]}`) plant(u); } });
    assert.equal(uo.r.refusedWhy?.key, 'changedAtDelete', why);
    assert.deepEqual(deletesOf(u), [RM_PRESET_PATH], why);
  }
  // an error that is not a refusal and stops nothing (here the step runner's own) is thrown as it is, never 'internal'
  const x = rmOrba();
  const boom = new Error('the step runner failed');
  const xo = await removeH(x, { onStep: label => { if (label === `delete ${BY_SIZE[0]}`) throw boom; } });
  assert.strictEqual(xo.error, boom);
  assert.deepEqual([xo.r.refused, xo.r.refusedWhy, xo.s.stopped, deletesOf(x)], [false, null, null, [RM_PRESET_PATH]]);
  // an error that is not a refusal: the DeleteFile answers UnableToDelete -> thrown as it is, never a refusal
  const d = rmOrba();
  d.fault(MockTransport.match(SET, 0x09, 0x0003), { mode: 'reply', reply: [0x01, 0x00, 0x14] });
  const dO = await removeH(d);
  assert.deepEqual([dO.error?.kind, dO.error?.codeName, dO.r.refused, dO.r.refusedWhy], ['device', 'UnableToDelete', false, null]);
  assert.match(dO.error.message, /^DeleteFile \/Presets\/Bass\/TESTSND_.*device answered UnableToDelete/);
});

test('P4a-H6 a file to be deleted that is on the factory list this session read refuses "factory" before the Bass is read again; nothing is deleted', async () => {
  for (const [path, preset] of [[RM_PRESET_PATH, presetXml()], [joinPath(RM_POOL_DIR, BY_SIZE[2]), presetXml()], [joinPath(RM_POOL_DIR, BY_SIZE[0]), null]]) {
    const t = rmOrba({ preset });
    // round 3 (R6): the list must name a Bass settings file to be read at all, so the factory Orba2Bass is on it too
    t.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList([path, '/Presets/Bass/Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset']));
    const o = await remove(t);
    refusedNothingSent(o, 'factory');
    assert.deepEqual([o.r.refusedWhy.file, o.r.refusedWhy.text], [path, 'TESTSND is one of your Orba’s own sounds, so nothing was removed.']);
    assert.equal(o.labels.at(-1), 'counters before', 'refused after the checks, before the Bass is read again');
    assert.equal(deletesOf(t).length, 0);
  }
});

test('P4a-H7 the saved state refuses when any value or text holds the settings file name or the pool folder name, also inside a path (Slot_1="Presets/Bass/<file>")', async () => {
  const state = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  ${body}\r\n</TemariState>\r\n`);
  for (const body of [`<BassPresetSlots Slot_1="Presets/Bass/${PRESET}" Slot_2="" currentSlot="1"/>`, `<BassPresetSlots Slot_1=\r\n   "/PRESETS/BASS/${PRESET.toUpperCase()}"/>`,
    `<X a="${USER_POOLS}/${POOL}/${WAVS[0][0]}"/>`, `<X>${POOL}</X>`, `<X a='orba://Presets/Bass/${PRESET}'/>`]) {
    const t = rmOrba();
    t.fs.addFile('/', 'PersistentState.xml', state(body));
    const o = await remove(t);
    refusedNothingSent(o, 'stateUses');
    assert.equal(o.r.refusedWhy.file, '/PersistentState.xml', body);
    assert.equal(o.r.refusedWhy.reason, undefined, `${body}: round 4, found by the name search, not by the bare id (S6)`);
  }
  // the bare stem only as a whole value: inside a longer value it is another name (round 2: a whole text such as
  // <X>TESTSND</X> is a whole value too and refuses; see the P4a-H7 (round 2) test)
  for (const body of ['<BassPresetSlots Slot_1="Presets/Bass/TESTSND_old.artipreset"/>', '<X a="TESTSND Song"/>', '<X>TESTSND Song</X>']) {
    const t = rmOrba();
    t.fs.addFile('/', 'PersistentState.xml', state(body));
    assert.equal((await remove(t)).r.pass, true, body);
  }
});

test('P4a-H8 a song that names the title in a PresetRef refuses; songs and the saved state are read with either quote and line breaks around "="', async () => {
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const xml = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`);
  const gone = 'Gone_00000000000000000000000000000000.artipreset';
  // the title, as real songs keep it (name="Orba 2 Bass"): with the matching settings file on the Orba
  for (const body of [`<PresetRef fileName="${gone}" name="Deep Sub" fileHash="0"/>`, `<PresetRef fileName=\r\n               "${gone}" name=\r\n               "Deep Sub"/>`,
    `<PresetRef fileName='${gone}' name='deep sub'/>`, `<PresetRef name = " Deep  Sub "/>`, `<PresetRef fileName="x" name="Deep&#32;Sub"/>`]) {
    const t = rmOrba({ preset: titled('Deep Sub') });
    t.fs.addFile('/Songs', song, xml(body));
    const o = await remove(t, { plan: rmPlan(titled('Deep Sub')) });
    refusedNothingSent(o, 'songUses');
    assert.deepEqual([o.r.refusedWhy.file, o.r.refusedWhy.text], [`/Songs/${song}`, 'Mine uses Deep Sub.'], body);
  }
  // the stem, in single quotes or after a line break
  for (const body of [`<PresetRef fileName='x' name='TESTSND'/>`, `<PresetRef fileName="x" name=\r\n     "TESTSND"/>`]) {
    const t = rmOrba();
    t.fs.addFile('/Songs', song, xml(body));
    refusedNothingSent(await remove(t), 'songUses');
  }
  // the stem also when the title is another name (both are looked for)
  const ts = rmOrba({ preset: titled('Deep Sub') });
  ts.fs.addFile('/Songs', song, xml(`<PresetRef fileName="x" name="TESTSND"/>`));
  refusedNothingSent(await remove(ts, { plan: rmPlan(titled('Deep Sub')) }), 'songUses');
  // round 4 (S4): also when the stem is the only name of the sound that is TESTSND (PresetEntry, SoundPreset and
  // SampleSet all 'Deep Sub')
  for (const body of [`<PresetRef fileName="x" name="TESTSND"/>`, `<PresetRef fileName='x' name=\r\n  ' testsnd '/>`]) {
    const tsa = rmOrba({ preset: deepAll() });
    tsa.fs.addFile('/Songs', song, xml(body));
    refusedNothingSent(await remove(tsa, { plan: rmPlan(deepAll()) }), 'songUses');
  }
  // a longer name, or the title only as a song's own name, is not this sound
  for (const body of ['<PresetRef fileName="x" name="Deep Sub 2"/>', '<SongEntry name="Deep Sub"/>']) {
    const t = rmOrba({ preset: titled('Deep Sub') });
    t.fs.addFile('/Songs', song, xml(body));
    assert.equal((await remove(t, { plan: rmPlan(titled('Deep Sub')) })).r.pass, true, body);
  }
  // the saved state: the bare stem as a whole value in single quotes, and after a line break (the firmware writes Slot_5=\n "")
  const state = attrs => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" ${attrs} usbMode="0"/>\r\n`);
  for (const attrs of [`bassName='TESTSND'`, `bassName=\r\n             'testsnd'`, `bassName=\r\n             "TESTSND"`]) {
    const t = rmOrba();
    t.fs.addFile('/', 'PersistentState.xml', state(attrs));
    refusedNothingSent(await remove(t), 'stateUses');
  }
});

test('P4a-H9 the Bass name is compared normalised on both sides (spaces, case, XML entities in the title), and a name that fills the 63-byte register matches when the title starts with it', async () => {
  for (const [title, bass] of [[' Deep Sub ', 'Deep Sub'], ['Deep  Sub', 'deep sub'], ['Deep\tSub', 'DEEP SUB'], ['Deep Sub', ' Deep   Sub ']]) {
    const t = rmOrba({ bass, preset: titled(title) });
    const o = await remove(t, { plan: rmPlan(titled(title)) });
    refusedNothingSent(o, 'bassIsThis');
    assert.ok(!o.labels.includes('list /Presets/Bass'), `${JSON.stringify(title)} / ${JSON.stringify(bass)}: refused at step 2`);
  }
  // round 4 (S1): a title with an entity ('Rock &amp; Roll', an '&' in a name) is not a plain settings file: the plan
  // refuses it (notPlain) before anything is sent (was: refused bassIsThis at step 2); the check itself still says
  // 'this' for a record that holds such a title (S3)
  assert.equal(keyOf(() => rmPlan(titled('Rock &amp; Roll'))), 'notPlain');
  assert.equal(bassNameCheck(bassRaw('Rock & Roll'), soundOf('Rock &amp; Roll')), 'this');
  // step 9 too
  const n = rmOrba({ preset: titled(' Deep Sub ') });
  const no = await remove(n, { plan: rmPlan(titled(' Deep Sub ')), onStep: label => { if (label === 'read the Bass name again') n.regs.bassName = 'deep   SUB'; } });
  refusedNothingSent(no, 'bassChanged');
  // a long title: the Orba's name register holds 63 bytes, so a name of 62 or 63 bytes may be the title cut short
  assert.equal(BASS_NAME_BYTES, 63);
  const long = `Deep Sub ${'x'.repeat(61)}`;
  assert.equal(long.length, 70);
  for (const cut of [63, 62]) {
    const t = rmOrba({ bass: long.slice(0, cut), preset: titled(long) });
    refusedNothingSent(await remove(t, { plan: rmPlan(titled(long)) }), 'bassIsThis');
  }
  // a shorter name the title starts with did not fill the register, but the Orba may still have cut it (the longest
  // Bass name seen on hardware has 9 characters): round 2 fails closed, bassUnsure; a name the title does not start
  // with is another sound
  for (const bass of [long.slice(0, 61), 'Deep Sub']) {
    const t = rmOrba({ bass, preset: titled(long) });
    refusedNothingSent(await remove(t, { plan: rmPlan(titled(long)) }), 'bassUnsure');
  }
  for (const bass of ['Deep Sub y', 'Orba 2 Bass']) {
    const t = rmOrba({ bass, preset: titled(long) });
    assert.equal((await remove(t, { plan: rmPlan(titled(long)) })).r.pass, true, bass);
  }
  const c = rmOrba({ preset: titled(long) });
  const co = await remove(c, { plan: rmPlan(titled(long)), onStep: label => { if (label === 'read the Bass name again') c.regs.bassName = long.slice(0, 63); } });
  refusedNothingSent(co, 'bassChanged');
  // the reply shape of the real Orba: 63 name bytes; a full name has no NUL in them, a short one is NUL-padded
  const sound = { title: long, stem: 'TESTSND' };
  assert.equal(bassNamesSound({ raw: Array.from(ascii(long.slice(0, 63))), text: long.slice(0, 63) }, sound), true);
  const cut40 = { raw: [...ascii(long.slice(0, 40)), ...new Array(23).fill(0)], text: long.slice(0, 40) };
  assert.deepEqual([bassNameCheck(cut40, sound), bassNamesSound(cut40, sound)], ['unsure', true], 'round 2: a shorter start of the title fails closed');
  assert.equal(bassNamesSound({ raw: [...ascii('Orba 2 Bass'), ...new Array(52).fill(0)], text: 'Orba 2 Bass' }, sound), false);
  assert.equal(bassNamesSound({ raw: [...ascii('TESTSND'), ...new Array(56).fill(0)], text: 'TESTSND' }, sound), true);
  assert.equal(bassNamesSound({ raw: [], text: '' }, sound), true, 'round 3 (R1): no name is no proof, yes');
});

test('P4a-H11 planUserPresetRemove reads the settings file\'s name and mode with spaces and line breaks around "=" and either quote; no name, an empty name, or a name or mode given twice is notMine', () => {
  const key = fn => { try { fn(); return null; } catch (e) { return e.key; } };
  const withEntry = (from, to) => { const x = text(presetXml()); assert.ok(x.includes(from), from); return ascii(x.replace(from, to)); };
  for (const [bytes, title] of [
    [withEntry('<PresetEntry name="TESTSND"', '<PresetEntry name =\r\n             "Deep Sub"'), 'Deep Sub'],
    [withEntry('<PresetEntry name="TESTSND"', '<PresetEntry name=\'Deep Sub\''), 'Deep Sub'],
    [withEntry('mode="Bass"', 'mode =\r\n  \'Bass\''), 'TESTSND'],
  ]) assert.equal(rmPlan(bytes).title, title);
  for (const [why, bytes] of Object.entries({
    noName: withEntry('<PresetEntry name="TESTSND"', '<PresetEntry'),
    emptyName: withEntry('<PresetEntry name="TESTSND"', '<PresetEntry name=""'),
    blankName: withEntry('<PresetEntry name="TESTSND"', '<PresetEntry name=" \t "'),
    otherCase: withEntry('<PresetEntry name="TESTSND"', '<PresetEntry Name="TESTSND"'),
  })) assert.equal(key(() => rmPlan(bytes)), 'notMine', why);
  // round 4 (S1): a name or mode given twice is not a plain settings file: notPlain (was notMine), still refused
  for (const [why, bytes] of Object.entries({
    twoNames: withEntry('<PresetEntry name="TESTSND"', '<PresetEntry name="TESTSND" name="Other"'),
    twoModes: withEntry('mode="Bass"', 'mode="Bass" mode="Lead"'),
  })) assert.equal(key(() => rmPlan(bytes)), 'notPlain', why);
  // and a plan without a name never reaches the Orba: nothing falls back to the stem
  assert.throws(() => rmPlan(withEntry('<PresetEntry name="TESTSND"', '<PresetEntry')), /gives its sound no name/);
  // (H1) the pool folder must be <Stem>_<32hex> by its own check, not only through the sound files' paths
  for (const sub of ['Bad', 'TESTSND_0123', `${POOL}0`]) {
    let err = null;
    try { rmPlan(presetXml({ sub: () => sub })); } catch (e) { err = e; }
    assert.equal(err?.key, 'notMine', sub);
    assert.match(err.message, new RegExp(`pool folder "${sub}" is not <Stem>_<32hex>`));
  }
});

test('P4a-H13 a folder inside a part\'s settings folder or in /Songs cannot be checked: otherUnread / songUnread, nothing deleted', async () => {
  for (const [dir, key] of [['/Presets/Drum', 'otherUnread'], ['/Presets/Bass', 'otherUnread'], ['/Presets/Chord', 'otherUnread'], ['/Presets/Lead', 'otherUnread'], ['/Songs', 'songUnread']]) {
    for (const preset of [presetXml(), null]) {
      const t = rmOrba({ preset });
      t.fs.mkdirp(`${dir}/Old`);
      const o = await remove(t);
      refusedNothingSent(o, key);
      assert.equal(o.r.refusedWhy.file, `${dir}/Old`, dir);
      assert.match(o.r.refusedWhy.text, /^Your Orba has a folder Old with its (sounds|songs) that the app cannot check, so it cannot tell if .* uses TESTSND.*\. Nothing was removed\.$/);
      assert.equal(deletesOf(t).length, 0);
    }
  }
});

// ---- P4a hardening, round 2 (2026-12-04): the checkers' must (names that are not plain ASCII) and their nits ------
test('P4a-H9 (round 2) names that are not plain ASCII fail closed: Caf&#233; is this sound when the Orba gives its name as UTF-8, Latin-1 or undecoded; any other Bass name, or Bass bytes that are not ASCII, is bassUnsure (round 4, S1 and S3: a plan refuses such a title, notPlain; such a Bass name is always unsure)', async () => {
  const cafe = titled('Caf&#233;');
  // round 4 (S1): a title with an entity is not a plain settings file: the plan refuses it, nothing is sent (was: it
  // planned, title 'Caf&#233;'); the removes of this title below were refused bassIsThis / bassUnsure or passed, and are
  // all notPlain now; their Bass answers stay as bassNameCheck rows on a record that holds the title (S3)
  assert.equal(keyOf(() => rmPlan(cafe)), 'notPlain');
  const cafeRecord = soundOf('Caf&#233;');
  // the Orba gives the Bass name as its register bytes, one character per byte: 43 61 66 C3 A9 is Café in UTF-8
  assert.deepEqual(['CafÃ©', ' CAFÃ© ', 'café', 'Caf&#233;'].map(s => bassNameCheck(bassRaw(s), cafeRecord)), ['this', 'this', 'this', 'this']);
  // any other answer cannot be compared for sure (the Orba may give é as '?', leave it out, or this is another
  // sound): unsure; round 4 (S3): 'Orba 2 Bass' too (round 3, R10: was 'other' and removed)
  assert.deepEqual(['Caf?', 'Caf', 'Cafe', 'Orba 2 Bass'].map(s => bassNameCheck(bassRaw(s), cafeRecord)), ['unsure', 'unsure', 'unsure', 'unsure']);
  // a plain title, and a Bass name whose bytes are not plain ASCII: the app cannot tell whether it is this sound when
  // it begins with a name of the sound (round 3, R9 and R10)
  for (const bass of ['TESTSNDÃ©', 'TESTSND Über']) {
    const t = rmOrba({ bass });
    const o = await remove(t);
    refusedNothingSent(o, 'bassUnsure');
    assert.equal(o.r.refusedWhy.text, 'The app cannot tell for sure that TESTSND is not the Bass now, so nothing was removed. First pick another Bass.');
  }
  // round 4 (S3): a Bass name that is not plain ASCII is unsure whatever it says (round 3, R10: these were removed)
  for (const bass of ['Über Bass', 'CafÃ©', 'TESTÃ©SND']) refusedNothingSent(await remove(rmOrba({ bass })), 'bassUnsure');
  // step 9 the same way: the Bass becomes such a name just before the first delete
  const n = rmOrba();
  const no = await remove(n, { onStep: label => { if (label === 'read the Bass name again') n.regs.bassName = 'TESTSNDÃ©'; } });
  refusedNothingSent(no, 'bassUnsure');
  assert.equal(no.labels.at(-1), 'read the Bass name again');
  // step 9 is the same bassNameCheck, shown here: Café's UTF-8 bytes are this sound, a name that begins like "Caf" or
  // that "Caf" begins with is unsure (round 2); round 4 (S3): any other name is unsure too for this title
  const bassOf = s => ({ raw: [...ascii(s), ...new Array(Math.max(0, 63 - s.length)).fill(0)], text: s.trim() });
  const cafeSound = { title: 'Caf&#233;', stem: 'TESTSND' };
  assert.deepEqual(['CafÃ©', 'café', 'Caf&#233;', 'Caf?', 'Caf', 'Orba 2 Bass', 'TESTSND'].map(s => bassNameCheck(bassOf(s), cafeSound)),
    ['this', 'this', 'this', 'unsure', 'unsure', 'unsure', 'this']);
  const plain = { title: 'TESTSND', stem: 'TESTSND' };
  // round 4 (S3): 'Über Bass' and 'Orba' + 0x80 are unsure again (round 3, R10: were 'other'); a name that begins with
  // TESTSND stays 'unsure', by its text or by its bytes alone; a plain other name is 'other'
  assert.deepEqual(['Über Bass', 'Orba 2 Bass', 'TESTSND', 'TESTS', 'TESTSND Über'].map(s => bassNameCheck(bassOf(s), plain)), ['unsure', 'other', 'this', 'unsure', 'unsure']);
  assert.equal(bassNameCheck({ raw: [0x4f, 0x72, 0x62, 0x61, 0x80, 0], text: 'Orba' }, plain), 'unsure', 'the bytes count, not only the text');
  assert.equal(bassNameCheck({ raw: [...ascii('TESTSND'), 0x80, 0], text: 'Orba' }, plain), 'unsure', 'the bytes count, not only the text');
  assert.equal(bassNameCheck({ text: 'Über Bass' }, plain), 'unsure', 'and the text when there are no bytes');
  assert.equal(bassNameCheck({ text: 'TESTSND Über' }, plain), 'unsure', 'and the text when there are no bytes');
  assert.deepEqual(['Über Bass', 'Orba 2 Bass', 'TESTSND Über'].map(s => bassNamesSound(bassOf(s), plain)), [true, false, true], 'yes or no fails closed');
  assert.deepEqual([bassNameCheck({ raw: [], text: '' }, cafeSound), bassNamesSound({ raw: [], text: '' }, cafeSound)], ['empty', true], 'round 3 (R1): no name is a yes');
  // the title as the settings file holds it (entities kept) is a form too: an Orba that gives the name undecoded
  // (round 4, S1: such a title is notPlain for a plan; a record that holds it compares it so)
  assert.equal(keyOf(() => rmPlan(titled('Rock &amp; Roll'))), 'notPlain');
  assert.equal(bassNameCheck(bassRaw('Rock &amp; Roll'), soundOf('Rock &amp; Roll')), 'this');
});

test('P4a-H7 (round 2) the saved state: a whole value or a whole text that is the title, the stem or the settings file (normalised, entities decoded) refuses', async () => {
  const state = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  ${body}\r\n</TemariState>\r\n`);
  const deep = () => rmPlan(titled('Deep Sub'));
  for (const body of ['<X bassName="Deep Sub"/>', '<X bassName=" deep   SUB "/>', '<X a="Deep&#32;Sub"/>', '<X>Deep Sub</X>', '<X>\r\n  deep sub\r\n</X>',
    '<X a="TESTSND"/>', '<X> TESTSND </X>', `<X>${PRESET}</X>`]) {
    const t = rmOrba({ preset: titled('Deep Sub') });
    t.fs.addFile('/', 'PersistentState.xml', state(body));
    const o = await remove(t, { plan: deep() });
    refusedNothingSent(o, 'stateUses');
    assert.equal(o.r.refusedWhy.file, '/PersistentState.xml', body);
  }
  // a longer value or text is another name
  for (const body of ['<X bassName="Deep Sub 2"/>', '<X>Deep Sub Song</X>', '<X a="TESTSND2"/>', '<X>TESTSND Song</X>']) {
    const t = rmOrba({ preset: titled('Deep Sub') });
    t.fs.addFile('/', 'PersistentState.xml', state(body));
    assert.equal((await remove(t, { plan: deep() })).r.pass, true, body);
  }
  // P4a-H7's <X>TESTSND</X> refuses now: a whole text is a whole value
  const x = rmOrba();
  x.fs.addFile('/', 'PersistentState.xml', state('<X>TESTSND</X>'));
  refusedNothingSent(await remove(x), 'stateUses');
  // round 4 (S4): the stem as a whole value or text also when it is the only name of the sound that is TESTSND
  // (PresetEntry, SoundPreset and SampleSet all 'Deep Sub')
  for (const body of ['<X a="TESTSND"/>', '<X> TESTSND </X>', '<X a="Presets/Bass/testsnd"/>']) {
    const t = rmOrba({ preset: deepAll() });
    t.fs.addFile('/', 'PersistentState.xml', state(body));
    const o = await remove(t, { plan: rmPlan(deepAll()) });
    refusedNothingSent(o, 'stateUses');
    assert.equal(o.r.refusedWhy.file, '/PersistentState.xml', body);
  }
});

test('P4a-H8 (round 2) a PresetRef with a ">" inside an attribute value still has its name read (and one with a quote left open, up to its first ">")', async () => {
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const xml = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`);
  // the last one: the quote-aware reading finds no end to the tag; the reading up to the first '>' still has its name
  for (const [body, title] of [['<PresetRef note="a>b" name="TESTSND"/>', null], [`<PresetRef note='1 > 0' fileName="x"\r\n           name="Deep Sub"/>`, 'Deep Sub'], ['<PresetRef name="TESTSND" note="a>', null]]) {
    const t = rmOrba(title ? { preset: titled(title) } : {});
    t.fs.addFile('/Songs', song, xml(body));
    const o = await remove(t, title ? { plan: rmPlan(titled(title)) } : {});
    refusedNothingSent(o, 'songUses');
    assert.equal(o.r.refusedWhy.file, `/Songs/${song}`, body);
  }
  const t = rmOrba();
  t.fs.addFile('/Songs', song, xml('<PresetRef note="a>b" name="TESTSND2"/>'));
  assert.equal((await remove(t)).r.pass, true);
});

test('P4a-H11 (round 2) planUserPresetRemove also reads the settings file with the strict reader: a comment, a DOCTYPE, a second PresetEntry, another root, or a PresetEntry or SampledSound hidden in the XML declaration is notMine; the flags count in UTF-8 and with entities decoded', () => {
  const err = fn => { try { fn(); return null; } catch (e) { return e; } };
  const withText = (...pairs) => { let x = text(presetXml()); for (const [from, to] of pairs) { assert.ok(x.includes(from), from); x = x.replace(from, to); } return ascii(x); };
  const decl = '<?xml version="1.0" encoding="UTF-8"?>';
  const extraWav = 'TESTSND3_33333333333333333333333333333333.wav';
  const pc = { ...SAMPLES, [extraWav]: testWav(400, 9) };
  const lead = text(presetXml({ mode: 'Lead' }));
  // round 4 (S1): a comment, a DOCTYPE and an attribute given twice make the file not plain: notPlain (was notMine,
  // "not a plain preset file" from the strict reader), still refused before anything is sent
  for (const [why, bytes, msg, key = 'notMine'] of [
    ['a PresetEntry in a comment', withText([`${decl}\r\n`, `${decl}\r\n<!-- <PresetEntry name="Decoy" mode="Bass"> -->\r\n`]), /is not a plain settings file: it has a <!/, 'notPlain'],
    ['a DOCTYPE with an entity', withText([`${decl}\r\n`, `${decl}\r\n<!DOCTYPE p [<!ENTITY t "TESTSND">]>\r\n`], ['<PresetEntry name="TESTSND"', '<PresetEntry name="&t;"']), /is not a plain settings file: it has a <!/, 'notPlain'],
    ['a second PresetEntry after the root', withText(['</PresetEntry>\r\n', '</PresetEntry>\r\n<PresetEntry name="Other" mode="Bass"/>\r\n']), /not a plain preset file/],
    ['a fileName given twice', withText([`fileName="${WAVS[0][0]}"`, `fileName="${extraWav}" fileName="${WAVS[0][0]}"`]), /is not a plain settings file: it has a tag that gives its filename twice/, 'notPlain'],
    ['another root element', withText(['\r\n\r\n<PresetEntry', '\r\n\r\n<Wrap>\r\n<PresetEntry'], ['</PresetEntry>\r\n', '</PresetEntry>\r\n</Wrap>\r\n']), /root element is <Wrap>, not <PresetEntry>/],
    ['a PresetEntry in the XML declaration', withText([decl, `<?xml version="1.0" x="<PresetEntry name='Decoy' mode='Bass'>" encoding="UTF-8"?>`]), /PresetEntry name is not the one read/],
    ['a Bass PresetEntry in the declaration of a Lead file', ascii(lead.replace(decl, `<?xml version="1.0" x="<PresetEntry name='TESTSND' mode='Bass'>" encoding="UTF-8"?>`)), /PresetEntry mode is not the one read/],
    ['a SampledSound in the XML declaration', withText([decl, `<?xml version="1.0" x='<SampledSound sampleIndex="3" fileName="${extraWav}" pool="User" subdirectory="${POOL}"/>' encoding="UTF-8"?>`]), /sound files do not read the same/],
  ]) {
    const e = err(() => rmPlan(bytes, pc));
    assert.equal(e?.key, key, why);
    assert.match(e.message, msg, why);
  }
  // a name or mode given twice (round 4, S1: refused first as not plain, notPlain; the plan's own check and the strict
  // reader would refuse it too)
  assert.match(err(() => rmPlan(withText(['<PresetEntry name="TESTSND"', '<PresetEntry name="TESTSND" name="Other"']))).message, /gives its name twice/);
  assert.match(err(() => rmPlan(withText(['mode="Bass"', 'mode="Bass" mode="Lead"']))).message, /gives its mode twice/);
  assert.deepEqual([keyOf(() => rmPlan(withText(['<PresetEntry name="TESTSND"', '<PresetEntry name="TESTSND" name="Other"']))), keyOf(() => rmPlan(withText(['mode="Bass"', 'mode="Bass" mode="Lead"'])))], ['notPlain', 'notPlain']);
  // the flags with entities decoded; round 4 (S1): as UTF-8 text (a no-break space, C2 A0, before the quote) the file
  // is not plain: notPlain (was 'factory'), still refused
  for (const [why, bytes] of [['entity', withText(['readOnly="0"', 'readOnly="&#49;"'])], ['hex entity', withText(['factory="0"', 'factory="&#x31;"'])]]) {
    assert.equal(err(() => rmPlan(bytes))?.key, 'factory', why);
  }
  assert.equal(err(() => rmPlan(withText(['factory="0"', 'factory=\u00C2\u00A0"1"'])))?.key, 'notPlain', 'UTF-8 space');
  // the files the app writes still plan (also with the line breaks around '=' the strict reader allows)
  assert.equal(rmPlan().wavs.length, 3);
  assert.equal(rmPlan(withText(['<PresetEntry name="TESTSND"', '<PresetEntry name =\r\n  "TESTSND"'])).title, 'TESTSND');
});

test('P4a-H13 (round 2) /Presets holds only the four part folders: another folder or a file there refuses otherUnread', async () => {
  const odd = `X_${'0'.repeat(32)}.artipreset`;
  for (const [plant, file, what] of [[t => t.fs.mkdirp('/Presets/Old'), '/Presets/Old', 'a folder Old'], [t => t.fs.addFile('/Presets', odd, ascii('<?xml version="1.0"?><PresetEntry/>')), `/Presets/${odd}`, `a file ${odd}`]]) {
    for (const preset of [presetXml(), null]) {
      const t = rmOrba({ preset });
      plant(t);
      const o = await remove(t);
      refusedNothingSent(o, 'otherUnread');
      assert.equal(o.r.refusedWhy.file, file);
      assert.ok(o.r.refusedWhy.text.startsWith(`Your Orba has ${what} with its sounds that the app cannot check`), o.r.refusedWhy.text);
      assert.equal(deletesOf(t).length, 0);
    }
  }
  const t = rmOrba();
  const o = await remove(t);
  assert.equal(o.r.pass, true, JSON.stringify(o.r.refusedWhy));
  assert.ok(o.labels.indexOf('list /Presets') >= 0 && o.labels.indexOf('list /Presets') < o.labels.indexOf('list /Presets/Drum'));
});

// ---- P4a hardening, round 3 (2026-12-04): the checkers' last points (R1-R10) -----------------------------------------
const bassOf3 = s => ({ raw: [...ascii(s), ...new Array(Math.max(0, BASS_NAME_BYTES - s.length)).fill(0)], text: s.trim() });
const errOf = fn => { try { fn(); return null; } catch (e) { return e; } };
const withPreset = (...pairs) => { let x = text(presetXml()); for (const [from, to] of pairs) { assert.ok(x.includes(from), from); x = x.replace(from, to); } return ascii(x); };

test('P4a-R1 (round 3) bassNamesSound says yes for every answer but "other", also for no name; bassIsAnother is true only for a name that is another sound; removeUserPreset keeps bassUnread', async () => {
  const sound = { title: 'TESTSND', stem: 'TESTSND', soundNames: ['TESTSND'] };
  const names = ['TESTSND', 'TESTS', 'TESTSND 2', 'Orba 2 Bass', '', '   '];
  assert.deepEqual(names.map(s => bassNameCheck(bassOf3(s), sound)), ['this', 'unsure', 'unsure', 'other', 'empty', 'empty']);
  assert.deepEqual(names.map(s => bassNamesSound(bassOf3(s), sound)), [true, true, true, false, true, true]);
  assert.deepEqual(names.map(s => bassIsAnother(bassOf3(s), sound)), [false, false, false, true, false, false]);
  // no name read at all (nothing, no text, only NUL bytes, only white space): a yes, and never "another sound"
  for (const b of [null, undefined, {}, { raw: [], text: '' }, { raw: new Array(BASS_NAME_BYTES).fill(0), text: '' }, { text: '\t\r\n' }]) {
    assert.equal(bassNamesSound(b, sound), true, JSON.stringify(b));
    assert.equal(bassIsAnother(b, sound), false, JSON.stringify(b));
  }
  // a text with no name in the register bytes behind it (only NULs, or only white space before the first NUL) is no
  // name either: 'empty', a yes, and never "another sound"
  for (const raw of [new Array(BASS_NAME_BYTES).fill(0), [], [0x20, 0x09, 0, ...ascii('Orba 2 Bass')]]) {
    const b = { raw, text: 'Orba 2 Bass' };
    assert.deepEqual([bassNameCheck(b, sound), bassNamesSound(b, sound), bassIsAnother(b, sound)], ['empty', true, false], JSON.stringify(raw));
  }
  assert.equal(bassIsAnother({ raw: [...ascii('Orba 2 Bass'), 0], text: 'Orba 2 Bass' }, sound), true);
  // removeUserPreset keeps its own key for no name, at step 2 and at step 9
  refusedNothingSent(await remove(rmOrba({ bass: '' })), 'bassUnread');
  const t = rmOrba();
  const o = await remove(t, { onStep: label => { if (label === 'read the Bass name again') t.regs.bassName = ''; } });
  refusedNothingSent(o, 'bassUnread');
  assert.equal(o.labels.at(-1), 'read the Bass name again');
});

test('P4a-R2 (round 3) the SoundPreset name is a name of the sound: PresetEntry "Alpha Bass", SoundPreset "Beta Sub", Bass "Beta Sub" refuses at step 2 and at step 9; songs and the saved state too; a SoundPreset only the text reading sees is notMine', async () => {
  const ab = (sp = 'Beta Sub') => withPreset(['<PresetEntry name="TESTSND"', '<PresetEntry name="Alpha Bass"'], ['<SoundPreset name="TESTSND"', `<SoundPreset name="${sp}"`]);
  const p = rmPlan(ab());
  assert.deepEqual([p.title, p.soundNames], ['Alpha Bass', ['Beta Sub']]);
  assert.deepEqual(rmPlan().soundNames, ['TESTSND']);
  // step 2
  for (const bass of ['Beta Sub', ' BETA  sub ']) {
    const t = rmOrba({ bass, preset: ab() });
    const o = await remove(t, { plan: rmPlan(ab()) });
    refusedNothingSent(o, 'bassIsThis');
    assert.ok(!o.labels.includes('list /Presets/Bass'), 'refused at step 2');
    assert.equal(o.r.refusedWhy.text, 'Alpha Bass is the Bass now. First pick another Bass.');
  }
  // step 9
  const u = rmOrba({ preset: ab() });
  const uo = await remove(u, { plan: rmPlan(ab()), onStep: label => { if (label === 'read the Bass name again') u.regs.bassName = 'Beta Sub'; } });
  refusedNothingSent(uo, 'bassChanged');
  assert.equal(uo.labels.at(-1), 'read the Bass name again');
  assert.equal(deletesOf(u).length, 0);
  // the SoundPreset name in every form (as written, decoded, its UTF-8 bytes), and as a start of the Bass name (R9)
  // (round 4, S1: a SoundPreset name with an entity is notPlain for a plan; a record that holds it is compared so, and
  // S3: 'Orba 2 Bass' is unsure for it, was 'other')
  assert.equal(keyOf(() => rmPlan(ab('Caf&#233; Sub'))), 'notPlain');
  const cp = { title: 'Alpha Bass', stem: 'TESTSND', soundNames: ['Caf&#233; Sub'] };
  assert.deepEqual(['Café Sub', 'CafÃ© Sub', 'Caf&#233; Sub', 'Caf', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), cp)), ['this', 'this', 'this', 'unsure', 'unsure']);
  assert.deepEqual(['Beta', 'Beta Sub 2', 'Alpha Bass', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), p)), ['unsure', 'unsure', 'this', 'other']);
  // a song that names it in a PresetRef, and a saved state that holds it as a whole value
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const st = rmOrba({ preset: ab() });
  st.fs.addFile('/Songs', song, ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n<PresetRef fileName="x" name="Beta Sub"/>\r\n</SongEntry>\r\n'));
  refusedNothingSent(await remove(st, { plan: rmPlan(ab()) }), 'songUses');
  const ss = rmOrba({ preset: ab() });
  ss.fs.addFile('/', 'PersistentState.xml', ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  <X bassName="Beta Sub"/>\r\n</TemariState>\r\n'));
  refusedNothingSent(await remove(ss, { plan: rmPlan(ab()) }), 'stateUses');
  // a SoundPreset in the XML declaration: the strict reader does not see it, so which name the Orba shows is unsure
  const decoy = errOf(() => rmPlan(withPreset(['<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0" x="<SoundPreset name=\'Decoy\'>" encoding="UTF-8"?>'])));
  assert.equal(decoy?.key, 'notMine');
  assert.match(decoy.message, /SoundPreset names do not read the same with the strict reader/);
  // the plan is made again (H5): a plan whose SoundPreset names were changed refuses before anything is sent
  const t2 = rmOrba({ preset: ab() });
  const o2 = await remove(t2, { plan: { ...rmPlan(ab()), soundNames: [] } });
  refusedNothingSent(o2, 'notMine');
  assert.match(o2.r.refusedWhy.detail, /the SoundPreset names/);
  assert.equal(t2.requests.length, 0);
});

test('P4a-R3 (round 3) a delete counts only when its step gives back what deleteCheckedFile answered in it: a stepper that swallows a refused delete, gives back a kept or made-up answer, or skips the delete, or an answer that is not { deleted: true }, stops the remove as internal (noResult)', async () => {
  const go = async (t, onDelete) => {
    const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
    const r = {}, labels = [];
    const step = async (label, fn) => { labels.push(label); return label.startsWith('delete ') ? onDelete(label, fn, t) : fn(); };
    let error = null;
    try { await removeUserPreset(s, rmPlan(), { step, r, expectedVersion: MOCK_CONTENT_VERSION }); } catch (e) { error = e; }
    assert.equal(error, null, error?.message);
    return { r, s, labels, why: [r.refused, r.refusedWhy?.key, r.refusedWhy?.reason, r.refusedWhy?.file, r.pass] };
  };
  const presetFile = [true, 'internal', 'noResult', RM_PRESET_PATH, false];
  // 1. the settings file changes on the Orba just before its delete; the stepper swallows the refusal (bytesDiffer)
  //    and gives back nothing: no sound file's DeleteFile follows, nothing counts as deleted
  const a = rmOrba();
  const ao = await go(a, async (label, fn, t) => {
    const changed = Uint8Array.from(presetXml()); changed[60] ^= 1;
    t.fs.addFile('/Presets/Bass', PRESET, changed);
    try { return await fn(); } catch { return undefined; }
  });
  assert.deepEqual(ao.why, presetFile);
  assert.deepEqual(ao.r.deleted, []);
  assert.deepEqual(deletesOf(a), [], 'no DeleteFile at all');
  assert.deepEqual(ao.labels.filter(l => l.startsWith('delete ')), [`delete ${PRESET}`]);
  // 2. a kept answer: the first delete's answer given back for the next one, without running it
  const b = rmOrba();
  let first = null;
  const bo = await go(b, async (label, fn) => { if (first) return first; first = await fn(); return first; });
  assert.deepEqual(bo.why, [true, 'internal', 'noResult', joinPath(RM_POOL_DIR, BY_SIZE[0]), false]);
  assert.deepEqual([bo.r.deleted, deletesOf(b)], [[RM_PRESET_PATH], [RM_PRESET_PATH]]);
  // 3. the delete runs, but the step gives back another answer than deleteCheckedFile's (one it made)
  const c = rmOrba();
  const co = await go(c, async (label, fn) => { await fn(); return { deleted: true }; });
  assert.deepEqual(co.why, presetFile);
  assert.deepEqual([co.r.deleted, deletesOf(c)], [[], [RM_PRESET_PATH]], 'that DeleteFile went out, but it does not count; nothing more is deleted');
  // 4. the delete is not run at all; the step makes up an answer
  const d = rmOrba();
  const dO = await go(d, async () => ({ deleted: true }));
  assert.deepEqual(dO.why, presetFile);
  assert.deepEqual([dO.r.deleted, deletesOf(d)], [[], []]);
  // the plain stepper (returns fn()) still removes everything
  const e = rmOrba();
  assert.deepEqual((await go(e, (label, fn) => fn())).r.deleted, [RM_PRESET_PATH, ...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))]);
  // 5. deleteCheckedFile's own answer is not { deleted: true } (an answer this code does not know), given back by the
  //    plain stepper: it proves nothing either; nothing more is deleted
  for (const answer of [{ deleted: false }, {}, { deleted: 'yes' }, true, null]) {
    const f = rmOrba();
    const s = new FileSession(f, { removeOnly: true, timeoutMs: 60 });
    const checked = s.deleteCheckedFile.bind(s);
    s.deleteCheckedFile = async (...args) => { await checked(...args); return answer; };
    const r = {};
    await removeUserPreset(s, rmPlan(), { r, expectedVersion: MOCK_CONTENT_VERSION });
    assert.deepEqual([r.refused, r.refusedWhy?.key, r.refusedWhy?.reason, r.refusedWhy?.file, r.pass], presetFile, JSON.stringify(answer));
    assert.deepEqual([r.deleted, deletesOf(f)], [[], [RM_PRESET_PATH]], JSON.stringify(answer));
  }
});

test('P4a-R4 (round 3) other settings files, songs and the saved state are searched as written and with entities decoded, also for the settings file\'s id; another settings file that is not XML refuses otherUnread', async () => {
  const id = PRESET.replace(/\.artipreset$/, '');
  const ent = s => s.replace('_', '&#95;');
  const other = 'Other_abcdefabcdefabcdefabcdefabcdef12.artipreset';
  // step 4: another settings file
  for (const body of [`<x subdirectory="${ent(POOL)}"/>`, `<x fileName="${ent(WAVS[1][0])}"/>`, `<x subdirectory="&#x54;ESTSND_0123456789abcdef0123456789abcdef"/>`, `<x a="Presets/Bass/${id}"/>`, `<x a="${ent(id)}"/>`]) {
    const t = rmOrba();
    t.fs.addFile('/Presets/Lead', other, ascii(`<?xml version="1.0"?>\r\n<PresetEntry name="Other" mode="Lead">${body}</PresetEntry>\r\n`));
    const o = await remove(t);
    refusedNothingSent(o, 'otherUses');
    assert.equal(o.r.refusedWhy.file, `/Presets/Lead/${other}`, body);
    assert.equal(o.r.refusedWhy.reason, undefined, `${body}: round 4, found by the name and id search, not by the bare id (S6)`);
  }
  // step 4: another settings file that is not XML (UTF-16 with and without its BOM, here naming the pool folder,
  // which a reading one character per byte would not find; plain text) cannot be checked
  const utf16 = s => Uint8Array.from([0xff, 0xfe, ...[...s].flatMap(ch => [ch.charCodeAt(0), 0])]);
  const u16 = utf16(`<?xml version="1.0" encoding="UTF-16"?>\r\n<PresetEntry name="Other" mode="Lead"><x subdirectory="${POOL}"/></PresetEntry>\r\n`);
  for (const [why, bytes] of [['UTF-16', u16], ['UTF-16 without its BOM', u16.slice(2)], ['text', ascii('hello')]]) {
    const t = rmOrba();
    t.fs.addFile('/Presets/Chord', other, bytes);
    const o = await remove(t);
    refusedNothingSent(o, 'otherUnread');
    assert.equal(o.r.refusedWhy.file, `/Presets/Chord/${other}`, why);
    assert.equal(o.r.refusedWhy.text, 'Other is not a settings file the app can read, so it cannot tell if it uses TESTSND’s sound files. Nothing was removed.', why);
  }
  // step 6: a song
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const sxml = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`);
  for (const body of [`<PresetRef fileName="${ent(PRESET)}" name="x"/>`, `<Sample subdirectory="${ent(POOL)}"/>`, `<X a="Presets/Bass/${id}"/>`]) {
    const t = rmOrba();
    t.fs.addFile('/Songs', song, sxml(body));
    const o = await remove(t);
    refusedNothingSent(o, 'songUses');
    assert.equal(o.r.refusedWhy.file, `/Songs/${song}`, body);
    assert.equal(o.r.refusedWhy.reason, undefined, `${body}: round 4, found by the name and id search, not by the bare id (S6)`);
  }
  // step 7: the saved state
  const state = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  ${body}\r\n</TemariState>\r\n`);
  for (const body of [`<BassPresetSlots Slot_1="Presets/Bass/${id}" Slot_2="" currentSlot="1"/>`, `<BassPresetSlots Slot_1="Presets/Bass/${ent(PRESET)}"/>`, `<X a="${USER_POOLS}/${ent(POOL)}"/>`]) {
    const t = rmOrba();
    t.fs.addFile('/', 'PersistentState.xml', state(body));
    const o = await remove(t);
    refusedNothingSent(o, 'stateUses');
    assert.equal(o.r.refusedWhy.file, '/PersistentState.xml', body);
    assert.equal(o.r.refusedWhy.reason, undefined, `${body}: round 4, found by the name and id search, not by the bare id (S6)`);
  }
  // another id is another sound everywhere
  const x = rmOrba();
  const otherId = 'TESTSND_00000000000000000000000000000000';
  x.fs.addFile('/Presets/Lead', other, ascii(`<?xml version="1.0"?>\r\n<PresetEntry name="Other" mode="Lead"><x a="${otherId}"/></PresetEntry>\r\n`));
  x.fs.addFile('/Songs', song, sxml(`<X a="Presets/Bass/${ent(otherId)}"/>`));
  x.fs.addFile('/', 'PersistentState.xml', state(`<BassPresetSlots Slot_1="Presets/Bass/${otherId}"/>`));
  const xo = await remove(x);
  assert.equal(xo.r.pass, true, JSON.stringify(xo.r.refusedWhy));
});

test('P4a-R5 (round 3) planUserPresetRemove refuses "factory" when any element says factory or readOnly with a value that is not "0" ("true", "01", "yes", "&#49;", "", any case of the name); "0" plans', async () => {
  for (const [why, bytes] of [
    ['factory="true"', withPreset(['factory="0"', 'factory="true"'])],
    ['factory="01"', withPreset(['factory="0"', 'factory="01"'])],
    ['readOnly="yes"', withPreset(['readOnly="0"', 'readOnly="yes"'])],
    ['readOnly="&#49;"', withPreset(['readOnly="0"', 'readOnly="&#49;"'])],
    ['factory=""', withPreset(['factory="0"', 'factory=""'])],
    ['factory=" 0"', withPreset(['factory="0"', 'factory=" 0"'])],
    ['Factory="yes" on the SoundPreset', withPreset(['<SoundPreset name="TESTSND"', '<SoundPreset name="TESTSND" Factory="yes"'])],
    ['readonly="true" on a SampledSound', withPreset([`fileName="${WAVS[0][0]}"`, `fileName="${WAVS[0][0]}" readonly="true"`])],
  ]) {
    const e = errOf(() => rmPlan(bytes));
    assert.equal(e?.key, 'factory', why);
    assert.match(e.message, /only a settings file with factory="0" and readOnly="0" is removed|a factory sound is never removed/, why);
  }
  // the message names the attribute, its value and its element
  assert.match(errOf(() => rmPlan(withPreset(['factory="0"', 'factory="true"']))).message, /says factory="true" on <PresetEntry>: only a settings file with factory="0" and readOnly="0" is removed \(spec K7b\)/);
  // "0" in either quote, with spaces around '=', plans
  assert.equal(rmPlan(withPreset(['factory="0"', "factory = '0'"])).wavs.length, 3);
  // an entity of "0" is "0" to the strict reader, so it plans; deleteCheckedFile reads the bytes as written and
  // refuses (factoryFlag, a program error: internal) before its DeleteFile: nothing is deleted
  const zero = withPreset(['factory="0"', 'factory="&#48;"']);
  const t = rmOrba({ preset: zero });
  const o = await remove(t, { plan: rmPlan(zero) });
  assert.deepEqual([o.r.refused, o.r.refusedWhy?.key, o.r.refusedWhy?.reason, o.r.deleted, deletesOf(t)], [true, 'internal', 'factoryFlag', [], []]);
});

test('P4a-R5 (round 3) the round-2 text search for factory="1" / readOnly="1" with entities decoded stays: it also refuses what the tree walk does not read by name (x-factory, x:readOnly, the XML declaration)', () => {
  for (const [why, bytes] of [
    ['x-factory="&#49;" on the PresetEntry', withPreset(['factory="0"', 'factory="0" x-factory="&#49;"'])],
    ['x:readOnly="&#x31;" on the SoundPreset', withPreset(['<SoundPreset name="TESTSND"', '<SoundPreset name="TESTSND" x:readOnly="&#x31;"'])],
    ['factory="&#49;" in the XML declaration', withPreset(['<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0" encoding="UTF-8" factory="&#49;"?>'])],
  ]) {
    const e = errOf(() => rmPlan(bytes));
    assert.equal(e?.key, 'factory', why);
    assert.match(e.message, /says factory="1" or readOnly="1": a factory sound is never removed \(spec K7b\)/, why);
  }
  // the same names with "0" plan: the text search looks for the value 1 only
  assert.equal(rmPlan(withPreset(['factory="0"', 'factory="0" x-factory="&#48;"'])).wavs.length, 3);
});

test('P4a-R7 (round 3) the remove plan reads each SampledSound as the firmware writes attributes (either quote, white space around "=", a ">" in a value); a fileName, pool or subdirectory given twice (also in another case) or a SampledSound tag in another case is notMine', () => {
  const x = text(presetXml());
  const odd = ascii(x.replace(/fileName="([^"]*)" pool="([^"]*)"/g, 'fileName =\r\n  \'$1\' pool= \'$2\'').replace(/subdirectory="([^"]*)"/g, 'subdirectory\t=\t\'$1\'').replace('name="TESTSND0"', 'name="a>b"'));
  assert.notEqual(text(odd), x);
  const p = rmPlan(odd);
  assert.deepEqual([p.poolFolder, p.wavs.map(w => w.name)], [POOL, BY_SIZE]);
  // round 4 (S1): an attribute given twice (also in another case) makes the file not plain: notPlain (was notMine with
  // "a sound file entry gives its <k> twice"), still refused before anything is sent
  for (const k of ['fileName', 'pool', 'subdirectory']) {
    const e = errOf(() => rmPlan(ascii(x.replace(new RegExp(`${k}="([^"]*)"`), `${k}="$1" ${k}='$1'`))));
    assert.equal(e?.key, 'notPlain', k);
    assert.match(e.message, new RegExp(`is not a plain settings file: it has a tag that gives its ${k.toLowerCase()} twice`), k);
    // also when the second one differs only in case (a reader that ignores case sees the name twice)
    const k2 = k === 'pool' ? 'POOL' : k[0].toUpperCase() + k.slice(1);
    const e2 = errOf(() => rmPlan(ascii(x.replace(new RegExp(`${k}="([^"]*)"`), `${k}="$1" ${k2}="x"`))));
    assert.equal(e2?.key, 'notPlain', k2);
    assert.match(e2.message, new RegExp(`is not a plain settings file: it has a tag that gives its ${k.toLowerCase()} twice \\(in any case\\)`), k2);
  }
  // a sound file entry whose tag is written in another case: a reader that ignores the tag's case sees a sound file
  // this plan does not
  for (const tag of ['sampledSound', 'SAMPLEDSOUND', 'Sampledsound']) {
    const e = errOf(() => rmPlan(ascii(x.replace('    </Samples>', `      <${tag} fileName="Other0_00000000000000000000000000000000.wav" pool="User" subdirectory="${POOL}"/>\r\n    </Samples>`))));
    assert.equal(e?.key, 'notMine', tag);
    assert.match(e.message, /a sound file entry is written <SampledSound> in another case/, tag);
  }
  // only a fileName in another case: no fileName the plan can use, notMine
  assert.equal(errOf(() => rmPlan(ascii(x.replace(`fileName="${WAVS[0][0]}"`, `FileName="${WAVS[0][0]}"`))))?.key, 'notMine');
  // the install path's reader is unchanged
  assert.deepEqual(parseSampleRefs(x).map(r => r.fileName), WAVS.map(([n]) => n));
});

test('P4a-R8 (round 3) a real settings file: planUserPresetRemove plans the app-made DeepSubE1 that the real Orba installed and loaded on 2026-12-02 with its 10 sound files, and removeUserPreset removes it from a simulated Orba holding exactly those files', async () => {
  // (the checkers' N2: this is the app's own file as it sits on the hardware; no test covers a settings file the Orba
  // firmware wrote or rewrote, such as a sound edited or saved on the Orba: left for P4b)
  const dir = fileURLToPath(new URL('./fixtures/hw-2026-12-02/deepsube1/', import.meta.url));
  const meta = JSON.parse(readFileSync(join(dir, 'sound.json'), 'utf8'));
  const presetRel = meta.files.find(f => f.rel.endsWith('.artipreset')).rel;
  const presetBytes = new Uint8Array(readFileSync(join(dir, presetRel)));
  const wavFiles = meta.files.filter(f => f.rel.endsWith('.wav'));
  const pc = Object.fromEntries(wavFiles.map(f => [f.rel.split('/')[1], new Uint8Array(readFileSync(join(dir, ...f.rel.split('/'))))]));
  const p = planUserPresetRemove(presetRel, presetBytes, pc);
  const poolFolder = wavFiles[0].rel.split('/')[0];
  assert.deepEqual([p.title, p.stem, p.soundNames, p.poolFolder, p.poolDir, p.wavs.length], ['DeepSubE1', 'DeepSubE1', ['DeepSubE1'], poolFolder, `${USER_POOLS}/${poolFolder}`, 10]);
  assert.deepEqual(p.wavs.map(w => w.size), wavFiles.map(f => f.size).sort((m, n) => m - n), 'smallest first');
  assert.equal(p.totalBytes, meta.totalBytes);
  // the simulated Orba: its remove seeds plus exactly these files; the Bass is Orba 2 Bass
  const t = new MockTransport({ files: { latencyMs: 0, removeSeeds: true } });
  t.fs.addFile('/Presets/Bass', presetRel, presetBytes);
  for (const w of p.wavs) t.fs.addFile(p.poolDir, w.name, w.bytes);
  const o = await remove(t, { plan: p });
  assert.equal(o.error, null, o.error?.message);
  assert.equal(o.r.pass, true, JSON.stringify(o.r.refusedWhy));
  assert.deepEqual(o.r.deleted, [`/Presets/Bass/${presetRel}`, ...p.wavs.map(w => joinPath(p.poolDir, w.name))]);
  assert.deepEqual(deletesOf(t), o.r.deleted);
  assert.deepEqual(o.r.poolAfter, []);
  assert.equal(t.fs.get('/Presets/Bass', presetRel), null);
});

test('P4a-R9 (round 3) a Bass name that begins with a name of the sound and goes on (the Orba might mark an edited sound) is bassUnsure at step 2 and at step 9; another Bass clears it', async () => {
  const sound = rmPlan();
  assert.deepEqual(['TESTSND2', 'TESTSND (edited)', 'testsnd*', `${PRESET.slice(0, 16)}`, 'TESTSN', 'TEST SND', 'XTESTSND', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), sound)),
    ['unsure', 'unsure', 'unsure', 'unsure', 'unsure', 'other', 'other', 'other']);
  // round 4 (S8, the checkers' R9-test-own-catch): the same names as a text alone (no register bytes), so this test
  // fails by itself when the starts-with rule is taken out
  assert.deepEqual(['TESTSND2', 'TESTSND (edited)', 'testsnd*', 'TESTSN', 'Orba 2 Bass'].map(s => bassNameCheck({ text: s }, sound)), ['unsure', 'unsure', 'unsure', 'unsure', 'other']);
  const deep = rmPlan(titled('Deep Sub'));
  assert.deepEqual(['Deep Sub 2', 'Deep Subway', 'Deep', 'Deep Su', 'Deeper Sub'].map(s => bassNameCheck(bassOf3(s), deep)), ['unsure', 'unsure', 'unsure', 'unsure', 'other']);
  for (const bass of ['TESTSND2', 'TESTSND (edited)']) {
    const t = rmOrba({ bass });
    const o = await remove(t);
    refusedNothingSent(o, 'bassUnsure');
    assert.ok(!o.labels.includes('list /Presets/Bass'), 'refused at step 2');
    assert.equal(o.r.refusedWhy.text, 'The app cannot tell for sure that TESTSND is not the Bass now, so nothing was removed. First pick another Bass.');
  }
  const n = rmOrba();
  const no = await remove(n, { onStep: label => { if (label === 'read the Bass name again') n.regs.bassName = 'TESTSND 2'; } });
  refusedNothingSent(no, 'bassUnsure');
  assert.equal(no.labels.at(-1), 'read the Bass name again');
  // this can refuse a sound that only begins like the Bass; picking another Bass clears it
  assert.equal((await remove(rmOrba({ bass: 'Orba 2 Bass' }))).r.pass, true);
});

test('P4a-R10 (round 3; round 4, S1 and S3) a title that is not plain ASCII: round 3 compared it by its ASCII part; round 4 refuses it in the plan (notPlain) and the check says unsure for every name that is not this sound; the Bass bytes read one per byte; a Bass name that is not printable ASCII (UTF-8 bytes, a control character, a tab) is unsure', async () => {
  const cafe = titled('Caf&#233;');
  // round 4 (S1): notPlain, nothing sent (round 3: it planned and was removed with the Bass 'Orba 2 Bass')
  assert.equal(keyOf(() => rmPlan(cafe)), 'notPlain');
  const cp = soundOf('Caf&#233;');
  // round 4 (S3): unsure, was 'other' (round 3, R10: provably another sound by the ASCII part)
  assert.deepEqual(['Orba 2 Bass', 'Cab', 'Ca f'].map(s => bassNameCheck(bassOf3(s), cp)), ['unsure', 'unsure', 'unsure']);
  assert.deepEqual(['Caf', 'Cafe', 'Caf?', 'Ca', 'Café 2', 'CafÃ© (edited)'].map(s => bassNameCheck(bassOf3(s), cp)), ['unsure', 'unsure', 'unsure', 'unsure', 'unsure', 'unsure']);
  assert.deepEqual(['Café', 'CafÃ©', 'Caf&#233;', 'TESTSND'].map(s => bassNameCheck(bassOf3(s), cp)), ['this', 'this', 'this', 'this']);
  // no ASCII part ('Éclair'), or one shorter than 3 characters ('Ab&#233;'): unsure; round 4 (S3): 'Abc&#233;' too
  // (was 'other'), and such a plan is notPlain (round 3: refused bassUnsure at step 2)
  const ec = soundOf('&#201;clair');
  assert.deepEqual(['Orba 2 Bass', 'X', 'Éclair'].map(s => bassNameCheck(bassOf3(s), ec)), ['unsure', 'unsure', 'this']);
  assert.equal(keyOf(() => rmPlan(titled('&#201;clair'))), 'notPlain');
  assert.equal(bassNameCheck(bassOf3('Orba 2 Bass'), soundOf('Ab&#233;')), 'unsure');
  assert.equal(bassNameCheck(bassOf3('Orba 2 Bass'), soundOf('Abc&#233;')), 'unsure');
  // a SoundPreset name that is not plain ASCII: notPlain for a plan; round 4 (S3): 'Orba 2 Bass' unsure (was 'other')
  assert.equal(keyOf(() => rmPlan(withPreset(['<SoundPreset name="TESTSND"', '<SoundPreset name="Sub&#233;"']))), 'notPlain');
  const sp = soundOf('TESTSND', ['Sub&#233;']);
  assert.deepEqual(['Sub', 'Subway', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), sp)), ['unsure', 'unsure', 'unsure']);
  // round 4 (S3): a Bass name whose bytes are not plain ASCII is unsure (round 3: 'Über Bass', 'TESTÃ©SND' and 'TESÃ'
  // were 'other')
  const plain = rmPlan();
  assert.deepEqual(['Über Bass', 'TESTÃ©SND', 'TESTSNDÃ©', 'TESTSNDé', 'TESÃ'].map(s => bassNameCheck(bassOf3(s), plain)), ['unsure', 'unsure', 'unsure', 'unsure', 'unsure']);
  assert.equal(bassNameCheck({ raw: [...ascii('TESTSND'), 0xe9, 0], text: 'Orba' }, plain), 'unsure', 'its bytes, not only its text');
  // ... and as UTF-8: a BOM before the name, a no-break space, the Kelvin sign: unsure (round 4, S3: also where the
  // rest is another sound; round 3 said 'other' for those)
  const utf8Bytes = s => String.fromCharCode(...new TextEncoder().encode(s));   // one character per byte, as the register holds them
  const utf8Bass = s => ({ raw: [...ascii(utf8Bytes(s)), 0], text: utf8Bytes(s).trim() });
  assert.deepEqual([utf8Bass('\uFEFFTESTSND'), utf8Bass('\uFEFFOrba 2 Bass')].map(b => bassNameCheck(b, plain)), ['unsure', 'unsure']);
  const deepSub = rmPlan(titled('Deep Sub'));
  assert.deepEqual([utf8Bass('Deep\u00A0Sub'), utf8Bass('Deep\u00A0Sub 2'), utf8Bass('Dee\u00A0Sub')].map(b => bassNameCheck(b, deepSub)), ['unsure', 'unsure', 'unsure']);
  const kick = rmPlan(titled('Kick Bass'));
  assert.deepEqual([utf8Bass('\u212Aick Bass'), utf8Bass('\u212Aid Bass')].map(b => bassNameCheck(b, kick)), ['unsure', 'unsure']);
  assert.equal(bassNameCheck({ text: '\u00EF\u00BB\u00BFTESTSND' }, plain), 'unsure', 'a text without bytes is read as its bytes');
  // the text counts on its own too: a text that is not one byte per character (no bytes to read), and a text that
  // says more than the bytes given with it
  assert.equal(bassNameCheck({ text: 'TESTSND \u212A' }, plain), 'unsure', 'the text, not only bytes');
  assert.equal(bassNameCheck({ raw: [...ascii('Orba'), 0], text: 'TESTSND 2' }, plain), 'unsure', 'the text, not only the bytes');
  // at step 2 on the simulated Orba (its Bass name register holds the bytes as given); round 4 (S3): a BOM before
  // 'Orba 2 Bass' is unsure too (round 3: removed)
  refusedNothingSent(await remove(rmOrba({ bass: utf8Bytes('\uFEFFTESTSND') })), 'bassUnsure');
  refusedNothingSent(await remove(rmOrba({ bass: utf8Bytes('\u212Aick Bass'), preset: titled('Kick Bass') }), { plan: kick }), 'bassUnsure');
  refusedNothingSent(await remove(rmOrba({ bass: utf8Bytes('\uFEFFOrba 2 Bass') })), 'bassUnsure');
  // a control character in the Bass name: unsure, by its text or by its bytes; round 4 (S3): a tab too (was 'other':
  // a tab compared as a space)
  assert.deepEqual(['Orba\x012 Bass', 'Orba 2 Bass\x7f', '\x1bOrba'].map(s => bassNameCheck(bassOf3(s), plain)), ['unsure', 'unsure', 'unsure']);
  assert.equal(bassNameCheck({ raw: [...ascii('Orba'), 0x08, 0], text: 'Orba' }, plain), 'unsure', 'by its bytes');
  assert.equal(bassNameCheck({ text: 'Orba\x02' }, plain), 'unsure', 'by its text');
  assert.equal(bassNameCheck({ text: '\u212A\x02Orba' }, plain), 'unsure', 'by its text, also when it is not one byte per character');
  assert.equal(bassNameCheck(bassOf3('Orba\t2 Bass'), plain), 'unsure');
  refusedNothingSent(await remove(rmOrba({ bass: 'Orba\x012 Bass' })), 'bassUnsure');
});

// ---- P4a hardening, round 3: the checkers' review of round 3 (musts R10-NFC, P1, P2 and the cheap nits) -------------
test('P4a-R10 (round 3, checkers R10-NFC and R10-ctl-title; round 4, S1 and S3) Cafe&#769; Bass and its raw UTF-8 bytes 65 CC 81, and a tab, CR or LF written in a title: the plan refuses them (notPlain); a record that holds such a title is unsure against Café Bass as UTF-8 or Latin-1 bytes and against every other name but its own', async () => {
  const cafeU8 = 'Caf\u{C3}\u{A9} Bass';      // Café Bass, composed, its UTF-8 bytes one per byte (43 61 66 C3 A9 20 ...)
  const cafeL1 = 'Caf\u{E9} Bass';            // the same as Latin-1 bytes (43 61 66 E9 20 ...)
  for (const [why, title] of [['written as an entity', 'Cafe&#769; Bass'], ['written as raw UTF-8 bytes', 'Cafe\u{CC}\u{81} Bass']]) {
    // round 4 (S1): notPlain (round 3: planned; refused bassUnsure for Café Bass, removed for Orba 2 Bass)
    assert.equal(keyOf(() => rmPlan(titled(title))), 'notPlain', why);
    // round 4 (S3): 'Orba 2 Bass' unsure (was 'other')
    assert.deepEqual([cafeU8, cafeL1, 'Cafe Bass', 'Caf', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), soundOf(title))), ['unsure', 'unsure', 'unsure', 'unsure', 'unsure'], why);
  }
  // round 4 (S3): unsure for both (round 3: 'Abcd&#769;' was 'other')
  assert.equal(bassNameCheck(bassOf3('Orba 2 Bass'), soundOf('Abc&#769;')), 'unsure');
  assert.equal(bassNameCheck(bassOf3('Orba 2 Bass'), soundOf('Abcd&#769;')), 'unsure');
  // a tab, CR or LF in a title (written &#9; &#10; &#13;): notPlain for a plan; round 4 (S3): 'Orba 2 Bass' unsure for
  // a record that holds it (was 'other'), and the name itself still 'this'
  for (const c of ['&#9;', '&#10;', '&#13;']) {
    assert.equal(keyOf(() => rmPlan(titled(`Big${c}Bass`))), 'notPlain', c);
    assert.deepEqual(['BigBass', 'Big?Bass', 'Big Bass', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), soundOf(`Big${c}Bass`))), ['unsure', 'unsure', 'this', 'unsure'], c);
  }
  // a raw tab in a title is plain (S1) and plans; the check is unsure for any name but its own (S3: not printable)
  const tab = rmPlan(titled('Big\tBass'));
  assert.deepEqual(['BigBass', 'Big Bass', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), tab)), ['unsure', 'this', 'unsure']);
  refusedNothingSent(await remove(rmOrba({ preset: titled('Big\tBass') }), { plan: tab }), 'bassUnsure');
});

test('P4a-R1 (round 3, checkers P2) bassNameCheck is unsure and bassIsAnother is false for a sound that is not a whole plan: null, not an object, no name, or a record without its title, stem or soundNames', () => {
  const orba = bassOf3('Orba 2 Bass');
  for (const s of [null, undefined, 'TESTSND', 7, {}, { title: '', stem: '' }, { soundNames: [] }, { title: ' ', stem: ' ', soundNames: ['', ' '] }]) {
    assert.equal(bassNameCheck(orba, s), 'unsure', JSON.stringify(s));
    assert.equal(bassIsAnother(orba, s), false, JSON.stringify(s));
  }
  // a title that is no name once decoded (the plan refuses such a file: notMine) never proves another sound
  assert.equal(bassIsAnother(orba, { title: ' &#32; ', stem: 'TESTSND', soundNames: ['TESTSND'] }), false);
  const full = rmPlan();
  assert.equal(bassIsAnother(orba, full), true);
  // each part of the plan's names is needed: the check alone says 'other' for these records, bassIsAnother says no
  for (const [why, s] of [['no title', { stem: 'TESTSND', soundNames: ['TESTSND'] }], ['no stem', { title: 'TESTSND', soundNames: ['TESTSND'] }],
    ['no soundNames', { title: 'TESTSND', stem: 'TESTSND' }], ['soundNames not an array', { ...full, soundNames: 'TESTSND' }]]) {
    assert.equal(bassNameCheck(orba, s), 'other', why);
    assert.equal(bassIsAnother(orba, s), false, why);
  }
  // R2's case: PresetEntry "Alpha Bass", SoundPreset "Beta Sub"; a record without soundNames would call the Bass
  // "Beta Sub" another sound
  const ab = rmPlan(withPreset(['<PresetEntry name="TESTSND"', '<PresetEntry name="Alpha Bass"'], ['<SoundPreset name="TESTSND"', '<SoundPreset name="Beta Sub"']));
  assert.equal(bassNameCheck(bassOf3('Beta Sub'), { title: ab.title, stem: ab.stem }), 'other');
  assert.deepEqual([bassIsAnother(bassOf3('Beta Sub'), { title: ab.title, stem: ab.stem }), bassIsAnother(bassOf3('Beta Sub'), ab), bassIsAnother(orba, ab)], [false, false, true]);
});

test('P4a-R4 (round 3, checkers P1) steps 4, 6 and 7: references with leading zeros are decoded (&#00000095;, &#x0000005F;), and a name split by a comment or written with bytes a lenient UTF-8 reader reads differently is found; a DTD entity, CDATA, another encoding or an & that is not a character reference refuses otherUnread / songUnread / stateUnread', async () => {
  const id = PRESET.replace(/\.artipreset$/, '');
  const other = 'Other_abcdefabcdefabcdefabcdefabcdef12.artipreset';
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const decl = '<?xml version="1.0" encoding="UTF-8"?>';
  const steps = [
    ['step 4', '/Presets/Lead', other, (body, d = decl) => ascii(`${d}\r\n<PresetEntry name="Other" mode="Lead">${body}</PresetEntry>\r\n`), 'otherUses', 'otherUnread', v => `<x subdirectory="${v}"/>`, POOL],
    ['step 6', '/Songs', song, (body, d = decl) => ascii(`${d}\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`), 'songUses', 'songUnread', v => `<Sample subdirectory="${v}"/>`, POOL],
    ['step 7', '/', 'PersistentState.xml', (body, d = decl) => ascii(`${d}\r\n<TemariState saveVersion="21" usbMode="0">\r\n  ${body}\r\n</TemariState>\r\n`), 'stateUses', 'stateUnread', v => `<BassPresetSlots Slot_2="Presets/Bass/${v}"/>`, id],
  ];
  for (const [where, dir, name, wrap, uses, unread, ref, word] of steps) {
    const go = async bytes => { const t = rmOrba(); t.fs.addFile(dir, name, bytes); return remove(t); };
    const [stem, rest] = [word.slice(0, word.indexOf('_')), word.slice(word.indexOf('_'))];
    // (a) a numeric reference with leading zeros is decoded (XML allows any number; JUCE reads up to 8 hex or 12
    //     decimal digits), so the name is found
    for (const v of [word.replace('_', '&#00000095;'), word.replace('_', '&#x0000005F;'), word.replace('_', '&#0095;')]) {
      const o = await go(wrap(ref(v)));
      refusedNothingSent(o, uses);
      assert.equal(o.r.refusedWhy.file, joinPath(dir, name), `${where} ${v}`);
      assert.equal(o.r.refusedWhy.reason, undefined, `${where} ${v}: round 4, found by the name and id search, not by the bare id (S6)`);
    }
    // what another reader joins or decodes is searched too: a comment that splits the name (noComments), an overlong
    // UTF-8 '_' (C1 9F, JUCE's reading) and a byte that is not UTF-8 between two halves (the reading that leaves it out)
    for (const [why, bytes] of [['a comment that splits the name', wrap(`<x>${stem}<!---->${rest}</x>`)], ['an overlong UTF-8 _ (C1 9F)', wrap(ref(word.replace('_', '\u{C1}\u{9F}')))],
      ['a lone 80 byte between the halves', wrap(ref(word.replace('_', '\u{80}_')))]]) {
      const o = await go(bytes);
      refusedNothingSent(o, uses);
      assert.equal(o.r.refusedWhy.file, joinPath(dir, name), `${where}: ${why}`);
      assert.equal(o.r.refusedWhy.reason, undefined, `${where}: ${why}: round 4, found by the name and id search, not by the bare id (S6)`);
    }
    // (b) what the search cannot read for sure
    for (const [why, bytes, reason] of [
      ['a DTD entity', wrap(ref(`&p;${rest}`), `${decl}\r\n<!DOCTYPE x [<!ENTITY p "${stem}">]>`), /<!/],
      ['a CDATA section', wrap(`<x><![CDATA[${stem}]]>${rest}</x>`), /<!/],
      ['a CDATA section with an overlong < (C0 BC) only JUCE reads as <', wrap(`<x>\u{C0}\u{BC}![CDATA[${stem}]]>${rest}</x>`), /<!/],
      ['another encoding (UTF-7 writes _ as +AF8-)', wrap(ref(word.replace('_', '+AF8-')), '<?xml version="1.0" encoding="UTF-7"?>'), /encoding UTF-7/],
      ['a reference to no character', wrap(ref(word.replace('_', '&#0;'))), /not a character reference/],
      ['more digits than a character has (an int that wraps reads _)', wrap(ref(word.replace('_', '&#4294967391;'))), /not a character reference/],
      ['the same with an overlong & (C0 A6) only JUCE reads as &', wrap(ref(word.replace('_', '\u{C0}\u{A6}#4294967391;'))), /not a character reference/],
      ['an unknown entity', wrap(ref(word.replace('_', '&u;'))), /not a character reference/],
    ]) {
      const o = await go(bytes);
      refusedNothingSent(o, unread);
      assert.equal(o.r.refusedWhy.file, joinPath(dir, name), `${where}: ${why}`);
      assert.match(o.r.refusedWhy.reason, reason, `${where}: ${why}`);
    }
    // the references real files hold (&quot; &amp; &#8211;), a UTF-8 letter, an & inside a comment and another sound's
    // folder still read
    const fine = await go(wrap(`<!-- a & b --><x a="&quot;Rock &amp; Roll&quot; &#8211; Caf\u{C3}\u{A9}"/>${ref('TESTSND_ffffffffffffffffffffffffffffffff')}`));
    assert.equal(fine.r.pass, true, `${where}: ${JSON.stringify(fine.r.refusedWhy)}`);
  }
  // the saved state: a whole value split by a comment is joined too (redteam N4)
  const t = rmOrba();
  t.fs.addFile('/', 'PersistentState.xml', ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  <X>TEST<!---->SND</X>\r\n</TemariState>\r\n'));
  refusedNothingSent(await remove(t), 'stateUses');
  // a whole value in the saved state and a PresetRef name in a song, written with an overlong letter that only JUCE's
  // reading shows (C1 93 is 'S'), are this sound's name too
  const s7 = rmOrba();
  s7.fs.addFile('/', 'PersistentState.xml', ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  <X a="TEST\u{C1}\u{93}ND"/>\r\n</TemariState>\r\n'));
  refusedNothingSent(await remove(s7), 'stateUses');
  const s6 = rmOrba();
  s6.fs.addFile('/Songs', song, ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n<PresetRef fileName="x" name="TEST\u{C1}\u{93}ND"/>\r\n</SongEntry>\r\n'));
  refusedNothingSent(await remove(s6), 'songUses');
});

test('P4a-H7 (round 3, checkers redteam N4) the saved state refuses when the last part of a path is the stem or the title (Slot_1="Presets/Bass/TESTSND", no hex part, so the id search misses it)', async () => {
  const state = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  ${body}\r\n</TemariState>\r\n`);
  for (const [body, plan, preset] of [['<BassPresetSlots Slot_1="Presets/Bass/TESTSND" Slot_2=""/>'], ['<X a="Presets\\Bass\\ testsnd "/>'], ['<X>Presets/Bass/TESTSND</X>'],
    ['<X a="Presets/Bass/Deep&#32;Sub"/>', rmPlan(titled('Deep Sub')), titled('Deep Sub')], ['<X a="Presets&#47;Bass&#47;TESTSND"/>']]) {
    const s = rmOrba(preset ? { preset } : {});
    s.fs.addFile('/', 'PersistentState.xml', state(body));
    const o = await remove(s, plan ? { plan } : {});
    refusedNothingSent(o, 'stateUses');
    assert.equal(o.r.refusedWhy.file, '/PersistentState.xml', body);
  }
  for (const body of ['<X a="Presets/Bass/TESTSND2"/>', '<X a="TESTSND/Other"/>']) {
    const s = rmOrba();
    s.fs.addFile('/', 'PersistentState.xml', state(body));
    assert.equal((await remove(s)).r.pass, true, body);
  }
});

test('P4a-R2 (round 3, checkers R2-SampleSet, N4 and redteam N1) the SampleSet name is a name of the sound too; a name or mode written in another case on the PresetEntry, a SoundPreset or a SampleSet is notMine', async () => {
  const withSet = (set = 'Gamma Set') => withPreset(['<Samples>', `<SampleSet name="${set}">`], ['</Samples>', '</SampleSet>']);
  const p = rmPlan(withSet());
  assert.deepEqual([p.title, p.soundNames], ['TESTSND', ['TESTSND', 'Gamma Set']]);
  assert.deepEqual(['Gamma Set', ' gamma  SET ', 'Gamma', 'Gamma Set 2', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), p)), ['this', 'this', 'unsure', 'unsure', 'other']);
  const o = await remove(rmOrba({ bass: 'Gamma Set', preset: withSet() }), { plan: p });
  refusedNothingSent(o, 'bassIsThis');
  assert.ok(!o.labels.includes('list /Presets/Bass'), 'refused at step 2');
  const u = rmOrba({ preset: withSet() });
  const uo = await remove(u, { plan: p, onStep: label => { if (label === 'read the Bass name again') u.regs.bassName = 'Gamma Set'; } });
  refusedNothingSent(uo, 'bassChanged');
  const sg = rmOrba({ preset: withSet() });
  sg.fs.addFile('/Songs', 'Mine_0123456789abcdef0123456789abcdef.artisong', ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n<PresetRef fileName="x" name="Gamma Set"/>\r\n</SongEntry>\r\n'));
  refusedNothingSent(await remove(sg, { plan: p }), 'songUses');
  // a name the file gives twice is kept once (the real DeepSubE1 names its SoundPreset and its SampleSet DeepSubE1)
  assert.deepEqual(rmPlan(withSet('TESTSND')).soundNames, ['TESTSND']);
  // a SampleSet only the text reading sees (in the XML declaration) is notMine
  const decoy = errOf(() => rmPlan(withPreset(['<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0" x="<SampleSet name=\'Decoy\'>" encoding="UTF-8"?>'])));
  assert.equal(decoy?.key, 'notMine');
  assert.match(decoy.message, /SampleSet or SoundPreset names do not read the same with the strict reader/);
  // a name or mode in another case: a reader that ignores the case of attribute names would read that one
  for (const [why, bytes] of [
    ['SoundPreset Name= alone', withPreset(['<SoundPreset name="TESTSND"', '<SoundPreset Name="Orba 2 Bass"'])],
    // round 4 (added): the PresetEntry name or mode alone in another case (the rows next to name= are notPlain below)
    ['PresetEntry Name= alone', withPreset(['<PresetEntry name="TESTSND"', '<PresetEntry Name="TESTSND"'])],
    ['PresetEntry MODE= alone', withPreset(['mode="Bass"', 'MODE="Bass"'])],
    ['SampleSet NAME= alone', withPreset(['<Samples>', '<SampleSet NAME="Orba 2 Bass">'], ['</Samples>', '</SampleSet>'])],
  ]) {
    const e = errOf(() => rmPlan(bytes));
    assert.equal(e?.key, 'notMine', why);
    assert.match(e.message, /in another case/, why);
  }
  // round 4 (S1): a name or mode next to the same attribute in another case is an attribute given twice: notPlain (was
  // notMine, "in another case"), still refused before anything is sent
  for (const [why, bytes] of [
    ['PresetEntry Name= next to name=', withPreset(['<PresetEntry name="TESTSND"', '<PresetEntry Name="Orba 2 Bass" name="TESTSND"'])],
    ['PresetEntry MODE= next to mode=', withPreset(['mode="Bass"', 'mode="Bass" MODE="Lead"'])],
    ['SoundPreset NAME= next to name=', withPreset(['<SoundPreset name="TESTSND"', '<SoundPreset NAME="Orba 2 Bass" name="TESTSND"'])],
    ['SampleSet Name= next to name=', withPreset(['<Samples>', '<SampleSet Name="Orba 2 Bass" name="TESTSND">'], ['</Samples>', '</SampleSet>'])],
  ]) {
    const e = errOf(() => rmPlan(bytes));
    assert.equal(e?.key, 'notPlain', why);
    assert.match(e.message, /is not a plain settings file: it has a tag that gives its (name|mode) twice \(in any case\)/, why);
  }
});

test('P4a-R10 (round 3, checkers N3) a Bass name with no letter or digit in one of its readings is unsure: a register never written (63 bytes FF), a lone soft hyphen, C1 control bytes; also at step 2', async () => {
  const plain = rmPlan();
  for (const raw of [new Array(BASS_NAME_BYTES).fill(0xff), [0xad, 0], [0x80, 0x81, 0x9f, 0], [0xff, 0xfe, 0]]) {
    const b = { raw, text: String.fromCharCode(...raw.filter(x => x)) };
    assert.equal(bassNameCheck(b, plain), 'unsure', JSON.stringify(raw));
    assert.equal(bassIsAnother(b, plain), false, JSON.stringify(raw));
  }
  assert.equal(bassNameCheck({ text: '\u{AD}' }, plain), 'unsure', 'a text alone (a soft hyphen)');
  // a name with letters next to such bytes: round 4 (S3) unsure (was 'other': compared as before)
  assert.equal(bassNameCheck({ raw: [...ascii('Orba'), 0x80, 0], text: 'Orba\x80' }, plain), 'unsure');
  // round 4 (added): plain bytes with no letter or digit, and a text with letters over such bytes
  assert.equal(bassNameCheck(bassOf3('- * -'), plain), 'unsure', 'no letter or digit in plain bytes');
  assert.equal(bassNameCheck({ raw: [...ascii('- -'), 0], text: 'Orba 2 Bass' }, plain), 'unsure', 'the bytes have none, the text has');
  assert.equal(bassNameCheck(bassOf3('808 Bass'), plain), 'other', 'digits count');
  refusedNothingSent(await remove(rmOrba({ bass: '\u{FF}'.repeat(BASS_NAME_BYTES) })), 'bassUnsure');
});

// ---- P4a hardening, round 3: the checkers' second review (musts R10-JUCE / M3, M1, M2; nits N1-forms, N2-PI, N3-bass-bytes,
// redteam N1-uncounted-real-delete) ----------------------------------------------------------------------------------
test('P4a-R10 (round 3, checkers R10-JUCE and M3; round 4, S1 and S3) a title held as bytes that are not plain (Cafe E0 8C 81 Bass, Cafe F0 80 8C 81 Bass, Cafe 80 CC 81 Bass, A0 CC 81, 80 E0 8C 81, FF CC 81): the plan refuses it (notPlain); a record that holds it is unsure against Café Bass as Latin-1 or UTF-8 bytes and against Orba 2 Bass', async () => {
  const cafeL1 = 'Caf\u{E9} Bass', cafeU8 = 'Caf\u{C3}\u{A9} Bass';
  for (const [why, mark] of [
    ['E0 8C 81: an overlong U+0301 only JUCE reads as the mark', '\u{E0}\u{8C}\u{81}'],
    ['F0 80 8C 81: the same, four bytes long', '\u{F0}\u{80}\u{8C}\u{81}'],
    ['80 CC 81: a lone 80 before the mark', '\u{80}\u{CC}\u{81}'],
    ['A0 CC 81: a lone A0 (a space to JUCE) that only the reading without it joins to the mark', '\u{A0}\u{CC}\u{81}'],
    ['80 E0 8C 81: JUCE reads U+0000 and the mark; a reader that leaves out the control joins them', '\u{80}\u{E0}\u{8C}\u{81}'],
    ['FF CC 81: a byte that starts no sequence', '\u{FF}\u{CC}\u{81}'],
  ]) {
    const title = `Cafe${mark} Bass`;
    // round 4 (S1): notPlain, nothing sent (round 3: planned; refused bassUnsure for Café Bass, removed for Orba 2 Bass)
    assert.equal(keyOf(() => rmPlan(titled(title))), 'notPlain', why);
    // round 4 (S3): 'Orba 2 Bass' unsure (was 'other')
    assert.deepEqual([cafeL1, cafeU8, 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), soundOf(title))), ['unsure', 'unsure', 'unsure'], why);
  }
});

test('P4a-H8 (round 3, checkers M1) step 6 reads a PresetRef tag as JUCE does: white space or a line break after the "<", a comment after the "<", between attributes or around "=" (also next to a "<!--" in a quoted value, and after a tag JUCE reads without its attribute); a processing instruction in the tag refuses songUnread', async () => {
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const sxml = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`);
  const go = async body => { const t = rmOrba(); t.fs.addFile('/Songs', song, sxml(body)); return remove(t); };
  for (const [why, body] of [
    ['a space after <', '< PresetRef fileName="x" name="TESTSND"/>'],
    ['a line break after <', '<\r\nPresetRef fileName="x" name="TESTSND"/>'],
    ['a comment after <', '<<!---->PresetRef fileName="x" name="TESTSND"/>'],
    ['a comment between attributes', '<PresetRef fileName="x" <!-- c --> name="TESTSND"/>'],
    ['comments around =', '<PresetRef fileName="x" name<!-- c -->=<!-- d -->"TESTSND"/>'],
    ['a comment between attributes after a "<!--" in a quoted value (only the comments JUCE sees)', '<X a="<!--"/><PresetRef fileName="x" <!-- c --> name="TESTSND"/>'],
    ['a comment between attributes after a value JUCE does not read (a=b: the scan of JUCE comments stops there)', '<X a=b/><PresetRef fileName="x" <!-- c --> name="TESTSND"/>'],
  ]) {
    const o = await go(body);
    refusedNothingSent(o, 'songUses');
    assert.equal(o.r.refusedWhy.file, `/Songs/${song}`, why);
  }
  for (const body of ['<PresetRef fileName="x" <?x?> name="TESTSND"/>', '<PresetRef fileName="x"\r\n  <?x a="1"?>\r\n  name="TESTSND"/>']) {
    const o = await go(body);
    refusedNothingSent(o, 'songUnread');
    assert.match(o.r.refusedWhy.reason, /processing instruction/, body);
  }
  // another sound's PresetRef written the same ways still reads
  const fine = await go('< PresetRef fileName="x" <!-- c --> name="Orba 2 Bass"/>\r\n<\r\nPresetRef name<!-- -->="TESTSND 2"/>');
  assert.equal(fine.r.pass, true, JSON.stringify(fine.r.refusedWhy));
});

test('P4a-R4 (round 3, checkers M2 and N2-PI) a "<!--" JUCE does not read as a comment (in a quoted value, in the XML declaration, in a close tag, never closed) hides no "&": &#4294967391; and &#x5fZ there refuse otherUnread / songUnread / stateUnread at steps 4, 6 and 7, and so does one after the root; a name split by a comment JUCE sees is found; a processing instruction refuses; a real comment with an & between attributes still reads', async () => {
  const id = PRESET.replace(/\.artipreset$/, '');
  const other = 'Other_abcdefabcdefabcdefabcdefabcdef12.artipreset';
  const song = 'Mine_0123456789abcdef0123456789abcdef.artisong';
  const decl = '<?xml version="1.0" encoding="UTF-8"?>';
  const steps = [
    ['step 4', '/Presets/Lead', other, (body, d = decl) => `${d}\r\n<PresetEntry name="Other" mode="Lead">${body}</PresetEntry>\r\n`, 'otherUses', 'otherUnread', v => `<x subdirectory="${v}"/>`, POOL],
    ['step 6', '/Songs', song, (body, d = decl) => `${d}\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`, 'songUses', 'songUnread', v => `<Sample subdirectory="${v}"/>`, POOL],
    ['step 7', '/', 'PersistentState.xml', (body, d = decl) => `${d}\r\n<TemariState saveVersion="21" usbMode="0">\r\n  ${body}\r\n</TemariState>\r\n`, 'stateUses', 'stateUnread', v => `<BassPresetSlots Slot_2="Presets/Bass/${v}"/>`, id],
  ];
  for (const [where, dir, name, wrap, uses, unread, ref, word] of steps) {
    const go = async s => { const t = rmOrba(); t.fs.addFile(dir, name, ascii(s)); return remove(t); };
    const [stem, rest] = [word.slice(0, word.indexOf('_')), word.slice(word.indexOf('_'))];
    for (const amp of ['&#4294967391;', '&#x5fZ']) {
      const hidden = ref(word.replace('_', amp));
      for (const [why, s, reason] of [
        ['in a quoted value', wrap(`<x a="<!--"/>${hidden}<x b="-->"/>`), /not a character reference/],
        ['in the XML declaration', wrap(`${hidden}<!-- end -->`, '<?xml version="1.0" encoding="UTF-8" x="<!--"?>'), /not a character reference/],
        ['in a close tag (JUCE ends it at its first >)', wrap(`<y></y <!-- >${hidden}<y b="-->"/>`), /not a character reference/],
        ['never closed', wrap(`<!-- open ${hidden}`), /not a character reference/],
        ['after the root element', `${wrap('')}${amp}`, /not a character reference/],
        ['in a processing instruction', wrap(`<?x <!-- ?>${hidden}<!-- -->`), /processing instruction/],
      ]) {
        const o = await go(s);
        refusedNothingSent(o, unread);
        assert.equal(o.r.refusedWhy.file, joinPath(dir, name), `${where}, ${amp}: ${why}`);
        assert.match(o.r.refusedWhy.reason, reason, `${where}, ${amp}: ${why}`);
      }
    }
    // N2-PI: a processing instruction between two halves of the name (JUCE joins the text around it)
    const pi = await go(wrap(`<x>${stem}<?x?>${rest}</x>`));
    refusedNothingSent(pi, unread);
    assert.match(pi.r.refusedWhy.reason, /processing instruction/, where);
    // a name split by a comment JUCE sees, after a "<!--" in a quoted value (noComments would take out the text
    // between that "<!--" and the comment's end, and so miss the name)
    const split = await go(wrap(`<x a="<!--"/><x>${stem}<!-- -->${rest}</x>`));
    refusedNothingSent(split, uses);
    assert.equal(split.r.refusedWhy.file, joinPath(dir, name), `${where}: split`);
    assert.equal(split.r.refusedWhy.reason, undefined, `${where}: split: round 4, found by the name and id search, not by the bare id (S6)`);
    // still read: a real comment with an & between attributes, between elements and right after a '<' (JUCE reads a
    // tag name after it), a "<!--" in a value, another sound's folder
    const fine = await go(wrap(`<x a="1" <!-- a & b --> b="2"/><!-- c & d --><<!-- e & f -->x d="1"/><x c="<!-- a &amp; b -->"/>${ref('TESTSND_ffffffffffffffffffffffffffffffff')}`));
    assert.equal(fine.r.pass, true, `${where}: ${JSON.stringify(fine.r.refusedWhy)}`);
  }
  // step 7: a whole value split by a comment JUCE sees, after a "<!--" in a quoted value
  const t = rmOrba();
  t.fs.addFile('/', 'PersistentState.xml', ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  <X a="<!--"/><Y>TEST<!-- -->SND</Y>\r\n</TemariState>\r\n'));
  refusedNothingSent(await remove(t), 'stateUses');
  // N2-PI in the saved state: TEST<?x?>SND is TESTSND to JUCE
  const u = rmOrba();
  u.fs.addFile('/', 'PersistentState.xml', ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  <X>TEST<?x?>SND</X>\r\n</TemariState>\r\n'));
  const uo = await remove(u);
  refusedNothingSent(uo, 'stateUnread');
  assert.match(uo.r.refusedWhy.reason, /processing instruction/);
});

test('P4a-R2 (round 3, checkers N1-forms; round 4, S1) a title held as UTF-8 bytes is also compared as those bytes decoded: Caf C3 A9 Bass is "Café Bass" (JUCE writes a letter that is not ASCII as a reference, Caf&#233; Bass); round 4: the plan refuses such a title (notPlain), a record that holds it compares so', async () => {
  const bytes = titled('Caf\u{C3}\u{A9} Bass');
  // round 4 (S1): notPlain, nothing sent (round 3: planned; a song PresetRef "Caf&#233; Bass" refused songUses, the
  // saved state "Caf&#233; Bass" stateUses, a song "Caf&#233; Bass 2" was removed)
  assert.equal(keyOf(() => rmPlan(bytes)), 'notPlain');
  const rec = soundOf('Caf\u{C3}\u{A9} Bass');
  // the forms of such a record (soundForms, used by the Bass check, the songs and the saved state): its bytes decoded
  assert.deepEqual(['Café Bass', 'Caf\u{C3}\u{A9} Bass', 'Café Bass 2'].map(s => bassNameCheck(bassOf3(s), rec)), ['this', 'this', 'unsure']);
  // a SoundPreset name held as bytes the same way
  assert.equal(keyOf(() => rmPlan(withPreset(['<SoundPreset name="TESTSND"', '<SoundPreset name="Sub\u{C3}\u{A9}"']))), 'notPlain');
  assert.deepEqual(['Subé', 'Sub\u{C3}\u{A9}', 'Orba 2 Bass'].map(s => bassNameCheck(bassOf3(s), soundOf('TESTSND', ['Sub\u{C3}\u{A9}']))), ['this', 'this', 'unsure']);
});

test('P4a-R10 (round 3, checkers N3-bass-bytes) a Bass name read with the bytes that are not UTF-8 left out (a C1 byte such as 85, a cut sequence) that is or starts with a name of the sound is unsure, also at step 2 (round 4, S3: any Bass byte that is not plain is unsure, whatever it spells)', async () => {
  const plain = rmPlan();
  const raw = bytes => ({ raw: [...bytes, 0], text: String.fromCharCode(...bytes) });
  assert.deepEqual([[...ascii('TEST'), 0x85, ...ascii('SND')], [...ascii('TES'), 0x85, ...ascii('TSND 2')], [...ascii('TESTS'), 0xe2, 0x82, ...ascii('ND')]].map(b => bassNameCheck(raw(b), plain)), ['unsure', 'unsure', 'unsure']);
  // round 4 (S3): bytes that are not plain are unsure whatever they spell (round 3: these three were 'other')
  assert.deepEqual([[...ascii('Orba'), 0x85, ...ascii(' 2 Bass')], [...ascii('TES'), 0xc3], [...ascii('TE'), 0x85, ...ascii('S')]].map(b => bassNameCheck(raw(b), plain)), ['unsure', 'unsure', 'unsure']);
  refusedNothingSent(await remove(rmOrba({ bass: 'TEST\u{85}SND' })), 'bassUnsure');
  // round 4 (S3): refused bassUnsure (round 3: removed)
  refusedNothingSent(await remove(rmOrba({ bass: 'Orba\u{85} 2 Bass' })), 'bassUnsure');
  // The dropped reading counts only when it is or starts with a name: a Bass name that is a START of a name of the
  // sound is still found by the earlier readings only (its bytes read one per byte, its bytes read as UTF-8), so they
  // stay needed next to it. Bytes that are a start of the name under a text that is not; a UTF-8 Kelvin sign K.
  assert.equal(bassNameCheck({ raw: [...ascii('TESTS'), 0], text: 'Orba' }, plain), 'unsure');
  const utf8Bytes = s => String.fromCharCode(...new TextEncoder().encode(s));
  const utf8Bass = s => ({ raw: [...ascii(utf8Bytes(s)), 0], text: utf8Bytes(s).trim() });
  // round 4 (S3): the Kelvin sign's UTF-8 bytes are not plain, so both are unsure (round 3: Kid was 'other')
  assert.deepEqual([utf8Bass('Kick'), utf8Bass('Kid')].map(b => bassNameCheck(b, rmPlan(titled('Kick Bass')))), ['unsure', 'unsure']);
});

test('P4a-R3 (round 3, checkers redteam N1) a file deleteCheckedFile deleted in a step that did not prove it is recorded in r.deletedUncounted, not in r.deleted nor r.left: a stepper that runs the delete twice (round 4, S5: internal, oneShot, the second call sends nothing; round 3: notListed), one that gives back its own answer, one that throws after it', async () => {
  const go = async (t, onDelete) => {
    const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
    const r = {};
    const step = async (label, fn) => (label.startsWith('delete ') ? onDelete(label, fn) : fn());
    let error = null;
    try { await removeUserPreset(s, rmPlan(), { step, r, expectedVersion: MOCK_CONTENT_VERSION }); } catch (e) { error = e; }
    return { r, s, error };
  };
  const wavPaths = BY_SIZE.map(n => joinPath(RM_POOL_DIR, n));
  // the delete is called twice: the first deletes the settings file, the second is refused before it sends anything
  const a = rmOrba();
  const ao = await go(a, async (label, fn) => { await fn(); return fn(); });
  assert.equal(ao.error, null, ao.error?.message);
  // round 4 (S5): the second call is refused by the one-shot step before it sends anything (reason 'oneShot'; round 3:
  // it ran, and deleteCheckedFile refused it as 'notListed')
  assert.deepEqual([ao.r.refused, ao.r.refusedWhy?.key, ao.r.refusedWhy?.reason, ao.r.refusedWhy?.file, ao.r.pass], [true, 'internal', 'oneShot', RM_PRESET_PATH, false]);
  assert.deepEqual([a.requests.filter(p => listOf(p) === '/Presets/Bass').length, opensOf(a, '/Presets/Bass', PRESET)], [4, 2], 'the second call sent nothing: no listing, no read-back');
  assert.deepEqual([ao.r.deleted, ao.r.deletedUncounted, deletesOf(a)], [[], [RM_PRESET_PATH], [RM_PRESET_PATH]]);
  assert.deepEqual(ao.r.left, wavPaths, 'the settings file is gone: not left');
  assert.equal(ao.r.presetGone, false);
  // the delete runs, the step gives back an answer of its own (R3 case 3)
  const b = rmOrba();
  const bo = await go(b, async (label, fn) => { await fn(); return { deleted: true }; });
  assert.deepEqual([bo.r.refusedWhy?.key, bo.r.refusedWhy?.reason, bo.r.deleted, bo.r.deletedUncounted, deletesOf(b)], ['internal', 'noResult', [], [RM_PRESET_PATH], [RM_PRESET_PATH]]);
  assert.deepEqual(bo.r.left, wavPaths);
  // the delete runs, then the step throws (not a refusal): thrown unchanged, the file recorded first
  const c = rmOrba();
  const boom = new Error('the stepper broke');
  const co = await go(c, async (label, fn) => { await fn(); throw boom; });
  assert.equal(co.error, boom);
  assert.deepEqual([co.r.deleted, co.r.deletedUncounted, deletesOf(c)], [[], [RM_PRESET_PATH], [RM_PRESET_PATH]]);
  // round 4 (S8, the checkers' WEAK-LEFT-ASSERT): a throw, as any stop, lists nothing as left (r.left stays as it was
  // set at the start); round 3 asserted only that the settings file was not in it, which could not fail
  assert.deepEqual(co.r.left, []);
  // round 4: since S5 a second call can no longer bring deleteCheckedFile's 'notListed' after a delete went out (case a),
  // so here the step runs the delete and then throws a refusal of its own with a reason deleteCheckedFile gives for a
  // file that changed on the Orba: after a delete went out in the step that is 'internal', never changedAtDelete, and
  // the file is recorded (found by round 3's N1u-ChangedEvenIfOut run again in round 4)
  for (const reason of DELETE_CHANGED_REASONS) {
    const g = rmOrba();
    const made = Object.assign(new Error('refused: made up by the stepper'), { kind: 'refused', reason });
    const go2 = await go(g, async (label, fn) => { await fn(); throw made; });
    assert.equal(go2.error, null, go2.error?.message);
    assert.deepEqual([go2.r.refusedWhy?.key, go2.r.refusedWhy?.reason, go2.r.refusedWhy?.file, go2.r.deleted, go2.r.deletedUncounted, deletesOf(g)], ['internal', reason, RM_PRESET_PATH, [], [RM_PRESET_PATH], [RM_PRESET_PATH]], reason);
    assert.deepEqual(go2.r.left, wavPaths, reason);
  }
  // a sound file deleted that way after the settings file was proved: the settings file in deleted, the sound file in
  // deletedUncounted, the other two left
  const d = rmOrba();
  let n = 0;
  const dO = await go(d, async (label, fn) => (n++ === 0 ? fn() : (await fn(), { deleted: true })));
  assert.deepEqual([dO.r.refusedWhy?.key, dO.r.deleted, dO.r.deletedUncounted, dO.r.left], ['internal', [RM_PRESET_PATH], [wavPaths[0]], wavPaths.slice(1)]);
  // nothing went out: nothing is recorded (a refused delete swallowed; the plain stepper)
  const e = rmOrba();
  const eo = await go(e, async (label, fn) => { const changed = Uint8Array.from(presetXml()); changed[60] ^= 1; e.fs.addFile('/Presets/Bass', PRESET, changed); try { return await fn(); } catch { return undefined; } });
  assert.deepEqual([eo.r.refusedWhy?.reason, eo.r.deletedUncounted, deletesOf(e)], ['noResult', [], []]);
  assert.deepEqual(eo.r.left, [RM_PRESET_PATH, ...wavPaths]);
  const f = rmOrba();
  const fo = await go(f, (label, fn) => fn());
  assert.deepEqual([fo.r.pass, fo.r.deletedUncounted, fo.r.left], [true, [], []]);
});

// ---- P4a hardening round 4 (2026-12-06): only plain settings files, one-shot steps, bare ids, case twins -----------
// Each test below fails on a copy of the code with its round-4 item taken back out (mut-p4ah4 in the build notes).
async function removeWith(t, step, { plan = rmPlan() } = {}) {
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  const r = {};
  let error = null;
  try { await removeUserPreset(s, plan, { step, r, expectedVersion: MOCK_CONTENT_VERSION }); } catch (e) { error = e; }
  return { r, s, error };
}
const bassReads = t => count(t, GET, 0x03, 0x001b);
const caught = fn => { try { fn(); return null; } catch (e) { return e; } };

test('P4a-S1 (hardening round 4) planUserPresetRemove refuses a settings file that is not plain (notPlain), read on its raw bytes before anything else: a byte outside 0x20-0x7E but tab, LF and CR (the checkers\' hidden-name files, a BOM, UTF-16, a NUL, 0x7F), a "<!", a "<?" after the declaration, an attribute given twice in any case, a name with an "&"; nothing is sent', async () => {
  const base = text(presetXml());
  const withText = (from, to) => { assert.ok(base.includes(from), from); return ascii(base.replace(from, to)); };
  const notPlain = {
    // the checkers' round-3 files (r3-open.json): K7b-settings-file-juce-delimiters, M1-own-file-JUCE-structure (its three
    // variants), the two titles of R10-anchor-entity-after-bytes
    'K7b hidden name': withText('<PresetEntry name="TESTSND"', '<PresetEntry x="\xC0\xA2 name=\xC0\xA2Hidden Bass\xC0\xA2 y=\xC0\xA2" name="TESTSND"'),
    'M1 a name hidden in a value': withText('<PresetEntry name="TESTSND" description="test"', '<PresetEntry description="x\xC0\xA2 name=\xC0\xA2Orba 2 Bass\xC0\xA2 y=\xC0\xA2" name="TESTSND"'),
    'M1 an overlong ?>< in the declaration': withText('encoding="UTF-8"?>', 'encoding="UTF-8"\xC0\xBF\xC0\xBE\xC0\xBCPresetEntry name="Orba 2 Bass"?>'),
    'M1 a factory="1" hidden in a value': withText('description="test"', 'description="x \xC1\xA6actory=\xC0\xA21\xC0\xA2"'),
    'R10 title Ca&#102;e CC 81 Bass&#x263A;': titled('Ca&#102;e\xCC\x81 Bass&#x263A;'),
    'R10 title Cafe C0 A6 #769; Bass': titled('Cafe\xC0\xA6#769; Bass'),
    'a title as UTF-8 bytes': titled('Caf\xC3\xA9 Bass'),
    'a BOM': Uint8Array.from([0xef, 0xbb, 0xbf, ...presetXml()]),
    'UTF-16': Uint8Array.from([0xff, 0xfe, ...[...base].flatMap(c => [c.charCodeAt(0), 0])]),
    'a NUL': withText('description="test"', 'description="te\0st"'),
    'a NUL at the end': Uint8Array.from([...presetXml(), 0]),
    'a 0x7F byte': withText('description="test"', 'description="te\x7Fst"'),
    'a 0x80 byte': withText('description="test"', 'description="te\x80st"'),
    'a form feed': withText('description="test"', 'description="te\x0Cst"'),
    'a comment': withText('\r\n\r\n<PresetEntry', '\r\n<!-- a comment -->\r\n<PresetEntry'),
    'a CDATA section': withText('    <Samples>', '    <![CDATA[x]]>\r\n    <Samples>'),
    'a DOCTYPE': withText('\r\n\r\n<PresetEntry', '\r\n<!DOCTYPE PresetEntry>\r\n<PresetEntry'),
    'a "<!" in a value': withText('description="test"', 'description="a <! b"'),
    'a second <?...?>': withText('\r\n\r\n<PresetEntry', '\r\n<?other x?>\r\n<PresetEntry'),
    'a <?...?> at the end': ascii(`${base}<?x?>`),
    'a declaration not at byte 0': ascii(` ${base}`),
    'an attribute given twice': withText('description="test"', 'description="test" description="test"'),
    'an attribute given twice in another tag': withText('audioEngineMinor="4"', 'audioEngineMinor="4" audioEngineMinor="4"'),
    'Name= next to name=': withText('<PresetEntry name="TESTSND"', '<PresetEntry name="TESTSND" Name="Orba 2 Bass"'),
    'readOnly= and READONLY=, either quote': withText('readOnly="0"', 'readOnly="0" READONLY=\'0\''),
    'a name with &amp;': titled('Rock &amp; Roll'),
    'a name with &#65;': titled('&#65;BC'),
    'a SoundPreset name with &amp;': withText('<SoundPreset name="TESTSND"', '<SoundPreset name="A&amp;B"'),
    'a NAME= with an & on another tag': withText('<Compatibility ', '<Compatibility NAME="a&amp;b" '),
    'a sound file name with an &': withText('name="TESTSND1"', 'name="TESTSND&amp;1"'),
  };
  const good = rmPlan();
  for (const [why, bytes] of Object.entries(notPlain)) {
    const e = caught(() => rmPlan(bytes));
    assert.equal(e?.key, 'notPlain', `${why}: ${e?.message}`);
    assert.match(e.message, new RegExp(`^refused: ${PRESET.replace('.', '\\.')} is not a plain settings file: it has `), why);
    // a plan made by hand with these bytes is refused at step 0 (it cannot be made again), before anything is sent
    const t = rmOrba();
    const o = await remove(t, { plan: { ...good, preset: { ...good.preset, bytes, size: bytes.length } } });
    assert.deepEqual([o.error, o.r.refusedWhy?.key, o.labels, t.requests.length], [null, 'notMine', [], 0], why);
    assert.match(o.r.refusedWhy.detail, /is not a plain settings file/, why);
  }
  // what each sub-rule says
  const msg = bytes => caught(() => rmPlan(bytes)).message.replace(/^.* it has /, '');
  assert.equal(msg(notPlain['a BOM']), 'the byte 0xef at 0, which is not plain text');
  assert.equal(msg(notPlain['a comment']), 'a <! (a comment, a CDATA section or a DOCTYPE)');
  assert.equal(msg(notPlain['a second <?...?>']), 'a <? that is not the XML declaration at its start');
  assert.equal(msg(notPlain['a declaration not at byte 0']), 'a <? that is not the XML declaration at its start');
  assert.equal(msg(notPlain['Name= next to name=']), 'a tag that gives its name twice (in any case)');
  assert.equal(msg(notPlain['readOnly= and READONLY=, either quote']), 'a tag that gives its readonly twice (in any case)');
  assert.equal(msg(notPlain['a name with &amp;']), 'a name with an & in it');
  // before anything else reads the file: what another check would refuse is notPlain first
  assert.equal(keyOf(() => rmPlan(ascii(text(presetXml({ mode: 'Lead' })).replace('description="test"', 'description="t\xE9st"')))), 'notPlain');
  assert.equal(keyOf(() => rmPlan(ascii(base.replace('factory="0"', 'factory="1"').replace('\r\n\r\n<PresetEntry', '\r\n<!-- -->\r\n<PresetEntry')))), 'notPlain');
  assert.equal(keyOf(() => rmPlan(ascii(base.replace('<PresetEntry', '<!-- --><Other')))), 'notPlain');
  // these are plain and still plan (and remove): an entity in a value that is not a name, tabs and CRLF, LF line breaks
  // (the strict reader, artipreset.js, still wants nothing or one CRLF after the root element, and the plan's
  // PresetEntry reader still ends that tag at its first '>', so a '>' in a PresetEntry value is notMine: both fail closed;
  // the checkers' review of round 4: before or after its name and mode, as the PresetEntry the plan reads must be the
  // strict reader's root with the same attributes, P4a-S6 checkers test below)
  for (const [why, bytes] of Object.entries({
    'a description with &quot; and &amp;': withText('description="test"', 'description="a &quot;test&quot; &amp; more"'),
    'a > in a SoundPreset value': withText('<SoundPreset name="TESTSND"', '<SoundPreset name="TESTSND" note="a > b"'),
    'tabs and CRLF': ascii(base.replace(/\r\n {13}/g, '\r\n\t\t\t').replace(/\r\n {4}/g, '\r\n\t')),
    'LF line breaks': ascii(base.replace(/\r\n/g, '\n').replace(/\n$/, '\r\n')),
    'a tab in the declaration': withText('<?xml version', '<?xml\tversion'),
  })) {
    const p = rmPlan(bytes);
    assert.deepEqual([p.title, p.wavs.map(w => w.name)], ['TESTSND', BY_SIZE], why);
    const o = await remove(rmOrba({ preset: bytes }), { plan: p });
    assert.equal(o.r.pass, true, `${why}: ${o.r.refusedWhy?.key} ${o.r.refusedWhy?.detail ?? ''}`);
  }
});

test('P4a-S2 (hardening round 4) a settings file that is not plain reaching deleteCheckedFile (a plan forced past S1: its bytes swapped on the Orba and in the call) is refused there (notPlain), before its DeleteFile; the remove stops as internal and nothing is deleted', async () => {
  const base = text(presetXml());
  for (const [why, odd] of [
    ['a byte that is not plain', ascii(base.replace('description="test"', 'description="t\xE9st"'))],
    ['a UTF-8 letter', ascii(base.replace('description="test"', 'description="t\xC3\xA9st"'))],
    ['a comment', ascii(base.replace('\r\n\r\n<PresetEntry', '\r\n<!--c-->\r\n<PresetEntry'))],
    ['a DOCTYPE', ascii(base.replace('\r\n\r\n<PresetEntry', '\r\n<!DOCTYPE x>\r\n<PresetEntry'))],
  ]) {
    assert.equal(keyOf(() => rmPlan(odd)), 'notPlain', why);
    const t = rmOrba();
    const o = await removeH(t, { onStep: (label, s) => {
      if (label !== `delete ${PRESET}`) return;
      t.fs.addFile('/Presets/Bass', PRESET, odd);
      const real = s.deleteCheckedFile.bind(s);
      s.deleteCheckedFile = (dir, name, bytes, opts) => real(dir, name, name === PRESET ? odd : bytes, opts);
    } });
    assert.equal(o.error, null, o.error?.message);
    assert.deepEqual([o.r.refused, o.r.refusedWhy?.key, o.r.refusedWhy?.reason, o.r.refusedWhy?.file, o.r.deleted, o.r.deletedUncounted, deletesOf(t), o.r.pass], [true, 'internal', 'notPlain', RM_PRESET_PATH, [], [], [], false], why);
    assert.match(o.r.refusedWhy.detail, /is not a plain settings file \(a byte that is not plain text, or a <!\): the app never deletes it \(spec K7b\)$/, why);
    assert.ok(t.fs.get('/Presets/Bass', PRESET), why);
  }
  assert.ok(!DELETE_CHANGED_REASONS.includes('notPlain'), 'a program error, not "the file changed on the Orba"');
});

test('P4a-S3 (hardening round 4) bassNameCheck says "other" only for plain names on both sides: a Bass text or register byte outside 0x20-0x7E, or a name of the sound (title, stem, a SoundPreset or SampleSet name, as written or decoded) outside it or with an "&", is unsure; "this", "empty" and the round-3 rules for plain names stay; bassIsAnother is false when soundNames is empty (N4)', () => {
  const p = rmPlan();
  const B = s => ({ raw: [...ascii(s), 0], text: s });
  // plain on both sides: the round-3 rules (equal: this; a start either way: unsure; else other)
  assert.deepEqual(['Orba 2 Bass', 'TESTSND', ' testsnd ', 'TESTSND 2', 'TESTS', 'Deep Sub'].map(s => bassNameCheck(B(s), p)), ['other', 'this', 'this', 'unsure', 'unsure', 'other']);
  assert.equal(bassNameCheck({ raw: [0], text: '' }, p), 'empty');
  // the register bytes are a reading too: plain bytes 'TESTSND 2' under the text 'Orba'
  assert.equal(bassNameCheck({ raw: [...ascii('TESTSND 2'), 0], text: 'Orba' }, p), 'unsure');
  // a Bass name that is not plain: in its text, or in its bytes only
  for (const bass of [B('Orba 2 Bass\u00e9'), B('Orba\t2 Bass'), B('Orba 2 Bass\x7f'), { raw: [...ascii('Orba 2 Bass'), 0x85, 0], text: 'Orba 2 Bass' },
    { raw: [...ascii('Orba 2 Bass\u00e9'), 0], text: 'Orba 2 Bass' }, { raw: [0xc3, 0xa9, ...ascii('Orba'), 0], text: 'Orba' }, { raw: [...ascii('Orba 2'), 0x0a, ...ascii('Bass'), 0], text: 'Orba 2 Bass' }])
    assert.equal(bassNameCheck(bass, p), 'unsure', JSON.stringify(bass));
  // a text given without its bytes (as a caller may): the text alone decides
  for (const bass of [{ text: 'Orba 2 Bassé' }, { text: 'Orba\t2 Bass' }, { text: 'Orba 2\nBass' }, { text: 'Orba \x85 Bass' }])
    assert.equal(bassNameCheck(bass, p), 'unsure', JSON.stringify(bass));
  assert.equal(bassNameCheck({ text: 'Orba 2 Bass' }, p), 'other');
  // a name of the sound that is not plain or has an '&' (a stored or hand-made record; a plan refuses them: S1)
  const other = B('Orba 2 Bass');
  for (const sound of [soundOf('Caf\u00e9 Bass'), soundOf('Rock &amp; Roll'), soundOf('Rock & Roll'), soundOf('Caf&#233; Bass'), soundOf('Deep\tSub'), soundOf('Deep\u00a0Sub'),
    soundOf('Deep Sub', ['TESTSND', 'Sub\u00e9']), soundOf('Deep Sub', ['A &amp; B']), { title: 'Deep Sub', stem: 'TESTS\u00c9', soundNames: ['Deep Sub'] }])
    assert.equal(bassNameCheck(other, sound), 'unsure', JSON.stringify(sound));
  // plain names stay 'other'
  assert.deepEqual([soundOf('Deep Sub'), soundOf('Rock and Roll'), soundOf('A "quoted" name'), soundOf('Deep Sub', ['TESTSND', 'Sub'])].map(x => bassNameCheck(other, x)), ['other', 'other', 'other', 'other']);
  // 'this' and 'empty' come first, whatever the names hold
  assert.equal(bassNameCheck(B('Caf\u00e9 Bass'), soundOf('Caf\u00e9 Bass')), 'this');
  assert.equal(bassNameCheck(B('Rock & Roll'), soundOf('Rock &amp; Roll')), 'this');
  assert.equal(bassNameCheck({ raw: [0], text: '' }, soundOf('Caf\u00e9')), 'empty');
  // bassIsAnother: only 'other' says yes; a record whose soundNames is empty or not an array never does (N4)
  assert.equal(bassIsAnother(other, soundOf('Deep Sub')), true);
  assert.equal(bassIsAnother(other, soundOf('Deep Sub', [])), false);
  assert.equal(bassIsAnother(other, { title: 'Deep Sub', stem: 'TESTSND', soundNames: 'TESTSND' }), false);
  assert.equal(bassIsAnother(other, soundOf('Caf\u00e9 Bass')), false);
  assert.equal(bassNamesSound(other, soundOf('Caf\u00e9 Bass')), true);
});

test('P4a-S5 (hardening round 4) a Bass name read counts only when its step gives back what getBassName answered in it: a kept answer at step 9 (the read not run), no answer, a copy or a made-up answer stop the remove as internal (noResult) before anything more is sent', async () => {
  // step 9 given step 2's answer without running the read, while the Orba's Bass became this sound
  const a = rmOrba();
  let kept = null, at9 = -1;
  const ao = await removeWith(a, async (label, fn) => {
    if (label === 'read the Bass name') { kept = await fn(); return kept; }
    if (label === 'read the Bass name again') { a.regs.bassName = 'TESTSND'; at9 = a.requests.length; return kept; }
    return fn();
  });
  assert.equal(ao.error, null, ao.error?.message);
  assert.deepEqual([ao.r.refused, ao.r.refusedWhy?.key, ao.r.refusedWhy?.reason, ao.r.pass], [true, 'internal', 'noResult', false]);
  assert.equal(ao.r.refusedWhy.text, 'The app stopped the remove: something in it was not as expected. Nothing more was removed.');
  assert.deepEqual([bassReads(a), a.requests.length, deletesOf(a), ao.r.deleted, ao.r.deletedUncounted, ao.r.bassNames], [1, at9, [], [], [], ['Orba 2 Bass']], 'the Bass read once (step 2); nothing sent from step 9 on');
  // step 2 given nothing, the read never run: internal (noResult), not bassUnread, nothing sent from there on
  const b = rmOrba();
  let at2 = -1;
  const bo = await removeWith(b, async (label, fn) => { if (label === 'read the Bass name') { at2 = b.requests.length; return undefined; } return fn(); });
  assert.deepEqual([bo.error, bo.r.refusedWhy?.key, bo.r.refusedWhy?.reason, bassReads(b), b.requests.length], [null, 'internal', 'noResult', 0, at2]);
  // a copy of the answer (the read ran), and a made-up answer naming another sound (the read ran; the Bass is this sound)
  const c = rmOrba();
  const co = await removeWith(c, async (label, fn) => { const v = await fn(); return label.startsWith('read the Bass name') ? { ...v } : v; });
  assert.deepEqual([co.r.refusedWhy?.key, co.r.refusedWhy?.reason, bassReads(c), deletesOf(c)], ['internal', 'noResult', 1, []]);
  const d = rmOrba({ bass: 'TESTSND' });
  const dO = await removeWith(d, async (label, fn) => (label === 'read the Bass name' ? (await fn(), { raw: [...ascii('Orba 2 Bass'), 0], text: 'Orba 2 Bass' }) : fn()));
  assert.deepEqual([dO.r.refusedWhy?.key, dO.r.refusedWhy?.reason, bassReads(d), deletesOf(d)], ['internal', 'noResult', 1, []]);
  // the stepper that runs each step once and gives back its answer: the reads count
  const e = rmOrba();
  const eo = await removeWith(e, (label, fn) => fn());
  assert.deepEqual([eo.r.pass, bassReads(e), eo.r.bassNames], [true, 2, ['Orba 2 Bass', 'Orba 2 Bass']]);
});

test('P4a-S5 (hardening round 4) every fn handed to the stepper is one-shot: a delete kept and run from a timer after its step, a second call, a call after its step threw, a call from a later step: refused before anything is sent (kind internal, not refused); the remove stops as internal (oneShot, or noResult when the step gave back no proof)', async () => {
  // the stepper keeps the delete's fn, gives back a made-up answer, and runs the fn from a timer later
  const a = rmOrba();
  let keptDelete = null;
  const ao = await removeWith(a, async (label, fn) => { if (label === `delete ${PRESET}`) { keptDelete = fn; return { deleted: true }; } return fn(); });
  assert.equal(ao.error, null, ao.error?.message);
  assert.deepEqual([ao.r.refusedWhy?.key, ao.r.refusedWhy?.reason, ao.r.deleted, ao.r.deletedUncounted], ['internal', 'noResult', [], []]);
  const sent = a.requests.length;
  const late = await new Promise(res => setTimeout(() => res(caught(() => keptDelete())), 20));
  assert.deepEqual([late?.kind, late?.reason], ['internal', 'oneShot']);
  assert.match(late.message, /^internal: the work of the step "delete TESTSND_fedcba9876543210fedcba9876543210\.artipreset" was called a second time or after its step ended; nothing was sent$/);
  await new Promise(res => setTimeout(res, 20));
  assert.deepEqual([a.requests.length, deletesOf(a)], [sent, []], 'no DeleteFile frame is ever sent');
  assert.ok(a.fs.get('/Presets/Bass', PRESET), 'the settings file is still there');
  // the delete's fn run but not waited for, the step giving back nothing: the call is waited for, so the delete it
  // made is recorded (deletedUncounted), and the remove stops there (noResult)
  const b = rmOrba();
  const bo = await removeWith(b, (label, fn) => { if (label === `delete ${PRESET}`) { fn(); return undefined; } return fn(); });
  assert.deepEqual([bo.r.refusedWhy?.key, bo.r.refusedWhy?.reason, bo.r.deleted, bo.r.deletedUncounted, deletesOf(b)], ['internal', 'noResult', [], [RM_PRESET_PATH], [RM_PRESET_PATH]]);
  // a second call swallowed by the stepper, which gives back the first answer: the second call sent nothing, and the
  // remove stops (oneShot); the first delete is recorded as not proved
  const c = rmOrba();
  let second = null;
  const co = await removeWith(c, async (label, fn) => { const v = await fn(); if (label === `delete ${PRESET}`) { try { await fn(); } catch (x) { second = x; } } return v; });
  assert.deepEqual([second?.kind, second?.reason], ['internal', 'oneShot']);
  assert.deepEqual([co.error, co.r.refusedWhy?.key, co.r.refusedWhy?.reason, co.r.refusedWhy?.file, co.r.deleted, co.r.deletedUncounted, deletesOf(c)], [null, 'internal', 'oneShot', RM_PRESET_PATH, [], [RM_PRESET_PATH], [RM_PRESET_PATH]]);
  assert.deepEqual([c.requests.filter(p => listOf(p) === '/Presets/Bass').length, opensOf(c, '/Presets/Bass', PRESET)], [4, 2]);
  // a listing step that calls its fn twice: the second call throws in the stepper; the remove stops (oneShot), with
  // nothing sent after the first listing
  const d = rmOrba();
  let atList = -1;
  const dO = await removeWith(d, async (label, fn) => { if (label === 'list /Presets/Bass') { const v = await fn(); atList = d.requests.length; fn(); return v; } return fn(); });
  assert.deepEqual([dO.error, dO.r.refused, dO.r.refusedWhy?.key, dO.r.refusedWhy?.reason, d.requests.length, opensOf(d, '/Presets/Bass', PRESET)], [null, true, 'internal', 'oneShot', atList, 0]);
  assert.match(dO.r.refusedWhy.detail, /the step "list \/Presets\/Bass" was called a second time/);
  // the Bass read twice in its step: oneShot, not bassUnread (the error is not a read that failed)
  const e = rmOrba();
  const eo = await removeWith(e, async (label, fn) => { if (label === 'read the Bass name') { await fn(); return fn(); } return fn(); });
  assert.deepEqual([eo.error, eo.r.refusedWhy?.key, eo.r.refusedWhy?.reason, bassReads(e), eo.r.bassNames], [null, 'internal', 'oneShot', 1, undefined]);
  // a fn kept from a step that threw, called later: sends nothing
  const f = rmOrba();
  let keptGuards = null;
  const fo = await removeWith(f, async (label, fn) => { if (label === 'read the factory list and version') { keptGuards = fn; throw new Error('the stepper broke'); } return fn(); });
  assert.equal(fo.r.refusedWhy?.key, 'guards');
  const sentF = f.requests.length;
  const lateF = caught(() => keptGuards());
  assert.deepEqual([lateF?.kind, lateF?.reason, f.requests.length], ['internal', 'oneShot', sentF]);
  // the fn of step 3 called again from step 4: refused there; the remove stops at the end of step 4 (oneShot). The
  // checkers' review of round 4 (S5-ONCE-IGNORES-BROKEN): step 4's own fn, called after that, is refused too, so
  // /Presets is never listed (the round-4 first pass let it list /Presets; made stricter)
  const g = rmOrba();
  let keptList = null, stray = null;
  const gO = await removeWith(g, async (label, fn) => {
    if (label === 'list /Presets/Bass' && !keptList) { keptList = fn; return fn(); }
    if (label === 'list /Presets') { stray = caught(() => keptList()); }
    return fn();
  });
  assert.deepEqual([stray?.kind, stray?.reason], ['internal', 'oneShot']);
  assert.deepEqual([gO.error, gO.r.refusedWhy?.key, gO.r.refusedWhy?.reason], [null, 'internal', 'oneShot']);
  assert.deepEqual(g.requests.map(listOf).filter(Boolean), ['/Presets/Bass'], 'nothing listed after step 3\'s listing');
});

test('P4a-S6 (hardening round 4) steps 4, 6 and 7 also look for the bare 32-hex ids (as read and decoded, any case): the settings file\'s (its file name\'s, its PresetEntry uuid, also UUID=) and the pool folder\'s (reason bareId); a uuid that is not 32 hex digits is notMine', async () => {
  const UUID = 'abcdef0123456789abcdef0123456789';            // the PresetEntry uuid, not the file name's id
  const FILE_HEX = 'fedcba9876543210fedcba9876543210', POOL_HEX = '0123456789abcdef0123456789abcdef';
  const xml = presetXml({ uuid: UUID });
  const p = rmPlan(xml);
  assert.equal(p.uuid, UUID);
  assert.equal(rmPlan().uuid, FILE_HEX);
  assert.equal(rmPlan(presetXml({ uuid: UUID.toUpperCase() })).uuid, UUID, 'kept in lower case');
  const upper = ascii(text(xml).replace(' uuid="', ' UUID="'));
  assert.equal(rmPlan(upper).uuid, UUID, 'UUID= read too');
  assert.equal(rmPlan(ascii(text(xml).replace(` uuid="${UUID}"`, ''))).uuid, null, 'no uuid');
  for (const bad of ['xyz', UUID.slice(1), `${UUID}0`, '', `${UUID.slice(2)}-0`, `g${UUID.slice(1)}`]) {
    const e = caught(() => rmPlan(presetXml({ uuid: bad })));
    assert.equal(e?.key, 'notMine', bad);
    assert.match(e.message, /PresetEntry uuid ".*" is not 32 hex digits/, bad);
  }
  const forms = h => [h, h.toUpperCase(), `&#${h.charCodeAt(0)};${h.slice(1)}`, `${h.slice(0, 16)}&#x${h.charCodeAt(16).toString(16)};${h.slice(17)}`];
  const go = async (plant, preset = xml, plan = p) => { const t = rmOrba({ preset }); plant(t); return remove(t, { plan }); };
  // step 4: another settings file
  const other = 'Other_abcdefabcdefabcdefabcdefabcdef12.artipreset';
  const pxml = body => ascii(`<?xml version="1.0"?>\r\n<PresetEntry name="Other" mode="Lead">${body}</PresetEntry>\r\n`);
  for (const h of [FILE_HEX, UUID, POOL_HEX]) for (const v of forms(h)) {
    const o = await go(t => t.fs.addFile('/Presets/Lead', other, pxml(`<x a="Old_${v}"/>`)));
    refusedNothingSent(o, 'otherUses');
    assert.deepEqual([o.r.refusedWhy.file, o.r.refusedWhy.reason], [`/Presets/Lead/${other}`, 'bareId'], v);
  }
  // step 6: a song naming only a bare id
  const song = 'Mine_99999999999999999999999999999999.artisong';
  const sxml = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n${body}\r\n</SongEntry>\r\n`);
  for (const h of [FILE_HEX, UUID, POOL_HEX]) for (const v of forms(h)) {
    const o = await go(t => t.fs.addFile('/Songs', song, sxml(`<PresetRef name="Other" uuid="${v}"/>`)));
    refusedNothingSent(o, 'songUses');
    assert.deepEqual([o.r.refusedWhy.file, o.r.refusedWhy.reason], [`/Songs/${song}`, 'bareId'], v);
  }
  // step 7: the saved state
  const state = body => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  ${body}\r\n</TemariState>\r\n`);
  for (const h of [FILE_HEX, UUID, POOL_HEX]) for (const body of [`<X a="${h.toUpperCase()}"/>`, `<X>${h}</X>`, `<X a="Presets/Bass/Old_${h}"/>`]) {
    const o = await go(t => t.fs.addFile('/', 'PersistentState.xml', state(body)));
    refusedNothingSent(o, 'stateUses');
    assert.deepEqual([o.r.refusedWhy.file, o.r.refusedWhy.reason], ['/PersistentState.xml', 'bareId'], body);
  }
  // a bare id is looked for in every reading too (as steps 4, 6 and 7 look for the names): split by a comment, with an
  // overlong UTF-8 '5' (C0 B5, JUCE's reading), with a lone 80 byte inside it (the reading that leaves it out), a digit
  // written as a reference with leading zeros. (Found by the round-3 mutations run again in round 4: those rows of the
  // P4a-R4 checkers P1 test split the name at its '_', where the bare id still stands whole.)
  const inside = h => {
    const k = h.indexOf('5');
    return [[`${h.slice(0, 10)}<!---->${h.slice(10)}`, 'a comment inside the id'], [`${h.slice(0, k)}\u{C0}\u{B5}${h.slice(k + 1)}`, 'an overlong 5 (C0 B5)'],
      [`${h.slice(0, 10)}\u{80}${h.slice(10)}`, 'a lone 80 byte inside the id'], [`${h.slice(0, 10)}&#0000${h.charCodeAt(10)};${h.slice(11)}`, 'a reference with leading zeros']];
  };
  const where = [
    ['/Presets/Lead', other, 'otherUses', v => pxml(`<x>Old_${v}</x>`)],
    ['/Songs', song, 'songUses', v => sxml(`<Note>Old_${v}</Note>`)],
    ['/', 'PersistentState.xml', 'stateUses', v => state(`<X>Old_${v}</X>`)],
  ];
  for (const [dir, name, uses, wrap] of where) for (const h of [FILE_HEX, UUID, POOL_HEX]) for (const [v, why] of inside(h)) {
    const o = await go(t => t.fs.addFile(dir, name, wrap(v)));
    refusedNothingSent(o, uses);
    assert.deepEqual([o.r.refusedWhy.file, o.r.refusedWhy.reason], [joinPath(dir, name), 'bareId'], `${dir} ${h}: ${why}`);
  }
  // the uuid given as UUID= is looked for too
  const ou = await go(t => t.fs.addFile('/Songs', song, sxml(`<PresetRef name="Other" uuid="${UUID}"/>`)), upper, rmPlan(upper));
  assert.deepEqual([ou.r.refusedWhy?.key, ou.r.refusedWhy?.reason], ['songUses', 'bareId']);
  // another id, or one cut short: not this sound, the remove goes through
  for (const v of ['abcdef0123456789abcdef012345678f', FILE_HEX.slice(0, 31), `${POOL_HEX.slice(0, 16)}-${POOL_HEX.slice(16)}`]) {
    const o = await go(t => t.fs.addFile('/Songs', song, sxml(`<PresetRef name="Other" uuid="${v}"/>`)));
    assert.equal(o.r.pass, true, `${v}: ${o.r.refusedWhy?.key}`);
  }
});

test('P4a-S7 (hardening round 4) a listing that holds the settings file\'s name (steps 3 and 4), the pool folder\'s or a sound file\'s name (step 5) more than once, in any case, refuses: presetDiffers / extraFile (reason caseTwin); nothing is deleted', async () => {
  const wav = WAVS[1][0];
  // add entries to the listing of one folder, at the n-th step with that label
  const twin = (dir, extra, nth = 1) => {
    let n = 0;
    return (label, s) => {
      if (label !== `list ${dir}` || ++n !== nth) return;
      const real = s.listDirectory.bind(s);
      let done = false;
      s.listDirectory = async x => { const v = await real(x); if (x !== dir || done) return v; done = true; return [...v, ...extra(v)]; };
    };
  };
  const like = (v, name, as) => ({ ...v.find(e => e.name === name), name: as });
  for (const [why, onStep, key, file] of [
    ['step 3: the settings file in another case', twin('/Presets/Bass', v => [like(v, PRESET, PRESET.replace('TESTSND', 'testsnd'))]), 'presetDiffers', RM_PRESET_PATH],
    ['step 3: the settings file twice', twin('/Presets/Bass', v => [like(v, PRESET, PRESET)]), 'presetDiffers', RM_PRESET_PATH],
    ['step 4: the settings file in another case', twin('/Presets/Bass', v => [like(v, PRESET, PRESET.toUpperCase())], 2), 'presetDiffers', RM_PRESET_PATH],
    ['step 4: the settings file twice', twin('/Presets/Bass', v => [like(v, PRESET, PRESET)], 2), 'presetDiffers', RM_PRESET_PATH],
    ['step 5: the pool folder in another case', twin(USER_POOLS, v => [like(v, POOL, POOL.toUpperCase())]), 'extraFile', RM_POOL_DIR],
    ['step 5: the pool folder twice', twin(USER_POOLS, v => [like(v, POOL, POOL)]), 'extraFile', RM_POOL_DIR],
    ['step 5: a sound file in another case', twin(RM_POOL_DIR, v => [like(v, wav, wav.toUpperCase())]), 'extraFile', joinPath(RM_POOL_DIR, wav)],
    ['step 5: a sound file twice', twin(RM_POOL_DIR, v => [like(v, wav, wav)]), 'extraFile', joinPath(RM_POOL_DIR, wav)],
  ]) {
    const t = rmOrba();
    const o = await removeH(t, { onStep });
    refusedNothingSent(o, key);
    assert.deepEqual([o.r.refusedWhy.reason, o.r.refusedWhy.file, deletesOf(t)], ['caseTwin', file, []], why);
  }
  // one entry in another case and none in the plan's case: the round-3 refusal stays (no reason)
  const t = rmOrba();
  const o = await removeH(t, { onStep: (label, s) => {
    if (label !== 'list /Presets/Bass') return;
    const real = s.listDirectory.bind(s);
    s.listDirectory = async x => (await real(x)).map(e => (x === '/Presets/Bass' && e.name === PRESET ? { ...e, name: PRESET.toUpperCase() } : e));
  } });
  refusedNothingSent(o, 'presetDiffers');
  assert.equal(o.r.refusedWhy.reason, undefined);
  // the plain listing: the remove goes through
  assert.equal((await removeH(rmOrba())).r.pass, true);
});

// ---- P4a hardening round 4, the checkers' review (2026-12-06): the root PresetEntry, step 4's skip, the one-shot flag,
// the Bass answer as it came, blank SoundPreset names, linear reads. Each test below fails on a copy of the code with
// its item taken back out (mut-p4ah4 in the build notes, rows S6r-*, S7-SkipAnyCase, S7-SkipWhenAbsent, S5-*, N4-*,
// Lin-*).
test('P4a-S6 (hardening round 4, checkers S6-uuid-after-gt and S6-UUID-FROM-DECOY) the PresetEntry the plan reads must be the strict reader\'s root with the same attributes: a ">" in one of its values (also after its name and mode) or a PresetEntry tag in the XML declaration is notMine, nothing sent; the uuid is the root\'s, also in the real attribute order, and a song or the saved state naming only it refuses (bareId)', async () => {
  const U = 'abcdef0123456789abcdef0123456789';
  const base = text(presetXml({ uuid: U }));
  const ENTRY_RE = /<PresetEntry [\s\S]*?factory="0">/;
  const withEntry = tag => { assert.match(base, ENTRY_RE); return ascii(base.replace(ENTRY_RE, tag)); };
  // the real DeepSubE1's attribute order: name, description, tagList, uuid, readOnly, mode, artist, factory
  const realOrder = withEntry(`<PresetEntry name="TESTSND" description="User sound"\r\n             tagList="#custom" uuid="${U}" readOnly="0"\r\n             mode="Bass" artist="Artiphon" factory="0">`);
  const p = rmPlan(realOrder);
  assert.deepEqual([p.title, p.uuid, p.wavs.map(w => w.name)], ['TESTSND', U, BY_SIZE]);
  const song = 'Mine_99999999999999999999999999999999.artisong';
  const go = async plant => { const t = rmOrba({ preset: realOrder }); plant(t); return remove(t, { plan: p }); };
  const os = await go(t => t.fs.addFile('/Songs', song, ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<SongEntry name="Mine">\r\n<PresetRef name="Other" uuid="${U}"/>\r\n</SongEntry>\r\n`)));
  refusedNothingSent(os, 'songUses');
  assert.deepEqual([os.r.refusedWhy.file, os.r.refusedWhy.reason], [`/Songs/${song}`, 'bareId']);
  const ost = await go(t => t.fs.addFile('/', 'PersistentState.xml', ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" usbMode="0">\r\n  <X a="${U}"/>\r\n</TemariState>\r\n`)));
  refusedNothingSent(ost, 'stateUses');
  assert.equal(ost.r.refusedWhy.reason, 'bareId');
  assert.equal((await go(() => {})).r.pass, true, 'nothing names it: removed');
  // the checkers' files: a '>' in a value after the name and the mode (S6-uuid-after-gt: description; S6-UUID-FROM-DECOY
  // (b): tagList), and a PresetEntry with the same name and mode in the XML declaration (S6-UUID-FROM-DECOY (a)). Each
  // is notMine (plan.uuid would have been null and the song above not found); a plan made by hand with these bytes is
  // refused at step 0, before anything is sent.
  const good = rmPlan();
  for (const [why, bytes] of [
    ['a > in the description after name and mode', withEntry(`<PresetEntry name="TESTSND" mode="Bass" description="sub > kick" tagList="#custom" uuid="${U}" readOnly="0" artist="Artiphon" factory="0">`)],
    ['a > in the tagList after name and mode', withEntry(`<PresetEntry name="TESTSND" mode="Bass" tagList="a>b" uuid="${U}" readOnly="0" artist="Artiphon" factory="0">`)],
    ['a > right after the mode, in the uuid\'s place', withEntry(`<PresetEntry name="TESTSND" mode="Bass" x=">" uuid="${U}" readOnly="0" artist="Artiphon" factory="0">`)],
    ['a PresetEntry with the same name and mode in the XML declaration', ascii(base.replace('<?xml version="1.0" encoding="UTF-8"?>', `<?xml version="1.0" x="<PresetEntry name='TESTSND' mode='Bass'>" encoding="UTF-8"?>`))],
    ['the same, its attributes in the root\'s order and quotes', ascii(base.replace('<?xml version="1.0" encoding="UTF-8"?>', `<?xml version="1.0" x='<PresetEntry name="TESTSND" description="test" tagList="#custom" readOnly="0" mode="Bass" artist="Artiphon" factory="0">' encoding="UTF-8"?>`))],
  ]) {
    const e = caught(() => rmPlan(bytes));
    assert.equal(e?.key, 'notMine', `${why}: ${e?.message}`);
    assert.match(e.message, /PresetEntry does not read the same with the strict reader \(a > in one of its values, or a PresetEntry tag before the root\)$/, why);
    const t = rmOrba({ preset: bytes });
    const o = await remove(t, { plan: { ...good, preset: { ...good.preset, bytes, size: bytes.length }, uuid: null } });
    assert.deepEqual([o.error, o.r.refusedWhy?.key, o.labels, t.requests.length], [null, 'notMine', [], 0], why);
  }
  // a '>' in a value before the mode stays notMine as before (the mode is not read), and a uuid as written must be 32
  // hex digits, also when given as UUID= or with an entity the strict reader would decode
  assert.match(caught(() => rmPlan(withEntry(`<PresetEntry name="TESTSND" description="sub > kick" tagList="#custom" uuid="${U}" readOnly="0" mode="Bass" artist="Artiphon" factory="0">`))).message, /is for "undefined", not a part this app makes sounds for/);
  for (const [why, bytes] of [['UUID="xyz"', ascii(base.replace(`uuid="${U}"`, 'UUID="xyz"'))], ['an entity in the uuid', ascii(base.replace(`uuid="${U}"`, `uuid="&#97;${U.slice(1)}"`))], ['UUID= with an entity', ascii(base.replace(`uuid="${U}"`, `UUID="&#x61;${U.slice(1)}"`))]]) {
    const e = caught(() => rmPlan(bytes));
    assert.equal(e?.key, 'notMine', why);
    assert.match(e.message, /PresetEntry uuid ".*" is not 32 hex digits/, why);
  }
});

test('P4a-S7 (hardening round 4, checkers S7-EQ-SKIPANYCASE-NOT-EQUIVALENT and STEP4-EXACT-SKIP-WHEN-ABSENT) step 4 skips the settings file only by its exact name and only when step 3 found it: a step-4 listing of /Presets/Bass that holds the name only in another case, or the exact name when step 3 did not see it, is read as another settings file and refuses (otherUses); nothing is deleted', async () => {
  // the listing of /Presets/Bass at its n-th step, changed once
  const listingAt = (nth, change) => {
    let n = 0;
    return (label, s) => {
      if (label !== 'list /Presets/Bass' || ++n !== nth) return;
      const real = s.listDirectory.bind(s);
      let done = false;
      s.listDirectory = async x => { const v = await real(x); if (x !== '/Presets/Bass' || done) return v; done = true; return change(v); };
    };
  };
  const hide = v => v.filter(e => e.name !== PRESET);
  const upper = v => v.map(e => (e.name === PRESET ? { ...e, name: PRESET.toUpperCase() } : e));
  const both = (a, b) => (label, s) => { a(label, s); b(label, s); };
  for (const [why, onStep, file] of [
    ['step 4 sees the settings file only in another case (step 3 found it)', listingAt(2, upper), `/Presets/Bass/${PRESET.toUpperCase()}`],
    ['step 3 does not see it, step 4 sees it in another case', both(listingAt(1, hide), listingAt(2, upper)), `/Presets/Bass/${PRESET.toUpperCase()}`],
    ['step 3 does not see it, step 4 sees it by its exact name', listingAt(1, hide), RM_PRESET_PATH],
  ]) {
    const t = rmOrba();
    const o = await removeH(t, { onStep });
    refusedNothingSent(o, 'otherUses');
    assert.deepEqual([o.r.refusedWhy.file, deletesOf(t)], [file, []], why);
    assert.ok(t.fs.get('/Presets/Bass', PRESET) && t.fs.get(RM_POOL_DIR, WAVS[0][0]), why);
  }
  // the control: step 3 and step 4 both do not see it (gone already): only the sound files are removed
  const t = rmOrba();
  const o = await removeH(t, { onStep: both(listingAt(1, hide), listingAt(2, hide)) });
  assert.deepEqual([o.r.pass, o.r.presetGone, deletesOf(t)], [true, 'already', BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))]);
});

test('P4a-S5 (hardening round 4, checkers S5-ONCE-IGNORES-BROKEN and S5-one-shot-windows) once a step\'s work was called when it may not be, no fn runs any more: a stale call made inside a later step refuses that step\'s own fn too (no DeleteFile), and one made between two steps stops the remove before the next step reaches the stepper', async () => {
  // (a) step 9's fn kept and called inside step 10 before step 10's own fn
  const a = rmOrba();
  let kept9 = null, stale = null;
  const ao = await removeWith(a, async (label, fn) => {
    if (label === 'read the Bass name again') { kept9 = fn; return fn(); }
    if (label === `delete ${PRESET}`) { try { await kept9(); } catch (x) { stale = x; } return fn(); }
    return fn();
  });
  assert.deepEqual([stale?.kind, stale?.reason], ['internal', 'oneShot']);
  assert.deepEqual([ao.error, ao.r.refusedWhy?.key, ao.r.refusedWhy?.reason, ao.r.refusedWhy?.file, ao.r.deleted, ao.r.deletedUncounted, deletesOf(a)], [null, 'internal', 'oneShot', RM_PRESET_PATH, [], [], []]);
  assert.equal(bassReads(a), 2, 'the stale call read nothing');
  assert.ok(a.fs.get('/Presets/Bass', PRESET), 'the settings file is still there');
  assert.deepEqual(ao.r.left, [RM_PRESET_PATH, ...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))]);
  // (b) a call between two steps: the remove calls isFactoryFile between step 8 (counters) and step 9 (the Bass again);
  // a stale call made there stops the remove before step 9 reaches the stepper
  const b = rmOrba();
  const s = new FileSession(b, { removeOnly: true, timeoutMs: 60 });
  const labels = [];
  let keptCounters = null, between = null;
  const isFactory = s.isFactoryFile.bind(s);
  s.isFactoryFile = (dir, name) => { if (dir === RM_POOL_DIR && keptCounters && !between) between = caught(() => keptCounters()) ?? 'no error'; return isFactory(dir, name); };
  const r = {};
  let error = null;
  try {
    await removeUserPreset(s, rmPlan(), { r, expectedVersion: MOCK_CONTENT_VERSION, step: async (label, fn) => { labels.push(label); if (label === 'counters before') keptCounters = fn; return fn(); } });
  } catch (e) { error = e; }
  assert.deepEqual([between?.kind, between?.reason], ['internal', 'oneShot']);
  assert.deepEqual([error, r.refusedWhy?.key, r.refusedWhy?.reason, deletesOf(b), bassReads(b)], [null, 'internal', 'oneShot', [], 1]);
  assert.equal(labels.at(-1), 'counters before', 'step 9 never reached the stepper');
});

test('P4a-S5 (hardening round 4, checkers S5-bass-proof-identity-only) the Bass name counts as getBassName gave it in its step: a stepper that gives back the same answer with its text and bytes, or its bytes alone, changed changes nothing (steps 2 and 9)', async () => {
  const rewrite = v => { v.text = 'Orba 2 Bass'; v.raw = [...ascii('Orba 2 Bass'), 0]; return v; };
  // step 2: the Bass is this sound; the stepper changes the answer to another sound's name
  const a = rmOrba({ bass: 'TESTSND' });
  const ao = await removeWith(a, async (label, fn) => (label === 'read the Bass name' ? rewrite(await fn()) : fn()));
  assert.deepEqual([ao.error, ao.r.refusedWhy?.key, ao.r.bassNames, deletesOf(a)], [null, 'bassIsThis', ['TESTSND'], []]);
  // the bytes changed in place (the same raw object) and the text with them
  const b = rmOrba({ bass: 'TESTSND' });
  let inPlace = false;
  const bo = await removeWith(b, async (label, fn) => {
    const v = await fn();
    if (label === 'read the Bass name') { ascii('Orba 2 Bass').forEach((c, i) => { v.raw[i] = c; }); v.text = 'Orba 2 Bass'; inPlace = v.raw[0] === 0x4f; }
    return v;
  });
  assert.ok(inPlace, 'the bytes were changed in place');
  assert.deepEqual([bo.r.refusedWhy?.key, bo.r.bassNames, deletesOf(b)], ['bassIsThis', ['TESTSND'], []]);
  // the bytes alone decide: a tab before the name (the text, trimmed, is plain; the bytes are not, so unsure). A
  // stepper that overwrites the tab in place after the step changes nothing; with a space there the sound is removed.
  // (Found by the mutation run of the checkers' review: in the row above the text alone says this sound.)
  const tabbed = rmOrba({ bass: '\tOrba 2 Bass' });
  let tabGone = false;
  const tbo = await removeWith(tabbed, async (label, fn) => {
    const v = await fn();
    if (label === 'read the Bass name') { v.raw[0] = 0x20; tabGone = v.raw[0] === 0x20; }
    return v;
  });
  assert.ok(tabGone, 'the tab was overwritten in place');
  assert.deepEqual([tbo.error, tbo.r.refusedWhy?.key, tbo.r.bassNames, deletesOf(tabbed)], [null, 'bassUnsure', ['Orba 2 Bass'], []]);
  refusedNothingSent(await remove(rmOrba({ bass: '\tOrba 2 Bass' })), 'bassUnsure');
  assert.equal((await remove(rmOrba({ bass: ' Orba 2 Bass' }))).r.pass, true, 'a space there: another sound');
  // step 9: the Bass became this sound just before it; the stepper rewrites the answer
  const c = rmOrba();
  const co = await removeWith(c, async (label, fn) => {
    if (label !== 'read the Bass name again') return fn();
    c.regs.bassName = 'TESTSND';
    return rewrite(await fn());
  });
  assert.deepEqual([co.error, co.r.refusedWhy?.key, co.r.bassNames, deletesOf(c)], [null, 'bassChanged', ['Orba 2 Bass', 'TESTSND'], []]);
});

test('P4a-N4 (hardening round 4, checkers N4-blank-soundNames) bassIsAnother is false when no SoundPreset name is a name: blank entries are no name', () => {
  const other = { raw: [...ascii('Beta Sub'), 0], text: 'Beta Sub' };
  for (const names of [[''], [' '], ['', '  '], ['\t']]) {
    assert.equal(bassIsAnother(other, { title: 'Alpha Bass', stem: 'TESTSND', soundNames: names }), false, JSON.stringify(names));
  }
  assert.equal(bassIsAnother(other, { title: 'Alpha Bass', stem: 'TESTSND', soundNames: ['', 'Gamma Set'] }), true, 'one real name is enough');
  assert.equal(bassIsAnother(other, soundOf('Deep Sub', ['TESTSND'])), true);
});

test('P4a-S1 (hardening round 4, checkers PLAINWHY-QUADRATIC) planUserPresetRemove reads a settings file of up to 256 KiB in linear time: many "<" that never close, many "<PresetEntry" or "<SampledSound" with no ">" are refused at once (notMine); a "<SampledSound" that is not one whole tag is notMine', () => {
  const fill = (pat, head, n) => { let s = head; while (s.length < n) s += pat; return ascii(s.slice(0, n)); };
  const decl = '<?xml version="1.0" encoding="UTF-8"?>\r\n';
  for (const [why, bytes, msg] of [
    ['128 KiB of "<"', fill('<', '', 128 * 1024), /is not XML/],
    ['256 KiB of "<PresetEntry "', fill('<PresetEntry ', decl, 256 * 1024 - 64), /has no PresetEntry/],
    ['256 KiB of "<SampledSound "', fill('<SampledSound ', `${decl}<PresetEntry name="TESTSND" mode="Bass">`, 256 * 1024 - 64), /a sound file entry is not one whole tag/],
  ]) {
    const t0 = performance.now();
    const e = caught(() => rmPlan(bytes));
    const ms = performance.now() - t0;
    assert.equal(e?.key, 'notMine', `${why}: ${e?.message}`);
    assert.match(e.message, msg, why);
    assert.ok(ms < 2500, `${why}: ${ms.toFixed(0)} ms`);
  }
  // a '<SampledSound' that does not close before the next '<' (in the body), or never closes (in the XML declaration,
  // which the strict reader skips), is notMine
  const base = text(presetXml());
  for (const [why, bytes] of [
    ['a "<" inside a sound file entry', ascii(base.replace('<SampledSound sampleIndex="1"', '<SampledSound < sampleIndex="1"'))],
    ['a sound file entry in the declaration that never closes', ascii(base.replace('<?xml version="1.0" encoding="UTF-8"?>', `<?xml version="1.0" encoding="UTF-8" x='<SampledSound a=1'?>`))],
  ]) {
    const e = caught(() => rmPlan(bytes));
    assert.equal(e?.key, 'notMine', `${why}: ${e?.message}`);
    assert.match(e.message, /a sound file entry is not one whole tag$/, why);
  }
  // the files the app writes still plan
  assert.equal(rmPlan().wavs.length, 3);
});

// ---- P4b1 (2026-12-06): the read-only pre-check (checkOnly), holdIfPresetGone and the unXml export ---------------------
// removeUserPreset's checkOnly runs checks 1-9 in a read-only session and returns before any delete (SPEC 6.7 step 2);
// holdIfPresetGone holds a first-remove run back when the settings file is not on the Orba. Test names start "P4b1-"
// (not "P4a"), so the earlier mutation sets keep their counts.
const DELETE_FRAME = MockTransport.match(SET, 0x09, 0x0003);
const deleteFrames = t => t.requests.filter(DELETE_FRAME).length;
async function removeP4b1(t, { plan = rmPlan(), expectedVersion = MOCK_CONTENT_VERSION, session = null, readOnly = false, ...opts } = {}) {
  const steps = [];
  const step = async (label, fn, o = {}) => { steps.push({ label, guard: o.guard === true }); return fn(); };
  const s = session ?? new FileSession(t, readOnly ? { readOnly: true, timeoutMs: 60 } : { removeOnly: true, timeoutMs: 60 });
  const r = {};
  let error = null;
  try { await removeUserPreset(s, plan, { step, r, expectedVersion, ...opts }); } catch (e) { error = e; }
  return { r, s, error, steps, labels: steps.map(x => x.label) };
}
const checkOnlyRun = (t, o = {}) => removeP4b1(t, { readOnly: true, checkOnly: true, ...o });
const ALL_PATHS = [RM_PRESET_PATH, ...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))];
const ALL_BYTES = presetXml().length + WAVS.reduce((k, [n]) => k + SAMPLES[n].length, 0);

test('P4b1-I1 checkOnly: checks 1-9 in a read-only session, then it returns what would be deleted in delete order; no delete step, no DeleteFile', async () => {
  const t = rmOrba();
  const o = await checkOnlyRun(t);
  assert.equal(o.error, null, o.error?.message);
  assert.equal(o.r.refused, false, JSON.stringify(o.r.refusedWhy));
  assert.deepEqual([o.r.pass, o.r.checkedOnly, o.r.heldBack, o.r.partly], [true, true, false, false]);
  assert.deepEqual(o.r.wouldDelete, ALL_PATHS, 'the settings file, then the sound files smallest first');
  assert.equal(o.r.wouldDeleteBytes, ALL_BYTES);
  assert.deepEqual([o.r.left, o.r.leftBytes, o.r.deleted, o.r.presetGone], [ALL_PATHS, ALL_BYTES, [], false], 'everything is still there');
  assert.equal(o.labels.some(l => l.startsWith('delete ')), false, 'no delete step');
  assert.equal(o.labels.at(-1), 'read the Bass name again', 'it ends right after step 9');
  for (const l of ['read the factory list and version', 'read the Bass name', `read back before delete ${PRESET}`, ...BY_SIZE.map(n => `read back before delete ${n}`), `read song ${MOCK_SONGS.uses}`, 'read /PersistentState.xml', 'counters before']) assert.ok(o.labels.includes(l), l);
  assert.ok(!o.labels.includes('counters after') && !o.labels.includes(`list ${RM_POOL_DIR} (after)`), 'step 13 is not one of checks 1-9');
  assert.equal(deleteFrames(t), 0, 'no SET 09/0003');
  assert.deepEqual(t.deletes, []);
  assert.deepEqual(mutations(t), [], 'nothing that changes the Orba');
  assert.equal(o.s.readOnly, true);
  assert.equal(o.s.stopped, null);
  for (const p of ALL_PATHS) assert.ok(t.fs.get(p.slice(0, p.lastIndexOf('/')), p.slice(p.lastIndexOf('/') + 1)), p);
});

test('P4b1-I2 checkOnly with delete-noanswer armed: the fault is never met (no DeleteFile went out), the session never stops', async () => {
  const t = rmOrba();
  assert.equal(applyMockFault(t, 'delete-noanswer'), true);
  const o = await checkOnlyRun(t);
  assert.equal(o.error, null, o.error?.message);
  assert.deepEqual([o.r.pass, o.r.checkedOnly], [true, true]);
  assert.deepEqual(o.r.wouldDelete, ALL_PATHS);
  assert.equal(o.labels.some(l => l.startsWith('delete ')), false);
  assert.equal(deleteFrames(t), 0);
  assert.deepEqual(t.deletes, []);
  assert.equal(o.s.stopped, null);
  assert.notEqual(o.s.stopKind, 'timeout');
  assert.equal(o.s.counts.timeouts, 0);
  assert.equal(t.faults.length, 1);
  assert.equal(t.faults[0].times, 1, 'the armed fault is still unused');
});

test('P4b1-I3 checkOnly: a spy session proves no delete method is ever called (deleteCheckedFile, deleteFile, recovery, cleanup, the extra Close)', async () => {
  const SPY = ['deleteCheckedFile', 'deleteFile', 'deleteUnfinishedAfterRecovery', 'cleanupOwnFiles', 'closeAfterAbort'];
  for (const preset of [presetXml(), null]) {
    const t = rmOrba({ preset });
    const real = new FileSession(t, { readOnly: true, timeoutMs: 60 });
    const calls = [];
    const spy = new Proxy(real, {
      get(target, prop) {
        if (SPY.includes(prop)) return () => { calls.push(prop); throw new Error(`spy: ${String(prop)} was called`); };
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const o = await checkOnlyRun(t, { session: spy });
    assert.equal(o.error, null, o.error?.message);
    assert.deepEqual(calls, [], 'no delete method was called');
    assert.equal(o.r.pass, true, JSON.stringify(o.r.refusedWhy));
    assert.equal(o.r.checkedOnly, true);
    assert.deepEqual(o.r.wouldDelete, preset ? ALL_PATHS : ALL_PATHS.slice(1));
    assert.equal(o.r.presetGone, preset ? false : 'already');
    assert.equal(deleteFrames(t), 0);
  }
});

test('P4b1-I4 checkOnly: the session guard comes first: a remove-only or writable session, or checkOnly not true or false, throws before anything is sent', async () => {
  const t = rmOrba();
  const cases = [
    ['removeOnly', new FileSession(t, { removeOnly: true, timeoutMs: 60 }), true],
    ['writable', new FileSession(t, { timeoutMs: 60 }), true],
    ['readOnly and removeOnly', { readOnly: true, removeOnly: true }, true],
    ['no session', null, true],
    ["checkOnly: 'yes'", new FileSession(t, { readOnly: true, timeoutMs: 60 }), 'yes'],
    ['checkOnly: 1', new FileSession(t, { readOnly: true, timeoutMs: 60 }), 1],
    ['checkOnly: null', new FileSession(t, { readOnly: true, timeoutMs: 60 }), null],
  ];
  for (const [why, s, checkOnly] of cases) {
    const before = t.requests.length;
    const r = {};
    let error = null;
    try { await removeUserPreset(s, rmPlan(), { step: (l, fn) => fn(), r, expectedVersion: MOCK_CONTENT_VERSION, checkOnly }); } catch (e) { error = e; }
    assert.ok(error, `${why}: throws`);
    assert.match(error.message, /^internal: checkOnly (must be true or false|needs a read-only session that is not removeOnly)$/, why);
    assert.equal(error.kind, undefined, `${why}: a plain Error (a program error)`);
    assert.equal(t.requests.length, before, `${why}: nothing sent`);
    assert.deepEqual(Object.keys(r), [], `${why}: before anything else (r untouched)`);
  }
  assert.equal(deleteFrames(t), 0);
  // checkOnly: false (the default) on a remove-only session is the remove as before
  const o = await removeP4b1(rmOrba(), { checkOnly: false });
  assert.equal(o.r.pass, true);
  assert.equal(o.r.checkedOnly, false);
});

test('P4b1-I5 no drift: every P4a refusal fixture refuses with the same key in checkOnly as in the remove-only run, with no DeleteFile', async () => {
  const other = 'Other_abcdefabcdefabcdefabcdefabcdef12.artipreset';
  const used = mockUsedSound();
  const state = attrs => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" ${attrs} usbMode="0"/>\r\n`);
  const FIXTURES = [
    ['bassIsThis', () => ({ t: rmOrba({ bass: 'TESTSND' }) })],
    ['bassUnread', () => ({ t: rmOrba({ bass: '' }) })],
    ['bassUnsure', () => ({ t: rmOrba({ bass: 'TESTSND2' }) })],     // the R9 suffix
    ['presetDiffers', () => ({ t: rmOrba({ preset: ascii(text(presetXml()).replace('description="test"', 'description="tess"')) }) })],
    ['extraFile', () => { const t = rmOrba(); t.fs.addFile(RM_POOL_DIR, 'Extra_00000000000000000000000000000abc.wav', ascii('RIFF')); return { t }; }],
    ['otherUses', () => { const t = rmOrba(); t.fs.addFile('/Presets/Lead', other, ascii(`<?xml version="1.0"?>\r\n<PresetEntry name="Other" mode="Lead"><x subdirectory="${POOL}"/></PresetEntry>\r\n`)); return { t }; }],
    ['otherUnread', () => {
      const t = rmOrba();
      t.fs.addFile('/Presets/Lead', other, ascii('<?xml version="1.0"?><PresetEntry/>'));
      t.fault(p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === other, { mode: 'reply', reply: [0x01, 0x00, 0x0f] });
      return { t };
    }],
    ['songUses', () => ({ t: rmOrba(), plan: planUserPresetRemove(used.presetName, used.presetBytes, used.samples) })],   // MockUsed1
    ['songUnread', () => { const t = rmOrba(); applyMockFault(t, 'song-unreadable'); return { t }; }],
    ['stateUses', () => { const t = rmOrba(); t.fs.addFile('/', 'PersistentState.xml', state('bassName="TESTSND"')); return { t }; }],
    ['stateUnread', () => { const t = rmOrba(); t.fs.addFile('/', 'PersistentState.xml', ascii('not the saved state')); return { t }; }],
    ['orbaChanged', () => ({ t: rmOrba(), expectedVersion: 'a'.repeat(40) })],
    ['guards', () => { const t = rmOrba(); assert.ok(t.fs.remove(MOCK_FACTORY_LIST_FILE.dir, MOCK_FACTORY_LIST_FILE.name)); return { t }; }],
  ];
  for (const [key, make] of FIXTURES) {
    const a = make();
    const run = await removeP4b1(a.t, { ...(a.plan ? { plan: a.plan } : {}), ...(a.expectedVersion ? { expectedVersion: a.expectedVersion } : {}) });
    refusedNothingSent(run, key);
    const b = make();
    const chk = await checkOnlyRun(b.t, { ...(b.plan ? { plan: b.plan } : {}), ...(b.expectedVersion ? { expectedVersion: b.expectedVersion } : {}) });
    assert.equal(chk.error, null, `${key}: ${chk.error?.message}`);
    assert.equal(chk.r.refused, true, `${key}: refused in checkOnly`);
    assert.equal(chk.r.refusedWhy.key, run.r.refusedWhy.key, `${key}: the same key`);
    assert.equal(chk.r.refusedWhy.key, key);
    assert.equal(chk.r.refusedWhy.file ?? null, run.r.refusedWhy.file ?? null, `${key}: the same file`);
    assert.deepEqual([chk.r.pass, chk.r.checkedOnly], [false, false], key);
    assert.equal(deleteFrames(b.t), 0, `${key}: no DeleteFile`);
    assert.deepEqual(b.t.deletes, [], key);
    assert.deepEqual(chk.labels, run.labels, `${key}: the same steps, up to the refusal`);
  }
});

test('P4b1-I6 checkOnly with nothing to delete: nothingToDelete and pass, wouldDelete empty; step 13 never runs', async () => {
  const t = rmOrba({ preset: null, wavs: [] });
  const o = await checkOnlyRun(t);
  assert.equal(o.error, null, o.error?.message);
  assert.deepEqual([o.r.pass, o.r.checkedOnly, o.r.nothingToDelete, o.r.presetGone], [true, true, true, 'already']);
  assert.deepEqual([o.r.wouldDelete, o.r.wouldDeleteBytes], [[], 0]);
  assert.deepEqual(o.r.absent, BY_SIZE);
  assert.ok(!o.labels.includes('counters after'), 'no counters after');
  assert.ok(!o.labels.includes('read the Bass name again'), 'nothing to delete: step 9 is not needed');
  assert.equal(o.labels.at(-1), 'counters before');
  assert.equal(deleteFrames(t), 0);
  // only a file that differs is left: still nothing to delete (and it is named)
  const u = rmOrba({ preset: null });
  u.fs.addFile(RM_POOL_DIR, BY_SIZE[0], ascii('RIFF and something else'));
  u.fs.remove(RM_POOL_DIR, BY_SIZE[1]); u.fs.remove(RM_POOL_DIR, BY_SIZE[2]);
  const d = await checkOnlyRun(u);
  assert.deepEqual([d.r.pass, d.r.nothingToDelete, d.r.wouldDelete], [true, true, []]);
  assert.deepEqual(d.r.leftDifferent.map(x => x.path), [joinPath(RM_POOL_DIR, BY_SIZE[0])]);
  assert.deepEqual(d.r.left, [joinPath(RM_POOL_DIR, BY_SIZE[0])]);
  assert.ok(!d.labels.includes('counters after'));
});

test('P4b1-I7 checkOnly with names that differ from the stem (STEM-ANCHOR-UNTESTED): the Bass is the SoundPreset name -> bassIsThis', async () => {
  const lowBoom = ascii(text(presetXml()).replace('<PresetEntry name="TESTSND"', '<PresetEntry name="Deep Sub"').replace('<SoundPreset name="TESTSND"', '<SoundPreset name="Low Boom"')
    .replace('<Samples>', '<SampleSet name="Low Boom">').replace('</Samples>', '</SampleSet>'));
  const plan = rmPlan(lowBoom);
  assert.deepEqual([plan.title, plan.stem], ['Deep Sub', 'TESTSND']);
  assert.ok(plan.soundNames.includes('Low Boom'), JSON.stringify(plan.soundNames));
  for (const bass of ['Low Boom', ' low boom ']) {
    const chk = await checkOnlyRun(rmOrba({ preset: lowBoom, bass }), { plan });
    assert.equal(chk.error, null, chk.error?.message);
    assert.equal(chk.r.refusedWhy?.key, 'bassIsThis', `${bass}: ${JSON.stringify(chk.r.refusedWhy)}`);
    const run = await removeP4b1(rmOrba({ preset: lowBoom, bass }), { plan });
    assert.equal(run.r.refusedWhy?.key, 'bassIsThis', 'the same in the remove-only run');
  }
  // another Bass: the pre-check passes
  const ok = await checkOnlyRun(rmOrba({ preset: lowBoom }), { plan });
  assert.deepEqual([ok.r.pass, ok.r.checkedOnly, ok.r.wouldDelete], [true, true, ALL_PATHS]);
});

test('P4b1-I8 holdIfPresetGone: with only the sound files on the Orba it holds back before any delete; false removes them; with the settings file there it changes nothing', async () => {
  // only the sound files: held back
  const t = rmOrba({ preset: null });
  const o = await removeP4b1(t, { holdIfPresetGone: true });
  assert.equal(o.error, null, o.error?.message);
  assert.deepEqual([o.r.heldBack, o.r.presetGone, o.r.pass, o.r.refused, o.r.partly], [true, 'already', false, false, false]);
  assert.deepEqual(o.r.deleted, []);
  assert.deepEqual(t.deletes, []);
  assert.equal(deleteFrames(t), 0);
  assert.deepEqual(o.r.left, ALL_PATHS.slice(1), 'the sound files are still there');
  assert.equal(o.labels.at(-1), 'read the Bass name again', 'after every check (step 9), before any delete');
  assert.ok(!o.labels.some(l => l.startsWith('delete ') || l.startsWith('skipped: ')));
  // holdIfPresetGone false (the default): the sound files go, as before
  for (const opts of [{ holdIfPresetGone: false }, {}]) {
    const u = rmOrba({ preset: null });
    const x = await removeP4b1(u, opts);
    assert.deepEqual([x.r.pass, x.r.heldBack, x.r.presetGone], [true, false, 'already'], JSON.stringify(opts));
    assert.deepEqual(x.r.deleted, ALL_PATHS.slice(1));
    assert.deepEqual(deletesOf(u), ALL_PATHS.slice(1));
  }
  // the settings file there: holdIfPresetGone changes nothing (and the new fields keep their defaults)
  for (const opts of [{ holdIfPresetGone: true }, { holdIfPresetGone: true, stopAfterPreset: true }]) {
    const v = rmOrba();
    const x = await removeP4b1(v, opts);
    assert.equal(x.r.heldBack, false);
    assert.deepEqual([x.r.checkedOnly, x.r.wouldDelete, x.r.wouldDeleteBytes], [false, [], 0]);
    assert.deepEqual(x.r.deleted, opts.stopAfterPreset ? [RM_PRESET_PATH] : ALL_PATHS);
    assert.equal(opts.stopAfterPreset ? x.r.partly : x.r.pass, true);
  }
  // only 'true' holds back
  const w = rmOrba({ preset: null });
  const y = await removeP4b1(w, { holdIfPresetGone: 'yes' });
  assert.deepEqual([y.r.heldBack, y.r.pass], [false, true]);
});

test('P4b1-I9 unXml is exported: the references XML readers decode', () => {
  assert.equal(typeof unXml, 'function');
  assert.equal(unXml('A&amp;B'), 'A&B');
  assert.equal(unXml('&lt;x&gt; &#65;&#x42;'), '<x> AB');
  assert.equal(unXml(null), '');
});

// --- drumkit ---------------------------------------------------------------------------------------------
import { planDrumKitInstall, DRUM_PRESETS as DRUM_DIR } from '../src/core/install.js';
test('drumkit: the Bass plan never takes a drum kit, and the drum plan never takes a Bass sound', () => {
  const kitName = 'SUBS13_eb216439a43843e3a5e03bdef055a1ff.artipreset', wavName = 'SUBS13_11f2502008a24ea3970fa6f3c1dbf6b2.wav';
  const fx = n => new Uint8Array(readFileSync(new URL(`./fixtures/drumkit/${n}`, import.meta.url)));
  const kit = { presetName: kitName, presetBytes: fx(kitName), samples: new Map([[wavName, fx(wavName)]]) };
  assert.throws(() => planUserPresetInstall({ part: 'bass', ...kit }));
  const p = planDrumKitInstall(kit);
  assert.equal(p.presetDir, DRUM_DIR);
  assert.deepEqual(p.wavs.map(w => w.name), [wavName], 'the sound first, the kit (preset) last');
  const bassText = new TextDecoder().decode(kit.presetBytes).replace('mode="Drums"', 'mode="Bass"');
  assert.throws(() => planDrumKitInstall({ ...kit, presetBytes: new TextEncoder().encode(bassText) }), /not "Drums"/);
});
// --- lead and chord ---------------------------------------------------------------------------------------
// Own sounds for Lead and Chord (ownparts.js): the install plan lays them out in their part's folder; the remove plan
// takes the part from the settings file's mode, and the remove reads the part's name (getPartName), never the Bass's.
const PARTS_LC = [['lead', 'Lead', '/Presets/Lead', 0x0019, 'Lead', 'leadName'], ['chord', 'Chords', '/Presets/Chord', 0x001a, 'Chord', 'chordName']];
/** A simulated Orba with TESTSND as a user Lead or Chord sound (the Bass folder holds only the seeded files). */
function partOrba(mode, dir, names = {}) {
  const t = rmOrba({ preset: null });
  t.fs.addFile(dir, PRESET, presetXml({ mode }));
  Object.assign(t.regs, names);
  return t;
}

test('lead/chord: planUserPresetInstall lays a Lead sound out in /Presets/Lead and a Chord sound in /Presets/Chord; installUserPreset writes it there, the preset last, nothing assigned', async () => {
  for (const [part, mode, dir] of PARTS_LC) {
    const p = planUserPresetInstall({ part, presetName: PRESET, presetBytes: presetXml({ mode }), samples: SAMPLES, expected: { ...EXPECTED, [PRESET]: { size: presetXml({ mode }).length, crc: crc16arc(presetXml({ mode })) } } });
    assert.deepEqual([p.part, p.presetDir, p.preset.dir, p.poolDir, p.title], [part, dir, dir, `${USER_POOLS}/${POOL}`, 'TESTSND']);
    assert.deepEqual(p.wavs.map(w => w.size), [800, 1500, 3000]);
    assert.throws(() => planUserPresetInstall({ part: 'bass', presetName: PRESET, presetBytes: presetXml({ mode }), samples: SAMPLES }), new RegExp(`mode is "${mode}", not "Bass"`));
    assert.throws(() => planUserPresetInstall({ part, presetName: PRESET, presetBytes: presetXml({ mode: mode === 'Lead' ? 'Chords' : 'Lead' }), samples: SAMPLES }), /PresetEntry mode is/);
    const t = mock();
    const r = {};
    await installUserPreset(new FileSession(t, { timeoutMs: 60 }), p, { r, requireNew: true });
    assert.deepEqual(mutations(t).at(-1), ['write', joinPath(dir, PRESET)], 'the preset last, in its part\'s folder');
    assert.deepEqual(mutations(t).filter(([k]) => k === 'write').map(([, f]) => f), [...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n)), joinPath(dir, PRESET)]);
    assert.equal(mutations(t).filter(([k]) => k === 'APP SET').length, 0, 'nothing assigned or selected');
    assert.deepEqual(t.fs.get(dir, PRESET).data, presetXml({ mode }));
    assert.equal(t.fs.get('/Presets/Bass', PRESET), null);
  }
});

test('lead/chord: planUserPresetRemove plans a user Lead or Chord sound in its own folder (plan.part from the mode); a part the record names must be the file\'s, else notMine', () => {
  for (const [part, mode, dir, , word] of PARTS_LC) {
    const p = rmPlan(presetXml({ mode }));
    assert.deepEqual([p.part, p.presetDir, p.preset.dir, p.poolDir, p.title, p.stem], [part, dir, dir, RM_POOL_DIR, 'TESTSND', 'TESTSND']);
    assert.deepEqual(p.wavs.map(w => w.name), BY_SIZE);
    assert.equal(planUserPresetRemove(PRESET, presetXml({ mode }), SAMPLES, { part }).presetDir, dir);
    for (const other of ['bass', 'lead', 'chord', 'drum', 'Lead', '__proto__'].filter(x => x !== part)) {
      const e = errOf(() => planUserPresetRemove(PRESET, presetXml({ mode }), SAMPLES, { part: other }));
      assert.equal(e?.key, 'notMine', other);
      assert.match(e.message, new RegExp(`is for the ${word}, not "${other}"`), other);
    }
    // its words name the part
    assert.match(errOf(() => rmPlan(ascii(text(presetXml({ mode })).replace('<PresetEntry name="TESTSND"', '<PresetEntry name=" "')))).message, new RegExp(`cannot tell when it is the ${word}$`));
  }
  assert.equal(planUserPresetRemove(PRESET, presetXml(), SAMPLES, { part: 'bass' }).presetDir, '/Presets/Bass');
  assert.match(errOf(() => planUserPresetRemove(PRESET, presetXml(), SAMPLES, { part: 'lead' })).message, /is for the Bass, not "lead"/);
  assert.equal(planUserPresetRemove(PRESET, presetXml(), SAMPLES, { part: null }).part, 'bass', 'no part given: the file says');
});

test('lead/chord: removeUserPreset removes a user Lead or Chord sound from its own folder; it reads the part\'s name (03@0019 / 03@001A) before and just before the first delete, never the Bass name', async () => {
  for (const [, mode, dir, nameReg, word] of PARTS_LC) {
    const t = partOrba(mode, dir, { bassName: 'TESTSND' });   // the Bass is "TESTSND": it would refuse if it were read
    const o = await remove(t, { plan: rmPlan(presetXml({ mode })) });
    assert.equal(o.error, null, o.error?.message);
    assert.equal(o.r.pass, true, JSON.stringify(o.r.refusedWhy));
    assert.deepEqual(o.r.deleted, [joinPath(dir, PRESET), ...BY_SIZE.map(n => joinPath(RM_POOL_DIR, n))]);
    assert.deepEqual(deletesOf(t), o.r.deleted);
    assert.deepEqual(o.r.bassNames, [`Orba 2 ${word}`, `Orba 2 ${word}`]);
    assert.deepEqual([count(t, GET, 0x03, nameReg), count(t, GET, 0x03, 0x001b)], [2, 0]);
    for (const l of [`read the ${word} name`, `list ${dir}`, `read back before delete ${PRESET}`, `read the ${word} name again`]) assert.ok(o.labels.includes(l), l);
    assert.ok(!o.labels.some(l => l.startsWith('read the Bass name')));
    assert.equal(o.labels[o.labels.indexOf(`delete ${PRESET}`) - 1], `read the ${word} name again`, 'the part is read again immediately before the first delete (A7)');
    assert.ok(t.fs.get('/Presets/Bass', mockUsedSound().presetName), 'another user sound stays');
    assert.ok(t.fs.get(dir, PARTS_LC[0][2] === dir ? 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset' : 'StringSection_2c6abf623de54582aac34e5b7c032989.artipreset'), 'the stock sound of the part stays');
  }
});

test('lead/chord: the name checks name the part ("TESTSND is the Lead now. First pick another Lead."); unread, changed and unsure the same; the Bass words are as before', async () => {
  for (const [, mode, dir, , word, key] of PARTS_LC) {
    const plan = () => rmPlan(presetXml({ mode }));
    const is = await remove(partOrba(mode, dir, { [key]: 'TESTSND' }), { plan: plan() });
    refusedNothingSent(is, 'bassIsThis');
    assert.equal(is.r.refusedWhy.text, `TESTSND is the ${word} now. First pick another ${word}.`);
    const un = await remove(partOrba(mode, dir, { [key]: '' }), { plan: plan() });
    refusedNothingSent(un, 'bassUnread');
    assert.equal(un.r.refusedWhy.text, `The app could not read which sound is the ${word}, so nothing was removed.`);
    const su = await remove(partOrba(mode, dir, { [key]: 'TESTSND2' }), { plan: plan() });
    refusedNothingSent(su, 'bassUnsure');
    assert.equal(su.r.refusedWhy.text, `The app cannot tell for sure that TESTSND is not the ${word} now, so nothing was removed. First pick another ${word}.`);
    const t = partOrba(mode, dir);
    const ch = await remove(t, { plan: plan(), onStep: label => { if (label === `read the ${word} name again`) t.regs[key] = 'TESTSND'; } });
    refusedNothingSent(ch, 'bassChanged');
    assert.equal(ch.r.refusedWhy.text, `TESTSND became the ${word} just before the first file was to be removed. Nothing was removed.`);
    assert.deepEqual([deletesOf(t), ch.labels.at(-1)], [[], `read the ${word} name again`]);
  }
  const b = await remove(rmOrba({ bass: 'TESTSND' }));
  assert.equal(b.r.refusedWhy.text, 'TESTSND is the Bass now. First pick another Bass.');
  assert.equal((await remove(rmOrba({ bass: '' }))).r.refusedWhy.text, 'The app could not read which sound is the Bass, so nothing was removed.');
});

test('lead/chord: removeUserPreset makes the plan again with its part (H5): a Lead plan that says Bass or Chord, has no part or the Bass folder, or a Bass plan moved to the Lead folder, refuses notMine before anything is sent', async () => {
  const lead = rmPlan(presetXml({ mode: 'Lead' })), bass = rmPlan();
  for (const [why, plan] of [
    ['part bass', { ...lead, part: 'bass' }],
    ['part chord', { ...lead, part: 'chord' }],
    ['no part', { ...lead, part: undefined }],
    ['the Bass folder', { ...lead, presetDir: '/Presets/Bass', preset: { ...lead.preset, dir: '/Presets/Bass' } }],
    ['a Bass plan as a Lead one', { ...bass, part: 'lead', presetDir: '/Presets/Lead', preset: { ...bass.preset, dir: '/Presets/Lead' } }],
  ]) {
    const t = partOrba('Lead', '/Presets/Lead');
    const o = await remove(t, { plan });
    refusedNothingSent(o, 'notMine');
    assert.deepEqual([o.labels, t.requests.length], [[], 0], why);
    assert.match(o.r.refusedWhy.detail, /the plan is not what its own files say/, why);
  }
  assert.equal((await remove(partOrba('Lead', '/Presets/Lead'), { plan: lead })).r.pass, true, 'the plan as made passes');
});
// --- end lead and chord ---
