// Orba 2 Studio — Electron main process.
// Owns: window, permissions (Web MIDI + SysEx, and audio capture only for the Note history sound recorder,
// for the app's own pages only, src/main/permissions.js; video, serial, HID and USB device access are always
// refused), read-only access to the local Artiphon library, settings persistence, file export, the My sounds
// PC store, transfer guards, close question and problem reports, and test hooks (--selftest, --screenshot,
// --mock and its --mock-* flags).
const { app, BrowserWindow, ipcMain, protocol, net, session, dialog, shell, powerSaveBlocker } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const library = require('./library');
const automation = require('./automation');   // Looper Remote, --do relay, named pipe, shortcuts, hotkeys
const vault = require('./vault');             // Library Vault (verified copy of the Artiphon library)
const soundstore = require('./soundstore');   // Add sound: the PC copy of made sounds, the transfer marker
const reports = require('./reports');         // Add sound: "Save a problem report" (a folder in userData/reports)
const audiofind = require('./audiofind');     // Add sound: the file list (sound files in a folder the user pressed)
// --- history ---
const permissions = require('./permissions'); // which permissions the app's pages get (safety rule 1): MIDI, audio capture
// --- end history ---

const argv = process.argv.slice(1);
const flag = (name) => {
  const hit = argv.find(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return null;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
};
const MOCK_FAULT_RE = /^(?:load-noanswer|load-error|song-unreadable|delete-noanswer(?::[1-9]\d?)?)$/;   // core/mock.js MOCK_FAULTS and REMOVE_MOCK_FAULTS (simulated runs only)
const FLAGS = {
  selftest: flag('selftest'),          // e.g. --selftest=read
  screenshot: flag('screenshot'),      // output PNG path
  view: flag('view'),                  // initial view for screenshots
  wait: Number(flag('wait') || 2500),
  scroll: Math.max(0, Math.min(20000, Math.floor(Number(flag('scroll')) || 0))),   // with --screenshot: scroll the screen down this many px first
  mock: !!flag('mock'),                // simulated Orba, for UI work without hardware
  mockLayout: flag('mock') === 'single' ? 'single' : 'multi',   // --mock=single: firmware 1.1.17+ (one shared port)
  // --mock-firmware=1.3.1: the version the simulated Orba reports (GET 01@0001); default 1.1.17 (single) or 1.0.8 (multi).
  mockFirmware: /^\d{1,2}\.\d{1,2}\.\d{1,2}$/.test(String(flag('mock-firmware') ?? '')) ? String(flag('mock-firmware')).split('.').map(Number) : null,
  theme: /^[a-z0-9-]{1,32}$/.test(String(flag('theme') || '')) ? flag('theme') : null,   // --theme=<name>: src/renderer/themes/<name>.css over styles.css
  real: !!flag('real'),                // with --screenshot: use the real Orba instead of the simulated one
  width: Number(flag('width') || 1360),
  height: Number(flag('height') || 860),
  // files-backup self-test (spec rung R7): include /SamplePools, and stop cleanly after N new files (resumable)
  backupSamples: !!flag('backup-samples'),
  backupMaxFiles: Math.max(0, Math.floor(Number(flag('backup-max-files')) || 0)),
  backupNew: !!flag('backup-new'),     // start a fresh backup instead of resuming the newest unfinished one
  // Bytes after the cmd byte per RxBulkTransfer message of a WRITE chunk (504; 128 is the §4 R9
  // fallback). Listing and read requests always go as one message, so the read-only rungs ignore it.
  maxMessage: [128, 504].includes(Number(flag('max-message'))) ? Number(flag('max-message')) : null,
  // The second switch for the one write rung (files-write-tiny, spec §4 R8): without it the rung is
  // refused before the port opens. Only literally --allow-device-write counts (no =value forms).
  allowDeviceWrite: argv.includes('--allow-device-write'),
  // The switch for the load rungs (files-load-inception, files-restore-bass, spec §4 R11, flag F1):
  // loading a sound is a different risk from writing a file, so it has its own switch. Literal only.
  allowSoundLoad: argv.includes('--allow-sound-load'),
  // --mock-latency=<ms> (0..20, default 2): how long the simulated Orba takes to answer each file
  // request (the Add sound screenshots use 0 and 2).
  mockLatency: /^\d{1,2}$/.test(String(flag('mock-latency') ?? '')) && Number(flag('mock-latency')) <= 20 ? Number(flag('mock-latency')) : 2,
  // SPEC 5.1 [D9]: each one is read only when FLAGS.mock is set (below); never on a real Orba.
  mockGates: false,                    // the checklist and its gates on the simulated Orba
  mockOrba: null,                      // 'new' | 'changed': the simulated Orba not listed yet, or another version
  mockFault: null,                     // 'load-noanswer' | 'load-error' | 'song-unreadable' | 'delete-noanswer[:k]': a fault on the simulated Orba
  mockConnect: null,                   // 'pc' | 'orba' | 'checked': the stand-in Connect sound MockConn1
  mockReadonly: false,                 // the simulated Orba stays out of control after it connects
  mockSounds: 0,                       // n generated sounds in the in-memory store
  mockSoundParts: null,                // the part of each generated sound in turn ('bass' past the list's end)
  mockConnectOpen: false,              // set below, simulated runs only (the ORBAWAIT-connect screenshot)
  // --- history ---
  historyShot: null,                   // --history-shot=roll|cut|record|recording: a Note history picture (simulated runs only)
  // --- end history ---
};
// A screenshot run must never sit next to the user's open app on the real Orba (shared control port,
// interleaved requests, start-up writes). It is simulated unless --real is given on purpose.
if (FLAGS.screenshot && !FLAGS.mock && !FLAGS.real) FLAGS.mock = true;
// --mock-gates (simulated runs only, literal): the checklist and its gates (the backup, the tick, the
// 200 MB, the `orba` item) run on the simulated Orba, with a simulated device backup. Never on a real Orba.
if (FLAGS.mock && argv.includes('--mock-gates')) FLAGS.mockGates = true;
// --mock-orba=new|changed (simulated runs only): this run starts with the simulated Orba not listed yet,
// or listed with another content version, so the `orba` item fails until List what is on my Orba….
if (FLAGS.mock && ['new', 'changed'].includes(flag('mock-orba'))) FLAGS.mockOrba = flag('mock-orba');
// --mock-fault=<name> (simulated runs only): a load fault (core/mock.js MOCK_FAULTS) or a remove fault
// (REMOVE_MOCK_FAULTS: song-unreadable, delete-noanswer, delete-noanswer:1..99) on the simulated Orba.
if (FLAGS.mock && MOCK_FAULT_RE.test(String(flag('mock-fault') ?? ''))) FLAGS.mockFault = flag('mock-fault');
// --mock-connect=pc|orba|checked (simulated runs only): the stand-in Connect sound MockConn1 is on this
// PC (served from memory, never from the Artiphon folder), also on the simulated Orba, or checked there too.
if (FLAGS.mock && ['pc', 'orba', 'checked'].includes(flag('mock-connect'))) FLAGS.mockConnect = flag('mock-connect');
// --mock-readonly (simulated runs only, literal): the simulated Orba stays out of control after it connects.
if (FLAGS.mock && argv.includes('--mock-readonly')) FLAGS.mockReadonly = true;
// --mock-sounds=<n> (simulated runs only): n generated sounds in the in-memory store, for list shots.
if (FLAGS.mock && /^\d{1,3}$/.test(String(flag('mock-sounds') ?? ''))) FLAGS.mockSounds = Math.min(200, Number(flag('mock-sounds')));
// --mock-sound-parts=bass,lead,chord (simulated runs only): the part of each generated sound in turn (Bass past the
// list's end), so the list shots can show Lead and Chord sounds. Only bass, lead and chord, at most 200 of them.
if (FLAGS.mock && /^(?:bass|lead|chord)(?:,(?:bass|lead|chord)){0,199}$/.test(String(flag('mock-sound-parts') ?? ''))) FLAGS.mockSoundParts = String(flag('mock-sound-parts')).split(',');
// --mock-connect-open (simulated runs only, literal): the Artiphon Connect check answers that Connect is
// open, so the screen that asks to close it can be seen. Never on a real Orba (the real check runs there).
if (FLAGS.mock && argv.includes('--mock-connect-open')) FLAGS.mockConnectOpen = true;
// --- practice --- --practice=<step>[-run] (simulated runs only): the Practice screen opens on that step (and starts it) for
// screenshots; --practice=padnames scrolls the Play screen to its "What the pads play" table.
FLAGS.practice = null;
if (FLAGS.mock && /^(menu|speed|ear|pads|arp|beats|padnames)(-run)?$/.test(String(flag('practice') ?? ''))) FLAGS.practice = flag('practice');
// --- end practice ---
// --- history ---
// --history-shot=roll|cut|record|recording (simulated runs only): the Note history screen opens a take's piano roll
// (uncut or cut) or the sound recorder (waiting, or recording the simulated input), for screenshots.
if (FLAGS.mock && /^(roll|cut|record|recording)$/.test(String(flag('history-shot') ?? ''))) FLAGS.historyShot = flag('history-shot');
// --- end history ---
// --- songs --- --mock-songs=list|song|midi|routes[-zoom] (simulated runs only): the Songs screen opens on that step,
// -zoom at UI scale 2 (screenshots of the narrow layout).
if (FLAGS.mock && /^(?:list|song|midi|routes)(?:-zoom)?$/.test(String(flag('mock-songs') ?? ''))) FLAGS.mockSongs = flag('mock-songs');
// --- songs ---
const APP_STARTED_AT = new Date().toISOString();

// Simulated-Orba runs (UI work, screenshots, parallel test runs) get a throwaway userData folder,
// so they never touch the real baseline, journal or settings and never collide with each other.
// The start time is part of the name: Windows reuses process ids, and a reused folder would bring an
// earlier run's transfer marker and sounds back (a run would then start with a stopped transfer).
if (FLAGS.mock) app.setPath('userData', path.join(app.getPath('temp'), `orba2-studio-mock-${process.pid}-${Date.now().toString(36)}`));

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

// Only the app's own pages (file://) may use Web MIDI, and audio capture (never video) for the Note history sound
// recorder. Every other permission is refused, and so is every device chooser: v1 never opens the Orba's serial
// port (safety rule 1), HID or USB devices. The rule itself is permissions.permissionAllowed (a pure function).
// A --mock run never needs Web MIDI (the simulated Orba replaces it) or a microphone (the recorder simulates its
// input), so it gets neither: a mock run, including a mock self-test, cannot reach the real Orba even through a bug.
// --- history ---
const pageUrls = (wc, ...urls) => {
  let current = null;
  try { current = wc && !wc.isDestroyed() ? wc.getURL() : null; } catch { current = null; }
  return [...urls, current];
};
const allowed = (kind, wc, perm, details, ...urls) => permissions.permissionAllowed(perm, { mock: FLAGS.mock, kind, details, urls: pageUrls(wc, ...urls) });
function setupPermissions(ses) {
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(allowed('request', wc, perm, details, details?.requestingUrl)));
  ses.setPermissionCheckHandler((wc, perm, origin, details) => allowed('check', wc, perm, details, details?.requestingUrl, origin));
  // --- end history ---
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

// ---- Add sound: busy guard and keep-awake -------------------------------------------------------
// While the page says a sound is being sent (host.setBusy), closing or reloading the window would
// cut a file off halfway on the Orba: closing asks first, the page's own "stay" request (beforeunload
// during a send or load) asks the same, and the reload keys do nothing. "No" keeps the page as it was
// (its note-history journal closes only on pagehide, a real unload). The PC is kept from sleeping
// during the transfer (host.keepAwake). A crashed or reloaded page clears both.
let busyText = null;
let closeConfirmed = false;   // asked once for this close or reload; the page's beforeunload does not ask again
let awakeId = null;
// The question says the risk that is real for what runs (busyText): only a send writes files, so only a
// send can leave a half-written one; a load or a check that is cut off stops part way.
const BUSY_QUESTION = 'A sound is still being sent to the Orba. Closing now can leave a half-written file on it. Close anyway?';
const BUSY_OTHER_QUESTION = 'The app is still working with your Orba. Closing now stops it part way. Close anyway?';
// SPEC 4.3: a listing only reads, so a close during it changes nothing on the Orba.
const BUSY_LIST_QUESTION = 'Close the app while it lists what is on your Orba?';
const busyQuestion = text => (/^Sending\b/.test(String(text ?? '')) ? BUSY_QUESTION
  : /^Listing\b/.test(String(text ?? '')) ? BUSY_LIST_QUESTION : BUSY_OTHER_QUESTION);
function askCloseAnyway() {
  if (!win || win.isDestroyed()) return true;
  const choice = dialog.showMessageBoxSync(win, {
    type: 'warning', title: 'Orba 2 Studio', message: busyQuestion(busyText), detail: busyText || '',
    buttons: ['Yes, close anyway', 'No'], defaultId: 1, cancelId: 1, noLink: true,
  });
  return choice === 0;
}
// P4b2b (SPEC 6.5 D11, plan 2.13): a remove has its own close question, and "Close anyway" waits for it. The page's
// busy note is then { text, kind: 'removing', title } (kind from BUSY_KINDS). Main keeps the window open, tells the
// page (app:stopRemove; it stops after the file it is deleting), and closes or reloads when the page says its run
// and records are done (app:closeReady), or after REMOVE_CLOSE_MS, whichever comes first. Asked once per close.
const BUSY_KINDS = Object.freeze(['removing']);
const BUSY_NOTE_KEYS = Object.freeze(['text', 'kind', 'title']);
const REMOVE_CLOSE_MS = 30000;
let busyKind = null, busyTitle = null;
let removeClose = null;   // { action: 'close' | 'reload', timer } after "Close anyway" during a remove
const REMOVE_QUESTION = t => `Close the app while it removes ${t}?`;
const REMOVE_DETAIL = 'The app stops after the file it is deleting now. Some files may stay on your Orba. The next start offers to check them.';
function askCloseRemove() {
  if (!win || win.isDestroyed()) return false;
  const choice = dialog.showMessageBoxSync(win, {
    type: 'warning', title: 'Orba 2 Studio', message: REMOVE_QUESTION(busyTitle || 'a sound'), detail: REMOVE_DETAIL,
    buttons: ['Keep it open', 'Close anyway'], defaultId: 0, cancelId: 0, noLink: true,
  });
  return choice === 1;
}
function startRemoveClose(action) {
  if (removeClose) return;   // asked once: the remove is stopping
  if (!askCloseRemove()) return;
  removeClose = { action, timer: setTimeout(() => endRemoveClose('timeout'), REMOVE_CLOSE_MS) };
  try { win.webContents.send('app:stopRemove'); } catch (err) { process.stdout.write(`[close] the page could not be told to stop: ${err.message}\n`); }
}
function endRemoveClose(why) {
  const rc = removeClose;
  if (!rc) return false;
  clearTimeout(rc.timer);
  removeClose = null;
  closeConfirmed = true;
  if (why === 'timeout') process.stdout.write('[close] the remove did not say it stopped within 30 s; the window goes on anyway\n');
  if (win && !win.isDestroyed()) { if (rc.action === 'reload') win.webContents.reload(); else win.close(); }
  return true;
}
function keepAwake(on) {
  if (on) {
    if (awakeId === null || !powerSaveBlocker.isStarted(awakeId)) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (awakeId !== null) {
    if (powerSaveBlocker.isStarted(awakeId)) powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
  return awakeId !== null;
}
// A crashed or reloaded page, or a closed window, also ends a remove's close that waits (plan open question 14: after
// a crash the window stays open, and the next close asks nothing).
function clearBusy() {
  busyText = null; busyKind = null; busyTitle = null; closeConfirmed = false; keepAwake(false);
  if (removeClose) { clearTimeout(removeClose.timer); removeClose = null; }
}
// The menu's Reload and Force Reload keys: Ctrl+R and Ctrl+Shift+R. On a Latin layout the letter
// counts (on Dvorak, Ctrl+R is the key marked O; the key marked R types p and is Ctrl+P, left alone).
// Where the key types no Latin letter, the physical R key counts: on a Cyrillic layout Ctrl+R types
// 'к' and still reloads. F5 never reloads this window (Electron's menu has no F5), and the page uses
// it (Note history), so it is left alone. A reload from the menu with the mouse, or from DevTools,
// still runs the page's beforeunload, so it gets the same question as closing (will-prevent-unload).
const isReloadKey = input => (input.control || input.meta) && !input.alt
  && (/^[a-z]$/i.test(String(input.key || '')) ? String(input.key).toLowerCase() === 'r' : input.code === 'KeyR');

// ---- Add sound: the close question while a loaded sound is not kept yet ------------------------
// After a load the user has not decided on (keep it, or put the old sound of its part back), the page sends
// host.setPendingBass({ id, title, before, way, part, first }); null once decided. Closing then asks first, after
// the busy question (which wins). Both answers leave every file as it is: "Go back to the app" (also
// Enter and Esc) shows the page's Put back button; "Close, and decide next time" closes, and the next
// start asks again (the sound is still its part's sound and was never kept). A reloaded or crashed page sends
// it again on start, so both clear it. `way` is the way back the page shows now, so the detail names
// the button that is really on screen (soundstore.PENDING_WAYS; left out: Put <before> back); 'heard': the page asks
// whether the user hears the first sound of a part from this app (Yes, I hear it, or No). `part` names the part (left
// out: the Bass); `first` adds that it is the first sound of that part from this app.
let pendingBass = null;
let askingBass = false;
const partWord = p => (Object.hasOwn(soundstore.PART_WORDS, p.part ?? '') ? soundstore.PART_WORDS[p.part] : 'Bass');
const BACK_WAY_DETAIL = Object.freeze({
  putBack: p => `To put ${p.before} back, go back to the app and press Put ${p.before} back.`,
  stock: p => `To change it, go back to the app and press Use the stock ${partWord(p)} now.`,
  heard: p => `Go back to the app and answer: do you hear ${p.title}? Press Yes, I hear it, or No.`,
});
const bassQuestion = p => ({
  type: 'warning', title: 'Orba 2 Studio',
  message: `${p.title} is your ${partWord(p)} sound now. Your Orba may start with it next time.${p.first ? `\nIt is the first ${partWord(p)} sound from this app on your Orba.` : ''}`,
  detail: (Object.hasOwn(BACK_WAY_DETAIL, p.way) ? BACK_WAY_DETAIL[p.way] : BACK_WAY_DETAIL.putBack)(p),
  buttons: ['Go back to the app', 'Close, and decide next time'], defaultId: 0, cancelId: 0, noLink: true,
});
async function askPendingBass() {
  if (askingBass || !pendingBass || !win || win.isDestroyed()) return;
  askingBass = true;
  let choice = 0;
  try { choice = (await dialog.showMessageBox(win, bassQuestion(pendingBass))).response; }
  catch (err) { process.stdout.write(`[close] the question could not be shown: ${err.message}\n`); choice = 0; }
  finally { askingBass = false; }
  if (!win || win.isDestroyed()) return;
  if (choice === 1) {
    if (busyText) return;   // a transfer started meanwhile: stay; closing again asks the busy question
    closeConfirmed = true;
    win.close();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.focus();
  win.webContents.send('app:showPutBack');
}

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
  // Add sound busy guard, then the close question while a loaded sound is not kept yet (see above).
  win.on('close', e => {
    if (closeConfirmed) return;
    if (removeClose) { e.preventDefault(); return; }   // "Close anyway" was answered: it closes on closeReady or the timer
    if (busyText) {
      if (busyKind === 'removing') { e.preventDefault(); startRemoveClose('close'); return; }
      if (askCloseAnyway()) closeConfirmed = true;
      else e.preventDefault();
      return;
    }
    if (!pendingBass) return;
    e.preventDefault();   // asked without blocking; "Close, and decide next time" closes again with closeConfirmed
    askPendingBass();
  });
  win.webContents.on('will-prevent-unload', e => {
    // The page asks to stay only while a sound is being sent or loaded; preventDefault lets it go.
    // P4b2b: a reload during a remove asks the remove question and the page stays (no preventDefault) until the run has
    // stopped (closeReady reloads it) or 30 s have passed. The window's own close never comes here: 'close' was called off.
    if (!closeConfirmed && (busyKind === 'removing' || removeClose)) { startRemoveClose('reload'); return; }
    if (closeConfirmed || askCloseAnyway()) { closeConfirmed = true; e.preventDefault(); }
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (busyText && input.type === 'keyDown' && isReloadKey(input)) e.preventDefault();   // also stops the menu's accelerator
  });
  win.webContents.on('render-process-gone', () => clearBusy());
  win.webContents.on('did-navigate', () => clearBusy());   // a reload the user allowed: the new page has no transfer
  win.on('closed', () => clearBusy());
  // the new page sends its not-kept sound again once it has read the Orba
  for (const ev of ['render-process-gone', 'did-navigate']) win.webContents.on(ev, () => { pendingBass = null; });
  win.on('closed', () => { pendingBass = null; });
  const page = FLAGS.selftest ? 'selftest.html' : 'index.html';
  win.loadFile(path.join(__dirname, '..', 'renderer', page));

  win.webContents.on('console-message', (e) => {
    if (FLAGS.selftest || FLAGS.screenshot) process.stdout.write(`[renderer] ${e.message}\n`);
  });

  if (FLAGS.screenshot) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        // Every area that scrolls (the screen's own scroller is not always the same element).
        if (FLAGS.scroll) { try { await win.webContents.executeJavaScript(`for (const e of document.querySelectorAll('*')) if (e.scrollHeight > e.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = ${FLAGS.scroll}; document.querySelector('#main')?.scrollTop`).then(v => process.stdout.write(`scrolled #main to ${v}\n`)); win.webContents.invalidate(); await new Promise(r => setTimeout(r, 1200)); } catch { /* screenshot anyway */ } }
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
// Raw bytes of a library preset (read-only, only under the Artiphon library roots): the files-read
// self-test compares the device copy with the PC copy byte for byte (spec §4 R5).
ipcMain.handle('library:readPresetBytes', mainOnly((_e, part, fileName) => library.readPresetBytes(part, fileName)));
// Raw bytes of one user sample WAV (read-only, user roots, Connect's name forms): installing a
// user-sample preset on the Orba (spec §3.4).
ipcMain.handle('library:readUserSampleBytes', mainOnly((_e, pool, fileName) => library.readUserSampleBytes(pool, fileName)));
// SPEC 5.1: a simulated run never lists this PC's own Connect sounds (the user roots are left out), and
// with --mock-connect the page hands over MockConn1, which the library then serves from memory as a
// Connect sound. Refused unless both --mock and --mock-connect are set.
if (FLAGS.mock) library.configure({ mock: true });
ipcMain.handle('library:mockConnect', mainOnly((_e, sound) => {
  if (!(FLAGS.mock && FLAGS.mockConnect)) throw new Error('refused: only a simulated run with --mock-connect has a stand-in Connect sound');
  library.setMockConnect(sound);
  return true;
}));
// --- pads ---
// The Pads screen's factory drum samples (src/main/padsamples.js): read-only, only <factory root>\SamplePools\<pool>\<folder>\*.wav.
const padsamples = require('./padsamples.js');
const padSamples = () => padsamples.createPadSamples({ root: library.ROOTS.find(r => r.kind === 'factory')?.dir });
ipcMain.handle('pads:listFactory', mainOnly(() => padSamples().list()));
ipcMain.handle('pads:readFactory', mainOnly((_e, pool, sub, file) => padSamples().read(pool, sub, file)));
// --- end pads ---

// ---- device backup (files-backup self-test, spec §4 R7) -------------------------------------
// userData/device-backup/<id>/manifest.json + files/<device path>. A complete backup is never
// changed; only the newest unfinished one is resumed.
const backupRoot = () => path.join(app.getPath('userData'), 'device-backup');
const BACKUP_ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const BACKUP_SEG_RE = /^[0-9A-Za-z!@#$%^&()_.~-]{1,160}$/;
const completeBackups = new Set();
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
function backupDir(id) {
  if (!BACKUP_ID_RE.test(String(id))) throw new Error('bad backup id');
  return path.join(backupRoot(), String(id));
}
function backupFile(id, rel) {
  const base = backupDir(id);
  const segs = String(rel ?? '').split('/');
  // Only files/<segments>: device names use 0-9 A-Z a-z ! @ # $ % ^ & ( ) - _ . (and the '~' escape).
  if (segs[0] !== 'files' || segs.length < 2 || segs.length > 12 || segs.some(s => !BACKUP_SEG_RE.test(s) || /^\.+$/.test(s) || /\.$/.test(s))) throw new Error('bad backup path');
  const full = path.join(base, ...segs);
  if (!inside(full, base) || full === base) throw new Error('bad backup path');
  return full;
}
async function backupIsComplete(id) {
  if (completeBackups.has(id)) return true;
  try {
    const m = JSON.parse(await fsp.readFile(path.join(backupDir(id), 'manifest.json'), 'utf8'));
    if (m && m.complete === true) { completeBackups.add(id); return true; }
  } catch { /* no manifest yet */ }
  return false;
}
ipcMain.handle('backup:begin', mainOnly(async (_e, { resume = true } = {}) => {
  await fsp.mkdir(backupRoot(), { recursive: true });
  if (resume) {
    const newest = (await fsp.readdir(backupRoot())).filter(n => BACKUP_ID_RE.test(n)).sort().at(-1);
    if (newest && !(await backupIsComplete(newest))) {
      let manifest = null;
      try { manifest = JSON.parse(await fsp.readFile(path.join(backupDir(newest), 'manifest.json'), 'utf8')); } catch { manifest = null; }
      if (manifest && manifest.complete === false) return { id: newest, manifest };
    }
  }
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  await fsp.mkdir(backupDir(id));   // fails if it exists: never reuse a folder
  return { id, manifest: null };
}));
// Read one file back out of a COMPLETE backup (the load rungs restore a sound from it, spec §4 R11 step 5).
ipcMain.handle('backup:read', mainOnly(async (_e, id, rel) => {
  if (!(await backupIsComplete(id))) throw new Error('only a complete backup is read');
  const file = backupFile(id, rel);
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile() || st.size > 64 * 1024 * 1024) return null;
  return { bytes: new Uint8Array(await fsp.readFile(file)) };
}));
// The newest COMPLETE backup, for the My sounds checklist: { id, completedAt, files, bytes } or null.
// Only a --mock --mock-gates run answers with a simulated one (its userData is a throwaway folder).
ipcMain.handle('backup:latest', mainOnly(async () => {
  if (FLAGS.mock && FLAGS.mockGates) return { id: 'simulated', completedAt: APP_STARTED_AT, files: 0, bytes: 0, simulated: true };
  return soundstore.latestBackup(backupRoot());
}));
ipcMain.handle('backup:stat', mainOnly(async (_e, id, rel) => {
  try { const buf = await fsp.readFile(backupFile(id, rel)); return { exists: true, size: buf.length, sha256: sha256(buf) }; }
  catch (err) { if (err.code === 'ENOENT') return { exists: false }; throw err; }
}));
ipcMain.handle('backup:put', mainOnly(async (_e, id, rel, bytes) => {
  if (await backupIsComplete(id)) throw new Error('a complete backup is never changed');
  const file = backupFile(id, rel);
  if (!(bytes instanceof Uint8Array)) throw new Error('backup data must be bytes');
  const buf = Buffer.from(bytes);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file + '.tmp', buf);
  await fsp.rename(file + '.tmp', file);
  const back = await fsp.readFile(file);   // hash what is on disk, not what was meant to be
  return { size: back.length, sha256: sha256(back) };
}));
ipcMain.handle('backup:putManifest', mainOnly(async (_e, id, text) => {
  if (await backupIsComplete(id)) throw new Error('a complete backup is never changed');
  const m = JSON.parse(String(text));
  if (!m || m.format !== 'orba2-studio-device-backup/1' || m.id !== id) throw new Error('not a backup manifest');
  const file = path.join(backupDir(id), 'manifest.json');
  await fsp.writeFile(file + '.tmp', String(text));
  await fsp.rename(file + '.tmp', file);
  if (m.complete === true) completeBackups.add(id);
  return true;
}));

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

// ---- Add sound (src/main/soundstore.js; the screen is src/renderer/views/mysounds.js, on the Sounds page) -------------
// D8 (My sounds SPEC 4.4): no Windows file window. A sound file comes from the file list inside the app
// (below) or is dropped on the screen; the page never names a path.
// The file list inside the app (src/main/audiofind.js): a folder is read only when the user presses it.
// The page gets an opaque token per file (and its name, folder label, size, date and length), never a
// path; the paths stay here, for the newest listing only, and are never logged or sent. A token from an
// older listing is refused. A simulated run never lists a real folder (the page uses MOCK_LISTING).
const AUDIO_ROOTS = Object.freeze({
  toadd: ['Sounds to add', () => path.join(appDocs(), 'Sounds to add')],
  downloads: ['Downloads', () => app.getPath('downloads')],
  documents: ['Documents', () => app.getPath('documents')],
  music: ['Music', () => app.getPath('music')],
  desktop: ['Desktop', () => app.getPath('desktop')],
});
const NOT_LISTED = 'This file is no longer in the list. Press its folder again.';
let listed = new Map();   // token -> full path; newest listing only; never logged
let listSeq = 0;
ipcMain.handle('audio:list', mainOnly(async (_e, key) => {
  if (typeof key !== 'string' || !Object.hasOwn(AUDIO_ROOTS, key)) throw new Error('That folder is not offered here.');
  const my = ++listSeq;
  listed = new Map();
  const none = { key, files: [], skippedBig: 0, truncated: false };
  if (FLAGS.mock) return none;
  let dir;
  try { dir = AUDIO_ROOTS[key][1](); } catch { return none; }
  let res;
  // A file-system error names the path in its message: the page only ever gets this plain one.
  try { res = await audiofind.listAudio({ dir, label: AUDIO_ROOTS[key][0] }, [...soundstore.AUDIO_EXTS]); }
  catch { throw new Error('This folder could not be read.'); }
  const tokens = new Map();
  const files = res.files.map(f => {
    const token = crypto.randomBytes(8).toString('hex');
    tokens.set(token, f.full);
    return { token, name: f.name, where: f.where, size: f.size, mtimeMs: f.mtimeMs, ext: f.ext, seconds: f.seconds ?? null };
  });
  if (my === listSeq) listed = tokens;   // a listing that a newer press overtook gives tokens that never open
  return { key, skippedBig: res.skippedBig, truncated: res.truncated, files };
}));
// J2: a row the file list cannot read comes back as { refused: { code, text } }, never as a thrown error:
// a thrown error reaches the page only as words, and the page decides by the code what Main offers
// ('notListed' and 'gone': Look again; 'type' and 'size': lasting, the next row; 'read': busy, locked,
// only in the cloud or timed out, Try X again). text is plain and names no path.
const LISTED_CODES = new Set(['type', 'size', 'gone', 'read']);
ipcMain.handle('audio:openListed', mainOnly(async (_e, token) => {
  const full = typeof token === 'string' ? listed.get(token) : null;
  if (!full) return { refused: { code: 'notListed', text: NOT_LISTED } };
  try {
    return await soundstore.readPickedAudio(full);   // the checked read: its plain messages never name the path
  } catch (e) {
    const code = LISTED_CODES.has(e?.kind) ? e.kind : 'read';
    const text = String(e?.message || '');
    return { refused: { code, text: !text || /\\|[A-Za-z]:\/|['"`]\//.test(text) ? 'This file could not be opened.' : text.slice(0, 200) } };
  }
}));
// --- songs --- The Songs screen (src/main/songlib.js; the screen is src/renderer/views/songs.js). Read-only but for
// one write: a NEW dated copy of the Orba's song in userData\songs. The song folders are fixed (the Artiphon factory and
// user Songs folders, the app's device backups, userData\songs); a simulated run reads the factory songs and its own
// throwaway userData only. MIDI files come from the file list inside the app (tokens, as audio:list; never a path).
const songlib = require('./songlib');
const songsSaved = () => path.join(app.getPath('userData'), 'songs');
ipcMain.handle('songs:scan', mainOnly(async () => {
  const artiphonRoots = library.ROOTS.filter(r => !FLAGS.mock || r.kind === 'factory');
  const roots = await songlib.songRoots({ artiphonRoots, backupRoot: backupRoot(), savedRoot: songsSaved() });
  return songlib.scanSongs(roots);
}));
ipcMain.handle('songs:saveOrbaCopy', mainOnly(async (_e, { data } = {}) => songlib.saveOrbaCopy(songsSaved(), Buffer.from(String(data ?? ''), 'base64'))));
const MIDI_ROOTS = Object.freeze({ music: AUDIO_ROOTS.music, documents: AUDIO_ROOTS.documents, downloads: AUDIO_ROOTS.downloads, desktop: AUDIO_ROOTS.desktop });
let midiListed = new Map();   // token -> full path; newest listing only; never logged
ipcMain.handle('songs:listMidi', mainOnly(async (_e, key) => {
  if (typeof key !== 'string' || !Object.hasOwn(MIDI_ROOTS, key)) throw new Error('That folder is not offered here.');
  midiListed = new Map();
  const none = { key, files: [], truncated: false };
  if (FLAGS.mock) return none;   // a simulated run never lists a real folder (the page shows stand-in files)
  let dir;
  try { dir = MIDI_ROOTS[key][1](); } catch { return none; }
  let res;
  try { res = await songlib.listMidi({ dir, label: MIDI_ROOTS[key][0] }); } catch { throw new Error('This folder could not be read.'); }
  const tokens = new Map();
  const files = res.files.map(f => { const token = crypto.randomBytes(8).toString('hex'); tokens.set(token, f.full); return { token, name: f.name, where: f.where, size: f.size, mtimeMs: f.mtimeMs }; });
  midiListed = tokens;
  return { key, truncated: res.truncated, files };
}));
ipcMain.handle('songs:openMidi', mainOnly(async (_e, token) => {
  const full = typeof token === 'string' ? midiListed.get(token) : null;
  if (!full) return { refused: 'This file is no longer in the list. Press its folder again.' };
  try { const r = await songlib.readMidi(full); return { name: r.name, bytes: new Uint8Array(r.bytes) }; }
  catch (e) { const t = String(e?.message || ''); return { refused: !t || /\\|[A-Za-z]:\//.test(t) ? 'This file could not be opened.' : t.slice(0, 200) }; }
}));
// --- songs ---
// Made sounds live in userData (not the OneDrive Documents folder: online-only files and sync locks
// would break a re-check before a send); a simulated run's userData is already a throwaway folder.
const soundsRoot = () => path.join(app.getPath('userData'), 'sounds');
let soundStoreInstance = null;
const sounds = () => (soundStoreInstance ??= soundstore.createSoundStore(soundsRoot(), { trash: p => shell.trashItem(p) }));
ipcMain.handle('sounds:save', mainOnly((_e, obj) => sounds().save(obj)));
ipcMain.handle('sounds:list', mainOnly(() => sounds().list()));
ipcMain.handle('sounds:read', mainOnly((_e, id) => sounds().read(id)));
ipcMain.handle('sounds:update', mainOnly((_e, id, patch) => sounds().update(id, patch)));
ipcMain.handle('sounds:trash', mainOnly((_e, id) => sounds().trash(id)));
ipcMain.handle('sounds:openFolder', mainOnly(async () => {
  await fsp.mkdir(soundsRoot(), { recursive: true });
  return shell.openPath(soundsRoot());
}));
// Spec K10: Artiphon Connect talks to the Orba over its own serial port, which nothing else here can
// see. The page asks before a transfer and again before every file; the check never blocks the main
// process (async tasklist). A check that cannot run is a refusal too.
ipcMain.handle('orba:connectCheck', mainOnly(async () => {
  if (FLAGS.mock) return FLAGS.mockConnectOpen ? 'Artiphon Connect is open. Close it, then try again.' : null;
  try {
    return (await automation.isConnectRunning()) ? 'Artiphon Connect is open. Close it, then try again.' : null;
  } catch (err) {
    process.stdout.write(`[connect] the Artiphon Connect check failed: ${err.message}\n`);
    return 'This app could not check whether Artiphon Connect is open. Close Connect if it is open, then try again.';
  }
}));
// The unfinished-transfer marker: set when a transfer takes the Orba, cleared only after a run that
// did not stop, so a reload, crash or close during a send is still known to the next page.
let transferStateInstance = null;
const transferState = () => (transferStateInstance ??= soundstore.createTransferState(path.join(app.getPath('userData'), 'transfer-state.json')));
ipcMain.handle('transfer:get', mainOnly(() => transferState().get()));
ipcMain.handle('transfer:set', mainOnly((_e, obj) => transferState().set(obj)));
ipcMain.handle('transfer:clear', mainOnly(() => transferState().clear()));
ipcMain.handle('power:keepAwake', mainOnly((_e, on) => keepAwake(on === true)));
// The busy note: text, null, or (P4b2b, plan 2.13) the remove's { text, kind: 'removing', title }. A note that is
// refused changes nothing. null does not end a remove's close that waits: the page clears its note after the run's
// records and only then says closeReady, so main never cuts off those writes.
ipcMain.handle('app:busy', mainOnly((_e, v) => {
  const o = v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  const text = o ? o.text : v;
  if (text !== null && text !== undefined && typeof text !== 'string') throw new Error('busy text must be text or null');
  if (o) {
    if (typeof o.text !== 'string') throw new Error('busy text must be text or null');
    if (!BUSY_KINDS.includes(o.kind)) throw new Error('busy kind is not known');
    if (o.title !== undefined && o.title !== null && typeof o.title !== 'string') throw new Error('busy title must be text');
    if (Object.keys(o).some(k => !BUSY_NOTE_KEYS.includes(k))) throw new Error('busy note has fields that are not known');
  }
  const clean = String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
  if (o && !clean) throw new Error('busy note needs its text');
  busyText = clean || null;
  busyKind = busyText && o ? o.kind : null;
  busyTitle = busyText && o ? String(o.title ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60) || null : null;
  if (!busyText) closeConfirmed = false;
  return busyText !== null;
}));
// P4b2b (plan 2.13): the page's remove has stopped and its records are written: the close or reload asked during it
// goes on now. false when no close waits.
ipcMain.handle('app:closeReady', mainOnly(() => endRemoveClose('ready')));
// The loaded sound that is not kept yet (the close question above): { id, title, before, way?, part?, first? } or null.
ipcMain.handle('app:pendingBass', mainOnly((_e, obj) => {
  pendingBass = soundstore.cleanPendingBass(obj);
  return pendingBass !== null;
}));
// "Save a problem report": a fresh folder userData/reports/<time>/ with the page's text files, README.txt,
// versions.txt, transfer-state.json and the newest 3 app transcripts (src/main/reports.js), then the
// folder is opened. Nothing is uploaded. Refused while a transfer runs. The page's files leave out every
// PC path first (the home folder, userData, any quoted absolute path: an audio file's name with it).
ipcMain.handle('report:save', mainOnly(async (_e, opts) => {
  // J5: a check of the Orba (Check the Orba, Check X on the Orba) is named as a check, never as a transfer.
  if (busyText) {
    throw new Error(/^Checking\b/.test(busyText) ? 'refused: a check of the Orba is running; save the report after it ends'
      : /^Listing\b/.test(busyText) ? 'refused: a listing of the Orba is running; save the report after it ends'
        : 'refused: a transfer is running; save the report after it ends');
  }
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('refused: nothing to save');
  const userData = app.getPath('userData');
  const res = await reports.saveReport({
    root: path.join(userData, 'reports'),
    files: reports.redactFiles(opts.files, { home: os.homedir(), userData }),
    transcriptsDir: path.join(userData, 'file-transcripts'),
    transferStateFile: path.join(userData, 'transfer-state.json'),
    versions: {
      app: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
      os: `${os.type()} ${os.release()} (${process.arch})`, simulated: FLAGS.mock, mockGates: FLAGS.mockGates,
    },
  });
  // A hidden test run (--selftest, --screenshot) never opens a folder window.
  if (!FLAGS.selftest && !FLAGS.screenshot) {
    const err = await shell.openPath(res.dir);
    if (err) process.stdout.write(`[report] the report folder could not be opened: ${err}\n`);
  }
  return res;
}));

ipcMain.on('selftest:done', (e, result) => {
  if (!FLAGS.selftest || !fromMain(e)) return;
  process.stdout.write('SELFTEST_RESULT ' + JSON.stringify(result) + '\n');
  setTimeout(() => app.exit(result && result.ok ? 0 : 1), 100);
});

// ---- automation + Library Vault (src/main/automation.js, src/main/vault.js) -------------------
// Single instance (not for --mock / --selftest / --screenshot runs, which must run in parallel):
// a second copy started with "--do <actionId>" hands the command to the running app and quits.
// A --selftest run on the real Orba does take the lock, and is refused while it is held (spec K10).
const auto = automation.setup({ app, FLAGS, argv });
vault.register({ ipcMain, app, shell, mock: FLAGS.mock, isMainSender: fromMain });

app.whenReady().then(() => {
  if (auto.refused) {          // a real self-test while the app (or another real self-test) runs: nothing starts (K10)
    process.stdout.write(`${auto.refused}\nSELFTEST_RESULT ${JSON.stringify({ ok: false, results: { refused: auto.refused } })}\n`);
    app.exit(1);
    return;
  }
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
