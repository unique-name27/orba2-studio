// Pads: the factory drum samples on this PC, read-only. Only files directly in
// <factory root>\SamplePools\<pool>\<folder>\*.wav are listed or read (C:\Users\Public\Documents\Artiphon\Common
// on a normal PC): nothing here writes, and nothing else on the PC can be named through it. The page gets
// names (pool, folder, file), never a path.
const path = require('node:path');
const fs = require('node:fs');

const POOL_RE = /^[A-Za-z0-9][\w -]{0,60}$/;
const FILE_RE = /^[A-Za-z0-9][\w .()-]{0,120}\.wav$/i;
const MAX_BYTES = 8 * 1024 * 1024;   // a factory drum sample is under 300 KB
const MAX_FILES = 400;

const lstat = p => { try { return fs.lstatSync(p); } catch { return null; } };
const dirs = p => { try { return fs.readdirSync(p).filter(n => POOL_RE.test(n) && lstat(path.join(p, n))?.isDirectory()); } catch { return []; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** root: the factory library root (library.ROOTS' factory dir). */
function createPadSamples({ root }) {
  const pools = path.join(String(root || ''), 'SamplePools');
  return {
    /** -> { files: [{ pool, sub, file, size }], missing } (missing: no factory library on this PC). */
    list() {
      if (!root || !lstat(pools)?.isDirectory()) return { files: [], missing: true };
      const files = [];
      for (const pool of dirs(pools).sort()) {
        for (const sub of dirs(path.join(pools, pool)).sort()) {
          let names = [];
          try { names = fs.readdirSync(path.join(pools, pool, sub)); } catch { continue; }
          for (const file of names.filter(n => FILE_RE.test(n)).sort()) {
            const st = lstat(path.join(pools, pool, sub, file));
            if (!st?.isFile() || st.size > MAX_BYTES) continue;
            files.push({ pool, sub, file, size: st.size });
            if (files.length >= MAX_FILES) return { files, missing: false };
          }
        }
      }
      return { files, missing: false };
    },
    /** One sample's bytes (Uint8Array), or null when it is not there (or the names are not of this form). */
    read(pool, sub, file) {
      pool = String(pool ?? ''); sub = String(sub ?? ''); file = String(file ?? '');
      if (!root || !POOL_RE.test(pool) || !POOL_RE.test(sub) || !FILE_RE.test(file)) return null;
      const dir = path.join(pools, pool, sub), p = path.join(dir, file);
      if (!same(path.dirname(p), dir)) return null;
      const st = lstat(p);
      if (!st?.isFile() || st.size > MAX_BYTES) return null;   // lstat: a link is never followed
      try {
        const real = fs.realpathSync(p);
        if (!same(path.dirname(real), fs.realpathSync(dir))) return null;
        return new Uint8Array(fs.readFileSync(real));
      } catch { return null; }
    },
  };
}

module.exports = { createPadSamples, POOL_RE, FILE_RE, MAX_BYTES };
