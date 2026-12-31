const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('notifyBridge', {
  onData: (cb) => ipcRenderer.on('notify:data', (_e, d) => cb(d)),
  hide: () => ipcRenderer.send('notify:hide'),
  open: () => ipcRenderer.send('notify:open'),
});
