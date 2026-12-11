// The user's own drum kit (docs/SOUND-TRANSFER-SPEC.md §3.5, rungs D1-D3). Pure: no Orba, no DOM, so the
// tests run it in node. Every kit is Connect's own user-kit shape and nothing else:
//  - the template is Connect's SUBS13 kit with its pad put back to the factory snare (vendor/drum-template.js,
//    made by tools/make_drum_template.mjs): engine 1.10, 13 sample drums, the 48-60 pad map, every
//    attribute as Connect wrote it;
//  - a pad with one of the user's sounds is Connect's own import, exactly as SUBS13 and SUBS1 show it: its
//    SampleDrumPatch level is 200, its factory SampledSound is taken out of its place, and the user's
//    SampledSound goes after the others (sampleIndex k, pitch -1.08844, no loop, pool User, its own folder
//    UserDrums_<32hex>, file <name>_<32hex>.wav, a canonical 44-byte mono 16-bit 48 kHz WAV);
//  - every other slot keeps the template's factory sound (pool ArtiphonBasic, folder FactoryDrums).
// OWN (no Connect precedent): more than one user pad in a kit. Each one is the same import again; the user
// sounds then follow each other in pad order. Pads 1-8 are sampleIndex 0-7 (the 8 pads of the 48-60 map);
// slots 8-12 always stay factory.
import { parseXml, writeXml, presetTextToBytes, presetBytesToText } from './artipreset.js';
import { DRUM_TEMPLATE } from './vendor/drum-template.js';
import { checkWavCanonical, USER_POOLS, SAMPLE_RE } from './install.js';
import { checkFile, joinPath, crc16arc } from './files.js';
import { connectDescription, newUuid } from './soundbuild.js';

export const DRUM_PRESETS = '/Presets/Drum';
export const PAD_COUNT = 8;
/** The template's pad map (TuningEntry tuning): pad k+1 sends this note and plays sampleIndex k. */
export const PAD_NOTES = Object.freeze([48, 50, 52, 53, 55, 57, 59, 60]);
/** The stock kits' pad map on this Orba (Orba2Drums and the others, engine 1.12). */
export const STOCK_PAD_NOTES = Object.freeze([36, 38, 42, 49, 43, 45, 51, 70]);
export const USER_PITCH = '-1.08844';   // Connect's pitch for every imported pad sound (SUBS1, SUBS2, SUBS13)
export const USER_LEVEL = '200';        // Connect's level for an imported pad (SampleDrumPatch k)
export const DRUM_FOLDER_RE = /^UserDrums_[0-9a-f]{32}$/;
/** A pad sound's name: the path /SamplePools/User/UserDrums_<32>/<name>_<32>.wav is 98 + its length (limit 108). */
export const PAD_NAME_MAX = 10;
export const PAD_NAME_RE = /^[A-Za-z0-9]{1,10}$/;
/** A kit's name (the app's own kits): 1-12 letters or digits. A Connect kit may have up to 40 (SUBS13 has 6). */
export const KIT_NAME_RE = /^[A-Za-z0-9]{1,12}$/;
const CONNECT_NAME_RE = /^[A-Za-z0-9]{1,40}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const DESCRIPTION_RE = /^User sound created on (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d\d-\d\d$/;
const SAMPLE_RATE = 48000;
/** OWN: a pad sound is cut to this many seconds (SUBS13's is 0.79 s). */
export const MAX_PAD_SECONDS = 4;

/**
 * Connect's kit SUBS13 as it is in the user's Artiphon user folder (read only; rung D2 sends it unchanged).
 * Its bytes must have exactly these sizes and CRCs, or D2 refuses before anything is sent.
 */
export const CONNECT_KIT = Object.freeze({
  title: 'SUBS13',
  presetName: 'SUBS13_eb216439a43843e3a5e03bdef055a1ff.artipreset',
  pad: 2,
  expected: Object.freeze({
    'SUBS13_eb216439a43843e3a5e03bdef055a1ff.artipreset': Object.freeze({ size: 18617, crc: 43697 }),
    'SUBS13_11f2502008a24ea3970fa6f3c1dbf6b2.wav': Object.freeze({ size: 75656, crc: 23777 }),
  }),
});

const fail = (msg, rule = null) => { const e = new Error(`refused: ${msg}`); e.kind = 'refused'; if (rule != null) e.rule = rule; return e; };
const attrOf = (el, n) => el.attrs.find(a => a[0] === n)?.[1];
const setAttr = (el, n, v) => { const a = el.attrs.find(x => x[0] === n); if (!a) throw new Error(`the template has no ${n} on <${el.tag}>`); a[1] = v; };
const only = (el, tag) => { const c = el.children.filter(x => x.tag === tag); if (c.length !== 1) throw fail(`the kit has ${c.length} <${tag}> in <${el.tag}>`, 2); return c[0]; };
const toU8 = b => (b instanceof Uint8Array ? b : Uint8Array.from(b ?? []));

/**
 * The kit text (internal; exported for the golden tests). No name or id checks, so Connect's own kits (whose
 * names may hold spaces or dashes) can be rebuilt byte for byte.
 * pads: [{ index (sampleIndex 0-7), name, fileName, folder (UserDrums_<32hex>) }].
 */
export function buildKitText({ name, description, uuid, pads, template = DRUM_TEMPLATE }) {
  const root = parseXml(template);
  setAttr(root, 'name', name);
  setAttr(root, 'description', description);
  setAttr(root, 'uuid', uuid);
  const sp = only(root, 'SoundPreset');
  setAttr(sp, 'name', name);
  const kit = only(sp, 'KitPatch'), set = only(sp, 'SampleSet');
  const sorted = [...pads].sort((a, b) => a.index - b.index);
  for (const p of sorted) {
    const d = kit.children.find(c => c.tag === 'SampleDrumPatch' && attrOf(c, 'index') === String(p.index));
    if (!d) throw fail(`the template has no sample drum ${p.index}`);
    setAttr(d, 'level', USER_LEVEL);
    const i = set.children.findIndex(c => c.tag === 'SampledSound' && attrOf(c, 'sampleIndex') === String(p.index));
    if (i < 0) throw fail(`the template has no sound ${p.index}`);
    set.children.splice(i, 1);
  }
  for (const p of sorted) {
    set.children.push({ tag: 'SampledSound', children: [], attrs: [['sampleIndex', String(p.index)], ['pitch', USER_PITCH], ['loopStart', '0'], ['loopEnd', '0'],
      ['name', p.name], ['fileName', p.fileName], ['pool', 'User'], ['subdirectory', p.folder]] });
  }
  return writeXml(root);
}

/** The factory sounds a kit text refers to: [{ dir, name, sampleIndex }] (every SampledSound not in the User pool). */
export function kitFactoryRefs(text) {
  const set = only(only(parseXml(text), 'SoundPreset'), 'SampleSet');
  return set.children.filter(c => c.tag === 'SampledSound' && attrOf(c, 'pool') !== 'User')
    .map(c => ({ dir: `/SamplePools/${attrOf(c, 'pool')}/${attrOf(c, 'subdirectory')}`, name: attrOf(c, 'fileName'), sampleIndex: Number(attrOf(c, 'sampleIndex')) }));
}

/**
 * The drum-kit gate (the Bass gate's twin, soundbuild.js checkPresetAgainstTemplate). Throws Error('refused: ...')
 * with e.rule unless ALL hold:
 *  1 the text is exactly what the JUCE writer gives for its own tree (plain ASCII, Connect's spacing, final CRLF);
 *  2 rebuilt from the template with its own name, description, id and user pads (buildKitText), it gives the
 *    same text byte for byte: every other byte is the template's;
 *  3 the name is 1-40 letters or digits (SoundPreset the same); with presetName, it is `${name}_${uuid}.artipreset`;
 *  4 the description is Connect's 'User sound created on ...' form;
 *  5 the preset, folder and file ids are 32 lowercase hex digits, all different;
 *  6 1-8 user pads, each sampleIndex 0-7 once, name 1-10 letters or digits, file `${name}_<id>.wav`, folder UserDrums_<id>.
 * -> { title, uuid, pads: [{ index, pad, name, fileName, folder, dir }], factoryRefs }.
 */
export function checkKitAgainstTemplate(presetBytes, { presetName = null } = {}) {
  if (!(presetBytes instanceof Uint8Array) && !Array.isArray(presetBytes)) throw fail('this kit is not bytes', 1);
  const text = presetBytesToText(toU8(presetBytes));
  try { presetTextToBytes(text); } catch { throw fail('this kit is not plain ASCII text', 1); }
  let root;
  try { root = parseXml(text); } catch (e) { throw fail(`this kit cannot be read: ${e.message}`, 1); }
  if (writeXml(root) !== text) throw fail('this kit is not in the exact form Connect writes', 1);
  if (root.tag !== 'PresetEntry') throw fail(`the kit's root is <${root.tag}>`, 2);
  const name = attrOf(root, 'name'), uuid = attrOf(root, 'uuid'), description = attrOf(root, 'description');
  if (!CONNECT_NAME_RE.test(name ?? '')) throw fail(`the kit name "${name}" is not 1 to 40 letters or digits`, 3);
  const sp = only(root, 'SoundPreset');
  if (attrOf(sp, 'name') !== name) throw fail(`the kit names "${name}" and "${attrOf(sp, 'name')}" differ`, 3);
  if (presetName != null && presetName !== `${name}_${uuid}.artipreset`) throw fail(`the file name "${presetName}" does not match the name and id inside the kit`, 3);
  if (!DESCRIPTION_RE.test(description ?? '')) throw fail(`the description "${description}" is not Connect's "User sound created on ..." form`, 4);
  const set = only(sp, 'SampleSet');
  const users = set.children.filter(c => c.tag === 'SampledSound' && attrOf(c, 'pool') === 'User');
  if (!users.length) throw fail('the kit has no pad with a sound of yours', 6);
  if (users.length > PAD_COUNT) throw fail(`the kit has ${users.length} sounds of yours; at most ${PAD_COUNT}`, 6);
  const ids = [uuid];
  const pads = users.map(u => {
    const index = Number(attrOf(u, 'sampleIndex')), pn = attrOf(u, 'name'), fileName = attrOf(u, 'fileName'), folder = attrOf(u, 'subdirectory');
    if (!(Number.isInteger(index) && index >= 0 && index < PAD_COUNT) || attrOf(u, 'sampleIndex') !== String(index)) throw fail(`a sound of yours is on slot "${attrOf(u, 'sampleIndex')}"; only pads 1-8 (slots 0-7)`, 6);
    if (!PAD_NAME_RE.test(pn ?? '')) throw fail(`pad ${index + 1}'s sound name "${pn}" is not 1 to ${PAD_NAME_MAX} letters or digits`, 6);
    const head = `${pn}_`;
    if (!String(fileName).startsWith(head) || !String(fileName).endsWith('.wav')) throw fail(`pad ${index + 1}'s file name "${fileName}" is not ${pn}_<id>.wav`, 6);
    if (!DRUM_FOLDER_RE.test(folder ?? '')) throw fail(`pad ${index + 1}'s folder "${folder}" is not UserDrums_<id>`, 6);
    ids.push(fileName.slice(head.length, -4), folder.slice('UserDrums_'.length));
    return { index, pad: index + 1, name: pn, fileName, folder, dir: `${USER_POOLS}/${folder}` };
  });
  if (new Set(pads.map(p => p.index)).size !== pads.length) throw fail('two sounds of yours are on the same pad', 6);
  const bad = ids.find(x => !HEX32.test(x ?? ''));
  if (bad != null) throw fail(`the id "${bad}" is not 32 lowercase hex digits`, 5);
  if (new Set(ids).size !== ids.length) throw fail('two of the kit\'s ids are the same', 5);
  if (buildKitText({ name, description, uuid, pads }) !== text) throw fail('outside its name, id and pads, this kit is not the same as Connect\'s kit template', 2);
  return { title: name, uuid, pads: pads.sort((a, b) => a.index - b.index), factoryRefs: kitFactoryRefs(text) };
}

/** A pad sound name from a file name: its letters and digits, at most 10; 'Pad<n>' when none are left. */
export function padNameFrom(text, pad) {
  const s = String(text ?? '').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9]/g, '').slice(0, PAD_NAME_MAX);
  return s || `Pad${pad}`;
}
/** The next free kit name: MyKit1, MyKit2, ... (case-insensitive against `taken`). */
export function nextKitName(taken = []) {
  const low = new Set([...taken].map(x => String(x).toLowerCase()));
  for (let n = 1; n < 1000; n++) if (!low.has(`mykit${n}`)) return `MyKit${n}`;
  throw fail('no free kit name');
}

/**
 * OWN: one pad sound from the user's file (decoded to mono 48 kHz floats): the silence before and after is
 * cut (below 1/1000 of the loudest sample, keeping 2 ms before the first sound), at most MAX_PAD_SECONDS
 * are kept, and the loudest sample is made full scale, as SUBS13's own WAV is. -> canonical WAV bytes.
 * Throws plain words for a silent or too short sound.
 */
export function padWavFromMono(mono, { maxSeconds = MAX_PAD_SECONDS } = {}) {
  const src = Float32Array.from(mono ?? []);
  let peak = 0;
  for (let i = 0; i < src.length; i++) { const a = Number.isFinite(src[i]) ? Math.abs(src[i]) : 0; if (a > peak) peak = a; }
  if (!(peak >= 1e-4)) throw fail('this sound is silent');
  const level = peak / 1000;
  let first = 0, last = src.length - 1;
  while (first < src.length && !(Math.abs(src[first]) >= level)) first++;
  while (last > first && !(Math.abs(src[last]) >= level)) last--;
  const start = Math.max(0, first - Math.round(0.002 * SAMPLE_RATE));
  const n = Math.min(last + 1 - start, Math.round(maxSeconds * SAMPLE_RATE));
  if (n < Math.round(0.01 * SAMPLE_RATE)) throw fail('this sound is too short (at least 0.01 s)');
  const out = new Uint8Array(44 + 2 * n), v = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + 2 * n, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true); v.setUint32(28, SAMPLE_RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, 2 * n, true);
  const g = 1 / peak;
  for (let i = 0; i < n; i++) {
    const x = src[start + i];
    let s = Math.trunc((Number.isFinite(x) ? x : 0) * g * 32768 + 0.5);
    if (s > 32767) s = 32767; else if (s < -32768) s = -32768;
    v.setInt16(44 + 2 * i, s, true);
  }
  checkWavCanonical(out, 'the pad sound');
  return out;
}

/**
 * Build one of the user's own kits. name: KIT_NAME_RE. pads: [{ index (0-7), name (PAD_NAME_RE), wav (canonical
 * WAV bytes) }], 1-8 of them, each pad once. now: the creation time. uuid: () => 32 hex.
 * -> { title, stem, presetName, presetBytes, samples: Map(fileName -> bytes), pads: [{ index, pad, name, fileName,
 *      folder, dir, size }], factoryRefs, totalBytes, createdAt }. Throws Error('refused: ...').
 */
export function buildDrumKit({ name, pads, now = new Date(), uuid = newUuid } = {}) {
  if (!KIT_NAME_RE.test(String(name ?? ''))) throw fail(`the kit name "${name}" must be 1 to 12 letters or digits`);
  if (!Array.isArray(pads) || !pads.length) throw fail('a kit needs a sound on at least one pad');
  if (pads.length > PAD_COUNT) throw fail(`a kit has ${PAD_COUNT} pads`);
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw fail('the creation time is not a valid date');
  const seen = new Set();
  for (const p of pads) {
    if (!(Number.isInteger(p?.index) && p.index >= 0 && p.index < PAD_COUNT)) throw fail(`pad ${p?.index} is not one of the 8 pads`);
    if (seen.has(p.index)) throw fail(`pad ${p.index + 1} has two sounds`);
    seen.add(p.index);
    if (!PAD_NAME_RE.test(String(p.name ?? ''))) throw fail(`pad ${p.index + 1}'s sound name "${p.name}" must be 1 to ${PAD_NAME_MAX} letters or digits`);
    checkWavCanonical(toU8(p.wav), `pad ${p.index + 1}'s sound`);
  }
  const presetUuid = uuid();
  const built = pads.map(p => ({ ...p, folderId: uuid(), fileId: uuid() }));
  const ids = [presetUuid, ...built.flatMap(p => [p.folderId, p.fileId])];
  if (!ids.every(x => typeof x === 'string' && HEX32.test(x)) || new Set(ids).size !== ids.length) throw fail('the new ids are not 32 lowercase hex digits, all different');
  const kitPads = built.map(p => ({ index: p.index, name: p.name, fileName: `${p.name}_${p.fileId}.wav`, folder: `UserDrums_${p.folderId}` }));
  const text = buildKitText({ name, description: connectDescription(now), uuid: presetUuid, pads: kitPads });
  const presetBytes = presetTextToBytes(text);
  const presetName = `${name}_${presetUuid}.artipreset`;
  checkFile(DRUM_PRESETS, presetName);
  const samples = new Map();
  const outPads = kitPads.map(p => {
    const bytes = toU8(built.find(b => b.index === p.index).wav);
    const dir = `${USER_POOLS}/${p.folder}`;
    checkFile(dir, p.fileName);                                    // the 108-character path limit
    if (!SAMPLE_RE.test(p.fileName)) throw fail(`the file name ${p.fileName} is not <name>_<32hex>.wav`);
    samples.set(p.fileName, bytes);
    return { ...p, pad: p.index + 1, dir, size: bytes.length };
  }).sort((a, b) => a.index - b.index);
  // Its own output must pass the gate the transfer runs again before anything is sent.
  const gate = checkKitAgainstTemplate(presetBytes, { presetName });
  if (gate.pads.length !== outPads.length) throw fail('the kit check read back a different set of pads');
  let totalBytes = presetBytes.length;
  for (const b of samples.values()) totalBytes += b.length;
  return { title: name, stem: name, presetName, presetBytes, samples, pads: outPads, factoryRefs: gate.factoryRefs, totalBytes, createdAt: now.toISOString() };
}

/** A pad sound's WAV (canonical, 16-bit mono) back to floats: what the pad will play. */
export function wavToMono(wav) {
  const b = toU8(wav);
  checkWavCanonical(b, 'the pad sound');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), n = (b.length - 44) >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = v.getInt16(44 + 2 * i, true) / 32768;
  return out;
}
/**
 * A pad sound as the kit will get it, from any sound (mono 48 kHz floats): the WAV padWavFromMono makes (silence
 * cut, at most 4 s, full scale, 16-bit mono 48 kHz), and the same sound as floats for Hear. -> { wav, mono, seconds }.
 */
export function padSoundFromMono(mono, opts) {
  const wav = padWavFromMono(mono, opts);
  return { wav, mono: wavToMono(wav), seconds: (wav.length - 44) / (2 * SAMPLE_RATE) };
}

/**
 * The sound each pad plays when the user does not change it: the template's own factory sound on pads 1-8
 * (sampleIndex 0-7), which are Orba 2 Drum's pad sounds. -> [{ pad, index, dir, pool, sub, file, name }] x 8.
 */
export const ORBA_PAD_NAMES = Object.freeze(['Kick', 'Snare', 'Closed hi-hat', 'Open hi-hat', 'Low tom', 'Yea (voice)', 'Crash', 'Shaker']);
export const ORBA_KIT_NAME = 'Orba 2 Drum';
export const ORBA_PAD_SOUNDS = Object.freeze(kitFactoryRefs(DRUM_TEMPLATE).filter(r => r.sampleIndex < PAD_COUNT).sort((a, b) => a.sampleIndex - b.sampleIndex)
  .map(r => { const [, , pool, sub] = r.dir.split('/'); return Object.freeze({ pad: r.sampleIndex + 1, index: r.sampleIndex, dir: r.dir, pool, sub, file: r.name, name: ORBA_PAD_NAMES[r.sampleIndex] }); }));

/** A kit this app made (MyKit1, MyKit2 ..., or a name it sent): its pads send the template's notes 48-60. */
export function isAppKitName(name, kitNames = []) {
  const n = String(name ?? '').trim().toLowerCase();
  if (!n) return false;
  return /^mykit\d{1,3}$/.test(n) || [...(kitNames || [])].some(k => String(k).trim().toLowerCase() === n);
}
/** The notes pads 1-8 send with this Drum sound: the template's map for a kit of this app, else the stock kits' map. */
export const drumPadNotes = (drumName, kitNames = []) => [...(isAppKitName(drumName, kitNames) ? PAD_NOTES : STOCK_PAD_NOTES)];

/** Which refs are not listed as files: listings is a Map(dir -> [{ name, dir }]) of the folders read (exact names). */
export function missingRefs(refs, listings) {
  return refs.filter(r => !(listings.get(r.dir) || []).some(e => e.name === r.name && !e.dir));
}

/** The note a pad plays in a kit of the template's map (pad 1-8), and the pad (1-8) a note is in either map (or null). */
export const padNote = pad => PAD_NOTES[pad - 1];
export function padOfNote(note) {
  const k = PAD_NOTES.indexOf(note);
  if (k >= 0) return k + 1;
  const s = STOCK_PAD_NOTES.indexOf(note);
  return s >= 0 ? s + 1 : null;
}

/**
 * The Sounds page's generic Load must never load a user kit: those load only through the kit screen's gate
 * (files.js loadDrumPreset). A drum file is a user kit unless it is on the stock list or is a factory kit
 * of this PC's Artiphon library. -> true for a file the generic Load must not offer.
 */
export function isUserKitFile(file, { stockDrum = new Set(), library = [] } = {}) {
  const f = String(file ?? '');
  if (stockDrum.has(f)) return false;
  const low = f.toLowerCase();
  if ([...stockDrum].some(x => String(x).toLowerCase() === low)) return false;
  return !(library || []).some(p => p?.part === 'drum' && p.source !== 'user' && String(p.fileName || '').toLowerCase() === low);
}

/**
 * K7b for kits (the remove rule; the delete itself is not built yet). -> null when the kit's files may be
 * removed, else { key, text }: never the current Drum kit (or when the Drum name is not known), never a
 * factory file or a file outside the kit's own shapes, never a kit a song or the saved state names.
 * kit: { title, presetName, pads: [{ dir, fileName, folder }] }; drumName: the Orba's Drum name now;
 * isFactory(dir, name), allowed(dir, name): the session's factory list and files.js drumRemoveAllowedByPolicy;
 * texts: the songs and the saved state, as text.
 */
export function kitRemoveBlock(kit, { drumName, isFactory, allowed, texts = [] } = {}) {
  const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!drumName) return { key: 'drumUnread', text: 'The Drum sound on the Orba is not known, so nothing is removed.' };
  if (norm(drumName) === norm(kit.title)) return { key: 'drumIsThis', text: `${kit.title} is your Drum sound now. Pick another Drum sound first.` };
  const files = [{ dir: DRUM_PRESETS, name: kit.presetName }, ...kit.pads.map(p => ({ dir: p.dir, name: p.fileName }))];
  for (const f of files) {
    if (isFactory(f.dir, f.name)) return { key: 'factory', text: `${joinPath(f.dir, f.name)} is an Orba factory file. It is never removed.` };
    if (!allowed(f.dir, f.name)) return { key: 'notMine', text: `${joinPath(f.dir, f.name)} is not a file of your own kit.` };
  }
  const names = [kit.presetName, ...kit.pads.flatMap(p => [p.folder, p.fileName])].map(x => x.toLowerCase());
  if (texts.some(t => names.some(n => String(t).toLowerCase().includes(n)))) return { key: 'used', text: `A song or a saved slot uses ${kit.title}. It stays on the Orba.` };
  return null;
}

/**
 * Simulated Orba only (--mock): stand-in files written here, never copies of real Artiphon files. The factory
 * drum sounds the template refers to (tiny WAVs), and a stand-in for Connect's SUBS13 kit with the same
 * shape, names and pad (its pad-2 sound is a short made-up click).
 */
export function mockWav(frames, hz = 200) {
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) mono[i] = Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE) * Math.exp(-i / (frames / 4));
  return padWavFromMono(mono);
}
export function mockFactoryDrums() {
  return kitFactoryRefs(DRUM_TEMPLATE).map((r, i) => ({ ...r, bytes: mockWav(960 + 48 * i, 120 + 40 * i) }));
}
export function mockConnectKit() {
  const pad = { index: 1, name: 'SUBS13', fileName: 'SUBS13_11f2502008a24ea3970fa6f3c1dbf6b2.wav', folder: 'UserDrums_03ce7515bdfc43c5a77aed256c9d32f3' };
  const text = buildKitText({ name: 'SUBS13', description: 'User sound created on Fri 10 Apr 2026 15-03', uuid: 'eb216439a43843e3a5e03bdef055a1ff', pads: [pad] });
  return { title: 'SUBS13', presetName: CONNECT_KIT.presetName, presetBytes: presetTextToBytes(text), samples: new Map([[pad.fileName, mockWav(4800, 90)]]) };
}
/** Size and CRC of a set of files, for comparing with CONNECT_KIT.expected. */
export const sizesOf = files => Object.fromEntries([...files].map(([n, b]) => [n, { size: b.length, crc: crc16arc(b) }]));
