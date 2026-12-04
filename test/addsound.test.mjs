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
const V = await import('../src/renderer/views/mysounds.js');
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
  // P2 (SPEC 5.6, P1 check watch item): only a Connect sound checked on this Orba is Your Bass now; an
  // unchecked one stays Made in Artiphon Connect while the Orba plays it.
  assert.deepEqual(E.rowState(con(), 'Inception'), { key: 'connect', text: 'Made in Artiphon Connect' });
  assert.deepEqual(E.rowState(con({ onOrba: true }), 'Inception'), { key: 'bass', text: 'Your Bass sound now' });
  assert.deepEqual(E.rowState(con({ checkedAt: '2026-12-03T01:00:00.000Z' }), 'Inception'), { key: 'bass', text: 'Your Bass sound now' });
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
  // trash (SPEC 4.2, A10): only a sound of this app with no files on an Orba
  assert.equal(E.trashBlocker(s, pc), null, 'never sent');
  assert.equal(E.trashBlocker(s, on), E.TRASH_ON_ORBA_WHY, 'on the Orba: hidden, with the reason');
  assert.equal(E.trashBlocker(s, stopped), E.TRASH_ON_ORBA_WHY);
  assert.equal(E.trashBlocker(s, partial), E.TRASH_ON_ORBA_WHY);
  assert.match(E.trashBlocker(s, con), /Artiphon Connect/);
  assert.equal(E.trashBlocker(state({ job: { phase: 'sending' } }), pc), 'Wait until the current job on the Orba finishes.');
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
  const view = readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8');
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
  assert.equal(why({ name: 'Wobble', stopped: false, stateKey: 'pc' }), 'Wobble is in My sounds. Pick it there and press Send Wobble to my Orba, or type another name.');
  assert.equal(why({ name: 'Wobble', stopped: true, stateKey: 'stopped' }), 'Wobble stopped part way. Pick it in My sounds and press Finish sending Wobble, or type another name.');
  assert.equal(why({ name: 'Epic', stopped: false }), 'There is already a Bass sound called Epic. Pick another name.');
  assert.equal(why({ name: 'Wobble', stopped: false, stateKey: 'onorba' }), 'There is already a Bass sound called Wobble. Pick another name.');
  // After a send that sent nothing, the next step names the button on screen (SEND's Main and SOUND's
  // Main are both "Send <title> to my Orba…", P2 check C), never a place to go to first.
  assert.equal(E.sendAgainNext('Close it, then try again.', 'Wob'), 'Close it, then press Send Wob to my Orba.');
  assert.equal(E.sendAgainNext('Try again in a moment.', 'Wob'), 'Press Send Wob to my Orba.');
  assert.equal(E.sendAgainNext('Wait until it stops.', 'Wob'), 'Wait until it stops. Then press Send Wob to my Orba.');
  assert.equal(E.sendAgainNext('Press the button again and confirm.', 'Wob'), 'Press Send Wob to my Orba and confirm again.');
  assert.equal(E.sendAgainNext('Try again in a moment.'), 'Press Send it to my Orba.', 'no title: the generic name, still no "in My sounds"');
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
  // v1 (F7) named the writing Connect-row button by what it does; My sounds (SPEC 4.2) calls it "Send <title>
  // to my Orba…". Its confirm and every text that points at it use that name.
  assert.equal(w.title, 'Send INCEPTION to your Orba?');
  assert.equal(w.confirmLabel, 'Send it to my Orba');
  // The confirm counts the files as the run does (P1 check): "9 sound files and its settings file".
  assert.match(w.lines.join(' '), /in all 9 sound files and its settings file \(1\.3 MB\)/);
  assert.match(w.lines.join(' '), /Every file of INCEPTION on the Orba is read back and checked/);
  assert.match(w.lines.join(' '), /missing on the Orba is written/);
  assert.match(w.lines.join(' '), /Nothing is overwritten and nothing is loaded/);
  assert.equal(E.RESUME_LABEL.connect, 'Send it to my Orba…');
  assert.equal(E.connectResumeName('INCEPTION'), 'Send INCEPTION to my Orba');
  assert.equal(V.rowAction({ source: 'connect', title: 'INCEPTION', stateKey: 'connect' }).label, `${E.connectResumeName('INCEPTION')}…`);
  const rec = E.recoverySteps({ addSound: { stoppedRun: { rowId: 'connect:x', kind: 'install', rung: null }, job: { phase: 'idle' },
    mySounds: [{ id: 'connect:x', source: 'connect', title: 'INCEPTION', stateKey: 'connect' }] } }, 0);
  assert.equal(rec.steps[2].text, 'Then press Send INCEPTION to my Orba.');
  assert.equal(E.resumeWording({ source: 'app', title: 'Bass1', stateKey: 'stopped' }, plan).title, 'Finish sending Bass1?');
  assert.equal(E.resumeWording({ source: 'app', title: 'Bass1', stateKey: 'pc' }, plan).confirmLabel, 'Put it on the Orba');
  const view = readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8');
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
  // The view's own Esc rule (escapeFor, with the engine's sideBusy) is tested in mysounds-model.test.mjs.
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
  // The spot fallback (Main, Alt, the frame) is tested in mysounds-model.test.mjs.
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

// flags: the fake device is a simulated Orba ({ mock: true }); the checklist and its gates (the `orba` item,
// the backup, the tick, the 200 MB) are enforced only on a real Orba ({}) or with { mock: true, mockGates:
// true } (realOrba, SPEC 5.1), so the v0 tests keep them off.
async function engineHarness({ transfer = null, marker = null, sounds = [], connect = null, confirm = () => true, onSave = null, flags = { mock: true }, bass = 'Epic', settings = null, hostExtra = {}, library = null, device: devOpts = {}, actionsExtra = null, ctxExtra = {} } = {}) {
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
  const ctx = { store, device: dev, actions, ui, host, engines: {}, flags, allowedFiles: new Set(), ...ctxExtra };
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
    assert.deepEqual(h.A().job.error, { text: 'The looper is busy with a take.', next: 'Wait until it stops. Then press Send Wob to my Orba.' });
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
    assert.deepEqual(h.A().job.error, { text: 'Artiphon Connect is open. Nothing was sent.', next: 'Close it, then press Send Wob to my Orba.' });
    assert.equal(h.api.whyNot('addsound.send'), 'Wob is in My sounds. Pick it there and press Send Wob to my Orba, or type another name.');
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
    assert.deepEqual(h.A().job.error, { text: 'The sound is saved on this PC, but it could not be marked as being sent. Nothing was sent.', next: 'Press Send Wob to my Orba.' });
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
// A stand-in for a sound made in Artiphon Connect (test-local: the engine has no INCEPTION constant since P1).
const INC_FILE = `INCEPTION_${'f'.repeat(32)}.artipreset`;
const INC_ID = `connect:${INC_FILE}`;
const INC_ROW = (o = {}) => ({ id: INC_ID, source: 'connect', fileName: INC_FILE, title: 'INCEPTION', totalBytes: 1_300_000, ...o });

test('v1 space: the app\'s own rows on the Orba, stopped or loaded, plus Connect sounds checked there, the Bass or failed (D6), plus the ledger', () => {
  const OTHER = `connect:Other_${'a'.repeat(32)}.artipreset`;
  const rows = [
    { ...ROW(), stateKey: 'onorba' }, { ...ROW({ title: 'B2' }), stateKey: 'stopped' }, { ...ROW({ title: 'B3' }), stateKey: 'pc' },
    { ...ROW({ title: 'B4' }), stateKey: 'bass' }, { ...ROW({ title: 'B5', lastResult: 'load failed' }), stateKey: 'failed' },
    { ...INC_ROW(), stateKey: 'connect' }, { id: OTHER, source: 'connect', fileName: OTHER.slice(8), title: 'Other', totalBytes: 5e6, stateKey: 'onorba' },
  ];
  assert.equal(E.spaceUsed(rows), 9_000_000, 'pc rows and Connect sounds not checked there do not count; a Connect sound checked there does');
  for (const k of ['bass', 'failed', 'failedbass', 'onorba']) assert.equal(E.spaceUsed([{ ...INC_ROW(), stateKey: k }]), 1_300_000, `a Connect sound that is ${k}`);
  for (const k of ['connect', 'stopped', 'partial']) assert.equal(E.spaceUsed([{ ...INC_ROW(), stateKey: k }]), 0, `a Connect sound that is ${k}`);
  assert.equal(E.spaceUsed([INC_ROW({ checkedAt: '2026-12-01T10:00:00.000Z' })]), 1_300_000, 'a Connect record that says checked there counts (no stateKey)');
  assert.equal(E.spaceUsed([INC_ROW({ checkedAt: '2026-12-01T10:00:00.000Z', awayCheckedAt: '2026-12-02T10:00:00.000Z' })]), 0, 'not when a later check found it gone');
  assert.equal(E.spaceUsed([ROW({ lastResult: 'stopped 2 of 10', installedAt: null })]), 1_000_000, 'the state is worked out when a row has none');
  // The ledger: kept bytes count once, a listed row in it is not counted again, bad entries are dropped.
  const ID1 = `Bass1_${'b'.repeat(32)}`;
  assert.equal(E.spaceUsed([], { ledger: { [ID1]: 2e6 } }), 2e6);
  assert.equal(E.spaceUsed([{ ...ROW(), id: ID1, stateKey: 'onorba' }], { ledger: { [ID1]: 2e6 } }), 2e6, 'a row in the ledger counts once');
  assert.equal(E.spaceUsed([], { ledger: { '../x': 5e6, [ID1]: -1, [INC_ID]: 'x', [OTHER]: 3e6 } }), 3e6, 'only good ids and sizes');
  assert.equal(E.spaceUsed(null), 0);
});

test('v1 checklist: nine auto items, one tick, and which press needs which item (preflightItems, SPEC 4.5)', () => {
  const base = state();
  const ORBA_OK = { ok: true, detail: 'Listed 1 December 2026.' };
  const good = { backup: { id: 'b', completedAt: '2026-11-29T10:00:00.000Z', files: 3, bytes: 9 }, ticked: true, connectCheckedAt: 1, orba: ORBA_OK };
  const pf = E.preflightItems(base, good);
  assert.deepEqual(pf.auto.map(i => i.id), ['usb', 'control', 'battery', 'connect', 'latch', 'busy', 'backup', 'space', 'orba']);
  assert.ok(pf.auto.every(i => i.ok), JSON.stringify(pf.auto.filter(i => !i.ok)));
  assert.deepEqual(E.GATE_KINDS, ['send', 'resume', 'load', 'verify', 'list', 'putBack']);
  for (const k of E.GATE_KINDS) assert.equal(pf.allOk(k), true, k);
  assert.throws(() => pf.whyNot('rungSend'), /no kind/, 'the setup kinds are gone');
  assert.equal(pf.tick.label, 'All four are true for this session');
  assert.equal(pf.tick.statements.length, 4);
  assert.equal(pf.spaceLimit, 200e6);
  assert.match(pf.auto.find(i => i.id === 'backup').detail, /^Backup from /);
  assert.equal(pf.auto.find(i => i.id === 'space').label, 'Your sounds use 0 MB of 200 MB on your Orba');
  assert.equal(pf.auto.find(i => i.id === 'orba').label, 'Your Orba is the one this app knows');
  assert.equal(pf.auto.find(i => i.id === 'orba').detail, 'Listed 1 December 2026.');
  // The tick: every send, finish and load; never a check, a listing or the way back.
  const unticked = E.preflightItems(base, { ...good, ticked: false });
  for (const k of ['send', 'resume', 'load']) assert.equal(unticked.whyNot(k), E.TICK_TEXT, k);
  for (const k of ['verify', 'list', 'putBack']) assert.equal(unticked.allOk(k), true, `${k} never needs the tick`);
  // The `orba` item (B1): sends, finishes, loads and checks; never the listing that fixes it, never Put back (B2).
  for (const orba of [undefined, { ok: false, detail: 'Not listed yet.' }]) {
    const nob = E.preflightItems(base, { ...good, orba });
    for (const k of ['send', 'resume', 'load', 'verify']) assert.equal(nob.whyNot(k), E.ORBA_WHY, `${k} without a listed Orba`);
    assert.equal(nob.allOk('list'), true);
    assert.equal(nob.allOk('putBack'), true);
    assert.equal(nob.auto.find(i => i.id === 'orba').ok, false);
  }
  assert.equal(E.ORBA_WHY, 'This app has not listed your Orba yet, or your Orba changed (an update or another Orba). Press List what is on my Orba… first.');
  // No backup: sends and loads wait; a check, a listing and the way back do not.
  const nob = E.preflightItems(base, { ...good, backup: null });
  assert.match(nob.whyNot('load'), /no complete backup/);
  assert.equal(nob.allOk('putBack'), true);
  assert.equal(nob.allOk('verify'), true);
  assert.equal(nob.allOk('list'), true);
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
    for (const k of E.GATE_KINDS) assert.match(p.whyNot(k), re, `${k} ${re}`);
  }
  // The table of SPEC 4.5 (without remove, which is part 2).
  const row = (...ks) => Object.fromEntries(E.GATE_KINDS.map(k => [k, ks.includes(k)]));
  const ALL = E.GATE_KINDS;
  assert.deepEqual(E.NEEDS_FOR, {
    usb: row(...ALL), control: row(...ALL), connect: row(...ALL), latch: row(...ALL), busy: row(...ALL),
    battery: row('send', 'resume', 'load'), backup: row('send', 'resume', 'load'), space: row('send', 'resume'),
    orba: row('send', 'resume', 'load', 'verify'),
  });
  assert.deepEqual(E.TICK_NEEDS, row('send', 'resume', 'load'));
  for (const i of pf.auto) assert.doesNotMatch(`${i.label} ${i.detail}`, TECH);
});

test('P1 orba item: listed, not listed, another layout, changed since (orbaItemOf, SPEC 4.5 and 5.4)', () => {
  const seen = { layout: 'single', contentVersion: 'a'.repeat(40), at: '2026-12-01T10:00:00.000Z' };
  const ok = E.orbaItemOf(seen, { layout: 'single' });
  assert.equal(ok.ok, true);
  assert.match(ok.detail, /^Listed .*2026\.$/);
  assert.deepEqual(E.orbaItemOf(null, { layout: 'single' }), { ok: false, detail: 'Not listed yet.' });
  assert.deepEqual(E.orbaItemOf({ ...seen, contentVersion: '' }, { layout: 'single' }), { ok: false, detail: 'Not listed yet.' });
  const other = E.orbaItemOf(seen, { layout: 'split' });
  assert.equal(other.ok, false, 'another port layout is another Orba');
  assert.match(other.detail, /^Changed since .*2026\.$/);
  assert.equal(E.orbaItemOf(seen, { layout: 'single', changed: true }).ok, false, 'a version refusal in this run');
  assert.equal(E.orbaItemOf({ layout: 'single', contentVersion: 'a'.repeat(40) }, { layout: 'single', changed: true }).detail, 'Changed since it was listed.');
  assert.equal(E.orbaItemOf({ layout: 'single', contentVersion: 'a'.repeat(40) }, { layout: 'single' }).detail, 'Listed.');
  // The stored value is cleaned: only a 40-digit version, a layout and a time are kept.
  assert.equal(E.cleanOrbaSeen({ layout: 'single', contentVersion: 'nope', at: 'x' }), null);
  assert.equal(E.cleanOrbaSeen('x'), null);
  assert.deepEqual(E.cleanOrbaSeen({ ...seen, extra: 1 }), seen);
});

test('v1 gates: user sounds wait for the checklist where it is enforced (send, load, resume, verify, list), never for a setup', () => {
  const on = ROW();
  const stopped = ROW({ lastResult: 'stopped 3 of 10', installedAt: null });
  const ORBA_OK = { ok: true, detail: 'Listed.' };
  const pfOk = E.preflightItems(state(), { backup: { id: 'b' }, ticked: true, orba: ORBA_OK });
  const pfTick = E.preflightItems(state(), { backup: { id: 'b' }, ticked: false, orba: ORBA_OK });
  const pfOrba = E.preflightItems(state(), { backup: { id: 'b' }, ticked: true, orba: { ok: false, detail: 'Not listed yet.' } });
  assert.equal(E.LOCKED_TEXT, undefined, 'the setup lock is gone (P1)');
  assert.equal(E.sendBlocker(state(), env({ preflight: pfTick })), 'First check the four things the app cannot see.');
  assert.equal(E.loadBlocker(state(), env({ preflight: pfTick }), on), E.TICK_TEXT);
  assert.equal(E.resumeBlocker(state(), env({ preflight: pfTick }), stopped), E.TICK_TEXT);
  assert.equal(E.verifyBlocker(state(), env({ preflight: pfTick }), on), null, 'a check never needs the tick');
  assert.equal(E.loadBlocker(state(), env({ preflight: pfOk }), on), null);
  // The `orba` item: send, finish, load and check wait; the listing itself does not.
  assert.equal(E.sendBlocker(state(), env({ preflight: pfOrba })), E.ORBA_WHY);
  assert.equal(E.loadBlocker(state(), env({ preflight: pfOrba }), on), E.ORBA_WHY);
  assert.equal(E.resumeBlocker(state(), env({ preflight: pfOrba }), stopped), E.ORBA_WHY);
  assert.equal(E.verifyBlocker(state(), env({ preflight: pfOrba }), on), E.ORBA_WHY);
  assert.equal(E.listBlocker(state(), env({ preflight: pfOrba })), null);
  // Without the checklist (a simulated Orba without --mock-gates): nothing of it is asked.
  assert.equal(E.sendBlocker(state(), env()), null);
  assert.equal(E.loadBlocker(state(), env(), on), null);
  assert.equal(E.listBlocker(state(), env()), null);
  // The device comes first: an unplugged Orba says so.
  assert.equal(E.loadBlocker(state({ device: { status: 'searching' } }), env({ preflight: pfOrba }), on), 'Connect your Orba with USB first.');
  assert.equal(E.listBlocker(state({ device: { status: 'searching' } }), env({ preflight: pfOrba })), 'Connect your Orba with USB first.');
  assert.equal(E.listBlocker(state({ addSound: { job: { phase: 'sending' } } }), env()), 'Wait until the current job on the Orba finishes.');
  assert.match(E.listBlocker(state(), env({ connectOpen: 'open' })), /Artiphon Connect is open/);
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
  // A stopped check of a sound (verify) or a stopped listing: Check the Orba, and nothing left after it (no setup step).
  const verifyStop = E.recoverySteps(state({ addSound: { latchStopped: 'x', latch: LATCH({ rowId: INC_ID, kind: 'verify' }), stoppedRun: { rowId: INC_ID, kind: 'verify' } } }), T + 20000);
  assert.deepEqual(verifyStop.next, { id: 'addsound.check', args: {} });
  assert.equal(verifyStop.steps.length, 2);
  const listStop = E.recoverySteps(state({ addSound: { latchStopped: 'Listing what is on your Orba stopped early: x.', latch: LATCH({ rowId: null, kind: 'list' }) } }), T + 20000);
  assert.deepEqual(listStop.steps.map(x => x.text), [E.RECOVERY_TEXT.wait, E.RECOVERY_TEXT.check]);
  assert.equal(E.recoverySteps(state({ addSound: { stoppedRun: { rowId: INC_ID, kind: 'verify' } } }), T), null, 'a finished check leaves nothing to do');
  // The way back that is on screen is the stock Bass (N, B2): the last step names it.
  const stockWay = E.recoverySteps(state({ device: { state: { bassName: 'Bass1' } }, addSound: { stoppedRun: { rowId: ID, kind: 'load' }, lastLoad: ll, backWay: 'stock' } }), T);
  assert.deepEqual(stockWay.next, { id: 'addsound.stockNow', args: {} });
  assert.equal(stockWay.steps[2].text, 'Then press Use the stock Bass now, or keep Bass1.');
  for (const r of [early, plain, open, fin, unclear, verifyStop, listStop, stockWay]) assert.ok(r.steps.length <= 3 && r.steps.every(x => !TECH.test(x.text)));
  for (const r of [early, plain, open, fin, unclear, verifyStop, listStop, stockWay]) assert.ok(r.steps.every(x => !/Setup|INCEPTION/.test(x.text)));
});

test('v1 where am I: the screen, the step, the sound, the next action; "you can stop" only while sending (describeState)', () => {
  assert.equal(E.describeState({ ui: { view: 'sounds' } }), 'Sounds screen.');
  const sending = { phase: 'sending', current: { title: 'Wob' }, progress: E.progressView({ phase: 'write', file: { i: 3, n: 10 }, bytesDone: 2, bytesTotal: 10, etaMs: 120000 }) };
  // E2-P: Stop (Esc) is on the Add sound screen only, so another screen says how to get there.
  assert.equal(E.describeState({ ui: { view: 'mix' }, addSound: { job: sending } }), 'Mix screen. Sending Wob to the Orba. Sound file 3 of 9, 20 percent, about 2 minutes left. To stop it, open My sounds and press Esc.');
  assert.match(E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, addSound: { job: sending } }), /You can stop after this file\.$/);
  const here = s => E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, ...s });
  assert.match(here({ addSound: { job: { ...sending, stopRequested: true } } }), /Stopping after this file\.$/);
  assert.doesNotMatch(here({ addSound: { job: { ...sending, stopRequested: true } } }), /You can stop/);
  const loading = here({ addSound: { job: { phase: 'loading', current: { title: 'Wob' }, progress: E.progressView({ phase: 'load', file: { i: 10, n: 10 } }) } } });
  assert.match(loading, /^My sounds\. Loading Wob on the Orba\./);
  assert.doesNotMatch(loading, /stop after/i);
  assert.match(here({ addSound: { job: { phase: 'checking', kind: 'verify', current: { title: 'INCEPTION' } } } }), /Checking INCEPTION on the Orba\. It only reads\./);
  assert.equal(here({ addSound: { draft: { phase: 'empty' } } }), 'My sounds. New sound 1 of 3, Choose a sound. No file is chosen. Next: Choose a sound.');
  const ready = here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Wob' } } });
  assert.match(ready, /New sound 2 of 3, Put Wob on your Orba\. Sound Wob, note A1, 9 sound files\. Next: press Put Wob on my Orba\./);
  // Where the checklist is enforced, the tick comes first; never a setup step (P1).
  const locked = here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55 }, nameStem: 'Wob' }, checklist: { gated: true, tick: { ticked: false } } } });
  assert.match(locked, /Next: Check the four things, then press All four are true for this session\.$/);
  assert.doesNotMatch(locked, /Setup|INCEPTION/);
  assert.match(here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55 }, nameStem: 'Wob' }, checklist: { gated: false, tick: { ticked: false } } } }), /Next: press Put Wob on my Orba\.$/, 'no tick asked where it is not enforced');
  assert.match(here({ addSound: { job: { phase: 'listing', kind: 'list' } } }), /^My sounds\. Listing what is on your Orba\. It only reads\. Nothing is written\.$/);
  // A stop: the recovery step that is now.
  assert.match(here({ addSound: { draft: { phase: 'empty' }, recovery: { steps: [{ text: E.RECOVERY_TEXT.wait, state: 'done' }, { text: E.RECOVERY_TEXT.check, state: 'now' }] } } }), /Next: Press Check the Orba\.$/);
  // An undecided load: keep it or put the old one back.
  assert.match(here({ device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', decision: null } } }), /Next: press Keep Wob, or pick another Bass sound on the Sounds screen\.$/, 'no known way back (backKind)');
  assert.match(here({ device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', backKind: 'library', decision: null } } }), /^My sounds\. Wob is your Bass now\. Next: press Keep Wob, or Put Epic back\.$/);
  for (const t of [ready, locked, loading]) assert.doesNotMatch(t, TECH);
  for (const t of [ready, locked]) assert.doesNotMatch(t, /sample/i, 'sound files, never samples');
});

test('v1 wording: the load confirm warns plainly (no "rarely"), and every sound file count gets a line until one is loaded on this Orba (B1, Q8)', () => {
  const w = E.loadWording({ title: 'Wob' }, { backText: 'To go back, press Put Epic back.', count: 8, countLoaded: false });
  const all = w.lines.join(' ');
  assert.match(all, /This cannot be made fully safe\. A new sound can make the Orba crash\. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it\./);
  assert.doesNotMatch(all, /rarely/);
  const FIRST = n => `No sound with ${n} sound files has been loaded on this Orba yet.`;
  assert.ok(w.lines.includes(FIRST(8)), all);
  assert.doesNotMatch(all, /sample/i);
  assert.ok(!E.loadWording({ title: 'Wob' }, { count: 8, countLoaded: true }).lines.includes(FIRST(8)), 'loaded once: no line');
  assert.ok(E.loadWording({ title: 'Wob' }, { count: 9, countLoaded: false }).lines.includes(FIRST(9)), 'any count, 9 too (no longer only 8 and 10)');
  assert.ok(!E.loadWording({ title: 'Wob' }).lines.some(l => /^No sound with/.test(l)), 'no count known: no line');
  assert.equal(E.RUNG_LOAD_LINES, undefined, 'the setup load text is gone');
  assert.equal(E.minutesFor(2_400_000), 9, 'the default speed');
  assert.equal(E.minutesFor(2_400_000, 19), 5, 'the measured rate: 19 bytes per ms');
  assert.equal(E.minutesFor(2_400_000, 0), 9);
  assert.equal(E.backKindOf('Old_' + 'd'.repeat(32)), 'mine');
  assert.equal(E.backKindOf(INC_ID), 'mine');
  assert.equal(E.backKindOf(E.STOCK_BASS_FILE), 'library');
  assert.equal(E.backKindOf('../x'), null);
});

// ==== v1: the engine, installed with the fake device, host and UI ===============================
const INC_LIB = { loaded: true, presets: [{ part: 'bass', source: 'user', usesSamples: true, fileName: INC_FILE, name: 'INCEPTION' }], songs: [], roots: [] };
const incHost = {
  readLibraryBytes: async (_part, f) => (f === INC_FILE ? { bytes: new Uint8Array([60, 63]), root: 'user' } : null),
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
/** A real Orba (flags {}) with a Connect sound (INCEPTION) on this PC and a complete backup. */
async function harnessFor(box, { layout = 'single', hostExtra = {}, ...o } = {}) {
  box.h = await engineHarness({ flags: {}, library: INC_LIB, device: { t: { ports: { layout } } }, ...o, hostExtra: { ...incHost, ...BACKUP, ...hostExtra } });
  await settle();
  return box.h;
}
/** settings.orbaSeen of an Orba this app listed (B1): the fake device's layout and a content version. */
const SEEN_VERSION = 'a'.repeat(40);
const ORBA_SEEN = (o = {}) => ({ layout: 'single', contentVersion: SEEN_VERSION, at: '2026-12-01T10:00:00.000Z', ...o });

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
    assert.equal(E.verifyLabel('Bass1'), 'Check Bass1 on my Orba…');
    assert.match(E.busyEscText({ phase: 'checking', kind: 'verify' }), /^The check cannot be stopped\. It only reads\./);
    assert.equal(E.jobGoesOn({ phase: 'checking', kind: 'verify', current: { title: 'Bass1' } }), 'Checking Bass1 on the Orba goes on.');
  } finally { h.done(); }
});

test('engine v1: progress is written but never spoken; "Where am I" speaks once, and says the open dialog again (F8)', async () => {
  let release = null;
  const h = await engineHarness({
    sounds: [savedSound({ lastResult: 'stopped 3 of 10' }), soundRow('PcOnly', { installedAt: null, lastResult: null }, 'c')],
    transfer: scripted({ installAndVerify: async (t, s, o) => {
      o.onStep({ phase: 'write', file: { i: 1, n: 10 }, label: 'Sending sound file 1 of 9', bytesDone: 10, bytesTotal: 100 });
      o.onStep({ phase: 'write', file: { i: 2, n: 10 }, label: 'Sending sound file 2 of 9', bytesDone: 20, bytesTotal: 100 });
      return { ok: true };
    } }),
    confirm: o => (o.title.startsWith('Move') ? new Promise(r => { release = r; }) : true),
  });
  try {
    await h.run('addsound.select', { id: ID });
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
    // The Recycle Bin is offered only for a sound with no files on an Orba (SPEC 4.2): PcOnly here.
    await h.run('addsound.select', { id: `PcOnly_${'c'.repeat(32)}` });
    const trash = h.run('addsound.trash');
    await tick(520);   // past the say key's burst guard
    await h.run('addsound.say');
    assert.equal(h.statusLog.at(-1).t, 'Move PcOnly to the Recycle Bin? It is not on your Orba. You can make it again from its sound file.');
    assert.equal(E.TRASH_ON_ORBA_TEXT, undefined, 'C5: the on-the-Orba wording is gone (never reachable)');
    assert.equal(h.statusLog.at(-1).opts.speak, 'now');
    release(false);
    await trash;
  } finally { h.done(); }
});

test('engine v1: "Go back to the app" shows My sounds and focuses Put back once (F4, D7); the view sets the page size', async () => {
  let cb = null;
  const shown = [];
  const h = await engineHarness({ sounds: ['A1', 'A2', 'A3', 'A4'].map((s, i) => soundRow(s, {}, 'abcd'[i])), hostExtra: { onShowPutBack: f => { cb = f; return () => {}; } } });
  try {
    await settle();
    // D7 (SPEC 3.1): My sounds is the Sounds view in mode 'mine' (ctx.showSounds), never showView('addsound').
    h.ctx.showView = id => shown.push(`view:${id}`);
    h.ctx.showSounds = mode => shown.push(mode);
    assert.equal(typeof cb, 'function');
    cb();
    assert.deepEqual(shown, ['mine']);
    assert.equal(h.api.takeFocusTarget(), 'addsound.putBack');
    assert.equal(h.api.takeFocusTarget(), null, 'one shot');
    // v1 fix R: the target is the way back on screen. Here Put back cannot be offered (no single earlier
    // Bass is known, J), so the screen offers "Use the stock Bass now".
    h.store.set({ addSound: { ...h.A(), lastLoad: { title: 'A1', bassBefore: 'Old', backKind: null, decision: null, at: 1 } } });
    setBass(h.store, 'A1');
    cb();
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
    assert.match(bodyText(c), /what this app knows of your Orba and the checks before a change\./);
    assert.doesNotMatch(bodyText(c), /setup|first-time/i);
    const files = reports[0].files;
    assert.deepEqual(files.map(f => f.name), ['engine-log.txt', 'device-modes.txt', 'transfer-marker.json', 'my-sounds.json', 'checks-and-orba.json']);
    for (const f of files) { assert.match(f.name, /^[\w.-]{1,80}$/); assert.ok(f.text.length < 2e6); }
    const mine = files.find(f => f.name === 'my-sounds.json').text;
    assert.doesNotMatch(mine, /secret/);
    assert.match(mine, /\(left out\)/);
    // What this app knows of the Orba (B1, B3, D6) goes in; the setup state is gone.
    const known = JSON.parse(files.find(f => f.name === 'checks-and-orba.json').text);
    for (const k of ['orbaSeen', 'orbaChanged', 'connectSounds', 'loadedCountsBy', 'lastList', 'checklist', 'mockGates', 'realOrba']) assert.ok(Object.hasOwn(known, k), k);
    assert.ok(!Object.hasOwn(known, 'rungs') && !Object.hasOwn(known, 'inAppRungs'));
    assert.equal(known.realOrba, false, 'a simulated Orba without --mock-gates');
    assert.equal(known.orbaSeen.contentVersion.length, 40, 'the simulated Orba is listed already');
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
    assert.equal(h.A().panel, 'sounds', 'no setup panel: the sounds list first (P1)');
    assert.deepEqual(E.PANELS, ['sounds', 'checklist', 'help']);
    for (const id of ['panel', 'tick', 'keep', 'verify', 'stockNow', 'report', 'listOrba']) {
      const d = h.actions.get(`addsound.${id}`);
      assert.ok(d, id);
      assert.equal(d.external, false, id);
      assert.equal(d.noKey, true, id);
    }
    for (const id of ['rungVerify', 'rungInstall', 'rungStock', 'rungKnownLoad', 'rungLoad', 'rungHeard', 'rungNotRight', 'rungPutBack', 'rungReset', 'lookAgain']) {
      assert.equal(h.actions.get(`addsound.${id}`), undefined, `${id} is gone`);
    }
    assert.equal(h.actions.get('addsound.tick').burstMs, 800);
    assert.equal(h.A().checklist.gated, true, 'a real Orba: the checklist is enforced');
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

// ==== E1: ladder safety (review fixes A, B, C, D, E, G, H, I) =====================================
const { LEFTOVER_LOAD } = await import('../src/renderer/soundtransfer.js');
/** A scripted transfer's init that starts latched, as a marker or an earlier stop leaves it (10 s ago, no file open). */
const latchedInit = (reason, kind) => async t => { t.latch = reason; t.info = { kind, endedAt: Date.now() - 20000, fileMayBeOpen: false, reconnected: false }; return t.latch; };
const BOOMY = `Boomy_${'b'.repeat(32)}.artipreset`;   // a Connect sound whose short name also fits this app's id form
const BOOMY_LIB = { loaded: true, presets: [{ part: 'bass', source: 'user', usesSamples: true, fileName: BOOMY, name: 'Boomy' }], songs: [], roots: [] };
const boomyHost = { readLibraryBytes: async (_p, f) => (f === BOOMY ? { bytes: new Uint8Array([60, 63]), root: 'user' } : null), readUserSampleBytes: async () => null };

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

test('engine v1 E1-D: an unplug clears the tick, said once; the listing of the Orba is kept (same layout)', async () => {
  const box = { calls: [] };
  const h = await unlocked(box, { sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })] });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.load'), null);
    h.dev.emit('status', 'searching');
    await settle();
    assert.equal(h.A().checklist.tick.ticked, false);
    assert.equal(E.UNPLUG_TICK_TEXT, 'The Orba was unplugged. You are asked about the four things again before the next send or load.');
    assert.deepEqual(h.statusLog.filter(x => x.t === E.UNPLUG_TICK_TEXT).map(x => x.level), ['warn']);
    h.dev.emit('status', 'ready');
    h.dev.emit('status', 'searching');
    h.dev.emit('status', 'ready');
    await settle();
    assert.equal(h.statusLog.filter(x => x.t === E.UNPLUG_TICK_TEXT).length, 1, 'said once');
    assert.equal(h.api.whyNot('addsound.load'), E.TICK_TEXT);
    assert.equal(h.A().checklist.auto.find(i => i.id === 'orba').ok, true, 'the listing stays');
    await tick(820);   // the tick's own burst guard
    await h.run('addsound.tick');
    assert.equal(h.api.whyNot('addsound.load'), null);
  } finally { h.done(); }
});

test('engine v1 E1-G: leftover markers of Connect sounds name the right row and step (no setup step after a check)', async () => {
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN() }, bass: 'INCEPTION', marker: { kind: 'verify', presetName: INC_FILE, startedAt: 'then' },
    transfer: ladderTransfer(box, { init: latchedInit('The app was closed while a sound was being checked on the Orba.', 'verify') }) });
  try {
    // Its name also fits this app's id form, so the marker keeps both ids; the Connect one is the row in My sounds.
    assert.deepEqual([h.A().latch.rowId, h.A().latch.altId], [INC_FILE.replace(/\.artipreset$/, ''), INC_ID]);
    assert.ok(h.row(INC_ID), 'the Connect row is listed');
    assert.equal(h.A().latch.rung, undefined, 'no setup step');
    assert.deepEqual(h.A().recovery.steps.map(x => [x.text, x.state]), [[E.RECOVERY_TEXT.wait, 'done'], [E.RECOVERY_TEXT.check, 'now']]);
    await h.run('addsound.check');
    assert.equal(h.A().latchStopped, null);
    assert.equal(h.A().recovery, null, 'a check of a sound leaves nothing to finish');
  } finally { h.done(); }
  const box2 = { calls: [] };
  const h2 = box2.h = await engineHarness({ library: BOOMY_LIB, hostExtra: boomyHost, marker: { kind: 'install', presetName: BOOMY, startedAt: 'then' },
    transfer: ladderTransfer(box2, { init: latchedInit('The app was closed or reloaded while a sound was being sent.', 'install') }) });
  try {
    h2.api.ensureConnectScan();
    await settle();
    assert.equal(h2.row(`connect:${BOOMY}`)?.stateKey, 'connect');
    assert.equal(h2.A().recovery.steps.at(-1).text, 'Then press Send Boomy to my Orba.');
    await h2.run('addsound.check');
    assert.deepEqual(h2.A().recovery.next, { id: 'addsound.resume', args: { id: `connect:${BOOMY}` } });
  } finally { h2.done(); }
});

// ==== E2: keep, recovery, describe, space (review fixes F, J, K, L, M, N, O, P, T, U) ===============
/** The real Orba, listed by this app (orbaSeen, the same layout), with a backup and ticked: every gate is open. */
async function unlocked(box, { settings = {}, ...o } = {}) {
  const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN(), ...settings }, transfer: ladderTransfer(box), ...o });
  await h.run('addsound.tick');
  await settle();
  const notOk = h.A().checklist.auto.filter(i => !i.ok && i.id !== 'space');
  assert.deepEqual(notOk.map(i => i.id), [], JSON.stringify(notOk));
  assert.equal(h.A().checklist.tick.ticked, true);
  return h;
}
const BIG_ID = `Big_${'f'.repeat(32)}`;

test('engine v1 E2-F: the space count keeps what is on the Orba (a ledger by id), and the Recycle Bin never takes it out', async () => {
  // The engine (simulated Orba: the ledger lives in memory). SPEC 4.2 (A10, C5): a sound on the Orba never goes
  // to the Recycle Bin (without the PC copy the app could never check or remove its files); one that was
  // never sent does, and its bytes were never counted.
  const pcOnly = soundRow('PcOnly', { installedAt: null, lastResult: null }, 'c');
  const h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), pcOnly] });
  try {
    await settle();
    assert.equal(h.A().checklist.spaceUsed, 9000);
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.trash'), E.TRASH_ON_ORBA_WHY);
    const n = h.confirms.length;
    await h.run('addsound.trash');
    await settle();
    assert.equal(h.confirms.length, n, 'no confirm opens for a refused press');
    assert.ok(h.row(ID), 'still in My sounds');
    assert.equal(h.A().checklist.spaceUsed, 9000);
    await h.run('addsound.select', { id: pcOnly.id });
    assert.equal(h.api.whyNot('addsound.trash'), null);
    assert.equal(await h.run('addsound.trash'), true);
    await settle();
    assert.equal(h.row(pcOnly.id), undefined, 'gone from My sounds');
    assert.equal(bodyText(h.confirms.at(-1)), 'It is not on your Orba. You can make it again from its sound file.');
    assert.equal(h.A().checklist.spaceUsed, 9000, 'its bytes were never counted');
  } finally { h.done(); }
  // Pure: the ledger plus the listed rows not in it, each id once; a Connect sound the app finished counts too.
  const on = { ...ROW(), id: ID, stateKey: 'onorba' };
  const other = `connect:Other_${'a'.repeat(32)}.artipreset`;
  assert.equal(E.spaceUsed([on]), 1_000_000);
  assert.equal(E.spaceUsed([on], { ledger: { [ID]: 1_000_000 } }), 1_000_000, 'a row in the ledger is counted once');
  assert.equal(E.spaceUsed([on, on]), 1_000_000, 'the same id listed twice is counted once');
  assert.equal(E.spaceUsed([on], { ledger: { [ID]: 1_000_000, [BIG_ID]: 2_000_000 } }), 3_000_000, 'a sound moved to the Recycle Bin still counts');
  assert.equal(E.spaceUsed([], { ledger: { [other]: 5e6 } }), 5e6, 'a Connect sound this app finished');
  assert.deepEqual(E.cleanLedger({ '../x': 5, [ID]: -1, [BIG_ID]: 'x', [INC_ID]: 7 }), { [INC_ID]: 7 });
  assert.equal(E.preflightItems(state(), { ledger: { [BIG_ID]: 150e6 }, ticked: true }).auto.find(i => i.id === 'space').label, 'Your sounds use 150.0 MB of 200 MB on your Orba');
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
  // 199.995 MB in the ledger = under 200 MB; this sound's 9000 bytes would pass it.
  const h = await unlocked(box, { settings: { onOrbaBytes: { [BIG_ID]: 199_995_000 } }, sounds: [pc] });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(h.row(ID).stateKey, 'pc');
    assert.equal(h.api.whyNot('addsound.resume'), null, 'under the limit until this sound is added');
    const n = h.confirms.length;
    await h.run('addsound.resume');
    assert.equal(h.confirms.length, n, 'refused before the confirm');
    assert.deepEqual(h.A().job.error, { text: 'This sound would take your sounds on your Orba over 200 MB (they use 200.0 MB now). Nothing was sent.', next: 'Make a shorter sound.' });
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
  const leak = "Error invoking remote method 'audio:openListed': Error: EBUSY: resource busy or locked, open 'C:\\Users\\Anna\\Music\\Private demo for Anna.wav'";
  const reports = [];
  const h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: scripted(), hostExtra: {
    saveReport: async o => { reports.push(o); return { dir: 'x' }; },
  } });
  try {
    await settle();
    h.ctx.host.sounds.update = async () => { throw new Error("ENOENT: no such file or directory, lstat 'C:\\Users\\Anna\\AppData\\Roaming\\orba2-studio\\sounds\\Bass1_x'"); };
    // D8: no Windows file window ("Other file…" and audio:open are gone); a dropped file that is not audio,
    // named for a private recording: its name never reaches the log.
    assert.equal(h.actions.get('addsound.pick'), undefined);
    await h.run('addsound.drop', { name: 'Private demo for Anna.wav', size: 8, bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) });
    await settle();
    assert.equal(h.statuses.at(-1), 'This file could not be read as audio.');
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');   // its loadedAt cannot be written
    assert.equal(await h.run('addsound.report'), true);
    const log = reports[0].files.find(f => f.name === 'engine-log.txt').text;
    assert.doesNotMatch(log, /Private demo|Anna|C:\\|Users/);
    assert.match(log, /read the chosen file: /);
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
    assert.match(E.describeState({ ...h.store.get(), ui: { view: 'sounds', soundsMode: 'mine' } }), /Next: press Keep Bass1, or Use the stock Bass now\.$/);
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
  assert.deepEqual(E.BACK_WAYS, ['putBack', 'stock'], 'the setup ways back are gone (P1)');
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
  const here = (a, device = {}) => E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, ...state({ device, addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Kick' }, ...a } }) });
  const kick = (o = {}) => ({ ...ROW({ title: 'Kick' }), id: `Kick_${'a'.repeat(32)}`, ...o });
  // After a send: the sound is on the Orba.
  assert.equal(here({ mySounds: [kick({ stateKey: 'onorba' })], selected: kick().id }), 'My sounds. New sound 3 of 3, Use Kick as your Bass. Sound Kick, note A1, 9 sound files. Next: press Use Kick as my Bass.');
  // After Keep (or any decision): it is the Bass.
  const kept = here({ mySounds: [kick({ stateKey: 'bass' })], lastLoad: { title: 'Kick', bassBefore: 'Epic', decision: 'kept' } }, { state: { bassName: 'Kick' } });
  assert.equal(kept, 'My sounds. Kick is your Bass sound. Sound Kick, note A1, 9 sound files. Next: press Add another sound.');
  // Undecided: step 5.
  const undecided = here({ mySounds: [kick({ stateKey: 'bass' })], lastLoad: { title: 'Kick', bassBefore: 'Epic', backKind: 'library', decision: null } }, { state: { bassName: 'Kick' } });
  assert.equal(undecided, 'My sounds. Kick is your Bass now. Next: press Keep Kick, or Put Epic back.');
  assert.match(E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', decision: null } } }), /^My sounds\. Wob is your Bass now\. Next:/);
  // Stopped part way, and saved but not sent: the shown button in My sounds.
  assert.match(here({ mySounds: [kick({ stateKey: 'stopped' })] }), /New sound 2 of 3, Finish sending Kick\..*Next: press Finish sending Kick\.$/);
  assert.match(here({ mySounds: [kick({ stateKey: 'pc' })] }), /New sound 2 of 3, Put Kick on your Orba\..*Next: press Send Kick to my Orba\.$/);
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
  // B2: once Put back was refused that way, the stock Bass is the way back (Put back is not offered again).
  const want = 'The copy of Old on this PC could not be read. Nothing was loaded. Use the stock Bass instead.';
  for (const before of [null, 'check']) {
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
      if (before) h2.store.set({ addSound: { ...h2.A(), job: { phase: 'idle', kind: before, progress: null, current: null, stopRequested: false, error: null } } });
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
      assert.equal(h2.api.whyNot('addsound.putBack'), 'The copy of Old on this PC could not be read. Use the stock Bass now.');
      assert.equal(h2.api.whyNot('addsound.stockNow'), null);
      assert.equal(h2.A().backWay, 'stock');
    } finally { h2.done(); }
  }
});

// ==== redesign step 2: E1 (say-hook), E5 (Check again), E6 (Look again) ==============================
test('engine E1: setWhere hands addsound.say the view\'s own line while My sounds is the screen (D7: the Sounds view in mode mine); an open confirm still comes first; off() ends it', async () => {
  const h = await engineHarness({ sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: scripted() });
  try {
    await settle();
    const say = () => h.actions.get('addsound.say').run();   // straight to the run: past the key's burst guard
    const last = () => h.statusLog.at(-1);
    const LINE = 'My sounds, page 1 of 1, 1 sound. Press Enter to add a sound. Press a sound to open it.';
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
    // D7: the grid of every sound (mode 'all') is not My sounds: still the engine's own words.
    h.store.set({ ui: { view: 'sounds', soundsMode: 'all' } });
    await settle();
    await h.run('addsound.say');
    assert.deepEqual(last(), { t: 'Sounds screen.', level: 'info', opts: { speak: 'now' } });
    assert.equal(asked, 0);
    // My sounds is the screen: the view's line, spoken now.
    h.store.set({ ui: { view: 'sounds', soundsMode: 'mine' } });
    await settle();
    say();
    assert.deepEqual(last(), { t: LINE, level: 'info', opts: { speak: 'now' } });
    assert.equal(asked, 1);
    // A confirm is open: the confirm is said again, never the screen under it.
    h.ctx.ui.confirmOpen = () => ({ title: 'List what is on your Orba?', text: 'List what is on your Orba? The app only reads.' });
    say();
    assert.deepEqual(last(), { t: 'List what is on your Orba? The app only reads.', level: 'info', opts: { speak: 'now' } });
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
    assert.match(last().t, /^My sounds\./);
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
    assert.ok(!h.A().mySounds.some(r => r.source === 'connect'), 'no Connect sound yet');
    // A Connect sound is put in the Artiphon folder while the app runs.
    disk = { presets: structuredClone(INC_LIB.presets), songs: [], roots: [] };
    h.api.ensureConnectScan();
    await settle();
    assert.ok(!h.A().mySounds.some(r => r.id === INC_ID), 'the library read at start is the one scanned again');
    assert.equal(scans, 0);
    assert.equal(typeof h.api.rescanLibrary, 'function');
    assert.equal(await h.api.rescanLibrary(), true);
    assert.equal(scans, 1);
    assert.equal(h.store.get().library.loaded, true, 'stored as app.js stores it at start');
    assert.deepEqual(h.store.get().library.presets, INC_LIB.presets);
    assert.ok(h.A().mySounds.some(r => r.id === INC_ID && r.source === 'connect'), 'the Connect sounds were read before it returned');
    await settle();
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
// The view's own rules (which screen, which press, Esc, focus) are model tests now: mysounds-model.test.mjs.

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
  assert.equal(V.step4NextLabel(V.step4Side({ next: { id: 'addsound.resume', args: { id: 'connect:x' } } }), [{ id: 'connect:x', title: 'Boomy', source: 'connect' }]), 'Send Boomy to my Orba…');
  assert.equal(V.step4Side({ next: { id: 'addsound.resume', args: {} } }), null, 'only a press for a named row');
  // A load's way back (step 5's) is in neither, and no setup press takes Send's place any more (P1).
  for (const id of ['addsound.putBack', 'addsound.keep', 'addsound.stockNow', 'addsound.rungInstall']) {
    assert.equal(V.step4Next({ next: { id, args: {} } }), null, id);
    assert.equal(V.step4Side({ next: { id, args: {} } }), null, id);
  }
  // FINISH on screen and one Finish press per row: tested on screenFor in mysounds-model.test.mjs.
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

test('view v1 fix R: "Go back to the app" focuses the way back the close question named; My sounds is not shown again when it is the screen (D7)', async () => {
  // The pure rule and the reminder.
  assert.equal(E.focusTargetFor('stock'), 'addsound.stockNow');
  assert.equal(E.focusTargetFor('putBack'), 'addsound.putBack');
  assert.equal(E.focusTargetFor('answerFirst'), 'addsound.putBack', 'the setup ways back are gone (P1)');
  assert.equal(E.focusTargetFor(null), 'addsound.putBack');
  const kick = { title: 'Kick', bassBefore: 'Old', decision: null };
  assert.equal(E.remindText(kick, 'putBack'), 'Kick is still your Bass sound. Keep it, or put Old back.');
  assert.equal(E.remindText(kick, 'stock'), 'Kick is still your Bass sound. Keep it, or press Use the stock Bass now.');
  // On a real Orba (listed and ticked): Bass1 is loaded, and Old is the way back.
  let cb = null;
  const shown = [];
  const box = { calls: [] };
  const h = await unlocked(box, { bass: 'Old', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' }), OLD], hostExtra: { onShowPutBack: f => { cb = f; return () => {}; } } });
  try {
    h.ctx.showView = id => shown.push(`view:${id}`);
    h.ctx.showSounds = mode => shown.push(mode);
    await h.run('addsound.select', { id: ID });
    assert.equal(await h.run('addsound.load'), true);
    await settle();
    assert.equal(h.A().backWay, 'putBack');
    cb();
    assert.equal(h.api.takeFocusTarget(), 'addsound.putBack');
    assert.deepEqual(shown, ['mine']);
    // The Sounds view in mode 'all' (the grid) is not My sounds: it is opened.
    h.store.set({ ui: { ...(h.store.get().ui || {}), view: 'sounds', soundsMode: 'all' } });
    cb();
    assert.deepEqual(shown, ['mine', 'mine']);
    assert.equal(h.api.takeFocusTarget(), 'addsound.putBack');
    // My sounds is the screen already: it is not mounted again (that would drop the focus).
    h.store.set({ ui: { ...(h.store.get().ui || {}), view: 'sounds', soundsMode: 'mine' } });
    cb();
    assert.equal(h.api.takeFocusTarget(), 'addsound.putBack');
    assert.deepEqual(shown, ['mine', 'mine'], 'not shown again');
    // Put back cannot run (the battery): the stock Bass, which the screen shows in its place.
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 40 } } });
    await settle();
    assert.equal(h.A().backWay, 'stock');
    cb();
    assert.equal(h.api.takeFocusTarget(), 'addsound.stockNow');
    // Which spot "Go back to the app" focuses (goBack / goBackSpot) is tested in mysounds-model.test.mjs.
  } finally { h.done(); }
});

// ---- the final fix pass: the skeptics' open items --------------------------------------------------
test('engine v1 final O: a check of a sound that leaves the Orba read-only (nothing latched) says to restart the app, and every refused press says so until control is back', async () => {
  const ANOMALY = 'The Orba answered Active part with an unexpected reply. Control is paused to be safe.';
  const RO = `Read-only right now: ${ANOMALY.replace(/\.$/, '')}.`;
  assert.deepEqual(E.noControlVerify(null), { text: 'The Orba answered, but control did not come back.', next: E.RESTART_TEXT });
  assert.equal(E.RESTART_TEXT, 'Close the app and start it again.');
  assert.deepEqual(E.noControlVerify('r13a'), E.noControlVerify(null), 'no setup step is named (P1)');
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
  // A real Orba (listed, the checklist enforced): the same text, and no setup step is named.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: { orbaSeen: ORBA_SEEN() }, sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], transfer: ladderTransfer(box2, {
    verifyOnOrba: async (t, sound) => { box2.calls.push(['verify', sound.presetName]); return { ok: true, verified: Array.from({ length: 10 }, (_, i) => `f${i}`), mode: 'observe' }; },
  }) });
  try {
    await h2.run('addsound.select', { id: ID });
    assert.equal(h2.api.whyNot('addsound.verify'), null, 'a check needs neither the tick nor the backup');
    await h2.run('addsound.verify');
    await settle();
    assert.deepEqual(box2.calls.at(-1), ['verify', PRESET]);
    assert.deepEqual(h2.A().job.error, { text: 'The Orba answered, but control did not come back.', next: E.RESTART_TEXT });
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
  // DECIDE's use of stockStep5Text is tested on screenFor in mysounds-model.test.mjs.
});

test('engine v1 final P: "Where am I" names the press that is on screen when another sound is chosen, and a sound that did not work is not step 4', () => {
  const here = a => E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, ...state({ addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Kick' }, ...a } }) });
  const kick = (o = {}) => ({ ...ROW({ title: 'Kick' }), id: `Kick_${'a'.repeat(32)}`, ...o });
  const other = { ...ROW({ title: 'Other' }), id: `Other_${'b'.repeat(32)}`, stateKey: 'onorba' };
  // Kick was sent (and chosen); the user then chose Other: step 5's button is "Use Other as my Bass…".
  // The one-step USE screen's button names the draft's own sound and chooses that row itself (E2).
  assert.equal(here({ mySounds: [kick({ stateKey: 'onorba' }), other], selected: other.id }),
    'My sounds. New sound 3 of 3, Use Kick as your Bass. Sound Kick, note A1, 9 sound files. Next: press Use Kick as my Bass.');
  assert.match(here({ mySounds: [kick({ stateKey: 'onorba' }), other], selected: kick().id }), /Next: press Use Kick as my Bass\.$/);
  assert.match(here({ mySounds: [kick({ stateKey: 'onorba' })], selected: null }), /Next: press Use Kick as my Bass\.$/);
  // A sound that did not work on the Orba: said as it is, and the next step is another file.
  assert.equal(here({ mySounds: [kick({ stateKey: 'failed' })] }), 'My sounds. Kick did not work on your Orba. Sound Kick, note A1, 9 sound files. Next: press Add another sound.');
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
  // The new screen order (RUN, STOP, ANSWER, DECIDE) is tested on screenFor in mysounds-model.test.mjs.
  // "Where am I": an undecided load comes before finishing the stopped sound, once the latch is clear.
  const where = a => E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, device: { state: { bassName: 'New1' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'New1', bassBefore: 'Epic', backKind: 'library', decision: null }, ...a } });
  assert.equal(where({ recovery: linger }), 'My sounds. New1 is your Bass now. Next: press Keep New1, or Put Epic back.');
  assert.match(where({ recovery: latched, latchStopped: 'Sending Xsnd stopped early.' }), /Next: Press Check the Orba\.$/, 'while latched, the stop first');
  assert.match(E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, addSound: { draft: { phase: 'empty' }, recovery: linger } }), /Next: Then press Finish sending for Xsnd\.$/, 'nothing undecided: the stopped sound');
});

test('pre-run 2: stop texts name the press that is there; the click guard ends a second after the last click', () => {
  const stop = E.plainError(Object.assign(new Error('Stopped: you asked to stop.'), { kind: 'cancel' }));
  assert.equal(stop.next, 'Press Finish sending in My sounds to send the rest.');
  // The setup's own stop text is gone with the setup (P1): no "Setup N" anywhere in the engine's words.
  const engineSrc = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  assert.doesNotMatch(engineSrc, /Press Setup \d|\bSetup \d\b/);
  const ui = readFileSync(new URL('../src/renderer/ui.js', import.meta.url), 'utf8');
  assert.match(ui, /export const inClickBurst = \(\) => \{ const now = performance\.now\(\); return clickTimes\.filter\(t => now - t <= 1000\)\.length >= 3; \};/);
});

// ---- round 4 fixes (engine) ---------------------------------------------------------------------------
const liveEnvOf = h => ({ whyNot: (id, a) => h.api.whyNot(id, a), isEnabled: id => h.actions.isEnabled(id), selectedRow: () => h.api.selectedRow?.() || null,
  claimed: () => null, takenBy: () => null, rangeText: '', flags: {}, now: Date.now() });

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

test('round 4 F7, F8, F13: the not-answering Orba, a load the app was closed in, Hear it (F5 and F10 went with the setup in P1)', () => {
  const src = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  for (const gone of ['toneFailedReason', 'rungSteps', 'INCEPTION_AGAIN_TEXT']) assert.equal(E[gone], undefined, gone);
  assert.doesNotMatch(src, /inAppRungs|testToneFailed/, 'no setup state is read or reported');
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
 * notifies once per microtask, as the view paints).
 */
function firstIdleScreens(h) {
  const keys = [];
  let was = 'idle';
  const off = h.store.subscribe(s => {
    const phase = s.addSound?.job?.phase || 'idle';
    if (phase === 'idle' && was !== 'idle') keys.push(V.screenFor(s, { place: 'flow' }, liveEnvOf(h)).key);
    was = phase;
  });
  return { keys, off };
}

test('round 7 L2: the first screen after a send is already the next step (never the one before it for a moment); no setup screen comes first (P1)', async () => {
  const box = { calls: [] }, loads = [];
  // A real Orba, listed and ticked: no setup in front of the first sound.
  const h = await unlocked(box, { actionsExtra: soundLoadFake(loads) });
  const seen = firstIdleScreens(h);
  try {
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 'send');
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    // The send: USE at once, never SEND ("Send Wob to my Orba…") again.
    assert.deepEqual(seen.keys, ['use']);
    assert.equal(h.A().mySounds.find(r => r.title === 'Wob')?.stateKey, 'onorba');
  } finally { seen.off(); h.done(); }
});

// ==== P1: the new safety (SPEC 4.3, 4.5, 5.1, 5.4-5.6) ===================================================
const { MockTransport, MOCK_CONTENT_VERSION } = await import('../src/core/mock.js');
const { mockStoreSounds, mockConnectSound } = await import('../src/core/mockconnect.js');
const { planUserPresetInstall } = await import('../src/core/install.js');
const { SET: FILE_SET } = await import('../src/core/files.js');
const frameIs = (group, param) => p => p[0] === FILE_SET && p[1] === group && ((p[2] << 8) | p[3]) === param;
const OPEN_WRITE = frameIs(0x09, 0x0001), DELETE_FILE = frameIs(0x09, 0x0003), MKDIR = frameIs(0x09, 0x0008), ASSIGN = frameIs(0x03, 0x0027), SELECT = frameIs(0x03, 0x0022);
/** The frames that change something on the Orba: OpenForWrite, delete, new folder, Assign, Select. */
const changing = frames => frames.filter(p => OPEN_WRITE(p) || DELETE_FILE(p) || MKDIR(p) || ASSIGN(p) || SELECT(p));
/** One generated sound (Mock1, real bytes) as host.sounds keeps it, and its sound files. */
const [MS] = mockStoreSounds(1);
const MS_PRESET = `${MS.id}.artipreset`;
const MS_SAMPLES = Object.fromEntries(MS.samples.map(x => [x.name, x.bytes]));
const msRow = (manifest = {}) => ({ id: MS.id, presetName: MS_PRESET, presetBytes: MS.presetBytes, poolFolder: MS.poolFolder, manifest: { ...structuredClone(MS.manifest), ...manifest } });
const ON = { installedAt: '2026-12-01T10:00:00.000Z', lastResult: 'on the Orba' };
/** A simulated Orba (port layout 'single'), with Mock1's files on it unless asked not to. */
function simOrba({ withSound = true } = {}) {
  const t = new MockTransport({ layout: 'single', files: { latencyMs: 0 } });
  if (withSound) {
    const plan = planUserPresetInstall({ part: 'bass', presetName: MS_PRESET, presetBytes: MS.presetBytes, samples: new Map(MS.samples.map(x => [x.name, x.bytes])) });
    for (const w of plan.wavs) t.fs.addFile(w.dir, w.name, w.bytes);
    t.fs.addFile(plan.preset.dir, plan.preset.name, plan.preset.bytes);
  }
  return t;
}
/** The fake device over that simulated Orba: its hold is a session as OrbaDevice.holdForFiles gives one. */
const simDevice = t => ({
  t,
  async holdForFiles() {
    let done = false;
    return {
      transport: { request: (p, o) => (done ? Promise.reject(new Error('The hold on the Orba has ended; nothing was sent.')) : t.request(p, o)) },
      release: async () => { done = true; return { mode: 'control', modeReason: '' }; },
    };
  },
});
/** The host's read of Mock1 with its sound files (the fake store keeps none). */
const withFiles = h => { const read = h.ctx.host.sounds.read; h.ctx.host.sounds.read = async id => ({ ...(await read(id)), samples: id === MS.id ? MS_SAMPLES : {} }); return h; };
const OTHER_VERSION = '0'.repeat(40);
const orbaOk = h => h.A().checklist.auto.find(i => i.id === 'orba').ok;

test('P1 orba (B1, 5.4): another content version stops a finish, a load and a check before any OpenForWrite, Assign or Select; the orba item then fails', async () => {
  for (const [act, manifest] of [['addsound.resume', {}], ['addsound.load', ON], ['addsound.verify', ON]]) {
    const t = simOrba({ withSound: act !== 'addsound.resume' });
    const box = { calls: [] };
    // The real transfer on a simulated Orba; the app listed this Orba with another version (an update since).
    const h = withFiles(await unlocked(box, { transfer: null, device: simDevice(t), sounds: [msRow(manifest)], settings: { orbaSeen: ORBA_SEEN({ contentVersion: OTHER_VERSION }) } }));
    try {
      await h.run('addsound.select', { id: MS.id });
      assert.equal(h.api.whyNot(act, { id: MS.id }), null, `${act}: every gate is open before the session`);
      const n0 = t.requests.length;
      await h.run(act, { id: MS.id });
      await settle();
      const sent = t.requests.slice(n0);
      assert.ok(sent.length > 0, `${act}: the session ran (the version was read)`);
      assert.deepEqual(changing(sent), [], `${act}: no OpenForWrite, delete, folder, Assign or Select`);
      assert.deepEqual(h.A().job.error, { text: E.ORBA_TEXT, next: E.ORBA_NEXT }, act);
      assert.equal(h.A().latchStopped, null, `${act}: a refusal, not a stop`);
      assert.equal(h.marker, null, `${act}: no marker left`);
      assert.equal(h.api.orba().changed, true, act);
      assert.equal(orbaOk(h), false, act);
      assert.equal(h.api.whyNot(act, { id: MS.id }), E.ORBA_WHY, `${act}: refused before any session now`);
      assert.equal(h.api.whyNot('addsound.listOrba'), null, 'the listing is the way on');
      const n1 = t.requests.length;
      await h.run(act, { id: MS.id });
      assert.equal(t.requests.length, n1, `${act}: a second press does not reach the Orba`);
      assert.ok(!h.updates.some(([id, p]) => id === MS.id && ('failedAt' in p || 'unclearAt' in p)), `${act}: never "did not work"`);
    } finally { h.done(); }
  }
});

test('P1 listing (4.3): List what is on my Orba… asks first, only reads, records this Orba (orbaSeen) and clears the changed mark; the result says what it found', async () => {
  assert.ok(V.HOLDS_PRESSES.has('addsound.listOrba'), 'the view holds its press while it runs');
  const src = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function checkOrba()'), src.indexOf('// ---- F3: the checklist'));
  assert.ok(body.indexOf('confirmHere(') > 0 && body.indexOf('confirmHere(') < body.indexOf('transfer.listOnOrba('), 'its own confirm comes before the session');
  const t = simOrba();
  let yes = true;
  const box = { calls: [] };
  const h = withFiles(await harnessFor(box, { transfer: null, device: simDevice(t), settings: {}, sounds: [msRow(ON)], confirm: () => yes }));
  try {
    assert.equal(h.api.orba().seen, null, 'a real run that never listed');
    assert.deepEqual(h.A().checklist.auto.find(i => i.id === 'orba'), { id: 'orba', label: E.ORBA_LABEL, ok: false, detail: 'Not listed yet.', why: E.ORBA_WHY, needsFor: { ...E.NEEDS_FOR.orba } });
    await h.run('addsound.select', { id: MS.id });
    assert.equal(h.api.whyNot('addsound.load', { id: MS.id }), E.ORBA_WHY);
    assert.equal(h.api.whyNot('addsound.verify', { id: MS.id }), E.ORBA_WHY);
    assert.equal(h.api.whyNot('addsound.listOrba'), null, 'needs neither the tick, the backup nor the orba item');
    // Not now: nothing is read.
    yes = false;
    const n0 = t.requests.length;
    await h.run('addsound.listOrba');
    assert.equal(t.requests.length, n0, 'cancelled: nothing read');
    assert.ok(h.statuses.includes('Cancelled. Nothing was read.'));
    const c = h.confirms.at(-1);
    assert.deepEqual([c.title, bodyText(c), c.confirmLabel, c.cancelLabel], ['List what is on your Orba?', E.LIST_CONFIRM.lines.join(' '), 'List it', 'Not now']);
    yes = true;
    assert.equal(await h.run('addsound.listOrba'), true);
    const sent = t.requests.slice(n0);
    assert.ok(sent.length > 0);
    assert.deepEqual(changing(sent), [], 'it only reads');
    assert.equal(sent.filter(p => p[0] === FILE_SET && p[1] === 0x03).length, 0, 'no app SET');
    const seen = h.api.orba().seen;
    assert.deepEqual({ ...seen, at: null }, { layout: 'single', contentVersion: MOCK_CONTENT_VERSION, at: null });
    assert.deepEqual(h.store.get().settings.orbaSeen, seen, 'kept in settings');
    assert.equal(h.api.orba().changed, false);
    assert.equal(orbaOk(h), true);
    assert.ok(h.statuses.includes('This app now knows your Orba. If it was updated, the first load of each size of sound warns you again. Listed just now: 1 of your sounds is on your Orba.'), h.statuses.slice(-3).join(' | '));
    assert.equal(h.A().lastList.version, MOCK_CONTENT_VERSION);
    assert.deepEqual(h.A().lastList.rows.find(r => r.id === MS.id)?.result, 'all');
    assert.ok(h.busy.includes(E.LISTING_TITLE));
    assert.equal(h.busy.at(-1), null);
    assert.equal(h.marker, null, 'a listing writes no marker');
    assert.equal(h.A().job.phase, 'idle');
    assert.equal(h.api.whyNot('addsound.verify', { id: MS.id }), null, 'a check is open now (no tick needed)');
    // Again: nothing new to know.
    const k = h.statuses.length;
    assert.equal(await h.run('addsound.listOrba'), true);
    assert.ok(h.statuses.slice(k).includes('Listed just now: 1 of your sounds is on your Orba.'));
    assert.ok(!h.statuses.slice(k).some(x => /now knows your Orba/.test(x)));
  } finally { h.done(); }
});

test('P1 orba (B1): another port layout is another Orba until it is listed; a stopped listing latches and records nothing', async () => {
  const box = { calls: [] };
  const h = await harnessFor(box, { layout: 'multi', settings: { orbaSeen: ORBA_SEEN() }, sounds: [savedSound(ON)], transfer: ladderTransfer(box, {
    listOnOrba: async (t, rows, o) => {
      box.calls.push(['list', rows.map(r => r.id), o.consent.kind]);
      return { version: SEEN_VERSION, complete: true, rows: rows.map(r => ({ id: r.id, result: r.id === ID ? 'all' : 'none' })), unnamedFolders: 2 };
    },
  }) });
  try {
    const item = h.A().checklist.auto.find(i => i.id === 'orba');
    assert.equal(item.ok, false);
    assert.match(item.detail, /^Changed since .*2026\.$/);
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.load'), E.ORBA_WHY);
    assert.equal(await h.run('addsound.listOrba'), true);
    assert.ok(box.calls.at(-1)[1].includes(ID));
    assert.equal(box.calls.at(-1)[2], 'list');
    assert.deepEqual({ ...h.api.orba().seen, at: null }, { layout: 'multi', contentVersion: SEEN_VERSION, at: null });
    assert.equal(orbaOk(h), true);
    assert.ok(h.statuses.includes('This app now knows your Orba. If it was updated, the first load of each size of sound warns you again. Listed just now: 1 of your sounds is on your Orba. 2 sound folders on your Orba are not in My sounds.'));
  } finally { h.done(); }
  // A listing that stops part way: latched (Check the Orba), the Orba is not recorded.
  const stop = 'Listing what is on your Orba stopped early: the Orba stopped answering.';
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: {}, sounds: [savedSound(ON)], transfer: ladderTransfer(box2, {
    listOnOrba: async t => { t.latch = stop; t.info = { kind: 'list', endedAt: Date.now(), fileMayBeOpen: false, reconnected: false }; throw Object.assign(new Error('ReadFile: no reply'), { kind: 'timeout', details: { stopped: 'the Orba stopped answering' } }); },
  }) });
  try {
    await h2.run('addsound.listOrba');
    assert.equal(h2.A().latchStopped, stop);
    assert.equal(h2.api.orba().seen, null);
    assert.deepEqual(h2.A().recovery.next, { id: 'addsound.check', args: {} });
    assert.equal(h2.A().recovery.steps.length, 2, 'nothing to finish after the check');
    assert.match(h2.A().job.error?.text || '', /stopped answering/);
  } finally { h2.done(); }
});

test('P1 way back (B2, 4.5): a Put back refused by the version offers the stock Bass; an Orba not listed offers it at once; a library way back is not affected', async () => {
  // (1) Put Old back is refused inside its session (another content version): the stock Bass is the way back.
  const box = { calls: [] }, loads = [];
  let n = 0;
  const h = await unlocked(box, { bass: 'Old', sounds: [savedSound(ON), OLD], actionsExtra: soundLoadFake(loads), transfer: ladderTransfer(box, {
    loadAfterVerify: async (t, sound) => {
      box.calls.push(['load', sound.presetName]);
      if (n++ === 0) { t.opts.onAssignSent(sound.presetName); setBass(box.h.store, sound.title); return { ok: true, bassBefore: 'Old', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'control' }; }
      throw Object.assign(new Error('refused: the content version of your Orba is not the one this app knows; nothing was written or loaded'), { kind: 'version', details: { assignSent: false } });
    },
  }) });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(await h.run('addsound.load'), true);
    await settle();
    assert.equal(h.A().backWay, 'putBack');
    assert.equal(h.api.whyNot('addsound.stockNow'), 'Put Old back is ready. Use that.');
    await h.run('addsound.putBack');
    await settle();
    assert.deepEqual(box.calls.at(-1), ['load', OLD.presetName], 'the Put back session ran');
    assert.equal(h.A().lastLoad.decision, null, 'still undecided');
    assert.equal(h.api.orba().changed, true);
    assert.equal(h.api.whyNot('addsound.putBack'), E.ORBA_WHY);
    assert.equal(h.api.whyNot('addsound.stockNow'), null);
    assert.equal(h.A().backWay, 'stock');
    assert.equal(h.pending.at(-1)?.way, 'stock', 'the close question names it');
    assert.ok(!h.updates.some(([id, p]) => id === OLD.id && 'failedAt' in p), 'a refusal is never "did not work"');
    assert.equal(await h.run('addsound.stockNow'), true);
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    assert.equal(h.A().lastLoad.decision, 'putBack');
  } finally { h.done(); }
  // (2) An Orba this app has not listed: Put back would be refused, so the stock Bass is offered at once.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: {}, bass: 'Bass1', sounds: [savedSound({ ...ON, loadedAt: 'y', bassBefore: 'Old', backRef: OLD.id, keptAt: null }), OLD], transfer: ladderTransfer(box2) });
  try {
    const ll = h2.A().lastLoad;
    assert.deepEqual([ll?.backKind, ll?.decision], ['mine', null]);
    assert.equal(h2.api.whyNot('addsound.putBack'), E.ORBA_WHY);
    assert.equal(h2.api.whyNot('addsound.stockNow'), null);
    assert.equal(h2.A().backWay, 'stock');
    const k = box2.calls.length;
    await h2.run('addsound.putBack');
    assert.equal(box2.calls.length, k, 'no session');
  } finally { h2.done(); }
  // (3) A way back from the Artiphon library needs no listing: Put back stays.
  const LIB_FILE = `1981_${'2e7c0249d3f44ff5b098ddb16506e3ec'}.artipreset`;
  const box3 = { calls: [] };
  const h3 = await harnessFor(box3, { settings: {}, bass: 'Bass1', sounds: [savedSound({ ...ON, loadedAt: 'y', bassBefore: '1981 Bass', backRef: LIB_FILE, keptAt: null })], transfer: ladderTransfer(box3) });
  try {
    assert.equal(h3.A().lastLoad?.backKind, 'library');
    assert.equal(h3.api.orba().item.ok, false);
    assert.equal(h3.api.whyNot('addsound.putBack'), null);
    assert.equal(h3.api.whyNot('addsound.stockNow'), 'Put 1981 Bass back is ready. Use that.');
    assert.equal(h3.A().backWay, 'putBack');
  } finally { h3.done(); }
});

test('P1 B3 (5.5): "did not work" only after the assign with an error, no answer or another name; never for a refusal or an unplug (unclear); a pass clears the marks', async () => {
  const at = '2026-12-02T10:00:00.000Z';
  assert.deepEqual(E.loadRecord({ ok: true, at }), { failedAt: null, failedWhy: null, unclearAt: null, loadedAt: at, lastBassAt: at });
  assert.deepEqual(E.loadRecord({ ok: true, isConnect: true, at }), { failedAt: null, failedWhy: null, unclearAt: null, loadedAt: at, lastBassAt: at, checkedAt: at });
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, at }), { failedAt: at, failedWhy: 'error' });
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, noAnswer: true, at }), { failedAt: at, failedWhy: 'noAnswer' });
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, answeredAfter: false, at }), { failedAt: at, failedWhy: 'noAnswer' });
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, bassAfter: 'Epic', nameMatches: false, at }), { failedAt: at, failedWhy: 'mismatch' });
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: false, noAnswer: true, at }), {}, 'a refusal before the assign');
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, unplugged: true, noAnswer: true, at }), { unclearAt: at }, 'an unplug after the assign: unclear, as a close');
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: false, unplugged: true, at }), {}, 'an unplug before the assign leaves nothing');
  assert.deepEqual(E.FAILED_WHY_TEXT, { error: 'it gave an error', noAnswer: 'your Orba did not answer', mismatch: 'the Orba named another sound' });
  // The engine: each outcome of a load of Bass1, in its own record (host.sounds.update).
  const err = (msg, details, kind) => Object.assign(new Error(msg), { details, ...(kind ? { kind } : {}) });
  const MARKS = p => ['failedAt', 'failedWhy', 'unclearAt'].some(k => k in p);
  const cases = [
    ['error', async () => { throw err('AssignBassPreset: device answered UnableToCreate (0x0a)', { assignSent: true }, 'device'); }, { failedWhy: 'error' }],
    ['noAnswer', async () => { throw err('AssignBassPreset: no reply (timeout for 03 00 00 27)', { assignSent: true }, 'timeout'); }, { failedWhy: 'noAnswer' }],
    ['mismatch', async () => { throw err('the Orba reports the Bass sound as "Epic", not "Bass1"', { assignSent: true, nameMatches: false, bassAfter: 'Epic' }); }, { failedWhy: 'mismatch' }],
    ['refused', async () => { throw err('refused: the Orba battery is at 30 %; writing needs at least 50 %; nothing was loaded', { assignSent: false }); }, null],
    ['unplug', async box => { box.h.dev.emit('status', 'searching'); throw err('AssignBassPreset: no reply (timeout for 03 00 00 27)', { assignSent: true }, 'timeout'); }, { unclear: true }],
  ];
  for (const [what, load, want] of cases) {
    const box = { calls: [] };
    const h = box.h = await engineHarness({ sounds: [savedSound(ON)], transfer: ladderTransfer(box, { loadAfterVerify: async () => load(box) }) });
    try {
      await settle();
      await h.run('addsound.select', { id: ID });
      await h.run('addsound.load');
      await settle();
      const recs = h.updates.filter(([id, p]) => id === ID && MARKS(p)).map(([, p]) => p);
      if (!want) { assert.deepEqual(recs, [], what); continue; }
      assert.equal(recs.length, 1, `${what}: ${JSON.stringify(recs)}`);
      if (want.unclear) {
        assert.ok(recs[0].unclearAt && !('failedAt' in recs[0]), `${what}: ${JSON.stringify(recs[0])}`);
        assert.notEqual(E.rowState(h.db.get(ID).manifest).key, 'failed', what);
      } else {
        assert.equal(recs[0].failedWhy, want.failedWhy, what);
        assert.ok(recs[0].failedAt, what);
        assert.equal(E.rowState(h.db.get(ID).manifest).key, 'failed', what);
        assert.equal(h.api.whyNot('addsound.load', { id: ID }), 'Bass1 did not work on your Orba. Do not load it again.', what);
      }
    } finally { h.done(); }
  }
  // A pass clears an unclear mark (and would clear failedAt: loadRecord above).
  const box = { calls: [] };
  const h = box.h = await engineHarness({ sounds: [savedSound({ ...ON, unclearAt: at })], transfer: ladderTransfer(box) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    await settle();
    const rec = h.updates.filter(([id, p]) => id === ID && MARKS(p)).map(([, p]) => p).at(-1);
    assert.deepEqual([rec?.failedAt, rec?.failedWhy, rec?.unclearAt], [null, null, null]);
    assert.ok(rec.loadedAt && rec.lastBassAt);
  } finally { h.done(); }
  // A Connect sound's marks go into its record (settings.connectSounds), never into Connect's folder.
  const boxC = { calls: [] };
  const hc = await unlocked(boxC, { transfer: ladderTransfer(boxC, { loadAfterVerify: async () => { throw err('AssignBassPreset: device answered UnableToCreate (0x0a)', { assignSent: true }, 'device'); } }) });
  try {
    await hc.run('addsound.select', { id: INC_ID });
    await hc.run('addsound.load');
    await settle();
    const rec = hc.store.get().settings.connectSounds?.[INC_FILE];
    assert.equal(rec?.failedWhy, 'error');
    assert.ok(rec.failedAt);
    assert.equal(hc.row(INC_ID)?.stateKey, 'failed');
  } finally { hc.done(); }
});

test('P1 B3 (5.5): a load the app was closed in is unclear at the next start, never "did not work"', async () => {
  const box = { calls: [] };
  const cut = savedSound({ ...ON, bassBefore: 'Old', backRef: OLD.id, keptAt: null });
  const h = box.h = await engineHarness({ bass: 'Bass1', sounds: [cut, OLD], marker: { kind: 'load', presetName: PRESET, startedAt: 'then' },
    transfer: ladderTransfer(box, { init: latchedInit(LEFTOVER_LOAD, 'load') }) });
  try {
    await settle();
    const recs = h.updates.filter(([id, p]) => id === ID && ('unclearAt' in p || 'failedAt' in p)).map(([, p]) => p);
    assert.equal(recs.length, 1, JSON.stringify(recs));
    assert.ok(recs[0].unclearAt);
    assert.ok(!('failedAt' in recs[0]));
    assert.equal(h.A().lastLoad.unclear, true);
  } finally { h.done(); }
});

test('P1 lastBassAt (5.5): every change of the polled Bass name to or from a sound (also on the Orba itself), and the first read after a connect', async () => {
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: {}, bass: 'Epic', sounds: [savedSound(ON), OLD], transfer: ladderTransfer(box) });
  const marks = id => h.updates.filter(([x, p]) => x === id && 'lastBassAt' in p).length;
  try {
    assert.equal(marks(ID), 0);
    setBass(h.store, 'Bass1');   // on the Orba's own buttons: no job of this app
    await settle();
    assert.equal(marks(ID), 1, 'to Bass1');
    assert.equal(marks(OLD.id), 0);
    setBass(h.store, 'Old');
    await settle();
    assert.equal(marks(ID), 2, 'from Bass1');
    assert.equal(marks(OLD.id), 1, 'to Old');
    // The same name again on the same connection: nothing new.
    h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 80 } } });
    await settle();
    assert.equal(marks(OLD.id), 1);
    // Unplugged and back: the first read after the connect marks the Bass it reads.
    h.dev.emit('status', 'searching');
    h.dev.emit('status', 'ready');
    h.store.set({ device: { ...h.store.get().device, status: 'ready' } });
    await settle();
    assert.equal(marks(OLD.id), 2, 'the first read after a connect');
    assert.equal(marks(ID), 2, 'not a sound from before the unplug');
    // A Connect sound: its record in settings.connectSounds.
    setBass(h.store, 'INCEPTION');
    await settle();
    assert.ok(h.store.get().settings.connectSounds?.[INC_FILE]?.lastBassAt, 'a Connect sound too');
    assert.equal(marks(OLD.id), 3, 'from Old');
  } finally { h.done(); }
});

test('P1 loadedCountsBy (B1, Q8): the first load of each sound file count on this Orba warns; a passing load records it for that content version only', async () => {
  const V1 = 'a'.repeat(40), V2 = 'b'.repeat(40);
  assert.deepEqual(E.cleanLoadedCountsBy({ [V1]: { 9: 'x', 10: 'y', abc: 'z', 1234: 'w', 8: '' }, nope: { 9: 'x' }, [V2]: 'x' }), { [V1]: { 9: 'x', 10: 'y' } });
  assert.deepEqual(E.cleanLoadedCountsBy(null), {});
  const FIRST = 'No sound with 9 sound files has been loaded on this Orba yet.';
  const box = { calls: [] };
  let listed = V1;
  const h = await unlocked(box, { bass: 'Old', sounds: [savedSound(ON), OLD], transfer: ladderTransfer(box, {
    listOnOrba: async () => ({ version: listed, complete: true, rows: [], unnamedFolders: 0 }),
  }) });
  const loadOnce = async () => {
    await h.run('addsound.select', { id: ID });
    assert.equal(await h.run('addsound.load'), true);
    const body = bodyText(h.confirms.at(-1));
    await h.run('addsound.putBack');   // back to Old: the next load of Bass1 is a load again
    await settle();
    return body;
  };
  try {
    assert.ok((await loadOnce()).includes(FIRST), 'the first load of 9 sound files on this Orba');
    assert.deepEqual(Object.keys(h.store.get().settings.loadedCountsBy?.[SEEN_VERSION] || {}), ['9']);
    assert.ok(!(await loadOnce()).includes(FIRST), 'loaded once: no line');
    // The Orba was updated (a listing reads another version): the line comes back for that version.
    listed = V2;
    assert.equal(await h.run('addsound.listOrba'), true);
    assert.equal(h.api.orba().expectedVersion, V2);
    assert.ok((await loadOnce()).includes(FIRST), 'another content version');
    assert.deepEqual(Object.keys(h.store.get().settings.loadedCountsBy).sort(), [SEEN_VERSION, V2].sort());
  } finally { h.done(); }
});

test('P1 connectSounds (D6, 5.6): a Connect row\'s place comes from its record; a passing check records it and counts its bytes; the stored form is cleaned', async () => {
  assert.deepEqual(E.cleanConnectSounds({ [INC_FILE]: { checkedAt: 'a', failedWhy: 'nope', loadedAt: 5, extra: 'x' }, '../x': { checkedAt: 'a' }, [`B_${'c'.repeat(32)}.artipreset`]: {} }), { [INC_FILE]: { checkedAt: 'a' } });
  assert.deepEqual(E.cleanConnectSounds([1]), {});
  assert.equal(E.rowState(INC_ROW({ checkedAt: 'b' })).key, 'onorba');
  assert.equal(E.rowState(INC_ROW({ checkedAt: 'b' }), 'INCEPTION').key, 'bass');
  assert.equal(E.rowState(INC_ROW({ checkedAt: 'b', awayCheckedAt: 'c' })).key, 'connect', 'a later check found it gone');
  assert.equal(E.rowState(INC_ROW({ checkedAt: 'b', removedAt: 'c' })).key, 'connect');
  assert.equal(E.rowState(INC_ROW({ checkedAt: 'd', awayCheckedAt: 'c' })).key, 'onorba', 'checked again since');
  assert.equal(E.rowState(INC_ROW({ failedAt: 'b' })).key, 'failed');
  assert.equal(E.rowState(INC_ROW({ failedAt: 'b' }), 'INCEPTION').key, 'failedbass');
  // SPEC 5.6 (P1 check, watch item): only a checked Connect sound is Your Bass now; it does not count toward the 200 MB.
  assert.equal(E.rowState(INC_ROW(), 'INCEPTION').key, 'connect', 'the Bass now but not checked here');
  assert.equal(E.spaceUsed([{ ...INC_ROW(), id: 'connect:x', totalBytes: 5e6, stateKey: E.rowState(INC_ROW(), 'INCEPTION').key }]), 0);
  assert.equal(E.rowState(INC_ROW()).key, 'connect');
  // The engine (a real run): Check INCEPTION on my Orba… passes.
  const box = { calls: [] };
  const h = await unlocked(box, {});
  let saved;
  try {
    assert.equal(h.row(INC_ID).stateKey, 'connect');
    assert.equal(h.A().checklist.spaceUsed, 0, 'not counted before it is checked there');
    assert.equal(await h.run('addsound.verify', { id: INC_ID }), true);
    await settle();
    const rec = h.store.get().settings.connectSounds?.[INC_FILE];
    assert.ok(rec?.checkedAt);
    assert.equal(rec.awayCheckedAt, undefined);
    assert.equal(h.row(INC_ID).stateKey, 'onorba');
    assert.equal(h.store.get().settings.onOrbaBytes?.[INC_ID], 9000, 'its bytes count toward the 200 MB');
    assert.equal(h.A().checklist.spaceUsed, 9000);
    saved = structuredClone(h.store.get().settings);
  } finally { h.done(); }
  // The next start reads the record: still On your Orba.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: saved, transfer: ladderTransfer(box2) });
  try { assert.equal(h2.row(INC_ID)?.stateKey, 'onorba'); } finally { h2.done(); }
});

test('P1 --mock-gates and --mock-orba (5.1): the checklist on the simulated Orba, listed already unless --mock-orba says otherwise; never on a real run', async () => {
  const plain = await engineHarness({ flags: { mock: true }, device: { t: { ports: { layout: 'single' } } } });
  try {
    await settle();
    assert.equal(plain.A().checklist.gated, false, 'a simulated Orba without --mock-gates: no gates');
    assert.deepEqual({ ...plain.api.orba().seen, at: null }, { layout: 'single', contentVersion: MOCK_CONTENT_VERSION, at: null });
  } finally { plain.done(); }
  const gates = await engineHarness({ flags: { mock: true, mockGates: true }, sounds: [savedSound(ON)], device: { t: { ports: { layout: 'single' } } }, hostExtra: BACKUP });
  try {
    await settle();
    assert.equal(gates.A().checklist.gated, true);
    assert.equal(orbaOk(gates), true);
    await gates.run('addsound.select', { id: ID });
    assert.equal(gates.api.whyNot('addsound.load'), E.TICK_TEXT, 'the tick is asked on the simulated Orba too');
    await gates.run('addsound.tick');
    assert.equal(gates.api.whyNot('addsound.load'), null);
  } finally { gates.done(); }
  for (const [mockOrba, version, ok] of [['new', null, false], ['changed', '0123456789abcdef0123456789abcdef01234567', true]]) {
    const h = await engineHarness({ flags: { mock: true, mockGates: true, mockOrba }, sounds: [savedSound(ON)], device: { t: { ports: { layout: 'single' } } }, hostExtra: BACKUP });
    try {
      await settle();
      assert.equal(h.api.orba().seen?.contentVersion ?? null, version, mockOrba);
      assert.equal(orbaOk(h), ok, `${mockOrba}: a changed version shows only when a session reads it`);
    } finally { h.done(); }
  }
  // A real run never gets the simulated seed, whatever flags it has.
  const real = await engineHarness({ flags: { mockOrba: 'changed' }, device: { t: { ports: { layout: 'single' } } } });
  try { await settle(); assert.equal(real.api.orba().seen, null); } finally { real.done(); }
  // --mock-orba=changed end to end on the simulated Orba: the load is refused before any change, the
  // listing records the simulated Orba's version, and then the load runs.
  const t = simOrba();
  const e2e = withFiles(await engineHarness({ flags: { mock: true, mockGates: true, mockOrba: 'changed' }, sounds: [msRow(ON)], device: simDevice(t), hostExtra: BACKUP }));
  try {
    await settle();
    await e2e.run('addsound.tick');
    await e2e.run('addsound.select', { id: MS.id });
    const n0 = t.requests.length;
    await e2e.run('addsound.load', { id: MS.id });
    await settle();
    assert.deepEqual(changing(t.requests.slice(n0)), []);
    assert.equal(e2e.api.whyNot('addsound.load', { id: MS.id }), E.ORBA_WHY);
    assert.equal(await e2e.run('addsound.listOrba'), true);
    assert.equal(e2e.api.orba().seen.contentVersion, MOCK_CONTENT_VERSION);
    assert.equal(e2e.api.whyNot('addsound.load', { id: MS.id }), null);
    assert.equal(await e2e.run('addsound.load', { id: MS.id }), true);
    await settle();
    assert.equal(t.requests.slice(n0).filter(ASSIGN).length, 1, 'now the load assigns');
    assert.equal(e2e.A().job.error, null, JSON.stringify(e2e.A().job.error));
  } finally { e2e.done(); }
});

test('P1 --mock-connect=pc|orba|checked (5.1): MockConn1 is the same every run; orba and checked copy its files onto the simulated Orba; checked records it there', async () => {
  const mc = mockConnectSound();
  assert.match(mc.presetName, /^MockConn1_4d6f636b436f6e6e31\d{14}\.artipreset$/);
  assert.deepEqual([...mockConnectSound().presetBytes], [...mc.presetBytes], 'the same bytes every run');
  assert.ok(mc.samples.size >= 8 && mc.samples.size <= 10);
  const cid = `connect:${mc.presetName}`;
  const LIB = { loaded: true, presets: [{ part: 'bass', source: 'user', usesSamples: true, fileName: mc.presetName, name: 'MockConn1' }], songs: [], roots: [] };
  const libHost = {
    readLibraryBytes: async (_p, f) => (f === mc.presetName ? { bytes: mc.presetBytes, root: 'user' } : null),
    readUserSampleBytes: async (pool, f) => (pool === mc.poolFolder && mc.samples.has(f) ? { bytes: mc.samples.get(f), root: 'user' } : null),
  };
  const plan = planUserPresetInstall(mc);
  const onOrba = t => !!t.fs.get(plan.preset.dir, plan.preset.name) && plan.wavs.every(w => !!t.fs.get(w.dir, w.name));
  for (const mode of ['pc', 'orba', 'checked']) {
    const t = new MockTransport({ layout: 'single', files: { latencyMs: 0 } });
    const h = await engineHarness({ flags: { mock: true, mockConnect: mode }, library: LIB, hostExtra: libHost, device: { t }, ctxExtra: { mockConnectSound: mc } });
    try {
      await settle();
      assert.equal(onOrba(t), mode !== 'pc', mode);
      if (mode !== 'pc') assert.deepEqual([...t.fs.get(plan.preset.dir, plan.preset.name).data], [...plan.preset.bytes], `${mode}: the same bytes`);
      assert.equal(h.row(cid)?.stateKey, mode === 'checked' ? 'onorba' : 'connect', mode);
    } finally { h.done(); }
  }
  // Never on a real run, whatever flags it has.
  const t = new MockTransport({ layout: 'single', files: { latencyMs: 0 } });
  const real = await engineHarness({ flags: { mockConnect: 'checked' }, library: LIB, hostExtra: libHost, device: { t }, ctxExtra: { mockConnectSound: mc } });
  try { await settle(); assert.equal(onOrba(t), false); } finally { real.done(); }
});

// ---- P2 (SPEC 4.2, 4.3, P1 check) -------------------------------------------------------------------
const PC_ROW = () => soundRow('PcOnly', { installedAt: null, lastResult: null }, 'c');
const PC_ID = `PcOnly_${'c'.repeat(32)}`;

test('P2 A10 (4.3): a complete listing with the same version records what it did not find; a new version or an incomplete run records nothing; files of a sound on this PC only are saved as found', async () => {
  let answer = null;
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN() }, sounds: [savedSound(ON), PC_ROW()], transfer: ladderTransfer(box, {
    listOnOrba: async (t, rows) => { box.calls.push(['list', rows.map(r => r.id)]); return answer(); },
  }) });
  let carry = null;
  try {
    const ledger = () => ({ ...(h.store.get().settings.onOrbaBytes || {}) });
    const l0 = ledger();
    // (1) A run that did not list every folder to its end: no record changes.
    answer = () => ({ version: SEEN_VERSION, complete: false, rows: [{ id: ID, result: 'none' }, { id: PC_ID, result: 'all' }], mode: 'control' });
    const u0 = h.updates.length;
    assert.equal(await h.run('addsound.listOrba'), true);
    assert.ok(box.calls.at(-1)[1].includes(ID) && box.calls.at(-1)[1].includes(PC_ID), 'every row is asked for');
    assert.equal(h.updates.length, u0, 'an incomplete run changes no record');
    assert.deepEqual(ledger(), l0);
    assert.deepEqual([h.row(ID).stateKey, h.row(PC_ID).stateKey, h.row(PC_ID).found], ['onorba', 'pc', false]);
    // (2) A new version: the record keeps Bass1 on the Orba; this session shows "Not found on this Orba".
    answer = () => ({ version: OTHER_VERSION, complete: true, rows: [{ id: ID, result: 'none' }, { id: PC_ID, result: 'none' }], mode: 'control' });
    assert.equal(await h.run('addsound.listOrba'), true);
    assert.equal(h.updates.length, u0, 'a new version changes no record');
    assert.deepEqual(ledger(), l0);
    assert.deepEqual([h.row(ID).stateKey, h.row(ID).recordKey, h.row(ID).state], ['notfound', 'onorba', 'Not found on this Orba']);
    assert.equal(h.row(PC_ID).stateKey, 'pc', 'already on this PC only: nothing to say');
    assert.equal(h.store.get().settings.orbaSeen.contentVersion, OTHER_VERSION);
    assert.ok(!h.statuses.some(t => /was not found/.test(t)));
    // (3) The same version again, complete: Bass1 is On this PC only now (its record says so); PcOnly's files are found.
    answer = () => ({ version: OTHER_VERSION, complete: true, rows: [{ id: ID, result: 'none' }, { id: PC_ID, result: 'all' }], mode: 'control' });
    assert.equal(await h.run('addsound.listOrba'), true);
    const b = h.db.get(ID).manifest, p = h.db.get(PC_ID).manifest;
    assert.ok(b.awayCheckedAt, 'awayCheckedAt');
    assert.deepEqual([b.lastResult, b.installedAt], ['not on the Orba', null]);
    assert.ok(p.foundAt, 'foundAt');
    assert.equal(p.installedAt, null, 'found is not sent');
    assert.equal(Object.hasOwn(ledger(), ID), false, 'Bass1 left the space count');
    assert.equal(ledger()[PC_ID], 9000, 'PcOnly is counted (its full size)');
    assert.deepEqual([h.row(ID).stateKey, h.row(ID).found], ['pc', false]);
    assert.deepEqual([h.row(PC_ID).stateKey, h.row(PC_ID).found, h.row(PC_ID).state], ['pc', true, 'Found on your Orba']);
    assert.ok(h.statuses.includes(`Listed just now: 1 of your sounds is on your Orba. ${E.notFoundNowText('Bass1')}`), h.statuses.slice(-2).join(' | '));
    assert.equal(h.A().lastList.line, E.notFoundNowText('Bass1'), 'MINE says the changed record first');
    // The Recycle Bin: Bass1 now (none of it is on the Orba); never PcOnly while its files were found.
    await h.run('addsound.select', { id: ID });
    assert.equal(h.api.whyNot('addsound.trash'), null);
    await h.run('addsound.select', { id: PC_ID });
    assert.equal(h.api.whyNot('addsound.trash'), E.trashFoundWhy('PcOnly'));
    assert.equal(h.api.whyNot('addsound.verify'), null, 'a found sound can be checked');
    carry = { sounds: [...h.db.values()].map(s => structuredClone(s)), settings: structuredClone(h.store.get().settings) };
  } finally { h.done(); }
  // (4) A restart: found is saved, so the Recycle Bin stays hidden; a later listing that finds none of it brings it back.
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: carry.settings, sounds: carry.sounds, transfer: ladderTransfer(box2, {
    listOnOrba: async () => ({ version: OTHER_VERSION, complete: true, rows: [{ id: PC_ID, result: 'none' }], mode: 'control' }),
  }) });
  try {
    await h2.run('addsound.select', { id: PC_ID });
    assert.deepEqual([h2.row(PC_ID).stateKey, h2.row(PC_ID).found], ['pc', true]);
    assert.equal(h2.api.whyNot('addsound.trash'), E.trashFoundWhy('PcOnly'));
    assert.equal(await h2.run('addsound.listOrba'), true);
    assert.ok(h2.db.get(PC_ID).manifest.awayCheckedAt);
    assert.equal(Object.hasOwn(h2.store.get().settings.onOrbaBytes || {}, PC_ID), false, 'out of the space count');
    assert.equal(h2.row(PC_ID).found, false);
    assert.equal(h2.api.whyNot('addsound.trash'), null, 'offered again');
    assert.ok(h2.statuses.some(t => t.includes(E.notFoundNowText('PcOnly'))));
  } finally { h2.done(); }
});

test('P2 A10: a news listing never changes a found sound; a found sound whose files are gone (same version) gets awayCheckedAt', async () => {
  const at = '2026-01-02T10:00:00.000Z';
  let version = OTHER_VERSION;
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN(), onOrbaBytes: { [PC_ID]: 9000 } }, sounds: [savedSound(ON), soundRow('PcOnly', { installedAt: null, lastResult: null, foundAt: at }, 'c')], transfer: ladderTransfer(box, {
    listOnOrba: async () => ({ version, complete: true, rows: [{ id: PC_ID, result: 'none' }], mode: 'control' }),
  }) });
  try {
    assert.equal(h.row(PC_ID).found, true);
    const u0 = h.updates.filter(([id]) => id === PC_ID).length;
    assert.equal(await h.run('addsound.listOrba'), true);
    assert.equal(h.updates.filter(([id]) => id === PC_ID).length, u0, 'a new version: the found record stays');
    assert.equal(h.row(PC_ID).found, true);
    assert.equal(h.store.get().settings.onOrbaBytes[PC_ID], 9000);
    assert.equal(await h.run('addsound.listOrba'), true);
    assert.ok(String(h.db.get(PC_ID).manifest.awayCheckedAt) > at);
    assert.equal(h.row(PC_ID).found, false);
    assert.equal(Object.hasOwn(h.store.get().settings.onOrbaBytes || {}, PC_ID), false);
  } finally { h.done(); }
});

test('P2 P1-check 1: a listing that ends without control coming back changes no record, says so and names the restart', async () => {
  const ANOMALY = 'The Orba answered Active part with an unexpected reply. Control is paused to be safe.';
  const box = { calls: [] };
  const h = box.h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN(), onOrbaBytes: { [ID]: 9000 } }, sounds: [savedSound(ON), PC_ROW()], transfer: ladderTransfer(box, {
    listOnOrba: async () => {
      box.h.store.set({ device: { ...box.h.store.get().device, mode: 'observe', modeReason: ANOMALY } });
      return { version: SEEN_VERSION, complete: true, rows: [{ id: ID, result: 'none' }, { id: PC_ID, result: 'all' }], mode: 'observe' };
    },
  }) });
  try {
    await h.run('addsound.select', { id: ID });
    const u0 = h.updates.length, k = h.statuses.length;
    await h.run('addsound.listOrba');
    await settle();
    assert.equal(h.updates.length, u0, 'no record changes');
    assert.deepEqual(h.store.get().settings.onOrbaBytes, { [ID]: 9000 });
    assert.deepEqual(h.A().job.error, E.noControlVerify());
    assert.ok(!h.statuses.slice(k).some(t => /Listed just now/.test(t)), 'never "Listed just now"');
    assert.equal(h.A().lastList?.line, undefined, 'MINE has no listing sentence to show');
    assert.equal(h.api.whyNot('addsound.listOrba'), `Read-only right now: ${ANOMALY.replace(/\.$/, '')}. ${E.RESTART_TEXT}`, 'the read-only note names the restart');
    assert.equal(h.row(ID).stateKey, 'onorba');
  } finally { h.done(); }
});

test('P2 Recycle Bin (4.2, A10): only a sound of this app with no files on an Orba by its record; found or later sent keeps it hidden with the reason', () => {
  const s = state();
  const app = (o = {}) => ({ id: ID, source: 'app', title: 'Bass1', stem: 'Bass1', totalBytes: 9000, installedAt: null, lastResult: null, ...o });
  const T1 = '2026-12-01T10:00:00.000Z', T2 = '2026-12-02T10:00:00.000Z';
  assert.equal(E.trashBlocker(s, app()), null, 'never sent');
  assert.equal(E.trashBlocker(s, app({ lastResult: 'not sent' })), null, 'a send refused before any file');
  assert.equal(E.trashBlocker(s, app({ lastResult: 'not on the Orba', awayCheckedAt: T2 })), null, 'a listing found none of it');
  assert.equal(E.trashBlocker(s, app({ installedAt: T1, lastResult: 'on the Orba', awayCheckedAt: T2 })), E.TRASH_ON_ORBA_WHY, 'still marked on the Orba');
  assert.equal(E.trashBlocker(s, app({ installedAt: T2, lastResult: 'on the Orba', awayCheckedAt: T1 })), E.TRASH_ON_ORBA_WHY, 'sent after the listing');
  assert.equal(E.trashBlocker(s, app({ lastResult: 'stopped 3 of 10' })), E.TRASH_ON_ORBA_WHY);
  assert.equal(E.trashBlocker(s, app({ lastResult: 'sending 2026-12-01T10:00:00.000Z' })), E.TRASH_ON_ORBA_WHY, 'the app closed while sending');
  assert.equal(E.trashBlocker(s, app({ foundAt: T1 })), E.trashFoundWhy('Bass1'), 'found by a listing');
  assert.equal(E.trashBlocker(s, app({ foundAt: T1, awayCheckedAt: T2 })), null, 'found, then a later listing found none');
  assert.equal(E.trashBlocker(s, app({ foundAt: T2, awayCheckedAt: T1 })), E.trashFoundWhy('Bass1'), 'found again since');
  assert.equal(E.trashBlocker(s, app({ removedAt: T2, lastResult: 'not on the Orba' })), null, 'removed from the Orba');
  assert.equal(E.trashBlocker(s, app({ failedAt: T1, installedAt: T1, lastResult: 'on the Orba' })), E.TRASH_ON_ORBA_WHY, 'did not work, but its files are there');
  assert.equal(E.trashBlocker(s, null), 'Pick a sound in My sounds first.');
  assert.equal(E.trashBlocker(s, INC_ROW()), 'Sounds made in Artiphon Connect stay in the Artiphon folder. This app does not remove them.');
  assert.equal(E.trashFoundWhy('Bass1'), 'Your Orba has files of Bass1. Press Check Bass1 on my Orba… first.');
  assert.equal(E.TRASH_ON_ORBA_WHY, 'To move it to the Recycle Bin, it must not be on your Orba.');
  assert.ok(E.neverSent(app()) && !E.neverSent(app({ foundAt: T1 })) && !E.neverSent(app({ awayCheckedAt: T1 })));
  assert.ok(E.foundGone(app({ installedAt: T1, awayCheckedAt: T2 })) && !E.foundGone(app({ installedAt: T2, awayCheckedAt: T1 })));
  assert.ok(E.foundOnOrba(app({ foundAt: T2, removedAt: T1 })) && !E.foundOnOrba(app({ foundAt: T1, removedAt: T2 })));
});

test('P2 SOUND (4.2): a passing check of a found sound clears found and away and counts its bytes; the Recycle Bin is hidden after it', async () => {
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN() }, sounds: [savedSound({ foundAt: '2026-12-02T10:00:00.000Z', awayCheckedAt: '2026-12-01T10:00:00.000Z' })], transfer: ladderTransfer(box) });
  try {
    await h.run('addsound.select', { id: ID });
    assert.deepEqual([h.row(ID).stateKey, h.row(ID).found], ['pc', true]);
    assert.equal(h.api.whyNot('addsound.verify'), null);
    assert.equal(await h.run('addsound.verify'), true);
    await settle();
    assert.deepEqual(box.calls.at(-1).slice(0, 2), ['verify', PRESET]);
    const rec = h.updates.filter(([id, p]) => id === ID && 'foundAt' in p).at(-1)?.[1];
    assert.ok(rec?.installedAt);
    assert.deepEqual([rec.lastResult, rec.awayCheckedAt, rec.foundAt], ['on the Orba', null, null]);
    assert.ok(h.store.get().settings.onOrbaBytes[ID] > 0, 'counted');
    assert.equal(h.row(ID).stateKey, 'onorba');
    assert.equal(h.api.whyNot('addsound.trash'), E.TRASH_ON_ORBA_WHY);
  } finally { h.done(); }
});

test('P2 P1-check 3: a load the Orba named as its Bass, then a later step failed, is unclear, never "did not work"', async () => {
  const at = '2026-12-02T10:00:00.000Z';
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, nameMatches: true, bassAfter: 'Bass1', at }), { unclearAt: at, loadedAt: at, lastBassAt: at });
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, nameMatches: true, isConnect: true, at }), { unclearAt: at, loadedAt: at, lastBassAt: at, checkedAt: at });
  assert.deepEqual(E.loadRecord({ ok: false, assignSent: true, nameMatches: true, noAnswer: true, at }).failedAt, undefined);
  const box = { calls: [] };
  const h = box.h = await engineHarness({ sounds: [savedSound(ON)], transfer: ladderTransfer(box, {
    loadAfterVerify: async (t, sound) => {
      t.opts.onAssignSent(sound.presetName);
      setBass(box.h.store, sound.title);
      throw Object.assign(new Error('the loaded-preset CRCs after the load do not match'), { details: { assignSent: true, nameMatches: true, bassAfter: 'Bass1' } });
    },
  }) });
  try {
    await settle();
    await h.run('addsound.select', { id: ID });
    await h.run('addsound.load');
    await settle();
    const recs = h.updates.filter(([id, p]) => id === ID && ['failedAt', 'unclearAt'].some(k => k in p)).map(([, p]) => p);
    assert.equal(recs.length, 1, JSON.stringify(recs));
    assert.ok(recs[0].unclearAt && !('failedAt' in recs[0]));
    assert.notEqual(E.rowState(h.db.get(ID).manifest, 'Bass1').key, 'failed');
    assert.notEqual(E.rowState(h.db.get(ID).manifest, 'Bass1').key, 'failedbass');
  } finally { h.done(); }
});

test('P2 P1-check 4: only a lasting refusal of Put back (files missing or different, no answer) locks it for that load; a passing one leaves it offered', async () => {
  const err = (msg, kind) => Object.assign(new Error(msg), { details: { assignSent: false }, ...(kind ? { kind } : {}) });
  assert.equal(E.backLasting(err('refused: the Orba battery is at 30 %; writing needs at least 50 %; nothing was loaded')), false);
  assert.equal(E.backLasting(err('refused: Artiphon Connect is open. Close it, then try again. Nothing was sent.')), false);
  assert.equal(E.backLasting(err('The Orba is busy: Sending a sound to the Orba')), false);
  assert.equal(E.backLasting(err('AssignBassPreset: no reply', 'timeout')), true);
  assert.equal(E.backLasting(err('stopped', 'watchdog')), true);
  assert.equal(E.backLasting(err('refused: a file of Old is missing on the Orba; nothing was loaded')), true);
  assert.equal(E.backLasting(err('refused: Old_x.artipreset is not on the Orba')), true);
  assert.equal(E.backLasting(err('refused: w3.wav differs from the PC copy; nothing was loaded')), true);
  assert.equal(E.backLasting(err('anything'), true), true, 'no answer');
  for (const [what, refusal, lasting] of [
    ['battery', err('refused: the Orba battery is at 30 %; writing needs at least 50 %; nothing was loaded'), false],
    ['missing', err('refused: a file of Old is missing on the Orba; nothing was loaded'), true],
  ]) {
    const box = { calls: [] };
    let n = 0;
    const h = box.h = await engineHarness({ bass: 'Old', sounds: [savedSound(ON), OLD], transfer: ladderTransfer(box, {
      loadAfterVerify: async (t, sound) => {
        box.calls.push(['load', sound.presetName]);
        if (n++ === 0) { t.opts.onAssignSent(sound.presetName); setBass(box.h.store, sound.title); return { ok: true, bassBefore: 'Old', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'control' }; }
        throw refusal;
      },
    }) });
    try {
      await settle();
      await h.run('addsound.select', { id: ID });
      assert.equal(await h.run('addsound.load'), true);
      await settle();
      assert.equal(h.api.whyNot('addsound.putBack'), null, what);
      await h.run('addsound.putBack');
      await settle();
      assert.deepEqual(box.calls.at(-1), ['load', OLD.presetName], `${what}: the Put back session ran`);
      assert.equal(h.A().lastLoad.decision, null, `${what}: still undecided`);
      if (lasting) {
        const want = `${E.plainError(refusal).text} Use the stock Bass now.`;
        assert.equal(h.A().lastLoad.backRefused, want, what);
        assert.equal(h.api.whyNot('addsound.putBack'), want, `${what}: locked for this load`);
        assert.equal(h.api.whyNot('addsound.stockNow'), null, `${what}: the stock Bass is the way back`);
      } else {
        assert.equal(h.A().lastLoad.backRefused, undefined, what);
        assert.equal(h.api.whyNot('addsound.putBack'), null, `${what}: still offered once the cause is gone`);
        assert.ok(h.A().job.error?.text, `${what}: said once`);
      }
    } finally { h.done(); }
  }
});

test('P2 SOUND (4.2): Try again… is only for a sound that did not work, says so first, and is the load; Hear it plays one of its own files on this PC', async () => {
  const box = { calls: [] };
  let yes = true;
  const failed = savedSound({ ...ON, failedAt: '2026-12-02T10:00:00.000Z', failedWhy: 'error' });
  const h = box.h = await engineHarness({ sounds: [failed, soundRow('Fine', ON, 'c')], transfer: ladderTransfer(box), confirm: () => yes });
  try {
    await settle();
    await h.run('addsound.select', { id: `Fine_${'c'.repeat(32)}` });
    assert.equal(h.api.whyNot('addsound.tryAgain'), E.TRY_AGAIN_ONLY);
    assert.equal(E.TRY_AGAIN_ONLY, 'Only a sound that did not work can be tried again.');
    await h.run('addsound.select', { id: ID });
    assert.equal(h.row(ID).stateKey, 'failed');
    assert.equal(h.api.whyNot('addsound.load'), 'Bass1 did not work on your Orba. Do not load it again.');
    assert.equal(h.api.whyNot('addsound.tryAgain'), null);
    yes = false;
    await h.run('addsound.tryAgain');
    assert.ok(bodyText(h.confirms.at(-1)).startsWith(E.tryAgainLine('Bass1')), bodyText(h.confirms.at(-1)));
    assert.ok(!box.calls.some(c => c[0] === 'load'), 'Not now: nothing loaded');
    assert.ok(h.statuses.includes('Cancelled. Nothing was loaded.'));
    yes = true;
    assert.equal(await h.run('addsound.tryAgain'), true);
    await settle();
    assert.deepEqual(box.calls.at(-1), ['load', PRESET]);
    const rec = h.updates.filter(([id, p]) => id === ID && 'failedAt' in p).at(-1)?.[1];
    assert.deepEqual([rec?.failedAt, rec?.failedWhy], [null, null], 'a pass clears the mark');
    assert.equal(h.api.whyNot('addsound.tryAgain'), E.TRY_AGAIN_ONLY, 'it worked: not offered again');
  } finally { h.done(); }
  // Hear it: app sounds only, never while a job runs; one of its own files (the middle one by name).
  assert.equal(E.hearRowBlocker(state(), null), 'Pick a sound in My sounds first.');
  assert.equal(E.hearRowBlocker(state(), INC_ROW()), 'Sounds made in Artiphon Connect are played on the Orba.');
  assert.equal(E.hearRowBlocker(state({ job: { phase: 'sending' } }), { id: ID, source: 'app', title: 'Bass1' }), 'Wait until the current job on the Orba finishes.');
  assert.equal(E.hearRowBlocker(state(), { id: ID, source: 'app', title: 'Bass1' }), null);
  const seen = [];
  const h2 = await engineHarness({ sounds: [savedSound(ON)] });
  try {
    const read = h2.ctx.host.sounds.read;
    h2.ctx.host.sounds.read = async id => ({ ...(await read(id)), samples: { 'c.wav': new Uint8Array(30), 'a.wav': new Uint8Array(10), 'b.wav': new Uint8Array(20) } });
    await settle();
    await withDecoder(async () => {
      await h2.run('addsound.hearRow', { id: ID });
      await settle();
    }, buf => { seen.push(buf.byteLength); return { numberOfChannels: 1, length: 4800, getChannelData: () => new Float32Array(4800) }; });
    assert.deepEqual(seen, [20], 'the middle file by name');
    assert.ok(h2.statuses.includes('Playing Bass1 on this PC.'), h2.statuses.slice(-2).join(' | '));
    // A copy that cannot be played: said plainly, nothing played.
    h2.ctx.host.sounds.read = async id => ({ ...(await read(id)), samples: {} });
    await tick(600);   // past the press's own burst guard (500 ms)
    await h2.run('addsound.hearRow', { id: ID });
    await settle();
    assert.equal(h2.statuses.at(-1), 'The copy of this sound on this PC could not be played.');
  } finally { h2.done(); }
});

test('P2 D7: the Connect refresh starts when My sounds is shown (the Sounds view in mode mine) and not for the grid of all sounds', async () => {
  let asked = 0;
  const h = await engineHarness({ sounds: [savedSound(ON)], connect: () => { asked++; return null; } });
  try {
    await settle();
    const a0 = asked;
    h.store.set({ ui: { view: 'sounds', soundsMode: 'all' } });
    await settle();
    assert.equal(asked, a0, 'the grid: no refresh');
    h.store.set({ ui: { view: 'sounds', soundsMode: 'mine' } });
    await settle();
    assert.equal(asked, a0 + 1, 'My sounds: asked at once');
    h.store.set({ ui: { view: 'sounds', soundsMode: 'mine', other: 1 } });
    await settle();
    assert.equal(asked, a0 + 1, 'still shown: not asked again');
    h.store.set({ ui: { view: 'mix', soundsMode: 'mine' } });
    await settle();
    h.store.set({ ui: { view: 'sounds', soundsMode: 'mine' } });
    await settle();
    assert.equal(asked, a0 + 2, 'shown again');
    assert.equal(E.mineShown({ ui: { view: 'sounds', soundsMode: 'mine' } }), true);
    assert.equal(E.mineShown({ ui: { view: 'sounds', soundsMode: 'all' } }), false);
    assert.equal(E.mineShown({ ui: { view: 'sounds' } }), false);
    assert.equal(E.mineShown({ ui: { view: 'addsound' } }), false, 'the old view id is gone');
    h.store.set({ ui: { view: 'sounds', soundsMode: 'all' } });   // ends the 10 s refresh
    await settle();
  } finally { h.done(); }
});

test('P2 tryAgainBlocker (4.2): only a sound that did not work; every load refusal stays, in the same words as a load', () => {
  const T1 = '2026-12-01T10:00:00.000Z';
  const app = (o = {}) => ({ id: ID, source: 'app', title: 'Bass1', stem: 'Bass1', totalBytes: 9000, installedAt: T1, lastResult: 'on the Orba', ...o });
  const failed = app({ failedAt: T1, failedWhy: 'error' });
  const s = state();
  assert.equal(E.tryAgainBlocker(s, env(), failed), null);
  assert.equal(E.loadBlocker(s, env(), failed), 'Bass1 did not work on your Orba. Do not load it again.', 'Use is refused for it');
  for (const r of [app(), app({ installedAt: null, lastResult: null }), app({ installedAt: null, lastResult: 'stopped 3 of 10' }), app({ lastResult: 'partial' }), INC_ROW({ checkedAt: T1 })]) {
    assert.equal(E.tryAgainBlocker(s, env(), r), E.TRY_AGAIN_ONLY, r.lastResult || r.source);
  }
  assert.equal(E.tryAgainBlocker(state({ device: { state: { bassName: 'Bass1' } } }), env(), failed), 'Bass1 is already your Bass sound.', 'failedbass');
  assert.equal(E.tryAgainBlocker(s, env(), null), 'Pick a sound in My sounds first.');
  assert.equal(E.tryAgainBlocker(s, env(), INC_ROW({ checkedAt: T1, failedAt: T1, failedWhy: 'error' })), null, 'a Connect sound that did not work too');
  // Each load gate refuses it, and says what a load of a sound on the Orba says.
  const GATE = 'Make a backup of your Orba first.';
  const gates = [
    ['busy', state({ job: { phase: 'sending' } }), env()],
    ['latch', state({ addSound: { latchStopped: 'Sending Bass1 stopped early: the Orba stopped answering.' } }), env()],
    ['usb', state({ device: { status: 'searching' } }), env()],
    ['control', state({ device: { mode: 'observe', modeReason: 'Waiting for a stable reading.' } }), env()],
    ['battery', state({ device: { state: { battery: 30 } } }), env()],
    ['looper', s, env({ looperPhase: 'recording' })],
    ['gates', s, env({ preflight: { whyNot: k => (k === 'load' ? GATE : null) } })],
  ];
  for (const [what, st, e] of gates) {
    const why = E.tryAgainBlocker(st, e, failed);
    assert.ok(why, what);
    assert.equal(why, E.loadBlocker(st, e, app()), what);
  }
  assert.equal(E.tryAgainBlocker(s, env({ preflight: { whyNot: k => (k === 'load' ? GATE : null) } }), failed), GATE);
});

test('P2 carryCounts (SPEC 7 item 3): the first listing that records a version carries the old first-load record when the latest backup is of that version', async () => {
  const OLD_COUNTS = { 9: '2026-11-30T10:00:00.000Z' };
  for (const [what, backup, seen, want] of [
    ['same version', { id: 'b1', completedAt: '2026-11-29T10:00:00.000Z' }, null, { [SEEN_VERSION]: OLD_COUNTS }],
    ['backup of another version', { id: 'b1', completedAt: '2026-11-29T10:00:00.000Z', version: OTHER_VERSION }, null, undefined],
    ['a simulated backup', { id: 'b1', completedAt: '2026-11-29T10:00:00.000Z', simulated: true }, null, undefined],
    ['the version is known already', { id: 'b1', completedAt: '2026-11-29T10:00:00.000Z' }, ORBA_SEEN(), undefined],
  ]) {
    const box = { calls: [] }, reads = [];
    const hostBackup = { backup: {
      latest: async () => ({ files: 10, bytes: 100, ...backup }),
      read: async (id, name) => { reads.push([id, name]); return { bytes: new TextEncoder().encode(`${backup.version || SEEN_VERSION}\n`) }; },
    } };
    const h = await harnessFor(box, { settings: { loadedCounts: { ...OLD_COUNTS }, ...(seen ? { orbaSeen: seen } : {}) }, sounds: [savedSound(ON)], hostExtra: hostBackup, transfer: ladderTransfer(box, {
      listOnOrba: async () => ({ version: SEEN_VERSION, complete: true, rows: [{ id: ID, result: 'all' }], mode: 'control' }),
    }) });
    try {
      assert.equal(await h.run('addsound.listOrba'), true, what);
      assert.deepEqual(h.store.get().settings.loadedCountsBy, want, what);
      if (!seen && !backup.simulated) assert.deepEqual(reads, [['b1', 'files/temari_factory_content_version.txt']], `${what}: the backup's copy of the version file`);
      if (seen || backup.simulated) assert.deepEqual(reads, [], `${what}: nothing read`);
      assert.deepEqual(h.store.get().settings.loadedCounts, OLD_COUNTS, `${what}: the old record stays on disk`);
    } finally { h.done(); }
  }
});

// ==== P3: the P2 check's frame items (A, H) =========================================================
test('P3 (P2 check A): a sound that did not work and is the Bass, with nothing undecided: SOUND shows Use the stock Bass now…, which asks first and reads the Bass back', async () => {
  const FAILED = { installedAt: '2026-12-01T10:00:00.000Z', lastResult: 'on the Orba', loadedAt: '2026-12-01T10:05:00.000Z', keptAt: '2026-12-01T10:06:00.000Z', failedAt: '2026-12-02T10:00:00.000Z', failedWhy: 'noAnswer' };
  const loads = [];
  const h = await engineHarness({ bass: 'Bass1', sounds: [savedSound(FAILED)], actionsExtra: soundLoadFake(loads) });
  try {
    await settle();
    assert.equal(h.row(ID).stateKey, 'failedbass');
    assert.equal(h.A().lastLoad, null, 'nothing undecided (kept before it failed)');
    // The engine's own reason, not a fixture's: the stock Bass is offered.
    assert.equal(h.api.whyNot('addsound.stockNow'), null);
    const sound = () => V.screenFor(h.store.get(), { place: 'sound' }, { whyNot: (x, a) => h.api.whyNot(x, a), isEnabled: x => !h.api.whyNot(x), selectedRow: () => h.row(ID), now: Date.now() });
    await h.run('addsound.select', { id: ID });
    let sc = sound();
    assert.equal(sc.place, 'failedbass');
    assert.equal(sc.spots.main?.id, 'addsound.stockNow');
    assert.ok(!sc.spots.main.gone, 'Main is shown');
    assert.equal(sc.enter, 'main');
    // Its confirm names the sound it replaces; No loads nothing.
    const c0 = h.confirms.length;
    h.ctx.ui.confirm = async o => { h.confirms.push(o); return false; };
    await h.run('addsound.stockNow');
    assert.equal(h.confirms.length, c0 + 1);
    assert.equal(h.confirms.at(-1).title, 'Use the stock Bass now?');
    assert.match(bodyText(h.confirms.at(-1)), /in place of Bass1\./);
    assert.deepEqual(loads, [], 'cancelled: nothing loaded');
    // Yes: the stock Bass loads; the Orba reports it, so the row is Did not work (no longer the Bass).
    h.ctx.ui.confirm = async o => { h.confirms.push(o); return true; };
    assert.equal(await h.run('addsound.stockNow'), true);
    await settle();
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    assert.equal(h.store.get().device.state.bassName, E.STOCK_BASS_NAME);
    assert.equal(h.row(ID).stateKey, 'failed');
    assert.equal(h.api.whyNot('addsound.stockNow'), 'There is no new Bass sound to replace.', 'nothing left to replace');
    sc = sound();
    assert.equal(sc.place, 'failed');
  } finally { h.done(); }
  // The read-back: the Orba still reports the failed sound after the load: said in red, nothing decided.
  const loads2 = [];
  const h2 = await engineHarness({ bass: 'Bass1', sounds: [savedSound(FAILED)], actionsExtra: (actions, store) => actions.define({ id: 'sound.load', label: 'Load the chosen sound', run: async ({ fileName } = {}) => { loads2.push(fileName); } }) });
  try {
    await settle();
    assert.equal(await h2.run('addsound.stockNow'), true);
    await settle();
    assert.deepEqual(loads2, [E.STOCK_BASS_FILE]);
    assert.deepEqual(h2.statusLog.at(-1), { t: `The Orba still reports Bass1 as its Bass sound. Loading ${E.STOCK_BASS_NAME} did not work. Try again.`, level: 'error', opts: {} });
    assert.equal(h2.row(ID).stateKey, 'failedbass');
  } finally { h2.done(); }
  // Not the Bass any more, or the Orba unplugged: refused with the engine's reasons.
  const h3 = await engineHarness({ bass: 'Epic', sounds: [savedSound(FAILED)] });
  try {
    await settle();
    assert.equal(h3.row(ID).stateKey, 'failed');
    assert.equal(h3.api.whyNot('addsound.stockNow'), 'There is no new Bass sound to replace.');
  } finally { h3.done(); }
});

test('P3 check C: "Use the stock Bass now" works out again after its confirm which sound it replaces: a load decided meanwhile takes the failed sound\'s read-back; a Bass that changed loads nothing', async () => {
  // Bass1 did not work and is the Bass; its load was never kept, so on start it is undecided again (no way back is
  // known, so the stock Bass is the way back: the "waiting" path before the confirm).
  const UNKEPT = { installedAt: '2026-12-01T10:00:00.000Z', lastResult: 'on the Orba', loadedAt: '2026-12-01T10:05:00.000Z', failedAt: '2026-12-01T10:05:30.000Z', failedWhy: 'noAnswer' };
  const loadsNoChange = loads => actions => actions.define({ id: 'sound.load', label: 'Load the chosen sound', run: async ({ fileName } = {}) => { loads.push(fileName); } });
  const loads = [];
  const h = await engineHarness({ bass: 'Bass1', sounds: [savedSound(UNKEPT)], actionsExtra: loadsNoChange(loads) });
  try {
    await settle();
    const ll = h.A().lastLoad;
    assert.deepEqual([ll?.title, ll?.decision], ['Bass1', null], 'undecided again');
    assert.equal(h.row(ID).stateKey, 'failedbass');
    assert.equal(h.api.whyNot('addsound.putBack'), 'There is no earlier Bass sound to put back.');
    assert.equal(h.api.whyNot('addsound.stockNow'), null, 'the stock Bass is the way back');
    // While the question is open the load is decided (a restart's record, the Remote): Bass1 is still the Bass and
    // still did not work, so the second check passes through the failed sound. The stock Bass loads, the Orba still
    // reports Bass1 (this load fake changes nothing): the read-back says so in red.
    h.ctx.ui.confirm = async o => { h.confirms.push(o); h.store.set({ addSound: { ...h.A(), lastLoad: { ...h.A().lastLoad, decision: 'putBack' } } }); return true; };
    assert.equal(await h.run('addsound.stockNow'), true);
    await settle();
    assert.match(bodyText(h.confirms.at(-1)), /in place of Bass1\./);
    assert.deepEqual(loads, [E.STOCK_BASS_FILE]);
    assert.deepEqual(h.statusLog.at(-1), { t: `The Orba still reports Bass1 as its Bass sound. Loading ${E.STOCK_BASS_NAME} did not work. Try again.`, level: 'error', opts: {} });
  } finally { h.done(); }
  // While the question is open the Bass changes to another sound of the user's that did not work (the Orba's own
  // buttons): the load is decided, and the second check would pass through that other sound. The confirm named Bass1,
  // so nothing is loaded and the line says why.
  const OTHER = soundRow('Other', { loadedAt: '2026-11-28T10:00:00.000Z', keptAt: '2026-11-28T10:01:00.000Z', failedAt: '2026-11-30T10:00:00.000Z', failedWhy: 'noAnswer' });
  const loads2 = [];
  const h2 = await engineHarness({ bass: 'Bass1', sounds: [savedSound(UNKEPT), OTHER], actionsExtra: loadsNoChange(loads2) });
  try {
    await settle();
    assert.equal(h2.A().lastLoad?.title, 'Bass1');
    assert.equal(h2.api.whyNot('addsound.stockNow'), null);
    h2.ctx.ui.confirm = async o => { h2.confirms.push(o); setBass(h2.store, 'Other'); await settle(); return true; };
    await h2.run('addsound.stockNow');
    await settle();
    assert.equal(h2.A().lastLoad.decision, 'putBack', 'decided by the Bass change');
    assert.equal(h2.row(OTHER.id).stateKey, 'failedbass');
    assert.deepEqual(loads2, [], 'the stock Bass never replaces a sound the confirm did not name');
    assert.deepEqual(h2.statusLog.at(-1), { t: 'The Bass changed while the question was open: Other is your Bass sound now. Nothing was loaded.', level: 'warn', opts: {} });
    assert.equal(h2.api.whyNot('addsound.stockNow'), null, 'pressed again, it offers to replace Other');
  } finally { h2.done(); }
});

test('P3 (P2 check H): a first listing that cannot confirm control is back records no version, so the next listing still carries the counts and says the Orba is new', async () => {
  const OLD_COUNTS = { 9: '2026-11-30T10:00:00.000Z' };
  const box = { calls: [] };
  let mode = 'observe';
  const hostBackup = { backup: {
    latest: async () => ({ id: 'b1', completedAt: '2026-11-29T10:00:00.000Z', files: 10, bytes: 100 }),
    read: async () => ({ bytes: new TextEncoder().encode(`${SEEN_VERSION}\n`) }),
  } };
  const h = box.h = await harnessFor(box, { settings: { loadedCounts: { ...OLD_COUNTS } }, sounds: [savedSound(ON)], hostExtra: hostBackup, transfer: ladderTransfer(box, {
    listOnOrba: async () => {
      if (mode === 'observe') box.h.store.set({ device: { ...box.h.store.get().device, mode: 'observe', modeReason: 'Waiting for a stable reading.' } });
      return { version: SEEN_VERSION, complete: true, rows: [{ id: ID, result: 'all' }], mode };
    },
  }) });
  try {
    assert.equal(h.api.orba().seen, null, 'a new Orba: not listed yet');
    await h.run('addsound.listOrba');
    await settle();
    assert.deepEqual(h.A().job.error, E.noControlVerify());
    assert.equal(h.store.get().settings.orbaSeen, undefined, 'no version recorded without control');
    assert.equal(h.store.get().settings.loadedCountsBy, undefined, 'nothing carried');
    assert.equal(h.api.orba().expectedVersion, null, 'send, use and check still lead to the listing');
    // Control is back (a restart): the next listing still sees a new Orba.
    mode = 'control';
    h.store.set({ device: { ...h.store.get().device, mode: 'control', modeReason: '' } });
    await settle();
    assert.equal(await h.run('addsound.listOrba'), true);
    await settle();
    assert.equal(h.store.get().settings.orbaSeen?.contentVersion, SEEN_VERSION);
    assert.deepEqual(h.store.get().settings.loadedCountsBy, { [SEEN_VERSION]: OLD_COUNTS }, 'the counts carried on the listing that recorded the version');
    assert.equal(h.A().lastList.line, E.LIST_NEW_TEXT, 'the new-Orba line shows');
  } finally { h.done(); }
});

// ==== P3: the data migration in the engine (SPEC 7 items 2, 4, 5: D6, E1, E2) ===========================
const { LEGACY_SETUP1_FILE } = await import('../src/core/mysounds-migrate.js');
const LEG_ID = `connect:${LEGACY_SETUP1_FILE}`;
const LEG_LIB = { loaded: true, presets: [{ part: 'bass', source: 'user', usesSamples: true, fileName: LEGACY_SETUP1_FILE, name: 'INCEPTION' }], songs: [], roots: [] };
const legHost = { readLibraryBytes: async (_p, f) => (f === LEGACY_SETUP1_FILE ? { bytes: new Uint8Array([60, 63]), root: 'user' } : null), readUserSampleBytes: async () => null };
const MIG_R13A = '2026-12-03T01:52:15.712Z', MIG_DEEP_LOADED = '2026-12-03T01:56:26.129Z';
/** settings.json with the shape the old setup left on the user's PC (SPEC 1.1). */
const migSettings = (o = {}) => ({
  lastView: 'sounds', keymap: {}, addSoundPending: null, testToneFailed: null, confirmedFiles: [],
  inAppRungs: { layout: 'single', tones: ['TestTone1'], steps: {
    r13a: { passedAt: MIG_R13A }, r13b: { passedAt: '2026-12-03T01:54:02.027Z' }, r13c: { bassBefore: 'INCEPTION', passedAt: '2026-12-03T01:54:32.128Z' },
    r13d: { loadedAt: '2026-12-03T01:54:43.871Z', passedAt: '2026-12-03T01:55:09.387Z' }, r13e: { passedAt: '2026-12-03T01:55:30.684Z' } } },
  loadedCounts: { 9: '2026-12-03T01:54:32.000Z', 10: '2026-12-03T01:56:26.000Z' },
  ...o,
});
/** The two sounds the setup and the user made (made-up ids): DeepSubE1 kept, TestTone1 put back (not kept). */
const DEEP = soundRow('DeepSubE1', { count: 10, installedAt: '2026-12-03T01:56:10.454Z', loadedAt: MIG_DEEP_LOADED, keptAt: '2026-12-03T02:20:05.519Z', bassBefore: 'INCEPTION', backRef: LEG_ID }, '2');
const TONE = soundRow('TestTone1', { installedAt: '2026-12-03T01:54:01.779Z', loadedAt: '2026-12-03T01:54:43.871Z', keptAt: null, bassBefore: 'INCEPTION', backRef: LEG_ID }, '1');
const migHarness = (box, o = {}) => engineHarness({ flags: {}, library: LEG_LIB, hostExtra: legHost, sounds: [DEEP, TONE], device: { t: { ports: { layout: 'single' } } }, transfer: ladderTransfer(box), ...o });

test('P3 E1 (SPEC 7 item 5): the user\'s data with DeepSubE1 as the Bass: no question at the start; the records are migrated once and the places are the expected ones', async () => {
  const box = { calls: [] };
  const settings = migSettings();
  const h = box.h = await migHarness(box, { bass: 'DeepSubE1', settings });
  let saved;
  try {
    await settle();
    assert.equal(h.A().lastLoad, null, 'no question opens');
    assert.equal(h.pending.length, 0);
    const s = h.store.get().settings;
    assert.deepEqual(s.connectSounds, { [LEGACY_SETUP1_FILE]: { checkedAt: MIG_R13A, lastBassAt: MIG_DEEP_LOADED } });
    assert.deepEqual(s.orbaSeen, { layout: 'single', contentVersion: null, at: null });
    assert.equal(s.migratedRecords, 1);
    assert.deepEqual(s.inAppRungs, settings.inAppRungs, 'the old records stay on disk');
    assert.deepEqual(s.loadedCounts, settings.loadedCounts);
    // The version is not seeded: Send, Use and Check lead to the listing first.
    assert.equal(h.api.orba().seen, null);
    assert.equal(h.api.orba().expectedVersion, null);
    // MINE: Your Bass now, On your Orba, On your Orba (a Connect sound).
    assert.deepEqual([h.row(DEEP.id)?.state, h.row(TONE.id)?.state, h.row(LEG_ID)?.state], ['Your Bass sound now', 'On your Orba', 'On your Orba']);
    assert.equal(h.row(LEG_ID).source, 'connect');
    assert.ok(h.logs.some(l => l === 'migrated from the old setup: the Connect sound of the old setup, the port layout'), h.logs.join('\n'));
    assert.equal(h.updates.length, 0, 'no sound folder is rewritten');
    saved = structuredClone(s);
  } finally { h.done(); }
  // The next start: migrated before, nothing runs again.
  const box2 = { calls: [] };
  const h2 = box2.h = await migHarness(box2, { bass: 'DeepSubE1', settings: saved });
  try {
    await settle();
    assert.ok(!h2.logs.some(l => /migrated from the old setup/.test(l)));
    assert.deepEqual(h2.store.get().settings.connectSounds, saved.connectSounds);
  } finally { h2.done(); }
});

test('P3 E1: with TestTone1 as the Bass (loaded by the setup, never kept), the start asks: keep it or put INCEPTION back', async () => {
  const box = { calls: [] };
  const h = box.h = await migHarness(box, { bass: 'TestTone1', settings: migSettings() });
  try {
    await settle();
    const ll = h.A().lastLoad;
    assert.deepEqual({ id: ll?.id, title: ll?.title, decision: ll?.decision, bassBefore: ll?.bassBefore, backKind: ll?.backKind, backRef: ll?.backRef },
      { id: TONE.id, title: 'TestTone1', decision: null, bassBefore: 'INCEPTION', backKind: 'mine', backRef: LEG_ID });
    assert.equal(h.pending.at(-1)?.id, TONE.id, 'closing asks too');
    assert.equal(h.row(TONE.id).stateKey, 'bass');
  } finally { h.done(); }
});

test('P3 (SPEC 7 item 2): a simulated run keeps the migrated records in memory only; a test tone that did not work is marked through sounds.update', async () => {
  const box = { calls: [] };
  const at = '2026-12-03T01:55:00.000Z';
  const h = box.h = await migHarness(box, { flags: { mock: true }, bass: 'DeepSubE1', settings: migSettings({ testToneFailed: { at } }) });
  try {
    await settle();
    const s = h.store.get().settings;
    for (const k of ['connectSounds', 'orbaSeen', 'migratedRecords']) assert.equal(Object.hasOwn(s, k), false, `${k} is not saved on a simulated run`);
    assert.equal(h.row(LEG_ID)?.state, 'On your Orba', 'the Connect record is kept in memory');
    assert.deepEqual(h.updates, [[TONE.id, { failedAt: at, failedWhy: 'error' }]]);
    assert.equal(h.row(TONE.id).stateKey, 'failed');
    assert.ok(h.logs.some(l => /migrated from the old setup: .*1 test tone\(s\) that did not work/.test(l)), h.logs.join('\n'));
  } finally { h.done(); }
});

test('P3 E2 (SPEC 7 item 4): the ways back drop the setup\'s; a pending record without way and markers of kind install, load and verify are read as before', async () => {
  assert.deepEqual(E.BACK_WAYS, ['putBack', 'stock']);
  const { createRequire } = await import('node:module');
  const { PENDING_WAYS, cleanPendingBass } = createRequire(import.meta.url)('../src/main/soundstore.js');
  assert.deepEqual(PENDING_WAYS, ['putBack', 'stock']);
  assert.deepEqual(cleanPendingBass({ id: ID, title: 'Bass1', before: 'Old' }), { id: ID, title: 'Bass1', before: 'Old' }, 'main\'s record: no way');
  // settings.addSoundPending as saved (it never had a way): asked again while the Orba reports that sound.
  const cid = `connect:${BOOMY}`;
  const box = { calls: [] };
  const rec = { id: cid, title: 'Boomy', before: 'Old', backRef: OLD.id, at: '2026-12-01T10:00:00.000Z' };
  const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN(), addSoundPending: rec }, bass: 'Boomy', sounds: [OLD], library: BOTH_LIB, hostExtra: bothHost, transfer: ladderTransfer(box) });
  try {
    const ll = h.A().lastLoad;
    assert.deepEqual({ id: ll?.id, decision: ll?.decision, bassBefore: ll?.bassBefore, backRef: ll?.backRef, restored: ll?.restored }, { id: cid, decision: null, bassBefore: 'Old', backRef: OLD.id, restored: true });
  } finally { h.done(); }
  // The transfer marker holds kind, presetName and startedAt only: each kind names its row and step.
  for (const kind of ['install', 'load', 'verify']) {
    const b = { calls: [] };
    const hk = b.h = await engineHarness({ bass: 'Epic', sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], marker: { kind, presetName: PRESET, startedAt: 'then' },
      transfer: ladderTransfer(b, { init: latchedInit('The app was closed while a sound was being sent.', kind) }) });
    try {
      await settle();
      assert.deepEqual({ kind: hk.A().latch?.kind, rowId: hk.A().latch?.rowId }, { kind, rowId: ID }, kind);
    } finally { hk.done(); }
  }
});
