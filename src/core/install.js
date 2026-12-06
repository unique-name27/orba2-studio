// Installing a sound on the Orba (docs/SOUND-TRANSFER-SPEC.md §3.4): a user-sample preset is its WAVs
// in one user pool folder plus the preset file. The rules:
//  - Everything is checked BEFORE anything is sent (planUserPresetInstall): Bass only (§3.5), engine
//    1.x with samplePlayback (§3.3), every referenced sample present, canonical 44-byte mono 16-bit
//    48 kHz WAVs (K4), names and path lengths (§3.2), and, when given, the expected sizes and CRCs.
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
// §3.5: only Bass user-sample presets can be installed with current knowledge.
const PART_DIRS = Object.freeze({ bass: '/Presets/Bass' });
/** The Bass presets folder (the listing of what is on the Orba lists it; SPEC 4.3). */
export const BASS_PRESETS = PART_DIRS.bass;
const PART_MODES = Object.freeze({ bass: 'Bass' });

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
 * @param part         'bass' (the only part allowed, §3.5)
 * @param presetName   e.g. INCEPTION_<32hex>.artipreset
 * @param presetBytes  Uint8Array
 * @param samples      Map or object: fileName -> Uint8Array (the WAVs the preset refers to)
 * @param expected     optional { fileName: { size, crc } } that every file must match (e.g. a record of a known-good set)
 */
export function planUserPresetInstall({ part, presetName, presetBytes, samples, expected = null }) {
  const presetDir = PART_DIRS[part];
  if (!presetDir) throw fail(`only Bass user-sample presets can be installed for now (spec §3.5); asked for "${part}"`);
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
const PRESETS_DIR = '/Presets';
const PRESET_DIRS = Object.freeze(['/Presets/Drum', '/Presets/Bass', '/Presets/Chord', '/Presets/Lead']);
export const SONGS_DIR = '/Songs';
export const STATE_FILE = Object.freeze({ dir: '/', name: 'PersistentState.xml' });
const AUTOSAVE_RE = /^DefaultSavedSong/i;                      // the reserved autosave song: it cannot be read (files.js)
const FLAG_RE = /\b(factory|readOnly)\s*=\s*["']\s*1\s*["']/i;
/** Every key removeUserPreset's refusedWhy (and planUserPresetRemove's thrown e.key) can carry: the REFUSED table. */
export const REMOVE_REFUSALS = Object.freeze(['notMine', 'factory', 'noPcCopy', 'guards', 'orbaChanged', 'bassUnread', 'bassIsThis', 'bassChanged',
  'presetDiffers', 'otherUnread', 'otherUses', 'extraFile', 'songUnread', 'songUses', 'stateUnread', 'stateUses', 'changedAtDelete', 'internal',
  'bassUnsure']);
/** The steps the stepper checks for Artiphon Connect first (A9, K10): every delete and every read-back just before one. */
export const removeStepGuard = label => /^(delete |read back before delete )/.test(String(label));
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
const unXml = s => String(s ?? '').replace(XML_REF_RE, (all, e) => refChar(e) ?? all);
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
/** Round 3 (R10): the shortest plain start of a name that is not plain ASCII the Bass name is compared with; a shorter one tells nothing apart. */
const ASCII_PART_MIN = 3;
/**
 * Round 3 (R9, R10): what a Bass name is compared with, each normalised: every name of the sound (the title as the
 * file holds it, decoded, and as its UTF-8 bytes; the stem; each SoundPreset and SampleSet name in the same three
 * forms). A name that is plain ASCII is used whole. A name with a character outside plain printable ASCII is used only
 * up to that character, its "ASCII part". The argument: whatever the Orba does with such a character (UTF-8 or Latin-1
 * bytes, '?', the letter left out, the name cut short or marked with a suffix), the characters before it need no
 * encoding, so what it shows either starts with the ASCII part or is a start of it. A name that does neither, and is
 * not equal to it, is not this name, however it was encoded. -> the normalised names and ASCII parts, or null when an
 * ASCII part is shorter than ASCII_PART_MIN ('Éclair' has none): then nothing is provable and the answer is 'unsure'.
 * Two limits of that argument, closed by the checkers' round-3 review:
 *   - a combining mark (R10-NFC): in 'Cafe&#769;' (e and U+0301) the last plain letter is the base of the mark, and an
 *     Orba that composes the name (NFC, or Latin-1 bytes) shows 'Café', which does not start with 'cafe'. When the
 *     first character outside plain ASCII is a mark (\p{M}), the ASCII part ends one character earlier ('caf'). That is
 *     the only way normalisation changes plain ASCII: every canonical decomposition that starts with a plain ASCII
 *     character has a mark after it, and NFC or NFKC of a plain run followed by anything that is not a mark keeps the
 *     run (checked over every code point, 2026-12-05). A name read one character per byte (the title as the file holds
 *     its bytes, the UTF-8-bytes form) is also read as UTF-8 for this, so the mark of 65 CC 81 is seen too;
 *   - a tab or line break (R10-ctl-title): the Orba may show it as '?' or leave it out, so it ends the ASCII part like
 *     any other character outside printable ASCII.
 * The checkers' second review (musts R10-JUCE and M3): a name held one character per byte is read in every way
 * steps 4, 6 and 7 read a file's bytes too (readingsOf), not only as UTF-8: as JUCE's lenient reader reads it (the
 * Orba's reader: 'Cafe' E0 8C 81 and 'Cafe' F0 80 8C 81, overlong forms of U+0301, are Cafe + the mark there) and with
 * the bytes that are not UTF-8 left out ('Cafe' 80 CC 81 and 'Cafe' A0 CC 81 join e and the mark). And a reader may
 * leave out what it cannot show before it composes: a control or format character (\p{Cc}, \p{Cf}: JUCE reads a lone
 * 80 as U+0000) between the ASCII part and a mark does not keep the mark from its base ('Cafe' 80 E0 8C 81).
 */
const COMBINING_RE = /^[\p{Cc}\p{Cf}]*\p{M}/u;
const bassAnchors = ({ title, stem, soundNames } = {}) => {
  const sources = [title, unXml(title), utf8AsBytes(unXml(title)), stem, ...(Array.isArray(soundNames) ? soundNames : []).flatMap(x => [x, unXml(x), utf8AsBytes(unXml(x))])];
  // each source as it is and, when it is one character per byte, read as UTF-8, as JUCE reads it and with the bytes
  // that are not UTF-8 left out
  const views = s => ([...s].every(c => c.charCodeAt(0) <= 0xff) ? [s, new TextDecoder('utf-8').decode(Uint8Array.from(s, c => c.charCodeAt(0))), ...readingsOf(s).slice(1)] : [s]);
  const out = new Set();
  for (const src of sources) {
    for (const s of views(String(src ?? ''))) {
      if (!normName(s)) continue;
      let k = s.search(/[^\x20-\x7e]/);
      if (k > 0 && COMBINING_RE.test(s.slice(k))) k -= 1;          // the last plain character is the base of a mark
      const part = normName(k < 0 ? s : s.slice(0, k));
      if (k >= 0 && part.length < ASCII_PART_MIN) return null;
      out.add(part);
    }
  }
  return [...out];
};
/**
 * Is the Bass name the Orba gave (getBassName's { raw, text }) this sound (A2, hardening H9 and rounds 2 and 3)?
 *   'this':   equal, normalised (normName) on both sides, to a form of the title, of a SoundPreset name or to the
 *             stem (soundForms); or a name that filled the register (62 or more bytes before its NUL, so the Orba may
 *             have cut it) that a form starts with;
 *   'unsure': the app cannot show that it is another sound (round 3, R9 and R10): the Bass name, in any of its forms
 *             (below), equals, starts with or is a start of one of the sound's names or ASCII parts (bassAnchors): the
 *             Orba may cut a name shorter than its register (the longest Bass name seen on hardware has 9 characters),
 *             or mark an edited sound with a suffix (R9: this can refuse a sound whose name only begins like the Bass
 *             name; picking another Bass clears it); or a name of the sound that is not plain ASCII has an ASCII part
 *             shorter than 3 characters (R10); or the Bass name holds a control character (below 0x20 but not a tab
 *             or line break, or 0x7f): the ASCII-part argument covers how the Orba shows the sound's own letters,
 *             not a byte it adds, so nothing is provable (round 3);
 *             Round 3, the checkers' review: also when `sound` is not an object or gives no name at all (P2: nothing to
 *             compare with proves nothing), and when no reading of the Bass name (its text, its bytes one per byte, its
 *             bytes as UTF-8) has a letter or a digit (N3: 63 bytes FF of a register never written, a lone soft hyphen
 *             AD, C1 control bytes 80-9F: the app has not read a name);
 *   'other':  another sound, shown as above (R10: also for a title that is not plain ASCII, and for a Bass name
 *             whose bytes are not plain ASCII, compared in every form);   'empty': no name at all, in the text or in
 *             the register bytes before their first NUL (round 3, R1: a text with no bytes behind it is no name; the
 *             caller refuses: bassUnread).
 * The Bass name is compared in every form it may be meant in (round 3, R10): the text getBassName gives (its bytes
 * read one per byte, Latin-1), and its bytes read as UTF-8 (a no-break space, a BOM or a letter such as the Kelvin
 * sign K reads differently there, and toLowerCase can turn such a letter into plain ASCII). A form that is not plain
 * ASCII has its plain characters up to its first other character, so it is a start of, or starts with, a plain-ASCII
 * anchor only through those characters: the rule above holds for each form.
 */
const BASS_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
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
  const anchors = bassAnchors(sound);
  if (!anchors) return 'unsure';
  // The bytes behind the name: the register bytes, or (no bytes given) the text when it is one byte per character.
  const asBytes = bytes ?? ([...text].every(c => c.charCodeAt(0) <= 0xff) ? [...text].map(c => c.charCodeAt(0)) : null);
  if (BASS_CONTROL_RE.test(text) || (asBytes && BASS_CONTROL_RE.test(latin1(Uint8Array.from(asBytes))))) return 'unsure';
  const readings = [text, ...(asBytes ? [latin1(Uint8Array.from(asBytes)), new TextDecoder('utf-8').decode(Uint8Array.from(asBytes))] : [])];
  // Round 3 (the checkers' N3): every reading must have a letter or a digit, else it is not a name the app has read.
  if (!readings.every(x => /[\p{L}\p{N}]/u.test(x))) return 'unsure';
  const shown = [n, ...readings.slice(1).map(normName)];
  if (shown.some(b => b && anchors.some(a => b === a || b.startsWith(a) || a.startsWith(b)))) return 'unsure';
  // Round 3 (the checkers' second review, N3-bass-bytes): a reader may leave out the bytes that are not UTF-8 (a C1
  // byte such as 85 alone, a cut sequence): the name read so must not be, or start with, one of the sound's names
  // (equal or longer only: a shorter dropped reading is a cut the Orba did not make, and 'TES' C3 stays another sound).
  const dropped = asBytes ? normName(readingsOf(latin1(Uint8Array.from(asBytes)))[2]) : '';
  if (dropped && anchors.some(a => dropped === a || dropped.startsWith(a))) return 'unsure';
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
 */
export function bassIsAnother(bass, sound) {
  if (!normName(unXml(sound?.title))) return false;
  if (!normName(sound?.stem)) return false;
  if (!Array.isArray(sound?.soundNames)) return false;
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
 * Lay out the remove of a user Bass sound (pure; nothing is sent): its settings file, its pool folder (from
 * the settings file's SampledSound references) and every sound file it names, with the PC copy's bytes,
 * smallest first. Refused (e.key) when a named sound file has no PC copy ('noPcCopy'), the settings file is
 * factory or read-only ('factory'), or the sound is not one user Bass sound in one User pool folder ('notMine'),
 * also when the settings file does not read as a plain preset with the strict reader (round 2).
 * Round 3: the sound files are read with either quote and spaces around '=', a fileName, pool or subdirectory given
 * twice is notMine (R7); any element whose factory or readOnly is not "0" is 'factory' (R5); the plan carries the
 * SoundPreset names (soundNames, R2), which the Bass, the songs and the saved state are compared with too.
 * pcFiles: Map or object, fileName -> bytes.
 */
export function planUserPresetRemove(presetName, presetBytes, pcFiles) {
  try { return planRemove(presetName, presetBytes, pcFiles); }
  catch (e) { if (e && typeof e === 'object' && !e.key) e.key = 'notMine'; throw e; }   // a name or path guard (checkName, checkFile): not one of the user's sounds
}
function planRemove(presetName, presetBytes, pcFiles) {
  const notMine = msg => keyed(fail(msg), 'notMine');
  const m = PRESET_RE.exec(String(presetName ?? ''));
  if (!m) throw notMine(`"${presetName}" is not <Stem>_<32hex>.artipreset (spec §3.2)`);
  checkName(presetName);
  const presetDir = BASS_PRESETS;
  checkFile(presetDir, presetName);
  if (!removeAllowedByPolicy(presetDir, presetName)) throw notMine(`${joinPath(presetDir, presetName)} is not a user Bass settings file (spec K7b)`);
  const pb = presetBytes instanceof Uint8Array ? presetBytes : Uint8Array.from(presetBytes ?? []);
  if (!pb.length || pb.length > 256 * 1024) throw notMine(`the settings file is ${pb.length} bytes`);
  const xml = latin1(pb);
  if (!isXml(xml)) throw notMine('the settings file is not XML');
  const entry = /<PresetEntry\b([^>]*)>/.exec(xml);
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
  if (mode !== PART_MODES.bass) throw notMine(`the settings file is for "${mode}", not the Bass`);
  // H11: no name, no remove: the Bass check (A2) compares the Orba's Bass name with this title.
  if (title == null || !normName(unXml(title))) throw notMine('the settings file gives its sound no name (PresetEntry name), so the app cannot tell when it is the Bass');
  // The flags as Latin-1 text, as UTF-8 text (a no-break space before the quote) and with XML entities decoded
  // (factory="&#49;"): any of them refuses (round 2).
  if ([xml, new TextDecoder().decode(pb), unXml(xml)].some(x => FLAG_RE.test(x))) throw keyed(fail(`${presetName} says factory="1" or readOnly="1": a factory sound is never removed (spec K7b)`), 'factory');
  const refs = removeSampleRefs(xml, notMine);
  if (!refs.length) throw notMine('the settings file names no sound files');
  const tree = strictRead(xml, { title, mode, refs }, notMine);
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
  return { presetDir, preset, poolFolder, poolDir, wavs, title, stem: m[1], soundNames, totalBytes: wavs.reduce((n, w) => n + w.size, 0) + preset.size };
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
  return [...String(xml).matchAll(/<SampledSound\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g)].map(m => {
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
 * that plan: the Bass folder (/Presets/Bass) and the settings file in it, the pool folder (/SamplePools/User/<pool
 * folder>) and every sound file in it, the stem of the file name, the title (the settings file's PresetEntry name)
 * and exactly the sound files the settings file names. -> { plan } (the fresh copy, used from then on) or { why }.
 */
function planAgain(plan) {
  let p;
  try {
    const copy = b => (b instanceof Uint8Array ? Uint8Array.from(b) : b);
    const pc = new Map((Array.isArray(plan?.wavs) ? plan.wavs : []).map(w => [w?.name, copy(w?.bytes)]));
    p = planUserPresetRemove(plan?.preset?.name, copy(plan?.preset?.bytes), pc);
  } catch (e) { return { why: `it cannot be made again from its own files: ${e?.message ?? e}` }; }
  const bad = [];
  if (plan.presetDir !== BASS_PRESETS) bad.push(`presetDir "${plan.presetDir}"`);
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
 *   2 the Bass name: refused if empty, unreadable or this sound, by title or stem, normalised, or a full-length
 *     name the title or stem starts with (A2, H9); round 2: also refused ('bassUnsure') when the names cannot be
 *     compared for sure: a character that is not plain ASCII in the title or the Bass name, or a shorter name the
 *     title or stem starts with (bassNameCheck); round 3: also a SoundPreset name (R2) and a Bass name that starts
 *     with a name of the sound (R9); a name that is not plain ASCII is compared by its ASCII part (R10);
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
 * r: { presetGone (true | 'already' | false), deleted[], deletedUncounted[], leftDifferent[], absent[], left[], leftBytes,
 * refused, refusedWhy { key, text, file? }, partly, pass, ... }. The checkers' second review (redteam N1): a file that
 * deleteCheckedFile deleted ({ deleted: true } in that call) but whose step did not prove it (R3) is in
 * deletedUncounted, not in deleted and not in left; the remove still stops there ('internal'). Thrown: a stop (lost reply, open file, busy) or a device error.
 * A delete that deleteCheckedFile refuses because the file changed on the Orba gives 'changedAtDelete'; any other
 * refusal there is a program error, 'internal'; an error that is not a refusal is thrown unchanged (H6).
 */
export async function removeUserPreset(s, plan, { step = (label, fn) => fn(), r = {}, expectedVersion = null, stopAfterPreset = false } = {}) {
  Object.assign(r, { presetGone: false, deleted: [], deletedUncounted: [], leftDifferent: [], absent: [], left: [], leftBytes: null, refused: false, refusedWhy: null, partly: false, pass: false });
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
  const run = (label, fn) => step(label, fn, { guard: removeStepGuard(label) });
  const hard = () => !!(s.openFile || s.stopKind === 'timeout' || s.stopKind === 'watchdog');
  // A check that cannot be made refuses; a stop is thrown.
  const attempt = async (label, fn) => { try { return { value: await run(label, fn) }; } catch (e) { if (hard()) throw e; return { error: e }; } };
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
  const bassRefusal = async (label, key) => {
    const b = await attempt(label, () => s.getBassName());
    const name = b.error ? '' : String(b.value?.text ?? '').trim();
    (r.bassNames ||= []).push(name || null);
    const is = name ? bassNameCheck(b.value, plan) : 'empty';
    if (is === 'empty') return refuseWith('bassUnread', 'The app could not read which sound is the Bass, so nothing was removed.');
    if (is === 'this') {
      return key === 'bassIsThis' ? refuseWith(key, `${t} is the Bass now. First pick another Bass.`)
        : refuseWith(key, `${t} became the Bass just before the first file was to be removed. Nothing was removed.`);
    }
    // Round 2: fail closed when the names cannot be compared for sure (bassNameCheck 'unsure').
    if (is === 'unsure') {
      return refuseWith('bassUnsure', plainName(plan.title) && plainName(unXml(plan.title))
        ? `The app cannot tell for sure that ${t} is not the Bass now, so nothing was removed. First pick another Bass.`
        : `${t}’s name has a letter the app cannot compare with the Bass name your Orba shows, so nothing was removed.`);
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

  // 2. The Bass now is another sound.
  if (await bassRefusal('read the Bass name', 'bassIsThis')) return r;

  // 3. The settings file: identical, or the whole remove is refused (D5); not there: only sound files go.
  const bass = await run(`list ${plan.presetDir}`, () => s.listDirectory(plan.presetDir));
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
    for (const e of entries) {
      // H13: a folder inside a part's folder may hold settings files this check cannot see: refused.
      if (e.dir) return refuseWith('otherUnread', `Your Orba has a folder ${e.name} with its sounds that the app cannot check, so it cannot tell if something there uses ${t}’s sound files. Nothing was removed.`, { file: joinPath(dir, e.name) });
      if (!/\.artipreset$/i.test(e.name)) continue;
      if (dir === plan.presetDir && e.name.toLowerCase() === plan.preset.name.toLowerCase()) continue;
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
    }
  }

  // 5. The pool folder: only this sound's files; identical ones go, a different one is left and named (D5).
  const pools = await run(`list ${USER_POOLS}`, () => s.listDirectory(USER_POOLS));
  const pf = pools.find(e => e.name.toLowerCase() === plan.poolFolder.toLowerCase());
  if (pf && !pf.dir) return refuseWith('extraFile', `Your Orba holds a file named like ${t}’s folder, so nothing was removed.`, { file: plan.poolDir });
  if (pf) {
    const pool = await run(`list ${plan.poolDir}`, () => s.listDirectory(plan.poolDir));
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
    // 9. The Bass name again, immediately before the first delete (A7).
    if (await bassRefusal('read the Bass name again', 'bassChanged')) return r;
    // 10. The settings file first.
    if (presetThere) {
      if (await del(plan.preset)) return r;
      r.presetGone = true;
      r.deleted.push(presetPath);
      // 11. First-remove mode: stop after the settings file.
      if (stopAfterPreset) { r.partly = true; leftNow(); return r; }
    } else await step('skipped: the settings file is not on the Orba', () => 'skipped', { guard: false });
    // 12. The sound files, smallest first; each delete lists after.
    for (const w of toDelete) {
      if (await del(w)) return r;
      r.deleted.push(joinPath(w.dir, w.name));
    }
  } else r.nothingToDelete = true;

  // 13. A last listing of the folder (the empty folder stays) and the counters again.
  if (pf) r.poolAfter = (await run(`list ${plan.poolDir} (after)`, () => s.listDirectory(plan.poolDir))).map(e => e.name);
  r.countersAfter = await run('counters after', () => s.getCounters());
  leftNow();
  r.pass = true;
  return r;
}
