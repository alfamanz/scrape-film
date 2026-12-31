# scrape-film (backend)

Backend Express untuk scraping film Sub Indo **tanpa browser**: `impit`
(TLS/header impersonation) + `cheerio` (parsing HTML) + `express` (API).
Tidak ada Chromium, Puppeteer, atau Playwright.

## Install & jalankan

```bash
npm install
npm start            # http://127.0.0.1:3000
npm run dev          # watch mode
```

## Struktur

- `src/server.js` — entry, listen `HOST:PORT`
- `src/backend.js` — `createApp()`: semua route Express + error handling
- `src/scraper.js` — sumber #1 layarkaca21 (`FilmScraper`)
- `src/cgvindo.js` — sumber #2 CGVINDO (`CgvindoScraper`)
- `src/bioskopkeren.js` — sumber #3 BioskopKeren (`BioskopkerenScraper`)
- `src/iqcom.js` — sumber #4 iQ.com / iQIYI internasional (`IqcomScraper`)
- `src/muvipro.js` — sumber #5 Dutamovie21 + #6 Indomax21 (`MuviproScraper`, `DutamovieScraper`, `IndomaxScraper`)
- `src/pusatfilm.js` — sumber #7 Pusatfilm21 (`PusatfilmScraper`)
- `src/http.js` — client impit (throttle, retry, deteksi Cloudflare)
- `src/parse.js` — parser cheerio layarkaca21

## Endpoint

### Umum
- `GET /` — info service + daftar endpoint
- `GET /health`

### layarkaca21
- `GET /api/layarkaca/list?path=/terbaru/&page=1`
- `GET /api/layarkaca/search?q=police&page=1`
- `GET /api/layarkaca/film?url=https://layarkaca21.pro/police-complaint/`
- `GET /api/layarkaca/film/:slug`
- Alias lama: `/api/list`, `/api/search`, `/api/film`, `/api/film/:slug`

### CGVINDO
- `GET /api/cgv/list?path=/&page=1`
- `GET /api/cgv/search?q=vanishing&page=1`
- `GET /api/cgv/film?url=...` atau `?slug=...`
- `GET /api/cgv/film/:slug` — wildcard, mendukung `/tv/<slug>`, `/eps/<slug>`, atau slug polos

Contoh:

```bash
curl "http://127.0.0.1:3000/api/layarkaca/list?path=/terbaru/&page=1"
curl "http://127.0.0.1:3000/api/layarkaca/film/police-complaint"
curl "http://127.0.0.1:3000/api/cgv/list?page=2"
curl "http://127.0.0.1:3000/api/cgv/film/tv/the-vanishing-beauty-2026"
curl "http://127.0.0.1:3000/api/cgv/film/eps/the-vanishing-beauty-season-1-episode-1"
```

## Bentuk response

- Listing: `{ ok, source, pageTitle, count, items, pagination }`
- Detail layarkaca21: `{ title, year, quality, rating, duration, type, poster, embed, synopsis, facts, factLinks, related }`
- Detail CGVINDO: `{ kind: 'movie'|'series'|'episode', title, year, quality, rating, season, episode, genres, country, releaseDate, lastAired, episodeCount, actors, director, views, poster, embed, synopsis, facts, factLinks, episodes }`

Catatan CGVINDO: movie post → `embed` langsung; series `/tv/` → player ada di
halaman episode `/eps/`, series page hanya berisi daftar `episodes`.

### BioskopKeren

`bioskopkeren.info` cuma landing page yang mengarah ke `https://bioskopkeren.top`
(WordPress tema kebioskop). Player tidak di-iframe di HTML: URL embed ada di
`#bk-pemutar[data-embed]` (putarin.biz / putarin.xyz), plus JSON-LD
`VideoObject.embedUrl`. Series tidak pakai prefix khusus; episode ada di
`/nonton/<slug>-s1e1/`.

- `GET /api/bioskopkeren/list?path=/film-terbaru/&page=1` (alias `/api/bk/list`)
- `GET /api/bioskopkeren/search?q=focker&page=1`
- `GET /api/bioskopkeren/film?url=...` atau `?slug=...`
- `GET /api/bioskopkeren/film/:slug` — wildcard, mendukung `/nonton/<slug>-s1e1`, `/purple-dahlia`, dll.

```bash
curl "http://127.0.0.1:3000/api/bioskopkeren/list?path=/film-terbaru/&page=2"
curl "http://127.0.0.1:3000/api/bioskopkeren/search?q=focker"
curl "http://127.0.0.1:3000/api/bioskopkeren/film/focker-in-law"
curl "http://127.0.0.1:3000/api/bioskopkeren/film/nonton/purple-dahlia-s1e1"
```

Path listing yang dikenal: `/`, `/film-terbaru/`, `/series/`, `/rating-tertinggi/`,
`/film-acak/`, `/genre/<slug>/`, `/tahun/<tahun>/`, `/abjad/<huruf>/`.

Output detail: `{ kind: 'movie'|'series'|'episode', title, year, quality, rating,
duration, season, episode, genres, director, actors, country, keywords, poster,
embed, synopsis, series, facts, episodes }`.

## Dutamovie21 & Indomax21 (muvipro)

Dua situs memakai CMS yang sama persis (WordPress tema muvipro, variasi
idmuvi): kartu `article.item-infinite`, facts `.content-moviedata .gmr-moviedata`,
player `iframe` di `.gmr-pagi-player`, daftar episode `.gmr-listseries a`,
link download di `#download a`. Player utama keduanya `player.abyssplayer.com`.

Satu adapter (`src/muvipro.js`) dengan `baseUrl` berbeda:

- `GET /api/dutamovie/list?path=/&page=1` (alias `/api/dm/list`)
- `GET /api/dutamovie/search?q=tantara&page=1` (alias `/api/dm/search`)
- `GET /api/dutamovie/film?url=...` / `?slug=...` (alias `/api/dm/film`)
- `GET /api/dutamovie/film/:slug` — wildcard: `<slug>`, `tv/<slug>`, `eps/<slug>`
- `GET /api/indomax/*` — sama, alias `/api/im/*`

```bash
curl "http://127.0.0.1:3000/api/dutamovie/list?path=/&page=1"
curl "http://127.0.0.1:3000/api/dutamovie/search?q=tantara"
curl "http://127.0.0.1:3000/api/dutamovie/film/the-hunger-games-sunrise-on-the-reaping-2026"
curl "http://127.0.0.1:3000/api/dutamovie/film/tv/tantara-2026"
curl "http://127.0.0.1:3000/api/dutamovie/film/eps/tantara-season-1-episode-1"
curl "http://127.0.0.1:3000/api/indomax/list?path=/category/serial-tv/&page=1"
curl "http://127.0.0.1:3000/api/indomax/search?q=tantara&page=2"
```

Path listing Dutamovie: `/`, `/page/N/`, `/movie/`, `/serial-tv/` (category lain
seperti `/action/`, `/year/2026/`, `/quality/hd/`, `/country/united-states/`).
Indomax: `/`, `/category/movie/`, `/category/serial-tv/`, `/category/anime/`,
`/category/donghua/`, plus kategori adult (`/category/jav/`, `/category/semi-barat/`,
`/category/bokep-indo/`, `/category/hentai/`, `/category/vivamax/`,
`/category/kelas-bintang/`).

Output detail: `{ kind: 'movie'|'series'|'episode', title, rawTitle, year, quality,
rating, ageRating, season, episode, episodeName, genres, country, releaseDate,
lastAired, episodeCount, network, duration, tagline, language, budget, revenue,
actors, director, views, author, publishedAt, updatedAt, poster, embed, trailer,
seriesUrl, synopsis, facts, factLinks, episodes, downloads }`.

Catatan:
- `embed` hanya iframe player (bukan trailer). Halaman `/tv/<slug>/` cuma memuat
  iframe YouTube trailer → `embed: null`, trailer masuk ke `trailer`.
- `episodes[]` di halaman episode berisi episode lain (current episode dilewati);
  daftar lengkap ada di halaman `/tv/<slug>/`.
- `downloads[]` = link `#download a` (gofile, voe.sx, buzzheavier, dll).
- `rating` = skor schema (`[itemprop=ratingValue]`), `ageRating` = `Rating:` di facts
  (PG-13, dsb). `rating` di kartu listing selalu `0.0` dari situsnya.
- Halaman `/tv/` dan `/eps/` punya breadcrumb series; `seriesUrl` diisi dari link
  "Lihat Semua Episode".

## Pusatfilm21 (Next.js App Router)

Situs Next.js dengan embed `kotakajaib.me`. Metadata di JSON-LD (`Movie`,
`TVSeries`, `TVEpisode`), sedangkan player dan daftar season/episode ada di
payload RSC (`self.__next_f.push`) yang di-parse per baris `id:json`.

- `GET /api/pusatfilm/list?path=/movie&page=1` — juga `/series`, `/genre/drama`
- `GET /api/pusatfilm/search?q=ayah` — maks 40 hasil, tanpa paging
- `GET /api/pusatfilm/film?url=...` / `?slug=...`
- `GET /api/pusatfilm/film/:slug` — wildcard: `<slug>`, `movie/<slug>`,
  `series/<slug>`, `series/<slug>/season/1/episode/1`
- Alias: `/api/pf/*`

```bash
curl "http://127.0.0.1:3000/api/pusatfilm/list?path=/movie"
curl "http://127.0.0.1:3000/api/pusatfilm/list?path=/movie&page=2"
curl "http://127.0.0.1:3000/api/pusatfilm/search?q=ayah"
curl "http://127.0.0.1:3000/api/pusatfilm/film/ayah-aku-mau-cerita-2026"
curl "http://127.0.0.1:3000/api/pusatfilm/film/harry-potter-2026"
curl "http://127.0.0.1:3000/api/pusatfilm/film/series/harry-potter-2026/season/1/episode/1"
```

Output listing: `{ source, pageTitle, count, items[], pagination[], next, path, page, paging }`;
kartu berisi `{ title, rawTitle, url, slug, kind: 'movie'|'series', poster, alt, year,
rating, quality, type, season, status }`.

Output detail movie: `{ kind: 'movie', title, rawTitle, year, quality, rating, imdb,
siteRating, ageRating, durationMinutes, duration, genres, director, actors, cast,
releaseDate, synopsis, poster, backdrop, embed, trailer, titleId, watch,
downloadUrl, downloadApi, facts }`.

Output detail series: `{ kind: 'series', title, status, numberOfSeasons, rating, imdb,
siteRating, ageRating, genres, actors, releaseDate, synopsis, poster, backdrop,
embed: null, trailer, titleId, seriesUrl, seriesSlug, initialSeason, seasons[],
episodes[] }` — tiap episode punya `{ id, season, number, name, overview, airDate,
still, runtime, voteAverage, embedUrl, downloadUrl, url }`.

Output detail episode: `{ kind: 'episode', title, episodeName, season, episode,
seasonName, rating, voteAverage, duration, embed, titleId, watch, seriesUrl,
episodeId, downloadUrl, downloadApi, releaseDate, poster, backdrop, episodes[] }`
— `episodes[]` diberi flag `current`.

Catatan:
- Paging pakai `/path/page/N` (query `?page=` diabaikan situs). Search tidak punya paging.
- Kartu placeholder "Disembunyikan filter konten / Ketuk untuk lihat" dilewati.
- `embed` = player `kotakajaib.me/embed/<id>`; `downloadUrl` diturunkan dari
  `/embed/<id>` → `/file/<id>`; `downloadApi` dari `a[href*="/api/download"]`.
- Trailer YouTube dari JSON-LD masuk `trailer`, bukan `embed`.
- Halaman series tidak punya player (`embed: null`); player ada di halaman episode.
- `rating` = skor IMDb (dari JSON-LD/tautan IMDb); `siteRating` = aggregateRating situs.

## Env

| Var | Default | Keterangan |
| --- | --- | --- |
| `FILM_BASE_URL` | `https://layarkaca21.pro` | base URL layarkaca21 |
| `CGV_BASE_URL` | `http://178.62.62.73` | base URL CGVINDO |
| `BK_BASE_URL` | `https://bioskopkeren.top` | base URL BioskopKeren |
| `IQ_BASE_URL` | `https://www.iq.com` | base URL iQ.com |
| `IQ_RES_ID` | `19518380412` | resource feed default untuk `/api/iq/list` |
| `DUTAMOVIE_BASE_URL` | `https://dutamovie21.stream` | base URL Dutamovie21 |
| `INDOMAX_BASE_URL` | `https://akses19.indomax21.xyz` | base URL Indomax21 |
| `PUSATFILM_BASE_URL` | `https://new3.pusatfilm21info.com` | base URL Pusatfilm21 |
| `SCRAPE_BROWSER` | `chrome` | profil impersonation impit |
| `PORT` | `3000` | port API |
| `HOST` | `127.0.0.1` | bind address |

### iQ.com (iQIYI internasional)

SSR Next.js: data halaman ada di `<script id="__NEXT_DATA__">` → `props.initialState`
(`album.*` / `play.*`). Listing, pencarian, tab, dan daftar episode diambil dari
API PCW (tanpa auth):

- `https://pcw-api.iq.com/api/tabinfo` — tab + resource id
- `https://pcw-api.iq.com/api/res` — feed per `resId`, paging `pos`/`size`
- `https://pcw-api.iq.com/api/search2` — search, `pn`/`ps` (butuh `langCode`, `modeCode`, `platformId=3`)
- `https://pcw-api.iq.com/api/v2/episodeListSource/<albumId>` — semua episode (termasuk yang di luar cache halaman)

Stream-nya DRM (`m3u8Url`/`mpdUrl` kosong, `drmType: 1`); player yang dipakai
adalah `https://em.iq.com/player.html?id=<qipuIdStr>`.

- `GET /api/iq/tabs` — daftar tab (`For You`, `Trending`, `Drama`, `Movie`, `Anime`, `Variety Show`) + resource id
- `GET /api/iq/list?tab=Movie&page=1&size=30` atau `?resId=19518895112&page=1`
- `GET /api/iq/search?q=love&page=1`
- `GET /api/iq/film?url=...` atau `?slug=...`
- `GET /api/iq/film/:slug` — wildcard, mendukung `/play/<slug>`, `/album/<slug>`, URL penuh, atau slug polos
- Alias: `/api/iqcom/*`

```bash
curl "http://127.0.0.1:3000/api/iq/tabs"
curl "http://127.0.0.1:3000/api/iq/list?tab=Movie&page=1&size=10"
curl "http://127.0.0.1:3000/api/iq/search?q=love&page=2"
curl "http://127.0.0.1:3000/api/iq/film/pursuit-of-jade-2026-19vub7xxrwd"
curl "http://127.0.0.1:3000/api/iq/film/play/love-2012-1dl1x2wdihk"
```

Output detail: `{ pageType: 'album'|'play', kind: 'movie'|'series'|'episode',
title, videoTitle, year, score, totalVotes, ageRating, albumId, qipuIdStr,
order, totalEpisodes, durationMinutes, poster, embed, playUrl, synopsis,
genres, director, actors, series, episodes, extras }`. `rating` di iq.com adalah
rating umur (`G`, `13+`, `18+`) — skor ada di `score`. Episode normal
`episodeType 0`, trailer `1`, extras `6`.

Halaman yang masih diproteksi Cloudflare challenge menghasilkan `403` dengan
`error: "CloudflareBlockedError"` (stack ini memang tanpa browser).
