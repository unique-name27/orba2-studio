// The app's own sound transfer (docs/SOUND-TRANSFER-SPEC.md §3.4, §4 R8-R12): put a Bass user-sample
// sound on the Orba (installAndVerify), load it as the Bass sound (loadAfterVerify, flag F1), check,
// read-only, that a sound on the Orba is byte-identical to the PC copy (verifyOnOrba), and check the
// Orba after a transfer stopped early (healthCheck). No DOM, so the unit tests run these exact flows
// against the simulated Orba. The Add sound engine makes one of these per app.
//
// This is the only app-side module that makes FileSessions (the CLI rungs in filewrite.js and the
// read-only self-tests in filetests.js keep their own). The install and load flows are copies of the
// hardware-proven files-install-inception and files-load-inception (filewrite.js), with these rules
// on top:
//  - Every sound passes planUserPresetInstall AND the template gate checkPresetAgainstTemplate (K1)
//    first, app-made or Connect-made; nothing is sent if either refuses.
//  - Every run needs a fresh confirmation (consent) from the user: bound to this sound, used once,
//    at most 2 minutes old, checked before anything is sent.
//  - Artiphon Connect must be closed (K10): checked before the port is taken, and again before
//    every write and read-back step.
//  - The port is held for the whole run (device.holdForFiles): no polling, resync or SETs from the
//    app next to a session. The session gets the held transport (sent once, never priority).
//  - Install and load are separate runs, with separate confirmations and separate sessions (F1).
//  - The check of a sound (verifyOnOrba) only lists and reads, in the read-only look session, under
//    its own hold reason and marker (a read can leave a file open, like a load).
//  - Universal stop (§4): after a session that stopped (a lost reply, an error answer) or left a
//    file that may still be open, every later install and load is refused until healthCheck
//    passes. A marker on the PC (host.transferState) carries that across a reload or a crash.
//  - Cancel only between steps, so only between files (K8): "Stop after this file".
//  - B1: every held session but Check the Orba first reads the Orba's factory content version
//    (/temari_factory_content_version.txt, public readFile). A send, load or check stops there, before
//    any write, assign or select, when it differs from expectedVersion, cannot be read, or expectedVersion
//    is null: a refusal (kind 'version'), no latch. The listing (listOnOrba) only records it.
//  - listOnOrba only lists folders (names and the listing's CRCs, never file bytes), read-only.
import { FileSession, joinPath, crc16arc, GET, SET } from '../core/files.js';
import { USER_POOLS, BASS_PRESETS, RECOVERY_WAIT_MS, PRESET_RE, parseSampleRefs, planUserPresetInstall, installUserPreset, verifyUserPresetOnOrba, recover, checkBattery, installKeepList, installState } from '../core/install.js';
import { checkPresetAgainstTemplate } from '../core/soundbuild.js';
import { NO_ANSWER_AFTER_TRANSFER, TRANSFER_STOPPED } from '../core/device.js';

export { RECOVERY_WAIT_MS };
export const LOAD_SETTLE_MS = 350;        // as files-load-inception: wait before reading the Bass name back
export const CONSENT_MAX_MS = 120000;     // a confirmation is good for 2 minutes, and once
export const CHECK_WAIT_MS = 10000;       // §4 universal recovery: stop sending and wait 10 s before checking
export const BYTES_PER_MS = 9.5;          // about 19 KB/s writing, half that with every file read back (§3.4)
export const PROGRESS_MS = 1000;          // progress at most once a second (plus every phase or file change)
export const HOLD_REASONS = Object.freeze({ install: 'Sending a sound to the Orba', load: 'Loading a sound on the Orba', check: 'Checking the Orba', list: 'Listing what is on the Orba' });
export const VERIFY_HOLD_REASON = 'Checking a sound on the Orba';   // verifyOnOrba (kept out of HOLD_REASONS on purpose)
export const LEFTOVER_STOP = 'The app was closed or reloaded while a sound was being sent.';
export const LEFTOVER_VERIFY = 'The app was closed while a sound was being checked on the Orba.';
export const LEFTOVER_LOAD = 'The app was closed while a sound was being loaded on the Orba.';
export const UNPLUG_FIRST = "Unplug the Orba's USB cable, plug it back in, then press Check the Orba.";
/** B1: the Orba's factory content version, 40 hex digits (read first in every held session but Check the Orba). */
export const VERSION_FILE = Object.freeze({ dir: '/', name: 'temari_factory_content_version.txt' });
export const VERSION_STEP = 'read the Orba content version';
/** The listing's CRC for a file the Orba has not checked (§2.9): no CRC to compare. */
const UNVERIFIED_CRC = 0x4040;

const CONSENT_KEYS = Object.freeze({ install: ['kind', 'presetName', 'totalBytes', 'at'], load: ['kind', 'presetName', 'at'], verify: ['kind', 'presetName', 'at'], check: ['kind', 'at'], list: ['kind', 'at'] });
const CONSENT_FOR = Object.freeze({ install: 'put this sound on the Orba', load: 'load this sound', verify: 'check this sound on the Orba', check: 'check the Orba', list: 'list what is on the Orba' });
const RUN_KINDS = new Set(['install', 'load', 'verify']);   // the runs that leave a marker on the PC (never check or list)

const refuse = msg => { const e = new Error(`refused: ${msg}`); e.kind = 'refused'; return e; };
const asked = (msg, kind) => { const e = new Error(msg); e.kind = kind; return e; };
/**
 * Why a run stopped at the Connect check before a step (the latch's and the release's words): Connect was
 * seen, or the check itself did not work (main.js "could not check whether…", or this file's "did not
 * work"), which must never send the user to close a program that is not running.
 */
export const CONNECT_STOP = Object.freeze({ open: 'Artiphon Connect was opened', unchecked: 'the app could not check whether Artiphon Connect is open' });
const connectNotChecked = c => /could not check|check did not work/i.test(String(c ?? ''));
/** The why of a run whose step error was the Connect check's stop (its own message, made by the stepper). */
const connectStopWhy = msg => (/could not check whether/i.test(String(msg ?? '')) ? CONNECT_STOP.unchecked : CONNECT_STOP.open);
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const latin1 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 8192) t += String.fromCharCode(...bytes.subarray(i, i + 8192)); return t; };
/**
 * What a listing looks for of one My sounds row: its settings file and the pool folder and sound files
 * its PC copy names (parseSampleRefs), or { why } when the PC copy cannot be read.
 */
export function listTargetOf(row) {
  const id = row?.id ?? null, presetName = String(row?.presetName ?? '');
  const bytes = row?.presetBytes instanceof Uint8Array ? row.presetBytes : row?.presetBytes ? Uint8Array.from(row.presetBytes) : null;
  if (!PRESET_RE.test(presetName) || !bytes?.length) return { id, presetName, why: 'the PC copy could not be read' };
  const refs = parseSampleRefs(latin1(bytes));
  const folders = [...new Set(refs.map(r => r.subdirectory))];
  if (!refs.length || folders.length !== 1 || !folders[0]) return { id, presetName, why: 'the PC copy names no single sound folder' };
  return { id, presetName, poolFolder: folders[0], wavs: refs.map(r => r.fileName), presetCrc: crc16arc(bytes) };
}
/**
 * One row's listing result (SPEC 4.3) from the three listings: 'all' (every file there), 'some' (k of
 * n), 'none' (neither the settings file nor any sound file), 'odd' (there, but the settings file's
 * listed CRC differs from the PC copy's, or its folder has files the PC copy does not name). The
 * listing has no sizes, and gives no CRC for a sound file (0x4040), so names and the settings file's
 * CRC are what is compared.
 */
export function listResultOf(t, bassList, poolList, folderList) {
  if (t.why) return { id: t.id, presetName: t.presetName, result: null, why: t.why };
  // P1 check item 6: the settings file is a file in /Presets/Bass, and the sound folder a folder in
  // /SamplePools/User; an entry of the same name of the other kind is not this sound's.
  const preset = bassList.find(x => !x.dir && same(x.name, t.presetName));
  const folderThere = poolList.some(x => x.dir && same(x.name, t.poolFolder));
  const names = folderThere ? (folderList ?? []).filter(x => !x.dir).map(x => x.name) : [];
  const found = t.wavs.filter(w => names.some(n => same(n, w))).length + (preset ? 1 : 0);
  const extra = names.filter(n => !t.wavs.some(w => same(n, w)));
  const crcDiffers = !!preset && preset.crc !== UNVERIFIED_CRC && preset.crc !== t.presetCrc;
  const n = t.wavs.length + 1;
  const result = found === 0 && !extra.length ? 'none' : extra.length || crcDiffers ? 'odd' : found === n ? 'all' : 'some';
  return { id: t.id, presetName: t.presetName, poolFolder: t.poolFolder, result, found, of: n, extra: extra.length, crcDiffers, folderThere };
}
const stemOf = plan => PRESET_RE.exec(plan.preset.name)?.[1] ?? '';
const yieldToUi = () => new Promise(res => setTimeout(res, 0));
const cmdIs = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;
const isBulkOut = p => cmdIs(p, SET, 0x01, 0x0004);   // RxBulkTransfer: bytes going to the Orba
const isBulkIn = p => cmdIs(p, GET, 0x01, 0x0010);    // TxBulkTransfer: bytes coming back
const modeOf = v => (v == null ? null : typeof v === 'string' ? v : typeof v.mode === 'string' ? v.mode : null);
// The device's read-only reasons after a release whose own reads did not answer (or a replug that
// came during the hold and answered later): a stop, kept until Check the Orba passes.
const DEVICE_STOPS = new Set([NO_ANSWER_AFTER_TRANSFER, TRANSFER_STOPPED]);
const NO_ANSWER_AFTER = 'the Orba did not answer after it';
/** A listing step's words on the run screen (SPEC 4.3): the version read, then the folders it lists. */
export const LIST_STEP_TEXT = label => (label === VERSION_STEP ? 'Reading your Orba’s version'
  : String(label) === `list ${BASS_PRESETS}` ? 'Listing the Bass sounds'
    : String(label).startsWith(`list ${USER_POOLS}/`) ? 'Listing the files of your sounds'
      : String(label).startsWith(`list ${POOLS_ROOT}`) ? 'Listing the sound folders' : 'Listing what is on your Orba');
/** The folder that holds /SamplePools/User (the listing reads it first: an Orba may have no User folder yet). */
const POOLS_ROOT = USER_POOLS.slice(0, USER_POOLS.lastIndexOf('/'));

/** The version text as read (ASCII, trimmed), or null for anything that is not short plain text. */
const versionText = bytes => {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
  if (!b.length || b.length > 256 || b.some(x => x < 0x09 || x > 0x7e)) return null;
  return String.fromCharCode(...b).trim() || null;
};
/** A version refusal stopped the run before any write: only a lost reply or a file left open is a stop (latch). */
function hardStopWhy(s) {
  if (s.openFile) return 'a file may still be open on the Orba';
  if (s.stopKind === 'timeout') return 'the Orba stopped answering';
  if (s.stopKind === 'watchdog') return 'the Orba stayed busy';
  return null;
}

/** Why a session's run counts as stopped early (§4 universal stop), in plain words; null if it did not stop. */
function stopWhy(s) {
  if (s.openFile) return 'a file may still be open on the Orba';
  if (s.stopKind === 'timeout') return 'the Orba stopped answering';
  if (s.stopKind === 'watchdog') return 'the Orba stayed busy';
  if (s.stopped) return 'the Orba reported a problem';
  return null;
}

/**
 * The first file verifyUserPresetOnOrba found missing or different: { path, kind: 'missing'|'differs' },
 * or null for any other failure (a lost reply, an error answer, Artiphon Connect). It stops at the
 * first problem and checks in a fixed order (the preset, the pool folder, then plan.wavs), so what it
 * verified before the problem names the file; nothing more is read to find out.
 */
function firstProblemOf(plan, r, error, s) {
  if (!error || s.stopped || r.steps.at(-1)?.ok === false) return null;
  const kind = /differs from the PC copy/.test(error) ? 'differs' : /is not on the Orba|is missing on the Orba/.test(error) ? 'missing' : null;
  if (!kind) return null;
  const n = r.verified?.length ?? 0;
  const path = n === 0 ? joinPath(plan.presetDir, plan.preset.name)
    : !r.poolListing ? plan.poolDir
    : plan.wavs[n - 1] ? joinPath(plan.poolDir, plan.wavs[n - 1].name) : null;
  return path ? { path, kind } : null;
}

/**
 * @param hold            (reason, opts) => Promise<{ transport: { request(payload, opts) }, release(opts) }>
 *                        (the engine passes (r, o) => ctx.device.holdForFiles(r, o))
 * @param host            required: { connectCheck() -> Promise<string|null>, saveTranscript(file, text),
 *                        transferState: { get(), set(obj), clear() } }; a missing function refuses every run
 * @param sessionOptions  FileSession options (tests pass a short timeoutMs)
 * @param sleep           ms => Promise (tests pass a fast one)
 * @param now             () => ms (consent ages, the 10 s rule, progress times)
 * @param onAssignSent    presetName => void: a load's assign went out (passed or not). Called while
 *                        the port is still held, so the device journals the new Bass before control
 *                        and U come back (the engine passes p => ctx.device.noteBassLoaded({ presetName: p })).
 */
export function createSoundTransfer({ hold, host, log = () => {}, sessionOptions = {}, sleep = ms => new Promise(r => setTimeout(r, ms)), recoveryWaitMs = RECOVERY_WAIT_MS, now = () => Date.now(), onAssignSent = () => {} } = {}) {
  let busy = false;
  let initDone = false, initRun = null;
  let latch = null;           // the universal-stop latch: a plain reason, or null
  let stopInfo = null;        // { kind, endedAt, fileMayBeOpen, reconnected } for the run that set the latch
  const usedAt = new Set();   // the time of every confirmation already used

  const writableSession = transport => new FileSession(transport, { ...sessionOptions, readOnly: false, enableLoadSound: false, enableGetFileCrc: false });
  const loadSession = transport => new FileSession(transport, { ...sessionOptions, readOnly: true, enableLoadSound: true, enableGetFileCrc: false });
  const lookSession = transport => new FileSession(transport, { ...sessionOptions, readOnly: true, enableLoadSound: false, enableGetFileCrc: false });

  const stamp = () => new Date(now()).toISOString().replace(/[:.]/g, '-');

  function missing() {
    if (typeof hold !== 'function') return 'device hold';
    const fns = [['connectCheck', host?.connectCheck], ['saveTranscript', host?.saveTranscript], ['transferState.get', host?.transferState?.get],
      ['transferState.set', host?.transferState?.set], ['transferState.clear', host?.transferState?.clear]];
    for (const [name, fn] of fns) if (typeof fn !== 'function') return `host.${name}`;
    return null;
  }

  /** The refusals every run makes before anything else, synchronously; then the run owns `busy`. */
  function begin(kind) {
    const gap = missing();
    if (gap) throw refuse(`the app is not set up for sound transfers (no ${gap}); nothing was sent`);
    if (!initDone) throw refuse('the sound transfer has not started up yet (init); nothing was sent');
    if (busy) throw refuse('another sound transfer is still running; nothing was sent');
    if (kind !== 'check' && latch) throw refuse(`${latch} Nothing was sent. Press Check the Orba first.`);
    busy = true;
  }

  /**
   * The user's confirmation for this one run: exactly the expected fields, at most 2 minutes old,
   * bound to this sound, never used before. Marked used as soon as it passes, whatever happens next.
   */
  function takeConsent(consent, want) {
    const fail = why => refuse(`${why}; this needs a new confirmation to ${CONSENT_FOR[want.kind]}; nothing was sent`);
    const c = consent && typeof consent === 'object' && !Array.isArray(consent) ? consent : null;
    if (!c || c.kind !== want.kind) throw fail('no confirmation for this');
    const keys = CONSENT_KEYS[want.kind], own = Object.keys(c);
    if (own.length !== keys.length || !keys.every(k => Object.hasOwn(c, k))) throw fail('the confirmation is not in the expected form');
    if (typeof c.at !== 'number' || !Number.isFinite(c.at)) throw fail('the confirmation has no time');
    if (usedAt.has(c.at)) throw fail('this confirmation was already used');
    const age = now() - c.at;
    if (!(age >= 0 && age <= CONSENT_MAX_MS)) throw fail('the confirmation is not from the last 2 minutes');
    if ('presetName' in want && c.presetName !== want.presetName) throw fail('the confirmation was for a different sound');
    if ('totalBytes' in want && c.totalBytes !== want.totalBytes) throw fail('the confirmation was for a different size');
    usedAt.add(c.at);
  }

  /** planUserPresetInstall, then ALWAYS the template gate (K1). Throws 'refused: ...' before anything is sent. */
  function planSound(sound) {
    if (!sound || typeof sound !== 'object') throw refuse('there is no sound to send');
    const plan = planUserPresetInstall({ part: sound.part, presetName: sound.presetName, presetBytes: sound.presetBytes, samples: sound.samples });
    const gate = checkPresetAgainstTemplate(plan.preset.bytes, { presetName: plan.preset.name });
    // Connect names the file after the sound: the stem inside must be the stem of the file name.
    if (gate?.stem !== stemOf(plan)) throw refuse(`the sound inside the preset is "${gate?.stem}", but the file is named for "${stemOf(plan)}"`);
    return plan;
  }

  // ---- progress -------------------------------------------------------------------------------------
  /** Progress for onStep: at most once per PROGRESS_MS, plus at every phase or file change. Never throws. */
  function tracker(onStep, n, total) {
    const call = typeof onStep === 'function' ? onStep : () => {};
    const t0 = now();
    let phase = null, i = 0, label = '', done = 0, last = -Infinity;
    const emit = force => {
      const t = now();
      if (!force && t - last < PROGRESS_MS) return;
      last = t;
      const bytesDone = Math.min(done, total), ms = t - t0;
      const rate = ms >= 2000 && bytesDone > 0 ? bytesDone / ms : BYTES_PER_MS;
      try { call({ phase, file: { i, n }, label, bytesDone, bytesTotal: total, etaMs: phase === 'done' ? 0 : Math.round((total - bytesDone) / rate) }); }
      catch (e) { log(`progress: ${e.message}`); }
    };
    return {
      at(p, fileIndex, text) {
        const k = fileIndex ?? i;
        const changed = p !== phase || k !== i;
        phase = p; i = k; label = text;
        emit(changed);
      },
      bytes(count) { if (count > 0) { done += count; emit(false); } },
      end(ok) { if (ok) done = total; phase = 'done'; label = ok ? 'Done' : 'Stopped'; emit(true); },
    };
  }
  /** Step label (install.js / this file) -> { phase, i (file number, null = unchanged), text (plain), guard (Connect check first) }. */
  function describer(files, kind = null) {
    const n = files.length;
    // The listing's own steps (P1 check: its run said "Checking the Orba"): what it reads, in plain words.
    if (kind === 'list') return label => ({ phase: 'check', i: null, guard: false, text: LIST_STEP_TEXT(label) });
    // Plain words: the last file is the sound's settings (never "preset" in what the user reads or hears).
    const what = k => (k === n - 1 ? 'the settings file' : `sound file ${k + 1} of ${n - 1}`);
    return label => {
      let m = /^write (\S+) /.exec(label);
      if (m) { const k = files.indexOf(m[1]); return { phase: 'write', i: k + 1, text: `Sending ${what(k)}`, guard: true }; }
      m = /^read back (\S+)/.exec(label);
      if (m) { const k = files.indexOf(m[1]); return { phase: 'verify', i: k + 1, text: `Checking ${what(k)}`, guard: true }; }
      if (label.startsWith('mkdir ')) return { phase: 'check', i: null, text: 'Getting the Orba ready', guard: true };
      if (label.startsWith('load ')) return { phase: 'load', i: n, text: 'Loading the sound', guard: true };
      return { phase: 'check', i: null, text: 'Checking the Orba', guard: false };
    };
  }
  /**
   * The session's transport: the held one, passed through unchanged (opts too: sent once), counting
   * the bulk bytes for progress and, uncapped, in tally.bytes (out + in, the run's rate).
   */
  function meter(transport, progress, tally) {
    return {
      async request(payload, opts) {
        if (isBulkOut(payload)) { progress.bytes(payload.length - 4); tally.bytes += payload.length - 4; }
        const reply = await transport.request(payload, opts);
        if (isBulkIn(payload) && reply?.length > 4) { progress.bytes(reply.length - 4); tally.bytes += reply.length - 4; }
        return reply;
      },
    };
  }
  /** A run's speed: bulk bytes out + in over the session's own milliseconds (the engine decides what to keep). */
  const rateOf = (out, r) => ({ bytes: out.bulkBytes ?? 0, ms: r.transcript?.ms ?? 0 });

  // ---- steps, last look, transcript (copies of filewrite.js) ---------------------------------------
  async function connectBlocked() {
    try { return await host.connectCheck(); }
    catch (e) { return `The Artiphon Connect check did not work (${e?.message || e}).`; }
  }
  const stepper = (name, r, { describe, progress, isCancelled }) => async (label, fn) => {
    await yieldToUi();                                   // lets the window paint and take a Stop, even at mock latency 0
    if (typeof isCancelled === 'function' && isCancelled()) { log(`${name}: stopped before "${label}": you asked to stop`); throw asked('Stopped: you asked to stop.', 'cancel'); }
    const d = describe(label);
    if (d.guard) {
      const c = await connectBlocked();
      // A check that could not run (tasklist failed or timed out) stops the run the same way, but is never
      // called "Connect was opened": Connect may well be closed (the user must not hunt for it).
      if (c != null) { log(`${name}: stopped before "${label}": ${c}`); throw asked(`Stopped: ${connectNotChecked(c) ? CONNECT_STOP.unchecked : CONNECT_STOP.open}.`, 'connect'); }
    }
    progress.at(d.phase, d.i, d.text);
    const t0 = now();
    try {
      const value = await fn();
      r.steps.push({ label, ok: true, ms: now() - t0 });
      log(`${name}: ${label}: ok (${now() - t0} ms)`);
      return value;
    } catch (e) {
      r.steps.push({ label, ok: false, ms: now() - t0, error: e.message, kind: e.kind ?? null });
      log(`${name}: ${label}: FAILED: ${e.message}`);
      throw e;
    }
  };
  // A last look, read-only, unless the Orba stopped answering or a file may still be open (filewrite.js lastLook).
  async function lastLook(name, s, transport, c, body) {
    if (s.openFile) return;
    // After a lost reply only when the recovery Close answered 00 and the Orba answered everything since.
    if (s.stopKind === 'timeout' && !(s.recoveryCloseCode === 0 && s.lastReplyOk)) return;
    const look = lookSession(transport);
    try { await body(look); } catch (e) { c.listError = e.message; log(`${name}: last listing failed: ${e.message}`); }
    const sum = look.summary({ lastFrames: 0 });
    c.lastLook = { summary: { ...sum, lastFrames: undefined }, transcript: look.transcript };
    log(`${name}: last look: ${sum.framesOut} frames out / ${sum.framesIn} in, ${sum.timeouts} timeouts${sum.stopped ? `, STOPPED: ${sum.stopped}` : ''}`);
  }
  /** As filetests.js finishFileRun: log the summary and save every frame out and in as file-transcripts/<name>-<time>.json. */
  async function saveRun(name, session, result, error) {
    const summary = session.summary({ lastFrames: error ? 16 : 6 });
    log(`${name}: ${summary.framesOut} frames out / ${summary.framesIn} in, ${summary.bytesOut} B out / ${summary.bytesIn} B in, ${summary.timeouts} timeouts, ${summary.resends} resends, ${summary.ms} ms${summary.stopped ? `, STOPPED: ${summary.stopped}` : ''}`);
    for (const [op, c] of Object.entries(summary.byOp)) log(`  ${op}: ${c.out} out, ${c.in} in${c.timeouts ? `, ${c.timeouts} timeouts` : ''}`);
    if (summary.openFile) log(`  a file may still be open on the Orba: ${joinPath(summary.openFile.dir, summary.openFile.name)}${summary.openFile.confirmed ? '' : ' (its Open got no answer)'} (wait 10 s, then recover per spec §4)`);
    let saved = null;
    const file = `${name}-${stamp()}.json`;
    try { await host.saveTranscript(file, JSON.stringify({ test: name, summary, result, error, transcript: session.transcript }, null, 1)); saved = file; }
    catch (e) { log(`  transcript not saved: ${e.message}`); }
    return { ...result, transcript: { ...summary, savedAs: saved } };
  }

  // ---- one run with the port held -----------------------------------------------------------------
  /**
   * Connect check -> hold -> marker -> work -> release in finally -> marker cleared unless it stopped.
   * work(transport, ctx) never throws: it returns { session, result, error, errorKind, why, fileMayBeOpen,
   * settleMs }; why (plain) means the run stopped early and sets the latch. A run whose release ends
   * read-only because the Orba did not answer its reads (it may be crashing on the new sound) stopped
   * too: why is set and answeredAfter is false.
   */
  async function held(kind, plan, { onStep = () => {}, holdOptions = {} } = {}, work) {
    const name = `app-${kind}`;
    const latchFor = why => (kind === 'check' ? `Checking the Orba stopped early: ${why}.`
      : kind === 'list' ? `Listing what is on your Orba stopped early: ${why}.`
      : kind === 'verify' ? `Checking ${plan.title} on the Orba stopped early: ${why}.`
      : `${kind === 'install' ? 'Sending' : 'Loading'} ${plan.title} stopped early: ${why}.`);
    const blocked = await connectBlocked();
    if (blocked != null) throw refuse(`${blocked} Nothing was sent.`);
    const h = await hold(kind === 'verify' ? VERIFY_HOLD_REASON : HOLD_REASONS[kind], holdOptions);
    const files = plan ? [...plan.wavs.map(w => w.name), plan.preset.name] : [];
    const total = kind === 'install' ? 2 * plan.totalBytes : kind === 'load' ? plan.totalBytes + plan.preset.size : kind === 'verify' ? plan.totalBytes : 0;
    const progress = tracker(onStep, files.length, total);
    const tally = { bytes: 0 };
    let res = null, unexpected = null, marked = false, released;
    try {
      if (typeof h?.transport?.request !== 'function' || typeof h?.release !== 'function') throw refuse('the Orba hold gave no transport; nothing was sent');
      if (RUN_KINDS.has(kind)) {
        try { await host.transferState.set({ kind, presetName: plan.preset.name, startedAt: new Date(now()).toISOString() }); marked = true; }
        catch (e) { throw refuse(`the app could not note that a transfer is starting (${e.message}); nothing was sent`); }
      }
      try {
        res = await work(meter(h.transport, progress, tally), { name, progress, describe: describer(files, kind) });
      } catch (e) {
        // Not expected (work catches its own errors): treat it as the worst case.
        unexpected = e;
        log(`${name}: internal error: ${e?.stack || e}`);
        res = { why: 'the transfer stopped unexpectedly', fileMayBeOpen: true, settleMs: recoveryWaitMs };
      }
      if (res.why) latch = latchFor(res.why);
    } finally {
      try { released = await h?.release?.(res?.why ? { stopped: res.why, settleMs: res.settleMs ?? 0 } : { settleMs: res?.settleMs ?? 0 }); }
      catch (e) { log(`${name}: release: ${e?.message || e}`); }
    }
    const m = modeOf(released);
    if (res && !res.why && m !== null && m !== 'control' && DEVICE_STOPS.has(released?.modeReason)) {
      res = { ...res, why: NO_ANSWER_AFTER, answeredAfter: false };
      latch = latchFor(res.why);
      log(`${name}: the Orba did not answer the reads after the run (${released.modeReason})`);
    }
    if (res.why) {
      // Set only now, after the release: a replug that came during the hold (the release reads it)
      // may have been before the run's last frames, so it does not count for UNPLUG_FIRST.
      const before = stopInfo;
      stopInfo = kind === 'check'
        ? { kind, endedAt: now(), fileMayBeOpen: !!before?.fileMayBeOpen, reconnected: !!before?.reconnected }
        : kind === 'list' ? { kind, endedAt: now(), fileMayBeOpen: !!res.fileMayBeOpen || !!before?.fileMayBeOpen, reconnected: false }
        : { kind, endedAt: now(), fileMayBeOpen: !!res.fileMayBeOpen, reconnected: false };
      log(`${name}: universal stop: ${latch}${stopInfo.fileMayBeOpen ? ' (a file may still be open: unplug and plug in before checking)' : ''}`);
    } else if (marked) {
      try { await host.transferState.clear(); } catch (e) { log(`${name}: the transfer marker was not cleared: ${e.message}`); }
    }
    progress.end(!res.why && !res.error);
    if (unexpected) throw unexpected;
    return { ...res, released, bulkBytes: tally.bytes };
  }
  const failWith = (message, kind, details) => { const e = new Error(message); if (kind) e.kind = kind; e.details = details; return e; };
  /**
   * B1: the first step of a held session: read the content version (public readFile, step label
   * VERSION_STEP); r.contentVersion is what was read (null when it could not be). Unless only recording
   * (the listing), it throws a refusal (kind 'version') when it differs from expectedVersion, cannot be
   * read, or expectedVersion is null: the run then stops before any write, assign or select. A read that
   * stopped the session (a lost reply, a file left open) throws its own error: a stop, as anywhere else.
   */
  async function readVersion(s, step, r, expectedVersion, { record = false } = {}) {
    let version = null, readError = null;
    try { version = versionText(await step(VERSION_STEP, () => s.readFile(VERSION_FILE.dir, VERSION_FILE.name))); }
    catch (e) { readError = e; }
    r.contentVersion = version;
    // A lost reply or a file left open is a stop like any other (the latch), never "your Orba changed".
    if (record || (readError && hardStopWhy(s))) { if (readError) throw readError; return version; }
    const expected = typeof expectedVersion === 'string' && expectedVersion ? expectedVersion : null;
    if (!readError && version && expected && version === expected) return version;
    const why = readError || !version ? 'the content version of your Orba could not be read'
      : !expected ? 'this app does not know the content version of your Orba yet'
      : 'the content version of your Orba is not the one this app knows';
    const e = new Error(`refused: ${why}; nothing was written or loaded`);
    e.kind = 'version';
    log(`version: read ${version ?? '(none)'}, expected ${expected ?? '(none)'}${readError ? `, error ${readError.message}` : ''}: refused`);
    throw e;
  }

  return {
    planSound,

    /**
     * Put the sound on the Orba: WAVs smallest first, the preset last, every file read back (install.js).
     * resume: false for a new sound (its names must not be on the Orba yet); true to finish or check a
     * sound sent before (files already there are read back, not sent again). Never loads anything.
     */
    async installAndVerify(sound, { consent, resume = false, expectedVersion = null, isCancelled = () => false, onStep = () => {} } = {}) {
      begin('install');
      try {
        const plan = planSound(sound);
        takeConsent(consent, { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes });
        const out = await held('install', plan, { onStep }, async (tx, { name, progress, describe }) => {
          const s = writableSession(tx);
          const r = { sound: plan.title, presetDir: plan.presetDir, presetName: plan.preset.name, poolDir: plan.poolDir, totalBytes: plan.totalBytes, resume: !!resume, steps: [] };
          const step = stepper(name, r, { describe, progress, isCancelled });
          let error = null, errorKind = null;
          try {
            await readVersion(s, step, r, expectedVersion);
            await installUserPreset(s, plan, { step, r, requireNew: !resume });
          } catch (e) {
            error = e.message || String(e);
            errorKind = e.kind ?? null;
            r.pass = false;
          }
          if (error && errorKind !== 'version') {
            // Files this run wrote and could not verify are deleted; verified files stay, so a resume continues.
            const waits = !!(s.stopped && (s.openFile || s.stopKind === 'watchdog'));
            progress.at('recover', null, waits ? 'Waiting 10 seconds for the Orba, then tidying up' : 'Tidying up');
            const c = r.cleanup = await recover(s, { sleep, recoveryWaitMs, log, label: name, keep: installKeepList(plan, r) });
            // Artiphon Connect may be talking to the Orba now (K10): nothing more is sent.
            if (errorKind !== 'connect') {
              await lastLook(name, s, tx, c, async look => {
                c.presetOnOrba = (await look.listDirectory(plan.presetDir)).some(x => x.name.toLowerCase() === plan.preset.name.toLowerCase());
                const pools = await look.listDirectory(USER_POOLS);
                c.poolOnOrba = pools.some(x => x.name.toLowerCase() === plan.poolFolder.toLowerCase());
                if (c.poolOnOrba) c.poolAfter = (await look.listDirectory(plan.poolDir)).map(x => x.name);
                log(`${name}: on the Orba now: preset ${c.presetOnOrba ? 'present' : 'absent'}; pool folder ${c.poolOnOrba ? `with ${c.poolAfter.length} files` : 'absent'}`);
              });
            }
          }
          r.onOrba = installState(plan, r);
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; on the Orba: ${r.onOrba.join('; ') || 'nothing of it'}`);
          const why = errorKind === 'version' ? hardStopWhy(s)
            : stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null) || (r.cleanup?.lastLook?.summary?.stopped ? 'the Orba stopped answering' : null);
          return { session: s, result: r, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const r = await saveRun('app-install', out.session, out.result, out.error);
        const mode = modeOf(out.released), rate = rateOf(out, r);
        // Every file was checked, but the Orba did not answer afterwards: a stop all the same.
        if (out.error || out.why) {
          throw failWith(out.error || 'the Orba did not answer after the files were sent', out.errorKind || (out.error ? null : 'timeout'), { ...r, onOrba: out.result.onOrba, stopped: out.why, mode, rate });
        }
        return { ok: true, r, onOrba: out.result.onOrba, mode, rate, contentVersion: out.result.contentVersion };
      } finally { busy = false; }
    },

    /**
     * Load a sound that is on the Orba as the Bass sound (§4 R11/R12, F1): every file is read back
     * first and compared byte for byte; then the assign and the select go out once (FileSession), and
     * the Bass name is read back. Resolves only when the Orba then names this sound.
     */
    async loadAfterVerify(sound, { consent, expectedVersion = null, onStep = () => {} } = {}) {
      begin('load');
      try {
        const plan = planSound(sound);
        takeConsent(consent, { kind: 'load', presetName: plan.preset.name });
        const stem = stemOf(plan);
        const out = await held('load', plan, { onStep }, async (tx, { name, progress, describe }) => {
          const s = loadSession(tx);
          const r = { sound: plan.title, presetDir: plan.presetDir, presetName: plan.preset.name, poolDir: plan.poolDir, steps: [], loadSent: false };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null;
          try {
            await readVersion(s, step, r, expectedVersion);
            r.battery = await checkBattery(s, step);
            await verifyUserPresetOnOrba(s, plan, { step, r });
            log(`${name}: all ${plan.wavs.length} samples and the preset on the Orba are byte-identical to the PC copy`);
            r.bassBefore = (await step('Bass sound now', () => s.getBassName())).text;
            // Otherwise a load that did nothing would still read back the right name.
            if (same(r.bassBefore, plan.title) || same(r.bassBefore, stem)) throw new Error(`${plan.title} is already your Bass sound.`);
            r.crcsBefore = (await step('loaded-preset CRCs before', () => s.getPresetCrcs())).hex;
            r.load = await step(`load ${plan.preset.name} (list, read back, assign 03@0027, select 03@0022)`, () => s.loadBassPreset(plan.preset.name, plan.preset.bytes, { allowLoad: true }));
            r.loadSent = true;
            await sleep(LOAD_SETTLE_MS);
            r.bassAfter = (await step('Bass sound after', () => s.getBassName())).text;
            r.nameMatches = same(r.bassAfter, plan.title) || same(r.bassAfter, stem);
            r.crcsAfter = (await step('loaded-preset CRCs after', () => s.getPresetCrcs())).hex;
            r.batteryAfter = await step('battery after', () => s.getBattery());
            if (!r.nameMatches) throw new Error(`the Orba reports the Bass sound as "${r.bassAfter}", not "${plan.title}"`);
            r.pass = true;
          } catch (e) {
            error = e.message || String(e);
            errorKind = e.kind ?? null;
            r.pass = false;
          }
          // The assign may have taken effect even without an answer: count what went out, not what was answered.
          r.assignSent = (s.counts.byOp.AssignBassPreset?.out ?? 0) > 0;
          // The device journals the new Bass now, while the port is still held: once control comes
          // back, U already knows about it (and never undoes an older change in its place).
          if (r.assignSent) {
            try { onAssignSent(plan.preset.name); } catch (e) { log(`${name}: onAssignSent: ${e?.message || e}`); }
          }
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; ${r.assignSent ? `load sent${r.loadSent ? '' : ' (not confirmed)'}; Bass was "${r.bassBefore}", now "${r.bassAfter ?? '(not read)'}"` : 'nothing was loaded'}`);
          const why = errorKind === 'version' ? hardStopWhy(s)
            : stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null) || (r.assignSent && !r.nameMatches ? 'the load got no clear answer' : null);
          return { session: s, result: r, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const res = out.result;
        const r = await saveRun('app-load', out.session, res, out.error);
        const mode = modeOf(out.released), rate = rateOf(out, r);
        const facts = { presetName: plan.preset.name, title: plan.title, assignSent: res.assignSent, loadSent: res.loadSent, bassBefore: res.bassBefore ?? null, bassAfter: res.bassAfter ?? null, nameMatches: res.nameMatches ?? false, contentVersion: res.contentVersion ?? null };
        // The Orba named the new sound, then did not answer the reads after the load: not a success.
        const noAnswer = out.answeredAfter === false;
        if (out.error || !res.nameMatches || out.why) {
          throw failWith(out.error || (noAnswer ? 'the Orba did not answer after the load' : 'the load could not be confirmed'), out.errorKind || (!out.error && noAnswer ? 'timeout' : null),
            { ...r, ...facts, stopped: out.why, ...(noAnswer ? { answeredAfter: false } : {}), mode, rate, transcript: r.transcript });
        }
        return { ok: true, ...facts, nameMatches: true, assignSent: true, mode, rate, transcript: r.transcript };
      } finally { busy = false; }
    },

    /**
     * Check, read-only, that a sound is on the Orba exactly as on this PC (the first-time check of
     * INCEPTION, "Check <title> on the Orba"): the preset is listed and read back, the pool folder is
     * listed, every sample is read back, each compared byte for byte (install.js
     * verifyUserPresetOnOrba, the load's own check). Nothing is written, assigned or selected; the
     * read-only look session cannot. It stops at the first file that is missing or differs.
     * Resolves { ok, verified, mode, rate, transcript }; rejects with .details { verified,
     * firstProblem: { path, kind: 'missing'|'differs' } | null, mode, rate, stopped, transcript }.
     */
    async verifyOnOrba(sound, { consent, expectedVersion = null, onStep = () => {} } = {}) {
      begin('verify');
      try {
        const plan = planSound(sound);
        takeConsent(consent, { kind: 'verify', presetName: plan.preset.name });
        const out = await held('verify', plan, { onStep }, async (tx, { name, progress, describe }) => {
          const s = lookSession(tx);
          const r = { sound: plan.title, presetDir: plan.presetDir, presetName: plan.preset.name, poolDir: plan.poolDir, steps: [], verified: [] };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null;
          try {
            await readVersion(s, step, r, expectedVersion);
            await verifyUserPresetOnOrba(s, plan, { step, r });
            r.pass = true;
          } catch (e) {
            error = e.message || String(e);
            errorKind = e.kind ?? null;
            r.pass = false;
          }
          r.firstProblem = r.pass || errorKind === 'version' ? null : firstProblemOf(plan, r, error, s);
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; ${r.verified.length} of ${plan.wavs.length + 1} files byte-identical to the PC copy${r.firstProblem ? `; ${r.firstProblem.path} ${r.firstProblem.kind === 'missing' ? 'is missing' : 'differs'}` : ''}`);
          const why = errorKind === 'version' ? hardStopWhy(s) : stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null);
          return { session: s, result: r, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const res = out.result;
        const r = await saveRun('app-verify', out.session, res, out.error);
        const mode = modeOf(out.released), rate = rateOf(out, r);
        if (out.error || out.why) {
          throw failWith(out.error || 'the Orba did not answer after the sound was checked', out.errorKind || (out.error ? null : 'timeout'),
            { verified: [...res.verified], firstProblem: res.firstProblem, mode, rate, stopped: out.why, contentVersion: res.contentVersion ?? null, transcript: r.transcript });
        }
        return { ok: true, verified: [...res.verified], mode, rate, contentVersion: res.contentVersion ?? null, transcript: r.transcript };
      } finally { busy = false; }
    },

    /**
     * Check the Orba after a stop (§4 universal recovery): not before 10 s have passed; after a run
     * that may have left a file open, only once the Orba was unplugged and plugged in again. Then,
     * read-only: battery, Bass name, counters, and the release's full read (R1). Clears the latch only
     * when every reply came.
     */
    async healthCheck({ consent, onStep = () => {} } = {}) {
      begin('check');
      try {
        if (stopInfo) {
          const left = stopInfo.endedAt + CHECK_WAIT_MS - now();
          const secs = Math.ceil(left / 1000);
          if (left > 0) throw refuse(`wait ${secs} more second${secs === 1 ? '' : 's'} after the stop, then press Check the Orba again; nothing was sent`);
          if (stopInfo.fileMayBeOpen && !stopInfo.reconnected) throw refuse(UNPLUG_FIRST);
        }
        takeConsent(consent, { kind: 'check' });
        const out = await held('check', null, { onStep, holdOptions: { forHealthCheck: true } }, async (tx, { name, progress, describe }) => {
          const s = lookSession(tx);
          const r = { steps: [] };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null;
          try {
            r.battery = await step('battery', () => s.getBattery());
            r.bassName = (await step('Bass sound now', () => s.getBassName())).text;
            r.counters = await step('counters', () => s.getCounters());
            r.pass = true;
          } catch (e) {
            error = e.message || String(e);
            errorKind = e.kind ?? null;
            r.pass = false;
          }
          return { session: s, result: r, error, errorKind, why: r.pass ? null : (stopWhy(s) || 'the Orba did not answer'), fileMayBeOpen: false, settleMs: 0 };
        });
        const res = out.result;
        const mode = modeOf(out.released);
        res.modeAfter = mode;
        let error = out.error;
        if (!error && out.answeredAfter === false) error = 'the Orba did not answer the reads after the check';
        if (!error && mode !== null && mode !== 'control') error = `the Orba answered, but control did not come back (mode ${mode})`;
        if (!error) {
          latch = null;
          stopInfo = null;
          try { await host.transferState.clear(); } catch (e) { log(`app-check: the transfer marker was not cleared: ${e.message}`); }
          log('app-check: the Orba answered everything; sound transfers are allowed again');
        }
        const r = await saveRun('app-check', out.session, res, error);
        if (error) throw failWith(error, out.errorKind, { ...r, stopped: out.why });
        return { ok: true, battery: res.battery, bassName: res.bassName, transcript: r.transcript };
      } finally { busy = false; }
    },

    /**
     * List what is on the Orba (SPEC 4.3), read-only, in the look session under its own hold reason and
     * no marker: the content version (recorded, never refused), /Presets/Bass, /SamplePools/User, then
     * the pool folder of each row that is there. Names and the listing's CRCs only, never file bytes.
     * rows: [{ id, presetName, presetBytes }] (the PC copies). Resolves { ok, version, rows: [{ id,
     * result: 'all'|'some'|'none'|'odd'|null, found, of, ... }], unnamedFolders, complete, mode,
     * transcript }; a listing that stopped latches like a stopped check.
     */
    async listOnOrba(rows = [], { consent, onStep = () => {} } = {}) {
      begin('list');
      try {
        takeConsent(consent, { kind: 'list' });
        const targets = (Array.isArray(rows) ? rows : []).map(listTargetOf);
        const out = await held('list', null, { onStep }, async (tx, { name, progress, describe }) => {
          const s = lookSession(tx);
          const r = { steps: [], rows: [], unnamedFolders: 0, complete: false, contentVersion: null };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null;
          try {
            await readVersion(s, step, r, null, { record: true });
            const bass = await step(`list ${BASS_PRESETS}`, () => s.listDirectory(BASS_PRESETS));
            // An Orba that never had a sound of its own may have no /SamplePools/User folder yet (it is not
            // factory content): /SamplePools is listed first, and with no User folder in it nothing of the
            // user's sounds is there (P1 check: an empty Orba lists, so the `orba` item can turn ok).
            const top = await step(`list ${POOLS_ROOT}`, () => s.listDirectory(POOLS_ROOT));
            const userThere = top.some(x => x.dir && same(x.name, USER_POOLS.slice(POOLS_ROOT.length + 1)));
            const pools = userThere ? await step(`list ${USER_POOLS}`, () => s.listDirectory(USER_POOLS)) : [];
            const folders = new Map();
            for (const t of targets) {
              if (t.why || folders.has(t.poolFolder.toLowerCase()) || !pools.some(x => x.dir && same(x.name, t.poolFolder))) continue;
              folders.set(t.poolFolder.toLowerCase(), await step(`list ${joinPath(USER_POOLS, t.poolFolder)}`, () => s.listDirectory(joinPath(USER_POOLS, t.poolFolder))));
            }
            r.rows = targets.map(t => listResultOf(t, bass, pools, t.poolFolder ? folders.get(t.poolFolder.toLowerCase()) : null));
            const named = new Set(targets.filter(t => t.poolFolder).map(t => t.poolFolder.toLowerCase()));
            r.unnamedFolders = pools.filter(x => x.dir && !named.has(String(x.name).toLowerCase())).length;
            r.complete = true;
            r.pass = true;
          } catch (e) {
            error = e.message || String(e);
            errorKind = e.kind ?? null;
            r.pass = false;
          }
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; version ${r.contentVersion ?? '(not read)'}; ${r.rows.map(x => `${x.presetName}: ${x.result ?? x.why}`).join(', ') || 'no rows'}${r.unnamedFolders ? `; ${r.unnamedFolders} folders no row names` : ''}`);
          const why = stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null);
          return { session: s, result: r, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const res = out.result;
        const r = await saveRun('app-list', out.session, res, out.error);
        const mode = modeOf(out.released);
        const facts = { version: res.contentVersion ?? null, rows: res.rows, unnamedFolders: res.unnamedFolders, complete: !!res.complete && !out.why, mode };
        if (out.error || out.why) {
          throw failWith(out.error || 'the Orba did not answer after the listing', out.errorKind || (out.error ? null : 'timeout'), { ...facts, complete: false, stopped: out.why, transcript: r.transcript });
        }
        return { ok: true, ...facts, transcript: r.transcript };
      } finally { busy = false; }
    },

    /** The engine: the device went disconnected, then ready again (after a stop that may have left a file open). */
    noteReconnected() {
      if (stopInfo) { stopInfo.reconnected = true; log('the Orba was unplugged and plugged in again'); }
    },

    get stopped() { return latch; },
    get busy() { return busy; },
    /**
     * What the recovery steps need about the run that set the latch, as a frozen copy:
     * { kind ('install'|'load'|'verify'|'check', or for a run left from before this start its marker's
     * kind, 'unknown' if unreadable), endedAt (ms), fileMayBeOpen, reconnected }, or null.
     */
    get stopInfo() { return stopInfo ? Object.freeze({ ...stopInfo }) : null; },

    /** Read the PC marker once at start: a run that never finished (reload, crash, close) sets the latch. */
    init() {
      initRun ||= (async () => {
        let m = null;
        try { m = await host?.transferState?.get?.(); }
        catch (e) { log(`init: the transfer marker could not be read: ${e?.message || e}`); m = { unreadable: true }; }
        if (m) {
          const kind = RUN_KINDS.has(m?.kind) ? m.kind : 'unknown';
          // A check of a sound only reads, but a read can leave a file open too: the same recovery.
          // A load is worded as a load (its assign may have gone out); an install or an unreadable marker as a send.
          latch = kind === 'verify' ? LEFTOVER_VERIFY : kind === 'load' ? LEFTOVER_LOAD : LEFTOVER_STOP;
          stopInfo = { kind, endedAt: now(), fileMayBeOpen: true, reconnected: false };
          log(`init: a transfer did not finish: ${JSON.stringify(m)}`);
        }
        initDone = true;
        return latch;
      })();
      return initRun;
    },
  };
}
