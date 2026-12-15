// "Save a problem report" (src/main/reports.js) on a temp folder: the page's files are checked as a
// whole before anything is written, the folder is fresh and never reused, every file is written with
// 'wx', the newest 3 app transcripts are chosen by the time in their names, the transcripts and the
// transfer marker are only read (no link followed), at most 60 MB in all with a note for what is left
// out, and README.txt names every file. Then main.js and preload.js run in node with a stand-in
// electron (no window, no Orba, no named pipe, no hotkeys): the close question while a loaded sound is
// not kept yet, app:pendingBass, backup:latest with and without --mock-rungs, and report:save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const { LIMITS, README_RESERVE, OWN_NAMES, TRANSCRIPT_RE, okName, checkFiles, newestTranscripts, versionsText, saveReport } = require('../src/main/reports.js');
const src = name => fs.readFileSync(new URL(`../src/main/${name}`, import.meta.url), 'utf8');

const tmpRoots = [];
function tempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'orba-reports-'));
  tmpRoots.push(d);
  return d;
}
test.after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

const MB = 1024 * 1024;
const refused = re => err => { assert.match(err.message, re); return true; };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
/** Every file under dir: { 'rel/path': sha256 } (what "nothing changed" compares). */
function snapshot(dir) {
  const out = {};
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { out[path.relative(dir, p) + path.sep] = 'dir'; walk(p); } else out[path.relative(dir, p)] = sha(fs.readFileSync(p));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
const stampOf = iso => iso.replace(/[:.]/g, '-');
const AT = new Date('2026-11-30T10:42:05.123Z');
const VERSIONS = { app: '1.0.0', electron: '45.5.0', chrome: '140.0.0.0', node: '22.19.0', os: 'Windows_NT 10.0.26200 (x64)', simulated: false, mockRungs: false };

/** A userData-like folder: file-transcripts (app ones of four kinds, others, junk) and transfer-state.json. */
function makeInputs() {
  const base = tempDir();
  const tdir = path.join(base, 'file-transcripts');
  fs.mkdirSync(tdir);
  const t = {
    'app-load-2026-11-30T09-00-00-000Z.json': '{"test":"app-load"}',
    'app-install-2026-11-30T10-00-00-000Z.json': '{"test":"app-install","frames":[1,2,3]}',
    'app-verify-2026-11-30T11-00-00-000Z.json': '{"test":"app-verify"}',
    'app-check-2026-11-30T12-00-00-000Z.json': '{"test":"app-check"}',
    'files-install-inception-2026-11-30T13-00-00-000Z.json': '{"test":"files"}',   // a self-test transcript: not an app one
    'app-check-latest.json': '{}',                                                // no time in the name
    'app-check-2026-11-30T14-00-00-000Z.json.tmp': '{}',
    'notes.txt': 'x',
  };
  for (const [n, text] of Object.entries(t)) fs.writeFileSync(path.join(tdir, n), text);
  const marker = path.join(base, 'transfer-state.json');
  fs.writeFileSync(marker, '{"kind":"install","presetName":"Bassy_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.artipreset","startedAt":1764410000000}');
  return { base, tdir, marker, t, root: path.join(base, 'reports') };
}
const NEWEST3 = ['app-check-2026-11-30T12-00-00-000Z.json', 'app-verify-2026-11-30T11-00-00-000Z.json', 'app-install-2026-11-30T10-00-00-000Z.json'];

test('saveReport: the page files, versions.txt, transfer-state.json, the newest 3 app transcripts and README.txt in a fresh folder', async () => {
  const x = makeInputs();
  const before = snapshot(x.base);
  const files = [
    { name: 'engine-log.txt', text: 'line 1\nline 2\n' },
    { name: 'sounds.json', text: '[{"title":"Bassy","source":{"name":"(left out)"}}]', about: 'The My sounds list, with your file names left out.' },
    { name: 'device-modes.txt', text: '' },
  ];
  const r = await saveReport({ root: x.root, files, transcriptsDir: x.tdir, transferStateFile: x.marker, versions: VERSIONS, now: () => AT });
  assert.equal(r.dir, path.join(path.resolve(x.root), stampOf(AT.toISOString())));
  const want = ['engine-log.txt', 'sounds.json', 'device-modes.txt', 'versions.txt', 'transfer-state.json', ...NEWEST3, 'README.txt'];
  assert.deepEqual(r.written, want);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(fs.readdirSync(r.dir).sort(), [...want].sort(), 'exactly these files, nothing else');
  for (const f of files) assert.equal(fs.readFileSync(path.join(r.dir, f.name), 'utf8'), f.text);
  for (const n of NEWEST3) assert.equal(fs.readFileSync(path.join(r.dir, n), 'utf8'), x.t[n], `${n} copied byte for byte`);
  assert.equal(fs.readFileSync(path.join(r.dir, 'transfer-state.json'), 'utf8'), fs.readFileSync(x.marker, 'utf8'));
  const versions = fs.readFileSync(path.join(r.dir, 'versions.txt'), 'utf8');
  for (const line of ['Orba 2 Studio 1.0.0', 'Electron 45.5.0', 'Chrome 140.0.0.0', 'Node 22.19.0', 'System: Windows_NT 10.0.26200 (x64)', 'Orba: real', `Report saved: ${AT.toISOString()}`]) assert.ok(versions.includes(line), line);
  const readme = fs.readFileSync(path.join(r.dir, 'README.txt'), 'utf8');
  for (const n of want) assert.ok(readme.includes(`\r\n- ${n}: `), `README.txt names ${n}`);
  assert.ok(readme.includes('- sounds.json: The My sounds list, with your file names left out.'));
  // P1: the page files come from My sounds (the Add sound screen is no more).
  assert.ok(readme.includes('- engine-log.txt: From My sounds.'));
  assert.doesNotMatch(readme, /Add sound screen/);
  assert.ok(readme.includes('Saved on 30 November 2026 at 10:42 (UTC).'));
  assert.ok(readme.includes('Nothing was uploaded.'));
  assert.ok(readme.includes('the transfer records (the files whose names start with app-) hold parts of the sound data and the names of files on the Orba.'));
  // One name for one thing: the app- files are "transfer records", as Help and the confirm say.
  for (const n of NEWEST3) assert.ok(readme.includes(`\r\n- ${n}: A transfer record: `), `${n} is a transfer record`);
  assert.doesNotMatch(readme, /activity log|record of one transfer/i);
  assert.doesNotMatch(readme, /transcript|first-time|First time/i, 'plain words in what the user reads');
  assert.doesNotMatch(readme, /app-load|files-install|Left out/, 'only what is in the folder');
  const after = snapshot(x.base);
  for (const [k, v] of Object.entries(before)) assert.equal(after[k], v, `${k} unchanged`);
  assert.deepEqual(Object.keys(after).filter(k => !(k in before)).every(k => k.startsWith(`reports${path.sep}`)), true, 'only the report folder is new');
});

test('saveReport refuses bad page files before anything is written', async () => {
  const x = makeInputs();
  const ok = { name: 'a.txt', text: 'x' };
  const cases = {
    'files missing': undefined, 'files an object': {}, 'files text': 'a.txt',
    '31 files': Array.from({ length: 31 }, (_, i) => ({ name: `f${i}.txt`, text: 'x' })),
    'an entry not an object': [ok, 'b.txt'], 'an entry null': [null],
    'name empty': [{ name: '', text: 'x' }], 'name missing': [{ text: 'x' }], 'name a number': [{ name: 5, text: 'x' }],
    'name with a slash': [{ name: 'a/b.txt', text: 'x' }], 'name with a backslash': [{ name: '..\\x.txt', text: 'x' }],
    'name ..': [{ name: '..', text: 'x' }], 'name .': [{ name: '.', text: 'x' }], 'name 81 chars': [{ name: 'x'.repeat(81), text: 'x' }],
    'name with a space': [{ name: 'my log.txt', text: 'x' }], 'name not ASCII': [{ name: 'ü.txt', text: 'x' }],
    'name with a colon (a stream)': [{ name: 'a.txt:hidden', text: 'x' }], 'name ending in a dot': [{ name: 'name.', text: 'x' }],
    'name CON': [{ name: 'CON', text: 'x' }], 'name con.txt': [{ name: 'con.txt', text: 'x' }], 'name Nul.log': [{ name: 'Nul.log', text: 'x' }],
    'name COM1.txt': [{ name: 'COM1.txt', text: 'x' }], 'name lpt9': [{ name: 'lpt9', text: 'x' }],
    'README.txt': [{ name: 'README.txt', text: 'x' }], 'readme.TXT': [{ name: 'readme.TXT', text: 'x' }],
    'versions.txt': [{ name: 'versions.txt', text: 'x' }], 'transfer-state.json': [{ name: 'Transfer-State.json', text: 'x' }],
    'an app transcript name': [{ name: 'app-check-2026-11-30T12-00-00-000Z.json', text: 'x' }],
    'an app transcript name in capitals': [{ name: 'APP-CHECK-2026-11-30T12-00-00-000Z.JSON', text: 'x' }],
    'a name twice': [ok, { ...ok }], 'a name twice, other case': [ok, { name: 'A.TXT', text: 'y' }],
    'text missing': [{ name: 'a.txt' }], 'text a number': [{ name: 'a.txt', text: 5 }], 'text bytes': [{ name: 'a.txt', text: new Uint8Array(3) }],
    'text null': [{ name: 'a.txt', text: null }], 'text over 2 MB': [{ name: 'a.txt', text: 'x'.repeat(2 * MB + 1) }],
    'text over 2 MB in UTF-8 only': [{ name: 'a.txt', text: 'é'.repeat(MB + 1) }],
    'about too long': [{ ...ok, about: 'x'.repeat(201) }], 'about with a line break': [{ ...ok, about: 'a\nb' }], 'about a number': [{ ...ok, about: 5 }],
  };
  for (const [what, files] of Object.entries(cases)) {
    await assert.rejects(saveReport({ root: x.root, files, transcriptsDir: x.tdir, transferStateFile: x.marker, now: () => AT }), refused(/^refused: /), what);
    assert.ok(!fs.existsSync(x.root), `${what}: nothing written, not even the reports folder`);
  }
  await assert.rejects(saveReport({ root: '', files: [] }), /needs a folder/);
  // the limits themselves, and what is fine
  assert.deepEqual({ ...LIMITS }, { file: 2 * MB, files: 30, total: 60 * MB, transcript: 32 * MB, marker: 64 * 1024 });
  assert.deepEqual([...OWN_NAMES], ['README.txt', 'versions.txt', 'transfer-state.json']);
  for (const name of ['a.txt', 'x'.repeat(80), 'engine.log_2-b.json', '.hidden', 'app-log.txt', 'console.txt', 'CONSOLE', 'com10.txt']) assert.equal(okName(name), true, name);
  const thirty = Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.txt`, text: 'x' }));
  assert.equal(checkFiles(thirty).length, 30);
  assert.equal(checkFiles([{ name: 'a.txt', text: 'x'.repeat(2 * MB) }])[0].size, 2 * MB, 'exactly 2 MB is fine');
  const r = await saveReport({ root: x.root, files: [], now: () => AT });
  assert.deepEqual(r.written, ['versions.txt', 'README.txt'], 'no page files, no transcripts folder, no marker named: still a report');
});

test('saveReport: at most 60 MB in all; what does not fit is left out with a note in README.txt', async () => {
  const x = makeInputs();
  for (const n of NEWEST3) fs.writeFileSync(path.join(x.tdir, n), 't'.repeat(300));
  const files = [{ name: 'a.txt', text: 'a'.repeat(400) }, { name: 'b.txt', text: 'b'.repeat(400) }, { name: 'c.txt', text: 'c'.repeat(400) }, { name: 'd.txt', text: 'd'.repeat(100) }];
  const total = README_RESERVE + 1000;
  const r = await saveReport({ root: x.root, files, transcriptsDir: x.tdir, transferStateFile: x.marker, versions: VERSIONS, now: () => AT, limits: { total } });
  assert.deepEqual(r.written.slice(0, 3), ['a.txt', 'b.txt', 'd.txt'], 'c.txt does not fit; the smaller d.txt after it still does');
  assert.equal(r.written.at(-1), 'README.txt');
  const skippedNames = r.skipped.map(s => s.name);
  assert.ok(skippedNames.includes('c.txt'));
  for (const n of NEWEST3) assert.ok(skippedNames.includes(n), `${n} left out`);
  for (const s of r.skipped) assert.equal(s.why, 'left out, because the report would be over 65 KB.');
  const sizes = r.written.filter(n => n !== 'README.txt').reduce((n, f) => n + fs.statSync(path.join(r.dir, f)).size, 0);
  assert.ok(sizes <= 1000, `${sizes} bytes besides README.txt`);
  assert.ok(sizes + fs.statSync(path.join(r.dir, 'README.txt')).size <= total);
  assert.deepEqual(fs.readdirSync(r.dir).sort(), [...r.written].sort());
  const readme = fs.readFileSync(path.join(r.dir, 'README.txt'), 'utf8');
  assert.ok(readme.includes('\r\nLeft out:\r\n'));
  for (const s of r.skipped) assert.ok(readme.includes(`- ${s.name}: ${s.why}`), s.name);
  // the real limit reads as 60 MB
  const big = await saveReport({ root: path.join(x.base, 'big'), files: [], now: () => AT, limits: { total: README_RESERVE } });
  assert.deepEqual(big.skipped, [{ name: 'versions.txt', why: 'left out, because the report would be over 64 KB.' }]);
  const sixty = await saveReport({ root: path.join(x.base, 'sixty'), files: Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.txt`, text: 'x'.repeat(2 * MB) })), now: () => AT });
  assert.equal(sixty.written.length, 29 + 2, '29 page files, versions.txt and README.txt');
  assert.deepEqual(sixty.skipped, [{ name: 'f29.txt', why: 'left out, because the report would be over 60 MB.' }]);
});

test('a report folder is never reused, and every file is written with wx', async () => {
  const x = makeInputs();
  const writes = [], mkdirs = [];
  const watched = { ...fsp,
    writeFile: (p, d, opts) => { writes.push([String(p), opts?.flag]); return fsp.writeFile(p, d, opts); },
    mkdir: (p, opts) => { mkdirs.push([String(p), !!opts?.recursive]); return fsp.mkdir(p, opts); },
  };
  for (const k of ['rename', 'unlink', 'rm', 'rmdir', 'copyFile', 'appendFile', 'symlink', 'truncate', 'cp']) watched[k] = () => { throw new Error(`${k} called`); };
  const stamp = stampOf(AT.toISOString());
  const one = await saveReport({ root: x.root, files: [{ name: 'a.txt', text: '1' }], transcriptsDir: x.tdir, transferStateFile: x.marker, now: () => AT, fs: watched });
  const two = await saveReport({ root: x.root, files: [{ name: 'a.txt', text: '2' }], transcriptsDir: x.tdir, transferStateFile: x.marker, now: () => AT, fs: watched });
  assert.equal(path.basename(one.dir), stamp);
  assert.equal(path.basename(two.dir), `${stamp}-2`, 'the same millisecond: a second folder');
  fs.mkdirSync(path.join(x.root, `${stamp}-3`));
  fs.writeFileSync(path.join(x.root, `${stamp}-3`, 'a.txt'), 'someone else');
  const three = await saveReport({ root: x.root, files: [{ name: 'a.txt', text: '3' }], now: () => AT, fs: watched });
  assert.equal(path.basename(three.dir), `${stamp}-4`);
  assert.equal(fs.readFileSync(path.join(x.root, `${stamp}-3`, 'a.txt'), 'utf8'), 'someone else', 'a folder that is there is left alone');
  assert.deepEqual([one, two, three].map(r => fs.readFileSync(path.join(r.dir, 'a.txt'), 'utf8')), ['1', '2', '3']);
  assert.ok(writes.length > 0 && writes.every(([p, flag]) => flag === 'wx' && [one.dir, two.dir, three.dir].includes(path.dirname(p))), 'wx, inside the report folders only');
  assert.ok(mkdirs.every(([p, rec]) => (rec ? p === path.resolve(x.root) : path.dirname(p) === path.resolve(x.root))), 'only the reports folder is made recursively');
  for (let i = 5; i <= 9; i++) fs.mkdirSync(path.join(x.root, `${stamp}-${i}`));
  await assert.rejects(saveReport({ root: x.root, files: [], now: () => AT }), refused(/a fresh report folder could not be made/));
});

test('transcripts and the marker are only read and never followed through a link; what is missing is noted', async () => {
  const x = makeInputs();
  // the newest app transcript is a folder, the second one looks like a link to lstat
  fs.mkdirSync(path.join(x.tdir, 'app-load-2026-11-30T15-00-00-000Z.json'));
  const linky = 'app-verify-2026-11-30T11-00-00-000Z.json';
  const fake = { ...fsp, lstat: async (p, opts) => {
    const st = await fsp.lstat(p, opts);
    if (!String(p).endsWith(linky)) return st;
    return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { isFile: () => false, isSymbolicLink: () => true });
  } };
  const r = await saveReport({ root: x.root, files: [], transcriptsDir: x.tdir, transferStateFile: x.marker, now: () => AT, fs: fake });
  assert.deepEqual(r.written, ['versions.txt', 'transfer-state.json', 'app-check-2026-11-30T12-00-00-000Z.json', 'README.txt']);
  assert.deepEqual(r.skipped.map(s => s.name), ['app-load-2026-11-30T15-00-00-000Z.json', linky]);
  for (const s of r.skipped) assert.match(s.why, /^it could not be read \(.*is not a plain file\)\.$/);
  // no marker, no transcripts folder
  const y = makeInputs();
  fs.rmSync(y.marker);
  fs.rmSync(y.tdir, { recursive: true });
  const r2 = await saveReport({ root: y.root, files: [], transcriptsDir: y.tdir, transferStateFile: y.marker, now: () => AT });
  assert.deepEqual(r2.written, ['versions.txt', 'README.txt']);
  const readme = fs.readFileSync(path.join(r2.dir, 'README.txt'), 'utf8');
  assert.ok(readme.includes('- transfer-state.json: there was none, so no transfer was left unfinished.'));
  assert.ok(readme.includes('- The transfer records (the files whose names start with app-): this app has not saved any yet.'));
  // a marker that is not a plain file
  const z = makeInputs();
  fs.rmSync(z.marker);
  fs.mkdirSync(z.marker);
  const r3 = await saveReport({ root: z.root, files: [], transcriptsDir: z.tdir, transferStateFile: z.marker, now: () => AT });
  assert.deepEqual(r3.skipped.map(s => s.name), ['transfer-state.json']);
});

test('newestTranscripts: by the time stamp in the name across every app kind; versionsText; reports.js stays read-only and offline', async () => {
  const x = makeInputs();
  assert.deepEqual((await newestTranscripts(x.tdir)).names, NEWEST3);
  assert.deepEqual((await newestTranscripts(x.tdir, 5)).names, [...NEWEST3, 'app-load-2026-11-30T09-00-00-000Z.json']);
  assert.deepEqual(await newestTranscripts(path.join(x.base, 'missing')), { names: [], error: null });
  for (const ok of ['app-install-2026-11-30T10-00-00-000Z.json', 'app-verify-2026-01-01T00-00-00-000Z.json', 'app-some-kind-2026-01-01T00-00-00-000Z.json']) assert.ok(TRANSCRIPT_RE.test(ok), ok);
  for (const bad of ['files-install-2026-11-30T10-00-00-000Z.json', 'app-2026-11-30T10-00-00-000Z.json', 'app-check-2026-11-30T10-00-00-000Z.json.tmp',
    'app-check-2026-11-30T10-00-00Z.json', 'app-Check-2026-11-30T10-00-00-000Z.json', '../app-check-2026-11-30T10-00-00-000Z.json']) assert.ok(!TRANSCRIPT_RE.test(bad), bad);
  const v = versionsText({ ...VERSIONS, simulated: true, mockGates: true, app: '1.0\n0' }, AT);
  assert.ok(v.includes('Orba 2 Studio 1.0 0\r\n'), 'one line per value');
  assert.ok(v.includes('Orba: simulated (this run had no real Orba)'));
  // P1 (5.1): --mock-gates is named in plain words; the old setup line is gone.
  assert.ok(v.includes('Checks on the simulated Orba: on'));
  assert.doesNotMatch(v, /Setup/);
  assert.ok(!versionsText({ ...VERSIONS, mockGates: true }, AT).includes('Checks on'), 'never shown for a real Orba');
  assert.ok(!versionsText({ ...VERSIONS, simulated: true }, AT).includes('Checks on'), 'only with --mock-gates');
  assert.ok(!versionsText({ ...VERSIONS, simulated: true, mockRungs: true }, AT).includes('Checks on'), 'the old flag means nothing');
  const code = src('reports.js');
  assert.doesNotMatch(code, /require\('electron'\)|\bunlink\(|\brm\(|rmdir|rename\(|copyFile|appendFile|Sync\(/);
  assert.doesNotMatch(code, /require\('node:(https?|net|http2|dgram|child_process)'\)|fetch\(|XMLHttpRequest/);
  assert.equal(code.split('fs.writeFile(').length, 2, 'one write, in put()');
  assert.match(code, /await fs\.writeFile\(full, data, \{ flag: 'wx' \}\);/);
  assert.match(code, /try \{ await fs\.mkdir\(dir\); return dir; \}/);
});

// ---- main.js and preload.js with a stand-in electron ----------------------------------------------
const ELECTRON = require.resolve('electron');
const MAIN = require.resolve('../src/main/main.js');
const MAIN_DIR = path.dirname(MAIN);
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

/** Load main.js (fresh) with these command-line switches and a stand-in electron; open its window. */
async function loadMain(args) {
  const temp = tempDir();
  const ipc = new Map();
  const calls = { box: [], boxSync: [], openPath: [], sent: [] };
  const answers = { box: [], boxSync: [] };
  const ready = [];
  const paths = { temp, documents: path.join(temp, 'Documents'), userData: path.join(temp, 'userData'), appData: temp };
  const state = { win: null };
  const emitter = () => {
    const ev = {};
    return { ev, on(name, fn) { (ev[name] ??= []).push(fn); return this; }, once(name, fn) { return this.on(name, fn); }, emit(name, ...a) { for (const fn of ev[name] || []) fn(...a); } };
  };
  class FakeWindow {
    constructor(opts) {
      Object.assign(this, emitter());
      this.opts = opts; this.destroyed = false; this.minimized = false; this.focused = 0;
      const wc = emitter();
      this.webContents = Object.assign(wc, {
        id: 7,
        session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {} },
        setWindowOpenHandler() {}, isDestroyed: () => this.destroyed, getURL: () => 'file:///index.html',
        send: (ch, ...a) => calls.sent.push([ch, ...a]),
        // P4b2b (plan 2.15): a reload asked during a remove happens only on closeReady or after 30 s.
        reload() { calls.reload = (calls.reload || 0) + 1; },
      });
      state.win = this;
    }
    loadFile(f) { this.page = f; }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return this.minimized; }
    restore() { this.minimized = false; }
    focus() { this.focused++; }
    /** Like Electron: 'close' (can be called off), then 'closed'. Returns whether it closed. */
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
      getPath: n => paths[n] ?? path.join(temp, n), setPath: (n, p) => { paths[n] = p; }, getVersion: () => '1.0.0',
      whenReady() { let res; const p = new Promise(r => { res = r; }); ready.push(res); return p; },
      quit() {}, exit() {}, isReady: () => true, isPackaged: false, requestSingleInstanceLock: () => true,
    }),
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (ch, fn) => ipc.set(ch, fn), on() {}, removeHandler: ch => ipc.delete(ch) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    net: { fetch: async () => null },
    session: {},
    dialog: {
      showMessageBoxSync: (_w, o) => { calls.boxSync.push(o); return answers.boxSync.shift() ?? 1; },
      showMessageBox: async (_w, o) => { calls.box.push(o); return { response: await (answers.box.shift() ?? 0) }; },
      showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }),
    },
    shell: { openPath: async p => { calls.openPath.push(p); return ''; }, trashItem: async () => {}, showItemInFolder() {}, openExternal() {} },
    powerSaveBlocker: { start: () => 1, isStarted: () => false, stop() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getAllDisplays: () => [] },
    globalShortcut: { register: () => true, unregisterAll() {} },
  };
  const m = new Module(ELECTRON, null);
  m.filename = ELECTRON; m.loaded = true; m.exports = fake;
  require.cache[ELECTRON] = m;
  for (const k of Object.keys(require.cache)) if (k.startsWith(MAIN_DIR)) delete require.cache[k];
  const argv = process.argv;
  process.argv = [argv[0], MAIN, ...args];
  try { require(MAIN); } finally { process.argv = argv; }
  // Only main's whenReady goes on (it was asked for last); automation's (named pipe, hotkeys) never does.
  ready.at(-1)();
  await settle();
  assert.ok(state.win, 'the window was made');
  const from = id => ({ sender: { id } });
  return {
    temp, paths, calls, answers, ipc, get win() { return state.win; },
    invoke: async (ch, ...a) => ipc.get(ch)(from(state.win.webContents.id), ...a),
    invokeFrom: async (id, ch, ...a) => ipc.get(ch)(from(id), ...a),
  };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const PENDING = { id: `Bassy_${'a'.repeat(32)}`, title: 'Bassy', before: 'INCEPTION' };

test('main.js: app:pendingBass is main-window only and checked; closing asks, and "Go back to the app" shows Put back', async () => {
  const h = await loadMain(['--mock']);
  assert.equal((await h.invoke('app:flags')).mockGates, false);
  assert.equal(Object.hasOwn(await h.invoke('app:flags'), 'mockRungs'), false, 'P1: --mock-rungs is gone');
  await assert.rejects(h.invokeFrom(99, 'app:pendingBass', PENDING), /not allowed from this window/);
  assert.equal(h.win.close(), true, 'nothing pending: the window just closes');
  assert.deepEqual([h.calls.box.length, h.calls.boxSync.length], [0, 0]);

  const g = await loadMain(['--mock']);
  for (const bad of [{ ...PENDING, id: '../x' }, { ...PENDING, title: '' }, { ...PENDING, before: 5 }, 'Bassy', []]) {
    await assert.rejects(g.invoke('app:pendingBass', bad), /^Error: refused: /, JSON.stringify(bad));
  }
  assert.equal(g.win.close(), true, 'a refused record sets nothing');
  const k = await loadMain(['--mock']);
  assert.equal(await k.invoke('app:pendingBass', PENDING), true);
  k.win.minimized = true;
  assert.equal(k.win.close(), false, 'the close waits for the answer');
  assert.equal(k.calls.box.length, 1);
  assert.deepEqual(k.calls.box[0], {
    type: 'warning', title: 'Orba 2 Studio',
    message: 'Bassy is your Bass sound now. Your Orba may start with it next time.',
    detail: 'To put INCEPTION back, go back to the app and press Put INCEPTION back.',
    buttons: ['Go back to the app', 'Close, and decide next time'], defaultId: 0, cancelId: 0, noLink: true,
  }, 'Enter (defaultId) and Esc (cancelId) both go back');
  await settle();
  assert.equal(k.win.isDestroyed(), false);
  assert.deepEqual(k.calls.sent, [['app:showPutBack']]);
  assert.deepEqual([k.win.minimized, k.win.focused], [false, 1], 'the window comes back to the front');
  // it asks again next time; null clears it
  assert.equal(k.win.close(), false);
  await settle();
  assert.equal(k.calls.box.length, 2);
  assert.equal(await k.invoke('app:pendingBass', null), false);
  assert.equal(k.win.close(), true);
  assert.equal(k.calls.box.length, 2);
});

test('main.js: "Close, and decide next time" closes and writes nothing; one question at a time', async () => {
  const h = await loadMain(['--mock']);
  await h.invoke('app:pendingBass', { id: `connect:INCEPTION_${'f'.repeat(32)}.artipreset`, title: 'TestTone1', before: 'INCEPTION' });
  const before = snapshot(h.temp);
  const answer = deferred();
  h.answers.box.push(answer.promise);
  assert.equal(h.win.close(), false);
  assert.equal(h.win.close(), false, 'a second close while the question is open');
  assert.equal(h.calls.box.length, 1, 'one question at a time');
  answer.resolve(1);
  await settle();
  assert.equal(h.win.isDestroyed(), true, 'closed');
  assert.deepEqual(h.calls.sent, []);
  assert.deepEqual(snapshot(h.temp), before, 'nothing written anywhere');
  assert.equal(h.calls.box[0].message, 'TestTone1 is your Bass sound now. Your Orba may start with it next time.');
});

test('main.js: the busy question wins; a reload or a crashed page clears the pending Bass; a transfer started while asking keeps the window', async () => {
  const h = await loadMain(['--mock']);
  await h.invoke('app:pendingBass', PENDING);
  await h.invoke('app:busy', 'Sending Bassy to the Orba');
  h.answers.boxSync.push(1);   // No
  assert.equal(h.win.close(), false);
  assert.deepEqual([h.calls.boxSync.length, h.calls.box.length], [1, 0]);
  assert.match(h.calls.boxSync[0].message, /^A sound is still being sent to the Orba\./);
  h.answers.boxSync.push(0);   // Yes, close anyway: no second question
  assert.equal(h.win.close(), true);
  assert.deepEqual([h.calls.boxSync.length, h.calls.box.length], [2, 0]);

  for (const ev of ['did-navigate', 'render-process-gone']) {
    const g = await loadMain(['--mock']);
    await g.invoke('app:pendingBass', PENDING);
    g.win.webContents.emit(ev);
    assert.equal(g.win.close(), true, `${ev}: the new page sends it again on start`);
    assert.equal(g.calls.box.length, 0);
  }

  const k = await loadMain(['--mock']);
  await k.invoke('app:pendingBass', PENDING);
  const answer = deferred();
  k.answers.box.push(answer.promise);
  k.win.close();
  await k.invoke('app:busy', 'Loading Bassy');   // a transfer starts while the question is open
  answer.resolve(1);
  await settle();
  assert.equal(k.win.isDestroyed(), false, 'not closed under a running transfer');
  k.answers.boxSync.push(1);
  assert.equal(k.win.close(), false);
  assert.equal(k.calls.boxSync.length, 1, 'closing again asks the busy question');
});

test('main.js round 3: the close question names the real risk: only a send can leave a half-written file; a load or a check stops part way', async () => {
  const SEND_Q = 'A sound is still being sent to the Orba. Closing now can leave a half-written file on it. Close anyway?';
  const OTHER_Q = 'The app is still working with your Orba. Closing now stops it part way. Close anyway?';
  // P1 (4.3): a listing only reads; its question says what runs, with no risk to the Orba.
  const LIST_Q = 'Close the app while it lists what is on your Orba?';
  for (const [busy, want] of [['Sending Bassy to the Orba', SEND_Q], ['Loading Bassy on the Orba', OTHER_Q], ['Checking INCEPTION on the Orba', OTHER_Q], ['Checking the Orba', OTHER_Q],
    ['Listing what is on the Orba', LIST_Q], ['Listing what is on your Orba', LIST_Q], ['Sending a sound to the Orba', SEND_Q], ['Loading a sound on the Orba', OTHER_Q]]) {
    const h = await loadMain(['--mock']);
    await h.invoke('app:busy', busy);
    h.answers.boxSync.push(1);   // No
    assert.equal(h.win.close(), false, busy);
    assert.equal(h.calls.boxSync[0].message, want, busy);
    assert.equal(h.calls.boxSync[0].detail, busy, 'the detail names what runs');
    assert.equal(h.calls.boxSync[0].defaultId, 1, 'No is the default');
  }
});

test('main.js: backup:latest is null or the newest complete backup; simulated only with --mock --mock-gates', async () => {
  const putBackup = (userData, id) => {
    const dir = path.join(userData, 'device-backup', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'orba2-studio-device-backup/1', id, complete: true, completedAt: '2026-11-29T22:21:32.286Z', files: { '/a': { size: 5 }, '/b': { size: 7 } } }));
  };
  const plain = await loadMain(['--mock']);
  // A fresh throwaway folder per run: the process id plus the start time (Windows reuses process ids).
  assert.equal(path.dirname(plain.paths.userData), plain.temp, 'a mock run uses a throwaway folder');
  assert.match(path.basename(plain.paths.userData), new RegExp(`^orba2-studio-mock-${process.pid}-[0-9a-z]+$`), 'a mock run uses a throwaway folder');
  assert.equal(await plain.invoke('backup:latest'), null);
  putBackup(plain.paths.userData, '2026-11-29T22-21-09-036Z');
  assert.deepEqual(await plain.invoke('backup:latest'), { id: '2026-11-29T22-21-09-036Z', completedAt: '2026-11-29T22:21:32.286Z', files: 2, bytes: 12 });
  await assert.rejects(plain.invokeFrom(99, 'backup:latest'), /not allowed from this window/);

  const t0 = Date.now();
  const rungs = await loadMain(['--mock', '--mock-gates']);
  assert.equal((await rungs.invoke('app:flags')).mockGates, true);
  putBackup(rungs.paths.userData, '2026-11-29T22-21-09-036Z');
  const sim = await rungs.invoke('backup:latest');
  assert.deepEqual({ ...sim, completedAt: null }, { id: 'simulated', completedAt: null, files: 0, bytes: 0, simulated: true });
  assert.ok(Math.abs(Date.parse(sim.completedAt) - t0) < 60000, 'the app start');
  // P1 (5.1): --mock-gates without --mock, or not literal, is off; the old --mock-rungs does nothing.
  for (const args of [['--mock-gates'], ['--mock', '--mock-gates=1'], ['--mock', '--mock-gate'], ['--mock', '--mock-rungs'], ['--mock', '--mock-rungs=passed']]) {
    const off = await loadMain(args);
    const f = await off.invoke('app:flags');
    assert.equal(f.mockGates, false, args.join(' '));
    assert.equal(Object.hasOwn(f, 'mockRungs') || Object.hasOwn(f, 'mockRungsPassed'), false, args.join(' '));
    assert.equal(await off.invoke('backup:latest'), null, args.join(' '));
  }
  // P1 (5.1): every other --mock-* flag is read only with --mock, and only in its listed forms.
  const FLAG_CASES = [
    ['mockOrba', ['--mock', '--mock-orba=new'], 'new'], ['mockOrba', ['--mock', '--mock-orba=changed'], 'changed'],
    ['mockOrba', ['--mock-orba=new'], null], ['mockOrba', ['--mock', '--mock-orba=old'], null], ['mockOrba', ['--mock', '--mock-orba'], null],
    ['mockFault', ['--mock', '--mock-fault=load-noanswer'], 'load-noanswer'], ['mockFault', ['--mock', '--mock-fault=load-error'], 'load-error'],
    ['mockFault', ['--mock-fault=load-error'], null], ['mockFault', ['--mock', '--mock-fault=send-error'], null],
    // P4b1 (1.13): the remove faults, only with --mock, and only in their listed forms.
    ['mockFault', ['--mock', '--mock-fault=delete-noanswer'], 'delete-noanswer'], ['mockFault', ['--mock', '--mock-fault=delete-noanswer:3'], 'delete-noanswer:3'],
    ['mockFault', ['--mock', '--mock-fault=song-unreadable'], 'song-unreadable'], ['mockFault', ['--mock-fault=delete-noanswer'], null],
    ['mockFault', ['--mock', '--mock-fault=delete-noanswer:0'], null],
    ['mockConnect', ['--mock', '--mock-connect=pc'], 'pc'], ['mockConnect', ['--mock', '--mock-connect=orba'], 'orba'], ['mockConnect', ['--mock', '--mock-connect=checked'], 'checked'],
    ['mockConnect', ['--mock-connect=pc'], null], ['mockConnect', ['--mock', '--mock-connect'], null], ['mockConnect', ['--mock', '--mock-connect=real'], null],
    ['mockReadonly', ['--mock', '--mock-readonly'], true], ['mockReadonly', ['--mock-readonly'], false], ['mockReadonly', ['--mock', '--mock-readonly=1'], false],
    ['mockSounds', ['--mock', '--mock-sounds=12'], 12], ['mockSounds', ['--mock', '--mock-sounds=999'], 200], ['mockSounds', ['--mock-sounds=12'], 0],
    ['mockSounds', ['--mock', '--mock-sounds=x'], 0], ['mockSounds', ['--mock', '--mock-sounds=-3'], 0],
    // Lead and Chord rows for the list shots: only with --mock, and only bass, lead and chord.
    ['mockSoundParts', ['--mock', '--mock-sound-parts=bass,lead,chord'], ['bass', 'lead', 'chord']], ['mockSoundParts', ['--mock', '--mock-sound-parts=lead'], ['lead']],
    ['mockSoundParts', ['--mock-sound-parts=lead'], null], ['mockSoundParts', ['--mock', '--mock-sound-parts=drum'], null],
    ['mockSoundParts', ['--mock', '--mock-sound-parts=lead,'], null], ['mockSoundParts', ['--mock', '--mock-sound-parts'], null],
  ];
  for (const [key, args, want] of FLAG_CASES) {
    const h = await loadMain(args);
    assert.deepEqual((await h.invoke('app:flags'))[key], want, args.join(' '));
  }
  // --mock-connect-open (the ORBAWAIT-connect screenshot): the simulated Connect check says it is open;
  // only literally, and only with --mock (a real run always asks the real check).
  const open = await loadMain(['--mock', '--mock-connect-open']);
  assert.equal((await open.invoke('app:flags')).mockConnectOpen, true);
  assert.match(await open.invoke('orba:connectCheck'), /^Artiphon Connect is open\./);
  assert.equal(await rungs.invoke('orba:connectCheck'), null, 'a simulated run without it: closed');
  for (const args of [['--mock-connect-open'], ['--mock', '--mock-connect-open=1'], ['--mock', '--mock-connect']]) {
    const off = await loadMain(args);
    assert.equal((await off.invoke('app:flags')).mockConnectOpen, false, args.join(' '));
  }
});

test('main.js: report:save writes under userData/reports and opens the folder; refused while busy, from another window and for a bad request', async () => {
  const h = await loadMain(['--mock']);
  const ud = h.paths.userData;
  fs.mkdirSync(path.join(ud, 'file-transcripts'), { recursive: true });
  fs.writeFileSync(path.join(ud, 'file-transcripts', 'app-install-2026-11-30T10-00-00-000Z.json'), '{"test":"app-install"}');
  fs.writeFileSync(path.join(ud, 'transfer-state.json'), '{"kind":"install"}');
  const r = await h.invoke('report:save', { files: [{ name: 'engine-log.txt', text: 'x' }] });
  assert.equal(path.dirname(r.dir), path.join(ud, 'reports'));
  assert.deepEqual(r.written, ['engine-log.txt', 'versions.txt', 'transfer-state.json', 'app-install-2026-11-30T10-00-00-000Z.json', 'README.txt']);
  assert.deepEqual(h.calls.openPath, [r.dir], 'the folder is opened');
  const versions = fs.readFileSync(path.join(r.dir, 'versions.txt'), 'utf8');
  assert.ok(versions.includes('Orba 2 Studio 1.0.0') && versions.includes('Orba: simulated'));
  assert.ok(versions.includes(`Node ${process.versions.node}`));
  const count = () => fs.readdirSync(path.join(ud, 'reports')).length;
  await h.invoke('app:busy', 'Sending Bassy to the Orba');
  await assert.rejects(h.invoke('report:save', { files: [] }), /refused: a transfer is running/);
  // J5: a check of the Orba is named as a check; a load keeps the transfer words.
  // P1 (4.3): a listing is named as a listing.
  for (const [busy, want] of [['Checking the Orba', /refused: a check of the Orba is running/], ['Checking Bassy on the Orba', /refused: a check of the Orba is running/], ['Loading Bassy on the Orba', /refused: a transfer is running/],
    ['Listing what is on the Orba', /^Error: refused: a listing of the Orba is running; save the report after it ends$/]]) {
    await h.invoke('app:busy', busy);
    await assert.rejects(h.invoke('report:save', { files: [] }), want, busy);
  }
  await h.invoke('app:busy', null);
  await assert.rejects(h.invokeFrom(99, 'report:save', { files: [] }), /not allowed from this window/);
  for (const bad of [null, [], 'x', { files: 'x' }, { files: [{ name: '../x', text: 'x' }] }]) await assert.rejects(h.invoke('report:save', bad), /refused: /, JSON.stringify(bad));
  assert.equal(count(), 1, 'no folder for a refused report');
  assert.equal(h.calls.openPath.length, 1);
  // a hidden test run never opens a folder window
  const shot = await loadMain(['--mock', '--selftest=report']);
  const r2 = await shot.invoke('report:save', { files: [] });
  assert.ok(fs.existsSync(path.join(r2.dir, 'README.txt')));
  assert.deepEqual(shot.calls.openPath, []);
});

test('preload.js: the v1 host functions call the named channels; onShowPutBack unsubscribes', () => {
  const invoked = [], listeners = new Map();
  let host = null;
  const fake = {
    contextBridge: { exposeInMainWorld: (name, api) => { assert.equal(name, 'host'); host = api; } },
    ipcRenderer: {
      invoke: (ch, ...a) => { invoked.push([ch, ...a]); return Promise.resolve(null); },
      send() {},
      on: (ch, fn) => { (listeners.get(ch) ?? listeners.set(ch, new Set()).get(ch)).add(fn); },
      removeListener: (ch, fn) => { listeners.get(ch)?.delete(fn); },
    },
  };
  const m = new Module(ELECTRON, null);
  m.filename = ELECTRON; m.loaded = true; m.exports = fake;
  require.cache[ELECTRON] = m;
  delete require.cache[require.resolve('../src/main/preload.js')];
  require('../src/main/preload.js');
  assert.ok(host);
  host.backup.latest();
  host.setPendingBass(PENDING);
  host.setPendingBass();
  host.saveReport({ files: [{ name: 'a.txt', text: 'x' }] });
  host.listAudio('downloads');
  host.openListedAudio('0123456789abcdef');
  const stand = { presetName: `MockConn1_${'0'.repeat(32)}.artipreset`, presetBytes: new Uint8Array(2), samples: {} };
  host.mockConnect(stand);   // P1 (5.1): main refuses it unless --mock --mock-connect
  assert.deepEqual(invoked, [['backup:latest'], ['app:pendingBass', PENDING], ['app:pendingBass', null], ['report:save', { files: [{ name: 'a.txt', text: 'x' }] }],
    ['audio:list', 'downloads'], ['audio:openListed', '0123456789abcdef'], ['library:mockConnect', stand]]);
  const got = [];
  const off = host.onShowPutBack((...a) => got.push(a));
  assert.equal(listeners.get('app:showPutBack').size, 1);
  for (const fn of listeners.get('app:showPutBack')) fn({ sender: 'event' }, 'ignored');
  assert.deepEqual(got, [[]], 'the callback gets no event object');
  off();
  assert.equal(listeners.get('app:showPutBack').size, 0);
});

// ---- E2: no PC paths in a report (K), and the close question names the way back on screen (N) ------
const { redactText, redactFiles } = require('../src/main/reports.js');

test('E2-K redactText: quoted absolute paths, the home folder and userData leave the page files; JSON stays JSON', () => {
  const home = 'C:\\Users\\Anna', userData = 'C:\\Users\\Anna\\AppData\\Roaming\\orba2-studio';
  const r = t => redactText(t, { home, userData });
  // A Node error in a log line: the whole quoted path goes, the audio file's name (with an apostrophe) too.
  assert.equal(r("open: ENOENT: no such file or directory, open 'C:\\Users\\Anna\\Music\\Anna's demo (final).wav'"),
    "open: ENOENT: no such file or directory, open '(a path on this PC)'");
  // The same inside JSON (backslashes doubled, quotes escaped): still JSON, nothing of the path left.
  for (const v of [{ error: "lstat 'C:\\Users\\Anna\\AppData\\Roaming\\orba2-studio\\sounds\\Bass1_x'" }, { m: 'open "D:\\Music\\Private demo.wav" failed' }, { dir: 'C:\\Users\\Anna\\x' }, { unc: "'\\\\nas\\share\\Private demo.wav'" }]) {
    const out = r(JSON.stringify(v));
    assert.doesNotThrow(() => JSON.parse(out), out);
    assert.doesNotMatch(out, /Anna|Private demo|Music|nas\\/, out);
    assert.match(out, /\(a path on this PC\)/, out);
  }
  // Unquoted: userData first, then home, in every form and any case.
  assert.equal(r('saved in C:\\Users\\Anna\\AppData\\Roaming\\orba2-studio\\reports\\1'), 'saved in (the app data folder)\\reports\\1');
  assert.equal(r('under c:\\users\\anna\\Documents and C:/Users/Anna/Desktop'), 'under %USERPROFILE%\\Documents and %USERPROFILE%/Desktop');
  assert.equal(r(JSON.stringify({ p: 'C:\\Users\\Anna\\Documents' }).replace(/"/g, '')), '{p:%USERPROFILE%\\\\Documents}');
  // Everything else is left as it is.
  for (const t of ['Bass1_aaaa.artipreset: stopped 3 of 10', '/SamplePools/User/Bass1_x/Bass10_x.wav is missing on the Orba', 'see https://example.org/a', "it's fine", '']) assert.equal(r(t), t);
  assert.equal(redactText('C:\\x', {}), 'C:\\x', 'an unquoted path outside home is not guessed at');
  // redactFiles: only plain { name, text } entries change; anything else goes on to be refused as before.
  const odd = ['x', null, { name: 'a.txt', text: 5 }];
  const out = redactFiles([{ name: 'a.txt', text: "'C:\\Users\\Anna\\a.wav'", about: 'A.' }, ...odd], { home, userData });
  assert.deepEqual(out[0], { name: 'a.txt', text: "'(a path on this PC)'", about: 'A.' });
  assert.deepEqual(out.slice(1), odd);
  assert.equal(redactFiles('x', {}), 'x');
});

test('E2-K main.js: report:save leaves the home folder, userData and audio file names out of every page file', async () => {
  const h = await loadMain(['--mock']);
  const ud = h.paths.userData, home = os.homedir();
  const leak = `open: EBUSY: resource busy or locked, open '${home}\\Music\\Private demo for Anna.wav'`;
  const files = [
    { name: 'engine-log.txt', text: `${leak}\nupdate Bass1_x: ENOENT ${ud}\\sounds\\Bass1_x\n` },
    { name: 'state.json', text: JSON.stringify({ err: leak, dir: `${home}\\Documents`, data: ud }, null, 1) },
  ];
  const r = await h.invoke('report:save', { files });
  const log = fs.readFileSync(path.join(r.dir, 'engine-log.txt'), 'utf8');
  const json = fs.readFileSync(path.join(r.dir, 'state.json'), 'utf8');
  for (const t of [log, json]) {
    assert.ok(!t.toLowerCase().includes(home.toLowerCase()), 'no home folder');
    assert.ok(!t.toLowerCase().includes(ud.toLowerCase()), 'no userData');
    assert.ok(!t.includes(JSON.stringify(home).slice(1, -1)), 'no home folder in JSON form');
    assert.doesNotMatch(t, /Private demo/);
  }
  assert.match(log, /^open: EBUSY: resource busy or locked, open '\(a path on this PC\)'$/m);
  assert.match(log, /update Bass1_x: ENOENT \(the app data folder\)\\sounds\\Bass1_x/);
  assert.doesNotThrow(() => JSON.parse(json));
  assert.equal(JSON.parse(json).dir, '(a path on this PC)', 'a JSON value that is a path is a quoted path');
  // A bad request is still refused before anything is written.
  await assert.rejects(h.invoke('report:save', { files: [{ name: '../x', text: `${home}` }] }), /refused: /);
  const code = src('main.js');
  assert.ok(code.includes("files: reports.redactFiles(opts.files, { home: os.homedir(), userData }),"), 'every page file, before saveReport');
});

test('E2-N main.js: the close question names the way back that is on screen', async () => {
  const want = {
    putBack: 'To put Old back, go back to the app and press Put Old back.',
    stock: 'To change it, go back to the app and press Use the stock Bass now.',
  };
  for (const [way, detail] of Object.entries(want)) {
    const h = await loadMain(['--mock']);
    assert.equal(await h.invoke('app:pendingBass', { ...PENDING, before: 'Old', way }), true);
    assert.equal(h.win.close(), false);
    await settle();
    assert.equal(h.calls.box.at(-1).detail, detail, way);
    assert.equal(h.calls.box.at(-1).message, 'Bassy is your Bass sound now. Your Orba may start with it next time.');
    assert.deepEqual(h.calls.box.at(-1).buttons, ['Go back to the app', 'Close, and decide next time']);
  }
  // P1 (B2): the setup's two ways back (Setup 4, Setup 5) are gone: refused like any other.
  for (const way of ['somewhere', 'firstTime', 'answerFirst']) {
    const k = await loadMain(['--mock']);
    await assert.rejects(k.invoke('app:pendingBass', { ...PENDING, way }), /^Error: refused: /, way);
    assert.equal(k.win.close(), true, 'a refused record sets nothing');
  }
});

// Own sounds for Lead and Chord (ownparts.js): the close question names the part of the sound that is not kept yet,
// and says so when it is the first sound of that part from this app.
test('main.js: the close question names the Lead or the Chord, and the first one of its part', async () => {
  const LEAD = { id: `Wob_${'b'.repeat(32)}`, title: 'Wob', before: 'Orba 2 Lead' };
  const cases = [
    [{ ...LEAD, part: 'lead' }, 'Wob is your Lead sound now. Your Orba may start with it next time.', 'To put Orba 2 Lead back, go back to the app and press Put Orba 2 Lead back.'],
    [{ ...LEAD, part: 'lead', way: 'stock' }, 'Wob is your Lead sound now. Your Orba may start with it next time.', 'To change it, go back to the app and press Use the stock Lead now.'],
    [{ ...LEAD, part: 'lead', first: true, way: 'stock' }, 'Wob is your Lead sound now. Your Orba may start with it next time.\nIt is the first Lead sound from this app on your Orba.', 'To change it, go back to the app and press Use the stock Lead now.'],
    [{ ...LEAD, before: 'Orba 2 Chord', part: 'chord', first: true }, 'Wob is your Chord sound now. Your Orba may start with it next time.\nIt is the first Chord sound from this app on your Orba.', 'To put Orba 2 Chord back, go back to the app and press Put Orba 2 Chord back.'],
    [{ ...LEAD, before: 'Orba 2 Chord', part: 'chord', way: 'stock' }, 'Wob is your Chord sound now. Your Orba may start with it next time.', 'To change it, go back to the app and press Use the stock Chord now.'],
    // F5: HEARD is on screen (no Put back there): the question asks for its answer
    [{ ...LEAD, part: 'lead', first: true, way: 'heard' }, 'Wob is your Lead sound now. Your Orba may start with it next time.\nIt is the first Lead sound from this app on your Orba.', 'Go back to the app and answer: do you hear Wob? Press Yes, I hear it, or No.'],
    // a Bass record, with or without part 'bass': the words it always had
    [{ ...PENDING, part: 'bass', way: 'stock' }, 'Bassy is your Bass sound now. Your Orba may start with it next time.', 'To change it, go back to the app and press Use the stock Bass now.'],
  ];
  for (const [rec, message, detail] of cases) {
    const h = await loadMain(['--mock']);
    assert.equal(await h.invoke('app:pendingBass', rec), true);
    assert.equal(h.win.close(), false);
    await settle();
    assert.deepEqual(h.calls.box.at(-1), {
      type: 'warning', title: 'Orba 2 Studio', message, detail,
      buttons: ['Go back to the app', 'Close, and decide next time'], defaultId: 0, cancelId: 0, noLink: true,
    }, JSON.stringify(rec));
    assert.deepEqual(h.calls.sent, [['app:showPutBack']]);
  }
  // refused like any other bad record: another part, a first that is not true or false, a first Bass
  for (const bad of [{ ...LEAD, part: 'drum' }, { ...LEAD, part: 'lead', first: 'yes' }, { ...PENDING, first: true }, { ...LEAD, part: 'lead', way: 'heard' }, { ...PENDING, way: 'heard' }]) {
    const k = await loadMain(['--mock']);
    await assert.rejects(k.invoke('app:pendingBass', bad), /^Error: refused: /, JSON.stringify(bad));
    assert.equal(k.win.close(), true, 'a refused record sets nothing');
  }
});

// P1 (5.1): a simulated run never lists this PC's own Connect sounds; with --mock-connect the page hands
// main MockConn1, which the library then serves from memory as a Connect (user) Bass sound.
test('main.js P1 (5.1): a simulated run leaves out the user folders; MockConn1 only with --mock --mock-connect, served from memory', async () => {
  const { mockConnectSound } = await import('../src/core/mockconnect.js');
  const mc = mockConnectSound();
  const handed = { presetName: mc.presetName, presetBytes: mc.presetBytes, samples: Object.fromEntries(mc.samples) };
  // A real (not simulated) run lists the user folders (present or not); nothing stand-in.
  const real = await loadMain([]);
  assert.ok((await real.invoke('library:scan')).roots.some(r => r.kind === 'user'), 'a real run reads the user folders');
  await assert.rejects(real.invoke('library:mockConnect', handed), /^Error: refused: /);
  // A simulated run without --mock-connect: no user folder, and the stand-in is refused.
  const plain = await loadMain(['--mock']);
  const s0 = await plain.invoke('library:scan');
  assert.deepEqual(s0.roots.filter(r => r.kind === 'user'), [], 'no user folder in a simulated run');
  assert.ok(s0.presets.every(p => p.source !== 'user'), 'no Connect sound of this PC');
  await assert.rejects(plain.invoke('library:mockConnect', handed), /^Error: refused: only a simulated run with --mock-connect/);
  assert.equal(await plain.invoke('library:readPresetBytes', 'bass', mc.presetName), null);
  // --mock --mock-connect=pc: MockConn1 is listed as a user Bass sound and read from memory, byte for byte.
  const h = await loadMain(['--mock', '--mock-connect=pc']);
  await assert.rejects(h.invokeFrom(99, 'library:mockConnect', handed), /not allowed from this window/);
  assert.equal((await h.invoke('library:scan')).presets.some(p => p.fileName === mc.presetName), false, 'not before the page hands it over');
  assert.equal(await h.invoke('library:mockConnect', handed), true);
  const s = await h.invoke('library:scan');
  assert.deepEqual(s.roots.filter(r => r.kind === 'user'), [], 'still no user folder');
  const listed = s.presets.filter(p => p.source === 'user');
  assert.equal(listed.length, 1, 'only MockConn1');
  assert.equal(listed[0].part, 'bass');
  const got = await h.invoke('library:readPresetBytes', 'bass', mc.presetName);
  assert.equal(got.root, 'user');
  assert.deepEqual([...got.bytes], [...mc.presetBytes]);
  assert.equal(await h.invoke('library:readPreset', 'bass', mc.presetName), Buffer.from(mc.presetBytes).toString('latin1'));
  assert.equal(await h.invoke('library:readPresetBytes', 'lead', mc.presetName), null, 'a Bass sound only');
  for (const [name, bytes] of mc.samples) {
    const w = await h.invoke('library:readUserSampleBytes', mc.poolFolder, name);
    assert.deepEqual([w.root, w.bytes.length], ['user', bytes.length], name);
    assert.ok(Buffer.from(bytes).equals(w.bytes), name);
  }
  assert.equal(await h.invoke('library:readUserSampleBytes', mc.poolFolder, `Other_${'0'.repeat(32)}.wav`), null);
  // Refused: anything that is not a Connect-named Bass sound with one pool folder and its sound files.
  for (const [what, bad] of Object.entries({
    'no name': { ...handed, presetName: '' }, 'a path': { ...handed, presetName: `../${mc.presetName}` },
    'no bytes': { ...handed, presetBytes: new Uint8Array(0) }, 'no pool': { ...handed, presetBytes: Buffer.from('<Preset/>') },
    'no sound files': { ...handed, samples: {} }, 'a bad file name': { ...handed, samples: { 'x.wav': new Uint8Array(4) } },
  })) await assert.rejects(h.invoke('library:mockConnect', bad), /^Error: refused: /, what);
  assert.deepEqual([...(await h.invoke('library:readPresetBytes', 'bass', mc.presetName)).bytes], [...mc.presetBytes], 'a refusal keeps the one handed over');
});

// ---- M1: the file list (audio:list / audio:openListed); the page gets tokens, never a path ----------
const NOT_LISTED = /^This file is no longer in the list\. Press its folder again\.$/;
const NOT_OFFERED = /^That folder is not offered here\.$/;
const plainly = re => err => { assert.match(err.message, re); return true; };
// J2: a row the list cannot read comes back as a refusal with its code (a thrown error would reach the page as words only).
const NOT_LISTED_REFUSAL = { refused: { code: 'notListed', text: 'This file is no longer in the list. Press its folder again.' } };
/** A 16-bit mono 48 kHz PCM WAV of `seconds` (a quiet ramp). */
function wavOf(seconds) {
  const data = Math.round(seconds * 48000) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8, 'latin1');
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(data, 40);
  for (let i = 44; i + 1 < b.length; i += 2) b.writeInt16LE(((i % 400) - 200) * 20, i);
  return b;
}
const putFile = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; };
/** Everything written to stdout and stderr while fn runs (still passed through). */
async function heard(fn) {
  const said = [], out = process.stdout.write, err = process.stderr.write;
  process.stdout.write = function (c, ...a) { said.push(String(c)); return out.call(this, c, ...a); };
  process.stderr.write = function (c, ...a) { said.push(String(c)); return err.call(this, c, ...a); };
  try { await fn(); } finally { process.stdout.write = out; process.stderr.write = err; }
  return said.join('');
}

test('main.js M1: audio:list lists one offered folder with a token per file and no path; audio:openListed reads it by its token', async () => {
  // Not simulated, so the folders are really read; the stand-in electron's folders are all in a temp folder.
  const h = await loadMain([]);
  const toadd = path.join(h.paths.documents, 'Orba 2 Studio', 'Sounds to add');
  const downloads = h.paths.downloads ?? path.join(h.temp, 'downloads');
  const deep = putFile(path.join(toadd, 'Deep Sub 01.wav'), wavOf(1.5));
  putFile(path.join(toadd, 'orba', 'Sub 02.wav'), wavOf(0.5));
  putFile(path.join(toadd, 'notes.txt'), 'x'.repeat(2000));
  const mp3 = putFile(path.join(downloads, 'Bass line.mp3'), Buffer.alloc(3000, 9));
  putFile(path.join(downloads, 'Big.m4a'), Buffer.alloc(0));
  fs.truncateSync(path.join(downloads, 'Big.m4a'), 16 * MB + 1);
  const before = snapshot(h.temp);
  const said = await heard(async () => {
    const a = await h.invoke('audio:list', 'toadd');
    assert.deepEqual([a.key, a.skippedBig, a.truncated, a.files.length], ['toadd', 0, false, 2]);
    for (const f of a.files) {
      assert.deepEqual(Object.keys(f), ['token', 'name', 'where', 'size', 'mtimeMs', 'ext', 'seconds']);
      assert.match(f.token, /^[0-9a-f]{16}$/);
    }
    assert.notEqual(a.files[0].token, a.files[1].token);
    const byName = Object.fromEntries(a.files.map(f => [f.name, f]));
    assert.deepEqual({ ...byName['Deep Sub 01'], token: null, mtimeMs: null },
      { token: null, name: 'Deep Sub 01', where: 'Sounds to add', size: fs.statSync(deep).size, mtimeMs: null, ext: 'wav', seconds: 1.5 });
    assert.equal(byName['Deep Sub 01'].mtimeMs, fs.statSync(deep).mtimeMs);
    assert.deepEqual([byName['Sub 02'].where, byName['Sub 02'].seconds], ['Sounds to add › orba', 0.5]);
    const text = JSON.stringify(a);
    assert.ok(!text.includes(h.temp) && !text.includes(JSON.stringify(h.temp).slice(1, -1)), 'no path');
    assert.doesNotMatch(text, /\\|[A-Za-z]:\/|Orba 2 Studio/, 'no path in any form');
    // the token opens that file, with the Windows window's checks
    const got = await h.invoke('audio:openListed', byName['Deep Sub 01'].token);
    assert.deepEqual([got.name, got.size], ['Deep Sub 01.wav', fs.statSync(deep).size]);
    assert.ok(got.bytes instanceof Uint8Array && Buffer.from(got.bytes).equals(fs.readFileSync(deep)));
    for (const bad of [null, undefined, 5, {}, [byName['Deep Sub 01'].token], '', 'nope', byName['Deep Sub 01'].token.toUpperCase()]) {
      assert.deepEqual(await h.invoke('audio:openListed', bad), NOT_LISTED_REFUSAL, String(bad));
    }
    // a file gone since the listing: the plain message, no path
    const gone = byName['Sub 02'].token;
    fs.rmSync(path.join(toadd, 'orba', 'Sub 02.wav'));
    const goneRes = await h.invoke('audio:openListed', gone);
    assert.deepEqual(goneRes, { refused: { code: 'gone', text: 'This file could not be opened.' } }, 'not there any more: the page lists the folder again');
    assert.ok(!JSON.stringify(goneRes).includes(h.temp));
    putFile(path.join(toadd, 'orba', 'Sub 02.wav'), wavOf(0.5));
    // another folder: the newest listing only, so the first folder's tokens no longer open
    const d = await h.invoke('audio:list', 'downloads');
    assert.deepEqual([d.key, d.skippedBig, d.truncated], ['downloads', 1, false], 'Big.m4a is over 16 MB');
    assert.deepEqual(d.files.map(f => [f.name, f.ext, f.where, f.seconds]), [['Bass line', 'mp3', 'Downloads', null]]);
    assert.deepEqual(await h.invoke('audio:openListed', byName['Deep Sub 01'].token), NOT_LISTED_REFUSAL);
    assert.equal((await h.invoke('audio:openListed', d.files[0].token)).size, fs.statSync(mp3).size);
    // a folder that is not offered (or not a name at all) is refused and leaves the listing as it was
    for (const bad of ['nope', 'TOADD', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty', ['toadd'], null, undefined, 5, { key: 'toadd' }]) {
      await assert.rejects(h.invoke('audio:list', bad), plainly(NOT_OFFERED), String(JSON.stringify(bad)));
    }
    assert.equal((await h.invoke('audio:openListed', d.files[0].token)).name, 'Bass line.mp3');
    // a folder that is not there: an empty list (and the old tokens are gone)
    assert.deepEqual(await h.invoke('audio:list', 'music'), { key: 'music', skippedBig: 0, truncated: false, files: [] });
    assert.deepEqual(await h.invoke('audio:openListed', d.files[0].token), NOT_LISTED_REFUSAL);
    // two presses close together: only the newer listing's tokens open, whichever finishes first
    const [older, newer] = await Promise.all([h.invoke('audio:list', 'toadd'), h.invoke('audio:list', 'downloads')]);
    assert.equal(older.files.length, 2);
    assert.deepEqual(await h.invoke('audio:openListed', older.files[0].token), NOT_LISTED_REFUSAL);
    assert.equal((await h.invoke('audio:openListed', newer.files[0].token)).name, 'Bass line.mp3');
    // only the main window
    await assert.rejects(h.invokeFrom(99, 'audio:list', 'toadd'), /not allowed from this window/);
    await assert.rejects(h.invokeFrom(99, 'audio:openListed', newer.files[0].token), /not allowed from this window/);
  });
  assert.ok(!said.includes(h.temp) && !/Deep Sub|Sub 02|Bass line|Sounds to add/.test(said), 'no name or path was logged');
  const after = snapshot(h.temp);
  for (const [k, v] of Object.entries(before)) if (!k.includes('Sub 02')) assert.equal(after[k], v, `${k} unchanged`);
  assert.deepEqual(Object.keys(after).filter(k => !(k in before)), [], 'nothing new on disk: the list never makes a folder');
});

test('main.js M1 --mock: audio:list never reads a folder, and audio:openListed opens nothing', async () => {
  const h = await loadMain(['--mock']);
  putFile(path.join(h.temp, 'downloads', 'Real file.wav'), wavOf(1));
  putFile(path.join(h.paths.userData, 'Documents', 'Orba 2 Studio', 'Sounds to add', 'Sim.wav'), wavOf(1));
  const realFsp = require('node:fs/promises');
  const opendir = realFsp.opendir;
  let reads = 0;
  realFsp.opendir = (...a) => { reads++; return opendir(...a); };
  try {
    for (const key of ['toadd', 'downloads', 'documents', 'music', 'desktop']) {
      assert.deepEqual(await h.invoke('audio:list', key), { key, files: [], skippedBig: 0, truncated: false }, key);
    }
    await assert.rejects(h.invoke('audio:list', 'nope'), plainly(NOT_OFFERED));
    assert.deepEqual(await h.invoke('audio:openListed', '0123456789abcdef'), NOT_LISTED_REFUSAL);
  } finally { realFsp.opendir = opendir; }
  assert.equal(reads, 0, 'no folder was read (the page uses MOCK_LISTING)');
});

// ---- P4b2b (P4B-PLAN 2.13, 2.15 M1-M8; SPEC 6.5 D11): the close while a sound is being removed -------------------
// The page's busy note is { text, kind: 'removing', title }. "Close anyway" keeps the window open, sends app:stopRemove
// once, and the window closes (or reloads) on app:closeReady or after 30 s, whichever comes first.
const REMOVING = Object.freeze({ text: 'Removing Bass1', kind: 'removing', title: 'Bass1' });
const REMOVE_BOX = Object.freeze({
  type: 'warning', title: 'Orba 2 Studio', message: 'Close the app while it removes Bass1?',
  detail: 'The app stops after the file it is deleting now. Some files may stay on your Orba. The next start offers to check them.',
  buttons: ['Keep it open', 'Close anyway'], defaultId: 0, cancelId: 0, noLink: true,
});
const KEEP_OPEN = 0, CLOSE_ANYWAY = 1;
/** A will-prevent-unload as Electron sends it: the page asked to stay; preventDefault lets the unload go. */
const unloadAsked = h => { const e = { prevented: false, preventDefault() { this.prevented = true; } }; h.win.webContents.emit('will-prevent-unload', e); return e; };
/** The 30 s timer on a stand-in clock (no test waits for it, and none is left running). */
const mockClock = t => t.mock.timers.enable({ apis: ['setTimeout'] });
/** main.js with a remove's busy note, closed once with "Close anyway": the close waits. */
async function closingWhileRemoving() {
  const h = await loadMain(['--mock']);
  assert.equal(await h.invoke('app:busy', REMOVING), true);
  h.answers.boxSync.push(CLOSE_ANYWAY);
  assert.equal(h.win.close(), false, 'the close waits for the remove to stop');
  assert.deepEqual(h.calls.sent, [['app:stopRemove']]);
  return h;
}

test('P4b2b M1 main.js app:busy: text, null or the remove’s { text, kind, title }; an unknown kind, a text that is not text and odd fields are refused and change nothing; null clears the kind', async t => {
  mockClock(t);
  const h = await loadMain(['--mock']);
  await assert.rejects(h.invokeFrom(99, 'app:busy', REMOVING), /not allowed from this window/);
  assert.equal(await h.invoke('app:busy', REMOVING), true);
  h.answers.boxSync.push(KEEP_OPEN);
  assert.equal(h.win.close(), false);
  assert.deepEqual(h.calls.boxSync.at(-1), REMOVE_BOX, 'the object form is the remove’s note');
  // Refused, each with its own words; the note stays the remove’s.
  for (const [bad, re] of [
    [{ text: 'Removing Bass1', kind: 'sending', title: 'Bass1' }, /^Error: busy kind is not known$/], [{ text: 'Removing Bass1' }, /^Error: busy kind is not known$/],
    [{ text: 'Removing Bass1', kind: 'Removing' }, /^Error: busy kind is not known$/], [{ text: 'x', kind: '__proto__' }, /^Error: busy kind is not known$/],
    [{ text: 5, kind: 'removing' }, /^Error: busy text must be text or null$/], [{ text: null, kind: 'removing' }, /^Error: busy text must be text or null$/],
    [{ kind: 'removing', title: 'Bass1' }, /^Error: busy text must be text or null$/], [{ text: ['Removing'], kind: 'removing' }, /^Error: busy text must be text or null$/],
    [{ text: 'Removing Bass1', kind: 'removing', title: 5 }, /^Error: busy title must be text$/], [{ text: 'Removing Bass1', kind: 'removing', title: {} }, /^Error: busy title must be text$/],
    [{ text: 'Removing Bass1', kind: 'removing', title: 'Bass1', why: 'x' }, /^Error: busy note has fields that are not known$/],
    [{ text: ' \u0007 ', kind: 'removing', title: 'Bass1' }, /^Error: busy note needs its text$/],
    [5, /^Error: busy text must be text or null$/], [true, /^Error: busy text must be text or null$/], [['Removing Bass1'], /^Error: busy text must be text or null$/],
  ]) await assert.rejects(h.invoke('app:busy', bad), re, JSON.stringify(bad));
  h.answers.boxSync.push(KEEP_OPEN);
  assert.equal(h.win.close(), false);
  assert.deepEqual(h.calls.boxSync.at(-1), REMOVE_BOX, 'a refused note changed nothing');
  // The title: control characters become spaces, at most 60 characters; none or empty: "a sound".
  await h.invoke('app:busy', { text: 'Removing X', kind: 'removing', title: `Ba\u0007ss\n1${'x'.repeat(80)}` });
  h.answers.boxSync.push(KEEP_OPEN);
  h.win.close();
  assert.equal(h.calls.boxSync.at(-1).message, `Close the app while it removes ${`Ba ss 1${'x'.repeat(80)}`.slice(0, 60)}?`);
  for (const note of [{ text: 'Removing X', kind: 'removing' }, { text: 'Removing X', kind: 'removing', title: ' \n ' }, { text: 'Removing X', kind: 'removing', title: null }]) {
    await h.invoke('app:busy', note);
    h.answers.boxSync.push(KEEP_OPEN);
    h.win.close();
    assert.equal(h.calls.boxSync.at(-1).message, 'Close the app while it removes a sound?', JSON.stringify(note));
  }
  // Text clears the kind and the title: today’s question again.
  assert.equal(await h.invoke('app:busy', 'Sending Bassy to the Orba'), true);
  h.answers.boxSync.push(1);   // No
  assert.equal(h.win.close(), false);
  assert.match(h.calls.boxSync.at(-1).message, /^A sound is still being sent to the Orba\./);
  assert.deepEqual(h.calls.boxSync.at(-1).buttons, ['Yes, close anyway', 'No']);
  // null clears the kind: nothing is asked and the window closes.
  await h.invoke('app:busy', REMOVING);
  assert.equal(await h.invoke('app:busy', null), false);
  const asked = h.calls.boxSync.length;
  assert.equal(h.win.close(), true, 'nothing busy: the window just closes');
  assert.equal(h.calls.boxSync.length, asked, 'nothing asked');
  assert.deepEqual(h.calls.sent, [], 'no stop was ever sent');
  // A note that cleans to nothing clears the kind too.
  const g = await loadMain(['--mock']);
  await g.invoke('app:busy', REMOVING);
  assert.equal(await g.invoke('app:busy', ' \u0000 '), false);
  assert.equal(g.win.close(), true);
  assert.deepEqual([g.calls.boxSync.length, g.calls.sent.length], [0, 0]);
});

test('P4b2b M2 main.js: a close while removing asks the remove question; Keep it open keeps the window and sends nothing; Close anyway calls the close off, sends app:stopRemove once and asks once', async t => {
  mockClock(t);
  const h = await loadMain(['--mock']);
  await h.invoke('app:busy', REMOVING);
  h.answers.boxSync.push(KEEP_OPEN);
  assert.equal(h.win.close(), false);
  assert.deepEqual(h.calls.boxSync, [REMOVE_BOX], 'the message, the detail, the buttons, and Keep it open is the default (Enter and Esc)');
  assert.deepEqual(h.calls.sent, [], 'Keep it open sends nothing');
  assert.equal(h.win.isDestroyed(), false);
  h.answers.boxSync.push(CLOSE_ANYWAY);
  assert.equal(h.win.close(), false, 'Close anyway: the close is called off until the remove has stopped');
  assert.deepEqual(h.calls.sent, [['app:stopRemove']]);
  assert.equal(h.win.isDestroyed(), false);
  for (let i = 0; i < 3; i++) assert.equal(h.win.close(), false, 'another close waits too');
  assert.equal(h.calls.boxSync.length, 2, 'asked once: the remove is stopping');
  assert.deepEqual(h.calls.sent, [['app:stopRemove']], 'sent once');
  // A reload asked meanwhile asks nothing either, and the page stays.
  assert.equal(unloadAsked(h).prevented, false);
  assert.equal(h.calls.boxSync.length, 2);
  // The report is refused while it removes (as for any transfer).
  await assert.rejects(h.invoke('report:save', { files: [{ name: 'a.txt', text: 'x' }] }), /^Error: refused: a transfer is running/);
  // A loaded sound not kept yet does not ask its own question under a remove.
  await h.invoke('app:pendingBass', PENDING);
  assert.equal(h.win.close(), false);
  assert.deepEqual([h.calls.boxSync.length, h.calls.box.length], [2, 0]);
});

test('P4b2b M3 main.js: app:closeReady closes the window after Close anyway; with no close waiting it does nothing; only the main window may say it', async t => {
  mockClock(t);
  const h = await closingWhileRemoving();
  await assert.rejects(h.invokeFrom(99, 'app:closeReady'), /not allowed from this window/);
  assert.equal(h.win.isDestroyed(), false);
  assert.equal(await h.invoke('app:closeReady'), true);
  assert.equal(h.win.isDestroyed(), true, 'closed');
  assert.equal(h.calls.boxSync.length, 1, 'asked nothing more');
  assert.equal(h.calls.reload, undefined);
  // Nothing waits: closeReady changes nothing (the page also says it when a stop came with nothing running).
  const g = await loadMain(['--mock']);
  assert.equal(await g.invoke('app:closeReady'), false);
  await g.invoke('app:busy', REMOVING);
  assert.equal(await g.invoke('app:closeReady'), false, 'busy, but no close was asked');
  assert.equal(g.win.isDestroyed(), false);
  g.answers.boxSync.push(KEEP_OPEN);
  g.win.close();
  assert.equal(await g.invoke('app:closeReady'), false, 'Keep it open: nothing waits');
  assert.equal(g.win.isDestroyed(), false);
  // After the close, the closed window can say nothing more.
  await assert.rejects(h.invoke('app:closeReady'), /not allowed from this window/);
});

test('P4b2b M4 main.js: with no closeReady the window is still open at 29 999 ms and closed at 30 000 ms, also while the note still says removing', async t => {
  mockClock(t);
  const h = await closingWhileRemoving();
  t.mock.timers.tick(29999);
  assert.equal(h.win.isDestroyed(), false, 'open at 29 999 ms');
  t.mock.timers.tick(1);
  assert.equal(h.win.isDestroyed(), true, 'closed at 30 000 ms');
  assert.equal(h.calls.boxSync.length, 1, 'asked nothing more');
  // closeReady first: the timer is gone (nothing closes twice, nothing more is asked).
  const g = await closingWhileRemoving();
  assert.equal(await g.invoke('app:closeReady'), true);
  assert.equal(g.win.isDestroyed(), true);
  t.mock.timers.tick(30000);
  assert.equal(g.calls.boxSync.length, 1);
});

test('P4b2b M5 main.js: will-prevent-unload while removing is not let go: it asks and sends app:stopRemove; then closeReady reloads once, and the page’s own stay is let go', async t => {
  mockClock(t);
  const h = await loadMain(['--mock']);
  await h.invoke('app:busy', REMOVING);
  // Keep it open: the page stays, nothing is sent.
  h.answers.boxSync.push(KEEP_OPEN);
  assert.equal(unloadAsked(h).prevented, false, 'the page stays');
  assert.deepEqual([h.calls.boxSync, h.calls.sent, h.calls.reload], [[REMOVE_BOX], [], undefined]);
  // Close anyway: the page still stays until the remove has stopped.
  h.answers.boxSync.push(CLOSE_ANYWAY);
  assert.equal(unloadAsked(h).prevented, false, 'not let go: the remove stops first');
  assert.deepEqual(h.calls.sent, [['app:stopRemove']]);
  assert.equal(unloadAsked(h).prevented, false);
  assert.equal(h.win.close(), false, 'a close meanwhile waits too');
  assert.equal(h.calls.boxSync.length, 2, 'asked once');
  assert.equal(h.calls.reload, undefined);
  await h.invoke('app:busy', null);   // the run's end records are written, then its note is cleared
  assert.equal(await h.invoke('app:closeReady'), true);
  assert.equal(h.calls.reload, 1, 'reloaded once');
  assert.equal(h.win.isDestroyed(), false, 'a reload, not a close');
  assert.equal(unloadAsked(h).prevented, true, 'the reload’s own stay is let go (asked already)');
  h.win.webContents.emit('did-navigate');
  t.mock.timers.tick(30000);
  assert.equal(h.calls.reload, 1, 'no second reload from the timer');
  assert.equal(h.win.isDestroyed(), false);
  assert.equal(h.calls.boxSync.length, 2);
  // The timer reloads too.
  const g = await loadMain(['--mock']);
  await g.invoke('app:busy', REMOVING);
  g.answers.boxSync.push(CLOSE_ANYWAY);
  unloadAsked(g);
  t.mock.timers.tick(29999);
  assert.equal(g.calls.reload, undefined);
  t.mock.timers.tick(1);
  assert.equal(g.calls.reload, 1);
  assert.equal(unloadAsked(g).prevented, true, 'the page still running its remove is let go after 30 s');
});

test('P4b2b M6 main.js: any other busy note keeps today’s question; Yes closes at once, and app:stopRemove is never sent', async t => {
  mockClock(t);
  for (const busy of ['Sending Bassy to the Orba', 'Checking Bass1 on the Orba', 'Listing what is left of Bass1', 'Removing Bass1']) {
    const h = await loadMain(['--mock']);
    await h.invoke('app:busy', busy);   // text, not the remove's object: no remove question
    h.answers.boxSync.push(0);   // Yes, close anyway
    assert.equal(h.win.close(), true, busy);
    assert.deepEqual(h.calls.boxSync.map(o => [o.buttons, o.defaultId, o.cancelId]), [[['Yes, close anyway', 'No'], 1, 1]], busy);
    assert.deepEqual(h.calls.sent, [], busy);
    const g = await loadMain(['--mock']);
    await g.invoke('app:busy', busy);
    g.answers.boxSync.push(0);
    assert.equal(unloadAsked(g).prevented, true, `${busy}: a reload is let go at once`);
    assert.deepEqual(g.calls.sent, [], busy);
  }
});

test('P4b2b M7 main.js: the note cleared while a close waits keeps it waiting until closeReady (or 30 s), so the run’s writes after it are never cut off', async t => {
  mockClock(t);
  const h = await closingWhileRemoving();
  assert.equal(await h.invoke('app:busy', null), false);
  assert.equal(h.win.isDestroyed(), false, 'still open: closeReady comes after the records');
  assert.equal(h.win.close(), false, 'a close now still waits');
  await h.invoke('app:pendingBass', PENDING);
  assert.equal(h.win.close(), false);
  assert.equal(unloadAsked(h).prevented, false, 'and a reload');
  assert.deepEqual([h.calls.boxSync.length, h.calls.box.length, h.calls.sent.length], [1, 0, 1], 'nothing more asked or sent');
  t.mock.timers.tick(29999);
  assert.equal(h.win.isDestroyed(), false);
  assert.equal(await h.invoke('app:closeReady'), true);
  assert.equal(h.win.isDestroyed(), true);
  // With no closeReady, the timer still closes it.
  const g = await closingWhileRemoving();
  await g.invoke('app:busy', null);
  t.mock.timers.tick(30000);
  assert.equal(g.win.isDestroyed(), true);
  // Another busy note meanwhile (a later job) does not end the wait either.
  const k = await closingWhileRemoving();
  await k.invoke('app:busy', 'Listing what is left of Bass1');
  assert.equal(k.win.close(), false);
  assert.equal(k.calls.boxSync.length, 1);
  assert.equal(await k.invoke('app:closeReady'), true);
  assert.equal(k.win.isDestroyed(), true);
});

test('P4b2b M8 main.js: a crashed or reloaded page ends a close that waits: nothing closes at 30 s, and the next close asks nothing', async t => {
  mockClock(t);
  for (const ev of ['render-process-gone', 'did-navigate']) {
    const h = await closingWhileRemoving();
    h.win.webContents.emit(ev);
    t.mock.timers.tick(30000);
    assert.equal(h.win.isDestroyed(), false, `${ev}: the timer was cleared`);
    assert.equal(await h.invoke('app:closeReady'), false, `${ev}: nothing waits`);
    assert.equal(h.win.isDestroyed(), false);
    assert.equal(h.win.close(), true, `${ev}: nothing busy: the next close goes at once`);
    assert.equal(h.calls.boxSync.length, 1, `${ev}: asked nothing`);
  }
  // A closed window clears it too: the timer never acts on it.
  const g = await closingWhileRemoving();
  await g.invoke('app:closeReady');
  t.mock.timers.tick(30000);
  assert.deepEqual([g.win.isDestroyed(), g.calls.reload], [true, undefined]);
});

test('P4b2b M9 main.js: the timer of a close that ended (closeReady, a crashed or reloaded page) never ends a later close early', async t => {
  mockClock(t);
  for (const end of ['closeReady', 'render-process-gone', 'did-navigate']) {
    const h = await loadMain(['--mock']);
    await h.invoke('app:busy', REMOVING);
    h.answers.boxSync.push(CLOSE_ANYWAY);
    unloadAsked(h);   // a reload asked during a remove, at 0 ms
    t.mock.timers.tick(10000);
    if (end === 'closeReady') { await h.invoke('app:busy', null); assert.equal(await h.invoke('app:closeReady'), true, end); } else h.win.webContents.emit(end);
    h.win.webContents.emit('did-navigate');   // the new page
    await h.invoke('app:busy', REMOVING);   // and a new remove
    h.answers.boxSync.push(CLOSE_ANYWAY);
    assert.equal(h.win.close(), false, `${end}: a new close at 10 000 ms waits`);
    t.mock.timers.tick(20000);
    assert.equal(h.win.isDestroyed(), false, `${end}: the first close's timer (30 000 ms) did not end the second`);
    t.mock.timers.tick(9999);
    assert.equal(h.win.isDestroyed(), false, end);
    t.mock.timers.tick(1);
    assert.equal(h.win.isDestroyed(), true, `${end}: the second close's own 30 s`);
    assert.equal(h.calls.reload ?? 0, end === 'closeReady' ? 1 : 0, end);
  }
});

test('P4b2b preload.js: closeReady calls app:closeReady; onStopRemove gets app:stopRemove with no event and unsubscribes; setBusy passes the remove’s note as it is', () => {
  const invoked = [], listeners = new Map();
  let host = null;
  const fake = {
    contextBridge: { exposeInMainWorld: (name, api) => { assert.equal(name, 'host'); host = api; } },
    ipcRenderer: {
      invoke: (ch, ...a) => { invoked.push([ch, ...a]); return Promise.resolve(null); },
      send() {},
      on: (ch, fn) => { (listeners.get(ch) ?? listeners.set(ch, new Set()).get(ch)).add(fn); },
      removeListener: (ch, fn) => { listeners.get(ch)?.delete(fn); },
    },
  };
  const m = new Module(ELECTRON, null);
  m.filename = ELECTRON; m.loaded = true; m.exports = fake;
  require.cache[ELECTRON] = m;
  delete require.cache[require.resolve('../src/main/preload.js')];
  require('../src/main/preload.js');
  assert.ok(host);
  const note = { ...REMOVING };
  host.setBusy(note);
  host.setBusy(null);
  host.setBusy();
  host.closeReady();
  assert.deepEqual(invoked, [['app:busy', REMOVING], ['app:busy', null], ['app:busy', null], ['app:closeReady']]);
  assert.equal(invoked[0][1], note, 'the same object: main checks it');
  const got = [];
  const off = host.onStopRemove((...a) => got.push(a));
  assert.equal(listeners.get('app:stopRemove').size, 1);
  for (const fn of listeners.get('app:stopRemove')) fn({ sender: 'event' }, 'ignored');
  assert.deepEqual(got, [[]], 'the callback gets no event object');
  off();
  assert.equal(listeners.get('app:stopRemove').size, 0);
});

test('P5 (SPEC 6.7 C5): README.txt says "Sounds removed: {n}", counted from the page\'s own files; "not known" when they cannot tell', async () => {
  const { removedCount, readmeText } = require('../src/main/reports.js');
  const mine = list => ({ name: 'my-sounds.json', text: JSON.stringify(list) });
  const state = cs => ({ name: 'checks-and-orba.json', text: JSON.stringify({ at: 'x', connectSounds: cs }) });
  const app = (id, lastResult) => ({ id, manifest: { title: id, lastResult } });
  // Two sounds of this app removed (one sent again later is not: its record says so), one Connect sound removed.
  const files = [mine([app('A', 'removed'), app('B', 'on the Orba'), app('C', 'removed'), app('D', 'partly removed 9 of 10'), app('E', `removing ${AT.toISOString()}`)]),
    state({ 'X.artipreset': { lastResult: 'removed' }, 'Y.artipreset': { lastResult: 'partly removed 3 of 10' }, 'Z.artipreset': {} })];
  assert.equal(removedCount(files), 3);
  assert.equal(removedCount([mine([]), state({})]), 0);
  assert.equal(removedCount([mine([app('A', 'removed')]), { name: 'checks-and-orba.json', text: JSON.stringify({ at: 'x' }) }]), 1, 'no Connect records: only the app sounds');
  // Missing, cut (cap) or odd files: not known, never a guess.
  for (const [what, f] of [['no files', []], ['no my-sounds.json', [state({})]], ['no checks-and-orba.json', [mine([])]],
    ['my-sounds.json cut', [{ name: 'my-sounds.json', text: '[{"id":"A","manifest":{"lastRe' }, state({})]], ['the list could not be read', [mine([{ error: 'EIO' }]), state({})]],
    ['connectSounds not an object', [mine([]), state([1, 2])]], ['not a list', [{ name: 'my-sounds.json', text: '{}' }, state({})]]]) {
    assert.equal(removedCount(f), null, what);
  }
  assert.match(readmeText({ at: AT, written: [], skipped: [], removed: 3 }), /\r\nSounds removed: 3\r\n/);
  assert.match(readmeText({ at: AT, written: [], skipped: [], removed: null }), /\r\nSounds removed: not known\r\n/);
  assert.match(readmeText({ at: AT, written: [], skipped: [] }), /\r\nSounds removed: not known\r\n/);
  // saveReport counts from the page files it got, and the line stays plain.
  const x = makeInputs();
  const r = await saveReport({ root: x.root, files, transcriptsDir: x.tdir, transferStateFile: x.marker, versions: VERSIONS, now: () => AT });
  const readme = fs.readFileSync(path.join(r.dir, 'README.txt'), 'utf8');
  assert.ok(readme.includes('\r\nSounds removed: 3\r\n'), readme);
  assert.ok(readme.startsWith(`Orba 2 Studio problem report\r\nSaved on 30 November 2026 at 10:42 (UTC).\r\nSounds removed: 3\r\n\r\n`), readme);
  assert.doesNotMatch(readme, /preset|sample|transcript|Left out/i);
  const none = await saveReport({ root: path.join(x.base, 'none'), files: [], now: () => AT });
  assert.ok(fs.readFileSync(path.join(none.dir, 'README.txt'), 'utf8').includes('\r\nSounds removed: not known\r\n'));
});
