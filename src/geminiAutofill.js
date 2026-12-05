import { VALID_TYPES, VALID_TIERS } from './recommendations.js';
import {
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_FALLBACK_MODELS,
  DEFAULT_TIMEOUT_MS,
  createGeminiClient,
  sanitizeField,
} from './geminiClient.js';

const MAX_LIMITER_KEYS = 2000;

function buildAutofillPrompt({ title, yearHint, typeHint, subcategories }) {
  const safeTitle = sanitizeField(title, 120);
  const safeYear = sanitizeField(yearHint, 24);
  const safeType = VALID_TYPES.includes(typeHint) ? typeHint : '';
  const subSample =
    Array.isArray(subcategories) && subcategories.length > 0
      ? `Prefer the closest subcategory from this list if one fits well, otherwise provide a short 1-3 word genre name:\n${subcategories.slice(0, 60).join(' | ')}`
      : 'Provide a concise 1-3 word genre/subcategory name.';

  return [
    'Identify the exact film, series, anime, or documentary requested below and return verified catalog metadata.',
    `Requested title: ${safeTitle}`,
    safeYear ? `Optional year hint: ${safeYear}` : null,
    safeType ? `Expected media type hint: ${safeType}` : null,
    'Rules:',
    '- If no real released title matches the request with reasonable certainty, set found=false.',
    '- Write synopsis as 1–2 spoiler-free descriptive sentences (max 280 chars) in an editorial screening-program tone.',
    '- Set type to one of: movie, tv, anime_series, anime_movie, other.',
    '- Set tier to "underrated" for cult/indie/lesser-known picks or "essential" for widely acclaimed classics/hits.',
    '- Include original language and "(English Subtitles)" when non-English, or "English".',
    subSample,
  ]
    .filter(Boolean)
    .join('\n');
}

const AUTOFILL_RESPONSE_FORMAT = {
  type: 'text',
  mime_type: 'application/json',
  schema: {
    type: 'object',
    properties: {
      found: { type: 'boolean', description: 'True if a real title matches the query.' },
      title: { type: 'string', description: 'Canonical release title.' },
      year: { type: 'string', description: 'Release year or YYYY-YYYY span.' },
      language: { type: 'string', description: 'Primary spoken language(s).' },
      type: {
        type: 'string',
        enum: ['movie', 'tv', 'anime_series', 'anime_movie', 'other'],
      },
      tier: {
        type: 'string',
        enum: ['underrated', 'essential'],
      },
      subcategory: { type: 'string', description: 'Matching or concise genre subcategory.' },
      synopsis: { type: 'string', description: 'Spoiler-free 1-2 sentence synopsis.' },
    },
    required: ['found', 'title', 'year', 'language', 'type', 'tier', 'subcategory', 'synopsis'],
  },
};

/**
 * Sliding-window per-IP rate limiter for Gemini requests.
 * @param {{ maxAttempts?: number, windowMs?: number }} [options]
 */
export function createAutofillRateLimiter({
  maxAttempts = 20,
  windowMs = 10 * 60 * 1000,
} = {}) {
  const limit = Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : 20;
  const windowDuration = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 10 * 60 * 1000;
  const attemptsByKey = new Map();

  function checkAndRecord(clientKey, nowMs = Date.now()) {
    const key = String(clientKey || 'unknown');
    const cutoff = nowMs - windowDuration;
    const prev = (attemptsByKey.get(key) || []).filter((ts) => ts > cutoff);

    if (prev.length >= limit) {
      attemptsByKey.delete(key);
      attemptsByKey.set(key, prev);
      const oldest = prev[0];
      return {
        allowed: false,
        retryAfterMs: Math.max(1000, oldest + windowDuration - nowMs),
      };
    }

    prev.push(nowMs);
    if (attemptsByKey.has(key)) {
      attemptsByKey.delete(key);
    }
    while (attemptsByKey.size >= MAX_LIMITER_KEYS) {
      const oldestKey = attemptsByKey.keys().next().value;
      attemptsByKey.delete(oldestKey);
    }
    attemptsByKey.set(key, prev);
    return { allowed: true, retryAfterMs: 0 };
  }

  return { checkAndRecord };
}

/**
 * Create a zero-dependency Google Gemini Interactions API metadata autofill service.
 * @param {object} [options]
 */
export function createGeminiAutofillService({
  apiKey = '',
  model = DEFAULT_GEMINI_MODEL,
  fallbackModels = DEFAULT_FALLBACK_MODELS,
  apiBaseUrl = DEFAULT_GEMINI_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  subcategories = [],
} = {}) {
  const client = createGeminiClient({
    apiKey,
    model,
    fallbackModels,
    apiBaseUrl,
    fetchImpl,
    timeoutMs,
  });

  async function autofillTitle({ title, yearHint = '', typeHint = 'movie' } = {}) {
    const prompt = buildAutofillPrompt({ title, yearHint, typeHint, subcategories });
    const response = await client.requestStructuredJson({
      prompt,
      responseFormat: AUTOFILL_RESPONSE_FORMAT,
    });

    if (!response.available) {
      return {
        available: false,
        found: false,
        failed: false,
        reason: 'not_configured',
        draft: null,
      };
    }

    if (!response.ok || !response.parsed) {
      return {
        available: true,
        found: false,
        failed: true,
        reason: response.reason || 'request_failed',
        draft: null,
      };
    }

    const parsed = response.parsed;
    if (parsed.found === false) {
      return {
        available: true,
        found: false,
        failed: false,
        reason: 'not_found',
        draft: null,
      };
    }

    const resolvedTitle = sanitizeField(parsed.title, 120) || sanitizeField(title, 120);
    const resolvedYear = sanitizeField(parsed.year, 24) || sanitizeField(yearHint, 24);
    const resolvedSynopsis = sanitizeField(parsed.synopsis, 300);
    if (!resolvedTitle || !resolvedSynopsis) {
      return {
        available: true,
        found: false,
        failed: true,
        reason: 'incomplete_metadata',
        draft: null,
      };
    }

    const fallbackType = VALID_TYPES.includes(typeHint) ? typeHint : 'movie';
    return {
      available: true,
      found: true,
      failed: false,
      reason: null,
      draft: {
        title: resolvedTitle,
        year: resolvedYear,
        language: sanitizeField(parsed.language, 60) || 'English',
        type: VALID_TYPES.includes(parsed.type) ? parsed.type : fallbackType,
        tier: VALID_TIERS.includes(parsed.tier) ? parsed.tier : 'underrated',
        subcategory: sanitizeField(parsed.subcategory, 80) || 'Friend Recommendations',
        synopsis: resolvedSynopsis,
      },
    };
  }

  return {
    isConfigured: client.isConfigured,
    autofillTitle,
  };
}
