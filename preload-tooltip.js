const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tooltipApi', {
  onContent: (callback) =>
    ipcRenderer.on('usage-tooltip:content', (_e, payload) => callback(payload)),
});
