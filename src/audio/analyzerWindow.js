const path = require('path');
const { BrowserWindow, ipcMain, session } = require('electron');
const { resolveCaptureTarget } = require('./device');
const { createFfmpegCapture } = require('./ffmpegCapture');
const { log } = require('../log');

function createAnalyzer({ obs, getConfig, audioBus }) {
  let win = null;
  let lastKey = '';
  let starting = false;
  let lastTarget = null;
  const ffmpegCapture = createFfmpegCapture({ audioBus, getConfig });

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      show: false,
      width: 320,
      height: 200,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(__dirname, 'analyzer-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.webContents.on('console-message', (_event, _level, message) => {
      log(`Analizador: ${message}`);
    });
    win.webContents.on('did-fail-load', (_event, code, desc) => {
      log(`Analizador: no cargó (${code}) ${desc}`);
    });
    win.loadFile(path.join(__dirname, 'analyzer.html'));
    return win;
  }

  async function start() {
    const cfg = getConfig().audioLive || {};
    if (cfg.enabled === false) {
      stopCapture();
      return;
    }
    if (starting) return;
    starting = true;
    try {
      const target = await resolveCaptureTarget({ obs, deviceName: cfg.deviceName });
      lastTarget = target;
      const key = JSON.stringify({
        deviceId: target.deviceId,
        label: target.label,
        deviceName: cfg.deviceName || '',
        settings: cfg,
      });
      const window = ensureWindow();
      if (window.webContents.isLoading()) {
        await new Promise((resolve) => window.webContents.once('did-finish-load', resolve));
      }
      if (key === lastKey) return;
      window.webContents.send('audio:start', {
        target: {
          ...target,
          useDefault: !target.label,
        },
        settings: cfg,
      });
      lastKey = key;
      log(
        `Audio en vivo: escuchando ${target.inputName}` +
          (target.label ? ` (${target.label})` : ' (micrófono predeterminado)')
      );
    } catch (error) {
      log(`Audio en vivo: no se pudo preparar el micrófono: ${error.message}`);
      audioBus.emit('status', { ok: false, error: error.message });
    } finally {
      starting = false;
    }
  }

  function stopCapture() {
    lastKey = '';
    ffmpegCapture.stop();
    if (win && !win.isDestroyed()) win.webContents.send('audio:stop');
  }

  ipcMain.handle('audio:devices', async () => []);
  ipcMain.on('audio:report', (_event, sample) => audioBus.emit('report', sample));
  ipcMain.on('audio:status', (_event, status) => {
    if (!status?.ok && status?.fallback && lastTarget?.label) {
      ffmpegCapture.start(lastTarget.label);
      return;
    }
    audioBus.emit('status', status);
    if (!status?.ok) {
      lastKey = '';
      if (status?.retry) setTimeout(() => start(), 800);
    }
  });

  const poll = setInterval(() => start(), 5000);

  return {
    start,
    stop() {
      clearInterval(poll);
      stopCapture();
    },
    ensureWindow,
  };
}

module.exports = { createAnalyzer };
