const { log } = require('../log');

const SILENCE_ID = 'silence';
const muteId = (inputName) => `mute:${inputName}`;

function mulToDb(mul) {
  return mul > 0 ? 20 * Math.log10(mul) : -Infinity;
}

/** Pico más alto (en dB) entre todos los canales de una fuente. */
function inputPeakDb(input) {
  let peak = -Infinity;
  for (const channel of input.inputLevelsMul || []) {
    peak = Math.max(peak, mulToDb(channel[1]));
  }
  return peak;
}

module.exports = function createSilenceRule({ obs, alerts, config }) {
  const cfg = config.silence || {};
  if (cfg.enabled === false) return null;

  const sources = cfg.sources || [];
  const thresholdDb = cfg.thresholdDb ?? -50;
  const durationMs = (cfg.durationSec ?? 15) * 1000;
  const onlyWhileStreaming = cfg.onlyWhileStreaming ?? true;
  const alertOnMute = (cfg.alertOnMute ?? true) && sources.length > 0;

  let streaming = false;
  let lastSoundAt = Date.now();
  let checkTimer = null;

  const isWatched = (inputName) => sources.length === 0 || sources.includes(inputName);

  function shouldMonitor() {
    return obs.connected && (!onlyWhileStreaming || streaming);
  }

  function check() {
    if (!shouldMonitor()) {
      alerts.resolve(SILENCE_ID);
      return;
    }
    const silentMs = Date.now() - lastSoundAt;
    if (silentMs >= durationMs) {
      const watched = sources.length ? sources.join(', ') : 'todas las fuentes de audio';
      alerts.raise(SILENCE_ID, {
        level: 'critical',
        title: 'SIN AUDIO EN OBS',
        detail: `No llega sonido a OBS (${watched}). Revisá consola, cables y micrófonos.`,
      });
    }
  }

  function onVolumeMeters({ inputs }) {
    for (const input of inputs) {
      if (!isWatched(input.inputName)) continue;
      if (inputPeakDb(input) > thresholdDb) {
        lastSoundAt = Date.now();
        alerts.resolve(SILENCE_ID);
        return;
      }
    }
  }

  function setMuted(inputName, muted) {
    if (!alertOnMute || !isWatched(inputName)) return;
    if (muted) {
      alerts.raise(muteId(inputName), {
        level: 'critical',
        title: 'FUENTE DE AUDIO MUTEADA',
        detail: `"${inputName}" está muteada en OBS.`,
      });
    } else {
      alerts.resolve(muteId(inputName));
    }
  }

  async function onConnected() {
    lastSoundAt = Date.now();
    try {
      const status = await obs.call('GetStreamStatus');
      streaming = status.outputActive;
    } catch (error) {
      log(`Silencio: no se pudo leer el estado del stream: ${error.message}`);
    }
    if (!alertOnMute) return;
    for (const inputName of sources) {
      try {
        const { inputMuted } = await obs.call('GetInputMute', { inputName });
        setMuted(inputName, inputMuted);
      } catch (error) {
        log(`Silencio: no existe la fuente "${inputName}" en OBS (${error.message})`);
      }
    }
  }

  function onDisconnected() {
    alerts.resolve(SILENCE_ID);
    for (const inputName of sources) alerts.resolve(muteId(inputName));
  }

  return {
    name: 'Silencio de audio',
    start() {
      obs.onEvent('InputVolumeMeters', onVolumeMeters);
      obs.onEvent('InputMuteStateChanged', ({ inputName, inputMuted }) =>
        setMuted(inputName, inputMuted)
      );
      obs.onEvent('StreamStateChanged', ({ outputActive }) => {
        if (outputActive && !streaming) lastSoundAt = Date.now();
        streaming = outputActive;
      });
      obs.on('connected', onConnected);
      obs.on('disconnected', onDisconnected);
      checkTimer = setInterval(check, 500);
    },
    stop() {
      clearInterval(checkTimer);
    },
  };
};
