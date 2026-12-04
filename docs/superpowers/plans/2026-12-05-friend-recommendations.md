# Friend Recommendations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add shared "Recommendation From Friends" submission, Google Gemini (`gemini-4-hydrogen`) metadata auto-fill with human verification, 5-item / 24-hour batched duplicate-check sync, and an unlockable Top Nav `Recommended` wheel mode to Cinema Roulette.

**Architecture:** A shared atomic store (`src/recommendations.js` persisted to `DATA_DIR/recommendations.json`) manages the Pending queue, 24-hour / 5-item batch sync, catalog duplicate suppression (`suppressedCatalogIds`), and custom `rec-XXX` additions while leaving `underrated_recommendations.txt` strictly read-only. A zero-dependency Gemini REST client (`src/geminiAutofill.js`) calls `POST /v1/interactions` (`gemini-4-hydrogen`) to pre-fill editable verification fields; `src/server.js` merges effective normal/recommended pools across catalog, spin, session, and watch-provider endpoints; and `public/` adds the Top Nav controls and native `<dialog>` workflow in the existing Apple Studio design system.

**Tech Stack:** Node.js `>=20` ESM (`node:http`, `node:fs`, `node:crypto`, built-in `fetch`, `node --test`), vanilla HTML/CSS/JS + GSAP (`public/`).

**Spec:** `docs/superpowers/specs/2026-12-05-friend-recommendations-design.md`

## Global Constraints

- Keep `Cinema Roulette` brand name and `underrated_recommendations.txt` strictly read-only on disk.
- Keep zero new npm dependencies (use built-in Node modules and global `fetch`; preserve existing `@vercel/analytics` only).
- Do NOT follow `prefers-reduced-motion: reduce`; keep GSAP and wheel physics running unconditionally (`public/animations.js`, `public/wheel.js`).
- Keep `localStorage` restricted to UI preferences (`cinema-roulette:prefs:v1`); store friend recommendations on the server (`DATA_DIR/recommendations.json`).
- Enforce `Content-Type: application/json`, `MAX_BODY_BYTES = 64 * 1024`, `Cache-Control: no-store`, `SECURITY_HEADERS`, and XSS-safe `.textContent` DOM updates (never inject AI/user text via `innerHTML`).
- Preserve legacy compatibility routes (`/api/catalog`, `/api/state`, `/api/spin`, `/api/restore`, `/api/archive-now`) and private session endpoints (`/api/sessions/*`).

## Review Focus

- **Late 24h auto-sync during reads or spins:** A spin or catalog read arriving just after `batchWindowStartedAt + 24h` must trigger batch sync before evaluating `normalItems` / `recommendedItems` (pinned in Task 1 & Task 3).
- **Catalog duplicate removal vs. custom title removal:** Removing a synced catalog duplicate (`source: 'catalog'`) must un-suppress its ID back into `normalItems`, whereas removing a custom title (`source: 'custom'`) must retain its metadata in `retired` so existing user `Watching` / `Watched` records still resolve (pinned in Task 1 & Task 3).
- **Remakes vs. off-by-one release years:** `Suspiria (1977)` vs. `Suspiria (2018)` must remain distinct, while an off-by-one year (`Beyond the Infinite Two Minutes (2021)` vs. `2020` `#001`) must still match as a duplicate (pinned in Task 1).
- **Resilient Gemini degradation & IP throttling:** Missing `GEMINI_API_KEY`, malformed/fenced JSON, `found: false`, HTTP 429/500, or timeouts must return structured non-crashing responses for manual fallback, while excessive `/api/recommendations/autofill` hits return `429` (pinned in Task 2 & Task 3).
- **XSS / control chars & emptying `Recommended` mode:** Control characters are stripped server-side, client renders strictly via `.textContent`, and deleting the last active recommendation while `wheelScope === 'recommended'` exits back to `'all'` and re-locks the Top Nav toggle (pinned in Task 3 & Task 5).

---

### Task 1: Shared Recommendations Store & Batch Sync Engine

**Files:**
- Create: `src/recommendations.js`
- Modify: `.gitignore`
- Test: `tests/recommendations.test.js`

**Interfaces:**
- Consumes: `TWENTY_FOUR_HOURS_MS` from `src/state.js`; `extractStartYear` from `src/watchProviders.js`.
- Produces (`src/recommendations.js`):
  - Constants: `DEFAULT_BATCH_QUOTA` (`5`), `MIN_BATCH_QUOTA` (`5`), `MAX_BATCH_QUOTA` (`6`), `VALID_TYPES`, `VALID_TIERS`
  - `clampBatchQuota(rawQuota) -> number`
  - `normalizeTitleKey(title) -> string`
  - `loadRecommendationsState(filePath) -> RecommendationsState`
  - `saveRecommendationsState(filePath, state) -> void`
  - `validateRecommendationInput(payload) -> NormalizedInput` (throws Error with `statusCode: 400`)
  - `checkRecommendationDuplicate(candidate, recState, baseCatalog) -> { kind: 'pending' | 'active' | 'catalog' | 'none', message: string, match: object | null }`
  - `addPendingRecommendation(recState, payload, baseCatalog, nowMs, quota) -> { state, accepted, autoSynced, duplicateOfCatalog }` (throws Error with `statusCode: 409` if already in `pending` or `active`)
  - `applyBatchSync(recState, baseCatalog, nowMs) -> { state, syncedCount, changed }`
  - `reconcileRecommendations(recState, baseCatalog, nowMs, quota) -> { state, changed, syncedCount }`
  - `removeRecommendation(recState, target) -> { state, removed }` (`target: { pendingId?, id? }`)
  - `buildEffectiveCatalog(baseCatalog, recState) -> { items, recommendedItems, allItemsById, parts, subcategories }`
  - `buildRecommendationsMeta(recState, quota, nowMs) -> { pendingCount, activeCount, suppressedCount, quota, batchWindowStartedAt, nextSyncAt, lastSyncedAt }`

- [ ] **Step 1: Write failing tests in `tests/recommendations.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRecommendations } from '../src/parser.js';
import {
  DEFAULT_BATCH_QUOTA,
  clampBatchQuota,
  normalizeTitleKey,
  loadRecommendationsState,
  saveRecommendationsState,
  checkRecommendationDuplicate,
  addPendingRecommendation,
  applyBatchSync,
  reconcileRecommendations,
  removeRecommendation,
  buildEffectiveCatalog,
} from '../src/recommendations.js';
import { TWENTY_FOUR_HOURS_MS } from '../src/state.js';

const baseCatalog = parseRecommendations(path.resolve('underrated_recommendations.txt'));

describe('recommendations store & batch sync', () => {
  it('normalizes titles without stripping leading articles and distinguishes remakes by year', () => {
    assert.equal(normalizeTitleKey('The Vast of Night!'), 'the vast of night');
    assert.equal(normalizeTitleKey('Save & Protect'), 'save and protect');

    const empty = loadRecommendationsState(path.join(os.tmpdir(), 'missing-rec.json'));
    const noOpSync = applyBatchSync(empty, baseCatalog, 1_700_000_000_000);
    assert.equal(noOpSync.changed, false);
    assert.equal(noOpSync.syncedCount, 0);
    const offByOne = checkRecommendationDuplicate(
      { title: 'Beyond the Infinite Two Minutes', year: '2021' },
      empty,
      baseCatalog,
    );
    assert.equal(offByOne.kind, 'catalog');
    assert.equal(offByOne.match.id, '001');

    const remake = checkRecommendationDuplicate(
      { title: 'Timecrimes', year: '2025' },
      empty,
      baseCatalog,
    );
    assert.equal(remake.kind, 'none');
  });

  it('queues pending picks, rejects 409 duplicates in pending/active, and auto-syncs at quota=5', () => {
    let state = loadRecommendationsState(path.join(os.tmpdir(), 'missing-rec-2.json'));
    const t0 = 1_700_000_000_000;

    // 1st pick matches catalog #022 Cure
    const r1 = addPendingRecommendation(
      state,
      { title: 'Cure', year: '1997', language: 'Japanese', type: 'movie', tier: 'underrated', subcategory: 'Mystery', synopsis: 'Detective investigates murders.', recommendedBy: 'Alex' },
      baseCatalog,
      t0,
      DEFAULT_BATCH_QUOTA,
    );
    state = r1.state;
    assert.equal(r1.autoSynced, false);
    assert.equal(r1.duplicateOfCatalog, true);
    assert.equal(state.pending.length, 1);
    assert.equal(state.batchWindowStartedAt, t0);

    // Duplicate in pending throws 409
    assert.throws(
      () => addPendingRecommendation(state, { title: 'Cure', year: '1997', synopsis: 'Dup' }, baseCatalog, t0 + 1000, 5),
      (err) => err.statusCode === 409,
    );

    // Add 4 more distinct custom picks -> 5th triggers auto-sync
    for (let i = 2; i <= 5; i += 1) {
      const res = addPendingRecommendation(
        state,
        { title: `Custom Film ${i}`, year: '2023', synopsis: `Synopsis ${i}`, recommendedBy: 'Sam' },
        baseCatalog,
        t0 + i * 1000,
        5,
      );
      state = res.state;
      assert.equal(res.autoSynced, i === 5);
    }

    assert.equal(state.pending.length, 0);
    assert.equal(state.active.length, 5);
    assert.deepEqual(state.suppressedCatalogIds, ['022']);

    const effective = buildEffectiveCatalog(baseCatalog, state);
    assert.equal(effective.recommendedItems.length, 5);
    assert.equal(effective.items.some((item) => item.id === '022'), false);
    assert.equal(effective.items.some((item) => item.title === 'Custom Film 2'), true);
    assert.equal(effective.allItemsById.has('022'), true);
  });

  it('auto-syncs when 24h elapses and restores/retires cleanly on removal', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-store-'));
    const filePath = path.join(tmpDir, 'recommendations.json');
    const t0 = 1_700_000_000_000;
    let state = loadRecommendationsState(filePath);

    state = addPendingRecommendation(
      state,
      { title: 'Cure', year: '1997', synopsis: 'Catalog duplicate.' },
      baseCatalog,
      t0,
      5,
    ).state;
    state = addPendingRecommendation(
      state,
      { title: 'Past Lives', year: '2023', synopsis: 'New indie drama.' },
      baseCatalog,
      t0 + 5000,
      5,
    ).state;

    const before24h = reconcileRecommendations(state, baseCatalog, t0 + TWENTY_FOUR_HOURS_MS - 1, 5);
    assert.equal(before24h.changed, false);

    const after24h = reconcileRecommendations(state, baseCatalog, t0 + TWENTY_FOUR_HOURS_MS, 5);
    assert.equal(after24h.changed, true);
    assert.equal(after24h.syncedCount, 2);
    saveRecommendationsState(filePath, after24h.state);

    const reloaded = loadRecommendationsState(filePath);
    assert.equal(reloaded.active.length, 2);
    const customItem = reloaded.active.find((x) => x.source === 'custom');
    assert.match(customItem.id, /^rec-001$/);

    // Removing catalog-backed duplicate un-suppresses #022
    const remCat = removeRecommendation(reloaded, { id: '022' });
    assert.equal(remCat.removed, true);
    assert.deepEqual(remCat.state.suppressedCatalogIds, []);

    // Removing custom item retains it in retired for session history lookup
    const remCustom = removeRecommendation(remCat.state, { id: customItem.id });
    assert.equal(remCustom.removed, true);
    assert.equal(remCustom.state.retired.some((x) => x.id === customItem.id), true);
    const effective = buildEffectiveCatalog(baseCatalog, remCustom.state);
    assert.equal(effective.allItemsById.has(customItem.id), true);
    assert.equal(effective.items.some((x) => x.id === customItem.id), false);
    assert.equal(clampBatchQuota(99), 6);
    assert.equal(clampBatchQuota(2), 5);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/recommendations.test.js`
Expected: FAIL with module not found (`Cannot find module '../src/recommendations.js'`).

- [ ] **Step 3: Implement `src/recommendations.js` and ignore `recommendations.json` in `.gitignore`**

Implement `src/recommendations.js` with:
- Atomic `saveRecommendationsState` (temp sibling + `fs.renameSync` + cleanup on error) and resilient `loadRecommendationsState` (returns empty `{ version: 1, batchWindowStartedAt: null, lastSyncedAt: null, nextCustomSeq: 1, pending: [], active: [], suppressedCatalogIds: [], retired: [] }` on missing/corrupt JSON).
- `sanitizeText(val, maxLen)` stripping `[\u0000-\u001f\u007f]` and trimming.
- `validateRecommendationInput` validating `title` (1–120 chars), `year` (1–24 chars; required), `language` (default `'English'`, <=60), `type` (`VALID_TYPES`, default `'movie'`), `tier` (`VALID_TIERS`, default `'underrated'`), `subcategory` (default `'Friend Recommendations'`, <=80), `synopsis` (1–300 chars), `recommendedBy` (default `'Friend'`, <=40), `autofillSource` (`'gemini' | 'manual'`, default `'manual'`).
- `checkRecommendationDuplicate` checking `pending`, then `active`, then `baseCatalog.items` via `normalizeTitleKey` and `extractStartYear` (`<= 1` year tolerance when both years exist).
- `addPendingRecommendation`, `applyBatchSync`, `reconcileRecommendations`, `removeRecommendation`, `buildEffectiveCatalog`, and `buildRecommendationsMeta`.
- Enforce a cap of `500` active custom items (`statusCode: 400` if exceeded).
- Append `recommendations.json` under runtime state in `.gitignore`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/recommendations.test.js`
Expected: PASS (all 3 tests passing).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/recommendations.js tests/recommendations.test.js .gitignore
git commit -m "feat: add shared friend recommendations store and batch sync"
```

---

### Task 2: Google Gemini Auto-Fill Service & Rate Limiter

**Files:**
- Create: `src/geminiAutofill.js`
- Modify: `.env.example`
- Test: `tests/geminiAutofill.test.js`

**Interfaces:**
- Consumes: `VALID_TYPES`, `VALID_TIERS` from `src/recommendations.js`.
- Produces (`src/geminiAutofill.js`):
  - `createAutofillRateLimiter({ maxAttempts = 20, windowMs = 600_000 } = {}) -> { checkAndRecord(clientKey, nowMs) -> { allowed: boolean, retryAfterMs: number } }`
  - `createGeminiAutofillService({ apiKey = '', model = 'gemini-4-hydrogen', apiBaseUrl = 'https://generativelanguage.googleapis.com', fetchImpl = fetch, timeoutMs = 10_000, subcategories = [] } = {}) -> { isConfigured() -> boolean, autofillTitle({ title, yearHint, typeHint }) -> Promise<{ available: boolean, found: boolean, failed: boolean, reason: string | null, draft: object | null }> }`

- [ ] **Step 1: Write failing tests in `tests/geminiAutofill.test.js`**

```js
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

  it('calls Interactions API v1 with headers/schema, parses fenced or plain JSON, and clamps fields', async () => {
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
                    text: '```json\n{"found":true,"title":"Past Lives\\u0007","year":"2023","language":"English / Korean","type":"movie","tier":"essential","subcategory":"Romantic Drama","synopsis":"' + 'A'.repeat(350) + '"}\n```',
                  },
                ],
              },
            ],
          }),
        };
      },
    });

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
  });

  it('degrades gracefully on HTTP errors, bad JSON, found:false, and enforces IP rate limit', async () => {
    const errService = createGeminiAutofillService({
      apiKey: 'k',
      fetchImpl: async () => ({ ok: false, status: 429 }),
    });
    const r429 = await errService.autofillTitle({ title: 'Test' });
    assert.equal(r429.available, true);
    assert.equal(r429.failed, true);
    assert.equal(r429.draft, null);

    const notFoundService = createGeminiAutofillService({
      apiKey: 'k',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          steps: [{ type: 'model_output', content: [{ type: 'text', text: '{"found":false,"title":"","year":"","language":"","type":"movie","tier":"underrated","subcategory":"","synopsis":""}' }] }],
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/geminiAutofill.test.js`
Expected: FAIL with module not found (`Cannot find module '../src/geminiAutofill.js'`).

- [ ] **Step 3: Implement `src/geminiAutofill.js` and document env vars in `.env.example`**

- Implement `createAutofillRateLimiter` using a bounded sliding-window `Map` per IP key (matching `sessions.js` rate limiter semantics).
- Implement `createGeminiAutofillService` sending `POST ${apiBaseUrl}/v1/interactions` (`model`, `store: false`, `generation_config: { thinking_level: 'low' }`, `response_format` JSON schema), extracting text from the trailing `model_output` step (with optional `outputs` fallback), stripping markdown code fences if present, parsing JSON, normalizing/clamping fields, and catching network/HTTP/JSON errors cleanly without leaking `apiKey`.
- Append `GEMINI_API_KEY=`, `GEMINI_MODEL=gemini-4-hydrogen`, and `RECOMMENDATION_BATCH_QUOTA=5` to `.env.example`.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/geminiAutofill.test.js`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/geminiAutofill.js tests/geminiAutofill.test.js .env.example
git commit -m "feat: add Google Gemini Interactions autofill service and rate limiter"
```

---

### Task 3: Server Routes, Dynamic Catalog Merging, and Spin/Session Integration

**Files:**
- Modify: `src/server.js:1-687`
- Test: `tests/server.test.js`

**Interfaces:**
- Consumes: Task 1 (`src/recommendations.js`) & Task 2 (`src/geminiAutofill.js`).
- Produces (`src/server.js`):
  - Extended `createAppHandler` options: `{ ..., recommendationsPath?, geminiApiKey?, geminiModel?, recommendationBatchQuota?, autofillRateLimit?, geminiAutofillService? }`
  - `createRuntimeHandler()` wires `RECOMMENDATIONS_PATH` / `path.join(dataDir, 'recommendations.json')`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `RECOMMENDATION_BATCH_QUOTA`.
  - Updated endpoints: `GET /api/catalog`, `POST /api/spin`, `POST /api/sessions/spin`, `POST /api/sessions/select|archive-now|restore|rate`, `GET /api/where-to-watch`.
  - New endpoints: `GET /api/recommendations`, `POST /api/recommendations/autofill`, `POST /api/recommendations/check-duplicate`, `POST /api/recommendations`, `POST /api/recommendations/sync`, `POST /api/recommendations/remove`.

- [ ] **Step 1: Write failing HTTP API tests in `tests/server.test.js`**

Append a new `describe('Friend Recommendations HTTP API', ...)` suite in `tests/server.test.js` testing:
1. `GET /api/recommendations` starts empty (`pending: []`, `active: []`, `quota: 5`, `geminiConfigured: false`).
2. `POST /api/recommendations/autofill` with mocked `geminiAutofillService` returns draft + `duplicateStatus` (`catalog` for `"Cure"`, `none` for `"Past Lives"`), and enforces `429` when `autofillRateLimit` is exceeded.
3. `POST /api/recommendations` validates control-char stripping & required fields (`400`), rejects duplicates in pending/active (`409`), sets `batchWindowStartedAt`, and auto-syncs on quota (`5`) or via `POST /api/recommendations/sync` or when 24h elapses before `GET /api/catalog`.
4. After syncing catalog duplicate `#022 Cure` + custom `"Past Lives"` (`rec-001`):
   - `GET /api/catalog` removes `#022` from `items`, includes `rec-001` in both `items` and `recommendedItems`, and includes `#022` in `recommendedItems`.
   - `POST /api/spin` with `{ stateless: true, filters: { mode: 'recommended' } }` selects only from `recommendedItems`, and returns `400` when `mode: 'recommended'` is called with `0` active items or invalid `mode`.
   - Private session `/api/sessions/spin` (`filters: { mode: 'recommended' }`), `/api/sessions/archive-now`, `/api/sessions/rate`, `/api/where-to-watch?id=rec-001` all accept `rec-001` seamlessly.
   - `POST /api/recommendations/remove` on `#022` restores `#022` to `catalog.items`; removing `rec-001` leaves `Watching`/`Watched` intact and allows `/api/where-to-watch?id=rec-001` via `retired`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/server.test.js`
Expected: FAIL (404 on `/api/recommendations`, etc.).

- [ ] **Step 3: Wire recommendations & Gemini into `src/server.js`**

- Update `filterCatalog` to include `item.recommendedBy || ''` in `haystack`.
- Add `serializeRecommendationsState` mutex lock (matching `serializeLegacyState`) and `getFreshRecommendationsContext(nowMs)` which loads, runs `reconcileRecommendations` (persisting if `changed`), and returns `{ recState, effectiveCatalog, meta }`.
- Update `createAppHandler`:
  - `GET /api/catalog` returns `{ ...effectiveCatalog, recommendationsMeta: meta }`.
  - `GET /api/recommendations` returns `{ ...recState, quota, nextSyncAt, geminiConfigured, serverNow }` (including `retired` for client history lookup).
  - `POST /api/spin`, `POST /api/sessions/spin`: validate `filters.mode` (`undefined | 'all' | 'recommended'`), select source pool (`recommendedItems` vs `items`).
  - `POST /api/sessions/select|archive-now|restore|rate`, `/api/restore`, `/api/archive-now`, `GET /api/where-to-watch`: look up IDs against `effectiveCatalog.allItemsById` instead of static `itemById`.
  - Implement `GET /api/recommendations`, `POST /api/recommendations/autofill` (with `autofillLimiter`), `POST /api/recommendations/check-duplicate`, `POST /api/recommendations`, `POST /api/recommendations/sync`, `POST /api/recommendations/remove`.
- Update `createRuntimeHandler()` to pass `recommendationsPath`, `geminiApiKey`, `geminiModel`, and `recommendationBatchQuota`.

- [ ] **Step 4: Run full server & backend tests to verify pass**

Run: `node --test tests/*.test.js`
Expected: PASS (all existing 45 tests + new tests pass).

- [ ] **Step 5: Commit Task 3**

```bash
git add src/server.js tests/server.test.js
git commit -m "feat: expose recommendations and Gemini autofill HTTP endpoints"
```

---

### Task 4: Top Nav Controls, Friend Recommendations Modal HTML/CSS & Motion

**Files:**
- Modify: `public/index.html:46-78,567-579`
- Modify: `public/styles.css:332-431,1927-2230,2562-2685`
- Modify: `public/animations.js:235-260`

**Interfaces:**
- Produces DOM hooks consumed by Task 5 (`public/app.js`):
  - Top Nav buttons inside `.navbar-actions`:
    - `#recommended-mode-btn` (with `.recommended-btn-label` and `#recommended-mode-count`)
    - `#add-movie-btn` (with `#add-movie-pending-badge`)
  - Modal `#recommend-modal` containing:
    - `#recommend-close-btn`
    - Lookup form (`#rec-lookup-form`, `#rec-title-input`, `#rec-friend-input`, `#rec-type-select`, `#rec-year-hint-input`, `#rec-autofill-btn`, `#rec-manual-btn`, `#rec-lookup-status`)
    - Editable verification panel (`#rec-review-panel`, `#rec-edit-title`, `#rec-edit-year`, `#rec-edit-language`, `#rec-edit-type`, `#rec-edit-tier`, `#rec-edit-subcategory`, `#rec-subcategory-datalist`, `#rec-edit-synopsis`, `#rec-edit-friend`, `#rec-duplicate-banner`, `#rec-accept-btn`, `#rec-clear-btn`, `#rec-submit-feedback`)
    - Batch queue & Active lists (`#rec-batch-progress-label`, `#rec-batch-timer`, `#rec-batch-progress-fill`, `#rec-sync-now-btn`, `#rec-pending-count`, `#rec-pending-list`, `#rec-active-count`, `#rec-active-list`)

- [ ] **Step 1: Add Top Nav buttons and `#recommend-modal` markup to `public/index.html`**

- Inside `.navbar-actions` (before `#session-btn`), add:
  - `#recommended-mode-btn` (`class="recommended-btn"`, `disabled`, `aria-pressed="false"`, lock + star inline SVGs, text `Recommended`, badge `#recommended-mode-count` `0`).
  - `#add-movie-btn` (`class="add-movie-btn"`, plus SVG, text `Add Movie`, badge `#add-movie-pending-badge` `hidden`).
- Before `#toast-banner`, add `<dialog class="repertory-dialog recommend-dialog" id="recommend-modal" aria-labelledby="recommend-modal-title">` with the exact IDs listed in Interfaces above.

- [ ] **Step 2: Style Top Nav controls, `#recommend-modal`, batch meter, and responsive mobile navbar in `public/styles.css`**

- Style `.recommended-btn` (including locked `disabled` appearance, unlocked state, and `.is-active` / `[aria-pressed="true"]` highlight using `--accent-soft` / `--accent-ink` with `--accent` border) and `.add-movie-btn` + `.nav-count-badge` matching `.sound-btn` / `.session-btn`.
- Ensure mobile `@media (max-width: 760px)` and `@media (max-width: 540px)` keep `.apple-navbar` tidy without horizontal overflow (compact icon+badge or wrap `.navbar-actions` cleanly).
- Style `.recommend-dialog`, `.rec-lookup-grid`, `.rec-review-panel`, `.rec-edit-grid`, `.rec-duplicate-banner` (`.is-warning`, `.is-catalog`, `.is-new`), `.rec-batch-card`, `.rec-list`, and `.rec-item-row` for both `[data-theme='light']` and `[data-theme='dark']`.

- [ ] **Step 3: Add `#recommend-modal` reveal targets to `animateModalOpen` in `public/animations.js`**

- Extend the selector list in `animateModalOpen` (`public/animations.js:244-246`) to include `.rec-lookup-section`, `.rec-review-panel`, and `.rec-batch-card`.

- [ ] **Step 4: Verify static assets & markup structure**

Run: `node -e "import('node:fs').then(fs=>{const h=fs.readFileSync('public/index.html','utf8');for(const id of ['recommended-mode-btn','add-movie-btn','recommend-modal','rec-autofill-btn','rec-review-panel','rec-accept-btn','rec-sync-now-btn'])if(!h.includes(id))throw new Error('Missing '+id);console.log('HTML hooks OK');})"` and `node --check public/animations.js`
Expected: `HTML hooks OK` and exit code `0`.

- [ ] **Step 5: Commit Task 4**

```bash
git add public/index.html public/styles.css public/animations.js
git commit -m "feat: add Top Nav recommendation controls and modal UI"
```

---

### Task 5: Client State, Gemini Review Workflow, Recommended Wheel Mode & End-to-End Verification

**Files:**
- Modify: `public/app.js:60-225,766-1035,1467-1740,2200-2903`
- Modify: `tests/server.test.js` (verify static `public/app.js` / `public/index.html` asset serving still passes)

**Interfaces:**
- Consumes: HTTP routes from Task 3 (`/api/catalog`, `/api/recommendations*`, `/api/spin`, `/api/sessions/spin`) and DOM IDs from Task 4.

- [ ] **Step 1: Add recommendation state, `catalogById` union sync, and `wheelScope` pool switching in `public/app.js`**

- Cache all Task 4 DOM element references in `els`.
- Track `normalCatalogItems`, `recommendedCatalogItems`, `recommendationsState`, `wheelScope = 'all'`, `autofillInFlight`, `recMutationInFlight`, `dupCheckTimer`.
- Update `init()` to fetch `/api/recommendations` alongside `/api/catalog` and `/api/sessions/me` (gracefully optional if older server), and update `applyCatalogPayload(catData, recData)`:
  - Sets `normalCatalogItems`, `recommendedCatalogItems`, `catalog.subcategories`, and builds `catalogById` from `[...normalCatalogItems, ...recommendedCatalogItems, ...(recData?.retired || [])]` so all `Watching` / `Watched` / `Where to Watch` items resolve even if moved or retired.
  - Populates `#rec-subcategory-datalist`.
  - If `wheelScope === 'recommended'` and `recommendedCatalogItems.length === 0`, automatically switches `wheelScope = 'all'` and shows a toast.
- Update `getFilteredEligible()` to read from `recommendedCatalogItems` when `wheelScope === 'recommended'`, else `normalCatalogItems` (and match `item.recommendedBy` in search).
- Update `renderRecommendedNavControls()` to set `#recommended-mode-btn` `disabled = recommendedCatalogItems.length === 0`, update `#recommended-mode-count`, set `aria-pressed`, and update `#add-movie-pending-badge`.
- Update `renderPoolAndWheel()`, `renderSecondaryDossier()`, `updateProgramNote()`, and `showWinnerModal()`:
  - Show `"Recommended Titles"` count & `"Friend Recommendations Only"` readout when `wheelScope === 'recommended'`.
  - Append a `"Rec. by <Name>"` badge in `#winner-badges` and `#note-meta` when `item.recommendedBy` is present (strictly via `textContent`).
  - Pass `mode: wheelScope === 'recommended' ? 'recommended' : 'all'` inside `filters` on `POST /api/sessions/spin` and `POST /api/spin`.

- [ ] **Step 2: Implement Gemini auto-fill, debounced duplicate check, accept, sync, remove, and 24h countdown in `public/app.js`**

- Implement `openRecommendModal()` (fetches `/api/recommendations`, renders pending/active lists, opens dialog), `handleAutofillSubmit()` (calls `/api/recommendations/autofill`, handles `available: false` / `found: false` / `failed: true` cleanly and populates `#rec-review-panel`), `openManualReviewPanel()`, `scheduleDuplicateCheck()` (debounced `POST /api/recommendations/check-duplicate`), `handleAcceptRecommendation()`, `handleSyncRecommendationsNow()`, and `handleRemoveRecommendation()`.
- Render Pending and Active lists strictly with `document.createElement` + `.textContent` (no `innerHTML` with user/AI fields).
- Extend `updateLiveCountdowns()` so when `recommendationsState.batchWindowStartedAt` is set:
  - Updates `#rec-batch-timer` live every second (`HH:MM:SS` remaining in 24h window).
  - When countdown hits `00:00:00`, triggers `syncRecommendationsFromServer()` (throttled every 3s like `syncAuthoritativeExpiry`) to reflect automatic 24h batch completion live.
- Add offline fallback notice when `apiAvailable === false` (disables Gemini/accept/sync cleanly in `file://` preview).

- [ ] **Step 3: Verify JS syntax and run full automated test suite**

Run: `node --check public/app.js; if ($?) { npm test }`
Expected: Syntax check exits `0` and `npm test` reports all suites/tests passing with `0` failures.

- [ ] **Step 4: Live server & browser smoke verification**

Start the local server (`node src/server.js` in background or test process) and verify in real browser (or headless Playwright / HTTP + browser subagent):
- Top Nav shows locked `Recommended (0)` and `+ Add Movie` in Light & Dark themes without overflow on desktop and mobile widths.
- Opening `+ Add Movie`, clicking `Fill Manually` (and testing `Auto-Fill with Gemini` fallback when `GEMINI_API_KEY` is blank), checking duplicate banner on `"Cure"` vs `"Past Lives"`, accepting, clicking `Sync Now`, confirming `Recommended` unlocks, toggling `Recommended` ON, and spinning the wheel!
- Stop any temporary dev server cleanly after verification.

- [ ] **Step 5: Commit Task 5**

```bash
git add public/app.js
git commit -m "feat: implement friend recommendations UI, Gemini review, and Recommended wheel mode"
```

---

## Self-Review Checklist (Completed)
- **Spec coverage:** Top Nav controls (Task 4/5), Gemini Interactions API `gemini-4-hydrogen` + editable review + fallback (Task 2/4/5), duplicate check at Accept + 5-item/24h batch sync + catalog suppression vs custom both-pool addition + reversible delete (Task 1/3/5), `Where to Watch` & `Watching`/`Watched` compatibility (Task 1/3/5), tests (Task 1/2/3/5).
- **Type & signature consistency:** Exact function names (`buildEffectiveCatalog`, `reconcileRecommendations`, `createGeminiAutofillService`, `createAutofillRateLimiter`) and JSON keys (`pendingId`, `suppressedCatalogIds`, `recommendedItems`, `recommendationsMeta`, `batchWindowStartedAt`) match across all 5 tasks.
- **Review Focus coverage:** Every failure mode in `## Review Focus` has explicit test assertions in Tasks 1–3 and DOM verification in Tasks 4–5.
