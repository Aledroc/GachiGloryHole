const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ggh', {
  checkEngine: () => ipcRenderer.invoke('engine:check'),
  downloadEngine: () => ipcRenderer.invoke('engine:download'),
  connect: (payload) => ipcRenderer.invoke('engine:connect', payload),
  disconnect: () => ipcRenderer.invoke('engine:disconnect'),
  benchmarkRelays: () => ipcRenderer.invoke('engine:benchmark-relays'),
  loadConfig: () => ipcRenderer.invoke('config:load'),
  saveConfig: (partial) => ipcRenderer.invoke('config:save', partial),
  copyText: (text) => ipcRenderer.invoke('app:copy', text),
  pasteText: () => ipcRenderer.invoke('app:paste'),
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  getSystemStatus: () => ipcRenderer.invoke('system:status'),
  relaunchAsAdmin: () => ipcRenderer.invoke('system:relaunch-admin'),
  setupPermissions: () => ipcRenderer.invoke('system:setup-permissions'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdaterStatus: (cb) => {
    ipcRenderer.on('updater:status', (_e, data) => cb(data));
  },
  onStatus: (cb) => {
    ipcRenderer.on('engine:status', (_e, data) => cb(data));
  },
  onLog: (cb) => {
    ipcRenderer.on('engine:log', (_e, data) => cb(data));
  },
  onDownloadProgress: (cb) => {
    ipcRenderer.on('engine:download-progress', (_e, data) => cb(data));
  }
});
