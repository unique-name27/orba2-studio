// Sound library engine: the browsable model behind the Sounds screen and the , / . keys.
// It merges the local Artiphon library (store.library, loaded async by the main process) with
// the stock Orba 2 preset list. Only presets that are on a stock Orba 2 (or confirmed for this
// unit) can be loaded; everything goes through ctx.device.selectPreset.
// It also holds the browser's view state (part tab, search, filters, page, selection) so that
// keys, the Looper Remote, the pipe and the CLI can drive the Sounds screen through actions.
import stock from '../../core/vendor/stock-library.json' with { type: 'json' };
import { PART_KEYS, PART_NAMES } from '../../core/registers.js';
import { padTable, rootOf } from '../../core/scales.js';
import { NOT_ON_ORBA, NOT_LISTED, LIST_TO_CHECK as LIST_TO_CHECK_DESKTOP, deviceReason, mineRowFor } from '../soundsgrid.js';

export const PAGE_SIZE = 12;
export const TAB_PARTS = ['drum', 'bass', 'chord', 'lead'];          // Orba pad order ([A] + pad 1-4)
const RECENTS_MAX = 30;
const TOP_TAGS = 10;
const AUDITION_MS = 2000;

// The words live with the grid's other reasons (soundsgrid.js, SPEC 3.4).
export { NOT_ON_ORBA };

/** Lowercase, letters and digits only: "Orba + Chill" -> "orbachill". */
export const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const words = s => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const stemOf = f => String(f || '').replace(/_[0-9a-f]{32}\.\w+$/i, '').replace(/\.\w+$/, '');
/**
 * What a load says, from the name the Orba reported before (nameBefore) and after it (got): { ok, text }.
 * The name read back is the only sign the Orba loaded it (feedback 2026-12-08: a sound that was not on the
 * Orba loaded silence). A name that did not change, or that went blank, is not a load. A sound known only
 * from a listing (source 'orba') may be named otherwise in its file: any new name counts for it.
 * again: this app loaded this same file into this part last, so an unchanged name is that sound still. A sound only
 * on the Orba whose name did not change is not known to be another sound (it may be the one playing already).
 */
export function loadWords(e, part, nameBefore, got, { again = false, web = false } = {}) {
  const P = PART_NAMES[part] || 'the part';
  // The web version cannot list the Orba's files (docs/WEB.md): the desktop app can.
  const LIST_TO_CHECK = web ? 'The desktop app can list what is on your Orba.' : LIST_TO_CHECK_DESKTOP;
  const g = norm(got), b = norm(nameBefore);
  const named = !!g && ((e?._keys || []).includes(g) || g === norm(e?.stem));
  if (named || (!g && !b) || (e?.source === 'orba' && g && g !== b) || (again && g && g === b)) return { ok: true, text: `Loaded ${e.name} into ${P}.` };
  if (!g) return { ok: false, text: `${e.name} may not have loaded: your Orba now reports no ${P} sound. ${LIST_TO_CHECK}` };
  if (g === b && e?.source === 'orba') return { ok: false, text: `${P} still reports “${got}”. If that is not ${e.name}, it did not load. ${LIST_TO_CHECK}` };
  if (g === b) return { ok: false, text: `${e.name} did not load: ${P} still reports “${got}”. ${LIST_TO_CHECK}` };
  return { ok: false, text: `Asked the Orba to load ${e.name} into ${P}; it now reports “${got}”.` };
}
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

// ---- gesture cheat sheet (the .artipreset format is only partly known) ----------------------
const CC_GESTURES = {
  1: { gesture: 'Tilt', how: 'tilt the Orba' },
  74: { gesture: 'Radiate', how: 'slide a held finger out from the center' },
  112: { gesture: 'Spin', how: 'turn the Orba flat, like a dial' },
  113: { gesture: 'Move', how: 'move the Orba through the air' },
  2: { gesture: 'Shake', how: 'shake the Orba' },
};
const GESTURE_ORDER = ['Tap', 'Press', 'Vibrato', 'Radiate', 'Tilt', 'Spin', 'Move', 'Shake', 'Bump'];
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  try {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  } catch { return m; }
  return ENT[e] ?? m;
});
function xmlAttrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = unescapeXml(m[2]);
  return out;
}
const tagsNamed = (xml, name) => [...xml.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))].map(m => xmlAttrs(m[0]));

/** Turn preset XML into a short plain-language cheat sheet. Never throws. */
export function parseGestures(xml) {
  const out = { available: false, items: [], tuning: '', kit: false };
  if (typeof xml !== 'string' || !xml.includes('<')) return out;
  try {
    const seen = new Map();
    const put = (gesture, how, when = '') => {
      if (!seen.has(gesture)) seen.set(gesture, { gesture, how, when });
    };
    const when = a => (a.triggerRule === 'Always' ? 'any time' : a.triggerRule === 'Source' ? 'while you hold a pad' : '');
    for (const a of tagsNamed(xml, 'SeekerEntry')) {
      const type = a.seekerType || '';
      if (/^note$/i.test(type)) {
        const src = a.eventSource || '';
        if (/modifier/i.test(src)) put('Tap', 'tap a pad to play a chord; harder is louder');
        else if (/shake/i.test(src)) put('Shake', 'shake the Orba to play a sound');
        else if (/secondary/i.test(src)) put('Bump', 'knock the Orba (not confirmed)');
        else put('Tap', 'tap a pad; harder is louder');
      } else if (/^controller$/i.test(type)) {
        const c = String(a.controller ?? '').trim();
        if (/^pitch\s*bend$/i.test(c)) {
          const lo = Number(a.outMin), hi = Number(a.outMax);
          const span = Number.isFinite(lo) && Number.isFinite(hi) ? Math.max(Math.abs(hi - 8192), Math.abs(8192 - lo)) : NaN;
          put('Vibrato', span <= 400 ? 'rock a held finger side to side for a gentle wobble' : 'rock a held finger side to side to bend the pitch', when(a));
        } else if (/^(after\s*touch|channel\s*pressure)$/i.test(c)) {
          put('Press', 'press harder after you tap', when(a));
        } else if (CC_GESTURES[Number(c)] && /^\d+$/.test(c)) {
          const g = CC_GESTURES[Number(c)];
          put(g.gesture, g.how, when(a));
        } else if (c) {
          put(`Control ${c}`, `sends MIDI control ${c} (which gesture is not known)`, when(a));
        }
      }
    }
    const order = g => { const i = GESTURE_ORDER.indexOf(g); return i < 0 ? 99 : i; };
    out.items = [...seen.values()].sort((x, y) => order(x.gesture) - order(y.gesture));
    const t = tagsNamed(xml, 'TuningEntry')[0];
    if (t) {
      out.kit = /percussion/i.test(t.type || '');
      out.tuning = out.kit ? 'Drum kit: each pad plays its own drum.' : [t.key, t.name].filter(Boolean).join(' ');
    }
    out.available = out.items.length > 0 || !!out.tuning;
  } catch (e) {
    console.warn('gesture parse', e);
  }
  return out;
}

// ---- search --------------------------------------------------------------------------------
/** Score a preset against a query: every token must prefix-match a word in some field.
 *  Weights: name > tags > description > artist. 0 = no match. */
export function scoreMatch(p, query) {
  const tokens = words(query);
  if (!tokens.length) return 1;
  const fields = [
    [8, p._w.name],
    [4, p._w.tags],
    [2, p._w.desc],
    [1, p._w.artist],
  ];
  let total = 0;
  for (const t of tokens) {
    let best = 0;
    for (const [w, ws] of fields) if (w > best && ws.some(x => x.startsWith(t))) best = w;
    if (!best) return 0;
    total += best;
  }
  const q = norm(query);
  if (q && norm(p.name).startsWith(q)) total += 6;
  return total;
}

export default {
  id: 'library',
  async install(ctx) {
    const { store, device, actions, ui } = ctx;
    const S = () => store.get().settings || {};
    const st = () => store.get().device?.state || {};
    const control = s => s.device.status === 'ready' && s.device.mode === 'control';
    // No preset select while an Add sound job runs (send, load or check), not even between its steps
    // when the Orba is in control for a moment. The Add sound screen's own stock-Bass and put-back
    // presses wait for its job to be idle first.
    // loadNext: a new sound's load is next after its send (the send's job is idle for a moment meanwhile).
    const addSoundIdle = s => { const p = s.addSound?.job?.phase; return (!p || p === 'idle') && !s.addSound?.loadNext; };
    const canSelect = s => control(s) && addSoundIdle(s);
    const activeKey = () => PART_KEYS[st().activePart ?? 0] || 'lead';

    // ---- model ------------------------------------------------------------------------------
    const stockByFile = new Map();
    for (const part of TAB_PARTS) for (const p of stock.presets?.[part] || []) stockByFile.set(p.filename, { ...p, part });

    let entries = [];                 // all presets, sorted by name within part
    let byFile = new Map();
    let byPart = { drum: [], bass: [], chord: [], lead: [] };
    let topTagsByPart = { drum: [], bass: [], chord: [], lead: [] };
    let libSeen = null;
    // The name the Orba reported after loading a sound that is only on the Orba (its settings file may name it
    // otherwise than its file does): file -> name, so its Loaded badge shows. Kept until the app closes.
    const orbaNames = new Map();

    const rebuild = lib => {
      const out = new Map();
      // An Orba 1 (docs/ORBA1.md) has its own short list: the sounds the app can apply to it (ctx.orba1Sounds). The
      // Orba 2's library, stock list and listed files do not apply to it.
      const one = device.model === 'orba1';
      if (one) {
        for (const part of TAB_PARTS) for (const s of ctx.orba1Sounds?.list(part) || []) {
          out.set(s.id, {
            fileName: s.id, part, name: s.name, stockName: s.key !== s.name ? s.key : '', description: '', tags: [], artist: '',
            cover: null, usesSamples: false, isKit: part === 'drum', tuning: null, source: 'stock', inLibrary: false, stock: true, orba1Key: s.key,
          });
        }
      }
      for (const p of one ? [] : lib?.presets || []) {
        if (!p?.fileName || !TAB_PARTS.includes(p.part) || out.has(p.fileName)) continue;
        const s = stockByFile.get(p.fileName);
        out.set(p.fileName, {
          fileName: p.fileName, part: p.part, name: p.name || stemOf(p.fileName),
          stockName: s && s.name !== p.name ? s.name : '',
          description: p.description || '', tags: Array.isArray(p.tags) ? p.tags : [], artist: p.artist || '',
          cover: p.cover || null, usesSamples: !!p.usesSamples, isKit: !!p.isKit, tuning: p.tuning || null,
          source: p.source || 'factory', inLibrary: true, stock: !!s,
        });
      }
      for (const [fileName, s] of one ? [] : stockByFile) {
        if (out.has(fileName)) continue;
        out.set(fileName, {
          fileName, part: s.part, name: s.name || stemOf(fileName), stockName: '', description: '', tags: [], artist: '',
          cover: null, usesSamples: false, isKit: s.part === 'drum', tuning: null, source: 'stock', inLibrary: false, stock: true,
        });
      }
      // The sounds a listing found on the Orba that neither this PC's library nor the stock list has (the user's own,
      // made elsewhere): by the name in their file name, loadable like any other sound on the Orba.
      for (const [fileName, part] of one ? [] : ctx.orbaListed || []) {
        if (out.has(fileName) || !TAB_PARTS.includes(part)) continue;
        out.set(fileName, {
          fileName, part, name: orbaNames.get(fileName) || stemOf(fileName), stockName: '', description: '', tags: [], artist: '',
          cover: null, usesSamples: false, isKit: part === 'drum', tuning: null, source: 'orba', inLibrary: false, stock: false,
        });
      }
      entries = [...out.values()];
      for (const e of entries) {
        e.stem = e.orba1Key || stemOf(e.fileName);
        e._w = { name: [...words(e.name), ...words(e.stockName)], tags: e.tags.flatMap(words), desc: words(e.description), artist: words(e.artist) };
        e._keys = [norm(e.name), norm(e.stockName)].filter(Boolean);
      }
      entries.sort(byName);
      byFile = new Map(entries.map(e => [e.fileName, e]));
      byPart = { drum: [], bass: [], chord: [], lead: [] };
      for (const e of entries) byPart[e.part].push(e);
      topTagsByPart = {};
      for (const part of TAB_PARTS) {
        const n = new Map();
        for (const e of byPart[part]) for (const t of e.tags) n.set(t, (n.get(t) || 0) + 1);
        topTagsByPart[part] = [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, TOP_TAGS).map(([t]) => t);
      }
    };

    // The same set the device checks before every preset select (stock list + confirmed files),
    // so Load is never offered for a file the device would refuse.
    const isOnOrba = f => (device.model === 'orba1' ? !!ctx.orba1Sounds?.ids.has(f) : ctx.allowedFiles ? ctx.allowedFiles.has(f) : ctx.stockFiles.has(f));
    const isFavorite = f => (S().favorites || []).includes(f);

    /** The file the device currently has in `part`, matched by the reported PresetEntry name. */
    const loadedFile = part => {
      const n = norm(st()[`${part}Name`]);
      if (!n) return null;
      const list = byPart[part] || [];
      let hits = list.filter(e => e._keys.includes(n));
      if (!hits.length) hits = list.filter(e => norm(e.stem) === n);
      if (!hits.length) return null;
      const told = device.loadedFiles?.[part];
      return (hits.find(e => e.fileName === told) || hits.find(e => isOnOrba(e.fileName)) || hits[0]).fileName;
    };

    // Why a sound cannot load: before a listing, a library sound off the stock list is only not checked yet.
    const whyNotOf = e => (isOnOrba(e.fileName) ? '' : !ctx.orbaListed && !e.stock ? NOT_LISTED : NOT_ON_ORBA);
    const decorate = e => e && ({
      ...e, onOrba: isOnOrba(e.fileName), favorite: isFavorite(e.fileName), loaded: loadedFile(e.part) === e.fileName,
      canLoad: isOnOrba(e.fileName), whyNot: whyNotOf(e),
    });

    /** list({part, query, tag, onlyOnOrba, onlyFavorites}) -> decorated presets, best first. */
    function list({ part = null, query = '', tag = null, onlyOnOrba = false, onlyFavorites = false } = {}) {
      const favs = new Set(S().favorites || []);
      let src = part ? (byPart[part] || []) : entries;
      if (onlyOnOrba) src = src.filter(e => isOnOrba(e.fileName));
      if (onlyFavorites) src = src.filter(e => favs.has(e.fileName));
      if (tag) src = src.filter(e => e.tags.includes(tag));
      if (words(query).length) {
        src = src.map(e => [e, scoreMatch(e, query)]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).map(([e]) => e);
      }
      const loaded = {};
      return src.map(e => {
        if (!(e.part in loaded)) loaded[e.part] = loadedFile(e.part);
        const on = isOnOrba(e.fileName);
        return { ...e, onOrba: on, favorite: favs.has(e.fileName), loaded: loaded[e.part] === e.fileName, canLoad: on, whyNot: whyNotOf(e) };
      });
    }
    const get = fileName => decorate(byFile.get(fileName));

    // ---- favorites and recents ---------------------------------------------------------------
    const setFavorite = (fileName, on) => {
      const e = byFile.get(fileName);
      if (!e) throw new Error('That sound is not in the list.');
      const favs = (S().favorites || []).filter(f => f !== fileName);
      if (on) favs.unshift(fileName);
      ctx.settings.save({ favorites: favs });
      ui.status(on ? `Added ${e.name} to favorites.` : `Removed ${e.name} from favorites.`);
      return on;
    };
    const toggleFavorite = fileName => setFavorite(fileName, !isFavorite(fileName));
    const markRecent = fileName => {
      const r = [fileName, ...(S().recents || []).filter(f => f !== fileName)].slice(0, RECENTS_MAX);
      ctx.settings.save({ recents: r });
    };

    // ---- loading (serialized; rapid presses skip to the newest request per part) -------------
    let chain = Promise.resolve();
    const ticket = {};
    const queued = {};                // part -> newest requested file not finished yet
    const lastDone = {};              // part -> last file this app loaded
    let lastLoadedPart = null;
    // The last load's result as the status line said it, with the sound's name and part (the grid's page info shows
    // it in its own short words, SPEC 3.4 and P3 fix W; the full sentence is the cell's title).
    let lastResult = null;
    const setResult = (text, level, e, part) => { lastResult = { text: String(text || ''), level, name: e?.name || '', part: part || e?.part || null }; emit(); };

    function load(part, fileName) {
      const e = byFile.get(fileName);
      if (!TAB_PARTS.includes(part)) return Promise.reject(new Error(`Unknown part "${part}".`));
      if (!e) return Promise.reject(new Error('That sound is not in the list.'));
      if (e.part !== part) return Promise.reject(new Error(`${e.name} is a ${PART_NAMES[e.part]} sound. It can only go into ${PART_NAMES[e.part]}.`));
      if (!isOnOrba(fileName)) return Promise.reject(new Error(`${e.name}: ${whyNotOf(e)}`));
      const my = (ticket[part] = (ticket[part] || 0) + 1);
      queued[part] = fileName;
      const run = chain.then(async () => {
        if (my !== ticket[part]) return { skipped: true };
        try {
          // before: the sound the Orba reports now, so U can undo even the first load of a session.
          // The device's own copy (the store's may be up to 30 ms behind a load just before this one).
          const nameBefore = device.state?.[`${part}Name`] ?? st()[`${part}Name`] ?? '';
          const again = device.loadedFiles?.[part] === fileName;
          const got = await device.selectPreset(part, fileName, { before: loadedFile(part) });
          lastDone[part] = fileName;
          lastLoadedPart = part;
          markRecent(fileName);
          const said = loadWords(e, part, nameBefore, got, { again, web: !!ctx.flags?.web });
          const ok = said.ok;
          if (ok && got && e.source === 'orba' && !e._keys.includes(norm(got))) { orbaNames.set(fileName, got); e._keys.push(norm(got)); }
          ui.status(said.text, ok ? 'info' : 'warn');
          setResult(said.text, ok ? 'info' : 'warn', e, part);
          if (S().audition) auditionSoon(part);
          return { fileName, name: got };
        } finally {
          if (my === ticket[part]) delete queued[part];
        }
      });
      chain = run.catch(() => {});
      run.catch(err => setResult(`${e.name} was not loaded: ${err?.message || err}`, 'error', e, part));
      return run;
    }

    /** Step through the on-Orba presets of a part, sorted by name. */
    function step(part, dir) {
      const pool = (byPart[part] || []).filter(e => isOnOrba(e.fileName));
      if (!pool.length) { ui.status(`No ${PART_NAMES[part]} sounds are known to be on your Orba.`, 'warn'); return null; }
      const base = queued[part] || loadedFile(part) || lastDone[part];
      const i = pool.findIndex(e => e.fileName === base);
      const next = i < 0 ? (dir > 0 ? pool[0] : pool[pool.length - 1]) : pool[(i + dir + pool.length) % pool.length];
      if (browse.part === part && browse.items.includes(next.fileName)) { browse.selected[part] = next.fileName; picked[part] = true; revealSelected(); emit(); }
      return load(part, next.fileName);
    }

    // ---- gestures ----------------------------------------------------------------------------
    const gestureCache = new Map();
    async function gestures(part, fileName) {
      const e = byFile.get(fileName);
      const none = why => ({ available: false, items: [], tuning: '', kit: false, why });
      if (!e) return none('This sound is not in the list.');
      if (!e.inLibrary) return none('The sound file is not in the sound library on this PC, so its gestures are not known.');
      if (gestureCache.has(fileName)) return gestureCache.get(fileName);
      let xml = null;
      try { xml = await ctx.host.readPreset(part || e.part, fileName); } catch (err) { return none(`Could not read the sound file: ${err.message}`); }
      const g = parseGestures(xml);
      if (!g.available) g.why = 'This sound file does not list its gestures in a way the app understands.';
      gestureCache.set(fileName, g);
      return g;
    }

    // ---- audition (opt-in short phrase on the Orba's own synth) -------------------------------
    let aud = null;                   // { part, timers, sounding:Set, sentAt:Map }
    let audTimer = null;
    let lastAud = 0;
    const phraseFor = part => {
      if (part === 'drum') return [36, 42, 38, 42, 36, 36, 38, 42].map((n, i) => ({ n, at: i * 250, len: 120, v: i % 2 ? 80 : 105 }));
      const tables = ctx.engines.notes?.tables?.() || device.padTables || {};
      let t = tables[part];
      if (!Array.isArray(t) || t.length !== 8) {
        try { t = padTable(part, rootOf(st().key ?? 24), st().scale ?? 0, { leadAll: device.leadAllNotes === true }); } catch { t = [60, 62, 64, 65, 67, 69, 71, 72]; }
      }
      return [0, 2, 4, 7].map((idx, i) => ({ n: t[idx], at: i * 450, len: i === 3 ? AUDITION_MS - 1350 - 60 : 400, v: 96 }));
    };
    const stopAudition = (why = '') => {
      clearTimeout(audTimer); audTimer = null;
      if (!aud) return false;
      const a = aud; aud = null;
      a.timers.forEach(clearTimeout);
      for (const n of a.sounding) { try { device.sendToPart(a.part, [0x80, n, 0]); } catch { /* port gone */ } }
      a.sounding.clear();
      if (why) ui.status(why);
      return true;
    };
    function audition(part) {
      if (!TAB_PARTS.includes(part)) part = activeKey();
      stopAudition();
      if (device.status !== 'ready') { ui.status('Connect your Orba to hear a preview.', 'warn'); return false; }
      // A sound transfer holds the port: no note would go out (device.sendToPart).
      if (device.held) { ui.status(`The Orba is busy: ${device.held}. No preview was played.`, 'warn'); return false; }
      const a = { part, timers: [], sounding: new Set(), sentAt: new Map() };
      aud = a;
      lastAud = performance.now();
      const send = bytes => { try { return device.sendToPart(part, bytes); } catch (e) { console.warn('audition', e); return false; } };
      for (const { n, at, len, v } of phraseFor(part)) {
        if (!Number.isInteger(n) || n < 0 || n > 127) continue;
        a.timers.push(setTimeout(() => {
          if (aud !== a) return;
          if (send([0x90, n, v])) { a.sounding.add(n); a.sentAt.set(n, performance.now()); }
        }, at));
        a.timers.push(setTimeout(() => {
          if (aud !== a) return;
          send([0x80, n, 0]); a.sounding.delete(n);
        }, at + len));
      }
      a.timers.push(setTimeout(() => { if (aud === a) { a.sounding.forEach(n => send([0x80, n, 0])); aud = null; } }, AUDITION_MS + 50));
      return true;
    }
    function auditionSoon(part) {
      clearTimeout(audTimer);
      audTimer = setTimeout(() => { audTimer = null; if (S().audition) audition(part); }, 1000);
    }
    // You played the Orba: stop the preview (ignore echoes of the notes we just sent).
    device.on('midi', d => {
      if (!aud && !audTimer) return;
      if (!d || (d[0] & 0xf0) !== 0x90 || !d[2]) return;
      const sent = aud?.sentAt.get(d[1]);
      if (sent != null && performance.now() - sent < 120) return;
      stopAudition('Preview stopped because you played the Orba.');
    });
    device.on('status', s => { if (s !== 'ready') stopAudition(); });

    // ---- browser view state --------------------------------------------------------------------
    const listeners = new Set();
    const emit = () => { for (const fn of [...listeners]) { try { fn(); } catch (e) { console.error('library listener', e); } } };
    const initialPart = () => (TAB_PARTS.includes(activeKey()) ? activeKey() : 'drum');
    const browse = { part: initialPart(), query: '', tag: null, onlyOnOrba: true, onlyFavorites: false, page: 0, selected: {}, items: [], unfiltered: 0, tagStart: 0 };
    const picked = {};                // part -> true once the user chose a card (until then the loaded sound is chosen)
    let tagNext = null;               // first tag the screen could not fit (reported by the view), for "More tags"

    const recompute = () => {
      browse.items = list({ part: browse.part, query: browse.query, tag: browse.tag, onlyOnOrba: browse.onlyOnOrba, onlyFavorites: browse.onlyFavorites }).map(e => e.fileName);
      // P3 fixes 2 (L3): how many the grid would show without the search and the tag ("13 of 51 sounds match.").
      browse.unfiltered = browse.query || browse.tag
        ? list({ part: browse.part, onlyOnOrba: browse.onlyOnOrba, onlyFavorites: browse.onlyFavorites }).length : browse.items.length;
      const pages = Math.max(1, Math.ceil(browse.items.length / PAGE_SIZE));
      browse.page = Math.max(0, Math.min(browse.page, pages - 1));
    };
    const pageCount = () => Math.max(1, Math.ceil(browse.items.length / PAGE_SIZE));
    const selectedFile = () => {
      const f = browse.selected[browse.part];
      return f && byFile.get(f)?.part === browse.part ? f : null;
    };
    function revealSelected() {
      const f = selectedFile();
      const i = f ? browse.items.indexOf(f) : -1;
      if (i >= 0) browse.page = Math.floor(i / PAGE_SIZE);
    }
    // Keep a selection that is in the current list: the loaded sound if listed, else the page's first.
    // Until the user picks a card in this part, the loaded sound wins.
    const ensureSelection = () => {
      if (!browse.items.length) return;
      const f = selectedFile();
      const l = loadedFile(browse.part);
      const lOk = l && browse.items.includes(l);
      if (!picked[browse.part] && lOk) { browse.selected[browse.part] = l; return; }
      if (f && browse.items.includes(f)) return;
      browse.selected[browse.part] = lOk ? l : (browse.items[browse.page * PAGE_SIZE] || browse.items[0]);
    };
    const change = (patch, { reveal = false, keepPage = false } = {}) => {
      Object.assign(browse, patch);
      if (!keepPage && !('page' in patch)) browse.page = 0;
      recompute();
      ensureSelection();
      if (reveal) revealSelected();
      emit();
    };
    const showPart = part => {
      if (!TAB_PARTS.includes(part)) throw new Error(`Unknown part "${part}".`);
      const tag = browse.tag && topTagsByPart[part]?.includes(browse.tag) ? browse.tag : null;
      if (part !== browse.part) { browse.tagStart = 0; tagNext = null; }
      change({ part, tag }, { reveal: true });
    };
    const select = fileName => {
      const e = byFile.get(fileName);
      if (!e) return false;
      if (e.part !== browse.part) { browse.part = e.part; browse.tagStart = 0; tagNext = null; recompute(); }
      browse.selected[e.part] = fileName;
      picked[e.part] = true;
      revealSelected();
      emit();
      return true;
    };
    const turnPage = dir => {
      const n = pageCount();
      browse.page = (browse.page + dir + n) % n;
      const f = selectedFile();
      const i = f ? browse.items.indexOf(f) : -1;
      if (i < browse.page * PAGE_SIZE || i >= (browse.page + 1) * PAGE_SIZE) {
        const first = browse.items[browse.page * PAGE_SIZE];
        if (first) { browse.selected[browse.part] = first; picked[browse.part] = true; }
      }
      emit();
      return browse.page;
    };
    // Tag strip paging: the view reports which tag did not fit; "More tags" starts there.
    const moreTags = () => {
      const n = (topTagsByPart[browse.part] || []).length;
      if (!n) return 0;
      const next = tagNext ?? browse.tagStart + 5;   // no screen open: step by 5
      browse.tagStart = next > 0 && next < n ? next : 0;   // past the end: back to the first tags
      tagNext = null;
      emit();
      return browse.tagStart;
    };
    const moveSelection = dir => {
      if (!browse.items.length) return null;
      const i = browse.items.indexOf(selectedFile());
      const j = i < 0 ? 0 : (i + dir + browse.items.length) % browse.items.length;
      return select(browse.items[j]) ? browse.items[j] : null;
    };

    // Library arrives async. The part tab follows the Orba's active part whenever that changes
    // (keys 1-4, the dock, or [A] + pad on the Orba); picking a tab never changes the Orba.
    store.subscribe(s => {
      if (s.library === libSeen) return;
      libSeen = s.library;
      rebuild(s.library);
      gestureCache.clear();
      recompute(); ensureSelection(); revealSelected();
      emit();
    }, ['library']);
    let lastActive = st().activePart;
    let lastNames = '';
    store.subscribe(s => {
      const ds = s.device?.state || {};
      const a = ds.activePart;
      if (a !== lastActive) {
        lastActive = a;
        const part = PART_KEYS[a];
        if (part && part !== browse.part) { showPart(part); return; }
      }
      const names = TAB_PARTS.map(p => ds[`${p}Name`] || '').join('|');
      if (names !== lastNames) {                                // "Loaded" badges
        lastNames = names;
        if (!picked[browse.part]) { ensureSelection(); revealSelected(); }
        emit();
      }
    }, ['device']);
    let lastListed = ctx.orbaListed;
    store.subscribe(() => {
      if (ctx.orbaListed === lastListed) return;
      lastListed = ctx.orbaListed;
      rebuild(libSeen); recompute(); ensureSelection(); emit();
    }, ['addSound']);
    let lastConfirmed = S().confirmedFiles;
    let lastFavs = S().favorites;
    store.subscribe(s => {
      const conf = s.settings?.confirmedFiles, favs = s.settings?.favorites;
      const confChanged = conf !== lastConfirmed;
      const favsChanged = favs !== lastFavs;
      lastConfirmed = conf; lastFavs = favs;
      if (!confChanged && !(favsChanged && browse.onlyFavorites)) return;
      recompute(); ensureSelection(); emit();
    }, ['settings']);
    // Another model connected: its own list of sounds.
    device.on?.('model', () => { rebuild(libSeen); gestureCache.clear(); recompute(); ensureSelection(); revealSelected(); emit(); });
    libSeen = store.get().library;
    rebuild(libSeen);
    recompute(); ensureSelection(); revealSelected();

    // ---- actions ------------------------------------------------------------------------------
    const def = d => actions.define({ group: 'Sounds', ...d });
    const selEntry = () => byFile.get(selectedFile());
    const target = args => {
      const fileName = args?.fileName || selectedFile();
      const e = byFile.get(fileName);
      if (!e) throw new Error('Pick a sound first.');
      return e;
    };

    // A refused , . or Load says why on the status line (SPEC 3.4): no Orba, no Control (the nav's reason), or busy.
    const whyNot = s => deviceReason({ dev: s.device || {}, held: device.held || null, busy: !addSoundIdle(s) });
    def({ id: 'sound.next', label: 'Next sound (active part)', enabled: canSelect, whyNot, run: () => step(activeKey(), +1) });
    def({ id: 'sound.prev', label: 'Previous sound (active part)', enabled: canSelect, whyNot, run: () => step(activeKey(), -1) });
    def({ id: 'sound.load', label: 'Load the chosen sound', enabled: canSelect, whyNot, run: async (args = {}) => {
      const e = target(args);
      await load(args.part || e.part, e.fileName);
    } });
    def({ id: 'sound.favorite', label: 'Favorite on / off (chosen sound)', run: (args = {}) => { toggleFavorite(target(args).fileName); } });
    def({ id: 'sound.favoriteOn', label: 'Add the chosen sound to favorites', run: (args = {}) => { setFavorite(target(args).fileName, true); } });
    def({ id: 'sound.favoriteOff', label: 'Remove the chosen sound from favorites', run: (args = {}) => { setFavorite(target(args).fileName, false); } });
    def({ id: 'sound.audition', label: 'Play a 2-second preview', burstMs: 1000,
      enabled: s => s.device.status === 'ready' && !!s.settings?.audition && !device.held,
      run: (args = {}) => {
        const part = TAB_PARTS.includes(args.part) ? args.part : (lastLoadedPart || activeKey());
        if (audition(part)) ui.status(`Playing a preview on ${PART_NAMES[part] || part}.`);
      } });
    def({ id: 'sound.auditionOn', label: 'Preview after loading: on', run: () => { ctx.settings.save({ audition: true }); ui.status('Preview is on: the Orba plays a short phrase after each sound you load.'); } });
    def({ id: 'sound.auditionOff', label: 'Preview after loading: off', run: () => { stopAudition(); ctx.settings.save({ audition: false }); ui.status('Preview is off.'); } });
    def({ id: 'sound.auditionStop', label: 'Stop the preview', burstMs: 0, run: () => { if (!stopAudition('Preview stopped.')) ui.status('No preview is playing.'); } });

    for (const part of TAB_PARTS) {
      def({ id: `sounds.show.${part}`, label: `Sounds: show ${PART_NAMES[part]}`, burstMs: 150, run: () => { showPart(part); ui.status(`Showing ${PART_NAMES[part]} sounds.`); } });
    }
    def({ id: 'sounds.pageNext', label: 'Sounds: next page', burstMs: 150, run: () => { const p = turnPage(+1); ui.status(`Page ${p + 1} of ${pageCount()}.`); } });
    def({ id: 'sounds.pagePrev', label: 'Sounds: previous page', burstMs: 150, run: () => { const p = turnPage(-1); ui.status(`Page ${p + 1} of ${pageCount()}.`); } });
    def({ id: 'sounds.selectNext', label: 'Sounds: choose the next card', burstMs: 120, run: () => { const f = moveSelection(+1); if (f) ui.status(`${byFile.get(f).name}.`); } });
    def({ id: 'sounds.selectPrev', label: 'Sounds: choose the previous card', burstMs: 120, run: () => { const f = moveSelection(-1); if (f) ui.status(`${byFile.get(f).name}.`); } });
    def({ id: 'sounds.select', label: 'Sounds: choose a card', burstMs: 0, noKey: true, run: (args = {}) => { if (!select(args.fileName)) throw new Error('That sound is not in the list.'); } });
    def({ id: 'sounds.onlyOnOrba.on', label: 'Sounds: only show sounds on my Orba', run: () => { change({ onlyOnOrba: true }, { reveal: true }); ui.status('Showing only sounds on your Orba.'); } });
    def({ id: 'sounds.onlyOnOrba.off', label: 'Sounds: also show library-only sounds', run: () => { change({ onlyOnOrba: false }, { reveal: true }); ui.status('Showing every sound in the library, including ones that cannot be loaded yet.'); } });
    def({ id: 'sounds.onlyFavorites.on', label: 'Sounds: only show favorites', run: () => { change({ onlyFavorites: true }); ui.status('Showing favorites only.'); } });
    def({ id: 'sounds.onlyFavorites.off', label: 'Sounds: show all, not just favorites', run: () => { change({ onlyFavorites: false }, { reveal: true }); ui.status('Showing all sounds, not just favorites.'); } });
    def({ id: 'sounds.tag', label: 'Sounds: filter by tag', burstMs: 150, run: (args = {}) => {
      const tag = args.tag || null;
      change({ tag }, { reveal: true });
      ui.status(tag ? `Showing sounds tagged ${tag}.` : 'Showing all tags.');
    } });
    def({ id: 'sounds.moreTags', label: 'Sounds: show more tags', burstMs: 150, run: () => {
      const n = (topTagsByPart[browse.part] || []).length;
      if (!n) { ui.status('This part has no tags.'); return; }
      const s = moreTags();
      ui.status(s ? `More tags, from #${topTagsByPart[browse.part][s]}.` : 'Back to the first tags.');
    } });
    def({ id: 'sounds.search', label: 'Sounds: search', burstMs: 0, noKey: true, run: (args = {}) => { change({ query: String(args.query || '') }); } });
    def({ id: 'sounds.clearSearch', label: 'Sounds: clear the search', run: () => { change({ query: '' }, { reveal: true }); ui.status('Search cleared.'); } });

    return {
      PAGE_SIZE, TAB_PARTS, NOT_ON_ORBA,
      list, get, load, toggleFavorite, setFavorite, gestures, isOnOrba, isFavorite, loadedFile,
      topTags: part => [...(topTagsByPart[part] || [])],
      counts: part => ({ all: (byPart[part] || []).length, onOrba: (byPart[part] || []).filter(e => isOnOrba(e.fileName)).length }),
      /** The sounds of this part not checked yet (NOT_LISTED; 0 once a listing is kept), My sounds' Connect rows left out (rows). */
      notChecked: (part, rows = []) => (byPart[part] || []).filter(e => whyNotOf(e) === NOT_LISTED && !mineRowFor(e, rows)).length,
      audition, stopAudition, auditioning: () => !!aud,
      /** Browser view state (read-only copy) and its controls. */
      browse: () => ({ ...browse, selected: selectedFile(), pages: pageCount(), total: browse.items.length,
        pageItems: browse.items.slice(browse.page * PAGE_SIZE, (browse.page + 1) * PAGE_SIZE) }),
      showPart, select, turnPage, moveSelection, selectedEntry: () => decorate(selEntry()),
      /** The view reports its tag strip: `start` it actually showed (kept silently), `next` = first tag that did not fit (0 = wrap, null = all fit). */
      setTagWindow({ start, next } = {}) {
        if (Number.isInteger(start) && start >= 0) browse.tagStart = start;
        tagNext = Number.isInteger(next) ? next : null;
      },
      setQuery: q => change({ query: String(q || '') }),
      /** The last load's result ({ text, level, name, part }; text as the status line said it), or null before the first load. */
      lastResult: () => lastResult,
      onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      libraryLoaded: () => !!store.get().library?.loaded,
      libraryCount: () => (store.get().library?.presets || []).length,
    };
  },
};
