const { log } = require('../log');

const IDS = {
  feedback: 'audio-feedback',
  clip: 'audio-clip',
  low: 'audio-low',
  hum: 'audio-hum',
  mic: 'audio-mic',
};

function formatHz(hz) {
  return `${Math.round(hz).toLocaleString('es-AR')} Hz`;
}

function formatDb(db) {
  if (!Number.isFinite(db)) return '';
  return `${db.toFixed(0)} dB`;
}

module.exports = function createAudioLiveRule({ alerts, config, audioBus }) {
  const cfg = config.audioLive || {};
  if (cfg.enabled === false || !audioBus) return null;

  let deviceLabel = 'el micrófono';

  function clearProblems() {
    for (const id of [IDS.feedback, IDS.clip, IDS.low, IDS.hum]) alerts.resolve(id);
  }

  function onStatus(status) {
    if (status?.ok) {
      deviceLabel = status.label || status.inputName || deviceLabel;
      alerts.resolve(IDS.mic);
      log(`Audio en vivo: micrófono abierto (${deviceLabel})`);
      return;
    }
    if (status?.retry) return;
    clearProblems();
    alerts.raise(IDS.mic, {
      level: 'warning',
      title: 'No se puede escuchar el micrófono',
      detail: status?.error || 'Windows no dejó abrir la entrada de audio.',
    });
  }

  function onReport(sample) {
    if (!sample) return;
    if (sample.feedback) {
      const hz = formatHz(sample.feedback.hz);
      alerts.raise(IDS.feedback, {
        level: 'critical',
        title: `ACOMPLE · ${hz}`,
        detail: `Tono en ${hz}, nivel ${formatDb(sample.feedback.db)}, en ${deviceLabel}. Bajá ese canal o alejá el micrófono del parlante.`,
        silent: true,
      });
    } else {
      alerts.resolve(IDS.feedback);
    }

    if (sample.clip) {
      alerts.raise(IDS.clip, {
        level: 'critical',
        title: 'SATURACIÓN DE AUDIO',
        detail: `El audio llega al tope (${formatDb(sample.peakDb)}) en ${deviceLabel}. Se oye distorsionado. Bajá la ganancia.`,
      });
    } else {
      alerts.resolve(IDS.clip);
    }

    if (sample.low) {
      alerts.raise(IDS.low, {
        level: 'warning',
        title: 'VOLUMEN BAJO',
        detail: `Se oye flojo (${formatDb(sample.levelDb)}) en ${deviceLabel}. Subí el nivel sin llegar a saturar.`,
      });
    } else {
      alerts.resolve(IDS.low);
    }

    if (sample.hum) {
      alerts.raise(IDS.hum, {
        level: 'warning',
        title: `ZUMBIDO ${sample.hum.hz} Hz`,
        detail: `Hay un zumbido constante en ${sample.hum.hz} Hz en ${deviceLabel}. Suele ser tierra, fuente o un cable.`,
      });
    } else {
      alerts.resolve(IDS.hum);
    }
  }

  return {
    name: 'Audio en vivo',
    start() {
      audioBus.on('status', onStatus);
      audioBus.on('report', onReport);
    },
    stop() {
      audioBus.off('status', onStatus);
      audioBus.off('report', onReport);
      clearProblems();
      alerts.resolve(IDS.mic);
    },
  };
};
