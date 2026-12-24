const { contextBridge, ipcRenderer } = require('electron');

let currentListener = null;

contextBridge.exposeInMainWorld('tooltipApi', {
  // Opakovaná registrace předchozí listener nahradí a vrácená
  // funkce ho umí odhlásit – jinak se listenery hromadily.
  onContent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    if (currentListener) {
      ipcRenderer.removeListener('usage-tooltip:content', currentListener);
    }
    const listener = (_e, payload) => callback(payload);
    currentListener = listener;
    ipcRenderer.on('usage-tooltip:content', listener);
    return () => {
      if (currentListener === listener) currentListener = null;
      ipcRenderer.removeListener('usage-tooltip:content', listener);
    };
  },
});
