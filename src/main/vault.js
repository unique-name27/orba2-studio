// Library Vault: a checked copy of the local Artiphon library (factory + user folders).
// Artiphon is gone, so this PC's copy may be the last one. The vault copies every file into
//   Documents\Orba 2 Studio\Library Vault\<YYYY-MM-DD HH-mm>\<factory|user>\...
// writes manifest.json { created, files: [{ path, size, sha256 }] }, then re-reads and re-hashes
// every copied file to prove the copy is good.
// Safety: the Artiphon folders are only ever opened for reading (read streams, flag 'r').
// Nothing is written, renamed, touched or deleted there.
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const pad = n => String(n).padStart(2, '0');
const stamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
const norm = p => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '') + path.sep;
const insideOrSame = (a, b) => norm(a).startsWith(norm(b));

async function listFiles(root, errors) {
  const out = [];
  const walk = async (dir, rel) => {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { errors.push(`${rel || '.'}: could not list (${e.code || e.message})`); return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;   // never follow links / junctions out of the library
      const abs = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(abs, r);
      else if (e.isFile()) out.push({ abs, rel: r });
    }
  };
  await walk(root, '');
  return out;
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(file, { flags: 'r' })) { hash.update(chunk); size += chunk.length; }
  return { size, sha256: hash.digest('hex') };
}

async function copyAndHash(src, dst) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const tap = new Transform({ transform(chunk, _enc, cb) { hash.update(chunk); size += chunk.length; cb(null, chunk); } });
  await pipeline(fs.createReadStream(src, { flags: 'r' }), tap, fs.createWriteStream(dst, { flags: 'wx' }));
  return { size, sha256: hash.digest('hex') };
}

/**
 * Copy every file under the present sources into a new dated folder in destRoot and verify it.
 * @param sources  [{ kind: 'factory'|'user'|…, dir }]
 * @param destRoot  the Library Vault folder (must not overlap any source)
 * @param onProgress  ({ phase: 'copy'|'verify', done, total })
 * @returns { dir, files, bytes, verified, errors, errorCount, sources }
 */
async function createVault({ sources, destRoot, onProgress = () => {}, date = new Date(), retryDelayMs = 4000 }) {
  const errors = [];
  const present = [];
  for (const s of sources) {
    try { if ((await fsp.stat(s.dir)).isDirectory()) present.push(s); } catch { /* not on this PC */ }
  }
  if (!present.length) {
    return { dir: null, files: 0, bytes: 0, verified: false, errorCount: 1, sources: [],
      errors: [`No Artiphon library folder was found (looked in ${sources.map(s => s.dir).join(' and ')}).`] };
  }
  for (const s of present) {
    if (insideOrSame(destRoot, s.dir) || insideOrSame(s.dir, destRoot)) throw new Error('The vault folder overlaps the Artiphon library folder, so nothing was copied.');
  }

  let dir = path.join(destRoot, stamp(date));
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(destRoot, `${stamp(date)} (${i})`);
  await fsp.mkdir(dir, { recursive: true });

  const plan = [];
  for (const s of present) for (const f of await listFiles(s.dir, errors)) plan.push({ ...f, path: `${s.kind}/${f.rel}`, sourceDir: s.dir });

  // 1) copy, hashing the bytes as they are read from the library
  const total = plan.length;
  const files = [];
  const notCopied = [];   // [{ path, size, reason }] — listed in the manifest too, so it stays honest
  let bytes = 0, done = 0;
  const copyOne = async (f, idx) => {
    const dst = path.join(dir, ...f.path.split('/'));
    let st = null;
    try { st = await fsp.stat(f.abs); } catch { /* reported by the copy below */ }
    try {
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      const r = await copyAndHash(f.abs, dst);
      if (st) { try { await fsp.utimes(dst, st.atime, st.mtime); } catch { /* keep copy time */ } }
      files.push({ path: f.path, size: r.size, sha256: r.sha256, idx });
      bytes += r.size;
      return null;
    } catch (e) {
      // Remove the half-written copy (it is inside the new vault folder, never the library).
      try { await fsp.rm(dst, { force: true }); } catch { /* leave it; listed as not copied */ }
      // A file with a size but no bytes stored on disk is a OneDrive "online-only" placeholder:
      // Windows would not hand its contents over, so say that instead of a raw error code.
      const onlineOnly = !!st && st.size > 0 && st.blocks === 0;
      return { f, idx, size: st?.size ?? null, reason: onlineOnly ? 'online-only' : (e.code || e.message) };
    }
  };
  const fail = x => {
    notCopied.push({ path: x.f.path, size: x.size, reason: x.reason, source: x.f.sourceDir });
    errors.push(x.reason === 'online-only' ? `${x.f.path}: online-only in OneDrive (its contents are not on this PC)` : `${x.f.path}: ${x.reason}`);
  };
  onProgress({ phase: 'copy', done: 0, total });
  const retry = [];
  for (const [idx, f] of plan.entries()) {
    const x = await copyOne(f, idx);
    if (x) (x.reason === 'online-only' ? retry.push(x) : fail(x));
    onProgress({ phase: 'copy', done: ++done, total });
  }
  // Reading an online-only file asks OneDrive to download it, but the first read can fail while
  // that happens. Give OneDrive a moment, then try those files once more (still read-only).
  if (retry.length) {
    onProgress({ phase: 'retry', done: 0, total: retry.length });
    await new Promise(r => setTimeout(r, retryDelayMs));
    let rdone = 0;
    for (const x of retry) {
      const again = await copyOne(x.f, x.idx);
      if (again) fail(again);
      onProgress({ phase: 'retry', done: ++rdone, total: retry.length });
    }
  }
  files.sort((a, b) => a.idx - b.idx);
  for (const f of files) delete f.idx;
  const onlineOnly = notCopied.filter(n => n.reason === 'online-only');
  const manifest = {
    created: date.toISOString(), app: 'Orba 2 Studio',
    note: 'Copy of the Artiphon Orba library on this PC. Every file is listed with its size and SHA-256.',
    sources: present.map(s => ({ kind: s.kind, dir: s.dir })),
    fileCount: files.length, bytes, files,
    notCopied: notCopied.map(({ path: p, size, reason }) => ({ path: p, size, reason })),
  };
  const manifestFile = path.join(dir, 'manifest.json');
  await fsp.writeFile(manifestFile, JSON.stringify(manifest, null, 2));

  // 2) verify: read the manifest back from disk and re-hash every copied file
  const back = JSON.parse(await fsp.readFile(manifestFile, 'utf8'));
  let bad = 0, vdone = 0;
  onProgress({ phase: 'verify', done: 0, total: back.files.length });
  for (const f of back.files) {
    try {
      const r = await hashFile(path.join(dir, ...f.path.split('/')));
      if (r.size !== f.size || r.sha256 !== f.sha256) { bad++; errors.push(`${f.path}: the copy does not match the original`); }
    } catch (e) { bad++; errors.push(`${f.path}: could not re-read the copy (${e.code || e.message})`); }
    onProgress({ phase: 'verify', done: ++vdone, total: back.files.length });
  }
  const verified = bad === 0 && errors.length === 0 && back.files.length === total;
  await pruneEmptyDirs(dir);   // folders left empty by files that could not be copied
  const onlineDirs = [...new Set(onlineOnly.map(n => n.source))];
  const readme = [
    'Orba 2 Studio — Library Vault',
    `Made ${date.toString()}`,
    '',
    'A copy of the Artiphon Orba library folders on this PC:',
    ...present.map(s => `  ${s.kind}\\  <=  ${s.dir}`),
    '',
    `${files.length} files, ${bytes} bytes. manifest.json lists every file with its SHA-256.`,
    verified ? 'Checked: every copied file was read back and matched.'
      : `${files.length - bad} of ${total} files were copied and checked. ${errors.length} problem(s); manifest.json lists them under "notCopied".`,
    ...(onlineOnly.length ? [
      '',
      `${onlineOnly.length} file(s) are "online-only" in OneDrive, so their contents are not on this PC and were not copied:`,
      ...onlineDirs.map(d => `  ${d}`),
      'To include them: in File Explorer, right-click that Artiphon folder, choose "Always keep on this device",',
      'wait for OneDrive to finish downloading, then make a new Library Vault.',
    ] : []),
    '',
    'To restore, copy the folders back to where they came from (close Artiphon Connect first).',
    '',
  ].join('\r\n');
  try { await fsp.writeFile(path.join(dir, 'README.txt'), readme); } catch { /* optional */ }

  return {
    dir, files: files.length, bytes, total, verified, errors: errors.slice(0, 50), errorCount: errors.length,
    sources: present.map(s => s.kind), notCopied: notCopied.length, onlineOnly: onlineOnly.length, onlineOnlyDirs: onlineDirs,
  };
}

/** Remove empty folders under root (bottom-up). rmdir refuses non-empty folders, so nothing else goes. */
async function pruneEmptyDirs(root) {
  const walk = async d => {
    let ents = [];
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) if (e.isDirectory() && !e.isSymbolicLink()) await walk(path.join(d, e.name));
    if (d !== root) { try { await fsp.rmdir(d); } catch { /* not empty */ } }
  };
  await walk(root);
}

/** Earlier vaults, newest first (summary from each manifest). */
async function listVaults(destRoot, limit = 20) {
  let names = [];
  try { names = (await fsp.readdir(destRoot, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; }
  names.sort().reverse();
  const out = [];
  for (const name of names.slice(0, limit)) {
    const dir = path.join(destRoot, name);
    try {
      const m = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8'));
      out.push({ name, dir, created: m.created, files: m.fileCount ?? m.files?.length ?? 0, bytes: m.bytes ?? 0 });
    } catch { out.push({ name, dir, created: null, files: null, bytes: null }); }
  }
  return out;
}

/** Simulated (--mock) runs copy this small stand-in folder, never the user's real Artiphon folders. */
async function ensureMockSource(dir) {
  const lead = path.join(dir, 'Presets', 'Lead');
  await fsp.mkdir(lead, { recursive: true });
  const files = [
    [path.join(dir, 'README.txt'), 'Simulated Artiphon library for Orba 2 Studio --mock runs. Not real presets.\r\n'],
    [path.join(lead, 'Simulated Lead.txt'), 'Stand-in for a preset file.\r\n'],
  ];
  for (const [f, text] of files) { try { await fsp.writeFile(f, text, { flag: 'wx' }); } catch { /* already there */ } }
}

/**
 * IPC: 'vault:create' (progress via 'vault:progress'), 'vault:open', 'vault:list'.
 * isMainSender(e): only the main window may create a vault or make its folder.
 */
function register({ ipcMain, app, shell, mock = false, isMainSender = () => true }) {
  // Simulated (--mock) runs keep their vault in the throwaway userData folder.
  const vaultRoot = () => mock ? path.join(app.getPath('userData'), 'Library Vault') : path.join(app.getPath('documents'), 'Orba 2 Studio', 'Library Vault');
  const mockSourceDir = () => path.join(app.getPath('userData'), 'Simulated Artiphon library', 'Common');
  const sources = () => {
    if (mock) return [{ kind: 'factory', dir: mockSourceDir() }];
    const { ROOTS } = require('./library');
    const list = ROOTS.map(r => ({ kind: r.kind, dir: r.dir }));
    // Documents may be redirected (e.g. to OneDrive\Documents); include that folder too when it
    // differs (library.js normally lists it already).
    const docs = path.join(app.getPath('documents'), 'Artiphon', 'Common');
    if (!list.some(s => norm(s.dir) === norm(docs))) list.push({ kind: 'user', dir: docs });
    // One entry per folder. When two folders share a kind (the home and the redirected Documents
    // "user" folders), a missing one is dropped so the present one keeps the plain name; if both
    // are present, the Documents one is "user-documents".
    const seenDirs = new Set(), uniq = [];
    for (const s of list) {
      if (seenDirs.has(norm(s.dir))) continue;
      seenDirs.add(norm(s.dir));
      uniq.push({ ...s, present: fs.existsSync(s.dir) });
    }
    const kept = uniq.filter(s => s.present || !uniq.some(o => o !== s && o.kind === s.kind && o.present));
    const seenKinds = new Set(), out = [];
    for (const s of kept) {
      const base = String(s.kind || 'library').replace(/[^\w-]/g, '') || 'library';
      let kind = base;
      if (seenKinds.has(kind) && norm(s.dir) === norm(docs)) kind = `${base}-documents`;
      for (let i = 2; seenKinds.has(kind); i++) kind = `${base}-${i}`;
      seenKinds.add(kind);
      out.push({ kind, dir: s.dir });
    }
    return out;
  };
  let running = false;
  ipcMain.handle('vault:create', async e => {
    if (!isMainSender(e)) return { dir: null, files: 0, bytes: 0, verified: false, errorCount: 1, errors: ['Only the main window can make a Library Vault.'] };
    if (mock) { try { await ensureMockSource(mockSourceDir()); } catch { /* reported as not found */ } }
    if (running) return { dir: null, files: 0, bytes: 0, verified: false, errorCount: 1, errors: ['A Library Vault copy is already running.'] };
    running = true;
    let last = 0, lastPhase = '';
    const send = p => {
      const now = Date.now();
      if (p.phase === lastPhase && p.done !== p.total && p.done !== 0 && now - last < 100) return;
      last = now; lastPhase = p.phase;
      if (!e.sender.isDestroyed()) e.sender.send('vault:progress', p);
    };
    try {
      return await createVault({ sources: sources(), destRoot: vaultRoot(), onProgress: send });
    } catch (err) {
      return { dir: null, files: 0, bytes: 0, verified: false, errorCount: 1, errors: [err.message] };
    } finally { running = false; }
  });
  ipcMain.handle('vault:open', async e => {
    if (!isMainSender(e)) return { dir: null, error: 'not allowed from this window' };
    const root = vaultRoot();
    await fsp.mkdir(root, { recursive: true });
    const err = await shell.openPath(root);
    return { dir: root, error: err || null };
  });
  ipcMain.handle('vault:list', () => listVaults(vaultRoot()));
  return { vaultRoot, sources };
}

module.exports = { createVault, listVaults, register, stamp };
