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
    [{ part: 'chord' }, /only Bass/],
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
  assert.deepEqual([p.presetDir, p.preset.name, p.preset.dir, p.poolFolder, p.poolDir, p.title, p.stem], ['/Presets/Bass', PRESET, '/Presets/Bass', POOL, RM_POOL_DIR, 'TESTSND', 'TESTSND']);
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
    lead: () => rmPlan(presetXml({ mode: 'Lead' })),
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
    ['', 'bassUnread'], ['   ', 'bassUnread']]) {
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
  // a TESTSND2-like name is another sound
  const u = rmOrba({ bass: 'TESTSND2' });
  assert.equal((await remove(u)).r.pass, true);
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
  // a settings file that names another pool, and one not named .artipreset, are fine
  const u = rmOrba();
  u.fs.addFile('/Presets/Lead', other, ascii('<?xml version="1.0"?><PresetEntry subdirectory="TESTSNDX_0123456789abcdef0123456789abcdef"/>'));
  u.fs.addFile('/Presets/Lead', 'notes.txt', ascii(POOL));
  assert.equal((await remove(u)).r.pass, true);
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
    t.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList([path]));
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
  for (const [title, bass] of [[' Deep Sub ', 'Deep Sub'], ['Deep  Sub', 'deep sub'], ['Deep\tSub', 'DEEP SUB'], ['Rock &amp; Roll', 'Rock & Roll'], ['Deep Sub', ' Deep   Sub ']]) {
    const t = rmOrba({ bass, preset: titled(title) });
    const o = await remove(t, { plan: rmPlan(titled(title)) });
    refusedNothingSent(o, 'bassIsThis');
    assert.ok(!o.labels.includes('list /Presets/Bass'), `${JSON.stringify(title)} / ${JSON.stringify(bass)}: refused at step 2`);
  }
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
  assert.equal(bassNamesSound({ raw: [], text: '' }, sound), false);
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
    twoNames: withEntry('<PresetEntry name="TESTSND"', '<PresetEntry name="TESTSND" name="Other"'),
    twoModes: withEntry('mode="Bass"', 'mode="Bass" mode="Lead"'),
  })) assert.equal(key(() => rmPlan(bytes)), 'notMine', why);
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
test('P4a-H9 (round 2) names that are not plain ASCII fail closed: Caf&#233; is this sound when the Orba gives its name as UTF-8, Latin-1 or undecoded; any other Bass name, or Bass bytes that are not ASCII, is bassUnsure', async () => {
  const cafe = titled('Caf&#233;');
  assert.equal(rmPlan(cafe).title, 'Caf&#233;');
  // the Orba gives the Bass name as its register bytes, one character per byte: 43 61 66 C3 A9 is Café in UTF-8
  for (const bass of ['CafÃ©', ' CAFÃ© ', 'café', 'Caf&#233;']) {
    const t = rmOrba({ bass, preset: cafe });
    const o = await remove(t, { plan: rmPlan(cafe) });
    refusedNothingSent(o, 'bassIsThis');
    assert.ok(!o.labels.includes('list /Presets/Bass'), `${JSON.stringify(bass)}: refused at step 2`);
  }
  // any other answer cannot be compared for sure (the Orba may give é as '?', leave it out, or this is another
  // sound): refused, and the text says why
  for (const bass of ['Caf?', 'Caf', 'Orba 2 Bass']) {
    const t = rmOrba({ bass, preset: cafe });
    const o = await remove(t, { plan: rmPlan(cafe) });
    refusedNothingSent(o, 'bassUnsure');
    assert.ok(!o.labels.includes('list /Presets/Bass'), bass);
    assert.equal(o.r.refusedWhy.text, 'Caf&#233;’s name has a letter the app cannot compare with the Bass name your Orba shows, so nothing was removed.');
  }
  // a plain title, and a Bass name whose bytes are not plain ASCII: the app cannot tell whether it is this sound
  for (const bass of ['Über Bass', 'CafÃ©', 'TESTÃ©SND']) {
    const t = rmOrba({ bass });
    const o = await remove(t);
    refusedNothingSent(o, 'bassUnsure');
    assert.equal(o.r.refusedWhy.text, 'The app cannot tell for sure that TESTSND is not the Bass now, so nothing was removed. First pick another Bass.');
  }
  // step 9 the same way: the Bass becomes such a name just before the first delete
  const n = rmOrba();
  const no = await remove(n, { onStep: label => { if (label === 'read the Bass name again') n.regs.bassName = 'CafÃ©'; } });
  refusedNothingSent(no, 'bassUnsure');
  assert.equal(no.labels.at(-1), 'read the Bass name again');
  // a title that is not plain ASCII never gets past step 2 (the Bass is this sound, or the app cannot tell), so its
  // step 9, the same bassNameCheck, is shown here: Café's UTF-8 bytes are this sound, every other name unsure
  const bassOf = s => ({ raw: [...ascii(s), ...new Array(Math.max(0, 63 - s.length)).fill(0)], text: s.trim() });
  const cafeSound = { title: 'Caf&#233;', stem: 'TESTSND' };
  assert.deepEqual(['CafÃ©', 'café', 'Caf&#233;', 'Caf?', 'Caf', 'Orba 2 Bass', 'TESTSND'].map(s => bassNameCheck(bassOf(s), cafeSound)),
    ['this', 'this', 'this', 'unsure', 'unsure', 'unsure', 'this']);
  const plain = { title: 'TESTSND', stem: 'TESTSND' };
  assert.deepEqual(['Über Bass', 'Orba 2 Bass', 'TESTSND', 'TESTS'].map(s => bassNameCheck(bassOf(s), plain)), ['unsure', 'other', 'this', 'unsure']);
  assert.equal(bassNameCheck({ raw: [0x4f, 0x72, 0x62, 0x61, 0x80, 0], text: 'Orba' }, plain), 'unsure', 'the bytes count, not only the text');
  assert.equal(bassNameCheck({ text: 'Über Bass' }, plain), 'unsure', 'and the text when there are no bytes');
  assert.deepEqual(['Über Bass', 'Orba 2 Bass'].map(s => bassNamesSound(bassOf(s), plain)), [true, false], 'yes or no fails closed');
  assert.deepEqual([bassNameCheck({ raw: [], text: '' }, cafeSound), bassNamesSound({ raw: [], text: '' }, cafeSound)], ['empty', false]);
  // the title as the settings file holds it (entities kept) is a form too: an Orba that gives the name undecoded
  const rr = rmOrba({ bass: 'Rock &amp; Roll', preset: titled('Rock &amp; Roll') });
  refusedNothingSent(await remove(rr, { plan: rmPlan(titled('Rock &amp; Roll')) }), 'bassIsThis');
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
  for (const [why, bytes, msg] of [
    ['a PresetEntry in a comment', withText([`${decl}\r\n`, `${decl}\r\n<!-- <PresetEntry name="Decoy" mode="Bass"> -->\r\n`]), /not a plain preset file/],
    ['a DOCTYPE with an entity', withText([`${decl}\r\n`, `${decl}\r\n<!DOCTYPE p [<!ENTITY t "TESTSND">]>\r\n`], ['<PresetEntry name="TESTSND"', '<PresetEntry name="&t;"']), /not a plain preset file/],
    ['a second PresetEntry after the root', withText(['</PresetEntry>\r\n', '</PresetEntry>\r\n<PresetEntry name="Other" mode="Bass"/>\r\n']), /not a plain preset file/],
    ['a fileName given twice', withText([`fileName="${WAVS[0][0]}"`, `fileName="${extraWav}" fileName="${WAVS[0][0]}"`]), /not a plain preset file/],
    ['another root element', withText(['\r\n\r\n<PresetEntry', '\r\n\r\n<Wrap>\r\n<PresetEntry'], ['</PresetEntry>\r\n', '</PresetEntry>\r\n</Wrap>\r\n']), /root element is <Wrap>, not <PresetEntry>/],
    ['a PresetEntry in the XML declaration', withText([decl, `<?xml version="1.0" x="<PresetEntry name='Decoy' mode='Bass'>" encoding="UTF-8"?>`]), /PresetEntry name is not the one read/],
    ['a Bass PresetEntry in the declaration of a Lead file', ascii(lead.replace(decl, `<?xml version="1.0" x="<PresetEntry name='TESTSND' mode='Bass'>" encoding="UTF-8"?>`)), /PresetEntry mode is not the one read/],
    ['a SampledSound in the XML declaration', withText([decl, `<?xml version="1.0" x='<SampledSound sampleIndex="3" fileName="${extraWav}" pool="User" subdirectory="${POOL}"/>' encoding="UTF-8"?>`]), /sound files do not read the same/],
  ]) {
    const e = err(() => rmPlan(bytes, pc));
    assert.equal(e?.key, 'notMine', why);
    assert.match(e.message, msg, why);
  }
  // a name or mode given twice is refused by its own check first (the strict reader would refuse it too)
  assert.match(err(() => rmPlan(withText(['<PresetEntry name="TESTSND"', '<PresetEntry name="TESTSND" name="Other"']))).message, /gives its name twice/);
  assert.match(err(() => rmPlan(withText(['mode="Bass"', 'mode="Bass" mode="Lead"']))).message, /gives its mode twice/);
  // the flags: as UTF-8 text (a no-break space, C2 A0, before the quote) and with entities decoded
  for (const [why, bytes] of [['UTF-8 space', withText(['factory="0"', 'factory=Â "1"'])], ['entity', withText(['readOnly="0"', 'readOnly="&#49;"'])], ['hex entity', withText(['factory="0"', 'factory="&#x31;"'])]]) {
    assert.equal(err(() => rmPlan(bytes))?.key, 'factory', why);
  }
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
