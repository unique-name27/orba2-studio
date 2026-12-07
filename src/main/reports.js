// Orba 2 Studio — "Save a problem report" in My sounds (main process).
// A report is a fresh folder <root>/<time>/ (root = userData/reports) holding:
//  - the text files the page passes (its log lines, device mode history, the transfer marker as the
//    page saw it, the My sounds manifests with the user's file names left out, what the app knows of
//    the Orba and the checklist state): at most 30, each a plain name and at most 2 MB of text;
//  - versions.txt (app, Electron, Chrome, Node and Windows versions; simulated or real Orba);
//  - a copy of transfer-state.json (the unfinished-transfer marker), when there is one;
//  - the newest 3 app transcripts (file-transcripts/app-<kind>-<time>.json, newest by the time in
//    the name, any kind);
//  - README.txt, written last, naming every file in the folder and every file left out.
// main.js passes the page's files through redactFiles first: no PC path and no audio file name.
// At most 60 MB in all: what does not fit is left out with a note. Nothing is uploaded. Nothing here
// deletes, renames or overwrites a file: the folder is made with a non-recursive mkdir (never reused)
// and every file is written with 'wx'. The transcripts and the marker are only read, through
// soundstore's plain-file check (no symlink or junction is followed).
// No electron import, so node tests run it on a temp folder.
'use strict';
const path = require('node:path');
const fsp = require('node:fs/promises');
const { readPlain } = require('./soundstore');

const MB = 1024 * 1024;
const LIMITS = Object.freeze({ file: 2 * MB, files: 30, total: 60 * MB, transcript: 32 * MB, marker: 64 * 1024 });
const README_RESERVE = 64 * 1024;   // kept free in the 60 MB for README.txt, which is written last
const TRANSCRIPTS = 3;
const NAME_RE = /^[\w.-]{1,80}$/;
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;   // device names Windows will not make as files
const TRANSCRIPT_RE = /^app-[a-z]+(?:-[a-z]+)*-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.json$/;
const TRANSCRIPT_LIKE_RE = new RegExp(TRANSCRIPT_RE.source, 'i');
const OWN_NAMES = Object.freeze(['README.txt', 'versions.txt', 'transfer-state.json']);
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const ABOUT_MAX = 200;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const fail = msg => { const e = new Error(`refused: ${msg}`); e.kind = 'refused'; return e; };
const isPlain = o => !!o && typeof o === 'object' && !Array.isArray(o) && [Object.prototype, null].includes(Object.getPrototypeOf(o));
const sizeText = n => (n >= MB ? `${Number((n / MB).toFixed(1))} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
const oneLine = (v, max = 100) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

/** A file name the page may use: letters, digits, _ . - (1-80), not dots only, no trailing dot, no Windows device name. */
function okName(name) {
  return typeof name === 'string' && NAME_RE.test(name) && !/^\.+$/.test(name) && !/\.$/.test(name) && !WIN_RESERVED_RE.test(name);
}
/** README.txt, versions.txt, transfer-state.json and any app transcript name belong to the app's own copies. */
const isOwnName = name => OWN_NAMES.some(n => n.toLowerCase() === name.toLowerCase()) || TRANSCRIPT_LIKE_RE.test(name);

// ---- leaving PC paths out of the page's files (main's report:save runs this before saveReport) ----
const PATH_TEXT = '(a path on this PC)';
// A quoted absolute Windows path, also inside JSON text ('\\' for '\', '\"' for '"'): a drive letter
// or \\server, up to the same quote. The closing quote is never followed by a letter or digit, so an
// apostrophe in a file name ("Anna's song.wav") does not end it early.
const QUOTED_PATH_RE = /(\\?["'`])((?:[A-Za-z]:[\\/]|\\\\)[^\r\n]*?)\1(?![A-Za-z0-9])/g;
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A folder as it can appear in a text file: with '\', with JSON's '\\', and with '/'. Longest first. */
function folderForms(p) {
  const raw = typeof p === 'string' ? p.replace(/[\\/]+$/, '') : '';
  if (raw.length < 3) return [];
  const back = raw.replace(/\//g, '\\');
  return [...new Set([back.replace(/\\/g, '\\\\'), back, back.replace(/\\/g, '/')])];
}
/**
 * One page file's text with no PC path in it: every quoted absolute Windows path becomes "(a path on
 * this PC)" (that drops the folder and the file's name, an audio file's too), then what is left of
 * the app's data folder and of the user's home folder becomes a placeholder. Placeholders hold no '\',
 * so JSON text stays JSON.
 */
function redactText(text, { home = null, userData = null } = {}) {
  let t = String(text ?? '').replace(QUOTED_PATH_RE, (_m, q) => `${q}${PATH_TEXT}${q}`);
  for (const [p, label] of [[userData, '(the app data folder)'], [home, '%USERPROFILE%']]) {
    for (const f of folderForms(p)) t = t.replace(new RegExp(escapeRe(f), 'gi'), label);
  }
  return t;
}
/**
 * The page's files with their text redacted (redactText). Anything that is not a plain { name, text }
 * entry is passed on as it is, so checkFiles still refuses it.
 */
function redactFiles(files, opts = {}) {
  if (!Array.isArray(files)) return files;
  return files.map(f => (isPlain(f) && typeof f.text === 'string' ? { ...f, text: redactText(f.text, opts) } : f));
}

/** The page's files, checked as a whole before anything is written: [{ name, text, size, about }]. */
function checkFiles(files, L = LIMITS) {
  if (!Array.isArray(files)) throw fail('the report files are not a list');
  if (files.length > L.files) throw fail(`a report takes at most ${L.files} files from the page`);
  const seen = new Set();
  return files.map((f, i) => {
    if (!isPlain(f)) throw fail(`report file ${i + 1} is not an object`);
    const { name, text } = f;
    if (!okName(name)) throw fail(`${JSON.stringify(String(name)).slice(0, 100)} is not a report file name`);
    if (isOwnName(name)) throw fail(`${name} is the name of a file the app adds itself`);
    if (seen.has(name.toLowerCase())) throw fail(`${name} is listed twice`);
    seen.add(name.toLowerCase());
    if (typeof text !== 'string') throw fail(`${name} is not text`);
    const size = Buffer.byteLength(text, 'utf8');
    if (size > L.file) throw fail(`${name} is ${size} bytes, over ${L.file}`);
    const about = f.about ?? null;
    if (about !== null && !(typeof about === 'string' && about.length <= ABOUT_MAX && !CTRL_RE.test(about))) throw fail(`${name}: "about" is not one short line`);
    return { name, text, size, about: about || null };
  });
}

/** The newest n app transcript names in dir, by the time in the name (any kind), newest first. */
async function newestTranscripts(dir, n = TRANSCRIPTS, { fs = fsp } = {}) {
  let names;
  try { names = await fs.readdir(path.resolve(String(dir))); }
  catch (e) { if (e.code === 'ENOENT') return { names: [], error: null }; return { names: [], error: e.code || e.message }; }
  const found = names.map(name => ({ name, stamp: TRANSCRIPT_RE.exec(name)?.[1] })).filter(x => x.stamp);
  found.sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { names: found.slice(0, n).map(x => x.name), error: null };
}

/** "30 November 2026 at 10:42 (UTC)" */
function whenText(at) {
  const p = n => String(n).padStart(2, '0');
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()} at ${p(at.getUTCHours())}:${p(at.getUTCMinutes())} (UTC)`;
}

/** versions.txt: what the app ran on. v = { app, electron, chrome, node, os, simulated, mockGates }. */
function versionsText(v = {}, at = new Date()) {
  return [
    `Orba 2 Studio ${oneLine(v.app) || '(unknown)'}`,
    `Electron ${oneLine(v.electron) || '(unknown)'}`,
    `Chrome ${oneLine(v.chrome) || '(unknown)'}`,
    `Node ${oneLine(v.node) || '(unknown)'}`,
    `System: ${oneLine(v.os) || '(unknown)'}`,
    `Orba: ${v.simulated ? 'simulated (this run had no real Orba)' : 'real'}`,
    ...(v.simulated && v.mockGates ? ['Checks on the simulated Orba: on'] : []),
    `Report saved: ${at.toISOString()}`,
    '',
  ].join('\r\n');
}

const ABOUT_OWN = {
  'versions.txt': 'The versions of this app, Electron, Chrome, Node and Windows, and whether the Orba was real or simulated.',
  'transfer-state.json': 'The unfinished-transfer marker. The app sets it while a transfer has the Orba and clears it when a run ends cleanly.',
};
const ABOUT_TRANSCRIPT = 'A transfer record: every message to and from the Orba in one transfer, with times. It holds parts of the sound data and the names of files on the Orba.';

/**
 * P5 (SPEC 6.7 C5): how many of the user's sounds are off the Orba by a remove of this app, from the page's own files:
 * the sounds of this app whose record says 'removed' (my-sounds.json) and the Artiphon Connect sounds whose record says so
 * (checks-and-orba.json, connectSounds). null ("not known") when a file is missing, cut or not as expected.
 */
function removedCount(files = []) {
  const read = name => {
    const f = (Array.isArray(files) ? files : []).find(x => isPlain(x) && x.name === name);
    if (!f || typeof f.text !== 'string') return undefined;
    try { return JSON.parse(f.text); } catch { return undefined; }
  };
  const mine = read('my-sounds.json'), state = read('checks-and-orba.json');
  if (!Array.isArray(mine) || !isPlain(state)) return null;
  let n = 0;
  for (const x of mine) {
    if (!isPlain(x) || !isPlain(x.manifest)) return null;
    if (x.manifest.lastResult === 'removed') n++;
  }
  const cs = state.connectSounds ?? {};
  if (!isPlain(cs)) return null;
  for (const r of Object.values(cs)) if (isPlain(r) && r.lastResult === 'removed') n++;
  return n;
}

/** README.txt: names every file in the folder (itself too) and every file left out. removed: removedCount's. */
function readmeText({ at, written, skipped, notes = [], removed = null }) {
  const lines = [
    'Orba 2 Studio problem report',
    `Saved on ${whenText(at)}.`,
    `Sounds removed: ${Number.isInteger(removed) && removed >= 0 ? removed : 'not known'}`,
    '',
    'This folder was made on this PC. Nothing was uploaded. It goes to someone only if you send it.',
    'Before you share it: the transfer records (the files whose names start with app-) hold parts of the sound data and the names of files on the Orba.',
    '',
    'What is in this folder:',
    '- README.txt: this list.',
    ...written.map(f => `- ${f.name}: ${f.about}`),
  ];
  if (skipped.length || notes.length) {
    lines.push('', 'Left out:');
    for (const s of skipped) lines.push(`- ${s.name}: ${s.why}`);
    for (const n of notes) lines.push(`- ${n}`);
  }
  lines.push('');
  return lines.join('\r\n');
}

/** A fresh folder under root: <stamp>, else <stamp>-2 .. -9. Non-recursive, so a folder is never reused. */
async function freshDir(fs, root, stamp) {
  await fs.mkdir(root, { recursive: true });
  for (let i = 1; i <= 9; i++) {
    const dir = path.join(root, i === 1 ? stamp : `${stamp}-${i}`);
    try { await fs.mkdir(dir); return dir; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw fail('a fresh report folder could not be made');
}

/**
 * Save one problem report. Returns { dir, written: [names, README.txt last], skipped: [{ name, why }] }.
 * @param root               the reports folder (userData/reports)
 * @param files              the page's [{ name, text, about? }]
 * @param transcriptsDir     userData/file-transcripts (read only)
 * @param transferStateFile  userData/transfer-state.json (read only)
 * @param versions           { app, electron, chrome, node, os, simulated, mockGates }
 */
async function saveReport({ root, files, transcriptsDir = null, transferStateFile = null, versions = {}, now = () => new Date(), fs = fsp, limits = {} } = {}) {
  const L = { ...LIMITS, ...limits };
  if (typeof root !== 'string' || !root) throw new Error('saveReport needs a folder');
  const page = checkFiles(files, L);   // refused here: nothing is written
  const at = now();
  const dir = await freshDir(fs, path.resolve(root), at.toISOString().replace(/[:.]/g, '-'));
  const budget = Math.max(0, L.total - README_RESERVE);
  let used = 0;
  const written = [], skipped = [], notes = [];
  const put = async (name, data, about) => {
    const full = path.join(dir, name);
    if (path.dirname(full) !== dir) throw fail(`${name} would leave the report folder`);
    await fs.writeFile(full, data, { flag: 'wx' });
    written.push({ name, about });
  };
  const fits = size => used + size <= budget;
  const overLimit = `left out, because the report would be over ${sizeText(L.total)}.`;

  for (const f of page) {
    if (!fits(f.size)) { skipped.push({ name: f.name, why: overLimit }); continue; }
    await put(f.name, f.text, f.about ? oneLine(f.about, ABOUT_MAX) : 'From My sounds.');
    used += f.size;
  }

  const versionsData = versionsText(versions, at);
  if (fits(Buffer.byteLength(versionsData))) { await put('versions.txt', versionsData, ABOUT_OWN['versions.txt']); used += Buffer.byteLength(versionsData); }
  else skipped.push({ name: 'versions.txt', why: overLimit });

  if (transferStateFile) {
    try {
      const buf = await readPlain(fs, path.resolve(String(transferStateFile)), L.marker);
      if (fits(buf.length)) { await put('transfer-state.json', buf, ABOUT_OWN['transfer-state.json']); used += buf.length; }
      else skipped.push({ name: 'transfer-state.json', why: overLimit });
    } catch (e) {
      if (e.code === 'ENOENT') notes.push('transfer-state.json: there was none, so no transfer was left unfinished.');
      else skipped.push({ name: 'transfer-state.json', why: `it could not be read (${oneLine(e.code || e.message)}).` });
    }
  }

  if (transcriptsDir) {
    const t = await newestTranscripts(transcriptsDir, TRANSCRIPTS, { fs });
    if (t.error) notes.push(`The transfer records (the files whose names start with app-): their folder could not be read (${oneLine(t.error)}).`);
    else if (!t.names.length) notes.push('The transfer records (the files whose names start with app-): this app has not saved any yet.');
    for (const name of t.names) {
      try {
        const buf = await readPlain(fs, path.join(path.resolve(String(transcriptsDir)), name), L.transcript);
        if (fits(buf.length)) { await put(name, buf, ABOUT_TRANSCRIPT); used += buf.length; }
        else skipped.push({ name, why: overLimit });
      } catch (e) {   // not a plain file, too big, gone since the listing: the report goes on without it
        skipped.push({ name, why: `it could not be read (${oneLine(e.kind === 'refused' ? e.message.replace(/^refused: /, '') : e.code || e.message, 160)}).` });
      }
    }
  }

  await put('README.txt', readmeText({ at, written, skipped, notes, removed: removedCount(page) }), 'This list.');
  return { dir, written: written.map(w => w.name), skipped };
}

module.exports = { LIMITS, README_RESERVE, OWN_NAMES, TRANSCRIPT_RE, okName, checkFiles, newestTranscripts, versionsText, readmeText, removedCount, saveReport, redactText, redactFiles };
