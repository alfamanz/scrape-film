import * as cheerio from 'cheerio';

export function clean(text) {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function absoluteUrl(href, baseUrl) {
  if (!href) return null;
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return null;
  }
}

export function slugOf(url) {
  try {
    const path = new URL(url).pathname.replace(/^\/+|\/+$/g, '');
    return path.split('/').pop() || null;
  } catch {
    return null;
  }
}

function parseCard($, el, baseUrl) {
  const $el = $(el);
  const href = $el.find('h3 a').first().attr('href') || $el.find('a.lk1-bing').first().attr('href');
  if (!href) return null;

  const url = absoluteUrl(href, baseUrl);
  if (!url) return null;

  const titleFromH3 = clean($el.find('h3').first().text());
  const titleAttr = clean($el.find('a.lk1-bing').attr('title'))
    .replace(/^Nonton\s+(Film\s+)?(Semi\s+)?/i, '')
    .replace(/\s+Sub\s+Indo.*$/i, '');
  const alt = clean($el.find('img').first().attr('alt'))
    .replace(/\s*\((\d{4})\)\s*Sub\s+Indo.*$/i, ' ($1)')
    .replace(/\s+Sub\s+Indo.*$/i, '');

  const small = clean($el.find('small').text());
  const yearSource = clean($el.find('.lk1-thn').text()) || small;
  const year = (yearSource.match(/\b(?:19|20)\d{2}\b/) || [null])[0];

  const ratingSource = clean($el.find('.lk1-skor').text());
  const ratingMatch = ratingSource.match(/(\d+(?:\.\d+)?)/) || small.match(/★\s*(\d+(?:\.\d+)?)/);

  return {
    title: titleFromH3 || titleAttr || alt,
    url,
    slug: slugOf(url),
    poster: absoluteUrl($el.find('img').first().attr('src'), baseUrl),
    quality: clean($el.find('.lk1-pita').text()) || null,
    year,
    rating: ratingMatch ? ratingMatch[1] : null,
    rank: clean($el.find('.lk1-no').text()) || null,
  };
}

/**
 * Parse listing pages: homepage sections, /terbaru/, /film/, /genre/*, /page/N/.
 * Works on both `article.lk1-sel` (grid cards) and `article.lk1-rank` (box office).
 */
export function parseListing(html, baseUrl) {
  const $ = cheerio.load(html);
  const items = [];
  const seen = new Set();

  $('article.lk1-sel, article.lk1-rank').each((_, el) => {
    const item = parseCard($, el, baseUrl);
    if (!item || seen.has(item.url)) return;
    seen.add(item.url);
    items.push(item);
  });

  const pageTitle = clean($('title').first().text()) || null;
  const pagination = $('.lk1-hal a.page-numbers, .lk1-hal a.next')
    .map((_, el) => ({
      label: clean($(el).text()) || null,
      url: absoluteUrl($(el).attr('href'), baseUrl),
    }))
    .get()
    .filter((p) => p.url && !seen.has(p.url));

  return { pageTitle, count: items.length, items, pagination };
}

/**
 * Parse a film detail page: title, metadata, poster, synopsis, facts, and the
 * player iframe URL (embed). Related films are included as `related`.
 */
export function parseFilm(html, pageUrl) {
  const $ = cheerio.load(html);

  const h1 = clean($('h1').first().text());
  const ogTitle = clean($('meta[property="og:title"]').attr('content'));
  const rawTitle = h1 || ogTitle;
  const title = clean(
    rawTitle
      .replace(/^Nonton\s+(Film\s+)?(Semi\s+)?/i, '')
      .replace(/\s*\((\d{4})\)\s*Sub\s+Indo.*$/i, ' ($1)')
      .replace(/\s+Sub\s+Indo.*$/i, ''),
  );

  const caps = $('.lk1-cap span')
    .map((_, el) => clean($(el).text()))
    .get()
    .filter(Boolean);

  const capRating = caps.find((t) => /★/.test(t)) || null;
  const rating = capRating ? (capRating.match(/(\d+(?:\.\d+)?)/) || [null])[0] : null;
  const duration = caps.find((t) => /menit|min\b/i.test(t)) || null;
  const quality = caps.find((t) => /^(HD|SD|CAM|WEB|BLU|4K)/i.test(t)) || null;
  const type = caps.find((t) => /^(Film|Series|TV|Movie|Drama)$/i.test(t)) || null;

  const facts = {};
  const factLinks = {};
  $('.lk1-fakta-b').each((_, el) => {
    const key = clean($(el).find('.lk1-fakta-k').text()).toLowerCase();
    if (!key) return;
    const links = $(el)
      .find('.lk1-fakta-v a')
      .map((_, a) => ({
        name: clean($(a).text()),
        url: absoluteUrl($(a).attr('href'), pageUrl),
      }))
      .get()
      .filter((l) => l.name);
    const value = clean($(el).find('.lk1-fakta-v').text());
    facts[key] = links.length ? links.map((l) => l.name).join(', ') : value;
    if (links.length) factLinks[key] = links;
  });

  let year = null;
  const yearMatch = rawTitle.match(/\((\d{4})\)/) || (facts.tahun || '').match(/\b(?:19|20)\d{2}\b/);
  if (yearMatch) year = yearMatch[1] || yearMatch[0];

  const synopsis =
    clean($('.lk1-cerita').first().text()) ||
    clean($('meta[name="description"]').attr('content')) ||
    null;

  const embed =
    absoluteUrl($('.lk1-layar iframe').first().attr('src'), pageUrl) ||
    absoluteUrl($('iframe').first().attr('src'), pageUrl) ||
    null;

  const related = [];
  const seen = new Set([pageUrl]);
  $('.lk1-petak article, .lk1-bawah article, article.lk1-sel, article.lk1-rank').each((_, el) => {
    const item = parseCard($, el, pageUrl);
    if (!item || seen.has(item.url) || item.url === pageUrl) return;
    seen.add(item.url);
    related.push(item);
  });

  return {
    url: pageUrl,
    slug: slugOf(pageUrl),
    title,
    h1: h1 || null,
    year,
    quality,
    rating,
    duration,
    type,
    poster: absoluteUrl($('meta[property="og:image"]').attr('content'), pageUrl) || null,
    embed,
    synopsis,
    facts,
    factLinks,
    related,
  };
}
