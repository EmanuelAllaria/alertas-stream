const { log } = require('../log');
const { bestThumbnailUrl, buildInsertBody, findPreviousSameWeekday, findTodayBroadcast } = require('./schedule');

const API_BASE = 'https://www.googleapis.com/youtube/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3';

class YouTubeClient {
  constructor({ auth }) {
    this.auth = auth;
  }

  async request(method, pathname, { query, body, headers, raw } = {}) {
    const token = await this.auth.getAccessToken();
    const url = new URL(pathname.startsWith('http') ? pathname : `${API_BASE}${pathname}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, String(value));
      }
    }
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && !raw ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? (raw ? body : JSON.stringify(body)) : undefined,
    });
    if (response.status === 204) return null;
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!response.ok) {
      const message = data?.error?.message || text || `YouTube HTTP ${response.status}`;
      const error = new Error(message);
      error.code = data?.error?.errors?.[0]?.reason || `HTTP_${response.status}`;
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async listBroadcasts(broadcastStatus, { maxPages = 4 } = {}) {
    const items = [];
    let pageToken = '';
    for (let page = 0; page < maxPages; page++) {
      const data = await this.request('GET', '/liveBroadcasts', {
        query: {
          part: 'id,snippet,status,contentDetails',
          mine: true,
          broadcastStatus,
          maxResults: 50,
          pageToken,
        },
      });
      items.push(...(data.items || []));
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    return items;
  }

  async getMineChannel() {
    const data = await this.request('GET', '/channels', {
      query: { part: 'id,snippet', mine: true },
    });
    return data.items?.[0] || null;
  }

  async getVideo(videoId) {
    const data = await this.request('GET', '/videos', {
      query: { part: 'snippet,status', id: videoId },
    });
    return data.items?.[0] || null;
  }

  async hydrateBroadcast(broadcast) {
    if (!broadcast?.id) return broadcast;
    try {
      const video = await this.getVideo(broadcast.id);
      if (!video) return broadcast;
      return {
        ...broadcast,
        snippet: {
          ...broadcast.snippet,
          description: video.snippet?.description ?? broadcast.snippet?.description,
          categoryId: video.snippet?.categoryId ?? broadcast.snippet?.categoryId,
          thumbnails: video.snippet?.thumbnails || broadcast.snippet?.thumbnails,
        },
        status: {
          ...broadcast.status,
          privacyStatus: video.status?.privacyStatus || broadcast.status?.privacyStatus,
          selfDeclaredMadeForKids:
            video.status?.selfDeclaredMadeForKids ?? broadcast.status?.selfDeclaredMadeForKids,
        },
      };
    } catch (error) {
      log(`YouTube: no se pudieron leer los datos extra de ${broadcast.id} (${error.message})`);
      return broadcast;
    }
  }

  async listStreams() {
    const data = await this.request('GET', '/liveStreams', {
      query: { part: 'id,snippet,cdn,status', mine: true, maxResults: 50 },
    });
    return data.items || [];
  }

  async insertBroadcast(body) {
    return this.request('POST', '/liveBroadcasts', {
      query: { part: 'snippet,status,contentDetails' },
      body,
    });
  }

  async bindBroadcast(broadcastId, streamId) {
    return this.request('POST', '/liveBroadcasts/bind', {
      query: { id: broadcastId, streamId, part: 'id,snippet,status,contentDetails' },
    });
  }

  async setThumbnail(videoId, imageBuffer, contentType) {
    return this.request('POST', `${UPLOAD_BASE}/thumbnails/set`, {
      query: { videoId },
      body: imageBuffer,
      raw: true,
      headers: { 'Content-Type': contentType || 'image/jpeg' },
    });
  }

  async copyThumbnail(previous, videoId) {
    const url = bestThumbnailUrl(previous);
    if (!url) return false;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`No se pudo bajar la miniatura (${response.status})`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') || 'image/jpeg';
    await this.setThumbnail(videoId, buffer, contentType);
    return true;
  }

  pickStreamId(previous, streams) {
    const bound = previous?.contentDetails?.boundStreamId;
    if (bound && streams.some((stream) => stream.id === bound)) return bound;
    const reusable = streams.find((stream) => stream.snippet?.isDefaultStream) || streams[0];
    return reusable?.id || bound || null;
  }

  /**
   * Si no hay transmisión de hoy, crea una copiando la del mismo día anterior.
   * Devuelve { created, broadcast, previous }.
   */
  async ensureTodayBroadcast({ occurrence, settings, now }) {
    const [active, upcoming] = await Promise.all([
      this.listBroadcasts('active'),
      this.listBroadcasts('upcoming'),
    ]);
    const existing = findTodayBroadcast([...active, ...upcoming], occurrence, settings);
    if (existing) {
      if (!existing.contentDetails?.boundStreamId) {
        const streams = await this.listStreams();
        const streamId = this.pickStreamId(existing, streams);
        if (streamId) {
          await this.bindBroadcast(existing.id, streamId);
          log(`YouTube: se vinculó la transmisión existente ${existing.id} a la clave de stream.`);
        }
      }
      log(`YouTube: ya hay transmisión para ${occurrence.title} (${existing.id}).`);
      return { created: false, broadcast: existing, previous: null };
    }

    const completed = await this.listBroadcasts('completed', { maxPages: 6 });
    const previousRaw = findPreviousSameWeekday(completed, occurrence, settings);
    const previous = previousRaw ? await this.hydrateBroadcast(previousRaw) : null;
    if (previous) {
      log(`YouTube: se copia la transmisión anterior ${previous.id} (${previous.snippet?.title || 'sin título'}).`);
    } else {
      log(`YouTube: no hay una transmisión anterior de ${occurrence.dayName}; se crea con valores por defecto.`);
    }

    const created = await this.insertBroadcast(buildInsertBody({ previous, occurrence, now }));
    const streams = await this.listStreams();
    const streamId = this.pickStreamId(previous, streams);
    if (!streamId) {
      throw new Error('No hay una clave de stream en el canal para vincular la transmisión');
    }
    const bound = await this.bindBroadcast(created.id, streamId);

    if (previous) {
      try {
        await this.copyThumbnail(previous, created.id);
      } catch (error) {
        log(`YouTube: no se pudo copiar la miniatura (${error.message})`);
      }
    }

    log(`YouTube: transmisión creada ${created.id} - ${occurrence.title}`);
    return { created: true, broadcast: bound || created, previous };
  }

  async getLiveBroadcast() {
    const active = await this.listBroadcasts('active', { maxPages: 1 });
    return (
      active.find((item) => ['live', 'liveStarting'].includes(item.status?.lifeCycleStatus)) || null
    );
  }
}

module.exports = { YouTubeClient };
