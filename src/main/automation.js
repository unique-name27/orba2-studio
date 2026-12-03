// Orba 2 Studio — automation bridge (main process).
// Lets things outside the main window run the same actions that keys and clicks run:
//   * Looper Remote: a small always-on-top, non-activating window of giant buttons.
//   * Single instance + "--do <actionId>" CLI relay (the desktop shortcuts use it).
//   * Named pipe \\.\pipe\orba2-studio: "do <actionId>", "status", "list" (one reply line each).
//   * Desktop shortcuts (.lnk) for a curated list of actions.
//   * Opt-in global hotkeys (F13–F24 and Ctrl+Alt+letter only).
// Safety: every command lands in the renderer's action registry with an external source
// (remote | cli | pipe | hotkey). The registry refuses danger / external:false actions for those
// sources, so erase-loop / erase-song can never be triggered from here. Nothing in this file talks
// to the Orba, builds SysEx or opens serial ports.
'use strict';
const { BrowserWindow, ipcMain, shell, screen, globalShortcut } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const nodeNet = require('node:net');   // Node's net (Electron's `net` is the HTTP client)
const { execFileSync, execFile } = require('node:child_process');

const ACTION_ID_RE = /^[A-Za-z][\w.-]{0,63}$/;
const REPLY_TIMEOUT_MS = 120000;   // "do" replies (the renderer may queue up to 15 s at start-up)
const QUERY_TIMEOUT_MS = 5000;
const MAX_QUEUE = 50;
const MAX_LINE = 1024;
const HOTKEY_RE = /^(F(1[3-9]|2[0-4])|Ctrl\+Alt\+[A-Z])$/;   // never F6–F12, Home, End, PageDown
const DEFAULT_HOTKEYS = {
  enabled: false,
  map: {
    F13: 'looper.recordToggle', F14: 'transport.play', F15: 'transport.pause', F16: 'looper.timedRecord',
    F17: 'tempo.tap', F18: 'capture.saveLast2', F19: 'panic',
  },
};
// Curated desktop shortcuts: name shown on the .lnk, action id passed with --do.
const SHORTCUTS = [
  { id: 'looper.recordToggle', name: 'Record or overdub' },
  { id: 'transport.play', name: 'Play' },
  { id: 'transport.pause', name: 'Pause' },
  { id: 'looper.timedRecord', name: 'Timed record' },
  { id: 'tempo.tap', name: 'Tap tempo' },
  { id: 'capture.saveLast2', name: 'Save last 2 minutes' },
  { id: 'panic', name: 'Stop all sound' },
  { id: 'remote.open', name: 'Open Looper Remote' },
];
const CORNERS = new Set(['topLeft', 'topRight', 'bottomLeft', 'bottomRight']);

/** Action ids from "--do <id>" / "--do=<id>" in an argv list. */
function parseDo(args) {
  const out = [];
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.startsWith('--do=')) out.push(a.slice(5));
    else if (a === '--do' && i + 1 < list.length) { out.push(list[i + 1]); i++; }
  }
  return out.filter(id => ACTION_ID_RE.test(id));
}

function argValue(args, name) {
  const hit = args.find(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return null;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
}

/** "f13" → "F13", "ctrl+alt+r" → "Ctrl+Alt+R"; anything else → null. */
function normalizeAccel(a) {
  const s = String(a || '').replace(/\s+/g, '');
  let m = /^f(\d{2})$/i.exec(s);
  if (m) return HOTKEY_RE.test(`F${m[1]}`) ? `F${m[1]}` : null;
  m = /^(?:ctrl|control)\+alt\+([a-z])$/i.exec(s) || /^alt\+(?:ctrl|control)\+([a-z])$/i.exec(s);
  if (m) return `Ctrl+Alt+${m[1].toUpperCase()}`;
  return null;
}

function cleanHotkeys(obj, rejected = []) {
  const out = { enabled: obj?.enabled === true, map: {} };
  const src = obj && obj.map && typeof obj.map === 'object' ? obj.map : DEFAULT_HOTKEYS.map;
  for (const [k, v] of Object.entries(src)) {
    const acc = normalizeAccel(k);
    if (acc && typeof v === 'string' && ACTION_ID_RE.test(v)) out.map[acc] = v;
    else rejected.push(String(k));
  }
  return out;
}

function readJson(file) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; }
}
function writeJson(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(obj, null, 2));
    fs.renameSync(file + '.tmp', file);
    return true;
  } catch { return false; }
}

const SELFTEST_PROBE = Object.freeze({ selftest: true });
/**
 * A self-test on the real Orba needs the Orba to itself (spec K10): the user's open Orba 2 Studio,
 * or another real self-test, would poll, resync and write on the same Orba, and with a multi-client
 * MIDI stack its replies could resolve this run's requests. So a real self-test takes the
 * single-instance lock: it is refused while the app (or another real self-test) holds it, and a copy
 * of the app started during the run cannot get in until the run ends. --mock runs stay parallel.
 * Returns { primary, refused } (refused: the reason, when the lock is held elsewhere).
 */
function claimSelftestLock(app, FLAGS) {
  if (!FLAGS.selftest || FLAGS.mock) return { primary: true, refused: null };
  if (app.requestSingleInstanceLock(SELFTEST_PROBE)) return { primary: true, refused: null };
  return { primary: false, refused: 'refused: Orba 2 Studio (or another self-test on the real Orba) is running; close it first, a self-test needs the Orba to itself (spec K10)' };
}

/**
 * Spec §4 / K10: a files-* self-test on the real Orba needs the Orba to itself, and Artiphon Connect
 * talks to it over its own serial port (COM4), which the single-instance lock cannot see. Refuse
 * while Connect runs; a check that cannot run is a refusal too. `list` is injectable for tests:
 * () => tasklist CSV text.
 */
const CONNECT_IMAGE = 'Artiphon Connect.exe';
const CONNECT_TASKLIST = ['/FI', `IMAGENAME eq ${CONNECT_IMAGE}`, '/NH', '/FO', 'CSV'];
const TASKLIST_OPTS = { encoding: 'utf8', windowsHide: true, timeout: 5000 };
const listsConnect = out => String(out).toLowerCase().includes(CONNECT_IMAGE.toLowerCase());
function connectCheck(FLAGS, list = () => execFileSync('tasklist', CONNECT_TASKLIST, TASKLIST_OPTS)) {
  if (!FLAGS.selftest || FLAGS.mock) return null;
  const names = String(FLAGS.selftest).split(',');
  if (!names.some(n => n.startsWith('files-'))) return null;
  let out;
  try { out = String(list()); } catch (e) { return `refused: could not check whether Artiphon Connect is running (${e.message}); a file test needs the Orba to itself (spec §4, K10)`; }
  if (listsConnect(out)) return 'refused: Artiphon Connect is running; close it first, a file test needs the Orba to itself (spec §4, K10)';
  return null;
}
/**
 * The same tasklist check for the running app (the Add sound screen asks before and during a sound
 * transfer, which takes minutes), without blocking the main process. Resolves true or false; rejects
 * when the check cannot run (the caller treats that as a refusal). `list` is injectable for tests:
 * async () => tasklist CSV text.
 */
async function isConnectRunning(list = () => new Promise((resolve, reject) => {
  execFile('tasklist', CONNECT_TASKLIST, TASKLIST_OPTS, (err, stdout) => (err ? reject(err) : resolve(stdout)));
})) {
  return listsConnect(await list());
}

/**
 * Wire everything up. Call once from main.js, before app.whenReady().
 * Returns { primary, refused } — when primary is false this copy only forwarded its --do command to
 * the running app and is quitting, or (refused set) it is a real self-test that must not run;
 * main.js must not create a window.
 */
function setup({ app, FLAGS, argv }) {
  const state = { primary: true, pipe: null, refused: null };
  const isolated = !!(FLAGS.mock || FLAGS.selftest || FLAGS.screenshot);   // test runs stay parallel
  if (FLAGS.selftest && !FLAGS.mock) {
    Object.assign(state, claimSelftestLock(app, FLAGS));
    if (!state.primary) return state;
    const connect = connectCheck(FLAGS);
    if (connect) { state.primary = false; state.refused = connect; return state; }
    app.on('second-instance', () => process.stdout.write('[automation] a copy of Orba 2 Studio was started during the self-test and was not let in\n'));
  }
  if (!isolated) {
    state.primary = app.requestSingleInstanceLock({ argv: process.argv.slice(1), cwd: process.cwd() });
    if (!state.primary) { app.quit(); return state; }
  }

  const testRun = !!(FLAGS.selftest || FLAGS.screenshot);
  const remoteShot = argValue(argv, 'remote-shot');   // test hook: --remote-shot=out/remote.png (with --screenshot)
  const userFile = name => path.join(app.getPath('userData'), name);
  const log = msg => { if (FLAGS.mock || testRun) process.stdout.write(`[automation] ${msg}\n`); };

  // ---- windows ----------------------------------------------------------------------------
  let mainWin = null;
  let remoteWin = null;
  let creatingRemote = false;
  let closingWithMain = false;
  const alive = w => !!w && !w.isDestroyed();
  const fromMain = e => alive(mainWin) && e.sender.id === mainWin.webContents.id;
  const fromRemote = e => alive(remoteWin) && e.sender.id === remoteWin.webContents.id;

  // ---- relay to the main window's bridge engine ----------------------------------------------
  let bridgeReady = false;
  let seq = 0;
  const queue = [];            // messages waiting for the bridge (start-up, reloads)
  const pending = new Map();   // rid -> { resolve, timer }
  let lastStatus = null;

  const settle = (rid, ok, message) => {
    const p = pending.get(rid);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(rid);
    p.resolve({ ok, message });
  };
  const deliver = msg => {
    if (bridgeReady && alive(mainWin)) { mainWin.webContents.send('action:run', msg); return; }
    queue.push(msg);
    while (queue.length > MAX_QUEUE) { const old = queue.shift(); settle(old.rid, false, 'dropped: too many commands while the app was starting'); }
  };
  /** Run an action in the main window. Resolves { ok, message }; never rejects. */
  function relay(id, source) {
    return new Promise(resolve => {
      if (!ACTION_ID_RE.test(String(id))) { resolve({ ok: false, message: `not an action id: ${String(id).slice(0, 80)}` }); return; }
      const rid = ++seq;
      const timer = setTimeout(() => settle(rid, false, 'no answer from the app in time (it may still be working on it)'), REPLY_TIMEOUT_MS);
      pending.set(rid, { resolve, timer });
      deliver({ id: String(id), source, rid });
    });
  }
  function query(what) {
    return new Promise(resolve => {
      if (!bridgeReady || !alive(mainWin)) { resolve({ ok: false, message: 'the app is still starting' }); return; }
      const rid = ++seq;
      const timer = setTimeout(() => settle(rid, false, 'the app did not answer'), QUERY_TIMEOUT_MS);
      pending.set(rid, { resolve, timer });
      mainWin.webContents.send('bridge:query', { rid, what });
    });
  }

  // CLI: this copy's own --do (app was not running) and later copies' --do (second-instance).
  for (const id of parseDo(argv)) relay(id, 'cli');
  if (state.primary && !isolated) {
    app.on('second-instance', (_e, argv2, _cwd, data) => {
      if (data?.selftest === true) return;   // a real self-test checking for this app: it refuses itself, nothing to do here
      const ids = parseDo(Array.isArray(data?.argv) ? data.argv : argv2);
      if (ids.length) { for (const id of ids) relay(id, 'cli'); return; }   // never steal focus for a command
      if (alive(mainWin)) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.show(); mainWin.focus(); }
    });
  }

  ipcMain.handle('bridge:ready', e => {
    if (!fromMain(e)) return [];
    bridgeReady = true;
    return queue.splice(0);
  });
  ipcMain.on('bridge:result', (e, rid, ok, message) => {
    if (!fromMain(e)) return;
    settle(Number(rid), !!ok, String(message ?? '').slice(0, 20000));
  });
  ipcMain.on('bridge:status', (e, obj) => {
    if (!fromMain(e) || !obj || typeof obj !== 'object') return;
    try { if (JSON.stringify(obj).length > 20000) return; } catch { return; }
    lastStatus = obj;
    if (alive(remoteWin)) remoteWin.webContents.send('remote:status', obj);
  });

  // ---- Looper Remote window -------------------------------------------------------------------
  const remoteFile = () => userFile('remote-window.json');
  let remoteCfg = readJson(remoteFile()) || {};
  const saveRemoteCfg = () => { if (!testRun) writeJson(remoteFile(), remoteCfg); };
  let boundsTimer = null;
  const saveBoundsSoon = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => { if (alive(remoteWin)) { remoteCfg = { ...remoteCfg, bounds: remoteWin.getBounds() }; saveRemoteCfg(); } }, 400);
  };
  const DEF_W = 440, DEF_H = 600, MIN_W = 320, MIN_H = 540;
  function usableBounds(b) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
    if (b && [b.x, b.y, b.width, b.height].every(Number.isFinite)) {
      const width = clamp(b.width, MIN_W, 2400), height = clamp(b.height, MIN_H, 2400);
      const wa = screen.getDisplayMatching({ x: Math.round(b.x), y: Math.round(b.y), width, height }).workArea;
      const ix = Math.min(b.x + width, wa.x + wa.width) - Math.max(b.x, wa.x);
      const iy = Math.min(b.y + height, wa.y + wa.height) - Math.max(b.y, wa.y);
      if (ix >= 160 && iy >= 120 && b.y >= wa.y - 8) return { x: Math.round(b.x), y: Math.round(b.y), width, height };
    }
    const wa = screen.getPrimaryDisplay().workArea;
    const height = Math.max(MIN_H, Math.min(DEF_H, wa.height - 48));
    return { width: DEF_W, height, x: wa.x + wa.width - DEF_W - 24, y: wa.y + 24 };
  }
  const notifyRemoteState = open => { if (alive(mainWin)) mainWin.webContents.send('remote:state', { open }); };

  function openRemote({ hidden = false } = {}) {
    if (alive(remoteWin)) {
      if (!hidden) { if (remoteWin.isMinimized()) remoteWin.restore(); remoteWin.showInactive(); }
      return remoteWin;
    }
    const b = usableBounds(remoteCfg.bounds);
    creatingRemote = true;
    try {
      remoteWin = new BrowserWindow({
        ...b, minWidth: MIN_W, minHeight: MIN_H,
        show: false, alwaysOnTop: true, focusable: false, resizable: true,
        maximizable: false, fullscreenable: false, minimizable: true,
        autoHideMenuBar: true, backgroundColor: '#121018', title: 'Looper Remote — Orba 2 Studio',
        webPreferences: {
          preload: path.join(__dirname, 'remote-preload.js'),   // window.orbaRemote only, not the host bridge
          contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false,
        },
      });
    } finally { creatingRemote = false; }
    const w = remoteWin;
    w.removeMenu();
    w.setAlwaysOnTop(true, 'floating');
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', ev => ev.preventDefault());
    w.webContents.on('will-redirect', ev => ev.preventDefault());
    w.on('page-title-updated', ev => ev.preventDefault());
    w.loadFile(path.join(__dirname, '..', 'renderer', 'remote.html'));
    if (!hidden) w.once('ready-to-show', () => { if (alive(w)) w.showInactive(); });   // never takes focus
    w.on('moved', saveBoundsSoon);
    w.on('resized', saveBoundsSoon);
    w.on('closed', () => {
      if (remoteWin === w) remoteWin = null;
      if (!closingWithMain && !hidden) { remoteCfg = { ...remoteCfg, open: false }; saveRemoteCfg(); }
      notifyRemoteState(false);
    });
    if (!hidden) { remoteCfg = { ...remoteCfg, open: true }; saveRemoteCfg(); }
    notifyRemoteState(true);
    return w;
  }
  function closeRemote() { if (alive(remoteWin)) remoteWin.close(); }
  function placeRemote(corner) {
    const w = openRemote();
    const b = w.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const m = 16;
    const x = /Left$/.test(corner) ? wa.x + m : wa.x + wa.width - b.width - m;
    const y = /^top/.test(corner) ? wa.y + m : wa.y + wa.height - b.height - m;
    w.setBounds({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height });
    saveBoundsSoon();
  }

  app.on('browser-window-created', (_e, w) => {
    if (creatingRemote || mainWin) return;   // the first other window is the main window
    mainWin = w;
    const wc = w.webContents;
    wc.on('did-start-loading', () => { bridgeReady = false; });
    wc.on('render-process-gone', () => { bridgeReady = false; });
    w.on('closed', () => {
      mainWin = null; bridgeReady = false;
      closingWithMain = true; closeRemote();   // the Remote cannot work without the main window
      for (const rid of [...pending.keys()]) settle(rid, false, 'the app window was closed');
    });
    if (FLAGS.selftest) return;
    if (typeof remoteShot === 'string' && FLAGS.screenshot) {
      wc.once('did-finish-load', () => {
        const rw = openRemote({ hidden: true });
        setTimeout(async () => {
          try {
            const img = await rw.capturePage();
            const out = path.resolve(remoteShot);
            await fsp.mkdir(path.dirname(out), { recursive: true });
            await fsp.writeFile(out, img.toPNG());
            process.stdout.write(`remote screenshot saved ${out}\n`);
          } catch (err) { process.stdout.write(`remote screenshot failed: ${err.message}\n`); }
        }, Math.max(900, (Number(FLAGS.wait) || 2500) - 600));
      });
    } else if (!testRun && remoteCfg.open) {
      wc.once('did-finish-load', () => openRemote());   // it was open when the app last closed
    }
  });

  ipcMain.on('remote:run', (e, id) => { if (fromRemote(e)) relay(String(id), 'remote'); });
  ipcMain.on('remote:hello', e => { if (fromRemote(e) && lastStatus) e.sender.send('remote:status', lastStatus); });
  ipcMain.handle('remote:open', e => { if (!fromMain(e)) return false; openRemote(); return true; });
  ipcMain.handle('remote:close', e => { if (!fromMain(e)) return false; closeRemote(); return true; });
  ipcMain.handle('remote:isOpen', () => alive(remoteWin));
  ipcMain.handle('remote:toggle', e => {
    if (!fromMain(e)) return alive(remoteWin);
    if (alive(remoteWin)) { closeRemote(); return false; }
    openRemote(); return true;
  });
  ipcMain.handle('remote:place', (e, corner) => {
    if (!fromMain(e) || !CORNERS.has(corner)) return false;
    placeRemote(corner); return true;
  });

  // ---- desktop shortcuts ---------------------------------------------------------------------
  // Simulated (--mock) runs write into their throwaway userData folder, not the user's Documents.
  const shortcutsDir = () => FLAGS.mock ? userFile('Shortcuts') : path.join(app.getPath('documents'), 'Orba 2 Studio', 'Shortcuts');
  ipcMain.handle('shortcuts:create', async e => {
    if (!fromMain(e)) throw new Error('not allowed');
    const dir = shortcutsDir();
    await fsp.mkdir(dir, { recursive: true });
    const made = [], failed = [];
    const appArg = app.isPackaged ? '' : `"${app.getAppPath()}" `;
    for (const s of SHORTCUTS) {
      let ok = false;
      try {
        ok = shell.writeShortcutLink(path.join(dir, `Orba 2 - ${s.name}.lnk`), 'create', {
          target: process.execPath, args: `${appArg}--do ${s.id}`,
          cwd: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(),
          description: `Orba 2 Studio: ${s.name}`, icon: process.execPath, iconIndex: 0,
        });
      } catch { ok = false; }
      (ok ? made : failed).push(s.name);
    }
    if (made.length && !testRun) shell.openPath(dir);
    return { dir, made, failed };
  });

  // ---- global hotkeys (opt-in) ----------------------------------------------------------------
  const hotkeyFile = () => userFile('global-hotkeys.json');
  const hotkeysHere = !testRun;   // screenshot / self-test runs never grab system-wide keys
  let hotkeys = cleanHotkeys(readJson(hotkeyFile()) || DEFAULT_HOTKEYS);
  let hk = { registered: [], failed: [] };
  function applyHotkeys() {
    try { globalShortcut.unregisterAll(); } catch { /* not ready */ }
    hk = { registered: [], failed: [] };
    if (!hotkeys.enabled || !hotkeysHere || !app.isReady()) return;
    for (const [acc, id] of Object.entries(hotkeys.map)) {
      let ok = false;
      try { ok = globalShortcut.register(acc, () => relay(id, 'hotkey')); } catch { ok = false; }
      (ok ? hk.registered : hk.failed).push(acc);
    }
  }
  const hotkeyInfo = (extra = {}) => ({
    enabled: hotkeys.enabled, map: { ...hotkeys.map }, registered: [...hk.registered], failed: [...hk.failed],
    active: hotkeysHere, allowed: 'F13–F24 and Ctrl+Alt+A…Z', file: hotkeyFile(), ...extra,
  });
  ipcMain.handle('hotkeys:get', () => hotkeyInfo());
  ipcMain.handle('hotkeys:set', (e, patch) => {
    if (!fromMain(e)) throw new Error('not allowed');
    const p = patch && typeof patch === 'object' ? patch : {};
    const rejected = [];
    hotkeys = cleanHotkeys({ enabled: typeof p.enabled === 'boolean' ? p.enabled : hotkeys.enabled, map: p.map && typeof p.map === 'object' ? p.map : hotkeys.map }, rejected);
    writeJson(hotkeyFile(), hotkeys);
    applyHotkeys();
    return hotkeyInfo({ rejected });
  });

  // ---- named pipe -----------------------------------------------------------------------------
  const pipeWanted = !FLAGS.selftest && (FLAGS.mock || !FLAGS.screenshot);
  const pipeName = FLAGS.mock ? `orba2-studio-mock-${process.pid}` : 'orba2-studio';
  const pipePath = `\\\\.\\pipe\\${pipeName}`;
  let server = null;
  const oneLine = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();

  async function handleLine(line) {
    const m = /^do\s+(\S+)\s*$/i.exec(line);
    if (m) {
      if (!ACTION_ID_RE.test(m[1])) return `error not an action id: ${oneLine(m[1]).slice(0, 80)}`;
      const r = await relay(m[1], 'pipe');
      return r.ok ? 'ok' : `error ${oneLine(r.message) || 'failed'}`;
    }
    const cmd = line.trim().toLowerCase();
    if (cmd === 'status') {
      return JSON.stringify({
        app: 'Orba 2 Studio', pid: process.pid, simulated: !!FLAGS.mock, pipe: pipeName,
        ready: bridgeReady, remoteOpen: alive(remoteWin), hotkeys: hotkeys.enabled, ...(lastStatus || {}),
      });
    }
    if (cmd === 'list') {
      const r = await query('list');
      if (!r.ok) return `error ${oneLine(r.message)}`;
      return oneLine(r.message);
    }
    if (cmd === 'help' || cmd === '?') return 'commands: do <actionId> | status | list | help';
    return 'error unknown command (use: do <actionId>, status, list)';
  }

  function startPipe() {
    if (!pipeWanted || server) return;
    server = nodeNet.createServer({ allowHalfOpen: true }, sock => {
      sock.setEncoding('utf8');
      sock.setTimeout(120000, () => sock.destroy());
      sock.on('error', () => {});
      let buf = '';
      let chain = Promise.resolve();
      const reply = make => {   // replies go out in the order the lines came in
        chain = chain.then(make).catch(err => `error ${oneLine(err?.message || err)}`)
          .then(text => { if (!sock.destroyed && sock.writable) sock.write(text + '\n'); });
      };
      const answer = line => reply(() => handleLine(line));
      sock.on('data', chunk => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '').trim();
          buf = buf.slice(i + 1);
          if (line) answer(line);
        }
        if (buf.length > MAX_LINE) { buf = ''; reply(() => 'error line too long'); }
      });
      sock.on('end', () => {
        const rest = buf.trim(); buf = '';
        if (rest) answer(rest);
        chain.then(() => { if (!sock.destroyed) sock.end(); });
      });
    });
    server.on('error', err => { log(`pipe ${pipePath} unavailable: ${err.message}`); state.pipe = null; server = null; });
    server.listen(pipePath, () => { state.pipe = pipePath; log(`pipe ${pipePath}`); });
  }

  ipcMain.handle('automation:info', () => ({
    pipe: state.pipe, pipeName, primary: state.primary, simulated: !!FLAGS.mock,
    remoteOpen: alive(remoteWin), shortcutsDir: shortcutsDir(), shortcuts: SHORTCUTS.map(s => ({ ...s })),
    hotkeys: hotkeyInfo(), packaged: app.isPackaged,
  }));

  app.whenReady().then(() => {
    if (FLAGS.selftest) return;
    startPipe();
    applyHotkeys();
  });
  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
    try { server?.close(); } catch { /* ignore */ }
  });

  return state;
}

module.exports = { setup, claimSelftestLock, connectCheck, isConnectRunning, parseDo, normalizeAccel, cleanHotkeys, SHORTCUTS, DEFAULT_HOTKEYS };
