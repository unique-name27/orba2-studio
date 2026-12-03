// The Add sound screen's file list in the main process (src/main/audiofind.js, redesign spec §5.5) on a
// temp folder: how deep it looks, the folders it never looks into, links and junctions never followed,
// the extension and size rules, skippedBig, the length from a WAV header (the engine's own sum, from
// the first 4 KB only), a file that is only in the cloud is never opened, the caps and `truncated`, and
// it only ever reads. No electron, no Orba. (The audio:list / audio:openListed handlers that hand the
// page tokens instead of paths run with a stand-in electron in test/reports.test.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { wavSeconds } from '../src/renderer/audio.js';

const require = createRequire(import.meta.url);
const fsp = require('node:fs/promises');
const { listAudio, wavHeaderSeconds, SKIP, LIMITS, MAX_WAV_SECONDS } = require('../src/main/audiofind.js');
const { AUDIO_EXTS } = require('../src/main/soundstore.js');
const EXTS = [...AUDIO_EXTS];
const MB = 1024 * 1024;

const tmpRoots = [];
function tempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'orba-audiofind-'));
  tmpRoots.push(d);
  return d;
}
test.after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

/** A PCM WAV: `seconds` of a quiet ramp; `extra` chunks go between 'fmt ' and 'data'; `claim` overrides the data size. */
function wavOf(seconds, { rate = 48000, channels = 1, bits = 16, extra = [], claim = null, riff = 'RIFF', wave = 'WAVE' } = {}) {
  const block = channels * bits / 8, data = Math.round(seconds * rate) * block;
  const chunks = extra.map(([id, size]) => { const c = Buffer.alloc(8 + size + (size & 1)); c.write(id, 0, 'latin1'); c.writeUInt32LE(size, 4); return c; });
  const head = Buffer.alloc(36);
  head.write(riff, 0, 'latin1'); head.write(wave, 8, 'latin1');
  head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * block, 28); head.writeUInt16LE(block, 32); head.writeUInt16LE(bits, 34);
  const dh = Buffer.alloc(8); dh.write('data', 0, 'latin1'); dh.writeUInt32LE(claim ?? data, 4);
  const body = Buffer.alloc(data);
  for (let i = 0; i + 1 < data; i += 2) body.writeInt16LE(((i % 400) - 200) * 20, i);
  const out = Buffer.concat([head, ...chunks, dh, body]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}
const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; };
/** A file of `size` bytes without writing them (only its length is set). */
const sized = (file, size, head = Buffer.alloc(0)) => { put(file, head); fs.truncateSync(file, size); return file; };
const byName = r => Object.fromEntries(r.files.map(f => [`${f.name}.${f.ext}`, f]));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function snapshot(dir) {
  const out = {};
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) out[path.relative(dir, p)] = 'link';
      else if (e.isDirectory()) { out[path.relative(dir, p) + path.sep] = 'dir'; walk(p); }
      else { const st = fs.statSync(p); out[path.relative(dir, p)] = `${st.size}:${st.mtimeMs}:${st.size < MB ? sha(fs.readFileSync(p)) : ''}`; }
    }
  };
  walk(dir);
  return out;
}

test('listAudio: the folder and one level under it by default; where names the folders; deeper with depth', async () => {
  const root = tempDir();
  put(path.join(root, 'Deep Sub 01.wav'), wavOf(1.5));
  put(path.join(root, 'orba', 'Sub 02.wav'), wavOf(0.5));
  put(path.join(root, 'orba', 'deeper', 'Sub 03.wav'), wavOf(0.25));
  put(path.join(root, 'Bass', 'Pluck.wav'), wavOf(1));
  const lab = { dir: root, label: 'Documents' };
  const r = await listAudio(lab, EXTS);
  assert.deepEqual(Object.keys(byName(r)).sort(), ['Deep Sub 01.wav', 'Pluck.wav', 'Sub 02.wav']);
  assert.deepEqual([r.skippedBig, r.truncated], [0, false]);
  const f = byName(r);
  assert.deepEqual(f['Deep Sub 01.wav'], {
    full: path.join(root, 'Deep Sub 01.wav'), name: 'Deep Sub 01', ext: 'wav', where: 'Documents',
    size: fs.statSync(path.join(root, 'Deep Sub 01.wav')).size, mtimeMs: fs.statSync(path.join(root, 'Deep Sub 01.wav')).mtimeMs, seconds: 1.5,
  });
  assert.equal(f['Sub 02.wav'].where, 'Documents › orba');
  assert.equal(f['Pluck.wav'].where, 'Documents › Bass');
  assert.equal(r.files[0].name, 'Deep Sub 01', 'the folder itself first, then the folders under it');
  assert.deepEqual((await listAudio(lab, EXTS, { depth: 0 })).files.map(x => x.name), ['Deep Sub 01']);
  const two = byName(await listAudio(lab, EXTS, { depth: 2 }));
  assert.equal(two['Sub 03.wav'].where, 'Documents › orba › deeper');
  assert.equal(two['Sub 03.wav'].seconds, 0.25);
  // no label: where is just the folders under it
  assert.equal(byName(await listAudio({ dir: root }, EXTS))['Sub 02.wav'].where, 'orba');
  // a folder that is not there, a file, or no folder at all: an empty list, never a throw
  const none = { files: [], skippedBig: 0, truncated: false };
  assert.deepEqual(await listAudio({ dir: path.join(root, 'missing'), label: 'X' }, EXTS), none);
  assert.deepEqual(await listAudio({ dir: path.join(root, 'Deep Sub 01.wav'), label: 'X' }, EXTS), none);
  assert.deepEqual(await listAudio({ dir: '', label: 'X' }, EXTS), none);
  assert.deepEqual(await listAudio(null, EXTS), none);
});

test('listAudio: hidden folders, node_modules, AppData and Artiphon are never looked into; links and junctions never followed', async (t) => {
  const root = tempDir(), outside = tempDir();
  put(path.join(outside, 'Elsewhere.wav'), wavOf(1));
  put(path.join(root, 'Kept.wav'), wavOf(1));
  for (const dir of ['.git', '$RECYCLE.BIN', 'node_modules', 'APPDATA', 'Artiphon', '.cache']) put(path.join(root, dir, `In ${dir.replace(/\W/g, '')}.wav`), wavOf(1));
  put(path.join(root, 'Artiphon Sounds', 'Near.wav'), wavOf(1));   // only the exact names are skipped
  put(path.join(root, '._Kept.wav'), wavOf(1));                     // Mac litter beside a real file
  put(path.join(root, '.hidden.wav'), wavOf(1));
  fs.symlinkSync(outside, path.join(root, 'Junction'), 'junction');
  let fileLink = false;
  try { fs.symlinkSync(path.join(outside, 'Elsewhere.wav'), path.join(root, 'Linked.wav'), 'file'); fileLink = true; }
  catch (e) { t.diagnostic(`a file symlink needs Developer Mode here (${e.code}); the junction case still runs`); }
  const r = await listAudio({ dir: root, label: 'Downloads' }, EXTS, { depth: 3 });
  assert.deepEqual(r.files.map(f => `${f.where}|${f.name}`).sort(), ['Downloads › Artiphon Sounds|Near', 'Downloads|Kept']);
  assert.ok(r.files.every(f => !f.full.startsWith(outside)), 'nothing from behind the junction');
  if (fileLink) assert.ok(!r.files.some(f => f.name === 'Linked'), 'a file symlink is not followed');
  for (const n of ['.git', '$RECYCLE.BIN', 'node_modules', 'AppData', 'appdata', 'Artiphon', 'ARTIPHON', '.x']) assert.ok(SKIP.test(n), n);
  for (const n of ['Artiphon Sounds', 'My AppData', 'orba', 'Sound Recordings', 'node_modules2']) assert.ok(!SKIP.test(n), n);
});

test('listAudio: a reparse point that lstat calls a plain file or folder (a OneDrive placeholder) is listed; a real link is not', async () => {
  const root = tempDir(), outside = tempDir();
  put(path.join(root, 'Placeholder.wav'), wavOf(1));
  put(path.join(root, 'Cloud folder', 'Inside.wav'), wavOf(0.5));
  put(path.join(outside, 'Elsewhere.wav'), wavOf(1));
  fs.symlinkSync(outside, path.join(root, 'Junction'), 'junction');
  const asLink = new Set(['Placeholder.wav', 'Cloud folder', 'Junction']);
  const linkish = e => ({ name: e.name, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true });
  const shown = { ...fsp, opendir: async dir => {
    const real = await fsp.opendir(dir);
    return (async function* () { for await (const e of real) yield asLink.has(e.name) ? linkish(e) : e; })();
  } };
  const r = await listAudio({ dir: root, label: 'Documents' }, EXTS, { fs: shown });
  assert.deepEqual(r.files.map(f => `${f.where}|${f.name}|${f.seconds}`).sort(), ['Documents › Cloud folder|Inside|0.5', 'Documents|Placeholder|1']);
});

test('listAudio: wav, mp3, flac, ogg and m4a of 1 KB or more; too big or over 10 minutes is counted in skippedBig', async () => {
  const root = tempDir();
  put(path.join(root, 'Upper.WAV'), wavOf(0.25));
  for (const ext of ['mp3', 'flac', 'ogg', 'm4a']) put(path.join(root, `Song ${ext}.${ext}`), Buffer.alloc(2048, 7));
  put(path.join(root, 'Upper case.MP3'), Buffer.alloc(2048, 7));
  for (const n of ['a.aiff', 'a.txt', 'a.wav.bak', 'noext', 'a.wma']) put(path.join(root, n), Buffer.alloc(2048, 1));
  fs.mkdirSync(path.join(root, 'folder.wav'));
  put(path.join(root, 'Tiny.wav'), wavOf(0.001));          // under 1 KB: left out, not counted
  put(path.join(root, 'Tiny.mp3'), Buffer.alloc(1023, 1));
  put(path.join(root, 'Just 1 KB.mp3'), Buffer.alloc(1024, 1));
  sized(path.join(root, 'Big.wav'), 64 * MB + 1, wavOf(0.01));
  sized(path.join(root, 'Exactly 64 MB.wav'), 64 * MB, wavOf(0.01));
  sized(path.join(root, 'Big.m4a'), 16 * MB + 1);
  sized(path.join(root, 'Exactly 16 MB.flac'), 16 * MB);
  // 8 kHz, 8-bit mono: 8000 bytes a second. The header and the length both say 601 s, or 600 s.
  const lowRate = s => wavOf(0, { rate: 8000, bits: 8, claim: 8000 * s });
  sized(path.join(root, 'Long.wav'), 44 + 8000 * 601, lowRate(601));
  sized(path.join(root, 'Ten minutes.wav'), 44 + 8000 * 600, lowRate(600));
  const r = await listAudio({ dir: root, label: 'Music' }, EXTS);
  const f = byName(r);
  assert.deepEqual(Object.keys(f).sort(), ['Exactly 16 MB.flac', 'Exactly 64 MB.wav', 'Just 1 KB.mp3', 'Upper case.mp3', 'Song flac.flac', 'Song m4a.m4a', 'Song mp3.mp3', 'Song ogg.ogg', 'Ten minutes.wav', 'Upper.wav'].sort());
  assert.equal(r.skippedBig, 3, 'Big.wav, Big.m4a and Long.wav');
  assert.equal(r.truncated, false);
  assert.equal(f['Upper.wav'].ext, 'wav', 'the extension in lower case');
  assert.equal(f['Upper.wav'].seconds, 0.25);
  assert.equal(f['Ten minutes.wav'].seconds, 600);
  for (const k of ['Song mp3.mp3', 'Song flac.flac', 'Exactly 16 MB.flac']) assert.equal(f[k].seconds, null, `${k}: only a WAV's length is read`);
  assert.deepEqual({ ...LIMITS }, { wav: 64 * MB, other: 16 * MB, min: 1024 });
  assert.equal(MAX_WAV_SECONDS, 600);
  // the caps can be set (smaller here), and only the extensions asked for are listed
  const small = await listAudio({ dir: root, label: 'Music' }, ['wav'], { limits: { wav: 30000 } });
  assert.deepEqual(small.files.map(x => x.name).sort(), ['Upper'], 'only wav; the 600 s file is over 30 000 bytes now');
  assert.equal(small.skippedBig, 4);
});

test('wavHeaderSeconds: the bytes in the data chunk that are really there over the byte rate, from the first 4 KB only (the engine\'s sum)', async () => {
  const dir = tempDir();
  const cases = {
    'mono 48 kHz 1.5 s': [wavOf(1.5), 1.5],
    'stereo 44.1 kHz 2 s': [wavOf(2, { rate: 44100, channels: 2 }), 2],
    '24-bit 96 kHz 0.5 s': [wavOf(0.5, { rate: 96000, bits: 24 }), 0.5],
    'an odd LIST chunk before data (padded)': [wavOf(1, { extra: [['LIST', 7], ['bext', 600]] }), 1],
    'data says more than the file holds': [wavOf(1, { claim: 48000 * 2 * 9 }), 1],
    'data says 0xFFFFFFFF (a stream)': [wavOf(0.75, { claim: 0xffffffff }), 0.75],
    'the data chunk starts after 4 KB': [wavOf(1, { extra: [['JUNK', 5000]] }), null],
    'RF64': [wavOf(1, { riff: 'RF64' }), null],
    'RIFF but not WAVE': [wavOf(1, { wave: 'AVI ' }), null],
    'not RIFF at all': [Buffer.alloc(4096, 0xff), null],
    'too short': [Buffer.from('RIFF\0\0\0\0WA'), null],
    'empty': [Buffer.alloc(0), null],
  };
  for (const [what, [bytes, want]] of Object.entries(cases)) {
    const file = put(path.join(dir, `${what.replace(/\W+/g, '_')}.wav`), bytes);
    const got = await wavHeaderSeconds(file);
    assert.equal(got, want, what);
    const engine = wavSeconds(new Uint8Array(bytes));
    if (want != null) assert.ok(Math.abs(engine - got) < 0.001, `${what}: the engine says ${engine}`);
  }
  // 'fmt ' after 'data': no rate when data is found, so no length (the engine says the same)
  const late = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVEdata\x10\0\0\0', 'latin1'), Buffer.alloc(16), wavOf(0).subarray(12, 36)]);
  assert.equal(await wavHeaderSeconds(put(path.join(dir, 'late.wav'), late)), null);
  assert.equal(wavSeconds(new Uint8Array(late)), null);
  assert.equal(await wavHeaderSeconds(path.join(dir, 'missing.wav')), null, 'a file that is not there');
  assert.equal(await wavHeaderSeconds(dir), null, 'a folder');
  // at most 4 KB is read, and the file is closed again
  const reads = [], closes = [];
  const watched = { ...fsp, open: async (p, flags) => {
    const fh = await fsp.open(p, flags);
    return { stat: () => fh.stat(), read: (buf, off, len, pos) => { reads.push([len, pos]); return fh.read(buf, off, len, pos); }, close: () => { closes.push(p); return fh.close(); } };
  } };
  const big = put(path.join(dir, 'Big header.wav'), wavOf(3));
  assert.equal(await wavHeaderSeconds(big, { fs: watched }), 3);
  assert.deepEqual(reads, [[4096, 0]]);
  assert.deepEqual(closes, [big]);
});

test('listAudio: a file that is only in the cloud (no blocks on disk) is listed without being opened', async () => {
  const root = tempDir();
  put(path.join(root, 'Online only.wav'), wavOf(1));
  put(path.join(root, 'Here.wav'), wavOf(1));
  const opened = [];
  const cloud = { ...fsp,
    lstat: async p => { const st = await fsp.lstat(p); return path.basename(p) === 'Online only.wav' ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { blocks: 0 }) : st; },
    open: async (p, flags) => { opened.push(path.basename(p)); return fsp.open(p, flags); },
  };
  const f = byName(await listAudio({ dir: root, label: 'Documents' }, EXTS, { fs: cloud }));
  assert.equal(f['Online only.wav'].seconds, null);
  assert.equal(f['Here.wav'].seconds, 1);
  assert.deepEqual(opened, ['Here.wav'], 'reading the online-only file would download it');
  // a real file on this disk has blocks (so the check never hides a local file's length)
  assert.ok(fs.statSync(path.join(root, 'Here.wav')).blocks > 0 || typeof fs.statSync(path.join(root, 'Here.wav')).blocks !== 'number');
});

test('listAudio: the caps (files, entries in a folder, folders, time) stop it and say truncated', async () => {
  const root = tempDir();
  for (let i = 1; i <= 5; i++) put(path.join(root, `Sub ${i}.wav`), wavOf(0.1));
  for (const s of ['A', 'B', 'C']) put(path.join(root, s, `In ${s}.wav`), wavOf(0.1));
  const lab = { dir: root, label: 'Downloads' };
  const all = await listAudio(lab, EXTS);
  assert.deepEqual([all.files.length, all.truncated], [8, false]);
  const three = await listAudio(lab, EXTS, { maxFiles: 3 });
  assert.deepEqual([three.files.length, three.truncated], [3, true]);
  const eight = await listAudio(lab, EXTS, { maxFiles: 8 });
  assert.deepEqual([eight.files.length, eight.truncated], [8, false], 'exactly the cap, nothing left: not truncated');
  const flat = tempDir();
  for (let i = 1; i <= 5; i++) put(path.join(flat, `Sub ${i}.wav`), wavOf(0.1));
  const five = await listAudio({ dir: flat, label: 'Music' }, EXTS, { maxFiles: 5 });
  assert.deepEqual([five.files.length, five.truncated], [5, false], 'five files, a cap of five, nothing left');
  const rootFive = await listAudio(lab, EXTS, { maxFiles: 5 });
  assert.equal(rootFive.files.length, 5);
  assert.equal(rootFive.truncated, true, 'the cap is reached with folders still to look in');
  const entries = await listAudio(lab, EXTS, { maxEntriesPerDir: 2 });
  assert.equal(entries.truncated, true);
  assert.ok(entries.files.length < 8);
  const dirs = await listAudio(lab, EXTS, { maxDirs: 2 });
  assert.equal(dirs.truncated, true);
  assert.deepEqual(dirs.files.filter(f => f.where !== 'Downloads').length, 1, 'the folder itself and one folder under it');
  // the time budget, on a clock the test moves: 600 ms per file looked at
  let now = 0;
  const slow = { ...fsp, lstat: async p => { now += 600; return fsp.lstat(p); } };
  const timed = await listAudio(lab, EXTS, { fs: slow, clock: () => now, budgetMs: 1500 });
  assert.equal(timed.truncated, true);
  assert.equal(timed.files.length, 3, 'after 1800 ms the next entry is not looked at');
  now = 0;
  const roomy = await listAudio(lab, EXTS, { fs: slow, clock: () => now, budgetMs: 60000 });
  assert.deepEqual([roomy.files.length, roomy.truncated], [8, false]);
  // the real caps
  const code = fs.readFileSync(new URL('../src/main/audiofind.js', import.meta.url), 'utf8');
  assert.match(code, /depth = 1, maxEntriesPerDir = 3000, maxDirs = 40, maxFiles = 400, budgetMs = 1500, clock = Date\.now,/);
});

test('listAudio and wavHeaderSeconds only read: nothing on disk changes; audiofind.js has no electron, no writes and no logging', async () => {
  const root = tempDir();
  put(path.join(root, 'A.wav'), wavOf(1));
  put(path.join(root, 'orba', 'B.mp3'), Buffer.alloc(4096, 3));
  put(path.join(root, 'orba', 'notes.txt'), 'x');
  fs.symlinkSync(tempDir(), path.join(root, 'Junction'), 'junction');
  const before = snapshot(root);
  const touched = [];
  const watched = new Proxy(fsp, { get: (o, k) => { if (typeof o[k] === 'function') touched.push(String(k)); return o[k]; } });
  const r = await listAudio({ dir: root, label: 'Desktop' }, EXTS, { fs: watched });
  assert.equal(r.files.length, 2);
  assert.deepEqual([...new Set(touched)].sort(), ['lstat', 'open', 'opendir']);
  assert.deepEqual(snapshot(root), before);
  const text = fs.readFileSync(new URL('../src/main/audiofind.js', import.meta.url), 'utf8');
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');   // the code, without its comments
  assert.ok(code.length > 2000 && code.includes('async function listAudio('));
  assert.doesNotMatch(code, /require\('electron'\)|writeFile|appendFile|\.write\(|mkdir|rename|unlink|\brm\(|rmdir|copyFile|symlink\(|truncate\(|ftruncate|Sync\(/);
  assert.doesNotMatch(code, /console\.|process\.std(out|err)/, 'never logs a name or a path');
  assert.doesNotMatch(code, /\bdh\.close\(/, 'the folder handle is closed by for-await only');
  assert.match(code, /^'use strict';$/m);
});
