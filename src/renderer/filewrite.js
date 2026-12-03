// The WRITE rungs of docs/SOUND-TRANSFER-SPEC.md §4, each run alone, only after the user said yes:
//   npx electron . --selftest=files-write-tiny --allow-device-write         (R8: one 64-byte silent WAV)
//   npx electron . --selftest=files-write-ramp --allow-device-write         (R9: a 2,000- and a 20,000-byte test WAV)
//   npx electron . --selftest=files-install-inception --allow-device-write  (the user's INCEPTION Bass sound, §3.4)
// and the two load rungs (§4 R11/R12, flag F1), which write no file at all:
//   npx electron . --selftest=files-load-inception --allow-sound-load       (load INCEPTION as the Bass sound)
//   npx electron . --selftest=files-restore-bass --allow-sound-load         (load the Bass sound from before again: "Epic")
// (add --mock for a dry run against the simulated Orba). Without --allow-device-write (the writes) or
// --allow-sound-load (the loads) each one is refused before the port is opened.
//
// R8/R9 make ONE new folder /SamplePools/User/O2STEST_<32hex>, write test WAVs into it one at a time,
// read each back, delete it, and leave the empty folder (DeleteDirectory is not on the whitelist, F3).
// No preset refers to them, so the Orba never plays them (an unreferenced WAV is inert, community A.6).
// The install writes INCEPTION's 9 WAVs, then its preset (src/core/install.js), and reads every file
// back. NONE of these selects, assigns or loads anything: loading a sound is a separate step (§4 R11).
// The load rungs use a READ-ONLY session (it cannot write, mkdir or delete) with the load gate: they
// re-check every file of the sound on the Orba byte for byte, record the current Bass sound, then send
// Connect's Bass sequence once (assign 03@0027, select 03@0022) and read the Bass name back.
//
// The FileSession enforces the rest: the §2.13 whitelist, never overwrite (a fresh listing before
// each Open), read-back after Close, and DeleteFile only for files this session created (K7).
import { FileSession, crc16arc, joinPath, BASS_PRESETS } from '../core/files.js';
import { USER_POOLS, RECOVERY_WAIT_MS, parseSampleRefs, planUserPresetInstall, installUserPreset, recover, checkBattery, verifyUserPresetOnOrba } from '../core/install.js';
import { FILE_WRITE_TEST_NAMES, finishFileRun } from './filetests.js';

export { FILE_WRITE_TEST_NAMES, USER_POOLS, RECOVERY_WAIT_MS };
export const R8_PATH_LENGTH = 104;       // §4 R8: /SamplePools/User/O2STEST_<32>/O2STEST0_<32>.wav
export const RAMP_SIZES = Object.freeze([2000, 20000]);   // §4 R9: 4 chunks (497 + 15-byte messages), then 40 chunks

/** Canonical 44-byte header (§3.4 rule 5, K4): RIFF/WAVE, PCM, 1 ch, 48000 Hz, 96000 B/s, block 2, 16 bit; data `dataLen` bytes of zeros. */
function wavHeader(dataLen) {
  const b = new Uint8Array(44 + dataLen);
  const v = new DataView(b.buffer);
  const ascii = (o, text) => { for (let i = 0; i < text.length; i++) b[o + i] = text.charCodeAt(i); };
  ascii(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 48000, true); v.setUint32(28, 96000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ascii(36, 'data'); v.setUint32(40, dataLen, true);
  return b;
}
/** R8: `samples` zero samples (silence). */
export function silentWav(samples = 10) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 1 << 20) throw new Error('silentWav: samples must be 1..1048576');
  return wavHeader(samples * 2);
}
/**
 * R9: a WAV of exactly `size` bytes whose samples are a fixed pseudo-random pattern at ±16 of 32767
 * (about -66 dB: silence to the ear). Unlike all-zero data, a chunk written at the wrong offset, twice
 * or out of order cannot read back identical, which is what R9 is there to prove (§4 R9: offsets).
 */
export function testWav(size, seed = 1) {
  if (!Number.isInteger(size) || size < 46 || size % 2 || size > 1 << 22) throw new Error('testWav: size must be an even number of bytes, 46..4194304');
  const b = wavHeader(size - 44);
  const v = new DataView(b.buffer);
  let x = (seed >>> 0) || 1;
  for (let o = 44; o < size; o += 2) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;           // LCG
    v.setInt16(o, ((x >>> 16) % 33) - 16, true);               // -16..16
  }
  return b;
}

const defaultRandom = n => globalThis.crypto.getRandomValues(new Uint8Array(n));
function hex32(randomBytes) {
  const r = randomBytes(16);
  if (!r || r.length !== 16) throw new Error('randomBytes(16) must return 16 bytes');
  return Array.from(r, x => (x & 0xff).toString(16).padStart(2, '0')).join('');
}
/** Fresh random names for one test run: a new pool folder, then O2STEST<k>_<32hex>.wav for each k (different ids, like Connect's). */
export function testNames(randomBytes = defaultRandom, indexes = [0]) {
  const folder = `O2STEST_${hex32(randomBytes)}`;
  const dir = `${USER_POOLS}/${folder}`;
  const files = indexes.map(k => { const name = `O2STEST${k}_${hex32(randomBytes)}.wav`; return { index: k, name, path: joinPath(dir, name) }; });
  return { folder, dir, files };
}
/** R8's names: the folder and one O2STEST0 WAV. */
export function tinyTestNames(randomBytes = defaultRandom) {
  const t = testNames(randomBytes, [0]);
  return { folder: t.folder, dir: t.dir, name: t.files[0].name, path: t.files[0].path };
}

/** The user's INCEPTION Bass sound as Connect wrote it in April 2026: sizes and CRC-16/ARC of every file (spec J1). */
export const INCEPTION = Object.freeze({
  part: 'bass',
  presetName: 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset',
  expected: Object.freeze({
    'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset': { size: 9940, crc: 47881 },
    'INCEPTION0_d348d15b927e45f69ad1c4843818f0b8.wav': { size: 659074, crc: 8569 },
    'INCEPTION1_6fdcb69b3175406fb71cb07884c89671.wav': { size: 329558, crc: 59013 },
    'INCEPTION2_98cefd2867e7487c8ee8b6b8279094e9.wav': { size: 164800, crc: 60398 },
    'INCEPTION3_abd5a65825014e01b2e2a75f40c5322d.wav': { size: 82422, crc: 32723 },
    'INCEPTION4_2d06d24813534ac1be4cce0cdd2bfd97.wav': { size: 41232, crc: 21528 },
    'INCEPTION5_4b54f01820544b9a878ee5446a8e2c07.wav': { size: 20638, crc: 9946 },
    'INCEPTION6_ad1fe0de5afd46aaa1059ab5dd82cc84.wav': { size: 10340, crc: 18326 },
    'INCEPTION7_d8f417c682f943e58da77372fac7f4f8.wav': { size: 5192, crc: 20641 },
    'INCEPTION8_5a28df1fc61043d68e89b9eec2a11781.wav': { size: 2618, crc: 36616 },
  }),
});

const latin1 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };

/**
 * The Bass sound this Orba had right before INCEPTION was loaded (files-load-inception, 2026-11-30:
 * "Epic", the factory file ShakeTheWalls_fc71…, loaded by this app at 09:10 that day, journal.jsonl).
 * It is not in the PC library, so its bytes come from the complete R7 device backup of 2026-11-29.
 */
export const RESTORE_BASS = Object.freeze({
  name: 'Epic', file: 'ShakeTheWalls_fc7128ddfc1c4a199d512b4906139d85.artipreset', size: 8255, crc: 59144,
  backupId: '2026-11-29T22-21-09-036Z',
});
export const LOAD_SETTLE_MS = 350;   // the app's selectPreset waits this long before reading the name back

/**
 * @param getTransport    async () => transport (the real OrbaTransport, or the mock with --mock)
 * @param host            { saveTranscript, readLibraryBytes(part, name), readUserSampleBytes(pool, name) }
 * @param flags           { allowDeviceWrite (required), maxMessage }
 * @param randomBytes     n => Uint8Array(n) (tests pass a fixed one)
 * @param sleep           ms => Promise (tests pass a fast one)
 * @param installSet      the sound files-install-inception installs and files-load-inception loads (INCEPTION; tests pass a small one)
 * @param restoreBass     the Bass sound files-restore-bass loads back (RESTORE_BASS; tests pass the simulator's)
 */
export function createFileWriteTests({ getTransport, host = {}, log = () => {}, flags = {}, sessionOptions = {}, randomBytes = defaultRandom, sleep = ms => new Promise(r => setTimeout(r, ms)), recoveryWaitMs = RECOVERY_WAIT_MS, installSet = INCEPTION, restoreBass = RESTORE_BASS } = {}) {
  const gate = name => {
    // Refused before the port is even opened: these rungs write to the Orba (§4 R8-R12).
    if (flags.allowDeviceWrite !== true) throw new Error(`refused: ${name} writes to the Orba; it runs only with --allow-device-write, after the user said yes (spec §4)`);
  };
  const loadGate = name => {
    // Refused before the port is even opened: loading a sound is flag F1 (§4 R11).
    if (flags.allowSoundLoad !== true) throw new Error(`refused: ${name} loads a sound on the Orba; it runs only with --allow-sound-load, after the user said yes (spec §4 R11, flag F1)`);
  };
  const loadSession = transport => new FileSession(transport, {
    ...sessionOptions,
    readOnly: true,                     // it cannot write, mkdir or delete anything
    enableLoadSound: true,              // only AssignBassPreset / SelectBassSlot, only via loadBassPreset
  });
  /** Record the Bass now, load `file` (read back against `bytes` first), wait, read the name back. */
  async function loadBass(name, s, r, step, file, bytes) {
    r.bassBefore = (await step('Bass sound now', () => s.getBassName())).text;
    r.crcsBefore = (await step('loaded-preset CRCs before', () => s.getPresetCrcs())).hex;
    log(`${name}: the Bass sound now is "${r.bassBefore}"`);
    r.load = await step(`load ${file} (list, read back, assign 03@0027, select 03@0022)`, () => s.loadBassPreset(file, bytes, { allowLoad: true }));
    r.loadSent = true;
    await sleep(LOAD_SETTLE_MS);
    r.bassAfter = (await step('Bass sound after', () => s.getBassName())).text;
    r.crcsAfter = (await step('loaded-preset CRCs after', () => s.getPresetCrcs())).hex;
    r.battery = await step('battery after', () => s.getBattery());
    log(`${name}: the Bass sound is now "${r.bassAfter}"`);
  }
  const writableSession = transport => new FileSession(transport, {
    ...sessionOptions,
    ...(flags.maxMessage ? { maxMessage: Number(flags.maxMessage) } : {}),
    readOnly: false,                    // last: the write rungs are the only places that may write
  });
  const stepper = (name, r) => async (label, fn) => {
    const t0 = Date.now();
    try {
      const value = await fn();
      r.steps.push({ label, ok: true, ms: Date.now() - t0 });
      log(`${name}: ${label}: ok (${Date.now() - t0} ms)`);
      return value;
    } catch (e) {
      r.steps.push({ label, ok: false, ms: Date.now() - t0, error: e.message, kind: e.kind ?? null });
      log(`${name}: ${label}: FAILED: ${e.message}`);
      throw e;
    }
  };
  // A last look, read-only, unless the Orba stopped answering or a file may still be open. Its frames
  // go into this run's saved result (lastLook), next to the main transcript.
  async function lastLook(name, s, transport, c, body) {
    if (s.openFile) return;
    // After a lost reply only when the recovery Close answered 00 and the Orba answered everything since.
    if (s.stopKind === 'timeout' && !(s.recoveryCloseCode === 0 && s.lastReplyOk)) return;
    const look = new FileSession(transport, { ...sessionOptions, readOnly: true });
    try { await body(look); } catch (e) { c.listError = e.message; log(`${name}: last listing failed: ${e.message}`); }
    const sum = look.summary({ lastFrames: 0 });
    c.lastLook = { summary: { ...sum, lastFrames: undefined }, transcript: look.transcript };
    log(`${name}: last look: ${sum.framesOut} frames out / ${sum.framesIn} in, ${sum.timeouts} timeouts${sum.stopped ? `, STOPPED: ${sum.stopped}` : ''}`);
  }

  /** R8 and R9: write each test WAV into a new test folder, read it back, delete it; leave the empty folder. */
  async function testWrites(name, t, files) {
    const transport = await getTransport();
    const s = writableSession(transport);
    const r = { dir: t.dir, files: files.map(f => ({ name: f.name, size: f.bytes.length, crc16: crc16arc(f.bytes), deleted: false })), steps: [], folderCreated: false, deleted: false };
    const step = stepper(name, r);
    let error = null;
    try {
      r.countersBefore = await step('counters before', () => s.getCounters());
      r.battery = await checkBattery(s, step);
      const pools = await step(`list ${USER_POOLS}`, () => s.listDirectory(USER_POOLS));
      r.userPoolsBefore = pools.map(e => e.name);
      if (pools.some(e => e.name.toLowerCase() === t.folder.toLowerCase())) throw new Error(`${t.dir} already exists (random name clash); nothing written`);
      // (1) as Connect at every connect: the folder exists, so the answer must be FileExists (D8).
      const user = await step(`mkdir ${USER_POOLS} (expect FileExists)`, () => s.mkdir(USER_POOLS, { allowWrite: true, existsOk: true }));
      if (user !== 'exists') throw new Error(`${USER_POOLS} answered "created", but the listing showed it; stopping`);
      // (2) the new test folder: must answer 00.
      await step(`mkdir ${t.dir}`, () => s.mkdir(t.dir, { allowWrite: true }));
      r.folderCreated = true;
      const fresh = await step('list the new folder (expect empty)', () => s.listDirectory(t.dir));
      if (fresh.length) throw new Error(`the new folder is not empty (${fresh.map(e => e.name).join(', ')}); not writing into it`);
      for (const [i, f] of files.entries()) {
        const fr = r.files[i];
        // (3)+(4) OpenForWrite, the chunks, ProcessRx and status per chunk, Close; list; read back.
        fr.write = await step(`write ${f.name} (${f.bytes.length} B), list, read back`, () => s.writeFile(t.dir, f.name, f.bytes, { allowWrite: true }));
        if (fr.write.listed !== true) throw new Error(`${f.name} is not in the folder listing after Close`);
        if (!fr.write.readBackEqual) throw new Error(`${f.name}: the read-back differs from what was written`);
        fr.countersAfterWrite = await step(files.length === 1 ? 'counters after the write' : `counters after ${f.name}`, () => s.getCounters());
        // (5) DeleteFile (a WAV: Connect never does this; proven on this unit by R8).
        await step(`delete ${f.name}`, () => s.deleteFile(t.dir, f.name, { allowWrite: true }));
        fr.deleted = true;
      }
      r.deleted = r.files.every(f => f.deleted);
      // (6) list.
      const after = await step('list the folder (expect empty)', () => s.listDirectory(t.dir));
      r.folderAfter = after.map(e => e.name);
      if (after.length) throw new Error(`the folder is not empty after the deletes (${r.folderAfter.join(', ')})`);
      r.countersEnd = await step('counters at the end', () => s.getCounters());
      r.pass = true;
    } catch (e) {
      error = e.message || String(e);
      r.pass = false;
      // §4 R8 rollback: Close (accept any reply), DeleteFile, list; recovery waits first when needed.
      const c = r.cleanup = await recover(s, { sleep, recoveryWaitMs, log, label: name });
      for (const d of [...c.deletes, ...(c.unfinishedDelete ? [c.unfinishedDelete] : [])]) { const fr = r.files.find(f => f.name === d.name); if (d.deleted && fr) fr.deleted = true; }
      r.deleted = r.files.every(f => f.deleted);
      const unclear = mkdirAnswerUnclear(t, r);
      if (r.folderCreated || unclear) {
        await lastLook(name, s, transport, c, async look => {
          if (r.folderCreated) {
            c.folderAfter = (await look.listDirectory(t.dir)).map(e => e.name);
            log(`${name}: the test folder now holds: ${c.folderAfter.length ? c.folderAfter.join(', ') : 'nothing'}`);
          } else {
            c.folderExists = (await look.listDirectory(USER_POOLS)).some(e => e.name.toLowerCase() === t.folder.toLowerCase());
            log(`${name}: the test folder ${c.folderExists ? 'was created after all' : 'does not exist'}`);
          }
        });
      }
    }
    r.leftOnOrba = leftOnOrba(t, r, files);
    log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; left on the Orba: ${r.leftOnOrba.length ? r.leftOnOrba.join(', ') : 'nothing'}`);
    return { s, r, error };
  }

  return {
    // R8: the smallest write. One RxBulk message of 79 bytes after the cmd byte.
    'files-write-tiny': async () => {
      gate('files-write-tiny');
      const t = tinyTestNames(randomBytes);
      if (t.path.length !== R8_PATH_LENGTH) throw new Error(`refused: internal: test path is ${t.path.length} characters, expected ${R8_PATH_LENGTH}`);
      const wav = silentWav(10);
      const { s, r, error } = await testWrites('files-write-tiny', t, [{ name: t.name, bytes: wav }]);
      // R8's own fields, as before
      Object.assign(r, { name: t.name, pathLength: t.path.length, wav: { size: wav.length, crc16: crc16arc(wav) }, write: r.files[0].write, countersAfterWrite: r.files[0].countersAfterWrite });
      return finishFileRun({ name: 'files-write-tiny', session: s, result: r, error, host, log });
    },

    // R9: full-size messages, multi-chunk files and offsets (2,000 B = 4 chunks; 20,000 B = 40 chunks).
    'files-write-ramp': async () => {
      gate('files-write-ramp');
      const t = testNames(randomBytes, RAMP_SIZES.map((_, i) => i + 1));
      for (const f of t.files) if (f.path.length !== R8_PATH_LENGTH) throw new Error(`refused: internal: test path is ${f.path.length} characters, expected ${R8_PATH_LENGTH}`);
      const files = t.files.map((f, i) => ({ name: f.name, bytes: testWav(RAMP_SIZES[i], i + 1) }));
      const { s, r, error } = await testWrites('files-write-ramp', t, files);
      r.maxMessage = s.maxMessage;
      return finishFileRun({ name: 'files-write-ramp', session: s, result: r, error, host, log });
    },

    // §3.4 / R12 install half: the user's INCEPTION Bass sound, from the PC library, exactly as Connect
    // wrote it in April (every file must match the April sizes and CRCs). WAVs first, preset last.
    // It does NOT select or load the sound.
    'files-install-inception': async () => {
      const name = 'files-install-inception';
      gate(name);
      // Everything is read and checked on the PC first; nothing is sent if any check fails.
      const set = installSet;
      const pre = await host.readLibraryBytes?.(set.part, set.presetName);
      if (!pre?.bytes) throw new Error(`refused: ${set.presetName} was not found in the Artiphon library on this PC`);
      const presetBytes = Uint8Array.from(pre.bytes);
      const samples = {};
      for (const ref of parseSampleRefs(latin1(presetBytes))) {
        const w = await host.readUserSampleBytes?.(ref.subdirectory, ref.fileName);
        if (w?.bytes) samples[ref.fileName] = Uint8Array.from(w.bytes);
      }
      const plan = planUserPresetInstall({ part: set.part, presetName: set.presetName, presetBytes, samples, expected: set.expected });
      log(`${name}: "${plan.title}": ${plan.wavs.length} samples into ${plan.poolDir}, then the preset into ${plan.presetDir}; ${plan.totalBytes} B in all; checked against the April record`);
      const transport = await getTransport();
      const s = writableSession(transport);
      const r = { sound: plan.title, presetDir: plan.presetDir, presetName: plan.preset.name, poolDir: plan.poolDir, totalBytes: plan.totalBytes, steps: [] };
      const step = stepper(name, r);
      let error = null;
      try {
        await installUserPreset(s, plan, { step, r });
      } catch (e) {
        error = e.message || String(e);
        r.pass = false;
        // Files this run wrote and could not verify are deleted (a preset: a Connect-proven op, §4 R10;
        // a partial WAV: proven by R8). Verified files stay, so running it again resumes.
        const keep = [...(r.wavs || []).filter(w => w.status === 'written' && w.readBackEqual).map(w => joinPath(plan.poolDir, w.name)),
          ...(r.preset?.status === 'written' && r.preset.readBackEqual ? [joinPath(plan.presetDir, plan.preset.name)] : [])];
        const c = r.cleanup = await recover(s, { sleep, recoveryWaitMs, log, label: name, keep });
        await lastLook(name, s, transport, c, async look => {
          c.presetOnOrba = (await look.listDirectory(plan.presetDir)).some(x => x.name.toLowerCase() === plan.preset.name.toLowerCase());
          const pools = await look.listDirectory(USER_POOLS);
          c.poolOnOrba = pools.some(x => x.name.toLowerCase() === plan.poolFolder.toLowerCase());
          if (c.poolOnOrba) c.poolAfter = (await look.listDirectory(plan.poolDir)).map(x => x.name);
          log(`${name}: on the Orba now: preset ${c.presetOnOrba ? 'present' : 'absent'}; pool folder ${c.poolOnOrba ? `with ${c.poolAfter.length} files` : 'absent'}`);
        });
      }
      r.onOrba = installState(plan, r);
      log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; on the Orba: ${r.onOrba.join('; ') || 'nothing of it'}`);
      return finishFileRun({ name, session: s, result: r, error, host, log });
    },

    // §4 R11/R12 (flag F1): load INCEPTION as the Bass sound. Every file of it is first re-read from the
    // Orba and compared byte for byte with the PC copy (checked against the April record); any
    // difference stops the run before the load. The session is read-only: no file can be written.
    'files-load-inception': async () => {
      const name = 'files-load-inception';
      loadGate(name);
      const set = installSet;
      const pre = await host.readLibraryBytes?.(set.part, set.presetName);
      if (!pre?.bytes) throw new Error(`refused: ${set.presetName} was not found in the Artiphon library on this PC`);
      const presetBytes = Uint8Array.from(pre.bytes);
      const samples = {};
      for (const ref of parseSampleRefs(latin1(presetBytes))) {
        const w = await host.readUserSampleBytes?.(ref.subdirectory, ref.fileName);
        if (w?.bytes) samples[ref.fileName] = Uint8Array.from(w.bytes);
      }
      const plan = planUserPresetInstall({ part: set.part, presetName: set.presetName, presetBytes, samples, expected: set.expected });
      const transport = await getTransport();
      const s = loadSession(transport);
      const r = { sound: plan.title, presetDir: plan.presetDir, presetName: plan.preset.name, poolDir: plan.poolDir, steps: [], loadSent: false };
      const step = stepper(name, r);
      let error = null;
      try {
        r.battery = await checkBattery(s, step);
        await verifyUserPresetOnOrba(s, plan, { step, r });
        log(`${name}: all ${plan.wavs.length} samples and the preset on the Orba are byte-identical to the PC copy`);
        await loadBass(name, s, r, step, plan.preset.name, plan.preset.bytes);
        r.nameMatches = r.bassAfter.toLowerCase() === String(plan.title).toLowerCase();
        if (!r.nameMatches) throw new Error(`the Orba reports the Bass sound as "${r.bassAfter}", not "${plan.title}"`);
        r.pass = true;
      } catch (e) {
        error = e.message || String(e);
        r.pass = false;
      }
      // The assign may have taken effect even without an answer: count what went out, not what was answered.
      r.assignSent = (s.counts.byOp.AssignBassPreset?.out ?? 0) > 0;
      r.restoreHint = r.assignSent ? `to go back: ${r.loadSent ? '' : 'wait 10 s and check the Orba answers (npx electron . --selftest=files-gets), then '}npx electron . --selftest=files-restore-bass --allow-sound-load (loads "${restoreBass.name}")` : 'nothing was loaded';
      log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; ${r.assignSent ? `load sent${r.loadSent ? '' : ' (not confirmed)'}; Bass was "${r.bassBefore}", now "${r.bassAfter ?? '(not read)'}"` : 'nothing was loaded'}`);
      return finishFileRun({ name, session: s, result: r, error, host, log });
    },

    // Put the Bass sound from before back (a factory file this Orba played on this firmware). Its bytes
    // come from the PC library or, failing that, the complete device backup; the Orba's copy is read
    // back against them first, like any load.
    'files-restore-bass': async () => {
      const name = 'files-restore-bass';
      loadGate(name);
      const restoreBass_ = restoreBass;
      const pre = (await host.readLibraryBytes?.('bass', restoreBass_.file)) ||
        (restoreBass_.backupId ? await host.readBackupBytes?.(restoreBass_.backupId, `files${BASS_PRESETS}/${restoreBass_.file}`) : null);
      if (!pre?.bytes) throw new Error(`refused: ${restoreBass_.file} was found neither in the Artiphon library on this PC nor in the device backup`);
      const bytes = Uint8Array.from(pre.bytes);
      if (crc16arc(bytes) !== restoreBass_.crc) throw new Error(`refused: the PC copy of ${restoreBass_.file} has CRC ${crc16arc(bytes)}, not ${restoreBass_.crc}`);
      if (restoreBass_.size != null && bytes.length !== restoreBass_.size) throw new Error(`refused: the PC copy of ${restoreBass_.file} is ${bytes.length} bytes, not ${restoreBass_.size}`);
      const transport = await getTransport();
      const s = loadSession(transport);
      const r = { sound: restoreBass_.name, presetName: restoreBass_.file, steps: [], loadSent: false };
      const step = stepper(name, r);
      let error = null;
      try {
        r.battery = await checkBattery(s, step);
        await loadBass(name, s, r, step, restoreBass_.file, bytes);
        r.nameMatches = r.bassAfter === restoreBass_.name;
        if (!r.nameMatches) throw new Error(`the Orba reports the Bass sound as "${r.bassAfter}", not "${restoreBass_.name}"`);
        r.pass = true;
      } catch (e) {
        error = e.message || String(e);
        r.pass = false;
      }
      r.assignSent = (s.counts.byOp.AssignBassPreset?.out ?? 0) > 0;
      log(`${name}: ${r.pass ? 'PASS' : 'FAILED'}; ${r.assignSent ? `load sent${r.loadSent ? '' : ' (not confirmed)'}; Bass was "${r.bassBefore}", now "${r.bassAfter ?? '(not read)'}"` : 'nothing was loaded'}`);
      return finishFileRun({ name, session: s, result: r, error, host, log });
    },
  };
}

/** The test-folder mkdir got no clear answer (no reply, or a malformed one): the folder may exist. */
function mkdirAnswerUnclear(t, r) {
  const mk = r.steps.find(x => x.label === `mkdir ${t.dir}`);
  return !r.folderCreated && !!mk && !mk.ok && (mk.kind === 'timeout' || mk.kind === 'protocol');
}

/** What a test-write run leaves on the Orba, as far as it knows. Once made, the empty test folder stays (no DeleteDirectory, F3). */
function leftOnOrba(t, r, files) {
  const out = [];
  if (r.folderCreated || r.cleanup?.folderExists) out.push(`${t.dir}/ (the test folder; it stays)`);
  else if (mkdirAnswerUnclear(t, r) && r.cleanup?.folderExists !== false) out.push(`${t.dir}/ (maybe: its mkdir got no clear answer; not checked)`);
  const listed = r.cleanup?.folderAfter ?? r.folderAfter;
  if (listed) { for (const n of listed) out.push(`${joinPath(t.dir, n)} (still there)`); return out; }
  if (!r.folderCreated) return out;
  for (const [i, f] of files.entries()) {
    if (!r.files[i].deleted && r.steps.some(x => x.label.startsWith(`write ${f.name} `))) out.push(`${joinPath(t.dir, f.name)} (maybe: not checked)`);
  }
  return out;
}

/**
 * What the install leaves on the Orba, file by file, from what this run verified: "verified" only for
 * a byte-identical read-back (this run or "already there"); anything else that may be there is named
 * as NOT verified, and a preset in that state carries the warning never to load it (K1, K2).
 */
function installState(plan, r) {
  const c = r.cleanup || {};
  if (r.pass) {
    return [`${plan.poolDir}/ with all ${plan.wavs.length} samples (verified)`,
      `${joinPath(plan.presetDir, plan.preset.name)} (verified${r.preset?.status === 'already there' ? ', was already there' : ''})`];
  }
  const ok = f => !!f && (f.status === 'already there' || (f.status === 'written' && f.readBackEqual === true));
  const deleted = n => !!(c.deletes?.some(d => d.deleted && d.name === n) || (c.unfinishedDelete?.deleted && c.unfinishedDelete.name === n));
  const tried = n => r.steps.some(x => x.label.startsWith(`write ${n} `));
  const good = new Set((r.wavs || []).filter(ok).map(w => w.name.toLowerCase()));
  const out = [];
  const mk = r.steps.find(x => x.label === `mkdir ${plan.poolDir}`);
  const mkUnclear = !r.poolCreated && !!mk && !mk.ok && (mk.kind === 'timeout' || mk.kind === 'protocol');
  const poolExisted = r.steps.some(x => x.label.startsWith(`list ${plan.poolDir} (already there)`));
  if (c.poolAfter) {
    const bad = c.poolAfter.filter(n => !good.has(n.toLowerCase()));
    out.push(`${plan.poolDir}/ with ${c.poolAfter.length - bad.length} of ${plan.wavs.length} samples verified${bad.length ? `; NOT verified (may be partial): ${bad.join(', ')}` : ''}`);
  } else if (c.poolOnOrba !== false && (r.poolCreated || poolExisted || mkUnclear || good.size)) {
    const maybe = plan.wavs.filter(w => !good.has(w.name.toLowerCase()) && (tried(w.name) || r.seenInPool?.includes(w.name)) && !deleted(w.name)).map(w => w.name);
    out.push(`${plan.poolDir}/${mkUnclear ? ' (maybe: its mkdir got no clear answer)' : ''} with ${good.size} of ${plan.wavs.length} samples verified${maybe.length ? `; maybe also, NOT verified (may be partial): ${maybe.join(', ')}` : ''} (not checked by a last listing)`);
  }
  const pPath = joinPath(plan.presetDir, plan.preset.name);
  const pOk = ok(r.preset) || r.presetAlreadyThere === true;
  const warn = ' NOT verified: it may be PARTIAL; never select or load it';
  if (c.presetOnOrba === true) out.push(`${pPath}${pOk ? ' (verified)' : warn}`);
  else if (c.presetOnOrba === undefined) {
    if (pOk) out.push(`${pPath} (verified)`);
    else if (r.presetSeenOnOrba && !r.partialOnOrba && !tried(plan.preset.name)) out.push(`${pPath} (on the Orba from before;${warn})`);
    else if (tried(plan.preset.name) && !deleted(plan.preset.name)) out.push(`${pPath} (maybe there;${warn}; not checked)`);
  }
  if (r.partialOnOrba) out.push(`${r.partialOnOrba} (PARTIAL, left by an earlier run; never select or load it)`);
  return out;
}
