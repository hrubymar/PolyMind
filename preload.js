const { contextBridge, ipcRenderer } = require('electron');

// Každá registrace vrací funkci na odhlášení a opakovaná registrace
// téhož kanálu předchozí listener nahradí – jinak se při reloadu
// rendereru listenery hromadily a callback běžel víckrát.
const subscriptions = new Map();
function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const previous = subscriptions.get(channel);
  if (previous) ipcRenderer.removeListener(channel, previous);
  const listener = (_e, ...args) => callback(...args);
  subscriptions.set(channel, listener);
  ipcRenderer.on(channel, listener);
  return () => {
    if (subscriptions.get(channel) === listener) {
      subscriptions.delete(channel);
    }
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('desktop', {
  onToggleService: (callback) => subscribe('toggle-service', callback),
  getVersion: () => ipcRenderer.invoke('app:version'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  restartForUpdate: () => ipcRenderer.invoke('update:restart'),
  openReleases: (url) => ipcRenderer.invoke('update:open-releases', url),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  usageTooltipShow: (payload) => ipcRenderer.send('usage-tooltip:show', payload),
  usageTooltipHide: () => ipcRenderer.send('usage-tooltip:hide'),
  onUpdateStatus: (callback) => subscribe('update:status', callback),
  onTogglePolymind: (callback) => subscribe('toggle-polymind', callback),
  log: (event, data, level) => ipcRenderer.send('log:write', { event, data, level }),
  getLogPath: () => ipcRenderer.invoke('log:path'),
  readLog: () => ipcRenderer.invoke('log:read'),
  openLog: () => ipcRenderer.invoke('log:open'),
  showLogFolder: () => ipcRenderer.invoke('log:show'),
  shareLog: () => ipcRenderer.invoke('log:share'),
  exportLog: () => ipcRenderer.invoke('log:export'),
  notify: (title, body) => ipcRenderer.send('app:notify', { title, body }),
});
