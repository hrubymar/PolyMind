const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onToggleService: (callback) => ipcRenderer.on('toggle-service', (_e, index) => callback(index)),
  getVersion: () => ipcRenderer.invoke('app:version'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  restartForUpdate: () => ipcRenderer.invoke('update:restart'),
  openReleases: (url) => ipcRenderer.invoke('update:open-releases', url),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  usageTooltipShow: (payload) => ipcRenderer.send('usage-tooltip:show', payload),
  usageTooltipHide: () => ipcRenderer.send('usage-tooltip:hide'),
  onUpdateStatus: (callback) => ipcRenderer.on('update:status', (_e, status) => callback(status)),
  onTogglePolymind: (callback) => ipcRenderer.on('toggle-polymind', () => callback()),
  log: (event, data, level) => ipcRenderer.send('log:write', { event, data, level }),
  getLogPath: () => ipcRenderer.invoke('log:path'),
  readLog: () => ipcRenderer.invoke('log:read'),
  openLog: () => ipcRenderer.invoke('log:open'),
  showLogFolder: () => ipcRenderer.invoke('log:show'),
  notify: (title, body) => ipcRenderer.send('app:notify', { title, body }),
});
