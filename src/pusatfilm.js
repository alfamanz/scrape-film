import * as cheerio from 'cheerio';
import { createClient, HttpError } from './http.js';
import { clean, absoluteUrl, slugOf } from './parse.js';

export const PUSATFILM_BASE_URL = 'https://new3.pusatfilm21info.com';
export const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/w780';

// Adult content is hidden behind a placeholder card ("Filter konten") on search/genre pages.
const FILTER_CARD_RE = /Disembunyikan filter konten|Ketuk untuk lihat/i;

// Labels rendered under the hero on detail pages (value span + label span).
const FACT_LABELS = new Set([
  'tahun',
  'durasi',
  'kualitas',
  'usia',
  'season',
  'status',
  'tayang',
  'episode',
  'jaringan',
  'negara',
]);

const QUALITY_RE = /^(web-dl|webrip|bluray|hdrip|cam|hd|hdcam|ts|dvdrip|tvrip|hdtv|4k)$/i;
const STATUS_RE = /^(ongoing|end|completed|tamat|hiatus)$/i;

function stripYear(title) {
  const m = clean(title).match(/^(.*?)\s*\((\d{4})\)\s*$/);
  if (m) return { name: clean(m[1]), year: m[2] };
  return { name: clean(title), year: null };
}

function tmdbImage(path) {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  return `${TMDB_IMAGE_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

function parseJsonLd($) {
  const nodes = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).contents().text());
      const graph = Array.isArray(data) ? data : data['@graph'] || [data];
      graph.forEach((n) => n && typeof n === 'object' && nodes.push(n));
    } catch {
      /* skip malformed JSON-LD */
    }
  });
  return nodes;
}

function findByType(nodes, types) {
  return nodes.find((n) => types.includes(n['@type'])) || null;
}

function castOf(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  return list
    .map((v) =>
      typeof v === 'string'
        ? { name: clean(v), url: null }
        : { name: clean(v?.name), url: v?.url ? String(v.url) : null },
    )
    .filter((c) => c.name);
}

function namesOf(value) {
  return castOf(value).map((c) => c.name);
}

function parseMinutes(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/i.exec(iso || '');
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] || 0) * 60 + Number(m[2] || 0);
}

function parseDurationText(text) {
  const s = clean(text).toLowerCase();
  if (!s) return null;
  const h = s.match(/(\d+)\s*j/);
  const m = s.match(/(\d+)\s*m/);
  if (!h && !m) return null;
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
}

function parseCount(text) {
  const s = clean(text)
    .toLowerCase()
    .replace(/^imdb/, '')
    .replace(/\bsuara\b/, '')
    .trim();
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*(rb|jt|k|m)?/);
  if (!m) return null;
  let n = Number(m[1].replace(',', '.'));
  if (m[2] === 'rb' || m[2] === 'k') n *= 1000;
  else if (m[2] === 'jt' || m[2] === 'm') n *= 1_000_000;
  return Math.round(n);
}

function pageTitleOf($) {
  const raw = clean($('title').first().text());
  const m = raw.match(
    /^Nonton\s+(?:Serial\s+)?(?:Film\s+)?(.+?)(?:\s+Season\s+\d+\s+Episode\s+\d+)?\s+Sub\s+Indo\s*\/\s*PUSATFILM21$/i,
  );
  return m ? clean(m[1]) : raw;
}

function fileUrlFromEmbed(embed) {
  if (!embed) return null;
  try {
    const u = new URL(embed);
    const m = u.pathname.match(/^\/embed\/(.+)$/);
    return m ? `${u.origin}/file/${m[1]}` : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Next.js App Router RSC flight payload
// ---------------------------------------------------------------------------

/**
 * Join every `self.__next_f.push([1,"..."])` chunk into the flight string and
 * parse each `id:json` row. React references (`$L..`, `$undefined`) stay as strings.
 */
export function parseFlightRows(html) {
  const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)].map((m) => {
    try {
      return JSON.parse(`"${m[1]}"`);
    } catch {
      return '';
    }
  });
  const flight = chunks.join('');
  const rows = [];
  for (const line of flight.split('\n')) {
    const m = /^([0-9a-f]+):(.*)$/.exec(line);
    if (!m) continue;
    try {
      rows.push(JSON.parse(m[2]));
    } catch {
      /* skip non-JSON rows (module refs, text chunks) */
    }
  }
  return rows;
}

function walk(value, visit, depth = 0) {
  if (value == null || depth > 20) return;
  if (Array.isArray(value)) {
    for (const v of value) walk(v, visit, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    visit(value);
    for (const v of Object.values(value)) walk(v, visit, depth + 1);
  }
}

/**
 * Player props object: carries titleId + posterUrl + embedUrl (and `watch`).
 * Series pages have the same object with `embedUrl: null`; episode objects
 * (inside seasons[].episodes[]) have embedUrl but no titleId/posterUrl.
 */
function findPlayer(rows) {
  let found = null;
  for (const row of rows) {
    walk(row, (o) => {
      if (
        !found &&
        Number.isFinite(o.titleId) &&
        'embedUrl' in o &&
        typeof o.posterUrl === 'string'
      ) {
        found = o;
      }
    });
    if (found) break;
  }
  return found;
}

/** Season/episode payload: { seriesSlug, seasons[], initialSeason, activeEpisode? }. */
function findSeriesData(rows) {
  let found = null;
  for (const row of rows) {
    walk(row, (o) => {
      if (
        !found &&
        Array.isArray(o.seasons) &&
        o.seasons.some((s) => s && Array.isArray(s.episodes))
      ) {
        found = o;
      }
    });
    if (found) break;
  }
  return found;
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

function parseCard($, el, baseUrl) {
  const $a = $(el);
  const href = $a.attr('href');
  const url = absoluteUrl(href, baseUrl);
  if (!url) return null;

  const cardText = clean($a.text());
  if (FILTER_CARD_RE.test(cardText)) return null;

  const kind = /^\/series\//.test(new URL(url).pathname) ? 'series' : 'movie';
  const rawTitle = clean($a.find('h2, p').first().text());
  const { name, year } = stripYear(rawTitle);
  const $img = $a.find('img').first();
  const alt = clean($img.attr('alt'));

  const badges = $a
    .find('span')
    .map((_, s) => clean($(s).text()))
    .get()
    .filter((t) => t && t.length <= 24);

  let rating = null;
  let quality = null;
  let type = null;
  let season = null;
  let status = null;
  for (const b of badges) {
    const r = b.match(/^★\s*(\d+(?:\.\d+)?)/);
    if (r) {
      rating = r[1];
      continue;
    }
    if (/^(film|tv|serial tv)$/i.test(b)) {
      type = b;
      continue;
    }
    if (/^s\d+$/i.test(b)) {
      season = Number(b.slice(1));
      continue;
    }
    if (STATUS_RE.test(b)) {
      status = b;
      continue;
    }
    if (QUALITY_RE.test(b)) {
      quality = b;
      continue;
    }
  }

  return {
    title: name || alt,
    rawTitle: rawTitle || alt,
    url,
    slug: slugOf(url),
    kind,
    poster: absoluteUrl($img.attr('src'), baseUrl),
    alt: alt || null,
    year,
    rating,
    quality,
    type,
    season,
    status,
  };
}

/**
 * Parse listing pages: /movie, /series, /genre/<slug>, /search?q=, /page/N.
 * Cards live in `div.card-grid > a`; hero carousels are skipped.
 */
export function parseListing(html, baseUrl) {
  const $ = cheerio.load(html);
  const items = [];
  const seen = new Set();

  $('.card-grid > a').each((_, el) => {
    const item = parseCard($, el, baseUrl);
    if (!item || seen.has(item.url)) return;
    seen.add(item.url);
    items.push(item);
  });

  const pagination = $('a[href*="/page/"]')
    .map((_, el) => ({
      label: clean($(el).text()) || null,
      url: absoluteUrl($(el).attr('href'), baseUrl),
    }))
    .get()
    .filter((p, i, arr) => p.url && arr.findIndex((x) => x.url === p.url) === i);

  return {
    pageTitle: clean($('title').first().text()) || null,
    count: items.length,
    items,
    pagination,
    next: pagination[0]?.url || null,
  };
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

function parseFacts($) {
  const facts = {};
  $('span.flex.flex-col').each((_, el) => {
    const $el = $(el);
    const spans = $el.children('span');
    if (spans.length !== 2) return;
    const label = clean(spans.eq(1).text()).toLowerCase();
    if (!FACT_LABELS.has(label)) return;
    const value = clean(spans.eq(0).text());
    if (value) facts[label] = value;
  });
  return facts;
}

function parseImdb($) {
  let out = null;
  $('a[href*="imdb.com/title/"]').each((_, el) => {
    if (out) return;
    const $a = $(el);
    const $col = $a.closest('span.flex.flex-col');
    if (!$col.length) return;
    const ratingText = clean($col.children('span').first().text());
    const m = ratingText.match(/(\d+(?:\.\d+)?)/);
    out = {
      rating: m ? m[1] : null,
      votes: parseCount($a.text()),
      url: $a.attr('href') || null,
    };
  });
  return out;
}

function mapEpisode(ep, seasonNumber, seriesSlug, origin) {
  const number = ep.number ?? null;
  const path =
    seriesSlug && seasonNumber != null && number != null
      ? `/series/${seriesSlug}/season/${seasonNumber}/episode/${number}`
      : null;
  return {
    id: ep.id ?? null,
    season: seasonNumber,
    number,
    name: clean(ep.name) || null,
    overview: clean(ep.overview) || null,
    airDate: ep.airDate || null,
    stillPath: ep.stillPath || null,
    still: tmdbImage(ep.stillPath),
    runtime: ep.runtime ?? null,
    voteAverage: ep.voteAverage != null ? Number(ep.voteAverage) : null,
    downloadCount: ep.downloadCount ?? null,
    imdbVotes: ep.imdbVotes ?? null,
    embedUrl: ep.embedUrl || null,
    downloadUrl: ep.downloadUrl || null,
    url: path ? `${origin}${path}` : null,
  };
}

function mapSeasons(seriesData, seriesSlug, origin) {
  return (seriesData?.seasons || []).map((s) => ({
    id: s.id ?? null,
    number: s.number ?? null,
    name: clean(s.name) || null,
    posterPath: s.posterPath || null,
    poster: tmdbImage(s.posterPath),
    episodes: (s.episodes || []).map((e) => mapEpisode(e, s.number ?? null, seriesSlug, origin)),
  }));
}

/**
 * Parse a detail page: /movie/<slug>, /series/<slug>, /series/<slug>/season/N/episode/N.
 * Metadata comes from JSON-LD; embed and season/episode data come from the RSC flight.
 */
export function parseDetail(html, pageUrl) {
  const $ = cheerio.load(html);
  let origin = '';
  let pathname = '/';
  try {
    const u = new URL(pageUrl);
    origin = u.origin;
    pathname = u.pathname;
  } catch {
    /* keep defaults */
  }

  const kind = /\/season\/\d+\/episode\/\d+/i.test(pathname)
    ? 'episode'
    : /^\/series\//i.test(pathname)
      ? 'series'
      : 'movie';

  const nodes = parseJsonLd($);
  const ldMovie = findByType(nodes, ['Movie']);
  const ldSeries = findByType(nodes, ['TVSeries']);
  const ldEpisode = findByType(nodes, ['TVEpisode']);

  const rows = parseFlightRows(html);
  const player = findPlayer(rows);
  const seriesData = findSeriesData(rows);

  const facts = parseFacts($);
  const imdb = parseImdb($);
  const tagTitle = pageTitleOf($);

  const embed =
    typeof player?.embedUrl === 'string' && /^https?:\/\//i.test(player.embedUrl)
      ? player.embedUrl
      : null;
  const titleId = Number.isFinite(player?.titleId) ? player.titleId : null;
  const watch =
    player?.watch && typeof player.watch === 'object'
      ? {
          titleId: player.watch.titleId ?? null,
          episodeId: player.watch.episodeId ?? null,
        }
      : null;
  const backdrop = absoluteUrl(player?.backdropUrl, pageUrl) || null;
  const downloadApi = absoluteUrl($('a[href*="/api/download"]').first().attr('href'), pageUrl) || null;
  const derivedDownload = fileUrlFromEmbed(embed);

  const seriesSlug =
    seriesData?.seriesSlug ||
    (pathname.match(/^\/series\/([^/]+)/) || [])[1] ||
    (kind === 'series' ? slugOf(pageUrl) : null) ||
    null;
  const seasons = seriesData ? mapSeasons(seriesData, seriesSlug, origin) : [];
  const episodes = seasons.flatMap((s) => s.episodes);

  if (kind === 'movie') {
    const main = ldMovie;
    const releaseDate = main?.datePublished || null;
    const durationMinutes = parseMinutes(main?.duration) ?? parseDurationText(facts.durasi);
    return {
      url: pageUrl,
      slug: slugOf(pageUrl),
      kind,
      title: clean(main?.name) || stripYear(tagTitle).name,
      rawTitle: tagTitle,
      pageTitle: tagTitle,
      year:
        (releaseDate ? String(releaseDate).slice(0, 4) : null) ||
        stripYear(tagTitle).year ||
        facts.tahun ||
        null,
      quality: facts.kualitas || null,
      rating: imdb?.rating || null,
      imdb,
      siteRating: main?.aggregateRating
        ? {
            value: main.aggregateRating.ratingValue ?? null,
            count: main.aggregateRating.ratingCount ?? null,
            best: main.aggregateRating.bestRating ?? null,
            worst: main.aggregateRating.worstRating ?? null,
          }
        : null,
      ageRating: main?.contentRating || facts.usia || null,
      durationMinutes,
      duration: facts.durasi || (durationMinutes ? `${durationMinutes} menit` : null),
      genres: namesOf(main?.genre),
      director: namesOf(main?.director).join(', ') || null,
      actors: namesOf(main?.actor).join(', ') || null,
      cast: castOf(main?.actor),
      releaseDate,
      synopsis: clean(main?.description) || null,
      poster: absoluteUrl(main?.image, pageUrl) || null,
      backdrop,
      embed,
      trailer: absoluteUrl(main?.trailer?.embedUrl, pageUrl) || null,
      titleId,
      watch,
      downloadUrl: derivedDownload,
      downloadApi,
      facts,
    };
  }

  if (kind === 'series') {
    const main = ldSeries;
    const releaseDate = main?.startDate || null;
    return {
      url: pageUrl,
      slug: seriesSlug || slugOf(pageUrl),
      kind,
      title: clean(main?.name) || stripYear(tagTitle).name,
      rawTitle: tagTitle,
      pageTitle: tagTitle,
      year:
        (releaseDate ? String(releaseDate).slice(0, 4) : null) ||
        stripYear(tagTitle).year ||
        facts.tahun ||
        null,
      releaseDate,
      status: facts.status || null,
      numberOfSeasons: main?.numberOfSeasons ?? (seasons.length || null),
      rating: imdb?.rating || null,
      imdb,
      siteRating: main?.aggregateRating
        ? {
            value: main.aggregateRating.ratingValue ?? null,
            count: main.aggregateRating.ratingCount ?? null,
          }
        : null,
      ageRating: main?.contentRating || facts.usia || null,
      genres: namesOf(main?.genre),
      director: namesOf(main?.director).join(', ') || null,
      actors: namesOf(main?.actor).join(', ') || null,
      cast: castOf(main?.actor),
      synopsis: clean(main?.description) || null,
      poster: absoluteUrl(main?.image, pageUrl) || null,
      backdrop,
      embed,
      trailer: absoluteUrl(main?.trailer?.embedUrl, pageUrl) || null,
      titleId,
      seriesSlug,
      seriesUrl: pageUrl,
      initialSeason: seriesData?.initialSeason ?? null,
      seasons,
      episodes,
      facts,
    };
  }

  // Episode
  const main = ldEpisode;
  const seriesName = clean(main?.partOfSeries?.name) || null;
  const seriesUrl =
    absoluteUrl(main?.partOfSeries?.url, pageUrl) ||
    (seriesSlug ? `${origin}/series/${seriesSlug}` : null) ||
    null;

  const seasonRaw = main?.partOfSeason?.seasonNumber ?? (pathname.match(/\/season\/(\d+)/) || [])[1] ?? null;
  const episodeRaw = main?.episodeNumber ?? (pathname.match(/\/episode\/(\d+)/) || [])[1] ?? null;
  const season = seasonRaw != null && Number.isFinite(Number(seasonRaw)) ? Number(seasonRaw) : null;
  const episode = episodeRaw != null && Number.isFinite(Number(episodeRaw)) ? Number(episodeRaw) : null;

  const active =
    episodes.find(
      (e) =>
        (watch?.episodeId != null && e.id === watch.episodeId) ||
        (e.season === season && e.number === episode),
    ) || null;

  const markedEpisodes = episodes.map((e) => ({
    ...e,
    current: active ? e.id != null && e.id === active.id : false,
  }));

  const durationMinutes =
    parseDurationText(facts.durasi) ?? (active?.runtime != null ? Number(active.runtime) : null);

  return {
    url: pageUrl,
    slug: seriesSlug || slugOf(pageUrl),
    kind,
    title: seriesName || stripYear(tagTitle).name,
    rawTitle: tagTitle,
    pageTitle: tagTitle,
    episodeName: clean(main?.name) || active?.name || null,
    year:
      (main?.datePublished ? String(main.datePublished).slice(0, 4) : null) ||
      (active?.airDate ? String(active.airDate).slice(0, 4) : null) ||
      null,
    season,
    episode,
    seasonName: seasons.find((s) => s.number === season)?.name || null,
    rating: imdb?.rating || null,
    imdb,
    voteAverage: active?.voteAverage ?? null,
    ageRating: facts.usia || null,
    durationMinutes,
    duration: facts.durasi || (durationMinutes ? `${durationMinutes} menit` : null),
    genres: [],
    synopsis: clean(main?.description) || active?.overview || null,
    poster: absoluteUrl(main?.image, pageUrl) || absoluteUrl(player?.posterUrl, pageUrl) || null,
    backdrop,
    still: absoluteUrl(main?.image, pageUrl) || tmdbImage(active?.stillPath) || null,
    embed,
    trailer: null,
    titleId,
    watch,
    seriesSlug,
    seriesUrl,
    seasonNumber: season,
    initialSeason: seriesData?.initialSeason ?? null,
    activeEpisode: seriesData?.activeEpisode ?? null,
    seasons,
    episodes: markedEpisodes,
    episodeId: active?.id ?? watch?.episodeId ?? null,
    downloadUrl: active?.downloadUrl || derivedDownload,
    downloadApi,
    releaseDate: main?.datePublished || active?.airDate || null,
    facts,
  };
}

// ---------------------------------------------------------------------------
// Scraper
// ---------------------------------------------------------------------------

export class PusatfilmScraper {
  constructor({ baseUrl = process.env.PUSATFILM_BASE_URL || PUSATFILM_BASE_URL, client, ...clientOptions } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.client = client || createClient(clientOptions);
  }

  resolve(pathOrUrl) {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    if (pathOrUrl.startsWith('/')) return `${this.baseUrl}${pathOrUrl}`;
    return `${this.baseUrl}/${pathOrUrl}`;
  }

  async #fetchHtml(url) {
    const res = await this.client.request(url);
    if (!res.ok) {
      throw new HttpError(`HTTP ${res.status} for ${url}`, { status: res.status, url, body: res.html });
    }
    return res;
  }

  async listing(path = '/movie') {
    const url = this.resolve(path);
    const res = await this.#fetchHtml(url);
    const finalUrl = res.url || url;
    return { source: finalUrl, ...parseListing(res.html, finalUrl) };
  }

  /**
   * Listing with paging. Uses /path/page/N (the site ignores ?page=).
   * /search paths accept a `page` but the site returns the same 40 results.
   */
  async listPage(path = '/movie', page = 1) {
    const n = Math.max(1, Number(page) || 1);
    const raw = String(path || '/movie').trim() || '/movie';
    if (/^https?:\/\//i.test(raw)) return this.listing(raw);

    const [pathnameRaw, query = ''] = raw.replace(/\/+$/, '').split('?');
    const pathname = pathnameRaw || '/';
    let target;
    if (n > 1) {
      target = query ? `${pathname}?${query}&page=${n}` : `${pathname}/page/${n}`;
    } else {
      target = query ? `${pathname}?${query}` : pathname;
    }

    const result = await this.listing(target);
    return {
      ...result,
      path: pathname,
      page: n,
      paging: pathname !== '/search',
    };
  }

  async search(query, { page = 1 } = {}) {
    const params = new URLSearchParams({ q: query });
    const url = this.resolve(`/search?${params}`);
    const res = await this.#fetchHtml(url);
    const finalUrl = res.url || url;
    return {
      source: finalUrl,
      query,
      page: Number(page) || 1,
      paging: false, // search returns up to 40 results, no paging
      ...parseListing(res.html, finalUrl),
    };
  }

  async #detailUrl(url) {
    const res = await this.#fetchHtml(url);
    const finalUrl = res.url || url;
    return { source: finalUrl, ...parseDetail(res.html, finalUrl) };
  }

  async detail(slugOrUrl) {
    const raw = String(slugOrUrl || '').trim();
    if (!raw) throw new HttpError('Not found: empty slug', { status: 404 });
    if (/^https?:\/\//i.test(raw)) return this.#detailUrl(raw);

    const path = raw.replace(/^\/+/, '');
    if (/^(movie|series)\//.test(path)) return this.#detailUrl(this.resolve(`/${path}`));
    if (/\/season\/\d+\/episode\/\d+$/i.test(path)) {
      return this.#detailUrl(this.resolve(`/series/${path}`));
    }

    try {
      return await this.#detailUrl(this.resolve(`/movie/${path}`));
    } catch (err) {
      if (err.status !== 404) throw err;
      return this.#detailUrl(this.resolve(`/series/${path}`));
    }
  }

  film(slugOrUrl) {
    return this.detail(slugOrUrl);
  }

  episode(slugOrUrl) {
    return this.detail(slugOrUrl);
  }
}
