// Read-only file-transfer self-tests: rungs R2-R5 and R7 of docs/SOUND-TRANSFER-SPEC.md §4.
// Run with `npx electron . --selftest=files-gets` (and files-list, files-read, files-backup), each in
// its own run, only when the user asks. With --mock they run against the simulated Orba (a dry run).
//
// READ-ONLY BY CONSTRUCTION: every FileSession here is created with readOnly: true, which makes
// files.js refuse to even encode OpenForWrite, DeleteFile, CreateDirectory and ProcessRx. This file
// never calls the session's write, mkdir or delete methods (test/files.test.mjs checks the source).
// No DOM here, so the unit tests can run these exact tests against the mock.
import { FileSession, crc16arc, toHex, joinPath } from '../core/files.js';
import { backupDevice, sha256Hex } from '../core/backup.js';

export const FILE_TEST_NAMES = Object.freeze(['files-gets', 'files-list', 'files-read', 'files-backup']);
// The write rungs live in filewrite.js (this file stays read-only); they follow the same run rule.
export const FILE_WRITE_TEST_NAMES = Object.freeze(['files-write-tiny', 'files-write-ramp', 'files-install-inception', 'files-load-inception', 'files-restore-bass']);
const RUN_ALONE = [...FILE_TEST_NAMES, ...FILE_WRITE_TEST_NAMES];

/**
 * The run rule for the self-test runner, checked before anything starts: a files-* test runs alone,
 * one per run (spec §4: each rung is a separate run; K10: the transfer has the port to itself, with
 * no OrbaDevice polling or resyncing next to it). Returns the refusal text, or null.
 */
export function fileTestPlanError(names) {
  const list = Array.from(names ?? [], String);
  const files = list.filter(n => RUN_ALONE.includes(n));
  if (!files.length || list.length === 1) return null;
  return `refused: ${files.join(', ')} must run alone, one files-* test per run (spec §4, K10); this run asked for ${list.join(', ')}`;
}

// R3/R4 order (§4): the exact listing Connect ran on this unit first, the survey after, '/' last.
export const LIST_ORDER = Object.freeze(['/Presets/Bass', '/Presets/Drum', '/Presets/Chord', '/Presets/Lead', '/Songs', '/Stems', '/SamplePools', '/SamplePools/User', '/']);
export const R5_FILE = Object.freeze({ part: 'bass', dir: '/Presets/Bass', name: '1981_2e7c0249d3f44ff5b098ddb16506e3ec.artipreset', size: 7184, crc16: 5631 });
// GET 03@0017 values that would confirm "device CRC = CRC-16/ARC of the file" with no file op (§4 R2).
const R2_KNOWN_CRCS = { 0xf6eb: 'Orba2Drums', 0xfc08: 'Orba2Bass', 0xbd2c: 'LeadPiano', 0xdbae: 'StringSection (April device CRC)' };
const ORBA2BASS = { name: 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset', crc: 64520 };
const UUID_NAME = /_[0-9a-f]{32}\.[A-Za-z0-9]+$/;

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/**
 * End of every files-* rung (§4): print the session summary, save the transcript (all frames out and
 * in, with times) as userData/file-transcripts/<name>-<time>.json, and return the result, or throw
 * the error with the result attached as e.details.
 */
export async function finishFileRun({ name, session, result, error = null, host = {}, log = () => {} }) {
  const summary = session.summary({ lastFrames: error ? 16 : 6 });
  log(`${name}: ${summary.framesOut} frames out / ${summary.framesIn} in, ${summary.bytesOut} B out / ${summary.bytesIn} B in, ${summary.timeouts} timeouts, ${summary.resends} resends, ${summary.ms} ms${summary.stopped ? `, STOPPED: ${summary.stopped}` : ''}`);
  for (const [op, c] of Object.entries(summary.byOp)) log(`  ${op}: ${c.out} out, ${c.in} in${c.timeouts ? `, ${c.timeouts} timeouts` : ''}`);
  if (summary.openFile) log(`  a file may still be open on the Orba: ${joinPath(summary.openFile.dir, summary.openFile.name)}${summary.openFile.confirmed ? '' : ' (its Open got no answer)'} (wait 10 s, then recover per spec §4)`);
  let saved = null;
  if (host.saveTranscript) {
    const file = `${name}-${stamp()}.json`;
    try { await host.saveTranscript(file, JSON.stringify({ test: name, summary, result, error, transcript: session.transcript }, null, 1)); saved = file; }
    catch (e) { log(`  transcript not saved: ${e.message}`); }
  }
  const out = { ...result, transcript: { ...summary, savedAs: saved } };
  if (error) { const e = new Error(error); e.details = out; throw e; }
  return out;
}

/**
 * @param getTransport  async () => transport (the real OrbaTransport, or the mock with --mock)
 * @param host          { readLibraryBytes(part, name), saveTranscript(fileName, text), backupStore }
 * @param flags         { backupSamples, backupMaxFiles, backupNew, maxMessage (write chunks only, so no
 *                      effect on these read-only rungs) }
 */
export function createFileTests({ getTransport, host = {}, log = () => {}, flags = {}, sessionOptions = {} } = {}) {
  // Spec §4 universal stop: once a session here stops (timeout, unexpected answer, …) or ends with a
  // file that may still be open, every later files-* test from this set is refused before it sends.
  let universalStop = null;
  const newSession = async () => new FileSession(await getTransport(), {
    ...sessionOptions,
    ...(flags.maxMessage ? { maxMessage: Number(flags.maxMessage) } : {}),
    readOnly: true,                       // last, so nothing can turn it off
  });

  // Every rung writes its transcript (all frames out and in, with times) and prints a summary (§4).
  const finish = (name, session, result, error = null) => finishFileRun({ name, session, result, error, host, log });
  function noteStop(name, s) {
    if (universalStop || (!s.stopped && !s.openFile)) return;
    const open = s.openFile ? `; a file may still be open on the Orba: ${joinPath(s.openFile.dir, s.openFile.name)}` : '';
    universalStop = `${name} ${s.stopped ? `stopped (${s.stopped})` : 'ended'}${open}`;
  }
  async function run(name, body) {
    if (universalStop) throw new Error(`refused: universal stop (spec §4): ${universalStop}. Nothing was sent. Wait 10 s and re-run the R1 GETs in a new run before going on`);
    const session = await newSession();
    const result = {};
    try { await body(session, result); }
    catch (e) { noteStop(name, session); return finish(name, session, result, e.message || String(e)); }
    noteStop(name, session);
    return finish(name, session, result);
  }

  return {
    // R2: the GETs Connect makes at connect. InvalidParameterId on 01@001E is an acceptable answer.
    'files-gets': () => run('files-gets', async (s, r) => {
      r.counters = await s.getCounters();
      r.engineVersion = await s.getEngineVersion();
      r.presetCrcs = await s.getPresetCrcs();
      r.presetCrcNames = r.presetCrcs.u16be.map(v => R2_KNOWN_CRCS[v] || null);
      r.crcIsArcConfirmed = r.presetCrcNames.filter(Boolean).length >= 3;
      log(`files-gets: counters ${Object.entries(r.counters).map(([k, v]) => `${k}=${v.hex}`).join(' ')}; engine ${r.engineVersion.supported ? r.engineVersion.hex : r.engineVersion.error}; preset CRCs ${r.presetCrcs.hex}`);
    }),

    // R3 (/Presets/Bass, the op Connect ran on this unit) then R4 (survey), '/' last. Stops at the first failure.
    'files-list': () => run('files-list', async (s, r) => {
      r.listings = [];
      for (const path of LIST_ORDER) {
        const t0 = Date.now();
        const entries = await s.listDirectory(path);
        r.listings.push({ path, ms: Date.now() - t0, count: entries.length, entries });
        log(`files-list: ${path}: ${entries.length} entries in ${Date.now() - t0} ms`);
      }
      const at = p => r.listings.find(l => l.path === p)?.entries || [];
      const bass = at('/Presets/Bass');
      const bassFiles = bass.filter(e => !e.dir);
      const orba2Bass = bass.find(e => e.name === ORBA2BASS.name);
      r.r3 = {
        allNamesHaveUuid: bassFiles.every(e => UUID_NAME.test(e.name)),
        oddNames: bassFiles.filter(e => !UUID_NAME.test(e.name)).map(e => e.name),
        orba2BassPresent: !!orba2Bass, orba2BassCrc: orba2Bass?.crc ?? null, orba2BassCrcOk: orba2Bass?.crc === ORBA2BASS.crc,
      };
      r.r3.pass = r.r3.allNamesHaveUuid && r.r3.orba2BassCrcOk;
      const all = r.listings.flatMap(l => l.entries.map(e => ({ ...e, path: l.path === '/' ? `/${e.name}` : `${l.path}/${e.name}` })));
      r.r4 = {
        pools: at('/SamplePools').filter(e => e.dir).map(e => e.name),
        userPools: at('/SamplePools/User').filter(e => e.dir).map(e => e.name),
        root: at('/').map(e => ({ name: e.name, dir: e.dir, crc: e.crc })),
        inceptionPool: at('/SamplePools/User').some(e => /^INCEPTION_ec8e/i.test(e.name)),
        aprilSong: at('/Songs').some(e => /^1981_c97e/i.test(e.name)),
        files1981: all.filter(e => /^1981_/i.test(e.name)).map(e => ({ path: e.path, crc: e.crc })),
        tmpLeftovers: all.filter(e => /^tmp_/i.test(e.name)).map(e => e.path),
        crcSidecars: all.filter(e => /\.crc$/i.test(e.name)).map(e => e.path),
        crc4040: all.filter(e => !e.dir && e.crc === 0x4040).map(e => e.path),
        dotEntries: all.filter(e => e.name === '.' || e.name === '..').map(e => e.path),
        flagged: all.filter(e => e.attr & ~0x11).map(e => ({ path: e.path, flags: e.flags })),
      };
      r.r4.isAprilUnit = r.r4.inceptionPool && r.r4.aprilSong;   // Q3
      log(`files-list: R3 ${r.r3.pass ? 'pass' : 'NOT pass'}; pools ${r.r4.pools.join(', ') || '(none)'}; April unit ${r.r4.isAprilUnit}; tmp_ ${r.r4.tmpLeftovers.length}; .crc ${r.r4.crcSidecars.length}; 0x4040 ${r.r4.crc4040.length}`);
    }),

    // R5: the first file read, compared with the PC copy of the same preset.
    'files-read': () => run('files-read', async (s, r) => {
      const pc = await host.readLibraryBytes?.(R5_FILE.part, R5_FILE.name);
      if (!pc?.bytes) throw new Error(`the PC copy of ${R5_FILE.name} was not found in the Artiphon library`);
      const pcBytes = Uint8Array.from(pc.bytes);
      r.pc = { path: pc.path, root: pc.root, size: pcBytes.length, crc16: crc16arc(pcBytes), sha256: await sha256Hex(pcBytes) };
      const t0 = Date.now();
      const dev = await s.readFile(R5_FILE.dir, R5_FILE.name);   // Close must answer 00, or this throws
      r.ms = Date.now() - t0;
      r.device = { size: dev.length, crc16: crc16arc(dev), sha256: await sha256Hex(dev) };
      r.equal = r.device.sha256 === r.pc.sha256 && dev.length === pcBytes.length;
      if (!r.equal) {
        let i = 0; while (i < dev.length && i < pcBytes.length && dev[i] === pcBytes[i]) i++;
        r.firstDifference = { offset: i, device: toHex(dev.slice(i, i + 16)), pc: toHex(pcBytes.slice(i, i + 16)) };
      }
      r.expected = { size: R5_FILE.size, crc16: R5_FILE.crc16 };
      r.closeOk = true;
      log(`files-read: ${R5_FILE.dir}/${R5_FILE.name}: ${dev.length} B in ${r.ms} ms, CRC ${r.device.crc16}, ${r.equal ? 'IDENTICAL to the PC copy' : 'DIFFERENT from the PC copy'}`);
      if (!r.equal) throw new Error('the device copy differs from the PC copy (length or bytes)');
    }),

    // R7: read-only backup of /Presets, /Songs, /Stems and the root files (+ /SamplePools with --backup-samples).
    'files-backup': () => run('files-backup', async (s, r) => {
      if (!host.backupStore) throw new Error('no backup store');
      Object.assign(r, await backupDevice(s, host.backupStore, {
        includeSamples: !!flags.backupSamples,
        maxFiles: Number(flags.backupMaxFiles) > 0 ? Number(flags.backupMaxFiles) : Infinity,
        resume: !flags.backupNew,         // --backup-new: start a fresh backup instead of resuming the newest unfinished one
        log,
      }));
      log(`files-backup: ${r.id}: ${r.complete ? 'COMPLETE' : 'not complete (run again to resume)'}; ${r.files} files, ${r.totalBytes} B; this run read ${r.read}, reused ${r.reused}, ${r.kBps ?? '-'} kB/s; skipped ${r.skipped.length}`);
    }),
  };
}
