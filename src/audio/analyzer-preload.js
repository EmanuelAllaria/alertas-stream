const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('audioApi', {
  onStart: (handler) => ipcRenderer.on('audio:start', (_event, payload) => handler(payload)),
  onStop: (handler) => ipcRenderer.on('audio:stop', () => handler()),
  devices: () => ipcRenderer.invoke('audio:devices'),
  report: (payload) => ipcRenderer.send('audio:report', payload),
  status: (payload) => ipcRenderer.send('audio:status', payload),
});
