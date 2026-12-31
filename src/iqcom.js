import { createClient, HttpError } from './http.js';
import { clean } from './parse.js';

export const IQ_BASE_URL = 'https://www.iq.com';
export const IQ_API_URL = 'https://pcw-api.iq.com';
export const IQ_EMBED_URL = 'https://em.iq.com/player.html';
export const IQ_DEFAULT_RES_ID = '19518380412';

const DEVICE_ID = 'abc123';
const LANG = 'en_us';

function apiQuery(extra = {}) {
  return new URLSearchParams({
    langCode: LANG,
    modeCode: 'intl',
    platformId: '3',
    deviceId: DEVICE_ID,
    ...extra,
  });
}

function abs(href, base = IQ_BASE_URL) {
  if (!href) return null;
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

/** Extract the Next.js `props.initialState` object from an iq.com page. */
export function nextState(html) {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  try {
    const json = JSON.parse(m[1]);
    return json?.props?.initialState || json?.props?.pageProps?.initialState || null;
  } catch {
    return null;
  }
}

/** Collect JSON-LD nodes (array, @graph, or single object). */
function jsonLdNodes(html) {
  const out = [];
  const re = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    try {
      const data = JSON.parse(m[1]);
      const graph = Array.isArray(data) ? data : data['@graph'] || [data];
      graph.forEach((n) => n && typeof n === 'object' && out.push(n));
    } catch {
      /* skip malformed JSON-LD */
    }
  }
  return out;
}

function names(list) {
  if (!Array.isArray(list)) return [];
  return list.map((v) => (typeof v === 'string' ? v : v?.name)).map(clean).filter(Boolean);
}

function genresOf(map) {
  if (!map || typeof map !== 'object') return [];
  const out = [];
  for (const list of Object.values(map)) {
    if (!Array.isArray(list)) continue;
    for (const g of list) {
      const name = clean(g?.name);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

function parseClock(len) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(String(len || '').trim());
  if (!m) return null;
  return Number(m[1] || 0) * 60 + Number(m[2] || 0) + (Number(m[3] || 0) >= 30 ? 1 : 0);
}

function embedFor(qipuIdStr) {
  return qipuIdStr ? `${IQ_EMBED_URL}?id=${encodeURIComponent(qipuIdStr)}` : null;
}

function slugFromSuffix(suffix) {
  return suffix ? String(suffix).split('?')[0].replace(/^\/+|\/+$/g, '') : null;
}

function lastSegment(url) {
  try {
    const path = new URL(url).pathname.replace(/^\/+|\/+$/g, '');
    return path.split('/').pop() || null;
  } catch {
    return null;
  }
}

/** Normalize an `/api/res` or `/api/search2` epg item into a card. */
function normalizeCard(e) {
  const albumSuffix = slugFromSuffix(e.albumLocSuffix);
  const playSuffix = slugFromSuffix(e.playLocSuffix);
  const isSeries = (Number(e.tvCount ?? e.maxOrder ?? 0) > 1) || (Number(e.total ?? 0) > 1);
  const url = albumSuffix
    ? `${IQ_BASE_URL}/album/${albumSuffix}`
    : playSuffix
      ? `${IQ_BASE_URL}/play/${playSuffix}`
      : null;

  return {
    title: clean(e.name) || null,
    url,
    slug: albumSuffix || playSuffix,
    qipuIdStr: e.qipuIdStr || null,
    kind: isSeries ? 'series' : 'movie',
    poster: e.resWebpPic || e.verticalCleanImage?.imageUrl || e.imgDTO?.img || e.pic || e.albumPic || null,
    year: e.publishTime ? String(e.publishTime).slice(0, 4) : null,
    score: e.score && e.score !== '0.0' ? e.score : null,
    ageRating: e.rating || null,
    episodesCount: e.tvCount ?? e.maxOrder ?? (Number(e.total) || null),
    durationMinutes: e.len ? parseClock(`${Math.floor(e.len / 60)}:${String(e.len % 60).padStart(2, '0')}`) : null,
    vip: e.vipInfo?.isVip === 1 ? true : e.vipInfo?.isVip === 0 ? false : null,
    synopsis: clean(e.desc || (clean(e.resDesc) !== clean(e.name) ? e.resDesc : '')) || null,
  };
}

/** Normalize an episode entry from cached album/play state. */
function normalizeCachedEpisode(e) {
  const suffix = slugFromSuffix(e.playLocSuffix);
  return {
    order: e.order ?? null,
    type: e.episodeType ?? 0,
    title: clean(e.subTitle || e.name) || null,
    rawTitle: clean(e.name) || null,
    qipuIdStr: e.qipuIdStr || null,
    url: abs(e.albumPlayUrl) || (suffix ? `${IQ_BASE_URL}/play/${suffix}` : null),
    embed: embedFor(e.qipuIdStr),
    thumbnail: abs(e.imgUrl) || null,
    vip: e.vipInfo?.isVip === 1 ? true : null,
  };
}

/** Normalize an episode entry from `/api/v2/episodeListSource`. */
function normalizeApiEpisode(e) {
  const suffix = slugFromSuffix(e.playLocSuffix);
  return {
    order: e.order ?? null,
    type: e.episodeType ?? 0,
    title: clean(e.subTitle || e.name) || null,
    rawTitle: clean(e.name) || null,
    qipuIdStr: e.qipuIdStr || null,
    url: suffix ? `${IQ_BASE_URL}/play/${suffix}` : null,
    embed: embedFor(e.qipuIdStr),
    thumbnail: abs(e.pic) || null,
    durationMinutes: e.len ? Math.round(e.len / 60) : null,
    publishDate: e.publishTime || null,
    vip: e.vipInfo?.isVip === 1 ? true : null,
  };
}

function splitEpisodes(list) {
  const normal = [];
  const extras = [];
  for (const ep of list) {
    if (ep.type === 0) normal.push(ep);
    else extras.push(ep);
  }
  normal.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  extras.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return { episodes: normal, extras };
}

function collectCached(cache) {
  if (!cache || typeof cache !== 'object') return [];
  const out = [];
  const seen = new Set();
  for (const key of Object.keys(cache).sort((a, b) => Number(a) - Number(b))) {
    const list = cache[key];
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      if (!e || (e.order == null && !e.qipuIdStr)) continue;
      const id = `${e.qipuIdStr || ''}:${e.order ?? ''}:${e.episodeType ?? 0}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(normalizeCachedEpisode(e));
    }
  }
  return out;
}

/**
 * Parse an iq.com album page (`/album/<slug>`) from its Next.js state.
 */
export function parseAlbumState(state, pageUrl, html = '') {
  const album = state?.album;
  const info = album?.videoAlbumInfo;
  if (!info) return null;

  const nodes = jsonLdNodes(html);
  const videoLd = nodes.find((n) => n['@type'] === 'VideoObject');

  const score = album.albumScoreInfo?.score && album.albumScoreInfo.score !== '0.0'
    ? album.albumScoreInfo.score
    : videoLd?.aggregateRating?.ratingValue != null ? String(videoLd.aggregateRating.ratingValue) : null;

  const isMovie = info.videoType === 'singleVideo' || (!info.videoType && Number(info.total || 0) <= 1);
  const cached = collectCached(album.cacheAlbumList);
  const cachedNormal = cached.filter((e) => e.type === 0).length;

  const firstPlaySuffix = slugFromSuffix(info.playLocSuffix) || slugFromSuffix(info.playUrl);
  const cachedFirst = cached.find((e) => e.type === 0) || cached[0];

  return {
    pageType: 'album',
    url: pageUrl,
    slug: lastSegment(pageUrl),
    kind: isMovie ? 'movie' : 'series',
    title: clean(info.name) || null,
    rawTitle: clean(info.alterTitle) || null,
    year: info.year ? String(info.year) : info.publishTime ? String(info.publishTime).slice(0, 4) : null,
    score,
    totalVotes: album.albumScoreInfo?.totalVotes ?? null,
    ageRating: info.rating || null,
    albumId: info.albumId ?? null,
    qipuIdStr: info.qipuIdStr || null,
    videoType: info.videoType || null,
    contentType: info.contentType ?? null,
    totalEpisodes: Number(info.total ?? 0) || null,
    maxOrder: info.maxOrder ?? null,
    durationMinutes: info.len ? Math.round(info.len / 60) : null,
    poster: abs(info.thumbnailUrl1) || abs(info.schemaAlbumImage) || abs(info.albumPic) || null,
    embed: embedFor(cachedFirst?.qipuIdStr || info.qipuIdStr),
    playUrl: abs(info.playUrl) || (firstPlaySuffix ? `${IQ_BASE_URL}/play/${firstPlaySuffix}` : null),
    synopsis: clean(info.desc) || null,
    genres: genresOf(info.categoryTagMap),
    categories: info.categoryTagMap || null,
    director: names(info.dirArr).join(', ') || null,
    actors: names(info.actorArr).join(', ') || null,
    totalPageRange: info.totalPageRange || null,
    cachedEpisodes: cached.length,
    cachedNormalEpisodes: cachedNormal,
    episodes: cached,
    extras: [],
    source: 'state',
  };
}

/**
 * Parse an iq.com play page (`/play/<slug>`) from its Next.js state.
 */
export function parsePlayState(state, pageUrl, html = '') {
  const play = state?.play;
  const v = play?.videoInfo;
  if (!v) return null;

  const albumInfo = play.albumInfo || {};
  const nodes = jsonLdNodes(html);
  const videoLd = nodes.find((n) => n['@type'] === 'VideoObject');

  const score = play.playScoreInfo?.score && play.playScoreInfo.score !== '0.0'
    ? play.playScoreInfo.score
    : videoLd?.aggregateRating?.ratingValue != null ? String(videoLd.aggregateRating.ratingValue) : null;

  const total = Number(albumInfo.total ?? v.total ?? 0) || null;
  const isSeries = v.videoType === 'juji' || (total != null && total > 1) || /episode-\d+/i.test(pageUrl);
  const kind = isSeries ? 'episode' : 'movie';

  const cached = collectCached(play.cachePlayList);
  const durationMinutes = parseClock(v.len) ?? (v.isoDuration ? (() => {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(v.isoDuration);
    if (!m) return null;
    return (Number(m[1] || 0) * 60) + Number(m[2] || 0) + (Number(m[3] || 0) >= 30 ? 1 : 0);
  })() : null);

  return {
    pageType: 'play',
    url: pageUrl,
    slug: lastSegment(pageUrl),
    kind,
    title: clean(albumInfo.name || v.name) || null,
    videoTitle: clean(v.name) || null,
    rawTitle: clean(v.subTitle) || null,
    year: v.year ? String(v.year) : albumInfo.year ? String(albumInfo.year) : null,
    score,
    totalVotes: play.playScoreInfo?.totalVotes ?? null,
    ageRating: v.rating || null,
    albumId: v.albumId || albumInfo.albumId || null,
    qipuIdStr: v.qipuIdStr || null,
    order: v.order ?? null,
    videoType: v.videoType || null,
    contentType: v.contentType ?? null,
    totalEpisodes: total,
    durationMinutes,
    duration: clean(v.len) || null,
    poster: abs(albumInfo.thumbnailUrl1) || abs(v.imgUrl) || abs(albumInfo.schemaAlbumImage) || null,
    embed: embedFor(v.qipuIdStr),
    series: isSeries && albumInfo.name
      ? {
          title: clean(albumInfo.name) || null,
          url: albumInfo.albumLocSuffix ? `${IQ_BASE_URL}/album/${slugFromSuffix(albumInfo.albumLocSuffix)}` : null,
          albumId: albumInfo.albumId ?? null,
          totalEpisodes: total,
        }
      : null,
    synopsis: clean(v.desc || albumInfo.desc) || null,
    genres: genresOf(albumInfo.categoryTagMap),
    director: names(albumInfo.dirArr).join(', ') || null,
    actors: names(albumInfo.actorArr).join(', ') || null,
    cachedEpisodes: cached.length,
    episodes: cached,
    extras: [],
    source: 'state',
  };
}

export class IqcomScraper {
  constructor({ baseUrl = process.env.IQ_BASE_URL || IQ_BASE_URL, apiUrl = IQ_API_URL, client, ...clientOptions } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.defaultResId = String(process.env.IQ_RES_ID || IQ_DEFAULT_RES_ID);
    this.client = client || createClient(clientOptions);
  }

  async #get(url) {
    const res = await this.client.request(url);
    if (!res.ok) {
      throw new HttpError(`HTTP ${res.status} for ${url}`, { status: res.status, url, body: res.html });
    }
    return res;
  }

  async #json(url) {
    const res = await this.#get(url);
    if (!res.html || res.status === 204) return null;
    try {
      return JSON.parse(res.html);
    } catch {
      throw new HttpError(`Invalid JSON from ${url}`, { status: 502, url, body: res.html.slice(0, 200) });
    }
  }

  async #html(url) {
    const res = await this.#get(url);
    return { html: res.html, url: res.url || url };
  }

  /** List of tabs (For You, Trending, Drama, Movie, Anime, Variety Show) and their resources. */
  async tabs() {
    const url = `${this.apiUrl}/api/tabinfo?${apiQuery()}`;
    const json = await this.#json(url);
    const tconts = json?.data?.[0]?.tconts || [];
    return {
      source: url,
      count: tconts.length,
      tabs: tconts.map((t) => ({
        name: clean(t.name) || null,
        chnId: t.chnId ?? null,
        resources: (t.resources || []).map((r) => ({
          name: clean(r.name) || null,
          type: r.type || null,
          resId: r.id != null ? String(r.id) : null,
        })),
      })),
    };
  }

  /** Resolve a tab name/chnId to its default resource id. */
  async #resolveTab(tab) {
    const { tabs } = await this.tabs();
    const needle = String(tab).trim().toLowerCase();
    const match = tabs.find((t) => (t.name || '').toLowerCase() === needle)
      || tabs.find((t) => String(t.chnId) === needle);
    if (!match) {
      const known = tabs.map((t) => t.name).filter(Boolean).join(', ');
      throw new HttpError(`Unknown tab: ${tab} (available: ${known})`, { status: 400 });
    }
    const withId = match.resources.filter((r) => r.resId);
    const preferred = withId.find((r) => r.type === 'NormalPortrait') || withId[0];
    if (!preferred) throw new HttpError(`Tab has no list resource: ${match.name}`, { status: 404 });
    return { tab: match.name, chnId: match.chnId, resId: preferred.resId, resource: preferred };
  }

  /**
   * List a resource feed via `/api/res`.
   * Options: { resId, tab, page = 1, size = 30 }.
   */
  async listPage({ resId, tab, page = 1, size = 30 } = {}) {
    const pageNo = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(Math.max(1, Number(size) || 30), 50);
    let resolved = null;
    let targetResId = resId ? String(resId) : null;
    if (!targetResId) {
      if (tab) {
        resolved = await this.#resolveTab(tab);
        targetResId = resolved.resId;
      } else {
        targetResId = this.defaultResId;
      }
    }

    const query = apiQuery({
      resId: targetResId,
      size: String(pageSize),
      pos: String((pageNo - 1) * pageSize),
      forbidDegradation: 'False',
      drmEnabled: '',
      filters: '',
      pspStatus: '1',
      sid: `${DEVICE_ID}_1`,
    });
    const url = `${this.apiUrl}/api/res?${query}`;
    const json = await this.#json(url);
    if (!json || json.code !== '0') {
      throw new HttpError(`iq.com res API error: ${json?.code ?? 'empty'}`, { status: 502, url });
    }
    const data = json.data || {};
    const items = (data.epg || []).map(normalizeCard);
    const total = Number(data.total ?? 0) || null;

    return {
      source: url,
      resId: targetResId,
      tab: resolved?.tab ?? null,
      title: clean(data.title) || null,
      count: items.length,
      page: pageNo,
      size: pageSize,
      total,
      totalPages: total ? Math.ceil(total / pageSize) : null,
      hasMore: data.hasMore ?? null,
      nextPos: data.pos ?? null,
      items,
    };
  }

  /** Search via `/api/search2`. */
  async search(query, { page = 1, size = 30 } = {}) {
    const q = String(query || '').trim();
    const pageNo = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(Math.max(1, Number(size) || 30), 30);
    const params = apiQuery({
      key: q,
      pn: String(pageNo),
      ps: String(pageSize),
      intentPn: '1',
      intentPs: '6',
      chnId: '0',
      dataType: '1;should,2;should',
      isVip: '0',
      pspUid: '',
      pspStatus: '-1',
    });
    const url = `${this.apiUrl}/api/search2?${params}`;
    const json = await this.#json(url);
    if (!json || json.code !== '0') {
      throw new HttpError(`iq.com search API error: ${json?.code ?? 'empty'}`, { status: 502, url });
    }
    const data = json.data || {};
    const items = (data.epg || []).map(normalizeCard);
    const total = Number(data.total ?? 0) || 0;
    return {
      source: url,
      query: q,
      realQuery: data.realQuery || null,
      count: items.length,
      page: Number(data.currentPageNo ?? pageNo),
      size: pageSize,
      total,
      totalPages: total ? Math.ceil(total / pageSize) : null,
      items,
    };
  }

  /** Fetch every episode of an album through `/api/v2/episodeListSource`. */
  async fetchEpisodes(albumId, total) {
    if (!albumId) return [];
    const endOrder = Math.max(1, Number(total) || 100);
    const params = apiQuery({ startOrder: '1', endOrder: String(endOrder), isVip: '0' });
    const url = `${this.apiUrl}/api/v2/episodeListSource/${albumId}?${params}`;
    const json = await this.#json(url);
    if (!json || json.code !== '0') return [];
    const epg = json.data?.epg || [];
    return epg.map(normalizeApiEpisode);
  }

  async #detailFromPage(pageUrl, state, html) {
    const isPlayPage = /\/play\//.test(new URL(pageUrl).pathname);
    const parsers = isPlayPage
      ? [parsePlayState, parseAlbumState]
      : [parseAlbumState, parsePlayState];
    let detail = null;
    for (const parse of parsers) {
      detail = parse(state, pageUrl, html);
      if (detail) break;
    }
    if (!detail) return null;

    const cachedNormal = detail.episodes.filter((e) => e.type === 0).length;
    const total = detail.totalEpisodes;

    // Pull the full episode list when the cached page only covers part of the album.
    if (detail.albumId && total && cachedNormal < total) {
      const apiEpisodes = await this.fetchEpisodes(detail.albumId, total);
      if (apiEpisodes.length) {
        const { episodes, extras } = splitEpisodes(apiEpisodes);
        if (episodes.length) detail.episodes = episodes;
        detail.extras = extras;
        detail.source = 'state+episodeListSource';
      }
    } else {
      const { episodes, extras } = splitEpisodes(detail.episodes);
      detail.episodes = episodes;
      detail.extras = extras;
    }

    if (detail.kind !== 'movie') {
      const first = detail.episodes[0];
      if (first) detail.embed = first.embed || detail.embed;
    }
    detail.episodeCount = detail.episodes.length;
    detail.episodeList = detail.episodes.map((e) => ({
      order: e.order,
      title: e.title,
      qipuIdStr: e.qipuIdStr,
      url: e.url,
      embed: e.embed,
    }));
    return detail;
  }

  /** Parse `/play/<slug>` (or `/album/<slug>`) and enrich episodes. */
  async detail(slugOrUrl) {
    const raw = String(slugOrUrl || '').trim();
    if (!raw) throw new HttpError('Missing url or slug', { status: 400 });

    const candidates = [];
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      if (!/[?&]lang=/.test(u.search)) u.searchParams.set('lang', LANG);
      candidates.push(u.href);
    } else if (raw.startsWith('/') || /^(play|album)\//i.test(raw)) {
      const u = new URL(raw.startsWith('/') ? raw : `/${raw}`, this.baseUrl);
      if (!/[?&]lang=/.test(u.search)) u.searchParams.set('lang', LANG);
      candidates.push(u.href);
    } else {
      const suffix = raw.includes('?') ? raw : `${raw}?lang=${LANG}`;
      const looksPlay = /(?:^|\/)play\//.test(raw) || /-episode-\d+-/i.test(raw);
      const prefix = looksPlay ? 'play' : 'album';
      candidates.push(`${this.baseUrl}/${prefix}/${suffix}`);
      if (!looksPlay) candidates.push(`${this.baseUrl}/play/${suffix}`);
      else candidates.push(`${this.baseUrl}/album/${suffix}`);
    }

    let lastError = null;
    for (const url of candidates) {
      try {
        const { html, url: finalUrl } = await this.#html(url);
        const state = nextState(html);
        const detail = await this.#detailFromPage(finalUrl, state, html);
        if (!detail) {
          lastError = new HttpError(`No iq.com state found for ${url}`, { status: 404, url });
          continue;
        }
        // A movie play page carries only the player state; enrich it from the
        // album page (same slug for singleVideo titles).
        if (detail.pageType === 'play' && detail.kind === 'movie' && detail.slug && !detail.synopsis) {
          try {
            const albumUrl = `${this.baseUrl}/album/${detail.slug}?lang=${LANG}`;
            const { html: albumHtml, url: albumFinal } = await this.#html(albumUrl);
            const albumDetail = parseAlbumState(nextState(albumHtml), albumFinal, albumHtml);
            if (albumDetail) {
              for (const key of ['synopsis', 'genres', 'categories', 'director', 'actors', 'poster', 'year', 'score', 'totalVotes', 'ageRating', 'albumId', 'playUrl', 'rawTitle']) {
                const cur = detail[key];
                const empty = cur == null || (Array.isArray(cur) && cur.length === 0) || cur === '';
                if (empty && albumDetail[key] != null) detail[key] = albumDetail[key];
              }
            }
          } catch {
            /* enrichment is best-effort */
          }
        }
        return detail;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new HttpError(`Not found: ${raw}`, { status: 404 });
  }

  film(slugOrUrl) {
    return this.detail(slugOrUrl);
  }
}
