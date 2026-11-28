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
});
