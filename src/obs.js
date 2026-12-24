const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { OBSWebSocket, EventSubscription } = require('obs-websocket-js');
const { log } = require('./log');

/** Lee puerto/contraseña directamente de la config local de OBS Studio si existe en esta PC. */
function readLocalObsWebSocketConfig() {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const obsCfgPath = path.join(appData, 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json');
  try {
    if (!fs.existsSync(obsCfgPath)) return null;
    return JSON.parse(fs.readFileSync(obsCfgPath, 'utf8'));
  } catch {
    return null;
  }
}

class ObsClient extends EventEmitter {
  constructor(cfg = {}) {
    super();
    this.connected = false;
    this.stopped = false;
    this.reconnectTimer = null;
    this.connecting = false;

    this.obs = new OBSWebSocket();
    this.obs.on('ConnectionClosed', (error) => this.handleClosed(error));
    this.applyConfig(cfg);
  }

  applyConfig({ host = '127.0.0.1', port = 4455, password = '', reconnectIntervalMs = 3000 } = {}) {
    this.host = host;
    this.port = port;
    this.url = `ws://${host}:${port}`;
    this.password = password || undefined;
    this.reconnectIntervalMs = reconnectIntervalMs;
  }

  async updateConfig(cfg = {}) {
    const prevUrl = this.url;
    const prevPassword = this.password;
    this.applyConfig(cfg);
    if (prevUrl === this.url && prevPassword === this.password) return;
    log(`Config de OBS actualizada (${this.url}), reconectando...`);
    clearTimeout(this.reconnectTimer);
    if (this.connected) {
      try {
        await this.obs.disconnect();
      } catch {
        // ignorar
      }
      this.connected = false;
    }
    this.connect();
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    try {
      await this.obs.disconnect();
    } catch {
      // ya estaba desconectado
    }
  }

  resolveCandidateCredentials() {
    const candidates = [{ url: this.url, password: this.password }];
    const localCfg = readLocalObsWebSocketConfig();
    if (localCfg && localCfg.server_enabled !== false) {
      const localPort = localCfg.server_port || this.port || 4455;
      const localUrl = `ws://127.0.0.1:${localPort}`;
      const localPassword = localCfg.auth_required ? localCfg.server_password || undefined : undefined;
      const duplicate = candidates.some(
        (c) => c.url === localUrl && (c.password || '') === (localPassword || '')
      );
      if (!duplicate) {
        candidates.push({ url: localUrl, password: localPassword, fromLocalObs: true });
      }
    }
    return candidates;
  }

  async connect() {
    if (this.stopped || this.connecting || this.connected) return;
    this.connecting = true;

    let lastError = null;
    for (const candidate of this.resolveCandidateCredentials()) {
      try {
        const { obsWebSocketVersion } = await this.obs.connect(candidate.url, candidate.password, {
          eventSubscriptions: EventSubscription.All | EventSubscription.InputVolumeMeters,
        });
        this.connecting = false;
        this.connected = true;
        const origin = candidate.fromLocalObs ? ' [auto-detectado de OBS local]' : '';
        log(`Conectado a OBS (${candidate.url}, obs-websocket ${obsWebSocketVersion})${origin}`);
        this.emit('connected');
        return;
      } catch (error) {
        lastError = error;
      }
    }

    this.connecting = false;
    log(`No se pudo conectar a OBS: ${lastError?.message || 'error desconocido'}`);
    this.emit('connectFailed', lastError);
    this.scheduleReconnect();
  }

  handleClosed(error) {
    if (!this.connected) return;
    this.connected = false;
    log(`Se perdió la conexión con OBS${error?.message ? `: ${error.message}` : ''}`);
    this.emit('disconnected', error);
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectIntervalMs);
  }

  /** Suscribe a un evento de OBS (StreamStateChanged, InputVolumeMeters, etc.). */
  onEvent(eventName, handler) {
    this.obs.on(eventName, handler);
  }

  /** Hace un request a OBS; rechaza si OBS no contesta en timeoutMs. */
  call(requestType, requestData, timeoutMs = 5000) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`OBS no respondió a ${requestType} en ${timeoutMs} ms`);
        error.code = 'TIMEOUT';
        reject(error);
      }, timeoutMs);
    });
    return Promise.race([this.obs.call(requestType, requestData), timeout]).finally(() =>
      clearTimeout(timer)
    );
  }
}

module.exports = { ObsClient };
