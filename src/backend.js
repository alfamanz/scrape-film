import express from 'express';
import { FilmScraper } from './scraper.js';
import { CgvindoScraper } from './cgvindo.js';
import { BioskopkerenScraper } from './bioskopkeren.js';
import { IqcomScraper } from './iqcom.js';
import { DutamovieScraper, IndomaxScraper } from './muvipro.js';
import { PusatfilmScraper } from './pusatfilm.js';

class BadRequest extends Error {
  constructor(message) {
    super(message);
    this.name = 'BadRequest';
    this.status = 400;
  }
}

function errorPayload(err) {
  const status = Number.isInteger(err.status) ? Math.min(Math.max(err.status, 400), 599) : 502;
  return {
    status,
    body: {
      ok: false,
      error: err.name || 'Error',
      message: err.message,
      ...(err.status ? { upstreamStatus: err.status } : {}),
    },
  };
}

const wrap = (handler) => async (req, res) => {
  try {
    const data = await handler(req);
    res.json({ ok: true, ...data });
  } catch (err) {
    const { status, body } = errorPayload(err);
    res.status(status).json(body);
  }
};

/**
 * Build the scrape-film Express app.
 * Sources: layarkaca21 (FilmScraper) and cgvindo (CgvindoScraper).
 */
export function createApp({
  layarkaca = new FilmScraper(),
  cgvindo = new CgvindoScraper(),
  bioskopkeren = new BioskopkerenScraper(),
  iqcom = new IqcomScraper(),
  dutamovie = new DutamovieScraper(),
  indomax = new IndomaxScraper(),
  pusatfilm = new PusatfilmScraper(),
} = {}) {
  const app = express();
  app.disable('x-powered-by');

  // ---- handlers shared by canonical + legacy paths ----
  const lkList = wrap((req) =>
    layarkaca.listPage(String(req.query.path || '/terbaru/'), Number(req.query.page || 1)),
  );

  const lkSearch = wrap((req) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw new BadRequest('Missing query parameter: q');
    return layarkaca.search(q, { page: Number(req.query.page || 1) });
  });

  const lkFilm = wrap((req) => {
    const target = String(req.query.url || req.query.slug || '').trim();
    if (!target) throw new BadRequest('Missing query parameter: url or slug');
    return layarkaca.film(target);
  });

  const lkFilmBySlug = wrap((req) => layarkaca.filmBySlug(req.params.slug));

  const cgvList = wrap((req) =>
    cgvindo.listPage(String(req.query.path || '/'), Number(req.query.page || 1)),
  );

  const cgvSearch = wrap((req) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw new BadRequest('Missing query parameter: q');
    return cgvindo.search(q, { page: Number(req.query.page || 1) });
  });

  const cgvFilm = wrap((req) => {
    const target = String(req.query.url || req.query.slug || '').trim();
    if (!target) throw new BadRequest('Missing query parameter: url or slug');
    return cgvindo.detail(target);
  });

  // Wildcard: supports /eps/<slug>, /tv/<slug>, and plain <slug>.
  const cgvFilmByPath = wrap((req) => {
    const slug = Array.isArray(req.params.splat) ? req.params.splat.join('/') : req.params.splat;
    return cgvindo.detail(slug);
  });

  const bkList = wrap((req) =>
    bioskopkeren.listPage(String(req.query.path || '/'), Number(req.query.page || 1)),
  );

  const bkSearch = wrap((req) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw new BadRequest('Missing query parameter: q');
    return bioskopkeren.search(q, { page: Number(req.query.page || 1) });
  });

  const bkFilm = wrap((req) => {
    const target = String(req.query.url || req.query.slug || '').trim();
    if (!target) throw new BadRequest('Missing query parameter: url or slug');
    return bioskopkeren.detail(target);
  });

  const bkFilmByPath = wrap((req) => {
    const slug = Array.isArray(req.params.splat) ? req.params.splat.join('/') : req.params.splat;
    return bioskopkeren.detail(slug);
  });

  const iqTabs = wrap(() => iqcom.tabs());

  const iqList = wrap((req) =>
    iqcom.listPage({
      resId: req.query.resId ? String(req.query.resId) : undefined,
      tab: req.query.tab ? String(req.query.tab) : undefined,
      page: Number(req.query.page || 1),
      size: Number(req.query.size || 30),
    }),
  );

  const iqSearch = wrap((req) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw new BadRequest('Missing query parameter: q');
    return iqcom.search(q, { page: Number(req.query.page || 1), size: Number(req.query.size || 30) });
  });

  const iqFilm = wrap((req) => {
    const target = String(req.query.url || req.query.slug || '').trim();
    if (!target) throw new BadRequest('Missing query parameter: url or slug');
    return iqcom.detail(target);
  });

  const iqFilmByPath = wrap((req) => {
    const slug = Array.isArray(req.params.splat) ? req.params.splat.join('/') : req.params.splat;
    if (!slug) throw new BadRequest('Missing parameter: slug');
    return iqcom.detail(slug);
  });

  // Shared handlers for the two muvipro sites (Dutamovie21, Indomax21).
  const muviproHandlers = (scraper) => ({
    list: wrap((req) => scraper.listPage(String(req.query.path || '/'), Number(req.query.page || 1))),
    search: wrap((req) => {
      const q = String(req.query.q || '').trim();
      if (!q) throw new BadRequest('Missing query parameter: q');
      return scraper.search(q, { page: Number(req.query.page || 1) });
    }),
    film: wrap((req) => {
      const target = String(req.query.url || req.query.slug || '').trim();
      if (!target) throw new BadRequest('Missing query parameter: url or slug');
      return scraper.detail(target);
    }),
    filmByPath: wrap((req) => {
      const slug = Array.isArray(req.params.splat) ? req.params.splat.join('/') : req.params.splat;
      if (!slug) throw new BadRequest('Missing parameter: slug');
      return scraper.detail(slug);
    }),
  });

  const duta = muviproHandlers(dutamovie);
  const indo = muviproHandlers(indomax);

  // pusatfilm21 (Next.js App Router, JSON-LD + RSC flight)
  const pfList = wrap((req) =>
    pusatfilm.listPage(String(req.query.path || '/movie'), Number(req.query.page || 1)),
  );

  const pfSearch = wrap((req) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw new BadRequest('Missing query parameter: q');
    return pusatfilm.search(q, { page: Number(req.query.page || 1) });
  });

  const pfFilm = wrap((req) => {
    const target = String(req.query.url || req.query.slug || '').trim();
    if (!target) throw new BadRequest('Missing query parameter: url or slug');
    return pusatfilm.detail(target);
  });

  const pfFilmByPath = wrap((req) => {
    const slug = Array.isArray(req.params.splat) ? req.params.splat.join('/') : req.params.splat;
    if (!slug) throw new BadRequest('Missing parameter: slug');
    return pusatfilm.detail(slug);
  });

  app.get('/', (_req, res) => {
    res.json({
      ok: true,
      service: 'scrape-film',
      sources: {
        layarkaca21: {
          baseUrl: layarkaca.baseUrl,
          list: '/api/layarkaca/list?path=/terbaru/&page=1',
          search: '/api/layarkaca/search?q=police&page=1',
          film: '/api/layarkaca/film?url=|<slug>  atau  /api/layarkaca/film/<slug>',
        },
        cgvindo: {
          baseUrl: cgvindo.baseUrl,
          list: '/api/cgv/list?path=/&page=1',
          search: '/api/cgv/search?q=vanishing&page=1',
          film: '/api/cgv/film?url=|<slug>  atau  /api/cgv/film/<slug|path>',
        },
        bioskopkeren: {
          baseUrl: bioskopkeren.baseUrl,
          list: '/api/bioskopkeren/list?path=/film-terbaru/&page=1',
          search: '/api/bioskopkeren/search?q=focker&page=1',
          film: '/api/bioskopkeren/film?url=|<slug>  atau  /api/bioskopkeren/film/<slug|path>',
        },
        iqcom: {
          baseUrl: iqcom.baseUrl,
          tabs: '/api/iq/tabs',
          list: '/api/iq/list?tab=Movie&page=1  atau  /api/iq/list?resId=19518895112&page=1',
          search: '/api/iq/search?q=love&page=1',
          film: '/api/iq/film?url=|<slug>  atau  /api/iq/film/<slug|play|album>',
        },
        dutamovie21: {
          baseUrl: dutamovie.baseUrl,
          list: '/api/dutamovie/list?path=/&page=1',
          search: '/api/dutamovie/search?q=tantara&page=1',
          film: '/api/dutamovie/film?url=|<slug>  atau  /api/dutamovie/film/<slug|tv/...|eps/...>',
        },
        indomax21: {
          baseUrl: indomax.baseUrl,
          list: '/api/indomax/list?path=/category/movie/&page=1',
          search: '/api/indomax/search?q=tantara&page=1',
          film: '/api/indomax/film?url=|<slug>  atau  /api/indomax/film/<slug|tv/...|eps/...>',
        },
        pusatfilm21: {
          baseUrl: pusatfilm.baseUrl,
          list: '/api/pusatfilm/list?path=/movie&page=1  (juga /series, /genre/drama)',
          search: '/api/pusatfilm/search?q=ayah',
          film: '/api/pusatfilm/film?url=|<slug>  atau  /api/pusatfilm/film/<slug|movie/...|series/.../season/1/episode/1>',
        },
      },
    });
  });

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'scrape-film',
      sources: {
        layarkaca21: layarkaca.baseUrl,
        cgvindo: cgvindo.baseUrl,
        bioskopkeren: bioskopkeren.baseUrl,
        iqcom: iqcom.baseUrl,
        dutamovie21: dutamovie.baseUrl,
        indomax21: indomax.baseUrl,
        pusatfilm21: pusatfilm.baseUrl,
      },
      time: new Date().toISOString(),
    });
  });

  // ---------------- layarkaca21 ----------------
  app.get(['/api/layarkaca/list', '/api/list'], lkList);
  app.get(['/api/layarkaca/search', '/api/search'], lkSearch);
  app.get(['/api/layarkaca/film', '/api/film'], lkFilm);
  app.get(['/api/layarkaca/film/:slug', '/api/film/:slug'], lkFilmBySlug);

  // ---------------- cgvindo ----------------
  app.get('/api/cgv/list', cgvList);
  app.get('/api/cgv/search', cgvSearch);
  app.get('/api/cgv/film', cgvFilm);
  app.get('/api/cgv/film/*splat', cgvFilmByPath);

  // ---------------- bioskopkeren ----------------
  app.get(['/api/bioskopkeren/list', '/api/bk/list'], bkList);
  app.get(['/api/bioskopkeren/search', '/api/bk/search'], bkSearch);
  app.get(['/api/bioskopkeren/film', '/api/bk/film'], bkFilm);
  app.get(['/api/bioskopkeren/film/*splat', '/api/bk/film/*splat'], bkFilmByPath);

  // ---------------- iq.com ----------------
  app.get(['/api/iq/tabs', '/api/iqcom/tabs'], iqTabs);
  app.get(['/api/iq/list', '/api/iqcom/list'], iqList);
  app.get(['/api/iq/search', '/api/iqcom/search'], iqSearch);
  app.get(['/api/iq/film', '/api/iqcom/film'], iqFilm);
  app.get(['/api/iq/film/*splat', '/api/iqcom/film/*splat'], iqFilmByPath);

  // ---------------- dutamovie21 ----------------
  app.get(['/api/dutamovie/list', '/api/dm/list'], duta.list);
  app.get(['/api/dutamovie/search', '/api/dm/search'], duta.search);
  app.get(['/api/dutamovie/film', '/api/dm/film'], duta.film);
  app.get(['/api/dutamovie/film/*splat', '/api/dm/film/*splat'], duta.filmByPath);

  // ---------------- indomax21 ----------------
  app.get(['/api/indomax/list', '/api/im/list'], indo.list);
  app.get(['/api/indomax/search', '/api/im/search'], indo.search);
  app.get(['/api/indomax/film', '/api/im/film'], indo.film);
  app.get(['/api/indomax/film/*splat', '/api/im/film/*splat'], indo.filmByPath);

  // ---------------- pusatfilm21 ----------------
  app.get(['/api/pusatfilm/list', '/api/pf/list'], pfList);
  app.get(['/api/pusatfilm/search', '/api/pf/search'], pfSearch);
  app.get(['/api/pusatfilm/film', '/api/pf/film'], pfFilm);
  app.get(['/api/pusatfilm/film/*splat', '/api/pf/film/*splat'], pfFilmByPath);

  app.use((_req, res) => {
    res.status(404).json({ ok: false, error: 'NotFound', message: 'Endpoint not found' });
  });

  app.use((err, _req, res, _next) => {
    const { status, body } = errorPayload(err);
    res.status(status).json(body);
  });

  return app;
}

export default createApp;
