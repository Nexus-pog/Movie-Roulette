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
  VALID_TYPES,
} from './recommendations.js';
import {
  createAutofillRateLimiter,
  createGeminiAutofillService,
} from './geminiAutofill.js';
import { createGeminiMoodService } from './geminiMood.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const MAX_BODY_BYTES = 64 * 1024;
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
};

const STATIC_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://image.tmdb.org; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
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
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function getClientIp(req) {
  if (shouldTrustProxy()) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim().length > 0) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) {
        return parts[parts.length - 1];
      }
    }
  }
  return req.socket?.remoteAddress || '127.0.0.1';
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
    if (isPlainObject(req.body)) return req.body;
    if (typeof req.body === 'string') {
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
      return parsed;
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
  return parsed;
}

function createAdminPinLimiter({ maxFailures = 10, windowMs = 10 * 60 * 1000 } = {}) {
  const failuresByKey = new Map();
  const MAX_KEYS = 2000;

  function prune(key, nowMs) {
    const cutoff = nowMs - windowMs;
    const recent = (failuresByKey.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      failuresByKey.delete(key);
      failuresByKey.set(key, recent);
    } else {
      failuresByKey.delete(key);
    }
    while (failuresByKey.size > MAX_KEYS) {
      const oldestKey = failuresByKey.keys().next().value;
      failuresByKey.delete(oldestKey);
    }
    return recent;
  }

  function checkBlocked(clientKey, nowMs = Date.now()) {
    const key = String(clientKey || 'unknown');
    const recent = prune(key, nowMs);
    if (recent.length >= maxFailures) {
      const retryAfterMs = Math.max(1000, windowMs - (nowMs - recent[0]));
      return { blocked: true, retryAfterMs };
    }
    return { blocked: false, retryAfterMs: 0 };
  }

  function recordFailure(clientKey, nowMs = Date.now()) {
    const key = String(clientKey || 'unknown');
    const recent = prune(key, nowMs);
    recent.push(nowMs);
    failuresByKey.delete(key);
    failuresByKey.set(key, recent);
  }

  return { checkBlocked, recordFailure };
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
 *   storage?: object,
 *   loginRateLimit?: { maxAttempts?: number, windowMs?: number },
 *   autofillRateLimit?: { maxAttempts?: number, windowMs?: number },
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
  storage,
  loginRateLimit,
  autofillRateLimit,
  watchProviderService,
  geminiAutofillService,
  geminiMoodService,
}) {
  const catalog = parseRecommendations(catalogPath);
  const resolvedPublicDir = path.resolve(publicDir);
  const resolvedRecommendationsPath =
    recommendationsPath ||
    path.join(path.dirname(path.resolve(statePath)), 'recommendations.json');
  const resolvedSessionsDir =
    sessionsDir || path.join(path.dirname(path.resolve(statePath)), 'sessions');
  const store =
    storage ||
    createStorageAdapter({
      statePath,
      recommendationsPath: resolvedRecommendationsPath,
      sessionsDir: resolvedSessionsDir,
      upstashUrl,
      upstashToken,
      keyPrefix,
    });
  const sessionManager = createSessionManager({
    sessionsDir: resolvedSessionsDir,
    authSecret,
    loginRateLimit,
    storage: store,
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
  const autofillLimiter = createAutofillRateLimiter(autofillRateLimit);
  const cleanAdminPin = typeof adminPin === 'string' ? adminPin.trim() : '';
  const adminPinLimiter = createAdminPinLimiter();

  function requireAdminPin(req, res, body, now) {
    if (!cleanAdminPin) return true;
    const clientIp = getClientIp(req);
    const gate = adminPinLimiter.checkBlocked(clientIp, now);
    if (gate.blocked) {
      sendJson(
        res,
        429,
        { error: 'Too many failed moderator PIN attempts. Please wait a few minutes.' },
        { 'Retry-After': String(Math.ceil(gate.retryAfterMs / 1000)) },
      );
      return false;
    }
    const headerPin =
      typeof req.headers?.['x-admin-pin'] === 'string' ? req.headers['x-admin-pin'] : '';
    const candidate = typeof body?.pin === 'string' ? body.pin : headerPin;
    if (!isPinMatch(candidate, cleanAdminPin)) {
      adminPinLimiter.recordFailure(clientIp, now);
      sendJson(res, 403, { error: 'Moderator PIN required or incorrect.' });
      return false;
    }
    return true;
  }

  let legacyStateLock = Promise.resolve();
  function serializeLegacyState(fn) {
    const run = legacyStateLock.then(fn, fn);
    legacyStateLock = run.then(
      () => {},
      () => {},
    );
    return run;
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

  function updateLegacyStateCas(nowMs, buildOutcome) {
    return serializeLegacyState(() =>
      store.updateState((current) => {
        const rec = reconcileExpired(current, nowMs);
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

  function getFreshState(nowMs = Date.now()) {
    return updateLegacyStateCas(nowMs, (state) => ({
      changed: false,
      next: state,
      value: state,
    }));
  }

  async function requireAuthSession(req, res, now) {
    const session = await sessionManager.authenticateRequest(req, now);
    if (!session) {
      sendJson(res, 401, { error: 'Authentication required.' });
      return null;
    }
    return session;
  }

  async function handleSessionItemMutation(req, res, buildMutator) {
    requireJsonContentType(req);
    const now = Date.now();
    const session = await requireAuthSession(req, res, now);
    if (!session) return;

    const body = await readJsonBody(req);
    const { effectiveCatalog } = await getFreshRecommendationsContext(now);
    if (typeof body.id !== 'string' || !effectiveCatalog.allItemsById.has(body.id)) {
      return sendJson(res, 400, { error: 'Invalid title id.' });
    }

    const updatedSession = await sessionManager.mutateSessionState(
      session.id,
      buildMutator(body, now),
      now,
    );
    return sendJson(res, 200, { session: updatedSession, serverNow: now });
  }

  return async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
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

      if (req.method === 'GET' && (pathname === '/healthz' || pathname === '/api/health')) {
        return sendJson(res, 200, {
          ok: true,
          catalogCount: catalog.items.length,
          storageBackend: store.backend,
          serverNow: Date.now(),
        });
      }

      if (req.method === 'GET' && pathname === '/api/catalog') {
        const now = Date.now();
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
          return sendJson(res, 400, { error: 'Describe a mood in 3–240 characters.' });
        }
        if (body.filters !== undefined && !isPlainObject(body.filters)) {
          return sendJson(res, 400, { error: 'Invalid filters object.' });
        }
        if (
          body.excludeIds !== undefined &&
          (!Array.isArray(body.excludeIds) || body.excludeIds.some((id) => typeof id !== 'string'))
        ) {
          return sendJson(res, 400, { error: 'Invalid excludeIds array.' });
        }
        validateSpinFilters(body.filters);

        const now = Date.now();
        if (!moodService.isConfigured()) {
          return sendJson(res, 200, {
            available: false,
            failed: false,
            reason: 'not_configured',
            rationale: '',
            items: [],
            mood: cleanMood,
            serverNow: now,
          });
        }

        const limitCheck = autofillLimiter.checkAndRecord(getClientIp(req), now);
        if (!limitCheck.allowed) {
          return sendJson(
            res,
            429,
            { error: 'Too many Gemini requests. Please wait a moment and try again.' },
            { 'Retry-After': String(Math.ceil(limitCheck.retryAfterMs / 1000)) },
          );
        }

        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        const excluded = new Set(Array.isArray(body.excludeIds) ? body.excludeIds : []);
        const session = await sessionManager.authenticateRequest(req, now);
        if (session) {
          for (const e of session.activeQueue || []) excluded.add(e.id);
          for (const e of session.archived || []) excluded.add(e.id);
        }
        const eligible = getEligiblePool(effectiveCatalog, body.filters, excluded);
        if (eligible.length === 0) {
          return sendJson(res, 400, { error: getEmptySpinMessage(body.filters, effectiveCatalog) });
        }

        const result = await moodService.recommendMoodWheel({
          mood: cleanMood,
          count: body.count,
          candidates: eligible,
        });
        return sendJson(res, 200, {
          ...result,
          mood: cleanMood,
          serverNow: now,
        });
      }

      if (req.method === 'GET' && pathname === '/api/recommendations') {
        const now = Date.now();
        const { recState, meta } = await getFreshRecommendationsContext(now);
        return sendJson(res, 200, {
          ...recState,
          quota: meta.quota,
          nextSyncAt: meta.nextSyncAt,
          geminiConfigured: autofillService.isConfigured(),
          adminPinRequired: Boolean(cleanAdminPin),
          serverNow: now,
        });
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/autofill') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const rawTitle =
          typeof body.title === 'string'
            ? body.title
                .replace(/[\r\n\t]+/g, ' ')
                .replace(/[\u0000-\u001f\u007f]/g, '')
                .trim()
            : '';
        if (!rawTitle || rawTitle.length > 120) {
          return sendJson(res, 400, { error: 'Title is required (1–120 characters).' });
        }
        const yearHint = typeof body.yearHint === 'string' ? body.yearHint.trim().slice(0, 24) : '';
        const typeHint =
          typeof body.typeHint === 'string' && VALID_TYPES.includes(body.typeHint)
            ? body.typeHint
            : 'movie';

        const now = Date.now();
        const limitCheck = autofillLimiter.checkAndRecord(getClientIp(req), now);
        if (!limitCheck.allowed) {
          return sendJson(
            res,
            429,
            { error: 'Too many auto-fill requests. Please wait a moment and try again.' },
            { 'Retry-After': String(Math.ceil(limitCheck.retryAfterMs / 1000)) },
          );
        }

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
        return sendJson(res, 200, { ...result, duplicateStatus, serverNow: now });
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/check-duplicate') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        if (typeof body.title !== 'string') {
          return sendJson(res, 400, { error: 'Title must be a string.' });
        }
        const now = Date.now();
        const { recState } = await getFreshRecommendationsContext(now);
        const duplicateStatus = checkRecommendationDuplicate(
          { title: body.title, year: typeof body.year === 'string' ? body.year : '' },
          recState,
          catalog,
        );
        return sendJson(res, 200, { duplicateStatus, serverNow: now });
      }

      if (req.method === 'POST' && pathname === '/api/recommendations') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const now = Date.now();
        const outcome = await updateRecommendationsCas(now, (recState) => {
          const added = addPendingRecommendation(recState, body, catalog, now, batchQuota);
          const meta = buildRecommendationsMeta(added.state, batchQuota, now);
          return {
            changed: true,
            next: added.state,
            value: {
              accepted: added.accepted,
              autoSynced: added.autoSynced,
              duplicateOfCatalog: added.duplicateOfCatalog,
              state: added.state,
              catalogMeta: meta,
            },
          };
        });
        return sendJson(res, 201, { ...outcome, serverNow: now });
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/vote') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const hasPendingId = typeof body.pendingId === 'string' && body.pendingId.trim().length > 0;
        const hasId = typeof body.id === 'string' && body.id.trim().length > 0;
        if (!hasPendingId && !hasId) {
          return sendJson(res, 400, { error: 'Provide pendingId or id to vote.' });
        }
        const now = Date.now();
        const outcome = await updateRecommendationsCas(now, (recState) => {
          const voted = voteRecommendation(
            recState,
            { pendingId: body.pendingId, id: body.id },
            typeof body.voterName === 'string' ? body.voterName : 'Friend',
          );
          const meta = buildRecommendationsMeta(voted.state, batchQuota, now);
          return {
            changed: !voted.alreadyVoted,
            next: voted.state,
            value: {
              voted: !voted.alreadyVoted,
              alreadyVoted: voted.alreadyVoted,
              kind: voted.kind,
              entry: voted.entry,
              state: voted.state,
              catalogMeta: meta,
            },
          };
        });
        return sendJson(res, 200, { ...outcome, serverNow: now });
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/verify-pin') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const now = Date.now();
        if (!requireAdminPin(req, res, body, now)) return;
        return sendJson(res, 200, {
          ok: true,
          required: Boolean(cleanAdminPin),
          serverNow: now,
        });
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/sync') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const now = Date.now();
        if (!requireAdminPin(req, res, body, now)) return;
        const outcome = await serializeRecommendationsState(() =>
          store.updateRecommendations((loaded) => {
            const synced = applyBatchSync(loaded, catalog, now);
            const meta = buildRecommendationsMeta(synced.state, batchQuota, now);
            return {
              changed: synced.changed,
              next: synced.state,
              value: {
                syncedCount: synced.syncedCount,
                state: synced.state,
                catalogMeta: meta,
              },
            };
          }),
        );
        return sendJson(res, 200, { ...outcome, serverNow: now });
      }

      if (req.method === 'POST' && pathname === '/api/recommendations/remove') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const hasPendingId = typeof body.pendingId === 'string' && body.pendingId.trim().length > 0;
        const hasId = typeof body.id === 'string' && body.id.trim().length > 0;
        if (!hasPendingId && !hasId) {
          return sendJson(res, 400, { error: 'Provide pendingId or id to remove.' });
        }
        const now = Date.now();
        if (!requireAdminPin(req, res, body, now)) return;
        const outcome = await updateRecommendationsCas(now, (recState) => {
          const rem = removeRecommendation(recState, { pendingId: body.pendingId, id: body.id });
          if (!rem.removed) return null;
          const meta = buildRecommendationsMeta(rem.state, batchQuota, now);
          return {
            changed: true,
            next: rem.state,
            value: { removed: true, state: rem.state, catalogMeta: meta },
          };
        });
        if (!outcome) {
          return sendJson(res, 404, { error: 'Recommendation not found.' });
        }
        return sendJson(res, 200, { ...outcome, serverNow: now });
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        const now = Date.now();
        const state = await getFreshState(now);
        return sendJson(res, 200, { ...state, serverNow: now });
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
        if (
          body.excludeIds !== undefined
          && (!Array.isArray(body.excludeIds) || body.excludeIds.some((id) => typeof id !== 'string'))
        ) {
          return sendJson(res, 400, { error: 'Invalid excludeIds array.' });
        }

        const now = Date.now();
        const isStateless = body.stateless === true;
        const callerExcluded = Array.isArray(body.excludeIds) ? body.excludeIds : [];
        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        if (isStateless) {
          const selected = pickRandomEligibleTitle(effectiveCatalog, body.filters, new Set(callerExcluded));
          if (!selected) {
            return sendJson(res, 400, { error: getEmptySpinMessage(body.filters, effectiveCatalog) });
          }
          return sendJson(res, 200, {
            selected,
            stateless: true,
            serverNow: now,
          });
        }

        const result = await updateLegacyStateCas(now, (currentState) => {
          const excluded = new Set([
            ...currentState.activeQueue.map((e) => e.id),
            ...currentState.archived.map((e) => e.id),
            ...callerExcluded,
          ]);
          const selected = pickRandomEligibleTitle(effectiveCatalog, body.filters, excluded);
          if (!selected) return null;
          const nextState = addSelection(currentState, selected.id, now);
          return {
            changed: true,
            next: nextState,
            value: { selected, state: { ...nextState, serverNow: now } },
          };
        });

        if (!result) {
          return sendJson(res, 400, { error: getEmptySpinMessage(body.filters, effectiveCatalog) });
        }
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/restore') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const now = Date.now();
        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        if (typeof body.id !== 'string' || !effectiveCatalog.allItemsById.has(body.id)) {
          return sendJson(res, 400, { error: 'Invalid title id.' });
        }
        const nextState = await updateLegacyStateCas(now, (currentState) => {
          const updated = restoreItem(currentState, body.id);
          return { changed: true, next: updated, value: updated };
        });
        return sendJson(res, 200, { ...nextState, serverNow: now });
      }

      if (req.method === 'POST' && pathname === '/api/archive-now') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const now = Date.now();
        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        if (typeof body.id !== 'string' || !effectiveCatalog.allItemsById.has(body.id)) {
          return sendJson(res, 400, { error: 'Invalid title id.' });
        }
        const nextState = await updateLegacyStateCas(now, (currentState) => {
          const updated = archiveNow(currentState, body.id, now);
          return { changed: true, next: updated, value: updated };
        });
        return sendJson(res, 200, { ...nextState, serverNow: now });
      }

      if (req.method === 'GET' && pathname === '/api/sessions/me') {
        const now = Date.now();
        const session = await sessionManager.authenticateRequest(req, now);
        return sendJson(res, 200, {
          authenticated: Boolean(session),
          session: session || null,
          serverNow: now,
        });
      }

      if (req.method === 'POST' && pathname === '/api/sessions/register') {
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
          { authenticated: true, session, serverNow: now },
          { 'Set-Cookie': cookieHeader },
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/login') {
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
          { authenticated: true, session, serverNow: now },
          { 'Set-Cookie': cookieHeader },
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/logout') {
        requireJsonContentType(req);
        await readJsonBody(req);
        const now = Date.now();
        const active = await sessionManager.authenticateRequest(req, now);
        if (active) {
          await sessionManager.revokeSessionTokens(active.id);
        }
        return sendJson(
          res,
          200,
          { authenticated: false, session: null, serverNow: now },
          { 'Set-Cookie': sessionManager.buildLogoutCookieHeader(isSecureRequest(req)) },
        );
      }

      if (req.method === 'POST' && pathname === '/api/sessions/spin') {
        requireJsonContentType(req);
        const now = Date.now();
        const session = await requireAuthSession(req, res, now);
        if (!session) return;

        const body = await readJsonBody(req);
        if (body.filters !== undefined && !isPlainObject(body.filters)) {
          return sendJson(res, 400, { error: 'Invalid filters object.' });
        }

        const { effectiveCatalog } = await getFreshRecommendationsContext(now);
        let selected = null;
        const updatedSession = await sessionManager.mutateSessionState(
          session.id,
          (currentState) => {
            const excluded = new Set([
              ...currentState.activeQueue.map((e) => e.id),
              ...currentState.archived.map((e) => e.id),
            ]);
            const picked = pickRandomEligibleTitle(effectiveCatalog, body.filters, excluded);
            if (!picked) {
              const err = new Error(getEmptySpinMessage(body.filters, effectiveCatalog));
              err.statusCode = 400;
              throw err;
            }
            selected = picked;
            return addSelection(currentState, picked.id, now);
          },
          now,
        );
        return sendJson(res, 200, { selected, session: updatedSession, serverNow: now });
      }

      if (req.method === 'POST' && pathname === '/api/sessions/select') {
        return await handleSessionItemMutation(req, res, (body, now) => (st) => addSelection(st, body.id, now));
      }

      if (req.method === 'POST' && pathname === '/api/sessions/archive-now') {
        return await handleSessionItemMutation(req, res, (body, now) => {
          const hasRatingPayload = body.rating !== undefined || body.note !== undefined;
          const ratingPayload = hasRatingPayload ? { rating: body.rating, note: body.note } : null;
          return (st) => archiveNow(st, body.id, now, ratingPayload);
        });
      }

      if (req.method === 'POST' && pathname === '/api/sessions/restore') {
        return await handleSessionItemMutation(req, res, (body) => (st) => restoreItem(st, body.id));
      }

      if (req.method === 'POST' && pathname === '/api/sessions/rate') {
        return await handleSessionItemMutation(
          req,
          res,
          (body, now) => (st) => rateArchivedItem(st, body.id, { rating: body.rating, note: body.note }, now),
        );
      }

      if (req.method === 'GET' && pathname === '/api/where-to-watch') {
        const id = reqUrl.searchParams.get('id');
        const { effectiveCatalog } = await getFreshRecommendationsContext(Date.now());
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
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
            'Content-Security-Policy': STATIC_CSP,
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
      const message = status >= 500 ? 'Internal Server Error' : err.message || 'Request failed.';
      return sendJson(res, status, { error: message });
    }
  };
}

/**
 * Create the local HTTP server for Spin The Wheel.
 * @param {object} options
 */
export function createAppServer(options) {
  return http.createServer(createAppHandler(options));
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
  const server = http.createServer(createRuntimeHandler());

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
