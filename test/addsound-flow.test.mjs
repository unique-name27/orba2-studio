// Add sound end to end, the way the engine wires it: a sound built by core/soundbuild.js, the transfer
// from renderer/soundtransfer.js, and the REAL device hold (OrbaDevice.holdForFiles) over the
// simulated Orba. The package tests use a fake hold (soundtransfer) or a bare FileSession (devicehold);
// this checks that the two fit: control comes back after a clean run, a stopped run keeps the device
// read-only until Check the Orba passes, and that check gives control back. Simulated Orba only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { OrbaDevice, TRANSFER_STOPPED, NO_ANSWER_AFTER_TRANSFER, NEW_SOUND_NO_UNDO } from '../src/core/device.js';
import { MockTransport, MOCK_CONTENT_VERSION, applyMockFault } from '../src/core/mock.js';
import { SET, joinPath } from '../src/core/files.js';
import { analyzeSource, buildBassSound } from '../src/core/soundbuild.js';
import { createSoundTransfer, CHECK_WAIT_MS, UNPLUG_FIRST, HOLD_REASONS } from '../src/renderer/soundtransfer.js';
import { wavBytesToFloat } from '../src/core/soundbuild.js';
import { sawWav } from '../src/core/starters.js';
import { createStore } from '../src/renderer/store.js';
import { createActions } from '../src/renderer/actions.js';

const wait = (ms = 0) => new Promise(r => setTimeout(r, ms));
// P1 (B1): every held send, load and check reads the Orba's content version first; this is the one the
// app knows (the simulated Orba's).
const V = { expectedVersion: MOCK_CONTENT_VERSION };
const isCmd = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;

/** A 2 s decaying sawtooth at 55 Hz, mono 48 kHz (as the screenshot hook makes it). */
function saw(hz = 55, seconds = 2, rate = 48000) {
  const n = Math.round(seconds * rate), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (2 * ((i * hz / rate) % 1) - 1) * Math.exp(-1.5 * i / rate) * 0.8;
  return out;
}

const until = async (fn, ms = 3000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting'); await wait(5); }
};

/**
 * wrapRelease(reason, release) -> release: lets a test act just before the device release runs.
 * onAssignSent(presetName, { dev, t }) and saveTranscript(file, { dev, t }) as the engine wires them.
 */
async function setup({ wrapRelease = null, onAssignSent = null, saveTranscript = null, files = {} } = {}) {
  const t = new MockTransport({ files: { latencyMs: 0, ...files } });
  const dev = new OrbaDevice(t);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await wait();
  let offset = 0, state = null;
  const host = {
    connectCheck: async () => null,
    saveTranscript: async file => { await saveTranscript?.(file, { dev, t }); },
    transferState: { get: async () => state, set: async o => { state = o; }, clear: async () => { state = null; } },
  };
  const hold = async (r, o) => {
    const h = await dev.holdForFiles(r, o);
    return wrapRelease ? { transport: h.transport, release: wrapRelease(r, h.release) } : h;
  };
  const tr = createSoundTransfer({ hold, host, sessionOptions: { timeoutMs: 200 }, sleep: async () => {}, recoveryWaitMs: 0, now: () => Date.now() + offset,
    onAssignSent: onAssignSent ? p => onAssignSent(p, { dev, t }) : undefined });
  await tr.init();
  const an = analyzeSource(saw());
  assert.deepEqual(an.problems, []);
  const built = buildBassSound(an, { name: 'Flow1' });
  const sound = { part: 'bass', presetName: built.presetName, presetBytes: built.presetBytes, samples: built.samples, title: built.title };
  const plan = tr.planSound(sound);
  // Each confirmation gets its own time (a used one is refused), never ahead of the transfer's clock.
  const at = () => { offset += 1; return Date.now() + offset; };
  // P4b1: the remove confirmations name the remove plan's settings file (and the file count for a remove).
  const rmPlan = () => tr.planRemove(sound).plan;
  const consent = kind => kind === 'install' ? { kind, presetName: plan.preset.name, totalBytes: plan.totalBytes, at: at() }
    : kind === 'load' ? { kind, presetName: plan.preset.name, at: at() }
      : kind === 'remove' ? { kind, presetName: rmPlan().preset.name, fileCount: rmPlan().wavs.length + 1, at: at() }
        : kind === 'removeCheck' ? { kind, presetName: rmPlan().preset.name, at: at() } : { kind, at: at() };
  return { t, dev, tr, sound, plan, consent, marker: () => state, advance: ms => { offset += ms; }, stop: () => { dev._stopPolling?.(); } };
}

test('flow: install then load through the real device hold; control and polling come back after each run', async () => {
  const x = await setup();
  try {
    const res = await x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') });
    assert.equal(res.ok, true);
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    assert.ok(x.dev._pollTimer, 'polling runs again');
    assert.equal(x.tr.stopped, null);
    assert.equal(x.marker(), null, 'the marker is cleared after a clean run');

    const bassBefore = x.dev.state.bassName;
    const ld = await x.tr.loadAfterVerify(x.sound, { ...V, consent: x.consent('load') });
    assert.equal(ld.nameMatches, true);
    assert.equal(ld.bassBefore, bassBefore);
    assert.equal(ld.bassAfter, 'Flow1');
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    // The engine journals the load; U then refuses it (no earlier app-loaded sound to go back to).
    x.dev.noteBassLoaded({ presetName: x.plan.preset.name });
    await assert.rejects(x.dev.undo(), e => e.message === NEW_SOUND_NO_UNDO);
  } finally { x.stop(); }
});

test('flow: a stopped send keeps the device read-only and latched; Check the Orba (after 10 s) gives control back', async () => {
  const x = await setup();
  try {
    let n = 0;
    x.t.fault(p => isCmd(p, SET, 0x09, 0x0008) && ++n === 2, { mode: 'reply', reply: [0x01, 0x00, 0x12] });   // the pool mkdir: FileExists
    await assert.rejects(x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') }), /FileExists/);
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'observe');
    assert.equal(x.dev.modeReason, TRANSFER_STOPPED);
    assert.match(x.tr.stopped, /^Sending Flow1 stopped early: /);
    assert.notEqual(x.marker(), null);
    // Later runs are refused by the latch before the device is asked.
    await assert.rejects(x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install'), resume: true }), /Press Check the Orba first/);
    // Too early, then after the wait.
    await assert.rejects(x.tr.healthCheck({ consent: x.consent('check') }), /wait \d+ more second/);
    x.advance(CHECK_WAIT_MS);
    const ok = await x.tr.healthCheck({ consent: x.consent('check') });
    assert.equal(ok.ok, true);
    assert.equal(x.tr.stopped, null);
    assert.equal(x.marker(), null);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    // And the resume now finishes the sound (what was verified stays, the rest is sent).
    const res = await x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install'), resume: true });
    assert.equal(res.ok, true);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
  } finally { x.stop(); }
});

// device-safety-1: the F1 case where the Orba crashes on the new preset right after naming it.
test('flow: the Orba names the new sound, then does not answer the reads after it: not a success; read-only until Check the Orba, even after a replug', async () => {
  let dead = false, kill = false;
  const x = await setup({ wrapRelease: (reason, release) => opts => { if (kill && reason === HOLD_REASONS.load) dead = true; return release(opts); } });
  const real = x.t.request.bind(x.t);
  x.t.request = (p, o) => (dead && p[0] === 0x02 ? Promise.reject(new Error('timeout for 02 01 00 03')) : real(p, o));
  try {
    assert.equal((await x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') })).ok, true);
    kill = true;
    const err = await x.tr.loadAfterVerify(x.sound, { ...V, consent: x.consent('load') }).then(() => null, e => e);
    assert.ok(err, 'not reported as a success');
    assert.equal(err.details.assignSent, true);
    assert.equal(err.details.nameMatches, true);
    assert.equal(err.details.answeredAfter, false);
    assert.equal(err.details.bassAfter, 'Flow1');
    assert.equal(x.tr.stopped, 'Loading Flow1 stopped early: the Orba did not answer after it.');
    assert.notEqual(x.marker(), null, 'the marker stays');
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'observe');
    assert.equal(x.dev.modeReason, NO_ANSWER_AFTER_TRANSFER);
    // The Orba comes back (a replug that answers): still read-only, the latch still holds.
    kill = false; dead = false;
    x.t.emit('disconnected');
    x.t.emit('connected', x.t.ports);
    await until(() => x.dev.status === 'ready' && x.dev._pollTimer);
    assert.equal(x.dev.mode, 'observe', 'a replug alone does not turn control on');
    assert.equal(x.dev.modeReason, TRANSFER_STOPPED);
    await assert.rejects(x.tr.loadAfterVerify(x.sound, { ...V, consent: x.consent('load') }), /Press Check the Orba first/);
    x.advance(CHECK_WAIT_MS);
    const ok = await x.tr.healthCheck({ consent: x.consent('check') });
    assert.equal(ok.ok, true);
    assert.equal(x.tr.stopped, null);
    assert.equal(x.marker(), null);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
  } finally { x.stop(); }
});

// device-safety-4: the journal knows the new Bass before control (and U) come back.
test('flow: the new Bass is journaled while the port is still held; U right after the load refuses and an older change stays', async () => {
  let heldAtNote = null, modeAtSave = null, undoErr;
  const x = await setup({
    onAssignSent: (p, { dev }) => { heldAtNote = dev.held; dev.noteBassLoaded({ presetName: p }); },
    // The transcript is saved after the release, with control back: a U pressed in that window.
    saveTranscript: async (file, { dev }) => { if (file.startsWith('app-load-')) { modeAtSave = dev.mode; undoErr = await dev.undo().then(() => null, e => e); } },
  });
  try {
    assert.equal((await x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') })).ok, true);
    x.dev._stopPolling();
    const tempo = x.dev.state.tempo === 9500 ? 9600 : 9500;
    assert.equal(await x.dev.set('tempo', tempo), tempo);       // an older change U must not reach
    const ld = await x.tr.loadAfterVerify(x.sound, { ...V, consent: x.consent('load') });
    assert.equal(ld.nameMatches, true);
    assert.equal(heldAtNote, HOLD_REASONS.load, 'journaled while held');
    assert.equal(modeAtSave, 'control');
    assert.equal(undoErr?.message, NEW_SOUND_NO_UNDO);
    assert.equal(x.dev.state.tempo, tempo, 'the older change is not undone in its place');
    assert.equal(x.dev.journal.at(-1).after, x.plan.preset.name);
  } finally { x.stop(); }
});

// device-safety-3 / regressions-2: a replug during a send that then stops with a file maybe open.
test('flow: a replug during a send that stops with a file maybe open: ready again (read-only), but Check the Orba still asks for a replug after the stop', async () => {
  const x = await setup();
  try {
    // The engine's watcher (engines/addsound.js): disconnected after ready, then ready -> noteReconnected.
    let seenReady = x.dev.status === 'ready', gone = false;
    x.dev.on('status', st => {
      if (st === 'searching') { if (seenReady) gone = true; }
      else if (st === 'ready') { seenReady = true; if (gone) { gone = false; x.tr.noteReconnected(); } }
    });
    // The write Close and the recovery Close get no reply; the Orba re-enumerates at the first one.
    let replugged = false;
    x.t.fault(p => {
      if (!isCmd(p, SET, 0x09, 0x0002)) return false;
      if (!replugged) { replugged = true; x.t.emit('disconnected'); x.t.emit('connected', x.t.ports); }
      return true;
    }, { mode: 'drop-reply', times: 2 });
    await assert.rejects(x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') }), /no reply/);
    assert.ok(replugged);
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.status, 'ready', 'not left searching while the Orba is plugged in');
    assert.equal(x.dev.mode, 'observe');
    assert.equal(x.dev.modeReason, TRANSFER_STOPPED);
    assert.match(x.tr.stopped, /a file may still be open/);
    x.advance(CHECK_WAIT_MS);
    await assert.rejects(x.tr.healthCheck({ consent: x.consent('check') }), e => e.message === `refused: ${UNPLUG_FIRST}`,
      'the replug during the hold may have come before the last frames: it does not count');
    x.t.emit('disconnected');
    x.t.emit('connected', x.t.ports);
    await until(() => x.dev.status === 'ready' && x.dev._pollTimer);
    const ok = await x.tr.healthCheck({ consent: x.consent('check') });
    assert.equal(ok.ok, true);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
  } finally { x.stop(); }
});

// B1 through the real hold: a content version this app does not know (none yet, or another one) stops the
// send before any write; nothing latches and control comes back at once.
test('flow (P1): a send with no known version, or another one, stops before any write; control comes back, nothing latches', async () => {
  for (const expectedVersion of [null, '0'.repeat(40)]) {
    const x = await setup();
    try {
      const out = [];
      const real = x.t.request.bind(x.t);
      x.t.request = (p, o) => { out.push([...p.slice(0, 4)]); return real(p, o); };
      const err = await x.tr.installAndVerify(x.sound, { consent: x.consent('install'), expectedVersion }).then(() => null, e => e);
      assert.ok(err, String(expectedVersion));
      assert.equal(err.kind, 'version', err.message);
      assert.match(err.message, /nothing was written or loaded/);
      // No OpenForWrite, mkdir or delete went out (group 9), and no Assign of any part (Drum, Bass, Chord, Lead) or Select (group 3).
      const changing = out.filter(p => p[0] === SET && ((p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])) || (p[1] === 0x03 && [0x0022, 0x0026, 0x0027, 0x0028, 0x0029].includes((p[2] << 8) | p[3]))));
      assert.deepEqual(changing, [], String(expectedVersion));
      assert.equal(x.dev.held, null);
      assert.equal(x.dev.mode, 'control', x.dev.modeReason);
      assert.equal(x.tr.stopped, null, 'a refusal is not a stop');
      assert.equal(x.marker(), null, 'no marker: nothing was started');
      // The same sound then goes on with the version this app knows.
      assert.equal((await x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') })).ok, true);
    } finally { x.stop(); }
  }
});

// ---- P4b1 (2026-12-06): the remove end to end through the real device hold (P4B-PLAN 1.14 E1-E2) ------------------
const isDelete = p => isCmd(p, SET, 0x09, 0x0003);
// The row as the engine sends it, with its part (listSoundOnOrba refuses a row with no known part).
const rowOf = sound => ({ id: sound.title, part: sound.part, presetName: sound.presetName, presetBytes: sound.presetBytes });
/** Every request after this point, as sent. */
const recordRequests = t => { const out = []; const real = t.request.bind(t); t.request = (p, o) => { out.push([...p]); return real(p, o); }; return out; };

test('P4b1-E1 flow: send Flow1, list, check, remove the settings file first, a replug, remove the rest, list none; every DeleteFile once; control and polling back', async () => {
  const x = await setup({ files: { removeSeeds: true } });
  try {
    assert.equal((await x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') })).ok, true);
    const out = recordRequests(x.t);
    const rp = x.tr.planRemove(x.sound).plan;
    const paths = [joinPath(rp.presetDir, rp.preset.name), ...rp.wavs.map(w => joinPath(rp.poolDir, w.name))];
    const listed = await x.tr.listOnOrba([rowOf(x.sound)], { consent: x.consent('list') });
    assert.equal(listed.rows[0].result, 'all');
    const expectedVersion = listed.version;
    assert.equal(expectedVersion, MOCK_CONTENT_VERSION);
    const chk = await x.tr.checkRemoveOnOrba(x.sound, x.consent('removeCheck'), { expectedVersion });
    assert.equal(chk.outcome, 'checked', chk.key);
    assert.deepEqual(chk.wouldDelete, paths);
    assert.equal(out.filter(isDelete).length, 0, 'the check deletes nothing');
    const first = await x.tr.removeAndVerify(x.sound, x.consent('remove'), { expectedVersion, stopAfterPreset: true });
    assert.equal(first.outcome, 'partly', first.key);
    assert.deepEqual(first.deleted, [paths[0]], 'only the settings file');
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    assert.equal(x.dev.held, null);
    assert.equal(x.tr.stopped, null);
    assert.equal(x.marker(), null, 'the marker is cleared after a clean run');
    x.t.emit('disconnected');
    x.t.emit('connected', x.t.ports);
    await until(() => x.dev.status === 'ready' && x.dev._pollTimer && x.dev.mode === 'control');
    const second = await x.tr.removeAndVerify(x.sound, x.consent('remove'), { expectedVersion });
    assert.equal(second.outcome, 'removed', second.key);
    assert.equal(second.presetGone, 'already');
    assert.deepEqual([...second.deleted].sort(), paths.slice(1).sort());
    const none = await x.tr.listSoundOnOrba(rowOf(x.sound), { consent: x.consent('list'), expectedVersion });
    assert.deepEqual([none.row.result, none.there, none.versionOk], ['none', { preset: false, wavs: [], extra: [] }, true]);
    const dels = out.filter(isDelete);
    assert.equal(dels.length, paths.length, 'one DeleteFile per file');
    assert.deepEqual(x.t.deletes.map(d => joinPath(d.dir, d.name)).sort(), [...paths].sort(), 'every file once, nothing else');
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    assert.ok(x.dev._pollTimer, 'polling runs again');
    assert.equal(x.tr.stopped, null);
  } finally { x.stop(); }
});

test('P4b1-E2 flow: the 3rd DeleteFile gets no reply: stopped, read-only, the marker kept; Check the Orba after 10 s; the listing shows what is left; nothing resent', async () => {
  const x = await setup({ files: { removeSeeds: true } });
  try {
    assert.equal((await x.tr.installAndVerify(x.sound, { ...V, consent: x.consent('install') })).ok, true);
    const rp = x.tr.planRemove(x.sound).plan;
    assert.ok(rp.wavs.length >= 3, 'files left after the stop');
    const out = recordRequests(x.t);
    assert.equal(applyMockFault(x.t, 'delete-noanswer:3'), true);
    const res = await x.tr.removeAndVerify(x.sound, x.consent('remove'), V);
    assert.equal(res.outcome, 'stopped', res.key);
    assert.equal(res.stopped, 'the Orba stopped answering');
    assert.deepEqual([res.mustList, res.deleteSent, res.deleteFrames], [true, true, 3]);
    assert.equal(x.tr.stopped, 'Removing Flow1 stopped early: the Orba stopped answering.');
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'observe');
    assert.equal(x.dev.modeReason, TRANSFER_STOPPED);
    assert.equal(x.marker()?.kind, 'remove', 'the marker is kept');
    assert.equal(x.marker()?.title, 'Flow1');
    await assert.rejects(x.tr.removeAndVerify(x.sound, x.consent('remove'), V), /Press Check the Orba first/);
    await assert.rejects(x.tr.healthCheck({ consent: x.consent('check') }), /wait \d+ more second/);
    x.advance(CHECK_WAIT_MS);
    const ok = await x.tr.healthCheck({ consent: x.consent('check') });
    assert.equal(ok.ok, true);
    assert.equal(x.tr.stopped, null);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    const left = rp.wavs.map(w => w.name).filter(n => x.t.fs.get(rp.poolDir, n));
    assert.ok(left.length > 0 && left.length < rp.wavs.length, `${left.length} of ${rp.wavs.length} left`);
    const some = await x.tr.listSoundOnOrba(rowOf(x.sound), { consent: x.consent('list'), ...V });
    assert.equal(some.row.result, 'some');
    assert.deepEqual([some.there.preset, [...some.there.wavs].sort(), some.there.extra], [false, [...left].sort(), []]);
    const dels = out.filter(isDelete);
    assert.equal(dels.length, 3, 'three DeleteFile frames, none sent again');
    assert.equal(new Set(dels.map(p => p.join(','))).size, 3, 'each to a different file');
    assert.equal(x.t.deletes.length, 3);
  } finally { x.stop(); }
});

// ---- R3 (DESIGN D2): the first Lead and Chord sound from this app, through the engine, its screens and the real hold ----
// The engine builds its own transfer over the device's hold (as app.js wires it); here only its waits are the short
// ones of setup() above (a lost answer waits 200 ms, no recovery wait). Imported after the hook, so the engine gets it.
const REAL_TRANSFER = new URL('../src/renderer/soundtransfer.js', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../soundtransfer.js' && String(context.parentURL || '').endsWith('/src/renderer/engines/addsound.js')) return { url: 'flow:transfer', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== 'flow:transfer') return next(url, context);
    return { format: 'module', shortCircuit: true, source: `
      import * as real from ${JSON.stringify(REAL_TRANSFER)};
      export * from ${JSON.stringify(REAL_TRANSFER)};
      export function createSoundTransfer(opts) {
        return real.createSoundTransfer({ ...opts, sessionOptions: { timeoutMs: 200 }, sleep: async () => {}, recoveryWaitMs: 0, now: () => Date.now() + (globalThis.__flowClock || 0) });
      }` };
  },
});
const ENG = await import('../src/renderer/engines/addsound.js');
const MODEL = await import('../src/renderer/views/mysounds-model.js');
const ASSIGN_OF = { bass: 0x0027, chord: 0x0028, lead: 0x0029 };
const WORD = { lead: 'Lead', chord: 'Chord' };

/**
 * The engine over the real OrbaDevice and the simulated Orba (flags.mock, as `--mock`): the device's state goes to
 * the store as app.js pushes it; My sounds is kept in memory (sounds: rows there from the start); the confirms say
 * yes. Every request is recorded.
 */
async function engineFlow({ sounds = [] } = {}) {
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const dev = new OrbaDevice(t);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await wait();
  const store = createStore({ looper: { phase: 'idle' } });
  const push = () => store.set({ device: { status: dev.status, mode: dev.mode, modeReason: dev.modeReason, state: { ...dev.state } } });
  for (const ev of ['status', 'mode', 'change', 'synced']) dev.on(ev, push);
  push();
  const statuses = [], confirms = [], pending = [];
  const actions = createActions({ onStatus: x => statuses.push(x), onError: x => statuses.push(x), burstMs: () => 0 });
  const ui = {
    status: x => { statuses.push(x); },
    confirm: async o => { confirms.push(o); return true; },
    h: (tag, props, ...kids) => ({ tag, props, kids }),
    pushEscape: () => () => {},
  };
  const db = new Map(sounds.map(x => [x.id, structuredClone(x)]));
  let mark = null;
  const host = {
    connectCheck: async () => null,
    data: { write: async () => {} },
    transferState: { get: async () => mark, set: async o => { mark = o; }, clear: async () => { mark = null; } },
    sounds: {
      list: async () => [...db.values()].map(x => ({ id: x.id, manifest: structuredClone(x.manifest) })),
      save: async o => { db.set(o.id, { id: o.id, presetName: `${o.id}.artipreset`, presetBytes: o.presetBytes, poolFolder: o.poolFolder, samples: Object.fromEntries(o.samples.map(x => [x.name, x.bytes])), manifest: structuredClone(o.manifest) }); },
      read: async id => { const x = db.get(id); return { manifest: structuredClone(x.manifest), presetName: x.presetName, presetBytes: x.presetBytes, poolFolder: x.poolFolder, samples: x.samples }; },
      update: async (id, patch) => { Object.assign(db.get(id).manifest, patch); },
      trash: async id => { db.delete(id); },
      openFolder: async () => {},
    },
    setBusy: async () => {}, keepAwake: async () => {},
    setPendingBass: async o => { pending.push(o); },
  };
  const ctx = { store, device: dev, actions, ui, host, engines: {}, flags: { mock: true }, allowedFiles: new Set() };
  actions.setContext(ctx);
  const api = await ENG.default.install(ctx);
  ctx.engines.addsound = api;
  await wait(5);
  const A = () => store.get().addSound;
  // The env the view gives the screens (mysounds.js), with the engine's first-time checks.
  const env = () => ({ whyNot: (id, a) => api.whyNot(id, a), isEnabled: id => actions.isEnabled(id), selectedRow: () => api.selectedRow?.() || null,
    claimed: () => null, takenBy: (n, p) => api.takenBy?.(n, p) || null, rangeText: () => api.rangeText(), rangeHz: () => api.rangeHz(), tabPart: () => null,
    firstFor: p => !!api.firstFor(p), firstFailed: p => !!api.firstFailed(p), firstFailure: p => api.firstFailure(p) || null, firstBackKind: p => api.firstBackKind(p) || null,
    flags: { mock: true }, now: Date.now() });
  const sent = [];
  const real = t.request.bind(t);
  t.request = (p, o) => { sent.push([...p.slice(0, 4)]); return real(p, o); };
  return {
    t, dev, store, api, actions, A, statuses, confirms, pending,
    run: (id, args = {}) => actions.run(id, args, { source: 'click' }),
    screen: (place = 'flow') => MODEL.screenFor(store.get(), { place }, env()),
    // The group-3 SETs (assign, select) sent from here on, as 4-hex addresses.
    sets: () => { const n = sent.length; return () => sent.slice(n).filter(p => p[0] === SET && p[1] === 0x03).map(p => (p[2] << 8) | p[3]); },
    // As the device's poll would read it: the part's name register (03@0019 Lead, 03@001a Chord).
    readName: part => dev.read(`${part}Name`),
    // The 3 s wait of the answer is over.
    waited: () => store.set({ addSound: { ...A(), lastLoad: { ...A().lastLoad, at: Date.now() - 5000 } } }),
    stop: () => { dev._stopPolling?.(); },
  };
}
/** A WAV dropped through the engine with a stand-in decoder (the real analysis and builder run), then its part picked. */
async function dropAndPick(x, part, name = 'Wob.wav') {
  const wav = sawWav(440, 0.5);
  const had = Object.hasOwn(globalThis, 'OfflineAudioContext'), prev = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class { async decodeAudioData(buf) { const f = wavBytesToFloat(new Uint8Array(buf)); return { numberOfChannels: 1, length: f.length, getChannelData: () => f }; } };
  try { await x.run('addsound.drop', { name, size: wav.length, bytes: wav }); } finally { if (had) globalThis.OfflineAudioContext = prev; else delete globalThis.OfflineAudioContext; }
  await wait(5);
  assert.equal(x.screen().key, 'part', 'PART after the file');
  assert.equal(await x.run('addsound.partPick', { part }), true);
  assert.equal(x.screen().key, 'send');
}
const bodyOf = c => (Array.isArray(c?.body) ? c.body.map(n => n.kids.join('')).join(' ') : String(c?.body ?? ''));

for (const part of ['lead', 'chord']) {
  const W = WORD[part];
  test(`flow R3: the first ${W} sound from this app: PART, SEND (send only), FIRST, its own confirm, 03@00${ASSIGN_OF[part].toString(16)} then 03@0022 (never 03@0027), the Orba names it, HEARD, Yes, DECIDE, Keep`, async () => {
    const x = await engineFlow();
    try {
      assert.equal(x.store.get().device.state[`${part}Name`], `Orba 2 ${W}`);
      assert.equal(x.api.firstFor(part), true, 'nothing of this part has been heard yet');
      await dropAndPick(x, part);
      // SEND: one confirm, and it only sends; nothing is assigned or selected.
      const sets = x.sets();
      assert.equal(await x.run('addsound.send'), true);
      await wait(20);
      const sc = x.confirms.at(-1);
      assert.deepEqual([sc.title, sc.confirmLabel], ['Put Wob on your Orba?', 'Send it']);
      assert.ok(bodyOf(sc).includes(`Nothing is loaded yet. The first ${W} sound from this app is loaded in its own step, with its own warning.`), bodyOf(sc));
      assert.deepEqual(sets(), [], 'the send loads nothing');
      const row = x.A().mySounds.find(r => r.title === 'Wob');
      assert.deepEqual([row.part, row.stateKey], [part, 'onorba']);
      assert.equal(x.A().lastLoad, null);
      // FIRST: the warning and the way back, then its own confirm.
      const first = x.screen();
      assert.deepEqual([first.id, first.key, first.title], ['use', 'first', `Load Wob: the first ${W} sound from this app`]);
      assert.equal(first.text, `Wob is on your Orba. Every file was checked. ${ENG.notTriedLine(part)} It can make the Orba crash, and if it then keeps restarting, no fix is known.`);
      assert.equal(first.result, `Your ${W} now: Orba 2 ${W}. After the load, one press puts it back.`);
      assert.deepEqual([first.main.id, first.main.label, first.main.gone ?? false], ['addsound.load', `Load Wob as my ${W}…`, false]);
      const loads = x.sets();
      assert.equal(await x.run('addsound.load', { id: row.id }), true);
      await wait(20);
      const lc = x.confirms.at(-1);
      assert.deepEqual([lc.title, lc.confirmLabel], [`Load Wob as your ${W}? This is a first.`, `Load it as my ${W}`]);
      // The way back is named as HEARD's No button (F-B 6).
      assert.ok(bodyOf(lc).includes(`If you do not hear it, press No. Put Orba 2 ${W} back.`), bodyOf(lc));
      assert.ok(bodyOf(lc).includes(part === 'chord' ? 'After it loads, play the Chord pads and say if you hear chords of Wob.' : 'After it loads, play the Lead pads, also two at once, and say if you hear Wob.'));
      assert.deepEqual(loads(), [ASSIGN_OF[part], 0x0022], `${W}: the part's assign, then the select; never the Bass assign`);
      assert.equal(x.t.regs[`${part}Name`], 'Wob');
      assert.deepEqual({ ...x.A().lastLoad, at: 0 }, { id: row.id, title: 'Wob', part, first: true, heard: null, bassBefore: `Orba 2 ${W}`, backKind: 'library',
        backRef: x.A().lastLoad.backRef, decision: null, at: 0 });
      // The Orba names it (its poll reads the part's name): HEARD, Yes hidden for a moment; Keep is refused until the answer.
      await x.readName(part);
      await wait(5);
      assert.equal(x.store.get().device.state[`${part}Name`], 'Wob');
      assert.equal(x.store.get().device.state.bassName, 'Orba 2 Bass', 'the Bass did not change');
      const hw = x.screen();
      assert.deepEqual([hw.id, hw.key, hw.title], ['heard', 'heard-wait', `Do you hear Wob on the ${W}?`]);
      assert.deepEqual([hw.ans0.id, hw.ans0.label], ['addsound.heardNo', `No. Put Orba 2 ${W} back…`]);
      assert.equal(hw.ans1.id, 'addsound.heardYes');
      assert.equal(hw.ans1.timed, true);
      assert.equal(x.api.whyNot('addsound.heardYes'), ENG.HEARD_WAIT_TEXT);
      assert.equal(x.api.whyNot('addsound.keep'), 'First say if you hear Wob.');
      assert.equal(x.pending.at(-1)?.first, true, 'the close question knows it is the first of its part');
      assert.equal(x.pending.at(-1)?.way, 'heard', 'and asks for the answer HEARD waits for (F5)');
      x.waited();
      const h = x.screen();
      assert.deepEqual([h.key, h.ans1.label, h.main.id], ['heard', 'Yes, I hear it', 'addsound.say']);
      assert.ok(!h.ans1.gone);
      assert.equal(await x.run('addsound.heardYes'), true);
      assert.equal(x.A().lastLoad.heard, 'yes');
      assert.equal(x.api.firstFor(part), false, 'the first-time step of the part has passed (this app run only on the simulated Orba)');
      // DECIDE: Keep now means only "do I like it".
      const d = x.screen();
      assert.equal(d.id, 'decide');
      assert.equal(d.ans1.id, 'addsound.keep');
      assert.ok(!d.ans1.gone);
      assert.equal(await x.run('addsound.keep'), true);
      assert.equal(x.A().lastLoad.decision, 'kept');
      assert.equal(x.screen().id, 'donekept');
      assert.ok(!x.dev.journal.some(j => j.id === 'preset.bass'), 'no Bass change was journalled');
    } finally { x.stop(); }
  });
}

test('flow R3: \'load-noanswer\' on the first Lead load: the row and the Lead are marked as not working, no HEARD, and DECIDE without Keep', async () => {
  const x = await engineFlow();
  try {
    await dropAndPick(x, 'lead');
    assert.equal(await x.run('addsound.send'), true);
    await wait(20);
    const row = x.A().mySounds.find(r => r.title === 'Wob');
    assert.equal(applyMockFault(x.t, 'load-noanswer'), true);
    const loads = x.sets();
    await x.run('addsound.load', { id: row.id });
    await wait(20);
    assert.deepEqual(loads(), [0x0029], 'the assign went out (and was acted on), nothing after it');
    assert.equal(x.t.regs.leadName, 'Wob');
    const r = x.A().mySounds.find(y => y.id === row.id);
    assert.equal(r.failedWhy, 'noAnswer');
    assert.deepEqual(x.api.firstFailure('lead'), { title: 'Wob', why: 'noAnswer' });
    assert.equal(x.api.firstFor('lead'), true, 'the first-time step stays on');
    // No question about hearing it, but it stays the first load of the Lead with no Yes: never kept (unclear-first-skips-heard).
    assert.deepEqual([x.A().lastLoad.first, x.A().lastLoad.heard], [true, 'unclear']);
    assert.equal(x.pending.at(-1)?.way === 'heard', false, 'the close question never asks a question that is not on screen');
    // The lost answer stopped the session: Check the Orba first (after its wait), as for a Bass load.
    assert.equal(x.screen().id, 'stop');
    globalThis.__flowClock = CHECK_WAIT_MS;
    try { assert.equal(await x.run('addsound.check'), true); } finally { globalThis.__flowClock = 0; }
    await wait(20);
    assert.equal(x.A().latchStopped, null);
    await x.readName('lead');
    await wait(5);
    x.waited();
    const d = x.screen();
    assert.equal(d.id, 'decide');
    assert.equal(d.spots.ans1, null, 'Keep is hidden');
    assert.equal(d.result, `The Orba did not answer after the load. ${ENG.KEEP_FAILED_TEXT}`);
    assert.deepEqual([d.spots.ans0?.id, d.spots.ans0?.label], ['addsound.putBack', 'Put Orba 2 Lead back…'], 'the way back stays');
    assert.equal(x.api.whyNot('addsound.keep'), ENG.KEEP_FAILED_TEXT);
    assert.equal(x.api.whyNot('addsound.heardYes'), 'There is no new sound to answer about.');
    // FIRST names the failure the next time a Lead sound of this app is loaded.
    assert.equal(ENG.firstFailedLine('Wob', 'noAnswer', 'lead'), 'Last time Wob did not work as your Lead: the Orba did not answer the load.');
  } finally { x.stop(); }
});

test('flow F-C (stock-now-wrong-row): a Bass and a Lead sound that did not work are both their part\'s sound: the Lead\'s "Use the stock Lead now…" asks about Orba 2 Lead and loads it with 03@0029 then 03@0022 (never 03@0027); the Bass\'s asks about Orba 2 Bass', async () => {
  // Kept once, then found not to work (nothing undecided at start, as P2 check A). The Bass row has no part (a Bass row).
  const at = { installedAt: '2026-12-01T10:00:00.000Z', lastResult: 'on the Orba', loadedAt: '2026-12-01T10:05:00.000Z', keptAt: '2026-12-01T10:06:00.000Z', failedAt: '2026-12-02T10:00:00.000Z', failedWhy: 'noAnswer' };
  const mk = (stem, hex, part = null) => ({ id: `${stem}_${hex.repeat(32)}`, presetName: `${stem}_${hex.repeat(32)}.artipreset`, presetBytes: new Uint8Array([60, 63]), poolFolder: `${stem}_${'e'.repeat(32)}`, samples: {},
    manifest: { title: stem, stem, noteName: 'A1', count: 9, totalBytes: 9000, createdAt: '2026-11-29T10:00:00.000Z', ...(part ? { part } : {}), ...at } });
  const BASS = mk('Bass1', 'b'), LEAD = mk('Wob', 'c', 'lead');
  const x = await engineFlow({ sounds: [BASS, LEAD] });
  try {
    // The library's own load of a stock sound (engines/library.js: device.selectPreset), on the real device.
    x.actions.define({ id: 'sound.load', label: 'Load the chosen sound', run: async ({ part, fileName } = {}) => { await x.dev.selectPreset(part, fileName); } });
    x.t.regs.bassName = 'Bass1';
    x.t.regs.leadName = 'Wob';
    await x.readName('bass');
    await x.readName('lead');
    await wait(10);
    const row = r => x.A().mySounds.find(y => y.id === r.id);
    assert.deepEqual([row(BASS).stateKey, row(LEAD).stateKey], ['failedbass', 'failedbass'], 'both are their part\'s sound and did not work');
    assert.equal(x.A().lastLoad, null, 'nothing undecided');
    assert.equal(x.A().mySounds.find(r => r.stateKey === 'failedbass').id, BASS.id, 'without the row, the first one would be the Bass');
    // The Lead's own screen: Main names the stock Lead and carries the row.
    await x.run('addsound.select', { id: LEAD.id });
    const sc = x.screen('sound');
    assert.deepEqual([sc.place, sc.main.id, sc.main.label, sc.main.gone ?? false], ['failedbass', 'addsound.stockNow', 'Use the stock Lead now…', false]);
    assert.deepEqual(sc.main.args, { id: LEAD.id });
    const sets = x.sets();
    await x.run(sc.main.id, sc.main.args);
    const c = x.confirms.at(-1);
    assert.deepEqual([c.title, bodyOf(c), c.confirmLabel], ['Use the stock Lead now?', 'This loads Orba 2 Lead, a sound that came with your Orba, in place of Wob.', 'Use the stock Lead']);
    assert.deepEqual(sets(), [0x0029, 0x0022], 'the Lead assign, then the select; never the Bass assign (03@0027)');
    await wait(10);
    assert.equal(x.store.get().device.state.bassName, 'Bass1', 'the Bass did not change');
    assert.deepEqual([row(LEAD).stateKey, row(BASS).stateKey], ['failed', 'failedbass']);
    // The Lead's press again (a stale screen): nothing to replace for that row, and no part is named; the Bass is never
    // loaded in its place.
    assert.equal(x.api.whyNot('addsound.stockNow', { id: LEAD.id }), ENG.NO_STOCK_TEXT);
    assert.equal(ENG.NO_STOCK_TEXT, 'There is no new sound to replace.');
    const n = x.confirms.length, again = x.sets();
    await x.run('addsound.stockNow', { id: LEAD.id });
    assert.equal(x.confirms.length, n, 'no question');
    assert.deepEqual(again(), []);
    assert.equal(x.statuses.at(-1), ENG.NO_STOCK_TEXT);
    // The Bass's own screen: the stock Bass, as before (03@0027 then 03@0022).
    await x.run('addsound.select', { id: BASS.id });
    const sb = x.screen('sound');
    assert.deepEqual([sb.main.id, sb.main.label, sb.main.args], ['addsound.stockNow', 'Use the stock Bass now…', { id: BASS.id }]);
    const bassSets = x.sets();
    await x.run(sb.main.id, sb.main.args);
    assert.deepEqual([x.confirms.at(-1).title, bodyOf(x.confirms.at(-1))], ['Use the stock Bass now?', 'This loads Orba 2 Bass, a sound that came with your Orba, in place of Bass1.']);
    assert.deepEqual(bassSets(), [0x0027, 0x0022]);
  } finally { x.stop(); }
});
