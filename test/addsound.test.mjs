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
  assert.equal(why({}, { takenBy: () => ({ name: 'Epic', stopped: false }) }), 'There is already a sound called Epic. Pick another name.');
  // F7: the name may be another part's sound (My sounds titles are taken for every part): no part is named.
  assert.equal(why({ draft: { part: 'lead' } }, { takenBy: () => ({ name: 'Rumble', stopped: false }) }), 'There is already a sound called Rumble. Pick another name.');
  assert.match(why({}, { takenBy: () => ({ name: 'Bass1', stopped: true }) }), /stopped part way.*Finish sending/);
  assert.match(why({ draft: { analysis: { f0: 300 } } }), /^This note is outside the notes this app can make Bass sounds from \(F#0 to F#3\)\.$/);
  // R2: the chosen part's window (env.windowOf); a draft with no part is sent as a Bass sound, so it is Bass's.
  const win = { windowOf: p => (p === 'bass' ? { min: 8, max: 10, text: 'F#0 to F3' } : { min: 5, max: 10, text: 'F#0 to F6' }) };
  assert.equal(why({ draft: { analysis: { f0: 300 }, part: 'lead' } }, win), null);
  assert.equal(why({ draft: { analysis: { f0: 300 }, part: 'chord' } }, win), null);
  assert.equal(why({ draft: { analysis: { f0: 300 }, part: 'bass' } }, win), 'This note is outside the notes this app can make Bass sounds from (F#0 to F3).');
  assert.equal(why({ draft: { analysis: { f0: 300 }, part: null } }, win), 'This note is outside the notes this app can make Bass sounds from (F#0 to F3).');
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
  // R2: the chosen part's window names the part; before a part is chosen the words name none.
  const draft = (f0, shift = 0, part = 'bass') => ({ phase: 'ready', analysis: { f0 }, shift, part });
  assert.equal(E.shiftBlocker(draft(55), -1, env()), null);
  assert.equal(E.shiftBlocker(draft(55), +1, env()), null);
  assert.equal(E.shiftBlocker(draft(23), -1, env()), 'This is the lowest note this app can make a Bass sound for (F#0 to F#3).');
  assert.equal(E.shiftBlocker(draft(178), +1, env()), 'This is the highest note this app can make a Bass sound for (F#0 to F#3).');
  assert.equal(E.shiftBlocker(draft(178, -3), +1, env()), null, 'the shift counts');
  assert.equal(E.shiftBlocker(draft(23, 0, null), -1, env()), 'This is the lowest note this app can make a sound for (F#0 to F#3).');
  // The engine's env gives each part its own window (windowOf): no part yet is any part's (5 to 10 files, F#0 to F6).
  const win = env({ windowOf: p => (p === 'bass' ? { min: 8, max: 10, text: 'F#0 to F3' } : { min: 5, max: 10, text: 'F#0 to F6' }) });
  assert.equal(E.shiftBlocker(draft(178, 0, null), +1, win), null, 'no part chosen: the note may go above Bass\'s top');
  assert.equal(E.shiftBlocker(draft(178, 0, 'lead'), +1, win), null);
  assert.equal(E.shiftBlocker(draft(178, 0, 'bass'), +1, win), 'This is the highest note this app can make a Bass sound for (F#0 to F3).');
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
  for (const m of ['the note would need 30 samples', 'This note is outside the range this app can make Bass sounds for.', 'This note (A4, 439.9 Hz) is outside the notes this app can make Bass sounds from (F#0 to F3).']) assert.match(E.plainError(err(m)).next, /^Press Change name or note, then Note lower or Note higher/, m);
  // The analyser's own range words are shown as they are; the builder's refusal names the part when it says it.
  assert.equal(E.plainError(err('This note (E0, 20.1 Hz) is outside the notes this app can make sounds from (F#0 to F6).')).text, 'This note (E0, 20.1 Hz) is outside the notes this app can make sounds from (F#0 to F6).');
  assert.equal(E.plainError(err('refused: the note A4 (439.9 Hz) would need 6 samples; only 8 to 10 are allowed for Bass sounds (F#0 to F3)')).text, 'This note is outside the notes this app can make Bass sounds from.');
  assert.equal(E.plainError(err('refused: the note A6 (1760.1 Hz) would need 4 samples; only 5 to 10 are allowed for Lead sounds (F#0 to F6)')).text, 'This note is outside the notes this app can make Lead sounds from.');
  assert.equal(E.plainError(err('the note would need 30 samples')).text, 'This note is outside the notes this app can make sounds from.');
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

test('merged 2026-12-08 (review fix): a song, Practice or a Drum kit pad on the Orba is busy for every send, load and check, as a replay is', () => {
  const song = 'A song or MIDI file is playing on the Orba. Stop it first.';
  assert.equal(E.sidePreflight({ songPlaying: true }), song);
  assert.equal(E.sendBlocker(state(), env({ songPlaying: true })), song);
  assert.equal(E.checkBlocker(state({ addSound: { latchStopped: 'x' } }), env({ songPlaying: true })), song);
  assert.equal(E.sidePreflight({ practiceBusy: 'Practice is playing a beat on the Orba. Stop the beat first.' }), 'Practice is playing a beat on the Orba. Stop the beat first.');
  assert.equal(E.loadBlocker(state(), env({ practiceBusy: 'P.' }), { source: 'app', title: 'Bass1', installedAt: 'x', lastResult: 'on the Orba' }), 'P.');
  assert.equal(E.sidePreflight({ drumPadSounding: true }), 'A drum pad is still sounding on the Orba. Wait a moment.');
  assert.equal(E.sidePreflight({ songPlaying: false, practiceBusy: null, drumPadSounding: false }), null);
  const src = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  const base = src.slice(src.indexOf('const baseEnv = '), src.indexOf('const preflightNow = '));
  assert.match(base, /songPlaying: !!ctx\.engines\.songs\?\.isBusy\?\.\(\)/);
  assert.match(base, /practiceBusy: ctx\.engines\.practice\?\.busyWhy\?\.\(\) \|\| null/);
  assert.match(base, /drumPadSounding: !!ctx\.engines\.drumkit\?\.isSounding\?\.\(\)/);
});

test('a name taken by an own sound that is not on the Orba points to its My sounds button (screen-4)', () => {
  const why = t => E.sendBlocker(state(), env({ takenBy: () => t }));
  // The button by the name the sound's own screen in My sounds gives it.
  assert.equal(why({ name: 'Wobble', stopped: false, stateKey: 'pc' }), 'Wobble is in My sounds. Pick it there and press Send Wobble to my Orba, or type another name.');
  assert.equal(why({ name: 'Wobble', stopped: true, stateKey: 'stopped' }), 'Wobble stopped part way. Pick it in My sounds and press Finish sending Wobble, or type another name.');
  assert.equal(why({ name: 'Epic', stopped: false }), 'There is already a sound called Epic. Pick another name.');
  assert.equal(why({ name: 'Wobble', stopped: false, stateKey: 'onorba' }), 'There is already a sound called Wobble. Pick another name.');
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
  assert.equal(E.resumeWording({ source: 'app', title: 'Bass1', stateKey: 'stopped' }, plan).confirmLabel, 'Finish sending');
  // Simple screens (2026-12-07): only a sound on this PC only that did not work as the Bass is asked this (sendUsesIt).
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
    status: 'ready', mode: 'control', modeReason: '', held: null, holds: [], bassLoaded: [], soundLoaded: [], stops: 0,
    on(ev, fn) { if (!subs.has(ev)) subs.set(ev, new Set()); subs.get(ev).add(fn); return () => subs.get(ev).delete(fn); },
    async holdForFiles(reason, opts = {}) {
      dev.holds.push({ reason, opts });
      dev.held = reason;
      return { transport: { request: async () => { throw new Error('no Orba in this test'); } }, release: async () => { dev.held = null; return { mode: 'control', modeReason: '' }; } };
    },
    noteBassLoaded(o) { dev.bassLoaded.push({ ...o, whileHeld: dev.held }); },
    // As OrbaDevice: noteBassLoaded is noteSoundLoaded('bass', …). Every part's load is kept in soundLoaded.
    noteSoundLoaded(part, o) { dev.soundLoaded.push({ part, ...o }); if (part === 'bass') dev.noteBassLoaded(o); },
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
    // As app.js: settings live in the store and are saved through ctx.settings.save; P4b2a: and written now by
    // ctx.settings.flush (plan 2.14), which a real run's remove records need (the checkers' FLUSH-OPTIONAL-IN-REAL-RUN).
    store.set({ settings: { ...settings } });
    ctx.settings = { get: () => store.get().settings, save: p => { settings.saves = (settings.saves || 0) + 1; store.set({ settings: { ...store.get().settings, ...p } }); }, flush: async () => {} };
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

test('engine: a Drum kit step that stopped early shows on My sounds at once (kitRunStarted, kitRunEnded): Stopped early, Check the Orba', async () => {
  const h = await engineHarness({ transfer: scripted() });
  try {
    assert.equal(h.A().latchStopped, null);
    h.api.kitRunStarted({ kind: 'install', title: 'SUBS13' });
    const t = h.api.transfer;
    t.latch = 'Sending SUBS13 stopped early: the Orba stopped answering.';
    t.info = { endedAt: Date.now(), fileMayBeOpen: true, reconnected: false };
    h.api.kitRunEnded();
    assert.equal(h.A().latchStopped, t.latch, 'latched without a replug');
    assert.equal(h.A().latch.kind, 'install');
    assert.equal(h.A().latch.title, 'SUBS13');
    assert.equal(h.A().latch.rowId, null, 'not put on a My sounds row');
    assert.equal(h.dev.stops, 1, 'the device was told');
    assert.equal(E.recoverySteps(h.store.get())?.next?.id, E.NEXT_ID.check);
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
  // P4b2a: listedThisRun (the `listed` item, plan 2.3): a listing in this app run.
  const good = { backup: { id: 'b', completedAt: '2026-11-29T10:00:00.000Z', files: 3, bytes: 9 }, ticked: true, connectCheckedAt: 1, orba: ORBA_OK, listedThisRun: true };
  const pf = E.preflightItems(base, good);
  // Simple removing (2026-12-07): no `listed` item; a remove lists the Orba by itself.
  assert.deepEqual(pf.auto.map(i => i.id), ['usb', 'control', 'battery', 'connect', 'latch', 'busy', 'backup', 'space', 'orba']);
  assert.ok(pf.auto.every(i => i.ok), JSON.stringify(pf.auto.filter(i => !i.ok)));
  assert.deepEqual(E.GATE_KINDS, ['send', 'resume', 'load', 'verify', 'list', 'putBack', 'remove']);
  for (const k of E.GATE_KINDS) assert.equal(pf.allOk(k), true, k);
  assert.throws(() => pf.whyNot('rungSend'), /no kind/, 'the setup kinds are gone');
  assert.equal(pf.tick.label, 'All four are true for this session');
  assert.equal(pf.tick.statements.length, 4);
  assert.equal(pf.spaceLimit, 200e6);
  assert.match(pf.auto.find(i => i.id === 'backup').detail, /^Backup from /);
  assert.equal(pf.auto.find(i => i.id === 'space').label, 'Your sounds use 0 MB of 200 MB on your Orba');
  assert.equal(pf.auto.find(i => i.id === 'orba').label, 'Your Orba is the one this app knows');
  assert.equal(pf.auto.find(i => i.id === 'orba').detail, 'Listed 1 December 2026.');
  // Simple screens (2026-12-07): the tick stops no press (the first send, load or remove asks it in its confirm).
  const unticked = E.preflightItems(base, { ...good, ticked: false });
  for (const k of E.GATE_KINDS) assert.equal(unticked.whyNot(k), null, k);
  assert.equal(unticked.tick.ticked, false, 'the engine still knows it was not asked yet');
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
  // The table of SPEC 4.5 (P4b2a: with remove, plan 2.3; no `listed` item since removing is simple).
  const row = (...ks) => Object.fromEntries(E.GATE_KINDS.map(k => [k, ks.includes(k)]));
  const ALL = E.GATE_KINDS;
  assert.deepEqual(E.NEEDS_FOR, {
    usb: row(...ALL), control: row(...ALL), connect: row(...ALL), latch: row(...ALL), busy: row(...ALL),
    battery: row('send', 'resume', 'load', 'remove'), backup: row('send', 'resume', 'load', 'remove'), space: row('send', 'resume'),
    orba: row('send', 'resume', 'load', 'verify', 'remove'),
  });
  assert.deepEqual(E.TICK_NEEDS, row());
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
  // Simple screens (2026-12-07): not ticked yet stops nothing (the confirm asks the four things).
  assert.equal(E.sendBlocker(state(), env({ preflight: pfTick })), null);
  assert.equal(E.loadBlocker(state(), env({ preflight: pfTick }), on), null);
  assert.equal(E.resumeBlocker(state(), env({ preflight: pfTick }), stopped), null);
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
  assert.equal(here({ addSound: { draft: { phase: 'empty' } } }), 'My sounds. New sound 1 of 4, Choose a sound. No file is chosen. Next: Choose a sound.');
  // R2: step 2 is PART until a part is chosen (only the parts the note fits are named).
  assert.match(here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Wob', part: null } } }),
    /New sound 2 of 4, Which part is Wob for\? Sound Wob, note A1, 9 sound files\. Next: choose which part it is for: Bass, Lead or Chord\.$/);
  assert.match(here({ addSound: { draft: { phase: 'ready', analysis: { f0: 440, rootNote: 69 }, shift: 0, nameStem: 'Hi', part: null } } }), /Next: choose which part it is for: Lead or Chord\.$/);
  const ready = here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Wob', part: 'bass' } } });
  assert.match(ready, /New sound 3 of 4, Put Wob on your Orba\. Sound Wob, note A1, 9 sound files\. Next: press Put Wob on my Orba\./);
  // Simple screens (2026-12-07): the four things are asked in the confirm, never a step of their own; never a setup step (P1).
  for (const gated of [true, false]) {
    const t = here({ addSound: { draft: { phase: 'ready', analysis: { f0: 55 }, nameStem: 'Wob', part: 'bass' }, checklist: { gated, tick: { ticked: false } } } });
    assert.match(t, /Next: press Put Wob on my Orba\.$/, String(gated)); assert.doesNotMatch(t, /Setup|INCEPTION|four things/);
  }
  assert.match(here({ addSound: { job: { phase: 'listing', kind: 'list' } } }), /^My sounds\. Listing what is on your Orba\. It only reads\. Nothing is written\.$/);
  // A stop: the recovery step that is now.
  assert.match(here({ addSound: { draft: { phase: 'empty' }, recovery: { steps: [{ text: E.RECOVERY_TEXT.wait, state: 'done' }, { text: E.RECOVERY_TEXT.check, state: 'now' }] } } }), /Next: Press Check the Orba\.$/);
  // An undecided load: keep it or put the old one back.
  assert.match(here({ device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', decision: null } } }), /Next: press Keep Wob, or pick another Bass sound on the Sounds screen\.$/, 'no known way back (backKind)');
  assert.match(here({ device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', backKind: 'library', decision: null } } }), /^My sounds\. Wob is your Bass now\. Next: press Keep Wob, or Put Epic back\.$/);
  for (const t of [ready, loading]) assert.doesNotMatch(t, TECH);
  for (const t of [ready]) assert.doesNotMatch(t, /sample/i, 'sound files, never samples');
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
    assert.match(h.api.whyNot('addsound.stockNow'), /no new sound/);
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

test('engine v1 E1-D, simple screens: the four things are one line in the first confirm; its Yes ticks; an unplug asks them again (no status, no screen); the listing is kept', async () => {
  const box = { calls: [] };
  const answers = [];
  const h = await unlocked(box, { sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], confirm: () => answers.shift() ?? false });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(E.UNPLUG_TICK_TEXT, undefined, 'never said: the next confirm asks');
    // Ticked already (unlocked): the load confirm has no safety line.
    await h.run('addsound.load');
    assert.ok(!bodyText(h.confirms.at(-1)).includes(E.SAFETY_LINE), bodyText(h.confirms.at(-1)));
    h.dev.emit('status', 'searching');
    h.dev.emit('status', 'ready');
    await settle();
    assert.equal(h.A().checklist.tick.ticked, false);
    assert.equal(h.api.whyNot('addsound.load'), null, 'no press waits for the tick');
    assert.equal(h.A().checklist.auto.find(i => i.id === 'orba').ok, true, 'the listing stays');
    // Not now: asked, still not ticked. Yes: the tick.
    await h.run('addsound.load');
    assert.ok(bodyText(h.confirms.at(-1)).endsWith(E.SAFETY_LINE), bodyText(h.confirms.at(-1)));
    assert.equal(h.A().checklist.tick.ticked, false);
    answers.push(true);
    await h.run('addsound.load');
    await settle();
    assert.ok(bodyText(h.confirms.at(-1)).endsWith(E.SAFETY_LINE));
    assert.equal(h.A().checklist.tick.ticked, true, 'the Yes was the tick');
    assert.deepEqual(h.statusLog.filter(x => /four things/.test(x.t)), []);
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
  // Every gate is open (a remove lists the Orba by itself when this app run has no listing yet).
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
  assert.deepEqual(E.BACK_WAYS, ['putBack', 'stock', 'heard'], 'the setup ways back are gone (P1); heard: HEARD asks (F5)');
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
  assert.equal(here({ mySounds: [kick({ stateKey: 'onorba' })], selected: kick().id }), 'My sounds. New sound 4 of 4, Use Kick as your Bass. Sound Kick, note A1, 9 sound files. Next: press Use Kick as my Bass.');
  // After Keep (or any decision): it is the Bass.
  const kept = here({ mySounds: [kick({ stateKey: 'bass' })], lastLoad: { title: 'Kick', bassBefore: 'Epic', decision: 'kept' } }, { state: { bassName: 'Kick' } });
  assert.equal(kept, 'My sounds. Kick is your Bass sound. Sound Kick, note A1, 9 sound files. Next: press Add another sound.');
  // Undecided: step 5.
  const undecided = here({ mySounds: [kick({ stateKey: 'bass' })], lastLoad: { title: 'Kick', bassBefore: 'Epic', backKind: 'library', decision: null } }, { state: { bassName: 'Kick' } });
  assert.equal(undecided, 'My sounds. Kick is your Bass now. Next: press Keep Kick, or Put Epic back.');
  assert.match(E.describeState({ ui: { view: 'sounds', soundsMode: 'mine' }, device: { state: { bassName: 'Wob' } }, addSound: { draft: { phase: 'empty' }, lastLoad: { title: 'Wob', bassBefore: 'Epic', decision: null } } }), /^My sounds\. Wob is your Bass now\. Next:/);
  // Stopped part way, and saved but not sent: the shown button in My sounds.
  assert.match(here({ mySounds: [kick({ stateKey: 'stopped' })] }), /New sound 3 of 4, Finish sending Kick\..*Next: press Finish sending Kick\.$/);
  assert.match(here({ mySounds: [kick({ stateKey: 'pc' })] }), /New sound 3 of 4, Put Kick on your Orba\..*Next: press Send Kick to my Orba\.$/);
  assert.match(here({ mySounds: [kick({ stateKey: 'partial' })] }), /Next: Type another name\.$/);
  // A new name: its part first (PART), then as before.
  assert.match(here({ mySounds: [] }), /New sound 2 of 4, Which part is Kick for\?.*Next: choose which part it is for: Bass, Lead or Chord\.$/);
  assert.match(here({ mySounds: [], draft: { phase: 'ready', analysis: { f0: 55, rootNote: 33 }, shift: 0, nameStem: 'Kick', part: 'bass' } }), /New sound 3 of 4, Put Kick on your Orba\..*Next: press Put Kick on my Orba\.$/);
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
    'My sounds. New sound 4 of 4, Use Kick as your Bass. Sound Kick, note A1, 9 sound files. Next: press Use Kick as my Bass.');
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
    // R2: PART first (step 2), then SEND.
    assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 'part');
    assert.equal(await h.run('addsound.partPick', { part: 'bass' }), true);
    assert.equal(h.A().draft.part, 'bass');
    assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 'send');
    const n = h.confirms.length;
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    // Simple screens (2026-12-07): one press, one confirm. The send goes on to the load with RUN still up (never USE
    // or SEND for a moment), then the Keep question.
    assert.equal(h.confirms.length, n + 1, 'one confirm for both');
    assert.equal(h.confirms.at(-1).title, 'Put Wob on your Orba and use it as your Bass?');
    assert.equal(h.confirms.at(-1).confirmLabel, 'Put it on and use it');
    assert.match(bodyText(h.confirms.at(-1)), /^This sends 9 sound files and its settings file \(.*\) to the Orba and reads every file back to check it \(about 1 minute\)\. Then it loads Wob as your Bass sound\. This cannot be made fully safe\./);
    assert.deepEqual(seen.keys, ['run-load', 'decide-wait']);
    assert.ok(h.statusLog.some(x => x.t === 'Wob is on your Orba. Every file was checked. Now it loads as your Bass sound.'));
    assert.ok(!h.statusLog.some(x => /Nothing is loaded yet|Next: use it as your Bass/.test(x.t)), 'never says the load is still to do');
    assert.equal(h.A().loadNext, null);
    assert.equal(h.A().lastLoad?.title, 'Wob');
    assert.equal(h.A().lastLoad?.decision, null, 'the Keep question is next');
    assert.equal(h.store.get().device.state.bassName, 'Wob');
  } finally { seen.off(); h.done(); }
});

test('R2 PART: each new file asks its part again; partPick takes only a part the note fits; the send window is the part\'s', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { actionsExtra: soundLoadFake(loads) });
  try {
    const low = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: low.length, bytes: low }));
    assert.equal(h.A().draft.phase, 'ready');
    assert.equal(h.A().draft.part, null, 'no part until PART');
    assert.deepEqual(h.A().draft.analysis.parts, ['bass', 'lead', 'chord']);
    assert.deepEqual(E.draftParts(h.A().draft), ['bass', 'lead', 'chord']);
    assert.equal(h.api.rangeText(), 'F#0 to F6', 'no part yet: any part\'s notes');
    assert.equal(h.api.rangeText('bass'), 'F#0 to F3');
    assert.equal(h.api.rangeHz('bass'), 'about 23 to 180 Hz');
    assert.equal(h.api.rangeHz(null), 'about 23 to 1440 Hz');
    assert.equal(await h.run('addsound.partPick', { part: 'lead' }), true);
    assert.equal(h.A().draft.part, 'lead');
    assert.equal(h.api.rangeText(), 'F#0 to F6', 'the chosen part\'s notes');
    // A note too high for Bass: PART has Lead and Chord only, and Bass is refused.
    const high = sawWav(440, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'High.wav', size: high.length, bytes: high }));
    assert.equal(h.A().draft.phase, 'ready', 'a note above F3 is no longer refused before the part is chosen');
    assert.equal(h.A().draft.part, null, 'each new file asks its part again');
    assert.deepEqual(h.A().draft.analysis.parts, ['lead', 'chord']);
    assert.match(h.api.whyNot('addsound.partPick', { part: 'bass' }), /^This note is outside the notes this app can make Bass sounds from\.$/);
    assert.equal(h.api.whyNot('addsound.partPick', { part: 'chord' }), null);
    await h.run('addsound.partPick', { part: 'bass' });
    assert.equal(h.A().draft.part, null, 'a part that does not fit is never set');
    assert.equal(await h.run('addsound.partPick', { part: 'chord' }), true);
    assert.equal(h.A().draft.part, 'chord');
    assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 'send');
    assert.equal(h.api.whyNot('addsound.send'), null, 'a Chord sound of 6 files is in Chord\'s window');
    assert.ok(h.api.tabPart() === null || ['bass', 'lead', 'chord', 'drum'].includes(h.api.tabPart()), 'the Sounds tab\'s part, or none');
  } finally { h.done(); }
});

test('simple screens: a new sound whose load cannot start after its send stays on the Orba and says why (no second question)', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { actionsExtra: soundLoadFake(loads) });
  try {
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    // The battery drops under the load's limit while the sound is sent.
    const orig = h.ctx.host.sounds.update;
    h.ctx.host.sounds.update = async (id, patch) => {
      if (patch?.lastResult === 'on the Orba' || patch?.installedAt) h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 20 } } });
      return orig(id, patch);
    };
    const n = h.confirms.length;
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    assert.equal(h.confirms.length, n + 1, 'never a second question');
    assert.equal(h.A().mySounds.find(r => r.title === 'Wob')?.stateKey, 'onorba');
    assert.equal(h.A().lastLoad, null, 'nothing was loaded');
    assert.equal(h.A().loadNext, null);
    assert.match(h.statusLog.at(-1).t, /^Wob is on your Orba, but it was not loaded: /);
    assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 'orbawait-battery', 'USE, under its battery card');
  } finally { h.done(); }
});

test('simple screens: Send {t} to my Orba… on a sound on this PC only puts it on and uses it as the Bass after one question; Finish sending loads nothing', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { actionsExtra: soundLoadFake(loads), sounds: [savedSound()] });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(h.row(ID).stateKey, 'pc');
    const n = h.confirms.length;
    assert.equal(await h.run('addsound.resume', { id: ID }), true);
    await settle();
    assert.equal(h.confirms.length, n + 1, 'one question for both');
    assert.equal(h.confirms.at(-1).title, 'Put Bass1 on your Orba and use it as your Bass?');
    assert.equal(h.confirms.at(-1).confirmLabel, 'Put it on and use it');
    assert.match(bodyText(h.confirms.at(-1)), /^This sends 9 sound files and its settings file \(.*\) to the Orba and reads every file back to check it \(about 1 minute\)\. Then it loads Bass1 as your Bass sound\. This cannot be made fully safe\./);
    assert.deepEqual(box.calls.map(c => c[0]), ['install', 'load']);
    assert.ok(h.statusLog.some(x => x.t === 'Bass1 is on your Orba. Every file was checked. Now it loads as your Bass sound.'));
    assert.equal(h.A().loadNext, null);
    assert.equal(h.A().lastLoad?.title, 'Bass1');
    assert.equal(h.A().lastLoad?.decision, null, 'the Keep question is next');
    assert.equal(h.store.get().device.state.bassName, 'Bass1');
  } finally { h.done(); }
  // Finish sending (a send that stopped part way) asks its own question and loads nothing.
  const box2 = { calls: [] };
  const h2 = await unlocked(box2, { sounds: [savedSound({ lastResult: 'stopped 3 of 10' })] });
  try {
    await h2.run('addsound.select', { id: ID });
    assert.equal(await h2.run('addsound.resume', { id: ID }), true);
    await settle();
    assert.equal(h2.confirms.at(-1).title, 'Finish sending Bass1?');
    assert.deepEqual(box2.calls.map(c => c[0]), ['install']);
    assert.equal(h2.A().lastLoad, null);
  } finally { h2.done(); }
});

test('simple screens review 2: which sends go on to load (sendUsesIt); a Stop, a late Stop or a part-way send loads nothing on both paths; a sound that did not work is only sent', async () => {
  // The rule, for every kind of row.
  const app = (o = {}) => ({ source: 'app', title: 'Bass1', stateKey: 'pc', ...o });
  assert.equal(E.sendUsesIt(app()), true);
  assert.equal(E.sendUsesIt(app({ stateKey: 'stopped' })), false, 'Finish sending');
  assert.equal(E.sendUsesIt(app({ stateKey: 'onorba' })), false);
  assert.equal(E.sendUsesIt(app({ failedAt: '2026-12-01T10:00:00.000Z' })), false, 'did not work as the Bass');
  assert.equal(E.sendUsesIt(app({ lastResult: 'load failed 2026-12-01' })), false, 'the old did-not-work mark');
  assert.equal(E.sendUsesIt({ source: 'connect', title: 'INCEPTION', stateKey: 'connect' }), false, 'a Connect sound');
  assert.equal(E.sendUsesIt(null), false);
  const ok = { status: 'written', readBackEqual: true, listed: true };
  const all = { wavs: Array.from({ length: 9 }, () => ok), preset: ok, presetAlreadyThere: false };
  // how: stop (Stop inside the send, after the last file), late (Stop after the send returned, while the row is
  // written: the job still says sending), part (a Stop after 4 files). path: a new sound (send) or Send again (resume).
  for (const path of ['send', 'resume']) for (const how of ['stop', 'late', 'part']) {
    const what = `${path} ${how}`;
    const box = { calls: [] }, loads = [];
    const h = await unlocked(box, { actionsExtra: soundLoadFake(loads), sounds: path === 'resume' ? [savedSound()] : [], transfer: ladderTransfer(box, { installAndVerify: async () => {
      box.calls.push(['install']);
      if (how === 'late') return { ok: true, mode: 'control', rate: { bytes: 2000, ms: 1000 } };
      await box.h.run('addsound.stop');
      throw Object.assign(new Error('Stopped: you asked to stop.'), { kind: 'cancel', details: how === 'part' ? { wavs: Array.from({ length: 4 }, () => ok), preset: null } : all });
    } }) });
    try {
      if (how === 'late') {
        const orig = h.ctx.host.sounds.update;
        h.ctx.host.sounds.update = async (id, patch) => { if (patch?.lastResult === 'on the Orba') await h.run('addsound.stop'); return orig(id, patch); };
      }
      if (path === 'send') {
        const wav = sawWav(55, 0.5);
        await withDecoder(() => h.run('addsound.drop', { name: 'Bass1.wav', size: wav.length, bytes: wav }));
        assert.equal(await h.run('addsound.send'), true, what);
      } else {
        await h.run('addsound.select', { id: ID });
        assert.equal(await h.run('addsound.resume', { id: ID }), true, what);
      }
      await settle();
      assert.deepEqual(box.calls.map(c => c[0]), ['install'], `${what}: no load`);
      assert.equal(h.A().lastLoad, null, what);
      assert.equal(h.A().loadNext, null, what);
      const row = h.A().mySounds.find(r => r.title === 'Bass1');
      assert.equal(row?.stateKey, how === 'part' ? 'stopped' : 'onorba', what);
      if (how !== 'part') {
        assert.ok(h.statusLog.some(x => x.t === 'Bass1 is on your Orba. Every file was checked. Nothing is loaded yet. Next: use it as your Bass sound.'), what);
        assert.equal(V.screenFor(h.store.get(), { place: path === 'send' ? 'flow' : 'sound' }, liveEnvOf(h)).key, path === 'send' ? 'use' : 'sound', what);
      }
    } finally { h.done(); }
  }
  // A sound that did not work as the Bass and was removed: Send again asks the send-only question and loads nothing.
  const box = { calls: [] };
  const h = await unlocked(box, { sounds: [savedSound({ failedAt: '2026-12-01T10:00:00.000Z', removedAt: '2026-12-02T10:00:00.000Z', lastResult: 'removed', installedAt: null })] });
  try {
    await h.run('addsound.select', { id: ID });
    assert.equal(h.row(ID).stateKey, 'pc', JSON.stringify(h.row(ID)));
    assert.equal(await h.run('addsound.resume', { id: ID }), true);
    await settle();
    assert.equal(h.confirms.at(-1).title, 'Put Bass1 on your Orba?');
    assert.equal(h.confirms.at(-1).confirmLabel, 'Put it on the Orba');
    assert.deepEqual(box.calls.map(c => c[0]), ['install']);
    assert.equal(h.A().lastLoad, null);
  } finally { h.done(); }
});

test('simple screens review: a Stop pressed while a new sound is sent leaves it on the Orba and loads nothing; Use is the next press', async () => {
  const ok = { status: 'written', readBackEqual: true, listed: true };
  // cancel: the stop came after the last file; done: Stop was pressed while the last step ran and the send ended well.
  for (const how of ['cancel', 'done']) {
    const box = { calls: [] }, loads = [];
    const h = await unlocked(box, { actionsExtra: soundLoadFake(loads), transfer: ladderTransfer(box, { installAndVerify: async (t, sound, o) => {
      box.calls.push(['install', sound.presetName]);
      await box.h.run('addsound.stop');
      assert.equal(o.isCancelled(), true, how);
      if (how === 'cancel') throw Object.assign(new Error('Stopped: you asked to stop.'), { kind: 'cancel', details: { wavs: Array.from({ length: 9 }, () => ok), preset: ok, presetAlreadyThere: false } });
      return { ok: true, mode: 'control', rate: { bytes: 2000, ms: 1000 } };
    } }) });
    try {
      const wav = sawWav(55, 0.5);
      await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
      assert.equal(await h.run('addsound.send'), true, how);
      await settle();
      assert.deepEqual(box.calls.filter(c => c[0] === 'load'), [], `${how}: no load`);
      assert.equal(h.A().lastLoad, null, how);
      assert.equal(h.A().loadNext, null, how);
      assert.equal(h.A().mySounds.find(r => r.title === 'Wob')?.stateKey, 'onorba', how);
      assert.ok(h.statusLog.some(x => x.t === 'Wob is on your Orba. Every file was checked. Nothing is loaded yet. Next: use it as your Bass sound.'), how);
      assert.ok(!h.statusLog.some(x => /Now it loads/.test(x.t)), `${how}: never says it loads`);
      assert.equal(V.screenFor(h.store.get(), { place: 'flow' }, liveEnvOf(h)).key, 'use', how);
    } finally { h.done(); }
  }
});

test('simple screens review: the load after a send asks its gates again once the PC copy is read, and is busy for every other press meanwhile', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { actionsExtra: soundLoadFake(loads) });
  try {
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    // The battery drops while the load reads the PC copy (after its first check of the gates).
    const read = h.ctx.host.sounds.read, seen = {};
    h.ctx.host.sounds.read = async id => {
      if (h.A().loadNext) {
        seen.busy = h.api.whyNot('addsound.load', { id: h.A().loadNext });
        h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 20 } } });
      }
      return read(id);
    };
    const n = h.confirms.length;
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    assert.match(seen.busy || '', /^Wait until the current job on the Orba finishes\./, 'loadNext is busy for the other presses');
    assert.equal(h.confirms.length, n + 1, 'never a second question');
    assert.deepEqual(box.calls.filter(c => c[0] === 'load'), [], 'nothing was loaded');
    assert.equal(h.A().lastLoad, null);
    assert.equal(h.A().loadNext, null);
    assert.match(h.statusLog.at(-1).t, /^Wob is on your Orba, but it was not loaded: /);
  } finally { h.done(); }
});

test('simple screens review: an unplug while a send, load or remove question is open asks the four things again before anything runs', async () => {
  // Ticked (unlocked): the first question has no safety line; the cable is moved while it is open, then Yes. The same
  // question comes again with the four things: Not now loads nothing; Yes loads, and that Yes is the tick.
  for (const second of [false, true]) {
    const box = { calls: [] };
    const answers = [true, second];
    let h = null, unplug = true;
    h = box.h = await unlocked(box, { sounds: [savedSound({ installedAt: 'x', lastResult: 'on the Orba' })], confirm: async () => {
      if (unplug) { unplug = false; h.dev.emit('status', 'searching'); h.dev.emit('status', 'ready'); await settle(); }
      return answers.shift() ?? false;
    } });
    try {
      await h.run('addsound.select', { id: ID });
      const n = h.confirms.length;
      await h.run('addsound.load');
      await settle();
      assert.equal(h.confirms.length, n + 2, 'asked again');
      assert.ok(!bodyText(h.confirms.at(-2)).includes(E.SAFETY_LINE));
      assert.ok(bodyText(h.confirms.at(-1)).endsWith(E.SAFETY_LINE), bodyText(h.confirms.at(-1)));
      assert.equal(h.confirms.at(-1).title, h.confirms.at(-2).title, 'the same question');
      assert.equal(box.calls.filter(c => c[0] === 'load').length, second ? 1 : 0, String(second));
      assert.equal(h.A().checklist.tick.ticked, second);
    } finally { h.done(); }
  }
});

// ==== P1: the new safety (SPEC 4.3, 4.5, 5.1, 5.4-5.6) ===================================================
const { MockTransport, MOCK_CONTENT_VERSION } = await import('../src/core/mock.js');
const { mockStoreSounds, mockConnectSound } = await import('../src/core/mockconnect.js');
const { planUserPresetInstall } = await import('../src/core/install.js');
const { SET: FILE_SET } = await import('../src/core/files.js');
const frameIs = (group, param) => p => p[0] === FILE_SET && p[1] === group && ((p[2] << 8) | p[3]) === param;
const OPEN_WRITE = frameIs(0x09, 0x0001), DELETE_FILE = frameIs(0x09, 0x0003), MKDIR = frameIs(0x09, 0x0008), ASSIGN = frameIs(0x03, 0x0027), SELECT = frameIs(0x03, 0x0022);
/** The Lead and Chord assigns (03@0029, 03@0028): an own Lead or Chord sound loads through these, never the Bass's. */
const ASSIGN_LEAD = frameIs(0x03, 0x0029), ASSIGN_CHORD = frameIs(0x03, 0x0028);
/** The frames that change something on the Orba: OpenForWrite, delete, new folder, an Assign (Bass, Lead, Chord), Select. */
const changing = frames => frames.filter(p => OPEN_WRITE(p) || DELETE_FILE(p) || MKDIR(p) || ASSIGN(p) || ASSIGN_LEAD(p) || ASSIGN_CHORD(p) || SELECT(p));
/** One generated sound (Mock1, real bytes) as host.sounds keeps it, and its sound files. */
const [MS] = mockStoreSounds(1);
const MS_PRESET = `${MS.id}.artipreset`;
const MS_SAMPLES = Object.fromEntries(MS.samples.map(x => [x.name, x.bytes]));
const msRow = (manifest = {}) => ({ id: MS.id, presetName: MS_PRESET, presetBytes: MS.presetBytes, poolFolder: MS.poolFolder, manifest: { ...structuredClone(MS.manifest), ...manifest } });
const ON = { installedAt: '2026-12-01T10:00:00.000Z', lastResult: 'on the Orba' };
/** A simulated Orba (port layout 'single'), with Mock1's files on it unless asked not to (P4b2a: and the remove seeds when asked). */
function simOrba({ withSound = true, removeSeeds = false } = {}) {
  const t = new MockTransport({ layout: 'single', files: { latencyMs: 0, removeSeeds } });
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
  const body = src.slice(src.indexOf('async function checkOrba('), src.indexOf('// ---- F3: the checklist'));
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
    const said = h.statuses.find(x => x.startsWith('This app now knows your Orba. If it was updated, the first load of each size of sound warns you again. Listed just now: 1 of your sounds is on your Orba.'));
    assert.ok(said, h.statuses.slice(-3).join(' | '));
    // Feedback 2026-12-08: the sound files of every part folder, for the Sounds screen, and how many there are.
    assert.match(said, / Your Orba has \d+ sounds(, \d+ of them not stock)?\. The Sounds screen now loads only these\.$/);
    const of = h.A().orbaFiles;
    assert.equal(of.version, MOCK_CONTENT_VERSION);
    assert.deepEqual(Object.keys(of.parts), ['drum', 'bass', 'chord', 'lead']);
    assert.ok(of.parts.bass.length > 0 && of.parts.drum.length > 0, JSON.stringify(of.parts));
    assert.deepEqual(h.store.get().settings.orbaFiles, of, 'kept in settings');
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
    assert.ok(h.statuses.slice(k).some(x => x.startsWith('Listed just now: 1 of your sounds is on your Orba. Your Orba has ')));
    assert.ok(!h.statuses.slice(k).some(x => /now knows your Orba/.test(x)));
  } finally { h.done(); }
});

// ==== feedback 2026-12-08: what is on the Orba, per part, for the Sounds screen (settings.orbaFiles) ====
const HEX = n => String(n).repeat(32).slice(0, 32);
const ORBA_FILES = (o = {}) => ({ version: SEEN_VERSION, at: '2026-12-08T10:00:00.000Z',
  parts: { drum: [`Kit_${HEX(1)}.artipreset`], bass: [`Low_${HEX(2)}.artipreset`], chord: [], lead: [`Electro-Acoustic_${HEX(3)}.artipreset`] }, ...o });

test('orbaFiles (feedback 2026-12-08): cleanOrbaFiles keeps only sound file names of the four parts, for a 40-digit version; the count and its words', () => {
  assert.equal(E.cleanOrbaFiles(null), null);
  assert.equal(E.cleanOrbaFiles([]), null);
  assert.equal(E.cleanOrbaFiles({ version: 'short', parts: {} }), null, 'no version, no list');
  assert.equal(E.cleanOrbaFiles({ version: SEEN_VERSION }), null, 'no parts, no list');
  const c = E.cleanOrbaFiles({ version: SEEN_VERSION.toUpperCase(), at: 7, parts: {
    bass: [`B_${HEX(2)}.artipreset`, `B_${HEX(2)}.artipreset`, `tmp_B_${HEX(2)}.artipreset`, `._B_${HEX(2)}.artipreset`, 'a.wav', 5, `../x_${HEX(2)}.artipreset`],
    lead: 'nope', other: [`O_${HEX(4)}.artipreset`] } });
  assert.deepEqual(c, { version: SEEN_VERSION, at: null, parts: { drum: [], bass: [`B_${HEX(2)}.artipreset`], chord: [], lead: [] } });
  assert.deepEqual(E.orbaFilesCount(ORBA_FILES(), new Set([`Kit_${HEX(1)}.artipreset`])), { all: 3, own: 2 });
  assert.deepEqual(E.orbaFilesCount(ORBA_FILES(), new Set([`kit_${HEX(1)}.ARTIPRESET`])), { all: 3, own: 2 }, 'stock names match in any case');
  assert.equal(E.orbaFilesText({ all: 180, own: 3 }), 'Your Orba has 180 sounds, 3 of them not stock. The Sounds screen now loads only these.');
  assert.equal(E.orbaFilesText({ all: 1, own: 0 }), 'Your Orba has 1 sound. The Sounds screen now loads only these.');
});

test('listedSounds (the review of 2026-12-08): the listed sounds in the stock or library spelling; My sounds\' own sounds are left out (they load only from My sounds)', () => {
  const STOCK = `Orba2Bass_${HEX(9)}.artipreset`, LIB = `Pad_${HEX(8)}.artipreset`, OWN = `Theirs_${HEX(7)}.artipreset`;
  const APP = `Wob_${HEX(6)}.artipreset`, CONN = `Conn_${HEX(5)}.artipreset`;
  const files = { version: SEEN_VERSION, parts: { drum: [], bass: [STOCK.toLowerCase(), OWN, APP, CONN.toUpperCase().replace('.ARTIPRESET', '.artipreset')], chord: [LIB.toLowerCase()], lead: [] } };
  const rows = [{ id: 'a', source: 'app', stem: 'Wob' }, { id: 'c', source: 'connect', fileName: CONN }];
  const got = E.listedSounds(files, { stock: new Set([STOCK]), library: [{ fileName: LIB, part: 'chord' }], rows });
  assert.deepEqual([...got], [[STOCK, 'bass'], [OWN, 'bass'], [LIB, 'chord']], 'stock and library spelling; this app\'s Wob and the Connect sound are left out');
  // A stock file is never left out, even when a sound of this app has its stem.
  assert.deepEqual([...E.listedSounds(files, { stock: new Set([STOCK]), rows: [{ source: 'app', stem: 'Orba2Bass' }] })].map(([f]) => f).includes(STOCK), true);
  assert.equal(E.listedSounds(null).size, 0);
  assert.equal(E.mineKeyOf(rows), 'a:wob|c:' + CONN.toLowerCase());
  assert.equal(E.mineKeyOf(null), '');
});

test('orbaFiles (the review of 2026-12-08): Remove then Keep it leaves the list as it was; a remove drops the sound', async () => {
  const LOW = `Low_${HEX(2)}.artipreset`;
  const files = ORBA_FILES({ parts: { drum: [], bass: [LOW, PRESET], chord: [], lead: [] } });
  const box = { confirm: () => false };
  const h = await rmReal(box, { settings: { orbaFiles: files } });
  try {
    assert.deepEqual(h.A().orbaFiles?.parts.bass, [PRESET, LOW], 'sorted');
    await h.run('addsound.remove');
    await settle();
    assert.ok(box.calls.some(c => c[0] === 'check'), 'the pre-check ran');
    assert.ok(!box.calls.some(c => c[0] === 'remove'), 'Keep it: nothing was removed');
    assert.deepEqual(h.A().orbaFiles?.parts.bass, [PRESET, LOW], 'the sound is still on the Orba, so it stays in the list');
    box.confirm = () => true;
    assert.equal(await h.run('addsound.remove'), true);
    await settle();
    assert.ok(box.calls.some(c => c[0] === 'remove'));
    assert.deepEqual(h.A().orbaFiles?.parts.bass, [LOW], 'removed: the Sounds screen no longer offers it');
  } finally { h.done(); }
});

test('orbaFiles (the review of 2026-12-08): a listing whose version this app cannot keep says the Sounds screen still offers the stock list', async () => {
  const box = { calls: [] };
  const parts = { drum: [], bass: [`New_${HEX(5)}.artipreset`], chord: [], lead: [] };
  const h = await harnessFor(box, { settings: {}, sounds: [savedSound(ON)], transfer: ladderTransfer(box, {
    listOnOrba: async (t, rows) => ({ version: 'v1.3.1 factory content', complete: true, rows: rows.map(r => ({ id: r.id, result: 'none' })), unnamedFolders: 0, presets: parts, mode: 'control' }),
  }) });
  try {
    await h.run('addsound.listOrba');
    assert.equal(h.A().orbaFiles, null);
    assert.ok(!h.statuses.some(x => /now loads only these/.test(x)), h.statuses.slice(-2).join(' | '));
    assert.ok(h.statuses.some(x => x.endsWith(E.ORBA_FILES_NOT_KEPT)), h.statuses.slice(-2).join(' | '));
  } finally { h.done(); }
});

test('orbaFiles (feedback 2026-12-08): published for the content version this app knows; another version, or a changed Orba, publishes none', async () => {
  const box = { calls: [] };
  const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN(), orbaFiles: ORBA_FILES() }, sounds: [savedSound(ON)], transfer: ladderTransfer(box) });
  try {
    assert.deepEqual(h.A().orbaFiles, ORBA_FILES(), 'the saved list, for the Orba this app knows');
  } finally { h.done(); }
  const box2 = { calls: [] };
  const h2 = await harnessFor(box2, { settings: { orbaSeen: ORBA_SEEN(), orbaFiles: ORBA_FILES({ version: 'b'.repeat(40) }) }, sounds: [savedSound(ON)], transfer: ladderTransfer(box2) });
  try {
    assert.equal(h2.A().orbaFiles, null, 'a list of another content version is not used');
  } finally { h2.done(); }
  // A listing that finds another version and no part folders (an older listing result) keeps no list.
  const box3 = { calls: [] };
  const h3 = await harnessFor(box3, { settings: { orbaSeen: ORBA_SEEN(), orbaFiles: ORBA_FILES() }, sounds: [savedSound(ON)], transfer: ladderTransfer(box3, {
    listOnOrba: async (t, rows) => ({ version: 'c'.repeat(40), complete: true, rows: rows.map(r => ({ id: r.id, result: 'none' })), unnamedFolders: 0 }),
  }) });
  try {
    assert.deepEqual(h3.A().orbaFiles, ORBA_FILES());
    assert.equal(await h3.run('addsound.listOrba'), true);
    assert.equal(h3.A().orbaFiles, null, 'the Orba has another version now: the old list is not used');
    assert.ok(!h3.statuses.some(x => /The Sounds screen now loads only these/.test(x)), 'no count without part folders');
  } finally { h3.done(); }
  // A complete listing with part folders replaces the list.
  const box4 = { calls: [] };
  const parts = { drum: [], bass: [`New_${HEX(5)}.artipreset`], chord: [`Pad_${HEX(6)}.artipreset`], lead: [] };
  const h4 = await harnessFor(box4, { settings: { orbaSeen: ORBA_SEEN() }, sounds: [savedSound(ON)], transfer: ladderTransfer(box4, {
    listOnOrba: async (t, rows) => ({ version: SEEN_VERSION, complete: true, rows: rows.map(r => ({ id: r.id, result: 'none' })), unnamedFolders: 0, presets: parts, mode: 'control' }),
  }) });
  try {
    assert.equal(h4.A().orbaFiles, null, 'not listed yet');
    assert.equal(await h4.run('addsound.listOrba'), true);
    assert.deepEqual(h4.A().orbaFiles?.parts, parts);
    assert.ok(h4.statuses.some(x => x.endsWith('Your Orba has 2 sounds, 2 of them not stock. The Sounds screen now loads only these.')), h4.statuses.slice(-2).join(' | '));
  } finally { h4.done(); }
});

test('orbaFiles (feedback 2026-12-08): a sound this app sends joins the Bass list (the Sounds screen offers it at once)', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { settings: { orbaFiles: ORBA_FILES() }, actionsExtra: soundLoadFake(loads) });
  try {
    assert.deepEqual(h.A().orbaFiles?.parts.bass, [`Low_${HEX(2)}.artipreset`]);
    const wav = sawWav(55, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    const bass = h.A().orbaFiles?.parts.bass || [];
    assert.equal(bass.length, 2, JSON.stringify(bass));
    assert.ok(bass.some(x => /^Wob_[0-9a-f]{32}\.artipreset$/.test(x)), JSON.stringify(bass));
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
  // notHeard (Lead and Chord sounds): the user said they did not hear the first one of its part.
  assert.deepEqual(E.FAILED_WHY_TEXT, { error: 'it gave an error', noAnswer: 'your Orba did not answer', mismatch: 'the Orba named another sound', notHeard: 'you did not hear it' });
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
    // Simple screens (2026-12-07): the four things are asked in the load's confirm, on the simulated Orba too.
    assert.equal(gates.api.whyNot('addsound.load'), null);
    assert.equal(gates.A().checklist.tick.ticked, false);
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
    assert.equal(h.api.whyNot('addsound.stockNow'), 'There is no new sound to replace.', 'nothing left to replace');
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
    assert.equal(h3.api.whyNot('addsound.stockNow'), 'There is no new sound to replace.');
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
  assert.deepEqual(E.BACK_WAYS, ['putBack', 'stock', 'heard']);
  const { createRequire } = await import('node:module');
  const { PENDING_WAYS, cleanPendingBass } = createRequire(import.meta.url)('../src/main/soundstore.js');
  assert.deepEqual(PENDING_WAYS, E.BACK_WAYS, 'main takes every way the page sends');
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

// ==== P4b2a: the remove engine (P4B-PLAN 2.15, A1-A16) =============================================================
// The scripted remove results are made by soundtransfer.js's own removeOutcomeOf (P4b1, pure), so every shape the
// engine reads is the real one. A plan is 9 sound files and the settings file, 900 bytes each (as savedSound's 9000).
const ST = await import('../src/renderer/soundtransfer.js');
const RM_ON = { installedAt: '2026-12-01T10:00:00.000Z', lastResult: 'on the Orba' };
const RM_OLD = '2026-12-01T09:00:00.000Z';
const RM_PROVEN = '2026-12-01T08:00:00.000Z';
/** transfer.planRemove's plan (P4b1 1.7): a SoundPreset name that is not the stem ('Deep Bass Pad') is in soundNames. */
function rmPlan({ title = 'Bass1', presetName = PRESET, count = 9 } = {}) {
  const stem = presetName.split('_')[0];
  const poolFolder = `${stem}_${'b'.repeat(32)}`, poolDir = `/SamplePools/User/${poolFolder}`, bytes = new Uint8Array([1, 2]);
  return { title, stem, soundNames: [title, 'Deep Bass Pad'], uuid: presetName.slice(stem.length + 1, stem.length + 33), presetDir: '/Presets/Bass',
    preset: { dir: '/Presets/Bass', name: presetName, size: 900, bytes }, poolFolder, poolDir,
    wavs: Array.from({ length: count }, (_, i) => ({ dir: poolDir, name: `${stem}${i}_${'c'.repeat(8)}.wav`, size: 900, bytes })), totalBytes: (count + 1) * 900 };
}
const planOfSound = sound => rmPlan({ title: sound.title, presetName: sound.presetName });
/** The plan's files in delete order: the settings file first. */
const rmPaths = p => [`${p.presetDir}/${p.preset.name}`, ...p.wavs.map(w => `${w.dir}/${w.name}`)];
const rmOut = (p, mode, result, { frames = 0, why = null, threw = false } = {}) =>
  ST.removeOutcomeOf({ mode, plan: p, title: p.title, out: { result: { deleted: [], deletedUncounted: [], leftDifferent: [], absent: [], ...result }, why, threw, deleteFrames: frames } });
const RM = {
  checked: (p, o = {}) => rmOut(p, 'check', { pass: true, checkedOnly: true, wouldDelete: rmPaths(p), wouldDeleteBytes: p.totalBytes, left: rmPaths(p), leftBytes: p.totalBytes, ...o }),
  noPreset: p => rmOut(p, 'check', { pass: true, checkedOnly: true, wouldDelete: rmPaths(p).slice(1), wouldDeleteBytes: p.totalBytes - 900, left: rmPaths(p).slice(1), leftBytes: p.totalBytes - 900, absent: [p.preset.name] }),
  nothing: (p, mode = 'check') => rmOut(p, mode, { pass: true, nothingToDelete: true, left: [], leftBytes: 0 }),
  removed: (p, o = {}, frames = 10) => rmOut(p, 'remove', { pass: true, presetGone: true, deleted: rmPaths(p), left: [], leftBytes: 0, ...o }, { frames }),
  partly: p => rmOut(p, 'remove', { pass: true, partly: true, presetGone: true, deleted: rmPaths(p).slice(0, 1), left: rmPaths(p).slice(1), leftBytes: p.totalBytes - 900 }, { frames: 1 }),
  finished: p => rmOut(p, 'remove', { pass: true, presetGone: 'already', deleted: rmPaths(p).slice(1), left: [], leftBytes: 0 }, { frames: 9 }),
  stopped: (p, k = 2) => rmOut(p, 'remove', { deleted: rmPaths(p).slice(0, k) }, { frames: k, why: 'the Orba stopped answering' }),
  refused: (p, key, { file = null, frames = 0, ...result } = {}) => rmOut(p, 'remove', { refused: true, refusedWhy: { key, ...(file ? { file } : {}) }, ...result }, { frames }),
  heldBack: p => rmOut(p, 'remove', { heldBack: true, presetGone: 'already', left: rmPaths(p).slice(1), leftBytes: p.totalBytes - 900 }),
};
RM.firstStop = RM.partly;
/** Two sound files on the Orba differ from the PC copy (1000 bytes each); every other file was deleted. */
const rmTwoDiffer = p => { const ps = rmPaths(p); return RM.removed(p, { deleted: ps.slice(0, 8), left: ps.slice(8), leftBytes: 2000, leftDifferent: ps.slice(8).map(x => ({ name: x.split('/').pop(), path: x, size: 1000 })) }, 8); };

/** The scripted transfer of the remove tests: box.check / box.remove / box.listSound / box.list answer; box.calls records. */
function rmTransfer(box, over = {}) {
  return ladderTransfer(box, {
    planRemove: (t, sound) => { const p = box.planOf ? box.planOf(sound) : planOfSound(sound); return { plan: p, title: p.title }; },
    checkRemoveOnOrba: async (t, sound, consent, o) => {
      box.calls.push(['check', sound.presetName, consent, o]);
      box.log?.push('check');
      return box.check ? box.check(t, planOfSound(sound), o) : RM.checked(planOfSound(sound));
    },
    removeAndVerify: async (t, sound, consent, o) => {
      box.calls.push(['remove', sound.presetName, consent, o]);
      box.log?.push('remove');
      const r = box.remove ? await box.remove(t, planOfSound(sound), o) : RM.removed(planOfSound(sound));
      box.log?.push('removed');
      return r;
    },
    listSoundOnOrba: async (t, row, o) => {
      box.calls.push(['listSound', row.id, row.part, o]);
      return box.listSound ? box.listSound(t, row, o)
        : { version: o.expectedVersion, versionOk: true, complete: true, mode: 'control', rows: [], row: { id: row.id, result: 'none', found: 0, of: 10 }, there: { preset: false, wavs: [], extra: [] } };
    },
    listOnOrba: async (t, rows) => { box.calls.push(['list', rows.map(r => r.id)]); return box.list ? box.list(t, rows) : { version: box.version ?? SEEN_VERSION, complete: true, rows: [], mode: 'control' }; },
    loadAfterVerify: async (t, sound) => {
      box.calls.push(['load', sound.presetName]);
      t.opts.onAssignSent(sound.presetName);
      if (!box.loadKeepsBass) setBass(box.h.store, sound.title);
      return { ok: true, bassBefore: 'x', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'control' };
    },
    ...over,
  });
}
const rmRuns = box => box.calls.filter(c => c[0] === 'remove');
const rmKey = (h, id = 'addsound.remove', args) => h.api.whyNotKey(id, args)?.key ?? null;
/** The tick again (an unplug ends it; the action's own burst guard is skipped). */
const retick = async h => { await h.actions.get('addsound.tick').run({ ticked: true }); await settle(3); };
/** Order logs: the settings save, the row update (box.updateGate may hold it) and the flush. */
function rmLogs(box, h) {
  const save0 = h.ctx.settings?.save;
  if (save0) h.ctx.settings.save = p => { box.log?.push(`save ${Object.keys(p).join(',')}`); return save0(p); };
  if (h.ctx.settings) h.ctx.settings.flush = async () => { box.log?.push('flush'); if (box.flushFails) throw new Error('disk full'); };
  const up0 = h.ctx.host.sounds.update;
  h.ctx.host.sounds.update = async (id, p) => {
    box.log?.push(`update ${p.lastResult !== undefined ? p.lastResult : Object.keys(p).join(',')}`);
    if (box.updateGate) await box.updateGate(id, p);
    return up0(id, p);
  };
  const busy0 = h.ctx.host.setBusy;
  h.ctx.host.setBusy = async v => { box.log?.push(`busy ${v == null ? 'null' : typeof v === 'string' ? v : v.text}`); return busy0(v); };
}
/** The simulated Orba with its gates (mock + mockGates): the remove settings in memory only, so first-remove mode. */
async function rmMock(box, { sounds = [savedSound(RM_ON)], hostExtra = {}, ...o } = {}) {
  box.calls ||= [];
  box.version ??= MOCK_CONTENT_VERSION;
  box.h = await engineHarness({ flags: { mock: true, mockGates: true }, sounds, device: { t: { ports: { layout: 'single' } } }, transfer: rmTransfer(box),
    confirm: c => (box.confirm ? box.confirm(c) : true), ...o, hostExtra: { ...BACKUP, ...hostExtra } });
  rmLogs(box, box.h);
  await settle();
  await retick(box.h);
  await box.h.run('addsound.select', { id: sounds[0].id });
  await settle();
  return box.h;
}
/** A real run (flags {}): settings saved and flushed; a first remove proven and passed often unless settings say else. */
async function rmReal(box, { settings = {}, sounds = [savedSound(RM_ON)], list = true, ...o } = {}) {
  box.calls ||= [];
  const h = await unlocked(box, { settings: { removeProven: RM_PROVEN, removesPassed: 5, ...settings }, sounds, transfer: rmTransfer(box), confirm: c => (box.confirm ? box.confirm(c) : true), ...o });
  rmLogs(box, h);
  if (list) { await h.run('addsound.listOrba'); await settle(); }
  await h.run('addsound.select', { id: sounds[0].id });
  await settle();
  return h;
}
/** Unplug and plug back in (plan 2.15): the Bass `before` polled while ready, 'searching', the Bass `after`, 'ready'. */
async function awayBack(h, { before = 'Epic', after = 'Epic', between = null } = {}) {
  setBass(h.store, before);
  await tick(3);
  h.dev.emit('status', 'searching');
  between?.();
  setBass(h.store, after);
  h.dev.emit('status', 'ready');
  await settle(3);
}
/**
 * Simple removing (2026-12-07): the statement "I switched my Orba off and on…" is never asked for, so the old steps
 * that made it are nothing now. proveRestart keeps its unplug and plug back in, which a remove does not need either.
 */
async function stateRestart(h) {
  assert.equal(h.api.whyNotKey('addsound.restarted')?.key, 'notNeeded');
  await settle(3);
}
const proveRestart = async (h, o) => { await awayBack(h, o); await retick(h); };
const rmRow = h => h.row(ID);

test('P4b2a A15 removeRecordOf, row by row of plan 2.10 (the throw, the DeleteFile count and mustList before the outcome)', () => {
  const NOW = '2026-12-06T12:00:00.000Z', START = '2026-12-06T11:59:00.000Z';
  const P = rmPlan();
  const ps = rmPaths(P);
  const row = (lastResult = 'on the Orba', o = {}) => ({ id: ID, source: 'app', title: 'Bass1', totalBytes: 9000, lastResult, removeStartedAt: null, ...o });
  const proven = E.cleanRemoveState({ removeProven: RM_PROVEN, removesPassed: 1, lastRemoveAt: RM_OLD, lastRemoveFull: true, lastRemoveCounted: true });
  const firstFr = { id: ID, title: 'Bass1', startedAt: START, presetGoneAt: null, finishedAt: null };
  const first = E.cleanRemoveState({ lastRemoveAt: START, firstRemove: firstFr });
  const putBack = rs => ({ lastRemoveAt: rs.lastRemoveAt, lastRemoveFull: rs.lastRemoveFull, lastRemoveCounted: rs.lastRemoveCounted, firstRemove: rs.firstRemove });
  const B = { row: null, connectGone: false, ledger: { op: 'keep', bytes: null }, settings: null, afterFull: false, orbaChanged: false, voidProofs: null };
  const dec = o => E.removeRecordOf({ row: row(), mode: 'remove', before: 'on the Orba', beforeStart: null, startedAt: START, rs0: proven, now: NOW, ...o });
  const same = (d, want, lr = {}, what = '') => {
    const { lastRemove, ...rest } = d;
    assert.deepEqual(rest, { ...B, ...want }, what);
    for (const [k, v] of Object.entries(lr)) assert.deepEqual(lastRemove[k], v, `${what}: lastRemove.${k}`);
  };
  const REMOVED = { lastResult: 'removed', removedAt: NOW, installedAt: null, foundAt: null };
  // Row 1: a pre-check writes nothing (checked, a refusal, a stop, a throw); a version throw or orbaChanged notes the change.
  same(dec({ mode: 'check', res: RM.checked(P) }), {}, { outcome: 'checked', mustList: false, left: 10, wouldDelete: 10 }, 'check passed');
  same(dec({ mode: 'check', res: rmOut(P, 'check', { deleted: [] }, { why: 'the Orba stopped answering' }) }), {}, { outcome: 'stopped', mustList: false, stopped: true }, 'a stopped pre-check (FLOW 13)');
  same(dec({ mode: 'check', res: rmOut(P, 'check', { refused: true, refusedWhy: { key: 'orbaChanged' } }) }), { orbaChanged: true }, { outcome: 'refused', key: 'orbaChanged' }, 'check orbaChanged');
  same(dec({ mode: 'check', err: Object.assign(new Error('version'), { kind: 'version', sentNothing: true }) }), { orbaChanged: true }, { key: 'notStarted', text: E.ORBA_TEXT, next: E.ORBA_NEXT }, 'check threw');
  // Row 2: a run that threw before anything was sent: row and settings as before.
  same(dec({ res: null, err: Object.assign(new Error('refused: Artiphon Connect is open'), { sentNothing: true }), before: 'partly removed 9 of 10', beforeStart: START }),
    { row: { lastResult: 'partly removed 9 of 10', removeStartedAt: START }, settings: putBack(proven) }, { key: 'notStarted', outcome: 'refused' }, 'sentNothing');
  // Row 3: any other throw (or no result): what went out is not known; first-remove mode marks the settings file gone.
  same(dec({ res: null, err: new Error('boom') }), {}, { outcome: 'stopped', key: 'internal', mustList: true }, 'a throw after the start');
  same(dec({ res: null }), {}, { mustList: true }, 'no result');
  same(dec({ res: null, err: new Error('boom'), rs0: first }), { settings: { firstRemove: { ...firstFr, presetGoneAt: NOW } } }, { mustList: true }, 'a throw in first mode');
  // Row 4: a stop, an internal after the run, a DeleteFile the checks did not account for: list first.
  same(dec({ res: RM.stopped(P) }), {}, { outcome: 'stopped', mustList: true, left: null, deleted: 2 }, 'stopped');
  same(dec({ res: RM.stopped(P), rs0: first }), { settings: { firstRemove: { ...firstFr, presetGoneAt: NOW } } }, { mustList: true }, 'stopped in first mode');
  same(dec({ res: rmOut(P, 'remove', { deletedUncounted: ps.slice(0, 1) }, { frames: 1 }) }), {}, { outcome: 'refused', key: 'internal', mustList: true }, 'internal with an uncounted delete');
  same(dec({ res: rmOut(P, 'remove', {}, { threw: true, frames: 1 }) }), {}, { mustList: true }, 'a throw inside the run after a DeleteFile');
  // Row 5: removed.
  same(dec({ res: RM.removed(P) }), { row: REMOVED, ledger: { op: 'drop', bytes: null }, settings: { lastRemoveFull: true }, afterFull: true }, { outcome: 'removed', deleted: 10, left: 0 }, 'removed');
  same(dec({ res: rmTwoDiffer(P) }), { row: REMOVED, ledger: { op: 'set', bytes: 2000 }, settings: { lastRemoveFull: true }, afterFull: true },
    { left: 2, leftDifferent: 2, leftFiles: [{ words: 'sound file 8 of 9', different: true }, { words: 'sound file 9 of 9', different: true }] }, 'removed, two differ');
  same(dec({ mode: 'finish', res: RM.finished(P), rs0: E.cleanRemoveState({ lastRemoveAt: START, firstRemove: { ...firstFr, presetGoneAt: START } }) }),
    { row: REMOVED, ledger: { op: 'drop', bytes: null }, settings: { lastRemoveFull: true, firstRemove: { ...firstFr, presetGoneAt: NOW, finishedAt: NOW } }, afterFull: true }, {}, 'a first finish');
  const conn = { id: INC_ID, source: 'connect', fileName: INC_FILE, title: 'INCEPTION', totalBytes: 9000, lastResult: 'removing 2026-12-06T11:59:00.000Z' };
  same(dec({ row: conn, res: RM.removed(P) }), { row: { lastResult: 'removed', removedAt: NOW }, connectGone: true, ledger: { op: 'drop', bytes: null }, settings: { lastRemoveFull: true }, afterFull: true }, {}, 'a Connect row');
  // Row 6: partly (first-remove mode: firstStop).
  same(dec({ res: RM.partly(P) }), { row: { lastResult: 'partly removed 9 of 10' }, ledger: { op: 'set', bytes: 8100 } }, { outcome: 'partly', firstStop: false, left: 9 }, 'partly');
  same(dec({ res: RM.partly(P), rs0: E.cleanRemoveState({}) }), { row: { lastResult: 'partly removed 9 of 10' }, ledger: { op: 'set', bytes: 8100 },
    settings: { firstRemove: { id: ID, title: 'Bass1', startedAt: START, presetGoneAt: NOW, finishedAt: null } } }, { firstStop: true }, 'the first stop');
  // Row 7: heldBack, from a run and from the pre-check.
  const held = { id: ID, title: 'Bass1', startedAt: NOW, presetGoneAt: NOW, finishedAt: null };
  same(dec({ res: RM.heldBack(P), rs0: E.cleanRemoveState({}) }), { row: { lastResult: 'partly removed 9 of 10', removeStartedAt: NOW }, ledger: { op: 'set', bytes: 8100 },
    settings: { firstRemove: held }, voidProofs: 'the settings file was already gone' }, { outcome: 'heldBack' }, 'heldBack run');
  same(dec({ mode: 'check', res: { ...RM.noPreset(P), outcome: 'heldBack' }, rs0: first }), { row: { lastResult: 'partly removed 9 of 10', removeStartedAt: NOW }, ledger: { op: 'set', bytes: 8100 },
    settings: { firstRemove: { ...held, startedAt: START } }, voidProofs: 'the settings file was already gone' }, {}, 'heldBack pre-check keeps the first start');
  // Row 8: nothing (or only files that differ) for a row in a remove form: removed.
  same(dec({ res: RM.nothing(P, 'remove'), before: 'partly removed 9 of 10' }), { row: REMOVED, ledger: { op: 'drop', bytes: null }, settings: putBack(proven), afterFull: true }, { outcome: 'nothing' }, 'nothing on a partly row');
  const onlyDiff = rmOut(P, 'remove', { pass: true, nothingToDelete: true, left: ps.slice(9), leftBytes: 1000, leftDifferent: [{ name: 'x', path: ps[9], size: 1000 }] });
  same(dec({ res: onlyDiff, before: 'partly removed 1 of 10' }), { row: REMOVED, ledger: { op: 'set', bytes: 1000 }, settings: putBack(proven), afterFull: true }, { key: 'onlyDifferent' }, 'onlyDifferent on a partly row');
  same(dec({ mode: 'finish', res: RM.nothing(P, 'remove'), before: 'partly removed 9 of 10', rs0: first }), { row: REMOVED, ledger: { op: 'drop', bytes: null }, settings: { ...putBack(first), firstRemove: null }, afterFull: true }, {}, 'a first finish that finds nothing leaves first mode');
  // Row 9: nothing on an onorba row: as a listing's none.
  same(dec({ res: RM.nothing(P, 'remove') }), { row: { awayCheckedAt: NOW, lastResult: 'not on the Orba', installedAt: null }, ledger: { op: 'drop', bytes: null }, settings: putBack(proven) }, { outcome: 'nothing' }, 'nothing');
  same(dec({ mode: 'check', res: RM.nothing(P) }), { row: { awayCheckedAt: NOW, lastResult: 'not on the Orba', installedAt: null }, ledger: { op: 'drop', bytes: null } }, {}, 'a pre-check that found nothing');
  same(dec({ row: { ...conn, lastResult: null }, before: null, mode: 'check', res: RM.nothing(P) }), { row: { awayCheckedAt: NOW, lastResult: null }, connectGone: true, ledger: { op: 'drop', bytes: null } }, {}, 'a Connect row found nothing');
  // Row 10: refused after a DeleteFile: changedAtDelete with what the checks left is partly; anything else lists first.
  same(dec({ res: RM.refused(P, 'changedAtDelete', { file: ps[3], frames: 3, deleted: ps.slice(0, 3), left: ps.slice(3), leftBytes: 6300 }) }),
    { row: { lastResult: 'partly removed 7 of 10' }, ledger: { op: 'set', bytes: 6300 } }, { key: 'changedAtDelete', subject: 'sound file 3 of 9', left: 7 }, 'changedAtDelete after 3');
  same(dec({ res: RM.refused(P, 'songUses', { file: '/Songs/MySong.artisong', frames: 1 }) }), {}, { mustList: true }, 'a refusal after a DeleteFile');
  // Row 11: refused with nothing sent: row and settings as before.
  same(dec({ res: RM.refused(P, 'songUses', { file: '/Songs/MySong.artisong' }) }), { row: { lastResult: 'on the Orba', removeStartedAt: null }, settings: putBack(proven) }, { key: 'songUses', subject: 'MySong' }, 'songUses');
  same(dec({ res: RM.refused(P, 'changedAtDelete', { file: ps[0], left: ps, leftBytes: 9000 }) }), { row: { lastResult: 'on the Orba', removeStartedAt: null }, settings: putBack(proven) }, {}, 'changedAtDelete before any delete');
  same(dec({ res: RM.refused(P, 'orbaChanged') }), { row: { lastResult: 'on the Orba', removeStartedAt: null }, settings: putBack(proven), orbaChanged: true }, {}, 'orbaChanged');
  same(dec({ res: onlyDiff }), { row: { lastResult: 'on the Orba', removeStartedAt: null }, settings: putBack(proven) }, {}, 'onlyDifferent on an onorba row');
  // Row 12: anything else keeps 'removing …' and lists first.
  same(dec({ res: { ...RM.checked(P), mode: 'remove' } }), {}, { mustList: true }, 'an outcome a run never gives');
  // sentNothing is read only as exactly true.
  same(dec({ res: null, err: Object.assign(new Error('x'), { sentNothing: 'yes' }) }), {}, { mustList: true }, 'sentNothing must be true');
  // The DeleteFile count, deleteSent and the uncounted deletes, each alone (a real result sets them together); a count that
  // cannot be read is one DeleteFile sent. Any one of them: nothing is put back, and first-remove mode marks the settings file gone.
  const nil = { ...RM.refused(P, 'songUses', { file: '/Songs/MySong.artisong' }), deleteFrames: 0, deleteSent: false, uncounted: [], presetGone: false };
  same(dec({ res: nil }), { row: { lastResult: 'on the Orba', removeStartedAt: null }, settings: putBack(proven) }, { mustList: false }, 'none of them');
  for (const [what, o] of [['deleteFrames 1', { deleteFrames: 1 }], ['deleteSent', { deleteSent: true }], ['an uncounted delete', { uncounted: [ps[0]] }],
    ['no deleteFrames', { deleteFrames: undefined }], ['deleteFrames -1', { deleteFrames: -1 }], ['deleteFrames NaN', { deleteFrames: NaN }]]) {
    same(dec({ res: { ...nil, ...o } }), {}, { mustList: true }, what);
    same(dec({ res: { ...nil, ...o }, rs0: first }), { settings: { firstRemove: { ...firstFr, presetGoneAt: NOW } } }, { mustList: true }, `${what}, first mode`);
  }
  // mustList, a stop and an 'internal' after the run, each alone, list first before the outcome is read.
  same(dec({ res: { ...RM.partly(P), mustList: true } }), {}, { outcome: 'partly', mustList: true, left: null }, 'mustList alone');
  same(dec({ res: { ...RM.refused(P, 'orbaChanged'), deleteFrames: 0, deleteSent: false, uncounted: [], outcome: 'stopped' } }), { orbaChanged: true }, { outcome: 'stopped', mustList: true }, 'a stop alone');
  same(dec({ res: { ...nil, key: 'internal', reason: 'afterRun' } }), {}, { key: 'internal', mustList: true }, "'internal' after the run alone");
  // What is left is read only from the checks (a refusal before them has left [] that says nothing).
  same(dec({ res: { ...RM.refused(P, 'changedAtDelete', { file: ps[0], left: ps, leftBytes: 9000 }), leftFrom: 'plan' } }),
    { row: { lastResult: 'on the Orba', removeStartedAt: null }, settings: putBack(proven) }, { left: null, leftFiles: [] }, 'what is left, not from the checks');
  same(dec({ res: RM.refused(P, 'changedAtDelete', { file: ps[0], left: ps, leftBytes: 9000 }) }), { row: { lastResult: 'on the Orba', removeStartedAt: null }, settings: putBack(proven) }, { left: 10 }, 'what is left, from the checks');
  // A DeleteFile whose result the checks did not give (leftFrom 'plan' or 'unknown'), with nothing else that lists
  // first (no mustList, no stop, no 'internal' after the run): list first; the row is neither removed nor put back.
  for (const [what, res] of [['removed, leftFrom plan', { ...RM.removed(P), leftFrom: 'plan' }], ['partly, leftFrom unknown', { ...RM.partly(P), leftFrom: 'unknown' }],
    ['an uncounted delete only, leftFrom unknown', { ...RM.removed(P), deleteFrames: 0, deleteSent: false, uncounted: [ps[0]], leftFrom: 'unknown' }]]) {
    assert.deepEqual([res.mustList, res.outcome === 'stopped', res.key === 'internal'], [false, false, false], `${what}: only leftFrom decides`);
    same(dec({ res }), {}, { mustList: true, left: null, leftFiles: [] }, what);
    same(dec({ res, rs0: first }), { settings: { firstRemove: { ...firstFr, presetGoneAt: NOW } } }, { mustList: true }, `${what}, first mode`);
  }
  // A result that says nothing was deleted (nothing, only files that differ, the settings file already gone) but counts
  // a DeleteFile: list first, never 'not on the Orba', removed or Partly removed.
  for (const [what, o] of [['nothing', { res: { ...RM.nothing(P, 'remove'), deleteFrames: 1 } }], ['nothing on a partly row', { res: { ...RM.nothing(P, 'remove'), deleteSent: true }, before: 'partly removed 9 of 10' }],
    ['onlyDifferent on a partly row', { res: { ...onlyDiff, uncounted: [ps[9]] }, before: 'partly removed 1 of 10' }], ['a pre-check that found nothing', { mode: 'check', res: { ...RM.nothing(P), deleteFrames: 1 } }]]) {
    assert.equal(o.res.leftFrom, 'checks', what);
    same(dec(o), {}, { mustList: true, left: null }, `${what}, with a DeleteFile`);
  }
  same(dec({ res: { ...RM.heldBack(P), deleteFrames: 1 }, rs0: E.cleanRemoveState({}) }), { settings: { firstRemove: { id: ID, title: 'Bass1', startedAt: START, presetGoneAt: NOW, finishedAt: null } } },
    { outcome: 'heldBack', mustList: true, left: null }, 'heldBack with a DeleteFile');
});

test('P4b2a A15 removeListingOf: all, some, none and the rest for a row in a remove form (never "not on the Orba")', () => {
  const NOW = '2026-12-06T12:00:00.000Z';
  const P = rmPlan();
  const sizes = new Map([[P.preset.name, 900], ...P.wavs.map(w => [w.name, 900])]);
  const row = { id: ID, source: 'app', title: 'Bass1', totalBytes: 9000, lastResult: 'removing 2026-12-06T11:00:00.000Z' };
  const conn = { id: INC_ID, source: 'connect', fileName: INC_FILE, title: 'INCEPTION', totalBytes: 1300, lastResult: 'partly removed 3 of 10' };
  const N = { row: null, connectGone: false, ledger: { op: 'keep', bytes: null }, settings: null, afterFull: false, changed: null };
  const first = E.cleanRemoveState({ firstRemove: { id: ID, title: 'Bass1', startedAt: NOW, presetGoneAt: NOW, finishedAt: null } });
  assert.deepEqual(E.removeListingOf(row, { result: 'all' }, { at: NOW, sizes, presetName: P.preset.name }), { ...N, row: { lastResult: 'on the Orba' }, ledger: { op: 'set', bytes: 9000 }, changed: 'on' });
  assert.deepEqual(E.removeListingOf(conn, { result: 'all' }, { at: NOW }), { ...N, row: { lastResult: null }, ledger: { op: 'set', bytes: 1300 }, changed: 'on' });
  assert.deepEqual(E.removeListingOf(row, { result: 'some', found: 3, of: 10, there: { preset: false, wavs: P.wavs.slice(0, 3).map(w => w.name) } }, { at: NOW, sizes, presetName: P.preset.name }),
    { ...N, row: { lastResult: 'partly removed 3 of 10' }, ledger: { op: 'set', bytes: 2700 }, changed: 'partly' });
  assert.deepEqual(E.removeListingOf(row, { result: 'some', found: 3, of: 10, there: { preset: true, wavs: ['unknown.wav'] } }, { at: NOW, sizes, presetName: P.preset.name }),
    { ...N, row: { lastResult: 'partly removed 3 of 10' }, ledger: { op: 'set', bytes: 9000 }, changed: 'partly' }, 'a name the plan does not have: the whole size');
  assert.deepEqual(E.removeListingOf(row, { result: 'none' }, { at: NOW, rs: first }),
    { ...N, row: { lastResult: 'removed', removedAt: NOW, installedAt: null, foundAt: null }, ledger: { op: 'drop', bytes: null }, settings: { firstRemove: null }, afterFull: true, changed: 'removed' }, 'none ends first-remove mode');
  assert.deepEqual(E.removeListingOf(conn, { result: 'none' }, { at: NOW, rs: first }),
    { ...N, row: { lastResult: 'removed', removedAt: NOW }, connectGone: true, ledger: { op: 'drop', bytes: null }, afterFull: true, changed: 'removed' }, 'another row: firstRemove stays');
  for (const x of [{ result: 'odd' }, { result: null }, null]) assert.deepEqual(E.removeListingOf(row, x, { at: NOW }), N, JSON.stringify(x));
  for (const x of [{ result: 'all' }, { result: 'some', found: 1, of: 10 }, { result: 'none' }, { result: 'odd' }]) {
    assert.notEqual(E.removeListingOf(row, x, { at: NOW }).row?.lastResult, 'not on the Orba', 'SAFETY 6');
  }
});

test('P4b2a A16 the remove and finish confirms: first mode, the full remove, no settings file, files that differ, a first finish', () => {
  const P = rmPlan();
  const ps = rmPaths(P);
  const head = 'Every file matches the copy on this PC. No song this app can read uses it.', tail = 'This cannot be undone on the Orba. The copy on this PC stays.';
  assert.deepEqual(E.removeConfirmLines(RM.checked(P), 'Bass1', { firstMode: true }),
    [head, 'This first time, only its settings file is deleted. Then you switch your Orba off and on, and Finish removing Bass1… deletes its 9 sound files.', tail]);
  assert.deepEqual(E.removeConfirmLines(RM.checked(P), 'Bass1'), [head, '10 files are deleted: first the settings file, then 9 sound files.', tail]);
  assert.deepEqual(E.removeConfirmLines(RM.noPreset(P), 'Bass1'), [head, '9 sound files are deleted.', tail]);
  assert.deepEqual(E.removeConfirmLines(RM.noPreset(P), 'Bass1', { firstMode: true }), [head, '9 sound files are deleted.', tail], 'no settings file: first mode words do not apply');
  const two = RM.checked(P, { wouldDelete: ps.slice(0, 8), leftDifferent: ps.slice(8).map(x => ({ name: 'x', path: x, size: 1000 })) });
  assert.deepEqual(E.removeConfirmLines(two, 'Bass1'), [head, '8 files are deleted: first the settings file, then 7 sound files.', '2 sound files on your Orba are not the ones this app has, so they stay.', tail]);
  const one = RM.checked(P, { wouldDelete: ps.slice(0, 9), leftDifferent: [{ name: 'x', path: ps[9], size: 1000 }] });
  assert.equal(E.removeConfirmLines(one, 'Bass1')[2], '1 sound file on your Orba is not the one this app has, so it stays.');
  assert.deepEqual(E.removeConfirmLines(RM.checked(P, { wouldDelete: ps.slice(0, 1) }), 'Bass1', { firstMode: true })[1], 'This first time, only its settings file is deleted.');
  assert.deepEqual(E.finishConfirmLines({ lastResult: 'partly removed 9 of 10' }, 'Bass1', { firstFinish: true, bass: 'Epic' }),
    ['Your Orba started again and plays Epic. Delete the 9 files of Bass1 that are left on your Orba?', 'Files that are not the ones this app has stay.', 'The copy on this PC stays.']);
  assert.deepEqual(E.finishConfirmLines({ lastResult: 'partly removed 1 of 10' }, 'Bass1'),
    ['This deletes the 1 file of Bass1 that is left on your Orba.', 'Files that are not the ones this app has stay.', 'The copy on this PC stays.']);
  for (const lines of [E.removeConfirmLines(two, 'Bass1', { firstMode: true }), E.finishConfirmLines({ lastResult: 'partly removed 9 of 10' }, 'Bass1', { firstFinish: true, bass: 'Epic' })]) {
    for (const l of lines) { assert.doesNotMatch(l, /preset|sample|rung|latch|transcript|[0-9a-f]{32}|\.wav|\.artipreset|'/i, l); }
  }
});

test('P4b2a A1 gates (A8): each checklist item alone stops Remove with its own why and nothing runs; the space never does', async () => {
  // NEEDS_FOR and TICK_NEEDS: SPEC 4.5's remove column (every send item but the space).
  assert.deepEqual(Object.entries(E.NEEDS_FOR).filter(([, v]) => v.remove).map(([k]) => k), ['usb', 'control', 'connect', 'latch', 'busy', 'battery', 'backup', 'orba']);
  // Simple screens (2026-12-07): no press waits for the tick (the confirm, or the Remove screen, asks the four things).
  assert.deepEqual(Object.entries(E.TICK_NEEDS).filter(([, v]) => v).map(([k]) => k), []);
  assert.throws(() => E.preflightItems(state(), env()).whyNot('nope'), /no kind "nope"/);
  const why = (h, id) => h.api.preflight().auto.find(i => i.id === id).why;
  const cases = [
    ['usb', h => h.store.set({ device: { ...h.store.get().device, status: 'searching' } })],
    ['control', h => h.store.set({ device: { ...h.store.get().device, mode: 'readonly', modeReason: 'Control is paused for a test.' } })],
    ['battery', h => h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 30 } } })],
    ['connect', async (h, box) => { box.connectOpen = 'Artiphon Connect is open'; await h.api.recheckConnect(); }],
    ['latch', h => h.store.set({ addSound: { ...h.A(), latchStopped: 'Removing Bass1 stopped early: the Orba stopped answering.' } })],
    ['busy', h => h.store.set({ looper: { phase: 'recording' } })],
  ];
  for (const [id, breakIt] of cases) {
    const box = {};
    const h = await rmMock(box, { connect: () => box.connectOpen ?? null });
    try {
      assert.equal(h.api.whyNot('addsound.remove'), null, `${id}: open before`);
      await breakIt(h, box);
      await settle(3);
      const want = why(h, id);
      assert.ok(want, `${id}: the item fails`);
      assert.equal(h.api.whyNot('addsound.remove'), want, id);
      assert.equal(await h.run('addsound.remove'), false, `${id}: the press is refused`);
      assert.deepEqual(rmRuns(box), [], `${id}: removeAndVerify never ran`);
      assert.equal(box.calls.filter(c => c[0] === 'check').length, 0, `${id}: nor the pre-check`);
    } finally { h.done(); }
  }
  // backup and orba (not listed yet), each alone.
  for (const [id, o] of [['backup', { hostExtra: { backup: { latest: async () => null } } }], ['orba', { flags: { mock: true, mockGates: true, mockOrba: 'new' } }]]) {
    const box = {};
    const h = await rmMock(box, o);
    try {
      const want = why(h, id);
      assert.ok(want, id);
      assert.equal(h.api.whyNot('addsound.remove'), want, id);
      assert.equal(rmKey(h), 'gate', id);
      assert.equal(await h.run('addsound.remove'), false);
      assert.deepEqual(rmRuns(box), [], id);
    } finally { h.done(); }
  }
  // Not listed in this run: nothing stops Remove; the press lists the Orba first, without its own question.
  {
    const box = {};
    const h = await rmReal(box, { list: false });
    try {
      assert.equal(h.api.whyNot('addsound.remove'), null);
      assert.deepEqual(h.api.preflight().auto.filter(i => !i.ok).map(i => i.id), []);
      const n0 = h.confirms.length;
      assert.equal(await h.run('addsound.remove'), true);
      await settle(3);
      assert.deepEqual(box.calls.map(c => c[0]), ['list', 'check', 'remove'], 'listed, checked, removed');
      assert.deepEqual(h.confirms.slice(n0).map(c => c.title), ['Remove Bass1 from your Orba?'], 'one question: the listing asks nothing');
    } finally { h.done(); }
  }
  // The space never blocks a remove (it frees space); it still blocks a send.
  {
    const box = {};
    const h = await rmMock(box, { sounds: [savedSound({ ...RM_ON, totalBytes: 300e6 })] });
    try {
      assert.equal(h.api.preflight().auto.find(i => i.id === 'space').ok, false);
      assert.equal(h.api.whyNot('addsound.remove'), null);
      assert.ok(h.api.preflight().whyNot('send'));
    } finally { h.done(); }
  }
});

test('P4b2a A1 the stop words: after a remove stop the latch item, devicePreflight and plainError say "An earlier remove stopped early…"; a send stop keeps its words', async () => {
  const rm = 'Removing Bass1 stopped early: the Orba stopped answering.', send = 'Sending Bass1 stopped early: the Orba stopped answering.';
  assert.equal(E.latchWords(rm), 'An earlier remove stopped early. Press Check the Orba first.');
  assert.equal(E.latchWords(send), 'An earlier send stopped early. Press Check the Orba first.');
  assert.equal(E.latchWords(ST.leftoverRemoveText('Bass1')), 'An earlier remove stopped early. Press Check the Orba first.');
  assert.equal(E.devicePreflight(state({ addSound: { latchStopped: rm } }), env()), 'An earlier remove stopped early. Press Check the Orba first.');
  assert.equal(E.devicePreflight(state({ addSound: { latchStopped: send } }), env()), 'An earlier send stopped early. Press Check the Orba first.');
  assert.equal(E.preflightItems(state({ addSound: { latchStopped: rm } }), env()).auto.find(i => i.id === 'latch').why, 'An earlier remove stopped early. Press Check the Orba first.');
  assert.equal(E.preflightItems(state({ addSound: { latchStopped: send } }), env()).auto.find(i => i.id === 'latch').why, 'An earlier send stopped early. Press Check the Orba first.');
  assert.deepEqual(E.plainError(new Error(`refused: ${rm} Press Check the Orba first.`)), { text: E.REMOVE_PAUSED_TEXT, next: 'Press Check the Orba first.' });
  assert.deepEqual(E.plainError(new Error(`refused: ${send} Press Check the Orba first.`)), { text: 'An earlier send stopped early, so sending and loading are paused.', next: 'Press Check the Orba first.' });
  // In the engine: a remove that stops latches with the remove words; a send then gives them too.
  const box = {};
  const h = await rmMock(box, { sounds: [savedSound(RM_ON), soundRow('Other', RM_ON)] });
  box.remove = async (t, p) => { t.latch = rm; t.info = { kind: 'remove', endedAt: Date.now(), fileMayBeOpen: false, reconnected: false }; return RM.stopped(p); };
  try {
    await h.run('addsound.remove');
    await settle();
    assert.equal(h.A().latchStopped, rm);
    assert.equal(h.api.preflight().auto.find(i => i.id === 'latch').why, 'An earlier remove stopped early. Press Check the Orba first.');
    const other = `Other_${'d'.repeat(32)}`;
    assert.equal(h.api.whyNot('addsound.load', { id: other }), 'An earlier remove stopped early. Press Check the Orba first.');
    assert.equal(h.api.whyNot('addsound.verify', { id: other }), 'An earlier remove stopped early. Press Check the Orba first.');
    assert.notEqual(rmKey(h, 'addsound.remove', { id: other }), 'firstRemoveOther', 'simple removing: no first remove holds other sounds');
  } finally { h.done(); }
});

test('P4b2a A2 the restart rule, pure (g, h, j, k, t): restartRuleOf with the whole plan, the times and the counts', () => {
  const TS = `TESTSND_${'a'.repeat(32)}`;
  const P = rmPlan({ title: 'TESTSND', presetName: `${TS}.artipreset` });
  const AWAY = '2026-12-06T10:00:00.000Z';
  const seen = (o = {}) => ({ awayAt: AWAY, backAt: '2026-12-06T10:00:05.000Z', bassBeforeAway: 'Epic', bassAfterBack: 'Epic', layoutSame: true, stated: false, ...o });
  const proof = (o = {}) => ({ awayAt: AWAY, backAt: '2026-12-06T10:00:05.000Z', bassBeforeAway: 'Epic', bassAfterBack: 'Epic', statedAt: '2026-12-06T10:01:00.000Z', ...o });
  const row = (o = {}) => ({ id: TS, source: 'app', title: 'TESTSND', lastBassAt: '2026-12-06T09:00:00.000Z', ...o });
  const kh = r => ({ key: r.key, hint: r.hint });
  assert.deepEqual(kh(E.restartRuleOf(row(), P, {})), { key: 'restartDue', hint: null });
  assert.deepEqual(kh(E.restartRuleOf(row(), P, { seen: seen() })), { key: 'restartState', hint: null });
  assert.equal(E.restartRuleOf(row(), P, { proof: proof() }).ok, true);
  // (g) R9: TESTSND2 is this sound's name and more: no proof.
  assert.deepEqual(kh(E.restartRuleOf(row(), P, { seen: seen({ bassBeforeAway: 'TESTSND2' }) })), { key: 'restartDue', hint: 'bassNotAnother' });
  assert.deepEqual(kh(E.restartRuleOf(row(), P, { seen: seen({ bassAfterBack: 'TESTSND2' }) })), { key: 'restartDue', hint: 'bassNotAnother' });
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ bassBeforeAway: 'TESTSND2' }) }).ok, false);
  // (t) R10 as written: XTESTSND is another sound; a name whose 0x80 was dropped arrives as TESTSND, this sound.
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ bassBeforeAway: 'XTESTSND' }) }).ok, true);
  assert.deepEqual(kh(E.restartRuleOf(row(), P, { seen: seen({ bassBeforeAway: 'TESTSND' }) })), { key: 'restartDue', hint: 'bassNotAnother' });
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ bassAfterBack: 'TESTSND' }) }).ok, false);
  // The plan's names (SAFETY 7): a SoundPreset name; a plan without its names proves nothing.
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ bassBeforeAway: 'Deep Bass Pad' }) }).ok, false);
  assert.equal(E.restartRuleOf(row(), { ...P, soundNames: undefined }, { proof: proof() }).ok, false);
  assert.equal(E.restartRuleOf(row(), null, { proof: proof() }).ok, false);
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ bassBeforeAway: null }) }).ok, false);
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ statedAt: null }) }).ok, false, 'a proof is a statement');
  // (h) a proof older than any of the six times (the newest counts); an unreadable time counts as the newest.
  for (const k of ['lastBassAt', 'loadedAt', 'keptAt', 'failedAt', 'unclearAt', 'removeStartedAt']) {
    assert.deepEqual(kh(E.restartRuleOf(row({ [k]: '2026-12-06T10:30:00.000Z' }), P, { proof: proof() })), { key: 'restartDue', hint: null }, k);
    assert.equal(E.restartRuleOf(row({ [k]: '2026-12-06T09:30:00.000Z' }), P, { proof: proof() }).ok, true, `${k} older`);
  }
  assert.equal(E.restartRuleOf(row({ lastBassAt: 'not a time' }), P, { proof: proof() }).ok, false);
  // Round 3: the result says why (hint timeUnread), with or without a back seen; a readable time never does.
  assert.deepEqual(kh(E.restartRuleOf(row({ lastBassAt: 'not a time' }), P, { proof: proof() })), { key: 'restartDue', hint: 'timeUnread' });
  assert.deepEqual(kh(E.restartRuleOf(row({ keptAt: '2026-99-99T99:99:99.000Z' }), P, { seen: seen() })), { key: 'restartDue', hint: 'timeUnread' });
  assert.equal(E.restartRuleOf(row(), P, {}).hint, null);
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ awayAt: 'not a time' }) }).ok, false);
  assert.equal(E.restartRuleOf(row(), P, { proof: proof({ awayAt: '2026-12-06T09:00:00.000Z' }) }).ok, false, 'the same time is not newer');
  // (j) a Connect row with no times needs a proof; so do the remove forms and a leftover marker.
  assert.equal(E.restartRuleOf({ id: INC_ID, source: 'connect', title: 'INCEPTION' }, P, {}).need, true);
  assert.equal(E.restartRuleOf({ id: TS, source: 'app', title: 'TESTSND', stateKey: 'partlyremoved' }, P, {}).need, true);
  assert.equal(E.restartRuleOf({ id: TS, source: 'app', title: 'TESTSND', stateKey: 'removing' }, P, {}).need, true);
  assert.equal(E.restartRuleOf({ id: TS, source: 'app', title: 'TESTSND' }, P, { leftover: true }).need, true);
  // A row the last listing did not show (notfound) is in a remove form by its record: it needs a proof too.
  for (const rk of ['removing', 'partlyremoved']) {
    assert.deepEqual(kh(E.restartRuleOf({ id: TS, source: 'app', title: 'TESTSND', stateKey: 'notfound', recordKey: rk }, P, { removesPassed: 5 })), { key: 'restartDue', hint: null }, `notfound, record ${rk}`);
  }
  assert.equal(E.restartRuleOf({ id: TS, source: 'app', title: 'TESTSND', stateKey: 'notfound', recordKey: 'onorba' }, P, { removesPassed: 5 }).need, false);
  // (k) no times: after 3 passed removes none is needed; before that, an earlier remove needs one.
  const bare = { id: TS, source: 'app', title: 'TESTSND' };
  assert.deepEqual(E.restartRuleOf(bare, P, { removesPassed: 3, lastRemoveAt: AWAY }), { need: false, ok: true, key: null, hint: null, after: null });
  assert.equal(E.restartRuleOf(bare, P, { removesPassed: 1, lastRemoveAt: AWAY }).key, 'restartDue');
  assert.equal(E.restartRuleOf(bare, P, { removesPassed: 1, lastRemoveAt: AWAY, proof: proof() }).key, 'restartDue', 'the proof is not newer than the remove');
  assert.equal(E.restartRuleOf(bare, P, { removesPassed: 1, lastRemoveAt: '2026-12-06T09:59:00.000Z', proof: proof() }).ok, true);
  assert.equal(E.restartRuleOf(bare, P, { removesPassed: 0 }).need, false);
  // The first remove's own times count for its row only.
  const fr = { id: TS, title: 'TESTSND', startedAt: '2026-12-06T09:00:00.000Z', presetGoneAt: '2026-12-06T10:30:00.000Z', finishedAt: null };
  assert.equal(E.restartRuleOf(bare, P, { firstRemove: fr, proof: proof() }).key, 'restartDue');
  assert.equal(E.restartRuleOf(bare, P, { firstRemove: { ...fr, id: INC_ID }, proof: proof() }).need, false);
  // Its start counts by itself (no presetGoneAt yet, no lastRemoveAt).
  const fr0 = { ...fr, startedAt: '2026-12-06T10:30:00.000Z', presetGoneAt: null };
  assert.deepEqual(kh(E.restartRuleOf(bare, P, { firstRemove: fr0, proof: proof() })), { key: 'restartDue', hint: null }, 'the first remove started after the away');
  assert.equal(E.restartRuleOf(bare, P, { firstRemove: { ...fr0, startedAt: '2026-12-06T09:30:00.000Z' }, proof: proof() }).ok, true);
  // A statement already made on this back is not asked again.
  assert.equal(E.restartRuleOf(row(), P, { seen: seen({ stated: true }) }).key, 'restartDue');
  assert.equal(E.restartRuleOf(row(), P, { seen: seen({ layoutSame: false }) }).key, 'restartDue');
});

test('P4b2a A2 the restart rule in the engine (v): after the start records the run checks again what the checks of the confirm saw: the connection, the Orba and the gates (the checkers’ NO-RECHECK-AFTER-START-RECORDS)', async () => {
  for (const what of ['connection', 'battery']) {
    const box = { log: [] };
    const h = await rmReal(box, {});
    let open = null;
    try {
      assert.equal(h.api.whyNotKey('addsound.remove'), null, `${what}: the remove can run`);
      box.updateGate = (id, p) => (/^removing /.test(p.lastResult || '') ? new Promise(r => { open = r; }) : null);
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !open; i++) await tick(1);
      assert.ok(open, `${what}: the start record is being written`);
      if (what === 'connection') {
        // A lost connection with no unplug: the tick stays, only the connection is new.
        h.dev.emit('status', 'error');
        h.dev.emit('status', 'ready');
        await settle(3);
        assert.equal(h.A().checklist.tick.ticked, true, 'the tick stays');
        assert.equal(h.api.removeState().seen, false, 'no back is seen');
      } else h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 10 } } });
      open();
      await run;
      await settle(3);
      assert.deepEqual(rmRuns(box), [], `${what}: nothing ran`);
      assert.equal(rmRow(h).lastResult, 'on the Orba', `${what}: the row as before`);
      assert.equal(rmRow(h).removeStartedAt ?? null, null, `${what}: no start time`);
      assert.equal(h.api.removeState().lastRemoveAt, null, `${what}: the settings as before`);
      assert.equal(h.A().removeStarting, false);
      assert.equal(h.A().job.error?.next, 'Nothing was removed.');
      if (what === 'connection') assert.equal(h.A().job.error.text, 'Your Orba was disconnected while the remove was starting.');
      else assert.match(h.A().job.error.text, /^Charge the Orba to at least \d+ % \(now 10 %\)\.$/);
      assert.equal(h.A().latchStopped, null, 'no stop: nothing was sent');
      // Nothing is stuck: with the Orba as before, the remove runs.
      box.updateGate = null;
      if (what === 'battery') h.store.set({ device: { ...h.store.get().device, state: { ...h.store.get().device.state, battery: 90 } } });
      await settle(3);
      assert.equal(h.api.whyNotKey('addsound.remove'), null, `${what}: it can run again`);
      await h.run('addsound.remove');
      await settle();
      assert.equal(rmRuns(box).length, 1, `${what}: the second press ran`);
      assert.equal(rmRow(h).lastResult, 'removed');
    } finally { h.done(); }
  }
});

test('P4b2a A4 after removed: the exact record, On this PC only (removed …), the ledger, favorites, recents, the file list, every way back and the Recycle Bin', async () => {
  const box = {};
  const OTHER = soundRow('Other', { ...RM_ON, backRef: ID });
  const settings = {
    favorites: [PRESET, 'Keep_x.artipreset'], recents: [PRESET.toUpperCase(), 'Keep_x.artipreset'], confirmedFiles: [{ file: PRESET, part: 'bass' }, 'Song1.artisong'],
    addSoundPending: { id: INC_ID, title: 'INCEPTION', before: 'Epic', backRef: ID, at: '2026-12-06T09:00:00.000Z' },
  };
  // The Orba plays INCEPTION, left undecided last time with Bass1 as its way back (the pending record, M).
  const h = await rmReal(box, { settings, sounds: [savedSound(RM_ON), OTHER], bass: 'INCEPTION' });
  try {
    assert.equal(h.A().lastLoad?.backRef, ID, 'the undecided load’s way back is Bass1');
    assert.ok(Object.hasOwn(h.store.get().settings.onOrbaBytes || {}, ID), 'counted before');
    const n0 = h.updates.length;
    assert.equal(await h.run('addsound.remove'), true);
    await settle();
    const mine = h.updates.slice(n0).filter(([id]) => id === ID).map(([, p]) => p);
    assert.equal(mine.length, 2, 'the start record and the end record');
    assert.deepEqual(Object.keys(mine[0]).sort(), ['lastResult', 'removeStartedAt']);
    assert.equal(mine[0].lastResult, `removing ${mine[0].removeStartedAt}`);
    assert.deepEqual({ ...mine[1], removedAt: 'x' }, { lastResult: 'removed', removedAt: 'x', installedAt: null, foundAt: null }, 'exactly these four');
    assert.ok(E.isIso(mine[1].removedAt));
    const st = E.rowState(rmRow(h), 'INCEPTION');
    assert.equal(st.key, 'pc');
    assert.equal(st.removed, true);
    assert.match(st.text, /^On this PC only \(removed .+\)$/);
    const s = h.store.get().settings;
    assert.equal(Object.hasOwn(s.onOrbaBytes || {}, ID), false, 'the ledger has no id');
    assert.deepEqual(s.favorites, ['Keep_x.artipreset']);
    assert.deepEqual(s.recents, ['Keep_x.artipreset']);
    assert.deepEqual(s.confirmedFiles, ['Song1.artisong']);
    assert.equal(h.row(OTHER.id).backRef, null, 'another row’s way back');
    assert.equal(h.A().lastLoad.backRef, null, 'the undecided load’s way back');
    assert.equal(h.A().lastLoad.backKind, null);
    assert.equal(s.addSoundPending?.id, INC_ID, 'the pending record stays');
    assert.equal(s.addSoundPending.backRef, null, 'without the way back');
    assert.equal(h.api.whyNot('addsound.trash', { id: ID }), null, 'the Recycle Bin is offered');
    assert.equal(h.A().lastRemove.outcome, 'removed');
    assert.equal(h.statuses.at(-1), 'Bass1 is off your Orba.');
    assert.equal(h.api.removeState().lastRemoveFull, true);
  } finally { h.done(); }
});

test('P4b2a A4 two files that differ stay counted; partly keeps leftBytes, also after a new read of My sounds', async () => {
  const box = {};
  const h = await rmReal(box);
  box.remove = async (t, p) => rmTwoDiffer(p);
  try {
    // The way back of a load that was decided names this sound: it is cleared too.
    h.store.set({ addSound: { ...h.A(), lastLoad: { id: 'Other_' + 'd'.repeat(32), title: 'Other', bassBefore: 'Bass1', backKind: 'mine', backRef: ID, decision: 'kept', at: Date.now() } } });
    await h.run('addsound.remove');
    await settle();
    assert.equal(rmRow(h).lastResult, 'removed');
    assert.equal(h.store.get().settings.onOrbaBytes[ID], 2000);
    assert.deepEqual(h.A().lastRemove.leftFiles, [{ words: 'sound file 8 of 9', different: true }, { words: 'sound file 9 of 9', different: true }]);
    assert.deepEqual([h.A().lastLoad.backRef, h.A().lastLoad.backKind], [null, null], 'the decided load’s way back');
    assert.equal(h.statuses.at(-1), 'Bass1 is off your Orba. 2 sound files that are not the ones this app has stayed.');
    await h.api.refreshList();
    await settle();
    assert.equal(h.store.get().settings.onOrbaBytes[ID], 2000, 'a new read keeps them');
  } finally { h.done(); }
  const b2 = {};
  const g = await rmReal(b2);
  b2.remove = async (t, p) => RM.partly(p);
  try {
    await g.run('addsound.remove');
    await settle();
    assert.equal(g.row(ID).lastResult, 'partly removed 9 of 10');
    assert.equal(g.row(ID).stateKey, 'partlyremoved');
    assert.equal(g.store.get().settings.onOrbaBytes[ID], 8100);
    assert.equal(g.A().lastRemove.left, 9);
    await g.api.refreshList();
    await settle();
    assert.equal(g.store.get().settings.onOrbaBytes[ID], 8100, 'leftBytes, not totalBytes');
    assert.equal(rmKey(g), 'useFinish');
  } finally { g.done(); }
});

test('P4b2a A4 a stop: removing <start> stays with the start times, the latch is set, the last step is List what is left, the ledger is unchanged', async () => {
  const box = {};
  const h = await rmReal(box);
  const why = 'Removing Bass1 stopped early: the Orba stopped answering.';
  box.remove = async (t, p) => { t.latch = why; t.info = { kind: 'remove', endedAt: Date.now(), fileMayBeOpen: false, reconnected: false }; return RM.stopped(p); };
  try {
    const led0 = h.store.get().settings.onOrbaBytes[ID];
    await h.run('addsound.remove');
    await settle();
    const r = rmRow(h);
    assert.match(r.lastResult, /^removing \S+$/);
    const start = r.lastResult.slice('removing '.length);
    assert.equal(r.removeStartedAt, start);
    assert.equal(r.stateKey, 'removing');
    assert.equal(h.api.removeState().lastRemoveAt, start);
    assert.equal(h.api.removeState().lastRemoveFull, false);
    assert.equal(h.A().latchStopped, why);
    assert.equal(h.A().recovery.steps.at(-1).text, 'Then press List what is left of Bass1.');
    assert.equal(h.store.get().settings.onOrbaBytes[ID], led0);
    assert.equal(h.A().lastRemove.mustList, true);
    assert.deepEqual(h.A().job.error, { text: 'Removing Bass1 stopped early.', next: 'Press List what is left of Bass1… to see what is still there.' });
    assert.equal(rmKey(h), 'listFirst');
    assert.equal(rmKey(h, 'addsound.finishRemove'), 'listFirst');
  } finally { h.done(); }
});

test('P4b2a A4 refusals: songUses and orbaChanged put back what was there; changedAtDelete after deletes is Partly removed; onlyDifferent; internal lists first', async () => {
  const ps = rmPaths(rmPlan());
  // songUses: proven, and in first mode (the firstRemove the start record wrote is put back).
  for (const settings of [{ lastRemoveAt: RM_OLD, lastRemoveFull: true, lastRemoveCounted: true }, { removeProven: null, removesPassed: 0 }]) {
    const box = {};
    const h = await rmReal(box, { settings });
    box.remove = async (t, p) => RM.refused(p, 'songUses', { file: '/Songs/MySong.artisong' });
    try {
      const rs0 = h.api.removeState();
      await h.run('addsound.remove');
      await settle();
      assert.equal(rmRuns(box).length, 1);
      assert.equal(rmRow(h).lastResult, 'on the Orba', 'exactly the value before');
      assert.equal(rmRow(h).removeStartedAt, null);
      const rs = h.api.removeState();
      assert.deepEqual([rs.lastRemoveAt, rs.lastRemoveFull, rs.lastRemoveCounted, rs.firstRemove], [rs0.lastRemoveAt, rs0.lastRemoveFull, rs0.lastRemoveCounted, rs0.firstRemove], JSON.stringify(settings));
      assert.equal(h.A().lastRemove.key, 'songUses');
      assert.equal(h.A().lastRemove.subject, 'MySong');
      assert.deepEqual(h.A().job.error, { text: 'Nothing was removed. MySong uses Bass1.', next: '' });
    } finally { h.done(); }
  }
  // changedAtDelete: after 3 deletes Partly removed 7 of 10; before any delete, as before.
  for (const [k, want] of [[3, 'partly removed 7 of 10'], [0, 'on the Orba']]) {
    const box = {};
    const h = await rmReal(box);
    box.remove = async (t, p) => RM.refused(p, 'changedAtDelete', { file: ps[k], frames: k, deleted: ps.slice(0, k), left: ps.slice(k), leftBytes: (10 - k) * 900 });
    try {
      await h.run('addsound.remove');
      await settle();
      assert.equal(rmRow(h).lastResult, want, `${k} deleted`);
      assert.equal(h.A().lastRemove.subject, k ? 'sound file 3 of 9' : 'the settings file');
      if (k) assert.equal(h.store.get().settings.onOrbaBytes[ID], 6300);
    } finally { h.done(); }
  }
  // onlyDifferent: on an onorba row as before; on a partlyremoved row (Finish) removed.
  const onlyDiff = p => rmOut(p, 'remove', { pass: true, nothingToDelete: true, left: ps.slice(9), leftBytes: 1000, leftDifferent: [{ name: 'x', path: ps[9], size: 1000 }] });
  for (const [manifest, id, want] of [[RM_ON, 'addsound.remove', 'on the Orba'], [{ ...RM_ON, lastResult: 'partly removed 1 of 10' }, 'addsound.finishRemove', 'removed']]) {
    const box = {};
    const h = await rmReal(box, { sounds: [savedSound(manifest)] });
    box.remove = async (t, p) => onlyDiff(p);
    try {
      if (id === 'addsound.finishRemove') await proveRestart(h);
      assert.equal(h.api.whyNotKey(id), null, id);
      await h.run(id);
      await settle();
      assert.equal(rmRow(h).lastResult, want, id);
      if (want === 'removed') assert.equal(h.store.get().settings.onOrbaBytes[ID], 1000, 'the file that differs stays counted');
    } finally { h.done(); }
  }
  // internal with a delete it could not count: removing … stays, list first.
  {
    const box = {};
    const h = await rmReal(box);
    box.remove = async (t, p) => rmOut(p, 'remove', { deletedUncounted: ps.slice(0, 1) }, { frames: 1 });
    try {
      await h.run('addsound.remove');
      await settle();
      assert.match(rmRow(h).lastResult, /^removing /);
      assert.equal(h.A().lastRemove.mustList, true);
      assert.equal(h.A().job.error.text, 'The app stopped the remove: something in it was not as expected.');
      assert.doesNotMatch(`${h.A().job.error.text} ${h.A().job.error.next}`, /internal|noOutcome|afterRun/);
    } finally { h.done(); }
  }
  // orbaChanged: as before, and the orba item fails until the next listing.
  {
    const box = {};
    const h = await rmReal(box);
    box.remove = async (t, p) => RM.refused(p, 'orbaChanged');
    try {
      await h.run('addsound.remove');
      await settle();
      assert.equal(rmRow(h).lastResult, 'on the Orba');
      assert.equal(h.api.orba().changed, true);
      assert.equal(orbaOk(h), false);
      assert.equal(rmKey(h), 'gate', 'the orba item fails until the Orba is listed again');
    } finally { h.done(); }
  }
});

test('P4b2a A4 the pre-check: nothing reads as a listing’s none with no confirm and no run; a throw writes nothing; a stop changes nothing and needs no listing', async () => {
  {
    const box = {};
    const h = await rmReal(box);
    box.check = (t, p) => RM.nothing(p);
    try {
      const c0 = h.confirms.length;
      await h.run('addsound.remove');
      await settle();
      assert.equal(h.confirms.length, c0, 'no confirm');
      assert.deepEqual(rmRuns(box), []);
      const r = rmRow(h);
      assert.equal(r.lastResult, 'not on the Orba');
      assert.ok(E.isIso(r.awayCheckedAt));
      assert.equal(r.installedAt, null);
      assert.equal(r.stateKey, 'pc');
      assert.equal(Object.hasOwn(h.store.get().settings.onOrbaBytes || {}, ID), false);
      assert.equal(h.statuses.at(-1), 'None of Bass1’s files were on your Orba, so nothing was deleted.');
    } finally { h.done(); }
  }
  {
    const box = {};
    const h = await rmReal(box);
    box.check = () => { throw Object.assign(new Error('refused: Artiphon Connect is open'), { sentNothing: true }); };
    try {
      const u0 = h.updates.length, before = h.store.get().settings;
      await h.run('addsound.remove');
      await settle();
      assert.equal(h.A().lastRemove.key, 'notStarted');
      assert.deepEqual(h.A().job.error, { text: 'Artiphon Connect is open. Nothing was sent.', next: 'Close it, then try again.' });
      assert.equal(h.updates.length, u0, 'nothing written');
      assert.equal(h.store.get().settings.lastRemoveAt, before.lastRemoveAt);
      assert.deepEqual(rmRuns(box), []);
    } finally { h.done(); }
  }
  {
    const box = {};
    const h = await rmReal(box);
    box.check = (t, p) => { t.latch = 'Checking Bass1 on the Orba stopped early: the Orba stopped answering.'; t.info = { kind: 'verify', endedAt: Date.now(), fileMayBeOpen: false, reconnected: false }; return rmOut(p, 'check', {}, { why: 'the Orba stopped answering' }); };
    try {
      const c0 = h.confirms.length;
      await h.run('addsound.remove');
      await settle();
      assert.equal(rmRow(h).lastResult, 'on the Orba', 'the row is unchanged');
      assert.equal(h.A().lastRemove.mustList, false, 'a stopped pre-check needs no listing (FLOW 13)');
      assert.equal(h.A().job.error.text, 'Checking Bass1 on the Orba stopped early. Nothing was removed.');
      assert.equal(h.confirms.length, c0);
      assert.deepEqual(rmRuns(box), []);
    } finally { h.done(); }
  }
});

test('P4b2a A6 Connect rows: removable from the start (simple removing, no connectFirst); a remove writes only the Connect record, never host.sounds.update', async () => {
  const connect = { connectSounds: { [INC_FILE]: { checkedAt: '2026-12-01T10:00:00.000Z' } } };
  {
    const box = {};
    const h = await rmReal(box, { settings: { ...connect, removeProven: null, removesPassed: 0 } });
    try {
      h.api.ensureConnectScan();
      await settle();
      assert.equal(h.row(INC_ID)?.stateKey, 'onorba');
      rmKey(h, 'addsound.remove', { id: INC_ID });   // the plan is read
      await settle(3);
      assert.equal(rmKey(h, 'addsound.remove', { id: INC_ID }), null, 'no remove has passed, and a Connect row can be removed');
    } finally { h.done(); }
  }
  const box = {};
  const h = await rmReal(box, { settings: connect });
  try {
    h.api.ensureConnectScan();
    await settle();
    await h.run('addsound.select', { id: INC_ID });
    await settle();
    assert.equal(h.api.whyNotKey('addsound.remove'), null, 'no off and on is asked for');
    const u0 = h.updates.length;
    await h.run('addsound.remove');
    await settle();
    assert.equal(rmRuns(box).length, 1);
    assert.equal(rmRuns(box)[0][1], INC_FILE);
    assert.equal(h.updates.length, u0, 'host.sounds.update was never called');
    const rec = h.store.get().settings.connectSounds[INC_FILE];
    assert.deepEqual(Object.keys(rec).sort(), ['checkedAt', 'lastResult', 'removeStartedAt', 'removedAt']);
    assert.equal(rec.lastResult, 'removed');
    assert.ok(E.isIso(rec.removedAt) && E.isIso(rec.removeStartedAt));
    assert.equal(Object.hasOwn(h.store.get().settings.onOrbaBytes || {}, INC_ID), false);
  } finally { h.done(); }
  // List what is left of a Connect row in a remove form: only its Connect record changes.
  {
    const b2 = {};
    const AT = '2026-12-06T10:00:00.000Z';
    const g = await rmReal(b2, { settings: { connectSounds: { [INC_FILE]: { checkedAt: '2026-12-01T10:00:00.000Z', lastResult: `removing ${AT}`, removeStartedAt: AT } } } });
    try {
      g.api.ensureConnectScan();
      await settle();
      assert.equal(g.row(INC_ID)?.stateKey, 'removing');
      const there = { preset: false, wavs: [], extra: [] };
      b2.listSound = (t, row, o) => ({ version: o.expectedVersion, versionOk: true, complete: true, mode: 'control', rows: [], row: { id: row.id, result: 'some', found: 9, of: 10, there }, there });
      const u0 = g.updates.length;
      await g.run('addsound.listSound', { id: INC_ID });
      await settle();
      assert.equal(b2.calls.filter(c => c[0] === 'listSound').length, 1, 'the listing ran');
      assert.equal(g.updates.length, u0, 'host.sounds.update was never called');
      assert.equal(g.store.get().settings.connectSounds[INC_FILE].lastResult, 'partly removed 9 of 10');
      assert.equal(g.row(INC_ID)?.stateKey, 'partlyremoved');
    } finally { g.done(); }
  }
  // Connect's folder read again (a new library): a Connect row's remove plan is read again, also when it is not the
  // chosen row (its file may have changed under the same name; the checkers' N4).
  {
    const b3 = {};
    const g = await rmReal(b3, { settings: connect });
    let count = 9;
    b3.planOf = sound => rmPlan({ title: sound.title, presetName: sound.presetName, count });
    try {
      g.api.ensureConnectScan();
      await settle();
      rmKey(g, 'addsound.remove', { id: INC_ID });   // Bass1 stays the chosen row
      await settle(3);
      assert.equal(g.api.removeInfo(INC_ID)?.fileCount, 10);
      count = 4;
      rmKey(g, 'addsound.remove', { id: INC_ID });
      await settle(3);
      assert.equal(g.api.removeInfo(INC_ID)?.fileCount, 10, 'the same library: the cache stays');
      g.store.set({ library: { ...INC_LIB } });
      await settle(3);
      rmKey(g, 'addsound.remove', { id: INC_ID });
      await settle(3);
      assert.equal(g.api.removeInfo(INC_ID)?.fileCount, 5, 'read again after the library changed');
    } finally { g.done(); }
  }
});

test('P4b2a A7 the version (SS3): Remove runs against a complete listing of this app run, which the press makes itself when there is none', async () => {
  // removeBlocker's own last line: no version of this app run, no remove (whatever the gates say).
  {
    const row = { id: ID, source: 'app', title: 'Bass1', ...RM_ON };
    const o = { entry: { plan: rmPlan(), title: 'Bass1', key: null }, rule: { ok: true }, removeProven: RM_PROVEN };
    assert.equal(E.removeBlocker(state(), env(), row, { ...o, version: null })?.key, 'orbaNotListed');
    assert.equal(E.removeBlocker(state(), env(), row, { ...o, version: SEEN_VERSION }), null);
  }
  const box = {};
  const h = await rmReal(box, { list: false });
  try {
    rmKey(h);   // the PC copy is read for the screens
    await settle(3);
    assert.equal(rmKey(h), null, 'a missing listing does not hide Remove');
    // The press lists first; a listing that did not read every folder does not count, and nothing is removed.
    box.list = () => ({ version: SEEN_VERSION, complete: false, rows: [], mode: 'control' });
    await h.run('addsound.remove');
    await settle();
    assert.deepEqual(box.calls.map(c => c[0]), ['list'], 'listed, nothing checked or removed');
    assert.equal(h.statuses.at(-1), 'Nothing was removed: the list of your Orba was not complete. Press it again.', 'the press says why');
    box.list = null;
    await h.run('addsound.remove');
    await settle();
    assert.deepEqual(box.calls.map(c => c[0]), ['list', 'list', 'check', 'remove']);
    assert.equal(box.calls.find(c => c[0] === 'check')[3].expectedVersion, SEEN_VERSION);
    assert.equal(rmRuns(box)[0][3].expectedVersion, SEEN_VERSION);
    assert.deepEqual(Object.keys(rmRuns(box)[0][2]).sort(), ['at', 'fileCount', 'kind', 'presetName']);
    assert.deepEqual({ ...rmRuns(box)[0][2], at: 0 }, { kind: 'remove', presetName: PRESET, fileCount: 10, at: 0 });
  } finally { h.done(); }
  // The review's FINISH-WITHOUT-LISTING: Finish removing lists first by itself too, so its run has this app run's
  // version (never an empty one that install.js refuses as orbaChanged).
  const box2 = {};
  const h2 = await rmReal(box2, { list: false, sounds: [savedSound({ ...RM_ON, lastResult: 'partly removed 9 of 10' })] });
  try {
    await settle(3);
    assert.equal(rmKey(h2, 'addsound.finishRemove'), null, 'a missing listing does not hide Finish removing');
    await h2.run('addsound.finishRemove');
    await settle();
    assert.equal(box2.calls[0][0], 'list', box2.calls.map(c => c[0]).join(' '));
    assert.ok(rmRuns(box2).length === 1, box2.calls.map(c => c[0]).join(' '));
    assert.equal(rmRuns(box2)[0][3].expectedVersion, SEEN_VERSION);
    assert.equal(h2.A().orbaChanged ?? false, false);
  } finally { h2.done(); }
});

test('P4b2a A8 the order and the confirms: the pre-check, one confirm (Keep it), the start records saved and flushed, then the run', async () => {
  {
    const box = { log: [] };
    const h = await rmReal(box);
    try {
      box.log.length = 0;
      const c0 = h.confirms.length;
      await h.run('addsound.remove');
      await settle();
      assert.equal(h.confirms.length, c0 + 1, 'one confirm');
      const c = h.confirms.at(-1);
      assert.equal(c.title, 'Remove Bass1 from your Orba?');
      assert.equal(c.cancelLabel, 'Keep it');
      assert.equal(c.confirmLabel, 'Remove Bass1');
      assert.equal(c.danger, undefined, 'its Yes is the red one');
      assert.match(bodyText(c), /10 files are deleted: first the settings file, then 9 sound files\./);
      const i = k => box.log.findIndex(x => x.startsWith(k));
      assert.ok(i('check') >= 0 && i('check') < i('save lastRemoveAt') && i('save lastRemoveAt') < i('flush') && i('flush') < i('update removing') && i('update removing') < i('remove'), box.log.join(' | '));
    } finally { h.done(); }
  }
  // Keep it sends nothing.
  {
    const box = {};
    const h = await rmReal(box);
    box.confirm = c => c.cancelLabel !== 'Keep it';
    try {
      await h.run('addsound.remove');
      await settle();
      assert.deepEqual(rmRuns(box), []);
      assert.equal(rmRow(h).lastResult, 'on the Orba');
      assert.equal(h.statuses.at(-1), 'Nothing was removed.');
    } finally { h.done(); }
  }
  // The start record not saved (the row or the settings), or the flush failing: nothing runs.
  for (const fail of ['update', 'flush', 'save']) {
    const box = { log: [] };
    const h = await rmReal(box);
    if (fail === 'flush') box.flushFails = true;
    else if (fail === 'save') { const save0 = h.ctx.settings.save; h.ctx.settings.save = p => { if ('lastRemoveAt' in p) throw new Error('disk full'); return save0(p); }; }
    else box.updateGate = (id, p) => { if (/^removing /.test(p.lastResult || '')) throw new Error('disk full'); };
    try {
      await h.run('addsound.remove');
      await settle();
      assert.deepEqual(rmRuns(box), [], fail);
      assert.deepEqual(h.A().job.error, { text: 'The app could not note on this PC that the remove starts.', next: 'Nothing was removed. Try again.' }, fail);
    } finally { h.done(); }
  }
  // Something changed while the confirm was open (the Orba unplugged): the press checks again, and nothing runs.
  for (const [id, manifest, title] of [['addsound.remove', RM_ON, 'Remove Bass1 from your Orba?'], ['addsound.finishRemove', { ...RM_ON, lastResult: 'partly removed 9 of 10' }, 'Finish removing Bass1?']]) {
    const box = {};
    const h = await rmReal(box, { sounds: [savedSound(manifest)] });
    try {
      if (id === 'addsound.finishRemove') await proveRestart(h);
      assert.equal(h.api.whyNot(id), null, id);
      box.confirm = c => { if (c.title === title) h.store.set({ device: { ...h.store.get().device, status: 'searching' } }); return true; };
      await h.run(id);
      await settle();
      assert.equal(h.confirms.at(-1).title, title, id);
      assert.deepEqual(rmRuns(box), [], `${id}: nothing runs after a change during the confirm`);
      assert.equal(rmRow(h).lastResult, manifest.lastResult, id);
      // The press itself stops (round 3: the run's own check after the start records would stop it later, but only after
      // it wrote them): no start record is written, and the words are the press's why.
      assert.equal(h.updates.some(([, p]) => /^removing /.test(String(p?.lastResult ?? ''))), false, `${id}: no start record`);
      assert.ok(h.api.whyNot(id), id);
      assert.equal(h.statuses.at(-1), h.api.whyNot(id), `${id}: the why of the press`);
    } finally { h.done(); }
  }
  // Simple removing: no first-remove mode and no restart rule can change while the confirm is open.
  // A pre-check that latched: no run starts (SS2).
  {
    const box = {};
    const h = await rmReal(box);
    box.check = (t, p) => { t.latch = 'Checking Bass1 on the Orba stopped early: the Orba stopped answering.'; return RM.checked(p); };
    try {
      const c0 = h.confirms.length;
      await h.run('addsound.remove');
      await settle();
      assert.deepEqual(rmRuns(box), []);
      assert.equal(h.confirms.length, c0);
    } finally { h.done(); }
  }
});

test('P4b2a A8 the plan cache is for the screens only: a run reads the PC copy again and plans again (plan 2.7)', async () => {
  const box = {};
  const h = await rmReal(box);
  const read0 = h.ctx.host.sounds.read;
  let reads = 0;
  h.ctx.host.sounds.read = async id => { reads++; return read0(id); };
  try {
    assert.equal(h.api.removeInfo(ID)?.fileCount, 10, 'the cache: 10 files');
    // The PC copy now plans to 6 files: the run must use that plan, never the cached one.
    box.planOf = sound => rmPlan({ title: sound.title, presetName: sound.presetName, count: 5 });
    await h.run('addsound.remove');
    await settle();
    assert.ok(reads >= 1, 'the press read the PC copy again');
    const [, presetName, consent] = rmRuns(box).at(-1);
    assert.equal(presetName, PRESET);
    assert.equal(consent.fileCount, 6, 'the consent counts the fresh plan, not the cache');
    assert.equal(box.calls.find(c => c[0] === 'check')[2].presetName, PRESET);
    assert.equal(h.api.removeInfo(ID)?.fileCount, 6, 'the cache shows the fresh plan after the press');
  } finally { h.done(); }
  // A PC copy that names the Bass as one of its sounds: the pre-check's own Bass step refuses it on the Orba (install.js
  // step 2, bassNameCheck by title, stem and sound names); simple removing has no restart rule before it.
});

test('P4b2a A9 List what is left of {t}… (SPEC 6.4): every cell of the table; odd and another version change nothing', async () => {
  const P = rmPlan();
  const REMOVING = { ...RM_ON, lastResult: 'removing 2026-12-06T10:00:00.000Z', removeStartedAt: '2026-12-06T10:00:00.000Z' };
  const PARTLY = { ...RM_ON, lastResult: 'partly removed 9 of 10' };
  // As listSoundOnOrba's real shape (P4b1): the row carries its own `there`, and the result repeats it.
  const answer = (result, o = {}) => (t, row, opt) => {
    const there = result === 'some' ? { preset: false, wavs: P.wavs.slice(0, 3).map(w => w.name), extra: [] } : { preset: result !== 'none', wavs: [], extra: [] };
    return { version: opt.expectedVersion, versionOk: true, complete: true, mode: 'control', rows: [],
      row: { id: row.id, result, found: result === 'all' ? 10 : result === 'some' ? 3 : result === 'odd' ? 10 : 0, of: 10, there }, there, ...o };
  };
  for (const [form, manifest] of [['removing', REMOVING], ['partly', PARTLY], ['else', RM_ON]]) {
    for (const result of ['all', 'some', 'none', 'odd']) {
      const what = `${form} ${result}`;
      const box = {};
      const h = await rmReal(box, { sounds: [savedSound(manifest)] });
      box.listSound = answer(result);
      try {
        const u0 = h.updates.length, led0 = (h.store.get().settings.onOrbaBytes || {})[ID];
        assert.equal(h.api.removeInfo(ID)?.fileCount, 10, `${what}: the plan cache`);
        assert.equal(h.api.whyNot('addsound.listSound'), null, what);
        assert.equal(await h.run('addsound.listSound'), true, what);
        await settle();
        const c = h.confirms.at(-1);
        assert.deepEqual([c.title, c.danger, c.confirmLabel, c.cancelLabel], ['List what is left of Bass1 on your Orba?', false, 'List it', 'Not now'], what);
        assert.equal(box.calls.find(x => x[0] === 'listSound')[3].expectedVersion, SEEN_VERSION, what);
        const r = rmRow(h), led = (h.store.get().settings.onOrbaBytes || {})[ID];
        if (result === 'odd' || (form === 'else' && result !== 'none')) {
          assert.equal(h.updates.length, u0, `${what}: no record changes`);
          assert.equal(r.lastResult, manifest.lastResult, what);
          assert.equal(led, led0, what);
        } else if (form === 'else') {
          assert.equal(r.lastResult, 'not on the Orba', what);
          assert.ok(E.isIso(r.awayCheckedAt), what);
          assert.equal(r.installedAt, null, what);
          assert.equal(led, undefined, what);
        } else if (result === 'all') {
          assert.equal(r.lastResult, 'on the Orba', what);
          assert.equal(r.installedAt, RM_ON.installedAt, `${what}: installedAt kept`);
          assert.equal(led, 9000, what);
        } else if (result === 'some') {
          assert.equal(r.lastResult, 'partly removed 3 of 10', what);
          assert.equal(led, 2700, `${what}: the bytes of the files that are there`);
        } else {
          assert.equal(r.lastResult, 'removed', what);
          assert.ok(E.isIso(r.removedAt), what);
          assert.equal(r.installedAt, null, what);
          assert.equal(led, undefined, what);
        }
        assert.equal(h.A().lastListSound.result, result, what);
        if (form !== 'else') assert.notEqual(r.lastResult, 'not on the Orba', what);
      } finally { h.done(); }
    }
  }
  // Another version: no record changes, and the orba item fails until the next listing.
  const box = {};
  const h = await rmReal(box, { sounds: [savedSound(REMOVING)] });
  box.listSound = answer('none', { versionOk: false, version: OTHER_VERSION });
  try {
    const u0 = h.updates.length;
    await h.run('addsound.listSound');
    await settle();
    assert.equal(h.updates.length, u0);
    assert.equal(rmRow(h).lastResult, REMOVING.lastResult);
    assert.equal(h.api.orba().changed, true);
    assert.deepEqual(h.A().job.error, { text: 'Your Orba changed since it was listed.', next: E.ORBA_NEXT });
  } finally { h.done(); }
});

test('P4b2a A9 a whole listing places a row in a remove form by removeListingOf, never as "not on the Orba"; with news nothing is recorded (SAFETY 6)', async () => {
  const P = rmPlan();
  const PART = soundRow('Part', { ...RM_ON, lastResult: 'partly removed 9 of 10' });
  const want = { all: 'on the Orba', some: 'partly removed 3 of 10', none: 'removed' };
  for (const [result, version] of [['all', SEEN_VERSION], ['some', SEEN_VERSION], ['none', SEEN_VERSION], ['none', OTHER_VERSION]]) {
    const box = {};
    const h = await rmReal(box, { list: false, sounds: [savedSound({ ...RM_ON, lastResult: 'removing 2026-12-06T10:00:00.000Z' }), PART] });
    box.list = () => ({ version, complete: true, mode: 'control', rows: [ID, PART.id].map(id => ({ id, result, found: result === 'some' ? 3 : result === 'all' ? 10 : 0, of: 10,
      there: result === 'some' ? { preset: false, wavs: P.wavs.slice(0, 3).map(w => w.name), extra: [] } : null })) });
    try {
      await h.run('addsound.listOrba');
      await settle();
      const what = `${result} ${version === SEEN_VERSION ? 'same version' : 'news'}`;
      if (version === SEEN_VERSION) {
        assert.equal(rmRow(h).lastResult, want[result], `${what}: removing`);
        assert.equal(h.row(PART.id).lastResult, want[result], `${what}: partly removed`);
      } else {
        assert.equal(rmRow(h).lastResult, 'removing 2026-12-06T10:00:00.000Z', what);
        assert.equal(h.row(PART.id).lastResult, 'partly removed 9 of 10', what);
      }
      for (const r of [rmRow(h), h.row(PART.id)]) assert.notEqual(r.lastResult, 'not on the Orba', what);
    } finally { h.done(); }
  }
});

test('P4b2a A9 List what is left of {t}… asks again after its confirm: an Orba unplugged meanwhile reads nothing', async () => {
  const box = {};
  const REMOVING = { ...RM_ON, lastResult: 'removing 2026-12-06T10:00:00.000Z', removeStartedAt: '2026-12-06T10:00:00.000Z' };
  const h = await rmReal(box, { sounds: [savedSound(REMOVING)] });
  try {
    assert.equal(h.api.whyNot('addsound.listSound'), null);
    box.confirm = c => { if (/^List what is left of /.test(c.title)) h.store.set({ device: { ...h.store.get().device, status: 'searching' } }); return true; };
    await h.run('addsound.listSound');
    await settle();
    assert.equal(h.confirms.at(-1).title, 'List what is left of Bass1 on your Orba?');
    assert.deepEqual(box.calls.filter(c => c[0] === 'listSound'), [], 'nothing was read');
    assert.equal(rmRow(h).lastResult, REMOVING.lastResult);
  } finally { h.done(); }
});

test('P4b2a A10 the close, engine side: a stop asked during a remove cancels it between files, and closeReady comes once, after the end records; with no run at once', async () => {
  const mk = async box => {
    box.log = [];
    const h = await rmReal(box, { hostExtra: { onStopRemove: fn => { box.stop = fn; }, closeReady: async () => { box.log.push('closeReady'); } } });
    box.log.length = 0;   // the setup's own listing is not part of what is checked
    return h;
  };
  // No run: closeReady at once.
  {
    const box = {};
    const h = await mk(box);
    try {
      assert.equal(typeof box.stop, 'function', 'the engine subscribed');
      box.stop();
      assert.deepEqual(box.log, ['closeReady']);
    } finally { h.done(); }
  }
  // A stop during the run: isCancelled, then the records, then the busy note cleared, then closeReady.
  {
    const box = {};
    const h = await mk(box);
    let release = null, opts = null;
    box.remove = (t, p, o) => new Promise(r => { opts = o; release = () => r(rmOut(p, 'remove', { deleted: rmPaths(p).slice(0, 4) }, { frames: 4, why: ST.REMOVE_CANCEL_WHY })); });
    try {
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !release; i++) await tick(1);
      assert.ok(release, 'the run is waiting');
      assert.equal(opts.isCancelled(), false);
      assert.deepEqual(h.busy.at(-1), { text: 'Removing Bass1', kind: 'removing', title: 'Bass1' });
      box.stop();
      assert.equal(opts.isCancelled(), true, 'the stop reaches the transfer');
      assert.ok(!box.log.includes('closeReady'), 'not while it runs');
      release();
      await run;
      await settle();
      assert.equal(box.log.filter(x => x === 'closeReady').length, 1);
      const i = k => box.log.findIndex(x => x.startsWith(k));
      const lastBusyNull = box.log.lastIndexOf('busy null');   // the pre-check clears its own note first
      assert.ok(i('update removing') < i('remove'), box.log.join(' | '));
      assert.ok(i('removed') < lastBusyNull && lastBusyNull < i('closeReady'), box.log.join(' | '));
      assert.equal(h.busy.at(-1), null);
      assert.match(rmRow(h).lastResult, /^removing /, 'a cancel is a stop');
    } finally { h.done(); }
  }
  // A stop during the end records: closeReady waits for the row update and the flush.
  {
    const box = {};
    const h = await mk(box);
    let open = null;
    box.updateGate = (id, p) => (p.lastResult === 'removed' ? new Promise(r => { open = r; }) : null);
    try {
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !open; i++) await tick(1);
      assert.ok(open, 'the end record is being written');
      box.stop();
      await settle(3);
      assert.ok(!box.log.includes('closeReady'), 'not before the records are written');
      open();
      await run;
      await settle();
      const i = k => box.log.lastIndexOf(box.log.filter(x => x.startsWith(k)).at(-1));
      assert.ok(i('update removed') < i('flush') && i('flush') < i('closeReady'), box.log.join(' | '));
      assert.equal(box.log.filter(x => x === 'closeReady').length, 1);
    } finally { h.done(); }
  }
  // Records that throw: the busy note is still cleared, and closeReady still comes.
  {
    const box = {};
    const h = await mk(box);
    let release = null;
    box.remove = (t, p) => new Promise(r => { release = () => r(RM.removed(p)); });
    box.updateGate = (id, p) => { if (p.lastResult === 'removed') throw new Error('disk full'); };
    try {
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !release; i++) await tick(1);
      box.stop();
      release();
      await run;
      await settle();
      assert.equal(h.busy.at(-1), null);
      assert.equal(box.log.filter(x => x === 'closeReady').length, 1);
      assert.deepEqual(h.A().job.error, { text: 'The app could not note on this PC what the remove did.', next: 'Press List what is left of Bass1….' });
    } finally { h.done(); }
  }
});

test('P4b2a A10 the close (b): a stop asked while the start records are written: nothing runs, the records go back, and closeReady comes once, after them (the checkers’ STOP-IN-START-WINDOW)', async () => {
  for (const fails of [false, true]) {
    const box = { log: [] };
    const h = await rmReal(box, { hostExtra: { onStopRemove: fn => { box.stop = fn; }, closeReady: async () => { box.log.push('closeReady'); } } });
    let open = null;
    box.updateGate = (id, p) => (/^removing /.test(p.lastResult || '') ? new Promise((r, j) => { open = () => (fails ? j(new Error('disk full')) : r()); }) : null);
    try {
      box.log.length = 0;
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !open; i++) await tick(1);
      assert.ok(open, 'the start record is being written');
      assert.equal(h.A().removeStarting, true);
      box.stop();
      await settle(3);
      assert.ok(!box.log.includes('closeReady'), 'not while the start records are written');
      open();
      await run;
      await settle();
      assert.deepEqual(rmRuns(box), [], `fails ${fails}: nothing ran`);
      assert.equal(box.log.filter(x => x === 'closeReady').length, 1, `fails ${fails}: closeReady once`);
      assert.equal(rmRow(h).lastResult, 'on the Orba', 'the row as before');
      assert.equal(h.A().removeStarting, false);
      if (!fails) {
        // The row and the settings go back before the window may close.
        assert.ok(box.log.lastIndexOf('update on the Orba') < box.log.indexOf('closeReady') && box.log.lastIndexOf('flush') < box.log.indexOf('closeReady'), box.log.join(' | '));
        assert.equal(h.api.removeState().lastRemoveAt, null, 'the settings as before');
        assert.equal(h.busy.at(-1), null);
        assert.equal(h.A().job.error.text, 'The app is closing.');
      } else assert.deepEqual(h.A().job.error, { text: 'The app could not note on this PC that the remove starts.', next: 'Nothing was removed. Try again.' });
      // A later stop with nothing running is ready at once.
      box.stop();
      assert.equal(box.log.filter(x => x === 'closeReady').length, 2);
    } finally { h.done(); }
  }
});

test('P4b2a A11 job words: removing, its pre-check and List what is left; File k of n; no Stop while removing', async () => {
  const sv = (job, view = 'now') => E.describeState({ ui: { view }, addSound: { job: { stopRequested: false, ...job } } });
  const prog = E.progressView({ phase: 'delete', file: { i: 3, n: 10 }, bytesDone: 3, bytesTotal: 10 });
  assert.equal(prog.valueText, 'File 3 of 10, 30 percent');
  assert.equal(E.progressView({ phase: 'precheck', file: { i: 10, n: 10 }, bytesDone: 1, bytesTotal: 1 }).valueText, 'File 10 of 10, 100 percent');
  assert.equal(E.progressView({ phase: 'delete', file: { i: 0, n: 10 } }).valueText, '0 percent', 'i 0 names no file');
  assert.equal(sv({ phase: 'removing', kind: 'remove', current: { title: 'Bass1' }, progress: prog }), 'Play screen. Removing Bass1 from the Orba. File 3 of 10, 30 percent. Keep it plugged in.');
  assert.equal(sv({ phase: 'checking', kind: 'removeCheck', current: { title: 'Bass1' } }), 'Play screen. Checking Bass1 on the Orba. It only reads.');
  assert.equal(sv({ phase: 'listing', kind: 'listSound', current: { title: 'Bass1' } }), 'Play screen. Listing what is left of Bass1. It only reads. Nothing is written.');
  assert.equal(E.jobGoesOn({ phase: 'removing', current: { title: 'Bass1' } }), 'Removing Bass1 goes on.');
  assert.equal(E.jobGoesOn({ phase: 'checking', kind: 'removeCheck', current: { title: 'Bass1' } }), 'Checking Bass1 on the Orba goes on.');
  assert.equal(E.jobGoesOn({ phase: 'listing', kind: 'listSound', current: { title: 'Bass1' } }), 'Listing what is left of Bass1 goes on.');
  assert.equal(E.busyEscText({ phase: 'removing' }), 'A remove cannot be stopped. Keep your Orba plugged in until it ends.');
  assert.equal(E.busyEscText({ phase: 'checking', kind: 'removeCheck' }), 'The check cannot be stopped. It only reads.');
  assert.equal(E.busyEscText({ phase: 'listing', kind: 'listSound' }), 'The list cannot be stopped. It only reads, and finishes in a few seconds.');
  assert.equal(E.stopEnabled({ addSound: { job: { phase: 'removing' } } }), false);
  // In the engine: the job while the remove runs.
  const box = {};
  const h = await rmMock(box, {});
  let release = null;
  box.remove = (t, p, o) => new Promise(r => { o.onStep?.({ phase: 'delete', label: 'Removing file 3 of 10', file: { i: 3, n: 10 }, bytesDone: 3, bytesTotal: 10 }); release = () => r(RM.firstStop(p)); });
  try {
    const run = h.run('addsound.remove');
    for (let i = 0; i < 100 && !release; i++) await tick(1);
    assert.ok(release);
    const j = h.A().job;
    assert.deepEqual([j.phase, j.kind, j.current.title], ['removing', 'remove', 'Bass1']);
    assert.equal(E.stopEnabled(h.store.get()), false);
    assert.equal(h.actions.isEnabled('addsound.stop'), false, 'Stop after this file is for a send only (D11)');
    assert.match(E.jobGoesOn(j), /^Removing Bass1 goes on\.$/);
    release();
    await run;
  } finally { h.done(); }
});

test('P4b2a A13 a second start while a remove runs is refused as busy; after it, the other presses on its row name List what is left or Finish (SAFETY 10)', async () => {
  const BUSY = 'Wait until the current job on the Orba finishes.';
  const other = `Other_${'d'.repeat(32)}`;
  for (const end of ['stopped', 'partly']) {
    const box = {};
    const h = await rmReal(box, { sounds: [savedSound(RM_ON), soundRow('Other', RM_ON)] });
    let release = null;
    box.remove = (t, p) => new Promise(r => {
      release = () => {
        if (end === 'stopped') { t.latch = 'Removing Bass1 stopped early: the Orba stopped answering.'; t.info = { kind: 'remove', endedAt: Date.now(), fileMayBeOpen: false, reconnected: false }; r(RM.stopped(p)); }
        else r(RM.partly(p));
      };
    });
    try {
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !release; i++) await tick(1);
      assert.ok(release, 'the run is waiting');
      const n0 = box.calls.length;
      for (const id of ['addsound.remove', 'addsound.finishRemove', 'addsound.listSound']) {
        assert.equal(rmKey(h, id), 'busy', id);
        assert.equal(rmKey(h, id, { id: other }), 'busy', `${id} other`);
      }
      for (const id of ['addsound.listOrba', 'addsound.load', 'addsound.resume', 'addsound.verify', 'addsound.trash', 'addsound.remove', 'addsound.finishRemove', 'addsound.listSound']) {
        assert.equal(h.api.whyNot(id, { id: other }), BUSY, id);
        assert.equal(await h.run(id, { id: other }), false, `${id}: refused`);
      }
      assert.equal(box.calls.length, n0, 'nothing reached the transfer');
      release();
      await run;
      await settle();
      const text = end === 'stopped' ? 'Press List what is left of Bass1… first.' : 'Bass1 is partly removed. Press Finish removing Bass1… first.';
      for (const id of ['addsound.resume', 'addsound.load', 'addsound.tryAgain', 'addsound.verify']) assert.equal(h.api.whyNot(id, { id: ID }), text, `${end} ${id}`);
      // Put Bass1 back (Bass1 is the way back of a load not decided yet) is refused the same way, also once Check the Orba
      // cleared the stop (round 3, the checkers' PUTBACK-HALF-REMOVED): nothing is loaded and the row keeps its form.
      if (end === 'stopped') { await h.run('addsound.check'); await settle(); assert.equal(h.A().latchStopped, null, 'the check cleared the stop'); }
      setBass(h.store, 'Other');
      await settle();
      h.store.set({ addSound: { ...h.A(), lastLoad: { id: other, title: 'Other', bassBefore: 'Bass1', backKind: 'mine', backRef: ID, decision: null, at: Date.now() - 5000 } } });
      assert.equal(h.api.whyNot('addsound.putBack'), text, `${end} putBack`);
      const lr = rmRow(h).lastResult, nc = box.calls.length, nu = h.updates.length;
      assert.equal(await h.run('addsound.putBack'), false, `${end} putBack refused`);
      await settle();
      assert.equal(box.calls.length, nc, `${end}: nothing was loaded`);
      assert.equal(h.updates.length, nu, `${end}: no record changed`);
      assert.equal(rmRow(h).lastResult, lr, `${end}: the remove form stays`);
    } finally { h.done(); }
  }
  // While its pre-check reads: the same.
  {
    const box = {};
    const h = await rmReal(box, { sounds: [savedSound(RM_ON), soundRow('Other', RM_ON)] });
    let release = null;
    box.check = (t, p) => new Promise(r => { release = () => r(RM.checked(p)); });
    try {
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !release; i++) await tick(1);
      assert.ok(release, 'the pre-check is waiting');
      for (const id of ['addsound.remove', 'addsound.finishRemove', 'addsound.listSound', 'addsound.listOrba', 'addsound.load', 'addsound.verify']) {
        assert.equal(h.api.whyNot(id, { id: other }), BUSY, `pre-check: ${id}`);
      }
      box.confirm = () => false;
      release();
      await run;
      await settle();
      assert.deepEqual(rmRuns(box), [], 'Keep it');
    } finally { h.done(); }
  }
});

test('P4b2a A13 removeBlocker and listSoundBlocker line by line (plan 2.8), pure: busy, the place, first-remove mode, the plan, the rule, the device, the gates, the version', () => {
  const S = state();   // the Bass is Epic
  const bassIs = name => state({ device: { state: { bassName: name } } });
  const away = state({ device: { status: 'searching' } });
  const gateEnv = kind => env({ preflight: { whyNot: k => (k === kind ? 'Make a backup first.' : null) } });
  const ok = { entry: { plan: rmPlan(), title: 'Bass1', key: null }, rule: { ok: true }, version: SEEN_VERSION, removeProven: RM_PROVEN };
  const app = (o = {}) => ({ id: ID, source: 'app', title: 'Bass1', ...RM_ON, ...o });
  const key = (row, o = {}, s = S, e = env()) => E.removeBlocker(s, e, row, { ...ok, ...o })?.key ?? null;
  const AT = '2026-12-06T10:00:00.000Z';
  assert.equal(key(app()), null, 'every line passes');
  // Busy and no row.
  assert.equal(key(app(), {}, state({ job: { phase: 'removing' } })), 'busy');
  assert.equal(key(null), 'noRow');
  // The place: On this PC only (found there or not), a Connect sound not checked, Removing stopped, Partly removed, the Bass.
  const pc = { id: ID, source: 'app', title: 'Bass1', lastResult: null };
  assert.equal(key(pc), 'notOnOrba');
  assert.equal(key(pc, { entry: null, rule: null, version: null }), 'notOnOrba', 'the place comes before the plan, the rule and the version');
  assert.equal(key({ ...pc, foundAt: AT }), 'checkFirst');
  const con = { id: INC_ID, source: 'connect', title: 'INCEPTION', fileName: 'INCEPTION.artipreset' };
  assert.equal(key(con), 'connectUnchecked');
  assert.equal(key({ ...con, checkedAt: AT }), null);
  assert.equal(key({ ...con, checkedAt: AT }, { removeProven: null }), 'connectFirst');
  const removing = app({ lastResult: `removing ${AT}`, removeStartedAt: AT });
  assert.equal(key(removing), 'listFirst');
  assert.equal(key(removing, { finish: true }), 'listFirst');
  const partly = app({ lastResult: 'partly removed 9 of 10', removeStartedAt: AT });
  assert.equal(key(partly), 'useFinish');
  assert.equal(key(partly, { finish: true }), null);
  assert.equal(key(app(), { finish: true }), 'notPartly');
  assert.equal(key(app(), {}, bassIs('Bass1')), 'bassNow');
  assert.equal(key(app({ failedAt: AT }), {}, bassIs('Bass1')), 'bassNow');
  assert.equal(key(partly, { finish: true }, bassIs('Bass1')), 'bassNow');
  // The other places Remove may start from.
  for (const lr of ['stopped 3 of 10 files', 'partial: 9 of 10 files']) assert.equal(key(app({ lastResult: lr })), null, lr);
  assert.equal(key(app({ failedAt: AT })), null, 'failed');
  // First-remove mode: another sound waits for the first one's finish.
  const fr = { id: `Other_${'d'.repeat(32)}`, title: 'Other', startedAt: AT, presetGoneAt: AT, finishedAt: null };
  assert.equal(key(app(), { removeProven: null, firstRemove: fr }), 'firstRemoveOther');
  assert.equal(key(app(), { removeProven: null, firstRemove: { ...fr, finishedAt: AT } }), null);
  assert.equal(key(app(), { removeProven: null, firstRemove: { ...fr, id: ID } }), null);
  // The plan: not read yet, its own refusals.
  assert.equal(key(app(), { entry: null, rule: null }), 'planPending', 'the plan before the rule');
  for (const k of ['notMine', 'factory', 'notPlain', 'noPcCopy']) assert.equal(key(app(), { entry: { key: k, plan: null } }), k);
  assert.equal(key(app(), { entry: { key: null, plan: null } }), 'noPcCopy');
  // The restart rule, before the device.
  assert.equal(key(app(), { rule: null }, away), 'restartDue');
  assert.equal(key(app(), { rule: { ok: false, key: 'restartState' } }), 'restartState');
  assert.equal(E.removeBlocker(S, env(), app(), { ...ok, rule: { ok: false, key: 'restartDue', hint: 'bassNotAnother' } }).hint, 'bassNotAnother');
  // Round 3 (the checkers' GARBAGE-TIME-NEVER-REMOVABLE): a time the app cannot read says so; it still blocks.
  assert.deepEqual(E.removeBlocker(S, env(), app(), { ...ok, rule: { ok: false, key: 'restartDue', hint: 'timeUnread' } }), { key: 'restartDue', hint: 'timeUnread', text: E.timeUnreadText('Bass1') });
  assert.equal(E.removeBlocker(S, env(), app(), { ...ok, rule: { ok: false, key: 'restartDue', hint: null } }).text, E.RESTART_DUE_TEXT);
  assert.equal(E.removeKeyText('restartDue', 'Bass1', { hint: 'timeUnread' }), E.timeUnreadText('Bass1'));
  assert.equal(E.removeKeyText('restartDue', 'Bass1'), E.RESTART_DUE_TEXT);
  // The device, the gates, the version.
  assert.equal(key(app(), {}, away), 'device');
  assert.equal(key(app(), { version: null }, away), 'device');
  assert.equal(key(app(), {}, S, gateEnv('remove')), 'gate');
  assert.equal(key(app(), { version: null }, S, gateEnv('remove')), 'gate');
  assert.equal(key(app(), {}, S, gateEnv('list')), null, 'only the remove gates');
  assert.equal(key(app(), { version: null }), 'orbaNotListed');
  // listSoundBlocker: busy, the device and the list gates; any place.
  const lk = (s, row = app(), e = env()) => E.listSoundBlocker(s, e, row)?.key ?? null;
  assert.equal(lk(S), null);
  for (const row of [pc, con, removing, partly]) assert.equal(lk(S, row), null, `any place: ${row.lastResult ?? row.source}`);
  assert.equal(lk(state({ job: { phase: 'checking' } })), 'busy');
  assert.equal(lk(S, null), 'noRow');
  assert.equal(lk(away), 'device');
  assert.equal(lk(S, app(), gateEnv('list')), 'gate');
  assert.equal(lk(S, app(), gateEnv('remove')), null, 'only the list gates');
});

test('P4b2a A13 (b) while Remove or Finish removing reads the PC copy every press is busy: a second press starts no second flow (the checkers’ DOUBLE-PRESS-PREP-WINDOW)', async () => {
  const BUSY = 'Wait until the current job on the Orba finishes.';
  const other = `Other_${'d'.repeat(32)}`;
  for (const finish of [false, true]) {
    const box = {};
    const B = finish ? savedSound({ ...RM_ON, lastResult: 'partly removed 9 of 10' }) : savedSound(RM_ON);
    const h = await rmReal(box, { sounds: [B, soundRow('Other', RM_ON)] });
    const id = finish ? 'addsound.finishRemove' : 'addsound.remove';
    const waits = [];
    let hold = false;
    const read0 = h.ctx.host.sounds.read;
    h.ctx.host.sounds.read = async sid => { if (hold && sid === ID) await new Promise(r => waits.push(r)); return read0(sid); };
    try {
      if (finish) await proveRestart(h);
      assert.equal(h.api.whyNotKey(id), null, `${id} can run`);
      hold = true;
      const run = h.run(id);
      for (let i = 0; i < 100 && !waits.length; i++) await tick(1);
      assert.ok(waits.length, 'the PC copy is being read');
      assert.equal(h.A().removePreparing, true);
      for (const x of ['addsound.remove', 'addsound.finishRemove', 'addsound.listSound']) assert.equal(rmKey(h, x), 'busy', `${finish} ${x}`);
      for (const x of ['addsound.listOrba', 'addsound.load', 'addsound.verify', 'addsound.remove']) assert.equal(h.api.whyNot(x, { id: other }), BUSY, `${finish} ${x} other`);
      const nc = h.confirms.length;
      assert.equal(await h.run(id), false, 'a second press is refused');
      assert.equal(h.confirms.length, nc, 'no second confirm');
      hold = false;
      for (const w of waits.splice(0)) w();
      await run;
      await settle();
      assert.equal(h.A().removePreparing, false, 'not busy after it');
      assert.equal(box.calls.filter(c => c[0] === 'check').length, finish ? 0 : 1, 'one pre-check (Finish has none)');
      assert.equal(rmRuns(box).length, 1, 'one run');
      assert.equal(h.api.whyNot('addsound.listOrba'), null, 'other presses run again');
    } finally { h.done(); }
  }
  // A PC copy that cannot be read: the press ends, and nothing is busy any more.
  {
    const box = {};
    const h = await rmReal(box, {});
    const read0 = h.ctx.host.sounds.read;
    try {
      h.ctx.host.sounds.read = async () => { throw new Error('disk gone'); };
      await h.run('addsound.remove');
      await settle();
      h.ctx.host.sounds.read = read0;
      assert.equal(h.A().removePreparing, false);
      assert.equal(h.api.whyNot('addsound.listOrba'), null);
      assert.deepEqual(rmRuns(box), []);
    } finally { h.done(); }
  }
});

test('P4b2a A13 (c) Put back reads the record’s place, also for a row the last listing did not show; a load that finds files missing never writes over a remove form (the checkers’ PUTBACK-HALF-REMOVED)', async () => {
  // The way back stopped part way and the last listing (another version) did not show it: never loaded from here.
  {
    const box = {};
    const B = savedSound({ installedAt: null, loadedAt: '2026-12-01T10:00:00.000Z', lastResult: 'stopped 3 of 10' });
    const h = await rmReal(box, { sounds: [B, soundRow('Other', RM_ON)], list: false });
    try {
      box.list = () => ({ version: 'b'.repeat(40), complete: true, rows: [{ id: ID, result: 'none' }], mode: 'control' });
      await h.run('addsound.listOrba');
      await settle();
      assert.deepEqual([rmRow(h).stateKey, rmRow(h).recordKey], ['notfound', 'stopped']);
      const other = `Other_${'d'.repeat(32)}`;
      setBass(h.store, 'Other');
      await settle();
      h.store.set({ addSound: { ...h.A(), lastLoad: { id: other, title: 'Other', bassBefore: 'Bass1', backKind: 'mine', backRef: ID, decision: null, at: Date.now() - 5000 } } });
      assert.equal(h.api.whyNot('addsound.putBack'), 'Bass1 cannot be loaded from here. Use the stock Bass instead.');
      const nc = box.calls.length;
      assert.equal(await h.run('addsound.putBack'), false);
      assert.equal(box.calls.length, nc, 'nothing was loaded');
    } finally { h.done(); }
  }
  // A load whose row is in a remove form by the time the Orba says files are missing: the form stays, and the next step
  // is the remove's own.
  {
    const box = {};
    const h = await rmReal(box, {
      transfer: rmTransfer(box, {
        loadAfterVerify: async (t, sound) => {
          box.calls.push(['load', sound.presetName]);
          box.h.store.set({ addSound: { ...box.h.A(), mySounds: box.h.A().mySounds.map(r => (r.id === ID ? { ...r, lastResult: 'partly removed 9 of 10' } : r)) } });
          throw new Error('Bass1 is not on the Orba; install it first');
        },
      }),
    });
    try {
      assert.equal(h.api.whyNot('addsound.load'), null);
      const u0 = h.updates.length;
      await h.run('addsound.load');
      await settle();
      assert.ok(box.calls.some(c => c[0] === 'load'), 'the load ran');
      assert.ok(!h.updates.slice(u0).some(([id, p]) => id === ID && p.lastResult === 'incomplete'), 'the remove form is not written over');
      assert.equal(h.A().job.error?.next, 'Bass1 is partly removed. Press Finish removing Bass1… first.');
    } finally { h.done(); }
  }
});

test('P4b2a A13 (d) a sound in a remove form is never the way back, also by the library: never offered, never loaded (the final review’s PUTBACK-LIBRARY-WAYBACK)', async () => {
  const other = `Other_${'d'.repeat(32)}`;
  const AT = '2026-12-06T10:00:00.000Z';
  const forms = [
    ['partly removed 9 of 10', /^INCEPTION is partly removed. Press Finish removing INCEPTION… first.$/],
    [`removing ${AT}`, /^Press List what is left of INCEPTION… first.$/],
  ];
  // Put back by the library route: refused with the remove's own words, before and after Connect's folder is read.
  for (const [form, words] of forms) {
    for (const scan of [false, true]) {
      const box = {};
      const rec = { checkedAt: '2026-12-01T10:00:00.000Z', lastResult: form, ...(form.startsWith('removing') ? { removeStartedAt: AT } : {}) };
      const h = await rmReal(box, { settings: { connectSounds: { [INC_FILE]: rec }, confirmedFiles: [INC_FILE] }, sounds: [savedSound(RM_ON), soundRow('Other', RM_ON)] });
      try {
        if (scan) { h.api.ensureConnectScan(); await settle(); }
        setBass(h.store, 'Other');
        await settle();
        h.store.set({ addSound: { ...h.A(), lastLoad: { id: other, title: 'Other', bassBefore: 'INCEPTION', backKind: 'library', backRef: INC_FILE, decision: null, at: Date.now() - 5000 } } });
        assert.match(String(h.api.whyNot('addsound.putBack')), words, `${form}, Connect read: ${scan}`);
        const nc = box.calls.length;
        assert.equal(await h.run('addsound.putBack'), false);
        assert.equal(box.calls.length, nc, 'nothing was loaded');
      } finally { h.done(); }
    }
  }
  // A Connect sound that is not in My sounds (its file is no longer in Connect's folder on this PC) is still found by
  // its Connect record: the library's Put back to it is refused with the remove's own words.
  for (const [form, words] of forms) {
    const box = {};
    const rec = { checkedAt: '2026-12-01T10:00:00.000Z', lastResult: form, ...(form.startsWith('removing') ? { removeStartedAt: AT } : {}) };
    const h = await rmReal(box, { settings: { connectSounds: { [INC_FILE]: rec }, confirmedFiles: [INC_FILE] }, sounds: [savedSound(RM_ON), soundRow('Other', RM_ON)],
      library: { loaded: true, presets: [], songs: [], roots: [] } });
    try {
      h.api.ensureConnectScan();
      await settle();
      assert.equal(h.A().mySounds.some(r => r.fileName === INC_FILE), false, 'INCEPTION is not in My sounds');
      setBass(h.store, 'Other');
      await settle();
      h.store.set({ addSound: { ...h.A(), lastLoad: { id: other, title: 'Other', bassBefore: 'INCEPTION', backKind: 'library', backRef: INC_FILE, decision: null, at: Date.now() - 5000 } } });
      assert.match(String(h.api.whyNot('addsound.putBack')), words, `${form}, not in My sounds`);
      const nc = box.calls.length;
      assert.equal(await h.run('addsound.putBack'), false);
      assert.equal(box.calls.length, nc, 'nothing was loaded');
    } finally { h.done(); }
  }
  // The load confirm offers no way back to a Bass in a remove form, though the library could load it.
  {
    const box = {};
    const lib = { list: ({ part } = {}) => (part && part !== 'bass' ? [] : [{ part: 'bass', source: 'user', usesSamples: true, fileName: INC_FILE, name: 'INCEPTION', canLoad: true }]) };
    const h = await rmReal(box, { settings: { connectSounds: { [INC_FILE]: { checkedAt: '2026-12-01T10:00:00.000Z', lastResult: 'partly removed 9 of 10' } }, confirmedFiles: [INC_FILE] },
      ctxExtra: { engines: { library: lib } } });
    try {
      h.api.ensureConnectScan();
      await settle();
      setBass(h.store, 'INCEPTION');
      await settle();
      const seen = [];
      box.confirm = c => { seen.push(c); return false; };
      await h.run('addsound.load');
      await settle();
      const c = seen.find(x => /To go back/.test(bodyText(x)));
      assert.ok(c, `the load asked first (${seen.map(x => x.title).join(' | ')})`);
      assert.match(bodyText(c), /To go back, pick any Bass sound on the Sounds screen./);
      assert.doesNotMatch(bodyText(c), /Put INCEPTION back/);
    } finally { h.done(); }
  }
});

test('P4b2a A13 (e) a start record that cannot be saved puts the remove settings back (the final review’s START-SETTINGS-KEPT-ON-START-FAIL)', async () => {
  // The flush fails: nothing runs, and lastRemoveAt / firstRemove are what they were, so no other sound is held.
  {
    const box = { log: [], flushFails: true };
    const h = await rmReal(box, { settings: { removeProven: null, removesPassed: 0 } });
    try {
      const before = structuredClone(h.api.removeState());
      await h.run('addsound.remove');
      await settle();
      assert.equal(rmRuns(box).length, 0, 'nothing ran');
      const after = h.api.removeState();
      assert.deepEqual([after.lastRemoveAt, after.lastRemoveFull, after.lastRemoveCounted, after.firstRemove], [before.lastRemoveAt, before.lastRemoveFull, before.lastRemoveCounted, before.firstRemove]);
      assert.equal(after.firstRemove, null, 'no first remove is held by a run that never started');
    } finally { h.done(); }
  }
});

test('P4b2a A14 durability: the start records are saved and flushed first; a kill after the first delete, a leftover remove marker, a first remove left by the first version', async () => {
  // The order (SAFETY 2, FLOW 3): the settings save and its flush, then the row update, before removeAndVerify.
  {
    const box = { log: [] };
    const h = await rmReal(box, { settings: { removeProven: null, removesPassed: 0 } });
    try {
      box.log.length = 0;
      await h.run('addsound.remove');
      await settle();
      const save = box.log.findIndex(x => x === 'save lastRemoveAt,lastRemoveFull,lastRemoveCounted');   // no first remove: simple removing
      assert.ok(save >= 0 && save < box.log.indexOf('flush') && box.log.indexOf('flush') < box.log.findIndex(x => x.startsWith('update removing ')) && box.log.findIndex(x => x.startsWith('update removing ')) < box.log.indexOf('remove'), box.log.join(' | '));
    } finally { h.done(); }
  }
  // A kill after the first delete: the run never returns; a new engine starts with the same settings and records.
  // Simple removing: what is left is listed first (List what is left), then Finish removing; no off and on is asked.
  {
    const OTHER = soundRow('Other', RM_ON);
    const box = { log: [] };
    const h = await rmReal(box, { sounds: [savedSound(RM_ON), OTHER] });
    box.remove = () => { box.log.push('delete 1'); return new Promise(() => {}); };
    let snap, manifest;
    try {
      h.run('addsound.remove');
      for (let i = 0; i < 100 && !box.log.includes('delete 1'); i++) await tick(1);
      assert.ok(box.log.includes('delete 1'));
      snap = structuredClone(h.store.get().settings);
      manifest = structuredClone(h.db.get(ID).manifest);
    } finally { h.done(); }
    const b2 = {};
    const g = await rmReal(b2, { settings: snap, sounds: [{ ...savedSound(), manifest }, OTHER] });
    try {
      const start = snap.lastRemoveAt;
      assert.ok(E.isIso(start));
      assert.equal(rmRow(g).lastResult, `removing ${start}`);
      assert.equal(g.api.removeState().lastRemoveAt, start);
      assert.equal(g.api.removeState().firstRemove, null);
      assert.equal(rmKey(g), 'listFirst');
      rmKey(g, 'addsound.remove', { id: OTHER.id });
      await settle(3);
      assert.equal(rmKey(g, 'addsound.remove', { id: OTHER.id }), null, 'the other sound can be removed: nothing holds it');
      b2.listSound = (t, row, o) => ({ version: o.expectedVersion, versionOk: true, complete: true, mode: 'control', rows: [], row: { id: row.id, result: 'some', found: 9, of: 10 }, there: { preset: false, wavs: [], extra: [] } });
      await g.run('addsound.listSound');
      await settle();
      assert.equal(rmRow(g).lastResult, 'partly removed 9 of 10');
      assert.equal(g.api.whyNotKey('addsound.finishRemove'), null, 'Finish removing at once');
    } finally { g.done(); }
  }
  // A leftover remove marker (the app closed or crashed during a remove): Removing stopped, List what is left first.
  {
    const OTHER = soundRow('Other', RM_ON);
    const box = { calls: [] };
    const marker = { kind: 'remove', presetName: PRESET, title: 'Bass1', startedAt: '2026-12-06T09:00:00.000Z' };
    const t0 = Date.now();
    const h = await harnessFor(box, { settings: { orbaSeen: ORBA_SEEN() }, sounds: [savedSound(RM_ON), OTHER], marker,
      transfer: rmTransfer(box, { init: latchedInit(ST.leftoverRemoveText('Bass1'), 'remove') }) });
    try {
      await settle();
      assert.equal(h.A().latchStopped, 'Removing Bass1 stopped.');
      const rs = h.api.removeState();
      assert.ok(Date.parse(rs.lastRemoveAt) >= t0 - 5, 'the time of this start');
      assert.equal(rs.firstRemove, null);
      assert.equal(rmRow(h).lastResult, `removing ${rs.lastRemoveAt}`);
      assert.equal(rmRow(h).removeStartedAt, rs.lastRemoveAt);
      assert.equal(rmKey(h, 'addsound.remove', { id: ID }), 'listFirst');
    } finally { h.done(); }
  }
  // A first remove left in settings by the first version (part 1 done): it holds nothing now; Finish removing at once.
  {
    const box = {};
    const fr = { id: ID, title: 'Bass1', startedAt: RM_OLD, presetGoneAt: RM_OLD, finishedAt: null };
    const h = await rmReal(box, { settings: { removeProven: null, removesPassed: 0, lastRemoveAt: RM_OLD, firstRemove: fr }, sounds: [savedSound({ ...RM_ON, lastResult: 'partly removed 9 of 10' })] });
    try {
      assert.equal(rmRow(h).stateKey, 'partlyremoved');
      rmKey(h, 'addsound.finishRemove');
      await settle(3);
      assert.equal(h.api.whyNotKey('addsound.finishRemove'), null);
      assert.equal(h.api.removeState().firstRemove, null);
    } finally { h.done(); }
  }
  // A real run with no settings to save to (no ctx.settings): the start records cannot be saved, so nothing runs; they
  // are never kept in memory instead (the checkers' PERSIST nit).
  {
    const box = { calls: [] };
    const h = await harnessFor(box, { settings: null, sounds: [savedSound(RM_ON)], transfer: rmTransfer(box) });
    try {
      assert.equal(h.ctx.settings, undefined);
      await h.run('addsound.tick');
      await h.run('addsound.listOrba');
      await settle();
      await h.run('addsound.select', { id: ID });
      rmKey(h);
      await settle(3);
      assert.equal(h.api.whyNotKey('addsound.remove'), null, 'every gate is open');
      await h.run('addsound.remove');
      await settle();
      assert.deepEqual(rmRuns(box), [], 'nothing ran');
      assert.ok(box.calls.some(c => c[0] === 'check'), 'the pre-check ran');
      assert.deepEqual(h.A().job.error, { text: 'The app could not note on this PC that the remove starts.', next: 'Nothing was removed. Try again.' });
      assert.equal(h.api.removeState().lastRemoveAt, null, 'nothing kept in memory');
      assert.equal(rmRow(h).lastResult, 'on the Orba');
    } finally { h.done(); }
  }
});

test('P4b2a A14 durability (b): a real run whose settings cannot be flushed refuses; a Connect start record goes back when the settings fail (the checkers’ FLUSH-OPTIONAL-IN-REAL-RUN, CONNECT-START-RECORD-LEFT-ON-FLUSH-FAIL)', async () => {
  // Settings with no flush (a window that cannot write them now): nothing is saved and nothing runs.
  {
    const box = { log: [] };
    const h = await rmReal(box, {});
    try {
      delete h.ctx.settings.flush;
      assert.equal(h.api.whyNotKey('addsound.remove'), null);
      box.log.length = 0;
      await h.run('addsound.remove');
      await settle();
      assert.deepEqual(rmRuns(box), [], 'nothing ran');
      assert.deepEqual(h.A().job.error, { text: 'The app could not note on this PC that the remove starts.', next: 'Nothing was removed. Try again.' });
      assert.ok(!box.log.some(x => x.startsWith('save lastRemoveAt')), `nothing saved: ${box.log.join(' | ')}`);
      assert.equal(h.api.removeState().lastRemoveAt, null);
      assert.equal(rmRow(h).lastResult, 'on the Orba');
    } finally { h.done(); }
  }
  // A Connect row whose settings cannot be flushed: its Connect record is as before, so it never reads Removing stopped.
  for (const how of ['flush', 'noFlush']) {
    const box = {};
    const h = await rmReal(box, { settings: { connectSounds: { [INC_FILE]: { checkedAt: '2026-12-01T10:00:00.000Z' } } } });
    try {
      h.api.ensureConnectScan();
      await settle();
      await h.run('addsound.select', { id: INC_ID });
      await settle();
      await proveRestart(h);
      assert.equal(h.api.whyNotKey('addsound.remove'), null);
      if (how === 'flush') box.flushFails = true; else delete h.ctx.settings.flush;
      await h.run('addsound.remove');
      await settle();
      assert.deepEqual(rmRuns(box), [], `${how}: nothing ran`);
      assert.deepEqual(h.store.get().settings.connectSounds[INC_FILE], { checkedAt: '2026-12-01T10:00:00.000Z' }, `${how}: the Connect record as before`);
      assert.equal(h.row(INC_ID).stateKey, 'onorba', `${how}: not Removing stopped`);
      assert.deepEqual(h.A().job.error, { text: 'The app could not note on this PC that the remove starts.', next: 'Nothing was removed. Try again.' });
    } finally { h.done(); }
  }
});

test('P4b2a source: only List what is on my Orba…, List what is left of {t}… and the statement have a Yes that is not red; the engine names neither delete function', () => {
  const src = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  const owners = [];
  for (const m of src.matchAll(/confirmHere\(\{[^\n]*danger: false/g)) {
    const before = src.slice(0, m.index);
    owners.push([...before.matchAll(/async function (\w+)\(/g)].at(-1)[1]);
  }
  assert.deepEqual(owners.sort(), ['checkOrba', 'listSoundRow', 'restartedNow']);
  for (const fn of ['removeRow', 'finishRemoveRow']) {
    const i = src.indexOf(`async function ${fn}(`);
    const body = src.slice(i, src.indexOf('\n    }\n', i));
    assert.match(body, /cancelLabel: 'Keep it'/, fn);
    assert.doesNotMatch(body, /danger/, `${fn}: its Yes is red`);
  }
  assert.doesNotMatch(src, /deleteCheckedFile|removeUserPreset/);
});

const { applyMockFault } = await import('../src/core/mock.js');
test('P4b2a A12 the engine e2e on the simulated Orba, step by step as R14 (simple), then the stop chain (FLOW 8)', async () => {
  // Mock1 (the Bass once) and Mock2 on a simulated Orba with the remove seeds (songs, saved settings, the factory list).
  const [, MS2] = mockStoreSounds(2);
  const MS2_PRESET = `${MS2.id}.artipreset`;
  const t = simOrba({ removeSeeds: true });
  const planOf = (presetName, s) => planUserPresetInstall({ part: 'bass', presetName, presetBytes: s.presetBytes, samples: new Map(s.samples.map(x => [x.name, x.bytes])) });
  const plan1 = planOf(MS_PRESET, MS), plan2 = planOf(MS2_PRESET, MS2);
  for (const w of plan2.wavs) t.fs.addFile(w.dir, w.name, w.bytes);
  t.fs.addFile(plan2.preset.dir, plan2.preset.name, plan2.preset.bytes);
  const files1 = [plan1.preset, ...plan1.wavs], files2 = [plan2.preset, ...plan2.wavs];
  const there = fs => fs.filter(f => t.fs.get(f.dir, f.name));
  const row2 = { id: MS2.id, presetName: MS2_PRESET, presetBytes: MS2.presetBytes, poolFolder: MS2.poolFolder, manifest: { ...structuredClone(MS2.manifest), ...ON } };
  // The real transfer (soundtransfer.js): short reply timeouts, no real waits, and a clock the test moves on (the 10 s rule).
  let skew = 0, keepTitle = null;
  const make = opts => ST.createSoundTransfer({ ...opts, sessionOptions: { timeoutMs: 100 }, sleep: async () => {}, now: () => Date.now() + skew });
  const h = await engineHarness({ flags: { mock: true, mockGates: true }, bass: 'DeepSubE1', transfer: make, device: simDevice(t),
    sounds: [msRow({ ...ON, lastBassAt: '2026-12-01T11:00:00.000Z' }), row2], confirm: c => c.title !== keepTitle, hostExtra: { ...BACKUP } });
  const read = h.ctx.host.sounds.read;
  const SAMPLES2 = Object.fromEntries(MS2.samples.map(x => [x.name, x.bytes]));
  h.ctx.host.sounds.read = async id => ({ ...(await read(id)), samples: id === MS.id ? MS_SAMPLES : id === MS2.id ? SAMPLES2 : {} });
  const dels = () => t.requests.filter(DELETE_FILE).length;
  const r1 = () => h.row(MS.id), r2 = () => h.row(MS2.id);
  try {
    await settle();
    await retick(h);
    await h.run('addsound.select', { id: MS.id });
    await settle(3);
    assert.equal(h.api.removeState().firstRemove, null, 'simple removing: never a first remove');
    // 1. List what is on my Orba…
    assert.equal(await h.run('addsound.listOrba'), true);
    await settle();
    assert.deepEqual([MS.id, MS2.id].map(id => h.A().lastList.rows.find(r => r.id === id)?.result), ['all', 'all']);
    const used0 = h.A().checklist.spaceUsed;
    // 2. R14 (simple): Mock1 was the Bass once; nothing more is asked of the user.
    assert.equal(h.api.whyNotKey('addsound.remove'), null, 'every gate is open');
    // 3. Up to the confirm, answered Keep it: no DeleteFile, the row as it was.
    const d0 = dels();
    keepTitle = 'Remove Mock1 from your Orba?';
    await h.run('addsound.remove');
    await settle();
    assert.deepEqual([h.confirms.at(-1).title, h.confirms.at(-1).cancelLabel], ['Remove Mock1 from your Orba?', 'Keep it']);
    assert.doesNotMatch(bodyText(h.confirms.at(-1)), /This first time/);
    assert.equal(dels(), d0, 'Keep it: 0 DeleteFile frames');
    assert.equal(there(files1).length, files1.length);
    assert.equal(r1().lastResult, 'on the Orba', 'the row unchanged');
    assert.ok(h.statuses.includes('Nothing was removed.'));
    keepTitle = null;
    // 4. Yes, from the Remove screen (sure: no second question): every file of Mock1 in one run.
    const c0 = h.confirms.length;
    await h.run('addsound.remove', { id: MS.id, sure: true });
    await settle();
    assert.equal(h.confirms.length, c0, 'the Remove screen was the question');
    assert.equal(r1().lastResult, 'removed');
    assert.deepEqual(there(files1), [], 'every file of Mock1 is gone');
    assert.equal(dels(), d0 + files1.length, 'one DeleteFile per file, none sent twice');
    assert.equal(h.A().checklist.spaceUsed, used0 - MS.manifest.totalBytes, 'the ledger dropped');
    assert.equal(h.api.removeState().due, false, 'nothing is due');
    assert.equal(there(files2).length, files2.length, 'Mock2 untouched');

    // The stop chain: Mock2's second DeleteFile gets no answer (the Orba acts on it).
    await h.run('addsound.select', { id: MS2.id });
    await settle(3);
    rmKey(h);
    await settle(3);
    assert.equal(h.api.whyNotKey('addsound.remove'), null, 'Mock2 can be removed at once');
    assert.equal(applyMockFault(t, 'delete-noanswer:2'), true);
    const d1 = dels();
    await h.run('addsound.remove');
    await settle();
    assert.equal(h.confirms.at(-1).title, 'Remove Mock2 from your Orba?');
    assert.doesNotMatch(bodyText(h.confirms.at(-1)), /This first time/, 'the whole sound in one run');
    assert.equal(dels(), d1 + 2, 'stopped at the lost answer: no more DeleteFile frames');
    assert.match(r2().lastResult, /^removing /, 'a stop keeps "removing …"');
    assert.ok(h.A().latchStopped, 'the latch is set');
    assert.equal(h.A().lastRemove.outcome, 'stopped');
    assert.equal(h.A().lastRemove.mustList, true);
    assert.notEqual(h.api.whyNot('addsound.finishRemove'), null);
    // Check the Orba, after the 10 s.
    skew = 11000;
    await h.run('addsound.check');
    await settle();
    assert.equal(h.A().latchStopped, null, 'the check cleared the latch');
    // List what is left of Mock2…: some, Partly removed.
    assert.equal(h.api.whyNot('addsound.listSound'), null);
    await h.run('addsound.listSound');
    await settle();
    assert.equal(h.A().lastListSound.result, 'some');
    const left = there(files2);
    assert.equal(left.length, files2.length - 2, 'the settings file and the file in flight are gone');
    assert.equal(r2().lastResult, `partly removed ${left.length} of ${files2.length}`);
    assert.equal(h.A().checklist.spaceUsed, used0 - MS.manifest.totalBytes - plan2.preset.bytes.length - plan2.wavs[0].bytes.length, 'the bytes of the files that are there');
    // Finish removing at once: removed.
    assert.equal(h.api.whyNotKey('addsound.finishRemove'), null);
    await h.run('addsound.finishRemove');
    await settle();
    assert.equal(r2().lastResult, 'removed');
    assert.deepEqual(there(files2), []);
    assert.equal(dels(), d1 + files2.length, 'no file was sent a DeleteFile twice');
    assert.equal(h.A().checklist.spaceUsed, used0 - MS.manifest.totalBytes - MS2.manifest.totalBytes);
    assert.equal(h.A().latchStopped, null);
  } finally { h.done(); }
});

test('P4b2a A14 app.js ctx.settings.flush (plan 2.14): it ends the 300 ms wait and resolves only after host.setSettings has written the settings of now', async () => {
  const src = readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const lines = src.split('\n').filter(l => l.startsWith('const flushSettings = '));
  assert.equal(lines.length, 1, 'one flushSettings');
  assert.equal(src.split('settings: { get: () => store.get().settings, save: saveSettings, flush: flushSettings }').length, 2, 'ctx.settings carries it');
  // Its own line, run against stand-ins of app.js's saveTimer, store and host.
  const log = [];
  let settings = { a: 1 };
  const make = new Function('env', `let { saveTimer, store, host } = env;\n${lines[0]}\nreturn { flushSettings, timer: () => saveTimer };`);
  const pending = setTimeout(() => log.push('the 300 ms save'), 30);
  const f = make({ saveTimer: pending, store: { get: () => ({ settings }) }, host: { setSettings: async s => { await tick(2); log.push(['written', s]); } } });
  settings = { a: 2 };
  const p = f.flushSettings();
  assert.equal(f.timer(), null, 'the wait is cleared at once');
  assert.deepEqual(log, [], 'not resolved before the write');
  await p;
  assert.deepEqual(log, [['written', { a: 2 }]], 'the settings of now, written before it resolved');
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(log, [['written', { a: 2 }]], 'the old wait never fires');
  // A write that fails reaches the caller (the engine then starts nothing).
  const g = make({ saveTimer: null, store: { get: () => ({ settings }) }, host: { setSettings: async () => { throw new Error('disk full'); } } });
  await assert.rejects(g.flushSettings(), /disk full/);
});

// ==== P4b2b: the close flow end to end (P4B-PLAN 2.12-2.14; the checkers' BUSY-OBJECT-REJECTED, STOP-IN-START-WINDOW) ====
// The real engine in a real run (rmReal: flags {}) talks to the real main.js, loaded with a stand-in electron (as in
// reports.test.mjs): the engine's busy note, closeReady and onStopRemove go through main's own handlers and its window.
const { createRequire: p4b2bRequire, default: P4b2bModule } = await import('node:module');
const p4b2bFs = await import('node:fs'), p4b2bOs = await import('node:os'), p4b2bPath = await import('node:path');
const p4b2bReq = p4b2bRequire(import.meta.url);
/** main.js (fresh, --mock: a temp userData) with a stand-in electron; showMessageBoxSync answers from `answers`. */
async function mainForEngine() {
  const temp = p4b2bFs.mkdtempSync(p4b2bPath.join(p4b2bOs.tmpdir(), 'orba-p4b2b-'));
  const ELECTRON = p4b2bReq.resolve('electron'), MAIN = p4b2bReq.resolve('../src/main/main.js'), MAIN_DIR = p4b2bPath.dirname(MAIN);
  const ipc = new Map(), ready = [], listeners = new Map(), calls = { boxSync: [], sent: [] }, answers = [];
  const paths = { temp, documents: p4b2bPath.join(temp, 'Documents'), userData: p4b2bPath.join(temp, 'userData'), appData: temp };
  let win = null;
  const emitter = () => { const ev = {}; return { on(n, fn) { (ev[n] ??= []).push(fn); return this; }, once(n, fn) { return this.on(n, fn); }, emit(n, ...a) { for (const fn of ev[n] || []) fn(...a); } }; };
  class FakeWindow {
    constructor() {
      Object.assign(this, emitter());
      this.destroyed = false;
      win = this;
      this.webContents = Object.assign(emitter(), {
        id: 7, session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {} },
        setWindowOpenHandler() {}, isDestroyed: () => this.destroyed, getURL: () => 'file:///index.html', reload() {},
        // As Electron: the page gets the message later, never inside main's own handler.
        send: (ch, ...a) => { calls.sent.push(ch); setImmediate(() => { for (const fn of listeners.get(ch) || []) fn(...a); }); },
      });
    }
    loadFile() {}
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    restore() {}
    focus() {}
    close() {
      if (this.destroyed) return false;
      const e = { prevented: false, preventDefault() { this.prevented = true; } };
      this.emit('close', e);
      if (e.prevented) return false;
      this.destroyed = true;
      this.emit('closed');
      return true;
    }
  }
  const fake = {
    app: Object.assign(emitter(), {
      getPath: n => paths[n] ?? p4b2bPath.join(temp, n), setPath: (n, p) => { paths[n] = p; }, getVersion: () => '1.0.0',
      whenReady() { return new Promise(r => ready.push(r)); }, quit() {}, exit() {}, isReady: () => true, isPackaged: false, requestSingleInstanceLock: () => true,
    }),
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (ch, fn) => ipc.set(ch, fn), on() {}, removeHandler: ch => ipc.delete(ch) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} }, net: { fetch: async () => null }, session: {},
    dialog: {
      showMessageBoxSync: (_w, o) => { calls.boxSync.push(o); return answers.shift() ?? 0; },
      showMessageBox: async () => ({ response: 0 }), showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }),
    },
    shell: { openPath: async () => '', trashItem: async () => {}, showItemInFolder() {}, openExternal() {} },
    powerSaveBlocker: { start: () => 1, isStarted: () => false, stop() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getAllDisplays: () => [] },
    globalShortcut: { register: () => true, unregisterAll() {} },
  };
  const m = new P4b2bModule(ELECTRON, null);
  m.filename = ELECTRON; m.loaded = true; m.exports = fake;
  p4b2bReq.cache[ELECTRON] = m;
  for (const k of Object.keys(p4b2bReq.cache)) if (k.startsWith(MAIN_DIR)) delete p4b2bReq.cache[k];
  const argv = process.argv;
  process.argv = [argv[0], MAIN, '--mock'];
  try { p4b2bReq(MAIN); } finally { process.argv = argv; }
  ready.at(-1)();   // only main's whenReady goes on (automation's never does: no named pipe, no hotkeys)
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  assert.ok(win, 'main made its window');
  const invoke = (ch, ...a) => Promise.resolve().then(() => ipc.get(ch)({ sender: { id: 7 } }, ...a));
  const on = (ch, cb) => { const fn = () => cb(); (listeners.get(ch) ?? listeners.set(ch, new Set()).get(ch)).add(fn); return () => listeners.get(ch).delete(fn); };
  return {
    calls, answers, invoke, get win() { return win; },
    // What preload.js hands the page (reports.test.mjs pins preload itself).
    host: { setBusy: v => invoke('app:busy', v ?? null), closeReady: () => invoke('app:closeReady'), onStopRemove: cb => on('app:stopRemove', cb) },
    done() { p4b2bFs.rmSync(temp, { recursive: true, force: true }); },
  };
}
/** rmReal with the engine's host wired to main; box.log also gets 'closeReady' and the window's 'closed'. */
async function rmWithMain(box, o = {}) {
  const mn = await mainForEngine();
  const h = await rmReal(box, { ...o, hostExtra: { setBusy: mn.host.setBusy, closeReady: async () => { box.log?.push('closeReady'); return mn.host.closeReady(); }, onStopRemove: mn.host.onStopRemove } });
  mn.win.on('closed', () => box.log?.push('closed'));
  return { h, mn };
}
const KEEP_IT_OPEN = 0, CLOSE_ANYWAY = 1;
/** No write of the run (a row update, a settings save or the flush) comes after the window closed. */
const writesBefore = (log, mark) => {
  const last = Math.max(...log.map((x, i) => (/^(update|save|flush)\b/.test(x) ? i : -1)));
  return last >= 0 && log.indexOf(mark) > last;
};

test('P4b2b A10 e2e: a real remove with the real main.js: main holds the remove’s note; a close asks the remove question; Close anyway stops the run after its file, and the window closes only after the end records (BUSY-OBJECT-REJECTED)', async () => {
  const box = {};
  const { h, mn } = await rmWithMain(box);
  let release = null, opts = null;
  box.remove = (t, p, o) => new Promise(r => { opts = o; release = () => r(rmOut(p, 'remove', { deleted: rmPaths(p).slice(0, 4) }, { frames: 4, why: ST.REMOVE_CANCEL_WHY })); });
  try {
    box.log = [];
    const run = h.run('addsound.remove');
    for (let i = 0; i < 100 && !release; i++) await tick(1);
    assert.ok(release, 'the run is waiting');
    // Main holds the remove's note: the report is refused as a transfer, a reload key does nothing, a close asks.
    await assert.rejects(mn.invoke('report:save', { files: [{ name: 'a.txt', text: 'x' }] }), /refused: a transfer is running/);
    const key = { prevented: false, preventDefault() { this.prevented = true; } };
    mn.win.webContents.emit('before-input-event', key, { type: 'keyDown', key: 'r', code: 'KeyR', control: true });
    assert.equal(key.prevented, true, 'Ctrl+R does nothing while it removes');
    mn.answers.push(KEEP_IT_OPEN);
    assert.equal(mn.win.close(), false);
    assert.equal(mn.calls.boxSync.at(-1).message, 'Close the app while it removes Bass1?');
    assert.deepEqual(mn.calls.boxSync.at(-1).buttons, ['Keep it open', 'Close anyway']);
    await settle(3);
    assert.equal(opts.isCancelled(), false, 'Keep it open: the remove goes on');
    mn.answers.push(CLOSE_ANYWAY);
    assert.equal(mn.win.close(), false, 'the window waits for the remove to stop');
    await settle(3);
    assert.equal(opts.isCancelled(), true, 'the stop reached the transfer: it stops after the file it is on');
    assert.equal(mn.win.isDestroyed(), false, 'not while it runs');
    assert.equal(mn.win.close(), false, 'a second close waits too');
    release();
    await run;
    await settle();
    assert.equal(mn.win.isDestroyed(), true, 'closed once the run had stopped');
    const at = k => box.log.findIndex(x => x.startsWith(k));
    assert.ok(at('removed') >= 0 && at('removed') < box.log.lastIndexOf('busy null') && box.log.lastIndexOf('busy null') < at('closeReady') && at('closeReady') < at('closed'), box.log.join(' | '));
    assert.ok(writesBefore(box.log, 'closed'), `every write came before the close: ${box.log.join(' | ')}`);
    assert.equal(mn.calls.boxSync.length, 2, 'asked twice: Keep it open, then Close anyway');
    assert.deepEqual(mn.calls.sent, ['app:stopRemove']);
    assert.match(rmRow(h).lastResult, /^removing /, 'a close is a stop: List what is left of it next');
  } finally { h.done(); mn.done(); }
});

test('P4b2b A10 e2e (b): a close while the start records are written asks the remove question; the run never starts, the records go back, and only then does the window close (STOP-IN-START-WINDOW)', async () => {
  for (const fails of [false, true]) {
    const box = {};
    const { h, mn } = await rmWithMain(box);
    let open = null;
    box.updateGate = (id, p) => (/^removing /.test(p.lastResult || '') ? new Promise((r, j) => { open = () => (fails ? j(new Error('disk full')) : r()); }) : null);
    try {
      box.log = [];
      const run = h.run('addsound.remove');
      for (let i = 0; i < 100 && !open; i++) await tick(1);
      assert.ok(open, 'the start record is being written');
      assert.equal(h.A().removeStarting, true);
      assert.equal(h.A().job.phase, 'idle', 'the run has not started');
      mn.answers.push(CLOSE_ANYWAY);
      assert.equal(mn.win.close(), false, `fails ${fails}: main already holds the remove's note: the close waits`);
      assert.equal(mn.calls.boxSync.at(-1).message, 'Close the app while it removes Bass1?');
      await settle(3);
      assert.equal(mn.win.isDestroyed(), false, 'not while the start records are written');
      open();
      await run;
      await settle();
      assert.deepEqual(rmRuns(box), [], `fails ${fails}: nothing ran`);
      assert.equal(mn.win.isDestroyed(), true, `fails ${fails}: closed after the records`);
      assert.equal(rmRow(h).lastResult, 'on the Orba', 'the row as before');
      assert.ok(writesBefore(box.log, 'closed'), box.log.join(' | '));
      assert.ok(box.log.lastIndexOf('busy null') < box.log.indexOf('closed'), box.log.join(' | '));
      if (!fails) assert.equal(h.api.removeState().lastRemoveAt, null, 'the settings as before');
    } finally { h.done(); mn.done(); }
  }
});

test('P4b2b A10 e2e (c): a remove that ends, one whose start records fail, and Keep it open in the start window each leave main with nothing busy: the next close goes at once and asks nothing', async () => {
  for (const how of ['passes', 'startFails', 'keepOpenInStart']) {
    const box = {};
    const { h, mn } = await rmWithMain(box);
    let open = null;
    if (how !== 'passes') box.updateGate = (id, p) => (/^removing /.test(p.lastResult || '') ? new Promise((r, j) => { open = () => (how === 'startFails' ? j(new Error('disk full')) : r()); }) : null);
    try {
      box.log = [];
      const run = h.run('addsound.remove');
      if (how !== 'passes') {
        for (let i = 0; i < 100 && !open; i++) await tick(1);
        assert.ok(open, how);
        if (how === 'keepOpenInStart') {
          mn.answers.push(KEEP_IT_OPEN);
          assert.equal(mn.win.close(), false, how);
          assert.equal(mn.calls.boxSync.length, 1, how);
        }
        open();
      }
      await run;
      await settle();
      assert.equal(mn.win.isDestroyed(), false, how);
      const asked = mn.calls.boxSync.length;
      assert.equal(mn.win.close(), true, `${how}: nothing busy: the window closes at once`);
      assert.equal(mn.calls.boxSync.length, asked, `${how}: nothing asked`);
      assert.deepEqual(mn.calls.sent, [], `${how}: no stop was sent`);
      assert.equal(rmRuns(box).length, how === 'startFails' ? 0 : 1, how);
    } finally { h.done(); mn.done(); }
  }
});

test('simple screens: Remove asks the four things in its question until they were asked; the Remove screen\'s press (sure) is the tick', async () => {
  {
    const box = {};
    const h = await rmMock(box);
    try {
      await h.actions.get('addsound.tick').run({ ticked: false }); await settle(3);
      assert.equal(h.api.whyNot('addsound.remove'), null, 'no press waits for the tick');
      const n0 = h.confirms.length;
      assert.equal(await h.run('addsound.remove'), true);
      await settle(3);
      assert.deepEqual(h.confirms.slice(n0).map(c => c.title), ['Remove Bass1 from your Orba?']);
      assert.ok(bodyText(h.confirms.at(-1)).endsWith(E.SAFETY_LINE), bodyText(h.confirms.at(-1)));
      assert.equal(h.A().checklist.tick.ticked, true);
      assert.equal(rmRuns(box).length, 1);
    } finally { h.done(); }
  }
  {
    const box = {};
    const h = await rmMock(box);
    try {
      await h.actions.get('addsound.tick').run({ ticked: false }); await settle(3);
      const n0 = h.confirms.length;
      assert.equal(await h.run('addsound.remove', { id: ID, sure: true }), true);
      await settle(3);
      assert.equal(h.confirms.length, n0, 'the Remove screen was the question');
      assert.equal(h.A().checklist.tick.ticked, true);
      assert.equal(rmRuns(box).length, 1);
    } finally { h.done(); }
  }
});

// ==== Lead and Chord sounds (R1): every row, name, library, count and way back by the sound's own part ====
const { OWN_PARTS } = await import('../src/core/ownparts.js');
const STOCK = JSON.parse(readFileSync(new URL('../src/core/vendor/stock-library.json', import.meta.url), 'utf8'));
/** The Orba's name for a part, in the fake store (as the device's poll writes it). */
const setPartName = (store, part, name) => store.set({ device: { ...store.get().device, state: { ...store.get().device.state, [OWN_PARTS[part].nameKey]: name } } });
/** sound.load as the library engine does it, for any part: the stock file names the stock sound, any other file its stem. */
const partLoadFake = loads => (actions, store) => actions.define({ id: 'sound.load', label: 'Load the chosen sound', run: async ({ part, fileName } = {}) => {
  loads.push({ part, fileName });
  setPartName(store, part, fileName === OWN_PARTS[part].stockFile ? OWN_PARTS[part].stockName : fileName.split('_')[0]);
} });
/** A transfer that answers like the simulated Orba for any part: a load makes the sound its part's sound. */
const partLadder = box => scripted({
  loadAfterVerify: async (t, sound) => {
    box.calls.push(['load', sound.presetName, sound.part]);
    t.opts.onAssignSent(sound.presetName, sound.part);
    setPartName(box.h.store, sound.part, sound.title);
    return { ok: true, bassBefore: 'x', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'control' };
  },
  listOnOrba: async () => ({ version: SEEN_VERSION, complete: true, rows: [], unnamedFolders: 0 }),
});
/** Generated sounds of a Bass, a Lead and a Chord part (Mock1, Mock2, Mock3: real bytes), as host.sounds keeps them. */
const [PB, PL, PC] = mockStoreSounds(3, { parts: ['bass', 'lead', 'chord'] });
const partRow = (ms, manifest = {}) => ({ id: ms.id, presetName: `${ms.id}.artipreset`, presetBytes: ms.presetBytes, poolFolder: ms.poolFolder, manifest: { ...structuredClone(ms.manifest), ...manifest } });
/** The host's read of these sounds with their sound files. */
const withPartFiles = (h, list) => {
  const by = new Map(list.map(x => [x.id, Object.fromEntries(x.samples.map(f => [f.name, f.bytes]))]));
  const read = h.ctx.host.sounds.read;
  h.ctx.host.sounds.read = async id => ({ ...(await read(id)), samples: by.get(id) || {} });
  return h;
};

test('Lead and Chord (R1), pure: the row state, the name check, the load words and the first-of-size key follow the row\'s part; Bass words are as before', () => {
  assert.deepEqual([PB.manifest.part, PL.manifest.part, PC.manifest.part], ['bass', 'lead', 'chord']);
  const lead = { source: 'app', part: 'lead', title: 'Mock2', stem: 'Mock2', installedAt: 'x', lastResult: 'on the Orba' };
  const chord = { ...lead, part: 'chord', title: 'Mock3', stem: 'Mock3' };
  const bass = { ...lead, part: undefined, title: 'Mock2' };
  // The right name register decides: the Lead name for a Lead row, never the Bass name.
  assert.deepEqual(E.rowState(lead, { bassName: 'Mock2', leadName: 'Orba 2 Lead' }), { key: 'onorba', text: 'On your Orba' });
  assert.deepEqual(E.rowState(lead, { bassName: 'Epic', leadName: 'Mock2' }), { key: 'bass', text: 'Your Lead sound now' });
  assert.deepEqual(E.rowState(chord, { chordName: 'mock3' }), { key: 'bass', text: 'Your Chord sound now' });
  assert.deepEqual(E.rowState(bass, { bassName: 'Epic', leadName: 'Mock2' }), { key: 'onorba', text: 'On your Orba' }, 'a row with no part is a Bass row');
  assert.deepEqual(E.rowState(bass, { bassName: 'Mock2' }), { key: 'bass', text: 'Your Bass sound now' });
  assert.equal(E.rowState(bass, 'Mock2').key, 'bass', 'a name given as text is the row part\'s name (as before)');
  assert.deepEqual(E.rowState({ ...lead, failedAt: 'x' }, { leadName: 'Mock2' }), { key: 'failedbass', text: 'Your Lead sound now, but it did not work' });
  assert.deepEqual(E.rowState({ ...chord, failedAt: 'x' }, { bassName: 'Mock3' }), { key: 'failed', text: 'Did not work as a Chord sound' });
  assert.equal(E.isBassRow(lead, { leadName: 'Mock 2' }), true);
  assert.equal(E.isBassRow(lead, { bassName: 'Mock2' }), false);
  // An undecided load follows its own part's name.
  const ll = { id: 'x', title: 'Mock2', part: 'lead', decision: null };
  assert.equal(E.undecidedNow({ device: { state: { bassName: 'Mock2' } }, addSound: { lastLoad: ll } }), false);
  assert.equal(E.undecidedNow({ device: { state: { leadName: 'Mock2' } }, addSound: { lastLoad: ll } }), true);
  assert.equal(E.remindText({ title: 'Mock2', part: 'lead', bassBefore: 'Orba 2 Lead' }), 'Mock2 is still your Lead sound. Keep it, or put Orba 2 Lead back.');
  assert.equal(E.remindText({ title: 'Mock3', part: 'chord' }, 'stock'), 'Mock3 is still your Chord sound. Keep it, or press Use the stock Chord now.');
  assert.equal(E.remindText({ title: 'Bass1', bassBefore: 'Epic' }), 'Bass1 is still your Bass sound. Keep it, or put Epic back.');
  // F1: while HEARD is on screen (heardPending) the reminder asks its question and never names Keep, which HEARD does not
  // show; a first load that was not answered Yes names only the way back. A Bass is never asked (asking is HEARD's only).
  const wob = { title: 'Wob', part: 'lead', bassBefore: 'Orba 2 Lead', first: true, heard: null };
  assert.equal(E.remindText(wob, 'putBack', true), 'Wob is still your Lead sound. Do you hear it? Press Yes, I hear it, or No.');
  assert.equal(E.remindText({ ...wob, part: 'chord' }, 'stock', true), 'Wob is still your Chord sound. Do you hear it? Press Yes, I hear it, or No.');
  assert.equal(E.remindText({ ...wob, heard: 'gone' }, 'putBack'), 'Wob is still your Lead sound. Put Orba 2 Lead back.');
  assert.equal(E.remindText({ ...wob, heard: 'unclear' }, 'stock'), 'Wob is still your Lead sound. Press Use the stock Lead now.');
  assert.equal(E.remindText({ ...wob, heard: 'yes' }, 'putBack'), 'Wob is still your Lead sound. Keep it, or put Orba 2 Lead back.');
  for (const [ll, way, asking] of [[wob, 'putBack', true], [{ ...wob, heard: 'gone' }, 'stock', false], [{ ...wob, heard: 'unclear' }, 'putBack', false]]) {
    assert.doesNotMatch(E.remindText(ll, way, asking), /Keep/, JSON.stringify(ll));
  }
  // The load confirm's words, and the first-of-size line by part (a Bass keeps the words from before).
  const lw = E.loadWording(lead, { backText: 'B.', count: 9, countLoaded: false });
  assert.equal(lw.title, 'Use Mock2 as your Lead sound?');
  assert.equal(lw.confirmLabel, 'Use it as my Lead');
  assert.deepEqual([lw.lines[0], lw.lines[3], lw.lines.at(-1)], ['This loads Mock2 as your Lead sound. First every file on the Orba is checked against the copy on this PC.',
    'No Lead sound with 9 sound files has been loaded on this Orba yet.', 'After it loads, try it. Then keep it, or put your old Lead back.']);
  assert.equal(E.loadWording(chord, { count: 6, countLoaded: false }).lines.find(l => l.startsWith('No ')), 'No Chord sound with 6 sound files has been loaded on this Orba yet.');
  assert.deepEqual(E.loadWording({ title: 'Bass1' }, { count: 9, countLoaded: false }), E.loadWording({ title: 'Bass1', part: 'bass' }, { count: 9, countLoaded: false }));
  assert.ok(E.loadWording({ title: 'Bass1' }, { count: 9, countLoaded: false }).lines.includes('No sound with 9 sound files has been loaded on this Orba yet.'));
  assert.equal(E.firstOfSizeLine('lead', 7), 'No Lead sound with 7 sound files has been loaded on this Orba yet.');
  // countKey and the cleaner: a Bass count stays a plain number; Lead and Chord counts carry their part.
  assert.deepEqual([E.countKey('bass', 9), E.countKey(undefined, 8), E.countKey('lead', 9), E.countKey('chord', 6)], ['9', '8', 'lead:9', 'chord:6']);
  const V1 = 'a'.repeat(40);
  assert.deepEqual(E.cleanLoadedCountsBy({ [V1]: { 9: 'x', 'lead:9': 'y', 'chord:6': 'z', 'bass:9': 'w', 'drum:9': 'w', 'lead:': 'w', 'lead:1234': 'w' } }), { [V1]: { 9: 'x', 'lead:9': 'y', 'chord:6': 'z' } });
  // The refusals and the way-back line name the part.
  const s = (st, addSound = {}) => state({ device: { state: st }, addSound });
  assert.equal(E.loadBlocker(s({ leadName: 'Mock2' }), env(), lead), 'Mock2 is already your Lead sound.');
  assert.equal(E.removeBlocker(s({ chordName: 'Mock3' }), env(), chord).text, 'To remove Mock3, pick another Chord first.');
  assert.equal(E.removeKeyText('bassIsThis', 'Mock2', { part: 'lead' }), 'Pick another Lead first.');
  assert.equal(E.removeKeyText('bassIsThis', 'Bass1'), 'Pick another Bass first.');
  assert.equal(E.goBackLine('', { part: 'chord' }).text, 'To go back, pick any Chord sound on the Sounds screen.');
  assert.equal(E.goBackLine('').text, 'To go back, pick any Bass sound on the Sounds screen.');
  assert.equal(E.loadBatteryWhy(s({ battery: 40 }), 'lead'), 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Lead now.');
  assert.equal(E.loadBatteryWhy(s({ battery: 40 })), 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Bass now.');
  // The transfer's refusal is plain for any part (soundtransfer: "X is already your Lead sound.").
  assert.deepEqual(E.plainError(new Error('Mock2 is already your Lead sound.')), { text: 'Mock2 is already your Lead sound.', next: 'Nothing was sent.' });
  assert.deepEqual(E.plainError(new Error('Bass1 is already your Bass sound.')), { text: 'Bass1 is already your Bass sound.', next: 'Nothing was sent.' });
  // describeState and the next step take the load's part.
  const dec = { ui: { view: 'sounds', soundsMode: 'mine' }, device: { state: { leadName: 'Mock2' } }, addSound: { lastLoad: { ...ll, bassBefore: 'Orba 2 Lead', backKind: 'library' }, draft: {}, job: {} } };
  assert.equal(E.describeState(dec), 'My sounds. Mock2 is your Lead now. Next: press Keep Mock2, or Put Orba 2 Lead back.');
  assert.equal(E.describeState({ ...dec, addSound: { ...dec.addSound, lastLoad: { ...ll, bassBefore: '' } } }), 'My sounds. Mock2 is your Lead now. Next: press Keep Mock2, or pick another Lead sound on the Sounds screen.');
});

test('Lead and Chord (R1), simulated Orba: a Lead row loads through 03@0029 and a Chord row through 03@0028, then 03@0022, never 03@0027; the listing looks for each in its own folder', async () => {
  const LEAD_ASSIGN = ASSIGN_LEAD, CHORD_ASSIGN = ASSIGN_CHORD;
  const t = new MockTransport({ layout: 'single', files: { latencyMs: 0 } });
  for (const ms of [PL, PC]) {
    const plan = planUserPresetInstall({ part: ms.manifest.part, presetName: `${ms.id}.artipreset`, presetBytes: ms.presetBytes, samples: new Map(ms.samples.map(x => [x.name, x.bytes])) });
    assert.equal(plan.preset.dir, ms.manifest.part === 'lead' ? '/Presets/Lead' : '/Presets/Chord');
    for (const w of plan.wavs) t.fs.addFile(w.dir, w.name, w.bytes);
    t.fs.addFile(plan.preset.dir, plan.preset.name, plan.preset.bytes);
  }
  const h = withPartFiles(await engineHarness({ sounds: [partRow(PL, ON), partRow(PC, ON)], device: simDevice(t) }), [PL, PC]);
  try {
    await settle();
    setPartName(h.store, 'lead', 'Orba 2 Lead');
    setPartName(h.store, 'chord', 'Orba 2 Chord');
    assert.deepEqual([h.row(PL.id).part, h.row(PC.id).part], ['lead', 'chord']);
    for (const [ms, assign, word] of [[PL, LEAD_ASSIGN, 'Lead'], [PC, CHORD_ASSIGN, 'Chord']]) {
      await h.run('addsound.select', { id: ms.id });
      assert.equal(h.api.whyNot('addsound.load', { id: ms.id }), null, word);
      const n0 = t.requests.length;
      assert.equal(await h.run('addsound.load', { id: ms.id }), true, word);
      await settle();
      const c = h.confirms.at(-1);
      // R3: the first sound of its part from this app (simulated Orba: nothing passed yet): its own question.
      assert.equal(c.title, `Load ${ms.manifest.title} as your ${word}? This is a first.`);
      // The way back is named as HEARD's No button (F-B 6).
      assert.match(bodyText(c), new RegExp(`If you do not hear it, press No\\. Put Orba 2 ${word} back\\.`), 'the stock sound of the part is the way back');
      assert.ok(bodyText(c).includes(E.notTriedLine(ms.manifest.part)), bodyText(c));
      assert.equal(h.A().job.error, null, JSON.stringify(h.A().job.error));
      const sent = t.requests.slice(n0);
      const apps = sent.filter(p => p[0] === FILE_SET && p[1] === 0x03).map(p => (p[2] << 8) | p[3]);
      assert.deepEqual(apps, [word === 'Lead' ? 0x0029 : 0x0028, 0x0022], `${word}: the part's assign, then the select`);
      assert.equal(sent.filter(assign).length, 1);
      assert.equal(sent.filter(ASSIGN).length, 0, `${word}: never the Bass assign`);
      assert.deepEqual(h.dev.soundLoaded.at(-1), { part: ms.manifest.part, presetName: `${ms.id}.artipreset` }, `${word}: journalled as its part`);
      assert.deepEqual({ ...h.A().lastLoad, at: 0 }, { id: ms.id, title: ms.manifest.title, part: ms.manifest.part, first: true, heard: null, bassBefore: `Orba 2 ${word}`, backKind: 'library',
        backRef: OWN_PARTS[ms.manifest.part].stockFile, decision: null, at: 0 });
      assert.ok(h.statuses.includes(`${ms.manifest.title} is your ${word} sound now. Play the ${word} pads, then say if you hear ${ms.manifest.title}.`), h.statuses.slice(-3).join(' | '));
      // The Orba's own name for the part (the device's poll) makes the row its part's sound; the Bass name stays.
      // Until it comes, the part's name from before the load is not taken as a new one (the load stays undecided).
      assert.equal(h.A().lastLoad.decision, null);
      setPartName(h.store, ms.manifest.part, ms.manifest.title);
      await settle();
      assert.deepEqual([h.row(ms.id).stateKey, h.row(ms.id).state], ['bass', `Your ${word} sound now`]);
      assert.equal(h.store.get().device.state.bassName, 'Epic');
      assert.equal(h.A().lastLoad.decision, null);
      // The close question's record names the part (main's cleaner keeps it for Lead and Chord only). HEARD is on screen
      // (the first of its part, not answered yet): it asks for the answer (F5).
      assert.deepEqual(h.pending.at(-1), { id: ms.id, title: ms.manifest.title, before: `Orba 2 ${word}`, way: 'heard', part: ms.manifest.part, first: true });
    }
    assert.equal(h.dev.bassLoaded.length, 0, 'no Bass load was journalled');
    // The listing: each row in its own part's folder (soundtransfer listOnOrba), both found whole.
    assert.equal(await h.run('addsound.listOrba'), true);
    for (const ms of [PL, PC]) assert.equal(h.A().lastList.rows.find(r => r.id === ms.id)?.result, 'all', ms.manifest.part);
  } finally { h.done(); }
});

test('Lead and Chord (R1), engine: the first-of-size key per part, put back by the Lead library, the stock Chord for a Chord that did not work, names taken per part', async () => {
  const box = { calls: [] }, loads = [];
  // R3: the first Lead and Chord sounds from this app have passed on this Orba (settings.partFirstLoads), so these
  // loads use the plain words (the first-time step is tested on its own below).
  const passed = { passedAt: '2026-12-01T10:30:00.000Z', title: 'Earlier', presetName: `Earlier_${'e'.repeat(32)}.artipreset` };
  const h = await unlocked(box, { bass: 'Old', transfer: partLadder(box), actionsExtra: partLoadFake(loads), settings: { partFirstLoads: { lead: passed, chord: passed } },
    sounds: [savedSound(ON), OLD, partRow(PL, ON), partRow(PC, { ...ON, failedAt: '2026-12-01T11:00:00.000Z', failedWhy: 'notHeard' })] });
  try {
    setPartName(h.store, 'lead', 'Orba 2 Lead');
    setPartName(h.store, 'chord', 'Mock3');
    await settle();
    // A Chord that did not work and is the Chord now: its own state, and the stock Chord is its way back.
    assert.deepEqual([h.row(PC.id).stateKey, h.row(PC.id).state, h.row(PC.id).failedWhy], ['failedbass', 'Your Chord sound now, but it did not work', 'notHeard']);
    // Names in use per part: the Orba's Lead and the Lead library for a Lead, never for a Bass; My sounds titles for every part.
    assert.equal(h.api.takenBy('Orba2Lead', 'lead')?.name, 'Orba 2 Lead');
    assert.equal(h.api.takenBy('Orba2Lead', 'bass'), null);
    const libLead = STOCK.presets.lead.find(p => p.name !== 'Orba 2 Lead' && !STOCK.presets.bass.some(b => E.norm(b.name) === E.norm(p.name))).name;
    assert.equal(h.api.takenBy(libLead, 'lead')?.name, libLead);
    assert.equal(h.api.takenBy(libLead, 'bass'), null);
    assert.equal(h.api.takenBy('Old', 'lead')?.name, 'Old', 'My sounds titles are taken for every part');
    // A 9-file Bass load first: its count is the plain "9".
    await h.run('addsound.select', { id: ID });
    assert.equal(await h.run('addsound.load'), true);
    assert.ok(bodyText(h.confirms.at(-1)).includes('No sound with 9 sound files has been loaded on this Orba yet.'));
    await h.run('addsound.putBack');
    await settle();
    assert.deepEqual(Object.keys(h.store.get().settings.loadedCountsBy[SEEN_VERSION]), ['9']);
    // The Lead with 9 sound files is still the first of its size and part.
    await h.run('addsound.select', { id: PL.id });
    assert.equal(await h.run('addsound.load', { id: PL.id }), true);
    const c = h.confirms.at(-1);
    assert.deepEqual([c.title, c.confirmLabel], ['Use Mock2 as your Lead sound?', 'Use it as my Lead']);
    assert.ok(bodyText(c).includes('No Lead sound with 9 sound files has been loaded on this Orba yet.'), bodyText(c));
    assert.deepEqual(box.calls.at(-1), ['load', `${PL.id}.artipreset`, 'lead']);
    assert.deepEqual(Object.keys(h.store.get().settings.loadedCountsBy[SEEN_VERSION]).sort(), ['9', 'lead:9']);
    assert.deepEqual({ ...h.A().lastLoad, at: 0 }, { id: PL.id, title: 'Mock2', part: 'lead', bassBefore: 'Orba 2 Lead', backKind: 'library', backRef: OWN_PARTS.lead.stockFile, decision: null, at: 0 });
    assert.equal(h.row(PL.id).stateKey, 'bass');
    assert.equal(h.store.get().device.state.bassName, 'Old', 'the Bass did not change');
    assert.deepEqual(h.pending.at(-1), { id: PL.id, title: 'Mock2', before: 'Orba 2 Lead', way: 'putBack', part: 'lead' });
    // A Bass name the same as the Lead's title neither ends the Lead's decision nor makes the Lead row "Your Bass".
    setPartName(h.store, 'bass', 'Mock2');
    await settle();
    assert.equal(h.A().lastLoad.decision, null);
    assert.deepEqual([h.row(PL.id).stateKey, h.row(PL.id).state], ['bass', 'Your Lead sound now']);
    setPartName(h.store, 'bass', 'Old');
    await settle();
    assert.equal(h.A().lastLoad.decision, null);
    assert.equal(h.api.whyNot('addsound.putBack'), null);
    // Put back: the Lead library's sound, loaded as the Lead.
    const n = loads.length;
    assert.equal(await h.run('addsound.putBack'), true);
    assert.deepEqual(h.confirms.at(-1).title, 'Put Orba 2 Lead back as your Lead sound?');
    assert.deepEqual(loads.slice(n), [{ part: 'lead', fileName: OWN_PARTS.lead.stockFile }]);
    await settle(20);
    assert.equal(h.A().lastLoad.decision, 'putBack');
    assert.equal(h.row(PL.id).stateKey, 'onorba');
    // The stock Chord now (nothing undecided, the Chord that did not work is the Chord): StringSection, as the Chord.
    assert.equal(h.api.whyNot('addsound.stockNow'), null);
    const k = loads.length;
    assert.equal(await h.run('addsound.stockNow'), true);
    const sc = h.confirms.at(-1);
    assert.deepEqual([sc.title, bodyText(sc), sc.confirmLabel], ['Use the stock Chord now?', 'This loads Orba 2 Chord, a sound that came with your Orba, in place of Mock3.', 'Use the stock Chord']);
    assert.deepEqual(loads.slice(k), [{ part: 'chord', fileName: OWN_PARTS.chord.stockFile }]);
    await settle(20);
    assert.equal(h.store.get().device.state.chordName, 'Orba 2 Chord');
    assert.equal(h.row(PC.id).stateKey, 'failed');
    assert.equal(h.api.whyNot('addsound.stockNow'), 'There is no new sound to replace.');
    assert.equal(h.dev.soundLoaded.filter(x => x.part === 'lead').length, 1);
  } finally { h.done(); }
});

// ---- R3 (DESIGN D): the first Lead or Chord sound from this app on an Orba ------------------------------------------
test('R3 pure: PART_TRIED is pinned (R15 and R16b passed on one real Orba 2, firmware 1.1.17); the first-time words; the cleaner; the HEARD question', () => {
  // ADDENDUM: only what really ran may be claimed. R15 (Lead) and R16a/R16b (Chord) passed on 2026-12-15, with the user
  // at the Orba (spec §4), so both parts name that firmware; nothing else may.
  assert.deepEqual({ ...E.PART_TRIED }, { lead: 'firmware 1.1.17', chord: 'firmware 1.1.17' });
  assert.ok(Object.isFrozen(E.PART_TRIED));
  assert.equal(E.notTriedLine('lead'), 'A Lead sound made by this app has loaded and played on one real Orba 2 (firmware 1.1.17), but not on yours yet.');
  assert.equal(E.notTriedLine('chord'), 'A Chord sound made by this app has loaded and played on one real Orba 2 (firmware 1.1.17), but not on yours yet.');
  assert.deepEqual([...E.FIRST_WHYS], ['mismatch', 'noAnswer', 'error', 'notHeard', 'gone']);
  assert.deepEqual(E.FIRST_WHYS.map(w => E.firstFailedLine('Wob', w, 'lead')), [
    'Last time Wob did not work as your Lead: the Orba named another Lead sound after the load.',
    'Last time Wob did not work as your Lead: the Orba did not answer the load.',
    'Last time Wob did not work as your Lead: the Orba answered the load with an error.',
    'Last time Wob did not work as your Lead: you did not hear it.',
    'Last time Wob did not work as your Lead: the Orba went away while you tried it.']);
  assert.equal(E.firstFailedLine('Wob', 'mismatch', 'chord'), 'Last time Wob did not work as your Chord: the Orba named another Chord sound after the load.');
  assert.equal(E.firstWayText('lead'), 'The app cannot see the stock Orba 2 Lead on your Orba, so it could not put a Lead back. Press List what is on my Orba…');
  assert.equal(E.firstWayText('chord'), 'The app cannot see the stock Orba 2 Chord on your Orba, so it could not put a Chord back. Press List what is on my Orba…');
  // The send only sends (DESIGN D2.1), shaped like resumeWording.
  const plan = { wavs: Array.from({ length: 6 }, () => ({})), totalBytes: 100e3 };
  const so = E.sendOnlyWording('Wob', plan, { part: 'lead' });
  assert.deepEqual([so.title, so.confirmLabel], ['Put Wob on your Orba?', 'Send it']);
  assert.match(so.lines[0], /^This sends 6 sound files and its settings file \(.+\) to the Orba and reads every file back to check it \(at most about 1 minute\)\.$/);
  assert.deepEqual(so.lines.slice(1), ['Nothing is loaded yet. The first Lead sound from this app is loaded in its own step, with its own warning.', 'Keep the Orba plugged in and the app open until it finishes.']);
  assert.equal(E.sendOnlyWording('Wob', plan, { part: 'chord' }).lines[1], 'Nothing is loaded yet. The first Chord sound from this app is loaded in its own step, with its own warning.');
  // The load's own question (D5).
  // Its last line names what the user will press on HEARD (its No button): "No. Put Orba 2 Lead back…" with a way back
  // by name, "No. Use the stock Lead now…" with only the stock sound (and then it says the app cannot put it back by name).
  const lw = E.firstLoadWording({ title: 'Wob', part: 'lead' }, { backText: 'To go back, press Put Orba 2 Lead back.', backKind: 'library', before: 'Orba 2 Lead' });
  assert.deepEqual(lw, { title: 'Load Wob as your Lead? This is a first.', confirmLabel: 'Load it as my Lead', lines: [
    'A Lead sound made by this app has loaded and played on one real Orba 2 (firmware 1.1.17), but not on yours yet.',
    'It can make the Orba crash. If it then keeps restarting, no fix is known, and the backup on this PC cannot repair it.',
    'First every file on the Orba is checked against the copy on this PC. Do not unplug the Orba or switch it off while it loads.',
    'After it loads, play the Lead pads, also two at once, and say if you hear Wob.',
    'If you do not hear it, press No. Put Orba 2 Lead back.'] });
  assert.equal(E.firstLoadWording({ title: 'Wob', part: 'lead' }, { backKind: 'mine', before: 'Zap' }).lines.at(-1), 'If you do not hear it, press No. Put Zap back.');
  const ls = E.firstLoadWording({ title: 'Wob', part: 'lead' }, { backText: 'To go back, pick any Lead sound on the Sounds screen.', backKind: 'stock', before: 'Saw' });
  assert.equal(ls.lines.at(-1), 'The app cannot put Saw back by name. If you do not hear it, press No. Use the stock Lead now. It loads Orba 2 Lead.');
  assert.equal(ls.lines.filter(l => /To go back|one press/.test(l)).length, 0, 'no promise of a put back by name');
  // No way back (the load is refused then): goBackFor's own line, as before.
  assert.equal(E.firstLoadWording({ title: 'Wob', part: 'lead' }, { backText: 'To go back, pick any Lead sound on the Sounds screen.' }).lines.at(-1), 'To go back, pick any Lead sound on the Sounds screen.');
  const cw = E.firstLoadWording({ title: 'Wob', part: 'chord' }, { backText: 'B.', backKind: 'stock', before: 'Pads' });
  assert.deepEqual([cw.title, cw.confirmLabel, cw.lines.at(-2), cw.lines.at(-1)], ['Load Wob as your Chord? This is a first.', 'Load it as my Chord', 'After it loads, play the Chord pads and say if you hear chords of Wob.',
    'The app cannot put Pads back by name. If you do not hear it, press No. Use the stock Chord now. It loads Orba 2 Chord.']);
  // Only notTriedLine (from PART_TRIED) may name a real Orba; no other line of these screens does.
  const triedLines = new Set(['lead', 'chord'].map(E.notTriedLine));
  for (const t of [...lw.lines, ...ls.lines, ...cw.lines, ...so.lines, lw.title]) {
    assert.doesNotMatch(t, /octave|higher|R1[356]|test tone|first-time|\bspec\b/i, t);
    if (!triedLines.has(t)) assert.doesNotMatch(t, /real Orba/i, t);
  }
  assert.ok([lw, ls, cw].every(x => x.lines.filter(l => triedLines.has(l)).length === 1), 'each first-load confirm says it once');
  // sendUsesIt: a first-time part's send only sends.
  const pcLead = { source: 'app', part: 'lead', stateKey: 'pc', title: 'Wob' };
  assert.equal(E.sendUsesIt(pcLead), true);
  assert.equal(E.sendUsesIt(pcLead, { first: true }), false);
  // settings.partFirstLoads: Lead and Chord only; dates that parse; a why only with a failure; a record only with a date.
  const P = `Wob_${'c'.repeat(32)}.artipreset`, at = '2026-12-14T10:00:00.000Z';
  assert.deepEqual(E.cleanPartFirstLoads({
    bass: { passedAt: at }, drum: { passedAt: at },
    lead: { passedAt: at, failedAt: 'no date', failedWhy: 'gone', title: 'W'.repeat(80), presetName: P },
    chord: { failedAt: at, failedWhy: 'odd', presetName: 'nope.artipreset' },
  }), { lead: { passedAt: at, failedAt: null, failedWhy: null, title: 'W'.repeat(60), presetName: P }, chord: { passedAt: null, failedAt: at, failedWhy: 'error', title: null, presetName: null } });
  for (const v of [null, 'x', [], { lead: {} }, { lead: { title: 'Wob' } }, { chord: [] }]) assert.deepEqual(E.cleanPartFirstLoads(v), {}, JSON.stringify(v));
  // HEARD is asked only for a first load the Orba names, not answered yet, whose row is not marked as not working.
  const ll = { id: 'x', title: 'Wob', part: 'lead', first: true, heard: null, decision: null };
  const st = (o = {}, rows = []) => ({ device: { state: { leadName: 'Wob' } }, addSound: { lastLoad: { ...ll, ...o }, mySounds: rows } });
  assert.equal(E.heardPending(st()), true);
  assert.equal(E.heardPending(st({ heard: 'yes' })), false);
  assert.equal(E.heardPending(st({ heard: 'gone' })), false);
  assert.equal(E.heardPending(st({ first: undefined })), false);
  assert.equal(E.heardPending(st({ decision: 'kept' })), false);
  assert.equal(E.heardPending(st({}, [{ id: 'x', stateKey: 'failedbass' }])), false);
  assert.equal(E.heardPending({ ...st(), device: { state: { leadName: 'Other' } } }), false);
  const dec = { ui: { view: 'sounds', soundsMode: 'mine' }, ...st({ bassBefore: 'Orba 2 Lead', backKind: 'library' }), addSound: { ...st({ bassBefore: 'Orba 2 Lead', backKind: 'library' }).addSound, draft: {}, job: {} } };
  assert.equal(E.describeState(dec), 'My sounds. Wob is your Lead now. Next: press Yes, I hear it, or No. Do you hear Wob?');
});

/** A transfer like the real one for every part: the send passes, a load makes the sound its part's sound. */
const firstLadder = (box, over = {}) => ladderTransfer(box, {
  loadAfterVerify: async (t, sound) => {
    box.calls.push(['load', sound.presetName, sound.part]);
    t.opts.onAssignSent(sound.presetName, sound.part);
    setPartName(box.h.store, sound.part, sound.title);
    return { ok: true, bassBefore: 'x', bassAfter: sound.title, nameMatches: true, assignSent: true, mode: 'control' };
  },
  ...over,
});
/** The env the view gives the screens, with the engine's first-time checks (mysounds.js). */
const firstEnvOf = h => ({ ...liveEnvOf(h), firstFor: p => !!h.api.firstFor(p), firstFailed: p => !!h.api.firstFailed(p), firstFailure: p => h.api.firstFailure(p) || null,
  firstBackKind: p => h.api.firstBackKind(p) || null });
const flowScreen = h => V.screenFor(h.store.get(), { place: 'flow' }, firstEnvOf(h));
const answered = h => h.store.set({ addSound: { ...h.A(), lastLoad: { ...h.A().lastLoad, at: Date.now() - 5000 } } });

test('R3 engine (a real Orba): a first Lead sound is only sent; FIRST loads it after its own question; Yes stores the pass, so the next Lead load is plain', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { transfer: firstLadder(box), actionsExtra: partLoadFake(loads), sounds: [partRow(PL, ON)] });
  try {
    setPartName(h.store, 'lead', 'Orba 2 Lead');
    await settle();
    assert.equal(h.api.firstFor('lead'), true);
    assert.equal(h.api.firstFor('chord'), true);
    assert.equal(h.api.firstFor('bass'), false, 'a Bass has no first-time step');
    const wav = sawWav(440, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    assert.equal(await h.run('addsound.partPick', { part: 'lead' }), true);
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    assert.deepEqual([h.confirms.at(-1).title, h.confirms.at(-1).confirmLabel], ['Put Wob on your Orba?', 'Send it']);
    assert.deepEqual(box.calls.map(c => c[0]), ['install'], 'the send loads nothing');
    assert.equal(h.A().lastLoad, null);
    const row = h.A().mySounds.find(r => r.title === 'Wob');
    assert.deepEqual([row.part, row.stateKey], ['lead', 'onorba']);
    assert.equal(flowScreen(h).key, 'first');
    assert.equal(h.api.whyNot('addsound.load', { id: row.id }), null, 'the stock Lead is a way back by name');
    assert.equal(h.api.firstBackKind('lead'), 'library');
    assert.equal(flowScreen(h).result, 'Your Lead now: Orba 2 Lead. After the load, one press puts it back.');
    // FIRST's confirm, then the load; the pending record says it is the first of its part.
    assert.equal(await h.run('addsound.load', { id: row.id }), true);
    const c = h.confirms.at(-1);
    assert.deepEqual([c.title, c.confirmLabel, c.cancelLabel], ['Load Wob as your Lead? This is a first.', 'Load it as my Lead', 'Not now']);
    assert.ok(bodyText(c).includes('If you do not hear it, press No. Put Orba 2 Lead back.'), bodyText(c));
    assert.ok(!bodyText(c).includes('To go back, press'), 'the confirm names the button HEARD will show');
    assert.ok(bodyText(c).includes('After it loads, play the Lead pads, also two at once, and say if you hear Wob.'));
    assert.deepEqual(box.calls.at(-1), ['load', `${row.id}.artipreset`, 'lead']);
    assert.deepEqual([h.A().lastLoad.first, h.A().lastLoad.heard], [true, null]);
    assert.equal(h.pending.at(-1).first, true);
    // F5: while HEARD is on screen the close question asks for the answer.
    assert.equal(h.pending.at(-1).way, 'heard');
    assert.ok(h.statuses.includes('Wob is your Lead sound now. Play the Lead pads, then say if you hear Wob.'), h.statuses.slice(-3).join(' | '));
    assert.equal(flowScreen(h).key, 'heard-wait');
    // Yes waits a moment, as Keep does; Keep waits for the answer.
    assert.equal(h.api.whyNot('addsound.keep'), 'First say if you hear Wob.');
    assert.equal(h.api.whyNot('addsound.heardYes'), E.HEARD_WAIT_TEXT);
    await h.run('addsound.heardYes');
    assert.equal(h.statusLog.at(-1).t, E.HEARD_WAIT_TEXT);
    assert.equal(h.A().lastLoad.heard, null);
    answered(h);
    assert.equal(flowScreen(h).key, 'heard');
    assert.equal(await h.run('addsound.heardYes'), true);
    assert.equal(h.A().lastLoad.heard, 'yes');
    assert.equal(h.pending.at(-1).way, 'putBack', 'after the answer: the way back on screen (DECIDE)');
    // A real Orba: the pass is stored (settings.partFirstLoads), with the sound it was.
    const rec = h.store.get().settings.partFirstLoads.lead;
    assert.match(rec.passedAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual([rec.title, rec.presetName, rec.failedAt], ['Wob', `${row.id}.artipreset`, null]);
    assert.equal(h.store.get().settings.partFirstLoads.chord, undefined, 'the Chord still has its first time');
    assert.equal(h.api.firstFor('lead'), false);
    assert.equal(flowScreen(h).id, 'decide');
    assert.equal(h.api.whyNot('addsound.keep'), null);
    assert.equal(await h.run('addsound.keep'), true);
    assert.equal(h.A().lastLoad.decision, 'kept');
    // The next Lead sound loads with the plain words.
    await h.run('addsound.select', { id: PL.id });
    assert.equal(await h.run('addsound.load', { id: PL.id }), true);
    assert.equal(h.confirms.at(-1).title, 'Use Mock2 as your Lead sound?');
    assert.equal(h.A().lastLoad.first, undefined);
    assert.equal(h.pending.at(-1).first, undefined);
  } finally { h.done(); }
});

test('R3 engine: No marks the row and the Lead, then puts the old Lead back after its own question; without a way back FIRST keeps Main with the reason', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { transfer: firstLadder(box), actionsExtra: partLoadFake(loads), sounds: [partRow(PL, ON), partRow(PC, ON)] });
  try {
    setPartName(h.store, 'lead', 'Orba 2 Lead');
    setPartName(h.store, 'chord', 'Mystery');
    await settle();
    // The Chord now is a sound this app does not know, and there is no listing with the stock Chord: no way back.
    // FIRST keeps Main in its place with the reason (never greyed); My sounds' Use does too.
    const wav = sawWav(440, 0.5);
    await withDecoder(() => h.run('addsound.drop', { name: 'Wob.wav', size: wav.length, bytes: wav }));
    assert.equal(await h.run('addsound.partPick', { part: 'chord' }), true);
    assert.equal(await h.run('addsound.send'), true);
    await settle();
    const wob = h.A().mySounds.find(r => r.title === 'Wob');
    assert.equal(h.api.whyNot('addsound.load', { id: wob.id }), E.firstWayText('chord'));
    const f = flowScreen(h);
    assert.deepEqual([f.key, f.spots.main.id, f.spots.main.label, f.spots.main.why], ['first', 'addsound.load', 'Load Wob as my Chord…', E.firstWayText('chord')]);
    assert.equal(f.result, E.firstWayText('chord'));
    assert.equal(h.api.whyNot('addsound.load', { id: PC.id }), E.firstWayText('chord'));
    const n = h.confirms.length;
    await h.run('addsound.load', { id: PC.id });
    assert.equal(h.confirms.length, n, 'refused before any question');
    assert.equal(box.calls.filter(x => x[0] === 'load').length, 0);
    // A listing that shows the stock Chord on the Orba is a way back ("Use the stock Chord now").
    h.store.set({ settings: { ...h.store.get().settings, orbaFiles: { version: SEEN_VERSION, at: '2026-12-14T10:00:00.000Z', parts: { drum: [], bass: [], lead: [], chord: [OWN_PARTS.chord.stockFile] } } } });
    await settle();
    assert.equal(h.api.whyNot('addsound.load', { id: PC.id }), null);
    // F2: only the stock Chord is a way back: FIRST says so, never that one press puts Mystery back.
    assert.equal(h.api.firstBackKind('chord'), 'stock');
    assert.equal(flowScreen(h).result, 'Your Chord now: Mystery. The app cannot put it back by name. After the load, one press loads the stock Orba 2 Chord.');
    // The Lead: loaded, then No.
    await h.run('addsound.select', { id: PL.id });
    assert.equal(await h.run('addsound.load', { id: PL.id }), true);
    assert.equal(flowScreen(h).key, 'heard-wait');
    const hw = flowScreen(h);
    assert.deepEqual([hw.spots.ans0.id, hw.spots.ans0.label], ['addsound.heardNo', 'No. Put Orba 2 Lead back…']);
    assert.equal(h.api.whyNot('addsound.heardNo'), null, 'No needs no wait');
    const k = loads.length;
    assert.equal(await h.run('addsound.heardNo'), true);
    await settle(20);
    assert.equal(h.confirms.at(-1).title, 'Put Orba 2 Lead back as your Lead sound?');
    assert.deepEqual(loads.slice(k), [{ part: 'lead', fileName: OWN_PARTS.lead.stockFile }]);
    assert.equal(h.A().lastLoad.heard, 'no');
    assert.equal(h.A().lastLoad.decision, 'putBack');
    assert.deepEqual([h.row(PL.id).failedWhy, h.row(PL.id).stateKey], ['notHeard', 'failed']);
    const rec = h.store.get().settings.partFirstLoads.lead;
    assert.deepEqual([rec.failedWhy, rec.title, rec.presetName, rec.passedAt], ['notHeard', 'Mock2', `${PL.id}.artipreset`, null]);
    assert.deepEqual(h.api.firstFailure('lead'), { title: 'Mock2', why: 'notHeard' });
    assert.equal(h.api.firstFor('lead'), true, 'the first-time step stays on (no hard lock)');
  } finally { h.done(); }
});

test('F2 and the confirm (F-B 6): with only the stock Chord as the way back, the confirm says so and names the No that HEARD shows', async () => {
  const box = { calls: [] }, loads = [];
  const h = await unlocked(box, { transfer: firstLadder(box), actionsExtra: partLoadFake(loads), sounds: [partRow(PC, ON)] });
  try {
    setPartName(h.store, 'chord', 'Mystery');
    h.store.set({ settings: { ...h.store.get().settings, orbaFiles: { version: SEEN_VERSION, at: '2026-12-14T10:00:00.000Z', parts: { drum: [], bass: [], lead: [], chord: [OWN_PARTS.chord.stockFile] } } } });
    await settle();
    assert.equal(h.api.firstBackKind('chord'), 'stock');
    await h.run('addsound.select', { id: PC.id });
    assert.equal(await h.run('addsound.load', { id: PC.id }), true);
    const c = h.confirms.at(-1);
    assert.equal(c.title, 'Load Mock3 as your Chord? This is a first.');
    assert.ok(bodyText(c).includes('The app cannot put Mystery back by name. If you do not hear it, press No. Use the stock Chord now. It loads Orba 2 Chord.'), bodyText(c));
    assert.doesNotMatch(bodyText(c), /To go back|one press|pick any Chord sound/);
    const hw = flowScreen(h);
    assert.equal(hw.id, 'heard');
    assert.equal(hw.spots.ans0.label, 'No. Use the stock Chord now…', 'the button the confirm named');
  } finally { h.done(); }
});

test('R3 engine: No with its put back cancelled leaves DECIDE without Keep; the Orba going away while HEARD waits is no pass (simulated Orba: kept in memory)', async () => {
  const box = { calls: [] }, loads = [];
  let yes = true;
  const h = box.h = await engineHarness({ sounds: [partRow(PL, ON), partRow(PC, ON)], transfer: firstLadder(box), actionsExtra: partLoadFake(loads), settings: {}, confirm: () => yes });
  try {
    setPartName(h.store, 'lead', 'Orba 2 Lead');
    setPartName(h.store, 'chord', 'Orba 2 Chord');
    await settle();
    await h.run('addsound.select', { id: PL.id });
    assert.equal(await h.run('addsound.load', { id: PL.id }), true);
    yes = false;
    await h.run('addsound.heardNo');
    await settle(20);
    yes = true;
    assert.equal(h.confirms.at(-1).title, 'Put Orba 2 Lead back as your Lead sound?');
    assert.equal(h.A().lastLoad.heard, 'no');
    assert.equal(h.A().lastLoad.decision, null);
    const d = flowScreen(h);
    assert.equal(d.id, 'decide');
    assert.equal(d.spots.ans1, null, 'Keep is hidden: the row did not work');
    assert.equal(d.spots.ans0.id, 'addsound.putBack');
    assert.equal(h.api.whyNot('addsound.heardNo'), 'There is no new sound to answer about.');
    assert.equal(h.store.get().settings.partFirstLoads, undefined, 'a simulated Orba stores nothing');
    assert.deepEqual(h.api.firstFailure('lead'), { title: 'Mock2', why: 'notHeard' }, 'it is kept for this app run');
    // The Chord: loaded, then the Orba goes away before an answer.
    await h.run('addsound.select', { id: PC.id });
    assert.equal(await h.run('addsound.load', { id: PC.id }), true);
    assert.equal(flowScreen(h).id, 'heard');
    assert.equal(flowScreen(h).text, 'Play a few Chord pads. Each pad should play a chord of Mock3.');
    h.dev.emit('status', 'searching');
    await settle();
    assert.equal(h.A().lastLoad.heard, 'gone');
    assert.deepEqual(h.api.firstFailure('chord'), { title: 'Mock3', why: 'gone' });
    assert.equal(h.api.firstFor('chord'), true);
    assert.equal(flowScreen(h).id, 'decide', 'no question about a load the Orba went away from');
    assert.equal(h.api.whyNot('addsound.heardYes'), 'There is no new sound to answer about.');
    // heard-gone-keep: its row is unclear (a restart never asks again as if it were clean), and Keep is never offered:
    // DECIDE hides it and says why; the way back stays. Also once the Orba is back, still naming Mock3.
    assert.match(h.row(PC.id).unclearAt || '', /^\d{4}-\d\d-\d\dT/);
    assert.equal(h.row(PC.id).failedAt, null, 'unclear, never failed');
    for (const back of [false, true]) {
      if (back) { h.dev.emit('status', 'ready'); await settle(); }
      const g = flowScreen(h);
      assert.equal(g.id, 'decide', `back ${back}`);
      assert.equal(g.spots.ans1, null, `back ${back}: Keep is hidden`);
      assert.equal(g.spots.ans0?.id, 'addsound.putBack', `back ${back}: the way back stays`);
      assert.equal(g.result, 'Your Orba went away while you tried Mock3. It is not known if Mock3 plays, so keeping it is not offered.');
      assert.equal(g.resultCls, 'warn');
      assert.doesNotMatch(`${g.text} ${g.escSay}`, /keep it|keep Mock3/i, g.text);
      assert.equal(h.api.whyNot('addsound.keep'), 'Your Orba went away while you tried Mock3. Put Orba 2 Chord back first.');
      const n = h.confirms.length;
      await h.run('addsound.keep');
      assert.equal(h.confirms.length, n, 'a Keep press is refused before any question');
      assert.equal(h.A().lastLoad.decision, null);
    }
    assert.ok(!h.statuses.some(t => /stays your Chord sound/.test(t)), 'never kept');
  } finally { h.done(); }
});

test('F1: the one spoken reminder while HEARD waits asks its question and never names Keep, which HEARD does not show', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-14T10:00:00.000Z') });
  const box = { calls: [] };
  const h = box.h = await engineHarness({ sounds: [partRow(PL, ON)], transfer: firstLadder(box), settings: {} });
  try {
    setPartName(h.store, 'lead', 'Orba 2 Lead');
    await settle();
    await h.run('addsound.select', { id: PL.id });
    assert.equal(await h.run('addsound.load', { id: PL.id }), true);
    assert.equal(flowScreen(h).id, 'heard');
    t.mock.timers.tick(E.REMIND_MS + 60000);
    await settle();
    const said = h.statusLog.filter(x => x.opts?.speak === 'now').map(x => [x.t, x.level]);
    assert.deepEqual(said, [['Mock2 is still your Lead sound. Do you hear it? Press Yes, I hear it, or No.', 'warn']]);
    assert.equal(h.A().lastLoad.reminded, true, 'once');
    assert.equal(flowScreen(h).id, 'heard', 'the reminder answers nothing');
  } finally { h.done(); }
});

test('R3 engine: Yes on the simulated Orba passes the part for this app run only; a restart asks HEARD again; a mismatch the Orba later names loses its mark but never passes', async () => {
  const box = { calls: [] };
  const h = box.h = await engineHarness({ sounds: [partRow(PL, ON)], transfer: firstLadder(box), settings: {} });
  try {
    setPartName(h.store, 'lead', 'Orba 2 Lead');
    await settle();
    await h.run('addsound.select', { id: PL.id });
    assert.equal(await h.run('addsound.load', { id: PL.id }), true);
    answered(h);
    assert.equal(await h.run('addsound.heardYes'), true);
    assert.equal(h.api.firstFor('lead'), false);
    assert.equal(h.store.get().settings.partFirstLoads, undefined, 'never stored for a simulated Orba');
  } finally { h.done(); }
  // A start with the Lead the app loaded and nobody answered about: HEARD again ("The app was closed before you answered.").
  const LOADED = { ...ON, loadedAt: '2026-12-14T09:00:00.000Z', bassBefore: 'Orba 2 Lead', backRef: OWN_PARTS.lead.stockFile };
  const r = await engineHarness({ sounds: [partRow(PL, LOADED)], flags: {}, settings: {}, actionsExtra: (_a, store) => setPartName(store, 'lead', 'Mock2') });
  try {
    await settle(20);
    assert.deepEqual([r.A().lastLoad?.id, r.A().lastLoad?.first, r.A().lastLoad?.heard, r.A().lastLoad?.restored], [PL.id, true, null, true]);
    const sc = flowScreen(r);
    assert.deepEqual([sc.id, sc.result], ['heard', 'The app was closed before you answered.']);
  } finally { r.done(); }
  // One that did not work, or a part that passed: DECIDE, never the question. One that did not work is still the first
  // load of its part, with no Yes: never kept (unclear-first-skips-heard).
  for (const [o, settings, mark] of [[{ failedAt: '2026-12-14T09:01:00.000Z', failedWhy: 'error' }, {}, [true, 'unclear']],
    [{}, { partFirstLoads: { lead: { passedAt: '2026-12-01T10:00:00.000Z' } } }, [undefined, undefined]]]) {
    const q = await engineHarness({ sounds: [partRow(PL, { ...LOADED, ...o })], flags: {}, settings, actionsExtra: (_a, store) => setPartName(store, 'lead', 'Mock2') });
    try {
      await settle(20);
      assert.deepEqual([q.A().lastLoad?.first, q.A().lastLoad?.heard], mark, JSON.stringify(o));
      assert.equal(flowScreen(q).id, 'decide');
      if (mark[0]) { assert.equal(flowScreen(q).spots.ans1, null, 'Keep is hidden'); assert.equal(q.api.whyNot('addsound.keep'), E.KEEP_FAILED_TEXT); }
      else assert.equal(q.api.whyNot('addsound.keep'), null, 'a part that passed: Keep as before');
    } finally { q.done(); }
  }
  // heard-gone-keep, unclear-first-skips-heard: the part's record names this sound as one that did not pass, at or after
  // its last clean load (the Orba went away while HEARD waited, the load did not end clean): no HEARD again, and Keep
  // stays refused after the restart, also when the row's own mark was lost. A later Yes is never asked for it.
  const REC = (why, at = '2026-12-14T09:05:00.000Z') => ({ partFirstLoads: { lead: { failedAt: at, failedWhy: why, title: 'Mock2', presetName: `${PL.id}.artipreset` } } });
  for (const [o, settings, heard, result] of [
    [{ unclearAt: '2026-12-14T09:05:00.000Z' }, REC('gone'), 'gone', 'Your Orba went away while you tried Mock2. It is not known if Mock2 plays, so keeping it is not offered.'],
    [{}, REC('gone'), 'gone', 'Your Orba went away while you tried Mock2. It is not known if Mock2 plays, so keeping it is not offered.'],
    [{ unclearAt: '2026-12-14T09:00:00.000Z' }, REC('noAnswer', '2026-12-14T09:00:00.000Z'), 'unclear', 'It is not known if Mock2 plays, so keeping it is not offered.'],
  ]) {
    const q = await engineHarness({ sounds: [partRow(PL, { ...LOADED, ...o })], flags: {}, settings, actionsExtra: (_a, store) => setPartName(store, 'lead', 'Mock2') });
    try {
      await settle(20);
      const what = JSON.stringify([o, heard]);
      assert.deepEqual([q.A().lastLoad?.first, q.A().lastLoad?.heard, q.A().lastLoad?.restored], [true, heard, true], what);
      const sc = flowScreen(q);
      assert.deepEqual([sc.id, sc.spots.ans1, sc.result], ['decide', null, result], what);
      assert.match(q.api.whyNot('addsound.keep'), heard === 'gone' ? /^Your Orba went away while you tried Mock2\. Put Orba 2 Lead back first\.$/ : /^It is not known if Mock2 plays/, what);
      assert.equal(q.api.whyNot('addsound.heardYes'), 'There is no new sound to answer about.', what);
      assert.equal(q.pending.at(-1)?.way, 'putBack', `${what}: the close question names the way back, not the question`);
    } finally { q.done(); }
  }
  // A failure of this sound older than its last clean load (a later Try again loaded it clean): HEARD again.
  const later = await engineHarness({ sounds: [partRow(PL, LOADED)], flags: {}, settings: REC('noAnswer', '2026-12-14T08:00:00.000Z'), actionsExtra: (_a, store) => setPartName(store, 'lead', 'Mock2') });
  try {
    await settle(20);
    assert.deepEqual([later.A().lastLoad?.first, later.A().lastLoad?.heard], [true, null]);
    assert.equal(flowScreen(later).id, 'heard');
    assert.equal(later.pending.at(-1)?.way, 'heard');
  } finally { later.done(); }
  // A Lead marked 'mismatch' that the Orba now names: the row's mark goes, the part is not passed. A Bass row keeps its mark.
  const MISMATCH = { failedAt: '2026-12-14T09:02:00.000Z', failedWhy: 'mismatch' };
  const m = await engineHarness({ sounds: [partRow(PL, { ...ON, ...MISMATCH }), savedSound({ ...ON, ...MISMATCH })], flags: {}, settings: {} });
  try {
    setPartName(m.store, 'lead', 'Orba 2 Lead');
    await settle();
    assert.equal(m.row(PL.id).stateKey, 'failed');
    setPartName(m.store, 'lead', 'Mock2');
    setPartName(m.store, 'bass', 'Bass1');
    await settle(20);
    assert.deepEqual([m.row(PL.id).failedAt, m.row(PL.id).failedWhy, m.row(PL.id).stateKey], [null, null, 'bass']);
    assert.equal(m.row(ID).failedWhy, 'mismatch', 'Bass behaves as before');
    assert.equal(m.store.get().settings.partFirstLoads, undefined, 'never a pass');
    assert.equal(m.api.firstFor('lead'), true);
  } finally { m.done(); }
});

test('R3 engine: Send {t} to my Orba… on a Lead sound on this PC only sends it only while the Lead has its first time; after a pass it goes on to the load', async () => {
  for (const passed of [false, true]) {
    const box = { calls: [] };
    const settings = passed ? { partFirstLoads: { lead: { passedAt: '2026-12-01T10:00:00.000Z' } } } : {};
    const h = await unlocked(box, { transfer: firstLadder(box), settings, sounds: [partRow(PL, { installedAt: null, lastResult: null })] });
    try {
      setPartName(h.store, 'lead', 'Orba 2 Lead');
      await settle();
      await h.run('addsound.select', { id: PL.id });
      assert.equal(h.row(PL.id).stateKey, 'pc');
      assert.equal(await h.run('addsound.resume', { id: PL.id }), true);
      await settle();
      const c = h.confirms.at(-1);
      if (!passed) {
        assert.deepEqual([c.title, c.confirmLabel], ['Put Mock2 on your Orba?', 'Send it']);
        assert.deepEqual(box.calls.map(x => x[0]), ['install'], 'sent only');
        assert.equal(h.A().lastLoad, null);
        assert.equal(h.row(PL.id).stateKey, 'onorba');
      } else {
        assert.equal(c.title, 'Put Mock2 on your Orba and use it as your Lead?');
        assert.deepEqual(box.calls.map(x => x[0]), ['install', 'load'], 'sent, then loaded (one question)');
        assert.equal(h.A().lastLoad.first, undefined);
      }
    } finally { h.done(); }
  }
});

test('Lead and Chord engine: List what is left of {t}… sends the row\'s own part (a Lead row is listed as lead, never as Bass; a row with no part is bass)', async () => {
  const REMOVING = { ...RM_ON, lastResult: 'removing 2026-12-06T10:00:00.000Z', removeStartedAt: '2026-12-06T10:00:00.000Z' };
  for (const [row, part] of [[partRow(PL, REMOVING), 'lead'], [partRow(PC, REMOVING), 'chord'], [savedSound(REMOVING), 'bass']]) {
    const box = {};
    const h = await rmReal(box, { sounds: [row] });
    try {
      assert.equal(h.api.whyNot('addsound.listSound'), null, part);
      assert.equal(await h.run('addsound.listSound'), true, part);
      await settle();
      const calls = box.calls.filter(c => c[0] === 'listSound');
      assert.deepEqual(calls.map(c => c.slice(0, 3)), [['listSound', row.id, part]], part);
      assert.equal(calls[0][3].expectedVersion, SEEN_VERSION, part);
      assert.equal(h.A().lastListSound.id, row.id, part);
    } finally { h.done(); }
  }
});
