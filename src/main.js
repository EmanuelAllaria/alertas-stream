const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen } = require('electron');
const { ObsClient } = require('./obs');
const { AlertManager } = require('./alertManager');
const { createAnalyzer } = require('./audio/analyzerWindow');
const { YouTubeAuth } = require('./youtube/auth');
const { ensureConfigFile, getConfigPath } = require('./paths');
const { log } = require('./log');

const OVERLAY_WIDTH = 620;
const TEST_ALERT_MS = 10000;

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let CONFIG_PATH = getConfigPath();

function loadConfig() {
  CONFIG_PATH = ensureConfigFile();
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

/** Círculo de color para el icono de la bandeja (BGRA). */
function circleIcon([r, g, b]) {
  const size = 16;
  const buffer = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = Math.hypot(x - center, y - center) <= size / 2 - 1;
      const i = (y * size + x) * 4;
      buffer[i] = b;
      buffer[i + 1] = g;
      buffer[i + 2] = r;
      buffer[i + 3] = inside ? 255 : 0;
    }
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size });
}

const ICONS = {
  ok: circleIcon([46, 204, 113]),
  warning: circleIcon([241, 196, 15]),
  error: circleIcon([231, 76, 60]),
};

let config;
let obs;
let alerts;
let overlay;
let tray;
let analyzer;
let youtubeAuth;
let hideTimer = null;

function createOverlay() {
  overlay = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: 160,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    backgroundColor: '#111111',
    webPreferences: {
      preload: path.join(__dirname, 'overlay', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true);
  overlay.loadFile(path.join(__dirname, 'overlay', 'index.html'));
  overlay.webContents.on('did-finish-load', () => {
    overlay.webContents.send('overlay:config', config.overlay || {});
    sendState({ alerts: alerts.list(), resolved: [] });
  });
  positionOverlay(160);
}

function positionOverlay(height) {
  const { workArea } = screen.getPrimaryDisplay();
  const x = Math.round(workArea.x + (workArea.width - OVERLAY_WIDTH) / 2);
  overlay.setBounds({ x, y: workArea.y + 12, width: OVERLAY_WIDTH, height });
}

function sendState(state) {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.webContents.send('alerts:update', state);

  clearTimeout(hideTimer);
  if (state.alerts.length > 0) {
    if (!overlay.isVisible()) overlay.showInactive();
    overlay.setAlwaysOnTop(true, 'screen-saver');
  } else if (state.resolved.length > 0) {
    const resolvedMs = ((config.overlay || {}).resolvedMessageSec ?? 3) * 1000;
    hideTimer = setTimeout(() => {
      if (alerts.list().length === 0) overlay.hide();
    }, resolvedMs);
  } else {
    overlay.hide();
  }
}

function updateTray() {
  if (!tray) return;
  const list = alerts.list();
  const hasCritical = list.some((a) => a.level === 'critical');
  const icon = !obs.connected || hasCritical ? 'error' : list.length ? 'warning' : 'ok';
  tray.setImage(ICONS[icon]);

  const status = obs.connected ? 'Conectado a OBS' : 'Desconectado de OBS';
  const youtubeStatus = youtubeAuth?.isConnected()
    ? 'YouTube conectado'
    : youtubeAuth?.isConfigured()
      ? 'YouTube sin conectar'
      : 'YouTube sin configurar';
  const summary = list.length ? `${list.length} alerta(s) activa(s)` : 'Sin alertas';
  tray.setToolTip(`Alertas stream - ${status} - ${summary}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      { label: youtubeStatus, enabled: false },
      { label: summary, enabled: false },
      { type: 'separator' },
      { label: 'Probar alerta', click: testAlert },
      {
        label: youtubeAuth?.isConnected() ? 'Reconectar YouTube' : 'Conectar YouTube',
        click: connectYouTube,
      },
      {
        label: 'Mostrar avisos',
        enabled: list.length > 0,
        click: () => overlay.showInactive(),
      },
      { type: 'separator' },
      { label: 'Salir', click: () => app.quit() },
    ])
  );
}

async function connectYouTube() {
  if (!youtubeAuth) return;
  try {
    await youtubeAuth.connect();
    alerts.resolve('youtube-auth');
    updateTray();
  } catch (error) {
    log(`YouTube: no se pudo conectar (${error.message})`);
    alerts.raise('youtube-auth', {
      level: 'warning',
      title: 'Falta conectar YouTube',
      detail: error.message,
    });
  }
}

function testAlert() {
  alerts.raise('test', {
    level: 'critical',
    title: 'ALERTA DE PRUEBA',
    detail: 'Así se ve un aviso. Se resuelve sola en 10 segundos.',
    dismissable: true,
  });
  setTimeout(() => alerts.resolve('test'), TEST_ALERT_MS);
}

app.whenReady().then(() => {
  config = loadConfig();
  alerts = new AlertManager();
  obs = new ObsClient(config.obs);
  youtubeAuth = new YouTubeAuth({ getConfig: () => config });
  youtubeAuth.on('changed', updateTray);

  createOverlay();
  tray = new Tray(ICONS.error);
  tray.on('click', () => tray.popUpContextMenu());

  alerts.on('change', (state) => {
    sendState(state);
    updateTray();
  });
  obs.on('connected', updateTray);
  obs.on('disconnected', updateTray);

  ipcMain.on('overlay:resize', (_event, height) => {
    positionOverlay(Math.max(80, Math.min(Math.ceil(height), 900)));
  });
  ipcMain.on('overlay:dismiss', (_event, id) => alerts.dismiss(id));

  const audioBus = new EventEmitter();
  analyzer = createAnalyzer({ obs, getConfig: () => config, audioBus });
  analyzer.ensureWindow();

  alerts.loadRules({ obs, config, audioBus, getConfig: () => config, youtubeAuth });
  updateTray();
  obs.start();
  analyzer.start();
  obs.on('connected', () => analyzer.start());

  fs.watchFile(CONFIG_PATH, { interval: 1500 }, () => {
    try {
      const next = loadConfig();
      config = next;
      overlay?.webContents.send('overlay:config', config.overlay || {});
      obs.updateConfig(config.obs);
      analyzer.start();
      youtubeAuth?.reloadToken();
      updateTray();
      log('config.json recargado.');
    } catch (err) {
      log(`config.json inválido al guardar: ${err.message}`);
    }
  });

  log('Alertas stream iniciado. Icono en la bandeja del sistema.');
});

app.on('window-all-closed', (event) => event.preventDefault());

app.on('before-quit', () => {
  fs.unwatchFile(CONFIG_PATH);
  alerts?.stopRules();
  analyzer?.stop();
  youtubeAuth?.stop();
  obs?.stop();
});
