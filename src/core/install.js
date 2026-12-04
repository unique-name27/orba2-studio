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
import { crc16arc, checkFile, checkName, joinPath, removeAllowedByPolicy } from './files.js';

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
const PRESET_DIRS = Object.freeze(['/Presets/Drum', '/Presets/Bass', '/Presets/Chord', '/Presets/Lead']);
export const SONGS_DIR = '/Songs';
export const STATE_FILE = Object.freeze({ dir: '/', name: 'PersistentState.xml' });
const AUTOSAVE_RE = /^DefaultSavedSong/i;                      // the reserved autosave song: it cannot be read (files.js)
const FLAG_RE = /\b(factory|readOnly)\s*=\s*["']\s*1\s*["']/i;
/** Every key removeUserPreset's refusedWhy (and planUserPresetRemove's thrown e.key) can carry: the REFUSED table. */
export const REMOVE_REFUSALS = Object.freeze(['notMine', 'factory', 'noPcCopy', 'guards', 'orbaChanged', 'bassUnread', 'bassIsThis', 'bassChanged',
  'presetDiffers', 'otherUnread', 'otherUses', 'extraFile', 'songUnread', 'songUses', 'stateUnread', 'stateUses', 'changedAtDelete']);
/** The steps the stepper checks for Artiphon Connect first (A9, K10): every delete and every read-back just before one. */
export const removeStepGuard = label => /^(delete |read back before delete )/.test(String(label));
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const stemOfFile = name => String(name).replace(/(_[0-9a-f]{32})?\.[^.]*$/i, '');
const isXml = text => /^\uFEFF?\s*<\?xml\b/.test(text);
const keyed = (e, key) => { e.key = key; return e; };

/**
 * Lay out the remove of a user Bass sound (pure; nothing is sent): its settings file, its pool folder (from
 * the settings file's SampledSound references) and every sound file it names, with the PC copy's bytes,
 * smallest first. Refused (e.key) when a named sound file has no PC copy ('noPcCopy'), the settings file is
 * factory or read-only ('factory'), or the sound is not one user Bass sound in one User pool folder ('notMine').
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
  const ea = attrsOf(entry[1]);
  if (ea.mode !== PART_MODES.bass) throw notMine(`the settings file is for "${ea.mode}", not the Bass`);
  if (FLAG_RE.test(xml)) throw keyed(fail(`${presetName} says factory="1" or readOnly="1": a factory sound is never removed (spec K7b)`), 'factory');
  const refs = parseSampleRefs(xml);
  if (!refs.length) throw notMine('the settings file names no sound files');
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
  return { presetDir, preset, poolFolder, poolDir, wavs, title: ea.name ?? m[1], stem: m[1], totalBytes: wavs.reduce((n, w) => n + w.size, 0) + preset.size };
}

/**
 * Remove a planned user sound with a remove-only FileSession (SPEC 6.3), steps 1-13 in this order, each through
 * step(label, fn, { guard }) (guard: removeStepGuard(label), A9):
 *   1 the factory list and version (loadRemoveGuards); the version must equal expectedVersion ('orbaChanged');
 *   2 the Bass name: refused if empty, unreadable or this sound, by title or stem (A2);
 *   3 /Presets/Bass: the settings file, if there, must be byte-identical or the whole remove is refused (D5);
 *     if it is not there, presetGone 'already' and only sound files are removed;
 *   4 every other non-factory settings file of the four parts must not name the pool folder or a sound file (A4);
 *   5 the pool folder: refused on a file the sound does not name; a named file that differs is left and
 *     named (D5); an identical one will be deleted;
 *   6 every song but the reserved autosave song is read: refused if one cannot be read or is not XML, or names
 *     the settings file, the pool folder or name="<Stem>" in a PresetRef (A4);
 *   7 the saved state (PersistentState.xml): refused if unreadable, or if a whole attribute value is the
 *     settings file or the stem;
 *   8 the counters (logged only);
 *   9 the Bass name again, just before the first delete (A7);
 *  10 the settings file first (deleteCheckedFile: list, read back, one DeleteFile, list); skipped when 'already';
 *  11 stopAfterPreset (first-remove mode): return { partly: true, left } once step 10 ran;
 *  12 the sound files, smallest first, one deleteCheckedFile each (each lists after);
 *  13 a last listing of the pool folder (the empty folder stays) and the counters again.
 * r: { presetGone (true | 'already' | false), deleted[], leftDifferent[], absent[], left[], leftBytes, refused,
 * refusedWhy { key, text, file? }, partly, pass, ... }. Thrown: a stop (lost reply, open file, busy) or a device error.
 */
export async function removeUserPreset(s, plan, { step = (label, fn) => fn(), r = {}, expectedVersion = null, stopAfterPreset = false } = {}) {
  Object.assign(r, { presetGone: false, deleted: [], leftDifferent: [], absent: [], left: [], leftBytes: null, refused: false, refusedWhy: null, partly: false, pass: false });
  const t = plan.title;
  const presetPath = joinPath(plan.presetDir, plan.preset.name);
  const run = (label, fn) => step(label, fn, { guard: removeStepGuard(label) });
  const hard = () => !!(s.openFile || s.stopKind === 'timeout' || s.stopKind === 'watchdog');
  // A check that cannot be made refuses; a stop is thrown.
  const attempt = async (label, fn) => { try { return { value: await run(label, fn) }; } catch (e) { if (hard()) throw e; return { error: e }; } };
  let presetThere = false, toDelete = [], poolSeen = false;
  const leftNow = () => {
    if (!poolSeen) return;
    const files = [...(presetThere && r.presetGone !== true ? [{ path: presetPath, size: plan.preset.size }] : []),
      ...toDelete.filter(w => !r.deleted.includes(joinPath(w.dir, w.name))).map(w => ({ path: joinPath(w.dir, w.name), size: w.size })), ...r.leftDifferent];
    r.left = files.map(f => f.path);
    r.leftBytes = files.reduce((n, f) => n + f.size, 0);
  };
  const refuseWith = (key, text, extra = {}) => { r.refused = true; r.refusedWhy = { key, text, ...extra }; leftNow(); return r; };
  const bassRefusal = async (label, key) => {
    const b = await attempt(label, () => s.getBassName());
    const name = b.error ? '' : String(b.value?.text ?? '').trim();
    (r.bassNames ||= []).push(name || null);
    if (!name) return refuseWith('bassUnread', 'The app could not read which sound is the Bass, so nothing was removed.');
    if (same(name, t) || same(name, plan.stem)) {
      return key === 'bassIsThis' ? refuseWith(key, `${t} is the Bass now. First pick another Bass.`)
        : refuseWith(key, `${t} became the Bass just before the first file was to be removed. Nothing was removed.`);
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

  // 4. No other settings file (outside the factory list) names this sound's folder or files (A4).
  for (const dir of PRESET_DIRS) {
    const entries = await run(`list ${dir}`, () => s.listDirectory(dir));
    for (const e of entries) {
      if (e.dir || !/\.artipreset$/i.test(e.name)) continue;
      if (dir === plan.presetDir && e.name.toLowerCase() === plan.preset.name.toLowerCase()) continue;
      if (s.isFactoryFile(dir, e.name)) continue;
      const file = joinPath(dir, e.name), other = stemOfFile(e.name);
      const got = await attempt(`read ${file} (another sound)`, () => s.readFile(dir, e.name));
      if (got.error) return refuseWith('otherUnread', `${other} could not be read, so the app cannot tell if it uses ${t}’s sound files. Nothing was removed.`, { file });
      const text = latin1(got.value).toLowerCase();
      if (text.includes(plan.poolFolder.toLowerCase()) || plan.wavs.some(w => text.includes(w.name.toLowerCase()))) return refuseWith('otherUses', `${other} uses ${t}’s sound files.`, { file });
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

  // 6. Songs: every one but the reserved autosave song is read and does not name this sound (A4).
  const stemRef = new RegExp(`<PresetRef\\b[^>]*\\bname\\s*=\\s*"${plan.stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'i');
  const songs = await run(`list ${SONGS_DIR}`, () => s.listDirectory(SONGS_DIR));
  for (const e of songs) {
    if (e.dir || AUTOSAVE_RE.test(e.name)) continue;
    const file = joinPath(SONGS_DIR, e.name), song = stemOfFile(e.name);
    const got = await attempt(`read song ${e.name}`, () => s.readFile(SONGS_DIR, e.name));
    const text = got.error ? null : latin1(got.value);
    if (text == null || !isXml(text)) return refuseWith('songUnread', `${song} could not be read, so the app cannot tell if it uses ${t}. Nothing was removed.`, { file });
    const low = text.toLowerCase();
    if (low.includes(plan.preset.name.toLowerCase()) || low.includes(plan.poolFolder.toLowerCase()) || stemRef.test(text)) return refuseWith('songUses', `${song} uses ${t}.`, { file });
  }

  // 7. The saved state: read and parsed, and no whole attribute value is the settings file or the stem.
  const statePath = joinPath(STATE_FILE.dir, STATE_FILE.name);
  const st = await attempt(`read ${statePath}`, () => s.readFile(STATE_FILE.dir, STATE_FILE.name));
  const stText = st.error ? null : latin1(st.value);
  if (stText == null || !isXml(stText) || !/<TemariState\b/.test(stText)) return refuseWith('stateUnread', 'The app could not read your Orba’s saved state, so nothing was removed.', { file: statePath });
  const values = [...stText.matchAll(/[\w:.-]+\s*=\s*"([^"]*)"/g)].map(x => x[1].trim().toLowerCase());
  if (values.some(v => v === plan.preset.name.toLowerCase() || v === plan.stem.toLowerCase())) return refuseWith('stateUses', `Your Orba’s saved state names ${t}, so nothing was removed.`, { file: statePath });

  // 8. The counters, for the record (never a gate).
  r.countersBefore = await run('counters before', () => s.getCounters());

  const del = async f => {
    try { await run(`delete ${f.name}`, () => s.deleteCheckedFile(f.dir, f.name, f.bytes, { allowRemove: true })); return false; }
    catch (e) {
      if (e?.kind === 'refused' && !s.stopped) { refuseWith('changedAtDelete', `${f.name} changed on your Orba just before it was to be removed, so it was left there.`, { file: joinPath(f.dir, f.name) }); return true; }
      throw e;
    }
  };
  if (presetThere || toDelete.length) {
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
