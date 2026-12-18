const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onSetMode: (callback) => ipcRenderer.on('set-mode', (_e, mode) => callback(mode)),
});
