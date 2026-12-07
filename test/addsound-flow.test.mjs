// Add sound end to end, the way the engine wires it: a sound built by core/soundbuild.js, the transfer
// from renderer/soundtransfer.js, and the REAL device hold (OrbaDevice.holdForFiles) over the
// simulated Orba. The package tests use a fake hold (soundtransfer) or a bare FileSession (devicehold);
// this checks that the two fit: control comes back after a clean run, a stopped run keeps the device
// read-only until Check the Orba passes, and that check gives control back. Simulated Orba only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrbaDevice, TRANSFER_STOPPED, NO_ANSWER_AFTER_TRANSFER, NEW_SOUND_NO_UNDO } from '../src/core/device.js';
import { MockTransport, MOCK_CONTENT_VERSION, applyMockFault } from '../src/core/mock.js';
import { SET, joinPath } from '../src/core/files.js';
import { analyzeSource, buildBassSound } from '../src/core/soundbuild.js';
import { createSoundTransfer, CHECK_WAIT_MS, UNPLUG_FIRST, HOLD_REASONS } from '../src/renderer/soundtransfer.js';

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
      // No OpenForWrite, mkdir or delete went out (group 9), and no Assign or Select (group 3).
      const changing = out.filter(p => p[0] === SET && ((p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])) || (p[1] === 0x03 && [0x0022, 0x0027].includes((p[2] << 8) | p[3]))));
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
const rowOf = sound => ({ id: sound.title, presetName: sound.presetName, presetBytes: sound.presetBytes });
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
