// The app's own sound transfer (docs/SOUND-TRANSFER-SPEC.md §3.4, §4 R8-R12): put a Bass, Lead or Chord
// user-sample sound on the Orba (installAndVerify), load it as its part's sound (loadAfterVerify, flag F1),
// check, read-only, that a sound on the Orba is byte-identical to the PC copy (verifyOnOrba), and check the
// Orba after a transfer stopped early (healthCheck). No DOM, so the unit tests run these exact flows
// against the simulated Orba. The Add sound engine makes one of these per app. A sound's part is its
// plan's (planUserPresetInstall / planUserPresetRemove: the PresetEntry mode, ownparts.js).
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
//  - P4b1 (SPEC 6.4): removing one of the user's own sounds. planRemove makes the remove plan fresh from the PC
//    copy (planUserPresetRemove) and ALWAYS passes the template gate too; checkRemoveOnOrba is the read-only
//    pre-check (removeUserPreset with checkOnly, in the look session, under VERIFY_HOLD_REASON and a verify
//    marker); removeAndVerify is the remove (removeUserPreset in one fresh remove-only session per run, under
//    HOLD_REASONS.remove and a remove marker). Every delete and every read-back before one is guarded by the
//    Connect check (A9). After the run nothing more is sent: no recovery deletes, no last look. The result
//    is removeOutcomeOf's, with the files named only by removeFileWords. listSoundOnOrba lists one sound.
import { FileSession, joinPath, crc16arc, GET, SET, GROUP, AUTOSAVE_SONG, PART_LOAD, opName } from '../core/files.js';
import { OWN_PARTS, partOrBass } from '../core/ownparts.js';
import { USER_POOLS, BASS_PRESETS, PRESETS_DIR, PRESET_DIRS, RECOVERY_WAIT_MS, PRESET_RE, parseSampleRefs, planUserPresetInstall, installUserPreset, verifyUserPresetOnOrba, recover, checkBattery, installKeepList, installState, planUserPresetRemove, removeUserPreset, removeStepGuard, REMOVE_REFUSALS, unXml, SONGS_DIR, STATE_FILE } from '../core/install.js';
import { checkPresetAgainstTemplate } from '../core/soundbuild.js';
import { NO_ANSWER_AFTER_TRANSFER, TRANSFER_STOPPED } from '../core/device.js';
// --- drumkit ---
import { planDrumKitInstall, checkDrumFactoryOnOrba, installDrumKit, drumKitKeepList } from '../core/install.js';
import { checkKitAgainstTemplate } from '../core/drumkit.js';

export { RECOVERY_WAIT_MS };
export const LOAD_SETTLE_MS = 350;        // as files-load-inception: wait before reading the part's name back
export const CONSENT_MAX_MS = 120000;     // a confirmation is good for 2 minutes, and once
export const CHECK_WAIT_MS = 10000;       // §4 universal recovery: stop sending and wait 10 s before checking
export const BYTES_PER_MS = 9.5;          // about 19 KB/s writing, half that with every file read back (§3.4)
export const PROGRESS_MS = 1000;          // progress at most once a second (plus every phase or file change)
export const HOLD_REASONS = Object.freeze({ install: 'Sending a sound to the Orba', load: 'Loading a sound on the Orba', check: 'Checking the Orba', list: 'Listing what is on the Orba', remove: 'Removing a sound' });
export const VERIFY_HOLD_REASON = 'Checking a sound on the Orba';   // verifyOnOrba (kept out of HOLD_REASONS on purpose)
// --- songs --- readSavedSong's hold (kept out of HOLD_REASONS too, like the check of a sound)
export const SONG_HOLD_REASON = 'Reading the Orba’s song';
export const SONG_STEP = 'read the Orba’s song';
// --- songs ---
export const LEFTOVER_STOP = 'The app was closed or reloaded while a sound was being sent.';
export const LEFTOVER_VERIFY = 'The app was closed while a sound was being checked on the Orba.';
export const LEFTOVER_LOAD = 'The app was closed while a sound was being loaded on the Orba.';
/** P4b1: a remove marker left by a run that never finished ({t}: its title, or its stem). */
export const LEFTOVER_REMOVE = 'Removing {t} stopped.';
/** P4b1: the latch's why when the engine stopped a remove between files (the app was closing). */
export const REMOVE_CANCEL_WHY = 'the app was closing';
export const UNPLUG_FIRST = "Unplug the Orba's USB cable, plug it back in, then press Check the Orba.";
/** B1: the Orba's factory content version, 40 hex digits (read first in every held session but Check the Orba). */
export const VERSION_FILE = Object.freeze({ dir: '/', name: 'temari_factory_content_version.txt' });
export const VERSION_STEP = 'read the Orba content version';
/** The listing's CRC for a file the Orba has not checked (§2.9): no CRC to compare. */
const UNVERIFIED_CRC = 0x4040;
/** Each part's assign as the session counts it (byOp): AssignBassPreset, AssignLeadPreset, AssignChordPreset. */
export const ASSIGN_OP = Object.freeze(Object.fromEntries(Object.entries(PART_LOAD).map(([p, [, assign]]) => [p, opName(SET, GROUP.APP, assign)])));
const hex4 = n => n.toString(16).padStart(4, '0');

const CONSENT_KEYS = Object.freeze({ install: ['kind', 'presetName', 'totalBytes', 'at'], load: ['kind', 'presetName', 'at'], verify: ['kind', 'presetName', 'at'], check: ['kind', 'at'], list: ['kind', 'at'],
  remove: ['kind', 'presetName', 'fileCount', 'at'], removeCheck: ['kind', 'presetName', 'at'], song: ['kind', 'at'] });   // song: --- songs ---
const CONSENT_FOR = Object.freeze({ install: 'put this sound on the Orba', load: 'load this sound', verify: 'check this sound on the Orba', check: 'check the Orba', list: 'list what is on the Orba',
  remove: 'remove this sound from the Orba', removeCheck: 'check this sound before it is removed', song: 'save the Orba’s song' });   // song: --- songs ---
const RUN_KINDS = new Set(['install', 'load', 'verify', 'remove']);   // the runs that leave a marker on the PC (never check or list)

// ---- P4b1: the remove's words and its result -------------------------------------------------------------------------
/** A title as the user reads it: no control characters, trimmed, at most 64 characters. */
const cleanTitle = s => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 64);
/** LEFTOVER_REMOVE for a title (an empty one reads "a sound"). */
export const leftoverRemoveText = t => LEFTOVER_REMOVE.replace('{t}', () => cleanTitle(t) || 'a sound');
/** The remove's title for every word the user reads: the plan's title with its XML references decoded (never shown escaped). */
export const removeTitleOf = plan => cleanTitle(unXml(plan?.title));
/** File i of a sound's n files in delete order (0: the settings file), in plain words; a file name is never shown. */
export const removeFileWords = (i, n) => (i === 0 ? 'the settings file' : `sound file ${i} of ${n - 1}`);
/** Every outcome removeOutcomeOf gives. */
export const REMOVE_OUTCOMES = Object.freeze(['removed', 'partly', 'nothing', 'checked', 'heldBack', 'refused', 'stopped']);
/** The one refusal key this file adds to install.js's REMOVE_REFUSALS: the only files left are ones that differ. */
export const REMOVE_TRANSFER_KEYS = Object.freeze(['onlyDifferent']);
/**
 * A remove step's words on the run screen (both remove runs; never a file name or a path). ownDir: the removed
 * sound's own part folder (the plan's presetDir; Bass when not given).
 */
export const REMOVE_STEP_TEXT = (label, ownDir = BASS_PRESETS) => {
  const l = String(label ?? '');
  if (l === 'read the factory list and version') return 'Reading your Orba’s list of its own files';
  // The name of the removed sound's part (install.js: "read the Lead name", "read the Lead name again").
  const named = Object.values(OWN_PARTS).find(p => l.startsWith(`read the ${p.word} name`));
  if (named) return `Reading which sound is your ${named.word}`;
  // The Bass folder and the removed sound's own folder (DESIGN C3). The other part folders read as before.
  if (l === `list ${BASS_PRESETS}` || l === `list ${ownDir}`) return 'Listing your sounds';
  if (l.startsWith(`list ${USER_POOLS}`) && l.endsWith(' (after)')) return 'Listing what is left';
  if (l.startsWith(`list ${USER_POOLS}`)) return 'Listing the sound files';
  if (l.startsWith(`list ${SONGS_DIR}`) || l.startsWith('read song ')) return 'Checking your songs';
  if (l === `read ${joinPath(STATE_FILE.dir, STATE_FILE.name)}`) return 'Checking your Orba’s saved settings';
  if (l.endsWith(' (another sound)') || l.startsWith('list ')) return 'Checking your other sounds';
  return 'Checking the Orba';
};
const arr = v => (Array.isArray(v) ? v.slice() : []);
/** A name from the Orba as a screen may show it: no 32-hex id, no control characters. */
const noHexName = v => cleanTitle(String(v ?? '').replace(/_?[0-9a-f]{32}/gi, '')) || null;
/**
 * P4b1 (1.10): one remove run's result, pure. input: { mode: 'check'|'remove', plan, title, out: { result, why, threw,
 * errorKind, error, released, deleteFrames }, saved, planRefusal, crashed: { why, deleteFrames }, presetName }.
 * The first matching row gives the outcome (stopped before refused; a DeleteFile that went out is deleteFrames only).
 * A refusal's text and detail are never in the result (the transfer logs them).
 */
export function removeOutcomeOf({ mode = 'remove', plan = null, title = null, out = null, saved = null, planRefusal = null, crashed = null, presetName = null } = {}) {
  const r = crashed ? {} : (out?.result && typeof out.result === 'object' ? out.result : {});
  const why = crashed ? (crashed.why || 'the transfer stopped unexpectedly') : (out?.why ?? null);
  const threw = !crashed && out?.threw === true;
  // A crash whose DeleteFile count is not known counts as one that went out (the worst case, as crashedOf with no session).
  const frames = crashed ? (Number.isFinite(crashed.deleteFrames) && crashed.deleteFrames >= 0 ? crashed.deleteFrames : 1) : Number(out?.deleteFrames) || 0;
  const deleteSent = frames > 0;
  const n = plan ? plan.wavs.length + 1 : 0;
  const presetPath = plan ? joinPath(plan.presetDir, plan.preset.name) : null;
  const pathOf = name => (!plan ? null : name === plan.preset.name ? presetPath : (w => (w ? joinPath(w.dir, w.name) : null))(plan.wavs.find(w => w.name === name)));
  const allPaths = plan ? [presetPath, ...plan.wavs.map(w => joinPath(w.dir, w.name))] : [];
  const sizeOf = new Map(plan ? [[presetPath, plan.preset.size], ...plan.wavs.map(w => [joinPath(w.dir, w.name), w.size])] : []);
  const deleted = arr(r.deleted), uncounted = arr(r.deletedUncounted);
  const diffs = arr(r.leftDifferent).filter(d => d && typeof d.path === 'string');
  const diffSize = new Map(diffs.map(d => [d.path, d.size]));
  const words = p => { const k = allPaths.indexOf(p); return k < 0 ? 'a file' : removeFileWords(k, n); };
  // A DeleteFile went out whose end is not known: one more frame than files known gone.
  let inFlight = null;
  if (plan && frames > deleted.length + uncounted.length && typeof r.lastDeleteName === 'string') {
    const p = pathOf(r.lastDeleteName);
    if (p && !deleted.includes(p) && !uncounted.includes(p)) inFlight = p;
  }
  // What is left: the checks' own answer, unless the run threw or stopped (then it is worked out from the plan).
  let left, leftBytes, leftFrom;
  if (planRefusal || !plan) { left = []; leftBytes = null; leftFrom = 'unknown'; }
  else if (!threw && !why) { left = arr(r.left); leftBytes = r.leftBytes ?? null; leftFrom = 'checks'; }
  else {
    const absent = new Set([...arr(r.absent).map(pathOf), ...(r.presetGone === 'already' ? [presetPath] : [])]);
    left = allPaths.filter(p => !deleted.includes(p) && !uncounted.includes(p) && !absent.has(p));
    leftBytes = left.reduce((k, p) => k + (diffSize.get(p) ?? sizeOf.get(p) ?? 0), 0);
    leftFrom = 'plan';
  }
  // The outcome (1.10): the first row that matches.
  let outcome, key = null, reason = null;
  if (planRefusal) { outcome = 'refused'; key = planRefusal.key ?? 'notMine'; reason = planRefusal.reason ?? null; }
  else if (why) { outcome = 'stopped'; key = r.refusedWhy?.key ?? null; reason = r.refusedWhy?.reason ?? null; }
  else if (threw) { outcome = 'refused'; key = 'internal'; reason = 'thrown'; }
  else if (r.refused) { outcome = 'refused'; key = r.refusedWhy?.key ?? 'internal'; reason = r.refusedWhy?.reason ?? null; }
  else if (r.heldBack) outcome = 'heldBack';
  else if (r.pass && r.nothingToDelete && arr(r.leftDifferent).length) { outcome = 'refused'; key = 'onlyDifferent'; }
  else if (r.pass && r.nothingToDelete) outcome = 'nothing';
  else if (mode === 'check' && r.pass) outcome = 'checked';
  else if (r.partly) outcome = 'partly';
  else if (r.pass && r.checkedOnly !== true) outcome = 'removed';
  else { outcome = 'refused'; key = 'internal'; reason = 'noOutcome'; }
  const mustList = mode !== 'check' && (outcome === 'stopped' || (key === 'internal' && (deleteSent || uncounted.length > 0 || reason === 'noResult' || reason === 'afterRun')));
  // Advice for bassUnsure: the last name of the sound's part read is not plain, or it is like a name of this sound.
  let hint = null;
  if (key === 'bassUnsure') {
    const b = arr(r.bassNames).reverse().find(x => typeof x === 'string' && x) ?? '';
    hint = !/^[\x20-\x7e]+$/.test(b) || !/[A-Za-z0-9]/.test(b) ? 'bassNotPlain' : 'bassLike';
  }
  // The thing a refusal names, from the refusal's file only (never a 32-hex id).
  const file = typeof r.refusedWhy?.file === 'string' ? r.refusedWhy.file : null;
  const base = file ? file.slice(file.lastIndexOf('/') + 1) : '';
  const subject = !file ? null
    : ['songUses', 'songUnread', 'otherUses', 'otherUnread'].includes(key) ? noHexName(base.replace(/\.[^.]*$/, ''))
    : key === 'extraFile' ? noHexName(base)
    : key === 'changedAtDelete' ? (allPaths.includes(file) ? words(file) : null) : null;
  const leftFiles = left.slice().sort((a, b) => allPaths.indexOf(a) - allPaths.indexOf(b))
    .map(p => ({ path: p, words: words(p), size: diffSize.get(p) ?? sizeOf.get(p) ?? null, different: diffSize.has(p) }));
  const wouldDelete = mode === 'check' ? arr(r.wouldDelete) : [];
  return {
    ok: ['removed', 'partly', 'nothing', 'checked', 'heldBack'].includes(outcome), mode, outcome, key, reason, hint, subject, held: !planRefusal,
    title: title ?? (plan ? removeTitleOf(plan) : null), presetName: plan?.preset?.name ?? (typeof presetName === 'string' ? presetName : null),
    fileCount: plan ? n : null, totalBytes: plan ? plan.totalBytes : null,
    presetThere: planRefusal || !plan ? false : mode === 'check' ? wouldDelete[0] === presetPath : r.presetGone !== 'already',
    presetGone: r.presetGone ?? false,
    wouldDelete, wouldDeleteBytes: mode === 'check' ? (Number(r.wouldDeleteBytes) || 0) : 0,
    deleted, uncounted, inFlight, left, leftFrom, leftBytes, leftFiles,
    leftDifferent: diffs.map(d => ({ name: d.name, path: d.path, size: d.size, words: words(d.path) })), absent: arr(r.absent),
    deleteSent, deleteFrames: frames, mustList, stopped: why ?? null, cancelled: r.stepStop?.kind === 'cancel',
    contentVersion: r.contentVersion ?? null, releaseMode: modeOf(out?.released), transcript: saved?.transcript ?? null,
  };
}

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
 * What a listing looks for of one My sounds row: its part (row.part; a row without one is Bass), its settings
 * file and the pool folder and sound files its PC copy names (parseSampleRefs), or { why } when the PC copy
 * cannot be read.
 */
export function listTargetOf(row) {
  const id = row?.id ?? null, presetName = String(row?.presetName ?? ''), part = partOrBass(row?.part);
  const bytes = row?.presetBytes instanceof Uint8Array ? row.presetBytes : row?.presetBytes ? Uint8Array.from(row.presetBytes) : null;
  if (!PRESET_RE.test(presetName) || !bytes?.length) return { id, part, presetName, why: 'the PC copy could not be read' };
  const refs = parseSampleRefs(latin1(bytes));
  const folders = [...new Set(refs.map(r => r.subdirectory))];
  if (!refs.length || folders.length !== 1 || !folders[0]) return { id, part, presetName, why: 'the PC copy names no single sound folder' };
  return { id, part, presetName, poolFolder: folders[0], wavs: refs.map(r => r.fileName), presetCrc: crc16arc(bytes) };
}
/**
 * One row's listing result (SPEC 4.3) from the three listings: 'all' (every file there), 'some' (k of
 * n), 'none' (neither the settings file nor any sound file), 'odd' (there, but the settings file's
 * listed CRC differs from the PC copy's, or its folder has files the PC copy does not name). The
 * listing has no sizes, and gives no CRC for a sound file (0x4040), so names and the settings file's
 * CRC are what is compared. presetList: the listing of the row's own part folder (a Lead sound's
 * settings file is in /Presets/Lead).
 */
export function listResultOf(t, presetList, poolList, folderList) {
  if (t.why) return { id: t.id, presetName: t.presetName, result: null, why: t.why, there: null };
  // P1 check item 6: the settings file is a file in its part's folder, and the sound folder a folder in
  // /SamplePools/User; an entry of the same name of the other kind is not this sound's.
  const preset = presetList.find(x => !x.dir && same(x.name, t.presetName));
  const folderThere = poolList.some(x => x.dir && same(x.name, t.poolFolder));
  const names = folderThere ? (folderList ?? []).filter(x => !x.dir).map(x => x.name) : [];
  const found = t.wavs.filter(w => names.some(n => same(n, w))).length + (preset ? 1 : 0);
  const extra = names.filter(n => !t.wavs.some(w => same(n, w)));
  const crcDiffers = !!preset && preset.crc !== UNVERIFIED_CRC && preset.crc !== t.presetCrc;
  const n = t.wavs.length + 1;
  const result = found === 0 && !extra.length ? 'none' : extra.length || crcDiffers ? 'odd' : found === n ? 'all' : 'some';
  // P4b1: what of the sound is there, so a listing can place a row in a remove form (the sound files by their PC names).
  const there = { preset: !!preset, wavs: t.wavs.filter(w => names.some(x => same(x, w))), extra: extra.slice() };
  return { id: t.id, presetName: t.presetName, poolFolder: t.poolFolder, result, found, of: n, extra: extra.length, crcDiffers, folderThere, there };
}
const stemOf = plan => PRESET_RE.exec(plan.preset.name)?.[1] ?? '';
const stemOfName = n => PRESET_RE.exec(String(n ?? ''))?.[1] ?? '';   // P4b1: a remove marker with no title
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
  : String(label) === `list ${BASS_PRESETS}` ? 'Listing your sounds'
    : String(label).startsWith(`list ${USER_POOLS}/`) ? 'Listing the files of your sounds'
      : String(label).startsWith(`list ${POOLS_ROOT}`) ? 'Listing the sound folders'
        : String(label) === `list ${PRESETS_DIR}` ? 'Listing the parts'
          : PRESET_DIRS.includes(String(label).slice(5)) ? `Listing the ${String(label).slice(PRESETS_DIR.length + 6)} sounds`
          : 'Listing what is on your Orba');
/** A sound's settings file as the Orba lists it (device.js FILE_RE: stock names may hold - or spaces), never a
 * leftover of a transfer ('tmp_', macOS '._'). */
const LISTED_PRESET_RE = /^[\w .()'&!,+-]+_[0-9a-f]{32}\.artipreset$/i;
/** The sound files in one part folder's listing, each name once, sorted. */
export const presetNamesOf = entries => [...new Set((Array.isArray(entries) ? entries : [])
  .filter(e => e && !e.dir && typeof e.name === 'string' && LISTED_PRESET_RE.test(e.name) && !/^(tmp_|\._)/i.test(e.name))
  .map(e => e.name))].sort();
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
 * @param onAssignSent    (presetName, part) => void: a load's assign went out (passed or not). Called while
 *                        the port is still held, so the device journals the part's new sound before control
 *                        and U come back (the engine passes (p, part) => ctx.device.noteSoundLoaded(part, { presetName: p })).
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
  // P4b1 (SS1): the remove-only session, made fresh inside each remove's hold; the keys after the spread, so the
  // options cannot turn the guard off (files.js refuses removeOnly with readOnly or enableLoadSound).
  const removeSession = transport => new FileSession(transport, { ...sessionOptions, removeOnly: true, readOnly: false, enableLoadSound: false, enableGetFileCrc: false });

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
    if ('fileCount' in want && c.fileCount !== want.fileCount) throw fail('the confirmation was for a different number of files');
    usedAt.add(c.at);
  }

  /** planUserPresetInstall, then ALWAYS the template gate (K1) of the plan's part. Throws 'refused: ...' before anything is sent. */
  function planSound(sound) {
    if (!sound || typeof sound !== 'object') throw refuse('there is no sound to send');
    const plan = planUserPresetInstall({ part: sound.part, presetName: sound.presetName, presetBytes: sound.presetBytes, samples: sound.samples });
    const gate = checkPresetAgainstTemplate(plan.preset.bytes, { presetName: plan.preset.name, part: plan.part });
    // Connect names the file after the sound: the stem inside must be the stem of the file name.
    if (gate?.stem !== stemOf(plan)) throw refuse(`the sound inside the preset is "${gate?.stem}", but the file is named for "${stemOf(plan)}"`);
    return plan;
  }

  // ---- progress -------------------------------------------------------------------------------------
  /** Progress for onStep: at most once per PROGRESS_MS, plus at every phase or file change. Never throws. */
  function tracker(onStep, n, total, { countPhases = null } = {}) {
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
      // P4b1 (FLOW 12): with countPhases, only the bytes of those phases move the bar.
      bytes(count) { if (count > 0 && (!Array.isArray(countPhases) || countPhases.includes(phase))) { done += count; emit(false); } },
      end(ok) { if (ok) done = total; phase = 'done'; label = ok ? 'Done' : 'Stopped'; emit(true); },
    };
  }
  /** Step label (install.js / this file) -> { phase, i (file number, null = unchanged), text (plain), guard (Connect check first) }. */
  function describer(files, kind = null) {
    const n = files.length;
    // The listing's own steps (P1 check: its run said "Checking the Orba"): what it reads, in plain words.
    if (kind === 'list') return label => ({ phase: 'check', i: null, guard: false, text: LIST_STEP_TEXT(label) });
    // --- songs --- the song read's two steps, in plain words (reads only, like the listing)
    if (kind === 'song') return label => ({ phase: 'check', i: null, guard: false, text: label === VERSION_STEP ? 'Reading your Orba’s version' : 'Reading your song' });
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
   * P4b1 (1.5): both remove runs' step label -> { phase, i, text, guard }. files: the delete order (the settings file,
   * then the sound files smallest first); i is the file's number in it, and 0 for every step not about one file
   * (never null, so no file is named during the song checks). guard: removeStepGuard (every delete and every
   * read-back before one). mode ('check' | 'remove'): the words are the same in both runs. ownDir: the plan's
   * presetDir, the removed sound's own part folder (REMOVE_STEP_TEXT).
   */
  function removeDescriber(files, mode, ownDir) {
    const n = files.length;
    return label => {
      const l = String(label);
      const guard = removeStepGuard(l);
      let m = /^read back before delete (\S+)$/.exec(l);
      if (m) { const k = files.indexOf(m[1]) + 1; return { phase: 'precheck', i: k, text: `Checking file ${k} of ${n}`, guard }; }
      m = /^delete (\S+)$/.exec(l);
      if (m) { const k = files.indexOf(m[1]) + 1; return { phase: 'delete', i: k, text: `Removing file ${k} of ${n}`, guard }; }
      if (l.startsWith('skipped: ')) return { phase: 'delete', i: 0, text: 'The settings file is not on your Orba. Only sound files are removed.', guard };
      return { phase: 'check', i: 0, text: REMOVE_STEP_TEXT(l, ownDir), guard };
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
  // P4b1 (1.4, checker notes E1, E2): the guards (a Stop, then the Connect check when the describer or the caller's
  // opts.guard asks) throw before fn, kind 'cancel' / 'connect' (never 'refused'), and r.stepStop records the first
  // such stop. fn is called exactly once, inside the step; its own value is returned and its own error rethrown,
  // never wrapped, copied, cached or swallowed. r.deletesBegun / r.lastDeleteName name the file a delete step was
  // about to work on (never proof that a DeleteFile went out: that is the session's DeleteFile count only).
  // The checkers' review of P4b1 (N3, N6): the step's record and its log lines are bookkeeping, never what the step
  // gives back or throws: a log (or a clock) that throws cannot replace fn's own value or error, and a stop is
  // recorded in r.stepStop before its log line.
  const quietLog = text => { try { log(text); } catch { /* a log never decides a step */ } };
  const stepper = (name, r, { describe, progress, isCancelled }) => async (label, fn, opts) => {
    await yieldToUi();                                   // lets the window paint and take a Stop, even at mock latency 0
    if (typeof isCancelled === 'function' && isCancelled()) {
      if (!r.stepStop) r.stepStop = { kind: 'cancel', label };
      quietLog(`${name}: stopped before "${label}": you asked to stop`);
      throw asked('Stopped: you asked to stop.', 'cancel');
    }
    const d = describe(label);
    if (d.guard === true || opts?.guard === true) {
      const c = await connectBlocked();
      // A check that could not run (tasklist failed or timed out) stops the run the same way, but is never
      // called "Connect was opened": Connect may well be closed (the user must not hunt for it).
      if (c != null) {
        const msg = `Stopped: ${connectNotChecked(c) ? CONNECT_STOP.unchecked : CONNECT_STOP.open}.`;
        if (!r.stepStop) r.stepStop = { kind: 'connect', label, message: msg };
        quietLog(`${name}: stopped before "${label}": ${c}`);
        throw asked(msg, 'connect');
      }
    }
    progress.at(d.phase, d.i, d.text);
    if (/^delete /.test(String(label))) { r.deletesBegun = (r.deletesBegun || 0) + 1; r.lastDeleteName = String(label).slice(7); }
    const t0 = now();
    const keep = (ok, e) => {
      try {
        const ms = now() - t0;
        r.steps.push(ok ? { label, ok: true, ms } : { label, ok: false, ms, error: e?.message, kind: e?.kind ?? null });
        log(ok ? `${name}: ${label}: ok (${ms} ms)` : `${name}: ${label}: FAILED: ${e?.message}`);
      } catch { /* bookkeeping only: fn's own settle decides the step */ }
    };
    let value;
    try { value = await fn(); } catch (e) { keep(false, e); throw e; }
    keep(true);
    return value;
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
  async function held(kind, plan, { onStep = () => {}, holdOptions = {}, describeAs = null, runName = null, title = null } = {}, work) {
    const name = runName || `app-${kind}`;
    const t = title ?? plan?.title;
    const latchFor = why => (kind === 'check' ? `Checking the Orba stopped early: ${why}.`
      : kind === 'list' ? `Listing what is on your Orba stopped early: ${why}.`
      : kind === 'verify' ? `Checking ${t} on the Orba stopped early: ${why}.`
      : kind === 'remove' ? `Removing ${t} stopped early: ${why}.`
      : kind === 'install' ? `Sending ${t} stopped early: ${why}.`
      : kind === 'load' ? `Loading ${t} stopped early: ${why}.`
      : kind === 'song' ? `Reading the song on your Orba stopped early: ${why}.`   // --- songs ---
      : `The run on your Orba stopped early: ${why}.`);
    const blocked = await connectBlocked();
    if (blocked != null) throw refuse(`${blocked} Nothing was sent.`);
    const h = await hold(kind === 'verify' ? VERIFY_HOLD_REASON : kind === 'song' ? SONG_HOLD_REASON : HOLD_REASONS[kind], holdOptions);   // song: --- songs ---
    // P4b1: the remove runs number the files in delete order (the settings file first), and only their read-backs move the bar.
    const files = describeAs === 'remove' ? [plan.preset.name, ...plan.wavs.map(w => w.name)] : plan ? [...plan.wavs.map(w => w.name), plan.preset.name] : [];
    const total = kind === 'remove' ? 2 * plan.totalBytes : kind === 'install' ? 2 * plan.totalBytes : kind === 'load' ? plan.totalBytes + plan.preset.size : kind === 'verify' ? plan.totalBytes : 0;
    const progress = tracker(onStep, files.length, total, describeAs === 'remove' ? { countPhases: ['precheck', 'delete'] } : {});
    const tally = { bytes: 0 };
    let res = null, unexpected = null, marked = false, released;
    try {
      if (typeof h?.transport?.request !== 'function' || typeof h?.release !== 'function') throw refuse('the Orba hold gave no transport; nothing was sent');
      if (RUN_KINDS.has(kind)) {
        try { await host.transferState.set({ kind, presetName: plan.preset.name, startedAt: new Date(now()).toISOString(), ...(kind === 'remove' ? { title: cleanTitle(t) } : {}) }); marked = true; }
        catch (e) { throw refuse(`the app could not note that a transfer is starting (${e.message}); nothing was sent`); }
      }
      try {
        res = await work(meter(h.transport, progress, tally), { name, progress, describe: describeAs === 'remove' ? removeDescriber(files, kind === 'remove' ? 'remove' : 'check', plan.presetDir) : describer(files, kind) });
      } catch (e) {
        // Not expected (work catches its own errors): treat it as the worst case. P4b1 (the checkers' review): the
        // result first and the log quiet, so a log that throws cannot leave the latch unset or the release without its stop.
        unexpected = e;
        res = { why: 'the transfer stopped unexpectedly', fileMayBeOpen: true, settleMs: recoveryWaitMs };
        try { log(`${name}: internal error: ${e?.stack || e}`); } catch { /* the stop stands */ }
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

  // ---- P4b1: the remove runs' own settle, why and results -------------------------------------------------------------
  /**
   * 1.9: after every remove result and throw, the first half of recover() only: wait 10 s when a file may be open (also
   * in a session that did not stop) or the Orba said it was busy; then, only for a stopped session with a file open, the
   * one extra Close. Never recover(), its cleanup deletes or a last look: nothing else is sent after a remove.
   */
  async function settleAfterStop(s, name, progress) {
    const c = {};
    if (s.openFile || (s.stopped && s.stopKind === 'watchdog')) {
      progress.at('recover', 0, 'Waiting 10 seconds for the Orba');
      c.waitedMs = recoveryWaitMs;
      await sleep(recoveryWaitMs);
    }
    if (s.openFile && s.stopped) {
      try { c.closeAfterAbort = await s.closeAfterAbort(); }
      catch (e) { c.closeAfterAbortError = e?.message || String(e); }
      log(`${name}: after the stop: ${c.closeAfterAbortError ? `the extra Close failed: ${c.closeAfterAbortError}` : `extra Close ${JSON.stringify(c.closeAfterAbort)}`}`);
    }
    return c;
  }
  /** The refusal keys of a check whose read the Orba answered with an error (SPEC 6.8 item 8). */
  const UNREAD_KEYS = Object.freeze(['guards', 'bassUnread', 'otherUnread', 'songUnread', 'stateUnread']);
  /** 1.9: the latch's why for a remove run, read at the stop (before the settle); null when it did not stop. */
  function whyOf(s, r, { threw, errorKind, error, deleteFrames }) {
    if (r.stepStop?.kind === 'connect') return connectStopWhy(r.stepStop.message);
    if (r.stepStop?.kind === 'cancel') return REMOVE_CANCEL_WHY;
    // SPEC 6.8 item 8: a check whose read gets an error answer (FileNotFound on an Open, say) refuses with that step's
    // key, though the error answer stopped the FileSession (stopKind 'device'). Only that case is no stop: the run did
    // not throw, it refused with one of those five keys, the session stopped on an error answer and nothing more, and
    // no DeleteFile went out. A file open, a lost reply, a busy Orba, a reply that is not one (kind 'protocol'), any
    // other key, or any stop once a DeleteFile went out, is a stop as stopWhy says.
    const readRefusal = !threw && r.refused === true && deleteFrames === 0 && s.stopKind === 'device' && UNREAD_KEYS.includes(r.refusedWhy?.key);
    const w = readRefusal ? hardStopWhy(s) : stopWhy(s);
    if (w) return w;
    if (threw && errorKind === 'connect') return connectStopWhy(error);
    if (threw && errorKind === 'cancel') return REMOVE_CANCEL_WHY;
    if (threw && deleteFrames > 0) return 'the remove stopped part way';
    return null;
  }
  /** A throw of a remove run before anything was sent (begin, the confirmation, Connect, the hold, the transport, the marker). */
  const sentNothing = e => { const x = e instanceof Error ? e : new Error(String(e)); x.sentNothing = true; return x; };
  /** 1.9: a throw after the hold (saveRun, removeOutcomeOf or a log): a result all the same, every array empty. */
  function afterRunOf(mode, p, out, e) {
    const why = out?.why ?? null, frames = Number(out?.deleteFrames) || 0;
    try { log(`${mode === 'check' ? 'remove check' : 'remove'} ${p.plan.preset.name}: after the run: ${e?.message || e}`); } catch { /* the log may be what threw */ }
    return {
      ok: false, mode, outcome: why ? 'stopped' : 'refused', key: 'internal', reason: 'afterRun', hint: null, subject: null, held: true,
      title: p.title, presetName: p.plan.preset.name, fileCount: p.plan.wavs.length + 1, totalBytes: p.plan.totalBytes,
      presetThere: false, presetGone: false, wouldDelete: [], wouldDeleteBytes: 0, deleted: [], uncounted: [], inFlight: null,
      left: [], leftFrom: 'unknown', leftBytes: null, leftFiles: [], leftDifferent: [], absent: [],
      deleteSent: frames > 0, deleteFrames: frames, mustList: mode !== 'check' && (!!why || frames > 0), stopped: why,
      cancelled: false, contentVersion: null, releaseMode: null, transcript: null,
    };
  }
  /**
   * The remove result's one log line: its refusal's text and detail are logged here, never put in the result (T2).
   * The checkers' review of P4b1 (AFTERRUN-DROPS-DELETED): it never throws, so a log that throws cannot turn a result
   * already made into 'afterRun' (only saveRun or removeOutcomeOf throwing does that).
   */
  function logOutcome(res, r) {
    try {
      const why = r?.refusedWhy;
      log(`${res.mode === 'check' ? 'remove check' : 'remove'} ${res.presetName}: ${res.outcome}${res.key ? ` ${res.key}` : ''}${res.reason ? ` (${res.reason})` : ''}${why?.text ? `: ${why.text}` : ''}${why?.detail ? ` ${why.detail}` : ''}${res.stopped ? `; stopped: ${res.stopped}` : ''}`);
    } catch { /* the result stands */ }
  }
  /** 1.9: held's work threw (it is built not to): the worst case, a stop; with no session at all one DeleteFile counts as sent. */
  async function crashedOf(mode, p, s) {
    const why = 'the transfer stopped unexpectedly';
    try {
      const frames = s ? (s.counts.byOp.DeleteFile?.out ?? 0) : 1;
      if (!latch) { latch = mode === 'check' ? `Checking ${p.title} on the Orba stopped early: ${why}.` : `Removing ${p.title} stopped early: ${why}.`; stopInfo = { kind: mode === 'check' ? 'verify' : 'remove', endedAt: now(), fileMayBeOpen: true, reconnected: false }; }
      const saved = s ? await saveRun(mode === 'check' ? 'app-removecheck' : 'app-remove', s, { crashed: true }, why).catch(() => null) : null;
      const res = removeOutcomeOf({ mode, plan: p.plan, title: p.title, crashed: { why, deleteFrames: frames }, saved });
      logOutcome(res, null);
      return res;
    } catch (e) { return afterRunOf(mode, p, { why, deleteFrames: s ? (s.counts?.byOp?.DeleteFile?.out ?? 0) : 1 }, e); }
  }

  /**
   * P4b1 (1.7): the remove plan, made fresh from the PC copy, and ALWAYS the template gate: { plan, title } or
   * { key, reason, detail }. The key is planUserPresetRemove's own (notMine, factory, noPcCopy, notPlain); a gate
   * refusal or a stem that differs is notMine (reason 'gate'). Each refusal is logged; detail never reaches a screen.
   * The checkers' review of P4b1: the plan and the gate get copies of the caller's bytes (the settings file and every
   * sound file; N1, PLAN-BYTES-ALIASED), so a caller that changes its arrays in place later changes nothing the gate
   * passed; and both remove runs call this function itself, never the returned object's planRemove (N2, API-NOT-FROZEN).
   */
  function planRemove(sound) {
    const no = (key, reason, detail = null) => {
      try { log(`plan ${typeof sound?.presetName === 'string' ? sound.presetName : '(no name)'}: ${key} (${reason})${detail ? `: ${detail}` : ''}`); } catch { /* never throws */ }
      return { key, reason, detail };
    };
    if (!sound || typeof sound !== 'object') return no('notMine', 'noSound');
    let plan, gate;
    try {
      // Anything that is not a Uint8Array is copied by planUserPresetRemove itself (Uint8Array.from).
      const own = b => (b instanceof Uint8Array ? Uint8Array.from(b) : b);
      const src = sound.samples;
      const samples = src instanceof Map ? new Map([...src].map(([k, v]) => [k, own(v)]))
        : src && typeof src === 'object' ? Object.fromEntries(Object.entries(src).map(([k, v]) => [k, own(v)])) : src;
      // The sound's part (its record's), when given, must be the settings file's (install.js: notMine otherwise).
      plan = planUserPresetRemove(sound.presetName, own(sound.presetBytes), samples, { part: sound.part ?? null });
    } catch (e) { return no(REMOVE_REFUSALS.includes(e?.key) ? e.key : 'notMine', 'plan', e?.message ?? String(e)); }
    try { gate = checkPresetAgainstTemplate(plan.preset.bytes, { presetName: plan.preset.name, part: plan.part }); }
    catch (e) { return no('notMine', 'gate', `rule ${e?.rule ?? '?'}: ${e?.message}`); }
    if (gate?.stem !== plan.stem) return no('notMine', 'gate', 'stem');
    return { plan, title: removeTitleOf(plan) };
  }

  // --- drumkit --- planDrumKitInstall, then ALWAYS the kit gate. Throws 'refused: ...' before anything is sent.
  function planKit(kit) {
    if (!kit || typeof kit !== 'object') throw refuse('there is no kit to send');
    const plan = planDrumKitInstall({ presetName: kit.presetName, presetBytes: kit.presetBytes, samples: kit.samples, expected: kit.expected ?? null });
    const gate = checkKitAgainstTemplate(plan.preset.bytes, { presetName: plan.preset.name });
    if (gate.pads.length !== plan.wavs.length) throw refuse('the kit check and the install plan see a different number of pads');
    return plan;
  }

  const api = {
    planSound,

    /** P4b1 (1.7): planRemove above (the engine's plan cache calls it here; the remove runs call it directly). */
    planRemove,

    /**
     * P4b1 (1.8): the read-only pre-check of a remove (SPEC 6.7 step 2): removeUserPreset's checks 1-9 with checkOnly,
     * in the read-only look session, under VERIFY_HOLD_REASON and a verify marker. Nothing is written or deleted.
     * consent: { kind: 'removeCheck', presetName, at }. Resolves removeOutcomeOf's result ('checked', 'nothing',
     * 'refused', 'stopped'); throws only before anything was sent (e.sentNothing).
     */
    async checkRemoveOnOrba(sound, consent, { expectedVersion = null, onStep } = {}) {
      try { begin('removeCheck'); } catch (e) { throw sentNothing(e); }
      try {
        let p;
        try {
          p = planRemove(sound);
          if (!p.plan) return removeOutcomeOf({ mode: 'check', planRefusal: p, presetName: sound?.presetName });
          takeConsent(consent, { kind: 'removeCheck', presetName: p.plan.preset.name });
        } catch (e) { throw sentNothing(e); }
        let started = false, s = null, out;
        try {
          out = await held('verify', p.plan, { onStep, describeAs: 'remove', runName: 'app-removecheck', title: p.title }, async (tx, { name, progress, describe }) => {
            started = true;
            s = lookSession(tx);
            const r = { sound: p.title, presetName: p.plan.preset.name, steps: [] };
            const step = stepper(name, r, { describe, progress });
            let error = null, errorKind = null, threw = false;
            try { await removeUserPreset(s, p.plan, { step, r, expectedVersion, checkOnly: true }); }
            catch (e) { threw = true; error = e?.message || String(e); errorKind = e?.kind ?? null; }
            const openAtStop = !!s.openFile;
            const deleteFrames = s.counts.byOp.DeleteFile?.out ?? 0;
            const why = whyOf(s, r, { threw, errorKind, error, deleteFrames });
            const settle = await settleAfterStop(s, name, progress);
            return { session: s, result: r, error, errorKind, why, threw, settle, deleteFrames, fileMayBeOpen: openAtStop || !!s.openFile, settleMs: s.stopKind === 'timeout' || openAtStop || s.openFile ? recoveryWaitMs : 0 };
          });
        } catch (e) {
          if (!started) throw sentNothing(e);
          return await crashedOf('check', p, s);
        }
        try {
          const saved = await saveRun('app-removecheck', out.session, out.result, out.error);
          const res = removeOutcomeOf({ mode: 'check', plan: p.plan, title: p.title, out, saved });
          logOutcome(res, out.result);
          return res;
        } catch (e) { return afterRunOf('check', p, out, e); }
      } finally { busy = false; }
    },

    /**
     * P4b1 (1.9): remove the sound from the Orba (SPEC 6.4): removeUserPreset in one fresh remove-only session, under
     * HOLD_REASONS.remove and a remove marker; every delete and every read-back before one is guarded by the Connect
     * check. consent: { kind: 'remove', presetName, fileCount, at }. stopAfterPreset: first-remove mode (only the
     * settings file goes); holdIfPresetGone: in first-remove mode, a settings file that is not there holds the run back.
     * isCancelled: checked before every step (a stop between files). Resolves removeOutcomeOf's result; throws only
     * before anything was sent (e.sentNothing). After the hold nothing throws. The checkers' review of P4b1
     * (BOOL-OPTS-SILENT): stopAfterPreset and holdIfPresetGone are true or false and isCancelled a function; anything
     * else throws (sentNothing) before begin and the confirmation, never a quiet full remove.
     */
    async removeAndVerify(sound, consent, { expectedVersion = null, stopAfterPreset = false, holdIfPresetGone = false, isCancelled = () => false, onStep } = {}) {
      if (typeof stopAfterPreset !== 'boolean' || typeof holdIfPresetGone !== 'boolean' || typeof isCancelled !== 'function') throw sentNothing(new Error('internal: stopAfterPreset and holdIfPresetGone must be true or false, and isCancelled a function; nothing was sent'));
      try { begin('remove'); } catch (e) { throw sentNothing(e); }
      try {
        let p, fileCount;
        try {
          p = planRemove(sound);
          if (!p.plan) return removeOutcomeOf({ mode: 'remove', planRefusal: p, presetName: sound?.presetName });
          fileCount = p.plan.wavs.length + 1;
          takeConsent(consent, { kind: 'remove', presetName: p.plan.preset.name, fileCount });
        } catch (e) { throw sentNothing(e); }
        let started = false, s = null, out;
        try {
          out = await held('remove', p.plan, { onStep, describeAs: 'remove', runName: 'app-remove', title: p.title }, async (tx, { name, progress, describe }) => {
            started = true;
            s = removeSession(tx);
            const r = { sound: p.title, presetName: p.plan.preset.name, fileCount, steps: [] };
            const step = stepper(name, r, { describe, progress, isCancelled });
            let error = null, errorKind = null, threw = false;
            try { await removeUserPreset(s, p.plan, { step, r, expectedVersion, stopAfterPreset: stopAfterPreset === true, holdIfPresetGone: holdIfPresetGone === true }); }
            catch (e) { threw = true; error = e?.message || String(e); errorKind = e?.kind ?? null; }
            const openAtStop = !!s.openFile;
            const deleteFrames = s.counts.byOp.DeleteFile?.out ?? 0;
            const why = whyOf(s, r, { threw, errorKind, error, deleteFrames });
            const settle = await settleAfterStop(s, name, progress);
            return { session: s, result: r, error, errorKind, why, threw, settle, deleteFrames, fileMayBeOpen: openAtStop || !!s.openFile, settleMs: s.stopKind === 'timeout' || openAtStop || s.openFile ? recoveryWaitMs : 0 };
          });
        } catch (e) {
          if (!started) throw sentNothing(e);
          return await crashedOf('remove', p, s);
        }
        try {
          const saved = await saveRun('app-remove', out.session, out.result, out.error);
          const res = removeOutcomeOf({ mode: 'remove', plan: p.plan, title: p.title, out, saved });
          logOutcome(res, out.result);
          return res;
        } catch (e) { return afterRunOf('remove', p, out, e); }
      } finally { busy = false; }
    },

    /**
     * P4b1 (1.11): list one sound (listOnOrba with one row: the same run, its consent { kind: 'list', at }, its hold
     * reason, no marker, its latch): { ...listing, row, there: { preset, wavs, extra } | null, versionOk }. versionOk:
     * the listing read expectedVersion. Names only, never file bytes; nothing is written. Throws as listOnOrba does.
     * row.part must be 'bass', 'lead' or 'chord' (the sound is looked for in its own part's folder): any other part,
     * or none, is refused before anything is read, never taken as Bass.
     */
    async listSoundOnOrba(row, { consent, expectedVersion = null, onStep } = {}) {
      if (typeof row?.part !== 'string' || !Object.hasOwn(OWN_PARTS, row.part)) throw refuse('the sound to list has no known part (bass, lead or chord); nothing was read');
      const res = await api.listOnOrba([row], { consent, onStep });
      const x = res.rows?.[0] ?? null;
      return { ...res, row: x, there: x?.there ?? null, versionOk: typeof expectedVersion === 'string' && !!expectedVersion && res.version === expectedVersion };
    },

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
     * Load a sound that is on the Orba as its part's sound (§4 R11/R12, F1): every file is read back
     * first and compared byte for byte; then the part's assign and the select go out once (FileSession
     * loadPartPreset), and the part's name is read back (getPartName). Resolves only when the Orba then
     * names this sound. The result's bassBefore, bassAfter and nameMatches keep their names: they mean
     * the part's name (the Bass name for a Bass sound).
     */
    async loadAfterVerify(sound, { consent, expectedVersion = null, onStep = () => {} } = {}) {
      begin('load');
      try {
        const plan = planSound(sound);
        takeConsent(consent, { kind: 'load', presetName: plan.preset.name });
        const stem = stemOf(plan);
        const part = plan.part, word = OWN_PARTS[part].word;
        const out = await held('load', plan, { onStep }, async (tx, { name, progress, describe }) => {
          const s = loadSession(tx);
          const r = { sound: plan.title, part, presetDir: plan.presetDir, presetName: plan.preset.name, poolDir: plan.poolDir, steps: [], loadSent: false };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null;
          try {
            await readVersion(s, step, r, expectedVersion);
            r.battery = await checkBattery(s, step);
            await verifyUserPresetOnOrba(s, plan, { step, r });
            log(`${name}: all ${plan.wavs.length} samples and the preset on the Orba are byte-identical to the PC copy`);
            r.bassBefore = (await step(`${word} sound now`, () => s.getPartName(part))).text;
            // Otherwise a load that did nothing would still read back the right name.
            if (same(r.bassBefore, plan.title) || same(r.bassBefore, stem)) throw new Error(`${plan.title} is already your ${word} sound.`);
            r.crcsBefore = (await step('loaded-preset CRCs before', () => s.getPresetCrcs())).hex;
            r.load = await step(`load ${plan.preset.name} (list, read back, assign 03@${hex4(PART_LOAD[part][1])}, select 03@0022)`, () => s.loadPartPreset(part, plan.preset.name, plan.preset.bytes, { allowLoad: true }));
            r.loadSent = true;
            await sleep(LOAD_SETTLE_MS);
            r.bassAfter = (await step(`${word} sound after`, () => s.getPartName(part))).text;
            r.nameMatches = same(r.bassAfter, plan.title) || same(r.bassAfter, stem);
            r.crcsAfter = (await step('loaded-preset CRCs after', () => s.getPresetCrcs())).hex;
            r.batteryAfter = await step('battery after', () => s.getBattery());
            if (!r.nameMatches) throw new Error(`the Orba reports the ${word} sound as "${r.bassAfter}", not "${plan.title}"`);
            r.pass = true;
          } catch (e) {
            error = e.message || String(e);
            errorKind = e.kind ?? null;
            r.pass = false;
          }
          // The assign may have taken effect even without an answer: count what went out, not what was answered.
          r.assignSent = (s.counts.byOp[ASSIGN_OP[part]]?.out ?? 0) > 0;
          // The device journals the part's new sound now, while the port is still held: once control comes
          // back, U already knows about it (and never undoes an older change in its place).
          if (r.assignSent) {
            try { onAssignSent(plan.preset.name, part); } catch (e) { log(`${name}: onAssignSent: ${e?.message || e}`); }
          }
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; ${r.assignSent ? `load sent${r.loadSent ? '' : ' (not confirmed)'}; ${word} was "${r.bassBefore}", now "${r.bassAfter ?? '(not read)'}"` : 'nothing was loaded'}`);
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
     * the pool folder of each row that is there, then /Presets and each part folder. Each row is checked
     * against its own part's folder (row.part; none is Bass). Names and the listing's CRCs only, never file
     * bytes. rows: [{ id, part, presetName, presetBytes }] (the PC copies). Resolves { ok, version, rows: [{ id,
     * result: 'all'|'some'|'none'|'odd'|null, found, of, ... }], unnamedFolders, complete, mode,
     * presets: { drum, bass, chord, lead } (the sound files in each part folder, complete runs only),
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
            const named = new Set(targets.filter(t => t.poolFolder).map(t => t.poolFolder.toLowerCase()));
            r.unnamedFolders = pools.filter(x => x.dir && !named.has(String(x.name).toLowerCase())).length;
            // The sounds on the Orba, per part, so Load offers what is really there (stock sounds can be removed,
            // and the user's own sounds are not on the stock list). /Presets first: a part folder that is not
            // there is not listed. Bass is the listing above. Names only, never file bytes.
            const partDirs = await step(`list ${PRESETS_DIR}`, () => s.listDirectory(PRESETS_DIR));
            const presets = {}, listed = new Map();
            for (const dir of PRESET_DIRS) {
              const part = dir.slice(PRESETS_DIR.length + 1);
              const entries = dir === BASS_PRESETS ? bass
                : partDirs.some(x => x.dir && same(x.name, part)) ? await step(`list ${dir}`, () => s.listDirectory(dir)) : [];
              listed.set(dir, entries);
              presets[part.toLowerCase()] = presetNamesOf(entries);
            }
            // Each row against its own part's folder: a Lead sound's settings file is in the Lead folder.
            r.rows = targets.map(t => listResultOf(t, listed.get(OWN_PARTS[t.part].dir) ?? [], pools, t.poolFolder ? folders.get(t.poolFolder.toLowerCase()) : null));
            r.presets = presets;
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
        if (facts.complete && res.presets) facts.presets = res.presets;
        if (out.error || out.why) {
          throw failWith(out.error || 'the Orba did not answer after the listing', out.errorKind || (out.error ? null : 'timeout'), { ...facts, complete: false, stopped: out.why, transcript: r.transcript });
        }
        return { ok: true, ...facts, transcript: r.transcript };
      } finally { busy = false; }
    },

    // --- songs ---
    /**
     * Save the Orba's current song (the Songs screen): read /Songs/DefaultSavedSong.artisong, the Orba's own autosave
     * of the song it plays, TWICE in the look session (read-only; files.js lets a plain read-only session open exactly
     * that one reserved name, for reading only), under SONG_HOLD_REASON and no marker, as the listing (it only reads).
     * The content version is read first and only recorded, then /Songs is listed: with no such file it refuses
     * (kind 'nosong', no latch: nothing was opened). The two reads must be byte for byte the same, or it
     * refuses (kind 'differs': the Orba may have been saving the song just then). Nothing is written, deleted,
     * assigned or selected. Resolves { ok, bytes, size, crc16, contentVersion, mode, transcript }; rejects with
     * .details { stopped, contentVersion, mode, transcript }. A read that stopped latches like a stopped listing.
     */
    async readSavedSong({ consent, onStep = () => {} } = {}) {
      begin('song');
      try {
        takeConsent(consent, { kind: 'song' });
        const out = await held('song', null, { onStep }, async (tx, { name, progress, describe }) => {
          const s = lookSession(tx);
          const r = { steps: [], contentVersion: null, size: null, same: null, crc16: null };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null, bytes = null;
          try {
            await readVersion(s, step, r, null, { record: true });
            // Listed first: an Orba with no saved song yet is refused cleanly (an open of a missing file is a device error, which latches).
            const songs = await step(`list ${AUTOSAVE_SONG.dir}`, () => s.listDirectory(AUTOSAVE_SONG.dir));
            r.listed = songs.some(x => !x.dir && String(x.name).toLowerCase() === AUTOSAVE_SONG.name.toLowerCase());
            if (!r.listed) { const e = new Error(`refused: ${AUTOSAVE_SONG.dir}/${AUTOSAVE_SONG.name} is not on the Orba (it has no saved song yet); nothing was read`); e.kind = 'nosong'; throw e; }
            const a = await step(`${SONG_STEP} (1 of 2)`, () => s.readFile(AUTOSAVE_SONG.dir, AUTOSAVE_SONG.name));
            const b = await step(`${SONG_STEP} (2 of 2)`, () => s.readFile(AUTOSAVE_SONG.dir, AUTOSAVE_SONG.name));
            r.size = a.length;
            r.same = a.length === b.length && a.every((x, i) => x === b[i]);
            if (!r.same) { const e = new Error('refused: the two reads of the song were not the same (the Orba may have been saving it); nothing was kept'); e.kind = 'differs'; throw e; }
            r.crc16 = crc16arc(a);
            bytes = a;
            r.pass = true;
          } catch (e) {
            error = e.message || String(e);
            errorKind = e.kind ?? null;
            r.pass = false;
          }
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; version ${r.contentVersion ?? '(not read)'}; ${r.size ?? '-'} bytes${r.same === false ? ', the two reads differ' : ''}`);
          const why = stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null);
          return { session: s, result: r, bytes, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const res = out.result;
        const r = await saveRun('app-song', out.session, res, out.error);
        const mode = modeOf(out.released);
        if (out.error || out.why) {
          throw failWith(out.error || 'the Orba did not answer after the song was read', out.errorKind || (out.error ? null : 'timeout'),
            { stopped: out.why, contentVersion: res.contentVersion ?? null, mode, transcript: r.transcript });
        }
        return { ok: true, bytes: out.bytes, size: res.size, crc16: res.crc16, contentVersion: res.contentVersion ?? null, mode, transcript: r.transcript };
      } finally { busy = false; }
    },
    // --- songs ---
    // --- drumkit ---
    // The user's own drum kits (spec §3.5, rungs D1-D3), on the same latch, consent, Connect check, hold and markers
    // as a Bass sound. kit: { presetName, presetBytes, samples: Map(fileName -> bytes), expected? }. Every run plans
    // the kit again (planDrumKitInstall) and ALWAYS passes the kit gate (drumkit.js checkKitAgainstTemplate).
    planKit,

    /**
     * D1, read only (the look session, under VERIFY_HOLD_REASON and a verify marker): every factory sound the kit
     * plays is listed on the Orba and named in its factory list. consent { kind: 'verify', presetName, at }.
     * Resolves { ok, checked, factoryDirs }; rejects (kind 'refused') with details.missing naming each missing file.
     */
    async checkKitFactory(kit, { consent, expectedVersion = null, onStep = () => {} } = {}) {
      begin('verify');
      try {
        const plan = planKit(kit);
        takeConsent(consent, { kind: 'verify', presetName: plan.preset.name });
        const out = await held('verify', plan, { onStep, runName: 'app-kitcheck' }, async (tx, { name, progress, describe }) => {
          const s = lookSession(tx);
          const r = { sound: plan.title, presetName: plan.preset.name, steps: [] };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null, missingList = null;
          try {
            await readVersion(s, step, r, expectedVersion);
            await checkDrumFactoryOnOrba(s, plan, { step, r });
            r.pass = true;
          } catch (e) { error = e.message || String(e); errorKind = e.kind ?? null; missingList = e.missing ?? null; r.pass = false; }
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; ${r.factoryChecked ?? 0} factory drum sounds checked${missingList?.length ? `; missing: ${missingList.join(', ')}` : ''}`);
          const why = errorKind === 'version' ? hardStopWhy(s) : stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null);
          return { session: s, result: { ...r, missing: missingList || [] }, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const r = await saveRun('app-kitcheck', out.session, out.result, out.error);
        if (out.error || out.why) throw failWith(out.error || 'the Orba did not answer after the check', out.errorKind || (out.error ? null : 'timeout'), { missing: out.result.missing, stopped: out.why, transcript: r.transcript });
        return { ok: true, checked: out.result.factoryChecked, factoryDirs: out.result.factoryDirs, contentVersion: out.result.contentVersion ?? null };
      } finally { busy = false; }
    },

    /** Put the kit on the Orba: each pad's sound in its own folder, the kit last, every file read back. Never loads. */
    async installKit(kit, { consent, resume = false, expectedVersion = null, isCancelled = () => false, onStep = () => {} } = {}) {
      begin('install');
      try {
        const plan = planKit(kit);
        takeConsent(consent, { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes });
        const out = await held('install', plan, { onStep, runName: 'app-kitinstall' }, async (tx, { name, progress, describe }) => {
          const s = writableSession(tx);
          const r = { sound: plan.title, presetDir: plan.presetDir, presetName: plan.preset.name, totalBytes: plan.totalBytes, resume: !!resume, steps: [] };
          const step = stepper(name, r, { describe, progress, isCancelled });
          let error = null, errorKind = null;
          try {
            await readVersion(s, step, r, expectedVersion);
            await checkDrumFactoryOnOrba(s, plan, { step, r });           // D1 again, in this session, before any write
            await installDrumKit(s, plan, { step, r, requireNew: !resume });
          } catch (e) { error = e.message || String(e); errorKind = e.kind ?? null; r.pass = false; }
          if (error && errorKind !== 'version') {
            progress.at('recover', null, 'Tidying up');
            r.cleanup = await recover(s, { sleep, recoveryWaitMs, log, label: name, keep: drumKitKeepList(plan, r) });
          }
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}`);
          const why = errorKind === 'version' ? hardStopWhy(s) : stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null);
          return { session: s, result: r, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const r = await saveRun('app-kitinstall', out.session, out.result, out.error);
        if (out.error || out.why) throw failWith(out.error || 'the Orba did not answer after the files were sent', out.errorKind || (out.error ? null : 'timeout'), { ...r, stopped: out.why, mode: modeOf(out.released) });
        return { ok: true, r, mode: modeOf(out.released), contentVersion: out.result.contentVersion };
      } finally { busy = false; }
    },

    /**
     * Load a kit that is on the Orba as the Drum sound (D2/D3, F1): files.js loadDrumPreset lists and reads back every
     * file of the kit first; then 03@0026 and 03@0022 go out once. drumBefore: the Drum name the Orba showed before
     * (the device reads the name again when the hold ends). consent { kind: 'load', presetName, at }.
     */
    async loadKit(kit, { consent, expectedVersion = null, onStep = () => {}, onAssignSent: kitAssignSent = () => {} } = {}) {
      begin('load');
      try {
        const plan = planKit(kit);
        takeConsent(consent, { kind: 'load', presetName: plan.preset.name });
        const out = await held('load', plan, { onStep, runName: 'app-kitload' }, async (tx, { name, progress, describe }) => {
          const s = loadSession(tx);
          const r = { sound: plan.title, presetName: plan.preset.name, steps: [], loadSent: false };
          const step = stepper(name, r, { describe, progress });
          let error = null, errorKind = null;
          try {
            await readVersion(s, step, r, expectedVersion);
            r.battery = await checkBattery(s, step);
            r.load = await step(`load ${plan.preset.name} (list, read back every file, assign 03@0026, select 03@0022)`, () => s.loadDrumPreset(plan.preset.name, plan.preset.bytes,
              { files: plan.wavs.map(w => ({ dir: w.dir, name: w.name, bytes: w.bytes })), present: plan.factoryRefs.map(f => ({ dir: f.dir, name: f.name })), allowLoad: true }));
            r.loadSent = true;
            await sleep(LOAD_SETTLE_MS);
            r.pass = true;
          } catch (e) { error = e.message || String(e); errorKind = e.kind ?? null; r.pass = false; }
          r.assignSent = (s.counts.byOp.AssignDrumPreset?.out ?? 0) > 0;
          // The device journals the new kit while the port is still held (as onAssignSent does for a Bass load).
          if (r.assignSent) { try { kitAssignSent(plan.preset.name); } catch (e) { log(`${name}: onAssignSent: ${e?.message || e}`); } }
          log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; ${r.assignSent ? `load sent${r.loadSent ? '' : ' (not confirmed)'}` : 'nothing was loaded'}`);
          const why = errorKind === 'version' ? hardStopWhy(s) : stopWhy(s) || (errorKind === 'connect' ? connectStopWhy(error) : null) || (r.assignSent && !r.loadSent ? 'the load got no clear answer' : null);
          return { session: s, result: r, error, errorKind, why, fileMayBeOpen: !!s.openFile, settleMs: s.stopKind === 'timeout' || s.openFile ? recoveryWaitMs : 0 };
        });
        const res = out.result;
        const r = await saveRun('app-kitload', out.session, res, out.error);
        const facts = { presetName: plan.preset.name, title: plan.title, assignSent: res.assignSent, loadSent: res.loadSent, mode: modeOf(out.released) };
        if (out.error || out.why || !res.loadSent) throw failWith(out.error || (out.answeredAfter === false ? 'the Orba did not answer after the load' : 'the load could not be confirmed'), out.errorKind || (out.error ? null : 'timeout'), { ...facts, stopped: out.why, transcript: r.transcript });
        return { ok: true, ...facts, transcript: r.transcript };
      } finally { busy = false; }
    },
    // --- end drumkit ---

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
    get stopInfo() { return stopInfo ? Object.freeze({ ...stopInfo }) : null; },   // P4b1: kind 'remove' too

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
          // P4b1 (1.12): a remove has its own words, with its title (or the stem of its settings file).
          latch = kind === 'verify' ? LEFTOVER_VERIFY : kind === 'load' ? LEFTOVER_LOAD : kind === 'remove' ? leftoverRemoveText(typeof m.title === 'string' && m.title ? m.title : stemOfName(m.presetName)) : LEFTOVER_STOP;
          stopInfo = { kind, endedAt: now(), fileMayBeOpen: true, reconnected: false };
          log(`init: a transfer did not finish: ${JSON.stringify(m)}`);
        }
        initDone = true;
        return latch;
      })();
      return initRun;
    },
  };
  return api;
}
