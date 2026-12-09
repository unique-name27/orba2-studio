// Narrow bridge between the main window's renderer and the main process. No raw Node access in the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
  flags: () => ipcRenderer.invoke('app:flags'),
  version: () => ipcRenderer.invoke('app:version'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (obj) => ipcRenderer.invoke('settings:set', obj),
  scanLibrary: () => ipcRenderer.invoke('library:scan'),
  readPreset: (part, fileName) => ipcRenderer.invoke('library:readPreset', part, fileName),
  readSong: (fileName) => ipcRenderer.invoke('library:readSong', fileName),
  readLibraryBytes: (part, fileName) => ipcRenderer.invoke('library:readPresetBytes', part, fileName),
  readUserSampleBytes: (pool, fileName) => ipcRenderer.invoke('library:readUserSampleBytes', pool, fileName),
  // --mock --mock-connect only (main refuses it otherwise): the stand-in Connect sound MockConn1 (SPEC 5.1).
  mockConnect: (sound) => ipcRenderer.invoke('library:mockConnect', sound),
  // Device backup folder (files-backup self-test, spec rung R7): userData/device-backup/<id>/.
  backup: {
    begin: (opts) => ipcRenderer.invoke('backup:begin', opts),
    stat: (id, rel) => ipcRenderer.invoke('backup:stat', id, rel),
    read: (id, rel) => ipcRenderer.invoke('backup:read', id, rel),
    put: (id, rel, bytes) => ipcRenderer.invoke('backup:put', id, rel, bytes),
    putManifest: (id, text) => ipcRenderer.invoke('backup:putManifest', id, text),
    // The newest complete backup (id, completedAt, files, bytes; simulated: true only with --mock-gates), or null.
    latest: () => ipcRenderer.invoke('backup:latest'),
  },
  saveFile: (opts) => ipcRenderer.invoke('file:save', opts),
  saveAuto: (opts) => ipcRenderer.invoke('file:saveAuto', opts),
  reveal: (p) => ipcRenderer.invoke('file:reveal', p),
  openFolder: (sub) => ipcRenderer.invoke('file:openFolder', sub),
  selftestDone: (result) => ipcRenderer.send('selftest:done', result),
  getBaseline: () => ipcRenderer.invoke('baseline:get'),
  saveBaseline: (obj) => ipcRenderer.invoke('baseline:save', obj),
  appendJournal: (entry) => ipcRenderer.invoke('journal:append', entry),
  setZoom: (f) => ipcRenderer.invoke('app:setZoom', f),
  userData: () => ipcRenderer.invoke('app:userData'),
  data: {
    append: (area, name, text) => ipcRenderer.invoke('data:append', area, name, text),
    write: (area, name, text) => ipcRenderer.invoke('data:write', area, name, text),
    read: (area, name) => ipcRenderer.invoke('data:read', area, name),
    list: (area) => ipcRenderer.invoke('data:list', area),
    remove: (area, name) => ipcRenderer.invoke('data:remove', area, name),
  },

  // ---- Add sound (src/main/soundstore.js) ----
  // No open dialog (D8): sound files come from the file list inside the app, or are dropped on the page.
  // The file list inside the app: one folder (toadd, downloads, documents, music, desktop), read when
  // pressed -> { key, files: [{ token, name, where, size, mtimeMs, ext, seconds }], skippedBig, truncated }.
  // A token stands for one file of the newest listing; the page never gets a path.
  listAudio: (key) => ipcRenderer.invoke('audio:list', key),
  // One listed file by its token: { name, size, bytes }, with the checks and plain messages of soundstore.readPickedAudio.
  openListedAudio: (token) => ipcRenderer.invoke('audio:openListed', token),
  // Sounds made here, kept on the PC (userData/sounds/<id>/).
  sounds: {
    save: (obj) => ipcRenderer.invoke('sounds:save', obj),
    list: () => ipcRenderer.invoke('sounds:list'),
    read: (id) => ipcRenderer.invoke('sounds:read', id),
    update: (id, patch) => ipcRenderer.invoke('sounds:update', id, patch),
    trash: (id) => ipcRenderer.invoke('sounds:trash', id),
    openFolder: () => ipcRenderer.invoke('sounds:openFolder'),
  },
  // --- songs --- The Songs screen (src/main/songlib.js): the songs on this PC as { songs: [{ kind, label, file, text,
  // size, mtimeMs, backupId }], truncated } (read-only, never a path); a NEW dated copy of the Orba's song (base64 bytes)
  // in userData/songs; the MIDI files of one folder (music, documents, downloads, desktop) as tokens, and one by token.
  songs: {
    scan: () => ipcRenderer.invoke('songs:scan'),
    saveOrbaCopy: (data) => ipcRenderer.invoke('songs:saveOrbaCopy', { data }),
    listMidi: (key) => ipcRenderer.invoke('songs:listMidi', key),
    openMidi: (token) => ipcRenderer.invoke('songs:openMidi', token),
  },
  // --- songs ---
  // null, or a plain reason not to talk to the Orba (Artiphon Connect is open, or the check failed).
  connectCheck: () => ipcRenderer.invoke('orba:connectCheck'),
  // The unfinished-transfer marker (userData/transfer-state.json).
  transferState: {
    get: () => ipcRenderer.invoke('transfer:get'),
    set: (obj) => ipcRenderer.invoke('transfer:set', obj),
    clear: () => ipcRenderer.invoke('transfer:clear'),
  },
  keepAwake: (on) => ipcRenderer.invoke('power:keepAwake', !!on),
  // The busy note: text, null, or a remove's { text, kind: 'removing', title } (passed on as it is; main checks it).
  setBusy: (text) => ipcRenderer.invoke('app:busy', text ?? null),
  // P4b2b (SPEC 6.5 D11): after "Close anyway" during a remove, main asks the page to stop it (onStopRemove; returns an
  // unsubscribe), and the page says closeReady once the run has stopped and its records are written.
  closeReady: () => ipcRenderer.invoke('app:closeReady'),
  onStopRemove: (cb) => { const fn = () => cb(); ipcRenderer.on('app:stopRemove', fn); return () => ipcRenderer.removeListener('app:stopRemove', fn); },
  // The loaded sound that is not kept yet ({ id, title, before, way } or null; way: the way back on
  // screen, putBack | stock): closing asks first and names that button.
  setPendingBass: (obj) => ipcRenderer.invoke('app:pendingBass', obj ?? null),
  // The close question's "Go back to the app": show the Put back button. Returns an unsubscribe.
  onShowPutBack: (cb) => { const fn = () => cb(); ipcRenderer.on('app:showPutBack', fn); return () => ipcRenderer.removeListener('app:showPutBack', fn); },
  // "Save a problem report": { files: [{ name, text, about? }] } -> { dir, written, skipped }; opens the folder.
  saveReport: (opts) => ipcRenderer.invoke('report:save', opts),
  // --- pads ---
  // The Pads screen: the factory drum samples on this PC (read-only; names only, never a path).
  pads: {
    listFactory: () => ipcRenderer.invoke('pads:listFactory'),
    readFactory: (pool, sub, file) => ipcRenderer.invoke('pads:readFactory', pool, sub, file),
  },
  // --- end pads ---

  // ---- automation bridge (src/main/automation.js <-> src/renderer/engines/bridge.js) ----
  // Commands from the Looper Remote, the CLI (--do), the named pipe and global hotkeys arrive as
  // { id, source, rid }; the bridge runs them through the action registry and answers by rid.
  onAction: (cb) => { const fn = (_e, msg) => cb(msg); ipcRenderer.on('action:run', fn); return () => ipcRenderer.removeListener('action:run', fn); },
  onBridgeQuery: (cb) => { const fn = (_e, q) => cb(q); ipcRenderer.on('bridge:query', fn); return () => ipcRenderer.removeListener('bridge:query', fn); },
  bridgeReady: () => ipcRenderer.invoke('bridge:ready'),
  bridgeResult: (rid, ok, message) => ipcRenderer.send('bridge:result', rid, !!ok, String(message ?? '')),
  bridgeStatus: (obj) => ipcRenderer.send('bridge:status', obj),
  automationInfo: () => ipcRenderer.invoke('automation:info'),
  remote: {
    open: () => ipcRenderer.invoke('remote:open'),
    close: () => ipcRenderer.invoke('remote:close'),
    toggle: () => ipcRenderer.invoke('remote:toggle'),
    isOpen: () => ipcRenderer.invoke('remote:isOpen'),
    place: (corner) => ipcRenderer.invoke('remote:place', corner),
    onState: (cb) => { const fn = (_e, s) => cb(s); ipcRenderer.on('remote:state', fn); return () => ipcRenderer.removeListener('remote:state', fn); },
  },
  shortcuts: { create: () => ipcRenderer.invoke('shortcuts:create') },
  vault: {
    create: () => ipcRenderer.invoke('vault:create'),
    open: () => ipcRenderer.invoke('vault:open'),
    list: () => ipcRenderer.invoke('vault:list'),
    onProgress: (cb) => { const fn = (_e, p) => cb(p); ipcRenderer.on('vault:progress', fn); return () => ipcRenderer.removeListener('vault:progress', fn); },
  },
  hotkeys: {
    get: () => ipcRenderer.invoke('hotkeys:get'),
    set: (patch) => ipcRenderer.invoke('hotkeys:set', patch),
  },
});

// The Looper Remote window does not get this bridge: it loads remote-preload.js (window.orbaRemote only).
