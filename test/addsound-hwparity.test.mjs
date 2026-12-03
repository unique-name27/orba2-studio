// Add sound v1 F2, the offline proof: the app's own path (the REAL OrbaDevice.holdForFiles, the
// REAL createSoundTransfer, the default seeded simulated Orba, INCEPTION not on it) sends INCEPTION
// frame for frame the way the hardware-proven CLI rungs did on the real Orba (firmware 1.1.17):
// installAndVerify (resume: true) against files-install-inception, then loadAfterVerify against
// files-load-inception. Every OUT frame is compared in order by (op, group/param, length, first 48
// bytes); every IN frame by (op, status). The only differences ignored are the ALLOWLIST below, fixed.
// While the port is held, the simulated Orba must get nothing that did not come through the held
// transport (no polling, resync or SET from the device next to a session).
// Reads the two transcripts and INCEPTION's PC copy only (skipped when absent); never hardware.
// The DeepSubE1 case (2026-12-02, an app-made sound) reads its evidence from test/fixtures, so it runs
// everywhere and never skips: the app's send and load of DeepSubE1 on the real Orba, the PC copy it sent,
// and the real Orba's read of its content version file (2026-11-29), for ALLOWLIST item 5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OrbaDevice } from '../src/core/device.js';
import { MockTransport, MOCK_CONTENT_VERSION } from '../src/core/mock.js';
import { parseSampleRefs, planUserPresetInstall } from '../src/core/install.js';
import { presetBytesToText } from '../src/core/artipreset.js';
import { analyzeSource, buildBassSound } from '../src/core/soundbuild.js';
import { createSoundTransfer, HOLD_REASONS, VERIFY_HOLD_REASON, VERSION_FILE } from '../src/renderer/soundtransfer.js';

const TRANSCRIPTS = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'orba2-studio', 'file-transcripts');
const HW_INSTALL = join(TRANSCRIPTS, 'files-install-inception-2026-11-30T00-42-50-524Z.json');
const HW_LOAD = join(TRANSCRIPTS, 'files-load-inception-2026-11-30T02-10-38-281Z.json');
const LIB = join(homedir(), 'OneDrive', 'Documents', 'Artiphon', 'Common');
const INCEPTION = 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset';
const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const HW_1202 = join(FIXTURES, 'hw-2026-12-02');
const VERSION_READ = JSON.parse(readFileSync(join(FIXTURES, 'hw-2026-11-29', 'version-read.json'), 'utf8'));
const wait = (ms = 0) => new Promise(r => setTimeout(r, ms));

// ---- the comparison -----------------------------------------------------------------------------------
/**
 * THE ALLOWLIST (contract v1 F2). Fixed: nothing else is ever ignored. Each entry says why the real
 * Orba and the simulated one may differ there without the app's frames differing.
 */
const ALLOWLIST = Object.freeze({
  // 1. A directory listing exchange is folded to ONE token "listing of <path>": the request with its
  //    path, ProcessTx, the CheckProcessTxStatus polls, every TxBulk pull, and the same again for each
  //    502-byte window. How many windows and pulls, and every reply, depend on what is in that folder on
  //    that Orba (the real /Presets/Bass held many presets). The path stays compared (as far as the
  //    48 transcript bytes show it).
  listing: 'listing of <path>',
  // 2. The contents of these replies: counters, battery, the Bass name and the loaded-preset CRCs
  //    (the real unit answers counters in 8 bytes, the simulator in 6; its battery and Bass were others).
  //    The op and the reply header stay compared.
  replyValues: Object.freeze(['PresetDirCounter', 'SongDirCounter', 'SamplePoolDirCounter', 'StemDirCounter', 'Battery', 'BassName', 'PresetCrcs']),
  // 3. The number of CheckProcess*Status busy polls (answered 0, "still busy"): dropped. The final
  //    poll (done, 2) stays compared.
  busyPolls: Object.freeze(['CheckProcessRxStatus', 'CheckProcessTxStatus']),
  // 4. Host-side Artiphon Connect checks: the app asks the PC before the hold and before every write
  //    and read-back step; they send nothing to the Orba, so neither transcript has frames for them.
  hostConnectChecks: 'no frames',
  // 5. contentVersionRead: every held session but Check the Orba now starts by reading
  //    /temari_factory_content_version.txt (B1). The hardware send and load transcripts are older than
  //    that read, so it is cut from the FRONT of the app's session (its OpenForRead, every exchange of
  //    the read, its Close) and compared, by the same rules (items 1-4 and the token rule), with the read
  //    of the same file on the real Orba: test/fixtures/hw-2026-11-29/version-read.json. So the read
  //    itself is proven on the hardware, and nothing else is ignored.
  contentVersionRead: 'cut from the front, compared with hw-2026-11-29/version-read.json',
});
const VALUE_OPS = new Set(ALLOWLIST.replyValues);
const BUSY_OPS = new Set(ALLOWLIST.busyPolls);
const LISTING_FOLLOW = new Set(['ProcessTxBulkTransfer', 'CheckProcessTxStatus', 'TxBulkTransfer']);

/** The bytes a transcript entry shows: at most 48, the '…(+N)' suffix (bytes left out) stripped. */
const bytesOf = e => String(e?.hex ?? '').replace(/\s*…\(\+\d+\)\s*$/, '').trim().split(/\s+/).filter(Boolean).map(h => parseInt(h, 16));
const hex = b => b.map(x => x.toString(16).padStart(2, '0')).join(' ');
const rxTypeIs = (e, b, type) => e.op === 'RxBulkTransfer' && b[4] === 0 && b[5] === 0 && ((b[6] << 8) | b[7]) === type;
const isListingStart = (e, b) => rxTypeIs(e, b, 0x000d) && e.len === 144;    // [len 0][off 0][path:128]
const isListingWindow = (e, b) => rxTypeIs(e, b, 0x000d) && e.len === 16;    // [len][off]
/** A GET status poll answered "busy" (neither 2 done nor 1 failed). */
const isBusy = n => { const v = bytesOf(n)[4]; return v !== 2 && v !== 1; };
/** IN status: an ACK's code (both bytes: 01 00 00 ok, 01 00 12 FileExists ...), or a GET reply's header and first value byte. */
function statusOf(n) {
  const b = bytesOf(n);
  if (b[0] === 0x01) return `ack ${hex(b.slice(0, 3))}`;
  if (b[0] === 0x02 && VALUE_OPS.has(n.op)) return `reply ${hex(b.slice(0, 4))} (value not compared)`;
  if (b[0] === 0x02) return b.length > 4 ? `reply ${hex(b.slice(0, 5))}` : `reply ${hex(b.slice(0, 4))} (end)`;
  return `other ${hex(b.slice(0, 1))}`;
}

/** A FileSession transcript as out/in exchanges (both sides sent each request once and got every reply). */
function exchanges(transcript, label) {
  const frames = transcript.filter(e => e.dir === 'out' || e.dir === 'in');
  assert.equal(frames.length, transcript.length, `${label}: only frames (no timeouts, stops or dropped blocks)`);
  const out = [];
  for (let i = 0; i < frames.length; i += 2) {
    const o = frames[i], n = frames[i + 1];
    assert.ok(o.dir === 'out' && n?.dir === 'in' && n.op === o.op, `${label}: frame ${i} is not a request and its reply`);
    out.push({ o, n });
  }
  return out;
}

/** The compared tokens of one session, with the allowlist applied. */
function tokens(transcript, label) {
  const ex = exchanges(transcript, label);
  const out = [];
  for (let i = 0; i < ex.length; i++) {
    const { o, n } = ex[i];
    const b = bytesOf(o);
    if (isListingStart(o, b)) {                                   // ALLOWLIST.listing
      const path = b.slice(16);
      const end = path.indexOf(0);
      out.push(`listing of ${String.fromCharCode(...(end < 0 ? path : path.slice(0, end)))}${end < 0 ? ' (cut)' : ''}`);
      while (i + 1 < ex.length && (LISTING_FOLLOW.has(ex[i + 1].o.op) || isListingWindow(ex[i + 1].o, bytesOf(ex[i + 1].o)))) i++;
      continue;
    }
    if (BUSY_OPS.has(o.op) && isBusy(n)) continue;                // ALLOWLIST.busyPolls
    out.push(`OUT ${o.op} ${hex(b.slice(1, 4))} len ${o.len} ${hex(b)}`);
    out.push(`IN ${n.op} ${statusOf(n)}`);                         // ALLOWLIST.replyValues inside statusOf
  }
  return out;
}

/**
 * ALLOWLIST.contentVersionRead: split a session's transcript into its leading version read (the first
 * frame must be the OpenForRead of a file in "/", up to and including the reply to its Close) and the rest.
 */
function cutVersionRead(transcript, label) {
  const first = transcript[0];
  assert.ok(first?.dir === 'out' && first.op === 'OpenForRead', `${label}: the session starts with an OpenForRead (the content version read)`);
  const b = bytesOf(first);
  assert.deepEqual(b.slice(4, 6), [0x2f, 0x00], `${label}: the first read is of a file in "/"`);
  const k = transcript.findIndex(e => e.dir === 'in' && e.op === 'Close');
  assert.ok(k > 0, `${label}: the version read ends with a Close`);
  return { read: transcript.slice(0, k + 1), rest: transcript.slice(k + 1) };
}
/** The cut version read, compared with the real Orba's read of the same file (the token rule, item 5). */
function sameVersionRead(transcript, label) {
  const { read, rest } = cutVersionRead(transcript, label);
  sameTokens(tokens(read, `${label} version read`), tokens(VERSION_READ.transcript, 'hardware version read'), `${label}: contentVersionRead`);
  assert.ok(!rest.some(e => e.dir === 'out' && e.op === 'OpenForRead' && bytesOf(e)[5] === 0x00 && bytesOf(e)[4] === 0x2f), `${label}: the version is read once, at the start`);
  return rest;
}

/** deepEqual, but on failure name the first differing token with a little context. */
function sameTokens(got, want, label) {
  const k = got.findIndex((x, i) => x !== want[i]);
  const at = k < 0 ? (got.length === want.length ? -1 : Math.min(got.length, want.length)) : k;
  if (at < 0) return;
  const show = a => a.slice(Math.max(0, at - 3), at + 3).map((x, i) => `${Math.max(0, at - 3) + i}: ${x}`).join('\n    ');
  assert.fail(`${label}: first difference at token ${at} of ${got.length} (app) / ${want.length} (hardware)\n  app:\n    ${show(got)}\n  hardware:\n    ${show(want)}`);
}

// ---- the in-app path, as the engine wires it --------------------------------------------------------------
/**
 * The real device over a simulated Orba, every request it gets tagged by caller: 'hold' when it came
 * through the held transport given to the transfer, 'other' for anything else (polling, resyncs, the
 * release's own reads). spans: one per hold, the request numbers from the hold being granted to its
 * release being called.
 */
async function inApp(t) {
  const calls = [];
  let caller = null;
  const real = t.request.bind(t);
  t.request = (p, o) => { calls.push(caller ?? 'other'); return real(p, o); };
  const dev = new OrbaDevice(t);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await wait();
  const spans = [], saved = {}, seen = [];
  let state = null, connectChecks = 0;
  const host = {
    connectCheck: async () => { connectChecks++; return null; },
    saveTranscript: async (file, text) => { saved[file.replace(/-\d{4}-.*$/, '')] = JSON.parse(text); },
    transferState: { get: async () => state, set: async o => { state = o; }, clear: async () => { state = null; } },
  };
  const hold = async (reason, opts) => {
    const h = await dev.holdForFiles(reason, opts);
    const span = { reason, from: calls.length, to: null, pollingAtStart: !!dev._pollTimer };
    spans.push(span);
    return {
      transport: { request: (p, o) => { caller = 'hold'; try { return h.transport.request(p, o); } finally { caller = null; } } },
      release: o => { span.to ??= calls.length; return h.release(o); },
    };
  };
  const tr = createSoundTransfer({ hold, host, sessionOptions: { transcriptLimit: 1_000_000 }, onAssignSent: p => dev.noteBassLoaded({ presetName: p }) });
  await tr.init();
  const onStep = s => { seen.push({ phase: s.phase, held: dev.held, polling: !!dev._pollTimer }); };
  let at = Date.now() - 1000;
  const consent = (kind, plan) => (kind === 'list' ? { kind, at: ++at } : { kind, presetName: plan.preset.name, ...(kind === 'install' ? { totalBytes: plan.totalBytes } : {}), at: ++at });
  return {
    dev, tr, spans, calls, saved, seen, onStep, consent, connectChecks: () => connectChecks, marker: () => state,
    stop: () => { dev._stopPolling(); clearTimeout(dev._resyncTimer); },
  };
}

/**
 * installAndVerify (resume: true unless told), loadAfterVerify, then the read-only verifyOnOrba, each its
 * own run, each with the simulated Orba's content version as the one the app knows.
 */
async function runAll(t, sound, { resume = true } = {}) {
  const x = await inApp(t);
  const expectedVersion = new TextDecoder().decode(t.fs.get(VERSION_FILE.dir, VERSION_FILE.name).data).trim();
  try {
    const plan = x.tr.planSound(sound);
    const install = await x.tr.installAndVerify(sound, { consent: x.consent('install', plan), resume, expectedVersion, onStep: x.onStep });
    assert.equal(install.ok, true);
    assert.equal(install.mode, 'control', 'control is back after the install');
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    const load = await x.tr.loadAfterVerify(sound, { consent: x.consent('load', plan), expectedVersion, onStep: x.onStep });
    assert.equal(load.nameMatches, true);
    assert.equal(load.mode, 'control', 'control is back after the load');
    const verify = await x.tr.verifyOnOrba(sound, { consent: x.consent('verify', plan), expectedVersion, onStep: x.onStep });
    assert.equal(verify.ok, true);
    assert.equal(verify.mode, 'control');
    assert.equal(x.tr.stopped, null);
    assert.equal(x.marker(), null);
    return { x, plan, install, load, verify };
  } finally { x.stop(); }
}

/** Nothing reached the simulated Orba during a hold but the held transport's requests, and they are exactly the session's frames. */
function assertOnlyHeld(x) {
  assert.deepEqual(x.spans.map(s => s.reason), [HOLD_REASONS.install, HOLD_REASONS.load, VERIFY_HOLD_REASON]);
  const sessions = [x.saved['app-install'], x.saved['app-load'], x.saved['app-verify']];
  x.spans.forEach((s, k) => {
    assert.ok(s.to != null, `${s.reason}: released`);
    const during = x.calls.slice(s.from, s.to);
    assert.equal(during.filter(c => c !== 'hold').length, 0, `${s.reason}: requests not from the held transport while held`);
    assert.equal(during.length, sessions[k].summary.framesOut, `${s.reason}: every request while held is one of the session's frames`);
    assert.equal(s.pollingAtStart, false, `${s.reason}: polling stopped for the hold`);
  });
  // The tags are not empty words: the device's own reads come before the first hold and after each release.
  assert.ok(x.calls.slice(0, x.spans[0].from).length > 0 && x.calls.slice(0, x.spans[0].from).every(c => c === 'other'));
  for (let k = 0; k < x.spans.length; k++) {
    const after = x.calls.slice(x.spans[k].to, x.spans[k + 1]?.from ?? x.calls.length);
    assert.ok(after.length > 0 && after.every(c => c === 'other'), `${x.spans[k].reason}: the release's own reads are the device's, after the release`);
  }
  // (the final 'done' step is reported after the release, so it is not counted)
  const working = x.seen.filter(s => s.phase !== 'done');
  assert.ok(working.length > 0 && working.every(s => s.held && !s.polling), 'every progress step came while held, with no polling');
  assert.ok(x.connectChecks() > 0, 'the host-side Connect checks ran (ALLOWLIST.hostConnectChecks: no frames)');
}

/** The read-only check's frames are the load's own check (the frames between the battery and the Bass name). */
const verifyPart = loadTokens => {
  const from = loadTokens.findIndex(s => s.startsWith('IN Battery')) + 1;
  const to = loadTokens.findIndex(s => s.startsWith('OUT BassName'));
  assert.ok(from > 0 && to > from, 'the load has a check between the battery and the Bass name');
  return loadTokens.slice(from, to);
};

// ---- the allowlist itself, on the simulator (runs everywhere) ------------------------------------------------
function saw(hz = 55, seconds = 2, rate = 48000) {
  const n = Math.round(seconds * rate), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (2 * ((i * hz / rate) % 1) - 1) * Math.exp(-1.5 * i / rate) * 0.8;
  return out;
}
function testTone() {
  let k = 0;
  const built = buildBassSound(analyzeSource(saw()), { name: 'TestTone1', now: new Date(2026, 10, 30, 9, 0), uuid: () => (++k).toString(16).padStart(32, 'c') });
  return { part: 'bass', presetName: built.presetName, presetBytes: built.presetBytes, samples: built.samples, title: built.title };
}
const simulator = (files = {}) => new MockTransport({ files: { latencyMs: 0, txSlice: 510, ...files } });

test('parity allowlist: another folder content, counters, battery, Bass and busy polls fold away; a real difference in the app path does not', async () => {
  const sound = testTone();
  const a = await runAll(simulator(), sound);
  // Another Orba: a much fuller /Presets/Bass (more listing windows), other counters, battery and Bass,
  // and other numbers of busy polls. None of it changes what the app sends.
  const tb = simulator({ rxBusyPolls: 3, txBusyPolls: 0 });
  for (let i = 0; i < 25; i++) tb.fs.addFile('/Presets/Bass', `Extra${i}_${i.toString(16).padStart(32, '0')}.artipreset`, new Uint8Array(300 + i));
  Object.assign(tb.counters, { 0x002c: 2, 0x002e: 6 });
  Object.assign(tb.regs, { battery: 64, bassName: 'Epic' });
  const b = await runAll(tb, sound);
  for (const kind of ['app-install', 'app-load', 'app-verify']) {
    const ta = tokens(a.x.saved[kind].transcript, `${kind} A`), tb2 = tokens(b.x.saved[kind].transcript, `${kind} B`);
    assert.ok(b.x.saved[kind].summary.framesOut !== a.x.saved[kind].summary.framesOut, `${kind}: the raw frames do differ`);
    sameTokens(ta, tb2, kind);
  }
  assertOnlyHeld(a.x);
  assertOnlyHeld(b.x);
  sameTokens(tokens(sameVersionRead(a.x.saved['app-verify'].transcript, 'verify'), 'verify'), verifyPart(tokens(sameVersionRead(a.x.saved['app-load'].transcript, 'load'), 'load')), 'verify vs the load\'s check');
  // ALLOWLIST.contentVersionRead is not an empty word: every session starts with the read, it equals the
  // real Orba's read, and the simulated Orba's version is not the real one (only its length is shared).
  for (const kind of ['app-install', 'app-load', 'app-verify']) sameVersionRead(a.x.saved[kind].transcript, kind);
  assert.equal(MOCK_CONTENT_VERSION.length, 40);
  assert.ok(/^[0-9a-f]{40}$/.test(MOCK_CONTENT_VERSION) && MOCK_CONTENT_VERSION !== '9a06f24f6375a01aa59b63a9f8fcddb46c7a934e');
  // and a different read (another file, or one more window) is caught by the same rule
  const vr = structuredClone(VERSION_READ.transcript);
  vr[0].len = 261;
  assert.throws(() => sameTokens(tokens(vr, 'changed'), tokens(VERSION_READ.transcript, 'hardware'), 'version read'), /first difference at token/);

  // A real difference: one sample already on the Orba, so the resume reads it back instead of writing it.
  const tc = simulator();
  const plan = planUserPresetInstall(sound);
  tc.fs.addFile(plan.poolDir, plan.wavs[0].name, plan.wavs[0].bytes);
  const c = await runAll(tc, sound);
  const ta = tokens(a.x.saved['app-install'].transcript, 'A'), tcc = tokens(c.x.saved['app-install'].transcript, 'C');
  assert.throws(() => sameTokens(tcc, ta, 'app-install'), /first difference at token/);
  // and a changed byte inside one written chunk is caught by the first-48-bytes rule
  const changed = structuredClone(a.x.saved['app-install'].transcript);
  const k = changed.findIndex(e => e.dir === 'out' && e.op === 'RxBulkTransfer' && e.len > 100 && bytesOf(e)[7] === 0x0c);
  changed[k].hex = changed[k].hex.replace(/^((?:\S+ ){20})\S+/, (m, p) => `${p}${(parseInt(m.slice(p.length), 16) ^ 1).toString(16).padStart(2, '0')}`);
  assert.throws(() => sameTokens(tokens(changed, 'changed'), ta, 'app-install'), /first difference at token/);
  // and an error answer is caught by the IN status rule
  const errored = structuredClone(a.x.saved['app-install'].transcript);
  const m = errored.findIndex(e => e.dir === 'in' && e.op === 'OpenForWrite');
  errored[m].hex = '01 00 16';
  assert.throws(() => sameTokens(tokens(errored, 'errored'), ta, 'app-install'), /first difference at token/);
});

// ---- the hardware transcripts (this PC only) ------------------------------------------------------------------
function readInception() {
  const p = join(LIB, 'Presets', 'Bass', INCEPTION);
  if (!existsSync(p)) return null;
  const presetBytes = new Uint8Array(readFileSync(p));
  const samples = {};
  for (const r of parseSampleRefs(presetBytesToText(presetBytes))) {
    const w = join(LIB, 'SamplePools', 'User', r.subdirectory, r.fileName);
    if (!existsSync(w)) return null;
    samples[r.fileName] = new Uint8Array(readFileSync(w));
  }
  return { part: 'bass', presetName: INCEPTION, presetBytes, samples };
}
const missing = [HW_INSTALL, HW_LOAD].filter(f => !existsSync(f));
const inception = readInception();
const skip = missing.length ? `hardware transcript not on this PC: ${missing.join(', ')}` : !inception ? 'INCEPTION is not in the Artiphon folder on this PC' : false;

test('hardware parity: the in-app INCEPTION install and load send what the proven rungs sent on the real Orba; nothing else talks while held', { skip }, async () => {
  const hwInstall = JSON.parse(readFileSync(HW_INSTALL, 'utf8'));
  const hwLoad = JSON.parse(readFileSync(HW_LOAD, 'utf8'));
  for (const hw of [hwInstall, hwLoad]) {
    assert.equal(hw.error, null, `${hw.test} passed on the hardware`);
    assert.equal(hw.summary.timeouts, 0);
    assert.equal(hw.summary.transcriptDropped, 0);
  }
  // The simulated Orba as the real one was before the install: the default seed (/SamplePools/User
  // there, INCEPTION not). One reply shape is set to the unit's own: it answered each read window in
  // ONE TxBulkTransfer reply (514-byte frames), where the simulator's default slices at 200 bytes.
  // That is how the Orba answers, not what the app sends, so the allowlist stays as it is.
  const t = simulator();
  assert.equal(t.fs.get('/Presets/Bass', INCEPTION), null, 'INCEPTION is not on the simulated Orba');
  assert.ok(t.fs.getDir('/SamplePools/User'));
  const { x, plan, verify } = await runAll(t, inception);
  assert.equal(plan.title, 'INCEPTION');
  assert.equal(x.saved['app-install'].summary.transcriptDropped, 0);
  assert.equal(x.saved['app-load'].summary.transcriptDropped, 0);
  assert.equal(verify.verified.length, 10);

  // ALLOWLIST.contentVersionRead: the read that starts each session is cut and compared with the real Orba's.
  const app = { install: tokens(sameVersionRead(x.saved['app-install'].transcript, 'app install'), 'app install'), load: tokens(sameVersionRead(x.saved['app-load'].transcript, 'app load'), 'app load') };
  const hw = { install: tokens(hwInstall.transcript, 'hardware install'), load: tokens(hwLoad.transcript, 'hardware load') };
  sameTokens(app.install, hw.install, 'install');
  sameTokens(app.load, hw.load, 'load');
  // Not vacuous: thousands of frames compared, every write and read-back among them.
  assert.ok(hw.install.length > 20000, String(hw.install.length));
  assert.ok(hw.install.filter(s => s.startsWith('OUT ProcessRxBulkTransfer')).length === hwInstall.summary.byOp.ProcessRxBulkTransfer.out);
  assert.ok(hw.load.some(s => s.startsWith('OUT AssignBassPreset')) && hw.load.some(s => s.startsWith('OUT SelectBassSlot')));
  // The read-only check of a sound (first-time step 1) is the load's own check, frame for frame.
  sameTokens(tokens(sameVersionRead(x.saved['app-verify'].transcript, 'app verify'), 'app verify'), verifyPart(hw.load), 'verify vs the hardware load\'s check');
  assertOnlyHeld(x);
});

// ---- DeepSubE1, 2026-12-02 (fixtures in the repo: runs everywhere, never skips) ---------------------------
const sha = b => createHash('sha256').update(b).digest('hex');
/** The PC copy of DeepSubE1 as the app saved it (settings file + 10 sound files), checked against its sound.json. */
function readDeepSub() {
  const dir = join(HW_1202, 'deepsube1');
  const meta = JSON.parse(readFileSync(join(dir, 'sound.json'), 'utf8'));
  for (const f of meta.files) assert.equal(sha(readFileSync(join(dir, ...f.rel.split('/')))), f.sha256, `fixture ${f.rel} is the saved PC copy`);
  const presetRel = meta.files.find(f => f.rel.endsWith('.artipreset')).rel;
  const presetBytes = new Uint8Array(readFileSync(join(dir, presetRel)));
  const samples = {};
  for (const r of parseSampleRefs(presetBytesToText(presetBytes))) samples[r.fileName] = new Uint8Array(readFileSync(join(dir, r.subdirectory, r.fileName)));
  return { meta, sound: { part: 'bass', presetName: presetRel, presetBytes, samples } };
}

test('hardware parity, DeepSubE1 (2026-12-02): the in-app send and load of an app-made sound send what the real Orba got, after the version read; nothing else talks while held', async () => {
  const hwInstall = JSON.parse(readFileSync(join(HW_1202, 'deepsube1-install.json'), 'utf8'));
  const hwLoad = JSON.parse(readFileSync(join(HW_1202, 'deepsube1-load.json'), 'utf8'));
  assert.equal(hwInstall.test, 'app-install');
  assert.equal(hwLoad.test, 'app-load');
  for (const hw of [hwInstall, hwLoad]) {
    assert.equal(hw.error, null, `${hw.test} passed on the hardware`);
    assert.equal(hw.summary.timeouts, 0);
    assert.equal(hw.summary.transcriptDropped, 0);
  }
  const { meta, sound } = readDeepSub();
  // [E5] 11 files: 10 sound files and the settings file, 393,974 bytes.
  assert.equal(meta.files.length, 11);
  assert.equal(meta.count, 10);
  assert.equal(meta.totalBytes, 393974);
  const t = simulator();
  assert.equal(t.fs.get('/Presets/Bass', sound.presetName), null, 'DeepSubE1 is not on the simulated Orba');
  // The hardware send was a new sound (resume: false), as every send of a newly made sound is.
  assert.equal(hwInstall.result.resume, false);
  const { x, plan, verify } = await runAll(t, sound, { resume: false });
  assert.equal(plan.title, 'DeepSubE1');
  assert.equal(plan.wavs.length + 1, 11);
  assert.equal(plan.totalBytes, 393974);
  assert.equal(hwInstall.result.totalBytes, 393974);
  assert.equal(verify.verified.length, 11);
  assert.equal(x.saved['app-install'].summary.transcriptDropped, 0);
  assert.equal(x.saved['app-load'].summary.transcriptDropped, 0);

  const app = { install: tokens(sameVersionRead(x.saved['app-install'].transcript, 'app install'), 'app install'), load: tokens(sameVersionRead(x.saved['app-load'].transcript, 'app load'), 'app load') };
  const hw = { install: tokens(hwInstall.transcript, 'hardware install'), load: tokens(hwLoad.transcript, 'hardware load') };
  sameTokens(app.install, hw.install, 'install');
  sameTokens(app.load, hw.load, 'load');
  // Not vacuous: thousands of frames compared, every write, read-back, assign and select among them.
  assert.ok(hw.install.length > 8000, String(hw.install.length));
  assert.equal(hw.install.filter(s => s.startsWith('OUT OpenForWrite')).length, 11);
  assert.ok(hw.install.filter(s => s.startsWith('OUT ProcessRxBulkTransfer')).length === hwInstall.summary.byOp.ProcessRxBulkTransfer.out);
  assert.ok(hw.load.some(s => s.startsWith('OUT AssignBassPreset')) && hw.load.some(s => s.startsWith('OUT SelectBassSlot')));
  sameTokens(tokens(sameVersionRead(x.saved['app-verify'].transcript, 'app verify'), 'app verify'), verifyPart(hw.load), 'verify vs the hardware load\'s check');
  assertOnlyHeld(x);
});
