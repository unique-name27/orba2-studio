// Installing a sound on the Orba (docs/SOUND-TRANSFER-SPEC.md §3.4): a user-sample preset is its WAVs
// in one user pool folder plus the preset file. The rules:
//  - Everything is checked BEFORE anything is sent (planUserPresetInstall): a part this app makes sounds
//    for (ownparts.js, §3.5), engine 1.x with samplePlayback (§3.3), every referenced sample present,
//    canonical 44-byte mono 16-bit 48 kHz WAVs (K4), names and path lengths (§3.2), and, when given, the
//    expected sizes and CRCs.
//  - WAVs first, preset last (K2): a preset never sits on the Orba while one of its samples is missing.
//  - Never an overwrite (D1, F2): a file already on the Orba is read back; identical = kept and
//    skipped, different = stop. Every written file is read back byte for byte (§0.3).
//  - It never selects or assigns anything: loading a sound is a separate, explicit step (§4 R11, F1).
//  - On failure (recover): wait 10 s and send the one extra Close when the Orba may still have a file
//    open or said it was busy; then delete only files this session created and could NOT verify (a
//    preset that read back wrong, a partial WAV), keeping every verified WAV so a re-run resumes;
//    nothing at all after a lost reply.
import { crc16arc, checkFile, checkName, joinPath, removeAllowedByPolicy, DELETE_CHANGED_REASONS } from './files.js';
import { parseXml } from './artipreset.js';
import { OWN_PARTS, partOfMode } from './ownparts.js';

export const USER_POOLS = '/SamplePools/User';
export const RECOVERY_WAIT_MS = 10000;   // §4 universal recovery
export const MIN_BATTERY = 50;           // §4: every rung needs the battery at 50 % or more (K8)

/** §4 / K8: read the battery and refuse below MIN_BATTERY, before anything is created or opened. */
export async function checkBattery(s, step = (label, fn) => fn()) {
  const b = await step('battery', () => s.getBattery());
  if (!(b >= MIN_BATTERY && b <= 100)) throw new Error(`refused: the Orba battery is at ${b} %; writing needs at least ${MIN_BATTERY} % (spec §4, K8); nothing was written`);
  return b;
}
const isPrefix = (back, full) => back.length < full.length && sameBytes(back, full.subarray(0, back.length));
export const POOL_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}$/;
export const SAMPLE_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}\.wav$/;
export const PRESET_RE = /^([A-Za-z0-9]{1,40})_([0-9a-f]{32})\.artipreset$/;
// §3.5: user-sample presets are installed only for the parts this app makes sounds for (ownparts.js).
const PART_DIRS = Object.freeze(Object.fromEntries(Object.entries(OWN_PARTS).map(([k, p]) => [k, p.dir])));
/** The Bass presets folder (the listing of what is on the Orba lists it; SPEC 4.3). */
export const BASS_PRESETS = PART_DIRS.bass;
const PART_MODES = Object.freeze(Object.fromEntries(Object.entries(OWN_PARTS).map(([k, p]) => [k, p.mode])));
const PART_LIST = (w => `${w.slice(0, -1).join(', ')} or ${w.at(-1)}`)(Object.values(OWN_PARTS).map(p => p.word));

const latin1 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };
const attrsOf = tag => { const o = {}; for (const m of tag.matchAll(/([\w:.-]+)="([^"]*)"/g)) o[m[1]] = m[2]; return o; };
const fail = msg => { const e = new Error(`refused: ${msg}`); e.kind = 'refused'; return e; };
const sameBytes = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

/** The SampledSound references of a preset (§3.4 rule 8): [{ sampleIndex, fileName, pool, subdirectory, name, pitch }]. */
export function parseSampleRefs(xml) {
  return [...String(xml).matchAll(/<SampledSound\b([^>]*)>/g)].map(m => {
    const a = attrsOf(m[1]);
    return { sampleIndex: Number(a.sampleIndex), fileName: a.fileName, pool: a.pool, subdirectory: a.subdirectory, name: a.name, pitch: a.pitch };
  });
}

/** Throws unless the bytes are a canonical WAV (§3.4 rule 5, K4): 44-byte header, PCM, 1 ch, 48000 Hz, 96000 B/s, block 2, 16 bit, nothing after the data. */
export function checkWavCanonical(bytes, label = 'WAV') {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  if (b.length < 46) throw fail(`${label} is ${b.length} bytes, too short for a WAV with data`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = o => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  const want = [
    [tag(0) === 'RIFF', 'RIFF tag'], [v.getUint32(4, true) === b.length - 8, `RIFF size ${v.getUint32(4, true)} (file ${b.length})`],
    [tag(8) === 'WAVE', 'WAVE tag'], [tag(12) === 'fmt ', 'fmt tag at 12'], [v.getUint32(16, true) === 16, 'fmt size 16'],
    [v.getUint16(20, true) === 1, 'PCM'], [v.getUint16(22, true) === 1, 'mono'], [v.getUint32(24, true) === 48000, '48000 Hz'],
    [v.getUint32(28, true) === 96000, '96000 B/s'], [v.getUint16(32, true) === 2, 'block 2'], [v.getUint16(34, true) === 16, '16 bit'],
    [tag(36) === 'data', 'data tag at 36'], [v.getUint32(40, true) === b.length - 44, `data size ${v.getUint32(40, true)} (file ${b.length})`],
  ];
  const bad = want.filter(([ok]) => !ok).map(([, what]) => what);
  if (bad.length) throw fail(`${label} is not a canonical 44-byte mono 16-bit 48 kHz WAV (spec §3.4, K4): ${bad.join(', ')}`);
  return true;
}

/**
 * Check a user-sample preset and its WAVs, before anything is sent, and lay out what goes where.
 * @param part         'bass', 'lead' or 'chord' (OWN_PARTS; the preset's mode must be the part's, §3.5)
 * @param presetName   e.g. INCEPTION_<32hex>.artipreset
 * @param presetBytes  Uint8Array
 * @param samples      Map or object: fileName -> Uint8Array (the WAVs the preset refers to)
 * @param expected     optional { fileName: { size, crc } } that every file must match (e.g. a record of a known-good set)
 */
export function planUserPresetInstall({ part, presetName, presetBytes, samples, expected = null }) {
  const presetDir = Object.hasOwn(PART_DIRS, part) ? PART_DIRS[part] : null;
  if (!presetDir) throw fail(`only ${PART_LIST} user-sample presets can be installed (spec §3.5); asked for "${part}"`);
  const m = PRESET_RE.exec(String(presetName ?? ''));
  if (!m) throw fail(`preset name "${presetName}" is not <Stem>_<32hex>.artipreset (spec §3.2)`);
  checkName(presetName);
  const pb = presetBytes instanceof Uint8Array ? presetBytes : Uint8Array.from(presetBytes ?? []);
  if (!pb.length || pb.length > 256 * 1024) throw fail(`preset is ${pb.length} bytes`);
  const xml = latin1(pb);
  if (!xml.startsWith('<?xml')) throw fail('the preset does not start with an XML declaration');
  const entry = /<PresetEntry\b([^>]*)>/.exec(xml);
  if (!entry) throw fail('the preset has no PresetEntry');
  const ea = attrsOf(entry[1]);
  if (ea.uuid !== m[2]) throw fail(`PresetEntry uuid "${ea.uuid}" does not match the file name (spec §3.2)`);
  if (ea.mode !== PART_MODES[part]) throw fail(`PresetEntry mode is "${ea.mode}", not "${PART_MODES[part]}"`);
  const compat = /<Compatibility\b([^>]*)>/.exec(xml);
  const ca = compat ? attrsOf(compat[1]) : {};
  if (ca.audioEngineMajor !== '1') throw fail(`the preset needs audio engine ${ca.audioEngineMajor ?? '?'}.x; only engine 1.x is allowed (spec §3.3)`);
  if (ca.samplePlayback !== '1') throw fail('the preset is not a sample-playback preset (Compatibility samplePlayback="1")');
  const refs = parseSampleRefs(xml);
  if (!refs.length) throw fail('the preset refers to no samples');
  const pools = new Set(refs.map(r => r.pool)), subs = new Set(refs.map(r => r.subdirectory));
  if (pools.size !== 1 || !pools.has('User')) throw fail(`every sample must be in the User pool; the preset uses ${[...pools].join(', ')}`);
  if (subs.size !== 1) throw fail(`every sample must be in one pool folder; the preset uses ${[...subs].join(', ')}`);
  const poolFolder = [...subs][0];
  if (!POOL_RE.test(poolFolder ?? '')) throw fail(`pool folder "${poolFolder}" is not <Stem>_<32hex> (spec §3.2)`);
  const poolDir = `${USER_POOLS}/${poolFolder}`;
  const get = name => (samples instanceof Map ? samples.get(name) : samples?.[name]);
  const names = refs.map(r => r.fileName);
  if (new Set(names.map(n => n?.toLowerCase())).size !== names.length) throw fail('the preset refers to the same sample twice');
  const wavs = refs.map(r => {
    if (!SAMPLE_RE.test(r.fileName ?? '')) throw fail(`sample name "${r.fileName}" is not <Stem><k>_<32hex>.wav (spec §3.2)`);
    checkFile(poolDir, r.fileName);                                  // names and the 108-character path limit
    const raw = get(r.fileName);
    if (!raw) throw fail(`the sample ${r.fileName} is missing on this PC (spec K3: every referenced file must be there)`);
    const bytes = raw instanceof Uint8Array ? raw : Uint8Array.from(raw);
    checkWavCanonical(bytes, r.fileName);
    return { name: r.fileName, dir: poolDir, bytes, size: bytes.length, crc: crc16arc(bytes), sampleIndex: r.sampleIndex };
  }).sort((a, b) => a.size - b.size);                                // smallest first
  checkFile(presetDir, presetName);
  const preset = { name: presetName, dir: presetDir, bytes: pb, size: pb.length, crc: crc16arc(pb) };
  if (expected) {
    for (const f of [...wavs, preset]) {
      const want = expected[f.name];
      if (!want) throw fail(`${f.name} is not in the expected set`);
      if (want.size !== f.size || want.crc !== f.crc) throw fail(`${f.name} is ${f.size} B, CRC ${f.crc}; expected ${want.size} B, CRC ${want.crc}`);
    }
    if (Object.keys(expected).length !== wavs.length + 1) throw fail('the expected set has files the preset does not refer to');
  }
  return { part, presetDir, poolFolder, poolDir, wavs, preset, totalBytes: wavs.reduce((n, w) => n + w.size, 0) + preset.size, title: ea.name ?? m[1] };
}

/**
 * Install a checked plan with a writable FileSession (no select, no assign). `step(label, fn)` wraps
 * each step for logging; the result r is filled as it goes, so a failure still shows how far it got.
 * Throws on the first failure; the caller then runs recover().
 * requireNew: a newly built sound (fresh UUIDs, §3.2, §3.4): refused before any mkdir or write when
 * its preset name is already in the preset folder or its pool folder already in /SamplePools/User.
 */
export async function installUserPreset(s, plan, { step = (label, fn) => fn(), r = {}, requireNew = false } = {}) {
  Object.assign(r, { poolCreated: false, wavs: [], preset: null });
  r.countersBefore = await step('counters before', () => s.getCounters());
  r.battery = await checkBattery(s, step);
  // The preset folder FIRST: a different (or partial) preset of this name stops the run before any
  // WAV is written, so no sample set is ever completed around a preset that is not this one.
  const presetsEarly = await step(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
  if (presetsEarly.some(e => e.name.toLowerCase() === plan.preset.name.toLowerCase())) {
    r.presetSeenOnOrba = true;                                  // reported as NOT verified unless a read-back proves it
    if (requireNew) throw fail(`${joinPath(plan.presetDir, plan.preset.name)} is already on the Orba, but this is a new sound whose names must be new (spec §3.2, §3.4); nothing was written`);
    const back = await step(`read back ${plan.preset.name} (already there)`, () => s.readFile(plan.presetDir, plan.preset.name));
    if (isPrefix(back, plan.preset.bytes)) { r.partialOnOrba = joinPath(plan.presetDir, plan.preset.name); throw new Error(`${r.partialOnOrba} is ${back.length} of ${plan.preset.size} bytes: a PARTIAL preset left by an earlier run. Never select or load it. This app does not overwrite it or remove files it did not create in the same run`); }
    if (!sameBytes(back, plan.preset.bytes)) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} is on the Orba with different bytes; files are never overwritten (spec D1, F2)`);
    r.presetAlreadyThere = true;
  }
  const pools = await step(`list ${USER_POOLS}`, () => s.listDirectory(USER_POOLS));
  const poolEntry = pools.find(e => e.name.toLowerCase() === plan.poolFolder.toLowerCase());
  if (requireNew && poolEntry) throw fail(`${plan.poolDir} is already on the Orba, but this is a new sound whose names must be new (spec §3.2, §3.4); nothing was written`);
  if (poolEntry && !poolEntry.dir) throw new Error(`${plan.poolDir} exists as a FILE; stopping`);
  const already = new Set();
  if (poolEntry) {
    // A pool folder from an earlier run: every file in it must be one of ours and byte-identical.
    const entries = await step(`list ${plan.poolDir} (already there)`, () => s.listDirectory(plan.poolDir));
    for (const e of entries) {
      const w = plan.wavs.find(x => x.name.toLowerCase() === e.name.toLowerCase());
      if (!w || e.dir) throw new Error(`${joinPath(plan.poolDir, e.name)} is on the Orba but not part of this sound; stopping`);
      (r.seenInPool ||= []).push(w.name);                       // reported as NOT verified unless its read-back proves it
      const back = await step(`read back ${e.name} (already there)`, () => s.readFile(plan.poolDir, w.name));
      if (isPrefix(back, w.bytes)) { r.partialOnOrba = joinPath(plan.poolDir, w.name); throw new Error(`${r.partialOnOrba} is ${back.length} of ${w.size} bytes: a PARTIAL sample left by an earlier run. This app does not overwrite it or remove files it did not create in the same run; do not send this sound from Artiphon Connect until it is removed`); }
      if (!sameBytes(back, w.bytes)) throw new Error(`${joinPath(plan.poolDir, w.name)} is on the Orba with different bytes; files are never overwritten (spec D1, F2)`);
      already.add(w.name);
      r.wavs.push({ name: w.name, size: w.size, crc: w.crc, status: 'already there' });
    }
  }
  const user = await step(`mkdir ${USER_POOLS} (expect FileExists)`, () => s.mkdir(USER_POOLS, { allowWrite: true, existsOk: true }));
  if (user !== 'exists') throw new Error(`${USER_POOLS} answered "created", but the listing showed it; stopping`);
  if (!poolEntry) {
    await step(`mkdir ${plan.poolDir}`, () => s.mkdir(plan.poolDir, { allowWrite: true }));
    r.poolCreated = true;
  }
  for (const w of plan.wavs) {
    if (already.has(w.name)) continue;
    const res = await step(`write ${w.name} (${w.size} B), list, read back`, () => s.writeFile(w.dir, w.name, w.bytes, { allowWrite: true }));
    r.wavs.push({ name: w.name, size: w.size, crc: w.crc, status: 'written', listed: res.listed, listingCrc: res.listingCrc, readBackEqual: res.readBackEqual });
    if (res.listed !== true) throw new Error(`${w.name} is not in the folder listing after Close`);
    if (!res.readBackEqual) throw new Error(`${w.name}: the read-back differs from what was written`);
  }
  const pool = await step(`list ${plan.poolDir} (all ${plan.wavs.length} samples)`, () => s.listDirectory(plan.poolDir));
  const missing = plan.wavs.filter(w => !pool.some(e => e.name.toLowerCase() === w.name.toLowerCase())).map(w => w.name);
  if (missing.length) throw new Error(`missing from ${plan.poolDir}: ${missing.join(', ')}`);
  // The preset, last (K2): only once every sample is on the Orba and verified.
  const presets = await step(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
  if (presets.some(e => e.name.toLowerCase() === plan.preset.name.toLowerCase())) {
    // The final check alone decides: an earlier "already there" no longer counts until this read-back proves it.
    r.presetSeenOnOrba = true;
    r.presetAlreadyThere = false;
    const back = await step(`read back ${plan.preset.name} (already there)`, () => s.readFile(plan.presetDir, plan.preset.name));
    if (!sameBytes(back, plan.preset.bytes)) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} is on the Orba with different bytes; files are never overwritten (spec D1, F2)`);
    r.presetAlreadyThere = true;
    r.preset = { name: plan.preset.name, size: plan.preset.size, crc: plan.preset.crc, status: 'already there' };
  } else {
    r.presetAlreadyThere = false;                               // this run writes it: only its own read-back can verify it
    const res = await step(`write ${plan.preset.name} (${plan.preset.size} B), list, read back`, () => s.writeFile(plan.presetDir, plan.preset.name, plan.preset.bytes, { allowWrite: true }));
    r.preset = { name: plan.preset.name, size: plan.preset.size, crc: plan.preset.crc, status: 'written', listed: res.listed, listingCrc: res.listingCrc, readBackEqual: res.readBackEqual };
    if (res.listed !== true) throw new Error(`${plan.preset.name} is not in the ${plan.presetDir} listing after Close`);
    if (!res.readBackEqual) throw new Error(`${plan.preset.name}: the read-back differs from what was written`);
  }
  r.countersAfter = await step('counters after', () => s.getCounters());
  r.pass = true;
  return r;
}

/**
 * Read-only check before a load (§0.4, §4 R12): the preset is in its folder and byte-identical, the
 * pool folder holds every sample of the plan, each byte-identical. Any difference throws. Sends only
 * listings and reads (works in a read-only session).
 */
export async function verifyUserPresetOnOrba(s, plan, { step = (label, fn) => fn(), r = {} } = {}) {
  r.verified = [];
  const presets = await step(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
  const pe = presets.find(e => e.name === plan.preset.name && !e.dir);
  if (!pe) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} is not on the Orba; install it first`);
  r.presetListingCrc = pe.crc;
  const pBack = await step(`read back ${plan.preset.name}`, () => s.readFile(plan.presetDir, plan.preset.name));
  if (!sameBytes(pBack, plan.preset.bytes)) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} on the Orba differs from the PC copy (${pBack.length} of ${plan.preset.size} bytes); never load it`);
  r.verified.push(joinPath(plan.presetDir, plan.preset.name));
  const pools = await step(`list ${USER_POOLS}`, () => s.listDirectory(USER_POOLS));
  if (!pools.some(e => e.name === plan.poolFolder && e.dir)) throw new Error(`${plan.poolDir} is not on the Orba; install the sound first`);
  const pool = await step(`list ${plan.poolDir}`, () => s.listDirectory(plan.poolDir));
  r.poolListing = pool.map(e => e.name);
  for (const w of plan.wavs) {
    if (!pool.some(e => e.name === w.name && !e.dir)) throw new Error(`${joinPath(plan.poolDir, w.name)} is missing on the Orba; never load this sound without all its samples`);
    const back = await step(`read back ${w.name}`, () => s.readFile(plan.poolDir, w.name));
    if (!sameBytes(back, w.bytes)) throw new Error(`${joinPath(plan.poolDir, w.name)} on the Orba differs from the PC copy (${back.length} of ${w.size} bytes); never load this sound`);
    r.verified.push(joinPath(plan.poolDir, w.name));
  }
  return r;
}

/**
 * After a failed write run (§4 R8 rollback and universal recovery): when the Orba may still have a
 * file open, or said it was busy, wait 10 s and (if a file may be open) send the one extra Close;
 * then delete, once each, the files this session created that the rollback policy allows, except
 * `keep` (full paths verified by read-back). cleanupOwnFiles refuses after any lost reply and while a
 * file may still be open. Returns what it did.
 */
export async function recover(s, { sleep = ms => new Promise(res => setTimeout(res, ms)), recoveryWaitMs = RECOVERY_WAIT_MS, log = () => {}, label = 'recover', keep = [] } = {}) {
  const c = {};
  if (s.stopped && (s.openFile || s.stopKind === 'watchdog')) {
    log(`${label}: ${s.openFile ? 'a file may still be open' : 'the Orba said it was still busy'}; waiting ${recoveryWaitMs / 1000} s (spec §4)`);
    c.waitedMs = recoveryWaitMs;
    await sleep(recoveryWaitMs);
    if (s.openFile) {
      c.closeAfterAbort = await s.closeAfterAbort();
      log(`${label}: extra Close: ${JSON.stringify(c.closeAfterAbort)}`);
      // K2: that Close answered 00, so the Orba answers again and has just committed the unfinished
      // file under its final name. Exactly that file gets one DeleteFile (nothing else is sent).
      if (c.closeAfterAbort?.code === 0) {
        c.unfinishedDelete = await s.deleteUnfinishedAfterRecovery();
        log(`${label}: ${c.unfinishedDelete.deleted ? 'deleted' : 'left'} the unfinished ${joinPath(c.unfinishedDelete.dir ?? '', c.unfinishedDelete.name ?? '')}${c.unfinishedDelete.deleted ? '' : `: ${c.unfinishedDelete.reason}`}`);
      }
    }
  }
  c.deletes = await s.cleanupOwnFiles({ keep });
  for (const d of c.deletes) log(`${label}: cleanup ${d.deleted ? 'deleted' : 'left'} ${joinPath(d.dir, d.name)}${d.deleted ? '' : `: ${d.reason || d.error}`}`);
  return c;
}

// The next two are copies of the hardware-proven helpers in src/renderer/filewrite.js (files-install-
// inception), for the app's own sound transfer (src/renderer/soundtransfer.js). filewrite.js keeps
// its own copies, unchanged.

/** After a failed install: the full paths recover() must keep, i.e. every file this run wrote and verified by read-back. */
export function installKeepList(plan, r) {
  return [...(r.wavs || []).filter(w => w.status === 'written' && w.readBackEqual).map(w => joinPath(plan.poolDir, w.name)),
    ...(r.preset?.status === 'written' && r.preset.readBackEqual ? [joinPath(plan.presetDir, plan.preset.name)] : [])];
}

/**
 * What the install leaves on the Orba, file by file, from what this run verified: "verified" only for
 * a byte-identical read-back (this run or "already there"); anything else that may be there is named
 * as NOT verified, and a preset in that state carries the warning never to load it (K1, K2).
 */
export function installState(plan, r) {
  const c = r.cleanup || {};
  if (r.pass) {
    return [`${plan.poolDir}/ with all ${plan.wavs.length} samples (verified)`,
      `${joinPath(plan.presetDir, plan.preset.name)} (verified${r.preset?.status === 'already there' ? ', was already there' : ''})`];
  }
  const ok = f => !!f && (f.status === 'already there' || (f.status === 'written' && f.readBackEqual === true));
  const deleted = n => !!(c.deletes?.some(d => d.deleted && d.name === n) || (c.unfinishedDelete?.deleted && c.unfinishedDelete.name === n));
  const tried = n => r.steps.some(x => x.label.startsWith(`write ${n} `));
  const good = new Set((r.wavs || []).filter(ok).map(w => w.name.toLowerCase()));
  const out = [];
  const mk = r.steps.find(x => x.label === `mkdir ${plan.poolDir}`);
  const mkUnclear = !r.poolCreated && !!mk && !mk.ok && (mk.kind === 'timeout' || mk.kind === 'protocol');
  const poolExisted = r.steps.some(x => x.label.startsWith(`list ${plan.poolDir} (already there)`));
  if (c.poolAfter) {
    const bad = c.poolAfter.filter(n => !good.has(n.toLowerCase()));
    out.push(`${plan.poolDir}/ with ${c.poolAfter.length - bad.length} of ${plan.wavs.length} samples verified${bad.length ? `; NOT verified (may be partial): ${bad.join(', ')}` : ''}`);
  } else if (c.poolOnOrba !== false && (r.poolCreated || poolExisted || mkUnclear || good.size)) {
    const maybe = plan.wavs.filter(w => !good.has(w.name.toLowerCase()) && (tried(w.name) || r.seenInPool?.includes(w.name)) && !deleted(w.name)).map(w => w.name);
    out.push(`${plan.poolDir}/${mkUnclear ? ' (maybe: its mkdir got no clear answer)' : ''} with ${good.size} of ${plan.wavs.length} samples verified${maybe.length ? `; maybe also, NOT verified (may be partial): ${maybe.join(', ')}` : ''} (not checked by a last listing)`);
  }
  const pPath = joinPath(plan.presetDir, plan.preset.name);
  const pOk = ok(r.preset) || r.presetAlreadyThere === true;
  const warn = ' NOT verified: it may be PARTIAL; never select or load it';
  if (c.presetOnOrba === true) out.push(`${pPath}${pOk ? ' (verified)' : warn}`);
  else if (c.presetOnOrba === undefined) {
    if (pOk) out.push(`${pPath} (verified)`);
    else if (r.presetSeenOnOrba && !r.partialOnOrba && !tried(plan.preset.name)) out.push(`${pPath} (on the Orba from before;${warn})`);
    else if (tried(plan.preset.name) && !deleted(plan.preset.name)) out.push(`${pPath} (maybe there;${warn}; not checked)`);
  }
  if (r.partialOnOrba) out.push(`${r.partialOnOrba} (PARTIAL, left by an earlier run; never select or load it)`);
  return out;
}

// ---- removing one of the user's own sounds (spec §5.1 K7b; build SPEC 6.3) -----------------------------
// Every check is made before the first delete, in a remove-only FileSession (files.js deleteCheckedFile does
// its own listing, read-back and flag checks again for each file). A refusal is a result, not an error:
// r.refused with r.refusedWhy { key, text } (REMOVE_REFUSALS). A lost reply, a file left open or a busy Orba
// is thrown, as everywhere else (the universal stop).
export const PRESETS_DIR = '/Presets';
export const PRESET_DIRS = Object.freeze(['/Presets/Drum', '/Presets/Bass', '/Presets/Chord', '/Presets/Lead']);
export const SONGS_DIR = '/Songs';
export const STATE_FILE = Object.freeze({ dir: '/', name: 'PersistentState.xml' });
const AUTOSAVE_RE = /^DefaultSavedSong/i;                      // the reserved autosave song: it cannot be read (files.js)
const FLAG_RE = /\b(factory|readOnly)\s*=\s*["']\s*1\s*["']/i;
/** Every key removeUserPreset's refusedWhy (and planUserPresetRemove's thrown e.key) can carry: the REFUSED table. */
export const REMOVE_REFUSALS = Object.freeze(['notMine', 'factory', 'noPcCopy', 'guards', 'orbaChanged', 'bassUnread', 'bassIsThis', 'bassChanged',
  'presetDiffers', 'otherUnread', 'otherUses', 'extraFile', 'songUnread', 'songUses', 'stateUnread', 'stateUses', 'changedAtDelete', 'internal',
  'bassUnsure', 'notPlain']);
/** The steps the stepper checks for Artiphon Connect first (A9, K10): every delete and every read-back just before one. */
export const removeStepGuard = label => /^(delete |read back before delete )/.test(String(label));
/**
 * Hardening round 4 (2026-12-06, S5): the errors a one-shot step fn throws when the stepper calls it a second time or
 * after its step returned or threw (kind 'internal', reason 'oneShot'; never 'refused', so no caller reads one as a
 * refusal of deleteCheckedFile). Nothing is sent by such a call.
 */
const ONE_SHOT = new WeakSet();
const oneShotError = label => {
  const e = new Error(`internal: the work of the step "${label}" was called a second time or after its step ended; nothing was sent`);
  e.kind = 'internal'; e.reason = 'oneShot';
  ONE_SHOT.add(e);
  return e;
};
const INTERNAL_TEXT = 'The app stopped the remove: something in it was not as expected. Nothing more was removed.';
const stemOfFile = name => String(name).replace(/(_[0-9a-f]{32})?\.[^.]*$/i, '');
const isXml = text => /^\uFEFF?\s*<\?xml\b/.test(text);
const keyed = (e, key) => { e.key = key; return e; };
// The attributes of one XML tag or text, as the firmware writes them (hardening H8, H11): whitespace and line
// breaks around '=' (it writes name=\n   "\u2026") and either quote. Every occurrence is kept, so a doubled
// attribute can be refused. -> [[name, raw value], \u2026]
const attrList = text => [...String(text).matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m => [m[1], m[2] ?? m[3]]);
const XML_ENTITY = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });
// A reference unXml reads: the five XML entities (any case, as JUCE's XmlDocument reads them) and a numeric one.
// Round 3 (the checkers' P1): a numeric reference may have any number of leading zeros (XML allows them, and JUCE reads
// up to 8 hex or 12 decimal digits): &#00000095; and &#x0000005F; are '_'.
const XML_REF_RE = /&(#x0*[0-9a-f]{1,6}|#0*[0-9]{1,7}|amp|lt|gt|quot|apos);/gi;
/** The character a reference stands for, or null when it stands for none (0, above 0x10FFFF). */
const refChar = e => {
  if (e[0] !== '#') return XML_ENTITY[e.toLowerCase()];
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : null;
};
/** An attribute value as text: the five XML entities and numeric character references decoded (one pass). */
export const unXml = s => String(s ?? '').replace(XML_REF_RE, (all, e) => refChar(e) ?? all);
/**
 * Round 3 (the checkers' P1): the readings of a file's bytes that steps 4, 6 and 7 search: one character per byte (as
 * read); as JUCE's lenient UTF-8 reader reads them (the Orba's files are JUCE XML: CharPointer_UTF8::getAndAdvance reads
 * an overlong form such as C1 9F as '_', a byte that starts no sequence by its low bits, and ends a sequence cut short
 * where it stops); and as UTF-8 with every byte that is not valid UTF-8 left out (a reader that skips them joins what is
 * around them: TESTSND 80 _0123...). The real files are all ASCII, so the three readings are the same there. Each
 * reading is searched as it is and with its comments taken out (noComments). -> [as read, JUCE, invalid bytes left out]
 */
const readingsOf = text => {
  const s = String(text);
  const b = Uint8Array.from(s, c => c.charCodeAt(0) & 0xff);
  let juce = '';
  for (let i = 0; i < b.length;) {
    let n = b[i++];
    if (n >= 0x80) {
      let mask = 0x7f, bit = 0x40, extra = 0;
      while ((n & bit) && bit > 0x8) { mask >>= 1; extra++; bit >>= 1; }
      n &= mask;
      while (extra-- > 0 && i < b.length && (b[i] & 0xc0) === 0x80) n = (n << 6) | (b[i++] & 0x3f);
    }
    juce += n <= 0x10ffff ? String.fromCodePoint(n) : '\u{FFFD}';
  }
  return [s, juce, new TextDecoder('utf-8').decode(b).replace(/\u{FFFD}/gu, '')];
};
/** A text with its XML comments taken out (one left open runs to the end), as a reader joins the text around them. */
const noComments = s => String(s).replace(/<!--[\s\S]*?(?:-->|$)/g, '');
/**
 * Round 3, the checkers' second review (M2): the comments JUCE's XmlDocument (the Orba's reader, see readingsOf) skips
 * as comments, found the way it reads a text. It skips one only between tags and in text (readChildElements), and
 * inside a tag between its name, its attributes and their '=' (skipNextWhiteSpace; also right after the '<' when no
 * name follows it). A '<!--' inside a quoted attribute value, inside the XML declaration (read up to its first '?>')
 * or inside a close tag (JUCE ends one at its first '>'), and one never closed, is no comment to it: what follows is
 * read. noComments takes all of those out, so the '&' check of xmlUnsure uses this instead. The scan follows the
 * elements as JUCE reads them; where it cannot follow for sure (a processing instruction, a tag JUCE would refuse or
 * read another way, a quote or comment never closed, the end of the text) it stops, and nothing after that counts as
 * a comment. -> { comments: [[from, to), ...] in order, end: where the root element ends (JUCE reads nothing after
 * it), or null when the scan stopped before that }
 */
const XML_SPACE_RE = /[ \t\n\x0b\x0c\r]/;                       // CharPointer_UTF8::isWhitespace
const xmlNameChar = c => c != null && (/[\w:.-]/.test(c) || (c >= ' ' && /[\p{L}\p{N}]/u.test(c)));
const juceComments = text => {
  const s = String(text), n = s.length, comments = [];
  const stop = () => ({ comments, end: null });
  let i = s.startsWith('\u{FEFF}') ? 1 : 0;                       // a BOM
  // skipNextWhiteSpace: white space and comments; false at the end of the text, at a comment never closed and at a
  // processing instruction (xmlUnsure refuses those)
  const gap = () => {
    for (;;) {
      while (i < n && XML_SPACE_RE.test(s[i])) i++;
      if (!s.startsWith('<!--', i)) return i < n && !s.startsWith('<?', i);
      const e = s.indexOf('-->', i + 4);
      if (e < 0) return false;
      comments.push([i, e + 3]);
      i = e + 3;
    }
  };
  // the XML declaration, up to its first '?>' (parseHeader): nothing in it is a comment
  while (i < n && XML_SPACE_RE.test(s[i])) i++;
  if (s.startsWith('<?xml', i)) { const e = s.indexOf('?>', i); if (e < 0) return stop(); i = e + 2; }
  if (!gap()) return stop();
  let depth = 0;
  for (;;) {
    // an element (readNextElement): '<', its name, its attributes, then '/>' or '>' and its children
    if (s[i] !== '<') return stop();
    i++;
    if (!xmlNameChar(s[i]) && !gap()) return stop();
    if (!xmlNameChar(s[i])) return stop();
    while (i < n && xmlNameChar(s[i])) i++;
    let open;
    for (;;) {
      if (!gap()) return stop();
      if (s.startsWith('/>', i)) { i += 2; open = false; break; }
      if (s[i] === '>') { i++; open = true; break; }
      if (!xmlNameChar(s[i])) return stop();
      while (i < n && xmlNameChar(s[i])) i++;
      if (!gap() || s[i] !== '=') return stop();
      i++;
      if (!gap() || (s[i] !== '"' && s[i] !== "'")) return stop();
      const e = s.indexOf(s[i], i + 1);                            // a quoted value: no comment in it
      if (e < 0) return stop();
      i = e + 1;
    }
    if (open) depth++;
    // the children (readChildElements) up to the next element; a close tag ends at its first '>'
    for (;;) {
      if (depth === 0) return { comments, end: i };
      const at = i, kept = comments.length;
      if (!gap()) return stop();
      if (s[i] === '<' && s[i + 1] === '/') { const e = s.indexOf('>', i); if (e < 0) return stop(); i = e + 1; depth--; continue; }
      if (s[i] === '<') break;                                      // a child element (a '<!' that is not a comment stops there)
      // text: JUCE goes back to where the white space began and reads up to a '<' that does not start a comment
      i = at; comments.length = kept;
      for (;;) {
        if (i >= n) return stop();
        if (s.startsWith('<!--', i)) { const e = s.indexOf('-->', i + 4); if (e < 0) return stop(); comments.push([i, e + 3]); i = e + 3; continue; }
        if (s[i] === '<') break;
        i++;
      }
    }
  }
};
/**
 * A text with the comments JUCE skips taken out (juceComments). After the root element JUCE reads nothing; there the
 * comments are taken out as noComments does (as before this review). When the scan stopped early, the rest stays.
 */
const juceNoComments = text => {
  const s = String(text), { comments, end } = juceComments(s);
  let out = '', at = 0;
  for (const [a, b] of comments) { out += s.slice(at, a); at = b; }
  return end == null ? out + s.slice(at) : out + s.slice(at, end) + noComments(s.slice(end));
};
/**
 * Round 3 (the checkers' P1 and redteam N4): why a text that starts like XML still cannot be searched for sure by
 * steps 4, 6 and 7, or null. Those steps look for this sound's names in every reading of the text (readingsOf), as it
 * is and with unXml, each also with its comments taken out (a comment that splits a name, Deep<!---->SubE1, is joined
 * there as a reader joins the text around it; the simulated Orba's stand-in files are padded with comments). In any
 * reading, a reader on the Orba may still see a name none of these shows when the text holds:
 *   '<!':       a '<!' that does not start a comment: a DOCTYPE or ENTITY declaration (subdirectory="&p;_<hex>" with
 *               <!ENTITY p "X">) or a CDATA section (<![CDATA[X]]>_<hex>; also a whole value the step-7 check does not
 *               see), also when written with an overlong '<' (C0 BC) that only the JUCE reading shows;
 *   encoding:   a declared encoding other than UTF-8 (UTF-7 writes '_' as +AF8-);
 *   reference:  outside comments, an '&' that is not a reference unXml decodes to a character: more than 7 decimal or
 *               6 hex digits after the leading zeros (&#4294967391; is '_' to a reader whose int wraps), &#0;,
 *               &#x110000;, an unknown entity such as &p;, a bare '&'. (The checkers' second review, M2: outside the
 *               comments JUCE sees, juceComments: a '<!--' in a quoted value, the declaration or a close tag, or one
 *               never closed, hides nothing.)
 *   '<?':       (the checkers' second review, N2-PI) a processing instruction after the XML declaration.
 * The 2026-11-29 device backup's 15 songs, its saved state and its 177 settings files, and the real DeepSubE1, have none
 * of these (all ASCII, UTF-8 declared, no '<!', only &quot;, &amp; and &#8211;).
 */
const xmlUnsure = text => {
  const views = readingsOf(text);
  if (views.some(v => /<!(?!--)/.test(v))) return 'a markup declaration or CDATA section (<! that does not start a comment)';
  for (const v of views) {
    const enc = /^\u{FEFF}?\s*<\?xml\b[^>]*?\bencoding\s*=\s*(?:"([^"]*)"|'([^']*)')/u.exec(v);
    if (enc && !/^utf-?8$/i.test(enc[1] ?? enc[2])) return `the encoding ${enc[1] ?? enc[2]}`;
  }
  // The checkers' second review (N2-PI): a processing instruction anywhere after the XML declaration. JUCE skips one
  // between two runs of text as it skips a comment, so <X>TEST<?x?>SND</X> is TESTSND to it (getAllSubText), and one
  // inside a tag hides the attributes after it from the PresetRef reading of step 6. No real file has one.
  if (views.some(v => /<\?/.test(v.replace(/^\u{FEFF}?\s*<\?xml\b[\s\S]*?\?>/u, '')))) return 'a processing instruction after the XML declaration';
  // (outside comments: a reader does not read references in a comment; the checkers' second review, M2: only where
  // JUCE sees a comment, juceComments, not a '<!--' inside a quoted value, the declaration or a close tag)
  if (views.some(v => juceNoComments(v).replace(XML_REF_RE, (all, e) => (refChar(e) == null ? all : '')).includes('&'))) return 'an & that is not a character reference';
  return null;
};
/** A sound name for comparing (hardening H9): trimmed, every run of whitespace one space, case-insensitive. */
const normName = s => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
/** A text as its UTF-8 bytes read one character per byte: the byte space getBassName reads the Bass name in. */
const utf8AsBytes = s => latin1(new TextEncoder().encode(String(s ?? '')));
/** Plain printable ASCII (tabs and line breaks too: they compare as spaces). Only such a name can be compared for sure. */
const plainName = s => /^[\x20-\x7e\t\n\r]*$/.test(String(s ?? ''));
/**
 * Round 3, the checkers' second review (musts R10-JUCE and M3, nit N1-forms): the other ways a reader on the Orba may
 * read a name the app holds one character per byte (as the file holds its bytes): as UTF-8 with U+FFFD for each byte
 * that is not valid UTF-8 (TextDecoder), as JUCE's lenient UTF-8 reader reads it (readingsOf: an overlong E0 8C 81 is
 * U+0301), and as UTF-8 with those bytes left out (readingsOf: 80 CC 81 is U+0301). A name with a character above
 * U+00FF is text already: it has none. -> the readings that differ from the name itself
 */
const byteReadings = x => {
  const s = String(x ?? '');
  if (![...s].every(c => c.charCodeAt(0) <= 0xff)) return [];
  return [...new Set([new TextDecoder('utf-8').decode(Uint8Array.from(s, c => c.charCodeAt(0))), ...readingsOf(s).slice(1)])].filter(v => v !== s);
};
/**
 * The forms of a sound's name another name is compared with (A2, H8, H9; round 2): its title as the settings file
 * holds it (the PresetEntry name, XML entities kept), the title decoded, the decoded title's UTF-8 bytes read one
 * character per byte (what getBassName gives when the Orba answers in UTF-8), and its stem, each normalised. The two
 * sides are not always in the same form (the Orba's Bass name is its raw register bytes), so every form is kept: one
 * more form can only refuse more. A stem is letters and digits only (PRESET_RE).
 * Round 3 (R2): every SoundPreset name of the settings file (plan.soundNames, as the file holds them) in the same
 * three forms as the title: nothing says which of the two names the Orba shows as the Bass name. (The checkers' nit
 * R2-SampleSet: plan.soundNames holds the SampleSet names too, for the same reason.)
 * Round 3, the checkers' second review (nit N1-forms): a title or SoundPreset name the file holds as raw bytes
 * (43 61 66 C3 A9: CafÃ© one character per byte) also as a reader on the Orba decodes those bytes (byteReadings:
 * UTF-8, JUCE's lenient reader, bytes that are not UTF-8 left out: Café), each then decoded (entities) and as its
 * UTF-8 bytes. So a song's PresetRef name="Caf&#233;" or a saved state's Café is this sound's name too.
 */
const soundForms = ({ title, stem, soundNames }) => [...new Set([normName(title), normName(unXml(title)), normName(utf8AsBytes(unXml(title))), normName(stem),
  ...(Array.isArray(soundNames) ? soundNames : []).flatMap(x => [normName(x), normName(unXml(x)), normName(utf8AsBytes(unXml(x)))]),
  ...[title, ...(Array.isArray(soundNames) ? soundNames : [])].flatMap(x => byteReadings(x).flatMap(v => [normName(v), normName(unXml(v)), normName(utf8AsBytes(unXml(v)))]))])].filter(Boolean);
/** Does a name read from XML (a PresetRef name) equal one of these forms, decoded and normalised? */
const xmlNameIs = (v, forms) => { const x = normName(unXml(v)); return !!x && forms.includes(x); };
/** The Bass name register's reply carries 63 name bytes (the 2026-12-02 transcripts: a 67-byte reply); getBassName cuts at the first NUL. */
export const BASS_NAME_BYTES = 63;
/**
 * Round 3 (R9): what a Bass name is compared with, each normalised: the names of the sound as the settings file holds
 * them: its title, its stem and each SoundPreset and SampleSet name (plan.soundNames).
 * Hardening round 4 (2026-12-06, S3): bassNameCheck compares with these only when every one of them is plain printable
 * ASCII with no '&' (and the Bass name is plain too), so each name is used whole, as it is. The ASCII parts, the
 * combining-mark rule and the byte views of round 3 (R10) are gone with the names that needed them: such a name is
 * 'unsure' now. -> the normalised names, each once
 */
const bassAnchors = ({ title, stem, soundNames } = {}) => [...new Set([title, stem, ...(Array.isArray(soundNames) ? soundNames : [])].map(normName))].filter(Boolean);
/** Hardening round 4 (S3): printable ASCII only (no tab, no line break): the only text 'other' may be said for. */
const PLAIN_TEXT_RE = /^[\x20-\x7e]*$/;
/** A name of the sound that can be compared for sure (S3): printable ASCII and no '&', as written and with its entities decoded. */
const plainSoundName = x => [String(x ?? ''), unXml(x)].every(v => PLAIN_TEXT_RE.test(v) && !v.includes('&'));
/**
 * Is the Bass name the Orba gave (getBassName's { raw, text }) this sound (A2, hardening H9, rounds 2, 3 and 4)?
 *   'this':   equal, normalised (normName) on both sides, to a form of the title, of a SoundPreset or SampleSet name or
 *             to the stem (soundForms); or a name that filled the register (62 or more bytes before its NUL, so the
 *             Orba may have cut it) that a form starts with;
 *   'unsure': the app cannot show that it is another sound:
 *             - `sound` is not an object, or gives no name at all (round 3, the checkers' P2: nothing to compare with
 *               proves nothing);
 *             - hardening round 4 (S3): the Bass name's text or its register bytes (before their first NUL) hold
 *               anything outside printable ASCII 0x20-0x7E (a tab, a line break, a control byte, any byte from 0x80
 *               up), or a name of the sound (its title, its stem, each SoundPreset and SampleSet name, as written and
 *               with its entities decoded) holds anything outside 0x20-0x7E or an '&'. How the Orba shows such a name
 *               is not known, so no rule proves "another sound" for it. (A remove plan's names are always plain: S1,
 *               planUserPresetRemove refuses the rest as 'notPlain'. A stored record or a hand-made sound may not be.);
 *             - a reading of the Bass name (its text, its bytes one per byte) has no letter and no digit (round 3, the
 *               checkers' N3: the app has not read a name);
 *             - the Bass name, as its text or as its bytes, equals, starts with or is a start of a name of the sound
 *               (bassAnchors): the Orba may cut a name shorter than its register (the longest Bass name seen on
 *               hardware has 9 characters), or mark an edited sound with a suffix (round 3, R9: this can refuse a
 *               sound whose name only begins like the Bass name; picking another Bass clears it). A cut name with a
 *               suffix added ('Deep Su*' for the title 'Deep Sub Bass') is neither and so 'other': a known limit,
 *               accepted by the planner (R9-cut-plus-suffix, round 4);
 *   'other':  plain names on both sides, and none of the above: another sound;
 *   'empty':  no name at all, in the text or in the register bytes before their first NUL (round 3, R1: a text with
 *             no bytes behind it is no name; the caller refuses: bassUnread).
 */
export function bassNameCheck(bass, sound) {
  const text = String(bass?.text ?? '');
  const n = normName(text);
  if (!n) return 'empty';
  const raw = bass?.raw != null && typeof bass.raw.length === 'number' ? Array.from(bass.raw) : null;
  const end = raw ? raw.indexOf(0) : -1;
  const bytes = raw ? raw.slice(0, end < 0 ? raw.length : end) : null;
  // Round 3 (R1): register bytes that hold no name (only NULs or white space before the first NUL) are no name,
  // whatever the text says.
  if (bytes && !normName(latin1(Uint8Array.from(bytes)))) return 'empty';
  const used = bytes ? bytes.length : text.length;
  // Round 3 (the checkers' P2): no sound to compare with (null, a string, a record without any name) proves nothing.
  if (!sound || typeof sound !== 'object') return 'unsure';
  const forms = soundForms(sound);
  if (!forms.length) return 'unsure';
  if (forms.includes(n)) return 'this';
  if (used >= BASS_NAME_BYTES - 1 && forms.some(f => f.startsWith(n))) return 'this';
  // Hardening round 4 (S3): 'other' only for plain names on both sides; anything else is 'unsure'.
  if (!PLAIN_TEXT_RE.test(text) || (bytes && !bytes.every(c => c >= 0x20 && c <= 0x7e))) return 'unsure';
  if (![sound.title, sound.stem, ...(Array.isArray(sound.soundNames) ? sound.soundNames : [])].every(plainSoundName)) return 'unsure';
  const readings = [text, ...(bytes ? [latin1(Uint8Array.from(bytes))] : [])];
  // Round 3 (the checkers' N3): every reading must have a letter or a digit, else it is not a name the app has read.
  if (!readings.every(x => /[\p{L}\p{N}]/u.test(x))) return 'unsure';
  const anchors = bassAnchors(sound);
  const shown = [n, ...readings.slice(1).map(normName)];
  if (shown.some(b => b && anchors.some(a => b === a || b.startsWith(a) || a.startsWith(b)))) return 'unsure';
  return 'other';
}
/**
 * Yes or no, failing closed: true for every answer of bassNameCheck but 'other' ('this', 'unsure' and also 'empty':
 * no name read is no proof). Round 3 (R1): only 'other' says no.
 */
export function bassNamesSound(bass, sound) { const c = bassNameCheck(bass, sound); return c !== 'other'; }
/**
 * Round 3 (R1): the one test the restart rule (SPEC 6.5) uses: true only when the Bass name is not empty and
 * bassNameCheck says it is another sound ('other'); false for 'this', 'unsure' and 'empty' (bassNameCheck answers
 * 'empty', before anything else, for a text that is empty once normalised and for register bytes that hold no name
 * before their first NUL, so 'other' always has a name).
 * Round 3 (the checkers' P2): `sound` must be a whole remove plan's names, as planUserPresetRemove makes them: a title
 * that is a name once decoded, a stem, and soundNames (an array). A record without them (a stored record cut short,
 * { title, stem } without soundNames, null) never proves "another sound": false. Only such a plan can prove it.
 * Hardening round 4 (N4): soundNames must also hold at least one name (every real settings file and DeepSubE1 has a
 * SoundPreset name): a record whose names were lost ({ ..., soundNames: [] }) proves nothing either. The checkers'
 * review (N4-blank-soundNames): a blank entry is no name ({ ..., soundNames: [''] } proves nothing).
 */
export function bassIsAnother(bass, sound) {
  if (!normName(unXml(sound?.title))) return false;
  if (!normName(sound?.stem)) return false;
  if (!Array.isArray(sound?.soundNames)) return false;
  if (!sound.soundNames.some(x => normName(unXml(x)))) return false;
  return bassNameCheck(bass, sound) === 'other';
}
/**
 * The name="\u2026" values of every PresetRef of a song (A4, hardening H8): either quote, whitespace and line breaks
 * around '='. Each tag is read twice (round 2): up to its first '>', and quote by quote (a '>' inside an attribute
 * value does not end it); the names of both readings count, so an odd tag can only give more names.
 * Round 3, the checkers' second review (M1): as JUCE reads a tag, white space may sit between the '<' and PresetRef
 * (< PresetRef, <\r\nPresetRef); a comment there or between attributes (<<!---->PresetRef, fileName="x" <!-- c -->
 * name=) is read by step 6 in each reading with its comments taken out (noComments and juceNoComments), and a
 * processing instruction anywhere after the declaration is refused before (xmlUnsure, N2-PI).
 */
const PRESET_REF_TAGS = [/<\s*PresetRef\b[^>]*>/gi, /<\s*PresetRef\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi];
const presetRefNames = text => PRESET_REF_TAGS.flatMap(re => [...String(text).matchAll(re)].flatMap(m => [...m[0].matchAll(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map(x => x[1] ?? x[2])));
/**
 * Round 3 (R4): the first of these lower-case names that a text holds anywhere, in the text as read (one character
 * per byte) or with its XML entities decoded (subdirectory="X&#95;<hex>" names X_<hex>), in any case; else null.
 * Round 3 (the checkers' P1): in every reading of the text (readingsOf: as read, as JUCE reads its bytes, with bytes
 * that are not UTF-8 left out), each also with its comments taken out (noComments), as read and decoded.
 * The checkers' second review (M2): also with only the comments JUCE sees taken out (juceNoComments): noComments takes
 * a '<!--' in a quoted value for a comment and so may join text that is not joined.
 */
const commentReadings = text => readingsOf(text).flatMap(v => [v, noComments(v), juceNoComments(v)]);
const nameIn = (text, names) => {
  const texts = commentReadings(text).flatMap(x => [x.toLowerCase(), unXml(x).toLowerCase()]);
  return names.find(n => n && texts.some(x => x.includes(n))) ?? null;
};

/**
 * Hardening round 4 (2026-12-06, S1): the remove path handles only a plain settings file. It is checked on the file's
 * raw bytes before anything else reads them (planRemove), and anything else is refused 'notPlain'. Plain means:
 *   - every byte is printable ASCII (0x20-0x7E), a tab, a line feed or a carriage return (no BOM, no NUL, no 0x7F,
 *     nothing at or above 0x80, so no overlong form a lenient UTF-8 reader such as JUCE's reads as '"', '<' or '&');
 *   - no '<!' (a comment, a CDATA section, a DOCTYPE);
 *   - no '<?' after the XML declaration ('<?xml' and white space at the very start, up to its first '?>');
 *   - no tag gives the same attribute twice (names compared in any case: name= and Name= are the same name);
 *   - no attribute named name (in any case) has an '&' in its value (so a name is read the same with or without
 *     entity decoding).
 * Every '<' starts a tag for the last two rules (read quote by quote, as removeSampleRefs reads one, up to its first '>'
 * or '<' outside quotes: the checkers' review of round 4, PLAINWHY-QUADRATIC, so no '<' reads on past the next one and
 * the walk stays linear; a '<' inside a quoted value still starts a tag of its own). The real DeepSubE1
 * and all 177 settings files of the 2026-11-29 device backup are plain (scan of 2026-12-06). For such a file every
 * reader the earlier rounds modelled (Latin-1, UTF-8, JUCE's lenient reader, with or without entities, with or without
 * comments) sees the same document, so the names, the flags and the sound files the plan reads are the ones the Orba
 * reads. -> why the file is not plain, or null
 */
const PLAIN_TAG_RE = /<((?:[^<>"']|"[^"]*"|'[^']*')*)/y;
const plainWhy = bytes => {
  const bad = bytes.findIndex(c => !((c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d));
  if (bad >= 0) return `the byte 0x${bytes[bad].toString(16).padStart(2, '0')} at ${bad}, which is not plain text`;
  const x = latin1(bytes);
  if (x.includes('<!')) return 'a <! (a comment, a CDATA section or a DOCTYPE)';
  const decl = /^<\?xml[ \t\r\n]/.test(x) ? x.indexOf('?>') : -1;
  if ((decl >= 0 ? x.slice(decl + 2) : x).includes('<?')) return 'a <? that is not the XML declaration at its start';
  for (let i = x.indexOf('<'); i >= 0; i = x.indexOf('<', i + 1)) {
    PLAIN_TAG_RE.lastIndex = i;
    const a = attrList(PLAIN_TAG_RE.exec(x)[1]);
    const ks = a.map(([k]) => k.toLowerCase());
    const twice = ks.find((k, j) => ks.indexOf(k) !== j);
    if (twice) return `a tag that gives its ${twice} twice (in any case)`;
    if (a.some(([k, v]) => k.toLowerCase() === 'name' && v.includes('&'))) return 'a name with an & in it';
  }
  return null;
};

/**
 * Lay out the remove of a user Bass, Lead or Chord sound (pure; nothing is sent): its settings file in its part's
 * folder (the part is the one whose PresetEntry mode the file carries, ownparts.js; plan.part), its pool folder (from
 * the settings file's SampledSound references) and every sound file it names, with the PC copy's bytes,
 * smallest first. Refused (e.key) when a named sound file has no PC copy ('noPcCopy'), the settings file is
 * factory or read-only ('factory'), or the sound is not one user sound of one of those parts in one User pool
 * folder ('notMine'), also when the settings file does not read as a plain preset with the strict reader (round 2).
 * opts.part: when given, the part the caller's record says; it must be the file's part (notMine otherwise).
 * Round 3: the sound files are read with either quote and spaces around '=', a fileName, pool or subdirectory given
 * twice is notMine (R7); any element whose factory or readOnly is not "0" is 'factory' (R5); the plan carries the
 * SoundPreset names (soundNames, R2), which the Bass, the songs and the saved state are compared with too.
 * Hardening round 4 (2026-12-06): a settings file that is not plain (plainWhy, S1) is 'notPlain', checked on its raw
 * bytes before anything else; a PresetEntry uuid that is not 32 hex digits is notMine, and the plan carries it
 * (uuid, lower case, or null) for steps 4, 6 and 7 (S6). The checkers' review of round 4: the PresetEntry tag the plan
 * reads must be the strict reader's root with the same attributes (a '>' in one of its values, or a PresetEntry tag
 * in the XML declaration, is notMine), and the uuid is the root's.
 * pcFiles: Map or object, fileName -> bytes.
 */
export function planUserPresetRemove(presetName, presetBytes, pcFiles, { part = null } = {}) {
  try { return planRemove(presetName, presetBytes, pcFiles, part); }
  catch (e) { if (e && typeof e === 'object' && !e.key) e.key = 'notMine'; throw e; }   // a name or path guard (checkName, checkFile): not one of the user's sounds
}
function planRemove(presetName, presetBytes, pcFiles, wantPart) {
  const notMine = msg => keyed(fail(msg), 'notMine');
  const m = PRESET_RE.exec(String(presetName ?? ''));
  if (!m) throw notMine(`"${presetName}" is not <Stem>_<32hex>.artipreset (spec §3.2)`);
  checkName(presetName);
  // The folder and the remove rule come from the part, so after the mode is read (below).
  const pb = presetBytes instanceof Uint8Array ? presetBytes : Uint8Array.from(presetBytes ?? []);
  if (!pb.length || pb.length > 256 * 1024) throw notMine(`the settings file is ${pb.length} bytes`);
  // Hardening round 4 (S1): only a plain settings file is removed; checked on the raw bytes before anything reads them.
  const notPlain = plainWhy(pb);
  if (notPlain) throw keyed(fail(`${presetName} is not a plain settings file: it has ${notPlain}`), 'notPlain');
  const xml = latin1(pb);
  if (!isXml(xml)) throw notMine('the settings file is not XML');
  // The first '<PresetEntry' and the text up to the first '>' after it (as /<PresetEntry\b([^>]*)>/ reads it). The
  // checkers' review of round 4 (PLAINWHY-QUADRATIC, the same for this reading): found with indexOf, since that regex
  // tries again at every later '<PresetEntry' when no '>' follows, which takes quadratic time; when no '>' follows the
  // first one, none follows any later one either, so the answer is the same.
  const entryAt = /<PresetEntry\b/.exec(xml), entryEnd = entryAt ? xml.indexOf('>', entryAt.index) : -1;
  const entry = entryEnd < 0 ? null : [xml.slice(entryAt.index, entryEnd + 1), xml.slice(entryAt.index + entryAt[0].length, entryEnd)];
  if (!entry) throw notMine('the settings file has no PresetEntry');
  // H11: read as the firmware writes it (whitespace and line breaks around '=', either quote); a name or mode
  // given twice is refused (which one the Orba shows is not known).
  const ea = attrList(entry[1]);
  // Round 3 (the checkers' N4 and redteam N1): a name or mode written in another case (Name=, MODE=) is notMine: a
  // reader that ignores the case of attribute names would read that one (R7 refuses FileName= the same way).
  const oddCase = ea.find(([k]) => /^(name|mode)$/i.test(k) && k !== 'name' && k !== 'mode');
  if (oddCase) throw notMine(`the settings file gives its PresetEntry ${oddCase[0].toLowerCase()} as ${oddCase[0]}=, in another case`);
  const only = key => { const v = ea.filter(([k]) => k === key).map(([, x]) => x); if (v.length > 1) throw notMine(`the settings file gives its ${key} twice`); return v[0]; };
  const mode = only('mode'), title = only('name');
  // The part is the one whose mode the file carries (ownparts.js: Bass, Lead, Chords); a record's part must agree.
  const part = partOfMode(mode);
  if (!part) throw notMine(`the settings file is for "${mode}", not a part this app makes sounds for`);
  const word = OWN_PARTS[part].word;
  if (wantPart != null && wantPart !== part) throw notMine(`the settings file is for the ${word}, not "${wantPart}"`);
  const presetDir = OWN_PARTS[part].dir;
  checkFile(presetDir, presetName);
  if (!removeAllowedByPolicy(presetDir, presetName)) throw notMine(`${joinPath(presetDir, presetName)} is not a user ${word} settings file (spec K7b)`);
  // H11: no name, no remove: the part's name check (A2) compares the Orba's name for the part with this title.
  if (title == null || !normName(unXml(title))) throw notMine(`the settings file gives its sound no name (PresetEntry name), so the app cannot tell when it is the ${word}`);
  // Hardening round 4 (S6): the PresetEntry uuid (any case of the name; S1 lets it stand only once), when there, is
  // 32 hex digits as written (no entity), as in the real DeepSubE1 and all 177 settings files of the 2026-11-29 device
  // backup; steps 4, 6 and 7 look for it bare. The plan takes it from the strict reader's root (below).
  const uuidAsRead = ea.find(([k]) => k.toLowerCase() === 'uuid')?.[1];
  if (uuidAsRead != null && !/^[0-9a-f]{32}$/i.test(uuidAsRead)) throw notMine(`the settings file's PresetEntry uuid "${uuidAsRead}" is not 32 hex digits`);
  // The flags as Latin-1 text, as UTF-8 text (a no-break space before the quote) and with XML entities decoded
  // (factory="&#49;"): any of them refuses (round 2).
  if ([xml, new TextDecoder().decode(pb), unXml(xml)].some(x => FLAG_RE.test(x))) throw keyed(fail(`${presetName} says factory="1" or readOnly="1": a factory sound is never removed (spec K7b)`), 'factory');
  const refs = removeSampleRefs(xml, notMine);
  if (!refs.length) throw notMine('the settings file names no sound files');
  const tree = strictRead(xml, { title, mode, refs }, notMine);
  // Hardening round 4, the checkers' review (S6-uuid-after-gt, S6-UUID-FROM-DECOY): the PresetEntry tag read above (the
  // first '<PresetEntry' in the text, up to its first '>') must be the strict reader's root, with exactly its attributes:
  // the same names in the same order, the same values once decoded. A '>' inside one of its values (JUCE writes &gt;)
  // ends that reading early, and a PresetEntry tag before the root (in the XML declaration, which every reader skips)
  // is read instead of the root: either way the two differ, and the file is notMine. So the name, the mode and the
  // uuid the plan uses are always the root's.
  if (JSON.stringify(ea.map(([k, v]) => [k, unXml(v)])) !== JSON.stringify(tree.attrs)) throw notMine('the settings file\'s PresetEntry does not read the same with the strict reader (a > in one of its values, or a PresetEntry tag before the root)');
  const uuid = tree.attrs.find(([k]) => k.toLowerCase() === 'uuid')?.[1] ?? null;
  // Round 3 (R5): every element of the strict tree: a factory or readOnly attribute (any case) whose decoded value is
  // not exactly "0" ("1", "true", "01", "yes", "&#49;") refuses; a user's own settings file says "0" (the real
  // DeepSubE1 does; the 177 settings files of the 2026-11-29 device backup are all factory ones and say "1").
  const flagged = [];
  const walkFlags = el => { for (const [k, v] of el.attrs) if (/^(factory|readOnly)$/i.test(k) && v !== '0') flagged.push(`${k}="${v}" on <${el.tag}>`); el.children.forEach(walkFlags); };
  walkFlags(tree);
  if (flagged.length) throw keyed(fail(`${presetName} says ${flagged[0]}: only a settings file with factory="0" and readOnly="0" is removed (spec K7b)`), 'factory');
  const soundNames = soundPresetNames(xml, tree, notMine);
  const pools = new Set(refs.map(r => r.pool)), subs = new Set(refs.map(r => r.subdirectory));
  if (pools.size !== 1 || !pools.has('User')) throw notMine(`every sound file must be in the User pool; it uses ${[...pools].join(', ')}`);
  if (subs.size !== 1) throw notMine(`every sound file must be in one folder; it uses ${[...subs].join(', ')}`);
  const poolFolder = [...subs][0];
  if (!POOL_RE.test(poolFolder ?? '')) throw notMine(`pool folder "${poolFolder}" is not <Stem>_<32hex> (spec §3.2)`);
  const poolDir = `${USER_POOLS}/${poolFolder}`;
  const names = refs.map(r => r.fileName);
  if (new Set(names.map(n => String(n).toLowerCase())).size !== names.length) throw notMine('the settings file names the same sound file twice');
  const get = name => (pcFiles instanceof Map ? pcFiles.get(name) : pcFiles?.[name]);
  const wavs = refs.map(r => {
    if (!SAMPLE_RE.test(r.fileName ?? '')) throw notMine(`sound file name "${r.fileName}" is not <Stem><k>_<32hex>.wav (spec §3.2)`);
    checkFile(poolDir, r.fileName);
    if (!removeAllowedByPolicy(poolDir, r.fileName)) throw notMine(`${joinPath(poolDir, r.fileName)} is not a sound file in a User pool (spec K7b)`);
    const raw = get(r.fileName);
    if (!raw || !raw.length) throw keyed(fail(`the sound file ${r.fileName} has no copy on this PC, so it cannot be checked before it is deleted (spec K7b)`), 'noPcCopy');
    const bytes = raw instanceof Uint8Array ? raw : Uint8Array.from(raw);
    return { name: r.fileName, dir: poolDir, bytes, size: bytes.length };
  }).sort((a, b) => a.size - b.size);                                // smallest first
  const preset = { name: presetName, dir: presetDir, bytes: pb, size: pb.length };
  return { part, presetDir, preset, poolFolder, poolDir, wavs, title, stem: m[1], soundNames, totalBytes: wavs.reduce((n, w) => n + w.size, 0) + preset.size, uuid: uuid == null ? null : uuid.toLowerCase() };
}

/**
 * Round 3 (R7): the SampledSound references for the remove plan only, read as the firmware writes attributes
 * (attrList: either quote, whitespace and line breaks around '='), each tag read quote by quote (a '>' inside a value
 * does not end it). A fileName, pool or subdirectory given twice in one tag is notMine (which one the Orba uses is not
 * known), also when the two differ only in case (fileName and FileName: a reader that ignores case sees one name
 * twice); and a SampledSound tag written in another case (<sampledSound>) is notMine (a reader that ignores the
 * tag's case would see a sound file this plan does not). The install path keeps parseSampleRefs.
 * -> [{ fileName, pool, subdirectory }]
 */
function removeSampleRefs(xml, notMine) {
  const tags = re => (String(xml).match(re) ?? []).length;
  if (tags(/<SampledSound\b/gi) !== tags(/<SampledSound\b/g)) throw notMine('the settings file is not a plain preset file: a sound file entry is written <SampledSound> in another case');
  // The checkers' review of round 4 (PLAINWHY-QUADRATIC, the same for this reading): a tag is read up to its first '>'
  // outside quotes and never past a '<' outside quotes (else a file of many '<SampledSound' that never close takes
  // quadratic time), and every '<SampledSound' must be read as one whole tag that way: one that does not close before
  // the next '<', or never closes, is notMine (fails closed; before, it was left out and the strict reader refused it,
  // unless it stood in the XML declaration).
  const found = [...String(xml).matchAll(/<SampledSound\b((?:[^<>"']|"[^"]*"|'[^']*')*)>/g)];
  if (found.length !== tags(/<SampledSound\b/g)) throw notMine('the settings file is not a plain preset file: a sound file entry is not one whole tag');
  return found.map(m => {
    const a = attrList(m[1]);
    const one = k => { if (a.filter(([n]) => n.toLowerCase() === k.toLowerCase()).length > 1) throw notMine(`the settings file is not a plain preset file: a sound file entry gives its ${k} twice`); return a.find(([n]) => n === k)?.[1]; };
    return { fileName: one('fileName'), pool: one('pool'), subdirectory: one('subdirectory') };
  });
}

/**
 * Round 3 (R2): the SoundPreset names (name attributes of every <SoundPreset>, any case of the tag) as the file holds
 * them (entities kept; soundForms decodes them). They are read from the text and must be the ones the strict reader
 * read (decoded, same elements, same order), else notMine: a SoundPreset hidden where the strict reader does not look
 * (the XML declaration) leaves it unsure which name the Orba shows. -> [raw name, ...] (each name once)
 * Round 3, the checkers' review: the SampleSet names count the same way (nit R2-SampleSet: R2's reason, no hardware data
 * says which name the Orba shows, holds for them too; the real DeepSubE1 says SampleSet name="DeepSubE1", and in the
 * 2026-11-29 device backup 112 of the 118 settings files with a SampleSet name it differently from both their
 * PresetEntry and their SoundPreset, e.g. Upright / Acoustic Bass / ClassicAcousticBass). A SoundPreset or SampleSet name written in
 * another case (Name=, NAME=) is notMine (N4, redteam N1: a reader that ignores case would read that one).
 */
function soundPresetNames(xml, tree, notMine) {
  const els = [];
  const walk = el => { if (/^(soundpreset|sampleset)$/.test(el.tag.toLowerCase())) els.push(el); el.children.forEach(walk); };
  walk(tree);
  const fromTree = els.map(el => el.attrs.filter(([k]) => k === 'name').map(([, v]) => v));
  const tags = [...String(xml).matchAll(/<(?:SoundPreset|SampleSet)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)].map(m => attrList(m[1]));
  const oddCase = tags.flat().find(([k]) => k.toLowerCase() === 'name' && k !== 'name');
  if (oddCase) throw notMine(`the settings file gives a SoundPreset or SampleSet name as ${oddCase[0]}=, in another case`);
  const fromText = tags.map(a => a.filter(([k]) => k === 'name').map(([, v]) => v));
  if (JSON.stringify(fromText.map(ns => ns.map(unXml))) !== JSON.stringify(fromTree)) throw notMine('the settings file\'s SampleSet or SoundPreset names do not read the same with the strict reader');
  return [...new Set(fromText.flat())];
}

/**
 * Round 2 (the checkers' redteam N2 and H11 notes): the settings file must also read as a preset with the strict
 * reader (artipreset.parseXml: no comment, CDATA, DOCTYPE or processing instruction, no attribute given twice,
 * nothing after the root), and that reading must be the one planRemove's patterns made: <PresetEntry> as the root,
 * with the same name and mode, and exactly the same SampledSound entries (fileName, pool, subdirectory) in the same
 * order. Else which name and which sound files the Orba sees is not sure (a PresetEntry inside a comment or inside
 * the XML declaration, a doubled fileName). Throws notMine; round 3: returns the tree (root element).
 */
function strictRead(xml, { title, mode, refs }, notMine) {
  let root;
  try { root = parseXml(xml); } catch (e) { throw notMine(`the settings file is not a plain preset file (${e.message})`); }
  const attrOf = (el, k) => el.attrs.find(([n]) => n === k)?.[1];
  if (root.tag !== 'PresetEntry') throw notMine(`the settings file's root element is <${root.tag}>, not <PresetEntry>`);
  if (attrOf(root, 'name') !== unXml(title)) throw notMine('the settings file\'s PresetEntry name is not the one read from it');
  if (attrOf(root, 'mode') !== mode) throw notMine('the settings file\'s PresetEntry mode is not the one read from it');
  const sounds = [];
  const walk = el => { if (el.tag === 'SampledSound') sounds.push(el); el.children.forEach(walk); };
  walk(root);
  if (sounds.length !== refs.length || sounds.some((el, i) => ['fileName', 'pool', 'subdirectory'].some(k => attrOf(el, k) !== refs[i][k]))) throw notMine('the settings file\'s sound files do not read the same with the strict reader');
  return root;   // round 3: the tree, for the flags (R5) and the SoundPreset names (R2)
}

/**
 * Hardening H5: removeUserPreset does not trust the plan it is given. The plan is made again with
 * planUserPresetRemove from its own settings file name and bytes and its sound files' bytes (copies), and must be
 * that plan: the part and its folder (/Presets/Bass, /Presets/Lead or /Presets/Chord, from the settings file's
 * mode) and the settings file in it, the pool folder (/SamplePools/User/<pool folder>) and every sound file in it,
 * the stem of the file name, the title (the settings file's PresetEntry name) and exactly the sound files the
 * settings file names. -> { plan } (the fresh copy, used from then on) or { why }.
 */
function planAgain(plan) {
  let p;
  try {
    const copy = b => (b instanceof Uint8Array ? Uint8Array.from(b) : b);
    const pc = new Map((Array.isArray(plan?.wavs) ? plan.wavs : []).map(w => [w?.name, copy(w?.bytes)]));
    p = planUserPresetRemove(plan?.preset?.name, copy(plan?.preset?.bytes), pc);
  } catch (e) { return { why: `it cannot be made again from its own files: ${e?.message ?? e}` }; }
  const bad = [];
  if (plan.part !== p.part) bad.push(`part "${plan.part}"`);
  if (plan.presetDir !== p.presetDir) bad.push(`presetDir "${plan.presetDir}"`);
  if (plan.preset.dir !== plan.presetDir) bad.push(`preset.dir "${plan.preset.dir}"`);
  if (plan.poolFolder !== p.poolFolder) bad.push(`poolFolder "${plan.poolFolder}"`);
  if (plan.poolDir !== p.poolDir) bad.push(`poolDir "${plan.poolDir}"`);
  // p's sound files are the ones the settings file names, with the plan's bytes: the plan must name exactly those
  // files (no extra, none twice) and keep each in the pool folder.
  const names = ws => ws.map(w => String(w?.name)).sort().join('/');
  if (names(plan.wavs) !== names(p.wavs)) bad.push('the sound files');
  if (plan.wavs.some(w => w?.dir !== p.poolDir)) bad.push('the folder of a sound file');
  if (plan.stem !== p.stem) bad.push(`stem "${plan.stem}"`);
  if (plan.title !== p.title) bad.push(`title "${plan.title}"`);
  if (JSON.stringify(plan.soundNames ?? null) !== JSON.stringify(p.soundNames)) bad.push('the SoundPreset names');   // round 3 (R2)
  return bad.length ? { why: `the plan is not what its own files say: ${bad.join(', ')}` } : { plan: p };
}

/**
 * Remove a planned user sound with a remove-only FileSession (SPEC 6.3), steps 1-13 in this order, each through
 * step(label, fn, { guard }) (guard: removeStepGuard(label), A9):
 *   0 the plan is made again from its own files and must be the same plan, or 'notMine' (hardening H5);
 *   1 the factory list and version (loadRemoveGuards); the version must equal expectedVersion ('orbaChanged');
 *   (Bass, Lead or Chord: everything said here of the Bass, its name and /Presets/Bass is said of the plan's part,
 *   its name register (getPartName) and its folder; the refusal keys keep their Bass names.)
 *   2 the Bass name: refused if empty, unreadable or this sound, by title or stem, normalised, or a full-length
 *     name the title or stem starts with (A2, H9); round 2: also refused ('bassUnsure') when the names cannot be
 *     compared for sure: a character that is not plain ASCII in the title or the Bass name, or a shorter name the
 *     title or stem starts with (bassNameCheck); round 3: also a SoundPreset name (R2) and a Bass name that starts
 *     with a name of the sound (R9); round 4 (S3): a Bass name or a name of the sound that is not printable ASCII
 *     (or a name with an '&') is always 'unsure': only plain names can be 'other';
 *   3 /Presets/Bass: the settings file, if there, must be byte-identical or the whole remove is refused (D5);
 *     if it is not there, presetGone 'already' and only sound files are removed;
 *   4 every other non-factory settings file of the four parts must not name the pool folder or a sound file (A4);
 *     a folder inside a part's folder cannot be checked and refuses (H13), and so does anything in /Presets
 *     besides the four part folders (round 2);
 *   5 the pool folder: refused on a file the sound does not name; a named file that differs is left and
 *     named (D5); an identical one will be deleted;
 *   6 every song but the reserved autosave song is read: refused if one cannot be read or is not XML, or names
 *     the settings file, the pool folder or name="<Stem>" or name="<title>" in a PresetRef (A4, H8); a folder in
 *     /Songs cannot be checked and refuses (H13);
 *   7 the saved state (PersistentState.xml): refused if unreadable, if a whole attribute value or a whole text is
 *     the settings file, the stem or the title (round 2), or if it holds the settings file name or the pool folder
 *     name anywhere (H7);
 *   8 the counters (logged only);
 *      then no file to be deleted may be on the factory list this session read ('factory', H6);
 *   9 the Bass name again, just before the first delete (A7);
 *   9a P4b1, checkOnly (the read-only pre-check, SPEC 6.7 step 2): return { checkedOnly: true, pass: true, wouldDelete
 *      (paths in delete order), wouldDeleteBytes, left } here, after checks 1-9 (or after step 12's place when there is
 *      nothing to delete), so the pre-check and the run share every check. Only in a session with readOnly true and
 *      removeOnly not true: anything else (or checkOnly not true or false) throws before anything is sent;
 *   9b P4b1, holdIfPresetGone (first-remove mode): when step 3 found no settings file, return { heldBack: true, left }
 *      here, before any delete (pass and refused stay false);
 *  10 the settings file first (deleteCheckedFile: list, read back, one DeleteFile, list); skipped when 'already';
 *  11 stopAfterPreset (first-remove mode): return { partly: true, left } once step 10 ran;
 *  12 the sound files, smallest first, one deleteCheckedFile each (each lists after);
 *  13 a last listing of the pool folder (the empty folder stays) and the counters again.
 * Round 3 (R4): steps 4, 6 and 7 look for the names in the text as read and with XML entities decoded, and also for
 * the settings file's id (its name without '.artipreset'); in step 4 a settings file that is not XML refuses
 * ('otherUnread'). Round 3 (R3): a file counts as deleted only when its step returns the { deleted: true }
 * deleteCheckedFile answered in that same step; anything else stops the remove as 'internal' ('noResult').
 * Round 3, the checkers' review: steps 4, 6 and 7 search every reading of a text (readingsOf: as read, as JUCE's
 * lenient UTF-8 reader reads its bytes, with bytes that are not UTF-8 left out), each also with its comments taken out;
 * a text xmlUnsure cannot search for sure (a DTD or entity, CDATA, another encoding, a reference unXml does not decode)
 * refuses otherUnread / songUnread / stateUnread (P1); step 7 also compares the last part of a path with the whole
 * names (redteam N4). The checkers' second review: each reading is also searched with only the comments JUCE sees
 * taken out (juceNoComments, M2; the '&' check of xmlUnsure uses only that one), step 6 reads a PresetRef tag as JUCE
 * does (white space after '<', comments in the tag, M1), and a processing instruction after the declaration refuses
 * (N2-PI).
 * Hardening round 4 (2026-12-06):
 *   S5 every fn handed to the stepper is one-shot: a second call, or a call after its step returned or threw, throws
 *      (kind 'internal', reason 'oneShot') and sends nothing; the remove then stops as 'internal' (reason 'oneShot').
 *      A call still running when its step returns is waited for. A Bass name read (steps 2 and 9) counts only when
 *      its step gave back the very answer getBassName gave in it; otherwise 'internal' (reason 'noResult'), before
 *      anything more is sent;
 *   S6 steps 4, 6 and 7 also look for the bare 32-hex ids, in any case: the settings file's (its file name's, and its
 *      PresetEntry uuid when it has one) and the pool folder's (reason 'bareId');
 *   S7 a listing that holds the settings file's name (in /Presets/Bass, steps 3 and 4) or a sound file's or the pool
 *      folder's name (step 5) more than once, in any case, refuses: presetDiffers / extraFile (reason 'caseTwin');
 *      step 4 skips only the settings file's exact name, and only when step 3 found it (the checkers' review).
 *   (the checkers' review) S5: once a call was refused, no fn runs any more, also the running step's own; the Bass
 *      name counts as getBassName gave it in its step (a copy taken there), whatever the step does with it after.
 * r: { presetGone (true | 'already' | false), deleted[], deletedUncounted[], leftDifferent[], absent[], left[], leftBytes,
 * refused, refusedWhy { key, text, file? }, partly, pass, checkedOnly, wouldDelete[], wouldDeleteBytes, heldBack (P4b1: 9a and
 * 9b; false, [], 0 and false in every other run), ... }. The checkers' second review (redteam N1): a file that
 * deleteCheckedFile deleted ({ deleted: true } in that call) but whose step did not prove it (R3) is in
 * deletedUncounted, not in deleted and not in left; the remove still stops there ('internal'). Thrown: a stop (lost reply, open file, busy) or a device error.
 * A delete that deleteCheckedFile refuses because the file changed on the Orba gives 'changedAtDelete'; any other
 * refusal there is a program error, 'internal'; an error that is not a refusal is thrown unchanged (H6).
 */
export async function removeUserPreset(s, plan, opts = {}) {
  const ctx = {};
  try { return await removeSteps(s, plan, opts ?? {}, ctx); }
  catch (e) {
    // Hardening round 4 (S5): a step's work called again or after its step ended (in a step whose error is not
    // caught below) stops the remove as a program error, 'internal' (oneShot); a stop is thrown as always.
    if (!ONE_SHOT.has(e) || !ctx.refuseWith || ctx.hard() || s?.stopped) throw e;
    return ctx.refuseWith('internal', INTERNAL_TEXT, { reason: 'oneShot', detail: e.message });
  }
}
async function removeSteps(s, plan, { step = (label, fn) => fn(), r = {}, expectedVersion = null, stopAfterPreset = false, checkOnly = false, holdIfPresetGone = false } = {}, ctx = {}) {
  // P4b1 (9a): the read-only pre-check runs only in a read-only session that is not removeOnly; nothing is sent before.
  if (checkOnly !== false && checkOnly !== true) throw new Error('internal: checkOnly must be true or false');
  if (checkOnly && !(s?.readOnly === true && s?.removeOnly !== true)) throw new Error('internal: checkOnly needs a read-only session that is not removeOnly');
  Object.assign(r, { presetGone: false, deleted: [], deletedUncounted: [], leftDifferent: [], absent: [], left: [], leftBytes: null, refused: false, refusedWhy: null, partly: false, pass: false, checkedOnly: false, wouldDelete: [], wouldDeleteBytes: 0, heldBack: false });
  // 0. The plan is not trusted (H5): made again from its own files, it must be the same plan; from here on the
  // fresh copy is used, so nothing the caller changes in its plan object later reaches the Orba.
  const again = planAgain(plan);
  if (again.why) {
    Object.assign(r, { refused: true, refusedWhy: { key: 'notMine', text: 'This sound’s files on this PC do not match each other, so nothing was removed.', detail: again.why } });
    return r;
  }
  plan = again.plan;
  const t = plan.title;
  const presetPath = joinPath(plan.presetDir, plan.preset.name);
  // Round 3 (R4): the names other files may hold this sound by (steps 4, 6 and 7): the settings file's id, its name
  // without '.artipreset' (so the full name is found too; it carries 32 hex digits, so nothing else matches it by
  // chance), and the pool folder (step 4: the sound files too).
  const idLow = plan.preset.name.toLowerCase().replace(/\.artipreset$/, ''), poolLow = plan.poolFolder.toLowerCase();
  // Hardening round 4 (S6): the bare 32-hex ids, lower case: the settings file's (its file name's, and its PresetEntry
  // uuid when it has one) and the pool folder's. Another file may name the sound by its id alone (Connect keys files by
  // their uuid; an older stem kept after a rename).
  const bareIds = [...new Set([PRESET_RE.exec(plan.preset.name)[2], plan.uuid, plan.poolFolder.slice(-32)].filter(Boolean).map(x => x.toLowerCase()))];
  // Hardening round 4 (S5): every fn handed to the stepper is one-shot (once). A second call, or a call after its step
  // returned or threw, throws (oneShotError) and sends nothing; after such a call the remove stops at its next step,
  // before that step sends anything, and a step in which it happened ends in that error. A call still running when the
  // step returns is waited for, so nothing of a step is in flight when the remove goes on.
  // The checkers' review (S5-ONCE-IGNORES-BROKEN, S5-one-shot-windows): once a call was refused, every later call of any
  // step's fn is refused too, also the fn of the step that is running (a stale call made inside a step before its own
  // fn): nothing more is sent. "After its step returned" means after run() saw the step settle: a call the stepper
  // queued (Promise.resolve().then(fn)) that runs before that is waited for and counts in its step.
  let oneShotBroken = false;
  const run = async (label, fn) => {
    if (oneShotBroken) throw oneShotError(label);
    let state = 'ready', inner = null;
    const once = () => {
      if (state !== 'ready' || oneShotBroken) { oneShotBroken = true; throw oneShotError(label); }
      state = 'called';
      const v = fn();
      inner = Promise.resolve(v).then(() => {}, () => {});
      return v;
    };
    let value;
    try { value = await step(label, once, { guard: removeStepGuard(label) }); }
    finally { state = 'settled'; if (inner) await inner; }
    if (oneShotBroken) throw oneShotError(label);
    return value;
  };
  const hard = () => !!(s.openFile || s.stopKind === 'timeout' || s.stopKind === 'watchdog');
  // A check that cannot be made refuses; a stop is thrown; so is a step's work called twice (S5: a program error).
  const attempt = async (label, fn) => { try { return { value: await run(label, fn) }; } catch (e) { if (hard() || ONE_SHOT.has(e)) throw e; return { error: e }; } };
  let presetThere = false, toDelete = [], poolSeen = false;
  // r.left: what is still on the Orba; a file deleteCheckedFile deleted that its step did not prove (r.deletedUncounted,
  // the checkers' second review, redteam N1) is not left there.
  const gone = p => r.deleted.includes(p) || r.deletedUncounted.includes(p);
  const leftNow = () => {
    if (!poolSeen) return;
    const files = [...(presetThere && r.presetGone !== true && !gone(presetPath) ? [{ path: presetPath, size: plan.preset.size }] : []),
      ...toDelete.filter(w => !gone(joinPath(w.dir, w.name))).map(w => ({ path: joinPath(w.dir, w.name), size: w.size })), ...r.leftDifferent];
    r.left = files.map(f => f.path);
    r.leftBytes = files.reduce((n, f) => n + f.size, 0);
  };
  const refuseWith = (key, text, extra = {}) => { r.refused = true; r.refusedWhy = { key, text, ...extra }; leftNow(); return r; };
  Object.assign(ctx, { refuseWith, hard });
  // The part's sound now (Bass, Lead or Chord: plan.part, from the settings file's mode). The refusal keys keep their
  // Bass names (bassUnread, bassIsThis, bassChanged, bassUnsure) and r.bassNames its name: they mean "the part's".
  const word = OWN_PARTS[plan.part].word;
  const partRefusal = async (label, key) => {
    // Hardening round 4 (S5): the part's name counts only when its step gave back the very answer getPartName gave in
    // it (as R3 for a delete). A kept or made-up answer, or one given without running the read, proves nothing: the
    // remove stops as a program error, 'internal' (noResult), before anything more is sent.
    // The checkers' review (S5-bass-proof-identity-only): what counts is getPartName's answer as it was when it came
    // (its text and a copy of its bytes, taken in the step's own work), never the returned object's fields later (a
    // stepper that gives back the same object with its text or bytes changed changes nothing).
    let ran = false, real, seen = null;
    const b = await attempt(label, async () => {
      real = await s.getPartName(plan.part);
      seen = { text: real?.text, raw: real?.raw != null && typeof real.raw.length === 'number' ? Array.from(real.raw) : null };
      ran = true;
      return real;
    });
    if (!b.error && !(ran && b.value === real)) return refuseWith('internal', INTERNAL_TEXT, { reason: 'noResult' });
    const name = b.error ? '' : String(seen?.text ?? '').trim();
    (r.bassNames ||= []).push(name || null);
    const is = name ? bassNameCheck(seen, plan) : 'empty';
    if (is === 'empty') return refuseWith('bassUnread', `The app could not read which sound is the ${word}, so nothing was removed.`);
    if (is === 'this') {
      return key === 'bassIsThis' ? refuseWith(key, `${t} is the ${word} now. First pick another ${word}.`)
        : refuseWith(key, `${t} became the ${word} just before the first file was to be removed. Nothing was removed.`);
    }
    // Round 2: fail closed when the names cannot be compared for sure (bassNameCheck 'unsure').
    if (is === 'unsure') {
      return refuseWith('bassUnsure', plainName(plan.title) && plainName(unXml(plan.title))
        ? `The app cannot tell for sure that ${t} is not the ${word} now, so nothing was removed. First pick another ${word}.`
        : `${t}’s name has a letter the app cannot compare with the ${word} name your Orba shows, so nothing was removed.`);
    }
    return null;
  };

  // 1. The factory list and the content version, read in this session.
  const g = await attempt('read the factory list and version', () => s.loadRemoveGuards());
  if (g.error) return refuseWith('guards', 'The app could not read your Orba’s own list of its files, so nothing was removed.', { detail: g.error.message });
  r.contentVersion = g.value.version;
  r.factoryCount = g.value.count;
  const want = typeof expectedVersion === 'string' ? expectedVersion.trim().toLowerCase() : '';
  if (!want || g.value.version !== want) return refuseWith('orbaChanged', 'Your Orba changed since this app last listed it, so nothing was removed.');

  // 2. The part's sound now (the Bass for a Bass sound) is another sound.
  if (await partRefusal(`read the ${word} name`, 'bassIsThis')) return r;

  // 3. The settings file: identical, or the whole remove is refused (D5); not there: only sound files go.
  const bass = await run(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
  // Hardening round 4 (S7): the settings file's name more than once (in any case: a store that keeps case apart may
  // hold both): which one the Orba reads is not known, so the whole remove is refused.
  const presetLowName = plan.preset.name.toLowerCase();
  if (bass.filter(e => e.name.toLowerCase() === presetLowName).length > 1) return refuseWith('presetDiffers', `${t}’s settings file on your Orba is not the one on this PC, so nothing was removed.`, { file: presetPath, reason: 'caseTwin' });
  const pe = bass.find(e => e.name.toLowerCase() === plan.preset.name.toLowerCase());
  if (pe) {
    if (pe.dir || pe.name !== plan.preset.name) return refuseWith('presetDiffers', `${t}’s settings file on your Orba is not the one on this PC, so nothing was removed.`, { file: presetPath });
    const back = await run(`read back before delete ${plan.preset.name}`, () => s.readFile(plan.presetDir, plan.preset.name));
    if (!sameBytes(back, plan.preset.bytes)) return refuseWith('presetDiffers', `${t}’s settings file on your Orba is not the one on this PC, so nothing was removed.`, { file: presetPath });
    presetThere = true;
  } else {
    r.presetGone = 'already';
    r.presetNote = 'The settings file is not on your Orba. Only sound files are removed.';
  }

  // 4. No other settings file (outside the factory list) names this sound's folder or files (A4). Round 2: /Presets
  // itself holds only the four part folders; anything else there (a fifth folder, a file) is not checked here, so it
  // refuses. Round 3 (R4): the settings file's id too, also with entities decoded; a settings file that is not XML refuses.
  const partNames = PRESET_DIRS.map(d => d.slice(PRESETS_DIR.length + 1).toLowerCase());
  for (const e of await run(`list ${PRESETS_DIR}`, () => s.listDirectory(PRESETS_DIR))) {
    if (!e.dir || !partNames.includes(e.name.toLowerCase())) return refuseWith('otherUnread', `Your Orba has ${e.dir ? 'a folder' : 'a file'} ${e.name} with its sounds that the app cannot check, so it cannot tell if something there uses ${t}’s sound files. Nothing was removed.`, { file: joinPath(PRESETS_DIR, e.name) });
  }
  for (const dir of PRESET_DIRS) {
    const entries = await run(`list ${dir}`, () => s.listDirectory(dir));
    // Hardening round 4 (S7): the same in this listing of /Presets/Bass (the Orba may have changed since step 3).
    if (dir === plan.presetDir && entries.filter(e => e.name.toLowerCase() === presetLowName).length > 1) return refuseWith('presetDiffers', `${t}’s settings file on your Orba is not the one on this PC, so nothing was removed.`, { file: presetPath, reason: 'caseTwin' });
    for (const e of entries) {
      // H13: a folder inside a part's folder may hold settings files this check cannot see: refused.
      if (e.dir) return refuseWith('otherUnread', `Your Orba has a folder ${e.name} with its sounds that the app cannot check, so it cannot tell if something there uses ${t}’s sound files. Nothing was removed.`, { file: joinPath(dir, e.name) });
      if (!/\.artipreset$/i.test(e.name)) continue;
      // Hardening round 4 (S7): only the exact name is skipped; one named like it in another case is read as another
      // settings file. The checkers' review (STEP4-EXACT-SKIP-WHEN-ABSENT, ALREADY-STEP4-SKIP): and only when step 3
      // found it there and byte-identical (step 10's deleteCheckedFile checks its bytes again before any sound file
      // goes); when step 3 did not, a file of that name seen now is read as another settings file.
      if (presetThere && dir === plan.presetDir && e.name === plan.preset.name) continue;
      if (s.isFactoryFile(dir, e.name)) continue;
      const file = joinPath(dir, e.name), other = stemOfFile(e.name);
      const got = await attempt(`read ${file} (another sound)`, () => s.readFile(dir, e.name));
      if (got.error) return refuseWith('otherUnread', `${other} could not be read, so the app cannot tell if it uses ${t}’s sound files. Nothing was removed.`, { file });
      const text = latin1(got.value);
      // Round 3 (R4): a settings file that is not XML (UTF-16, no <?xml at its start) may name the sound in a form not
      // looked for here: refused.
      if (!isXml(text)) return refuseWith('otherUnread', `${other} is not a settings file the app can read, so it cannot tell if it uses ${t}’s sound files. Nothing was removed.`, { file });
      // Round 3 (the checkers' P1): XML the search cannot read for sure (xmlUnsure: a DTD or CDATA section, another
      // encoding, a reference unXml does not decode) may name the sound in a way not looked for here: refused.
      if (xmlUnsure(text)) return refuseWith('otherUnread', `${other} is not a settings file the app can read, so it cannot tell if it uses ${t}’s sound files. Nothing was removed.`, { file, reason: xmlUnsure(text) });
      if (nameIn(text, [poolLow, idLow, ...plan.wavs.map(w => w.name.toLowerCase())])) return refuseWith('otherUses', `${other} uses ${t}’s sound files.`, { file });
      // Hardening round 4 (S6): the bare ids too.
      if (nameIn(text, bareIds)) return refuseWith('otherUses', `${other} uses ${t}’s sound files.`, { file, reason: 'bareId' });
    }
  }

  // 5. The pool folder: only this sound's files; identical ones go, a different one is left and named (D5).
  const pools = await run(`list ${USER_POOLS}`, () => s.listDirectory(USER_POOLS));
  const pf = pools.find(e => e.name.toLowerCase() === plan.poolFolder.toLowerCase());
  // Hardening round 4 (S7): the pool folder's name more than once (in any case): which one the Orba reads is not known.
  if (pools.filter(e => e.name.toLowerCase() === plan.poolFolder.toLowerCase()).length > 1) return refuseWith('extraFile', `Your Orba holds more than one folder named like ${t}’s folder, so nothing was removed.`, { file: plan.poolDir, reason: 'caseTwin' });
  if (pf && !pf.dir) return refuseWith('extraFile', `Your Orba holds a file named like ${t}’s folder, so nothing was removed.`, { file: plan.poolDir });
  if (pf) {
    const pool = await run(`list ${plan.poolDir}`, () => s.listDirectory(plan.poolDir));
    // Hardening round 4 (S7): a sound file's name more than once, in any case (also exactly the same name twice in one
    // listing); checked before the extra file, so a twin in another case says so (caseTwin).
    const twin = plan.wavs.find(w => pool.filter(e => e.name.toLowerCase() === w.name.toLowerCase()).length > 1);
    if (twin) return refuseWith('extraFile', `${t}’s folder on your Orba holds ${twin.name} more than once, so nothing was removed.`, { file: joinPath(plan.poolDir, twin.name), reason: 'caseTwin' });
    const extra = pool.find(e => e.dir || !plan.wavs.some(w => w.name === e.name));
    if (extra) return refuseWith('extraFile', `${t}’s folder on your Orba holds ${extra.name}, which is not one of its sound files, so nothing was removed.`, { file: joinPath(plan.poolDir, extra.name) });
    for (const w of plan.wavs) {
      if (!pool.some(e => e.name === w.name)) { r.absent.push(w.name); continue; }
      const back = await run(`read back before delete ${w.name}`, () => s.readFile(w.dir, w.name));
      if (sameBytes(back, w.bytes)) toDelete.push(w);
      else r.leftDifferent.push({ name: w.name, path: joinPath(w.dir, w.name), size: back.length });
    }
  } else r.absent.push(...plan.wavs.map(w => w.name));
  toDelete = toDelete.slice().sort((a, b) => a.size - b.size);    // smallest first
  poolSeen = true;

  // 6. Songs: every one but the reserved autosave song is read and does not name this sound (A4): not the settings
  // file, not the pool folder, and no PresetRef name="…" that is the stem or the title (H8: real songs keep the
  // title, name="Orba 2 Bass"; either quote, line breaks around '='; round 2: every form of soundForms, so a title
  // the song holds as UTF-8 bytes counts too; round 3: the SoundPreset names too (R2), the settings file's id, and the
  // text with its entities decoded (R4); the checkers' second review (M1): each reading with its comments taken out
  // too, noComments and juceNoComments, so a comment in a PresetRef tag hides no name).
  const refForms = soundForms(plan);
  const songs = await run(`list ${SONGS_DIR}`, () => s.listDirectory(SONGS_DIR));
  for (const e of songs) {
    // H13: a folder in /Songs may hold songs this check cannot see: refused.
    if (e.dir) return refuseWith('songUnread', `Your Orba has a folder ${e.name} with its songs that the app cannot check, so it cannot tell if a song there uses ${t}. Nothing was removed.`, { file: joinPath(SONGS_DIR, e.name) });
    if (AUTOSAVE_RE.test(e.name)) continue;
    const file = joinPath(SONGS_DIR, e.name), song = stemOfFile(e.name);
    const got = await attempt(`read song ${e.name}`, () => s.readFile(SONGS_DIR, e.name));
    const text = got.error ? null : latin1(got.value);
    if (text == null || !isXml(text)) return refuseWith('songUnread', `${song} could not be read, so the app cannot tell if it uses ${t}. Nothing was removed.`, { file });
    // Round 3 (the checkers' P1): XML the search cannot read for sure (xmlUnsure): refused.
    if (xmlUnsure(text)) return refuseWith('songUnread', `${song} could not be read, so the app cannot tell if it uses ${t}. Nothing was removed.`, { file, reason: xmlUnsure(text) });
    if (nameIn(text, [idLow, poolLow]) || commentReadings(text).flatMap(presetRefNames).some(v => xmlNameIs(v, refForms))) return refuseWith('songUses', `${song} uses ${t}.`, { file });
    // Hardening round 4 (S6): the bare ids too.
    if (nameIn(text, bareIds)) return refuseWith('songUses', `${song} uses ${t}.`, { file, reason: 'bareId' });
  }

  // 7. The saved state: read and parsed; no whole value is the settings file, the stem or the title, and (H7) the
  // settings file name or the pool folder name is nowhere in it (a path such as Presets/Bass/<file>): both carry
  // 32 hex digits, so nothing else matches them by chance. Round 3 (R4): also the settings file's id
  // (Slot_1="Presets/Bass/<id>"), and in the text with its entities decoded.
  const statePath = joinPath(STATE_FILE.dir, STATE_FILE.name);
  const st = await attempt(`read ${statePath}`, () => s.readFile(STATE_FILE.dir, STATE_FILE.name));
  const stText = st.error ? null : latin1(st.value);
  if (stText == null || !isXml(stText) || !/<TemariState\b/.test(stText)) return refuseWith('stateUnread', 'The app could not read your Orba’s saved state, so nothing was removed.', { file: statePath });
  // Round 3 (the checkers' P1 and redteam N4): XML the search cannot read for sure (xmlUnsure; a CDATA section too,
  // which the whole-value check below does not see through; comments are taken out below): refused.
  if (xmlUnsure(stText)) return refuseWith('stateUnread', 'The app could not read your Orba’s saved state, so nothing was removed.', { file: statePath, reason: xmlUnsure(stText) });
  // Round 2: a whole value is an attribute value or the text between two tags, decoded and normalised; it refuses
  // when it is the settings file, the stem or the title (any form of soundForms).
  // Round 3 (the checkers' P1 and redteam N4): the values of every reading of the text (readingsOf), each also with its
  // comments taken out (<X>TEST<!---->SND</X>); the checkers' second review (M2): also only the comments JUCE sees
  // (juceNoComments: <X a="<!--"/><Y>TEST<!-- -->SND</Y> is TESTSND to it).
  const valuesOf = x => [...attrList(x).map(([, v]) => v), ...[...x.matchAll(/>([^<]*)</g)].map(m => m[1])];
  const values = commentReadings(stText).flatMap(valuesOf);
  const presetLow = plan.preset.name.toLowerCase();   // letters, digits, '_', '.': no entities
  const wholeForms = new Set([presetLow, ...soundForms(plan)]);
  const wholeName = v => { const x = normName(unXml(v)); return !!x && wholeForms.has(x); };
  if (values.some(wholeName)) return refuseWith('stateUses', `Your Orba’s saved state names ${t}, so nothing was removed.`, { file: statePath });
  // Round 3 (the checkers' redteam N4): the last part of a path is a whole value too (Slot_1="Presets/Bass/TESTSND",
  // with no hex part, so the search for the id below misses it).
  const lastPart = v => normName(unXml(v).split(/[\\/]/).pop());
  if (values.some(v => /[\\/]/.test(unXml(v)) && wholeForms.has(lastPart(v)))) return refuseWith('stateUses', `Your Orba’s saved state names ${t}, so nothing was removed.`, { file: statePath });
  // H7, round 3 (R4): the settings file's id (so its name too) or the pool folder name anywhere, as read or decoded.
  if (nameIn(stText, [idLow, poolLow])) return refuseWith('stateUses', `Your Orba’s saved state names ${t}, so nothing was removed.`, { file: statePath });
  // Hardening round 4 (S6): the bare ids too.
  if (nameIn(stText, bareIds)) return refuseWith('stateUses', `Your Orba’s saved state names ${t}, so nothing was removed.`, { file: statePath, reason: 'bareId' });

  // 8. The counters, for the record (never a gate).
  r.countersBefore = await run('counters before', () => s.getCounters());

  const del = async f => {
    // Round 3 (R3): got is what the step gave back; real is what deleteCheckedFile itself answered in this call.
    // The checkers' second review (redteam N1-uncounted-real-delete): out is true once deleteCheckedFile answered
    // { deleted: true } in this call, whatever the step did after; a file deleted so that its step did not prove is
    // put in r.deletedUncounted (never in r.deleted, and not in r.left: it is gone), before any refusal or throw.
    let got, real, out = false;
    const file = joinPath(f.dir, f.name);
    const uncounted = () => { if (out && !r.deletedUncounted.includes(file)) r.deletedUncounted.push(file); };
    try { got = await run(`delete ${f.name}`, async () => { real = await s.deleteCheckedFile(f.dir, f.name, f.bytes, { allowRemove: true }); if (real?.deleted === true) out = true; return real; }); }
    catch (e) {
      // H6: an error that is not a refusal (a stop, a lost reply, a device error) is thrown unchanged. A refusal
      // that says the file changed on the Orba (deleteCheckedFile's err.reason) is changedAtDelete; any other
      // refusal is a program error of this app: 'internal'. Either way the remove stops there. The checkers' second
      // review: after a delete went out in this step (out), a refusal is 'internal' (the step ran the delete again).
      // Hardening round 4 (S5): the delete's work called a second time (or the remove stopped by such a call before):
      // 'internal' (oneShot); that call sent nothing.
      if (ONE_SHOT.has(e) && !s.stopped && !hard()) { uncounted(); refuseWith('internal', INTERNAL_TEXT, { file, reason: 'oneShot', detail: e.message }); return true; }
      uncounted();
      if (e?.kind !== 'refused' || s.stopped) throw e;
      if (!out && DELETE_CHANGED_REASONS.includes(e.reason)) { refuseWith('changedAtDelete', `${f.name} changed on your Orba just before it was to be removed, so it was left there.`, { file }); return true; }
      refuseWith('internal', 'The app stopped the remove: something in it was not as expected. Nothing more was removed.', { file, reason: e.reason ?? null, detail: e.message });
      return true;
    }
    // Round 3 (R3): a file counts as deleted only when its step gave back deleteCheckedFile's own answer of this call
    // and that answer is { deleted: true } (it throws otherwise). Anything else (nothing, a value kept from before or
    // made up, a stepper that caught an error and went on, or did not run the delete, an answer that does not say
    // deleted: true) proves nothing: the remove stops as a program error, and nothing more is deleted.
    const proved = real?.deleted === true && got === real;
    if (!proved) {
      uncounted();
      refuseWith('internal', 'The app stopped the remove: something in it was not as expected. Nothing more was removed.', { file, reason: 'noResult' });
      return true;
    }
    return false;
  };
  if (presetThere || toDelete.length) {
    // H6: no file about to be deleted is on the factory list this session read (deleteCheckedFile refuses
    // those too, but as a program error; this says it plainly, before the Bass is read again).
    const factoryFile = [plan.preset, ...toDelete].find(f => s.isFactoryFile(f.dir, f.name));
    if (factoryFile) return refuseWith('factory', `${t} is one of your Orba’s own sounds, so nothing was removed.`, { file: joinPath(factoryFile.dir, factoryFile.name) });
    // 9. The part's name again, immediately before the first delete (A7).
    if (await partRefusal(`read the ${word} name again`, 'bassChanged')) return r;
    // 9a. P4b1: the read-only pre-check (checkOnly) ends here, after checks 1-9, before anything is deleted.
    if (checkOnly) {
      r.checkedOnly = true;
      r.wouldDelete = [...(presetThere ? [presetPath] : []), ...toDelete.map(w => joinPath(w.dir, w.name))];
      r.wouldDeleteBytes = (presetThere ? plan.preset.size : 0) + toDelete.reduce((k, w) => k + w.size, 0);
      leftNow(); r.pass = true; return r;
    }
    // 9b. P4b1: first-remove mode on the 'already' path (holdIfPresetGone): the settings file is not on the Orba, so
    // stopAfterPreset cannot apply; nothing is deleted and the run is held back.
    if (!presetThere && holdIfPresetGone === true) { r.heldBack = true; leftNow(); return r; }
    // 10. The settings file first.
    if (presetThere) {
      if (await del(plan.preset)) return r;
      r.presetGone = true;
      r.deleted.push(presetPath);
      // 11. First-remove mode: stop after the settings file.
      if (stopAfterPreset) { r.partly = true; leftNow(); return r; }
    } else await run('skipped: the settings file is not on the Orba', () => 'skipped');   // guard: false (removeStepGuard)
    // 12. The sound files, smallest first; each delete lists after.
    for (const w of toDelete) {
      if (await del(w)) return r;
      r.deleted.push(joinPath(w.dir, w.name));
    }
  } else r.nothingToDelete = true;
  // 9a. P4b1: a pre-check with nothing to delete ends here too (step 13 is not one of checks 1-9).
  if (checkOnly) { r.checkedOnly = true; leftNow(); r.pass = true; return r; }

  // 13. A last listing of the folder (the empty folder stays) and the counters again.
  if (pf) r.poolAfter = (await run(`list ${plan.poolDir} (after)`, () => s.listDirectory(plan.poolDir))).map(e => e.name);
  r.countersAfter = await run('counters after', () => s.getCounters());
  leftNow();
  r.pass = true;
  return r;
}

// --- drumkit ---
// The user's own drum kits (spec §3.5, rungs D1-D3): Connect's user-kit shape (src/core/drumkit.js builds and
// checks it). A kit is one preset in /Presets/Drum plus, for each pad with a sound of the user's, one WAV in its
// own folder /SamplePools/User/UserDrums_<32hex>/; every other pad plays a factory sound that must already be
// on the Orba (D1). The same rules as a Bass sound: everything checked before anything is sent, WAVs first and
// the preset last (K2), never an overwrite (D1, F2), every written file read back, nothing selected or loaded.
export const DRUM_PRESETS = '/Presets/Drum';
const DRUM_FOLDER_RE = /^UserDrums_[0-9a-f]{32}$/;
const FACTORY_POOL = 'ArtiphonBasic';

/**
 * Check a kit and its WAVs before anything is sent. presetName <Name>_<32hex>.artipreset, presetBytes, samples
 * (Map or object fileName -> bytes), expected (optional { fileName: { size, crc } }, every file must match).
 * -> { part: 'drum', presetDir, preset, wavs: [{ name, dir, folder, bytes, size, crc, sampleIndex }], folders,
 *      factoryRefs: [{ dir, name, sampleIndex }], totalBytes, title }.
 */
export function planDrumKitInstall({ presetName, presetBytes, samples, expected = null }) {
  const m = PRESET_RE.exec(String(presetName ?? ''));
  if (!m) throw fail(`kit name "${presetName}" is not <Name>_<32hex>.artipreset (spec §3.2)`);
  checkName(presetName);
  const pb = presetBytes instanceof Uint8Array ? presetBytes : Uint8Array.from(presetBytes ?? []);
  if (!pb.length || pb.length > 256 * 1024) throw fail(`kit is ${pb.length} bytes`);
  const xml = latin1(pb);
  if (!xml.startsWith('<?xml')) throw fail('the kit does not start with an XML declaration');
  const entry = /<PresetEntry\b([^>]*)>/.exec(xml);
  if (!entry) throw fail('the kit has no PresetEntry');
  const ea = attrsOf(entry[1]);
  if (ea.uuid !== m[2]) throw fail(`PresetEntry uuid "${ea.uuid}" does not match the file name (spec §3.2)`);
  if (ea.mode !== 'Drums') throw fail(`PresetEntry mode is "${ea.mode}", not "Drums"`);
  if (ea.factory !== '0' || ea.readOnly !== '0') throw fail('the kit is marked as a factory or read-only kit');
  const compat = /<Compatibility\b([^>]*)>/.exec(xml);
  const ca = compat ? attrsOf(compat[1]) : {};
  if (ca.audioEngineMajor !== '1') throw fail(`the kit needs audio engine ${ca.audioEngineMajor ?? '?'}.x; only engine 1.x is allowed (spec §3.3)`);
  if (ca.samplePlayback !== '1') throw fail('the kit is not a sample-playback kit (Compatibility samplePlayback="1")');
  const refs = parseSampleRefs(xml);
  const user = refs.filter(r => r.pool === 'User'), factory = refs.filter(r => r.pool !== 'User');
  if (!user.length || user.length > 8) throw fail(`the kit has ${user.length} sounds of yours; 1 to 8 are allowed`);
  const bad = factory.find(r => r.pool !== FACTORY_POOL || !/^[A-Za-z0-9]{1,40}$/.test(r.subdirectory ?? ''));
  if (bad) throw fail(`the kit refers to ${bad.pool}/${bad.subdirectory}; only Orba factory drum sounds (${FACTORY_POOL}) and your own (User)`);
  const factoryRefs = factory.map(r => {
    const dir = `/SamplePools/${FACTORY_POOL}/${r.subdirectory}`;
    checkFile(dir, r.fileName);
    return { dir, name: r.fileName, sampleIndex: r.sampleIndex };
  });
  const get = name => (samples instanceof Map ? samples.get(name) : samples?.[name]);
  const folders = user.map(r => r.subdirectory);
  if (new Set(folders.map(f => f?.toLowerCase())).size !== folders.length) throw fail('two pads of the kit share one folder; each has its own (UserDrums_<32hex>)');
  if (new Set(user.map(r => r.fileName?.toLowerCase())).size !== user.length) throw fail('the kit refers to the same sound twice');
  const wavs = user.map(r => {
    if (!DRUM_FOLDER_RE.test(r.subdirectory ?? '')) throw fail(`pad folder "${r.subdirectory}" is not UserDrums_<32hex>`);
    if (!SAMPLE_RE.test(r.fileName ?? '')) throw fail(`sound name "${r.fileName}" is not <Name>_<32hex>.wav (spec §3.2)`);
    const dir = `${USER_POOLS}/${r.subdirectory}`;
    checkFile(dir, r.fileName);                                    // names and the 108-character path limit
    const raw = get(r.fileName);
    if (!raw) throw fail(`the sound ${r.fileName} is missing on this PC (spec K3: every referenced file must be there)`);
    const bytes = raw instanceof Uint8Array ? raw : Uint8Array.from(raw);
    checkWavCanonical(bytes, r.fileName);
    return { name: r.fileName, dir, folder: r.subdirectory, bytes, size: bytes.length, crc: crc16arc(bytes), sampleIndex: r.sampleIndex };
  }).sort((a, b) => a.sampleIndex - b.sampleIndex);
  checkFile(DRUM_PRESETS, presetName);
  const preset = { name: presetName, dir: DRUM_PRESETS, bytes: pb, size: pb.length, crc: crc16arc(pb) };
  if (expected) {
    for (const f of [...wavs, preset]) {
      const want = expected[f.name];
      if (!want) throw fail(`${f.name} is not in the expected set`);
      if (want.size !== f.size || want.crc !== f.crc) throw fail(`${f.name} is ${f.size} B, CRC ${f.crc}; expected ${want.size} B, CRC ${want.crc}`);
    }
    if (Object.keys(expected).length !== wavs.length + 1) throw fail('the expected set has files the kit does not refer to');
  }
  return { part: 'drum', presetDir: DRUM_PRESETS, preset, wavs, folders: wavs.map(w => w.folder), factoryRefs,
    totalBytes: wavs.reduce((n, w) => n + w.size, 0) + preset.size, title: ea.name ?? m[1] };
}

/**
 * D1 (read only): every factory sound the kit refers to is on this Orba. Lists each factory folder once and
 * reads the Orba's factory list in this session (loadRemoveGuards); each file must be listed and named in
 * that list. Refuses with e.missing = ['dir/name', ...] naming every file that is not there.
 */
export async function checkDrumFactoryOnOrba(s, plan, { step = (label, fn) => fn(), r = {} } = {}) {
  r.factoryDirs = [];
  const listings = new Map();
  for (const dir of [...new Set(plan.factoryRefs.map(f => f.dir))]) {
    const parent = dir.slice(0, dir.lastIndexOf('/')), leaf = dir.slice(dir.lastIndexOf('/') + 1);
    const up = await step(`list ${parent}`, () => s.listDirectory(parent));
    listings.set(dir, up.some(e => e.name === leaf && e.dir) ? await step(`list ${dir}`, () => s.listDirectory(dir)) : []);
    r.factoryDirs.push(dir);
  }
  await step('read the factory list and version', () => s.loadRemoveGuards());
  const missing = plan.factoryRefs.filter(f => !(listings.get(f.dir) || []).some(e => e.name === f.name && !e.dir) || !s.isFactoryFile(f.dir, f.name));
  r.factoryChecked = plan.factoryRefs.length;
  r.missing = missing.map(f => joinPath(f.dir, f.name));
  if (missing.length) {
    const e = fail(`${missing.length} factory drum sound${missing.length === 1 ? ' this kit plays is' : 's this kit plays are'} not on this Orba: ${missing.map(f => f.name).join(', ')}; nothing was sent`);
    e.missing = r.missing;
    throw e;
  }
  return r;
}

/** Install a checked kit plan with a writable FileSession: the preset folder first, each pad folder and WAV, the preset last. */
export async function installDrumKit(s, plan, { step = (label, fn) => fn(), r = {}, requireNew = false } = {}) {
  Object.assign(r, { foldersCreated: [], wavs: [], preset: null });
  r.countersBefore = await step('counters before', () => s.getCounters());
  r.battery = await checkBattery(s, step);
  const presetsEarly = await step(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
  const presetThere = presetsEarly.some(e => e.name.toLowerCase() === plan.preset.name.toLowerCase());
  if (presetThere) {
    r.presetSeenOnOrba = true;
    if (requireNew) throw fail(`${joinPath(plan.presetDir, plan.preset.name)} is already on the Orba, but this is a new kit whose names must be new (spec §3.2); nothing was written`);
    const back = await step(`read back ${plan.preset.name} (already there)`, () => s.readFile(plan.presetDir, plan.preset.name));
    if (!sameBytes(back, plan.preset.bytes)) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} is on the Orba with different bytes; files are never overwritten (spec D1, F2)`);
  }
  const pools = await step(`list ${USER_POOLS}`, () => s.listDirectory(USER_POOLS));
  const user = await step(`mkdir ${USER_POOLS} (expect FileExists)`, () => s.mkdir(USER_POOLS, { allowWrite: true, existsOk: true }));
  if (user !== 'exists') throw new Error(`${USER_POOLS} answered "created", but the listing showed it; stopping`);
  const taken = plan.wavs.find(w => pools.some(e => e.name.toLowerCase() === w.folder.toLowerCase()));
  if (taken && requireNew) throw fail(`${taken.dir} is already on the Orba, but this is a new kit whose names must be new (spec §3.2); nothing was written`);
  for (const w of plan.wavs) {
    const there = pools.find(e => e.name.toLowerCase() === w.folder.toLowerCase());
    if (there && !there.dir) throw new Error(`${w.dir} exists as a FILE; stopping`);
    if (there) {
      const entries = await step(`list ${w.dir} (already there)`, () => s.listDirectory(w.dir));
      if (entries.some(e => e.name.toLowerCase() !== w.name.toLowerCase())) throw new Error(`${w.dir} holds a file that is not this pad's sound; stopping`);
      if (entries.length) {
        const back = await step(`read back ${w.name} (already there)`, () => s.readFile(w.dir, w.name));
        if (!sameBytes(back, w.bytes)) throw new Error(`${joinPath(w.dir, w.name)} is on the Orba with different bytes; files are never overwritten (spec D1, F2)`);
        r.wavs.push({ name: w.name, dir: w.dir, size: w.size, crc: w.crc, status: 'already there' });
        continue;
      }
    } else {
      await step(`mkdir ${w.dir}`, () => s.mkdir(w.dir, { allowWrite: true }));
      r.foldersCreated.push(w.dir);
    }
    const res = await step(`write ${w.name} (${w.size} B), list, read back`, () => s.writeFile(w.dir, w.name, w.bytes, { allowWrite: true }));
    r.wavs.push({ name: w.name, dir: w.dir, size: w.size, crc: w.crc, status: 'written', listed: res.listed, readBackEqual: res.readBackEqual });
    if (res.listed !== true) throw new Error(`${w.name} is not in the folder listing after Close`);
    if (!res.readBackEqual) throw new Error(`${w.name}: the read-back differs from what was written`);
  }
  // The preset, last (K2): only once every pad's sound is on the Orba and verified.
  const presets = await step(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
  if (presets.some(e => e.name.toLowerCase() === plan.preset.name.toLowerCase())) {
    const back = await step(`read back ${plan.preset.name} (already there)`, () => s.readFile(plan.presetDir, plan.preset.name));
    if (!sameBytes(back, plan.preset.bytes)) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} is on the Orba with different bytes; files are never overwritten (spec D1, F2)`);
    r.preset = { name: plan.preset.name, size: plan.preset.size, crc: plan.preset.crc, status: 'already there' };
  } else {
    const res = await step(`write ${plan.preset.name} (${plan.preset.size} B), list, read back`, () => s.writeFile(plan.presetDir, plan.preset.name, plan.preset.bytes, { allowWrite: true }));
    r.preset = { name: plan.preset.name, size: plan.preset.size, crc: plan.preset.crc, status: 'written', listed: res.listed, readBackEqual: res.readBackEqual };
    if (res.listed !== true) throw new Error(`${plan.preset.name} is not in the ${plan.presetDir} listing after Close`);
    if (!res.readBackEqual) throw new Error(`${plan.preset.name}: the read-back differs from what was written`);
  }
  r.countersAfter = await step('counters after', () => s.getCounters());
  r.pass = true;
  return r;
}

/** Read only: the kit's preset and every pad sound are on the Orba, each byte-identical to the PC copy. */
export async function verifyDrumKitOnOrba(s, plan, { step = (label, fn) => fn(), r = {} } = {}) {
  r.verified = [];
  const presets = await step(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
  if (!presets.some(e => e.name === plan.preset.name && !e.dir)) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} is not on the Orba; send it first`);
  const pBack = await step(`read back ${plan.preset.name}`, () => s.readFile(plan.presetDir, plan.preset.name));
  if (!sameBytes(pBack, plan.preset.bytes)) throw new Error(`${joinPath(plan.presetDir, plan.preset.name)} on the Orba differs from the PC copy; never load it`);
  r.verified.push(joinPath(plan.presetDir, plan.preset.name));
  for (const w of plan.wavs) {
    const list = await step(`list ${w.dir}`, () => s.listDirectory(w.dir));
    if (!list.some(e => e.name === w.name && !e.dir)) throw new Error(`${joinPath(w.dir, w.name)} is missing on the Orba; never load this kit without all its sounds`);
    const back = await step(`read back ${w.name}`, () => s.readFile(w.dir, w.name));
    if (!sameBytes(back, w.bytes)) throw new Error(`${joinPath(w.dir, w.name)} on the Orba differs from the PC copy; never load this kit`);
    r.verified.push(joinPath(w.dir, w.name));
  }
  return r;
}

/** After a failed kit install: the full paths recover() must keep (every file this run wrote and verified). */
export function drumKitKeepList(plan, r) {
  return [...(r.wavs || []).filter(w => w.status === 'written' && w.readBackEqual).map(w => joinPath(w.dir, w.name)),
    ...(r.preset?.status === 'written' && r.preset.readBackEqual ? [joinPath(plan.presetDir, plan.preset.name)] : [])];
}
// --- end drumkit ---
