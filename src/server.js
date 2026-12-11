import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseRecommendations } from './parser.js';
import {
  reconcileExpired,
  addSelection,
  restoreItem,
  archiveNow,
  rateArchivedItem,
} from './state.js';
import { createStorageAdapter } from './storage.js';
import { createSessionManager } from './sessions.js';
import {
  validateRegion,
  normalizeRegion,
  extractStartYear,
  createWatchProviderService,
} from './watchProviders.js';
import {
  clampBatchQuota,
  checkRecommendationDuplicate,
  addPendingRecommendation,
  applyBatchSync,
  reconcileRecommendations,
  removeRecommendation,
  voteRecommendation,
  buildEffectiveCatalog,
  buildRecommendationsMeta,
  sanitizeRecommendationForClient,
  sanitizeRecommendationsStateForClient,
  VALID_TYPES,
} from './recommendations.js';
import { createGeminiAutofillService } from './geminiAutofill.js';
import { createGeminiMoodService } from './geminiMood.js';
import { createDistributedRateLimiter } from './rateLimiter.js';
import { createSupabaseClient } from './supabaseClient.js';
import {
  COOKIE_NAME as SB_COOKIE_NAME,
  createSupabaseAuthManager,
} from './supabaseAuth.js';
import { createRoomManager, normalizeRoomCode, sanitizeRoomFilters } from './rooms.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const MAX_BODY_BYTES = 64 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_ID_ARRAY_LEN = 1000;
const MAX_JSON_DEPTH = 24;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const VALID_DECADES = new Set(['all', 'pre90s', '90s', '00s', '10s', '20s']);
const VALID_LANGUAGES = new Set(['all', 'english', 'subtitled']);

function matchesDecadeFilter(yearStr, decade) {
  if (!decade || decade === 'all') return true;
  const startYear = extractStartYear(yearStr);
  if (!startYear) return false;
  const year = Number.parseInt(startYear, 10);
  if (!Number.isInteger(year)) return false;
  if (decade === 'pre90s') return year < 1990;
  if (decade === '90s') return year >= 1990 && year <= 1999;
  if (decade === '00s') return year >= 2000 && year <= 2009;
  if (decade === '10s') return year >= 2010 && year <= 2019;
  if (decade === '20s') return year >= 2020;
  return false;
}

function matchesLanguageFilter(languageStr, language) {
  if (!language || language === 'all') return true;
  const raw = String(languageStr || '');
  const isPureEnglish = !/subtitles/i.test(raw) && /english/i.test(raw);
  return language === 'english' ? isPureEnglish : !isPureEnglish;
}

/**
 * Filter catalog entries by type, tier, subcategory, decade, language, and search query.
 * @param {Array<object>} items
 * @param {object} [filters]
 */
export function filterCatalog(items, filters = {}) {
  const types = Array.isArray(filters.types) ? filters.types : null;
  const tiers = Array.isArray(filters.tiers) ? filters.tiers : null;
  const type = filters.type || 'all';
  const tier = filters.tier || 'all';
  const subcategory = filters.subcategory || 'all';
  const decade = filters.decade || 'all';
  const language = filters.language || 'all';
  const query = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : '';

  return items.filter((item) => {
    if (types !== null) {
      if (!types.includes(item.type)) return false;
    } else if (type !== 'all') {
      if (type === 'anime') {
        if (item.type !== 'anime_series' && item.type !== 'anime_movie') return false;
      } else if (item.type !== type) {
        return false;
      }
    }

    if (tiers !== null) {
      if (!tiers.includes(item.tier)) return false;
    } else if (tier !== 'all' && item.tier !== tier) {
      return false;
    }

    if (subcategory !== 'all' && item.subcategory !== subcategory) return false;
    if (!matchesDecadeFilter(item.year, decade)) return false;
    if (!matchesLanguageFilter(item.language, language)) return false;
    if (query) {
      const haystack = `${item.title} ${item.year} ${item.language} ${item.synopsis} ${item.subcategory} ${item.recommendedBy || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Permitted-Cross-Domain-Policies': 'none',
};

const HSTS_HEADER = 'max-age=63072000; includeSubDomains';

const STATIC_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://image.tmdb.org; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

/**
 * Build the response Content-Security-Policy header, dynamically appending the configured
 * Supabase HTTP and WebSocket origins to connect-src without weakening any other directives.
 * @param {{ supabaseUrl?: string }} [options]
 * @returns {string}
 */
export function buildContentSecurityPolicy({ supabaseUrl = '' } = {}) {
  const cleanUrl = typeof supabaseUrl === 'string' ? supabaseUrl.trim() : '';
  if (!cleanUrl) {
    return STATIC_CSP;
  }
  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return STATIC_CSP;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return STATIC_CSP;
  }
  const origin = parsed.origin;
  const wsOrigin = origin.replace(/^http(s?):/i, 'ws$1:');
  return STATIC_CSP.replace(
    "connect-src 'self';",
    `connect-src 'self' ${origin} ${wsOrigin};`,
  );
}

function buildSetCookieHeaderMap(...cookieHeaders) {
  const valid = cookieHeaders
    .flat(Infinity)
    .filter((val) => typeof val === 'string' && val.length > 0);
  if (valid.length === 0) return {};
  return { 'Set-Cookie': valid.length === 1 ? valid[0] : valid };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  const secureReq = res?.req || res?.__crReq;
  const hsts = secureReq && isSecureRequest(secureReq) ? { 'Strict-Transport-Security': HSTS_HEADER } : {};
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    ...SECURITY_HEADERS,
    ...hsts,
    ...extraHeaders,
  });
  res.end(body);
}

function shouldTrustProxy() {
  return Boolean(
    process.env.TRUST_PROXY === 'true' ||
      process.env.VERCEL ||
      process.env.VERCEL_ENV ||
      process.env.RENDER,
  );
}

function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  if (!shouldTrustProxy()) return false;
  const proto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function isVercelRuntime() {
  return Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
}

/**
 * Resolve the best available client IP address, trusting Vercel edge headers ahead of
 * caller-supplied X-Forwarded-For values when running on Vercel.
 * @param {object} req
 * @returns {string}
 */
export function getClientIp(req) {
  const headers = req?.headers || {};
  if (isVercelRuntime()) {
    const vercelXff = headers['x-vercel-forwarded-for'];
    if (typeof vercelXff === 'string' && vercelXff.trim().length > 0) {
      const first = vercelXff.split(',').map((s) => s.trim()).find(Boolean);
      if (first) return first;
    }
    const realIp = headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim().length > 0) {
      return realIp.trim();
    }
  }
  if (shouldTrustProxy()) {
    const xff = headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim().length > 0) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) {
        return parts[parts.length - 1];
      }
    }
    const realIp = headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim().length > 0) {
      return realIp.trim();
    }
  }
  return req?.socket?.remoteAddress || '127.0.0.1';
}

function deriveRequestOrigin(req) {
  const headers = req?.headers || {};
  const rawHost = shouldTrustProxy() && typeof headers['x-forwarded-host'] === 'string' && headers['x-forwarded-host'].trim()
    ? headers['x-forwarded-host'].split(',')[0].trim()
    : typeof headers.host === 'string'
      ? headers.host.trim()
      : '';
  if (!rawHost) return '';
  const proto = isSecureRequest(req) ? 'https' : 'http';
  try {
    return new URL(`${proto}://${rawHost}`).origin;
  } catch {
    return '';
  }
}

function buildAllowedOriginsSet(rawOrigins) {
  const set = new Set();
  const list = Array.isArray(rawOrigins)
    ? rawOrigins
    : typeof rawOrigins === 'string'
      ? rawOrigins.split(',')
      : [];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) continue;
    try {
      set.add(new URL(item.trim()).origin);
    } catch {
      // Ignore invalid origin entries
    }
  }
  return set;
}

function verifySameOrigin(req, allowedOriginsSet) {
  if (!MUTATING_METHODS.has(req?.method)) return;
  const headers = req?.headers || {};
  const secFetchSite = typeof headers['sec-fetch-site'] === 'string'
    ? headers['sec-fetch-site'].trim().toLowerCase()
    : '';
  if (secFetchSite === 'cross-site') {
    const err = new Error('Cross-site request blocked.');
    err.statusCode = 403;
    throw err;
  }

  const rawOrigin = headers.origin;
  if (rawOrigin !== undefined) {
    const trimmed = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
    if (!trimmed || trimmed.toLowerCase() === 'null') {
      const err = new Error('Invalid request origin.');
      err.statusCode = 403;
      throw err;
    }
    let parsedOrigin = '';
    try {
      parsedOrigin = new URL(trimmed).origin;
    } catch {
      const err = new Error('Invalid request origin.');
      err.statusCode = 403;
      throw err;
    }
    const expectedOrigin = deriveRequestOrigin(req);
    const matchesRequest = Boolean(expectedOrigin && parsedOrigin === expectedOrigin);
    const matchesAllowlist = allowedOriginsSet.has(parsedOrigin);
    if (!matchesRequest && !matchesAllowlist) {
      const err = new Error('Cross-origin request blocked.');
      err.statusCode = 403;
      throw err;
    }
  }
}

function sanitizeJsonValue(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) {
    const err = new Error('JSON payload nesting depth exceeded.');
    err.statusCode = 400;
    throw err;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) continue;
    clean[key] = sanitizeJsonValue(val, depth + 1);
  }
  return clean;
}

function requireJsonContentType(req) {
  const contentType = (req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    const err = new Error('Content-Type must be application/json.');
    err.statusCode = 415;
    throw err;
  }
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.readableEnded) {
    if (isPlainObject(req.body)) return sanitizeJsonValue(req.body);
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        throw err;
      }
      const trimmed = req.body.trim();
      if (!trimmed) return {};
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        throw err;
      }
      if (!isPlainObject(parsed)) {
        const err = new Error('JSON body must be an object');
        err.statusCode = 400;
        throw err;
      }
      return sanitizeJsonValue(parsed);
    }
    const err = new Error('JSON body must be an object');
    err.statusCode = 400;
    throw err;
  }

  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const err = new Error('Request body too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
  if (!isPlainObject(parsed)) {
    const err = new Error('JSON body must be an object');
    err.statusCode = 400;
    throw err;
  }
  return sanitizeJsonValue(parsed);
}

function normalizeRoomFiltersInput(rawFilters) {
  if (!isPlainObject(rawFilters)) return rawFilters;
  const rawMode = typeof rawFilters.mode === 'string' ? rawFilters.mode.trim().toLowerCase() : '';
  if (rawMode === 'recommended' && rawFilters.recommendedOnly === undefined) {
    return { ...rawFilters, recommendedOnly: true };
  }
  return rawFilters;
}

function mapRoomFiltersToCatalogFilters(roomFilters = {}) {
  const mapped = {};
  if (
    roomFilters.recommendedOnly === true ||
    roomFilters.wheelScope === 'recommended' ||
    roomFilters.mode === 'recommended'
  ) {
    mapped.mode = 'recommended';
  }
  if (Array.isArray(roomFilters.types) && roomFilters.types.length > 0) {
    mapped.types = roomFilters.types;
  } else if (roomFilters.pool === 'movie') {
    mapped.types = ['movie', 'anime_movie'];
  } else if (roomFilters.pool === 'series') {
    mapped.types = ['tv', 'anime_series'];
  }
  if (Array.isArray(roomFilters.tiers) && roomFilters.tiers.length > 0) {
    mapped.tiers = roomFilters.tiers;
  }
  if (typeof roomFilters.subcategory === 'string' && roomFilters.subcategory !== 'all') {
    mapped.subcategory = roomFilters.subcategory;
  }
  if (typeof roomFilters.decade === 'string' && roomFilters.decade !== 'all') {
    mapped.decade = roomFilters.decade;
  }
  if (typeof roomFilters.language === 'string' && roomFilters.language !== 'all') {
    mapped.language = roomFilters.language;
  }
  if (typeof roomFilters.search === 'string' && roomFilters.search.trim()) {
    mapped.search = roomFilters.search.trim();
  }
  return mapped;
}

function isPinMatch(candidate, expected) {
  if (typeof candidate !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function getEmptySpinMessage(filters, effectiveCatalog) {
  return filters?.mode === 'recommended' && effectiveCatalog.recommendedItems.length === 0
    ? 'No active friend recommendations are unlocked yet.'
    : 'No eligible titles match the current filters.';
}

function validateSpinFilters(filters) {
  const mode = filters?.mode;
  if (mode !== undefined && mode !== 'all' && mode !== 'recommended') {
    const err = new Error('Invalid filter mode.');
    err.statusCode = 400;
    throw err;
  }
  if (filters?.decade !== undefined && !VALID_DECADES.has(filters.decade)) {
    const err = new Error('Invalid decade filter.');
    err.statusCode = 400;
    throw err;
  }
  if (filters?.language !== undefined && !VALID_LANGUAGES.has(filters.language)) {
    const err = new Error('Invalid language filter.');
    err.statusCode = 400;
    throw err;
  }
  return mode;
}

function getEligiblePool(effectiveCatalog, filters, excludedIds) {
  const mode = validateSpinFilters(filters);
  const sourceItems =
    mode === 'recommended' ? effectiveCatalog.recommendedItems : effectiveCatalog.items;
  if (mode === 'recommended' && sourceItems.length === 0) {
    return [];
  }
  return filterCatalog(sourceItems, filters || {}).filter(
    (item) => !excludedIds.has(item.id),
  );
}

function pickRandomEligibleTitle(effectiveCatalog, filters, excludedIds) {
  const eligible = getEligiblePool(effectiveCatalog, filters, excludedIds);
  if (eligible.length === 0) {
    return null;
  }
  return eligible[crypto.randomInt(0, eligible.length)];
}

/**
 * Create the local HTTP server for Spin The Wheel.
 * @param {{
 *   catalogPath: string,
 *   statePath: string,
 *   recommendationsPath?: string,
 *   sessionsDir?: string,
 *   authSecret?: string,
 *   publicDir: string,
 *   tmdbApiKey?: string,
 *   defaultWatchRegion?: string,
 *   geminiApiKey?: string,
 *   geminiModel?: string,
 *   recommendationBatchQuota?: number | string,
 *   adminPin?: string,
 *   upstashUrl?: string,
 *   upstashToken?: string,
 *   keyPrefix?: string,
 *   supabaseUrl?: string,
 *   supabaseSecretKey?: string,
 *   supabasePublishableKey?: string,
 *   supabaseKeyPrefix?: string,
 *   supabaseClient?: object,
 *   storage?: object,
 *   loginRateLimit?: { maxAttempts?: number, maxRegistrations?: number, windowMs?: number },
 *   autofillRateLimit?: { maxAttempts?: number, windowMs?: number },
 *   publicRateLimit?: { catalogMax?: number, whereToWatchMax?: number, statelessSpinMax?: number, windowMs?: number },
 *   roomLookupRateLimit?: { maxMisses?: number, maxReads?: number, windowMs?: number },
 *   watchProviderService?: { resolveWhereToWatch: (item: object, region?: string) => Promise<object> },
 *   geminiAutofillService?: { isConfigured: () => boolean, autofillTitle: (input: object) => Promise<object> },
 *   geminiMoodService?: { isConfigured: () => boolean, recommendMoodWheel: (input: object) => Promise<object> },
 * }} options
 */
export function createAppHandler({
  catalogPath,
  statePath,
  recommendationsPath,
  sessionsDir,
  authSecret,
  publicDir,
  tmdbApiKey,
  defaultWatchRegion,
  geminiApiKey,
  geminiModel,
  recommendationBatchQuota,
  adminPin,
  upstashUrl,
  upstashToken,
  keyPrefix,
  supabaseUrl,
  supabaseSecretKey,
  supabasePublishableKey,
  supabaseKeyPrefix,
  supabaseClient,
  storage,
  allowedOrigins,
  loginRateLimit,
  autofillRateLimit,
  publicRateLimit,
  roomLookupRateLimit,
  watchProviderService,
  geminiAutofillService,
  geminiMoodService,
}) {
  const cleanExplicitSecret = typeof authSecret === 'string' ? authSecret.trim() : '';
  if (cleanExplicitSecret && cleanExplicitSecret.length < 32) {
    const err = new Error('SESSION_SECRET must be at least 32 characters.');
    err.statusCode = 500;
    throw err;
  }
  const allowedOriginsSet = buildAllowedOriginsSet(allowedOrigins);
  const catalog = parseRecommendations(catalogPath);
  const resolvedPublicDir = path.resolve(publicDir);
  const resolvedRecommendationsPath =
    recommendationsPath ||
    path.join(path.dirname(path.resolve(statePath)), 'recommendations.json');
  const resolvedSessionsDir =
    sessionsDir || path.join(path.dirname(path.resolve(statePath)), 'sessions');

  const cleanSupabaseUrl = typeof supabaseUrl === 'string' ? supabaseUrl.trim() : '';
  const cleanSupabaseSecret = typeof supabaseSecretKey === 'string' ? supabaseSecretKey.trim() : '';
  const cleanSupabasePublishable =
    typeof supabasePublishableKey === 'string' ? supabasePublishableKey.trim() : '';

  if (!supabaseClient && Boolean(cleanSupabaseUrl) !== Boolean(cleanSupabaseSecret)) {
    const err = new Error('Both SUPABASE_URL and SUPABASE_SECRET_KEY must be configured together.');
    err.statusCode = 500;
    throw err;
  }

  const resolvedSupabaseClient =
    supabaseClient ||
    (cleanSupabaseUrl && cleanSupabaseSecret
      ? createSupabaseClient({
          url: cleanSupabaseUrl,
          secretKey: cleanSupabaseSecret,
          publishableKey: cleanSupabasePublishable,
        })
      : null);

  const effectiveSupabaseUrl = cleanSupabaseUrl || resolvedSupabaseClient?.url || '';
  const resolvedPublishableKey =
    cleanSupabasePublishable ||
    (typeof resolvedSupabaseClient?.publishableKey === 'string'
      ? resolvedSupabaseClient.publishableKey.trim()
      : '');
  const supabaseConfigured = Boolean(
    resolvedSupabaseClient &&
      (resolvedPublishableKey || resolvedSupabaseClient.hasPublishableKey),
  );
  const publicConfigPayload = supabaseConfigured
    ? {
        supabaseConfigured: true,
        supabaseUrl: resolvedSupabaseClient.url || effectiveSupabaseUrl,
        realtimeWsUrl: resolvedSupabaseClient.realtimeWsUrl || '',
        supabasePublishableKey: resolvedPublishableKey,
      }
    : {
        supabaseConfigured: false,
        supabaseUrl: '',
        realtimeWsUrl: '',
        supabasePublishableKey: '',
      };
  const cspHeader = buildContentSecurityPolicy({ supabaseUrl: effectiveSupabaseUrl });

  const store =
    storage ||
    createStorageAdapter({
      statePath,
      recommendationsPath: resolvedRecommendationsPath,
      sessionsDir: resolvedSessionsDir,
      upstashUrl,
      upstashToken,
      keyPrefix,
      supabaseUrl: cleanSupabaseUrl,
      supabaseSecretKey: cleanSupabaseSecret,
      supabaseKeyPrefix,
      supabaseClient: resolvedSupabaseClient,
    });
  const sessionManager = createSessionManager({
    sessionsDir: resolvedSessionsDir,
    authSecret,
    loginRateLimit,
    storage: store,
  });
  const supabaseAuthManager = supabaseConfigured
    ? createSupabaseAuthManager({
        supabaseClient: resolvedSupabaseClient,
        storage: store,
        isSecureRequest,
        allowedRedirectOrigins: Array.from(allowedOriginsSet),
        deriveRequestOrigin,
      })
    : null;
  const rateLimiter = createDistributedRateLimiter({ storage: store });
  const authMaxAttempts = Number(loginRateLimit?.maxAttempts) > 0 ? Math.floor(Number(loginRateLimit.maxAttempts)) : 10;
  const authMaxRegistrations =
    Number(loginRateLimit?.maxRegistrations) > 0
      ? Math.floor(Number(loginRateLimit.maxRegistrations))
      : 5;
  const authWindowMs =
    Number(loginRateLimit?.windowMs) >= 1000 ? Math.floor(Number(loginRateLimit.windowMs)) : 15 * 60 * 1000;
  const aiMaxAttempts =
    Number(autofillRateLimit?.maxAttempts) > 0 ? Math.floor(Number(autofillRateLimit.maxAttempts)) : 12;
  const aiWindowMs =
    Number(autofillRateLimit?.windowMs) >= 1000 ? Math.floor(Number(autofillRateLimit.windowMs)) : 10 * 60 * 1000;
  const publicWindowMs =
    Number(publicRateLimit?.windowMs) >= 1000 ? Math.floor(Number(publicRateLimit.windowMs)) : 5 * 60 * 1000;
  const catalogMaxPerWindow =
    Number(publicRateLimit?.catalogMax) > 0 ? Math.floor(Number(publicRateLimit.catalogMax)) : 30;
  const recommendationsMaxPerWindow =
    Number(publicRateLimit?.recommendationsMax) > 0
      ? Math.floor(Number(publicRateLimit.recommendationsMax))
      : 60;
  const whereMaxPerWindow =
    Number(publicRateLimit?.whereToWatchMax) > 0
      ? Math.floor(Number(publicRateLimit.whereToWatchMax))
      : 60;
  const statelessSpinMaxPerWindow =
    Number(publicRateLimit?.statelessSpinMax) > 0
      ? Math.floor(Number(publicRateLimit.statelessSpinMax))
      : 120;
  const roomLookupWindowMs =
    Number(roomLookupRateLimit?.windowMs) >= 1000
      ? Math.floor(Number(roomLookupRateLimit.windowMs))
      : 10 * 60 * 1000;
  const roomMaxMissesPerWindow =
    Number(roomLookupRateLimit?.maxMisses) > 0 ? Math.floor(Number(roomLookupRateLimit.maxMisses)) : 15;
  const roomMaxReadsPerWindow =
    Number(roomLookupRateLimit?.maxReads) > 0 ? Math.floor(Number(roomLookupRateLimit.maxReads)) : 180;

  function sendRateLimit429(res, message, retryAfterMs, extraHeaders = {}) {
    sendJson(
      res,
      429,
      { error: message },
      {
        ...extraHeaders,
        'Retry-After': String(Math.max(1, Math.ceil((retryAfterMs || 1000) / 1000))),
      },
    );
  }

  async function enforceDualRateLimit({
    checks,
    now,
    res,
    message,
    extraHeaders = {},
  }) {
    for (const check of checks) {
      const pre = await rateLimiter.check({
        bucketKey: check.bucketKey,
        maxAttempts: check.maxAttempts,
        windowMs: check.windowMs,
        nowMs: now,
      });
      if (!pre.allowed) {
        sendRateLimit429(res, message, pre.retryAfterMs, extraHeaders);
        return false;
      }
    }
    for (const check of checks) {
      const resConsume = await rateLimiter.consume({
        bucketKey: check.bucketKey,
        maxAttempts: check.maxAttempts,
        windowMs: check.windowMs,
        nowMs: now,
      });
      if (!resConsume.allowed) {
        sendRateLimit429(res, message, resConsume.retryAfterMs, extraHeaders);
        return false;
      }
    }
    return true;
  }

  const roomManager = createRoomManager({
    storage: store,
    supabaseClient: resolvedSupabaseClient,
    isSecureRequest,
  });
  const providerService =
    watchProviderService || createWatchProviderService({ apiKey: tmdbApiKey || '' });
  const fallbackRegion = normalizeRegion(defaultWatchRegion, 'US');
  const batchQuota = clampBatchQuota(recommendationBatchQuota);
  const autofillService =
    geminiAutofillService ||
    createGeminiAutofillService({
      apiKey: geminiApiKey || '',
      model: geminiModel || 'gemini-4-hydrogen',
      subcategories: catalog.subcategories,
    });
  const moodService =
    geminiMoodService ||
    createGeminiMoodService({
      apiKey: geminiApiKey || '',
      model: geminiModel || 'gemini-4-hydrogen',
    });
  const cleanAdminPin = typeof adminPin === 'string' ? adminPin.trim() : '';

  async function requireAdminPin(req, res, body, now, userId = '', extraHeaders = {}) {
    if (!cleanAdminPin) {
      sendJson(res, 403, { error: 'Moderator PIN is not configured on this server.' }, extraHeaders);
      return false;
    }
    const clientIp = getClientIp(req);
    const pinWindowMs = 10 * 60 * 1000;
    const ipGate = await rateLimiter.check({
      bucketKey: `admin-pin:ip:${clientIp}`,
      maxAttempts: 10,
      windowMs: pinWindowMs,
      nowMs: now,
    });
    if (!ipGate.allowed) {
      sendRateLimit429(
        res,
        'Too many failed moderator PIN attempts. Please wait a few minutes.',
        ipGate.retryAfterMs,
        extraHeaders,
      );
      return false;
    }
    if (userId) {
      const userGate = await rateLimiter.check({
        bucketKey: `admin-pin:user:${userId}`,
        maxAttempts: 10,
        windowMs: pinWindowMs,
        nowMs: now,
      });
      if (!userGate.allowed) {
        sendRateLimit429(
          res,
          'Too many failed moderator PIN attempts. Please wait a few minutes.',
          userGate.retryAfterMs,
          extraHeaders,
        );
        return false;
      }
    }
    const headerPin =
      typeof req.headers?.['x-admin-pin'] === 'string' ? req.headers['x-admin-pin'] : '';
    const candidate = typeof body?.pin === 'string' ? body.pin : headerPin;
    if (!isPinMatch(candidate, cleanAdminPin)) {
      await rateLimiter.consume({
        bucketKey: `admin-pin:ip:${clientIp}`,
        maxAttempts: 10,
        windowMs: pinWindowMs,
        nowMs: now,
      });
      if (userId) {
        await rateLimiter.consume({
          bucketKey: `admin-pin:user:${userId}`,
          maxAttempts: 10,
          windowMs: pinWindowMs,
          nowMs: now,
        });
      }
      sendJson(res, 403, { error: 'Moderator PIN required or incorrect.' }, extraHeaders);
      return false;
    }
    await rateLimiter.reset({ bucketKey: `admin-pin:ip:${clientIp}`, nowMs: now });
    if (userId) {
      await rateLimiter.reset({ bucketKey: `admin-pin:user:${userId}`, nowMs: now });
    }
    return true;
  }

  let recStateLock = Promise.resolve();
  function serializeRecommendationsState(fn) {
    const run = recStateLock.then(fn, fn);
    recStateLock = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  function updateRecommendationsCas(nowMs, buildOutcome) {
    return serializeRecommendationsState(() =>
      store.updateRecommendations((loaded) => {
        const rec = reconcileRecommendations(loaded, catalog, nowMs, batchQuota);
        const result = buildOutcome(rec.state, rec.changed);
        if (!result) {
          if (rec.changed) {
            return { changed: true, next: rec.state, value: null };
          }
          return { changed: false, value: null };
        }
        return {
          changed: rec.changed || result.changed,
          next: result.next,
          value: result.value,
        };
      }),
    );
  }

  function getFreshRecommendationsContext(nowMs = Date.now()) {
    return updateRecommendationsCas(nowMs, (recState) => ({
      changed: false,
      next: recState,
      value: {
        recState,
        effectiveCatalog: buildEffectiveCatalog(catalog, recState),
        meta: buildRecommendationsMeta(recState, batchQuota, nowMs),
      },
    }));
  }

  function hasPlausibleRoomHostCookie(req) {
    const raw = typeof req?.headers?.cookie === 'string' ? req.headers.cookie : '';
    return /(?:^|;\s*)cr_room_host=[^;\s]+/.test(raw);
  }

  async function enforceRoomAccessGate(req, res, now, { requireHostCookie = false } = {}) {
    const clientIp = getClientIp(req);
    const missGate = await rateLimiter.check({
      bucketKey: `room-miss:ip:${clientIp}`,
      maxAttempts: roomMaxMissesPerWindow,
      windowMs: roomLookupWindowMs,
      nowMs: now,
    });
    if (!missGate.allowed) {
      sendRateLimit429(
        res,
        'Too many room lookup attempts. Please wait a few minutes.',
        missGate.retryAfterMs,
      );
      return false;
    }
    const readGate = await rateLimiter.consume({
      bucketKey: `room-read:ip:${clientIp}`,
      maxAttempts: roomMaxReadsPerWindow,
      windowMs: roomLookupWindowMs,
      nowMs: now,
    });
    if (!readGate.allowed) {
      sendRateLimit429(
        res,
        'Too many room requests. Please wait a moment and try again.',
        readGate.retryAfterMs,
      );
      return false;
    }
    if (requireHostCookie && !hasPlausibleRoomHostCookie(req)) {
      await rateLimiter.consume({
        bucketKey: `room-miss:ip:${clientIp}`,
        maxAttempts: roomMaxMissesPerWindow,
        windowMs: roomLookupWindowMs,
        nowMs: now,
      });
      sendJson(res, 403, { error: 'Host authorization required.' });
      return false;
    }
    return true;
  }

  async function recordRoomMiss(req, now) {
    await rateLimiter.consume({
      bucketKey: `room-miss:ip:${getClientIp(req)}`,
      maxAttempts: roomMaxMissesPerWindow,
      windowMs: roomLookupWindowMs,
      nowMs: now,
    });
  }

  function clearSupabaseCookieHeader(req) {
    if (supabaseAuthManager) {
      return supabaseAuthManager.buildClearCookieHeader(req);
    }
    const securePart = isSecureRequest(req) ? '; Secure' : '';
    return `${SB_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${securePart}`;
  }

  function buildSupabaseSessionView(user, watchlist) {
    return {
      id: user.email,
      userId: user.id,
      email: user.email,
      authProvider: 'supabase',
      region: watchlist.region,
      activeQueue: watchlist.state.activeQueue,
      archived: watchlist.state.archived,
    };
  }

  async function resolveRequestAccountContext(req, now, pendingCookies = null) {
    const setCookies = [];
    if (supabaseAuthManager) {
      const sbAuth = await supabaseAuthManager.resolveAuthFromRequest(req);
      if (sbAuth.refreshCookieHeader) setCookies.push(sbAuth.refreshCookieHeader);
      if (sbAuth.clearedCookieHeader) setCookies.push(sbAuth.clearedCookieHeader);
      if (pendingCookies && setCookies.length > 0) {
        pendingCookies.push(...setCookies);
      }
      if (sbAuth.authenticated && sbAuth.user) {
        return {
          authMode: 'supabase',
          authenticated: true,
          supabaseUser: sbAuth.user,
          session: null,
          setCookies,
        };
      }
    }
    const session = await sessionManager.authenticateRequest(req, now);
    if (session) {
      return {
        authMode: 'session',
        authenticated: true,
        supabaseUser: null,
        session,
        setCookies,
      };
    }
    return {
      authMode: 'guest',
      authenticated: false,
      supabaseUser: null,
      session: null,
      setCookies,
    };
  }

  async function requireSupabaseAccount(req, res, now, pendingCookies = null) {
    const account = await resolveRequestAccountContext(req, now, pendingCookies);
    if (account.authMode === 'supabase') {
      return account;
    }
    const headers = buildSetCookieHeaderMap(account.setCookies);
    if (account.authMode === 'session') {
      sendJson(
        res,
        403,
        { error: 'Verify an email account to use this feature.' },
        headers,
      );
      return null;
    }
    sendJson(
      res,
      401,
      { error: 'Email sign-in required for this feature.' },
      headers,
    );
    return null;
  }

  async function mutateForAccount(account, now, mutatorFn) {
    if (account.authMode === 'supabase') {
      const updated = await supabaseAuthManager.mutateUserState(
        account.supabaseUser.id,
        ({ state }) => ({ state: mutatorFn(state), changed: true }),
      );
      return {
        activeQueue: updated.state.activeQueue,
        archived: updated.state.archived,
        region: updated.region,
        state: updated.state,
        session: buildSupabaseSessionView(account.supabaseUser, updated),
        authMode: 'supabase',
        supabaseUser: account.supabaseUser,
      };
    }
    if (account.authMode === 'session') {
      const updatedSession = await sessionManager.mutateSessionState(
        account.session.id,
        mutatorFn,
        now,
      );
      return {
        activeQueue: updatedSession.activeQueue,
        archived: updatedSession.archived,
        state: {
          activeQueue: updatedSession.activeQueue,
          archived: updatedSession.archived,
        },
        session: updatedSession,
        authMode: 'session',
        supabaseUser: null,
      };
    }
    const err = new Error('Authentication required to modify watchlist state.');
    err.statusCode = 401;
    throw err;
  }

  async function handleWatchlistItemMutation(req, res, { requireAuth, sessionShape, buildMutator }, pendingCookies) {
    requireJsonContentType(req);
    const now = Date.now();
    const account = await resolveRequestAccountContext(req, now, pendingCookies);
    if (requireAuth && account.authMode === 'guest') {
      return sendJson(
        res,
        401,
        { error: 'Authentication required.' },
        buildSetCookieHeaderMap(account.setCookies),
      );
    }

    const body = await readJsonBody(req);
    const { effectiveCatalog } = await getFreshRecommendationsContext(now);
    if (typeof body.id !== 'string' || !effectiveCatalog.allItemsById.has(body.id)) {
      return sendJson(
        res,
        400,
        { error: 'Invalid title id.' },
        buildSetCookieHeaderMap(account.setCookies),
      );
    }

    const result = await mutateForAccount(account, now, buildMutator(body, now));
    if (sessionShape) {
      return sendJson(
        res,
        200,
        { session: result.session, serverNow: now },
        buildSetCookieHeaderMap(account.setCookies),
      );
    }
    return sendJson(
      res,
      200,
      {
        ...result.state,
        ...(result.region ? { region: result.region } : {}),
        ...(result.session ? { session: result.session } : {}),
        authMode: result.authMode,
        supabaseUser: result.supabaseUser,
        serverNow: now,
      },
      buildSetCookieHeaderMap(account.setCookies),
    );
  }

  function validateIdArray(rawIds, fieldName) {
    if (
      rawIds !== undefined &&
      (!Array.isArray(rawIds) ||
        rawIds.length > MAX_ID_ARRAY_LEN ||
        rawIds.some((id) => typeof id !== 'string'))
    ) {
      const err = new Error(`Invalid ${fieldName} array.`);
      err.statusCode = 400;
      throw err;
    }
    return Array.isArray(rawIds) ? rawIds : [];
  }

  function validateExcludeIds(excludeIds) {
    return validateIdArray(excludeIds, 'excludeIds');
  }

  async function executeAccountSpin({ account, now, effectiveCatalog, filters, callerExcluded }) {
    let selected = null;
    const result = await mutateForAccount(account, now, (currentState) => {
      const excluded = new Set([
        ...currentState.activeQueue.map((e) => e.id),
        ...currentState.archived.map((e) => e.id),
        ...callerExcluded,
      ]);
      const picked = pickRandomEligibleTitle(effectiveCatalog, filters, excluded);
      if (!picked) {
        const err = new Error(getEmptySpinMessage(filters, effectiveCatalog));
        err.statusCode = 400;
        throw err;
      }
      selected = picked;
      return addSelection(currentState, picked.id, now);
    });
    return { selected, ...result };
  }

  return async (req, res) => {
    const pendingSetCookies = [];
    if (req && res && !res.req) {
      res.__crReq = req;
    }
    try {
      const rawReqUrl = String(req.url || '/');
      if (rawReqUrl.length > MAX_URL_LENGTH) {
        return sendJson(res, 414, { error: 'Request URL too long.' });
      }
      const reqUrl = new URL(rawReqUrl, 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL encoding.' });
      }
      if (pathname.includes('\0')) {
        res.writeHead(404);
        return res.end('Not Found');
      }

      verifySameOrigin(req, allowedOriginsSet);

      if (req.method === 'GET' && pathname === '/healthz') {
        return sendJson(res, 200, {
          ok: true,
          serverNow: Date.now(),
        });
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        const isProd = process.env.NODE_ENV === 'production' || isVercelRuntime();
        return sendJson(res, 200, {
          ok: true,
          catalogCount: catalog.items.length,
          ...(isProd ? {} : { storageBackend: store.backend }),
          serverNow: Date.now(),
        });
      }

      if (req.method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, publicConfigPayload);
      }

      if (req.method === 'GET' && pathname === '/api/catalog') {
        const now = Date.now();
        const catGate = await rateLimiter.consume({
          bucketKey: `catalog:ip:${getClientIp(req)}`,
          maxAttempts: catalogMaxPerWindow,
          windowMs: publicWindowMs,
          nowMs: now,
        });
        if (!catGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many catalog requests. Please wait a moment and try again.',
            catGate.retryAfterMs,
          );
        }
        const { effectiveCatalog, meta } = await getFreshRecommendationsContext(now);
        return sendJson(res, 200, {
          items: effectiveCatalog.items,
          recommendedItems: effectiveCatalog.recommendedItems,
          parts: effectiveCatalog.parts,
          subcategories: effectiveCatalog.subcategories,
          recommendationsMeta: meta,
        });
      }

      if (req.method === 'POST' && pathname === '/api/mood-wheel') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const body = await readJsonBody(req);
        const cleanMood =
          typeof body.mood === 'string'
            ? body.mood
                .replace(/[\r\n\t]+/g, ' ')
                .replace(/[\u0000-\u001f\u007f]/g, '')
                .replace(/\s+/g, ' ')
                .trim()
            : '';
        if (cleanMood.length < 3 || cleanMood.length > 240) {
          return sendJson(
            res,
            400,
            { error: 'Describe a mood in 3–240 characters.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        if (body.filters !== undefined && !isPlainObject(body.filters)) {
          return sendJson(
            res,
            400,
            { error: 'Invalid filters object.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const callerExcluded = validateExcludeIds(body.excludeIds);
        validateSpinFilters(body.filters);

        if (!moodService.isConfigured()) {
          return sendJson(
            res,
            200,
            {
              available: false,
              failed: false,
              reason: 'not_configured',
              rationale: '',
              items: [],
              mood: cleanMood,
              serverNow: now,
            },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }

        const aiAllowed = await enforceDualRateLimit({
          checks: [
            {
              bucketKey: `ai:user:${account.supabaseUser.id}`,
              maxAttempts: aiMaxAttempts,
              windowMs: aiWindowMs,
            },
            {
              bucketKey: `ai:ip:${getClientIp(req)}`,
              maxAttempts: aiMaxAttempts * 2,
              windowMs: aiWindowMs,
            },
          ],
          now,
          res,
          message: 'Too many Gemini requests. Please wait a moment and try again.',
          extraHeaders: buildSetCookieHeaderMap(account.setCookies),
        });
        if (!aiAllowed) return;

        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        const excluded = new Set(callerExcluded);
        const { state } = await supabaseAuthManager.loadUserState(account.supabaseUser.id);
        for (const e of state.activeQueue || []) excluded.add(e.id);
        for (const e of state.archived || []) excluded.add(e.id);

        const eligible = getEligiblePool(effectiveCatalog, body.filters, excluded);
        if (eligible.length === 0) {
          return sendJson(
            res,
            400,
            { error: getEmptySpinMessage(body.filters, effectiveCatalog) },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }

        const result = await moodService.recommendMoodWheel({
          mood: cleanMood,
          count: body.count,
          candidates: eligible,
        });
        return sendJson(
          res,
          200,
          {
            ...result,
            mood: cleanMood,
            serverNow: now,
          },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'GET' && pathname === '/api/recommendations') {
        const now = Date.now();
        const recsGate = await rateLimiter.consume({
          bucketKey: `recs-read:ip:${getClientIp(req)}`,
          maxAttempts: recommendationsMaxPerWindow,
          windowMs: publicWindowMs,
          nowMs: now,
        });
        if (!recsGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many recommendation list requests. Please wait a moment.',
            recsGate.retryAfterMs,
          );
        }
        const account = await resolveRequestAccountContext(req, now, pendingSetCookies);
        const { recState, meta } = await getFreshRecommendationsContext(now);
        const safeRecState = sanitizeRecommendationsStateForClient(recState);
        return sendJson(
          res,
          200,
          {
            ...safeRecState,
            quota: meta.quota,
            nextSyncAt: meta.nextSyncAt,
            ...(account.authMode === 'supabase'
              ? {
                  geminiConfigured: autofillService.isConfigured(),
                  adminPinRequired: true,
                }
              : {}),
            serverNow: now,
          },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/autofill') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const body = await readJsonBody(req);
        const rawTitle =
          typeof body.title === 'string'
            ? body.title
                .replace(/[\r\n\t]+/g, ' ')
                .replace(/[\u0000-\u001f\u007f]/g, '')
                .trim()
            : '';
        if (!rawTitle || rawTitle.length > 120) {
          return sendJson(
            res,
            400,
            { error: 'Title is required (1–120 characters).' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const yearHint = typeof body.yearHint === 'string' ? body.yearHint.trim().slice(0, 24) : '';
        const typeHint =
          typeof body.typeHint === 'string' && VALID_TYPES.includes(body.typeHint)
            ? body.typeHint
            : 'movie';

        const aiAllowed = await enforceDualRateLimit({
          checks: [
            {
              bucketKey: `ai:user:${account.supabaseUser.id}`,
              maxAttempts: aiMaxAttempts,
              windowMs: aiWindowMs,
            },
            {
              bucketKey: `ai:ip:${getClientIp(req)}`,
              maxAttempts: aiMaxAttempts * 2,
              windowMs: aiWindowMs,
            },
          ],
          now,
          res,
          message: 'Too many auto-fill requests. Please wait a moment and try again.',
          extraHeaders: buildSetCookieHeaderMap(account.setCookies),
        });
        if (!aiAllowed) return;

        const result = await autofillService.autofillTitle({
          title: rawTitle,
          yearHint,
          typeHint,
        });
        const { recState } = await getFreshRecommendationsContext(now);
        const duplicateStatus = checkRecommendationDuplicate(
          result.draft || { title: rawTitle, year: yearHint },
          recState,
          catalog,
        );
        return sendJson(
          res,
          200,
          { ...result, duplicateStatus, serverNow: now },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/check-duplicate') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const dupGate = await rateLimiter.consume({
          bucketKey: `rec-dup:user:${account.supabaseUser.id}`,
          maxAttempts: 30,
          windowMs: 5 * 60 * 1000,
          nowMs: now,
        });
        if (!dupGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many duplicate check requests. Please wait a moment.',
            dupGate.retryAfterMs,
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const body = await readJsonBody(req);
        if (typeof body.title !== 'string') {
          return sendJson(
            res,
            400,
            { error: 'Title must be a string.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const { recState } = await getFreshRecommendationsContext(now);
        const duplicateStatus = checkRecommendationDuplicate(
          { title: body.title, year: typeof body.year === 'string' ? body.year : '' },
          recState,
          catalog,
        );
        return sendJson(
          res,
          200,
          { duplicateStatus, serverNow: now },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/recommendations') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const createAllowed = await enforceDualRateLimit({
          checks: [
            {
              bucketKey: `rec-create:user:${account.supabaseUser.id}`,
              maxAttempts: 10,
              windowMs: 15 * 60 * 1000,
            },
            {
              bucketKey: `rec-create:ip:${getClientIp(req)}`,
              maxAttempts: 20,
              windowMs: 15 * 60 * 1000,
            },
          ],
          now,
          res,
          message: 'Too many recommendation submissions. Please wait a few minutes.',
          extraHeaders: buildSetCookieHeaderMap(account.setCookies),
        });
        if (!createAllowed) return;
        const body = await readJsonBody(req);
        const outcome = await updateRecommendationsCas(now, (recState) => {
          const added = addPendingRecommendation(
            recState,
            body,
            catalog,
            now,
            batchQuota,
            account.supabaseUser.id,
          );
          const meta = buildRecommendationsMeta(added.state, batchQuota, now);
          return {
            changed: true,
            next: added.state,
            value: {
              accepted: sanitizeRecommendationForClient(added.accepted, false),
              autoSynced: added.autoSynced,
              duplicateOfCatalog: added.duplicateOfCatalog,
              state: sanitizeRecommendationsStateForClient(added.state),
              catalogMeta: meta,
            },
          };
        });
        return sendJson(
          res,
          201,
          { ...outcome, serverNow: now },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/vote') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const voteAllowed = await enforceDualRateLimit({
          checks: [
            {
              bucketKey: `rec-vote:user:${account.supabaseUser.id}`,
              maxAttempts: 30,
              windowMs: 5 * 60 * 1000,
            },
            {
              bucketKey: `rec-vote:ip:${getClientIp(req)}`,
              maxAttempts: 60,
              windowMs: 5 * 60 * 1000,
            },
          ],
          now,
          res,
          message: 'Too many vote requests. Please wait a moment.',
          extraHeaders: buildSetCookieHeaderMap(account.setCookies),
        });
        if (!voteAllowed) return;
        const body = await readJsonBody(req);
        const hasPendingId = typeof body.pendingId === 'string' && body.pendingId.trim().length > 0;
        const hasId = typeof body.id === 'string' && body.id.trim().length > 0;
        if (!hasPendingId && !hasId) {
          return sendJson(
            res,
            400,
            { error: 'Provide pendingId or id to vote.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const voterLabel =
          typeof body.voterName === 'string' && body.voterName.trim()
            ? body.voterName
            : account.supabaseUser.email?.split('@')[0] || 'Friend';
        const outcome = await updateRecommendationsCas(now, (recState) => {
          const voted = voteRecommendation(
            recState,
            { pendingId: body.pendingId, id: body.id },
            voterLabel,
            account.supabaseUser.id,
          );
          const meta = buildRecommendationsMeta(voted.state, batchQuota, now);
          return {
            changed: !voted.alreadyVoted,
            next: voted.state,
            value: {
              voted: !voted.alreadyVoted,
              alreadyVoted: voted.alreadyVoted,
              kind: voted.kind,
              entry: sanitizeRecommendationForClient(voted.entry, voted.kind === 'active'),
              state: sanitizeRecommendationsStateForClient(voted.state),
              catalogMeta: meta,
            },
          };
        });
        return sendJson(
          res,
          200,
          { ...outcome, serverNow: now },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/verify-pin') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const body = await readJsonBody(req);
        const cookieHeaders = buildSetCookieHeaderMap(account.setCookies);
        if (!(await requireAdminPin(req, res, body, now, account.supabaseUser.id, cookieHeaders))) {
          return;
        }
        return sendJson(
          res,
          200,
          {
            ok: true,
            required: true,
            serverNow: now,
          },
          cookieHeaders,
        );
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/sync') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const body = await readJsonBody(req);
        const cookieHeaders = buildSetCookieHeaderMap(account.setCookies);
        if (!(await requireAdminPin(req, res, body, now, account.supabaseUser.id, cookieHeaders))) {
          return;
        }
        const outcome = await serializeRecommendationsState(() =>
          store.updateRecommendations((loaded) => {
            const synced = applyBatchSync(loaded, catalog, now);
            const meta = buildRecommendationsMeta(synced.state, batchQuota, now);
            return {
              changed: synced.changed,
              next: synced.state,
              value: {
                syncedCount: synced.syncedCount,
                state: sanitizeRecommendationsStateForClient(synced.state),
                catalogMeta: meta,
              },
            };
          }),
        );
        return sendJson(res, 200, { ...outcome, serverNow: now }, cookieHeaders);
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/remove') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const body = await readJsonBody(req);
        const cookieHeaders = buildSetCookieHeaderMap(account.setCookies);
        const hasPendingId = typeof body.pendingId === 'string' && body.pendingId.trim().length > 0;
        const hasId = typeof body.id === 'string' && body.id.trim().length > 0;
        if (!hasPendingId && !hasId) {
          return sendJson(res, 400, { error: 'Provide pendingId or id to remove.' }, cookieHeaders);
        }
        if (!(await requireAdminPin(req, res, body, now, account.supabaseUser.id, cookieHeaders))) {
          return;
        }
        const outcome = await updateRecommendationsCas(now, (recState) => {
          const rem = removeRecommendation(recState, { pendingId: body.pendingId, id: body.id });
          if (!rem.removed) return null;
          const meta = buildRecommendationsMeta(rem.state, batchQuota, now);
          return {
            changed: true,
            next: rem.state,
            value: {
              removed: true,
              state: sanitizeRecommendationsStateForClient(rem.state),
              catalogMeta: meta,
            },
          };
        });
        if (!outcome) {
          return sendJson(res, 404, { error: 'Recommendation not found.' }, cookieHeaders);
        }
        return sendJson(res, 200, { ...outcome, serverNow: now }, cookieHeaders);
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        const now = Date.now();
        const account = await resolveRequestAccountContext(req, now, pendingSetCookies);
        if (account.authMode === 'supabase') {
          const { state, region } = await supabaseAuthManager.loadUserState(account.supabaseUser.id);
          return sendJson(
            res,
            200,
            {
              ...state,
              region,
              authMode: 'supabase',
              supabaseUser: account.supabaseUser,
              serverNow: now,
            },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        if (account.authMode === 'session') {
          return sendJson(
            res,
            200,
            {
              activeQueue: account.session.activeQueue,
              archived: account.session.archived,
              authMode: 'session',
              supabaseUser: null,
              serverNow: now,
            },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        return sendJson(
          res,
          200,
          {
            activeQueue: [],
            archived: [],
            authMode: 'guest',
            supabaseUser: null,
            serverNow: now,
          },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/spin') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        if (body.filters !== undefined && !isPlainObject(body.filters)) {
          return sendJson(res, 400, { error: 'Invalid filters object.' });
        }
        if (body.stateless !== undefined && typeof body.stateless !== 'boolean') {
          return sendJson(res, 400, { error: 'Invalid stateless flag.' });
        }
        const callerExcluded = validateExcludeIds(body.excludeIds);

        const now = Date.now();
        const account = await resolveRequestAccountContext(req, now, pendingSetCookies);
        const isStateless = body.stateless === true;
        if (isStateless) {
          const spinGate = await rateLimiter.consume({
            bucketKey: `spin-stateless:ip:${getClientIp(req)}`,
            maxAttempts: statelessSpinMaxPerWindow,
            windowMs: publicWindowMs,
            nowMs: now,
          });
          if (!spinGate.allowed) {
            return sendRateLimit429(
              res,
              'Too many spin requests. Please wait a moment and try again.',
              spinGate.retryAfterMs,
              buildSetCookieHeaderMap(account.setCookies),
            );
          }
          const { effectiveCatalog } = await getFreshRecommendationsContext(now);
          const selected = pickRandomEligibleTitle(effectiveCatalog, body.filters, new Set(callerExcluded));
          if (!selected) {
            return sendJson(
              res,
              400,
              { error: getEmptySpinMessage(body.filters, effectiveCatalog) },
              buildSetCookieHeaderMap(account.setCookies),
            );
          }
          return sendJson(
            res,
            200,
            {
              selected,
              stateless: true,
              serverNow: now,
            },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }

        if (account.authMode === 'guest') {
          return sendJson(
            res,
            401,
            { error: 'Authentication required to save watchlist spins.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }

        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        const spinResult = await executeAccountSpin({
          account,
          now,
          effectiveCatalog,
          filters: body.filters,
          callerExcluded,
        });
        return sendJson(
          res,
          200,
          {
            selected: spinResult.selected,
            state: {
              ...spinResult.state,
              ...(spinResult.region ? { region: spinResult.region } : {}),
              serverNow: now,
            },
            session: spinResult.session,
            authMode: spinResult.authMode,
            supabaseUser: spinResult.supabaseUser,
            serverNow: now,
          },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/select') {
        return await handleWatchlistItemMutation(
          req,
          res,
          { requireAuth: true, sessionShape: false, buildMutator: (body, now) => (st) => addSelection(st, body.id, now) },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && pathname === '/api/restore') {
        return await handleWatchlistItemMutation(
          req,
          res,
          { requireAuth: true, sessionShape: false, buildMutator: (body) => (st) => restoreItem(st, body.id) },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && (pathname === '/api/archive-now' || pathname === '/api/archive')) {
        return await handleWatchlistItemMutation(
          req,
          res,
          {
            requireAuth: true,
            sessionShape: false,
            buildMutator: (body, now) => {
              const hasRatingPayload = body.rating !== undefined || body.note !== undefined;
              const ratingPayload = hasRatingPayload ? { rating: body.rating, note: body.note } : null;
              return (st) => archiveNow(st, body.id, now, ratingPayload);
            },
          },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && pathname === '/api/rate') {
        return await handleWatchlistItemMutation(
          req,
          res,
          {
            requireAuth: true,
            sessionShape: false,
            buildMutator: (body, now) => (st) =>
              rateArchivedItem(st, body.id, { rating: body.rating, note: body.note }, now),
          },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && pathname === '/api/region') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await resolveRequestAccountContext(req, now, pendingSetCookies);
        if (account.authMode !== 'supabase') {
          return sendJson(
            res,
            401,
            { error: 'Supabase authentication required.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const body = await readJsonBody(req);
        const validRegion = validateRegion(body.region);
        if (!validRegion) {
          return sendJson(
            res,
            400,
            { error: 'Invalid watch region.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const updated = await supabaseAuthManager.mutateUserState(
          account.supabaseUser.id,
          ({ state }) => ({ state, region: validRegion, changed: true }),
        );
        return sendJson(
          res,
          200,
          {
            region: updated.region,
            state: updated.state,
            session: buildSupabaseSessionView(account.supabaseUser, updated),
            authMode: 'supabase',
            supabaseUser: account.supabaseUser,
            serverNow: now,
          },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'GET' && (pathname === '/api/sessions/me' || pathname === '/api/auth/session')) {
        const now = Date.now();
        const account = await resolveRequestAccountContext(req, now, pendingSetCookies);
        if (account.authMode === 'supabase') {
          const watchlist = await supabaseAuthManager.loadUserState(account.supabaseUser.id);
          return sendJson(
            res,
            200,
            {
              authenticated: true,
              authMode: 'supabase',
              supabaseUser: account.supabaseUser,
              session: buildSupabaseSessionView(account.supabaseUser, watchlist),
              region: watchlist.region,
              serverNow: now,
            },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        if (account.authMode === 'session') {
          return sendJson(
            res,
            200,
            {
              authenticated: true,
              authMode: 'session',
              supabaseUser: null,
              session: account.session,
              serverNow: now,
            },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        return sendJson(
          res,
          200,
          {
            authenticated: false,
            authMode: 'guest',
            supabaseUser: null,
            session: null,
            serverNow: now,
          },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && (pathname === '/api/sessions/register' || pathname === '/api/auth/register')) {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const now = Date.now();
        const { session, cookieHeader } = await sessionManager.registerSession(
          body.sessionId,
          body.password,
          now,
          isSecureRequest(req),
          getClientIp(req),
        );
        return sendJson(
          res,
          201,
          {
            authenticated: true,
            authMode: 'session',
            supabaseUser: null,
            session,
            serverNow: now,
          },
          buildSetCookieHeaderMap(cookieHeader, clearSupabaseCookieHeader(req)),
        );
      }

      if (req.method === 'POST' && (pathname === '/api/sessions/login' || pathname === '/api/auth/login')) {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const now = Date.now();
        const clientKey = getClientIp(req);
        const { session, cookieHeader } = await sessionManager.loginSession(
          body.sessionId,
          body.password,
          clientKey,
          now,
          isSecureRequest(req),
        );
        return sendJson(
          res,
          200,
          {
            authenticated: true,
            authMode: 'session',
            supabaseUser: null,
            session,
            serverNow: now,
          },
          buildSetCookieHeaderMap(cookieHeader, clearSupabaseCookieHeader(req)),
        );
      }

      if (req.method === 'POST' && (pathname === '/api/sessions/logout' || pathname === '/api/auth/logout')) {
        requireJsonContentType(req);
        await readJsonBody(req);
        const now = Date.now();
        const active = await sessionManager.authenticateRequest(req, now);
        if (active) {
          await sessionManager.revokeSessionTokens(active.id);
        }
        let sbClearedHeader = clearSupabaseCookieHeader(req);
        if (supabaseAuthManager) {
          const sbSignOut = await supabaseAuthManager.signOut(req);
          sbClearedHeader = sbSignOut.clearedCookieHeader;
        }
        return sendJson(
          res,
          200,
          {
            authenticated: false,
            authMode: 'guest',
            supabaseUser: null,
            session: null,
            serverNow: now,
          },
          buildSetCookieHeaderMap(
            sessionManager.buildLogoutCookieHeader(isSecureRequest(req)),
            sbClearedHeader,
          ),
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/spin') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await resolveRequestAccountContext(req, now, pendingSetCookies);
        if (account.authMode === 'guest') {
          return sendJson(
            res,
            401,
            { error: 'Authentication required.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }

        const body = await readJsonBody(req);
        if (body.filters !== undefined && !isPlainObject(body.filters)) {
          return sendJson(
            res,
            400,
            { error: 'Invalid filters object.' },
            buildSetCookieHeaderMap(account.setCookies),
          );
        }
        const callerExcluded = validateExcludeIds(body.excludeIds);
        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        const spinResult = await executeAccountSpin({
          account,
          now,
          effectiveCatalog,
          filters: body.filters,
          callerExcluded,
        });
        return sendJson(
          res,
          200,
          { selected: spinResult.selected, session: spinResult.session, serverNow: now },
          buildSetCookieHeaderMap(account.setCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/select') {
        return await handleWatchlistItemMutation(
          req,
          res,
          { requireAuth: true, sessionShape: true, buildMutator: (body, now) => (st) => addSelection(st, body.id, now) },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/archive-now') {
        return await handleWatchlistItemMutation(
          req,
          res,
          {
            requireAuth: true,
            sessionShape: true,
            buildMutator: (body, now) => {
              const hasRatingPayload = body.rating !== undefined || body.note !== undefined;
              const ratingPayload = hasRatingPayload ? { rating: body.rating, note: body.note } : null;
              return (st) => archiveNow(st, body.id, now, ratingPayload);
            },
          },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/restore') {
        return await handleWatchlistItemMutation(
          req,
          res,
          { requireAuth: true, sessionShape: true, buildMutator: (body) => (st) => restoreItem(st, body.id) },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/rate') {
        return await handleWatchlistItemMutation(
          req,
          res,
          {
            requireAuth: true,
            sessionShape: true,
            buildMutator: (body, now) => (st) =>
              rateArchivedItem(st, body.id, { rating: body.rating, note: body.note }, now),
          },
          pendingSetCookies,
        );
      }

      if (req.method === 'POST' && pathname === '/api/supabase-auth/signup') {
        requireJsonContentType(req);
        if (!supabaseAuthManager) {
          return sendJson(res, 501, { error: 'Supabase authentication is not configured.' });
        }
        const now = Date.now();
        const clientIp = getClientIp(req);
        const signupGate = await rateLimiter.consume({
          bucketKey: `sb-signup:${clientIp}`,
          maxAttempts: authMaxRegistrations,
          windowMs: authWindowMs,
          nowMs: now,
        });
        if (!signupGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many signup attempts. Please wait a few minutes.',
            signupGate.retryAfterMs,
          );
        }
        const body = await readJsonBody(req);
        const result = await supabaseAuthManager.signUp({
          email: body.email,
          password: body.password,
          redirectTo: body.redirectTo,
          req,
        });
        if (result.status === 'confirmation_required') {
          return sendJson(res, 200, {
            status: 'confirmation_required',
            authenticated: false,
            pendingEmailConfirmation: true,
            email: result.email,
            user: null,
            message: 'Check your email to confirm your account, then sign in.',
            serverNow: now,
          });
        }
        return sendJson(
          res,
          201,
          {
            status: 'signed_in',
            authenticated: true,
            authMode: 'supabase',
            email: result.email,
            user: result.user,
            supabaseUser: result.user,
            serverNow: now,
          },
          buildSetCookieHeaderMap(
            result.cookieHeader,
            sessionManager.buildLogoutCookieHeader(isSecureRequest(req)),
          ),
        );
      }

      if (req.method === 'POST' && pathname === '/api/supabase-auth/login') {
        requireJsonContentType(req);
        if (!supabaseAuthManager) {
          return sendJson(res, 501, { error: 'Supabase authentication is not configured.' });
        }
        const body = await readJsonBody(req);
        const now = Date.now();
        const clientIp = getClientIp(req);
        const emailKey = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const ipGate = await rateLimiter.check({
          bucketKey: `sb-login-ip:${clientIp}`,
          maxAttempts: authMaxAttempts * 3,
          windowMs: authWindowMs,
          nowMs: now,
        });
        if (!ipGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many login attempts. Please wait a few minutes.',
            ipGate.retryAfterMs,
          );
        }
        if (emailKey) {
          const pairGate = await rateLimiter.check({
            bucketKey: `sb-login-pair:${clientIp}::${emailKey}`,
            maxAttempts: authMaxAttempts,
            windowMs: authWindowMs,
            nowMs: now,
          });
          if (!pairGate.allowed) {
            return sendRateLimit429(
              res,
              'Too many login attempts. Please wait a few minutes.',
              pairGate.retryAfterMs,
            );
          }
        }
        try {
          const result = await supabaseAuthManager.signIn({
            email: body.email,
            password: body.password,
            req,
          });
          if (emailKey) {
            await rateLimiter.reset({
              bucketKey: `sb-login-pair:${clientIp}::${emailKey}`,
              nowMs: now,
            });
          }
          return sendJson(
            res,
            200,
            {
              authenticated: true,
              authMode: 'supabase',
              user: result.user,
              supabaseUser: result.user,
              serverNow: now,
            },
            buildSetCookieHeaderMap(
              result.cookieHeader,
              sessionManager.buildLogoutCookieHeader(isSecureRequest(req)),
            ),
          );
        } catch (err) {
          if (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
            await rateLimiter.consume({
              bucketKey: `sb-login-ip:${clientIp}`,
              maxAttempts: authMaxAttempts * 3,
              windowMs: authWindowMs,
              nowMs: now,
            });
            if (emailKey) {
              await rateLimiter.consume({
                bucketKey: `sb-login-pair:${clientIp}::${emailKey}`,
                maxAttempts: authMaxAttempts,
                windowMs: authWindowMs,
                nowMs: now,
              });
            }
          }
          throw err;
        }
      }

      if (req.method === 'POST' && pathname === '/api/supabase-auth/complete') {
        requireJsonContentType(req);
        if (!supabaseAuthManager) {
          return sendJson(res, 501, { error: 'Supabase authentication is not configured.' });
        }
        const body = await readJsonBody(req);
        const now = Date.now();
        const clientIp = getClientIp(req);
        const failGate = await rateLimiter.check({
          bucketKey: `sb-complete-fail:${clientIp}`,
          maxAttempts: authMaxAttempts,
          windowMs: authWindowMs,
          nowMs: now,
        });
        if (!failGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many authentication attempts. Please wait a few minutes.',
            failGate.retryAfterMs,
          );
        }
        const totalGate = await rateLimiter.check({
          bucketKey: `sb-complete-total:${clientIp}`,
          maxAttempts: authMaxAttempts * 3,
          windowMs: authWindowMs,
          nowMs: now,
        });
        if (!totalGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many authentication attempts. Please wait a few minutes.',
            totalGate.retryAfterMs,
          );
        }
        try {
          const result = await supabaseAuthManager.completeFromTokens({
            accessToken: body.accessToken ?? body.access_token ?? '',
            refreshToken: body.refreshToken ?? body.refresh_token ?? '',
            expiresIn: body.expiresIn ?? body.expires_in,
            req,
          });
          await rateLimiter.consume({
            bucketKey: `sb-complete-total:${clientIp}`,
            maxAttempts: authMaxAttempts * 3,
            windowMs: authWindowMs,
            nowMs: now,
          });
          return sendJson(
            res,
            200,
            {
              authenticated: true,
              authMode: 'supabase',
              user: result.user,
              supabaseUser: result.user,
              serverNow: now,
            },
            buildSetCookieHeaderMap(
              result.cookieHeader,
              sessionManager.buildLogoutCookieHeader(isSecureRequest(req)),
            ),
          );
        } catch (err) {
          if (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
            await rateLimiter.consume({
              bucketKey: `sb-complete-fail:${clientIp}`,
              maxAttempts: authMaxAttempts,
              windowMs: authWindowMs,
              nowMs: now,
            });
            await rateLimiter.consume({
              bucketKey: `sb-complete-total:${clientIp}`,
              maxAttempts: authMaxAttempts * 3,
              windowMs: authWindowMs,
              nowMs: now,
            });
          }
          throw err;
        }
      }

      if (req.method === 'GET' && pathname === '/api/supabase-auth/oauth/google') {
        if (!supabaseAuthManager) {
          return sendJson(res, 501, { error: 'Supabase authentication is not configured.' });
        }
        const now = Date.now();
        const clientIp = getClientIp(req);
        const oauthGate = await rateLimiter.consume({
          bucketKey: `sb-oauth-start:${clientIp}`,
          maxAttempts: authMaxAttempts * 2,
          windowMs: authWindowMs,
          nowMs: now,
        });
        if (!oauthGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many Google sign-in attempts. Please wait a few minutes.',
            oauthGate.retryAfterMs,
          );
        }
        const redirectTo = reqUrl.searchParams.get('redirectTo') || '';
        const { authorizeUrl, pkceCookieHeader } = await supabaseAuthManager.startGoogleOAuth({
          redirectTo,
          req,
        });
        const hsts = isSecureRequest(req) ? { 'Strict-Transport-Security': HSTS_HEADER } : {};
        res.writeHead(302, {
          Location: authorizeUrl,
          'Cache-Control': 'no-store',
          ...SECURITY_HEADERS,
          ...hsts,
          'Content-Security-Policy': cspHeader,
          ...buildSetCookieHeaderMap(pkceCookieHeader),
        });
        return res.end();
      }

      if (req.method === 'POST' && pathname === '/api/supabase-auth/oauth/callback') {
        requireJsonContentType(req);
        if (!supabaseAuthManager) {
          return sendJson(res, 501, { error: 'Supabase authentication is not configured.' });
        }
        const now = Date.now();
        const clientIp = getClientIp(req);
        const cbGate = await rateLimiter.consume({
          bucketKey: `sb-oauth-cb:${clientIp}`,
          maxAttempts: authMaxAttempts * 2,
          windowMs: authWindowMs,
          nowMs: now,
        });
        if (!cbGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many authentication attempts. Please wait a few minutes.',
            cbGate.retryAfterMs,
          );
        }
        const body = await readJsonBody(req);
        let result;
        try {
          result = await supabaseAuthManager.completeOAuthCode({
            code: body.code ?? '',
            req,
          });
        } catch (err) {
          if (err?.clearPkceCookieHeader) {
            pendingSetCookies.push(err.clearPkceCookieHeader);
          }
          throw err;
        }
        return sendJson(
          res,
          200,
          {
            authenticated: true,
            authMode: 'supabase',
            user: result.user,
            supabaseUser: result.user,
            serverNow: now,
          },
          buildSetCookieHeaderMap(
            result.cookieHeader,
            result.clearPkceCookieHeader,
            sessionManager.buildLogoutCookieHeader(isSecureRequest(req)),
          ),
        );
      }

      if (req.method === 'POST' && pathname === '/api/supabase-auth/update-email') {
        requireJsonContentType(req);
        if (!supabaseAuthManager) {
          return sendJson(res, 501, { error: 'Supabase authentication is not configured.' });
        }
        const now = Date.now();
        const clientIp = getClientIp(req);
        const updateGate = await rateLimiter.consume({
          bucketKey: `sb-update-email:${clientIp}`,
          maxAttempts: authMaxAttempts * 2,
          windowMs: authWindowMs,
          nowMs: now,
        });
        if (!updateGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many email update attempts. Please wait a few minutes.',
            updateGate.retryAfterMs,
          );
        }
        const body = await readJsonBody(req);
        let result;
        try {
          result = await supabaseAuthManager.updateEmail({
            email: body.email,
            redirectTo: body.redirectTo,
            req,
          });
        } catch (err) {
          if (err?.clearedCookieHeader) {
            pendingSetCookies.push(err.clearedCookieHeader);
          }
          throw err;
        }
        if (result.cookieHeader) {
          pendingSetCookies.push(result.cookieHeader);
        }
        const loadedUser = await supabaseAuthManager.loadUserState(result.user.id);
        return sendJson(
          res,
          200,
          {
            status: result.status,
            authenticated: true,
            authMode: 'supabase',
            email: result.email,
            pendingEmail: result.pendingEmail || '',
            pendingEmailConfirmation: result.status === 'confirmation_required',
            user: result.user,
            supabaseUser: result.user,
            region: loadedUser.region,
            session: buildSupabaseSessionView(result.user, loadedUser),
            message: result.message,
            serverNow: now,
          },
          buildSetCookieHeaderMap(pendingSetCookies),
        );
      }

      if (req.method === 'POST' && pathname === '/api/supabase-auth/logout') {
        requireJsonContentType(req);
        await readJsonBody(req);
        const now = Date.now();
        const active = await sessionManager.authenticateRequest(req, now);
        if (active) {
          await sessionManager.revokeSessionTokens(active.id);
        }
        const clearedCookieHeader = supabaseAuthManager
          ? (await supabaseAuthManager.signOut(req)).clearedCookieHeader
          : clearSupabaseCookieHeader(req);
        return sendJson(
          res,
          200,
          {
            authenticated: false,
            authMode: 'guest',
            user: null,
            supabaseUser: null,
            serverNow: now,
          },
          buildSetCookieHeaderMap(
            clearedCookieHeader,
            sessionManager.buildLogoutCookieHeader(isSecureRequest(req)),
          ),
        );
      }

      if (req.method === 'POST' && pathname === '/api/rooms') {
        requireJsonContentType(req);
        const now = Date.now();
        const account = await requireSupabaseAccount(req, res, now, pendingSetCookies);
        if (!account) return;
        const roomAllowed = await enforceDualRateLimit({
          checks: [
            {
              bucketKey: `room-create:user:${account.supabaseUser.id}`,
              maxAttempts: 10,
              windowMs: 15 * 60 * 1000,
            },
            {
              bucketKey: `room-create:ip:${getClientIp(req)}`,
              maxAttempts: 20,
              windowMs: 15 * 60 * 1000,
            },
          ],
          now,
          res,
          message: 'Too many room creation requests. Please wait a few minutes.',
          extraHeaders: buildSetCookieHeaderMap(account.setCookies),
        });
        if (!roomAllowed) return;
        const body = await readJsonBody(req);
        const { room, hostCookieHeader } = await roomManager.createRoom({
          hostName: body.hostName,
          filters: normalizeRoomFiltersInput(body.filters),
          req,
        });
        return sendJson(
          res,
          201,
          {
            room,
            shareUrl: `/?room=${room.code}`,
            serverNow: now,
          },
          buildSetCookieHeaderMap(account.setCookies, hostCookieHeader),
        );
      }

      const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
      if (roomMatch) {
        const rawCode = roomMatch[1];
        if (req.method === 'GET') {
          const now = Date.now();
          if (!(await enforceRoomAccessGate(req, res, now, { requireHostCookie: false }))) return;
          const room = await roomManager.getRoom(rawCode, req);
          if (!room) {
            await recordRoomMiss(req, now);
            return sendJson(res, 404, { error: 'Watch room not found or expired.' });
          }
          return sendJson(res, 200, { room, serverNow: now });
        }
        if (req.method === 'DELETE') {
          const now = Date.now();
          if (!(await enforceRoomAccessGate(req, res, now, { requireHostCookie: true }))) return;
          try {
            const { closed, clearedCookieHeader } = await roomManager.closeRoom({ rawCode, req });
            return sendJson(
              res,
              200,
              {
                closed,
                code: normalizeRoomCode(rawCode),
                serverNow: now,
              },
              buildSetCookieHeaderMap(clearedCookieHeader),
            );
          } catch (err) {
            if (err?.statusCode === 403 || err?.statusCode === 404) {
              await recordRoomMiss(req, now);
            }
            throw err;
          }
        }
      }

      const roomActionMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/(filters|spin|knockout)$/);
      if (roomActionMatch) {
        const rawCode = roomActionMatch[1];
        const actionRoute = roomActionMatch[2];

        if (req.method === 'PATCH' && actionRoute === 'filters') {
          requireJsonContentType(req);
          const now = Date.now();
          if (!(await enforceRoomAccessGate(req, res, now, { requireHostCookie: true }))) return;
          const body = await readJsonBody(req);
          try {
            const room = await roomManager.updateRoomFilters({
              rawCode,
              req,
              filters: normalizeRoomFiltersInput(body.filters),
            });
            return sendJson(res, 200, { room, serverNow: now });
          } catch (err) {
            if (err?.statusCode === 403 || err?.statusCode === 404) {
              await recordRoomMiss(req, now);
            }
            throw err;
          }
        }

        if (req.method === 'POST' && actionRoute === 'spin') {
          requireJsonContentType(req);
          const now = Date.now();
          if (!(await enforceRoomAccessGate(req, res, now, { requireHostCookie: true }))) return;
          const body = await readJsonBody(req);
          if (body.filters !== undefined && !isPlainObject(body.filters)) {
            return sendJson(res, 400, { error: 'Invalid filters object.' });
          }
          const callerExcluded = validateExcludeIds(body.excludeIds);
          if (body.sliceIds !== undefined) {
            validateIdArray(body.sliceIds, 'sliceIds');
          }
          const sliceIds = Array.isArray(body.sliceIds) ? body.sliceIds : null;
          let cachedCtx = null;
          try {
            const { room, spin } = await roomManager.spinRoom({
              rawCode,
              req,
              filtersOverride: normalizeRoomFiltersInput(body.filters ?? null),
              pickTitleFn: async ({ filters: effectiveFilters }) => {
                if (!cachedCtx) {
                  cachedCtx = await getFreshRecommendationsContext(now);
                }
                const { effectiveCatalog } = cachedCtx;
                const mappedFilters = mapRoomFiltersToCatalogFilters(effectiveFilters);
                let eligible = getEligiblePool(
                  effectiveCatalog,
                  mappedFilters,
                  new Set(callerExcluded),
                );
                if (sliceIds && sliceIds.length > 0) {
                  const sliceSet = new Set(sliceIds);
                  eligible = eligible.filter((item) => sliceSet.has(item.id));
                }
                if (eligible.length === 0) {
                  const err = new Error(getEmptySpinMessage(mappedFilters, effectiveCatalog));
                  err.statusCode = 400;
                  throw err;
                }
                const selected = eligible[crypto.randomInt(0, eligible.length)];
                if (sliceIds && sliceIds.length > 0) {
                  return {
                    selected,
                    winnerIndex: sliceIds.indexOf(selected.id),
                    sliceIds,
                  };
                }
                return {
                  selected,
                  winnerIndex: eligible.indexOf(selected),
                };
              },
            });
            return sendJson(res, 200, {
              room,
              spin,
              selected: spin.selected,
              serverNow: now,
            });
          } catch (err) {
            if (err?.statusCode === 403 || err?.statusCode === 404) {
              await recordRoomMiss(req, now);
            }
            throw err;
          }
        }

        if (req.method === 'POST' && actionRoute === 'knockout') {
          requireJsonContentType(req);
          const now = Date.now();
          if (!(await enforceRoomAccessGate(req, res, now, { requireHostCookie: true }))) return;
          const body = await readJsonBody(req);
          if (body.filters !== undefined && !isPlainObject(body.filters)) {
            return sendJson(res, 400, { error: 'Invalid filters object.' });
          }
          const callerExcluded = validateExcludeIds(body.excludeIds);
          if (body.contestantIds !== undefined && body.contestantIds !== null) {
            validateIdArray(body.contestantIds, 'contestantIds');
          }
          let poolTitles = [];
          if (body.action === 'start') {
            const existingRoom = await roomManager.getRoom(rawCode, req);
            if (existingRoom?.isHost) {
              const { effectiveCatalog } = await getFreshRecommendationsContext(now);
              const activeFilters =
                body.filters !== undefined
                  ? sanitizeRoomFilters(normalizeRoomFiltersInput(body.filters), { allowNullish: false })
                  : existingRoom.filters;
              const mappedFilters = mapRoomFiltersToCatalogFilters(activeFilters);
              poolTitles = getEligiblePool(
                effectiveCatalog,
                mappedFilters,
                new Set(callerExcluded),
              );
              if (poolTitles.length === 0) {
                return sendJson(res, 400, {
                  error: getEmptySpinMessage(mappedFilters, effectiveCatalog),
                });
              }
            }
          }
          try {
            const room = await roomManager.updateKnockout({
              rawCode,
              req,
              action: body.action,
              poolTitles,
              contestantIds: body.contestantIds ?? null,
            });
            return sendJson(res, 200, {
              room,
              knockout: room.knockout,
              serverNow: now,
            });
          } catch (err) {
            if (err?.statusCode === 403 || err?.statusCode === 404) {
              await recordRoomMiss(req, now);
            }
            throw err;
          }
        }
      }

      if (req.method === 'GET' && pathname === '/api/where-to-watch') {
        const now = Date.now();
        const whereGate = await rateLimiter.consume({
          bucketKey: `where:ip:${getClientIp(req)}`,
          maxAttempts: whereMaxPerWindow,
          windowMs: publicWindowMs,
          nowMs: now,
        });
        if (!whereGate.allowed) {
          return sendRateLimit429(
            res,
            'Too many provider lookup requests. Please wait a moment and try again.',
            whereGate.retryAfterMs,
          );
        }
        const id = reqUrl.searchParams.get('id');
        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        if (!id || !effectiveCatalog.allItemsById.has(id)) {
          return sendJson(res, 400, { error: 'Invalid title id.' });
        }

        const rawRegion = reqUrl.searchParams.get('region');
        const trimmedRegion = rawRegion === null ? '' : rawRegion.trim();
        if (trimmedRegion && validateRegion(trimmedRegion) === null) {
          return sendJson(res, 400, { error: 'Invalid watch region.' });
        }
        const targetRegion = trimmedRegion ? validateRegion(trimmedRegion) : fallbackRegion;

        const result = await providerService.resolveWhereToWatch(
          effectiveCatalog.allItemsById.get(id),
          targetRegion,
        );
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.resolve(resolvedPublicDir, relative);
        if (
          filePath !== resolvedPublicDir &&
          !filePath.startsWith(resolvedPublicDir + path.sep)
        ) {
          res.writeHead(404);
          return res.end('Not Found');
        }

        let realPublicDir;
        let realFilePath;
        try {
          realPublicDir = fs.realpathSync(resolvedPublicDir);
          realFilePath = fs.realpathSync(filePath);
        } catch {
          res.writeHead(404);
          return res.end('Not Found');
        }

        if (
          realFilePath !== realPublicDir &&
          !realFilePath.startsWith(realPublicDir + path.sep)
        ) {
          res.writeHead(404);
          return res.end('Not Found');
        }

        if (fs.statSync(realFilePath).isFile()) {
          const ext = path.extname(realFilePath).toLowerCase();
          const hsts = isSecureRequest(req) ? { 'Strict-Transport-Security': HSTS_HEADER } : {};
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
            ...hsts,
            'Content-Security-Policy': cspHeader,
          });
          const stream = fs.createReadStream(realFilePath);
          stream.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          });
          return stream.pipe(res);
        }
      }

      res.writeHead(404);
      return res.end('Not Found');
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) && err.statusCode >= 400 ? err.statusCode : 500;
      if (status >= 500) {
        console.error(`[server] ${req.method} ${req.url} failed:`, err);
      }
      const extraHeaders = { ...buildSetCookieHeaderMap(pendingSetCookies) };
      if (status === 429 && Number.isFinite(err?.retryAfterMs) && err.retryAfterMs > 0) {
        extraHeaders['Retry-After'] = String(Math.max(1, Math.ceil(err.retryAfterMs / 1000)));
      }
      const message = status >= 500 ? 'Internal Server Error' : err.message || 'Request failed.';
      return sendJson(res, status, { error: message }, extraHeaders);
    }
  };
}

function applyServerTimeouts(server) {
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

/**
 * Create the local HTTP server for Spin The Wheel.
 * @param {object} options
 */
export function createAppServer(options) {
  return applyServerTimeouts(http.createServer(createAppHandler(options)));
}

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveBundledPath(relativePath) {
  const candidates = [
    path.join(MODULE_ROOT, relativePath),
    path.resolve(process.cwd(), relativePath),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

/**
 * Resolve the persistent or serverless data directory safely.
 * On serverless hosts (Vercel/Lambda), a literal "." DATA_DIR resolves inside the
 * read-only bundle directory; fall back to os.tmpdir()/cinema-roulette instead.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveRuntimeDataDir(env = process.env) {
  const isServerless = Boolean(
    env.VERCEL || env.VERCEL_ENV || env.AWS_LAMBDA_FUNCTION_NAME,
  );
  const tmpDataDir = path.join(os.tmpdir(), 'cinema-roulette');
  const defaultDataDir = isServerless ? tmpDataDir : process.cwd();
  const rawDataDir = typeof env.DATA_DIR === 'string' ? env.DATA_DIR.trim() : '';
  if (!rawDataDir) {
    return defaultDataDir;
  }

  const resolvedDataDir = path.resolve(rawDataDir);
  if (
    isServerless &&
    (rawDataDir === '.' ||
      rawDataDir === './' ||
      resolvedDataDir === process.cwd() ||
      resolvedDataDir === MODULE_ROOT)
  ) {
    return tmpDataDir;
  }

  if (isServerless) {
    try {
      fs.mkdirSync(resolvedDataDir, { recursive: true });
      fs.accessSync(resolvedDataDir, fs.constants.W_OK);
    } catch {
      return tmpDataDir;
    }
  }

  return resolvedDataDir;
}

/**
 * Build a runtime request handler from environment variables (suitable for Node server & Vercel).
 */
export function createRuntimeHandler() {
  const dataDir = resolveRuntimeDataDir(process.env);
  const statePath = process.env.STATE_PATH
    ? path.resolve(process.env.STATE_PATH)
    : path.join(dataDir, 'state.json');
  const recommendationsPath = process.env.RECOMMENDATIONS_PATH
    ? path.resolve(process.env.RECOMMENDATIONS_PATH)
    : path.join(dataDir, 'recommendations.json');
  const sessionsDir = process.env.SESSIONS_DIR
    ? path.resolve(process.env.SESSIONS_DIR)
    : path.join(dataDir, 'sessions');

  const parsedAutofillLimit = Number(process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT);
  const autofillRateLimit =
    Number.isFinite(parsedAutofillLimit) && parsedAutofillLimit >= 1
      ? { maxAttempts: Math.floor(parsedAutofillLimit) }
      : undefined;

  return createAppHandler({
    catalogPath: resolveBundledPath('underrated_recommendations.txt'),
    statePath,
    recommendationsPath,
    sessionsDir,
    authSecret: process.env.SESSION_SECRET || undefined,
    publicDir: resolveBundledPath('public'),
    tmdbApiKey: process.env.TMDB_API_KEY || '',
    defaultWatchRegion: process.env.WATCH_REGION || 'US',
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-4-hydrogen',
    recommendationBatchQuota: process.env.RECOMMENDATION_BATCH_QUOTA,
    adminPin: process.env.ADMIN_PIN || '',
    upstashUrl: process.env.UPSTASH_REDIS_REST_URL || '',
    upstashToken: process.env.UPSTASH_REDIS_REST_TOKEN || '',
    keyPrefix: process.env.UPSTASH_KEY_PREFIX || undefined,
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseSecretKey: process.env.SUPABASE_SECRET_KEY || '',
    supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || '',
    supabaseKeyPrefix: process.env.SUPABASE_KEY_PREFIX || undefined,
    allowedOrigins: process.env.ALLOWED_ORIGINS || '',
    autofillRateLimit,
  });
}

function isDirectExecution() {
  if (!process.argv[1] || process.env.VERCEL || process.env.VERCEL_ENV) {
    return false;
  }
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

let lazyDefaultHandler;
export default async function defaultRequestHandler(req, res) {
  try {
    if (!lazyDefaultHandler) {
      lazyDefaultHandler = createRuntimeHandler();
    }
    return await lazyDefaultHandler(req, res);
  } catch (err) {
    console.error('Serverless handler error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Server initialization error.' }));
    }
  }
}

/**
 * Load a local .env file into targetEnv without overwriting variables already set.
 * @param {string} envPath
 * @param {Record<string, string | undefined>} [targetEnv]
 * @returns {boolean}
 */
export function loadLocalEnvFile(envPath, targetEnv = process.env) {
  let raw;
  try {
    raw = fs.readFileSync(envPath, 'utf8');
  } catch {
    return false;
  }

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (Object.prototype.hasOwnProperty.call(targetEnv, key) && targetEnv[key] !== undefined) {
      continue;
    }

    let val = withoutExport.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    targetEnv[key] = val;
  }

  return true;
}

if (isDirectExecution()) {
  loadLocalEnvFile(resolveBundledPath('.env'));
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const server = applyServerTimeouts(http.createServer(createRuntimeHandler()));

  server.listen(port, host, () => {
    console.log(`Spin The Wheel server running at http://${host}:${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
