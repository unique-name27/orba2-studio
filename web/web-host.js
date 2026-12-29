// Orba 2 Studio in a browser tab (docs/WEB.md). This file stands in for the desktop app's preload (src/main/preload.js):
// it sets window.host before app.js runs (both are module scripts; they run in document order), and it shows the
// start screen. host.flags() answers only once the user has picked on the start screen:
//   Connect my Orba          -> the real Orba over Web MIDI (asked for inside that click), play and control only;
//   Try it without an Orba   -> the simulated Orba (flags.mock); this page then never asks for MIDI or a microphone.
// ?demo in the address opens the simulated Orba at once. The real Orba is never reached from the address alone.
// Both ways run without file sessions (flags.web: app.js gives the device noFiles and the wire guard), and without
// the desktop's My sounds, Drum kit, backups, the Looper Remote and outside control (their host members are absent).
// Settings and app data are kept in this browser (localStorage and IndexedDB) for the real Orba, and in memory only
// for the simulated one. Saved files become downloads. Files dropped on the page are offered to Pads and Songs.

export const WEB_VERSION = '__ORBA_WEB_VERSION__';
export const SETTINGS_KEY = 'orba2-studio:settings';
export const BASELINE_KEY = 'orba2-studio:baseline';
export const LOCK_NAME = 'orba2-studio-orba';
export const DB_NAME = 'orba2-studio-web';
/** Keys a browser would act on (help, find, reload, caret browsing). The app may still use them (F5 = Note history). */
export const BROWSER_KEYS = new Set(['F1', 'F3', 'F5', 'Shift+F5', 'Ctrl+F5', 'Ctrl+KeyR', 'Ctrl+Shift+KeyR', 'F7']);
export const AUDIO_EXT = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|aif|aiff|webm)$/i;
export const MIDI_EXT = /\.(mid|midi)$/i;
export const MAX_DROP_AUDIO = 50 * 1024 * 1024;
export const MAX_DROP_MIDI = 2 * 1024 * 1024;
export const DROPPED_WHERE = 'Dropped on this page';
const AREA_RE = /^[\w-]+$/;
const NAME_RE = /^[\w.-]+$/;

/** The flags app.js reads (src/main/main.js builds them from the command line in the desktop app). */
export function webFlags(mode, { view = null, model = null } = {}) {
  const demo = mode === 'demo';
  return {
    web: true, mock: demo, mockLayout: demo ? 'single' : undefined, mockLatency: demo ? 2 : undefined,
    mockModel: demo && model === 'orba1' ? 'orba1' : null,   // ?demo=orba1: a simulated first Orba
    view, theme: null, screenshot: null, selftest: null, wait: 2500, real: false, width: null, height: null,
    allowDeviceWrite: false, allowSoundLoad: false,
  };
}
/** ?view=<screen id> opens that screen first (as --view does); ?demo opens the simulated Orba. */
export function readAddress(search = '') {
  const q = new URLSearchParams(String(search || ''));
  const v = q.get('view');
  return { demo: q.has('demo'), model: q.get('demo') === 'orba1' ? 'orba1' : null, view: v && /^[a-z][a-z-]{0,23}$/.test(v) ? v : null };
}
export function chordOf(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, e.code].join('+');
}
const okPath = (area, name) => AREA_RE.test(String(area)) && NAME_RE.test(String(name)) && !/^\.+$/.test(String(name));
const k = (area, name) => `${area}/${name}`;
const badPath = () => new Error('bad data path');

// ---- app data (userData/<area>/<name> in the desktop app) -------------------------------------------------------
/** In memory only: the simulated Orba's data, gone when the tab closes (as the desktop's throwaway folder). */
export function createMemoryData() {
  const map = new Map();
  return {
    async append(area, name, text) { if (!okPath(area, name)) throw badPath(); map.set(k(area, name), (map.get(k(area, name)) ?? '') + String(text)); return true; },
    async write(area, name, text) { if (!okPath(area, name)) throw badPath(); map.set(k(area, name), String(text)); return true; },
    async read(area, name) { return okPath(area, name) ? (map.get(k(area, name)) ?? null) : null; },
    async list(area) { if (!AREA_RE.test(String(area))) return []; const p = `${area}/`; return [...map.keys()].filter(x => x.startsWith(p)).map(x => x.slice(p.length)); },
    async remove(area, name) { return okPath(area, name) ? map.delete(k(area, name)) : false; },
  };
}

/** A value's appended text is kept in part records '<key>\u0000<n>' (n = 1, 2, ...) after its base record '<key>', so
 * an append (the capture journal, every second) writes only the new text. */
const PART = '\u0000';
export const PENDING_PREFIX = 'orba2-studio:pending:';

/**
 * Kept in this browser: every value in memory, mirrored to a backend (IndexedDB) a moment after each change. When the
 * page goes away (pagehide, when an IndexedDB write may not finish), every change the backend has not confirmed yet is
 * also written at once to storage (localStorage), one item per record under PENDING_PREFIX, and later changes go there
 * too; the next start puts them into the backend before anything is read.
 * backend: { loadAll() -> [[recordKey, value]], save(puts: [[recordKey, value]], dels: [recordKey]) }.
 */
export function createPersistentData({ backend, storage, flushMs = 200, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id), onError = () => {} }) {
  const values = new Map();   // key -> the whole text (what read() answers)
  const parts = new Map();    // key -> the numbers of its part records, ascending
  const open = new Map();     // key -> its part record still in the queue (an append adds to it)
  let queue = new Map();      // recordKey -> { v } | { del: true }, not handed to the backend yet
  const inflight = new Set(); // queues handed to the backend and not confirmed yet, oldest first
  let unloading = false, timer = null, saving = Promise.resolve(), stashN = 0;
  const stashBase = Date.now() * 1000;
  const partKey = (key, n) => `${key}${PART}${n}`;
  const put = (rk, v) => { queue.delete(rk); queue.set(rk, { v }); return rk; };
  const del = rk => { queue.delete(rk); queue.set(rk, { del: true }); return rk; };
  const stash = (rk, o) => {
    try { storage.setItem(`${PENDING_PREFIX}${stashBase + (++stashN)}`, JSON.stringify(o.del ? { k: rk, del: true } : { k: rk, v: o.v })); }
    catch (e) { onError(e); }   // too big for storage: this one record is lost, the others are kept
  };
  const stashed = () => {
    const out = [];
    try { for (let i = 0; i < storage.length; i++) { const sk = storage.key(i); if (sk && sk.startsWith(PENDING_PREFIX)) out.push(sk); } } catch (e) { onError(e); }
    return out.sort((a, b) => Number(a.slice(PENDING_PREFIX.length)) - Number(b.slice(PENDING_PREFIX.length)));
  };
  const ready = (async () => {
    const records = new Map();
    try { for (const [rk, v] of (await backend.loadAll()) || []) records.set(String(rk), String(v)); } catch (e) { onError(e); }
    // What a closing page could not hand over goes in first, in the order it was written (a later one wins).
    const sks = stashed();
    const replay = new Map();
    for (const sk of sks) {
      let o = null;
      try { o = JSON.parse(storage.getItem(sk)); } catch { o = null; }
      if (!o || typeof o.k !== 'string') continue;
      replay.delete(o.k);
      replay.set(o.k, o.del ? { del: true } : { v: String(o.v ?? '') });
    }
    for (const [rk, o] of replay) { if (o.del) records.delete(rk); else records.set(rk, o.v); }
    if (sks.length) {
      try {
        await backend.save([...replay].filter(([, o]) => !o.del).map(([rk, o]) => [rk, o.v]), [...replay].filter(([, o]) => o.del).map(([rk]) => rk));
        for (const sk of sks) storage.removeItem(sk);
      } catch (e) { onError(e); }   // kept in storage for the next start
    }
    const bases = new Map(), got = new Map();
    for (const [rk, v] of records) {
      const i = rk.indexOf(PART);
      if (i < 0) { bases.set(rk, v); continue; }
      const key = rk.slice(0, i), n = Number(rk.slice(i + 1));
      if (!Number.isInteger(n) || n < 1) continue;
      if (!got.has(key)) got.set(key, []);
      got.get(key).push([n, v]);
    }
    for (const key of new Set([...bases.keys(), ...got.keys()])) {
      const list = (got.get(key) || []).sort((a, b) => a[0] - b[0]);
      values.set(key, (bases.get(key) ?? '') + list.map(x => x[1]).join(''));
      // A value kept in parts is put back together once per start, so its parts do not pile up visit after visit.
      if (list.length) { for (const [n] of list) del(partKey(key, n)); put(key, values.get(key)); }
    }
    if (queue.size) flushNow();
  })();
  function flushNow() {
    clearTimer(timer); timer = null;
    if (!queue.size) return saving;
    const batch = queue;
    queue = new Map();
    open.clear();
    inflight.add(batch);
    const puts = [...batch].filter(([, o]) => !o.del).map(([rk, o]) => [rk, o.v]);
    const dels = [...batch].filter(([, o]) => o.del).map(([rk]) => rk);
    saving = saving.then(() => backend.save(puts, dels)).then(() => { inflight.delete(batch); }, e => {
      onError(e);
      inflight.delete(batch);
      for (const [rk, o] of batch) if (!queue.has(rk)) queue.set(rk, o);   // tried again with the next change; a newer change wins
    });
    return saving;
  }
  function changed(...rks) {
    if (unloading) { for (const rk of rks) if (queue.has(rk)) stash(rk, queue.get(rk)); return; }
    if (!timer) timer = setTimer(() => { timer = null; flushNow(); }, flushMs);
  }
  function dropParts(key) {
    const gone = (parts.get(key) || []).map(n => del(partKey(key, n)));
    parts.delete(key);
    open.delete(key);
    return gone;
  }
  return {
    ready,
    /** pagehide: every change not confirmed by the backend goes to storage now (synchronously); later ones go there too. */
    unload() {
      unloading = true;
      for (const batch of inflight) for (const [rk, o] of batch) stash(rk, o);
      for (const [rk, o] of queue) stash(rk, o);
    },
    /** pageshow after a pagehide that did not end the page. */
    resume() { unloading = false; },
    flush: () => flushNow(),
    async append(area, name, text) {
      if (!okPath(area, name)) throw badPath();
      await ready;
      const key = k(area, name), t = String(text);
      values.set(key, (values.get(key) ?? '') + t);
      let rk = open.get(key);
      if (rk && queue.has(rk) && !queue.get(rk).del) queue.get(rk).v += t;
      else {
        const ns = parts.get(key) || [];
        const n = (ns.length ? ns[ns.length - 1] : 0) + 1;
        ns.push(n);
        parts.set(key, ns);
        rk = put(partKey(key, n), t);
        open.set(key, rk);
      }
      changed(rk);
      return true;
    },
    async write(area, name, text) {
      if (!okPath(area, name)) throw badPath();
      await ready;
      const key = k(area, name);
      values.set(key, String(text));
      changed(...dropParts(key), put(key, String(text)));
      return true;
    },
    async read(area, name) { if (!okPath(area, name)) return null; await ready; return values.get(k(area, name)) ?? null; },
    async list(area) { if (!AREA_RE.test(String(area))) return []; await ready; const p = `${area}/`; return [...values.keys()].filter(x => x.startsWith(p)).map(x => x.slice(p.length)); },
    async remove(area, name) {
      if (!okPath(area, name)) return false;
      await ready;
      const key = k(area, name);
      if (!values.has(key)) return false;
      values.delete(key);
      changed(...dropParts(key), del(key));
      return true;
    },
  };
}

/** Storage that lives as long as the page (a browser that keeps nothing for this site, and the tests). */
export function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: i => [...m.keys()][i] ?? null,
    getItem: key => (m.has(key) ? m.get(key) : null),
    setItem: (key, v) => { m.set(key, String(v)); },
    removeItem: key => { m.delete(key); },
  };
}
/** The site's localStorage, or null when the browser keeps nothing for this site (reading it then throws). */
export function siteStorage(win) {
  try {
    const st = win.localStorage;
    st.setItem('orba2-studio:test', '1');
    st.removeItem('orba2-studio:test');
    return st;
  } catch { return null; }
}

/** The IndexedDB backend for createPersistentData: one object store of key -> text. */
export function idbBackend(idb, name = DB_NAME) {
  let dbp = null;
  const open = () => (dbp ||= new Promise((resolve, reject) => {
    const r = idb.open(name, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('data')) r.result.createObjectStore('data'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('This browser did not open its storage.'));
    r.onblocked = () => reject(new Error('The storage is open in another tab.'));
  }));
  const done = tx => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error || new Error('Saving in this browser did not work.')); });
  return {
    async loadAll() {
      const db = await open();
      const tx = db.transaction('data', 'readonly');
      const st = tx.objectStore('data');
      const [keys, vals] = await Promise.all([st.getAllKeys(), st.getAll()].map(q => new Promise((res, rej) => { q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); })));
      return keys.map((key, i) => [String(key), vals[i]]);
    },
    async save(puts, dels) {
      const db = await open();
      const tx = db.transaction('data', 'readwrite');
      const st = tx.objectStore('data');
      for (const [key, v] of puts) st.put(v, key);
      for (const key of dels) st.delete(key);
      await done(tx);
    },
  };
}

// ---- files dropped on the page (stand in for the desktop's folder lists) --------------------------------------
/** Files dropped on the page, for Pads (audio) and Songs (MIDI). Kept for this visit only. */
export function createDropped({ maxAudio = MAX_DROP_AUDIO, maxMidi = MAX_DROP_MIDI, now = () => Date.now() } = {}) {
  const items = [];
  let seq = 0;
  return {
    /** files: File-like { name, size, arrayBuffer() }. -> { audio, midi, skipped: [name] } */
    add(files) {
      const res = { audio: 0, midi: 0, skipped: [] };
      for (const f of Array.from(files || [])) {
        const name = String(f?.name || '');
        const kind = MIDI_EXT.test(name) ? 'midi' : AUDIO_EXT.test(name) ? 'audio' : null;
        if (!kind || !(f.size > 0) || f.size > (kind === 'midi' ? maxMidi : maxAudio) || typeof f.arrayBuffer !== 'function') { res.skipped.push(name || 'a file'); continue; }
        items.push({ token: `drop-${++seq}`, kind, name, ext: (name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase(), size: f.size, at: now(), file: f });
        res[kind]++;
      }
      return res;
    },
    count: kind => items.filter(i => i.kind === kind).length,
    list(kind) {
      return { files: items.filter(i => i.kind === kind).map(i => ({ token: i.token, name: i.name, ext: i.ext, where: DROPPED_WHERE, size: i.size, mtimeMs: i.at, seconds: null })), truncated: false };
    },
    async open(token, kind) {
      const i = items.find(x => x.token === token && x.kind === kind);
      if (!i) return null;
      return { name: i.name, size: i.size, bytes: new Uint8Array(await i.file.arrayBuffer()) };
    },
  };
}

// ---- downloads (the desktop app saves into Documents\Orba 2 Studio) ----------------------------------------------
const b64ToBytes = t => Uint8Array.from(atob(String(t)), c => c.charCodeAt(0));
const toBytes = (data, encoding) => {
  if (encoding === 'base64') return b64ToBytes(data);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return Uint8Array.from(data ?? []);
};
export const safeFileName = name => {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return base && !/^\.+$/.test(base) ? base : '';
};
/** A browser download (the page's own link click). -> the words for where it went: 'Downloads/<name>'. */
export function downloader(doc, win) {
  return (name, bytes) => {
    const url = win.URL.createObjectURL(new win.Blob([bytes], { type: 'application/octet-stream' }));
    const a = doc.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    doc.body.append(a); a.click(); a.remove();
    win.setTimeout(() => win.URL.revokeObjectURL(url), 60_000);
    return `Downloads/${name}`;
  };
}

// One press may save two files (a Note history recording: its WAV and its MIDI file). A browser lets a page start one
// download per press and holds or blocks a second one, so files asked for together go out as one zip file.
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** files: [{ name, bytes }] -> a zip file (stored, not compressed; UTF-8 names). */
export function zipStore(files, when = new Date()) {
  const enc = new TextEncoder();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = f.bytes, crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]]
      .forEach(([o, v, n]) => (n === 4 ? lh.setUint32(o, v, true) : lh.setUint16(o, v, true)));
    const ch = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4],
      [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]]
      .forEach(([o, v, n]) => (n === 4 ? ch.setUint32(o, v, true) : ch.setUint16(o, v, true)));
    locals.push(new Uint8Array(lh.buffer), name, data);
    centrals.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = centrals.reduce((n, a) => n + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cdSize, 4], [16, offset, 4], [20, 0, 2]]
    .forEach(([o, v, n]) => (n === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true)));
  const all = [...locals, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of all) { out.set(a, at); at += a.length; }
  return out;
}
/**
 * download(name, bytes) -> where, made to take the files asked for in the same moment as one download: one file goes
 * out as it is, two or more as '<first file's name>.zip'. -> (name, bytes) => Promise<where>
 */
export function batchDownloads(download, { setTimer = (f, ms) => setTimeout(f, ms), when = () => new Date() } = {}) {
  let batch = null;
  const finish = b => {
    try {
      if (b.length === 1) { b[0].resolve(download(b[0].name, b[0].bytes)); return; }
      const taken = new Set();
      const files = b.map(f => {
        let n = f.name;
        for (let i = 2; taken.has(n); i++) n = f.name.replace(/(\.[^.]*)?$/, ` (${i})$1`);
        taken.add(n);
        return { name: n, bytes: f.bytes };
      });
      const where = download(`${b[0].name.replace(/\.[^.]*$/, '')}.zip`, zipStore(files, when()));
      for (const f of b) f.resolve(where);
    } catch (e) { for (const f of b) f.reject(e); }
  };
  return (name, bytes) => new Promise((resolve, reject) => {
    if (!batch) { const b = (batch = []); setTimer(() => { batch = null; finish(b); }, 0); }
    batch.push({ name, bytes, resolve, reject });
  });
}

// ---- timers that keep time in a background tab -----------------------------------------------------------------
/**
 * A browser slows timers in a hidden tab to once a second (later once a minute), which breaks a song or the
 * arpeggiator playing on the Orba. A worker's timers are not slowed, so these run there; the callback runs here.
 * -> { setTimeout, clearTimeout, setInterval, clearInterval }, or null when no worker can start.
 */
export function workerTimers(win, url) {
  let w;
  try { w = new win.Worker(url); } catch { return null; }
  const fns = new Map();
  let seq = 0;
  w.onmessage = e => { const id = e.data; const f = fns.get(id); if (!f) return; if (!f.every) fns.delete(id); try { f.fn(); } catch (err) { win.console.error(err); } };
  const set = every => (fn, ms) => { const id = ++seq; fns.set(id, { fn, every }); w.postMessage({ op: 'set', id, ms: Math.max(0, Number(ms) || 0), every }); return id; };
  const clear = id => { if (fns.delete(id)) w.postMessage({ op: 'clear', id }); };
  return { setTimeout: set(false), clearTimeout: clear, setInterval: set(true), clearInterval: clear };
}

// ---- the host object -------------------------------------------------------------------------------------------
const validBaseline = b => !!b && typeof b === 'object' && !Array.isArray(b) && !!b.state && typeof b.state === 'object';

/**
 * window.host for the web version. Its members are the same in both modes; the mode (and so where settings and data
 * are kept) is known once flags() has answered. Members the web version must not have are absent (not stubs):
 * transferState and connectCheck (so a sound transfer refuses before it starts, soundtransfer.js), backup, sounds
 * writes, reveal/openFolder, the bridge (onAction: outside control, the Looper Remote, hotkeys, vault).
 * deps: { chooseMode() -> Promise<'real'|'demo'>, storage, memoryStorage, persistentData(), dropped, download,
 *         timers, view }
 */
export function createWebHost({ chooseMode, storage, persistentData, dropped, download, timers = null, view = null, model = null }) {
  let mode = null;
  const demo = () => mode === 'demo';
  let memSettings = {};
  let pdata = null;
  const mem = createMemoryData();
  const data = () => (demo() ? mem : (pdata ||= persistentData()));
  const save = (name, data, encoding) => {
    const safe = safeFileName(name);
    if (!safe) throw new Error('bad file name');
    return download(safe, toBytes(data, encoding));   // a string, or a promise of one (batchDownloads)
  };
  const host = {
    async flags() { mode = await chooseMode(); return webFlags(mode, { view, model }); },
    version: async () => WEB_VERSION,
    async getSettings() {
      if (demo()) return { ...memSettings };
      try { const v = JSON.parse(storage.getItem(SETTINGS_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
    },
    // Synchronous underneath, so the save app.js makes while the page closes (beforeunload) lands.
    async setSettings(obj) {
      const v = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
      if (demo()) { memSettings = JSON.parse(JSON.stringify(v)); return true; }
      storage.setItem(SETTINGS_KEY, JSON.stringify(v));
      return true;
    },
    // The browser's own zoom (Ctrl and + or -) does what the desktop's Screen size does; a page cannot set it.
    setZoom: async () => false,
    scanLibrary: async () => ({ roots: [], presets: [], songs: [] }),
    readPreset: async () => null,
    readSong: async () => null,
    // The safety baseline (device.js): taken at the first connect in this browser, then kept, never replaced.
    async getBaseline() {
      if (demo()) return null;
      const text = storage.getItem(BASELINE_KEY);
      if (text == null) return null;
      let obj = null, why = 'not a baseline';
      try { obj = JSON.parse(text); } catch (e) { why = e.message; }
      if (validBaseline(obj)) return obj;
      const movedTo = `${BASELINE_KEY}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      try { storage.setItem(movedTo, text); } catch { /* full: dropped */ }
      storage.removeItem(BASELINE_KEY);
      return { corrupt: true, movedTo, error: why };
    },
    async saveBaseline(obj) {
      if (!validBaseline(obj)) throw new Error('not a baseline');
      if (demo()) return obj;
      const text = storage.getItem(BASELINE_KEY);
      if (text != null) {
        let saved = null;
        try { saved = JSON.parse(text); } catch { saved = null; }
        if (!validBaseline(saved)) throw new Error('the saved baseline cannot be read; it was not replaced');
        return saved;
      }
      storage.setItem(BASELINE_KEY, JSON.stringify(obj));
      return obj;
    },
    appendJournal: async () => true,
    data: {
      append: (area, name, text) => data().append(area, name, text),
      write: (area, name, text) => data().write(area, name, text),
      read: (area, name) => data().read(area, name),
      list: area => data().list(area),
      remove: (area, name) => data().remove(area, name),
    },
    // Saving becomes a download; there is no folder to show afterwards.
    async saveFile({ defaultName, data: d, encoding } = {}) { return save(defaultName || 'untitled', d, encoding); },
    async saveAuto({ name, data: d, encoding } = {}) { return save(name, d, encoding); },
    // Pads: the only folder is the files dropped on the page.
    async listAudio(key) { return key === 'dropped' ? dropped.list('audio') : { files: [], truncated: false }; },
    async openListedAudio(token) { return (await dropped.open(token, 'audio')) || { refused: { code: 'gone', text: 'That file is no longer here. Drop it on the page again.' } }; },
    pads: {
      listFactory: async () => ({ files: [], missing: true }),
      readFactory: async () => null,
    },
    songs: {
      scan: async () => ({ songs: [], truncated: false }),
      async listMidi(key) { return key === 'dropped' ? dropped.list('midi') : { files: [], truncated: false }; },
      async openMidi(token) { return (await dropped.open(token, 'midi')) || { refused: 'That file is no longer here. Drop it on the page again.' }; },
    },
    sounds: { list: async () => [] },
    keepAwake: async () => false,
    setBusy: async () => false,
    closeReady: async () => false,
    timers,
    /** 'real' or 'demo' once chosen (null before): for the page's own words. */
    get webMode() { return mode; },
  };
  return host;
}

// ---- the start screen and the page wiring ----------------------------------------------------------------------
const START_WORDS = Object.freeze({
  noMidi: 'This browser cannot talk to the Orba. Open this page in Chrome or Edge on a computer. You can still try the app without an Orba.',
  insecure: 'This page is not on a secure address (https), so the browser does not let it talk to the Orba.',
  asking: 'Your browser asks whether this page may use your MIDI devices. Press Allow.',
  denied: 'The browser did not let this page use MIDI. Click the small icon at the left of the address bar, set MIDI devices to Allow, then press Connect my Orba again.',
  otherTab: 'Orba 2 Studio is already open in another tab or window. Use that one, or close it, then press Connect my Orba again.',
  failed: 'The browser could not open MIDI: ',
  keepsNothing: 'This browser does not let this page keep anything, so your settings last only until you close this tab.',
});
export { START_WORDS };

function el(doc, tag, props = {}, ...kids) {
  const e = doc.createElement(tag);
  for (const [key, v] of Object.entries(props)) {
    if (key === 'class') e.className = v;
    else if (key === 'text') e.textContent = v;
    else e.setAttribute(key, v);
  }
  e.append(...kids.filter(Boolean));
  return e;
}

/**
 * The start screen: one step, one big button in a fixed place. -> Promise<'real'|'demo'>. Real is answered only after
 * the browser allowed MIDI (with SysEx) inside the click, and after this tab took the one-tab lock.
 */
export function startScreen(win, { midiAvailable, takeLock, keepsNothing = false }) {
  const doc = win.document;
  return new Promise(resolve => {
    const msg = el(doc, 'p', { class: 'ws-msg', role: 'status', 'aria-live': 'polite' });
    const main = el(doc, 'button', { type: 'button', class: 'btn primary big ws-main', text: 'Connect my Orba' });
    const demoBtn = el(doc, 'button', { type: 'button', class: 'btn ws-demo', text: 'Try it without an Orba' });
    const box = el(doc, 'div', { class: 'ws-box' },
      el(doc, 'h1', { class: 'ws-title', id: 'wsTitle', text: 'Orba 2 Studio' }),
      el(doc, 'p', { class: 'ws-lead', text: 'Play and control your Orba 2 from this page.' }),
      el(doc, 'p', { text: 'Plug your Orba 2 into this computer with its USB cable and turn it on.' }),
      el(doc, 'p', { class: 'ws-note', text: 'The first Orba works too: after this step, press Connect an Orba 1 at the bottom of the window.' }),
      el(doc, 'p', { text: 'Close the Orba 2 Studio desktop app and Artiphon Connect first: only one program can use the Orba at a time.' }),
      keepsNothing ? el(doc, 'p', { class: 'ws-note', text: START_WORDS.keepsNothing }) : null,
      msg, main, demoBtn,
      el(doc, 'p', { class: 'ws-note', text: 'This page plays and controls your Orba. It never reads or changes the files on it: adding your own sounds and drum kits is in the desktop app.' }));
    const screen = el(doc, 'div', { id: 'webStart', class: 'ws', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wsTitle' }, box);
    doc.body.append(screen);
    let busy = false;
    const say = t => { msg.textContent = t; };
    const done = mode => { screen.remove(); resolve(mode); };
    const why = midiAvailable();
    if (why) {
      say(why === 'insecure' ? START_WORDS.insecure : START_WORDS.noMidi);
      main.textContent = 'Try it without an Orba';
      demoBtn.remove();
      main.addEventListener('click', () => done('demo'));
      main.focus();
      return;
    }
    demoBtn.addEventListener('click', () => { if (!busy) done('demo'); });
    main.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try {
        say(START_WORDS.asking);
        try { await win.navigator.requestMIDIAccess({ sysex: true }); }
        catch (e) {
          say(e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? START_WORDS.denied : START_WORDS.failed + (e?.message || String(e)));
          return;
        }
        // The lock is taken only now, so a tab that went on to the demo after a refused MIDI request never holds it.
        if (!(await takeLock())) { say(START_WORDS.otherTab); return; }
        done('real');
      } finally { busy = false; }
    });
    main.focus();
  });
}

/** One tab at a time talks to the Orba: a Web Lock held for the life of the page. -> () => Promise<boolean> */
export function tabLock(win) {
  let held = null;
  return async () => {
    if (held) return true;
    const locks = win.navigator.locks;
    if (!locks?.request) return true;   // an older browser: no lock to take
    return new Promise(resolve => {
      locks.request(LOCK_NAME, { ifAvailable: true }, lock => {
        if (!lock) { resolve(false); return undefined; }
        held = lock;
        resolve(true);
        return new Promise(() => {});   // kept until the page goes away
      }).catch(() => resolve(false));
    });
  };
}

/** The simulated Orba never reaches a real device or a microphone (as permissions.js refuses them to --mock runs). */
export function sealDemo(win) {
  const no = what => () => Promise.reject(Object.assign(new Error(`The demo does not use ${what}.`), { name: 'NotAllowedError' }));
  const fix = (obj, name, value) => { try { Object.defineProperty(obj, name, { value, writable: false, configurable: false }); } catch { /* already fixed */ } };
  fix(win.navigator, 'requestMIDIAccess', no('MIDI devices'));
  if (win.navigator.mediaDevices) {
    fix(win.navigator.mediaDevices, 'getUserMedia', no('a microphone'));
    fix(win.navigator.mediaDevices, 'enumerateDevices', () => Promise.resolve([]));
  }
}

/** Wire the page: keys, dropped files, the back/forward cache, the start screen; set window.host. -> the host. */
export function installWebHost(win) {
  const doc = win.document;
  const address = readAddress(win.location.search);
  // Browser keys (F5 reload, F1 help, F3 find, Ctrl+R) do nothing here, from the first moment; the app still sees them.
  win.addEventListener('keydown', e => { if (BROWSER_KEYS.has(chordOf(e))) e.preventDefault(); }, true);
  // A file dropped anywhere is offered to the app instead of replacing the page.
  const dropped = createDropped();
  let started = false;
  win.addEventListener('dragover', e => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = started ? 'copy' : 'none'; });
  win.addEventListener('drop', e => {
    e.preventDefault();
    if (!started || !e.dataTransfer?.files?.length) return;
    const got = dropped.add(e.dataTransfer.files);
    doc.dispatchEvent(new win.CustomEvent('orba:dropped', { detail: got }));
  });
  // A page the browser kept in its back/forward cache would come back with its MIDI and audio gone: start it again.
  win.addEventListener('pageshow', e => { if (e.persisted) win.location.reload(); });
  let pdata = null;
  // A browser that keeps nothing for this site throws on localStorage: then everything lives as long as the tab.
  const kept = siteStorage(win);
  const storage = kept || memoryStorage();
  const persistentData = () => (pdata ||= kept && win.indexedDB
    ? createPersistentData({ backend: idbBackend(win.indexedDB), storage, onError: e => win.console.error('[web data]', e) })
    : createMemoryData());
  // Registered before app.js's own pagehide handlers, so their last writes are kept too.
  win.addEventListener('pagehide', () => pdata?.unload?.());
  win.addEventListener('pageshow', e => { if (e.persisted) pdata?.resume?.(); });
  const midiAvailable = () => (!win.isSecureContext ? 'insecure' : typeof win.navigator.requestMIDIAccess !== 'function' ? 'missing' : null);
  const chooseMode = async () => {
    const mode = address.demo ? 'demo' : await startScreen(win, { midiAvailable, takeLock: tabLock(win), keepsNothing: !kept });
    if (mode === 'demo') sealDemo(win);
    started = true;
    return mode;
  };
  const host = createWebHost({
    chooseMode, storage, persistentData, dropped, download: batchDownloads(downloader(doc, win)),
    timers: workerTimers(win, new URL('./web-timers.js', import.meta.url)), view: address.view, model: address.model,
  });
  win.host = host;
  return host;
}

if (typeof window !== 'undefined' && window.document && !window.__orbaWebManual) installWebHost(window);
