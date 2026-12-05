import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiMoodService } from '../src/geminiMood.js';

const samplePool = Array.from({ length: 140 }, (_, idx) => ({
  id: String(idx + 1).padStart(3, '0'),
  title: idx === 5 ? 'Cure' : idx === 12 ? 'Past Lives' : `Film Title ${idx + 1}`,
  year: String(1995 + (idx % 30)),
  language: idx % 3 === 0 ? 'Japanese (English Subtitles)' : 'English',
  type: idx % 5 === 0 ? 'anime_movie' : 'movie',
  tier: idx % 2 === 0 ? 'underrated' : 'essential',
  subcategory: idx === 5 ? 'Mystery & Psychological Thrillers' : 'Sci-Fi & Drama',
  synopsis: idx === 5 ? 'Hypnotic cult mystery in Tokyo.' : `Synopsis entry number ${idx + 1}.`,
}));

describe('geminiMood service', () => {
  it('returns available:false cleanly without calling fetch when GEMINI_API_KEY is missing', async () => {
    let called = false;
    const service = createGeminiMoodService({
      apiKey: '',
      fetchImpl: async () => {
        called = true;
        return null;
      },
    });
    assert.equal(service.isConfigured(), false);
    const res = await service.recommendMoodWheel({ mood: 'cozy late night sci-fi', candidates: samplePool });
    assert.equal(called, false);
    assert.deepEqual(res, {
      available: false,
      failed: false,
      reason: 'not_configured',
      rationale: '',
      items: [],
    });
  });

  it('calls Interactions API, strips hallucinated/duplicate IDs, and falls back on 503', async () => {
    const modelsTried = [];
    let sentPrompt = '';
    const service = createGeminiMoodService({
      apiKey: 'secret-key',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        modelsTried.push(body.model);
        sentPrompt = body.input;
        if (modelsTried.length === 1) {
          return { ok: false, status: 503 };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              outputs: [
                {
                  type: 'text',
                  text: '```json\n{"rationale":"Eerie late-night atmospheric mysteries.","selectedIds":["006","fake-999","006","013","001","002","003","004"]}\n```',
                },
              ],
            };
          },
        };
      },
    });

    const res = await service.recommendMoodWheel({
      mood: 'hypnotic Tokyo late night mystery\nplease',
      count: 6,
      candidates: samplePool,
    });
    assert.deepEqual(modelsTried, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
    assert.equal(res.available, true);
    assert.equal(res.failed, false);
    assert.equal(res.rationale, 'Eerie late-night atmospheric mysteries.');
    assert.deepEqual(
      res.items.map((x) => x.id),
      ['006', '013', '001', '002', '003', '004'],
    );
    // Caps candidates in prompt at <= 120 lines/items while prioritizing keyword matches like "Tokyo" / "mystery" / "Cure"
    assert.ok(sentPrompt.includes('006 | Cure'));
  });

  it('returns failed:true when model returns zero valid IDs or candidate pool is empty', async () => {
    const service = createGeminiMoodService({
      apiKey: 'secret-key',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            outputs: [{ type: 'text', text: '{"rationale":"None","selectedIds":["nope"]}' }],
          };
        },
      }),
    });

    const res = await service.recommendMoodWheel({ mood: 'dark comedy', candidates: samplePool });
    assert.equal(res.failed, true);
    assert.equal(res.reason, 'no_valid_matches');
    assert.deepEqual(res.items, []);

    const emptyRes = await service.recommendMoodWheel({ mood: 'dark comedy', candidates: [] });
    assert.equal(emptyRes.failed, true);
    assert.equal(emptyRes.reason, 'empty_pool');
  });
});
