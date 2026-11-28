// Looper Remote window (remote.html) bridge: only what remote.js uses. Send an action id, say hello
// (to get the latest status), receive status pushes. No settings, files, baseline or vault access;
// the main process also accepts 'remote:run' / 'remote:hello' only from the Remote window itself.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orbaRemote', {
  run: (id) => ipcRenderer.send('remote:run', String(id)),
  hello: () => ipcRenderer.send('remote:hello'),
  onStatus: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('remote:status', (_e, s) => cb(s));
  },
});
