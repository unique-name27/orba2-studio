// Orba 2 Studio — Electron main process.
// Owns: window, MIDI/serial permissions, read-only access to the local Artiphon library,
// settings persistence, file export, and test hooks (--selftest, --screenshot, --mock).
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
  width: Number(flag('width') || 1360),
  height: Number(flag('height') || 860),
};

// Simulated-Orba runs (UI work, screenshots, parallel test runs) get a throwaway userData folder,
// so they never touch the real baseline, journal or settings and never collide with each other.
if (FLAGS.mock) app.setPath('userData', path.join(app.getPath('temp'), `orba2-studio-mock-${process.pid}`));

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

function setupPermissions(ses) {
  const allowed = new Set(['midi', 'midiSysex', 'serial']);
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)));
  ses.setPermissionCheckHandler((_wc, perm) => allowed.has(perm));
  ses.setDevicePermissionHandler((details) => details.deviceType === 'serial');
  // Web Serial chooser: pick the Orba 2 CDC port automatically (VID 34B0, PID 0202), nothing else.
  ses.on('select-serial-port', (event, portList, _wc, callback) => {
    event.preventDefault();
    const orba = portList.find(p => /^34b0$/i.test(p.vendorId || '') && /^0202$/i.test(p.productId || ''))
      || portList.find(p => /orba/i.test(p.displayName || p.portName || ''));
    callback(orba ? orba.portId : '');
  });
}

let win;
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
ipcMain.handle('settings:set', (_e, obj) => { writeSettings(obj); return true; });
ipcMain.handle('library:scan', () => library.scan());
ipcMain.handle('library:readPreset', (_e, part, fileName) => library.readPreset(part, fileName));
ipcMain.handle('library:readSong', (_e, fileName) => library.readSong(fileName));

// Safety baseline: written once, never overwritten (docs/ARCHITECTURE.md rule 2).
const baselineFile = () => path.join(app.getPath('userData'), 'baseline.json');
ipcMain.handle('baseline:get', () => { try { return JSON.parse(fs.readFileSync(baselineFile(), 'utf8')); } catch { return null; } });
ipcMain.handle('baseline:save', (_e, obj) => {
  if (fs.existsSync(baselineFile())) return JSON.parse(fs.readFileSync(baselineFile(), 'utf8'));
  fs.mkdirSync(path.dirname(baselineFile()), { recursive: true });
  fs.writeFileSync(baselineFile(), JSON.stringify(obj, null, 2), { flag: 'wx' });
  return obj;
});
ipcMain.handle('journal:append', (_e, entry) => {
  fs.appendFileSync(path.join(app.getPath('userData'), 'journal.jsonl'), JSON.stringify(entry) + '\n');
  return true;
});
// Generic app-data files under userData/<area>/ (capture journals, scenes, device profile…).
const dataPath = (area, name) => {
  if (!/^[\w-]+$/.test(area) || !/^[\w.-]+$/.test(name)) throw new Error('bad data path');
  return path.join(app.getPath('userData'), area, name);
};
ipcMain.handle('data:append', async (_e, area, name, text) => { const p = dataPath(area, name); await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.appendFile(p, text); return true; });
ipcMain.handle('data:write', async (_e, area, name, text) => { const p = dataPath(area, name); await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.writeFile(p + '.tmp', text); await fsp.rename(p + '.tmp', p); return true; });
ipcMain.handle('data:read', async (_e, area, name) => { try { return await fsp.readFile(dataPath(area, name), 'utf8'); } catch { return null; } });
ipcMain.handle('data:list', async (_e, area) => { try { return (await fsp.readdir(path.join(app.getPath('userData'), area))).filter(f => /^[\w.-]+$/.test(f)); } catch { return []; } });
ipcMain.handle('data:remove', async (_e, area, name) => { try { await fsp.unlink(dataPath(area, name)); return true; } catch { return false; } });

ipcMain.handle('app:setZoom', (e, factor) => { e.sender.setZoomFactor(Math.max(1, Math.min(2.5, Number(factor) || 1))); return true; });
ipcMain.handle('app:userData', () => app.getPath('userData'));

ipcMain.handle('file:save', async (_e, { defaultName, filters, data, encoding }) => {
  const docs = path.join(app.getPath('documents'), 'Orba 2 Studio');
  await fsp.mkdir(docs, { recursive: true });
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(docs, defaultName), filters });
  if (r.canceled || !r.filePath) return null;
  const buf = encoding === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(data);
  await fsp.writeFile(r.filePath, buf);
  return r.filePath;
});
// Save into the app's Documents folder without a dialog (used by the always-on capture).
ipcMain.handle('file:saveAuto', async (_e, { subdir, name, data, encoding }) => {
  const dir = path.join(app.getPath('documents'), 'Orba 2 Studio', subdir.replace(/[^\w -]/g, ''));
  await fsp.mkdir(dir, { recursive: true });
  const safe = name.replace(/[<>:"/\\|?*]/g, '_');
  const full = path.join(dir, safe);
  await fsp.writeFile(full, encoding === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(data));
  return full;
});
ipcMain.handle('file:reveal', (_e, p) => { shell.showItemInFolder(p); return true; });
ipcMain.handle('file:openFolder', async (_e, subdir) => {
  const dir = path.join(app.getPath('documents'), 'Orba 2 Studio', subdir || '');
  await fsp.mkdir(dir, { recursive: true });
  return shell.openPath(dir);
});

ipcMain.on('selftest:done', (_e, result) => {
  process.stdout.write('SELFTEST_RESULT ' + JSON.stringify(result) + '\n');
  setTimeout(() => app.exit(result && result.ok ? 0 : 1), 100);
});

// ---- automation + Library Vault (src/main/automation.js, src/main/vault.js) -------------------
// Single instance (not for --mock / --selftest / --screenshot runs, which must run in parallel):
// a second copy started with "--do <actionId>" hands the command to the running app and quits.
const auto = automation.setup({ app, FLAGS, argv });
vault.register({ ipcMain, app, shell, mock: FLAGS.mock });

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
