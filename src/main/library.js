// Read-only access to the local Artiphon content library (factory + user folders).
// Nothing here ever writes into the Artiphon folders or to the device.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOTS = [
  { kind: 'factory', dir: path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Documents', 'Artiphon', 'Common') },
  { kind: 'user', dir: path.join(os.homedir(), 'Documents', 'Artiphon', 'Common') },
];
// Documents may be redirected (e.g. to OneDrive\Documents), where Artiphon Connect then kept the
// user's own presets. Add that folder after the others (earlier roots still win for images and
// files of the same name), once.
const sameDir = (a, b) => path.resolve(a).toLowerCase().replace(/[\\/]+$/, '') === path.resolve(b).toLowerCase().replace(/[\\/]+$/, '');
try {
  const { app } = require('electron');
  const docsLib = app?.getPath ? path.join(app.getPath('documents'), 'Artiphon', 'Common') : null;
  if (docsLib && !ROOTS.some(r => sameDir(r.dir, docsLib))) ROOTS.push({ kind: 'user', dir: docsLib });
} catch { /* not running inside Electron (tests) or no Documents folder */ }
const PART_FOLDERS = { drum: 'Drum', bass: 'Bass', chord: 'Chord', lead: 'Lead' };
const NAME_RE = /^(.*)_([0-9a-f]{32})\.(artipreset|artisong|png)$/i;

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENT[e] ?? m;
});
function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:.-]+)="([^"]*)"/g)) out[m[1]] = unescape(m[2]);
  return out;
}
function firstTag(xml, name) {
  const m = new RegExp(`<${name}\\b[^>]*>`, 's').exec(xml);
  return m ? attrs(m[0]) : null;
}
function allTags(xml, name) {
  return [...xml.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gs'))].map(m => attrs(m[0]));
}

let imageIndex = new Map();

function indexImages() {
  imageIndex = new Map();
  for (const r of ROOTS) {
    const dir = path.join(r.dir, 'Images');
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) if (/\.png$/i.test(f) && !imageIndex.has(f.toLowerCase())) imageIndex.set(f.toLowerCase(), path.join(dir, f));
  }
}

function resolveImage(name) {
  if (!imageIndex.size) indexImages();
  if (!/^[\w .()'&!,+-]+\.png$/i.test(name)) return null;
  return imageIndex.get(name.toLowerCase()) || null;
}

function parsePreset(file, part, rootKind) {
  const xml = fs.readFileSync(file, 'utf8');
  const pe = firstTag(xml, 'PresetEntry') || {};
  const cover = firstTag(xml, 'CoverArt');
  const tuning = firstTag(xml, 'TuningEntry');
  const sampleSet = /<SampleSet\b/.test(xml);
  const kit = /<KitPatch\b/.test(xml);
  const base = path.basename(file);
  const m = NAME_RE.exec(base);
  return {
    id: base,
    fileName: base,
    part,
    source: rootKind,
    name: pe.name || (m ? m[1] : base),
    description: pe.description || '',
    tags: (pe.tagList || '').split(/[\s,]+/).filter(Boolean).map(t => t.replace(/^#/, '').toLowerCase()),
    artist: pe.artist || cover?.artist || '',
    factory: pe.factory === '1',
    mode: pe.mode || '',
    cover: cover?.coverImageRef || null,
    usesSamples: sampleSet,
    isKit: kit,
    tuning: tuning ? { key: tuning.key, scale: tuning.name, type: tuning.type } : null,
  };
}

function parseSong(file, rootKind) {
  const xml = fs.readFileSync(file, 'utf8');
  const se = firstTag(xml, 'SongEntry') || {};
  const tuning = firstTag(xml, 'TuningEntry');
  const modes = [...xml.matchAll(/<Mode\b[^>]*>[\s\S]*?<\/Mode>/g)].map(mm => {
    const mode = attrs(/<Mode\b[^>]*>/.exec(mm[0])[0]);
    const loop = firstTag(mm[0], 'LoopData') || {};
    const ref = firstTag(mm[0], 'PresetRef') || {};
    return { part: mode.name, quantize: Number(mode.quantizationMode || 0), bars: Number(loop.nBars || 0), hasLoop: Number(loop.writeIndex || 0) > 0, preset: ref.fileName || null, presetName: ref.name || null };
  });
  const base = path.basename(file);
  const m = NAME_RE.exec(base);
  return {
    id: base, fileName: base, source: rootKind,
    name: se.name || (m ? m[1] : base),
    description: se.description || '',
    tempo: Number(se.tempo || 0) || null,
    tags: (se.tagList || '').split(/[\s,]+/).filter(Boolean).map(t => t.replace(/^#/, '').toLowerCase()),
    artist: se.artist || '',
    key: tuning?.key || null, scale: tuning?.name || null,
    parts: modes,
  };
}

function scan() {
  indexImages();
  const presets = [];
  const songs = [];
  const roots = [];
  for (const r of ROOTS) {
    if (!fs.existsSync(r.dir)) {
      // A missing folder is not listed when another folder of the same kind is there
      // (the home "user" folder when the presets live in the redirected Documents one).
      if (!ROOTS.some(o => o !== r && o.kind === r.kind && fs.existsSync(o.dir))) roots.push({ ...r, present: false });
      continue;
    }
    roots.push({ ...r, present: true });
    for (const [part, folder] of Object.entries(PART_FOLDERS)) {
      const dir = path.join(r.dir, 'Presets', folder);
      let files = [];
      try { files = fs.readdirSync(dir); } catch { continue; }
      for (const f of files) {
        if (!/\.artipreset$/i.test(f)) continue;
        try { presets.push(parsePreset(path.join(dir, f), part, r.kind)); } catch (e) { /* skip unreadable */ }
      }
    }
    let sfiles = [];
    try { sfiles = fs.readdirSync(path.join(r.dir, 'Songs')); } catch { /* none */ }
    for (const f of sfiles) {
      if (!/\.artisong$/i.test(f)) continue;
      try { songs.push(parseSong(path.join(r.dir, 'Songs', f), r.kind)); } catch (e) { /* skip */ }
    }
  }
  return { roots, presets, songs };
}

function findFile(sub, fileName) {
  if (!/^[\w .()'&!,+-]+\.(artipreset|artisong)$/i.test(fileName)) return null;
  for (const r of ROOTS) {
    const p = path.join(r.dir, sub, fileName);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function readPreset(part, fileName) {
  const p = findFile(path.join('Presets', PART_FOLDERS[part] || ''), fileName);
  return p ? fs.readFileSync(p, 'utf8') : null;
}
function readSong(fileName) {
  const p = findFile('Songs', fileName);
  return p ? fs.readFileSync(p, 'utf8') : null;
}
/**
 * The exact bytes of a library preset (no text decoding), for byte comparisons with the device copy.
 * Read-only; only files directly in <root>\Presets\<Part>\ of the Artiphon roots (factory first).
 */
function readPresetBytes(part, fileName) {
  if (!Object.hasOwn(PART_FOLDERS, part)) return null;
  const p = findFile(path.join('Presets', PART_FOLDERS[part]), String(fileName ?? ''));
  if (!p) return null;
  const root = ROOTS.find(r => path.dirname(p).toLowerCase() === path.join(r.dir, 'Presets', PART_FOLDERS[part]).toLowerCase());
  if (!root) return null;
  return { path: p, root: root.kind, bytes: fs.readFileSync(p) };
}

/**
 * The exact bytes of one user sample WAV, <user root>\SamplePools\User\<pool>\<file>, for installing a
 * user-sample preset on the Orba (spec §3.4). Read-only; only the user roots (Connect keeps user pools
 * there, never in the factory root); only names of the form Connect writes: pool "<Stem>_<32hex>",
 * file "<Stem><k>_<32hex>.wav" (§3.2). Returns null when not found.
 */
const POOL_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}$/;
const SAMPLE_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}\.wav$/;
function readUserSampleBytes(pool, fileName) {
  pool = String(pool ?? ''); fileName = String(fileName ?? '');
  if (!POOL_RE.test(pool) || !SAMPLE_RE.test(fileName)) return null;
  for (const r of ROOTS) {
    if (r.kind !== 'user') continue;
    const dir = path.join(r.dir, 'SamplePools', 'User', pool);
    const p = path.join(dir, fileName);
    if (path.dirname(p) !== dir || !fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > 64 * 1024 * 1024) continue;
    return { path: p, root: r.kind, bytes: fs.readFileSync(p) };
  }
  return null;
}

module.exports = { scan, resolveImage, readPreset, readSong, readPresetBytes, readUserSampleBytes, ROOTS };
