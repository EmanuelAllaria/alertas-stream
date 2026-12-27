const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const DEFAULT_SERVICES = [
  { weekday: 3, time: '20:00' },
  { weekday: 6, time: '20:00' },
  { weekday: 0, time: '10:00' },
];

function youtubeSettings(config = {}) {
  const cfg = config.youtube || {};
  return {
    enabled: cfg.enabled !== false,
    channelHandle: cfg.channelHandle || 'asambleacristianadevoto',
    clientId: cfg.clientId || '',
    clientSecret: cfg.clientSecret || '',
    timezone: cfg.timezone || 'America/Argentina/Buenos_Aires',
    prepareMinutesBefore: cfg.prepareMinutesBefore ?? 10,
    checkMinutesAfter: cfg.checkMinutesAfter ?? 5,
    pollIntervalMs: cfg.pollIntervalMs ?? 15000,
    serviceWindowMinutes: cfg.serviceWindowMinutes ?? 180,
    matchHoursTolerance: cfg.matchHoursTolerance ?? 3,
    services: Array.isArray(cfg.services) && cfg.services.length ? cfg.services : DEFAULT_SERVICES,
  };
}

function getZonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAY_INDEX[parts.weekday],
  };
}

function zonedLocalToDate({ year, month, day, hour, minute }, timeZone) {
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i++) {
    const parts = getZonedParts(new Date(utc), timeZone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
    utc += wanted - asUtc;
  }
  return new Date(utc);
}

function parseHm(time) {
  const [hour, minute] = String(time || '00:00')
    .split(':')
    .map((value) => Number(value));
  return { hour: hour || 0, minute: minute || 0 };
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatDateLabel(parts) {
  return `${pad(parts.day)}/${pad(parts.month)}/${parts.year}`;
}

function formatTitle(parts) {
  return `Transmision ${DAY_NAMES[parts.weekday]} ${formatDateLabel(parts)} - Asamblea Cristiana`;
}

function occurrenceFromParts(parts, service, settings) {
  const { hour, minute } = parseHm(service.time);
  const start = zonedLocalToDate(
    { year: parts.year, month: parts.month, day: parts.day, hour, minute },
    settings.timezone
  );
  const startParts = getZonedParts(start, settings.timezone);
  const prepareAt = new Date(start.getTime() - settings.prepareMinutesBefore * 60 * 1000);
  const checkAt = new Date(start.getTime() + settings.checkMinutesAfter * 60 * 1000);
  const windowEnd = new Date(start.getTime() + settings.serviceWindowMinutes * 60 * 1000);
  return {
    key: `${startParts.year}-${pad(startParts.month)}-${pad(startParts.day)}-${service.weekday}-${service.time}`,
    weekday: service.weekday,
    time: service.time,
    start,
    prepareAt,
    checkAt,
    windowEnd,
    title: formatTitle(startParts),
    dateLabel: formatDateLabel(startParts),
    dayName: DAY_NAMES[startParts.weekday],
  };
}

/** Culto de hoy si el día coincide; si no, null. */
function getTodaysService(now, settings) {
  const parts = getZonedParts(now, settings.timezone);
  const service = settings.services.find((item) => Number(item.weekday) === parts.weekday);
  if (!service) return null;
  return occurrenceFromParts(parts, service, settings);
}

/**
 * Fase del culto:
 * idle | prepare | wait | live-check | ended
 */
function getServicePhase(now, occurrence, settings) {
  if (!occurrence) return 'idle';
  const t = now.getTime();
  if (t < occurrence.prepareAt.getTime()) return 'idle';
  if (t >= occurrence.windowEnd.getTime()) return 'ended';
  if (t < occurrence.start.getTime()) return 'prepare';
  if (t < occurrence.checkAt.getTime()) return 'wait';
  return 'live-check';
}

function parseBroadcastTime(broadcast) {
  const snippet = broadcast?.snippet || {};
  const scheduled = snippet.scheduledStartTime;
  if (scheduled && !scheduled.startsWith('1970-01-01')) return new Date(scheduled);
  if (snippet.actualStartTime) return new Date(snippet.actualStartTime);
  if (snippet.publishedAt) return new Date(snippet.publishedAt);
  return null;
}

function hoursBetween(a, b) {
  return Math.abs(a.getTime() - b.getTime()) / (60 * 60 * 1000);
}

function matchesOccurrence(broadcast, occurrence, settings) {
  const when = parseBroadcastTime(broadcast);
  if (!when || Number.isNaN(when.getTime())) {
    const title = broadcast?.snippet?.title || '';
    return title.includes(occurrence.dateLabel);
  }
  const parts = getZonedParts(when, settings.timezone);
  const startParts = getZonedParts(occurrence.start, settings.timezone);
  const sameDay =
    parts.year === startParts.year && parts.month === startParts.month && parts.day === startParts.day;
  if (!sameDay) {
    const title = broadcast?.snippet?.title || '';
    return title.includes(occurrence.dateLabel);
  }
  return hoursBetween(when, occurrence.start) <= settings.matchHoursTolerance;
}

function findTodayBroadcast(broadcasts, occurrence, settings) {
  return (broadcasts || []).find((item) => matchesOccurrence(item, occurrence, settings)) || null;
}

function findPreviousSameWeekday(completed, occurrence, settings) {
  const startParts = getZonedParts(occurrence.start, settings.timezone);
  const candidates = [];
  for (const broadcast of completed || []) {
    const when = parseBroadcastTime(broadcast);
    if (!when || Number.isNaN(when.getTime())) continue;
    if (when.getTime() >= occurrence.start.getTime()) continue;
    const parts = getZonedParts(when, settings.timezone);
    if (parts.weekday !== occurrence.weekday) continue;
    const previousStart = zonedLocalToDate(
      {
        year: parts.year,
        month: parts.month,
        day: parts.day,
        hour: parseHm(occurrence.time).hour,
        minute: parseHm(occurrence.time).minute,
      },
      settings.timezone
    );
    if (hoursBetween(when, previousStart) > settings.matchHoursTolerance) continue;
    candidates.push({ broadcast, when });
  }
  candidates.sort((a, b) => b.when.getTime() - a.when.getTime());
  return candidates[0]?.broadcast || null;
}

function scheduledStartIso(occurrence, now) {
  if (occurrence.start.getTime() > now.getTime() + 60 * 1000) {
    return occurrence.start.toISOString();
  }
  return new Date(now.getTime() + 2 * 60 * 1000).toISOString();
}

function copyContentDetails(previous) {
  const details = previous?.contentDetails || {};
  const autoStart = details.enableAutoStart ?? false;
  const monitor = details.monitorStream || {};
  return {
    enableAutoStart: autoStart,
    enableAutoStop: details.enableAutoStop ?? false,
    enableDvr: details.enableDvr ?? true,
    recordFromStart: details.recordFromStart ?? true,
    enableEmbed: details.enableEmbed ?? true,
    ...(details.enableContentEncryption ? { enableContentEncryption: true } : {}),
    latencyPreference: details.latencyPreference || 'normal',
    closedCaptionsType: details.closedCaptionsType || 'closedCaptionsDisabled',
    projection: details.projection || 'rectangular',
    monitorStream: {
      enableMonitorStream: autoStart ? false : (monitor.enableMonitorStream ?? true),
      broadcastStreamDelayMs: monitor.broadcastStreamDelayMs ?? 0,
    },
  };
}

function buildInsertBody({ previous, occurrence, now }) {
  const snippet = previous?.snippet || {};
  const status = previous?.status || {};
  return {
    snippet: {
      title: occurrence.title,
      description: snippet.description || '',
      scheduledStartTime: scheduledStartIso(occurrence, now),
      ...(snippet.categoryId ? { categoryId: snippet.categoryId } : {}),
    },
    status: {
      privacyStatus: status.privacyStatus || 'public',
      selfDeclaredMadeForKids: status.selfDeclaredMadeForKids ?? false,
    },
    contentDetails: previous
      ? copyContentDetails(previous)
      : {
          enableAutoStart: true,
          enableAutoStop: true,
          enableDvr: true,
          recordFromStart: true,
          enableEmbed: true,
          latencyPreference: 'normal',
          closedCaptionsType: 'closedCaptionsDisabled',
          projection: 'rectangular',
          monitorStream: { enableMonitorStream: false, broadcastStreamDelayMs: 0 },
        },
  };
}

function bestThumbnailUrl(broadcast) {
  const thumbs = broadcast?.snippet?.thumbnails || {};
  return thumbs.maxres?.url || thumbs.standard?.url || thumbs.high?.url || thumbs.medium?.url || thumbs.default?.url || null;
}

module.exports = {
  DAY_NAMES,
  DEFAULT_SERVICES,
  youtubeSettings,
  getZonedParts,
  zonedLocalToDate,
  formatTitle,
  getTodaysService,
  getServicePhase,
  parseBroadcastTime,
  matchesOccurrence,
  findTodayBroadcast,
  findPreviousSameWeekday,
  scheduledStartIso,
  buildInsertBody,
  bestThumbnailUrl,
};
