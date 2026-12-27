const { log } = require('../log');
const { YouTubeClient } = require('../youtube/client');
const { youtubeSettings, getTodaysService, getServicePhase } = require('../youtube/schedule');

const IDS = {
  auth: 'youtube-auth',
  live: 'youtube-not-live',
  schedule: 'youtube-schedule-failed',
  channel: 'youtube-channel',
  api: 'youtube-api',
};

function channelMatches(channel, handle) {
  if (!channel || !handle) return true;
  const wanted = handle.replace(/^@/, '').toLowerCase();
  const custom = String(channel.snippet?.customUrl || '')
    .replace(/^@/, '')
    .toLowerCase();
  const title = String(channel.snippet?.title || '').toLowerCase();
  return custom === wanted || custom.includes(wanted) || title.includes('asamblea cristiana');
}

module.exports = function createYoutubeLiveRule({
  obs,
  alerts,
  config,
  getConfig,
  youtubeAuth,
  youtubeClient,
  now = () => new Date(),
}) {
  const readConfig = () => (getConfig ? getConfig() : config);
  const initial = youtubeSettings(readConfig());
  if (initial.enabled === false) return null;

  const auth = youtubeAuth;
  const client = youtubeClient || (auth ? new YouTubeClient({ auth }) : null);

  let timer = null;
  let ticking = false;
  let preparedKey = null;
  let streaming = false;
  let liveFailCount = 0;
  let channelChecked = false;

  function settings() {
    return youtubeSettings(readConfig());
  }

  function raiseAuthAlert() {
    if (!auth?.isConfigured()) {
      alerts.raise(IDS.auth, {
        level: 'warning',
        title: 'Falta conectar YouTube',
        detail:
          'Faltan clientId y clientSecret en config.json. Completá la guía de Google Cloud del README y después usá Conectar YouTube en la bandeja.',
      });
      return false;
    }
    if (!auth.isConnected()) {
      alerts.raise(IDS.auth, {
        level: 'warning',
        title: 'Falta conectar YouTube',
        detail: 'Abrí el menú de la bandeja y tocá Conectar YouTube con la cuenta del canal.',
      });
      return false;
    }
    alerts.resolve(IDS.auth);
    return true;
  }

  async function verifyChannel() {
    if (channelChecked || !client || !auth?.isConnected()) return;
    try {
      const channel = await client.getMineChannel();
      channelChecked = true;
      const handle = settings().channelHandle;
      if (!channelMatches(channel, handle)) {
        alerts.raise(IDS.channel, {
          level: 'warning',
          title: 'YouTube conectado a otro canal',
          detail: `La cuenta conectada es "${channel?.snippet?.title || 'desconocida'}". Tiene que ser el canal ${handle}.`,
        });
      } else {
        alerts.resolve(IDS.channel);
        log(`YouTube: canal ${channel?.snippet?.title || handle} (${channel?.id || ''}).`);
      }
    } catch (error) {
      log(`YouTube: no se pudo verificar el canal (${error.message})`);
    }
  }

  async function refreshStreaming() {
    if (!obs?.connected) {
      streaming = false;
      return;
    }
    try {
      const status = await obs.call('GetStreamStatus');
      streaming = Boolean(status.outputActive);
    } catch {
      // OBS ya tiene su propia alerta
    }
  }

  async function prepareService(occurrence, cfg) {
    if (preparedKey === occurrence.key) return;
    if (!auth?.isConnected() || !client) return;
    try {
      const result = await client.ensureTodayBroadcast({
        occurrence,
        settings: cfg,
        now: now(),
      });
      preparedKey = occurrence.key;
      alerts.resolve(IDS.schedule);
      if (result.created) log(`YouTube: quedó programada ${occurrence.title}`);
    } catch (error) {
      log(`YouTube: no se pudo programar (${error.message})`);
      alerts.raise(IDS.schedule, {
        level: 'critical',
        title: 'NO SE PUDO PROGRAMAR YOUTUBE',
        detail: `No se pudo crear la transmisión de hoy. ${error.message}`,
      });
    }
  }

  async function checkLive() {
    if (!auth?.isConnected() || !client) return;
    try {
      const live = await client.getLiveBroadcast();
      liveFailCount = 0;
      alerts.resolve(IDS.api);
      if (live) {
        alerts.resolve(IDS.live);
        return;
      }
      await refreshStreaming();
      alerts.raise(IDS.live, {
        level: 'critical',
        title: 'NO ESTÁ TRANSMITIENDO EN YOUTUBE',
        detail: streaming
          ? 'OBS está enviando, pero YouTube todavía no muestra el vivo. Revisá YouTube Studio y que la transmisión esté iniciada.'
          : 'El culto ya empezó y YouTube todavía no muestra el vivo. Revisá OBS y YouTube Studio.',
      });
    } catch (error) {
      liveFailCount += 1;
      log(`YouTube: no se pudo consultar el vivo (${error.message})`);
      if (error.code === 'NOT_CONNECTED' || error.code === 'NOT_CONFIGURED') {
        raiseAuthAlert();
        return;
      }
      if (liveFailCount >= 2) {
        alerts.raise(IDS.api, {
          level: 'warning',
          title: 'No se pudo consultar YouTube',
          detail: `Falló la consulta del vivo: ${error.message}`,
        });
      }
    }
  }

  function clearServiceAlerts() {
    alerts.resolve(IDS.live);
    alerts.resolve(IDS.schedule);
    alerts.resolve(IDS.api);
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const cfg = settings();
      if (cfg.enabled === false) {
        alerts.resolve(IDS.auth);
        clearServiceAlerts();
        return;
      }

      const connected = raiseAuthAlert();
      if (connected) await verifyChannel();

      const current = now();
      const occurrence = getTodaysService(current, cfg);
      const phase = getServicePhase(current, occurrence, cfg);

      if (!occurrence || phase === 'idle' || phase === 'ended') {
        clearServiceAlerts();
        return;
      }

      if (connected) await prepareService(occurrence, cfg);

      if (phase === 'live-check') {
        await checkLive();
      } else {
        alerts.resolve(IDS.live);
      }
    } catch (error) {
      log(`YouTube: error en el chequeo (${error.message})`);
    } finally {
      ticking = false;
    }
  }

  function onStreamStateChanged({ outputActive }) {
    streaming = Boolean(outputActive);
  }

  return {
    name: 'YouTube en vivo y programación',
    start() {
      if (obs?.onEvent) obs.onEvent('StreamStateChanged', onStreamStateChanged);
      if (auth?.on) {
        auth.on('changed', () => {
          channelChecked = false;
          tick();
        });
      }
      tick();
      timer = setInterval(tick, settings().pollIntervalMs);
    },
    stop() {
      clearInterval(timer);
    },
    tick,
  };
};

module.exports.IDS = IDS;
