// The Add sound screen's PC store (src/main/soundstore.js) on a temp folder: every path rebuilt from
// the id, no symlink or junction followed, a folder never reused, every file hashed on the way in and
// re-checked on the way out, only six manifest fields can change (v1 added keptAt, bassBefore and
// backRef), and a sound leaves only through the injected trash function. Also the transfer marker,
// the picked-audio read, the newest complete device backup, the pending-Bass check, the async
// Artiphon Connect check (src/main/automation.js), source checks on main.js / preload.js, and the
// busy guard's partner in the page: the note-history journal closes on pagehide only. No electron.
// (main.js itself runs in node with a stand-in electron in test/reports.test.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCapture } from '../src/renderer/engines/capture.js';
import { MOCK_FAULTS, REMOVE_MOCK_FAULTS } from '../src/core/mock.js';

const require = createRequire(import.meta.url);
const { SOUND_ID_RE, FORMAT, createSoundStore, createTransferState, readPickedAudio } = require('../src/main/soundstore.js');
const { PRESET_FILE_RE, UPDATE_KEYS, latestBackup, cleanPendingBass, PART_WORDS } = require('../src/main/soundstore.js');
const { isConnectRunning, connectCheck } = require('../src/main/automation.js');
const src = name => fs.readFileSync(new URL(`../src/main/${name}`, import.meta.url), 'utf8');

const tmpRoots = [];
function tempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'orba-soundstore-'));
  tmpRoots.push(d);
  return d;
}
test.after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

const hex = c => c.repeat(32);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const bytes = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 7) & 0xff);
/** A small made sound shaped like buildBassSound's output (the store does not look inside the bytes). */
function makeSound({ stem = 'Bassy', presetHex = 'a', poolHex = 'b', count = 3, createdAt = '2026-11-29T10:00:00.000Z', title = stem, part = 'bass' } = {}) {
  const id = `${stem}_${hex(presetHex)}`;
  const poolFolder = `${stem}_${hex(poolHex)}`;
  const samples = Array.from({ length: count }, (_, k) => ({ name: `${stem}${k}_${hex(String(k))}.wav`, bytes: bytes(400 >> k, k + 1) }));
  const presetBytes = bytes(300, 99);
  const totalBytes = presetBytes.length + samples.reduce((n, s) => n + s.bytes.length, 0);
  const manifest = {
    title, stem, part, f0: 89.76889038085938, T0: 41, count, noteName: 'F2', totalBytes, createdAt,   // part: the stored manifest always has it ('bass' when missing)
    source: { name: 'my bass.wav', seconds: 2.5 }, installedAt: null, loadedAt: null, lastResult: null,
    keptAt: null, bassBefore: null, backRef: null,   // v1: the stored manifest always has these (missing reads as null)
    // P1 (SPEC 5.5 [B3], 4.3): the load and listing marks, null until set (missing reads as null too).
    failedAt: null, failedWhy: null, unclearAt: null, lastBassAt: null, awayCheckedAt: null, foundAt: null,
    // P4b2a (SPEC 6.5 D3/D4, plan 2.2): the remove marks, null until set (missing reads as null too).
    removedAt: null, removeStartedAt: null,
  };
  return { id, poolFolder, presetBytes, samples, manifest };
}
const listAll = dir => {
  const out = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); out.push(path.relative(dir, p)); if (e.isDirectory()) walk(p); } };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
};
const readDoc = (root, id) => JSON.parse(fs.readFileSync(path.join(root, id, 'sound.json'), 'utf8'));
const writeDoc = (root, id, doc) => fs.writeFileSync(path.join(root, id, 'sound.json'), JSON.stringify(doc, null, 2));
const refused = re => err => { assert.match(err.message, re); return true; };

test('SOUND_ID_RE: <stem of 1-9 letters and digits>_<32 lowercase hex>', () => {
  for (const ok of [`Bassy_${hex('a')}`, `A_${hex('0')}`, `INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef`, `abc123XYZ_${hex('f')}`]) assert.ok(SOUND_ID_RE.test(ok), ok);
  for (const bad of ['', `_${hex('a')}`, `ABCDEFGHIJ_${hex('a')}`, `a-b_${hex('a')}`, `a_b_${hex('a')}`, `Bassy_${hex('A')}`, `Bassy_${'a'.repeat(31)}`,
    `Bassy_${'a'.repeat(33)}`, `../x_${hex('a')}`, `Bassy_${hex('a')}.artipreset`, `Bassy_${hex('a')}/x`, ` Bassy_${hex('a')}`]) assert.ok(!SOUND_ID_RE.test(bad), bad);
});

test('save, list and read: the layout, sound.json and every byte round-trip', async () => {
  const root = path.join(tempDir(), 'sounds');   // missing until the first save
  const store = createSoundStore(root);
  assert.deepEqual(await store.list(), []);
  const s = makeSound();
  const saved = await store.save(s);
  assert.equal(saved.id, s.id);
  assert.deepEqual(saved.manifest, s.manifest);
  const files = [`${s.id}.artipreset`, ...s.samples.map(x => `${s.poolFolder}/${x.name}`)];
  assert.deepEqual(listAll(root), [s.id, ...[...files, 'sound.json', s.poolFolder].map(f => path.join(s.id, f))].sort(), 'exactly the layout, no tmp files left');
  const doc = readDoc(root, s.id);
  assert.equal(doc.format, FORMAT);
  assert.deepEqual(doc.manifest, s.manifest);
  assert.deepEqual(doc.files, [
    { rel: `${s.id}.artipreset`, size: 300, sha256: sha(s.presetBytes) },
    ...s.samples.map(x => ({ rel: `${s.poolFolder}/${x.name}`, size: x.bytes.length, sha256: sha(x.bytes) })),
  ]);
  assert.deepEqual(await store.list(), [{ id: s.id, manifest: s.manifest }]);
  const r = await store.read(s.id);
  assert.deepEqual(Object.keys(r), ['manifest', 'presetName', 'presetBytes', 'poolFolder', 'samples']);
  assert.equal(r.presetName, `${s.id}.artipreset`);
  assert.equal(r.poolFolder, s.poolFolder);
  assert.deepEqual(r.manifest, s.manifest);
  assert.ok(r.presetBytes instanceof Uint8Array && !Buffer.isBuffer(r.presetBytes));
  assert.deepEqual(r.presetBytes, s.presetBytes);
  assert.deepEqual(Object.keys(r.samples), s.samples.map(x => x.name));
  for (const x of s.samples) assert.deepEqual(r.samples[x.name], x.bytes);
  // a Map of name -> bytes (buildBassSound's shape) is taken too
  const m = makeSound({ stem: 'Mapped' });
  await store.save({ ...m, samples: new Map(m.samples.map(x => [x.name, x.bytes])) });
  assert.deepEqual(Object.keys((await store.read(m.id)).samples), m.samples.map(x => x.name));
});

test('save refuses bad ids, folder and file names, bytes and manifests before anything is written', async () => {
  const root = path.join(tempDir(), 'sounds');
  const store = createSoundStore(root, { limits: { file: 1000, sound: 1600 } });
  const good = makeSound();
  const cases = {
    'no object': null,
    'id empty': { ...good, id: '' },
    'id tmp': { ...makeSound({ stem: 'tmp' }) },
    'id TMP': { ...makeSound({ stem: 'TMP' }) },
    'id 10 chars': { ...makeSound({ stem: 'ABCDEFGHIJ' }) },
    'id with a dash': { ...good, id: `a-b_${hex('a')}` },
    'id with dots': { ...good, id: `../Bassy_${hex('a')}` },
    'id upper hex': { ...good, id: `Bassy_${hex('A')}` },
    'id not text': { ...good, id: 42 },
    'pool of another stem': { ...good, poolFolder: `Other_${hex('b')}` },
    'pool ..': { ...good, poolFolder: '..' },
    'pool with a slash': { ...good, poolFolder: `Bassy_${hex('b')}/x` },
    'pool with ..\\': { ...good, poolFolder: `Bassy_${hex('b')}\\..\\..` },
    'pool missing': { ...good, poolFolder: undefined },
    'sample of another stem': { ...good, samples: [{ name: `Other0_${hex('0')}.wav`, bytes: bytes(10, 1) }] },
    'sample with ..\\': { ...good, samples: [{ name: `..\\Bassy0_${hex('0')}.wav`, bytes: bytes(10, 1) }] },
    'sample with a slash': { ...good, samples: [{ name: `x/Bassy0_${hex('0')}.wav`, bytes: bytes(10, 1) }] },
    'sample k of two digits': { ...good, samples: [{ name: `Bassy10_${hex('0')}.wav`, bytes: bytes(10, 1) }] },
    'sample .WAV': { ...good, samples: [{ name: `Bassy0_${hex('0')}.WAV`, bytes: bytes(10, 1) }] },
    'sample twice': { ...good, samples: [good.samples[0], { ...good.samples[0] }] },
    'no samples': { ...good, samples: [] },
    '11 samples': { ...good, samples: Array.from({ length: 11 }, (_, k) => ({ name: `Bassy${k % 10}_${hex(String(k % 10))}.wav`, bytes: bytes(5, k) })) },
    'sample bytes as numbers': { ...good, samples: [{ name: good.samples[0].name, bytes: [1, 2, 3] }] },
    'sample bytes empty': { ...good, samples: [{ name: good.samples[0].name, bytes: new Uint8Array(0) }] },
    'preset bytes as text': { ...good, presetBytes: 'abc' },
    'a file over the cap': { ...good, presetBytes: bytes(1001, 1) },
    'a sound over the cap': { ...makeSound({ count: 3 }), samples: [0, 1].map(k => ({ name: `Bassy${k}_${hex(String(k))}.wav`, bytes: bytes(700, k) })) },
    'manifest missing': { ...good, manifest: undefined },
    'manifest count': { ...good, manifest: { ...good.manifest, count: 9 } },
    'manifest totalBytes': { ...good, manifest: { ...good.manifest, totalBytes: 1 } },
    'manifest stem': { ...good, manifest: { ...good.manifest, stem: 'Other' } },
    'manifest title': { ...good, manifest: { ...good.manifest, title: '' } },
    'manifest title with a line break': { ...good, manifest: { ...good.manifest, title: 'a\nb' } },
    'manifest f0': { ...good, manifest: { ...good.manifest, f0: NaN } },
    'manifest T0': { ...good, manifest: { ...good.manifest, T0: 41.5 } },
    'manifest createdAt': { ...good, manifest: { ...good.manifest, createdAt: 'yesterday' } },
    'manifest source': { ...good, manifest: { ...good.manifest, source: null } },
    'manifest lastResult too long': { ...good, manifest: { ...good.manifest, lastResult: 'x'.repeat(501) } },
  };
  for (const [what, obj] of Object.entries(cases)) {
    await assert.rejects(store.save(obj), refused(/^refused: /), what);
    assert.deepEqual(listAll(root), [], `${what}: nothing written`);
  }
  // unknown manifest fields are dropped, not stored
  await store.save({ ...good, manifest: { ...good.manifest, extra: 'x', source: { ...good.manifest.source, path: 'C:\\x' } } });
  assert.deepEqual(readDoc(root, good.id).manifest, good.manifest);
});

test('a sound folder is never reused', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound();
  await store.save(s);
  const before = fs.readFileSync(path.join(root, s.id, 'sound.json'), 'utf8');
  await assert.rejects(store.save({ ...s, presetBytes: bytes(300, 5) }), refused(/^refused: Bassy_a{32} is already saved; a sound folder is never reused$/));
  assert.equal(fs.readFileSync(path.join(root, s.id, 'sound.json'), 'utf8'), before);
  assert.deepEqual((await store.read(s.id)).presetBytes, s.presetBytes, 'the first copy is untouched');
  const t = makeSound({ stem: 'Empty' });
  fs.mkdirSync(path.join(root, t.id));   // an empty folder of that name already there
  await assert.rejects(store.save(t), /is already saved/);
  assert.deepEqual(fs.readdirSync(path.join(root, t.id)), []);
});

test('save reads every file back and refuses when the disk holds different bytes', async () => {
  const root = tempDir();
  const s = makeSound();
  const target = s.samples[1].name;
  const liar = { ...fsp, writeFile: async (file, data, opts) => {
    const d = String(file).includes(target) ? Uint8Array.from(data, (v, i) => (i === 7 ? v ^ 1 : v)) : data;   // one bit flips on the way
    return fsp.writeFile(file, d, opts);
  } };
  const store = createSoundStore(root, { fs: liar });
  await assert.rejects(store.save(s), refused(new RegExp(`${target} did not read back the same`)));
  assert.ok(!fs.existsSync(path.join(root, s.id, 'sound.json')), 'no sound.json: the folder is never listed');
  assert.deepEqual(await createSoundStore(root).list(), []);
});

test('list skips and read refuses a sound that does not check out', async () => {
  const root = tempDir();
  const tampers = {
    'a WAV changed, same size': (s, dir) => { const p = path.join(dir, s.poolFolder, s.samples[0].name); const b = fs.readFileSync(p); b[50] ^= 0xff; fs.writeFileSync(p, b); },
    'a WAV longer': (s, dir) => fs.appendFileSync(path.join(dir, s.poolFolder, s.samples[1].name), 'x'),
    'a WAV missing': (s, dir) => fs.unlinkSync(path.join(dir, s.poolFolder, s.samples[2].name)),
    'the preset changed': (s, dir) => fs.writeFileSync(path.join(dir, `${s.id}.artipreset`), bytes(300, 7)),
    'sound.json not JSON': (s, dir) => fs.writeFileSync(path.join(dir, 'sound.json'), '{ nope'),
    'sound.json format': (s) => { const d = readDoc(root, s.id); d.format = 'something/1'; writeDoc(root, s.id, d); },
    'sound.json too big': (s) => { const d = readDoc(root, s.id); fs.writeFileSync(path.join(root, s.id, 'sound.json'), JSON.stringify(d) + ' '.repeat(256 * 1024)); },
    'rel ..\\..': (s) => { const d = readDoc(root, s.id); d.files[1].rel = '../../outside.wav'; writeDoc(root, s.id, d); },
    'rel absolute': (s) => { const d = readDoc(root, s.id); d.files[1].rel = 'C:\\Windows\\win.ini'; writeDoc(root, s.id, d); },
    'rel with backslashes': (s) => { const d = readDoc(root, s.id); d.files[1].rel = `${s.poolFolder}\\..\\${s.samples[0].name}`; writeDoc(root, s.id, d); },
    'rel of another stem': (s) => { const d = readDoc(root, s.id); d.files.push({ ...d.files[1], rel: `Other_${hex('b')}/Other0_${hex('0')}.wav` }); writeDoc(root, s.id, d); },
    'rel listed twice': (s) => { const d = readDoc(root, s.id); d.files.push({ ...d.files[1] }); writeDoc(root, s.id, d); },
    'two pool folders': (s) => { const d = readDoc(root, s.id); d.files[2].rel = `${s.stem}_${hex('c')}/${s.samples[1].name}`; writeDoc(root, s.id, d); },
    'no preset entry': (s) => { const d = readDoc(root, s.id); d.files.shift(); writeDoc(root, s.id, d); },
    'manifest count': (s) => { const d = readDoc(root, s.id); d.manifest.count = 9; writeDoc(root, s.id, d); },
    'manifest stem': (s) => { const d = readDoc(root, s.id); d.manifest.stem = 'Other'; writeDoc(root, s.id, d); },
    'checksum text': (s) => { const d = readDoc(root, s.id); d.files[0].sha256 = '0'.repeat(64); writeDoc(root, s.id, d); },
    'sound.json is a folder': (s, dir) => { fs.unlinkSync(path.join(dir, 'sound.json')); fs.mkdirSync(path.join(dir, 'sound.json')); },
    'the pool folder is a junction': (s, dir) => {
      const pool = path.join(dir, s.poolFolder), elsewhere = path.join(tempDir(), 'copy');
      fs.cpSync(pool, elsewhere, { recursive: true });
      fs.rmSync(pool, { recursive: true });
      fs.symlinkSync(elsewhere, pool, 'junction');
    },
  };
  const stems = {};
  let n = 0;
  for (const what of Object.keys(tampers)) stems[what] = `T${n++}`;
  const store = createSoundStore(root);
  const made = {};
  for (const [what, stem] of Object.entries(stems)) { made[what] = { ...makeSound({ stem }), stem }; await store.save(made[what]); }
  const keep = makeSound({ stem: 'Keep' });
  await store.save(keep);
  assert.equal((await store.list()).length, Object.keys(tampers).length + 1);
  for (const [what, fn] of Object.entries(tampers)) fn(made[what], path.join(root, made[what].id));
  for (const fresh of [store, createSoundStore(root)]) {   // the hash cache sees the changes too
    assert.deepEqual((await fresh.list()).map(x => x.id), [keep.id]);
    for (const [what, s] of Object.entries(made)) {
      await assert.rejects(fresh.read(s.id), what);
      await assert.rejects(fresh.update(s.id, { lastResult: 'x' }), what);
      await assert.rejects(fresh.trash(s.id), what);
    }
  }
  assert.deepEqual((await store.read(keep.id)).presetBytes, keep.presetBytes);
});

test('a symlinked file or sound folder is never followed', async (t) => {
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound();
  await store.save(s);
  // the whole sound folder as a junction to a good copy elsewhere
  const j = makeSound({ stem: 'Junction' });
  const other = tempDir();
  await createSoundStore(other).save(j);
  fs.symlinkSync(path.join(other, j.id), path.join(root, j.id), 'junction');
  assert.deepEqual((await store.list()).map(x => x.id), [s.id]);
  await assert.rejects(store.read(j.id), /not a plain folder/);
  // a WAV as a file symlink (needs Developer Mode or admin on Windows; skipped otherwise)
  const wav = path.join(root, s.id, s.poolFolder, s.samples[0].name);
  const real = path.join(tempDir(), 'real.wav');
  fs.copyFileSync(wav, real);
  fs.unlinkSync(wav);
  try { fs.symlinkSync(real, wav, 'file'); } catch (e) { if (e.code === 'EPERM') { t.diagnostic('file symlinks need Developer Mode here; that part was skipped'); return; } throw e; }
  assert.deepEqual(await store.list(), []);
  await assert.rejects(store.read(s.id), /not a plain file/);
});

test('a file that lstat shows as a link, or that changes between the check and the read, is refused', async () => {
  const root = tempDir();
  const s = makeSound();
  await createSoundStore(root).save(s);
  const target = s.samples[1].name;
  // (a) lstat says symlink for one WAV (what a file symlink looks like where it can be made)
  const linky = { ...fsp, lstat: async (p, opts) => {
    const st = await fsp.lstat(p, opts);
    if (!String(p).endsWith(target)) return st;
    return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { isFile: () => false, isSymbolicLink: () => true });
  } };
  assert.deepEqual(await createSoundStore(root, { fs: linky }).list(), []);
  await assert.rejects(createSoundStore(root, { fs: linky }).read(s.id), /is not a plain file/);
  // (b) the opened handle is another file than the one lstat checked (swapped in between)
  const swapped = { ...fsp, open: async (p, flags) => {
    const fh = await fsp.open(p, flags);
    if (!String(p).endsWith(target)) return fh;
    const stat = fh.stat.bind(fh);
    fh.stat = async opts => {
      const st = await stat(opts);
      return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: typeof st.ino === 'bigint' ? st.ino + 1n : -1 });
    };
    return fh;
  } };
  await assert.rejects(createSoundStore(root, { fs: swapped }).read(s.id), /changed while it was read/);
  assert.deepEqual(await createSoundStore(root, { fs: swapped }).list(), []);
  assert.deepEqual((await createSoundStore(root).read(s.id)).samples[target], s.samples[1].bytes, 'the real file is fine');
});

test('list: newest first, other folders and loose files ignored', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  await store.save(makeSound({ stem: 'Old', createdAt: '2026-01-01T00:00:00.000Z' }));
  await store.save(makeSound({ stem: 'New', createdAt: '2026-11-01T00:00:00.000Z' }));
  await store.save(makeSound({ stem: 'Mid', createdAt: '2026-06-01T00:00:00.000Z' }));
  fs.mkdirSync(path.join(root, 'not a sound'));
  fs.writeFileSync(path.join(root, `Loose_${hex('a')}`), 'x');
  fs.mkdirSync(path.join(root, `Half_${hex('a')}`));   // a save that never finished: no sound.json
  assert.deepEqual((await store.list()).map(x => x.manifest.stem), ['New', 'Mid', 'Old']);
});

test('update changes only installedAt, loadedAt and lastResult, through tmp + rename', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound();
  await store.save(s);
  const filesBefore = readDoc(root, s.id).files;
  const at = '2026-11-29T10:05:00.000Z';
  const r = await store.update(s.id, { lastResult: 'sending 2026-11-29T10:04:00.000Z' });
  assert.equal(r.manifest.lastResult, 'sending 2026-11-29T10:04:00.000Z');
  await store.update(s.id, { installedAt: at, lastResult: 'on the Orba' });
  await store.update(s.id, { loadedAt: at });
  await store.update(s.id, { lastResult: 'x'.repeat(500) });
  await store.update(s.id, { lastResult: null });
  const doc = readDoc(root, s.id);
  assert.deepEqual(doc.manifest, { ...s.manifest, installedAt: at, loadedAt: at, lastResult: null });
  assert.deepEqual(doc.files, filesBefore);
  assert.deepEqual((await store.list())[0].manifest, doc.manifest);
  assert.deepEqual(fs.readdirSync(path.join(root, s.id)).filter(f => f.endsWith('.tmp')), [], 'no tmp files left');
  for (const [what, patch] of Object.entries({
    title: { title: 'Other' }, f0: { f0: 1 }, count: { count: 9 }, stem: { stem: 'x' }, files: { files: [] }, format: { format: 'x' },
    createdAt: { createdAt: at }, 'unknown key': { color: 'red' }, 'one bad key among good ones': { loadedAt: at, title: 'x' },
    empty: {}, 'not an object': 'loadedAt', array: [at], null: null,
    'lastResult 501': { lastResult: 'x'.repeat(501) }, 'lastResult a number': { lastResult: 5 },
    'installedAt not a time': { installedAt: 'soon' }, 'installedAt a number': { installedAt: Date.now() }, 'loadedAt empty': { loadedAt: '' },
  })) await assert.rejects(store.update(s.id, patch), refused(/^refused: /), what);
  assert.deepEqual(readDoc(root, s.id), doc, 'refused updates changed nothing');
  await assert.rejects(store.update(`Nope_${hex('a')}`, { loadedAt: at }), /ENOENT/);
  await assert.rejects(store.update('../x', { loadedAt: at }), /not a sound id/);
});

const STOCK_FILE = 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset';
const INCEPTION_FILE = 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset';

test('v1 keep fields: keptAt, bassBefore and backRef read as null when missing and round-trip through update -> list -> update', async () => {
  assert.deepEqual(UPDATE_KEYS, ['installedAt', 'loadedAt', 'lastResult', 'keptAt', 'bassBefore', 'backRef',
    'failedAt', 'failedWhy', 'unclearAt', 'lastBassAt', 'awayCheckedAt', 'foundAt', 'removedAt', 'removeStartedAt']);
  assert.ok(PRESET_FILE_RE.test(STOCK_FILE) && PRESET_FILE_RE.test(INCEPTION_FILE));
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound();
  await store.save(s);
  // a sound.json from v0 (no such fields) reads with nulls, from a fresh store too
  const doc0 = readDoc(root, s.id);
  for (const k of ['keptAt', 'bassBefore', 'backRef']) delete doc0.manifest[k];
  writeDoc(root, s.id, doc0);
  for (const fresh of [store, createSoundStore(root)]) {
    const m = (await fresh.list())[0].manifest;
    assert.deepEqual([m.keptAt, m.bassBefore, m.backRef], [null, null, null]);
    assert.deepEqual((await fresh.read(s.id)).manifest, s.manifest);
  }
  // the page's load(): { bassBefore, backRef, keptAt: null } before the load, loadedAt after it
  const at = '2026-11-30T10:05:00.000Z', kept = '2026-11-30T10:09:00.000Z';
  let r = await store.update(s.id, { bassBefore: 'Orba 2 Bass', backRef: STOCK_FILE, keptAt: null });
  assert.deepEqual([r.manifest.bassBefore, r.manifest.backRef, r.manifest.keptAt], ['Orba 2 Bass', STOCK_FILE, null]);
  let m = (await store.list())[0].manifest;
  assert.deepEqual([m.bassBefore, m.backRef, m.keptAt, m.loadedAt], ['Orba 2 Bass', STOCK_FILE, null, null]);
  await store.update(s.id, { loadedAt: at });   // a later update keeps them
  const loaded = { ...s.manifest, loadedAt: at, bassBefore: 'Orba 2 Bass', backRef: STOCK_FILE, keptAt: null };
  assert.deepEqual((await createSoundStore(root).list())[0].manifest, loaded);
  assert.deepEqual(readDoc(root, s.id).manifest, loaded, 'on disk too');
  await store.update(s.id, { keptAt: kept, lastResult: 'kept' });   // the page's Keep
  assert.deepEqual((await store.read(s.id)).manifest, { ...loaded, keptAt: kept, lastResult: 'kept' });
  await store.update(s.id, { installedAt: at });
  assert.deepEqual((await store.list())[0].manifest, { ...loaded, keptAt: kept, lastResult: 'kept', installedAt: at }, 'installedAt leaves them alone');
  // a new load clears keptAt again
  await store.update(s.id, { bassBefore: 'INCEPTION', backRef: `connect:${INCEPTION_FILE}`, keptAt: null });
  m = (await createSoundStore(root).read(s.id)).manifest;
  assert.deepEqual([m.bassBefore, m.backRef, m.keptAt], ['INCEPTION', `connect:${INCEPTION_FILE}`, null]);
  // every form of backRef, and an empty bassBefore or backRef is stored as "not known"
  for (const ref of [`Other_${hex('c')}`, `connect:${INCEPTION_FILE}`, INCEPTION_FILE, STOCK_FILE, null]) {
    await store.update(s.id, { backRef: ref });
    assert.equal((await store.list())[0].manifest.backRef, ref, String(ref));
  }
  r = await store.update(s.id, { bassBefore: '', backRef: '' });
  assert.deepEqual([r.manifest.bassBefore, r.manifest.backRef], [null, null]);
  assert.deepEqual([readDoc(root, s.id).manifest.bassBefore, readDoc(root, s.id).manifest.backRef], [null, null]);
  await store.update(s.id, { bassBefore: 'B'.repeat(60) });
  assert.equal((await store.list())[0].manifest.bassBefore, 'B'.repeat(60), '60 characters is the limit');
  // save() takes them too
  const t = makeSound({ stem: 'Saved' });
  const tm = { ...t.manifest, bassBefore: 'INCEPTION', backRef: `connect:${INCEPTION_FILE}`, keptAt: kept };
  assert.deepEqual((await store.save({ ...t, manifest: tm })).manifest, tm);
  assert.deepEqual((await createSoundStore(root).read(t.id)).manifest, tm);
  assert.deepEqual(fs.readdirSync(path.join(root, s.id)).filter(f => f.endsWith('.tmp')), [], 'no tmp files left');
});

test('v1 keep fields: update refuses bad values and changes nothing; a bad stored value hides the sound', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound();
  await store.save(s);
  await store.update(s.id, { bassBefore: 'Orba 2 Bass', backRef: STOCK_FILE, keptAt: null });
  const doc = readDoc(root, s.id);
  for (const [what, patch] of Object.entries({
    'keptAt not a time': { keptAt: 'soon' }, 'keptAt a number': { keptAt: Date.now() }, 'keptAt empty': { keptAt: '' }, 'keptAt an object': { keptAt: {} },
    'bassBefore 61': { bassBefore: 'x'.repeat(61) }, 'bassBefore with a line break': { bassBefore: 'Orba\n2' }, 'bassBefore a number': { bassBefore: 5 },
    'bassBefore a list': { bassBefore: ['x'] },
    'backRef connect: alone': { backRef: 'connect:' }, 'backRef connect: bad name': { backRef: 'connect:x.artipreset' },
    'backRef connect: upper hex': { backRef: `connect:INCEPTION_${'F'.repeat(32)}.artipreset` },
    'backRef a tmp id': { backRef: `tmp_${hex('a')}` }, 'backRef with ..': { backRef: `../${INCEPTION_FILE}` },
    'backRef a path': { backRef: `C:\\x\\${INCEPTION_FILE}` }, 'backRef with a slash after': { backRef: `${INCEPTION_FILE}/x` },
    'backRef another prefix': { backRef: `mine:Bassy_${hex('a')}` }, 'backRef a WAV': { backRef: `Bassy0_${hex('a')}.wav` },
    'backRef 121': { backRef: 'x'.repeat(121) }, 'backRef a number': { backRef: 5 }, 'backRef an object': { backRef: {} },
    'one bad among good ones': { keptAt: '2026-11-30T10:09:00.000Z', backRef: '../x' },
  })) await assert.rejects(store.update(s.id, patch), refused(/^refused: /), what);
  assert.deepEqual(readDoc(root, s.id), doc, 'refused updates changed nothing');
  // a stored value that does not check out (only a hand edit can make one): skipped and refused like any other
  for (const [k, v] of [['keptAt', 'yesterday'], ['bassBefore', 'x'.repeat(61)], ['backRef', '../x'], ['bassBefore', 7]]) {
    writeDoc(root, s.id, { ...doc, manifest: { ...doc.manifest, [k]: v } });
    for (const fresh of [store, createSoundStore(root)]) {
      assert.deepEqual(await fresh.list(), [], `${k} ${v}`);
      await assert.rejects(fresh.read(s.id), new RegExp(`manifest ${k}`));
    }
  }
  writeDoc(root, s.id, doc);
  assert.equal((await store.list()).length, 1);
});

test('latestBackup: the newest COMPLETE device backup, read only; unfinished or odd folders are passed over', async () => {
  const root = path.join(tempDir(), 'device-backup');
  assert.equal(await latestBackup(root), null, 'no folder yet');
  fs.mkdirSync(root);
  assert.equal(await latestBackup(root), null, 'an empty folder');
  const put = (id, m) => {
    fs.mkdirSync(path.join(root, id), { recursive: true });
    if (m !== undefined) fs.writeFileSync(path.join(root, id, 'manifest.json'), typeof m === 'string' ? m : JSON.stringify(m, null, 1));
  };
  const manifest = (id, over = {}) => ({
    format: 'orba2-studio-device-backup/1', id, startedAt: '2026-11-29T22:21:09.035Z', complete: true, completedAt: '2026-11-29T22:21:32.286Z',
    files: { '/Presets/Bass/A_x.artipreset': { rel: 'files/Presets/Bass/A_x.artipreset', size: 7184 }, '/Songs/b.song': { size: 100 } }, ...over,
  });
  const A = '2026-11-29T22-21-09-036Z';
  put(A, manifest(A));
  const want = { id: A, completedAt: '2026-11-29T22:21:32.286Z', files: 2, bytes: 7284 };
  assert.deepEqual(await latestBackup(root), want);
  // newer folders that do not count
  const id = h => `2026-11-30T${String(h).padStart(2, '0')}-00-00-000Z`;
  put(id(1), manifest(id(1), { complete: false, completedAt: null }));   // unfinished (it resumes later)
  put(id(2), manifest(id(2), { format: 'something/1' }));
  put(id(3), manifest(id(3), { id: A }));                                // another backup's id
  put(id(4), '{ half');
  put(id(5));                                                             // no manifest yet
  put(id(6), manifest(id(6), { completedAt: 'soon' }));
  put(id(7), manifest(id(7), { files: [] }));
  put(id(8), manifest(id(8), { complete: 'true' }));
  fs.mkdirSync(path.join(root, id(9), 'manifest.json'), { recursive: true });   // a folder named manifest.json
  const elsewhere = path.join(tempDir(), 'B');                            // a junction to a good backup: not followed
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'manifest.json'), JSON.stringify(manifest(id(10))));
  fs.symlinkSync(elsewhere, path.join(root, id(10)), 'junction');
  put('not a backup', manifest('not a backup'));
  put(`${id(11)}x`, manifest(`${id(11)}x`));
  fs.writeFileSync(path.join(root, id(12)), JSON.stringify(manifest(id(12))));   // a file, not a folder
  assert.deepEqual(await latestBackup(root), want);
  assert.equal(await latestBackup(root, { maxBytes: 10 }), null, 'a manifest over the cap is not read');
  // a newer complete one wins; odd file entries count as 0 bytes
  const C = id(13);
  put(C, manifest(C, { completedAt: '2026-11-30T13:00:05.000Z', files: { '/a': { size: 10 }, '/b': { size: -5 }, '/c': null, '/d': { size: 1.5 } } }));
  assert.deepEqual(await latestBackup(root), { id: C, completedAt: '2026-11-30T13:00:05.000Z', files: 4, bytes: 10 });
  // read only: nothing but readdir, lstat, open for reading and reads
  const calls = [];
  const ro = { readdir: (...a) => { calls.push('readdir'); return fsp.readdir(...a); }, lstat: (...a) => { calls.push('lstat'); return fsp.lstat(...a); },
    open: (p, flags) => { calls.push(`open ${flags}`); assert.equal(flags, 'r'); return fsp.open(p, flags); } };
  for (const k of ['writeFile', 'mkdir', 'rename', 'unlink', 'rm', 'rmdir', 'copyFile', 'appendFile', 'symlink']) ro[k] = () => { throw new Error(`${k} called`); };
  assert.deepEqual(await latestBackup(root, { fs: ro }), { id: C, completedAt: '2026-11-30T13:00:05.000Z', files: 4, bytes: 10 });
  assert.ok(calls.length > 0 && calls.every(c => ['readdir', 'lstat', 'open r'].includes(c)));
});

test('cleanPendingBass: { id, title, before } for the close question, or null', () => {
  assert.equal(cleanPendingBass(null), null);
  assert.equal(cleanPendingBass(undefined), null);
  const id = `Bassy_${hex('a')}`;
  assert.deepEqual(cleanPendingBass({ id, title: 'Bassy', before: 'INCEPTION' }), { id, title: 'Bassy', before: 'INCEPTION' });
  assert.deepEqual(cleanPendingBass({ id: `connect:${INCEPTION_FILE}`, title: 'INCEPTION', before: 'Orba 2 Bass' }),
    { id: `connect:${INCEPTION_FILE}`, title: 'INCEPTION', before: 'Orba 2 Bass' });
  assert.deepEqual(cleanPendingBass({ title: 'TestTone1', before: 'INCEPTION' }), { id: null, title: 'TestTone1', before: 'INCEPTION' });
  assert.deepEqual(cleanPendingBass({ id: null, title: '  Bassy\n', before: 'Orba\t2 Bass', extra: 'dropped' }), { id: null, title: 'Bassy', before: 'Orba 2 Bass' });
  assert.equal(cleanPendingBass({ id, title: 'L'.repeat(70), before: 'x' }).title, 'L'.repeat(60), 'cut to 60');
  assert.equal(cleanPendingBass({ id, title: 'x', before: 'B'.repeat(61) }).before.length, 60);
  for (const [what, v] of Object.entries({
    array: [], text: 'Bassy', number: 5,
    'id with ..': { id: '../x', title: 'a', before: 'b' }, 'id tmp': { id: `tmp_${hex('a')}`, title: 'a', before: 'b' },
    'id a stock file (not a row)': { id: STOCK_FILE, title: 'a', before: 'b' }, 'id connect: bad': { id: 'connect:x', title: 'a', before: 'b' },
    'id a number': { id: 5, title: 'a', before: 'b' },
    'title missing': { id, before: 'b' }, 'title empty': { id, title: '', before: 'b' }, 'title only spaces': { id, title: ' \n ', before: 'b' },
    'title a number': { id, title: 5, before: 'b' }, 'before missing': { id, title: 'a' }, 'before empty': { id, title: 'a', before: '' },
  })) assert.throws(() => cleanPendingBass(v), refused(/^refused: /), what);
});

// Own sounds for Lead and Chord (ownparts.js): the pending record names the part and whether it is the first.
test('cleanPendingBass: part and first for a Lead or Chord sound; a Bass record comes back as before', () => {
  const id = `Wob_${hex('a')}`;
  const base = { id, title: 'Wob', before: 'Orba 2 Lead' };
  for (const bass of [{}, { part: 'bass' }, { part: null }, { first: false }, { part: 'bass', first: false }, { first: null }]) {
    assert.deepEqual(cleanPendingBass({ ...base, ...bass }), base, `a Bass record has no part and no first: ${JSON.stringify(bass)}`);
  }
  assert.deepEqual(cleanPendingBass({ ...base, part: 'lead' }), { ...base, part: 'lead' });
  assert.deepEqual(cleanPendingBass({ ...base, part: 'chord', first: false }), { ...base, part: 'chord' });
  assert.deepEqual(cleanPendingBass({ ...base, part: 'lead', first: true, way: 'stock' }), { ...base, way: 'stock', part: 'lead', first: true });
  assert.deepEqual(cleanPendingBass({ ...base, part: 'chord', first: true }), { ...base, part: 'chord', first: true });
  for (const [what, v] of Object.entries({
    'part drum': { part: 'drum' }, 'part Lead': { part: 'Lead' }, 'part __proto__': { part: '__proto__' }, 'part toString': { part: 'toString' },
    'part empty': { part: '' }, 'part a number': { part: 1 }, 'part a list': { part: ['lead'] },
    'first a word': { part: 'lead', first: 'yes' }, 'first 1': { part: 'lead', first: 1 }, 'first for the Bass': { first: true }, 'first for part bass': { part: 'bass', first: true },
  })) assert.throws(() => cleanPendingBass({ ...base, ...v }), refused(/^refused: /), what);
});

test('manifest.part: saved and listed; a sound.json without it reads as bass (nothing rewritten); a bad one is refused; update never changes it', async () => {
  const { OWN_PARTS } = await import('../src/core/ownparts.js');
  assert.deepEqual(Object.entries(PART_WORDS), Object.entries(OWN_PARTS).map(([k, v]) => [k, v.word]), 'main\'s copy of the part words agrees with ownparts.js');
  assert.ok(Object.isFrozen(PART_WORDS));
  const root = tempDir();
  const store = createSoundStore(root);
  const lead = makeSound({ stem: 'Wob', part: 'lead', createdAt: '2026-12-14T10:02:00.000Z' });
  const chord = makeSound({ stem: 'Pad', part: 'chord', count: 5, createdAt: '2026-12-14T10:01:00.000Z' });
  const bass = makeSound({ stem: 'Old', createdAt: '2026-12-14T10:00:00.000Z' });
  for (const x of [lead, chord, bass]) assert.deepEqual((await store.save(x)).manifest, x.manifest);
  assert.deepEqual((await createSoundStore(root).list()).map(r => [r.manifest.stem, r.manifest.part]), [['Wob', 'lead'], ['Pad', 'chord'], ['Old', 'bass']]);
  assert.equal(readDoc(root, lead.id).manifest.part, 'lead', 'on disk');
  assert.equal((await store.read(chord.id)).manifest.part, 'chord');
  // A sound.json from before Lead and Chord sounds: no part; it reads as 'bass' and the file is not rewritten.
  const doc0 = readDoc(root, bass.id);
  delete doc0.manifest.part;
  writeDoc(root, bass.id, doc0);
  const text0 = fs.readFileSync(path.join(root, bass.id, 'sound.json'), 'utf8');
  for (const fresh of [store, createSoundStore(root)]) {
    assert.equal((await fresh.list()).find(r => r.id === bass.id).manifest.part, 'bass');
    assert.deepEqual((await fresh.read(bass.id)).manifest, bass.manifest);
  }
  assert.equal(fs.readFileSync(path.join(root, bass.id, 'sound.json'), 'utf8'), text0, 'reading rewrites nothing');
  // save() without a part: stored as 'bass'.
  const { part: _drop, ...noPart } = makeSound({ stem: 'NoPart' }).manifest;
  const np = makeSound({ stem: 'NoPart' });
  assert.equal((await store.save({ ...np, manifest: noPart })).manifest.part, 'bass');
  assert.equal(readDoc(root, np.id).manifest.part, 'bass');
  // A bad part: refused on save, nothing written; a stored one hides the sound.
  for (const bad of ['drum', 'Lead', '', '__proto__', 'toString', 5, ['lead'], {}]) {
    const x = makeSound({ stem: 'Bad', part: bad });
    await assert.rejects(store.save(x), refused(/^refused: manifest part$/), JSON.stringify(bad));
    assert.equal(fs.existsSync(path.join(root, x.id)), false, 'nothing written');
  }
  const good = readDoc(root, lead.id);
  writeDoc(root, lead.id, { ...good, manifest: { ...good.manifest, part: 'drum' } });
  assert.deepEqual((await createSoundStore(root).list()).map(r => r.id).includes(lead.id), false, 'skipped');
  await assert.rejects(createSoundStore(root).read(lead.id), /manifest part/);
  writeDoc(root, lead.id, good);
  // update never changes the part (it is set when the sound is saved).
  assert.ok(!UPDATE_KEYS.includes('part'));
  for (const patch of [{ part: 'bass' }, { part: 'lead' }, { loadedAt: null, part: 'chord' }]) await assert.rejects(store.update(lead.id, patch), refused(/^refused: part cannot be changed$/), JSON.stringify(patch));
  assert.deepEqual(readDoc(root, lead.id), good, 'refused updates changed nothing');
  // A later update keeps it.
  assert.equal((await store.update(lead.id, { loadedAt: '2026-12-14T10:05:00.000Z' })).manifest.part, 'lead');
  assert.equal(readDoc(root, lead.id).manifest.part, 'lead');
});

test('failedWhy notHeard: the user did not hear a sound after its load (its first load on a part); stored, listed and cleared like the others', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound({ stem: 'Wob', part: 'lead' });
  await store.save(s);
  const at = '2026-12-14T10:05:00.000Z';
  const r = await store.update(s.id, { failedAt: at, failedWhy: 'notHeard' });
  assert.deepEqual([r.manifest.failedAt, r.manifest.failedWhy], [at, 'notHeard']);
  assert.deepEqual([(await createSoundStore(root).list())[0].manifest.failedWhy, readDoc(root, s.id).manifest.failedWhy], ['notHeard', 'notHeard']);
  assert.equal((await store.read(s.id)).manifest.failedWhy, 'notHeard');
  for (const bad of ['notheard', 'not heard', 'NotHeard']) await assert.rejects(store.update(s.id, { failedWhy: bad }), refused(/^refused: failedWhy is not one of error, noAnswer, mismatch, notHeard$/), bad);
  // save() takes it too
  const t = makeSound({ stem: 'Wob2', part: 'chord' });
  const tm = { ...t.manifest, failedAt: at, failedWhy: 'notHeard' };
  assert.deepEqual((await store.save({ ...t, manifest: tm })).manifest, tm);
  assert.deepEqual((await store.update(s.id, { failedAt: null, failedWhy: null })).manifest.failedWhy, null);
});

test('P1 marks (SPEC 5.5, 4.3): failedAt, failedWhy, unclearAt, lastBassAt, awayCheckedAt and foundAt read as null when missing, round-trip, and are checked', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound();
  await store.save(s);
  const MARKS = ['failedAt', 'failedWhy', 'unclearAt', 'lastBassAt', 'awayCheckedAt', 'foundAt'];
  // A sound.json from before P1 (no such fields) reads with nulls.
  const doc0 = readDoc(root, s.id);
  for (const k of MARKS) delete doc0.manifest[k];
  writeDoc(root, s.id, doc0);
  for (const fresh of [store, createSoundStore(root)]) {
    const m = (await fresh.list())[0].manifest;
    assert.deepEqual(MARKS.map(k => m[k]), MARKS.map(() => null));
  }
  const at = '2026-12-02T10:05:00.000Z';
  for (const why of ['error', 'noAnswer', 'mismatch']) {
    const r = await store.update(s.id, { failedAt: at, failedWhy: why });
    assert.deepEqual([r.manifest.failedAt, r.manifest.failedWhy], [at, why]);
  }
  await store.update(s.id, { unclearAt: at, lastBassAt: at, awayCheckedAt: at, foundAt: at });
  let m = (await createSoundStore(root).list())[0].manifest;
  assert.deepEqual(MARKS.map(k => m[k]), [at, 'mismatch', at, at, at, at]);
  await store.update(s.id, { failedAt: null, failedWhy: null, unclearAt: null, foundAt: null });
  m = (await store.read(s.id)).manifest;
  assert.deepEqual(MARKS.map(k => m[k]), [null, null, null, at, at, null]);
  // Refused: a mark that is not a time, a reason that is not one of the three; nothing changes.
  const before = readDoc(root, s.id);
  for (const [what, patch] of Object.entries({
    'failedAt not a time': { failedAt: 'soon' }, 'unclearAt a number': { unclearAt: Date.now() }, 'lastBassAt empty': { lastBassAt: '' },
    'awayCheckedAt an object': { awayCheckedAt: {} }, 'foundAt not a time': { foundAt: 'x' },
    'failedWhy other': { failedWhy: 'broken' }, 'failedWhy a number': { failedWhy: 1 }, 'failedWhy empty': { failedWhy: '' },
  })) await assert.rejects(store.update(s.id, patch), refused(/^refused: /), what);
  assert.deepEqual(readDoc(root, s.id), before, 'refused updates changed nothing');
  // A stored sound.json with a bad mark is not listed as a good sound (cleanManifest refuses it).
  const bad = readDoc(root, s.id);
  bad.manifest.failedWhy = 'broken';
  writeDoc(root, s.id, bad);
  await assert.rejects(createSoundStore(root).read(s.id), refused(/^refused: /));
});

test('P4b2a marks (SPEC 6.5 D3/D4, plan 2.2): removedAt and removeStartedAt read as null when missing, round-trip with the remove forms of lastResult, and are checked', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  const s = makeSound();
  await store.save(s);
  const MARKS = ['removedAt', 'removeStartedAt'];
  // A sound.json from before P4b2a (no such fields) reads with nulls.
  const doc0 = readDoc(root, s.id);
  for (const k of MARKS) delete doc0.manifest[k];
  writeDoc(root, s.id, doc0);
  for (const fresh of [store, createSoundStore(root)]) {
    const m = (await fresh.list())[0].manifest;
    assert.deepEqual(MARKS.map(k => m[k]), [null, null]);
  }
  const at = '2026-12-06T10:05:00.000Z', later = '2026-12-06T10:06:00.000Z';
  // The remove's own forms: written before the first delete, then Partly removed, then removed.
  let r = await store.update(s.id, { lastResult: `removing ${at}`, removeStartedAt: at });
  assert.deepEqual([r.manifest.lastResult, r.manifest.removeStartedAt, r.manifest.removedAt], [`removing ${at}`, at, null]);
  r = await store.update(s.id, { lastResult: 'partly removed 9 of 10' });
  assert.deepEqual([r.manifest.lastResult, r.manifest.removeStartedAt], ['partly removed 9 of 10', at], 'every later form keeps removeStartedAt');
  await store.update(s.id, { lastResult: 'removed', removedAt: later, installedAt: null, foundAt: null });
  let m = (await createSoundStore(root).list())[0].manifest;
  assert.deepEqual([m.lastResult, m.removedAt, m.removeStartedAt, m.installedAt], ['removed', later, at, null]);
  // Put back exactly as before (a refusal with nothing sent): null is a value too.
  await store.update(s.id, { lastResult: null, removeStartedAt: null });
  m = (await store.read(s.id)).manifest;
  assert.deepEqual([m.lastResult, m.removeStartedAt, m.removedAt], [null, null, later]);
  // Refused: a mark that is not a time; nothing changes.
  const before = readDoc(root, s.id);
  for (const [what, patch] of Object.entries({
    'removedAt not a time': { removedAt: 'soon' }, 'removedAt a number': { removedAt: Date.now() }, 'removedAt empty': { removedAt: '' },
    'removeStartedAt an object': { removeStartedAt: {} }, 'removeStartedAt not a time': { removeStartedAt: 'x' },
  })) await assert.rejects(store.update(s.id, patch), refused(/^refused: /), what);
  assert.deepEqual(readDoc(root, s.id), before, 'refused updates changed nothing');
  // A stored sound.json with a bad remove mark is not listed as a good sound (cleanManifest refuses it).
  const bad = readDoc(root, s.id);
  bad.manifest.removeStartedAt = 'yesterday';
  writeDoc(root, s.id, bad);
  await assert.rejects(createSoundStore(root).read(s.id), refused(/^refused: /));
});

test('E2-N cleanPendingBass: the way back on screen is one of two (P1: the setup\'s two are gone), or left out (Put <before> back)', () => {
  const id = `Bassy_${hex('a')}`;
  const { PENDING_WAYS } = require('../src/main/soundstore.js');
  assert.deepEqual(PENDING_WAYS, ['putBack', 'stock', 'heard']);
  for (const way of ['putBack', 'stock']) assert.deepEqual(cleanPendingBass({ id, title: 'Bassy', before: 'Old', way }), { id, title: 'Bassy', before: 'Old', way });
  // F5: 'heard' (HEARD asks whether the user hears the first sound of a part) only with first, never for a Bass.
  const wob = `Wob_${hex('b')}`;
  assert.deepEqual(cleanPendingBass({ id: wob, title: 'Wob', before: 'Orba 2 Lead', way: 'heard', part: 'lead', first: true }),
    { id: wob, title: 'Wob', before: 'Orba 2 Lead', way: 'heard', part: 'lead', first: true });
  for (const bad of [{ id, title: 'Bassy', before: 'Old', way: 'heard' }, { id: wob, title: 'Wob', before: 'Orba 2 Lead', way: 'heard', part: 'lead' }]) {
    assert.throws(() => cleanPendingBass(bad), refused(/^refused: the pending Bass way back/), JSON.stringify(bad));
  }
  assert.deepEqual(cleanPendingBass({ id, title: 'Bassy', before: 'Old', way: null }), { id, title: 'Bassy', before: 'Old' });
  for (const way of ['other', 'PutBack', 5, {}, ['stock'], '__proto__', '', 'firstTime', 'answerFirst']) {
    assert.throws(() => cleanPendingBass({ id, title: 'Bassy', before: 'Old', way }), refused(/^refused: the pending Bass way back/), JSON.stringify(way));
  }
});

test('E2-K readPickedAudio: a file that cannot be opened or read says only that, with its code: never its path or name', async () => {
  const leak = "EBUSY: resource busy or locked, open 'C:\\Users\\Anna\\Music\\Private demo for Anna.wav'";
  const stat = async () => ({ isFile: () => true, size: 10 });
  const opens = {
    open: { stat, open: async () => { throw Object.assign(new Error(leak), { code: 'EBUSY' }); } },
    read: { stat, open: async () => ({ stat: async () => ({ isFile: () => true, size: 10 }), readFile: async () => { throw Object.assign(new Error("EIO: i/o error, read 'C:\\Users\\Anna\\Music\\Private demo for Anna.wav'"), { code: 'EIO' }); }, close: async () => {} }) },
    stat: { stat, open: async () => ({ stat: async () => { throw Object.assign(new Error(`EPERM: ${leak}`), { code: 'EPERM' }); }, readFile: async () => Buffer.alloc(10), close: async () => {} }) },
  };
  for (const [what, fs] of Object.entries(opens)) {
    const err = await readPickedAudio('C:\\Users\\Anna\\Music\\Private demo for Anna.wav', { fs }).then(() => null, e => e);
    assert.ok(err, what);
    assert.equal(err.message, 'This file could not be opened.', what);
    assert.equal(err.code, { open: 'EBUSY', read: 'EIO', stat: 'EPERM' }[what], what);
    // J2: its kind ('read': a retry may work) and its code are carried, never a path or the cause.
    assert.deepEqual(Object.keys(err), ['kind', 'code'], `${what}: only the kind and the code are carried, no path or cause`);
    assert.equal(err.kind, 'read', what);
  }
});

test('main.js and preload.js: the v1 handlers are main-window only; the close question never writes', () => {
  const main = src('main.js'), pre = src('preload.js');
  for (const ch of ['backup:latest', 'report:save', 'app:pendingBass']) {
    assert.equal(main.split(`ipcMain.handle('${ch}', mainOnly(`).length, 2, `${ch} is handled once, mainOnly`);
    assert.equal(pre.split(`ipcRenderer.invoke('${ch}'`).length, 2, `${ch} is in preload once`);
  }
  assert.match(pre, /\n {2}setPendingBass: \(obj\) => ipcRenderer\.invoke\('app:pendingBass', obj \?\? null\),/);
  assert.match(pre, /\n {2}saveReport: \(opts\) => ipcRenderer\.invoke\('report:save', opts\),/);
  assert.ok(pre.includes("\n  onShowPutBack: (cb) => { const fn = () => cb(); ipcRenderer.on('app:showPutBack', fn); return () => ipcRenderer.removeListener('app:showPutBack', fn); },"));
  const backupBlock = /\n {2}backup: \{([^}]*)\}/.exec(pre)[1];
  assert.match(backupBlock, /\blatest: \(\) => ipcRenderer\.invoke\('backup:latest'\)/);
  assert.equal(main.split("win.webContents.send('app:showPutBack')").length, 2, 'only the main window is told');
  // the close handler: a confirmed close goes; the busy question first (it wins; P4b2b, plan 2.15: a remove's own
  // question before today's); then the pending Bass
  const close = /\n {2}win\.on\('close', e => \{\n([\s\S]*?)\n {2}\}\);\n/.exec(main)[1];
  const order = ['if (closeConfirmed) return;', 'if (busyText) {', "if (busyKind === 'removing')", 'askCloseAnyway()', 'if (!pendingBass) return;', 'e.preventDefault();   // asked', 'askPendingBass();'].map(t => close.indexOf(t));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), `close handler order ${order}`);
  const ask = /\nasync function askPendingBass\(\) \{\n([\s\S]*?)\n\}\n/.exec(main)[1];
  assert.match(ask, /dialog\.showMessageBox\(win, bassQuestion\(pendingBass\)\)/);
  assert.doesNotMatch(ask, /sounds\(\)|\.update\(|writeFile|appendFile|transferState|writeSettings|keptAt|fsp?\./, 'the question writes nothing');
  // P1 (5.1): --mock-gates and the other --mock-* flags are read only on a simulated run; --mock-rungs is gone.
  assert.match(main, /\n {2}mockGates: false, /);
  assert.ok(main.includes("\nif (FLAGS.mock && argv.includes('--mock-gates')) FLAGS.mockGates = true;\n"));
  const flagLines = main.split('\n').filter(l => /FLAGS\.mock(Gates|Orba|Fault|Connect|Readonly|Sounds|ConnectOpen) = /.test(l));
  assert.equal(flagLines.length, 7, flagLines.join('\n'));
  for (const l of flagLines) assert.match(l, /^if \(FLAGS\.mock && /, l);
  assert.ok(main.indexOf('FLAGS.mockGates = true') > main.indexOf('if (FLAGS.screenshot && !FLAGS.mock && !FLAGS.real) FLAGS.mock = true;'));
  assert.doesNotMatch(main, /mockRungs|mock-rungs/);
  // The simulated backup only with --mock-gates (the gates run there).
  assert.ok(main.includes("  if (FLAGS.mock && FLAGS.mockGates) return { id: 'simulated', completedAt: APP_STARTED_AT, files: 0, bytes: 0, simulated: true };\n  return soundstore.latestBackup(backupRoot());"));
  // MockConn1 only on a simulated run with --mock-connect; the user roots are left out of a simulated library.
  assert.ok(main.includes("ipcMain.handle('library:mockConnect', mainOnly((_e, sound) => {\n  if (!(FLAGS.mock && FLAGS.mockConnect)) throw new Error('refused: "));
  assert.match(main, /\nif \(FLAGS\.mock\) library\.configure\(\{ mock: true \}\);\n/);
  // the report: refused while a transfer runs; written under userData/reports
  // J5: a check of the Orba is named as a check; P1 (4.3): a listing as a listing; a send or load as a transfer.
  assert.ok(main.includes("ipcMain.handle('report:save', mainOnly(async (_e, opts) => {\n  // J5: a check of the Orba (Check the Orba, Check X on the Orba) is named as a check, never as a transfer.\n  if (busyText) {\n    throw new Error(/^Checking\\b/.test(busyText) ? 'refused: a check of the Orba is running; save the report after it ends'\n      : /^Listing\\b/.test(busyText) ? 'refused: a listing of the Orba is running; save the report after it ends'\n        : 'refused: a transfer is running; save the report after it ends');\n  }"));
  assert.match(main, /root: path\.join\(userData, 'reports'\),/);
  // P1 (4.3): the busy question names the listing (it only reads); a send and the rest keep theirs.
  assert.ok(main.includes("const BUSY_LIST_QUESTION = 'Close the app while it lists what is on your Orba?';"));
  assert.ok(main.includes("const busyQuestion = text => (/^Sending\\b/.test(String(text ?? '')) ? BUSY_QUESTION\n  : /^Listing\\b/.test(String(text ?? '')) ? BUSY_LIST_QUESTION : BUSY_OTHER_QUESTION);"));
  assert.match(main, /message: busyQuestion\(busyText\)/);
  // P1 (B2): the close question's way back is Put back or the stock Bass only (no setup step).
  const ways = /\nconst BACK_WAY_DETAIL = Object\.freeze\(\{\n([\s\S]*?)\n\}\);/.exec(main)[1];
  assert.deepEqual([...ways.matchAll(/^ {2}(\w+): /gm)].map(m => m[1]), ['putBack', 'stock', 'heard']);
  assert.doesNotMatch(main.replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, ''), /Add sound screen|First time|Setup \d/, 'no user text names them (comments aside)');
});

test('P4b2b main.js and preload.js (plan 2.15): app:closeReady is main-window only, handled once and in preload once; onStopRemove is pinned; a close that waits is called off first; the remove’s close writes nothing', () => {
  const main = src('main.js'), pre = src('preload.js');
  assert.equal(main.split("ipcMain.handle('app:closeReady', mainOnly(").length, 2, 'app:closeReady is handled once, mainOnly');
  assert.equal(main.split("'app:closeReady'").length, 2, 'and named nowhere else in main');
  assert.equal(pre.split("ipcRenderer.invoke('app:closeReady'").length, 2, 'app:closeReady is in preload once');
  assert.ok(pre.includes("\n  closeReady: () => ipcRenderer.invoke('app:closeReady'),\n"));
  assert.ok(pre.includes("\n  onStopRemove: (cb) => { const fn = () => cb(); ipcRenderer.on('app:stopRemove', fn); return () => ipcRenderer.removeListener('app:stopRemove', fn); },\n"));
  assert.equal(pre.split("'app:stopRemove'").length, 3, 'app:stopRemove only in onStopRemove (on and off)');
  // setBusy is unchanged: it passes the remove's { text, kind, title } on as it is (main checks it).
  assert.ok(pre.includes("\n  setBusy: (text) => ipcRenderer.invoke('app:busy', text ?? null),\n"));
  const close = /\n {2}win\.on\('close', e => \{\n([\s\S]*?)\n {2}\}\);\n/.exec(main)[1];
  const at = t => close.indexOf(t);
  assert.ok(at('if (closeConfirmed) return;') >= 0 && at('if (closeConfirmed) return;') < at('if (removeClose) { e.preventDefault(); return; }')
    && at('if (removeClose) { e.preventDefault(); return; }') < at('if (busyText) {'), 'a close that waits for a remove asks nothing more');
  // The remove's close writes nothing itself: the page writes its records before it says closeReady.
  for (const name of ['askCloseRemove', 'startRemoveClose', 'endRemoveClose']) {
    const m = new RegExp(`\\nfunction ${name}\\(\\w*\\) \\{\\n([\\s\\S]*?)\\n\\}\\n`).exec(main);
    assert.ok(m, name);
    assert.doesNotMatch(m[1], /sounds\(\)|\.update\(|writeFile|appendFile|transferState|writeSettings|fsp?\./, `${name} writes nothing`);
  }
});

test('trash: only through the injected function, only for a sound that checks out', async () => {
  const root = tempDir();
  const s = makeSound(), bad = makeSound({ stem: 'Bad' });
  await createSoundStore(root).save(s);
  await createSoundStore(root).save(bad);
  fs.appendFileSync(path.join(root, bad.id, `${bad.id}.artipreset`), 'x');
  // no trash function: refused, nothing removed
  await assert.rejects(createSoundStore(root).trash(s.id), /no Recycle Bin/);
  assert.ok(fs.existsSync(path.join(root, s.id, 'sound.json')));
  // a trash function that does nothing: refused afterwards
  await assert.rejects(createSoundStore(root, { trash: async () => {} }).trash(s.id), /still there/);
  // the real shape: it gets the sound folder, and the sound is gone from the list
  const calls = [];
  const bin = tempDir();
  const trash = async p => { calls.push(p); fs.renameSync(p, path.join(bin, path.basename(p))); };
  const store = createSoundStore(root, { trash });
  for (const id of [bad.id, '', '..', `../${s.id}`, `Nope_${hex('a')}`, `tmp_${hex('a')}`]) await assert.rejects(store.trash(id), id);
  assert.deepEqual(calls, [], 'never called for a bad id or a sound that does not check out');
  assert.equal(await store.trash(s.id), true);
  assert.deepEqual(calls, [path.join(path.resolve(root), s.id)]);
  assert.deepEqual(await store.list(), []);
  assert.ok(fs.existsSync(path.join(bin, s.id, 'sound.json')), 'moved, not deleted');
  // the module itself never deletes a sound: one unlink is the transfer marker's clear, the other
  // removes writeChecked's own fresh tmp file when its rename keeps failing
  const code = src('soundstore.js');
  assert.deepEqual(code.match(/\bunlink\([^)]*\)/g), ['unlink(tmp)', 'unlink(full)']);
  assert.match(code, /catch \(e\) \{ await fs\.unlink\(tmp\)\.catch\(\(\) => \{\}\); throw e; \}/);
  assert.doesNotMatch(code, /\brm\(|rmSync|rmdir|unlinkSync|require\('electron'\)/);
});

test('saves run one at a time', async () => {
  const root = tempDir();
  const store = createSoundStore(root);
  const a = makeSound({ stem: 'One' }), b = makeSound({ stem: 'Two' });
  const [ra, rb, rc] = await Promise.allSettled([store.save(a), store.save(b), store.save(a)]);
  assert.deepEqual([ra.status, rb.status, rc.status], ['fulfilled', 'fulfilled', 'rejected']);
  assert.match(rc.reason.message, /is already saved/);
  assert.deepEqual((await store.list()).map(x => x.id).sort(), [a.id, b.id].sort());
});

const tmpFiles = dir => fs.readdirSync(dir).filter(f => f.endsWith('.tmp'));
const eperm = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });

test('a rename Windows refuses for a moment is tried again; one that keeps failing leaves no tmp file', async () => {
  const root = tempDir();
  const s = makeSound();
  await createSoundStore(root).save(s);
  const dir = path.join(root, s.id), json = path.resolve(dir, 'sound.json');
  let refuse = 0, renames = 0, code = 'EPERM';
  const busy = { ...fsp, rename: async (from, to) => {
    if (path.resolve(String(to)) === json) {
      renames++;
      if (refuse > 0) { refuse--; throw Object.assign(eperm(), { code }); }
    }
    return fsp.rename(from, to);
  } };
  const store = createSoundStore(root, { fs: busy });
  // refused three times (antivirus, the indexer, a list() elsewhere): the fourth try goes through
  refuse = 3;
  const r = await store.update(s.id, { lastResult: 'sending 2026-11-29T10:04:00.000Z' });
  assert.equal(r.manifest.lastResult, 'sending 2026-11-29T10:04:00.000Z');
  assert.equal(renames, 4);
  assert.equal(readDoc(root, s.id).manifest.lastResult, 'sending 2026-11-29T10:04:00.000Z');
  assert.deepEqual(tmpFiles(dir), []);
  for (const c of ['EACCES', 'EBUSY']) {
    code = c; refuse = 1; renames = 0;
    await store.update(s.id, { lastResult: c });
    assert.equal(renames, 2, c);
  }
  // refused every time: ten tries (about a second), then the error goes up and the tmp file is gone
  code = 'EPERM'; refuse = Infinity; renames = 0;
  const before = fs.readFileSync(json, 'utf8');
  await assert.rejects(store.update(s.id, { lastResult: 'on the Orba' }), e => e.code === 'EPERM');
  assert.equal(renames, 10);
  assert.equal(fs.readFileSync(json, 'utf8'), before, 'sound.json unchanged');
  assert.deepEqual(tmpFiles(dir), [], 'no tmp file left behind');
  // another error is not tried again, and its tmp file goes too
  code = 'EXDEV'; refuse = 1; renames = 0;
  await assert.rejects(store.update(s.id, { lastResult: 'x' }), e => e.code === 'EXDEV');
  assert.equal(renames, 1);
  assert.deepEqual(tmpFiles(dir), []);
  // the transfer marker writes the same way
  const marker = path.join(root, 'transfer-state.json');
  const ts = createTransferState(marker, { fs: { ...fsp, rename: async (from, to) => { if (renames++ < 2) throw eperm(); return fsp.rename(from, to); } } });
  renames = 0;
  assert.equal(await ts.set({ kind: 'install' }), true);
  assert.deepEqual(await ts.get(), { kind: 'install' });
  // on the real disk: a handle held open on sound.json for a moment (what Windows refuses a rename over)
  const plain = createSoundStore(root);
  const held = await fsp.open(json, 'r');
  const freed = new Promise(res => setTimeout(() => held.close().then(res), 150));
  const u = await plain.update(s.id, { lastResult: 'after a hold' });
  await freed;
  assert.equal(u.manifest.lastResult, 'after a hold');
  assert.equal(readDoc(root, s.id).manifest.lastResult, 'after a hold');
  assert.deepEqual(tmpFiles(dir), []);
});

test('list() and read() never hold sound.json open while update() renames it', async () => {
  const root = tempDir();
  const s = makeSound();
  await createSoundStore(root).save(s);
  const json = path.resolve(root, s.id, 'sound.json');
  let openJson = 0, overlaps = 0, gate = null;
  const watched = { ...fsp,
    open: async (p, flags) => {
      const fh = await fsp.open(p, flags);
      if (path.resolve(String(p)) !== json) return fh;
      openJson++;
      const close = fh.close.bind(fh), readFile = fh.readFile.bind(fh);
      let shut = false;
      fh.close = async () => { if (!shut) { shut = true; openJson--; } return close(); };
      if (gate) {   // this reader stops halfway, sound.json open, until the test lets it go on
        const g = gate; gate = null;
        fh.readFile = async (...a) => { g.reached(); await g.go; return readFile(...a); };
      }
      return fh;
    },
    rename: async (from, to) => {
      if (path.resolve(String(to)) === json && openJson > 0) { overlaps++; throw eperm(); }   // what Windows does
      return fsp.rename(from, to);
    },
  };
  const store = createSoundStore(root, { fs: watched });
  for (const [what, reader] of [['list', () => store.list()], ['read', () => store.read(s.id)]]) {
    let release;
    const g = { go: new Promise(res => { release = res; }) };
    const reached = new Promise(res => { g.reached = res; });
    gate = g;
    const reading = reader();
    await reached;   // the reader holds sound.json open now
    const updating = store.update(s.id, { lastResult: `after ${what}` });
    await new Promise(res => setTimeout(res, 100));   // time enough for an update that does not wait
    release();
    await reading;
    assert.equal((await updating).manifest.lastResult, `after ${what}`);
    assert.equal(overlaps, 0, `no rename while ${what}() had sound.json open`);
  }
  assert.deepEqual(tmpFiles(path.join(root, s.id)), []);
  // on the real disk: list() back to back while update() runs again and again (the app's library
  // refresh landing during a send); before list() waited its turn, about one update in five failed
  const real = createSoundStore(root);
  let stop = false, lists = 0;
  const lister = (async () => { while (!stop) { await real.list(); lists++; } })();
  for (let i = 0; i < 60; i++) await real.update(s.id, { lastResult: `sending ${i}` });
  stop = true;
  await lister;
  assert.ok(lists > 0);
  assert.equal(readDoc(root, s.id).manifest.lastResult, 'sending 59');
  assert.deepEqual(tmpFiles(path.join(root, s.id)), []);
});

test('transfer state: a small JSON marker, tmp + rename, an unreadable one still counts', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'sub', 'transfer-state.json');
  const ts = createTransferState(file);
  assert.equal(await ts.get(), null);
  const marker = { kind: 'install', presetName: `Bassy_${hex('a')}.artipreset`, startedAt: 1764410000000 };
  assert.equal(await ts.set(marker), true);
  assert.deepEqual(await ts.get(), marker);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['transfer-state.json'], 'no tmp file left');
  for (const [what, v] of Object.entries({ array: [1], null: null, text: 'x', number: 5, 'too big': { pad: 'x'.repeat(8200) } })) {
    await assert.rejects(ts.set(v), refused(/^refused: /), what);
  }
  assert.deepEqual(await ts.get(), marker, 'a refused set changed nothing');
  fs.writeFileSync(file, '{ half');
  assert.deepEqual(await ts.get(), { corrupt: true });
  fs.writeFileSync(file, '[1, 2]');
  assert.deepEqual(await ts.get(), { corrupt: true });
  fs.writeFileSync(file, JSON.stringify({ pad: 'x'.repeat(9000) }));
  assert.deepEqual(await ts.get(), { corrupt: true });
  assert.equal(await ts.clear(), true);
  assert.equal(await ts.get(), null);
  assert.equal(await ts.clear(), true, 'clearing twice is fine');
});

test('readPickedAudio: wav, mp3, flac, ogg or m4a files of at most 64 MB, plain messages', async () => {
  const dir = tempDir();
  const wav = path.join(dir, 'My Bass.WAV');
  fs.writeFileSync(wav, bytes(1000, 3));
  const r = await readPickedAudio(wav);
  assert.deepEqual([r.name, r.size], ['My Bass.WAV', 1000]);
  assert.ok(r.bytes instanceof Uint8Array && !Buffer.isBuffer(r.bytes));
  assert.deepEqual(r.bytes, bytes(1000, 3));
  for (const ext of ['mp3', 'flac', 'ogg', 'm4a']) { fs.writeFileSync(path.join(dir, `a.${ext}`), 'x'); assert.equal((await readPickedAudio(path.join(dir, `a.${ext}`))).size, 1); }
  fs.writeFileSync(path.join(dir, 'a.aiff'), 'x');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'empty.wav'), '');
  fs.mkdirSync(path.join(dir, 'folder.wav'));
  await assert.rejects(readPickedAudio(path.join(dir, 'a.aiff')), /reads wav, mp3, flac, ogg and m4a/);
  await assert.rejects(readPickedAudio(path.join(dir, 'a.txt')), /reads wav, mp3, flac, ogg and m4a/);
  await assert.rejects(readPickedAudio(path.join(dir, 'folder.wav')), /could not be opened/);
  await assert.rejects(readPickedAudio(path.join(dir, 'missing.wav')), /could not be opened/);
  await assert.rejects(readPickedAudio(path.join(dir, 'empty.wav')), /empty/);
  await assert.rejects(readPickedAudio(wav, { maxBytes: 999 }), /^Error: This file is too big \(over 64 MB\)\.$/);
  await assert.rejects(readPickedAudio(null), /reads wav/);
  // J2: each refusal has its kind, so the file list decides what to offer by it, never by the words.
  const kindOf = p => readPickedAudio(...p).then(() => null, e => e.kind);
  assert.equal(await kindOf([path.join(dir, 'a.aiff')]), 'type');
  assert.equal(await kindOf([path.join(dir, 'missing.wav')]), 'gone');
  assert.equal(await kindOf([path.join(dir, 'folder.wav')]), 'gone');
  assert.equal(await kindOf([path.join(dir, 'empty.wav')]), 'size');
  assert.equal(await kindOf([wav, { maxBytes: 999 }]), 'size');
});

test('Artiphon Connect: the async check for the app; the self-test check is unchanged', async () => {
  const running = async () => '"Artiphon Connect.exe","4242","Console","1","180,000 K"\r\n';
  const none = async () => 'INFO: No tasks are running which match the specified criteria.\r\n';
  assert.equal(await isConnectRunning(running), true);
  assert.equal(await isConnectRunning(none), false);
  await assert.rejects(isConnectRunning(async () => { throw new Error('no tasklist'); }), /no tasklist/);
  await assert.rejects(isConnectRunning(() => { throw new Error('sync throw'); }), /sync throw/);
  // connectCheck (the --selftest path) keeps its behaviour
  assert.match(connectCheck({ selftest: 'files-list' }, () => '"Artiphon Connect.exe","1"'), /Artiphon Connect is running/);
  assert.equal(connectCheck({ selftest: 'files-list' }, () => 'INFO: none'), null);
  assert.match(connectCheck({ selftest: 'files-list' }, () => { throw new Error('x'); }), /could not check/);
  assert.equal(connectCheck({ selftest: 'read' }, () => '"Artiphon Connect.exe"'), null);
  const code = src('automation.js');
  assert.match(code, /execFile\('tasklist', CONNECT_TASKLIST, TASKLIST_OPTS,/);
  assert.match(code, /list = \(\) => execFileSync\('tasklist', CONNECT_TASKLIST, TASKLIST_OPTS\)/);
});

test('main.js and preload.js: the Add sound handlers are main-window only and named as the contract says', () => {
  const main = src('main.js'), pre = src('preload.js');
  const channels = ['audio:list', 'audio:openListed', 'sounds:save', 'sounds:list', 'sounds:read', 'sounds:update', 'sounds:trash', 'sounds:openFolder',
    'orba:connectCheck', 'transfer:get', 'transfer:set', 'transfer:clear', 'power:keepAwake', 'app:busy'];
  for (const ch of channels) {
    assert.equal(main.split(`ipcMain.handle('${ch}', mainOnly(`).length, 2, `${ch} is handled once, mainOnly`);
    assert.equal(pre.split(`ipcRenderer.invoke('${ch}'`).length, 2, `${ch} is in preload once`);
  }
  for (const [fn, ch] of Object.entries({
    listAudio: 'audio:list', openListedAudio: 'audio:openListed',
    connectCheck: 'orba:connectCheck', keepAwake: 'power:keepAwake', setBusy: 'app:busy',
  })) {
    assert.match(pre, new RegExp(`\\n  ${fn}: \\([^)]*\\) => ipcRenderer\\.invoke\\('${ch}'`), fn);
  }
  const block = name => { const m = new RegExp(`\\n  ${name}: \\{([^}]*)\\}`).exec(pre); assert.ok(m, name); return m[1]; };
  const soundsBlock = block('sounds');
  for (const k of ['save', 'list', 'read', 'update', 'trash', 'openFolder']) assert.match(soundsBlock, new RegExp(`\\b${k}: \\([^)]*\\) => ipcRenderer\\.invoke\\('sounds:${k}'`), k);
  const tsBlock = block('transferState');
  for (const k of ['get', 'set', 'clear']) assert.match(tsBlock, new RegExp(`\\b${k}: \\([^)]*\\) => ipcRenderer\\.invoke\\('transfer:${k}'`), k);
  // the Connect check never blocks the main process; the store is in userData
  assert.doesNotMatch(main, /execFileSync|execSync|spawnSync/);
  assert.match(main, /await automation\.isConnectRunning\(\)/);
  assert.match(main, /'Artiphon Connect is open\. Close it, then try again\.'/);
  assert.match(main, /const soundsRoot = \(\) => path\.join\(app\.getPath\('userData'\), 'sounds'\);/);
  assert.match(main, /createSoundStore\(soundsRoot\(\), \{ trash: p => shell\.trashItem\(p\) \}\)/);
  assert.match(main, /createTransferState\(path\.join\(app\.getPath\('userData'\), 'transfer-state\.json'\)\)/);
  // the busy guard
  assert.ok(main.includes("'A sound is still being sent to the Orba. Closing now can leave a half-written file on it. Close anyway?'"));
  assert.match(main, /defaultId: 1, cancelId: 1/);
  for (const ev of ["win.on('close'", "on('will-prevent-unload'", "on('before-input-event'", "on('render-process-gone', () => clearBusy())"]) assert.ok(main.includes(ev), ev);
  assert.match(main, /powerSaveBlocker\.start\('prevent-app-suspension'\)/);
  // D8 (My sounds SPEC 4.4, P2): no Windows file window for a sound file: audio:open, openAudio and --pick-audio are gone.
  assert.ok(!main.includes("'audio:open'") && !pre.includes("'audio:open'"), 'no audio:open channel');
  assert.doesNotMatch(pre, /\bopenAudio\b/);
  assert.doesNotMatch(main, /pick-audio|pickAudio|showOpenDialog/);
  // the file list (redesign M1): five fixed folders; tokens to the page, never a path; nothing logged
  assert.match(main, /const audiofind = require\('\.\/audiofind'\);/);
  const roots = /\nconst AUDIO_ROOTS = Object\.freeze\(\{([\s\S]*?)\n\}\);/.exec(main);
  assert.ok(roots, 'AUDIO_ROOTS is one frozen object');
  assert.deepEqual([...roots[1].matchAll(/\n  (\w+): \['([^']+)'/g)].map(m => [m[1], m[2]]),
    [['toadd', 'Sounds to add'], ['downloads', 'Downloads'], ['documents', 'Documents'], ['music', 'Music'], ['desktop', 'Desktop']]);
  assert.ok(roots[1].includes("() => path.join(appDocs(), 'Sounds to add')"), 'Sounds to add is the app\'s own Documents folder');
  const listBlock = main.slice(main.indexOf('const AUDIO_ROOTS'), main.indexOf('// Made sounds live in userData'));
  assert.doesNotMatch(listBlock, /process\.stdout|console\.|\.write\(|writeFile|mkdir|rename|unlink|trashItem/, 'the list and open handlers only read, and log nothing');
  assert.match(listBlock, /if \(typeof key !== 'string' \|\| !Object\.hasOwn\(AUDIO_ROOTS, key\)\) throw new Error\('That folder is not offered here\.'\);/);
  assert.match(listBlock, /if \(FLAGS\.mock\) return none;/, 'a simulated run never lists a real folder');
  assert.match(listBlock, /return \{ token, name: f\.name, where: f\.where, size: f\.size, mtimeMs: f\.mtimeMs, ext: f\.ext, seconds: f\.seconds \?\? null \};/, 'the page gets these fields and no path');
  assert.match(listBlock, /return await soundstore\.readPickedAudio\(full\);/, 'the checked read, with its plain messages');
  // J2: a refusal reaches the page with its code, as a value (a thrown error would arrive as words only).
  assert.match(listBlock, /if \(!full\) return \{ refused: \{ code: 'notListed', text: NOT_LISTED \} \};/);
  assert.match(listBlock, /const code = LISTED_CODES\.has\(e\?\.kind\) \? e\.kind : 'read';/);
  const mockLatency = /mockLatency: (.+),\n/.exec(main)[1];
  const parse = new Function('flag', `return ${mockLatency};`);
  const val = v => parse(n => (n === 'mock-latency' ? v : null));
  assert.deepEqual([null, true, '0', '2', '20', '21', '-1', '1.5', 'x', '007'].map(val), [2, 2, 0, 2, 20, 2, 2, 2, 2, 2]);
});

test('main.js busy guard: Ctrl+R and Ctrl+Shift+R by letter or by physical key are swallowed, F5 is left to the page', () => {
  const main = src('main.js');
  const m = /\nconst isReloadKey = (input => (?:\{[\s\S]*?\n\}|[\s\S]*?));\n/.exec(main);
  assert.ok(m, 'isReloadKey is one arrow function');
  const isReloadKey = new Function(`return ${m[1]};`)();
  const reloads = {
    'Ctrl+R': { key: 'r', code: 'KeyR', control: true },
    'Ctrl+Shift+R': { key: 'R', code: 'KeyR', control: true, shift: true },
    'Ctrl+R on a Cyrillic layout (the menu still reloads)': { key: 'к', code: 'KeyR', control: true },
    'Ctrl+Shift+R on a Greek layout': { key: 'Ρ', code: 'KeyR', control: true, shift: true },
    'Ctrl+R on Dvorak (the letter r)': { key: 'r', code: 'KeyO', control: true },
    'Meta+R': { key: 'r', code: 'KeyR', meta: true },
    // v1 (F7): by letter on Latin layouts, by the physical R key only when the key is not a Latin letter
    'Ctrl+R on Colemak (the letter r sits on the S key)': { key: 'r', code: 'KeyS', control: true },
    'Ctrl+R on AZERTY': { key: 'r', code: 'KeyR', control: true },
    'Ctrl+R on a Hebrew layout': { key: 'ר', code: 'KeyR', control: true },
    'Ctrl+R with no letter reported on the R key': { key: 'Unidentified', code: 'KeyR', control: true },
  };
  const others = {
    'F5 (Note history; Electron never reloads on it)': { key: 'F5', code: 'F5' },
    'Ctrl+F5': { key: 'F5', code: 'F5', control: true },
    'Shift+F5': { key: 'F5', code: 'F5', shift: true },
    'R (the looper key)': { key: 'r', code: 'KeyR' },
    'Shift+R': { key: 'R', code: 'KeyR', shift: true },
    'Ctrl+Alt+R': { key: 'r', code: 'KeyR', control: true, alt: true },
    'Ctrl+P': { key: 'p', code: 'KeyP', control: true },
    'no key': {},
    // v1 (F7): the physical R key types a Latin letter that is not r: that letter's shortcut, not a reload
    'Ctrl+P on Dvorak (the key marked R)': { key: 'p', code: 'KeyR', control: true },
    'Ctrl+Shift+P on Dvorak (the key marked R)': { key: 'P', code: 'KeyR', control: true, shift: true },
    'Ctrl+P on Colemak (the key marked R)': { key: 'p', code: 'KeyR', control: true },
    'Ctrl+Alt+R on a Cyrillic layout': { key: 'к', code: 'KeyR', control: true, alt: true },
  };
  for (const [what, input] of Object.entries(reloads)) assert.equal(!!isReloadKey({ type: 'keyDown', ...input }), true, what);
  for (const [what, input] of Object.entries(others)) assert.equal(!!isReloadKey({ type: 'keyDown', ...input }), false, what);
  assert.match(main, /if \(busyText && input\.type === 'keyDown' && isReloadKey\(input\)\) e\.preventDefault\(\);/);
});

test('the note-history journal closes on pagehide, not on a beforeunload that the busy question can still call off', async () => {
  const listeners = {};
  const had = 'window' in globalThis, prev = globalThis.window;
  globalThis.window = {
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
    removeEventListener: (type, fn) => { listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
  };
  try {
    let T = 10000;
    const handlers = new Map();
    const device = {
      status: 'ready', state: { tempo: 12000, key: 24, scale: 0, midiMode: 0, activePart: 0 },
      on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, new Set()); handlers.get(ev).add(fn); return () => handlers.get(ev).delete(fn); },
      emit(ev, ...a) { for (const fn of handlers.get(ev) || []) fn(...a); },
      sendToPart() { return true; }, panic() {},
    };
    const data = {};
    const host = { data: {
      async append(_a, name, text) { data[name] = (data[name] || '') + text; return true; },
      async write(_a, name, text) { data[name] = text; return true; },
      async read(_a, name) { return data[name] ?? null; },
      async list() { return Object.keys(data); },
      async remove(_a, name) { delete data[name]; return true; },
    } };
    let st = {};
    const ctx = {
      device, host, store: { get: () => st, set(p) { st = { ...st, ...p }; } }, actions: { define() {} }, ui: { status() {} },
      settings: { get: () => ({ captureGapSec: 4 }), save() {} },
    };
    const api = createCapture(ctx, { now: () => T, wallNow: () => Date.UTC(2026, 10, 29, 10, 0, 0) + T, timers: false });
    await api.ready;
    const fire = type => { for (const fn of listeners[type] || []) fn({ type }); };
    const play = (t, b) => { T = t; device.emit('midi', Uint8Array.from(b), t); };
    assert.deepEqual(Object.keys(listeners).filter(k => listeners[k].length), ['pagehide']);
    play(10000, [0x90, 60, 100]);
    await api._flush();
    const file = Object.keys(data).find(f => f.endsWith('.jsonl'));
    const closedFile = file.replace('.jsonl', '.closed');
    const notes = () => data[file].trim().split('\n').filter(l => l.includes('"b":')).length;
    // a reload or close the user then calls off at "A sound is still being sent ... Close anyway?" -> No:
    // beforeunload has run, the page stays, and the journal must keep running
    fire('beforeunload');
    play(10500, [0x80, 60, 0]);
    await api._flush();
    await new Promise(res => setTimeout(res, 0));
    assert.equal(notes(), 2, 'the note played after the cancelled reload is in the journal');
    assert.doesNotMatch(data[file], /"closed":true/);
    assert.equal(data[closedFile], undefined, 'not marked as cleanly closed');
    // the real unload
    play(11000, [0x90, 62, 90]);
    fire('pagehide');
    await new Promise(res => setTimeout(res, 0));
    assert.equal(notes(), 3, 'pending notes go out with the closed marker');
    assert.match(data[file].trim().split('\n').at(-1), /"closed":true/);
    assert.equal(data[closedFile], '1');
    api.dispose();
    assert.deepEqual(listeners.pagehide, [], 'dispose removes the listener');
  } finally {
    if (had) globalThis.window = prev; else delete globalThis.window;
  }
});

// ---- P4b1 (2026-12-06): --mock-fault knows the remove faults, only in their listed forms (P4B-PLAN 1.13, G1) ---------
test('P4b1-G1 main.js MOCK_FAULT_RE: exactly the load faults, song-unreadable, delete-noanswer and delete-noanswer:1..99; read only on a simulated run', () => {
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const lines = main.split('\n').filter(l => l.startsWith('const MOCK_FAULT_RE = '));
  assert.equal(lines.length, 1);
  const m = /^const MOCK_FAULT_RE = (\/[^\n]*\/[a-z]*);   \/\/ /.exec(lines[0]);
  assert.ok(m, lines[0]);
  const re = new Function(`return ${m[1]};`)();
  assert.ok(re instanceof RegExp && re.flags === '', 'a plain regex, no flags');
  const yes = [...MOCK_FAULTS, ...REMOVE_MOCK_FAULTS, ...Array.from({ length: 99 }, (_, i) => `delete-noanswer:${i + 1}`)];
  assert.deepEqual([...MOCK_FAULTS, ...REMOVE_MOCK_FAULTS], ['load-noanswer', 'load-error', 'song-unreadable', 'delete-noanswer']);
  for (const n of yes) assert.ok(re.test(n), n);
  for (const n of ['delete-noanswer:0', 'delete-noanswer:100', 'delete-noanswer:01', 'delete-noanswer:', 'delete-noanswer:3:', 'song-unreadable:1',
    'load-err', 'load-noanswer:1', 'load-error:2', 'send-error', '', 'Delete-noanswer', ' delete-noanswer', 'delete-noanswer\n', 'x-delete-noanswer', 'undefined', 'null']) {
    assert.ok(!re.test(n), JSON.stringify(n));
  }
  assert.ok(main.includes("\nif (FLAGS.mock && MOCK_FAULT_RE.test(String(flag('mock-fault') ?? ''))) FLAGS.mockFault = flag('mock-fault');\n"));
  assert.equal(main.split('MOCK_FAULT_RE').length - 1, 2, 'defined once, used once');
  assert.ok(main.indexOf('const MOCK_FAULT_RE = ') < main.indexOf('const FLAGS = '), 'above FLAGS');
});
