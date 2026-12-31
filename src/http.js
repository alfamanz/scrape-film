import { Impit } from 'impit';
import { setTimeout as sleep } from 'node:timers/promises';

export const DEFAULT_HEADERS = {
  'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

export class HttpError extends Error {
  constructor(message, { status = null, url = null, body = null } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

export class CloudflareBlockedError extends HttpError {
  constructor(url, body) {
    super('Blocked by Cloudflare challenge (no browser in this stack)', { status: 403, url, body });
    this.name = 'CloudflareBlockedError';
  }
}

/**
 * HTTP client on top of impit (browser TLS/header impersonation, no Chromium).
 * Adds polite throttling, retries on transient failures, and clear errors for
 * Cloudflare challenge pages.
 */
export function createClient({
  browser = process.env.SCRAPE_BROWSER || 'chrome',
  timeout = 20_000,
  minDelayMs = 350,
  retries = 2,
  impitOptions = {},
} = {}) {
  const impit = new Impit({ browser, timeout, followRedirects: true, ...impitOptions });
  let lastRequestAt = 0;

  async function throttle() {
    const wait = minDelayMs - (Date.now() - lastRequestAt);
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
  }

  async function request(url, { headers = {}, method = 'GET', body, retries: maxRetries = retries } = {}) {
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await throttle();
        const res = await impit.fetch(url, {
          method,
          body,
          headers: { ...DEFAULT_HEADERS, ...headers },
        });
        const html = await res.text();
        const finalUrl = res.url || url;

        if (res.status === 403 && /just a moment|cf-mitigated|challenge-platform/i.test(html)) {
          throw new CloudflareBlockedError(finalUrl, html);
        }
        if (res.status >= 500 || res.status === 429) {
          throw new HttpError(`HTTP ${res.status}`, { status: res.status, url: finalUrl, body: html });
        }
        return { status: res.status, ok: res.ok, url: finalUrl, headers: res.headers, html };
      } catch (err) {
        lastError = err;
        if (err instanceof CloudflareBlockedError) throw err;
        if (attempt < maxRetries) await sleep(500 * (attempt + 1));
      }
    }
    throw lastError;
  }

  return { impit, request };
}
