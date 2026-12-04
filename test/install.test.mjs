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
