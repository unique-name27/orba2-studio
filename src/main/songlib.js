// Orba 2 Studio — the Songs screen's files (main process).
//  - scanSongs: the Orba songs on this PC, read-only, from a fixed set of folders only: the factory songs
//    (Public Documents\Artiphon\Common\Songs), the user's (Documents\Artiphon\Common\Songs, also a redirected
//    OneDrive Documents), the songs inside the app's own device backups (userData\device-backup\<id>\files\Songs)
//    and the app's saved copies of the Orba's song (userData\songs). The page gets each song's text and a label,
//    never a path.
//  - saveOrbaCopy: the only write here: a NEW dated file in userData\songs (never an overwrite, never anywhere else).
//  - listMidi / readMidi: the in-app MIDI file list (no Windows file window), as the Add sound list
//    (audiofind.js): one folder the user pressed, two levels deep, links never followed; main keeps the paths.
// No electron import, so node tests can run it on a temp folder.
'use strict';
const fsp = require('node:fs/promises');
const path = require('node:path');
const audiofind = require('./audiofind');

const MAX_SONG_BYTES = 512 * 1024;
const MAX_SONGS = 800;
const MAX_MIDI_BYTES = 2 * 1024 * 1024;
const MIDI_EXTS = Object.freeze(['mid', 'midi']);
const BACKUP_ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const SAVED_RE = /^orba-song-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-\d{1,2})?\.artisong$/;
const SONG_RE = /^[^\\/:*?"<>|\x00-\x1f]{1,160}\.artisong$/i;
const KIND_LABEL = Object.freeze({ saved: 'Saved from my Orba', user: 'My songs on this PC', factory: 'Factory songs', backup: 'In a backup of my Orba' });

/** Every *.artisong directly in dir (no folders, no links): [{ file, full, size, mtimeMs }]. */
async function songFilesIn(dir, { fs = fsp, max = MAX_SONGS } = {}) {
  let names = [];
  try { names = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of names) {
    if (out.length >= max) break;
    if (!e.isFile() || !SONG_RE.test(e.name) || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    const st = await fs.lstat(full).catch(() => null);
    if (!st || !st.isFile() || st.size > MAX_SONG_BYTES || st.size < 16) continue;
    if (typeof st.blocks === 'number' && st.blocks === 0 && st.size > 0) continue;   // only in the cloud: reading it would download it
    out.push({ file: e.name, full, size: st.size, mtimeMs: st.mtimeMs });
  }
  return out;
}

/**
 * The folders the library reads. artiphonRoots: [{ kind: 'factory'|'user', dir }] (library.js ROOTS; a simulated run
 * passes the factory one only); backupRoot: userData\device-backup; savedRoot: userData\songs.
 * -> [{ kind, dir, backupId? }]
 */
async function songRoots({ artiphonRoots = [], backupRoot = null, savedRoot = null, fs = fsp } = {}) {
  const roots = [];
  if (savedRoot) roots.push({ kind: 'saved', dir: savedRoot });
  for (const r of artiphonRoots) if (r && (r.kind === 'user' || r.kind === 'factory')) roots.push({ kind: r.kind, dir: path.join(r.dir, 'Songs') });
  if (backupRoot) {
    let ids = [];
    try { ids = (await fs.readdir(backupRoot, { withFileTypes: true })).filter(e => e.isDirectory() && BACKUP_ID_RE.test(e.name)).map(e => e.name); } catch { /* no backups */ }
    for (const id of ids.sort().reverse()) roots.push({ kind: 'backup', dir: path.join(backupRoot, id, 'files', 'Songs'), backupId: id });
  }
  return roots;
}

/**
 * Read every song in the roots. -> { songs: [{ kind, label, file, text, size, mtimeMs, backupId }], truncated }.
 * Never throws for a folder or file it cannot read (that one is left out). Read-only.
 */
async function scanSongs(roots, { fs = fsp, max = MAX_SONGS } = {}) {
  const songs = [];
  let truncated = false;
  for (const r of roots) {
    if (songs.length >= max) { truncated = true; break; }
    const files = await songFilesIn(r.dir, { fs, max: max - songs.length });
    for (const f of files) {
      let text;
      try { text = await fs.readFile(f.full, 'utf8'); } catch { continue; }
      songs.push({ kind: r.kind, label: KIND_LABEL[r.kind], file: f.file, text, size: f.size, mtimeMs: f.mtimeMs, backupId: r.backupId ?? null });
    }
  }
  return { songs, truncated };
}

/** The saved copy's name for a time: orba-song-2026-12-08T20-15-00-000Z.artisong. */
const savedName = (ms, n = 0) => `orba-song-${new Date(ms).toISOString().replace(/[:.]/g, '-')}${n ? `-${n}` : ''}.artisong`;

/**
 * Save the bytes the app read from the Orba's song as a NEW file in savedRoot (never an overwrite). The bytes must
 * look like a song (XML with a SongEntry) and be at most 512 KB. -> { name, size }.
 */
async function saveOrbaCopy(savedRoot, bytes, { fs = fsp, now = Date.now } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length || buf.length > MAX_SONG_BYTES) throw new Error('This is not a song the app can keep.');
  const head = buf.subarray(0, 4096).toString('latin1');
  if (!/<SongEntry\b/.test(head) && !/<SongEntry\b/.test(buf.toString('latin1'))) throw new Error('This is not a song the app can keep.');
  await fs.mkdir(savedRoot, { recursive: true });
  const t = now();
  for (let n = 0; n < 20; n++) {
    const name = savedName(t, n);
    if (!SAVED_RE.test(name)) throw new Error('bad name');
    const full = path.join(savedRoot, name);
    if (path.dirname(full) !== path.resolve(savedRoot)) throw new Error('bad name');
    try {
      await fs.writeFile(full, buf, { flag: 'wx' });   // wx: never over a file that is there
      return { name, size: buf.length };
    } catch (e) { if (e?.code !== 'EEXIST') throw new Error('The copy could not be saved on this PC.'); }
  }
  throw new Error('The copy could not be saved on this PC.');
}

/** The MIDI files in one folder the user pressed, two levels deep (audiofind.listAudio). */
function listMidi(root, opts = {}) {
  return audiofind.listAudio(root, [...MIDI_EXTS], { depth: 2, maxDirs: 60, maxFiles: 300, budgetMs: 1500, limits: { min: 22, other: MAX_MIDI_BYTES }, ...opts });
}

/** One listed MIDI file: { name, bytes } (at most 2 MB, starts with MThd). Plain messages, never a path. */
async function readMidi(full, { fs = fsp } = {}) {
  const st = await fs.lstat(full).catch(() => null);
  if (!st || !st.isFile()) throw new Error('This file is no longer there. Press its folder again.');
  if (st.size > MAX_MIDI_BYTES) throw new Error('This MIDI file is larger than 2 MB, so it is not played here.');
  let buf;
  try { buf = await fs.readFile(full); } catch { throw new Error('This file could not be opened.'); }
  if (buf.length < 22 || buf.toString('latin1', 0, 4) !== 'MThd') throw new Error('This file is not a MIDI file.');
  return { name: path.basename(full, path.extname(full)), bytes: buf };
}

module.exports = { songRoots, scanSongs, saveOrbaCopy, listMidi, readMidi, savedName, MAX_SONG_BYTES, MAX_MIDI_BYTES, MIDI_EXTS, SAVED_RE, KIND_LABEL };
