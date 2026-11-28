// Orba 2 Studio — Electron main process.
// Owns: window, Web MIDI permissions (MIDI + SysEx for the app's own pages only; serial, HID and USB
// device access are always refused), read-only access to the local Artiphon library, settings
// persistence, file export, and test hooks (--selftest, --screenshot, --mock).
const { app, BrowserWindow, ipcMain, protocol, net, session, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const library = require('./library');
const automation = require('./automation');   // Looper Remote, --do relay, named pipe, shortcuts, hotkeys
const vault = require('./vault');             // Library Vault (verified copy of the Artiphon library)

const argv = process.argv.slice(1);
const flag = (name) => {
  const hit = argv.find(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return null;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
};
const FLAGS = {
  selftest: flag('selftest'),          // e.g. --selftest=read
  screenshot: flag('screenshot'),      // output PNG path
  view: flag('view'),                  // initial view for screenshots
  wait: Number(flag('wait') || 2500),
  mock: !!flag('mock'),                // simulated Orba, for UI work without hardware
  real: !!flag('real'),                // with --screenshot: use the real Orba instead of the simulated one
  width: Number(flag('width') || 1360),
  height: Number(flag('height') || 860),
};
// A screenshot run must never sit next to the user's open app on the real Orba (shared control port,
// interleaved requests, start-up writes). It is simulated unless --real is given on purpose.
if (FLAGS.screenshot && !FLAGS.mock && !FLAGS.real) FLAGS.mock = true;

// Simulated-Orba runs (UI work, screenshots, parallel test runs) get a throwaway userData folder,
// so they never touch the real baseline, journal or settings and never collide with each other.
if (FLAGS.mock) app.setPath('userData', path.join(app.getPath('temp'), `orba2-studio-mock-${process.pid}`));

// Where "Documents\Orba 2 Studio" lives. Simulated runs keep their files inside the throwaway
// userData folder, so they never write captures into the user's real (OneDrive) Documents.
const docsRoot = () => FLAGS.mock ? path.join(app.getPath('userData'), 'Documents') : app.getPath('documents');
const appDocs = () => path.join(docsRoot(), 'Orba 2 Studio');
const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
};
const cleanSubdir = s => String(s ?? '').replace(/[^\w -]/g, '').trim().slice(0, 64);

protocol.registerSchemesAsPrivileged([
  { scheme: 'orbalib', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(obj) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  const tmp = settingsFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, settingsFile());
}

// Only the app's own pages (file://) may use Web MIDI. Every other permission is refused, and so is
// every device chooser: v1 never opens the Orba's serial port (safety rule 1), HID or USB devices.
const ALLOWED_PERMISSIONS = new Set(['midi', 'midiSysex']);
const isAppUrl = u => typeof u === 'string' && u.startsWith('file://');
function fromAppPage(wc, ...urls) {
  let current = null;
  try { current = wc && !wc.isDestroyed() ? wc.getURL() : null; } catch { current = null; }
  const known = [...urls, current].filter(u => typeof u === 'string' && u && u !== 'null');
  return known.length > 0 && known.every(isAppUrl);
}
function setupPermissions(ses) {
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(ALLOWED_PERMISSIONS.has(perm) && fromAppPage(wc, details?.requestingUrl)));
  ses.setPermissionCheckHandler((wc, perm, origin, details) => ALLOWED_PERMISSIONS.has(perm) && fromAppPage(wc, details?.requestingUrl, origin));
  ses.setDevicePermissionHandler(() => false);
  ses.on('select-serial-port', (event, _portList, _wc, callback) => { event.preventDefault(); callback(''); });
  ses.on('select-hid-device', (event, _details, callback) => { event.preventDefault(); callback(''); });
  ses.on('select-usb-device', (event, _details, callback) => { event.preventDefault(); callback(''); });
}

let win;
// Only the main window may change files and settings (the Looper Remote has its own tiny preload).
const fromMain = e => !!win && !win.isDestroyed() && e.sender.id === win.webContents.id;
const mainOnly = (fn) => (e, ...args) => {
  if (!fromMain(e)) throw new Error('not allowed from this window');
  return fn(e, ...args);
};

function createWindow() {
  const hidden = !!(FLAGS.selftest || FLAGS.screenshot);
  win = new BrowserWindow({
    width: FLAGS.width, height: FLAGS.height, minWidth: 980, minHeight: 640,
    show: !hidden, backgroundColor: '#14121a', title: 'Orba 2 Studio',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false,
    },
  });
  setupPermissions(win.webContents.session);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  // Never leave the app's own page: a dropped file or link would otherwise load with the full bridge.
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('will-redirect', e => e.preventDefault());
  const page = FLAGS.selftest ? 'selftest.html' : 'index.html';
  win.loadFile(path.join(__dirname, '..', 'renderer', page));

  win.webContents.on('console-message', (e) => {
    if (FLAGS.selftest || FLAGS.screenshot) process.stdout.write(`[renderer] ${e.message}\n`);
  });

  if (FLAGS.screenshot) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const img = await win.webContents.capturePage();
        await fsp.mkdir(path.dirname(path.resolve(FLAGS.screenshot)), { recursive: true });
        await fsp.writeFile(path.resolve(FLAGS.screenshot), img.toPNG());
        process.stdout.write(`screenshot saved ${path.resolve(FLAGS.screenshot)}\n`);
        app.exit(0);
      }, FLAGS.wait);
    });
  }
}

// ---- IPC ----------------------------------------------------------------------------------
ipcMain.handle('app:flags', () => FLAGS);
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('settings:get', () => readSettings());
ipcMain.handle('settings:set', mainOnly((_e, obj) => { writeSettings(obj); return true; }));
ipcMain.handle('library:scan', () => library.scan());
ipcMain.handle('library:readPreset', (_e, part, fileName) => library.readPreset(part, fileName));
ipcMain.handle('library:readSong', (_e, fileName) => library.readSong(fileName));

// Safety baseline: written once, never overwritten (docs/ARCHITECTURE.md rule 2).
// baseline:get answers null (no file yet), the saved baseline, or { corrupt: true, movedTo, error }
// when the file could not be read: it is then renamed to baseline.corrupt-<time>.json (kept, never
// overwritten in place) so a new baseline can be taken on the next connect.
const baselineFile = () => path.join(app.getPath('userData'), 'baseline.json');
const validBaseline = b => !!b && typeof b === 'object' && !Array.isArray(b) && !!b.state && typeof b.state === 'object';
ipcMain.handle('baseline:get', mainOnly(() => {
  const file = baselineFile();
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`baseline.json could not be read (${err.code || err.message})`);   // left as it is
  }
  let obj = null, why = 'not a baseline';
  try { obj = JSON.parse(text); } catch (err) { why = err.message; }
  if (validBaseline(obj)) return obj;
  const stampNow = new Date().toISOString().replace(/[:.]/g, '-');
  let moved = path.join(path.dirname(file), `baseline.corrupt-${stampNow}.json`);
  for (let i = 2; fs.existsSync(moved); i++) moved = path.join(path.dirname(file), `baseline.corrupt-${stampNow}-${i}.json`);
  fs.renameSync(file, moved);
  process.stdout.write(`[baseline] baseline.json was damaged (${why}); moved to ${moved}\n`);
  return { corrupt: true, movedTo: path.basename(moved), error: why };
}));
ipcMain.handle('baseline:save', mainOnly((_e, obj) => {
  if (!validBaseline(obj)) throw new Error('not a baseline');
  if (fs.existsSync(baselineFile())) {
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(baselineFile(), 'utf8')); } catch { saved = null; }
    if (!validBaseline(saved)) throw new Error('baseline.json already exists but cannot be read; it was not replaced');
    return saved;
  }
  fs.mkdirSync(path.dirname(baselineFile()), { recursive: true });
  fs.writeFileSync(baselineFile(), JSON.stringify(obj, null, 2), { flag: 'wx' });
  return obj;
}));
ipcMain.handle('journal:append', mainOnly((_e, entry) => {
  fs.appendFileSync(path.join(app.getPath('userData'), 'journal.jsonl'), JSON.stringify(entry) + '\n');
  return true;
}));
// Generic app-data files under userData/<area>/ (capture journals, scenes, device profile…).
const AREA_RE = /^[\w-]+$/;
const dataPath = (area, name) => {
  if (!AREA_RE.test(String(area)) || !/^[\w.-]+$/.test(String(name)) || /^\.+$/.test(String(name))) throw new Error('bad data path');
  return path.join(app.getPath('userData'), String(area), String(name));
};
ipcMain.handle('data:append', mainOnly(async (_e, area, name, text) => { const p = dataPath(area, name); await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.appendFile(p, text); return true; }));
ipcMain.handle('data:write', mainOnly(async (_e, area, name, text) => { const p = dataPath(area, name); await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.writeFile(p + '.tmp', text); await fsp.rename(p + '.tmp', p); return true; }));
ipcMain.handle('data:read', mainOnly(async (_e, area, name) => { try { return await fsp.readFile(dataPath(area, name), 'utf8'); } catch { return null; } }));
ipcMain.handle('data:list', mainOnly(async (_e, area) => {
  if (!AREA_RE.test(String(area))) return [];
  try { return (await fsp.readdir(path.join(app.getPath('userData'), String(area)))).filter(f => /^[\w.-]+$/.test(f) && !/^\.+$/.test(f)); } catch { return []; }
}));
ipcMain.handle('data:remove', mainOnly(async (_e, area, name) => { try { await fsp.unlink(dataPath(area, name)); return true; } catch { return false; } }));

ipcMain.handle('app:setZoom', (e, factor) => { e.sender.setZoomFactor(Math.max(1, Math.min(2.5, Number(factor) || 1))); return true; });
ipcMain.handle('app:userData', () => app.getPath('userData'));

ipcMain.handle('file:save', mainOnly(async (_e, { defaultName, filters, data, encoding }) => {
  const docs = appDocs();
  await fsp.mkdir(docs, { recursive: true });
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(docs, path.basename(String(defaultName || 'untitled'))), filters });
  if (r.canceled || !r.filePath) return null;
  const buf = encoding === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(data);
  await fsp.writeFile(r.filePath, buf);
  return r.filePath;
}));
// Save into the app's Documents folder without a dialog (used by the always-on capture).
ipcMain.handle('file:saveAuto', mainOnly(async (_e, { subdir, name, data, encoding }) => {
  const dir = path.join(appDocs(), cleanSubdir(subdir));
  const safe = String(name ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!safe || /^\.+$/.test(safe)) throw new Error('bad file name');
  const full = path.join(dir, safe);
  if (!inside(full, appDocs()) || path.dirname(full) !== dir) throw new Error('bad file name');
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(full, encoding === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(data));
  return full;
}));
ipcMain.handle('file:reveal', mainOnly((_e, p) => { shell.showItemInFolder(String(p)); return true; }));
ipcMain.handle('file:openFolder', mainOnly(async (_e, subdir) => {
  const dir = path.join(appDocs(), cleanSubdir(subdir));
  if (!inside(dir, appDocs())) throw new Error('bad folder');
  await fsp.mkdir(dir, { recursive: true });
  return shell.openPath(dir);
}));

ipcMain.on('selftest:done', (e, result) => {
  if (!FLAGS.selftest || !fromMain(e)) return;
  process.stdout.write('SELFTEST_RESULT ' + JSON.stringify(result) + '\n');
  setTimeout(() => app.exit(result && result.ok ? 0 : 1), 100);
});

// ---- automation + Library Vault (src/main/automation.js, src/main/vault.js) -------------------
// Single instance (not for --mock / --selftest / --screenshot runs, which must run in parallel):
// a second copy started with "--do <actionId>" hands the command to the running app and quits.
const auto = automation.setup({ app, FLAGS, argv });
vault.register({ ipcMain, app, shell, mock: FLAGS.mock, isMainSender: fromMain });

app.whenReady().then(() => {
  if (!auto.primary) return;   // this copy only forwarded its --do command; no window
  protocol.handle('orbalib', (req) => {
    const u = new URL(req.url);
    const file = library.resolveImage(decodeURIComponent(u.pathname.replace(/^\//, '')));
    if (!file) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
});
app.on('window-all-closed', () => app.quit());
