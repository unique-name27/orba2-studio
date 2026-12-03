// Read-only backup of the Orba's own files (docs/SOUND-TRANSFER-SPEC.md §4 rung R7, §5.2):
// recursive ListDirectory + OpenForRead/pull/Close of every file under /Presets, /Songs, /Stems and
// the root, optionally /SamplePools, into a store with a SHA-256 manifest. Resumable: a run picks
// up the newest unfinished backup (unless resume is false: --backup-new) and skips files already
// stored with a matching hash whose fresh listing CRC and attr are unchanged.
//
// Why read-only by construction: R7 is the gate BEFORE any write (§4), so it must not be able to
// write. backupDevice refuses a session that is not readOnly, and a read-only FileSession cannot
// even encode OpenForWrite, DeleteFile, CreateDirectory or ProcessRx (files.js).
import { checkDir, checkFile, joinPath, crc16arc } from './files.js';

export const BACKUP_FORMAT = 'orba2-studio-device-backup/1';
export const BACKUP_ROOTS = Object.freeze(['/Presets', '/Songs', '/Stems']);   // the small, critical part (§5.2)
const SAMPLE_ROOT = '/SamplePools';
const MAX_DEPTH = 8;
const UNVERIFIED_CRC = 0x4040;   // what 1.0.8 listed for files Connect wrote (spec §2.9): not a content CRC

export async function sha256Hex(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SHA-256 is not available (crypto.subtle)');
  const d = new Uint8Array(await subtle.digest('SHA-256', bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes)));
  return Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
}

// Device names use only 0-9 A-Z a-z ! @ # $ % ^ & ( ) - _ . (files.js refuses the rest), all legal on
// Windows. Still escape what Windows treats specially (reserved device names, trailing dots) with
// '~' + hex; '~' is outside the device's allowed set, so an escaped name can never collide.
const WIN_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const toHexName = s => '~' + Array.from(new TextEncoder().encode(s), b => b.toString(16).padStart(2, '0')).join('');
export function diskSegment(name) {
  if (WIN_RESERVED.test(name) || /\.$/.test(name)) return toHexName(name);
  return name;
}
/** Device path -> path inside the backup folder ('files/…', forward slashes). */
export function diskPath(devPath) {
  const segs = devPath === '/' ? [] : devPath.slice(1).split('/');
  return ['files', ...segs.map(diskSegment)].join('/');
}

function newManifest(id, includeSamples, startedAt) {
  return {
    format: BACKUP_FORMAT, id, startedAt, updatedAt: startedAt, complete: false, completedAt: null,
    includeSamples, roots: [...BACKUP_ROOTS, ...(includeSamples ? [SAMPLE_ROOT] : []), '/'],
    files: {}, dirs: {}, skipped: [], outOfScope: [], spotChecks: [], runs: [],
  };
}

/** In-memory store with the same interface as the main-process one (tests, dry runs). */
export class MemoryBackupStore {
  constructor() { this.backups = new Map(); this.n = 0; }
  async begin({ resume = true } = {}) {
    const ids = [...this.backups.keys()].sort();
    const last = ids.length ? this.backups.get(ids.at(-1)) : null;
    const m = last?.manifest ? JSON.parse(last.manifest) : null;
    if (resume && m && m.complete === false) return { id: ids.at(-1), manifest: m };
    const id = `2026-01-01T00-00-00-${String(++this.n).padStart(3, '0')}Z`;
    this.backups.set(id, { files: new Map(), manifest: null });
    return { id, manifest: null };
  }
  async stat(id, rel) {
    const f = this.backups.get(id)?.files.get(rel);
    return f ? { exists: true, size: f.length, sha256: await sha256Hex(f) } : { exists: false };
  }
  async put(id, rel, bytes) {
    const b = this.backups.get(id);
    if (!b) throw new Error('unknown backup');
    if (b.manifest && JSON.parse(b.manifest).complete) throw new Error('a complete backup is never changed');
    const copy = Uint8Array.from(bytes);
    b.files.set(rel, copy);
    return { size: copy.length, sha256: await sha256Hex(copy) };
  }
  async putManifest(id, text) { this.backups.get(id).manifest = text; return true; }
}

/**
 * Back the device up. Stops at the first error (spec §4 universal stop); the manifest stays
 * "complete: false" so the next run resumes. Returns a summary for the self-test log.
 * opts: { includeSamples, maxFiles (stop cleanly after N new reads), resume, log }
 */
export async function backupDevice(session, store, { includeSamples = false, maxFiles = Infinity, resume = true, log = () => {}, now = () => new Date() } = {}) {
  if (!session || session.readOnly !== true) throw new Error('refused: the backup needs a read-only FileSession (spec §4 R7)');
  const startedAt = now().toISOString();
  const begun = await store.begin({ resume });
  const prior = begun.manifest;
  const m = prior && prior.format === BACKUP_FORMAT && prior.complete === false ? prior : newManifest(begun.id, includeSamples, startedAt);
  if (prior && m === prior && !!prior.includeSamples !== includeSamples) {
    m.includeSamples = m.includeSamples || includeSamples;
    m.roots = [...BACKUP_ROOTS, ...(m.includeSamples ? [SAMPLE_ROOT] : []), '/'];
  }
  const id = begun.id;
  const run = { startedAt, endedAt: null, read: 0, reused: 0, bytes: 0, ms: 0, stoppedBy: null };
  m.runs.push(run);
  const t0 = Date.now();
  const save = async () => { m.updatedAt = now().toISOString(); await store.putManifest(id, JSON.stringify(m, null, 1)); };
  const skippedSeen = new Set(m.skipped.map(s => s.path));
  const skip = (path, reason) => { if (!skippedSeen.has(path)) { skippedSeen.add(path); m.skipped.push({ path, reason }); } };
  class StopEarly extends Error {}

  /** Store what was read and record it in the manifest, with the listing entry it was read under. */
  async function keep(devPath, bytes, entry) {
    const rel = diskPath(devPath);
    const sha256 = await sha256Hex(bytes);
    const put = await store.put(id, rel, bytes);
    if (put.size !== bytes.length || put.sha256 !== sha256) throw new Error(`the stored copy of ${devPath} does not match what was read`);
    const crc16 = crc16arc(bytes);
    m.files[devPath] = { rel, size: bytes.length, sha256, crc16, listingCrc: entry.crc, listingAttr: entry.attr, listingCrcMatches: entry.crc === crc16, at: now().toISOString() };
  }

  async function backupFile(dir, entry) {
    let devPath;
    try { devPath = checkFile(dir, entry.name); } catch (e) { skip(joinPath(dir, entry.name), e.message); return; }
    const known = m.files[devPath];
    // Reuse a stored copy only if the fresh listing still shows the CRC (and attr) it was read under:
    // otherwise the file changed on the Orba since then. 0x4040 means "unverified" (spec §2.9), so it
    // proves nothing about the content and such a file is always read again.
    const sameListing = known && known.listingCrc === entry.crc && entry.crc !== UNVERIFIED_CRC
      && (known.listingAttr === undefined || known.listingAttr === entry.attr);
    if (sameListing) {
      const st = await store.stat(id, diskPath(devPath));
      if (st?.exists && st.sha256 === known.sha256 && st.size === known.size) { run.reused++; return; }
    }
    if (run.read >= maxFiles) throw new StopEarly(`maxFiles ${maxFiles} reached`);
    const bytes = await session.readFile(dir, entry.name);
    await keep(devPath, bytes, entry);
    run.read++; run.bytes += bytes.length;
    if (run.read % 10 === 0) { await save(); log(`backup: ${run.read} files read, ${run.bytes} bytes`); }
  }

  async function walk(path, depth) {
    const entries = await session.listDirectory(path);
    m.dirs[path] = entries.map(({ name, dir, attr, crc }) => ({ name, dir, attr, crc }));
    for (const e of entries) {
      if (e.name === '.' || e.name === '..') continue;
      if (e.dir) {
        let child;
        try { child = checkDir(joinPath(path, e.name)); } catch (err) { skip(joinPath(path, e.name), err.message); continue; }
        if (depth + 1 > MAX_DEPTH) { skip(child, `deeper than ${MAX_DEPTH} levels`); continue; }
        await walk(child, depth + 1);
      } else await backupFile(path, e);
    }
  }

  try {
    for (const root of m.roots.filter(r => r !== '/')) await walk(root, 1);
    // '/' last, as in rung R4 (Connect never lists it explicitly): root files only.
    const top = await session.listDirectory('/');
    m.dirs['/'] = top.map(({ name, dir, attr, crc }) => ({ name, dir, attr, crc }));
    for (const e of top) {
      if (e.name === '.' || e.name === '..') continue;
      if (e.dir) {
        const p = joinPath('/', e.name);
        if (!m.roots.includes(p) && !m.outOfScope.includes(p)) m.outOfScope.push(p);
      } else await backupFile('/', e);
    }
    if (!m.includeSamples && !m.outOfScope.includes(SAMPLE_ROOT) && top.some(e => e.dir && e.name === 'SamplePools')) m.outOfScope.push(SAMPLE_ROOT);
    // Spot re-reads (R7 pass): the first and the last file, read again and hashed.
    const paths = Object.keys(m.files).sort();
    for (const p of [...new Set([paths[0], paths.at(-1)])].filter(Boolean)) {
      const cut = p.lastIndexOf('/');
      const dir = cut === 0 ? '/' : p.slice(0, cut), name = p.slice(cut + 1);
      const again = await session.readFile(dir, name);
      const sha256 = await sha256Hex(again);
      const check = { path: p, at: now().toISOString(), equal: sha256 === m.files[p].sha256 };
      m.spotChecks.push(check);
      if (!check.equal) {
        // The file changed on the Orba after it was stored (its listing CRC did not show it), or a read
        // is not reproducible. Store this read instead and fail this run: the next run's spot re-read
        // must then match it (R7 pass), so a changed file cannot keep the backup from ever completing.
        const listed = (m.dirs[dir] || []).find(e => e.name === name) || { crc: m.files[p].listingCrc, attr: m.files[p].listingAttr };
        await keep(p, again, listed);
        check.replaced = true;
        throw new Error(`spot re-read of ${p} differs from the stored copy; the new read was stored, run the backup again to check it`);
      }
    }
    m.complete = true;
    m.completedAt = now().toISOString();
  } catch (e) {
    run.stoppedBy = e.message;
    if (!(e instanceof StopEarly)) {
      run.endedAt = now().toISOString(); run.ms = Date.now() - t0;
      await save().catch(() => {});
      e.backupId = id;
      throw e;
    }
  }
  run.endedAt = now().toISOString(); run.ms = Date.now() - t0;
  await save();
  const totalBytes = Object.values(m.files).reduce((a, f) => a + f.size, 0);
  return {
    id, complete: m.complete, files: Object.keys(m.files).length, totalBytes,
    read: run.read, reused: run.reused, bytesThisRun: run.bytes, ms: run.ms,
    kBps: run.ms ? Math.round(run.bytes / run.ms * 10) / 10 : null,
    stoppedBy: run.stoppedBy, skipped: m.skipped, outOfScope: m.outOfScope, spotChecks: m.spotChecks,
    listingCrcMismatches: Object.entries(m.files).filter(([, f]) => !f.listingCrcMatches).map(([p, f]) => ({ path: p, listingCrc: f.listingCrc, crc16: f.crc16 })),
  };
}
