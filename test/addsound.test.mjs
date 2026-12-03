// Add sound screen, the pure logic (no DOM, no Orba): plain error texts, the default name, progress for
// screen readers, My sounds row states, the enabled / why-not rules, the load confirm's way back, the
// audio decode helper (with a stand-in OfflineAudioContext) and the screenshot hook's test WAV.
// The engine tests at the end install the real engine with a fake device, host and UI (no Orba, no
// file traffic: the transfer is either scripted or refused before the port is held).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// The sound builder (core/soundbuild.js) and the transfer module (renderer/soundtransfer.js) belong to
// other parts of the build. If one of them is not there yet, a stand-in with the same names loads, so
// these tests of this screen's own logic still run. When the real files are there, they are used.
const STANDINS = {
  'soundbuild.js': `
    export const MIN_COUNT = 8, MAX_COUNT = 10;
    export const cleanStem = t => { const s = String(t ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 9); return s.toLowerCase() === 'tmp' ? '' : s; };
    export const countForF0 = f => Math.trunc((149 - Math.round(69 + 12 * Math.log2(f / 440))) / 12);
    export const noteName = m => ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'][((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
    export const f0Range = () => ({ min: 22.47, max: 179.7, minName: 'F#0', maxName: 'F#3' });
    export const analyzeSource = () => { throw new Error('stand-in'); };
    export const buildBassSound = () => { throw new Error('stand-in'); };`,
  'soundtransfer.js': 'export function createSoundTransfer() { throw new Error("stand-in"); }',
};
// The engine's transfer goes through a thin wrapper: it records the options the engine passes and,
// when a test sets globalThis.__asMakeTransfer, returns that test's scripted transfer instead of the
// real one (the real one is used otherwise).
const REAL_TRANSFER = new URL('../src/renderer/soundtransfer.js', import.meta.url).href;
const TRANSFER_WRAP = `
  import * as real from ${JSON.stringify(REAL_TRANSFER)};
  export * from ${JSON.stringify(REAL_TRANSFER)};
  export function createSoundTransfer(opts) {
    globalThis.__asTransferOpts = opts;
    const make = globalThis.__asMakeTransfer;
    return make ? make(opts) : real.createSoundTransfer(opts);
  }`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../soundtransfer.js' && String(context.parentURL || '').endsWith('/src/renderer/engines/addsound.js')) {
      return { url: 'standin:transfer-wrap', shortCircuit: true };
    }
    try { return next(specifier, context); } catch (e) {
      const name = specifier.split('/').pop();
      if (e?.code === 'ERR_MODULE_NOT_FOUND' && STANDINS[name]) return { url: `standin:${name}`, shortCircuit: true };
      throw e;
    }
  },
  load(url, context, next) {
    if (url === 'standin:transfer-wrap') return { format: 'module', source: TRANSFER_WRAP, shortCircuit: true };
    if (url.startsWith('standin:')) return { format: 'module', source: STANDINS[url.slice(8)], shortCircuit: true };
    return next(url, context);
  },
});

const E = await import('../src/renderer/engines/addsound.js');
const { decodeToMono48k, wavSeconds, TOO_LONG, MAX_DECODED_SECONDS } = await import('../src/renderer/audio.js');
const V = await import('../src/renderer/views/addsound.js');
const { sawWav } = V;
const { createStore } = await import('../src/renderer/store.js');
const { createActions } = await import('../src/renderer/actions.js');
const { wavBytesToFloat } = await import('../src/core/soundbuild.js');

const clean = t => { const s = String(t ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 9); return s.toLowerCase() === 'tmp' ? '' : s; };
const countFor = f => (f < 22.5 ? 11 : f < 45 ? 10 : f < 90 ? 9 : f < 180 ? 8 : 7);   // the Connect count bands
const env = (o = {}) => ({ looperPhase: 'idle', scenesBusy: false, replaying: false, takenBy: () => null, countFor, minCount: 8, maxCount: 10, rangeText: 'F#0 to F#3', ...o });
const state = ({ device = {}, draft = {}, job = {}, addSound = {}, looper = { phase: 'idle' } } = {}) => ({
  device: { status: 'ready', mode: 'control', modeReason: '', ...device, state: { battery: 87, bassName: 'Epic', ...(device.state || {}) } },
  looper,
  addSound: {
    draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, name: 'Bass1', nameStem: 'Bass1', error: null, ...draft },
    job: { phase: 'idle', stopRequested: false, ...job }, latchStopped: null, mySounds: [], selected: null, ...addSound,
  },
});
const TECH = /§|\bspec\b|\bK\d+\b|0x[0-9a-f]|refused|undefined|null|\[object/i;

test('plainError: every kind of failure becomes one plain sentence and one next step', () => {
  const err = (message, extra = {}) => Object.assign(new Error(message), extra);
  const cases = [
    [err('refused: the Orba battery is at 30 %; writing needs at least 50 % (spec §4, K8); nothing was written'), /^The Orba battery is at 30 %\. Nothing was sent\.$/, /at least 50 %/],
    [err('refused: Artiphon Connect is open. Close it, then try again. Nothing was sent.'), /^Artiphon Connect is open\. Nothing was sent\.$/, /^Close it/],
    [err('Stopped: Artiphon Connect was opened.', { kind: 'connect' }), /^Artiphon Connect was opened, so the send stopped after the file it was on\.$/, /^Close Artiphon Connect, then press Check the Orba\.$/],
    // Round 3: the Connect check that could not run part way is never "was opened"; a load or a check says what it was.
    [err('Stopped: the app could not check whether Artiphon Connect is open.', { kind: 'connect', details: { resume: false } }),
      /^The app could not check whether Artiphon Connect is open, so the send stopped after the file it was on\.$/, /^Close Artiphon Connect if it is open, then press Check the Orba\.$/],
    [err('Stopped: the app could not check whether Artiphon Connect is open.', { kind: 'connect', details: { loadSent: false, assignSent: false } }),
      /^The app could not check whether Artiphon Connect is open, so nothing was loaded\.$/, /if it is open/],
    [err('Stopped: Artiphon Connect was opened.', { kind: 'connect', details: { loadSent: false, assignSent: false } }), /^Artiphon Connect was opened, so nothing was loaded\.$/, /^Close Artiphon Connect, then/],
    [err('Stopped: Artiphon Connect was opened.', { kind: 'connect', details: { verified: [] } }), /^Artiphon Connect was opened, so the check stopped part way\.$/, /Check the Orba/],
    [err('refused: Sending Bass1 stopped early: the app could not check whether Artiphon Connect is open. Nothing was sent. Press Check the Orba first.'), /paused/, /^Close Artiphon Connect if it is open, then press Check the Orba first\.$/],
    [err('refused: The Artiphon Connect check did not work (spawn EPERM). Nothing was sent.'), /could not check/, /Try again/],
    // main.js's own text when its tasklist check fails, and the latch refusal after a Connect stop.
    [err('refused: This app could not check whether Artiphon Connect is open. Close Connect if it is open, then try again. Nothing was sent.'), /could not check/, /Try again/],
    [err('refused: Sending Bass1 stopped early: Artiphon Connect was opened. Nothing was sent. Press Check the Orba first.'), /paused/, /^Close Artiphon Connect, then press Check the Orba first\.$/],
    [err('The Orba is busy: Sending a sound to the Orba'), /busy/, /^Wait/],
    [err('refused: another sound transfer is still running; nothing was sent'), /still running/, /^Wait/],
    [err('refused: Sending Bass1 stopped early: the Orba stopped answering. Nothing was sent. Press Check the Orba first.'), /stopped early/, /Check the Orba first/],
    [err('refused: The app was closed or reloaded while a sound was being sent. Nothing was sent. Press Check the Orba first.'), /paused/, /Check the Orba first/],
    [err("refused: Unplug the Orba's USB cable, plug it back in, then press Check the Orba."), /file open/, /^Unplug/],
    [err('refused: wait 7 more seconds after the stop, then press Check the Orba again; nothing was sent'), /rest/, /^Wait 7 more seconds/],
    // E2-O: a replug does not bring control back after a bad reply in the hold; a restart does.
    [err('the Orba answered, but control did not come back (mode observe)'), /control did not come back/, /^Close the app and start it again, then press Check the Orba\.$/],
    [err('refused: the Orba is not connected'), /not connected/, /^Connect it/],
    [err('WriteFile: no reply (timeout for 09 00 00 01)', { kind: 'timeout' }), /stopped answering/, /Wait 10 seconds/],
    [err('Stopped: you asked to stop.', { kind: 'cancel' }), /as you asked/, /Finish sending/],
    [err('/SamplePools/User/B_1/B0_1.wav is 10 of 20 bytes: a PARTIAL sample left by an earlier run. Do not send this sound from Artiphon Connect until it is removed'), /unfinished copy/, /new name/],
    [err('B0_1.wav: the read-back differs from what was written'), /did not match/, /new name/],
    [err('/Presets/Bass/B_1.artipreset is not on the Orba; install it first'), /not complete/, /Finish sending/],
    [err('refused: the name "a-b" must be 1 to 9 letters or digits (A-Z, a-z, 0-9)'), /name cannot be used/, /letters and numbers/],
    [err('INCEPTION is already your Bass sound.'), /^INCEPTION is already your Bass sound\.$/, /Nothing was sent/],
    [err('refused: this confirmation was already used; this needs a new confirmation to put this sound on the Orba; nothing was sent'), /no longer valid/, /again/],
    [err('CreateDirectory /SamplePools/User/B_1: device answered FileExists (0x12)', { kind: 'device' }), /did not accept a step/, /Check the Orba/],
    [err('something nobody expected'), /could not be finished/, /Diagnostics/],
    ['a plain string', /could not be finished/, /Diagnostics/],
  ];
  for (const [e, text, next] of cases) {
    const p = E.plainError(e);
    assert.match(p.text, text, String(e?.message ?? e));
    assert.match(p.next, next, String(e?.message ?? e));
    assert.doesNotMatch(`${p.text} ${p.next}`, TECH, String(e?.message ?? e));
  }
  // A load whose assign went out but whose answer did not name the sound: one exact text.
  const unclear = E.plainError(err('the Orba reports the Bass sound as "Epic", not "Bass1"', { details: { assignSent: true, loadSent: true, nameMatches: false } }));
  assert.equal(`${unclear.text} ${unclear.next}`, 'The Orba did not answer after the load. Do not switch it off. Wait 10 seconds, then press Check the Orba.');
  // Before the assign, the same message is just a refusal of that step.
  assert.notEqual(E.plainError(err('the load could not be confirmed', { details: { assignSent: false } })).text, unclear.text);
});

test('default name: the file name as a stem that keeps its trailing digits (E3), else the first free of Sound1..Sound99 (ignoring case)', () => {
  const taken = (...names) => n => names.map(E.norm).includes(E.norm(n));
  // E3: a cleaned name over 9 characters that ends in digits keeps those digits at the end.
  assert.equal(E.pickDefaultName('Studio Brootle Subs-07.wav'), 'StudioB07', 'the real cleanStem by default');
  assert.equal(E.pickDefaultName('Studio Brootle Subs-07.wav', taken(), clean), 'StudioB07');
  assert.equal(E.pickDefaultName('Deep Bass 01.wav', taken(), clean), 'DeepBas01');
  assert.equal(E.pickDefaultName('Big Wobble Bass 1-2.wav', taken(), clean), 'BigWobb12', 'digits joined after the dash is dropped');
  assert.equal(E.pickDefaultName('Kick123456789.wav', taken(), clean), '123456789', '9 trailing digits fill the name');
  assert.equal(E.pickDefaultName('Recording 20261201093012.wav', taken(), clean), '201093012', 'more than 9 keep the last 9');
  assert.equal(E.pickDefaultName('Long Name No Digits.wav', taken(), clean), 'LongNameN', 'no trailing digits: the first 9');
  assert.equal(E.pickDefaultName('Subbass01.wav', taken(), clean), 'Subbass01', '9 or fewer: unchanged');
  assert.equal(E.pickDefaultName('Sub-07.wav', taken(), clean), 'Sub07');
  assert.equal(E.pickDefaultName('Studio Brootle Subs-07.wav', taken('STUDIOB07'), clean), 'Sound1', 'taken: the free-name fallback');
  assert.equal(E.pickDefaultName('Studio Brootle Subs-07.wav', taken('studiob07', 'Sound1'), clean), 'Sound2');
  const set = Array.from({ length: 32 }, (_, i) => E.pickDefaultName(`Studio Brootle Subs-${String(i + 1).padStart(2, '0')}.wav`, taken(), clean));
  assert.equal(new Set(set.map(E.norm)).size, 32, 'a numbered set of 32 files gets 32 names');
  assert.ok(set.every(n => /^[A-Za-z0-9]{1,9}$/.test(n)), 'every name is a stem');
  assert.equal(E.pickDefaultName('sub.flac', taken(), clean), 'sub');
  assert.equal(E.pickDefaultName('My Sub.mp3', taken('MYSUB'), clean), 'Sound1');
  assert.equal(E.pickDefaultName('tmp.wav', taken(), clean), 'Sound1', '"tmp" is never a name');
  assert.equal(E.pickDefaultName('---.wav', taken('sound1', 'SOUND2'), clean), 'Sound3');
  assert.equal(E.pickDefaultName('', taken(), clean), 'Sound1');
  assert.equal(E.pickDefaultName('x.wav', () => true, clean), '', 'nothing free');
});

test('progress: 5 % steps for aria-valuenow, a calm aria-valuetext, and speech only at phase and file changes', () => {
  const p = E.progressView({ phase: 'write', file: { i: 9, n: 10 }, label: 'Sending sound file 9 of 9', bytesDone: 4500, bytesTotal: 10000, etaMs: 120000 });
  assert.equal(p.valueNow, 45);
  // F17: the file as the status line names it (the label): sound file 9 of 9; the last one is the settings file; a load names none.
  assert.equal(p.valueText, 'Sound file 9 of 9, 45 percent, about 2 minutes left');
  assert.equal(E.progressView({ phase: 'verify', file: { i: 10, n: 10 }, bytesDone: 1, bytesTotal: 2 }).valueText, 'The settings file, 50 percent');
  assert.equal(E.progressView({ phase: 'load', file: { i: 10, n: 10 }, bytesDone: 1, bytesTotal: 2 }).valueText, '50 percent');
  assert.equal(E.progressView({ phase: 'write', file: { i: 1, n: 1 }, bytesDone: 1, bytesTotal: 2 }).valueText, 'File 1 of 1, 50 percent');
  assert.equal(p.label, 'Sending sound file 9 of 9');
  assert.equal(E.progressView({ phase: 'write', file: { i: 1, n: 10 }, bytesDone: 47, bytesTotal: 100 }).valueNow, 45);
  assert.equal(E.progressView({ phase: 'write', file: { i: 1, n: 10 }, bytesDone: 49, bytesTotal: 1000 }).valueNow, 0);
  assert.equal(E.progressView({ phase: 'verify', file: { i: 10, n: 10 }, bytesDone: 1000, bytesTotal: 1000 }).valueNow, 100);
  assert.equal(E.progressView({ phase: 'check', file: { i: 0, n: 10 }, bytesDone: 0, bytesTotal: 0 }).valueText, '0 percent', 'no file yet, no time yet');
  assert.equal(E.progressView({ phase: 'recover', label: 'Waiting 10 seconds for the Orba, then tidying up' }).label, E.RECOVER_TEXT);
  assert.equal(E.RECOVER_TEXT, 'Waiting 10 seconds for the Orba, then tidying up. Keep it plugged in.');
  assert.equal(E.progressView({ phase: 'recover', label: 'Tidying up' }).label, 'Tidying up. Keep it plugged in.');
  assert.equal(E.etaText(59000), 'less than a minute left');
  assert.equal(E.etaText(60000), 'about 1 minute left');
  assert.equal(E.etaText(150000), 'about 3 minutes left');
  assert.equal(E.etaText(null), '');
  const w3 = E.progressView({ phase: 'write', file: { i: 3, n: 10 }, label: 'Sending sound file 3 of 9' });
  assert.equal(E.announceFor(null, w3), 'Sending sound file 3 of 9');
  assert.equal(E.announceFor(w3, E.progressView({ phase: 'write', file: { i: 3, n: 10 }, label: 'Sending sound file 3 of 9', bytesDone: 5, bytesTotal: 9 })), null, 'bytes alone say nothing');
  assert.equal(E.announceFor(w3, E.progressView({ phase: 'verify', file: { i: 3, n: 10 }, label: 'Checking sound file 3 of 9' })), 'Checking sound file 3 of 9');
  assert.equal(E.announceFor(w3, E.progressView({ phase: 'write', file: { i: 4, n: 10 }, label: 'Sending sound file 4 of 9' })), 'Sending sound file 4 of 9');
  assert.equal(E.announceFor(w3, E.progressView({ phase: 'done', label: 'Done' })), null, 'the engine says the result itself');
});

test('My sounds row states in plain text', () => {
  const app = (o = {}) => ({ source: 'app', title: 'Bass1', installedAt: null, lastResult: null, ...o });
  assert.deepEqual(E.rowState(app()), { key: 'pc', text: 'On this PC only' });
  assert.deepEqual(E.rowState(app({ lastResult: 'not sent' })), { key: 'pc', text: 'On this PC only' });
  assert.deepEqual(E.rowState(app({ lastResult: 'sending 2026-11-29T10:00:00.000Z' })), { key: 'stopped', text: 'Stopped: the app closed while sending' });
  assert.deepEqual(E.rowState(app({ lastResult: 'stopped 3 of 10' })), { key: 'stopped', text: 'Stopped: 3 of 10 files on the Orba' });
  assert.deepEqual(E.rowState(app({ installedAt: '2026-11-29T10:00:00.000Z', lastResult: 'on the Orba' })), { key: 'onorba', text: 'On your Orba' });
  assert.deepEqual(E.rowState(app({ installedAt: '2026-11-29T10:00:00.000Z', lastResult: 'on the Orba' }), 'BASS1'), { key: 'bass', text: 'Your Bass sound now' });
  assert.deepEqual(E.rowState(app({ lastResult: 'stopped 3 of 10' }), 'Bass1').key, 'stopped', 'a stopped sound is never called the Bass sound');
  assert.deepEqual(E.rowState(app({ lastResult: 'partial' })), { key: 'partial', text: E.PARTIAL_TEXT });
  const con = (o = {}) => ({ source: 'connect', title: 'INCEPTION', ...o });
  assert.deepEqual(E.rowState(con()), { key: 'connect', text: 'Made in Artiphon Connect' });
  assert.deepEqual(E.rowState(con({ onOrba: true })), { key: 'onorba', text: 'On your Orba' });
  assert.deepEqual(E.rowState(con(), 'Inception'), { key: 'bass', text: 'Your Bass sound now' });
});

test('files of a stopped send that are verified on the Orba', () => {
  assert.equal(E.filesOnOrba(null), 0);
  const details = { wavs: [{ status: 'written', readBackEqual: true }, { status: 'already there' }, { status: 'written', readBackEqual: false }], preset: null };
  assert.equal(E.filesOnOrba(details), 2);
  assert.equal(E.filesOnOrba({ ...details, presetAlreadyThere: true }), 3);
  assert.equal(E.filesOnOrba({ ...details, preset: { status: 'written', readBackEqual: true } }), 3);
});

test('Put it on your Orba: available only when everything is ready; otherwise it says why', () => {
  const why = (o, e) => E.sendBlocker(state(o), env(e));
  assert.equal(why({}), null);
  assert.equal(why({ job: { phase: 'sending' } }), 'Wait until the current job on the Orba finishes.');
  assert.equal(why({ draft: { phase: 'empty' } }), 'Choose a sound first.');
  assert.match(why({ draft: { phase: 'reading' } }), /still being read/);
  assert.equal(why({ draft: { phase: 'error', error: 'This file is silent.' } }), 'This file is silent.');
  assert.match(why({ draft: { nameStem: '' } }), /^Type a name/);
  assert.equal(why({}, { takenBy: () => ({ name: 'Epic', stopped: false }) }), 'There is already a Bass sound called Epic. Pick another name.');
  assert.match(why({}, { takenBy: () => ({ name: 'Bass1', stopped: true }) }), /stopped part way.*Finish sending/);
  assert.match(why({ draft: { analysis: { f0: 300 } } }), /outside the range.*F#0 to F#3/);
  assert.equal(why({ addSound: { latchStopped: 'Sending Bass1 stopped early: the Orba stopped answering.' } }), 'An earlier send stopped early. Press Check the Orba first.');
  assert.equal(why({ device: { status: 'searching' } }), 'Connect your Orba with USB first.');
  assert.equal(why({ device: { mode: 'observe', modeReason: 'Waiting for a stable reading.' } }), 'Read-only right now: Waiting for a stable reading.');
  assert.match(why({ looper: { phase: 'recording' } }, { looperPhase: 'recording' }), /looper/);
  assert.match(why({}, { scenesBusy: true }), /scene/);
  assert.match(why({}, { replaying: true }), /replay/);
  assert.equal(why({ device: { state: { battery: 30 } } }), 'Charge the Orba to at least 50 % (now 30 %).');
  assert.equal(why({ device: { state: { battery: undefined } } }), null, 'an unknown battery does not block (the transfer checks it)');
});

test('Stop after this file: only while sending, and never tied to the device mode', () => {
  assert.equal(E.stopEnabled(state({ job: { phase: 'sending' }, device: { mode: 'observe', modeReason: 'Sending a sound to the Orba' } })), true);
  assert.equal(E.stopEnabled(state({ job: { phase: 'sending', stopRequested: true } })), false);
  for (const phase of ['idle', 'saving', 'loading', 'checking']) assert.equal(E.stopEnabled(state({ job: { phase } })), false, phase);
});

test('Use it as your Bass sound / Finish sending / Check the Orba / Recycle Bin: the row and the Orba decide', () => {
  const on = { source: 'app', title: 'Bass1', installedAt: '2026-11-29T10:00:00.000Z', lastResult: 'on the Orba' };
  const pc = { source: 'app', title: 'Bass1', lastResult: null };
  const stopped = { source: 'app', title: 'Bass1', lastResult: 'stopped 3 of 10' };
  const partial = { source: 'app', title: 'Bass1', lastResult: 'partial' };
  const con = { source: 'connect', title: 'INCEPTION' };
  const s = state();
  // load
  assert.equal(E.loadBlocker(s, env(), null), 'Pick a sound in My sounds first.');
  assert.equal(E.loadBlocker(s, env(), pc), 'Put Bass1 on your Orba first.');
  assert.match(E.loadBlocker(s, env(), stopped), /not complete.*Finish sending/);
  assert.equal(E.loadBlocker(s, env(), partial), E.PARTIAL_TEXT);
  assert.equal(E.loadBlocker(state({ device: { state: { bassName: 'bass1' } } }), env(), on), 'Bass1 is already your Bass sound.');
  assert.equal(E.loadBlocker(s, env(), on), null);
  assert.equal(E.loadBlocker(s, env(), con), null);
  assert.match(E.loadBlocker(state({ addSound: { latchStopped: 'x' } }), env(), on), /Check the Orba first/);
  assert.equal(E.loadBlocker(state({ job: { phase: 'checking' } }), env(), on), 'Wait until the current job on the Orba finishes.');
  // resume
  assert.equal(E.resumeBlocker(s, env(), stopped), null);
  assert.equal(E.resumeBlocker(s, env(), pc), null);
  assert.equal(E.resumeBlocker(s, env(), con), null);
  assert.match(E.resumeBlocker(s, env(), on), /on your Orba already/);
  assert.equal(E.resumeBlocker(s, env(), partial), E.PARTIAL_TEXT);
  assert.equal(E.resumeBlocker(state({ device: { state: { battery: 20 } } }), env(), stopped), 'Charge the Orba to at least 50 % (now 20 %).');
  // check: only after a stop, whatever the mode (the Orba stays read-only after a stop)
  assert.match(E.checkBlocker(s, env()), /Nothing to check/);
  const latched = { addSound: { latchStopped: 'Sending Bass1 stopped early: the Orba stopped answering.' } };
  assert.equal(E.checkBlocker(state({ ...latched, device: { mode: 'observe', modeReason: 'A sound transfer stopped early.' } }), env()), null);
  assert.equal(E.checkBlocker(state({ ...latched, device: { status: 'searching' } }), env()), 'Connect your Orba with USB first.');
  assert.match(E.checkBlocker(state(latched), env({ looperPhase: 'overdub' })), /looper/);
  // trash
  assert.equal(E.trashBlocker(s, on), null);
  assert.match(E.trashBlocker(s, con), /Artiphon Connect/);
  assert.equal(E.trashBlocker(state({ job: { phase: 'sending' } }), on), 'Wait until the current job on the Orba finishes.');
});

test('Lower / Higher stop at the sample-count limits and say which limit; Detected only after a move', () => {
  const draft = (f0, shift = 0) => ({ phase: 'ready', analysis: { f0 }, shift });
  assert.equal(E.shiftBlocker(draft(55), -1, env()), null);
  assert.equal(E.shiftBlocker(draft(55), +1, env()), null);
  assert.equal(E.shiftBlocker(draft(23), -1, env()), 'This is the lowest note this app can make a Bass sound for (F#0 to F#3).');
  assert.equal(E.shiftBlocker(draft(178), +1, env()), 'This is the highest note this app can make a Bass sound for (F#0 to F#3).');
  assert.equal(E.shiftBlocker(draft(178, -3), +1, env()), null, 'the shift counts');
  assert.match(E.shiftBlocker(draft(55), 0, env()), /already the detected/);
  assert.equal(E.shiftBlocker(draft(55, 2), 0, env()), null);
  assert.match(E.shiftBlocker({ phase: 'empty' }, -1, env()), /^Choose a sound first\.$/);
  assert.equal(E.claimedF0(55, 12), Math.fround(110));
  assert.equal(E.claimedF0(55, -12), Math.fround(27.5));
});

test('the load confirm says how to go back, and sizes and times are plain', () => {
  assert.deepEqual(E.goBackLine('INCEPTION', { mine: [{ name: 'INCEPTION', ref: 'connect:INCEPTION_x.artipreset' }] }),
    { kind: 'mine', ref: 'connect:INCEPTION_x.artipreset', text: 'To go back, press Put INCEPTION back.' });
  assert.deepEqual(E.goBackLine('Epic', { library: [{ name: 'Epic', ref: 'ShakeTheWalls_1.artipreset' }] }),
    { kind: 'library', ref: 'ShakeTheWalls_1.artipreset', text: 'To go back, press Put Epic back.' });
  assert.equal(E.goBackLine('Something', { mine: [], library: [] }).text, 'To go back, pick any Bass sound on the Sounds screen.');
  assert.equal(E.goBackLine('', { library: [{ name: '', ref: 'x' }] }).kind, null);
  assert.equal(E.minutesFor(2_400_000), 9);
  assert.equal(E.minutesFor(1000), 1);
  assert.equal(E.mbText(2_400_000), '2.4 MB');
  assert.equal(E.mbText(10), '0.1 MB');
});

test('decodeToMono48k: one 48 kHz channel (the average), the exact bytes of a view, a plain error', async () => {
  const had = Object.hasOwn(globalThis, 'OfflineAudioContext'), prev = globalThis.OfflineAudioContext;
  let gotRate = null, gotBytes = null;
  try {
    globalThis.OfflineAudioContext = class {
      constructor(_ch, _len, rate) { gotRate = rate; }
      async decodeAudioData(buf) {
        gotBytes = [...new Uint8Array(buf)];
        return { numberOfChannels: 2, length: 3, getChannelData: c => Float32Array.from(c ? [1, 0, -1] : [0, 1, 1]) };
      }
    };
    const view = new Uint8Array([9, 9, 1, 2, 3, 9]).subarray(2, 5);
    const r = await decodeToMono48k(view);
    assert.equal(gotRate, 48000);
    assert.deepEqual(gotBytes, [1, 2, 3]);
    assert.deepEqual([...r.mono], [0.5, 0.5, 0]);
    assert.equal(r.channels, 2);
    assert.equal(r.seconds, 3 / 48000);
    globalThis.OfflineAudioContext = class { async decodeAudioData() { throw new Error('EncodingError: Unable to decode audio data'); } };
    await assert.rejects(decodeToMono48k(new Uint8Array([1, 2, 3])), { message: 'This file could not be read as audio.' });
  } finally {
    if (had) globalThis.OfflineAudioContext = prev; else delete globalThis.OfflineAudioContext;
  }
});

test('the screenshot hook\'s test sound is a canonical 44-byte mono 16-bit 48 kHz WAV; its length reads back', () => {
  const w = sawWav(55, 2);
  assert.equal(w.length, 44 + 2 * 96000);
  const v = new DataView(w.buffer);
  const tag = o => String.fromCharCode(...w.subarray(o, o + 4));
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([v.getUint32(4, true), v.getUint32(16, true), v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true), v.getUint32(40, true)],
    [w.length - 8, 16, 1, 1, 48000, 96000, 2, 16, w.length - 44]);
  assert.equal(wavSeconds(w), 2);
  assert.equal(wavSeconds(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])), null);
});

test('static: every job action is window-only and click-only; no native disabled; no file-layer calls here', () => {
  const src = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  for (const id of ['send', 'resume', 'load', 'putBack', 'check', 'trash', 'drop']) {
    const line = src.split('\n').find(l => l.includes(`id: 'addsound.${id}'`));
    assert.ok(line, id);
    assert.match(line, /external: false/, id);
    assert.match(line, /noKey: true/, id);
  }
  assert.match(src.split('\n').find(l => l.includes("id: 'addsound.stop'")), /burstMs: 0, enabled: stopEnabled/);
  const view = readFileSync(new URL('../src/renderer/views/addsound.js', import.meta.url), 'utf8');
  assert.doesNotMatch(view, /\.disabled\s*=/);
  for (const f of [src, view, readFileSync(new URL('../src/renderer/audio.js', import.meta.url), 'utf8')]) {
    assert.doesNotMatch(f, /new FileSession\(|readOnly\s*:\s*false|allowWrite|\.writeFile\s*\(|\.mkdir\s*\(|\.deleteFile\s*\(|loadBassPreset\s*\(|enableLoadSound/);
  }
});

// ---- fixes from the review: pure parts ------------------------------------------------------------
test('plainError: the template gate, a load or send with no answer after it, and this engine\'s own refusals', () => {
  const err = (message, extra = {}) => Object.assign(new Error(message), extra);
  // builder-2: a gate refusal names Connect's template, but Connect is not open.
  const gate = E.plainError(err("refused: this preset is not made from Artiphon Connect's Bass template: noteThresholds \"20,32\" are not the ones for note 19", { rule: 7 }));
  assert.equal(gate.text, 'This sound did not pass the app’s safety check. Nothing was sent.');
  assert.equal(gate.next, 'Press Change name or note, then Note lower or Note higher, or choose another file.');
  for (const m of ['the note would need 30 samples', 'This note is outside the range this app can make Bass sounds for.']) assert.match(E.plainError(err(m)).next, /^Press Change name or note, then Note lower or Note higher/, m);
  assert.doesNotMatch(`${gate.text} ${gate.next}`, /Artiphon Connect|Close it/);
  // v1 (F7): the gate's own text is "this preset does not match the Bass template"; same plain words.
  const gate1 = E.plainError(err('refused: this preset does not match the Bass template: noteThresholds "20,32" are not the ones for note 19', { rule: 7 }));
  assert.deepEqual(gate1, gate);
  // device-safety-1: the load was answered and named, then the Orba did not answer (the release's reads).
  const load = E.plainError(err('Loading Bass1 stopped early: the Orba did not answer after it.', { details: { assignSent: true, nameMatches: true, answeredAfter: false } }));
  assert.equal(`${load.text} ${load.next}`, 'The Orba did not answer after the load. Do not switch it off. Wait 10 seconds, then press Check the Orba.');
  const send = E.plainError(err('Sending Bass1 stopped early: the Orba did not answer after it.', { details: { wavs: [], answeredAfter: false } }));
  assert.equal(send.text, 'The Orba did not answer after the send.');
  assert.match(send.next, /Check the Orba/);
  // regressions-1: a refusal worded by the engine itself (the hold re-check) stays as it is.
  const own = E.plainError(err('The looper is busy with a take. Wait until it stops.', { own: true }));
  assert.deepEqual(own, { text: 'The looper is busy with a take.', next: 'Wait until it stops.' });
  for (const p of [gate, load, send, own]) assert.doesNotMatch(`${p.text} ${p.next}`, TECH);
});

test('the port map check counts as busy for every send, load and check (regressions-1)', () => {
  const p = 'The port map check is playing test notes. Finish or stop it first.';
  assert.equal(E.sidePreflight({ portChecking: true }), p);
  assert.equal(E.sendBlocker(state(), env({ portChecking: true })), p);
  assert.equal(E.loadBlocker(state(), env({ portChecking: true }), { source: 'app', title: 'Bass1', installedAt: 'x', lastResult: 'on the Orba' }), p);
  assert.equal(E.checkBlocker(state({ addSound: { latchStopped: 'x' } }), env({ portChecking: true })), p);
  assert.equal(E.sidePreflight({}), null);
});

test('a name taken by an own sound that is not on the Orba points to its My sounds button (screen-4)', () => {
  const why = t => E.sendBlocker(state(), env({ takenBy: () => t }));
  // The button by the name the sound's own screen in My sounds gives it.
  assert.equal(why({ name: 'Wobble', stopped: false, stateKey: 'pc' }), 'Wobble is in My sounds. Pick it there and press Send Wobble to the Orba, or type another name.');
  assert.equal(why({ name: 'Wobble', stopped: true, stateKey: 'stopped' }), 'Wobble stopped part way. Pick it in My sounds and press Finish sending Wobble, or type another name.');
  assert.equal(why({ name: 'Epic', stopped: false }), 'There is already a Bass sound called Epic. Pick another name.');
  assert.equal(why({ name: 'Wobble', stopped: false, stateKey: 'onorba' }), 'There is already a Bass sound called Wobble. Pick another name.');
  // After a send that sent nothing, the next step names the button on screen (SEND's Main and SOUND's
  // Main are both "Send <title> to the Orba…"), never a place to go to first.
  assert.equal(E.sendAgainNext('Close it, then try again.', 'Wob'), 'Close it, then press Send Wob to the Orba.');
  assert.equal(E.sendAgainNext('Try again in a moment.', 'Wob'), 'Press Send Wob to the Orba.');
  assert.equal(E.sendAgainNext('Wait until it stops.', 'Wob'), 'Wait until it stops. Then press Send Wob to the Orba.');
  assert.equal(E.sendAgainNext('Press the button again and confirm.', 'Wob'), 'Press Send Wob to the Orba and confirm again.');
  assert.equal(E.sendAgainNext('Try again in a moment.'), 'Press Send it to the Orba.', 'no title: the generic name, still no "in My sounds"');
  for (const t of [E.sendAgainNext('x', 'Wob'), E.sendAgainNext('', 'Wob')]) assert.doesNotMatch(t, /in My sounds/);
});

test('a load that found files missing marks the row so Finish sending is offered (screen-2)', () => {
  assert.deepEqual(E.rowState({ source: 'app', title: 'Bass1', installedAt: '2026-11-29T10:00:00.000Z', lastResult: 'incomplete' }), { key: 'stopped', text: 'Not complete on the Orba' });
  assert.equal(E.rowState({ source: 'app', title: 'Bass1', installedAt: 'x', lastResult: 'incomplete' }, 'Bass1').key, 'stopped');
  assert.equal(E.resumeBlocker(state(), env(), { source: 'app', title: 'Bass1', installedAt: 'x', lastResult: 'incomplete' }), null);
});

test('a Connect sound\'s check is worded as what it does: it writes what is missing (screen-7)', () => {
  const plan = { wavs: Array.from({ length: 9 }), totalBytes: 1_300_000 };
  const w = E.resumeWording({ source: 'connect', title: 'INCEPTION', stateKey: 'connect' }, plan);
  // v1 (F7) names the writing Connect-row button "Finish putting <title> on the Orba…"; its confirm and
  // every text that points at it use that name.
  assert.equal(w.title, 'Finish putting INCEPTION on your Orba?');
  assert.equal(w.confirmLabel, 'Finish putting it on the Orba');
  assert.match(w.lines.join(' '), /Every file of INCEPTION on the Orba is read back and checked/);
  assert.match(w.lines.join(' '), /missing on the Orba is written/);
  assert.match(w.lines.join(' '), /Nothing is overwritten and nothing is loaded/);
  assert.equal(E.RESUME_LABEL.connect, 'Finish putting it on the Orba…');
  assert.equal(E.connectResumeName('INCEPTION'), 'Finish putting INCEPTION on the Orba');
  assert.equal(V.rowAction({ source: 'connect', title: 'INCEPTION', stateKey: 'connect' }).label, `${E.connectResumeName('INCEPTION')}…`);
  const rec = E.recoverySteps({ addSound: { stoppedRun: { rowId: 'connect:x', kind: 'install', rung: null }, job: { phase: 'idle' },
    mySounds: [{ id: 'connect:x', source: 'connect', title: 'INCEPTION', stateKey: 'connect' }] } }, 0);
  assert.equal(rec.steps[2].text, 'Then press Finish putting INCEPTION on the Orba.');
  assert.equal(E.resumeWording({ source: 'app', title: 'Bass1', stateKey: 'stopped' }, plan).title, 'Finish sending Bass1?');
  assert.equal(E.resumeWording({ source: 'app', title: 'Bass1', stateKey: 'pc' }, plan).confirmLabel, 'Put it on the Orba');
  const view = readFileSync(new URL('../src/renderer/views/addsound.js', import.meta.url), 'utf8');
  assert.doesNotMatch(view, /Check it on the Orba/, 'the view uses the engine\'s labels');
});

test('Esc on the Add sound screen: Stop while sending, a word during other jobs, and nothing over a take, replay or port check (screen-3, screen-8, regressions-6)', () => {
  const k = o => V.escapeKind({ phase: 'idle', draftPhase: 'ready', ...o });
  assert.equal(k({ phase: 'sending' }), 'stop');
  assert.equal(k({ phase: 'sending', sideBusy: true }), 'stop', 'the send\'s Stop stays');
  for (const phase of ['saving', 'loading', 'checking']) assert.equal(k({ phase }), 'busy', `${phase}: never clear the file`);
  assert.equal(k({ phase: 'sending', stopRequested: true }), 'busy');
  assert.equal(k({}), 'clear');
  assert.equal(k({ nameFocused: true, nameText: 'Wob' }), 'name');
  assert.equal(k({ draftPhase: 'empty' }), null);
  for (const o of [{}, { nameFocused: true, nameText: 'Wob' }, { phase: 'loading' }]) assert.equal(k({ ...o, sideBusy: true }), null, JSON.stringify(o));
  assert.match(E.busyEscText({ phase: 'loading' }), /^The load cannot be stopped\./);
  assert.match(E.busyEscText({ phase: 'checking' }), /^The check cannot be stopped\./);
  assert.match(E.busyEscText({ phase: 'saving' }), /saved on this PC/);
  assert.equal(E.busyEscText({ phase: 'sending', stopRequested: true }), E.STOP_TEXT);
  assert.equal(E.jobGoesOn({ phase: 'loading', current: { title: 'Wob' } }), 'Loading Wob goes on.');
  assert.equal(E.jobGoesOn({ phase: 'idle' }), '');
  // The view's own Esc rule (escapeFor, with the engine's sideBusy) is tested in addsound-model.test.mjs.
});

test('a focused button that hides hands its focus to its neighbour (screen-6)', () => {
  const doc = { activeElement: null };
  const mk = name => {
    const n = { name, cls: new Set(), focused: 0, opts: null };
    n.classList = { toggle: (c, on) => (on ? n.cls.add(c) : n.cls.delete(c)) };
    n.focus = o => { n.focused++; n.opts = o; doc.activeElement = n; };
    return n;
  };
  const check = mk('check'), send = mk('send');
  doc.activeElement = check;
  V.showKeepingFocus(check, false, send, doc);
  assert.equal(doc.activeElement, send);
  assert.deepEqual(send.opts, { preventScroll: true });
  assert.ok(check.cls.has('as-gone'));
  V.showKeepingFocus(check, true, send, doc);
  assert.ok(!check.cls.has('as-gone'));
  V.showKeepingFocus(check, false, send, doc);   // not focused: the focus is left where it is
  assert.equal(send.focused, 1);
  // The spot fallback (Main, Alt, the frame) is tested in addsound-model.test.mjs.
});

test('Stop all sound says the notes off wait for the transfer while the Orba is held (regressions-4)', () => {
  const app = readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const start = app.indexOf("def({ id: 'panic'");
  assert.ok(start >= 0);
  const def = app.slice(start, app.indexOf('} });', start));
  assert.match(def, /device\.held/);
  assert.match(def, /All notes off will be sent to it when the transfer ends\./);
  assert.match(def, /'Stopped all sound\.'/);
});

test('decodeToMono48k refuses more than 10 minutes of decoded sound before mixing it (screen-1 hardening)', async () => {
  const had = Object.hasOwn(globalThis, 'OfflineAudioContext'), prev = globalThis.OfflineAudioContext;
  let mixed = 0;
  try {
    assert.equal(MAX_DECODED_SECONDS, 600);
    globalThis.OfflineAudioContext = class { async decodeAudioData() { return { numberOfChannels: 2, length: 600 * 48000 + 1, getChannelData: () => { mixed++; return new Float32Array(1); } }; } };
    await assert.rejects(decodeToMono48k(new Uint8Array([1, 2, 3])), { message: TOO_LONG });
    assert.equal(mixed, 0, 'nothing was mixed');
    assert.equal(TOO_LONG, 'This file is too long (over 10 minutes). Cut it shorter first.');
  } finally {
    if (had) globalThis.OfflineAudioContext = prev; else delete globalThis.OfflineAudioContext;
  }
});

// ---- the engine, installed with a fake device, host and UI -----------------------------------------
const ID = 'Bass1_' + 'a'.repeat(32);
const PRESET = `Bass1_${'a'.repeat(32)}.artipreset`;
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

function fakeDevice() {
  const subs = new Map();
  const dev = {
    status: 'ready', mode: 'control', modeReason: '', held: null, holds: [], bassLoaded: [], stops: 0,
    on(ev, fn) { if (!subs.has(ev)) subs.set(ev, new Set()); subs.get(ev).add(fn); return () => subs.get(ev).delete(fn); },
    async holdForFiles(reason, opts = {}) {
      dev.holds.push({ reason, opts });
      dev.held = reason;
      return { transport: { request: async () => { throw new Error('no Orba in this test'); } }, release: async () => { dev.held = null; return { mode: 'control', modeReason: '' }; } };
    },
    noteBassLoaded(o) { dev.bassLoaded.push({ ...o, whileHeld: dev.held }); },
    noteTransferStopped() { dev.stops++; },
    emit(ev, ...a) { for (const fn of subs.get(ev) || []) fn(...a); },
  };
  return dev;
}

/** A scripted transfer: methods get (t, ...args); t.opts are the engine's createSoundTransfer options. */
function scripted(over = {}, { latch = null } = {}) {
  return opts => {
    const t = {
      opts, latch,
      planSound: s => ({ title: s.title, preset: { name: s.presetName, size: 100 }, wavs: Array.from({ length: 9 }, (_, i) => ({ name: `w${i}.wav` })), totalBytes: 9000 }),
      installAndVerify: async () => ({ ok: true }),
      loadAfterVerify: async sound => ({ ok: true, bassBefore: 'Epic', bassAfter: sound.title, nameMatches: true, assignSent: true }),
      healthCheck: async () => { t.latch = null; t.info = null; return { ok: true }; },
      verifyOnOrba: async () => ({ ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'control', rate: { bytes: 1000, ms: 100 } }),
      noteReconnected() {},
      init: async () => t.latch,
      get stopped() { return t.latch; },
      get stopInfo() { return t.info ?? null; },
      get busy() { return false; },
    };
    for (const [k, fn] of Object.entries(over)) t[k] = (...a) => fn(t, ...a);
    return t;
  };
}

/** An app-made sound saved on this PC (manifest as host.sounds keeps it). */
const savedSound = (manifest = {}) => ({ id: ID, presetName: PRESET, presetBytes: new Uint8Array([60, 63]), poolFolder: 'Bass1_' + 'b'.repeat(32),
  manifest: { title: 'Bass1', stem: 'Bass1', noteName: 'A1', count: 9, totalBytes: 9000, createdAt: '2026-11-29T10:00:00.000Z', installedAt: null, loadedAt: null, lastResult: null, ...manifest } });

// flags: the fake device is a simulated Orba ({ mock: true }); v1 enforces the first-time checks and the
// checklist only on a real Orba ({}) or with { mock: true, mockRungs: true }, so the v0 tests keep it off.
async function engineHarness({ transfer = null, marker = null, sounds = [], connect = null, confirm = () => true, onSave = null, flags = { mock: true }, bass = 'Epic', settings = null, hostExtra = {}, library = null, device: devOpts = {}, actionsExtra = null } = {}) {
  globalThis.__asMakeTransfer = transfer;
  const statuses = [], statusLog = [], confirms = [], updates = [], logs = [], pending = [], busy = [];
  const origLog = console.log;
  console.log = (...a) => { if (a[0] === '[addsound]') logs.push(a.slice(1).join(' ')); else origLog(...a); };
  let mark = marker, portAsking = false;
  const store = createStore({ device: { status: 'ready', mode: 'control', modeReason: '', state: { battery: 90, bassName: bass, key: 24 } }, looper: { phase: 'idle' } });
  const dev = fakeDevice();
  const actions = createActions({ onStatus: t => statuses.push(t), onError: t => statuses.push(t), burstMs: () => 0 });
  const ui = {
    status: (t, level = 'info', opts = {}) => { statuses.push(t); statusLog.push({ t, level, opts }); },
    confirm: async o => { confirms.push(o); return confirm(o); },
    h: (tag, props, ...kids) => ({ tag, props, kids }),
    pushEscape: () => () => {},
  };
  const db = new Map(sounds.map(s => [s.id, structuredClone(s)]));
  const host = {
    connectCheck: async () => (connect ? connect() : null),
    data: { write: async () => {} },
    transferState: { get: async () => mark, set: async o => { mark = o; }, clear: async () => { mark = null; } },
    sounds: {
      list: async () => [...db.values()].map(s => ({ id: s.id, manifest: structuredClone(s.manifest) })),
      save: async o => { if (onSave) await onSave(o); db.set(o.id, { id: o.id, presetName: `${o.id}.artipreset`, presetBytes: o.presetBytes, poolFolder: o.poolFolder, manifest: structuredClone(o.manifest) }); },
      read: async id => { const s = db.get(id); return { manifest: structuredClone(s.manifest), presetName: s.presetName, presetBytes: s.presetBytes, poolFolder: s.poolFolder, samples: {} }; },
      update: async (id, patch) => { updates.push([id, patch]); Object.assign(db.get(id).manifest, patch); },
      trash: async id => { db.delete(id); },
      openFolder: async () => {},
    },
    setBusy: async t => { busy.push(t); }, keepAwake: async () => {},
    setPendingBass: async o => { pending.push(o); },
    ...hostExtra,
  };
  Object.assign(dev, devOpts);
  const ctx = { store, device: dev, actions, ui, host, engines: {}, flags, allowedFiles: new Set() };
  if (settings) {
    // As app.js: settings live in the store and are saved through ctx.settings.save.
    store.set({ settings: { ...settings } });
    ctx.settings = { get: () => store.get().settings, save: p => { settings.saves = (settings.saves || 0) + 1; store.set({ settings: { ...store.get().settings, ...p } }); } };
  }
  if (library) store.set({ library });
  actions.setContext(ctx);
  actions.define({ id: 'diag.portCheck.cancel', label: 'Port map check: stop', enabled: () => portAsking, run: () => { portAsking = false; } });
  actionsExtra?.(actions, store);
  let api;
  try { api = await E.default.install(ctx); } catch (e) { console.log = origLog; globalThis.__asMakeTransfer = null; throw e; }
  ctx.engines.addsound = api;
  await tick();
  const A = () => store.get().addSound;
  return {
    ctx, store, dev, api, actions, statuses, statusLog, confirms, updates, logs, db, A, pending, busy,
    get marker() { return mark; },
    setPortAsking: on => { portAsking = on; },
    run: (id, args = {}) => actions.run(id, args, { source: 'click' }),
    row: id => A().mySounds.find(r => r.id === id),
    done() { console.log = origLog; globalThis.__asMakeTransfer = null; },
  };
}

/** A WAV goes in through the engine with a stand-in decoder (the real analysis and builder run). */
async function withDecoder(fn, decode = buf => { const f = wavBytesToFloat(new Uint8Array(buf)); return { numberOfChannels: 1, length: f.length, getChannelData: () => f }; }) {
  const had = Object.hasOwn(globalThis, 'OfflineAudioContext'), prev = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class { async decodeAudioData(buf) { return decode(buf); } };
  try { return await fn(); } finally { if (had) globalThis.OfflineAudioContext = prev; else delete globalThis.OfflineAudioContext; }
}

test('engine: a stop left by a reload keeps the device read-only from the start, and so does any later latch (device-safety-2)', async () => {
  // The real transfer: its leftover marker sets the latch at init; the engine tells the device.
  const h = await engineHarness({ marker: { kind: 'install', presetName: PRESET, startedAt: '2026-11-29T10:00:00.000Z' } });
  try {
    assert.ok(h.api.transfer.stopped, 'latched by the marker');
    assert.equal(h.dev.stops, 1, 'the device was told before anything else ran');
    assert.equal(h.A().latchStopped, h.api.transfer.stopped);
  } finally { h.done(); }
  const clean = await engineHarness();
  try { assert.equal(clean.dev.stops, 0, 'no latch, nothing to tell'); } finally { clean.done(); }
  // A run that ends latched: the device hears it too (syncLatch).
  const s = await engineHarness({
    sounds: [savedSound()],
    transfer: scripted({ installAndVerify: async t => { t.latch = 'Sending Bass1 stopped early: the Orba stopped answering.'; throw Object.assign(new Error('WriteFile: no reply'), { kind: 'timeout', details: { wavs: [], preset: null } }); } }),
  });
  try {
    assert.equal(s.dev.stops, 0);
    assert.equal(await s.run('addsound.resume'), true);
    assert.equal(s.dev.stops, 1);
    assert.equal(s.A().latchStopped, 'Sending Bass1 stopped early: the Orba stopped answering.');
  } finally { s.done(); }
});

test('engine: the load is journaled through onAssignSent while the port is still held, and only once (device-safety-4)', async () => {
  let seenInRun = null, h = null;
  h = await engineHarness({
    sounds: [savedSound({ installedAt: '2026-11-29T10:00:00.000Z', lastResult: 'on the Orba' })],
    transfer: scripted({
      loadAfterVerify: async (t, sound) => {
        t.opts.onAssignSent(sound.presetName);
        seenInRun = h.dev.bassLoaded.length;   // before the transfer returns, i.e. before control comes back
        await tick();
        return { ok: true, bassBefore: 'Epic', bassAfter: 'Bass1', nameMatches: true, assignSent: true };
      },
    }),
  });
  try {
    assert.equal(typeof globalThis.__asTransferOpts.onAssignSent, 'function');
    assert.equal(await h.run('addsound.load'), true);
    assert.equal(seenInRun, 1, 'journaled inside the run');
    assert.deepEqual(h.dev.bassLoaded.map(x => x.presetName), [PRESET], 'and only once');
  } finally { h.done(); }
  // A transfer that does not report the assign: the engine still journals it (once, late).
  const old = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: scripted() });
  try {
    await old.run('addsound.load');
    assert.deepEqual(old.dev.bassLoaded.map(x => x.presetName), [PRESET]);
  } finally { old.done(); }
  // device-safety-1 (c): answered and named, then no answer after it: an error, journaled once.
  const quiet = await engineHarness({
    sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })],
    transfer: scripted({ loadAfterVerify: async (t, sound) => {
      t.opts.onAssignSent(sound.presetName);
      t.latch = 'Loading Bass1 stopped early: the Orba did not answer after it.';
      throw Object.assign(new Error('the Orba did not answer after the load'), { details: { assignSent: true, nameMatches: true, answeredAfter: false } });
    } }),
  });
  try {
    await quiet.run('addsound.load');
    assert.equal(`${quiet.A().job.error.text} ${quiet.A().job.error.next}`, 'The Orba did not answer after the load. Do not switch it off. Wait 10 seconds, then press Check the Orba.');
    assert.equal(quiet.dev.bassLoaded.length, 1);
    assert.equal(quiet.dev.stops, 1, 'the latch reaches the device');
    assert.ok(!quiet.statuses.some(t => /is your Bass sound now/.test(t)));
  } finally { quiet.done(); }
});

test('engine: the hold asks the looper, scenes, replay and port check again at that moment (regressions-1)', async () => {
  const h = await engineHarness();
  try {
    const hold = globalThis.__asTransferOpts.hold;
    h.store.set({ looper: { phase: 'countin' } });
    await assert.rejects(hold('Sending a sound to the Orba', {}), /looper is busy/);
    h.store.set({ looper: { phase: 'idle' } });
    h.setPortAsking(true);
    await assert.rejects(hold('Sending a sound to the Orba', {}), /port map check/);
    assert.equal(h.dev.holds.length, 0, 'the device was never asked');
    h.setPortAsking(false);
    await hold('Checking the Orba', { forHealthCheck: true });
    assert.deepEqual(h.dev.holds, [{ reason: 'Checking the Orba', opts: { forHealthCheck: true } }]);
  } finally { h.done(); }
});

test('engine: a take that starts while a new sound is saved stops the send at the hold, in plain words (regressions-1, screen-4)', async () => {
  let h = null;
  h = await engineHarness({ onSave: async () => { h.store.set({ looper: { phase: 'recording' } }); } });
  try {
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    assert.equal(h.A().draft.phase, 'ready', h.A().draft.error || '');
    assert.equal(await h.run('addsound.send'), true);
    assert.equal(h.dev.holds.length, 0, 'never held');
    assert.deepEqual(h.A().job.error, { text: 'The looper is busy with a take.', next: 'Wait until it stops. Then press Send Wob to the Orba.' });
    assert.equal(h.row(h.A().selected)?.stateKey, 'pc');
  } finally { h.done(); }
});

test('engine: after a send that Artiphon Connect refused, the next step and the Send button point to My sounds (screen-4)', async () => {
  const h = await engineHarness({ connect: () => 'Artiphon Connect is open. Close it, then try again.' });
  try {
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    await h.run('addsound.send');
    assert.equal(h.dev.holds.length, 0);
    assert.deepEqual(h.A().job.error, { text: 'Artiphon Connect is open. Nothing was sent.', next: 'Close it, then press Send Wob to the Orba.' });
    assert.equal(h.api.whyNot('addsound.send'), 'Wob is in My sounds. Pick it there and press Send Wob to the Orba, or type another name.');
  } finally { h.done(); }
});

test('engine: a sound that was saved but could not be marked as being sent says so, not "could not be saved" (main-ipc-1)', async () => {
  const h = await engineHarness();
  try {
    const orig = h.ctx.host.sounds.update;
    h.ctx.host.sounds.update = async (id, patch) => {
      if (/^sending /.test(String(patch?.lastResult || ''))) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      return orig(id, patch);
    };
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    await h.run('addsound.send');
    assert.equal(h.dev.holds.length, 0, 'nothing was sent');
    assert.deepEqual(h.A().job.error, { text: 'The sound is saved on this PC, but it could not be marked as being sent. Nothing was sent.', next: 'Press Send Wob to the Orba.' });
    const row = h.A().mySounds.find(r => r.title === 'Wob');
    assert.equal(row?.stateKey, 'pc', 'the saved sound is listed, ready to send from My sounds');
  } finally { h.done(); }
});

test('engine: a Check the Orba that gets no answer says to unplug and plug in, not to wait and check again (device-safety-1)', async () => {
  const latch = 'Loading Bass1 stopped early: the Orba did not answer after it.';
  const h = await engineHarness({ transfer: scripted({ healthCheck: async () => { throw Object.assign(new Error('Battery: no reply (timeout)'), { kind: 'timeout' }); } }, { latch }) });
  try {
    await h.run('addsound.check');
    assert.deepEqual(h.A().job.error, { text: 'The Orba did not answer the check.', next: 'Unplug the Orba’s USB cable, plug it back in, then press Check the Orba.' });
    assert.equal(h.A().latchStopped, latch);
  } finally { h.done(); }
  const after = await engineHarness({ transfer: scripted({ healthCheck: async () => { throw new Error('the Orba did not answer the reads after the check'); } }, { latch }) });
  try {
    await after.run('addsound.check');
    assert.equal(after.A().job.error?.text, 'The Orba did not answer the check.');
  } finally { after.done(); }
  // A check refused before it reads (the 10 s rest) keeps its own words.
  const r = await engineHarness({ transfer: scripted({ healthCheck: async () => { throw Object.assign(new Error('refused: wait 4 more seconds after the stop, then press Check the Orba again; nothing was sent'), { kind: 'refused' }); } }, { latch }) });
  try {
    await r.run('addsound.check');
    assert.deepEqual(r.A().job.error, { text: 'The Orba needs a short rest after the stop.', next: 'Wait 4 more seconds, then press Check the Orba again.' });
  } finally { r.done(); }
});

test('engine: a load that finds files missing marks the row, so Finish sending is offered and named (screen-2)', async () => {
  const h = await engineHarness({
    sounds: [savedSound({ installedAt: '2026-11-29T10:00:00.000Z', lastResult: 'on the Orba' })],
    transfer: scripted({ loadAfterVerify: async () => { throw Object.assign(new Error(`/SamplePools/User/Bass1_${'b'.repeat(32)}/Bass10_x.wav is missing on the Orba; never load this sound without all its samples`), { details: { assignSent: false, nameMatches: false } }); } }),
  });
  try {
    assert.equal(h.row(ID).stateKey, 'onorba');
    await h.run('addsound.load');
    assert.deepEqual(h.updates.at(-1), [ID, { lastResult: 'incomplete' }]);
    assert.equal(h.row(ID).stateKey, 'stopped');
    assert.equal(h.row(ID).state, 'Not complete on the Orba');
    assert.equal(h.api.whyNot('addsound.resume'), null, 'Finish sending is offered');
    assert.deepEqual(h.A().job.error, { text: 'This sound is not complete on the Orba.', next: 'Press Finish sending Bass1 first.' });
    assert.equal(h.dev.bassLoaded.length, 0);
  } finally { h.done(); }
});

test('engine: Clear during a job says the job goes on, not that nothing changed (screen-3)', async () => {
  const h = await engineHarness();
  try {
    h.store.set({ addSound: { ...h.A(), draft: { ...h.A().draft, phase: 'ready' }, job: { ...h.A().job, phase: 'loading', current: { id: ID, title: 'Bass1' } } } });
    await h.run('addsound.clear');
    assert.equal(h.statuses.at(-1), 'The chosen file is cleared. Loading Bass1 goes on.');
    h.store.set({ addSound: { ...h.A(), draft: { ...h.A().draft, phase: 'ready' }, job: { ...h.A().job, phase: 'idle' } } });
    await h.run('addsound.clear');
    assert.equal(h.statuses.at(-1), 'The chosen file is cleared. Nothing on the Orba changed.');
  } finally { h.done(); }
});

test('engine: a Stop after the last file was verified leaves the sound on the Orba, ready to load (screen-5)', async () => {
  const ok = { status: 'written', readBackEqual: true, listed: true };
  const h = await engineHarness({
    sounds: [savedSound()],
    transfer: scripted({ installAndVerify: async () => { throw Object.assign(new Error('Stopped: you asked to stop.'), { kind: 'cancel', details: { wavs: Array.from({ length: 9 }, () => ok), preset: ok, presetAlreadyThere: false } }); } }),
  });
  try {
    await h.run('addsound.resume');
    const patch = h.updates.at(-1)[1];
    assert.equal(patch.lastResult, 'on the Orba');
    assert.ok(patch.installedAt);
    assert.equal(h.row(ID).stateKey, 'onorba');
    assert.equal(h.A().job.error, null);
    assert.match(h.statuses.join('\n'), /Bass1 is on your Orba\. Every file was checked\. Nothing is loaded yet\./);
    assert.equal(h.api.whyNot('addsound.load'), null);
  } finally { h.done(); }
  // A Stop before the last file is still a stop part way.
  const part = await engineHarness({
    sounds: [savedSound()],
    transfer: scripted({ installAndVerify: async () => { throw Object.assign(new Error('Stopped: you asked to stop.'), { kind: 'cancel', details: { wavs: Array.from({ length: 4 }, () => ok), preset: null } }); } }),
  });
  try {
    await part.run('addsound.resume');
    assert.deepEqual(part.updates.at(-1), [ID, { lastResult: 'stopped 4 of 10' }]);
  } finally { part.done(); }
});

test('engine: only the first 60 s of a long file is analysed, and over 10 minutes is refused (screen-1 hardening)', async () => {
  const h = await engineHarness();
  try {
    const n = 70 * 48000, saw = new Float32Array(n);
    for (let i = 0; i < n; i++) saw[i] = 0.8 * (2 * ((i * 55 / 48000) % 1) - 1);
    await withDecoder(() => h.run('addsound.drop', { name: 'Long.mp3', size: 10, bytes: new Uint8Array(10) }), () => ({ numberOfChannels: 1, length: n, getChannelData: () => saw }));
    const d = h.A().draft;
    assert.equal(d.phase, 'ready', d.error || '');
    assert.ok(d.analysis.cappedFrom > 50 && d.analysis.cappedFrom <= 60, `capped from ${d.analysis.cappedFrom} s`);
    // A decoded file over 10 minutes is refused with its own words.
    await withDecoder(() => h.run('addsound.drop', { name: 'Talk.mp3', size: 10, bytes: new Uint8Array(10) }), () => ({ numberOfChannels: 1, length: 601 * 48000, getChannelData: () => { throw new Error('mixed'); } }));
    assert.equal(h.A().draft.error, TOO_LONG);
    // Round 3 H2: each refusal says its kind (the file list offers no retry for one a retry cannot fix).
    assert.equal(h.A().draft.errorKind, 'tooLong');
    await h.run('addsound.drop', { name: 'Empty.wav', size: 0, bytes: new Uint8Array(0) });
    assert.deepEqual([h.A().draft.error, h.A().draft.errorKind], ['This file is empty.', 'empty']);
    await withDecoder(() => h.run('addsound.drop', { name: 'Memo.m4a', size: 10, bytes: new Uint8Array(10) }), () => { throw new Error('not audio'); });
    assert.deepEqual([h.A().draft.error, h.A().draft.errorKind], ['This file could not be read as audio.', 'notAudio']);
    await withDecoder(() => h.run('addsound.drop', { name: 'Quiet.wav', size: 10, bytes: new Uint8Array(10) }), () => ({ numberOfChannels: 1, length: 48000, getChannelData: () => new Float32Array(48000) }));
    assert.deepEqual([h.A().draft.phase, h.A().draft.errorKind], ['error', 'sound']);
    await withDecoder(() => h.run('addsound.drop', { name: 'Long.mp3', size: 10, bytes: new Uint8Array(10) }), () => ({ numberOfChannels: 1, length: n, getChannelData: () => saw }));
    assert.deepEqual([h.A().draft.phase, h.A().draft.errorKind], ['ready', null], 'a usable file clears the kind');
  } finally { h.done(); }
});

test('engine round 3: a load records its decision state before the job shows idle, so no screen of the last load flashes (DONEKEPT, DONEBACK, DECIDE)', async () => {
  const box = { calls: [] };
  const h = box.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box) });
  // The first store state in which each load job shows idle: what lastLoad says then.
  const seen = [];
  let was = 'idle';
  const off = h.store.subscribe(s => {
    const j = s.addSound?.job || {};
    if (j.phase === 'idle' && was === 'loading') seen.push({ id: j.current?.id, putBack: !!j.current?.putBack, ll: s.addSound.lastLoad ? { id: s.addSound.lastLoad.id, decision: s.addSound.lastLoad.decision } : null });
    was = j.phase;
  });
  try {
    await settle();
    // Use Bass1 as my Bass…: at the first idle state lastLoad is already this load's, undecided (DECIDE),
    // never the last one (none here: with Bass1 the Bass, the screen would say DONEKEPT "Bass1 is your Bass sound").
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    await settle();
    assert.deepEqual(seen.at(-1), { id: ID, putBack: false, ll: { id: ID, decision: null } });
    // Put Old back… (a sound of this app: a load job): decided 'putBack' at its first idle state, and the job says it is the way back.
    await h.run('addsound.putBack');
    await settle();
    assert.deepEqual(seen.at(-1), { id: OLD.id, putBack: true, ll: { id: ID, decision: 'putBack' } });
    // DONEBACK's "Use Bass1 as my Bass…" again: the new undecided record at once, not the decided one (DONEBACK).
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    await settle();
    assert.deepEqual(seen.at(-1), { id: ID, putBack: false, ll: { id: ID, decision: null } });
    assert.equal(seen.length, 3);
    assert.ok(h.updates.some(([id, p]) => id === ID && p.loadedAt), 'loadedAt is still written');
  } finally { off(); h.done(); }
});

test('engine round 3: Check the Orba names itself for the close question while it runs, and clears it after', async () => {
  const latch = 'Sending Bass1 stopped early: the Orba stopped answering.';
  let during = null;
  const h = await engineHarness({ transfer: scripted({ healthCheck: async t => { during = h.busy.at(-1); t.latch = null; return { ok: true }; } }, { latch }) });
  try {
    await h.run('addsound.check');
    assert.equal(during, 'Checking the Orba');
    assert.equal(h.busy.at(-1), null, 'cleared when the check ends');
  } finally { h.done(); }
});

// ==== v1: pure parts ===============================================================================
const ROW = (o = {}) => ({ source: 'app', title: 'Bass1', installedAt: 'x', lastResult: 'on the Orba', totalBytes: 1_000_000, ...o });
const INC_ROW = (o = {}) => ({ id: E.INCEPTION_ID, source: 'connect', fileName: E.INCEPTION_FILE, title: 'INCEPTION', totalBytes: 1_300_000, ...o });

test('v1 test tone: 2 s of a 55 Hz decaying sawtooth that builds into TestTone1 (9 samples, about 0.4 MB)', async () => {
  const tone = E.makeTestTone();
  assert.equal(tone.length, 96000);
  let peak = 0;
  for (let i = 0; i < 4800; i++) peak = Math.max(peak, Math.abs(tone[i]));
  assert.ok(peak > 0.7 && peak <= 0.8 + 1e-6, `peak ${peak}`);   // float32
  const S = await import('../src/core/soundbuild.js');
  if (typeof S.buildBassSound !== 'function') return;   // the stand-in has no builder
  const built = S.buildBassSound(S.analyzeSource(tone), { name: 'TestTone1' });
  assert.equal(built.title, 'TestTone1');
  assert.equal(built.samples.size, 9);
  assert.equal(E.mbText(built.totalBytes), '0.4 MB');
});

test('v1 space: the app\'s own rows on the Orba, stopped or loaded, plus INCEPTION once it is known there', () => {
  const rows = [
    { ...ROW(), stateKey: 'onorba' }, { ...ROW({ title: 'B2' }), stateKey: 'stopped' }, { ...ROW({ title: 'B3' }), stateKey: 'pc' },
    { ...ROW({ title: 'B4' }), stateKey: 'bass' }, { ...ROW({ title: 'B5', lastResult: 'load failed' }), stateKey: 'failed' },
    { ...INC_ROW(), stateKey: 'connect' }, { id: 'connect:Other_x.artipreset', source: 'connect', fileName: 'Other_x.artipreset', title: 'Other', totalBytes: 5e6, stateKey: 'onorba' },
  ];
  assert.equal(E.spaceUsed(rows), 4_000_000, 'pc rows and other Connect sounds do not count');
  assert.equal(E.spaceUsed(rows, { inceptionOnOrba: true }), 5_300_000);
  assert.equal(E.spaceUsed([{ ...INC_ROW(), stateKey: 'bass' }]), 1_300_000, 'INCEPTION as the Bass is on the Orba');
  assert.equal(E.spaceUsed([ROW({ lastResult: 'stopped 2 of 10', installedAt: null })]), 1_000_000, 'the state is worked out when a row has none');
  assert.equal(E.spaceUsed(null), 0);
});

test('v1 checklist: eight auto items, one tick, and which action needs which item (preflightItems)', () => {
  const base = state();
  const good = { backup: { id: 'b', completedAt: '2026-11-29T10:00:00.000Z', files: 3, bytes: 9 }, ticked: true, connectCheckedAt: 1 };
  const pf = E.preflightItems(base, good);
  assert.deepEqual(pf.auto.map(i => i.id), ['usb', 'control', 'battery', 'connect', 'latch', 'busy', 'backup', 'space']);
  assert.ok(pf.auto.every(i => i.ok), JSON.stringify(pf.auto.filter(i => !i.ok)));
  for (const k of ['send', 'resume', 'load', 'rungSend', 'rungLoad', 'putBack']) assert.equal(pf.allOk(k), true, k);
  assert.equal(pf.tick.label, 'All four are true for this session');
  assert.equal(pf.tick.statements.length, 4);
  assert.equal(pf.spaceLimit, 200e6);
  assert.match(pf.auto.find(i => i.id === 'backup').detail, /^Backup from /);
  assert.equal(pf.auto.find(i => i.id === 'space').label, 'This app has put 0 MB on your Orba (limit 200 MB)');
  // The tick: every send and load, and First time 2 and 4; never the way back.
  const unticked = E.preflightItems(base, { ...good, ticked: false });
  for (const k of ['send', 'resume', 'load', 'rungSend', 'rungLoad']) assert.equal(unticked.whyNot(k), E.TICK_TEXT, k);
  assert.equal(unticked.allOk('putBack'), true, 'Put back and First time 1, 3, 5 never need the tick');
  // No backup: sends and loads wait; the way back does not.
  const nob = E.preflightItems(base, { ...good, backup: null });
  assert.match(nob.whyNot('load'), /no complete backup/);
  assert.equal(nob.allOk('putBack'), true);
  assert.equal(E.preflightItems(base, { ...good, backup: { id: 'simulated', simulated: true } }).auto.find(i => i.id === 'backup').detail, 'Backup: simulated Orba, not needed');
  // Space: sends only (a load never adds files).
  const full = E.preflightItems(base, { ...good, spaceUsed: 200e6 });
  assert.match(full.whyNot('send'), /200 MB/);
  assert.match(full.whyNot('resume'), /200 MB/);
  assert.equal(full.allOk('load'), true);
  assert.equal(full.allOk('putBack'), true);
  // Battery: sends and loads, not the way back (the in-app load checks it on its own).
  const low = E.preflightItems(state({ device: { state: { battery: 30 } } }), good);
  assert.equal(low.whyNot('send'), 'Charge the Orba to at least 50 % (now 30 %).');
  assert.equal(low.allOk('putBack'), true);
  // Connect open, a latch, the looper, no Orba, control off: everything waits, the way back too.
  const cases = [
    [base, { ...good, connectOpen: 'Artiphon Connect is open.' }, /Artiphon Connect is open/],
    [state({ addSound: { latchStopped: 'x' } }), good, /Check the Orba/],
    [base, { ...good, looperPhase: 'recording' }, /looper/],
    [state({ device: { status: 'searching' } }), good, /Connect your Orba/],
    [state({ device: { mode: 'observe', modeReason: 'Busy.' } }), good, /Read-only right now: Busy\./],
  ];
  for (const [s, e, re] of cases) {
    const p = E.preflightItems(s, e);
    for (const k of ['send', 'resume', 'load', 'rungSend', 'rungLoad', 'putBack']) assert.match(p.whyNot(k), re, `${k} ${re}`);
  }
  // First time 2 is a send (space too), First time 4 a load (no space item): E1-H split the old 'rung' kind.
  assert.deepEqual(E.NEEDS_FOR.space, { send: true, resume: true, load: false, rungSend: true, rungLoad: false, putBack: false });
  assert.deepEqual(E.TICK_NEEDS, { send: true, resume: true, load: true, rungSend: true, rungLoad: true, putBack: false });
  for (const i of pf.auto) assert.doesNotMatch(`${i.label} ${i.detail}`, TECH);
});

const TEST_ID = 'TestTone1_' + 'c'.repeat(32);
const RUNGS_DONE = (o = {}) => ({ layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TEST_ID }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' }, r13d: { loadedAt: 'd', passedAt: 'd', heard: true }, r13e: { passedAt: 'e' }, ...o } });
const TEST_ON = { id: TEST_ID, title: 'TestTone1', stateKey: 'onorba' };
const rs = (o = {}) => E.rungSteps({ required: true, saved: { layout: null, steps: {} }, session: {}, layout: 'single', inception: { scanned: true, listed: true }, bassName: 'Epic', testRow: null, ...o });
const states = r => r.steps.map(x => x.state).join(' ');

test('v1 first-time checks: every step state, in order (rungSteps)', () => {
  // Not needed on the plain simulated Orba.
  const off = E.rungSteps({ required: false });
  assert.equal(off.unlocked, true);
  assert.ok(off.steps.every(x => x.state === 'locked' && x.why === E.NOT_NEEDED_TEXT));
  // INCEPTION: still looking, then not on this PC.
  assert.equal(rs({ inception: { scanned: false } }).steps[0].why, 'Looking for INCEPTION on this PC…');
  const none = rs({ inception: { scanned: true, listed: false } });
  assert.equal(none.steps[0].state, 'locked');
  assert.equal(none.steps[0].why, E.NO_INCEPTION_TEXT);
  // Fresh: only First time 1.
  const fresh = rs();
  assert.equal(states(fresh), 'ready locked locked locked locked');
  assert.deepEqual(fresh.steps.map(x => x.title), ['Setup 1: Check INCEPTION', 'Setup 2: Send a test tone', 'Setup 3: Load INCEPTION', 'Setup 4: Use the test tone as your Bass', 'Setup 5: Put INCEPTION back']);
  assert.deepEqual(fresh.steps.map(x => x.action), ['addsound.rungVerify', 'addsound.rungInstall', 'addsound.rungKnownLoad', 'addsound.rungLoad', 'addsound.rungPutBack']);
  assert.equal(fresh.unlocked, false);
  assert.equal(rs({ job: { phase: 'checking', kind: 'verify', rung: 'r13a' } }).steps[0].state, 'running');
  assert.equal(rs({ session: { errors: { r13a: 'The Orba stopped answering.' } } }).steps[0].state, 'failed', 'a failed check can be pressed again');
  // First time 1 passed this session: First time 2.
  const s1 = { checked: true, checkedAt: 'now' };
  assert.equal(states(rs({ session: s1 })), 'passed ready locked locked locked');
  // First time 2 passed and the test tone is on the Orba: First time 3 (the stock Bass first when INCEPTION is the Bass).
  const b = { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TEST_ID } } };
  const c = rs({ session: s1, saved: b, testRow: TEST_ON });
  assert.equal(states(c), 'passed passed ready locked locked');
  assert.equal(c.steps[2].preAction, null);
  const cInc = rs({ session: s1, saved: b, testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.deepEqual(cInc.steps[2].preAction, { action: 'addsound.rungStock', title: 'Setup 3: Use the stock Bass for a moment' });
  // The test tone went away (Recycle Bin, or partial): First time 2 is pressed again.
  assert.equal(rs({ session: s1, saved: b, testRow: null }).steps[1].state, 'ready');
  assert.equal(rs({ session: s1, saved: b, testRow: { ...TEST_ON, stateKey: 'partial' } }).steps[1].state, 'ready');
  // First time 3 passed and INCEPTION is the Bass: First time 4.
  const cSaved = { layout: 'single', steps: { ...b.steps, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' } } };
  assert.equal(states(rs({ session: s1, saved: cSaved, testRow: TEST_ON, bassName: 'INCEPTION' })), 'passed passed passed ready locked');
  // ...but only while INCEPTION is the Bass (the way back): otherwise First time 3 again.
  const dOther = rs({ session: s1, saved: cSaved, testRow: TEST_ON, bassName: 'Orba 2 Bass' });
  assert.equal(states(dOther), 'passed passed ready locked locked');
  assert.match(dOther.steps[2].why, /again, so the way back is ready/);
  // First time 4 loaded: waiting for "I heard it" (two plain presses); First time 5 waits too.
  const ask = rs({ session: { ...s1, awaitHeard: true }, saved: cSaved, testRow: { ...TEST_ON, stateKey: 'bass' }, bassName: 'TestTone1' });
  assert.equal(states(ask), 'passed passed passed running locked');
  assert.deepEqual(ask.steps[3].ask.map(x => x.action), ['addsound.rungHeard', 'addsound.rungNotRight']);
  assert.equal(ask.awaitingHeard, true);
  // A saved load with no answer yet (the app restarted) still waits for the answer.
  assert.equal(rs({ session: s1, saved: { ...cSaved, steps: { ...cSaved.steps, r13d: { loadedAt: 'd' } } }, testRow: TEST_ON, bassName: 'TestTone1' }).steps[3].state, 'running');
  // Heard: First time 5 is ready (it only checks when INCEPTION is the Bass already).
  const heard = { ...cSaved, steps: { ...cSaved.steps, r13d: { loadedAt: 'd', passedAt: 'd', heard: true } } };
  assert.equal(states(rs({ session: s1, saved: heard, testRow: TEST_ON, bassName: 'TestTone1' })), 'passed passed passed passed ready');
  assert.match(rs({ session: s1, saved: heard, testRow: TEST_ON, bassName: 'INCEPTION' }).steps[4].why, /only checks it/);
  // All five, this session, same port layout: user sounds unlock.
  const done = rs({ session: s1, saved: RUNGS_DONE(), testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.equal(states(done), 'passed passed passed passed passed');
  assert.equal(done.allPassed, true);
  assert.equal(done.unlocked, true);
});

test('v1 first-time checks: First time 4 failed for good, the per-session First time 1, a changed port layout, a different Orba', () => {
  const s1 = { checked: true, checkedAt: 'now' };
  // Failed for good after its assign: locked for good, First time 5 only after Check the Orba passes.
  const failed = RUNGS_DONE({ r13d: { loadedAt: 'd', failedAt: 'd', heard: false } });
  delete failed.steps.r13e;
  const latched = rs({ session: s1, saved: failed, testRow: { ...TEST_ON, stateKey: 'failed' }, bassName: 'TestTone1', latched: true });
  assert.equal(latched.steps[3].state, 'failedForGood');
  assert.equal(latched.steps[3].why, 'Do not load the test tone again.');
  assert.equal(latched.steps[4].state, 'locked');
  assert.match(latched.steps[4].why, /Check the Orba/);
  assert.equal(latched.failedForGood, true);
  const after = rs({ session: s1, saved: failed, testRow: { ...TEST_ON, stateKey: 'failed' }, bassName: 'TestTone1' });
  assert.equal(after.steps[4].state, 'ready');
  assert.equal(after.steps[3].state, 'failedForGood', 'still never pressed again');
  // Even with First time 5 passed, user sounds stay locked.
  const putBack = rs({ session: s1, saved: { ...failed, steps: { ...failed.steps, r13e: { passedAt: 'e' } } }, testRow: { ...TEST_ON, stateKey: 'failed' }, bassName: 'INCEPTION' });
  assert.equal(putBack.steps[4].state, 'passed');
  assert.equal(putBack.allPassed, false);
  assert.equal(putBack.unlocked, false);
  assert.match(putBack.message, /did not work/);
  // Every pass saved, but First time 1 not pressed in this app session: still locked.
  const restart = rs({ session: {}, saved: RUNGS_DONE(), testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.equal(restart.allPassed, true);
  assert.equal(restart.unlocked, false);
  assert.equal(restart.steps[0].state, 'ready');
  assert.match(restart.steps[0].why, /once each time the app starts/);
  assert.match(restart.message, /once each time the app starts/);
  // A different port layout (an Orba update): locked until Start again.
  const moved = rs({ session: s1, saved: RUNGS_DONE(), layout: 'multi', testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.equal(moved.layoutChanged, true);
  assert.equal(moved.allPassed, false);
  assert.equal(moved.unlocked, false);
  assert.match(moved.message, /Start the setup again/);
  // INCEPTION missing or different on a later First time 1: everything locks.
  const other = rs({ session: { mismatch: true, checked: true }, saved: RUNGS_DONE(), testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.equal(other.steps[0].state, 'failed');
  assert.equal(other.steps[0].why, E.MISMATCH_TEXT);
  assert.equal(other.message, E.MISMATCH_TEXT);
  assert.equal(other.unlocked, false);
  for (const r of [latched, after, putBack, restart, moved, other]) for (const x of r.steps) assert.doesNotMatch(`${x.title} ${x.why} ${x.what}`, TECH);
});

test('v1 gates: user sounds wait for the first-time checks, then for the checklist (send, load, resume, verify)', () => {
  const on = ROW();
  const stopped = ROW({ lastResult: 'stopped 3 of 10', installedAt: null });
  const pfOk = E.preflightItems(state(), { backup: { id: 'b' }, ticked: true });
  const pfTick = E.preflightItems(state(), { backup: { id: 'b' }, ticked: false });
  assert.equal(E.sendBlocker(state(), env({ firstTimeLocked: true, preflight: pfOk })), E.LOCKED_TEXT);
  assert.equal(E.loadBlocker(state(), env({ firstTimeLocked: true, preflight: pfOk }), on), E.LOCKED_TEXT);
  assert.equal(E.resumeBlocker(state(), env({ firstTimeLocked: true, preflight: pfOk }), stopped), E.LOCKED_TEXT);
  assert.equal(E.LOCKED_TEXT, 'Finish the setup first.');
  assert.equal(E.sendBlocker(state(), env({ firstTimeLocked: false, preflight: pfTick })), 'First check the four things the app cannot see.');
  assert.equal(E.loadBlocker(state(), env({ firstTimeLocked: false, preflight: pfTick }), on), E.TICK_TEXT);
  assert.equal(E.loadBlocker(state(), env({ firstTimeLocked: false, preflight: pfOk }), on), null);
  // The device comes first: an unplugged Orba says so, not "first-time checks".
  assert.equal(E.loadBlocker(state({ device: { status: 'searching' } }), env({ firstTimeLocked: true }), on), 'Connect your Orba with USB first.');
  // The way back needs neither: connected, control, Connect closed, no latch, nothing busy.
  assert.equal(E.wayBackPreflight(state(), env()), null);
  assert.match(E.wayBackPreflight(state(), env({ connectOpen: 'open' })), /Artiphon Connect is open/);
  assert.equal(E.wayBackPreflight(state({ device: { state: { battery: 10 } } }), env()), null, 'a read-only check needs no battery');
  assert.match(E.loadBatteryWhy(state({ device: { state: { battery: 10 } } })), /stock Bass/);
  // A test tone that did not work is never loaded again, and is never "finished".
  const failed = ROW({ title: 'TestTone1', lastResult: 'load failed' });
  assert.equal(E.rowState(failed).key, 'failed');
  assert.equal(E.rowState(failed, 'TestTone1').text, 'Your Bass sound now, but it did not work');
  assert.equal(E.loadBlocker(state(), env(), failed), 'TestTone1 did not work on your Orba. Do not load it again.');
  assert.match(E.resumeBlocker(state(), env(), failed), /on your Orba already/);
  assert.equal(E.verifyBlocker(state(), env(), failed), null, 'it can still be checked (read-only)');
  assert.equal(E.verifyBlocker(state(), env(), ROW({ lastResult: null, installedAt: null })), 'Put Bass1 on your Orba first.');
});

const LATCH = (o = {}) => ({ reason: 'Sending Bass1 stopped early: the Orba stopped answering.', endedAt: 1_000_000, fileMayBeOpen: false, reconnected: false, rowId: ID, ...o });
const recState = (a = {}) => state({ addSound: { latchStopped: a.latch?.reason ?? null, mySounds: [{ ...ROW({ lastResult: 'stopped 3 of 10', installedAt: null }), id: ID, stateKey: 'stopped' }], ...a } });

test('v1 recovery steps: wait 10 s, unplug only when it is needed, Check the Orba, then what is left (recoverySteps)', () => {
  const T = 1_000_000;
  assert.equal(E.recoverySteps(state(), T), null, 'nothing stopped');
  // In the first 10 s: wait; never the unplug step, even with a file that may be open.
  const early = E.recoverySteps(recState({ latch: LATCH({ fileMayBeOpen: true }), stoppedRun: { rowId: ID, kind: 'install' } }), T + 3000);
  assert.deepEqual(early.steps.map(x => [x.text, x.state]), [[E.RECOVERY_TEXT.wait, 'now'], [E.RECOVERY_TEXT.check, 'later'], ['Then press Finish sending Bass1.', 'later']]);
  assert.deepEqual(early.next, { id: 'addsound.check', args: {} });
  // After 10 s, no file open: Check the Orba now.
  const plain = E.recoverySteps(recState({ latch: LATCH(), stoppedRun: { rowId: ID, kind: 'install' } }), T + 11000);
  assert.deepEqual(plain.steps.map(x => x.state), ['done', 'now', 'later']);
  assert.ok(!plain.steps.some(x => x.text === E.RECOVERY_TEXT.unplug));
  // After 10 s, a file may be open and the Orba was not replugged: unplug first.
  const open = E.recoverySteps(recState({ latch: LATCH({ fileMayBeOpen: true }) }), T + 11000);
  assert.deepEqual(open.steps[0], { text: E.RECOVERY_TEXT.unplug, state: 'now' });
  assert.equal(open.steps[1].state, 'later');
  // ...replugged since: no unplug step.
  assert.ok(!E.recoverySteps(recState({ latch: LATCH({ fileMayBeOpen: true, reconnected: true }) }), T + 11000).steps.some(x => x.text === E.RECOVERY_TEXT.unplug));
  // The last check got no answer: unplug (until the Orba is replugged); a refused check is not that.
  const noAns = E.recoverySteps(recState({ latch: LATCH(), lastCheck: { at: T + 12000, result: 'noAnswer' } }), T + 13000);
  assert.equal(noAns.steps[0].text, E.RECOVERY_TEXT.unplug);
  assert.ok(!E.recoverySteps(recState({ latch: LATCH(), lastCheck: { at: T + 12000, result: 'noAnswer', replugged: true } }), T + 13000).steps.some(x => x.text === E.RECOVERY_TEXT.unplug));
  assert.ok(!E.recoverySteps(recState({ latch: LATCH(), lastCheck: { at: T + 12000, result: 'refused' } }), T + 13000).steps.some(x => x.text === E.RECOVERY_TEXT.unplug));
  // Never while a job runs (a check is reading).
  const during = E.recoverySteps(recState({ latch: LATCH({ fileMayBeOpen: true }), job: { phase: 'checking', kind: 'check' } }), T + 20000);
  assert.ok(!during.steps.some(x => x.text === E.RECOVERY_TEXT.unplug));
  assert.equal(during.steps[1].state, 'now');
  // The latch cleared, the sound still stopped: Finish sending that row (by id, not the chosen one).
  const fin = E.recoverySteps(recState({ stoppedRun: { rowId: ID, kind: 'install' } }), T + 60000);
  assert.deepEqual(fin.steps.map(x => x.state), ['done', 'done', 'now']);
  assert.deepEqual(fin.next, { id: 'addsound.resume', args: { id: ID } });
  // ...and once it is finished, nothing.
  assert.equal(E.recoverySteps(state({ addSound: { mySounds: [{ ...ROW(), id: ID, stateKey: 'onorba' }], stoppedRun: { rowId: ID, kind: 'install' } } }), T), null);
  // An unclear load still undecided: put the old Bass back (or keep it).
  const ll = { id: ID, title: 'Bass1', bassBefore: 'Old', backKind: 'mine', backRef: 'Old_' + 'd'.repeat(32), decision: null };
  const unclear = E.recoverySteps(state({ device: { state: { bassName: 'Bass1' } }, addSound: { stoppedRun: { rowId: ID, kind: 'load' }, lastLoad: ll } }), T);
  assert.deepEqual(unclear.next, { id: 'addsound.putBack', args: {} });
  assert.equal(unclear.steps[2].text, 'Then put Old back, or keep Bass1.');
  assert.equal(E.recoverySteps(state({ device: { state: { bassName: 'Old' } }, addSound: { stoppedRun: { rowId: ID, kind: 'load' }, lastLoad: ll } }), T), null, 'the load did not take: nothing to decide');
  // The first-time checks: a stopped test tone send goes on with First time 2, a stopped check with First time 1.
  const rungs = id => ({ steps: E.RUNG_IDS.map(x => ({ id: x, state: x === id ? 'failed' : 'locked' })) });
  assert.deepEqual(E.recoverySteps(state({ addSound: { stoppedRun: { rowId: TEST_ID, kind: 'install', rung: 'r13b' }, rungs: rungs('r13b') } }), T).next, { id: 'addsound.rungInstall', args: {} });
  const r13a = E.recoverySteps(state({ addSound: { latchStopped: 'x', latch: LATCH({ rowId: E.INCEPTION_ID }), stoppedRun: { rowId: E.INCEPTION_ID, kind: 'verify', rung: 'r13a' }, rungs: rungs('r13a') } }), T + 20000);
  assert.deepEqual(r13a.next, { id: 'addsound.check', args: {} });
  assert.equal(r13a.steps[2].text, 'Then press Setup 1 again.');
  const forGood = { steps: E.RUNG_IDS.map(x => ({ id: x, state: x === 'r13d' ? 'failedForGood' : x === 'r13e' ? 'ready' : 'passed' })) };
  assert.deepEqual(E.recoverySteps(state({ addSound: { stoppedRun: { rowId: 'T', kind: 'load', rung: 'r13d' }, rungs: forGood } }), T).next, { id: 'addsound.rungPutBack', args: {} });
  for (const r of [early, plain, open, fin, unclear, r13a]) assert.ok(r.steps.length <= 3 && r.steps.every(x => !TECH.test(x.text)));
});

test('v1 where am I: the screen, the step, the sound, the next action; "you can stop" only while sending (describeState)', () => {
  assert.equal(E.describeState({ ui: { view: 'sounds' } }), 'Sounds screen.');
  const sending = { phase: 'sending', current: { title: 'Wob' }, progress: E.progressView({ phase: 'write', file: { i: 3, n: 10 }, bytesDone: 2, bytesTotal: 10, etaMs: 120000 }) };
  // E2-P: Stop (Esc) is on the Add sound screen only, so another screen says how to get there.
  assert.equal(E.describeState({ ui: { view: 'mix' }, addSound: { job: sending } }), 'Mix screen. Sending Wob to the Orba. Sound file 3 of 9, 20 percent, about 2 minutes left. To stop it, open Add sound and press Esc.');
  assert.match(E.describeState({ ui: { view: 'addsound' }, addSound: { job: sending } }), /You can stop after this file\.$/);
  const here = s => E.describeState({ ui: { view: 'addsound' }, ...s });
  assert.match(here({ addSound: { job: { ...sending, stopRequested: true } } }), /Stopping after this file\.$/);
  assert.doesNotMatch(here({ addSound: { job: { ...sending, stopRequested: true } } }), /You can stop/);
  const loading = here({ addSound: { job: { phase: 'loading', current: { title: 'Wob' }, progress: E.progressView({ phase: 'load', file: { i: 10, n: 10 } }) } } });
  assert.match(loading, /^Add sound screen\. Loading Wob on the Orba\./);
  assert.doesNotMatch(loading, /stop after/i);
  assert.match(here({ addSound: { job: { phase: 'checking', kind: 'verify', current: { title: 'INCEPTION' } } } }), /Checking INCEPTION on the Orba\. It only reads\./);
  assert.equal(here({ addSound: { draft: { phase: 'empty' } } }), 'Add sound screen. New sound 1 of 3, Choose a sound. No file is chosen. Next: Choose a sound.');
  const ready = here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Wob' } } });
  assert.match(ready, /New sound 2 of 3, Put Wob on your Orba\. Sound Wob, note A1, 9 sound files\. Next: press Put Wob on my Orba\./);
  // The first-time checks come first on a real Orba.
  const locked = here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55 }, nameStem: 'Wob' }, rungs: rs() } });
  assert.match(locked, /Next: press Setup 1: Check INCEPTION\./);
  // A stop: the recovery step that is now.
  assert.match(here({ addSound: { draft: { phase: 'empty' }, recovery: { steps: [{ text: E.RECOVERY_TEXT.wait, state: 'done' }, { text: E.RECOVERY_TEXT.check, state: 'now' }] } } }), /Next: Press Check the Orba\.$/);
  // An undecided load: keep it or put the old one back.
  assert.match(here({ device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', decision: null } } }), /Next: press Keep Wob, or pick another Bass sound on the Sounds screen\.$/, 'no known way back (backKind)');
  assert.match(here({ device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', backKind: 'library', decision: null } } }), /^Add sound screen\. Wob is your Bass now\. Next: press Keep Wob, or Put Epic back\.$/);
  for (const t of [ready, locked, loading]) assert.doesNotMatch(t, TECH);
  for (const t of [ready, locked]) assert.doesNotMatch(t, /sample/i, 'sound files, never samples');
});

test('v1 wording: the load confirm warns plainly (no "rarely"), 8 and 10 samples get a line until loaded once, times use the measured rate', () => {
  const w = E.loadWording({ title: 'Wob' }, { backText: 'To go back, press Put Epic back.', count: 8, countLoaded: false });
  const all = w.lines.join(' ');
  assert.match(all, /This cannot be made fully safe\. A new sound can make the Orba crash\. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it\./);
  assert.doesNotMatch(all, /rarely/);
  assert.match(all, /This sound is made of 8 sound files\. No sound made of 8 sound files has been loaded on your Orba yet\./);
  assert.doesNotMatch(all, /sample/i);
  assert.doesNotMatch(E.loadWording({ title: 'Wob' }, { count: 8, countLoaded: true }).lines.join(' '), /sound files\. No sound/);
  assert.doesNotMatch(E.loadWording({ title: 'Wob' }, { count: 9, countLoaded: false }).lines.join(' '), /sound files\. No sound/);
  assert.equal(E.RUNG_LOAD_LINES.join(' '), 'This is the first time this app loads a sound it made on your real Orba. This cannot be made fully safe. A new sound can make the Orba crash. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it. Do not unplug the Orba or switch it off while it loads. If it works, play a few notes, then put INCEPTION back in the next step.');
  assert.equal(E.minutesFor(2_400_000), 9, 'the default speed');
  assert.equal(E.minutesFor(2_400_000, 19), 5, 'the measured rate: 19 bytes per ms');
  assert.equal(E.minutesFor(2_400_000, 0), 9);
  assert.equal(E.backKindOf('Old_' + 'd'.repeat(32)), 'mine');
  assert.equal(E.backKindOf(E.INCEPTION_ID), 'mine');
  assert.equal(E.backKindOf(E.STOCK_BASS_FILE), 'library');
  assert.equal(E.backKindOf('../x'), null);
});

// ==== v1: the engine, installed with the fake device, host and UI ===============================
const INC_LIB = { loaded: true, presets: [{ part: 'bass', source: 'user', usesSamples: true, fileName: E.INCEPTION_FILE, name: 'INCEPTION' }], songs: [], roots: [] };
const incHost = {
  readLibraryBytes: async (_part, f) => (f === E.INCEPTION_FILE ? { bytes: new Uint8Array([60, 63]), root: 'user' } : null),
  readUserSampleBytes: async () => null,
};
const BACKUP = { backup: { latest: async () => ({ id: 'b1', completedAt: '2026-11-29T10:00:00.000Z', files: 10, bytes: 100 }) } };
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await tick(); };
const setBass = (store, name) => store.set({ device: { ...store.get().device, state: { ...store.get().device.state, bassName: name } } });
/** sound.load as the library engine does it (device.selectPreset), on the fake store. */
const soundLoadFake = loads => (actions, store) => actions.define({ id: 'sound.load', label: 'Load the chosen sound', run: async ({ fileName } = {}) => {
  loads.push(fileName);
  setBass(store, fileName === E.STOCK_BASS_FILE ? 'Orba 2 Bass' : fileName.split('_')[0]);
} });
const bodyText = c => (Array.isArray(c?.body) ? c.body.map(n => n.kids.join('')).join(' ') : String(c?.body ?? ''));
const soundRow = (stem, manifest = {}, hex = 'd') => {
  const id = `${stem}_${hex.repeat(32)}`;
  return { id, presetName: `${id}.artipreset`, presetBytes: new Uint8Array([60, 63]), poolFolder: `${stem}_${'e'.repeat(32)}`,
    manifest: { title: stem, stem, noteName: 'A1', count: 9, totalBytes: 9000, createdAt: '2026-11-29T10:00:00.000Z', installedAt: 'x', loadedAt: null, lastResult: 'on the Orba', ...manifest } };
};
// E2-J: a sound of this app is a way back only if this app loaded it before (loadedAt): Old was loaded
// here earlier and kept, so it is the Bass to go back to, and never undecided itself.
const OLD = soundRow('Old', { loadedAt: '2026-11-28T10:00:00.000Z', keptAt: '2026-11-28T10:01:00.000Z' });
const TONE = soundRow('TestTone1', {}, 'c');
/** A transfer that answers like the simulated Orba: verify passes, install passes, a load makes the sound the Bass. */
function ladderTransfer(box, over = {}) {
  return scripted({
    verifyOnOrba: async (t, sound, o) => { box.calls.push(['verify', sound.presetName, o.consent.kind]); return { ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'control', rate: { bytes: 1000, ms: 100 }, transcript: { savedAs: 'app-verify-x.json' } }; },
    installAndVerify: async (t, sound, o) => { box.calls.push(['install', sound.presetName, o.resume]); return { ok: true, mode: 'control', rate: { bytes: 2000, ms: 1000 } }; },
    loadAfterVerify: async (t, sound) => { box.calls.push(['load', sound.presetName]); t.opts.onAssignSent(sound.presetName); setBass(box.h.store, sound.title); return { ok: true, bassBefore: 'x', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'control' }; },
    noteReconnected: t => { if (t.info) t.info = { ...t.info, reconnected: true }; },
    ...over,
  });
}
/** A real Orba (flags {}) with INCEPTION on this PC and a complete backup. */
async function harnessFor(box, { layout = 'single', hostExtra = {}, ...o } = {}) {
  box.h = await engineHarness({ flags: {}, library: INC_LIB, device: { t: { ports: { layout } } }, ...o, hostExtra: { ...incHost, ...BACKUP, ...hostExtra } });
  await settle();
  return box.h;
}
const stepOf = (h, id) => h.A().rungs.steps.find(x => x.id === id);

test('engine v1: the five first-time checks on a real Orba, one press and one confirm each, saved in settings; user sounds unlock only after them (F1)', async () => {
  const box = { calls: [] }, loads = [];
  const h = await harnessFor(box, { settings: {}, transfer: ladderTransfer(box), sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], actionsExtra: soundLoadFake(loads) });
  const saved = () => h.store.get().settings.inAppRungs;
  try {
    assert.equal(h.A().panel, 'first', 'the First time panel is shown first');
    assert.equal(h.A().rungs.required, true);
    assert.equal(stepOf(h, 'r13a').state, 'ready', stepOf(h, 'r13a').why);
    assert.equal(h.api.whyNot('addsound.load'), E.LOCKED_TEXT, 'user sounds wait');
    // 1: Check INCEPTION (read-only)
    assert.equal(await h.run('addsound.rungVerify'), true);
    assert.equal(h.confirms.at(-1).title, 'Check INCEPTION on your Orba?');
    assert.equal(bodyText(h.confirms.at(-1)), 'This only reads. Nothing is written.');
    assert.deepEqual(box.calls.at(-1), ['verify', E.INCEPTION_FILE, 'verify']);
    assert.ok(h.busy.includes('Checking INCEPTION on the Orba'));
    assert.equal(stepOf(h, 'r13a').state, 'passed');
    assert.ok(saved().steps.r13a.passedAt);
    assert.equal(saved().layout, 'single', 'the port layout is kept with the passes');
    // 2: Send a test tone (needs the whole checklist and the tick)
    assert.equal(stepOf(h, 'r13b').state, 'ready');
    assert.equal(h.api.whyNot('addsound.rungInstall'), E.TICK_TEXT);
    await h.run('addsound.tick');
    assert.equal(h.api.whyNot('addsound.rungInstall'), null);
    assert.equal(await h.run('addsound.rungInstall'), true);
    assert.equal(h.confirms.at(-1).title, 'Send a test tone to your Orba?');
    assert.match(bodyText(h.confirms.at(-1)), /^It sends 10 small files \(about 0\.\d MB\) and reads each back\. Nothing is loaded\. The files stay on the Orba; this app cannot remove them\.$/);
    const testId = saved().steps.r13b.id;
    assert.match(testId, /^TestTone1_[0-9a-f]{32}$/);
    assert.deepEqual(box.calls.at(-1), ['install', `${testId}.artipreset`, false], 'built once, sent as a new sound');
    assert.ok(saved().steps.r13b.passedAt);
    assert.equal(h.store.get().settings.transferRate, 2, 'a passing new send on a real Orba saves the rate');
    assert.equal(h.row(testId).stateKey, 'onorba');
    assert.equal(h.A().draft.phase, 'empty', 'the draft is never touched');
    // 3: INCEPTION is the Bass now, so the stock Bass first, then Load INCEPTION
    setBass(h.store, 'INCEPTION');
    await settle();
    assert.equal(stepOf(h, 'r13c').preAction?.action, 'addsound.rungStock');
    assert.match(h.api.whyNot('addsound.rungKnownLoad'), /Use the stock Bass for a moment/);
    assert.equal(await h.run('addsound.rungStock'), true);
    assert.equal(h.confirms.at(-1).title, 'Use the stock Bass for a moment?');
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    await settle();
    assert.equal(stepOf(h, 'r13c').preAction, null);
    assert.equal(await h.run('addsound.rungKnownLoad'), true);
    assert.equal(h.confirms.at(-1).title, 'Use INCEPTION as your Bass sound?');
    assert.equal(bodyText(h.confirms.at(-1)), 'Your Orba has played it before. This checks the app’s own load steps before a new sound.');
    assert.deepEqual(box.calls.at(-1), ['load', E.INCEPTION_FILE]);
    assert.equal(stepOf(h, 'r13c').state, 'passed');
    assert.equal(saved().steps.r13c.bassBefore, 'INCEPTION');
    assert.ok(h.store.get().settings.loadedCounts?.[9], 'the first real load of a 9-sample sound is noted');
    // 4: the test tone as the Bass, then "I heard it"
    assert.equal(stepOf(h, 'r13d').state, 'ready', stepOf(h, 'r13d').why);
    assert.equal(await h.run('addsound.rungLoad'), true);
    assert.equal(bodyText(h.confirms.at(-1)), E.RUNG_LOAD_LINES.join(' '));
    assert.ok(h.updates.some(([id, p]) => id === testId && p.bassBefore === 'INCEPTION' && p.backRef === E.INCEPTION_ID && p.keptAt === null), 'the way back is written before the load');
    assert.equal(stepOf(h, 'r13d').state, 'running');
    assert.deepEqual(stepOf(h, 'r13d').ask.map(x => x.action), ['addsound.rungHeard', 'addsound.rungNotRight']);
    assert.equal(h.A().lastLoad.decision, 'rung');
    assert.deepEqual(h.pending.at(-1), { id: testId, title: 'TestTone1', before: 'INCEPTION', way: 'answerFirst' }, 'closing asks (E2-N: the way back on screen)');
    assert.match(h.api.whyNot('addsound.keep'), /not kept/, 'no Keep for the test tone');
    assert.match(h.api.whyNot('addsound.putBack'), /Setup 5/, 'the step-5 pair is not for the test tone');
    assert.equal(stepOf(h, 'r13e').state, 'locked');
    assert.equal((settled(h), await h.run('addsound.rungHeard')), true);
    assert.equal(h.confirms.at(-1).title, 'Use the test tone as your Bass sound?', '"I heard it" is a plain press, no confirm');
    assert.equal(stepOf(h, 'r13d').state, 'passed');
    assert.equal(saved().steps.r13d.heard, true);
    // 5: Put INCEPTION back
    assert.equal(stepOf(h, 'r13e').state, 'ready');
    assert.equal(await h.run('addsound.rungPutBack'), true);
    assert.equal(h.confirms.at(-1).title, 'Put INCEPTION back as your Bass sound?');
    assert.deepEqual(box.calls.at(-1), ['load', E.INCEPTION_FILE]);
    assert.equal(h.A().lastLoad.decision, 'putBack');
    assert.equal(h.pending.at(-1), null);
    assert.equal(h.A().rungs.allPassed, true);
    assert.equal(h.A().rungs.unlocked, true);
    assert.deepEqual(Object.keys(saved().steps).sort(), E.RUNG_IDS);
    assert.deepEqual(saved().tones, ['TestTone1']);
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.load'), null, 'user sounds are unlocked');
    assert.equal(h.A().panel, 'first', 'the panel never changes by itself');
  } finally { h.done(); }

  // A new app session: everything is saved, but First time 1 (and the tick) once more.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: { ...h.store.get().settings }, transfer: ladderTransfer(box2), sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })] });
  try {
    assert.equal(h2.A().panel, 'sounds');
    assert.equal(h2.A().rungs.allPassed, true);
    assert.equal(h2.A().rungs.unlocked, false);
    assert.equal(h2.api.whyNot('addsound.load'), E.LOCKED_TEXT);
    await h2.run('addsound.rungVerify');
    assert.equal(h2.A().rungs.unlocked, true);
    assert.equal(h2.api.whyNot('addsound.load'), E.TICK_TEXT, 'the tick is per session too');
  } finally { h2.done(); }

  // The port layout changed (an Orba update): locked until Start again.
  const box3 = { calls: [] };
  const h3 = await harnessFor(box3, { settings: { ...h.store.get().settings }, layout: 'multi', transfer: ladderTransfer(box3), confirm: () => true });
  try {
    await h3.run('addsound.rungVerify');
    assert.equal(h3.A().rungs.layoutChanged, true);
    assert.equal(h3.A().rungs.unlocked, false);
    assert.equal(h3.store.get().settings.inAppRungs.layout, 'single', 'a pass never hides the change');
    assert.equal(await h3.run('addsound.rungReset'), true);
    assert.equal(h3.confirms.at(-1).title, 'Start the setup again?');
    // E1-H: the test tone row is kept (First time 2 finishes it again), and the tone names stay used.
    assert.deepEqual(h3.store.get().settings.inAppRungs, { layout: null, steps: { r13b: { id: h.store.get().settings.inAppRungs.steps.r13b.id } }, tones: ['TestTone1'] }, 'the tone names stay used');
    assert.equal(stepOf(h3, 'r13a').state, 'ready');
  } finally { h3.done(); }
});

/** First time 4's answers wait a moment after the load, like Keep: a test ages the load before it answers. */
const settled = h => { const ll = h.A().lastLoad; if (ll) h.store.set({ addSound: { ...h.A(), lastLoad: { ...ll, at: Date.now() - 5000 } } }); };

/** A real Orba at First time 4: 1-3 passed (1 in this session), the test tone on the Orba, INCEPTION the Bass, ticked. */
async function atRung4(box, over = {}, o = {}) {
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TONE.id }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' } } } };
  const h = await harnessFor(box, { settings, bass: 'INCEPTION', sounds: [TONE, savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: ladderTransfer(box, over), ...o });
  await h.run('addsound.tick');
  await h.run('addsound.rungVerify');
  await settle();
  assert.equal(stepOf(h, 'r13d').state, 'ready', stepOf(h, 'r13d').why);
  return h;
}

test('engine fix: a setup step that fails before its window is that step\'s error (its screen shows it), and the next step it names is on screen', async () => {
  // Setup 4: the copy of the test tone on this PC cannot be read. No window, nothing loaded, and S4 says
  // why as Setup 4's error (not only the status line); Setup 2 has passed, so it is not the next step.
  const box = { calls: [] };
  let cancel4 = false;
  const h = await atRung4(box, {}, { confirm: () => !cancel4 });
  try {
    const n = h.confirms.length;
    const bytes = h.db.get(TONE.id).presetBytes;
    h.db.get(TONE.id).presetBytes = null;
    await h.run('addsound.rungLoad');
    await settle();
    assert.equal(h.confirms.length, n, 'no window opened');
    assert.ok(!box.calls.some(c => c[0] === 'load'), 'nothing loaded');
    const d = stepOf(h, 'r13d');
    assert.equal(d.state, 'failed');
    assert.equal(d.error, 'The copy of the test tone on this PC could not be read. Nothing was loaded. Press Setup 4 again, or save a problem report.');
    assert.equal(stepOf(h, 'r13b').state, 'passed', 'Setup 2 is not on screen');
    const sc = V.screenFor(h.store.get(), { place: 'flow' }, { whyNot: (id, a) => h.api.whyNot(id, a), now: Date.now() });
    assert.equal(sc.key, 's4');
    assert.equal(sc.result, d.error);
    assert.equal(sc.resultCls, 'bad');
    // The copy can be read again, and the user says Not now: the read error is gone (S4 is ready again).
    h.db.get(TONE.id).presetBytes = bytes;
    cancel4 = true;
    await h.run('addsound.rungLoad');
    await settle();
    assert.equal(h.confirms.length, n + 1, 'the window opened');
    assert.ok(!box.calls.some(c => c[0] === 'load'), 'nothing loaded');
    assert.deepEqual([stepOf(h, 'r13d').state, stepOf(h, 'r13d').error], ['ready', null]);
    assert.notEqual(V.screenFor(h.store.get(), { place: 'flow' }, { whyNot: (id, a) => h.api.whyNot(id, a), now: Date.now() }).resultCls, 'bad');
  } finally { h.done(); }
  // Setup 1: INCEPTION's copy cannot be read.
  const box2 = { calls: [] };
  let broken = false, cancel = false, orbaFails = false;
  const h2 = await harnessFor(box2, { settings: {}, confirm: () => !cancel,
    transfer: ladderTransfer(box2, { verifyOnOrba: async (t, sound, o) => {
      box2.calls.push(['verify', sound.presetName, o.consent.kind]);
      if (orbaFails) throw new Error('The Orba did not answer.');
      return { ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'control', rate: { bytes: 1000, ms: 100 }, transcript: { savedAs: 'x.json' } };
    } }),
    hostExtra: { readLibraryBytes: async (p, f) => { if (broken) throw new Error('EACCES'); return incHost.readLibraryBytes(p, f); } } });
  try {
    assert.equal(stepOf(h2, 'r13a').state, 'ready');
    broken = true;
    await h2.run('addsound.rungVerify');
    await settle();
    assert.ok(!box2.calls.some(c => c[0] === 'verify'), 'nothing was read from the Orba');
    const a = stepOf(h2, 'r13a');
    assert.equal(a.state, 'failed');
    assert.equal(a.error, 'The copy of INCEPTION on this PC could not be read, so nothing was checked. Make sure the Artiphon folder is on this PC.');
    // The folder is back, the read works, and the user says Not now: S1 is ready again, with no error.
    broken = false; cancel = true;
    const n = h2.confirms.length;
    await h2.run('addsound.rungVerify');
    await settle();
    assert.equal(h2.confirms.length, n + 1, 'the window opened');
    assert.ok(!box2.calls.some(c => c[0] === 'verify'), 'nothing was read from the Orba');
    assert.deepEqual([stepOf(h2, 'r13a').state, stepOf(h2, 'r13a').error], ['ready', null]);
    const s1 = V.screenFor(h2.store.get(), { place: 'flow' }, { whyNot: (id, a2) => h2.api.whyNot(id, a2), now: Date.now() });
    assert.equal(s1.key, 's1');
    assert.notEqual(s1.resultCls, 'bad');
    // An error from the Orba itself is not a read error: a later read that works, then Not now, keeps it.
    cancel = false; orbaFails = true;
    await h2.run('addsound.rungVerify');
    await settle();
    const err = stepOf(h2, 'r13a').error;
    assert.equal(stepOf(h2, 'r13a').state, 'failed');
    assert.ok(err && !/could not be read/.test(err), err);
    cancel = true;
    await h2.run('addsound.rungVerify');
    await settle();
    assert.deepEqual([stepOf(h2, 'r13a').state, stepOf(h2, 'r13a').error], ['failed', err], 'the last try on the Orba still did not pass');
  } finally { h2.done(); }
});

test('engine v1: First time 4 that fails after its assign went out is failed for good: never loaded again, locked, Help at the restart section (F1)', async () => {
  const box = { calls: [] };
  const h = await atRung4(box, { loadAfterVerify: async (t, sound) => {
    t.opts.onAssignSent(sound.presetName);
    t.latch = 'Loading TestTone1 stopped early: the load got no clear answer.';
    t.info = { kind: 'load', endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false };
    throw Object.assign(new Error('the load could not be confirmed'), { details: { assignSent: true, nameMatches: false } });
  } });
  try {
    await h.run('addsound.rungLoad');
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    assert.equal(stepOf(h, 'r13d').why, E.NOT_AGAIN_TEXT);
    assert.equal(h.api.whyNot('addsound.rungLoad'), E.NOT_AGAIN_TEXT);
    assert.ok(h.store.get().settings.inAppRungs.steps.r13d.failedAt);
    assert.deepEqual(h.updates.at(-1), [TONE.id, { lastResult: 'load failed' }]);
    assert.equal(h.row(TONE.id).stateKey, 'failed');
    await h.run('addsound.select', { id: TONE.id });
    assert.equal(h.api.whyNot('addsound.load'), 'TestTone1 did not work on your Orba. Do not load it again.');
    assert.equal(h.A().helpSection, 'restart');
    assert.equal(h.A().rungs.unlocked, false);
    assert.equal(h.A().lastLoad.decision, 'rung');
    assert.deepEqual(h.pending.at(-1), { id: TONE.id, title: 'TestTone1', before: 'INCEPTION', way: 'firstTime' }, 'closing still asks (E2-N: First time 5 is the way back)');
    // First time 5 only after Check the Orba passes.
    assert.equal(stepOf(h, 'r13e').state, 'locked');
    assert.match(stepOf(h, 'r13e').why, /Check the Orba/);
    assert.equal(h.A().latch.rowId, TONE.id);
    assert.equal(h.A().latch.rung, 'r13d');
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.check', args: {} });
    assert.match(h.A().job.error.text, /Do not load the test tone again\./);
    await h.run('addsound.check');
    assert.equal(h.A().latchStopped, null);
    assert.equal(stepOf(h, 'r13e').state, 'ready');
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.rungPutBack', args: {} });
    // Help opens at the restart section on the next press of Help, once.
    await h.run('addsound.panel', { panel: 'help' });
    assert.equal(h.A().panel, 'help');
    assert.equal(h.A().helpSection, 'restart');
    await tick(160);   // the panel buttons' burst guard
    await h.run('addsound.panel', { panel: 'first' });
    assert.equal(h.A().helpSection, null);
    // INCEPTION is the Bass: First time 5 only checks it, and the test tone stays locked for good.
    await h.run('addsound.rungPutBack');
    assert.equal(box.calls.at(-1)[0], 'verify');
    assert.equal(stepOf(h, 'r13e').state, 'passed');
    assert.equal(h.A().rungs.unlocked, false);
    assert.equal(h.A().recovery, null);
  } finally { h.done(); }
});

test('engine v1: First time 4 refused before its assign can be pressed again; "It did not sound right" and a disconnect fail it for good (F1)', async () => {
  const box = { calls: [] };
  let failOnce = true;
  const h = await atRung4(box, { loadAfterVerify: async (t, sound) => {
    if (failOnce) { failOnce = false; throw Object.assign(new Error('TestTone10.wav: the read-back differs from what was written'), { details: { assignSent: false } }); }
    setBass(box.h.store, sound.title);
    return { ok: true, nameMatches: true, assignSent: true, mode: 'control' };
  } });
  try {
    await h.run('addsound.rungLoad');
    assert.equal(stepOf(h, 'r13d').state, 'failed');
    assert.match(stepOf(h, 'r13d').error, /did not match/);
    assert.equal(h.api.whyNot('addsound.rungLoad'), null, 'pressed again');
    await h.run('addsound.rungLoad');
    assert.equal(stepOf(h, 'r13d').state, 'running');
    assert.equal((settled(h), await h.run('addsound.rungNotRight')), true);
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    assert.deepEqual(h.updates.at(-1), [TONE.id, { lastResult: 'load failed' }]);
    assert.equal(stepOf(h, 'r13e').state, 'ready', 'no latch: First time 5 at once');
    assert.equal(h.A().helpSection, 'restart');
  } finally { h.done(); }
  const box2 = { calls: [] };
  const h2 = await atRung4(box2);
  try {
    await h2.run('addsound.rungLoad');
    assert.equal(h2.A().rungs.awaitingHeard, true);
    h2.dev.emit('status', 'searching');
    await settle();
    assert.equal(stepOf(h2, 'r13d').state, 'failedForGood', 'the Orba went away before the answer');
    assert.ok(h2.store.get().settings.inAppRungs.steps.r13d.failedAt);
  } finally { h2.done(); }
});

test('engine v1: a stopped test tone send is finished on the same row (resume), never built again; recovery points to First time 2 (F1, F5)', async () => {
  const box = { calls: [] };
  let n = 0;
  const saves = [];
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' } } } };
  const ok = { status: 'written', readBackEqual: true };
  const h = await harnessFor(box, { settings, onSave: o => { saves.push(o.id); }, transfer: ladderTransfer(box, { installAndVerify: async (t, sound, o) => {
    box.calls.push(['install', sound.presetName, o.resume]);
    if (n++ === 0) {
      t.latch = 'Sending TestTone1 stopped early: the Orba stopped answering.';
      t.info = { kind: 'install', endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false };
      throw Object.assign(new Error('WriteFile: no reply'), { kind: 'timeout', details: { wavs: [ok, ok, ok], preset: null } });
    }
    return { ok: true, mode: 'control', rate: { bytes: 5000, ms: 1000 } };
  } }) });
  try {
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    await h.run('addsound.rungInstall');
    const id = h.store.get().settings.inAppRungs.steps.r13b.id;
    assert.equal(saves.length, 1);
    assert.equal(h.row(id).state, 'Stopped: 3 of 10 files on the Orba');
    assert.equal(stepOf(h, 'r13b').state, 'failed');
    assert.equal(h.A().latch.rowId, id);
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.check', args: {} });
    assert.equal(h.A().recovery.steps[2].text, 'Then press Setup 2 again to finish sending the test tone.');
    assert.match(h.A().job.error.next, /Check the Orba/);
    await h.run('addsound.check');
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.rungInstall', args: {} });
    await h.run('addsound.rungInstall');
    assert.deepEqual(box.calls.at(-1), ['install', `${id}.artipreset`, true], 'the same row, resumed');
    assert.equal(saves.length, 1, 'never built again');
    assert.equal(stepOf(h, 'r13b').state, 'passed');
    assert.equal(h.store.get().settings.transferRate, undefined, 'a resumed send never sets the rate');
    assert.equal(h.A().recovery, null);
  } finally { h.done(); }
});

test('engine v1: a later First time 1 that finds INCEPTION missing locks everything: maybe a different or reset Orba (F1)', async () => {
  const box = { calls: [] };
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TONE.id }, r13c: { passedAt: 'c' }, r13d: { loadedAt: 'd', passedAt: 'd', heard: true }, r13e: { passedAt: 'e' } } } };
  const h = await harnessFor(box, { settings, sounds: [TONE], transfer: ladderTransfer(box, { verifyOnOrba: async () => {
    throw Object.assign(new Error('/Presets/Bass/INCEPTION_x.artipreset is not on the Orba'), { details: { verified: [], firstProblem: { path: '/Presets/Bass/x', kind: 'missing' }, mode: 'control' } });
  } }) });
  try {
    await h.run('addsound.rungVerify');
    assert.equal(stepOf(h, 'r13a').state, 'failed');
    assert.equal(stepOf(h, 'r13a').why, E.MISMATCH_TEXT);
    assert.equal(h.A().rungs.message, E.MISMATCH_TEXT);
    assert.equal(h.A().rungs.unlocked, false);
    assert.ok(h.statuses.includes(E.MISMATCH_TEXT));
    assert.equal(h.api.whyNot('addsound.rungVerify'), null, 'it can be pressed again');
  } finally { h.done(); }
});

test('engine v1: --mock-rungs puts INCEPTION on the simulated Orba before the first device read and keeps the checks in memory only', async () => {
  const box = { calls: [] }, added = [];
  const t = { fs: { addFile: (dir, name, bytes) => added.push([dir, name, bytes.length]) }, regs: { bassName: 'Orba 2 Bass' }, ports: { layout: 'multi' } };
  const settings = {};
  const plan = s => ({ title: s.title, preset: { name: s.presetName, dir: '/Presets/Bass', bytes: s.presetBytes, size: 2 }, poolDir: '/SamplePools/User/P', wavs: [{ name: 'W0.wav', dir: '/SamplePools/User/P', bytes: new Uint8Array(4) }], totalBytes: 6 });
  const h = await harnessFor(box, { flags: { mock: true, mockRungs: true }, settings, device: { t },
    hostExtra: { backup: { latest: async () => ({ id: 'simulated', completedAt: 'x', files: 0, bytes: 0, simulated: true }) } },
    transfer: ladderTransfer(box, { planSound: (_t, s) => plan(s) }) });
  try {
    assert.deepEqual(added, [['/SamplePools/User/P', 'W0.wav', 4], ['/Presets/Bass', E.INCEPTION_FILE, 2]]);
    assert.equal(t.regs.bassName, 'INCEPTION');
    assert.equal(h.A().rungs.required, true);
    assert.equal(h.A().checklist.auto.find(i => i.id === 'backup').detail, 'Backup: simulated Orba, not needed');
    await h.run('addsound.rungVerify');
    assert.equal(stepOf(h, 'r13a').state, 'passed');
    assert.equal(settings.saves, undefined, 'never saved');
    assert.equal(h.store.get().settings.inAppRungs, undefined);
  } finally { h.done(); }
  // Plain --mock: nothing is seeded and nothing is required.
  const plain = await engineHarness({ device: { t: { fs: { addFile: () => { throw new Error('seeded'); } }, regs: {} } } });
  try {
    assert.equal(plain.A().rungs.required, false);
    assert.equal(plain.A().panel, 'sounds');
    assert.equal(plain.api.whyNot('addsound.rungVerify'), E.NOT_NEEDED_TEXT);
  } finally { plain.done(); }
});

test('engine E7: --mock-rungs=passed counts the five setup steps as passed before this start (memory only), so Setup 1 is the start-up check', async () => {
  const box = { calls: [] };
  const t = { fs: { addFile: () => {} }, regs: { bassName: 'Orba 2 Bass' }, ports: { layout: 'multi' } };
  const settings = {};
  const plan = s => ({ title: s.title, preset: { name: s.presetName, dir: '/Presets/Bass', bytes: s.presetBytes, size: 2 }, poolDir: '/SamplePools/User/P', wavs: [{ name: 'W0.wav', dir: '/SamplePools/User/P', bytes: new Uint8Array(4) }], totalBytes: 6 });
  const opts = flags => ({ flags, settings, device: { t },
    hostExtra: { backup: { latest: async () => ({ id: 'simulated', completedAt: 'x', files: 0, bytes: 0, simulated: true }) } },
    transfer: ladderTransfer(box, { planSound: (_t, s) => plan(s) }) });
  const h = await harnessFor(box, opts({ mock: true, mockRungs: true, mockRungsPassed: true }));
  try {
    const r = h.A().rungs;
    assert.equal(r.required, true);
    assert.equal(r.allPassed, true, 'the five steps passed before this start');
    assert.equal(r.sessionChecked, false);
    assert.equal(r.unlocked, false, 'Setup 1 once each time the app starts');
    assert.equal(r.layoutChanged, false, 'with the port layout now');
    assert.deepEqual(r.steps.map(x => x.state), ['ready', 'passed', 'passed', 'passed', 'passed']);
    assert.equal(E.rungUpNow(r)?.id, 'r13a');
    assert.equal(h.api.whyNot('addsound.load'), E.LOCKED_TEXT, 'own sounds still wait for the start-up check');
    await h.run('addsound.rungVerify');
    assert.equal(stepOf(h, 'r13a').state, 'passed');
    assert.equal(h.A().rungs.unlocked, true, 'the start-up check unlocks');
    assert.equal(settings.saves, undefined, 'never saved');
    assert.equal(h.store.get().settings.inAppRungs, undefined);
    assert.ok(h.logs.some(l => /five setup steps count as passed before this start/.test(l)));
  } finally { h.done(); }
  // Without --mock (a real Orba) or without --mock-rungs it seeds nothing.
  for (const flags of [{ mockRungsPassed: true, mockRungs: true }, { mock: true, mockRungsPassed: true }]) {
    const other = await harnessFor({ calls: [] }, opts(flags));
    try {
      assert.notEqual(other.A().rungs.allPassed, true, JSON.stringify(flags));
      assert.ok(!other.logs.some(l => /five setup steps count as passed/.test(l)), JSON.stringify(flags));
    } finally { other.done(); }
  }
});

test('engine v1: after a load, keep it (own confirm, not in the first 3 s) or put the old Bass back (no new decision); closing asks meanwhile (F4)', async () => {
  const box = { calls: [] };
  const h = box.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    const c = h.confirms.at(-1);
    assert.equal(c.title, 'Use Bass1 as your Bass sound?');
    assert.match(bodyText(c), /This cannot be made fully safe\..*no fix is known, and the backup on this PC cannot repair it\./);
    assert.match(bodyText(c), /To go back, press Put Old back\./);
    assert.ok(h.updates.some(([id, p]) => id === ID && p.bassBefore === 'Old' && p.backRef === OLD.id && p.keptAt === null), 'written before the load');
    assert.ok(h.updates.some(([id, p]) => id === ID && p.loadedAt));
    assert.deepEqual({ ...h.A().lastLoad, at: 0 }, { id: ID, title: 'Bass1', bassBefore: 'Old', backKind: 'mine', backRef: OLD.id, decision: null, at: 0 });
    assert.deepEqual(h.pending.at(-1), { id: ID, title: 'Bass1', before: 'Old', way: 'putBack' });
    // Keep: not in the first 3 s (a repeated click on the Load spot keeps nothing).
    const n = h.confirms.length;
    assert.equal(h.api.whyNot('addsound.keep'), E.KEEP_WAIT_TEXT);
    await h.run('addsound.keep');
    assert.equal(h.confirms.length, n, 'no confirm');
    assert.equal(h.statuses.at(-1), E.KEEP_WAIT_TEXT);
    // Put Old back: its own confirm, a load, and no new decision (no ping-pong).
    await h.run('addsound.putBack');
    assert.equal(h.confirms.at(-1).title, 'Put Old back as your Bass sound?');
    assert.deepEqual(box.calls.at(-1), ['load', OLD.presetName]);
    assert.equal(h.A().lastLoad.title, 'Bass1');
    assert.equal(h.A().lastLoad.decision, 'putBack');
    assert.equal(h.pending.at(-1), null);
    assert.ok(!h.updates.some(([id, p]) => id === OLD.id && 'bassBefore' in p), 'a put back writes no new way back');
    // Load again and keep it, after the 3 s.
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    h.store.set({ addSound: { ...h.A(), lastLoad: { ...h.A().lastLoad, at: Date.now() - 5000 } } });
    assert.equal(h.api.whyNot('addsound.keep'), null);
    await h.run('addsound.keep');
    const k = h.confirms.at(-1);
    assert.equal(k.title, 'Keep Bass1 as your Bass sound?');
    assert.equal(bodyText(k), 'If you switch the Orba off with Bass1 as the Bass, it starts with Bass1 next time. A sound made by this app has not been through that on your Orba yet.');
    assert.ok(h.updates.some(([id, p]) => id === ID && p.keptAt));
    assert.equal(h.A().lastLoad.decision, 'kept');
    assert.equal(h.pending.at(-1), null);
    // The Bass changed elsewhere (the Sounds screen) while undecided: decided, nothing to ask on close.
    await h.run('addsound.select', { id: OLD.id });
    await h.run('addsound.load');
    assert.equal(h.A().lastLoad.decision, null);
    setBass(h.store, 'Orba 2 Bass');
    await settle();
    assert.equal(h.A().lastLoad.decision, 'putBack');
    assert.equal(h.pending.at(-1), null);
  } finally { h.done(); }
});

test('engine v1: when the in-app way back is refused (battery), "Use the stock Bass now" ends the decision (F3, F4)', async () => {
  const box = { calls: [] }, loads = [];
  const h = box.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box), actionsExtra: soundLoadFake(loads) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    assert.match(h.api.whyNot('addsound.stockNow'), /no new Bass sound/);
    await h.run('addsound.load');
    assert.match(h.api.whyNot('addsound.stockNow'), /Put Old back is ready/, 'only when the way back is refused');
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 30 } } });
    await settle();
    assert.match(h.api.whyNot('addsound.putBack'), /Charge the Orba to at least 50 % \(now 30 %\)\. Or use the stock Bass now\./);
    assert.equal(h.api.whyNot('addsound.stockNow'), null);
    await h.run('addsound.stockNow');
    assert.equal(h.confirms.at(-1).title, 'Use the stock Bass now?');
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    assert.equal(h.A().lastLoad.decision, 'putBack');
    assert.equal(h.pending.at(-1), null);
  } finally { h.done(); }
});

test('engine final F: "Use the stock Bass now" that did not take (the Orba still reports the new sound) stays undecided and says so', async () => {
  const box = { calls: [] }, loads = [];
  // sound.load ends without an error, but the Orba still reports Bass1 (library.load only warns then).
  const stuck = (actions) => actions.define({ id: 'sound.load', label: 'Load the chosen sound', run: async ({ fileName } = {}) => { loads.push(fileName); } });
  const h = box.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box), actionsExtra: stuck });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 30 } } });
    await settle();
    assert.equal(h.api.whyNot('addsound.stockNow'), null);
    await h.run('addsound.stockNow');
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    // Never recorded as decided while the Orba plays Bass1: DECIDE, the close question and the reminder stay.
    assert.equal(h.A().lastLoad.decision, null);
    assert.ok(E.undecidedNow(h.store.get()));
    assert.notEqual(h.pending.at(-1), null, 'the close question still asks');
    const last = h.statusLog.at(-1);
    assert.equal(last.level, 'error');
    assert.equal(last.t, 'The Orba still reports Bass1 as its Bass sound. Loading Orba 2 Bass did not work. Try again, or keep Bass1.');
    // When the Orba then reports another Bass, the rule decides as before.
    setBass(h.store, 'Orba 2 Bass');
    await settle();
    assert.equal(h.A().lastLoad.decision, 'putBack');
  } finally { h.done(); }
});

test('engine v1: on start, a sound of this app that is the Bass and was never kept is undecided again (F4)', async () => {
  const box = { calls: [] };
  const h = box.h = await engineHarness({ bass: 'Bass1', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba', loadedAt: 'y', bassBefore: 'Old', backRef: OLD.id, keptAt: null }), OLD], transfer: ladderTransfer(box) });
  try {
    await settle();
    const ll = h.A().lastLoad;
    assert.equal(ll?.id, ID);
    assert.equal(ll.decision, null);
    assert.equal(ll.backKind, 'mine');
    assert.equal(ll.bassBefore, 'Old');
    assert.deepEqual(h.pending.at(-1), { id: ID, title: 'Bass1', before: 'Old', way: 'putBack' });
    assert.equal(h.api.whyNot('addsound.keep'), null, 'no wait after a restart');
    assert.equal(h.api.whyNot('addsound.putBack'), null);
  } finally { h.done(); }
  const kept = await engineHarness({ bass: 'Bass1', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba', loadedAt: 'y', bassBefore: 'Old', backRef: OLD.id, keptAt: '2026-11-29T11:00:00.000Z' })] });
  try {
    await settle();
    assert.equal(kept.A().lastLoad, null, 'kept: nothing to decide');
    assert.equal(kept.pending.length, 0);
  } finally { kept.done(); }
});

test('engine v1: after a stop, the latch knows its row; unplug only when needed; Finish sending works on that row by id (F5)', async () => {
  const box = { calls: [] };
  const other = soundRow('Other', { installedAt: null, lastResult: 'partial' });
  let first = true;
  const h = box.h = await engineHarness({ sounds: [savedSound({ lastResult: 'stopped 3 of 10' }), other], transfer: ladderTransfer(box, { installAndVerify: async (t, sound, o) => {
    box.calls.push(['install', sound.presetName, o.resume]);
    if (first) {
      first = false;
      t.latch = 'Sending Bass1 stopped early: a file may still be open on the Orba.';
      t.info = { kind: 'install', endedAt: Date.now() - 20000, fileMayBeOpen: true, reconnected: false };
      throw Object.assign(new Error('WriteFile: no reply'), { kind: 'timeout', details: { wavs: [], preset: null } });
    }
    return { ok: true, mode: 'control' };
  } }) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.resume');
    const l = h.A().latch;
    assert.equal(l.rowId, ID);
    assert.equal(l.fileMayBeOpen, true);
    assert.equal(h.A().recovery.steps[0].text, E.RECOVERY_TEXT.unplug);
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.check', args: {} });
    // Unplugged and plugged in again: no unplug step any more.
    h.dev.emit('status', 'searching');
    h.dev.emit('status', 'ready');
    await settle();
    assert.equal(h.A().latch.reconnected, true);
    assert.ok(!h.A().recovery.steps.some(x => x.text === E.RECOVERY_TEXT.unplug));
    assert.equal(h.A().recovery.steps[1].state, 'now');
    await h.run('addsound.check');
    assert.deepEqual(h.A().lastCheck.result, 'ok');
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.resume', args: { id: ID } });
    assert.deepEqual(h.A().recovery.steps.map(x => x.state), ['done', 'done', 'now']);
    // Another row is chosen; the recovery press still finishes the stopped one.
    await h.run('addsound.select', { id: other.id });
    assert.match(E.resumeBlocker(h.store.get(), env(), h.row(other.id)), /cannot be finished/, 'the chosen row itself cannot be finished');
    // E2-U: whyNot explains the row the button names (its args); without them, the chosen row.
    assert.equal(h.api.whyNot('addsound.resume', { id: ID }), null);
    assert.equal(h.api.whyNot('addsound.resume'), E.PARTIAL_TEXT);
    assert.equal(h.actions.isEnabled('addsound.resume'), true, 'the action stays enabled for the Remote and keys');
    await h.run('addsound.resume', { id: ID });
    assert.deepEqual(box.calls.at(-1), ['install', PRESET, true]);
    assert.equal(h.row(ID).stateKey, 'onorba');
    assert.equal(h.A().recovery, null);
  } finally { h.done(); }
});

test('engine v1: a check that gets no answer asks for an unplug, until the Orba is plugged in again (F5)', async () => {
  const latch = 'Sending Bass1 stopped early: the Orba stopped answering.';
  const h = await engineHarness({ transfer: scripted({
    init: async t => { t.info = { kind: 'install', endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false }; return t.latch; },
    healthCheck: async () => { throw Object.assign(new Error('Battery: no reply (timeout)'), { kind: 'timeout' }); },
  }, { latch }) });
  try {
    await settle();
    assert.ok(!h.A().recovery.steps.some(x => x.text === E.RECOVERY_TEXT.unplug), 'no file open: no unplug yet');
    assert.equal(h.A().recovery.steps[1].state, 'now');
    await h.run('addsound.check');
    assert.equal(h.A().lastCheck.result, 'noAnswer');
    await settle();
    assert.equal(h.A().recovery.steps[0].text, E.RECOVERY_TEXT.unplug);
    h.dev.emit('status', 'searching');
    h.dev.emit('status', 'ready');
    await settle();
    assert.equal(h.A().lastCheck.replugged, true);
    assert.ok(!h.A().recovery.steps.some(x => x.text === E.RECOVERY_TEXT.unplug));
  } finally { h.done(); }
});

test('engine v1: "Check <title> on the Orba" only reads: its own job phase, busy text and confirm (F1, F7)', async () => {
  const box = { calls: [] };
  let during = null;
  const h = box.h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: ladderTransfer(box, {
    verifyOnOrba: async (t, sound, o) => { during = { ...box.h.A().job }; box.calls.push(['verify', sound.presetName, o.consent]); throw Object.assign(new Error('missing'), { details: { verified: [], firstProblem: { path: '/x', kind: 'missing' }, mode: 'control' } }); },
  }) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.verify');
    assert.equal(h.confirms.at(-1).title, 'Check Bass1 on your Orba?');
    assert.equal(during.phase, 'checking');
    assert.equal(during.kind, 'verify');
    assert.ok(h.busy.includes('Checking Bass1 on the Orba'));
    const consent = box.calls.at(-1)[2];
    assert.deepEqual(Object.keys(consent).sort(), ['at', 'kind', 'presetName']);
    assert.equal(consent.kind, 'verify');
    assert.deepEqual(h.A().job.error, { text: 'Bass1 is not complete on your Orba.', next: 'Press Finish sending Bass1.' });
    assert.deepEqual(h.updates.at(-1), [ID, { lastResult: 'incomplete' }]);
    assert.equal(E.verifyLabel('Bass1'), 'Check Bass1 on the Orba…');
    assert.match(E.busyEscText({ phase: 'checking', kind: 'verify' }), /^The check cannot be stopped\. It only reads\./);
    assert.equal(E.jobGoesOn({ phase: 'checking', kind: 'verify', current: { title: 'Bass1' } }), 'Checking Bass1 on the Orba goes on.');
  } finally { h.done(); }
});

test('engine v1: progress is written but never spoken; "Where am I" speaks once, and says the open dialog again (F8)', async () => {
  let release = null;
  const h = await engineHarness({
    sounds: [savedSound({ lastResult: 'stopped 3 of 10' })],
    transfer: scripted({ installAndVerify: async (t, s, o) => {
      o.onStep({ phase: 'write', file: { i: 1, n: 10 }, label: 'Sending sound file 1 of 9', bytesDone: 10, bytesTotal: 100 });
      o.onStep({ phase: 'write', file: { i: 2, n: 10 }, label: 'Sending sound file 2 of 9', bytesDone: 20, bytesTotal: 100 });
      return { ok: true };
    } }),
    confirm: o => (o.title.startsWith('Move') ? new Promise(r => { release = r; }) : true),
  });
  try {
    await h.run('addsound.resume');
    const prog = h.statusLog.filter(x => /^Sending sound file/.test(x.t));
    assert.equal(prog.length, 2);
    assert.ok(prog.every(x => x.opts?.speak === 'never'));
    const say = h.actions.get('addsound.say');
    assert.deepEqual(say.keys, ['KeyI']);
    assert.notEqual(say.external, false, 'the Remote may ask where it is');
    h.store.set({ ui: { view: 'sounds' } });
    await settle();
    await h.run('addsound.say');
    assert.deepEqual(h.statusLog.at(-1), { t: 'Sounds screen.', level: 'info', opts: { speak: 'now' } });
    const trash = h.run('addsound.trash');
    await tick(520);   // past the say key's burst guard
    await h.run('addsound.say');
    // E2-F: the Recycle Bin confirm says its space still counts.
    assert.equal(h.statusLog.at(-1).t, `Move Bass1 to the Recycle Bin? ${E.TRASH_ON_ORBA_TEXT}`);
    assert.equal(E.TRASH_ON_ORBA_TEXT, 'It stays on your Orba, but this app can no longer check or load it. The space it uses on your Orba still counts toward the 200 MB.');
    assert.equal(h.statusLog.at(-1).opts.speak, 'now');
    release(false);
    await trash;
  } finally { h.done(); }
});

test('engine v1: "Go back to the app" shows Add sound and focuses Put back once (F4); the view sets the page size', async () => {
  let cb = null;
  const shown = [];
  const h = await engineHarness({ sounds: ['A1', 'A2', 'A3', 'A4'].map((s, i) => soundRow(s, {}, 'abcd'[i])), hostExtra: { onShowPutBack: f => { cb = f; return () => {}; } } });
  try {
    await settle();
    h.ctx.showView = id => shown.push(id);
    assert.equal(typeof cb, 'function');
    cb();
    assert.deepEqual(shown, ['addsound']);
    assert.equal(h.api.takeFocusTarget(), 'addsound.putBack');
    assert.equal(h.api.takeFocusTarget(), null, 'one shot');
    h.store.set({ addSound: { ...h.A(), lastLoad: { title: 'TestTone1', bassBefore: 'INCEPTION', decision: 'rung' } } });
    cb();
    // v1 fix R changes exactly this: the target is the way back on screen. First time 5 is not needed
    // on the simulated Orba, so the screen offers "Use the stock Bass now" (First time 5 and Heard:
    // see 'view v1 fix R').
    assert.equal(h.api.takeFocusTarget(), 'addsound.stockNow');
    // Page size
    assert.equal(h.api.pages(), 2);
    h.api.setPageSize(2);
    assert.equal(h.api.pages(), 2);
    assert.equal(h.A().pageSize, 2);
    h.api.setPageSize(4);
    assert.equal(h.api.pages(), 1);
    await h.run('addsound.select', { id: soundRow('A4', {}, 'd').id });
    h.api.setPageSize(2);
    assert.equal(h.A().page, 1, 'the chosen row stays in view');
  } finally { h.done(); }
});

test('engine v1: the problem report leaves the audio file names out, says what goes in, and is refused while a job runs (F5)', async () => {
  const reports = [];
  const h = await engineHarness({ sounds: [savedSound({ source: { name: 'my secret file.wav', seconds: 2 } })], hostExtra: { saveReport: async o => { reports.push(o); return { dir: 'C:\\Users\\x\\reports\\1' }; } } });
  try {
    await settle();
    assert.equal(await h.run('addsound.report'), true);
    const c = h.confirms.at(-1);
    assert.equal(c.title, 'Save a problem report?');
    assert.match(bodyText(c), /Nothing is uploaded\./);
    assert.match(bodyText(c), /parts of the sound data and the names of files on the Orba/);
    const files = reports[0].files;
    assert.deepEqual(files.map(f => f.name), ['engine-log.txt', 'device-modes.txt', 'transfer-marker.json', 'my-sounds.json', 'setup-and-checklist.json']);
    for (const f of files) { assert.match(f.name, /^[\w.-]{1,80}$/); assert.ok(f.text.length < 2e6); }
    const mine = files.find(f => f.name === 'my-sounds.json').text;
    assert.doesNotMatch(mine, /secret/);
    assert.match(mine, /\(left out\)/);
    assert.match(h.statuses.at(-1), /Saved a problem report on this PC: .*Nothing was uploaded\./);
    h.store.set({ addSound: { ...h.A(), job: { ...h.A().job, phase: 'sending' } } });
    assert.equal(await h.run('addsound.report'), false);
    assert.equal(reports.length, 1);
  } finally { h.done(); }
});

test('engine v1: panels change only on a press; the checklist tick is window-only with an 800 ms guard (F3, F6)', async () => {
  const h = await engineHarness({ flags: {}, library: INC_LIB, hostExtra: incHost });
  try {
    await settle();
    assert.equal(h.A().panel, 'first');
    for (const id of ['panel', 'tick', 'rungVerify', 'rungInstall', 'rungStock', 'rungKnownLoad', 'rungLoad', 'rungHeard', 'rungNotRight', 'rungPutBack', 'rungReset', 'keep', 'verify', 'stockNow', 'report']) {
      const d = h.actions.get(`addsound.${id}`);
      assert.ok(d, id);
      assert.equal(d.external, false, id);
      assert.equal(d.noKey, true, id);
    }
    assert.equal(h.actions.get('addsound.tick').burstMs, 800);
    await h.run('addsound.panel', { panel: 'checklist' });
    assert.equal(h.A().panel, 'checklist');
    await tick(160);
    await h.run('addsound.panel', { panel: 'nowhere' });
    assert.equal(h.A().panel, 'checklist');
    assert.equal(h.A().checklist.tick.ticked, false);
    await h.run('addsound.tick');
    assert.equal(h.A().checklist.tick.ticked, true);
    assert.equal(await h.run('addsound.tick'), false, 'a double click does not untick');
    assert.equal(h.A().checklist.tick.ticked, true);
    assert.equal(h.A().checklist.auto.find(i => i.id === 'backup').ok, false, 'no backup on this PC yet');
    // A take on the looper: the busy item, and nothing on the panel moves by itself.
    h.store.set({ looper: { phase: 'recording' } });
    await settle();
    assert.equal(h.A().checklist.auto.find(i => i.id === 'busy').ok, false);
    assert.equal(h.A().panel, 'checklist');
  } finally { h.done(); }
});

test('engine v1: a test tone that became partial or went to the Recycle Bin is built again under a name never used before (F1)', async () => {
  for (const sounds of [[soundRow('TestTone1', { lastResult: 'partial' }, 'c')], []]) {
    const box = { calls: [] };
    const settings = { inAppRungs: { layout: 'single', tones: ['TestTone1'], steps: { r13a: { passedAt: 'a' }, r13b: { id: TONE.id } } } };
    const h = await harnessFor(box, { settings, sounds, transfer: ladderTransfer(box) });
    try {
      await h.run('addsound.tick');
      await h.run('addsound.rungVerify');
      assert.equal(stepOf(h, 'r13b').state, 'ready');
      await h.run('addsound.rungInstall');
      const saved = h.store.get().settings.inAppRungs;
      assert.match(saved.steps.r13b.id, /^TestTone2_[0-9a-f]{32}$/, sounds.length ? 'after a partial row' : 'after the Recycle Bin');
      assert.deepEqual(saved.tones, ['TestTone1', 'TestTone2']);
      assert.equal(box.calls.at(-1)[2], false, 'a new sound: sent as new');
      assert.equal(stepOf(h, 'r13b').state, 'passed');
    } finally { h.done(); }
  }
});

test('engine v1: the app starting ("looking for your Orba") is not a disconnect for First time 4 (F1)', async () => {
  const box = { calls: [] };
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TONE.id }, r13c: { passedAt: 'c' }, r13d: { loadedAt: 'd' } } } };
  const loaded = soundRow('TestTone1', { loadedAt: 'x', bassBefore: 'INCEPTION', backRef: E.INCEPTION_ID, keptAt: null }, 'c');
  const h = await harnessFor(box, { settings, bass: 'TestTone1', sounds: [loaded], transfer: ladderTransfer(box), device: { status: 'searching', t: { ports: { layout: 'single' } } } });
  try {
    assert.equal(stepOf(h, 'r13d').state, 'running', 'still waiting for the answer after a restart');
    h.dev.emit('status', 'searching');
    h.dev.emit('status', 'ready');
    await settle();
    assert.equal(stepOf(h, 'r13d').state, 'running');
    assert.equal(h.store.get().settings.inAppRungs.steps.r13d.failedAt, undefined);
    assert.equal(h.A().lastLoad?.decision, 'rung', 'the test tone is the Bass: undecided, First time 5 is the way back');
    assert.match(h.api.whyNot('addsound.stockNow'), /First say if you heard/);
  } finally { h.done(); }
});

// ==== E1: ladder safety (review fixes A, B, C, D, E, G, H, I) =====================================
const { LEFTOVER_LOAD } = await import('../src/renderer/soundtransfer.js');
/** Settings at First time 4: 1-3 passed (saved), the test tone made. */
const AT4 = () => ({ inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TONE.id }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' } }, tones: ['TestTone1'] } });
/** A scripted transfer's init that starts latched, as a marker or an earlier stop leaves it (10 s ago, no file open). */
const latchedInit = (reason, kind) => async t => { t.latch = reason; t.info = { kind, endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false }; return t.latch; };
const BOOMY = `Boomy_${'b'.repeat(32)}.artipreset`;   // a Connect sound whose short name also fits this app's id form
const BOOMY_LIB = { loaded: true, presets: [{ part: 'bass', source: 'user', usesSamples: true, fileName: BOOMY, name: 'Boomy' }], songs: [], roots: [] };
const boomyHost = { readLibraryBytes: async (_p, f) => (f === BOOMY ? { bytes: new Uint8Array([60, 63]), root: 'user' } : null), readUserSampleBytes: async () => null };

test('engine v1 E1-A: Start again never undoes a failed-for-good First time 4: its own durable mark, Start again refused, user sounds stay locked', async () => {
  // rungSteps: the mark alone keeps First time 4 failed for good, whatever the saved checks hold.
  const s1 = { checked: true, checkedAt: 'now' };
  const marked = rs({ session: s1, saved: { layout: null, steps: {} }, toneFailed: { at: 'x', rowId: TEST_ID, why: 'it did not sound right' } });
  assert.equal(states(marked), 'passed locked locked failedForGood ready');
  assert.equal(marked.steps[1].why, E.TONE_FAILED_LOCK_TEXT);
  assert.equal(marked.toneFailed, true);
  assert.equal(marked.failedForGood, true);
  assert.equal(marked.unlocked, false);
  const box = { calls: [] };
  const h = await atRung4(box, { verifyOnOrba: async (t, sound, o) => {
    box.calls.push(['verify', sound.presetName, o.consent.kind]);
    if (sound.presetName !== TONE.presetName) return { ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'control' };
    throw Object.assign(new Error('a file is missing'), { details: { verified: [], firstProblem: { path: '/x', kind: 'missing' }, mode: 'control' } });
  } });
  try {
    await h.run('addsound.rungLoad');
    assert.equal(h.A().rungs.awaitingHeard, true);
    // While First time 4 waits for its answer, Start again is refused.
    assert.equal(E.AWAIT_HEARD_TEXT, 'First say if you heard the test tone (Setup 4).');
    assert.equal(h.api.whyNot('addsound.rungReset'), E.AWAIT_HEARD_TEXT);
    assert.equal(await h.run('addsound.rungReset'), false);
    (settled(h), await h.run('addsound.rungNotRight'));
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    const mark = h.store.get().settings.testToneFailed;
    assert.ok(mark?.at, 'the durable mark is its own setting');
    assert.equal(mark.rowId, TONE.id);
    assert.equal(mark.why, 'it did not sound right');
    assert.equal(h.A().rungs.toneFailed, true);
    // Start again is refused for good, with a plain reason, and nothing is asked.
    assert.equal(E.RESET_REFUSED_TEXT, 'The test tone did not work on this Orba, so the setup cannot start again. Help says why.');
    assert.equal(h.api.whyNot('addsound.rungReset'), E.RESET_REFUSED_TEXT);
    const n = h.confirms.length;
    assert.equal(await h.run('addsound.rungReset'), false);
    assert.equal(h.confirms.length, n, 'no confirm');
    assert.ok(h.store.get().settings.inAppRungs.steps.r13d.failedAt, 'nothing was cleared');
    assert.equal(stepOf(h, 'r13e').state, 'ready', 'First time 5 is still the way back');
    // Saved checks cleared some other way (an older version's Start again): the mark still holds.
    h.store.set({ settings: { ...h.store.get().settings, inAppRungs: { layout: null, steps: {}, tones: ['TestTone1'] } } });
    await settle();
    assert.equal(stepOf(h, 'r13b').state, 'locked');
    assert.equal(stepOf(h, 'r13b').why, E.TONE_FAILED_LOCK_TEXT);
    assert.equal(h.api.whyNot('addsound.rungInstall'), E.TONE_FAILED_LOCK_TEXT, 'no new test tone is sent');
    assert.equal(stepOf(h, 'r13c').state, 'locked');
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    assert.equal(stepOf(h, 'r13d').why, E.NOT_AGAIN_TEXT);
    assert.equal(stepOf(h, 'r13e').state, 'ready');
    assert.equal(h.A().rungs.unlocked, false);
    assert.match(h.A().rungs.message, /did not work/);
    assert.doesNotMatch(h.A().rungs.message, /Start the setup again/);
    assert.equal(h.api.whyNot('addsound.rungReset'), E.RESET_REFUSED_TEXT);
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.load'), E.TONE_FAILED_STEPS_TEXT, 'user sounds stay locked, and the press says why');
    // A read-only check that finds a file missing never turns 'load failed' into 'incomplete'.
    await h.run('addsound.select', { id: TONE.id });
    assert.equal(h.row(TONE.id).stateKey, 'failed');
    await h.run('addsound.verify');
    assert.equal(box.calls.at(-1)[1], TONE.presetName);
    assert.equal(h.db.get(TONE.id).manifest.lastResult, 'load failed');
    assert.equal(h.row(TONE.id).stateKey, 'failed');
    assert.equal(h.A().job.error.next, 'Nothing was written.');
    assert.equal(h.api.whyNot('addsound.load'), 'TestTone1 did not work on your Orba. Do not load it again.');
    // Help never says to press Start again once the test tone failed, and says there is no way out.
    assert.equal(E.updateHelpText(true), E.TONE_FAILED_HELP);
    assert.doesNotMatch(E.updateHelpText(true), /Start the setup again/);
    assert.match(E.TONE_FAILED_HELP, /no way to undo that, not even after an Orba update/);
    assert.match(E.TONE_FAILED_HELP, /Artiphon Connect and the stock sounds still work from the Sounds screen/);
    assert.match(E.updateHelpText(false), /press Start the setup again/);
    for (const t of [E.RESET_REFUSED_TEXT, E.TONE_FAILED_LOCK_TEXT, E.TONE_FAILED_HELP, E.updateHelpText(false)]) assert.doesNotMatch(t, TECH);
  } finally { h.done(); }
});

test('engine v1 E1-A: with --mock-rungs the failed mark lives in memory with the rest of the first-time checks, never in settings', async () => {
  const box = { calls: [] };
  const t = { fs: { addFile: () => {} }, regs: { bassName: 'Epic' }, ports: { layout: 'single' } };
  const settings = {};
  const h = await harnessFor(box, { flags: { mock: true, mockRungs: true }, settings, device: { t }, transfer: ladderTransfer(box),
    hostExtra: { backup: { latest: async () => ({ id: 'simulated', completedAt: 'x', files: 0, bytes: 0, simulated: true }) } } });
  try {
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    await h.run('addsound.rungInstall');
    await h.run('addsound.rungKnownLoad');
    assert.equal(stepOf(h, 'r13d').state, 'ready', stepOf(h, 'r13d').why);
    await h.run('addsound.rungLoad');
    (settled(h), await h.run('addsound.rungNotRight'));
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    assert.equal(h.A().rungs.toneFailed, true);
    assert.equal(h.api.whyNot('addsound.rungReset'), E.RESET_REFUSED_TEXT);
    assert.equal(settings.saves, undefined, 'never saved');
    assert.equal(h.store.get().settings.testToneFailed, undefined);
  } finally { h.done(); }
});

test('engine v1 E1-B: the app closed while First time 4 loaded the test tone: at the next start it is failed for good, and the stop is worded as a load', async () => {
  const box = { calls: [] };
  const tone = soundRow('TestTone1', { bassBefore: 'INCEPTION', backRef: E.INCEPTION_ID, keptAt: null }, 'c');
  const h = await harnessFor(box, { settings: AT4(), bass: 'INCEPTION', sounds: [tone], marker: { kind: 'load', presetName: TONE.presetName, startedAt: '2026-11-30T10:00:00.000Z' },
    transfer: ladderTransfer(box, { init: latchedInit(LEFTOVER_LOAD, 'load') }) });
  try {
    assert.equal(LEFTOVER_LOAD, 'The app was closed while a sound was being loaded on the Orba.');
    assert.equal(h.A().latch.reason, LEFTOVER_LOAD);
    assert.equal(h.A().latch.rowId, TONE.id);
    assert.equal(h.A().latch.rung, 'r13d');
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    assert.equal(h.api.whyNot('addsound.rungLoad'), E.NOT_AGAIN_TEXT, 'the assign may have gone out: never loaded again');
    assert.equal(h.store.get().settings.testToneFailed.why, 'the app was closed while the test tone was loading');
    assert.ok(h.store.get().settings.inAppRungs.steps.r13d.failedAt);
    assert.equal(h.db.get(TONE.id).manifest.lastResult, 'load failed');
    assert.ok(h.statusLog.some(x => x.level === 'warn' && /closed while the test tone was loading.*Do not load the test tone again\./.test(x.t)));
    // First time 5 after Check the Orba.
    assert.equal(stepOf(h, 'r13e').state, 'locked');
    assert.equal(h.A().recovery.steps.at(-1).text, 'Then press Setup 5 to put INCEPTION back.');
    await h.run('addsound.check');
    assert.equal(h.A().latchStopped, null);
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.rungPutBack', args: {} });
    assert.equal(box.calls.filter(c => c[0] === 'load').length, 0, 'nothing was loaded');
  } finally { h.done(); }
});

test('engine v1 E1-B, G: a user sound whose load the app was closed in is an unclear load at the next start: keep it, or put the old Bass back (app and Connect sounds)', async () => {
  // A sound made here: the way back was written before the load, and the Orba reports the new sound.
  const box = { calls: [] };
  const cut = savedSound({ installedAt: 'x', lastResult: 'on the Orba', bassBefore: 'Old', backRef: OLD.id, keptAt: null });
  const h = box.h = await engineHarness({ bass: 'Bass1', sounds: [cut, OLD], marker: { kind: 'load', presetName: PRESET, startedAt: 'then' },
    transfer: ladderTransfer(box, { init: latchedInit(LEFTOVER_LOAD, 'load') }) });
  try {
    await settle();
    assert.equal(h.A().latch.reason, LEFTOVER_LOAD);
    const ll = h.A().lastLoad;
    assert.equal(ll?.id, ID);
    assert.equal(ll.decision, null);
    assert.equal(ll.unclear, true, 'the app was closed while it loaded');
    assert.equal(ll.bassBefore, 'Old');
    assert.equal(ll.backKind, 'mine');
    assert.equal(h.pending.at(-1)?.id, ID, 'closing asks');
    assert.equal(h.A().recovery.steps.at(-1).text, 'Then put Old back, or keep Bass1.');
    await h.run('addsound.check');
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.putBack', args: {} });
  } finally { h.done(); }
  // A Connect sound (its file name also fits this app's id form): its Connect row is found.
  const box2 = { calls: [] };
  const h2 = box2.h = await engineHarness({ bass: 'Boomy', library: BOOMY_LIB, hostExtra: boomyHost, marker: { kind: 'load', presetName: BOOMY, startedAt: 'then' },
    transfer: ladderTransfer(box2, { init: latchedInit(LEFTOVER_LOAD, 'load') }) });
  try {
    await settle();
    const ll = h2.A().lastLoad;
    assert.equal(ll?.id, `connect:${BOOMY}`);
    assert.equal(ll.decision, null);
    assert.equal(ll.unclear, true);
    assert.equal(h2.A().recovery.steps.at(-1).text, 'Then keep Boomy, or pick another Bass sound on the Sounds screen.');
  } finally { h2.done(); }
});

test('engine v1 E1-C: while First time 4 waits, nothing else on the Orba starts, and "I heard it" needs the Orba to be playing the test tone', async () => {
  const box = { calls: [] };
  const h = await atRung4(box);
  try {
    await h.run('addsound.rungLoad');
    assert.equal(h.A().rungs.awaitingHeard, true);
    await h.run('addsound.select', { id: TONE.id });
    for (const id of ['addsound.verify', 'addsound.send', 'addsound.rungVerify', 'addsound.rungInstall', 'addsound.rungKnownLoad', 'addsound.rungPutBack', 'addsound.rungReset', 'addsound.stockNow']) {
      assert.equal(h.api.whyNot(id), E.AWAIT_HEARD_TEXT, id);
    }
    await h.run('addsound.select', { id: ID });
    for (const id of ['addsound.load', 'addsound.resume', 'addsound.verify']) assert.equal(h.api.whyNot(id), E.AWAIT_HEARD_TEXT, id);
    const n = box.calls.length;
    assert.equal(await h.run('addsound.verify'), false);
    assert.equal(box.calls.length, n, 'nothing was read');
    assert.equal(h.api.whyNot('addsound.rungHeard'), null, 'the Orba plays the test tone');
    // The Orba restarted on its saved Bass (or another Bass was picked): "I heard it" is refused; "It did not sound right" stays.
    setBass(h.store, 'INCEPTION');
    await settle();
    assert.match(h.api.whyNot('addsound.rungHeard'), /^Your Orba is not playing TestTone1 as its Bass sound now\./);
    assert.equal(h.api.whyNot('addsound.rungNotRight'), null);
    assert.equal((settled(h), await h.run('addsound.rungHeard')), false);
    assert.equal(stepOf(h, 'r13d').state, 'running');
    setBass(h.store, 'TestTone1');
    h.store.set({ device: { ...h.store.get().device, mode: 'observe', modeReason: 'Busy.' } });
    await settle();
    assert.equal(h.api.whyNot('addsound.rungHeard'), 'Read-only right now: Busy.');
    h.store.set({ device: { ...h.store.get().device, status: 'searching', mode: 'control', modeReason: '' } });
    await settle();
    assert.equal(h.api.whyNot('addsound.rungHeard'), 'Connect your Orba with USB first.');
    h.store.set({ device: { ...h.store.get().device, status: 'ready' } });
    await settle();
    assert.equal(h.api.whyNot('addsound.rungHeard'), null);
    (settled(h), await h.run('addsound.rungHeard'));
    assert.equal(stepOf(h, 'r13d').state, 'passed');
  } finally { h.done(); }
});

test('engine v1 E1-C: an unplug while First time 4 waits fails it for good even while a check runs (once it ends); a restart that finds another Bass fails it too', async () => {
  const box = { calls: [] };
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TONE.id }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' }, r13d: { loadedAt: 'd' } }, tones: ['TestTone1'] } };
  let duringFailed = null;
  const h = await harnessFor(box, { settings: structuredClone(settings), bass: 'TestTone1', sounds: [TONE], transfer: ladderTransfer(box, {
    init: latchedInit('Checking TestTone1 on the Orba stopped early: the Orba stopped answering.', 'verify'),
    healthCheck: async t => {
      box.h.dev.emit('status', 'searching');   // the Orba went away during the check
      duringFailed = !!box.h.store.get().settings.inAppRungs.steps.r13d.failedAt;
      t.latch = null; t.info = null;
      return { ok: true };
    },
  }) });
  try {
    assert.equal(h.A().rungs.awaitingHeard, true, 'a saved load with no answer yet');
    assert.equal(stepOf(h, 'r13d').state, 'running');
    assert.equal(h.api.whyNot('addsound.rungHeard'), 'An earlier send stopped early. Press Check the Orba first.', 'not while latched');
    assert.equal(h.api.whyNot('addsound.rungNotRight'), null);
    assert.equal(h.api.whyNot('addsound.check'), null, 'Check the Orba stays open: it is how a stop is cleared');
    await h.run('addsound.check');
    await settle();
    assert.equal(duringFailed, false, 'nothing is written while the check runs');
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood', 'failed for good once the check ended');
    assert.match(h.store.get().settings.testToneFailed.why, /disconnected before you said if you heard the test tone/);
    assert.equal(h.db.get(TONE.id).manifest.lastResult, 'load failed');
    assert.notEqual(h.api.whyNot('addsound.rungHeard'), null);
  } finally { h.done(); }
  // The app starts again, the first-time load has no answer, and the Orba reports another Bass: never asked.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: structuredClone(settings), bass: 'INCEPTION', sounds: [TONE], transfer: ladderTransfer(box2) });
  try {
    assert.equal(stepOf(h2, 'r13d').state, 'failedForGood', 'the Orba was not playing the test tone after the restart');
    assert.equal(h2.store.get().settings.testToneFailed.why, 'the Orba was not playing the test tone when the app started again');
    assert.ok(h2.statusLog.some(x => x.level === 'warn' && /not playing the test tone now/.test(x.t)));
    assert.equal(h2.api.whyNot('addsound.rungHeard'), 'Nothing is waiting for an answer.');
  } finally { h2.done(); }
});

test('engine v1 E1-D: an unplug clears the tick, said once; First time 1 stays passed for this app session', async () => {
  const box = { calls: [] };
  const h = await atRung4(box);
  try {
    assert.equal(h.A().checklist.tick.ticked, true);
    h.dev.emit('status', 'searching');
    await settle();
    assert.equal(h.A().checklist.tick.ticked, false);
    assert.equal(h.A().rungs.sessionChecked, true, 'First time 1 is per app session');
    assert.equal(stepOf(h, 'r13a').state, 'passed');
    assert.equal(E.UNPLUG_TICK_TEXT, 'The Orba was unplugged. You are asked about the four things again before the next send or load.');
    assert.deepEqual(h.statusLog.filter(x => x.t === E.UNPLUG_TICK_TEXT).map(x => x.level), ['warn']);
    h.dev.emit('status', 'ready');
    h.dev.emit('status', 'searching');
    h.dev.emit('status', 'ready');
    await settle();
    assert.equal(h.statusLog.filter(x => x.t === E.UNPLUG_TICK_TEXT).length, 1, 'said once');
    assert.equal(h.api.whyNot('addsound.rungLoad'), E.TICK_TEXT);
    await tick(820);   // the tick's own burst guard
    await h.run('addsound.tick');
    assert.equal(h.api.whyNot('addsound.rungLoad'), null);
  } finally { h.done(); }
});

test('engine v1 E1-E: First time 2 passes only with control back; pressed again it is a resume; the rate comes only from a clean new send', async () => {
  const box = { calls: [] };
  let n = 0;
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' } } } };
  const h = await harnessFor(box, { settings, transfer: ladderTransfer(box, { installAndVerify: async (t, sound, o) => {
    box.calls.push(['install', sound.presetName, o.resume]);
    return { ok: true, mode: n++ === 0 ? 'observe' : 'control', rate: { bytes: 2000, ms: 1000 } };
  } }) });
  try {
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    await h.run('addsound.rungInstall');
    const saved = h.store.get().settings.inAppRungs;
    const id = saved.steps.r13b.id;
    assert.equal(saved.steps.r13b.passedAt, undefined, 'not passed: control did not come back');
    assert.equal(stepOf(h, 'r13b').state, 'failed');
    assert.equal(stepOf(h, 'r13b').error, 'The test tone is on your Orba and every file was checked, but control of the Orba did not come back. Close the app and start it again, then press Setup 1, then Setup 2 again.');
    assert.deepEqual(h.A().job.error, { text: E.NO_CONTROL_SEND.text, next: E.NO_CONTROL_SEND.next });
    assert.equal(h.store.get().settings.transferRate, undefined, 'no rate from a run that left the Orba read-only');
    assert.ok(!h.statuses.some(x => /Next: Setup 3/.test(x)), 'no "Next" before the error');
    assert.equal(h.row(id).stateKey, 'onorba');
    assert.equal(h.api.whyNot('addsound.rungInstall'), null, 'pressed again');
    await h.run('addsound.rungInstall');
    assert.deepEqual(box.calls.at(-1), ['install', `${id}.artipreset`, true], 'the same row, resumed');
    assert.equal(stepOf(h, 'r13b').state, 'passed');
    assert.equal(h.store.get().settings.transferRate, undefined, 'a resume never sets the rate');
  } finally { h.done(); }
});

test('engine v1 E1-G: leftover markers of INCEPTION and of Connect sounds name the right row and step', async () => {
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { inAppRungs: { layout: 'single', steps: {} } }, bass: 'INCEPTION', marker: { kind: 'verify', presetName: E.INCEPTION_FILE, startedAt: 'then' },
    transfer: ladderTransfer(box, { init: latchedInit('The app was closed while a sound was being checked on the Orba.', 'verify') }) });
  try {
    assert.equal(h.A().latch.rowId, E.INCEPTION_ID);
    assert.equal(h.A().latch.rung, 'r13a');
    assert.equal(h.A().recovery.steps.at(-1).text, 'Then press Setup 1 again.');
    await h.run('addsound.check');
    assert.deepEqual(h.A().recovery.next, { id: 'addsound.rungVerify', args: {} });
  } finally { h.done(); }
  const box2 = { calls: [] };
  const h2 = box2.h = await engineHarness({ library: BOOMY_LIB, hostExtra: boomyHost, marker: { kind: 'install', presetName: BOOMY, startedAt: 'then' },
    transfer: ladderTransfer(box2, { init: latchedInit('The app was closed or reloaded while a sound was being sent.', 'install') }) });
  try {
    h2.api.ensureConnectScan();
    await settle();
    assert.equal(h2.row(`connect:${BOOMY}`)?.stateKey, 'connect');
    assert.equal(h2.A().recovery.steps.at(-1).text, 'Then press Finish putting Boomy on the Orba.');
    await h2.run('addsound.check');
    assert.deepEqual(h2.A().recovery.next, { id: 'addsound.resume', args: { id: `connect:${BOOMY}` } });
  } finally { h2.done(); }
});

test('engine v1 E1-H: Start again keeps the test tone: First time 2 finishes that same row (a resume) and no name is used up', async () => {
  const box = { calls: [] }, saves = [];
  const settings = { inAppRungs: { ...RUNGS_DONE(), tones: ['TestTone1'] } };
  const h = await harnessFor(box, { settings, layout: 'multi', bass: 'INCEPTION', sounds: [TONE], onSave: o => { saves.push(o.id); }, transfer: ladderTransfer(box) });
  try {
    assert.equal(h.A().rungs.layoutChanged, true);
    assert.equal(await h.run('addsound.rungReset'), true);
    assert.deepEqual(h.store.get().settings.inAppRungs, { layout: null, steps: { r13b: { id: TONE.id } }, tones: ['TestTone1'] });
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    assert.equal(stepOf(h, 'r13b').state, 'ready');
    await h.run('addsound.rungInstall');
    assert.match(bodyText(h.confirms.at(-1)), /Files already on the Orba are checked, not sent again\./);
    assert.deepEqual(box.calls.at(-1), ['install', TONE.presetName, true], 'the same row, resumed');
    assert.deepEqual(saves, [], 'never built again');
    const saved = h.store.get().settings.inAppRungs;
    assert.equal(saved.steps.r13b.id, TONE.id);
    assert.ok(saved.steps.r13b.passedAt);
    assert.deepEqual(saved.tones, ['TestTone1'], 'no name used up');
    assert.equal(stepOf(h, 'r13b').state, 'passed');
  } finally { h.done(); }
});

test('engine v1 E1-H: a test tone name is used up only when its row is really built; after TestTone9 come TestTon10..TestTon99', async () => {
  assert.equal(E.TEST_TONE_NAMES.length, 99);
  assert.deepEqual(E.TEST_TONE_NAMES.slice(7, 11), ['TestTone8', 'TestTone9', 'TestTon10', 'TestTon11']);
  assert.equal(E.TEST_TONE_NAMES.at(-1), 'TestTon99');
  assert.ok(E.TEST_TONE_NAMES.every(x => /^[A-Za-z0-9]{1,9}$/.test(x)), 'a stem has at most 9 letters and digits');
  assert.equal(new Set(E.TEST_TONE_NAMES.map(x => x.toLowerCase())).size, 99);
  // A save that fails uses up no name: the next press builds the same name.
  const box = { calls: [] };
  let fail = true;
  const h = await harnessFor(box, { settings: { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' } } } }, onSave: () => { if (fail) throw new Error('disk full'); }, transfer: ladderTransfer(box) });
  try {
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    await h.run('addsound.rungInstall');
    assert.equal(box.calls.filter(c => c[0] === 'install').length, 0, 'nothing was sent');
    assert.equal(h.store.get().settings.inAppRungs.tones, undefined, 'no name used up');
    fail = false;
    await h.run('addsound.rungInstall');
    assert.match(h.store.get().settings.inAppRungs.steps.r13b.id, /^TestTone1_[0-9a-f]{32}$/, 'the same name again');
    assert.deepEqual(h.store.get().settings.inAppRungs.tones, ['TestTone1']);
  } finally { h.done(); }
  // Nine names used already: TestTon10.
  const box2 = { calls: [] };
  const used = E.TEST_TONE_NAMES.slice(0, 9);
  const h2 = await harnessFor(box2, { settings: { inAppRungs: { layout: 'single', tones: used, steps: { r13a: { passedAt: 'a' } } } }, transfer: ladderTransfer(box2) });
  try {
    await h2.run('addsound.tick');
    await h2.run('addsound.rungVerify');
    await h2.run('addsound.rungInstall');
    const saved = h2.store.get().settings.inAppRungs;
    assert.match(saved.steps.r13b.id, /^TestTon10_[0-9a-f]{32}$/);
    assert.deepEqual(saved.tones, [...used, 'TestTon10']);
    assert.equal(stepOf(h2, 'r13b').state, 'passed');
  } finally { h2.done(); }
});

test('engine v1 E1-H: First time 2 needs space only for bytes not yet counted; First time 4 never needs space (the send and load kinds)', async () => {
  const full = E.preflightItems(state(), { backup: { id: 'b' }, ticked: true, spaceUsed: 200e6 });
  assert.match(full.whyNot('rungSend'), /200 MB/);
  assert.equal(full.whyNot('rungSend', { except: ['space'] }), null);
  assert.equal(full.allOk('rungSend', { except: ['space'] }), true);
  assert.equal(full.whyNot('rungLoad'), null);
  assert.equal(E.countedOnOrba({ source: 'app', stateKey: 'onorba' }), true);
  assert.equal(E.countedOnOrba({ source: 'app', stateKey: 'stopped' }), true);
  assert.equal(E.countedOnOrba({ source: 'app', stateKey: 'pc' }), false);
  assert.equal(E.countedOnOrba({ source: 'connect', stateKey: 'onorba' }), false);
  // 200 MB on the Orba, the test tone among it (after Start again): First time 2 only reads it back.
  const big = soundRow('TestTone1', { totalBytes: 200e6 }, 'c');
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { id: TONE.id } }, tones: ['TestTone1'] } }, sounds: [big], transfer: ladderTransfer(box) });
  try {
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    assert.equal(h.A().checklist.auto.find(i => i.id === 'space').ok, false);
    assert.equal(h.api.whyNot('addsound.rungInstall'), null);
  } finally { h.done(); }
  // ...and First time 4 is a load: the full Orba does not stop it.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: AT4(), bass: 'INCEPTION', sounds: [big], transfer: ladderTransfer(box2) });
  try {
    await h2.run('addsound.tick');
    await h2.run('addsound.rungVerify');
    assert.equal(h2.A().checklist.auto.find(i => i.id === 'space').ok, false);
    assert.equal(h2.api.whyNot('addsound.rungLoad'), null, 'a load adds nothing to the Orba');
  } finally { h2.done(); }
});

test('engine v1 E1-I: without INCEPTION on this PC, First time 3, 4 and 5 are locked, and "Use the stock Bass now" is the way back', async () => {
  const s1 = { checked: true, checkedAt: 'now' };
  const failed = RUNGS_DONE({ r13d: { loadedAt: 'd', failedAt: 'd', heard: false } });
  delete failed.steps.r13e;
  const failedRow = { ...TEST_ON, stateKey: 'failed' };
  const gone = rs({ session: s1, saved: failed, testRow: failedRow, bassName: 'TestTone1', inception: { scanned: true, listed: false } });
  assert.equal(gone.steps[4].state, 'locked');
  assert.equal(gone.steps[4].why, E.NO_INCEPTION_TEXT);
  assert.equal(gone.steps[3].state, 'failedForGood', 'a failed step stays failed');
  assert.equal(rs({ session: s1, saved: failed, testRow: failedRow, bassName: 'TestTone1', inception: { scanned: false } }).steps[4].why, 'Looking for INCEPTION on this PC…');
  const atC = rs({ session: s1, saved: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TEST_ID } } }, testRow: TEST_ON, bassName: 'INCEPTION', inception: { scanned: true, listed: false } });
  assert.equal(atC.steps[2].state, 'locked');
  assert.equal(atC.steps[2].why, E.NO_INCEPTION_TEXT);
  assert.equal(atC.steps[2].preAction, null);
  const atD = rs({ session: s1, saved: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TEST_ID }, r13c: { passedAt: 'c' } } }, testRow: TEST_ON, bassName: 'INCEPTION', inception: { scanned: true, listed: false } });
  assert.equal(states(atD), 'locked passed passed locked locked');
  assert.equal(atD.steps[3].why, E.NO_INCEPTION_TEXT);
  // Waiting does not bring INCEPTION back: no "Try again in a moment." after it.
  assert.deepEqual(E.plainError(Object.assign(new Error(E.NO_INCEPTION_TEXT), { own: true })), { text: E.NO_INCEPTION_TEXT, next: '' });
  // The engine: the test tone is the Bass after a restart, and INCEPTION is not in the Artiphon folder.
  const box = { calls: [] }, loads = [];
  const tone = soundRow('TestTone1', { lastResult: 'load failed', loadedAt: 'x', bassBefore: 'INCEPTION', backRef: E.INCEPTION_ID, keptAt: null }, 'c');
  const h = await harnessFor(box, { settings: { inAppRungs: failed }, bass: 'TestTone1', sounds: [tone], library: { loaded: true, presets: [], songs: [], roots: [] },
    transfer: ladderTransfer(box), actionsExtra: soundLoadFake(loads) });
  try {
    assert.equal(h.A().lastLoad?.decision, 'rung');
    assert.equal(stepOf(h, 'r13e').state, 'locked');
    assert.equal(h.api.whyNot('addsound.rungPutBack'), E.NO_INCEPTION_TEXT);
    assert.equal(h.api.whyNot('addsound.stockNow'), null);
    await h.run('addsound.stockNow');
    assert.equal(h.confirms.at(-1).title, 'Use the stock Bass now?');
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    assert.equal(h.A().lastLoad.decision, 'putBack');
  } finally { h.done(); }
});

// ==== E2: keep, recovery, describe, space (review fixes F, J, K, L, M, N, O, P, T, U) ===============
/** The real Orba with the first-time checks done (First time 1 pressed in this session) and ticked. */
async function unlocked(box, { settings = {}, ...o } = {}) {
  const h = await harnessFor(box, { settings: { inAppRungs: RUNGS_DONE(), ...settings }, transfer: ladderTransfer(box), ...o });
  await h.run('addsound.tick');
  await h.run('addsound.rungVerify');
  await settle();
  assert.equal(h.A().rungs.unlocked, true, h.A().rungs.message);
  return h;
}
const BIG_ID = `Big_${'f'.repeat(32)}`;

test('engine v1 E2-F: the space count keeps what is on the Orba (a ledger by id), and the Recycle Bin never takes it out', async () => {
  // The engine (simulated Orba: the ledger lives in memory): a sound on the Orba goes to the Recycle Bin.
  const h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })] });
  try {
    await settle();
    assert.equal(h.A().checklist.spaceUsed, 9000);
    await h.run('addsound.select', { id: ID });
    assert.equal(await h.run('addsound.trash'), true);
    await settle();
    assert.equal(h.row(ID), undefined, 'gone from My sounds');
    assert.equal(h.A().checklist.spaceUsed, 9000, 'its files are still on the Orba, so its bytes still count');
    assert.equal(bodyText(h.confirms.at(-1)), 'It stays on your Orba, but this app can no longer check or load it. The space it uses on your Orba still counts toward the 200 MB.');
  } finally { h.done(); }
  // Pure: the ledger plus the listed rows not in it, each id once; a Connect sound the app finished counts too.
  const on = { ...ROW(), id: ID, stateKey: 'onorba' };
  const other = `connect:Other_${'a'.repeat(32)}.artipreset`;
  assert.equal(E.spaceUsed([on]), 1_000_000);
  assert.equal(E.spaceUsed([on], { ledger: { [ID]: 1_000_000 } }), 1_000_000, 'a row in the ledger is counted once');
  assert.equal(E.spaceUsed([on, on]), 1_000_000, 'the same id listed twice is counted once');
  assert.equal(E.spaceUsed([on], { ledger: { [ID]: 1_000_000, [BIG_ID]: 2_000_000 } }), 3_000_000, 'a sound moved to the Recycle Bin still counts');
  assert.equal(E.spaceUsed([], { ledger: { [other]: 5e6 } }), 5e6, 'a Connect sound this app finished');
  assert.deepEqual(E.cleanLedger({ '../x': 5, [ID]: -1, [BIG_ID]: 'x', [`connect:${E.INCEPTION_FILE}`]: 7 }), { [`connect:${E.INCEPTION_FILE}`]: 7 });
  assert.equal(E.preflightItems(state(), { ledger: { [BIG_ID]: 150e6 }, ticked: true }).auto.find(i => i.id === 'space').label, 'This app has put 150.0 MB on your Orba (limit 200 MB)');
  assert.equal(E.TRASH_ON_ORBA_TEXT, 'It stays on your Orba, but this app can no longer check or load it. The space it uses on your Orba still counts toward the 200 MB.');
  // A real Orba: the ledger is a setting, written when a sound reaches the Orba (also a stopped one).
  const box = { calls: [] };
  const stopped = soundRow('Half', { installedAt: null, lastResult: 'stopped 3 of 10' }, 'a');
  const r = await harnessFor(box, { settings: {}, sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), stopped], transfer: ladderTransfer(box) });
  try {
    assert.deepEqual(r.store.get().settings.onOrbaBytes, { [ID]: 9000, [stopped.id]: 9000 });
  } finally { r.done(); }
});

test('engine v1 E2-F: Finish sending a sound not counted yet gets the 200 MB test of a send; one counted already is never stopped by the space item', async () => {
  const box = { calls: [] };
  const pc = savedSound();   // On this PC only: not counted
  // 199.985 MB in the ledger + INCEPTION (9000 bytes here) = under 200 MB; this sound's 9000 bytes would pass it.
  const h = await unlocked(box, { settings: { onOrbaBytes: { [BIG_ID]: 199_985_000 } }, sounds: [pc] });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(h.row(ID).stateKey, 'pc');
    assert.equal(h.api.whyNot('addsound.resume'), null, 'under the limit until this sound is added');
    const n = h.confirms.length;
    await h.run('addsound.resume');
    assert.equal(h.confirms.length, n, 'refused before the confirm');
    assert.deepEqual(h.A().job.error, { text: 'This sound would take the app over 200 MB on your Orba (it has put 200.0 MB there). Nothing was sent.', next: 'Make a shorter sound.' });
    assert.equal(box.calls.filter(c => c[0] === 'install').length, 0, 'nothing was sent');
  } finally { h.done(); }
  // 200 MB reached, and the stopped sound is part of it: finishing it adds nothing, so it may go on.
  const box2 = { calls: [] };
  const h2 = await unlocked(box2, { settings: { onOrbaBytes: { [BIG_ID]: 200e6 } }, sounds: [savedSound({ lastResult: 'stopped 3 of 10' })] });
  try {
    await h2.run('addsound.select', { id: ID });
    assert.equal(h2.A().checklist.auto.find(i => i.id === 'space').ok, false);
    assert.equal(h2.api.whyNot('addsound.resume'), null);
    assert.equal(await h2.run('addsound.resume'), true);
    assert.deepEqual(box2.calls.at(-1), ['install', PRESET, true]);
  } finally { h2.done(); }
});

test('engine v1 E2-J: Put back only by evidence: a namesake this app never loaded, or a name that names two sounds, is not the way back', async () => {
  // The Orba's Bass is "Sub1", and My sounds has this app's Sub1, which this app never loaded.
  const sub = soundRow('Sub1', {}, 'b'), deep = soundRow('Deep', {}, 'e');
  const box = { calls: [] }, loads = [];
  const h = box.h = await engineHarness({ bass: 'Sub1', sounds: [sub, deep], transfer: ladderTransfer(box), actionsExtra: soundLoadFake(loads) });
  try {
    await settle();
    await h.run('addsound.select', { id: deep.id });
    await h.run('addsound.load');
    assert.match(bodyText(h.confirms.at(-1)), /To go back, pick any Bass sound on the Sounds screen\./);
    assert.doesNotMatch(bodyText(h.confirms.at(-1)), /from My sounds/);
    assert.equal(h.A().lastLoad.backKind, null);
    assert.equal(h.api.whyNot('addsound.putBack'), 'This app cannot tell which Sub1 was your Bass. Use the stock Bass now.');
    assert.equal(h.api.whyNot('addsound.stockNow'), null, 'the stock Bass is the way back');
    await h.run('addsound.stockNow');
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    assert.ok(!box.calls.some(c => c[1] === sub.presetName), 'the namesake is never loaded');
  } finally { h.done(); }
  // A way back written before (an earlier version, or by name): a sound of this app never loaded here is refused.
  const box2 = { calls: [] };
  const cut = savedSound({ installedAt: 'x', lastResult: 'on the Orba', loadedAt: 'y', bassBefore: 'Sub1', backRef: sub.id, keptAt: null });
  const h2 = box2.h = await engineHarness({ bass: 'Bass1', sounds: [cut, sub], transfer: ladderTransfer(box2) });
  try {
    await settle();
    assert.equal(h2.A().lastLoad?.backKind, 'mine');
    assert.equal(h2.api.whyNot('addsound.putBack'), 'This app cannot tell which Sub1 was your Bass. Use the stock Bass now.');
    assert.equal(await h2.run('addsound.putBack'), false);
    assert.ok(!h2.confirms.some(c => /played it before/.test(bodyText(c))), 'never "Your Orba has played it before"');
    assert.equal(h2.api.whyNot('addsound.stockNow'), null);
  } finally { h2.done(); }
  // The name names two sounds (this app's Orba2Bass and the stock Orba 2 Bass): no way back by name.
  const box3 = { calls: [] };
  const twin = soundRow('Orba2Bass', { loadedAt: '2026-11-28T10:00:00.000Z', keptAt: '2026-11-28T10:01:00.000Z' }, 'c');
  const h3 = box3.h = await engineHarness({ bass: 'Orba 2 Bass', sounds: [twin, deep], transfer: ladderTransfer(box3) });
  try {
    await settle();
    await h3.run('addsound.select', { id: deep.id });
    await h3.run('addsound.load');
    assert.equal(h3.A().lastLoad.backKind, null);
    assert.match(bodyText(h3.confirms.at(-1)), /To go back, pick any Bass sound on the Sounds screen\./);
  } finally { h3.done(); }
  // One sound of that name, loaded here before: the way back, as before.
  const box4 = { calls: [] };
  const h4 = box4.h = await engineHarness({ bass: 'Old', sounds: [OLD, deep], transfer: ladderTransfer(box4) });
  try {
    await settle();
    await h4.run('addsound.select', { id: deep.id });
    await h4.run('addsound.load');
    assert.equal(h4.A().lastLoad.backKind, 'mine');
    assert.equal(h4.api.whyNot('addsound.putBack'), null);
    await h4.run('addsound.putBack');
    assert.match(bodyText(h4.confirms.at(-1)), /^This loads Old again\. Your Orba has played it before\./);
  } finally { h4.done(); }
});

test('engine v1 E2-K: the engine log keeps error codes, never PC paths or audio file names', async () => {
  const leak = "Error invoking remote method 'audio:open': Error: EBUSY: resource busy or locked, open 'C:\\Users\\Anna\\Music\\Private demo for Anna.wav'";
  const reports = [];
  const h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: scripted(), hostExtra: {
    openAudio: async () => { throw new Error(leak); },
    saveReport: async o => { reports.push(o); return { dir: 'x' }; },
  } });
  try {
    await settle();
    h.ctx.host.sounds.update = async () => { throw new Error("ENOENT: no such file or directory, lstat 'C:\\Users\\Anna\\AppData\\Roaming\\orba2-studio\\sounds\\Bass1_x'"); };
    await h.run('addsound.pick');
    assert.equal(h.statuses.at(-1), 'This file could not be opened.');
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');   // its loadedAt cannot be written
    assert.equal(await h.run('addsound.report'), true);
    const log = reports[0].files.find(f => f.name === 'engine-log.txt').text;
    assert.doesNotMatch(log, /Private demo|Anna|C:\\|Users/);
    assert.match(log, /open: EBUSY/);
    assert.match(log, /update Bass1_a{32}: ENOENT/);
  } finally { h.done(); }
  // The rule itself (pure).
  assert.equal(E.logSafe(new Error(leak)), 'EBUSY');
  assert.equal(E.logSafe(Object.assign(new Error('This file could not be opened.'), { code: 'ENOENT' })), 'ENOENT');
  assert.equal(E.logSafe(new Error("Error invoking remote method 'sounds:read': Error: refused: sound.json is not JSON")), 'refused: sound.json is not JSON');
  assert.equal(E.logSafe(new Error('could not read C:\\Users\\Anna\\x')), 'error');
  assert.equal(E.logSafe('plain words'), 'plain words');
});

test('engine v1 E2-L: a Bass change seen while a job runs or a stop is latched is settled afterwards; a name seen before the load result is not', async () => {
  // An unclear put back: the assign went out and the Orba switched to Old, but no clear answer, so it latches.
  const box = { calls: [] };
  const h = box.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box, {
    loadAfterVerify: async (t, sound) => {
      box.calls.push(['load', sound.presetName]);
      t.opts.onAssignSent(sound.presetName);
      setBass(box.h.store, sound.title);
      await tick();
      if (sound.title !== 'Old') return { ok: true, nameMatches: true, assignSent: true, mode: 'control' };
      t.latch = 'Loading Old stopped early: the load got no clear answer.';
      t.info = { kind: 'load', endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false };
      throw Object.assign(new Error('the load could not be confirmed'), { details: { assignSent: true, nameMatches: false } });
    },
  }) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    assert.equal(h.A().lastLoad.decision, null);
    await h.run('addsound.putBack');
    await settle();
    assert.ok(h.A().latchStopped, 'latched');
    assert.equal(h.store.get().device.state.bassName, 'Old');
    assert.equal(h.A().lastLoad.decision, null, 'not settled while latched');
    assert.equal(h.pending.at(-1)?.title, 'Bass1', 'closing still asks while the name cannot be trusted');
    await h.run('addsound.check');
    await settle();
    assert.equal(h.A().latchStopped, null);
    assert.equal(h.A().lastLoad.decision, 'putBack', 'the passing check reads Old: decided');
    assert.equal(h.pending.at(-1), null, 'closing asks nothing');
    assert.equal(h.A().recovery, null);
  } finally { h.done(); }
  // The Bass changes (the Orba's own buttons) while a check of another sound runs: settled once it ends.
  const box2 = { calls: [] };
  const h2 = box2.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box2, {
    verifyOnOrba: async () => { setBass(box2.h.store, 'Epic'); await settle(3); return { ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'control' }; },
  }) });
  try {
    await settle();
    await h2.run('addsound.select', { id: ID });
    await h2.run('addsound.load');
    assert.equal(h2.A().lastLoad.decision, null);
    await h2.run('addsound.select', { id: OLD.id });
    await h2.run('addsound.verify');
    await settle();
    assert.equal(h2.A().lastLoad.decision, 'putBack');
    assert.equal(h2.pending.at(-1), null);
  } finally { h2.done(); }
  // The Orba's new name reaches the store a moment after the load result: the old name seen before is not a change.
  const box3 = { calls: [] };
  const h3 = box3.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box3, {
    loadAfterVerify: async () => ({ ok: true, nameMatches: true, assignSent: true, mode: 'control' }),
  }) });
  try {
    await settle();
    await h3.run('addsound.select', { id: ID });
    await h3.run('addsound.load');
    await settle();
    assert.equal(h3.A().lastLoad.decision, null, 'still undecided');
    setBass(h3.store, 'Bass1');
    await settle();
    assert.equal(h3.A().lastLoad.decision, null);
    assert.equal(h3.pending.at(-1)?.title, 'Bass1');
  } finally { h3.done(); }
});

const BOTH_LIB = { loaded: true, presets: [...INC_LIB.presets, ...BOOMY_LIB.presets], songs: [], roots: [] };
const bothHost = { readLibraryBytes: async (_p, f) => (f === E.INCEPTION_FILE || f === BOOMY ? { bytes: new Uint8Array([60, 63]), root: 'user' } : null), readUserSampleBytes: async () => null };
test('engine v1 E2-M: "Close, and decide next time" holds for a sound made in Artiphon Connect: kept in settings, asked again at the next start', async () => {
  const box = { calls: [] };
  const h = await unlocked(box, { bass: 'Old', sounds: [OLD], library: BOTH_LIB, hostExtra: bothHost });
  const cid = `connect:${BOOMY}`;
  let saved;
  try {
    assert.equal(h.row(cid)?.stateKey, 'connect');
    await h.run('addsound.select', { id: cid });
    await h.run('addsound.load');
    assert.deepEqual(box.calls.at(-1), ['load', BOOMY]);
    assert.equal(h.A().lastLoad.id, cid);
    const rec = h.store.get().settings.addSoundPending;
    assert.deepEqual({ ...rec, at: null }, { id: cid, title: 'Boomy', before: 'Old', backRef: OLD.id, at: null });
    assert.ok(rec.at);
    saved = structuredClone(h.store.get().settings);
  } finally { h.done(); }
  // The next start: the Orba reports Boomy, so Keep or Put back is asked again.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: structuredClone(saved), bass: 'Boomy', sounds: [OLD], library: BOTH_LIB, hostExtra: bothHost, transfer: ladderTransfer(box2) });
  try {
    const ll = h2.A().lastLoad;
    assert.deepEqual({ id: ll?.id, decision: ll?.decision, bassBefore: ll?.bassBefore, backKind: ll?.backKind, backRef: ll?.backRef }, { id: cid, decision: null, bassBefore: 'Old', backKind: 'mine', backRef: OLD.id });
    assert.equal(h2.pending.at(-1)?.id, cid, 'closing asks again');
    assert.equal(h2.api.whyNot('addsound.keep'), null);
    await h2.run('addsound.keep');
    assert.equal(h2.A().lastLoad.decision, 'kept');
    assert.equal(h2.store.get().settings.addSoundPending, null, 'cleared once decided');
  } finally { h2.done(); }
  // Another Bass at the next start: it was decided meanwhile, nothing to ask.
  const box3 = { calls: [] };
  const h3 = await harnessFor(box3, { settings: structuredClone(saved), bass: 'Old', sounds: [OLD], library: BOTH_LIB, hostExtra: bothHost, transfer: ladderTransfer(box3) });
  try {
    assert.equal(h3.A().lastLoad, null);
    assert.equal(h3.store.get().settings.addSoundPending, null);
    assert.equal(h3.pending.length, 0);
  } finally { h3.done(); }
});

test('engine v1 E2-N: the close question\'s record names the way back on screen, and is sent again when it changes', async () => {
  const box = { calls: [] }, loads = [];
  const h = box.h = await engineHarness({ bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], transfer: ladderTransfer(box), actionsExtra: soundLoadFake(loads) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    assert.equal(h.pending.at(-1)?.way, 'putBack');
    assert.equal(h.A().backWay, 'putBack');
    // The battery drops: Put back is refused and the screen shows "Use the stock Bass now".
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 30 } } });
    await settle();
    assert.deepEqual(h.pending.at(-1), { id: ID, title: 'Bass1', before: 'Old', way: 'stock' });
    assert.equal(h.A().backWay, 'stock');
    assert.match(E.describeState({ ...h.store.get(), ui: { view: 'addsound' } }), /Next: press Keep Bass1, or Use the stock Bass now\.$/);
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 80 } } });
    await settle();
    assert.equal(h.pending.at(-1)?.way, 'putBack');
  } finally { h.done(); }
  // The recovery's last step says the same as the screen.
  const ll = { id: ID, title: 'Bass1', bassBefore: 'Old', backKind: 'mine', backRef: OLD.id, decision: null };
  const s = backWay => state({ device: { state: { bassName: 'Bass1' } }, addSound: { stoppedRun: { rowId: ID, kind: 'load' }, lastLoad: ll, backWay } });
  assert.equal(E.recoverySteps(s('putBack'), 1).steps[2].text, 'Then put Old back, or keep Bass1.');
  const stock = E.recoverySteps(s('stock'), 1);
  assert.equal(stock.steps[2].text, 'Then press Use the stock Bass now, or keep Bass1.');
  assert.deepEqual(stock.next, { id: 'addsound.stockNow', args: {} });
  assert.deepEqual(E.BACK_WAYS, ['putBack', 'stock', 'firstTime', 'answerFirst']);
});

test('engine v1 E2-O: a check that leaves the Orba read-only asks for a restart of the app, not another replug or check', async () => {
  const T = 1_000_000;
  const rec = E.recoverySteps(recState({ latch: LATCH(), stoppedRun: { rowId: ID, kind: 'install' }, lastCheck: { at: T + 12000, result: 'noControl' } }), T + 13000);
  assert.deepEqual(rec.steps.map(x => [x.text, x.state]), [[E.RECOVERY_TEXT.wait, 'done'], ['Close the app and start it again, then press Check the Orba.', 'now'], ['Then press Finish sending Bass1.', 'later']]);
  assert.ok(!rec.steps.some(x => x.text === E.RECOVERY_TEXT.unplug), 'no unplug step: a replug does not help');
  assert.equal(E.recoverySteps(recState({ latch: LATCH({ fileMayBeOpen: true }), lastCheck: { result: 'noControl' } }), T + 20000).steps[0].text, E.RECOVERY_TEXT.wait);
  // While a check runs again, it is the step that is now.
  const during = E.recoverySteps(recState({ latch: LATCH(), lastCheck: { result: 'noControl' }, job: { phase: 'checking', kind: 'check' } }), T + 20000);
  assert.equal(during.steps[1].text, E.RECOVERY_TEXT.check);
  // The engine: the check reads everything, but control does not come back; a second check is refused by read-only mode.
  let n = 0;
  const h = await engineHarness({ transfer: scripted({
    init: async t => { t.info = { kind: 'install', endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false }; return t.latch; },
    healthCheck: async () => {
      if (n++ === 0) throw new Error('the Orba answered, but control did not come back (mode observe)');
      throw Object.assign(new Error('refused: Read-only mode: the Orba answered with something unexpected (sound transfer)'), { kind: 'refused' });
    },
  }, { latch: 'Sending Bass1 stopped early: the Orba stopped answering.' }) });
  try {
    await settle();
    await h.run('addsound.check');
    assert.equal(h.A().lastCheck.result, 'noControl');
    assert.deepEqual(h.A().job.error, { text: 'The Orba answered, but control did not come back.', next: E.RESTART_CHECK_TEXT });
    await settle();
    assert.deepEqual(h.A().recovery.steps.find(x => x.state === 'now'), { text: E.RESTART_CHECK_TEXT, state: 'now' });
    await h.run('addsound.check');
    assert.equal(h.A().lastCheck.result, 'noControl', 'still a restart, not the same loop again');
    assert.equal(h.A().job.error.next, E.RESTART_CHECK_TEXT);
  } finally { h.done(); }
});

test('engine v1 E2-P: "Where am I" gives the true next step after a send, a Keep, a stop, and while a load is undecided', () => {
  const here = (a, device = {}) => E.describeState({ ui: { view: 'addsound' }, ...state({ device, addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Kick' }, ...a } }) });
  const kick = (o = {}) => ({ ...ROW({ title: 'Kick' }), id: `Kick_${'a'.repeat(32)}`, ...o });
  // After a send: the sound is on the Orba.
  assert.equal(here({ mySounds: [kick({ stateKey: 'onorba' })], selected: kick().id }), 'Add sound screen. New sound 3 of 3, Use Kick as your Bass. Sound Kick, note A1, 9 sound files. Next: press Use Kick as my Bass.');
  // After Keep (or any decision): it is the Bass.
  const kept = here({ mySounds: [kick({ stateKey: 'bass' })], lastLoad: { title: 'Kick', bassBefore: 'Epic', decision: 'kept' } }, { state: { bassName: 'Kick' } });
  assert.equal(kept, 'Add sound screen. Kick is your Bass sound. Sound Kick, note A1, 9 sound files. Next: press Add another sound.');
  // Undecided: step 5.
  const undecided = here({ mySounds: [kick({ stateKey: 'bass' })], lastLoad: { title: 'Kick', bassBefore: 'Epic', backKind: 'library', decision: null } }, { state: { bassName: 'Kick' } });
  assert.equal(undecided, 'Add sound screen. Kick is your Bass now. Next: press Keep Kick, or Put Epic back.');
  assert.match(E.describeState({ ui: { view: 'addsound' }, device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', decision: null } } }), /^Add sound screen\. Wob is your Bass now\. Next:/);
  // Stopped part way, and saved but not sent: the shown button in My sounds.
  assert.match(here({ mySounds: [kick({ stateKey: 'stopped' })] }), /New sound 2 of 3, Finish sending Kick\..*Next: press Finish sending Kick\.$/);
  assert.match(here({ mySounds: [kick({ stateKey: 'pc' })] }), /New sound 2 of 3, Put Kick on your Orba\..*Next: press Send Kick to the Orba\.$/);
  assert.match(here({ mySounds: [kick({ stateKey: 'partial' })] }), /Next: Type another name\.$/);
  // A new name: as before.
  assert.match(here({ mySounds: [] }), /New sound 2 of 3, Put Kick on your Orba\..*Next: press Put Kick on my Orba\.$/);
  for (const t of [kept, undecided]) assert.doesNotMatch(t, TECH);
});

/** A stopped Finish sending of Bass1, then a passing Check: recovery points to Finish sending Bass1 by id. */
async function stoppedThenChecked(box, sounds, o = {}) {
  let first = true;
  const h = box.h = await engineHarness({ sounds, ...o, transfer: ladderTransfer(box, { installAndVerify: async (t, sound, opts) => {
    box.calls.push(['install', sound.presetName, opts.resume]);
    if (first) {
      first = false;
      t.latch = 'Sending Bass1 stopped early: the Orba stopped answering.';
      t.info = { kind: 'install', endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false };
      throw Object.assign(new Error('WriteFile: no reply'), { kind: 'timeout', details: { wavs: [], preset: null } });
    }
    return { ok: true, mode: 'control' };
  } }) });
  await settle();
  await h.run('addsound.select', { id: ID });
  await h.run('addsound.resume');
  await h.run('addsound.check');
  await settle();
  assert.deepEqual(h.A().recovery.next, { id: 'addsound.resume', args: { id: ID } });
  return h;
}

test('engine v1 E2-T: a stopped sound whose PC copy cannot be read ends its recovery, and the error names the Recycle Bin too', async () => {
  const box = { calls: [] };
  const h = await stoppedThenChecked(box, [savedSound({ lastResult: 'stopped 3 of 10' })]);
  try {
    h.ctx.host.sounds.read = async () => { throw new Error('refused: Bass1_a.artipreset does not match its checksum'); };
    const n = box.calls.length;
    await h.run('addsound.resume', { id: ID });
    await settle();
    assert.equal(box.calls.length, n, 'nothing was sent');
    assert.deepEqual(h.A().job.error, { text: 'The copy of this sound on this PC could not be read. Nothing was sent.', next: E.UNREADABLE_NEXT });
    assert.equal(E.UNREADABLE_NEXT, 'Make the sound again from its sound file, or move this one to the Recycle Bin in My sounds.');
    assert.equal(h.A().stoppedRun, null);
    assert.equal(h.A().recovery, null, 'Send has its place again');
    assert.equal(h.row(ID).stateKey, 'stopped', 'the row itself is unchanged');
  } finally { h.done(); }
});

test('engine v1 E2-U: whyNot takes the button\'s own args: Finish sending <row> says why for that row', async () => {
  const box = { calls: [] };
  const other = soundRow('Other', {}, 'b');   // on the Orba
  const h = await stoppedThenChecked(box, [savedSound({ lastResult: 'stopped 3 of 10' }), other]);
  try {
    await h.run('addsound.select', { id: other.id });
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 40 } } });
    await settle();
    assert.equal(h.api.whyNot('addsound.resume', { id: ID }), 'Charge the Orba to at least 50 % (now 40 %).');
    assert.equal(h.api.whyNot('addsound.resume'), 'Other is on your Orba already. Every file was checked.');
    assert.equal(h.actions.isEnabled('addsound.resume'), false);
  } finally { h.done(); }
});

// ==== redesign step 1: E4 (exports for the view model) and E2 (Use and Check take { id }) ===============
test('engine E4: undecidedNow and draftRow are exported, so the view model reads them and never copies them', () => {
  assert.equal(typeof E.undecidedNow, 'function');
  assert.equal(typeof E.draftRow, 'function');
  const app = { id: 'a', title: 'Bass1', source: 'app' }, con = { id: 'c', title: 'bass 1', source: 'connect' };
  assert.equal(E.draftRow({ mySounds: [con, app] }, 'BASS1'), app, 'a sound of this app first');
  assert.equal(E.draftRow({ mySounds: [con] }, 'Bass1'), con, 'then a Connect sound of that name');
  assert.equal(E.draftRow({ mySounds: [app] }, 'Other'), null);
  assert.equal(E.draftRow({ mySounds: [app] }, ''), null, 'no name, no row');
  assert.equal(E.draftRow(null, 'Bass1'), null);
  const s = (ll, bassName = 'Bass1') => ({ device: { state: { bassName } }, addSound: { lastLoad: ll } });
  assert.equal(E.undecidedNow(s({ title: 'Bass1', decision: null })), true, 'loaded, not decided, and the Orba reports it');
  assert.equal(E.undecidedNow(s({ title: 'Bass1' })), true);
  assert.equal(E.undecidedNow(s({ title: 'Bass1', decision: 'kept' })), false);
  assert.equal(E.undecidedNow(s({ title: 'Bass1', decision: 'putBack' })), false);
  assert.equal(E.undecidedNow(s({ title: 'Bass1', decision: null }, 'Epic')), false, 'the Orba reports another Bass');
  assert.equal(E.undecidedNow(s(null)), false);
  assert.equal(E.undecidedNow({}), false);
});

test('engine E2: Use and Check take the button\'s own row ({ id }); whyNot explains that row, without it the chosen one', async () => {
  const box = { calls: [] };
  const pcOnly = soundRow('Other', { installedAt: null, lastResult: null }, 'b');   // on this PC only
  const third = soundRow('Third', {}, 'f');                                        // on the Orba
  const h = box.h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), pcOnly, third], transfer: ladderTransfer(box) });
  try {
    await settle();
    await h.run('addsound.select', { id: pcOnly.id });
    assert.equal(h.api.whyNot('addsound.load'), 'Put Other on your Orba first.', 'no args: the chosen row');
    assert.equal(h.api.whyNot('addsound.verify'), 'Put Other on your Orba first.');
    assert.equal(h.api.whyNot('addsound.load', { id: ID }), null, 'with { id }: that row');
    assert.equal(h.api.whyNot('addsound.verify', { id: ID }), null);
    assert.equal(h.api.whyNot('addsound.load', { id: pcOnly.id }), 'Put Other on your Orba first.');
    assert.equal(h.api.whyNot('addsound.load', { id: 'Gone_' + '0'.repeat(32) }), 'Pick a sound in My sounds first.', 'an unknown row is never the chosen one');
    assert.equal(h.actions.isEnabled('addsound.load'), false, 'the enabled rule still reads the chosen row (the view selects first)');
    // Another row that can be checked and used is chosen: a press with { id } acts on its own row.
    await h.run('addsound.select', { id: third.id });
    assert.equal(await h.run('addsound.verify', { id: ID }), true);
    assert.equal(h.confirms.at(-1).title, 'Check Bass1 on your Orba?');
    assert.deepEqual(box.calls.at(-1), ['verify', PRESET, 'verify']);
    assert.equal(await h.run('addsound.load', { id: ID }), true);
    assert.deepEqual(box.calls.filter(c => c[0] === 'load'), [['load', PRESET]], 'Bass1 was loaded, not the chosen Third');
    assert.equal(h.store.get().device.state.bassName, 'Bass1');
    assert.equal(h.A().selected, third.id, 'the choice is left as it was');
  } finally { h.done(); }
});

test('engine fix (recheck): an error raised before the confirm is its own sound\'s; SOUND, FINISH and DECIDE show it there only (F6)', async () => {
  // (a) Bass1 is checked and passes, so the last job was Bass1's. Then the copy of another sound cannot be
  // read for Send, Use or Check: the job names that sound, so Bass1's screen shows no error and its own does.
  const box = { calls: [] };
  const other = soundRow('Other', { installedAt: null, lastResult: null }, 'b');   // on this PC only
  const third = soundRow('Third', {}, 'f');                                        // on the Orba
  const h = box.h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), other, third], transfer: ladderTransfer(box) });
  try {
    await settle();
    assert.equal(await h.run('addsound.verify', { id: ID }), true);
    assert.equal(h.A().job.current.id, ID);
    const read = h.ctx.host.sounds.read;
    h.ctx.host.sounds.read = async id => { if (id !== ID) throw new Error('EACCES'); return read(id); };
    const n = box.calls.length, c0 = h.confirms.length;
    const sound = id => V.screenFor(h.store.get(), { place: 'sound' }, { whyNot: (x, a) => h.api.whyNot(x, a), selectedRow: () => h.row(id), now: Date.now() });
    for (const [act, row, kind, text] of [
      ['addsound.resume', other, 'install', 'The copy of this sound on this PC could not be read. Nothing was sent.'],
      ['addsound.load', third, 'load', 'The copy of this sound on this PC could not be read. Nothing was loaded.'],
      ['addsound.verify', third, 'verify', 'The copy of this sound on this PC could not be read. Nothing was checked.'],
    ]) {
      await h.run('addsound.select', { id: row.id });   // as the view does before a press with { id }
      await h.run(act, { id: row.id });
      await settle();
      assert.equal(box.calls.length, n, `${act}: nothing reached the Orba`);
      assert.equal(h.confirms.length, c0, `${act}: no window opened`);
      assert.equal(h.A().job.error?.text, text, act);
      assert.deepEqual([h.A().job.kind, h.A().job.current], [kind, { id: row.id, title: row.manifest.title }], act);
      const mine = sound(row.id);
      assert.equal(mine.key, 'sound', act);
      assert.equal(mine.resultCls, 'bad', act);
      assert.ok(mine.result.startsWith(text), `${act}: ${mine.result}`);
      const bass1 = sound(ID);
      assert.doesNotMatch(bass1.result, /could not be read/, `${act}: never under Bass1`);
      assert.notEqual(bass1.resultCls, 'bad', act);
    }
  } finally { h.done(); }

  // (b) The app was closed before the user decided (the job is idle, no sound), and Put Old back cannot
  // read Old's copy: DECIDE shows that error, not "The app was closed before you decided.". The same after a
  // Check the Orba job ran since the load.
  const box2 = { calls: [] };
  const h2 = box2.h = await engineHarness({ bass: 'Bass1', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba', loadedAt: 'y', bassBefore: 'Old', backRef: OLD.id, keptAt: null }), OLD], transfer: ladderTransfer(box2) });
  try {
    await settle();
    assert.equal(h2.A().lastLoad.restored, true);
    assert.equal(h2.A().job.kind, null, 'no job since the start');
    const read = h2.ctx.host.sounds.read;
    h2.ctx.host.sounds.read = async id => { if (id === OLD.id) throw new Error('EACCES'); return read(id); };
    const decide = () => V.screenFor(h2.store.get(), { place: 'flow' }, { whyNot: (x, a) => h2.api.whyNot(x, a), now: Date.now() });
    assert.equal(decide().result, 'The app was closed before you decided.');
    const want = 'The copy of Old on this PC could not be read. Nothing was loaded. Use the stock Bass instead.';
    for (const before of [null, 'check']) {
      if (before) h2.store.set({ addSound: { ...h2.A(), job: { phase: 'idle', kind: before, rung: null, progress: null, current: null, stopRequested: false, error: null } } });
      const c0 = h2.confirms.length;
      await h2.run('addsound.putBack');
      await settle();
      assert.equal(h2.confirms.length, c0, 'no window opened');
      assert.ok(!box2.calls.some(c => c[0] === 'load'), 'nothing loaded');
      assert.deepEqual([h2.A().job.kind, h2.A().job.current?.id], ['load', OLD.id], `after ${before || 'the start'}`);
      const sc = decide();
      assert.equal(sc.id, 'decide');
      assert.equal(sc.result, want, `after ${before || 'the start'}`);
      assert.equal(sc.resultCls, 'bad');
    }
  } finally { h2.done(); }
});

// ==== redesign step 2: E1 (say-hook), E5 (Check again), E6 (Look again) ==============================
test('engine E1: setWhere hands addsound.say the view\'s own line while Add sound is the screen; an open confirm still comes first; off() ends it', async () => {
  const h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: scripted() });
  try {
    await settle();
    const say = () => h.actions.get('addsound.say').run();   // straight to the run: past the key's burst guard
    const last = () => h.statusLog.at(-1);
    const LINE = 'Setup 2 of 5. Send a test tone. Press Enter for Setup 2: Send a test tone.';
    assert.equal(typeof h.api.setWhere, 'function');
    let asked = 0;
    const off = h.api.setWhere(() => { asked++; return LINE; });
    assert.equal(typeof off, 'function');
    // Another screen: the engine's own words; the view's line is not even asked for.
    h.store.set({ ui: { view: 'sounds' } });
    await settle();
    await h.run('addsound.say');
    assert.deepEqual(last(), { t: 'Sounds screen.', level: 'info', opts: { speak: 'now' } });
    assert.equal(asked, 0);
    // Add sound is the screen: the view's line, spoken now.
    h.store.set({ ui: { view: 'addsound' } });
    await settle();
    say();
    assert.deepEqual(last(), { t: LINE, level: 'info', opts: { speak: 'now' } });
    assert.equal(asked, 1);
    // A confirm is open: the confirm is said again, never the screen under it.
    h.ctx.ui.confirmOpen = () => ({ title: 'Send a test tone?', text: 'Send a test tone? Nothing is loaded.' });
    say();
    assert.deepEqual(last(), { t: 'Send a test tone? Nothing is loaded.', level: 'info', opts: { speak: 'now' } });
    assert.equal(asked, 1);
    delete h.ctx.ui.confirmOpen;
    // A line that fails or is empty: the engine's own words, never silence.
    const offBad = h.api.setWhere(() => { throw new Error('boom'); });
    say();
    assert.equal(last().t, E.describeState(h.store.get()));
    assert.ok(h.logs.includes('where: boom'));
    h.api.setWhere(() => '  ');
    say();
    assert.equal(last().t, E.describeState(h.store.get()));
    // off() of an earlier mount never removes the line of a newer one; its own off() does.
    const offNew = h.api.setWhere(() => LINE);
    off(); offBad();
    say();
    assert.equal(last().t, LINE);
    offNew();
    say();
    assert.equal(last().t, E.describeState(h.store.get()));
    assert.match(last().t, /^Add sound screen\./);
    h.store.set({ ui: { view: 'sounds' } });   // ends the 10 s Connect refresh
    await settle();
  } finally { h.done(); }
});

test('engine E5: recheckConnect asks at once whether Artiphon Connect is open, and the checklist and the blockers follow ("Check again")', async () => {
  let open = 'Artiphon Connect is running.', asked = 0;
  const h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: scripted(), connect: () => { asked++; return open; } });
  try {
    await settle();
    const item = () => h.A().checklist.auto.find(x => x.id === 'connect');
    const before = asked;
    assert.equal(item().detail, 'Checked before each send.', 'Add sound is not the screen: no refresh has asked yet');
    assert.equal(h.api.whyNot('addsound.verify', { id: ID }), null);
    assert.equal(typeof h.api.recheckConnect, 'function');
    await h.api.recheckConnect();
    assert.equal(asked, before + 1, 'one press, one question; no wait for the 10 s refresh');
    await settle();
    assert.deepEqual([item().ok, item().detail, item().why], [false, 'Open. Close it first.', 'Artiphon Connect is open. Close it first.']);
    assert.equal(h.api.whyNot('addsound.verify', { id: ID }), 'Artiphon Connect is open. Close it first.');
    // Closed now: Check again clears it at once.
    open = null;
    await h.api.recheckConnect();
    assert.equal(asked, before + 2);
    await settle();
    assert.deepEqual([item().ok, item().detail], [true, 'Closed.']);
    assert.equal(h.api.whyNot('addsound.verify', { id: ID }), null);
    assert.ok(!h.statuses.some(t => /Artiphon Connect is open/.test(t)), 'off screen the refresh never writes the status line');
  } finally { h.done(); }
});

test('engine E6: rescanLibrary reads the Artiphon library again, then the Connect sounds in it ("Look again"); ensureConnectScan alone does not', async () => {
  const box = { calls: [] };
  let disk = { presets: [], songs: [], roots: [] }, scans = 0;
  const h = await harnessFor(box, { library: { loaded: true, presets: [], songs: [], roots: [] }, transfer: ladderTransfer(box),
    hostExtra: { scanLibrary: async () => { scans++; return structuredClone(disk); } } });
  try {
    assert.equal(stepOf(h, 'r13a').why, E.NO_INCEPTION_TEXT);
    // INCEPTION is put in the Artiphon folder while the app runs.
    disk = { presets: structuredClone(INC_LIB.presets), songs: [], roots: [] };
    h.api.ensureConnectScan();
    await settle();
    assert.equal(stepOf(h, 'r13a').why, E.NO_INCEPTION_TEXT, 'the library read at start is the one scanned again');
    assert.equal(scans, 0);
    assert.equal(typeof h.api.rescanLibrary, 'function');
    assert.equal(await h.api.rescanLibrary(), true);
    assert.equal(scans, 1);
    assert.equal(h.store.get().library.loaded, true, 'stored as app.js stores it at start');
    assert.deepEqual(h.store.get().library.presets, INC_LIB.presets);
    assert.ok(h.A().mySounds.some(r => r.id === E.INCEPTION_ID && r.source === 'connect'), 'the Connect sounds were read before it returned');
    await settle();
    assert.equal(stepOf(h, 'r13a').state, 'ready', stepOf(h, 'r13a').why);
    assert.equal(box.calls.length, 0, 'nothing went to the Orba');
  } finally { h.done(); }
  // A window without the library reader, or a read that fails: false, and the library is left as it was.
  const none = await engineHarness({ transfer: scripted() });
  try { assert.equal(await none.api.rescanLibrary(), false); } finally { none.done(); }
  const bad = await engineHarness({ transfer: scripted(), library: INC_LIB, hostExtra: { scanLibrary: async () => { throw new Error('EACCES'); } } });
  try {
    assert.equal(await bad.api.rescanLibrary(), false);
    assert.equal(bad.store.get().library, INC_LIB);
    assert.ok(bad.logs.some(l => /^library rescan: /.test(l)));
  } finally { bad.done(); }
});

// ==== v1 fixes, group V: the view and the shared UI ===================================================
// The view's own rules (which screen, which press, Esc, focus) are model tests now: addsound-model.test.mjs.
const AWAIT_SAVED = (d = { loadedAt: 'd' }) => ({ layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TEST_ID }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' }, r13d: d } });
const TONE_ROW = { id: TEST_ID, title: 'TestTone1', stateKey: 'bass' };

test('view v1 fix A-ui: "Start the first-time checks again" is never in First time\'s answer slots; it has its own place under Help', () => {
  const ids = fb => [fb.main?.id, fb.left?.id, fb.right?.id];
  const session = { checked: true, checkedAt: 'now' };
  // First time 4 waits for its answer: Heard and Not right, side by side.
  const waiting = rs({ session, saved: AWAIT_SAVED(), bassName: 'TestTone1', testRow: TONE_ROW });
  assert.equal(waiting.awaitingHeard, true);
  let fb = V.firstButtons(waiting, { stockNow: false, decision: 'rung' });
  assert.deepEqual(ids(fb), ['addsound.rungLoad', 'addsound.rungHeard', 'addsound.rungNotRight']);
  assert.equal(fb.left.label, E.HEARD_TITLE);
  assert.equal(fb.right.label, E.NOT_RIGHT_TITLE);
  // It did not sound right: failed for good. The right slot is empty (its space kept), never Start again.
  const failed = rs({ session, saved: AWAIT_SAVED({ loadedAt: 'd', failedAt: 'e' }), bassName: 'TestTone1', testRow: { ...TONE_ROW, stateKey: 'failed' }, toneFailed: { at: 'e', rowId: TEST_ID, why: 'x' } });
  fb = V.firstButtons(failed, { stockNow: false, decision: 'rung' });
  assert.deepEqual(ids(fb), ['addsound.rungPutBack', undefined, undefined]);
  // First time 5 cannot run (the battery): the stock Bass in the left slot; the right one stays empty.
  fb = V.firstButtons(failed, { stockNow: true, decision: 'rung' });
  assert.deepEqual(ids(fb), ['addsound.rungPutBack', 'addsound.stockNow', undefined]);
  // Every other state: Start again is never one of the three.
  const all = [rs(), rs({ session }), waiting, failed, rs({ session, saved: AWAIT_SAVED({ loadedAt: 'd', passedAt: 'e', heard: true }), bassName: 'TestTone1', testRow: TONE_ROW }),
    rs({ inception: { scanned: true, listed: false } }), rs({ saved: { layout: 'multi', steps: AWAIT_SAVED({ passedAt: 'e' }).steps } }), E.rungSteps({ required: false })];
  for (const r of all) for (const o of [{}, { stockNow: true, decision: 'rung' }]) assert.ok(!ids(V.firstButtons(r, o)).includes('addsound.rungReset'), JSON.stringify(r.steps.map(x => x.state)));
  // Where Start again is on the screen (Help's extras, LAYOUT, MISMATCH) is tested in addsound-model.test.mjs.
  assert.match(E.updateHelpText(false), /press Start the setup again, the button under this text\./);
  assert.match(E.rungSteps({ required: true, saved: { layout: 'multi', steps: {} }, layout: 'single', inception: { scanned: true, listed: true } }).message, /Press Start the setup again\./);
});

test('view v1: First time words: "Cannot run" for a lock no step opens; step 5 says the way back on screen after the test tone loads', () => {
  const session = { checked: true, checkedAt: 'now' };
  const marked = rs({ session, toneFailed: { at: 'x', rowId: TEST_ID, why: 'x' } });
  assert.equal(marked.steps[1].why, E.TONE_FAILED_LOCK_TEXT);
  assert.equal(V.rungWord(marked.steps[1]), 'Cannot run');
  assert.equal(V.rungWord(marked.steps[3]), 'Did not work');
  const noInc = rs({ inception: { scanned: true, listed: false } });
  assert.equal(V.rungWord(noInc.steps[0]), 'Cannot run');
  // Without INCEPTION on this PC, First time 3 to 5 are locked for good too (E1-I).
  const noIncLater = rs({ session, saved: AWAIT_SAVED({ failedAt: 'e' }), inception: { scanned: true, listed: false }, bassName: 'TestTone1', testRow: TONE_ROW });
  assert.equal(noIncLater.steps[4].why, E.NO_INCEPTION_TEXT);
  assert.equal(V.rungWord(noIncLater.steps[4]), 'Cannot run');
  assert.equal(V.rungWord(rs({ inception: { scanned: false } }).steps[0]), 'Not yet', 'still looking');
  assert.equal(V.rungWord(rs({ session }).steps[2]), 'Not yet');
  assert.equal(V.rungWord(rs().steps[0], false), 'Not needed');
  // The old panel helpers (rungLoadText, firstText) are gone; the live one-step screens say these now.
  assert.ok(!('rungLoadText' in V) && !('firstText' in V));
  const liveEnv = { whyNot: () => null, isEnabled: () => false, selectedRow: () => null, claimed: () => null, takenBy: () => null, rangeText: '', flags: {}, now: Date.now() + 60_000 };
  // While Setup 4 asks: the question screen, in Setup words (never "First time").
  const waiting = rs({ session, saved: AWAIT_SAVED(), bassName: 'TestTone1', testRow: TONE_ROW });
  const ask = V.screenFor(state({ device: { state: { bassName: 'TestTone1' } }, addSound: { rungs: waiting } }), { place: 'flow' }, liveEnv);
  assert.equal(ask.id, 'answer');
  assert.equal(ask.title, 'Did you hear the test tone?');
  assert.match(ask.text, /^Play a few notes with the Bass part now\./);
  // The first step: the setup's own intro, said once.
  const first = V.screenFor(state({ addSound: { rungs: rs() } }), { place: 'flow' }, liveEnv);
  assert.equal(first.key, 's1');
  for (const sc of [ask, first]) for (const t of [sc.title, sc.text, sc.result]) { assert.doesNotMatch(t, TECH); assert.doesNotMatch(t, /First time \d/); }
  // Once the test tone failed, steps 4 and 5 never send the user to checks that cannot pass.
  assert.equal(V.TONE_FAILED_STEPS_TEXT, 'The test tone did not work on this Orba, so your own sounds are not sent or loaded. Help says why.');
  // A refused send shows the engine's own reason: tested on screenFor in addsound-model.test.mjs.
});

test('view v1 fix T-view: once the stop\'s latch is clear, Send\'s place sends again and Finish sending <row> is in step 4\'s side slot', () => {
  // Latched: Check the Orba in Send's place; the side slot is empty.
  const latched = { steps: [], next: { id: 'addsound.check', args: {} } };
  assert.deepEqual(V.step4Next(latched), { id: 'addsound.check', args: {} });
  assert.equal(V.step4Side(latched), null);
  // Latch clear, the row unfinished: Send's place is Send again (step4Next null), the side slot finishes the row by id.
  const clear = { steps: [], next: { id: 'addsound.resume', args: { id: ID } } };
  assert.equal(V.step4Next(clear), null);
  assert.deepEqual(V.step4Side(clear), { id: 'addsound.resume', args: { id: ID } });
  assert.equal(V.step4NextLabel(V.step4Side(clear), [{ id: ID, title: 'Bass1', source: 'app' }]), 'Finish sending Bass1…');
  assert.equal(V.step4NextLabel(V.step4Side({ next: { id: 'addsound.resume', args: { id: 'connect:x' } } }), [{ id: 'connect:x', title: 'Boomy', source: 'connect' }]), 'Finish putting Boomy on the Orba…');
  assert.equal(V.step4Side({ next: { id: 'addsound.resume', args: {} } }), null, 'only a press for a named row');
  // A first-time step keeps Send's place; a load's way back (step 5's) is in neither.
  assert.deepEqual(V.step4Next({ next: { id: 'addsound.rungInstall', args: {} } }), { id: 'addsound.rungInstall', args: {} });
  assert.equal(V.step4Side({ next: { id: 'addsound.rungInstall', args: {} } }), null);
  for (const id of ['addsound.putBack', 'addsound.keep', 'addsound.stockNow']) {
    assert.equal(V.step4Next({ next: { id, args: {} } }), null, id);
    assert.equal(V.step4Side({ next: { id, args: {} } }), null, id);
  }
  // FINISH on screen and one Finish press per row: tested on screenFor in addsound-model.test.mjs.
});

test('engine v1 fix T-view: after a stop and a passing Check, Send is available for a new sound while Finish sending <row> waits beside it', async () => {
  const box = { calls: [] };
  const h = await stoppedThenChecked(box, [savedSound({ lastResult: 'stopped 3 of 10' })]);
  try {
    const rec = h.A().recovery;
    assert.equal(V.step4Next(rec), null, 'Send\'s place runs addsound.send');
    assert.deepEqual(V.step4Side(rec), { id: 'addsound.resume', args: { id: ID } });
    // The side slot's own reason is its row's (U), whatever row is chosen in My sounds.
    assert.equal(h.api.whyNot('addsound.resume', V.step4Side(rec).args), null);
  } finally { h.done(); }
});

test('view v1 fix R: "Go back to the app" focuses the way back the close question named; Add sound is not shown again when it is the screen', async () => {
  // The pure rule and the reminder.
  assert.equal(E.focusTargetFor('answerFirst'), 'addsound.rungHeard');
  assert.equal(E.focusTargetFor('firstTime'), 'addsound.rungPutBack');
  assert.equal(E.focusTargetFor('stock'), 'addsound.stockNow');
  assert.equal(E.focusTargetFor('putBack'), 'addsound.putBack');
  assert.equal(E.focusTargetFor(null, { decision: 'rung' }), 'addsound.rungPutBack');
  assert.equal(E.focusTargetFor(null, null), 'addsound.putBack');
  const tone = { title: 'TestTone1', bassBefore: 'INCEPTION', decision: 'rung' }, kick = { title: 'Kick', bassBefore: 'Old', decision: null };
  assert.equal(E.remindText(tone, 'answerFirst'), 'TestTone1 is still your Bass sound. Play a few notes, then say if you heard the test tone (Setup 4).');
  assert.equal(E.remindText(tone, 'firstTime'), 'TestTone1 is still your Bass sound. Press Setup 5 to put INCEPTION back.');
  assert.match(E.remindText(tone, 'stock'), /Setup 5 cannot run now\. Press Use the stock Bass now\.$/);
  assert.equal(E.remindText(kick, 'putBack'), 'Kick is still your Bass sound. Keep it, or put Old back.');
  assert.equal(E.remindText(kick, 'stock'), 'Kick is still your Bass sound. Keep it, or press Use the stock Bass now.');
  // On a real Orba, through the ladder.
  let cb = null;
  const shown = [];
  const box = { calls: [] };
  const h = await atRung4(box, {}, { hostExtra: { onShowPutBack: f => { cb = f; return () => {}; } } });
  try {
    h.ctx.showView = id => shown.push(id);
    await h.run('addsound.rungLoad');
    assert.equal(h.A().rungs.awaitingHeard, true);
    assert.equal(h.A().backWay, 'answerFirst');
    cb();
    assert.equal(h.api.takeFocusTarget(), 'addsound.rungHeard', 'First time 4 waits for its answer: Heard, not a locked First time 5');
    assert.deepEqual(shown, ['addsound']);
    (settled(h), await h.run('addsound.rungHeard'));
    await settle();
    assert.equal(stepOf(h, 'r13e').state, 'ready');
    // Add sound is the screen already: it is not mounted again (that would drop the focus).
    h.store.set({ ui: { ...(h.store.get().ui || {}), view: 'addsound' } });
    cb();
    assert.equal(h.api.takeFocusTarget(), 'addsound.rungPutBack');
    assert.deepEqual(shown, ['addsound'], 'not shown again');
    // First time 5 cannot run (the battery): the stock Bass, which the screen shows in its place.
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 40 } } });
    await settle();
    assert.equal(h.A().backWay, 'stock');
    cb();
    assert.equal(h.api.takeFocusTarget(), 'addsound.stockNow');
    // Which spot "Go back to the app" focuses (goBack / goBackSpot) is tested in addsound-model.test.mjs.
  } finally { h.done(); }
});

// ---- the final fix pass: the skeptics' open items --------------------------------------------------
test('engine v1 final A: once the test tone failed, a refused send, load or Finish sending says so, not "do the first-time checks first"', async () => {
  const on = ROW();
  const stopped = ROW({ lastResult: 'stopped 3 of 10', installedAt: null });
  const pfOk = E.preflightItems(state(), { backup: { id: 'b' }, ticked: true });
  const failed = env({ firstTimeLocked: E.TONE_FAILED_STEPS_TEXT, preflight: pfOk });
  assert.equal(E.sendBlocker(state(), failed), E.TONE_FAILED_STEPS_TEXT);
  assert.equal(E.loadBlocker(state(), failed, on), E.TONE_FAILED_STEPS_TEXT);
  assert.equal(E.resumeBlocker(state(), failed, stopped), E.TONE_FAILED_STEPS_TEXT);
  assert.equal(E.sendBlocker(state(), env({ firstTimeLocked: true, preflight: pfOk })), E.LOCKED_TEXT, 'the checks still to do: as before');
  assert.equal(E.TONE_FAILED_STEPS_TEXT, 'The test tone did not work on this Orba, so your own sounds are not sent or loaded. Help says why.');
  assert.equal(V.TONE_FAILED_STEPS_TEXT, E.TONE_FAILED_STEPS_TEXT, 'steps 4 and 5 show the engine\'s own reason');
  assert.doesNotMatch(E.TONE_FAILED_STEPS_TEXT, TECH);
  // The engine: before the answer it is "do the checks first"; after "It did not sound right" a press says the truth.
  const box = { calls: [] };
  const h = await atRung4(box);
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.load'), E.LOCKED_TEXT);
    await h.run('addsound.rungLoad');
    (settled(h), await h.run('addsound.rungNotRight'));
    await settle();
    assert.equal(h.A().rungs.toneFailed, true);
    await h.run('addsound.select', { id: ID });
    // What a press on the refused button says (the view speaks whyNot for an aria-disabled press).
    assert.equal(h.api.whyNot('addsound.load'), E.TONE_FAILED_STEPS_TEXT);
    assert.equal(h.actions.isEnabled('addsound.load'), false);
  } finally { h.done(); }
});

test('engine v1 final A-ui: "Where am I" sends a changed Orba to Help\'s Start again, not to First time', () => {
  const session = { checked: true, checkedAt: 'now' };
  const where = rungs => E.describeState({ ui: { view: 'addsound' }, addSound: { draft: { phase: 'empty' }, rungs } });
  // Every step passed in this session, then the port layout changed (an Orba update).
  const changed = rs({ session, saved: RUNGS_DONE(), layout: 'multi', testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.equal(changed.layoutChanged, true);
  assert.equal(changed.unlocked, false);
  assert.equal(where(changed), 'Add sound screen. New sound 1 of 3, Choose a sound. No file is chosen. Next: press Start the setup again.');
  // After a restart of the app (First time 1 is ready again): Start again is still the way on.
  const restarted = rs({ saved: RUNGS_DONE(), layout: 'multi', testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.equal(restarted.steps[0].state, 'ready');
  assert.match(where(restarted), /Next: press Start the setup again\.$/, 'the LAYOUT screen has that button itself');
  // Start again cannot help once the test tone failed: never sent there.
  const failed = rs({ session, saved: RUNGS_DONE({ r13d: { loadedAt: 'd', failedAt: 'e' } }), layout: 'multi', testRow: TEST_ON, bassName: 'INCEPTION', toneFailed: { at: 'e', rowId: TEST_ID, why: 'x' } });
  assert.doesNotMatch(where(failed), /Start the setup again/);
  // The layout as saved: First time as before.
  assert.match(where(rs({ session })), /Next: press Setup 2: Send a test tone\.$/);
});

test('engine v1 final E: a first-time step that ends without control back says the way that works: restart the app', async () => {
  assert.equal(E.NO_CONTROL_SEND.next, 'Close the app and start it again, then press Setup 1, then Setup 2 again.');
  assert.doesNotMatch(E.NO_CONTROL_SEND.next, /Check the Orba/);
  // First time 3: the load answered, but the release left the Orba read-only.
  const box = { calls: [] };
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TONE.id } } } };
  const h = await harnessFor(box, { settings, sounds: [TONE], transfer: ladderTransfer(box, {
    loadAfterVerify: async (t, sound) => { box.calls.push(['load', sound.presetName]); t.opts.onAssignSent(sound.presetName); setBass(box.h.store, sound.title); return { ok: true, bassBefore: 'Epic', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'observe' }; },
  }) });
  try {
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    await settle();
    assert.equal(stepOf(h, 'r13c').state, 'ready', stepOf(h, 'r13c').why);
    await h.run('addsound.rungKnownLoad');
    await settle();
    assert.deepEqual(box.calls.at(-1), ['load', E.INCEPTION_FILE]);
    assert.equal(h.A().job.error.next, 'Close the app and start it again, then press Setup 1, then Setup 3 again.');
    assert.equal(stepOf(h, 'r13c').error, 'It loaded, but control of the Orba did not come back. Close the app and start it again, then press Setup 1, then Setup 3 again.');
  } finally { h.done(); }
});

test('engine v1 final O: a check of a sound that leaves the Orba read-only (nothing latched) says to restart the app, and every refused press says so until control is back', async () => {
  const ANOMALY = 'The Orba answered Active part with an unexpected reply. Control is paused to be safe.';
  const RO = `Read-only right now: ${ANOMALY.replace(/\.$/, '')}.`;
  assert.deepEqual(E.noControlVerify(null), { text: 'The Orba answered, but control did not come back.', next: E.RESTART_TEXT });
  assert.equal(E.RESTART_TEXT, 'Close the app and start it again.');
  assert.equal(E.noControlVerify('r13a').next, 'Close the app and start it again, then press Setup 1 again.');
  assert.equal(E.noControlVerify('r13e').next, 'Close the app and start it again, then press Setup 5 again.');
  // Pure: the read-only reason names the restart only when the engine says it is that mode.
  const ro = state({ device: { mode: 'observe', modeReason: ANOMALY } });
  assert.equal(E.devicePreflight(ro, env({ restartForControl: true })), `${RO} ${E.RESTART_TEXT}`);
  assert.equal(E.wayBackPreflight(ro, env({ restartForControl: true })), `${RO} ${E.RESTART_TEXT}`);
  assert.equal(E.devicePreflight(ro, env()), RO);
  // The engine: "Check Bass1 on the Orba" reads every file; the hold's release leaves the Orba read-only.
  const box = { calls: [] };
  const h = box.h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: ladderTransfer(box, {
    verifyOnOrba: async (t, sound) => {
      box.calls.push(['verify', sound.presetName]);
      box.h.store.set({ device: { ...box.h.store.get().device, mode: 'observe', modeReason: ANOMALY } });
      return { ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'observe' };
    },
  }) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.verify');
    await settle();
    assert.deepEqual(box.calls.at(-1), ['verify', PRESET]);
    assert.deepEqual(h.A().job.error, { text: 'The Orba answered, but control did not come back.', next: E.RESTART_TEXT });
    assert.doesNotMatch(h.A().job.error.next, /Unplug|Check the Orba/, 'neither a replug nor Check the Orba helps');
    assert.equal(h.api.whyNot('addsound.check'), 'Nothing to check: no send has stopped early.');
    // Every refused press says the way that works, also after the result is gone from step 4.
    assert.equal(h.api.whyNot('addsound.load'), `${RO} ${E.RESTART_TEXT}`);
    assert.equal(h.api.whyNot('addsound.verify'), `${RO} ${E.RESTART_TEXT}`);
    // Another read-only reason is not this one: no restart is named.
    h.store.set({ device: { ...h.store.get().device, mode: 'observe', modeReason: 'Waiting for a stable reading.' } });
    await settle();
    assert.equal(h.api.whyNot('addsound.load'), 'Read-only right now: Waiting for a stable reading.');
    // Control back: the note is gone for good.
    h.store.set({ device: { ...h.store.get().device, mode: 'control', modeReason: '' } });
    await settle();
    assert.equal(h.api.whyNot('addsound.load'), null);
    h.store.set({ device: { ...h.store.get().device, mode: 'observe', modeReason: ANOMALY } });
    await settle();
    assert.equal(h.api.whyNot('addsound.load'), RO);
  } finally { h.done(); }
  // First time 1 on a real Orba: its error names the restart, then First time 1 again.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: {}, transfer: ladderTransfer(box2, {
    verifyOnOrba: async (t, sound) => { box2.calls.push(['verify', sound.presetName]); return { ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'observe' }; },
  }) });
  try {
    await h2.run('addsound.rungVerify');
    await settle();
    assert.equal(stepOf(h2, 'r13a').state, 'failed');
    assert.equal(stepOf(h2, 'r13a').error, 'The Orba answered, but control did not come back. Close the app and start it again, then press Setup 1 again.');
  } finally { h2.done(); }
});

test('view v1 final J: step 5 never says "no earlier Bass" for a namesake, and never says "use the stock Bass" twice', () => {
  const deep = { title: 'Deep', bassBefore: 'Sub1' };
  assert.equal(V.stockStep5Text(deep, 'This app cannot tell which Sub1 was your Bass. Use the stock Bass now.'),
    'Deep is your Bass sound now. Putting Sub1 back cannot run now: This app cannot tell which Sub1 was your Bass. Use the stock Bass, or keep Deep.');
  assert.equal(V.stockStep5Text(deep, 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Bass now.'),
    'Deep is your Bass sound now. Putting Sub1 back cannot run now: Charge the Orba to at least 50 % (now 40 %). Use the stock Bass, or keep Deep.');
  assert.equal(V.stockStep5Text(deep, 'Sub1 is not in My sounds here any more. Use the stock Bass instead.'),
    'Deep is your Bass sound now. Putting Sub1 back cannot run now: Sub1 is not in My sounds here any more. Use the stock Bass, or keep Deep.');
  assert.equal(V.stockStep5Text(deep, 'Connect your Orba with USB first.'),
    'Deep is your Bass sound now. Putting Sub1 back cannot run now: Connect your Orba with USB first. Use the stock Bass, or keep Deep.');
  assert.equal(V.stockStep5Text({ title: 'Deep', bassBefore: '' }, 'There is no earlier Bass sound to put back.'), 'Deep is your Bass sound now. The old Bass is not known. Use the stock Bass, or keep Deep.');
  for (const why of ['This app cannot tell which Sub1 was your Bass. Use the stock Bass now.', 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Bass now.']) {
    const t = V.stockStep5Text(deep, why);
    assert.equal(t.split(/use the stock Bass/i).length - 1, 1, t);
    assert.doesNotMatch(t, /no earlier Bass/);
  }
  // DECIDE's use of stockStep5Text is tested on screenFor in addsound-model.test.mjs.
});

test('engine v1 final P: "Where am I" names the press that is on screen when another sound is chosen, and a sound that did not work is not step 4', () => {
  const here = a => E.describeState({ ui: { view: 'addsound' }, ...state({ addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Kick' }, ...a } }) });
  const kick = (o = {}) => ({ ...ROW({ title: 'Kick' }), id: `Kick_${'a'.repeat(32)}`, ...o });
  const other = { ...ROW({ title: 'Other' }), id: `Other_${'b'.repeat(32)}`, stateKey: 'onorba' };
  // Kick was sent (and chosen); the user then chose Other: step 5's button is "Use Other as my Bass…".
  // The one-step USE screen's button names the draft's own sound and chooses that row itself (E2).
  assert.equal(here({ mySounds: [kick({ stateKey: 'onorba' }), other], selected: other.id }),
    'Add sound screen. New sound 3 of 3, Use Kick as your Bass. Sound Kick, note A1, 9 sound files. Next: press Use Kick as my Bass.');
  assert.match(here({ mySounds: [kick({ stateKey: 'onorba' }), other], selected: kick().id }), /Next: press Use Kick as my Bass\.$/);
  assert.match(here({ mySounds: [kick({ stateKey: 'onorba' })], selected: null }), /Next: press Use Kick as my Bass\.$/);
  // A sound that did not work on the Orba: said as it is, and the next step is another file.
  assert.equal(here({ mySounds: [kick({ stateKey: 'failed' })] }), 'Add sound screen. Kick did not work on your Orba. Sound Kick, note A1, 9 sound files. Next: press Add another sound.');
});

test('view v1 final T-view: after the latch clears, a later job\'s result and an undecided load are shown, not the stopped sound\'s steps', () => {
  const latched = { steps: [{ text: E.RECOVERY_TEXT.wait, state: 'done' }, { text: E.RECOVERY_TEXT.check, state: 'now' }], next: { id: 'addsound.check', args: {} } };
  const linger = { steps: [{ text: E.RECOVERY_TEXT.wait, state: 'done' }, { text: E.RECOVERY_TEXT.check, state: 'done' }, { text: 'Then press Finish sending for Xsnd.', state: 'now' }], next: { id: 'addsound.resume', args: { id: ID } } };
  const done = kind => ({ phase: 'idle', kind, progress: { done: true, text: 'x' } });
  // Latched: the steps, whatever ran last; a check running keeps them too.
  assert.equal(V.outMode({ phase: 'idle' }, latched), 'recovery');
  assert.equal(V.outMode(done('install'), latched), 'recovery');
  assert.equal(V.outMode({ phase: 'checking', kind: 'check' }, latched), 'recovery');
  assert.equal(V.outMode({ phase: 'checking', kind: 'check' }, linger), 'recovery');
  // Latch clear: right after the passing check (or with no result), the steps stay.
  assert.equal(V.outMode(done('check'), linger), 'recovery');
  assert.equal(V.outMode({ phase: 'idle' }, linger), 'recovery');
  // A new sound was sent, loaded or checked since: its result is shown.
  for (const k of ['install', 'load', 'verify']) assert.equal(V.outMode(done(k), linger), 'split', k);
  // A load waits for Keep or Put back: steps 4 and 5 say so (also after the result is cleared).
  assert.equal(V.outMode({ phase: 'idle' }, linger, { undecided: true }), 'split');
  assert.equal(V.outMode(done('check'), linger, { undecided: true }), 'split');
  assert.equal(V.outMode(done('check'), latched, { undecided: true }), 'recovery', 'a latch comes first');
  // Running: progress, as before; no recovery: split.
  assert.equal(V.outMode({ phase: 'sending' }, linger), 'progress');
  assert.equal(V.outMode({ phase: 'sending' }, null), 'progress');
  assert.equal(V.outMode(done('install'), null), 'split');
  // The new screen order (RUN, STOP, ANSWER, DECIDE) is tested on screenFor in addsound-model.test.mjs.
  // "Where am I": an undecided load comes before finishing the stopped sound, once the latch is clear.
  const where = a => E.describeState({ ui: { view: 'addsound' }, device: { state: { bassName: 'New1' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'New1', bassBefore: 'Epic', backKind: 'library', decision: null }, ...a } });
  assert.equal(where({ recovery: linger }), 'Add sound screen. New1 is your Bass now. Next: press Keep New1, or Put Epic back.');
  assert.match(where({ recovery: latched, latchStopped: 'Sending Xsnd stopped early.' }), /Next: Press Check the Orba\.$/, 'while latched, the stop first');
  assert.match(E.describeState({ ui: { view: 'addsound' }, addSound: { draft: { phase: 'empty' }, recovery: linger } }), /Next: Then press Finish sending for Xsnd\.$/, 'nothing undecided: the stopped sound');
});

test('view v1 final C: while Setup 4 waits, a press that would load another sound gets the wait reason (Help\'s sentence is tested in addsound-model.test.mjs)', () => {
  assert.equal(E.heardWaitWhy({ addSound: { rungs: { awaitingHeard: true } } }), E.AWAIT_HEARD_TEXT);
  assert.equal(E.heardWaitWhy({ addSound: { rungs: { awaitingHeard: false } } }), null);
  assert.equal(E.heardWaitWhy({}), null);
});

test('engine v1 after-fix: once First time 4 loads the test tone the focus goes to "I heard it"; a second load of the same tone is not called "the first time"', async () => {
  const box = { calls: [] };
  const h = await atRung4(box);
  try {
    h.api.takeFocusTarget();
    assert.equal(await h.run('addsound.rungLoad'), true);
    await settle();
    assert.equal(h.A().rungs.awaitingHeard, true);
    assert.equal(h.api.takeFocusTarget(), 'addsound.rungHeard', 'the next press is the answer');
    assert.ok(bodyText(h.confirms.at(-1)).startsWith(E.RUNG_LOAD_LINES[0]));
  } finally { h.done(); }
  // After Start again the same test tone row (it has loadedAt) is loaded again.
  const box2 = { calls: [] };
  const h2 = await atRung4(box2, {}, { sounds: [soundRow('TestTone1', { loadedAt: 'x' }, 'c'), savedSound({ installedAt: 'x', lastResult: 'on the Orba' })] });
  try {
    await h2.run('addsound.rungLoad');
    const said = bodyText(h2.confirms.at(-1));
    assert.ok(said.startsWith(E.RUNG_RELOAD_LINE), said);
    assert.doesNotMatch(said, /first time this app loads/);
    for (const l of E.RUNG_LOAD_LINES.slice(1)) assert.ok(said.includes(l), l);
  } finally { h2.done(); }
  assert.doesNotMatch(E.RUNG_RELOAD_LINE, TECH);
});

test('engine v1 after-fix: after an Orba update a refused send or load says where Start again is, not "open First time"', async () => {
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { inAppRungs: RUNGS_DONE() }, layout: 'multi', transfer: ladderTransfer(box), sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], confirm: () => true });
  try {
    await h.run('addsound.rungVerify');
    await settle();
    assert.equal(h.A().rungs.layoutChanged, true);
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.load'), E.LAYOUT_LOCKED_TEXT);
    assert.equal(h.actions.isEnabled('addsound.load'), false);
  } finally { h.done(); }
  assert.doesNotMatch(E.LAYOUT_LOCKED_TEXT, TECH);
  assert.match(E.LAYOUT_LOCKED_TEXT, /Press Start the setup again\.$/);
});

test('view v1 pre-run: after a restart while First time 4 waits, its two answers are on screen; once First time 4 is over, First time 5 is the step up', () => {
  const steps3 = { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TEST_ID }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' } };
  // A new app session (First time 1 not passed yet), the test tone loaded before the restart.
  const waiting = rs({ session: {}, saved: { layout: 'single', steps: { ...steps3, r13d: { loadedAt: 'd' } } }, testRow: TEST_ON, bassName: 'TestTone1' });
  assert.equal(waiting.awaitingHeard, true);
  assert.equal(waiting.steps[0].state, 'ready', 'First time 1 is up again in a new session');
  assert.equal(V.currentRung(waiting).id, 'r13d');
  const fb = V.firstButtons(waiting);
  assert.equal(fb.left.id, 'addsound.rungHeard');
  assert.equal(fb.right.id, 'addsound.rungNotRight');
  // First time 4 failed for good (or passed) before the restart: First time 5, the way back, is up.
  for (const r13d of [{ loadedAt: 'd', failedAt: 'd' }, { loadedAt: 'd', passedAt: 'd', heard: true }]) {
    const over = rs({ session: {}, saved: { layout: 'single', steps: { ...steps3, r13d } }, testRow: TEST_ON, bassName: 'TestTone1' });
    assert.equal(over.steps[4].state, 'ready', over.steps[4].why);
    assert.equal(V.currentRung(over).id, 'r13e');
    assert.equal(V.firstButtons(over).main.id, over.steps[4].action);
  }
  // In one session, in order, as before.
  assert.equal(V.currentRung(rs({ session: { checked: true }, saved: { layout: 'single', steps: { r13a: { passedAt: 'a' } } } })).id, 'r13b');
});

test('engine v1 pre-run: First time 4 is recorded as waiting before the job shows idle; the answers wait a moment; the panel never changes by itself', async () => {
  const box = { calls: [] };
  const h = await atRung4(box);
  const seen = [];
  const off = h.store.subscribe(s => { const j = s.addSound?.job; if (!seen.length && j?.rung === 'r13d' && j.phase === 'idle') seen.push(!!s.addSound.rungs?.awaitingHeard); });
  try {
    assert.equal(await h.run('addsound.rungLoad'), true);
    await settle();
    assert.deepEqual(seen, [true], 'the first idle state already waits for the answer');
    assert.ok(h.store.get().settings.inAppRungs.steps.r13d.loadedAt, 'saved before anything else');
    // A stray press right after the load does not answer.
    await h.run('addsound.rungHeard');
    assert.equal(h.statuses.at(-1), E.ANSWER_WAIT_TEXT);
    assert.equal(stepOf(h, 'r13d').state, 'running', 'still waiting for the answer');
    await h.run('addsound.rungNotRight');
    assert.equal(h.statuses.at(-1), E.ANSWER_WAIT_TEXT);
    assert.equal(h.A().rungs.awaitingHeard, true);
    assert.equal(h.A().rungs.toneFailed, false, 'not failed by a stray press');
    settled(h);
    assert.equal(await h.run('addsound.rungHeard'), true);
    assert.equal(stepOf(h, 'r13d').state, 'passed');
  } finally { off?.(); h.done(); }
  assert.doesNotMatch(E.ANSWER_WAIT_TEXT, TECH);
  // On another tab when the load ends: no focus move and no panel change.
  const box2 = { calls: [] };
  const h2 = await atRung4(box2);
  try {
    await h2.run('addsound.panel', { panel: 'sounds' });
    h2.api.takeFocusTarget();
    assert.equal(await h2.run('addsound.rungLoad'), true);
    await settle();
    assert.equal(h2.A().rungs.awaitingHeard, true);
    assert.equal(h2.api.takeFocusTarget(), null);
    assert.equal(h2.A().panel, 'sounds');
  } finally { h2.done(); }
});

test('engine v1 pre-run: a First time 4 load that goes out and does not pass is failed for good before the job shows idle', async () => {
  const box = { calls: [] };
  const h = await atRung4(box, { loadAfterVerify: async (t, sound) => {
    t.opts.onAssignSent(sound.presetName);
    throw Object.assign(new Error('the load could not be confirmed'), { details: { assignSent: true, nameMatches: false } });
  } });
  const seen = [];
  const off = h.store.subscribe(s => { const j = s.addSound?.job; if (!seen.length && j?.rung === 'r13d' && j.phase === 'idle') seen.push(s.addSound.rungs?.steps?.find(x => x.id === 'r13d')?.state); });
  try {
    await h.run('addsound.rungLoad');
    await settle();
    assert.deepEqual(seen, ['failedForGood'], 'never "ready" again in between');
    assert.ok(h.store.get().settings.testToneFailed);
    assert.equal(h.api.whyNot('addsound.rungLoad'), E.NOT_AGAIN_TEXT);
  } finally { off?.(); h.done(); }
});

test('engine v1 pre-run 2: a disconnect during First time 4\'s load fails it for good, even when the last answer said control was back', async () => {
  const box = { calls: [] };
  const h = await atRung4(box, { loadAfterVerify: async (t, sound) => {
    t.opts.onAssignSent(sound.presetName);
    box.h.dev.emit('status', 'searching');   // the Orba restarts on the new sound…
    box.h.dev.emit('status', 'ready');       // …and comes back before the transfer's last answer
    setBass(box.h.store, sound.title);
    return { ok: true, bassBefore: 'x', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'control' };
  } });
  try {
    h.api.takeFocusTarget();
    await h.run('addsound.rungLoad');
    await settle();
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    assert.ok(h.store.get().settings.testToneFailed);
    assert.equal(h.A().rungs.awaitingHeard, false);
    assert.equal(h.api.takeFocusTarget(), null, 'no answer to focus');
    assert.ok(!h.statuses.some(x => /say if you heard the test tone/.test(x)), h.statuses.join(' | '));
    assert.match(h.A().job.error?.text || '', /^The Orba was disconnected while the test tone loaded, or before you said if you heard it\. Do not load the test tone again\.$/);
    assert.equal(h.api.whyNot('addsound.rungLoad'), E.NOT_AGAIN_TEXT);
  } finally { h.done(); }
});

test('engine v1 pre-run 2: an unplug right after the load (while the app saves its record) fails First time 4 once, and nothing then says "play a few notes"', async () => {
  const box = { calls: [] };
  const h = await atRung4(box);
  const orig = h.ctx.host.sounds.update;
  h.ctx.host.sounds.update = async (id, patch) => { if (patch.loadedAt) h.dev.emit('status', 'searching'); return orig(id, patch); };
  try {
    h.api.takeFocusTarget();
    await h.run('addsound.rungLoad');
    await settle();
    assert.equal(stepOf(h, 'r13d').state, 'failedForGood');
    const fails = h.logs.filter(x => /first time 4 failed for good/.test(x));
    assert.equal(fails.length, 1, fails.join(' | '));
    const lastInfo = h.statuses.at(-1);
    assert.doesNotMatch(lastInfo, /Play a few notes/);
    assert.equal(h.api.takeFocusTarget(), null);
  } finally { h.done(); }
});

test('engine v1 pre-run 2: "where am I", the panel and the close question name the same first-time step after a restart', () => {
  const steps3 = { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TEST_ID }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' } };
  const over = rs({ session: {}, saved: { layout: 'single', steps: { ...steps3, r13d: { loadedAt: 'd', failedAt: 'd' } } }, testRow: TEST_ON, bassName: 'TestTone1' });
  assert.equal(E.rungUpNow(over).id, 'r13e');
  assert.equal(V.currentRung(over), E.rungUpNow(over));
  const said = E.describeState({ ui: { view: 'addsound' }, ...state({ addSound: { rungs: over } }) });
  assert.ok(said.endsWith(`Next: press ${over.steps[4].title}.`), said);
  // All five passed before this app session: the start-up check, said once (firstText is gone; the live screen).
  const done = rs({ session: {}, saved: RUNGS_DONE(), testRow: TEST_ON, bassName: 'INCEPTION' });
  assert.equal(done.allPassed, true);
  const liveEnv = { whyNot: () => null, isEnabled: () => false, selectedRow: () => null, claimed: () => null, takenBy: () => null, rangeText: '', flags: {}, now: Date.now() };
  const start = V.screenFor(state({ device: { state: { bassName: 'INCEPTION' } }, addSound: { rungs: done } }), { place: 'flow' }, liveEnv);
  assert.equal(start.key, 's1-start');
  assert.equal(start.result, 'Then you can add your own sounds.');
  assert.equal(start.text.split('Do this once each time the app starts.').length, 2, 'said once');
});

test('pre-run 2: stop texts name the press that is there; the click guard ends a second after the last click', () => {
  const stop = E.plainError(Object.assign(new Error('Stopped: you asked to stop.'), { kind: 'cancel' }));
  assert.equal(stop.next, 'Press Finish sending in My sounds to send the rest.');
  assert.match(readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8'),
    /if \(rung && cancel && !transfer\.stopped\) err\.next = 'Press Setup 2 again to send the rest\.';/);
  const ui = readFileSync(new URL('../src/renderer/ui.js', import.meta.url), 'utf8');
  assert.match(ui, /export const inClickBurst = \(\) => \{ const now = performance\.now\(\); return clickTimes\.filter\(t => now - t <= 1000\)\.length >= 3; \};/);
});

// ---- round 4 fixes (engine) ---------------------------------------------------------------------------
const liveEnvOf = h => ({ whyNot: (id, a) => h.api.whyNot(id, a), isEnabled: id => h.actions.isEnabled(id), selectedRow: () => h.api.selectedRow?.() || null,
  claimed: () => null, takenBy: () => null, rangeText: '', flags: {}, now: Date.now() });

test('round 4 F3: after a stop in Setup 2 and a passing Check the Orba, Setup 2 shows its stopped line, not the stop\'s old error', async () => {
  const box = { calls: [] };
  let n = 0;
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' } } } };
  const ok = { status: 'written', readBackEqual: true };
  const h = await harnessFor(box, { settings, transfer: ladderTransfer(box, { installAndVerify: async (t, sound, o) => {
    box.calls.push(['install', sound.presetName, o.resume]);
    if (n++ === 0) {
      t.latch = 'Sending TestTone1 stopped early: the Orba stopped answering.';
      t.info = { kind: 'install', endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false };
      throw Object.assign(new Error('WriteFile: no reply'), { kind: 'timeout', details: { wavs: [ok, ok, ok], preset: null } });
    }
    return { ok: true, mode: 'control' };
  } }) });
  try {
    await h.run('addsound.tick');
    await h.run('addsound.rungVerify');
    await h.run('addsound.rungInstall');
    assert.equal(stepOf(h, 'r13b').state, 'failed');
    assert.match(stepOf(h, 'r13b').error, /Check the Orba/, 'the stop\'s own error, while the stop is latched');
    await h.run('addsound.check');
    assert.equal(h.A().latchStopped, null);
    assert.equal(stepOf(h, 'r13b').error, null, 'the error that said to press Check the Orba is gone');
    assert.equal(stepOf(h, 'r13b').state, 'ready');
    const sc = V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h));
    assert.equal(sc.key, 's2');
    assert.equal(sc.result, 'Sending the test tone stopped part way. This finishes it: files already on the Orba are checked, not sent again.');
    assert.equal(sc.resultCls, 'info');
    assert.equal(sc.main.label, 'Setup 2: Send a test tone…');
  } finally { h.done(); }
});

test('round 4 F4: the cable out part way through a run is never "Nothing was sent"; a refusal before the run still is', () => {
  const err = (message, extra = {}) => Object.assign(new Error(message), extra);
  const mid = E.plainError(err('RxBulkTransfer: no reply (Orba not connected)', { kind: 'timeout', details: { steps: [{ label: 'write w0.wav', ok: false }], stopped: 'the Orba stopped answering' } }));
  assert.deepEqual(mid, { text: 'The Orba was disconnected part way.', next: 'Check that its USB cable is plugged in. Wait 10 seconds, then press Check the Orba.' });
  assert.doesNotMatch(`${mid.text} ${mid.next}`, /Nothing was sent/);
  assert.equal(E.plainError(err('x: Orba not connected', { details: { stopped: 'the Orba stopped answering' } })).text, 'The Orba was disconnected part way.');
  // No run yet (the hold was refused): nothing was sent.
  assert.equal(E.plainError(err('refused: the Orba is not connected')).text, 'The Orba is not connected. Nothing was sent.');
  assert.equal(E.plainError(err('refused: the Orba is not connected', { details: { steps: [] } })).text, 'The Orba is not connected. Nothing was sent.');
});

test('round 4 F9: a battery refusal inside the run before any file is "not sent" (not counted); a finish keeps its stopped row', async () => {
  const refused = () => { throw Object.assign(new Error('refused: the Orba battery is at 49 %; writing needs at least 50 % (spec §4, K8); nothing was written'), { details: { wavs: [], preset: null, steps: [{ label: 'battery', ok: false }], stopped: null } }); };
  const box = { calls: [] };
  const h = await unlocked(box, { sounds: [savedSound()], transfer: ladderTransfer(box, { installAndVerify: async () => refused() }) });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(h.row(ID).stateKey, 'pc');
    await h.run('addsound.resume');
    assert.equal(h.db.get(ID).manifest.lastResult, 'not sent', 'never "stopped 0 of 10"');
    assert.equal(h.row(ID).stateKey, 'pc');
    assert.equal(h.store.get().settings.onOrbaBytes?.[ID], undefined, 'nothing counted toward the 200 MB');
    assert.equal(h.A().job.error.text, 'The Orba battery is at 49 %. Nothing was sent.');
    assert.doesNotMatch(h.A().job.error.text, /files are on the Orba/);
  } finally { h.done(); }
  // A finish of a stopped sound that sends nothing: the row still says what is on the Orba, and the next
  // step names Finish sending.
  const box2 = { calls: [] };
  const h2 = await unlocked(box2, { sounds: [savedSound({ lastResult: 'stopped 3 of 10' })], transfer: ladderTransfer(box2, { installAndVerify: async () => refused() }) });
  try {
    await h2.run('addsound.select', { id: ID });
    await h2.run('addsound.resume');
    assert.equal(h2.db.get(ID).manifest.lastResult, 'stopped 3 of 10');
    assert.equal(h2.row(ID).stateKey, 'stopped');
    assert.match(h2.A().job.error.next, /Finish sending Bass1/);
  } finally { h2.done(); }
});

test('round 4 F5, F7, F8, F10, F13: the kept reason, the not-answering Orba, a load the app was closed in, Setup 1\'s next step, Hear it', () => {
  // F5: each reason failForGood keeps, in one plain sentence (never the Orba refusing the sound).
  assert.equal(E.toneFailedReason('the Orba was disconnected before you said if you heard the test tone'), 'The Orba was unplugged, or went away, while the test tone was tried, so the app counts it as not working.');
  assert.equal(E.toneFailedReason('the Orba was disconnected while the test tone loaded'), E.toneFailedReason('the Orba was disconnected before you said if you heard the test tone'));
  assert.equal(E.toneFailedReason('the app was closed while the test tone was loading'), 'The app was closed while the test tone was loading, so the app counts it as not working.');
  assert.equal(E.toneFailedReason('it did not sound right'), 'You said the test tone did not sound right.');
  assert.match(E.toneFailedReason('control did not come back after the load'), /^Control of the Orba did not come back/);
  assert.match(E.toneFailedReason('the Orba was not playing the test tone when the app started again'), /^The Orba was not playing the test tone/);
  assert.match(E.toneFailedReason('the Orba reports the Bass sound as "Epic"'), /^The Orba gave no clear answer/);
  assert.equal(E.toneFailedReason(''), '');
  const rs2 = E.rungSteps({ required: true, saved: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13d: { loadedAt: 'd', failedAt: 'e' } } }, session: {}, layout: 'single', inception: { scanned: true, listed: true }, toneFailed: { at: 'e', rowId: null, why: 'it did not sound right' } });
  assert.equal(rs2.toneFailedWhy, 'it did not sound right');
  assert.equal(E.rungSteps({ required: false }).toneFailedWhy, '');
  const src = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  assert.match(src, /inAppRungs: readRungs\(\), testToneFailed: readToneFailed\(\),/, 'the problem report holds the mark and its reason');
  // F7: plugged in but not answering: its own reason, everywhere the USB check is.
  const bad = state({ device: { status: 'error' } });
  assert.equal(E.usbWhy(bad.device), E.NO_ANSWER_PLUGGED);
  assert.equal(E.devicePreflight(bad), E.NO_ANSWER_PLUGGED);
  assert.equal(E.wayBackPreflight(bad), E.NO_ANSWER_PLUGGED);
  assert.equal(E.checkBlocker(state({ device: { status: 'error' }, addSound: { latchStopped: 'x' } })), E.NO_ANSWER_PLUGGED);
  const usb = E.preflightItems(bad, {}).auto.find(i => i.id === 'usb');
  assert.deepEqual([usb.ok, usb.why, usb.detail], [false, E.NO_ANSWER_PLUGGED, 'Plugged in, but it did not answer.']);
  assert.equal(E.devicePreflight(state({ device: { status: 'searching' } })), 'Connect your Orba with USB first.');
  assert.doesNotMatch(E.NO_ANSWER_PLUGGED, /by itself/);
  // F8: the start check marks a load the app was closed in as cut (DECIDE's line), and keeps it unclear.
  assert.match(src, /\.\.\.\(cut \? \{ unclear: true, cut: true \} : \{\}\)/);
  // F10: Setup 1 finding INCEPTION different or missing names the step that can change it.
  assert.equal(E.INCEPTION_AGAIN_TEXT, 'Put INCEPTION on the Orba again from Artiphon Connect, close Connect, then press Setup 1 again.');
  assert.match(src, /'INCEPTION on your Orba is not the same as the copy on this PC\.'\} \$\{INCEPTION_AGAIN_TEXT\}/);
  // F13: a press of Hear it or Stop hearing within 400 ms of the other is the second click of a double click.
  assert.equal(E.HEAR_PAIR_MS, 400);
  assert.equal(E.hearPairDrops(1000, 1399), true);
  assert.equal(E.hearPairDrops(1000, 1400), false);
  assert.equal(E.hearPairDrops(-1e9, 0), false, 'never pressed: never dropped');
  assert.match(src, /if \(hearPairDrops\(hearPair\.stop, t0\)\) return;\n\s+hearPair\.hear = t0;/);
  assert.match(src, /if \(hearPairDrops\(hearPair\.hear, t\)\) return;\n\s+hearPair\.stop = t;/);
  assert.match(src, /id: 'addsound\.hearStop', label: 'Stop hearing it', burstMs: 0,/, 'Stop hearing keeps no burst wait of its own');
});

// ---- round 7 fixes (the real-run walk of round 6) ------------------------------------------------------
/**
 * The screen the view would paint at each store change in which a job goes from running to idle (the store
 * notifies once per microtask, as the view paints), with the view's own "Setup is done" rule (paintOnce).
 */
function firstIdleScreens(h) {
  const keys = [];
  let was = 'idle', prevR = null;
  const v = { justUnlocked: false };
  const off = h.store.subscribe(s => {
    const a = s.addSound || {}, r = a.rungs || {}, j = a.job || {};
    if (prevR && r.unlocked && !prevR.unlocked && !prevR.allPassed && r.required) v.justUnlocked = true;
    prevR = { unlocked: !!r.unlocked, allPassed: !!r.allPassed };
    const phase = j.phase || 'idle';
    if (phase === 'idle' && was !== 'idle') keys.push(V.screenFor(s, { place: 'flow', justUnlocked: v.justUnlocked }, liveEnvOf(h)).key);
    was = phase;
  });
  return { keys, v, off };
}

test('round 7 L2: the first screen after each setup job and after a send is already the next step (never the one before it for a moment)', async () => {
  const box = { calls: [] }, loads = [];
  // The real run: INCEPTION is the Bass, Setup 1 to 5 in this app session, then one sound sent.
  const h = await harnessFor(box, { settings: {}, bass: 'INCEPTION', transfer: ladderTransfer(box), actionsExtra: soundLoadFake(loads) });
  const seen = firstIdleScreens(h);
  try {
    await h.run('addsound.rungVerify');
    await settle();
    await h.run('addsound.tick');
    await h.run('addsound.rungInstall');
    await settle();
    await h.run('addsound.rungStock');
    await settle();
    assert.equal(seen.keys.length, 2, 'the stock Bass goes through the library: no job');
    await h.run('addsound.rungKnownLoad');
    await settle();
    await h.run('addsound.rungLoad');
    await settle();
    settled(h);
    await h.run('addsound.rungHeard');
    await settle();
    await h.run('addsound.rungPutBack');
    await settle();
    assert.equal(h.A().rungs.unlocked, true);
    seen.v.justUnlocked = false;   // "Add a sound" pressed
    // One sound: picked, sent.
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 'send');
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    // Setup 1: the four things next, never "Check INCEPTION" again. Setup 2: Setup 3 part 1 (INCEPTION is the Bass),
    // never "Send a test tone" again. Setup 3 part 2: Setup 4, never part 1 again. Setup 4: its question (as
    // before). Setup 5 (INCEPTION loaded again): "Setup is done", never Setup 5 again. The send: USE at once,
    // never SEND ("Send Wob to the Orba…") again.
    assert.deepEqual(seen.keys, ['checklist', 's3stock', 's4', 'answer-wait', 'setupdone', 'use']);
    assert.equal(h.A().mySounds.find(r => r.title === 'Wob')?.stateKey, 'onorba');
  } finally { seen.off(); h.done(); }
});

test('round 7 L2: Setup 5 while INCEPTION is the Bass already (only a check): "Setup is done" is the first screen after it', async () => {
  const box = { calls: [] };
  const settings = { inAppRungs: { layout: 'single', steps: { r13a: { passedAt: 'a' }, r13b: { passedAt: 'b', id: TONE.id }, r13c: { passedAt: 'c', bassBefore: 'INCEPTION' }, r13d: { loadedAt: 'd', passedAt: 'd', heard: true } }, tones: ['TestTone1'] } };
  const h = await harnessFor(box, { settings, bass: 'INCEPTION', sounds: [TONE], transfer: ladderTransfer(box) });
  const seen = firstIdleScreens(h);
  try {
    await h.run('addsound.rungVerify');
    await settle();
    await h.run('addsound.rungPutBack');
    await settle();
    assert.equal(h.confirms.at(-1).title, 'Check INCEPTION on your Orba?');
    assert.deepEqual(box.calls.at(-1), ['verify', E.INCEPTION_FILE, 'verify']);
    assert.deepEqual(seen.keys, ['s5', 'setupdone']);
    assert.equal(h.A().rungs.unlocked, true);
  } finally { seen.off(); h.done(); }
});

test('round 7 L2: a Setup 1 that finds INCEPTION different, and a Setup 2 without control back, do not pass (the pass rule is unchanged)', async () => {
  // Setup 1 that finds INCEPTION different: not passed, its error on Setup 1.
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: {}, bass: 'INCEPTION', transfer: ladderTransfer(box, {
    verifyOnOrba: async () => { throw Object.assign(new Error('verify: differs'), { details: { firstProblem: { kind: 'differs' } } }); },
  }) });
  const seen = firstIdleScreens(h);
  try {
    await h.run('addsound.rungVerify');
    await settle();
    assert.equal(stepOf(h, 'r13a').state, 'failed');
    assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 's1');
    assert.deepEqual(seen.keys, ['s1']);
  } finally { seen.off(); h.done(); }
  // Setup 2 that loses control after the send: not passed (E), its error on Setup 2.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: {}, bass: 'INCEPTION', transfer: ladderTransfer(box2, { installAndVerify: async () => ({ ok: true, mode: 'observe' }) }) });
  try {
    await h2.run('addsound.rungVerify');
    await h2.run('addsound.tick');
    await h2.run('addsound.rungInstall');
    await settle();
    assert.equal(stepOf(h2, 'r13b').state, 'failed');
    assert.equal(h2.store.get().settings.inAppRungs.steps.r13b?.passedAt ?? null, null);
  } finally { h2.done(); }
});
