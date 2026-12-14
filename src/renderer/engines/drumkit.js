// My drum kit (key D): pick a sound for each of the Orba's 8 drum pads, then put the whole kit on the Orba
// (docs/SOUND-TRANSFER-SPEC.md §3.5). The screen is views/drumkit.js (its model drumkitscreen.js); this engine holds
// the state (store.drumKit), the picks (the recipe), the actions and the runs. Every run goes through the one sound
// transfer of this window (ctx.engines.addsound.transfer: its latch, confirmations, Connect check, hold and
// markers), so a kit run and a Bass run can never overlap.
//   start  the 8 pads and the sound each will play (unpicked pads keep the Orba 2 Drum sound);
//   pick   one pad's sound: Orba drums (a COPY of an Artiphon factory drum WAV on this PC, sent as the user's own
//          sound: never a new factory reference), Built-in, My sounds or a folder; Hear plays it as the pad will get
//          it (silence cut, at most 4 s, mono, 48 kHz); Use this sound or Keep moves on to the next pad;
//   kit    Put my kit on my Orba: ONE question, then (read only) the listing when the app does not know this Orba
//          yet, the kit built from the template (core/drumkit.js buildDrumKit, its byte gate), sent (the factory
//          sounds checked on the Orba first, the WAVs first and the kit last, each file read back, never
//          overwriting), then loaded (03@0026 + commit 03@0022 only);
//   done   Keep my kit, or put the old Drum sound back (a stock kit only).
// The picks (source, file, name and the cut WAV of each pad) are kept on this PC (userData/drumkits), so the next
// visit starts from the last kit. Every kit that is sent gets a new name (MyKit1, MyKit2 ...): nothing is replaced.
// Notes go to the Orba only through device.sendToPart, and Stop all sound (panicNow in app.js) ends them.
import { PAD_COUNT, padNote, padOfNote, padNameFrom, nextKitName, buildDrumKit, padSoundFromMono, mockFactoryDrums, DRUM_PRESETS, isUserKitFile, ORBA_PAD_SOUNDS } from '../../core/drumkit.js';
import { MOCK_LISTING, mockBytes } from '../../core/starters.js';
import { mockFactoryList, MOCK_FACTORY_LIST_FILE } from '../../core/mock.js';
import { decodeToMono48k, createPreview } from '../audio.js';
import { BUILTIN, builtinSamples } from '../padsounds.js';
import { sampleLabel, tapIsDrum, toBase64, fromBase64, newId } from '../padsmodel.js';
import { SAFETY_LINE, CONNECT_OPEN_WHY } from './addsound.js';
import stock from '../../core/vendor/stock-library.json' with { type: 'json' };
import { screenOf, sourcesFor, FOLDER_KEYS, KIT_NOT_TRIED_SHORT, KIT_LOADED_BEFORE_SHORT, KIT_RESTART_WARNING, KIT_RESTART_WARNING_AFTER, PUT_ON, pickCount, FAILED_WHY, lastTryLine } from '../drumkitscreen.js';
export { screenOf } from '../drumkitscreen.js';

const NOTE_MS = 450, VELOCITY = 100;
const AREA = 'drumkits', KIT_FILE = 'current.json', RECIPE_FILE = 'recipe.json';
const padFile = id => `pad-${id}.txt`;
const PAD_FILE_RE = /^pad-([a-z0-9]{6,32})\.txt$/;
const ID_RE = /^[a-z0-9]{6,32}$/;
const PICK_SOURCES = new Set(['orba', 'builtin', 'mine', 'file', 'pcpads']);
const latin1 = b => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
const toU8 = b => (b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : Uint8Array.from(b ?? []));
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const unb64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
const norm = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
/** A Drum-name read after a load that got no answer is tried once more after this pause. */
const NAME_RETRY_MS = 400;
const words = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Simulated Orba only (a MockFs): the stand-in factory drum sounds the kit template plays, with the factory flag,
 * and the simulated factory list rewritten to name them too (same line count). -> false when there is no fs.
 */
export function seedMockDrums(fs) {
  if (!fs?.addFile) return false;
  const drums = mockFactoryDrums();
  for (const f of drums) fs.addFile(f.dir, f.name, f.bytes, { factory: true });
  const listNode = fs.get(MOCK_FACTORY_LIST_FILE.dir, MOCK_FACTORY_LIST_FILE.name);
  if (listNode) {
    const own = latin1(listNode.data).split('\r\n').filter(l => l && !/\\MockFactory\\Fill\\/.test(l)).map(l => l.replace(/^\.\\Root/, '').replace(/\\/g, '/'));
    fs.addFile(MOCK_FACTORY_LIST_FILE.dir, MOCK_FACTORY_LIST_FILE.name, mockFactoryList([...own.filter(p => p !== '/.factorySamplesLoaded'), ...drums.map(f => `${f.dir}/${f.name}`)]), { factory: true });
  }
  return true;
}

/** A saved pick, checked: { id, source, name, file, seconds } or null. */
export function cleanPick(p) {
  if (!p || typeof p !== 'object' || !ID_RE.test(String(p.id ?? '')) || !PICK_SOURCES.has(p.source)) return null;
  const name = words(p.name, 60);
  if (!name) return null;
  const s = Number(p.seconds);
  return { id: p.id, source: p.source, name, file: words(p.file, 200), seconds: Number.isFinite(s) && s > 0 && s <= 4 ? s : null };
}
/** The recipe's key: which picks a built kit was made from (each pick has its own id). */
export const recipeKey = picks => Array.from({ length: PAD_COUNT }, (_, k) => picks?.[k]?.id || '-').join(',');
/** A made sound's sample at its own pitch (<stem>0_<hex>.wav; else the lowest number it has), as the Pads screen takes it. */
function mineSample(id, samples) {
  if (!samples || typeof samples !== 'object') return null;
  const stem = String(id).split('_')[0];
  let best = null, bestK = Infinity;
  for (const [name, b] of Object.entries(samples)) {
    if (!name.startsWith(stem)) continue;
    const k = Number(name.slice(stem.length).split('_')[0]);
    if (Number.isInteger(k) && k < bestK) { best = b; bestK = k; }
  }
  return best ? toU8(best) : null;
}

/**
 * The engine, with what it uses passed in (the tests pass fakes): decode(bytes) -> { mono } (48 kHz floats),
 * makePreview() -> { playSequence(items), stop() }.
 */
export async function installDrumKit(ctx, { decode = decodeToMono48k, makePreview = () => createPreview() } = {}) {
  const { store, device, actions, ui, host = {} } = ctx;
  const flags = ctx.flags || {};
  const mock = !!flags.mock;
  const realOrba = !mock || !!flags.mockGates;
  const quiet = !!flags.screenshot;
  const persist = !mock && !!ctx.settings;
  const canSave = !mock && !!host.data?.write;
  const ae = () => ctx.engines?.addsound;
  const pads = () => ctx.engines?.pads || null;
  const log = m => console.log('[drumkit]', m);
  let memMarks = {};
  const marks = () => (persist ? { ...(ctx.settings.get()?.drumKit || {}) } : { ...memMarks });
  const mark = patch => {
    const next = { ...marks(), ...patch };
    if (persist) ctx.settings.save({ drumKit: next }); else memMarks = next;
    setD({ marks: next });
  };
  const D = () => store.get().drumKit || {};
  const setD = patch => store.set({ drumKit: { ...D(), ...patch } });
  store.set({ drumKit: { phase: 'idle', screen: 'start', picks: Array(PAD_COUNT).fill(null), picking: null, returnTo: null, src: null, rows: [], sel: -1,
    loading: false, listNote: '', busyPick: '', note: '', progress: '', error: '', last: null, kit: null, marks: marks(), hasOrbaDrums: false, pcPads: false, pcPadsKnown: false } });

  // ---- the picks (the recipe) and their cut WAVs ------------------------------------------------------
  const wavs = new Map();   // pick id -> the pad's WAV bytes
  const saveRecipe = async () => { if (!canSave) return; try { await host.data.write(AREA, RECIPE_FILE, JSON.stringify({ v: 1, pads: D().picks })); } catch (e) { log(`recipe not saved: ${e.message}`); } };
  async function wavOf(id) {
    if (wavs.has(id)) return wavs.get(id);
    if (mock || !host.data?.read) return null;
    let t = null;
    try { t = await host.data.read(AREA, padFile(id)); } catch { t = null; }
    if (!t) return null;
    const b = fromBase64(t);
    wavs.set(id, b);
    return b;
  }
  async function tidyPadFiles() {
    if (!canSave || !host.data?.list || !host.data?.remove) return;
    const keep = new Set(D().picks.filter(Boolean).map(p => p.id));
    let names = [];
    try { names = await host.data.list(AREA); } catch { return; }
    for (const n of names) { const id = PAD_FILE_RE.exec(n)?.[1]; if (id && !keep.has(id)) { try { await host.data.remove(AREA, n); } catch { /* next time */ } wavs.delete(id); } }
  }
  async function setPicks(next) {
    setD({ picks: next, error: '' });
    await saveRecipe();
    tidyPadFiles().catch(e => log(`tidy: ${e.message}`));
  }
  /** A new pick from a pad sound ({ wav, seconds }): its WAV is kept on this PC first. */
  async function newPick(source, name, file, ps) {
    const id = newId();
    wavs.set(id, ps.wav);
    if (canSave) await host.data.write(AREA, padFile(id), toBase64(ps.wav));
    return cleanPick({ id, source, name, file, seconds: ps.seconds });
  }

  // ---- the kit that was built (one at a time): memory, and on a real run userData/drumkits/current.json -------
  let kitMem = null;
  const summary = k => (k ? { title: k.title, presetName: k.presetName, pads: k.pads.map(p => ({ index: p.index, pad: p.index + 1, name: p.name })), totalBytes: k.totalBytes, sentAt: k.sentAt ?? null, recipeKey: k.recipeKey ?? null, failedAt: k.failedAt ?? null, failedWhy: k.failedWhy ?? null } : null);
  const saveKit = async kit => {
    if (!canSave) return;
    const json = { presetName: kit.presetName, title: kit.title, presetBytes: b64(kit.presetBytes), samples: Object.fromEntries([...kit.samples].map(([n, b]) => [n, b64(b)])), pads: kit.pads.map(p => ({ index: p.index, name: p.name })), sentAt: kit.sentAt ?? null, recipeKey: kit.recipeKey ?? null, failedAt: kit.failedAt ?? null, failedWhy: kit.failedWhy ?? null };
    try { await host.data.write(AREA, KIT_FILE, JSON.stringify(json)); } catch (e) { log(`kit not saved: ${e.message}`); }
  };
  // A file of this kit on the Orba that is not the one this PC has (other bytes, another file in its folder) or is gone:
  // every press would fail the same way, so the kit is forgotten and the next press sends the picks as a new kit (new
  // names; the old name stays taken in marks.kitNames). Never for a factory sound: a new kit would not help there.
  const OWN_FILE_RE = /\/Presets\/Drum\/|\/SamplePools\/User\/UserDrums_/;
  const WRONG_FILE_RE = /different bytes|not this pad.s sound|exists as a FILE|is already on the Orba, but this is a new kit|is not on the Orba; nothing loaded|not byte-identical/;
  const kitFileWrong = e => { const m = String(e?.message || ''); return WRONG_FILE_RE.test(m) && OWN_FILE_RE.test(m); };
  async function forgetKit() {
    kitMem = null;
    setD({ kit: null });
    if (canSave && host.data?.remove) { try { await host.data.remove(AREA, KIT_FILE); } catch (e) { log(`kit not removed: ${e.message}`); } }
  }
  if (!mock && host.data?.read) {
    try {
      const t = await host.data.read(AREA, RECIPE_FILE);
      const j = t ? JSON.parse(t) : null;
      if (Array.isArray(j?.pads)) setD({ picks: Array.from({ length: PAD_COUNT }, (_, k) => cleanPick(j.pads[k])) });
    } catch (e) { log(`recipe not read: ${e.message}`); }
    try {
      const t = await host.data.read(AREA, KIT_FILE);
      if (t) {
        const j = JSON.parse(t);
        const samples = new Map(Object.entries(j.samples || {}).map(([n, v]) => [n, unb64(v)]));
        kitMem = { title: j.title, presetName: j.presetName, presetBytes: unb64(j.presetBytes), samples, sentAt: j.sentAt ?? null, recipeKey: j.recipeKey ?? null,
          failedAt: typeof j.failedAt === 'string' ? j.failedAt : null, failedWhy: Object.hasOwn(FAILED_WHY, j.failedWhy ?? '') ? j.failedWhy : null, pads: (j.pads || []).map(p => ({ ...p, pad: p.index + 1 })) };
        kitMem.totalBytes = kitMem.presetBytes.length + [...samples.values()].reduce((n, b) => n + b.length, 0);
        setD({ kit: summary(kitMem) });
      }
    } catch (e) { log(`kit not read: ${e.message}`); }
  }

  // ---- what this PC offers: Artiphon's factory drums, and the Pads screen's 8 sounds -------------------------
  let orbaFiles = null;   // [{ pool, sub, file }] of the drum folders, or null when the library is not on this PC
  async function readOrbaFiles() {
    let r = null;
    try { r = await host.pads?.listFactory?.(); } catch { r = null; }
    orbaFiles = r && !r.missing && Array.isArray(r.files) ? r.files.filter(f => /drum/i.test(String(f.sub))) : null;
    if (orbaFiles && !orbaFiles.length) orbaFiles = null;
    setD({ hasOrbaDrums: !!orbaFiles });
  }
  const pcPadsReady = () => { const p = pads(); try { return !!p && typeof p.padSamples === 'function' && p.pads().length === PAD_COUNT && p.pads().every(x => x.status === 'ok'); } catch { return false; } };
  const syncPcPads = () => setD({ pcPads: pcPadsReady(), pcPadsKnown: !!pads() });
  try { pads()?.subscribe?.(ev => { if (ev?.type === 'change') syncPcPads(); }); } catch { /* no Pads screen */ }
  Promise.resolve(pads()?.started).then(syncPcPads, syncPcPads);
  await readOrbaFiles();

  // ---- the Orba's own pads: a tap on the Drum part opens that pad (real Orba only: the simulated one plays a demo) ----
  if (!mock) {
    device.on?.('midi', d => {
      if (!d || (d[0] & 0xf0) !== 0x90 || !d[2]) return;
      const st = device.state || {};
      if (!tapIsDrum(d[0] & 0x0f, { midiMode: st.midiMode ?? 0, drumActive: st.activePart === 3 })) return;
      if (store.get().ui?.view !== 'drumkit') return;
      const sc = screenOf(D());
      if (sc !== 'start' && sc !== 'pick') return;
      const pad = padOfNote(d[1]);
      // On a pick screen only ANOTHER pad jumps: a tap on this pad (to hear it) or while a pick is being kept changes nothing.
      if (sc === 'pick' && (pad - 1 === D().picking || D().busyPick)) return;
      if (pad) openPick(pad, { returnTo: sc === 'pick' ? D().returnTo : null }).catch(e => ui.status(e.message, 'warn'));
    });
  }

  // ---- notes (Play pad n: not on the screens; Stop all sound ends them) -------------------------------------
  const sounding = new Map();   // note -> timer
  // A note-off the Orba cannot take now (a file transfer holds it): ask for all notes off, which a hold keeps for its end.
  const noteOff = n => { let ok = false; try { ok = device.sendToPart('drum', [0x80, n, 0]) !== false; } catch { /* port gone */ } if (!ok) { try { device.panic?.(); } catch { /* no ports */ } } };
  function stopNotes() {
    for (const [n, t] of sounding) { clearTimeout(t); noteOff(n); }
    sounding.clear();
  }
  function playPad(pad) {
    const note = padNote(pad);
    if (!note) throw new Error('There are 8 pads.');
    if (sounding.has(note)) { clearTimeout(sounding.get(note)); sounding.delete(note); noteOff(note); }
    const sent = device.sendToPart('drum', [0x90, note, VELOCITY]);
    if (!sent) throw new Error('The Orba is busy or not connected, so nothing was played.');
    sounding.set(note, setTimeout(() => { sounding.delete(note); noteOff(note); }, NOTE_MS));
    ui.status(`Played pad ${pad}.`);
  }

  // ---- Hear: on this PC, the sound as the pad will get it ------------------------------------------------------
  let preview = null;
  const stopHear = () => { try { preview?.stop?.(); } catch { /* none */ } };
  function hearSound(ps) {
    if (quiet) return true;
    try { preview ||= makePreview(); } catch (e) { log(`preview: ${e.message}`); throw new Error('Sound on this PC is not available.'); }
    preview.playSequence([{ buffer: ps.mono, rate: 1, dur: ps.seconds }]);
    return true;
  }

  // ---- what blocks a run ------------------------------------------------------------------------------
  const transfer = () => ae()?.transfer || null;
  const expectedVersion = () => { try { return ae()?.orba?.()?.expectedVersion ?? null; } catch { return null; } };
  const orbaKnown = () => { try { return !!ae()?.orba?.()?.item?.ok; } catch { return false; } };
  // The checklist's words for a kit, with what to do (the app does the listing itself: 'orba' is never said here).
  const KIT_WORDS = {
    backup: 'First make a backup of your Orba, once: close this app, then double-click Back up my Orba in the app folder (it takes about a minute). Then start the app again.',
    // Only when the check saw Connect open (a check that could not run keeps its own words).
    connect: why => (why === CONNECT_OPEN_WHY ? `Artiphon Connect is open. Close it. Within 10 seconds, ${PUT_ON} comes back here.` : why),
  };
  const kitWords = item => (typeof KIT_WORDS[item.id] === 'function' ? KIT_WORDS[item.id](item.why) : KIT_WORDS[item.id] || item.why);
  /** Why a kit run cannot start now (plain words with what to do), or null. kind: 'send' | 'load' | null. */
  function blocker(kind, { except = [], own = false } = {}) {
    const s = store.get(), t = transfer();
    if (!t) return 'The sound transfer is not ready yet.';
    if (s.device?.status !== 'ready') return 'Plug in your Orba 2 and turn it on.';
    if (t.stopped) return `${t.stopped} Open My sounds (A) and press Check the Orba first.`;
    if (t.busy || (!own && D().phase && D().phase !== 'idle')) return 'Another sound transfer is running. Wait for it to end.';
    const p = s.addSound?.job?.phase;
    if (p && p !== 'idle') return 'My sounds is busy with a sound. Wait for it to end.';
    if (s.device?.mode !== 'control') return `The Orba is read-only now: ${s.device?.modeReason || 'control is paused'}.`;
    const side = ae()?.sideBusy?.();
    if (side) return side;
    if (realOrba && kind) {
      try {
        const pf = ae()?.preflight?.();
        const item = (pf?.auto || []).find(it => it.needsFor?.[kind] && !it.ok && !except.includes(it.id));
        if (item) return kitWords(item);
        const w = pf?.whyNot?.(kind, { except });
        if (w) return w;
      } catch (e) { return e.message; }
    }
    return null;
  }
  // The Artiphon Connect check (My sounds runs it only while My sounds shows): here when this screen shows, every 10 s
  // while it shows and nothing runs, and just before the question, so "Connect is open" shows in the main button's place.
  const recheckConnect = async () => { try { await ae()?.recheckConnect?.(); } catch (e) { log(`connect check: ${e?.message || e}`); } };
  let connectTimer = null;
  function connectWatch(on) {
    if (!realOrba || on === !!connectTimer) return;
    clearInterval(connectTimer);
    connectTimer = null;
    if (!on) return;
    recheckConnect();
    connectTimer = setInterval(() => {
      const p = store.get().addSound?.job?.phase;
      if (D().phase === 'idle' && !transfer()?.busy && (!p || p === 'idle')) recheckConnect();
    }, 10000);
    connectTimer?.unref?.();
  }

  // ---- the pick screen ---------------------------------------------------------------------------------
  let listSeq = 0;
  const firstSource = () => (D().hasOrbaDrums ? 'orba' : 'builtin');
  async function openPick(pad, { returnTo = null } = {}) {
    if (!(pad >= 1 && pad <= PAD_COUNT)) throw new Error('There are 8 pads.');
    if (D().phase && D().phase !== 'idle') throw new Error('Wait: the Orba is busy.');
    stopHear();
    const src = sourcesFor({ hasOrbaDrums: D().hasOrbaDrums }).some(s => s.key === D().src) ? D().src : firstSource();
    setD({ screen: 'pick', picking: pad - 1, returnTo, src, rows: [], sel: -1, listNote: '', busyPick: '' });
    ui.status(`Pad ${pad} of 8: pick a sound.`);
    await loadRows(src);
  }
  /** The rows of one source: [{ kind, name, where, ... }] and a note when it is empty. */
  async function listSource(key) {
    if (key === 'orba') {
      if (!orbaFiles) return { rows: [], note: 'The Artiphon sound library is not on this PC, so there are no Orba drums to pick. Built-in has drum sounds made by this app.' };
      const own = ORBA_PAD_SOUNDS.find(o => o.index === D().picking);
      // Another sound with a name an Orba 2 Drum pad has ("Snare") is "Other snare", so no two rows read the same.
      const padNames = new Set(ORBA_PAD_SOUNDS.map(o => o.name.toLowerCase()));
      const rows = orbaFiles.map(f => {
        const at = ORBA_PAD_SOUNDS.find(o => o.file === f.file && o.sub === f.sub);
        const label = sampleLabel(f.file);
        const name = at ? at.name : padNames.has(label.toLowerCase()) ? `Other ${label.toLowerCase()}` : label;
        return { kind: 'orba', pool: f.pool, sub: f.sub, file: f.file, name, where: at ? `Orba 2 Drum, pad ${at.pad}` : 'Orba drum sound', own: !!own && own.file === f.file };
      });
      rows.sort((a, b) => (b.own - a.own) || a.name.localeCompare(b.name, undefined, { numeric: true }));
      return { rows };
    }
    if (key === 'builtin') return { rows: BUILTIN.map(b => ({ kind: 'builtin', id: b.id, name: b.name, where: 'Made by this app' })) };
    if (key === 'mine') {
      let list = [];
      try { list = (await host.sounds?.list?.()) || []; } catch { list = []; }
      const rows = list.map(s => ({ kind: 'mine', id: s.id, name: words(s.manifest?.title, 60) || String(s.id).split('_')[0], where: 'My sounds' }));
      return { rows, note: rows.length ? '' : 'No sounds made in My sounds yet.' };
    }
    if (FOLDER_KEYS.includes(key)) {
      let res = null;
      if (mock) res = MOCK_LISTING[key] || { files: [] };
      else { try { res = await host.listAudio(key); } catch { return { rows: [], note: 'This folder could not be read.' }; } }
      const rows = (Array.isArray(res?.files) ? res.files : []).map(f => ({ kind: 'file', token: f.token, name: f.name, ext: f.ext, where: f.where || '', seconds: f.seconds ?? null }));
      return { rows, note: rows.length ? '' : 'No sound files in this folder.' };
    }
    return { rows: [], note: '' };
  }
  async function loadRows(key) {
    if (!sourcesFor({ hasOrbaDrums: D().hasOrbaDrums }).some(s => s.key === key)) throw new Error('There is no such place to pick from.');
    const my = ++listSeq;
    setD({ src: key, rows: [], sel: -1, loading: true, listNote: '' });
    const r = await listSource(key);
    if (my !== listSeq) return;
    const k = D().picking, cur = D().picks[k];
    // The pad's own sound is chosen first in Orba drums when the pad is not changed.
    const sel = r.rows.findIndex(x => x.kind === 'orba' && !cur && x.own);
    setD({ rows: r.rows, sel, loading: false, listNote: r.note || (r.rows.length ? `${r.rows.length} sound${r.rows.length === 1 ? '' : 's'}. Pick one, press Hear to try it, then press Use this sound.` : '') });
  }
  /** A row's sound as floats (48 kHz mono), before the cut. */
  async function rowMono(row) {
    if (row.kind === 'builtin') { const x = builtinSamples(row.id); if (!x) throw new Error('This sound is not here.'); return x; }
    let bytes = null;
    if (row.kind === 'orba') bytes = await host.pads?.readFactory?.(row.pool, row.sub, row.file);
    else if (row.kind === 'mine') { let r = null; try { r = await host.sounds?.read?.(row.id); } catch { r = null; } bytes = mineSample(row.id, r?.samples); }
    else if (row.kind === 'file') {
      if (mock) bytes = mockBytes(row.token);
      else {
        const r = await host.openListedAudio(row.token);
        if (r?.refused) throw new Error(r.refused.text || 'This file could not be opened.');
        bytes = r?.bytes ?? null;
      }
    }
    if (!bytes?.length) throw new Error('This sound could not be read on this PC.');
    return (await decode(toU8(bytes))).mono;
  }
  const said = (e, fallback) => String(e?.message || fallback).replace(/^refused: /, '').replace(/^./, c => c.toUpperCase());
  const rowKey = r => `${r.kind}:${r.id ?? r.token ?? `${r.pool}/${r.sub}/${r.file}`}`;
  const cutCache = new Map();
  /** A row as the pad will get it: { wav, mono, seconds } (padSoundFromMono). */
  async function padSoundOf(row) {
    const key = rowKey(row);
    if (cutCache.has(key)) return cutCache.get(key);
    let ps;
    try { ps = padSoundFromMono(await rowMono(row)); } catch (e) { throw new Error(`${said(e, 'This sound could not be used.')}${/\.$/.test(said(e, '')) ? '' : '.'} Pick another one.`); }
    if (cutCache.size > 24) cutCache.delete(cutCache.keys().next().value);
    cutCache.set(key, ps);
    return ps;
  }
  const selected = () => { const d = D(); return Number.isInteger(d.sel) && d.sel >= 0 ? d.rows[d.sel] || null : null; };
  async function hear() {
    const row = selected();
    if (!row) throw new Error('Pick a sound in the list first.');
    const ps = await padSoundOf(row);
    hearSound(ps);
    ui.status(`Playing ${row.name} as the pad will play it (${ps.seconds.toFixed(1)} s).`);
    return ps;
  }
  /** After Use or Keep: the next pad, or the kit (after pad 8, or when the pad was opened from the kit). */
  async function moveOn() {
    const d = D();
    if (d.returnTo === 'kit' || d.picking >= PAD_COUNT - 1) { setD({ screen: 'kit', picking: null, returnTo: null, rows: [], sel: -1 }); return; }
    await openPick(d.picking + 2, { returnTo: d.returnTo });
  }
  async function useSound() {
    const d = D(), row = selected(), k = d.picking;
    if (!(k >= 0 && k < PAD_COUNT)) throw new Error('Pick a pad first.');
    if (!row) throw new Error('Pick a sound in the list first.');
    stopHear();
    setD({ busyPick: `Getting ${row.name} ready…` });
    try {
      const next = [...d.picks];
      // The pad's own Orba 2 Drum sound: the pad simply keeps it (it stays a factory sound of the kit).
      if (row.kind === 'orba' && row.file === ORBA_PAD_SOUNDS[k].file) next[k] = null;
      else {
        const ps = await padSoundOf(row);
        const file = row.kind === 'file' ? `${row.name}${row.ext ? `.${row.ext}` : ''}` : row.kind === 'orba' ? row.file : row.kind === 'builtin' ? `Built-in: ${row.name}` : `My sounds: ${row.name}`;
        next[k] = await newPick(row.kind, row.name, file, ps);
      }
      await setPicks(next);
      ui.status(`Pad ${k + 1}: ${next[k] ? next[k].name : ORBA_PAD_SOUNDS[k].name}.`);
    } finally { setD({ busyPick: '' }); }
    await moveOn();
  }
  async function keepPad() {
    const k = D().picking;
    if (!(k >= 0 && k < PAD_COUNT)) throw new Error('Pick a pad first.');
    stopHear();
    ui.status(`Pad ${k + 1} keeps ${D().picks[k]?.name || ORBA_PAD_SOUNDS[k].name}.`);
    await moveOn();
  }
  function back() {
    stopHear();
    const d = D();
    setD({ screen: d.screen === 'pick' && d.returnTo === 'kit' ? 'kit' : 'start', picking: null, returnTo: null, rows: [], sel: -1, error: '' });
  }

  // ---- the start screen: the Pads screen's 8 sounds in one press ---------------------------------------
  async function fromPcPads() {
    const p = pads();
    if (!pcPadsReady()) throw new Error('The Pads screen (Alt+0) does not have 8 sounds yet.');
    const set = words(p.currentSet?.()?.name, 40) || 'PC pads';
    const list = p.pads();
    const next = Array(PAD_COUNT).fill(null);
    // Each sound is checked first, so a silent one changes nothing.
    const cuts = [];
    for (let k = 0; k < PAD_COUNT; k++) {
      const slot = list[k]?.slot;
      if (slot?.kind === 'factory' && slot.file === ORBA_PAD_SOUNDS[k].file) { cuts.push(null); continue; }
      const x = p.padSamples(k);
      try { cuts.push(padSoundFromMono(x)); } catch (e) { throw new Error(`Pad ${k + 1} on the Pads screen (${words(slot?.name, 40) || 'its sound'}): ${said(e, 'it cannot be used')}. Nothing was changed.`); }
    }
    // Picks there now go: asked once, as Clear all pads asks.
    if (pickCount(D())) {
      const ok = await ui.confirm({ title: 'Use your PC pads’ sounds?', body: `All 8 pads get the sounds of your PC pads (${set}). Your picks now go. Nothing on your Orba changes.`, confirmLabel: 'Use my PC pads’ sounds', cancelLabel: 'Not now', danger: false });
      if (!ok) { ui.status('Kept.'); return; }
    }
    for (let k = 0; k < PAD_COUNT; k++) if (cuts[k]) next[k] = await newPick('pcpads', words(list[k].slot?.name, 60) || `Pad ${k + 1}`, `PC pads: ${set}`, cuts[k]);
    await setPicks(next);
    setD({ screen: 'kit', picking: null, returnTo: null });
    const n = next.filter(Boolean).length;
    ui.status(n ? `${n} pad${n === 1 ? '' : 's'} now play${n === 1 ? 's' : ''} the sounds of your PC pads (${set}).` : 'Your PC pads play the Orba 2 Drum sounds already, so no pad changed.');
  }
  async function clearAll() {
    const ok = await ui.confirm({ title: 'Clear all 8 pads?', body: 'Your picks go. All 8 pads play the Orba 2 Drum sound again. Nothing on your Orba changes.', confirmLabel: 'Clear all pads', cancelLabel: 'Not now', danger: false });
    if (!ok) { ui.status('Kept.'); return; }
    await setPicks(Array(PAD_COUNT).fill(null));
    ui.status('All 8 pads play the Orba 2 Drum sound again.');
  }

  // ---- the run: Put my kit on my Orba ----------------------------------------------------------------
  const stepText = p => {
    const l = p?.label ? String(p.label) : '';
    // How far, only while a file is sent or read back (a check's own reads are not part of the kit).
    const pct = p?.bytesTotal > 0 && p.bytesDone > 0 && (p.phase === 'write' || p.phase === 'verify') ? ` (${Math.min(100, Math.round((100 * p.bytesDone) / p.bytesTotal))} %)` : '';
    return l ? `${l}${pct}` : '';
  };
  // As every Add sound run: main knows a transfer runs (the close question names it, reload keys wait) and the PC stays awake.
  const setBusy = text => { try { host.setBusy?.(text)?.catch?.(() => {}); } catch { /* best effort */ } };
  const keepAwake = on => { try { host.keepAwake?.(on)?.catch?.(() => {}); } catch { /* best effort */ } };
  // My sounds is told each kit run (its kind and kit), and syncs the stop latch when it ends: a kit step that stopped
  // early shows there at once, with Check the Orba, as a Bass run's stop does (not only after a replug).
  const tellMySounds = (fnName, arg) => { try { ae()?.[fnName]?.(arg); } catch (e) { log(`${fnName}: ${e?.message || e}`); } };
  async function step(phase, note, busyText, kind, title, fn) {
    setD({ phase, note, progress: '' });
    ui.status(note);
    setBusy(busyText);
    // Awake again for each send and load: the listing before them turns keep-awake off at its end (main's is not counted).
    if (kind) { keepAwake(true); tellMySounds('kitRunStarted', { kind, title }); }
    try { return await fn(info => setD({ progress: stepText(info) })); }
    finally { setBusy(null); if (kind) tellMySounds('kitRunEnded'); }
  }
  async function waitReady(ms = 15000) {
    for (let t = 0; t < ms; t += 50) {
      const s = store.get(), tr = transfer();
      if (s.device?.status === 'ready' && s.device?.mode === 'control' && tr && !tr.busy) return true;
      await new Promise(r => setTimeout(r, 50));
    }
    return false;
  }
  const drumNow = () => store.get().device?.state?.drumName || '';
  /** The stock kit file whose name the Orba showed (the way back), or null. */
  function stockFileFor(name) {
    const want = norm(name);
    if (!want) return null;
    for (const p of stock.presets.drum || []) if (norm(p.name) === want || norm(String(p.filename).replace(/_[0-9a-f]{32}\.artipreset$/i, '')) === want) return p.filename;
    return null;
  }
  /** Build a new kit from the picks (a new name; the byte gate runs inside buildDrumKit and again in the transfer). */
  async function makeKit(key) {
    const picks = D().picks;
    const kitPads = [];
    for (let k = 0; k < PAD_COUNT; k++) {
      const p = picks[k];
      if (!p) continue;
      const wav = await wavOf(p.id);
      if (!wav) throw new Error(`Pad ${k + 1}'s sound (${p.name}) is no longer on this PC. Pick it again.`);
      kitPads.push({ index: k, name: padNameFrom(p.name, k + 1), wav });
    }
    if (!kitPads.length) throw new Error('Change at least one pad first.');
    // Taken: the Drum kits the last List what is on my Orba saw, and every kit name this app started to send
    // (marks.kitNames), so a second kit gets MyKit2 even when the Orba was not listed again in between.
    const taken = [...(store.get().addSound?.orbaFiles?.parts?.drum || []).map(f => String(f).replace(/_[0-9a-f]{32}\.artipreset$/i, '')), ...(marks().kitNames || [])];
    const kit = buildDrumKit({ name: nextKitName(taken), pads: kitPads });
    kit.recipeKey = key;
    kit.sentAt = null;
    kitMem = kit;
    setD({ kit: summary(kit) });
    await saveKit(kit);
    return kit;
  }
  let warnedThisRun = false;
  /** The ONE question before the run. -> true for yes. */
  async function ask(kit, plan, { needList, needSend, before, back }) {
    const n = kit.pads.length, kb = Math.max(1, Math.round(plan.totalBytes / 1024));
    // A kit whose last load did not work: said first, and the whole restart warning again (never the short one).
    const failed = !!kit.failedAt;
    const warning = marks().firstKitLoadAt ? (warnedThisRun && !failed ? KIT_LOADED_BEFORE_SHORT : KIT_RESTART_WARNING_AFTER) : (warnedThisRun && !failed ? KIT_NOT_TRIED_SHORT : KIT_RESTART_WARNING);
    const lines = [
      failed ? lastTryLine(kit.title, kit.failedWhy) : '',
      needList ? 'First the app reads what is on your Orba (about 20 seconds). That only reads.' : '',
      needSend ? `${needList ? 'Then it' : 'The app'} sends ${plan.wavs.length + 1} new files to your Orba (${kb} KB): your kit ${kit.title} and the sound${n === 1 ? '' : 's'} of the ${n} pad${n === 1 ? '' : 's'} you changed. Each file is read back to check it. Nothing on your Orba is changed or removed.`
        : `${kit.title} is on your Orba already, so nothing is sent.`,
      `Then ${kit.title} becomes your Drum sound. ${back ? `Your Drum sound now is ${before}: after, you can put it back.` : `Your Drum sound now is ${before || 'not known'}. It cannot be put back from here after: pick a Drum sound on the Sounds screen (F2) then.`}`,
      warning,
      warnedThisRun ? '' : SAFETY_LINE,
    ].filter(Boolean);
    const body = ui.h ? lines.map((t, i) => ui.h('span', { style: { display: 'block', marginTop: i ? '10px' : '0' } }, t)) : lines.join(' ');
    const title = failed ? `Try ${kit.title} again?` : needSend ? 'Put your kit on your Orba?' : `Load ${kit.title} as your Drum sound?`;
    const ok = await ui.confirm({ title, body, confirmLabel: failed ? `Try ${kit.title} again` : needSend ? PUT_ON : `Load ${kit.title}`, cancelLabel: 'Not now' });
    if (ok) warnedThisRun = true;
    return !!ok;
  }
  async function putOn({ yes = null } = {}) {
    stopNotes(); stopHear();
    const picks = D().picks;
    if (!pickCount(D())) throw new Error('Change at least one pad first: click it.');
    const key = recipeKey(picks);
    let kit = kitMem && kitMem.recipeKey === key ? kitMem : null;
    if (kit?.sentAt && norm(drumNow()) === norm(kit.title)) throw new Error(`${kit.title} is your Drum sound already.`);
    if (realOrba) await recheckConnect();
    const why = blocker(kit?.sentAt ? 'load' : 'send', { except: ['orba'] });
    if (why) throw new Error(why);
    if (!kit) kit = await makeKit(key);
    let plan = transfer().planKit(kit);   // the byte gate, before the question
    const needList = realOrba && !orbaKnown();
    const needSend = !kit.sentAt;
    const before = drumNow(), back = stockFileFor(before);
    const ok = yes ?? await ask(kit, plan, { needList, needSend, before, back });
    if (!ok) { ui.status('Nothing was sent.'); return false; }
    const askedAt = Date.now();
    setD({ error: '', phase: 'checking', note: 'Getting ready…', progress: '' });
    keepAwake(true);
    try {
      if (needList) {
        const errBefore = store.get().addSound?.job?.error || null;
        await step('checking', 'Reading what is on your Orba. It only reads.', null, null, kit.title, async () => {
          await actions.run('addsound.listOrba', { auto: true }, { source: 'click' });
        });
        if (!orbaKnown()) {
          // The listing's own reason (its job error, new in this run), else what blocks a run now.
          const e = store.get().addSound?.job?.error || null;
          const reason = String((e && e !== errBefore ? [e.text, e.next].filter(Boolean).join(' ') : blocker('send', { except: ['orba'], own: true })) || '')
            .replace(/\s*Nothing was sent\.(?=\s|$)/, '').trim();
          throw new Error(`Your Orba could not be listed, so nothing was sent. ${reason || 'Try again in a moment.'}`);
        }
        await waitReady();
        // The listing found a kit of that name that this app never sent (made elsewhere): this kit gets the next name.
        const listed = (store.get().addSound?.orbaFiles?.parts?.drum || []).map(f => String(f).replace(/_[0-9a-f]{32}\.artipreset$/i, ''));
        if (needSend && listed.some(n => norm(n) === norm(kit.title)) && !(marks().kitNames || []).some(n => norm(n) === norm(kit.title))) {
          kit = await makeKit(key);
          plan = transfer().planKit(kit);
        }
      }
      if (needSend) {
        const w = blocker('send', { own: true });
        if (w) throw new Error(w);
        const names = marks().kitNames || [];
        // A send of this kit began before and did not finish: this one finishes it. A resume never overwrites: files
        // already there are read back and compared. From here the name may be on the Orba: the next kit skips it.
        const started = names.some(n => norm(n) === norm(kit.title));
        if (!started) mark({ kitNames: [...names, kit.title].slice(-200) });
        await step('sending', `Sending ${kit.title} to your Orba.`, `Sending ${kit.title} to the Orba`, 'install', kit.title, async onStep => {
          try {
            await transfer().installKit(kit, { consent: { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: askedAt }, resume: started, expectedVersion: expectedVersion(), onStep });
          } catch (e) {
            if (kitFileWrong(e)) {
              log(`send: ${e.message}`);
              await forgetKit();
              throw new Error(`${kit.title} could not be finished: a file of it on your Orba is not the one this PC has. Nothing was overwritten. Press ${PUT_ON} again: the app sends your kit as a new kit.`);
            }
            throw new Error(said(e, 'The send did not work.'));
          }
          kit.sentAt = new Date().toISOString();
          setD({ kit: summary(kit) });
          await saveKit(kit);
        });
        if (!(await waitReady())) throw new Error(`${kit.title} is on your Orba, but the Orba did not come back after the send, so it was not loaded. Press ${PUT_ON} again.`);
      }
      // The question asked both: the load goes on with no second question, after its own gates again (as a Bass
      // sound's send-then-use does), with a confirmation of now.
      const w = blocker('load', { own: true });
      if (w) throw new Error(`${kit.title} is on your Orba, but it was not loaded: ${w}`);
      await doLoad(kit, before);
      return true;
    } catch (e) {
      setD({ error: said(e, 'It did not work.') });
      throw e;
    } finally {
      keepAwake(false);
      setD({ phase: 'idle', progress: '' });
    }
  }
  /** The kit's record of its last load (kept with the kit on this PC): failedAt and why, or both cleared. */
  async function recordLoad(kit, why) {
    kit.failedAt = why ? new Date().toISOString() : null;
    kit.failedWhy = why || null;
    if (kitMem === kit) setD({ kit: summary(kit) });
    await saveKit(kit);
  }
  /**
   * The Orba's own word on its Drum sound, read again from the Orba after the load. A read that gets no answer is
   * tried once more; then the name is not known (''): a name kept from before is never taken as the answer.
   */
  async function drumNameAfter() {
    if (typeof device.read !== 'function') return String(device.state?.drumName ?? drumNow() ?? '').trim();
    for (let i = 0; i < 2; i++) {
      try {
        const v = await device.read('drumName');
        return typeof v === 'string' ? v.trim() : '';
      } catch (e) {
        log(`drum name after the load (try ${i + 1}): ${e?.message || e}`);
        if (!i) await new Promise(r => setTimeout(r, NAME_RETRY_MS));
      }
    }
    return '';
  }
  const isKitName = (name, kit) => !!name && (norm(name) === norm(kit.title) || norm(name) === norm(String(kit.presetName).replace(/_[0-9a-f]{32}\.artipreset$/i, '')));
  async function doLoad(kit, before) {
    const beforeFile = stockFileFor(before);
    await step('loading', `Loading ${kit.title}. First every file on the Orba is checked.`, `Loading ${kit.title} on the Orba`, 'load', kit.title, async onStep => {
      let noted = false;
      const note = () => { if (noted) return; noted = true; try { device.noteDrumLoaded?.({ presetName: kit.presetName, before: beforeFile }); } catch (e) { log(`noteDrumLoaded: ${e.message}`); } };
      try {
        await transfer().loadKit(kit, { consent: { kind: 'load', presetName: kit.presetName, at: Date.now() }, expectedVersion: expectedVersion(), onStep, onAssignSent: note });
        note();
      } catch (e) {
        if (e?.details?.assignSent) {
          note();
          // The assign went out and the load did not work: kept with the kit, so the next press says so and asks again in full.
          const noAnswer = ['timeout', 'watchdog'].includes(e?.kind) || /did not answer|no reply|time(d)? ?out/i.test(String(e?.message || ''));
          await recordLoad(kit, noAnswer ? 'noAnswer' : 'error');
        } else if (kitFileWrong(e)) {
          log(`load: ${e.message}`);
          await forgetKit();
          throw new Error(`${kit.title} could not be loaded: a file of it is missing on your Orba or is not the one this PC has. Nothing was loaded. Press ${PUT_ON} again: the app sends your kit as a new kit.`);
        }
        throw new Error(said(e, 'The load did not work.'));
      }
      // Two replies are not enough: the load counts only when the Orba itself names the kit as its Drum sound.
      const after = await drumNameAfter();
      if (!isKitName(after, kit)) {
        log(`load: the Orba names its Drum sound "${after}", not ${kit.title}`);
        await recordLoad(kit, after ? 'mismatch' : 'noName');
        throw new Error(!after
          ? `The Orba did not say its Drum sound after the load, so it is not known whether ${kit.title} loaded. Tap the pads to hear what plays. To change the Drum sound, pick one on the Sounds screen (F2).`
          : norm(after) === norm(before)
            ? `${kit.title} did not become your Drum sound: the Orba still names ${after}. Press ${PUT_ON} to try again: the app asks first.`
            : `${kit.title} did not become your Drum sound: the Orba names its Drum sound ${after}. Tap the pads to hear what plays. To change it, pick a Drum sound on the Sounds screen (F2).`);
      }
      if (kit.failedAt) await recordLoad(kit, null);
      setD({ last: { title: kit.title, presetName: kit.presetName, before, beforeFile, decision: null } });
      // Only a load on a real Orba counts: the simulated Orba keeps saying the kits were tried on the simulated Orba only.
      if (!mock) mark({ firstKitLoadAt: marks().firstKitLoadAt || new Date().toISOString() });
      ui.status(`${kit.title} is your Drum sound now. Tap the pads.`);
    });
  }
  function keep() {
    const l = D().last;
    if (!l || l.decision) throw new Error('There is no kit to keep.');
    stopNotes();
    setD({ last: { ...l, decision: 'keep' }, screen: 'start', picking: null });
    ui.status(`${l.title} stays your Drum sound.`);
  }
  async function putBack() {
    const l = D().last;
    if (!l || l.decision) throw new Error('There is nothing to put back.');
    if (!l.beforeFile) throw new Error(`${l.before || 'The Drum sound before'} is not a stock kit, so it cannot be put back here. Pick a Drum sound on the Sounds screen.`);
    stopNotes();
    const why = blocker(null);
    if (why) throw new Error(why);
    setD({ phase: 'putting', note: `Putting ${l.before} back.` });
    try { await device.selectPreset('drum', l.beforeFile, { before: null }); }
    finally { setD({ phase: 'idle' }); }
    setD({ last: { ...l, decision: 'putBack' }, screen: 'start', picking: null });
    ui.status(`${l.before} is your Drum sound again. ${l.title} stays on your Orba.`);
  }

  // ---- actions ----------------------------------------------------------------------------------------
  const def = d => actions.define({ group: 'My drum kit', ...d });
  const bg = fn => args => fn(args).catch(e => { ui.status(e.message, 'warn'); });
  def({ id: 'drumkit.pad', label: 'Pick a sound for a pad', noKey: true, run: bg(async ({ pad } = {}) => openPick(Number(pad) || 1, { returnTo: screenOf(D()) === 'kit' ? 'kit' : null })) });
  def({ id: 'drumkit.toKit', label: 'Change my kit', noKey: true, run: () => { stopHear(); setD({ screen: 'kit', picking: null, returnTo: null, error: '' }); } });
  def({ id: 'drumkit.source', label: 'Show a list of sounds', noKey: true, burstMs: 0, run: bg(async ({ key } = {}) => { stopHear(); await loadRows(key); }) });
  def({ id: 'drumkit.select', label: 'Select a sound', noKey: true, burstMs: 0, run: ({ index } = {}) => { const i = Number(index); if (i >= 0 && i < D().rows.length) setD({ sel: i }); } });
  def({ id: 'drumkit.hear', label: 'Hear the selected sound', noKey: true, burstMs: 200, run: bg(hear) });
  def({ id: 'drumkit.use', label: 'Use this sound', noKey: true, burstMs: 400, run: bg(useSound) });
  def({ id: 'drumkit.keepPad', label: 'Keep this pad’s sound', noKey: true, burstMs: 300, run: bg(keepPad) });
  def({ id: 'drumkit.back', label: 'Back', noKey: true, run: () => back() });
  def({ id: 'drumkit.fromPcPads', label: 'Use my PC pads’ sounds', noKey: true, burstMs: 400, run: bg(fromPcPads) });
  def({ id: 'drumkit.clear', label: 'Clear all pads', noKey: true, run: bg(clearAll) });
  def({ id: 'drumkit.putOn', label: PUT_ON, external: false, noKey: true, burstMs: 600, run: bg(() => putOn()) });
  def({ id: 'drumkit.keep', label: 'Keep my kit', external: false, noKey: true, run: () => keep() });
  def({ id: 'drumkit.putBack', label: 'Put the Drum sound before back', external: false, noKey: true, run: bg(putBack) });
  def({ id: 'drumkit.playPad', label: 'Play a pad of the kit', noKey: true, burstMs: 80, run: ({ pad } = {}) => playPad(Number(pad) || 1) });
  // Leaving the screen ends a Hear; the Connect check runs while it shows.
  store.subscribe?.(s => { const on = s.ui?.view === 'drumkit'; if (!on) stopHear(); connectWatch(on); }, ['ui']);
  // A kit marked 'mismatch' (the Orba named another sound right after the load) that the Orba later names as its Drum
  // sound, while ready and in control, did load: the mark goes, and on a real Orba it counts. The not-known marks
  // (noName, noAnswer, error) stay: an Orba that stopped answering on a kit and came back with it is no proof it is fine.
  store.subscribe?.(s => {
    const k = kitMem;
    if (!k?.sentAt || k.failedWhy !== 'mismatch' || D().phase !== 'idle') return;
    if (s.device?.status !== 'ready' || s.device?.mode !== 'control' || !isKitName(s.device?.state?.drumName, k)) return;
    log(`${k.title}: the Orba names it as its Drum sound now; its failed mark goes`);
    recordLoad(k, null).catch(e => log(`record: ${e?.message || e}`));
    if (!mock) mark({ firstKitLoadAt: marks().firstKitLoadAt || new Date().toISOString() });
  }, ['device']);
  connectWatch(store.get().ui?.view === 'drumkit');

  // ---- simulated Orba only: its factory drum sounds, and the screenshot recipes (--view=drumkit-<step>) ----
  if (mock) {
    try { if (!seedMockDrums(device?.t?.fs)) log('the simulated Orba has no files'); } catch (e) { log(`seed: ${e.message}`); }
    const recipe = /^drumkit-([a-z]+)$/.exec(String(flags.view || ''))?.[1] || null;
    if (recipe && flags.screenshot) {
      store.set({ ui: { ...store.get().ui, view: 'drumkit' } });
      runRecipe(recipe).catch(e => log(`recipe ${recipe}: ${e.message}`));
    }
  }
  async function ready() {
    for (let i = 0; i < 400; i++) {
      const s = store.get();
      if (s.device?.status === 'ready' && s.device?.mode === 'control' && transfer() && !transfer().busy) return;
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error('the simulated Orba did not get ready');
  }
  // A recipe runs the real steps against the simulated Orba; the question is answered as the user would.
  async function pickRow(pad, src, want) {
    await openPick(pad);
    await loadRows(src);
    const i = Math.max(0, D().rows.findIndex(r => want.test(r.name)));
    setD({ sel: D().rows.length ? i : -1 });
  }
  async function runRecipe(r) {
    if (r === 'start') return;
    if (r === 'pick') { await pickRow(3, D().hasOrbaDrums ? 'orba' : 'downloads', /snap|conga|kick loop/i); return; }
    await pickRow(2, 'builtin', /^Clap$/); await useSound();
    await pickRow(4, D().hasOrbaDrums ? 'orba' : 'builtin', /conga|cowbell/i); await useSound();
    await pickRow(7, 'downloads', /kick loop/i); await useSound();
    setD({ screen: 'kit', picking: null, returnTo: null, rows: [], sel: -1 });
    if (r === 'kit') return;
    await ready();
    if (r === 'question') { actions.run('drumkit.putOn', {}, { source: 'click' }); return; }
    if (r === 'sending' || r === 'done') await putOn({ yes: true });
  }

  return {
    /** Stop all sound: the notes Play pad started (app.js panicNow), and a Hear. */
    stopNotes: () => { stopNotes(); stopHear(); },
    /** A Play pad note may still sound on the Orba (a file transfer waits for it). */
    isSounding: () => sounding.size > 0,
    screen: () => screenOf(D()),
    blocker,
    /** The kit last built (bytes), for the view's sizes; null when none. */
    kit: () => kitMem,
    /** The kit summary the screen model needs: { title, sentAt, sameRecipe } or null. */
    kitState: () => (kitMem ? { title: kitMem.title, sentAt: kitMem.sentAt ?? null, failedAt: kitMem.failedAt ?? null, failedWhy: kitMem.failedWhy ?? null, sameRecipe: kitMem.recipeKey === recipeKey(D().picks) } : null),
    isUserKitFile: (file, opts) => isUserKitFile(file, opts),
    DRUM_PRESETS,
    // for the tests
    openPick, loadRows, hear, putOn,
  };
}

export default {
  id: 'drumkit',
  install: ctx => installDrumKit(ctx),
};
