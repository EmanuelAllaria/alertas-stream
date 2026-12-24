const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('alertsApi', {
  onConfig: (handler) => ipcRenderer.on('overlay:config', (_event, cfg) => handler(cfg)),
  onUpdate: (handler) => ipcRenderer.on('alerts:update', (_event, state) => handler(state)),
  resize: (height) => ipcRenderer.send('overlay:resize', height),
  dismiss: (id) => ipcRenderer.send('overlay:dismiss', id),
});
