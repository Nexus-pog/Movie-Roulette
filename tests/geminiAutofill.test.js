import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAutofillRateLimiter,
  createGeminiAutofillService,
} from '../src/geminiAutofill.js';

describe('geminiAutofill service', () => {
  it('returns available:false cleanly when GEMINI_API_KEY is missing without calling fetch', async () => {
    let called = false;
    const service = createGeminiAutofillService({
      apiKey: '',
      fetchImpl: async () => {
        called = true;
        return null;
      },
    });
    assert.equal(service.isConfigured(), false);
    const res = await service.autofillTitle({ title: 'Past Lives' });
    assert.equal(called, false);
    assert.deepEqual(res, {
      available: false,
      found: false,
      failed: false,
      reason: 'not_configured',
      draft: null,
    });
  });

  it('calls Interactions API v1 with headers/schema, parses fenced JSON, and clamps fields', async () => {
    let capturedUrl = '';
    let capturedOptions = null;
    const service = createGeminiAutofillService({
      apiKey: 'test-gemini-key',
      subcategories: ['1. Sci-Fi, Speculative & Mind-Bending Movies'],
      fetchImpl: async (url, options) => {
        capturedUrl = url;
        capturedOptions = options;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'int_1',
            status: 'completed',
            steps: [
              { type: 'thought', summary: 'Thinking' },
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text:
                      '```json\n' +
                      JSON.stringify({
                        found: true,
                        title: 'Past Lives\u0007',
                        year: '2023',
                        language: 'English / Korean',
                        type: 'movie',
                        tier: 'essential',
                        subcategory: 'Romantic Drama',
                        synopsis: 'A'.repeat(350),
                      }) +
                      '\n```',
                  },
                ],
              },
            ],
          }),
        };
      },
    });

    assert.equal(service.isConfigured(), true);
    const result = await service.autofillTitle({ title: 'Past Lives', yearHint: '2023', typeHint: 'movie' });
    assert.equal(capturedUrl, 'https://generativelanguage.googleapis.com/v1/interactions');
    assert.equal(capturedOptions.headers['x-goog-api-key'], 'test-gemini-key');
    assert.equal(capturedOptions.headers['Api-Revision'], '2026-05-20');
    const body = JSON.parse(capturedOptions.body);
    assert.equal(body.model, 'gemini-4-hydrogen');
    assert.equal(body.store, false);
    assert.equal(body.response_format.mime_type, 'application/json');

    assert.equal(result.available, true);
    assert.equal(result.found, true);
    assert.equal(result.failed, false);
    assert.equal(result.draft.title, 'Past Lives');
    assert.equal(result.draft.synopsis.length, 300);
    assert.equal(result.draft.type, 'movie');
    assert.equal(result.draft.tier, 'essential');
  });

  it('degrades gracefully on HTTP errors, bad JSON, timeouts, found:false, and enforces IP rate limit', async () => {
    const errService = createGeminiAutofillService({
      apiKey: 'k',
      fetchImpl: async () => ({ ok: false, status: 429 }),
    });
    const r429 = await errService.autofillTitle({ title: 'Test' });
    assert.equal(r429.available, true);
    assert.equal(r429.failed, true);
    assert.equal(r429.draft, null);

    const badJsonService = createGeminiAutofillService({
      apiKey: 'k',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          steps: [{ type: 'model_output', content: [{ type: 'text', text: '{not-valid-json' }] }],
        }),
      }),
    });
    const rBad = await badJsonService.autofillTitle({ title: 'Test' });
    assert.equal(rBad.available, true);
    assert.equal(rBad.failed, true);
    assert.equal(rBad.draft, null);

    const throwService = createGeminiAutofillService({
      apiKey: 'k',
      fetchImpl: async () => {
        throw new Error('timeout');
      },
    });
    const rThrow = await throwService.autofillTitle({ title: 'Test' });
    assert.equal(rThrow.available, true);
    assert.equal(rThrow.failed, true);
    assert.equal(rThrow.draft, null);

    const notFoundService = createGeminiAutofillService({
      apiKey: 'k',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          steps: [
            {
              type: 'model_output',
              content: [
                {
                  type: 'text',
                  text: '{"found":false,"title":"","year":"","language":"","type":"movie","tier":"underrated","subcategory":"","synopsis":""}',
                },
              ],
            },
          ],
        }),
      }),
    });
    const rNotFound = await notFoundService.autofillTitle({ title: 'XyzNotReal123' });
    assert.equal(rNotFound.available, true);
    assert.equal(rNotFound.found, false);
    assert.equal(rNotFound.failed, false);

    const limiter = createAutofillRateLimiter({ maxAttempts: 2, windowMs: 60_000 });
    assert.equal(limiter.checkAndRecord('1.2.3.4', 1000).allowed, true);
    assert.equal(limiter.checkAndRecord('1.2.3.4', 2000).allowed, true);
    const blocked = limiter.checkAndRecord('1.2.3.4', 3000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterMs > 0);
    assert.equal(limiter.checkAndRecord('5.6.7.8', 3000).allowed, true);
  });

  it('falls back to gemini-3.5-flash-lite when primary model returns transient 503 or 429', async () => {
    const modelsTried = [];
    const service = createGeminiAutofillService({
      apiKey: 'test-key',
      model: 'gemini-4-hydrogen',
      fetchImpl: async (_url, options) => {
        const parsedBody = JSON.parse(options.body);
        modelsTried.push(parsedBody.model);
        if (parsedBody.model === 'gemini-4-hydrogen') {
          return { ok: false, status: 503 };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      found: true,
                      title: 'Cure',
                      year: '1997',
                      language: 'Japanese (English Subtitles)',
                      type: 'movie',
                      tier: 'essential',
                      subcategory: 'Psychological Thriller',
                      synopsis: 'A Tokyo detective investigates strange hypnotic crimes.',
                    }),
                  },
                ],
              },
            ],
          }),
        };
      },
    });

    const res = await service.autofillTitle({ title: 'Cure', yearHint: '1997', typeHint: 'movie' });
    assert.deepEqual(modelsTried, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
    assert.equal(res.available, true);
    assert.equal(res.found, true);
    assert.equal(res.failed, false);
    assert.equal(res.draft.title, 'Cure');
  });

  it('preserves empty year instead of defaulting to 2024 and converts synopsis newlines to spaces', async () => {
    const service = createGeminiAutofillService({
      apiKey: 'test-key',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            outputs: [
              {
                type: 'text',
                text: JSON.stringify({
                  found: true,
                  title: 'Unknown Indie',
                  year: '',
                  language: 'English',
                  type: 'movie',
                  tier: 'underrated',
                  subcategory: 'Indie Drama',
                  synopsis: 'Line one.\nLine two.\tTabbed.',
                }),
              },
            ],
          };
        },
      }),
    });

    const res = await service.autofillTitle({ title: 'Unknown Indie' });
    assert.equal(res.found, true);
    assert.equal(res.draft.year, '');
    assert.equal(res.draft.synopsis, 'Line one. Line two. Tabbed.');
  });
});
