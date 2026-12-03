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
//  - v1: on a real Orba (or --mock --mock-rungs) the five first-time checks (R13, "First time") must
//    pass before any of the user's own sounds is sent or loaded, and every send and load needs the
//    pre-flight checklist ("Before you send"). After a load the user keeps it or puts the old Bass
//    back; closing asks while that is undecided. After a stop, recoverySteps() says what to do next.
//    The app never runs a check, a send or a load by itself.
import stock from '../../core/vendor/stock-library.json' with { type: 'json' };
import { NOTE_NAMES } from '../../core/registers.js';
import { rootOf } from '../../core/scales.js';
import { parseSampleRefs, PRESET_RE } from '../../core/install.js';
import { analyzeSource, buildBassSound, cleanStem, countForF0, f0Range, noteName, MIN_COUNT, MAX_COUNT } from '../../core/soundbuild.js';
import { createSoundTransfer } from '../soundtransfer.js';
import { decodeToMono48k, createPreview, wavSeconds, TOO_LONG } from '../audio.js';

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
export const RESUME_LABEL = Object.freeze({ stopped: 'Finish sending…', pc: 'Send it to the Orba…', connect: 'Finish putting it on the Orba…' });
const buttonName = key => RESUME_LABEL[key].replace(/…$/, '');
/** The writing Connect-row button's name as the view shows it (F7): "Finish putting <title> on the Orba". */
export const connectResumeName = title => `Finish putting ${title} on the Orba`;
/** The read-only row check's button (addsound.verify). */
export const verifyLabel = title => `Check ${title} on the Orba…`;
/** A load refused because files of the sound are not (all) on the Orba (install.js verifyUserPresetOnOrba). */
const NOT_COMPLETE_RE = /is not on the Orba|install (it|the sound) first|is missing on the Orba/i;
const SOUND_ID_RE = /^[A-Za-z0-9]{1,9}_[0-9a-f]{32}$/;   // <stem>_<preset uuid>, as host.sounds stores them
const STOCK_FILE_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}\.artipreset$/;
const BYTES_PER_S = 9500;                                 // write + read-back speed used for "about how long"

// ---- v1 fixed names and texts --------------------------------------------------------------------
export const INCEPTION_NAME = 'INCEPTION';
export const INCEPTION_FILE = 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset';
export const INCEPTION_ID = `connect:${INCEPTION_FILE}`;
export const STOCK_BASS_FILE = 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset';
export const STOCK_BASS_NAME = 'Orba 2 Bass';
export const SPACE_LIMIT = 200e6;                          // "limit 200 MB" (MB as mbText counts them)
export const KEEP_WAIT_MS = 3000;                          // Keep is refused this long after the load result
export const REMIND_MS = 45 * 60 * 1000;                   // one spoken reminder while undecided and idle
export const LOCKED_TEXT = 'Finish the setup first.';
/** Why a send or load is refused after the Orba's port layout changed (an update): Start again is in Help. */
export const LAYOUT_LOCKED_TEXT = 'Your Orba has changed since the setup. Press Start the setup again.';
export const TICK_TEXT = 'First check the four things the app cannot see.';
export const NO_INCEPTION_TEXT = 'INCEPTION was not found in the Artiphon folder on this PC, so the setup cannot start.';
/** Setup 1 found INCEPTION different or missing on a first run: the one step that can change the answer (F10). */
export const INCEPTION_AGAIN_TEXT = 'Put INCEPTION on the Orba again from Artiphon Connect, close Connect, then press Setup 1 again.';
export const MISMATCH_TEXT = 'Your Orba does not have INCEPTION the way this app last saw it. It may be a different or reset Orba. Sending and loading stay off.';
export const KEEP_WAIT_TEXT = 'Try the sound first. Keep is ready in a moment.';
/** First time 4's answers right after the load (or in a click burst): play first. */
export const ANSWER_WAIT_TEXT = 'Play a few notes on the Orba first. The answer is ready in a moment.';
export const NOT_AGAIN_TEXT = 'Do not load the test tone again.';
export const NOT_NEEDED_TEXT = 'Not needed on the simulated Orba.';
/** While First time 4 waits for "I heard it", nothing else that uses the Orba may start. */
export const AWAIT_HEARD_TEXT = 'First say if you heard the test tone (Setup 4).';
/**
 * Other screens' sound changes (a Sounds screen load, the , and . keys, a scene, an Undo of a sound):
 * refused while First time 4 waits for its answer, so the test tone stays the Bass until then (C).
 */
export const heardWaitWhy = s => (s?.addSound?.rungs?.awaitingHeard ? AWAIT_HEARD_TEXT : null);
/** Start again is refused for good once the test tone failed on this Orba (settings.testToneFailed). */
export const RESET_REFUSED_TEXT = 'The test tone did not work on this Orba, so the setup cannot start again. Help says why.';
export const TONE_FAILED_LOCK_TEXT = 'The test tone did not work on this Orba. Help says why.';
/** Why a send, load or resume of the user's own sound is refused once the test tone failed (A): not "do the checks first". */
export const TONE_FAILED_STEPS_TEXT = 'The test tone did not work on this Orba, so your own sounds are not sent or loaded. Help says why.';
export const UNPLUG_TICK_TEXT = 'The Orba was unplugged. You are asked about the four things again before the next send or load.';
/**
 * A transfer that ended without control back and with nothing latched: the hold saw an unexpected
 * reply, and neither a replug nor Check the Orba brings control back. A restart of the app does (E, O).
 */
export const RESTART_TEXT = 'Close the app and start it again.';
// After a restart First time 1 must pass again before First time 2 or 3 can run (First time 5 needs no
// First time 1, and First time 1 is itself the step).
const restartThen = press => (/^Setup [23]$/.test(press)
  ? `Close the app and start it again, then press Setup 1, then ${press} again.`
  : `Close the app and start it again, then press ${press} again.`);
/** First time 2 sent and checked every file, but the release left the Orba read-only. */
export const NO_CONTROL_SEND = Object.freeze({
  text: 'The test tone is on your Orba and every file was checked, but control of the Orba did not come back.',
  next: restartThen('Setup 2'),
});
/** Help: what happened when the test tone failed. This version has no way out of that mark. */
export const TONE_FAILED_HELP = 'The test tone did not work on this Orba, so this app will not load a sound it made on this Orba again. This version of the app has no way to undo that, not even after an Orba update. Sounds made in Artiphon Connect and the stock sounds still work from the Sounds screen.';
/**
 * F5: what made the test tone count as not working, in one plain sentence, from the reason failForGood kept
 * (settings.testToneFailed.why), so an unplug or a close is never taken for the Orba refusing the sound.
 * '' when no reason is kept.
 */
export function toneFailedReason(why) {
  const w = String(why ?? '').trim();
  if (!w) return '';
  if (/did not sound right/i.test(w)) return 'You said the test tone did not sound right.';
  if (/disconnected/i.test(w)) return 'The Orba was unplugged, or went away, while the test tone was tried, so the app counts it as not working.';
  if (/app was closed/i.test(w)) return 'The app was closed while the test tone was loading, so the app counts it as not working.';
  if (/not playing the test tone/i.test(w)) return 'The Orba was not playing the test tone when the app started again, so the app counts it as not working.';
  if (/control did not come back/i.test(w)) return 'Control of the Orba did not come back after the test tone loaded, so the app counts it as not working.';
  return 'The Orba gave no clear answer after the test tone loaded, so the app counts it as not working.';
}
/** F7: the Orba is plugged in, but its first reads got no answer (device status 'error'): only a replug helps. */
export const NO_ANSWER_PLUGGED = 'The Orba did not answer when it was plugged in. Unplug it, then plug it back in.';
const USB_WHY = 'Connect your Orba with USB first.';
/** Why the Orba cannot be used now because of its USB connection: not connected, or connected but not answering. */
export const usbWhy = dv => (dv?.status === 'error' ? NO_ANSWER_PLUGGED : USB_WHY);
/**
 * Help's "After an Orba update" line, said on Help itself: Start again is the button under the Help text,
 * so it is named as it is there, never "in Help" (H3). Never "press Start again" once the test tone failed.
 */
export const updateHelpText = failed => (failed ? TONE_FAILED_HELP
  : 'After any update of the Orba, press Start the setup again, the button under this text. Then do the five setup steps again before you send or load your own sounds.');
/** The test tone names, in order: TestTone1..9, then TestTon10..99 (a stem has at most 9 characters). */
export const TEST_TONE_NAMES = Object.freeze(Array.from({ length: 99 }, (_, i) => (i < 9 ? `TestTone${i + 1}` : `TestTon${i + 1}`)));
const TONE_NAME_RE = /^(TestTone[1-9]|TestTon[1-9][0-9])$/;
export const TICK_LABEL = 'All four are true for this session';
export const TICK_STATEMENTS = Object.freeze([
  'No phone or tablet is connected to the Orba by Bluetooth.',
  'The USB cable goes straight into this PC, not through a hub.',
  'This PC is plugged in and will not restart for updates.',
  // Before a send or a load alike (the same four come before both): never a screen only one of them has.
  'I will keep my hands off the cable while the app sends or loads a sound.',
]);
export const PANELS = Object.freeze(['sounds', 'checklist', 'first', 'help']);
const PANEL_NAMES = Object.freeze({ sounds: 'My sounds', checklist: 'Before you send', first: 'First time', help: 'Help' });
export const RUNG_IDS = Object.freeze(['r13a', 'r13b', 'r13c', 'r13d', 'r13e']);
export const RUNG_ACTIONS = Object.freeze({ r13a: 'addsound.rungVerify', r13b: 'addsound.rungInstall', r13c: 'addsound.rungKnownLoad', r13d: 'addsound.rungLoad', r13e: 'addsound.rungPutBack' });
export const RUNG_TITLES = Object.freeze({
  r13a: 'Setup 1: Check INCEPTION',
  r13b: 'Setup 2: Send a test tone',
  r13c: 'Setup 3: Load INCEPTION',
  r13d: 'Setup 4: Use the test tone as your Bass',
  r13e: 'Setup 5: Put INCEPTION back',
});
const RUNG_WHAT = Object.freeze({
  r13a: 'Reads INCEPTION back from your Orba and compares every file with the copy on this PC. Nothing is written.',
  r13b: 'Sends a short test tone and reads every file back. Nothing is loaded.',
  r13c: 'Loads INCEPTION, a sound your Orba has played, with the app’s own load steps.',
  r13d: 'The first time this app loads a sound it made. Then you play a few notes and say if it sounded right.',
  r13e: 'Loads INCEPTION again, so your Orba is as it was.',
});
export const RUNG_STOCK_TITLE = 'Setup 3: Use the stock Bass for a moment';
export const HEARD_TITLE = 'I played some notes and heard the test tone';
export const NOT_RIGHT_TITLE = 'It did not sound right';
/** A check that read everything but left the Orba read-only: a replug does not bring control back, a restart does (O). */
export const RESTART_CHECK_TEXT = 'Close the app and start it again, then press Check the Orba.';
export const NO_CONTROL_CHECK = Object.freeze({ text: 'The Orba answered, but control did not come back.', next: RESTART_CHECK_TEXT });
/**
 * A read-only check of a sound (First time 1 or 5, or "Check <title> on the Orba") that read every file
 * but left the Orba read-only with nothing latched: Check the Orba is refused then, so the next step is
 * a restart of the app, then the same first-time step again (O).
 */
export const noControlVerify = (rung = null) => ({
  text: 'The Orba answered, but control did not come back.',
  next: rung === 'r13a' ? restartThen('Setup 1') : rung === 'r13e' ? restartThen('Setup 5') : RESTART_TEXT,
});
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
export const BACK_WAYS = Object.freeze(['putBack', 'stock', 'firstTime', 'answerFirst']);
/** "Go back to the app" (R): the button each way back is, so the focus lands on the one the close question named. */
export const BACK_TARGET = Object.freeze({ answerFirst: 'addsound.rungHeard', firstTime: 'addsound.rungPutBack', stock: 'addsound.stockNow', putBack: 'addsound.putBack' });
/** The one-shot focus target for "Go back to the app": by the way back on screen, else by the kind of load. */
export const focusTargetFor = (way, ll = null) => BACK_TARGET[way] || (ll?.decision === 'rung' ? BACK_TARGET.firstTime : BACK_TARGET.putBack);
/** The one spoken reminder after 45 minutes while a load is undecided: it names the way back on screen (R). */
export function remindText(ll = {}, way = null) {
  const now = `${ll.title} is still your Bass sound.`;
  if (way === 'answerFirst') return `${now} Play a few notes, then say if you heard the test tone (Setup 4).`;
  if (ll.decision === 'rung') return way === 'stock' ? `${now} Setup 5 cannot run now. Press Use the stock Bass now.` : `${now} Press Setup 5 to put INCEPTION back.`;
  if (way === 'stock') return `${now} Keep it, or press Use the stock Bass now.`;
  return `${now} Keep it, or put ${ll.bassBefore || 'your old Bass'} back.`;
}
/** The Recycle Bin confirm for a sound on the Orba (F: its bytes stay counted). */
export const TRASH_ON_ORBA_TEXT = 'It stays on your Orba, but this app can no longer check or load it. The space it uses on your Orba still counts toward the 200 MB.';
/** A Finish sending whose PC copy cannot be read (T): the way out names the Recycle Bin too. */
export const UNREADABLE_NEXT = 'Make the sound again from its sound file, or move this one to the Recycle Bin in My sounds.';
const VIEW_TITLES = Object.freeze({ now: 'Play', sounds: 'Sounds', mix: 'Mix', looper: 'Looper', capture: 'Note history', scenes: 'Scenes', live: 'Live view', settings: 'Settings', diagnostics: 'Diagnostics', addsound: 'Add sound' });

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

/** The first-time test tone: 2 s of a decaying sawtooth at 55 Hz, mono 48 kHz (TestTone1 is built from it). */
export function makeTestTone(hz = 55, seconds = 2, rate = 48000) {
  const n = Math.round(seconds * rate), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (2 * ((i * hz / rate) % 1) - 1) * Math.exp(-1.5 * i / rate) * 0.8;
  return out;
}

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
  // INCEPTION missing on this PC is not fixed by waiting: no "Try again in a moment." after it.
  if (err?.own) { const [t, ...rest] = msg.split(/(?<=\.)\s+/); return { text: t, next: rest.join(' ') || (msg === NO_INCEPTION_TEXT ? '' : 'Try again in a moment.') }; }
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

/**
 * Row state in plain text. row: { source 'app'|'connect', title, installedAt, lastResult, onOrba }.
 * lastResult (set by this engine): 'sending <ISO>' (the app closed during a send), 'stopped N of M',
 * 'on the Orba', 'not sent', 'partial', 'incomplete' (a load found files missing on the Orba),
 * 'load failed' (the first-time test tone did not work as the Bass sound: never loaded again).
 */
export function rowState(row, bassName = '') {
  const isBass = !!norm(bassName) && norm(bassName) === norm(row?.title);
  const lr = String(row?.lastResult || '');
  if (/^partial/.test(lr)) return { key: 'partial', text: PARTIAL_TEXT };
  if (row?.source === 'connect') {
    if (isBass) return { key: 'bass', text: 'Your Bass sound now' };
    return row.onOrba ? { key: 'onorba', text: 'On your Orba' } : { key: 'connect', text: 'Made in Artiphon Connect' };
  }
  if (/^load failed/.test(lr)) return { key: 'failed', text: isBass ? 'Your Bass sound now, but it did not work' : 'Did not work as a Bass sound' };
  const m = /^stopped (\d+) of (\d+)/.exec(lr);
  if (m) return { key: 'stopped', text: `Stopped: ${m[1]} of ${m[2]} files on the Orba` };
  if (/^sending/.test(lr)) return { key: 'stopped', text: 'Stopped: the app closed while sending' };
  if (/^incomplete/.test(lr)) return { key: 'stopped', text: 'Not complete on the Orba' };
  const installed = !!row?.installedAt || /^on the Orba/.test(lr);
  if (installed && isBass) return { key: 'bass', text: 'Your Bass sound now' };
  if (installed) return { key: 'onorba', text: 'On your Orba' };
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
const ON_ORBA_KEYS = new Set(['onorba', 'bass', 'stopped', 'partial', 'failed', 'sending']);
const LEDGER_MAX = 5000;
/** An id the space ledger keeps: an app sound id or 'connect:<preset file>'. */
const ledgerId = id => typeof id === 'string' && (SOUND_ID_RE.test(id) || (id.startsWith('connect:') && PRESET_RE.test(id.slice(8))));
/**
 * settings.onOrbaBytes (F): { [row id]: bytes } of every sound this app has put on the Orba, fully,
 * stopped part way or partial, and of every Connect sound it finished. Nothing is ever taken out of it
 * (the Recycle Bin leaves the files on the Orba). Anything else in it is dropped.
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
 * Bytes this app has put on the Orba: the ledger (settings.onOrbaBytes, kept after the Recycle Bin),
 * plus the listed rows not in it (each id once): the app's own rows that are on it, stopped part way
 * or loaded (their full size), and INCEPTION once it is known to be there (the app put it there itself).
 */
export function spaceUsed(rows = [], { inceptionOnOrba = false, bassName = '', ledger = null } = {}) {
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
    if (r.source === 'connect') {
      if (r.fileName === INCEPTION_FILE && (inceptionOnOrba || key === 'onorba' || key === 'bass')) n += Number(r.totalBytes) || 0;
      continue;
    }
    if (ON_ORBA_KEYS.has(key)) n += Number(r.totalBytes) || 0;
  }
  return n;
}

/** Rows whose bytes spaceUsed counts (a resume of one of them adds nothing new). */
export const countedOnOrba = row => !!row && row.source !== 'connect' && ON_ORBA_KEYS.has(row.stateKey ?? rowState(row).key);
const ALL_NEEDS = Object.freeze({ send: true, resume: true, load: true, rungSend: true, rungLoad: true, putBack: true });
const SEND_NEEDS = Object.freeze({ send: true, resume: true, load: true, rungSend: true, rungLoad: true, putBack: false });
/**
 * Which actions need which checklist item. 'rungSend' = First time 2 (a send: space too), 'rungLoad' =
 * First time 4 (a load: no space item); First time 1, 3 and 5 and Put back use 'putBack'.
 */
export const NEEDS_FOR = Object.freeze({
  usb: ALL_NEEDS, control: ALL_NEEDS, connect: ALL_NEEDS, latch: ALL_NEEDS, busy: ALL_NEEDS,
  battery: SEND_NEEDS, backup: SEND_NEEDS,
  space: Object.freeze({ send: true, resume: true, load: false, rungSend: true, rungLoad: false, putBack: false }),
});
export const TICK_NEEDS = Object.freeze({ send: true, resume: true, load: true, rungSend: true, rungLoad: true, putBack: false });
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
 * connectCheckedAt, backup ({ id, completedAt, files, bytes, simulated } | null), inceptionOnOrba,
 * ticked, spaceUsed (optional), ledger (settings.onOrbaBytes, optional) }.
 * -> { auto: [{ id, label, ok, detail, why, needsFor }], tick: { label, ticked, statements }, spaceUsed,
 *      spaceLimit, backup, allOk(kind, o), whyNot(kind, o) } with kind send|resume|load|rungSend|rungLoad|putBack
 *      and o = { except: [item ids this one call does not need] }.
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
  const used = Number.isFinite(env.spaceUsed) ? env.spaceUsed : spaceUsed(a.mySounds, { inceptionOnOrba: !!env.inceptionOnOrba, bassName: dv.state?.bassName, ledger: env.ledger });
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
    item('space', `This app has put ${mbOrZero(used)} on your Orba (limit 200 MB)`, used < SPACE_LIMIT, used < SPACE_LIMIT ? 'There is room for more.' : 'The limit is reached.',
      'This app has put 200 MB on your Orba already. No more sounds can be sent.'),
  ];
  // except: item ids this one call does not need (First time 2 finishing a row whose bytes are counted: 'space').
  const whyNot = (kind, { except = [] } = {}) => {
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
 * The five first-time checks (F1, R13) as the First time panel shows them.
 * input: { required, saved: settings.inAppRungs-shaped { layout, steps: { r13a: { passedAt }, r13b: { id,
 * passedAt }, r13c: { passedAt, bassBefore }, r13d: { loadedAt, passedAt, failedAt, heard }, r13e: { passedAt } } },
 * session: { checked, checkedAt, mismatch, awaitHeard, errors: { r13x: text } }, layout (the port layout
 * now), inception: { scanned, listed }, bassName, testRow: { id, title, stateKey } | null, latched, job,
 * toneFailed (settings.testToneFailed: the durable mark that the test tone failed on this Orba; Start
 * again never clears it) }.
 * -> { required, steps: [{ id, title, what, state, action, preAction?, ask?, passedAt, error, why }],
 *      allPassed (saved passes + same layout), sessionChecked, unlocked (user sounds may be sent and
 *      loaded), layoutChanged, awaitingHeard, failedForGood, toneFailed, message }.
 */
export function rungSteps({ required = false, saved = null, session = {}, layout = null, inception = {}, bassName = '', testRow = null, latched = false, job = null, toneFailed = null } = {}) {
  const st = (saved && typeof saved.steps === 'object' && saved.steps) || {};
  const at = id => st[id]?.passedAt || null;
  const errs = session?.errors || {};
  const mk = (id, state, why = '', extra = {}) => ({ id, title: RUNG_TITLES[id], what: RUNG_WHAT[id], state, action: RUNG_ACTIONS[id], preAction: null, ask: null, passedAt: at(id), error: errs[id] || null, why, ...extra });
  if (!required) {
    return { required: false, steps: RUNG_IDS.map(id => mk(id, 'locked', NOT_NEEDED_TEXT)), allPassed: false, sessionChecked: false, unlocked: true,
      layoutChanged: false, awaitingHeard: false, failedForGood: false, toneFailed: false, toneFailedWhy: '', message: NOT_NEEDED_TEXT };
  }
  const running = job && job.phase && job.phase !== 'idle' ? job.rung || null : null;
  const isInc = norm(bassName) === norm(INCEPTION_NAME);
  const d = st.r13d || {};
  // The durable mark keeps First time 4 failed for good whatever inAppRungs holds.
  const marked = !!toneFailed;
  const dFailed = !!d.failedAt || marked, dPassed = !!d.passedAt && !dFailed;
  // First time 3, 4 and 5 need INCEPTION's copy on this PC (the way back), like First time 1.
  const noInc = !inception?.scanned ? 'Looking for INCEPTION on this PC…' : !inception?.listed ? NO_INCEPTION_TEXT : null;
  const incLock = x => (noInc && (x.state === 'ready' || x.state === 'failed') ? { ...x, state: 'locked', why: noInc, preAction: null } : x);
  const awaiting = !dPassed && !dFailed && (!!session?.awaitHeard || !!d.loadedAt);
  const mismatch = !!session?.mismatch;
  const checked = !!session?.checked && !mismatch;
  const layoutChanged = !!(saved?.layout && layout && saved.layout !== layout);
  const testOn = !!testRow && (testRow.stateKey === 'onorba' || testRow.stateKey === 'bass');
  const first1 = 'Press Setup 1 first.';

  let a;
  if (running === 'r13a') a = mk('r13a', 'running', 'Checking INCEPTION on the Orba. It only reads.');
  else if (!inception?.scanned) a = mk('r13a', 'locked', 'Looking for INCEPTION on this PC…');
  else if (!inception?.listed) a = mk('r13a', 'locked', NO_INCEPTION_TEXT);
  else if (mismatch) a = mk('r13a', 'failed', MISMATCH_TEXT);
  else if (checked) a = mk('r13a', 'passed', 'INCEPTION on your Orba matches the copy on this PC.', { passedAt: session.checkedAt || at('r13a') });
  else if (errs.r13a) a = mk('r13a', 'failed', errs.r13a);
  else a = mk('r13a', 'ready', at('r13a') ? 'Press it once each time the app starts. It only reads.' : 'It only reads. Nothing is written.');

  let b;
  if (running === 'r13b') b = mk('r13b', 'running', 'Sending the test tone.');
  else if (at('r13b') && (dPassed || dFailed || awaiting || testOn)) b = mk('r13b', 'passed', 'The test tone is on your Orba. Every file was checked.');
  else if (marked) b = mk('r13b', 'locked', TONE_FAILED_LOCK_TEXT);
  else if (!checked) b = mk('r13b', 'locked', first1);
  else if (errs.r13b) b = mk('r13b', 'failed', errs.r13b);
  else b = mk('r13b', 'ready', at('r13b') ? 'The test tone is not on the Orba any more. It is sent again.' : 'You are asked first. Nothing is loaded.');

  let c;
  const cPassed = !!at('r13c');
  const pre = isInc ? { preAction: { action: 'addsound.rungStock', title: RUNG_STOCK_TITLE } } : {};
  if (running === 'r13c') c = mk('r13c', 'running', 'Loading INCEPTION.');
  else if (cPassed && (dPassed || dFailed || awaiting || isInc)) c = mk('r13c', 'passed', 'INCEPTION was loaded with the app’s own steps.');
  else if (marked) c = mk('r13c', 'locked', TONE_FAILED_LOCK_TEXT);
  else if (b.state !== 'passed') c = mk('r13c', 'locked', 'Finish Setup 2 first.');
  else if (!checked) c = mk('r13c', 'locked', first1);
  else if (errs.r13c) c = mk('r13c', 'failed', errs.r13c, pre);
  else c = mk('r13c', 'ready', isInc ? 'INCEPTION is your Bass sound now. Use the stock Bass for a moment first.' : cPassed ? 'Load INCEPTION again, so the way back is ready.' : 'You are asked first.', pre);

  let dd;
  if (running === 'r13d') dd = mk('r13d', 'running', 'Loading the test tone.');
  else if (dFailed) dd = mk('r13d', 'failedForGood', NOT_AGAIN_TEXT);
  else if (dPassed) dd = mk('r13d', 'passed', 'You heard the test tone.');
  else if (awaiting) {
    dd = mk('r13d', 'running', 'Play a few notes on the Orba. Did you hear the test tone?',
      { ask: [{ action: 'addsound.rungHeard', title: HEARD_TITLE }, { action: 'addsound.rungNotRight', title: NOT_RIGHT_TITLE }] });
  } else if (c.state !== 'passed') dd = mk('r13d', 'locked', 'Finish Setup 3 first.');
  else if (!checked) dd = mk('r13d', 'locked', first1);
  else if (!isInc) dd = mk('r13d', 'locked', 'INCEPTION must be your Bass sound first, so the way back is ready. Press Setup 3.');
  else if (!testOn) dd = mk('r13d', 'locked', 'The test tone is not on the Orba. Press Setup 2.');
  else if (errs.r13d) dd = mk('r13d', 'failed', errs.r13d);
  else dd = mk('r13d', 'ready', 'Read the warning first. You are asked to confirm.');

  let e;
  if (running === 'r13e') e = mk('r13e', 'running', 'Putting INCEPTION back.');
  else if (at('r13e') && (dPassed || dFailed)) e = mk('r13e', 'passed', 'INCEPTION is your Bass sound again.');
  else if (awaiting) e = mk('r13e', 'locked', AWAIT_HEARD_TEXT);
  else if (!dPassed && !dFailed) e = mk('r13e', 'locked', 'Finish Setup 4 first.');
  else if (latched) e = mk('r13e', 'locked', 'Press Check the Orba first.');
  else if (errs.r13e) e = mk('r13e', 'failed', errs.r13e);
  else e = mk('r13e', 'ready', isInc ? 'INCEPTION is your Bass sound already. This only checks it.' : 'Loads INCEPTION again, so your Orba is as it was.');

  const steps = [a, b, incLock(c), incLock(dd), incLock(e)];
  const allPassed = RUNG_IDS.every(id => !!at(id)) && dPassed && !layoutChanged;
  const unlocked = allPassed && checked;
  let message;
  if (mismatch) message = MISMATCH_TEXT;
  // Failed for good comes before a changed layout: Start again cannot help then.
  else if (dFailed) message = 'The test tone did not work on your Orba. Sending and loading your own sounds stay off. See Help.';
  else if (layoutChanged) message = 'Your Orba has changed since the setup (it may have been updated). Press Start the setup again.';
  else if (unlocked) message = 'The setup is done. You can send and load your own sounds.';
  else if (allPassed) message = 'Press Setup 1 once each time the app starts. It only reads.';
  else message = 'Do these five checks once, in order. Each one asks first.';
  // toneFailedWhy: the reason the durable mark kept (F5: the screens and Help say it, toneFailedReason).
  return { required: true, steps, allPassed, sessionChecked: checked, unlocked, layoutChanged, awaitingHeard: awaiting, failedForGood: dFailed, toneFailed: marked,
    toneFailedWhy: marked ? String(toneFailed?.why || '') : '', message };
}

/**
 * The first-time step that is up now, or null; the First time panel, "where am I" and the close
 * question all use it. A step that asks (First time 4 waits for its answer) comes first, then First
 * time 5 once First time 4 is over (after a restart First time 1 is not passed yet, but the answer and
 * the way back must still be the step on screen). Else the first step not passed and not failed for good.
 */
export function rungUpNow(r) {
  if (!r?.required) return null;
  const steps = r.steps || [];
  const asks = steps.find(x => x.ask);
  if (asks) return asks;
  const d = steps.find(x => x.id === 'r13d'), e = steps.find(x => x.id === 'r13e');
  if (e && e.state !== 'passed' && (d?.state === 'passed' || d?.state === 'failedForGood')) return e;
  return steps.find(x => x.state !== 'passed' && x.state !== 'failedForGood') || null;
}

/**
 * What is left to do after a send, load or check stopped early (F5), or null. Non-null while latched,
 * and after the latch clears while the stopped row is unfinished, a first-time step is still to be
 * pressed again, or an unclear load is undecided. At most 3 steps (the view's fixed 3-line block).
 * The unplug step shows only when no job runs, only after the 10 s, and only when a file may be open
 * and the Orba was not replugged, or the last check got no answer. A check that read everything but
 * left the Orba read-only (lastCheck.result 'noControl') asks for a restart of the app instead (O).
 * state.addSound: latch { reason, endedAt, fileMayBeOpen, reconnected, rowId }, stoppedRun { rowId,
 * kind, rung, title }, lastCheck { at, result, replugged }, job, mySounds, lastLoad, rungs, device,
 * backWay (the way back from an undecided load that is on screen, N).
 * -> { steps: [{ text, state: 'done'|'now'|'later' }], next: { id, args } | null }
 */
export function recoverySteps(s = {}, now = Date.now()) {
  const a = s?.addSound || {};
  const latch = a.latch || (a.latchStopped ? { reason: a.latchStopped, endedAt: 0, fileMayBeOpen: false, reconnected: false, rowId: null } : null);
  const run = a.stoppedRun || (latch ? { rowId: latch.rowId ?? null, altId: latch.altId ?? null, kind: latch.kind ?? null, rung: latch.rung ?? null } : null);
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
  const rung = run.rung ? (a.rungs?.steps || []).find(x => x.id === run.rung) : null;
  const n = { r13a: 1, r13b: 2, r13c: 3, r13d: 4, r13e: 5 };
  if (run.rung) {
    if (run.rung === 'r13d') {
      if (rung?.state === 'failedForGood') {
        const e = (a.rungs?.steps || []).find(x => x.id === 'r13e');
        return e && e.state !== 'passed' ? { text: 'Then press Setup 5 to put INCEPTION back.', next: { id: RUNG_ACTIONS.r13e, args: {} } } : null;
      }
      return rung && (rung.state === 'failed' || rung.state === 'ready') ? { text: 'Then press Setup 4 again.', next: { id: RUNG_ACTIONS.r13d, args: {} } } : null;
    }
    if (!rung || rung.state === 'passed' || rung.state === 'running') return null;
    const extra = run.rung === 'r13b' ? ' to finish sending the test tone' : '';
    return { text: `Then press Setup ${n[run.rung]} again${extra}.`, next: { id: RUNG_ACTIONS[run.rung], args: {} } };
  }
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
  const here = view === 'addsound';
  const job = jobSentence(j, here);
  if (!here) return [`${VIEW_TITLES[view] || 'This'} screen.`, job].filter(Boolean).join(' ');
  if (job) return `Add sound screen. ${job}`;
  const d = a.draft || {};
  const parts = ['Add sound screen.'];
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
      : key === 'bass' ? `${row.title} is your Bass sound.` : key === 'failed' ? `${row.title} did not work on your Orba.`
        : key === 'stopped' ? `New sound 2 of 3, Finish sending ${row.title}.` : `New sound 2 of 3, Put ${key === 'pc' ? row.title : d.nameStem} on your Orba.`);
    parts.push(`Sound ${d.nameStem || 'not named yet'}${note ? `, note ${note}` : ''}${Number.isFinite(count) ? `, ${plural(count, 'sound file')}` : ''}.`);
  }
  parts.push(`Next: ${nextAction(s)}`);
  return parts.join(' ');
}
/** A running job in one sentence. Stop (Esc) is on the Add sound screen only; elsewhere it says how to get there (P). */
function jobSentence(j = {}, here = true) {
  const t = j.current?.title || 'the sound';
  const pv = j.progress || {};
  const prog = pv.valueText ? ` ${pv.valueText}.` : '';
  if (j.phase === 'saving') return `Saving ${t} on this PC.`;
  if (j.phase === 'sending') return `Sending ${t} to the Orba.${prog}${j.stopRequested ? ' Stopping after this file.' : here ? ' You can stop after this file.' : ' To stop it, open Add sound and press Esc.'}`;
  if (j.phase === 'loading') return `Loading ${t} on the Orba.${prog} Keep it plugged in.`;
  if (j.phase === 'checking') return j.kind === 'verify' ? `Checking ${t} on the Orba. It only reads.` : 'Checking the Orba. It only reads.';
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
  const r = a.rungs;
  if (r?.required && !r.unlocked) {
    if (r.awaitingHeard) return `Play a few notes on the Orba, then press ${HEARD_TITLE}, or ${NOT_RIGHT_TITLE}.`;
    // A changed Orba (an update): Start again is under the Help text, not in First time. It cannot
    // help once the test tone failed, or on an Orba that does not match the copy of INCEPTION.
    if (r.layoutChanged && !r.failedForGood && r.message !== MISMATCH_TEXT) return 'press Start the setup again.';
    // The same step the First time panel shows (rungUpNow), so both name one button.
    const up = rungUpNow(r);
    if (up && (up.state === 'ready' || up.state === 'failed')) return `press ${up.preAction ? up.preAction.title : up.title}.`;
    if (up?.state === 'locked' && up.why) return up.why;
    return r.message || LOCKED_TEXT;
  }
  const d = a.draft || {};
  if (!d.phase || d.phase === 'empty') return 'Choose a sound.';
  if (d.phase === 'reading') return 'Wait until the file is read.';
  if (d.phase === 'error') return 'Choose another file.';
  if (!d.nameStem) return 'Type a name, then press Done.';
  // P: the draft's name is a My sounds row already (it was sent, or is being finished): its own next step.
  const row = draftRow(a, d.nameStem);
  if (row?.source === 'connect' || row?.stateKey === 'partial') return 'Type another name.';
  if (row?.stateKey === 'bass' || row?.stateKey === 'failed') return 'press Add another sound.';
  if (r?.required && a.checklist?.tick && !a.checklist.tick.ticked) return `Check the four things, then press ${TICK_LABEL}.`;
  // The one-step screens name the draft's own sound on their big button (it chooses that row itself).
  if (row?.stateKey === 'onorba') return `press Use ${row.title} as my Bass.`;
  if (row?.stateKey === 'stopped') return `press Finish sending ${row.title}.`;
  if (row?.stateKey === 'pc') return `press Send ${row.title} to the Orba.`;
  return `press Put ${d.nameStem} on my Orba.`;
}

// ---- enabled / why-not predicates (pure: state + env) -------------------------------------
// env: { looperPhase, scenesBusy, replaying, portChecking, takenBy(stem) -> { name, stopped, stateKey } | null,
//        countFor(f0) -> sample count, minCount, maxCount, rangeText,
//        firstTimeLocked (v1: user sounds wait for the first-time checks; true, or the reason text when
//        it is not "do the checks first"), preflight (preflightItems result, only where the checklist is
//        enforced: a real Orba, or --mock-rungs), connectOpen, restartForControl (the read-only mode is
//        the one a transfer ended in, with nothing latched: only a restart of the app brings control back) }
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
 * What a read-only check and the way back need (First time 1, 3 and 5, Put back): connected, control
 * on, Artiphon Connect closed, no stop latch, nothing else busy. Never the tick, the backup or space.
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
/** v1 gates for the user's own sounds: the first-time checks, then the checklist for this kind of action. */
function gateWhy(env = {}, kind, { ladder = false, except = [] } = {}) {
  if (!ladder && env.firstTimeLocked) return typeof env.firstTimeLocked === 'string' ? env.firstTimeLocked : LOCKED_TEXT;
  const pf = env.preflight;
  return pf && typeof pf.whyNot === 'function' ? pf.whyNot(kind, { except }) : null;
}

export function sendBlocker(s, env = {}) {
  const d = s?.addSound?.draft || {};
  if (jobBusy(s)) return BUSY_TEXT;
  if (env.awaitingHeard) return AWAIT_HEARD_TEXT;
  if (!d.phase || d.phase === 'empty') return 'Choose a sound first.';
  if (d.phase === 'reading') return 'The sound file is still being read.';
  if (d.phase === 'error') return d.error || 'This file cannot be made into a Bass sound. Choose another file.';
  if (!d.nameStem) return 'Type a name: letters and numbers, up to 9.';
  const t = env.takenBy?.(d.nameStem);
  if (t) {
    if (t.stopped || t.stateKey === 'stopped') return `${t.name} stopped part way. Pick it in My sounds and press ${finishName(t.name)}, or type another name.`;
    // A sound made here that is not on the Orba yet (for example a send that Artiphon Connect refused).
    if (t.stateKey === 'pc') return `${t.name} is in My sounds. Pick it there and press Send ${t.name} to the Orba, or type another name.`;
    return `There is already a Bass sound called ${t.name}. Pick another name.`;
  }
  if (env.countFor && d.analysis?.f0) {
    const c = env.countFor(claimedF0(d.analysis.f0, d.shift));
    if (!(c >= env.minCount && c <= env.maxCount)) return `This note is outside the range this app can make Bass sounds for (${env.rangeText}).`;
  }
  return devicePreflight(s, env) || gateWhy(env, 'send');
}

export function loadBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (env.awaitingHeard) return AWAIT_HEARD_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = rowState(row, s?.device?.state?.bassName).key;
  if (st === 'pc') return `Put ${row.title} on your Orba first.`;
  if (st === 'stopped') return `${row.title} is not complete on the Orba. Press ${finishName(row.title)} first.`;
  if (st === 'partial') return PARTIAL_TEXT;
  if (st === 'failed') return `${row.title} did not work on your Orba. Do not load it again.`;
  if (st === 'bass') return `${row.title} is already your Bass sound.`;
  return devicePreflight(s, env) || gateWhy(env, 'load');
}

export function resumeBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (env.awaitingHeard) return AWAIT_HEARD_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = rowState(row, s?.device?.state?.bassName).key;
  if (st === 'partial') return PARTIAL_TEXT;
  if (st === 'onorba' || st === 'bass' || st === 'failed') return `${row.title} is on your Orba already. Every file was checked.`;
  // F: finishing a sound whose bytes are counted already adds nothing to the 200 MB (env.spaceCounted).
  return devicePreflight(s, env) || gateWhy(env, 'resume', { except: env.spaceCounted?.(row) ? ['space'] : [] });
}

/** Check the Orba (after a stop) stays open while First time 4 waits: it is how a latch clears so Heard can be said. */
export function checkBlocker(s, env = {}) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!s?.addSound?.latchStopped) return 'Nothing to check: no send has stopped early.';
  if (s?.device?.status !== 'ready') return usbWhy(s?.device);
  return sidePreflight(env);
}

/** "Check <title> on the Orba" (read-only): a row that should be on the Orba. */
export function verifyBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  // A read can be cut off by the Orba restarting on the test tone: not while First time 4 waits (C).
  if (env.awaitingHeard) return AWAIT_HEARD_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = rowState(row, s?.device?.state?.bassName).key;
  if (st === 'pc') return `Put ${row.title} on your Orba first.`;
  if (st === 'partial') return PARTIAL_TEXT;
  if (st === 'stopped' && row.source !== 'connect') return `${row.title} is not complete on the Orba. Press ${finishName(row.title)} first.`;
  return wayBackPreflight(s, env);
}

export function trashBlocker(s, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  if (row.source !== 'app') return 'Sounds made in Artiphon Connect stay in the Artiphon folder. This app does not remove them.';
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
  return '';
}

/** Esc while a job runs that Esc cannot stop: it only says what goes on (it never clears or cancels anything). */
export function busyEscText(job = {}) {
  if (job.phase === 'sending') return STOP_TEXT;   // Stop was pressed already (before that, Esc is Stop)
  if (job.phase === 'saving') return 'The sound is being saved on this PC. Then it is sent; Esc stops it after the file it is on.';
  if (job.phase === 'loading') return 'The load cannot be stopped. It finishes in a few seconds. Keep the Orba plugged in.';
  if (job.phase === 'checking') return job.kind === 'verify' ? 'The check cannot be stopped. It only reads.' : 'The check cannot be stopped. It only reads, and finishes in a few seconds.';
  return '';
}

/**
 * The next step after a send that sent nothing (refused before the Orba was held): the sound is
 * saved and in My sounds now, so the screen's button is "Send <title> to the Orba" (on the send
 * screen and in My sounds alike); the text names that button.
 */
export function sendAgainNext(next, title = '', button = null) {
  const btn = button || (title ? `Send ${title} to the Orba` : buttonName('pc'));
  const n = dropDot(next);
  if (!n) return `Press ${btn}.`;
  if (/^Press the button again/i.test(n)) return `Press ${btn} and confirm again.`;
  if (/try again/i.test(n)) { const t = n.replace(/try again( in a moment)?/i, `press ${btn}`); return `${t[0].toUpperCase()}${t.slice(1)}.`; }
  return `${n}. Then press ${btn}.`;
}
/** The button that finishes a stopped row, by its name on screen. */
const finishName = (title, source = 'app') => (source === 'connect' ? connectResumeName(title) : `Finish sending ${title}`);

/** The confirm for Finish sending / Send it to the Orba / Finish putting it on the Orba (a Connect sound), from the row and its plan. */
export function resumeWording(row, plan, bytesPerMs = null) {
  const size = `${plural(plan.wavs.length + 1, 'file')} (${mbText(plan.totalBytes)})`;
  const time = `at most about ${plural(minutesFor(plan.totalBytes, bytesPerMs), 'minute')}`;
  if (row.source === 'connect') {
    return {
      title: `Finish putting ${row.title} on your Orba?`,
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

/** The user-sound load confirm (the same three warning sentences as First time 4, no "rarely"). */
export function loadWording(row, { backText = '', count = null, countLoaded = true } = {}) {
  return {
    title: `Use ${row.title} as your Bass sound?`,
    lines: [
      `This loads ${row.title} as your Bass sound. First every file on the Orba is checked against the copy on this PC.`,
      'This cannot be made fully safe. A new sound can make the Orba crash. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it.',
      'Do not unplug the Orba or switch it off while it loads.',
      (count === 8 || count === 10) && !countLoaded ? `This sound is made of ${count} sound files. No sound made of ${count} sound files has been loaded on your Orba yet.` : '',
      backText,
      'After it loads, try it. Then keep it, or put your old Bass back.',
    ].filter(Boolean),
    confirmLabel: 'Use it as my Bass',
  };
}

/** First time 4's confirm (contract F1 r13d, word for word). */
export const RUNG_LOAD_LINES = Object.freeze([
  'This is the first time this app loads a sound it made on your real Orba.',
  'This cannot be made fully safe. A new sound can make the Orba crash. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it.',
  'Do not unplug the Orba or switch it off while it loads.',
  'If it works, play a few notes, then put INCEPTION back in the next step.',
]);
/** First time 4's first line when this test tone was loaded on the Orba before (after Start again). */
export const RUNG_RELOAD_LINE = 'This app loaded this test tone on your Orba before. Every load still carries a risk.';

// ---- the engine -----------------------------------------------------------------------------
/** A refusal this engine words itself (already plain text). */
const own = text => Object.assign(new Error(text), { own: true });
const latin1 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };
const toU8 = b => (b instanceof Uint8Array ? b : Uint8Array.from(b?.data ?? b ?? []));
const iso = () => new Date().toISOString();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const undecided = ll => !!ll && !!ll.title && (ll.decision == null || ll.decision === 'rung');
const cleanRungs = v => {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const steps = {};
  for (const id of RUNG_IDS) if (o.steps?.[id] && typeof o.steps[id] === 'object') steps[id] = { ...o.steps[id] };
  // tones: every test tone name built so far (kept by Start again), so a rebuilt tone never repeats a name the Orba may have.
  const tones = Array.isArray(o.tones) ? o.tones.filter(t => typeof t === 'string' && TONE_NAME_RE.test(t)) : [];
  return { layout: typeof o.layout === 'string' ? o.layout : null, steps, ...(tones.length ? { tones } : {}) };
};
/** settings.testToneFailed = { at, rowId, why } (the test tone failed on this Orba), or null. */
const cleanToneFailed = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.at !== 'string' || !v.at) return null;
  return { at: v.at.slice(0, 40), rowId: typeof v.rowId === 'string' && SOUND_ID_RE.test(v.rowId) ? v.rowId : null, why: typeof v.why === 'string' ? v.why.slice(0, 200) : '' };
};

export default {
  id: 'addsound',
  async install(ctx) {
    const { store, device, actions, ui, host } = ctx;
    const flags = ctx.flags || {};
    // The first-time checks and the checklist are enforced on a real Orba, or with --mock --mock-rungs.
    const required = !flags.mock || !!flags.mockRungs;
    const realRun = !flags.mock;
    const settingsApi = ctx.settings && typeof ctx.settings.get === 'function' && typeof ctx.settings.save === 'function' ? ctx.settings : null;
    const persist = realRun && !!settingsApi;   // mock runs (and --mock-rungs) keep everything in memory only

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
    let installDone = false, startHeardChecked = false;   // checkStartHeard runs once, after install
    let heardFailPending = null;          // a disconnect while First time 4 waited and a job ran: failed when it ends
    let ledgerMem = {};                   // F: the space ledger of a mock run (memory only)
    // L: the Bass name the keep-or-put-back rule last acted on, and whether a passing Check read it anew.
    let ruleBass = null, bassFresh = false;
    try { await transfer.init(); } catch (e) { log(`init: ${logSafe(e)}`); }
    if (transfer.stopped) {
      try { leftover = await host.transferState?.get?.(); } catch (e) { log(`marker: ${logSafe(e)}`); }
    }
    noteStop();

    // ---- memory (never on disk): this session's first-time state, the tick, Connect, the backup ----
    let memVer = 0;
    let rungMem = cleanRungs(null);       // the first-time checks for mock runs (memory only)
    const session = { checked: false, checkedAt: null, mismatch: false, awaitHeard: false, errors: {} };
    let ticked = false;
    let connectState = { open: null, at: null };
    let backupInfo = null;
    let connectScanned = false;
    let pageSize = PAGE;
    let focusTarget = null;
    let goneSeq = 0;                      // disconnects seen after the Orba was ready (First time 4)
    let lastRun = null;                  // { rowId, kind, rung, title } of the run started last
    let loadedCountsMem = {};
    const readRungs = () => (persist ? cleanRungs(settingsApi.get()?.inAppRungs) : rungMem);
    const writeRungs = next => {
      const v = cleanRungs(next);
      if (persist) { try { settingsApi.save({ inAppRungs: v }); } catch (e) { log(`settings: ${e?.message || e}`); } } else rungMem = v;
      bump();
    };
    // The durable "the test tone failed on this Orba" mark (A): its own settings key, written only by a
    // real run (memory with --mock-rungs), never cleared by Start again. This version has no way out of it.
    let toneFailedMem = null;
    const readToneFailed = () => {
      const v = persist ? cleanToneFailed(settingsApi.get()?.testToneFailed) : toneFailedMem;
      if (v) return v;
      // Settings saved before the mark existed: a saved First time 4 failure counts as the mark.
      const cur = readRungs();
      return cur.steps.r13d?.failedAt ? { at: String(cur.steps.r13d.failedAt), rowId: cur.steps.r13b?.id ?? null, why: 'First time 4 failed' } : null;
    };
    const writeToneFailed = mark => {
      const v = cleanToneFailed(mark);
      if (!v) return;
      if (persist) { try { settingsApi.save({ testToneFailed: v }); } catch (e) { log(`settings: ${e?.message || e}`); } } else toneFailedMem = v;
      memVer++;
    };
    const currentLayout = () => { try { return ctx.device?.t?.ports?.layout ?? null; } catch { return null; } };
    // E7, --mock --mock-rungs=passed only: the five setup steps count as passed before this start, with the
    // port layout now (memory only, as every --mock-rungs pass), so the start-up check (Setup 1 once each
    // time the app starts) can be seen on the simulated Orba.
    if (flags.mock && flags.mockRungs && flags.mockRungsPassed) {
      const at = iso();
      rungMem = cleanRungs({ layout: currentLayout(), steps: { r13a: { passedAt: at }, r13b: { passedAt: at }, r13c: { passedAt: at, bassBefore: INCEPTION_NAME },
        r13d: { loadedAt: at, passedAt: at, heard: true }, r13e: { passedAt: at } } });
      log('simulated Orba: the five setup steps count as passed before this start (memory only)');
    }
    const settingsNow = () => (settingsApi ? settingsApi.get() || {} : {});
    const savedRate = () => { const r = Number(settingsNow().transferRate); return persist && Number.isFinite(r) && r > 0 ? r : null; };
    const loadedCounts = () => (persist ? (settingsNow().loadedCounts || {}) : loadedCountsMem);
    // F: the bytes this app has put on the Orba, by row id: written by a real run (memory in a mock run)
    // when a sound first reaches the Orba (fully, stopped or partial) or a Connect sound is finished, and
    // never taken out (the Recycle Bin leaves the files on the Orba).
    const readLedger = () => (persist ? cleanLedger(settingsNow().onOrbaBytes) : ledgerMem);
    const addToLedger = add => {
      const cur = readLedger();
      const next = { ...cur };
      let changed = false;
      for (const [id, b] of Object.entries(add || {})) {
        const n = Number(b);
        if (Object.hasOwn(cur, id) || !Number.isFinite(n) || n <= 0) continue;
        next[id] = n;
        changed = true;
      }
      if (!changed) return;
      const v = cleanLedger(next);
      if (persist) { try { settingsApi.save({ onOrbaBytes: v }); } catch (e) { log(`settings: ${e?.message || e}`); } } else ledgerMem = v;
      bump();
    };
    /** A row whose bytes the space count has already: in the ledger, or listed as on the Orba. */
    const spaceCounted = row => !!row && (Object.hasOwn(readLedger(), row.id) || countedOnOrba(row));

    // ---- store slice -----------------------------------------------------------------------
    // errorKind: what kind of problem error is (H2: the file list never offers a retry for one that a retry
    // cannot fix): 'empty', 'tooBig', 'tooLong', 'notAudio' or 'sound' (the analysis found no usable note).
    const blankDraft = () => ({ phase: 'empty', source: null, analysis: null, shift: 0, name: '', nameStem: '', error: null, errorKind: null });
    const idleJob = () => ({ phase: 'idle', kind: null, rung: null, progress: null, current: null, stopRequested: false, error: null });
    const startRungs = rungSteps({ required, saved: readRungs(), session, layout: null, inception: {}, bassName: '', toneFailed: readToneFailed() });
    store.set({ addSound: {
      draft: blankDraft(), job: idleJob(), mySounds: [], selected: null, page: 0, pageSize,
      latchStopped: transfer.stopped || null, lastLoad: null, hearing: false, listError: null,
      rungs: startRungs, checklist: null, latch: null, stoppedRun: null, lastCheck: null, recovery: null, backWay: null,
      // The right column's panel changes only on a user press (addsound.panel); set once here.
      panel: required && !startRungs.allPassed ? 'first' : 'sounds',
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
        let run = prev ? { rowId: prev.rowId, altId: prev.altId ?? null, kind: prev.kind, rung: prev.rung, title: prev.title } : null;
        if (!prev || prev.reason !== reason) {
          if (lastRun && lastRun.kind !== 'check') run = { ...lastRun, altId: null };
          else if (!run && leftover) run = runOfMarker(leftover);
        }
        run ||= { rowId: null, altId: null, kind: info?.kind ?? null, rung: null, title: null };
        latch = {
          reason, endedAt: Number(info?.endedAt) || prev?.endedAt || Date.now(),
          fileMayBeOpen: info ? !!info.fileMayBeOpen : (prev?.fileMayBeOpen ?? true), reconnected: !!info?.reconnected,
          rowId: run.rowId ?? null, altId: run.altId ?? null, kind: run.kind ?? null, rung: run.rung ?? null, title: run.title ?? null,
        };
        if ((!prev || prev.reason !== reason) && run.kind !== 'check' && (run.rowId || run.rung)) stoppedRun = { rowId: run.rowId, altId: run.altId ?? null, kind: run.kind, rung: run.rung, title: run.title };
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
    // A marker names a preset file. INCEPTION's name also fits the app's id form (a 9-letter stem), so
    // it maps to its Connect row first (G). Any other name that fits both forms keeps both (rowId, altId);
    // finalStep uses the one that is in My sounds (the rows are not listed yet at start).
    const runOfMarker = m => {
      const p = String(m?.presetName || '');
      const stem = p.replace(/\.artipreset$/i, '');
      const appId = SOUND_ID_RE.test(stem) ? stem : null;
      const connectId = PRESET_RE.test(p) ? `connect:${p}` : null;
      const isInc = p === INCEPTION_FILE;
      const rowId = isInc ? INCEPTION_ID : appId || connectId;
      const altId = !isInc && appId && connectId ? connectId : null;
      const kind = ['install', 'load', 'verify'].includes(m?.kind) ? m.kind : null;
      const testId = readRungs().steps.r13b?.id;
      let rung = null;
      if (rowId && rowId === testId) rung = kind === 'install' ? 'r13b' : kind === 'load' ? 'r13d' : null;
      else if (rowId === INCEPTION_ID && required) rung = kind === 'verify' ? 'r13a' : kind === 'load' ? (readRungs().steps.r13d?.passedAt || readRungs().steps.r13d?.failedAt || readToneFailed() ? 'r13e' : 'r13c') : null;
      return { rowId, altId, kind, rung, title: null };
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
    const inceptionOnOrba = (s = store.get()) => connectOnOrba.has(INCEPTION_FILE) || session.checked || norm(s.device?.state?.bassName) === norm(INCEPTION_NAME);
    const preflightNow = (s = store.get(), base = baseEnv(s)) => preflightItems(s, {
      ...base, connectOpen: connectState.open || null, connectCheckedAt: connectState.at,
      // The plain simulated Orba needs no backup (the checklist is information there, not a gate).
      backup: !required ? { id: 'simulated', completedAt: null, files: 0, bytes: 0, simulated: true } : backupInfo,
      inceptionOnOrba: inceptionOnOrba(s), ticked, ledger: readLedger(),
    });
    const rungsNow = (s = store.get()) => {
      const rows = s.addSound?.mySounds || [];
      const saved = readRungs();
      const testId = saved.steps.r13b?.id;
      const test = testId ? rows.find(r => r.id === testId) : null;
      return rungSteps({
        required, saved, session, layout: currentLayout(),
        inception: { scanned: connectScanned, listed: rows.some(r => r.source === 'connect' && r.fileName === INCEPTION_FILE) },
        bassName: s.device?.state?.bassName || '', testRow: test ? { id: test.id, title: test.title, stateKey: test.stateKey } : null,
        latched: !!s.addSound?.latchStopped, job: s.addSound?.job, toneFailed: readToneFailed(),
      });
    };
    let memo = { s: null, ver: -1, rungs: null, pf: null };
    const memoFor = s => { if (memo.s !== s || memo.ver !== memVer) memo = { s, ver: memVer, rungs: null, pf: null }; return memo; };
    const rungsOf = (s = store.get()) => { const m = memoFor(s); return (m.rungs ||= rungsNow(s)); };
    const preflightOf = (s = store.get()) => { const m = memoFor(s); return (m.pf ||= preflightNow(s)); };
    const env = (s = store.get()) => {
      const base = baseEnv(s);
      if (!required) return base;
      const r = rungsOf(s);
      // A: once the test tone failed, the first-time checks cannot pass on this Orba: the true reason.
      const locked = r.unlocked ? false : r.failedForGood || r.toneFailed ? TONE_FAILED_STEPS_TEXT
        : r.layoutChanged && r.message !== MISMATCH_TEXT ? LAYOUT_LOCKED_TEXT : true;
      return { ...base, firstTimeLocked: locked, awaitingHeard: !!r.awaitingHeard, preflight: preflightOf(s), spaceCounted };
    };

    // ---- My sounds ---------------------------------------------------------------------------
    let connectRows = [];                 // Connect-made user Bass sounds that pass the template check
    const connectOnOrba = new Set();      // Connect sounds checked on the Orba in this session
    const bassNow = () => store.get().device?.state?.bassName || '';
    const isIncBass = (s = store.get()) => norm(s.device?.state?.bassName) === norm(INCEPTION_NAME);
    // done: the id of a send that has ended but does not show idle yet (runInstall's last list read): its row
    // gets its stored result, as it will once the job shows idle.
    const withState = (r, bn = bassNow(), done = null) => {
      const row = r.source === 'connect' ? { ...r, onOrba: connectOnOrba.has(r.fileName) } : r;
      // The send that is running now: its stored mark reads "sending" until it ends.
      const j = A()?.job;
      if (j && j.phase !== 'idle' && j.kind === 'install' && j.current?.id === r.id && r.id !== done) return { ...row, state: 'Sending now', stateKey: 'sending' };
      const st = rowState(row, bn);
      return { ...row, state: st.text, stateKey: st.key };
    };
    const rowById = id => (id ? A().mySounds.find(r => r.id === id) || null : null);
    const incRow = () => A().mySounds.find(r => r.source === 'connect' && r.fileName === INCEPTION_FILE) || null;
    const strOrNull = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
    const appRow = ({ id, manifest: m } = {}) => {
      if (!SOUND_ID_RE.test(String(id || ''))) return null;
      return {
        id, source: 'app', fileName: null, title: String(m?.title || id.split('_')[0]).slice(0, 40),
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
      // F: every sound of this app that is on the Orba (or part of it) goes into the ledger, also one left
      // by a close during its send or saved before the ledger existed. The row being sent now waits for its result.
      const onOrba = {};
      for (const r of rows) if (r.source === 'app' && r.stateKey !== 'sending' && countedOnOrba(r)) onOrba[r.id] = r.totalBytes;
      addToLedger(onOrba);
      checkStartUndecided();
      checkStartHeard();
    }
    // Row states follow the Orba's Bass name ("Your Bass sound now"); so does an undecided load.
    let lastBass = null;
    store.subscribe(s => {
      if (noControlReason != null && s.device?.mode === 'control') noControlReason = null;
      checkStartHeard();
      const bn = s.device?.state?.bassName ?? null;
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
        if (!sb?.bytes) throw new Error(`the sample ${ref.fileName} is missing on this PC`);
        samples.set(ref.fileName, toU8(sb.bytes));
      }
      return { part: 'bass', presetName: fileName, presetBytes, samples, title };
    };
    const noteOfPreset = presetBytes => {
      const ref = parseSampleRefs(latin1(presetBytes)).find(r => r.sampleIndex === 0);
      const f = Number(ref?.pitch);
      return f > 0 ? noteName(Math.round(midiOf(f))) : '';
    };
    // The first-time checks need INCEPTION, so where they are required the scan starts at once.
    let connectWanted = required, connectSeen = null;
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

    // ---- --mock --mock-rungs only: the simulated Orba gets INCEPTION, as the real one has it ------
    // Before the first device read (app.js starts the device after every engine is installed).
    if (flags.mock && flags.mockRungs) {
      try {
        const sound = await readConnectSound(INCEPTION_FILE, INCEPTION_NAME);
        const plan = transfer.planSound(sound);
        const t = ctx.device?.t;
        if (typeof t?.fs?.addFile !== 'function' || !t.regs) throw new Error('the simulated Orba has no file store');
        for (const w of plan.wavs) t.fs.addFile(w.dir, w.name, w.bytes);
        t.fs.addFile(plan.preset.dir, plan.preset.name, plan.preset.bytes);
        t.regs.bassName = INCEPTION_NAME;
        log(`simulated Orba: INCEPTION (${plan.wavs.length} samples and the preset) copied in from this PC, and it is the Bass sound`);
      } catch (e) { log(`simulated Orba: INCEPTION could not be copied in: ${e?.message || e}`); }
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

    // ---- jobs ------------------------------------------------------------------------------
    const lines = list => list.filter(Boolean).map((t, i) => ui.h('span', { style: { display: 'block', marginTop: i ? '10px' : '0' } }, t));
    let openConfirm = null;   // { title, text } while one of this engine's confirms is open
    /**
     * ui.confirm with plain text lines, then the focus goes back to the button that asked. While it
     * is open, "Where am I" says the dialog again.
     */
    async function confirmHere({ title, lines: ls = null, body = null, confirmLabel, cancelLabel = 'Not now' }) {
      const texts = ls ? ls.filter(Boolean) : [String(body ?? '')];
      const back = typeof document !== 'undefined' ? document.activeElement : null;
      openConfirm = { title, text: `${title}${/[.?!]$/.test(title) ? '' : '.'} ${texts.join(' ')}` };
      let ok = false;
      try { ok = await ui.confirm({ title, body: ls ? lines(texts) : body, confirmLabel, cancelLabel }); } finally { openConfirm = null; }
      try { if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true }); } catch { /* gone */ }
      return ok;
    }
    const soundOf = b => ({ part: 'bass', presetName: b.presetName, presetBytes: b.presetBytes, samples: b.samples, title: b.title });
    const setBusy = text => { try { host.setBusy?.(text)?.catch?.(() => {}); } catch { /* best effort */ } };
    const keepAwake = on => { try { host.keepAwake?.(on)?.catch?.(() => {}); } catch { /* best effort */ } };
    const update = async (id, patch) => { try { await host.sounds.update(id, patch); } catch (e) { log(`update ${id}: ${logSafe(e)}`); } };
    /** A row marked 'load failed' (the test tone did not work): no later run replaces that mark. */
    const loadFailed = row => /^load failed/.test(String((rowById(row?.id) || row)?.lastResult || ''));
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
      setJob({ kind, rung: null, current: { id: row?.id ?? null, title: row?.title || '' } });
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
    const noteLoadedCount = count => {
      if (![8, 9, 10].includes(count)) return;
      const cur = loadedCounts();
      if (cur[count]) return;
      const next = { ...cur, [count]: iso() };
      if (persist) { try { settingsApi.save({ loadedCounts: next }); } catch (e) { log(`settings: ${e?.message || e}`); } } else loadedCountsMem = next;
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
    async function runInstall({ id, title, sound, plan, resume = false, save = null, source = 'app', fileName = null, rung = null, doneStatus = null, onDone = null }) {
      lastRun = { rowId: id, kind: 'install', rung, title };
      // A finish that sends nothing (refused before its first file) leaves the row as it was (F9).
      const resultBefore = resume ? String(rowById(id)?.lastResult || '') : '';
      setJob({ ...idleJob(), phase: 'saving', kind: 'install', rung, current: { id, title },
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
        const res = await transfer.installAndVerify(sound, { consent, resume, isCancelled: () => !!A().job.stopRequested, onStep: stepper() });
        stage = 'done';
        out = { ok: true, res, err: null };
        // F: the sound is on the Orba: its bytes count toward the 200 MB from now on, Recycle Bin or not.
        addToLedger({ [id]: plan.totalBytes });
        if (source === 'app') await update(id, { installedAt: iso(), lastResult: 'on the Orba' });
        else if (fileName) connectOnOrba.add(fileName);
        noteRate(res, resume);
        if (!controlBack(res)) noteNoControl();
        // A first-time step passes only with control back (E): then its caller says what went wrong,
        // and nothing here says "Next" first.
        if (!rung || controlBack(res)) {
          const text = `${title} is on your Orba. Every file was checked. Nothing is loaded yet.`;
          setJob({ progress: doneProgress(text) });
          ui.status(doneStatus || `${text} Next: use it as your Bass sound.`);
          ctx.engines.earcons?.play?.('ok');
        }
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
          if (lr !== 'not sent') addToLedger({ [id]: plan.totalBytes });
          // A finish (resume) that sent nothing keeps what the row said before ("stopped 3 of 10"): its files
          // from the earlier send are still on the Orba.
          const stored = lr === 'not sent' && resultBefore ? resultBefore : lr;
          if (source === 'app') await update(id, lr === 'on the Orba' ? { installedAt: iso(), lastResult: lr } : { lastResult: stored });
          else if (lr === 'on the Orba' && fileName) connectOnOrba.add(fileName);
          const cancel = e?.kind === 'cancel';
          if (lr === 'on the Orba' && cancel && !transfer.stopped) {
            const text = `${title} is on your Orba. Every file was checked. Nothing is loaded yet.`;
            out = { ok: true, res: null, err: null };
            if (!controlBack(null)) noteNoControl();
            if (!rung || controlBack(null)) {
              setJob({ progress: doneProgress(text) });
              ui.status(doneStatus || `${text} Next: use it as your Bass sound.`);
            }
            return out;
          }
          const err = lr !== 'on the Orba' ? failText(pe, extra) : {
            text: `${title} is on your Orba. Every file was checked.${cancel ? '' : ` ${pe.text}`}`,
            next: !transfer.stopped || /Check the Orba/.test(pe.next) ? pe.next : 'Press Check the Orba before loading it.',
          };
          // Nothing was sent: the sound is saved and in My sounds now, under the name step 4 would use.
          // (A finish that sent nothing: the row is still unfinished, so its button is Finish sending.)
          if (lr === 'not sent' && source === 'app' && !rung) err.next = sendAgainNext(err.next, title, /^(stopped|sending|incomplete)/.test(stored) ? finishName(title, source) : null);
          if (lr !== 'partial' && lr !== 'on the Orba' && transfer.stopped && !/Check the Orba/.test(err.next)) {
            err.next = rung ? 'Press Check the Orba, then Setup 2 again.' : `Press Check the Orba, then ${finishName(title, source)}.`;
          }
          // A stop the user asked for: the button that sends the rest, by its name.
          if (!rung && /^Press Finish sending in My sounds to send the rest/.test(err.next)) err.next = `Press ${finishName(title, source)} to send the rest.`;
          // A stop the user asked for in First time 2 (no latch): the press that finishes it is First time 2.
          if (rung && cancel && !transfer.stopped) err.next = 'Press Setup 2 again to send the rest.';
          showError(err);
        }
      } finally {
        setBusy(null);
        keepAwake(false);
        // L2: the rows (this one no longer "Sending now": its stored result) and the caller's record of a pass
        // go first, while the job still shows sending: the first screen after the job is then the next one
        // (USE, Setup 3), never SEND or Setup 2 again for a moment.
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
      if (required) {
        const used = preflightNow().spaceUsed;
        if (used + plan.totalBytes > SPACE_LIMIT) {
          showErrorFor('install', { id: null, title: d.nameStem }, { text: `This sound would take the app over 200 MB on your Orba (it has put ${mbOrZero(used)} there). Nothing was sent.`, next: 'Make a shorter sound.' });
          return false;
        }
      }
      const bn = s0.device?.state?.bassName;
      const ok = await confirmHere({
        title: `Put ${built.title} on your Orba?`,
        lines: [
          `This sends ${plural(plan.wavs.length + 1, 'file')} (${mbText(plan.totalBytes)}) to the Orba, then reads every file back to check it.`,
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
        if (!required || spaceCounted(rowById(row.id) || row)) return null;
        const used = preflightNow().spaceUsed;
        if (used + (Number(plan.totalBytes) || 0) <= SPACE_LIMIT) return null;
        return { text: `This sound would take the app over 200 MB on your Orba (it has put ${mbOrZero(used)} there). Nothing was sent.`, next: row.source === 'app' ? 'Make a shorter sound.' : '' };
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
     * mode 'user' (a new decision: keep it or put the old Bass back), 'putBack' (ends the decision) or
     * 'rung' (a first-time step; its caller decides what passed). -> { ok, res, err, assignSent, controlBack }
     */
    async function runLoad({ row, sound, plan, mode = 'user', rung = null, before = '', back = { kind: null, ref: null }, doneText = null, doneStatus = null, onLoaded = null }) {
      const title = row.title;
      lastRun = { rowId: row.id, kind: 'load', rung, title };
      // F4: the way back is written down before the load, so a close or crash in between still knows it.
      if (row.source === 'app' && (mode === 'user' || rung === 'r13d')) {
        // backRef only in the store's forms (a My sounds id, connect:<file>, a name_uuid file): a library
        // file with another name would make the store refuse the whole patch, bassBefore with it.
        const ref = back?.ref ? String(back.ref).slice(0, 120) : null;
        await update(row.id, { bassBefore: String(before || '').slice(0, 60) || null, backRef: ref && backKindOf(ref) ? ref : null, keptAt: null });
      }
      // current.putBack: this load is the way back of the last one ("Put X back…"): RUN says so, under DECIDE's kicker.
      setJob({ ...idleJob(), phase: 'loading', kind: 'load', rung, current: { id: row.id, title, ...(mode === 'putBack' ? { putBack: true } : {}) },
        progress: { ...progressView({ phase: 'check', label: 'Checking the files on the Orba…' }), text: 'Checking the files on the Orba…' } });
      setBusy(`Loading ${title} on the Orba`);
      keepAwake(true);
      ui.status(`Loading ${title}. First every file on the Orba is checked. Do not unplug it.`);
      let assignSent = false, res = null, err = null;
      assignNoted = null;
      try {
        const consent = { kind: 'load', presetName: plan.preset.name, at: Date.now() };
        res = await transfer.loadAfterVerify(sound, { consent, onStep: stepper() });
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
          } else if ((mode === 'putBack' || rung === 'r13c' || rung === 'r13e') && undecided(prevLl)) {
            // A put back (or a first-time load) never makes a new decision; it ends the one before.
            setA({ lastLoad: { ...prevLl, decision: 'putBack' } });
          }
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
        if (row.source === 'app') await update(row.id, { loadedAt: iso() });
        noteLoadedCount(plan.wavs.length);
        const text = doneText || (mode === 'putBack' ? `${title} is your Bass sound again.` : `${title} is your Bass sound now.`);
        // doneStatus may be a function: null from it means the caller says what happened (no done text,
        // no ok sound), e.g. First time 4 failed by an unplug while this load was ending.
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
        // own button finishes it (Finish sending, or Finish putting <title> on the Orba for a Connect sound).
        if (!assignSent && NOT_COMPLETE_RE.test(err?.message || '')) {
          // A test tone that did not work stays 'load failed' for good (A), whatever a later run finds.
          if (row.source === 'app') { if (!loadFailed(row)) await update(row.id, { lastResult: 'incomplete' }); }
          else if (row.fileName) connectOnOrba.delete(row.fileName);
          pe.next = mode !== 'rung' ? `Press ${finishName(row.title, row.source)} first.`
            : row.source === 'app' ? 'Nothing was loaded. Press Setup 2 again.' : 'Nothing was loaded.';
        }
        showError(pe);
      }
      syncPending();
      await refreshList().catch(() => {});
      return { ok: !err, res, err, assignSent, controlBack: cb };
    }

    async function load(rowId = A().selected) {
      const s0 = store.get();
      const row = rowById(rowId);
      const why = loadBlocker(s0, env(s0), row);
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
      const w = loadWording(row, { backText: back.text, count: n, countLoaded: !!loadedCounts()[n] });
      const ok = await confirmHere({ title: w.title, lines: w.lines, confirmLabel: w.confirmLabel, cancelLabel: 'Not now' });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const s1 = store.get();
      const why2 = loadBlocker(s1, env(s1), rowById(row.id));
      if (why2) { ui.status(why2, 'warn'); return false; }
      await runLoad({ row, sound, plan, mode: 'user', before, back });
      return true;
    }

    // ---- F4: keep it, or put the old Bass back ------------------------------------------------
    function putBackBlocker(s, e = env(s)) {
      if (jobBusy(s)) return BUSY_TEXT;
      const ll = s.addSound?.lastLoad;
      if (ll?.decision === 'rung') return 'During the setup, Setup 5 puts INCEPTION back.';
      if (required && rungsOf(s).awaitingHeard) return AWAIT_HEARD_TEXT;
      // J: the Orba named its Bass before, but no single sound of that name is known to be it (a
      // namesake of this app never loaded here, or two sounds of that name): never "no earlier Bass".
      if (undecided(ll) && ll.bassBefore && !ll.backKind) return `This app cannot tell which ${ll.bassBefore} was your Bass. Use the stock Bass now.`;
      if (!undecided(ll) || !ll.backKind || !ll.bassBefore) return 'There is no earlier Bass sound to put back.';
      if (norm(s.device?.state?.bassName) !== norm(ll.title)) return `${ll.title} is not your Bass sound now.`;
      const w = wayBackPreflight(s, e);
      if (w) return w;
      if (ll.backKind === 'mine') {
        const row = rowById(ll.backRef);
        if (!row) return `${ll.bassBefore} is not in My sounds here any more. Use the stock Bass instead.`;
        if (['pc', 'stopped', 'partial', 'failed'].includes(row.stateKey)) return `${row.title} cannot be loaded from here. Use the stock Bass instead.`;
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
      if (ll?.decision === 'rung') return 'The test tone is not kept. Setup 5 puts INCEPTION back.';
      if (required && rungsOf(s).awaitingHeard) return AWAIT_HEARD_TEXT;
      if (!ll || ll.decision != null || !ll.title) return 'There is no new Bass sound to keep.';
      if (norm(s.device?.state?.bassName) !== norm(ll.title)) return `${ll.title} is not your Bass sound now.`;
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

    /** "Use the stock Bass now": only while a new sound is undecided and the in-app way back is refused. */
    function stockNowBlocker(s, e = env(s)) {
      if (jobBusy(s)) return BUSY_TEXT;
      const ll = s.addSound?.lastLoad;
      if (!undecided(ll)) return 'There is no new Bass sound to replace.';
      const dv = s.device || {};
      if (s.addSound?.latchStopped) return 'An earlier send stopped early. Press Check the Orba first.';
      if (dv.status !== 'ready') return usbWhy(dv);
      if (dv.mode !== 'control') return readOnlyWhy(dv, e);
      const side = sidePreflight(e);
      if (side) return side;
      if (norm(dv.state?.bassName) === norm(STOCK_BASS_NAME)) return `${STOCK_BASS_NAME} is your Bass sound already.`;
      if (ll.decision === 'rung' && rungsOf(s).awaitingHeard) return 'First say if you heard the test tone (Setup 4).';
      const inApp = ll.decision === 'rung' ? rungBlocker('r13e', s) : putBackBlocker(s, e);
      if (!inApp) return ll.decision === 'rung' ? 'Setup 5 can put INCEPTION back. Use that.' : `Put ${ll.bassBefore} back is ready. Use that.`;
      return null;
    }
    async function stockNow() {
      const why = stockNowBlocker(store.get());
      if (why) throw own(why);
      const ll = A().lastLoad;
      const ok = await confirmHere({
        title: 'Use the stock Bass now?',
        lines: [`This loads ${STOCK_BASS_NAME}, a sound that came with your Orba, in place of ${ll.title}.`, ll.decision === 'rung' ? 'It does not finish Setup 5.' : ''],
        confirmLabel: 'Use the stock Bass',
      });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const why2 = stockNowBlocker(store.get());
      if (why2) { ui.status(why2, 'warn'); return false; }
      const done = await actions.run('sound.load', { part: 'bass', fileName: STOCK_BASS_FILE }, { source: 'click' });
      if (done) await settleLibraryBack(ll, `Loading ${STOCK_BASS_NAME}`);
      return done;
    }

    /**
     * N: the way back from an undecided load that is on screen now (BACK_WAYS), or null: during the
     * first-time checks First time 4's answer first, then First time 5; else Put <before> back; the
     * stock Bass whenever the screen shows "Use the stock Bass now" in its place.
     */
    function wayNow(s = store.get()) {
      const ll = s.addSound?.lastLoad;
      if (!undecided(ll)) return null;
      if (ll.decision === 'rung') {
        if (required && rungsOf(s).awaitingHeard) return 'answerFirst';
        return stockNowBlocker(s) ? 'firstTime' : 'stock';
      }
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
      if (undecided(ll) && ll.decision !== 'rung' && String(ll.id || '').startsWith('connect:') && ll.bassBefore) {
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
        // R: the button the close question named (Heard while First time 4 waits, First time 5, the
        // stock Bass, or Put back). Add sound is shown only when it is not the screen already (a new
        // mount would drop the focus).
        const s = store.get();
        focusTarget = focusTargetFor(wayNow(s), s.addSound?.lastLoad);
        if (s.ui?.view !== 'addsound') { try { ctx.showView?.('addsound'); } catch (e) { log(`show put back: ${e?.message || e}`); } }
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
      const rung = required && row.id === readRungs().steps.r13b?.id && !rungsOf().allPassed;
      // cut (F8): DECIDE says the app was closed while it loaded, never that the Orba did not answer.
      setA({ lastLoad: { id: row.id, title: row.title, bassBefore: row.bassBefore || '', backKind: kind, backRef: kind ? row.backRef : null, decision: rung ? 'rung' : null, at: 0, restored: true, ...(cut ? { unclear: true, cut: true } : {}) } });
      syncPending();
      log(`start: ${row.title} is the Bass sound and was not kept${cut ? ' (the app was closed while it loaded)' : ''}; undecided again`);
    }
    /**
     * On start (C): First time 4 loaded the test tone in an earlier session and no answer was given. If
     * the Orba does not report the test tone as its Bass once it is ready, the Orba may have restarted
     * on it: failed for good, never asked.
     */
    function checkStartHeard() {
      if (!installDone || startHeardChecked || !required) return;
      const s = store.get();
      if (s.device?.status !== 'ready' || jobBusy(s)) return;
      const bn = s.device?.state?.bassName;
      if (!bn) return;
      startHeardChecked = true;
      const cur = readRungs(), d = cur.steps.r13d || {};
      if (!d.loadedAt || d.passedAt || d.failedAt || readToneFailed() || session.awaitHeard) return;
      const title = testTitleOf(s);
      if (!title || norm(bn) === norm(title)) return;
      failForGood('the Orba was not playing the test tone when the app started again').catch(e => log(`fail: ${e?.message || e}`));
      ui.status(`Your Orba is not playing the test tone now, so Setup 4 cannot pass. ${NOT_AGAIN_TEXT} Next: Setup 5 puts INCEPTION back.`, 'warn');
    }
    /** The test tone's title: its My sounds row, else the stem of the saved id (TestTone1_<uuid>). */
    const testTitleOf = (s = store.get()) => {
      const id = readRungs().steps.r13b?.id;
      if (!id) return '';
      return (s.addSound?.mySounds || []).find(r => r.id === id)?.title || String(id).split('_')[0];
    };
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
      // R: it names the way back on screen (while First time 4 waits: the answer first).
      ui.status(remindText(ll, wayNow()), 'warn', { speak: 'now' });
    }, 60000);
    remindTimer?.unref?.();

    // ---- read-only checks: First time 1 and 5, and "Check <title> on the Orba" -------------------
    /** One verifyOnOrba run with the job, busy and keep-awake around it. -> { ok, res, err } */
    async function runVerify({ row, sound, plan, rung = null, doneText = null, onDone = null }) {
      const title = row.title;
      lastRun = { rowId: row.id, kind: 'verify', rung, title };
      setJob({ ...idleJob(), phase: 'checking', kind: 'verify', rung, current: { id: row.id, title },
        progress: { ...progressView({ phase: 'check', label: `Checking ${title} on the Orba…` }), text: `Checking ${title} on the Orba…` } });
      setBusy(`Checking ${title} on the Orba`);
      keepAwake(true);
      ui.status(`Checking ${title} on the Orba. Only reading, nothing is written.`);
      let res = null, err = null;
      try {
        if (typeof transfer.verifyOnOrba !== 'function') throw own('Checking a sound on the Orba is not ready in this window yet. Restart the app.');
        res = await transfer.verifyOnOrba(sound, { consent: { kind: 'verify', presetName: plan.preset.name, at: Date.now() }, onStep: stepper() });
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
      if (ok) {
        if (row.source === 'connect' && row.fileName) connectOnOrba.add(row.fileName);
        const text = doneText || `${title} on your Orba matches the copy on this PC.`;
        setJob({ progress: doneProgress(text) });
        ui.status(text);
      } else {
        if (row.source === 'connect' && row.fileName && fp) connectOnOrba.delete(row.fileName);
        // A test tone that did not work stays 'load failed' for good (A): never 'incomplete', never "Finish sending".
        const failedRow = row.source === 'app' && loadFailed(row);
        if (row.source === 'app' && fp?.kind === 'missing' && !rung && !failedRow) await update(row.id, { lastResult: 'incomplete' });
        let pe;
        // O: read everything, but the hold saw an unexpected reply: neither a replug nor Check the
        // Orba brings control back (nothing is latched), a restart of the app does.
        if (!err && !controlBack(res)) { noteNoControl(); pe = noControlVerify(rung); }
        else if (!err) pe = { text: `The check of ${title} did not read every file.`, next: 'Nothing was written. Press it again.' };
        else if (fp?.kind === 'missing') pe = { text: `${title} is not complete on your Orba.`, next: row.source === 'app' && !rung && !failedRow ? `Press ${finishName(title)}.` : 'Nothing was written.' };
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
      lastRun = { rowId: null, kind: 'check', rung: null, title: null };
      setJob({ ...idleJob(), phase: 'checking', kind: 'check',
        progress: { ...progressView({ phase: 'check', label: 'Checking the Orba…' }), text: 'Checking the Orba…' } });
      // The close question names what runs (its detail line is never empty while the page asks to stay).
      setBusy('Checking the Orba');
      ui.status('Checking the Orba. Only reading, nothing is written.');
      try {
        await transfer.healthCheck({ consent: { kind: 'check', at: Date.now() }, onStep: stepper() });
        setA({ lastCheck: { at: Date.now(), result: 'ok' } });
        syncLatch();
        const clear = !transfer.stopped;
        // L: the check read the Orba again; its Bass name settles an undecided load once the job ends.
        if (clear) bassFresh = true;
        // F3: the stopped setup step's own error ("…Wait 10 seconds, then press Check the Orba.") is done
        // with: the step shows its recovery line ("Press Setup 2 again…") instead.
        const rr = A().stoppedRun?.rung;
        if (clear && rr && session.errors?.[rr]) { delete session.errors[rr]; bump(); }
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
      const onOrba = row.stateKey !== 'pc';
      const ok = await confirmHere({
        title: `Move ${row.title} to the Recycle Bin?`,
        body: onOrba ? TRASH_ON_ORBA_TEXT : 'It is not on your Orba. You can make it again from its sound file.',
        confirmLabel: 'Move to the Recycle Bin', cancelLabel: 'Keep it',
      });
      if (!ok) { ui.status('Cancelled. The sound was kept.'); return false; }
      if (jobBusy(store.get())) { ui.status(BUSY_TEXT, 'warn'); return false; }
      // F: its files stay on the Orba, so its bytes stay counted (the ledger keeps them after the row is gone).
      if (row.source === 'app' && countedOnOrba(row)) addToLedger({ [row.id]: row.totalBytes });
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

    // ---- F1: the first-time checks ----------------------------------------------------------------
    const passRung = (id, extra = {}) => {
      const cur = readRungs();
      const layout = cur.layout || currentLayout();
      writeRungs({ ...cur, layout, steps: { ...cur.steps, [id]: { ...(cur.steps[id] || {}), ...extra, passedAt: iso() } } });
      delete session.errors[id];
    };
    const setRungError = (id, text) => { session.errors[id] = text; bump(); };
    const NO_CONTROL_RUNG = n => ({ text: 'It loaded, but control of the Orba did not come back.', next: restartThen(`Setup ${n}`) });
    const said = p => [p.text, p.next].filter(Boolean).join(' ');
    const rungErrorText = out => { const j = A().job.error; return j ? said(j) : out?.err ? said(plainError(out.err)) : 'It did not pass. Try again.'; };
    /** The test tone row First time 2 finishes again (H): still listed, made here, not partial and not 'load failed'. */
    const reuseRow = (s = store.get()) => {
      const id = readRungs().steps.r13b?.id;
      const old = id ? (s.addSound?.mySounds || []).find(r => r.id === id) || null : null;
      if (!old || old.source !== 'app' || ['partial', 'failed'].includes(old.stateKey)) return null;
      return /^(partial|load failed)/.test(String(old.lastResult || '')) ? null : old;
    };
    function rungBlocker(id, s = store.get()) {
      if (!required) return NOT_NEEDED_TEXT;
      if (jobBusy(s)) return BUSY_TEXT;
      const r = rungsOf(s);
      // While First time 4 waits for its answer, nothing else on the Orba starts (C).
      if (r.awaitingHeard && id !== 'r13d') return AWAIT_HEARD_TEXT;
      const step = r.steps.find(x => x.id === id);
      if (!step || !['ready', 'failed'].includes(step.state)) return step?.why || 'This step is not available right now.';
      const e = env(s);
      // First time 2 is a send (space too, unless it finishes a row whose bytes are counted already);
      // First time 4 is a load (no space item).
      if (id === 'r13b') return devicePreflight(s, e) || gateWhy(e, 'rungSend', { ladder: true, except: spaceCounted(reuseRow(s)) ? ['space'] : [] });
      if (id === 'r13d') return devicePreflight(s, e) || gateWhy(e, 'rungLoad', { ladder: true });
      const w = wayBackPreflight(s, e);
      if (w) return w;
      if (id === 'r13c') return isIncBass(s) ? `INCEPTION is your Bass sound now. Press ${RUNG_STOCK_TITLE} first.` : loadBatteryWhy(s);
      if (id === 'r13e') return isIncBass(s) ? null : loadBatteryWhy(s);
      return null;
    }
    async function readInception(what) {
      const row = incRow();
      if (!row) throw own(NO_INCEPTION_TEXT);
      try { const sound = await readRowSound(row); return { row, sound, plan: transfer.planSound(sound) }; } catch (e) {
        log(`INCEPTION read: ${logSafe(e)}`);
        throw own(`The copy of INCEPTION on this PC could not be read, so ${what}. Make sure the Artiphon folder is on this PC.`);
      }
    }
    // A read error a setup step got before its confirm, by step: a later read that works clears it (the
    // copy can be read now), while an error from the Orba itself stays until that step runs again.
    const readErrs = {};
    const setReadError = (rung, pe) => { readErrs[rung] = said(pe); setRungError(rung, readErrs[rung]); };
    const clearReadError = rung => {
      const was = readErrs[rung];
      delete readErrs[rung];
      if (was && session.errors[rung] === was) { delete session.errors[rung]; bump(); }
    };
    // rung: the setup step that asked; its screen shows the reason as the step's error (not only the status line).
    const quietRead = async (what, rung = null) => {
      try { const inc = await readInception(what); if (rung) clearReadError(rung); return inc; } catch (e) { const pe = plainError(e); showError(pe, null); if (rung) setReadError(rung, pe); return null; }
    };

    async function rungVerify() {
      const why = rungBlocker('r13a');
      if (why) throw own(why);
      const inc = await quietRead('nothing was checked', 'r13a');
      if (!inc) return false;
      const ok = await confirmHere({ title: 'Check INCEPTION on your Orba?', lines: ['This only reads. Nothing is written.'], confirmLabel: 'Check INCEPTION' });
      if (!ok) { ui.status('Cancelled. Nothing was checked.'); return false; }
      const why2 = rungBlocker('r13a');
      if (why2) { ui.status(why2, 'warn'); return false; }
      const hadPassed = !!readRungs().steps.r13a?.passedAt;
      // L2: the pass is recorded before the job shows idle (onDone), so the first screen after it is the next
      // step's (CHECKLIST), never Setup 1 again for a moment.
      let passed = false;
      const pass = o => {
        if (passed || !o.ok) return;
        passed = true;
        session.checked = true;
        session.checkedAt = iso();
        session.mismatch = false;
        connectOnOrba.add(INCEPTION_FILE);
        const cur = readRungs();
        // A pass never hides a changed port layout: the saved one stays until Start again.
        passRung('r13a', { transcript: o.res?.transcript?.savedAs ?? null });
        if (cur.layout && currentLayout() && cur.layout !== currentLayout()) log('first time 1: the port layout differs from the saved one');
      };
      const out = await runVerify({ ...inc, rung: 'r13a', doneText: 'INCEPTION on your Orba matches the copy on this PC.', onDone: pass });
      if (out.ok) {
        pass(out);
        const r = rungsOf();
        const nextStep = r.steps.find(x => x.state === 'ready' || x.state === 'failed' || x.ask);
        ui.status(`INCEPTION on your Orba matches the copy on this PC. ${r.unlocked ? 'You can send and load your own sounds.' : nextStep ? `Next: ${nextStep.title}.` : r.message}`);
        return true;
      }
      session.checked = false;
      const kind = out.firstProblem?.kind;
      if ((kind === 'missing' || kind === 'differs') && hadPassed) { session.mismatch = true; setRungError('r13a', MISMATCH_TEXT); ui.status(MISMATCH_TEXT, 'error'); }
      // F10: the same bytes give the same answer, so the text names the step that can change it.
      else if (kind === 'missing' || kind === 'differs') setRungError('r13a', `${kind === 'missing' ? 'INCEPTION is not complete on your Orba.' : 'INCEPTION on your Orba is not the same as the copy on this PC.'} ${INCEPTION_AGAIN_TEXT}`);
      else setRungError('r13a', rungErrorText(out));
      return true;
    }

    /**
     * First time 2: TestTone1 is built once; retries, and a press after Start again, finish that same
     * row (resume), never a fresh build (H). A new name (TestTone2..9, then TestTon10..99) only when
     * that row is partial, 'load failed' or gone from My sounds.
     */
    const freeToneName = () => {
      const used = new Set(readRungs().tones || []);
      return TEST_TONE_NAMES.find(n => !used.has(n) && !takenBy(n)) || '';
    };
    async function rungInstall() {
      const why = rungBlocker('r13b');
      if (why) throw own(why);
      const old = reuseRow();
      const reuse = !!old;
      let built = null, sound, plan, id, title;
      try {
        if (reuse) { sound = await readRowSound(old); plan = transfer.planSound(sound); id = old.id; title = old.title; }
        else {
          const name = freeToneName();
          if (!name) throw own('Every test tone name was used already, so no new one is made. Save a problem report from Help.');
          built = buildBassSound(analyzeSource(makeTestTone()), { name });
          sound = soundOf(built);
          plan = transfer.planSound(sound);
          title = built.title;
          id = `${built.stem}_${built.presetName.slice(built.stem.length + 1).replace(/\.artipreset$/, '')}`;
          if (!SOUND_ID_RE.test(id)) throw own('The test tone got a name this app cannot store.');
        }
      } catch (e) {
        log(`test tone: ${e?.message || e}`);
        const pe = e?.own ? plainError(e) : { text: 'The test tone could not be made. Nothing was sent.', next: 'Try again. If it keeps happening, look at Diagnostics.' };
        showError(pe, null);
        setReadError('r13b', pe);
        return false;
      }
      clearReadError('r13b');
      const n = plan.wavs.length;
      const ok = await confirmHere({
        title: 'Send a test tone to your Orba?',
        lines: [`It sends ${n + 1} small files (about ${mbText(plan.totalBytes)}) and reads each back.`,
          reuse ? 'Files already on the Orba are checked, not sent again.' : '', 'Nothing is loaded.', 'The files stay on the Orba; this app cannot remove them.'],
        confirmLabel: 'Send the test tone',
      });
      if (!ok) { ui.status('Cancelled. Nothing was sent to the Orba.'); return false; }
      const why2 = rungBlocker('r13b');
      if (why2) { ui.status(why2, 'warn'); return false; }
      // The row's id is kept before the run, so every later press finishes this same sound.
      if (!reuse) { const c2 = readRungs(); writeRungs({ ...c2, steps: { ...c2.steps, r13b: { id } } }); }
      // The name is used up only once the row is really built (saved on this PC), never by a press alone.
      const saveTone = reuse ? null : async () => {
        await saveBuilt(built, id, { name: 'test tone', seconds: 2 })();
        const c3 = readRungs();
        if (!(c3.tones || []).includes(title)) writeRungs({ ...c3, tones: [...(c3.tones || []), title] });
      };
      // Pass = install ok AND control back (E). A retry is a resume: nothing is sent twice.
      // L2: recorded before the job shows idle (onDone), so the first screen after it is Setup 3, never Setup 2 again.
      let passed = false;
      const pass = o => {
        if (passed || !o.ok || !controlBack(o.res)) return;
        passed = true;
        passRung('r13b', { id, rate: o.res?.rate ?? null, transcript: o.res?.r?.transcript?.savedAs ?? o.res?.transcript?.savedAs ?? null });
      };
      const out = await runInstall({
        id, title, sound, plan, resume: reuse, rung: 'r13b', save: saveTone,
        doneStatus: `${title} is on your Orba. Every file was checked. Next: Setup 3.`, onDone: pass,
      });
      if (!passed) pass(out);
      if (!passed && out.ok) { showError({ ...NO_CONTROL_SEND }); setRungError('r13b', said(NO_CONTROL_SEND)); }
      else if (!passed) setRungError('r13b', rungErrorText(out));
      return true;
    }

    async function rungStock() {
      const s0 = store.get();
      const step = rungsOf(s0).steps.find(x => x.id === 'r13c');
      if (!required || !step?.preAction) throw own(step?.why || 'The stock Bass is not needed for this step now.');
      const w = jobBusy(s0) ? BUSY_TEXT : rungsOf(s0).awaitingHeard ? AWAIT_HEARD_TEXT : wayBackPreflight(s0, env(s0));
      if (w) throw own(w);
      const ok = await confirmHere({
        title: 'Use the stock Bass for a moment?',
        lines: [`This loads ${STOCK_BASS_NAME}, a sound that came with your Orba. Then INCEPTION can be loaded with the app’s own steps.`],
        confirmLabel: 'Use the stock Bass',
      });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      if (jobBusy(store.get())) { ui.status(BUSY_TEXT, 'warn'); return false; }
      return actions.run('sound.load', { part: 'bass', fileName: STOCK_BASS_FILE }, { source: 'click' });
    }

    async function rungKnownLoad() {
      const why = rungBlocker('r13c');
      if (why) throw own(why);
      const inc = await quietRead('nothing was loaded', 'r13c');
      if (!inc) return false;
      const ok = await confirmHere({ title: 'Use INCEPTION as your Bass sound?', lines: ['Your Orba has played it before. This checks the app’s own load steps before a new sound.'], confirmLabel: 'Load INCEPTION' });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const why2 = rungBlocker('r13c');
      if (why2) { ui.status(why2, 'warn'); return false; }
      // L2: the pass is recorded before the job shows idle (onLoaded), so the first screen after it is Setup 4,
      // never Setup 3 (part 1, with INCEPTION the Bass again) for a moment.
      let passed = false;
      const pass = ({ ok, cb }) => { if (passed || !ok || !cb) return; passed = true; passRung('r13c', { bassBefore: INCEPTION_NAME }); };
      const out = await runLoad({ ...inc, mode: 'rung', rung: 'r13c', doneText: 'INCEPTION is your Bass sound. The app’s own load steps work.', doneStatus: 'INCEPTION is your Bass sound. The app’s own load steps work. Next: Setup 4.', onLoaded: pass });
      if (out.ok && out.controlBack) { pass({ ok: true, cb: true }); return true; }
      if (out.ok) showError(NO_CONTROL_RUNG(3));
      setRungError('r13c', out.ok ? `${NO_CONTROL_RUNG(3).text} ${NO_CONTROL_RUNG(3).next}` : rungErrorText(out));
      return true;
    }

    /** First time 4 failed after its assign went out (or did not sound right): never loaded again. */
    async function failForGood(text) {
      session.awaitHeard = false;
      heardFailPending = null;
      delete session.errors.r13d;
      const cur = readRungs();
      const testId = cur.steps.r13b?.id;
      // The durable mark first (A): Start again never clears it, so this test tone is never loaded again.
      if (!readToneFailed()) writeToneFailed({ at: iso(), rowId: testId ?? null, why: String(text || '') });
      writeRungs({ ...cur, steps: { ...cur.steps, r13d: { ...(cur.steps.r13d || {}), failedAt: iso(), heard: false } } });
      if (testId) await update(testId, { lastResult: 'load failed' });
      setA({ helpSection: 'restart' });
      log(`first time 4 failed for good: ${text}`);
      await refreshList().catch(() => {});
      bump();
    }
    async function rungLoad() {
      const why = rungBlocker('r13d');
      if (why) throw own(why);
      // The way back must be ready: INCEPTION listed, its plan passes, and it is the Bass now.
      const inc = await quietRead('the way back is not ready. Nothing was loaded', 'r13d');
      if (!inc) return false;
      // These two lock Setup 4 by themselves (its screen says why), so they are not kept as its error:
      // a kept error would come back after Setup 2 or 3 passed again.
      if (!isIncBass()) throw own('INCEPTION must be your Bass sound first, so the way back is ready. Press Setup 3.');
      const test = rowById(readRungs().steps.r13b?.id);
      if (!test) throw own('The test tone is not in My sounds. Press Setup 2.');
      let sound, plan;
      try { sound = await readRowSound(test); plan = transfer.planSound(sound); } catch (e) {
        log(`test tone read: ${logSafe(e)}`);
        // Setup 2 has passed (the test tone is on the Orba), so its button is not on screen: Setup 4 again.
        const pe = { text: 'The copy of the test tone on this PC could not be read. Nothing was loaded.', next: 'Press Setup 4 again, or save a problem report.' };
        showError(pe, null);
        setReadError('r13d', pe);
        return false;
      }
      clearReadError('r13d');
      // After Start again the same test tone may load again: then it is not "the first time".
      const lines = test.loadedAt ? [RUNG_RELOAD_LINE, ...RUNG_LOAD_LINES.slice(1)] : [...RUNG_LOAD_LINES];
      const ok = await confirmHere({ title: 'Use the test tone as your Bass sound?', lines, confirmLabel: 'Use the test tone' });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const why2 = rungBlocker('r13d') || (isIncBass() ? null : 'INCEPTION must be your Bass sound first, so the way back is ready. Press Setup 3.');
      if (why2) { ui.status(why2, 'warn'); return false; }
      // The load's result is recorded before the job shows idle (no await in between): from then on the
      // other screens' guards, the unplug rule and a restart all see First time 4 as waiting for its
      // answer, or as failed for good. Nothing can load another sound, or this one again, in a gap.
      let failing = null;
      const goneBefore = goneSeq;
      const lastLoad = { id: test.id, title: test.title, bassBefore: INCEPTION_NAME, backKind: 'mine', backRef: INCEPTION_ID, decision: 'rung', at: Date.now() };
      const onLoaded = ({ ok, cb, assignSent, err }) => {
        // A disconnect since the load started (the Orba may have restarted on the test tone) is a failure,
        // even when the transfer's last answer said control was back.
        const gone = goneSeq !== goneBefore || store.get().device?.status !== 'ready';
        if (ok && cb && !gone) {
          session.awaitHeard = true;
          const cur = readRungs();
          writeRungs({ ...cur, steps: { ...cur.steps, r13d: { ...(cur.steps.r13d || {}), loadedAt: iso() } } });
          // The answers' settle wait starts now, when the waiting starts.
          setA({ lastLoad: { ...lastLoad, at: Date.now() } });
        } else if (assignSent || ok) {
          // The load went out and did not pass: the Orba may have crashed on it. Never again.
          failing = failForGood(gone ? 'the Orba was disconnected while the test tone loaded'
            : ok ? 'control did not come back after the load' : (err?.message || 'no clear answer'));
          failing.catch(() => {});   // awaited below; this only keeps an early failure from being unhandled
        }
      };
      const waitingNow = () => !!rungsOf().awaitingHeard;
      const out = await runLoad({
        row: test, sound, plan, mode: 'rung', rung: 'r13d', before: INCEPTION_NAME, back: { kind: 'mine', ref: INCEPTION_ID },
        doneText: `${test.title} is your Bass sound now. Play a few notes.`,
        // Said only while First time 4 still waits (an unplug in the meantime has failed it already).
        doneStatus: () => (waitingNow() ? `${test.title} is your Bass sound now. Play a few notes on the Orba, then say if you heard the test tone.` : null),
        onLoaded,
      });
      if (out.ok && out.controlBack && waitingNow()) {
        // The next press is the answer: the focus moves to "I heard it", but only when First time is the
        // panel on screen (the panel never changes by itself; the answer has a short settle wait).
        if (A().panel === 'first') focusTarget = BACK_TARGET.answerFirst;
        delete session.errors.r13d;
        syncPending();
        return true;
      }
      if (out.assignSent || out.ok) {
        setA({ lastLoad: { ...(A().lastLoad?.id === test.id ? A().lastLoad : lastLoad), unclear: true } });
        syncPending();
        // Failed already (in onLoaded, or by an unplug after the load): never a second failForGood.
        await (failing || (rungsOf().failedForGood ? null : failForGood(out.ok ? 'control did not come back after the load' : (out.err?.message || 'no clear answer'))));
        const pe = out.ok && out.controlBack ? { text: 'The Orba was disconnected while the test tone loaded, or before you said if you heard it.' }
          : out.ok ? { text: 'The test tone loaded, but control of the Orba did not come back.' } : plainError(out.err);
        showError({ text: `${pe.text} ${NOT_AGAIN_TEXT}`, next: transfer.stopped ? 'Wait 10 seconds, press Check the Orba, then Setup 5 puts INCEPTION back.' : 'Next: Setup 5 puts INCEPTION back.' });
        return true;
      }
      setRungError('r13d', rungErrorText(out));
      return true;
    }
    /** "It did not sound right": any time First time 4 waits for its answer. */
    function answerBlocker(s = store.get()) {
      if (!required) return NOT_NEEDED_TEXT;
      if (jobBusy(s)) return BUSY_TEXT;
      return rungsOf(s).awaitingHeard ? null : 'Nothing is waiting for an answer.';
    }
    /**
     * "I heard it" (C) also needs the Orba to be playing the test tone right now: nothing latched, the
     * Orba ready and in control, and its Bass is the test tone. "It did not sound right" never waits for that.
     */
    function heardBlocker(s = store.get()) {
      const why = answerBlocker(s);
      if (why) return why;
      if (heardFailPending) return 'The Orba went away before you said if you heard the test tone.';
      if (s.addSound?.latchStopped) return 'An earlier send stopped early. Press Check the Orba first.';
      const dv = s.device || {};
      if (dv.status !== 'ready') return usbWhy(dv);
      if (dv.mode !== 'control') return readOnlyWhy(dv, env(s));
      const title = testTitleOf(s);
      if (!title || norm(dv.state?.bassName) !== norm(title)) return `Your Orba is not playing ${title || 'the test tone'} as its Bass sound now. If it did not sound right, press ${NOT_RIGHT_TITLE}.`;
      return null;
    }
    // Both answers wait a moment after the load result and refuse during a click burst, like Keep: a
    // stray second Enter or click from the confirm never answers before the user has played.
    function answerTooSoon() {
      if (!keepWait(A().lastLoad)) return false;
      ui.status(ANSWER_WAIT_TEXT, 'warn');
      return true;
    }
    function rungHeard() {
      const why = heardBlocker();
      if (why) throw own(why);
      if (answerTooSoon()) return false;
      session.awaitHeard = false;
      const cur = readRungs();
      writeRungs({ ...cur, steps: { ...cur.steps, r13d: { ...(cur.steps.r13d || {}), passedAt: iso(), heard: true } } });
      ui.status('Good: the test tone works. Next: Setup 5 puts INCEPTION back.');
    }
    async function rungNotRight() {
      const why = answerBlocker();
      if (why) throw own(why);
      if (answerTooSoon()) return false;
      await failForGood('it did not sound right');
      ui.status(`The test tone is marked as not working. ${NOT_AGAIN_TEXT} Next: Setup 5 puts INCEPTION back.`, 'warn');
    }

    async function rungPutBack() {
      const why = rungBlocker('r13e');
      if (why) throw own(why);
      const inc = await quietRead('nothing was loaded', 'r13e');
      if (!inc) return false;
      const already = isIncBass();
      const ok = await confirmHere(already
        ? { title: 'Check INCEPTION on your Orba?', lines: ['INCEPTION is your Bass sound already. This only reads. Nothing is written.'], confirmLabel: 'Check INCEPTION' }
        : { title: 'Put INCEPTION back as your Bass sound?', lines: ['Your Orba has played it before. First every file of INCEPTION on the Orba is checked against the copy on this PC.'], confirmLabel: 'Put INCEPTION back' });
      if (!ok) { ui.status(already ? 'Cancelled. Nothing was checked.' : 'Cancelled. Nothing was loaded.'); return false; }
      const why2 = rungBlocker('r13e');
      if (why2) { ui.status(why2, 'warn'); return false; }
      const failed = !!readRungs().steps.r13d?.failedAt || !!readToneFailed();
      const doneStatus = failed
        ? 'INCEPTION is your Bass sound again. The test tone did not work, so sending and loading your own sounds stay off. See Help.'
        : 'INCEPTION is your Bass sound again. The setup is done. You can send and load your own sounds now.';
      // L2: the pass is recorded before the job shows idle (onDone, onLoaded), so the first screen after it is
      // "The setup is done", never Setup 5 again for a moment.
      let passed = false;
      const pass = ({ ok, cb }) => {
        if (passed || !ok || !cb) return;
        passed = true;
        passRung('r13e');
        if (undecided(A().lastLoad)) decide('putBack');
      };
      const out = already
        ? await runVerify({ ...inc, rung: 'r13e', doneText: 'INCEPTION is your Bass sound, and it matches the copy on this PC.', onDone: o => pass({ ok: o.ok, cb: true }) })
        : await runLoad({ ...inc, mode: 'rung', rung: 'r13e', doneText: 'INCEPTION is your Bass sound again.', doneStatus, onLoaded: pass });
      if (out.ok && (already || out.controlBack)) {
        pass({ ok: true, cb: true });
        if (already) ui.status(doneStatus);
        return true;
      }
      if (out.ok) showError(NO_CONTROL_RUNG(5));
      setRungError('r13e', out.ok ? `${NO_CONTROL_RUNG(5).text} ${NO_CONTROL_RUNG(5).next}` : rungErrorText(out));
      return true;
    }

    /**
     * Start again (A): refused for good once the test tone failed on this Orba (the durable mark), and
     * while First time 4 waits for its answer.
     */
    function resetBlocker(s = store.get()) {
      if (!required) return NOT_NEEDED_TEXT;
      if (jobBusy(s)) return BUSY_TEXT;
      if (readToneFailed()) return RESET_REFUSED_TEXT;
      if (rungsOf(s).awaitingHeard) return AWAIT_HEARD_TEXT;
      return null;
    }
    async function rungReset() {
      const why = resetBlocker();
      if (why) throw own(why);
      const ok = await confirmHere({
        title: 'Start the setup again?',
        lines: ['This clears the five setup steps on this PC. Sending and loading your own sounds stay off until all five pass again.', 'Nothing on the Orba changes.'],
        confirmLabel: 'Start again',
      });
      if (!ok) { ui.status('Cancelled. The setup was kept.'); return false; }
      const why2 = resetBlocker();
      if (why2) { ui.status(why2, 'warn'); return false; }
      Object.assign(session, { checked: false, checkedAt: null, mismatch: false, awaitHeard: false, errors: {} });
      // The test tone row is kept (H): First time 2 finishes it again (a resume), so no name is used up.
      const cur = readRungs();
      const toneId = cur.steps.r13b?.id;
      writeRungs({ layout: null, steps: toneId ? { r13b: { id: toneId } } : {}, tones: cur.tones || [] });
      ui.status('The setup was cleared. Start with Setup 1.');
      return true;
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
    const onView = s => {
      const on = s.ui?.view === 'addsound';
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
      // The Help panel opens at a section once (after the test tone failed); leaving it ends that.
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
        at: iso(), simulated: !!flags.mock, mockRungs: !!flags.mockRungs, required, layout: currentLayout(),
        // testToneFailed: the durable mark and its reason (F5), so a report made after a restart still says what happened.
        inAppRungs: readRungs(), testToneFailed: readToneFailed(), session, rungs: a.rungs, checklist: a.checklist, latch: a.latch, stoppedRun: a.stoppedRun,
        lastCheck: a.lastCheck, recovery: a.recovery, lastLoad: a.lastLoad, transferRate: savedRate(), loadedCounts: loadedCounts(),
        job: { phase: a.job.phase, kind: a.job.kind, error: a.job.error }, transferStopped: transfer.stopped || null,
      };
      return [
        { name: 'engine-log.txt', text: cap(logLines.join('\n')) },
        { name: 'device-modes.txt', text: cap(modeLog.join('\n')) },
        { name: 'transfer-marker.json', text: cap(JSON.stringify(marker, null, 1)) },
        { name: 'my-sounds.json', text: cap(JSON.stringify(mf, null, 1)) },
        { name: 'setup-and-checklist.json', text: cap(JSON.stringify(state, null, 1)) },
      ];
    }
    async function report() {
      if (jobBusy(store.get())) throw own(BUSY_TEXT);
      if (typeof host.saveReport !== 'function') throw own('Saving a problem report is not ready in this window. Restart the app.');
      const ok = await confirmHere({
        title: 'Save a problem report?',
        lines: [
          'It goes into a new folder on this PC, and the folder opens. Nothing is uploaded.',
          'It holds the app’s recent log, the Orba’s mode changes, the state of the last transfer, the details of your sounds (not the names of your audio files), the setup steps and the checklist.',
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
    // E1: the mounted Add sound view hands in its own "where am I" line (setWhere); while that screen
    // is shown it is what the I key and the Where am I button say. Elsewhere describeState says it.
    let whereFn = null;
    function say() {
      // While a confirm is open it is said again (ui.status 'now' re-speaks the dialog).
      const c = (() => { try { return ui.confirmOpen?.() || null; } catch { return null; } })() || openConfirm;
      if (c) { ui.status(c.text || c.title, 'info', { speak: 'now' }); return; }
      const s = store.get();
      if (whereFn && s.ui?.view === 'addsound') {
        let line = '';
        try { line = String(whereFn() ?? '').trim(); } catch (e) { log(`where: ${e?.message || e}`); }
        if (line) { ui.status(line, 'info', { speak: 'now' }); return; }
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
        goneSeq += 1;   // First time 4 compares it across its load: a disconnect in between fails it
        // D: the tick says the cable stays put; an unplug ends it (First time 1 stays per app session).
        const wasTicked = ticked;
        if (wasTicked) { ticked = false; bump(); }
        // C: a disconnect while First time 4 waits for "I heard it": the Orba may have restarted. Never
        // again. If a job runs (Check the Orba), it is failed for good as soon as that job ends.
        if (required && rungsOf().awaitingHeard) {
          const why = 'the Orba was disconnected before you said if you heard the test tone';
          if (jobBusy(store.get())) heardFailPending = why;
          else failForGood(why).catch(e => log(`fail: ${e?.message || e}`));
          ui.status(`The Orba went away before you said if you heard the test tone. ${NOT_AGAIN_TEXT}`, 'warn');
        } else if (wasTicked && required) ui.status(UNPLUG_TICK_TEXT, 'warn');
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
    // A disconnect seen while a job ran and First time 4 waited: failed for good once that job ends (C).
    store.subscribe(s => {
      if (!heardFailPending || jobBusy(s)) return;
      const why = heardFailPending;
      heardFailPending = null;
      if (rungsOf(s).awaitingHeard) failForGood(why).catch(e => log(`fail: ${e?.message || e}`));
    }, ['addSound']);

    // ---- derived state: the checklist, the first-time checks, the recovery steps ------------------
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
        const checklist = { auto: pf.auto, tick: pf.tick, spaceUsed: pf.spaceUsed, spaceLimit: pf.spaceLimit, backup: pf.backup };
        const rungs = rungsNow(s);
        const now = Date.now();
        const backWay = wayNow(s);
        const recovery = recoverySteps({ ...s, addSound: { ...a, rungs, checklist, backWay } }, now);
        const patch = {};
        if (!same(a.checklist, checklist)) patch.checklist = checklist;
        if (!same(a.rungs, rungs)) patch.rungs = rungs;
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
      // N: the close question's record follows the way back on screen (battery, latch, first-time state).
      syncPending();
    }
    store.subscribe(() => derive(), ['addSound', 'device', 'looper', 'settings', 'library']);

    // ---- actions ---------------------------------------------------------------------------
    const def = d => actions.define({ group: 'Add sound', ...d });
    const draftOf = s => s.addSound?.draft || {};
    const selOf = s => rowById(s.addSound?.selected);
    const quiet = fn => async (...a) => {   // job actions report through job.error; nothing raw reaches the status line
      try { return await fn(...a); } catch (e) { log(e?.message || e); ui.status(plainOrSelf(e), 'warn'); return false; }
    };
    const plainOrSelf = e => { if (e?.own) return e.message; const p = plainError(e); return `${p.text} ${p.next}`; };
    const recoveryRow = s => { const n = s.addSound?.recovery?.next; return n?.id === NEXT_ID.resume && n.args?.id ? (s.addSound.mySounds || []).find(r => r.id === n.args.id) || null : null; };
    const resumeOk = s => !resumeBlocker(s, env(s), selOf(s)) || (!!recoveryRow(s) && !resumeBlocker(s, env(s), recoveryRow(s)));

    def({ id: 'addsound.pick', label: 'Add sound: choose a sound file', external: false, burstMs: 800, run: quiet(async () => {
      let f = null;
      try { f = await host.openAudio(); } catch (e) { log(`open: ${logSafe(e)}`); ui.status('This file could not be opened.', 'warn'); return; }
      if (!f) { ui.status('No file chosen.'); return; }
      await useBytes(f);
    }) });
    def({ id: 'addsound.drop', label: 'Add sound: use a dropped file', external: false, noKey: true, burstMs: 0, run: quiet(args => useBytes(args)) });
    def({ id: 'addsound.clear', label: 'Add sound: clear the chosen file', enabled: s => draftOf(s).phase !== 'empty', run: () => clearDraft() });
    def({ id: 'addsound.hear', label: 'Hear it on this PC', burstMs: 500, enabled: s => draftOf(s).phase === 'ready', run: quiet(hear) });
    // Stop hearing never waits for the last press; only the second press of a double click on Hear it (the
    // same spot, now Stop hearing) is dropped (F13), so a double click never starts and stops it at once.
    def({ id: 'addsound.hearStop', label: 'Stop hearing it', burstMs: 0, run: () => {
      const t = pairNow();
      if (hearPairDrops(hearPair.hear, t)) return;
      hearPair.stop = t;
      const was = A().hearing; stopPreview(); ui.status(was ? 'Stopped.' : 'Nothing is playing.');
    } });
    def({ id: 'addsound.lower', label: 'Add sound: note one step lower', burstMs: 150, enabled: s => !shiftBlocker(draftOf(s), -1, env(s)), run: quiet(() => moveNote(-1)) });
    def({ id: 'addsound.higher', label: 'Add sound: note one step higher', burstMs: 150, enabled: s => !shiftBlocker(draftOf(s), +1, env(s)), run: quiet(() => moveNote(+1)) });
    def({ id: 'addsound.detected', label: 'Add sound: back to the detected note', burstMs: 150, enabled: s => !shiftBlocker(draftOf(s), 0, env(s)), run: quiet(() => moveNote(0, true)) });
    def({ id: 'addsound.setName', label: 'Add sound: name the new sound', noKey: true, burstMs: 0, run: ({ name, announce } = {}) => setName(name, !!announce) });
    def({ id: 'addsound.send', label: 'Put the new sound on the Orba', external: false, noKey: true, enabled: s => !sendBlocker(s, env(s)), run: quiet(send) });
    def({ id: 'addsound.stop', label: 'Stop sending after this file', burstMs: 0, enabled: stopEnabled, run: () => { setJob({ stopRequested: true }); ui.status(STOP_TEXT); } });
    def({ id: 'addsound.resume', label: 'Finish sending the chosen sound', external: false, noKey: true, enabled: resumeOk, run: quiet(args => resume(args)) });
    def({ id: 'addsound.load', label: 'Use the chosen sound as the Bass sound', external: false, noKey: true, enabled: s => !loadBlocker(s, env(s), selOf(s)), run: quiet(args => load(args?.id || undefined)) });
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
    def({ id: 'addsound.panel', label: 'Add sound: show a panel', external: false, noKey: true, burstMs: 150, run: quiet(({ panel } = {}) => setPanel(panel)) });
    def({ id: 'addsound.tick', label: 'Check four things: all four are true', external: false, noKey: true, burstMs: 800, run: args => tick(args) });
    def({ id: 'addsound.rungVerify', label: RUNG_TITLES.r13a, external: false, noKey: true, enabled: s => !rungBlocker('r13a', s), run: quiet(rungVerify) });
    def({ id: 'addsound.rungInstall', label: RUNG_TITLES.r13b, external: false, noKey: true, enabled: s => !rungBlocker('r13b', s), run: quiet(rungInstall) });
    def({ id: 'addsound.rungStock', label: RUNG_STOCK_TITLE, external: false, noKey: true, enabled: s => required && !!rungsOf(s).steps.find(x => x.id === 'r13c')?.preAction && !jobBusy(s) && !rungsOf(s).awaitingHeard && !wayBackPreflight(s, env(s)), run: quiet(rungStock) });
    def({ id: 'addsound.rungKnownLoad', label: RUNG_TITLES.r13c, external: false, noKey: true, enabled: s => !rungBlocker('r13c', s), run: quiet(rungKnownLoad) });
    def({ id: 'addsound.rungLoad', label: RUNG_TITLES.r13d, external: false, noKey: true, enabled: s => !rungBlocker('r13d', s), run: quiet(rungLoad) });
    def({ id: 'addsound.rungHeard', label: HEARD_TITLE, external: false, noKey: true, enabled: s => !heardBlocker(s), run: quiet(rungHeard) });
    def({ id: 'addsound.rungNotRight', label: NOT_RIGHT_TITLE, external: false, noKey: true, enabled: s => !answerBlocker(s), run: quiet(rungNotRight) });
    def({ id: 'addsound.rungPutBack', label: RUNG_TITLES.r13e, external: false, noKey: true, enabled: s => !rungBlocker('r13e', s), run: quiet(rungPutBack) });
    def({ id: 'addsound.rungReset', label: 'Start the setup again', external: false, noKey: true, enabled: s => !resetBlocker(s), run: quiet(rungReset) });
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
        case 'addsound.rungVerify': return rungBlocker('r13a', s);
        case 'addsound.rungInstall': return rungBlocker('r13b', s);
        case 'addsound.rungKnownLoad': return rungBlocker('r13c', s);
        case 'addsound.rungLoad': return rungBlocker('r13d', s);
        case 'addsound.rungPutBack': return rungBlocker('r13e', s);
        case 'addsound.rungHeard': return heardBlocker(s);
        case 'addsound.rungNotRight': return answerBlocker(s);
        case 'addsound.rungStock': return actions.isEnabled(id) ? null : (rungsOf(s).steps.find(x => x.id === 'r13c')?.preAction ? (jobBusy(s) ? BUSY_TEXT : rungsOf(s).awaitingHeard ? AWAIT_HEARD_TEXT : wayBackPreflight(s, e)) : 'The stock Bass is not needed for this step now.');
        case 'addsound.rungReset': return resetBlocker(s);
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

    // B: a load the app was closed in (the marker left on this PC). The assign may have gone out, so a
    // First time 4 load of the test tone is failed for good; a user sound's load is unclear (asked on
    // start once the Orba reports it, checkStartUndecided).
    if (leftover?.kind === 'load') {
      const run = runOfMarker(leftover);
      const d = readRungs().steps.r13d || {};
      if (required && run.rung === 'r13d' && !d.passedAt) {
        if (!readToneFailed() && !d.failedAt) {
          try { await failForGood('the app was closed while the test tone was loading'); } catch (e) { log(`fail: ${e?.message || e}`); }
          ui.status(`The app was closed while the test tone was loading, so Setup 4 cannot pass. ${NOT_AGAIN_TEXT} Next: press Check the Orba, then Setup 5 puts INCEPTION back.`, 'warn');
        }
      } else if (!run.rung || run.rung === 'r13d') {
        leftoverLoad = { ids: [run.rowId, run.altId].filter(Boolean) };
        // It may be a Connect sound: read the Connect sounds on this PC now (read-only), so the start
        // check can find its row.
        if (leftoverLoad.ids.some(id => id.startsWith('connect:'))) connectWanted = true;
      }
    }
    installDone = true;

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
       * sounds in it ("Look again" when INCEPTION was not found). ensureConnectScan alone does nothing
       * once that library was read. -> true when read again; false when this window cannot read it or
       * the read failed (the library in the store is left as it was).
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
      /** The one-shot focus target after "Go back to the app" (addsound.putBack / addsound.rungPutBack), then null. */
      takeFocusTarget() { const t = focusTarget; focusTarget = null; return t; },
      /** "Where am I" for the current state (the text addsound.say says). */
      describe: () => describeState(store.get()),
      /** The checklist with its allOk / whyNot functions (the store keeps only its data). */
      preflight: () => preflightNow(),
    };
  },
};
