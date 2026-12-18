const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onToggleService: (callback) => ipcRenderer.on('toggle-service', (_e, index) => callback(index)),
  getVersion: () => ipcRenderer.invoke('app:version'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  restartForUpdate: () => ipcRenderer.invoke('update:restart'),
  openReleases: (url) => ipcRenderer.invoke('update:open-releases', url),
  onUpdateStatus: (callback) => ipcRenderer.on('update:status', (_e, status) => callback(status)),
});
