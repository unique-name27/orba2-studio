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
import { filenameBytes } from '../src/core/vendor/orba-protocol.js';
import { USER_POOLS, planUserPresetInstall, parseSampleRefs } from '../src/core/install.js';
import { presetTextToBytes, presetBytesToText, parseXml, writeXml } from '../src/core/artipreset.js';
import { buildPresetText, buildBassSound, analyzeSource, connectT0, sampleCount } from '../src/core/soundbuild.js';
import { testWav } from '../src/renderer/filewrite.js';
import { createSoundTransfer, listTargetOf, listResultOf, VERSION_FILE, VERSION_STEP, HOLD_REASONS, VERIFY_HOLD_REASON, LEFTOVER_STOP, LEFTOVER_VERIFY, LEFTOVER_LOAD, UNPLUG_FIRST, CHECK_WAIT_MS, CONSENT_MAX_MS, LOAD_SETTLE_MS, PROGRESS_MS, CONNECT_STOP, LIST_STEP_TEXT } from '../src/renderer/soundtransfer.js';
import { NO_ANSWER_AFTER_TRANSFER, TRANSFER_STOPPED } from '../src/core/device.js';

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
 */
function makeSound({ stem = 'TESTSND', f0 = 55, seed = 1, edit = null, presetName = null } = {}) {
  const id = k => (seed.toString(16) + k.toString(16).padStart(2, '0')).padEnd(32, '0');
  const n = sampleCount(connectT0(Math.fround(f0)));
  const presetUuid = id(0xf0), poolUuid = id(0xe0), sampleUuids = Array.from({ length: n }, (_, k) => id(k + 1));
  let text = buildPresetText({ name: stem, stem, presetUuid, poolUuid, sampleUuids, date: new Date(2026, 10, 29, 12, 0), f0 });
  if (edit) text = edit(text);
  const samples = new Map(sampleUuids.map((u, k) => [`${stem}${k}_${u}.wav`, testWav(2400 - 240 * k, 300 + k + seed * 16)]));
  return { part: 'bass', presetName: presetName ?? `${stem}_${presetUuid}.artipreset`, presetBytes: presetTextToBytes(text), samples, title: stem };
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

async function harness({ t = mock(), connect = () => null, marker = null, holdRefuse = null, releaseValue, hostOver = null, noInit = false, sessionOptions = { timeoutMs: 60 }, onAssignSent } = {}) {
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
  const tr = createSoundTransfer({ hold: h.hold, host, log: s => logs.push(s), sessionOptions, sleep: async ms => { slept.push(ms); }, recoveryWaitMs: 10000, now: () => clock, onAssignSent });
  if (!noInit) await tr.init();
  // A fresh confirmation each time (a new `at`), as the screen makes one per confirm.
  const consent = (kind, sound) => {
    const at = clock - back++;
    if (kind === 'check' || kind === 'list') return { kind, at };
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
test('plan: a chord part, a missing sample, or a preset the template gate refuses -> refused before any request', async () => {
  const x = await harness();
  const good = makeSound();
  const plan = x.tr.planSound(good);
  assert.equal(plan.wavs.length, 9);
  assert.equal(plan.title, 'TESTSND');
  const samples = new Map(good.samples); samples.delete([...samples.keys()][3]);
  const cases = [
    [{ ...good, part: 'chord' }, /only Bass/],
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
  assert.deepEqual(HOLD_REASONS, { install: 'Sending a sound to the Orba', load: 'Loading a sound on the Orba', check: 'Checking the Orba', list: 'Listing what is on the Orba' });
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
    `list ${planUserPresetInstall(a).poolDir}`, `list ${pb.poolDir}`, `list ${pd.poolDir}`, `list ${pf.poolDir}`], 'NOTHERE\'s folder is not there, so it is not listed');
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

test('static: soundtransfer.js makes exactly 3 sessions and 1 load call, checks the confirmation before Connect before the hold, and sends nothing raw', () => {
  const src = stripComments(readFileSync(new URL('../src/renderer/soundtransfer.js', import.meta.url), 'utf8'));
  assert.equal((src.match(/new FileSession\(/g) || []).length, 3, 'the writable session, the load session and the read-only look');
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, readOnly: false, enableLoadSound: false, enableGetFileCrc: false \}\)/);
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, readOnly: true, enableLoadSound: true, enableGetFileCrc: false \}\)/);
  assert.match(src, /new FileSession\(transport, \{ \.\.\.sessionOptions, readOnly: true, enableLoadSound: false, enableGetFileCrc: false \}\)/);
  assert.equal((src.match(/loadBassPreset\(/g) || []).length, 1, 'one load call site');
  assert.match(src, /s\.loadBassPreset\(plan\.preset\.name, plan\.preset\.bytes, \{ allowLoad: true \}\)/);
  for (const bad of [/\/Presets/, /\/Songs/, /\/Stems/, /\._send\s*\(/, /encodeCommand/, /rollbackPartial/, /selectPreset/, /priority/, /retries\s*:/, /allowDeviceWrite/, /allowSoundLoad/]) {
    assert.doesNotMatch(src, bad, String(bad));
  }
  // the gate on every plan
  assert.match(src, /function planSound\(sound\) \{[\s\S]*?planUserPresetInstall\([\s\S]*?checkPresetAgainstTemplate\(plan\.preset\.bytes/);
  // source order inside each run: plan, then the confirmation, then held() (Connect check, then the hold)
  const body = name => { const i = src.indexOf(`async ${name}(`); assert.ok(i > 0, name); const j = src.indexOf('} finally { busy = false; }', i); return src.slice(i, j); };
  for (const name of ['installAndVerify', 'loadAfterVerify', 'verifyOnOrba', 'healthCheck', 'listOnOrba']) {
    const b = body(name);
    const at = re => { const m = re.exec(b); assert.ok(m, `${name}: ${re}`); return m.index; };
    assert.ok(at(/begin\('/) < at(/takeConsent\(consent, /), `${name}: refusals first`);
    assert.ok(at(/takeConsent\(consent, /) < at(/await held\(/), `${name}: the confirmation before the Connect check and the hold`);
    if (name !== 'healthCheck' && name !== 'listOnOrba') assert.ok(at(/planSound\(sound\)/) < at(/takeConsent\(/), `${name}: the plan and its gate before the confirmation`);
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
  for (const bad of [/writableSession/, /loadSession/, /loadBassPreset/, /installUserPreset/, /recover\(/, /lastLook\(/, /getBassName/, /checkBattery/]) assert.doesNotMatch(v, bad, `verifyOnOrba: ${bad}`);
  // listOnOrba: the look session only, names only (no readFile but the version's), never a write, load or plan.
  const l = body('listOnOrba');
  assert.match(l, /begin\('list'\)/);
  assert.match(l, /takeConsent\(consent, \{ kind: 'list' \}\)/);
  assert.match(l, /await held\('list', null, /);
  assert.match(l, /readVersion\(s, step, r, null, \{ record: true \}\)/);
  for (const bad of [/writableSession/, /loadSession/, /loadBassPreset/, /installUserPreset/, /verifyUserPresetOnOrba/, /recover\(/, /readFile\(/, /planSound/, /getBassName/]) assert.doesNotMatch(l, bad, `listOnOrba: ${bad}`);
  assert.match(src, /if \(RUN_KINDS\.has\(kind\)\) \{\s*try \{ await host\.transferState\.set\(/, 'the marker only for install, load and verify');
  assert.match(src, /const RUN_KINDS = new Set\(\['install', 'load', 'verify'\]\);/, 'never check or list');
  const held = src.slice(src.indexOf('async function held('), src.indexOf('const failWith'));
  assert.ok(held.indexOf('await connectBlocked()') > 0 && held.indexOf('await connectBlocked()') < held.indexOf('await hold('), 'Connect is checked before the port is taken');
  assert.ok(held.indexOf('await hold(') < held.indexOf('host.transferState.set('), 'the marker right after the hold');
  assert.match(held, /await hold\(kind === 'verify' \? VERIFY_HOLD_REASON : HOLD_REASONS\[kind\], holdOptions\)/, 'the verify run has its own hold reason');
  assert.equal((src.match(/[^.\w]hold\(/g) || []).length, 1, 'one place takes the hold');
  assert.equal((src.match(/host\.connectCheck\(/g) || []).length, 1, 'Connect is checked through one helper');
  assert.match(src, /async \(label, fn\) => \{\s*await yieldToUi\(\);/, 'every step first lets the window paint');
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
  const BAD = [/new FileSession\(/, /readOnly\s*:\s*false/, /allowWrite/, /\.writeFile\s*\(/, /\.mkdir\s*\(/, /\.deleteFile\s*\(/, /loadBassPreset\s*\(/, /enableLoadSound/];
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
  assert.deepEqual(saved.result.steps.map(s => s.label), [VERSION_STEP, 'list /Presets/Bass', 'list /SamplePools'], 'User is not asked for');
  assert.deepEqual(fileMutations(t), [], 'it still writes nothing (no folder is made)');
  assert.equal(x.tr.stopped, null);
  // A file (not a folder) called User is not the folder either.
  const t2 = mock();
  t2.fs.getDir('/SamplePools').children.delete('user');
  t2.fs.addFile('/SamplePools', 'User', new Uint8Array([1, 2, 3]));
  const x2 = await harness({ t: t2 });
  const l2 = await x2.list([rowOf(sound)]);
  assert.equal(l2.e, undefined, l2.e?.message);
  assert.deepEqual(JSON.parse(x2.saved.at(-1).text).result.steps.map(s => s.label), [VERSION_STEP, 'list /Presets/Bass', 'list /SamplePools']);
  assert.equal(l2.r.rows[0].result, 'none');
});

test('P2 LIST_STEP_TEXT (4.3): the listing\'s run says what it reads, in plain words, never "Checking the Orba"', async () => {
  assert.equal(LIST_STEP_TEXT(VERSION_STEP), 'Reading your Orba’s version');
  assert.equal(LIST_STEP_TEXT('list /Presets/Bass'), 'Listing the Bass sounds');
  assert.equal(LIST_STEP_TEXT('list /SamplePools'), 'Listing the sound folders');
  assert.equal(LIST_STEP_TEXT(`list ${USER_POOLS}`), 'Listing the sound folders');
  assert.equal(LIST_STEP_TEXT(`list ${USER_POOLS}/Bass1_${'b'.repeat(32)}`), 'Listing the files of your sounds');
  assert.equal(LIST_STEP_TEXT('something else'), 'Listing what is on your Orba');
  // The run: each step's words reach onStep (the clock moves on after each one, past the progress throttle).
  const a = makeSound();
  const t = installedMock(a);
  const x = await harness({ t, releaseValue: { mode: 'control', modeReason: '' } });
  const steps = [];
  const { e } = await x.list([rowOf(a)], { onStep: s => { steps.push(s); x.advance(PROGRESS_MS); } });
  assert.equal(e, undefined, e?.message);
  const labels = [...new Set(steps.map(s => s.label))];
  assert.deepEqual(labels, ['Reading your Orba’s version', 'Listing the Bass sounds', 'Listing the sound folders', 'Listing the files of your sounds', 'Done']);
  assert.ok(steps.filter(s => s.phase !== 'done').every(s => s.phase === 'check'));
  assert.ok(!steps.some(s => /Checking|preset|sample/i.test(s.label)), steps.map(s => s.label).join(' | '));
});
