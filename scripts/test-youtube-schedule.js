const {
  youtubeSettings,
  getTodaysService,
  getServicePhase,
  formatTitle,
  getZonedParts,
  findTodayBroadcast,
  findPreviousSameWeekday,
  buildInsertBody,
  zonedLocalToDate,
} = require('../src/youtube/schedule');
const createYoutubeLiveRule = require('../src/rules/youtubeLive');

const settings = youtubeSettings({});
let failed = 0;

function assert(name, condition, extra) {
  if (condition) {
    console.log(`OK  ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${extra ? ` -> ${extra}` : ''}`);
}

function at(year, month, day, hour, minute) {
  return zonedLocalToDate({ year, month, day, hour, minute }, settings.timezone);
}

function ids(alerts) {
  return alerts.list().map((item) => item.id).sort().join(',') || '(ninguna)';
}

class FakeAlerts {
  constructor() {
    this.active = new Map();
  }
  raise(id, payload) {
    this.active.set(id, { id, ...payload });
  }
  resolve(id) {
    this.active.delete(id);
  }
  list() {
    return [...this.active.values()];
  }
}

function makeBroadcast({ id, title, start, weekdayHint, boundStreamId }) {
  return {
    id,
    snippet: {
      title,
      scheduledStartTime: start.toISOString(),
      description: `desc ${title}`,
      categoryId: '29',
      thumbnails: { high: { url: 'https://example.com/thumb.jpg' } },
    },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false, lifeCycleStatus: 'complete' },
    contentDetails: {
      boundStreamId: boundStreamId || 'stream-1',
      enableAutoStart: true,
      enableAutoStop: true,
      monitorStream: { enableMonitorStream: false, broadcastStreamDelayMs: 0 },
    },
    weekdayHint,
  };
}

(async () => {
  const wednesday1950 = at(2026, 12, 30, 19, 50);
  const wednesday1949 = at(2026, 12, 30, 19, 49);
  const wednesday2004 = at(2026, 12, 30, 20, 4);
  const wednesday2005 = at(2026, 12, 30, 20, 5);
  const wednesday2010 = at(2026, 12, 30, 20, 10);
  const tuesday = at(2026, 12, 29, 20, 0);
  const sunday = at(2026, 12, 27, 10, 5);

  const wedParts = getZonedParts(wednesday1950, settings.timezone);
  assert('30/12/2026 es miércoles', wedParts.weekday === 3, String(wedParts.weekday));
  assert(
    'título miércoles',
    formatTitle(wedParts) === 'Transmision Miércoles 30/12/2026 - Asamblea Cristiana',
    formatTitle(wedParts)
  );

  const sat = getTodaysService(at(2027, 1, 2, 19, 50), settings);
  assert('sábado 2/1/2027 tiene culto', Boolean(sat));
  assert(
    'título sábado',
    sat?.title === 'Transmision Sábado 02/01/2027 - Asamblea Cristiana',
    sat?.title
  );

  assert('martes no hay culto', getTodaysService(tuesday, settings) === null);
  const occWed = getTodaysService(wednesday1950, settings);
  assert('fase 19:49 idle', getServicePhase(wednesday1949, occWed, settings) === 'idle');
  assert('fase 19:50 prepare', getServicePhase(wednesday1950, occWed, settings) === 'prepare');
  assert('fase 20:04 wait', getServicePhase(wednesday2004, occWed, settings) === 'wait');
  assert('fase 20:05 live-check', getServicePhase(wednesday2005, occWed, settings) === 'live-check');
  assert('domingo 10:05 live-check', getServicePhase(sunday, getTodaysService(sunday, settings), settings) === 'live-check');

  const lastWed = makeBroadcast({
    id: 'prev-wed',
    title: 'Culto anterior',
    start: at(2026, 12, 23, 20, 0),
  });
  const lastSat = makeBroadcast({
    id: 'prev-sat',
    title: 'Sábado anterior',
    start: at(2026, 12, 26, 20, 0),
  });
  const todayUpcoming = makeBroadcast({
    id: 'today',
    title: 'Ya programada',
    start: at(2026, 12, 30, 20, 0),
  });

  assert(
    'encuentra transmisión de hoy',
    findTodayBroadcast([todayUpcoming], occWed, settings)?.id === 'today'
  );
  assert(
    'copia el miércoles anterior, no el sábado',
    findPreviousSameWeekday([lastSat, lastWed], occWed, settings)?.id === 'prev-wed'
  );

  const body = buildInsertBody({ previous: lastWed, occurrence: occWed, now: wednesday1950 });
  assert('inserta título nuevo', body.snippet.title === occWed.title);
  assert('copia descripción', body.snippet.description === 'desc Culto anterior');
  assert('no copia la fecha vieja', body.snippet.scheduledStartTime === occWed.start.toISOString());

  let clock = wednesday1949;
  const alerts = new FakeAlerts();
  const auth = {
    isConfigured: () => true,
    isConnected: () => true,
    on() {},
  };
  let ensureCalls = 0;
  let live = null;
  const client = {
    async getMineChannel() {
      return { id: 'UCtest', snippet: { title: 'Asamblea Cristiana', customUrl: '@asambleacristianadevoto' } };
    },
    async ensureTodayBroadcast() {
      ensureCalls += 1;
      return { created: true, broadcast: { id: 'new' } };
    },
    async getLiveBroadcast() {
      return live;
    },
  };

  const rule = createYoutubeLiveRule({
    obs: { connected: false, onEvent() {} },
    alerts,
    config: { youtube: { enabled: true } },
    youtubeAuth: auth,
    youtubeClient: client,
    now: () => clock,
  });

  await rule.tick();
  assert('19:49 no programa', ensureCalls === 0, String(ensureCalls));
  assert('19:49 sin alerta de vivo', !alerts.list().some((item) => item.id === 'youtube-not-live'));

  clock = wednesday1950;
  await rule.tick();
  assert('19:50 programa si falta', ensureCalls === 1, String(ensureCalls));
  await rule.tick();
  assert('19:50 no duplica', ensureCalls === 1, String(ensureCalls));

  clock = wednesday2004;
  await rule.tick();
  assert('20:04 todavía no alerta vivo', !alerts.list().some((item) => item.id === 'youtube-not-live'), ids(alerts));

  clock = wednesday2005;
  await rule.tick();
  assert(
    '20:05 alerta si no está en vivo',
    alerts.list().some((item) => item.id === 'youtube-not-live' && item.title === 'NO ESTÁ TRANSMITIENDO EN YOUTUBE'),
    ids(alerts)
  );

  live = { id: 'live-now', status: { lifeCycleStatus: 'live' } };
  await rule.tick();
  assert('al pasar a vivo se resuelve', !alerts.list().some((item) => item.id === 'youtube-not-live'), ids(alerts));

  clock = wednesday2010;
  live = null;
  const lateAlerts = new FakeAlerts();
  let lateEnsures = 0;
  const lateRule = createYoutubeLiveRule({
    obs: { connected: true, onEvent() {}, async call() { return { outputActive: true }; } },
    alerts: lateAlerts,
    config: { youtube: { enabled: true } },
    youtubeAuth: auth,
    youtubeClient: {
      async getMineChannel() {
        return { id: 'UCtest', snippet: { title: 'Asamblea Cristiana', customUrl: '@asambleacristianadevoto' } };
      },
      async ensureTodayBroadcast() {
        lateEnsures += 1;
        return { created: true };
      },
      async getLiveBroadcast() {
        return live;
      },
    },
    now: () => clock,
  });
  await lateRule.tick();
  assert('si arranca 20:10 recupera programación', lateEnsures === 1, String(lateEnsures));
  assert(
    'si arranca 20:10 y no está en vivo, alerta',
    lateAlerts.list().some((item) => item.id === 'youtube-not-live'),
    ids(lateAlerts)
  );
  assert(
    'si OBS transmite, el detalle lo dice',
    /OBS está enviando/.test(lateAlerts.list().find((item) => item.id === 'youtube-not-live')?.detail || '')
  );

  const existingAlerts = new FakeAlerts();
  let duplicateCreates = 0;
  const existingRule = createYoutubeLiveRule({
    obs: { connected: false, onEvent() {} },
    alerts: existingAlerts,
    config: { youtube: { enabled: true } },
    youtubeAuth: auth,
    youtubeClient: {
      async getMineChannel() {
        return { id: 'UCtest', snippet: { title: 'Asamblea Cristiana', customUrl: '@asambleacristianadevoto' } };
      },
      async ensureTodayBroadcast() {
        duplicateCreates += 1;
        return { created: false, broadcast: todayUpcoming };
      },
      async getLiveBroadcast() {
        return null;
      },
    },
    now: () => wednesday1950,
  });
  await existingRule.tick();
  await existingRule.tick();
  assert('si ya existe no vuelve a crear', duplicateCreates === 1, String(duplicateCreates));

  if (failed) {
    console.error(`\n${failed} prueba(s) fallaron`);
    process.exit(1);
  }
  console.log('\nTodas las pruebas de YouTube pasaron');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
