import { createClient, HttpError } from './http.js';
import { parseListing, parseFilm, slugOf } from './parse.js';

export const DEFAULT_BASE_URL = 'https://layarkaca21.pro';

export class FilmScraper {
  constructor({ baseUrl = process.env.FILM_BASE_URL || DEFAULT_BASE_URL, client, ...clientOptions } = {}) {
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

  /** Scrape a listing page (default: /terbaru/). `path` can be /terbaru/, /film/, /genre/horor/, /page/2/ or full URL. */
  async listing(path = '/terbaru/') {
    const url = this.resolve(path);
    const res = await this.#fetchHtml(url);
    return { source: res.url || url, ...parseListing(res.html, res.url || url) };
  }

  /** Scrape a post listing. `page` >= 2 maps to /page/<n>/ appended to the path. */
  async listPage(path = '/terbaru/', page = 1) {
    const cleanPath = path.replace(/\/+$/, '');
    const target = Number(page) > 1 ? `${cleanPath}/page/${page}/` : `${cleanPath}/`;
    return this.listing(target);
  }

  /** Search via the site's `?s=` query. */
  async search(query, { page = 1 } = {}) {
    const params = new URLSearchParams({ s: query });
    if (page > 1) {
      const url = this.resolve(`/page/${page}/?${params}`);
      const res = await this.#fetchHtml(url);
      return { source: res.url, query, ...parseListing(res.html, res.url) };
    }
    const url = this.resolve(`/?${params}`);
    const res = await this.#fetchHtml(url);
    return { source: res.url, query, ...parseListing(res.html, res.url) };
  }

  /** Scrape a film detail page from a full URL, slug, or path. */
  async film(slugOrUrl) {
    const url = /^https?:\/\//i.test(slugOrUrl)
      ? slugOrUrl
      : this.resolve(slugOrUrl.startsWith('/') ? slugOrUrl : `/${slugOrUrl}/`);
    const res = await this.#fetchHtml(url);
    return { source: res.url || url, ...parseFilm(res.html, res.url || url) };
  }

  async filmBySlug(slug) {
    return this.film(`/${slugOf(slug) || slug}/`);
  }
}

export { createClient, HttpError };
