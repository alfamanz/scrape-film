import * as cheerio from 'cheerio';
import { createClient, HttpError } from './http.js';
import { clean, absoluteUrl, slugOf } from './parse.js';

export const DUTAMOVIE_BASE_URL = 'https://dutamovie21.stream';
export const INDOMAX_BASE_URL = 'https://akses19.indomax21.xyz';

// Hosts that only carry trailers/extras, never the main player.
const TRAILER_HOST_RE = /(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|facebook\.com\/.*\/videos)/i;

function stripYear(title) {
  const m = clean(title).match(/^(.*?)\s*\((\d{4})\)\s*$/);
  if (m) return { name: clean(m[1]), year: m[2] };
  return { name: clean(title), year: null };
}

function pickImage($img, baseUrl) {
  const srcset = $img.attr('srcset');
  if (srcset) {
    const candidates = srcset
      .split(',')
      .map((s) => s.trim().split(/\s+/))
      .map(([u, w]) => ({ u, w: parseInt(w, 10) || 0 }))
      .filter((c) => c.u);
    if (candidates.length) {
      candidates.sort((a, b) => b.w - a.w);
      return absoluteUrl(candidates[0].u, baseUrl);
    }
  }
  return absoluteUrl($img.attr('src'), baseUrl);
}

function kindOf(url) {
  try {
    const p = new URL(url).pathname;
    if (p.startsWith('/eps/')) return 'episode';
    if (p.startsWith('/tv/')) return 'series';
  } catch {
    /* ignore */
  }
  return 'movie';
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function parseCard($, el, baseUrl) {
  const $el = $(el);
  const $link = $el.find('h2.entry-title a').first().length
    ? $el.find('h2.entry-title a').first()
    : $el.find('a[itemprop="url"]').first().length
      ? $el.find('a[itemprop="url"]').first()
      : $el.find('a').first();
  const href = $link.attr('href');
  if (!href) return null;

  const url = absoluteUrl(href, baseUrl);
  if (!url) return null;

  const rawTitle = clean($link.text()) || clean($el.find('h2').first().text());
  const { name, year } = stripYear(rawTitle);

  const ratingText = clean($el.find('.gmr-rating-item').text());
  const ratingMatch = ratingText.match(/(\d+(?:\.\d+)?)/);

  const genres = $el
    .find('.gmr-movie-on a[rel="category tag"]')
    .map((_, a) => clean($(a).text()))
    .get()
    .filter(Boolean);
  const country = $el.find('.gmr-movie-on a[rel="tag"]').map((_, a) => clean($(a).text())).get().filter(Boolean);
  const quality = clean($el.find('.gmr-quality-item').text()) || null;
  const duration = clean($el.find('.gmr-duration-item').text()) || null;
  const dateCreated = $el.find('time[itemprop="dateCreated"]').attr('datetime') || null;
  const trailer = absoluteUrl($el.find('a.gmr-trailer-popup').first().attr('href'), baseUrl) || null;
  const director = clean($el.find('[itemprop="director"] [itemprop="name"]').first().text()) || null;

  return {
    title: name,
    rawTitle,
    url,
    slug: slugOf(url),
    kind: kindOf(url),
    poster: pickImage($el.find('img').first(), baseUrl),
    quality,
    year,
    rating: ratingMatch ? ratingMatch[1] : null,
    duration,
    genres,
    country,
    director,
    trailer,
    dateCreated,
  };
}

/**
 * Parse listing pages (homepage, /page/N/, search, category/quality/year/country archives).
 */
export function parseListing(html, baseUrl) {
  const $ = cheerio.load(html);
  const items = [];
  const seen = new Set();

  $('article.item, article.item-infinite').each((_, el) => {
    const item = parseCard($, el, baseUrl);
    if (!item || seen.has(item.url)) return;
    seen.add(item.url);
    items.push(item);
  });

  const pagination = $('.inf-pagination a')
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
  };
}

/**
 * Parse a detail page: movie post, series (/tv/), or episode (/eps/).
 * Trailers (YouTube) are kept in `trailer` and never used as `embed`.
 */
export function parseDetail(html, pageUrl) {
  const $ = cheerio.load(html);

  const rawTitle =
    clean($('h1.entry-title').first().text()) ||
    clean($('meta[property="og:title"]').attr('content')) ||
    clean($('title').first().text());
  const kind = kindOf(pageUrl);

  let title = rawTitle;
  let season = null;
  let episode = null;
  const epMatch = rawTitle.match(/^(.*?)\s+Season\s+(\d+)\s+Episode\s+(\d+)\s*$/i);
  if (epMatch) {
    title = clean(epMatch[1]);
    season = epMatch[2];
    episode = epMatch[3];
  }
  const { name, year: titleYear } = stripYear(title);

  // Metadata rows: <div class="gmr-moviedata"><strong>Label:</strong> value</div>
  const facts = {};
  const factLinks = {};
  $('.content-moviedata .gmr-moviedata').each((_, el) => {
    const $el = $(el);
    const label = clean($el.find('strong').first().text())
      .replace(/:\s*$/, '')
      .toLowerCase();
    if (!label) return;
    const $clone = $el.clone();
    $clone.find('strong').first().remove();
    const value = clean($clone.text()).replace(/^:\s*/, '');
    const links = $el
      .find('a')
      .map((_, a) => ({ name: clean($(a).text()), url: absoluteUrl($(a).attr('href'), pageUrl) }))
      .get()
      .filter((l) => l.name);
    facts[label] = value || links.map((l) => l.name).join(', ');
    if (links.length) factLinks[label] = links;
  });

  const publishedAt = $('time.entry-date[itemprop="datePublished"]').attr('datetime') || $('time[itemprop="datePublished"]').attr('datetime') || null;
  const updatedAt = $('time.updated').attr('datetime') || null;

  const synopsis =
    $('.entry-content > p')
      .map((_, p) => clean($(p).text()))
      .get()
      .filter(Boolean)
      .join(' ') ||
    clean($('meta[name="description"]').attr('content')) ||
    clean($('meta[property="og:description"]').attr('content')) ||
    null;

  const rating =
    clean($('[itemprop="ratingValue"]').first().text()) ||
    (clean($('.gmr-rating-item').first().text()).match(/(\d+(?:\.\d+)?)/) || [null])[0] ||
    null;

  const iframes = $('iframe')
    .map((_, el) => absoluteUrl($(el).attr('src'), pageUrl))
    .get()
    .filter(Boolean);
  const embed = iframes.find((u) => !TRAILER_HOST_RE.test(u)) || null;
  const trailerIframe = iframes.find((u) => TRAILER_HOST_RE.test(u)) || null;
  const trailer =
    absoluteUrl($('a.gmr-trailer-popup').first().attr('href'), pageUrl) ||
    trailerIframe ||
    null;

  const episodes = [];
  const epSeen = new Set();
  let seriesUrl = null;
  $('.gmr-listseries a').each((_, a) => {
    const href = $(a).attr('href');
    const label = clean($(a).text());
    if (!href) return;
    const url = absoluteUrl(href, pageUrl);
    if (!url) return;

    if (!/\/eps\//.test(url)) {
      // "Lihat Semua Episode" points back to the series page.
      if (url !== pageUrl && !seriesUrl) seriesUrl = url;
      return;
    }
    if (epSeen.has(url) || url === pageUrl) return;
    epSeen.add(url);
    const labelMatch = label.match(/S(\d+)\s*Eps?\s*(\d+)/i);
    episodes.push({
      label,
      url,
      slug: slugOf(url),
      title: clean($(a).attr('title')).replace(/^Permalink ke\s*/i, '') || null,
      season: labelMatch ? labelMatch[1] : null,
      episode: labelMatch ? labelMatch[2] : null,
    });
  });

  const downloads = [];
  const dlSeen = new Set();
  $('#download a, .gmr-download-list a').each((_, a) => {
    const url = absoluteUrl($(a).attr('href'), pageUrl);
    if (!url || dlSeen.has(url)) return;
    dlSeen.add(url);
    downloads.push({
      label: clean($(a).text()) || clean($(a).attr('title')) || null,
      url,
      host: hostOf(url),
    });
  });

  return {
    url: pageUrl,
    slug: slugOf(pageUrl),
    kind,
    title: name,
    rawTitle,
    year: facts.tahun || titleYear || null,
    quality: facts.kualitas || null,
    rating,
    ageRating: facts.rating || null,
    season,
    episode,
    episodeName: facts['nama episode'] || null,
    genres: (factLinks.genre || []).map((l) => l.name),
    country: facts.negara || null,
    releaseDate: facts.rilis || null,
    lastAired: facts['tanggal terakhir mengudara'] || null,
    episodeCount: facts['jumlah episode'] || null,
    network: facts.jaringan || null,
    duration: facts.durasi || null,
    tagline: facts.tagline || null,
    language: facts.bahasa || null,
    budget: facts.anggaran || null,
    revenue: facts.pendapatan || null,
    actors: facts.pemain || null,
    director: facts.direksi || null,
    views: facts['views today'] || null,
    author: facts.oleh || null,
    publishedAt,
    updatedAt,
    poster: absoluteUrl($('meta[property="og:image"]').attr('content'), pageUrl) || null,
    embed,
    trailer,
    seriesUrl,
    synopsis,
    facts,
    factLinks,
    episodes,
    downloads,
  };
}

export class MuviproScraper {
  constructor({ baseUrl, client, ...clientOptions } = {}) {
    if (!baseUrl) throw new Error('MuviproScraper requires baseUrl');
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
    const target = Number(page) > 1 ? `${cleanPath}/page/${page}/` : `${cleanPath || ''}/`;
    return this.listing(target || '/');
  }

  async search(query, { page = 1 } = {}) {
    const params = new URLSearchParams({ s: query });
    const url =
      Number(page) > 1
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

  episode(slugOrUrl) {
    return this.detail(slugOrUrl);
  }
}

export class DutamovieScraper extends MuviproScraper {
  constructor(options = {}) {
    super({ baseUrl: process.env.DUTAMOVIE_BASE_URL || DUTAMOVIE_BASE_URL, ...options });
  }
}

export class IndomaxScraper extends MuviproScraper {
  constructor(options = {}) {
    super({ baseUrl: process.env.INDOMAX_BASE_URL || INDOMAX_BASE_URL, ...options });
  }
}
