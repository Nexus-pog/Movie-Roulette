import {
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_FALLBACK_MODELS,
  DEFAULT_TIMEOUT_MS,
  createGeminiClient,
  sanitizeField,
} from './geminiClient.js';

const MAX_CANDIDATES_IN_PROMPT = 120;
const MIN_MOOD_PICKS = 4;
const MAX_MOOD_PICKS = 24;

function clampMoodCount(raw) {
  const num = Number.parseInt(String(raw ?? 8), 10);
  if (!Number.isFinite(num)) return 8;
  return Math.max(MIN_MOOD_PICKS, Math.min(MAX_MOOD_PICKS, num));
}

function selectPromptCandidates(mood, candidates) {
  if (!Array.isArray(candidates) || candidates.length <= MAX_CANDIDATES_IN_PROMPT) {
    return Array.isArray(candidates) ? candidates : [];
  }

  const tokens = sanitizeField(mood, 240)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

  const scored = candidates.map((item, idx) => {
    const hay = `${item.title || ''} ${item.subcategory || ''} ${item.synopsis || ''} ${item.language || ''}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (hay.includes(token)) score += 1;
    }
    return { item, score, idx };
  });

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  const topMatchedCount = Math.min(80, scored.filter((s) => s.score > 0).length);
  const picked = scored.slice(0, topMatchedCount).map((s) => s.item);
  const usedIds = new Set(picked.map((x) => x.id));

  const remaining = candidates.filter((item) => !usedIds.has(item.id));
  const needed = MAX_CANDIDATES_IN_PROMPT - picked.length;
  if (needed > 0 && remaining.length > 0) {
    const step = Math.max(1, remaining.length / needed);
    for (let i = 0; picked.length < MAX_CANDIDATES_IN_PROMPT && i * step < remaining.length; i += 1) {
      const candidate = remaining[Math.floor(i * step)];
      if (candidate && !usedIds.has(candidate.id)) {
        usedIds.add(candidate.id);
        picked.push(candidate);
      }
    }
  }
  return picked.slice(0, MAX_CANDIDATES_IN_PROMPT);
}

const MOOD_RESPONSE_FORMAT = {
  type: 'text',
  mime_type: 'application/json',
  schema: {
    type: 'object',
    properties: {
      rationale: {
        type: 'string',
        description: 'Brief 1-sentence programming note explaining how these picks fit the mood.',
      },
      selectedIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Exact catalog IDs from the supplied candidate list.',
      },
    },
    required: ['rationale', 'selectedIds'],
  },
};

/**
 * Create a Gemini-powered AI Mood Wheel selector grounded strictly in catalog candidates.
 * @param {object} [options]
 */
export function createGeminiMoodService({
  apiKey = '',
  model = DEFAULT_GEMINI_MODEL,
  fallbackModels = DEFAULT_FALLBACK_MODELS,
  apiBaseUrl = DEFAULT_GEMINI_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const client = createGeminiClient({
    apiKey,
    model,
    fallbackModels,
    apiBaseUrl,
    fetchImpl,
    timeoutMs,
  });

  async function recommendMoodWheel({ mood, count = 8, candidates = [] } = {}) {
    if (!client.isConfigured()) {
      return {
        available: false,
        failed: false,
        reason: 'not_configured',
        rationale: '',
        items: [],
      };
    }

    const cleanMood = sanitizeField(mood, 240);
    if (!cleanMood) {
      return {
        available: true,
        failed: true,
        reason: 'invalid_mood',
        rationale: '',
        items: [],
      };
    }

    if (!Array.isArray(candidates) || candidates.length === 0) {
      return {
        available: true,
        failed: true,
        reason: 'empty_pool',
        rationale: '',
        items: [],
      };
    }

    const desiredCount = Math.min(clampMoodCount(count), candidates.length);
    const byId = new Map(candidates.map((item) => [item.id, item]));
    const shortlisted = selectPromptCandidates(cleanMood, candidates);

    const lines = shortlisted.map(
      (item) =>
        `${item.id} | ${item.title} (${item.year}) | ${item.type} | ${item.subcategory} | ${sanitizeField(item.synopsis, 90)}`,
    );

    const prompt = [
      `Curate up to ${desiredCount} distinct titles from ONLY the supplied catalog IDs below that best fit this viewer mood request:`,
      `Mood: ${cleanMood}`,
      'Rules:',
      `- Choose between 1 and ${desiredCount} IDs strictly from the supplied list (never invent IDs).`,
      '- Write rationale as 1 concise sentence (max 180 chars) describing the vibe connecting the selections.',
      'Candidates:',
      lines.join('\n'),
    ].join('\n');

    const response = await client.requestStructuredJson({
      prompt,
      responseFormat: MOOD_RESPONSE_FORMAT,
    });

    if (!response.ok || !response.parsed) {
      return {
        available: true,
        failed: true,
        reason: response.reason || 'request_failed',
        rationale: '',
        items: [],
      };
    }

    const rawIds = Array.isArray(response.parsed.selectedIds) ? response.parsed.selectedIds : [];
    const seen = new Set();
    const pickedItems = [];
    for (const rawId of rawIds) {
      if (typeof rawId !== 'string') continue;
      const id = rawId.trim();
      if (!byId.has(id) || seen.has(id)) continue;
      seen.add(id);
      pickedItems.push(byId.get(id));
      if (pickedItems.length >= desiredCount) break;
    }

    if (pickedItems.length === 0) {
      return {
        available: true,
        failed: true,
        reason: 'no_valid_matches',
        rationale: '',
        items: [],
      };
    }

    const rationale =
      sanitizeField(response.parsed.rationale, 180) ||
      `Custom wheel curated for: ${cleanMood.slice(0, 80)}`;

    return {
      available: true,
      failed: false,
      reason: null,
      rationale,
      items: pickedItems,
    };
  }

  return {
    isConfigured: client.isConfigured,
    recommendMoodWheel,
  };
}
