const REGION_RE = /^[A-Z]{2}$/;
const START_YEAR_RE = /(?<!\d)(\d{4})(?!\d)/;
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_ATTRIBUTION = 'Streaming data by TMDB & JustWatch';
const PROVIDER_GROUPS = ['flatrate', 'free', 'ads', 'rent', 'buy'];

const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MISS_CACHE_TTL_MS = 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 4500;
const DEFAULT_MAX_CACHE_ENTRIES = 1000;

/**
 * Validate and normalize an ISO 3166-1 alpha-2 region code.
 * @param {unknown} region
 * @returns {string | null}
 */
export function validateRegion(region) {
  if (typeof region !== 'string') return null;
  const normalized = region.trim().toUpperCase();
  return REGION_RE.test(normalized) ? normalized : null;
}

/**
 * Return a validated uppercase 2-letter region code, or the fallback.
 * @param {unknown} region
 * @param {string} [fallback='US']
 * @returns {string}
 */
export function normalizeRegion(region, fallback = 'US') {
  return validateRegion(region) ?? validateRegion(fallback) ?? 'US';
}

/**
 * Extract the first 4-digit year from a year or year-range string.
 * @param {unknown} yearStr
 * @returns {string}
 */
export function extractStartYear(yearStr) {
  if (typeof yearStr !== 'string' && typeof yearStr !== 'number') return '';
  const match = String(yearStr).match(START_YEAR_RE);
  return match ? match[1] : '';
}

/**
 * Build zero-key region-aware "Where to Watch" lookup links for a catalog item.
 * @param {{ title?: string, year?: string, type?: string }} item
 * @param {string} [region='US']
 * @returns {Array<{ label: string, kind: string, url: string }>}
 */
export function buildCuratedWatchLinks(item, region = 'US') {
  const resolvedRegion = normalizeRegion(region, 'US');
  const title = String(item?.title ?? '').trim();
  const startYear = extractStartYear(item?.year);
  const queryWithYear = startYear ? `${title} ${startYear}` : title;
  const encodedTitle = encodeURIComponent(title);

  const links = [
    {
      label: 'JustWatch',
      kind: 'aggregator',
      url: `https://www.justwatch.com/${resolvedRegion.toLowerCase()}/search?q=${encodedTitle}`,
    },
    {
      label: 'IMDb',
      kind: 'catalog',
      url: `https://www.imdb.com/find/?q=${encodeURIComponent(queryWithYear)}&s=tt`,
    },
  ];

  const type = item?.type;
  if (type === 'anime_series' || type === 'anime_movie') {
    links.push(
      {
        label: 'Crunchyroll',
        kind: 'streaming',
        url: `https://www.crunchyroll.com/search?q=${encodedTitle}`,
      },
      {
        label: 'AniList',
        kind: 'catalog',
        url: `https://anilist.co/search/anime?search=${encodedTitle}`,
      },
    );
  } else if (type === 'movie') {
    links.push(
      {
        label: 'TMDB',
        kind: 'catalog',
        url: `https://www.themoviedb.org/search/movie?query=${encodedTitle}`,
      },
      {
        label: 'Letterboxd',
        kind: 'catalog',
        url: `https://letterboxd.com/search/${encodedTitle}/`,
      },
    );
  } else {
    const tmdbPath = type === 'tv' ? '/tv' : '';
    const watchQuery = `where to watch ${queryWithYear}`;
    links.push(
      {
        label: 'TMDB',
        kind: 'catalog',
        url: `https://www.themoviedb.org/search${tmdbPath}?query=${encodedTitle}`,
      },
      {
        label: 'Watch Search',
        kind: 'search',
        url: `https://www.google.com/search?q=${encodeURIComponent(watchQuery)}`,
      },
    );
  }

  return links;
}

function normalizeProviderGroup(entries) {
  if (!Array.isArray(entries)) return [];

  const valid = entries.filter(
    (entry) => entry && entry.provider_id != null && typeof entry.provider_name === 'string' && entry.provider_name.trim() !== '',
  );

  valid.sort((a, b) => {
    const priorityA = Number.isFinite(a.display_priority) ? a.display_priority : Number.POSITIVE_INFINITY;
    const priorityB = Number.isFinite(b.display_priority) ? b.display_priority : Number.POSITIVE_INFINITY;
    return priorityA - priorityB;
  });

  const seenIds = new Set();
  const normalized = [];
  for (const entry of valid) {
    if (seenIds.has(entry.provider_id)) continue;
    seenIds.add(entry.provider_id);
    normalized.push({
      id: entry.provider_id,
      name: entry.provider_name.trim(),
    });
  }
  return normalized;
}

function cloneTmdbPayload(tmdb) {
  if (!tmdb) return null;
  return {
    justWatchUrl: tmdb.justWatchUrl,
    attribution: tmdb.attribution,
    flatrate: [...tmdb.flatrate],
    free: [...tmdb.free],
    ads: [...tmdb.ads],
    rent: [...tmdb.rent],
    buy: [...tmdb.buy],
  };
}

function cloneMediaPayload(media) {
  if (!media) return null;
  return {
    posterUrl: media.posterUrl || null,
    runtimeMinutes: Number.isInteger(media.runtimeMinutes) ? media.runtimeMinutes : null,
    trailerUrl: media.trailerUrl || null,
  };
}

function sanitizePosterUrl(posterPath) {
  if (typeof posterPath !== 'string') return null;
  const clean = posterPath.trim();
  if (!/^\/[A-Za-z0-9._-]+$/.test(clean)) return null;
  return `https://image.tmdb.org/t/p/w342${clean}`;
}

function extractRuntimeMinutes(details) {
  if (!details || typeof details !== 'object') return null;
  if (Number.isInteger(details.runtime) && details.runtime > 0) {
    return details.runtime;
  }
  if (Array.isArray(details.episode_run_time)) {
    const first = details.episode_run_time.find((n) => Number.isFinite(n) && n > 0);
    if (first !== undefined) return Math.round(first);
  }
  return null;
}

function pickYouTubeTrailerUrl(details) {
  const results = Array.isArray(details?.videos?.results) ? details.videos.results : [];
  const youtubeValid = results.filter(
    (v) =>
      v &&
      v.site === 'YouTube' &&
      typeof v.key === 'string' &&
      /^[A-Za-z0-9_-]{6,24}$/.test(v.key.trim()),
  );
  if (youtubeValid.length === 0) return null;
  const chosen =
    youtubeValid.find((v) => v.type === 'Trailer' && v.official === true) ||
    youtubeValid.find((v) => v.type === 'Trailer') ||
    youtubeValid.find((v) => v.type === 'Teaser');
  return chosen ? `https://www.youtube.com/watch?v=${chosen.key.trim()}` : null;
}

function normalizeMediaPayload(details, fallbackPosterPath = null) {
  const posterUrl = sanitizePosterUrl(details?.poster_path) || sanitizePosterUrl(fallbackPosterPath);
  const runtimeMinutes = extractRuntimeMinutes(details);
  const trailerUrl = pickYouTubeTrailerUrl(details);
  if (!posterUrl && runtimeMinutes === null && !trailerUrl) return null;
  return {
    posterUrl,
    runtimeMinutes,
    trailerUrl,
  };
}

function resolveSearchConfig(type) {
  if (type === 'movie' || type === 'anime_movie') {
    return { searchPath: '/search/movie', mediaType: 'movie', yearParam: 'year' };
  }
  if (type === 'tv' || type === 'anime_series') {
    return { searchPath: '/search/tv', mediaType: 'tv', yearParam: 'first_air_date_year' };
  }
  return { searchPath: '/search/multi', mediaType: null, yearParam: null };
}

function pickSearchHit(results, isMulti) {
  if (!Array.isArray(results) || results.length === 0) return null;
  if (isMulti) {
    return results.find((r) => r && (r.media_type === 'movie' || r.media_type === 'tv')) ?? null;
  }
  return results[0] ?? null;
}

/**
 * Create a bounded-cache TMDB + curated links watch provider resolver.
 * @param {object} [options]
 * @param {string} [options.apiKey='']
 * @param {typeof fetch} [options.fetchImpl=fetch]
 * @param {number} [options.cacheTtlMs=86400000]
 * @param {number} [options.missCacheTtlMs=3600000]
 * @param {number} [options.timeoutMs=4500]
 * @param {number} [options.maxCacheEntries=1000]
 */
export function createWatchProviderService({
  apiKey = '',
  fetchImpl = fetch,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  missCacheTtlMs = DEFAULT_MISS_CACHE_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES,
} = {}) {
  const cleanApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const cache = new Map();

  function getCached(key, nowMs) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowMs) {
      cache.delete(key);
      return null;
    }
    // Refresh insertion order for LRU eviction.
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }

  function setCached(key, entry) {
    if (maxCacheEntries <= 0) return;
    if (cache.has(key)) {
      cache.delete(key);
    }
    while (cache.size >= maxCacheEntries) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey);
    }
    cache.set(key, entry);
  }

  async function fetchTmdbJson(pathname, params = {}) {
    const url = new URL(`${TMDB_BASE_URL}${pathname}`);
    url.searchParams.set('api_key', cleanApiKey);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        url.searchParams.set(k, String(v));
      }
    }

    try {
      const res = await fetchImpl(url.toString(), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res || !res.ok) return null;
      const data = await res.json();
      return data && typeof data === 'object' ? data : null;
    } catch {
      return null;
    }
  }

  async function findTmdbMatch(item) {
    const title = String(item?.title ?? '').trim();
    if (!title) return null;

    const { searchPath, mediaType, yearParam } = resolveSearchConfig(item?.type);
    const isMulti = mediaType === null;
    const startYear = extractStartYear(item?.year);

    if (yearParam && startYear) {
      const filtered = await fetchTmdbJson(searchPath, {
        query: title,
        [yearParam]: startYear,
      });
      if (filtered === null) return null;

      const hit = pickSearchHit(filtered.results, isMulti);
      if (hit && hit.id != null) {
        return {
          id: hit.id,
          mediaType: hit.media_type || mediaType,
          posterPath: typeof hit.poster_path === 'string' ? hit.poster_path : null,
        };
      }
    }

    const unfiltered = await fetchTmdbJson(searchPath, { query: title });
    if (unfiltered === null) return null;

    const hit = pickSearchHit(unfiltered.results, isMulti);
    if (!hit || hit.id == null) return null;

    const resolvedMedia = hit.media_type === 'movie' || hit.media_type === 'tv' ? hit.media_type : mediaType;
    if (!resolvedMedia) return null;

    return {
      id: hit.id,
      mediaType: resolvedMedia,
      posterPath: typeof hit.poster_path === 'string' ? hit.poster_path : null,
    };
  }

  async function lookupTmdbProviders(item, resolvedRegion) {
    const match = await findTmdbMatch(item);
    if (!match) return { tmdb: null, media: null };

    const encodedId = encodeURIComponent(String(match.id));
    const [providerData, detailsData] = await Promise.all([
      fetchTmdbJson(`/${match.mediaType}/${encodedId}/watch/providers`),
      fetchTmdbJson(`/${match.mediaType}/${encodedId}`, { append_to_response: 'videos' }),
    ]);
    if (!providerData) return { tmdb: null, media: null };

    const regional = providerData.results?.[resolvedRegion] ?? {};
    let justWatchUrl = null;
    if (typeof regional.link === 'string' && regional.link.trim()) {
      try {
        const parsed = new URL(regional.link.trim());
        const host = parsed.hostname.toLowerCase();
        const allowedHost =
          host === 'justwatch.com' ||
          host.endsWith('.justwatch.com') ||
          host === 'themoviedb.org' ||
          host.endsWith('.themoviedb.org');
        if (parsed.protocol === 'https:' && allowedHost) {
          justWatchUrl = parsed.toString();
        }
      } catch {
        justWatchUrl = null;
      }
    }

    const tmdb = {
      justWatchUrl,
      attribution: TMDB_ATTRIBUTION,
    };
    for (const group of PROVIDER_GROUPS) {
      tmdb[group] = normalizeProviderGroup(regional[group]);
    }
    const media = normalizeMediaPayload(detailsData, match.posterPath);
    return { tmdb, media };
  }

  /**
   * Resolve region-aware watch links and optional cached TMDB watch providers & media details.
   * @param {{ id: string, title?: string, year?: string, type?: string }} item
   * @param {string} [region='US']
   * @returns {Promise<{ id: string, region: string, mode: 'links_only' | 'tmdb_plus_links', tmdb: object | null, media: object | null, links: Array<{ label: string, kind: string, url: string }> }>}
   */
  async function resolveWhereToWatch(item, region = 'US') {
    const resolvedRegion = normalizeRegion(region, 'US');
    const links = buildCuratedWatchLinks(item, resolvedRegion);

    if (!cleanApiKey) {
      return {
        id: item.id,
        region: resolvedRegion,
        mode: 'links_only',
        tmdb: null,
        media: null,
        links,
      };
    }

    const cacheKey = `${item.id}:${resolvedRegion}`;
    const now = Date.now();
    const cached = getCached(cacheKey, now);
    if (cached) {
      return {
        id: item.id,
        region: resolvedRegion,
        mode: cached.mode,
        tmdb: cloneTmdbPayload(cached.tmdb),
        media: cloneMediaPayload(cached.media),
        links,
      };
    }

    const { tmdb, media } = await lookupTmdbProviders(item, resolvedRegion);
    const mode = tmdb ? 'tmdb_plus_links' : 'links_only';
    const ttl = tmdb ? cacheTtlMs : missCacheTtlMs;

    setCached(cacheKey, {
      mode,
      tmdb: cloneTmdbPayload(tmdb),
      media: cloneMediaPayload(media),
      expiresAt: Date.now() + ttl,
    });

    return {
      id: item.id,
      region: resolvedRegion,
      mode,
      tmdb,
      media,
      links,
    };
  }

  return {
    resolveWhereToWatch,
  };
}
