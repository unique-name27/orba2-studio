// Scenes engine: one press sets all four sounds, the tempo, the key and scale, and quantize.
//
// Factory scenes come from the local song library (store.library.songs). A factory scene is
// "Ready" only when all four of its preset files are allowed (stock Orba 2 list + confirmed).
// My scenes are snapshots saved in userData/scenes/my-scenes.json.
//
// Safety: every change goes through ctx.device (selectPreset, set, setKeyScale, applySnapshot),
// which validates, reads back and journals it. The song-select register is NEVER used, because
// selecting a song can load the song's loops. Before every recall the current setup is kept
// (pre-recall snapshot) so "Undo recall" can put it back.
import { PART_NAMES, SCALES, NOTE_NAMES } from '../../core/registers.js';
import { rootOf } from '../../core/scales.js';
import stock from '../../core/vendor/stock-library.json' with { type: 'json' };
import { heardWaitWhy } from './addsound.js';

export const SCENE_PARTS = ['drum', 'bass', 'chord', 'lead'];   // display + apply order
export const QNAMES = ['As played', 'Grid', 'Swing'];
export const FACTORY_PAGE = 8;   // 4 rows of 2 cards on the Scenes screen
export const MINE_PAGE = 4;
const LIB_PART = { drums: 'drum', drum: 'drum', bass: 'bass', chords: 'chord', chord: 'chord', lead: 'lead' };
const MIX_FIELDS = ['volume', 'reverb', 'delay'];   // pan is left alone (encoding unverified)
const MIX_KEYS = SCENE_PARTS.flatMap(p => MIX_FIELDS.map(f => `fx.${p}.${f}`));
// Only the safe set a scene may write. Speaker, haptics and pan are never stored or restored
// (persistent or unverified encodings), even if a hand-edited file contains them.
const STATE_KEY_RE = /^(tempo|key|scale|metronome|quantize\.(lead|chord|bass|drum)|fx\.(lead|chord|bass|drum)\.(volume|reverb|delay))$/;
const PRESET_FILE_RE = /^[\w .()'&!,+-]+_[0-9a-f]{32}\.artipreset$/i;
const UNDO_MAX = 10;
const MINE_MAX = 500;
const AREA = 'scenes';
const MINE_FILE = 'my-scenes.json';
const UNDO_FILE = 'undo-recall.json';

// ---- small pure helpers (exported for tests) ----------------------------------------------
const NOTE_LETTERS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
/** "D" → 2, "Bb" → 10, "F#" → 6, "Db" → 1. Unknown → null. */
export function parseRoot(text) {
  if (typeof text !== 'string') return null;
  const m = /^\s*([A-Ga-g])\s*([#♯b♭]*)\s*$/.exec(text);
  if (!m) return null;
  let n = NOTE_LETTERS[m[1].toLowerCase()];
  for (const ch of m[2]) n += (ch === '#' || ch === '♯') ? 1 : -1;
  return ((n % 12) + 12) % 12;
}
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
/** Sound names compared loosely: "All Out", "AllOut" and "all-out" are the same sound name. */
const nameKey = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const SCALE_ALIASES = {
  minor: 1, aeolian: 1, ionian: 0, harmonic: 2, melodic: 3,
  pentatonicmajor: 4, majorpent: 4, pentatonic: 4, pentatonicminor: 5, minorpent: 5,
};
/** "Natural Minor" → 1, "Minor" → 1, "Dorian" → 6. Unknown → null. */
export function parseScale(text) {
  const n = norm(text);
  if (!n) return null;
  const i = SCALES.findIndex(x => norm(x) === n);
  if (i >= 0) return i;
  return SCALE_ALIASES[n] ?? null;
}
const clampRaw = raw => Math.max(5000, Math.min(20000, Math.round(raw)));   // 50-200 BPM, x100
export const fmtBpm = raw => `${Number((raw / 100).toFixed(2))} BPM`;
export const ksName = (root, scale) => `${NOTE_NAMES[root]} ${SCALES[scale]}`;
const fileTitle = f => String(f || '').replace(/_[0-9a-f]{32}\.\w+$/i, '');
const mixName = k => { const [, p, f] = k.split('.'); return `${PART_NAMES[p]} ${f}`; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listWords = a => a.length <= 1 ? (a[0] || '') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`;
export function cleanName(s) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

// Stock preset files per part: a saved file is kept only for the part it belongs to, so a
// hand-edited or corrupted file can never put a drum kit into a melodic part (or a song file
// into any part).
const STOCK_SETS = Object.fromEntries(SCENE_PARTS.map(p => [p, new Set((stock.presets?.[p] || []).map(x => x.filename))]));
const stockFor = (p, f) => STOCK_SETS[p].has(f);

/** Validate a saved scene / pre-recall snapshot read from disk. belongsTo(part, file) says
 *  whether a preset file may be used for that part (default: the stock list for that part). */
function sanitizeRecord(r, belongsTo = stockFor) {
  if (!r || typeof r !== 'object') return null;
  const presets = {}, presetNames = {};
  for (const p of SCENE_PARTS) {
    const f = r.presets?.[p];
    presets[p] = typeof f === 'string' && PRESET_FILE_RE.test(f) && belongsTo(p, f) ? f : null;
    const n = r.presetNames?.[p];
    presetNames[p] = typeof n === 'string' ? n.slice(0, 80) : null;
  }
  const state = {};
  if (r.state && typeof r.state === 'object') {
    for (const [k, v] of Object.entries(r.state)) if (STATE_KEY_RE.test(k) && Number.isInteger(v)) state[k] = v;
  }
  return {
    id: typeof r.id === 'string' && /^[\w-]{1,48}$/.test(r.id) ? r.id : null,
    name: cleanName(r.name),
    savedAt: typeof r.savedAt === 'string' ? r.savedAt.slice(0, 40) : (typeof r.at === 'string' ? r.at.slice(0, 40) : null),
    sceneName: typeof r.sceneName === 'string' ? r.sceneName.slice(0, 80) : '',
    presets, presetNames,
    root: int(r.root, 0, 11), scale: int(r.scale, 0, 10),
    tempo: int(r.tempo, 4000, 24000) ?? int(state.tempo, 4000, 24000),
    state,
  };
}

// Stock list names, used to identify the loaded sound when the library has not been read.
const STOCK_BY_PART = Object.fromEntries(Object.entries(stock.presets || {}).map(([part, list]) => [part, list]));

export default {
  id: 'scenes',
  async install(ctx) {
    const { store, device, actions, host, ui } = ctx;

    // ---- persisted data ------------------------------------------------------------------
    const readJson = async name => {
      try { const t = await host?.data?.read(AREA, name); return t ? JSON.parse(t) : null; } catch { return null; }
    };
    const rawMine = await readJson(MINE_FILE);
    const rawUndo = await readJson(UNDO_FILE);
    // Stock list for the part, plus files confirmed on this unit for that same part.
    const belongsTo = (p, f) => stockFor(p, f) || ctx.allowedByPart?.[p]?.has?.(f) === true;
    const sanitize = r => sanitizeRecord(r, belongsTo);
    const seen = new Set();
    let mine = (Array.isArray(rawMine) ? rawMine : rawMine?.scenes || []).map(sanitize).filter(Boolean).slice(0, MINE_MAX)
      .map(r => {
        let id = r.id && r.id.startsWith('my-') ? r.id : newId();
        while (seen.has(id)) id = newId();
        seen.add(id);
        return { ...r, id, name: r.name || 'Scene' };
      });
    let undoStack = (Array.isArray(rawUndo) ? rawUndo : rawUndo?.stack || []).map(sanitize).filter(Boolean).slice(-UNDO_MAX);
    let busy = false;

    function newId() { return `my-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }

    let writeChain = Promise.resolve();
    const writeJson = (name, obj, what) => {
      writeChain = writeChain
        .then(() => host.data.write(AREA, name, JSON.stringify(obj, null, 2)))
        .catch(e => ui.status(`Could not save ${what}: ${e?.message || e}`, 'error'));
      return writeChain;
    };
    const saveMine = () => writeJson(MINE_FILE, { version: 1, scenes: mine }, 'My scenes');
    const saveUndo = () => writeJson(UNDO_FILE, { version: 1, stack: undoStack }, 'the undo snapshot');

    // ---- store slice ---------------------------------------------------------------------
    const S = () => store.get().scenes;
    const setS = patch => store.set({ scenes: { ...S(), ...patch } });
    const undoInfo = () => ({ undoCount: undoStack.length, undoLabel: undoStack.at(-1)?.sceneName || '' });
    store.set({ scenes: {
      mine, selected: null, busy: false, progress: null, lastApplied: null,
      readyOnly: ctx.settings?.get?.().scenesReadyOnly ?? true, tag: '', factoryPage: 0, minePage: 0,
      ...undoInfo(),
    } });

    // ---- factory scenes from the library -------------------------------------------------
    let cache = { songs: null, presets: null, allowedSize: -1, list: [], byId: new Map(), byFile: new Map(), tags: [] };
    function lib() {
      const l = store.get().library || {};
      const songs = l.songs || [], presets = l.presets || [];
      if (cache.songs === songs && cache.presets === presets && cache.allowedSize === ctx.allowedFiles.size) return cache;
      const byFile = new Map();
      for (const p of presets) if (!byFile.has(p.fileName)) byFile.set(p.fileName, p);
      const byId = new Map();
      for (const song of songs) if (song?.fileName && !byId.has(song.fileName)) byId.set(song.fileName, factoryScene(song, byFile));
      const list = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const counts = new Map();
      for (const s of list) for (const t of s.tags) counts.set(t, (counts.get(t) || 0) + 1);
      const tags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, n]) => ({ tag, n }));
      cache = { songs, presets, allowedSize: ctx.allowedFiles.size, list, byId, byFile, tags };
      return cache;
    }

    function factoryScene(song, byFile) {
      const parts = {};
      for (const sp of song.parts || []) {
        const k = LIB_PART[String(sp?.part || '').toLowerCase()];
        if (!k || parts[k]) continue;
        const file = typeof sp.preset === 'string' && PRESET_FILE_RE.test(sp.preset) ? sp.preset : null;
        parts[k] = {
          file,
          name: sp.presetName || byFile.get(file)?.name || (file ? fileTitle(file) : null),
          quantize: [0, 1, 2].includes(sp.quantize) ? sp.quantize : null,
        };
      }
      const missing = SCENE_PARTS.filter(p => !parts[p]?.file || !ctx.allowedFiles.has(parts[p].file));
      const bpm = Number(song.tempo) || null;
      return {
        id: song.fileName, kind: 'factory',
        name: song.name || fileTitle(song.fileName), description: song.description || '',
        tags: Array.isArray(song.tags) ? song.tags : [], artist: song.artist || '',
        parts, songTempo: bpm, tempoRaw: bpm ? clampRaw(bpm * 100) : null,
        root: parseRoot(song.key), scale: parseScale(song.scale), keyText: song.key || null, scaleText: song.scale || null,
        mix: null, missing, ready: missing.length === 0, coverFile: parts.drum?.file || null,
      };
    }

    /** A saved record (My scene or pre-recall snapshot) as a scene the planner understands. */
    function snapshotScene(rec, kind) {
      const { byFile } = lib();
      const parts = {};
      for (const p of SCENE_PARTS) {
        const file = rec.presets?.[p] || null;
        parts[p] = {
          file,
          name: rec.presetNames?.[p] || (file ? (byFile.get(file)?.name || fileTitle(file)) : null),
          quantize: int(rec.state?.[`quantize.${p}`], 0, 2),
        };
      }
      const mix = {};
      for (const k of MIX_KEYS) if (int(rec.state?.[k], 0, 255) != null) mix[k] = rec.state[k];
      const missing = SCENE_PARTS.filter(p => !parts[p].file || !ctx.allowedFiles.has(parts[p].file));
      return {
        id: rec.id || kind, kind, name: rec.name || 'Scene', savedAt: rec.savedAt, sceneName: rec.sceneName,
        // The saved tempo as it was (the register's own range); the 50-200 clamp is only for song tempos.
        description: '', tags: [], parts, tempoRaw: int(rec.tempo, 4000, 24000),
        root: rec.root, scale: rec.scale, keyText: null, scaleText: null,
        mix, missing, ready: true, partial: missing.length > 0, coverFile: parts.drum.file,
      };
    }

    const mineScenes = () => mine.map(r => snapshotScene(r, 'mine'));
    const get = id => {
      if (!id) return null;
      const r = mine.find(x => x.id === id);
      if (r) return snapshotScene(r, 'mine');
      return lib().byId.get(id) || null;
    };
    const filteredFactory = () => {
      const { readyOnly, tag } = S();
      return lib().list.filter(sc => (!readyOnly || sc.ready) && (!tag || sc.tags.includes(tag)));
    };
    /** scene.next / scene.prev order: My scenes, then every Ready factory scene. */
    const cycle = () => [...mineScenes(), ...lib().list.filter(sc => sc.ready)];
    const defaultId = () => mine[0]?.id || lib().list.find(sc => sc.ready)?.id || lib().list[0]?.id || null;

    // ---- which sound is loaded right now ---------------------------------------------------
    /** File name of the sound loaded in a part: device.loadedFiles when it still matches the name
     *  the Orba reports, otherwise a name match in the library (allowed files first). */
    function identify(part, ds = device.state) {
      const name = nameKey(ds?.[`${part}Name`]);
      const lf = device.loadedFiles?.[part];
      if (lf) {
        if (!name || nameKey(lib().byFile.get(lf)?.name) === name || nameKey(fileTitle(lf)) === name) return lf;
      }
      if (!name) return null;
      const hits = (store.get().library?.presets || []).filter(x => x.part === part && (nameKey(x.name) === name || nameKey(fileTitle(x.fileName)) === name));
      const hit = hits.find(x => ctx.allowedFiles.has(x.fileName)) || hits[0];
      if (hit) return hit.fileName;
      const st = (STOCK_BY_PART[part] || []).find(x => nameKey(x.name) === name || nameKey(fileTitle(x.filename)) === name);
      return st?.filename || null;
    }

    function captureCurrent() {
      const ds = device.state;
      const presets = {}, presetNames = {};
      for (const p of SCENE_PARTS) { presets[p] = identify(p, ds); presetNames[p] = ds[`${p}Name`] || null; }
      return {
        savedAt: new Date().toISOString(), state: device.snapshot(), presets, presetNames,
        root: ds.key != null ? rootOf(ds.key) : null, scale: int(ds.scale, 0, 10), tempo: int(ds.tempo, 4000, 24000),
      };
    }

    // ---- the plan: what will change, and the writes that do it ---------------------------
    /**
     * lines: what the preview shows ({label, from, to} or {label, text}); steps: the writes, in
     * order ({label, to, run(onSub)}); same: things already matching; notes: honest caveats.
     * Factory order: 4 sounds, tempo, key/scale, quantize per part.
     * Saved scenes / undo: 4 sounds, then tempo + quantize + mix via applySnapshot, then key/scale.
     */
    function plan(sc, ds = device.state) {
      const lines = [], steps = [], same = [], notes = [];
      const snap = sc.kind !== 'factory';
      ds = ds || {};
      for (const p of SCENE_PARTS) {
        const t = sc.parts[p];
        const label = `${PART_NAMES[p]} sound`;
        const cur = String(ds[`${p}Name`] || '');
        if (!t?.file) { if (snap) notes.push(`${label} could not be identified when this was saved, so it stays as it is.`); continue; }
        if (!ctx.allowedFiles.has(t.file)) { notes.push(`${label} “${t.name}” is not known to be on your Orba, so it stays as it is.`); continue; }
        const curFile = identify(p, ds);
        const isSame = curFile ? curFile === t.file : (!!t.name && nameKey(cur) === nameKey(t.name));
        if (isSame) { same.push(label); continue; }
        lines.push({ part: p, label, from: cur || '—', to: t.name });
        steps.push({ kind: 'sound', label, to: t.name, run: () => device.selectPreset(p, t.file, { before: curFile }) });   // so U can undo it
      }
      const soundChanges = steps.length > 0;
      const settings = {};   // snapshot kinds: written together through device.applySnapshot

      if (sc.tempoRaw != null) {
        if (ds.tempo === sc.tempoRaw) same.push('Tempo');
        else {
          lines.push({ label: 'Tempo', from: ds.tempo != null ? fmtBpm(ds.tempo) : '—', to: fmtBpm(sc.tempoRaw) });
          if (snap) settings.tempo = sc.tempoRaw;
          else steps.push({ label: 'Tempo', to: fmtBpm(sc.tempoRaw), run: () => device.set('tempo', sc.tempoRaw) });
        }
        if (sc.songTempo && Math.round(sc.songTempo * 100) !== sc.tempoRaw) notes.push(`The song’s tempo (${sc.songTempo} BPM) is outside 50–200, so ${fmtBpm(sc.tempoRaw)} is used.`);
      }

      const curRoot = ds.key != null ? rootOf(ds.key) : null;
      const curScale = int(ds.scale, 0, 10);
      const tr = sc.root ?? curRoot, ts = sc.scale ?? curScale;
      if (sc.kind === 'factory') {
        if (sc.root == null) notes.push(sc.keyText ? `The song’s key “${sc.keyText}” is not one this app knows, so the key stays as it is.` : 'The song does not name a key, so the key stays as it is.');
        if (sc.scale == null) notes.push(sc.scaleText ? `The song’s scale “${sc.scaleText}” is not one this app knows, so the scale stays as it is.` : 'The song does not name a scale, so the scale stays as it is.');
      }
      let keyStep = null;
      if (tr != null && ts != null && (sc.root != null || sc.scale != null)) {
        if (tr === curRoot && ts === curScale) same.push('Key and scale');
        else {
          lines.push({ label: 'Key', from: curRoot != null && curScale != null ? ksName(curRoot, curScale) : '—', to: ksName(tr, ts) });
          keyStep = { label: 'Key and scale', to: ksName(tr, ts), run: () => device.setKeyScale(tr, ts) };
          if (!snap) steps.push(keyStep);
        }
      }

      const qText = [];
      let qKnown = false;
      for (const p of SCENE_PARTS) {
        const q = sc.parts[p]?.quantize;
        if (q == null) continue;
        qKnown = true;
        const cur = ds[`quantize.${p}`];
        if (cur === q) continue;
        qText.push(`${PART_NAMES[p]} ${QNAMES[cur] ?? '—'} → ${QNAMES[q]}`);
        if (snap) settings[`quantize.${p}`] = q;
        else steps.push({ label: `${PART_NAMES[p]} quantize`, to: QNAMES[q], run: () => device.set(`quantize.${p}`, q) });
      }
      if (qText.length) lines.push({ label: 'Quantize', text: qText.join(', ') });
      else if (qKnown) same.push('Quantize');

      if (sc.mix && Object.keys(sc.mix).length) {
        const changed = MIX_KEYS.filter(k => sc.mix[k] != null && ds[k] !== sc.mix[k]);
        if (soundChanges) {
          // A sound load may change a part's levels, so the saved levels are written after the
          // sounds load (only the ones that then differ are sent).
          lines.push({ label: 'Mix', text: 'volume, reverb and delay are set to the saved levels after the sounds load' });
          Object.assign(settings, sc.mix);
        } else if (changed.length) {
          lines.push({ label: 'Mix', text: changed.slice(0, 3).map(k => `${mixName(k)} ${ds[k] ?? '—'} → ${sc.mix[k]}`).join(', ') + (changed.length > 3 ? `, and ${changed.length - 3} more` : '') });
          for (const k of changed) settings[k] = sc.mix[k];
        } else same.push('Mix levels');
      }

      if (snap) {
        const ids = Object.keys(settings);
        if (ids.length) {
          const what = [ids.includes('tempo') && 'tempo', ids.some(k => k.startsWith('quantize.')) && 'quantize', ids.some(k => k.startsWith('fx.')) && 'mix'].filter(Boolean);
          steps.push({ label: `${listWords(what).replace(/^./, c => c.toUpperCase())}`, to: '', run: onSub => device.applySnapshot(settings, { onProgress: onSub }) });
        }
        if (keyStep) steps.push(keyStep);
      }
      return { lines, steps, same, notes };
    }

    // ---- running a plan --------------------------------------------------------------------
    async function runSteps(title, steps, doneText = 'Done') {
      busy = true;
      setS({ busy: true, progress: { i: 0, n: steps.length, text: `${title}…` } });
      let i = 0;
      try {
        for (; i < steps.length; i++) {
          const s = steps[i];
          const text = `${title}: step ${i + 1} of ${steps.length}, ${s.label}${s.to ? ` → ${s.to}` : ''}`;
          ui.status(`${text}…`);
          setS({ progress: { i, n: steps.length, text } });
          await s.run((a, b) => ui.status(`${text} (${a} of ${b})…`));
        }
        setS({ progress: { i: steps.length, n: steps.length, done: true, text: `${doneText} (${plural(steps.length, 'change')}).` } });
        return { ok: true, n: steps.length };
      } catch (e) {
        const error = e?.message || String(e);
        setS({ progress: { i, n: steps.length, text: `Stopped at step ${i + 1} of ${steps.length} (${steps[i]?.label}).`, error: true } });
        return { ok: false, i, step: steps[i], error };
      } finally {
        busy = false;
        setS({ busy: false });
      }
    }

    const busyRefusal = () => ui.status('A scene is still being applied. Wait for it to finish.', 'warn');

    async function recall(id) {
      if (busy) { busyRefusal(); return false; }
      const sc = get(id ?? S().selected);
      if (!sc) throw new Error('Pick a scene first.');
      if (S().selected !== sc.id) select(sc.id);
      if (!sc.ready) throw new Error(`“${sc.name}” needs sounds that are not on your Orba, so it cannot be applied.`);
      const p = plan(sc);
      setS({ lastApplied: sc.id });
      if (!p.steps.length) { ui.status(`Your Orba already matches “${sc.name}”. Nothing to change.`); return true; }
      // Pre-recall snapshot: what "Undo recall" puts back.
      undoStack.push({ ...captureCurrent(), sceneName: sc.name });
      if (undoStack.length > UNDO_MAX) undoStack.shift();
      setS(undoInfo());
      saveUndo();
      const r = await runSteps(`Applying “${sc.name}”`, p.steps, `Applied “${sc.name}”`);
      if (r.ok) {
        const skipped = p.notes.length ? ` Note: ${p.notes[0]}` : '';
        ui.status(`Scene “${sc.name}” applied (${plural(r.n, 'change')}). Undo recall puts back what you had.${skipped}`);
      } else {
        ui.status(`“${sc.name}” stopped at step ${r.i + 1} of ${p.steps.length} (${r.step?.label}): ${r.error}. Undo recall puts back what you had before.`, 'error');
      }
      return r.ok;
    }

    async function undoRecall() {
      if (busy) { busyRefusal(); return false; }
      const pre = undoStack.at(-1);
      if (!pre) { ui.status('Nothing to undo: no scene has been applied yet.'); return false; }
      const sc = snapshotScene({ ...pre, id: 'undo', name: `Before “${pre.sceneName}”` }, 'undo');
      const p = plan(sc);
      if (p.steps.length) {
        const r = await runSteps(`Undoing “${pre.sceneName}”`, p.steps, `Put back what you had before “${pre.sceneName}”`);
        if (!r.ok) {
          ui.status(`Undo stopped at step ${r.i + 1} of ${p.steps.length} (${r.step?.label}): ${r.error}. Press Undo recall again to try again.`, 'error');
          return false;
        }
      }
      undoStack.pop();
      setS({ ...undoInfo(), lastApplied: null });
      saveUndo();
      const unknown = SCENE_PARTS.filter(x => !sc.parts[x].file || !ctx.allowedFiles.has(sc.parts[x].file)).map(x => PART_NAMES[x]);
      const tail = unknown.length ? ` The ${listWords(unknown)} sound${unknown.length > 1 ? 's' : ''} could not be identified, so ${unknown.length > 1 ? 'they stay' : 'it stays'} as ${unknown.length > 1 ? 'they are' : 'it is'}.` : '';
      ui.status(`Put back what you had before “${pre.sceneName}”.${tail}`);
      return true;
    }

    function defaultName() {
      const names = new Set(mine.map(s => s.name.toLowerCase()));
      let n = mine.length + 1;
      while (names.has(`scene ${n}`)) n++;
      return `Scene ${n}`;
    }
    function uniqueName(nm) {
      const names = new Set(mine.map(s => s.name.toLowerCase()));
      if (!names.has(nm.toLowerCase())) return nm;
      for (let k = 2; ; k++) { const c = `${nm.slice(0, 34)} (${k})`; if (!names.has(c.toLowerCase())) return c; }
    }

    async function saveCurrent(name) {
      if (busy) { busyRefusal(); return false; }
      if (device.status !== 'ready') throw new Error('Connect your Orba 2 first, so the app can read its current setup.');
      if (mine.length >= MINE_MAX) throw new Error(`My scenes is full (${MINE_MAX}). Delete one first.`);
      const nm = uniqueName(cleanName(name) || defaultName());
      const rec = { id: newId(), name: nm, ...captureCurrent() };
      mine = [...mine, rec];
      setS({ mine });
      await saveMine();
      select(rec.id);
      const unknown = SCENE_PARTS.filter(p => !rec.presets[p]).map(p => PART_NAMES[p]);
      ui.status(`Saved “${nm}” to My scenes.${unknown.length ? ` The ${listWords(unknown)} sound could not be identified, so this scene will leave ${unknown.length > 1 ? 'those parts' : 'that part'} as they are.` : ''}`);
      return true;
    }

    async function rename(id, name) {
      const tid = id ?? S().selected;
      const rec = mine.find(s => s.id === tid);
      if (!rec) throw new Error('Only scenes you saved can be renamed. Pick one under My scenes.');
      const nm = cleanName(name);
      if (!nm) throw new Error('Type a name first.');
      if (nm === rec.name) { ui.status(`It is already called “${nm}”.`); return true; }
      mine = mine.map(s => (s.id === tid ? { ...s, name: nm } : s));
      setS({ mine });
      await saveMine();
      updateDeleteText();
      ui.status(`Renamed “${rec.name}” to “${nm}”.`);
      return true;
    }

    async function remove(id) {
      if (busy) { busyRefusal(); return false; }
      const tid = id ?? S().selected;
      const i = mine.findIndex(s => s.id === tid);
      if (i < 0) throw new Error('Only scenes you saved can be deleted. Pick one under My scenes.');
      const gone = mine[i];
      mine = mine.filter(s => s.id !== tid);
      const next = mine[i] || mine[i - 1] || null;
      const pages = Math.max(1, Math.ceil(mine.length / MINE_PAGE));
      setS({
        mine, minePage: Math.min(S().minePage, pages - 1),
        lastApplied: S().lastApplied === tid ? null : S().lastApplied,
      });
      await saveMine();
      if (S().selected === tid) select(next?.id || defaultId());
      ui.status(`Deleted “${gone.name}” from My scenes. Your Orba was not changed.`);
      return true;
    }

    function updateDeleteText() {
      const d = actions.get('scene.delete');
      const rec = mine.find(s => s.id === S()?.selected);
      if (!d) return;
      d.confirmTitle = rec ? `Delete “${rec.name}”?` : 'Delete this saved scene?';
      d.confirmBody = `This removes ${rec ? `“${rec.name}”` : 'the scene'} from My scenes on this computer. Your Orba and its sounds are not changed. This cannot be undone.`;
    }

    /** Preview a scene (no device writes). Moves the page so its card is visible. */
    function select(id) {
      const sc = get(id);
      if (!sc) { if (!id) setS({ selected: null }); updateDeleteText(); return false; }
      const patch = { selected: sc.id };
      if (!busy && S()?.selected !== sc.id) patch.progress = null;   // old progress belongs to the old pick
      if (sc.kind === 'factory') {
        const i = filteredFactory().findIndex(x => x.id === sc.id);
        if (i >= 0) patch.factoryPage = Math.floor(i / FACTORY_PAGE);
      } else {
        const i = mine.findIndex(x => x.id === sc.id);
        if (i >= 0) patch.minePage = Math.floor(i / MINE_PAGE);
      }
      setS(patch);
      updateDeleteText();
      return true;
    }

    async function step(dir) {
      if (busy) { busyRefusal(); return false; }
      const list = cycle();
      if (!list.length) throw new Error('There are no scenes to step through yet. Save one, or wait for the sound library to load.');
      const curId = S().lastApplied ?? S().selected;
      let i = list.findIndex(s => s.id === curId);
      i = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
      select(list[i].id);
      return recall(list[i].id);
    }

    const pageInfo = kind => {
      const total = kind === 'factory' ? filteredFactory().length : mine.length;
      const size = kind === 'factory' ? FACTORY_PAGE : MINE_PAGE;
      const pages = Math.max(1, Math.ceil(total / size));
      const page = Math.min(S()?.[kind === 'factory' ? 'factoryPage' : 'minePage'] || 0, pages - 1);
      return { page, pages, total, size };
    };
    function turnPage(kind, dir) {
      const { page, pages } = pageInfo(kind);
      const next = Math.max(0, Math.min(pages - 1, page + dir));
      setS({ [kind === 'factory' ? 'factoryPage' : 'minePage']: next });
      ui.status(`${kind === 'factory' ? 'Factory scenes' : 'My scenes'}: page ${next + 1} of ${pages}.`);
    }

    // ---- actions ---------------------------------------------------------------------------
    const isReady = s => s.device?.status === 'ready';
    const control = s => isReady(s) && s.device.mode === 'control';
    const idle = s => !s.scenes?.busy;
    const def = d => actions.define({ group: 'Scenes', ...d });
    // While First time 4 waits for its answer the test tone must stay the Bass: no scene changes the
    // sounds then. The press says why.
    const heardWait = () => { const why = heardWaitWhy(store.get()); if (why) throw new Error(why); };

    def({ id: 'scene.recall', label: 'Apply scene', enabled: s => control(s) && idle(s),
      run: ({ id } = {}) => { heardWait(); return recall(id); } });
    def({ id: 'scene.undoRecall', label: 'Undo recall (put back what you had)', enabled: s => control(s) && idle(s) && (s.scenes?.undoCount || 0) > 0,
      run: () => { heardWait(); return undoRecall(); } });
    def({ id: 'scene.saveCurrent', label: 'Save current as a scene', enabled: s => isReady(s) && idle(s),
      run: ({ name } = {}) => saveCurrent(name) });
    def({ id: 'scene.next', label: 'Next scene (applies it)', enabled: s => control(s) && idle(s), run: () => { heardWait(); return step(1); } });
    def({ id: 'scene.prev', label: 'Previous scene (applies it)', enabled: s => control(s) && idle(s), run: () => { heardWait(); return step(-1); } });
    def({ id: 'scene.delete', label: 'Delete saved scene', danger: 'confirm', external: false,
      confirmTitle: 'Delete this saved scene?', confirmLabel: 'Delete scene',
      confirmBody: 'This removes the scene from My scenes on this computer. Your Orba and its sounds are not changed. This cannot be undone.',
      enabled: s => idle(s) && mine.some(x => x.id === s.scenes?.selected),
      run: ({ id } = {}) => remove(id) });
    def({ id: 'scene.rename', label: 'Rename saved scene', enabled: s => idle(s), noKey: true,
      run: ({ id, name } = {}) => rename(id, name) });
    def({ id: 'scene.select', label: 'Preview a scene', burstMs: 100, noKey: true, run: ({ id } = {}) => {
      if (!select(id)) throw new Error('That scene was not found.');
      const sc = get(id);
      if (sc.kind === 'factory' && !sc.ready) { ui.status(`“${sc.name}” needs sounds that are not on your Orba, so it cannot be applied.`); return; }
      const n = plan(sc, store.get().device.state).lines.length;
      ui.status(n ? `“${sc.name}”: ${plural(n, 'thing')} will change. Press Apply scene to use it.` : `“${sc.name}”: your Orba already matches it.`);
    } });
    def({ id: 'scene.factoryPage.next', label: 'Factory scenes: next page', burstMs: 150,
      enabled: () => { const p = pageInfo('factory'); return p.page < p.pages - 1; }, run: () => turnPage('factory', 1) });
    def({ id: 'scene.factoryPage.prev', label: 'Factory scenes: previous page', burstMs: 150,
      enabled: () => pageInfo('factory').page > 0, run: () => turnPage('factory', -1) });
    def({ id: 'scene.minePage.next', label: 'My scenes: next page', burstMs: 150,
      enabled: () => { const p = pageInfo('mine'); return p.page < p.pages - 1; }, run: () => turnPage('mine', 1) });
    def({ id: 'scene.minePage.prev', label: 'My scenes: previous page', burstMs: 150,
      enabled: () => pageInfo('mine').page > 0, run: () => turnPage('mine', -1) });
    def({ id: 'scene.filter.readyOnly', label: 'Factory scenes: show only ready ones', run: () => {
      setS({ readyOnly: true, factoryPage: 0 }); ctx.settings?.save?.({ scenesReadyOnly: true });
      ui.status(`Showing only factory scenes that are ready on your Orba (${filteredFactory().length}).`);
    } });
    def({ id: 'scene.filter.all', label: 'Factory scenes: show all', run: () => {
      setS({ readyOnly: false, factoryPage: 0 }); ctx.settings?.save?.({ scenesReadyOnly: false });
      ui.status(`Showing all factory scenes (${filteredFactory().length}).`);
    } });
    def({ id: 'scene.tag', label: 'Factory scenes: filter by tag', run: ({ tag = '' } = {}) => {
      const t = typeof tag === 'string' ? tag.toLowerCase().slice(0, 40) : '';
      setS({ tag: t, factoryPage: 0 });
      ui.status(t ? `Showing factory scenes tagged “${t}” (${filteredFactory().length}).` : `Showing factory scenes with any tag (${filteredFactory().length}).`);
    } });

    // Pick something to preview once the library is in.
    const ensureSelection = () => { if (!get(S().selected)) select(defaultId()); };
    store.subscribe(ensureSelection, ['library']);
    ensureSelection();

    const coverFor = sc => {
      const p = sc?.coverFile ? lib().byFile.get(sc.coverFile) : null;
      return p?.cover ? `orbalib://img/${encodeURIComponent(p.cover)}` : null;
    };

    return {
      // lists
      factory: () => lib().list, filtered: filteredFactory, tags: () => lib().tags, mine: mineScenes, cycle, get,
      pageInfo, defaultId, defaultName, coverFor, isBusy: () => busy,
      // preview (no writes) and commands (use the actions from UI code so guards apply)
      plan: (id, ds) => { const sc = typeof id === 'string' ? get(id) : id; return sc ? plan(sc, ds || store.get().device.state) : null; },
      /** What "Undo recall" would put back right now (no writes), or null when there is nothing. */
      undoPreview: () => {
        const pre = undoStack.at(-1);
        if (!pre) return null;
        const sc = snapshotScene({ ...pre, id: 'undo', name: `Before “${pre.sceneName}”` }, 'undo');
        return { sceneName: pre.sceneName, savedAt: pre.savedAt, ...plan(sc, store.get().device.state) };
      },
      select, recall, undoRecall, saveCurrent, rename, remove, identify,
      FACTORY_PAGE, MINE_PAGE, QNAMES, SCENE_PARTS,
    };
  },
};
