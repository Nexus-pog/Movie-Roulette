import { VALID_TYPES, VALID_TIERS } from './recommendations.js';

const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const DEFAULT_FALLBACK_MODELS = ['gemini-3.5-flash-lite'];
const TRANSIENT_STATUS_CODES = new Set([429, 502, 503, 504]);
const DEFAULT_TIMEOUT_MS = 10_000;
const API_REVISION = '2026-05-20';
const MAX_LIMITER_KEYS = 2000;

function sanitizeField(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function stripMarkdownCodeFence(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function extractInteractionOutputText(data) {
  if (!data || typeof data !== 'object') return '';

  if (Array.isArray(data.steps)) {
    for (let i = data.steps.length - 1; i >= 0; i -= 1) {
      const step = data.steps[i];
      if (!step || step.type !== 'model_output' || !Array.isArray(step.content)) continue;
      const chunks = step.content
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text);
      if (chunks.length > 0) {
        return chunks.join('');
      }
    }
  }

  if (Array.isArray(data.outputs)) {
    const chunks = data.outputs
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text);
    if (chunks.length > 0) {
      return chunks.join('');
    }
  }

  return '';
}

function buildAutofillPrompt({ title, yearHint, typeHint, subcategories }) {
  const safeTitle = sanitizeField(title, 120);
  const safeYear = sanitizeField(yearHint, 24);
  const safeType = VALID_TYPES.includes(typeHint) ? typeHint : '';
  const subSample = Array.isArray(subcategories) && subcategories.length > 0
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
 * Sliding-window per-IP rate limiter for Gemini autofill requests.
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
  const cleanApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const cleanModel = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_GEMINI_MODEL;
  const candidateModels = Array.from(
    new Set([
      cleanModel,
      ...(Array.isArray(fallbackModels) ? fallbackModels : [])
        .map((m) => (typeof m === 'string' ? m.trim() : ''))
        .filter(Boolean),
    ]),
  );
  const cleanBaseUrl = String(apiBaseUrl || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');

  function isConfigured() {
    return cleanApiKey.length > 0;
  }

  async function requestModelAutofill(targetModel, prompt, { title, yearHint, typeHint }) {
    const endpoint = `${cleanBaseUrl}/v1/interactions`;
    const payload = {
      model: targetModel,
      store: false,
      generation_config: {
        thinking_level: 'low',
      },
      input: prompt,
      response_format: AUTOFILL_RESPONSE_FORMAT,
    };

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanApiKey,
          'Api-Revision': API_REVISION,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res || !res.ok) {
        const status = res?.status || 'error';
        return {
          retryable: TRANSIENT_STATUS_CODES.has(res?.status),
          result: {
            available: true,
            found: false,
            failed: true,
            reason: `gemini_http_${status}`,
            draft: null,
          },
        };
      }

      const data = await res.json();
      const rawText = extractInteractionOutputText(data);
      if (!rawText) {
        return {
          retryable: false,
          result: {
            available: true,
            found: false,
            failed: true,
            reason: 'empty_response',
            draft: null,
          },
        };
      }

      const parsed = JSON.parse(stripMarkdownCodeFence(rawText));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          retryable: false,
          result: {
            available: true,
            found: false,
            failed: true,
            reason: 'invalid_json_shape',
            draft: null,
          },
        };
      }

      if (parsed.found === false) {
        return {
          retryable: false,
          result: {
            available: true,
            found: false,
            failed: false,
            reason: 'not_found',
            draft: null,
          },
        };
      }

      const resolvedTitle = sanitizeField(parsed.title, 120) || sanitizeField(title, 120);
      const resolvedYear = sanitizeField(parsed.year, 24) || sanitizeField(yearHint, 24);
      const resolvedSynopsis = sanitizeField(parsed.synopsis, 300);
      if (!resolvedTitle || !resolvedSynopsis) {
        return {
          retryable: false,
          result: {
            available: true,
            found: false,
            failed: true,
            reason: 'incomplete_metadata',
            draft: null,
          },
        };
      }

      const fallbackType = VALID_TYPES.includes(typeHint) ? typeHint : 'movie';
      return {
        retryable: false,
        result: {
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
        },
      };
    } catch {
      return {
        retryable: true,
        result: {
          available: true,
          found: false,
          failed: true,
          reason: 'request_failed',
          draft: null,
        },
      };
    }
  }

  async function autofillTitle({ title, yearHint = '', typeHint = 'movie' } = {}) {
    if (!isConfigured()) {
      return {
        available: false,
        found: false,
        failed: false,
        reason: 'not_configured',
        draft: null,
      };
    }

    const prompt = buildAutofillPrompt({ title, yearHint, typeHint, subcategories });
    let lastResult = null;
    for (let i = 0; i < candidateModels.length; i += 1) {
      const attempt = await requestModelAutofill(candidateModels[i], prompt, {
        title,
        yearHint,
        typeHint,
      });
      lastResult = attempt.result;
      if (!attempt.retryable) {
        return lastResult;
      }
    }

    return (
      lastResult || {
        available: true,
        found: false,
        failed: true,
        reason: 'request_failed',
        draft: null,
      }
    );
  }

  return {
    isConfigured,
    autofillTitle,
  };
}
