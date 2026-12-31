import * as cheerio from 'cheerio';
import { createClient, HttpError } from './http.js';
import { clean, absoluteUrl, slugOf } from './parse.js';

export const BK_BASE_URL = 'https://bioskopkeren.top';

function stripYear(title) {
  const m = clean(title).match(/^(.*?)\s*\((\d{4})\)\s*$/);
  if (m) return { name: clean(m[1]), year: m[2] };
  return { name: clean(title), year: null };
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

function names(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((v) => (typeof v === 'string' ? v : v?.name)).filter(Boolean);
}

function parseMinutes(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/i.exec(iso || '');
  if (!m || (!m[1] && !m[2])) return null;
  return (Number(m[1] || 0) * 60) + Number(m[2] || 0);
}

function parseCard($, el, baseUrl) {
  const $el = $(el);
  const $a = $el.find('a.bk-kartu-tautan').first().length
    ? $el.find('a.bk-kartu-tautan').first()
    : $el.find('a').first();
  const href = $a.attr('href');
  if (!href) return null;
  const url = absoluteUrl(href, baseUrl);
  if (!url) return null;

  const rawTitle = clean($el.find('.bk-kartu-judul').text()) || clean($a.attr('title'));
  const { name, year } = stripYear(rawTitle);
  const ratingText = clean($el.find('.bk-nilai').text());
  const isSeries = $el.find('.bk-lencana-serial').length > 0;

  return {
    title: name,
    rawTitle,
    url,
    slug: slugOf(url),
    kind: isSeries ? 'series' : 'movie',
    poster: absoluteUrl($el.find('img').first().attr('src'), baseUrl),
    quality: clean($el.find('.bk-lencana').first().text()) || null,
    year,
    rating: ratingText || null,
  };
}

/**
 * Parse bioskopkeren listing pages (home, /film-terbaru/, /series/, /genre/...,
 * /tahun/..., search, and their /page/N/ variants).
 */
export function parseListing(html, baseUrl) {
  const $ = cheerio.load(html);
  const items = [];
  const seen = new Set();

  $('article.bk-kartu').each((_, el) => {
    const item = parseCard($, el, baseUrl);
    if (!item || seen.has(item.url)) return;
    seen.add(item.url);
    items.push(item);
  });

  const pagination = $('nav.bk-nav-hal a.page-numbers')
    .map((_, el) => {
      const $a = $(el);
      return {
        label: clean($a.text()) || clean($a.attr('aria-label')) || null,
        url: absoluteUrl($a.attr('href'), baseUrl),
        current: $a.hasClass('current'),
      };
    })
    .get()
    .filter((p) => p.url && !p.url.includes('#') && p.label !== '…');

  const infoText = clean($('p.bk-hal-info').text());
  const infoMatch = infoText.match(/Halaman\s+(\d+)\s+dari\s+([\d.,]+)/i);
  const page = infoMatch ? Number(infoMatch[1]) : 1;
  const totalPages = infoMatch ? Number(infoMatch[2].replace(/[.,]/g, '')) : null;

  const heading = clean($('h1').first().text()) || null;

  return {
    pageTitle: clean($('title').first().text()) || null,
    heading,
    count: items.length,
    page,
    totalPages,
    items,
    pagination,
  };
}

function parseKeywords($) {
  let out = [];
  $('.bk-blok p').each((_, el) => {
    const $p = $(el);
    if (!/Kata kunci film ini/i.test($p.text())) return;
    const $clone = $p.clone();
    $clone.find('span').remove();
    out = clean($clone.text())
      .split(',')
      .map((s) => clean(s))
      .filter(Boolean);
  });
  return out;
}

/**
 * Parse a bioskopkeren detail page: movie, series, or episode (/nonton/<slug>/).
 * Uses JSON-LD (Movie/TVSeries/TVEpisode + VideoObject) and DOM fallbacks.
 */
export function parseDetail(html, pageUrl) {
  const $ = cheerio.load(html);
  const nodes = parseJsonLd($);
  const video = findByType(nodes, ['VideoObject']);
  const main = findByType(nodes, ['Movie', 'TVSeries', 'TVEpisode']);

  let kind = 'movie';
  if (main) {
    kind = { Movie: 'movie', TVSeries: 'series', TVEpisode: 'episode' }[main['@type']] || 'movie';
  } else if (/\/nonton\//.test(pageUrl)) {
    kind = 'episode';
  }

  const rawTitle = clean($('h1').first().text()) || clean($('title').first().text());
  const titleTag = clean($('title').first().text());

  // Episode metadata (season / episode number) and series backlink.
  const episodeNumber = main && Number.isFinite(main.episodeNumber) ? String(main.episodeNumber) : null;
  const seasonNumber = main?.partOfSeason?.seasonNumber != null ? String(main.partOfSeason.seasonNumber) : null;
  const seriesName = kind === 'episode' ? clean(main?.partOfSeries?.name || '') || null : null;
  const seriesUrl = kind === 'episode' ? absoluteUrl(main?.partOfSeries?.url, pageUrl) || null : null;

  // Metadata rows: <div class="bk-detail-baris"><span>Genre</span>: value</div>
  const facts = {};
  $('.bk-detail-baris').each((_, el) => {
    const $el = $(el);
    const label = clean($el.find('span').first().text()).toLowerCase();
    if (!label) return;
    const $clone = $el.clone();
    $clone.find('span').first().remove();
    facts[label] = clean($clone.text()).replace(/^:\s*/, '');
  });

  const ratingText = facts['imdb rating'] || '';
  const ratingMatch = ratingText.match(/(\d+(?:\.\d+)?)/);

  let title = clean(main?.name || '').replace(/\s+Episode\s+\d+$/i, '') || null;
  if (kind === 'episode' && seriesName) title = seriesName;
  if (!title) {
    title = clean($('.bk-detail-poster img').first().attr('alt')).replace(/\s*\(\d{4}\)\s*$/, '') || null;
  }
  const { name: cleanTitle, year: titleYear } = stripYear(title || '');
  if (cleanTitle) title = cleanTitle;

  // Episode pages put their own URL in VideoObject.embedUrl; the real player
  // URL lives in #bk-pemutar[data-embed]. Ignore self-referencing embeds.
  const sameAsPage = (u) => {
    try {
      const a = new URL(u);
      const b = new URL(pageUrl);
      return a.host === b.host && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
    } catch {
      return false;
    }
  };
  const videoEmbed = absoluteUrl(video?.embedUrl, pageUrl);
  const embed =
    absoluteUrl($('#bk-pemutar').attr('data-embed'), pageUrl) ||
    (videoEmbed && !sameAsPage(videoEmbed) ? videoEmbed : null) ||
    absoluteUrl($('.bk-pemutar iframe').first().attr('src'), pageUrl) ||
    null;

  const episodes = [];
  const epSeen = new Set();
  $('.bk-eps-btn').each((_, a) => {
    const $a = $(a);
    const url = absoluteUrl($a.attr('href'), pageUrl);
    if (!url || epSeen.has(url)) return;
    epSeen.add(url);
    episodes.push({
      label: clean($a.text()) || null,
      title: clean($a.attr('title')) || null,
      url,
      slug: slugOf(url),
      current: $a.hasClass('bk-eps-kini'),
    });
  });

  const durationMinutes = parseMinutes(main?.duration);
  const synopsis = clean($('.bk-detail-ringkas').first().text()) || null;
  const poster =
    absoluteUrl($('meta[property="og:image"]').attr('content'), pageUrl) ||
    absoluteUrl($('.bk-detail-poster img').first().attr('src'), pageUrl) ||
    null;

  return {
    url: pageUrl,
    slug: slugOf(pageUrl),
    kind,
    title,
    rawTitle,
    titleTag,
    year: (main?.datePublished ? String(main.datePublished).slice(0, 4) : null) || titleYear || null,
    quality: clean($('.bk-pil').first().text()).replace(/[()]/g, '') || null,
    rating: ratingMatch ? ratingMatch[1] : null,
    durationMinutes,
    duration: durationMinutes ? `${durationMinutes} menit` : null,
    season: seasonNumber,
    episode: episodeNumber,
    genres: names(main?.genre).length ? names(main.genre) : names(main?.partOfSeries?.genre),
    director: names(main?.director).join(', ') || null,
    actors: names(main?.actor).join(', ') || null,
    country: main?.countryOfOrigin?.name || facts.country || null,
    keywords: parseKeywords($),
    poster,
    embed,
    synopsis,
    series: seriesName ? { title: seriesName, url: seriesUrl } : null,
    facts,
    episodes,
  };
}

export class BioskopkerenScraper {
  constructor({ baseUrl = process.env.BK_BASE_URL || BK_BASE_URL, client, ...clientOptions } = {}) {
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

  async listing(path = '/') {
    const url = this.resolve(path);
    const res = await this.#fetchHtml(url);
    return { source: res.url || url, ...parseListing(res.html, res.url || url) };
  }

  async listPage(path = '/', page = 1) {
    const cleanPath = path.replace(/\/+$/, '');
    const target = Number(page) > 1 ? `${cleanPath}/page/${page}/` : `${cleanPath}/`;
    return this.listing(target === '/' ? '/' : target);
  }

  async search(query, { page = 1 } = {}) {
    const params = new URLSearchParams({ s: query });
    const url = Number(page) > 1
      ? this.resolve(`/page/${page}/?${params}`)
      : this.resolve(`/?${params}`);
    const res = await this.#fetchHtml(url);
    return { source: res.url || url, query, ...parseListing(res.html, res.url || url) };
  }

  async detail(slugOrUrl) {
    const url = /^https?:\/\//i.test(slugOrUrl)
      ? slugOrUrl
      : this.resolve(slugOrUrl.startsWith('/') ? slugOrUrl : `/${slugOrUrl}/`);
    const res = await this.#fetchHtml(url);
    return { source: res.url || url, ...parseDetail(res.html, res.url || url) };
  }

  film(slugOrUrl) {
    return this.detail(slugOrUrl);
  }
}
