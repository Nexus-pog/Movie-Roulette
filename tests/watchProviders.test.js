import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateRegion,
  normalizeRegion,
  extractStartYear,
  buildCuratedWatchLinks,
  createWatchProviderService,
} from '../src/watchProviders.js';

const MOVIE_ITEM = {
  id: '001',
  title: 'Beyond the Infinite Two Minutes',
  year: '2020',
  type: 'movie',
  language: 'Japanese (English Subtitles)',
  subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies',
};

const TV_ITEM = {
  id: '111',
  title: 'Counterpart',
  year: '2017–2019',
  type: 'tv',
  language: 'English',
  subcategory: '6. Mystery & Sci-Fi Series',
};

const ANIME_SERIES_ITEM = {
  id: '443',
  title: 'Delicious in Dungeon (Dungeon Meshi)',
  year: '2024-present',
  type: 'anime_series',
  language: 'Japanese (English Subtitles / Dub)',
  subcategory: '22. Fantasy Anime',
};

const ANIME_MOVIE_ITEM = {
  id: '241',
  title: 'Night Is Short, Walk On Girl',
  year: '2017',
  type: 'anime_movie',
  language: 'Japanese (English Subtitles)',
  subcategory: '14. Anime Movies',
};

const OTHER_ITEM = {
  id: '271',
  title: 'Samsara',
  year: '2011',
  type: 'other',
  language: 'Non-Verbal',
  subcategory: '16. Documentaries',
};

describe('watchProviders region, year, and curated links', () => {
  it('validates and normalizes ISO region codes cleanly', () => {
    assert.equal(validateRegion('us'), 'US');
    assert.equal(validateRegion('  in  '), 'IN');
    assert.equal(validateRegion('GB'), 'GB');
    assert.equal(validateRegion('USA'), null);
    assert.equal(validateRegion('1A'), null);
    assert.equal(validateRegion(''), null);
    assert.equal(validateRegion(null), null);
    assert.equal(validateRegion(42), null);

    assert.equal(normalizeRegion('  ca '), 'CA');
    assert.equal(normalizeRegion('invalid', 'IN'), 'IN');
    assert.equal(normalizeRegion(undefined), 'US');
    assert.equal(normalizeRegion('bad', 'also-bad'), 'US');
  });

  it('extracts first 4-digit start year across range formats', () => {
    assert.equal(extractStartYear('2014–2017'), '2014');
    assert.equal(extractStartYear('2007–present'), '2007');
    assert.equal(extractStartYear('2024-present'), '2024');
    assert.equal(extractStartYear('2020'), '2020');
    assert.equal(extractStartYear('N/A'), '');
    assert.equal(extractStartYear(''), '');
    assert.equal(extractStartYear(null), '');
  });

  it('builds curated region-aware links for movie, tv, anime, and other types', () => {
    const movieLinksUs = buildCuratedWatchLinks(MOVIE_ITEM, 'US');
    assert.deepEqual(movieLinksUs, [
      {
        label: 'JustWatch',
        kind: 'aggregator',
        url: 'https://www.justwatch.com/us/search?q=Beyond%20the%20Infinite%20Two%20Minutes',
      },
      {
        label: 'IMDb',
        kind: 'catalog',
        url: 'https://www.imdb.com/find/?q=Beyond%20the%20Infinite%20Two%20Minutes%202020&s=tt',
      },
      {
        label: 'TMDB',
        kind: 'catalog',
        url: 'https://www.themoviedb.org/search/movie?query=Beyond%20the%20Infinite%20Two%20Minutes',
      },
      {
        label: 'Letterboxd',
        kind: 'catalog',
        url: 'https://letterboxd.com/search/Beyond%20the%20Infinite%20Two%20Minutes/',
      },
    ]);

    const tvLinksIn = buildCuratedWatchLinks(TV_ITEM, 'in');
    assert.deepEqual(tvLinksIn, [
      {
        label: 'JustWatch',
        kind: 'aggregator',
        url: 'https://www.justwatch.com/in/search?q=Counterpart',
      },
      {
        label: 'IMDb',
        kind: 'catalog',
        url: 'https://www.imdb.com/find/?q=Counterpart%202017&s=tt',
      },
      {
        label: 'TMDB',
        kind: 'catalog',
        url: 'https://www.themoviedb.org/search/tv?query=Counterpart',
      },
      {
        label: 'Watch Search',
        kind: 'search',
        url: 'https://www.google.com/search?q=where%20to%20watch%20Counterpart%202017',
      },
    ]);

    const animeSeriesLinks = buildCuratedWatchLinks(ANIME_SERIES_ITEM, 'US');
    assert.deepEqual(animeSeriesLinks, [
      {
        label: 'JustWatch',
        kind: 'aggregator',
        url: 'https://www.justwatch.com/us/search?q=Delicious%20in%20Dungeon%20(Dungeon%20Meshi)',
      },
      {
        label: 'IMDb',
        kind: 'catalog',
        url: 'https://www.imdb.com/find/?q=Delicious%20in%20Dungeon%20(Dungeon%20Meshi)%202024&s=tt',
      },
      {
        label: 'Crunchyroll',
        kind: 'streaming',
        url: 'https://www.crunchyroll.com/search?q=Delicious%20in%20Dungeon%20(Dungeon%20Meshi)',
      },
      {
        label: 'AniList',
        kind: 'catalog',
        url: 'https://anilist.co/search/anime?search=Delicious%20in%20Dungeon%20(Dungeon%20Meshi)',
      },
    ]);

    const animeMovieLinks = buildCuratedWatchLinks(ANIME_MOVIE_ITEM, 'IN');
    assert.deepEqual(animeMovieLinks, [
      {
        label: 'JustWatch',
        kind: 'aggregator',
        url: 'https://www.justwatch.com/in/search?q=Night%20Is%20Short%2C%20Walk%20On%20Girl',
      },
      {
        label: 'IMDb',
        kind: 'catalog',
        url: 'https://www.imdb.com/find/?q=Night%20Is%20Short%2C%20Walk%20On%20Girl%202017&s=tt',
      },
      {
        label: 'Crunchyroll',
        kind: 'streaming',
        url: 'https://www.crunchyroll.com/search?q=Night%20Is%20Short%2C%20Walk%20On%20Girl',
      },
      {
        label: 'AniList',
        kind: 'catalog',
        url: 'https://anilist.co/search/anime?search=Night%20Is%20Short%2C%20Walk%20On%20Girl',
      },
    ]);

    const otherLinks = buildCuratedWatchLinks({ ...OTHER_ITEM, year: 'N/A' }, 'US');
    assert.deepEqual(otherLinks, [
      {
        label: 'JustWatch',
        kind: 'aggregator',
        url: 'https://www.justwatch.com/us/search?q=Samsara',
      },
      {
        label: 'IMDb',
        kind: 'catalog',
        url: 'https://www.imdb.com/find/?q=Samsara&s=tt',
      },
      {
        label: 'TMDB',
        kind: 'catalog',
        url: 'https://www.themoviedb.org/search?query=Samsara',
      },
      {
        label: 'Watch Search',
        kind: 'search',
        url: 'https://www.google.com/search?q=where%20to%20watch%20Samsara',
      },
    ]);
  });
});

describe('createWatchProviderService', () => {
  it('skips network calls when apiKey is blank and returns links_only', async () => {
    let fetchCalls = 0;
    const service = createWatchProviderService({
      apiKey: '   ',
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('should not be called');
      },
    });

    const result = await service.resolveWhereToWatch(MOVIE_ITEM, 'in');
    assert.equal(fetchCalls, 0);
    assert.equal(result.id, '001');
    assert.equal(result.region, 'IN');
    assert.equal(result.mode, 'links_only');
    assert.equal(result.tmdb, null);
    assert.equal(result.links.length, 4);
    assert.equal(result.links[0].url, 'https://www.justwatch.com/in/search?q=Beyond%20the%20Infinite%20Two%20Minutes');
  });

  it('resolves TMDB providers, sorts and deduplicates groups, caches results, and never leaks apiKey', async () => {
    const requestedUrls = [];
    const secretKey = 'super-secret-tmdb-key-999';

    const service = createWatchProviderService({
      apiKey: secretKey,
      fetchImpl: async (url, init) => {
        requestedUrls.push({ url: String(url), init });
        const parsed = new URL(url);
        assert.equal(parsed.searchParams.get('api_key'), secretKey);
        assert.equal(init?.headers?.Accept, 'application/json');
        assert.ok(init?.signal instanceof AbortSignal);

        if (parsed.pathname === '/3/search/movie') {
          assert.equal(parsed.searchParams.get('query'), MOVIE_ITEM.title);
          assert.equal(parsed.searchParams.get('year'), '2020');
          return new Response(JSON.stringify({ results: [{ id: 736820 }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        if (parsed.pathname === '/3/movie/736820/watch/providers') {
          return new Response(
            JSON.stringify({
              id: 736820,
              results: {
                US: {
                  link: 'https://www.themoviedb.org/movie/736820/watch?locale=US',
                  flatrate: [
                    { provider_id: 387, provider_name: 'Peacock', display_priority: 15 },
                    { provider_id: 8, provider_name: 'Netflix', display_priority: 2 },
                    { provider_id: 8, provider_name: 'Netflix Duplicate', display_priority: 99 },
                  ],
                  free: [{ provider_id: 73, provider_name: 'Tubi TV', display_priority: 4 }],
                  ads: [{ provider_id: 300, provider_name: 'Pluto TV', display_priority: 8 }],
                  rent: [
                    { provider_id: 3, provider_name: 'Google Play Movies', display_priority: 20 },
                    { provider_id: 2, provider_name: 'Apple TV', display_priority: 1 },
                  ],
                  buy: [{ provider_id: 10, provider_name: 'Amazon Video' }],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (parsed.pathname === '/3/movie/736820') {
          assert.equal(parsed.searchParams.get('append_to_response'), 'videos');
          return new Response(
            JSON.stringify({
              id: 736820,
              poster_path: '/beyond2min.jpg',
              runtime: 70,
              videos: {
                results: [
                  { site: 'YouTube', type: 'Teaser', official: true, key: 'teasKey01' },
                  { site: 'YouTube', type: 'Trailer', official: true, key: 'trailKey99' },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        throw new Error(`Unexpected path: ${parsed.pathname}`);
      },
    });

    const first = await service.resolveWhereToWatch(MOVIE_ITEM, 'us');
    assert.equal(requestedUrls.length, 3);
    assert.equal(first.id, '001');
    assert.equal(first.region, 'US');
    assert.equal(first.mode, 'tmdb_plus_links');
    assert.equal(first.tmdb.justWatchUrl, 'https://www.themoviedb.org/movie/736820/watch?locale=US');
    assert.equal(first.tmdb.attribution, 'Streaming data by TMDB & JustWatch');
    assert.deepEqual(first.media, {
      posterUrl: 'https://image.tmdb.org/t/p/w342/beyond2min.jpg',
      runtimeMinutes: 70,
      trailerUrl: 'https://www.youtube.com/watch?v=trailKey99',
    });
    assert.deepEqual(first.tmdb.flatrate, [
      { id: 8, name: 'Netflix' },
      { id: 387, name: 'Peacock' },
    ]);
    assert.deepEqual(first.tmdb.free, [{ id: 73, name: 'Tubi TV' }]);
    assert.deepEqual(first.tmdb.ads, [{ id: 300, name: 'Pluto TV' }]);
    assert.deepEqual(first.tmdb.rent, [
      { id: 2, name: 'Apple TV' },
      { id: 3, name: 'Google Play Movies' },
    ]);
    assert.deepEqual(first.tmdb.buy, [{ id: 10, name: 'Amazon Video' }]);
    assert.equal(JSON.stringify(first).includes(secretKey), false);

    // Repeat call hits cache without triggering extra fetchImpl calls
    const second = await service.resolveWhereToWatch(MOVIE_ITEM, 'US');
    assert.equal(requestedUrls.length, 3);
    assert.deepEqual(second, first);
  });

  it('retries TV search without year when year-filtered search returns empty results', async () => {
    const searchCalls = [];
    const service = createWatchProviderService({
      apiKey: 'test-key',
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === '/3/search/tv') {
          const firstAirYear = parsed.searchParams.get('first_air_date_year');
          searchCalls.push({ query: parsed.searchParams.get('query'), firstAirYear });
          if (firstAirYear) {
            return new Response(JSON.stringify({ results: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ results: [{ id: 91234 }] }), { status: 200 });
        }
        if (parsed.pathname === '/3/tv/91234/watch/providers') {
          return new Response(
            JSON.stringify({
              id: 91234,
              results: {
                IN: {
                  link: 'https://www.themoviedb.org/tv/91234/watch?locale=IN',
                  flatrate: [],
                },
              },
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    const result = await service.resolveWhereToWatch(TV_ITEM, 'IN');
    assert.deepEqual(searchCalls, [
      { query: 'Counterpart', firstAirYear: '2017' },
      { query: 'Counterpart', firstAirYear: null },
    ]);
    assert.equal(result.mode, 'tmdb_plus_links');
    assert.equal(result.tmdb.justWatchUrl, 'https://www.themoviedb.org/tv/91234/watch?locale=IN');
    assert.equal(result.tmdb.attribution, 'Streaming data by TMDB & JustWatch');
    assert.deepEqual(result.tmdb.flatrate, []);
    assert.deepEqual(result.tmdb.free, []);
    assert.deepEqual(result.tmdb.ads, []);
    assert.deepEqual(result.tmdb.rent, []);
    assert.deepEqual(result.tmdb.buy, []);
  });

  it('handles other items via /3/search/multi picking first movie or tv hit', async () => {
    const requestedPaths = [];
    const service = createWatchProviderService({
      apiKey: 'test-key',
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        requestedPaths.push(parsed.pathname);
        if (parsed.pathname === '/3/search/multi') {
          return new Response(
            JSON.stringify({
              results: [
                { id: 1, media_type: 'person', name: 'Someone' },
                { id: 89708, media_type: 'movie', title: 'Samsara' },
              ],
            }),
            { status: 200 },
          );
        }
        if (parsed.pathname === '/3/movie/89708/watch/providers') {
          return new Response(
            JSON.stringify({
              id: 89708,
              results: {
                US: {
                  link: 'https://www.themoviedb.org/movie/89708/watch?locale=US',
                  rent: [{ provider_id: 2, provider_name: 'Apple TV', display_priority: 3 }],
                },
              },
            }),
            { status: 200 },
          );
        }
        if (parsed.pathname === '/3/movie/89708') {
          return new Response(
            JSON.stringify({ id: 89708, runtime: 102, poster_path: '/samsara.jpg', videos: { results: [] } }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected path: ${parsed.pathname}`);
      },
    });

    const result = await service.resolveWhereToWatch(OTHER_ITEM, 'US');
    assert.deepEqual(requestedPaths, ['/3/search/multi', '/3/movie/89708/watch/providers', '/3/movie/89708']);
    assert.equal(result.mode, 'tmdb_plus_links');
    assert.deepEqual(result.tmdb.rent, [{ id: 2, name: 'Apple TV' }]);
    assert.equal(result.media.runtimeMinutes, 102);
  });

  it('degrades gracefully on HTTP 500, network errors, and timeouts with short miss cache', async () => {
    let calls = 0;
    const secretKey = 'never-leak-me';
    const service = createWatchProviderService({
      apiKey: secretKey,
      missCacheTtlMs: 5000,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response('Internal Server Error', { status: 500 });
        }
        if (calls === 2) {
          const err = new Error(`request failed for api_key=${secretKey}`);
          err.name = 'TimeoutError';
          throw err;
        }
        return new Response('not valid json', { status: 200 });
      },
    });

    const res1 = await service.resolveWhereToWatch(MOVIE_ITEM, 'US');
    assert.equal(res1.mode, 'links_only');
    assert.equal(res1.tmdb, null);
    assert.equal(res1.links.length, 4);
    assert.equal(JSON.stringify(res1).includes(secretKey), false);

    // Cached miss for (001, US) avoids hitting network immediately
    const res1Cached = await service.resolveWhereToWatch(MOVIE_ITEM, 'US');
    assert.equal(calls, 1);
    assert.equal(res1Cached.mode, 'links_only');

    // Different item triggers network rejection/timeout path and still resolves cleanly
    const res2 = await service.resolveWhereToWatch(TV_ITEM, 'US');
    assert.equal(calls, 2);
    assert.equal(res2.mode, 'links_only');
    assert.equal(res2.tmdb, null);

    // Invalid JSON on third item also degrades cleanly
    const res3 = await service.resolveWhereToWatch(ANIME_SERIES_ITEM, 'US');
    assert.equal(calls, 3);
    assert.equal(res3.mode, 'links_only');
    assert.equal(res3.tmdb, null);
  });

  it('evicts oldest cache entries when maxCacheEntries is reached (LRU)', async () => {
    let calls = 0;
    const service = createWatchProviderService({
      apiKey: 'test-key',
      maxCacheEntries: 2,
      fetchImpl: async (url) => {
        calls += 1;
        const parsed = new URL(url);
        if (parsed.pathname.startsWith('/3/search/')) {
          return new Response(JSON.stringify({ results: [{ id: 500, media_type: 'movie' }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: 500, results: {} }), { status: 200 });
      },
    });

    await service.resolveWhereToWatch(MOVIE_ITEM, 'US'); // calls=3, cache: [001:US]
    await service.resolveWhereToWatch(TV_ITEM, 'US'); // calls=6, cache: [001:US, 111:US]
    await service.resolveWhereToWatch(MOVIE_ITEM, 'US'); // cache hit (refreshes 001:US -> [111:US, 001:US])
    assert.equal(calls, 6);

    await service.resolveWhereToWatch(ANIME_MOVIE_ITEM, 'US'); // evicts 111:US -> [001:US, 241:US]
    assert.equal(calls, 9);

    await service.resolveWhereToWatch(MOVIE_ITEM, 'US'); // still cached
    assert.equal(calls, 9);

    await service.resolveWhereToWatch(TV_ITEM, 'US'); // evicted, must re-fetch
    assert.equal(calls, 12);
  });

  it('keeps watch providers working cleanly with media:null if TMDB details/videos request fails', async () => {
    const service = createWatchProviderService({
      apiKey: 'test-key',
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === '/3/search/tv') {
          return new Response(JSON.stringify({ results: [{ id: 888 }] }), { status: 200 });
        }
        if (parsed.pathname === '/3/tv/888/watch/providers') {
          return new Response(
            JSON.stringify({
              id: 888,
              results: { US: { flatrate: [{ provider_id: 8, provider_name: 'Netflix', display_priority: 1 }] } },
            }),
            { status: 200 },
          );
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const res = await service.resolveWhereToWatch(TV_ITEM, 'US');
    assert.equal(res.mode, 'tmdb_plus_links');
    assert.deepEqual(res.tmdb.flatrate, [{ id: 8, name: 'Netflix' }]);
    assert.equal(res.media, null);
  });
});
