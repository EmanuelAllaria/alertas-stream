const { log } = require('../log');

const IDS = {
  down: 'stream-down',
  reconnecting: 'stream-reconnecting',
  stalled: 'stream-stalled',
  unstable: 'stream-unstable',
  obs: 'obs-disconnected',
};

const SKIPPED_WINDOW_MS = 10000;

module.exports = function createStreamDownRule({ obs, alerts, config }) {
  const cfg = config.streamDown || {};
  if (cfg.enabled === false) return null;

  const pollIntervalMs = cfg.pollIntervalMs ?? 2000;
  const stalledAfterMs = (cfg.stalledAfterSec ?? 10) * 1000;
  const skippedWarnPercent = cfg.skippedFramesWarnPercent ?? 5;
  const alertOnObsDisconnect = cfg.alertOnObsDisconnect ?? true;

  let lastOutputState = null;
  let stopRequested = false;
  let everConnected = false;
  let pollTimer = null;
  let polling = false;
  let lastBytes = 0;
  let lastProgressAt = Date.now();
  let frameHistory = [];

  function resetProgress() {
    lastBytes = 0;
    lastProgressAt = Date.now();
    frameHistory = [];
  }

  function resolveStreamProblems() {
    alerts.resolve(IDS.reconnecting);
    alerts.resolve(IDS.stalled);
    alerts.resolve(IDS.unstable);
  }

  function raiseReconnecting() {
    alerts.raise(IDS.reconnecting, {
      level: 'critical',
      title: 'STREAM RECONECTANDO',
      detail: 'OBS perdió la conexión con el servidor y está intentando reconectar. Revisá internet.',
    });
  }

  function onStreamStateChanged({ outputActive, outputState }) {
    const previous = lastOutputState;
    lastOutputState = outputState;
    log(`Stream: ${outputState.replace('OBS_WEBSOCKET_OUTPUT_', '')}`);

    switch (outputState) {
      case 'OBS_WEBSOCKET_OUTPUT_STARTING':
        stopRequested = false;
        break;
      case 'OBS_WEBSOCKET_OUTPUT_STARTED':
        stopRequested = false;
        resetProgress();
        alerts.resolve(IDS.down);
        resolveStreamProblems();
        break;
      case 'OBS_WEBSOCKET_OUTPUT_RECONNECTING':
        raiseReconnecting();
        break;
      case 'OBS_WEBSOCKET_OUTPUT_RECONNECTED':
        resetProgress();
        alerts.resolve(IDS.reconnecting);
        break;
      case 'OBS_WEBSOCKET_OUTPUT_STOPPING':
        stopRequested = true;
        break;
      case 'OBS_WEBSOCKET_OUTPUT_STOPPED':
        resolveStreamProblems();
        if (!stopRequested) {
          const failedToStart = previous === 'OBS_WEBSOCKET_OUTPUT_STARTING';
          alerts.raise(IDS.down, {
            level: 'critical',
            title: failedToStart ? 'NO SE PUDO INICIAR EL STREAM' : 'STREAM CAÍDO',
            detail: failedToStart
              ? 'OBS no pudo conectarse al servidor de transmisión. Revisá internet y la clave de stream.'
              : 'La transmisión se cortó sin que nadie la detuviera. Volvé a iniciarla en OBS.',
            dismissable: true,
          });
        }
        stopRequested = false;
        break;
      default:
        break;
    }

    if (!outputActive) resetProgress();
  }

  function checkSkippedFrames(status) {
    const now = Date.now();
    frameHistory.push({
      t: now,
      skipped: status.outputSkippedFrames,
      total: status.outputTotalFrames,
    });
    frameHistory = frameHistory.filter((s) => now - s.t <= SKIPPED_WINDOW_MS);
    if (frameHistory.length < 2) return;

    const first = frameHistory[0];
    const last = frameHistory[frameHistory.length - 1];
    const totalDelta = last.total - first.total;
    if (totalDelta <= 0) return;
    const percent = ((last.skipped - first.skipped) / totalDelta) * 100;

    if (percent >= skippedWarnPercent) {
      alerts.raise(IDS.unstable, {
        level: 'warning',
        title: 'Conexión inestable',
        detail: `Se están perdiendo ${percent.toFixed(1)}% de los cuadros por falta de ancho de banda.`,
      });
    } else if (percent < skippedWarnPercent / 2) {
      alerts.resolve(IDS.unstable);
    }
  }

  async function poll() {
    if (!obs.connected || polling) return;
    polling = true;
    try {
      const status = await obs.call('GetStreamStatus', undefined, 5000);
      alerts.resolve(IDS.obs);

      if (!status.outputActive) {
        alerts.resolve(IDS.stalled);
        alerts.resolve(IDS.unstable);
        resetProgress();
        return;
      }

      if (status.outputReconnecting) {
        raiseReconnecting();
        lastProgressAt = Date.now();
        return;
      }
      if (alerts.isActive(IDS.reconnecting)) alerts.resolve(IDS.reconnecting);

      if (status.outputBytes > lastBytes) {
        lastBytes = status.outputBytes;
        lastProgressAt = Date.now();
        alerts.resolve(IDS.stalled);
      } else if (Date.now() - lastProgressAt >= stalledAfterMs) {
        alerts.raise(IDS.stalled, {
          level: 'critical',
          title: 'STREAM TRABADO',
          detail: `OBS dice que está transmitiendo pero no sale nada hace más de ${Math.round(
            stalledAfterMs / 1000
          )} s. Revisá internet.`,
        });
      }

      checkSkippedFrames(status);
    } catch (error) {
      if (error.code === 'TIMEOUT' && alertOnObsDisconnect) {
        alerts.raise(IDS.obs, {
          level: 'critical',
          title: 'OBS NO RESPONDE',
          detail: 'OBS está conectado pero no contesta. Puede estar colgado.',
        });
      } else {
        log(`Caída: error consultando estado del stream: ${error.message}`);
      }
    } finally {
      polling = false;
    }
  }

  async function onConnected() {
    everConnected = true;
    alerts.resolve(IDS.obs);
    resetProgress();
    try {
      const status = await obs.call('GetStreamStatus');
      lastOutputState = status.outputActive ? 'OBS_WEBSOCKET_OUTPUT_STARTED' : 'OBS_WEBSOCKET_OUTPUT_STOPPED';
    } catch (error) {
      log(`Caída: no se pudo leer el estado inicial del stream: ${error.message}`);
    }
  }

  function onDisconnected() {
    resolveStreamProblems();
    if (!alertOnObsDisconnect) return;
    alerts.raise(IDS.obs, {
      level: 'critical',
      title: 'SE PERDIÓ LA CONEXIÓN CON OBS',
      detail: 'OBS se cerró o dejó de responder. Si estaba transmitiendo, el stream está caído.',
    });
  }

  function onConnectFailed(error) {
    if (!alertOnObsDisconnect || everConnected) return;
    const authFailed = error?.code === 4009 || /Authentication failed/i.test(error?.message || '');
    alerts.raise(IDS.obs, {
      level: 'warning',
      title: authFailed ? 'Contraseña de OBS incorrecta' : 'Esperando a OBS',
      detail: authFailed
        ? 'OBS rechazó la contraseña de WebSocket. Revisá obs.password en config.json (y que hayas tocado Aplicar en OBS).'
        : 'No se puede conectar a OBS. ¿Está abierto y con el servidor WebSocket activado?',
    });
  }

  return {
    name: 'Caída de stream',
    start() {
      obs.onEvent('StreamStateChanged', onStreamStateChanged);
      obs.on('connected', onConnected);
      obs.on('disconnected', onDisconnected);
      obs.on('connectFailed', onConnectFailed);
      pollTimer = setInterval(poll, pollIntervalMs);
    },
    stop() {
      clearInterval(pollTimer);
    },
  };
};
