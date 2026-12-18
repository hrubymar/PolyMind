const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onToggleService: (callback) => ipcRenderer.on('toggle-service', (_e, index) => callback(index)),
});
