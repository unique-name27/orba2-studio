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
import { removeAllowedByPolicy, parseFactoryList, factoryVersionOf, FACTORY_LIST_FILE, FACTORY_VERSION_FILE, FACTORY_LIST_RANGE } from '../src/core/files.js';
import { DELETE_CHANGED_REASONS } from '../src/core/files.js';
import { AUTOSAVE_SONG } from '../src/core/files.js';   // --- songs ---
import { readdirSync } from 'node:fs';
import {
  mockFactoryList, mockUsedSound, mockWav, applyMockFault, MOCK_CONTENT_VERSION, MOCK_FACTORY_LIST_FILE, MOCK_FACTORY_LIST_LINES, MOCK_STATE_FILE, MOCK_SONGS,
  MOCK_AUTOSAVE_SONG, MOCK_USED_NAME, REMOVE_MOCK_FAULTS, MOCK_FAULTS,
} from '../src/core/mock.js';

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
    '2:1/000a', '2:1/0010', '2:1/0012', '2:1/001e', '2:3/000f', '2:3/0017', '2:3/0019', '2:3/001a', '2:3/001b', '2:3/002c', '2:3/002d', '2:3/002e', '2:3/0032', '2:9/0006',
    '3:1/0004', '3:1/0005', '3:1/0011', '3:3/0022', '3:3/0026', '3:3/0027', '3:3/0028', '3:3/0029', '3:9/0000', '3:9/0001', '3:9/0002', '3:9/0003', '3:9/0008',
  ]);
  // Connect's own Chord and Lead selects (03@0023, 03@0024) are never on it, in any form
  assert.ok(!WHITELIST.some(e => e.group === 0x03 && (e.param === 0x0023 || e.param === 0x0024)));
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
    for (const bad of [/\.writeFile\s*\(/, /\.mkdir\s*\(/, /\.deleteFile\s*\(/, /rollbackPartial/, /closeAfterAbort/, /allowWrite/, /readOnly\s*:\s*false/, /\._send\s*\(/, /\._?bulkPush\s*\(/, /\._?bulkPull\s*\(/, /\._?pushRx\s*\(/, /encodeCommand/,
      // P4a hardening H4: nor the remove path (K7b)
      /deleteCheckedFile/, /allowRemove/, /removeOnly/, /removeUserPreset/, /loadRemoveGuards/]) {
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

// ---- P4a: removing one of the user's own sounds (spec §5.1 K7b; build SPEC 6.2, 6.6) -------------------------
// deleteCheckedFile, loadRemoveGuards, removeAllowedByPolicy and the remove-only session, on the simulated Orba
// with its remove seeds (the factory list, the saved state, the songs). No hardware.
const H = c => c.repeat(32);                                   // a 32-hex id
const RM_PRESET = `MyBass_${H('a')}.artipreset`;
const RM_POOL = `/SamplePools/User/MyBass_${H('b')}`;
const RM_WAV = `MyBass0_${H('c')}.wav`;
const ORBA2BASS = 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset';
const rmMock = (files = {}) => new MockTransport({ files: { latencyMs: 0, removeSeeds: true, ...files } });
const userPreset = (extra = '') => Uint8Array.from(ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<PresetEntry name="MyBass" uuid="${H('a')}" readOnly="0"\r\n             mode="Bass" factory="0"${extra}/>\r\n`));
const deleteFrames = t => t.requests.filter(p => isCmd(p, SET, 0x09, 0x0003));
async function removeSession(t, opts = {}) {
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60, ...opts });
  await s.loadRemoveGuards();
  return s;
}
function plantUser(t) {
  const preset = t.fs.addFile(BASS, RM_PRESET, userPreset());
  const wav = t.fs.addFile(RM_POOL, RM_WAV, mockWav(400));
  return { preset, wav };
}

test('P4a K7b removeAllowedByPolicy: only a user Bass, Lead or Chord settings file or a sound file in one User pool folder', () => {
  assert.equal(removeAllowedByPolicy(BASS, RM_PRESET), true);
  assert.equal(removeAllowedByPolicy(RM_POOL, RM_WAV), true);
  assert.equal(removeAllowedByPolicy(BASS, `${'A'.repeat(40)}_${H('1')}.artipreset`), true, 'a 40-character stem');
  // Lead and Chord sounds of the user's (ownparts.js) live in their own part's folder
  assert.equal(removeAllowedByPolicy('/Presets/Lead', RM_PRESET), true);
  assert.equal(removeAllowedByPolicy('/Presets/Chord', RM_PRESET), true);
  // A6: the shape alone also matches the factory settings files; the factory list and flags must refuse those
  assert.equal(removeAllowedByPolicy(BASS, B1981), true);
  assert.equal(removeAllowedByPolicy(BASS, ORBA2BASS), true);
  assert.equal(removeAllowedByPolicy('/Presets/Lead', 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset'), true);
  assert.equal(removeAllowedByPolicy('/Presets/Chord', 'StringSection_2c6abf623de54582aac34e5b7c032989.artipreset'), true);
  const refused = {
    song: ['/Songs', `MyBass_${H('a')}.artisong`], songPreset: ['/Songs', RM_PRESET],
    stem: ['/Stems', `MyBass_${H('a')}.artistem`], stemPreset: ['/Stems', RM_PRESET],
    otherPool: ['/SamplePools/ArtiphonBasic/Keys', 'Keys0_fedcba9876543210fedcba9876543210.wav'],
    otherPoolShaped: [`/SamplePools/ArtiphonBasic/MyBass_${H('b')}`, RM_WAV], userRoot: ['/SamplePools/User', RM_WAV],
    deeper: [`${RM_POOL}/Sub_${H('d')}`, RM_WAV], drum: ['/Presets/Drum', RM_PRESET], chords: ['/Presets/Chords', RM_PRESET],
    leadCase: ['/presets/lead', RM_PRESET], chordCase: ['/Presets/CHORD', RM_PRESET], leadDeeper: ['/Presets/Lead/Sub', RM_PRESET],
    wavInLead: ['/Presets/Lead', RM_WAV], tmpLead: ['/Presets/Lead', `tmp_${H('a')}.artipreset`], autosaveChord: ['/Presets/Chord', `DefaultSavedSong_${H('a')}.artipreset`],
    presetsRoot: ['/Presets', RM_PRESET], wavInBass: [BASS, RM_WAV], presetInPool: [RM_POOL, RM_PRESET],
    folderPool: ['/SamplePools/User', `MyBass_${H('b')}`], folderInPool: [RM_POOL, `Sub_${H('d')}`], folderBass: ['/Presets', 'Bass'], root: ['/', RM_PRESET],
    tmp: [BASS, `tmp_${H('a')}.artipreset`], TMP: [BASS, `TMP_${H('a')}.artipreset`], tmpWav: [RM_POOL, `tmp_${H('c')}.wav`],
    tmpPool: [`/SamplePools/User/tmp_${H('b')}`, RM_WAV], autosave: [BASS, `DefaultSavedSong_${H('a')}.artipreset`],
    autosaveLower: [BASS, `defaultsavedsong_${H('a')}.artipreset`], autosavePool: [`/SamplePools/User/DefaultSavedSong_${H('b')}`, RM_WAV],
    dotUnderscore: [BASS, `._MyBass_${H('a')}.artipreset`], upperHex: [BASS, `MyBass_${'A'.repeat(32)}.artipreset`], shortHex: [BASS, `MyBass_${'a'.repeat(31)}.artipreset`],
    longStem: [BASS, `${'A'.repeat(41)}_${H('1')}.artipreset`], dirCase: ['/presets/bass', RM_PRESET], poolCase: [`/samplepools/user/MyBass_${H('b')}`, RM_WAV],
    trailing: [`${BASS}/`, RM_PRESET], dotdot: [`${RM_POOL}/..`, RM_WAV], notString: [BASS, null], noDir: [undefined, RM_PRESET],
  };
  for (const [why, [dir, name]] of Object.entries(refused)) assert.equal(removeAllowedByPolicy(dir, name), false, why);
});

test('P4a K7b loadRemoveGuards: the factory list and version are read in this session; 1,000-5,000 entries; 40 hex digits', async () => {
  const t = rmMock();
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  assert.deepEqual(await s.loadRemoveGuards(), { version: MOCK_CONTENT_VERSION, count: MOCK_FACTORY_LIST_LINES });
  assert.deepEqual(t.fileLog.filter(f => f.addr === 0x0000).map(f => f.args.join('')), [`/${FACTORY_LIST_FILE.name}`, `/${FACTORY_VERSION_FILE.name}`], 'both read in this session');
  assert.equal(s.isFactoryFile(BASS, ORBA2BASS), true);
  assert.equal(s.isFactoryFile('/presets/BASS', ORBA2BASS.toUpperCase()), true, 'case-insensitive');
  assert.equal(s.isFactoryFile(BASS, RM_PRESET), false);
  for (const [cmd, g, p] of MUTATING) assert.equal(count(t, cmd, g, p), 0);
  // a read-only session may read them too (it only reads); the guards are kept per session
  const ro = new FileSession(t, { readOnly: true, timeoutMs: 60 });
  assert.throws(() => ro.isFactoryFile(BASS, ORBA2BASS), /loadRemoveGuards/);
  assert.equal((await ro.loadRemoveGuards()).count, MOCK_FACTORY_LIST_LINES);
  assert.throws(() => new FileSession(t).isFactoryFile(BASS, ORBA2BASS), /loadRemoveGuards/, 'another session has none');
  // the list's entry count: 999 and 5,001 are refused, 1,000 and 5,000 pass (A4); a refused list leaves no guards
  for (const [lines, ok] of [[999, false], [1000, true], [5000, true], [5001, false], [0, false]]) {
    const u = rmMock();
    u.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList([joinPath(BASS, ORBA2BASS)], lines));
    const us = new FileSession(u, { removeOnly: true, timeoutMs: 60 });
    if (ok) assert.equal((await us.loadRemoveGuards()).count, lines);
    else {
      await assert.rejects(us.loadRemoveGuards(), new RegExp(`has ${lines} entries; it must have ${FACTORY_LIST_RANGE.min}-${FACTORY_LIST_RANGE.max}`), String(lines));
      await assert.rejects(us.deleteCheckedFile(BASS, RM_PRESET, userPreset(), { allowRemove: true }), /loadRemoveGuards\(\) first/);
      assert.equal(us.stopped, null, 'a refusal, not a stop');
    }
  }
  // a guard load that fails after one that passed leaves no guards either
  const again = rmMock();
  const as = await removeSession(again);
  again.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList([], 999));
  await assert.rejects(as.loadRemoveGuards(), /has 999 entries/);
  assert.throws(() => as.isFactoryFile(BASS, ORBA2BASS), /loadRemoveGuards/);
  // a line that is not a .\Root\ path refuses the whole list
  const bad = rmMock();
  const text = new TextDecoder().decode(mockFactoryList([joinPath(BASS, ORBA2BASS)])).replace('.\\Root\\SamplePools\\MockFactory\\Fill\\Fill0010', 'Root\\SamplePools\\MockFactory\\Fill\\Fill0010');
  bad.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, ascii(text));
  await assert.rejects(new FileSession(bad, { removeOnly: true, timeoutMs: 60 }).loadRemoveGuards(), /not a \.\\Root\\ path/);
  // the version: 40 hex digits (trimmed, any case); anything else is refused
  for (const [v, want] of [[MOCK_CONTENT_VERSION.toUpperCase(), MOCK_CONTENT_VERSION], [`${MOCK_CONTENT_VERSION}\r\n`, MOCK_CONTENT_VERSION], ['a'.repeat(39), null], ['a'.repeat(41), null], ['g'.repeat(40), null], [' ', null]]) {
    const u = rmMock();
    u.fs.addFile('/', FACTORY_VERSION_FILE.name, ascii(v));
    const us = new FileSession(u, { removeOnly: true, timeoutMs: 60 });
    if (want) assert.equal((await us.loadRemoveGuards()).version, want);
    else {
      await assert.rejects(us.loadRemoveGuards(), /not 40 hex digits/, JSON.stringify(v));
      await assert.rejects(us.deleteCheckedFile(BASS, RM_PRESET, userPreset(), { allowRemove: true }), /loadRemoveGuards\(\) first/);
    }
  }
  assert.equal(factoryVersionOf(ascii('1'.repeat(40))), '1'.repeat(40));
  assert.equal(factoryVersionOf([0, ...ascii('1'.repeat(40))]), null);
  // a missing list: the read fails, nothing is kept
  const gone = rmMock();
  gone.fs.remove('/', MOCK_FACTORY_LIST_FILE.name);
  const gs = new FileSession(gone, { removeOnly: true, timeoutMs: 60 });
  assert.equal((await gs.loadRemoveGuards().catch(e => e)).codeName, 'FileNotFound');
  // the parser itself: .\Root\… lines with CRLF, to lower-case '/…' paths
  const p = parseFactoryList(ascii('.\\Root\\Presets\\Bass\\X_1.artipreset\r\n\r\n.\\Root\\temari_factory_content_version.txt\r\n'));
  assert.deepEqual([[...p.paths], p.count], [['/presets/bass/x_1.artipreset', '/temari_factory_content_version.txt'], 2]);
  for (const line of ['./Root/Presets/x', '.\\Root\\', 'Presets\\Bass\\x', '.\\root\\x', '.\\Root\\a/b']) assert.throws(() => parseFactoryList(ascii(`${line}\r\n`)), /not a \.\\Root\\ path/, line);
});

test('P4a K7b deleteCheckedFile refuses before anything is sent: allowRemove, a remove-only session, its guards, the policy, the factory list (any case), an open file', async () => {
  const t = rmMock();
  const { preset } = plantUser(t);
  // not a remove-only session: a normal (writable), a read-only and a load session, each with its guards read
  for (const opts of [{}, { readOnly: true }, { readOnly: true, enableLoadSound: true }]) {
    const s = new FileSession(t, { timeoutMs: 60, ...opts });
    await s.loadRemoveGuards();
    const n = t.requests.length;
    await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, preset, { allowRemove: true }), /only in a removeOnly session/, JSON.stringify(opts));
    assert.equal(t.requests.length, n, 'nothing sent');
  }
  // guards not loaded
  const fresh = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  const n1 = t.requests.length;
  await assert.rejects(fresh.deleteCheckedFile(BASS, RM_PRESET, preset, { allowRemove: true }), /loadRemoveGuards\(\) first/);
  assert.equal(t.requests.length, n1, 'nothing sent');
  const s = await removeSession(t);
  const n2 = t.requests.length;
  for (const opts of [undefined, {}, { allowRemove: 'yes' }, { allowRemove: 1 }, { allowWrite: true }]) await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, preset, opts), /allowRemove/);
  // the policy: song, stem, other pool, other part, folder, reserved
  t.fs.addFile('/Songs', `MyBass_${H('a')}.artisong`, [1]);
  for (const [dir, name] of [['/Songs', `MyBass_${H('a')}.artisong`], ['/Stems', `MyBass_${H('a')}.artistem`], ['/SamplePools/ArtiphonBasic/Keys', 'Keys0_fedcba9876543210fedcba9876543210.wav'],
    ['/Presets/Drum', RM_PRESET], ['/SamplePools/User', `MyBass_${H('b')}`], [BASS, `tmp_${H('a')}.artipreset`], [BASS, `DefaultSavedSong_${H('a')}.artipreset`]]) {
    await assert.rejects(s.deleteCheckedFile(dir, name, preset, { allowRemove: true }), /not a user Bass settings file or a sound file in a User pool/, `${dir}/${name}`);
  }
  // the factory list, also in another case (FAT names are case-insensitive)
  const stock = t.fs.get(BASS, ORBA2BASS).data;
  await assert.rejects(s.deleteCheckedFile(BASS, ORBA2BASS, stock, { allowRemove: true }), /factory list; never deleted/);
  await assert.rejects(s.deleteCheckedFile(BASS, ORBA2BASS.replace('Orba2Bass', 'ORBA2BASS'), stock, { allowRemove: true }), /factory list; never deleted/);
  await assert.rejects(s.deleteCheckedFile(BASS, B1981, t.fs.get(BASS, B1981).data, { allowRemove: true }), /factory list/);
  // a list line in another case naming a user-shaped file: still factory
  const u = rmMock();
  u.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList([`/PRESETS/BASS/MYBASS_${H('a').toUpperCase()}.ARTIPRESET`]));
  const up = u.fs.addFile(BASS, RM_PRESET, userPreset());
  const us = await removeSession(u);
  const un = u.requests.length;
  await assert.rejects(us.deleteCheckedFile(BASS, RM_PRESET, up, { allowRemove: true }), /factory list; never deleted/);
  assert.equal(u.requests.length, un);
  // a file may still be open (an Open or a Close got no answer)
  s.openFile = { mode: 'read', dir: BASS, name: B1981, confirmed: false };
  await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, preset, { allowRemove: true }), /may still be open/);
  s.openFile = null;
  // no expected bytes
  for (const bytes of [undefined, null, new Uint8Array(0), Array.from(preset), 'x']) await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, bytes, { allowRemove: true }), /bytes of the PC copy/);
  assert.equal(t.requests.length, n2, 'nothing was sent for any refusal');
  assert.equal(deleteFrames(t).length + deleteFrames(u).length, 0);
  assert.equal(s.stopped, null);
  assert.ok(t.fs.get(BASS, RM_PRESET) && t.fs.get(BASS, ORBA2BASS) && u.fs.get(BASS, RM_PRESET));
});

test('P4a K7b deleteCheckedFile: not listed, size differs, bytes differ, factory="1", readOnly="1": refused before its DeleteFile', async () => {
  const t = rmMock();
  const { preset, wav } = plantUser(t);
  const s = await removeSession(t);
  await assert.rejects(s.deleteCheckedFile(BASS, `MyBass_${H('e')}.artipreset`, preset, { allowRemove: true }), /not listed on the Orba as a file/, 'not listed');
  await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET.replace('MyBass', 'MYBASS'), preset, { allowRemove: true }), /not listed on the Orba as a file/, 'listed only in another case');
  t.fs.mkdirp(`${RM_POOL}/MyBass1_${H('f')}.wav`);
  await assert.rejects(s.deleteCheckedFile(RM_POOL, `MyBass1_${H('f')}.wav`, wav, { allowRemove: true }), /not listed on the Orba as a file/, 'a folder of that name');
  await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, preset.slice(0, -1), { allowRemove: true }), /the size differs/);
  await assert.rejects(s.deleteCheckedFile(RM_POOL, RM_WAV, Uint8Array.from([...wav, 0]), { allowRemove: true }), /the size differs/);
  const flipped = Uint8Array.from(preset); flipped[60] ^= 1;
  await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, flipped, { allowRemove: true }), /not byte-identical/);
  const w2 = Uint8Array.from(wav); w2[w2.length - 1] ^= 1;
  await assert.rejects(s.deleteCheckedFile(RM_POOL, RM_WAV, w2, { allowRemove: true }), /not byte-identical/);
  // settings files that say factory="1" or readOnly="1" but are not in the factory list
  const fac = `Fac_${H('1')}.artipreset`, ro = `Ro_${H('2')}.artipreset`;
  const facBytes = t.fs.addFile(BASS, fac, ascii('<?xml version="1.0"?>\r\n<PresetEntry name="Fac" mode="Bass" readOnly="0" factory="1"/>\r\n'));
  const roBytes = t.fs.addFile(BASS, ro, ascii('<?xml version="1.0"?>\r\n<PresetEntry name="Ro" mode="Bass" readOnly = \'1\' factory="0"/>\r\n'));
  await assert.rejects(s.deleteCheckedFile(BASS, fac, facBytes, { allowRemove: true }), /says factory="1"/);
  await assert.rejects(s.deleteCheckedFile(BASS, ro, roBytes, { allowRemove: true }), /says readOnly="1"/);
  assert.equal(deleteFrames(t).length, 0, 'no DeleteFile for any of them');
  assert.equal(s.stopped, null, 'refusals, not stops');
  assert.ok(t.fs.get(BASS, RM_PRESET) && t.fs.get(RM_POOL, RM_WAV) && t.fs.get(BASS, fac) && t.fs.get(BASS, ro));
  // the flags are a settings-file rule: a sound file holding those bytes is deleted
  const odd = `MyBass2_${H('9')}.wav`;
  const oddBytes = t.fs.addFile(RM_POOL, odd, ascii('factory="1" readOnly="1"'));
  assert.deepEqual(await s.deleteCheckedFile(RM_POOL, odd, oddBytes, { allowRemove: true }), { deleted: true });
});

test('P4a K7b deleteCheckedFile: list, read back, ONE DeleteFile, list again; only that file goes; the counters move as R8 recorded', async () => {
  const t = rmMock();
  const { preset, wav } = plantUser(t);
  const s = await removeSession(t);
  const c0 = { ...t.counters };
  const from = t.requests.length;
  assert.deepEqual(await s.deleteCheckedFile(RM_POOL, RM_WAV, wav, { allowRemove: true }), { deleted: true });
  const name = p => new TextDecoder().decode(Uint8Array.from(p.slice(16, 144))).replace(/\0+$/, '');
  const ops = t.requests.slice(from).map(p => (isCmd(p, SET, 0x01, 0x0004) && p[7] === 0x0d && p.length === 144 ? `list ${name(p)}` : isCmd(p, SET, 0x09, 0x0000) ? 'open'
    : isCmd(p, SET, 0x09, 0x0002) ? 'close' : isCmd(p, SET, 0x09, 0x0003) ? 'DELETE' : null)).filter(Boolean);
  assert.deepEqual(ops, [`list ${RM_POOL}`, 'open', 'close', 'DELETE', `list ${RM_POOL}`]);
  assert.deepEqual(t.deletes, [{ dir: RM_POOL, name: RM_WAV, factory: false }]);
  assert.equal(t.fs.get(RM_POOL, RM_WAV), null);
  assert.ok(t.fs.getDir(RM_POOL), 'the folder stays (DeleteDirectory is never sent)');
  assert.deepEqual([t.counters[0x2c] - c0[0x2c], t.counters[0x2e] - c0[0x2e]], [0, 1], 'a sound file delete moves 002E only (R8, R9)');
  assert.deepEqual(await s.deleteCheckedFile(BASS, RM_PRESET, preset, { allowRemove: true }), { deleted: true });
  assert.equal(t.fs.get(BASS, RM_PRESET), null);
  assert.equal(deleteFrames(t).length, 2);
  assert.equal(s.stopped, null);
  assert.equal(t.rejected.length, 0);
  assert.ok(t.deletes.every(d => d.factory === false), 'no factory file was ever deleted');
  for (const [cmd, g, p] of MUTATING.filter(([, , p]) => p !== 0x0003)) assert.equal(count(t, cmd, g, p), 0);
});

test('P4a K7b a lost DeleteFile reply is never resent: exactly one DeleteFile, and the session stops', async () => {
  for (const how of ['fault', 'delete-noanswer', 'delete-noanswer:2']) {
    const t = rmMock();
    const { wav } = plantUser(t);
    const second = `MyBass1_${H('d')}.wav`;
    const w2 = t.fs.addFile(RM_POOL, second, mockWav(500));
    if (how === 'fault') t.fault(MockTransport.match(SET, 0x09, 0x0003), { mode: 'drop-reply' });
    else assert.equal(applyMockFault(t, how), true);
    const s = await removeSession(t, { rxResends: 5 });
    const late = how === 'delete-noanswer:2';
    if (late) assert.deepEqual(await s.deleteCheckedFile(RM_POOL, RM_WAV, wav, { allowRemove: true }), { deleted: true }, 'the first one answers');
    const err = await s.deleteCheckedFile(RM_POOL, late ? second : RM_WAV, late ? w2 : wav, { allowRemove: true }).catch(e => e);
    assert.equal(err.kind, 'timeout', how);
    assert.match(err.message, /DeleteFile: no reply/);
    assert.equal(deleteFrames(t).length, late ? 2 : 1, `${how}: never resent`);
    assert.equal(s.counts.resends, 0);
    assert.ok(isCmd(t.requests.at(-1), SET, 0x09, 0x0003), 'nothing after it, not even the listing');
    assert.equal(s.stopKind, 'timeout');
    assert.ok(s.stopped);
    const n = t.requests.length;
    await assert.rejects(s.listDirectory(RM_POOL), /stopped/);
    await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, userPreset(), { allowRemove: true }), /stopped/);
    assert.equal(t.requests.length, n);
    assert.equal(t.fs.get(RM_POOL, late ? second : RM_WAV), null, 'the Orba acted on it; only its answer was lost');
  }
  assert.deepEqual([...REMOVE_MOCK_FAULTS], ['song-unreadable', 'delete-noanswer']);
  assert.deepEqual([...MOCK_FAULTS], ['load-noanswer', 'load-error'], 'the command line still knows only the two load faults');
  for (const bad of ['delete-noanswer:0', 'delete-noanswer:x', 'delete-noanswer:', 'delete-noanswer:100', 'song-unreadable:1']) assert.equal(applyMockFault(rmMock(), bad), false, bad);
});

test('P4a K7b a delete that did not take (the file is still listed after an OK answer) stops the session', async () => {
  const t = rmMock();
  const { wav } = plantUser(t);
  t.fault(MockTransport.match(SET, 0x09, 0x0003), { mode: 'reply', reply: [0x01, 0x00, 0x00] });   // answers OK, does nothing
  const s = await removeSession(t);
  const err = await s.deleteCheckedFile(RM_POOL, RM_WAV, wav, { allowRemove: true }).catch(e => e);
  assert.equal(err.kind, 'device');
  assert.match(err.message, /the delete did not take/);
  assert.ok(s.stopped);
  assert.ok(t.fs.get(RM_POOL, RM_WAV));
  assert.equal(deleteFrames(t).length, 1);
  // an error answer is a device error, once
  const u = rmMock();
  const p = plantUser(u);
  u.fault(MockTransport.match(SET, 0x09, 0x0003), { mode: 'reply', reply: [0x01, 0x00, 0x14] });
  const us = await removeSession(u);
  const e2 = await us.deleteCheckedFile(RM_POOL, RM_WAV, p.wav, { allowRemove: true }).catch(e => e);
  assert.deepEqual([e2.kind, e2.codeName], ['device', 'UnableToDelete']);
  assert.equal(deleteFrames(u).length, 1);
  assert.ok(us.stopped);
});

test('P4a K7b a remove-only session sends no write, mkdir, ProcessRx, write chunk, assign or select, and refuses K7\'s deleteFile', async () => {
  const RO = { removeOnly: true };
  const chunk = rxMessages(0x0c, chunkImages(pattern(100))[0])[0];
  // the encoder: every other mutating command is refused in a remove-only session
  assert.throws(() => encodeCommand(SET, 0x09, 0x0001, fileFields(BASS, NEWP), RO), /OpenForWrite in a remove-only session/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0008, pathField('/Songs/X'), RO), /CreateDirectory in a remove-only session/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0005, [], RO), /ProcessRxBulkTransfer in a remove-only session/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, chunk, RO), /remove-only session: a file RX image must be an 8-byte read request/);
  assert.throws(() => encodeCommand(SET, 0x01, 0x0004, [0x01, 0xf1, 1, 2, 3], { ...RO, rxType: 0x0c }), /remove-only session: a request goes in one/);
  const assign = [...field(ORBA2BASS), 0];
  assert.ok(encodeCommand(SET, 0x03, 0x0027, assign, { gates: { loadSound: true } }));
  assert.throws(() => encodeCommand(SET, 0x03, 0x0027, assign, { ...RO, gates: { loadSound: true } }), /AssignBassPreset in a remove-only session/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0022, [0], { ...RO, gates: { loadSound: true } }), /SelectBassSlot in a remove-only session/);
  // a DeleteFile only for the file deleteCheckedFile is sending, and only of the policy's shapes
  const del = fileFields(RM_POOL, RM_WAV);
  assert.ok(encodeCommand(SET, 0x09, 0x0003, del), 'a normal session encodes it (K7 checks it in deleteFile)');
  assert.throws(() => encodeCommand(SET, 0x09, 0x0003, del, RO), /only through deleteCheckedFile/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0003, del, { ...RO, checkedDelete: { dir: RM_POOL, name: `MyBass1_${H('c')}.wav` } }), /only through deleteCheckedFile/);
  assert.ok(encodeCommand(SET, 0x09, 0x0003, del, { ...RO, checkedDelete: { dir: RM_POOL, name: RM_WAV } }));
  const songName = `MyBass_${H('a')}.artisong`;
  assert.throws(() => encodeCommand(SET, 0x09, 0x0003, fileFields('/Songs', songName), { ...RO, checkedDelete: { dir: '/Songs', name: songName } }), /not a user Bass settings file/);
  // reads and listings still go
  assert.ok(encodeCommand(SET, 0x01, 0x0004, rxMessages(0x0c, readRequest(502, 0))[0], RO));
  assert.ok(encodeCommand(SET, 0x01, 0x0004, rxMessages(0x0d, [...readRequest(0, 0), ...pathField(BASS)])[0], RO));
  assert.ok(encodeCommand(SET, 0x09, 0x0000, fileFields(BASS, B1981), RO));
  // a remove-only session is never also read-only or a load session
  const t = rmMock();
  assert.throws(() => new FileSession(t, { removeOnly: true, readOnly: true }), /removeOnly session cannot also/);
  assert.throws(() => new FileSession(t, { removeOnly: true, enableLoadSound: true }), /removeOnly session cannot also/);
  // through a session: nothing that changes the Orba goes out
  const { wav } = plantUser(t);
  const s = await removeSession(t);
  await assert.rejects(s.writeFile(BASS, NEWP, pattern(10), { allowWrite: true }), /OpenForWrite in a remove-only session/);
  await assert.rejects(s.mkdir('/Songs/X', { allowWrite: true }), /CreateDirectory in a remove-only session/);
  await assert.rejects(s._send(SET, 0x01, 0x0005), /remove-only session/);
  await assert.rejects(s._send(SET, 0x01, 0x0004, chunk), /remove-only session/);
  await assert.rejects(s.loadBassPreset(ORBA2BASS, t.fs.get(BASS, ORBA2BASS).data, { allowLoad: true }), /enableLoadSound/);
  // K7's deleteFile: refused, also for a file the session somehow calls its own (the two paths never mix)
  await assert.rejects(s.deleteFile(RM_POOL, RM_WAV, { allowWrite: true }), /not written by this session/);
  s._own.set(joinPath(BASS, RM_PRESET).toLowerCase(), { dir: BASS, name: RM_PRESET, state: 'closed' });
  await assert.rejects(s.deleteFile(BASS, RM_PRESET, { allowWrite: true }), /only through deleteCheckedFile/);
  s._own.set(joinPath(BASS, RM_PRESET).toLowerCase(), { dir: BASS, name: RM_PRESET, state: 'closed' });
  assert.equal((await s.cleanupOwnFiles()).every(d => d.deleted === false), true, 'the K7 cleanup cannot delete either');
  await assert.rejects(s._send(SET, 0x09, 0x0003, fileFields(RM_POOL, RM_WAV)), /only through deleteCheckedFile/);
  for (const [cmd, g, p] of MUTATING) assert.equal(count(t, cmd, g, p), 0, `${cmd}/${g}/${p}`);
  assert.equal(count(t, SET, 0x03, 0x0027) + count(t, SET, 0x03, 0x0022), 0);
  assert.ok(t.fs.get(BASS, RM_PRESET) && t.fs.get(RM_POOL, RM_WAV));
  assert.equal(s.stopped, null);
  // the one checked delete still works in that session
  s._own.clear();
  assert.deepEqual(await s.deleteCheckedFile(RM_POOL, RM_WAV, wav, { allowRemove: true }), { deleted: true });
  // and only for its one DeleteFile: afterwards the same file's DeleteFile is refused again, also after a refused one
  t.fs.addFile(RM_POOL, RM_WAV, wav);
  const n = deleteFrames(t).length;
  await assert.rejects(s._send(SET, 0x09, 0x0003, fileFields(RM_POOL, RM_WAV)), /only through deleteCheckedFile/);
  await assert.rejects(s.deleteCheckedFile(RM_POOL, RM_WAV, Uint8Array.from([...wav, 1]), { allowRemove: true }), /the size differs/);
  await assert.rejects(s._send(SET, 0x09, 0x0003, fileFields(RM_POOL, RM_WAV)), /only through deleteCheckedFile/);
  assert.equal(deleteFrames(t).length, n);
  assert.ok(t.fs.get(RM_POOL, RM_WAV));
});

// What the hardware data proves (P4a hardening H3): a transcript keeps only the first 48 bytes of a frame and its
// length. So the first 48 bytes and the length (260) of each DeleteFile frame, the 3-byte reply and the first 48
// bytes and length (144) of the listing after it come from the real R8/R9 runs; the rest of each frame is the same
// fileFields encoding (two 128-byte NUL-padded slots) that R8/R9 sent through K7's deleteFile.
test('P4a K7b the DeleteFile frame matches R8\'s and R9\'s recorded 48-byte view and length (260), the rest is the same fileFields encoding they ran through K7; the reply, and the listing\'s 48-byte view and length, match too (test/fixtures/hw-r8r9-delete.json)', async () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/hw-r8r9-delete.json', import.meta.url), 'utf8'));
  assert.deepEqual(fx.deletes.map(d => d.rung), ['R8', 'R9', 'R9']);
  assert.doesNotMatch(JSON.stringify(fx), /[A-Za-z]:[\\/]|Users[\\/]|AppData/i, 'no user path');
  const shown = (frame, len) => `${hex(frame.slice(0, 48))}${len > 48 ? ` …(+${len - 48})` : ''}`;
  for (const d of fx.deletes) {
    assert.match(d.dir, /^\/SamplePools\/User\/O2STEST_[0-9a-f]{32}$/);
    assert.match(d.name, /^O2STEST\d_[0-9a-f]{32}\.wav$/);
    const full = [0x03, 0x09, 0x00, 0x03, ...slot(d.dir), ...slot(d.name)];
    assert.equal(d.sent.len, full.length);
    assert.equal(d.sent.hex, shown(full, full.length), 'the fixture is the 48-byte view of exactly this frame');
    // the checked path, on the simulated Orba
    const t = rmMock();
    const bytes = t.fs.addFile(d.dir, d.name, mockWav(10));
    const s = await removeSession(t);
    const from = t.requests.length;
    await s.deleteCheckedFile(d.dir, d.name, bytes, { allowRemove: true });
    const sent = t.requests.slice(from);
    const k = sent.findIndex(p => isCmd(p, SET, 0x09, 0x0003));
    assert.deepEqual(sent[k], full, `${d.rung} ${d.name}`);
    assert.equal(shown(sent[k], sent[k].length), d.sent.hex);
    assert.equal(s.transcript.filter(e => e.op === 'DeleteFile' && e.dir === 'in').map(e => e.hex).join(), d.reply.hex, 'the Orba answered 01 00 00, as it did then');
    assert.equal(d.reply.len, 3);
    assert.equal(shown(sent[k + 1], sent[k + 1].length), d.listAfter.hex, 'then the listing of the folder, as R8/R9 sent it');
    assert.equal(sent[k + 1].length, d.listAfter.len);
    // K7's own path (what R8/R9 ran) sends the same bytes
    const u = new MockTransport({ files: { latencyMs: 0 } });
    const w = new FileSession(u, { timeoutMs: 60 });
    assert.equal(await w.mkdir(d.dir, { allowWrite: true }), 'created');
    assert.ok((await w.writeFile(d.dir, d.name, mockWav(10), { allowWrite: true })).ok);
    await w.deleteFile(d.dir, d.name, { allowWrite: true });
    assert.deepEqual(deleteFrames(u), [full]);
  }
});

test('P4a (SPEC 6.6) the simulated Orba\'s counters move as R8 and R9 recorded (a new pool folder: 002C; each WAV write and delete: 002E)', async () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/hw-r8r9-delete.json', import.meta.url), 'utf8'));
  const le = h => h.split(' ').reduce((v, b, i) => v + parseInt(b, 16) * 256 ** i, 0);
  const steps = rung => fx.counters[rung].filter(x => x.at).map(x => [le(x.preset), le(x.samplePool)]);
  const deltas = list => list.slice(1).map((x, i) => [x[0] - list[i][0], x[1] - list[i][1]]);
  assert.deepEqual(deltas(steps('R8')), [[1, 1], [0, 1]]);
  assert.deepEqual(deltas(steps('R9')), [[1, 1], [0, 2], [0, 1]]);
  for (const rung of ['R8', 'R9']) {
    const t = new MockTransport({ files: { latencyMs: 0 } });
    const s = new FileSession(t, { timeoutMs: 60 });
    const read = async () => { const c = await s.getCounters(); return [c.preset.value, c.samplePool.value]; };
    const dir = fx.deletes.find(d => d.rung === rung).dir, names = fx.deletes.filter(d => d.rung === rung).map(d => d.name);
    const seen = [await read()];
    assert.equal(await s.mkdir('/SamplePools/User', { allowWrite: true, existsOk: true }), 'exists');
    assert.equal(await s.mkdir(dir, { allowWrite: true }), 'created');
    for (const [i, name] of names.entries()) {
      if (i) await s.deleteFile(dir, names[i - 1], { allowWrite: true });
      await s.writeFile(dir, name, mockWav(10 + i), { allowWrite: true });
      seen.push(await read());
    }
    await s.deleteFile(dir, names.at(-1), { allowWrite: true });
    seen.push(await read());
    assert.deepEqual(deltas(seen), deltas(steps(rung)), rung);
  }
});

test('P4a (SPEC 6.6) the remove seeds: a 1,693-line factory list naming every seeded factory file, the factory flags, the saved state, three songs and the autosave song; off by default', async () => {
  const plain = new MockFs();
  assert.equal(plain.get('/', MOCK_FACTORY_LIST_FILE.name), null, 'off by default: the seeded Orba of every other test is unchanged');
  assert.equal(plain.get('/Songs', MOCK_SONGS.uses), null);
  const fs = new MockFs({ removeSeeds: true });
  const listBytes = fs.get('/', MOCK_FACTORY_LIST_FILE.name).data;
  const list = parseFactoryList(listBytes);
  assert.equal(list.count, 1693);
  assert.equal(new TextDecoder().decode(listBytes).split('\r\n').length - 1, 1693, 'CRLF lines');
  const all = [];
  const walk = p => { for (const e of fs.list(p)) { const q = joinPath(p, e.name); if (e.dir) walk(q); else all.push([p, e.name]); } };
  walk('/');
  const factory = all.filter(([d, n]) => fs.get(d, n).factory);
  assert.deepEqual(factory.filter(([d, n]) => !list.paths.has(joinPath(d, n).toLowerCase())), [], 'every factory-flagged file is in the list');
  assert.deepEqual(all.filter(([d, n]) => list.paths.has(joinPath(d, n).toLowerCase()) && !fs.get(d, n).factory), [], 'and every listed file is flagged');
  const presets = factory.filter(([d]) => d.startsWith('/Presets/'));
  assert.equal(presets.length, 7);
  for (const [d, n] of presets) {
    assert.match(new TextDecoder().decode(fs.get(d, n).data), /factory="1" readOnly="1"/, n);
    const forced = plain.get(d, n).listCrc !== crc16arc(plain.get(d, n).data);
    assert.equal(fs.get(d, n).listCrc, forced ? plain.get(d, n).listCrc : crc16arc(fs.get(d, n).data), 'the CRCs the real unit listed, as in the plain seed');
    assert.equal(fs.get(d, n).data.length, plain.get(d, n).data.length);
  }
  const used = mockUsedSound();
  assert.equal(used.title, MOCK_USED_NAME);
  assert.deepEqual(fs.get(BASS, used.presetName).data, used.presetBytes);
  for (const [name, bytes] of used.samples) assert.deepEqual(fs.get(`/SamplePools/User/${used.poolFolder}`, name).data, bytes);
  assert.equal(fs.get(BASS, used.presetName).factory, false);
  const song = n => new TextDecoder().decode(fs.get('/Songs', n).data);
  assert.match(song(MOCK_SONGS.uses), new RegExp(`<PresetRef fileName="${used.presetName}" name="${MOCK_USED_NAME}"`));
  for (const n of [MOCK_SONGS.plain, MOCK_SONGS.unreadable, MOCK_AUTOSAVE_SONG]) assert.doesNotMatch(song(n), new RegExp(MOCK_USED_NAME));
  assert.match(new TextDecoder().decode(fs.get('/', MOCK_STATE_FILE.name).data), /^<\?xml[\s\S]*<TemariState [^>]*songFileName="DefaultSavedSong.artisong"/);
  // --mock-fault=song-unreadable: that one song cannot be opened, every time; the others read
  const t = rmMock();
  assert.equal(applyMockFault(t, 'song-unreadable'), true);
  assert.ok((await new FileSession(t, { readOnly: true, timeoutMs: 60 }).readFile('/Songs', MOCK_SONGS.plain)).length > 0);
  for (let i = 0; i < 2; i++) assert.equal((await new FileSession(t, { readOnly: true, timeoutMs: 60 }).readFile('/Songs', MOCK_SONGS.unreadable).catch(e => e)).codeName, 'FileNotFound');
  assert.ok((await new FileSession(t, { readOnly: true, timeoutMs: 60 }).readFile('/Songs', MOCK_SONGS.uses)).length > 0);
  // DeleteFile works on any file, factory ones included: the guard is the app's, not the Orba's (the log says which)
  const raw = rmMock();
  assert.deepEqual(await raw.request([SET, 0x09, 0x00, 0x03, ...slot(BASS), ...slot(ORBA2BASS)]), [0x01, 0x00, 0x00]);
  assert.deepEqual(raw.deletes, [{ dir: BASS, name: ORBA2BASS, factory: true }]);
});

// ---- P4a hardening (2026-12-04): defence in depth for the remove path (K7b) -----------------------------------
// Each test below fails on a copy of the code with its hardening item taken back out (mut-p4ah in the build notes).
const srcFiles = () => {
  const root = new URL('../src/', import.meta.url), out = [];
  const walk = rel => { for (const e of readdirSync(new URL(rel || '.', root), { withFileTypes: true })) { const p = `${rel}${e.name}`; if (e.isDirectory()) walk(`${p}/`); else out.push(p); } };
  walk('');
  return out.map(f => ({ f, text: readFileSync(new URL(f, root), 'latin1') }));
};

test('P4a-H4 source: deleteCheckedFile appears in src/ only in core/files.js and core/install.js; removeUserPreset only in core/install.js and renderer/soundtransfer.js', () => {
  const files = srcFiles();
  assert.ok(files.length >= 70 && files.some(x => x.f === 'core/files.js') && files.some(x => x.f === 'renderer/soundtransfer.js'), `walked all of src/ (${files.length} files)`);
  const where = id => files.filter(x => x.text.includes(id)).map(x => x.f).sort();
  assert.deepEqual(where('deleteCheckedFile'), ['core/files.js', 'core/install.js']);
  assert.deepEqual(where('removeUserPreset'), ['core/install.js', 'renderer/soundtransfer.js'], 'P4b1 (F1): the remove transfer layer is its one caller; the engine and main.js name neither');
});

test('P4a-H6 deleteCheckedFile: every refusal carries err.reason; only the three "changed on the Orba" reasons (gone, another size, other bytes) are DELETE_CHANGED_REASONS', async () => {
  assert.deepEqual([...DELETE_CHANGED_REASONS], ['notListed', 'sizeDiffers', 'bytesDiffer']);
  const t = rmMock();
  const { preset } = plantUser(t);
  const reason = p => p.then(() => 'deleted', e => { assert.equal(e.kind, 'refused', e.message); return e.reason; });
  // program errors of the caller: never DELETE_CHANGED_REASONS
  const normal = new FileSession(t, { timeoutMs: 60 });
  await normal.loadRemoveGuards();
  const program = {
    notRemoveOnly: await reason(normal.deleteCheckedFile(BASS, RM_PRESET, preset, { allowRemove: true })),
    noGuards: await reason(new FileSession(t, { removeOnly: true, timeoutMs: 60 }).deleteCheckedFile(BASS, RM_PRESET, preset, { allowRemove: true })),
  };
  const s = await removeSession(t);
  program.allowRemove = await reason(s.deleteCheckedFile(BASS, RM_PRESET, preset));
  program.policy = await reason(s.deleteCheckedFile('/Songs', RM_PRESET, preset, { allowRemove: true }));
  const longPool = `/SamplePools/User/${'A'.repeat(40)}_${H('b')}`, longWav = `${'B'.repeat(40)}_${H('c')}.wav`;
  assert.equal(removeAllowedByPolicy(longPool, longWav), true, 'the shape passes; the 108-character path limit does not');
  program.pathTooLong = await reason(s.deleteCheckedFile(longPool, longWav, preset, { allowRemove: true }));
  program.factoryList = await reason(s.deleteCheckedFile(BASS, ORBA2BASS, t.fs.get(BASS, ORBA2BASS).data, { allowRemove: true }));
  s.openFile = { mode: 'read', dir: BASS, name: B1981, confirmed: false };
  program.fileOpen = await reason(s.deleteCheckedFile(BASS, RM_PRESET, preset, { allowRemove: true }));
  s.openFile = null;
  program.noPcBytes = await reason(s.deleteCheckedFile(BASS, RM_PRESET, null, { allowRemove: true }));
  assert.deepEqual(program, { notRemoveOnly: 'notRemoveOnly', noGuards: 'noGuards', allowRemove: 'allowRemove', policy: 'policy', pathTooLong: 'policy', factoryList: 'factoryList', fileOpen: 'fileOpen', noPcBytes: 'noPcBytes' });
  for (const r of Object.values(program)) assert.ok(!DELETE_CHANGED_REASONS.includes(r), r);
  // what changed on the Orba (and the flags: a file identical to the PC copy that says factory or readOnly did not
  // change, and no plan holds such a copy, so those two are program errors too)
  const flipped = Uint8Array.from(preset); flipped[60] ^= 1;
  const fac = `Fac_${H('1')}.artipreset`, ro = `Ro_${H('2')}.artipreset`;
  const facBytes = t.fs.addFile(BASS, fac, ascii('<?xml version="1.0"?>\r\n<PresetEntry name="Fac" mode="Bass" readOnly="0" factory="1"/>\r\n'));
  const roBytes = t.fs.addFile(BASS, ro, ascii('<?xml version="1.0"?>\r\n<PresetEntry name="Ro" mode="Bass" readOnly="1" factory="0"/>\r\n'));
  const changed = {
    notListed: await reason(s.deleteCheckedFile(BASS, `MyBass_${H('e')}.artipreset`, preset, { allowRemove: true })),
    sizeDiffers: await reason(s.deleteCheckedFile(BASS, RM_PRESET, preset.slice(0, -1), { allowRemove: true })),
    bytesDiffer: await reason(s.deleteCheckedFile(BASS, RM_PRESET, flipped, { allowRemove: true })),
    factoryFlag: await reason(s.deleteCheckedFile(BASS, fac, facBytes, { allowRemove: true })),
    readOnlyFlag: await reason(s.deleteCheckedFile(BASS, ro, roBytes, { allowRemove: true })),
  };
  assert.deepEqual(changed, { notListed: 'notListed', sizeDiffers: 'sizeDiffers', bytesDiffer: 'bytesDiffer', factoryFlag: 'factoryFlag', readOnlyFlag: 'readOnlyFlag' });
  for (const r of ['factoryFlag', 'readOnlyFlag']) assert.ok(!DELETE_CHANGED_REASONS.includes(r), r);
  assert.equal(deleteFrames(t).length, 0);
  assert.equal(s.stopped, null);
});

test('P4a-H15 deleteCheckedFile: a listing has no size on this firmware (spec §2.8), so the size is checked on the read-back, before the byte compare and any DeleteFile (sizeDiffers)', async () => {
  const t = rmMock();
  const { wav } = plantUser(t);
  const s = await removeSession(t);
  const entry = (await s.listDirectory(RM_POOL)).find(e => e.name === RM_WAV);
  assert.deepEqual(Object.keys(entry).sort(), ['attr', 'crc', 'dir', 'flags', 'name'], 'a listing entry: name, attributes and CRC; no size');
  // the PC copy is the Orba's file with one byte more, or one byte less: the bytes they share agree, only the size differs
  for (const bytes of [Uint8Array.from([...wav, 0]), wav.slice(0, -1)]) {
    const e = await s.deleteCheckedFile(RM_POOL, RM_WAV, bytes, { allowRemove: true }).catch(x => x);
    assert.equal(e.reason, 'sizeDiffers', e.message);
    assert.match(e.message, new RegExp(`is ${wav.length} bytes, the PC copy ${bytes.length}: the size differs`));
  }
  assert.equal(deleteFrames(t).length, 0);
  assert.ok(t.fs.get(RM_POOL, RM_WAV));
});

test('P4a-H10 loadRemoveGuards counts the different paths, not the lines: 1,000 copies of one line, or 999 paths written twice, are refused', async () => {
  const one = '.\\Root\\Presets\\Bass\\X_1.artipreset\r\n';
  assert.deepEqual([parseFactoryList(ascii(one.repeat(1000))).count, parseFactoryList(ascii(one.repeat(1000))).paths.size], [1000, 1], '1,000 lines, one path');
  const t = rmMock();
  t.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, ascii(one.repeat(1000)));
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  await assert.rejects(s.loadRemoveGuards(), /has 1 entries; it must have 1000-5000/);
  await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, userPreset(), { allowRemove: true }), /loadRemoveGuards\(\) first/);
  const lines = n => new TextDecoder().decode(mockFactoryList([joinPath(BASS, ORBA2BASS)], n));
  const upper = text => text.split('\r\n').map(l => (l ? `.\\Root\\${l.slice(7).toUpperCase()}` : l)).join('\r\n');
  for (const [why, text, ok] of [['999 twice', lines(999) + lines(999), false], ['999 and the same in capitals', lines(999) + upper(lines(999)), false], ['1,000 twice', lines(1000) + lines(1000), true]]) {
    const u = rmMock();
    u.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, ascii(text));
    const us = new FileSession(u, { removeOnly: true, timeoutMs: 60 });
    if (ok) assert.equal((await us.loadRemoveGuards()).count, 1000, why);
    else await assert.rejects(us.loadRemoveGuards(), /has 999 entries; it must have 1000-5000/, why);
  }
});

test('P4a-H12 the armed DeleteFile is module-private: no data property set on a remove-only session arms one, removeOnly cannot be switched off, and the arming ends before the Orba answers', async () => {
  const t = rmMock();
  const { wav } = plantUser(t);
  const s = await removeSession(t);
  const del = fileFields(RM_POOL, RM_WAV);
  for (const prop of ['_checkedDelete', 'checkedDelete', '_armed', 'armed', '_armedDelete']) {
    s[prop] = { dir: RM_POOL, name: RM_WAV };
    await assert.rejects(s._send(SET, 0x09, 0x0003, del), /only through deleteCheckedFile/, prop);
  }
  assert.throws(() => { s.removeOnly = false; }, TypeError, 'removeOnly cannot be switched off');
  assert.throws(() => Object.defineProperty(s, 'removeOnly', { value: false }), TypeError);
  assert.equal(s.removeOnly, true);
  await assert.rejects(s._send(SET, 0x09, 0x0003, del), /only through deleteCheckedFile/);
  assert.throws(() => { new FileSession(t, { timeoutMs: 60 }).removeOnly = true; }, TypeError, 'nor switched on later');
  assert.equal(deleteFrames(t).length, 0);
  // while deleteCheckedFile waits for the Orba's answer to its one DeleteFile, nothing is armed any more: another
  // task that tries a DeleteFile in that wait (after the frame went out, before the answer) is refused
  const request = t.request.bind(t);
  let inner = null, nested = false;
  t.request = async (p, o) => {
    if (isCmd(p, SET, 0x09, 0x0003) && !nested) {
      nested = true;
      await Promise.resolve();   // another task: it runs once the sending code has returned to its await
      inner = await s._send(SET, 0x09, 0x0003, del).then(() => 'sent', e => e.message);
    }
    return request(p, o);
  };
  assert.deepEqual(await s.deleteCheckedFile(RM_POOL, RM_WAV, wav, { allowRemove: true }), { deleted: true });
  assert.match(inner, /only through deleteCheckedFile/);
  assert.equal(deleteFrames(t).length, 1);
  assert.equal(s.stopped, null);
});

// ---- P4a hardening, round 2 (2026-12-04): the checkers' nits on the device layer ----------------------------------
test('P4a-H12 (round 2) the armed DeleteFile is taken by its own encode: a DeleteFile tried from inside that same _send (the transcript log, the transport\'s request call) is refused', async () => {
  const del = fileFields(RM_POOL, RM_WAV);
  // from the transport's request call, synchronously (no await before it): the frame is on its way, nothing is armed
  const t = rmMock();
  const { wav } = plantUser(t);
  const s = await removeSession(t);
  const request = t.request.bind(t);
  let inner = null, nested = false;
  t.request = (p, o) => {
    if (isCmd(p, SET, 0x09, 0x0003) && !nested) { nested = true; inner = s._send(SET, 0x09, 0x0003, del).then(() => 'sent', e => e.message); }
    return request(p, o);
  };
  assert.deepEqual(await s.deleteCheckedFile(RM_POOL, RM_WAV, wav, { allowRemove: true }), { deleted: true });
  assert.match(await inner, /only through deleteCheckedFile/);
  assert.equal(deleteFrames(t).length, 1);
  assert.equal(s.stopped, null);
  // from the transcript log of the DeleteFile going out (it runs between the encode and the transport)
  const u = rmMock();
  const p = plantUser(u);
  const us = await removeSession(u);
  const log = us._log.bind(us);
  let fromLog = null;
  us._log = (dir, op, bytes, note) => {
    if (dir === 'out' && op === 'DeleteFile' && fromLog === null) fromLog = us._send(SET, 0x09, 0x0003, del).then(() => 'sent', e => e.message);
    return log(dir, op, bytes, note);
  };
  assert.deepEqual(await us.deleteCheckedFile(RM_POOL, RM_WAV, p.wav, { allowRemove: true }), { deleted: true });
  assert.match(await fromLog, /only through deleteCheckedFile/);
  assert.equal(deleteFrames(u).length, 1);
});

test('P4a-H10 (round 2) parseFactoryList counts a line only as a file path: an empty, "." or ".." part, a space at either end of a part, or a character that is not printable ASCII refuses the whole list', async () => {
  const ok = parseFactoryList(ascii('.\\Root\\.factorySamplesLoaded\r\n.\\Root\\Presets\\Bass\\Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset\r\n.\\Root\\SamplePools\\Fill #1\\a-b.wav\r\n'));
  assert.deepEqual([...ok.paths], ['/.factorysamplesloaded', '/presets/bass/orba2bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset', '/samplepools/fill #1/a-b.wav']);
  for (const line of ['.\\Root\\Presets\\\\Bass\\x.artipreset', '.\\Root\\Presets\\Bass\\', '.\\Root\\.\\x.wav', '.\\Root\\..\\x.wav', '.\\Root\\ x.wav', '.\\Root\\x.wav ', '.\\Root\\Presets \\x.wav', '.\\Root\\a\tb.wav']) {
    assert.throws(() => parseFactoryList(ascii(`${line}\r\n`)), /not a file path/, JSON.stringify(line));
  }
  assert.throws(() => parseFactoryList([...ascii('.\\Root\\Caf'), 0xc3, 0xa9, ...ascii('.wav\r\n')]), /not a file path/, 'a letter that is not ASCII');
  // one such line among 1,693 refuses the whole list, and deleteCheckedFile then refuses too
  const t = rmMock();
  const good = new TextDecoder().decode(mockFactoryList([joinPath(BASS, ORBA2BASS)]));
  assert.ok(good.includes('\\Fill\\Fill0010'));
  t.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, ascii(good.replace('\\Fill\\Fill0010', '\\Fill\\\\Fill0010')));
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  await assert.rejects(s.loadRemoveGuards(), /not a file path \(line 13; spec K7b\)/);
  await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, userPreset(), { allowRemove: true }), /loadRemoveGuards\(\) first/);
  // the simulated list (as the real one) passes
  assert.equal((await new FileSession(rmMock(), { removeOnly: true, timeoutMs: 60 }).loadRemoveGuards()).count, MOCK_FACTORY_LIST_LINES);
});

// ---- P4a hardening, round 3 (2026-12-04): the flags with any value (R5); the factory list's end and its Bass files (R6) ----
test('P4a-R5 (round 3) deleteCheckedFile refuses a settings file whose factory= or readOnly= says anything but "0" ("true", "01", "&#49;", "", unquoted, "yes", " 0"), before its DeleteFile; "0" in either quote is deleted', async () => {
  const t = rmMock();
  plantUser(t);
  const s = await removeSession(t);
  const ids = '0123456789abcdef';
  let i = 0;
  const plant = attrs => {
    const name = `Flag${i}_${H(ids[i % 16])}.artipreset`;
    i++;
    return [name, t.fs.addFile(BASS, name, ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n<PresetEntry name="Flag" mode="Bass" ${attrs}/>\r\n`))];
  };
  for (const [attrs, reason, msg] of [
    ['readOnly="0" factory="true"', 'factoryFlag', /says factory="true"; only factory="0" is removed, so it is never deleted \(spec K7b\)$/],
    ['readOnly="0" factory="01"', 'factoryFlag', /says factory="01";/],
    ['readOnly="0" factory="&#49;"', 'factoryFlag', /says factory="&#49;";/],
    ['readOnly="0" factory=""', 'factoryFlag', /says factory="";/],
    ['readOnly="0" factory=1', 'factoryFlag', /says factory=\(no quoted value\);/],
    ['readOnly="0" FACTORY="0" factory="yes"', 'factoryFlag', /says factory="yes";/],
    ['factory="0" readOnly="yes"', 'readOnlyFlag', /says readOnly="yes"; only readOnly="0" is removed/],
    ['factory="0" readonly=\'true\'', 'readOnlyFlag', /says readOnly="true";/],
    ['factory="0" readOnly = " 0"', 'readOnlyFlag', /says readOnly=" 0";/],
    ['factory="0" readOnly="0"><SoundPreset factory="2"/></PresetEntry', 'factoryFlag', /says factory="2";/],
    // the checkers' second review (N2-flag-subguards): an unquoted readOnly, and an upper-case FACTORY that says "1"
    ['factory="0" readOnly=1', 'readOnlyFlag', /says readOnly=\(no quoted value\);/],
    ['FACTORY="1" readOnly="0"', 'factoryFlag', /says factory="1";/],
  ]) {
    const [name, bytes] = plant(attrs);
    const e = await s.deleteCheckedFile(BASS, name, bytes, { allowRemove: true }).then(() => null, x => x);
    assert.equal(e?.kind, 'refused', attrs);
    assert.equal(e.reason, reason, attrs);
    assert.match(e.message, msg, attrs);
    assert.ok(!DELETE_CHANGED_REASONS.includes(e.reason));
    assert.ok(t.fs.get(BASS, name), attrs);
  }
  assert.equal(deleteFrames(t).length, 0, 'no DeleteFile for any of them');
  assert.equal(s.stopped, null, 'refusals, not stops');
  // "0", in either quote, with white space and line breaks around '=', any case of the name: deleted
  for (const attrs of ['factory="0" readOnly="0"', 'factory = \'0\'\r\n             readOnly=\t"0"', 'FACTORY="0" ReadOnly="0"', '']) {
    const [name, bytes] = plant(attrs);
    assert.deepEqual(await s.deleteCheckedFile(BASS, name, bytes, { allowRemove: true }), { deleted: true }, JSON.stringify(attrs));
  }
  assert.equal(deleteFrames(t).length, 4);
});

test('P4a-S2 (hardening round 4) deleteCheckedFile refuses a settings file that is not plain (a byte outside 0x20-0x7E but tab, LF and CR; a "<!"): notPlain, after the byte compare and before its DeleteFile; not a "changed on the Orba" reason; a plain one with tabs and LF only is deleted', async () => {
  const t = rmMock();
  plantUser(t);
  const s = await removeSession(t);
  const ids = '0123456789abcdef';
  let i = 0;
  const plant = bytes => { const name = `Odd${i}_${H(ids[i % 16])}.artipreset`; i++; t.fs.addFile(BASS, name, bytes); return name; };
  const base = '<?xml version="1.0" encoding="UTF-8"?>\r\n<PresetEntry name="Odd" mode="Bass" factory="0" readOnly="0"/>\r\n';
  for (const [why, bytes] of [
    ['a UTF-8 letter in the name', ascii(base.replace('name="Odd"', 'name="Caf\xC3\xA9"'))],
    ['a name hidden behind overlong quote bytes', ascii(base.replace('name="Odd"', 'x="\xC0\xA2 name=\xC0\xA2Hidden\xC0\xA2" name="Odd"'))],
    ['a BOM', Uint8Array.from([0xef, 0xbb, 0xbf, ...ascii(base)])],
    ['a NUL', ascii(`${base}\0`)],
    ['a 0x7F', ascii(base.replace('Odd', 'O\x7Fdd'))],
    ['a 0xFF', ascii(base.replace('Odd', 'O\xFFdd'))],
    ['a comment', ascii(base.replace('<PresetEntry', '<!-- x --><PresetEntry'))],
    ['a CDATA section', ascii(base.replace('/>\r\n', '><![CDATA[x]]></PresetEntry>\r\n'))],
    ['a DOCTYPE', ascii(base.replace('<PresetEntry', '<!DOCTYPE PresetEntry><PresetEntry'))],
  ]) {
    const name = plant(bytes);
    const e = await s.deleteCheckedFile(BASS, name, Uint8Array.from(bytes), { allowRemove: true }).then(() => null, x => x);
    assert.equal(e?.kind, 'refused', why);
    assert.equal(e.reason, 'notPlain', why);
    assert.equal(e.message, `refused: ${BASS}/${name} is not a plain settings file (a byte that is not plain text, or a <!): the app never deletes it (spec K7b)`, why);
    assert.ok(!DELETE_CHANGED_REASONS.includes(e.reason));
    assert.ok(t.fs.get(BASS, name), why);
  }
  assert.equal(deleteFrames(t).length, 0, 'no DeleteFile for any of them');
  assert.equal(s.stopped, null, 'refusals, not stops');
  // the byte compare comes first: another PC copy is bytesDiffer (the file changed), not notPlain
  const odd = ascii(base.replace('Odd', 'O\xFFdd'));
  const oddName = plant(odd);
  const e2 = await s.deleteCheckedFile(BASS, oddName, Uint8Array.from(ascii(base.replace('Odd', 'Oxdd'))), { allowRemove: true }).then(() => null, x => x);
  assert.equal(e2?.reason, 'bytesDiffer');
  // plain: tabs and LF only, an entity in a value that is not a name, a ">" in a value: deleted
  for (const bytes of [ascii(base.replace(/\r\n/g, '\n').replace(' mode=', '\tmode=')), ascii(base.replace('name="Odd"', 'name="Odd" description="a &quot;b&quot; &amp; c > d"'))]) {
    const name = plant(bytes);
    assert.deepEqual(await s.deleteCheckedFile(BASS, name, Uint8Array.from(bytes), { allowRemove: true }), { deleted: true }, JSON.stringify(String.fromCharCode(...bytes)));
  }
  assert.equal(deleteFrames(t).length, 2);
});

test('P4a-R6 (round 3) the factory list must end with a line break and name a Bass settings file (/Presets/Bass/*.artipreset); the simulated list (as the real one) does', async () => {
  const one = '.\\Root\\Presets\\Bass\\X_1.artipreset';
  assert.equal(parseFactoryList(ascii(`${one}\r\n`)).count, 1);
  assert.equal(parseFactoryList(ascii(`${one}\n`)).count, 1);
  assert.equal(parseFactoryList(ascii('')).count, 0, 'no text: no line (loadRemoveGuards refuses the count)');
  for (const text of [one, `${one}\r\n${one.slice(0, 20)}`, `${one}\r`]) assert.throws(() => parseFactoryList(ascii(text)), /does not end with a line break, so it may be cut short/, JSON.stringify(text));
  // the simulated list cut short (its last CRLF lost): refused, no guards kept, deleteCheckedFile refuses
  const full = mockFactoryList([joinPath(BASS, ORBA2BASS)]);
  const t = rmMock();
  t.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, full.slice(0, full.length - 2));
  const s = new FileSession(t, { removeOnly: true, timeoutMs: 60 });
  await assert.rejects(s.loadRemoveGuards(), /does not end with a line break/);
  await assert.rejects(s.deleteCheckedFile(BASS, RM_PRESET, userPreset(), { allowRemove: true }), /loadRemoveGuards\(\) first/);
  // a list that names no Bass settings file: none at all, or only other files (a Bass file that is not a settings
  // file, one in a deeper folder, a settings file of another part or of a folder named like Bass)
  for (const own of [[], ['/Presets/Bass/Notes.txt', '/Presets/Bass/Sub/X_1.artipreset', '/Presets/Lead/X_1.artipreset', '/Presets/BassX/X_1.artipreset', '/Bass/X_1.artipreset']]) {
    const u = rmMock();
    u.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList(own));
    const us = new FileSession(u, { removeOnly: true, timeoutMs: 60 });
    await assert.rejects(us.loadRemoveGuards(), /names no Bass settings file \(\/Presets\/Bass\/\*\.artipreset\)/, JSON.stringify(own));
    assert.throws(() => us.isFactoryFile(BASS, ORBA2BASS), /loadRemoveGuards/);
    await assert.rejects(us.deleteCheckedFile(BASS, RM_PRESET, userPreset(), { allowRemove: true }), /loadRemoveGuards\(\) first/);
  }
  // one is enough, in any case
  const v = rmMock();
  v.fs.addFile('/', MOCK_FACTORY_LIST_FILE.name, mockFactoryList(['/PRESETS/BASS/X_1.ARTIPRESET']));
  assert.equal((await new FileSession(v, { removeOnly: true, timeoutMs: 60 }).loadRemoveGuards()).count, MOCK_FACTORY_LIST_LINES);
  // the simulated list ends with CRLF and names the factory Bass settings files, as the real one (1,693 lines, 41 of them)
  const listBytes = rmMock().fs.get('/', MOCK_FACTORY_LIST_FILE.name).data;
  assert.deepEqual([listBytes.at(-2), listBytes.at(-1)], [0x0d, 0x0a]);
  assert.ok([...parseFactoryList(listBytes).paths].some(p => p === `${BASS}/${ORBA2BASS}`.toLowerCase()));
  assert.equal((await new FileSession(rmMock(), { removeOnly: true, timeoutMs: 60 }).loadRemoveGuards()).count, MOCK_FACTORY_LIST_LINES);
});

// ---- P4b1 (2026-12-06): the --mock remove faults reach only the simulated Orba (P4B-PLAN 1.13, F2-F3) ---------------
test('P4b1-F2 app.js mock wiring: removeSeeds only on the --mock transport; the fault line checks both fault lists before applyMockFault', () => {
  const app = readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const lines = app.split('\n');
  const one = re => { const hit = lines.filter(l => re.test(l)); assert.equal(hit.length, 1, String(re)); return hit[0]; };
  const tLine = one(/new MockTransport\(/);
  assert.match(tLine, /^const transport = flags\.mock \? new MockTransport\(\{[^}]*files: \{[^}]*\bremoveSeeds: true[^}]*\} \}\) : new OrbaTransport\(\);$/);
  assert.equal(app.split('removeSeeds').length - 1, 1, 'removeSeeds only on the --mock transport');
  const known = one(/^const mockFaultKnown = /);
  assert.equal(known, "const mockFaultKnown = n => MOCK_FAULTS.includes(n) || REMOVE_MOCK_FAULTS.includes(String(n).split(':')[0]);");
  const fault = one(/applyMockFault\(/);
  assert.equal(fault, "if (flags.mock && flags.mockFault && !(mockFaultKnown(flags.mockFault) && applyMockFault(transport, flags.mockFault))) console.error('mock fault: unknown name', flags.mockFault);");
  assert.ok(lines.indexOf(known) < lines.indexOf(fault) && lines.indexOf(tLine) < lines.indexOf(fault), 'the transport and the check come first');
  // The two lines, run as written: a known name arms one fault on the simulated Orba; any other arms none.
  const mockFaultKnown = new Function('MOCK_FAULTS', 'REMOVE_MOCK_FAULTS', `${known} return mockFaultKnown;`)(MOCK_FAULTS, REMOVE_MOCK_FAULTS);
  const arm = (name, mock = true) => {
    const t = new MockTransport({ files: { latencyMs: 0 } }), errors = [];
    let armed = 0;
    const orig = t.fault.bind(t);
    t.fault = (...a) => { armed++; return orig(...a); };
    new Function('flags', 'transport', 'mockFaultKnown', 'applyMockFault', 'console', fault)({ mock, mockFault: name }, t, mockFaultKnown, applyMockFault, { error: (...a) => errors.push(a) });
    return { armed, errors: errors.length };
  };
  for (const n of ['load-noanswer', 'load-error', 'song-unreadable', 'delete-noanswer', 'delete-noanswer:3', 'delete-noanswer:99']) assert.deepEqual(arm(n), { armed: 1, errors: 0 }, n);
  for (const n of ['delete-noanswer:0', 'delete-noanswer:100', 'song-unreadable:1', 'load-err', 'load-noanswer:2', '__proto__', 'constructor']) assert.deepEqual(arm(n), { armed: 0, errors: 1 }, n);
  assert.deepEqual(arm('delete-noanswer', false), { armed: 0, errors: 0 }, 'only with --mock');
});

test('P4b1-F3 applyMockFault touches the transport only: no FileSession, removeOnly, readOnly or .s. in its body', () => {
  const src = readFileSync(new URL('../src/core/mock.js', import.meta.url), 'utf8');
  const start = src.indexOf('export function applyMockFault(');
  assert.ok(start > 0);
  const body = src.slice(start, src.indexOf('\n}\n', start) + 2);
  assert.match(body, /return false;\n}$/, 'the whole body');
  for (const bad of ['FileSession', 'removeOnly', 'readOnly', '.s.']) assert.ok(!body.includes(bad), bad);
  assert.deepEqual([...new Set(body.match(/\bt\.\w+/g))], ['t.fault'], 'only t.fault(...) on the transport');
  assert.deepEqual([...REMOVE_MOCK_FAULTS], ['song-unreadable', 'delete-noanswer']);
});

// --- songs --- the one reserved name a session may open: /Songs/DefaultSavedSong.artisong, for READING, in a plain
// read-only session only (the Songs screen's "Save my Orba's song"). Writes, deletes, CRCs and every other session
// still refuse it, and so does every other reserved name, before anything is sent.
const AUTO = [...slot(AUTOSAVE_SONG.dir), ...slot(AUTOSAVE_SONG.name)];
const fileOps = t => t.requests.filter(p => p[1] === 0x09);

test('songs: a plain read-only session reads /Songs/DefaultSavedSong.artisong (the exact name only), sending nothing that changes the Orba', async () => {
  assert.deepEqual({ ...AUTOSAVE_SONG }, { dir: '/Songs', name: MOCK_AUTOSAVE_SONG });
  const t = mock({ removeSeeds: true });
  const want = t.fs.get('/Songs', MOCK_AUTOSAVE_SONG).data;
  const s = new FileSession(t, { timeoutMs: 200, readOnly: true });
  const got = await s.readFile('/Songs', 'DefaultSavedSong.artisong');
  assert.deepEqual(got, want);
  assert.match(new TextDecoder().decode(got), /<SongEntry\b/);
  assert.equal(t.openFile, null, 'Close was sent');
  for (const [cmd, g, p] of MUTATING) assert.equal(count(t, cmd, g, p), 0);
  assert.equal(count(t, SET, 0x09, 0x0000), 1, 'one OpenForRead');
  // Not a look-alike: another case, another folder, a near name, or the other reserved names.
  for (const [dir, name] of [['/Songs', 'defaultsavedsong.artisong'], ['/Songs', 'DefaultSavedSong2.artisong'], ['/', 'DefaultSavedSong.artisong'], ['/Songs/X', 'DefaultSavedSong.artisong'],
    ['/Songs', 'DefaultSavedSong.artisong2'], ['/Songs', 'tmp_x.artisong'], ['/Songs', '._x.artisong'], ['/Songs', '..']]) {
    const t2 = mock({ removeSeeds: true });
    await assert.rejects(new FileSession(t2, { timeoutMs: 200, readOnly: true }).readFile(dir, name), /starts with|dots/, `${dir}/${name}`);
    assert.equal(fileOps(t2).length, 0, `${dir}/${name}: nothing sent`);
  }
});

test('songs: any other session refuses to read it, and nothing may write, delete or CRC it, before anything is sent', async () => {
  // A writable session, a load-sound session and a remove-only session: the read is refused.
  for (const opts of [{}, { allowWrite: true }, { readOnly: true, enableLoadSound: true }, { removeOnly: true }]) {
    const t = mock({ removeSeeds: true });
    let s;
    try { s = new FileSession(t, { timeoutMs: 200, ...opts }); } catch (e) { assert.fail(`${JSON.stringify(opts)}: ${e.message}`); }
    await assert.rejects(s.readFile('/Songs', AUTOSAVE_SONG.name), /starts with/, JSON.stringify(opts));
    assert.equal(fileOps(t).length, 0, JSON.stringify(opts));
  }
  // Write and delete: refused in a writable session, and in a read-only one.
  const t = mock({ removeSeeds: true });
  const before = t.fs.get('/Songs', MOCK_AUTOSAVE_SONG).data;
  const w = new FileSession(t, { timeoutMs: 200 });
  await assert.rejects(w.writeFile('/Songs', AUTOSAVE_SONG.name, [1, 2, 3], { allowWrite: true }), /starts with/);
  await assert.rejects(w.deleteFile('/Songs', AUTOSAVE_SONG.name, { allowWrite: true }), /starts with|not written by this session|D9/);
  const ro = new FileSession(t, { timeoutMs: 200, readOnly: true });
  await assert.rejects(ro.writeFile('/Songs', AUTOSAVE_SONG.name, [1], { allowWrite: true }), /read-only|starts with/);
  await assert.rejects(ro.deleteFile('/Songs', AUTOSAVE_SONG.name, { allowWrite: true }), /read-only|starts with/);
  assert.equal(fileOps(t).length, 0);
  assert.deepEqual(t.fs.get('/Songs', MOCK_AUTOSAVE_SONG).data, before, 'the song is unchanged');
  // The field guards without the read flag (backup.js, install.js and every other caller) still refuse it.
  assert.throws(() => fileFields('/Songs', AUTOSAVE_SONG.name), /starts with/);
  assert.throws(() => checkFile('/Songs', AUTOSAVE_SONG.name), /starts with/);
  assert.ok(fileFields('/Songs', AUTOSAVE_SONG.name, { autosaveRead: true }));
  assert.throws(() => fileFields('/Songs', 'tmp_x.artisong', { autosaveRead: true }), /starts with/, 'the flag opens that one name only');
  assert.throws(() => checkFile('/Songs', AUTOSAVE_SONG.name, { autosaveRead: 'yes' }), /starts with/, 'only true');
});

test('songs: the encoder lets only OpenForRead in a plain read-only session name the autosave song', () => {
  assert.ok(encodeCommand(SET, 0x09, 0x0000, AUTO, { readOnly: true }), 'OpenForRead, read-only');
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, AUTO), /starts with/, 'OpenForRead, writable session');
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, AUTO, { readOnly: true, gates: { loadSound: true } }), /starts with/, 'OpenForRead, load-sound session');
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, AUTO, { readOnly: true, removeOnly: true }), /starts with|remove-only/, 'OpenForRead, remove-only');
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, AUTO, { removeOnly: true }), /starts with/, 'OpenForRead, remove-only session');
  for (const ctx of [{}, { readOnly: true }]) {
    assert.throws(() => encodeCommand(SET, 0x09, 0x0001, AUTO, ctx), /starts with|read-only/, `OpenForWrite ${JSON.stringify(ctx)}`);
    assert.throws(() => encodeCommand(SET, 0x09, 0x0003, AUTO, ctx), /starts with|read-only/, `DeleteFile ${JSON.stringify(ctx)}`);
    assert.throws(() => encodeCommand(GET, 0x09, 0x0006, AUTO, { ...ctx, gates: { getFileCrc: true } }), /starts with/, `GetFileCRC ${JSON.stringify(ctx)}`);
  }
  // The look-alikes are refused by the encoder too.
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, [...slot('/Songs'), ...slot('DefaultSavedSong2.artisong')], { readOnly: true }), /starts with/);
  assert.throws(() => encodeCommand(SET, 0x09, 0x0000, [...slot('/'), ...slot(AUTOSAVE_SONG.name)], { readOnly: true }), /starts with/);
});

test('songs: the backup still skips the autosave song (backup.js calls checkFile without the read flag)', () => {
  const src = readFileSync(new URL('../src/core/backup.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /autosaveRead/);
  assert.doesNotMatch(src, /AUTOSAVE_SONG/);
  const files = readFileSync(new URL('../src/core/files.js', import.meta.url), 'utf8');
  assert.equal((files.match(/fileFields\([^)]*autosaveRead/g) || []).length, 1, 'one fileFields call passes the flag: _read');
  assert.match(files, /fileFields\(dir, name, \{ autosaveRead: this\.readOnly === true && !this\.removeOnly && !this\.enableLoadSound \}\)/);
  assert.equal((files.match(/\{ autosaveRead \}/g) || []).length, 1, 'one checkFile call passes it: the encoder, OpenForRead only');
  assert.match(files, /const autosaveRead = readOnly === true && !removeOnly && gates\.loadSound !== true && entry\.name === 'OpenForRead';/);
});
// --- songs ---
// --- drumkit ---------------------------------------------------------------------------------------------
import { drumRemoveAllowedByPolicy, DRUM_PRESETS } from '../src/core/files.js';
test('drumkit: the drum remove rule is its own (K7b form); the Bass rule still refuses every drum path', () => {
  const H = c => c.repeat(32);
  assert.equal(DRUM_PRESETS, '/Presets/Drum');
  assert.equal(drumRemoveAllowedByPolicy('/Presets/Drum', `MyKit1_${H('a')}.artipreset`), true);
  assert.equal(drumRemoveAllowedByPolicy(`/SamplePools/User/UserDrums_${H('b')}`, `Kick_${H('c')}.wav`), true);
  assert.equal(drumRemoveAllowedByPolicy('/Presets/Drum', 'Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset'), true, 'the name rule alone; the factory list is checked at remove time');
  assert.equal(drumRemoveAllowedByPolicy('/SamplePools/ArtiphonBasic/FactoryDrums', `Kick_${H('c')}.wav`), false);
  assert.equal(drumRemoveAllowedByPolicy('/Presets/Bass', `MyKit1_${H('a')}.artipreset`), false);
  for (const [d, n] of [['/Presets/Drum', `MyKit1_${H('a')}.artipreset`], [`/SamplePools/User/UserDrums_${H('b')}`, `Kick_${H('c')}.wav`]]) assert.equal(removeAllowedByPolicy(d, n), d.startsWith('/SamplePools/User/'), `${d}: the Bass rule as before`);
});
test('drumkit: loadDrumPreset refuses without both switches or without its pad files; nothing is sent', async () => {
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const name = `MyKit1_${'a'.repeat(32)}.artipreset`, bytes = new Uint8Array([0x3c, 0x61, 0x2f, 0x3e]);
  const files = [{ dir: `/SamplePools/User/UserDrums_${'b'.repeat(32)}`, name: `Kick_${'c'.repeat(32)}.wav`, bytes: new Uint8Array(4) }];
  await assert.rejects(new FileSession(t, { readOnly: true, timeoutMs: 60 }).loadDrumPreset(name, bytes, { files, allowLoad: true }), /refused/);
  await assert.rejects(new FileSession(t, { readOnly: true, enableLoadSound: true, timeoutMs: 60 }).loadDrumPreset(name, bytes, { files }), /refused/);
  await assert.rejects(new FileSession(t, { readOnly: true, enableLoadSound: true, timeoutMs: 60 }).loadDrumPreset(name, bytes, { allowLoad: true }), /refused/);
  assert.equal(t.requests.length, 0);
});
// --- lead and chord ---------------------------------------------------------------------------------------
// Own sounds for Lead and Chord (ownparts.js): the two name reads, the two assigns, loadPartPreset, getPartName and
// the remove rule for /Presets/Lead and /Presets/Chord. Bass's frames are pinned as they were before.
import { PART_LOAD, LEAD_PRESETS, CHORD_PRESETS, BASS_PRESETS } from '../src/core/files.js';
import { OWN_PARTS } from '../src/core/ownparts.js';
import { SELECT, REG } from '../src/core/registers.js';
const fieldText = a => { const k = a.indexOf(0); return String.fromCharCode(...a.slice(0, k < 0 ? a.length : k)); };

test('lead/chord: files.js\'s part table agrees with ownparts.js (folders) and registers.js (assign and name registers); the commit is 03@0022 for every part', () => {
  assert.deepEqual(Object.keys(PART_LOAD), Object.keys(OWN_PARTS));
  assert.deepEqual([BASS_PRESETS, LEAD_PRESETS, CHORD_PRESETS], ['/Presets/Bass', '/Presets/Lead', '/Presets/Chord']);
  for (const [part, [dir, assign, nameReg]] of Object.entries(PART_LOAD)) {
    assert.equal(dir, OWN_PARTS[part].dir, part);
    assert.equal(assign, SELECT[part], part);
    assert.deepEqual([REG[OWN_PARTS[part].nameKey].domain, REG[OWN_PARTS[part].nameKey].addr], [0x03, nameReg], part);
    assert.equal(WHITELIST.find(e => e.cmd === SET && e.group === 0x03 && e.param === assign)?.gate, 'loadSound', part);
    assert.ok(isWhitelisted(GET, 0x03, nameReg), part);
  }
  assert.ok(!Object.hasOwn(PART_LOAD, 'drum'), 'a kit loads only through loadDrumPreset');
  assert.ok(Object.isFrozen(PART_LOAD) && Object.values(PART_LOAD).every(Object.isFrozen));
  assert.equal(SELECT_COMMIT.addr, 0x0022);
  assert.equal(WHITELIST.find(e => e.cmd === SET && e.group === 0x03 && e.param === SELECT_COMMIT.addr)?.name, 'SelectBassSlot', 'the transcript name stays');
});

test('lead/chord: the encoder gates AssignLeadPreset (03@0029) and AssignChordPreset (03@0028) as the Bass assign; LeadName and ChordName are plain GETs; 03@0023 and 03@0024 never', () => {
  const okAssign = [...field(RM_PRESET), 0];
  const ctx = { readOnly: true, gates: { loadSound: true } };
  for (const [param, label] of [[0x0029, 'AssignLeadPreset'], [0x0028, 'AssignChordPreset']]) {
    assert.throws(() => encodeCommand(SET, 0x03, param, okAssign), new RegExp(`${label} is gated`));
    assert.deepEqual(encodeCommand(SET, 0x03, param, okAssign, ctx), [SET, 0x03, 0x00, param, ...okAssign]);
    assert.throws(() => encodeCommand(SET, 0x03, param, [...field(RM_PRESET), 1], ctx), /slot must be 0/);
    assert.throws(() => encodeCommand(SET, 0x03, param, [0], ctx), /needs exactly \[name:128\]\[slot\]/);
    assert.throws(() => encodeCommand(SET, 0x03, param, [...field('LeadPiano.artipreset'), 0], ctx), /not a preset file name/);
    assert.throws(() => encodeCommand(SET, 0x03, param, okAssign, { ...ctx, removeOnly: true }), new RegExp(`${label} in a remove-only session`));
    assert.throws(() => encodeCommand(GET, 0x03, param, []), /not on the file-transfer whitelist/);
  }
  for (const param of [0x0019, 0x001a]) {
    assert.deepEqual(encodeCommand(GET, 0x03, param, []), [GET, 0x03, 0x00, param]);
    assert.throws(() => encodeCommand(GET, 0x03, param, [0]), /takes no data/);
    assert.throws(() => encodeCommand(SET, 0x03, param, [0], ctx), /not on the file-transfer whitelist/);
  }
  for (const param of [0x0023, 0x0024]) for (const cmd of [GET, SET]) assert.throws(() => encodeCommand(cmd, 0x03, param, okAssign, ctx), /not on the file-transfer whitelist/);
});

test('lead/chord: loadPartPreset lists the part\'s folder, reads the file back, then sends exactly its assign [name:128][00] and SET 03@0022 [00]; getPartName reads the part\'s name register', async () => {
  for (const [part, dir, assign, nameReg, stock] of [['lead', '/Presets/Lead', 0x0029, 0x0019, 'Orba 2 Lead'], ['chord', '/Presets/Chord', 0x0028, 0x001a, 'Orba 2 Chord']]) {
    const t = mock();
    const name = `MyPart_${'a'.repeat(32)}.artipreset`, bytes = pattern(1300);
    t.fs.addFile(dir, name, bytes);
    t.requests.length = 0;
    const s = new FileSession(t, { readOnly: true, enableLoadSound: true, timeoutMs: 60 });
    assert.equal((await s.getPartName(part)).text, stock);
    const res = await s.loadPartPreset(part, name, bytes, { allowLoad: true });
    assert.deepEqual([res.name, res.listingCrc, res.assign, res.select], [name, crc16arc(bytes), 0, 0]);
    assert.equal((await s.getPartName(part)).text, 'MyPart', 'the simulated Orba names the part after the assign');
    // the listing and the read are of the part's folder, and come before the assign
    const lists = t.requests.filter(p => isCmd(p, SET, 0x01, 0x0004) && p.length === 144 && p[7] === 0x0d).map(p => fieldText(p.slice(16)));
    assert.deepEqual(lists, [dir]);
    assert.deepEqual(t.requests.filter(p => isCmd(p, SET, 0x09, 0x0000)), [[SET, 0x09, 0x00, 0x00, ...slot(dir), ...slot(name)]]);
    assert.deepEqual(t.requests.filter(p => p[0] === SET && p[1] === 0x03), [[SET, 0x03, 0x00, assign, ...slot(name), 0x00], [SET, 0x03, 0x00, 0x22, 0x00]]);
    const at = f => t.requests.findIndex(f);
    assert.ok(at(p => isCmd(p, SET, 0x09, 0x0002)) < at(p => isCmd(p, SET, 0x03, assign)), 'the read-back is closed before the assign');
    assert.ok(isCmd(t.requests.at(-2), SET, 0x03, 0x0022) && isCmd(t.requests.at(-1), GET, 0x03, nameReg), 'the commit, then only the name read');
    assert.deepEqual([count(t, GET, 0x03, nameReg), count(t, GET, 0x03, 0x001b), count(t, SET, 0x03, 0x0027)], [2, 0, 0], 'never the Bass name or the Bass assign');
    for (const [cmd, g, p] of MUTATING) assert.equal(count(t, cmd, g, p), 0);
    const byOp = s.counts.byOp;
    assert.deepEqual([byOp[part === 'lead' ? 'AssignLeadPreset' : 'AssignChordPreset']?.out, byOp.SelectBassSlot?.out, byOp[part === 'lead' ? 'LeadName' : 'ChordName']?.out, byOp.AssignBassPreset, byOp.BassName], [1, 1, 2, undefined, undefined]);
  }
});

test('lead/chord: loadPartPreset refuses without both switches, an unknown part, a bad name or no bytes (nothing sent); a file only in another part\'s folder, or with other bytes, is never assigned', async () => {
  const t = mock();
  const name = `MyPart_${'b'.repeat(32)}.artipreset`, bytes = pattern(700);
  t.fs.addFile('/Presets/Bass', name, bytes);                                        // in the Bass folder, not the Lead one
  t.fs.addFile('/Presets/Chord', name, Uint8Array.from(bytes, (b, i) => (i === 100 ? b ^ 1 : b)));   // one byte differs
  t.requests.length = 0;
  for (const [opts, call] of [
    [{ readOnly: true }, s => s.loadPartPreset('lead', name, bytes, { allowLoad: true })],
    [{ removeOnly: true }, s => s.loadPartPreset('lead', name, bytes, { allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadPartPreset('lead', name, bytes)],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadPartPreset('chord', name, bytes, { allowLoad: 'yes' })],
    ...['drum', 'song', 'Lead', '__proto__', 'toString', '', undefined, null, ['lead']].map(p => [{ readOnly: true, enableLoadSound: true }, s => s.loadPartPreset(p, name, bytes, { allowLoad: true })]),
    [{ readOnly: true, enableLoadSound: true }, s => s.loadPartPreset('lead', 'LeadPiano.artipreset', bytes, { allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadPartPreset('chord', name, null, { allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, s => s.loadPartPreset('chord', name, Array.from(bytes), { allowLoad: true })],
    ...['drum', 'Lead', '__proto__', undefined].map(p => [{ readOnly: true }, s => s.getPartName(p)]),
  ]) await assert.rejects(call(new FileSession(t, { timeoutMs: 60, ...opts })), /refused/, JSON.stringify(opts));
  assert.equal(t.requests.length, 0, 'nothing was sent');
  const s = new FileSession(t, { readOnly: true, enableLoadSound: true, timeoutMs: 60 });
  await assert.rejects(s.loadPartPreset('lead', name, bytes, { allowLoad: true }), /\/Presets\/Lead\/MyPart_b{32}\.artipreset is not on the Orba; nothing loaded/);
  await assert.rejects(s.loadPartPreset('chord', name, bytes, { allowLoad: true }), /\/Presets\/Chord\/MyPart_b{32}\.artipreset on the Orba is not byte-identical/);
  assert.equal(t.requests.filter(p => p[0] === SET && p[1] === 0x03).length, 0, 'no assign, no commit');
  assert.equal(s.stopped, null, 'a refusal is not a device problem');
});

test('lead/chord: loadBassPreset and getBassName send the same frames as before Lead and Chord, and so do loadPartPreset("bass") and getPartName("bass")', async () => {
  // Pinned from the files.js of a3ec9df/9de148a (before loadPartPreset): GET 03@001B, the load, GET 03@001B again.
  const NAME = 'PinBass_0123456789abcdef0123456789abcdef.artipreset';
  const bytes = Uint8Array.from({ length: 1234 }, (_, i) => 0x20 + ((i * 7 + 3) % 90));
  for (const [load, read] of [[(s, ...a) => s.loadBassPreset(...a), s => s.getBassName()], [(s, ...a) => s.loadPartPreset('bass', ...a), s => s.getPartName('bass')]]) {
    const t = mock();
    t.fs.addFile('/Presets/Bass', NAME, bytes);
    t.requests.length = 0;
    const s = new FileSession(t, { readOnly: true, enableLoadSound: true, timeoutMs: 60 });
    assert.equal((await read(s)).text, 'Orba 2 Bass');
    const res = await load(s, NAME, bytes, { allowLoad: true });
    assert.deepEqual([res.name, res.listingCrc, res.assign, res.select], [NAME, 9879, 0, 0]);
    assert.equal((await read(s)).text, 'PinBass');
    assert.equal(t.requests.length, 47);
    assert.equal(t.requests.map(p => p.length).join(','), '4,144,4,4,4,4,4,16,4,4,4,4,4,260,16,4,4,4,4,4,16,4,4,4,4,4,4,4,16,4,4,4,4,4,4,4,16,4,4,4,4,4,4,4,133,5,4');
    assert.equal(createHash('sha256').update(t.requests.map(p => Buffer.from(p).toString('hex')).join('\n')).digest('hex'), '5f88d1f60158a8d67b2af3c711053d44f94a5314ccd6316913871d3d1e727cd8');
    assert.deepEqual(Object.fromEntries(Object.entries(s.counts.byOp).map(([k, v]) => [k, v.out])),
      { BassName: 2, RxBulkTransfer: 6, ProcessTxBulkTransfer: 6, CheckProcessTxStatus: 12, TxBulkTransfer: 17, OpenForRead: 1, Close: 1, AssignBassPreset: 1, SelectBassSlot: 1 });
  }
});

test('lead/chord: deleteCheckedFile removes a user Lead or Chord settings file with the Bass checks (K7b); the factory Lead and Chord files are refused by the list', async () => {
  const leadText = mode => Uint8Array.from(String.fromCharCode(...userPreset()).replace('mode="Bass"', `mode="${mode}"`), c => c.charCodeAt(0));
  for (const [dir, mode] of [['/Presets/Lead', 'Lead'], ['/Presets/Chord', 'Chords']]) {
    const t = rmMock();
    const bytes = t.fs.addFile(dir, RM_PRESET, leadText(mode));
    const s = await removeSession(t);
    // the bytes must still be the PC copy's, and the flags "0"
    await assert.rejects(s.deleteCheckedFile(dir, RM_PRESET, Uint8Array.from(bytes, (b, i) => (i === 50 ? b ^ 1 : b)), { allowRemove: true }), /not byte-identical/);
    assert.deepEqual(await s.deleteCheckedFile(dir, RM_PRESET, bytes, { allowRemove: true }), { deleted: true });
    assert.equal(t.fs.get(dir, RM_PRESET), null);
    assert.deepEqual(deleteFrames(t).map(p => [fieldText(p.slice(4, 132)), fieldText(p.slice(132, 260))]), [[dir, RM_PRESET]]);
  }
  const t = rmMock();
  const s = await removeSession(t);
  for (const [dir, name] of [['/Presets/Lead', 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset'], ['/Presets/Lead', '1981_7f571b780e7a4ff582d92f457d15ff0c.artipreset'], ['/Presets/Chord', 'StringSection_2c6abf623de54582aac34e5b7c032989.artipreset']]) {
    await assert.rejects(s.deleteCheckedFile(dir, name, t.fs.get(dir, name).data, { allowRemove: true }), /factory list; never deleted/, name);
  }
  // the Drum folder stays outside the rule
  t.fs.addFile('/Presets/Drum', RM_PRESET, userPreset());
  await assert.rejects(s.deleteCheckedFile('/Presets/Drum', RM_PRESET, userPreset(), { allowRemove: true }), /not a user Bass settings file or a sound file in a User pool/);
  assert.equal(deleteFrames(t).length, 0);
});
// --- end lead and chord ---
