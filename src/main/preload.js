// Narrow bridge between the renderer and the main process. No raw Node access in the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
  flags: () => ipcRenderer.invoke('app:flags'),
  version: () => ipcRenderer.invoke('app:version'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (obj) => ipcRenderer.invoke('settings:set', obj),
  scanLibrary: () => ipcRenderer.invoke('library:scan'),
  readPreset: (part, fileName) => ipcRenderer.invoke('library:readPreset', part, fileName),
  readSong: (fileName) => ipcRenderer.invoke('library:readSong', fileName),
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

// Looper Remote page (remote.html): send an action id, receive status pushes. The main process
// only accepts 'remote:run' from the Remote window itself.
contextBridge.exposeInMainWorld('orbaRemote', {
  run: (id) => ipcRenderer.send('remote:run', String(id)),
  hello: () => ipcRenderer.send('remote:hello'),
  onStatus: (cb) => { ipcRenderer.on('remote:status', (_e, s) => cb(s)); },
});
