// Orba 2 Studio — the Add sound screen's file list (main process; redesign spec §5.5).
// listAudio reads one folder the user pressed (Sounds to add, Downloads, Documents, Music, Desktop)
// and the folders one level under it, and returns the sound files in them. It only reads: it never
// writes, renames or deletes anything, and it never follows a link or junction. It is capped (folders,
// entries per folder, files, time), so a huge Downloads folder cannot hold the window. The full paths
// it returns stay in the main process: main.js hands the page an opaque token per file, never a path.
// Nothing here logs a name or a path.
// No electron import, so node tests run it on a temp folder (test/audiofind.test.mjs).
'use strict';
const fsp = require('node:fs/promises');
const path = require('node:path');

const MB = 1024 * 1024;
// Folders never looked into: hidden ones (.git, $RECYCLE.BIN), and big trees that hold no sounds of the user's.
const SKIP = /^[.$]|^(node_modules|AppData|Artiphon)$/i;
const HEADER_BYTES = 4096;            // a WAV's length is read from its first 4 KB only
const MAX_WAV_SECONDS = 600;          // the engine refuses a longer WAV (MAX_WAV_SECONDS in the engine)
const LIMITS = Object.freeze({ wav: 64 * MB, other: 16 * MB, min: 1024 });   // the engine's MAX_FILE_BYTES / MAX_PACKED_BYTES

/**
 * The length in seconds a WAV's header gives, read from at most its first 4 KB: the data bytes that are
 * really in the file (the header's count, at most what the file holds) over the byte rate in 'fmt '.
 * The same sum as the engine's wavSeconds, so a file listed as over 10 minutes is one the engine refuses.
 * null when it is not a RIFF/WAVE file, the chunks are not in the first 4 KB, or anything fails.
 */
async function wavHeaderSeconds(full, { fs = fsp } = {}) {
  let fh;
  try {
    fh = await fs.open(full, 'r');
    const st = await fh.stat();
    const buf = Buffer.alloc(Math.min(HEADER_BYTES, st.size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const b = buf.subarray(0, bytesRead);
    if (b.length < 12 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return null;
    let byteRate = 0;
    for (let o = 12; o + 8 <= b.length;) {
      const id = b.toString('latin1', o, o + 4), size = b.readUInt32LE(o + 4);
      if (id === 'fmt ' && o + 20 <= b.length) byteRate = b.readUInt32LE(o + 16);
      if (id === 'data') {
        const dataBytes = Math.max(0, Math.min(size, st.size - o - 8));
        return byteRate > 0 ? Math.round((dataBytes / byteRate) * 1000) / 1000 : null;
      }
      o += 8 + size + (size & 1);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

/** 'file', 'dir' or null (a link, a junction, anything else). A reparse point that is not a link
 *  (a OneDrive placeholder where Windows shows it as one) is asked about once more with lstat, which
 *  tells real links and junctions apart; neither is ever followed. */
async function kindOf(e, full, fs) {
  if (e.isFile()) return 'file';
  if (e.isDirectory()) return 'dir';
  if (!e.isSymbolicLink()) return null;
  const st = await fs.lstat(full).catch(() => null);
  if (!st || st.isSymbolicLink()) return null;
  return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : null;
}

/**
 * The sound files in root.dir and the folders up to `depth` levels under it.
 * root: { dir, label }; exts: lower-case extensions without the dot (soundstore.AUDIO_EXTS).
 * -> { files: [{ full, name, ext, where, size, mtimeMs, seconds }], skippedBig, truncated }
 *  - where: root.label and the folders under it, joined with ' › ' (e.g. 'Documents › orba');
 *  - files under 1 KB are left out; a WAV over 64 MB, another file over 16 MB, or a WAV whose header
 *    says over 10 minutes is left out and counted in skippedBig;
 *  - seconds: from the WAV header (null for other files, and for a file that is only in the cloud:
 *    reading it would download it, so it is not opened here);
 *  - truncated: a cap was reached (folders, entries in one folder, files, or the time budget), so there
 *    may be more files than these.
 * Never throws for a folder or file it cannot read: that one is left out.
 */
async function listAudio(root, exts, {
  depth = 1, maxEntriesPerDir = 3000, maxDirs = 40, maxFiles = 400, budgetMs = 1500, clock = Date.now,
  limits = LIMITS, fs = fsp,
} = {}) {
  const lim = { ...LIMITS, ...limits };
  const t0 = clock(), seen = new Set(), files = [];
  let skippedBig = 0, truncated = false, dirs = 0;
  const outOfTime = () => clock() - t0 > budgetMs;
  const queue = [{ dir: String(root?.dir ?? ''), rel: '', level: 0 }];
  if (!queue[0].dir) return { files, skippedBig, truncated };
  while (queue.length && files.length < maxFiles) {
    if (++dirs > maxDirs || outOfTime()) { truncated = true; break; }
    const { dir, rel, level } = queue.shift();
    let dh;
    try { dh = await fs.opendir(dir); } catch { continue; }
    let k = 0;
    try {
      for await (const e of dh) {                        // for-await closes dh; never close() it again (ERR_DIR_CLOSED)
        if (++k > maxEntriesPerDir || files.length >= maxFiles || outOfTime()) { truncated = true; break; }
        const full = path.join(dir, e.name);
        const kind = await kindOf(e, full, fs);
        if (kind === 'dir') {
          if (level < depth && !SKIP.test(e.name)) queue.push({ dir: full, rel: rel ? `${rel} › ${e.name}` : e.name, level: level + 1 });
          continue;
        }
        if (kind !== 'file' || e.name.startsWith('.')) continue;   // links and junctions are never followed; ._x.wav is Mac litter
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (!exts.includes(ext)) continue;
        const key = full.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const st = await fs.lstat(full).catch(() => null);
        if (!st || !st.isFile() || st.size < lim.min) continue;
        if (st.size > (ext === 'wav' ? lim.wav : lim.other)) { skippedBig++; continue; }
        // Only in the cloud (OneDrive "online-only"): nothing is stored here yet (no blocks), and reading it would download it.
        const cloudOnly = typeof st.blocks === 'number' && st.blocks === 0;
        const seconds = ext === 'wav' && !cloudOnly ? await wavHeaderSeconds(full, { fs }) : null;
        if (seconds != null && seconds > MAX_WAV_SECONDS) { skippedBig++; continue; }
        files.push({
          full, name: path.basename(e.name, path.extname(e.name)), ext,
          where: [root.label, rel].filter(Boolean).join(' › '),
          size: st.size, mtimeMs: st.mtimeMs, seconds,
        });
      }
    } catch { /* a folder that stops reading part way: what was read is kept */ }
  }
  if (queue.length && files.length >= maxFiles) truncated = true;
  return { files, skippedBig, truncated };
}

module.exports = { listAudio, wavHeaderSeconds, SKIP, LIMITS, MAX_WAV_SECONDS };
