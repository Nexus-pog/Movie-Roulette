export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_FALLBACK_MODELS = ['gemini-3.5-flash-lite'];
export const DEFAULT_TIMEOUT_MS = 10_000;

const TRANSIENT_STATUS_CODES = new Set([429, 502, 503, 504]);
const API_REVISION = '2026-05-20';

/**
 * Normalize control characters and whitespace cleanly without gluing multi-line text.
 * @param {unknown} value
 * @param {number} maxLen
 */
export function sanitizeField(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Strip optional markdown code fences wrapping JSON output.
 * @param {unknown} text
 */
export function stripMarkdownCodeFence(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Extract generated text payload from Google Gemini v1 Interactions API responses.
 * @param {unknown} data
 */
export function extractInteractionOutputText(data) {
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

/**
 * Create a shared zero-dependency Gemini Interactions API v1 client with model fallback.
 * @param {object} [options]
 */
export function createGeminiClient({
  apiKey = '',
  model = DEFAULT_GEMINI_MODEL,
  fallbackModels = DEFAULT_FALLBACK_MODELS,
  apiBaseUrl = DEFAULT_GEMINI_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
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

  async function requestSingleModel(targetModel, prompt, responseFormat) {
    const endpoint = `${cleanBaseUrl}/v1/interactions`;
    const payload = {
      model: targetModel,
      store: false,
      generation_config: {
        thinking_level: 'low',
      },
      input: prompt,
      response_format: responseFormat,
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
          available: true,
          ok: false,
          reason: `gemini_http_${status}`,
          parsed: null,
        };
      }

      const data = await res.json();
      const rawText = extractInteractionOutputText(data);
      if (!rawText) {
        return {
          retryable: false,
          available: true,
          ok: false,
          reason: 'empty_response',
          parsed: null,
        };
      }

      let parsed;
      try {
        parsed = JSON.parse(stripMarkdownCodeFence(rawText));
      } catch {
        return {
          retryable: false,
          available: true,
          ok: false,
          reason: 'invalid_json_shape',
          parsed: null,
        };
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          retryable: false,
          available: true,
          ok: false,
          reason: 'invalid_json_shape',
          parsed: null,
        };
      }

      return {
        retryable: false,
        available: true,
        ok: true,
        reason: null,
        parsed,
      };
    } catch {
      return {
        retryable: true,
        available: true,
        ok: false,
        reason: 'request_failed',
        parsed: null,
      };
    }
  }

  async function requestStructuredJson({ prompt, responseFormat }) {
    if (!isConfigured()) {
      return {
        available: false,
        ok: false,
        reason: 'not_configured',
        parsed: null,
      };
    }

    let lastAttempt = null;
    for (let i = 0; i < candidateModels.length; i += 1) {
      const attempt = await requestSingleModel(candidateModels[i], prompt, responseFormat);
      lastAttempt = attempt;
      if (!attempt.retryable) {
        return {
          available: true,
          ok: attempt.ok,
          reason: attempt.reason,
          parsed: attempt.parsed,
        };
      }
    }

    return {
      available: true,
      ok: Boolean(lastAttempt?.ok),
      reason: lastAttempt?.reason || 'request_failed',
      parsed: lastAttempt?.parsed || null,
    };
  }

  return {
    isConfigured,
    requestStructuredJson,
  };
}
