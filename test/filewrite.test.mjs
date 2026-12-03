// Rung R8 (files-write-tiny, src/renderer/filewrite.js) against the simulated Orba: the exact
// operations and frames, the second switch, and every cleanup path. No hardware.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSession, crc16arc, checkFile, deleteAllowedByPolicy, joinPath, GET, SET } from '../src/core/files.js';
import { MockTransport } from '../src/core/mock.js';
import { fileTestPlanError, FILE_WRITE_TEST_NAMES } from '../src/renderer/filetests.js';
import { createFileWriteTests, silentWav, tinyTestNames, USER_POOLS, R8_PATH_LENGTH } from '../src/renderer/filewrite.js';

const mock = (files = {}) => new MockTransport({ files: { latencyMs: 0, ...files } });
const isCmd = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;
const count = (t, cmd, group, param) => t.requests.filter(p => isCmd(p, cmd, group, param)).length;
const slotText = bytes => { const k = bytes.indexOf(0); return String.fromCharCode(...bytes.slice(0, k < 0 ? bytes.length : k)); };
// Fixed "random" bytes: 16 x 0x11 for the folder, then 16 x 0x22 for the WAV.
const fixedRandom = () => { let k = 0; return n => new Uint8Array(n).fill(++k === 1 ? 0x11 : 0x22); };
const NAMES = tinyTestNames(fixedRandom());

function run(t, { flags = { allowDeviceWrite: true }, sessionOptions = { timeoutMs: 60 }, transport = t } = {}) {
  const logs = [], saved = [], slept = [];
  let opened = 0;
  const tests = createFileWriteTests({
    getTransport: async () => { opened++; return transport; },
    host: { saveTranscript: async (file, text) => { saved.push({ file, text }); } },
    log: s => logs.push(s), flags, sessionOptions, randomBytes: fixedRandom(),
    sleep: async ms => { slept.push(ms); }, recoveryWaitMs: 10000,
  });
  const go = () => tests['files-write-tiny']().then(r => ({ r }), e => ({ e, r: e.details }));
  return { go, logs, saved, slept, opened: () => opened };
}
// Every mutating op the simulated Orba saw, as [op, path] (group 9 only; ProcessRx has no path).
function mutations(t) {
  return t.requests.filter(p => p[0] === SET && p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])).map(p => {
    const param = (p[2] << 8) | p[3];
    if (param === 0x0008) return ['mkdir', slotText(p.slice(4, 132))];
    return [param === 1 ? 'write' : 'delete', joinPath(slotText(p.slice(4, 132)), slotText(p.slice(132, 260)))];
  });
}

const STATUS_FAILED = [0x02, 0x01, 0x00, 0x0a, 0x01];
// Frames sent after the first frame matching `pred`, as short op names (for "nothing more is sent" checks).
const after = (t, pred) => { const i = t.requests.findIndex(pred); return t.requests.slice(i + 1).map(p => `${p[0] === GET ? 'GET' : 'SET'} ${p[1].toString(16)}/${((p[2] << 8) | p[3]).toString(16)}`); };

test('silentWav: the canonical 44-byte header, mono 16-bit 48 kHz, then silence (64 bytes for 10 samples)', () => {
  const w = silentWav(10);
  assert.equal(w.length, 64);
  const v = new DataView(w.buffer);
  const tag = o => String.fromCharCode(...w.slice(o, o + 4));
  assert.equal(tag(0), 'RIFF'); assert.equal(v.getUint32(4, true), 56); assert.equal(tag(8), 'WAVE');
  assert.equal(tag(12), 'fmt '); assert.equal(v.getUint32(16, true), 16);
  assert.equal(v.getUint16(20, true), 1); assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint32(24, true), 48000); assert.equal(v.getUint32(28, true), 96000);
  assert.equal(v.getUint16(32, true), 2); assert.equal(v.getUint16(34, true), 16);
  assert.equal(tag(36), 'data'); assert.equal(v.getUint32(40, true), 20);
  assert.ok(w.slice(44).every(b => b === 0));
  assert.throws(() => silentWav(0));
});

test('tinyTestNames: path of exactly 104 characters, two different ids, inside the delete whitelist', () => {
  assert.equal(NAMES.dir, `${USER_POOLS}/O2STEST_${'11'.repeat(16)}`);
  assert.equal(NAMES.name, `O2STEST0_${'22'.repeat(16)}.wav`);
  assert.equal(NAMES.path.length, R8_PATH_LENGTH);
  assert.equal(checkFile(NAMES.dir, NAMES.name), NAMES.path);
  assert.ok(deleteAllowedByPolicy(NAMES.dir, NAMES.name));
  const a = tinyTestNames(), b = tinyTestNames();
  assert.notEqual(a.dir, b.dir); assert.notEqual(a.name, b.name);
  assert.match(a.path, /^\/SamplePools\/User\/O2STEST_[0-9a-f]{32}\/O2STEST0_[0-9a-f]{32}\.wav$/);
});

test('refused without --allow-device-write: the port is never opened, nothing is sent', async () => {
  for (const flags of [{}, { allowDeviceWrite: 'yes' }, { allowDeviceWrite: 1 }]) {
    const t = mock();
    const h = run(t, { flags });
    const { e } = await h.go();
    assert.match(e.message, /refused: files-write-tiny writes to the Orba/);
    assert.equal(h.opened(), 0);
    assert.equal(t.requests.length, 0);
  }
});

test('runs alone: refused next to any other test', () => {
  assert.deepEqual(FILE_WRITE_TEST_NAMES, ['files-write-tiny', 'files-write-ramp', 'files-install-inception', 'files-load-inception', 'files-restore-bass']);
  assert.equal(fileTestPlanError(['files-write-tiny']), null);
  for (const bad of [['files-write-tiny', 'read'], ['files-list', 'files-write-tiny'], ['files-write-tiny', 'files-write-tiny']]) {
    assert.match(fileTestPlanError(bad), /must run alone/, bad.join());
  }
});

test('R8 on the simulated Orba: exact operations, one 79-byte RX message, read back, deleted, folder left empty', async () => {
  const t = mock();
  const h = run(t);
  const { r, e } = await h.go();
  assert.equal(e, undefined, e?.message);
  assert.equal(r.pass, true);
  assert.equal(r.pathLength, 104);
  assert.deepEqual(r.wav, { size: 64, crc16: crc16arc(silentWav(10)) });
  assert.equal(r.write.readBackEqual, true); assert.equal(r.write.listed, true); assert.equal(r.write.size, 64);
  assert.equal(r.deleted, true);
  assert.deepEqual(r.folderAfter, []);
  assert.deepEqual(r.leftOnOrba, [`${NAMES.dir}/ (the test folder; it stays)`]);
  // What the Orba saw, in order: only these mutations, all inside the new test folder (plus Connect's mkdir).
  assert.deepEqual(mutations(t), [['mkdir', USER_POOLS], ['mkdir', NAMES.dir], ['write', NAMES.path], ['delete', NAMES.path]]);
  assert.equal(count(t, SET, 0x01, 0x0005), 1, 'one ProcessRx');
  assert.equal(t.rejected.length, 0);
  // The chunk: one RxBulkTransfer message of 79 bytes after the cmd byte (§4 R8), header [64][0], type 00 0C.
  const chunkMsgs = t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004) && p.length - 1 === 79);
  assert.equal(chunkMsgs.length, 1);
  assert.deepEqual(chunkMsgs[0].slice(4, 16), [0, 0, 0x00, 0x0c, 64, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(chunkMsgs[0].slice(16), Array.from(silentWav(10)));
  // On the simulated device: the folder exists and is empty, the WAV is gone, nothing else changed.
  assert.ok(t.fs.getDir(NAMES.dir));
  assert.equal(t.fs.get(NAMES.dir, NAMES.name), null);
  assert.equal(t.openFile, null);
  assert.ok(r.countersBefore && r.countersAfterWrite && r.countersEnd);
  assert.ok(h.saved.length === 1 && /^files-write-tiny-/.test(h.saved[0].file));
  assert.deepEqual(h.slept, []);
});

test('R8: /SamplePools/User answering "created" stops before the test folder is made', async () => {
  const t = mock();
  t.fault(p => isCmd(p, SET, 0x09, 0x0008), { mode: 'reply', reply: [0x01, 0x00, 0x00] });
  const { r, e } = await run(t).go();
  assert.match(e.message, /answered "created"/);
  assert.equal(r.folderCreated, false);
  assert.deepEqual(mutations(t), [['mkdir', USER_POOLS]]);
  assert.deepEqual(r.leftOnOrba, []);
});

test('R8: a test folder that is not empty is never written into', async () => {
  const t = mock();
  const real = t._handle.bind(t);
  // The Orba creates the folder; then a file appears in it before the write.
  t._handle = p => { const out = real(p); if (isCmd(p, SET, 0x09, 0x0008) && slotText(p.slice(4, 132)) === NAMES.dir) t.fs.addFile(NAMES.dir, 'Other_00000000000000000000000000000000.wav', [1, 2]); return out; };
  const { e } = await run(t).go();
  assert.match(e.message, /not empty/);
  assert.equal(count(t, SET, 0x09, 0x0001), 0, 'no OpenForWrite');
});

test('R8: read-back differs -> the file (ours, Close 00) is deleted and the folder listed', async () => {
  const t = mock();
  let reading = false;
  const wrap = {
    request: async (payload, opts) => {
      const p = Array.from(payload);
      if (isCmd(p, SET, 0x09, 0x0000)) reading = true;
      const reply = await t.request(payload, opts);
      // Flip the last data byte of the read-back window (the reply that carries the WAV bytes).
      if (reading && isCmd(p, GET, 0x01, 0x0010) && reply.length > 4 + 8 + 60) { reading = false; const c = Array.from(reply); c[c.length - 1] ^= 0xff; return c; }
      return reply;
    },
  };
  const h = run(t, { transport: wrap });
  const { r, e } = await h.go();
  assert.match(e.message, /read-back differs/);
  assert.equal(r.write.readBackEqual, false);
  assert.deepEqual(r.cleanup.deletes, [{ deleted: true, dir: NAMES.dir, name: NAMES.name }]);
  assert.deepEqual(r.cleanup.folderAfter, []);
  assert.equal(t.fs.get(NAMES.dir, NAMES.name), null);
  assert.deepEqual(r.leftOnOrba, [`${NAMES.dir}/ (the test folder; it stays)`]);
  // the last look's frames are kept in the result (saved with the transcript)
  assert.ok(r.cleanup.lastLook.summary.framesOut >= 4 && r.cleanup.lastLook.transcript.some(x => x.op === 'RxBulkTransfer'));
  assert.equal(r.cleanup.lastLook.summary.readOnly, true);
});

test('R8: DeleteFile refused by the Orba -> the file is left and reported, the delete is never sent again', async () => {
  const t = mock();
  t.fault(p => isCmd(p, SET, 0x09, 0x0003), { mode: 'reply', reply: [0x01, 0x00, 0x14], times: 5 });
  const { r, e } = await run(t).go();
  assert.match(e.message, /DeleteFile .*UnableToDelete/);
  assert.equal(r.deleted, false);
  assert.equal(count(t, SET, 0x09, 0x0003), 1, 'one DeleteFile per file (spec §4 R8: if the delete fails, leave the file)');
  assert.match(r.cleanup.deletes[0].reason, /already sent/);
  assert.ok(t.fs.get(NAMES.dir, NAMES.name), 'the WAV is still there');
  assert.deepEqual(r.cleanup.folderAfter, [NAMES.name]);
  assert.ok(r.leftOnOrba.includes(`${NAMES.path} (still there)`));
});

test('R8: Close after the write answers CloseError, and so does the extra Close -> never deleted', async () => {
  const t = mock();
  t.fault(p => isCmd(p, SET, 0x09, 0x0002), { mode: 'reply', reply: [0x01, 0x00, 0x19], times: 2 });
  const h = run(t);
  const { r, e } = await h.go();
  assert.match(e.message, /Close after writing .*CloseError/);
  assert.deepEqual(h.slept, [10000]);
  assert.equal(count(t, SET, 0x09, 0x0003), 0, 'no DeleteFile');
  assert.match(r.cleanup.deletes[0].reason, /may still be open/);
  assert.ok(r.leftOnOrba.some(x => x.includes(NAMES.name)));
});

test('R8: lost ProcessRx reply -> wait 10 s, one extra Close (00), then only one DeleteFile of that file and a listing', async () => {
  const t = mock();
  t.fault(p => isCmd(p, SET, 0x01, 0x0005), { mode: 'drop-reply' });
  const h = run(t);
  const { r, e } = await h.go();
  assert.match(e.message, /ProcessRxBulkTransfer: no reply/);
  assert.deepEqual(h.slept, [10000]);
  assert.equal(r.cleanup.closeAfterAbort.code, 0);
  assert.equal(t.requests.filter(p => isCmd(p, SET, 0x09, 0x0002)).length, 1, 'only the extra Close (no cleanup Close after a timeout)');
  assert.deepEqual(r.cleanup.unfinishedDelete, { deleted: true, dir: NAMES.dir, name: NAMES.name });
  assert.equal(count(t, SET, 0x09, 0x0003), 1, 'exactly one DeleteFile, of the unfinished file');
  const tail = after(t, p => isCmd(p, SET, 0x09, 0x0002));
  assert.equal(tail[0], 'SET 9/3', 'the DeleteFile right after the extra Close');
  assert.ok(tail.slice(1).every(x => ['SET 1/4', 'SET 1/11', 'GET 1/12', 'GET 1/10'].includes(x)), 'then only the read-only listing');
  assert.deepEqual(r.cleanup.folderAfter, []);
  assert.equal(t.fs.get(NAMES.dir, NAMES.name), null);
  assert.deepEqual(r.leftOnOrba, [`${NAMES.dir}/ (the test folder; it stays)`]);
});

test('R8: lost ProcessRx reply and the extra Close gets no reply either -> nothing more is sent', async () => {
  const t = mock();
  t.fault(p => isCmd(p, SET, 0x01, 0x0005), { mode: 'drop-reply' });
  t.fault(p => isCmd(p, SET, 0x09, 0x0002), { mode: 'drop-reply' });
  const h = run(t);
  const { r } = await h.go();
  assert.deepEqual(h.slept, [10000]);
  assert.ok(isCmd(t.requests[t.requests.length - 1], SET, 0x09, 0x0002), 'the extra Close is the last thing sent');
  assert.equal(count(t, SET, 0x09, 0x0003), 0);
  assert.equal(r.cleanup.unfinishedDelete, undefined);
  assert.ok(r.leftOnOrba.some(x => x.includes('(maybe: not checked)')));
});

test('static: the write rung is the only renderer file with a writable session or write calls', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/renderer/filewrite.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.equal((src.match(/new FileSession\(/g) || []).length, 3, 'the writable session, the read-only last look and the read-only load session');
  assert.match(src, /\.\.\.sessionOptions,\s*readOnly: true,\s*enableLoadSound: true,/, 'the load session is read-only');
  assert.equal((src.match(/loadBassPreset\(/g) || []).length, 1, 'one load call site');
  assert.match(src, /if \(flags\.allowSoundLoad !== true\) throw/);
  assert.match(src, /\.\.\.sessionOptions,[\s\S]{0,160}readOnly: false,/);
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, readOnly: true \}\)/);
  assert.match(src, /if \(flags\.allowDeviceWrite !== true\) throw/);
  // no presets, songs or stems, no select or assign, no raw sends
  for (const bad of [/\/Presets/, /\/Songs/, /\/Stems/, /selectPreset/, /\._send\s*\(/, /encodeCommand/, /rollbackPartial/]) assert.doesNotMatch(src, bad, String(bad));
});


test('R8: a lost reply during cleanup also stops sending (sticky): RX status 1, then the cleanup DeleteFile gets no reply', async () => {
  const t = mock();
  t.fault(p => isCmd(p, GET, 0x01, 0x000a), { mode: 'reply', reply: STATUS_FAILED });
  t.fault(p => isCmd(p, SET, 0x09, 0x0003), { mode: 'drop-reply' });
  const h = run(t);
  const { r, e } = await h.go();
  assert.match(e.message, /RX_OP_FAILED/);
  assert.equal(count(t, SET, 0x09, 0x0003), 1);
  assert.deepEqual(after(t, p => isCmd(p, SET, 0x09, 0x0003)), [], 'nothing after the DeleteFile that got no reply');
  assert.equal(r.cleanup.lastLook, undefined);
  assert.deepEqual(h.slept, []);
});

test('R8: RX status 1, then the cleanup Close gets no reply -> wait 10 s, one extra Close, nothing more', async () => {
  const t = mock();
  t.fault(p => isCmd(p, GET, 0x01, 0x000a), { mode: 'reply', reply: STATUS_FAILED });
  t.fault(p => isCmd(p, SET, 0x09, 0x0002), { mode: 'drop-reply' });
  const h = run(t);
  const { r } = await h.go();
  assert.deepEqual(h.slept, [10000]);
  assert.equal(count(t, SET, 0x09, 0x0002), 2, 'the cleanup Close and the one extra Close');
  assert.ok(isCmd(t.requests[t.requests.length - 1], SET, 0x09, 0x0002), 'the extra Close is the last thing sent');
  assert.equal(count(t, SET, 0x09, 0x0003), 0);
  assert.match(r.cleanup.deletes[0].reason, /stopped answering/);
});

test('R8: the write Close answers busy (0x1A) twice -> maybe open: wait, one extra Close, no delete, no listing', async () => {
  const t = mock();
  t.fault(p => isCmd(p, SET, 0x09, 0x0002), { mode: 'reply', reply: [0x01, 0x00, 0x1a], times: 2 });
  const h = run(t);
  const { r, e } = await h.go();
  assert.match(e.message, /Close after writing .*CommsBusy/);
  assert.deepEqual(h.slept, [10000]);
  assert.equal(count(t, SET, 0x09, 0x0002), 2);
  assert.equal(r.cleanup.closeAfterAbort.ok, false);
  assert.equal(count(t, SET, 0x09, 0x0003), 0, 'never a DeleteFile next to a file that may be open');
  assert.equal(r.cleanup.lastLook, undefined, 'no listing either');
  assert.equal(r.transcript.openFile.name, NAMES.name, 'reported as maybe still open');
  assert.ok(h.logs.some(l => /a file may still be open on the Orba/.test(l)));
});

test('R8: the write Close answers busy once, the extra Close answers 00 -> the file is ours: deleted, folder listed', async () => {
  const t = mock();
  t.fault(p => isCmd(p, SET, 0x09, 0x0002), { mode: 'reply', reply: [0x01, 0x00, 0x1a] });
  const h = run(t);
  const { r } = await h.go();
  assert.deepEqual(h.slept, [10000]);
  assert.equal(r.cleanup.closeAfterAbort.ok, true);
  assert.equal(count(t, SET, 0x09, 0x0003), 1);
  assert.deepEqual(r.cleanup.folderAfter, []);
  assert.equal(t.fs.get(NAMES.dir, NAMES.name), null);
});

test('R8: the read-back Close answers busy -> no DeleteFile until a Close answered 00', async () => {
  const t = mock();
  let n = 0;
  t.fault(p => isCmd(p, SET, 0x09, 0x0002) && ++n === 2, { mode: 'reply', reply: [0x01, 0x00, 0x1a] });   // 1st = write Close, 2nd = read-back Close
  const h = run(t);
  const { r } = await h.go();
  assert.deepEqual(h.slept, [10000]);
  const ops = t.requests.filter(p => isCmd(p, SET, 0x09, 0x0002) || isCmd(p, SET, 0x09, 0x0003)).map(p => p[3]);
  assert.deepEqual(ops, [0x02, 0x02, 0x02, 0x03], 'write Close, read Close (busy), extra Close (00), then DeleteFile');
  assert.equal(r.deleted, true);
});

test('R8: the RX status watchdog (Orba busy) -> no Close at once: wait 10 s, then one Close, then cleanup', async () => {
  const t = mock({ rxBusyPolls: 1e9 });
  const h = run(t, { sessionOptions: { timeoutMs: 60, statusWatchdogMs: 20 } });
  const { e } = await h.go();
  assert.match(e.message, /RX status watchdog/);
  assert.deepEqual(h.slept, [10000]);
  const next = after(t, p => isCmd(p, SET, 0x01, 0x0005)).filter(x => x !== 'GET 1/a');
  assert.equal(next[0], 'SET 9/2', 'the first thing after the busy polls is the one Close, sent after the wait');
});

test('R8: the test-folder mkdir gets no reply -> reported as maybe there, nothing more sent', async () => {
  const t = mock();
  let n = 0;
  t.fault(p => isCmd(p, SET, 0x09, 0x0008) && ++n === 2, { mode: 'drop-reply' });
  const { r } = await run(t).go();
  assert.ok(t.fs.getDir(NAMES.dir), 'the simulated Orba made it');
  assert.deepEqual(r.leftOnOrba, [`${NAMES.dir}/ (maybe: its mkdir got no clear answer; not checked)`]);
  assert.deepEqual(after(t, p => isCmd(p, SET, 0x09, 0x0008) && slotText(p.slice(4, 132)) === NAMES.dir), []);
});

test('R8: the test-folder mkdir acts but answers garbage -> a read-only look settles it', async () => {
  const t = mock();
  const wrap = { request: async (payload, opts) => { const reply = await t.request(payload, opts); const p = Array.from(payload); return isCmd(p, SET, 0x09, 0x0008) && slotText(p.slice(4, 132)) === NAMES.dir ? [0x01, 0x00] : reply; } };
  const { r } = await run(t, { transport: wrap }).go();
  assert.equal(r.cleanup.folderExists, true);
  assert.deepEqual(r.leftOnOrba, [`${NAMES.dir}/ (the test folder; it stays)`]);
});

test('Artiphon Connect check: real files-* runs are refused while it runs or when the check fails', async () => {
  const { createRequire } = await import('node:module');
  const { connectCheck } = createRequire(import.meta.url)('../src/main/automation.js');
  const running = () => '"Artiphon Connect.exe","4242","Console","1","180,000 K"\r\n';
  const none = () => 'INFO: No tasks are running which match the specified criteria.\r\n';
  assert.match(connectCheck({ selftest: 'files-write-tiny' }, running), /Artiphon Connect is running/);
  assert.match(connectCheck({ selftest: 'files-list' }, running), /Artiphon Connect is running/);
  assert.equal(connectCheck({ selftest: 'files-write-tiny' }, none), null);
  assert.match(connectCheck({ selftest: 'files-write-tiny' }, () => { throw new Error('no tasklist'); }), /could not check/);
  assert.equal(connectCheck({ selftest: 'files-write-tiny', mock: true }, running), null);
  assert.equal(connectCheck({ selftest: 'read' }, running), null);
});
