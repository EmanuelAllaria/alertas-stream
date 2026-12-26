const api = window.audioApi;

let stream = null;
let audioCtx = null;
let analyser = null;
let source = null;
let timer = null;
let detector = null;
let timeDomain = null;
let freqDb = null;

function stopCapture() {
  clearInterval(timer);
  timer = null;
  try {
    source?.disconnect();
  } catch {
    // ya estaba desconectado
  }
  source = null;
  analyser = null;
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
}

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

function matchDevice(devices, target) {
  const inputs = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  if (!target || target.useDefault) {
    return inputs.find((d) => d.deviceId === 'default') || inputs[0] || null;
  }
  const iface = normalize(target.iface);
  const label = normalize(target.label);
  const scored = inputs
    .map((device) => {
      const name = normalize(device.label);
      let score = 0;
      if (label && name === label) score = 100;
      else if (iface && name.includes(iface)) score = 80;
      else if (label && name.includes(label)) score = 70;
      return { device, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.device || null;
}

async function openMic(deviceId) {
  const audio = {
    echoCancellation: false,
    autoGainControl: false,
    noiseSuppression: false,
    channelCount: 1,
  };
  if (deviceId && deviceId !== 'default') audio.deviceId = { exact: deviceId };
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('El micrófono no respondió al abrirlo')), 8000);
  });
  try {
    return await Promise.race([navigator.mediaDevices.getUserMedia({ audio, video: false }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function listDevices() {
  return Promise.race([
    navigator.mediaDevices.enumerateDevices(),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('No se pudieron listar los micrófonos')), 1500)
    ),
  ]);
}

async function startCapture(payload) {
  stopCapture();
  detector = window.AudioDetect.createDetector(payload.settings || {});

  let devices = [];
  try {
    devices = await listDevices();
  } catch {
    devices = [];
  }

  if (!devices.some((device) => device.kind === 'audioinput' && device.label)) {
    const warmup = await openMic();
    try {
      devices = await listDevices();
    } catch {
      devices = [];
    }
    for (const track of warmup.getTracks()) track.stop();
  }

  const matched = matchDevice(devices, payload.target);
  if (!matched) {
    api.status({
      ok: false,
      fallback: true,
      error: `No encontré el micrófono "${payload.target?.label || payload.target?.inputName || ''}".`,
    });
    return;
  }

  stream = await openMic(matched.deviceId);
  audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  source = audioCtx.createMediaStreamSource(stream);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 8192;
  analyser.smoothingTimeConstant = 0.15;
  source.connect(analyser);

  timeDomain = new Float32Array(analyser.fftSize);
  freqDb = new Float32Array(analyser.frequencyBinCount);

  api.status({
    ok: true,
    label: matched.label || payload.target?.label || 'Micrófono',
    inputName: payload.target?.inputName || '',
  });

  timer = setInterval(() => {
    if (!analyser) return;
    analyser.getFloatTimeDomainData(timeDomain);
    analyser.getFloatFrequencyData(freqDb);
    const sample = detector.process({
      timeDomain,
      freqDb,
      sampleRate: audioCtx.sampleRate,
      fftSize: analyser.fftSize,
      now: Date.now(),
    });
    api.report(sample);
  }, 50);
}

api.onStart((payload) => {
  startCapture(payload).catch((error) => {
    stopCapture();
    api.status({ ok: false, fallback: true, error: error.message || String(error) });
  });
});

api.onStop(() => stopCapture());

let deviceChangeTimer = null;
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  clearTimeout(deviceChangeTimer);
  deviceChangeTimer = setTimeout(() => {
    api.status({ ok: false, error: 'Cambió un dispositivo de audio. Reabriendo el micrófono.', retry: true });
  }, 1000);
});
