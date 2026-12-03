// File transfer (docs/SOUND-TRANSFER-SPEC.md, rung R0): golden frames, whitelist, field guards,
// round trips on the simulated filesystem, never-overwrite, own-file deletes, timeouts, and proof that
// the hardware self-tests R2-R7 are read-only. No hardware.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  FileSession, encodeCommand, WHITELIST, isWhitelisted, crc16arc, field, fileFields, pathField, checkFile,
  rxMessages, chunkImages, readRequest, parseListing, encodeListing, errorName, ERR, joinPath, LIMITS,
  deleteAllowedByPolicy, GET, SET,
} from '../src/core/files.js';
import { createRequire } from 'node:module';
import { MockTransport, MockFs, withCrc, mockText } from '../src/core/mock.js';
import { backupDevice, MemoryBackupStore, diskPath } from '../src/core/backup.js';
import { createFileTests, fileTestPlanError, R5_FILE, LIST_ORDER } from '../src/renderer/filetests.js';
import { crc16 } from '../src/core/vendor/orba-protocol.js';
import { OrbaTransport } from '../src/core/transport.js';
import { REGISTERS, SCALE_COMMIT, TRANSPORT, SELECT_COMMIT, PAD_TABLES } from '../src/core/registers.js';

const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join(' ');
const ascii = s => Array.from(s, c => c.charCodeAt(0));
const slot = s => { const a = ascii(s); while (a.length < 128) a.push(0); return a; };
const pattern = n => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);
const mock = (files = {}) => new MockTransport({ files: { latencyMs: 0, ...files } });
const isCmd = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;
const count = (t, cmd, group, param) => t.requests.filter(p => isCmd(p, cmd, group, param)).length;
const MUTATING = [[SET, 0x09, 0x0001], [SET, 0x09, 0x0003], [SET, 0x09, 0x0008], [SET, 0x01, 0x0005]];

const D = '/SamplePools/User/INCEPTION_ec8e4eff10374af990d30cdc01cbcb46';
const N = 'INCEPTION0_d348d15b927e45f69ad1c4843818f0b8.wav';
const BASS = '/Presets/Bass';
const B1981 = '1981_2e7c0249d3f44ff5b098ddb16506e3ec.artipreset';
const NEWP = 'Test_0123456789abcdef0123456789abcdef.artipreset';

// ---- CRC -----------------------------------------------------------------------------------------
test('CRC-16/ARC: check value 0xBB3D, CRC(FF) = 0x4040, same as the frame CRC', () => {
  assert.equal(crc16arc(ascii('123456789')), 0xbb3d);
  assert.equal(crc16arc([0xff]), 0x4040);          // the value 1.0.8 listed for every file Connect wrote (N4)
  assert.equal(crc16arc([]), 0);
  const r = pattern(5000);
  assert.equal(crc16arc(r), crc16(r));
  assert.equal(crc16arc(withCrc(pattern(300), 64520)), 64520);
});

// ---- golden frames (spec §2.6 byte example, §2.7, §2.8) -------------------------------------------
test('golden: the §2.6 example frames, built from the encoder', () => {
  assert.equal(D.length, 60); assert.equal(N.length, 47); assert.equal(joinPath(D, N).length, 108);
  const open = encodeCommand(SET, 0x09, 0x0001, fileFields(D, N));
  assert.deepEqual(open, [0x03, 0x09, 0x00, 0x01, ...slot(D), ...slot(N)]);
  assert.equal(open.length, 260);

  const wav = pattern(659074);
  const images = chunkImages(wav);
  assert.equal(images.length, 1308);
  assert.equal(hex(images[0].slice(0, 8)), 'f8 01 00 00 00 00 00 00');
  assert.equal(hex(images[1].slice(0, 8)), 'f8 01 00 00 f8 01 00 00');   // "next chunk header F8 01 00 00 F8 01 00 00"
  assert.equal(hex(images.at(-1).slice(0, 8)), '5a 01 00 00 28 0d 0a 00'); // the last with len 346 at 1307 * 504
  assert.equal(images.at(-1).length, 8 + 346);
  for (const img of images) assert.ok(img.length <= 512);

  const msgs = rxMessages(0x000c, images[0]);
  assert.equal(msgs.length, 2);
  const m0 = encodeCommand(SET, 0x01, 0x0004, msgs[0]);
  assert.equal(m0.length, 505);                       // 504 after the cmd byte
  assert.equal(hex(m0.slice(0, 16)), '03 01 00 04 00 00 00 0c f8 01 00 00 00 00 00 00');
  assert.deepEqual(m0.slice(16), Array.from(wav.slice(0, 489)));   // <wav[0..488]>, chunk bytes 0..496
  const m1 = encodeCommand(SET, 0x01, 0x0004, msgs[1], { rxType: 0x000c });   // the rest of a file chunk
  assert.equal(hex(m1.slice(0, 6)), '03 01 00 04 01 f1');          // offset 497
  assert.deepEqual(m1.slice(6), Array.from(wav.slice(489, 504)));  // <wav[489..503]>, chunk bytes 497..511
  assert.equal(hex(encodeCommand(SET, 0x01, 0x0005)), '03 01 00 05');
  assert.equal(hex(encodeCommand(GET, 0x01, 0x000a)), '02 01 00 0a');
  assert.equal(hex(encodeCommand(SET, 0x09, 0x0002)), '03 09 00 02');

  // §2.7 read request and §2.8 listing request (143 bytes after the cmd byte, one message)
  assert.equal(hex(encodeCommand(SET, 0x01, 0x0004, rxMessages(0x000c, readRequest(0, 0))[0])), '03 01 00 04 00 00 00 0c 00 00 00 00 00 00 00 00');
  const ls = rxMessages(0x000d, [...readRequest(0, 0), ...pathField(BASS)]);
  assert.equal(ls.length, 1);
  const lsFrame = encodeCommand(SET, 0x01, 0x0004, ls[0]);
  assert.equal(lsFrame.length - 1, 143);
  assert.equal(hex(lsFrame.slice(0, 16)), '03 01 00 04 00 00 00 0d 00 00 00 00 00 00 00 00');
  assert.deepEqual(lsFrame.slice(16), slot(BASS));
  assert.equal(hex(encodeCommand(SET, 0x01, 0x0011)), '03 01 00 11');
  assert.equal(hex(encodeCommand(GET, 0x01, 0x0012)), '02 01 00 12');
  assert.equal(hex(encodeCommand(GET, 0x01, 0x0010)), '02 01 00 10');
});

test('golden: the write sequence equals B\'s example_write.py byte for byte (sizes 0, 1, 504, 505, 1200)', async () => {
  // python -I golden_driver.py example_write.py: count, message lengths, SHA-256 of one hex line per payload.
  const GOLDEN = {
    0: [5, '260,16,4,4,4', 'b20c970cd5f2c6f8e96f04c1fb58515c9212b34a340b36693a730e2964f86208'],
    1: [5, '260,17,4,4,4', '71ff4cb93fc02b616ecfe1599a6e01ff1d7f9578dceca1ea1f1fc30ebb8a3fd1'],
    504: [6, '260,505,21,4,4,4', '6f0fc4afb800e164414b64fda473c786dc83d71248344d1528285f834d37b1aa'],
    505: [9, '260,505,21,4,4,17,4,4,4', '6be01805e6a09d36fe3098c59e819712d19ed5fd6632c936db6cf56dfb743a70'],
    1200: [13, '260,505,21,4,4,505,21,4,4,208,4,4,4', '56178f25d6365d6d378c090cef472eecf470b1813b2ad8e186817f78d0a9781c'],
  };
  for (const [size, [n, lens, sha]] of Object.entries(GOLDEN)) {
    const t = mock({ rxBusyPolls: 0 });   // one status poll per chunk, as in the generator
    t.fs.mkdirp(D);
    const s = new FileSession(t, { timeoutMs: 200 });
    const r = await s.writeFile(D, N, pattern(Number(size)), { allowWrite: true });
    assert.equal(r.ok, true);
    const a = t.requests.findIndex(p => isCmd(p, SET, 0x09, 0x0001));
    const b = t.requests.findIndex((p, i) => i > a && isCmd(p, SET, 0x09, 0x0002));
    const seq = t.requests.slice(a, b + 1);
    assert.equal(seq.length, n, `size ${size}`);
    assert.equal(seq.map(p => p.length).join(','), lens, `size ${size}`);
    assert.equal(createHash('sha256').update(seq.map(p => Buffer.from(p).toString('hex')).join('\n')).digest('hex'), sha, `size ${size}`);
  }
});

// ---- whitelist -------------------------------------------------------------------------------------
test('whitelist is exactly spec §2.13', () => {
  const keys = WHITELIST.map(e => `${e.cmd}:${e.group.toString(16)}/${e.param.toString(16).padStart(4, '0')}`).sort();
  assert.deepEqual(keys, [
    '2:1/000a', '2:1/0010', '2:1/0012', '2:1/001e', '2:3/000f', '2:3/0017', '2:3/001b', '2:3/002c', '2:3/002d', '2:3/002e', '2:3/0032', '2:9/0006',
    '3:1/0004', '3:1/0005', '3:1/0011', '3:3/0022', '3:3/0027', '3:9/0000', '3:9/0001', '3:9/0002', '3:9/0003', '3:9/0008',
  ]);
  assert.ok(Object.isFrozen(WHITELIST) && WHITELIST.every(Object.isFrozen));
});

test('dangerous group-1 and never-used group-9 commands throw before anything is sent', async () => {
  const DANGER = [[0x01, 0x02], [0x01, 0x07], [0x01, 0x0f], [0x01, 0x13], [0x09, 0x04], [0x09, 0x05], [0x09, 0x09], [0x09, 0x0a]];
  for (const [g, p] of DANGER) {
    for (const cmd of [SET, GET]) {
      assert.equal(isWhitelisted(cmd, g, p), false);
      assert.throws(() => encodeCommand(cmd, g, p, []), /whitelist/);
      assert.throws(() => encodeCommand(cmd, g, p, new Array(512).fill(0)), /whitelist/);
    }
  }
  // Every group-1 SET other than the three bulk registers is refused.
  for (let p = 0; p < 0x100; p++) if (![0x04, 0x05, 0x11].includes(p)) assert.throws(() => encodeCommand(SET, 0x01, p, []), /whitelist/, `01/${p}`);
  assert.throws(() => encodeCommand('3', 0x09, 0x0002), /whitelist/);   // no loose types
  // Through a session: refused, and the transport never saw a byte.
  const t = mock();
  const s = new FileSession(t);
  for (const [g, p] of DANGER) await assert.rejects(s._send(SET, g, p, []), /whitelist/);
  assert.equal(t.requests.length, 0);
  assert.equal(s.stopped, null);   // a refusal is not a device problem
});

test('encoder shape checks: types, sizes, slots, gates, read-only', () => {
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 0, 0x00, 0x03, 1, 2, 3]), /not a file type/);   // synth-patch type
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 0, 0x00, 0x0c, ...new Array(498).fill(0)]), /limit 504/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0x01, 0xf8, ...new Array(20).fill(0)], { rxType: 0x000c }), /past the 512/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 0]), /needs/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0005, [1]), /no data/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0002, [0]), /no data/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, slot('/Presets')), /exactly/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, [...slot('/Presets'), ...slot('x').slice(0, 127), 1]), /slot/);
  const spill = new Array(128).fill(0x41);   // 128 bytes and no NUL: would spill into the next slot (K5)
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, [...slot('/Presets'), ...spill]), /slot/);
  const afterNul = slot('/Presets'); afterNul[100] = 0x41;
  assert.throws(() => encodeCommand(SET, 0x09, 0x0008, afterNul), /after its NUL/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, [...slot('/Presets'), ...slot('a b.artipreset')]), /D10/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0008, slot('/')), /of '\/'/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, [...slot('Presets'), ...slot('x.wav')]), /start with/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 0, 0, 0x0d, ...readRequest(0, 0), ...slot('/a/')]), /end with/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 0, 0, 0x0c, 300]), /bytes/);
  // GetFileCRC only with its gate (rung R6)
  assert.throws(() => encodeCommand(GET, 0x09, 0x0006, fileFields(BASS, B1981)), /gated/);
  assert.equal(encodeCommand(GET, 0x09, 0x0006, fileFields(BASS, B1981), { gates: { getFileCrc: true } }).length, 260);
  // read-only: the four mutating commands cannot be encoded; RX holds only read requests
  for (const [cmd, g, p] of MUTATING) {
    const data = p === 0x0001 || p === 0x0003 ? fileFields(BASS, NEWP) : p === 0x0008 ? pathField('/Songs/X') : [];
    assert.ok(encodeCommand(cmd, g, p, data));
    assert.throws(() => encodeCommand(cmd, g, p, data, { readOnly: true }), /read-only/);
  }
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, rxMessages(0x0c, chunkImages(pattern(100))[0])[0], { readOnly: true }), /read-only/);
  assert.ok(encodeCommand(SET, 0x01, 0x0004, rxMessages(0x0c, readRequest(502, 0))[0], { readOnly: true }));
});

// ---- fields and paths (§2.2, §3.2, D10) -------------------------------------------------------------
test('field and path guards', () => {
  assert.equal(field('a'.repeat(127)).length, 128);
  assert.throws(() => field('a'.repeat(128)), /127/);
  assert.throws(() => field(''), /empty/);
  assert.throws(() => field('a\0b'), /NUL/);
  assert.deepEqual(field('/Presets').slice(0, 9), [...ascii('/Presets'), 0]);
  // full path at most 108 characters
  const dir = '/SamplePools/User/' + 'A'.repeat(42);        // 60
  assert.equal(checkFile(dir, 'B'.repeat(47)).length, 108);
  assert.throws(() => checkFile(dir, 'B'.repeat(48)), /108/);
  assert.throws(() => pathField('/' + 'a'.repeat(108)), /108/);
  // characters outside the allowed set
  for (const bad of ['a b.wav', 'a/b.wav', 'a\\b.wav', 'a*b.wav', 'é.wav', 'a:b', 'a"b', 'a?b', 'a~b', 'a+b', 'a,b']) assert.throws(() => fileFields(BASS, bad), /D10|'\/'/, bad);
  assert.ok(fileFields(BASS, '0-9_AZaz!@#$%^&().artipreset'));
  // reserved names
  for (const bad of ['._x.artipreset', 'tmp_x.artipreset', 'TMP_x.artipreset', 'DefaultSavedSong.artisong', 'defaultsavedsong2.artisong', '.', '..', '...']) assert.throws(() => fileFields('/Songs', bad), /starts with|dots/, bad);
  assert.throws(() => pathField('/SamplePools/tmp_x'), /tmp_/);
  // folder shape
  for (const bad of ['Presets', '/Presets/', '//Presets', '/Presets//Bass', '/Presets/../x', '', '/Presets/./Bass']) assert.throws(() => pathField(bad), /start with|end with|empty|dots|non-empty/, bad);
  assert.deepEqual(pathField('/'), slot('/'));
  assert.equal(joinPath('/', 'x.txt'), '/x.txt');
});

// ---- listing ---------------------------------------------------------------------------------------
test('listing: name\\0 + attr u16 BE + crc u16 BE, flags, padding, truncation', () => {
  const entries = [{ name: 'Bass', attr: 0x01, crc: 0 }, { name: 'x.artipreset', attr: 0x12, crc: 0x15ff }];
  const bytes = encodeListing(entries);
  assert.equal(hex(bytes.slice(0, 9)), '42 61 73 73 00 00 01 00 00');
  const back = parseListing([...bytes, 0, 0, 0]);
  assert.deepEqual(back.map(e => [e.name, e.dir, e.attr, e.crc]), [['Bass', true, 1, 0], ['x.artipreset', false, 0x12, 0x15ff]]);
  assert.deepEqual(back[1].flags, ['READONLY', 'ARCHIVE']);
  assert.throws(() => parseListing(bytes.slice(0, -1)), /truncated/);
  assert.throws(() => parseListing([0, 0x41, 0]), /empty name/);
  assert.deepEqual(parseListing([]), []);
});

// ---- round trips on the simulated Orba --------------------------------------------------------------
test('list and read on the mock: CRCs are real CRC-16/ARC, multi-window and odd TX slices', async () => {
  // The last: a device that takes Connect's 143-byte listing message but nothing longer, with the
  // session at the 128-byte R9 fallback. Requests still go as one message each (only chunks split).
  for (const [files, maxMessage] of [[{}, 504], [{ txSlice: 37, firstReplyPad: 2, rxBusyPolls: 3, txBusyPolls: 2 }, 504], [{ firstReplyPad: 0 }, 504], [{ maxMessage: 143 }, 128]]) {
    const t = mock(files);
    const s = new FileSession(t, { timeoutMs: 200, maxMessage });
    const list = await s.listDirectory(BASS);
    for (const e of list) assert.equal(e.crc, crc16arc(t.fs.get(BASS, e.name).data));
    assert.ok(list.some(e => e.name === 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset' && e.crc === 64520));
    const data = await s.readFile(BASS, B1981);
    assert.equal(data.length, 1500);                     // 502 + 502 + 496: three windows
    assert.deepEqual(data, t.fs.get(BASS, B1981).data);
    assert.equal(crc16arc(data), 5631);
    const root = await s.listDirectory('/');
    assert.deepEqual(root.filter(e => e.dir).map(e => e.name), ['Presets', 'SamplePools', 'Songs', 'Stems']);
    assert.equal(t.openFile, null, 'Close was sent');
    assert.equal(t.rejected.length, 0);
    for (const [cmd, g, p] of MUTATING) assert.equal(count(t, cmd, g, p), 0);
    const rx = t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004));
    assert.ok(rx.every(p => p[4] === 0 && p[5] === 0), 'every request is one message at offset 0');
    assert.ok(rx.every(p => p.length - 1 === 143 || p.length - 1 === 15), 'a listing request (143) or an 8-byte window request (15)');
    assert.equal(rx.filter(p => p.length - 1 === 143).length, 2, 'two listings, each one 143-byte message');
  }
});

test('first reply of a pull: the three known forms pass, any other shape stops the session (D11)', async () => {
  for (const pad of [8, 2, 0]) {
    const s = new FileSession(mock({ firstReplyPad: pad }), { timeoutMs: 200, readOnly: true });
    assert.ok((await s.listDirectory(BASS)).length > 0, `pad ${pad}`);
  }
  for (const pad of [[0, 0, 0, 0, 0, 0, 0, 1], [0, 0, 0, 0, 0, 0], [1, 0], 4, 9]) {
    const t = mock({ firstReplyPad: pad });
    const s = new FileSession(t, { timeoutMs: 200, readOnly: true });
    await assert.rejects(s.listDirectory(BASS), /first reply is \d+ bytes/, `pad ${JSON.stringify(pad)}`);
    assert.ok(s.stopped, 'the session stops');
    await assert.rejects(s.listDirectory(BASS), /stop/i, 'and refuses the next op');
  }
});

test('write round trips: multi-chunk (> 2 chunks), 0-byte, 128-byte messages; listing shows 0x4040 but read-back verifies', async () => {
  for (const [size, maxMessage] of [[2000, 504], [0, 504], [1, 504], [504, 504], [1513, 128]]) {
    const t = mock({ maxMessage: Math.max(maxMessage, 143) });   // the R9 fallback device still takes the 143-byte listing
    const s = new FileSession(t, { timeoutMs: 200, maxMessage });
    const bytes = pattern(size);
    const r = await s.writeFile(BASS, NEWP, bytes, { allowWrite: true });
    assert.deepEqual({ ok: r.ok, readBackEqual: r.readBackEqual, listed: r.listed, listingCrc: r.listingCrc, size: r.size }, { ok: true, readBackEqual: true, listed: true, listingCrc: 0x4040, size }, `size ${size}`);
    assert.deepEqual(t.fs.get(BASS, NEWP).data, bytes);
    assert.equal(count(t, SET, 0x01, 0x0005), Math.max(1, Math.ceil(size / 504)));   // one ProcessRx per chunk
    assert.equal(t.fs.get(BASS, `tmp_${NEWP}`), null, 'no tmp_ left behind');
    assert.equal(t.rejected.length, 0);
  }
  // a 0-byte file already on the device reads back as 0 bytes
  const t = mock();
  t.fs.addFile('/Stems', 'Empty_00000000000000000000000000000000.artistem', []);
  assert.equal((await new FileSession(t).readFile('/Stems', 'Empty_00000000000000000000000000000000.artistem')).length, 0);
});

test('never overwrite: a fresh listing refuses existing names (any case); Close 0x12 is never "ours"', async () => {
  const t = mock();
  const s = new FileSession(t, { timeoutMs: 200 });
  const before = t.fs.get(BASS, B1981).data;
  for (const name of [B1981, B1981.toUpperCase().replace('.ARTIPRESET', '.artipreset')]) {
    await assert.rejects(s.writeFile(BASS, name, pattern(10), { allowWrite: true }), /already exists/);
  }
  assert.equal(count(t, SET, 0x09, 0x0001), 0, 'no OpenForWrite');
  assert.equal(s.stopped, null);
  assert.deepEqual(t.fs.get(BASS, B1981).data, before);
  // If the device still says FileExists on Close (a name the listing missed), the file is not ours to delete.
  t.fault(MockTransport.match(SET, 0x09, 0x0002), { mode: 'reply', reply: [0x01, 0x00, 0x12] });
  const err = await s.writeFile(BASS, NEWP, pattern(10), { allowWrite: true }).catch(e => e);
  assert.equal(err.codeName, 'FileExists');
  assert.equal(err.partial, null);
  const s2 = new FileSession(t);
  await assert.rejects(s2.deleteFile(BASS, NEWP, { allowWrite: true }), /not written by this session/);
});

test('writes need allowWrite: true and a writable session; nothing is sent otherwise', async () => {
  const t = mock();
  const s = new FileSession(t);
  for (const opts of [undefined, {}, { allowWrite: 'yes' }, { allowWrite: 1 }]) {
    await assert.rejects(s.writeFile(BASS, NEWP, [1], opts), /allowWrite/);
    await assert.rejects(s.mkdir('/Songs/X', opts), /allowWrite/);
    await assert.rejects(s.deleteFile(BASS, NEWP, opts), /allowWrite/);
  }
  const ro = new FileSession(t, { readOnly: true });
  await assert.rejects(ro.writeFile(BASS, NEWP, [1], { allowWrite: true }), /read-only/);
  await assert.rejects(ro.mkdir('/Songs/X', { allowWrite: true }), /read-only/);
  await assert.rejects(ro.deleteFile(BASS, B1981, { allowWrite: true }), /read-only/);
  await assert.rejects(ro._send(SET, 0x01, 0x0005), /read-only/);
  assert.equal(t.requests.length, 0);
});

test('delete only files this session wrote, and only inside Connect\'s delete whitelist (D9)', async () => {
  const t = mock();
  const s = new FileSession(t, { timeoutMs: 200 });
  await assert.rejects(s.deleteFile(BASS, B1981, { allowWrite: true }), /not written by this session/);
  assert.ok((await s.writeFile(BASS, NEWP, pattern(700), { allowWrite: true })).ok);
  assert.deepEqual(await s.deleteFile(BASS, NEWP, { allowWrite: true }), { deleted: true });
  assert.equal(t.fs.get(BASS, NEWP), null);
  await assert.rejects(s.deleteFile(BASS, NEWP, { allowWrite: true }), /not written by this session/);   // once only
  // An own WAV in a user pool: Connect never deletes WAVs (F3), so neither does this.
  const pool = '/SamplePools/User/Foo_0123456789abcdef0123456789abcdef';
  assert.equal(await s.mkdir('/SamplePools/User', { allowWrite: true, existsOk: true }), 'exists');   // 0x12 (D8)
  assert.equal(await s.mkdir(pool, { allowWrite: true }), 'created');
  await s.writeFile(pool, 'Foo0_0123456789abcdef0123456789abcdef.wav', pattern(64), { allowWrite: true });
  await assert.rejects(s.deleteFile(pool, 'Foo0_0123456789abcdef0123456789abcdef.wav', { allowWrite: true }), /delete whitelist/);
  // The rung R8 test WAV is the one exception.
  const test8 = '/SamplePools/User/O2STEST_0123456789abcdef0123456789abcdef';
  assert.equal(await s.mkdir(test8, { allowWrite: true }), 'created');
  const wav = 'O2STEST0_0123456789abcdef0123456789abcdef.wav';
  assert.equal(joinPath(test8, wav).length, 104);
  await s.writeFile(test8, wav, pattern(64), { allowWrite: true });
  assert.deepEqual(await s.deleteFile(test8, wav, { allowWrite: true }), { deleted: true });
  assert.equal(deleteAllowedByPolicy('/Songs', 'Metadata.skeleton'), true);
  assert.equal(deleteAllowedByPolicy('/Stems', 'a_0123456789abcdef0123456789abcdef.artistem'), true);
  assert.equal(deleteAllowedByPolicy('/Presets/Bass', 'a.wav'), false);
  assert.equal(t.rejected.length, 0);
});

test('mkdir: 0x12 is "exists" only when the caller says so; other codes decode by name', async () => {
  const t = mock();
  const s = new FileSession(t, { timeoutMs: 200 });
  assert.equal(await s.mkdir('/Songs/New', { allowWrite: true }), 'created');
  assert.equal(await s.mkdir('/Songs/New', { allowWrite: true, existsOk: true }), 'exists');
  const e1 = await s.mkdir('/Songs/New', { allowWrite: true }).catch(e => e);
  assert.equal(e1.codeName, 'FileExists');
  assert.ok(s.stopped);
  const s2 = new FileSession(t);
  const e2 = await s2.mkdir('/Nope/Deeper', { allowWrite: true }).catch(e => e);
  assert.equal(e2.codeName, 'DirectoryNotFound');
  assert.equal(errorName(0x12), 'FileExists'); assert.equal(errorName(0x0f), 'FileNotFound'); assert.equal(errorName(0x11), 'DirectoryExists');
  assert.equal(errorName(0x0d), 'BulkTransferBusy'); assert.equal(errorName(0x1c), 'FeatureLocked'); assert.equal(ERR.NoOpenFile, 0x10);
  const e3 = await new FileSession(t).readFile(BASS, 'Missing_0123456789abcdef0123456789abcdef.artipreset').catch(e => e);
  assert.equal(e3.codeName, 'FileNotFound');
});

// ---- timeouts and aborts (§2.10, K9) -----------------------------------------------------------------
test('a lost ProcessRx reply aborts: no resend, no further frames, Close only via closeAfterAbort (once)', async () => {
  const t = mock();
  const s = new FileSession(t, { timeoutMs: 15 });
  t.fault(MockTransport.match(SET, 0x01, 0x0005), { mode: 'drop-reply' });
  const err = await s.writeFile(BASS, NEWP, pattern(2000), { allowWrite: true }).catch(e => e);
  assert.equal(err.kind, 'timeout');
  assert.equal(count(t, SET, 0x01, 0x0005), 1, 'ProcessRx sent exactly once');
  assert.equal(count(t, SET, 0x09, 0x0002), 0, 'no Close right after a timeout (stop sending, §4)');
  assert.ok(s.stopped);
  assert.deepEqual(s.openFile, { mode: 'write', dir: BASS, name: NEWP, confirmed: true });
  const n = t.requests.length;
  await assert.rejects(s.listDirectory('/'), /stopped/);
  assert.equal(t.requests.length, n);
  const c = await s.closeAfterAbort();
  assert.equal(c.sent, true);
  assert.equal(count(t, SET, 0x09, 0x0002), 1);
  await assert.rejects(s.closeAfterAbort(), /already used|no file/);
  assert.equal(count(t, SET, 0x09, 0x0002), 1);
});

test('a lost Close reply on a read aborts without a resend; closeAfterAbort accepts NoOpenFile', async () => {
  const t = mock();
  const s = new FileSession(t, { timeoutMs: 15 });
  t.fault(MockTransport.match(SET, 0x09, 0x0002), { mode: 'drop-reply' });
  await assert.rejects(s.readFile(BASS, B1981), /no reply/);
  assert.equal(count(t, SET, 0x09, 0x0002), 1);
  const c = await s.closeAfterAbort();   // the mock acted on the first Close, so this answers 0x10
  assert.deepEqual([c.code, c.codeName, c.ok], [0x10, 'NoOpenFile', true]);
});

test('an RxBulkTransfer block is the only thing resent, and only up to rxResends', async () => {
  const t = mock();
  const s = new FileSession(t, { timeoutMs: 15, rxResends: 1 });
  t.fault(MockTransport.match(SET, 0x01, 0x0004), { mode: 'drop-reply', times: 1 });
  const r = await s.writeFile(BASS, NEWP, pattern(1200), { allowWrite: true });
  assert.equal(r.ok, true);
  assert.equal(s.counts.resends, 1);
  assert.deepEqual(t.fs.get(BASS, NEWP).data, pattern(1200));   // idempotent by offset
  const t2 = mock();
  const s2 = new FileSession(t2, { timeoutMs: 15, rxResends: 1 });
  t2.fault(MockTransport.match(SET, 0x01, 0x0004), { mode: 'drop-request', times: 2 });
  await assert.rejects(s2.listDirectory(BASS), /no reply/);
  assert.equal(count(t2, SET, 0x01, 0x0004), 2);
  // the single send point refuses a resend of anything else
  for (const [cmd, g, p] of [[SET, 0x01, 0x0005], [SET, 0x01, 0x0011], [SET, 0x09, 0x0002], [GET, 0x01, 0x000a]]) {
    await assert.rejects(new FileSession(mock())._send(cmd, g, p, [], { resend: 1 }), /never resent/);
  }
  // every other command goes out once with retries: 0, even through a transport that would retry
  const seen = [];
  const s3 = new FileSession({ request: (p, o) => { seen.push(o); return Promise.reject(new Error('timeout')); } }, { timeoutMs: 5 });
  await assert.rejects(s3.getCounters(), /no reply/);
  assert.deepEqual(seen, [{ timeout: 5, retries: 0 }]);
});

test('unexpected replies, TX failure and the status watchdog abort (and a read closes once)', async () => {
  let t = mock();
  t.fault(MockTransport.match(SET, 0x01, 0x0011), { mode: 'reply', reply: [0x02, 0x01, 0x00, 0x11] });
  let s = new FileSession(t, { timeoutMs: 50 });
  let e = await s.readFile(BASS, B1981).catch(x => x);
  assert.equal(e.kind, 'protocol');
  assert.equal(count(t, SET, 0x09, 0x0002), 1, 'one cleanup Close while the device still answers');
  assert.equal(t.openFile, null);

  t = mock();
  t.fault(MockTransport.match(GET, 0x01, 0x0012), { mode: 'reply', reply: [0x02, 0x01, 0x00, 0x12, 0x01] });
  e = await new FileSession(t).listDirectory(BASS).catch(x => x);
  assert.match(e.message, /TX_OP_FAILED/);

  t = mock({ rxBusyPolls: 1e9 });
  s = new FileSession(t, { statusWatchdogMs: 20 });
  e = await s.writeFile(BASS, NEWP, pattern(10), { allowWrite: true }).catch(x => x);
  assert.match(e.message, /watchdog/);
  assert.deepEqual(e.partial, { dir: BASS, name: NEWP });
  // rollback (§4 R8/R10): no Close into a write the Orba said it is still busy with (the caller waits
  // 10 s first); then the one extra Close commits the partial file, and it is deleted once
  assert.equal(count(t, SET, 0x09, 0x0002), 0, 'no Close right after the watchdog');
  assert.ok(s.openFile);
  assert.equal((await s.closeAfterAbort()).code, 0);
  assert.ok(t.fs.get(BASS, NEWP));
  assert.deepEqual(await s.rollbackPartial(), { deleted: true, dir: BASS, name: NEWP });
  assert.equal(t.fs.get(BASS, NEWP), null);

  t = mock({ firstReplyPad: 0 });
  t.fault(MockTransport.match(GET, 0x01, 0x0010), { mode: 'reply', reply: [0x02, 0x01, 0x00, 0x10, 9, 0, 0, 0, 0, 0] });
  e = await new FileSession(t).listDirectory(BASS).catch(x => x);
  assert.match(e.message, /first reply is 10 bytes .*expected \[total LE32\]/);   // 6 injected + the real 4

  // a device that cannot take 497-byte messages answers BulkTransferOverflow: abort (at the chunk, after the 143-byte listing went through)
  t = mock({ maxMessage: 143 });
  e = await new FileSession(t).writeFile(BASS, NEWP, pattern(600), { allowWrite: true }).catch(x => x);
  assert.equal(e.codeName, 'BulkTransferOverflow');
  assert.equal(count(t, SET, 0x09, 0x0001), 1, 'the listing passed; the 504-byte chunk message overflowed');
});

test('one operation at a time', async () => {
  const t = mock();
  const s = new FileSession(t);
  const a = s.listDirectory(BASS);
  await assert.rejects(s.listDirectory('/Songs'), /busy/);
  await a;
});

// ---- state registers (§2.11) ------------------------------------------------------------------------
test('counters, engine version (InvalidParameterId = unsupported) and preset CRCs', async () => {
  const t = mock();
  const s = new FileSession(t);
  const c = await s.getCounters();
  assert.deepEqual(Object.keys(c), ['preset', 'song', 'samplePool', 'stem']);
  assert.equal(c.preset.value, 8);
  assert.deepEqual(await s.getEngineVersion(), { supported: false, error: 'InvalidParameterId' });
  const crcs = await s.getPresetCrcs();
  assert.deepEqual(crcs.u16be, [0xf6eb, 0xfc08, 0xdbae, 0xbd2c]);
  const v = await new FileSession(mock({ engineVersion: [1, 8] })).getEngineVersion();
  assert.deepEqual([v.supported, v.dotted], [true, '1.8']);
  await assert.rejects(s.getFileCrc(BASS, B1981), /gated|R6/);
  assert.equal(await new FileSession(t, { enableGetFileCrc: true }).getFileCrc(BASS, B1981), 5631);
});

// ---- the simulated Orba rejects what the app must never send -----------------------------------------
test('mock: non-whitelisted group-1 SETs and never-used group-9 ops get InvalidParameterId', async () => {
  const t = mock();
  for (const p of [0x02, 0x07, 0x0f, 0x13, 0x15]) assert.deepEqual(await t.request([0x03, 0x01, 0x00, p, 0]), [0x01, 0x00, 0x02]);
  for (const p of [0x04, 0x05, 0x07, 0x09, 0x0a]) assert.deepEqual(await t.request([0x03, 0x09, 0x00, p, ...new Array(512).fill(0)]), [0x01, 0x00, 0x02]);
  assert.equal(t.rejected.length, 10);
  assert.deepEqual(await t.request([0x03, 0x01, 0x00, 0x0b, 0x01]), [0x01, 0x00, 0x00]);   // the app's scale commit still works
  assert.deepEqual(await t.request([0x03, 0x01, 0x00, 0x03, 0x01]), [0x01, 0x00, 0x00]);   // active part
  assert.deepEqual(await t.request([0x03, 0x09, 0x00, 0x02]), [0x01, 0x00, 0x10]);         // Close with nothing open
  assert.deepEqual(await t.request([0x03, 0x09, 0x00, 0x08, ...slot('/Presets')]), [0x01, 0x00, 0x12]);   // CreateDirectory existing (D8)
});

test('the device control path (registers.js) has no group-9 and no bulk/danger group-1 addresses', () => {
  const g1 = new Set();
  for (const r of REGISTERS) { assert.notEqual(r.domain, 0x09, r.id); if (r.domain === 0x01) g1.add(r.addr); }
  for (const x of [TRANSPORT, SCALE_COMMIT, SELECT_COMMIT, { domain: PAD_TABLES.domain }]) { assert.notEqual(x.domain, 0x09); if (x.domain === 0x01) g1.add(x.addr); }
  assert.deepEqual([...g1].sort((a, b) => a - b), [0x0003, 0x000b, 0x0015]);
  const src = readFileSync(new URL('../src/core/device.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /0x09\b/);
});

test('transport message ids skip 0xFF (Connect never uses it, §2.1)', () => {
  const t = new OrbaTransport();
  const ids = Array.from({ length: 600 }, () => t._allocId());
  assert.ok(!ids.includes(0xff));
  assert.ok(ids.includes(0xfe) && ids.includes(0x00));
});

// ---- the hardware self-tests are read-only (R2-R7) ---------------------------------------------------
test('static: the files-* self-tests and the backup never call a write path', () => {
  for (const f of ['../src/renderer/filetests.js', '../src/core/backup.js', '../src/renderer/selftest.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const bad of [/\.writeFile\s*\(/, /\.mkdir\s*\(/, /\.deleteFile\s*\(/, /rollbackPartial/, /closeAfterAbort/, /allowWrite/, /readOnly\s*:\s*false/, /\._send\s*\(/, /\._?bulkPush\s*\(/, /\._?bulkPull\s*\(/, /\._?pushRx\s*\(/, /encodeCommand/]) {
      assert.doesNotMatch(src, bad, `${f} ${bad}`);
    }
  }
  const ft = readFileSync(new URL('../src/renderer/filetests.js', import.meta.url), 'utf8');
  assert.equal((ft.match(/new FileSession\(/g) || []).length, 1, 'one place makes sessions');
  assert.match(ft, /\.\.\.sessionOptions,[\s\S]{0,200}readOnly: true,\s+\/\/ last/);
  assert.doesNotMatch(readFileSync(new URL('../src/renderer/selftest.js', import.meta.url), 'utf8'), /new FileSession\(/);
  const bk = readFileSync(new URL('../src/core/backup.js', import.meta.url), 'utf8');
  assert.match(bk, /session\.readOnly !== true\) throw/);
});

function fakeHost(t) {
  const store = new MemoryBackupStore();
  const saved = [];
  return {
    store, saved,
    host: {
      readLibraryBytes: async (part, name) => (part === 'bass' && name === R5_FILE.name ? { path: 'C:\\pc\\' + name, root: 'factory', bytes: t.fs.get(BASS, name).data } : null),
      saveTranscript: async (file, text) => { saved.push({ file, text }); },
      backupStore: store,
    },
  };
}

test('dry run of rungs R2-R5 and R7 on the mock: results, transcripts, and no write ever reaches the device', async () => {
  const t = mock({ txSlice: 120 });
  t.fs.addFile('/SamplePools/User/INCEPTION_ec8e4eff10374af990d30cdc01cbcb46', N, pattern(300), { listCrc: 0x4040 });
  t.fs.addFile('/Songs', 'Odd name with spaces.artisong', [1, 2, 3]);                  // not readable: skipped, not fatal
  t.fs.addFile('/Songs', 'DefaultSavedSong.artisong', [4, 5, 6]);                      // reserved name: skipped
  const { host, saved, store } = fakeHost(t);
  const logs = [];
  const tests = createFileTests({ getTransport: async () => t, host, log: s => logs.push(s), sessionOptions: { readOnly: false, timeoutMs: 200 } });

  const gets = await tests['files-gets']();
  assert.equal(gets.engineVersion.supported, false);
  assert.equal(gets.crcIsArcConfirmed, true);
  assert.deepEqual(gets.presetCrcNames, ['Orba2Drums', 'Orba2Bass', 'StringSection (April device CRC)', 'LeadPiano']);

  const list = await tests['files-list']();
  assert.deepEqual(list.listings.map(l => l.path), LIST_ORDER);
  assert.equal(list.r3.pass, true);
  assert.deepEqual(list.r4.pools, ['User', 'ArtiphonBasic']);
  assert.equal(list.r4.isAprilUnit, true);
  assert.deepEqual(list.r4.crc4040, []);   // the INCEPTION folder is not listed by R4 (one level only)
  assert.ok(list.transcript.framesOut > 0 && list.transcript.savedAs);

  const read = await tests['files-read']();
  assert.equal(read.equal, true);
  assert.deepEqual([read.device.size, read.device.crc16], [1500, 5631]);

  const backup = await tests['files-backup']();
  assert.equal(backup.complete, true);
  assert.equal(backup.files, 10);   // 7 presets, 1 song, 2 root files (P1: the content version file too)
  assert.deepEqual(backup.skipped.map(x => x.path).sort(), ['/Songs/DefaultSavedSong.artisong', '/Songs/Odd name with spaces.artisong']);
  assert.ok(backup.outOfScope.includes('/SamplePools'));
  assert.equal(backup.spotChecks.length, 2);
  const m = JSON.parse(store.backups.get(backup.id).manifest);
  assert.equal(m.files[`${BASS}/${B1981}`].crc16, 5631);
  assert.equal(m.files['/Orba2_factory_content_version.txt'].rel, 'files/Orba2_factory_content_version.txt');
  assert.equal(m.files['/temari_factory_content_version.txt'].rel, 'files/temari_factory_content_version.txt');
  assert.ok(!Object.keys(m.files).some(p => p.startsWith('/SamplePools')));

  // proof: nothing that writes was ever sent, and the file log holds only opens-for-read and closes
  for (const [cmd, g, p] of MUTATING) assert.equal(count(t, cmd, g, p), 0, `${cmd}/${g}/${p}`);
  assert.ok(t.fileLog.every(f => f.addr === 0x0000 || f.addr === 0x0002));
  assert.equal(t.rejected.length, 0);
  assert.equal(saved.length, 4);
  assert.ok(logs.some(l => /files-backup: .*COMPLETE/.test(l)));
});

test('backup: resumable, samples only on request, a stop keeps the manifest incomplete', async () => {
  const t = mock();
  const store = new MemoryBackupStore();
  const ro = () => new FileSession(t, { readOnly: true, timeoutMs: 200 });
  await assert.rejects(backupDevice(new FileSession(t), store), /read-only/);
  const first = await backupDevice(ro(), store, { maxFiles: 3 });
  assert.equal(first.complete, false);
  assert.equal(first.read, 3);
  const second = await backupDevice(ro(), store, {});
  assert.equal(second.id, first.id);
  assert.equal(second.reused, 3);
  assert.equal(second.complete, true);
  const third = await backupDevice(ro(), store, { includeSamples: true });
  assert.notEqual(third.id, first.id, 'a complete backup is never resumed');
  assert.ok(Object.keys(JSON.parse(store.backups.get(third.id).manifest).files).some(p => p.startsWith('/SamplePools/ArtiphonBasic/Keys/')));
  // a device error mid-way: the run stops, the manifest says incomplete
  const t2 = mock();
  t2.fault(MockTransport.match(SET, 0x09, 0x0000), { mode: 'reply', reply: [0x01, 0x00, 0x13] });
  const store2 = new MemoryBackupStore();
  const e = await backupDevice(new FileSession(t2, { readOnly: true }), store2, {}).catch(x => x);
  assert.equal(e.codeName, 'FileIsOpen');
  assert.equal(JSON.parse(store2.backups.get(e.backupId).manifest).complete, false);
  assert.equal(diskPath('/Presets/Bass/x.artipreset'), 'files/Presets/Bass/x.artipreset');
  assert.equal(diskPath('/NUL.txt'), 'files/~4e554c2e747874');
});

test('MockFs basics', () => {
  const fs = new MockFs({ seed: false });
  fs.mkdirp('/A/B');
  fs.addFile('/A/B', 'x.wav', [1, 2]);
  assert.deepEqual(fs.list('/A'), [{ name: 'B', dir: true, attr: 1, crc: 0 }]);
  assert.equal(fs.get('/a/b', 'X.WAV').data.length, 2);
  assert.equal(fs.list('/nope'), null);
  assert.equal(LIMITS.CHUNK_DATA + LIMITS.HEADER, 512);
});

// ---- review fixes: wire shapes (W1-W3, F4, F7) -------------------------------------------------------
test('W1/F7: a listing request is always one 143-byte message, also with 128-byte write messages; split forms are refused', async () => {
  const t = mock({ maxMessage: 143 });
  const s = new FileSession(t, { timeoutMs: 200, maxMessage: 128, readOnly: true });
  await s.listDirectory(BASS);
  const rx = t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004));
  assert.equal(rx[0].length - 1, 143);
  assert.equal(hex(rx[0].slice(0, 16)), '03 01 00 04 00 00 00 0d 00 00 00 00 00 00 00 00');
  assert.deepEqual(rx[0].slice(16), slot(BASS));
  // the split image the old code sent at 128: [00 00 00 0D][8 zero][113 x 41] + [00 79][15 x 41], a slot with no NUL (K5)
  const ro = { readOnly: true, maxMessage: 128 };
  const msg0 = [0, 0, 0, 0x0d, ...new Array(8).fill(0), ...new Array(113).fill(0x41)];
  const msg1 = [0x00, 0x79, ...new Array(15).fill(0x41)];
  for (const ctx of [ro, { maxMessage: 128 }, {}]) assert.throws(() => encodeCommand(SET, 0x01, 0x0004, msg0, ctx), /listing request/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, msg1, ro), /read-only/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, msg1, { maxMessage: 128, rxType: 0x0d }), /write chunk/);
  // '/Presets/../tmp_x': refused whole, and refused split (P7)
  const bad = [...readRequest(0, 0), ...slot('/Presets/../tmp_x')];
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 0, 0, 0x0d, ...bad]), /dots/);
  const parts = rxMessages(0x0d, bad, 128);
  assert.equal(parts.length, 2);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, parts[0], ro), /listing request/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, parts[1], ro), /read-only/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, parts[1], { rxType: 0x0d }), /write chunk/);
  // write chunks still follow the 128-byte fallback size
  const w = new FileSession(t, { timeoutMs: 200, maxMessage: 128 });
  assert.ok((await w.writeFile(BASS, NEWP, pattern(600), { allowWrite: true })).ok);
  assert.ok(t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004)).every(p => p.length - 1 <= 128 || p.length - 1 === 143));
});

test('W2/F4: listing shapes, ProcessRx only after a file chunk with a write open, no public bulk helpers', async () => {
  // DIRECTORY_LS at offset 0: exactly [len][off] or [len][off][path:128]
  for (const ctx of [{}, { readOnly: true }]) assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 0, 0, 0x0d, ...new Array(60).fill(0x41)], ctx), /listing request/);
  assert.ok(encodeCommand(SET, 0x01, 0x0004, [0, 0, 0, 0x0d, ...readRequest(502, 502)], { readOnly: true }));
  // nothing may follow a listing request at offset > 0 (the device would take its path from there)
  for (const ctx of [{ rxType: 0x0d }, {}, { rxType: null }]) assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0, 8, ...slot('/Presets')], ctx), /write chunk/);
  const s = new FileSession(mock());
  assert.equal(s.bulkPush, undefined);
  assert.equal(s.bulkPull, undefined);
  const t = mock();
  const w = new FileSession(t, { timeoutMs: 200 });
  await assert.rejects(w._send(SET, 0x01, 0x0005), /only right after a file chunk/);
  await w.listDirectory(BASS);
  await assert.rejects(w._bulkPush(readRequest(0, 0)), /file open for write/);
  w.openFile = { mode: 'write', dir: BASS, name: NEWP, confirmed: true };   // the RX buffer still holds the listing
  await assert.rejects(w._send(SET, 0x01, 0x0005), /only right after a file chunk/);
  w.openFile = null;
  assert.equal(count(t, SET, 0x01, 0x0005), 0);
  assert.equal(w.stopped, null);
  // a write cannot run next to a listing in the same session (P4)
  const a = w.listDirectory(BASS);
  await assert.rejects(w.writeFile(BASS, NEWP, [1], { allowWrite: true }), /busy/);
  await a;
  assert.equal(count(t, SET, 0x09, 0x0001), 0);
});

test('W3: listing and read-window goldens with non-zero bytes, checked against the mock\'s own listing encoder', async () => {
  const ORBA2BASS = 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset';
  assert.deepEqual(parseListing([...ascii(ORBA2BASS), 0x00, 0x00, 0x00, 0xfc, 0x08]).map(e => [e.name, e.dir, e.attr, e.crc]), [[ORBA2BASS, false, 0, 64520]]);
  assert.deepEqual(parseListing([0x78, 0x00, 0x00, 0x10, 0x12, 0x34]).map(e => [e.attr, e.crc, e.flags]), [[0x10, 0x1234, ['ARCHIVE']]]);
  assert.equal(parseListing([0x78, 0, 0, 0, 0x15, 0xff])[0].crc, 5631);
  assert.equal(hex(encodeListing([{ name: 'x', attr: 0x0010, crc: 0xfc08 }])), '78 00 00 10 fc 08');
  // the simulated Orba's bytes, from its own encoder
  const t = mock();
  assert.ok(hex(t.fs.encodeListing(BASS)).includes(hex([...ascii(ORBA2BASS), 0x00, 0x00, 0x00, 0xfc, 0x08])));
  assert.ok(hex(t.fs.encodeListing(BASS)).includes(hex([...ascii(B1981), 0x00, 0x00, 0x00, 0x15, 0xff])));
  assert.ok(hex(t.fs.encodeListing('/')).includes(hex([...ascii('Presets'), 0x00, 0x00, 0x01, 0x00, 0x00])));
  assert.ok(hex(t.fs.encodeListing('/Songs')).includes(hex([...ascii('1981_c97ef3cee4104a5795dd2f54f939da82.artisong'), 0x00, 0x00, 0x10])));
  // the read windows of the 1,500-byte file: (0, 0), then (502, 0), (502, 502), (496, 1004)
  const s = new FileSession(t, { readOnly: true, timeoutMs: 200 });
  await s.readFile(BASS, B1981);
  assert.deepEqual(t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004)).map(p => hex(p)), [
    '03 01 00 04 00 00 00 0c 00 00 00 00 00 00 00 00',
    '03 01 00 04 00 00 00 0c f6 01 00 00 00 00 00 00',
    '03 01 00 04 00 00 00 0c f6 01 00 00 f6 01 00 00',
    '03 01 00 04 00 00 00 0c f0 01 00 00 ec 03 00 00',
  ]);
});

// ---- review fixes: aborts, ownership and recovery (F1, F5) -------------------------------------------
// A name the fresh listing missed (D1): it appears on the device just before OpenForWrite.
function appearsBeforeOpen(t, dir, name, bytes) {
  const handle = t._handle.bind(t);
  t._handle = p => { if (isCmd(p, SET, 0x09, 0x0001)) t.fs.addFile(dir, name, bytes); return handle(p); };
}

test('F1: rollback deletes only a file whose Close answered 00, and never while a file may be open', async () => {
  // P1: RX watchdog (the Orba says it is busy): no Close at once; the one extra Close is acted on
  // (0x12: the old file is kept) but its reply is lost, so the file still counts as maybe open
  let t = mock({ rxBusyPolls: 1e9 });
  appearsBeforeOpen(t, BASS, NEWP, pattern(300));
  t.fault(MockTransport.match(SET, 0x09, 0x0002), { mode: 'drop-reply' });
  let s = new FileSession(t, { timeoutMs: 15, statusWatchdogMs: 20 });
  let e = await s.writeFile(BASS, NEWP, pattern(10), { allowWrite: true }).catch(x => x);
  assert.equal(e.kind, 'watchdog');
  assert.equal(count(t, SET, 0x09, 0x0002), 0, 'no Close into a busy write');
  assert.ok(s.openFile, 'the file may still be open');
  assert.match((await s.rollbackPartial()).reason, /closeAfterAbort/);
  const c1 = await s.closeAfterAbort();
  assert.equal(c1.ok, false);
  assert.equal(t.fileLog.at(-1).code, 0x12, 'the device acted on the extra Close');
  assert.ok(s.openFile, 'no answer: the file may still be open');
  const r1 = await s.rollbackPartial();
  assert.equal(r1.deleted, false);
  assert.match(r1.reason, /may still be open/);
  assert.deepEqual(s.summary().ownershipUnknown, [joinPath(BASS, NEWP)]);
  assert.deepEqual(t.fs.get(BASS, NEWP).data, pattern(300), 'the older file is untouched');
  assert.equal(count(t, SET, 0x09, 0x0003), 0, 'no DeleteFile');

  // P2: ProcessRx timeout; closeAfterAbort answers 0x12: not ours
  t = mock();
  appearsBeforeOpen(t, BASS, NEWP, pattern(300));
  t.fault(MockTransport.match(SET, 0x01, 0x0005), { mode: 'drop-reply' });
  s = new FileSession(t, { timeoutMs: 15 });
  e = await s.writeFile(BASS, NEWP, pattern(10), { allowWrite: true }).catch(x => x);
  assert.equal(e.kind, 'timeout');
  const c2 = await s.closeAfterAbort();
  assert.deepEqual([c2.code, c2.codeName, c2.ok], [0x12, 'FileExists', false]);
  assert.deepEqual([s.summary().ownFiles, s.summary().partial], [[], null]);
  assert.equal((await s.rollbackPartial()).deleted, false);
  assert.deepEqual(t.fs.get(BASS, NEWP).data, pattern(300));
  assert.equal(count(t, SET, 0x09, 0x0003), 0);

  // P3: ProcessRx timeout on a new name: rollback waits for the Close (R8 order), then deletes once
  t = mock();
  t.fault(MockTransport.match(SET, 0x01, 0x0005), { mode: 'drop-reply' });
  s = new FileSession(t, { timeoutMs: 15 });
  await s.writeFile(BASS, NEWP, pattern(2000), { allowWrite: true }).catch(x => x);
  const early = await s.rollbackPartial();
  assert.equal(early.deleted, false);
  assert.match(early.reason, /may still be open/);
  assert.equal(count(t, SET, 0x09, 0x0003), 0, 'no DeleteFile while the file is open');
  assert.equal((await s.closeAfterAbort()).code, 0);       // the partial file is committed under its name (K2) ...
  assert.ok(t.fs.get(BASS, NEWP));
  assert.deepEqual(await s.rollbackPartial(), { deleted: true, dir: BASS, name: NEWP });   // ... and deleted
  assert.equal(t.fs.get(BASS, NEWP), null);
  assert.ok(t.requests.findLastIndex(p => isCmd(p, SET, 0x09, 0x0002)) < t.requests.findIndex(p => isCmd(p, SET, 0x09, 0x0003)), 'Close, then DeleteFile');

  // a Close that answered neither 00 nor 0x12 proves nothing either
  t = mock();
  t.fault(MockTransport.match(SET, 0x09, 0x0002), { mode: 'reply', reply: [0x01, 0x00, 0x19] });
  s = new FileSession(t, { timeoutMs: 200 });
  e = await s.writeFile(BASS, NEWP, pattern(10), { allowWrite: true }).catch(x => x);
  assert.equal(e.codeName, 'CloseError');
  assert.deepEqual(e.partial, { dir: BASS, name: NEWP });
  assert.ok(s.openFile, 'CloseError does not show the file was closed: it may still be open');
  assert.match((await s.rollbackPartial()).reason, /may still be open/);
  assert.deepEqual(s.summary().ownershipUnknown, [joinPath(BASS, NEWP)]);
  assert.equal(count(t, SET, 0x09, 0x0003), 0);
});

test('F5: a lost Open reply leaves the file marked "may be open", so closeAfterAbort can still Close it', async () => {
  let t = mock();
  t.fault(MockTransport.match(SET, 0x09, 0x0000), { mode: 'drop-reply' });
  let s = new FileSession(t, { readOnly: true, timeoutMs: 15 });
  const e = await s.readFile(BASS, B1981).catch(x => x);
  assert.equal(e.kind, 'timeout');
  assert.deepEqual(s.summary().openFile, { mode: 'read', dir: BASS, name: B1981, confirmed: false });
  assert.ok(t.openFile, 'the simulated Orba has it open');
  const c = await s.closeAfterAbort();
  assert.deepEqual([c.sent, c.code, c.ok], [true, 0, true]);
  assert.equal(t.openFile, null);
  assert.equal(s.openFile, null);
  // an error ACK is an answer: nothing is open
  t = mock();
  t.fault(MockTransport.match(SET, 0x09, 0x0000), { mode: 'reply', reply: [0x01, 0x00, 0x13] });
  s = new FileSession(t, { readOnly: true });
  assert.equal((await s.readFile(BASS, B1981).catch(x => x)).codeName, 'FileIsOpen');
  assert.equal(s.openFile, null);
  // a lost OpenForWrite reply: may be open and unfinished. The fresh listing just before the Open
  // showed the name absent, and a recovery Close answering 00 means a NEW file was committed (0x12
  // would mean it existed), so that proves it is this session's: the unfinished (0-byte) file may go (K2)
  t = mock();
  t.fault(MockTransport.match(SET, 0x09, 0x0001), { mode: 'drop-reply' });
  s = new FileSession(t, { timeoutMs: 15 });
  await s.writeFile(BASS, NEWP, pattern(10), { allowWrite: true }).catch(x => x);
  assert.deepEqual(s.openFile, { mode: 'write', dir: BASS, name: NEWP, confirmed: false });
  assert.deepEqual([s.summary().ownFiles, s.summary().partial, s.summary().ownershipUnknown], [[joinPath(BASS, NEWP)], { dir: BASS, name: NEWP }, []]);
  assert.equal((await s.deleteUnfinishedAfterRecovery()).deleted, false, 'not before the recovery Close');
  assert.equal((await s.closeAfterAbort()).code, 0);
  assert.equal(t.fs.get(BASS, NEWP).data.length, 0, 'the Close committed an empty file under the final name');
  assert.deepEqual(await s.deleteUnfinishedAfterRecovery(), { deleted: true, dir: BASS, name: NEWP });
  assert.equal(t.fs.get(BASS, NEWP), null);
  assert.equal(count(t, SET, 0x09, 0x0003), 1);
  assert.equal((await s.deleteUnfinishedAfterRecovery()).deleted, false, 'once only');
  assert.equal(t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004) && p[7] === 0x0c).length, 0, 'only the listing went to the RX buffer: no chunk after an unanswered Open');
});

// ---- review fixes: self-test runner and backup (F2, F3, F6, F8) --------------------------------------
test('F2: a files-* test must run alone in its run; the runner checks that before anything starts', () => {
  assert.equal(fileTestPlanError(['files-list']), null);
  assert.equal(fileTestPlanError(['read', 'ports']), null);
  for (const bad of [['files-gets', 'read', 'files-list'], ['files-gets', 'files-list'], ['read', 'files-read'], ['files-backup', 'library']]) assert.match(fileTestPlanError(bad), /must run alone/, bad.join());
  const src = readFileSync(new URL('../src/renderer/selftest.js', import.meta.url), 'utf8');
  assert.ok(src.indexOf('fileTestPlanError(names)') > 0 && src.indexOf('fileTestPlanError(names)') < src.indexOf('for (const n of names)'));
  const g = src.slice(src.indexOf('async function getFileTransport'));
  assert.ok(g.indexOf('liveDevices.length') < g.indexOf('if (fileTransport) return fileTransport'), 'the live-device guard comes before the cached transport');
  assert.match(src.slice(src.indexOf('async read()'), src.indexOf("async 'write-restore'")), /dev\._stopPolling\(\)/);
});

test('F3: after a files-* session stops, later files-* tests from the same set are refused before sending', async () => {
  const t = mock();
  const { host } = fakeHost(t);
  const logs = [];
  const tests = createFileTests({ getTransport: async () => t, host, log: s => logs.push(s), sessionOptions: { timeoutMs: 15 } });
  t.fault(MockTransport.match(SET, 0x09, 0x0000), { mode: 'drop-reply' });   // files-read: the Open reply is lost
  await assert.rejects(tests['files-read'](), /no reply/);
  assert.ok(logs.some(l => /may still be open on the Orba: \/Presets\/Bass\/1981_.*\(its Open got no answer\)/.test(l)));
  const n = t.requests.length;
  for (const name of ['files-list', 'files-gets', 'files-backup']) {
    await assert.rejects(tests[name](), /universal stop .*files-read stopped .*may still be open on the Orba: \/Presets\/Bass\/1981_/, name);
  }
  assert.equal(t.requests.length, n, 'nothing was sent');
});

test('F6: a resumed backup reads a changed file again; a failed spot check stores the new read; --backup-new starts fresh', async () => {
  const SONG = '1981_c97ef3cee4104a5795dd2f54f939da82.artisong';
  const ro = t => new FileSession(t, { readOnly: true, timeoutMs: 200 });
  const v2 = mockText('1981 Song v2', 1100);
  // (a) the listing CRC changed between runs: read again
  let t = mock();
  let store = new MemoryBackupStore();
  const first = await backupDevice(ro(t), store, { maxFiles: 8 });   // the 7 presets and the song
  assert.equal(first.read, 8);
  t.fs.addFile('/Songs', SONG, v2, { attr: 0x10 });
  assert.notEqual(crc16arc(v2), crc16arc(mockText('1981 Song', 1100)));
  const second = await backupDevice(ro(t), store, {});
  assert.deepEqual([second.id, second.complete, second.reused, second.read], [first.id, true, 7, 3]);   // the changed song and the two root files
  assert.deepEqual(store.backups.get(second.id).files.get(diskPath(`/Songs/${SONG}`)), v2);
  // (b) the content changed but the listing CRC did not (a stale sidecar): the spot check stores the
  //     new read and fails; the next run checks it and completes
  //     (The spot checks re-read the first and the last path; the song is the last one only without the
  //     content version file, which P1 added to the simulated Orba, so this case takes that file away.)
  t = mock();
  assert.equal(t.fs.remove('/', 'temari_factory_content_version.txt'), true);
  store = new MemoryBackupStore();
  await backupDevice(ro(t), store, { maxFiles: 8 });
  t.fs.addFile('/Songs', SONG, v2, { attr: 0x10, listCrc: t.fs.get('/Songs', SONG).listCrc });
  const e = await backupDevice(ro(t), store, {}).catch(x => x);
  assert.match(e.message, /spot re-read of \/Songs\/1981_c97e.* differs .*new read was stored/);
  const m = JSON.parse(store.backups.get(e.backupId).manifest);
  assert.deepEqual([m.complete, m.spotChecks.at(-1).replaced], [false, true]);
  const third = await backupDevice(ro(t), store, {});
  assert.deepEqual([third.id, third.complete], [e.backupId, true]);
  assert.deepEqual(store.backups.get(third.id).files.get(diskPath(`/Songs/${SONG}`)), v2);
  // (c) a 0x4040 listing CRC proves nothing: such a file is read again on every resume
  t = mock();
  t.fs.addFile('/Songs', 'Mine_0123456789abcdef0123456789abcdef.artisong', [7, 8, 9], { listCrc: 0x4040 });
  store = new MemoryBackupStore();
  await backupDevice(ro(t), store, { maxFiles: 9 });
  const again = await backupDevice(ro(t), store, {});
  assert.deepEqual([again.complete, again.read], [true, 3]);   // the 0x4040 song and the two root files
  // (d) --backup-new: a fresh backup although an unfinished one exists
  const t4 = mock();
  const fh = fakeHost(t4);
  const part = await backupDevice(ro(t4), fh.store, { maxFiles: 2 });
  const r = await createFileTests({ getTransport: async () => t4, host: fh.host, flags: { backupNew: true }, sessionOptions: { timeoutMs: 200 } })['files-backup']();
  assert.notEqual(r.id, part.id);
  assert.deepEqual([r.complete, r.reused], [true, 0]);
  assert.equal(fh.store.backups.size, 2);
});

test('F8: a self-test on the real Orba takes the single-instance lock and is refused while it is held', () => {
  const { claimSelftestLock } = createRequire(import.meta.url)('../src/main/automation.js');
  const fakeApp = held => ({ asked: [], requestSingleInstanceLock(d) { this.asked.push(d); return !held; } });
  let app = fakeApp(true);
  const r = claimSelftestLock(app, { selftest: 'files-list' });
  assert.equal(r.primary, false);
  assert.match(r.refused, /is running; close it first/);
  assert.deepEqual(app.asked, [{ selftest: true }]);
  app = fakeApp(false);
  assert.deepEqual(claimSelftestLock(app, { selftest: 'read' }), { primary: true, refused: null });
  app = fakeApp(true);
  assert.deepEqual(claimSelftestLock(app, { selftest: 'files-list', mock: true }), { primary: true, refused: null });
  assert.equal(app.asked.length, 0, '--mock runs stay parallel');
  const src = readFileSync(new URL('../src/main/automation.js', import.meta.url), 'utf8');
  assert.match(src, /if \(data\?\.selftest === true\) return;/, 'the running app ignores the probe');
  // message ids no longer all start at 0x40 (two clients would take each other's replies at once)
  const starts = new Set(Array.from({ length: 40 }, () => new OrbaTransport()._nextId));
  assert.ok(starts.size > 1 && [...starts].every(id => id >= 0 && id <= 0xfe));
});
