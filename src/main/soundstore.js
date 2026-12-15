// Orba 2 Studio — the PC copy of every sound made on the Add sound screen (main process).
// Layout: <root>/<id>/sound.json, <root>/<id>/<id>.artipreset and <root>/<id>/<poolFolder>/<sample>.wav,
// where id = <stem>_<preset uuid>. This copy is what the app re-checks, re-sends and loads from later,
// so it trusts nothing on disk:
//  - every path is rebuilt from the id and strict name rules, never taken from sound.json as it is;
//  - every file must be a plain file (no symlink or junction) under a size cap, and is read through
//    the same handle that was checked;
//  - every written file is read back and its sha256 compared; list() and read() compare them again.
// A sound folder is made once and never reused. Nothing here deletes a sound: trash() hands the folder
// to the injected trash function (main.js passes shell.trashItem, the Recycle Bin).
// No electron import, so node tests run it on a temp folder. Also here: the unfinished-transfer
// marker (createTransferState), the checked read of a picked audio file (readPickedAudio), the newest
// complete device backup (latestBackup, read only) and the check of the "not kept yet" record (a Bass, Lead
// or Chord sound) that main's close question uses (cleanPendingBass).
'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');

const SOUND_ID_RE = /^[A-Za-z0-9]{1,9}_[0-9a-f]{32}$/;   // <stem>_<preset uuid> (app-made sounds)
// A preset file name as the Orba and Connect name them (Connect rows, stock and library presets).
const PRESET_FILE_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}\.artipreset$/;
const FORMAT = 'orba2-studio-sound/1';
const MB = 1024 * 1024;
const LIMITS = Object.freeze({ file: 64 * MB, sound: 200 * MB, json: 256 * 1024 });
const MAX_SAMPLES = 10;           // sample k is one digit (spec §3.2 path limit)
const MAX_RESULT = 500;           // manifest.lastResult
const MAX_BASS_NAME = 60;         // manifest.bassBefore, and the pending record's title and before
const MAX_BACK_REF = 120;         // manifest.backRef
// The parts a sound is made for, and their words (core/ownparts.js OWN_PARTS: main is CommonJS, so it keeps
// this copy; a test checks that the two agree). manifest.part is one of them; a sound.json from before Lead and
// Chord sounds has none and reads as 'bass' (nothing is rewritten). It is set when the sound is saved, never later.
const PART_WORDS = Object.freeze({ bass: 'Bass', lead: 'Lead', chord: 'Chord' });
// keptAt, bassBefore and backRef: the keep-or-put-back decision after a load (the sound of its part before
// it, and what puts it back). The page writes { bassBefore, backRef, keptAt: null } before a load. The names
// keep "Bass" from before Lead and Chord sounds; for those they mean the Lead or the Chord.
// SPEC 5.5 [B3]: failedAt / failedWhy (the load did not work; 'notHeard': the user did not hear it), unclearAt
// (an unplug or close after the assign), lastBassAt (the last time the app knew it to be its part's sound),
// awayCheckedAt and foundAt (listings).
// P4b2a (SPEC 6.5 D3/D4): removedAt (a remove of this app deleted every file of it) and removeStartedAt (a remove
// ran on it: written before its first delete, kept by every later form; the restart rule's own time).
const UPDATE_KEYS = Object.freeze(['installedAt', 'loadedAt', 'lastResult', 'keptAt', 'bassBefore', 'backRef',
  'failedAt', 'failedWhy', 'unclearAt', 'lastBassAt', 'awayCheckedAt', 'foundAt', 'removedAt', 'removeStartedAt']);
const STAMP_KEYS = Object.freeze(['installedAt', 'loadedAt', 'keptAt', 'failedAt', 'unclearAt', 'lastBassAt', 'awayCheckedAt', 'foundAt', 'removedAt', 'removeStartedAt']);
const FAILED_WHYS = Object.freeze(['error', 'noAnswer', 'mismatch', 'notHeard']);
const AUDIO_EXTS = Object.freeze(['wav', 'mp3', 'flac', 'ogg', 'm4a']);
const TRANSFER_STATE_MAX = 8 * 1024;

const fail = msg => { const e = new Error(`refused: ${msg}`); e.kind = 'refused'; return e; };
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
};
const isPlain = o => !!o && typeof o === 'object' && !Array.isArray(o) && [Object.prototype, null].includes(Object.getPrototypeOf(o));
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const isText = (v, max) => typeof v === 'string' && v.length <= max && !CTRL_RE.test(v);
const isStamp = v => isText(v, 40) && v.length > 0 && !Number.isNaN(Date.parse(v));
const stampOrNull = v => v === null || isStamp(v);
const resultOrNull = v => v === null || (typeof v === 'string' && v.length <= MAX_RESULT);
const blankToNull = v => (v === '' ? null : v);   // an empty Bass name or reference is stored as "not known"
const bassNameOrNull = v => v === null || (isText(v, MAX_BASS_NAME) && v.length > 0);
const isSoundId = v => typeof v === 'string' && SOUND_ID_RE.test(v) && !/^tmp_/i.test(v);
const isConnectRef = v => typeof v === 'string' && v.startsWith('connect:') && PRESET_FILE_RE.test(v.slice(8));
// What puts the old Bass back: a My sounds id, 'connect:<preset file>' (a Connect row) or a stock or
// library preset file name.
const backRefOrNull = v => v === null || (typeof v === 'string' && v.length <= MAX_BACK_REF && (isSoundId(v) || isConnectRef(v) || PRESET_FILE_RE.test(v)));
const tmpName = full => `${full}.${crypto.randomBytes(6).toString('hex')}.tmp`;   // fresh each time: 'wx' never meets an old file or link

/** { id, stem } for a valid sound id; throws otherwise. */
function splitId(id) {
  if (typeof id !== 'string' || !SOUND_ID_RE.test(id)) throw fail('not a sound id');
  const stem = id.slice(0, id.indexOf('_'));
  if (/^tmp$/i.test(stem)) throw fail('not a sound id');   // 'tmp' is never a stem (spec §3.2)
  return { id, stem };
}
// The stem is [A-Za-z0-9] only (SOUND_ID_RE), so it is safe inside a RegExp.
const poolRe = stem => new RegExp(`^${stem}_[0-9a-f]{32}$`);
const sampleRe = stem => new RegExp(`^${stem}[0-9]_[0-9a-f]{32}\\.wav$`);

/** Uint8Array (a Buffer counts) of 1..max bytes; throws otherwise. */
function bytesOf(v, what, max) {
  if (!(v instanceof Uint8Array)) throw fail(`${what} is not bytes`);
  if (v.length < 1 || v.length > max) throw fail(`${what} is ${v.length} bytes`);
  return v;
}

/**
 * The manifest as it is stored: known fields only, each checked; count and totalBytes must match the
 * files. A field a v0 sound.json does not have (keptAt, bassBefore, backRef) reads as null; one without
 * part reads as 'bass'.
 */
function cleanManifest(m, { stem, count, totalBytes }) {
  if (!isPlain(m)) throw fail('the manifest is not an object');
  const bad = what => fail(`manifest ${what}`);
  if (!isText(m.title, 64) || !m.title) throw bad('title');
  if (m.stem !== stem) throw bad('stem does not match the sound id');
  const part = m.part ?? 'bass';
  if (typeof part !== 'string' || !Object.hasOwn(PART_WORDS, part)) throw bad('part');
  if (typeof m.f0 !== 'number' || !Number.isFinite(m.f0) || m.f0 <= 0) throw bad('f0');
  if (!Number.isInteger(m.T0)) throw bad('T0');
  if (m.count !== count) throw bad(`count ${m.count} does not match the ${count} samples`);
  if (!isText(m.noteName, 8) || !m.noteName) throw bad('noteName');
  if (m.totalBytes !== totalBytes) throw bad(`totalBytes ${m.totalBytes} does not match the files (${totalBytes})`);
  if (!isStamp(m.createdAt)) throw bad('createdAt');
  const src = m.source;
  if (!isPlain(src) || !isText(src.name, 260) || typeof src.seconds !== 'number' || !Number.isFinite(src.seconds) || src.seconds < 0) throw bad('source');
  const installedAt = m.installedAt ?? null, loadedAt = m.loadedAt ?? null, lastResult = m.lastResult ?? null;
  if (!stampOrNull(installedAt)) throw bad('installedAt');
  if (!stampOrNull(loadedAt)) throw bad('loadedAt');
  if (!resultOrNull(lastResult)) throw bad('lastResult');
  const keptAt = m.keptAt ?? null, bassBefore = blankToNull(m.bassBefore ?? null), backRef = blankToNull(m.backRef ?? null);
  if (!stampOrNull(keptAt)) throw bad('keptAt');
  if (!bassNameOrNull(bassBefore)) throw bad('bassBefore');
  if (!backRefOrNull(backRef)) throw bad('backRef');
  // SPEC 5.5 [B3]: the load and listing marks (absent in a sound.json from before them: null).
  const marks = {};
  for (const k of ['failedAt', 'unclearAt', 'lastBassAt', 'awayCheckedAt', 'foundAt', 'removedAt', 'removeStartedAt']) {
    marks[k] = m[k] ?? null;
    if (!stampOrNull(marks[k])) throw bad(k);
  }
  const failedWhy = m.failedWhy ?? null;
  if (failedWhy !== null && !FAILED_WHYS.includes(failedWhy)) throw bad('failedWhy');
  return {
    title: m.title, stem, part, f0: m.f0, T0: m.T0, count, noteName: m.noteName, totalBytes, createdAt: m.createdAt,
    source: { name: src.name, seconds: src.seconds }, installedAt, loadedAt, lastResult, keptAt, bassBefore, backRef,
    failedAt: marks.failedAt, failedWhy, unclearAt: marks.unclearAt, lastBassAt: marks.lastBassAt,
    awayCheckedAt: marks.awayCheckedAt, foundAt: marks.foundAt, removedAt: marks.removedAt, removeStartedAt: marks.removeStartedAt,
  };
}

/**
 * Read one file that must be a plain file: lstat (no symlink, junction or folder; size cap), then open
 * and check through the handle that it is still that same file before reading it. The file ids are
 * compared as bigints (NTFS ids do not fit a double).
 */
async function readPlain(fs, full, max) {
  const st = await fs.lstat(full, { bigint: true });   // ENOENT goes up as it is
  if (!st.isFile()) throw fail(`${path.basename(full)} is not a plain file`);
  const size = Number(st.size);
  if (size > max) throw fail(`${path.basename(full)} is too big (${size} bytes)`);
  const fh = await fs.open(full, 'r');
  try {
    const now = await fh.stat({ bigint: true });
    if (!now.isFile() || now.ino !== st.ino || now.dev !== st.dev || now.size !== st.size) throw fail(`${path.basename(full)} changed while it was read`);
    const buf = await fh.readFile();
    if (buf.length !== size) throw fail(`${path.basename(full)} changed while it was read`);
    return buf;
  } finally { await fh.close(); }
}
async function plainDir(fs, full) {
  const st = await fs.lstat(full);
  if (!st.isDirectory() || st.isSymbolicLink()) throw fail(`${path.basename(full)} is not a plain folder`);
}
async function exists(fs, full) {
  try { await fs.lstat(full); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}
// Windows refuses a rename onto a file that another handle has open (EPERM, EACCES or EBUSY), for
// example antivirus, the search indexer or Explorer's preview pane reading sound.json. Such a hold
// is short, so the rename is tried again for about a second (25 ms, 50 ms, ... 225 ms), as graceful-fs does.
const RENAME_BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_TRIES = 10;
const pause = ms => new Promise(r => setTimeout(r, ms));
async function renameRetry(fs, from, to) {
  for (let i = 1; ; i++) {
    try { return await fs.rename(from, to); }
    catch (e) { if (!RENAME_BUSY.has(e.code) || i >= RENAME_TRIES) throw e; await pause(25 * i); }
  }
}
/**
 * Write through a fresh tmp file ('wx') and rename; returns what is on disk afterwards. When the
 * rename still fails, the tmp file (this call's own: a fresh name, 'wx') is removed again.
 */
async function writeChecked(fs, full, data, max) {
  const tmp = tmpName(full);
  await fs.writeFile(tmp, data, { flag: 'wx' });
  try { await renameRetry(fs, tmp, full); }
  catch (e) { await fs.unlink(tmp).catch(() => {}); throw e; }
  return readPlain(fs, full, max);
}

/**
 * The sound store at rootDir.
 * @param trash   async (folderPath) => void, the only way a sound leaves (main passes shell.trashItem)
 * @param fs      fs/promises (injectable for tests)
 * @param limits  { file, sound, json } byte caps (tests lower them)
 */
function createSoundStore(rootDir, { trash = null, fs = fsp, limits = {} } = {}) {
  if (typeof rootDir !== 'string' || !rootDir) throw new Error('createSoundStore needs a folder');
  const root = path.resolve(rootDir);
  const L = { ...LIMITS, ...limits };
  // Every call runs one at a time, reads too: Windows refuses update()'s rename onto sound.json
  // while list() or read() has it open.
  let chain = Promise.resolve();
  const serial = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  // list() re-checks every sha256 too, but hashes a file again only when its size, time or file id
  // changed since it was last hashed here. read() always reads and hashes everything again.
  const hashed = new Map();   // full path -> { size, mtimeNs, ino, sha256 } (bigints from lstat)
  async function hashOf(full) {
    const st = await fs.lstat(full, { bigint: true });
    if (!st.isFile()) throw fail(`${path.basename(full)} is not a plain file`);
    const known = hashed.get(full);
    if (known && known.size === st.size && known.mtimeNs === st.mtimeNs && known.ino === st.ino) return { size: Number(st.size), sha256: known.sha256 };
    const buf = await readPlain(fs, full, L.file);
    const sum = sha256(buf);
    hashed.set(full, { size: st.size, mtimeNs: st.mtimeNs, ino: st.ino, sha256: sum });
    return { size: buf.length, sha256: sum };
  }

  /** Every path of a sound, rebuilt from the id and checked names; throws if any lands elsewhere. */
  function layout(id, poolFolder, sampleNames) {
    const dir = path.join(root, id);
    const pool = path.join(dir, poolFolder);
    const at = (full, folder) => {
      if (!inside(full, dir) || full === dir || path.dirname(full) !== folder) throw fail('a path left the sound folder');
      return full;
    };
    if (!inside(dir, root) || path.dirname(dir) !== root) throw fail('a path left the sound store');
    at(pool, dir);
    return {
      dir, pool,
      json: at(path.join(dir, 'sound.json'), dir),
      preset: at(path.join(dir, `${id}.artipreset`), dir),
      samples: sampleNames.map(n => at(path.join(pool, n), pool)),
    };
  }

  /** The files list of a sound.json, checked name by name: { preset, poolFolder, samples: [{ rel, name, size, sha256 }] }. */
  function checkFiles(id, stem, files) {
    if (!Array.isArray(files) || files.length < 2 || files.length > MAX_SAMPLES + 1) throw fail('sound.json lists the wrong number of files');
    const presetRel = `${id}.artipreset`;
    const POOL = poolRe(stem), SAMPLE = sampleRe(stem);
    const seen = new Set();
    let preset = null, poolFolder = null;
    const samples = [];
    for (const f of files) {
      if (!isPlain(f) || typeof f.rel !== 'string' || !Number.isInteger(f.size) || f.size < 1 || f.size > L.file
        || typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) throw fail('sound.json has a bad file entry');
      if (seen.has(f.rel.toLowerCase())) throw fail('sound.json lists a file twice');
      seen.add(f.rel.toLowerCase());
      if (f.rel === presetRel) { preset = { rel: f.rel, size: f.size, sha256: f.sha256 }; continue; }
      const segs = f.rel.split('/');
      if (segs.length !== 2 || !POOL.test(segs[0]) || !SAMPLE.test(segs[1])) throw fail('sound.json names a file outside the sound');
      if (poolFolder !== null && segs[0] !== poolFolder) throw fail('sound.json names two pool folders');
      poolFolder = segs[0];
      samples.push({ rel: f.rel, name: segs[1], size: f.size, sha256: f.sha256 });
    }
    if (!preset || !samples.length) throw fail('sound.json misses the preset or the samples');
    return { preset, poolFolder, samples };
  }

  /**
   * Check one stored sound: the folders (plain, no junction), sound.json (plain file <= 256 KB,
   * JSON.parse only), every name, and every file (plain, the recorded size and sha256). withBytes:
   * reads every file fresh and returns the bytes. Throws on any mismatch.
   */
  async function inspect(id, { withBytes = false } = {}) {
    const { stem } = splitId(id);
    const dir = path.join(root, id);
    await plainDir(fs, dir);
    const jsonBuf = await readPlain(fs, path.join(dir, 'sound.json'), L.json);
    let doc;
    try { doc = JSON.parse(jsonBuf.toString('utf8')); } catch { throw fail('sound.json is not JSON'); }
    if (!isPlain(doc) || doc.format !== FORMAT) throw fail('sound.json is not a sound');
    const files = checkFiles(id, stem, doc.files);
    const all = [files.preset, ...files.samples];
    const total = all.reduce((n, f) => n + f.size, 0);
    if (total > L.sound) throw fail(`the sound is too big (${total} bytes)`);
    const manifest = cleanManifest(doc.manifest, { stem, count: files.samples.length, totalBytes: total });
    const at = layout(id, files.poolFolder, files.samples.map(s => s.name));
    await plainDir(fs, at.pool);
    const paths = [at.preset, ...at.samples];
    const bytes = [];
    for (let i = 0; i < all.length; i++) {
      if (withBytes) {
        const buf = await readPlain(fs, paths[i], L.file);
        if (buf.length !== all[i].size || sha256(buf) !== all[i].sha256) throw fail(`${all[i].rel} does not match its checksum`);
        bytes.push(new Uint8Array(buf));
      } else {
        const h = await hashOf(paths[i]);
        if (h.size !== all[i].size || h.sha256 !== all[i].sha256) throw fail(`${all[i].rel} does not match its checksum`);
      }
    }
    return { id, stem, manifest, files, all, at, bytes };
  }
  const docOf = (manifest, all) => ({ format: FORMAT, manifest, files: all.map(f => ({ rel: f.rel, size: f.size, sha256: f.sha256 })) });
  async function writeDoc(file, doc) {
    const text = JSON.stringify(doc, null, 2);
    if (Buffer.byteLength(text) > L.json) throw fail('sound.json would be too big');
    const back = await writeChecked(fs, file, text, L.json);
    if (back.toString('utf8') !== text) throw fail('sound.json did not read back the same');
  }

  return {
    /** Save a new sound: { id, presetBytes, poolFolder, samples: [{ name, bytes }] (or a Map name -> bytes), manifest }. */
    save(obj) {
      return serial(async () => {
        if (!isPlain(obj)) throw fail('nothing to save');
        const { id, stem } = splitId(obj.id);
        const poolFolder = obj.poolFolder;
        if (typeof poolFolder !== 'string' || !poolRe(stem).test(poolFolder)) throw fail('the pool folder is not <stem>_<32 hex>');
        const presetBytes = bytesOf(obj.presetBytes, 'the preset', L.file);
        const list = obj.samples instanceof Map ? [...obj.samples].map(([name, bytes]) => ({ name, bytes })) : obj.samples;
        if (!Array.isArray(list) || list.length < 1 || list.length > MAX_SAMPLES) throw fail('the samples are missing or too many');
        const SAMPLE = sampleRe(stem);
        const seen = new Set();
        const samples = list.map(s => {
          if (!isPlain(s) || typeof s.name !== 'string' || !SAMPLE.test(s.name)) throw fail('a sample name is not <stem><k>_<32 hex>.wav');
          if (seen.has(s.name.toLowerCase())) throw fail('a sample is listed twice');
          seen.add(s.name.toLowerCase());
          return { name: s.name, bytes: bytesOf(s.bytes, s.name, L.file) };
        });
        const total = presetBytes.length + samples.reduce((n, s) => n + s.bytes.length, 0);
        if (total > L.sound) throw fail(`the sound is too big (${total} bytes)`);
        const manifest = cleanManifest(obj.manifest, { stem, count: samples.length, totalBytes: total });
        const at = layout(id, poolFolder, samples.map(s => s.name));
        await fs.mkdir(root, { recursive: true });
        try { await fs.mkdir(at.dir); }   // fails if it exists: never reuse a folder
        catch (e) { throw e.code === 'EEXIST' ? fail(`${id} is already saved; a sound folder is never reused`) : e; }
        await fs.mkdir(at.pool);
        const all = [];
        const put = async (full, bytes, rel) => {
          const back = await writeChecked(fs, full, bytes, L.file);
          const want = sha256(bytes);
          if (back.length !== bytes.length || sha256(back) !== want) throw fail(`${rel} did not read back the same`);   // hash what is on disk
          all.push({ rel, size: back.length, sha256: want });
        };
        await put(at.preset, presetBytes, `${id}.artipreset`);
        for (let i = 0; i < samples.length; i++) await put(at.samples[i], samples[i].bytes, `${poolFolder}/${samples[i].name}`);
        await writeDoc(at.json, docOf(manifest, all));   // last: a folder without it is never listed
        return { id, manifest };
      });
    },

    /** [{ id, manifest }] newest first. A folder that does not check out is skipped without a word. */
    list() {
      return serial(async () => {
        let names;
        try { names = await fs.readdir(root); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
        const out = [];
        for (const name of names) {
          if (!SOUND_ID_RE.test(name)) continue;
          try { out.push({ id: name, manifest: (await inspect(name)).manifest }); } catch { /* skipped */ }
        }
        return out.sort((a, b) => (Date.parse(b.manifest.createdAt) - Date.parse(a.manifest.createdAt)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      });
    },

    /** { manifest, presetName, presetBytes, poolFolder, samples: { name: Uint8Array } }, every sha256 re-checked. */
    read(id) {
      return serial(async () => {
        const s = await inspect(id, { withBytes: true });
        const samples = {};
        s.files.samples.forEach((f, i) => { samples[f.name] = s.bytes[i + 1]; });
        return { manifest: s.manifest, presetName: `${s.id}.artipreset`, presetBytes: s.bytes[0], poolFolder: s.files.poolFolder, samples };
      });
    },

    /**
     * Change only manifest.installedAt / loadedAt / keptAt / failedAt / unclearAt / lastBassAt /
     * awayCheckedAt / foundAt / removedAt / removeStartedAt (time stamps or null), failedWhy ('error', 'noAnswer', 'mismatch', 'notHeard' or null),
     * lastResult (text <= 500 or null), bassBefore (text <= 60 or null) and backRef (a sound id,
     * 'connect:<preset file>', a preset file name, or null). An empty bassBefore or backRef is stored as null.
     */
    update(id, patch) {
      return serial(async () => {
        if (!isPlain(patch) || !Object.keys(patch).length) throw fail('nothing to update');
        for (const k of Object.keys(patch)) if (!UPDATE_KEYS.includes(k)) throw fail(`${k} cannot be changed`);
        for (const k of STAMP_KEYS) if (k in patch && !stampOrNull(patch[k])) throw fail(`${k} is not a time`);
        if ('failedWhy' in patch && patch.failedWhy !== null && !FAILED_WHYS.includes(patch.failedWhy)) throw fail('failedWhy is not one of error, noAnswer, mismatch, notHeard');
        if ('lastResult' in patch && !resultOrNull(patch.lastResult)) throw fail(`lastResult is not text of at most ${MAX_RESULT} characters`);
        if ('bassBefore' in patch && !bassNameOrNull(blankToNull(patch.bassBefore))) throw fail(`bassBefore is not text of at most ${MAX_BASS_NAME} characters`);
        if ('backRef' in patch && !backRefOrNull(blankToNull(patch.backRef))) throw fail('backRef is not a sound id, a Connect preset or a preset file name');
        const s = await inspect(id);
        const manifest = { ...s.manifest };
        for (const k of UPDATE_KEYS) if (k in patch) manifest[k] = k === 'bassBefore' || k === 'backRef' ? blankToNull(patch[k]) : patch[k];
        await writeDoc(s.at.json, docOf(manifest, s.all));
        return { id: s.id, manifest };
      });
    },

    /** Move a sound's folder to the Recycle Bin through the injected trash function. */
    trash(id) {
      return serial(async () => {
        if (typeof trash !== 'function') throw fail('this sound store has no Recycle Bin');
        const s = await inspect(id);
        await trash(s.at.dir);
        if (await exists(fs, s.at.dir)) throw fail('the sound folder is still there');
        return true;
      });
    },

    root,
  };
}

/**
 * The unfinished-transfer marker (userData/transfer-state.json): set right after the Orba is held for a
 * transfer, cleared only after a run that did not stop. get() answers null (no marker), the marker, or
 * { corrupt: true } when a file is there but cannot be read: that still counts as a marker.
 */
function createTransferState(file, { fs = fsp, maxBytes = TRANSFER_STATE_MAX } = {}) {
  const full = path.resolve(String(file));
  return {
    async get() {
      let buf;
      try { buf = await readPlain(fs, full, maxBytes); } catch (e) { return e.code === 'ENOENT' ? null : { corrupt: true }; }
      try { const obj = JSON.parse(buf.toString('utf8')); if (isPlain(obj)) return obj; } catch { /* below */ }
      return { corrupt: true };
    },
    async set(obj) {
      if (!isPlain(obj)) throw fail('the transfer state is not an object');
      const text = JSON.stringify(obj);
      if (Buffer.byteLength(text) > maxBytes) throw fail(`the transfer state is over ${maxBytes} bytes`);
      await fs.mkdir(path.dirname(full), { recursive: true });
      const back = await writeChecked(fs, full, text, maxBytes);
      if (back.toString('utf8') !== text) throw fail('the transfer state did not read back the same');
      return true;
    },
    async clear() {
      try { await fs.unlink(full); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      return true;
    },
  };
}

/**
 * A file the user picked in the file list inside the app (audio:openListed): wav, mp3, flac, ogg
 * or m4a, a file of at most 64 MB. Returns { name, size, bytes: Uint8Array }. The messages are plain:
 * they reach the user, and they go into problem reports, so an error of the file system (a file another
 * program holds, one gone since the dialog, an online-only file) is 'This file could not be opened.'
 * with only its code (e.code): never the path or the file's name.
 */
const UNOPENED = 'This file could not be opened.';
// kind (J2): what the file list offers next, never decided by the words: 'type' and 'size' do not change
// on a retry; 'gone' (not there, or not a file) needs the folder listed again; 'read' (busy, locked, only
// in the cloud, a timeout) may work on a retry.
const kinded = (msg, kind) => Object.assign(new Error(msg), { kind });
const unopened = e => Object.assign(kinded(UNOPENED, 'read'), typeof e?.code === 'string' && /^E[A-Z0-9]{2,}$/.test(e.code) ? { code: e.code } : {});
async function readPickedAudio(file, { fs = fsp, maxBytes = LIMITS.file } = {}) {
  const full = path.resolve(String(file ?? ''));
  if (!AUDIO_EXTS.includes(path.extname(full).slice(1).toLowerCase())) throw kinded('This app reads wav, mp3, flac, ogg and m4a files.', 'type');
  const st = await fs.stat(full).catch(() => null);
  if (!st || !st.isFile()) throw kinded(UNOPENED, 'gone');
  if (st.size > maxBytes) throw kinded('This file is too big (over 64 MB).', 'size');
  if (st.size === 0) throw kinded('This file is empty.', 'size');
  let fh;
  try { fh = await fs.open(full, 'r'); } catch (e) { throw unopened(e); }
  try {
    let now, buf;
    try { now = await fh.stat(); } catch (e) { throw unopened(e); }
    if (!now.isFile() || now.size > maxBytes) throw kinded('This file is too big (over 64 MB).', 'size');
    try { buf = await fh.readFile(); } catch (e) { throw unopened(e); }
    if (buf.length > maxBytes) throw kinded('This file is too big (over 64 MB).', 'size');
    return { name: path.basename(full), size: buf.length, bytes: new Uint8Array(buf) };
  } finally { await fh.close().catch(() => {}); }
}

/**
 * The newest COMPLETE device backup under root (userData/device-backup/<id>/manifest.json, written by
 * the files-backup self-test): { id, completedAt, files, bytes } or null. Read only. A folder that is
 * unfinished or does not check out (not a plain folder, no manifest, another format or id, not JSON)
 * is passed over for the next older one.
 */
const BACKUP_ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const BACKUP_FORMAT = 'orba2-studio-device-backup/1';
async function latestBackup(root, { fs = fsp, maxBytes = 32 * MB } = {}) {
  let names;
  try { names = await fs.readdir(path.resolve(String(root))); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  for (const id of names.filter(n => BACKUP_ID_RE.test(n)).sort().reverse()) {
    try {
      const dir = path.join(path.resolve(String(root)), id);
      await plainDir(fs, dir);
      const m = JSON.parse((await readPlain(fs, path.join(dir, 'manifest.json'), maxBytes)).toString('utf8'));
      if (!isPlain(m) || m.format !== BACKUP_FORMAT || m.id !== id || m.complete !== true || !isStamp(m.completedAt) || !isPlain(m.files)) continue;
      const entries = Object.values(m.files);
      const bytes = entries.reduce((n, f) => n + (isPlain(f) && Number.isInteger(f.size) && f.size > 0 ? f.size : 0), 0);
      return { id, completedAt: m.completedAt, files: entries.length, bytes };
    } catch { /* not a usable backup: the next older one */ }
  }
  return null;
}

/**
 * The way back the page shows for an undecided load, so the close question names the button that is
 * really on screen: Put <before> back, or Use the stock Bass (Lead, Chord) now. 'heard': the page asks whether the
 * user hears the first sound of a part from this app (Yes, I hear it, or No); only with first.
 */
const PENDING_WAYS = Object.freeze(['putBack', 'stock', 'heard']);

/**
 * The page's "this sound is its part's sound now and not kept yet" record for main's close question:
 * null, or { id, title, before, way?, part?, first? } with id a sound id, 'connect:<preset file>' or null, way
 * one of PENDING_WAYS (left out: Put <before> back), part 'lead' or 'chord' (left out, or 'bass': the Bass) and
 * first true when it is the first sound of that part from this app on the Orba (never for the Bass). Control
 * characters become spaces and title and before are cut to 60 characters (they are only shown); any other
 * shape, an empty title or before, another way or part, or a first that is not true or false, is refused.
 * A Bass record comes back as it did before Lead and Chord sounds: no part, no first.
 */
function cleanPendingBass(v) {
  if (v === null || v === undefined) return null;
  if (!isPlain(v)) throw fail('the pending Bass is not an object');
  const id = v.id ?? null;
  if (id !== null && !isSoundId(id) && !isConnectRef(id)) throw fail('the pending Bass id is not a sound id');
  const line = (s, what) => {
    if (typeof s !== 'string') throw fail(`the pending Bass ${what} is not text`);
    const t = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_BASS_NAME).trim();
    if (!t) throw fail(`the pending Bass ${what} is empty`);
    return t;
  };
  const way = v.way ?? null;
  if (way !== null && !PENDING_WAYS.includes(way)) throw fail('the pending Bass way back is not one this app shows');
  const part = v.part ?? 'bass';
  if (typeof part !== 'string' || !Object.hasOwn(PART_WORDS, part)) throw fail('the pending sound is not for Bass, Lead or Chord');
  const first = v.first ?? false;
  if (typeof first !== 'boolean') throw fail('the pending sound\'s first is not true or false');
  if (first && part === 'bass') throw fail('a Bass sound is never the first of its part');
  if (way === 'heard' && !first) throw fail('the pending Bass way back is not one this app shows');
  return { id, title: line(v.title, 'title'), before: line(v.before, 'before'), ...(way ? { way } : {}), ...(part !== 'bass' ? { part } : {}), ...(first ? { first } : {}) };
}

module.exports = {
  SOUND_ID_RE, PRESET_FILE_RE, FORMAT, LIMITS, AUDIO_EXTS, UPDATE_KEYS, PENDING_WAYS, PART_WORDS,
  createSoundStore, createTransferState, readPickedAudio, latestBackup, cleanPendingBass, readPlain,
};
