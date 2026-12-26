const api = window.alertsApi;

const alertsEl = document.getElementById('alerts');
const resolvedEl = document.getElementById('resolved');
const muteBtn = document.getElementById('mute');
const rootEl = document.getElementById('root');

let settings = { sound: true, soundRepeatSec: 4 };
let alerts = [];
let seenIds = new Set();
const mutedIds = new Set();
let audioCtx = null;

function beep({ urgent }) {
  if (!settings.sound) return;
  audioCtx = audioCtx || new AudioContext();
  const tones = urgent ? [880, 660, 880] : [660];
  tones.forEach((freq, i) => {
    const start = audioCtx.currentTime + i * 0.22;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(start);
    osc.stop(start + 0.2);
  });
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${s} s`;
  return `${s} s`;
}

function formatClock(ts) {
  return new Date(ts).toLocaleTimeString('es-AR', { hour12: false });
}

function resize() {
  requestAnimationFrame(() => api.resize(rootEl.offsetHeight));
}

function renderAlerts() {
  alertsEl.replaceChildren(
    ...alerts.map((alert) => {
      const card = document.createElement('section');
      card.className = `alert ${alert.level}`;

      const title = document.createElement('h1');
      title.textContent = alert.title;

      const detail = document.createElement('p');
      detail.textContent = alert.detail;

      const meta = document.createElement('div');
      meta.className = 'meta';
      const since = document.createElement('span');
      since.className = 'since';
      since.dataset.since = alert.since;
      meta.append(since);

      if (alert.dismissable) {
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.textContent = 'Descartar';
        dismiss.addEventListener('click', () => api.dismiss(alert.id));
        meta.append(dismiss);
      }

      card.append(title, detail, meta);
      return card;
    })
  );
  updateTimes();
  updateMuteButton();
}

function updateTimes() {
  const now = Date.now();
  for (const el of alertsEl.querySelectorAll('.since')) {
    const since = Number(el.dataset.since);
    el.textContent = `Desde ${formatClock(since)} (hace ${formatDuration(now - since)})`;
  }
}

function updateMuteButton() {
  const audible = alerts.filter((a) => !a.silent);
  const unmuted = audible.some((a) => !mutedIds.has(a.id));
  muteBtn.hidden = !settings.sound || audible.length === 0;
  muteBtn.disabled = !unmuted;
  muteBtn.textContent = unmuted ? 'Silenciar sonido' : 'Sonido silenciado';
}

function showResolved(resolved) {
  if (alerts.length > 0 || resolved.length === 0) {
    resolvedEl.hidden = true;
    return;
  }
  resolvedEl.textContent = `Resuelto: ${resolved.map((a) => a.title).join(', ')}`;
  resolvedEl.hidden = false;
}

api.onConfig((cfg) => {
  settings = { ...settings, ...cfg };
  updateMuteButton();
});

api.onUpdate((state) => {
  alerts = state.alerts;
  const activeIds = new Set(alerts.map((a) => a.id));
  for (const id of mutedIds) if (!activeIds.has(id)) mutedIds.delete(id);

  const fresh = alerts.filter((a) => !seenIds.has(a.id));
  seenIds = activeIds;

  renderAlerts();
  showResolved(state.resolved);
  resize();

  const freshAudible = fresh.filter((a) => !a.silent);
  if (freshAudible.length) beep({ urgent: freshAudible.some((a) => a.level === 'critical') });
});

muteBtn.addEventListener('click', () => {
  for (const alert of alerts) mutedIds.add(alert.id);
  updateMuteButton();
});

setInterval(updateTimes, 1000);

let lastRepeat = Date.now();
setInterval(() => {
  const now = Date.now();
  if (now - lastRepeat < settings.soundRepeatSec * 1000) return;
  lastRepeat = now;
  if (alerts.some((a) => a.level === 'critical' && !a.silent && !mutedIds.has(a.id))) {
    beep({ urgent: true });
  }
}, 250);
