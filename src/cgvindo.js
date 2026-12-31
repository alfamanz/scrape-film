import * as cheerio from 'cheerio';
import { createClient, HttpError } from './http.js';
import { clean, absoluteUrl, slugOf } from './parse.js';

export const CGV_BASE_URL = 'http://178.62.62.73';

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

  const genres = $el.find('.gmr-movie-on a[rel="category tag"]').map((_, a) => clean($(a).text())).get();
  const country = $el.find('.gmr-movie-on a[rel="tag"]').map((_, a) => clean($(a).text())).get();
  const quality = clean($el.find('.gmr-quality-item a').first().text()) || null;
  const dateCreated = $el.find('time[itemprop="dateCreated"]').attr('datetime') || null;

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
    genres,
    country,
    dateCreated,
  };
}

/**
 * Parse CGVINDO listing pages (homepage, /page/N/, search, genre/country/year archives).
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
 * Parse a CGVINDO detail page: movie post, series (/tv/), or episode (/eps/).
 * Returns metadata, `embed` (player iframe URL when present), and `episodes`.
 */
export function parseDetail(html, pageUrl) {
  const $ = cheerio.load(html);

  const rawTitle = clean($('h1.entry-title').first().text()) || clean($('meta[property="og:title"]').attr('content'));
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
    const label = clean($el.find('strong').first().text()).replace(/:\s*$/, '').toLowerCase();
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

  const embed =
    absoluteUrl($('.gmr-server-wrap iframe').first().attr('src'), pageUrl) ||
    absoluteUrl($('iframe').first().attr('src'), pageUrl) ||
    null;

  const episodes = [];
  const epSeen = new Set();
  $('.gmr-listseries a').each((_, a) => {
    const href = $(a).attr('href');
    const label = clean($(a).text());
    if (!href || /lihat semua episode/i.test(label)) return;
    const url = absoluteUrl(href, pageUrl);
    if (!url || epSeen.has(url) || url === pageUrl) return;
    if (!/\/eps\//.test(url)) return;
    epSeen.add(url);
    const labelMatch = label.match(/S(\d+)\s*Eps?(\d+)/i);
    episodes.push({
      label,
      url,
      slug: slugOf(url),
      title: clean($(a).attr('title')).replace(/^Permalink ke\s*/i, '') || null,
      season: labelMatch ? labelMatch[1] : null,
      episode: labelMatch ? labelMatch[2] : null,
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
    season,
    episode,
    genres: (factLinks.genre || []).map((l) => l.name),
    country: facts.negara || null,
    releaseDate: facts.rilis || null,
    lastAired: facts['tanggal terakhir mengudara'] || null,
    episodeCount: facts['jumlah episode'] || null,
    actors: facts.pemain || null,
    director: facts.sutradara || null,
    views: facts.dilihat || null,
    author: facts.oleh || null,
    poster: absoluteUrl($('meta[property="og:image"]').attr('content'), pageUrl) || null,
    embed,
    synopsis,
    facts,
    factLinks,
    episodes,
  };
}

export class CgvindoScraper {
  constructor({ baseUrl = process.env.CGV_BASE_URL || CGV_BASE_URL, client, ...clientOptions } = {}) {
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
    const target = Number(page) > 1 ? `${cleanPath || ''}/page/${page}/` : `${cleanPath || ''}/`;
    return this.listing(target || '/');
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

  episode(slugOrUrl) {
    return this.detail(slugOrUrl);
  }
}
