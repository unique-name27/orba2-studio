// The app's sound transfer (src/renderer/soundtransfer.js) against the simulated Orba, through a small
// fake of the device hold: the checks made before anything is sent (plan + template gate, the user's
// confirmation, Artiphon Connect), the install / load / Check the Orba flows, the universal-stop latch
// and its marker on the PC, progress, and the static guards (this module and the whole renderer).
// No hardware. Sounds are built with Package A's own code (buildPresetText / buildBassSound) from
// Connect's INCEPTION template, with tiny WAVs where the WAV contents do not matter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { joinPath, GET, SET } from '../src/core/files.js';
import { MockTransport, MOCK_CONTENT_VERSION } from '../src/core/mock.js';
import { applyMockFault, mockUsedSound, MOCK_SONGS } from '../src/core/mock.js';
import { planUserPresetRemove, REMOVE_REFUSALS } from '../src/core/install.js';
import { filenameBytes } from '../src/core/vendor/orba-protocol.js';
import { USER_POOLS, planUserPresetInstall, parseSampleRefs } from '../src/core/install.js';
import { presetTextToBytes, presetBytesToText, parseXml, writeXml } from '../src/core/artipreset.js';
import { buildPresetText, buildBassSound, analyzeSource, connectT0, sampleCount, TEMPLATES, checkPresetAgainstTemplate } from '../src/core/soundbuild.js';
import { OWN_PARTS } from '../src/core/ownparts.js';
import { testWav } from '../src/renderer/filewrite.js';
import { createSoundTransfer, listTargetOf, listResultOf, VERSION_FILE, VERSION_STEP, HOLD_REASONS, VERIFY_HOLD_REASON, LEFTOVER_STOP, LEFTOVER_VERIFY, LEFTOVER_LOAD, UNPLUG_FIRST, CHECK_WAIT_MS, CONSENT_MAX_MS, LOAD_SETTLE_MS, PROGRESS_MS, CONNECT_STOP, LIST_STEP_TEXT, presetNamesOf } from '../src/renderer/soundtransfer.js';
import { NO_ANSWER_AFTER_TRANSFER, TRANSFER_STOPPED } from '../src/core/device.js';
import { LEFTOVER_REMOVE, leftoverRemoveText, REMOVE_CANCEL_WHY, REMOVE_OUTCOMES, REMOVE_TRANSFER_KEYS, REMOVE_STEP_TEXT, removeOutcomeOf, removeTitleOf, removeFileWords } from '../src/renderer/soundtransfer.js';
import { ASSIGN_OP } from '../src/renderer/soundtransfer.js';

const mock = (files = {}) => new MockTransport({ files: { latencyMs: 0, ...files } });
const isCmd = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;
const count = (t, cmd, group, param) => t.requests.filter(p => isCmd(p, cmd, group, param)).length;
const slotText = bytes => { const k = bytes.indexOf(0); return String.fromCharCode(...bytes.slice(0, k < 0 ? bytes.length : k)); };
function mutations(t) {
  return t.requests.filter(p => (p[0] === SET && p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])) || (p[0] === SET && p[1] === 0x03)).map(p => {
    if (p[1] === 0x03) return ['APP SET', (p[2] << 8) | p[3]];
    const param = (p[2] << 8) | p[3];
    if (param === 0x0008) return ['mkdir', slotText(p.slice(4, 132))];
    return [param === 1 ? 'write' : 'delete', joinPath(slotText(p.slice(4, 132)), slotText(p.slice(132, 260)))];
  });
}
const isAssign = p => isCmd(p, SET, 0x03, 0x0027);
const isSelect = p => isCmd(p, SET, 0x03, 0x0022);
const isClose = p => isCmd(p, SET, 0x09, 0x0002);
const appSets = t => t.requests.filter(p => p[0] === SET && p[1] === 0x03).map(p => (p[2] << 8) | p[3]);
const fileMutations = t => t.requests.filter(p => (p[0] === SET && p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])) || isCmd(p, SET, 0x01, 0x0005));
const settle = p => p.then(r => ({ r }), e => ({ e, r: e.details }));
const RX_FAILED = [0x02, 0x01, 0x00, 0x0a, 0x01];
const V = MOCK_CONTENT_VERSION;   // the content version the simulated Orba holds (B1)
const VERSION_PATH = joinPath(VERSION_FILE.dir, VERSION_FILE.name);

// ---- test sounds ------------------------------------------------------------------------------------
/**
 * A Bass sound from Connect's template (buildPresetText), with tiny WAVs: f0 55 Hz gives 9 samples.
 * Sizes 2400, 2160 ... 480 bytes (sample 8 the smallest). `seed` makes the ids of another sound.
 * part 'lead' or 'chord': the same sound from that part's template (soundbuild.js TEMPLATES).
 */
function makeSound({ stem = 'TESTSND', f0 = 55, seed = 1, edit = null, presetName = null, part = 'bass' } = {}) {
  const id = k => (seed.toString(16) + k.toString(16).padStart(2, '0')).padEnd(32, '0');
  const n = sampleCount(connectT0(Math.fround(f0)));
  const presetUuid = id(0xf0), poolUuid = id(0xe0), sampleUuids = Array.from({ length: n }, (_, k) => id(k + 1));
  let text = buildPresetText({ name: stem, stem, presetUuid, poolUuid, sampleUuids, date: new Date(2026, 10, 29, 12, 0), f0, template: TEMPLATES[part] });
  if (edit) text = edit(text);
  const samples = new Map(sampleUuids.map((u, k) => [`${stem}${k}_${u}.wav`, testWav(2400 - 240 * k, 300 + k + seed * 16)]));
  return { part, presetName: presetName ?? `${stem}_${presetUuid}.artipreset`, presetBytes: presetTextToBytes(text), samples, title: stem };
}
/** Change one attribute in the preset tree and write it back the JUCE way (so only the gate can tell). */
const setAttr = (tag, name, value) => text => {
  const root = parseXml(text);
  const walk = el => { if (el.tag === tag) { const a = el.attrs.find(x => x[0] === name); if (a) { a[1] = value; return true; } } return el.children.some(walk); };
  assert.ok(walk(root), `${tag} ${name} not found`);
  return writeXml(root);
};
/** A simulated Orba that already holds the sound, as an install leaves it. */
function installedMock(sound) {
  const t = mock();
  const plan = planUserPresetInstall(sound);
  for (const w of plan.wavs) t.fs.addFile(plan.poolDir, w.name, w.bytes);
  t.fs.addFile(plan.presetDir, plan.preset.name, plan.preset.bytes);
  return t;
}

// ---- the harness: a fake device hold over the MockTransport, and a fake host ----------------------------
function fakeHold(t, { refuse = null, releaseValue } = {}) {
  const calls = [], releases = [];
  let active = null;
  const hold = async (reason, opts = {}) => {
    calls.push({ reason, opts, requestsBefore: t.requests.length });
    if (refuse) throw new Error(refuse);
    if (active) throw new Error(`The Orba is busy: ${active}`);
    active = reason;
    let done = false;
    return {
      transport: {
        request: (p, o) => {
          if (done) return Promise.reject(new Error('The hold on the Orba has ended; nothing was sent.'));
          if (!o || o.retries !== 0 || o.priority) return Promise.reject(new Error('refused: a held request is sent once (retries: 0)'));
          return t.request(p, o);
        },
      },
      release: async (o = {}) => {
        if (done) return undefined;
        done = true; active = null;
        releases.push({ reason, stopped: o.stopped ?? null, settleMs: o.settleMs ?? 0, requestsAt: t.requests.length });
        return releaseValue;
      },
    };
  };
  return { hold, calls, releases };
}

async function harness({ t = mock(), connect = () => null, marker = null, holdRefuse = null, releaseValue, hostOver = null, noInit = false, sessionOptions = { timeoutMs: 60 }, onAssignSent, logHook = null } = {}) {
  const logs = [], slept = [], saved = [], marks = [];
  let state = marker, clock = 1_000_000, back = 0, connectCalls = 0;
  const h = fakeHold(t, { refuse: holdRefuse, releaseValue });
  const host = hostOver ?? {
    connectCheck: async () => connect(++connectCalls, t),
    saveTranscript: async (file, text) => { saved.push({ file, text }); },
    transferState: {
      get: async () => state,
      set: async o => { state = o; marks.push(['set', o]); },
      clear: async () => { state = null; marks.push(['clear']); },
    },
  };
  const tr = createSoundTransfer({ hold: h.hold, host, log: s => { logs.push(s); if (logHook) logHook(s); }, sessionOptions, sleep: async ms => { slept.push(ms); }, recoveryWaitMs: 10000, now: () => clock, onAssignSent });
  if (!noInit) await tr.init();
  // A fresh confirmation each time (a new `at`), as the screen makes one per confirm.
  const consent = (kind, sound) => {
    const at = clock - back++;
    if (kind === 'check' || kind === 'list') return { kind, at };
    // P4b1: the remove's confirmations are bound to the remove plan (and the remove to its number of files).
    if (kind === 'remove' || kind === 'removeCheck') {
      const rp = tr.planRemove(sound).plan;
      return kind === 'remove' ? { kind, presetName: rp.preset.name, fileCount: rp.wavs.length + 1, at } : { kind, presetName: rp.preset.name, at };
    }
    const plan = tr.planSound(sound);
    return kind === 'install' ? { kind, presetName: plan.preset.name, totalBytes: plan.totalBytes, at } : { kind, presetName: plan.preset.name, at };   // load, verify
  };
  return {
    t, tr, h, logs, slept, saved, marks, consent,
    get marker() { return state; },
    get clock() { return clock; },
    connectCalls: () => connectCalls,
    advance: ms => { clock += ms; },
    install: (sound, o = {}) => settle(tr.installAndVerify(sound, { consent: consent('install', sound), expectedVersion: V, ...o })),
    load: (sound, o = {}) => settle(tr.loadAfterVerify(sound, { consent: consent('load', sound), expectedVersion: V, ...o })),
    verify: (sound, o = {}) => settle(tr.verifyOnOrba(sound, { consent: consent('verify', sound), expectedVersion: V, ...o })),
    list: (rows = [], o = {}) => settle(tr.listOnOrba(rows, { consent: consent('list'), ...o })),
    check: (o = {}) => settle(tr.healthCheck({ consent: consent('check'), ...o })),
    remove: (sound, o = {}) => settle(tr.removeAndVerify(sound, consent('remove', sound), { expectedVersion: V, ...o })),
    removeCheck: (sound, o = {}) => settle(tr.checkRemoveOnOrba(sound, consent('removeCheck', sound), { expectedVersion: V, ...o })),
  };
}

// ---- (a) the confirmation --------------------------------------------------------------------------
test('confirmation: missing, wrong kind or form, stale, from the future, for another sound or size -> refused, nothing sent', async () => {
  const x = await harness();
  const sound = makeSound();
  const plan = x.tr.planSound(sound);
  const now = x.clock;
  const inst = { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: now };
  const load = { kind: 'load', presetName: plan.preset.name, at: now };
  const check = { kind: 'check', at: now };
  const { at: _a, ...noTime } = inst;
  const badInstall = [undefined, null, 'yes', true, 1, [], {}, { allowDeviceWrite: true }, { ...inst, kind: 'load' }, noTime, { ...inst, extra: 1 },
    { ...inst, at: now - CONSENT_MAX_MS - 1 }, { ...inst, at: now + 1 }, { ...inst, at: String(now) }, { ...inst, at: NaN },
    { ...inst, presetName: `X${plan.preset.name}` }, { ...inst, totalBytes: plan.totalBytes + 1 }, { ...inst, totalBytes: String(plan.totalBytes) }];
  for (const c of badInstall) {
    const { e } = await settle(x.tr.installAndVerify(sound, { consent: c, expectedVersion: V }));
    assert.match(e.message, /^refused: .*nothing was sent/, JSON.stringify(c));
  }
  for (const c of [undefined, inst, check, { ...load, totalBytes: plan.totalBytes }, { ...load, at: now - CONSENT_MAX_MS - 5 }, { ...load, presetName: 'Other_00000000000000000000000000000000.artipreset' }]) {
    const { e } = await settle(x.tr.loadAfterVerify(sound, { consent: c, expectedVersion: V }));
    assert.match(e.message, /^refused: /, JSON.stringify(c));
  }
  for (const c of [undefined, load, { kind: 'check' }, { ...check, at: now + 5 }, { ...check, at: now - CONSENT_MAX_MS - 1 }, { ...check, presetName: plan.preset.name }]) {
    const { e } = await settle(x.tr.healthCheck({ consent: c }));
    assert.match(e.message, /^refused: /, JSON.stringify(c));
  }
  assert.equal(x.t.requests.length, 0);
  assert.equal(x.h.calls.length, 0, 'the port was never taken');
  assert.equal(x.connectCalls(), 0, 'refused before even the Artiphon Connect check');
  assert.deepEqual(x.marks, []);
  assert.equal(x.tr.busy, false);
  assert.equal(x.tr.stopped, null);
});

test('confirmation: exactly 2 minutes old still counts; each one is used once, even when the run is refused later', async () => {
  const x = await harness({ connect: n => (n === 1 ? 'Artiphon Connect is open. Close it, then try again.' : null) });
  const sound = makeSound();
  const plan = x.tr.planSound(sound);
  const c = { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: x.clock - CONSENT_MAX_MS };
  let { e } = await settle(x.tr.installAndVerify(sound, { consent: c, expectedVersion: V }));
  assert.match(e.message, /Artiphon Connect is open/, 'it passed the confirmation, then Connect refused');
  ({ e } = await settle(x.tr.installAndVerify(sound, { consent: c, expectedVersion: V })));
  assert.match(e.message, /already used/, 'the same confirmation cannot be used again');
  assert.equal(x.t.requests.length, 0);
  const ok = await x.install(sound);
  assert.equal(ok.e, undefined, ok.e?.message);
  const before = x.t.requests.length;
  const same = { kind: 'check', at: x.clock - 7 };
  assert.equal((await settle(x.tr.healthCheck({ consent: same }))).e, undefined);
  ({ e } = await settle(x.tr.healthCheck({ consent: same })));
  assert.match(e.message, /already used/);
  assert.ok(x.t.requests.length > before);
});

// ---- (b) the plan and the template gate --------------------------------------------------------------
test('plan: a part with no own sounds, a Bass sound sent as a Chord, a missing sample, or a preset the template gate refuses -> refused before any request', async () => {
  const x = await harness();
  const good = makeSound();
  const plan = x.tr.planSound(good);
  assert.equal(plan.wavs.length, 9);
  assert.equal(plan.title, 'TESTSND');
  const samples = new Map(good.samples); samples.delete([...samples.keys()][3]);
  const cases = [
    [{ ...good, part: 'drum' }, /only Bass, Lead or Chord/],
    [{ ...good, part: 'chord' }, /mode is "Bass", not "Chords"/],
    [{ ...good, samples }, /missing on this PC/],
    [null, /no sound/],
    // planUserPresetInstall passes all of these; only checkPresetAgainstTemplate (K1) refuses them
    [makeSound({ edit: t => `${t} ` }), /this preset does not match the Bass template/],
    [makeSound({ edit: t => t.slice(0, -2) }), /this preset does not match the Bass template/],
    [makeSound({ edit: setAttr('Compatibility', 'audioEngineMinor', '5') }), /Compatibility audioEngineMinor/],
    [makeSound({ edit: setAttr('SampleSet', 'velocityThresholds', `[64]${'[]'.repeat(8)}`) }), /velocityThresholds/],
    [makeSound({ edit: setAttr('SampleSet', 'sampleMap', '[0][0][2][3][4][5][6][7][8]') }), /sampleMap/],
    [makeSound({ edit: setAttr('PresetEntry', 'description', 'my sound') }), /description/],
    [makeSound({ f0: 220 }), /7 samples/],
    [makeSound({ presetName: `OTHER_${'1f0'.padEnd(32, '0')}.artipreset` }), /file name|named for/],
  ];
  for (const [sound, re] of cases) {
    assert.throws(() => x.tr.planSound(sound), re);
    // the run is refused the same way, before the confirmation is even looked at
    const c = { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: x.clock };
    const { e } = await settle(x.tr.installAndVerify(sound, { consent: c, expectedVersion: V }));
    assert.match(e.message, re);
    assert.match(e.message, /^refused: /);
  }
  assert.equal(x.t.requests.length, 0);
  assert.equal(x.h.calls.length, 0);
  assert.equal(x.connectCalls(), 0);
  // the confirmation was never used by those refusals
  const c = { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: x.clock };
  const { e } = await settle(x.tr.installAndVerify(good, { consent: c, expectedVersion: V }));
  assert.equal(e, undefined, e?.message);
});

test('plan: a sound built by buildBassSound from a sawtooth passes, installs and loads; INCEPTION (Connect-made) passes the plan', async () => {
  const sr = 48000, hz = 55, frames = sr / 2;
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) mono[i] = 0.8 * Math.exp(-2 * i / sr) * (((i * hz / sr) % 1) * 2 - 1);
  const analysis = analyzeSource(mono);
  assert.deepEqual(analysis.problems, []);
  let k = 0;
  const built = buildBassSound(analysis, { name: 'Saw55', now: new Date(2026, 10, 29, 12, 0), uuid: () => (++k).toString(16).padStart(32, 'a') });
  const sound = { part: 'bass', presetName: built.presetName, presetBytes: built.presetBytes, samples: built.samples, title: built.title };
  const x = await harness();
  const plan = x.tr.planSound(sound);
  assert.equal(plan.totalBytes, built.totalBytes);
  assert.equal(plan.wavs.length, built.count);
  const inst = await x.install(sound);
  assert.equal(inst.e, undefined, inst.e?.message);
  const loaded = await x.load(sound);
  assert.equal(loaded.e, undefined, loaded.e?.message);
  assert.equal(loaded.r.bassAfter, 'Saw55');

  const LIB = join(homedir(), 'OneDrive', 'Documents', 'Artiphon', 'Common');
  const name = 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset';
  if (existsSync(`${LIB}/Presets/Bass/${name}`)) {
    const presetBytes = new Uint8Array(readFileSync(`${LIB}/Presets/Bass/${name}`));
    const refs = parseSampleRefs(presetBytesToText(presetBytes));
    const samples = Object.fromEntries(refs.map(r => [r.fileName, new Uint8Array(readFileSync(`${LIB}/SamplePools/User/${r.subdirectory}/${r.fileName}`))]));
    const p = x.tr.planSound({ part: 'bass', presetName: name, presetBytes, samples });
    assert.equal(p.title, 'INCEPTION');
    assert.equal(p.wavs.length, 9);
  }
});

// ---- (c) the install ------------------------------------------------------------------------------------
test('install: Connect check, hold, marker; then mkdir User, mkdir pool, WAVs smallest first, the preset LAST; identical; no load, no delete', async () => {
  const x = await harness();
  const sound = makeSound();
  const plan = x.tr.planSound(sound);
  const steps = [];
  const { r, e } = await x.install(sound, { onStep: s => steps.push(s) });
  assert.equal(e, undefined, e?.message);
  assert.equal(r.ok, true);
  assert.deepEqual(plan.wavs.map(w => w.size), [480, 720, 960, 1200, 1440, 1680, 1920, 2160, 2400]);
  assert.deepEqual(mutations(x.t), [
    ['mkdir', USER_POOLS], ['mkdir', plan.poolDir],
    ...plan.wavs.map(w => ['write', joinPath(plan.poolDir, w.name)]),
    ['write', joinPath('/Presets/Bass', plan.preset.name)],
  ]);
  for (const w of plan.wavs) assert.deepEqual(x.t.fs.get(plan.poolDir, w.name).data, w.bytes);
  assert.deepEqual(x.t.fs.get('/Presets/Bass', plan.preset.name).data, sound.presetBytes);
  assert.equal(count(x.t, SET, 0x09, 0x0003), 0, 'no DeleteFile');
  assert.deepEqual(appSets(x.t), [], 'no assign 03@0027, no select 03@0022, no other app SET');
  assert.deepEqual(r.onOrba, [`${plan.poolDir}/ with all 9 samples (verified)`, `/Presets/Bass/${plan.preset.name} (verified)`]);
  assert.ok(r.r.wavs.every(w => w.status === 'written' && w.readBackEqual) && r.r.preset.readBackEqual);
  // the hold: taken before the first frame, released after the last, without a stop
  assert.deepEqual(x.h.calls.map(c => [c.reason, c.requestsBefore]), [['Sending a sound to the Orba', 0]]);
  assert.deepEqual(x.h.releases.map(c => [c.stopped, c.settleMs, c.requestsAt]), [[null, 0, x.t.requests.length]]);
  // the marker: set right after the hold, cleared after a run that did not stop
  assert.equal(x.marks.length, 2);
  assert.equal(x.marks[0][0], 'set');
  assert.deepEqual(Object.keys(x.marks[0][1]), ['kind', 'presetName', 'startedAt']);
  assert.equal(x.marks[0][1].kind, 'install');
  assert.equal(x.marks[0][1].presetName, plan.preset.name);
  assert.deepEqual(x.marks[1], ['clear']);
  assert.equal(x.marker, null);
  // Artiphon Connect: once before the hold, then before each write step (2 mkdirs, 9 WAVs, the preset)
  assert.equal(x.connectCalls(), 1 + 2 + 10);
  // the transcript
  assert.equal(x.saved.length, 1);
  assert.match(x.saved[0].file, /^app-install-.*\.json$/);
  assert.equal(JSON.parse(x.saved[0].text).test, 'app-install');
  assert.equal(r.r.transcript.savedAs, x.saved[0].file);
  assert.equal(x.tr.stopped, null);
  assert.equal(x.tr.busy, false);
  // progress: every phase or file change (the clock does not move, so nothing else), then done
  assert.ok(steps.every(s => s.bytesTotal === 2 * plan.totalBytes && s.file.n === 10));
  const writes = steps.filter(s => s.phase === 'write');
  assert.deepEqual(writes.map(s => s.file.i), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(writes.map(s => s.label), [...Array.from({ length: 9 }, (_, k) => `Sending sound file ${k + 1} of 9`), 'Sending the settings file']);
  assert.equal(steps[0].phase, 'check');
  assert.deepEqual(steps.at(-1), { phase: 'done', file: { i: 10, n: 10 }, label: 'Done', bytesDone: 2 * plan.totalBytes, bytesTotal: 2 * plan.totalBytes, etaMs: 0 });
  for (let i = 1; i < steps.length; i++) {
    assert.ok(steps[i].bytesDone >= steps[i - 1].bytesDone, 'bytes only go up');
    assert.ok(steps[i].phase !== steps[i - 1].phase || steps[i].file.i !== steps[i - 1].file.i, 'with a still clock only changes are reported');
  }
  assert.ok(writes.at(-1).bytesDone > plan.totalBytes, 'bytes out and back are both counted');
});

test('install progress: byte progress at most once a second, plus every phase or file change', async () => {
  const t = mock();
  const x = await harness({ t });
  const sound = makeSound();
  const seen = [];
  // the clock moves 100 ms per frame the Orba answers
  const real = t._handle.bind(t);
  t._handle = p => { x.advance(100); return real(p); };
  const { e } = await x.install(sound, { onStep: s => seen.push({ ...s, at: x.clock }) });
  assert.equal(e, undefined, e?.message);
  let ticks = 0;
  for (let i = 1; i < seen.length; i++) {
    const a = seen[i - 1], b = seen[i];
    if (a.phase === b.phase && a.file.i === b.file.i) { ticks++; assert.ok(b.at - a.at >= PROGRESS_MS, `${b.at - a.at} ms apart`); }
  }
  assert.ok(ticks > 3, 'byte progress was reported between the file changes');
  assert.ok(seen.some(s => s.phase === 'write' && s.etaMs > 0));
});

// ---- (d) a new sound must have new names ------------------------------------------------------------------
test('install of a NEW sound: its preset or its pool folder already on the Orba -> refused before any mkdir or write; resume: true goes on', async () => {
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  let x = await harness();
  x.t.fs.addFile('/Presets/Bass', plan.preset.name, plan.preset.bytes);
  let { r, e } = await x.install(sound);
  assert.match(e.message, /^refused: .*is already on the Orba, but this is a new sound/);
  assert.deepEqual(mutations(x.t), []);
  assert.deepEqual(opened(x.t), [VERSION_PATH], 'not even read back (only the content version is read, first)');
  assert.equal(x.tr.stopped, null, 'a refusal is not a stop');
  assert.equal(x.marker, null);
  assert.deepEqual(x.h.releases.map(c => c.stopped), [null]);
  assert.ok(r.onOrba.some(s => s.includes(plan.preset.name) && /NOT verified/.test(s)), JSON.stringify(r.onOrba));

  x = await harness();
  x.t.fs.mkdirp(plan.poolDir);
  ({ e } = await x.install(sound));
  assert.match(e.message, /is already on the Orba, but this is a new sound/);
  assert.deepEqual(mutations(x.t), []);
  // the same sound sent again on purpose (resume): the empty pool folder is used, nothing else is made
  ({ r, e } = await x.install(sound, { resume: true }));
  assert.equal(e, undefined, e?.message);
  assert.deepEqual(mutations(x.t).filter(m => m[0] === 'mkdir'), [['mkdir', USER_POOLS]]);
  assert.equal(r.r.resume, true);
  // and once more: everything is there and identical -> read back only, nothing written
  const before = x.t.requests.length;
  ({ r, e } = await x.install(sound, { resume: true }));
  assert.equal(e, undefined, e?.message);
  assert.ok(r.r.wavs.every(w => w.status === 'already there') && r.r.preset.status === 'already there');
  assert.equal(x.t.requests.slice(before).filter(p => isCmd(p, SET, 0x09, 0x0001) || isCmd(p, SET, 0x09, 0x0003)).length, 0);
});

// ---- (e) a stop sets the latch ------------------------------------------------------------------------------
test('install: the pool mkdir answers FileExists -> the session stops, nothing opened, the latch refuses every later install and load', async () => {
  const x = await harness();
  const sound = makeSound();
  let n = 0;
  x.t.fault(p => isCmd(p, SET, 0x09, 0x0008) && ++n === 2, { mode: 'reply', reply: [0x01, 0x00, 0x12] });
  const { r, e } = await x.install(sound);
  assert.match(e.message, /FileExists/);
  assert.equal(count(x.t, SET, 0x09, 0x0001), 0, 'nothing opened for write');
  assert.equal(r.stopped, 'the Orba reported a problem');
  assert.equal(x.tr.stopped, 'Sending TESTSND stopped early: the Orba reported a problem.');
  assert.deepEqual(x.h.releases.map(c => c.stopped), ['the Orba reported a problem']);
  assert.notEqual(x.marker, null, 'the marker stays until Check the Orba passes');
  assert.equal(x.marks.length, 1);
  const before = x.t.requests.length;
  for (const go of [() => x.install(makeSound({ seed: 2 })), () => x.install(sound, { resume: true }), () => x.load(sound)]) {
    const { e: refused } = await go();
    assert.match(refused.message, /^refused: Sending TESTSND stopped early: the Orba reported a problem\. Nothing was sent\. Press Check the Orba first\.$/);
  }
  assert.equal(x.t.requests.length, before);
  assert.equal(x.h.calls.length, 1);
});

// ---- (f) a failed WAV, the check, and the resume ---------------------------------------------------------------
test('install: RX status 1 in the middle of a WAV -> the partial WAV is deleted, verified ones stay; Check the Orba after 10 s; resume completes', async () => {
  const x = await harness();
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const target = plan.wavs[4].name;                    // 1440 B: 3 chunks
  let inTarget = false, n = 0;
  x.t.fault(p => {
    if (isCmd(p, SET, 0x09, 0x0001)) inTarget = slotText(p.slice(132, 260)) === target;
    return inTarget && isCmd(p, GET, 0x01, 0x000a) && ++n === 3;
  }, { mode: 'reply', reply: RX_FAILED });
  const { r, e } = await x.install(sound);
  assert.match(e.message, /RX_OP_FAILED/);
  assert.equal(mutations(x.t).filter(m => m[0] === 'write' && m[1].startsWith('/Presets')).length, 0, 'no preset without all its samples (K2)');
  assert.deepEqual(mutations(x.t).filter(m => m[0] === 'delete'), [['delete', joinPath(plan.poolDir, target)]], 'one DeleteFile, of the partial WAV');
  assert.deepEqual([...r.cleanup.poolAfter].sort(), plan.wavs.slice(0, 4).map(w => w.name).sort());
  assert.equal(r.cleanup.presetOnOrba, false);
  assert.deepEqual(r.onOrba, [`${plan.poolDir}/ with 4 of 9 samples verified`]);
  assert.deepEqual(x.slept, [], 'no file was left open, so no wait');
  assert.match(x.tr.stopped, /stopped early: the Orba reported a problem/);
  // Check the Orba: not straight away
  let c = await x.check();
  assert.match(c.e.message, /^refused: wait 10 more seconds after the stop/);
  x.advance(CHECK_WAIT_MS - 1);
  c = await x.check();
  assert.match(c.e.message, /wait 1 more second after/);
  x.advance(1);
  const before = x.t.requests.length;
  c = await x.check();
  assert.equal(c.e, undefined, c.e?.message);
  assert.equal(c.r.battery, 87);
  assert.equal(c.r.bassName, 'Orba 2 Bass');
  assert.deepEqual(x.t.requests.slice(before).filter(p => p[0] === SET), [], 'the check only reads');
  assert.deepEqual(x.h.calls.map(k => [k.reason, !!k.opts.forHealthCheck]), [['Sending a sound to the Orba', false], ['Checking the Orba', true]]);
  assert.deepEqual(x.h.releases.at(-1).stopped, null, 'released without a stop: its full read is the R1 check');
  assert.equal(x.tr.stopped, null);
  assert.equal(x.marker, null);
  assert.match(x.saved.at(-1).file, /^app-check-/);
  // then the same sound again, resumed: the 4 verified WAVs are read back, the rest written
  const again = await x.install(sound, { resume: true });
  assert.equal(again.e, undefined, again.e?.message);
  assert.deepEqual(again.r.r.wavs.map(w => w.status), [...Array(4).fill('already there'), ...Array(5).fill('written')]);
  for (const w of plan.wavs) assert.deepEqual(x.t.fs.get(plan.poolDir, w.name).data, w.bytes);
});

// ---- (g) a lost reply ----------------------------------------------------------------------------------------------
test('install: a lost ProcessRx reply -> wait 10 s, one recovery Close (00), the unfinished file deleted; the release waits too', async () => {
  const x = await harness();
  const sound = makeSound();
  let n = 0;
  x.t.fault(p => isCmd(p, SET, 0x01, 0x0005) && ++n === 4, { mode: 'drop-reply' });
  const { r, e } = await x.install(sound);
  assert.match(e.message, /ProcessRxBulkTransfer: no reply/);
  assert.equal(e.kind, 'timeout');
  assert.deepEqual(x.slept, [10000]);
  assert.equal(r.cleanup.closeAfterAbort.code, 0);
  assert.equal(r.cleanup.unfinishedDelete.deleted, true);
  assert.equal(r.stopped, 'the Orba stopped answering');
  assert.deepEqual(x.h.releases.map(c => [c.stopped, c.settleMs]), [['the Orba stopped answering', 10000]]);
  assert.equal(x.tr.stopped, 'Sending TESTSND stopped early: the Orba stopped answering.');
  x.advance(CHECK_WAIT_MS);
  const c = await x.check();
  assert.equal(c.e, undefined, 'the recovery Close answered, so no unplugging is needed');
});

// ---- (h) no answer at all ------------------------------------------------------------------------------------------
test('install: the Close and the recovery Close get no reply -> nothing more is sent; Check the Orba needs an unplug first', async () => {
  const x = await harness();
  const sound = makeSound();
  let closes = 0;
  x.t.fault(p => isClose(p) && ++closes > 1, { mode: 'drop-reply', times: 2 });   // the content version's Close answers
  const { r, e } = await x.install(sound);
  assert.match(e.message, /no reply/);
  assert.deepEqual(x.slept, [10000]);
  assert.equal(count(x.t, SET, 0x09, 0x0002), 3, "the content version's Close, the write Close, then the one recovery Close");
  assert.ok(isClose(x.t.requests.at(-1)), 'the recovery Close is the last thing sent');
  assert.equal(count(x.t, SET, 0x09, 0x0003), 0, 'never a DeleteFile next to a file that may be open');
  assert.equal(r.cleanup.lastLook, undefined, 'no last look either');
  assert.equal(r.transcript.openFile.name, planUserPresetInstall(sound).wavs[0].name);
  assert.equal(r.stopped, 'a file may still be open on the Orba');
  assert.deepEqual(x.h.releases.map(c => [c.stopped, c.settleMs]), [['a file may still be open on the Orba', 10000]]);
  const sent = x.t.requests.length;
  x.advance(CHECK_WAIT_MS);
  let c = await x.check();
  assert.equal(c.e.message, `refused: ${UNPLUG_FIRST}`);
  assert.equal(x.t.requests.length, sent);
  assert.equal(x.h.calls.length, 1);
  x.tr.noteReconnected();
  c = await x.check();
  assert.equal(c.e, undefined, c.e?.message);
  assert.equal(x.tr.stopped, null);
});

// ---- (i) Stop after this file -------------------------------------------------------------------------------------
test('install: Stop between files -> the file being sent finishes, nothing partial, no latch; resume finishes it', async () => {
  const x = await harness();
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  let stop = false;
  const { r, e } = await x.install(sound, { isCancelled: () => stop, onStep: s => { if (s.phase === 'write' && s.file.i === 3) stop = true; } });
  assert.equal(e.message, 'Stopped: you asked to stop.');
  assert.equal(e.kind, 'cancel');
  assert.deepEqual(mutations(x.t), [['mkdir', USER_POOLS], ['mkdir', plan.poolDir], ...plan.wavs.slice(0, 3).map(w => ['write', joinPath(plan.poolDir, w.name)])]);
  assert.deepEqual([...r.cleanup.poolAfter].sort(), plan.wavs.slice(0, 3).map(w => w.name).sort());
  assert.deepEqual(r.onOrba, [`${plan.poolDir}/ with 3 of 9 samples verified`]);
  assert.equal(r.stopped, null);
  assert.equal(x.tr.stopped, null, 'stopping between files is not a universal stop');
  assert.deepEqual(x.h.releases.map(c => c.stopped), [null]);
  assert.equal(x.marker, null);
  assert.deepEqual(x.slept, []);
  const again = await x.install(sound, { resume: true });
  assert.equal(again.e, undefined, again.e?.message);
  assert.deepEqual(again.r.r.wavs.map(w => w.status), [...Array(3).fill('already there'), ...Array(6).fill('written')]);
});

// ---- (j) load after install ---------------------------------------------------------------------------------------
test('load after install: every file read back, then exactly the assign 03@0027 and the select 03@0022; the Bass name reads back', async () => {
  const x = await harness();
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  assert.equal((await x.install(sound)).e, undefined);
  x.t.requests.length = 0;
  const steps = [];
  const { r, e } = await x.load(sound, { onStep: s => steps.push(s) });
  assert.equal(e, undefined, e?.message);
  // v1 (contract G1): the result also carries the mode after the release (the fake hold gives none) and the rate.
  assert.deepEqual({ ...r, transcript: null, rate: null }, { ok: true, presetName: plan.preset.name, title: 'TESTSND', assignSent: true, loadSent: true, bassBefore: 'Orba 2 Bass', bassAfter: 'TESTSND', nameMatches: true, contentVersion: V, mode: null, rate: null, transcript: null });
  assert.ok(r.rate.bytes > plan.totalBytes && r.rate.ms >= 0, JSON.stringify(r.rate));
  assert.deepEqual(fileMutations(x.t), [], 'no write, mkdir, delete or ProcessRx');
  assert.deepEqual(appSets(x.t), [0x0027, 0x0022]);
  assert.deepEqual(x.t.requests.find(isAssign), [SET, 0x03, 0x00, 0x27, ...filenameBytes(plan.preset.name)]);
  assert.deepEqual(x.t.requests.find(isSelect), [SET, 0x03, 0x00, 0x22, 0x00]);
  assert.ok(x.slept.includes(LOAD_SETTLE_MS));
  assert.deepEqual(x.h.calls.map(c => c.reason), ['Sending a sound to the Orba', 'Loading a sound on the Orba']);
  assert.deepEqual(x.h.releases.map(c => c.stopped), [null, null]);
  assert.match(x.saved.at(-1).file, /^app-load-/);
  assert.equal(x.marks.at(-2)[1].kind, 'load');
  assert.equal(x.marker, null);
  // the Connect check before every read-back and before the load itself
  assert.equal(x.connectCalls(), 13 + 1 + 10 + 1);
  assert.ok(steps.some(s => s.phase === 'verify') && steps.some(s => s.phase === 'load') && steps.at(-1).phase === 'done');
  // what the engine hands to device.noteBassLoaded
  assert.equal(r.presetName, plan.preset.name);
});

// ---- (k) load refusals ---------------------------------------------------------------------------------------------
test('load: a preset or sample that differs or is missing, the battery at 30 %, or the sound already the Bass -> no app SET', async () => {
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const cases = {
    'preset differs': [t => { const d = Uint8Array.from(plan.preset.bytes); d[300] ^= 1; t.fs.addFile('/Presets/Bass', plan.preset.name, d); }, /differs from the PC copy/],
    'preset missing': [t => t.fs.remove('/Presets/Bass', plan.preset.name), /is not on the Orba/],
    'sample differs': [t => { const d = Uint8Array.from(plan.wavs[2].bytes); d[100] ^= 1; t.fs.addFile(plan.poolDir, plan.wavs[2].name, d); }, /differs from the PC copy/],
    'sample missing': [t => t.fs.remove(plan.poolDir, plan.wavs[5].name), /is missing on the Orba/],
    'battery 30': [t => { t.regs.battery = 30; }, /battery is at 30 %/],
    'already the Bass': [t => { t.regs.bassName = 'testsnd'; }, /^TESTSND is already your Bass sound\.$/],
  };
  for (const [label, [spoil, re]] of Object.entries(cases)) {
    const t = installedMock(sound);
    spoil(t);
    const x = await harness({ t });
    const { r, e } = await x.load(sound);
    assert.match(e.message, re, label);
    assert.deepEqual(appSets(t), [], `${label}: no assign, no select`);
    assert.equal(r.assignSent, false, label);
    assert.equal(r.loadSent, false, label);
    assert.equal(x.tr.stopped, null, `${label}: not a stop`);
    assert.deepEqual(x.h.releases.map(c => c.stopped), [null], label);
    assert.equal(x.marker, null, label);
  }
});

// ---- (l) the load gets no clear answer -----------------------------------------------------------------------------
test('load: a lost reply to the assign -> no select, nothing after it; the latch is set', async () => {
  const sound = makeSound();
  const t = installedMock(sound);
  t.fault(isAssign, { mode: 'drop-reply' });
  const x = await harness({ t });
  const { r, e } = await x.load(sound);
  assert.match(e.message, /AssignBassPreset: no reply/);
  assert.equal(count(t, SET, 0x03, 0x0022), 0);
  assert.ok(isAssign(t.requests.at(-1)), 'the assign is the last thing sent');
  assert.equal(r.assignSent, true, 'it may have taken effect');
  assert.equal(r.loadSent, false);
  assert.equal(r.nameMatches, false);
  assert.equal(x.tr.stopped, 'Loading TESTSND stopped early: the Orba stopped answering.');
  assert.deepEqual(x.h.releases.map(c => [c.stopped, c.settleMs]), [['the Orba stopped answering', 10000]]);
  assert.notEqual(x.marker, null);
});

test('load: the Orba names another Bass sound after the load -> refused as unconfirmed, the latch is set', async () => {
  const sound = makeSound();
  const t = installedMock(sound);
  const real = t._handle.bind(t);
  t._handle = p => { const out = real(p); if (isSelect(p)) t.regs.bassName = 'Epic'; return out; };
  const x = await harness({ t });
  const { r, e } = await x.load(sound);
  assert.match(e.message, /reports the Bass sound as "Epic"/);
  assert.deepEqual(appSets(t), [0x0027, 0x0022]);
  assert.equal(r.assignSent, true);
  assert.equal(r.loadSent, true);
  assert.equal(r.nameMatches, false);
  assert.equal(r.bassBefore, 'Orba 2 Bass');
  assert.equal(r.bassAfter, 'Epic');
  assert.equal(r.stopped, 'the load got no clear answer');
  assert.equal(x.tr.stopped, 'Loading TESTSND stopped early: the load got no clear answer.');
  assert.deepEqual(x.h.releases.map(c => c.stopped), ['the load got no clear answer']);
});

// ---- the Orba stops answering after the run (device-safety-1) ---------------------------------------------------------
test('load: the Orba names the sound, then does not answer the reads after it -> not a success; latched, the marker kept', async () => {
  const sound = makeSound();
  const t = installedMock(sound);
  const after = { mode: 'observe', modeReason: NO_ANSWER_AFTER_TRANSFER };   // what the device release resolves
  const x = await harness({ t, releaseValue: after });
  const { r, e } = await x.load(sound);
  assert.ok(e, 'not reported as a success');
  assert.equal(e.message, 'the Orba did not answer after the load');
  assert.equal(e.kind, 'timeout');
  assert.equal(r.assignSent, true);
  assert.equal(r.nameMatches, true);
  assert.equal(r.answeredAfter, false);
  assert.equal(r.bassAfter, 'TESTSND');
  assert.equal(r.stopped, 'the Orba did not answer after it');
  assert.deepEqual(appSets(t), [0x0027, 0x0022]);
  assert.deepEqual(x.h.releases.map(c => c.stopped), [null], 'the release itself found it');
  assert.equal(x.tr.stopped, 'Loading TESTSND stopped early: the Orba did not answer after it.');
  assert.notEqual(x.marker, null, 'the marker stays until Check the Orba passes');
  assert.ok(!x.marks.some(m => m[0] === 'clear'));
  const before = t.requests.length;
  assert.match((await x.load(sound)).e.message, /Press Check the Orba first/);
  assert.equal(t.requests.length, before);
  // Check the Orba: 10 s after the stop; no file was open, so no unplug is asked for.
  assert.match((await x.check()).e.message, /wait 10 more seconds/);
  x.advance(CHECK_WAIT_MS);
  Object.assign(after, { mode: 'control', modeReason: '' });
  const c = await x.check();
  assert.equal(c.e, undefined, c.e?.message);
  assert.equal(x.tr.stopped, null);
  assert.equal(x.marker, null);

  // A replug during the hold that the device read later ends in the plain stop reason: the same.
  const y = await harness({ t: installedMock(sound), releaseValue: { mode: 'observe', modeReason: TRANSFER_STOPPED } });
  const l = await y.load(sound);
  assert.equal(l.r.answeredAfter, false);
  assert.match(y.tr.stopped, /did not answer after it/);
  // Another read-only reason (an odd reply) is not this case: the load stands as it was.
  const z = await harness({ t: installedMock(sound), releaseValue: { mode: 'observe', modeReason: 'The Orba answered something odd.' } });
  assert.equal((await z.load(sound)).e, undefined);
  assert.equal(z.tr.stopped, null);
});

test('install: every file checked, then the Orba does not answer the reads after it -> stopped, latched, the marker kept', async () => {
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const x = await harness({ releaseValue: { mode: 'observe', modeReason: NO_ANSWER_AFTER_TRANSFER } });
  const { r, e } = await x.install(sound);
  assert.equal(e.message, 'the Orba did not answer after the files were sent');
  assert.equal(e.kind, 'timeout');
  assert.deepEqual(r.onOrba, [`${plan.poolDir}/ with all 9 samples (verified)`, `/Presets/Bass/${plan.preset.name} (verified)`]);
  assert.equal(r.stopped, 'the Orba did not answer after it');
  assert.equal('answeredAfter' in r, false, 'the load wording is not used for a send');
  assert.equal(x.tr.stopped, 'Sending TESTSND stopped early: the Orba did not answer after it.');
  assert.notEqual(x.marker, null);
  assert.match((await x.load(sound)).e.message, /Press Check the Orba first/);

  // The same after Check the Orba itself: latched again (the 10 s start again), so the check can be repeated.
  const y = await harness({ releaseValue: { mode: 'observe', modeReason: NO_ANSWER_AFTER_TRANSFER } });
  const c = await y.check();
  assert.equal(c.e.message, 'the Orba did not answer the reads after the check');
  assert.equal(y.tr.stopped, 'Checking the Orba stopped early: the Orba did not answer after it.');
  assert.match((await y.check()).e.message, /wait 10 more seconds/);
});

// ---- the new Bass is journaled while the port is still held (device-safety-4) ------------------------------------------
test('load: onAssignSent gets the preset name once the assign went out, before the release (pass or fail); never when nothing was loaded', async () => {
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const run = async (spoil, onAssignSent) => {
    const t = installedMock(sound);
    spoil?.(t);
    const box = {};
    box.x = await harness({ t, onAssignSent: p => onAssignSent(p, box.x, t) });
    return { x: box.x, out: await box.x.load(sound) };
  };
  const seen = [];
  const note = (p, x, t) => seen.push({ p, released: x.h.releases.length, sets: appSets(t) });
  let { out } = await run(null, note);
  assert.equal(out.e, undefined, out.e?.message);
  assert.deepEqual(seen, [{ p: plan.preset.name, released: 0, sets: [0x0027, 0x0022] }], 'once, after the assign and select, while held');

  seen.length = 0;
  ({ out } = await run(t => t.fault(isAssign, { mode: 'drop-reply' }), note));
  assert.match(out.e.message, /AssignBassPreset: no reply/);
  assert.deepEqual(seen, [{ p: plan.preset.name, released: 0, sets: [0x0027] }], 'a lost assign may have taken effect');

  seen.length = 0;
  ({ out } = await run(t => t.fs.remove(plan.poolDir, plan.wavs[5].name), note));
  assert.match(out.e.message, /is missing on the Orba/);
  assert.deepEqual(seen, [], 'nothing was loaded');

  // A callback that throws does not change the load.
  const r = await run(null, () => { throw new Error('journal full'); });
  assert.equal(r.out.e, undefined, r.out.e?.message);
  assert.ok(r.x.logs.some(l => /onAssignSent: journal full/.test(l)));
});

// ---- (v) the read-only check of a sound on the Orba (verifyOnOrba, v1 F1 r13a / addsound.verify) -------------------------
const isOpenRead = p => isCmd(p, SET, 0x09, 0x0000);
const opened = t => t.requests.filter(isOpenRead).map(p => joinPath(slotText(p.slice(4, 132)), slotText(p.slice(132, 260))));
/** Bulk bytes out (RxBulk payloads) + in (TxBulk replies), from a saved transcript, as rate.bytes counts them. */
const bulkBytesOf = text => JSON.parse(text).transcript.reduce((n, e) => n + ((e.dir === 'out' && e.op === 'RxBulkTransfer') || (e.dir === 'in' && e.op === 'TxBulkTransfer' && e.len > 4) ? e.len - 4 : 0), 0);

test('verify: lists and reads back every file under its own hold and marker; nothing written, assigned or selected; mode and rate', async () => {
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const t = installedMock(sound);
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const steps = [];
  const { r, e } = await x.verify(sound, { onStep: s => steps.push(s) });
  assert.equal(e, undefined, e?.message);
  assert.equal(r.ok, true);
  const all = [joinPath('/Presets/Bass', plan.preset.name), ...plan.wavs.map(w => joinPath(plan.poolDir, w.name))];
  assert.deepEqual(r.verified, all, 'the preset first, then every sample');
  assert.deepEqual(opened(t), [VERSION_PATH, ...all], 'the content version first, then each file opened for reading once, nothing else');
  assert.deepEqual(fileMutations(t), [], 'no write, mkdir, delete or ProcessRx');
  assert.deepEqual(appSets(t), [], 'no assign, no select, no other app SET');
  assert.equal(count(t, GET, 0x03, 0x000f), 0, 'no battery read: it only reads files');
  assert.deepEqual(x.h.calls.map(c => [c.reason, !!c.opts.forHealthCheck, c.requestsBefore]), [[VERIFY_HOLD_REASON, false, 0]]);
  assert.deepEqual(x.h.releases.map(c => [c.stopped, c.settleMs, c.requestsAt]), [[null, 0, t.requests.length]]);
  // the marker: kind 'verify' (a read can leave a file open), cleared after a clean run
  assert.equal(x.marks.length, 2);
  assert.deepEqual(Object.keys(x.marks[0][1]), ['kind', 'presetName', 'startedAt']);
  assert.equal(x.marks[0][1].kind, 'verify');
  assert.equal(x.marks[0][1].presetName, plan.preset.name);
  assert.deepEqual(x.marks[1], ['clear']);
  // Artiphon Connect: before the hold, then before each of the 10 read-backs
  assert.equal(x.connectCalls(), 1 + 10);
  assert.equal(x.saved.length, 1);
  assert.match(x.saved[0].file, /^app-verify-.*\.json$/);
  assert.equal(JSON.parse(x.saved[0].text).test, 'app-verify');
  assert.equal(r.transcript.savedAs, x.saved[0].file);
  assert.equal(r.mode, 'control', 'the mode after the release');
  assert.equal(r.rate.bytes, bulkBytesOf(x.saved[0].text), 'bulk bytes out + in');
  assert.ok(r.rate.bytes > plan.totalBytes);
  assert.equal(r.rate.ms, r.transcript.ms, 'the session\'s own time');
  assert.equal(x.tr.stopped, null);
  assert.equal(x.tr.stopInfo, null);
  assert.equal(x.tr.busy, false);
  // progress: the read-backs as "Checking ...", then done
  assert.deepEqual(steps.filter(s => s.phase === 'verify').map(s => s.label), ['Checking the settings file', ...plan.wavs.map((w, k) => `Checking sound file ${k + 1} of 9`)]);
  assert.ok(steps.every(s => s.bytesTotal === plan.totalBytes && s.file.n === 10));
  assert.equal(steps.at(-1).phase, 'done');
  // A sound that is already the Bass is checked all the same (the load's "already your Bass" rule is not here).
  t.regs.bassName = 'TESTSND';
  assert.equal((await x.verify(sound)).e, undefined);
});

test('verify: the confirmation is exactly { kind: verify, presetName, at }, used once; refused while busy or latched; the gate first', async () => {
  const sound = makeSound();
  const t = installedMock(sound);
  const x = await harness({ t });
  const plan = x.tr.planSound(sound);
  const now = x.clock;
  const ok = { kind: 'verify', presetName: plan.preset.name, at: now };
  for (const c of [undefined, null, {}, { ...ok, kind: 'load' }, { kind: 'load', presetName: plan.preset.name, at: now }, { ...ok, totalBytes: plan.totalBytes },
    { kind: 'verify', at: now }, { ...ok, at: now - CONSENT_MAX_MS - 1 }, { ...ok, at: now + 1 }, { ...ok, presetName: 'Other_00000000000000000000000000000000.artipreset' }]) {
    const { e } = await settle(x.tr.verifyOnOrba(sound, { consent: c, expectedVersion: V }));
    assert.match(e.message, /^refused: .*nothing was sent/, JSON.stringify(c));
  }
  // and a load or install confirmation for the same sound is not one for a check
  assert.match((await settle(x.tr.loadAfterVerify(sound, { consent: { ...ok }, expectedVersion: V }))).e.message, /^refused: no confirmation for this/);
  // the template gate refuses before the confirmation is looked at
  assert.match((await settle(x.tr.verifyOnOrba(makeSound({ edit: t2 => `${t2} ` }), { consent: ok, expectedVersion: V }))).e.message, /^refused: this preset does not match the Bass template/);
  assert.equal(t.requests.length, 0);
  assert.equal(x.h.calls.length, 0);
  assert.equal(x.connectCalls(), 0);
  // exactly 2 minutes old still counts, once
  const edge = { ...ok, at: now - CONSENT_MAX_MS };
  assert.equal((await settle(x.tr.verifyOnOrba(sound, { consent: edge, expectedVersion: V }))).e, undefined);
  assert.match((await settle(x.tr.verifyOnOrba(sound, { consent: edge, expectedVersion: V }))).e.message, /already used/);

  // busy: one run at a time, whichever kind
  const first = x.verify(sound);
  assert.equal(x.tr.busy, true);
  assert.match((await x.verify(sound)).e.message, /another sound transfer is still running/);
  assert.match((await x.load(sound)).e.message, /another sound transfer is still running/);
  assert.equal((await first).e, undefined);
  assert.equal(x.tr.busy, false);

  // latched by an earlier stop: refused before the port is taken
  const y = await harness({ t: installedMock(sound) });
  y.t.fault(isAssign, { mode: 'drop-reply' });
  assert.ok((await y.load(sound)).e);
  const calls = y.h.calls.length, sent = y.t.requests.length;
  const { e } = await y.verify(sound);
  assert.equal(e.message, 'refused: Loading TESTSND stopped early: the Orba stopped answering. Nothing was sent. Press Check the Orba first.');
  assert.equal(y.h.calls.length, calls);
  assert.equal(y.t.requests.length, sent);
});

test('verify: the first file missing or different is named; nothing is read after it; not a stop', async () => {
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const presetPath = joinPath('/Presets/Bass', plan.preset.name);
  const wav = k => joinPath(plan.poolDir, plan.wavs[k].name);
  const flip = bytes => { const d = Uint8Array.from(bytes); d[100] ^= 1; return d; };
  const cases = [
    ['preset missing', t => t.fs.remove('/Presets/Bass', plan.preset.name), { path: presetPath, kind: 'missing' }, [], 0],
    ['preset differs', t => t.fs.addFile('/Presets/Bass', plan.preset.name, flip(plan.preset.bytes)), { path: presetPath, kind: 'differs' }, [presetPath], 0],
    ['pool folder missing', t => t.fs.getDir(USER_POOLS).children.delete(plan.poolFolder.toLowerCase()), { path: plan.poolDir, kind: 'missing' }, [presetPath], 1],
    ['sample 4 missing', t => t.fs.remove(plan.poolDir, plan.wavs[4].name), { path: wav(4), kind: 'missing' }, [presetPath, wav(0), wav(1), wav(2), wav(3)], 5],
    ['sample 2 differs', t => t.fs.addFile(plan.poolDir, plan.wavs[2].name, flip(plan.wavs[2].bytes)), { path: wav(2), kind: 'differs' }, [presetPath, wav(0), wav(1), wav(2)], 3],
  ];
  for (const [label, spoil, problem, reads, verifiedCount] of cases) {
    const t = installedMock(sound);
    spoil(t);
    const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
    const { r, e } = await x.verify(sound);
    assert.ok(e, label);
    assert.equal(e.kind, undefined, `${label}: not a refusal or a lost reply`);
    assert.deepEqual(r.firstProblem, problem, label);
    assert.equal(r.verified.length, verifiedCount, label);
    assert.deepEqual(opened(t), [VERSION_PATH, ...reads], `${label}: the content version first; no extra reads after the first problem`);
    assert.equal(r.mode, 'control', label);
    assert.ok(r.rate && typeof r.rate.bytes === 'number', label);
    assert.match(r.transcript.savedAs, /^app-verify-/, label);
    assert.equal(r.stopped, null, label);
    assert.equal(x.tr.stopped, null, `${label}: a difference is not a stop`);
    assert.equal(x.tr.stopInfo, null, label);
    assert.equal(x.marker, null, `${label}: the marker is cleared`);
    assert.deepEqual(x.h.releases.map(c => c.stopped), [null], label);
    assert.deepEqual(appSets(t), [], label);
    assert.deepEqual(Object.keys(r).sort(), ['contentVersion', 'firstProblem', 'mode', 'rate', 'stopped', 'transcript', 'verified'], label);
    assert.equal(r.contentVersion, V, label);
  }
});

test('verify: a lost reply mid-read latches as "Checking <title> on the Orba stopped early"; stopInfo; Check the Orba needs 10 s and a replug', async () => {
  const sound = makeSound();
  const t = installedMock(sound);
  const x = await harness({ t });
  let n = 0;
  t.fault(p => isCmd(p, GET, 0x01, 0x0010) && ++n === 30, { mode: 'drop-reply' });   // a TxBulk pull during a read-back
  const { r, e } = await x.verify(sound);
  assert.match(e.message, /TxBulkTransfer: no reply/);
  assert.equal(e.kind, 'timeout');
  assert.equal(r.firstProblem, null, 'not a missing or different file');
  assert.equal(r.stopped, 'a file may still be open on the Orba');
  assert.equal(x.tr.stopped, 'Checking TESTSND on the Orba stopped early: a file may still be open on the Orba.');
  assert.deepEqual(x.h.releases.map(c => [c.stopped, c.settleMs]), [['a file may still be open on the Orba', 10000]]);
  assert.notEqual(x.marker, null, 'the verify marker stays until Check the Orba passes');
  assert.equal(x.marker.kind, 'verify');
  assert.deepEqual(fileMutations(t), []);
  assert.ok(isCmd(t.requests.at(-1), GET, 0x01, 0x0010), 'nothing at all after the lost reply (no Close, no last look)');
  // stopInfo: a frozen copy
  const info = x.tr.stopInfo;
  assert.deepEqual(info, { kind: 'verify', endedAt: x.clock, fileMayBeOpen: true, reconnected: false });
  assert.ok(Object.isFrozen(info));
  assert.notEqual(x.tr.stopInfo, info, 'a new copy each time');
  // every later run is refused by the latch
  for (const go of [() => x.install(makeSound({ seed: 2 })), () => x.load(sound), () => x.verify(sound)]) {
    assert.match((await go()).e.message, /^refused: Checking TESTSND on the Orba stopped early: .* Press Check the Orba first\.$/);
  }
  x.advance(CHECK_WAIT_MS);
  assert.equal((await x.check()).e.message, `refused: ${UNPLUG_FIRST}`);
  t.openFile = null;              // the replug: the simulated Orba no longer has the read open
  x.tr.noteReconnected();
  assert.deepEqual(x.tr.stopInfo, { ...info, reconnected: true });
  assert.equal(info.reconnected, false, 'the copy handed out earlier does not change');
  const c = await x.check();
  assert.equal(c.e, undefined, c.e?.message);
  assert.equal(x.tr.stopped, null);
  assert.equal(x.tr.stopInfo, null);
  assert.equal(x.marker, null);
  assert.equal((await x.verify(sound)).e, undefined);
});

test('verify: every file read back, then the Orba does not answer the reads after it -> stopped and latched, not a pass', async () => {
  const sound = makeSound();
  const x = await harness({ t: installedMock(sound), releaseValue: { mode: 'observe', modeReason: NO_ANSWER_AFTER_TRANSFER } });
  const { r, e } = await x.verify(sound);
  assert.equal(e.message, 'the Orba did not answer after the sound was checked');
  assert.equal(e.kind, 'timeout');
  assert.equal(r.verified.length, 10, 'every file was byte-identical');
  assert.equal(r.firstProblem, null);
  assert.equal(r.mode, 'observe');
  assert.equal(r.stopped, 'the Orba did not answer after it');
  assert.equal(x.tr.stopped, 'Checking TESTSND on the Orba stopped early: the Orba did not answer after it.');
  assert.deepEqual(x.tr.stopInfo, { kind: 'verify', endedAt: x.clock, fileMayBeOpen: false, reconnected: false });
  assert.notEqual(x.marker, null);
});

test('a verify marker left by a run that never finished: its own words at start; a file may be open, so Check the Orba needs a replug', async () => {
  const x = await harness({ marker: { kind: 'verify', presetName: 'TESTSND_1f000000000000000000000000000000.artipreset', startedAt: '2026-11-30T12:00:00.000Z' } });
  assert.equal(LEFTOVER_VERIFY, 'The app was closed while a sound was being checked on the Orba.');
  assert.equal(x.tr.stopped, LEFTOVER_VERIFY);
  assert.deepEqual(x.tr.stopInfo, { kind: 'verify', endedAt: x.clock, fileMayBeOpen: true, reconnected: false });
  assert.match((await x.verify(makeSound())).e.message, /^refused: The app was closed while a sound was being checked on the Orba\. Nothing was sent\./);
  x.advance(CHECK_WAIT_MS);
  assert.equal((await x.check()).e.message, `refused: ${UNPLUG_FIRST}`);
  x.tr.noteReconnected();
  assert.equal((await x.check()).e, undefined);
  assert.equal(x.tr.stopped, null);
  // an install marker or an unreadable one keeps the send wording, a load marker says load (below);
  // the kind is passed on (or 'unknown')
  for (const [m, kind] of [[{ kind: 'install', presetName: 'X', startedAt: 'then' }, 'install'], [{ odd: 1 }, 'unknown']]) {
    const y = await harness({ marker: m });
    assert.equal(y.tr.stopped, LEFTOVER_STOP, kind);
    assert.equal(y.tr.stopInfo.kind, kind);
    assert.equal(y.tr.stopInfo.fileMayBeOpen, true);
  }
});

test('a load marker left by a run that never finished is worded as a load, not a send; the same recovery (10 s, an unplug, Check the Orba)', async () => {
  const x = await harness({ marker: { kind: 'load', presetName: 'TESTSND_1f000000000000000000000000000000.artipreset', startedAt: '2026-11-30T12:00:00.000Z' } });
  assert.equal(LEFTOVER_LOAD, 'The app was closed while a sound was being loaded on the Orba.');
  assert.equal(x.tr.stopped, LEFTOVER_LOAD);
  assert.notEqual(LEFTOVER_LOAD, LEFTOVER_STOP);
  assert.doesNotMatch(x.tr.stopped, /being sent/);
  assert.deepEqual(x.tr.stopInfo, { kind: 'load', endedAt: x.clock, fileMayBeOpen: true, reconnected: false });
  const sound = makeSound();
  for (const go of [() => x.install(sound), () => x.load(sound)]) {
    assert.match((await go()).e.message, /^refused: The app was closed while a sound was being loaded on the Orba\. Nothing was sent\. Press Check the Orba first\./);
  }
  x.advance(CHECK_WAIT_MS);
  assert.equal((await x.check()).e.message, `refused: ${UNPLUG_FIRST}`);
  x.tr.noteReconnected();
  assert.equal((await x.check()).e, undefined);
  assert.equal(x.tr.stopped, null);
  assert.equal(x.marker, null);
});

test('stopInfo: null until a stop; the kind of the run that stopped (a stopped check keeps what the earlier stop knew)', async () => {
  const x = await harness();
  assert.equal(x.tr.stopInfo, null);
  const sound = makeSound();
  x.t.fault(isClose, { mode: 'drop-reply', times: 2 });
  assert.ok((await x.install(sound)).e);
  assert.deepEqual(x.tr.stopInfo, { kind: 'install', endedAt: x.clock, fileMayBeOpen: true, reconnected: false });
  x.advance(CHECK_WAIT_MS);
  x.tr.noteReconnected();
  x.t.fault(p => isCmd(p, GET, 0x03, 0x001b), { mode: 'drop-reply' });
  assert.ok((await x.check()).e);
  assert.deepEqual(x.tr.stopInfo, { kind: 'check', endedAt: x.clock, fileMayBeOpen: true, reconnected: true });
  x.advance(CHECK_WAIT_MS);
  assert.equal((await x.check()).e, undefined);
  assert.equal(x.tr.stopInfo, null);
});

test('install and load results carry the mode after the release and the rate (bulk bytes out + in, session ms), on a pass and a failure', async () => {
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const x = await harness({ releaseValue: { mode: 'control', modeReason: '' } });
  const inst = await x.install(sound);
  assert.equal(inst.e, undefined, inst.e?.message);
  assert.equal(inst.r.mode, 'control');
  assert.equal(inst.r.rate.bytes, bulkBytesOf(x.saved.at(-1).text));
  assert.ok(inst.r.rate.bytes > 2 * plan.totalBytes, 'written and read back');
  assert.equal(inst.r.rate.ms, inst.r.r.transcript.ms);
  const ld = await x.load(sound);
  assert.equal(ld.e, undefined, ld.e?.message);
  assert.equal(ld.r.mode, 'control');
  assert.equal(ld.r.rate.bytes, bulkBytesOf(x.saved.at(-1).text));
  assert.equal(ld.r.rate.ms, ld.r.transcript.ms);
  // failures carry them in .details
  const t = installedMock(sound);
  t.regs.bassName = 'testsnd';
  const y = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const bad = await y.load(sound);
  assert.match(bad.e.message, /already your Bass sound/);
  assert.equal(bad.r.mode, 'control');
  assert.equal(bad.r.rate.bytes, bulkBytesOf(y.saved.at(-1).text));
  const z = await harness({ releaseValue: { mode: 'observe', modeReason: NO_ANSWER_AFTER_TRANSFER } });
  const st = await z.install(sound);
  assert.equal(st.r.mode, 'observe');
  assert.ok(st.r.rate.bytes > 0);
});

// ---- (m) Artiphon Connect --------------------------------------------------------------------------------------------
test('Artiphon Connect open before the run -> refused, the port is never taken', async () => {
  const x = await harness({ connect: () => 'Artiphon Connect is open. Close it, then try again.' });
  const sound = makeSound();
  for (const go of [() => x.install(sound), () => x.load(sound), () => x.check()]) {
    const { e } = await go();
    assert.equal(e.message, 'refused: Artiphon Connect is open. Close it, then try again. Nothing was sent.');
  }
  assert.equal(x.t.requests.length, 0);
  assert.equal(x.h.calls.length, 0);
  assert.deepEqual(x.marks, []);
  const y = await harness({ connect: () => { throw new Error('IPC gone'); } });
  const { e } = await y.install(sound);
  assert.match(e.message, /^refused: The Artiphon Connect check did not work \(IPC gone\)/);
  assert.equal(y.h.calls.length, 0);
});

test('Artiphon Connect opened during the run -> stopped before the next write or read-back; nothing more is sent; latched', async () => {
  let sentAtStop = null;
  // calls: 1 before the hold, 2-3 the mkdirs, 4 the first WAV, 5 the second WAV
  const x = await harness({ connect: (n, t) => { if (n < 5) return null; sentAtStop ??= t.requests.length; return 'Artiphon Connect is open. Close it, then try again.'; } });
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  const { r, e } = await x.install(sound);
  assert.equal(e.message, 'Stopped: Artiphon Connect was opened.');
  assert.equal(e.kind, 'connect');
  assert.equal(x.t.requests.length, sentAtStop, 'not one frame after Connect was seen (no cleanup, no last look)');
  assert.deepEqual(mutations(x.t).filter(m => m[0] === 'write'), [['write', joinPath(plan.poolDir, plan.wavs[0].name)]]);
  assert.equal(r.stopped, 'Artiphon Connect was opened');
  assert.equal(x.tr.stopped, 'Sending TESTSND stopped early: Artiphon Connect was opened.');
  assert.deepEqual(x.h.releases.map(c => c.stopped), ['Artiphon Connect was opened']);

  // the same during a load: before a read-back, so nothing is loaded
  const t2 = installedMock(sound);
  const y = await harness({ t: t2, connect: n => (n < 4 ? null : 'Artiphon Connect is open. Close it, then try again.') });
  const l = await y.load(sound);
  assert.equal(l.e.message, 'Stopped: Artiphon Connect was opened.');
  assert.deepEqual(appSets(t2), []);
  assert.match(y.tr.stopped, /^Loading TESTSND stopped early: Artiphon Connect was opened\.$/);
});

test('round 3: a Connect check that cannot run part way stops the run the same way, never as "Artiphon Connect was opened"', async () => {
  // main.js's words when tasklist fails or times out, and this file's own when the IPC itself fails.
  const UNCHECKED = 'This app could not check whether Artiphon Connect is open. Close Connect if it is open, then try again.';
  let sentAtStop = null;
  const x = await harness({ connect: (n, t) => { if (n < 5) return null; sentAtStop ??= t.requests.length; return UNCHECKED; } });
  const sound = makeSound();
  const { r, e } = await x.install(sound);
  assert.equal(e.message, 'Stopped: the app could not check whether Artiphon Connect is open.');
  assert.equal(e.kind, 'connect', 'as a Connect stop: nothing more is sent (no cleanup, no last look)');
  assert.equal(x.t.requests.length, sentAtStop);
  assert.equal(r.stopped, 'the app could not check whether Artiphon Connect is open');
  assert.equal(x.tr.stopped, 'Sending TESTSND stopped early: the app could not check whether Artiphon Connect is open.');
  assert.deepEqual(x.h.releases.map(c => c.stopped), ['the app could not check whether Artiphon Connect is open']);
  // The same during a load (before a read-back: nothing is loaded), and when the check IPC throws.
  const t2 = installedMock(sound);
  const y = await harness({ t: t2, connect: n => { if (n < 4) return null; throw new Error('IPC gone'); } });
  const l = await y.load(sound);
  assert.equal(l.e.message, 'Stopped: the app could not check whether Artiphon Connect is open.');
  assert.deepEqual(appSets(t2), []);
  assert.equal(y.tr.stopped, 'Loading TESTSND stopped early: the app could not check whether Artiphon Connect is open.');
  assert.deepEqual(CONNECT_STOP, { open: 'Artiphon Connect was opened', unchecked: 'the app could not check whether Artiphon Connect is open' });
});

// ---- (n) Check the Orba ---------------------------------------------------------------------------------------------
test('Check the Orba: read-only GETs under the hold; a lost reply keeps the latch; it clears only when everything answered', async () => {
  // no latch: a plain check is allowed and changes nothing
  let x = await harness();
  let c = await x.check();
  assert.equal(c.e, undefined, c.e?.message);
  assert.deepEqual(x.t.requests.filter(p => p[0] === SET), []);
  assert.ok(x.t.requests.every(p => p[0] === GET && p[1] === 0x03), 'only state GETs');
  assert.deepEqual(x.h.calls.map(k => [k.reason, k.opts.forHealthCheck]), [['Checking the Orba', true]]);
  assert.deepEqual(x.marks, [['clear']], 'no marker of its own; it only clears');

  // a lost reply during the check: latched, released with a stop, the 10 s start again
  x = await harness();
  x.t.fault(p => isCmd(p, GET, 0x03, 0x001b), { mode: 'drop-reply' });
  c = await x.check();
  assert.match(c.e.message, /no reply/);
  assert.equal(x.tr.stopped, 'Checking the Orba stopped early: the Orba stopped answering.');
  assert.deepEqual(x.h.releases.map(k => k.stopped), ['the Orba stopped answering']);
  const { e } = await x.install(makeSound());
  assert.match(e.message, /Press Check the Orba first/);
  c = await x.check();
  assert.match(c.e.message, /wait 10 more seconds/);
  x.advance(CHECK_WAIT_MS);
  c = await x.check();
  assert.equal(c.e, undefined, c.e?.message);
  assert.equal(x.tr.stopped, null);

  // the hold reports that control did not come back -> the latch stays
  x = await harness({ marker: { kind: 'install', presetName: 'X', startedAt: 'then' }, releaseValue: { mode: 'observe' } });
  x.advance(CHECK_WAIT_MS);
  x.tr.noteReconnected();
  c = await x.check();
  assert.match(c.e.message, /control did not come back/);
  assert.equal(x.tr.stopped, LEFTOVER_STOP);
  assert.notEqual(x.marker, null);

  // the hold refuses (the Orba is busy, not connected, ...) -> refused, nothing sent
  x = await harness({ holdRefuse: 'The Orba is not connected' });
  c = await x.check();
  assert.equal(c.e.message, 'The Orba is not connected');
  assert.equal(x.t.requests.length, 0);
});

// ---- (o) a run that never finished ----------------------------------------------------------------------------------
test('a marker left by a run that never finished: latched at start; Check the Orba needs 10 s and an unplug, then clears it', async () => {
  const x = await harness({ marker: { kind: 'install', presetName: 'TESTSND_1f000000000000000000000000000000.artipreset', startedAt: '2026-11-29T12:00:00.000Z' } });
  assert.equal(x.tr.stopped, LEFTOVER_STOP);
  assert.equal(LEFTOVER_STOP, 'The app was closed or reloaded while a sound was being sent.');
  const sound = makeSound();
  for (const go of [() => x.install(sound), () => x.load(sound)]) assert.match((await go()).e.message, /closed or reloaded/);
  let c = await x.check();
  assert.match(c.e.message, /wait 10 more seconds/);
  x.advance(CHECK_WAIT_MS);
  c = await x.check();
  assert.equal(c.e.message, `refused: ${UNPLUG_FIRST}`);
  assert.equal(x.t.requests.length, 0);
  x.tr.noteReconnected();
  c = await x.check();
  assert.equal(c.e, undefined, c.e?.message);
  assert.equal(x.marker, null);
  assert.equal(x.tr.stopped, null);
  assert.equal((await x.install(sound)).e, undefined);

  // a marker that cannot be read counts as one
  const y = await harness({ hostOver: { connectCheck: async () => null, saveTranscript: async () => {}, transferState: { get: async () => { throw new Error('bad json'); }, set: async () => {}, clear: async () => {} } } });
  assert.equal(y.tr.stopped, LEFTOVER_STOP);
});

// ---- the run rules -----------------------------------------------------------------------------------------------
test('runs: refused without a full host or hold, before init, and while another run is busy', async () => {
  const sound = makeSound();
  const full = () => ({ connectCheck: async () => null, saveTranscript: async () => {}, transferState: { get: async () => null, set: async () => {}, clear: async () => {} } });
  for (const drop of ['connectCheck', 'saveTranscript', 'transferState.get', 'transferState.set', 'transferState.clear']) {
    const host = full();
    const [a, b] = drop.split('.');
    if (b) delete host[a][b]; else delete host[a];
    const x = await harness({ hostOver: host });
    const { e } = await x.install(sound);
    assert.match(e.message, new RegExp(`^refused: the app is not set up for sound transfers \\(no host\\.${drop.replace('.', '\\.')}\\)`));
    assert.equal(x.t.requests.length, 0);
    assert.equal(x.h.calls.length, 0);
  }
  const t = mock();
  const noHold = createSoundTransfer({ host: full(), now: () => 1 });
  await noHold.init();
  assert.match((await settle(noHold.healthCheck({ consent: { kind: 'check', at: 1 } }))).e.message, /no device hold/);

  const y = await harness({ noInit: true, t });
  assert.match((await y.install(sound)).e.message, /has not started up yet/);
  await y.tr.init();
  const first = y.install(sound);
  assert.equal(y.tr.busy, true, 'busy at once');
  const second = await y.load(sound);
  assert.match(second.e.message, /another sound transfer is still running/);
  const third = await y.check();
  assert.match(third.e.message, /another sound transfer is still running/);
  assert.equal((await first).e, undefined);
  assert.equal(y.tr.busy, false);
  assert.equal(y.h.calls.length, 1);
});

test('the held transport: every request goes out with retries 0 and no priority, exactly as the session sends it', async () => {
  const t = mock();
  const seen = [];
  const hold = async () => ({
    transport: { request: (p, o) => { seen.push(o); return t.request(p, o); } },
    release: async () => {},
  });
  const host = { connectCheck: async () => null, saveTranscript: async () => {}, transferState: { get: async () => null, set: async () => {}, clear: async () => {} } };
  const tr = createSoundTransfer({ hold, host, sessionOptions: { timeoutMs: 60 }, sleep: async () => {}, now: () => 5000 });
  await tr.init();
  const sound = makeSound();
  const plan = tr.planSound(sound);
  await tr.installAndVerify(sound, { consent: { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: 5000 }, expectedVersion: V });
  assert.equal(seen.length, t.requests.length);
  assert.ok(seen.every(o => o.retries === 0 && o.timeout === 60 && !('priority' in o)), JSON.stringify(seen[0]));
});

test('hold reasons fit the mode box (28 characters at most)', () => {
  assert.deepEqual(HOLD_REASONS, { install: 'Sending a sound to the Orba', load: 'Loading a sound on the Orba', check: 'Checking the Orba', list: 'Listing what is on the Orba', remove: 'Removing a sound' });
  for (const r of Object.values(HOLD_REASONS)) assert.ok(r.length <= 28, r);
  // The check of a sound has its own reason, outside HOLD_REASONS (which stays as pinned above).
  assert.equal(VERIFY_HOLD_REASON, 'Checking a sound on the Orba');
  assert.ok(VERIFY_HOLD_REASON.length <= 28);
  assert.ok(!Object.values(HOLD_REASONS).includes(VERIFY_HOLD_REASON));
});

// ---- (B1) the content version, read first in every held run but Check the Orba; the listing ------------------------
const isOpenWrite = p => isCmd(p, SET, 0x09, 0x0001);
const VERSION_FAULTS = [
  ['another version', { expectedVersion: 'a'.repeat(40) }, null, /^refused: the content version of your Orba is not the one this app knows; nothing was written or loaded$/],
  ['no version known', { expectedVersion: null }, null, /^refused: this app does not know the content version of your Orba yet; nothing was written or loaded$/],
  ['the file is not there', {}, t => t.fs.remove(VERSION_FILE.dir, VERSION_FILE.name), /^refused: the content version of your Orba could not be read; nothing was written or loaded$/],
  ['not plain text', {}, t => t.fs.addFile(VERSION_FILE.dir, VERSION_FILE.name, Uint8Array.from([0, 1, 2, 0xff])), /^refused: the content version of your Orba could not be read; nothing was written or loaded$/],
];

test('B1: install, load and check of a sound read the content version first (step 1, the first file opened); Check the Orba never reads it', async () => {
  const sound = makeSound();
  for (const kind of ['install', 'load', 'verify']) {
    const t = kind === 'install' ? mock() : installedMock(sound);
    const x = await harness({ t });
    const { r, e } = await x[kind](sound);
    assert.equal(e, undefined, `${kind}: ${e?.message}`);
    const firstFileOp = t.requests.findIndex(p => p[0] === SET && p[1] === 0x09);
    assert.ok(firstFileOp >= 0 && isOpenRead(t.requests[firstFileOp]), kind);
    assert.equal(opened(t)[0], VERSION_PATH, `${kind}: the content version is the first file opened`);
    assert.equal(opened(t).filter(f => f === VERSION_PATH).length, 1, `${kind}: read once`);
    const saved = JSON.parse(x.saved.at(-1).text);
    assert.equal(saved.result.steps[0].label, VERSION_STEP, `${kind}: the first step`);
    assert.equal(saved.result.contentVersion, V, kind);
    assert.equal((r.contentVersion ?? r.r?.contentVersion), V, `${kind}: the result carries the version read`);
  }
  const x = await harness();
  assert.equal((await x.check()).e, undefined);
  assert.deepEqual(opened(x.t), [], 'Check the Orba stays minimal: no file read');
  assert.ok(!x.logs.some(l => /content version/.test(l)));
});

test('B1: a version that differs, is unknown or cannot be read stops install, load and check before any write, assign or select; a refusal, no latch', async () => {
  const sound = makeSound();
  for (const kind of ['install', 'load', 'verify']) {
    for (const [label, opts, spoil, msg] of VERSION_FAULTS) {
      const t = kind === 'install' ? mock() : installedMock(sound);
      if (spoil) spoil(t);
      const x = await harness({ t });
      const { r, e } = await x[kind](sound, opts);
      const what = `${kind}, ${label}`;
      assert.ok(e, what);
      assert.match(e.message, msg, what);
      assert.equal(e.kind, 'version', what);
      assert.deepEqual(opened(t), [VERSION_PATH], `${what}: nothing read after the version`);
      assert.equal(t.requests.filter(isOpenWrite).length, 0, `${what}: no OpenForWrite`);
      assert.deepEqual(fileMutations(t), [], `${what}: no write, mkdir, delete or ProcessRx`);
      assert.equal(t.requests.filter(isAssign).length + t.requests.filter(isSelect).length, 0, `${what}: no assign, no select`);
      assert.deepEqual(appSets(t), [], `${what}: no app SET`);
      assert.equal(count(t, GET, 0x03, 0x000f), 0, `${what}: not even the battery`);
      assert.equal(x.tr.stopped, null, `${what}: a refusal is not a stop`);
      assert.equal(x.tr.stopInfo, null, what);
      assert.equal(x.marker, null, `${what}: the marker is cleared`);
      assert.deepEqual(x.h.releases.map(c => c.stopped), [null], what);
      if (kind === 'load') assert.equal(r.assignSent, false, what);
      if (kind === 'install') assert.deepEqual(r.onOrba, [], `${what}: nothing of it on the Orba`);
      if (kind === 'verify') assert.equal(r.firstProblem, null, `${what}: no file named as the problem`);
      if (!spoil) { const ok = await x[kind](sound); assert.equal(ok.e, undefined, `${what}: then with the version read: ${ok.e?.message}`); }
    }
  }
});

test('B1: a lost reply while the version is read is a stop: latched, nothing after it', async () => {
  const sound = makeSound();
  const t = installedMock(sound);
  const x = await harness({ t });
  let pulls = 0;
  t.fault(p => isCmd(p, GET, 0x01, 0x0010) && ++pulls === 1, { mode: 'drop-reply' });
  const { e } = await x.load(sound);
  assert.match(e.message, /no reply/);
  assert.equal(x.tr.stopped, 'Loading TESTSND stopped early: a file may still be open on the Orba.');
  assert.equal(t.requests.filter(isAssign).length, 0);
  assert.deepEqual(fileMutations(t), []);
});

/** A My sounds row for the listing: the PC copy's settings file. */
const rowOf = (sound, id = sound.title) => ({ id, presetName: sound.presetName, presetBytes: sound.presetBytes });

test('listOnOrba: the version first, then /Presets/Bass, /SamplePools, /SamplePools/User and the folders of the rows that are there; all, some, none, odd', async () => {
  const a = makeSound({ stem: 'ALLHERE', seed: 1 }), b = makeSound({ stem: 'SOMEHERE', seed: 2 }), c = makeSound({ stem: 'NOTHERE', seed: 3 });
  const d = makeSound({ stem: 'EXTRA', seed: 4 }), f = makeSound({ stem: 'CHANGED', seed: 5 });
  const t = installedMock(a);
  const add = s => { const p = planUserPresetInstall(s); for (const w of p.wavs) t.fs.addFile(p.poolDir, w.name, w.bytes); t.fs.addFile(p.presetDir, p.preset.name, p.preset.bytes); return p; };
  const pb = add(b), pd = add(d), pf = add(f);
  t.fs.remove(pb.poolDir, pb.wavs[3].name);
  t.fs.addFile(pd.poolDir, 'stray.wav', testWav(480, 7));
  const flipped = Uint8Array.from(pf.preset.bytes); flipped[100] ^= 1;
  t.fs.addFile(pf.presetDir, pf.preset.name, flipped);
  t.fs.addFile(`${USER_POOLS}/Other_${'9'.repeat(32)}`, `Other0_${'8'.repeat(32)}.wav`, testWav(480, 9));
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const steps = [];
  const { r, e } = await x.list([rowOf(a), rowOf(b), rowOf(c), rowOf(d), rowOf(f), { id: 'nofile', presetName: 'Gone_0123456789abcdef0123456789abcdef.artipreset', presetBytes: null }], { onStep: s => steps.push(s) });
  assert.equal(e, undefined, e?.message);
  assert.equal(r.ok, true);
  assert.equal(r.version, V, 'the version is recorded');
  assert.equal(r.complete, true);
  assert.equal(r.mode, 'control');
  const n = planUserPresetInstall(a).wavs.length + 1;
  assert.deepEqual(r.rows.map(x2 => [x2.id, x2.result, x2.found ?? null, x2.of ?? null]), [
    ['ALLHERE', 'all', n, n], ['SOMEHERE', 'some', n - 1, n], ['NOTHERE', 'none', 0, n], ['EXTRA', 'odd', n, n], ['CHANGED', 'odd', n, n], ['nofile', null, null, null],
  ]);
  assert.equal(r.rows[3].extra, 1);
  assert.equal(r.rows[4].crcDiffers, true);
  assert.equal(r.rows[5].why, 'the PC copy could not be read');
  assert.equal(r.unnamedFolders, 1, 'one user sound folder no row names');
  const saved = JSON.parse(x.saved.at(-1).text);
  assert.deepEqual(saved.result.steps.map(s => s.label), [VERSION_STEP, 'list /Presets/Bass', 'list /SamplePools', `list ${USER_POOLS}`,
    `list ${planUserPresetInstall(a).poolDir}`, `list ${pb.poolDir}`, `list ${pd.poolDir}`, `list ${pf.poolDir}`,
    'list /Presets', 'list /Presets/Drum', 'list /Presets/Chord', 'list /Presets/Lead'], 'NOTHERE\'s folder is not there, so it is not listed; then every part folder (Bass is listed already)');
  // Feedback 2026-12-08: every sound file in each part folder, so the Sounds screen offers what is really there.
  assert.deepEqual(Object.keys(r.presets), ['drum', 'bass', 'chord', 'lead']);
  for (const p of [a, b, d, f]) assert.ok(r.presets.bass.includes(planUserPresetInstall(p).preset.name), p.title);
  assert.ok(!r.presets.bass.includes(planUserPresetInstall(c).preset.name), 'NOTHERE is not there');
  for (const k of ['drum', 'chord', 'lead']) assert.deepEqual(r.presets[k], presetNamesOf(t.fs.list(`/Presets/${k[0].toUpperCase()}${k.slice(1)}`)), k);
  assert.deepEqual(opened(t), [VERSION_PATH], 'names only: no file is read but the version');
  assert.match(x.saved.at(-1).file, /^app-list-/);
  assert.deepEqual(x.h.calls.map(k => k.reason), ['Listing what is on the Orba']);
  assert.equal(steps.at(-1).phase, 'done');
});

test('listOnOrba: read-only (no write, mkdir, delete, assign, select or app SET), no marker, any version; the confirmation is { kind: list, at }, once', async () => {
  const sound = makeSound();
  for (const expectedVersion of [undefined, null, 'b'.repeat(40)]) {
    const t = installedMock(sound);
    const x = await harness({ t });
    const { r, e } = await x.list([rowOf(sound)], { expectedVersion });
    assert.equal(e, undefined, e?.message);
    assert.equal(r.version, V, 'never refused: it only records the version');
    assert.deepEqual(fileMutations(t), []);
    assert.deepEqual(appSets(t), []);
    assert.equal(t.requests.filter(isOpenWrite).length, 0);
    const sets = t.requests.filter(p => p[0] === SET);
    assert.ok(sets.every(p => isOpenRead(p) || isClose(p) || isCmd(p, SET, 0x01, 0x0004) || isCmd(p, SET, 0x01, 0x0011)),
      'only OpenForRead, Close and the read requests of the windowed pulls: ' + [...new Set(sets.map(p => p.slice(0, 4).join('.')))].join(' '));
    assert.deepEqual(opened(t), [VERSION_PATH], 'no file but the version is opened');
    assert.deepEqual(x.marks, [], 'no transfer marker is written or cleared for a listing');
    assert.equal(x.tr.stopped, null);
  }
  const x = await harness();
  const at = x.clock;
  for (const bad of [null, { kind: 'check', at }, { kind: 'list' }, { kind: 'list', at, presetName: 'x' }, { kind: 'list', at: at + 1 }, { kind: 'list', at: at - CONSENT_MAX_MS - 1 }]) {
    const { e } = await settle(x.tr.listOnOrba([], { consent: bad }));
    assert.match(e.message, /^refused: .*this needs a new confirmation to list what is on the Orba; nothing was sent$/, JSON.stringify(bad));
  }
  assert.equal(x.t.requests.length, 0);
  assert.equal((await settle(x.tr.listOnOrba([], { consent: { kind: 'list', at } }))).e, undefined);
  assert.match((await settle(x.tr.listOnOrba([], { consent: { kind: 'list', at } }))).e.message, /already used/);
});

test('listOnOrba: a lost reply latches as "Listing what is on your Orba stopped early: {why}."; later runs are refused until Check the Orba', async () => {
  const sound = makeSound();
  const t = installedMock(sound);
  const x = await harness({ t });
  let versionDone = false;
  t.fault(p => { if (isClose(p)) versionDone = true; return versionDone && isCmd(p, GET, 0x01, 0x0010); }, { mode: 'drop-reply' });
  const { r, e } = await x.list([rowOf(sound)]);
  assert.match(e.message, /no reply/);
  assert.equal(r.complete, false);
  assert.equal(r.stopped, 'the Orba stopped answering');
  assert.equal(x.tr.stopped, 'Listing what is on your Orba stopped early: the Orba stopped answering.');
  assert.equal(x.tr.stopInfo.kind, 'list');
  assert.equal(x.tr.stopInfo.fileMayBeOpen, false);
  assert.deepEqual(x.h.releases.map(c => c.stopped), ['the Orba stopped answering']);
  assert.deepEqual(x.marks, [], 'still no marker');
  assert.match((await x.list([rowOf(sound)])).e.message, /^refused: Listing what is on your Orba stopped early: .* Press Check the Orba first\.$/);
  assert.match((await x.load(sound)).e.message, /Press Check the Orba first/);
  x.advance(CHECK_WAIT_MS);
  assert.equal((await x.check()).e, undefined);
  assert.equal(x.tr.stopped, null);
  assert.equal((await x.list([rowOf(sound)])).e, undefined);
});

test('listResultOf: names and the settings file\'s listed CRC; 0x4040 is no CRC', () => {
  const sound = makeSound();
  const t = listTargetOf(rowOf(sound));
  const plan = planUserPresetInstall(sound);
  const bass = [{ name: plan.preset.name, dir: false, crc: plan.preset.crc }];
  const pools = [{ name: plan.poolFolder, dir: true, crc: 0 }];
  const folder = plan.wavs.map(w => ({ name: w.name, dir: false, crc: 0x4040 }));
  assert.equal(listResultOf(t, bass, pools, folder).result, 'all');
  assert.equal(listResultOf(t, [{ ...bass[0], crc: 0x4040 }], pools, folder).result, 'all', '0x4040: unchecked, not a difference');
  assert.equal(listResultOf(t, [{ ...bass[0], crc: plan.preset.crc ^ 1 }], pools, folder).result, 'odd');
  assert.equal(listResultOf(t, [], pools, folder).result, 'some');
  assert.equal(listResultOf(t, bass, [], null).result, 'some');
  assert.equal(listResultOf(t, [], [], null).result, 'none');
  assert.equal(listResultOf(t, [], pools, []).result, 'none');
  assert.equal(listResultOf(t, [], pools, [{ name: 'x.wav', dir: false, crc: 0x4040 }]).result, 'odd', 'its folder holds only files the PC copy does not name');
  assert.equal(listResultOf(t, bass, pools, folder.map(f => ({ ...f, name: f.name.toUpperCase() }))).result, 'all', 'names compare without case');
  // P1 check item 6: an entry of the same name but the other kind is not this sound's.
  assert.equal(listResultOf(t, [{ ...bass[0], dir: true }], pools, folder).result, 'some', 'a folder named like the settings file is not it');
  assert.equal(listResultOf(t, bass, [{ ...pools[0], dir: false }], folder).result, 'some', 'a file named like the sound folder is not it');
  assert.equal(listResultOf(t, bass, [{ ...pools[0], dir: false }], folder).folderThere, false);
  assert.equal(listResultOf(t, [{ ...bass[0], dir: true }], [{ ...pools[0], dir: false }], folder).result, 'none');
  assert.equal(listResultOf(t, bass, pools, [...folder, { name: 'sub', dir: true, crc: 0 }]).result, 'all', 'a folder inside the sound folder is not a sound file');
  assert.equal(listTargetOf({ id: 1, presetName: 'bad name', presetBytes: sound.presetBytes }).why, 'the PC copy could not be read');
});

// ---- static guards ------------------------------------------------------------------------------------------------
const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\w])\/\/.*$/gm, '$1');

test('static: soundtransfer.js makes exactly 4 sessions and 1 load call, checks the confirmation before Connect before the hold, and sends nothing raw', () => {
  const src = stripComments(readFileSync(new URL('../src/renderer/soundtransfer.js', import.meta.url), 'utf8'));
  assert.equal((src.match(/new FileSession\(/g) || []).length, 4, 'the writable session, the load session, the read-only look and (P4b1) the remove-only session');
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, removeOnly: true, readOnly: false, enableLoadSound: false, enableGetFileCrc: false \}\)/);
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, readOnly: false, enableLoadSound: false, enableGetFileCrc: false \}\)/);
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, readOnly: true, enableLoadSound: true, enableGetFileCrc: false \}\)/);
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, readOnly: true, enableLoadSound: false, enableGetFileCrc: false \}\)/);
  // Lead and Chord (DESIGN C3): the one load call site loads the plan's part; loadBassPreset is no longer called here.
  assert.equal((src.match(/loadPartPreset\(/g) || []).length, 1, 'one load call site');
  assert.equal((src.match(/loadBassPreset\(/g) || []).length, 0, 'the part load only');
  assert.match(src, /s\.loadPartPreset\(part, plan\.preset\.name, plan\.preset\.bytes, \{ allowLoad: true \}\)/);
  assert.match(src, /const part = plan\.part, word = OWN_PARTS\[part\]\.word;/, 'the part is the plan\'s (its mode, checked by the plan and the gate)');
  for (const bad of [/\/Presets/, /\/Songs/, /\/Stems/, /\._send\s*\(/, /encodeCommand/, /rollbackPartial/, /selectPreset/, /priority/, /retries\s*:/, /allowDeviceWrite/, /allowSoundLoad/]) {
    assert.doesNotMatch(src, bad, String(bad));
  }
  // the gate on every plan, the gate of the plan's part
  assert.match(src, /function planSound\(sound\) \{[\s\S]*?planUserPresetInstall\([\s\S]*?checkPresetAgainstTemplate\(plan\.preset\.bytes, \{ presetName: plan\.preset\.name, part: plan\.part \}\)/);
  // source order inside each run: plan, then the confirmation, then held() (Connect check, then the hold)
  const body = name => { const i = src.indexOf(`async ${name}(`); assert.ok(i > 0, name); const j = src.indexOf('} finally { busy = false; }', i); return src.slice(i, j); };
  for (const name of ['installAndVerify', 'loadAfterVerify', 'verifyOnOrba', 'healthCheck', 'listOnOrba', 'readSavedSong']) {   // readSavedSong: --- songs ---
    const b = body(name);
    const at = re => { const m = re.exec(b); assert.ok(m, `${name}: ${re}`); return m.index; };
    assert.ok(at(/begin\('/) < at(/takeConsent\(consent, /), `${name}: refusals first`);
    assert.ok(at(/takeConsent\(consent, /) < at(/await held\(/), `${name}: the confirmation before the Connect check and the hold`);
    if (name !== 'healthCheck' && name !== 'listOnOrba' && name !== 'readSavedSong') assert.ok(at(/planSound\(sound\)/) < at(/takeConsent\(/), `${name}: the plan and its gate before the confirmation`);
    if (name !== 'healthCheck') assert.ok(at(/lookSession\(tx\)|writableSession\(tx\)|loadSession\(tx\)/) < at(/await readVersion\(s, step, r, /), `${name}: the version read inside the session`);
    if (name === 'healthCheck') assert.doesNotMatch(b, /readVersion/, 'Check the Orba stays minimal');
  }
  // verifyOnOrba: its own consent kind and hold kind; inside the hold only the read-only look session
  // and the load's own read-only check, then the release (held's finally), then the transcript.
  const v = body('verifyOnOrba');
  const vAt = re => { const m = re.exec(v); assert.ok(m, `verifyOnOrba: ${re}`); return m.index; };
  assert.match(v, /begin\('verify'\)/);
  assert.match(v, /takeConsent\(consent, \{ kind: 'verify', presetName: plan\.preset\.name \}\)/);
  assert.ok(vAt(/await held\('verify', /) < vAt(/lookSession\(tx\)/), 'the session only inside the hold');
  assert.ok(vAt(/lookSession\(tx\)/) < vAt(/verifyUserPresetOnOrba\(s, plan/), 'the read-only look session');
  assert.ok(vAt(/verifyUserPresetOnOrba\(s, plan/) < vAt(/saveRun\('app-verify', /), 'the transcript after the run (and its release)');
  for (const bad of [/writableSession/, /loadSession/, /loadBassPreset/, /loadPartPreset/, /installUserPreset/, /recover\(/, /lastLook\(/, /getBassName/, /getPartName/, /checkBattery/]) assert.doesNotMatch(v, bad, `verifyOnOrba: ${bad}`);
  // listOnOrba: the look session only, names only (no readFile but the version's), never a write, load or plan.
  const l = body('listOnOrba');
  assert.match(l, /begin\('list'\)/);
  assert.match(l, /takeConsent\(consent, \{ kind: 'list' \}\)/);
  assert.match(l, /await held\('list', null, /);
  assert.match(l, /readVersion\(s, step, r, null, \{ record: true \}\)/);
  for (const bad of [/writableSession/, /loadSession/, /loadBassPreset/, /loadPartPreset/, /installUserPreset/, /verifyUserPresetOnOrba/, /recover\(/, /readFile\(/, /planSound/, /getBassName/, /getPartName/]) assert.doesNotMatch(l, bad, `listOnOrba: ${bad}`);
  assert.match(src, /if \(RUN_KINDS\.has\(kind\)\) \{\s*try \{ await host\.transferState\.set\(/, 'the marker only for install, load and verify');
  assert.match(src, /const RUN_KINDS = new Set\(\['install', 'load', 'verify', 'remove'\]\);/, 'never check or list');
  const held = src.slice(src.indexOf('async function held('), src.indexOf('const failWith'));
  assert.ok(held.indexOf('await connectBlocked()') > 0 && held.indexOf('await connectBlocked()') < held.indexOf('await hold('), 'Connect is checked before the port is taken');
  assert.ok(held.indexOf('await hold(') < held.indexOf('host.transferState.set('), 'the marker right after the hold');
  // --- songs --- the song read (readSavedSong) has its own hold reason too, kept out of HOLD_REASONS like the verify run's.
  assert.match(held, /await hold\(kind === 'verify' \? VERIFY_HOLD_REASON : kind === 'song' \? SONG_HOLD_REASON : HOLD_REASONS\[kind\], holdOptions\)/, 'the verify run and the song read have their own hold reasons');
  // --- songs --- readSavedSong: the look session only, the version recorded, then only the autosave song read (twice); no marker.
  const sg = body('readSavedSong');
  assert.match(sg, /begin\('song'\)/);
  assert.match(sg, /takeConsent\(consent, \{ kind: 'song' \}\)/);
  assert.match(sg, /await held\('song', null, /);
  assert.match(sg, /const s = lookSession\(tx\);/);
  assert.match(sg, /readVersion\(s, step, r, null, \{ record: true \}\)/);
  assert.deepEqual(sg.match(/readFile\([^)]*\)/g), ['readFile(AUTOSAVE_SONG.dir, AUTOSAVE_SONG.name)', 'readFile(AUTOSAVE_SONG.dir, AUTOSAVE_SONG.name)'], 'the autosave song, twice, nothing else');
  for (const bad of [/writableSession/, /loadSession/, /removeSession/, /loadBassPreset/, /loadPartPreset/, /installUserPreset/, /removeUserPreset/, /deleteCheckedFile/, /writeFile/, /deleteFile/, /mkdir/, /recover\(/, /planSound/, /transferState/]) assert.doesNotMatch(sg, bad, `readSavedSong: ${bad}`);
  assert.ok(!src.match(/const RUN_KINDS = new Set\(\[[^\]]*'song'/), 'the song read leaves no marker');
  assert.equal((src.match(/[^.\w]hold\(/g) || []).length, 1, 'one place takes the hold');
  assert.equal((src.match(/host\.connectCheck\(/g) || []).length, 1, 'Connect is checked through one helper');
  assert.match(src, /async \(label, fn, opts\) => \{\s*await yieldToUi\(\);/, 'every step first lets the window paint');
});

test('static: no other renderer file makes a FileSession, writes, or loads a sound (filetests.js keeps its one read-only session)', () => {
  const root = new URL('../src/renderer/', import.meta.url);
  const files = [];
  const walk = rel => {
    for (const name of readdirSync(new URL(rel, root))) {
      const r = rel + name;
      if (statSync(new URL(r, root)).isDirectory()) walk(`${r}/`);
      else if (name.endsWith('.js')) files.push(r);
    }
  };
  walk('');
  assert.ok(files.includes('app.js') && files.some(f => f.startsWith('engines/')) && files.some(f => f.startsWith('views/')), files.join(', '));
  const BAD = [/new FileSession\(/, /readOnly\s*:\s*false/, /allowWrite/, /\.writeFile\s*\(/, /\.mkdir\s*\(/, /\.deleteFile\s*\(/, /loadBassPreset\s*\(/, /loadPartPreset\s*\(/, /enableLoadSound/];
  for (const f of files) {
    if (['filewrite.js', 'filetests.js', 'soundtransfer.js'].includes(f)) continue;
    const src = stripComments(readFileSync(new URL(f, root), 'utf8'));
    for (const bad of BAD) assert.doesNotMatch(src, bad, `${f}: ${bad}`);
  }
  const ft = stripComments(readFileSync(new URL('filetests.js', root), 'utf8'));
  assert.equal((ft.match(/new FileSession\(/g) || []).length, 1);
  for (const bad of BAD.slice(1)) assert.doesNotMatch(ft, bad, `filetests.js: ${bad}`);
});

// ---- P2 (P1 check watch items: an empty Orba lists; the listing's own words) ---------------------------------------
test('P2 listOnOrba: an Orba with no /SamplePools/User folder (no sound of its own yet) lists to its end: every row is none, the version is recorded', async () => {
  const sound = makeSound();
  const t = mock();
  assert.ok(t.fs.getDir('/SamplePools').children.delete('user'), 'the User folder is gone');
  assert.equal(t.fs.getDir(USER_POOLS), null);
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const { r, e } = await x.list([rowOf(sound)]);
  assert.equal(e, undefined, e?.message);
  assert.equal(r.ok, true);
  assert.equal(r.complete, true, 'complete: the A10 rules may record it');
  assert.equal(r.version, V);
  assert.deepEqual(r.rows.map(x2 => [x2.id, x2.result]), [[sound.title, 'none']]);
  assert.equal(r.unnamedFolders, 0);
  const saved = JSON.parse(x.saved.at(-1).text);
  assert.deepEqual(saved.result.steps.map(s => s.label), [VERSION_STEP, 'list /Presets/Bass', 'list /SamplePools', 'list /Presets', 'list /Presets/Drum', 'list /Presets/Chord', 'list /Presets/Lead'], 'User is not asked for');
  assert.deepEqual(fileMutations(t), [], 'it still writes nothing (no folder is made)');
  assert.equal(x.tr.stopped, null);
  // A file (not a folder) called User is not the folder either.
  const t2 = mock();
  t2.fs.getDir('/SamplePools').children.delete('user');
  t2.fs.addFile('/SamplePools', 'User', new Uint8Array([1, 2, 3]));
  const x2 = await harness({ t: t2 });
  const l2 = await x2.list([rowOf(sound)]);
  assert.equal(l2.e, undefined, l2.e?.message);
  assert.deepEqual(JSON.parse(x2.saved.at(-1).text).result.steps.map(s => s.label).slice(0, 3), [VERSION_STEP, 'list /Presets/Bass', 'list /SamplePools']);
  assert.equal(l2.r.rows[0].result, 'none');
});

test('P2 LIST_STEP_TEXT (4.3): the listing\'s run says what it reads, in plain words, never "Checking the Orba"', async () => {
  assert.equal(LIST_STEP_TEXT(VERSION_STEP), 'Reading your Orba’s version');
  assert.equal(LIST_STEP_TEXT('list /Presets/Bass'), 'Listing your sounds', 'Lead and Chord (DESIGN C3): no longer "Listing the Bass sounds"');
  assert.equal(LIST_STEP_TEXT('list /SamplePools'), 'Listing the sound folders');
  assert.equal(LIST_STEP_TEXT(`list ${USER_POOLS}`), 'Listing the sound folders');
  assert.equal(LIST_STEP_TEXT(`list ${USER_POOLS}/Bass1_${'b'.repeat(32)}`), 'Listing the files of your sounds');
  assert.equal(LIST_STEP_TEXT('something else'), 'Listing what is on your Orba');
  assert.equal(LIST_STEP_TEXT('list /Presets'), 'Listing the parts');
  for (const p of ['Drum', 'Chord', 'Lead']) assert.equal(LIST_STEP_TEXT(`list /Presets/${p}`), `Listing the ${p} sounds`);
  // The run: each step's words reach onStep (the clock moves on after each one, past the progress throttle).
  const a = makeSound();
  const t = installedMock(a);
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const steps = [];
  const { e } = await x.list([rowOf(a)], { onStep: s => { steps.push(s); x.advance(PROGRESS_MS); } });
  assert.equal(e, undefined, e?.message);
  const labels = [...new Set(steps.map(s => s.label))];
  assert.deepEqual(labels, ['Reading your Orba’s version', 'Listing your sounds', 'Listing the sound folders', 'Listing the files of your sounds',
    'Listing the parts', 'Listing the Drum sounds', 'Listing the Chord sounds', 'Listing the Lead sounds', 'Done']);
  assert.ok(steps.filter(s => s.phase !== 'done').every(s => s.phase === 'check'));
  assert.ok(!steps.some(s => /Checking|preset|sample/i.test(s.label)), steps.map(s => s.label).join(' | '));
});

test('listOnOrba (feedback 2026-12-08): presets per part: only part folders that are there, sound files only (no tmp_, ._, folders or other files)', async () => {
  const a = makeSound();
  const t = installedMock(a);
  assert.ok(t.fs.getDir('/Presets').children.delete('drum'), 'no Drum folder');
  const hex = '7'.repeat(32);
  t.fs.addFile('/Presets/Lead', `Electro-Acoustic_${hex}.artipreset`, new Uint8Array([1]));
  t.fs.addFile('/Presets/Lead', `tmp_Half_${hex}.artipreset`, new Uint8Array([1]));
  t.fs.addFile('/Presets/Lead', `._Mac_${hex}.artipreset`, new Uint8Array([1]));
  t.fs.addFile('/Presets/Lead', 'notes.txt', new Uint8Array([1]));
  t.fs.addFile(`/Presets/Lead/Sub_${hex}.artipreset`, 'x.wav', new Uint8Array([1]));
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const { r, e } = await x.list([rowOf(a)]);
  assert.equal(e, undefined, e?.message);
  assert.deepEqual(r.presets.drum, [], 'a part folder that is not there is not listed');
  const labels = JSON.parse(x.saved.at(-1).text).result.steps.map(s => s.label);
  assert.ok(!labels.includes('list /Presets/Drum'), labels.join(' | '));
  assert.ok(r.presets.lead.includes(`Electro-Acoustic_${hex}.artipreset`), 'a name with - is a sound file (as stock names are)');
  for (const n of [`tmp_Half_${hex}.artipreset`, `._Mac_${hex}.artipreset`, 'notes.txt', `Sub_${hex}.artipreset`]) assert.ok(!r.presets.lead.includes(n), n);
  assert.deepEqual(r.presets.lead, [...r.presets.lead].sort(), 'sorted');
  assert.ok(r.presets.bass.includes(planUserPresetInstall(a).preset.name));
  assert.deepEqual(fileMutations(t), [], 'it still only reads');
  assert.deepEqual(opened(t), [VERSION_PATH], 'names only');
});

// ---- P4b1 (2026-12-06): removing a sound (SPEC 6.4): planRemove, checkRemoveOnOrba, removeAndVerify, listSoundOnOrba ----
// The simulated Orba holds the remove seeds (factory list, songs, saved state, MockUsed1); the sound is the Flow-like
// test sound 'Flow1' (makeSound), put there by installAndVerify (or planted for the refusals). Nothing real is touched.
const FLOW = () => makeSound({ stem: 'Flow1' });
const DEL = MockTransport.match(SET, 0x09, 0x0003);
const pathsOf = plan => [joinPath(plan.presetDir, plan.preset.name), ...plan.wavs.map(w => joinPath(w.dir, w.name))];
const sizesOf = plan => [plan.preset.size, ...plan.wavs.map(w => w.size)];
const HEX32 = /[0-9a-f]{32}/i;
const CONNECT_OPEN = 'Artiphon Connect is open. Close it, then try again.';
const CONNECT_UNCHECKED = 'The app could not check whether Artiphon Connect is open.';
/** The simulated Orba with the remove seeds and Flow1 on it (installed, or planted with install: false). */
async function removeSetup({ install = true, sound = FLOW(), ...o } = {}) {
  const t = mock({ removeSeeds: true });
  if (!install) {
    const p = planUserPresetInstall(sound);
    for (const w of p.wavs) t.fs.addFile(p.poolDir, w.name, w.bytes);
    t.fs.addFile(p.presetDir, p.preset.name, p.preset.bytes);
  }
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' }, ...o });
  if (install) { const ins = await x.install(sound); assert.equal(ins.e, undefined, ins.e?.message); }
  const plan = x.tr.planRemove(sound).plan;
  assert.ok(plan, 'Flow1 plans for a remove');
  const mark = () => ({ requests: t.requests.length, marks: x.marks.length, holds: x.h.calls.length, releases: x.h.releases.length, saved: x.saved.length, connects: x.connectCalls(), deletes: t.deletes.length, slept: x.slept.length });
  return { x, t, sound, plan, order: pathsOf(plan), at: mark(), mark };
}
const framesSince = (t, at) => t.requests.slice(at.requests).filter(DEL).length;
const deletedSince = (t, at) => t.deletes.slice(at.deletes).map(d => joinPath(d.dir, d.name));
const savedSteps = x => JSON.parse(x.saved.at(-1).text).result.steps;

test('P4b1-S1 constants: HOLD_REASONS.remove, the leftover and cancel words, the outcomes, the file words and the step words', () => {
  assert.deepEqual(Object.keys(HOLD_REASONS), ['install', 'load', 'check', 'list', 'remove']);
  for (const r of Object.values(HOLD_REASONS)) assert.ok(r.length <= 28, r);
  assert.equal(HOLD_REASONS.remove, 'Removing a sound');
  assert.notEqual(HOLD_REASONS.remove, VERIFY_HOLD_REASON);
  assert.equal(LEFTOVER_REMOVE, 'Removing {t} stopped.');
  assert.equal(leftoverRemoveText('Flow1'), 'Removing Flow1 stopped.');
  assert.equal(leftoverRemoveText(''), 'Removing a sound stopped.');
  assert.equal(leftoverRemoveText(null), 'Removing a sound stopped.');
  assert.equal(leftoverRemoveText('A$&B\u0007'), 'Removing A$&B stopped.', 'taken as it is (no replace patterns), no control characters');
  assert.equal(REMOVE_CANCEL_WHY, 'the app was closing');
  assert.deepEqual(REMOVE_OUTCOMES, ['removed', 'partly', 'nothing', 'checked', 'heldBack', 'refused', 'stopped']);
  assert.ok(Object.isFrozen(REMOVE_OUTCOMES) && Object.isFrozen(REMOVE_TRANSFER_KEYS));
  assert.deepEqual(REMOVE_TRANSFER_KEYS, ['onlyDifferent']);
  assert.ok(!REMOVE_REFUSALS.includes('onlyDifferent'));
  assert.deepEqual([removeFileWords(0, 10), removeFileWords(1, 10), removeFileWords(9, 10), removeFileWords(1, 2)], ['the settings file', 'sound file 1 of 9', 'sound file 9 of 9', 'sound file 1 of 1']);
  const pool = `${USER_POOLS}/Flow1_${'e'.repeat(32)}`;
  // Lead and Chord (DESIGN C3): the Bass folder and the removed sound's own folder are "Listing your sounds" (the Bass one
  // was "Listing the Bass sounds"); in a Bass remove the Lead and Chord folders keep "Checking your other sounds" as
  // before. The name read names the removed sound's part.
  for (const [label, words] of [['read the factory list and version', 'Reading your Orba’s list of its own files'], ['read the Bass name', 'Reading which sound is your Bass'],
    ['read the Bass name again', 'Reading which sound is your Bass'], ['list /Presets/Bass', 'Listing your sounds'], [`list ${pool} (after)`, 'Listing what is left'],
    ['read the Lead name', 'Reading which sound is your Lead'], ['read the Lead name again', 'Reading which sound is your Lead'],
    ['read the Chord name', 'Reading which sound is your Chord'], ['read the Chord name again', 'Reading which sound is your Chord'],
    [`list ${USER_POOLS}`, 'Listing the sound files'], [`list ${pool}`, 'Listing the sound files'], ['list /Songs', 'Checking your songs'], [`read song ${MOCK_SONGS.plain}`, 'Checking your songs'],
    ['read /PersistentState.xml', 'Checking your Orba’s saved settings'], ['read /Presets/Lead/Other_x.artipreset (another sound)', 'Checking your other sounds'],
    ['list /Presets', 'Checking your other sounds'], ['list /Presets/Lead', 'Checking your other sounds'], ['list /Presets/Chord', 'Checking your other sounds'], ['list /Presets/Drum', 'Checking your other sounds'],
    ['read the Drum name', 'Checking the Orba'], ['counters before', 'Checking the Orba'], ['counters after', 'Checking the Orba']]) {
    assert.equal(REMOVE_STEP_TEXT(label), words, label);
    assert.equal(REMOVE_STEP_TEXT(label, '/Presets/Bass'), words, `${label} (a Bass remove)`);
    assert.doesNotMatch(words, /preset|sample|rung|latch|transcript|'/i, words);
  }
  // a Lead or Chord remove: its own folder and the Bass one are "Listing your sounds"; the other part folders are not
  for (const [own, other] of [['/Presets/Lead', '/Presets/Chord'], ['/Presets/Chord', '/Presets/Lead']]) {
    assert.deepEqual([`list ${own}`, 'list /Presets/Bass', `list ${other}`, 'list /Presets/Drum', 'list /Presets'].map(l => REMOVE_STEP_TEXT(l, own)),
      ['Listing your sounds', 'Listing your sounds', 'Checking your other sounds', 'Checking your other sounds', 'Checking your other sounds'], own);
  }
});

test('P4b1-S2 consent: a remove confirmation is { kind, presetName, fileCount, at }, a pre-check one { kind, presetName, at }; each used once, 2 minutes; nothing sent when refused', async () => {
  const x = await harness({ t: mock({ removeSeeds: true }) });
  const sound = FLOW();
  const plan = x.tr.planRemove(sound).plan;
  const now = x.clock, n = plan.wavs.length + 1;
  const ok = { kind: 'remove', presetName: plan.preset.name, fileCount: n, at: now };
  const okc = { kind: 'removeCheck', presetName: plan.preset.name, at: now };
  const { fileCount: _f, ...noCount } = ok;
  const badRemove = [undefined, null, {}, { ...ok, fileCount: n - 1 }, { ...ok, fileCount: String(n) }, { ...ok, presetName: `X${plan.preset.name}` }, { ...ok, extra: 1 }, noCount,
    { ...ok, at: now - CONSENT_MAX_MS - 1 }, { ...ok, at: now + 1 }, okc, { ...okc, fileCount: n }, { kind: 'verify', presetName: plan.preset.name, at: now }];
  for (const c of badRemove) {
    const { e } = await settle(x.tr.removeAndVerify(sound, c, { expectedVersion: V }));
    assert.match(e.message, /^refused: .*nothing was sent/, JSON.stringify(c));
    assert.equal(e.sentNothing, true, JSON.stringify(c));
  }
  for (const c of [undefined, ok, { ...okc, fileCount: n }, { ...okc, extra: 1 }, { ...okc, at: now - CONSENT_MAX_MS - 1 }, { ...okc, presetName: 'Other_00000000000000000000000000000000.artipreset' }, { kind: 'verify', presetName: plan.preset.name, at: now }]) {
    const { e } = await settle(x.tr.checkRemoveOnOrba(sound, c, { expectedVersion: V }));
    assert.match(e.message, /^refused: .*nothing was sent/, JSON.stringify(c));
    assert.equal(e.sentNothing, true);
  }
  assert.match((await settle(x.tr.removeAndVerify(sound, { ...ok, fileCount: n + 1 }, { expectedVersion: V }))).e.message, /different number of files/);
  assert.equal(x.t.requests.length, 0);
  assert.equal(x.h.calls.length, 0, 'the port was never taken');
  assert.equal(x.connectCalls(), 0, 'refused before the Artiphon Connect check');
  assert.deepEqual(x.marks, []);
  assert.equal(x.tr.busy, false);
  assert.equal(x.tr.stopped, null);
  // used twice: the first use passes the confirmation (then Connect refuses), the second is refused as used
  const y = await harness({ t: mock({ removeSeeds: true }), connect: () => CONNECT_OPEN });
  for (const [c, go] of [[{ ...ok, at: y.clock - 3 }, c => y.tr.removeAndVerify(sound, c, { expectedVersion: V })], [{ ...okc, at: y.clock - 4 }, c => y.tr.checkRemoveOnOrba(sound, c, { expectedVersion: V })]]) {
    let { e } = await settle(go(c));
    assert.match(e.message, /Artiphon Connect is open/, 'it passed the confirmation, then Connect refused');
    assert.equal(e.sentNothing, true);
    ({ e } = await settle(go(c)));
    assert.match(e.message, /already used/);
    assert.equal(e.sentNothing, true);
  }
  assert.equal(y.t.requests.length, 0);
  assert.equal(y.h.calls.length, 0);
});

test('static: P4b1-S3 the remove runs: one remove-only session made in the remove hold, the look session in the pre-check; the order; no recovery, no last look, no session property set', () => {
  const src = stripComments(readFileSync(new URL('../src/renderer/soundtransfer.js', import.meta.url), 'utf8'));
  const raw = readFileSync(new URL('../src/renderer/soundtransfer.js', import.meta.url), 'utf8');
  const body = name => { const i = src.indexOf(`async ${name}(`); assert.ok(i > 0, name); const j = src.indexOf('} finally { busy = false; }', i); assert.ok(j > i, name); return src.slice(i, j); };
  const rm = body('removeAndVerify'), ck = body('checkRemoveOnOrba');
  assert.equal((src.match(/removeSession\(tx\)/g) || []).length, 1, 'one place makes the remove-only session');
  assert.match(rm, /await held\('remove', p\.plan, [^\n]*async \(tx, \{ name, progress, describe \}\) => \{\s*started = true;\s*s = removeSession\(tx\);/, 'inside the remove hold, first thing');
  assert.match(ck, /await held\('verify', p\.plan, [^\n]*async \(tx, \{ name, progress, describe \}\) => \{\s*started = true;\s*s = lookSession\(tx\);/);
  assert.doesNotMatch(ck, /removeSession/);
  for (const [name, b] of [['removeAndVerify', rm], ['checkRemoveOnOrba', ck]]) {
    const at = re => { const m = re.exec(b); assert.ok(m, `${name}: ${re}`); return m.index; };
    assert.ok(at(/begin\('/) < at(/planRemove\(sound\)/), `${name}: refusals first`);
    assert.ok(at(/planRemove\(sound\)/) < at(/takeConsent\(consent, /), `${name}: the fresh plan and its gate before the confirmation`);
    assert.ok(at(/takeConsent\(consent, /) < at(/await held\(/), `${name}: the confirmation before the Connect check and the hold`);
    for (const bad of [/recover\(/, /lastLook\(/, /cleanupOwnFiles/, /deleteUnfinishedAfterRecovery/, /writableSession/, /loadSession/, /installUserPreset/, /\.deleteFile\(/, /readVersion\(/, /closeAfterAbort/]) assert.doesNotMatch(b, bad, `${name}: ${bad}`);
    assert.ok(at(/const openAtStop = !!s\.openFile;/) < at(/whyOf\(s, r, /) && at(/whyOf\(s, r, /) < at(/await settleAfterStop\(s, name, progress\)/), `${name}: the why is read at the stop, before the settle`);
  }
  assert.match(ck, /removeUserPreset\(s, p\.plan, \{ step, r, expectedVersion, checkOnly: true \}\)/);
  assert.match(rm, /removeUserPreset\(s, p\.plan, \{ step, r, expectedVersion, stopAfterPreset: stopAfterPreset === true, holdIfPresetGone: holdIfPresetGone === true \}\)/);
  assert.match(rm, /takeConsent\(consent, \{ kind: 'remove', presetName: p\.plan\.preset\.name, fileCount \}\)/);
  assert.match(ck, /takeConsent\(consent, \{ kind: 'removeCheck', presetName: p\.plan\.preset\.name \}\)/);
  assert.doesNotMatch(src, /\b(s|look|session)\.[A-Za-z_$]+\s*(=(?!=)|\+\+|--)/, 'no session property is ever set');
  assert.doesNotMatch(raw, /deleteCheckedFile/, 'never named, not even in a comment');
  // the settle: only the extra Close of a stopped session, never recover() or its deletes
  const settleSrc = src.slice(src.indexOf('async function settleAfterStop('), src.indexOf('function whyOf('));
  assert.match(settleSrc, /if \(s\.openFile && s\.stopped\) \{\s*try \{ c\.closeAfterAbort = await s\.closeAfterAbort\(\); \}/);
  for (const bad of [/recover\(/, /cleanupOwnFiles/, /deleteUnfinishedAfterRecovery/, /lastLook/, /deleteFile/]) assert.doesNotMatch(settleSrc, bad, `settleAfterStop: ${bad}`);
  // the plan's gate on every remove plan; the plan and the gate see copies of the caller's bytes (the checkers' review of
  // P4b1, N1); both runs call planRemove itself, never the returned object's (N2)
  // Lead and Chord (DESIGN A4, B3): the sound's part goes to the plan (the record and the file check each other), and
  // the gate is the plan's part's.
  assert.match(src, /function planRemove\(sound\) \{[\s\S]*?const own = b => \(b instanceof Uint8Array \? Uint8Array\.from\(b\) : b\);[\s\S]*?new Map\(\[\.\.\.src\]\.map\(\(\[k, v\]\) => \[k, own\(v\)\]\)\)[\s\S]*?Object\.fromEntries\(Object\.entries\(src\)\.map\(\(\[k, v\]\) => \[k, own\(v\)\]\)\)[\s\S]*?planUserPresetRemove\(sound\.presetName, own\(sound\.presetBytes\), samples, \{ part: sound\.part \?\? null \}\)[\s\S]*?checkPresetAgainstTemplate\(plan\.preset\.bytes, \{ presetName: plan\.preset\.name, part: plan\.part \}\)[\s\S]*?if \(gate\?\.stem !== plan\.stem\)/);
  assert.equal((src.match(/planUserPresetRemove\(/g) || []).length, 1, 'one place plans a remove');
  for (const [name, b] of [['removeAndVerify', rm], ['checkRemoveOnOrba', ck]]) {
    assert.match(b, /\n {10}p = planRemove\(sound\);\n/, `${name}: the fresh plan from planRemove itself`);
    assert.doesNotMatch(b, /api\.planRemove|this\.planRemove/, `${name}: never through the returned object`);
  }
  // the result's log line never throws (a result made stays the result), and held's crash keeps its stop first
  assert.match(src, /function logOutcome\(res, r\) \{\s*try \{[\s\S]*?\} catch \{\s*\}\s*\}/);
  assert.match(src, /unexpected = e;\s*res = \{ why: 'the transfer stopped unexpectedly', fileMayBeOpen: true, settleMs: recoveryWaitMs \};\s*try \{ log\(`\$\{name\}: internal error: /);
  // listSoundOnOrba is the listing's own run, with one row
  const li = src.indexOf('async listSoundOnOrba(');
  const l = src.slice(li, src.indexOf('\n    },', li));
  assert.ok(l.length > 50 && l.length < 1000, `listSoundOnOrba's body (${l.length})`);
  assert.match(l, /await api\.listOnOrba\(\[row\], \{ consent, onStep \}\)/);
  for (const bad of [/held\(/, /Session\(/, /readFile\(/]) assert.doesNotMatch(l, bad, `listSoundOnOrba: ${bad}`);
  // the stepper: the guards before fn, fn once, its own value
  const st = src.slice(src.indexOf('const stepper = '), src.indexOf('async function lastLook('));
  assert.ok(st.indexOf("throw asked('Stopped: you asked to stop.', 'cancel')") < st.indexOf('await fn()') && st.indexOf("throw asked(msg, 'connect')") < st.indexOf('await fn()'));
  assert.equal((st.match(/fn\(\)/g) || []).length, 1, 'fn is called in one place');
  // fn's own value given back and its own error rethrown; the record and the log lines cannot replace either (N3)
  assert.match(st, /let value;\s*try \{ value = await fn\(\); \} catch \(e\) \{ keep\(false, e\); throw e; \}\s*keep\(true\);\s*return value;\s*\};/);
  assert.match(st, /const keep = \(ok, e\) => \{\s*try \{\s*const ms = now\(\) - t0;\s*r\.steps\.push\([^\n]*\);\s*log\([^\n]*\);\s*\} catch \{\s*\}\s*\};/);
  assert.match(src, /const quietLog = text => \{ try \{ log\(text\); \} catch \{\s*\} \};/);
  const bareLogs = [...st.matchAll(/(?<![A-Za-z])log\(/g)].map(m => m.index);
  const keepAt = st.indexOf('const keep = (ok, e) => {'), keepEnd = st.indexOf('} catch {', keepAt);
  assert.ok(bareLogs.length === 1 && bareLogs[0] > keepAt && bareLogs[0] < keepEnd, 'every other log line of the stepper is quietLog');
  assert.ok(st.indexOf("r.stepStop = { kind: 'cancel', label }") < st.indexOf('you asked to stop`)') && st.indexOf("r.stepStop = { kind: 'connect', label, message: msg }") < st.indexOf('stopped before "${label}": ${c}`)'), 'a stop is recorded before its log line');
});

test('P4b1-S4 the pre-check on the simulated Orba: checked, what would go in delete order, no DeleteFile; verify hold and marker; with delete-noanswer armed it never meets the fault', async () => {
  const { x, t, sound, plan, order, at } = await removeSetup();
  const res = await x.removeCheck(sound);
  assert.equal(res.e, undefined, res.e?.message);
  const r = res.r;
  assert.deepEqual([r.ok, r.mode, r.outcome, r.key, r.held, r.mustList, r.presetThere, r.stopped], [true, 'check', 'checked', null, true, false, true, null]);
  assert.deepEqual(r.wouldDelete, order, 'in delete order');
  assert.equal(r.wouldDeleteBytes, plan.totalBytes);
  assert.deepEqual([r.title, r.presetName, r.fileCount, r.totalBytes], ['Flow1', plan.preset.name, plan.wavs.length + 1, plan.totalBytes]);
  assert.deepEqual([r.deleted, r.deleteFrames, r.deleteSent, r.leftFrom], [[], 0, false, 'checks']);
  assert.deepEqual(r.leftFiles.map(f => f.words), ['the settings file', ...plan.wavs.map((w, i) => `sound file ${i + 1} of ${plan.wavs.length}`)]);
  assert.equal(framesSince(t, at), 0, 'no SET 09/0003');
  assert.deepEqual(t.deletes, []);
  assert.deepEqual(x.marks.slice(at.marks), [['set', { kind: 'verify', presetName: plan.preset.name, startedAt: new Date(x.clock).toISOString() }], ['clear']]);
  assert.equal(x.marker, null);
  assert.equal(x.h.calls.at(-1).reason, VERIFY_HOLD_REASON);
  assert.match(x.saved.at(-1).file, /^app-removecheck-.*\.json$/);
  assert.equal(r.transcript.savedAs, x.saved.at(-1).file);
  assert.equal(x.tr.stopped, null);
  // again, with delete-noanswer armed: no DeleteFile ever meets it
  assert.equal(applyMockFault(t, 'delete-noanswer'), true);
  const at2 = { requests: t.requests.length };
  const res2 = await x.removeCheck(sound);
  assert.equal(res2.r.outcome, 'checked');
  assert.equal(framesSince(t, at2), 0);
  assert.equal(x.tr.stopped, null, 'no latch');
  assert.equal(x.h.releases.at(-1).stopped, null, 'the release got no stopped');
  assert.equal(x.h.releases.at(-1).settleMs, 0, 'settleMs 0');
  assert.equal(x.marker, null, 'the marker is cleared');
  assert.equal(t.faults.at(-1).times, 1, 'the fault is still armed');
});

test('P4b1-S5 the full remove: removed, the settings file then the sound files smallest first, each once; remove hold and marker; the Connect check before every delete and read-back', async () => {
  const { x, t, sound, plan, order, at } = await removeSetup();
  const res = await x.remove(sound);
  assert.equal(res.e, undefined, res.e?.message);
  const r = res.r;
  assert.deepEqual([r.ok, r.mode, r.outcome, r.key, r.mustList, r.stopped, r.cancelled, r.presetGone], [true, 'remove', 'removed', null, false, null, false, true]);
  assert.deepEqual(r.deleted, order);
  assert.deepEqual(deletedSince(t, at), order, 'the Orba acted on these, in this order');
  assert.equal(framesSince(t, at), order.length, 'one DeleteFile each');
  assert.deepEqual([r.left, r.leftFiles, r.leftFrom, r.uncounted, r.inFlight, r.deleteFrames, r.deleteSent], [[], [], 'checks', [], null, order.length, true]);
  assert.equal(x.tr.stopped, null, 'no latch');
  assert.deepEqual(x.marks.slice(at.marks), [['set', { kind: 'remove', presetName: plan.preset.name, startedAt: new Date(x.clock).toISOString(), title: 'Flow1' }], ['clear']]);
  assert.equal(x.marker, null);
  assert.equal(x.h.calls.at(-1).reason, HOLD_REASONS.remove);
  assert.equal(x.connectCalls() - at.connects, order.length * 2 + 1, 'once before the hold, once before each read-back before delete and each delete');
  const steps = savedSteps(x);
  for (const f of [plan.preset.name, ...plan.wavs.map(w => w.name)]) {
    assert.equal(steps.filter(s => s.label === `delete ${f}` && s.ok).length, 1, f);
    assert.equal(steps.filter(s => s.label === `read back before delete ${f}` && s.ok).length, 1, f);
  }
  assert.match(x.saved.at(-1).file, /^app-remove-.*\.json$/);
  for (const p of order) assert.equal(t.fs.get(p.slice(0, p.lastIndexOf('/')), p.slice(p.lastIndexOf('/') + 1)), null, p);
  assert.ok(t.fs.getDir(plan.poolDir), 'the empty folder stays');
});

test('P4b1-S6 first-remove mode: only the settings file goes (partly, left from the checks); the next run removes the sound files (presetGone already)', async () => {
  const { x, t, sound, plan, order, at } = await removeSetup();
  const res = await x.remove(sound, { stopAfterPreset: true });
  const r = res.r;
  assert.deepEqual([r.ok, r.outcome, r.key, r.mustList], [true, 'partly', null, false]);
  assert.deepEqual(r.deleted, [order[0]]);
  assert.deepEqual(deletedSince(t, at), [order[0]]);
  assert.deepEqual([r.left, r.leftFrom, r.leftBytes], [order.slice(1), 'checks', plan.wavs.reduce((k, w) => k + w.size, 0)]);
  assert.deepEqual(r.leftFiles.map(f => [f.words, f.different]), plan.wavs.map((w, i) => [`sound file ${i + 1} of ${plan.wavs.length}`, false]));
  assert.equal(x.tr.stopped, null);
  assert.equal(x.marker, null);
  const at2 = { requests: t.requests.length, deletes: t.deletes.length };
  const res2 = await x.remove(sound);
  assert.deepEqual([res2.r.outcome, res2.r.presetGone, res2.r.presetThere], ['removed', 'already', false]);
  assert.deepEqual(res2.r.deleted, order.slice(1));
  assert.deepEqual(deletedSince(t, at2), order.slice(1));
  // a fresh remove-only session for each run (1.3): this run's DeleteFile count and transcript hold only its own frames
  assert.equal(res2.r.deleteFrames, order.length - 1);
  assert.equal(res.r.deleteFrames, 1);
  assert.equal(JSON.parse(x.saved.at(-1).text).summary.byOp.DeleteFile.out, order.length - 1);
  assert.equal(res2.r.transcript.framesOut, t.requests.length - at2.requests, 'the session saw only this run\'s frames');
  assert.ok(savedSteps(x).some(s => s.label.startsWith('skipped: ')));
});

test('P4b1-S7 holdIfPresetGone on the already path: heldBack, nothing deleted, ok', async () => {
  const { x, t, sound, plan, order } = await removeSetup();
  assert.equal((await x.remove(sound, { stopAfterPreset: true })).r.outcome, 'partly');
  const at = { requests: t.requests.length, deletes: t.deletes.length };
  const res = await x.remove(sound, { stopAfterPreset: true, holdIfPresetGone: true });
  const r = res.r;
  assert.deepEqual([r.ok, r.outcome, r.key, r.presetGone, r.mustList], [true, 'heldBack', null, 'already', false]);
  assert.equal(framesSince(t, at), 0);
  assert.deepEqual(r.deleted, []);
  assert.deepEqual(r.left, order.slice(1));
  assert.equal(r.leftBytes, plan.wavs.reduce((k, w) => k + w.size, 0));
  assert.equal(x.tr.stopped, null);
});

test('P4b1-S8 a Stop between files: stopped after the file being removed (one DeleteFile), the app-closing latch, the marker kept; the next remove is refused', async () => {
  const { x, t, sound, order, at } = await removeSetup();
  const res = await x.remove(sound, { isCancelled: () => t.deletes.length - at.deletes === 1 });
  const r = res.r;
  assert.equal(res.e, undefined, res.e?.message);
  assert.equal(framesSince(t, at), 1);
  assert.deepEqual([r.ok, r.outcome, r.stopped, r.mustList, r.cancelled, r.deleteSent], [false, 'stopped', REMOVE_CANCEL_WHY, true, true, true]);
  // the Stop is thrown as kind 'cancel' before the next delete's work: never a refusal of that delete (key null)
  assert.deepEqual([r.key, r.reason, r.uncounted], [null, null, []]);
  assert.deepEqual([r.deleted, r.leftFrom, r.left, r.inFlight], [[order[0]], 'plan', order.slice(1), null]);
  assert.equal(x.tr.stopped, 'Removing Flow1 stopped early: the app was closing.');
  assert.equal(x.marker?.kind, 'remove', 'the marker is kept');
  assert.equal(x.marker?.title, 'Flow1');
  assert.equal(x.h.releases.at(-1).stopped, REMOVE_CANCEL_WHY);
  const again = await x.remove(sound);
  assert.match(again.e.message, /Press Check the Orba first/);
  assert.equal(again.e.sentNothing, true);
});

test('P4b1-S9 a Stop before the first step: stopped (not refused, though the step that took it turned it into a refusal key); nothing deleted; latched', async () => {
  const { x, t, sound, at } = await removeSetup();
  const res = await x.remove(sound, { isCancelled: () => true });
  const r = res.r;
  assert.deepEqual([r.outcome, r.cancelled, r.stopped, r.mustList, r.key], ['stopped', true, REMOVE_CANCEL_WHY, true, 'guards']);
  assert.equal(framesSince(t, at), 0);
  assert.equal(r.deleteSent, false);
  assert.equal(r.leftFrom, 'plan');
  assert.equal(x.tr.stopped, 'Removing Flow1 stopped early: the app was closing.');
});

test('P4b1-S10 Artiphon Connect opens during the remove: stopped before the next delete (its work never runs), key null; a check that cannot run stops the same way with its own words', async () => {
  for (const [msg, why] of [[CONNECT_OPEN, CONNECT_STOP.open], [CONNECT_UNCHECKED, CONNECT_STOP.unchecked]]) {
    let armed = false;
    const { x, t, sound, plan, order, at } = await removeSetup({ connect: (k, tt) => (armed && tt.deletes.length >= 1 ? msg : null) });
    armed = true;
    const res = await x.remove(sound);
    const r = res.r;
    assert.equal(res.e, undefined, res.e?.message);
    assert.equal(r.deleteFrames, 1);
    assert.equal(framesSince(t, at), 1);
    assert.deepEqual([r.outcome, r.stopped, r.key, r.reason, r.uncounted, r.inFlight, r.mustList], ['stopped', why, null, null, [], null, true], msg);
    assert.deepEqual(r.deleted, [order[0]]);
    assert.equal(x.tr.stopped, `Removing Flow1 stopped early: ${why}.`);
    const steps = savedSteps(x);
    assert.equal(steps.filter(s => s.label === `delete ${plan.wavs[0].name}`).length, 0, 'the 2nd delete step never ran its work');
    assert.ok(steps.some(s => s.label === `delete ${plan.preset.name}` && s.ok));
  }
});

test('P4b1-S11 a lost DeleteFile reply (delete-noanswer:2): never resent; stopped; what is left worked out from the plan; the file in flight named; the release waits 10 s', async () => {
  const { x, t, sound, order, at } = await removeSetup();
  assert.equal(applyMockFault(t, 'delete-noanswer:2'), true);
  const res = await x.remove(sound);
  const r = res.r;
  assert.equal(res.e, undefined, res.e?.message);
  assert.equal(framesSince(t, at), 2, 'exactly 2 DeleteFile frames: the lost one is not sent again');
  assert.deepEqual([r.outcome, r.stopped, r.mustList, r.leftFrom, r.inFlight], ['stopped', 'the Orba stopped answering', true, 'plan', order[1]]);
  assert.deepEqual(r.deleted, [order[0]]);
  assert.deepEqual(r.left, order.slice(1), 'the file in flight may still be there');
  assert.equal(x.h.releases.at(-1).settleMs, 10000, 'settleMs = recoveryWaitMs');
  assert.equal(x.tr.stopped, 'Removing Flow1 stopped early: the Orba stopped answering.');
  assert.notEqual(x.marker, null);
});

test('P4b1-S12 a file left open at the stop: the 10 s wait and one extra Close (never recover()); the why says a file may be open (read before the settle); no DeleteFile', async () => {
  const { x, t, sound, plan, at } = await removeSetup();
  const target = plan.wavs[0].name;
  let armed = false;
  const isOpenRead = p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === target;
  t.fault(p => { if (isOpenRead(p)) armed = true; return armed && isClose(p); }, { mode: 'drop-reply', times: 1 });
  const res = await x.remove(sound);
  const r = res.r;
  assert.equal(res.e, undefined, res.e?.message);
  assert.deepEqual([r.outcome, r.stopped, r.mustList], ['stopped', 'a file may still be open on the Orba', true]);
  assert.equal(framesSince(t, at), 0, 'no DeleteFile (recover() would send one for the unfinished file)');
  assert.deepEqual(x.slept.slice(at.slept), [10000], 'the 10 s wait');
  const firstOpen = t.requests.findIndex((p, i) => i >= at.requests && isOpenRead(p));
  assert.ok(firstOpen > 0);
  assert.equal(t.requests.slice(firstOpen).filter(isClose).length, 2, 'the Close whose reply was lost, then one extra Close');
  assert.ok(x.logs.some(l => /^app-remove: after the stop: extra Close /.test(l)), x.logs.filter(l => /after the stop/.test(l)).join(' | '));
  assert.equal(x.tr.stopInfo.fileMayBeOpen, true, 'open at the stop');
  assert.equal(x.h.releases.at(-1).settleMs, 10000);
  assert.equal(x.tr.stopped, 'Removing Flow1 stopped early: a file may still be open on the Orba.');
});

test('P4b1-S13 refusals on the real stack: the key, nothing deleted, no latch, the marker cleared, no listing needed', async () => {
  const songFile = `Flow1Song_${'5'.repeat(32)}.artisong`;
  const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
  const CASES = [
    ['bassIsThis', ({ t }) => { t.regs.bassName = 'Flow1'; }],
    ['songUses', ({ t }) => { t.fs.addFile('/Songs', songFile, ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<SongEntry name="Mine" tempo="100.0" tagList="#mock" uuid="0">\r\n  <PresetRef fileName="Other_${'6'.repeat(32)}.artipreset" name="Flow1" fileHash="0"/>\r\n</SongEntry>\r\n`)); }, r => assert.equal(r.subject, 'Flow1Song')],
    ['songUnread', ({ t }) => { applyMockFault(t, 'song-unreadable'); }, r => assert.equal(r.subject, 'MockSong3')],
    ['orbaChanged', () => ({ expectedVersion: 'a'.repeat(40) })],
    ['extraFile', ({ t, plan }) => { t.fs.addFile(plan.poolDir, `Extra_${'7'.repeat(32)}.wav`, testWav(100, 1)); }, r => assert.equal(r.subject, 'Extra.wav')],
    ['presetDiffers', ({ t, plan }) => { const b = Uint8Array.from(plan.preset.bytes); b[b.length - 3] ^= 1; t.fs.addFile(plan.presetDir, plan.preset.name, b); }],
    ['onlyDifferent', ({ t, plan }) => {
      t.fs.remove(plan.presetDir, plan.preset.name);
      for (const w of plan.wavs.slice(1)) t.fs.remove(plan.poolDir, w.name);
      t.fs.addFile(plan.poolDir, plan.wavs[0].name, testWav(plan.wavs[0].size, 99));
    }, r => { assert.deepEqual(r.leftDifferent.map(d => d.words), [`sound file 1 of ${r.fileCount - 1}`]); assert.equal(r.leftFiles[0].different, true); }],
  ];
  for (const [key, arrange, more] of CASES) {
    const s = await removeSetup({ install: false });
    const o = arrange(s) || {};
    for (const [mode, go] of [['check', () => s.x.removeCheck(s.sound, o)], ['remove', () => s.x.remove(s.sound, o)]]) {
      const at = s.mark();
      const res = await go();
      assert.equal(res.e, undefined, `${key} ${mode}: ${res.e?.message}`);
      const r = res.r;
      assert.deepEqual([r.outcome, r.key, r.mustList, r.ok, r.deleteFrames, r.held], ['refused', key, false, false, 0, true], `${key} ${mode}`);
      assert.equal(framesSince(s.t, at), 0, `${key} ${mode}`);
      assert.equal(s.x.tr.stopped, null, `${key} ${mode}: no latch`);
      assert.equal(s.x.marker, null, `${key} ${mode}: the marker is cleared`);
      assert.ok(r.subject == null || !HEX32.test(r.subject), r.subject);
      assert.doesNotMatch(JSON.stringify(r), /nothing was removed|could not be read|uses Flow1/i, 'no refusal text in the result');
      more?.(r);
    }
  }
  // MockUsed1 (the seeded user sound a song uses) fails the gate: notMine/gate before any session, not songUses
  const x = await harness({ t: mock({ removeSeeds: true }) });
  const used = mockUsedSound();
  for (const go of [() => x.tr.removeAndVerify(used, null, { expectedVersion: V }), () => x.tr.checkRemoveOnOrba(used, null, { expectedVersion: V })]) {
    const r = await go();
    assert.deepEqual([r.outcome, r.key, r.reason, r.held, r.mustList, r.presetName], ['refused', 'notMine', 'gate', false, false, used.presetName]);
  }
  assert.equal(x.t.requests.length, 0);
  assert.equal(x.h.calls.length, 0);
  assert.ok(x.logs.some(l => l.startsWith(`plan ${used.presetName}: notMine (gate): rule `)), 'the gate refusal is logged with its rule');
});

test('P4b1-S14 removeOutcomeOf: every key and stop to its outcome; mustList; deleteSent from DeleteFile frames only; what is left; hints and subjects; no text or detail', () => {
  const s = FLOW();
  const P = planUserPresetRemove(s.presetName, s.presetBytes, s.samples);
  const O = pathsOf(P), SZ = sizesOf(P), nw = P.wavs.length;
  const base = (over = {}) => ({ presetGone: false, deleted: [], deletedUncounted: [], leftDifferent: [], absent: [], left: O.slice(), leftBytes: P.totalBytes, refused: false, refusedWhy: null, partly: false, pass: false, checkedOnly: false, wouldDelete: [], wouldDeleteBytes: 0, heldBack: false, steps: [], ...over });
  const refusedR = (key, extra = {}, over = {}) => base({ refused: true, refusedWhy: { key, text: `TEXT-${key}`, detail: `DETAIL-${key}`, ...extra }, ...over });
  const oc = (r, out = {}, top = {}) => removeOutcomeOf({ mode: 'remove', plan: P, title: 'Flow1', out: { result: r, why: null, threw: false, errorKind: null, error: null, deleteFrames: 0, ...out }, ...top });
  const pick = x => [x.outcome, x.key, x.mustList, x.leftFrom];
  const seen = new Set();
  const clean = x => { seen.add(x.outcome); const j = JSON.stringify(x); assert.doesNotMatch(j, /TEXT-|DETAIL-/, j.slice(0, 200)); return x; };
  // every refusal key of install.js, notPlain included
  for (const key of REMOVE_REFUSALS) assert.deepEqual(pick(clean(oc(refusedR(key)))), ['refused', key, false, 'checks'], key);
  // onlyDifferent: a pass that found only files that differ
  const od = clean(oc(base({ pass: true, nothingToDelete: true, presetGone: 'already', leftDifferent: [{ name: P.wavs[0].name, path: O[1], size: 5 }], left: [O[1]], leftBytes: 5 })));
  assert.deepEqual(pick(od), ['refused', 'onlyDifferent', false, 'checks']);
  // the stops (every one a stop, mustList, what is left worked out from the plan)
  for (const [what, r, out, cancelled] of [
    ['timeout', base(), { threw: true, errorKind: 'timeout', why: 'the Orba stopped answering' }],
    ['watchdog', base(), { threw: true, errorKind: 'watchdog', why: 'the Orba stayed busy' }],
    ['open file', base(), { threw: true, why: 'a file may still be open on the Orba' }],
    ['connect', base({ stepStop: { kind: 'connect', label: `delete ${P.wavs[0].name}` } }), { threw: true, errorKind: 'connect', why: CONNECT_STOP.open }],
    ['cancel', base({ stepStop: { kind: 'cancel', label: 'x' } }), { threw: true, errorKind: 'cancel', why: REMOVE_CANCEL_WHY }, true],
    ['a plain Error after a delete', base({ deleted: [O[0]] }), { threw: true, why: 'the remove stopped part way', deleteFrames: 1 }],
    ['NO_ANSWER_AFTER', base({ pass: true, deleted: O.slice(), left: [], leftBytes: 0 }), { why: 'the Orba did not answer after it', deleteFrames: O.length }],
  ]) {
    const x = clean(oc(r, out));
    assert.deepEqual(pick(x), ['stopped', null, true, 'plan'], what);
    assert.equal(x.cancelled, !!cancelled, what);
    assert.equal(x.stopped, out.why);
    assert.deepEqual(x.left, O.filter(p => !(r.deleted ?? []).includes(p)), what);
    // a pre-check never needs a listing, also when it stopped
    assert.equal(clean(oc(r, out, { mode: 'check' })).mustList, false, `${what} (check)`);
  }
  // a plain Error before any delete: a refusal (internal, thrown), what is left from the plan
  const th = clean(oc(base({ left: [] }), { threw: true }));
  assert.deepEqual([...pick(th), th.reason, th.left], ['refused', 'internal', false, 'plan', 'thrown', O]);
  // internal/noResult after a delete went out, and an uncounted file
  const nr = clean(oc(refusedR('internal', { reason: 'noResult', file: O[0] }, { deletedUncounted: [O[0]], left: O.slice(1) }), { deleteFrames: 1 }));
  assert.deepEqual([nr.outcome, nr.key, nr.reason, nr.mustList, nr.deleteSent, nr.uncounted], ['refused', 'internal', 'noResult', true, true, [O[0]]]);
  assert.ok(!nr.left.includes(O[0]));
  const un = clean(oc(base({ deleted: [O[0]], deletedUncounted: [O[1]] }), { threw: true, why: 'the Orba stopped answering', deleteFrames: 2 }));
  assert.deepEqual([un.outcome, un.mustList, un.inFlight, un.left], ['stopped', true, null, O.slice(2)], 'the uncounted file is not left, nor in flight');
  assert.equal(clean(oc(refusedR('internal', { reason: 'oneShot' }, { deletedUncounted: [O[0]] }), { deleteFrames: 1 })).mustList, true, 'uncounted: list first');
  // changedAtDelete: earlier files went, no listing needed; the file named by its words
  const cd = clean(oc(refusedR('changedAtDelete', { file: O[2] }, { deleted: [O[0], O[1]], left: O.slice(2) }), { deleteFrames: 2 }));
  assert.deepEqual([cd.outcome, cd.key, cd.mustList, cd.deleteSent, cd.subject], ['refused', 'changedAtDelete', false, true, `sound file 2 of ${nw}`]);
  // deleteSent is the DeleteFile frames only: a delete step that began but sent nothing (fileOpen) is not a delete
  const began = { deletesBegun: 1, lastDeleteName: P.wavs[0].name };
  const fo0 = clean(oc(refusedR('internal', { reason: 'fileOpen' }, began), { deleteFrames: 0 }));
  assert.deepEqual([fo0.deleteSent, fo0.mustList, fo0.inFlight], [false, false, null]);
  const fo1 = clean(oc(refusedR('internal', { reason: 'fileOpen' }, began), { deleteFrames: 1 }));
  assert.deepEqual([fo1.deleteSent, fo1.mustList, fo1.inFlight], [true, true, O[1]]);
  // a pass that left only files that differ is removed (not partly); partly is first-remove mode only
  const rm = clean(oc(base({ pass: true, presetGone: true, deleted: [O[0], ...O.slice(2)], leftDifferent: [{ name: P.wavs[0].name, path: O[1], size: 7 }], left: [O[1]], leftBytes: 7 }), { deleteFrames: O.length - 1 }));
  assert.deepEqual([rm.outcome, rm.ok, rm.mustList], ['removed', true, false]);
  assert.deepEqual(rm.leftFiles, [{ path: O[1], words: `sound file 1 of ${nw}`, size: 7, different: true }]);
  assert.deepEqual(rm.leftDifferent, [{ name: P.wavs[0].name, path: O[1], size: 7, words: `sound file 1 of ${nw}` }]);
  const pt = clean(oc(base({ partly: true, presetGone: true, deleted: [O[0]], left: O.slice(1), leftBytes: P.totalBytes - SZ[0] }), { deleteFrames: 1 }));
  assert.deepEqual([pt.outcome, pt.ok, pt.mustList, pt.leftFrom, pt.leftBytes], ['partly', true, false, 'checks', P.totalBytes - SZ[0]]);
  assert.deepEqual(pick(clean(oc(base({ heldBack: true, presetGone: 'already', left: O.slice(1) })))), ['heldBack', null, false, 'checks']);
  assert.deepEqual(pick(clean(oc(base({ pass: true, nothingToDelete: true, left: [], leftBytes: 0 })))), ['nothing', null, false, 'checks']);
  const ck = clean(oc(base({ pass: true, checkedOnly: true, wouldDelete: O.slice(), wouldDeleteBytes: P.totalBytes }), {}, { mode: 'check' }));
  assert.deepEqual([ck.outcome, ck.presetThere, ck.wouldDelete, ck.wouldDeleteBytes, ck.mustList], ['checked', true, O, P.totalBytes, false]);
  assert.deepEqual(pick(oc(base({ pass: true, checkedOnly: true }))), ['refused', 'internal', false, 'checks'], 'a check result in a remove is no remove (noOutcome)');
  assert.equal(oc(base({})).reason, 'noOutcome');
  // a crash in the work: a stop, a listing first, whatever the frames
  for (const frames of [0, 3]) {
    const cr = clean(removeOutcomeOf({ mode: 'remove', plan: P, title: 'Flow1', crashed: { why: 'the transfer stopped unexpectedly', deleteFrames: frames } }));
    assert.deepEqual([cr.outcome, cr.mustList, cr.stopped, cr.deleteSent, cr.leftFrom], ['stopped', true, 'the transfer stopped unexpectedly', frames > 0, 'plan']);
  }
  // a plan refusal: refused before any session, held false, its detail not in the result
  const pr = clean(removeOutcomeOf({ mode: 'remove', planRefusal: { key: 'notPlain', reason: 'plan', detail: 'DETAIL-plan' }, presetName: 'x' }));
  assert.deepEqual([pr.outcome, pr.key, pr.reason, pr.held, pr.mustList, pr.presetThere], ['refused', 'notPlain', 'plan', false, false, false]);
  // hints for bassUnsure (the last Bass name read)
  const hint = names => oc(refusedR('bassUnsure', {}, { bassNames: names })).hint;
  for (const b of ['Bass\u0080', 'A\tB', '---', 'é']) assert.equal(hint(['Orba 2 Bass', b]), 'bassNotPlain', JSON.stringify(b));
  assert.equal(hint(['Orba 2 Bass', 'Flow12']), 'bassLike');
  assert.equal(hint(['Flow12', null]), 'bassLike', 'the last name that is not empty');
  assert.equal(oc(refusedR('bassIsThis', {}, { bassNames: ['Flow1'] })).hint, null);
  // subjects: from the refusal's file only, never a 32-hex id
  const subj = (key, file) => oc(refusedR(key, { file })).subject;
  assert.equal(subj('songUses', `/Songs/Flow1Song_${'a'.repeat(32)}.artisong`), 'Flow1Song');
  assert.equal(subj('songUnread', `/Songs/${MOCK_SONGS.unreadable}`), 'MockSong3');
  assert.equal(subj('otherUses', `/Presets/Lead/Other_${'b'.repeat(32)}.artipreset`), 'Other');
  assert.equal(subj('otherUnread', '/Presets/Lead/Folder'), 'Folder');
  assert.equal(subj('extraFile', `${P.poolDir}/Extra_${'c'.repeat(32)}.wav`), 'Extra.wav');
  assert.equal(subj('stateUses', '/PersistentState.xml'), null);
  assert.equal(subj('presetDiffers', O[0]), null);
  assert.equal(oc(refusedR('songUses')).subject, null, 'no file, no subject');
  for (const key of [...REMOVE_REFUSALS, 'onlyDifferent']) {
    const x = oc(refusedR(key, { file: O[3] }, { left: O.slice() }));
    assert.ok(x.subject == null || !HEX32.test(x.subject), `${key}: ${x.subject}`);
    for (const f of x.leftFiles) assert.doesNotMatch(f.words, HEX32);
  }
  for (const o of ['removed', 'partly', 'nothing', 'checked', 'heldBack', 'refused', 'stopped']) assert.ok(seen.has(o), o);
  assert.deepEqual([...seen].filter(o => !REMOVE_OUTCOMES.includes(o)), []);
});

test('P4b1-S15 planRemove: the plan\'s own keys (notMine, factory, noPcCopy, notPlain), then always the gate (notMine, gate); the title decoded', async () => {
  const x = await harness();
  const good = FLOW();
  const ok = x.tr.planRemove(good);
  assert.ok(ok.plan);
  assert.equal(ok.title, 'Flow1');
  assert.ok(Array.isArray(ok.plan.soundNames) && ok.plan.soundNames.length, 'soundNames (checker note R1)');
  const samples = new Map(good.samples); samples.delete([...samples.keys()][2]);
  const flagged = makeSound({ stem: 'Flow1', edit: setAttr('PresetEntry', 'factory', '1') });
  const notPlain = { ...good, presetBytes: Uint8Array.from(String.fromCharCode(...good.presetBytes).replace('<SoundPreset', '<!-- x --><SoundPreset'), c => c.charCodeAt(0)) };
  for (const [sound, key, reason] of [
    [null, 'notMine', 'noSound'], ['x', 'notMine', 'noSound'],
    [{ ...good, presetName: 'bad name.artipreset' }, 'notMine', 'plan'],
    [flagged, 'factory', 'plan'],
    [{ ...good, samples }, 'noPcCopy', 'plan'],
    [notPlain, 'notPlain', 'plan'],
    [makeSound({ stem: 'Flow1', edit: setAttr('PresetEntry', 'description', 'my sound') }), 'notMine', 'gate'],
    [makeSound({ stem: 'Flow1', edit: setAttr('Compatibility', 'audioEngineMinor', '5') }), 'notMine', 'gate'],
    [makeSound({ stem: 'Flow1', presetName: `OTHER_${'1f0'.padEnd(32, '0')}.artipreset` }), 'notMine', 'gate'],
  ]) {
    const p = x.tr.planRemove(sound);
    assert.equal(p.plan, undefined, JSON.stringify(sound?.presetName));
    assert.deepEqual([p.key, p.reason], [key, reason], `${sound?.presetName}: ${p.detail}`);
  }
  assert.ok(x.logs.some(l => /^plan .*: notMine \(gate\): (rule \d|stem)/.test(l)));
  assert.equal(x.t.requests.length, 0);
  assert.equal(removeTitleOf({ title: 'A&amp;B\u0007' }), 'A&B');
  assert.equal(removeTitleOf({ title: '  Low &#66;oom  ' }), 'Low Boom');
  assert.equal(removeTitleOf(null), '');
  assert.equal(removeTitleOf({ title: 'x'.repeat(80) }).length, 64);
});

test('P4b1-S16 a remove marker left by a run that never finished: its own words with its title (or the stem); stopInfo kind remove; unknown and unreadable stay LEFTOVER_STOP', async () => {
  const name = `Flow1_${'1f'.padEnd(32, '0')}.artipreset`;
  for (const [m, words] of [[{ kind: 'remove', presetName: name, startedAt: 'then', title: 'Low Boom' }, 'Removing Low Boom stopped.'],
    [{ kind: 'remove', presetName: name, startedAt: 'then' }, 'Removing Flow1 stopped.'], [{ kind: 'remove', presetName: name, title: '' }, 'Removing Flow1 stopped.'],
    [{ kind: 'remove', presetName: 'odd', title: 7 }, 'Removing a sound stopped.']]) {
    const x = await harness({ marker: m });
    assert.equal(x.tr.stopped, words, JSON.stringify(m));
    assert.deepEqual(x.tr.stopInfo, { kind: 'remove', endedAt: x.clock, fileMayBeOpen: true, reconnected: false });
    assert.doesNotMatch(x.tr.stopped, /being sent/);
    const r = await x.remove(FLOW());
    assert.match(r.e.message, /Press Check the Orba first/);
    assert.equal(r.e.sentNothing, true);
  }
  for (const [m, kind] of [[{ kind: 'erase', presetName: name }, 'unknown'], [{ odd: 1 }, 'unknown']]) {
    const y = await harness({ marker: m });
    assert.equal(y.tr.stopped, LEFTOVER_STOP, kind);
    assert.equal(y.tr.stopInfo.kind, kind);
  }
});

test('P4b1-S17 latch words: a stopped pre-check says "Checking Flow1 on the Orba stopped early", a stopped remove "Removing Flow1 stopped early"', async () => {
  for (const [go, words] of [[(x, s) => x.removeCheck(s), 'Checking Flow1 on the Orba stopped early: the Orba stopped answering.'], [(x, s) => x.remove(s), 'Removing Flow1 stopped early: the Orba stopped answering.']]) {
    const { x, t, sound, at } = await removeSetup({ install: false });
    t.fault(MockTransport.match(GET, 0x03, 0x001b), { mode: 'drop-reply', times: 1 });   // the Bass name read gets no answer
    const res = await go(x, sound);
    assert.equal(res.e, undefined, res.e?.message);
    assert.equal(res.r.outcome, 'stopped');
    assert.equal(x.tr.stopped, words);
    assert.equal(framesSince(t, at), 0);
    assert.equal(res.r.mustList, res.r.mode === 'remove');
  }
});

test('P4b1-S18 listSoundOnOrba: one sound, all / some / none / odd with what is there; versionOk; the listing\'s hold, consent and latch; no marker', async () => {
  const { x, t, sound, plan } = await removeSetup({ install: false });
  const row = { ...rowOf(sound), part: 'bass' };   // as the engine sends it: the row's own part
  const list = (o = {}) => settle(x.tr.listSoundOnOrba(row, { consent: x.consent('list'), ...o }));
  const wavs = plan.wavs.map(w => w.name);
  const marks = x.marks.length;
  let res = await list({ expectedVersion: V });
  assert.equal(res.e, undefined, res.e?.message);
  assert.deepEqual([res.r.ok, res.r.row.result, res.r.versionOk, res.r.version], [true, 'all', true, V]);
  assert.deepEqual([res.r.there.preset, [...res.r.there.wavs].sort(), res.r.there.extra], [true, [...wavs].sort(), []]);
  assert.equal(x.h.calls.at(-1).reason, HOLD_REASONS.list);
  assert.equal((await list({ expectedVersion: 'b'.repeat(40) })).r.versionOk, false);
  assert.equal((await list()).r.versionOk, false, 'no version known: false');
  t.fs.remove(plan.presetDir, plan.preset.name);
  res = await list();
  assert.deepEqual([res.r.row.result, res.r.there.preset, res.r.there.wavs.length], ['some', false, wavs.length]);
  t.fs.addFile(plan.poolDir, 'Extra.wav', testWav(100, 2));
  res = await list();
  assert.deepEqual([res.r.row.result, res.r.there.extra], ['odd', ['Extra.wav']]);
  t.fs.remove(plan.poolDir, 'Extra.wav');
  for (const w of wavs) t.fs.remove(plan.poolDir, w);
  res = await list();
  assert.deepEqual([res.r.row.result, res.r.there], ['none', { preset: false, wavs: [], extra: [] }]);
  assert.equal(x.marks.length, marks, 'no marker written');
  assert.equal(t.requests.filter(DEL).length, 0);
  assert.equal(t.requests.filter(p => isCmd(p, SET, 0x09, 0x0001) || isCmd(p, SET, 0x09, 0x0008)).length, 0, 'nothing written');
  // a remove consent is not a listing's
  const bad = await settle(x.tr.listSoundOnOrba(row, { consent: x.consent('remove', sound) }));
  assert.match(bad.e.message, /^refused: /);
  // a row the PC copy cannot read: there is null
  const odd = await settle(x.tr.listSoundOnOrba({ id: 'x', part: 'bass', presetName: 'bad', presetBytes: null }, { consent: x.consent('list') }));
  assert.deepEqual([odd.r.row.result, odd.r.there], [null, null]);
  // a stop throws as listOnOrba does, and latches as a listing
  let versionDone = false;
  t.fault(p => { if (isClose(p)) versionDone = true; return versionDone && isCmd(p, GET, 0x01, 0x0010); }, { mode: 'drop-reply', times: 1 });
  const st = await list();
  assert.match(st.e?.message ?? '', /no reply/);
  assert.equal(x.tr.stopped, 'Listing what is on your Orba stopped early: the Orba stopped answering.');
  assert.equal(x.tr.stopInfo.kind, 'list');
  assert.equal(x.marks.length, marks, 'no marker on a stop either');
});

test('P4b1-S18b listSoundOnOrba: a Lead or Chord sound is looked for in its own part\'s folder (all, its settings file there); a row with no known part is refused before anything is read', async () => {
  for (const part of ['lead', 'chord']) {
    const { x, t, sound, plan } = await removeSetup({ install: false, sound: makeSound({ stem: 'Flow1', part }) });
    assert.equal(plan.presetDir, OWN_PARTS[part].dir, part);
    const res = await settle(x.tr.listSoundOnOrba({ ...rowOf(sound), part }, { consent: x.consent('list'), expectedVersion: V }));
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.row.result, res.r.there.preset, [...res.r.there.wavs].sort(), res.r.there.extra, res.r.versionOk],
      ['all', true, plan.wavs.map(w => w.name).sort(), [], true], part);
    assert.equal(t.requests.filter(DEL).length, 0);
    // no part, or one that is not Bass, Lead or Chord: refused, never looked for in /Presets/Bass; no hold, nothing read
    const at = { requests: t.requests.length, holds: x.h.calls.length };
    for (const p of [undefined, null, 'drum', '__proto__', 'Lead', 7]) {
      const bad = await settle(x.tr.listSoundOnOrba({ ...rowOf(sound), part: p }, { consent: x.consent('list') }));
      assert.match(bad.e?.message ?? '', /^refused: the sound to list has no known part/, String(p));
    }
    assert.deepEqual([t.requests.length, x.h.calls.length], [at.requests, at.holds], 'nothing read, no hold');
    assert.equal(x.tr.stopped, null);
  }
});

test('P4b1-S19 a plain throw after the first delete (no kind): the remove still resolves, stopped part way, a listing first, the marker kept', async () => {
  const { x, t, sound, order, at } = await removeSetup();
  const res = await x.remove(sound, { isCancelled: () => { if (t.deletes.length - at.deletes === 1) throw new Error('boom'); return false; } });
  assert.equal(res.e, undefined, res.e?.message);
  const r = res.r;
  assert.deepEqual([r.outcome, r.stopped, r.deleteSent, r.mustList, r.cancelled], ['stopped', 'the remove stopped part way', true, true, false]);
  assert.deepEqual(r.deleted, [order[0]]);
  assert.equal(framesSince(t, at), 1);
  assert.equal(x.marker?.kind, 'remove');
  assert.equal(x.tr.stopped, 'Removing Flow1 stopped early: the remove stopped part way.');
});

test('P4b1-S20 a throw after the hold (the transcript\'s log line throws): a result all the same, internal / afterRun; a DeleteFile that went out means a listing first', async () => {
  const hook = l => { if (l.startsWith('app-remove: ') && l.includes('frames out')) throw new Error('log broke'); };
  const a = await removeSetup({ logHook: hook });
  const ra = await a.x.remove(a.sound);
  assert.equal(ra.e, undefined, ra.e?.message);
  assert.deepEqual([ra.r.key, ra.r.reason, ra.r.outcome, ra.r.deleteSent, ra.r.mustList, ra.r.leftFrom, ra.r.held], ['internal', 'afterRun', 'refused', true, true, 'unknown', true]);
  assert.deepEqual([ra.r.deleted, ra.r.left, ra.r.leftFiles], [[], [], []]);
  assert.equal(ra.r.deleteFrames, a.order.length);
  assert.equal(a.x.tr.busy, false);
  const b = await removeSetup({ install: false, logHook: hook });
  b.t.regs.bassName = 'Flow1';
  const rb = await b.x.remove(b.sound);
  assert.equal(rb.e, undefined);
  assert.deepEqual([rb.r.key, rb.r.reason, rb.r.deleteSent, rb.r.mustList], ['internal', 'afterRun', false, false]);
  assert.equal(b.x.tr.busy, false);
});

test('P4b1-S21 nothing sent: a hold that fails, begin and the confirmation refuse with sentNothing; nothing is asked of the Orba, no marker', async () => {
  for (const go of [(x, s) => x.remove(s), (x, s) => x.removeCheck(s)]) {
    const x = await harness({ t: mock({ removeSeeds: true }), holdRefuse: 'not connected' });
    const { e } = await go(x, FLOW());
    assert.equal(e.message, 'not connected');
    assert.equal(e.sentNothing, true);
    assert.equal(x.t.requests.length, 0);
    assert.deepEqual(x.marks, [], 'the marker was never written');
    assert.equal(x.tr.busy, false);
    assert.equal(x.tr.stopped, null);
  }
  // before init, without a full host, while busy
  const n = await harness({ noInit: true });
  const ni = await n.remove(FLOW());
  assert.match(ni.e.message, /has not started up yet/);
  assert.equal(ni.e.sentNothing, true);
  const h = await harness({ hostOver: { connectCheck: async () => null } });
  const gap = await settle(h.tr.checkRemoveOnOrba(FLOW(), null));
  assert.match(gap.e.message, /not set up/);
  assert.equal(gap.e.sentNothing, true);
  const { x, sound } = await removeSetup({ install: false });
  const first = x.remove(sound);
  const busy = await x.removeCheck(sound);
  assert.match(busy.e.message, /another sound transfer is still running/);
  assert.equal(busy.e.sentNothing, true);
  assert.equal((await first).r.outcome, 'removed');
  // the marker cannot be written: refused, nothing sent after the hold
  const m = await removeSetup({ install: false });
  const host = { connectCheck: async () => null, saveTranscript: async () => {}, transferState: { get: async () => null, set: async () => { throw new Error('disk full'); }, clear: async () => {} } };
  const tr = createSoundTransfer({ hold: m.x.h.hold, host, sessionOptions: { timeoutMs: 60 }, sleep: async () => {}, now: () => m.x.clock });
  await tr.init();
  const before = m.t.requests.length;
  const mk = await settle(tr.removeAndVerify(m.sound, { kind: 'remove', presetName: m.plan.preset.name, fileCount: m.order.length, at: m.x.clock }, { expectedVersion: V }));
  assert.match(mk.e.message, /could not note that a transfer is starting/);
  assert.equal(mk.e.sentNothing, true);
  assert.equal(m.t.requests.length, before);
});

test('P4b1-S22 progress: no file named during the song, state and other-sound checks; the bar moves only with the sound\'s own read-backs; the skipped step and the 10 s wait name no file', async () => {
  const { x, sound, plan } = await removeSetup();
  const steps = [];
  const res = await x.remove(sound, { stopAfterPreset: true, onStep: s => { steps.push(s); x.advance(PROGRESS_MS); } });
  assert.equal(res.r.outcome, 'partly');
  const n = plan.wavs.length + 1;
  assert.ok(steps.every(s => s.file.n === n && s.bytesTotal === 2 * plan.totalBytes));
  const checks = steps.filter(z => /songs|saved settings|other sounds|Bass|list of its own files|sound files|Checking the Orba/.test(z.label));
  assert.ok(checks.length > 5);
  for (const s of checks) assert.equal(s.file.i, 0, s.label);
  const firstPre = steps.findIndex(s => s.phase === 'precheck');
  assert.ok(firstPre > 0);
  assert.ok(steps.slice(0, firstPre).every(s => s.bytesDone === 0), 'nothing before the first read-back');
  assert.ok(steps.filter(s => s.phase === 'precheck').every(s => s.file.i >= 1 && /^Checking file \d+ of \d+$/.test(s.label)));
  assert.ok(steps.some(s => s.phase === 'delete' && s.file.i === 1 && s.label === `Removing file 1 of ${n}`));
  assert.ok(!steps.some(s => /preset|sample|[0-9a-f]{32}|\//i.test(s.label)), steps.map(s => s.label).join(' | '));
  // the full run: bytesDone reaches the total only in the delete phase of the last file (or at the end)
  const steps2 = [];
  const res2 = await x.remove(sound, { onStep: s => { steps2.push(s); x.advance(PROGRESS_MS); } });
  assert.equal(res2.r.outcome, 'removed');
  const skipped = steps2.filter(s => s.label === 'The settings file is not on your Orba. Only sound files are removed.');
  assert.ok(skipped.length >= 1);
  assert.ok(skipped.every(s => s.file.i === 0 && s.phase === 'delete'));
  const full = steps2.findIndex(s => s.bytesDone === s.bytesTotal);
  assert.ok(full >= 0);
  assert.ok(steps2[full].phase === 'done' || (steps2[full].phase === 'delete' && steps2[full].file.i === n), JSON.stringify(steps2[full]));
  // the 10 s wait after a file left open names no file
  const y = await removeSetup({ install: false });
  let armed = false;
  y.t.fault(p => { if (isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === y.plan.wavs[0].name) armed = true; return armed && isClose(p); }, { mode: 'drop-reply', times: 1 });
  const steps3 = [];
  await y.x.remove(y.sound, { onStep: s => { steps3.push(s); y.x.advance(PROGRESS_MS); } });
  const wait = steps3.filter(s => s.phase === 'recover');
  assert.ok(wait.length >= 1, steps3.map(s => s.phase).join(' '));
  assert.ok(wait.every(s => s.file.i === 0 && s.label === 'Waiting 10 seconds for the Orba'));
});

test('P4b1-S23 the round-4 reasons (caseTwin, bareId, oneShot, noResult, notPlain at a delete): each under its key, its reason kept for the engine, its text and detail only in the log', async () => {
  const s = FLOW();
  const P = planUserPresetRemove(s.presetName, s.presetBytes, s.samples);
  const O = pathsOf(P);
  const base = (over = {}) => ({ presetGone: false, deleted: [], deletedUncounted: [], leftDifferent: [], absent: [], left: O.slice(), leftBytes: P.totalBytes, refused: false, refusedWhy: null, partly: false, pass: false, checkedOnly: false, wouldDelete: [], wouldDeleteBytes: 0, heldBack: false, steps: [], ...over });
  const oc = (mode, key, why, over = {}, out = {}) => removeOutcomeOf({ mode, plan: P, title: 'Flow1', out: { result: base({ refused: true, refusedWhy: { key, text: `TEXT-${key}`, detail: `DETAIL-${key}`, ...why }, ...over }), why: null, threw: false, errorKind: null, error: null, deleteFrames: 0, ...out } });
  const pick = x => [x.outcome, x.key, x.reason, x.mustList, x.deleteSent];
  const ROWS = [
    ['caseTwin: the settings file', ['presetDiffers', { reason: 'caseTwin', file: O[0] }], ['refused', 'presetDiffers', 'caseTwin', false, false], null],
    ['caseTwin: the pool folder', ['extraFile', { reason: 'caseTwin', file: P.poolDir }], ['refused', 'extraFile', 'caseTwin', false, false], 'Flow1'],
    ['caseTwin: a sound file', ['extraFile', { reason: 'caseTwin', file: O[2] }], ['refused', 'extraFile', 'caseTwin', false, false], undefined],
    ['bareId: a song', ['songUses', { reason: 'bareId', file: `/Songs/Mine_${'8'.repeat(32)}.artisong` }], ['refused', 'songUses', 'bareId', false, false], 'Mine'],
    ['bareId: another sound', ['otherUses', { reason: 'bareId', file: `/Presets/Lead/Other_${'9'.repeat(32)}.artipreset` }], ['refused', 'otherUses', 'bareId', false, false], 'Other'],
    ['bareId: the saved state', ['stateUses', { reason: 'bareId', file: '/PersistentState.xml' }], ['refused', 'stateUses', 'bareId', false, false], null],
    ['oneShot before any delete', ['internal', { reason: 'oneShot' }], ['refused', 'internal', 'oneShot', false, false], null],
    ['oneShot at a delete that went out (uncounted)', ['internal', { reason: 'oneShot', file: O[1] }, { deleted: [O[0]], deletedUncounted: [O[1]], presetGone: true }, { deleteFrames: 2 }], ['refused', 'internal', 'oneShot', true, true], null],
    ['noResult of a Bass read (nothing deleted: a listing first all the same)', ['internal', { reason: 'noResult' }], ['refused', 'internal', 'noResult', true, false], null],
    ['notPlain at the first delete (nothing sent)', ['internal', { reason: 'notPlain', file: O[0] }], ['refused', 'internal', 'notPlain', false, false], null],
    ['notPlain at a later delete', ['internal', { reason: 'notPlain', file: O[1] }, { deleted: [O[0]], presetGone: true }, { deleteFrames: 1 }], ['refused', 'internal', 'notPlain', true, true], null],
  ];
  for (const [what, args, want, subject] of ROWS) {
    const x = oc('remove', ...args);
    assert.deepEqual(pick(x), want, what);
    assert.doesNotMatch(JSON.stringify(x), /TEXT-|DETAIL-/, what);
    if (subject !== undefined) assert.equal(x.subject, subject, what);
    assert.ok(x.subject == null || !HEX32.test(x.subject), `${what}: ${x.subject}`);
    // the same refusal in a pre-check never asks for a listing
    assert.equal(oc('check', ...args).mustList, false, `${what} (check)`);
  }
  // On the real stack: a song that names Flow1 only by its settings file's 32-hex id (reason bareId). The result keeps the
  // key and the reason; the refusal's text is logged (one line with the reason), never put in the result.
  const r1 = await removeSetup({ install: false });
  const id = /_([0-9a-f]{32})\.artipreset$/i.exec(r1.plan.preset.name)[1];
  const ascii = t => Uint8Array.from(t, c => c.charCodeAt(0));
  r1.t.fs.addFile('/Songs', `Mine_${'8'.repeat(32)}.artisong`, ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<SongEntry name="Mine" tempo="100.0" tagList="#mock" uuid="0">\r\n  <PresetRef fileName="Renamed_${id}.artipreset" name="Renamed" fileHash="0"/>\r\n</SongEntry>\r\n`));
  for (const [mode, go] of [['check', () => r1.x.removeCheck(r1.sound)], ['remove', () => r1.x.remove(r1.sound)]]) {
    const at = r1.mark();
    const logsAt = r1.x.logs.length;
    const res = await go();
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual(pick(res.r), ['refused', 'songUses', 'bareId', false, false], mode);
    assert.equal(res.r.subject, 'Mine');
    assert.equal(framesSince(r1.t, at), 0);
    assert.equal(r1.x.tr.stopped, null);
    assert.equal(r1.x.marker, null);
    assert.doesNotMatch(JSON.stringify(res.r), /uses Flow1/);
    const line = r1.x.logs.slice(logsAt).filter(l => l.startsWith(`${mode === 'check' ? 'remove check' : 'remove'} ${r1.plan.preset.name}: `));
    assert.deepEqual(line, [`${mode === 'check' ? 'remove check' : 'remove'} ${r1.plan.preset.name}: refused songUses (bareId): Mine uses Flow1.`], mode);
  }
});

test('P4b1-S24 a read the Orba answers with an error refuses with its key (SPEC 6.8 item 8; no latch); a reply that is no answer stops the run, also before any delete', async () => {
  const BASS_READ = MockTransport.match(GET, 0x03, 0x001b);
  for (const [mode, go, words] of [['check', (x, sd) => x.removeCheck(sd), 'Checking Flow1 on the Orba stopped early: the Orba reported a problem.'],
    ['remove', (x, sd) => x.remove(sd), 'Removing Flow1 stopped early: the Orba reported a problem.']]) {
    // an error answer (01 00 0F) to the Bass name read: bassUnread, a refusal like any other
    const a = await removeSetup({ install: false });
    a.t.fault(BASS_READ, { mode: 'reply', reply: [0x01, 0x00, 0x0f], times: 1 });
    const ra = await go(a.x, a.sound);
    assert.equal(ra.e, undefined, ra.e?.message);
    assert.deepEqual([ra.r.outcome, ra.r.key, ra.r.stopped, ra.r.mustList, ra.r.deleteFrames], ['refused', 'bassUnread', null, false, 0], mode);
    assert.equal(a.x.tr.stopped, null, `${mode}: no latch`);
    assert.equal(a.x.marker, null, `${mode}: the marker is cleared`);
    assert.equal(framesSince(a.t, a.at), 0);
    // a reply that is not an answer (an ACK 00 to a GET: kind 'protocol'): a stop, latched, though the step turned it into bassUnread
    const b = await removeSetup({ install: false });
    b.t.fault(BASS_READ, { mode: 'reply', reply: [0x01, 0x00, 0x00], times: 1 });
    const rb = await go(b.x, b.sound);
    assert.equal(rb.e, undefined, rb.e?.message);
    assert.deepEqual([rb.r.outcome, rb.r.key, rb.r.stopped, rb.r.mustList, rb.r.deleteFrames], ['stopped', 'bassUnread', 'the Orba reported a problem', mode === 'remove', 0], mode);
    assert.equal(b.x.tr.stopped, words);
    assert.notEqual(b.x.marker, null, `${mode}: the marker is kept`);
    assert.equal(framesSince(b.t, b.at), 0);
  }
});

test('P4b1-S25 each run reads the Orba afresh: a sound file changed just before its delete is changedAtDelete (the settings file already gone); after a passing pre-check, a song that names Flow1, then a changed settings file, refuse the remove', async () => {
  const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
  // (a) The Connect check just before the 2nd delete changes that sound file's last byte on the simulated Orba.
  let target = null, changed = 0;
  const a = await removeSetup({ install: false, connect: (k, tt) => {
    if (target && tt.deletes.length === 1 && changed === 0) {
      const n = tt.fs.get(target.dir, target.name);
      const b = Uint8Array.from(n.data); b[b.length - 1] ^= 1;
      tt.fs.addFile(target.dir, target.name, b, { attr: n.attr });
      changed++;
    }
    return null;
  } });
  target = a.plan.wavs[0];
  const ra = await a.x.remove(a.sound);
  assert.equal(ra.e, undefined, ra.e?.message);
  assert.equal(changed, 1, 'the file was changed once, just before its delete');
  assert.deepEqual([ra.r.outcome, ra.r.key, ra.r.reason, ra.r.mustList, ra.r.deleteSent, ra.r.deleteFrames, ra.r.stopped], ['refused', 'changedAtDelete', null, false, true, 1, null]);
  assert.equal(ra.r.subject, `sound file 1 of ${a.plan.wavs.length}`);
  assert.deepEqual(ra.r.deleted, [a.order[0]]);
  assert.deepEqual(deletedSince(a.t, a.at), [a.order[0]], 'only the settings file went');
  assert.equal(framesSince(a.t, a.at), 1);
  assert.ok(a.t.fs.get(target.dir, target.name), 'the changed file is still there');
  assert.equal(a.x.tr.stopped, null, 'no latch');
  assert.doesNotMatch(JSON.stringify(ra.r), /changed on your Orba/, 'no refusal text in the result');
  // (b) A pre-check that passes, then the Orba changes before the remove: each remove reads it again.
  const b = await removeSetup({ install: false });
  const pre = await b.x.removeCheck(b.sound);
  assert.equal(pre.e, undefined, pre.e?.message);
  assert.equal(pre.r.outcome, 'checked');
  const song = `Later_${'7'.repeat(32)}.artisong`;
  b.t.fs.addFile('/Songs', song, ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<SongEntry name="Later" tempo="100.0" tagList="#mock" uuid="0">\r\n  <PresetRef fileName="${b.plan.preset.name}" name="Flow1" fileHash="0"/>\r\n</SongEntry>\r\n`));
  let at = b.mark();
  const rb = await b.x.remove(b.sound);
  assert.equal(rb.e, undefined, rb.e?.message);
  assert.deepEqual([rb.r.outcome, rb.r.key, rb.r.mustList, rb.r.deleteFrames], ['refused', 'songUses', false, 0]);
  assert.equal(rb.r.subject, 'Later');
  assert.equal(framesSince(b.t, at), 0);
  // the song goes, the settings file changes: the next remove refuses presetDiffers, nothing deleted
  b.t.fs.remove('/Songs', song);
  const p = Uint8Array.from(b.plan.preset.bytes); p[p.length - 3] ^= 1;
  b.t.fs.addFile(b.plan.presetDir, b.plan.preset.name, p);
  at = b.mark();
  const rc = await b.x.remove(b.sound);
  assert.equal(rc.e, undefined, rc.e?.message);
  assert.deepEqual([rc.r.outcome, rc.r.key, rc.r.mustList, rc.r.deleteFrames], ['refused', 'presetDiffers', false, 0]);
  assert.equal(framesSince(b.t, at), 0);
  // the settings file put back as the PC copy: the remove goes through
  b.t.fs.addFile(b.plan.presetDir, b.plan.preset.name, b.plan.preset.bytes);
  at = b.mark();
  const rd = await b.x.remove(b.sound);
  assert.equal(rd.e, undefined, rd.e?.message);
  assert.equal(rd.r.outcome, 'removed');
  assert.deepEqual(deletedSince(b.t, at), b.order);
  assert.equal(b.x.tr.stopped, null);
});

test('P4b1-S26 each run plans its own sound afresh: two sounds checked and removed one after the other by one transfer; each run deletes only its own files, under its own title', async () => {
  const { x, t, sound, order, mark } = await removeSetup();
  const two = makeSound({ stem: 'Flow2', seed: 2 });
  const ins = await x.install(two);
  assert.equal(ins.e, undefined, ins.e?.message);
  const plan2 = x.tr.planRemove(two).plan;
  assert.ok(plan2, 'Flow2 plans for a remove');
  const order2 = pathsOf(plan2);
  assert.equal(order2.some(p => order.includes(p)), false, 'no file shared');
  const c1 = await x.removeCheck(sound);
  assert.deepEqual([c1.e, c1.r.outcome, c1.r.title, c1.r.wouldDelete], [undefined, 'checked', 'Flow1', order]);
  const c2 = await x.removeCheck(two);
  assert.deepEqual([c2.e, c2.r.outcome, c2.r.title, c2.r.wouldDelete], [undefined, 'checked', 'Flow2', order2]);
  const at1 = mark();
  const r1 = await x.remove(sound);
  assert.deepEqual([r1.e, r1.r.outcome, r1.r.title, r1.r.presetName], [undefined, 'removed', 'Flow1', sound.presetName]);
  assert.deepEqual(deletedSince(t, at1), order);
  const at2 = mark();
  const r2 = await x.remove(two);
  assert.deepEqual([r2.e, r2.r.outcome, r2.r.title, r2.r.presetName, r2.r.fileCount], [undefined, 'removed', 'Flow2', two.presetName, order2.length]);
  assert.deepEqual(deletedSince(t, at2), order2, 'only Flow2\'s files, in its own delete order');
  assert.equal(x.marks.slice(at2.marks)[0][1].title, 'Flow2', 'the marker names Flow2');
});

test('P4b1-S27 a crash in the work whose DeleteFile count is not known counts as one that went out (deleteSent, a listing first); an uncounted delete asks for a listing whatever the count says', () => {
  const s = FLOW();
  const P = planUserPresetRemove(s.presetName, s.presetBytes, s.samples);
  for (const crashed of [{ why: 'the transfer stopped unexpectedly' }, { why: 'x', deleteFrames: NaN }, { why: 'x', deleteFrames: -1 }, { why: 'x', deleteFrames: '2' }, { why: 'x', deleteFrames: null }]) {
    const r = removeOutcomeOf({ mode: 'remove', plan: P, title: 'Flow1', crashed });
    assert.deepEqual([r.outcome, r.deleteSent, r.deleteFrames, r.mustList, r.leftFrom], ['stopped', true, 1, true, 'plan'], JSON.stringify(crashed));
  }
  const z = removeOutcomeOf({ mode: 'remove', plan: P, title: 'Flow1', crashed: { why: 'x', deleteFrames: 0 } });
  assert.deepEqual([z.deleteSent, z.deleteFrames, z.mustList], [false, 0, true], 'a known 0: none went out, still a stop');
  // A file in deletedUncounted is gone from the Orba: a listing first on its own, also when the count says no DeleteFile
  // went out (the result must not hang on the count alone), and never in left.
  const O = pathsOf(P);
  for (const reason of ['oneShot', 'notPlain', null]) {
    const u = removeOutcomeOf({ mode: 'remove', plan: P, title: 'Flow1', out: { result: { deleted: [], deletedUncounted: [O[0]], leftDifferent: [], absent: [], left: O.slice(1), refused: true, refusedWhy: { key: 'internal', text: 'x', reason } }, why: null, threw: false, deleteFrames: 0 } });
    assert.deepEqual([u.outcome, u.key, u.deleteSent, u.mustList, u.uncounted, u.left.includes(O[0])], ['refused', 'internal', false, true, [O[0]], false], String(reason));
  }
});

// ---- P4b1, the checkers' review (2026-12-06): the crash branch on the real stack, a log that throws, the plan's own bytes,
// and the remove's options. Each "(a)", "(b)", ... names one setup; the mutation rows of mut-p4b1 say which one fails.
test('P4b1-S28 held() throws after the work started: the run resolves through the crash branch (never sentNothing): stopped, the DeleteFiles counted from the session, a listing first, latched, the marker kept', async () => {
  const UNEXPECTED = 'the transfer stopped unexpectedly';
  const broke = () => { throw new Error('log broke'); };
  // A release that fails when armed (the fake hold returns this thenable), so held() itself throws after a clean run.
  let breakRelease = false;
  const releaseValue = { then: (ok, no) => (breakRelease ? no(new Error('release broke')) : ok({ mode: 'control', modeReason: '' })) };
  // (a) a lost DeleteFile reply (delete-noanswer:2); held latches, then its "universal stop" log line throws.
  {
    const { x, t, sound, order, at } = await removeSetup({ logHook: l => { if (/^app-remove: universal stop: /.test(l)) broke(); } });
    assert.equal(applyMockFault(t, 'delete-noanswer:2'), true);
    const res = await x.remove(sound);
    assert.equal(res.e, undefined, res.e?.message);
    const r = res.r;
    assert.deepEqual([r.ok, r.mode, r.outcome, r.stopped, r.key, r.held], [false, 'remove', 'stopped', UNEXPECTED, null, true]);
    assert.equal(framesSince(t, at), 2);
    assert.deepEqual([r.deleteSent, r.deleteFrames, r.mustList, r.leftFrom], [true, 2, true, 'plan'], 'the DeleteFile count is the session\'s');
    assert.deepEqual([r.deleted, r.left], [[], order], 'the result is lost: every file may still be there');
    assert.equal(x.tr.stopped, 'Removing Flow1 stopped early: the Orba stopped answering.', 'held latched before its log line threw');
    assert.equal(x.tr.stopInfo.kind, 'remove');
    assert.deepEqual([x.marker?.kind, x.marker?.title], ['remove', 'Flow1'], 'the marker is kept');
    assert.equal(x.h.releases.at(-1).stopped, 'the Orba stopped answering');
    assert.equal(x.tr.busy, false);
    assert.match(x.saved.at(-1).file, /^app-remove-.*\.json$/);
    assert.equal(JSON.parse(x.saved.at(-1).text).result.crashed, true, 'the crash branch saved the session');
    const again = await x.remove(sound);
    assert.match(again.e.message, /Press Check the Orba first/);
    assert.equal(again.e.sentNothing, true);
  }
  // (b) a clean full remove whose release fails and whose release log line throws: held throws with no latch set, so
  // the crash branch latches; every DeleteFile went out (the session's count), the marker was never cleared.
  {
    const { x, t, sound, order, at } = await removeSetup({ releaseValue, logHook: l => { if (/^app-remove: release: /.test(l)) broke(); } });
    breakRelease = true;
    const res = await x.remove(sound);
    breakRelease = false;
    assert.equal(res.e, undefined, res.e?.message);
    const r = res.r;
    assert.deepEqual([r.outcome, r.stopped, r.deleteSent, r.deleteFrames, r.mustList, r.leftFrom], ['stopped', UNEXPECTED, true, order.length, true, 'plan']);
    assert.deepEqual(deletedSince(t, at), order, 'the Orba removed every file');
    assert.equal(framesSince(t, at), order.length);
    assert.equal(x.tr.stopped, `Removing Flow1 stopped early: ${UNEXPECTED}.`, 'the crash branch set the latch');
    assert.deepEqual(x.tr.stopInfo, { kind: 'remove', endedAt: x.clock, fileMayBeOpen: true, reconnected: false });
    assert.deepEqual([x.marker?.kind, x.marker?.presetName], ['remove', sound.presetName], 'the marker is kept');
    assert.equal(x.tr.busy, false);
  }
  // (c) the pre-check: the Bass name read gets no answer; held latches, then its "universal stop" log line throws.
  {
    const { x, t, sound, at } = await removeSetup({ install: false, logHook: l => { if (/^app-removecheck: universal stop: /.test(l)) broke(); } });
    t.fault(MockTransport.match(GET, 0x03, 0x001b), { mode: 'drop-reply', times: 1 });
    const res = await x.removeCheck(sound);
    assert.equal(res.e, undefined, res.e?.message);
    const r = res.r;
    assert.deepEqual([r.ok, r.mode, r.outcome, r.stopped, r.deleteSent, r.deleteFrames, r.mustList, r.wouldDelete], [false, 'check', 'stopped', UNEXPECTED, false, 0, false, []]);
    assert.equal(framesSince(t, at), 0);
    assert.equal(x.tr.stopped, 'Checking Flow1 on the Orba stopped early: the Orba stopped answering.');
    assert.equal(x.tr.stopInfo.kind, 'verify');
    assert.equal(x.marker?.kind, 'verify', 'the marker is kept');
    assert.equal(x.tr.busy, false);
    // latched: the next pre-check and the next remove are refused until Check the Orba, nothing sent
    const before = t.requests.length;
    for (const go of [() => x.removeCheck(sound), () => x.remove(sound)]) {
      const again = await go();
      assert.match(again.e?.message ?? '(resolved)', /Press Check the Orba first/);
      assert.equal(again.e.sentNothing, true);
    }
    assert.equal(t.requests.length, before);
  }
  // (d) a passing pre-check whose release fails and whose release log line throws: the crash branch latches as a check.
  {
    const { x, t, sound, at } = await removeSetup({ install: false, releaseValue, logHook: l => { if (/^app-removecheck: release: /.test(l)) broke(); } });
    breakRelease = true;
    const res = await x.removeCheck(sound);
    breakRelease = false;
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.mode, res.r.outcome, res.r.stopped, res.r.deleteFrames, res.r.mustList], ['check', 'stopped', UNEXPECTED, 0, false]);
    assert.equal(framesSince(t, at), 0);
    assert.equal(x.tr.stopped, `Checking Flow1 on the Orba stopped early: ${UNEXPECTED}.`);
    assert.deepEqual(x.tr.stopInfo, { kind: 'verify', endedAt: x.clock, fileMayBeOpen: true, reconnected: false });
    assert.equal(x.marker?.kind, 'verify');
  }
  // (e) the work itself throws (the extra Close's log line, after a file was left open inside the 2nd delete) and held's
  // own "internal error" log line throws too: the release still carries the stop and the 10 s wait.
  {
    let at = null;
    const { x, t, sound, plan, ...s } = await removeSetup({ logHook: l => { if (/^app-remove: (after the stop|internal error): /.test(l)) broke(); } });
    at = s.at;
    const target = plan.wavs[0].name;
    let armed = false;
    const isOpenRead = p => isCmd(p, SET, 0x09, 0x0000) && slotText(p.slice(132, 260)) === target;
    t.fault(p => { if (t.deletes.length > at.deletes && isOpenRead(p)) armed = true; return armed && isClose(p); }, { mode: 'drop-reply', times: 1 });
    const res = await x.remove(sound);
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.outcome, res.r.stopped, res.r.deleteSent, res.r.deleteFrames, res.r.mustList], ['stopped', UNEXPECTED, true, 1, true]);
    assert.equal(framesSince(t, at), 1);
    assert.ok(x.logs.some(l => /^app-remove: after the stop: extra Close /.test(l)), 'the work threw at the extra Close\'s log line');
    assert.deepEqual([x.h.releases.at(-1).stopped, x.h.releases.at(-1).settleMs], [UNEXPECTED, 10000], 'the release carries the stop and waits 10 s');
    assert.equal(x.tr.stopped, `Removing Flow1 stopped early: ${UNEXPECTED}.`);
    assert.equal(x.tr.stopInfo.fileMayBeOpen, true);
    assert.equal(x.marker?.kind, 'remove');
    assert.ok(x.slept.slice(at.slept).includes(10000));
  }
});

test('P4b1-S29 a log that throws never decides a step: fn\'s own value is counted, fn\'s own error decides, a stop is recorded before its log line; the result\'s own log line cannot make it afterRun', async () => {
  const broke = () => { throw new Error('log broke'); };
  // (a) every step's "ok" line throws: the remove still counts every delete (fn's own value), nothing uncounted.
  {
    const { x, t, sound, order, at } = await removeSetup({ logHook: l => { if (/^app-remove: .*: ok \(\d+ ms\)$/.test(l)) broke(); } });
    const res = await x.remove(sound);
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.outcome, res.r.key, res.r.uncounted, res.r.mustList], ['removed', null, [], false]);
    assert.deepEqual([res.r.deleted, deletedSince(t, at)], [order, order]);
    assert.ok(savedSteps(x).filter(s => s.ok && s.label.startsWith('delete ')).length === order.length, 'each step is still recorded');
    assert.equal(x.tr.stopped, null);
  }
  // (b) a sound file changed just before its delete (as S25 (a)), and the step's "FAILED" line throws: fn's own refusal
  // decides (changedAtDelete), never "the remove stopped part way".
  {
    let target = null, changed = 0;
    const s = await removeSetup({ install: false, logHook: l => { if (/^app-remove: .*: FAILED: /.test(l)) broke(); }, connect: (k, tt) => {
      if (target && tt.deletes.length === 1 && changed === 0) {
        const n = tt.fs.get(target.dir, target.name);
        const b = Uint8Array.from(n.data); b[b.length - 1] ^= 1;
        tt.fs.addFile(target.dir, target.name, b, { attr: n.attr });
        changed++;
      }
      return null;
    } });
    target = s.plan.wavs[0];
    const res = await s.x.remove(s.sound);
    assert.equal(res.e, undefined, res.e?.message);
    assert.equal(changed, 1);
    assert.deepEqual([res.r.outcome, res.r.key, res.r.stopped, res.r.deleteFrames, res.r.mustList], ['refused', 'changedAtDelete', null, 1, false]);
    assert.equal(s.x.tr.stopped, null);
  }
  // (c) Artiphon Connect opens before the 2nd delete and the stepper's "stopped before" line throws: still a Connect stop.
  {
    let armed = false;
    const s = await removeSetup({ connect: (k, tt) => (armed && tt.deletes.length >= 1 ? CONNECT_OPEN : null), logHook: l => { if (/^app-remove: stopped before "/.test(l)) broke(); } });
    armed = true;
    const res = await s.x.remove(s.sound);
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.outcome, res.r.stopped, res.r.key, res.r.deleteFrames], ['stopped', CONNECT_STOP.open, null, 1]);
    assert.equal(s.x.tr.stopped, `Removing Flow1 stopped early: ${CONNECT_STOP.open}.`);
  }
  // (d) a Stop after the first file and the same line throws: still the app-closing stop.
  {
    const s = await removeSetup({ logHook: l => { if (/^app-remove: stopped before "/.test(l)) broke(); } });
    const res = await s.x.remove(s.sound, { isCancelled: () => s.t.deletes.length - s.at.deletes === 1 });
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.outcome, res.r.stopped, res.r.cancelled, res.r.deleteFrames], ['stopped', REMOVE_CANCEL_WHY, true, 1]);
  }
  // (e) the result's own log line throws: the result made stands (removed, checked), never internal / afterRun.
  {
    const s = await removeSetup({ logHook: l => { if (/^remove (check )?\S+\.artipreset: /.test(l)) broke(); } });
    const pre = await s.x.removeCheck(s.sound);
    assert.deepEqual([pre.e, pre.r.outcome, pre.r.reason], [undefined, 'checked', null]);
    const res = await s.x.remove(s.sound);
    assert.deepEqual([res.e, res.r.outcome, res.r.reason, res.r.deleted, res.r.leftFrom], [undefined, 'removed', null, s.order, 'checks']);
  }
});

test('P4b1-S30 the plan is made from copies of the caller\'s bytes (a change in place later changes nothing), and both runs plan for themselves (never through the returned object)', async () => {
  // (a) the plan holds its own copies of the settings file and every sound file, from a Map or a plain object
  const x = await harness();
  for (const make of [s => s, s => ({ ...s, samples: Object.fromEntries(s.samples) })]) {
    const sound = make(FLOW());
    const get = name => (sound.samples instanceof Map ? sound.samples.get(name) : sound.samples[name]);
    const p = x.tr.planRemove(sound);
    assert.ok(p.plan, p.detail);
    assert.notEqual(p.plan.preset.bytes, sound.presetBytes, 'not the caller\'s own array');
    for (const w of p.plan.wavs) assert.notEqual(w.bytes, get(w.name), w.name);
    const keep = { preset: Uint8Array.from(p.plan.preset.bytes), wavs: p.plan.wavs.map(w => Uint8Array.from(w.bytes)) };
    sound.presetBytes.fill(0x20);
    for (const w of p.plan.wavs) get(w.name).fill(0);
    assert.deepEqual(p.plan.preset.bytes, keep.preset);
    p.plan.wavs.forEach((w, i) => assert.deepEqual(w.bytes, keep.wavs[i], w.name));
  }
  // (b) the caller changes its bytes in place during the remove (at the Connect check before the hold, after the plan
  // and its gate): the run removes what was planned and checked, from the plan's own copies
  let flip = null;
  const s = await removeSetup({ connect: () => { if (flip) { flip(); flip = null; } return null; } });
  const before = Uint8Array.from(s.sound.presetBytes);
  flip = () => { s.sound.presetBytes[s.sound.presetBytes.length >> 1] ^= 1; s.sound.samples.get(s.plan.wavs[0].name)[100] ^= 1; };
  const res = await s.x.remove(s.sound);
  assert.equal(flip, null, 'the bytes were changed during the run');
  assert.notDeepEqual(s.sound.presetBytes, before);
  assert.equal(res.e, undefined, res.e?.message);
  assert.deepEqual([res.r.outcome, res.r.deleted], ['removed', s.order]);
  assert.deepEqual(deletedSince(s.t, s.at), s.order);
  // (c) the returned object's planRemove replaced after the confirmations were made: both runs plan for themselves
  const y = await removeSetup({ install: false });
  const cc = y.x.consent('removeCheck', y.sound), cr = y.x.consent('remove', y.sound);
  y.x.tr.planRemove = () => { throw new Error('the returned object was used'); };
  const pre = await settle(y.x.tr.checkRemoveOnOrba(y.sound, cc, { expectedVersion: V }));
  assert.equal(pre.e, undefined, pre.e?.message);
  assert.equal(pre.r.outcome, 'checked');
  const rm = await settle(y.x.tr.removeAndVerify(y.sound, cr, { expectedVersion: V }));
  assert.equal(rm.e, undefined, rm.e?.message);
  assert.deepEqual([rm.r.outcome, rm.r.deleted], ['removed', y.order]);
});

test('P4b1-S31 the remove\'s options: stopAfterPreset and holdIfPresetGone true or false, isCancelled a function; anything else is refused before begin and the confirmation (sentNothing), never a quiet full remove', async () => {
  const { x, t, sound, order, at } = await removeSetup();
  const c = x.consent('remove', sound);
  for (const o of [{ stopAfterPreset: 1 }, { stopAfterPreset: 'yes' }, { stopAfterPreset: null }, { holdIfPresetGone: 'yes' }, { holdIfPresetGone: 1 }, { holdIfPresetGone: null }, { isCancelled: true }, { isCancelled: null }]) {
    const { e } = await settle(x.tr.removeAndVerify(sound, c, { expectedVersion: V, ...o }));
    assert.match(e?.message ?? '(resolved)', /^internal: stopAfterPreset and holdIfPresetGone must be true or false, and isCancelled a function; nothing was sent$/, JSON.stringify(o));
    assert.equal(e.sentNothing, true);
    assert.equal(x.tr.busy, false);
  }
  assert.equal(t.requests.length, at.requests, 'nothing was asked of the Orba');
  assert.equal(x.h.calls.length, at.holds, 'the port was never taken');
  assert.equal(x.connectCalls(), at.connects, 'refused before the Artiphon Connect check');
  assert.equal(x.marks.length, at.marks);
  assert.equal(x.tr.stopped, null);
  // the confirmation was never taken: it still serves the remove, with the options as true or false
  const res = await settle(x.tr.removeAndVerify(sound, c, { expectedVersion: V, stopAfterPreset: true, holdIfPresetGone: false, isCancelled: () => false }));
  assert.equal(res.e, undefined, res.e?.message);
  assert.deepEqual([res.r.outcome, res.r.deleted], ['partly', [order[0]]]);
});

// ---- Lead and Chord (DESIGN C3, E1): the sound's part decides the gate, the folders, the name read and the assign -----------
// The same flows as Bass, on the simulated Orba (it names the Lead on 03@0029 and the Chord on 03@0028, and answers GET 03@0019
// and 03@001A). Nothing real is touched here. (On the real Orba these flows passed as spec rungs R15 and R16b, 2026-12-15, §6.8.)
const PART_REGS = Object.freeze({ bass: { assign: 0x0027, name: 0x001b }, lead: { assign: 0x0029, name: 0x0019 }, chord: { assign: 0x0028, name: 0x001a } });
const PARTS2 = ['lead', 'chord'];
const otherPart = part => (part === 'lead' ? 'chord' : 'lead');

test('Lead and Chord: ASSIGN_OP names each part\'s assign as the session counts it', () => {
  assert.deepEqual(ASSIGN_OP, { bass: 'AssignBassPreset', lead: 'AssignLeadPreset', chord: 'AssignChordPreset' });
  assert.ok(Object.isFrozen(ASSIGN_OP));
});

test('Lead and Chord: planSound runs the gate of the sound\'s part and plans it in the part\'s folder; the part\'s count window; a part the file is not for is refused; nothing is sent', async () => {
  const x = await harness();
  for (const part of PARTS2) {
    const { word, mode, dir } = OWN_PARTS[part];
    const sound = makeSound({ stem: 'PARTSND', part });
    const plan = x.tr.planSound(sound);
    assert.deepEqual([plan.part, plan.presetDir, plan.wavs.length], [part, dir, 9], part);
    // Only the part's own gate passes it: the Bass gate refuses it (its mode, rule 2).
    assert.throws(() => checkPresetAgainstTemplate(sound.presetBytes, { presetName: sound.presetName }), /does not match the Bass template/);
    // Higher notes (ADDENDUM 4): 6 and 5 files plan for the part; Bass refuses them, and the part refuses 4.
    assert.equal(x.tr.planSound(makeSound({ stem: 'PARTSND', part, f0: 440 })).wavs.length, 6);
    assert.equal(x.tr.planSound(makeSound({ stem: 'PARTSND', part, f0: 880 })).wavs.length, 5);
    const cases = [
      // the install plan passes these (their mode is the part's); only the part's gate refuses them
      [{ ...makeSound({ stem: 'PARTSND', edit: setAttr('PresetEntry', 'mode', mode) }), part }, new RegExp(`this preset does not match the ${word} template`)],
      [makeSound({ stem: 'PARTSND', part, edit: setAttr('PresetEntry', 'description', 'my sound') }), new RegExp(`does not match the ${word} template: .*description`)],
      [makeSound({ stem: 'PARTSND', part, f0: 1760 }), new RegExp(`does not match the ${word} template: it has 4 samples; only 5 to 10 are allowed`)],
      // the install plan refuses these: the file's mode is not the part's
      [{ ...sound, part: 'bass' }, new RegExp(`mode is "${mode}", not "Bass"`)],
      [{ ...sound, part: otherPart(part) }, new RegExp(`mode is "${mode}", not "${OWN_PARTS[otherPart(part)].mode}"`)],
      [{ ...makeSound({ stem: 'PARTSND' }), part }, new RegExp(`mode is "Bass", not "${mode}"`)],
    ];
    for (const [s, re] of cases) {
      assert.throws(() => x.tr.planSound(s), re);
      const { e } = await settle(x.tr.installAndVerify(s, { consent: { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: x.clock }, expectedVersion: V }));
      assert.match(e.message, /^refused: /);
      assert.match(e.message, re);
    }
  }
  assert.throws(() => x.tr.planSound(makeSound({ stem: 'PARTSND', f0: 440 })), /does not match the Bass template: it has 6 samples; only 8 to 10 are allowed/);
  assert.equal(x.t.requests.length, 0);
  assert.equal(x.h.calls.length, 0);
  assert.equal(x.connectCalls(), 0);
});

test('Lead and Chord: install then load: the part\'s folder; read back, then exactly the part\'s assign (03@0029 Lead, 03@0028 Chord) and 03@0022, never 03@0027; the part\'s name before and after; its assign counted; onAssignSent gets the part', async () => {
  for (const part of PARTS2) {
    const { word, dir, nameKey, stockName } = OWN_PARTS[part], regs = PART_REGS[part];
    const seen = [], box = {};
    box.x = await harness({ onAssignSent: (p, pt) => seen.push([p, pt, box.x.h.releases.length]) });
    const x = box.x;
    const sound = makeSound({ stem: 'PARTSND', part });
    const plan = planUserPresetInstall(sound);
    assert.equal((await x.install(sound)).e, undefined);
    assert.ok(x.t.fs.get(dir, plan.preset.name), 'the settings file is in the part\'s folder');
    assert.ok(!x.t.fs.get('/Presets/Bass', plan.preset.name), 'not in the Bass folder');
    x.t.requests.length = 0;
    const releasedBefore = x.h.releases.length;   // the install's release
    const { r, e } = await x.load(sound);
    assert.equal(e, undefined, e?.message);
    assert.deepEqual({ ...r, transcript: null, rate: null }, { ok: true, presetName: plan.preset.name, title: 'PARTSND', assignSent: true, loadSent: true, bassBefore: stockName, bassAfter: 'PARTSND', nameMatches: true, contentVersion: V, mode: null, rate: null, transcript: null });
    assert.deepEqual(fileMutations(x.t), [], 'no write, mkdir, delete or ProcessRx');
    assert.deepEqual(appSets(x.t), [regs.assign, 0x0022], 'the part\'s assign, then the commit (never 03@0027, 03@0023 or 03@0024)');
    assert.deepEqual(x.t.requests.find(p => isCmd(p, SET, 0x03, regs.assign)), [SET, 0x03, 0x00, regs.assign, ...filenameBytes(plan.preset.name)]);
    assert.deepEqual(x.t.requests.find(isSelect), [SET, 0x03, 0x00, 0x22, 0x00]);
    assert.equal(count(x.t, GET, 0x03, regs.name), 2, 'the part\'s name before and after the load');
    assert.equal(count(x.t, GET, 0x03, 0x001b), 0, 'never the Bass name');
    assert.equal(x.t.regs[nameKey], 'PARTSND');
    assert.equal(x.t.regs.bassName, 'Orba 2 Bass', 'the Bass is untouched');
    assert.match(x.saved.at(-1).file, /^app-load-/);
    const saved = JSON.parse(x.saved.at(-1).text);
    assert.equal(saved.summary.byOp[ASSIGN_OP[part]].out, 1);
    assert.equal(saved.summary.byOp.AssignBassPreset, undefined);
    assert.equal(saved.result.part, part);
    const labels = saved.result.steps.map(s => s.label);
    for (const l of [`${word} sound now`, `load ${plan.preset.name} (list, read back, assign 03@00${regs.assign.toString(16)}, select 03@0022)`, `${word} sound after`]) assert.ok(labels.includes(l), `${l} | ${labels.join(' | ')}`);
    assert.ok(!labels.some(l => /Bass/.test(l)), labels.join(' | '));
    assert.deepEqual(seen, [[plan.preset.name, part, releasedBefore]], 'once, with the part, while the load still holds the port');
    assert.ok(x.logs.some(l => l.includes(`PASS; load sent; ${word} was "${stockName}", now "PARTSND"`)), x.logs.join('\n'));
  }
  // Bass: the same step labels and words as before, and onAssignSent gets 'bass'.
  const seen = [];
  const x = await harness({ onAssignSent: (p, pt) => seen.push([p, pt]) });
  const sound = makeSound();
  const plan = planUserPresetInstall(sound);
  assert.equal((await x.install(sound)).e, undefined);
  x.t.requests.length = 0;
  assert.equal((await x.load(sound)).e, undefined);
  assert.deepEqual(appSets(x.t), [0x0027, 0x0022]);
  assert.deepEqual([count(x.t, GET, 0x03, 0x001b), count(x.t, GET, 0x03, 0x0019), count(x.t, GET, 0x03, 0x001a)], [2, 0, 0]);
  const saved = JSON.parse(x.saved.at(-1).text);
  assert.equal(saved.result.part, 'bass');
  const labels = saved.result.steps.map(s => s.label);
  for (const l of ['Bass sound now', `load ${plan.preset.name} (list, read back, assign 03@0027, select 03@0022)`, 'Bass sound after']) assert.ok(labels.includes(l), l);
  assert.deepEqual(seen, [[plan.preset.name, 'bass']]);
  assert.ok(x.logs.some(l => l.includes('PASS; load sent; Bass was "Orba 2 Bass", now "TESTSND"')));
});

test('Lead and Chord: the load checks the part\'s own name: already the part\'s sound -> refused, nothing sent; the Bass named like it changes nothing; another name after the load, or a lost reply to the part\'s assign -> latched', async () => {
  for (const part of PARTS2) {
    const { word, nameKey, stockName } = OWN_PARTS[part], regs = PART_REGS[part];
    const sound = makeSound({ stem: 'PARTSND', part });
    // already the part's sound (in any case): refused, no app SET, not a stop
    let t = installedMock(sound);
    t.regs[nameKey] = 'partsnd';
    let x = await harness({ t });
    let res = await x.load(sound);
    assert.match(res.e.message, new RegExp(`^PARTSND is already your ${word} sound\\.$`));
    assert.deepEqual(appSets(t), []);
    assert.deepEqual([res.r.assignSent, res.r.loadSent, x.tr.stopped], [false, false, null]);
    // the Bass and the other part named like it: only the part's own name counts
    t = installedMock(sound);
    t.regs.bassName = 'PARTSND';
    t.regs[OWN_PARTS[otherPart(part)].nameKey] = 'PARTSND';
    x = await harness({ t });
    res = await x.load(sound);
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual(appSets(t), [regs.assign, 0x0022]);
    // the Orba names another sound of the part after the load
    t = installedMock(sound);
    const real = t._handle.bind(t);
    t._handle = p => { const out = real(p); if (isSelect(p)) t.regs[nameKey] = 'Epic'; return out; };
    x = await harness({ t });
    res = await x.load(sound);
    assert.match(res.e.message, new RegExp(`reports the ${word} sound as "Epic", not "PARTSND"`));
    assert.deepEqual([res.r.assignSent, res.r.loadSent, res.r.nameMatches, res.r.bassBefore, res.r.bassAfter, res.r.stopped], [true, true, false, stockName, 'Epic', 'the load got no clear answer']);
    assert.equal(x.tr.stopped, 'Loading PARTSND stopped early: the load got no clear answer.');
    // a lost reply to the part's assign (the simulated Orba's load-noanswer): no select after it, latched
    t = installedMock(sound);
    assert.equal(applyMockFault(t, 'load-noanswer'), true);
    const seen = [], box = {};
    box.x = await harness({ t, onAssignSent: (p, pt) => seen.push(pt) });
    res = await box.x.load(sound);
    assert.match(res.e.message, new RegExp(`${ASSIGN_OP[part]}: no reply`));
    assert.equal(count(t, SET, 0x03, 0x0022), 0);
    assert.ok(isCmd(t.requests.at(-1), SET, 0x03, regs.assign), 'the part\'s assign is the last thing sent');
    assert.deepEqual([res.r.assignSent, res.r.loadSent, res.r.nameMatches], [true, false, false], 'it may have taken effect');
    assert.deepEqual(seen, [part], 'a lost assign is journaled too');
    assert.equal(box.x.tr.stopped, 'Loading PARTSND stopped early: the Orba stopped answering.');
  }
});

test('Lead and Chord: listOnOrba checks each row against its own part\'s folder (a row without a part, or with one that is not a part, is Bass); the steps and the read-only rules stay', async () => {
  const b = makeSound({ stem: 'BASSIN', seed: 1 }), l = makeSound({ stem: 'LEADIN', seed: 2, part: 'lead' });
  const c = makeSound({ stem: 'CHORDIN', seed: 3, part: 'chord' }), lo = makeSound({ stem: 'LEADODD', seed: 4, part: 'lead' });
  const t = installedMock(b);
  const add = s => { const p = planUserPresetInstall(s); for (const w of p.wavs) t.fs.addFile(p.poolDir, w.name, w.bytes); t.fs.addFile(p.presetDir, p.preset.name, p.preset.bytes); return p; };
  const pb = planUserPresetInstall(b), pl = add(l), pc = add(c), po = add(lo);
  const flipped = Uint8Array.from(po.preset.bytes); flipped[100] ^= 1;
  t.fs.addFile(po.presetDir, po.preset.name, flipped);
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const n = pb.wavs.length + 1;
  const rows = [rowOf(b), { ...rowOf(l), part: 'lead' }, { ...rowOf(c), part: 'chord' }, { ...rowOf(lo), part: 'lead' },
    rowOf(l, 'leadAsBass'), { ...rowOf(c, 'chordAsLead'), part: 'lead' }, { ...rowOf(b, 'notAPart'), part: 'drum' }];
  const { r, e } = await x.list(rows);
  assert.equal(e, undefined, e?.message);
  assert.equal(r.complete, true);
  assert.deepEqual(r.rows.map(y => [y.id, y.result, y.found, y.crcDiffers]), [
    ['BASSIN', 'all', n, false], ['LEADIN', 'all', n, false], ['CHORDIN', 'all', n, false], ['LEADODD', 'odd', n, true],
    ['leadAsBass', 'some', n - 1, false], ['chordAsLead', 'some', n - 1, false], ['notAPart', 'all', n, false],
  ], 'a Lead or Chord row is never "some" for want of its settings file in the Bass folder');
  assert.deepEqual(JSON.parse(x.saved.at(-1).text).result.steps.map(s => s.label), [VERSION_STEP, 'list /Presets/Bass', 'list /SamplePools', `list ${USER_POOLS}`,
    `list ${pb.poolDir}`, `list ${pl.poolDir}`, `list ${pc.poolDir}`, `list ${po.poolDir}`, 'list /Presets', 'list /Presets/Drum', 'list /Presets/Chord', 'list /Presets/Lead'],
    'the same steps in the same order: the rows are placed after the part folders are listed');
  assert.ok(r.presets.lead.includes(pl.preset.name) && r.presets.lead.includes(po.preset.name) && r.presets.chord.includes(pc.preset.name));
  assert.ok(!r.presets.bass.includes(pl.preset.name) && !r.presets.bass.includes(pc.preset.name));
  assert.deepEqual(fileMutations(t), []);
  assert.deepEqual(appSets(t), []);
  assert.deepEqual(opened(t), [VERSION_PATH], 'names only');
  // the target's part
  assert.equal(listTargetOf({ ...rowOf(l), part: 'lead' }).part, 'lead');
  assert.equal(listTargetOf(rowOf(l)).part, 'bass');
  assert.equal(listTargetOf({ ...rowOf(c), part: '__proto__' }).part, 'bass');
  assert.deepEqual(listTargetOf({ id: 7, presetName: 'bad', presetBytes: null, part: 'chord' }), { id: 7, part: 'chord', presetName: 'bad', why: 'the PC copy could not be read' });
});

test('Lead and Chord: remove: the plan is in the part\'s folder and passes the part\'s gate; a record part that differs is notMine; the remove reads the part\'s name (never the Bass name), says so, and removes the sound', async () => {
  for (const part of PARTS2) {
    const { word, mode, dir, nameKey, stockName } = OWN_PARTS[part], regs = PART_REGS[part];
    const sound = makeSound({ stem: 'Flow1', part });
    const { x, t, plan, order } = await removeSetup({ sound });
    assert.deepEqual([plan.part, plan.presetDir, plan.preset.dir], [part, dir, dir]);
    // the record and the file check each other: a part the file is not for is notMine (plan); no part given is the file's
    for (const p of ['bass', otherPart(part), 'drum']) {
      const q = x.tr.planRemove({ ...sound, part: p });
      assert.deepEqual([q.plan, q.key, q.reason], [undefined, 'notMine', 'plan'], p);
    }
    assert.equal(x.tr.planRemove({ ...sound, part: undefined }).plan.part, part);
    // the part's gate: the Bass template with the part's mode plans (its mode is the part's), and the part's gate refuses it
    const g = x.tr.planRemove({ ...makeSound({ stem: 'Flow1', edit: setAttr('PresetEntry', 'mode', mode) }), part });
    assert.deepEqual([g.plan, g.key, g.reason], [undefined, 'notMine', 'gate']);
    assert.match(g.detail, new RegExp(`^rule 2: refused: this preset does not match the ${word} template`));
    // the part's own sound named Flow1 holds the remove back; the Bass named Flow1 does not
    t.regs[nameKey] = 'Flow1';
    let res = await x.removeCheck(sound);
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.outcome, res.r.key], ['refused', 'bassIsThis']);
    t.regs[nameKey] = stockName;
    t.regs.bassName = 'Flow1';
    const steps = [], before = t.requests.length;
    res = await x.remove(sound, { onStep: s => { steps.push(s); x.advance(PROGRESS_MS); } });
    assert.equal(res.e, undefined, res.e?.message);
    assert.deepEqual([res.r.outcome, res.r.deleted], ['removed', order]);
    assert.equal(order[0], joinPath(dir, plan.preset.name), 'the settings file first, from the part\'s folder');
    assert.ok(!t.fs.get(dir, plan.preset.name), 'gone from the part\'s folder');
    const sent = t.requests.slice(before);
    assert.equal(sent.filter(p => isCmd(p, GET, 0x03, regs.name)).length, 2, 'the part\'s name, then again before the first delete');
    assert.equal(sent.filter(p => isCmd(p, GET, 0x03, 0x001b)).length, 0, 'never the Bass name');
    const labels = savedSteps(x).map(s => s.label);
    assert.ok(labels.includes(`read the ${word} name`) && labels.includes(`read the ${word} name again`), labels.join(' | '));
    const words = [...new Set(steps.map(s => s.label))];
    assert.ok(words.includes(`Reading which sound is your ${word}`) && words.includes('Listing your sounds'), words.join(' | '));
    assert.ok(!words.some(w => /Bass/.test(w)), words.join(' | '));
    assert.equal(x.tr.stopped, null);
  }
});
