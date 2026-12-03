// Add sound, one step at a time: the screen model (redesign spec §2 to §6, §8.1). Pure: no DOM, no
// logging, no `.disabled`, no clock of its own (env.now), so every screen is tested in node.
// The view (views/addsound.js) creates the 10 fixed spot buttons once and paints whatever screenFor()
// returns: which screen is up, every text on it and every press it offers are decided here. A press is
// { label, id?, args?, wz?, why?, confirm?, aria? }: id is an engine action, wz a view-only action, why a
// refusal (null: allowed), confirm the view's own "are you sure" window (notRight, tick) before the id.
// Rectangles live in SPOTS and AREAS only; a screen names an area (slot), never a rectangle.
import {
  RESUME_LABEL, connectResumeName, verifyLabel, rungUpNow, NOT_NEEDED_TEXT, TONE_FAILED_LOCK_TEXT, NO_INCEPTION_TEXT,
  TONE_FAILED_STEPS_TEXT, RUNG_IDS, RUNG_TITLES, RUNG_STOCK_TITLE, HEARD_TITLE, NOT_RIGHT_TITLE, TICK_TEXT, TICK_LABEL,
  TICK_STATEMENTS, MISMATCH_TEXT, RESTART_TEXT, AWAIT_HEARD_TEXT, ANSWER_WAIT_TEXT, KEEP_WAIT_TEXT, KEEP_WAIT_MS,
  LOAD_NO_ANSWER, RECOVERY_TEXT, STOP_TEXT, LOCKED_TEXT, LAYOUT_LOCKED_TEXT, PARTIAL_TEXT, INCEPTION_NAME, INCEPTION_FILE,
  SPACE_LIMIT, busyEscText, mbText, norm, updateHelpText, undecidedNow, draftRow, connectUnchecked, toneFailedReason, MAX_WAV_SECONDS,
  NO_ANSWER_PLUGGED,
} from '../engines/addsound.js';
import { TOO_LONG } from '../audio.js';
import { STARTERS } from '../../core/starters.js';

const dropDot = t => String(t ?? '').trim().replace(/\.+$/, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
/** One sentence: spaces collapsed, a full stop added unless it ends in . ? ! or …. */
const sentence = t => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return !x ? '' : /[.?!…]$/.test(x) ? x : `${x}.`; };
const madeOn = iso => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
};

// =====================================================================================================
// Helpers moved here unchanged from the old view (it re-exports them; their tests stay as they are)
// =====================================================================================================

/** A button's name: its visible text without a trailing "…" (the key hint is not part of it). */
export const visibleName = text => String(text ?? '').replace(/\s+/g, ' ').trim().replace(/…$/, '').trim();
const vn = visibleName;

/**
 * @deprecated kept for its test; remove in the cleanup (the new view uses escapeFor and screenFor).
 * What Esc does on this screen now: 'stop' (Stop after this file, while sending), 'busy' (a job Esc
 * cannot stop: it only says so), 'name' (clear the name text), 'clear' (clear the chosen file) or
 * null. sideBusy: a looper take, replay or port map check (or a scene) runs; its own Esc handler
 * must keep Esc, so this screen pushes nothing but the send's Stop.
 */
export function escapeKind({ phase = 'idle', stopRequested = false, draftPhase = 'empty', nameFocused = false, nameText = '', sideBusy = false } = {}) {
  if (phase === 'sending' && !stopRequested) return 'stop';
  if (sideBusy) return null;
  if (phase && phase !== 'idle') return 'busy';
  if (nameFocused && nameText) return 'name';
  return draftPhase && draftPhase !== 'empty' ? 'clear' : null;
}

/** Hide (visibility) or show a button; a focused button that hides hands the focus to `fallback` first. */
export function showKeepingFocus(node, on, fallback, doc = globalThis.document) {
  if (!on && doc && doc.activeElement === node && fallback && fallback !== node) {
    try { fallback.focus({ preventScroll: true }); } catch { /* gone */ }
  }
  node.classList.toggle('as-gone', !on);
}

// Step 4 shows the next step after a stop in Send's place while the stop is latched (Check the Orba)
// and for a first-time step. Its own actions keep their names; a first-time step gets a name of its
// own here, because the same step's button in First time is called "First time N: ...". Once the
// latch is clear, Finish sending <row> is in step 4's side slot and Send's place is Send again (a new
// sound can be sent). Put back and Keep live in step 5 only.
const RUNG_NEXT_NAME = Object.freeze({
  'addsound.rungVerify': 'Check INCEPTION again…',
  'addsound.rungInstall': 'Finish sending the test tone…',
  'addsound.rungKnownLoad': 'Load INCEPTION again…',
  'addsound.rungLoad': 'Load the test tone again…',
  'addsound.rungPutBack': 'Put INCEPTION back…',
});
/** The recovery step's next press, when step 4 shows it in Send's place ({ id, args }), else null. */
export function step4Next(recovery) {
  const n = recovery?.next;
  if (!n?.id) return null;
  if (n.id === 'addsound.check' || RUNG_NEXT_NAME[n.id]) return { id: n.id, args: n.args || {} };
  return null;
}
/** The recovery step's Finish sending <row> press ({ id, args: { id } }) for step 4's side slot, else null. */
export function step4Side(recovery) {
  const n = recovery?.next;
  return n?.id === 'addsound.resume' && n.args?.id ? { id: n.id, args: { id: n.args.id } } : null;
}
/** The label of that press (rows: the My sounds rows, for Finish sending's title). */
export function step4NextLabel(next, rows = []) {
  if (!next) return '';
  if (next.id === 'addsound.check') return 'Check the Orba';
  if (next.id === 'addsound.resume') {
    const r = (rows || []).find(x => x.id === next.args?.id);
    if (!r) return RESUME_LABEL.stopped;
    return r.source === 'connect' ? `${connectResumeName(r.title)}…` : `Finish sending ${r.title}…`;
  }
  return RUNG_NEXT_NAME[next.id] || '';
}
/**
 * @deprecated kept for its test; remove in the cleanup (the new view uses screenFor).
 * The block under steps 4 and 5: 'recovery' (the steps after a stop), 'progress' (a running job,
 * across both) or 'split' (step 4's text | step 5's text). A check run while latched keeps the steps
 * on screen. Once the latch is clear (the next press is no longer Check the Orba), the steps stay only
 * until another job's result is there to read, or a load waits for Keep or Put back (undecided): then
 * steps 4 and 5 say those, and the stopped sound's Finish press waits in step 4's side slot (T).
 */
export function outMode(job = {}, recovery = null, { undecided = false } = {}) {
  const running = !!job.phase && job.phase !== 'idle';
  if (recovery && (!running || (job.phase === 'checking' && job.kind === 'check'))) {
    const latched = recovery.next?.id === 'addsound.check';
    if (latched || running || (!undecided && (!job.kind || job.kind === 'check'))) return 'recovery';
  }
  if (running) return 'progress';
  return 'split';
}
/**
 * The first-time step that is up now, or null. A step that asks (First time 4 waits for its answer)
 * comes first, and First time 5 once First time 4 is over: after a restart First time 1 is not
 * passed yet, but the answer and the way back must still be on screen. Else the first step not
 * passed and not failed for good.
 */
export function currentRung(rungs) {
  return rungUpNow(rungs);   // the engine's rule, shared with "where am I" and the close question
}
const RUNG_WORD = Object.freeze({ passed: 'Done', ready: 'Ready', running: 'Running', failed: 'Did not pass', failedForGood: 'Did not work', locked: 'Not yet' });
// A lock that no later step opens: the test tone failed on this Orba, or INCEPTION is not on this PC.
const LOCKED_FOR_GOOD = new Set([TONE_FAILED_LOCK_TEXT, NO_INCEPTION_TEXT]);
/** A first-time step's state in one or two words ("Cannot run" for a lock no other step opens). */
export const rungWord = (step, required = true) => (!required ? 'Not needed' : step?.ask ? 'Your answer'
  : step?.state === 'locked' && LOCKED_FOR_GOOD.has(step.why) ? 'Cannot run' : RUNG_WORD[step?.state] || '');

/**
 * The First time panel's three presses (each { id, label } or null): main is the step that is up now
 * (its stock-Bass press first, while INCEPTION is the Bass); left and right are "I played some notes
 * and heard the test tone" and "It did not sound right" while First time 4 waits for that answer, and
 * the left one is "Use the stock Bass now" while the test tone is the Bass and First time 5 cannot
 * run (stockNow: that action is available). "Start the first-time checks again" is never one of them
 * (it is under the Help text): a second press on an answer must never reach it.
 */
export function firstButtons(rungs = {}, { stockNow = false, decision = null } = {}) {
  const cur = currentRung(rungs);
  const pre = cur?.preAction && (cur.state === 'ready' || cur.state === 'failed') ? cur.preAction : null;
  const main = cur ? (pre ? { id: pre.action, label: `${pre.title}…` } : { id: cur.action, label: `${cur.title}…` }) : null;
  const ask = cur?.ask || null;
  const left = ask?.[0] ? { id: ask[0].action, label: ask[0].title }
    : decision === 'rung' && stockNow ? { id: 'addsound.stockNow', label: 'Use the stock Bass now…' } : null;
  const right = ask?.[1] ? { id: ask[1].action, label: ask[1].title } : null;
  return { cur, pre, main, left, right };
}
/** Steps 4 and 5 once the test tone failed on this Orba: the engine's reason for a send or load (A). */
export { TONE_FAILED_STEPS_TEXT };
/**
 * Step 5's text while a new sound is undecided and the in-app put back cannot run (the stock Bass is
 * shown instead). why is that put back's reason; its own "use the stock Bass" ending is left out,
 * because this text ends with it (J).
 */
export function stockStep5Text(ll = {}, why = '', { lead = true } = {}) {
  const reason = dropDot(String(why || '').replace(/\s*(Or use|Use) the stock Bass (now|instead)\.$/, ''));
  const back = !ll.bassBefore ? 'The old Bass is not known.' : reason ? `Putting ${ll.bassBefore} back cannot run now: ${reason}.` : `Putting ${ll.bassBefore} back cannot run now.`;
  // lead: false leaves out the first sentence where the title says it (DECIDE: "X is your Bass now").
  return `${lead ? `${ll.title} is your Bass sound now. ` : ''}${back} Use the stock Bass, or keep ${ll.title}.`;
}
/** The My sounds row button for the chosen row: what it runs and says, by the row's state. */
export function rowAction(row) {
  if (!row) return { id: 'addsound.resume', label: RESUME_LABEL.stopped };
  const k = row.stateKey;
  if (k === 'onorba' || k === 'bass' || k === 'failed') return { id: 'addsound.verify', label: verifyLabel(row.title) };
  if (row.source === 'connect') return { id: 'addsound.resume', label: `${connectResumeName(row.title)}…` };
  if (k === 'pc') return { id: 'addsound.resume', label: RESUME_LABEL.pc };
  return { id: 'addsound.resume', label: RESUME_LABEL.stopped };
}

// =====================================================================================================
// The fixed grid (§2): rectangles in --u units, frame-relative. The source of truth for the CSS.
// =====================================================================================================

const rect = (x, y, w, h) => Object.freeze({ x, y, w, h });
/** The frame: 104u x 62u (832 x 496 px at the compact 8 px unit). */
export const FRAME = rect(0, 0, 104, 62);
/** The 10 persistent spot buttons, made once in mount() and never moved or resized. */
export const SPOTS = Object.freeze({
  stop: rect(84, 0, 20, 8),
  ans0: rect(0, 26, 50, 10),
  ans1: rect(54, 26, 50, 10),
  alt: rect(0, 40, 50, 12),
  main: rect(54, 40, 50, 12),
  back: rect(0, 54, 20, 8),
  sounds: rect(22, 54, 20, 8),
  help: rect(44, 54, 14, 8),
  report: rect(60, 54, 22, 8),
  where: rect(84, 54, 20, 8),
});
export const SPOT_NAMES = Object.freeze(Object.keys(SPOTS));
/** The two answer spots: never the automatic focus, never what Enter on the frame presses. */
export const ANSWER_SPOTS = Object.freeze(['ans0', 'ans1']);
/**
 * Spots whose meaning changes with the screen: the arm guard covers them (plus extras and cells). Back
 * is one of them: where it goes changes with the screen, so a double click never goes back two levels.
 */
export const ARMED_SPOTS = Object.freeze(['main', 'alt', 'ans0', 'ans1', 'back']);
/** Extras whose meaning never changes (Help's topic paging): the arm guard leaves them out. */
export const UNARMED_EXTRAS = Object.freeze(['helpPrev', 'helpNext']);
/**
 * The bar spots: a refused one is hidden, never dimmed. Only Main and an answer that waits for a moment
 * (the 3 s wait, a Bass sound that is loading: the answer is marked timed) are shown refused (G1).
 */
export const BAR_SPOTS = Object.freeze(['back', 'sounds', 'help', 'report', 'where']);
/** The areas (not persistent buttons). A screen names one in `slot`; the rectangle is only here. */
export const AREAS = Object.freeze({
  kicker: rect(0, 0, 82, 3),
  title: rect(0, 3, 82, 5),
  text: rect(0, 9, 104, 10),
  result: rect(0, 19.5, 104, 5.5),
  extras: rect(0, 26, 104, 10),
  facts: rect(0, 36, 104, 3.5),
  block: rect(0, 9, 104, 16),            // CHECKLIST: text and result as one block
  filters: rect(0, 9, 104, 8),
  ...Object.fromEntries([0, 1, 2, 3, 4, 5].map(i => [`filter${i}`, rect(Math.round(i * 17.6 * 10) / 10, 9, 16, 8)])),
  cell0: rect(0, 18, 40, 8), cell1: rect(42, 18, 40, 8), cell2: rect(0, 27, 40, 8), cell3: rect(42, 27, 40, 8),
  // The list's message: over the whole cell area while no cell is shown (looking); beside cell0 when the
  // folder has no files, because cell0 then holds "Open the Sounds to add folder" (never covered).
  listMsg: rect(0, 18, 82, 17),
  emptyMsg: rect(42, 18, 40, 17),
  prev: rect(84, 18, 20, 8), next: rect(84, 27, 20, 8),
  count: rect(0, 9, 62, 8), folder: rect(64, 9, 18, 8),
  helpBox: rect(0, 9, 104, 16.5),
  bar: rect(0, 27, 104, 3), barLine: rect(0, 31, 104, 3),
  // the screens' own extras (8u tall, at y 26u)
  edInput: rect(0, 26, 40, 8), edLower: rect(42, 26, 19, 8), edHigher: rect(63, 26, 19, 8), edDetected: rect(84, 26, 20, 8),
  sendEdit: rect(0, 26, 50, 8),
  trash: rect(0, 26, 30, 8),
  // Help's topic paging sits in the Alt rectangle (HELP has no Alt): never under ans0, where "I heard the
  // test tone" (no confirm) is while Setup 4 waits, so a click remembered from Help never answers.
  helpPrev: rect(0, 40, 24, 12), helpNext: rect(26, 40, 24, 12), helpReset: rect(54, 26, 50, 8),
});
/** Presses on the screen's own spots are dropped this long after the screen changed (§2.6). */
export const SCREEN_ARM_MS = 700;
/** Actions whose refusal depends on the button's own row (eng.whyNot(id, args)). */
export const OWN_ARGS = new Set(['addsound.resume', 'addsound.load', 'addsound.verify']);
/** Every action that changes the Orba. Each one opens the engine's own confirm first. */
export const CONFIRMED_IDS = Object.freeze(['addsound.send', 'addsound.resume', 'addsound.load', 'addsound.rungInstall', 'addsound.rungStock',
  'addsound.rungKnownLoad', 'addsound.rungLoad', 'addsound.rungPutBack', 'addsound.putBack', 'addsound.stockNow', 'addsound.keep']);
/** The screens with the fixed "Save a problem report…" spot (the R cards of §4). */
export const REPORT_SCREENS = Object.freeze(['s1', 's1noinc', 'mismatch', 's2', 's3stock', 's3', 's4', 's5', 'setupnote', 'tonefailed', 'layout', 'answer', 'decide',
  'soundfailed', 'finish', 'checklist', 'orbawait', 'stop', 'help']);
const REPORT_ON = new Set(REPORT_SCREENS);
const BAR = Object.freeze({ back: 'Back', sounds: 'My sounds', help: 'Help', report: 'Save a problem report…', where: 'Where am I?' });

const act = (label, id, args = null, o = {}) => ({ label, id, ...(args ? { args } : {}), ...o });
const wz = (label, name, args = null, o = {}) => ({ label, wz: name, ...(args ? { args } : {}), ...o });
const backTo = place => wz(BAR.back, 'place', { place });

// =====================================================================================================
// Facts line (§3.2): the short words of the automatic checks that passed
// =====================================================================================================

/** The checklist kind of a press (NEEDS_FOR / TICK_NEEDS keys). */
const KIND_OF = Object.freeze({
  'addsound.rungInstall': 'rungSend', 'addsound.rungLoad': 'rungLoad', 'addsound.send': 'send', 'addsound.resume': 'resume', 'addsound.load': 'load',
  'addsound.rungVerify': 'putBack', 'addsound.rungKnownLoad': 'putBack', 'addsound.rungPutBack': 'putBack', 'addsound.putBack': 'putBack',
  'addsound.verify': 'putBack', 'addsound.rungStock': 'putBack', 'addsound.stockNow': 'putBack',
});
export const kindOf = id => KIND_OF[id] || null;
// The words the line shows. "No stop to check" and "Nothing else busy" are left out: a stop or a busy
// part of the app has its own screen, so on the line they would only push the useful words out.
const FACT_ORDER = Object.freeze(['usb', 'control', 'battery', 'connect', 'backup', 'space']);
const SHORT = {
  usb: () => 'USB connected',
  control: () => 'Control on',
  battery: (it, s) => { const b = s?.device?.state?.battery; return b == null ? 'Battery not read' : `Battery ${b} %`; },
  connect: () => 'Connect closed',
  // Short on purpose: the whole line must fit on one line at every target size (step 9 shots).
  backup: (it, s) => {
    const b = s?.addSound?.checklist?.backup;
    if (b?.simulated) return 'Backup not needed';
    const d = b?.completedAt ? new Date(b.completedAt) : null;
    return d && !Number.isNaN(d.getTime()) ? `Backup ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Backup on this PC';
  },
  space: (it, s) => { const used = Number(s?.addSound?.checklist?.spaceUsed) || 0; return `${Math.max(0, Math.floor((SPACE_LIMIT - used) / 1e6))} MB free`; },
};
/** The short words of the automatic checks that passed and that a press of this kind needs ('' if none). */
export function factWords(kind, s = {}) {
  const auto = s?.addSound?.checklist?.auto || [];
  if (!kind) return '';
  return FACT_ORDER.map(id => auto.find(x => x.id === id)).filter(it => it && it.ok && it.needsFor?.[kind]).map(it => SHORT[it.id](it, s)).join(' · ');
}
/** The line above the big buttons: "Ready: USB connected · Control on · …" for a press of this kind. */
export function facts(kind, s = {}, prefix = 'Ready: ') {
  const w = factWords(kind, s);
  return w ? `${prefix}${w}` : '';
}

// =====================================================================================================
// Help topics (§6.1)
// =====================================================================================================

const AWAIT_HELP = 'Until you answer, this app loads no other sound. Do not pick another Bass sound on the Orba either: then Setup 4 cannot pass.';
// ANSWER's own last two sentences: Help's "What to do now" leaves them out, because AWAIT_HELP says them (and more).
const ANSWER_AWAIT = 'Until you answer, this app loads no other sound. Do not pick another Bass sound on the Orba.';
const rangeOf = env => (typeof env?.rangeText === 'function' ? env.rangeText() : env?.rangeText) || '';
// "from F#0 to F#3" when the range is known; the engine's stand-in ("the low Bass notes") reads as plain words.
const rangeLine = env => { const rg = String(rangeOf(env)).trim(); return /\S to \S/.test(rg) ? `The note must be from ${rg} (about 23 to 180 Hz).` : 'The note must be a low Bass note (about 23 to 180 Hz).'; };
const topic = (key, title, text) => Object.freeze({ key, title, text });
/**
 * A where line said on Help: its "Press Enter for X." / "Press Enter to Y." become "Press Enter to go back, then
 * press Enter again for X.". Esc on Help only closes Help (J1), so a job's "Press Esc to stop after this file."
 * names the Stop spot instead, which Help keeps at the top right while a sound is sent.
 */
export const onHelp = line => String(line || '').replace(/\bPress Enter (for|to) /g, 'Press Enter to go back, then press Enter again $1 ')
  .replace(/\bPress Esc to stop after this file\./g, 'To stop after this file, press Stop after this file at the top right.')
  .replace(/\bEsc stops it after the file it is on\./g, 'Stop after this file stops it after the file it is on.');
/**
 * The 10 Help topics, in order. text({ s, env, behind }) -> the topic's text; behind is the screen
 * behind Help (the 'now' topic says its where line).
 */
export const HELP_TOPICS = Object.freeze([
  topic('now', 'What to do now', ({ s, env, behind }) => {
    // The screen behind, without "Simulated Orba." (Help's own kicker row and where line say that once).
    // Its "Press Enter for X" is said as it is true on Help: Enter here goes back first (G4).
    const line = behind ? onHelp(where({ ...behind, mock: false }, s, { ...env, flags: { ...(env?.flags || {}), mock: false } })) : '';
    const awaiting = !!s?.addSound?.rungs?.awaitingHeard;
    // A sentence is never said twice: the question screen's own "Until you answer…" goes, AWAIT_HELP says it.
    return [awaiting ? line.replace(ANSWER_AWAIT, '').replace(/\s+/g, ' ').trim() : line, awaiting ? AWAIT_HELP : ''].filter(Boolean).join(' ');
  }),
  topic('pick', 'What sound to pick', ({ env }) => `Pick one low note that rings for 1 to 5 seconds: a bass note, a sub-bass sound, a low synth note or a low hum. Not a song, a drum loop, chords, talking or a high note. ${rangeLine(env)} WAV works best. Silence at the start and end is cut, and at most 20 seconds is used. Not sure? Try a starter sound.`),
  topic('checks', 'Checks before a send', ({ s }) => {
    const cl = s?.addSound?.checklist || {};
    const lines = (cl.auto || []).map(it => `${it.label}: ${it.ok ? 'yes' : 'no'}. ${it.detail || ''}${it.id === 'space' ? ' Sounds moved to the Recycle Bin still count.' : ''}`.trim());
    const st = cl.tick?.statements?.length === TICK_STATEMENTS.length ? cl.tick.statements : TICK_STATEMENTS;
    return [...lines, `You check these four: ${st.map((t, i) => `${i + 1}. ${t}`).join(' ')}`].join('\n');
  }),
  topic('stop', 'If sending stops early', () => 'Keep the Orba plugged in and wait 10 seconds. Then press Check the Orba. Unplug the USB cable only when the app asks you to. When the check has passed, press Finish sending: files already on the Orba are checked, not sent again.'),
  topic('restart', 'If the Orba keeps restarting', () => 'This can happen after a new sound is loaded. Let each restart finish, and do not load that sound again. To switch the Orba off, hold Volume down and Power together for 15 seconds. No fix is known for an Orba that keeps restarting. The backups on this PC (the Orba backup, the copy of INCEPTION in the Artiphon folder, and My sounds) cannot repair it. Press Save a problem report at the bottom.'),
  topic('update', 'After an Orba update', ({ s, env }) => {
    const r = s?.addSound?.rungs || {};
    if (!r.required) return 'After an update of a real Orba, the five setup steps are done again. They are not needed on the simulated Orba.';
    const failed = !!(r.toneFailed || r.failedForGood);
    // "Start the setup again" is under this text only while the engine allows it (a refused one is gone,
    // §2.6): then the text says so, and why, so it never names a button that is not there (H3).
    const why = !failed && typeof env?.whyNot === 'function' ? env.whyNot('addsound.rungReset') || null : null;
    // Once the test tone failed, the topic says what happened first (unplugged, closed, your answer…).
    const reason = failed ? toneFailedReason(r.toneFailedWhy) : '';
    return why ? `${updateHelpText(false)} That button is not shown now. ${sentence(why)}` : [reason, updateHelpText(failed)].filter(Boolean).join(' ');
  }),
  topic('space', 'Space on your Orba', () => 'This app puts at most 200 MB of sounds on your Orba. It counts every sound it has put there, also a send that stopped part way. A sound you move to the Recycle Bin still counts: its files stay on the Orba, and this app cannot remove them. Checks before a send shows how much is used.'),
  topic('backups', 'What is on this PC', ({ s }) => {
    const a = s?.addSound || {};
    const bk = a.checklist?.backup;
    const when = bk?.completedAt ? new Date(bk.completedAt) : null;
    const bkText = !bk ? 'No complete backup of your Orba was found on this PC.' : bk.simulated ? 'The simulated Orba needs no backup.'
      : `The Orba backup on this PC is from ${when && !Number.isNaN(when.getTime()) ? when.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : 'an earlier day'}.`;
    const inc = (a.mySounds || []).some(x => x.source === 'connect' && x.fileName === INCEPTION_FILE);
    return `${bkText} ${inc ? 'A copy of INCEPTION is in the Artiphon folder on this PC.' : 'INCEPTION was not found in the Artiphon folder on this PC.'} Every sound made here is kept in My sounds (Open the folder shows it). None of these can repair an Orba that keeps restarting.`;
  }),
  topic('report', 'Problem report', () => 'Save a problem report puts the app’s recent log, the Orba’s mode changes, the state of the last transfer, the details of your sounds (not the names of your audio files), the setup steps and the checklist into a new folder on this PC. The app adds its newest 3 transfer records, which hold parts of the sound data and the names of files on the Orba. Nothing is uploaded.'),
  topic('keys', 'Keys and buttons', () => 'Enter presses the big button at the bottom right. Esc goes back, or stops a send. On Help, Esc only closes Help. I, or Where am I?, says where you are and what comes next. Stop after this file is at the top right while a sound is sent, also on Help. Space is the looper key.'),
]);
const TOPIC_KEYS = new Set(HELP_TOPICS.map(t => t.key));
const validTopic = k => (TOPIC_KEYS.has(k) ? k : null);

/** The Help topic a screen opens Help at (§6.1, "Topic per screen"). */
export function helpTopicFor(screen = {}, s = {}) {
  const k = screen?.key || '', id = screen?.id || '';
  if (k === 'stop-restart' || k === 's5-failed' || id === 'soundfailed') return validTopic(s?.addSound?.helpSection) || 'restart';
  if (id === 'stop') return 'stop';
  if (id === 'layout' || id === 'tonefailed') return 'update';
  if (id === 'files' || id === 'edit' || id === 'send') return 'pick';
  if (k === 'orbawait-space') return 'space';
  if (id === 'checklist' || id === 'orbawait') return 'checks';
  if (id === 's1noinc') return 'backups';
  return 'now';
}
/** A topic's text for the state now (the 'now' topic describes the screen behind Help). */
// The places Help can be opened from. Back and "Back to X" on Help go back there, so Help never closes My
// sounds, one sound, the file list or the name screen (§1.8); any other place is the flow.
const HELP_FROM = new Set(['flow', 'files', 'edit', 'sounds', 'sound']);
/** The place Help goes back to (V.helpFrom, set by the view when Help opens), else 'flow'. */
export const helpFrom = V => (HELP_FROM.has(V?.helpFrom) ? V.helpFrom : 'flow');
export function helpText(key, s = {}, V = {}, env = {}) {
  const t = HELP_TOPICS.find(x => x.key === key) || HELP_TOPICS[0];
  const behind = t.key === 'now' ? screenFor(s, { ...V, place: helpFrom(V) }, env) : null;
  return t.text({ s, env, behind });
}

// =====================================================================================================
// Choosing a file inside the app (§5): filters and rows
// =====================================================================================================

export const FILTERS = Object.freeze([
  Object.freeze({ key: 'starter', label: 'Starter sounds' }),
  Object.freeze({ key: 'toadd', label: 'Sounds to add' }),
  Object.freeze({ key: 'downloads', label: 'Downloads' }),
  Object.freeze({ key: 'documents', label: 'Documents' }),
  Object.freeze({ key: 'music', label: 'Music' }),
  Object.freeze({ key: 'desktop', label: 'Desktop' }),
]);
const FILTER_LABEL = Object.freeze(Object.fromEntries(FILTERS.map(f => [f.key, f.label])));
export const FILES_PAGE = 4;
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteOf = m => `${NOTES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
const dayOf = ms => { const t = new Date(Number(ms)); return Number.isFinite(Number(ms)) && !Number.isNaN(t.getTime()) ? t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''; };
/** A file's length: "1.4 s" under a minute, "12 min" from 60 s on (G4). */
export const durText = sec => { const n = Number(sec); return !Number.isFinite(n) ? '' : n >= 60 ? `${Math.round(n / 60)} min` : `${n.toFixed(1)} s`; };
/** Sort groups: WAVs of 20 s or less, then other files, then long files (over 60 s). */
const fileGroup = f => (f.ext === 'wav' && f.seconds != null && f.seconds <= 20 ? 0 : f.seconds != null && f.seconds > 60 ? 2 : 1);
/**
 * A row's key in V.tried (the problem a press on it gave this app session). A folder row's token is new
 * on every listing, so the key is what the row shows (folder, name, type, size, date): a file tried once
 * keeps its problem after the folder is listed again, until the file itself changes.
 */
export const fileKey = f => (!f ? '' : f.starter ? `starter:${f.starter}` : [f.where, f.name, f.ext, f.size, f.mtimeMs].join('|'));
/**
 * A row's problem in V.tried: { text, kind }. kind says where it came from, never its words: 'read' (the
 * file could not be read: busy, locked, only in the cloud, a timeout) can go away on a retry; every kind
 * the engine gives a file it read (empty, tooBig, tooLong, notAudio, sound) cannot (H2). A plain string
 * (an older record) is its text, of no known kind.
 */
export const triedText = t => (t == null ? null : typeof t === 'string' ? t : t.text || null);
const RETRY_KINDS = new Set(['read']);
export const canRetry = t => !!t && typeof t === 'object' && RETRY_KINDS.has(t.kind);
/**
 * J2: the main process's code for a row it no longer lists ('notListed': the token is from an older listing)
 * or a file that is not there any more ('gone'): listing the folder again helps, a retry of the row does not.
 * Main is "Look again" then. Its type and size refusals ('type', 'size') are lasting, as the engine's kinds are.
 */
const RELIST_KINDS = new Set(['notListed', 'gone']);
export const needsRelist = t => !!t && typeof t === 'object' && RELIST_KINDS.has(t.kind);
/** A problem that neither a retry nor a new listing fixes: the mark and Main move on (H2). */
export const lastingProblem = t => !!t && !canRetry(t) && !needsRelist(t);
/**
 * J3: a row whose listed length is already over the app's limit (the engine refuses a file over 10 minutes):
 * its problem is known before it is read, so the row shows it and never gets the mark or Main. The real list
 * leaves such a WAV out; another file's length is only known once it is read.
 */
export const listedProblem = f => (f && f.seconds != null && Number(f.seconds) > MAX_WAV_SECONDS ? { text: TOO_LONG, kind: 'tooLong' } : null);
/**
 * The plain words of an error from the main process: Electron puts "Error invoking remote method
 * '<channel>': Error: " in front. A message that names a path (or is empty) gives `fallback` instead.
 */
export function ipcMessage(e, fallback) {
  const bare = String(e?.message ?? e ?? '').replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '').trim();
  return !bare || /\\|[A-Za-z]:\/|['"`]\//.test(bare) ? fallback : bare.slice(0, 200);
}

/**
 * The rows of a filter, sorted (§5.2): { rows: [{ token, name, where, ext, seconds, size, line2, starter? }],
 * looking, skippedBig, truncated, error }. V.listing[key] is what the view got for that folder ({ looking:
 * true } while it asks; { error } when the folder could not be read); the starter sounds are made in the
 * renderer, so nothing is read for them.
 */
export function fileRows(V = {}, key = V.filter || 'starter') {
  if (key === 'starter') {
    return {
      rows: STARTERS.map(x => ({ token: `starter:${x.id}`, starter: x.id, name: x.name, stem: x.stem, ext: 'wav', where: 'Made by the app', seconds: x.seconds,
        size: null, mtimeMs: null, line2: `Made by the app · note ${noteOf(x.midi)} · ${x.seconds} s` })),
      looking: false, skippedBig: 0, truncated: false, error: null,
    };
  }
  const l = V.listing?.[key];
  if (!l || l.looking) return { rows: [], looking: true, skippedBig: 0, truncated: false, error: null };
  // Line 2 names the place inside the chosen folder ("In orba"; "In Downloads" for a file right in it): the
  // chosen folder is in the kicker, and the whole place ("Documents › orba") would not fit a cell's width.
  // The accessible name and Where am I? say the whole place.
  const root = FILTER_LABEL[key] || '';
  const inside = w => (root && String(w).startsWith(`${root} › `) ? String(w).slice(root.length + 3) : String(w || root));
  const rows = [...(l.files || [])]
    .sort((a, b) => fileGroup(a) - fileGroup(b) || (Number(b.mtimeMs) || 0) - (Number(a.mtimeMs) || 0))
    .map(f => ({ ...f, line2: [`In ${inside(f.where)}`, f.seconds != null ? durText(f.seconds) : '', mbText(f.size), dayOf(f.mtimeMs)].filter(Boolean).join(' · ')
      + (f.ext === 'wav' && f.seconds > 60 ? ' · long' : '') }));
  return { rows, looking: false, skippedBig: Number(l.skippedBig) || 0, truncated: !!l.truncated, error: l.error ? String(l.error) : null };
}

/**
 * Arrow keys in a 2 x 2 grid of cells (FILES and SOUNDS): -> { idx, page } or null (nothing to do).
 * Down on the bottom row goes to the next page, Up on the top row to the previous one. Never PageUp,
 * PageDown, Home, End (reserved for the user's tools) or Space (the looper key).
 */
export function gridMove(idx, key, { count = 4, page = 0, pages = 1 } = {}) {
  const i = idx | 0;
  if (key === 'ArrowRight') return i % 2 === 0 && i + 1 < count ? { idx: i + 1, page } : null;
  if (key === 'ArrowLeft') return i % 2 === 1 ? { idx: i - 1, page } : null;
  if (key === 'ArrowDown') {
    if (i < 2 && i + 2 < count) return { idx: i + 2, page };
    return i >= 2 && page < pages - 1 ? { idx: i - 2, page: page + 1 } : null;
  }
  if (key === 'ArrowUp') {
    if (i >= 2) return { idx: i - 2, page };
    return page > 0 ? { idx: i + 2, page: page - 1 } : null;
  }
  return null;
}

/**
 * What a press runs, in order: Use, Check and Send / Finish sending of a row that is not the chosen one
 * choose it first (addsound.select), so the engine's enabled rule holds (§2.6). -> [{ id, args }].
 */
export function pressPlan(b, selected = null) {
  if (!b?.id) return [];
  const out = [];
  if (OWN_ARGS.has(b.id) && b.args?.id && selected !== b.args.id) out.push({ id: 'addsound.select', args: { id: b.args.id } });
  out.push({ id: b.id, args: b.args || {} });
  return out;
}

// =====================================================================================================
// Kickers and step boxes
// =====================================================================================================

const RUNG_N = Object.freeze({ r13a: 1, r13b: 2, r13c: 3, r13d: 4, r13e: 5 });
function setupBoxes(r, nowId, all = false) {
  return RUNG_IDS.map(id => {
    const st = (r?.steps || []).find(x => x.id === id) || { state: 'locked' };
    const cls = all || st.state === 'passed' ? 'done' : id === nowId ? 'now' : st.state === 'failedForGood' ? 'bad' : '';
    return { cls, sr: all ? 'Done' : rungWord(st, true) };
  });
}
const setupKicker = (c, nowId, { all = false, suffix = '' } = {}) => ({ kicker: RUNG_N[nowId] ? `Setup ${RUNG_N[nowId]} of 5${suffix}` : 'Setup', steps: setupBoxes(c.r, nowId, all) });
const NEW_STEPS = ['Pick', 'Send', 'Use'];
const BOX_WORD = { done: 'done', now: 'now', bad: 'did not work', '': 'not yet' };
const newKicker = (n, last = 'now') => ({
  kicker: `New sound ${n} of 3`,
  steps: NEW_STEPS.map((w, i) => { const cls = i < n - 1 ? 'done' : i === n - 1 ? last : ''; return { cls, sr: `${w}: ${BOX_WORD[cls]}` }; }),
});
const plainKicker = kicker => ({ kicker, steps: null });
const words = t => String(t ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** text without its sentences that only say `same` again (a title): "The setup is done. You can…" -> "You can…". */
export const dropSentence = (text, same) => String(text ?? '').split(/(?<=[.?!])\s+/).filter(x => x && words(x) !== words(same)).join(' ').trim();

/** A step after a stop, on a line of its own: the engine's leading "Then" goes ("Then press X." -> "Press X."). */
export const stepLine = t => String(t ?? '').replace(/^Then (\w)/, (_, ch) => ch.toUpperCase());
// The result line of a setup screen (§4.1): a failed step's error, else the step after a stop, else the card's own.
function setupResult(c, mainId, own, ownCls = 'info') {
  if (c.cur?.state === 'failed') return { result: c.cur.error || c.cur.why || own, resultCls: 'bad', resultErr: true };
  if (c.rec?.next?.id === mainId) {
    const st = (c.rec.steps || []).find(x => x.state === 'now');
    if (st?.text) return { result: stepLine(st.text), resultCls: 'info' };
  }
  return { result: own, resultCls: ownCls };
}

// =====================================================================================================
// Screen cards (§4). Each returns a raw card; finish() adds the bar, the defaults and every refusal.
// =====================================================================================================

// env.now: the time now (ms, the clock of lastLoad.at and latch.endedAt), a number or a function. The
// view passes it; only a caller that passes neither gets the wall clock.
const nowOf = env => { const n = typeof env?.now === 'function' ? env.now() : env?.now; return Number.isFinite(n) ? n : Date.now(); };
function ctxOf(s, V, env) {
  const A = s?.addSound || {}, d = A.draft || {};
  return {
    s: s || {}, V: V || {}, env: env || {}, A, r: A.rungs || {}, j: A.job || {}, d, dev: s?.device || {}, ll: A.lastLoad || null, rec: A.recovery || null,
    cur: rungUpNow(A.rungs || {}), row: draftRow(A, d.nameStem), now: nowOf(env),
    bass: s?.device?.state?.bassName || 'your Bass sound',
  };
}
const isIncBass = c => norm(c.dev.state?.bassName) === norm(INCEPTION_NAME);

function NOSTART() {
  return { id: 'nostart', key: 'nostart', ...plainKicker('Add sound'), title: 'Add sound did not start', text: 'See Diagnostics.', nospots: true };
}

// ---- 4.1 one-time setup ---------------------------------------------------------------------------
function S1(c) {
  const start = !!(c.r.allPassed && !c.r.sessionChecked);
  const main = act(`${RUNG_TITLES.r13a}…`, 'addsound.rungVerify');
  return {
    id: 's1', key: start ? 's1-start' : 's1', ...(start ? plainKicker('Start-up check') : setupKicker(c, 'r13a')),
    title: 'Check INCEPTION',
    text: start ? 'Do this once each time the app starts. The app reads INCEPTION back from the Orba and compares it with the copy on this PC. Nothing is written.'
      : 'The app reads INCEPTION, your Bass sound, back from the Orba and compares every file with the copy on this PC. Nothing is written.',
    ...setupResult(c, main.id, start ? 'Then you can add your own sounds.' : 'Five short steps, once. Each one asks you first.'),
    main, facts: facts('putBack', c.s), R: true,
  };
}
function S1LOOK(c) {
  return { id: 's1look', key: 's1-look', ...setupKicker(c, c.cur?.id || 'r13a'), title: 'Check INCEPTION', text: 'Looking for INCEPTION on this PC…' };
}
function S1NOINC(c) {
  return {
    id: 's1noinc', key: 's1-noinc', ...setupKicker(c, c.cur?.id || 'r13a'), title: 'INCEPTION is not on this PC',
    text: `${NO_INCEPTION_TEXT} When it is there again, press Look again.`,
    main: wz('Look again', 'rescan'), help: 'backups', R: true,
  };
}
function MISMATCH(c) {
  return {
    id: 'mismatch', key: 'mismatch', ...setupKicker(c, 'r13a'), title: 'This Orba does not match', text: MISMATCH_TEXT,
    main: act(`${RUNG_TITLES.r13a}…`, 'addsound.rungVerify'), alt: act('Start the setup again…', 'addsound.rungReset'), R: true,
  };
}
function S2(c) {
  const main = act(`${RUNG_TITLES.r13b}…`, 'addsound.rungInstall');
  const stopped = c.A.stoppedRun?.rung === 'r13b';
  // After a stop the recovery step always names this press, so the stopped line (it says more) comes first.
  const STOPPED = 'Sending the test tone stopped part way. This finishes it: files already on the Orba are checked, not sent again.';
  return {
    id: 's2', key: 's2', ...setupKicker(c, 'r13b'), title: 'Send a test tone',
    text: 'The app puts a short test tone on your Orba and reads every file back to check it. Nothing is loaded. The test tone stays on the Orba; this app cannot remove it.',
    ...(stopped && c.cur?.state !== 'failed' ? { result: STOPPED, resultCls: 'info' }
      : setupResult(c, main.id, 'Setup 1 passed: INCEPTION on your Orba matches the copy on this PC.')),
    main, facts: facts('rungSend', c.s), R: true,
  };
}
/**
 * F14: a Bass sound that loads through the library (the stock Bass: no job, so no RUN screen covers it).
 * The result line says what loads, and Main waits for it: shown dimmed with that reason (a wait that ends
 * by itself), so the where line says it cannot run yet, never "Press Enter for" it.
 */
function libBusy(X, c) {
  const line = LIB_BUSY[c.V.libLoad]?.(c.ll || {}) || null;
  return line && X.main ? { ...X, result: line, resultCls: 'info', resultErr: false, main: { ...X.main, why: line, timed: true } } : X;
}
function S3STOCK(c) {
  const main = act(`${RUNG_STOCK_TITLE}…`, 'addsound.rungStock');
  return libBusy({
    id: 's3stock', key: 's3stock', ...setupKicker(c, 'r13c', { suffix: ' · part 1 of 2' }), title: 'Use the stock Bass for a moment',
    text: 'INCEPTION is your Bass sound now. The app loads Orba 2 Bass, a sound that came with your Orba, so the next step can load INCEPTION with the app’s own steps.',
    ...setupResult(c, main.id, 'Setup 2 passed: the test tone is on your Orba and every file was checked.'),
    main, facts: facts('putBack', c.s), R: true,
  }, c);
}
function S3(c) {
  const main = act(`${RUNG_TITLES.r13c}…`, 'addsound.rungKnownLoad');
  return {
    id: 's3', key: 's3', ...setupKicker(c, 'r13c'), title: 'Load INCEPTION',
    text: 'The app loads INCEPTION, a sound your Orba has played before, with its own load steps. Then INCEPTION is the way back for the next step.',
    ...setupResult(c, main.id, 'Setup 2 passed: the test tone is on your Orba and every file was checked.'),
    main, facts: facts('putBack', c.s), R: true,
  };
}
function S4(c) {
  const main = act(`${RUNG_TITLES.r13d}…`, 'addsound.rungLoad');
  return {
    id: 's4', key: 's4', ...setupKicker(c, 'r13d'), title: 'Use the test tone as your Bass',
    text: 'This is the first time the app loads a sound it made on your Orba. Then you play a few notes and say if you heard the test tone.',
    ...setupResult(c, main.id, 'The next window has a warning. Read it before you say yes.', 'warn'),
    main, facts: facts('rungLoad', c.s), R: true,
  };
}
function S5(c) {
  const failed = !!c.r.failedForGood;
  const inc = isIncBass(c);
  const main = act(`${RUNG_TITLES.r13e}…`, 'addsound.rungPutBack');
  const fb = firstButtons(c.r, { stockNow: !!c.env.isEnabled?.('addsound.stockNow'), decision: c.ll?.decision ?? null });
  const alt = fb.left?.id === 'addsound.stockNow' ? act('Use the stock Bass now…', 'addsound.stockNow') : null;
  const key = failed ? 's5-failed' : 's5';
  // F5: why the test tone counts as not working (unplugged, the app closed, your answer…), said first.
  const reason = failed ? toneFailedReason(c.r.toneFailedWhy) : '';
  const text = failed
    ? [reason, inc ? 'INCEPTION is your Bass sound already. The app checks it once, then the setup ends.' : 'This app will not load a sound it made on this Orba again. Put INCEPTION back now, so your Orba is as it was.'].filter(Boolean).join(' ')
    : (inc ? 'INCEPTION is your Bass sound already. This only checks it. Nothing is written.' : 'The app loads INCEPTION again, so your Orba is as it was.');
  return libBusy({
    id: 's5', key, ...setupKicker(c, 'r13e'), title: failed ? 'The test tone did not work' : 'Put INCEPTION back', text,
    ...setupResult(c, main.id, failed ? 'If the Orba keeps restarting, let each restart finish. Help says what to do.'
      : 'Setup 4 passed: the test tone works. This is the last setup step.', failed ? 'bad' : 'info'),
    main, alt, facts: facts('putBack', c.s), R: true, help: failed ? helpTopicFor({ key }, c.s) : 'now',
  }, c);
}
function SETUPNOTE(c, cur) {
  const restart = String(cur?.why || '').includes(RESTART_TEXT);
  const base = cur && RUNG_TITLES[cur.id] ? RUNG_TITLES[cur.id].replace(/^Setup \d: /, '') : 'Setup';
  return {
    id: 'setupnote', key: 'setupnote', ...(cur ? { ...setupKicker(c, cur.id), kicker: 'Setup' } : plainKicker('Setup')),
    title: restart ? 'Close the app and start it again' : base, text: restart ? withoutRestart(cur.why) : cur?.why || c.r.message || LOCKED_TEXT, R: true,
  };
}
function TONEFAILED(c) {
  return {
    id: 'tonefailed', key: 'tonefailed', ...plainKicker('Setup ended'), title: 'Your own sounds stay off on this Orba',
    text: 'The test tone did not work on this Orba, so this app does not send or load your own sounds here. Sounds from Artiphon Connect and the stock sounds still load on the Sounds screen.',
    // F5: what happened, so an unplug or a close is never taken for the Orba refusing the sound.
    result: toneFailedReason(c.r.toneFailedWhy), resultCls: 'info',
    // "Read why" is the topic that says why: never a topic the engine left in helpSection (F7).
    main: act('Go to the Sounds screen', 'view.sounds'), alt: wz('Read why', 'help', { topic: 'update' }), help: 'update', R: true,
  };
}
function LAYOUT(c) {
  return {
    id: 'layout', key: 'layout', ...plainKicker('Setup'), title: 'Your Orba has changed',
    text: 'It may have been updated. Do the five setup steps again before you send or load your own sounds. Starting again changes nothing on the Orba.',
    main: act('Start the setup again…', 'addsound.rungReset'), help: 'update', R: true,
  };
}
function SETUPDONE(c) {
  return {
    id: 'setupdone', key: 'setupdone', ...setupKicker(c, 'r13e', { all: true }), title: 'Setup is done',
    text: 'Your Orba is ready for your own sounds. Each time the app starts, it checks INCEPTION once first.',
    // The engine's message starts "The setup is done.": the title says that, so the line leaves it out (G4).
    result: dropSentence(c.r.message, 'Setup is done'), main: wz('Add a sound', 'setupDone'),
  };
}
function setupScreen(cur, c) {
  if (cur.state === 'locked' && cur.why === 'Looking for INCEPTION on this PC…') return S1LOOK(c);
  if (cur.state === 'locked' && cur.why === NO_INCEPTION_TEXT) return S1NOINC(c);
  if (cur.state === 'locked') return SETUPNOTE(c, cur);
  switch (cur.id) {
    case 'r13a': return gated(S1(c), c.s, c.env);
    case 'r13b': return gated(S2(c), c.s, c.env);
    case 'r13c': return gated(cur.preAction ? S3STOCK(c) : S3(c), c.s, c.env);
    case 'r13d': return gated(S4(c), c.s, c.env);
    case 'r13e': return gated(S5(c), c.s, c.env);
    default: return SETUPNOTE(c, cur);
  }
}

// ANSWER: Setup 4's question. The answers are the two buttons above Main; Main only says what to do,
// so a stray Enter or a click held on the Main spot never answers for the user.
// The 3 s wait's own line: the text says "Play a few notes" already, so the wait says only that it ends.
export const ANSWER_READY_SOON = 'The answers are ready in a moment.';
function ANSWER(c) {
  const at = Number(c.ll?.at) || 0;
  const waiting = !!c.ll && c.now < at + KEEP_WAIT_MS;
  const heardWhy = c.env.whyNot('addsound.rungHeard') || null;
  const notWhy = c.env.whyNot('addsound.rungNotRight') || null;
  // G1: an answer refused for a reason that is not the wait is hidden (finish), and the line says why.
  const refusedLine = [heardWhy, notWhy && notWhy !== heardWhy ? notWhy : null].filter(Boolean).map(sentence).join(' ');
  // Esc never names a hidden answer: with one hidden, it says why and names the one on screen (once).
  const shownName = waiting || !!heardWhy === !!notWhy ? null : heardWhy ? NOT_RIGHT_TITLE : HEARD_TITLE;
  const oneHidden = shownName && (refusedLine.includes(shownName) ? refusedLine : `${refusedLine} Or press ${shownName}.`);
  return {
    id: 'answer', key: waiting ? 'answer-wait' : 'answer', ...setupKicker(c, 'r13d'), title: 'Did you hear the test tone?',
    text: `Play a few notes with the Bass part now. Then choose one of the two answers. ${ANSWER_AWAIT}`,
    result: waiting ? ANSWER_READY_SOON : refusedLine || '“It did not sound right” cannot be undone.', resultCls: !waiting && refusedLine ? 'warn' : 'info',
    ans0: act(HEARD_TITLE, 'addsound.rungHeard', null, waiting ? { why: ANSWER_READY_SOON, timed: true } : { why: heardWhy }),
    ans1: act(`${NOT_RIGHT_TITLE}…`, 'addsound.rungNotRight', null, { confirm: 'notRight', ...(waiting ? { why: ANSWER_READY_SOON, timed: true } : { why: notWhy }) }),
    main: act('Say what to do', 'addsound.say'),
    // The answers by their own names (one name for one thing); none shown: what the line says.
    esc: 'say', escSay: !waiting && heardWhy && notWhy ? refusedLine : oneHidden || `Choose one answer: ${HEARD_TITLE}, or ${NOT_RIGHT_TITLE}.`,
    soundsWhy: AWAIT_HEARD_TEXT, R: true, repaintAt: waiting ? at + KEEP_WAIT_MS : null,
  };
}

// ---- 4.2 adding a sound ---------------------------------------------------------------------------
const FILE_HINT = 'Pick one low note that rings for 1 to 5 seconds, like a bass note. Not songs, drums or talking.';
const READING = 'Reading the file…';
function FILES(c) {
  const { V, d } = c;
  const key = FILTER_LABEL[V.filter] ? V.filter : 'starter';
  const label = FILTER_LABEL[key];
  const { rows, looking, skippedBig, error } = fileRows(V, key);
  const pages = Math.max(1, Math.ceil(rows.length / FILES_PAGE));
  const page = clamp(V.page | 0, 0, pages - 1);
  const on = rows.slice(page * FILES_PAGE, page * FILES_PAGE + FILES_PAGE);
  const fi = clamp(V.focusIdx | 0, 0, Math.max(0, on.length - 1));
  const focused = on[fi] || null;
  const reading = d.phase === 'reading' || !!V.reading;
  const empty = !looking && !rows.length;
  const key2 = reading ? 'files-reading' : looking ? 'files-looking' : empty ? 'files-empty' : 'files';
  // A row's problem: the one a press on it gave this app session, else one its listed length shows (J3).
  const triedOf = f => (f ? V.tried?.[fileKey(f)] || listedProblem(f) : null);
  const problemOf = f => triedText(triedOf(f));
  // H2: the row Main uses. The focused row, unless its problem will not go away on a retry or a new listing
  // (too long, too short, not audio, too big, not a sound file): then the next row on this page with no known
  // problem, and none when every other row has one. The row being read is the one Main waits for.
  const readAt = V.reading ? on.findIndex(f => f.token === V.reading) : -1;
  let use = fi;
  if (readAt >= 0) use = readAt;
  else if (focused && lastingProblem(triedOf(focused))) {
    use = -1;
    for (let n = 1; n < on.length; n++) { const i = (fi + n) % on.length; if (!triedOf(on[i])) { use = i; break; } }
  }
  const useRow = use >= 0 ? on[use] || null : null;
  const retry = !!useRow && canRetry(triedOf(useRow));
  // J2: the row is no longer in the main process's list (or not there at all): Main lists the folder again.
  const relist = !!useRow && needsRelist(triedOf(useRow)) && key !== 'starter';
  const cells = [0, 1, 2, 3].map(i => {
    const f = on[i];
    if (!f) return null;
    const tried = problemOf(f);
    // current: the row Main uses (F3): the view marks it (a thick border, aria-current), also while the
    // focus is on Main or a filter, and while its file is read. focused: the row the keyboard is on.
    // A row's problem is its line 2 (in two lines, so a long one is not cut) and part of its name for a screen reader.
    // The accessible name says what the row shows: its place ("made by the app" for a starter), then line 2's
    // facts (note, length, size, date), then the problem it gave.
    const facts2 = String(f.line2 || '').split(' · ').slice(1).join(', ');
    const aria = `${f.name}, ${f.starter ? 'made by the app' : `in ${f.where}`}${facts2 ? `, ${facts2}` : ''}${tried ? `. ${sentence(tried)}` : ''}`;
    return { label: f.name, sub: V.reading === f.token ? 'Reading…' : tried || f.line2, cls: tried ? 'warn' : '', aria,
      wz: 'useRow', args: { token: f.token }, why: reading ? READING : null, focused: i === fi, current: i === use };
  });
  // The empty folder's one cell: in the Tab order (focused), so the keyboard reaches it.
  if (empty) cells[0] = wz('Open the Sounds to add folder', 'openToAdd', null, { sub: 'Documents › Orba 2 Studio', aria: 'Open the Sounds to add folder', why: reading ? READING : null, focused: true });
  const msg = looking ? 'Looking for sound files…'
    : empty ? `${error ? sentence(error) : `No sound files were found in ${label}.`} Put files in Documents › Orba 2 Studio › Sounds to add, or try a starter sound.` : '';
  const prev = page > 0 ? wz('Previous page', 'filesPage', { dir: -1 }, { slot: 'prev' }) : null;
  const next = page < pages - 1 ? wz('Next page', 'filesPage', { dir: 1 }, { slot: 'next' }) : null;
  // H2: no row on this page can be used (each one has a problem a retry does not fix): Main opens "Other
  // file…", and the Alt that does the same is gone (one spot for one thing).
  const otherMain = !empty && !looking && !useRow;
  const main = empty ? wz('Look again', 'relist', { key }, reading ? { why: READING } : {})
    : looking ? wz(focused ? `Use ${focused.name}` : 'Use a sound', 'useRow', null, { why: reading ? READING : 'Looking for sound files…' })
      : otherMain ? act('Other file…', 'addsound.pick')
        // J2: the row is no longer listed: Main lists the same folder again (its rows get new tokens).
        : relist ? wz('Look again', 'relist', { key }, reading ? { why: READING } : {})
        // The row gave a problem a retry can fix: Main tries it again, and says so (G4).
          : wz(`${retry ? 'Try' : 'Use'} ${useRow.name}${retry ? ' again' : ''}`, 'useRow', { token: useRow.token }, reading ? { why: READING } : {});
  const dropErr = d.phase === 'error' && !V.fromList;
  const filesWord = plural(rows.length, 'file');
  const placeOf = f => [f.name, f.where, f.seconds != null ? durText(f.seconds) : ''].filter(Boolean).join(', ');
  // The focused row, said with the problem it gave when it was tried (its line 2 shows that instead); then
  // what Enter does: use it, try it again, use the row Main moved to, or Other file.
  const at = focused ? placeOf(focused) + (problemOf(focused) ? `: ${dropDot(problemOf(focused))}` : '') : '';
  // The Enter sentence alone (enterSay on the screen): Where am I? with the focus on another button takes
  // exactly it out, also when a name or "1.5 s" in it has a dot.
  const enterOnly = otherMain ? 'Press Enter for Other file.'
    : relist ? `Press Enter to look again in ${label}.`
      : use !== fi ? `Press Enter to use ${placeOf(useRow)}.`
        : `Press Enter to ${retry ? 'try it again' : 'use it'}.`;
  const enterSay = otherMain ? `No other file on this page can be used. ${enterOnly}${next ? ' Or press Next page.' : prev ? ' Or press Previous page.' : ''}`
    : `${enterOnly} Or press Other file.`;
  const factsLine = dropErr ? `${d.source?.name || 'This file'}: ${d.error || 'it could not be read.'}` : FILE_HINT;
  // A file that could not be read is said again by Where am I? (its only place on screen is the facts line).
  const errSay = dropErr ? ` ${sentence(factsLine)}` : '';
  // The file being read: a row of the list, else the one dropped or chosen with Other file….
  const readName = !reading ? '' : rows.find(r => r.token === V.reading)?.name || d.source?.name || '';
  return {
    id: 'files', key: key2, ...newKicker(1),
    kicker: `New sound 1 of 3 · ${label}, page ${page + 1} of ${pages}${skippedBig > 0 ? ` · ${plural(skippedBig, 'big file')} not shown` : ''}`,
    title: 'Choose a sound',
    list: {
      filters: FILTERS.map((f, i) => wz(f.label, 'filter', { key: f.key }, { slot: `filter${i}`, checked: f.key === key })),
      // msgSlot: the message's area (listMsg while looking; emptyMsg beside "Open the Sounds to add folder").
      cells, msg, msgSlot: msg ? (empty ? 'emptyMsg' : 'listMsg') : null,
      // A page spot that cannot be used is gone, never dimmed (F1).
      prev, next,
      page, pages, focusIdx: fi, filter: key,
    },
    facts: factsLine, factsCls: dropErr ? 'warn' : '',
    main, alt: otherMain ? null : act('Other file…', 'addsound.pick'),
    back: d.phase === 'ready' ? backTo('flow') : null, help: 'pick',
    // While a file is read nothing but Other file… can be pressed: the line says so, never "Press Enter".
    sayLine: reading ? `Choose a sound.${errSay} ${label}. ${readName ? `Reading ${readName}…` : READING} Or press Other file.`
      : looking ? `Choose a sound.${errSay} ${label}: ${msg} Or press Other file.`
        // The empty folder: what Enter does (Look again) and the folder button beside the message.
        : msg ? `Choose a sound.${errSay} ${label}: ${msg} Press Enter to look again. Or press Open the Sounds to add folder, or Other file.`
        : `Choose a sound.${errSay} ${label}, page ${page + 1} of ${pages}, ${filesWord}. ${at}. ${enterSay}`,
    enterSay: reading || looking ? '' : msg ? 'Press Enter to look again.' : enterOnly,
  };
}

const shiftText = sh => (sh ? `${plural(Math.abs(sh), 'semitone')} ${sh < 0 ? 'lower' : 'higher'} than detected` : 'as detected');
const hearBtn = c => (c.A.hearing ? act('Stop hearing', 'addsound.hearStop', null, { icon: 'stop' }) : act('Hear it on this PC', 'addsound.hear', null, { icon: 'play' }));
function EDIT(c) {
  const d = c.d, stem = d.nameStem || '', typed = d.name || '', row = c.row;
  const connectish = !!row && (row.source === 'connect' || row.stateKey === 'partial');
  const t = stem ? c.env.takenBy?.(stem) || null : null;
  const mine = !!t && !!row && !connectish && norm(t.name) === norm(row.title);
  let result = `Saved as: ${stem}.`, cls = 'info';
  if (connectish) { result = 'Type another name.'; cls = 'warn'; }
  else if (t && !mine) { result = `There is already a Bass sound called ${t.name}. Pick another name.`; cls = 'warn'; }
  else if (t) result = `${t.name} is in My sounds already. Type a new name to make another one.`;
  else if (!stem) { result = 'Use letters or numbers (not “tmp”).'; cls = 'warn'; }
  else if (typed.replace(/[^A-Za-z0-9]/g, '').length > stem.length) result = 'Only the first 9 letters and numbers are kept.';
  else if (typed !== stem) result = 'Spaces and other signs are left out.';
  const cl = c.env.claimed?.() || null;
  return {
    id: 'edit', key: 'edit', ...newKicker(2), title: 'Change name or note',
    text: `Note ${cl?.text || 'not found'}, ${shiftText(d.shift | 0)}. The Orba shows the name: letters and numbers only, up to 9.`,
    result, resultCls: cls,
    extras: [
      { slot: 'edInput', kind: 'input', value: typed, aria: 'Name for the new Bass sound', maxlength: 40 },
      act('Note lower', 'addsound.lower', null, { slot: 'edLower', icon: 'down' }),
      act('Note higher', 'addsound.higher', null, { slot: 'edHigher', icon: 'up' }),
      act('Detected note', 'addsound.detected', null, { slot: 'edDetected' }),
    ],
    alt: hearBtn(c), main: wz('Done', 'editDone'),
    // Done leaves this screen only for a name that can be sent (else it says the name note again).
    editOk: !!stem && !(t && !mine) && !connectish,
    // A usable name: the focus is on Done, so I (Where am I?), X (Stop all sound) and Esc work as on every
    // screen; Tab or a click puts it in the box. Only a name that must be typed opens in the box.
    focus: stem && !(t && !mine) && !connectish ? 'main' : 'input', esc: 'done', help: 'pick',
  };
}
function SEND(c) {
  const { d, j, row } = c, stem = d.nameStem, t = row?.title;
  const v = !row ? 'send' : row.stateKey === 'stopped' ? 'send-stopped' : 'send-pc';
  const cl = c.env.claimed?.() || null;
  const note = cl?.text || 'not found';
  const secsN = Number(d.analysis?.seconds ?? d.source?.seconds);
  const secs = Number.isFinite(secsN) ? `${secsN.toFixed(1)} s` : '';
  const busy = !!j.phase && j.phase !== 'idle';
  const jobErr = !busy && j.error && j.current?.title && (j.current.title === stem || j.current.title === t) ? `${j.error.text} ${j.error.next}` : null;
  const title = v === 'send' ? `Put ${stem} on your Orba` : v === 'send-stopped' ? `Finish sending ${t}` : `Put ${t} on your Orba`;
  const text = v === 'send' ? `Note ${note}${secs ? `, ${secs} of sound` : ''}. The app saves it on this PC, sends every file to the Orba and reads each one back. Nothing is loaded yet.`
    : v === 'send-stopped' ? 'Part of it is on your Orba. Finish sending checks the files that are there and sends the rest. Nothing is loaded.'
      : `${t} is saved on this PC but not on your Orba yet. The app sends every file and reads each one back. Nothing is loaded.`;
  const main = v === 'send' ? act(`Put ${stem} on my Orba…`, 'addsound.send')
    : v === 'send-stopped' ? act(`Finish sending ${t}…`, 'addsound.resume', { id: row.id }) : act(`Send ${t} to the Orba…`, 'addsound.resume', { id: row.id });
  const line = [`Name ${stem}`, `note ${String(note).replace(/\s*\(.*\)\s*$/, '')}`, secs].filter(Boolean).join(' · ') + (d.analysis?.cappedFrom ? ' · only the first 20 s is used' : '');
  return {
    id: 'send', key: v, ...newKicker(2), title, text,
    result: jobErr || line, resultCls: jobErr ? 'bad' : 'info', resultErr: !!jobErr,
    extras: [wz('Change name or note', 'place', { place: 'edit' }, { slot: 'sendEdit' })],
    alt: hearBtn(c), main, facts: facts(v === 'send' ? 'send' : 'resume', c.s),
    back: backTo('files'), help: 'pick',
  };
}
function USE(c) {
  const { row, j } = c, t = row.title;
  const busy = !!j.phase && j.phase !== 'idle';
  const jobErr = !busy && j.error && j.kind === 'load' && j.current?.id === row.id ? `${j.error.text} ${j.error.next}` : null;
  return {
    id: 'use', key: 'use', ...newKicker(3), title: `Use ${t} as your Bass`,
    text: `${t} is on your Orba. Every file was checked. Next, load it as your Bass sound to try it. You are asked first, with a warning.`,
    result: jobErr || `Your Bass sound now: ${c.bass}.`, resultCls: jobErr ? 'bad' : 'info', resultErr: !!jobErr,
    main: act(`Use ${t} as my Bass…`, 'addsound.load', { id: row.id }), alt: wz('Do it later', 'later', { title: t }),
    facts: facts('load', c.s),
  };
}
// DECIDE: keep the new Bass, or put the old one back. Both answers sit in the answer row, the same size
// and style; Main only says what to do (a held click or Enter never keeps or puts back).
// While the way back loads through the library (no Add sound job, so no RUN screen), V.libLoad holds its
// press: the screen says so and refuses its own presses until the load is over (F5).
// Setup 3 part 1 loads the stock Bass the same way (libBusy: S3STOCK, and S5's "Use the stock Bass now…").
const LIB_BUSY = Object.freeze({ 'addsound.putBack': ll => `Putting ${ll.bassBefore || 'your old Bass'} back…`, 'addsound.stockNow': () => 'Loading the stock Bass…',
  'addsound.rungStock': () => 'Loading the stock Bass…' });
function DECIDE(c) {
  const ll = c.ll, at = Number(ll.at) || 0, j = c.j;
  const waiting = c.now < at + KEEP_WAIT_MS;
  const stock = c.A.backWay === 'stock';
  const canBack = !!(ll.bassBefore && ll.backKind);
  const busyLine = LIB_BUSY[c.V.libLoad]?.(ll) || null;
  const ans0 = stock ? act('Use the stock Bass now…', 'addsound.stockNow') : canBack ? act(`Put ${ll.bassBefore} back…`, 'addsound.putBack') : null;
  // Keep waits a moment (the 3 s wait, a click burst: KEEP_WAIT_TEXT) or while a Bass sound loads: timed,
  // so it stays in place, dimmed. Refused for any other reason it is hidden, and the line says why (G1).
  const keepWhy = busyLine || (waiting ? KEEP_WAIT_TEXT : c.env.whyNot('addsound.keep') || null);
  const ans1 = act(`Keep ${ll.title}…`, 'addsound.keep', null, { why: keepWhy, timed: !!busyLine || keepWhy === KEEP_WAIT_TEXT });
  const backWhy = ans0 ? c.env.whyNot(ans0.id) || null : null;
  if (ans0 && busyLine) Object.assign(ans0, { why: busyLine, timed: true });
  // DECIDE's title says "X is your Bass now": the stock text leaves out its own first sentence (said once).
  const text = stock ? `${stockStep5Text(ll, c.env.whyNot('addsound.putBack'), { lead: false })} Decide before you switch the Orba off.`
    : canBack ? `Play a few notes to try it. Then keep it, or put ${ll.bassBefore} back. Decide before you switch the Orba off.`
      : 'Play a few notes to try it. Then keep it, or pick another Bass sound on the Sounds screen. Decide before you switch the Orba off.';
  // A put back of this load that failed (its own load job, or reading its copy before the confirm) (F6).
  // The load of the new sound itself may have ended with no clear answer: that is ll.unclear's line.
  const busy = !!j.phase && j.phase !== 'idle';
  const jobErr = !busy && j.error && j.kind === 'load' && j.current?.id
    && (j.current.id === ll.backRef || (j.current.id === ll.id && j.error.text !== LOAD_NO_ANSWER.text)) ? `${j.error.text} ${j.error.next}` : null;
  // G5: a way back through the library (sound.load) that failed has no job error: the view keeps its
  // message (V.libError, for this load only, by ll.at) so this line shows it, as a job error would be.
  const libErr = c.V.libError && c.V.libError.at === ll.at && c.V.libError.text ? sentence(c.V.libError.text) : null;
  let result = 'If you close the app before you decide, it asks first.', cls = 'info', err = false;
  if (busyLine) result = busyLine;
  else if (libErr) { result = libErr; cls = 'bad'; err = true; }
  else if (jobErr) { result = jobErr; cls = 'bad'; err = true; }
  // F8: a load the app was closed in: the Orba was not asked, so "did not answer" would be untrue.
  else if (ll.cut) { result = 'The app was closed while it loaded. Try it, then decide.'; cls = 'warn'; }
  else if (ll.unclear) { result = LOAD_NO_ANSWER.text; cls = 'warn'; }
  else if (waiting) result = KEEP_WAIT_TEXT;
  // The way back is refused (unplugged, read-only after the load): say why, as ANSWER does.
  else if (backWhy) { result = backWhy; cls = 'warn'; }
  else if (ll.restored) result = 'The app was closed before you decided.';
  const mine = !!ll.id && !!c.row && ll.id === c.row.id;
  return {
    id: 'decide', key: stock ? 'decide-stock' : waiting ? 'decide-wait' : 'decide',
    ...(mine ? newKicker(3) : plainKicker('Try your new Bass')), title: `${ll.title} is your Bass now`, text, result, resultCls: cls, resultErr: err,
    ans0, ans1, main: act('Say what to do', 'addsound.say', null, busyLine ? { why: busyLine } : {}),
    // A way back that is gone (G1) is not named: its reason is.
    esc: 'say', escSay: ans0 && backWhy && !busyLine ? `Choose: keep ${ll.title}. ${sentence(backWhy)}`
      : `Choose: keep ${ll.title}, or ${ans0 ? vn(ans0.label) : 'pick another Bass sound on the Sounds screen'}.`,
    soundsWhy: 'Decide first: keep it, or put the old Bass back.', R: true, repaintAt: waiting ? at + KEEP_WAIT_MS : null,
  };
}
function DONEKEPT(c) {
  const t = c.row.title;
  return { id: 'donekept', key: 'donekept', ...newKicker(3, 'done'), title: `${t} is your Bass sound`, text: 'Your Orba starts with it next time too.', main: wz('Add another sound', 'another') };
}
// The Bass the Orba reports now ('' when it named none): DONEKEPT and DONEBACK name only that one (F4).
const reportedBass = c => String(c.dev.state?.bassName || '').trim();
function DONEBACK(c) {
  const t = c.row.title, bn = reportedBass(c), before = c.ll?.bassBefore || '';
  // The old Bass only when the Orba plays it (the stock Bass, or another sound picked on the Orba, by name).
  const title = bn && before && norm(bn) === norm(before) ? `${before} is your Bass again` : bn ? `${bn} is your Bass now` : `${t} is not your Bass now`;
  return {
    id: 'doneback', key: 'doneback', ...newKicker(3, 'done'), title,
    text: `${t} stays on your Orba. You can try it again here or from My sounds.`,
    main: wz('Add another sound', 'another'), alt: act(`Use ${t} as my Bass…`, 'addsound.load', { id: c.row.id }),
  };
}
function SOUNDFAILED(c) {
  const t = c.row.title;
  return {
    id: 'soundfailed', key: 'soundfailed', ...newKicker(3, 'bad'), title: `${t} did not work on your Orba`, text: 'Do not load it again. Make a different sound.',
    main: wz('Add another sound', 'another'), R: true, help: helpTopicFor({ id: 'soundfailed' }, c.s),
  };
}
/** The last job's error for this row ({ result, resultCls, resultErr }), or {} (F6: as SEND and USE). */
function jobErrOf(c, id) {
  const j = c.j, busy = !!j.phase && j.phase !== 'idle';
  return !busy && j.error && id && j.current?.id === id ? { result: `${j.error.text} ${j.error.next}`, resultCls: 'bad', resultErr: true } : {};
}
function FINISH(c, fin) {
  const fr = (c.A.mySounds || []).find(x => x.id === fin.args.id) || null;
  return {
    id: 'finish', key: 'finish', ...plainKicker('Not finished'), title: `${fr?.title || 'A sound'} is not finished`,
    text: fr?.source === 'connect' ? 'The Orba passed the check. Finish putting it on the Orba reads every file and writes the ones that are missing. Nothing is loaded.'
      : 'The Orba passed the check. Part of it is on your Orba. Finish sending checks the files that are there and sends the rest. Nothing is loaded.',
    // step4NextLabel ends in "…" already.
    main: act(step4NextLabel(fin, c.A.mySounds), 'addsound.resume', { id: fin.args.id }),
    alt: wz('Add a different sound', 'skipFinish', { id: fin.args.id }),
    // Finish sending of this sound that failed: its job error (F6).
    ...jobErrOf(c, fin.args.id),
    facts: facts('resume', c.s), R: true, help: 'stop',
  };
}

// ---- 4.3 gate screens -----------------------------------------------------------------------------
const ORBAWAIT_CARD = Object.freeze({
  // F7: plugged in, but its first reads got no answer (device status 'error'): nothing retries until it is
  // plugged in again, so the screen says that, and goes on by itself only once it is.
  usb: why => (why === NO_ANSWER_PLUGGED ? { title: 'Plug the Orba in again', text: `${NO_ANSWER_PLUGGED} This screen goes on by itself when the Orba answers.`, usesWhy: true }
    : { title: 'Plug in your Orba', text: 'Connect the Orba to this PC with its USB cable, straight into the PC. This screen goes on by itself when the Orba answers.', usesWhy: false }),
  control: why => (String(why).includes(RESTART_TEXT) ? { title: 'Close the app and start it again', text: withoutRestart(why), usesWhy: true }
    : { title: 'Waiting for the Orba', text: `${why} This screen goes on by itself when control is back.`, usesWhy: true }),
  battery: why => ({ title: 'Charge your Orba', text: `${why} This screen goes on by itself at 50 %.`, usesWhy: true }),
  // The check itself did not work (tasklist failed): its own words, never "Connect is open". Only this card
  // has Check again, so only its text names it (the engine's reason, said on other screens, does not).
  connect: why => (connectUnchecked(why) ? { title: CONNECT_UNCHECKED_TITLE, text: CONNECT_UNCHECKED_CARD, usesWhy: true, main: wz('Check again', 'recheck') }
    : { title: 'Close Artiphon Connect', text: 'Artiphon Connect is open. Close it. This screen checks again every 10 seconds, or press Check again.', usesWhy: false, main: wz('Check again', 'recheck') }),
  busy: why => ({ title: 'Something else is using the Orba', text: why, usesWhy: true }),
  backup: () => ({ title: 'No Orba backup on this PC', text: 'There is no complete backup of your Orba on this PC, so nothing is sent. This screen cannot make one yet. Help, What is on this PC, says more.', usesWhy: false }),
  space: why => ({ title: 'No room for new sounds', text: `${why} Help, Space on your Orba, says more.`, usesWhy: true }),
});
/** ORBAWAIT-connect when the Connect check could not run (the view's Check again says it again). */
export const CONNECT_UNCHECKED_TITLE = 'Artiphon Connect was not checked';
export const CONNECT_UNCHECKED_CARD = 'This app could not check whether Artiphon Connect is open. Close Connect if it is open, then press Check again. This screen also checks every 10 seconds.';
/** A text that ends with RESTART_TEXT, under a title that says it: the sentence is left out (said once). */
const withoutRestart = t => String(t ?? '').replace(RESTART_TEXT, '').replace(/\s+/g, ' ').trim() || String(t ?? '');
function CHECKLIST(X, s) {
  const cl = s?.addSound?.checklist || {};
  const st = cl.tick?.statements?.length === TICK_STATEMENTS.length ? cl.tick.statements : TICK_STATEMENTS;
  const w = factWords(kindOf(X.main?.id), s);
  return {
    id: 'checklist', key: 'checklist', kicker: X.kicker, steps: X.steps || null, title: 'Check four things',
    text: st.map((t, i) => `${i + 1}. ${t}`).join('\n'), block: true, result: '',
    facts: w ? `Checked: ${w}` : '',
    main: act(`${TICK_LABEL}…`, 'addsound.tick', { ticked: true }, { confirm: 'tick' }),
    back: X.back || null, R: true, help: 'checks', guards: X.key,
  };
}
function ORBAWAIT(X, item, why, s, env, base = why) {
  const alt = X.alt && (X.alt.wz || !env.whyNot(X.alt.id, X.alt.args)) ? X.alt : null;
  // The battery card says "Or use the stock Bass now." (loadBatteryWhy) only where that button is (S5's Alt).
  const card = ORBAWAIT_CARD[item](item === 'battery' && alt?.id !== 'addsound.stockNow' ? base : why);
  // The text says the check's own reason (base) in its words already: the result line adds only what the
  // engine said after it (a load's "Or use the stock Bass now."), so nothing is shown or said twice.
  const extra = card.usesWhy ? '' : why.startsWith(base) ? why.slice(base.length).trim() : why;
  return {
    id: 'orbawait', key: `orbawait-${item}`, kicker: X.kicker, steps: X.steps || null, title: card.title, text: card.text,
    result: extra, resultCls: 'warn', main: card.main || null, alt, back: X.back || null, R: true,
    // With no Main the automatic focus is the frame (Enter there says where you are), never the guarded
    // screen's Alt or Back: S5's "Use the stock Bass now…" changes the Orba, and this screen goes on by itself.
    focus: card.main ? 'main' : 'frame',
    help: item === 'space' ? 'space' : 'checks', guards: X.key,
  };
}
/**
 * A screen whose Main is one forward step (S1 to S5, SEND, USE, FINISH, SOUND), when that step is
 * refused: the tick -> CHECKLIST; a failed automatic check -> ORBAWAIT-<item> ("Plug in your Orba"…);
 * any other reason -> the same screen with Main refused and the reason as its result line.
 */
export function gated(X, s = {}, env = {}) {
  if (!X?.main?.id || typeof env.whyNot !== 'function') return X;
  const why = env.whyNot(X.main.id, X.main.args);
  if (!why) return X;
  if (why === TICK_TEXT) return CHECKLIST(X, s);
  // The engine's exact texts; startsWith catches loadBatteryWhy ("Charge the Orba … Or use the stock Bass now.").
  const item = (s?.addSound?.checklist?.auto || []).find(x => !x.ok && x.id !== 'latch' && x.why && ORBAWAIT_CARD[x.id]
    && (why === x.why || why.startsWith(`${x.why} `)));
  if (item) return ORBAWAIT(X, item.id, why, s, env, item.why);
  const keep = !!X.resultErr && !!X.result;   // a failed step's or the last job's error stays readable (SEND: the job error comes first)
  return { ...X, main: { ...X.main, why }, result: keep ? X.result : why, resultCls: keep ? 'bad' : 'warn' };
}

// ---- 4.4 jobs and stops ---------------------------------------------------------------------------
const LOAD_TEXT = 'Do not unplug the Orba or switch it off while it loads. A load cannot be stopped part way.';
const SEND_TEXT = 'Keep the Orba plugged in and this app open until it finishes. To stop after the current file, press Stop after this file or Esc.';
const READ_TEXT = 'It only reads. Nothing is written.';
function RUN(c) {
  const { j } = c, X = j.current?.title || 'the sound', pr = j.progress || null;
  let k;
  // This draft's job: its row's, or (while it is saved, before the row is listed) its name's.
  const draftJob = (!!j.current?.id && !!c.row && j.current.id === c.row.id)
    || (!c.row && j.kind === 'install' && !!c.d.nameStem && norm(j.current?.title) === norm(c.d.nameStem));
  // "Put X back…" pressed on DECIDE, when X is a sound the app loads itself (INCEPTION on a real Orba):
  // the load of the way back, under DECIDE's own kicker, never "My sounds" (the user never opened it).
  const backJob = j.phase === 'loading' && !!j.current?.putBack;
  const mineLl = !!c.ll?.id && !!c.row && c.ll.id === c.row.id;
  if (j.rung) k = setupKicker(c, j.rung);
  else if (backJob) k = mineLl ? newKicker(3) : plainKicker('Try your new Bass');
  else if (draftJob && j.phase !== 'checking') k = newKicker(j.phase === 'loading' ? 3 : 2);
  else if (j.kind === 'check') k = plainKicker('Stopped early');
  else k = plainKicker('My sounds');
  let key, title, text;
  if (j.phase === 'saving') { key = 'run-save'; title = `Saving ${X} on this PC`; text = 'Then it is sent to your Orba. Keep the Orba plugged in.'; }
  else if (j.phase === 'sending') {
    key = j.stopRequested ? 'run-stopping' : 'run-send';
    title = j.rung === 'r13b' ? 'Sending the test tone' : `Sending ${X} to your Orba`;
    // The line under the bar says "Keep it plugged in" while the Orba rests after the stop: said once.
    text = j.stopRequested ? (pr?.phase === 'recover' ? 'Stopping after this file.' : 'Stopping after this file. Keep the Orba plugged in.') : SEND_TEXT;
  } else if (j.phase === 'loading') {
    key = 'run-load';
    title = j.rung === 'r13c' ? 'Loading INCEPTION' : j.rung === 'r13e' ? 'Putting INCEPTION back' : j.rung === 'r13d' ? 'Loading the test tone'
      : backJob ? `Putting ${X} back` : `Loading ${X} on your Orba`;
    text = j.rung === 'r13d' ? `${LOAD_TEXT} Then play a few notes.` : LOAD_TEXT;
  } else {
    key = 'run-check';
    if (j.kind === 'check') { title = 'Checking the Orba'; text = `${READ_TEXT} If it answers, sending and loading are on again.`; }
    else { title = j.rung === 'r13a' || j.rung === 'r13e' ? 'Checking INCEPTION' : `Checking ${X} on your Orba`; text = READ_TEXT; }
  }
  const withPct = (j.phase === 'sending' || j.phase === 'loading') && pr?.phase !== 'recover';
  const progress = {
    pct: pr ? (pr.done ? 100 : Math.round((Number(pr.fraction) || 0) * 100)) : 0,
    valueNow: pr ? (pr.done ? 100 : Number(pr.valueNow) || 0) : 0,
    valueText: pr ? (pr.done ? 'Done' : pr.error ? 'Stopped' : pr.valueText || 'Starting') : 'Starting',
    line: withPct ? [`${pr?.valueNow ?? 0} %`, pr?.eta].filter(Boolean).join(', ') : (pr?.text || pr?.label || 'Starting'),
  };
  return {
    id: 'run', key, ...k, title, text, progress, focus: 'frame', soundsWhy: 'Wait until the current job on the Orba finishes.',
    // After Stop, while the Orba rests (recover), the line the screen shows, never a time left from the bytes.
    sayLine: `${sentence(title)} ${sentence(pr?.phase === 'recover' ? progress.line : pr?.valueText || 'Starting')} ${j.phase === 'sending' && !j.stopRequested ? 'Press Esc to stop after this file.' : busyEscText(j)}`.trim(),
  };
}
const STOP_TITLE = Object.freeze({ wait: 'Wait 10 seconds', unplug: 'Unplug the Orba, then plug it back in', check: 'Check the Orba', restart: 'Close the app and start it again',
  connect: 'Close Artiphon Connect' });
const STEP_MARK = Object.freeze({ done: 'Done:', now: 'Now:', later: 'Next:' });
const RECOVERY_WAIT_MS = 10000;
/** F6: STOP's step while Artiphon Connect is open (the check refuses until it is closed). */
export const CLOSE_CONNECT_STEP = 'Close Artiphon Connect.';
function STOP(c) {
  let steps = c.rec?.steps || [];
  let nowStep = steps.find(x => x.state === 'now');
  let t = nowStep?.text || '';
  let v = t === RECOVERY_TEXT.wait ? 'wait' : t === RECOVERY_TEXT.unplug ? 'unplug' : t === RECOVERY_TEXT.restart ? 'restart' : 'check';
  // F6: the check is the step now, but Artiphon Connect is open, so the check would only be refused: closing
  // Connect is the step now, and the check comes after it. (The checklist sees Connect every 10 seconds.)
  const conn = (c.A.checklist?.auto || []).find(x => x.id === 'connect');
  if (v === 'check' && conn && !conn.ok && !connectUnchecked(conn.why) && nowStep) {
    const at = steps.indexOf(nowStep);
    steps = [...steps.slice(0, at), { text: CLOSE_CONNECT_STEP, state: 'now' }, { ...nowStep, state: 'later' }, ...steps.slice(at + 1)];
    nowStep = steps[at]; t = CLOSE_CONNECT_STEP; v = 'connect';
  }
  const reason = dropDot(c.A.latch?.reason || c.A.latchStopped);
  const endedAt = Number(c.A.latch?.endedAt) || 0;
  const key = `stop-${v}`;
  const main = v === 'restart' ? null : act('Check the Orba', 'addsound.check', null, v === 'wait' ? { why: RECOVERY_TEXT.wait } : {});
  // F7: Main refused for another reason (the Orba unplugged, or plugged in but not answering): the result
  // line says that reason, as on every screen with a refused Main.
  const mainWhy = main && v !== 'wait' && typeof c.env.whyNot === 'function' ? c.env.whyNot('addsound.check') || null : null;
  return {
    id: 'stop', key, ...plainKicker('Stopped early'), title: STOP_TITLE[v],
    text: steps.slice(0, 3).map((x, i) => `${i + 1}. ${STEP_MARK[x.state] || STEP_MARK.later} ${stepLine(x.text)}`).join('\n'),
    result: `${reason ? `${reason}. ` : ''}${mainWhy ? sentence(mainWhy) : 'Keep the Orba plugged in unless a step says to unplug it.'}`, resultCls: 'warn',
    // Only the 10-second wait is held back by the view; every other step follows the engine, so an
    // unplug the app did not see can never lock Check the Orba for good.
    main,
    // While Setup 4 waits, its "not right" answer stays reachable here (the engine refuses "I heard it" while latched).
    ans1: c.r.required && c.r.awaitingHeard ? act(`${NOT_RIGHT_TITLE}…`, 'addsound.rungNotRight', null, { confirm: 'notRight' }) : null,
    esc: 'say', escSay: t || RECOVERY_TEXT.check, soundsWhy: 'Follow the steps on this screen first.', R: true,
    help: v === 'restart' ? helpTopicFor({ key }, c.s) : 'stop', repaintAt: v === 'wait' && endedAt ? endedAt + RECOVERY_WAIT_MS : null,
  };
}

// ---- 4.5 places -----------------------------------------------------------------------------------
const soundSub = r => { const st = r.stateKey === 'partial' ? 'Cannot be finished' : r.state || ''; return st.length > 24 ? st : [st, r.noteName, r.totalBytes ? mbText(r.totalBytes) : ''].filter(Boolean).join(' · '); };
function SOUNDS(c) {
  const rows = c.A.mySounds || [];
  const size = clamp(Number(c.A.pageSize) || 4, 1, 4);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = clamp(c.A.page | 0, 0, pages - 1);
  const on = rows.slice(page * size, page * size + size);
  const focusRow = on.find(r => r.id === c.V.soundFocus) || on.find(r => r.id === c.A.selected) || on[0] || null;
  const cells = [0, 1, 2, 3].map(i => {
    const r = on[i];
    if (!r) return null;
    // current: the row Main opens, marked as on FILES (a thick border, aria-current), so the mark and Main's
    // "Open X" always name the same row, also after the arrow keys moved the focus.
    return { label: r.title, sub: soundSub(r), cls: ['stopped', 'partial', 'failed'].includes(r.stateKey) ? 'warn' : '',
      aria: `${r.title}. ${r.state}.${r.noteName ? ` Note ${r.noteName}.` : ''}`, wz: 'openSound', args: { id: r.id }, why: null,
      focused: r === focusRow, current: r === focusRow };
  });
  const empty = !rows.length;
  // The count line is one line: the empty list says it short, and the rest in the cell area (never cut).
  const count = empty ? c.A.listError || '0 sounds' : `${plural(rows.length, 'sound')} · page ${page + 1} of ${pages}`;
  const emptyMsg = empty && !c.A.listError ? 'Sounds you make here are listed here, and sounds made in Artiphon Connect.' : '';
  return {
    id: 'sounds', key: empty ? 'sounds-empty' : 'sounds', ...plainKicker('My sounds'), title: empty && !c.A.listError ? 'No sounds yet' : 'Open one of your sounds',
    list: {
      count, cells, msg: emptyMsg, msgSlot: emptyMsg ? 'listMsg' : null,
      folder: act('Open the folder', 'addsound.openFolder', null, { slot: 'folder', aria: 'Open the folder with your sounds' }),
      // A page spot that cannot be used is gone, never dimmed (F1).
      prev: page > 0 ? act('Previous page', 'addsound.pagePrev', null, { slot: 'prev' }) : null,
      next: page < pages - 1 ? act('Next page', 'addsound.pageNext', null, { slot: 'next' }) : null,
      page, pages, focusIdx: Math.max(0, on.indexOf(focusRow)),
    },
    main: focusRow ? wz(`Open ${focusRow.title}`, 'openSound', { id: focusRow.id }) : null,
    back: backTo('flow'), soundsSelf: true, help: toneOffOf(c) ? 'update' : undefined,
    sayLine: empty ? (emptyMsg ? `My sounds. No sounds yet. ${emptyMsg}` : `My sounds. ${sentence(count)} Nothing to open yet.`)
      : `My sounds, page ${page + 1} of ${pages}, ${plural(rows.length, 'sound')}. ${focusRow.title}: ${sentence(focusRow.state)} Press Enter to open it.`,
  };
}
const SETUP_LOCKS = new Set([LOCKED_TEXT, LAYOUT_LOCKED_TEXT]);
/** The test tone failed on this Orba: sending and loading stay off for good (SOUND, SOUNDS: Help says why at 'update'). */
const toneOffOf = c => !!c.r.required && !c.r.unlocked && !!(c.r.failedForGood || c.r.toneFailed);
function rowInfo(row) {
  if (row.stateKey === 'partial') return PARTIAL_TEXT;
  const sz = [row.count ? plural(row.count, 'sound file') : '', row.totalBytes ? mbText(row.totalBytes) : ''].filter(Boolean).join(', ');
  if (row.source === 'connect') return [sz, 'from Artiphon Connect'].filter(Boolean).join(' · ');
  const day = row.createdAt ? madeOn(row.createdAt).replace(/,?\s*\d{1,2}:\d{2}.*$/, '') : '';
  return [sz, day ? `made ${day}` : ''].filter(Boolean).join(' · ');
}
function SOUND(c) {
  const sel = typeof c.env.selectedRow === 'function' ? c.env.selectedRow() : c.env.selectedRow || null;
  if (!sel) return SOUNDS(c);
  const t = sel.title, k = sel.stateKey, app = sel.source !== 'connect', id = { id: sel.id };
  let main = null, alt = null;
  if (k === 'pc') main = act(`Send ${t} to the Orba…`, 'addsound.resume', id);
  else if (k === 'stopped' && app) main = act(`Finish sending ${t}…`, 'addsound.resume', id);
  else if (k === 'connect') main = act(`${connectResumeName(t)}…`, 'addsound.resume', id);
  else if (k === 'onorba') { main = act(`Use ${t} as my Bass…`, 'addsound.load', id); if (app) alt = act(verifyLabel(t), 'addsound.verify', id); }
  else if (k === 'bass') { if (app) main = act(verifyLabel(t), 'addsound.verify', id); }
  else if (k === 'failed') { if (app) alt = act(verifyLabel(t), 'addsound.verify', id); }
  let result = '', cls = 'info';
  // The test tone failed on this Orba (My sounds is open after that, §4.5): sending and loading stay off for
  // good, so an unplugged Orba never leads to "Plug in your Orba" for a press that can never run.
  const toneOff = toneOffOf(c);
  const lock = !main ? null : toneOff && main.id !== 'addsound.verify' ? TONE_FAILED_STEPS_TEXT : c.env.whyNot(main.id, main.args);
  if (lock && (SETUP_LOCKS.has(lock) || lock === TONE_FAILED_STEPS_TEXT)) {
    // The setup is not done (or cannot be done): no refused Main, the line says when it can run.
    result = lock === TONE_FAILED_STEPS_TEXT ? TONE_FAILED_STEPS_TEXT : 'Your own sounds can be sent and loaded after the setup.';
    cls = 'warn';
    main = null;
  }
  const info = rowInfo(sel);
  return {
    // armKey: the key the arm guard follows. Another row under this screen (a page turn, a list read) is a
    // new screen for it: the guard re-arms, the title is said and the focus goes to Main.
    id: 'sound', key: 'sound', armKey: `sound:${sel.id}`, ...plainKicker('My sounds'), title: t,
    text: k === 'partial' ? PARTIAL_TEXT : [info ? sentence(info) : '', sentence(sel.state), sel.noteName ? `Note ${sel.noteName}.` : ''].filter(Boolean).join(' '),
    result, resultCls: cls, ...jobErrOf(c, sel.id), main, alt,
    extras: app ? [act('Move to the Recycle Bin…', 'addsound.trash', null, { slot: 'trash', cls: 'danger' })] : [],
    // The checks the big press needs: Main's, or Alt's when Check is the only one (a sound that did not work).
    facts: facts(kindOf((main || alt)?.id), c.s), back: backTo('sounds'),
    // "Help says why" (TONE_FAILED_STEPS_TEXT): Help opens at the topic that says it.
    ...(toneOff ? { help: 'update' } : {}),
  };
}
const WAITING_IDS = new Set(['run', 'stop', 'answer', 'decide', 'checklist', 'orbawait']);
// K1: what covers every place until it ends (pick: a job, a stop, the Setup 4 question, the Keep question).
// My sounds pressed on Help would only change the place under it, so the user would land on My sounds, not on
// what comes after it (USE after a send). While one of these is behind Help, Help has no My sounds, and its
// line says when My sounds opens (finish: the hidden rule, said on the result line and in the where line).
const JOB_WORD = Object.freeze({ saving: 'send', sending: 'send', loading: 'load', checking: 'check' });
const SOUNDS_LATER = Object.freeze({
  run: c => `My sounds opens when the ${JOB_WORD[c.j.phase] || 'job'} ends.`,
  stop: () => 'My sounds opens when the check has passed.',
  answer: () => 'My sounds opens when you have answered.',
  decide: () => 'My sounds opens when you have decided.',
});
function HELP(c) {
  const key = validTopic(c.V.helpTopic) || validTopic(c.A.helpSection) || 'now';
  const i = HELP_TOPICS.findIndex(x => x.key === key);
  const tp = HELP_TOPICS[i];
  // The screen Help covers: the place it was opened from (My sounds, one sound, the file list…), or what
  // covers that place now (a job, a stop, a question). Back and "Back to X" go there.
  const from = helpFrom(c.V);
  const behind = screenFor(c.s, { ...c.V, place: from }, c.env);
  const text = tp.text({ s: c.s, env: c.env, behind });
  const backName = behind.id === 'sounds' ? 'My sounds' : behind.title;
  const at = n => HELP_TOPICS[(i + n + HELP_TOPICS.length) % HELP_TOPICS.length].key;
  const extras = [
    wz('Previous topic', 'helpTopic', { key: at(-1) }, { slot: 'helpPrev', icon: 'left' }),
    wz('Next topic', 'helpTopic', { key: at(1) }, { slot: 'helpNext', icon: 'right' }),
  ];
  if (c.r.required) extras.push(act('Start the setup again…', 'addsound.rungReset', null, { slot: 'helpReset' }));
  return {
    id: 'help', key: key === 'now' ? 'help' : `help-${key}`, ...plainKicker(`Help · ${i + 1} of ${HELP_TOPICS.length}`), title: tp.title,
    helpText: text, topic: key, extras,
    // sentence(): a title that is a question ("Did you hear the test tone?") gets no second stop.
    result: WAITING_IDS.has(behind.id) ? `Waiting for you: ${sentence(behind.title)} Press Back to see it.` : '', resultCls: 'warn',
    // My sounds is named by its place (its title says what to do there: "Open one of your sounds").
    main: wz(`Back to ${backName}`, 'place', { place: from }), back: backTo(from), helpSelf: true, R: true,
    focus: 'helpbox', help: key, behind: { key: behind.key, id: behind.id, title: behind.title },
    sayLine: `Help, ${i + 1} of ${HELP_TOPICS.length}: ${sentence(tp.title)} ${sentence(text)} Press Next topic for the next one. Press Back to go back to ${sentence(backName)}`,
    // J7: "What to do now" says the Enter sentence of the screen under Help, as Help says it: named exactly,
    // so Where am I? with the focus on another button takes it out whole ("St. Louis", "1.5 s").
    enterSay: key === 'now' ? onHelp(enterSentence(behind)) : '',
    // K3: with the focus off "Back to X" (a click on Where am I?), Enter no longer goes back: that sentence
    // becomes this one, so the line still says the next step on the screen behind, by its name.
    mainSay: key === 'now' && mainSentence(behind) ? `Press Back to go back, then press ${vn(behind.spots.main.label)}.` : '',
    // L1: the result line is one line (.as-facts). When it says when My sounds opens, "Press Back to see it."
    // gives way to that (Main, "Back to X", and the where line still say the way back), so it fits also
    // under the longest title ("Unplug the Orba, then plug it back in") and a 9-letter name.
    ...(SOUNDS_LATER[behind.id] ? { soundsWhy: SOUNDS_LATER[behind.id](c), soundsSaid: true, soundsResult: `Waiting for you: ${sentence(behind.title)}` } : {}),
  };
}

// =====================================================================================================
// screenFor (§3.2) and the shared defaults
// =====================================================================================================

function pick(c) {
  const { s, V, env, A, r, j, d, ll, rec, cur, row } = c;
  if (typeof env.whyNot !== 'function') return NOSTART();
  if (V.place === 'help') return HELP(c);                                   // never covered
  if (j.phase && j.phase !== 'idle') return RUN(c);
  if (A.latch || A.latchStopped) return STOP(c);
  if (r.required && r.awaitingHeard) return ANSWER(c);
  if (undecidedNow(s)) return DECIDE(c);
  if (V.place === 'sounds') return SOUNDS(c);
  if (V.place === 'sound') return gated(SOUND(c), s, env);
  const e = (r.steps || []).find(x => x.id === 'r13e');
  if (r.required && (r.failedForGood || r.toneFailed) && e?.state === 'passed') return TONEFAILED(c);
  if (r.required && r.message === MISMATCH_TEXT) return MISMATCH(c);
  if (r.required && r.layoutChanged && !r.failedForGood) return LAYOUT(c);
  if (r.required && !r.unlocked) return cur ? setupScreen(cur, c) : SETUPNOTE(c, null);
  if (V.justUnlocked) return SETUPDONE(c);
  const fin = step4Side(rec);
  if (fin && V.skipFinish !== fin.args.id) return gated(FINISH(c, fin), s, env);
  if (V.place === 'files' || d.phase !== 'ready') return FILES(c);
  if (V.place === 'edit' || !d.nameStem) return EDIT(c);
  // Kept, and the Orba still plays it; put back (or another Bass since), and the Orba plays another one.
  // Otherwise the row's own state says what is true now (a Bass changed later on the Sounds screen).
  const playing = !!row && !!reportedBass(c) && norm(reportedBass(c)) === norm(row.title);
  if (ll && row && ll.id === row.id && ll.decision === 'kept' && playing) return DONEKEPT(c);
  // Put back (or "Use the stock Bass now"): DONEBACK names only the Bass the Orba reports, also when it
  // still reports this sound, so a Keep that was never confirmed is never claimed (DONEKEPT) for it.
  if (ll && row && ll.id === row.id && ll.decision === 'putBack') return DONEBACK(c);
  if (row?.stateKey === 'bass') return DONEKEPT(c);
  if (row?.stateKey === 'failed') return SOUNDFAILED(c);
  if (row?.source === 'app' && row.stateKey === 'onorba') return gated(USE(c), s, env);
  // A name that belongs to a Connect sound (or an unfinished one) is never this app's to send: "Type another name."
  if (row && (row.source === 'connect' || row.stateKey === 'partial')) return EDIT(c);
  return gated(SEND(c), s, env);                                            // no row, or a stopped / pc row
}

/** Every press on a screen: the spots, the extras and the list (cells, filters, pager, folder). */
export function buttonsOf(screen) {
  const out = [];
  if (!screen) return out;
  for (const n of SPOT_NAMES) if (screen.spots?.[n]) out.push(screen.spots[n]);
  for (const x of screen.extras || []) if (x && x.kind !== 'input') out.push(x);
  const l = screen.list;
  if (l) {
    for (const x of [...(l.filters || []), ...(l.cells || []), l.prev, l.next, l.folder]) if (x) out.push(x);
  }
  return out;
}
const shown = b => !!b;
function finish(X, c) {
  const { s, A, r, j, env } = c;
  const setupOn = !!r.required && !r.unlocked;
  // The setup ended for good (the test tone failed and INCEPTION is back: TONEFAILED's state). My sounds is
  // open again then, so the Recycle Bin, Open the folder and Check stay reachable on this Orba; sending and
  // loading stay off (SOUND says so). During the setup itself My sounds stays gone.
  const ended = setupOn && !!(r.failedForGood || r.toneFailed) && (r.steps || []).find(x => x.id === 'r13e')?.state === 'passed';
  const none = !!X.nospots;
  const topic = X.help || helpTopicFor(X, s);
  // Help opens at the card's own topic when it names one (F7); a topic the engine left in helpSection
  // (the restart topic after Setup 4 failed) only when the card names none.
  const helpAt = X.help ? validTopic(X.help) || topic : validTopic(A.helpSection) || topic;
  const spots = {
    stop: !none && j.phase === 'sending'
      ? act(j.stopRequested ? 'Stopping after this file…' : 'Stop after this file', 'addsound.stop', null, j.stopRequested ? { why: STOP_TEXT } : {}) : null,
    ans0: X.ans0 || null,
    ans1: X.ans1 || null,
    alt: X.alt || null,
    main: X.main || null,
    back: none ? null : X.back || null,
    // G3: a bar spot that opens the screen already shown (My sounds on My sounds, Help on Help), or does
    // exactly what Back does there (My sounds where Back goes to My sounds: one sound, Help opened from
    // My sounds), is gone: two spots for one thing, or one that only says "This is My sounds".
    sounds: none || (setupOn && !ended) || X.soundsSelf || X.back?.args?.place === 'sounds' ? null
      : wz(BAR.sounds, 'place', { place: 'sounds' }, X.soundsWhy ? { why: X.soundsWhy } : {}),
    help: X.helpSelf ? null : wz(BAR.help, 'help', { topic: helpAt }),
    report: !none && X.R ? act(BAR.report, 'addsound.report') : null,
    where: wz(BAR.where, 'where'),
  };
  const screen = {
    key: X.key || X.id, armKey: X.armKey || X.key || X.id, id: X.id, kicker: X.kicker || '', steps: X.steps || null, mock: !!env.flags?.mock,
    title: X.title || '', text: X.text || '', result: X.result || '', resultCls: X.result ? X.resultCls || 'info' : '',
    facts: X.facts || '', factsCls: X.factsCls || '',
    extras: X.extras || [], list: X.list || null, progress: X.progress || null, helpText: X.helpText ?? null, block: !!X.block,
    editOk: X.editOk, behind: X.behind || null, guards: X.guards || null, repaintAt: X.repaintAt ?? null,
    spots, ...Object.fromEntries(['stop', 'ans0', 'ans1', 'alt', 'main', 'back', 'sounds', 'report'].map(n => [n, spots[n]])),
    help: topic, escSay: X.escSay || '', sayLine: X.sayLine || '', enterSay: X.enterSay || '', mainSay: X.mainSay || '',
  };
  // Every engine press gets its refusal now (null: allowed); a view press is allowed unless the card says why.
  const ask = typeof env.whyNot === 'function';
  for (const b of buttonsOf(screen)) {
    if (b.why !== undefined) continue;
    b.why = b.id && ask ? env.whyNot(b.id, b.args) || null : null;
  }
  // A refused bar spot is gone, never dimmed (F1/F2): only Main and the answers show a refusal. So is a
  // refused Stop ("Stopping after this file…" once it was pressed): it can never be pressed again in this
  // send, and the screen's text says it is stopping.
  for (const n of [...BAR_SPOTS, 'stop']) {
    if (!spots[n]?.why) continue;
    // K1: Help says when its My sounds opens again (a job, a stop or a question behind it covers every place).
    if (n === 'sounds' && X.soundsSaid) {
      const w = sentence(spots[n].why);
      screen.result = [X.soundsResult ?? screen.result, w].filter(Boolean).join(' ');
      if (!screen.resultCls) screen.resultCls = 'warn';
      screen.sayLine = [screen.sayLine, w].filter(Boolean).join(' ');
    }
    spots[n] = null;
    if (n === 'back' || n === 'sounds' || n === 'report' || n === 'stop') screen[n] = null;   // the copies on the screen (screen.help is the topic)
  }
  // A refused Alt or extra is gone too (Help's "Start the setup again…" after the test tone failed, DONEBACK's
  // "Use X as my Bass…" with the Orba unplugged, EDIT's note buttons at the end of the range): never a control
  // that is refused until something else is done.
  if (spots.alt?.why) { spots.alt = null; screen.alt = null; }
  screen.extras = screen.extras.filter(x => !x || x.kind === 'input' || !x.why);
  // G1: an answer refused for a reason that is not a wait that ends by itself (timed: the 3 s wait, Keep in
  // a click burst, a Bass sound loading) is gone too, e.g. with the Orba unplugged on ANSWER or DECIDE. The
  // line then says why and what to do: the card's result names the reason, else it is added here.
  for (const n of ANSWER_SPOTS) {
    const b = spots[n];
    if (!b?.why || b.timed) continue;
    spots[n] = null;
    screen[n] = null;
    const why = sentence(b.why);
    if (!`${screen.text} ${screen.result}`.includes(why)) {
      screen.result = [screen.result, why].filter(Boolean).join(' ');
      if (!screen.resultCls || screen.resultCls === 'info') screen.resultCls = 'warn';
    }
  }
  screen.focus = X.focus || (shown(spots.main) ? 'main' : shown(spots.alt) ? 'alt' : 'frame');
  screen.enter = enterFor(screen);
  screen.esc = X.esc !== undefined ? X.esc : spots.back ? 'back' : null;
  return screen;
}

/**
 * The screen to show (§3.2): a pure function of the store, the view's own few choices (V) and env
 * { whyNot, isEnabled, selectedRow, claimed, takenBy, rangeText, flags, now }.
 * V: { place: 'flow'|'files'|'edit'|'sounds'|'sound'|'help', skipFinish, justUnlocked, filter, page,
 * focusIdx, tried, listing, reading, fromList, soundFocus, helpTopic }.
 */
export function screenFor(s = {}, V = {}, env = {}) {
  const c = ctxOf(s, V, env);
  return finish(pick(c), c);
}

// =====================================================================================================
// Enter, Esc, "Go back to the app", and the where-am-I line (§2.6, §3.3, §3.4)
// =====================================================================================================

/** What Enter on the frame does: 'main' (Main is shown and does something) or 'where'. Never an answer. */
export function enterFor(screen) {
  const m = screen?.spots?.main ?? screen?.main;
  return m && (m.id || m.wz) ? 'main' : 'where';
}
/**
 * Does the focus stay where it is when the screen changes from prev to next (both screens)? Only when
 * the screen is the same one: Help's topic changed (Next topic, Previous topic), only the short wait
 * of an answer screen ended (answer-wait -> answer, decide-wait -> decide), or the file list changed
 * state (a filter pressed, a file read, "Look again": files, files-looking, files-reading, files-empty),
 * so a pressed filter or a row that could not be read keeps the focus (§5.3). The view keeps the focus
 * then only if it is on a shown button in the frame; the arm guard still re-arms (F10, F11).
 */
export function focusStays(prev, next) {
  if (!prev || !next || prev.key === next.key) return false;
  if (prev.id === 'help' && next.id === 'help') return true;
  if (prev.id === 'files' && next.id === 'files') return true;
  return prev.id === next.id && prev.key === `${next.key}-wait`;
}
/**
 * What Esc does now (§3.3): 'stop' | 'busy' | 'back' | 'done' | 'say' | null. A take, replay, scene or
 * port check (sideBusy) keeps Esc, except that a send's Stop wins on every screen but Help. Esc never empties EDIT's name
 * box (that left the user on EDIT with no name and no Back): there it is Done, as Enter and Main are.
 */
export function escapeFor({ phase = 'idle', stopRequested = false, sideBusy = false, screen = null } = {}) {
  // J1: Esc closes the topmost thing. Help covers the job's screen, so Esc there leaves Help (its Back),
  // never stops the job; the Stop spot stays on Help while a sound is sent.
  if (screen?.id === 'help') return sideBusy ? null : screen.esc || null;
  if (phase === 'sending' && !stopRequested) return 'stop';
  if (sideBusy && phase !== 'sending') return null;
  if (screen?.id === 'run') return 'busy';
  return screen?.esc || null;
}
/**
 * The spot "Go back to the app" focuses (§2.6): the one holding the engine's target (Put back also
 * matches Use the stock Bass now). An answer is never focused by itself: then it is the screen's own
 * automatic focus (Main, "Say what to do", on the two question screens).
 */
export function goBackSpot(screen, target) {
  const ids = target === 'addsound.putBack' ? ['addsound.putBack', 'addsound.stockNow'] : [target];
  for (const n of ['main', 'alt', 'ans0', 'ans1']) {
    const b = screen?.spots?.[n];
    if (b?.id && ids.includes(b.id)) return ANSWER_SPOTS.includes(n) ? screen.focus : n;
  }
  return screen?.focus || 'frame';
}
/** "Go back to the app": the place becomes the flow; -> { V, screen, focus } for the view. */
export function goBack(s, V = {}, env = {}, target = null) {
  const V2 = { ...V, place: 'flow' };
  const screen = screenFor(s, V2, env);
  return { V: V2, screen, focus: goBackSpot(screen, target) };
}
/**
 * The where line's "Press Enter …" sentence, exactly as it is said. '' when the screen does not name it
 * (a line of its own words): whereForFocus then finds it by its words.
 */
export function enterSentence(screen) {
  if (!screen) return '';
  if (screen.sayLine) return screen.enterSay || '';
  const m = screen.spots?.main;
  return m && m.id !== 'addsound.say' && !m.why ? `Press Enter for ${vn(m.label)}.` : '';
}
/**
 * Where am I? with the focus off Main (a click on Where am I? puts it there): Enter no longer presses Main,
 * so the Enter sentence becomes this one, which names Main by its place, and the line still says the next
 * step. '' when Main is not said as the next step (none, "Say what to do", or one that cannot run now).
 * On Help (K3), whose Main only goes back: the next step of the screen behind it, "Press Back to go back, then
 * press X." (its 'What to do now' topic only; '' when the screen behind has no such step).
 */
export function mainSentence(screen) {
  if (screen?.id === 'help') return screen.mainSay || '';
  const m = screen?.spots?.main;
  if (!m || m.id === 'addsound.say' || m.why) return '';
  return `Press ${vn(m.label)} at the bottom right.`;
}
/**
 * The spoken where-am-I line (§3.4): what the screen says, the answers, and what Enter or another
 * press does. No sentence ends with two dots.
 */
export function where(screen, s = {}, env = {}) {
  if (!screen) return '';
  const mock = screen.mock || env?.flags?.mock ? 'Simulated Orba. ' : '';
  if (screen.sayLine) return `${mock}${screen.sayLine}`.replace(/\s+/g, ' ').trim();
  const sp = screen.spots || {};
  const parts = [screen.kicker, screen.title, screen.text, screen.result].map(sentence).filter(Boolean);
  const a0 = sp.ans0, a1 = sp.ans1;
  // Both refused for one reason: said once (not again when the result line said it already).
  const both = a0?.why && a1?.why && sentence(a0.why) !== sentence(screen.result) ? ` ${sentence(a0.why)}` : '';
  // "Choose one" once: a text that says "choose one of the two answers" already only names them (G4).
  if (a0 && a1) parts.push(`${/\bchoose one\b/i.test(screen.text) ? 'The two answers:' : 'Choose one:'} ${vn(a0.label)}, or ${vn(a1.label)}.${both}`);
  const m = sp.main;
  const saysMain = !!m && m.id !== 'addsound.say';
  // A reason the screen says already (STOP's "Now:" step, a gated Main's result line) is not said again.
  const said = `${screen.text} ${screen.result}`.replace(/\s+/g, ' ');
  if (saysMain) parts.push(m.why ? (said.includes(sentence(m.why)) ? `${vn(m.label)} cannot run yet.` : `${vn(m.label)} cannot run now: ${sentence(m.why)}`) : enterSentence(screen));
  if (sp.alt) parts.push(`Or press ${vn(sp.alt.label)}.`);
  // One answer alone (DECIDE with no way back, STOP while Setup 4 waits): named after what Enter does.
  const one = a0 && a1 ? null : a0 || a1;
  if (one) parts.push(`${saysMain || sp.alt ? 'Or press' : 'Press'} ${vn(one.label)}.`);
  if (!m && !sp.alt && !a0 && !a1) parts.push('Nothing to press now.');
  return `${mock}${parts.join(' ')}`.replace(/\s+/g, ' ').trim();
}
