// Add sound engine: turn an audio file into a Bass user-sample sound the way Artiphon Connect makes
// them (core/soundbuild.js), keep it on this PC (host.sounds), put it on the Orba with the proven
// install code and, on a second separate confirm, load it as the Bass sound (soundtransfer.js, the
// only app module that talks files to the Orba).
//
// Safety:
//  - Every job action is external:false and noKey: only a click or Enter in this window starts it,
//    never the Remote, the pipe, the CLI or a hotkey. Each one asks first with its own confirm, and
//    the consent handed to the transfer is made only from that "yes", for that one call.
//  - The draft (the chosen file, its note and name) and the job (what is being sent or loaded) are
//    kept apart: picking, dropping or clearing a file never touches a job that is running.
//  - Errors from the layers below are technical; plainError() turns them into short plain text with
//    one next step. The raw message goes to the log only.
//  - On a real Orba (or --mock --mock-gates: realOrba) every send, load and check of the user's own
//    sounds needs the pre-flight checklist ("Before you send"), with its `orba` item (B1): the Orba's
//    content version must be the one the last "List what is on my Orba…" saw, and every held session
//    reads it again first (soundtransfer.js). After a load the user keeps it or puts the old Bass
//    back; closing asks while that is undecided. After a stop, recoverySteps() says what to do next.
//    The app never runs a check, a send, a load or a listing by itself.
import stock from '../../core/vendor/stock-library.json' with { type: 'json' };
import { NOTE_NAMES } from '../../core/registers.js';
import { rootOf } from '../../core/scales.js';
import { parseSampleRefs, PRESET_RE } from '../../core/install.js';
import { analyzeSource, buildBassSound, cleanStem, countForF0, f0Range, noteName, MIN_COUNT, MAX_COUNT } from '../../core/soundbuild.js';
import { createSoundTransfer } from '../soundtransfer.js';
import { MOCK_CONTENT_VERSION } from '../../core/mock.js';
import { decodeToMono48k, createPreview, wavSeconds, TOO_LONG } from '../audio.js';
import { carryLoadedCounts, versionOfBytes, migrateRecords } from '../../core/mysounds-migrate.js';

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_PACKED_BYTES = 16 * 1024 * 1024;   // mp3/flac/ogg/m4a: the decoded file is held in memory
export const MAX_WAV_SECONDS = 600;
export const ANALYZE_SECONDS = 60;                  // only the start is analysed (at most 20 s after trimming is used)
export const TOO_BIG = 'This file is too big (over 64 MB).';
export const PAGE = 3;                              // My sounds rows per page until the view sets its own (setPageSize)
export const MIN_BATTERY = 50;
/**
 * F13: Hear it on this PC and Stop hearing are one spot that swaps its press when it is pressed. A press of
 * one this soon after the other ran is the second click of a double click (or a click stream): dropped.
 */
export const HEAR_PAIR_MS = 400;
export const hearPairDrops = (otherAt, now) => Number(now) - Number(otherAt) < HEAR_PAIR_MS;
export const RECOVER_TEXT = 'Waiting 10 seconds for the Orba, then tidying up. Keep it plugged in.';
export const STOP_TEXT = 'Stopping after this file. The Orba finishes the file it is on first.';
export const PARTIAL_TEXT = 'This sound cannot be finished. Make it again under a new name; the unfinished files stay on the Orba but are never played.';
export const LOAD_NO_ANSWER = { text: 'The Orba did not answer after the load.', next: 'Do not switch it off. Wait 10 seconds, then press Check the Orba.' };
/** The My sounds button that sends or checks the chosen row, by row state (the view shows these). */
// P2 check C: one name for the send press everywhere (sendLabel, connectResumeName): "Send … to my Orba".
export const RESUME_LABEL = Object.freeze({ stopped: 'Finish sending…', pc: 'Send it to my Orba…', connect: 'Send it to my Orba…' });
const buttonName = key => RESUME_LABEL[key].replace(/…$/, '');
/** The writing Connect-row button's name as the view shows it (F7, SPEC 4.2): "Send <title> to my Orba". */
export const connectResumeName = title => `Send ${title} to my Orba`;
/** The read-only row check's button (addsound.verify, SPEC 4.2). */
export const verifyLabel = title => `Check ${title} on my Orba…`;
/** SOUND's Send for a sound on this PC only (addsound.resume, SPEC 4.2). */
export const sendLabel = title => `Send ${title} to my Orba…`;
/** Try {t} again… (addsound.tryAgain, SPEC 4.2): the load of a sound that did not work. */
export const tryAgainLabel = title => `Try ${title} again…`;
/** Its confirm's extra line (SPEC 4.2). */
export const TRY_AGAIN_ONLY = 'Only a sound that did not work can be tried again.';
export const tryAgainLine = title => `${title} did not work last time. Load it again only while you are at your Orba. If the Orba keeps restarting, see Help.`;
/** A3: DECIDE hides Keep for a load that did not work, and says this. */
export const KEEP_FAILED_TEXT = 'It did not work, so keeping it is not offered.';
/** The listing's sentence for a sound it found nothing of, with the same version (SPEC 4.3). */
export const notFoundNowText = title => `${title} was not found: it is now On this PC only.`;
/** A load refused because files of the sound are not (all) on the Orba (install.js verifyUserPresetOnOrba). */
const NOT_COMPLETE_RE = /is not on the Orba|install (it|the sound) first|is missing on the Orba/i;
/**
 * P1 check item 4: a Put back refused inside its session (before the assign) for a cause that stays until
 * something else is done: files of the way back are missing on the Orba or differ from the PC copy, or the
 * Orba gave no answer. Only these lock Put back for that load (ll.backRefused). Exported for the tests.
 */
export const backLasting = (err, noAnswer = false) => !!noAnswer || ['timeout', 'watchdog'].includes(err?.kind)
  || NOT_COMPLETE_RE.test(err?.message || '') || /differs from the PC copy/i.test(err?.message || '');
const SOUND_ID_RE = /^[A-Za-z0-9]{1,9}_[0-9a-f]{32}$/;   // <stem>_<preset uuid>, as host.sounds stores them
const STOCK_FILE_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}\.artipreset$/;
const BYTES_PER_S = 9500;                                 // write + read-back speed used for "about how long"

// ---- fixed names and texts ------------------------------------------------------------------------
export const STOCK_BASS_FILE = 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset';
export const STOCK_BASS_NAME = 'Orba 2 Bass';
export const SPACE_LIMIT = 200e6;                          // "limit 200 MB" (MB as mbText counts them)
export const KEEP_WAIT_MS = 3000;                          // Keep is refused this long after the load result
export const REMIND_MS = 45 * 60 * 1000;                   // one spoken reminder while undecided and idle
export const TICK_TEXT = 'First check the four things the app cannot see.';
export const KEEP_WAIT_TEXT = 'Try the sound first. Keep is ready in a moment.';
export const UNPLUG_TICK_TEXT = 'The Orba was unplugged. You are asked about the four things again before the next send or load.';
/**
 * A transfer that ended without control back and with nothing latched: the hold saw an unexpected
 * reply, and neither a replug nor Check the Orba brings control back. A restart of the app does (E, O).
 */
export const RESTART_TEXT = 'Close the app and start it again.';
/**
 * B1: the checklist's `orba` item. It is ok only when the content version is known (orbaSeen), the port
 * layout now is the one the listing saw, and no session since found another version (orbaChanged).
 */
export const ORBA_LABEL = 'Your Orba is the one this app knows';
export const ORBA_TEXT = 'This app has not listed your Orba yet, or your Orba changed (an update or another Orba).';
export const ORBA_NEXT = 'Press List what is on my Orba… first.';
export const ORBA_WHY = `${ORBA_TEXT} ${ORBA_NEXT}`;
/** The listing (SPEC 4.3): the press, its confirm and its RUN words. */
export const LIST_ORBA_LABEL = 'List what is on my Orba…';
export const LIST_CONFIRM = Object.freeze({
  title: 'List what is on your Orba?',
  lines: Object.freeze(['The app only reads: nothing is written or removed.', 'For about 20 seconds your Orba does not take other commands from this app. Keep it plugged in.']),
  confirmLabel: 'List it', cancelLabel: 'Not now',
});
export const LISTING_TITLE = 'Listing what is on your Orba';
export const LISTING_TEXT = 'It only reads. Nothing is written.';
/** "Did not work" (B3): failedWhy in plain words. */
export const FAILED_WHY_TEXT = Object.freeze({ error: 'it gave an error', noAnswer: 'your Orba did not answer', mismatch: 'the Orba named another sound' });
/** F7: the Orba is plugged in, but its first reads got no answer (device status 'error'): only a replug helps. */
export const NO_ANSWER_PLUGGED = 'The Orba did not answer when it was plugged in. Unplug it, then plug it back in.';
const USB_WHY = 'Connect your Orba with USB first.';
/** Why the Orba cannot be used now because of its USB connection: not connected, or connected but not answering. */
export const usbWhy = dv => (dv?.status === 'error' ? NO_ANSWER_PLUGGED : USB_WHY);
/** Help's "After an Orba update" (SPEC 4.7, B1). */
export const UPDATE_HELP_TEXT = 'After an update, or with another Orba, this app first asks you to press List what is on my Orba… before it sends, uses or checks one of your sounds. That list only reads. Then the first load of each size of sound warns you again.';
export const TICK_LABEL = 'All four are true for this session';
export const TICK_STATEMENTS = Object.freeze([
  'No phone or tablet is connected to the Orba by Bluetooth.',
  'The USB cable goes straight into this PC, not through a hub.',
  'This PC is plugged in and will not restart for updates.',
  // Before a send or a load alike (the same four come before both): never a screen only one of them has.
  'I will keep my hands off the cable while the app sends or loads a sound.',
]);
export const PANELS = Object.freeze(['sounds', 'checklist', 'help']);
const PANEL_NAMES = Object.freeze({ sounds: 'My sounds', checklist: 'Before you send', help: 'Help' });
/** A check that read everything but left the Orba read-only: a replug does not bring control back, a restart does (O). */
export const RESTART_CHECK_TEXT = 'Close the app and start it again, then press Check the Orba.';
export const NO_CONTROL_CHECK = Object.freeze({ text: 'The Orba answered, but control did not come back.', next: RESTART_CHECK_TEXT });
/**
 * A read-only check of a sound ("Check <title> on the Orba") or a listing that read everything but left
 * the Orba read-only with nothing latched: Check the Orba is refused then, so the next step is a restart (O).
 */
export const noControlVerify = () => ({ text: 'The Orba answered, but control did not come back.', next: RESTART_TEXT });
export const RECOVERY_TEXT = Object.freeze({
  wait: 'Wait 10 seconds. Keep the Orba plugged in.',
  unplug: 'Unplug the Orba’s USB cable, then plug it back in.',
  check: 'Press Check the Orba.',
  restart: RESTART_CHECK_TEXT,
});
const RECOVERY_WAIT_MS = 10000;
/** The actions a recovery step's next press runs. */
export const NEXT_ID = Object.freeze({ check: 'addsound.check', resume: 'addsound.resume', putBack: 'addsound.putBack', keep: 'addsound.keep', stock: 'addsound.stockNow' });
/** The way back from an undecided load that is on screen now (N): the close question names the same button. */
export const BACK_WAYS = Object.freeze(['putBack', 'stock']);
/** "Go back to the app" (R): the button each way back is, so the focus lands on the one the close question named. */
export const BACK_TARGET = Object.freeze({ stock: 'addsound.stockNow', putBack: 'addsound.putBack' });
/** The one-shot focus target for "Go back to the app": by the way back on screen, else Put back. */
export const focusTargetFor = way => BACK_TARGET[way] || BACK_TARGET.putBack;
/** The one spoken reminder after 45 minutes while a load is undecided: it names the way back on screen (R). */
export function remindText(ll = {}, way = null) {
  const now = `${ll.title} is still your Bass sound.`;
  if (way === 'stock') return `${now} Keep it, or press Use the stock Bass now.`;
  return `${now} Keep it, or put ${ll.bassBefore || 'your old Bass'} back.`;
}
/**
 * The Recycle Bin rule (SPEC 4.2, A10, C5): it is offered only for a sound of this app with no files on an
 * Orba. These are the reasons it is hidden for (said on SOUND's result line).
 */
export const TRASH_ON_ORBA_WHY = 'To move it to the Recycle Bin, it must not be on your Orba.';
export const trashFoundWhy = title => `Your Orba has files of ${title}. Press Check ${title} on my Orba… first.`;
/**
 * SOUND's place sentences of part 1 that are not a row state's own (SPEC 4.2). P3 fixes 2 (F1): a found sound's Main
 * (Enter) is Check {t} on my Orba…, and its sentence names that press.
 */
export const FOUND_TEXT = title => `Found on your Orba. Press Check ${title} on my Orba… to make sure all of it is there.`;
/** Round 3 (N-e): the same while Check cannot run (Main is hidden, its reason on the result line): it names no press. */
export const FOUND_LATER_TEXT = title => `Found on your Orba. When your Orba is ready, Check ${title} on my Orba… makes sure all of it is there.`;
export const NOT_FOUND_TEXT = 'The last list of your Orba did not show it.';
/** The listing's result lines (SPEC 4.3). */
export const LIST_NEW_TEXT = 'This app now knows your Orba. If it was updated, the first load of each size of sound warns you again.';
/** MINE's notice until Main was pressed there once (SPEC 4.1, C4: settings.mineMainSeen). */
export const MINE_NOTICE = 'New: the big button now adds a sound. Press a sound in the list to open it.';
/** A Finish sending whose PC copy cannot be read (T): the way out names the Recycle Bin too. */
export const UNREADABLE_NEXT = 'Make the sound again from its sound file, or move this one to the Recycle Bin in My sounds.';
const VIEW_TITLES = Object.freeze({ now: 'Play', sounds: 'Sounds', mix: 'Mix', looper: 'Looper', capture: 'Note history', scenes: 'Scenes', live: 'Live view', settings: 'Settings', diagnostics: 'Diagnostics' });
/** D7: My sounds is the Sounds view in mode 'mine' (store.ui.soundsMode); the frame is mounted only then. */
export const mineShown = s => s?.ui?.view === 'sounds' && s?.ui?.soundsMode === 'mine';

// ---- small pure helpers (exported for tests) ----------------------------------------------
/** Lowercase letters and digits only: names are compared this way ("Deep Sub" = "DeepSub" = "deepsub"). */
export const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dropDot = t => String(t || '').trim().replace(/\.+$/, '');
export const mbText = bytes => `${Math.max(0.1, (Number(bytes) || 0) / 1e6).toFixed(1)} MB`;
/**
 * The send confirm's "about how long": every byte goes out once and comes back once. bytesPerMs is
 * the rate measured on this Orba (settings.transferRate, out + in per ms), when there is one.
 */
export const minutesFor = (totalBytes, bytesPerMs = null) => {
  const r = Number(bytesPerMs);
  const perS = Number.isFinite(r) && r > 0 ? r * 1000 : BYTES_PER_S;
  return Math.max(1, Math.ceil((2 * (Number(totalBytes) || 0)) / perS / 60));
};
const midiOf = hz => 69 + 12 * Math.log2(hz / 440);
const hzOf = midi => 440 * 2 ** ((midi - 69) / 12);
/** The note the sound is said to be: the detected pitch moved by whole semitones (float32, like the builder). */
export const claimedF0 = (f0, shift = 0) => Math.fround(f0 * 2 ** ((shift | 0) / 12));

/**
 * Technical errors from the layers below -> { text, next }: one short plain sentence and one next
 * step, for the screen, the status line and speech. No spec codes, no hex.
 */
export function plainError(err) {
  const msg = String(err?.message ?? err ?? '');
  const d = err?.details || {};
  const kind = err?.kind || d.kind || '';
  const has = re => re.test(msg);
  const bare = msg.replace(/^refused:\s*/i, '').trim();
  // This engine's own refusals are plain already: '<what>. <next step>.'
  if (err?.own) { const [t, ...rest] = msg.split(/(?<=\.)\s+/); return { text: t, next: rest.join(' ') || 'Try again in a moment.' }; }
  // B1: the session read another content version (or none, or this app knows none yet): refused before any write.
  if (kind === 'version') return { text: ORBA_TEXT, next: ORBA_NEXT };
  // The assign went out, then no clear answer: the name did not come back, or the Orba did not answer after it.
  if (d.assignSent === true && (d.nameMatches !== true || d.answeredAfter === false)) return { ...LOAD_NO_ANSWER };
  if (d.answeredAfter === false) return { text: 'The Orba did not answer after the send.', next: 'Do not switch it off. Wait 10 seconds, then press Check the Orba.' };
  if (has(/PARTIAL/) || d.partialOnOrba) {
    return { text: 'An unfinished copy of this sound is on the Orba from an earlier try.', next: 'Make it again under a new name. The unfinished files stay on the Orba but are never played.' };
  }
  if (has(/is already your Bass sound/i)) return { text: dropDot(bare.split(/(?<=\.)\s/)[0]) + '.', next: 'Nothing was sent.' };
  // The template gate (soundbuild.js checkPresetAgainstTemplate) numbers its rules; its text says "this
  // preset does not match the Bass template" (v1; earlier it named Connect's template, so the rule decides).
  if (Number.isInteger(err?.rule)) return { text: 'This sound did not pass the app’s safety check. Nothing was sent.', next: 'Press Change name or note, then Note lower or Note higher, or choose another file.' };
  // A run stopped by the Connect check before its next write, read-back or load (soundtransfer's stepper):
  // Connect was seen, or the check itself did not work part way (never "was opened" then). Each job says
  // what it was: a load stops before its assign, so nothing was loaded; a check only reads.
  if (has(/^Stopped/i) && has(/Artiphon Connect/i)) {
    const unchecked = has(/could not check whether/i);
    const what = Object.hasOwn(d, 'loadSent') ? 'so nothing was loaded' : Object.hasOwn(d, 'verified') ? 'so the check stopped part way' : 'so the send stopped after the file it was on';
    return { text: `${unchecked ? 'The app could not check whether Artiphon Connect is open' : 'Artiphon Connect was opened'}, ${what}.`,
      next: unchecked ? 'Close Artiphon Connect if it is open, then press Check the Orba.' : 'Close Artiphon Connect, then press Check the Orba.' };
  }
  // The check itself failed before a run: the renderer's wording ('check did not work') or main.js's ('could not check whether').
  if (!has(/Press Check the Orba first/i) && has(/Connect check did not work|could not check whether Artiphon Connect/i)) return { text: 'The app could not check whether Artiphon Connect is open. Nothing was sent.', next: 'Try again in a moment.' };
  // A later run refused by the stop latch: say it is paused, even when Connect caused the stop.
  if (has(/Press Check the Orba first/i)) {
    const next = !has(/Artiphon Connect/i) ? 'Press Check the Orba first.' : has(/could not check whether/i) ? 'Close Artiphon Connect if it is open, then press Check the Orba first.' : 'Close Artiphon Connect, then press Check the Orba first.';
    return { text: 'An earlier send stopped early, so sending and loading are paused.', next };
  }
  if (has(/Artiphon Connect/i)) {
    if (has(/was opened/i)) return { text: 'Artiphon Connect was opened, so the app stopped part way.', next: 'Close Artiphon Connect, then press Check the Orba.' };
    return { text: 'Artiphon Connect is open. Nothing was sent.', next: 'Close it, then try again.' };
  }
  if (has(/you asked to stop/i)) return { text: 'Stopped after the file it was on, as you asked.', next: 'Press Finish sending in My sounds to send the rest.' };
  if (has(/battery/i)) {
    const m = /(\d{1,3})\s?%/.exec(msg);
    return { text: m ? `The Orba battery is at ${m[1]} %. Nothing was sent.` : 'The Orba battery is too low. Nothing was sent.', next: `Charge it to at least ${MIN_BATTERY} %, then try again.` };
  }
  if (has(/unplug/i)) return { text: 'The Orba may still have a file open.', next: 'Unplug the Orba’s USB cable, plug it back in, then press Check the Orba.' };
  // The hold recorded a bad reply, so the Orba stays read-only: a replug does not help, a restart does (O).
  if (has(/control did not come back/i)) return { ...NO_CONTROL_CHECK };
  if (has(/another sound transfer is still running/i)) return { text: 'Another send or load is still running.', next: 'Wait until it finishes, then try again.' };
  if (has(/not set up for sound transfers|has not started up/i)) return { text: 'Sending sounds is not ready in this window yet.', next: 'Restart the app. If it stays, look at Diagnostics.' };
  if (has(/The Orba is busy/i)) return { text: 'The Orba is busy with something else right now. Nothing was sent.', next: 'Wait until it finishes, then try again.' };
  if (has(/closed or reloaded|closed while a sound was being|universal stop|latch|stopped early|until Check the Orba|Check the Orba first/i)) return { text: 'An earlier send stopped early, so sending and loading are paused.', next: 'Press Check the Orba first.' };
  const rest = /wait (\d+) more seconds?/i.exec(msg);
  if (rest || has(/10 s(econds)? after/i)) return { text: 'The Orba needs a short rest after the stop.', next: `Wait ${rest ? plural(Number(rest[1]), 'more second') : '10 seconds'}, then press Check the Orba again.` };
  if (has(/consent|confirm/i)) return { text: 'That confirm is no longer valid. Nothing was sent.', next: 'Press the button again and confirm.' };
  // F4: the cable came out while the run was going (its steps started, or it stopped): never "Nothing was
  // sent", which the "3 of 10 files are on the Orba" after it would contradict.
  if (has(/not connected|no orba/i) && ((Array.isArray(d.steps) && d.steps.length > 0) || !!d.stopped)) {
    return { text: 'The Orba was disconnected part way.', next: 'Check that its USB cable is plugged in. Wait 10 seconds, then press Check the Orba.' };
  }
  if (has(/not connected|no orba|not ready|searching/i)) return { text: 'The Orba is not connected. Nothing was sent.', next: 'Connect it with USB, then try again.' };
  if (['timeout', 'watchdog', 'stopped'].includes(kind) || has(/no reply|time(d)? ?out|watchdog|did not answer|port changed|session stopped/i)) {
    return { text: 'The Orba stopped answering.', next: 'Do not unplug it yet. Wait 10 seconds, then press Check the Orba.' };
  }
  if (has(/read-back differs|differs from the PC copy|different bytes|not part of this sound/i)) return { text: 'A file on the Orba did not match the copy on this PC.', next: 'Nothing was loaded. Make the sound again under a new name.' };
  if (has(/is not on the Orba|install it first|install the sound first|missing on the Orba|missing from/i)) return { text: 'This sound is not complete on the Orba.', next: 'Press Finish sending first.' };
  if (has(/read-only|control is paused|control stays off/i)) return { text: 'Control of the Orba is off right now. Nothing was sent.', next: 'Wait until Control is on again, or press Check the Orba.' };
  if (has(/would need \d+ samples/i)) return { text: 'This note is outside the range this app can make Bass sounds for.', next: 'Press Change name or note, then Note lower or Note higher, or choose another file.' };
  if (has(/outside the range|is silent|too short|No clear note/i)) return { text: bare, next: 'Press Change name or note, then Note lower or Note higher, or choose another file.' };
  if (has(/refused/i) && has(/\b(name|stem|tmp)\b/i)) return { text: 'This name cannot be used.', next: 'Use letters and numbers only, up to 9, and not “tmp”.' };
  if (['device', 'protocol'].includes(kind) || has(/device answered|unexpected reply|OP_FAILED/i)) return { text: 'The Orba did not accept a step of the send.', next: 'Wait 10 seconds, then press Check the Orba.' };
  return { text: 'This could not be finished.', next: 'Try again. If it keeps happening, look at Diagnostics.' };
}

/**
 * An error as the engine log keeps it (K): the log goes into problem reports, so no PC path and no
 * audio file name. A Node error code (ENOENT, EBUSY…) when there is one; else the message, but only
 * when it holds no path (soundstore's own refusals name no folder); else just 'error'.
 */
export function logSafe(e) {
  const msg = String(e?.message ?? e ?? '');
  const code = (typeof e?.code === 'string' && /^E[A-Z0-9]{2,}$/.test(e.code) && e.code) || /\b(E[A-Z0-9]{2,}):/.exec(msg)?.[1];
  if (code) return code;
  const bare = msg.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '').trim();
  return /\\|[A-Za-z]:\/|['"`]\//.test(bare) ? 'error' : bare.slice(0, 200) || 'error';
}

/**
 * Default name: the file name cleaned to a stem, else the first free of Sound1..Sound99.
 * A stem is at most 9 characters. When the cleaned file name is longer and ends in digits, those digits
 * stay at the end (E3): "Studio Brootle Subs-07" gives StudioB07, not StudioBro, so a numbered set of
 * files gets one name each. More than 9 trailing digits keep the last 9.
 */
export function pickDefaultName(fileName, isTaken = () => false, clean = cleanStem) {
  const raw = String(fileName ?? '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const whole = raw.replace(/[^A-Za-z0-9]/g, '');   // cleanStem's letters-and-digits rule, before its cut to 9
  const digits = /\d+$/.exec(whole)?.[0].slice(-9) || '';
  const base = clean(whole.length > 9 && digits ? whole.slice(0, 9 - digits.length) + digits : raw);
  if (base && !isTaken(base)) return base;
  for (let i = 1; i <= 99; i++) { const n = `Sound${i}`; if (!isTaken(n)) return n; }
  return '';
}

export function etaText(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 60000) return 'less than a minute left';
  return `about ${plural(Math.max(1, Math.round(ms / 60000)), 'minute')} left`;
}

/**
 * A transfer step -> what the progress block shows. aria-valuenow moves only in 5 % steps, so a
 * screen reader is not told about every block; valueText reads like "Sound file 9 of 9, 45 percent,
 * about 2 minutes left" (the status line's own words for that file).
 */
export function progressView(p = {}) {
  const total = Number(p.bytesTotal) || 0;
  const fraction = total > 0 ? Math.min(1, Math.max(0, (Number(p.bytesDone) || 0) / total)) : (p.phase === 'done' ? 1 : 0);
  const valueNow = Math.min(100, Math.floor((fraction * 100 + 1e-9) / 5) * 5);
  const n = Number(p.file?.n) || 0, i = Number(p.file?.i) || 0;
  const parts = [];
  // F17: the file named as the status line names it (soundtransfer's describer): "Sound file 5 of 9", the last
  // one "The settings file". A load names no file (its last step is the load itself, not a file).
  if (n > 0 && i > 0 && p.phase !== 'load') {
    const k = Math.min(i, n);
    parts.push(n < 2 ? `File ${k} of ${n}` : k === n ? 'The settings file' : `Sound file ${k} of ${n - 1}`);
  }
  parts.push(`${valueNow} percent`);
  const eta = p.phase === 'done' ? '' : etaText(p.etaMs);
  if (eta) parts.push(eta);
  return {
    phase: p.phase || '', fraction, valueNow, valueText: parts.join(', '), eta,
    file: n > 0 ? { i: Math.min(Math.max(i, 1), n), n } : null,
    label: p.phase === 'recover' ? (!p.label || /^waiting/i.test(p.label) ? RECOVER_TEXT : `${dropDot(p.label)}. Keep it plugged in.`) : String(p.label || ''),
  };
}

/** The status line speaks only on a phase change or a file boundary (about 15 times per send); the end is said by the engine. */
export function announceFor(prev, next) {
  if (!next || next.phase === 'done') return null;
  if (!prev || prev.phase !== next.phase || prev.file?.i !== next.file?.i) return next.label || null;
  return null;
}

/** Files of a stopped install that are on the Orba and verified (read back byte for byte). */
export function filesOnOrba(details) {
  if (!details) return 0;
  const ok = f => !!f && (f.status === 'already there' || (f.status === 'written' && f.readBackEqual === true));
  const wavs = Array.isArray(details.wavs) ? details.wavs.filter(ok).length : 0;
  return wavs + (ok(details.preset) || details.presetAlreadyThere === true ? 1 : 0);
}

/** The Orba's Bass name is this row's sound: by title or by stem, as loadAfterVerify compares (B3). */
export const isBassRow = (row, bassName = '') => {
  const k = norm(bassName);
  return !!k && (k === norm(row?.title) || (!!row?.stem && k === norm(row.stem)));
};
/** A Connect row's record says it was checked on the Orba and nothing since says it is gone (D6). */
export const connectChecked = row => {
  const c = String(row?.checkedAt || '');
  return !!c && !(row?.awayCheckedAt && String(row.awayCheckedAt) > c) && !(row?.removedAt && String(row.removedAt) > c);
};
const failedState = isBass => (isBass ? { key: 'failedbass', text: 'Your Bass sound now, but it did not work' } : { key: 'failed', text: 'Did not work as a Bass sound' });
const later = (a, b) => !!a && (!b || String(a) > String(b));
/**
 * A10 (SPEC 4.2): files of an app row that is "On this PC only" were found by a listing (foundAt), and no
 * later listing or remove found them gone. Saved, so a restart cannot bring the Recycle Bin back.
 */
export const foundOnOrba = row => !!row?.foundAt && later(row.foundAt, row.awayCheckedAt) && later(row.foundAt, row.removedAt);
/**
 * D3 (SPEC 4.2, 5.6): the record says none of the sound is on the Orba: the newer of awayCheckedAt and
 * removedAt is set and later than installedAt and foundAt (each only when set).
 */
export const foundGone = row => {
  const away = [row?.awayCheckedAt, row?.removedAt].filter(Boolean).map(String).sort().at(-1);
  return !!away && later(away, row.installedAt) && later(away, row.foundAt);
};
/** It was never sent: no installedAt, awayCheckedAt, removedAt or foundAt, and lastResult empty or 'not sent' (SPEC 4.2). */
export const neverSent = row => !row?.installedAt && !row?.awayCheckedAt && !row?.removedAt && !row?.foundAt
  && (!row?.lastResult || row.lastResult === 'not sent');
/**
 * Row state in plain text. row: { source 'app'|'connect', title, stem, installedAt, lastResult, failedAt,
 * onOrba (a Connect row checked in this session), checkedAt/awayCheckedAt/removedAt (Connect records),
 * foundAt (a listing found files of it), notFound (session only: the last listing did not show it) }.
 * lastResult (set by this engine): 'sending <ISO>' (the app closed during a send), 'stopped N of M',
 * 'on the Orba', 'not sent', 'not on the Orba' (a listing found nothing of it), 'partial', 'incomplete'
 * (a load or check found files missing on the Orba); 'load failed' (the old test-tone mark) reads as
 * failed. failedAt (B3): the load did not work. -> { key, text } and, for an app row on this PC only
 * whose files were found, found: true (key 'pc'). notfound (session only) keeps the record's key in
 * recordKey (SPEC 4.2: Main is the record's place's).
 */
export function rowState(row, bassName = '') {
  const st = recordState(row, bassName);
  // A10: the last listing of this session did not show it (the version had changed, so the record is kept).
  if (row?.notFound && st.key !== 'pc' && st.key !== 'connect') return { key: 'notfound', text: 'Not found on this Orba', recordKey: st.key };
  return st;
}
function recordState(row, bassName = '') {
  const isBass = isBassRow(row, bassName);
  const lr = String(row?.lastResult || '');
  if (/^partial/.test(lr)) return { key: 'partial', text: PARTIAL_TEXT };
  // A10: a listing that found none of its files makes it On this PC only (a later send brings the mark back).
  const failed = (!!row?.failedAt || /^load failed/.test(lr)) && !foundGone(row);
  if (row?.source === 'connect') {
    if (failed) return failedState(isBass);
    // SPEC 5.6 (P1 check, watch item): only a Connect sound checked on this Orba is On your Orba, or Your
    // Bass now; an unchecked one stays Made in Artiphon Connect (and does not count toward the 200 MB) even
    // while the Orba plays it.
    if (!(row.onOrba || connectChecked(row))) return { key: 'connect', text: 'Made in Artiphon Connect' };
    return isBass ? { key: 'bass', text: 'Your Bass sound now' } : { key: 'onorba', text: 'On your Orba' };
  }
  if (failed) return failedState(isBass);
  const m = /^stopped (\d+) of (\d+)/.exec(lr);
  if (m) return { key: 'stopped', text: `Stopped: ${m[1]} of ${m[2]} files on the Orba` };
  if (/^sending/.test(lr)) return { key: 'stopped', text: 'Stopped: the app closed while sending' };
  if (/^incomplete/.test(lr)) return { key: 'stopped', text: 'Not complete on the Orba' };
  const installed = !!row?.installedAt || /^on the Orba/.test(lr);
  if (installed && isBass) return { key: 'bass', text: 'Your Bass sound now' };
  if (installed) return { key: 'onorba', text: 'On your Orba' };
  if (foundOnOrba(row)) return { key: 'pc', text: 'Found on your Orba', found: true };
  return { key: 'pc', text: 'On this PC only' };
}

/** The load confirm's way back: names are [{ name, ref }] (My sounds rows, loadable library Bass sounds). */
export function goBackLine(before, { mine = [], library = [] } = {}) {
  const b = String(before || '').trim(), k = norm(b);
  const hit = list => (k ? list.find(x => norm(x.name) === k) : null);
  const m = hit(mine);
  if (m) return { kind: 'mine', ref: m.ref, text: `To go back, press Put ${b} back.` };
  const l = hit(library);
  if (l) return { kind: 'library', ref: l.ref, text: `To go back, press Put ${b} back.` };
  return { kind: null, ref: null, text: 'To go back, pick any Bass sound on the Sounds screen.' };
}

/** What kind of way back a stored backRef is: a My sounds or Connect row ('mine'), a library file ('library'). */
export const backKindOf = ref => {
  const r = String(ref || '');
  if (SOUND_ID_RE.test(r) || (r.startsWith('connect:') && PRESET_RE.test(r.slice(8)))) return 'mine';
  if (STOCK_FILE_RE.test(r)) return 'library';
  return null;
};

// ---- v1: space, the pre-flight checklist, the first-time checks, recovery, where am I ------------
const ON_ORBA_KEYS = new Set(['onorba', 'bass', 'stopped', 'partial', 'failed', 'failedbass', 'sending', 'notfound']);
/** Connect rows whose bytes count toward the 200 MB (D6): checked there, the Bass now, or one that did not work there. */
const CONNECT_COUNTED = new Set(['onorba', 'bass', 'failed', 'failedbass', 'notfound']);
const LEDGER_MAX = 5000;
/** An id the space ledger keeps: an app sound id or 'connect:<preset file>'. */
const ledgerId = id => typeof id === 'string' && (SOUND_ID_RE.test(id) || (id.startsWith('connect:') && PRESET_RE.test(id.slice(8))));
/**
 * settings.onOrbaBytes (F, D3): { [row id]: bytes } of every sound of the user's that is on the Orba,
 * fully, stopped part way or partial, and of every Connect sound counted there. ledgerSet / ledgerDrop
 * keep it; a row whose record says nothing of it is on the Orba is dropped. Anything else is dropped.
 */
export function cleanLedger(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  let n = 0;
  for (const [id, b] of Object.entries(v)) {
    const bytes = Number(b);
    if (!ledgerId(id) || !Number.isFinite(bytes) || bytes <= 0 || bytes > 1e9) continue;
    out[id] = bytes;
    if (++n >= LEDGER_MAX) break;
  }
  return out;
}
/**
 * Bytes the user's sounds use on the Orba: the ledger (settings.onOrbaBytes, kept after the Recycle Bin),
 * plus the listed rows not in it (each id once): the app's own rows that are on it, stopped part way
 * or loaded (their full size), and the Connect rows checked there, the Bass now or failed there (D6).
 */
export function spaceUsed(rows = [], { bassName = '', ledger = null } = {}) {
  const led = cleanLedger(ledger);
  let n = 0;
  for (const b of Object.values(led)) n += b;
  const seen = new Set();
  for (const r of rows || []) {
    if (!r) continue;
    if (r.id != null) {
      if (Object.hasOwn(led, r.id) || seen.has(r.id)) continue;
      seen.add(r.id);
    }
    const key = r.stateKey ?? rowState(r, bassName).key;
    if (r.source === 'connect' ? CONNECT_COUNTED.has(key) : ON_ORBA_KEYS.has(key)) n += Number(r.totalBytes) || 0;
  }
  return n;
}

/** Rows whose bytes spaceUsed counts (a resume of one of them adds nothing new). */
export const countedOnOrba = row => {
  if (!row) return false;
  const key = row.stateKey ?? rowState(row).key;
  return row.source === 'connect' ? CONNECT_COUNTED.has(key) : ON_ORBA_KEYS.has(key);
};
/** The kinds of press the checklist knows (SPEC 4.5): verify = Check {t} on my Orba…, list = List what is on my Orba…. */
export const GATE_KINDS = Object.freeze(['send', 'resume', 'load', 'verify', 'list', 'putBack']);
const needs = (...ks) => Object.freeze(Object.fromEntries(GATE_KINDS.map(k => [k, ks.includes(k)])));
/** Which kind of press needs which checklist item (SPEC 4.5). putBack has no `orba` column (B2). */
export const NEEDS_FOR = Object.freeze({
  usb: needs(...GATE_KINDS), control: needs(...GATE_KINDS), connect: needs(...GATE_KINDS), latch: needs(...GATE_KINDS), busy: needs(...GATE_KINDS),
  battery: needs('send', 'resume', 'load'), backup: needs('send', 'resume', 'load'),
  space: needs('send', 'resume'),
  orba: needs('send', 'resume', 'load', 'verify'),
});
export const TICK_NEEDS = needs('send', 'resume', 'load');
/** The `orba` item's detail: "Listed {date}." / "Not listed yet." / "Changed since {date}.". */
const dayOf = at => { const d = at ? new Date(at) : null; return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : ''; };
export function orbaItemOf(seen = null, { layout = null, changed = false } = {}) {
  const known = !!seen && typeof seen.contentVersion === 'string' && !!seen.contentVersion;
  const sameLayout = known && (seen.layout ?? null) === (layout ?? null);
  const ok = known && sameLayout && !changed;
  const day = known ? dayOf(seen.at) : '';
  const detail = !known ? 'Not listed yet.' : ok ? (day ? `Listed ${day}.` : 'Listed.') : day ? `Changed since ${day}.` : 'Changed since it was listed.';
  return { ok, detail };
}
const mbOrZero = b => ((Number(b) || 0) <= 0 ? '0 MB' : mbText(b));
function backupDetail(b) {
  if (!b) return 'No complete backup of your Orba was found on this PC.';
  if (b.simulated) return 'Backup: simulated Orba, not needed';
  const d = b.completedAt ? new Date(b.completedAt) : null;
  const when = d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  return when ? `Backup from ${when}.` : 'A complete backup is on this PC.';
}

/**
 * The pre-flight checklist (F3), from the store state and what the engine knows:
 * env: { looperPhase, scenesBusy, replaying, portChecking, connectOpen (text = open, null = closed),
 * connectCheckedAt, backup ({ id, completedAt, files, bytes, simulated } | null), orba ({ ok, detail }:
 * orbaItemOf; missing = not ok), ticked, spaceUsed (optional), ledger (settings.onOrbaBytes, optional) }.
 * -> { auto: [{ id, label, ok, detail, why, needsFor }], tick: { label, ticked, statements }, spaceUsed,
 *      spaceLimit, backup, allOk(kind, o), whyNot(kind, o) } with kind one of GATE_KINDS (another kind
 *      throws) and o = { except: [item ids this one call does not need] }.
 */
export function preflightItems(s = {}, env = {}) {
  const dv = s?.device || {}, a = s?.addSound || {};
  const ready = dv.status === 'ready';
  const control = ready && dv.mode === 'control';
  const b = dv.state?.battery;
  const side = sidePreflight(env);
  const latch = a.latch?.reason || a.latchStopped || null;
  const open = env.connectOpen || null;
  const backup = env.backup || null;
  const used = Number.isFinite(env.spaceUsed) ? env.spaceUsed : spaceUsed(a.mySounds, { bassName: dv.state?.bassName, ledger: env.ledger });
  const orba = env.orba && typeof env.orba === 'object' ? env.orba : { ok: false, detail: 'Not listed yet.' };
  const ticked = env.ticked != null ? !!env.ticked : !!a.checklist?.tick?.ticked;
  const modeWhy = readOnlyWhy(dv, env);
  const item = (id, label, ok, detail, why) => ({ id, label, ok: !!ok, detail, why: ok ? null : why, needsFor: { ...NEEDS_FOR[id] } });
  const auto = [
    item('usb', 'Orba connected over USB', ready, ready ? 'Connected.' : dv.status === 'error' ? 'Plugged in, but it did not answer.' : 'Not connected.', usbWhy(dv)),
    item('control', 'Control on', control, control ? 'On.' : ready ? `Off: ${dropDot(dv.modeReason) || 'control is paused'}.` : 'Not connected.', ready ? modeWhy : usbWhy(dv)),
    item('battery', `Battery at least ${MIN_BATTERY} %`, b == null || b >= MIN_BATTERY, b == null ? 'Not read yet.' : `Now ${b} %.`, `Charge the Orba to at least ${MIN_BATTERY} % (now ${b} %).`),
    item('connect', 'Artiphon Connect closed', !open, open ? (connectUnchecked(open) ? 'Not checked: the check did not work.' : 'Open. Close it first.') : env.connectCheckedAt ? 'Closed.' : 'Checked before each send.', connectWhy(open)),
    item('latch', 'No stop to check', !latch, latch ? 'A transfer stopped early. Press Check the Orba.' : 'None.', 'An earlier send stopped early. Press Check the Orba first.'),
    item('busy', 'Nothing else is busy', !side, side || 'Nothing else is running.', side),
    item('backup', 'A complete Orba backup on this PC', !!backup, backupDetail(backup), 'There is no complete backup of your Orba on this PC. Help, What is on this PC, says more.'),
    item('space', `Your sounds use ${mbOrZero(used)} of 200 MB on your Orba`, used < SPACE_LIMIT, used < SPACE_LIMIT ? 'There is room for more.' : 'The limit is reached.',
      'Your sounds use 200 MB on your Orba already. No more sounds can be sent.'),
    item('orba', ORBA_LABEL, !!orba.ok, orba.detail || (orba.ok ? 'Listed.' : 'Not listed yet.'), ORBA_WHY),
  ];
  // except: item ids this one call does not need (finishing a row whose bytes are counted: 'space').
  const whyNot = (kind, { except = [] } = {}) => {
    if (!GATE_KINDS.includes(kind)) throw new Error(`the checklist has no kind "${kind}"`);
    for (const it of auto) if (it.needsFor[kind] && !it.ok && !except.includes(it.id)) return it.why;
    if (TICK_NEEDS[kind] && !ticked) return TICK_TEXT;
    return null;
  };
  return {
    auto, tick: { label: TICK_LABEL, ticked, statements: [...TICK_STATEMENTS] }, spaceUsed: used, spaceLimit: SPACE_LIMIT, backup,
    allOk: (kind, o) => !whyNot(kind, o), whyNot,
  };
}

/**
 * What is left to do after a send, load or check stopped early (F5), or null. Non-null while latched,
 * and after the latch clears while the stopped row is unfinished, or an unclear load is undecided. At most 3 steps (the view's fixed 3-line block).
 * The unplug step shows only when no job runs, only after the 10 s, and only when a file may be open
 * and the Orba was not replugged, or the last check got no answer. A check that read everything but
 * left the Orba read-only (lastCheck.result 'noControl') asks for a restart of the app instead (O).
 * state.addSound: latch { reason, endedAt, fileMayBeOpen, reconnected, rowId }, stoppedRun { rowId,
 * kind, title }, lastCheck { at, result, replugged }, job, mySounds, lastLoad, device,
 * backWay (the way back from an undecided load that is on screen, N).
 * -> { steps: [{ text, state: 'done'|'now'|'later' }], next: { id, args } | null }
 */
export function recoverySteps(s = {}, now = Date.now()) {
  const a = s?.addSound || {};
  const latch = a.latch || (a.latchStopped ? { reason: a.latchStopped, endedAt: 0, fileMayBeOpen: false, reconnected: false, rowId: null } : null);
  const run = a.stoppedRun || (latch ? { rowId: latch.rowId ?? null, altId: latch.altId ?? null, kind: latch.kind ?? null } : null);
  const job = a.job || {};
  const busy = !!job.phase && job.phase !== 'idle';
  const final = finalStep(s, run);
  if (!latch && !final) return null;
  if (latch) {
    const waited = now >= (Number(latch.endedAt) || 0) + RECOVERY_WAIT_MS;
    const lc = a.lastCheck;
    const noAnswer = lc?.result === 'noAnswer' && !lc.replugged;
    const noControl = lc?.result === 'noControl';
    const unplug = !busy && waited && !noControl && ((!!latch.fileMayBeOpen && !latch.reconnected) || noAnswer);
    const steps = [];
    if (unplug) steps.push({ text: RECOVERY_TEXT.unplug, state: 'now' });
    else steps.push({ text: RECOVERY_TEXT.wait, state: waited || noControl ? 'done' : 'now' });
    // O: a replug does not bring control back after that check; a restart of the app does.
    if (noControl && !busy) steps.push({ text: RECOVERY_TEXT.restart, state: 'now' });
    else steps.push({ text: RECOVERY_TEXT.check, state: (busy && job.kind === 'check') || (waited && !unplug) ? 'now' : 'later' });
    if (final) steps.push({ text: final.text, state: 'later' });
    return { steps, next: { id: NEXT_ID.check, args: {} } };
  }
  return {
    steps: [{ text: RECOVERY_TEXT.wait, state: 'done' }, { text: RECOVERY_TEXT.check, state: 'done' }, { text: final.text, state: 'now' }],
    next: final.next,
  };
}
/**
 * The last recovery step: what the stopped run left to finish ({ text, next }), or null. A run read
 * from a leftover marker may carry two ids (an app id and the Connect form of the same file name,
 * altId): the one that is a row in My sounds now is used.
 */
function finalStep(s, run) {
  if (!run) return null;
  const a = s?.addSound || {};
  const rowOf = () => { const rows = a.mySounds || []; return rows.find(r => r.id === run.rowId) || (run.altId ? rows.find(r => r.id === run.altId) : null) || null; };
  if (run.kind === 'install' && run.rowId) {
    const row = rowOf();
    if (!row) return null;
    if (row.source === 'app' && row.stateKey === 'stopped') return { text: `Then press Finish sending ${row.title}.`, next: { id: NEXT_ID.resume, args: { id: row.id } } };
    if (row.source === 'connect' && row.stateKey === 'connect') return { text: `Then press ${connectResumeName(row.title)}.`, next: { id: NEXT_ID.resume, args: { id: row.id } } };
    return null;
  }
  if (run.kind === 'load' && run.rowId) {
    const ll = a.lastLoad;
    if (!ll || (ll.id !== run.rowId && (!run.altId || ll.id !== run.altId)) || (ll.decision != null)) return null;
    if (norm(s?.device?.state?.bassName) !== norm(ll.title)) return null;
    // N: the way back that is on screen: the stock Bass when the in-app put back is refused.
    if (a.backWay === 'stock') return { text: `Then press Use the stock Bass now, or keep ${ll.title}.`, next: { id: NEXT_ID.stock, args: {} } };
    if (ll.bassBefore && ll.backKind) return { text: `Then put ${ll.bassBefore} back, or keep ${ll.title}.`, next: { id: NEXT_ID.putBack, args: {} } };
    return { text: `Then keep ${ll.title}, or pick another Bass sound on the Sounds screen.`, next: { id: NEXT_ID.keep, args: {} } };
  }
  return null;
}

/** The My sounds row that has the draft's name: a sound of this app first (P). Exported for the view model (E4). */
export const draftRow = (a, stem) => {
  const k = norm(stem);
  if (!k) return null;
  const rows = a?.mySounds || [];
  return rows.find(r => r.source !== 'connect' && norm(r.title) === k) || rows.find(r => norm(r.title) === k) || null;
};
/** A load of the user's own sound that waits for Keep or Put back, while the Orba reports it. Exported for the view model (E4). */
export const undecidedNow = s => {
  const ll = s?.addSound?.lastLoad;
  return !!ll && ll.decision == null && !!ll.title && norm(s?.device?.state?.bassName) === norm(ll.title);
};
/**
 * "Where am I" (F8): the screen, the step, the sound, its note and sound files, and the next action. Pure.
 * The view's own where line says this while Add sound is shown; this is the fallback, in the same words
 * as the one-step screens: the step ("New sound N of 3") and title follow the sound the draft has made
 * already (P), and each next step names the button that screen shows.
 */
export function describeState(s = {}) {
  const view = s?.ui?.view || 'now';
  const a = s?.addSound || {};
  const j = a.job || {};
  // D7: My sounds is the Sounds view in mode 'mine'.
  const here = mineShown(s);
  const job = jobSentence(j, here);
  if (!here) return [`${VIEW_TITLES[view] || 'This'} screen.`, job].filter(Boolean).join(' ');
  if (job) return `My sounds. ${job}`;
  const d = a.draft || {};
  const parts = ['My sounds.'];
  if (undecidedNow(s)) parts.push(`${a.lastLoad.title} is your Bass now.`);
  else if (!d.phase || d.phase === 'empty') parts.push('New sound 1 of 3, Choose a sound. No file is chosen.');
  else if (d.phase === 'reading') parts.push(`New sound 1 of 3, Choose a sound. Reading ${d.source?.name || 'the file'}.`);
  else if (d.phase === 'error') parts.push(`New sound 1 of 3, Choose a sound. ${dropDot(d.error) || 'This file cannot be used'}.`);
  else {
    const f0 = Number(d.analysis?.f0);
    let note = '', count = null;
    if (f0 > 0) {
      const f = claimedF0(f0, d.shift);
      const midi = Number.isInteger(d.analysis?.rootNote) ? d.analysis.rootNote + (d.shift | 0) : Math.round(midiOf(f));
      note = noteName(midi);
      try { count = countForF0(f); } catch { count = null; }
    }
    const row = draftRow(a, d.nameStem);
    const key = row && row.source !== 'connect' ? row.stateKey : null;
    parts.push(!d.nameStem ? 'New sound 2 of 3, Change name or note.' : key === 'onorba' ? `New sound 3 of 3, Use ${row.title} as your Bass.`
      : key === 'bass' ? `${row.title} is your Bass sound.` : key === 'failed' || key === 'failedbass' ? `${row.title} did not work on your Orba.`
        : key === 'stopped' ? `New sound 2 of 3, Finish sending ${row.title}.` : `New sound 2 of 3, Put ${key === 'pc' ? row.title : d.nameStem} on your Orba.`);
    parts.push(`Sound ${d.nameStem || 'not named yet'}${note ? `, note ${note}` : ''}${Number.isFinite(count) ? `, ${plural(count, 'sound file')}` : ''}.`);
  }
  parts.push(`Next: ${nextAction(s)}`);
  return parts.join(' ');
}
/** A running job in one sentence. Stop (Esc) is on My sounds only; elsewhere it says how to get there (P, D7). */
function jobSentence(j = {}, here = true) {
  const t = j.current?.title || 'the sound';
  const pv = j.progress || {};
  const prog = pv.valueText ? ` ${pv.valueText}.` : '';
  if (j.phase === 'saving') return `Saving ${t} on this PC.`;
  if (j.phase === 'sending') return `Sending ${t} to the Orba.${prog}${j.stopRequested ? ' Stopping after this file.' : here ? ' You can stop after this file.' : ' To stop it, open My sounds and press Esc.'}`;
  if (j.phase === 'loading') return `Loading ${t} on the Orba.${prog} Keep it plugged in.`;
  if (j.phase === 'checking') return j.kind === 'verify' ? `Checking ${t} on the Orba. It only reads.` : 'Checking the Orba. It only reads.';
  if (j.phase === 'listing') return `${LISTING_TITLE}. ${LISTING_TEXT}`;
  return '';
}
function nextAction(s) {
  const a = s?.addSound || {};
  const now = a.recovery?.steps?.find(x => x.state === 'now');
  // While a stop is latched its steps come first. Once the latch is clear, an undecided load (Keep or
  // Put back, before the Orba is switched off) comes before finishing an earlier stopped sound (T).
  if (now && (a.latch || a.latchStopped)) return now.text;
  const ll = a.lastLoad;
  if (undecidedNow(s)) {
    if (a.backWay === 'stock') return `press Keep ${ll.title}, or Use the stock Bass now.`;
    return ll.bassBefore && ll.backKind ? `press Keep ${ll.title}, or Put ${ll.bassBefore} back.` : `press Keep ${ll.title}, or pick another Bass sound on the Sounds screen.`;
  }
  if (now) return now.text;
  const d = a.draft || {};
  if (!d.phase || d.phase === 'empty') return 'Choose a sound.';
  if (d.phase === 'reading') return 'Wait until the file is read.';
  if (d.phase === 'error') return 'Choose another file.';
  if (!d.nameStem) return 'Type a name, then press Done.';
  // P: the draft's name is a My sounds row already (it was sent, or is being finished): its own next step.
  const row = draftRow(a, d.nameStem);
  if (row?.source === 'connect' || row?.stateKey === 'partial') return 'Type another name.';
  if (['bass', 'failed', 'failedbass'].includes(row?.stateKey)) return 'press Add another sound.';
  if (a.checklist?.gated && a.checklist?.tick && !a.checklist.tick.ticked) return `Check the four things, then press ${TICK_LABEL}.`;
  // The one-step screens name the draft's own sound on their big button (it chooses that row itself).
  if (row?.stateKey === 'onorba') return `press Use ${row.title} as my Bass.`;
  if (row?.stateKey === 'stopped') return `press Finish sending ${row.title}.`;
  if (row?.stateKey === 'pc') return `press ${sendLabel(row.title).replace(/…$/, '')}.`;
  return `press Put ${d.nameStem} on my Orba.`;
}

// ---- enabled / why-not predicates (pure: state + env) -------------------------------------
// env: { looperPhase, scenesBusy, replaying, portChecking, takenBy(stem) -> { name, stopped, stateKey } | null,
//        countFor(f0) -> sample count, minCount, maxCount, rangeText,
//        preflight (preflightItems result, only where the checklist is enforced: realOrba, a real Orba or
//        --mock-gates), connectOpen, restartForControl (the read-only mode is the one a transfer ended in,
//        with nothing latched: only a restart of the app brings control back) }
const jobBusy = s => { const p = s?.addSound?.job?.phase; return !!p && p !== 'idle'; };
const BUSY_TEXT = 'Wait until the current job on the Orba finishes.';
const readOnlyWhy = (dv, env = {}) => `Read-only right now: ${dropDot(dv.modeReason) || 'control is paused'}.${env.restartForControl ? ` ${RESTART_TEXT}` : ''}`;

/** What every send, load and resume needs from the Orba and the rest of the app. */
export function devicePreflight(s, env = {}) {
  const a = s?.addSound || {}, dv = s?.device || {};
  if (a.latchStopped) return 'An earlier send stopped early. Press Check the Orba first.';
  if (dv.status !== 'ready') return usbWhy(dv);
  if (dv.mode !== 'control') return readOnlyWhy(dv, env);
  const sideBusy = sidePreflight(env);
  if (sideBusy) return sideBusy;
  const b = dv.state?.battery;
  if (b != null && b < MIN_BATTERY) return `Charge the Orba to at least ${MIN_BATTERY} % (now ${b} %).`;
  return null;
}
/**
 * What a read-only check, a listing and the way back need (Check {t} on my Orba…, List what is on my
 * Orba…, Put back): connected, control on, Artiphon Connect closed, no stop latch, nothing else busy.
 * Never the tick, the backup or space.
 */
export function wayBackPreflight(s, env = {}) {
  const a = s?.addSound || {}, dv = s?.device || {};
  if (a.latchStopped) return 'An earlier send stopped early. Press Check the Orba first.';
  if (dv.status !== 'ready') return usbWhy(dv);
  if (dv.mode !== 'control') return readOnlyWhy(dv, env);
  const sideBusy = sidePreflight(env);
  if (sideBusy) return sideBusy;
  if (env.connectOpen) return connectWhy(env.connectOpen);
  return null;
}
/**
 * The Connect check's answer (connectOpen: the main process's text) when it could not run (tasklist
 * failed): never "Artiphon Connect is open", which would send the user to close a program that may not
 * be running. The checklist item, the way back's reason and ORBAWAIT-connect use these.
 */
export const connectUnchecked = open => /could not check/i.test(String(open || ''));
export const CONNECT_OPEN_WHY = 'Artiphon Connect is open. Close it first.';
// Said on any screen (DECIDE, the status line), so it names no button: only ORBAWAIT-connect has Check again.
export const CONNECT_UNCHECKED_WHY = 'This app could not check whether Artiphon Connect is open. Close Connect if it is open. The app checks again every 10 seconds.';
export const connectWhy = open => (connectUnchecked(open) ? CONNECT_UNCHECKED_WHY : CONNECT_OPEN_WHY);
/** An in-app load still needs the battery (the load session refuses under 50 %). */
export function loadBatteryWhy(s) {
  const b = s?.device?.state?.battery;
  return b != null && b < MIN_BATTERY ? `Charge the Orba to at least ${MIN_BATTERY} % (now ${b} %). Or use the stock Bass now.` : null;
}
/** Other parts of the app that play or press on the Orba right now (the looper, a scene, a replay, the port map check). */
export function sidePreflight(env = {}) {
  if (env.looperPhase && env.looperPhase !== 'idle') return 'The looper is busy with a take. Wait until it stops.';
  if (env.scenesBusy) return 'A scene is being applied. Wait for it to finish.';
  if (env.replaying) return 'A note replay is playing. Stop it first.';
  if (env.portChecking) return 'The port map check is playing test notes. Finish or stop it first.';
  return null;
}
/** The gates for the user's own sounds: the checklist for this kind of press (realOrba only). */
function gateWhy(env = {}, kind, { except = [] } = {}) {
  const pf = env.preflight;
  return pf && typeof pf.whyNot === 'function' ? pf.whyNot(kind, { except }) : null;
}

export function sendBlocker(s, env = {}) {
  const d = s?.addSound?.draft || {};
  if (jobBusy(s)) return BUSY_TEXT;
  if (!d.phase || d.phase === 'empty') return 'Choose a sound first.';
  if (d.phase === 'reading') return 'The sound file is still being read.';
  if (d.phase === 'error') return d.error || 'This file cannot be made into a Bass sound. Choose another file.';
  if (!d.nameStem) return 'Type a name: letters and numbers, up to 9.';
  const t = env.takenBy?.(d.nameStem);
  if (t) {
    if (t.stopped || t.stateKey === 'stopped') return `${t.name} stopped part way. Pick it in My sounds and press ${finishName(t.name)}, or type another name.`;
    // A sound made here that is not on the Orba yet (for example a send that Artiphon Connect refused).
    if (t.stateKey === 'pc') return `${t.name} is in My sounds. Pick it there and press Send ${t.name} to my Orba, or type another name.`;
    return `There is already a Bass sound called ${t.name}. Pick another name.`;
  }
  if (env.countFor && d.analysis?.f0) {
    const c = env.countFor(claimedF0(d.analysis.f0, d.shift));
    if (!(c >= env.minCount && c <= env.maxCount)) return `This note is outside the range this app can make Bass sounds for (${env.rangeText}).`;
  }
  return devicePreflight(s, env) || gateWhy(env, 'send');
}

/** The place a row's record says (a row the last listing did not show keeps its record's place, SPEC 4.2). */
const placeOf = (row, s) => { const st = rowState(row, s?.device?.state?.bassName); return st.recordKey || st.key; };
/** SPEC 4.2: the load refusals of USE and of Try again, apart from the one that tells them apart. */
function loadRefusal(s, env, row, st) {
  if (st === 'pc') return `Put ${row.title} on your Orba first.`;
  if (st === 'stopped') return `${row.title} is not complete on the Orba. Press ${finishName(row.title)} first.`;
  if (st === 'partial') return PARTIAL_TEXT;
  if (st === 'bass' || st === 'failedbass') return `${row.title} is already your Bass sound.`;
  return devicePreflight(s, env) || gateWhy(env, 'load');
}
export function loadBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = placeOf(row, s);
  if (st === 'failed') return `${row.title} did not work on your Orba. Do not load it again.`;
  return loadRefusal(s, env, row, st);
}
/** Hear it on this PC for a saved sound (SOUND's Alt): app sounds only; never while a job runs. */
export function hearRowBlocker(s, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  if (row.source !== 'app') return 'Sounds made in Artiphon Connect are played on the Orba.';
  return null;
}
/**
 * Try {t} again… (SPEC 4.2): loadBlocker with one change: instead of refusing a sound that did not work,
 * it refuses every sound that is not one. Every other refusal and the `load` gates stay.
 */
export function tryAgainBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = placeOf(row, s);
  // failedbass: it is the Bass already (loadRefusal says so).
  if (st !== 'failed' && st !== 'failedbass') return TRY_AGAIN_ONLY;
  return loadRefusal(s, env, row, st);
}

export function resumeBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = placeOf(row, s);
  if (st === 'partial') return PARTIAL_TEXT;
  if (['onorba', 'bass', 'failed', 'failedbass'].includes(st)) return `${row.title} is on your Orba already. Every file was checked.`;
  // F: finishing a sound whose bytes are counted already adds nothing to the 200 MB (env.spaceCounted).
  return devicePreflight(s, env) || gateWhy(env, 'resume', { except: env.spaceCounted?.(row) ? ['space'] : [] });
}

/** Check the Orba (after a stop): only while a stop is latched. */
export function checkBlocker(s, env = {}) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!s?.addSound?.latchStopped) return 'Nothing to check: no send has stopped early.';
  if (s?.device?.status !== 'ready') return usbWhy(s?.device);
  return sidePreflight(env);
}

/**
 * "Check <title> on my Orba" (read-only): a row that should be on the Orba, or one on this PC only whose
 * files a listing found (SPEC 4.2, found); the `verify` gates (B1).
 */
export function verifyBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const rs = rowState(row, s?.device?.state?.bassName), st = rs.recordKey || rs.key;
  if (st === 'pc' && !rs.found) return `Put ${row.title} on your Orba first.`;
  if (st === 'partial') return PARTIAL_TEXT;
  if (st === 'stopped' && row.source !== 'connect') return `${row.title} is not complete on the Orba. Press ${finishName(row.title)} first.`;
  return wayBackPreflight(s, env) || gateWhy(env, 'verify');
}
/** "List what is on my Orba…" (SPEC 4.3): read-only; the `list` gates (never the `orba` item). */
export function listBlocker(s, env = {}) {
  if (jobBusy(s)) return BUSY_TEXT;
  return wayBackPreflight(s, env) || gateWhy(env, 'list');
}

/**
 * The Recycle Bin (SPEC 4.2, A10): only for a sound of this app on this PC only whose record says none of
 * its files are on an Orba (never sent, or found gone), and never while a listing found files of it.
 * Without the PC copy the app could never check, or later remove, the Orba's files.
 */
export function trashBlocker(s, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  if (row.source !== 'app') return 'Sounds made in Artiphon Connect stay in the Artiphon folder. This app does not remove them.';
  const st = rowState(row, s?.device?.state?.bassName);
  if (st.key === 'pc' && st.found) return trashFoundWhy(row.title);
  if (st.key !== 'pc' || !(neverSent(row) || foundGone(row))) return TRASH_ON_ORBA_WHY;
  return null;
}

/** Lower (dir -1), Higher (+1) or back to the detected note (0). */
export function shiftBlocker(draft, dir, env = {}) {
  if (draft?.phase !== 'ready' || !draft.analysis?.f0) return 'Choose a sound first.';
  const shift = draft.shift | 0;
  if (dir === 0) return shift ? null : 'The note is already the detected one.';
  const c = env.countFor?.(claimedF0(draft.analysis.f0, shift + dir));
  if (env.countFor && !(c >= env.minCount && c <= env.maxCount)) {
    return `${dir < 0 ? 'This is the lowest' : 'This is the highest'} note this app can make a Bass sound for (${env.rangeText}).`;
  }
  return null;
}

/** Stop after this file: only while a send runs; it never depends on the device mode (the hold is read-only). */
export const stopEnabled = s => s?.addSound?.job?.phase === 'sending' && !s.addSound.job.stopRequested;

/** What a job that is running is doing, for "... goes on." ('' when idle). */
export function jobGoesOn(job = {}) {
  const t = job.current?.title || 'the sound';
  if (job.phase === 'saving' || job.phase === 'sending') return `Sending ${t} goes on.`;
  if (job.phase === 'loading') return `Loading ${t} goes on.`;
  if (job.phase === 'checking') return job.kind === 'verify' ? `Checking ${t} on the Orba goes on.` : 'Checking the Orba goes on.';
  if (job.phase === 'listing') return 'Listing what is on your Orba goes on.';
  return '';
}

/** Esc while a job runs that Esc cannot stop: it only says what goes on (it never clears or cancels anything). */
export function busyEscText(job = {}) {
  if (job.phase === 'sending') return STOP_TEXT;   // Stop was pressed already (before that, Esc is Stop)
  if (job.phase === 'saving') return 'The sound is being saved on this PC. Then it is sent; Esc stops it after the file it is on.';
  if (job.phase === 'loading') return 'The load cannot be stopped. It finishes in a few seconds. Keep the Orba plugged in.';
  if (job.phase === 'checking') return job.kind === 'verify' ? 'The check cannot be stopped. It only reads.' : 'The check cannot be stopped. It only reads, and finishes in a few seconds.';
  if (job.phase === 'listing') return 'The list cannot be stopped. It only reads, and finishes in about 20 seconds.';
  return '';
}

/**
 * The next step after a send that sent nothing (refused before the Orba was held): the sound is
 * saved and in My sounds now, so the screen's button is "Send <title> to my Orba" (sendLabel, on the send
 * screen and in My sounds alike); the text names that button.
 */
export function sendAgainNext(next, title = '', button = null) {
  const btn = button || (title ? sendLabel(title).replace(/…$/, '') : buttonName('pc'));
  const n = dropDot(next);
  if (!n) return `Press ${btn}.`;
  if (/^Press the button again/i.test(n)) return `Press ${btn} and confirm again.`;
  if (/try again/i.test(n)) { const t = n.replace(/try again( in a moment)?/i, `press ${btn}`); return `${t[0].toUpperCase()}${t.slice(1)}.`; }
  return `${n}. Then press ${btn}.`;
}
/** The button that finishes a stopped row, by its name on screen. */
const finishName = (title, source = 'app') => (source === 'connect' ? connectResumeName(title) : `Finish sending ${title}`);

/** The confirm for Finish sending / Send <title> to my Orba (an app sound or a Connect sound), from the row and its plan. */
/**
 * A sound's files as the confirms count them: "9 sound files and its settings file (0.4 MB)", the same words
 * the run uses ("Sending sound file 2 of 9", then "Sending the settings file"; P1 check).
 */
export const filesText = plan => `${plural(plan.wavs.length, 'sound file')} and its settings file (${mbText(plan.totalBytes)})`;
export function resumeWording(row, plan, bytesPerMs = null) {
  const size = filesText(plan);
  const time = `at most about ${plural(minutesFor(plan.totalBytes, bytesPerMs), 'minute')}`;
  if (row.source === 'connect') {
    return {
      title: `Send ${row.title} to your Orba?`,
      lines: [
        `Every file of ${row.title} on the Orba is read back and checked. Any file that is missing on the Orba is written: in all ${size}, ${time}.`,
        'Nothing is overwritten and nothing is loaded. Keep the Orba plugged in and the app open until it finishes.',
      ],
      confirmLabel: buttonName('connect'),
    };
  }
  const pc = row.stateKey === 'pc';
  return {
    title: pc ? `Put ${row.title} on your Orba?` : `Finish sending ${row.title}?`,
    lines: [
      'Files already on the Orba are checked, not sent again.',
      `In all: ${size}, ${time}.`,
      'Nothing is loaded yet. Keep the Orba plugged in and the app open until it finishes.',
    ],
    confirmLabel: pc ? 'Put it on the Orba' : 'Finish sending',
  };
}

/**
 * The user-sound load confirm. countLoaded: a sound with this many sound files was loaded on this Orba
 * (its content version) before (loadedCountsBy, B1/Q8); when not, the first-load line warns.
 */
export function loadWording(row, { backText = '', count = null, countLoaded = true } = {}) {
  return {
    title: `Use ${row.title} as your Bass sound?`,
    lines: [
      `This loads ${row.title} as your Bass sound. First every file on the Orba is checked against the copy on this PC.`,
      'This cannot be made fully safe. A new sound can make the Orba crash. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it.',
      'Do not unplug the Orba or switch it off while it loads.',
      Number.isInteger(count) && count > 0 && !countLoaded ? `No sound with ${count} sound files has been loaded on this Orba yet.` : '',
      backText,
      'After it loads, try it. Then keep it, or put your old Bass back.',
    ].filter(Boolean),
    confirmLabel: 'Use it as my Bass',
  };
}

// ---- the engine -----------------------------------------------------------------------------
/** A refusal this engine words itself (already plain text). */
const own = text => Object.assign(new Error(text), { own: true });
const latin1 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };
const toU8 = b => (b instanceof Uint8Array ? b : Uint8Array.from(b?.data ?? b ?? []));
const iso = () => new Date().toISOString();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const undecided = ll => !!ll && !!ll.title && ll.decision == null;
/**
 * B3 (SPEC 5.5): what a load of one of the user's sounds records, from its outcome. -> a patch of
 * failedAt / failedWhy / unclearAt / loadedAt / lastBassAt (and a Connect row's checkedAt), or {}.
 * outcome: { ok, assignSent, nameMatches, bassAfter, answeredAfter, noAnswer, unplugged (the Orba went
 * away during the run), isConnect, at }. failedAt only when the assign went out AND an error answer,
 * no answer, or the Orba named another sound; never for a refusal before the assign, and never for an
 * unplug or a close (unclear: unclearAt). A passing load clears all three marks.
 */
export function loadRecord(o = {}) {
  const at = o.at || new Date().toISOString();
  if (o.ok) return { failedAt: null, failedWhy: null, unclearAt: null, loadedAt: at, lastBassAt: at, ...(o.isConnect ? { checkedAt: at } : {}) };
  if (!o.assignSent) return {};
  // P1 check: the Orba named this sound as its Bass after the assign, so it did load. An error after that
  // (control did not come back, a late reply) makes the load unclear, never "did not work".
  if (o.nameMatches === true) return { unclearAt: at, loadedAt: at, lastBassAt: at, ...(o.isConnect ? { checkedAt: at } : {}) };
  if (o.unplugged) return { unclearAt: at };
  const why = o.answeredAfter === false || o.noAnswer ? 'noAnswer' : o.bassAfter != null && o.nameMatches === false ? 'mismatch' : 'error';
  return { failedAt: at, failedWhy: why };
}
/** settings.orbaSeen = { layout, contentVersion, at } (B1), or null. */
export const cleanOrbaSeen = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const cv = typeof v.contentVersion === 'string' && /^[0-9a-f]{40}$/i.test(v.contentVersion.trim()) ? v.contentVersion.trim().toLowerCase() : null;
  if (!cv) return null;
  return { layout: typeof v.layout === 'string' ? v.layout.slice(0, 20) : null, contentVersion: cv, at: typeof v.at === 'string' ? v.at.slice(0, 40) : null };
};
const CONNECT_KEYS = Object.freeze(['checkedAt', 'loadedAt', 'lastBassAt', 'failedAt', 'failedWhy', 'unclearAt', 'awayCheckedAt', 'removedAt']);
/** settings.connectSounds = { [Connect preset file]: { checkedAt, loadedAt, lastBassAt, failedAt, failedWhy, unclearAt, awayCheckedAt, removedAt } } (D6). */
export const cleanConnectSounds = v => {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  let n = 0;
  for (const [k, r] of Object.entries(v)) {
    if (!PRESET_RE.test(k) || !r || typeof r !== 'object' || Array.isArray(r)) continue;
    const rec = {};
    for (const key of CONNECT_KEYS) {
      const x = r[key];
      if (typeof x !== 'string' || !x) continue;
      if (key === 'failedWhy' ? Object.hasOwn(FAILED_WHY_TEXT, x) : x.length <= 40) rec[key] = x;
    }
    if (Object.keys(rec).length) out[k] = rec;
    if (++n >= LEDGER_MAX) break;
  }
  return out;
};
/** settings.loadedCountsBy = { [contentVersion]: { [sound file count]: ISO } } (B1, Q8). */
export const cleanLoadedCountsBy = v => {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [ver, m] of Object.entries(v)) {
    if (!/^[0-9a-f]{40}$/.test(ver) || !m || typeof m !== 'object' || Array.isArray(m)) continue;
    const counts = {};
    for (const [c, at] of Object.entries(m)) if (/^\d{1,3}$/.test(c) && typeof at === 'string' && at) counts[c] = at.slice(0, 40);
    out[ver] = counts;
  }
  return out;
};

export default {
  id: 'addsound',
  async install(ctx) {
    const { store, device, actions, ui, host } = ctx;
    const flags = ctx.flags || {};
    // D9: the checklist and its gates (the `orba` item, the backup, the tick, the 200 MB) are enforced on a
    // real Orba always, and on the simulated Orba only with --mock --mock-gates.
    const realOrba = !flags.mock || !!flags.mockGates;
    const realRun = !flags.mock;
    const settingsApi = ctx.settings && typeof ctx.settings.get === 'function' && typeof ctx.settings.save === 'function' ? ctx.settings : null;
    const persist = realRun && !!settingsApi;   // mock runs (also --mock-gates) keep everything in memory only

    // ---- the engine log (the last 500 lines go into a problem report) and the Orba's mode history ----
    const logLines = [], modeLog = [];
    const log = m => {
      logLines.push(`${iso()} ${m}`);
      if (logLines.length > 500) logLines.shift();
      console.log('[addsound]', m);
    };
    const noteMode = (m, why) => { modeLog.push(`${iso()} ${m}${why ? `: ${why}` : ''}`); if (modeLog.length > 300) modeLog.shift(); };
    noteMode(device?.mode || 'unknown', device?.modeReason || '');
    try { device.on?.('mode', (m, why) => noteMode(m, why)); } catch (e) { log(`mode history: ${e?.message || e}`); }

    // The one transfer for this window (soundtransfer.js holds the device while it works).
    let assignNoted = null;   // the preset whose load the transfer reported (onAssignSent) in this load run
    const transfer = createSoundTransfer({
      // The other engines are asked again at the very moment of the hold: a take, scene, replay or
      // port check may have started while the send was being saved and Connect was checked.
      // holdForFiles takes the port synchronously, so nothing can start in between.
      hold: (r, o) => {
        const busy = sidePreflight(env());
        if (busy) return Promise.reject(own(busy));
        return ctx.device.holdForFiles(r, o);
      },
      host: {
        connectCheck: () => host.connectCheck(),
        saveTranscript: (f, t) => host.data.write('file-transcripts', f, t),
        transferState: host.transferState,
      },
      log: m => log(m),
      // Journal the load while the port is still held, before control (and U) comes back.
      onAssignSent: presetName => {
        assignNoted = presetName;
        try { ctx.device.noteBassLoaded({ presetName }); } catch (e) { log(`noteBassLoaded: ${e?.message || e}`); }
      },
    });
    // A latched stop (also one left by a reload or crash during a send) keeps the device read-only:
    // a file may still be open on the Orba, so nothing else in the app may write to it either.
    const noteStop = () => {
      if (!transfer.stopped) return;
      try { ctx.device.noteTransferStopped?.(); } catch (e) { log(`noteTransferStopped: ${e?.message || e}`); }
    };
    // A run left unfinished by an earlier start (the marker on this PC): which row it was, for recovery.
    let leftover = null;
    let leftoverLoad = null;              // { ids } of a user sound whose load a close or crash cut off (B)
    let ledgerMem = {};                   // F: the space ledger of a mock run (memory only)
    // L: the Bass name the keep-or-put-back rule last acted on, and whether a passing Check read it anew.
    let ruleBass = null, bassFresh = false;
    try { await transfer.init(); } catch (e) { log(`init: ${logSafe(e)}`); }
    if (transfer.stopped) {
      try { leftover = await host.transferState?.get?.(); } catch (e) { log(`marker: ${logSafe(e)}`); }
    }
    noteStop();

    // ---- memory (never on disk): the tick, Connect, the backup, the Orba's changed mark ----
    let memVer = 0;
    let ticked = false;
    let connectState = { open: null, at: null };
    let backupInfo = null;
    let connectScanned = false;
    let pageSize = PAGE;
    let focusTarget = null;
    let goneSeq = 0;                      // disconnects seen after the Orba was ready (an unplug during a load: unclear, B3)
    let lastRun = null;                  // { rowId, kind, title } of the run started last
    let orbaChanged = false;              // B1: a session since the last listing read another content version
    const currentLayout = () => { try { return ctx.device?.t?.ports?.layout ?? null; } catch { return null; } };
    const settingsNow = () => (settingsApi ? settingsApi.get() || {} : {});
    const savedRate = () => { const r = Number(settingsNow().transferRate); return persist && Number.isFinite(r) && r > 0 ? r : null; };
    // B1: settings.orbaSeen { layout, contentVersion, at }, written by a listing. A mock run keeps it in
    // memory, seeded with the simulated Orba's layout and MOCK_CONTENT_VERSION, unless --mock-orba=new
    // (not listed yet) or --mock-orba=changed (another version than the simulated Orba holds).
    const MOCK_OTHER_VERSION = '0123456789abcdef0123456789abcdef01234567';
    // A real run never gets that seed: without saved settings it starts not listed (orbaSeenMem null).
    let orbaSeenMem = null;
    if (!persist && flags.mock) {
      const mo = flags.mockOrba;
      orbaSeenMem = mo === 'new' ? null : cleanOrbaSeen({ layout: currentLayout(), contentVersion: mo === 'changed' ? MOCK_OTHER_VERSION : MOCK_CONTENT_VERSION, at: iso() });
    }
    const saveSetting = (key, v) => { try { settingsApi.save({ [key]: v }); } catch (e) { log(`settings: ${e?.message || e}`); } };
    const readOrbaSeen = () => (persist ? cleanOrbaSeen(settingsNow().orbaSeen) : orbaSeenMem);
    const writeOrbaSeen = v => { const c = cleanOrbaSeen(v); if (persist) saveSetting('orbaSeen', c); else orbaSeenMem = c; memVer++; };
    /** The version every held session must read (B1): null until a listing saw this Orba. */
    const expectedVersion = () => readOrbaSeen()?.contentVersion ?? null;
    const orbaItem = () => orbaItemOf(readOrbaSeen(), { layout: currentLayout(), changed: orbaChanged });
    /** A session read another content version (or none): the `orba` item fails until the next listing. */
    const noteOrbaChanged = () => {
      if (!orbaChanged) log('the Orba content version is not the one this app knows: List what is on my Orba first');
      orbaChanged = true;
      bump();
    };
    // B1, Q8: settings.loadedCountsBy { [contentVersion]: { [sound file count]: ISO } }: the first load of
    // each size of sound on this Orba (its content version) warns.
    let loadedCountsByMem = {};
    const loadedCountsBy = () => (persist ? cleanLoadedCountsBy(settingsNow().loadedCountsBy) : loadedCountsByMem);
    const countLoaded = (version, n) => !!version && !!loadedCountsBy()[version]?.[String(n)];
    const noteLoadedCount = (version, count) => {
      if (!version || !Number.isInteger(count) || count <= 0) return;
      const cur = loadedCountsBy();
      if (cur[version]?.[String(count)]) return;
      const next = cleanLoadedCountsBy({ ...cur, [version]: { ...(cur[version] || {}), [String(count)]: iso() } });
      if (persist) saveSetting('loadedCountsBy', next); else loadedCountsByMem = next;
    };
    // D6: settings.connectSounds { [Connect preset file]: record }: what this app knows of each Connect sound
    // on the Orba (Connect's own folder is never written).
    let connectSoundsMem = {};
    const readConnectSounds = () => (persist ? cleanConnectSounds(settingsNow().connectSounds) : connectSoundsMem);
    const connectRecord = fileName => (fileName ? readConnectSounds()[fileName] || null : null);
    /** Patch one Connect record: a null value removes that key. */
    const writeConnectRecord = (fileName, patch) => {
      if (!PRESET_RE.test(String(fileName || ''))) return;
      const cur = readConnectSounds();
      const rec = { ...(cur[fileName] || {}) };
      for (const [k, v] of Object.entries(patch || {})) { if (v == null) delete rec[k]; else rec[k] = v; }
      const next = cleanConnectSounds({ ...cur, [fileName]: rec });
      if (persist) saveSetting('connectSounds', next); else connectSoundsMem = next;
      memVer++;
    };
    /** A row's own record (B3, D6): an app row's manifest (host.sounds.update), a Connect row's connectSounds entry. */
    const recordFor = async (row, patch) => {
      if (!row || !patch || !Object.keys(patch).length) return;
      if (row.source === 'connect') writeConnectRecord(row.fileName, patch);
      else await update(row.id, patch);
    };
    // F, D3: the bytes the user's sounds use on the Orba, by row id: written by a real run (memory in a
    // mock run). ledgerSet counts a row (its full size); ledgerDrop takes out a row whose record says
    // nothing of it is on the Orba. The Recycle Bin leaves the files on the Orba, so it never drops one.
    const readLedger = () => (persist ? cleanLedger(settingsNow().onOrbaBytes) : ledgerMem);
    const writeLedger = next => {
      const v = cleanLedger(next);
      if (persist) saveSetting('onOrbaBytes', v); else ledgerMem = v;
      bump();
    };
    const ledgerSet = (id, bytes) => {
      const n = Number(bytes);
      if (!ledgerId(id) || !Number.isFinite(n) || n <= 0) return;
      const cur = readLedger();
      if (cur[id] === n) return;
      writeLedger({ ...cur, [id]: n });
    };
    const ledgerDrop = id => {
      const cur = readLedger();
      if (!Object.hasOwn(cur, id)) return;
      const next = { ...cur };
      delete next[id];
      writeLedger(next);
    };
    /** A row whose bytes the space count has already: in the ledger, or listed as on the Orba. */
    const spaceCounted = row => !!row && (Object.hasOwn(readLedger(), row.id) || countedOnOrba(row));

    // ---- store slice -----------------------------------------------------------------------
    // errorKind: what kind of problem error is (H2: the file list never offers a retry for one that a retry
    // cannot fix): 'empty', 'tooBig', 'tooLong', 'notAudio' or 'sound' (the analysis found no usable note).
    const blankDraft = () => ({ phase: 'empty', source: null, analysis: null, shift: 0, name: '', nameStem: '', error: null, errorKind: null });
    const idleJob = () => ({ phase: 'idle', kind: null, progress: null, current: null, stopRequested: false, error: null });
    store.set({ addSound: {
      draft: blankDraft(), job: idleJob(), mySounds: [], selected: null, page: 0, pageSize,
      latchStopped: transfer.stopped || null, lastLoad: null, hearing: false, listError: null,
      checklist: null, latch: null, stoppedRun: null, lastCheck: null, recovery: null, backWay: null,
      // lastList: the last listing of this session ({ at, version, complete, rows, unnamedFolders }).
      lastList: null,
      // The right column's panel changes only on a user press (addsound.panel); set once here.
      panel: 'sounds',
      helpSection: null,
    } });
    const A = () => store.get().addSound;
    const setA = p => store.set({ addSound: { ...A(), ...p } });
    const setDraft = p => setA({ draft: { ...A().draft, ...p } });
    const setJob = p => setA({ job: { ...A().job, ...p } });
    let analysis = null;      // the full analyzeSource result of the draft (holds the samples)
    let draftSeq = 0;

    /** The latch, as the recovery steps need it (transfer.stopInfo + the run that stopped). */
    function syncLatch({ tell = true } = {}) {
      const reason = transfer.stopped || null;
      const prev = A().latch;
      let latch = null, stoppedRun = A().stoppedRun;
      if (reason) {
        let info = null;
        try { info = transfer.stopInfo || null; } catch { info = null; }
        let run = prev ? { rowId: prev.rowId, altId: prev.altId ?? null, kind: prev.kind, title: prev.title } : null;
        if (!prev || prev.reason !== reason) {
          if (lastRun && lastRun.kind !== 'check') run = { ...lastRun, altId: null };
          else if (!run && leftover) run = runOfMarker(leftover);
        }
        run ||= { rowId: null, altId: null, kind: info?.kind ?? null, title: null };
        latch = {
          reason, endedAt: Number(info?.endedAt) || prev?.endedAt || Date.now(),
          fileMayBeOpen: info ? !!info.fileMayBeOpen : (prev?.fileMayBeOpen ?? true), reconnected: !!info?.reconnected,
          rowId: run.rowId ?? null, altId: run.altId ?? null, kind: run.kind ?? null, title: run.title ?? null,
        };
        if ((!prev || prev.reason !== reason) && run.kind !== 'check' && run.rowId) stoppedRun = { rowId: run.rowId, altId: run.altId ?? null, kind: run.kind, title: run.title };
      }
      const patch = {};
      // A new stop (not a check's): an earlier check's answer says nothing about it.
      if (reason && (!prev || prev.reason !== reason) && lastRun?.kind !== 'check' && A().lastCheck) patch.lastCheck = null;
      if (reason !== A().latchStopped) patch.latchStopped = reason;
      if (!same(latch, prev)) patch.latch = latch;
      if (!same(stoppedRun, A().stoppedRun)) patch.stoppedRun = stoppedRun;
      if (Object.keys(patch).length) setA(patch);
      if (tell) noteStop();
      derive();
    }
    // A marker names a preset file. A name that fits both the app's id form and a Connect file keeps both
    // (rowId, altId); finalStep uses the one that is in My sounds (the rows are not listed yet at start).
    const runOfMarker = m => {
      const p = String(m?.presetName || '');
      const stem = p.replace(/\.artipreset$/i, '');
      const appId = SOUND_ID_RE.test(stem) ? stem : null;
      const connectId = PRESET_RE.test(p) ? `connect:${p}` : null;
      const rowId = appId || connectId;
      const altId = appId && connectId ? connectId : null;
      const kind = ['install', 'load', 'verify'].includes(m?.kind) ? m.kind : null;
      return { rowId, altId, kind, title: null };
    };
    // ---- names already in use (the Orba's Bass, My sounds, stock and library Bass sounds) ----
    let libCache = { key: null, names: [], loadable: [], files: new Map() };
    const libraryBass = () => {
      const key = [store.get().library, ctx.allowedFiles?.size];
      if (libCache.key && libCache.key[0] === key[0] && libCache.key[1] === key[1]) return libCache;
      const names = [], loadable = [];
      // files: each library Bass file once, with every name it goes by (J: a name must name one file).
      const files = new Map();
      const fileOf = (ref, ns, canLoad) => {
        if (!ref) return;
        const f = files.get(ref) || { ref, keys: new Set(), canLoad: false };
        for (const n of ns) if (norm(n)) f.keys.add(norm(n));
        f.canLoad ||= !!canLoad;
        files.set(ref, f);
      };
      const lib = ctx.engines.library;
      const list = lib?.list ? lib.list({ part: 'bass' }) : (stock.presets?.bass || []).map(p => ({ name: p.name, fileName: p.filename, canLoad: true }));
      for (const e of list) {
        for (const n of [e.name, e.stockName, e.stem]) if (n) names.push(n);
        if (e.canLoad) loadable.push({ name: e.name, ref: e.fileName }, ...(e.stockName ? [{ name: e.stockName, ref: e.fileName }] : []));
        fileOf(e.fileName, [e.name, e.stockName, e.stem], e.canLoad);
      }
      for (const p of stock.presets?.bass || []) { names.push(p.name); fileOf(p.filename, [p.name], false); }
      libCache = { key, names: names.map(n => ({ name: n, key: norm(n) })), loadable, files };
      return libCache;
    };
    const takenBy = stem => {
      const k = norm(stem);
      if (!k) return null;
      const bn = store.get().device?.state?.bassName;
      if (bn && norm(bn) === k) return { name: bn, stopped: false };
      for (const r of A().mySounds) if (norm(r.title) === k) return { name: r.title, stopped: r.stateKey === 'stopped', stateKey: r.stateKey };
      for (const n of libraryBass().names) if (n.key === k) return { name: n.name, stopped: false };
      return null;
    };
    let rangeCache = null;
    const rangeText = () => {
      if (rangeCache) return rangeCache;
      try {
        const r = f0Range();
        rangeCache = r.minName && r.maxName ? `${r.minName} to ${r.maxName}` : `${noteName(Math.ceil(midiOf(r.min)))} to ${noteName(Math.floor(midiOf(r.max)))}`;
      } catch { rangeCache = 'the low Bass notes'; }
      return rangeCache;
    };
    // The read-only reason a transfer ended in when it finished without control back and nothing was
    // latched (the hold saw an unexpected reply): a replug or a check does not bring control back, a
    // restart of the app does, so every refused press says so. Cleared once control is back (E, O).
    let noControlReason = null;
    const noteNoControl = () => {
      const dv = store.get().device || {};
      if (dv.status === 'ready' && dv.mode !== 'control' && !A()?.latchStopped && !transfer.stopped) noControlReason = dv.modeReason || '';
    };
    const baseEnv = (s = store.get()) => ({
      looperPhase: s.looper?.phase ?? ctx.engines.looper?.state?.phase ?? 'idle',
      scenesBusy: !!ctx.engines.scenes?.isBusy?.(),
      replaying: !!ctx.engines.capture?.isReplaying?.(),
      portChecking: !!actions.isEnabled?.('diag.portCheck.cancel'),   // enabled only while the check is asking
      takenBy, countFor: countForF0, minCount: MIN_COUNT, maxCount: MAX_COUNT, rangeText: rangeText(),
      connectOpen: connectState.open || null,
      restartForControl: noControlReason != null && s.device?.mode !== 'control' && (s.device?.modeReason || '') === noControlReason,
    });
    const preflightNow = (s = store.get(), base = baseEnv(s)) => preflightItems(s, {
      ...base, connectOpen: connectState.open || null, connectCheckedAt: connectState.at,
      // The plain simulated Orba needs no backup (the checklist is information there, not a gate).
      backup: !realOrba ? { id: 'simulated', completedAt: null, files: 0, bytes: 0, simulated: true } : backupInfo,
      orba: orbaItem(), ticked, ledger: readLedger(),
    });
    let memo = { s: null, ver: -1, pf: null };
    const memoFor = s => { if (memo.s !== s || memo.ver !== memVer) memo = { s, ver: memVer, pf: null }; return memo; };
    const preflightOf = (s = store.get()) => { const m = memoFor(s); return (m.pf ||= preflightNow(s)); };
    const env = (s = store.get()) => {
      const base = baseEnv(s);
      if (!realOrba) return base;
      return { ...base, preflight: preflightOf(s), spaceCounted };
    };
    // ---- My sounds ---------------------------------------------------------------------------
    let connectRows = [];                 // Connect-made user Bass sounds that pass the template check
    // A10: the last listing of this session: rows it did not show (the version had changed, so no record
    // changed) and rows it found only part of. Memory only: a restart forgets them.
    let listNotFound = new Set(), listNotComplete = new Set();
    const connectOnOrba = new Set();      // Connect sounds checked on the Orba in this session
    const bassNow = () => store.get().device?.state?.bassName || '';
    // done: the id of a send that has ended but does not show idle yet (runInstall's last list read): its row
    // gets its stored result, as it will once the job shows idle.
    const withState = (r, bn = bassNow(), done = null) => {
      // A Connect row carries its record (D6): checked, failed, last the Bass.
      const row = r.source === 'connect' ? { ...r, ...(connectRecord(r.fileName) || {}), onOrba: connectOnOrba.has(r.fileName) } : r;
      // The send that is running now: its stored mark reads "sending" until it ends.
      const j = A()?.job;
      if (j && j.phase !== 'idle' && j.kind === 'install' && j.current?.id === r.id && r.id !== done) return { ...row, state: 'Sending now', stateKey: 'sending' };
      const marked = listNotFound.has(r.id) ? { ...row, notFound: true } : row;
      const st = rowState(marked, bn);
      // A10: the last listing found only part of it (or other sizes): said for this session only.
      const text = listNotComplete.has(r.id) && !['pc', 'connect', 'notfound'].includes(st.key) ? 'Not complete on your Orba' : st.text;
      return { ...marked, state: text, stateKey: st.key, found: !!st.found, recordKey: st.recordKey || null };
    };
    const rowById = id => (id ? A().mySounds.find(r => r.id === id) || null : null);
    const strOrNull = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
    const appRow = ({ id, manifest: m } = {}) => {
      if (!SOUND_ID_RE.test(String(id || ''))) return null;
      return {
        id, source: 'app', fileName: null, title: String(m?.title || id.split('_')[0]).slice(0, 40),
        stem: String(m?.stem || id.split('_')[0]).slice(0, 40),
        // B3, A10: the load and listing marks (soundstore UPDATE_KEYS).
        failedAt: strOrNull(m?.failedAt, 40), failedWhy: Object.hasOwn(FAILED_WHY_TEXT, m?.failedWhy ?? '') ? m.failedWhy : null,
        unclearAt: strOrNull(m?.unclearAt, 40), lastBassAt: strOrNull(m?.lastBassAt, 40),
        awayCheckedAt: strOrNull(m?.awayCheckedAt, 40), foundAt: strOrNull(m?.foundAt, 40),
        noteName: String(m?.noteName || ''), count: Number(m?.count) || null, totalBytes: Number(m?.totalBytes) || 0,
        createdAt: m?.createdAt || null, installedAt: m?.installedAt || null, loadedAt: m?.loadedAt || null,
        lastResult: typeof m?.lastResult === 'string' ? m.lastResult : null,
        keptAt: strOrNull(m?.keptAt, 40), bassBefore: strOrNull(m?.bassBefore, 60), backRef: strOrNull(m?.backRef, 120),
      };
    };
    const pageOf = (rows, id) => { const i = rows.findIndex(r => r.id === id); return i < 0 ? 0 : Math.floor(i / pageSize); };
    let listSeq = 0, listLoaded = false;
    async function refreshList({ select, done = null } = {}) {
      const my = ++listSeq;
      let app = [], listError = null;
      try { app = (await host.sounds.list()) || []; } catch (e) { log(`list: ${logSafe(e)}`); listError = 'The sounds saved on this PC could not be read.'; }
      if (my !== listSeq) return;
      const rows = [...app.map(appRow).filter(Boolean), ...connectRows].map(r => withState(r, bassNow(), done));
      let selected = select !== undefined ? select : A().selected;
      if (!rows.some(r => r.id === selected)) selected = rows[0]?.id ?? null;
      const keep = select === undefined && rows.some(r => r.id === A().selected);
      const pages = Math.max(1, Math.ceil(rows.length / pageSize));
      const page = keep ? Math.min(A().page, pages - 1) : pageOf(rows, selected);
      setA({ mySounds: rows, selected, page, listError });
      if (!listError) listLoaded = true;
      // F, D3: every sound of the user's that is counted on the Orba (or part of it) is in the ledger, also one
      // left by a close during its send or saved before the ledger existed; a row whose record says none of
      // it is on the Orba any more (foundGone) is taken out. The row being sent now waits for its result.
      for (const r of rows) {
        if (r.stateKey === 'sending') continue;
        if (countedOnOrba(r)) ledgerSet(r.id, r.totalBytes);
        else if (foundGone(r)) ledgerDrop(r.id);
      }
      noteLeftoverUnclear();
      checkStartUndecided();
    }
    /** B3: a load the app was closed in (the leftover marker) is unclear, never failed: unclearAt on its row, once. */
    let leftoverNoted = false;
    function noteLeftoverUnclear() {
      if (leftoverNoted || !leftoverLoad) return;
      const row = A().mySounds.find(r => leftoverLoad.ids.includes(r.id));
      if (!row) return;
      leftoverNoted = true;
      recordFor(row, { unclearAt: iso() }).catch(e => log(`unclear: ${e?.message || e}`));
      log(`start: ${row.title}: the app was closed while it loaded; unclear, not failed`);
    }
    /**
     * B3: lastBassAt, the last time the app knew a sound to be the Bass: on every change of the polled Bass
     * name to or from it (also one made on the Orba's own buttons), and on the first read after a connect.
     */
    const noteLastBass = (names, at = iso()) => {
      for (const r of A().mySounds) {
        if (!names.some(n => n && isBassRow(r, n))) continue;
        recordFor(r, { lastBassAt: at }).catch(e => log(`last bass: ${e?.message || e}`));
      }
    };
    // Row states follow the Orba's Bass name ("Your Bass sound now"); so does an undecided load.
    let lastBass = null;
    let polledBass = null, polledSeq = -1;   // B3: the polled Bass name lastBassAt last saw, and on which connection
    store.subscribe(s => {
      if (noControlReason != null && s.device?.mode === 'control') noControlReason = null;
      const bn = s.device?.state?.bassName ?? null;
      if (s.device?.status === 'ready' && bn && listLoaded && (bn !== polledBass || goneSeq !== polledSeq)) {
        // To the new name, and (on the same connection) from the one before.
        noteLastBass(goneSeq === polledSeq ? [bn, polledBass] : [bn]);
        polledBass = bn;
        polledSeq = goneSeq;
      }
      if (bn !== lastBass) {
        lastBass = bn;
        const rows = A().mySounds;
        const next = rows.map(r => withState(r, bn || ''));
        if (next.some((r, i) => r.state !== rows[i].state)) setA({ mySounds: next });
      }
      settleDecision();
      checkStartUndecided();
    }, ['device']);
    /**
     * F4 (L): the Bass changed away from an undecided new sound (Sounds screen, the Orba's own buttons,
     * a put back whose answer was unclear): decided. The rule looks at each new Bass name once, when it
     * can act on it: no job running, no stop latched, the Orba ready. A change seen meanwhile is not used
     * up; it is settled when the job ends or the latch clears (derive calls this too). A passing Check
     * the Orba read the Orba again, so its name counts as new. A name the rule saw already is not used
     * again: the store gets the device's name up to 30 ms after a load result.
     */
    function settleDecision() {
      const s = store.get();
      const bn = s.device?.state?.bassName || '';
      if (!bn || (bn === ruleBass && !bassFresh)) return;
      if (jobBusy(s) || s.addSound?.latchStopped || transfer.stopped || s.device?.status !== 'ready') return;
      ruleBass = bn;
      bassFresh = false;
      const ll = s.addSound?.lastLoad;
      if (undecided(ll) && norm(bn) !== norm(ll.title)) decide('putBack');
    }

    // Connect-made sounds: user Bass presets in the Artiphon user folder, read (never written) and
    // listed only when the transfer's own plan + template check accepts them.
    const readConnectSound = async (fileName, title) => {
      const pr = await host.readLibraryBytes('bass', fileName);
      if (!pr?.bytes || pr.root !== 'user') throw new Error(`${fileName} is not in the Artiphon user folder`);
      const presetBytes = toU8(pr.bytes);
      const samples = new Map();
      for (const ref of parseSampleRefs(latin1(presetBytes))) {
        const sb = await host.readUserSampleBytes(ref.subdirectory, ref.fileName);
        if (!sb?.bytes) throw new Error(`the sound file ${ref.fileName} is missing on this PC`);
        samples.set(ref.fileName, toU8(sb.bytes));
      }
      return { part: 'bass', presetName: fileName, presetBytes, samples, title };
    };
    const noteOfPreset = presetBytes => {
      const ref = parseSampleRefs(latin1(presetBytes)).find(r => r.sampleIndex === 0);
      const f = Number(ref?.pitch);
      return f > 0 ? noteName(Math.round(midiOf(f))) : '';
    };
    // 5.2 item 8: Connect's folder (read only) is scanned once at start and again on every library change,
    // so a Connect sound is in My sounds without opening it first.
    let connectWanted = true, connectSeen = null;
    async function scanConnect() {
      const lib = store.get().library;
      if (!connectWanted || !lib?.loaded || lib === connectSeen) return;
      connectSeen = lib;
      const out = [];
      for (const p of lib.presets || []) {
        if (p?.part !== 'bass' || p.source !== 'user' || !p.usesSamples || !PRESET_RE.test(String(p.fileName || ''))) continue;
        try {
          const sound = await readConnectSound(p.fileName, p.name);
          const plan = transfer.planSound(sound);
          out.push({
            id: `connect:${p.fileName}`, source: 'connect', fileName: p.fileName, title: String(p.name || plan.title || p.fileName).slice(0, 40),
            stem: PRESET_RE.exec(p.fileName)?.[1] || '',
            noteName: noteOfPreset(sound.presetBytes), count: plan.wavs.length, totalBytes: plan.totalBytes,
            createdAt: null, installedAt: null, loadedAt: null, lastResult: null,
          });
        } catch (e) { log(`not listed: ${p.fileName}: ${logSafe(e)}`); }
      }
      if (store.get().library !== lib) return;   // a newer scan will run
      connectRows = out;
      connectScanned = true;
      memVer++;
      await refreshList();
    }
    store.subscribe(() => { scanConnect().catch(e => log(`connect scan: ${e?.message || e}`)); }, ['library']);

    /** The bytes of a My sounds row, as the transfer wants them. */
    async function readRowSound(row) {
      if (row.source === 'connect') return readConnectSound(row.fileName, row.title);
      const r = await host.sounds.read(row.id);
      if (!r?.presetBytes || !r.presetName) throw new Error('The copy of this sound on this PC could not be read.');
      return {
        part: 'bass', presetName: r.presetName, presetBytes: toU8(r.presetBytes),
        samples: new Map(Object.entries(r.samples || {}).map(([k, v]) => [k, toU8(v)])), title: r.manifest?.title || row.title,
      };
    }

    // ---- --mock --mock-connect=orba|checked only: MockConn1 on the simulated Orba (SPEC 5.1) -------------
    // MockConn1 is the stand-in Connect sound app.js built (main serves it as a Connect sound); here its
    // files are copied onto the simulated Orba, as Artiphon Connect would have put them there. With
    // =checked, this session's in-memory record says it was checked there. Before the first device read.
    if (flags.mock && (flags.mockConnect === 'orba' || flags.mockConnect === 'checked') && ctx.mockConnectSound) {
      try {
        const plan = transfer.planSound(ctx.mockConnectSound);
        const t = ctx.device?.t;
        if (typeof t?.fs?.addFile !== 'function') throw new Error('the simulated Orba has no file store');
        for (const w of plan.wavs) t.fs.addFile(w.dir, w.name, w.bytes);
        t.fs.addFile(plan.preset.dir, plan.preset.name, plan.preset.bytes);
        if (flags.mockConnect === 'checked') writeConnectRecord(plan.preset.name, { checkedAt: iso() });
        log(`simulated Orba: the stand-in Connect sound (${plan.wavs.length} sound files and its settings file) is on it${flags.mockConnect === 'checked' ? ', checked' : ''}`);
      } catch (e) { log(`simulated Orba: the stand-in Connect sound could not be copied in: ${e?.message || e}`); }
    }
    // ---- the draft ---------------------------------------------------------------------------
    const noteText = (an, shift = 0) => {
      if (!an?.f0) return 'not found';
      const f = claimedF0(an.f0, shift);
      const midi = Number.isInteger(an.rootNote) ? an.rootNote + (shift | 0) : Math.round(midiOf(f));
      return `${noteName(midi)} (${f.toFixed(1)} Hz)`;
    };
    let preview = null;
    // F13: when Hear it on this PC and Stop hearing last ran (their one spot swaps between them).
    const hearPair = { hear: -1e9, stop: -1e9 };
    const pairNow = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());
    const stopPreview = () => {
      try { preview?.stop(); } catch (e) { log(`preview stop: ${e?.message || e}`); }
      if (A().hearing) setA({ hearing: false });
    };
    const clearFinishedJob = () => { const j = A().job; if (j.phase === 'idle' && (j.progress || j.error)) setA({ job: idleJob() }); };

    async function useBytes({ name, size, bytes } = {}) {
      const my = ++draftSeq;
      const fileName = String(name || 'Sound').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
      const u8 = bytes instanceof Uint8Array ? bytes : bytes ? new Uint8Array(bytes) : null;
      const refuse = (text, kind) => { setDraft({ ...blankDraft(), phase: 'error', source: { name: fileName, size: u8?.length || size || 0, seconds: null, channels: null }, error: text, errorKind: kind }); ui.status(text, 'warn'); };
      stopPreview();
      clearFinishedJob();
      analysis = null;
      if (!u8?.length) return refuse('This file is empty.', 'empty');
      if (u8.length > MAX_FILE_BYTES || Number(size) > MAX_FILE_BYTES) return refuse(TOO_BIG, 'tooBig');
      const wavS = wavSeconds(u8);
      if (wavS != null && wavS > MAX_WAV_SECONDS) return refuse(TOO_LONG, 'tooLong');
      if (wavS == null && u8.length > MAX_PACKED_BYTES) return refuse('This file is too big to read here (over 16 MB). Use a WAV file, or cut it shorter first.', 'tooBig');
      setDraft({ ...blankDraft(), phase: 'reading', source: { name: fileName, size: u8.length, seconds: null, channels: null } });
      ui.status(`Reading ${fileName}…`);
      let dec, an;
      try {
        dec = await decodeToMono48k(u8);
        // Only the start is analysed: at most 20 s after trimming is used, and a long recording would
        // hold the window (and its memory) for seconds.
        const head = ANALYZE_SECONDS * 48000;
        an = analyzeSource(dec.mono.length > head ? dec.mono.subarray(0, head) : dec.mono);
      } catch (e) {
        if (my !== draftSeq) return;
        log(`read the chosen file: ${e?.message || e}`);   // no file name: the log goes into problem reports
        const m = e?.message || '';
        return m === TOO_LONG ? refuse(m, 'tooLong') : refuse(/could not be read/.test(m) ? m : 'This file could not be read as audio.', 'notAudio');
      }
      if (my !== draftSeq) return;
      analysis = an;
      const problems = Array.isArray(an.problems) ? an.problems.map(String) : [];
      const nm = pickDefaultName(fileName, n => !!takenBy(n));
      setDraft({
        phase: problems.length ? 'error' : 'ready',
        source: { name: fileName, size: u8.length, seconds: dec.seconds, channels: dec.channels },
        analysis: { noteName: an.noteName || '', f0: an.f0 ?? null, rootNote: an.rootNote ?? null, count: an.count ?? null, seconds: an.seconds ?? null, cappedFrom: an.cappedFrom ?? null, problems },
        shift: 0, name: nm, nameStem: cleanStem(nm), error: problems.length ? problems.join(' ') : null, errorKind: problems.length ? 'sound' : null,
      });
      if (problems.length) ui.status(problems[0], 'warn');
      else ui.status(`${fileName}: ${(an.seconds ?? dec.seconds).toFixed(1)} s. The note is ${noteText(an)}. Check it, then name it.`);
    }

    function clearDraft() {
      draftSeq++;
      analysis = null;
      stopPreview();
      clearFinishedJob();
      setDraft(blankDraft());
      // A running job is not touched by this: never say "nothing changed" while it goes on.
      const goesOn = jobGoesOn(A().job);
      ui.status(goesOn ? `The chosen file is cleared. ${goesOn}` : 'The chosen file is cleared. Nothing on the Orba changed.');
    }

    function moveNote(dir, reset = false) {
      const d = A().draft;
      if (d.phase !== 'ready') throw own('Choose a sound first.');
      const shift = reset ? 0 : (d.shift | 0) + dir;
      stopPreview();
      setDraft({ shift });
      const count = countForF0(claimedF0(d.analysis.f0, shift));
      const how = shift ? `, ${plural(Math.abs(shift), 'semitone')} ${shift < 0 ? 'lower' : 'higher'} than detected` : ', as detected';
      ui.status(`Note ${noteText(d.analysis, shift)}${how}.`);
    }

    let lastAnnounced = null;
    function setName(name, announce = false) {
      const raw = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 40);
      const stem = cleanStem(raw);
      const d = A().draft;
      if (d.name !== raw || d.nameStem !== stem) setDraft({ name: raw, nameStem: stem });
      if (!announce || lastAnnounced === raw) return;
      lastAnnounced = raw;
      if (!stem) { ui.status('Type a name with letters or numbers.', 'warn'); return; }
      const t = takenBy(stem);
      if (t) ui.status(`There is already a Bass sound called ${t.name}. Pick another name.`, 'warn');
      else ui.status(`Saved as: ${stem}.`);
    }

    async function hear() {
      const d = A().draft;
      if (d.phase !== 'ready' || !analysis?.samples || !analysis.f0) throw own('Choose a sound first.');
      // F13: the second press of a double click on Stop hearing (now Hear it on this PC again) is dropped.
      const t0 = pairNow();
      if (hearPairDrops(hearPair.stop, t0)) return;
      hearPair.hear = t0;
      ctx.engines.library?.stopAudition?.();
      const f = claimedF0(analysis.f0, d.shift);
      const pc = rootOf(store.get().device?.state?.key ?? 24);
      const root = 24 + pc;                              // the Orba's key, in octave 1 (root, fifth, octave)
      const secs = Math.min(2, Math.max(0.3, Number(analysis.seconds) || 1));
      const items = [
        { sine: f, dur: 0.4 },
        { buffer: analysis.samples, rate: 1, dur: secs },
        ...[0, 7, 12].map(iv => ({ buffer: analysis.samples, rate: hzOf(root + iv) / f, dur: 0.8 })),
      ];
      try { preview ||= createPreview(); } catch (e) { log(`preview: ${e?.message || e}`); throw own('Sound on this PC is not available.'); }
      setA({ hearing: true });
      ui.status(`Playing on this PC: the note ${noteText(analysis, d.shift)}, the sound, then ${NOTE_NAMES[pc]} root, fifth and octave.`);
      let ended = false;
      try { ended = await preview.playSequence(items); } catch (e) { log(`preview play: ${e?.message || e}`); }
      if (ended && A().hearing) setA({ hearing: false });
    }

    /** Hear it on this PC (SOUND's Alt, addsound.hearRow): one of the saved sound's own files, at its pitch. */
    async function hearRow(args = {}) {
      const s0 = store.get();
      const row = rowById(args?.id) || selOf(s0);
      const why = hearRowBlocker(s0, row);
      if (why) throw own(why);
      const t0 = pairNow();
      if (hearPairDrops(hearPair.stop, t0)) return;
      hearPair.hear = t0;
      ctx.engines.library?.stopAudition?.();
      let mono;
      try {
        const snd = await readRowSound(row);
        const names = [...snd.samples.keys()].sort();
        const bytes = names.length ? snd.samples.get(names[Math.floor(names.length / 2)]) : null;
        if (!bytes) throw new Error('no sound file');
        mono = (await decodeToMono48k(bytes)).mono;
      } catch (e) { log(`hear ${row.id}: ${logSafe(e)}`); throw own('The copy of this sound on this PC could not be played.'); }
      try { preview ||= createPreview(); } catch (e) { log(`preview: ${e?.message || e}`); throw own('Sound on this PC is not available.'); }
      setA({ hearing: true });
      ui.status(`Playing ${row.title} on this PC.`);
      let ended = false;
      try { ended = await preview.playSequence([{ buffer: mono, rate: 1, dur: Math.min(2, mono.length / 48000) }]); } catch (e) { log(`preview play: ${e?.message || e}`); }
      if (ended && A().hearing) setA({ hearing: false });
    }

    // ---- jobs ------------------------------------------------------------------------------
    const lines = list => list.filter(Boolean).map((t, i) => ui.h('span', { style: { display: 'block', marginTop: i ? '10px' : '0' } }, t));
    let openConfirm = null;   // { title, text } while one of this engine's confirms is open
    /**
     * ui.confirm with plain text lines, then the focus goes back to the button that asked. While it
     * is open, "Where am I" says the dialog again.
     */
    async function confirmHere({ title, lines: ls = null, body = null, confirmLabel, cancelLabel = 'Not now', danger = true }) {
      const texts = ls ? ls.filter(Boolean) : [String(body ?? '')];
      const back = typeof document !== 'undefined' ? document.activeElement : null;
      openConfirm = { title, text: `${title}${/[.?!]$/.test(title) ? '' : '.'} ${texts.join(' ')}` };
      let ok = false;
      try { ok = await ui.confirm({ title, body: ls ? lines(texts) : body, confirmLabel, cancelLabel, ...(danger ? {} : { danger: false }) }); } finally { openConfirm = null; }
      try { if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true }); } catch { /* gone */ }
      return ok;
    }
    const soundOf = b => ({ part: 'bass', presetName: b.presetName, presetBytes: b.presetBytes, samples: b.samples, title: b.title });
    const setBusy = text => { try { host.setBusy?.(text)?.catch?.(() => {}); } catch { /* best effort */ } };
    const keepAwake = on => { try { host.keepAwake?.(on)?.catch?.(() => {}); } catch { /* best effort */ } };
    const update = async (id, patch) => { try { await host.sounds.update(id, patch); } catch (e) { log(`update ${id}: ${logSafe(e)}`); } };
    /** A row that did not work as the Bass (B3 failedAt, or the old 'load failed' mark): a check never marks it incomplete. */
    const loadFailed = row => { const r = rowById(row?.id) || row; return !!r?.failedAt || /^load failed/.test(String(r?.lastResult || '')); };
    const failText = (pe, extra = '') => ({ text: `${pe.text}${extra ? ` ${extra}` : ''}`, next: pe.next });
    const doneProgress = text => ({ ...progressView({ phase: 'done', bytesDone: 1, bytesTotal: 1 }), done: true, error: false, text });
    const showError = (err, prog = A().job.progress) => {
      const said = [err.text, err.next].filter(Boolean).join(' ');
      setJob({ error: err, progress: { ...(prog || progressView({})), done: false, error: true, text: said } });
      ui.status(said, 'error');
    };
    /**
     * An error raised before the confirm (reading the copy on this PC, the size test, the build): it is
     * this row's, so the screens that show a job error by row (SOUND, FINISH, USE, DECIDE) show it for this
     * sound, never under the sound of an earlier job (F6). kind: the job the press would have started.
     */
    const showErrorFor = (kind, row, err) => {
      setJob({ kind, current: { id: row?.id ?? null, title: row?.title || '' } });
      showError(err, null);
    };
    /** The release's mode says whether control came back (older transfers: the device's mode now). */
    const controlBack = res => (res && res.mode != null ? res.mode === 'control' : store.get().device?.mode === 'control');
    const filesOf = plan => (plan?.wavs?.length || 0) + 1;
    const allVerified = (res, plan) => {
      const v = res?.verified;
      if (Array.isArray(v)) return v.length >= filesOf(plan);
      if (typeof v === 'number') return v >= filesOf(plan);
      if (typeof v === 'boolean') return v;
      return res?.ok === true;
    };
    const noteRate = (res, resume) => {
      // transferRate: (bulk bytes out + in) / session ms, from a passing new-sound send on a real Orba only.
      // Only a run that gave control back (a release left read-only is no clean measure, E).
      const r = res?.rate || res?.r?.rate;
      if (!persist || resume || !controlBack(res) || !(r?.bytes > 0 && r?.ms > 0)) return;
      try { settingsApi.save({ transferRate: r.bytes / r.ms }); } catch (e) { log(`settings: ${e?.message || e}`); }
    };

    function stepper() {
      let last = null, paintedAt = 0;
      return step => {
        const pv = progressView(step);
        const say = announceFor(last, pv);
        const now = Date.now();
        if (pv.phase === 'done') { last = pv; return; }   // the run's own result text follows
        if (say || now - paintedAt >= 1000) {
          paintedAt = now;
          setJob({ progress: { ...pv, etaMs: Number.isFinite(step?.etaMs) ? step.etaMs : null, done: false, error: false, text: pv.label } });
        }
        // Progress is written to the status line and the live region, but never spoken (F8).
        if (say) ui.status(say, 'info', { speak: 'never' });
        last = pv;
      };
    }

    /** Save (new sounds) -> mark 'sending' -> install and verify -> mark the result. -> { ok, res, err } */
    async function runInstall({ id, title, sound, plan, resume = false, save = null, source = 'app', fileName = null, doneStatus = null, onDone = null }) {
      lastRun = { rowId: id, kind: 'install', title };
      // A finish that sends nothing (refused before its first file) leaves the row as it was (F9).
      const resultBefore = resume ? String(rowById(id)?.lastResult || '') : '';
      setJob({ ...idleJob(), phase: 'saving', kind: 'install', current: { id, title },
        progress: { ...progressView({ label: save ? 'Saving the sound on this PC…' : 'Getting ready…' }), text: save ? 'Saving the sound on this PC…' : 'Getting ready…' } });
      setBusy(`Sending ${title} to the Orba`);
      keepAwake(true);
      let stage = 'save', out = { ok: false, res: null, err: null };
      try {
        if (save) await save();
        stage = 'mark';
        if (source === 'app') await host.sounds.update(id, { lastResult: `sending ${iso()}` });
        await refreshList({ select: id });
        stage = 'send';
        setJob({ phase: 'sending', progress: { ...progressView({ phase: 'check', label: 'Checking what is on the Orba…' }), text: 'Checking what is on the Orba…' } });
        ui.status(`Sending ${title} to the Orba. Keep it plugged in.`);
        const consent = { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: Date.now() };
        const res = await transfer.installAndVerify(sound, { consent, resume, expectedVersion: expectedVersion(), isCancelled: () => !!A().job.stopRequested, onStep: stepper() });
        stage = 'done';
        out = { ok: true, res, err: null };
        // F: the sound is on the Orba: its bytes count toward the 200 MB from now on, Recycle Bin or not.
        ledgerSet(id, plan.totalBytes);
        if (source === 'app') await update(id, { installedAt: iso(), lastResult: 'on the Orba' });
        else if (fileName) { connectOnOrba.add(fileName); writeConnectRecord(fileName, { checkedAt: iso(), awayCheckedAt: null }); }
        noteRate(res, resume);
        if (!controlBack(res)) noteNoControl();
        const text = `${title} is on your Orba. Every file was checked. Nothing is loaded yet.`;
        setJob({ progress: doneProgress(text) });
        ui.status(doneStatus || `${text} Next: use it as your Bass sound.`);
        ctx.engines.earcons?.play?.('ok');
      } catch (e) {
        log(`install ${title}: ${e?.message || e}`);
        out = { ok: false, res: null, err: e };
        if (stage === 'save') {
          showError({ text: 'The sound could not be saved on this PC. Nothing was sent.', next: 'Try again, or type another name.' });
        } else if (stage === 'mark') {
          // The sound is saved (and in My sounds now); only its "being sent" mark could not be written.
          showError({ text: 'The sound is saved on this PC, but it could not be marked as being sent. Nothing was sent.',
            next: save ? sendAgainNext('Try again in a moment.', title) : 'Try again in a moment.' });
        } else {
          const pe = plainError(e);
          const details = e?.details || null;
          const total = plan.wavs.length + 1;
          const n = details ? filesOnOrba(details) : 0;
          let extra = '', lr;
          // F9: a refusal inside the held run before anything was written (the battery check reads 49 %): it
          // stopped nothing and wrote nothing, so it is "not sent", never "stopped 0 of N" (counted for good).
          const refusedFirst = !!details && n === 0 && !details.stopped && /^refused:/i.test(e?.message || '');
          if (/PARTIAL/.test(e?.message || '') || details?.partialOnOrba) lr = 'partial';
          else if (refusedFirst) lr = 'not sent';
          else if (details && n === total) lr = 'on the Orba';   // every file is there and read back (a Stop after the last file, or no answer after it)
          else if (details) { lr = `stopped ${n} of ${total}`; extra = `${n} of ${total} files are on the Orba.`; }
          else lr = 'not sent';
          // F: files of it may be on the Orba (stopped or partial): counted in full, like the row.
          if (lr !== 'not sent') ledgerSet(id, plan.totalBytes);
          // B1: another content version (or none known): the `orba` item fails until the next listing.
          if (e?.kind === 'version') noteOrbaChanged();
          // A finish (resume) that sent nothing keeps what the row said before ("stopped 3 of 10"): its files
          // from the earlier send are still on the Orba.
          const stored = lr === 'not sent' && resultBefore ? resultBefore : lr;
          if (source === 'app') await update(id, lr === 'on the Orba' ? { installedAt: iso(), lastResult: lr } : { lastResult: stored });
          else if (lr === 'on the Orba' && fileName) { connectOnOrba.add(fileName); writeConnectRecord(fileName, { checkedAt: iso(), awayCheckedAt: null }); }
          const cancel = e?.kind === 'cancel';
          if (lr === 'on the Orba' && cancel && !transfer.stopped) {
            const text = `${title} is on your Orba. Every file was checked. Nothing is loaded yet.`;
            out = { ok: true, res: null, err: null };
            if (!controlBack(null)) noteNoControl();
            setJob({ progress: doneProgress(text) });
            ui.status(doneStatus || `${text} Next: use it as your Bass sound.`);
            return out;
          }
          const err = lr !== 'on the Orba' ? failText(pe, extra) : {
            text: `${title} is on your Orba. Every file was checked.${cancel ? '' : ` ${pe.text}`}`,
            next: !transfer.stopped || /Check the Orba/.test(pe.next) ? pe.next : 'Press Check the Orba before loading it.',
          };
          // Nothing was sent: the sound is saved and in My sounds now, under the name step 4 would use.
          // (A finish that sent nothing: the row is still unfinished, so its button is Finish sending.)
          // (A version refusal keeps its own next step: List what is on my Orba… first.)
          if (lr === 'not sent' && source === 'app' && e?.kind !== 'version') err.next = sendAgainNext(err.next, title, /^(stopped|sending|incomplete)/.test(stored) ? finishName(title, source) : null);
          if (lr !== 'partial' && lr !== 'on the Orba' && transfer.stopped && !/Check the Orba/.test(err.next)) {
            err.next = `Press Check the Orba, then ${finishName(title, source)}.`;
          }
          // A stop the user asked for: the button that sends the rest, by its name.
          if (/^Press Finish sending in My sounds to send the rest/.test(err.next)) err.next = `Press ${finishName(title, source)} to send the rest.`;
          showError(err);
        }
      } finally {
        setBusy(null);
        keepAwake(false);
        // L2: the rows (this one no longer "Sending now": its stored result) and the caller's record of a pass
        // go first, while the job still shows sending: the first screen after the job is then the next one
        // (USE), never SEND again for a moment.
        await refreshList({ done: id }).catch(() => {});
        if (onDone) { try { onDone(out); } catch (e) { log(`onDone: ${e?.message || e}`); } }
        setJob({ phase: 'idle', stopRequested: false });
        syncLatch();
        await refreshList().catch(() => {});
      }
      return out;
    }

    async function send() {
      const s0 = store.get();
      const why = sendBlocker(s0, env(s0));
      if (why) throw own(why);
      ctx.engines.library?.stopAudition?.();
      stopPreview();
      const d = s0.addSound.draft;
      let built, plan;
      try {
        built = buildBassSound(analysis, { name: d.nameStem, f0: claimedF0(analysis.f0, d.shift) });
        plan = transfer.planSound(soundOf(built));
      } catch (e) {
        log(`build: ${e?.message || e}`);
        const pe = plainError(e);
        showErrorFor('install', { id: null, title: d.nameStem }, pe);
        return false;
      }
      if (realOrba) {
        const used = preflightNow().spaceUsed;
        if (used + plan.totalBytes > SPACE_LIMIT) {
          showErrorFor('install', { id: null, title: d.nameStem }, { text: overLimitText(used), next: 'Make a shorter sound.' });
          return false;
        }
      }
      const bn = s0.device?.state?.bassName;
      const ok = await confirmHere({
        title: `Put ${built.title} on your Orba?`,
        lines: [
          `This sends ${filesText(plan)} to the Orba, then reads every file back to check it.`,
          `It takes about ${plural(minutesFor(plan.totalBytes, savedRate()), 'minute')}.`,
          bn ? `Nothing is loaded yet. Your Bass sound stays ${bn}.` : 'Nothing is loaded yet. Your Bass sound does not change.',
          'Keep the Orba plugged in and the app open until it finishes.',
        ],
        confirmLabel: 'Put it on the Orba', cancelLabel: 'Not now',
      });
      if (!ok) { ui.status('Cancelled. Nothing was sent to the Orba.'); return false; }
      const s1 = store.get();
      const why2 = sendBlocker(s1, env(s1));
      if (why2) { ui.status(why2, 'warn'); return false; }
      const presetUuid = built.presetName.slice(built.stem.length + 1).replace(/\.artipreset$/, '');
      const id = `${built.stem}_${presetUuid}`;
      if (!SOUND_ID_RE.test(id)) throw own('The new sound got a name this app cannot store.');
      const src = s1.addSound.draft.source || {};
      await runInstall({ id, title: built.title, sound: soundOf(built), plan, save: saveBuilt(built, id, { name: src.name || '', seconds: Number(src.seconds) || 0 }) });
      return true;
    }
    /** C5, 5.6: the two over-limit texts (send and finish): the count holds every sound of the user's on the Orba. */
    const overLimitText = used => `This sound would take your sounds on your Orba over 200 MB (they use ${mbOrZero(used)} now). Nothing was sent.`;
    const saveBuilt = (built, id, source) => () => host.sounds.save({
      id, presetBytes: built.presetBytes, poolFolder: built.poolFolder,
      samples: [...built.samples].map(([name, bytes]) => ({ name, bytes })),
      manifest: {
        title: built.title, stem: built.stem, f0: built.f0, T0: built.T0, count: built.count, noteName: built.noteName,
        totalBytes: built.totalBytes, createdAt: built.createdAt, source,
        installedAt: null, loadedAt: null, lastResult: null,
      },
    });

    /** The row Finish sending works on: the one named by the recovery step (args.id), else the chosen one. */
    const resumeRow = (s, args = {}) => (args?.id ? (s.addSound?.mySounds || []).find(r => r.id === args.id) || null : rowById(s.addSound?.selected));
    async function resume(args = {}) {
      const s0 = store.get();
      const row = resumeRow(s0, args);
      const why = resumeBlocker(s0, env(s0), row);
      if (why) throw own(why);
      ctx.engines.library?.stopAudition?.();
      stopPreview();
      let sound, plan;
      try { sound = await readRowSound(row); plan = transfer.planSound(sound); } catch (e) {
        log(`resume read ${row.id}: ${logSafe(e)}`);
        // T: the stopped run's own row cannot be read: its recovery ends, so Send's place is Send again.
        const run = A().stoppedRun;
        if (run && !A().latchStopped && !transfer.stopped && (run.rowId === row.id || run.altId === row.id)) setA({ stoppedRun: null });
        showErrorFor('install', row, { text: 'The copy of this sound on this PC could not be read. Nothing was sent.', next: row.source === 'app' ? UNREADABLE_NEXT : 'Make the sound again from its sound file.' });
        return false;
      }
      // F: a sound whose bytes are not counted yet (On this PC only, a Connect sound) gets send's own test.
      const over = () => {
        if (!realOrba || spaceCounted(rowById(row.id) || row)) return null;
        const used = preflightNow().spaceUsed;
        if (used + (Number(plan.totalBytes) || 0) <= SPACE_LIMIT) return null;
        return { text: overLimitText(used), next: row.source === 'app' ? 'Make a shorter sound.' : '' };
      };
      const tooBig = over();
      if (tooBig) { showErrorFor('install', row, tooBig); return false; }
      // A Connect sound's check writes any file that is missing: the confirm says so.
      const w = resumeWording(row, plan, savedRate());
      const ok = await confirmHere({ title: w.title, lines: w.lines, confirmLabel: w.confirmLabel, cancelLabel: 'Not now' });
      if (!ok) { ui.status('Cancelled. Nothing was sent to the Orba.'); return false; }
      const s1 = store.get();
      const why2 = resumeBlocker(s1, env(s1), rowById(row.id)) || over()?.text || null;
      if (why2) { ui.status(why2, 'warn'); return false; }
      await runInstall({ id: row.id, title: row.title, sound, plan, resume: true, source: row.source, fileName: row.fileName });
      return true;
    }

    /**
     * The way back to the Bass before a load (J): by evidence, never by name alone. The name must name
     * one file only, across My sounds and the library Bass sounds (a Connect sound is listed in both: one
     * file). A sound of this app counts only if this app loaded it (loadedAt); a Connect sound only when
     * it is on the Orba or the Bass; else a library sound the Orba has. Otherwise none (kind null): the
     * screen then offers the stock Bass.
     */
    const goBackFor = before => {
      const k = norm(before);
      if (!k) return goBackLine(before);
      const files = new Map();
      for (const r of A().mySounds) {
        if (norm(r.title) !== k) continue;
        const f = r.source === 'connect' ? r.fileName : `${r.id}.artipreset`;
        files.set(f, { ...files.get(f), row: r });
      }
      for (const [ref, e] of libraryBass().files) if (e.keys.has(k)) files.set(ref, { ...files.get(ref), lib: e });
      if (files.size !== 1) return goBackLine(before);   // not known, or namesakes: no way back by name
      const [{ row = null, lib = null }] = files.values();
      const evidence = !!row && (row.source === 'app' ? !!row.loadedAt : row.stateKey === 'onorba' || row.stateKey === 'bass');
      if (evidence) return goBackLine(before, { mine: [{ name: row.title, ref: row.id }] });
      if (lib?.canLoad) return goBackLine(before, { library: [{ name: before, ref: lib.ref }] });
      return goBackLine(before);
    };

    /**
     * One load through the transfer (loadAfterVerify) with the job, busy and keep-awake around it.
     * mode 'user' (a new decision: keep it or put the old Bass back) or 'putBack' (ends the decision).
     * The load's record (B3, loadRecord) is written for the row whatever the mode. -> { ok, res, err, assignSent, controlBack }
     */
    async function runLoad({ row, sound, plan, mode = 'user', before = '', back = { kind: null, ref: null }, doneText = null, doneStatus = null, onLoaded = null }) {
      const title = row.title;
      lastRun = { rowId: row.id, kind: 'load', title };
      const seq0 = goneSeq;   // B3: an unplug during the load makes it unclear, never failed
      // F4: the way back is written down before the load, so a close or crash in between still knows it.
      if (row.source === 'app' && mode === 'user') {
        // backRef only in the store's forms (a My sounds id, connect:<file>, a name_uuid file): a library
        // file with another name would make the store refuse the whole patch, bassBefore with it.
        const ref = back?.ref ? String(back.ref).slice(0, 120) : null;
        await update(row.id, { bassBefore: String(before || '').slice(0, 60) || null, backRef: ref && backKindOf(ref) ? ref : null, keptAt: null });
      }
      // current.putBack: this load is the way back of the last one ("Put X back…"): RUN says so, under DECIDE's kicker.
      setJob({ ...idleJob(), phase: 'loading', kind: 'load', current: { id: row.id, title, ...(mode === 'putBack' ? { putBack: true } : {}) },
        progress: { ...progressView({ phase: 'check', label: 'Checking the files on the Orba…' }), text: 'Checking the files on the Orba…' } });
      setBusy(`Loading ${title} on the Orba`);
      keepAwake(true);
      ui.status(`Loading ${title}. First every file on the Orba is checked. Do not unplug it.`);
      let assignSent = false, res = null, err = null;
      assignNoted = null;
      try {
        const consent = { kind: 'load', presetName: plan.preset.name, at: Date.now() };
        res = await transfer.loadAfterVerify(sound, { consent, expectedVersion: expectedVersion(), onStep: stepper() });
        assignSent = res?.assignSent !== false;
      } catch (e) {
        log(`load ${title}: ${e?.message || e}`);
        err = e;
        assignSent = e?.details?.assignSent === true;
      } finally {
        // The caller's record of the result goes first, while the job still shows loading (First time 4).
        if (onLoaded) {
          try { onLoaded({ ok: !err, cb: !err && controlBack(res), assignSent, err }); } catch (e) { log(`onLoaded: ${e?.message || e}`); }
        }
        // B3: the row's record of this load, before the job shows idle: did not work (failedAt), unclear
        // (an unplug after the assign), or a pass (clears both, loadedAt, lastBassAt).
        const d = err?.details || {};
        const unplugged = goneSeq !== seq0 || /not connected|disconnected|no orba/i.test(err?.message || '');
        const noAnswer = ['timeout', 'watchdog'].includes(err?.kind) || /no reply|did not answer|time(d)? ?out/i.test(err?.message || '');
        await recordFor(row, loadRecord({ ok: !err, assignSent, nameMatches: res?.nameMatches ?? d.nameMatches, bassAfter: d.bassAfter ?? null,
          answeredAfter: d.answeredAfter, noAnswer, unplugged, isConnect: row.source === 'connect', at: iso() })).catch(e => log(`record: ${e?.message || e}`));
        if (err?.kind === 'version') noteOrbaChanged();
        // The journal and loaded-file record follow the load through onAssignSent, while the port is
        // still held. Only if the transfer did not report it, it is noted here (late, but not lost).
        if (assignSent && assignNoted !== plan.preset.name) {
          log('the transfer did not report the load; noting it now');
          try { device.noteBassLoaded?.({ presetName: plan.preset.name }); } catch (e) { log(`noteBassLoaded: ${e?.message || e}`); }
        }
        // The decision record of this load goes next, also before the job shows idle: the first screen
        // after the job is then this load's (DECIDE, DONEBACK), never the last load's for a moment
        // (DONEKEPT "X is your Bass sound", while Keep was not even offered yet).
        const prevLl = A().lastLoad;
        if (!err) {
          if (mode === 'user') {
            setA({ lastLoad: { id: row.id, title, bassBefore: before || res?.bassBefore || '', backKind: back.kind, backRef: back.ref, decision: null, at: Date.now() } });
          } else if (mode === 'putBack' && undecided(prevLl)) {
            // A put back never makes a new decision; it ends the one before.
            setA({ lastLoad: { ...prevLl, decision: 'putBack' } });
          }
        } else if (mode === 'putBack' && !assignSent && undecided(prevLl) && err?.kind !== 'version' && backLasting(err, noAnswer)) {
          // B2: the Put back was refused inside its session before the assign for a cause that stays (its
          // files on the Orba differ or are missing, or the Orba gave no answer): the stock Bass is the way
          // back now (putBackBlocker says this why for the same load). A passing cause (Artiphon Connect
          // opened, the battery, a busy app) is said once and leaves Put back offered (P1 check item 4).
          const pe0 = plainError(err);
          setA({ lastLoad: { ...prevLl, backRefused: [pe0.text, 'Use the stock Bass now.'].join(' ') } });
        } else if (assignSent && mode === 'user') {
          // The assign went out but the answer was not clear: the new sound may be the Bass now (undecided).
          setA({ lastLoad: { id: row.id, title, bassBefore: before, backKind: back.kind, backRef: back.ref, decision: null, at: Date.now(), unclear: true } });
        }
        setBusy(null);
        keepAwake(false);
        setJob({ phase: 'idle' });
        syncLatch();
      }
      const cb = !err && controlBack(res);
      if (!err && !cb) noteNoControl();
      if (!err) {
        noteLoadedCount(res?.contentVersion || expectedVersion(), plan.wavs.length);
        const text = doneText || (mode === 'putBack' ? `${title} is your Bass sound again.` : `${title} is your Bass sound now.`);
        // doneStatus may be a function: null from it means the caller says what happened (no done text, no ok sound).
        const ds = typeof doneStatus === 'function' ? doneStatus() : doneStatus;
        if (!(typeof doneStatus === 'function' && ds == null)) {
          setJob({ progress: doneProgress(text) });
          if (mode === 'user') {
            ui.status(ds || `${text} Try it. Then keep it, or ${back.kind ? `press Put ${before} back` : 'pick another Bass sound on the Sounds screen'}.`);
          } else ui.status(ds || text);
          ctx.engines.earcons?.play?.('ok');
        }
      } else {
        const pe = plainError(err);
        // Files of the sound are missing on the Orba (nothing was loaded): the row says so, and its
        // own button finishes it (Finish sending, or Send <title> to my Orba for a Connect sound).
        if (!assignSent && NOT_COMPLETE_RE.test(err?.message || '')) {
          // A sound that did not work keeps that mark, whatever a later run finds.
          if (row.source === 'app') { if (!loadFailed(row)) await update(row.id, { lastResult: 'incomplete' }); }
          else if (row.fileName) connectOnOrba.delete(row.fileName);
          pe.next = `Press ${finishName(row.title, row.source)} first.`;
        }
        showError(pe);
      }
      syncPending();
      await refreshList().catch(() => {});
      return { ok: !err, res, err, assignSent, controlBack: cb };
    }

    async function load(rowId = A().selected, { again = false } = {}) {
      const s0 = store.get();
      const row = rowById(rowId);
      // B3: Try {t} again… is this load for a sound that did not work (tryAgainBlocker), and says so first.
      const blocker = again ? tryAgainBlocker : loadBlocker;
      const why = blocker(s0, env(s0), row);
      if (why) throw own(why);
      ctx.engines.library?.stopAudition?.();
      stopPreview();
      let sound, plan;
      try { sound = await readRowSound(row); plan = transfer.planSound(sound); } catch (e) {
        log(`load read ${row.id}: ${logSafe(e)}`);
        showErrorFor('load', row, { text: 'The copy of this sound on this PC could not be read. Nothing was loaded.', next: 'Make the sound again from its sound file.' });
        return false;
      }
      const before = s0.device?.state?.bassName || '';
      const back = goBackFor(before);
      const n = plan.wavs.length;
      const w = loadWording(row, { backText: back.text, count: n, countLoaded: countLoaded(expectedVersion(), n) });
      const ok = await confirmHere({ title: w.title, lines: again ? [tryAgainLine(row.title), ...w.lines] : w.lines, confirmLabel: w.confirmLabel, cancelLabel: 'Not now' });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const s1 = store.get();
      const why2 = blocker(s1, env(s1), rowById(row.id));
      if (why2) { ui.status(why2, 'warn'); return false; }
      await runLoad({ row, sound, plan, mode: 'user', before, back });
      return true;
    }

    // ---- F4: keep it, or put the old Bass back ------------------------------------------------
    function putBackBlocker(s, e = env(s)) {
      if (jobBusy(s)) return BUSY_TEXT;
      const ll = s.addSound?.lastLoad;
      // J: the Orba named its Bass before, but no single sound of that name is known to be it (a
      // namesake of this app never loaded here, or two sounds of that name): never "no earlier Bass".
      if (undecided(ll) && ll.bassBefore && !ll.backKind) return `This app cannot tell which ${ll.bassBefore} was your Bass. Use the stock Bass now.`;
      if (!undecided(ll) || !ll.backKind || !ll.bassBefore) return 'There is no earlier Bass sound to put back.';
      if (norm(s.device?.state?.bassName) !== norm(ll.title)) return `${ll.title} is not your Bass sound now.`;
      const w = wayBackPreflight(s, e);
      if (w) return w;
      if (ll.backKind === 'mine') {
        // B2: refused inside its session already (files differ, the PC copy unreadable, no answer before
        // the assign), or the session would refuse it (the `orba` item: not listed, or changed).
        if (ll.backRefused) return ll.backRefused;
        if (!orbaItem().ok) return ORBA_WHY;
        const row = rowById(ll.backRef);
        if (!row) return `${ll.bassBefore} is not in My sounds here any more. Use the stock Bass instead.`;
        if (['pc', 'connect', 'stopped', 'partial', 'failed', 'failedbass'].includes(row.stateKey)) return `${row.title} cannot be loaded from here. Use the stock Bass instead.`;
        // J: a sound of this app is "played before" only if this app loaded it on this Orba (loadedAt);
        // a namesake that was never loaded is not the way back.
        if (row.source === 'app' && !row.loadedAt) return `This app cannot tell which ${ll.bassBefore} was your Bass. Use the stock Bass now.`;
        return loadBatteryWhy(s);
      }
      return null;
    }
    async function putBack() {
      const ll = A().lastLoad;
      const why = putBackBlocker(store.get());
      if (why) throw own(why);
      const t = ll.bassBefore;
      if (ll.backKind === 'mine') {
        const row = rowById(ll.backRef);
        let sound, plan;
        try { sound = await readRowSound(row); plan = transfer.planSound(sound); } catch (e) {
          log(`put back read ${row.id}: ${logSafe(e)}`);
          // B2: the stock Bass is the way back now (putBackBlocker says so for this load).
          const cur = A().lastLoad;
          if (cur && cur.at === ll.at && undecided(cur)) setA({ lastLoad: { ...cur, backRefused: `The copy of ${t} on this PC could not be read. Use the stock Bass now.` } });
          // The way back's own row (a load of it would have run): DECIDE matches it by ll.backRef (F6).
          showErrorFor('load', row, { text: `The copy of ${t} on this PC could not be read. Nothing was loaded.`, next: 'Use the stock Bass instead.' });
          return false;
        }
        const ok = await confirmHere({
          title: `Put ${t} back as your Bass sound?`,
          lines: [`This loads ${t} again. Your Orba has played it before.`, 'First every file on the Orba is checked against the copy on this PC. Do not unplug the Orba while it loads.'],
          confirmLabel: `Put ${t} back`,
        });
        if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
        const why2 = putBackBlocker(store.get());
        if (why2) { ui.status(why2, 'warn'); return false; }
        await runLoad({ row, sound, plan, mode: 'putBack' });
        return true;
      }
      const ok = await confirmHere({ title: `Put ${t} back as your Bass sound?`, lines: [`This loads ${t} from your library.`], confirmLabel: `Put ${t} back` });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const why2 = putBackBlocker(store.get());
      if (why2) { ui.status(why2, 'warn'); return false; }
      const done = await actions.run('sound.load', { part: 'bass', fileName: ll.backRef }, { source: 'click' });
      if (done) await settleLibraryBack(ll, `Putting ${t} back`);
      return done;
    }
    /**
     * A way back through the library (sound.load) ended without an error. It is decided only when the
     * Orba no longer reports the new sound: library.load resolves with a warning when the Orba reports
     * another name after the select, and then the new sound is still the Bass (no Keep was confirmed),
     * so the load stays undecided, DECIDE stays up and the line says so (error: DECIDE shows it, G5).
     * The store gets the device's name a moment after the load result, so it waits that long first.
     */
    async function settleLibraryBack(ll, what) {
      const plays = () => norm(store.get().device?.state?.bassName) === norm(ll.title);
      if (plays()) await new Promise(r => setTimeout(r, 80));
      const now = A().lastLoad;
      if (!now || now.at !== ll.at || !undecided(now)) return;   // decided meanwhile (settleDecision)
      if (!plays()) { decide('putBack'); return; }
      ui.status(`The Orba still reports ${ll.title} as its Bass sound. ${what} did not work. Try again, or keep ${ll.title}.`, 'error');
    }
    function decide(decision) {
      const ll = A().lastLoad;
      if (!ll) return;
      setA({ lastLoad: { ...ll, decision } });
      syncPending();
    }

    // Click bursts (auto-clickers): Keep is refused during one. ui.js tracks them too; this works without it.
    const clicks = [];
    try {
      globalThis.addEventListener?.('pointerdown', () => {
        const t = Date.now();
        clicks.push(t);
        while (clicks.length && t - clicks[0] > 1000) clicks.shift();
      }, true);
    } catch { /* no window */ }
    const inBurst = () => { try { if (ui.inClickBurst?.()) return true; } catch { /* none */ } const t = Date.now(); return clicks.filter(x => t - x <= 1000).length >= 3; };
    function keepBlocker(s) {
      if (jobBusy(s)) return BUSY_TEXT;
      const ll = s.addSound?.lastLoad;
      if (!ll || ll.decision != null || !ll.title) return 'There is no new Bass sound to keep.';
      if (norm(s.device?.state?.bassName) !== norm(ll.title)) return `${ll.title} is not your Bass sound now.`;
      // A3: a load that did not work is never kept (DECIDE hides Keep and says this).
      const r = ll.id ? (s.addSound?.mySounds || []).find(x => x.id === ll.id) : null;
      if (r && ['failed', 'failedbass'].includes(r.stateKey)) return KEEP_FAILED_TEXT;
      return null;
    }
    const keepWait = ll => inBurst() || Date.now() - (Number(ll?.at) || 0) < KEEP_WAIT_MS;
    async function keep() {
      const why = keepBlocker(store.get());
      if (why) throw own(why);
      const ll = A().lastLoad;
      if (keepWait(ll)) { ui.status(KEEP_WAIT_TEXT, 'warn'); return false; }
      const t = ll.title;
      const ok = await confirmHere({
        title: `Keep ${t} as your Bass sound?`,
        lines: [`If you switch the Orba off with ${t} as the Bass, it starts with ${t} next time. A sound made by this app has not been through that on your Orba yet.`],
        confirmLabel: `Keep ${t}`,
      });
      if (!ok) { ui.status('Cancelled. Nothing changed.'); return false; }
      const why2 = keepBlocker(store.get());
      if (why2) { ui.status(why2, 'warn'); return false; }
      if (SOUND_ID_RE.test(String(ll.id || ''))) await update(ll.id, { keptAt: iso() });
      decide('kept');
      ui.status(`${t} stays your Bass sound.`);
      await refreshList().catch(() => {});
      return true;
    }

    /**
     * P2 check A: a sound of the user's that did not work and is the Bass now (place failedbass), when no load
     * waits for a decision: the stock Bass is its way back on its own SOUND screen (4.2), so that screen always
     * has a Main. The row whose title the Orba reports, never a guess.
     */
    const failedBassRow = s => (s.addSound?.mySounds || []).find(r => r.stateKey === 'failedbass' && isBassRow(r, s.device?.state?.bassName || '')) || null;
    /**
     * "Use the stock Bass now": while a new sound is undecided and the in-app way back is refused, or (P2 check A)
     * while one of the user's sounds that did not work is the Bass and nothing is undecided.
     */
    function stockNowBlocker(s, e = env(s)) {
      if (jobBusy(s)) return BUSY_TEXT;
      const ll = s.addSound?.lastLoad;
      const waiting = undecided(ll);
      if (!waiting && !failedBassRow(s)) return 'There is no new Bass sound to replace.';
      const dv = s.device || {};
      if (s.addSound?.latchStopped) return 'An earlier send stopped early. Press Check the Orba first.';
      if (dv.status !== 'ready') return usbWhy(dv);
      if (dv.mode !== 'control') return readOnlyWhy(dv, e);
      const side = sidePreflight(e);
      if (side) return side;
      if (norm(dv.state?.bassName) === norm(STOCK_BASS_NAME)) return `${STOCK_BASS_NAME} is your Bass sound already.`;
      // B2: only when Put back is refused (also after it was refused inside its session: ll.backRefused).
      if (waiting && !putBackBlocker(s, e)) return `Put ${ll.bassBefore} back is ready. Use that.`;
      return null;
    }
    async function stockNow() {
      const why = stockNowBlocker(store.get());
      if (why) throw own(why);
      // The sound it replaces: the undecided load's, else the failed sound the Orba plays (P2 check A). This is the
      // name the confirm asks about.
      const asked = A().lastLoad;
      const t = undecided(asked) ? asked.title : failedBassRow(store.get()).title;
      const ok = await confirmHere({
        title: 'Use the stock Bass now?',
        lines: [`This loads ${STOCK_BASS_NAME}, a sound that came with your Orba, in place of ${t}.`],
        confirmLabel: 'Use the stock Bass',
      });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const why2 = stockNowBlocker(store.get());
      if (why2) { ui.status(why2, 'warn'); return false; }
      // P3 check C: worked out again after the confirm. A load decided while it was open (the Bass changed, or a
      // restart's record) leaves the failed sound the Orba plays: that one is replaced, and its read-back runs. The
      // stock Bass never replaces a sound the confirm did not name: a Bass that changed loads nothing.
      const ll = A().lastLoad;
      const waiting = undecided(ll);
      const failed = waiting ? null : failedBassRow(store.get());
      const tNow = waiting ? ll.title : failed?.title;
      if (!tNow || norm(tNow) !== norm(t)) {
        ui.status(`The Bass changed while the question was open${tNow ? `: ${tNow} is your Bass sound now` : ''}. Nothing was loaded.`, 'warn');
        return false;
      }
      const done = await actions.run('sound.load', { part: 'bass', fileName: STOCK_BASS_FILE }, { source: 'click' });
      if (!waiting) return stockAfterFailed(done, failed);
      if (done) await settleLibraryBack(ll, `Loading ${STOCK_BASS_NAME}`);
      return done;
    }
    /** P2 check A: the read-back after the stock Bass replaced a sound that did not work: the Bass name the Orba reports. */
    async function stockAfterFailed(done, failed) {
      if (!done) return done;
      await new Promise(r => setTimeout(r, 80));
      if (isBassRow(failed, store.get().device?.state?.bassName || '')) {
        ui.status(`The Orba still reports ${failed.title} as its Bass sound. Loading ${STOCK_BASS_NAME} did not work. Try again.`, 'error');
      }
      await refreshList().catch(() => {});
      return done;
    }

    /**
     * N: the way back from an undecided load that is on screen now (BACK_WAYS), or null: Put <before>
     * back, or the stock Bass whenever the screen shows "Use the stock Bass now" in its place.
     */
    function wayNow(s = store.get()) {
      const ll = s.addSound?.lastLoad;
      if (!undecided(ll)) return null;
      return stockNowBlocker(s) ? 'putBack' : 'stock';
    }
    /** The Orba's Bass name, when it can be trusted: ready, read, and no stop latched (a stopped release reads nothing). */
    const knownBass = (s = store.get()) => (s.device?.status === 'ready' && !s.addSound?.latchStopped && !transfer.stopped ? s.device?.state?.bassName || '' : '');

    // M: a Connect sound has no manifest, so its undecided load is kept in settings.addSoundPending
    // { id, title, before, backRef, at } (real runs only); the next start asks again when the Orba
    // reports it. Cleared once decided (decide(), or any decision syncPending sees).
    const cleanPendingRecord = v => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
      const id = typeof v.id === 'string' && v.id.startsWith('connect:') && PRESET_RE.test(v.id.slice(8)) ? v.id : null;
      const title = strOrNull(v.title, 60), before = strOrNull(v.before, 60);
      if (!id || !title || !before) return null;
      const backRef = typeof v.backRef === 'string' && backKindOf(v.backRef) ? v.backRef.slice(0, 120) : null;
      return { id, title, before, backRef, at: strOrNull(v.at, 40) };
    };
    const readPendingRecord = () => (persist ? cleanPendingRecord(settingsNow().addSoundPending) : null);
    const writePendingRecord = v => {
      if (!persist) return;
      try { settingsApi.save({ addSoundPending: v }); } catch (e) { log(`settings: ${e?.message || e}`); }
    };
    function keepPendingRecord(ll) {
      if (!persist || !ll) return;   // nothing loaded in this session yet: a saved record waits for the start check
      const cur = readPendingRecord();
      if (undecided(ll) && String(ll.id || '').startsWith('connect:') && ll.bassBefore) {
        const rec = { id: ll.id, title: String(ll.title).slice(0, 60), before: String(ll.bassBefore).slice(0, 60), backRef: ll.backRef ?? null };
        if (!cur || cur.id !== rec.id || cur.title !== rec.title || cur.before !== rec.before || cur.backRef !== rec.backRef) writePendingRecord({ ...rec, at: iso() });
      } else if (cur) writePendingRecord(null);
    }

    // The close question (main asks while undecided) and "Go back to the app". The record names the way
    // back that is on screen (N), and is sent only while the Orba reports the new sound or its name is
    // not known (L). Sent again whenever it changes (derive calls this: battery, latch, first-time state).
    let pendingSent = 'null';
    function syncPending() {
      const s = store.get(), ll = s.addSound?.lastLoad;
      const bn = knownBass(s);
      const want = undecided(ll) && ll.bassBefore && !(bn && norm(bn) !== norm(ll.title))
        ? { id: ll.id ?? null, title: String(ll.title).slice(0, 60), before: String(ll.bassBefore).slice(0, 60), way: wayNow(s) || 'putBack' } : null;
      keepPendingRecord(ll);
      const key = JSON.stringify(want);
      if (key === pendingSent) return;
      pendingSent = key;
      try { host.setPendingBass?.(want)?.catch?.(e => log(`pending bass: ${e?.message || e}`)); } catch (e) { log(`pending bass: ${e?.message || e}`); }
    }
    try {
      host.onShowPutBack?.(() => {
        // R: the button the close question named (the stock Bass, or Put back). My sounds (D7: the Sounds view
        // in mode 'mine', where DECIDE covers every place) is shown only when it is not the screen already
        // (a new mount would drop the focus).
        const s = store.get();
        focusTarget = focusTargetFor(wayNow(s));
        if (!mineShown(s)) { try { ctx.showSounds?.('mine'); } catch (e) { log(`show put back: ${e?.message || e}`); } }
        setA({ focusSeq: (A().focusSeq || 0) + 1 });
      });
    } catch (e) { log(`onShowPutBack: ${e?.message || e}`); }
    // On start: a sound of this app that the Orba reports as the Bass, never kept, is undecided again.
    let startChecked = false;
    function checkStartUndecided() {
      if (startChecked || !listLoaded) return;
      const s = store.get();
      if (s.device?.status !== 'ready' || jobBusy(s)) return;
      const bn = s.device?.state?.bassName;
      if (!bn) return;
      // A load cut off by a close or crash (B) may be of a Connect sound: wait until those are listed,
      // unless the marker's name is one of this app's own rows.
      if (leftoverLoad && !connectScanned && leftoverLoad.ids.some(id => id.startsWith('connect:')) && !A().mySounds.some(r => leftoverLoad.ids.includes(r.id))) return;
      startChecked = true;
      if (A().lastLoad) return;
      // A load the app was closed in (the leftover marker): if the Orba now reports that sound, it is
      // an unclear load, undecided (Keep, or put the old Bass back). App rows and Connect rows alike.
      const cut = leftoverLoad ? A().mySounds.find(r => leftoverLoad.ids.includes(r.id) && norm(r.title) === norm(bn)) || null : null;
      // "Again": the app loaded it (loadedAt, or the way back written before a load that was cut off).
      const row = cut || A().mySounds.find(r => r.source === 'app' && norm(r.title) === norm(bn) && !r.keptAt && (r.loadedAt || r.bassBefore));
      if (!row) {
        // M: a Connect sound left undecided by "Close, and decide next time": asked again while the
        // Orba reports it; another Bass now means it was decided meanwhile.
        const rec = readPendingRecord();
        if (!rec) return;
        if (norm(rec.title) !== norm(bn)) { writePendingRecord(null); return; }
        const k = rec.backRef ? backKindOf(rec.backRef) : null;
        setA({ lastLoad: { id: rec.id, title: rec.title, bassBefore: rec.before, backKind: k, backRef: k ? rec.backRef : null, decision: null, at: 0, restored: true } });
        syncPending();
        log(`start: ${rec.title} (made in Artiphon Connect) is the Bass sound and was not kept; undecided again`);
        return;
      }
      const kind = row.bassBefore ? backKindOf(row.backRef) : null;
      // cut (F8): DECIDE says the app was closed while it loaded, never that the Orba did not answer.
      setA({ lastLoad: { id: row.id, title: row.title, bassBefore: row.bassBefore || '', backKind: kind, backRef: kind ? row.backRef : null, decision: null, at: 0, restored: true, ...(cut ? { unclear: true, cut: true } : {}) } });
      syncPending();
      log(`start: ${row.title} is the Bass sound and was not kept${cut ? ' (the app was closed while it loaded)' : ''}; undecided again`);
    }
    // One spoken reminder after 45 minutes with no input while undecided.
    let lastInput = Date.now();
    try {
      for (const ev of ['keydown', 'pointerdown']) globalThis.addEventListener?.(ev, () => { lastInput = Date.now(); }, true);
    } catch { /* no window */ }
    const remindTimer = setInterval(() => {
      const ll = A().lastLoad;
      if (!undecided(ll) || ll.reminded || Date.now() - lastInput < REMIND_MS) return;
      // L: only while the Orba reports the new sound (or its name is not known).
      const bn = knownBass();
      if (bn && norm(bn) !== norm(ll.title)) return;
      setA({ lastLoad: { ...ll, reminded: true } });
      // R: it names the way back on screen.
      ui.status(remindText(ll, wayNow()), 'warn', { speak: 'now' });
    }, 60000);
    remindTimer?.unref?.();

    // ---- read-only checks: "Check <title> on the Orba" -------------------------------------------------
    /** One verifyOnOrba run with the job, busy and keep-awake around it. -> { ok, res, err } */
    async function runVerify({ row, sound, plan, doneText = null, onDone = null }) {
      const title = row.title;
      lastRun = { rowId: row.id, kind: 'verify', title };
      setJob({ ...idleJob(), phase: 'checking', kind: 'verify', current: { id: row.id, title },
        progress: { ...progressView({ phase: 'check', label: `Checking ${title} on the Orba…` }), text: `Checking ${title} on the Orba…` } });
      setBusy(`Checking ${title} on the Orba`);
      keepAwake(true);
      ui.status(`Checking ${title} on the Orba. Only reading, nothing is written.`);
      let res = null, err = null;
      try {
        if (typeof transfer.verifyOnOrba !== 'function') throw own('Checking a sound on the Orba is not ready in this window yet. Restart the app.');
        res = await transfer.verifyOnOrba(sound, { consent: { kind: 'verify', presetName: plan.preset.name, at: Date.now() }, expectedVersion: expectedVersion(), onStep: stepper() });
      } catch (e) {
        log(`verify ${title}: ${e?.message || e}`);
        err = e;
      } finally {
        setBusy(null);
        keepAwake(false);
        // L2: the caller's record of a pass goes first, while the job still shows checking (as runLoad's
        // onLoaded): the first screen after the job is then the next step's, never this step's again for a moment.
        if (onDone) {
          try { onDone({ ok: !err && res?.ok === true && allVerified(res, plan) && controlBack(res), res, err }); } catch (e) { log(`onDone: ${e?.message || e}`); }
        }
        setJob({ phase: 'idle' });
        syncLatch();
      }
      const ok = !err && res?.ok === true && allVerified(res, plan) && controlBack(res);
      const fp = err?.details?.firstProblem || null;
      if (err?.kind === 'version') noteOrbaChanged();
      if (ok) {
        // D6: a Connect sound checked on the Orba is On your Orba (its record keeps it after a restart).
        if (row.source === 'connect' && row.fileName) { connectOnOrba.add(row.fileName); writeConnectRecord(row.fileName, { checkedAt: iso(), awayCheckedAt: null }); }
        // SPEC 4.2: every file is on the Orba, byte for byte, whatever the place was (found, not found, sent).
        else if (row.source === 'app') await update(row.id, { installedAt: iso(), lastResult: 'on the Orba', awayCheckedAt: null, foundAt: null });
        listNotFound.delete(row.id); listNotComplete.delete(row.id);
        // D3: every file is there: its bytes count toward the 200 MB.
        ledgerSet(row.id, plan.totalBytes);
        const text = doneText || `${title} on your Orba matches the copy on this PC.`;
        setJob({ progress: doneProgress(text) });
        ui.status(text);
      } else {
        if (row.source === 'connect' && row.fileName && fp) connectOnOrba.delete(row.fileName);
        // A sound that did not work keeps that mark: never 'incomplete', never "Finish sending".
        const failedRow = row.source === 'app' && loadFailed(row);
        if (row.source === 'app' && fp?.kind === 'missing' && !failedRow) await update(row.id, { lastResult: 'incomplete' });
        let pe;
        // O: read everything, but the hold saw an unexpected reply: neither a replug nor Check the
        // Orba brings control back (nothing is latched), a restart of the app does.
        if (!err && !controlBack(res)) { noteNoControl(); pe = noControlVerify(); }
        else if (!err) pe = { text: `The check of ${title} did not read every file.`, next: 'Nothing was written. Press it again.' };
        else if (fp?.kind === 'missing') pe = { text: `${title} is not complete on your Orba.`, next: row.source === 'app' && !failedRow ? `Press ${finishName(title)}.` : 'Nothing was written.' };
        else if (fp?.kind === 'differs') pe = { text: `A file of ${title} on the Orba is not the same as the copy on this PC.`, next: 'Nothing was written or loaded.' };
        else pe = plainError(err);
        showError(pe);
      }
      memVer++;
      await refreshList().catch(() => {});
      return { ok, res, err, firstProblem: fp };
    }
    async function verifyRow(args = {}) {
      const s0 = store.get();
      const row = args?.id ? rowById(args.id) : rowById(s0.addSound.selected);
      const why = verifyBlocker(s0, env(s0), row);
      if (why) throw own(why);
      let sound, plan;
      try { sound = await readRowSound(row); plan = transfer.planSound(sound); } catch (e) {
        log(`verify read ${row.id}: ${logSafe(e)}`);
        showErrorFor('verify', row, { text: 'The copy of this sound on this PC could not be read. Nothing was checked.', next: 'Make the sound again from its sound file.' });
        return false;
      }
      const ok = await confirmHere({ title: `Check ${row.title} on your Orba?`, lines: ['This only reads. Nothing is written.'], confirmLabel: 'Check it' });
      if (!ok) { ui.status('Cancelled. Nothing was checked.'); return false; }
      const why2 = verifyBlocker(store.get(), env(), rowById(row.id));
      if (why2) { ui.status(why2, 'warn'); return false; }
      await runVerify({ row, sound, plan });
      return true;
    }

    async function check() {
      const s0 = store.get();
      const why = checkBlocker(s0, env(s0));
      if (why) throw own(why);
      lastRun = { rowId: null, kind: 'check', title: null };
      setJob({ ...idleJob(), phase: 'checking', kind: 'check',
        progress: { ...progressView({ phase: 'check', label: 'Checking the Orba…' }), text: 'Checking the Orba…' } });
      // The close question names what runs (its detail line is never empty while the page asks to stay).
      setBusy('Checking the Orba');
      ui.status('Checking the Orba. Only reading, nothing is written.');
      try {
        const hc = await transfer.healthCheck({ consent: { kind: 'check', at: Date.now() }, onStep: stepper() });
        setA({ lastCheck: { at: Date.now(), result: 'ok' } });
        syncLatch();
        const clear = !transfer.stopped;
        // L: the check read the Orba again; its Bass name settles an undecided load once the job ends.
        if (clear) bassFresh = true;
        // B3: the check read the Bass name: that sound was the Bass just now.
        if (hc?.bassName) noteLastBass([hc.bassName]);
        const text = clear ? 'The Orba answered. Sending and loading are on again.' : 'The Orba answered, but sending stays paused.';
        setJob({ progress: { ...progressView({ phase: 'done', bytesDone: 1, bytesTotal: 1 }), done: true, error: !clear, text } });
        ui.status(clear ? text : `${text} Unplug the Orba’s USB cable, plug it back in, then press Check the Orba.`, clear ? 'info' : 'warn');
      } catch (e) {
        log(`check: ${e?.message || e}`);
        // The check's own reads got no answer: the next step is a replug (spec §4: still no answer
        // after the R1 GETs), as the read-only reason says, not another wait and check.
        const noAnswer = !e?.own && e?.kind !== 'refused' &&
          (['timeout', 'watchdog'].includes(e?.kind) || /did not answer|no reply|time(d)? ?out/i.test(e?.message || ''));
        // O: the reads passed but the hold saw a bad reply, so the Orba stays read-only. A replug does
        // not bring control back; a restart of the app does. Kept until then: a later check is refused
        // by the read-only mode, and must not send the user round the same loop again.
        const noControl = !noAnswer && (/control did not come back/i.test(e?.message || '') || A().lastCheck?.result === 'noControl');
        setA({ lastCheck: { at: Date.now(), result: noAnswer ? 'noAnswer' : noControl ? 'noControl' : 'refused' } });
        showError(noAnswer ? { text: 'The Orba did not answer the check.', next: 'Unplug the Orba’s USB cable, plug it back in, then press Check the Orba.' }
          : noControl ? { ...NO_CONTROL_CHECK } : plainError(e));
      } finally {
        setBusy(null);
        setJob({ phase: 'idle' });
        syncLatch();
      }
    }

    async function trash() {
      const s0 = store.get();
      const row = rowById(s0.addSound.selected);
      const why = trashBlocker(s0, row);
      if (why) throw own(why);
      const ok = await confirmHere({
        title: `Move ${row.title} to the Recycle Bin?`,
        body: 'It is not on your Orba. You can make it again from its sound file.',
        confirmLabel: 'Move to the Recycle Bin', cancelLabel: 'Keep it',
      });
      if (!ok) { ui.status('Cancelled. The sound was kept.'); return false; }
      if (jobBusy(store.get())) { ui.status(BUSY_TEXT, 'warn'); return false; }
      // F: its files stay on the Orba, so its bytes stay counted (the ledger keeps them after the row is gone).
      if (row.source === 'app' && countedOnOrba(row)) ledgerSet(row.id, row.totalBytes);
      try { await host.sounds.trash(row.id); } catch (e) {
        log(`trash ${row.id}: ${logSafe(e)}`);
        ui.status('The sound could not be moved to the Recycle Bin.', 'error');
        return false;
      }
      const i = A().mySounds.findIndex(r => r.id === row.id);
      const rest = A().mySounds.filter(r => r.id !== row.id);
      await refreshList({ select: (rest[Math.min(i, rest.length - 1)] || null)?.id ?? null });
      ui.status(`Moved ${row.title} to the Recycle Bin.`);
      return true;
    }

    function select(id) {
      const rows = A().mySounds;
      const r = rows.find(x => x.id === id);
      if (!r) throw own('That sound is not in My sounds.');
      setA({ selected: id, page: pageOf(rows, id) });
      ui.status(`${r.title}. ${r.state}.`);
    }
    const pages = () => Math.max(1, Math.ceil(A().mySounds.length / pageSize));
    function turnPage(dir) {
      const n = pages();
      const page = (A().page + dir + n) % n;
      const first = A().mySounds[page * pageSize];
      setA({ page, selected: first?.id ?? A().selected });
      ui.status(`My sounds, page ${page + 1} of ${n}.`);
    }

    // ---- B1, SPEC 4.3: List what is on my Orba… (read-only) ---------------------------------------------
    /** The PC copy's settings file of a row (the listing compares names with it): never the sound files. */
    async function readRowPreset(row) {
      if (row.source === 'connect') {
        const pr = await host.readLibraryBytes('bass', row.fileName);
        if (!pr?.bytes || pr.root !== 'user') throw new Error(`${row.fileName} is not in the Artiphon user folder`);
        return { presetName: row.fileName, presetBytes: toU8(pr.bytes) };
      }
      const r = await host.sounds.read(row.id);
      if (!r?.presetBytes || !r.presetName) throw new Error('The copy of this sound on this PC could not be read.');
      return { presetName: r.presetName, presetBytes: toU8(r.presetBytes) };
    }
    /**
     * List what is on my Orba… (addsound.listOrba): one confirm, then soundtransfer.listOnOrba in its own
     * held, read-only session. Once control is back it records the content version and port layout (orbaSeen),
     * carries the old first-load counts to a new version (carryCounts), records what it found row by row
     * (recordListing, A10: awayCheckedAt, foundAt, the ledger; D1: it never writes to the Orba) and says what it
     * found. A listing that stopped latches like a stopped check; one that ends without control changes nothing.
     */
    async function checkOrba() {
      const s0 = store.get();
      const why = listBlocker(s0, env(s0));
      if (why) throw own(why);
      ctx.engines.library?.stopAudition?.();
      stopPreview();
      // It only reads: its Yes ("List it") is not red (P1 check).
      const ok = await confirmHere({ title: LIST_CONFIRM.title, lines: [...LIST_CONFIRM.lines], confirmLabel: LIST_CONFIRM.confirmLabel, cancelLabel: LIST_CONFIRM.cancelLabel, danger: false });
      if (!ok) { ui.status('Cancelled. Nothing was read.'); return false; }
      const s1 = store.get();
      const why2 = listBlocker(s1, env(s1));
      if (why2) { ui.status(why2, 'warn'); return false; }
      const rows = [];
      for (const r of A().mySounds) {
        try { rows.push({ id: r.id, ...(await readRowPreset(r)) }); }
        catch (e) { log(`list read ${r.id}: ${logSafe(e)}`); rows.push({ id: r.id, presetName: '', presetBytes: null }); }
      }
      lastRun = { rowId: null, kind: 'list', title: null };
      setJob({ ...idleJob(), phase: 'listing', kind: 'list', current: { id: null, title: '' },
        progress: { ...progressView({ phase: 'check', label: `${LISTING_TITLE}…` }), text: `${LISTING_TITLE}…` } });
      setBusy(LISTING_TITLE);
      keepAwake(true);
      ui.status(`${LISTING_TITLE}. ${LISTING_TEXT}`);
      let res = null, err = null, news = false;
      try {
        res = await transfer.listOnOrba(rows, { consent: { kind: 'list', at: Date.now() }, onStep: stepper() });
      } catch (e) {
        log(`list: ${e?.message || e}`);
        err = e;
      } finally {
        setBusy(null);
        keepAwake(false);
        // The version read, before the job shows idle: the first screen after it is the one it opens.
        if (!err && res?.version) {
          const before = readOrbaSeen(), layout = currentLayout();
          news = !before || before.contentVersion !== res.version || (before.layout ?? null) !== (layout ?? null);
          // P2 check H: recorded only when control came back. A listing that cannot confirm it leaves orbaSeen and
          // the changed mark as they were, so the next listing still sees the news (counts carried, the new line).
          if (controlBack(res)) {
            if (news) writeOrbaSeen({ layout, contentVersion: res.version, at: iso() });
            orbaChanged = false;
          }
          setA({ lastList: { at: iso(), version: res.version, complete: !!res.complete, unnamedFolders: Number(res.unnamedFolders) || 0,
            rows: (res.rows || []).map(x => ({ id: x.id, result: x.result ?? null, found: x.found ?? null, of: x.of ?? null })) } });
          bump();
        }
        setJob({ phase: 'idle' });
        syncLatch();
      }
      if (err) {
        showError(!err.details?.stopped && /control did not come back/i.test(err?.message || '') ? noControlVerify() : plainError(err));
        return false;
      }
      if (!res?.version) {
        showError({ text: 'The content version of your Orba could not be read.', next: 'Try again in a moment.' });
        return false;
      }
      // P1 check: the hold ended, but control did not come back. The list is not trusted: no record changes.
      if (!controlBack(res)) { noteNoControl(); showError(noControlVerify()); return false; }
      if (news) await carryCounts(res.version);
      const { changed } = await recordListing(res, { news });
      const k = (res.rows || []).filter(x => x.result === 'all').length;
      const n = Number(res.unnamedFolders) || 0;
      const gone = changed.length === 1 ? notFoundNowText(changed[0]) : changed.length ? `${changed.length} of your sounds were not found: they are now On this PC only.` : '';
      const listed = `Listed just now: ${plural(k, 'of your sounds', 'of your sounds')} ${k === 1 ? 'is' : 'are'} on your Orba.`;
      const text = [news ? LIST_NEW_TEXT : '', listed, gone,
        n ? `${plural(n, 'sound folder')} on your Orba ${n === 1 ? 'is' : 'are'} not in My sounds.` : '',
      ].filter(Boolean).join(' ');
      // MINE's result line shows one sentence (SPEC 4.1): a changed record first, then a new Orba, then the count.
      setA({ lastList: { ...(A().lastList || {}), text, line: gone || (news ? LIST_NEW_TEXT : listed) } });
      setJob({ progress: doneProgress(text) });
      ui.status(text);
      ctx.engines.earcons?.play?.('ok');
      return true;
    }
    /**
     * A10 (SPEC 4.3): what a listing that got its version records, row by row. A run that did not list
     * every folder to its end (complete false) changes nothing. news: the version or the layout is new.
     *  - news: no record says less is on the Orba; rows not found show "Not found on this Orba" for this
     *    session only;
     *  - same version, complete: a row with nothing on the Orba gets awayCheckedAt, lastResult 'not on the
     *    Orba', installedAt cleared, and leaves the space ledger; it is then On this PC only;
     *  - any completed run: an app row on this PC only with files found gets foundAt and is counted;
     *  - a row elsewhere with only part found (some, odd) shows "Not complete on your Orba" this session.
     * -> { changed: [titles that became On this PC only] }.
     */
    async function recordListing(res, { news }) {
      const changed = [];
      listNotFound = new Set();
      listNotComplete = new Set();
      if (!res?.complete) { await refreshList().catch(() => {}); return { changed }; }
      const at = iso();
      for (const x of res.rows || []) {
        const row = rowById(x.id);
        if (!row || !x.result) continue;
        const st = rowState(row, bassNow());
        const place = st.recordKey || st.key;
        if (x.result === 'none') {
          if (place === 'pc' || (row.source === 'connect' && place === 'connect')) {
            // Already On this PC only (or a Connect sound not checked here). A found one whose files are gone now
            // (same version) is recorded so: the Recycle Bin is offered again.
            if (!news && row.source === 'app' && st.found) { await update(row.id, { awayCheckedAt: at }); ledgerDrop(row.id); changed.push(row.title); }
            continue;
          }
          if (news) { listNotFound.add(row.id); continue; }
          if (row.source === 'app') await update(row.id, { awayCheckedAt: at, lastResult: 'not on the Orba', installedAt: null });
          else if (row.fileName) { writeConnectRecord(row.fileName, { awayCheckedAt: at }); connectOnOrba.delete(row.fileName); }
          ledgerDrop(row.id);
          changed.push(row.title);
        } else if (row.source === 'app' && place === 'pc') {
          // Files of a sound the record says is on this PC only: saved, so the Recycle Bin stays hidden.
          await update(row.id, { foundAt: at });
          ledgerSet(row.id, row.totalBytes);
        } else if (x.result === 'some' || x.result === 'odd') listNotComplete.add(row.id);
      }
      await refreshList().catch(() => {});
      return { changed };
    }
    /** SPEC 7 item 3: the first-load record before versions were known counts for this version when the latest backup is of it. */
    async function carryCounts(version) {
      if (!persist) return;
      let backupVersion = null;
      try {
        const b = await host.backup?.latest?.();
        if (b?.id && !b.simulated) backupVersion = versionOfBytes((await host.backup.read(b.id, 'files/temari_factory_content_version.txt'))?.bytes);
      } catch (e) { log(`backup version: ${e?.message || e}`); }
      const next = carryLoadedCounts({ loadedCounts: settingsNow().loadedCounts, loadedCountsBy: loadedCountsBy() }, version, backupVersion);
      if (next) saveSetting('loadedCountsBy', cleanLoadedCountsBy(next));
    }
    // ---- F3: the checklist's own refreshes (Artiphon Connect, the backup) ---------------------------
    let shown = false, refreshTimer = null;
    async function refreshConnect() {
      if (typeof host.connectCheck !== 'function') return;
      let open = null;
      try { open = (await host.connectCheck()) || null; } catch (e) { log(`connect check: ${e?.message || e}`); return; }
      const was = connectState.open;
      connectState = { open, at: Date.now() };
      memVer++;
      derive();
      // The refresh never writes the status line itself; only an item turning not-ok is said, once.
      if (open && !was && shown) ui.status(connectUnchecked(open) ? CONNECT_UNCHECKED_WHY : 'Artiphon Connect is open. Close it before you send or load a sound.', 'warn');
    }
    async function refreshBackup() {
      if (typeof host.backup?.latest !== 'function') return;
      try { backupInfo = (await host.backup.latest()) || null; } catch (e) { log(`backup: ${e?.message || e}`); backupInfo = null; }
      bump();
    }
    // D7: the Connect timer and the backup refresh run while My sounds is shown (the Sounds view in mode
    // 'mine'), and stop when either changes (the subscription to ui covers ui.soundsMode).
    const onView = s => {
      const on = mineShown(s);
      if (on === shown) return;
      shown = on;
      clearInterval(refreshTimer);
      refreshTimer = null;
      if (!on) return;
      refreshConnect();
      refreshBackup();
      refreshTimer = setInterval(() => { if (!jobBusy(store.get())) refreshConnect(); }, 10000);
      refreshTimer?.unref?.();
    };
    store.subscribe(onView, ['ui']);
    refreshBackup().catch(() => {});

    function tick(args = {}) {
      ticked = typeof args?.ticked === 'boolean' ? args.ticked : !ticked;
      bump();
      ui.status(ticked ? 'Ticked: all four are true for this session.' : 'The tick is off.');
    }
    function setPanel(panel) {
      if (!PANELS.includes(panel)) throw own('That panel does not exist.');
      const a = A();
      const patch = { panel };
      // The Help panel opens at a section once (after a sound did not work); leaving it ends that.
      if (a.panel === 'help' && panel !== 'help' && a.helpSection) patch.helpSection = null;
      setA(patch);
      ui.status(`${PANEL_NAMES[panel]}.`);
    }

    // ---- F5: problem report ------------------------------------------------------------------------
    const cap = t => { const s = String(t ?? ''); return s.length > 1_900_000 ? s.slice(-1_900_000) : s; };
    async function reportFiles() {
      let manifests = [];
      try { manifests = (await host.sounds.list()) || []; } catch (e) { manifests = [{ error: logSafe(e) }]; }
      const mf = manifests.map(x => {
        const m = x?.manifest ? JSON.parse(JSON.stringify(x.manifest)) : null;
        if (m && m.source && typeof m.source === 'object') m.source = { ...m.source, name: '(left out)' };
        else if (m && typeof m.source === 'string') m.source = '(left out)';
        return x?.manifest ? { id: x.id, manifest: m } : x;
      });
      let marker = null;
      try { marker = await host.transferState?.get?.() ?? null; } catch (e) { marker = { unreadable: logSafe(e) }; }
      const a = A();
      const state = {
        at: iso(), simulated: !!flags.mock, mockGates: !!flags.mockGates, realOrba, layout: currentLayout(),
        // B1, B3, D6: what this app knows of the Orba and of each sound on it.
        orbaSeen: readOrbaSeen(), orbaChanged, connectSounds: readConnectSounds(), loadedCountsBy: loadedCountsBy(),
        checklist: a.checklist, latch: a.latch, stoppedRun: a.stoppedRun, lastList: a.lastList,
        lastCheck: a.lastCheck, recovery: a.recovery, lastLoad: a.lastLoad, transferRate: savedRate(),
        job: { phase: a.job.phase, kind: a.job.kind, error: a.job.error }, transferStopped: transfer.stopped || null,
      };
      return [
        { name: 'engine-log.txt', text: cap(logLines.join('\n')) },
        { name: 'device-modes.txt', text: cap(modeLog.join('\n')) },
        { name: 'transfer-marker.json', text: cap(JSON.stringify(marker, null, 1)) },
        { name: 'my-sounds.json', text: cap(JSON.stringify(mf, null, 1)) },
        { name: 'checks-and-orba.json', text: cap(JSON.stringify(state, null, 1)) },
      ];
    }
    async function report() {
      if (jobBusy(store.get())) throw own(BUSY_TEXT);
      if (typeof host.saveReport !== 'function') throw own('Saving a problem report is not ready in this window. Restart the app.');
      const ok = await confirmHere({
        title: 'Save a problem report?',
        lines: [
          'It goes into a new folder on this PC, and the folder opens. Nothing is uploaded.',
          'It holds the app’s recent log, the Orba’s mode changes, the state of the last transfer, the details of your sounds (not the names of your audio files), what this app knows of your Orba and the checks before a change.',
          'The app also adds its newest 3 transfer records and its version. The transfer records hold parts of the sound data and the names of files on the Orba.',
        ],
        confirmLabel: 'Save the report',
      });
      if (!ok) { ui.status('Cancelled. No report was saved.'); return false; }
      if (jobBusy(store.get())) { ui.status(BUSY_TEXT, 'warn'); return false; }
      let out;
      try { out = await host.saveReport({ files: await reportFiles() }); } catch (e) {
        log(`report: ${logSafe(e)}`);
        ui.status('The problem report could not be saved.', 'error');
        return false;
      }
      ui.status(out?.dir ? `Saved a problem report on this PC: ${out.dir}. Nothing was uploaded.` : 'Saved a problem report on this PC. Nothing was uploaded.');
      return true;
    }

    // ---- F8: where am I ----------------------------------------------------------------------------
    // E1: the mounted My sounds frame hands in its own "where am I" line (setWhere); while it is shown
    // (D7: the Sounds view in mode 'mine') it is what the I key and the Where am I button say. Elsewhere
    // describeState says it.
    let whereFn = null;
    // P3 (SPEC 3.4): the mounted grid hands in its own line too (setGridWhere): the page, the chosen sound and
    // what Load's spot does, or the full reason it is hidden. Said after "Sounds screen." and any job.
    let gridWhereFn = null;
    function say() {
      // While a confirm is open it is said again (ui.status 'now' re-speaks the dialog).
      const c = (() => { try { return ui.confirmOpen?.() || null; } catch { return null; } })() || openConfirm;
      if (c) { ui.status(c.text || c.title, 'info', { speak: 'now' }); return; }
      const s = store.get();
      if (whereFn && mineShown(s)) {
        let line = '';
        try { line = String(whereFn() ?? '').trim(); } catch (e) { log(`where: ${e?.message || e}`); }
        if (line) { ui.status(line, 'info', { speak: 'now' }); return; }
      }
      if (gridWhereFn && s?.ui?.view === 'sounds' && !mineShown(s)) {
        let line = '';
        try { line = String(gridWhereFn() ?? '').trim(); } catch (e) { log(`grid where: ${e?.message || e}`); }
        if (line) { ui.status(`${describeState(s)} ${line}`, 'info', { speak: 'now' }); return; }
      }
      ui.status(describeState(s), 'info', { speak: 'now' });
    }

    // ---- the Orba was unplugged and plugged in again (the health check after a stop needs it) --
    // Only a disconnect after the Orba was ready counts: the 'searching' at app start (no Orba seen
    // yet) followed by the first 'ready' is not a replug.
    let seenReady = device.status === 'ready', gone = false;
    device.on('status', st => {
      if (st === 'searching') {
        if (!seenReady) return;   // the start of the app, not a disconnect
        gone = true;
        goneSeq += 1;   // B3: a load compares it across its run: an unplug in between makes it unclear, never failed
        // D: the tick says the cable stays put; an unplug ends it.
        const wasTicked = ticked;
        if (wasTicked) { ticked = false; bump(); }
        if (wasTicked && realOrba) ui.status(UNPLUG_TICK_TEXT, 'warn');
      } else if (st === 'ready') {
        seenReady = true;
        if (!gone) return;
        gone = false;
        try { transfer.noteReconnected?.(); } catch (e) { log(`noteReconnected: ${e?.message || e}`); }
        const lc = A().lastCheck;
        if (lc?.result === 'noAnswer' && !lc.replugged) setA({ lastCheck: { ...lc, replugged: true } });
        syncLatch({ tell: false });
      }
    });
    // ---- derived state: the checklist, the recovery steps ------------------------------------------
    let recoveryTimer = null, deriving = false;
    function bump() { memVer++; derive(); }
    function derive() {
      if (deriving) return;
      deriving = true;
      try {
        // L: a Bass change seen while a job ran or a stop was latched is settled once that ends.
        settleDecision();
        const s = store.get(), a = s.addSound;
        if (!a) return;
        const pf = preflightNow(s);
        // gated: the checklist is a gate here (realOrba), not information only.
        const checklist = { auto: pf.auto, tick: pf.tick, spaceUsed: pf.spaceUsed, spaceLimit: pf.spaceLimit, backup: pf.backup, gated: realOrba };
        const now = Date.now();
        const backWay = wayNow(s);
        const recovery = recoverySteps({ ...s, addSound: { ...a, checklist, backWay } }, now);
        const patch = {};
        if (!same(a.checklist, checklist)) patch.checklist = checklist;
        if (a.backWay !== backWay) patch.backWay = backWay;
        if (!same(a.recovery, recovery)) patch.recovery = recovery;
        if (!recovery && !a.latch && a.stoppedRun) patch.stoppedRun = null;
        if (a.pageSize !== pageSize) patch.pageSize = pageSize;
        if (Object.keys(patch).length) setA(patch);
        // The 10 s wait ends on its own: repaint the recovery steps then.
        const end = a.latch ? (Number(a.latch.endedAt) || 0) + RECOVERY_WAIT_MS : 0;
        if (end > now && !recoveryTimer) {
          recoveryTimer = setTimeout(() => { recoveryTimer = null; derive(); }, end - now + 25);
          recoveryTimer?.unref?.();
        }
      } finally { deriving = false; }
      // N: the close question's record follows the way back on screen (battery, latch).
      syncPending();
    }
    store.subscribe(() => derive(), ['addSound', 'device', 'looper', 'settings', 'library']);

    // ---- actions ---------------------------------------------------------------------------
    const def = d => actions.define({ group: 'My sounds', ...d });
    const draftOf = s => s.addSound?.draft || {};
    const selOf = s => rowById(s.addSound?.selected);
    const quiet = fn => async (...a) => {   // job actions report through job.error; nothing raw reaches the status line
      try { return await fn(...a); } catch (e) { log(e?.message || e); ui.status(plainOrSelf(e), 'warn'); return false; }
    };
    const plainOrSelf = e => { if (e?.own) return e.message; const p = plainError(e); return `${p.text} ${p.next}`; };
    const recoveryRow = s => { const n = s.addSound?.recovery?.next; return n?.id === NEXT_ID.resume && n.args?.id ? (s.addSound.mySounds || []).find(r => r.id === n.args.id) || null : null; };
    const resumeOk = s => !resumeBlocker(s, env(s), selOf(s)) || (!!recoveryRow(s) && !resumeBlocker(s, env(s), recoveryRow(s)));

    def({ id: 'addsound.drop', label: 'New sound: use a dropped file', external: false, noKey: true, burstMs: 0, run: quiet(args => useBytes(args)) });
    def({ id: 'addsound.clear', label: 'New sound: clear the chosen file', enabled: s => draftOf(s).phase !== 'empty', run: () => clearDraft() });
    def({ id: 'addsound.hear', label: 'Hear it on this PC', burstMs: 500, enabled: s => draftOf(s).phase === 'ready', run: quiet(hear) });
    // Stop hearing never waits for the last press; only the second press of a double click on Hear it (the
    // same spot, now Stop hearing) is dropped (F13), so a double click never starts and stops it at once.
    def({ id: 'addsound.hearStop', label: 'Stop hearing it', burstMs: 0, run: () => {
      const t = pairNow();
      if (hearPairDrops(hearPair.hear, t)) return;
      hearPair.stop = t;
      const was = A().hearing; stopPreview(); ui.status(was ? 'Stopped.' : 'Nothing is playing.');
    } });
    def({ id: 'addsound.lower', label: 'New sound: note one step lower', burstMs: 150, enabled: s => !shiftBlocker(draftOf(s), -1, env(s)), run: quiet(() => moveNote(-1)) });
    def({ id: 'addsound.higher', label: 'New sound: note one step higher', burstMs: 150, enabled: s => !shiftBlocker(draftOf(s), +1, env(s)), run: quiet(() => moveNote(+1)) });
    def({ id: 'addsound.detected', label: 'New sound: back to the detected note', burstMs: 150, enabled: s => !shiftBlocker(draftOf(s), 0, env(s)), run: quiet(() => moveNote(0, true)) });
    def({ id: 'addsound.setName', label: 'New sound: name the new sound', noKey: true, burstMs: 0, run: ({ name, announce } = {}) => setName(name, !!announce) });
    def({ id: 'addsound.send', label: 'Put the new sound on the Orba', external: false, noKey: true, enabled: s => !sendBlocker(s, env(s)), run: quiet(send) });
    def({ id: 'addsound.stop', label: 'Stop sending after this file', burstMs: 0, enabled: stopEnabled, run: () => { setJob({ stopRequested: true }); ui.status(STOP_TEXT); } });
    def({ id: 'addsound.resume', label: 'Finish sending the chosen sound', external: false, noKey: true, enabled: resumeOk, run: quiet(args => resume(args)) });
    def({ id: 'addsound.load', label: 'Use the chosen sound as the Bass sound', external: false, noKey: true, enabled: s => !loadBlocker(s, env(s), selOf(s)), run: quiet(args => load(args?.id || undefined)) });
    def({ id: 'addsound.tryAgain', label: 'Try a sound that did not work again', external: false, noKey: true, enabled: s => !tryAgainBlocker(s, env(s), selOf(s)), run: quiet(args => load(args?.id || undefined, { again: true })) });
    def({ id: 'addsound.hearRow', label: 'Hear the chosen sound on this PC', burstMs: 500, enabled: s => !hearRowBlocker(s, selOf(s)), run: quiet(args => hearRow(args)) });
    def({ id: 'addsound.putBack', label: 'Put the old Bass sound back', external: false, noKey: true, enabled: s => !putBackBlocker(s), run: quiet(putBack) });
    def({ id: 'addsound.keep', label: 'Keep the new sound as the Bass sound', external: false, noKey: true, enabled: s => !keepBlocker(s), run: quiet(keep) });
    def({ id: 'addsound.stockNow', label: 'Use the stock Bass now', external: false, noKey: true, enabled: s => !stockNowBlocker(s), run: quiet(stockNow) });
    def({ id: 'addsound.check', label: 'Check the Orba', external: false, noKey: true, enabled: s => !checkBlocker(s, env(s)), run: quiet(check) });
    def({ id: 'addsound.verify', label: 'Check the chosen sound on the Orba (only reads)', external: false, noKey: true, enabled: s => !verifyBlocker(s, env(s), selOf(s)), run: quiet(args => verifyRow(args)) });
    def({ id: 'addsound.select', label: 'My sounds: choose a sound', noKey: true, burstMs: 0, run: ({ id } = {}) => select(id) });
    def({ id: 'addsound.pageNext', label: 'My sounds: next page', burstMs: 150, enabled: () => pages() > 1, run: () => turnPage(+1) });
    def({ id: 'addsound.pagePrev', label: 'My sounds: previous page', burstMs: 150, enabled: () => pages() > 1, run: () => turnPage(-1) });
    def({ id: 'addsound.trash', label: 'Move the chosen sound to the Recycle Bin', external: false, noKey: true, enabled: s => !trashBlocker(s, selOf(s)), run: quiet(trash) });
    def({ id: 'addsound.openFolder', label: 'Open the folder with your sounds', run: async () => {
      try { await host.sounds.openFolder(); ui.status('Opened the folder with your sounds.'); } catch (e) { log(`open folder: ${logSafe(e)}`); ui.status('The folder could not be opened.', 'warn'); }
    } });
    def({ id: 'addsound.panel', label: 'New sound: show a panel', external: false, noKey: true, burstMs: 150, run: quiet(({ panel } = {}) => setPanel(panel)) });
    def({ id: 'addsound.tick', label: 'Check four things: all four are true', external: false, noKey: true, burstMs: 800, run: args => tick(args) });
    def({ id: 'addsound.listOrba', label: LIST_ORBA_LABEL, external: false, noKey: true, enabled: s => !listBlocker(s, env(s)), run: quiet(checkOrba) });
    def({ id: 'addsound.report', label: 'Save a problem report', external: false, noKey: true, enabled: s => !jobBusy(s), run: quiet(report) });
    def({ id: 'addsound.say', label: 'Say where I am and what comes next', keys: ['KeyI'], burstMs: 500, run: () => say() });

    /**
     * Why an Add sound action is not available right now (plain text), or null. args are the button's
     * own (U): Finish sending with { id } explains that row, without it the chosen one. The action's
     * enabled rule stays the OR of both rows, for the Remote and key callers. Use and Check with { id }
     * explain that row too (E2); without it, the chosen one.
     */
    function whyNot(id, args = {}) {
      const s = store.get(), e = env(s), d = draftOf(s), row = selOf(s);
      const pick = args?.id ? rowById(args.id) : row;
      switch (id) {
        case 'addsound.send': return sendBlocker(s, e);
        case 'addsound.stop': return stopEnabled(s) ? null : s.addSound?.job?.stopRequested ? STOP_TEXT : 'Nothing is being sent right now.';
        case 'addsound.load': return loadBlocker(s, e, pick);
        case 'addsound.resume': return resumeBlocker(s, e, resumeRow(s, args));
        case 'addsound.check': return checkBlocker(s, e);
        case 'addsound.verify': return verifyBlocker(s, e, pick);
        case 'addsound.trash': return trashBlocker(s, row);
        case 'addsound.putBack': return putBackBlocker(s, e);
        case 'addsound.keep': return keepBlocker(s) || (keepWait(s.addSound?.lastLoad) ? KEEP_WAIT_TEXT : null);
        case 'addsound.stockNow': return stockNowBlocker(s, e);
        case 'addsound.listOrba': return listBlocker(s, e);
        case 'addsound.tryAgain': return tryAgainBlocker(s, e, pick);
        case 'addsound.hearRow': return hearRowBlocker(s, pick);
        case 'addsound.report': return jobBusy(s) ? BUSY_TEXT : null;
        case 'addsound.lower': return shiftBlocker(d, -1, e);
        case 'addsound.higher': return shiftBlocker(d, +1, e);
        case 'addsound.detected': return shiftBlocker(d, 0, e);
        case 'addsound.hear': return d.phase === 'ready' ? null : 'Choose a sound first.';
        case 'addsound.clear': return d.phase === 'empty' ? 'No sound file is chosen.' : null;
        case 'addsound.pageNext': case 'addsound.pagePrev': return pages() > 1 ? null : 'All your sounds fit on this page.';
        default: return actions.isEnabled(id) ? null : `${actions.get(id)?.label || id} is not available right now.`;
      }
    }

    // B, B3: a load the app was closed in (the marker left on this PC). The assign may have gone out: the
    // load is unclear (unclearAt on its row once listed, never failed), and asked on start once the Orba
    // reports that sound (checkStartUndecided).
    if (leftover?.kind === 'load') {
      const run = runOfMarker(leftover);
      leftoverLoad = { ids: [run.rowId, run.altId].filter(Boolean) };
    }

    // SPEC 7 item 2: the records the removed setup steps left in settings (read only by migrateRecords) become My
    // sounds records, once: the old step 1's Connect sound, the layout seen, a test tone that did not work. A mock run
    // keeps them in memory. Never the Orba; in the sound folders only the failed tone's own record (its sound.json,
    // through sounds.update), never a sound file.
    async function migrateSetupRecords() {
      if (!settingsApi) return;
      let app = [];
      try { app = (await host.sounds.list()) || []; } catch (e) { log(`migrate: ${logSafe(e)}`); return; }
      const m = migrateRecords(settingsNow(), app.map(appRow).filter(Boolean));
      if (!m) return;
      for (const t of m.toneFailures) await update(t.id, t.patch);
      if (m.patch.connectSounds) {
        const next = cleanConnectSounds(m.patch.connectSounds);
        if (persist) saveSetting('connectSounds', next); else connectSoundsMem = next;
      }
      if (m.patch.orbaSeen && persist) saveSetting('orbaSeen', m.patch.orbaSeen);
      if (persist) saveSetting('migratedRecords', 1);
      const what = [m.patch.connectSounds ? 'the Connect sound of the old setup' : '', m.patch.orbaSeen ? 'the port layout' : '',
        m.toneFailures.length ? `${m.toneFailures.length} test tone(s) that did not work` : ''].filter(Boolean);
      if (what.length) log(`migrated from the old setup: ${what.join(', ')}`);
    }
    try { await migrateSetupRecords(); } catch (e) { log(`migrate: ${logSafe(e)}`); }

    onView(store.get());
    syncLatch({ tell: false });   // the device was told about a leftover stop right after init
    refreshList().catch(e => log(`list: ${e?.message || e}`));
    if (connectWanted) scanConnect().catch(e => log(`connect scan: ${e?.message || e}`));

    return {
      transfer, PAGE, MAX_FILE_BYTES, TOO_BIG,
      whyNot, stopPreview, noteText, rangeText, takenBy,
      /** A looper take, scene, replay or port check that is running now (plain text), or null. */
      sideBusy: () => sidePreflight(env()),
      rowById, selectedRow: () => selOf(store.get()), pages,
      /** Read the Connect-made sounds (the first time the screen opens; again when the library changes). */
      ensureConnectScan() { connectWanted = true; scanConnect().catch(e => log(`connect scan: ${e?.message || e}`)); },
      /** The grid's where line while it is mounted (views/sounds.js); -> a function that removes it. */
      setGridWhere(fn) {
        const f = typeof fn === 'function' ? fn : null;
        gridWhereFn = f;
        return () => { if (gridWhereFn === f) gridWhereFn = null; };
      },
      /**
       * E1: the view's "where am I" line (fn() -> text), said by addsound.say while Add sound is the
       * screen and no confirm is open. Returns off(); an off from an earlier mount never removes a newer fn.
       */
      setWhere(fn) {
        const f = typeof fn === 'function' ? fn : null;
        whereFn = f;
        return () => { if (whereFn === f) whereFn = null; };
      },
      /** E5: ask again now whether Artiphon Connect is open ("Check again"); the checklist follows. */
      recheckConnect: () => refreshConnect(),
      /**
       * E6: read the Artiphon library on this PC again (as app.js does at start), then the Connect-made
       * sounds in it ("Look again"). ensureConnectScan alone does nothing once that library was read.
       * -> true when read again; false when this window cannot read it or the read failed (the library
       * in the store is left as it was).
       */
      async rescanLibrary() {
        if (typeof host.scanLibrary !== 'function') return false;
        let lib;
        try { lib = await host.scanLibrary(); } catch (e) { log(`library rescan: ${logSafe(e)}`); return false; }
        store.set({ library: { ...lib, loaded: true } });   // the same as app.js at start
        connectWanted = true;
        try { await scanConnect(); } catch (e) { log(`connect scan: ${e?.message || e}`); }
        return true;
      },
      /** The note the draft claims now, with its sample count. */
      claimed: () => { const d = A().draft; if (d.phase !== 'ready' || !d.analysis?.f0) return null; const f = claimedF0(d.analysis.f0, d.shift); return { f0: f, count: countForF0(f), text: noteText(d.analysis, d.shift) }; },
      refreshList,
      /** My sounds rows per page (the view sets it: 2 in the compact layout, 3 otherwise). */
      setPageSize(n) {
        const k = Math.max(1, Math.min(6, Math.floor(Number(n)) || PAGE));
        if (k === pageSize) return;
        pageSize = k;
        const rows = A().mySounds;
        setA({ pageSize, page: pageOf(rows, A().selected) });
      },
      pageSize: () => pageSize,
      /** The one-shot focus target after "Go back to the app" (addsound.putBack / addsound.stockNow), then null. */
      takeFocusTarget() { const t = focusTarget; focusTarget = null; return t; },
      /** "Where am I" for the current state (the text addsound.say says). */
      describe: () => describeState(store.get()),
      /** The checklist with its allOk / whyNot functions (the store keeps only its data). */
      preflight: () => preflightNow(),
      /** B1: what this app knows of the Orba: orbaSeen, the changed mark, and the `orba` item now. */
      orba: () => ({ seen: readOrbaSeen(), changed: orbaChanged, item: orbaItem(), expectedVersion: expectedVersion() }),
    };
  },
};
