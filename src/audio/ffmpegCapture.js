const { spawn, execFileSync } = require('child_process');
const { createDetector } = require('./detect');
const { fftMagnitudesDb } = require('./fft');
const { log } = require('../log');

const SAMPLE_RATE = 48000;
const FFT_SIZE = 8192;
const HOP = 2048;

function findFfmpeg() {
  try {
    const out = execFileSync('where.exe', ['ffmpeg'], { encoding: 'utf8', windowsHide: true });
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
  } catch {
    return '';
  }
}

function createFfmpegCapture({ audioBus, getConfig }) {
  let child = null;
  let detector = null;
  let pending = Buffer.alloc(0);
  let fifo = new Float32Array(0);

  function stop() {
    const running = child;
    child = null;
    if (!running) return;
    running.stdout?.removeAllListeners();
    running.kill();
    pending = Buffer.alloc(0);
    fifo = new Float32Array(0);
  }

  function pushSamples(floatSamples) {
    const next = new Float32Array(fifo.length + floatSamples.length);
    next.set(fifo);
    next.set(floatSamples, fifo.length);
    fifo = next;

    while (fifo.length >= FFT_SIZE) {
      const frame = Float32Array.from(fifo.subarray(0, FFT_SIZE));
      const freqDb = fftMagnitudesDb(frame);
      audioBus.emit(
        'report',
        detector.process({
          timeDomain: frame,
          freqDb,
          sampleRate: SAMPLE_RATE,
          fftSize: FFT_SIZE,
          now: Date.now(),
        })
      );
      fifo = fifo.subarray(HOP);
    }
    if (fifo.length < FFT_SIZE) fifo = Float32Array.from(fifo);
  }

  function start(deviceLabel) {
    stop();
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) {
      audioBus.emit('status', {
        ok: false,
        error: 'No se pudo listar el micrófono y no está ffmpeg para escucharlo.',
      });
      return false;
    }
    if (!deviceLabel) {
      audioBus.emit('status', { ok: false, error: 'No hay un nombre de micrófono para escuchar.' });
      return false;
    }

    detector = createDetector(getConfig().audioLive || {});
    const proc = spawn(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'dshow',
        '-i',
        `audio=${deviceLabel}`,
        '-ac',
        '1',
        '-ar',
        String(SAMPLE_RATE),
        '-f',
        'f32le',
        'pipe:1',
      ],
      { windowsHide: true }
    );
    child = proc;

    proc.stdout.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      const usable = pending.length - (pending.length % 4);
      if (usable <= 0) return;
      const floats = new Float32Array(usable / 4);
      for (let i = 0; i < floats.length; i++) floats[i] = pending.readFloatLE(i * 4);
      pending = pending.subarray(usable);
      pushSamples(floats);
    });
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) log(`Audio ffmpeg: ${text}`);
    });
    proc.on('exit', (code) => {
      if (child !== proc) return;
      child = null;
      audioBus.emit('status', {
        ok: false,
        error: `Se cortó la escucha del micrófono (${code ?? 'sin código'}).`,
        retry: true,
      });
    });

    audioBus.emit('status', { ok: true, label: deviceLabel, inputName: deviceLabel });
    log(`Audio en vivo: escuchando con ffmpeg (${deviceLabel})`);
    return true;
  }

  return { start, stop };
}

module.exports = { createFfmpegCapture };
