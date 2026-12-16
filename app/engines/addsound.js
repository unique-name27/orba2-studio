// Add sound engine: turn an audio file into a Bass user-sample sound the way Artiphon Connect makes
// them (core/soundbuild.js), keep it on this PC (host.sounds), put it on the Orba with the proven
// install code and load it as the Bass sound; for a new sound one confirm asks both (soundtransfer.js, the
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
import { parseSampleRefs, PRESET_RE, bassIsAnother } from '../../core/install.js';
import { analyzeSource, buildSound, cleanStem, countForF0, countWindow, f0Range, noteName } from '../../core/soundbuild.js';
import { OWN_PARTS, partOrBass, partsForCount } from '../../core/ownparts.js';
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
/**
 * Simple screens (2026-12-07): Send {t} to my Orba… on a sound of this app that is on this PC only (never sent, or
 * removed) puts it on and uses it as the Bass, like a new sound. Not for a sound that did not work as the Bass (the
 * load would be refused: "Do not load it again"), a send that stopped part way (Finish sending) or a Connect sound.
 * Nor (first: DESIGN D2) for a sound of a part whose first sound from this app is still to be heard on this Orba: it
 * is only sent, and loads in its own step (FIRST).
 */
export const sendUsesIt = (row, { first = false } = {}) => !first && !!row && row.source === 'app' && row.stateKey === 'pc' && !row.failedAt && !/^load failed/.test(String(row.lastResult || ''));
/** Try {t} again… (addsound.tryAgain, SPEC 4.2): the load of a sound that did not work. */
export const tryAgainLabel = title => `Try ${title} again…`;
/** Its confirm's extra line (SPEC 4.2). */
export const TRY_AGAIN_ONLY = 'Only a sound that did not work can be tried again.';
export const tryAgainLine = title => `${title} did not work last time. Load it again only while you are at your Orba. If the Orba keeps restarting, see Help.`;
/** A3: DECIDE hides Keep for a load that did not work, and says this. */
export const KEEP_FAILED_TEXT = 'It did not work, so keeping it is not offered.';
/** "Use the stock … now" with nothing to replace: no part named (the press may be for any part's sound). */
export const NO_STOCK_TEXT = 'There is no new sound to replace.';
/**
 * The first sound of a part from this app is kept only after "Yes, I hear it". A first load that was not answered Yes
 * (the Orba went away while HEARD waited, the load did not end clean, the app was closed): Keep is hidden, and these say why.
 */
export const firstGoneText = title => `Your Orba went away while you tried ${title}.`;
export const firstNoKeepText = title => `It is not known if ${title} plays, so keeping it is not offered.`;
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
// ---- the part of a sound (Lead and Chord sounds) ------------------------------------------------------
// Every row, load record and pending record carries its part; one without it (from before Lead and Chord
// sounds) is a Bass one. The keys 'bass' and 'failedbass' keep their names: they mean "is its part's sound
// now". With part 'bass' every word is the one from before.
const partOf = x => partOrBass(x?.part);
const wordOf = p => OWN_PARTS[partOrBass(p)].word;
/** The name the Orba reports now for that part's sound (its name register), as the device state holds it. */
const nameNow = (st, p) => st?.[OWN_PARTS[partOrBass(p)].nameKey];
/** The name to check a row against: a name already picked for its part, or the device state to pick it from. */
const rowNameOf = (row, names) => (names && typeof names === 'object' ? nameNow(names, partOf(row)) : names);
/** loadedCountsBy's key for a load of n sound files: Bass keeps the plain count; Lead and Chord are "lead:n" and "chord:n". */
export const countKey = (part, n) => (partOrBass(part) === 'bass' ? String(n) : `${partOrBass(part)}:${n}`);
/**
 * The parts a new sound can be made for (the PART screen's cells): those whose window holds the number of sound
 * files of the note the draft claims now (its detected note, moved by Note lower or higher), in OWN_PARTS order.
 * A draft with no note yet has the parts its analysis found. [] when none fits.
 */
export function draftParts(d = {}) {
  const f0 = Number(d?.analysis?.f0);
  if (f0 > 0) { try { return partsForCount(countForF0(claimedF0(f0, d.shift))); } catch { return []; } }
  return Array.isArray(d?.analysis?.parts) ? Object.keys(OWN_PARTS).filter(p => d.analysis.parts.includes(p)) : [];
}
/** The part chosen for the draft on the PART screen, or null while none is chosen. */
const draftPart = d => (typeof d?.part === 'string' && Object.hasOwn(OWN_PARTS, d.part) ? d.part : null);
/** The notes a part's sounds are made from ("F#0 to F3"; null: any part's, "F#0 to F6"), or '' when unknown. */
export function partRangeText(part = null) {
  try { const r = f0Range(part === null ? null : partOrBass(part)); return r.minName && r.maxName ? `${r.minName} to ${r.maxName}` : ''; } catch { return ''; }
}
export const SPACE_LIMIT = 200e6;                          // "limit 200 MB" (MB as mbText counts them)
export const KEEP_WAIT_MS = 3000;                          // Keep is refused this long after the load result
export const REMIND_MS = 45 * 60 * 1000;                   // one spoken reminder while undecided and idle
export const TICK_TEXT = 'First check the four things the app cannot see.';
export const KEEP_WAIT_TEXT = 'Try the sound first. Keep is ready in a moment.';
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
export const FAILED_WHY_TEXT = Object.freeze({ error: 'it gave an error', noAnswer: 'your Orba did not answer', mismatch: 'the Orba named another sound', notHeard: 'you did not hear it' });
/** F7: the Orba is plugged in, but its first reads got no answer (device status 'error'): only a replug helps. */
export const NO_ANSWER_PLUGGED = 'The Orba did not answer when it was plugged in. Unplug it, then plug it back in.';
const USB_WHY = 'Connect your Orba with USB first.';
/** Why the Orba cannot be used now because of its USB connection: not connected, or connected but not answering. */
export const usbWhy = dv => (dv?.status === 'error' ? NO_ANSWER_PLUGGED : USB_WHY);
/** Help's "After an Orba update" (SPEC 4.7, B1). */
export const UPDATE_HELP_TEXT = 'After an update, or with another Orba, this app first asks you to press List what is on my Orba… before it sends, uses, checks or removes one of your sounds. That list only reads. Then the first load of each size of sound warns you again.';
export const TICK_LABEL = 'All four are true for this session';
export const TICK_STATEMENTS = Object.freeze([
  'No phone or tablet is connected to the Orba by Bluetooth.',
  'The USB cable goes straight into this PC, not through a hub.',
  'This PC is plugged in and will not restart for updates.',
  // Before a send or a load alike (the same four come before both): never a screen only one of them has.
  'I will keep my hands off the cable while the app sends, loads or removes a sound.',
]);
/**
 * Simple screens (2026-12-07): the four things are never a screen of their own. The first send, load or remove
 * of an app run (and the first after an unplug) says them as one line in its confirm, and its Yes is the tick.
 */
export const SAFETY_LINE = 'First: no phone on Bluetooth, the cable straight into this PC (no hub), no restart of this PC, and hands off the cable until done.';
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
export const NEXT_ID = Object.freeze({ check: 'addsound.check', resume: 'addsound.resume', putBack: 'addsound.putBack', keep: 'addsound.keep', stock: 'addsound.stockNow', listSound: 'addsound.listSound' });
/**
 * The way back from an undecided load that is on screen now (N): the close question names the same button. 'heard':
 * HEARD is on screen (the first sound of a part from this app, not answered yet): the close question asks for the answer.
 */
export const BACK_WAYS = Object.freeze(['putBack', 'stock', 'heard']);
/** "Go back to the app" (R): the button each way back is, so the focus lands on the one the close question named. */
export const BACK_TARGET = Object.freeze({ stock: 'addsound.stockNow', putBack: 'addsound.putBack' });
/** The one-shot focus target for "Go back to the app": by the way back on screen, else Put back. */
export const focusTargetFor = way => BACK_TARGET[way] || BACK_TARGET.putBack;
/**
 * The one spoken reminder after 45 minutes while a load is undecided: it names the way back on screen (R). asking:
 * HEARD is on screen (heardPending): it asks the question, as HEARD does, and never names Keep, which HEARD does not
 * show. The first sound of a part that was not answered Yes is never kept: only the way back is named.
 */
export function remindText(ll = {}, way = null, asking = false) {
  const w = wordOf(ll?.part);
  const now = `${ll.title} is still your ${w} sound.`;
  if (asking) return `${now} Do you hear it? Press Yes, I hear it, or No.`;
  if (ll.first === true && ll.heard !== 'yes') return way === 'stock' ? `${now} Press Use the stock ${w} now.` : `${now} Put ${ll.bassBefore || `your old ${w}`} back.`;
  if (way === 'stock') return `${now} Keep it, or press Use the stock ${w} now.`;
  return `${now} Keep it, or put ${ll.bassBefore || `your old ${w}`} back.`;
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
/** A complete listing's count of every sound on the Orba ({ all, own }: own = not on the stock list). */
export const orbaFilesText = ({ all = 0, own = 0 } = {}) =>
  `Your Orba has ${plural(all, 'sound')}${own ? `, ${own} of them not stock` : ''}. The Sounds screen now loads only these.`;
/** A listing whose sound list cannot be kept (its content version is not one this app can record). */
export const ORBA_FILES_NOT_KEPT = 'The Sounds screen still offers the stock list.';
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

/** P4b2a (plan 2.8): a stop latched by a remove (its latch text starts with "Removing") names the remove. */
export const REMOVE_PAUSED_TEXT = 'An earlier remove stopped early, so sending, loading and removing are paused.';
export const latchWords = reason => (/^Removing\b/.test(String(reason ?? '')) ? 'An earlier remove stopped early. Press Check the Orba first.' : 'An earlier send stopped early. Press Check the Orba first.');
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
  if (has(/is already your \w+ sound/i)) return { text: dropDot(bare.split(/(?<=\.)\s/)[0]) + '.', next: 'Nothing was sent.' };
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
    return { text: has(/\bRemoving\b/) ? REMOVE_PAUSED_TEXT : 'An earlier send stopped early, so sending and loading are paused.', next };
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
  if (has(/closed or reloaded|closed while a sound was being|universal stop|latch|stopped early|until Check the Orba|Check the Orba first/i)) return { text: has(/\bRemoving\b/) ? REMOVE_PAUSED_TEXT : 'An earlier send stopped early, so sending and loading are paused.', next: 'Press Check the Orba first.' };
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
  // The builder's refusal names the part: "... would need 4 samples; only 5 to 10 are allowed for Lead sounds (F#0 to F6)".
  if (has(/would need \d+ samples/i)) {
    const part = /would need \d+ samples.* for (Bass|Lead|Chord) sounds/.exec(msg)?.[1];
    return { text: `This note is outside the notes this app can make ${part ? `${part} ` : ''}sounds from.`, next: 'Press Change name or note, then Note lower or Note higher, or choose another file.' };
  }
  if (has(/outside the (?:range|notes)|is silent|too short|No clear note/i)) return { text: bare, next: 'Press Change name or note, then Note lower or Note higher, or choose another file.' };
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
    // P4b2a (plan 2.11): the remove's pre-check and deletes count files in delete order: "File k of n" (SPEC 6.7).
    if (p.phase === 'precheck' || p.phase === 'delete') parts.push(`File ${k} of ${n}`);
    else parts.push(n < 2 ? `File ${k} of ${n}` : k === n ? 'The settings file' : `Sound file ${k} of ${n - 1}`);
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
 * The Orba's name for the row's part is this row's sound: by title or by stem, as loadAfterVerify compares (B3).
 * names: that part's name (a Bass row's Bass name), or the device state (each row is checked against its own part's name).
 */
export const isBassRow = (row, names = '') => {
  const k = norm(rowNameOf(row, names));
  return !!k && (k === norm(row?.title) || (!!row?.stem && k === norm(row.stem)));
};
/** A Connect row's record says it was checked on the Orba and nothing since says it is gone (D6). */
export const connectChecked = row => {
  const c = String(row?.checkedAt || '');
  return !!c && !(row?.awayCheckedAt && String(row.awayCheckedAt) > c) && !(row?.removedAt && String(row.removedAt) > c);
};
const failedState = (isBass, part = 'bass') => (isBass ? { key: 'failedbass', text: `Your ${wordOf(part)} sound now, but it did not work` } : { key: 'failed', text: `Did not work as a ${wordOf(part)} sound` });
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
/**
 * P4b2a (plan 2.2, SPEC 6.5 D3/D4): the lastResult forms a remove writes. 'removing <ISO>' before the first delete
 * (Removing stopped), 'partly removed <k> of <n>' (k files still on the Orba as last seen, those that differ too; n all
 * files), and 'removed' (every file of this app gone). A Connect record holds only these forms.
 */
export const REMOVE_RESULT_RE = /^(removing \d{4}-\d\d-\d\dT[\d:.]+Z|partly removed \d{1,3} of \d{1,3}|removed)$/;
/** A remove form a later run or listing must look at first: 'removing …' or 'partly removed …' (not 'removed'). */
const isRemoveForm = lr => REMOVE_RESULT_RE.test(String(lr ?? '')) && String(lr) !== 'removed';
function recordState(row, bassName = '') {
  const isBass = isBassRow(row, bassName), part = partOf(row);
  const lr = String(row?.lastResult || '');
  // P4b2a: the remove forms first, before every other mark and before the Connect branch.
  if (/^removing /.test(lr)) return { key: 'removing', text: 'Removing stopped' };
  const pr = /^partly removed (\d+) of (\d+)$/.exec(lr);
  if (pr) return { key: 'partlyremoved', text: 'Partly removed', left: +pr[1], of: +pr[2] };
  if (/^partial/.test(lr)) return { key: 'partial', text: PARTIAL_TEXT };
  // A10: a listing that found none of its files makes it On this PC only (a later send brings the mark back).
  const failed = (!!row?.failedAt || /^load failed/.test(lr)) && !foundGone(row);
  if (row?.source === 'connect') {
    if (failed) return failedState(isBass, part);
    // SPEC 5.6 (P1 check, watch item): only a Connect sound checked on this Orba is On your Orba, or Your
    // Bass now; an unchecked one stays Made in Artiphon Connect (and does not count toward the 200 MB) even
    // while the Orba plays it.
    if (!(row.onOrba || connectChecked(row))) return { key: 'connect', text: 'Made in Artiphon Connect' };
    return isBass ? { key: 'bass', text: `Your ${wordOf(part)} sound now` } : { key: 'onorba', text: 'On your Orba' };
  }
  if (failed) return failedState(isBass, part);
  const m = /^stopped (\d+) of (\d+)/.exec(lr);
  if (m) return { key: 'stopped', text: `Stopped: ${m[1]} of ${m[2]} files on the Orba` };
  if (/^sending/.test(lr)) return { key: 'stopped', text: 'Stopped: the app closed while sending' };
  if (/^incomplete/.test(lr)) return { key: 'stopped', text: 'Not complete on the Orba' };
  const installed = !!row?.installedAt || /^on the Orba/.test(lr);
  if (installed && isBass) return { key: 'bass', text: `Your ${wordOf(part)} sound now` };
  if (installed) return { key: 'onorba', text: 'On your Orba' };
  if (foundOnOrba(row)) return { key: 'pc', text: 'Found on your Orba', found: true };
  // P4b2a: a remove of this app deleted every file of it, and nothing since says any is back.
  if (lr === 'removed' && row?.removedAt && foundGone(row)) return { key: 'pc', text: `On this PC only (removed ${dayOf(row.removedAt)})`, removed: true };
  return { key: 'pc', text: 'On this PC only' };
}

/** The load confirm's way back: names are [{ name, ref }] (My sounds rows, loadable library sounds of the part). */
export function goBackLine(before, { mine = [], library = [], part = 'bass' } = {}) {
  const b = String(before || '').trim(), k = norm(b);
  const hit = list => (k ? list.find(x => norm(x.name) === k) : null);
  const m = hit(mine);
  if (m) return { kind: 'mine', ref: m.ref, text: `To go back, press Put ${b} back.` };
  const l = hit(library);
  if (l) return { kind: 'library', ref: l.ref, text: `To go back, press Put ${b} back.` };
  return { kind: null, ref: null, text: `To go back, pick any ${wordOf(part)} sound on the Sounds screen.` };
}

/** What kind of way back a stored backRef is: a My sounds or Connect row ('mine'), a library file ('library'). */
export const backKindOf = ref => {
  const r = String(ref || '');
  if (SOUND_ID_RE.test(r) || (r.startsWith('connect:') && PRESET_RE.test(r.slice(8)))) return 'mine';
  if (STOCK_FILE_RE.test(r)) return 'library';
  return null;
};

// ---- v1: space, the pre-flight checklist, the first-time checks, recovery, where am I ------------
const ON_ORBA_KEYS = new Set(['onorba', 'bass', 'stopped', 'partial', 'failed', 'failedbass', 'sending', 'notfound', 'removing', 'partlyremoved']);
/** Connect rows whose bytes count toward the 200 MB (D6): checked there, the Bass now, or one that did not work there. */
const CONNECT_COUNTED = new Set(['onorba', 'bass', 'failed', 'failedbass', 'notfound', 'removing', 'partlyremoved']);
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
export const GATE_KINDS = Object.freeze(['send', 'resume', 'load', 'verify', 'list', 'putBack', 'remove']);
const needs = (...ks) => Object.freeze(Object.fromEntries(GATE_KINDS.map(k => [k, ks.includes(k)])));
/**
 * Which kind of press needs which checklist item (SPEC 4.5). putBack has no `orba` column (B2). P4b2a (plan 2.3): a
 * remove needs every item a send needs but the space, and `listed` (a listing in this app run), which only it needs.
 */
export const NEEDS_FOR = Object.freeze({
  usb: needs(...GATE_KINDS), control: needs(...GATE_KINDS), connect: needs(...GATE_KINDS), latch: needs(...GATE_KINDS), busy: needs(...GATE_KINDS),
  battery: needs('send', 'resume', 'load', 'remove'), backup: needs('send', 'resume', 'load', 'remove'),
  space: needs('send', 'resume'),
  orba: needs('send', 'resume', 'load', 'verify', 'remove'),
});
// Simple screens (2026-12-07): no press waits for the tick; the first confirm asks it (SAFETY_LINE).
export const TICK_NEEDS = needs();
/** P4b2a (plan 2.3): the `listed` item: the Orba was listed in this app run, with the version the app knows (removeVersion). */
export const LISTED_LABEL = 'Your Orba was listed since the app started';
export const LISTED_WHY = 'Press List what is on my Orba… first. Before it removes a sound, the app lists your Orba once each time it starts.';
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
    item('latch', 'No stop to check', !latch, latch ? 'A transfer stopped early. Press Check the Orba.' : 'None.', latchWords(latch)),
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
    if (norm(nameNow(s?.device?.state, partOf(ll))) !== norm(ll.title)) return null;
    // N: the way back that is on screen: the stock sound of its part when the in-app put back is refused.
    const w = wordOf(partOf(ll));
    if (a.backWay === 'stock') return { text: `Then press Use the stock ${w} now, or keep ${ll.title}.`, next: { id: NEXT_ID.stock, args: {} } };
    if (ll.bassBefore && ll.backKind) return { text: `Then put ${ll.bassBefore} back, or keep ${ll.title}.`, next: { id: NEXT_ID.putBack, args: {} } };
    return { text: `Then keep ${ll.title}, or pick another ${w} sound on the Sounds screen.`, next: { id: NEXT_ID.keep, args: {} } };
  }
  // P4b2a (plan 2.11): a stopped remove is listed first (List what is left of {t}…).
  if (run.kind === 'remove' && run.rowId) {
    const row = rowOf();
    if (row && (row.stateKey === 'removing' || row.stateKey === 'partlyremoved')) return { text: `Then press List what is left of ${row.title}.`, next: { id: NEXT_ID.listSound, args: { id: row.id } } };
    return null;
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
/** A load of the user's own sound that waits for Keep or Put back, while the Orba reports it (its part's name). Exported for the view model (E4). */
export const undecidedNow = s => {
  const ll = s?.addSound?.lastLoad;
  return !!ll && ll.decision == null && !!ll.title && norm(nameNow(s?.device?.state, partOf(ll))) === norm(ll.title);
};
/**
 * HEARD (DESIGN D2): the first sound of a part from this app loaded and the Orba names it, it is undecided, and the user
 * has not said yet whether they hear it. A load whose row is marked as not working is never asked about (DECIDE).
 * Exported for the view model.
 */
export const heardPending = s => {
  if (!undecidedNow(s)) return false;
  const ll = s.addSound.lastLoad;
  if (ll.first !== true || ll.heard != null) return false;
  const r = (s.addSound.mySounds || []).find(x => x.id === ll.id);
  return !(r && (r.stateKey === 'failed' || r.stateKey === 'failedbass'));
};
/**
 * "Where am I" (F8): the screen, the step, the sound, its note and sound files, and the next action. Pure.
 * The view's own where line says this while Add sound is shown; this is the fallback, in the same words
 * as the one-step screens: the step ("New sound N of 4") and title follow the sound the draft has made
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
  if (undecidedNow(s)) parts.push(`${a.lastLoad.title} is your ${wordOf(partOf(a.lastLoad))} now.`);
  else if (!d.phase || d.phase === 'empty') parts.push('New sound 1 of 4, Choose a sound. No file is chosen.');
  else if (d.phase === 'reading') parts.push(`New sound 1 of 4, Choose a sound. Reading ${d.source?.name || 'the file'}.`);
  else if (d.phase === 'error') parts.push(`New sound 1 of 4, Choose a sound. ${dropDot(d.error) || 'This file cannot be used'}.`);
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
    // The PART screen (step 2) until a part is chosen; a name that is one of My sounds keeps that sound's own part.
    const choosing = !draftPart(d) && !row?.source;
    parts.push(choosing ? `New sound 2 of 4, Which part is ${d.nameStem || 'the new sound'} for?`
      : !d.nameStem ? 'New sound 3 of 4, Change name or note.' : key === 'onorba' ? `New sound 4 of 4, Use ${row.title} as your ${wordOf(partOf(row))}.`
        : key === 'bass' ? `${row.title} is your ${wordOf(partOf(row))} sound.` : key === 'failed' || key === 'failedbass' ? `${row.title} did not work on your Orba.`
          : key === 'stopped' ? `New sound 3 of 4, Finish sending ${row.title}.` : `New sound 3 of 4, Put ${key === 'pc' ? row.title : d.nameStem} on your Orba.`);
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
  // P4b2a (plan 2.11): the remove, its pre-check (as a check of the sound) and the one-sound listing.
  if (j.phase === 'removing') return `Removing ${t} from the Orba.${prog} Keep it plugged in.`;
  if (j.phase === 'checking') return j.kind === 'verify' || j.kind === 'removeCheck' ? `Checking ${t} on the Orba. It only reads.` : 'Checking the Orba. It only reads.';
  if (j.phase === 'listing') return j.kind === 'listSound' ? `Listing what is left of ${t}. It only reads. Nothing is written.` : `${LISTING_TITLE}. ${LISTING_TEXT}`;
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
    const w = wordOf(partOf(ll));
    if (heardPending(s)) return `press Yes, I hear it, or No. Do you hear ${ll.title}?`;
    // The first sound of a part that was not answered Yes is never kept (keepBlocker): only the way back.
    if (ll.first === true && ll.heard !== 'yes') {
      if (a.backWay === 'stock') return `press Use the stock ${w} now.`;
      return ll.bassBefore && ll.backKind ? `press Put ${ll.bassBefore} back.` : `pick another ${w} sound on the Sounds screen.`;
    }
    if (a.backWay === 'stock') return `press Keep ${ll.title}, or Use the stock ${w} now.`;
    return ll.bassBefore && ll.backKind ? `press Keep ${ll.title}, or Put ${ll.bassBefore} back.` : `press Keep ${ll.title}, or pick another ${w} sound on the Sounds screen.`;
  }
  if (now) return now.text;
  const d = a.draft || {};
  if (!d.phase || d.phase === 'empty') return 'Choose a sound.';
  if (d.phase === 'reading') return 'Wait until the file is read.';
  if (d.phase === 'error') return 'Choose another file.';
  // P: the draft's name is a My sounds row already (it was sent, or is being finished): its own next step.
  const row = draftRow(a, d.nameStem);
  // The PART screen: one cell per part the note fits.
  if (!draftPart(d) && !row?.source) {
    const ws = draftParts(d).map(wordOf);
    return ws.length ? `choose which part it is for: ${ws.length > 1 ? `${ws.slice(0, -1).join(', ')} or ${ws[ws.length - 1]}` : ws[0]}.` : 'Choose another file.';
  }
  if (!d.nameStem) return 'Type a name, then press Done.';
  if (row?.source === 'connect' || row?.stateKey === 'partial') return 'Type another name.';
  if (['bass', 'failed', 'failedbass'].includes(row?.stateKey)) return 'press Add another sound.';
  // The one-step screens name the draft's own sound on their big button (it chooses that row itself).
  if (row?.stateKey === 'onorba') return `press Use ${row.title} as my ${wordOf(partOf(row))}.`;
  if (row?.stateKey === 'stopped') return `press Finish sending ${row.title}.`;
  if (row?.stateKey === 'pc') return `press ${sendLabel(row.title).replace(/…$/, '')}.`;
  return `press Put ${d.nameStem} on my Orba.`;
}

// ---- enabled / why-not predicates (pure: state + env) -------------------------------------
// env: { looperPhase, scenesBusy, replaying, portChecking, takenBy(stem) -> { name, stopped, stateKey } | null,
//        countFor(f0) -> sample count, windowOf(part) -> { min, max, text } (part null: any part's window; an env
//        without it gives one window as minCount, maxCount, rangeText),
//        preflight (preflightItems result, only where the checklist is enforced: realOrba, a real Orba or
//        --mock-gates), connectOpen, restartForControl (the read-only mode is the one a transfer ended in,
//        with nothing latched: only a restart of the app brings control back) }
/** A job runs on the Orba (the port is held or about to be). */
const jobRuns = s => { const p = s?.addSound?.job?.phase; return !!p && p !== 'idle'; };
/**
 * No new press starts: a job runs, or a remove is writing its start records on this PC (addSound.removeStarting,
 * P4b2a: the checkers' note N5; the window between the remove's start and its run is busy for every press), or Remove
 * or Finish removing is reading the PC copy before its pre-check or confirm (addSound.removePreparing, the checkers'
 * DOUBLE-PRESS-PREP-WINDOW), or the statement "I switched my Orba off and on…" is being saved (addSound.removeStating, the
 * final review's STATEMENT-SAVE-WINDOW-NOT-BUSY / RESTARTED-ROLLBACK-RACE), or a new sound's load is next after
 * its send (addSound.loadNext: the send's job is idle while the PC copy is read for the load).
 */
const jobBusy = s => jobRuns(s) || s?.addSound?.removeStarting === true || s?.addSound?.removePreparing === true || s?.addSound?.removeStating === true || !!s?.addSound?.loadNext;
const BUSY_TEXT = 'Wait until the current job on the Orba finishes.';
const readOnlyWhy = (dv, env = {}) => `Read-only right now: ${dropDot(dv.modeReason) || 'control is paused'}.${env.restartForControl ? ` ${RESTART_TEXT}` : ''}`;

/** What every send, load and resume needs from the Orba and the rest of the app. */
export function devicePreflight(s, env = {}) {
  const a = s?.addSound || {}, dv = s?.device || {};
  if (a.latchStopped) return latchWords(a.latchStopped || a.latch?.reason);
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
  if (a.latchStopped) return latchWords(a.latchStopped || a.latch?.reason);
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
/** An in-app load still needs the battery (the load session refuses under 50 %). part: the part of the sound loaded. */
export function loadBatteryWhy(s, part = 'bass') {
  const b = s?.device?.state?.battery;
  return b != null && b < MIN_BATTERY ? `Charge the Orba to at least ${MIN_BATTERY} % (now ${b} %). Or use the stock ${wordOf(part)} now.` : null;
}
/** Other parts of the app that play or press on the Orba right now (the looper, a scene, a replay, the port map check,
 *  a song or MIDI file, Practice, a Drum kit pad). */
export function sidePreflight(env = {}) {
  if (env.looperPhase && env.looperPhase !== 'idle') return 'The looper is busy with a take. Wait until it stops.';
  if (env.scenesBusy) return 'A scene is being applied. Wait for it to finish.';
  if (env.replaying) return 'A note replay is playing. Stop it first.';
  if (env.portChecking) return 'The port map check is playing test notes. Finish or stop it first.';
  // --- merged 2026-12-08 --- the feature screens that send notes to the Orba (Songs, Practice, Drum kit)
  if (env.songPlaying) return 'A song or MIDI file is playing on the Orba. Stop it first.';
  if (env.practiceBusy) return String(env.practiceBusy);
  if (env.drumPadSounding) return 'A drum pad is still sounding on the Orba. Wait a moment.';
  // --- end merged ---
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
  if (d.phase === 'error') return d.error || `This file cannot be made into a ${wordOf(partOf(d))} sound. Choose another file.`;
  if (!d.nameStem) return 'Type a name: letters and numbers, up to 9.';
  const t = env.takenBy?.(d.nameStem, partOf(d));
  if (t) {
    if (t.stopped || t.stateKey === 'stopped') return `${t.name} stopped part way. Pick it in My sounds and press ${finishName(t.name)}, or type another name.`;
    // A sound made here that is not on the Orba yet (for example a send that Artiphon Connect refused).
    if (t.stateKey === 'pc') return `${t.name} is in My sounds. Pick it there and press Send ${t.name} to my Orba, or type another name.`;
    return `There is already a sound called ${t.name}. Pick another name.`;
  }
  // The chosen part's window (a draft with no part is sent as a Bass sound, so it is Bass's).
  if (env.countFor && d.analysis?.f0) {
    const c = env.countFor(claimedF0(d.analysis.f0, d.shift)), w = windowIn(env, partOf(d));
    if (!(c >= w.min && c <= w.max)) return `This note is outside the notes this app can make ${wordOf(partOf(d))} sounds from (${w.text}).`;
  }
  return devicePreflight(s, env) || gateWhy(env, 'send');
}
/**
 * The sample-count window and its notes for a part, as env gives them: env.windowOf(part) -> { min, max, text }
 * (part null: any part, before the part is chosen). An env without it gives one window (minCount, maxCount, rangeText).
 */
const windowIn = (env, part) => (typeof env.windowOf === 'function' ? env.windowOf(part) : { min: env.minCount, max: env.maxCount, text: env.rangeText });

/** The place a row's record says (a row the last listing did not show keeps its record's place, SPEC 4.2). */
const placeOf = (row, s) => { const st = rowState(row, s?.device?.state); return st.recordKey || st.key; };
/**
 * P4b2a (plan 2.8): a row whose files are half gone (Removing stopped, Partly removed) starts no send, load, check or
 * try again: only List what is left of {t}… and Finish removing {t}… do.
 */
const removePlaceWhy = (row, place) => (place === 'removing' ? `Press List what is left of ${row.title}… first.`
  : place === 'partlyremoved' ? `${row.title} is partly removed. Press Finish removing ${row.title}… first.` : null);
/** SPEC 4.2: the load refusals of USE and of Try again, apart from the one that tells them apart. */
function loadRefusal(s, env, row, st) {
  if (st === 'pc') return `Put ${row.title} on your Orba first.`;
  if (st === 'stopped') return `${row.title} is not complete on the Orba. Press ${finishName(row.title)} first.`;
  if (st === 'partial') return PARTIAL_TEXT;
  if (st === 'bass' || st === 'failedbass') return `${row.title} is already your ${wordOf(partOf(row))} sound.`;
  // DESIGN D3: the first sound of a Lead or Chord part from this app loads only with a way back (env.firstWayWhy).
  return devicePreflight(s, env) || gateWhy(env, 'load') || (env.firstWayWhy?.(row) ?? null);
}
export function loadBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = placeOf(row, s);
  const rw = removePlaceWhy(row, st);
  if (rw) return rw;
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
  const rw = removePlaceWhy(row, st);
  if (rw) return rw;
  // failedbass: it is the Bass already (loadRefusal says so).
  if (st !== 'failed' && st !== 'failedbass') return TRY_AGAIN_ONLY;
  return loadRefusal(s, env, row, st);
}

export function resumeBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return BUSY_TEXT;
  if (!row) return 'Pick a sound in My sounds first.';
  const st = placeOf(row, s);
  const rw = removePlaceWhy(row, st);
  if (rw) return rw;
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
  const rs = rowState(row, s?.device?.state), st = rs.recordKey || rs.key;
  const rw = removePlaceWhy(row, st);
  if (rw) return rw;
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
  const st = rowState(row, s?.device?.state);
  if (st.key === 'pc' && st.found) return trashFoundWhy(row.title);
  if (st.key !== 'pc' || !(neverSent(row) || foundGone(row))) return TRASH_ON_ORBA_WHY;
  return null;
}

// ---- P4b2a: removing one of the user's sounds (plan 2.4-2.10; SPEC 6.5, 6.7) ----------------------------------------
/** An ISO time as iso() writes it (at most 40 characters). */
export const isIso = v => typeof v === 'string' && v.length <= 40 && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/.test(v) && !Number.isNaN(Date.parse(v));
const isoOrNull = v => (isIso(v) ? v : null);
const name60 = v => (typeof v === 'string' && v ? v.slice(0, 60) : null);
/** A time as milliseconds; a set time that cannot be read counts as the newest possible (the strict side). */
const msOf = v => { const n = Date.parse(String(v)); return Number.isFinite(n) ? n : Infinity; };
/**
 * Plan 2.4: the remove settings, cleaned. A value that is missing or cannot be read falls back to the strict side: no
 * removeProven (first-remove mode), removesPassed 0 (a proof before every remove), lastRemoveFull and lastRemoveCounted
 * false (nothing is counted). restartProof is kept for the reports only and is never read as a proof.
 */
export function cleanRemoveState(settings = {}) {
  const s = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const rp = obj(s.restartProof);
  const restartProof = rp && isIso(rp.awayAt) && isIso(rp.backAt) && isIso(rp.statedAt)
    ? { awayAt: rp.awayAt, backAt: rp.backAt, bassBeforeAway: name60(rp.bassBeforeAway), bassAfterBack: name60(rp.bassAfterBack), statedAt: rp.statedAt } : null;
  const n = s.removesPassed;
  const fr = obj(s.firstRemove);
  // A firstRemove whose id is readable is kept, whatever its times: it holds every other sound (firstRemoveOther).
  const firstRemove = fr && ledgerId(fr.id) ? { id: fr.id, title: typeof fr.title === 'string' ? fr.title.slice(0, 64) : '', startedAt: isoOrNull(fr.startedAt),
    presetGoneAt: isoOrNull(fr.presetGoneAt), finishedAt: isoOrNull(fr.finishedAt) } : null;
  return {
    restartProof, removesPassed: Number.isInteger(n) && n >= 0 && n <= 99 ? n : 0, lastRemoveAt: isoOrNull(s.lastRemoveAt),
    lastRemoveFull: s.lastRemoveFull === true, lastRemoveCounted: s.lastRemoveCounted === true, removeProven: isoOrNull(s.removeProven), firstRemove,
  };
}
/** The day removing became simple: the remove settings read as proven since then (readRemove). */
export const SIMPLE_REMOVE_SINCE = '2026-12-07T00:00:00.000Z';
export const RESTART_DUE_TEXT = 'First pick another Bass, then, with this app open, unplug your Orba, switch it off and on, and plug it back in.';
/** What ruleFor gives now that removing is simple (restartRuleOf stays for its own tests). */
const RULE_HOLDS = Object.freeze({ need: false, ok: true, key: null, hint: null, after: null });
export const RESTART_STATE_TEXT = 'Press I switched my Orba off and on… first.';
export const CONNECT_FIRST_TEXT = 'Sounds made in Artiphon Connect can be removed after your first remove has passed.';
export const RESTARTED_LABEL = 'I switched my Orba off and on…';
/** The rule's hint 'timeUnread': a time in the sound's record on this PC cannot be read, so no restart is ever newer. */
export const timeUnreadText = t => `A time in the record of ${t} on this PC cannot be read, so the app cannot tell whether your Orba restarted after it. ${t} cannot be removed.`;
/**
 * Plan 2.5: the restart rule (SPEC 6.5 A2, A5), pure. plan is the whole plan transfer.planRemove made in this app run
 * from the PC copy (never a stored record): bassIsAnother needs its title, stem and soundNames. proof and seen are the
 * engine's, from the current connection only. -> { need, ok, key: null|'restartDue'|'restartState', hint, after }.
 */
export function restartRuleOf(row, plan, { proof = null, seen = null, removesPassed = 0, lastRemoveAt = null, firstRemove = null, leftover = false } = {}) {
  const passed = Number.isInteger(removesPassed) ? removesPassed : 0;
  const times = [row?.lastBassAt, row?.loadedAt, row?.keptAt, row?.failedAt, row?.unclearAt, row?.removeStartedAt];
  if (passed < 3) times.push(lastRemoveAt);
  if (firstRemove && row?.id != null && firstRemove.id === row.id) times.push(firstRemove.startedAt, firstRemove.presetGoneAt);
  const set = times.filter(v => typeof v === 'string' && v);
  const afterMs = set.length ? Math.max(...set.map(msOf)) : null;
  const after = set.length ? set.reduce((a, b) => (msOf(b) > msOf(a) ? b : a)) : null;
  // A row in a remove form needs a proof: by its place, or by its record when the last listing did not show it (notfound).
  const form = k => k === 'removing' || k === 'partlyremoved';
  const need = row?.source === 'connect' || after != null || form(row?.stateKey) || form(row?.recordKey) || !!leftover;
  if (!need) return { need: false, ok: true, key: null, hint: null, after: null };
  const another = name => typeof name === 'string' && !!name && bassIsAnother({ text: name }, plan);
  const newer = at => afterMs == null || (isIso(at) && msOf(at) > afterMs);
  const good = p => !!p && isIso(p.statedAt) && newer(p.awayAt) && another(p.bassBeforeAway) && another(p.bassAfterBack);
  if (good(proof)) return { need, ok: true, key: null, hint: null, after };
  if (seen && seen.layoutSame && !seen.stated && newer(seen.awayAt)) {
    if (!another(seen.bassBeforeAway) || !another(seen.bassAfterBack)) return { need, ok: false, key: 'restartDue', hint: 'bassNotAnother', after };
    return { need, ok: false, key: 'restartState', hint: null, after };
  }
  // A set time that cannot be read is the newest possible: no proof is ever newer (the strict side). The hint lets the
  // words say why (the checkers' GARBAGE-TIME-NEVER-REMOVABLE; only a hand-edited record has one).
  return { need, ok: false, key: 'restartDue', hint: afterMs === Infinity ? 'timeUnread' : null, after };
}
/** Plan 2.8 row 12: the texts of the plan's own refusals (section 4.3; P5 may reword them). */
export const planKeyText = (key, t) => (key === 'notMine' ? 'This is not one of your sounds that the app can remove.'
  : key === 'factory' ? `${t} is one of your Orba’s own sounds.`
    : key === 'notPlain' ? `${t} has signs in its files that this app cannot check, so it cannot remove it.`
      : key === 'noPcCopy' ? 'The copy on this PC is missing, so the app cannot check the Orba’s files.'
        : 'This sound cannot be removed by this app.');
/** The places Remove (and Finish, for partlyremoved) may start from (plan 2.8). */
const REMOVE_PLACES = new Set(['onorba', 'stopped', 'partial', 'failed', 'partlyremoved']);
/**
 * Plan 2.8: why Remove {t}… (finish false) or Finish removing {t}… (finish true) cannot run, as { key, text }, or null.
 * The first match wins; the place, the plan and the restart rule come before the device and the gates. Every key
 * blocks; the run checks everything again.
 */
export function removeBlocker(s, env = {}, row = null, { finish = false, entry = null, rule = null, version = null, removeProven = null, firstRemove = null } = {}) {
  if (jobBusy(s)) return { key: 'busy', text: BUSY_TEXT };
  if (!row) return { key: 'noRow', text: 'Pick a sound in My sounds first.' };
  const t = row.title;
  const bn = nameNow(s?.device?.state, partOf(row));
  const rs = rowState(row, bn), place = rs.recordKey || rs.key;
  if (place === 'pc') return rs.found ? { key: 'checkFirst', text: `Press Check ${t} on my Orba… first.` } : { key: 'notOnOrba', text: `${t} is not on your Orba.` };
  if (place === 'connect') return { key: 'connectUnchecked', text: `Press Check ${t} on my Orba… first.` };
  if (place === 'removing') return { key: 'listFirst', text: `Press List what is left of ${t}… first.` };
  if (!finish && place === 'partlyremoved') return { key: 'useFinish', text: `Press Finish removing ${t}….` };
  if (finish && place !== 'partlyremoved') return { key: 'notPartly', text: `${t} is not partly removed.` };
  if (place === 'bass' || place === 'failedbass' || isBassRow(row, bn)) return { key: 'bassNow', text: `To remove ${t}, pick another ${wordOf(partOf(row))} first.` };
  if (!REMOVE_PLACES.has(place)) return { key: 'notOnOrba', text: `${t} is not on your Orba.` };   // a last guard (an unknown place)
  if (row.source === 'connect' && !removeProven) return { key: 'connectFirst', text: CONNECT_FIRST_TEXT };
  if (!removeProven && firstRemove && firstRemove.id !== row.id && !firstRemove.finishedAt) return { key: 'firstRemoveOther', text: `First finish removing ${firstRemove.title || 'the sound you started to remove'}.` };
  if (!entry) return { key: 'planPending', text: `Reading the copy of ${t} on this PC.` };
  if (entry.key || !entry.plan) return { key: entry.key || 'noPcCopy', text: planKeyText(entry.key || 'noPcCopy', t) };
  if (!rule || !rule.ok) return rule?.key === 'restartState' ? { key: 'restartState', text: RESTART_STATE_TEXT } : { key: 'restartDue', hint: rule?.hint ?? null, text: rule?.hint === 'timeUnread' ? timeUnreadText(t) : RESTART_DUE_TEXT };
  const dv = devicePreflight(s, env);
  if (dv) return { key: 'device', text: dv };
  const g = gateWhy(env, 'remove');
  if (g) return { key: 'gate', text: g };
  if (!version) return { key: 'orbaNotListed', text: ORBA_NEXT };
  return null;
}
/** Plan 2.8: List what is left of {t}… (SPEC 6.4): verifyBlocker without the place refusals; the `list` gates. */
export function listSoundBlocker(s, env = {}, row = null) {
  if (jobBusy(s)) return { key: 'busy', text: BUSY_TEXT };
  if (!row) return { key: 'noRow', text: 'Pick a sound in My sounds first.' };
  const dv = wayBackPreflight(s, env);
  if (dv) return { key: 'device', text: dv };
  const g = gateWhy(env, 'list');
  if (g) return { key: 'gate', text: g };
  return null;
}
const isAre = n => (n === 1 ? 'is' : 'are');
/** Plan 2.9: the remove confirm's lines, from the pre-check (SPEC 6.7; section 7 item 5). No file names. */
export function removeConfirmLines(pre, t, { firstMode = false } = {}) {
  const n = Array.isArray(pre?.wouldDelete) ? pre.wouldDelete.length : 0;
  const diff = Array.isArray(pre?.leftDifferent) ? pre.leftDifferent.length : 0;
  const out = ['Every file matches the copy on this PC. No song this app can read uses it.'];
  if (firstMode && pre?.presetThere) {
    out.push(n > 1 ? `This first time, only its settings file is deleted. Then you switch your Orba off and on, and Finish removing ${t}… deletes its ${plural(n - 1, 'sound file')}.`
      : 'This first time, only its settings file is deleted.');
  } else if (pre?.presetThere) out.push(n > 1 ? `${n} files are deleted: first the settings file, then ${plural(n - 1, 'sound file')}.` : 'Its settings file is deleted.');
  else out.push(`${plural(n, 'sound file')} ${isAre(n)} deleted.`);
  if (diff) out.push(`${plural(diff, 'sound file')} on your Orba ${isAre(diff)} not the ${diff === 1 ? 'one' : 'ones'} this app has, so ${diff === 1 ? 'it stays' : 'they stay'}.`);
  out.push('This cannot be undone on the Orba. The copy on this PC stays.');
  return out;
}
/** Plan 2.9: the finish confirm's lines (section 7 item 6); k is the row's 'partly removed k of n'. */
export function finishConfirmLines(row, t, { firstFinish = false, bass = '' } = {}) {
  const m = /^partly removed (\d+) of (\d+)$/.exec(String(row?.lastResult ?? ''));
  const k = m ? +m[1] : 0;
  const files = `the ${plural(k, 'file')} of ${t} that ${isAre(k)} left on your Orba`;
  return [
    firstFinish ? `Your Orba started again and plays ${bass || 'another Bass'}. Delete ${files}?` : `This deletes ${files}.`,
    'Files that are not the ones this app has stay.',
    'The copy on this PC stays.',
  ];
}
const countOf = v => (Array.isArray(v) ? v.length : 0);
const partlyText = (k, n) => `partly removed ${Math.max(0, Math.min(999, k | 0))} of ${Math.max(0, Math.min(999, n | 0))}`;
/**
 * Plan 2.10: what a pre-check or a remove run changes, pure (critique FLOW 16). input: { row, mode 'check'|'remove'|
 * 'finish', res (removeOutcomeOf's result), err (a throw), before, beforeStart, startedAt, rs0 (cleanRemoveState before
 * the run), now }. It looks at the throw, the DeleteFile count and mustList before the outcome (the checkers' notes):
 * a row is put back only when nothing was sent (sentNothing, or no DeleteFile with an outcome the checks proved);
 * a stop, a crash or an 'internal' after the run keeps 'removing …' until a listing; a refusal after a DeleteFile is
 * Partly removed (changedAtDelete, with what is left from the checks) or keeps 'removing …'.
 * -> { row, connectGone, ledger: { op: 'drop'|'set'|'keep', bytes }, settings, afterFull, orbaChanged, voidProofs, lastRemove }.
 */
export function removeRecordOf({ row = null, mode = 'remove', res = null, err = null, before, beforeStart, startedAt = null, rs0 = null, now = null } = {}) {
  const at = isIso(now) ? now : new Date().toISOString();
  const r0 = rs0 || cleanRemoveState({});
  const prior = before !== undefined ? before : (row?.lastResult ?? null);
  const priorStart = beforeStart !== undefined ? beforeStart : (row?.removeStartedAt ?? null);
  const connect = row?.source === 'connect';
  const t = row?.title || res?.title || 'the sound';
  const frames = res == null ? 0 : Number.isFinite(res.deleteFrames) && res.deleteFrames >= 0 ? res.deleteFrames : 1;
  const sent = frames > 0 || res?.deleteSent === true || countOf(res?.uncounted) > 0;
  const run = mode !== 'check';
  const putBack = { lastRemoveAt: r0.lastRemoveAt, lastRemoveFull: r0.lastRemoveFull, lastRemoveCounted: r0.lastRemoveCounted, firstRemove: r0.firstRemove };
  const mine = !!row && r0.firstRemove?.id === row.id;
  const first = !r0.removeProven && (mine || run);
  // The settings file was deleted in this run, or may have been (any DeleteFile in first-remove mode: it goes first).
  const gone = first && (res?.presetGone === true || sent);
  const fr = mine ? r0.firstRemove : { id: row?.id ?? null, title: String(t).slice(0, 64), startedAt: startedAt || at, presetGoneAt: null, finishedAt: null };
  const removedRow = connect ? { lastResult: 'removed', removedAt: at } : { lastResult: 'removed', removedAt: at, installedAt: null, foundAt: null };
  const diffBytes = (res?.leftDifferent || []).reduce((k, d) => k + (Number(d?.size) || 0), 0);
  const keepLedger = { op: 'keep', bytes: null };
  const setLedger = b => (Number(b) > 0 ? { op: 'set', bytes: Number(b) } : { op: 'set', bytes: Number(row?.totalBytes) || Number(res?.totalBytes) || 0 });
  // A result that says nothing was deleted (nothing there, only files that differ, the settings file already gone) but
  // counts a DeleteFile cannot be read either way: list first (the checkers' N6; P4b1 never gives one).
  const saysNone = !!res && (['nothing', 'heldBack'].includes(res.outcome) || res.key === 'onlyDifferent');
  const listFirst = !!res && (res.mustList === true || res.outcome === 'stopped' || (res.key === 'internal' && res.reason === 'afterRun')
    || (run && res.leftFrom !== 'checks' && sent) || (saysNone && sent));
  const leftKnown = !!res && !listFirst && res.leftFrom === 'checks' && Array.isArray(res.left)
    && (['removed', 'partly', 'heldBack', 'nothing', 'checked'].includes(res.outcome) || (res.outcome === 'refused' && ['changedAtDelete', 'onlyDifferent'].includes(res.key)));
  const lastRemove = (outcome, key, extra = {}) => ({
    id: row?.id ?? null, title: t, mode, outcome, key: key ?? null, hint: res?.hint ?? null, subject: res?.subject ?? null, text: null, next: null,
    n: res?.fileCount ?? null, deleted: countOf(res?.deleted) + countOf(res?.uncounted), left: leftKnown ? res.left.length : null,
    leftFiles: leftKnown ? (res.leftFiles || []).map(f => ({ words: String(f?.words ?? ''), different: !!f?.different })) : [],
    leftDifferent: countOf(res?.leftDifferent), presetThere: !!res?.presetThere, wouldDelete: countOf(res?.wouldDelete), totalBytes: res?.totalBytes ?? null,
    at, mustList: false, firstStop: false, restartDue: false, stopped: res?.stopped != null, ...(partOf(row) !== 'bass' ? { part: partOf(row) } : {}), ...extra,
  });
  const base = { row: null, connectGone: false, ledger: keepLedger, settings: null, afterFull: false, orbaChanged: false, voidProofs: null };
  const restore = { lastResult: prior ?? null, removeStartedAt: priorStart ?? null };
  // 1. A pre-check writes nothing, unless it found nothing to delete or the settings file already gone (rows 6-8).
  if (!run && (err || !res || !['nothing', 'heldBack'].includes(res.outcome))) {
    if (err) { const pe = plainError(err); return { ...base, orbaChanged: err?.kind === 'version', lastRemove: { ...lastRemove('refused', 'notStarted'), text: pe.text, next: pe.next } }; }
    if (!res) return { ...base, lastRemove: lastRemove('refused', 'internal') };
    return { ...base, orbaChanged: res.key === 'orbaChanged', lastRemove: lastRemove(res.outcome, res.key) };
  }
  // 2. A run that threw before anything was sent: the row and the settings as before.
  if (err && err.sentNothing === true) {
    const pe = plainError(err);
    return { ...base, row: restore, settings: putBack, orbaChanged: err?.kind === 'version', lastRemove: { ...lastRemove('refused', 'notStarted'), text: pe.text, next: pe.next } };
  }
  // 3. Any other throw, or no result: what went out is not known. 'removing …' stays until a listing.
  if (err || !res) {
    return { ...base, settings: first ? { firstRemove: { ...fr, presetGoneAt: at } } : null, lastRemove: lastRemove('stopped', 'internal', { mustList: true, stopped: true }) };
  }
  const goneFr = gone ? { firstRemove: { ...fr, presetGoneAt: at } } : null;
  // 4. A stop, a crash, an 'internal' after the run, or a DeleteFile whose result the checks did not give: list first.
  if (listFirst) return { ...base, settings: goneFr, orbaChanged: res.key === 'orbaChanged' && !sent, lastRemove: lastRemove(res.outcome, res.key, { mustList: true }) };
  const ledgerOfDiff = countOf(res.leftDifferent) ? setLedger(diffBytes) : { op: 'drop', bytes: null };
  // 5. Every file of this app is gone (files that differ may stay).
  if (res.outcome === 'removed' && run) {
    const settings = { lastRemoveFull: true, ...(first ? { firstRemove: { ...fr, finishedAt: at, ...(gone ? { presetGoneAt: at } : {}) } } : {}) };
    return { ...base, row: removedRow, connectGone: connect, ledger: ledgerOfDiff, settings, afterFull: true, lastRemove: lastRemove('removed', null) };
  }
  // 6. Part of it is gone (first-remove mode: the settings file alone).
  if (res.outcome === 'partly' && run) {
    return { ...base, row: { lastResult: partlyText(countOf(res.left), res.fileCount) }, ledger: setLedger(res.leftBytes), settings: goneFr, lastRemove: lastRemove('partly', null, { firstStop: first }) };
  }
  // 7. The settings file was already gone in first-remove mode: nothing ran; the row is Partly removed (open question 18).
  if (res.outcome === 'heldBack') {
    const k = run ? countOf(res.left) : countOf(res.wouldDelete) + countOf(res.leftDifferent);
    const bytes = run ? res.leftBytes : (Number(res.wouldDeleteBytes) || 0) + diffBytes;
    const firstRemove = { id: row?.id ?? null, title: String(t).slice(0, 64), startedAt: mine ? r0.firstRemove.startedAt : at, presetGoneAt: at, finishedAt: null };
    return { ...base, row: { lastResult: partlyText(k, res.fileCount), removeStartedAt: at }, ledger: setLedger(bytes), settings: { firstRemove }, voidProofs: 'the settings file was already gone', lastRemove: lastRemove('heldBack', null) };
  }
  const exit = first && mine ? { firstRemove: null } : {};
  // 8. Nothing of it was there (or only files that differ) for a row in a remove form: it is removed now.
  if ((res.outcome === 'nothing' || (res.outcome === 'refused' && res.key === 'onlyDifferent')) && isRemoveForm(prior)) {
    const settings = { ...(run && !sent ? putBack : {}), ...exit };
    return { ...base, row: removedRow, connectGone: connect, ledger: ledgerOfDiff, settings: Object.keys(settings).length ? settings : null, afterFull: true, lastRemove: lastRemove(res.outcome, res.key) };
  }
  // 9. Nothing of it was there: as a listing that found none of it.
  if (res.outcome === 'nothing') {
    const settings = { ...(run && !sent ? putBack : {}), ...exit };
    return { ...base, row: connect ? { awayCheckedAt: at, lastResult: null } : { awayCheckedAt: at, lastResult: 'not on the Orba', installedAt: null }, connectGone: connect, ledger: { op: 'drop', bytes: null },
      settings: Object.keys(settings).length ? settings : null, lastRemove: lastRemove('nothing', null) };
  }
  // 10. A file changed on the Orba just before its delete, after other deletes: Partly removed, with what the checks left.
  if (res.outcome === 'refused' && sent) {
    if (res.key === 'changedAtDelete' && leftKnown && res.left.length > 0) {
      return { ...base, row: { lastResult: partlyText(res.left.length, res.fileCount) }, ledger: setLedger(res.leftBytes), settings: goneFr, lastRemove: lastRemove('refused', res.key) };
    }
    return { ...base, settings: goneFr, lastRemove: lastRemove('refused', res.key, { mustList: true }) };
  }
  // 11. Refused with no DeleteFile sent (the checks gave the outcome): the row and the settings as before.
  if (res.outcome === 'refused' && frames === 0 && !sent) {
    return { ...base, row: restore, settings: putBack, orbaChanged: res.key === 'orbaChanged', lastRemove: lastRemove('refused', res.key) };
  }
  // 12. Anything else: 'removing …' stays.
  return { ...base, settings: goneFr, lastRemove: lastRemove(res.outcome || 'stopped', res.key, { mustList: true }) };
}
/**
 * Plan 2.10: what a listing (one sound, or the whole Orba) records for a row in a remove form (critique SAFETY 6). It
 * never gives 'not on the Orba'. x: the listing's row ({ result, found, of, there }); sizes: the plan cache's
 * Map(file name -> size); rs: cleanRemoveState now. -> { row, connectGone, ledger, settings, afterFull, changed }.
 */
export function removeListingOf(row, x, { at = null, sizes = null, presetName = null, rs = null } = {}) {
  const now = isIso(at) ? at : new Date().toISOString();
  const r = rs || cleanRemoveState({});
  const connect = row?.source === 'connect';
  const none = { row: null, connectGone: false, ledger: { op: 'keep', bytes: null }, settings: null, afterFull: false, changed: null };
  const total = Number(row?.totalBytes) || 0;
  if (x?.result === 'all') return { ...none, row: { lastResult: connect ? null : 'on the Orba' }, ledger: { op: 'set', bytes: total }, changed: 'on' };
  if (x?.result === 'some') {
    const th = x.there || {};
    const names = [...(th.preset ? [presetName] : []), ...(Array.isArray(th.wavs) ? th.wavs : [])];
    const known = sizes instanceof Map && names.every(nm => nm && sizes.has(nm));
    const bytes = known ? names.reduce((k, nm) => k + (Number(sizes.get(nm)) || 0), 0) : total;
    return { ...none, row: { lastResult: partlyText(Number(x.found) || 0, Number(x.of) || 0) }, ledger: { op: 'set', bytes: bytes > 0 ? bytes : total }, changed: 'partly' };
  }
  if (x?.result === 'none') {
    const settings = !r.removeProven && r.firstRemove?.id === row?.id ? { firstRemove: null } : null;
    return { ...none, row: connect ? { lastResult: 'removed', removedAt: now } : { lastResult: 'removed', removedAt: now, installedAt: null, foundAt: null },
      connectGone: connect, ledger: { op: 'drop', bytes: null }, settings, afterFull: true, changed: 'removed' };
  }
  return none;
}
const capFirst = v => (v ? v[0].toUpperCase() + v.slice(1) : v);
/**
 * A refusal's plain words by its key (plan 4.3; P5 may reword them). Never a key, an 'internal: …' message or a file
 * name: subject is removeOutcomeOf's (a name with no 32-hex id, or "the settings file" / "sound file i of n-1").
 */
export function removeKeyText(key, t, { subject = null, hint = null, part = 'bass' } = {}) {
  const w = wordOf(part);
  switch (key) {
    case 'bassIsThis': case 'bassChanged': case 'bassNow': return `Pick another ${w} first.`;
    case 'bassUnread': return `The app could not read which sound is your ${w}. Try again in a moment.`;
    case 'bassUnsure': return hint === 'bassNotPlain' ? `The ${w} name has letters the app cannot compare. Pick another ${w} first.` : `Pick a ${w} whose name does not start like ${t}’s.`;
    case 'presetDiffers': case 'extraFile': case 'onlyDifferent': return 'The files on your Orba are not the ones this app has.';
    case 'otherUses': return `${subject || 'Another sound'} uses ${t}’s sound files.`;
    case 'otherUnread': return `The app could not read ${subject || 'another sound'}, so it cannot tell whether it uses ${t}’s sound files.`;
    case 'songUses': return `${subject || 'A song'} uses ${t}.`;
    case 'songUnread': return `The app could not read the song ${subject || 'on your Orba'}, so it cannot tell whether it uses ${t}.`;
    case 'stateUses': return `Your Orba keeps ${t} in a saved slot.`;
    case 'stateUnread': return 'The app could not read your Orba’s saved settings.';
    case 'guards': return 'The app could not read your Orba’s list of built-in files.';
    case 'orbaChanged': return `Your Orba changed since it was listed. ${ORBA_NEXT}`;
    case 'notMine': case 'factory': case 'notPlain': case 'noPcCopy': return planKeyText(key, t);
    case 'changedAtDelete': return `${capFirst(subject) || 'A file'} changed on your Orba just before it was to be removed, so it stayed.`;
    case 'restartDue': return hint === 'timeUnread' ? timeUnreadText(t) : RESTART_DUE_TEXT;
    case 'restartState': return RESTART_STATE_TEXT;
    case 'internal': return 'The app stopped the remove: something in it was not as expected.';
    default: return 'The app did not remove it.';
  }
}
/** The status line after a pre-check or a remove (plan 2.9 step 8), from lastRemove: { text, next, error }. */
export function removeResultWords(lr = {}) {
  const t = lr.title || 'the sound';
  const listNext = `Press List what is left of ${t}… to see what is still there.`;
  if (lr.key === 'notStarted') return { text: lr.text || 'Nothing was removed.', next: lr.next || '', error: true };
  switch (lr.outcome) {
    case 'removed': return { text: `${t} is off your Orba.${lr.leftDifferent ? ` ${plural(lr.leftDifferent, 'sound file')} that ${isAre(lr.leftDifferent)} not the ${lr.leftDifferent === 1 ? 'one' : 'ones'} this app has stayed.` : ''}`, next: '', error: false };
    case 'partly': return lr.firstStop
      ? { text: `Only the settings file of ${t} was deleted.`, next: `First time only: play your Orba. Then, with this app open, unplug it, switch it off and on, and plug it back in. Then press ${RESTARTED_LABEL}, and Finish removing ${t}….`, error: false }
      : { text: lr.left != null ? `${plural(lr.left, 'file')} of ${t} ${isAre(lr.left)} still on your Orba.` : `Part of ${t} is still on your Orba.`, next: lr.mustList ? listNext : '', error: false };
    case 'nothing': return { text: `None of ${t}’s files were on your Orba, so nothing was deleted.`, next: '', error: false };
    case 'checked': return { text: `${t} can be removed.`, next: '', error: false };
    case 'heldBack': return { text: `${t}’s settings file is already gone from your Orba. Nothing was removed.`, next: `First time only: play your Orba. Then, with this app open, unplug it, switch it off and on, and plug it back in. Then press ${RESTARTED_LABEL}, and Finish removing ${t}….`, error: true };
    case 'stopped': return { text: lr.mode === 'check' ? `Checking ${t} on the Orba stopped early. Nothing was removed.` : `Removing ${t} stopped early.`, next: lr.mustList ? listNext : '', error: true };
    default: return { text: lr.mustList ? removeKeyText(lr.key, t, lr) : `Nothing was removed. ${removeKeyText(lr.key, t, lr)}`, next: lr.mustList ? listNext : '', error: true };
  }
}

/** Lower (dir -1), Higher (+1) or back to the detected note (0). */
export function shiftBlocker(draft, dir, env = {}) {
  if (draft?.phase !== 'ready' || !draft.analysis?.f0) return 'Choose a sound first.';
  const shift = draft.shift | 0;
  if (dir === 0) return shift ? null : 'The note is already the detected one.';
  // The chosen part's window; before a part is chosen, any part's (F#0 to F6), in words that name no part.
  const p = draftPart(draft), w = windowIn(env, p);
  const c = env.countFor?.(claimedF0(draft.analysis.f0, shift + dir));
  if (env.countFor && !(c >= w.min && c <= w.max)) {
    return `${dir < 0 ? 'This is the lowest' : 'This is the highest'} note this app can make ${p ? `a ${wordOf(p)} sound` : 'a sound'} for (${w.text}).`;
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
  if (job.phase === 'removing') return `Removing ${t} goes on.`;
  if (job.phase === 'checking') return job.kind === 'verify' || job.kind === 'removeCheck' ? `Checking ${t} on the Orba goes on.` : 'Checking the Orba goes on.';
  if (job.phase === 'listing') return job.kind === 'listSound' ? `Listing what is left of ${t} goes on.` : 'Listing what is on your Orba goes on.';
  return '';
}

/** Esc while a job runs that Esc cannot stop: it only says what goes on (it never clears or cancels anything). */
export function busyEscText(job = {}) {
  if (job.phase === 'sending') return STOP_TEXT;   // Stop was pressed already (before that, Esc is Stop)
  if (job.phase === 'saving') return 'The sound is being saved on this PC. Then it is sent; Esc stops it after the file it is on.';
  if (job.phase === 'loading') return 'The load cannot be stopped. It finishes in a few seconds. Keep the Orba plugged in.';
  if (job.phase === 'removing') return 'A remove cannot be stopped. Keep your Orba plugged in until it ends.';
  if (job.phase === 'checking') return job.kind === 'verify' || job.kind === 'removeCheck' ? 'The check cannot be stopped. It only reads.' : 'The check cannot be stopped. It only reads, and finishes in a few seconds.';
  if (job.phase === 'listing') return job.kind === 'listSound' ? 'The list cannot be stopped. It only reads, and finishes in a few seconds.' : 'The list cannot be stopped. It only reads, and finishes in about 20 seconds.';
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
  // A sound on this PC only that sendUsesIt takes asks the send-and-use question instead (the engine's putAndUseWording);
  // this one is for one that did not work as the Bass: it is only sent.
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
export function loadWording(row, { backText = '', count = null, countLoaded = true, part = partOf(row) } = {}) {
  const p = partOrBass(part), w = wordOf(p);
  return {
    title: `Use ${row.title} as your ${w} sound?`,
    lines: [
      `This loads ${row.title} as your ${w} sound. First every file on the Orba is checked against the copy on this PC.`,
      'This cannot be made fully safe. A new sound can make the Orba crash. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it.',
      'Do not unplug the Orba or switch it off while it loads.',
      Number.isInteger(count) && count > 0 && !countLoaded ? firstOfSizeLine(p, count) : '',
      backText,
      `After it loads, try it. Then keep it, or put your old ${w} back.`,
    ].filter(Boolean),
    confirmLabel: `Use it as my ${w}`,
  };
}
/** The first-load line for a sound of this many sound files and this part (Bass keeps the words from before Lead and Chord sounds). */
export const firstOfSizeLine = (part, n) => `No ${partOrBass(part) === 'bass' ? '' : `${wordOf(part)} `}sound with ${n} sound files has been loaded on this Orba yet.`;

// ---- the first sound of a part from this app (DESIGN D: Lead and Chord) ----------------------------------------
/**
 * What the app may say about real Orbas, per part: null while no sound of that part made by this app has loaded on a
 * real Orba 2; else the firmware it loaded on (e.g. 'firmware 1.1.17'). Set by hand, in a commit of its own, only after
 * such a load really ran with the user at the Orba. Never set from code.
 * Lead: spec rung R15 passed 2026-12-15 (SawBassA1 as the Lead, 9 sound files; heard, kept, and still the Lead after the
 * Orba was switched off and on). Chord: R16a and R16b passed 2026-12-15 (SawChord1 as the Chord, 9 sound files; heard in
 * A Natural Minor, kept, and still the Chord after an off and on). Both on the user's own Orba 2, firmware 1.1.17.
 */
export const PART_TRIED = Object.freeze({ lead: 'firmware 1.1.17', chord: 'firmware 1.1.17' });
/** The honest line about the first sound of a part (FIRST's text, its confirm). */
export const notTriedLine = part => {
  const p = partOrBass(part), w = wordOf(p), fw = PART_TRIED[p] ?? null;
  return fw ? `A ${w} sound made by this app has loaded and played on one real Orba 2 (${fw}), but not on yours yet.`
    : `No ${w} sound made by this app has been loaded on any Orba yet, so nobody knows if it plays.`;
};
/** Why the first sound of a part did not work last time (settings.partFirstLoads failedWhy), in plain words. */
const FIRST_WHY = Object.freeze({
  mismatch: w => `the Orba named another ${w} sound after the load`,
  noAnswer: () => 'the Orba did not answer the load',
  error: () => 'the Orba answered the load with an error',
  notHeard: () => 'you did not hear it',
  gone: () => 'the Orba went away while you tried it',
});
export const FIRST_WHYS = Object.freeze(Object.keys(FIRST_WHY));
/** FIRST's result line after a first load of the part that did not work (said as a warning). */
export const firstFailedLine = (title, why, part) => `Last time ${title} did not work as your ${wordOf(part)}: ${(FIRST_WHY[why] || FIRST_WHY.error)(wordOf(part))}.`;
/** FIRST's Main without a way back (DESIGN D3): it keeps its place, with this as its reason. */
export const firstWayText = part => `The app cannot see the stock ${OWN_PARTS[partOrBass(part)].stockName} on your Orba, so it could not put a ${wordOf(part)} back. Press ${LIST_ORBA_LABEL}`;
/** HEARD's Yes waits a moment after the load, as Keep does (KEEP_WAIT_MS, a click burst). */
export const HEARD_WAIT_TEXT = 'Play the sound first. Yes is ready in a moment.';
/**
 * The send of a sound whose part's first sound from this app is still to be heard on this Orba (DESIGN D2): it is only
 * sent. The confirm is shaped like resumeWording's; the load is a step of its own, with its own warning (FIRST).
 */
export function sendOnlyWording(title, plan, { part = 'bass', bytesPerMs = null } = {}) {
  return {
    title: `Put ${title} on your Orba?`,
    lines: [
      `This sends ${filesText(plan)} to the Orba and reads every file back to check it (at most about ${plural(minutesFor(plan.totalBytes, bytesPerMs), 'minute')}).`,
      `Nothing is loaded yet. The first ${wordOf(part)} sound from this app is loaded in its own step, with its own warning.`,
      'Keep the Orba plugged in and the app open until it finishes.',
    ],
    confirmLabel: 'Send it',
  };
}
/**
 * What HEARD's No will say after the first load of a part's sound (its button "No. Put {before} back…" or "No. Use the
 * stock Lead now…"), from the way back before the load (firstBackKind): 'mine' or 'library' (put back by name), 'stock'
 * (the stock sound of the part on the Orba's last list). null: none (the load is refused then): backText, as before.
 */
export function firstBackLine(kind, { before = '', part = 'bass', backText = '' } = {}) {
  const p = partOrBass(part), w = wordOf(p);
  if ((kind === 'mine' || kind === 'library') && before) return `If you do not hear it, press No. Put ${before} back.`;
  if (kind === 'stock') return `The app cannot put ${before || `your ${w}`} back by name. If you do not hear it, press No. Use the stock ${w} now. It loads ${OWN_PARTS[p].stockName}.`;
  return backText;
}
/**
 * FIRST's confirm (DESIGN D5): the load of the first sound of a part from this app. backKind and before: the way back
 * (firstBackLine names the button HEARD's No will have); backText: goBackFor's line, for no way back.
 */
export function firstLoadWording(row, { backText = '', backKind = null, before = '', part = partOf(row) } = {}) {
  const p = partOrBass(part), w = wordOf(p), t = row.title;
  return {
    title: `Load ${t} as your ${w}? This is a first.`,
    lines: [
      notTriedLine(p),
      'It can make the Orba crash. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it.',
      'First every file on the Orba is checked against the copy on this PC. Do not unplug the Orba or switch it off while it loads.',
      p === 'chord' ? `After it loads, play the Chord pads and say if you hear chords of ${t}.` : `After it loads, play the ${w} pads, also two at once, and say if you hear ${t}.`,
      firstBackLine(backKind, { before, part: p, backText }),
    ].filter(Boolean),
    confirmLabel: `Load it as my ${w}`,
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
/** The four parts a listing reads (soundtransfer.js listOnOrba's presets). */
export const ORBA_FILE_PARTS = Object.freeze(['drum', 'bass', 'chord', 'lead']);
const ORBA_FILE_RE = /^[\w .()'&!,+-]{1,80}_[0-9a-f]{32}\.artipreset$/i;
/**
 * settings.orbaFiles = { version, at, parts: { drum, bass, chord, lead } }: the sound files the last complete
 * listing found in each part folder of the Orba with that content version, or null. The Sounds screen offers
 * Load only for these once there is a list (feedback 2026-12-08: a stock sound no longer on the Orba loaded
 * silence, and the user's own sounds were never offered).
 */
export const cleanOrbaFiles = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const version = typeof v.version === 'string' && /^[0-9a-f]{40}$/i.test(v.version.trim()) ? v.version.trim().toLowerCase() : null;
  if (!version || !v.parts || typeof v.parts !== 'object') return null;
  const parts = {};
  for (const k of ORBA_FILE_PARTS) {
    const list = Array.isArray(v.parts[k]) ? v.parts[k] : [];
    parts[k] = [...new Set(list.filter(x => typeof x === 'string' && ORBA_FILE_RE.test(x) && !/^(tmp_|\._)/i.test(x)))].sort().slice(0, 1000);
  }
  return { version, at: typeof v.at === 'string' ? v.at.slice(0, 40) : null, parts };
};
/**
 * The listed sounds the Sounds screen may load: file -> part. Each name takes the stock or library spelling when it
 * differs only in case. A sound of My sounds (rows: this app's sound by its name, a Connect sound by its file; never a
 * stock file) is left out: it loads only from My sounds, whose load has the checks and warnings a new sound needs.
 */
export function listedSounds(orbaFiles, { stock = new Set(), library = [], rows = [] } = {}) {
  const out = new Map();
  if (!orbaFiles?.parts) return out;
  const known = new Map();
  for (const f of stock || []) known.set(String(f).toLowerCase(), f);
  for (const p of library || []) if (typeof p?.fileName === 'string' && !known.has(p.fileName.toLowerCase())) known.set(p.fileName.toLowerCase(), p.fileName);
  const list = Array.isArray(rows) ? rows : [];
  const mineFiles = new Set(list.filter(r => r?.source === 'connect' && r.fileName).map(r => String(r.fileName).toLowerCase()));
  const mineStems = new Set(list.filter(r => r && r.source !== 'connect' && r.stem).map(r => String(r.stem).toLowerCase()));
  const stemOfFile = f => f.replace(/_[0-9a-f]{32}\.artipreset$/i, '').toLowerCase();
  for (const part of ORBA_FILE_PARTS) {
    for (const name of orbaFiles.parts[part] || []) {
      if (typeof name !== 'string') continue;
      const f = known.get(name.toLowerCase()) || name;
      if (!stock.has(f) && (mineFiles.has(f.toLowerCase()) || mineStems.has(stemOfFile(f)))) continue;
      if (!out.has(f)) out.set(f, part);
    }
  }
  return out;
}
/** What listedSounds depends on in My sounds' rows, as one string (a change key). */
export const mineKeyOf = rows => (Array.isArray(rows) ? rows : [])
  .map(r => (r?.source === 'connect' ? `c:${String(r.fileName || '').toLowerCase()}` : `a:${String(r?.stem || '').toLowerCase()}`)).join('|');
/** How many sounds a list holds, and how many of them are not on the stock list (stock: a Set of file names). */
export const orbaFilesCount = (f, stock = new Set()) => {
  const low = new Set([...(stock || [])].map(x => String(x).toLowerCase()));
  let all = 0, own = 0;
  for (const k of ORBA_FILE_PARTS) for (const x of f?.parts?.[k] || []) { all++; if (!low.has(x.toLowerCase())) own++; }
  return { all, own };
};
// P4b2a (plan 2.2): lastResult (only the remove forms, REMOVE_RESULT_RE) and removeStartedAt (the restart rule's time).
const CONNECT_KEYS = Object.freeze(['checkedAt', 'loadedAt', 'lastBassAt', 'failedAt', 'failedWhy', 'unclearAt', 'awayCheckedAt', 'removedAt', 'lastResult', 'removeStartedAt']);
/** settings.connectSounds = { [Connect preset file]: { checkedAt, loadedAt, lastBassAt, failedAt, failedWhy, unclearAt, awayCheckedAt, removedAt, lastResult, removeStartedAt } } (D6). */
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
      if (key === 'lastResult' && !REMOVE_RESULT_RE.test(x)) continue;   // a Connect record only ever holds the remove forms
      if (key === 'failedWhy' ? Object.hasOwn(FAILED_WHY_TEXT, x) : x.length <= 40) rec[key] = x;
    }
    if (Object.keys(rec).length) out[k] = rec;
    if (++n >= LEDGER_MAX) break;
  }
  return out;
};
/** settings.loadedCountsBy = { [contentVersion]: { [countKey(part, sound file count)]: ISO } } (B1, Q8): "9" for Bass, "lead:9" and "chord:9". */
export const cleanLoadedCountsBy = v => {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [ver, m] of Object.entries(v)) {
    if (!/^[0-9a-f]{40}$/.test(ver) || !m || typeof m !== 'object' || Array.isArray(m)) continue;
    const counts = {};
    for (const [c, at] of Object.entries(m)) if (/^(?:(?:lead|chord):)?\d{1,3}$/.test(c) && typeof at === 'string' && at) counts[c] = at.slice(0, 40);
    out[ver] = counts;
  }
  return out;
};
/**
 * settings.partFirstLoads = { lead: { passedAt, failedAt, failedWhy, title, presetName }, chord: { … } } (DESIGN D1): the
 * first load of a Lead or Chord sound made by this app on this Orba. passedAt only after "Yes, I hear it" on a real Orba;
 * failedAt/failedWhy for a first load that did not work (FIRST_WHYS). Bass has no entry (its first loads are history).
 */
export const cleanPartFirstLoads = v => {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  const at = x => (typeof x === 'string' && x && x.length <= 40 && !Number.isNaN(Date.parse(x)) ? x : null);
  for (const p of Object.keys(OWN_PARTS)) {
    const r = p === 'bass' || !Object.hasOwn(v, p) ? null : v[p];
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const rec = {
      passedAt: at(r.passedAt), failedAt: at(r.failedAt), failedWhy: null,
      title: typeof r.title === 'string' && r.title ? r.title.slice(0, 60) : null,
      presetName: typeof r.presetName === 'string' && PRESET_RE.test(r.presetName) ? r.presetName : null,
    };
    if (rec.failedAt) rec.failedWhy = FIRST_WHYS.includes(r.failedWhy) ? r.failedWhy : 'error';
    if (rec.passedAt || rec.failedAt) out[p] = rec;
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
    /** Journal a load of a sound of this part (the device's noteSoundLoaded; a device without it knows only the Bass). */
    const noteLoaded = (part, o) => {
      const p = partOrBass(part);
      if (typeof ctx.device.noteSoundLoaded === 'function') ctx.device.noteSoundLoaded(p, o);
      else if (p === 'bass') ctx.device.noteBassLoaded?.(o);
    };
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
      onAssignSent: (presetName, part) => {
        assignNoted = presetName;
        try { noteLoaded(part, { presetName }); } catch (e) { log(`noteSoundLoaded: ${e?.message || e}`); }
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
    // L: per part, the name the keep-or-put-back rule last saw, and whether a passing Check read the Orba anew.
    const ruleNames = {};
    let bassFresh = false;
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
    // settings.orbaFiles (cleanOrbaFiles): written by a complete listing. A simulated run keeps it in memory and
    // starts without one, so the Sounds screen shows the stock list until the simulated Orba is listed.
    let orbaFilesMem = null;
    const readOrbaFiles = () => (persist ? cleanOrbaFiles(settingsNow().orbaFiles) : orbaFilesMem);
    /** The list the Sounds screen may use: only for the content version this app knows, and not after a change. */
    const validOrbaFiles = () => {
      const f = readOrbaFiles(), seen = readOrbaSeen();
      return f && seen?.contentVersion === f.version && !orbaChanged ? f : null;
    };
    let orbaFilesKey = null;
    /** addSound.orbaFiles: the valid list (or null), set again only when it changed. */
    const publishOrbaFiles = () => {
      const f = validOrbaFiles();
      const key = f ? JSON.stringify(f) : null;
      if (key === orbaFilesKey) return;
      orbaFilesKey = key;
      if (store.get().addSound) setA({ orbaFiles: f });
    };
    const writeOrbaFiles = v => {
      const c = cleanOrbaFiles(v);
      if (persist) saveSetting('orbaFiles', c); else orbaFilesMem = c;
      publishOrbaFiles();
    };
    /** After this app sent (add) or removed (drop) a sound: its settings file in its part's list, so the Sounds screen
     * never offers a removed sound. Nothing changes without a list. */
    const editOrbaFiles = (op, name, part = 'bass') => {
      const f = readOrbaFiles();
      if (!f || typeof name !== 'string' || !name) return;
      const p = partOrBass(part);
      const low = name.toLowerCase();
      const list = (f.parts[p] || []).filter(x => x.toLowerCase() !== low);
      if (op === 'add') list.push(name);
      writeOrbaFiles({ ...f, parts: { ...f.parts, [p]: list } });
    };
    /** A session read another content version (or none): the `orba` item fails until the next listing. */
    const noteOrbaChanged = () => {
      if (!orbaChanged) log('the Orba content version is not the one this app knows: List what is on my Orba first');
      orbaChanged = true;
      publishOrbaFiles();
      bump();
    };
    // B1, Q8: settings.loadedCountsBy { [contentVersion]: { [countKey(part, sound file count)]: ISO } }: the first
    // load of each size of sound of each part on this Orba (its content version) warns.
    let loadedCountsByMem = {};
    const loadedCountsBy = () => (persist ? cleanLoadedCountsBy(settingsNow().loadedCountsBy) : loadedCountsByMem);
    const countLoaded = (version, n, part = 'bass') => !!version && !!loadedCountsBy()[version]?.[countKey(part, n)];
    const noteLoadedCount = (version, count, part = 'bass') => {
      if (!version || !Number.isInteger(count) || count <= 0) return;
      const cur = loadedCountsBy();
      const k = countKey(part, count);
      if (cur[version]?.[k]) return;
      const next = cleanLoadedCountsBy({ ...cur, [version]: { ...(cur[version] || {}), [k]: iso() } });
      if (persist) saveSetting('loadedCountsBy', next); else loadedCountsByMem = next;
    };
    // DESIGN D1: settings.partFirstLoads (cleanPartFirstLoads), the first load of a Lead or Chord sound of this app. A run
    // on the simulated Orba keeps it in memory for that run only: only a real Orba counts (as drumkit.js's firstKitLoadAt).
    let partFirstLoadsMem = {};
    const partFirstLoads = () => (persist ? cleanPartFirstLoads(settingsNow().partFirstLoads) : partFirstLoadsMem);
    /** Patch the record of a part (never Bass). */
    const markFirst = (part, patch) => {
      const p = partOrBass(part);
      if (p === 'bass') return;
      const cur = partFirstLoads();
      const next = cleanPartFirstLoads({ ...cur, [p]: { ...(cur[p] || {}), ...patch } });
      if (persist) saveSetting('partFirstLoads', next); else partFirstLoadsMem = next;
      log(`the first ${wordOf(p)} sound: ${patch.passedAt ? 'heard' : `did not work (${patch.failedWhy})`}${persist ? '' : ' (kept for this app run only)'}`);
      memVer++;
    };
    /** The first-time step applies to a part: Lead or Chord, and no sound of it from this app was heard on this Orba. */
    const firstFor = part => { const p = partOrBass(part); return p !== 'bass' && !partFirstLoads()[p]?.passedAt; };
    /** The last first load of that part did not work, and none was heard since: { title, why }, or null. */
    const firstFailure = part => {
      const r = partFirstLoads()[partOrBass(part)];
      return r?.failedAt && !r.passedAt ? { title: r.title || '', why: r.failedWhy || 'error' } : null;
    };
    /** The settings file name of an app sound's load record (its id), for the part's record. */
    const presetOfId = id => (SOUND_ID_RE.test(String(id || '')) ? `${id}.artipreset` : null);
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

    // ---- P4b2a (plan 2.4): the remove's memory and settings -------------------------------------------------------------
    // Memory only, never read back from settings: the connection count, the last Bass polled while ready, an away and a
    // back seen in this app run, the statement made in it, and the version of a complete listing made in it.
    let connId = 0;             // +1 on every device status other than 'ready' once the Orba was ready (also during a hold)
    let polled = null;          // { name, conn, layout }: the last Bass name the store showed while ready
    let away = null;            // { awayAt, bassBeforeAway, layout, conn }: a 'searching' after a ready, never inside a hold
    let seenBack = null;        // { awayAt, backAt, bassBeforeAway, bassAfterBack, layoutSame, conn, stated }
    let proofMem = null;        // { awayAt, backAt, bassBeforeAway, bassAfterBack, statedAt, conn }: stated in this app run
    let listedVersion = null;   // the content version of the last complete listing in this app run (plan 2.7)
    const removePlans = new Map();   // id -> the plan cache entry (plan 2.7): display and the rule only, never a run
    const planReading = new Map();   // id -> true while its read runs; 'again' when asked again during it
    let leftoverRemove = null;  // { ids, at } from a remove marker left at start (plan 2.11)
    let removeRunning = false, removeCancel = false;
    let removeMem = {};         // a mock run keeps the remove settings in memory only
    // Open question 9: in a --mock run the seeded orbaSeen counts as listed in this app run.
    if (!persist && flags.mock) listedVersion = orbaSeenMem?.contentVersion ?? null;
    /** Plan 2.7 (checker note SS3): the version a remove runs against: a complete listing of this app run, still the one known. */
    const removeVersion = () => (listedVersion && listedVersion === expectedVersion() && !orbaChanged ? listedVersion : null);
    /**
     * Removing is simple (the user's call, 2026-12-07): one confirm removes the whole sound. No first-remove mode, no
     * off-and-on proof and no count of removes, so the remove settings always read as proven and passed often.
     */
    const readRemove = () => {
      const r = cleanRemoveState(persist ? settingsNow() : removeMem);
      return { ...r, removeProven: r.removeProven || SIMPLE_REMOVE_SINCE, removesPassed: Math.max(3, r.removesPassed), firstRemove: null };
    };
    /**
     * Plan 2.4: settings saved and flushed to disk now; throws when either fails (the caller then runs nothing). Only a
     * real run calls it (persist), and a real run must flush: settings that cannot be flushed refuse before any save (the
     * checkers' FLUSH-OPTIONAL-IN-REAL-RUN). A --mock run keeps the remove settings in memory (saveRemoveNow).
     */
    const saveSettingsNow = async patch => {
      if (!settingsApi) throw new Error('settings cannot be saved in this window');
      if (typeof settingsApi.flush !== 'function') throw new Error('settings cannot be flushed in this window');
      settingsApi.save(patch);
      await settingsApi.flush();
    };
    /** The remove settings: saved and flushed in a real run, kept in memory in a mock run. Throws when the save fails. */
    const saveRemoveNow = async patch => {
      if (!patch || !Object.keys(patch).length) return;
      if (persist) await saveSettingsNow(patch);
      // A real run with no settings to save to refuses (nothing runs), never keeps them in memory (checkers' PERSIST nit).
      else if (realRun) throw new Error('settings cannot be saved in this window');
      else removeMem = { ...removeMem, ...patch };
      memVer++;
    };
    /** A Connect record patched and saved now (plan 2.9 step 2): throws when the save fails, as saveSettingsNow. */
    const writeConnectRecordNow = async (fileName, patch) => {
      if (!PRESET_RE.test(String(fileName || ''))) throw new Error('not a Connect sound');
      const cur = readConnectSounds();
      const rec = { ...(cur[fileName] || {}) };
      for (const [k, v] of Object.entries(patch || {})) { if (v == null) delete rec[k]; else rec[k] = v; }
      const next = cleanConnectSounds({ ...cur, [fileName]: rec });
      if (persist) settingsApi.save({ connectSounds: next }); else connectSoundsMem = next;
      memVer++;
    };
    /** Plan 2.4: the remove settings and this connection's away-and-back, as the rule and P5 read them. */
    const removeState = () => {
      const r = readRemove();
      const sb = seenBack && seenBack.conn === connId ? seenBack : null;
      return {
        removeProven: r.removeProven, removesPassed: r.removesPassed, lastRemoveAt: r.lastRemoveAt, lastRemoveFull: r.lastRemoveFull,
        lastRemoveCounted: r.lastRemoveCounted, firstRemove: r.firstRemove, seen: !!sb, stated: !!sb?.stated, bassAfterBack: sb?.bassAfterBack ?? null,
        due: r.removesPassed < 3 && !!r.lastRemoveAt && proofMem?.conn !== connId,
      };
    };
    /** Plan 2.4: every proof that exists was made after every event that voids it (no clock is needed). */
    const voidProofs = why => {
      if (proofMem || seenBack || away) log(`restart proof voided: ${why}`);
      proofMem = null; seenBack = null; away = null;
      bump();
    };
    /** The first Bass name the store shows as ready on the connection of the back (open question 11). */
    const captureBack = () => {
      if (!seenBack || seenBack.conn !== connId || seenBack.bassAfterBack) return;
      const st = store.get().device;
      if (st?.status === 'ready' && st.state?.bassName) { seenBack.bassAfterBack = st.state.bassName; bump(); }
    };
    /** The Bass changed after the back: a proof (or a back) says nothing of the new one. Only once bassAfterBack is read. */
    const checkBassSame = bn => {
      if (!bn) return;
      if ((seenBack?.bassAfterBack && seenBack.bassAfterBack !== bn) || (proofMem?.bassAfterBack && proofMem.bassAfterBack !== bn)) voidProofs('the Bass changed after the Orba came back');
    };

    // ---- store slice -----------------------------------------------------------------------
    // errorKind: what kind of problem error is (H2: the file list never offers a retry for one that a retry
    // cannot fix): 'empty', 'tooBig', 'tooLong', 'notAudio' or 'sound' (the analysis found no usable note).
    const blankDraft = () => ({ phase: 'empty', source: null, analysis: null, part: null, shift: 0, name: '', nameStem: '', error: null, errorKind: null });
    const idleJob = () => ({ phase: 'idle', kind: null, progress: null, current: null, stopRequested: false, error: null });
    store.set({ addSound: {
      draft: blankDraft(), job: idleJob(), mySounds: [], selected: null, page: 0, pageSize,
      latchStopped: transfer.stopped || null, lastLoad: null, hearing: false, listError: null,
      checklist: null, latch: null, stoppedRun: null, lastCheck: null, recovery: null, backWay: null,
      // lastList: the last listing of this session ({ at, version, complete, rows, unnamedFolders }).
      lastList: null,
      // The sound files on the Orba per part (validOrbaFiles), for the Sounds screen; null until a listing.
      orbaFiles: null,
      // P4b2a (plan 4.2): the last remove's result (lastRemove) and the last List what is left of {t}… (lastListSound).
      lastRemove: null, lastListSound: null,
      // P4b2a (N5): true while a remove writes its start records (before its run holds the port): every press is busy.
      removeStarting: false,
      // Simple screens (2026-12-07): the id of a new sound that loads as the Bass right after its send (RUN stays up between).
      loadNext: null,
      // P4b2a (the checkers' DOUBLE-PRESS-PREP-WINDOW): true while Remove or Finish removing reads the PC copy, before
      // the pre-check's job or the confirm: every press is busy, so a second press starts no second flow.
      removePreparing: false,
      // The final review (STATEMENT-SAVE-WINDOW-NOT-BUSY): true while the restart statement is saved and flushed.
      removeStating: false,
      // The right column's panel changes only on a user press (addsound.panel); set once here.
      panel: 'sounds',
      helpSection: null,
    } });
    const A = () => store.get().addSound;
    const setA = p => store.set({ addSound: { ...A(), ...p } });
    publishOrbaFiles();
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
      const kind = ['install', 'load', 'verify', 'remove'].includes(m?.kind) ? m.kind : null;
      // P4b2a (plan 2.11): a remove marker carries the sound's title (soundtransfer.js 1.12).
      return { rowId, altId, kind, title: kind === 'remove' ? strOrNull(m?.title, 64) : null };
    };
    // ---- names already in use (the Orba's sound of the part, My sounds, stock and library sounds of the part) ----
    const libCache = new Map();   // part -> { key, names, loadable, files }
    const libraryOf = (part = 'bass') => {
      const p = partOrBass(part);
      const key = [store.get().library, ctx.allowVersion ?? ctx.allowedFiles?.size];
      const c = libCache.get(p);
      if (c && c.key[0] === key[0] && c.key[1] === key[1]) return c;
      const names = [], loadable = [];
      // files: each library file of the part once, with every name it goes by (J: a name must name one file).
      const files = new Map();
      const fileOf = (ref, ns, canLoad) => {
        if (!ref) return;
        const f = files.get(ref) || { ref, keys: new Set(), canLoad: false };
        for (const n of ns) if (norm(n)) f.keys.add(norm(n));
        f.canLoad ||= !!canLoad;
        files.set(ref, f);
      };
      const lib = ctx.engines.library;
      const list = lib?.list ? lib.list({ part: p }) : (stock.presets?.[p] || []).map(x => ({ name: x.name, fileName: x.filename, canLoad: true }));
      for (const e of list) {
        for (const n of [e.name, e.stockName, e.stem]) if (n) names.push(n);
        if (e.canLoad) loadable.push({ name: e.name, ref: e.fileName }, ...(e.stockName ? [{ name: e.stockName, ref: e.fileName }] : []));
        fileOf(e.fileName, [e.name, e.stockName, e.stem], e.canLoad);
      }
      for (const x of stock.presets?.[p] || []) { names.push(x.name); fileOf(x.filename, [x.name], false); }
      const out = { key, names: names.map(n => ({ name: n, key: norm(n) })), loadable, files };
      libCache.set(p, out);
      return out;
    };
    /** A name in use for a new sound of this part: the Orba's sound of the part now, any My sounds title, a library sound of the part. */
    const takenBy = (stem, part = 'bass') => {
      const k = norm(stem);
      if (!k) return null;
      const bn = nameNow(store.get().device?.state, part);
      if (bn && norm(bn) === k) return { name: bn, stopped: false };
      for (const r of A().mySounds) if (norm(r.title) === k) return { name: r.title, stopped: r.stateKey === 'stopped', stateKey: r.stateKey };
      for (const n of libraryOf(part).names) if (n.key === k) return { name: n.name, stopped: false };
      return null;
    };
    // The notes (and Hz) a part's sounds are made from: the draft's chosen part by default; null (no part chosen
    // yet, the file list's help) is any part's, F#0 to F6. A part outside the table reads as Bass.
    const rangeCache = new Map();
    const rangeKey = part => (part === null ? null : partOrBass(part));
    const draftPartNow = () => draftPart(store.get().addSound?.draft);
    const rangeOf = part => {
      const k = rangeKey(part);
      if (rangeCache.has(k)) return rangeCache.get(k);
      let out;
      try {
        const r = f0Range(k);
        out = { text: r.minName && r.maxName ? `${r.minName} to ${r.maxName}` : `${noteName(Math.ceil(midiOf(r.min)))} to ${noteName(Math.floor(midiOf(r.max)))}`,
          hz: `about ${Math.ceil(r.min)} to ${Math.round(r.max / 10) * 10} Hz` };
      } catch { out = { text: 'the notes this app can make sounds from', hz: '' }; }
      rangeCache.set(k, out);
      return out;
    };
    const rangeText = (part = draftPartNow()) => rangeOf(part).text;
    /** "about 23 to 180 Hz" (Bass), "about 23 to 1440 Hz" (Lead, Chord, or any part). */
    const rangeHz = (part = draftPartNow()) => rangeOf(part).hz;
    /** A part's window of sound files and its notes ({ min, max, text }; null: any part's). */
    const windowOf = part => {
      const k = rangeKey(part);
      let w;
      try { w = countWindow(k); } catch { w = { min: OWN_PARTS[partOrBass(k)].counts[0], max: OWN_PARTS[partOrBass(k)].counts[1] }; }
      return { min: w.min, max: w.max, text: rangeText(k) };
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
      // --- merged 2026-12-08 --- the feature engines that send notes to the Orba (sidePreflight)
      songPlaying: !!ctx.engines.songs?.isBusy?.(),
      practiceBusy: ctx.engines.practice?.busyWhy?.() || null,
      drumPadSounding: !!ctx.engines.drumkit?.isSounding?.(),
      // --- end merged ---
      takenBy, countFor: countForF0, windowOf,
      // DESIGN D3: the way back the first load of a Lead or Chord sound of this app needs (loadRefusal asks it).
      firstWayWhy: row => (row?.source === 'app' ? firstWayWhy(partOf(row), s) : null),
      connectOpen: connectState.open || null,
      restartForControl: noControlReason != null && s.device?.mode !== 'control' && (s.device?.modeReason || '') === noControlReason,
    });
    const preflightNow = (s = store.get(), base = baseEnv(s)) => preflightItems(s, {
      ...base, connectOpen: connectState.open || null, connectCheckedAt: connectState.at,
      // The plain simulated Orba needs no backup (the checklist is information there, not a gate).
      backup: !realOrba ? { id: 'simulated', completedAt: null, files: 0, bytes: 0, simulated: true } : backupInfo,
      orba: orbaItem(), ticked, ledger: readLedger(),
      listedThisRun: !!removeVersion(),   // P4b2a (plan 2.3): the `listed` item, for `remove` only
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
    /** The device state with the names of the three parts: each row is checked against its own part's name. */
    const namesNow = () => store.get().device?.state || {};
    // done: the id of a send that has ended but does not show idle yet (runInstall's last list read): its row
    // gets its stored result, as it will once the job shows idle.
    const withState = (r, bn = namesNow(), done = null) => {
      // A Connect row carries its record (D6): checked, failed, last the Bass.
      const row = r.source === 'connect' ? { ...r, ...(connectRecord(r.fileName) || {}), onOrba: connectOnOrba.has(r.fileName) } : r;
      // The send that is running now: its stored mark reads "sending" until it ends.
      const j = A()?.job;
      if (j && j.phase !== 'idle' && j.kind === 'install' && j.current?.id === r.id && r.id !== done) return { ...row, state: 'Sending now', stateKey: 'sending' };
      const marked = listNotFound.has(r.id) ? { ...row, notFound: true } : row;
      const st = rowState(marked, bn);
      // A10: the last listing found only part of it (or other sizes): said for this session only.
      const text = listNotComplete.has(r.id) && !['pc', 'connect', 'notfound'].includes(st.key) ? 'Not complete on your Orba' : st.text;
      return { ...marked, state: text, stateKey: st.key, found: !!st.found, recordKey: st.recordKey || null, removed: !!st.removed };
    };
    const rowById = id => (id ? A().mySounds.find(r => r.id === id) || null : null);
    /**
     * The final review's PUTBACK-LIBRARY-WAYBACK (2026-12-07): the remove words when a file (a library ref or a row's
     * file) is a sound in a remove form (Removing stopped, Partly removed, or one the last listing did not show), found by
     * its My sounds row or, for a Connect sound not listed in My sounds yet, by its Connect record; else null. Such a sound
     * is never the way back and is never loaded as one.
     */
    const removeFormWhyOfFile = (file, s = store.get()) => {
      const f = String(file || '').toLowerCase();
      if (!f) return null;
      const rows = s?.addSound?.mySounds || A().mySounds;
      const row = rows.find(r => (r.source === 'connect' ? String(r.fileName || '') : `${r.id}.artipreset`).toLowerCase() === f);
      if (row) { const rw = removePlaceWhy(row, placeOf(row, s)); if (rw) return rw; }
      let rec = null;
      try { rec = Object.entries(readConnectSounds() || {}).find(([k]) => k.toLowerCase() === f)?.[1] || null; } catch { rec = null; }
      if (rec && isRemoveForm(rec.lastResult)) {
        const title = String(file).replace(/_[0-9a-f]{32}\.artipreset$/i, '').replace(/\.artipreset$/i, '');
        return removePlaceWhy({ title }, /^removing /.test(String(rec.lastResult)) ? 'removing' : 'partlyremoved');
      }
      return null;
    };
    const strOrNull = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
    const appRow = ({ id, manifest: m } = {}) => {
      if (!SOUND_ID_RE.test(String(id || ''))) return null;
      return {
        id, source: 'app', fileName: null, part: partOrBass(m?.part), title: String(m?.title || id.split('_')[0]).slice(0, 40),
        stem: String(m?.stem || id.split('_')[0]).slice(0, 40),
        // B3, A10: the load and listing marks (soundstore UPDATE_KEYS).
        failedAt: strOrNull(m?.failedAt, 40), failedWhy: Object.hasOwn(FAILED_WHY_TEXT, m?.failedWhy ?? '') ? m.failedWhy : null,
        unclearAt: strOrNull(m?.unclearAt, 40), lastBassAt: strOrNull(m?.lastBassAt, 40),
        awayCheckedAt: strOrNull(m?.awayCheckedAt, 40), foundAt: strOrNull(m?.foundAt, 40),
        // P4b2a (plan 2.2): a remove of this app deleted every file (removedAt); a remove ran on it (removeStartedAt).
        removedAt: strOrNull(m?.removedAt, 40), removeStartedAt: strOrNull(m?.removeStartedAt, 40),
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
      const rows = [...app.map(appRow).filter(Boolean), ...connectRows].map(r => withState(r, namesNow(), done));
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
        // P4b2a (plan 2.2): the bytes a remove left (or files that differ after it) stay as recorded, never reset to totalBytes.
        if ((r.stateKey === 'removing' || r.stateKey === 'partlyremoved' || r.removed) && Object.hasOwn(readLedger(), r.id)) continue;
        if (countedOnOrba(r)) ledgerSet(r.id, r.totalBytes);
        else if (foundGone(r)) ledgerDrop(r.id);
      }
      noteLeftoverUnclear();
      checkStartUndecided();
      if (!listError) afterListRemove(rows);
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
     * B3: lastBassAt, the last time the app knew a sound to be its part's sound: on every change of the polled
     * name of that part to or from it (also one made on the Orba's own buttons), and on the first read after a connect.
     */
    const noteLastBass = (names, part = 'bass', at = iso()) => {
      for (const r of A().mySounds) {
        if (partOf(r) !== partOrBass(part)) continue;
        if (!names.some(n => n && isBassRow(r, n))) continue;
        recordFor(r, { lastBassAt: at }).catch(e => log(`last bass: ${e?.message || e}`));
      }
    };
    // Row states follow the Orba's names of the three parts ("Your Bass sound now"); so does an undecided load.
    const namesKey = st => Object.values(OWN_PARTS).map(o => st?.[o.nameKey] ?? '').join('\n');
    let lastNames = namesKey(null);
    // B3: per part, the polled name lastBassAt last saw, and on which connection.
    const polledNames = {};
    store.subscribe(s => {
      if (noControlReason != null && s.device?.mode === 'control') noControlReason = null;
      const bn = s.device?.state?.bassName ?? null;
      // P4b2a (plan 2.4): the Bass polled while ready (the Bass before an away), the Bass after a back, and a change after it.
      if (s.device?.status === 'ready' && bn) polled = { name: bn, conn: connId, layout: currentLayout() };
      captureBack();
      if (s.device?.status === 'ready') checkBassSame(bn);
      if (s.device?.status === 'ready' && listLoaded) {
        for (const part of Object.keys(OWN_PARTS)) {
          const n = nameNow(s.device.state, part) ?? null;
          const pv = polledNames[part] || { name: null, seq: -1 };
          if (!n || (n === pv.name && goneSeq === pv.seq)) continue;
          // To the new name, and (on the same connection) from the one before.
          noteLastBass(goneSeq === pv.seq ? [n, pv.name] : [n], part);
          polledNames[part] = { name: n, seq: goneSeq };
        }
      }
      const nk = namesKey(s.device?.state);
      if (nk !== lastNames) {
        lastNames = nk;
        const rows = A().mySounds;
        const next = rows.map(r => withState(r, s.device?.state || {}));
        if (next.some((r, i) => r.state !== rows[i].state)) setA({ mySounds: next });
      }
      settleDecision();
      checkStartUndecided();
      clearMismatch(s);
    }, ['device']);
    /**
     * DESIGN D4: a Lead or Chord sound marked 'mismatch' (the Orba named another sound right after its load) that the
     * Orba later names as its part's sound, while ready, in control and with no job running, did load: its row's mark
     * goes (as drumkit.js does for kits). Its part's first-time check is not passed by this: only "Yes, I hear it" does.
     * The marks that say nothing is known (noAnswer, error, notHeard) stay. Bass rows keep their marks, as before.
     */
    const clearing = new Set();
    function clearMismatch(s) {
      if (s.device?.status !== 'ready' || s.device?.mode !== 'control' || jobBusy(s)) return;
      for (const r of A().mySounds) {
        if (r.source !== 'app' || partOf(r) === 'bass' || r.failedWhy !== 'mismatch' || !r.failedAt || clearing.has(r.id) || !isBassRow(r, s.device.state || {})) continue;
        clearing.add(r.id);
        log(`${r.title}: the Orba names it as its ${wordOf(partOf(r))} sound now; its failed mark goes`);
        update(r.id, { failedAt: null, failedWhy: null }).then(() => refreshList()).catch(e => log(`record: ${e?.message || e}`)).finally(() => clearing.delete(r.id));
      }
    }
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
      if (jobBusy(s) || s.addSound?.latchStopped || transfer.stopped || s.device?.status !== 'ready') return;
      // The name of the last load's part (Bass when there is none). Every part's name is seen whenever the rule
      // can act, so a later load of another part never takes that part's name from before it as a new one.
      const ll = s.addSound?.lastLoad, part = partOf(ll), st = s.device?.state || {};
      const bn = nameNow(st, part) || '';
      const act = !!bn && (bn !== ruleNames[part] || bassFresh);
      for (const p of Object.keys(OWN_PARTS)) { const n = nameNow(st, p); if (n) ruleNames[p] = n; }
      if (!act) return;
      bassFresh = false;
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
      // P4b2a (plan 2.7; the checkers' N4): a Connect file may have changed under its name: its remove plan is read again.
      for (const id of [...removePlans.keys()]) if (id.startsWith('connect:')) removePlans.delete(id);
      for (const id of [...planReading.keys()]) if (id.startsWith('connect:')) planReading.set(id, 'again');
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
        part: partOf(row), presetName: r.presetName, presetBytes: toU8(r.presetBytes),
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
        // The part is chosen next (the PART screen): any part's notes are taken here (F#0 to F6); an.parts says which fit.
        an = analyzeSource(dec.mono.length > head ? dec.mono.subarray(0, head) : dec.mono, { part: null });
      } catch (e) {
        if (my !== draftSeq) return;
        log(`read the chosen file: ${e?.message || e}`);   // no file name: the log goes into problem reports
        const m = e?.message || '';
        return m === TOO_LONG ? refuse(m, 'tooLong') : refuse(/could not be read/.test(m) ? m : 'This file could not be read as audio.', 'notAudio');
      }
      if (my !== draftSeq) return;
      analysis = an;
      const problems = Array.isArray(an.problems) ? an.problems.map(String) : [];
      // The part is not chosen yet: a name in use for any part is not offered.
      const nm = pickDefaultName(fileName, n => Object.keys(OWN_PARTS).some(p => !!takenBy(n, p)));
      const parts = Array.isArray(an.parts) ? Object.keys(OWN_PARTS).filter(p => an.parts.includes(p)) : [];
      setDraft({
        phase: problems.length ? 'error' : 'ready',
        source: { name: fileName, size: u8.length, seconds: dec.seconds, channels: dec.channels },
        analysis: { noteName: an.noteName || '', f0: an.f0 ?? null, rootNote: an.rootNote ?? null, count: an.count ?? null, parts, seconds: an.seconds ?? null, cappedFrom: an.cappedFrom ?? null, problems },
        // Each new file asks its part again (the PART screen).
        part: null, shift: 0, name: nm, nameStem: cleanStem(nm), error: problems.length ? problems.join(' ') : null, errorKind: problems.length ? 'sound' : null,
      });
      if (problems.length) ui.status(problems[0], 'warn');
      else ui.status(`${fileName}: ${(an.seconds ?? dec.seconds).toFixed(1)} s. The note is ${noteText(an)}. Choose which part it is for.`);
    }

    /**
     * The PART screen's choice (addsound.partPick): the draft becomes a sound of that part. Only a part whose window
     * holds the note the draft claims now (draftParts); the name and the note stay as they are.
     */
    function partPick({ part } = {}) {
      const d = A().draft;
      if (d.phase !== 'ready') throw own('Choose a sound first.');
      if (typeof part !== 'string' || !Object.hasOwn(OWN_PARTS, part)) throw own('Choose Bass, Lead or Chord.');
      if (!draftParts(d).includes(part)) throw own(`This note is outside the notes this app can make ${wordOf(part)} sounds from (${rangeText(part)}). Choose another part.`);
      if (d.part !== part) setDraft({ part });
      ui.status(`${d.nameStem || 'The new sound'} will be a ${wordOf(part)} sound.`);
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
      const part = partOf(d);
      const t = takenBy(stem, part);
      if (t) ui.status(`There is already a sound called ${t.name}. Pick another name.`, 'warn');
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
    async function confirmHere({ title, lines: ls = null, body = null, confirmLabel, cancelLabel = 'Not now', danger = true, safety = false }) {
      for (;;) {
        // safety: a send, load or remove. Not asked yet in this app run (or since an unplug): the four things as one line.
        const ask = safety && !ticked;
        const texts = [...(ls ? ls.filter(Boolean) : [String(body ?? '')]), ...(ask ? [SAFETY_LINE] : [])];
        const back = typeof document !== 'undefined' ? document.activeElement : null;
        openConfirm = { title, text: `${title}${/[.?!]$/.test(title) ? '' : '.'} ${texts.join(' ')}` };
        let ok = false;
        try { ok = await ui.confirm({ title, body: ls || ask ? lines(texts) : body, confirmLabel, cancelLabel, ...(danger ? {} : { danger: false }) }); } finally { openConfirm = null; }
        try { if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true }); } catch { /* gone */ }
        if (!ok) return false;
        if (ask) { ticked = true; bump(); return true; }
        // An unplug while it was open asks the four things again: the same question, now with them.
        if (!safety || ticked) return true;
      }
    }
    const soundOf = b => ({ part: partOf(b), presetName: b.presetName, presetBytes: b.presetBytes, samples: b.samples, title: b.title });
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
      // The part the sound is made for: its list on the Orba and the words of the next step.
      const part = partOf(sound), useNext = `Next: use it as your ${wordOf(part)} sound.`;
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
        // stopped: Stop was pressed while the last step ran: the sound is on, and nothing goes on after it (no load).
        out = { ok: true, res, err: null, stopped: !!A().job.stopRequested };
        // F: the sound is on the Orba: its bytes count toward the 200 MB from now on, Recycle Bin or not.
        ledgerSet(id, plan.totalBytes);
        if (source === 'app') await update(id, { installedAt: iso(), lastResult: 'on the Orba' });
        else if (fileName) { connectOnOrba.add(fileName); writeConnectRecord(fileName, { checkedAt: iso(), awayCheckedAt: null }); }
        editOrbaFiles('add', plan.preset.name, part);
        noteRate(res, resume);
        if (!controlBack(res)) noteNoControl();
        const text = `${title} is on your Orba. Every file was checked. Nothing is loaded yet.`;
        setJob({ progress: doneProgress(text) });
        ui.status(doneStatus && !out.stopped ? doneStatus : `${text} ${useNext}`);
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
          if (lr === 'on the Orba') editOrbaFiles('add', plan.preset.name, part);
          const cancel = e?.kind === 'cancel';
          if (lr === 'on the Orba' && cancel && !transfer.stopped) {
            const text = `${title} is on your Orba. Every file was checked. Nothing is loaded yet.`;
            // A Stop the user asked for: the sound is on, and nothing goes on after it (no load).
            out = { ok: true, res: null, err: null, stopped: true };
            if (!controlBack(null)) noteNoControl();
            setJob({ progress: doneProgress(text) });
            ui.status(`${text} ${useNext}`);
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
        // A Stop pressed after the last file was checked, while the rows were still being written (the job still
        // says sending): the sound is on, and nothing goes on after it (no load).
        if (out.ok && !out.stopped && A().job.stopRequested) {
          out.stopped = true;
          ui.status(`${title} is on your Orba. Every file was checked. Nothing is loaded yet. ${useNext}`);
        }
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
        built = buildSound(analysis, { part: partOf(d), name: d.nameStem, f0: claimedF0(analysis.f0, d.shift) });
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
      // Simple screens (2026-12-07): one press puts a new sound on the Orba and uses it as the Bass; one confirm asks both.
      // DESIGN D2: the first sound of a part from this app is only sent; it loads in its own step (FIRST), with its own warning.
      const part = partOf(built), first = firstFor(part);
      const w = first ? sendOnlyWording(built.title, plan, { part, bytesPerMs: savedRate() }) : putAndUseWording(built.title, plan, s0, part);
      const ok = await confirmHere({ ...w, cancelLabel: 'Not now', safety: true });
      if (!ok) { ui.status('Cancelled. Nothing was sent to the Orba.'); return false; }
      const s1 = store.get();
      const why2 = sendBlocker(s1, env(s1));
      if (why2) { ui.status(why2, 'warn'); return false; }
      const presetUuid = built.presetName.slice(built.stem.length + 1).replace(/\.artipreset$/, '');
      const id = `${built.stem}_${presetUuid}`;
      if (!SOUND_ID_RE.test(id)) throw own('The new sound got a name this app cannot store.');
      const src = s1.addSound.draft.source || {};
      const job = { id, title: built.title, sound: soundOf(built), plan, save: saveBuilt(built, id, { name: src.name || '', seconds: Number(src.seconds) || 0 }) };
      if (first) await runInstall(job);
      else await installThenUse(job);
      return true;
    }
    /**
     * The one question of a send that goes on to load the sound as the Bass: a new sound, or a sound of this app that
     * is on this PC only (Send {t} to my Orba…). The load's own warning lines follow the send's line.
     */
    function putAndUseWording(title, plan, s, part = 'bass') {
      const n = plan.wavs.length, w = wordOf(part);
      const lw = loadWording({ title }, { backText: goBackFor(nameNow(s.device?.state, part) || '', part).text, count: n, countLoaded: countLoaded(expectedVersion(), n, part), part });
      return {
        title: `Put ${title} on your Orba and use it as your ${w}?`,
        lines: [
          `This sends ${filesText(plan)} to the Orba and reads every file back to check it (about ${plural(minutesFor(plan.totalBytes, savedRate()), 'minute')}). Then it loads ${title} as your ${w} sound.`,
          ...lw.lines.slice(1),
        ],
        confirmLabel: 'Put it on and use it',
      };
    }
    /**
     * runInstall, then the load as the Bass (useAfterSend) when every file is on the Orba and no Stop was pressed.
     * loadNext is set before the send's job goes idle, so the screen goes from sending to loading with nothing between.
     */
    async function installThenUse(o) {
      const out = await runInstall({ ...o, doneStatus: `${o.title} is on your Orba. Every file was checked. Now it loads as your ${wordOf(partOf(o.sound))} sound.`,
        onDone: r => { if (r?.ok && !r.stopped) setA({ loadNext: o.id }); } });
      if (out?.ok && !out.stopped) { try { await useAfterSend(o.id); } finally { setA({ loadNext: null }); } }
      return out;
    }
    /**
     * The send's confirm asked both: the new sound goes on to load as the Bass, with no second question. loadNext
     * is busy for every other press meanwhile (jobBusy, and the library's and Undo's idle test), so this load's own
     * gates are asked without it. They are asked again after the PC copy is read, with the state as it is then, like
     * load() asks them again after its confirm.
     */
    async function useAfterSend(id) {
      const gate = (st, row) => (row ? loadBlocker({ ...st, addSound: { ...st.addSound, loadNext: null } }, env(st), row) : 'It is not in My sounds.');
      const notLoaded = why => { ui.status(`${rowById(id)?.title || 'The sound'} is on your Orba, but it was not loaded: ${why}`, 'warn'); return false; };
      const row0 = rowById(id), why0 = gate(store.get(), row0);
      if (why0) return notLoaded(why0);
      let sound, plan;
      try { sound = await readRowSound(row0); plan = transfer.planSound(sound); } catch (e) {
        log(`load read ${row0.id}: ${logSafe(e)}`);
        showErrorFor('load', row0, { text: 'The copy of this sound on this PC could not be read. Nothing was loaded.', next: 'Make the sound again from its sound file.' });
        return false;
      }
      const s = store.get(), row = rowById(id), why = gate(s, row);
      if (why) return notLoaded(why);
      const part = partOf(row), before = nameNow(s.device?.state, part) || '';
      await runLoad({ row, sound, plan, mode: 'user', before, back: goBackFor(before, part) });
      return true;
    }
    /** C5, 5.6: the two over-limit texts (send and finish): the count holds every sound of the user's on the Orba. */
    const overLimitText = used => `This sound would take your sounds on your Orba over 200 MB (they use ${mbOrZero(used)} now). Nothing was sent.`;
    const saveBuilt = (built, id, source) => () => host.sounds.save({
      id, presetBytes: built.presetBytes, poolFolder: built.poolFolder,
      samples: [...built.samples].map(([name, bytes]) => ({ name, bytes })),
      manifest: {
        title: built.title, stem: built.stem, part: partOf(built), f0: built.f0, T0: built.T0, count: built.count, noteName: built.noteName,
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
      // A sound of this app on this PC only (never sent, or removed): Send {t} to my Orba… puts it on and uses it as the
      // Bass, like a new sound (one question). Finish sending and a Connect sound's send load nothing (sendUsesIt).
      // DESIGN D2: nor does the send of a sound whose part's first sound from this app is still to be heard (FIRST loads it).
      const first = row.source === 'app' && firstFor(partOf(row));
      const useAfter = sendUsesIt(row, { first });
      // A Connect sound's check writes any file that is missing: the confirm says so.
      const w = useAfter ? putAndUseWording(row.title, plan, s0, partOf(row))
        : first && sendUsesIt(row) ? sendOnlyWording(row.title, plan, { part: partOf(row), bytesPerMs: savedRate() }) : resumeWording(row, plan, savedRate());
      const ok = await confirmHere({ title: w.title, lines: w.lines, confirmLabel: w.confirmLabel, cancelLabel: 'Not now', safety: true });
      if (!ok) { ui.status('Cancelled. Nothing was sent to the Orba.'); return false; }
      const s1 = store.get();
      const why2 = resumeBlocker(s1, env(s1), rowById(row.id)) || over()?.text || null;
      if (why2) { ui.status(why2, 'warn'); return false; }
      const job = { id: row.id, title: row.title, sound, plan, resume: true, source: row.source, fileName: row.fileName };
      if (useAfter) await installThenUse(job);
      else await runInstall(job);
      return true;
    }

    /**
     * The way back to the sound of the part before a load (J): by evidence, never by name alone. The name must
     * name one file only, across My sounds of that part and the library sounds of that part (a Connect sound is
     * listed in both: one file). A sound of this app counts only if this app loaded it (loadedAt); a Connect
     * sound only when it is on the Orba or the Bass; else a library sound the Orba has. Otherwise none (kind
     * null): the screen then offers the stock sound of the part.
     */
    const goBackFor = (before, part = 'bass') => {
      const p = partOrBass(part);
      const k = norm(before);
      if (!k) return goBackLine(before, { part: p });
      const files = new Map();
      for (const r of A().mySounds) {
        if (norm(r.title) !== k || partOf(r) !== p) continue;
        const f = r.source === 'connect' ? r.fileName : `${r.id}.artipreset`;
        files.set(f, { ...files.get(f), row: r });
      }
      for (const [ref, e] of libraryOf(p).files) if (e.keys.has(k)) files.set(ref, { ...files.get(ref), lib: e });
      if (files.size !== 1) return goBackLine(before, { part: p });   // not known, or namesakes: no way back by name
      const [[ref1, { row = null, lib = null }]] = [...files.entries()];
      // The final review's PUTBACK-LIBRARY-WAYBACK: a sound in a remove form is no way back, by My sounds or by the library.
      if ((row && removePlaceWhy(row, placeOf(row, store.get()))) || removeFormWhyOfFile(ref1) || (lib && removeFormWhyOfFile(lib.ref))) return goBackLine(before, { part: p });
      const evidence = !!row && (row.source === 'app' ? !!row.loadedAt : row.stateKey === 'onorba' || row.stateKey === 'bass');
      if (evidence) return goBackLine(before, { mine: [{ name: row.title, ref: row.id }], part: p });
      if (lib?.canLoad) return goBackLine(before, { library: [{ name: before, ref: lib.ref }], part: p });
      return goBackLine(before, { part: p });
    };
    /**
     * DESIGN D3: the first load of a part's sound from this app needs a way back: the part's sound now, to put back by
     * name (goBackFor), or the stock sound of the part on the Orba's last list ("Use the stock Lead now"). -> null, or
     * why not: FIRST's Main keeps its place with it. Asked when FIRST is built (loadBlocker) and again after its confirm.
     */
    function firstWayWhy(part, s = store.get()) {
      const p = partOrBass(part);
      if (!firstFor(p)) return null;
      return firstBackKind(p, s) ? null : firstWayText(p);
    }
    /** The stock sound of the part is on the Orba's last list (the way back "Use the stock Lead now"). */
    const stockListed = p => {
      const stockFile = OWN_PARTS[partOrBass(p)].stockFile.toLowerCase();
      return (validOrbaFiles()?.parts?.[partOrBass(p)] || []).some(f => f.toLowerCase() === stockFile);
    };
    /**
     * The way back a load of the part has now (FIRST's result line, its confirm: F2): 'mine' or 'library' (the part's
     * sound now, put back by name), 'stock' (only the stock sound of the part on the Orba's last list), or null (none).
     */
    function firstBackKind(part, s = store.get()) {
      const p = partOrBass(part);
      return goBackFor(nameNow(s.device?.state, p) || '', p).kind || (stockListed(p) ? 'stock' : null);
    }

    /**
     * One load through the transfer (loadAfterVerify) with the job, busy and keep-awake around it.
     * mode 'user' (a new decision: keep it or put the old Bass back) or 'putBack' (ends the decision).
     * The load's record (B3, loadRecord) is written for the row whatever the mode. -> { ok, res, err, assignSent, controlBack }
     */
    async function runLoad({ row, sound, plan, mode = 'user', before = '', back = { kind: null, ref: null }, doneText = null, doneStatus = null, onLoaded = null }) {
      voidProofs('a load starts');   // P4b2a (plan 2.4): an assign may go out, so no earlier restart proof counts
      const title = row.title;
      // The part the sound loads as: its words, its first-of-size key, and the load record (Bass records carry no part).
      const part = partOf(row), word = wordOf(part), partField = part === 'bass' ? {} : { part };
      // DESIGN D2: the first load of a Lead or Chord sound of this app. After a clean load the user says if they hear it
      // (HEARD: first, heard); a first load that did not work marks its part (FIRST names it next time).
      const first = mode === 'user' && row.source === 'app' && firstFor(part);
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
        const rec = loadRecord({ ok: !err, assignSent, nameMatches: res?.nameMatches ?? d.nameMatches, bassAfter: d.bassAfter ?? null,
          answeredAfter: d.answeredAfter, noAnswer, unplugged, isConnect: row.source === 'connect', at: iso() });
        await recordFor(row, rec).catch(e => log(`record: ${e?.message || e}`));
        // DESIGN D2.4: the first load of the part's sound went out and did not end clean: its part is marked (no HEARD).
        if (first && err && assignSent) {
          markFirst(part, { failedAt: rec.failedAt || rec.unclearAt || iso(), title, presetName: plan.preset.name,
            failedWhy: rec.failedWhy || (unplugged ? 'gone' : noAnswer || d.answeredAfter === false ? 'noAnswer' : 'error') });
        }
        if (err?.kind === 'version') noteOrbaChanged();
        // The journal and loaded-file record follow the load through onAssignSent, while the port is
        // still held. Only if the transfer did not report it, it is noted here (late, but not lost).
        if (assignSent && assignNoted !== plan.preset.name) {
          log('the transfer did not report the load; noting it now');
          try { noteLoaded(part, { presetName: plan.preset.name }); } catch (e) { log(`noteSoundLoaded: ${e?.message || e}`); }
        }
        // The decision record of this load goes next, also before the job shows idle: the first screen
        // after the job is then this load's (DECIDE, DONEBACK), never the last load's for a moment
        // (DONEKEPT "X is your Bass sound", while Keep was not even offered yet).
        const prevLl = A().lastLoad;
        if (!err) {
          if (mode === 'user') {
            setA({ lastLoad: { id: row.id, title, ...partField, ...(first ? { first: true, heard: null } : {}), bassBefore: before || res?.bassBefore || '', backKind: back.kind, backRef: back.ref, decision: null, at: Date.now() } });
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
          setA({ lastLoad: { ...prevLl, backRefused: [pe0.text, `Use the stock ${word} now.`].join(' ') } });
        } else if (assignSent && mode === 'user') {
          // The assign went out but the answer was not clear: the new sound may be the Bass now (undecided).
          // The first sound of a part keeps that it is one, with an answer that is not Yes: no HEARD, and never kept.
          setA({ lastLoad: { id: row.id, title, ...partField, ...(first ? { first: true, heard: 'unclear' } : {}), bassBefore: before, backKind: back.kind, backRef: back.ref, decision: null, at: Date.now(), unclear: true } });
        }
        setBusy(null);
        keepAwake(false);
        setJob({ phase: 'idle' });
        syncLatch();
      }
      const cb = !err && controlBack(res);
      if (!err && !cb) noteNoControl();
      if (!err) {
        noteLoadedCount(res?.contentVersion || expectedVersion(), plan.wavs.length, part);
        const text = doneText || (mode === 'putBack' ? `${title} is your ${word} sound again.` : `${title} is your ${word} sound now.`);
        // doneStatus may be a function: null from it means the caller says what happened (no done text, no ok sound).
        const ds = typeof doneStatus === 'function' ? doneStatus() : doneStatus;
        if (!(typeof doneStatus === 'function' && ds == null)) {
          setJob({ progress: doneProgress(text) });
          if (mode === 'user') {
            ui.status(ds || (first ? `${text} Play the ${word} pads, then say if you hear ${title}.`
              : `${text} Try it. Then keep it, or ${back.kind ? `press Put ${before} back` : `pick another ${word} sound on the Sounds screen`}.`));
          } else ui.status(ds || text);
          ctx.engines.earcons?.play?.('ok');
        }
      } else {
        const pe = plainError(err);
        // Files of the sound are missing on the Orba (nothing was loaded): the row says so, and its
        // own button finishes it (Finish sending, or Send <title> to my Orba for a Connect sound).
        if (!assignSent && NOT_COMPLETE_RE.test(err?.message || '')) {
          const cur = rowById(row.id) || row;
          // P4b2a (the checkers' PUTBACK-HALF-REMOVED, defence in depth): a row in a remove form keeps it (no load starts
          // on one); its next step is List what is left or Finish removing, never Finish sending.
          if (isRemoveForm(cur.lastResult)) pe.next = removePlaceWhy(cur, placeOf(cur, store.get())) || `Press List what is left of ${cur.title}… first.`;
          else {
            // A sound that did not work keeps that mark, whatever a later run finds.
            if (row.source === 'app') { if (!loadFailed(row)) await update(row.id, { lastResult: 'incomplete' }); }
            else if (row.fileName) connectOnOrba.delete(row.fileName);
            pe.next = `Press ${finishName(row.title, row.source)} first.`;
          }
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
      const part = partOf(row);
      const before = nameNow(s0.device?.state, part) || '';
      const back = goBackFor(before, part);
      const n = plan.wavs.length;
      // DESIGN D2: the first sound of a part from this app has its own question (also for Try again). Its way back was
      // asked by the blocker above (firstWayWhy), and is asked again after the confirm.
      const w = row.source === 'app' && firstFor(part) ? firstLoadWording(row, { backText: back.text, backKind: back.kind || (stockListed(part) ? 'stock' : null), before, part })
        : loadWording(row, { backText: back.text, count: n, countLoaded: countLoaded(expectedVersion(), n, part), part });
      const ok = await confirmHere({ title: w.title, lines: again ? [tryAgainLine(row.title), ...w.lines] : w.lines, confirmLabel: w.confirmLabel, cancelLabel: 'Not now', safety: true });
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
      const part = partOf(ll), word = wordOf(part);
      // J: the Orba named its sound of the part before, but no single sound of that name is known to be it (a
      // namesake of this app never loaded here, or two sounds of that name): never "no earlier Bass".
      if (undecided(ll) && ll.bassBefore && !ll.backKind) return `This app cannot tell which ${ll.bassBefore} was your ${word}. Use the stock ${word} now.`;
      if (!undecided(ll) || !ll.backKind || !ll.bassBefore) return `There is no earlier ${word} sound to put back.`;
      if (norm(nameNow(s.device?.state, part)) !== norm(ll.title)) return `${ll.title} is not your ${word} sound now.`;
      const w = wayBackPreflight(s, e);
      if (w) return w;
      if (ll.backKind === 'mine') {
        // B2: refused inside its session already (files differ, the PC copy unreadable, no answer before
        // the assign), or the session would refuse it (the `orba` item: not listed, or changed).
        if (ll.backRefused) return ll.backRefused;
        if (!orbaItem().ok) return ORBA_WHY;
        const row = rowById(ll.backRef);
        if (!row) return `${ll.bassBefore} is not in My sounds here any more. Use the stock ${word} instead.`;
        // P4b2a (plan 2.8 SAFETY 10; the checkers' PUTBACK-HALF-REMOVED): a way back whose files are half gone (Removing
        // stopped, Partly removed, also a row the last listing did not show) is never loaded: List what is left or Finish
        // removing first. The place is the record's (placeOf), as every other blocker reads it.
        const place = placeOf(row, s);
        const rw = removePlaceWhy(row, place);
        if (rw) return rw;
        if (['pc', 'connect', 'stopped', 'partial', 'failed', 'failedbass'].includes(place)) return `${row.title} cannot be loaded from here. Use the stock ${word} instead.`;
        // J: a sound of this app is "played before" only if this app loaded it on this Orba (loadedAt);
        // a namesake that was never loaded is not the way back.
        if (row.source === 'app' && !row.loadedAt) return `This app cannot tell which ${ll.bassBefore} was your ${word}. Use the stock ${word} now.`;
        return loadBatteryWhy(s, part);
      }
      // The library way back (the final review's PUTBACK-LIBRARY-WAYBACK): a file that is a sound in a remove form, also one
      // stored before a restart, is never loaded.
      const rwl = removeFormWhyOfFile(ll.backRef, s);
      if (rwl) return rwl;
      return null;
    }
    async function putBack() {
      const ll = A().lastLoad;
      const why = putBackBlocker(store.get());
      if (why) throw own(why);
      const t = ll.bassBefore;
      const part = partOf(ll), w = wordOf(part);
      if (ll.backKind === 'mine') {
        const row = rowById(ll.backRef);
        let sound, plan;
        try { sound = await readRowSound(row); plan = transfer.planSound(sound); } catch (e) {
          log(`put back read ${row.id}: ${logSafe(e)}`);
          // B2: the stock sound of the part is the way back now (putBackBlocker says so for this load).
          const cur = A().lastLoad;
          if (cur && cur.at === ll.at && undecided(cur)) setA({ lastLoad: { ...cur, backRefused: `The copy of ${t} on this PC could not be read. Use the stock ${w} now.` } });
          // The way back's own row (a load of it would have run): DECIDE matches it by ll.backRef (F6).
          showErrorFor('load', row, { text: `The copy of ${t} on this PC could not be read. Nothing was loaded.`, next: `Use the stock ${w} instead.` });
          return false;
        }
        const ok = await confirmHere({
          title: `Put ${t} back as your ${w} sound?`,
          lines: [`This loads ${t} again. Your Orba has played it before.`, 'First every file on the Orba is checked against the copy on this PC. Do not unplug the Orba while it loads.'],
          confirmLabel: `Put ${t} back`,
        });
        if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
        const why2 = putBackBlocker(store.get());
        if (why2) { ui.status(why2, 'warn'); return false; }
        await runLoad({ row, sound, plan, mode: 'putBack' });
        return true;
      }
      const ok = await confirmHere({ title: `Put ${t} back as your ${w} sound?`, lines: [`This loads ${t} from your library.`], confirmLabel: `Put ${t} back` });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const why2 = putBackBlocker(store.get());
      if (why2) { ui.status(why2, 'warn'); return false; }
      const done = await actions.run('sound.load', { part, fileName: ll.backRef }, { source: 'click' });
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
      const plays = () => norm(nameNow(store.get().device?.state, partOf(ll))) === norm(ll.title);
      if (plays()) await new Promise(r => setTimeout(r, 80));
      const now = A().lastLoad;
      if (!now || now.at !== ll.at || !undecided(now)) return;   // decided meanwhile (settleDecision)
      if (!plays()) { decide('putBack'); return; }
      ui.status(`The Orba still reports ${ll.title} as its ${wordOf(partOf(ll))} sound. ${what} did not work. Try again, or keep ${ll.title}.`, 'error');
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
      if (!ll || ll.decision != null || !ll.title) return `There is no new ${wordOf(partOf(ll))} sound to keep.`;
      if (norm(nameNow(s.device?.state, partOf(ll))) !== norm(ll.title)) return `${ll.title} is not your ${wordOf(partOf(ll))} sound now.`;
      // A3: a load that did not work is never kept (DECIDE hides Keep and says this).
      const r = ll.id ? (s.addSound?.mySounds || []).find(x => x.id === ll.id) : null;
      if (r && ['failed', 'failedbass'].includes(r.stateKey)) return KEEP_FAILED_TEXT;
      // HEARD: the first sound of a part is kept only after the user answered Yes, I hear it (also after a restart).
      if (ll.first === true && ll.heard !== 'yes') {
        if (ll.heard == null) return `First say if you hear ${ll.title}.`;
        if (ll.heard === 'gone') return `${firstGoneText(ll.title)} ${backFirstText(s, ll)}`;
        return firstNoKeepText(ll.title);
      }
      return null;
    }
    /** The way back on screen, as "do it first" (the Orba went away while HEARD waited). */
    function backFirstText(s, ll) {
      const w = wordOf(partOf(ll));
      if (wayNow(s) === 'stock') return `Use the stock ${w} first.`;
      return ll.bassBefore && ll.backKind ? `Put ${ll.bassBefore} back first.` : `Pick another ${w} sound on the Sounds screen first.`;
    }
    const keepWait = ll => inBurst() || Date.now() - (Number(ll?.at) || 0) < KEEP_WAIT_MS;
    async function keep() {
      const why = keepBlocker(store.get());
      if (why) throw own(why);
      const ll = A().lastLoad;
      if (keepWait(ll)) { ui.status(KEEP_WAIT_TEXT, 'warn'); return false; }
      const t = ll.title, w = wordOf(partOf(ll));
      const ok = await confirmHere({
        title: `Keep ${t} as your ${w} sound?`,
        lines: [`If you switch the Orba off with ${t} as the ${w}, it starts with ${t} next time. A sound made by this app has not been through that on your Orba yet.`],
        confirmLabel: `Keep ${t}`,
      });
      if (!ok) { ui.status('Cancelled. Nothing changed.'); return false; }
      const why2 = keepBlocker(store.get());
      if (why2) { ui.status(why2, 'warn'); return false; }
      if (SOUND_ID_RE.test(String(ll.id || ''))) await update(ll.id, { keptAt: iso() });
      decide('kept');
      ui.status(`${t} stays your ${w} sound.`);
      await refreshList().catch(() => {});
      return true;
    }

    // ---- HEARD (DESIGN D2): "Do you hear {t} on the Lead?" after the first load of a part's sound from this app ----
    /** Why the answer cannot be given now, or null. */
    function heardBlocker(s) {
      if (jobBusy(s)) return BUSY_TEXT;
      const ll = s.addSound?.lastLoad;
      if (!undecided(ll) || ll.first !== true || ll.heard != null) return 'There is no new sound to answer about.';
      if (norm(nameNow(s.device?.state, partOf(ll))) !== norm(ll.title)) return `${ll.title} is not your ${wordOf(partOf(ll))} sound now.`;
      // Its row is marked as not working (heardPending): DECIDE, never the question.
      if (!heardPending(s)) return KEEP_FAILED_TEXT;
      return null;
    }
    /**
     * "Yes, I hear it" (not in the first 3 s, nor in a click burst, as Keep): the first-time step of the part has passed.
     * A real Orba stores it; on the simulated Orba it is kept for this app run only (markFirst). Then DECIDE: keep it,
     * or put the old sound back, which now only means "do I like it".
     */
    async function heardYes() {
      const why = heardBlocker(store.get());
      if (why) throw own(why);
      const ll = A().lastLoad;
      if (keepWait(ll)) { ui.status(HEARD_WAIT_TEXT, 'warn'); return false; }
      setA({ lastLoad: { ...ll, heard: 'yes' } });
      markFirst(partOf(ll), { passedAt: iso(), failedAt: null, failedWhy: null, title: ll.title, presetName: presetOfId(ll.id) });
      syncPending();
      ui.status(`You hear ${ll.title}. Now keep it, or put your old ${wordOf(partOf(ll))} back.`);
      return true;
    }
    /**
     * "No. Put {before} back…": the sound did not work (its row: notHeard) and neither did the first load of its part.
     * Then the way back on screen, each with its own confirm (putBack or stockNow). Cancelled: DECIDE stays, with Keep
     * hidden (the row is marked) and the way back offered.
     */
    async function heardNo() {
      const why = heardBlocker(store.get());
      if (why) throw own(why);
      const ll = A().lastLoad, at = iso();
      // The marks first, so the screen after the answer is DECIDE with Keep hidden from the start.
      markFirst(partOf(ll), { failedAt: at, failedWhy: 'notHeard', title: ll.title, presetName: presetOfId(ll.id) });
      const row = rowById(ll.id);
      if (row) await recordFor(row, { failedAt: at, failedWhy: 'notHeard' }).catch(e => log(`record: ${e?.message || e}`));
      await refreshList().catch(() => {});
      const cur = A().lastLoad;
      if (cur && cur.at === ll.at && cur.id === ll.id) setA({ lastLoad: { ...cur, heard: 'no' } });
      syncPending();
      const s = store.get();
      if (!putBackBlocker(s)) return putBack();
      if (!stockNowBlocker(s)) return stockNow();
      ui.status(`${ll.title} did not work. ${putBackBlocker(s)}`, 'warn');
      return false;
    }
    /**
     * DESIGN D2.9: the Orba went away while HEARD waited: that first load of the part did not pass (no pass without Yes).
     * Keep is refused for it from now on (keepBlocker). Its row gets the unclear mark, and the part's record names this
     * sound, so a restart never asks HEARD again as if the load were clean, and never offers Keep (checkStartUndecided).
     */
    function noteHeardGone() {
      const ll = A()?.lastLoad;
      if (!undecided(ll) || ll.first !== true || ll.heard != null) return;
      const at = iso();
      setA({ lastLoad: { ...ll, heard: 'gone' } });
      markFirst(partOf(ll), { failedAt: at, failedWhy: 'gone', title: ll.title, presetName: presetOfId(ll.id) });
      const row = rowById(ll.id);
      if (row) recordFor(row, { unclearAt: at }).then(() => refreshList()).catch(e => log(`record: ${e?.message || e}`));
      syncPending();
    }

    /**
     * P2 check A: a sound of the user's that did not work and is its part's sound now (place failedbass), when no
     * load waits for a decision: the stock sound of its part is its way back on its own SOUND screen (4.2), so that
     * screen always has a Main. The row whose title the Orba reports for its part, never a guess.
     */
    // With an id (the SOUND screen's own row): that row only, never another part's. Without one: the first such row.
    const failedBassRow = (s, id = null) => {
      const rows = (s.addSound?.mySounds || []).filter(r => r.stateKey === 'failedbass' && isBassRow(r, s.device?.state || {}));
      return (id ? rows.find(r => r.id === id) : rows[0]) || null;
    };
    /** The part "Use the stock … now" loads for: the undecided load's, else the failed sound's (Bass when neither). */
    const stockPartOf = (s, id = null) => { const ll = s.addSound?.lastLoad; return undecided(ll) ? partOf(ll) : partOf(failedBassRow(s, id)); };
    /**
     * "Use the stock Bass now": while a new sound is undecided and the in-app way back is refused, or (P2 check A)
     * while one of the user's sounds that did not work is the sound of its part and nothing is undecided. id: the
     * row the press is for (SOUND); it counts only when nothing is undecided.
     */
    function stockNowBlocker(s, e = env(s), id = null) {
      if (jobBusy(s)) return BUSY_TEXT;
      const ll = s.addSound?.lastLoad;
      const waiting = undecided(ll);
      const part = stockPartOf(s, id), stockPart = OWN_PARTS[part];
      if (!waiting && !failedBassRow(s, id)) return NO_STOCK_TEXT;
      const dv = s.device || {};
      if (s.addSound?.latchStopped) return 'An earlier send stopped early. Press Check the Orba first.';
      if (dv.status !== 'ready') return usbWhy(dv);
      if (dv.mode !== 'control') return readOnlyWhy(dv, e);
      const side = sidePreflight(e);
      if (side) return side;
      if (norm(nameNow(dv.state, part)) === norm(stockPart.stockName)) return `${stockPart.stockName} is your ${stockPart.word} sound already.`;
      // B2: only when Put back is refused (also after it was refused inside its session: ll.backRefused).
      if (waiting && !putBackBlocker(s, e)) return `Put ${ll.bassBefore} back is ready. Use that.`;
      return null;
    }
    async function stockNow({ id = null } = {}) {
      const why = stockNowBlocker(store.get(), undefined, id);
      if (why) throw own(why);
      // The sound it replaces: the undecided load's, else the failed sound the Orba plays (P2 check A; the pressed
      // row's when the press names one). This is the name the confirm asks about.
      const asked = A().lastLoad;
      const t = undecided(asked) ? asked.title : failedBassRow(store.get(), id).title;
      const part = stockPartOf(store.get(), id), stockPart = OWN_PARTS[part];
      const ok = await confirmHere({
        title: `Use the stock ${stockPart.word} now?`,
        lines: [`This loads ${stockPart.stockName}, a sound that came with your Orba, in place of ${t}.`],
        confirmLabel: `Use the stock ${stockPart.word}`,
      });
      if (!ok) { ui.status('Cancelled. Nothing was loaded.'); return false; }
      const why2 = stockNowBlocker(store.get(), undefined, id);
      if (why2) { ui.status(why2, 'warn'); return false; }
      // P3 check C: worked out again after the confirm. A load decided while it was open (the Bass changed, or a
      // restart's record) leaves the failed sound the Orba plays: that one is replaced, and its read-back runs. The
      // stock Bass never replaces a sound the confirm did not name: a Bass that changed loads nothing.
      const ll = A().lastLoad;
      const waiting = undecided(ll);
      const failed = waiting ? null : failedBassRow(store.get(), id);
      const tNow = waiting ? ll.title : failed?.title;
      // The part the sound now asked about is of: the stock file of the part the confirm named, never another part's.
      const partNow = waiting ? partOf(ll) : partOf(failed);
      if (!tNow || norm(tNow) !== norm(t) || partNow !== part) {
        ui.status(`The ${stockPart.word} changed while the question was open${tNow ? `: ${tNow} is your ${wordOf(partNow)} sound now` : ''}. Nothing was loaded.`, 'warn');
        return false;
      }
      const done = await actions.run('sound.load', { part, fileName: stockPart.stockFile }, { source: 'click' });
      if (!waiting) return stockAfterFailed(done, failed);
      if (done) await settleLibraryBack(ll, `Loading ${stockPart.stockName}`);
      return done;
    }
    /** P2 check A: the read-back after the stock sound replaced a sound that did not work: the name the Orba reports for its part. */
    async function stockAfterFailed(done, failed) {
      if (!done) return done;
      await new Promise(r => setTimeout(r, 80));
      if (isBassRow(failed, store.get().device?.state || {})) {
        const stockPart = OWN_PARTS[partOf(failed)];
        ui.status(`The Orba still reports ${failed.title} as its ${stockPart.word} sound. Loading ${stockPart.stockName} did not work. Try again.`, 'error');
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
    /** The Orba's name for that part, when it can be trusted: ready, read, and no stop latched (a stopped release reads nothing). */
    const knownBass = (s = store.get(), part = 'bass') => (s.device?.status === 'ready' && !s.addSound?.latchStopped && !transfer.stopped ? nameNow(s.device?.state, part) || '' : '');
    /** A pending record's part and first: Bass records carry neither (as before Lead and Chord sounds); first only when true. */
    const partFirstOf = v => {
      const part = partOf(v);
      return part === 'bass' ? {} : { part, ...(v?.first === true ? { first: true } : {}) };
    };

    // M: a Connect sound has no manifest, so its undecided load is kept in settings.addSoundPending
    // { id, title, before, backRef, at, part?, first? } (real runs only); the next start asks again when the
    // Orba reports it. Cleared once decided (decide(), or any decision syncPending sees).
    const cleanPendingRecord = v => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
      const id = typeof v.id === 'string' && v.id.startsWith('connect:') && PRESET_RE.test(v.id.slice(8)) ? v.id : null;
      const title = strOrNull(v.title, 60), before = strOrNull(v.before, 60);
      if (!id || !title || !before) return null;
      const backRef = typeof v.backRef === 'string' && backKindOf(v.backRef) ? v.backRef.slice(0, 120) : null;
      return { id, title, before, backRef, at: strOrNull(v.at, 40), ...partFirstOf(v) };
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
        const rec = { id: ll.id, title: String(ll.title).slice(0, 60), before: String(ll.bassBefore).slice(0, 60), backRef: ll.backRef ?? null, ...partFirstOf(ll) };
        if (!cur || cur.id !== rec.id || cur.title !== rec.title || cur.before !== rec.before || cur.backRef !== rec.backRef
          || cur.part !== rec.part || cur.first !== rec.first) writePendingRecord({ ...rec, at: iso() });
      } else if (cur) writePendingRecord(null);
    }

    // The close question (main asks while undecided) and "Go back to the app". The record names the way
    // back that is on screen (N), and is sent only while the Orba reports the new sound or its name is
    // not known (L). Sent again whenever it changes (derive calls this: battery, latch, first-time state).
    let pendingSent = 'null';
    /**
     * F5: the way the close question names: 'heard' while HEARD is on screen (its answer: Yes, I hear it, or No), else
     * the way back on screen (N). "Go back to the app" then focuses Main (Say what to do): HEARD has no Put back.
     */
    const pendingWay = (s = store.get()) => (heardPending(s) ? 'heard' : wayNow(s) || 'putBack');
    function syncPending() {
      const s = store.get(), ll = s.addSound?.lastLoad;
      const bn = knownBass(s, partOf(ll));
      // The record names the part and the first time only for a Lead or Chord sound (main's cleaner; B6).
      const want = undecided(ll) && ll.bassBefore && !(bn && norm(bn) !== norm(ll.title))
        ? { id: ll.id ?? null, title: String(ll.title).slice(0, 60), before: String(ll.bassBefore).slice(0, 60), way: pendingWay(s), ...partFirstOf(ll) } : null;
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
        focusTarget = focusTargetFor(pendingWay(s));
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
      // The names of the three parts (the Bass name is read last of them: once it is there, all are).
      const names = s.device?.state || {};
      if (!names.bassName) return;
      // A load cut off by a close or crash (B) may be of a Connect sound: wait until those are listed,
      // unless the marker's name is one of this app's own rows.
      if (leftoverLoad && !connectScanned && leftoverLoad.ids.some(id => id.startsWith('connect:')) && !A().mySounds.some(r => leftoverLoad.ids.includes(r.id))) return;
      startChecked = true;
      if (A().lastLoad) return;
      // A load the app was closed in (the leftover marker): if the Orba now reports that sound, it is
      // an unclear load, undecided (Keep, or put the old Bass back). App rows and Connect rows alike.
      // Each row against its own part's name.
      const isNow = r => { const n = nameNow(names, partOf(r)); return !!n && norm(r.title) === norm(n); };
      const cut = leftoverLoad ? A().mySounds.find(r => leftoverLoad.ids.includes(r.id) && isNow(r)) || null : null;
      // "Again": the app loaded it (loadedAt, or the way back written before a load that was cut off).
      const row = cut || A().mySounds.find(r => r.source === 'app' && isNow(r) && !r.keptAt && (r.loadedAt || r.bassBefore));
      if (!row) {
        // M: a Connect sound left undecided by "Close, and decide next time": asked again while the
        // Orba reports it; another Bass now means it was decided meanwhile.
        const rec = readPendingRecord();
        if (!rec) return;
        if (norm(rec.title) !== norm(nameNow(names, partOf(rec)))) { writePendingRecord(null); return; }
        const k = rec.backRef ? backKindOf(rec.backRef) : null;
        setA({ lastLoad: { id: rec.id, title: rec.title, ...partFirstOf(rec), bassBefore: rec.before, backKind: k, backRef: k ? rec.backRef : null, decision: null, at: 0, restored: true } });
        syncPending();
        log(`start: ${rec.title} (made in Artiphon Connect) is the ${wordOf(partOf(rec))} sound and was not kept; undecided again`);
        return;
      }
      const kind = row.bassBefore ? backKindOf(row.backRef) : null;
      const part = partOf(row);
      // DESIGN D2: the first sound of its part from this app (never a Bass). Its part's record names this sound as one
      // that did not pass, at or after its last clean load (the Orba went away while HEARD waited, the load did not end
      // clean): that load is not asked about again, and is never kept.
      const firstHere = row.source === 'app' && firstFor(part);
      const rec = firstHere ? partFirstLoads()[part] : null;
      const failedHere = !!rec?.failedAt && rec.presetName === presetOfId(row.id)
        && !(Date.parse(row.loadedAt) > Date.parse(rec.failedAt));
      // Loaded clean (loadedAt) and not answered about before the close: HEARD again. A load that was cut off, unclear,
      // marked as not working, or failed by its part's record is never asked about (DECIDE), and never kept (keepBlocker:
      // heard is not 'yes').
      const heardAgain = firstHere && !cut && !failedHere && !!row.loadedAt && !row.unclearAt && !row.failedAt;
      const firstMark = !firstHere ? {} : heardAgain ? { first: true, heard: null } : { first: true, heard: failedHere && rec.failedWhy === 'gone' ? 'gone' : 'unclear' };
      // cut (F8): DECIDE says the app was closed while it loaded, never that the Orba did not answer.
      setA({ lastLoad: { id: row.id, title: row.title, ...(part === 'bass' ? {} : { part }), ...firstMark, bassBefore: row.bassBefore || '', backKind: kind, backRef: kind ? row.backRef : null, decision: null, at: 0, restored: true, ...(cut ? { unclear: true, cut: true } : {}) } });
      syncPending();
      log(`start: ${row.title} is the ${wordOf(part)} sound and was not kept${cut ? ' (the app was closed while it loaded)' : ''}; undecided again`);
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
      const bn = knownBass(store.get(), partOf(ll));
      if (bn && norm(bn) !== norm(ll.title)) return;
      setA({ lastLoad: { ...ll, reminded: true } });
      // R: it names the way back on screen.
      // F1: while HEARD is on screen it asks the question (HEARD shows no Keep).
      ui.status(remindText(ll, wayNow(), heardPending(store.get())), 'warn', { speak: 'now' });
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
      ensureRemovePlan(r);   // P4b2a (plan 2.7): the plan cache, not awaited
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
    async function checkOrba(args = {}) {
      const s0 = store.get();
      const why = listBlocker(s0, env(s0));
      if (why) throw own(why);
      ctx.engines.library?.stopAudition?.();
      stopPreview();
      // It only reads: its Yes ("List it") is not red (P1 check). A remove that lists first (auto) asks nothing more.
      const ok = args?.auto === true || await confirmHere({ title: LIST_CONFIRM.title, lines: [...LIST_CONFIRM.lines], confirmLabel: LIST_CONFIRM.confirmLabel, cancelLabel: LIST_CONFIRM.cancelLabel, danger: false });
      if (!ok) { ui.status('Cancelled. Nothing was read.'); return false; }
      const s1 = store.get();
      const why2 = listBlocker(s1, env(s1));
      if (why2) { ui.status(why2, 'warn'); return false; }
      const rows = [];
      for (const r of A().mySounds) {
        // Each row is looked for in its own part's folder (soundtransfer listOnOrba).
        try { rows.push({ id: r.id, part: partOf(r), ...(await readRowPreset(r)) }); }
        catch (e) { log(`list read ${r.id}: ${logSafe(e)}`); rows.push({ id: r.id, part: partOf(r), presetName: '', presetBytes: null }); }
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
            // P4b2a (plan 2.7): a complete listing of this app run is the version a remove runs against.
            if (res.complete) listedVersion = res.version;
            if (res.complete && res.presets) writeOrbaFiles({ version: res.version, at: iso(), parts: res.presets });
            else publishOrbaFiles();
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
        res.complete && res.presets ? (validOrbaFiles() ? orbaFilesText(orbaFilesCount({ parts: res.presets }, ctx.stockFiles)) : ORBA_FILES_NOT_KEPT) : '',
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
        const st = rowState(row, namesNow());
        const place = st.recordKey || st.key;
        // P4b2a (plan 2.10, critique SAFETY 6): a row in a remove form is placed by removeListingOf, never 'not on the Orba'.
        if (place === 'removing' || place === 'partlyremoved') {
          if (news) { listNotComplete.add(row.id); continue; }
          const d = await applyRemoveListing(row, x, at);
          if (d.changed === 'removed') changed.push(row.title);
          continue;
        }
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
    // ---- P4b2a (plan 2.5-2.12): removing one of the user's sounds -----------------------------------------------------
    // The plan cache (plan 2.7): transfer.planRemove's plan of the PC copy, for the restart rule and the screens only. The
    // runs never use it: prepareRemove reads the sound fresh and plans again, and soundtransfer.js plans once more inside.
    const removeEntryOf = p => (p?.plan
      ? { at: Date.now(), plan: p.plan, title: p.title, fileCount: p.plan.wavs.length + 1, totalBytes: p.plan.totalBytes, presetName: p.plan.preset.name,
        sizes: new Map([[p.plan.preset.name, p.plan.preset.size], ...p.plan.wavs.map(w => [w.name, w.size])]), key: null, reason: null }
      : { at: Date.now(), plan: null, title: null, fileCount: null, totalBytes: null, presetName: null, sizes: null, key: p?.key || 'notMine', reason: p?.reason ?? null });
    /** Read the row's PC copy and plan its remove for the cache; the old entry stays until the new one is set. */
    function ensureRemovePlan(row, { again = true } = {}) {
      if (!row?.id || typeof transfer.planRemove !== 'function') return;
      if (planReading.has(row.id)) { if (again) planReading.set(row.id, 'again'); return; }
      planReading.set(row.id, true);
      (async () => {
        let entry;
        try { entry = removeEntryOf(transfer.planRemove(await readRowSound(row))); }
        catch (e) { log(`remove plan ${row.id}: ${logSafe(e)}`); entry = { ...removeEntryOf(null), key: 'noPcCopy' }; }
        removePlans.set(row.id, entry);
      })().catch(e => log(`remove plan ${row.id}: ${logSafe(e)}`)).finally(() => {
        const more = planReading.get(row.id) === 'again';
        planReading.delete(row.id);
        bump();
        const r = more ? rowById(row.id) : null;
        if (r) ensureRemovePlan(r);
      });
    }
    /** After each read of My sounds: the cache drops rows that are gone, a leftover remove is noted, first-remove mode ends for a gone row. */
    function afterListRemove(rows) {
      const ids = new Set(rows.map(r => r.id));
      for (const id of [...removePlans.keys()]) if (!ids.has(id)) removePlans.delete(id);
      noteLeftoverRemove();
      // Plan 2.6 exit 3: firstRemove.id is no longer in My sounds (a Connect row only once Connect was read).
      const fr = readRemove().firstRemove;
      if (fr && !ids.has(fr.id) && (!String(fr.id).startsWith('connect:') || connectScanned)) {
        saveRemoveNow({ firstRemove: null }).then(() => { log(`first remove ended: ${fr.title || fr.id} is no longer in My sounds`); bump(); }).catch(e => log(`first remove: ${logSafe(e)}`));
      }
      const sel = rows.find(r => r.id === A().selected);
      if (sel) ensureRemovePlan(sel);
    }
    /** Plan 2.11: a remove the app was closed in (the marker) is Removing stopped on its row, once, until List what is left. */
    let leftoverRemoveNoted = false;
    function noteLeftoverRemove() {
      if (leftoverRemoveNoted || !leftoverRemove) return;
      const row = A().mySounds.find(r => leftoverRemove.ids.includes(r.id));
      if (!row) return;
      leftoverRemoveNoted = true;
      log(`start: ${row.title}: the app was closed while it was being removed; List what is left of it first`);
      if (/^removing /.test(String(row.lastResult || ''))) return;
      recordFor(row, { lastResult: `removing ${leftoverRemove.at}`, removeStartedAt: leftoverRemove.at }).then(() => refreshList()).catch(e => log(`leftover remove: ${logSafe(e)}`));
    }
    /** Plan 2.5: the rule for a row with a whole plan, from the current connection only. */
    /** Simple removing: no off-and-on is ever asked for, so the restart rule always holds. */
    const ruleFor = () => RULE_HOLDS;
    /** Plan 2.8: the engine's wrappers; { key, text } or null. */
    const removeWhy = (s, row, { finish = false } = {}) => {
      const r = readRemove();
      const entry = row ? removePlans.get(row.id) || null : null;
      if (row && !entry && !planReading.has(row.id)) ensureRemovePlan(row, { again: false });
      const rule = entry?.plan && row ? ruleFor(row, entry.plan) : null;
      // A first remove whose row says removed is finished, also when its finishedAt could not be saved (the checkers'
      // FINISHEDAT nit): every file of it is gone, so it holds no other sound back (firstRemoveOther).
      const fr = r.firstRemove, frRow = fr && !fr.finishedAt ? rowById(fr.id) : null;
      const firstRemove = frRow?.lastResult === 'removed' ? { ...fr, finishedAt: isIso(frRow.removedAt) ? frRow.removedAt : iso() } : fr;
      const b = removeBlocker(s, env(s), row, { finish, entry, rule, version: removeVersion(), removeProven: r.removeProven, firstRemove });
      // Simple removing: a listing in this app run is missing, so the press lists the Orba first by itself.
      return b?.key === 'orbaNotListed' ? null : b;
    };
    const listSoundWhy = (s, row) => listSoundBlocker(s, env(s), row);
    /** Simple removing: the statement "I switched my Orba off and on…" is never asked for, so it is never offered. */
    const restartedWhy = () => ({ key: 'notNeeded', text: 'Not needed.' });
    const lastRemoveOf = (row, mode, outcome, key, extra = {}) => ({
      id: row?.id ?? null, title: row?.title || '', mode, outcome, key: key ?? null, hint: null, subject: null, text: null, next: null, n: null, deleted: 0, left: null,
      leftFiles: [], leftDifferent: 0, presetThere: false, wouldDelete: 0, totalBytes: null, at: iso(), mustList: false, firstStop: false, restartDue: removeState().due, stopped: false, ...extra,
    });
    /** The result words on the status line, and as the job's error when it is a refusal or a stop. */
    const tellRemove = lr => {
      const w = removeResultWords(lr);
      if (w.error) showError({ text: w.text, next: w.next });
      else { const said = [w.text, w.next].filter(Boolean).join(' '); setJob({ progress: doneProgress(said) }); ui.status(said); }
    };
    /** Plan 2.9: the PC copy read fresh, planned again, and the rule checked with that plan. -> { sound, plan, title } | null. */
    async function prepareRemove(row, { finish = false } = {}) {
      const mode = finish ? 'finish' : 'remove';
      let sound;
      try { sound = await readRowSound(row); } catch (e) {
        log(`remove read ${row.id}: ${logSafe(e)}`);
        removePlans.set(row.id, { ...removeEntryOf(null), key: 'noPcCopy' });
        bump();
        showErrorFor('remove', row, { text: 'The copy of this sound on this PC could not be read. Nothing was removed.', next: 'Make the sound again from its sound file.' });
        return null;
      }
      const p = transfer.planRemove(sound);
      removePlans.set(row.id, removeEntryOf(p));
      bump();
      if (!p?.plan) {
        log(`remove ${row.title}: refused before the check: ${p?.key} (${p?.reason ?? ''})`);
        const lr = lastRemoveOf(row, mode, 'refused', p?.key || 'notMine');
        setA({ lastRemove: lr });
        showErrorFor('remove', row, removeResultWords(lr));
        return null;
      }
      const rule = ruleFor(rowById(row.id) || row, p.plan);
      if (!rule.ok) {
        const lr = lastRemoveOf(row, mode, 'refused', rule.key, { hint: rule.hint });
        setA({ lastRemove: lr });
        showErrorFor('remove', row, removeResultWords(lr));
        return null;
      }
      return { sound, plan: p.plan, title: p.title || row.title };
    }
    /** Plan 2.9: the read-only pre-check (SPEC 6.7 step 2). -> removeOutcomeOf's result, or null after a throw. */
    async function runPrecheck(row, prep) {
      const t = prep.title;
      lastRun = { rowId: row.id, kind: 'verify', title: t };
      setJob({ ...idleJob(), phase: 'checking', kind: 'removeCheck', current: { id: row.id, title: t },
        progress: { ...progressView({ phase: 'check', label: `Checking ${t} on the Orba…` }), text: `Checking ${t} on the Orba…` } });
      setBusy(`Checking ${t} on the Orba`);
      keepAwake(true);
      ui.status(`Checking ${t} on the Orba. Only reading, nothing is written.`);
      let res = null, err = null;
      try {
        res = await transfer.checkRemoveOnOrba(prep.sound, { kind: 'removeCheck', presetName: prep.plan.preset.name, at: Date.now() }, { expectedVersion: removeVersion(), onStep: stepper() });
      } catch (e) {
        log(`remove check ${t}: ${logSafe(e)}`);
        err = e;
      } finally {
        setBusy(null);
        keepAwake(false);
        setJob({ phase: 'idle' });
        syncLatch();
      }
      const d = await recordRemove(row, prep, res, err, { mode: 'check' });
      // A pre-check that found nothing of it changed the row (as a listing's none): My sounds is read again.
      if (d.row) { memVer++; await refreshList().catch(() => {}); }
      if (err || res?.outcome !== 'checked') tellRemove(A().lastRemove);
      return err ? null : res;
    }
    /** Plan 2.9: the remove run; the start records are saved and flushed first, or nothing runs. -> true when it passed. */
    async function runRemove(row, prep, { stopAfterPreset, holdIfPresetGone, mode }) {
      const t = prep.title;
      const cur = rowById(row.id) || row;
      const before = cur.lastResult ?? null, beforeStart = cur.removeStartedAt ?? null, rs0 = readRemove(), startedAt = iso();
      // The remove settings as they are now, to put back if the start records fail (START-SETTINGS-KEPT-ON-START-FAIL).
      const START_KEYS = ['lastRemoveAt', 'lastRemoveFull', 'lastRemoveCounted', 'firstRemove'];
      const settingsBefore = persist ? Object.fromEntries(START_KEYS.map(k => [k, settingsNow()[k] ?? null])) : null, memBefore = { ...removeMem };
      // The connection the checks after the confirm saw (the caller checked just now, with no wait in between): the run
      // checks it, the Orba and the gates again after the start records (the checkers' NO-RECHECK-AFTER-START-RECORDS).
      const conn0 = connId;
      // A close asked from here on stops this remove (stopRemove looks at removeStarting too; STOP-IN-START-WINDOW).
      removeCancel = false;
      // N5: from here until the run holds the port, every press is busy (no second start, no statement, no load).
      setA({ removeStarting: true });
      // P4b2b (plan 2.12; the checkers' STOP-IN-START-WINDOW, BUSY-OBJECT-REJECTED): main hears of the remove before its start
      // records are written, so a close or reload asked while they are written asks the remove question, and the window
      // waits for them and the run (closeReady); main's note is cleared only after the end records, or here on a refusal.
      setBusy({ text: `Removing ${t}`, kind: 'removing', title: t });
      voidProofs('a remove starts');
      let connectWritten = false;
      try {
        const firstNew = !rs0.removeProven && rs0.firstRemove?.id !== cur.id;
        const rec = { lastResult: `removing ${startedAt}`, removeStartedAt: startedAt };
        if (cur.source === 'connect') { connectWritten = true; await writeConnectRecordNow(cur.fileName, rec); }
        await saveRemoveNow({ lastRemoveAt: startedAt, lastRemoveFull: false, lastRemoveCounted: false,
          ...(firstNew ? { firstRemove: { id: cur.id, title: String(t).slice(0, 64), startedAt, presetGoneAt: null, finishedAt: null } } : {}) });
        if (cur.source !== 'connect') await host.sounds.update(cur.id, rec);
      } catch (e) {
        // Nothing was sent: a Connect record written before the settings failed is put back as it was (the checkers'
        // CONNECT-START-RECORD-LEFT-ON-FLUSH-FAIL, CONNECT-MEM-BEFORE-THROW), so the row never reads Removing stopped.
        if (connectWritten) { try { writeConnectRecord(cur.fileName, { lastResult: before, removeStartedAt: beforeStart }); } catch (e2) { log(`remove ${t}: the Connect record: ${logSafe(e2)}`); } }
        // The settings the start record changed go back as they were (the final review's START-SETTINGS-KEPT-ON-START-FAIL):
        // nothing ran, so no other sound is held by this remove (best effort; a failing save is logged). Only when they
        // did change: a start record refused before anything was saved writes nothing (A14 durability (b)).
        if (settingsBefore) {
          try {
            const nowS = settingsNow();
            if (START_KEYS.some(k => JSON.stringify(nowS[k] ?? null) !== JSON.stringify(settingsBefore[k]))) settingsApi.save(settingsBefore);
          } catch (e3) { log(`remove ${t}: the settings: ${logSafe(e3)}`); }
        }
        else removeMem = memBefore;
        setA({ removeStarting: false });
        log(`remove ${t}: the start record: ${logSafe(e)}`);
        showErrorFor('remove', cur, { text: 'The app could not note on this PC that the remove starts.', next: 'Nothing was removed. Try again.' });
        setBusy(null);
        if (removeCancel) { removeCancel = false; closeReady(); }
        return false;
      }
      removeRunning = true;
      lastRun = { rowId: cur.id, kind: 'remove', title: t };
      setJob({ ...idleJob(), phase: 'removing', kind: 'remove', current: { id: cur.id, title: t },
        progress: { ...progressView({ phase: 'precheck', label: `Removing ${t}…` }), text: `Removing ${t}…` } });
      setA({ removeStarting: false });   // the job is busy now (main's busy note was set before the start records)
      keepAwake(true);
      ui.status(`Removing ${t} from the Orba. Keep it plugged in.`);
      let res = null, err = null, recorded = false;
      try {
        // What the checks after the confirm saw still holds after the start records were written: no close asked, the
        // same connection (no unplug or lost connection in between), the Orba and every gate (an unplug resets the tick).
        // If not, nothing runs, and the end records put the row and the settings back (a throw that sent nothing). The
        // version needs no check here: removeAndVerify gets removeVersion() as it is now, and refuses a null or another one.
        const s2 = store.get(), e2 = env(s2);
        const changed = removeCancel ? 'The app is closing.' : connId !== conn0 ? 'Your Orba was disconnected while the remove was starting.'
          : devicePreflight(s2, e2) || gateWhy(e2, 'remove');
        if (changed) throw Object.assign(own(`${changed} Nothing was removed.`), { sentNothing: true });
        res = await transfer.removeAndVerify(prep.sound, { kind: 'remove', presetName: prep.plan.preset.name, fileCount: prep.plan.wavs.length + 1, at: Date.now() },
          { expectedVersion: removeVersion(), stopAfterPreset, holdIfPresetGone, isCancelled: () => removeCancel, onStep: stepper() });
      } catch (e) {
        log(`remove ${t}: ${logSafe(e)}`);
        err = e;
      } finally {
        voidProofs('a remove ended');
        try { await recordRemove(cur, prep, res, err, { before, beforeStart, startedAt, rs0, mode }); recorded = true; } catch (e) {
          log(`remove ${t}: the end record: ${logSafe(e)}`);
          showError({ text: 'The app could not note on this PC what the remove did.', next: `Press List what is left of ${t}….` });
        }
        removeRunning = false;   // only now: a close asked during the writes waits for them
        setBusy(null);
        keepAwake(false);
        setJob({ phase: 'idle' });
        syncLatch();
        if (removeCancel) { removeCancel = false; closeReady(); }
      }
      memVer++;
      await refreshList().catch(() => {});
      // Only this run's own result words: after records that could not be written, their error stays on screen.
      if (recorded && A().lastRemove) tellRemove(A().lastRemove);
      return res?.ok === true;
    }
    /** Plan 2.10: apply removeRecordOf's decision, in this order. */
    async function recordRemove(row, prep, res, err, { mode = 'remove', before, beforeStart, startedAt = null, rs0 = null } = {}) {
      const cur = rowById(row.id) || row;
      // The Sounds screen stops offering this sound until the next listing finds it: after a pre-check that found its
      // settings file gone, and after any remove run that may have deleted something (not one that sent nothing).
      if (mode === 'check' ? res?.presetThere === false : !(err && err.sentNothing === true)) {
        editOrbaFiles('drop', String(prep?.plan?.preset?.name || removePlans.get(row.id)?.presetName || (cur.source === 'connect' ? cur.fileName : '') || ''), partOf(cur));
      }
      const d = removeRecordOf({ row: cur, mode, res, err, before, beforeStart, startedAt, rs0: rs0 || readRemove(), now: iso() });
      if (d.row) {
        if (cur.source === 'connect') writeConnectRecord(cur.fileName, d.row);
        else await host.sounds.update(cur.id, d.row);
        listNotFound.delete(cur.id);
        listNotComplete.delete(cur.id);
      }
      if (d.connectGone && cur.fileName) connectOnOrba.delete(cur.fileName);
      if (d.ledger.op === 'drop') ledgerDrop(cur.id);
      else if (d.ledger.op === 'set') ledgerSet(cur.id, d.ledger.bytes);
      if (d.settings) await saveRemoveNow(d.settings);
      if (d.afterFull) await afterFullRemove(cur, prep?.plan ?? null);
      if (d.orbaChanged) noteOrbaChanged();
      if (d.voidProofs) voidProofs(d.voidProofs);
      setA({ lastRemove: { ...d.lastRemove, restartDue: removeState().due } });
      bump();
      return d;
    }
    /** Plan 2.10: once every file of this app is gone: favorites, recents, the file list, the ways back, the session marks. */
    async function afterFullRemove(row, plan) {
      const file = String(plan?.preset?.name || removePlans.get(row.id)?.presetName || (row.source === 'connect' ? row.fileName : `${row.id}.artipreset`) || '').toLowerCase();
      // A simulated run keeps everything in memory: the user's favorites and file list are never changed by it.
      if (persist && file) {
        const st = settingsNow();
        const nameOf = x => (typeof x === 'string' ? x : x && typeof x === 'object' ? String(x.file ?? x.fileName ?? x.filename ?? '') : '');
        const patch = {};
        for (const k of ['favorites', 'recents', 'confirmedFiles']) {
          if (!Array.isArray(st[k])) continue;
          const next = st[k].filter(x => nameOf(x).toLowerCase() !== file);
          if (next.length !== st[k].length) patch[k] = next;
        }
        if (Object.keys(patch).length) { try { settingsApi.save(patch); } catch (e) { log(`settings: ${e?.message || e}`); } }
      }
      // A way back to this sound, by its id or (the library kind, the final review's PUTBACK-LIBRARY-WAYBACK) its file name.
      const isGone = ref => !!ref && (ref === row.id || (!!file && String(ref).toLowerCase() === file));
      for (const r of A().mySounds) if (r.source === 'app' && r.id !== row.id && isGone(r.backRef)) await update(r.id, { backRef: null });
      const ll = A().lastLoad;
      if (ll && isGone(ll.backRef)) setA({ lastLoad: { ...ll, backRef: null, backKind: null } });
      const pr = readPendingRecord();
      if (isGone(pr?.backRef)) writePendingRecord({ ...pr, backRef: null });
      syncPending();
      listNotFound.delete(row.id);
      listNotComplete.delete(row.id);
    }
    /** Plan 2.10: apply removeListingOf's decision for a row in a remove form. */
    async function applyRemoveListing(row, x, at) {
      const e = removePlans.get(row.id);
      const d = removeListingOf(row, x, { at, sizes: e?.sizes ?? null, presetName: e?.presetName ?? null, rs: readRemove() });
      if (d.row) {
        if (row.source === 'connect') writeConnectRecord(row.fileName, d.row);
        else await update(row.id, d.row);
        listNotFound.delete(row.id);
        listNotComplete.delete(row.id);
      }
      if (d.connectGone && row.fileName) connectOnOrba.delete(row.fileName);
      if (d.ledger.op === 'drop') ledgerDrop(row.id);
      else if (d.ledger.op === 'set') ledgerSet(row.id, d.ledger.bytes);
      if (d.settings) { try { await saveRemoveNow(d.settings); } catch (err) { log(`first remove: ${logSafe(err)}`); } }
      if (d.afterFull) await afterFullRemove(row, null);
      return d;
    }
    /** The PC copy is read with every press busy (removePreparing; the checkers' DOUBLE-PRESS-PREP-WINDOW), and only then. */
    async function preparing(fn) {
      setA({ removePreparing: true });
      try { return await fn(); } finally { setA({ removePreparing: false }); }
    }
    // The four presses (plan 2.1): each confirm is in the press's own function (the invariant-2 source scan).
    /** Simple removing: the Orba is listed first, without its own question, when this app run has no listing yet. */
    async function listFirst(id, finish = false) {
      if (removeVersion()) return true;
      const ok = await checkOrba({ auto: true });
      if (!ok) return false;
      if (!removeVersion()) { ui.status('Nothing was removed: the list of your Orba was not complete. Press it again.', 'warn'); return false; }
      const b = removeWhy(store.get(), rowById(id), { finish });
      if (b) { ui.status(b.text, 'warn'); return false; }
      return true;
    }
    async function removeRow(args = {}) {
      const s0 = store.get();
      let row = args?.id ? rowById(args.id) : selOf(s0);
      const b = removeWhy(s0, row, { finish: false });
      if (b) throw own(b.text);
      if (!(await listFirst(row.id))) return false;
      row = rowById(row.id) || row;
      const prep = await preparing(() => prepareRemove(row, { finish: false }));
      if (!prep) return false;
      // Only promise steps run between the end of preparing and the pre-check's job (runPrecheck sets it before its first
      // await), so no press starts in between.
      const pre = await runPrecheck(row, prep);
      if (pre?.outcome !== 'checked') return false;
      if (transfer.stopped) return false;   // after any stop no new run starts outside the stop flow (SS2)
      const rs = removeState(), firstMode = !rs.removeProven, finishing = firstMode && rs.firstRemove?.id === row.id && rs.firstRemove.presetGoneAt != null;
      if (firstMode && !pre.presetThere && !finishing) {
        // Plan 2.6: the first sight of the settings file already gone in first-remove mode: nothing runs.
        await recordRemove(row, prep, { ...pre, outcome: 'heldBack' }, null, { mode: 'check' });
        memVer++;
        await refreshList().catch(() => {});
        tellRemove(A().lastRemove);
        return false;
      }
      const t = prep.title;
      // Pressed on the Remove screen (sure), that screen was the question: it is not asked twice.
      const ok = args?.sure === true || await confirmHere({ title: `Remove ${t} from your Orba?`, lines: removeConfirmLines(pre, t, { firstMode }), confirmLabel: `Remove ${t}`, cancelLabel: 'Keep it', safety: true });
      if (!ok) { ui.status('Nothing was removed.'); return false; }
      // The Remove screen was the question, and it said the four things (SAFETY_LINE) when they were not asked yet.
      if (args?.sure === true && !ticked) { ticked = true; bump(); }
      const s1 = store.get(), row1 = rowById(row.id);
      const b2 = removeWhy(s1, row1, { finish: false });
      const rs1 = removeState(), first1 = !rs1.removeProven, finishing1 = first1 && rs1.firstRemove?.id === row.id && rs1.firstRemove.presetGoneAt != null;
      const rule = row1 ? ruleFor(row1, prep.plan) : null;
      if (b2 || first1 !== firstMode || finishing1 !== finishing || !rule?.ok) {
        ui.status(b2?.text || (rule && !rule.ok ? removeKeyText(rule.key, t) : 'Something changed while you were asked. Nothing was removed.'), 'warn');
        return false;
      }
      return runRemove(row1, prep, { stopAfterPreset: firstMode, holdIfPresetGone: firstMode && !finishing, mode: 'remove' });
    }
    async function finishRemoveRow(args = {}) {
      const s0 = store.get();
      let row = args?.id ? rowById(args.id) : selOf(s0);
      const b = removeWhy(s0, row, { finish: true });
      if (b) throw own(b.text);
      if (!(await listFirst(row.id, true))) return false;
      row = rowById(row.id) || row;
      const prep = await preparing(() => prepareRemove(row, { finish: true }));
      if (!prep) return false;
      const rs = removeState(), firstMode = !rs.removeProven, firstFinish = rs.firstRemove?.id === row.id;
      const t = prep.title;
      const ok = await confirmHere({ title: `Finish removing ${t}?`, lines: finishConfirmLines(rowById(row.id) || row, t, { firstFinish, bass: bassNow() }), confirmLabel: `Remove ${t}`, cancelLabel: 'Keep it', safety: true });
      if (!ok) { ui.status('Nothing was removed.'); return false; }
      const s1 = store.get(), row1 = rowById(row.id);
      const b2 = removeWhy(s1, row1, { finish: true });
      const rule = row1 ? ruleFor(row1, prep.plan) : null;
      if (b2 || !removeState().removeProven !== firstMode || !rule?.ok) {
        ui.status(b2?.text || (rule && !rule.ok ? removeKeyText(rule.key, t) : 'Something changed while you were asked. Nothing was removed.'), 'warn');
        return false;
      }
      return runRemove(row1, prep, { stopAfterPreset: firstMode, holdIfPresetGone: false, mode: 'finish' });
    }
    async function listSoundRow(args = {}) {
      const s0 = store.get();
      const row = args?.id ? rowById(args.id) : selOf(s0);
      const b = listSoundWhy(s0, row);
      if (b) throw own(b.text);
      let preset;
      try { preset = await readRowPreset(row); } catch (e) {
        log(`list sound read ${row.id}: ${logSafe(e)}`);
        showErrorFor('listSound', row, { text: 'The copy of this sound on this PC could not be read. Nothing was listed.', next: 'Make the sound again from its sound file.' });
        return false;
      }
      const t = row.title;
      // It only reads: its Yes is not red.
      const ok = await confirmHere({ title: `List what is left of ${t} on your Orba?`, danger: false, lines: ['The app only reads: nothing is written or removed.', 'Keep your Orba plugged in.'], confirmLabel: 'List it', cancelLabel: 'Not now' });
      if (!ok) { ui.status('Cancelled. Nothing was read.'); return false; }
      const b2 = listSoundWhy(store.get(), rowById(row.id));
      if (b2) { ui.status(b2.text, 'warn'); return false; }
      lastRun = { rowId: row.id, kind: 'list', title: t };
      setJob({ ...idleJob(), phase: 'listing', kind: 'listSound', current: { id: row.id, title: t },
        progress: { ...progressView({ phase: 'check', label: `Listing what is left of ${t}…` }), text: `Listing what is left of ${t}…` } });
      setBusy(`Listing what is left of ${t}`);
      keepAwake(true);
      ui.status(`Listing what is left of ${t}. It only reads. Nothing is written.`);
      let res = null, err = null;
      try {
        res = await transfer.listSoundOnOrba({ id: row.id, part: partOf(row), ...preset }, { consent: { kind: 'list', at: Date.now() }, expectedVersion: expectedVersion(), onStep: stepper() });
      } catch (e) {
        log(`list sound ${t}: ${logSafe(e)}`);
        err = e;
      } finally {
        setBusy(null);
        keepAwake(false);
        setJob({ phase: 'idle' });
        syncLatch();
      }
      const at = iso();
      const x = res?.row ?? null;
      const last = { id: row.id, at, result: x?.result ?? null, found: x?.found ?? null, of: x?.of ?? null, there: res?.there ?? null, versionOk: res?.versionOk === true, complete: res?.complete === true, changed: null };
      setA({ lastListSound: last });
      if (err) { showError(!err.details?.stopped && /control did not come back/i.test(err?.message || '') ? noControlVerify() : plainError(err)); return false; }
      if (!controlBack(res)) { noteNoControl(); showError(noControlVerify()); return false; }
      // Open question 10: another version changes no record, and orbaSeen is not written here.
      if (res?.versionOk !== true) { noteOrbaChanged(); showError({ text: 'Your Orba changed since it was listed.', next: ORBA_NEXT }); return false; }
      if (res.complete !== true || !x) { showError({ text: `The list of ${t} did not read every folder.`, next: 'Nothing was changed. Press it again.' }); return false; }
      listedVersion = res.version;
      bump();
      const cur = rowById(row.id) || row;
      let changed = null;
      if (isRemoveForm(cur.lastResult)) changed = (await applyRemoveListing(cur, x, at)).changed;
      else if (x.result === 'none') {
        // SPEC 6.4: as recordListing's none.
        const st = rowState(cur, namesNow()), place = st.recordKey || st.key;
        if (place !== 'pc' && !(cur.source === 'connect' && place === 'connect')) {
          if (cur.source === 'app') await update(cur.id, { awayCheckedAt: at, lastResult: 'not on the Orba', installedAt: null });
          else if (cur.fileName) { writeConnectRecord(cur.fileName, { awayCheckedAt: at }); connectOnOrba.delete(cur.fileName); }
          ledgerDrop(cur.id);
          changed = 'none';
        }
        const rs = readRemove();
        if (!rs.removeProven && rs.firstRemove?.id === cur.id) { try { await saveRemoveNow({ firstRemove: null }); } catch (e) { log(`first remove: ${logSafe(e)}`); } }
      }
      setA({ lastListSound: { ...last, changed } });
      memVer++;
      await refreshList().catch(() => {});
      const text = x.result === 'all' ? `All of ${t} is on your Orba.` : x.result === 'some' ? `${x.found} of the ${x.of} files of ${t} are on your Orba.`
        : x.result === 'none' ? `None of ${t} is on your Orba.` : `The files of ${t} on your Orba are not the ones this app has.`;
      setJob({ progress: doneProgress(text) });
      ui.status(text);
      return true;
    }
    async function restartedNow() {
      const b = restartedWhy(store.get());
      if (b) throw own(b.text);
      const sb = seenBack;
      const ok = await confirmHere({ title: `Did your Orba start again normally, and does it play ${sb.bassAfterBack} as the Bass?`, danger: false, lines: [], confirmLabel: 'Yes, it did', cancelLabel: 'Not yet' });
      if (!ok) { ui.status('Nothing was changed.'); return false; }
      // An away, a load or a Bass change during the confirm voided seenBack.
      if (seenBack !== sb || sb.conn !== connId || restartedWhy(store.get())) {
        ui.status(restartedWhy(store.get())?.text ?? 'Unplug your Orba and plug it back in.', 'warn');
        return false;
      }
      const statedAt = iso();
      proofMem = { awayAt: sb.awayAt, backAt: sb.backAt, bassBeforeAway: sb.bassBeforeAway, bassAfterBack: sb.bassAfterBack, statedAt, conn: sb.conn };
      sb.stated = true;
      const r = readRemove();
      const patch = { restartProof: { awayAt: sb.awayAt, backAt: sb.backAt, bassBeforeAway: sb.bassBeforeAway, bassAfterBack: sb.bassAfterBack, statedAt } };
      // Plan 2.5 step 8: only a statement after a full remove of this app counts, once.
      if (r.lastRemoveFull && !r.lastRemoveCounted) {
        patch.removesPassed = Math.min(99, r.removesPassed + 1);
        patch.lastRemoveCounted = true;
        if (!r.removeProven) { patch.removeProven = statedAt; patch.firstRemove = null; }
      }
      const prev = persist ? Object.fromEntries(Object.keys(patch).map(k => [k, settingsNow()[k] ?? null])) : null;
      setA({ removeStating: true });
      try { await saveRemoveNow(patch); } catch (e) {
        setA({ removeStating: false });
        // Not noted (the checkers' RESTARTED-NOTED-ON-FAIL): no proof is kept, nothing is counted, and the statement is
        // offered again. The settings may hold the patch already (the save worked, the flush did not): they go back.
        log(`restart proof: ${logSafe(e)}`);
        if (prev) { try { settingsApi.save(prev); } catch (e2) { log(`restart proof: ${logSafe(e2)}`); } }
        if (proofMem?.statedAt === statedAt) proofMem = null;
        sb.stated = false;
        bump();
        showError({ text: 'The app could not note this on this PC.', next: `Nothing was changed. Press ${RESTARTED_LABEL} again.` });
        return false;
      }
      setA({ removeStating: false });
      bump();
      ui.status('Noted: your Orba started again.');
      return true;
    }
    // Plan 2.12: the close flow's engine side. A close asked while a remove runs stops it after the file it is on; the
    // window is closed (closeReady) only after the end records, or at once when nothing runs.
    const closeReady = () => { try { host.closeReady?.()?.catch?.(() => {}); } catch { /* best effort */ } };
    function stopRemove() {
      // While the start records are written (removeStarting) the remove is starting: it is stopped before its run, and
      // closeReady comes after its records, as for a run (the checkers' STOP-IN-START-WINDOW).
      if (removeRunning || A().removeStarting) { removeCancel = true; log('close asked: the remove stops after the file it is on'); }
      else closeReady();
    }
    try { host.onStopRemove?.(() => stopRemove()); } catch (e) { log(`onStopRemove: ${e?.message || e}`); }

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
        orbaSeen: readOrbaSeen(), orbaChanged, orbaFiles: readOrbaFiles(), connectSounds: readConnectSounds(), loadedCountsBy: loadedCountsBy(),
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
      // P4b2a (plan 2.4): an away and a back for the restart rule. Never inside a hold (a run, the port held): an unplug
      // during a run is never an away-and-back. Every status other than 'ready' after a ready starts a new connection.
      // A remove writing its start records (removeStarting) holds no port: an unplug then is an away, and the end of
      // that remove voids any back seen after it (voidProofs('a remove ended')), so it never counts.
      const inHold = device.held != null || removeRunning || jobRuns(store.get());
      if (st === 'searching' && seenReady) {
        const prev = connId;
        connId += 1;
        away = inHold ? null : { awayAt: iso(), bassBeforeAway: polled?.conn === prev ? polled.name : null, layout: polled?.conn === prev ? polled.layout : null, conn: prev };
        bump();
      } else if ((st === 'connecting' || st === 'error') && seenReady) {
        connId += 1;
        bump();
      } else if (st === 'ready' && away && !inHold && away.conn < connId) {
        seenBack = { awayAt: away.awayAt, backAt: iso(), bassBeforeAway: away.bassBeforeAway, bassAfterBack: null, layoutSame: !!away.layout && away.layout === currentLayout(), conn: connId, stated: false };
        away = null;
        captureBack();
        bump();
      }
      if (st === 'searching') {
        if (!seenReady) return;   // the start of the app, not a disconnect
        gone = true;
        goneSeq += 1;   // B3: a load compares it across its run: an unplug in between makes it unclear, never failed
        noteHeardGone();
        // D: the tick says the cable stays put; an unplug ends it.
        // Unplugged: the next send, load or remove asks the four things again, in its confirm (SAFETY_LINE).
        if (ticked) { ticked = false; bump(); }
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
    // The PART screen: which part the new sound is made for. It changes nothing on the Orba or this PC.
    def({ id: 'addsound.partPick', label: 'New sound: choose its part', noKey: true, burstMs: 0, enabled: s => draftOf(s).phase === 'ready', run: quiet(args => partPick(args)) });
    def({ id: 'addsound.send', label: 'Put the new sound on the Orba', external: false, noKey: true, enabled: s => !sendBlocker(s, env(s)), run: quiet(send) });
    def({ id: 'addsound.stop', label: 'Stop sending after this file', burstMs: 0, enabled: stopEnabled, run: () => { setJob({ stopRequested: true }); ui.status(STOP_TEXT); } });
    def({ id: 'addsound.resume', label: 'Finish sending the chosen sound', external: false, noKey: true, enabled: resumeOk, run: quiet(args => resume(args)) });
    // whyNot (on these four): the engine's own words for a refused press, by the sound's part, never the label's.
    def({ id: 'addsound.load', label: 'Use the chosen sound for its part', external: false, noKey: true, enabled: s => !loadBlocker(s, env(s), selOf(s)), whyNot: s => loadBlocker(s, env(s), selOf(s)), run: quiet(args => load(args?.id || undefined)) });
    def({ id: 'addsound.tryAgain', label: 'Try a sound that did not work again', external: false, noKey: true, enabled: s => !tryAgainBlocker(s, env(s), selOf(s)), run: quiet(args => load(args?.id || undefined, { again: true })) });
    def({ id: 'addsound.hearRow', label: 'Hear the chosen sound on this PC', burstMs: 500, enabled: s => !hearRowBlocker(s, selOf(s)), run: quiet(args => hearRow(args)) });
    def({ id: 'addsound.putBack', label: 'Put the old sound back', external: false, noKey: true, enabled: s => !putBackBlocker(s), whyNot: s => putBackBlocker(s), run: quiet(putBack) });
    def({ id: 'addsound.keep', label: 'Keep the new sound', external: false, noKey: true, enabled: s => !keepBlocker(s), whyNot: s => keepBlocker(s), run: quiet(keep) });
    // args.id: the SOUND screen's own row (a sound that did not work and is its part's sound now).
    def({ id: 'addsound.stockNow', label: 'Use the stock sound now', external: false, noKey: true, enabled: s => !stockNowBlocker(s), whyNot: s => stockNowBlocker(s), run: quiet(args => stockNow(args)) });
    // HEARD (DESIGN D2): the answer about the first sound of a part from this app. No changes the Orba only through the
    // way back, which asks first (putBack, stockNow).
    def({ id: 'addsound.heardYes', label: 'Yes, I hear the new sound', external: false, noKey: true, enabled: s => !heardBlocker(s), run: quiet(heardYes) });
    def({ id: 'addsound.heardNo', label: 'No, I do not hear the new sound', external: false, noKey: true, enabled: s => !heardBlocker(s), run: quiet(heardNo) });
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
    // P4b2a (plan 2.1): the remove's four presses. Remove and Finish only open the engine's confirm (focus on Keep it).
    def({ id: 'addsound.remove', label: 'Remove the chosen sound from the Orba', external: false, noKey: true, enabled: s => !removeWhy(s, selOf(s)), run: quiet(args => removeRow(args)) });
    def({ id: 'addsound.finishRemove', label: 'Finish removing the chosen sound', external: false, noKey: true, enabled: s => !removeWhy(s, selOf(s), { finish: true }), run: quiet(args => finishRemoveRow(args)) });
    def({ id: 'addsound.listSound', label: 'List what is left of the chosen sound', external: false, noKey: true, enabled: s => !listSoundWhy(s, selOf(s)), run: quiet(args => listSoundRow(args)) });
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
        case 'addsound.stockNow': return stockNowBlocker(s, e, args?.id || null);
        case 'addsound.heardYes': return heardBlocker(s) || (keepWait(s.addSound?.lastLoad) ? HEARD_WAIT_TEXT : null);
        case 'addsound.heardNo': return heardBlocker(s);
        case 'addsound.listOrba': return listBlocker(s, e);
        case 'addsound.tryAgain': return tryAgainBlocker(s, e, pick);
        case 'addsound.hearRow': return hearRowBlocker(s, pick);
        case 'addsound.report': return jobBusy(s) ? BUSY_TEXT : null;
        case 'addsound.lower': return shiftBlocker(d, -1, e);
        case 'addsound.higher': return shiftBlocker(d, +1, e);
        case 'addsound.detected': return shiftBlocker(d, 0, e);
        case 'addsound.hear': return d.phase === 'ready' ? null : 'Choose a sound first.';
        case 'addsound.partPick': return d.phase !== 'ready' ? 'Choose a sound first.' : args?.part && !draftParts(d).includes(args.part) ? `This note is outside the notes this app can make ${wordOf(args.part)} sounds from.` : null;
        case 'addsound.clear': return d.phase === 'empty' ? 'No sound file is chosen.' : null;
        case 'addsound.pageNext': case 'addsound.pagePrev': return pages() > 1 ? null : 'All your sounds fit on this page.';
        case 'addsound.remove': case 'addsound.finishRemove': case 'addsound.listSound': case 'addsound.restarted': return whyNotKey(id, args)?.text ?? null;
        default: return actions.isEnabled(id) ? null : `${actions.get(id)?.label || id} is not available right now.`;
      }
    }
    /**
     * P4b2a (plan 2.8): the same reasons as { key, text } (null when it can run) for the four remove presses; args.id
     * explains that row, without it the chosen one. Any other id gives whyNot's text as { key: 'other', text }.
     */
    function whyNotKey(id, args = {}) {
      const s = store.get();
      const row = args?.id ? rowById(args.id) : selOf(s);
      switch (id) {
        case 'addsound.remove': return removeWhy(s, row, { finish: false });
        case 'addsound.finishRemove': return removeWhy(s, row, { finish: true });
        case 'addsound.listSound': return listSoundWhy(s, row);
        case 'addsound.restarted': return restartedWhy(s);
        default: { const t = whyNot(id, args); return t ? { key: 'other', text: t } : null; }
      }
    }

    // B, B3: a load the app was closed in (the marker left on this PC). The assign may have gone out: the
    // load is unclear (unclearAt on its row once listed, never failed), and asked on start once the Orba
    // reports that sound (checkStartUndecided).
    if (leftover?.kind === 'load') {
      const run = runOfMarker(leftover);
      leftoverLoad = { ids: [run.rowId, run.altId].filter(Boolean) };
    }
    // P4b2a (plan 2.11, critique SAFETY 2): a remove the app was closed or crashed in. Any delete of it may have gone out:
    // the start time of this app run is later than all of them, so every remove needs a proof made in this app run.
    if (leftover?.kind === 'remove') {
      const run = runOfMarker(leftover);
      const ids = [run.rowId, run.altId].filter(Boolean);
      const at = iso();
      leftoverRemove = { ids, at };
      const rs = readRemove();
      const first = {};
      if (!rs.removeProven && ids.length) {
        if (rs.firstRemove && ids.includes(rs.firstRemove.id)) first.firstRemove = { ...rs.firstRemove, presetGoneAt: rs.firstRemove.presetGoneAt ?? at };
        else if (!rs.firstRemove) first.firstRemove = { id: ids[0], title: run.title || '', startedAt: at, presetGoneAt: at, finishedAt: null };
      }
      try { await saveRemoveNow({ lastRemoveAt: at, lastRemoveFull: false, lastRemoveCounted: false, ...first }); } catch (e) { log(`leftover remove: ${logSafe(e)}`); }
      log(`start: a remove of ${run.title || 'a sound'} was cut off; every remove needs a restart proof made in this app run`);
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
      whyNot, stopPreview, noteText, rangeText, rangeHz, takenBy,
      /** The part of the Sounds screen's tab now ('bass', 'lead', 'chord', 'drum'), or null: the PART screen starts on it when it fits. */
      tabPart: () => { try { return ctx.engines.library?.browse?.()?.part ?? null; } catch { return null; } },
      /** DESIGN D: the first-time step applies to this part (PART, SEND, FIRST); its last first load did not work; that failure. */
      firstFor, firstFailed: part => !!firstFailure(part), firstFailure,
      /** F2: the way back a load of the part has now: 'mine', 'library', 'stock' (only the stock sound), or null (FIRST's result line). */
      firstBackKind: part => firstBackKind(part),
      /** A looper take, scene, replay or port check that is running now (plain text), or null. */
      sideBusy: () => sidePreflight(env()),
      // --- songs --- The Songs screen's one read of the Orba's song (soundtransfer.js readSavedSong): the listing's
      // own gates and busy note, then the latch synced, so a read that stopped shows here as every stop does.
      songBlocker: () => { const s = store.get(); return listBlocker(s, env(s)); },
      async readOrbaSong({ onStep } = {}) {
        const s0 = store.get();
        const why = listBlocker(s0, env(s0));
        if (why) throw own(why);
        ctx.engines.library?.stopAudition?.();
        stopPreview();
        lastRun = { rowId: null, kind: 'song', title: null };
        setBusy('Reading the song on the Orba');
        keepAwake(true);
        try { return await transfer.readSavedSong({ consent: { kind: 'song', at: Date.now() }, onStep }); }
        finally { setBusy(null); keepAwake(false); syncLatch(); }
      },
      // --- drum kits --- A Drum kit step (engines/drumkit.js) runs through this transfer too: it names itself at
      // the start (so a stop is not put on an earlier Bass run's row), and the latch is synced at its end, so a kit
      // step that stopped early shows on My sounds at once (Stopped early, Check the Orba), as every stop does.
      kitRunStarted(run) { lastRun = { rowId: null, kind: ['verify', 'install', 'load'].includes(run?.kind) ? run.kind : null, title: strOrNull(run?.title, 64) }; },
      kitRunEnded() { syncLatch(); },
      // --- songs ---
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
      /** My sounds rows per page (the view sets it: the cover tiles that fit, up to 12). */
      setPageSize(n) {
        const k = Math.max(1, Math.min(12, Math.floor(Number(n)) || PAGE));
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
      /** P4b2a (plan 2.8): { key, text } for the remove presses (null when it can run). */
      whyNotKey,
      /** P4b2a (plan 4.2): the remove settings and this connection's away-and-back (never a proof itself). */
      removeState,
      /** P4b2a (plan 4.2): the plan cache entry of a row for the REMOVE screen: exact is false where fewer files may be there. */
      removeInfo(id) {
        const row = rowById(id), e = row ? removePlans.get(row.id) : null;
        if (!e) return null;
        const st = rowState(row, namesNow()), place = st.recordKey || st.key;
        return { title: e.title, fileCount: e.fileCount, totalBytes: e.totalBytes, presetName: e.presetName, key: e.key, exact: !['stopped', 'partial'].includes(place) };
      },
    };
  },
};
