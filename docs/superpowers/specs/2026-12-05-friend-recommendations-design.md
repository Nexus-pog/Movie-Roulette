# Friend Recommendations Feature Design

**Date:** 2026-12-05
**Project:** Cinema Roulette (`Spin The Wheel`)
**Status:** Draft (pending builder check & user approval)

---

## 1. Intent & Goals

Let visitors and friends recommend movies (and optionally other media formats) to **Cinema Roulette**, verify AI-filled metadata before saving, process accepted picks through a batched quota/24-hour duplicate-check lifecycle, and unlock a dedicated **Recommended** wheel mode from the Top Nav.

### Goals
- **Top Nav Entry Points:** Add two controls to the Top Nav (`.navbar-actions`):
  1. **`+ Add Movie`** button (with pending batch count badge) opening the Friend Recommendations dialog.
  2. **`Recommended`** wheel mode toggle, locked/disabled until at least 1 recommendation is synced and active, which switches the wheel and Pool view exclusively to active Friend Recommendations.
- **Gemini Auto-Fill + Human Verification:** Call Google Gemini (`gemini-4-hydrogen` via the Interactions REST API using server-side `GEMINI_API_KEY`) to populate Title, Year, Language, Media Type, Tier, Subcategory, and Synopsis, while letting the user inspect and edit every field (plus add an optional Friend Name) before clicking **Accept**—with full manual entry fallback if Gemini is unconfigured or fails.
- **Staged Batch Sync & Duplicate Rule:**
  - Accepted recommendations sit in a shared server-side **Pending Queue** (`pending`) until either **5** items collect (`quota`, configurable 5–6) or **24 hours** elapse from the first pending item (`batchWindowStartedAt`), or someone clicks **Sync Now**.
  - On **Accept**, duplicates already present in Pending or Active Recommended are blocked; matches against the 750-title base catalog (`underrated_recommendations.txt`) are flagged so the reviewer sees what will happen on sync.
  - On **Batch Sync**:
    - **Duplicate of base catalog:** the matching base catalog ID is added to `suppressedCatalogIds` (hidden from normal `All Pools` / `Movies` wheel & Pool views) and kept **only** in `Recommended`.
    - **Brand-new title:** assigned a unique custom ID (`rec-001`, etc.) and added to **both** the normal catalog and `Recommended`.
- **Shared Global State, Existing Stack:** Persist shared recommendations on the server (`DATA_DIR/recommendations.json`), keep `underrated_recommendations.txt` strictly read-only, keep zero runtime dependencies beyond existing `@vercel/analytics` (using built-in `node:http`, `node:fs`, `node:crypto`, and global `fetch`), and preserve the Apple Studio light/dark UI, `Where to Watch`, and private session `Watching / Watched` rating flows.

### Non-Goals
- Mutating `underrated_recommendations.txt` on disk.
- Per-session private recommendation lists (recommendations are globally shared across visitors, while `Watching` / `Watched` / ratings remain private per session).
- Requiring authentication to submit or sync friend recommendations.
- Adding React, Tailwind, or new npm SDK dependencies (`@google/genai`).

### Anti-Goals
- Auto-committing Gemini responses straight into the wheel without a human review/edit step.
- Allowing identical duplicate recommendations to stack inside `Pending` or `Recommended`.
- Breaking `Currently Watching`, `Watched`, or `Where to Watch` links if a base catalog title moves to `Recommended` or a custom recommendation is later removed.

---

## 2. Architecture & Data Flow

```text
User enters title (+ optional friend name / type)
   │
   ├─► POST /api/recommendations/autofill
   │      └─► Gemini Interactions API (POST /v1/interactions, gemini-4-hydrogen)
   │          + local duplicate check against 750 catalog + pending + active
   │      └─► Returns editable preview fields + duplicateStatus
   │
User inspects / edits fields in dialog & clicks "Accept Recommendation"
   │
   ├─► POST /api/recommendations
   │      ├─► Rejects 409 if duplicate already in pending[] or active[]
   │      ├─► Appends to pending[] (sets batchWindowStartedAt if first item)
   │      └─► If pending.length >= quota (5), immediately runs runBatchSync()
   │
Batch Sync Trigger (pending >= 5 OR 24h elapsed OR POST /api/recommendations/sync)
   │
   └─► runBatchSync(state, baseCatalog, nowMs)
          ├─► Catalog match: adds baseCatalogId to suppressedCatalogIds[],
          │   upserts entry into active[] with id = baseCatalogId, source = "catalog"
          └─► New title: allocates rec-XXX id, inserts into active[] with source = "custom"
              (appears in both normal catalog & Recommended)
```

---

## 3. Data Model & Server Persistence (`src/recommendations.js`)

### File Location & Concurrency
- Default path: `process.env.RECOMMENDATIONS_PATH` if set, otherwise `path.join(dataDir, 'recommendations.json')` alongside `state.json` and `sessions/`.
- Add `recommendations.json` to `.gitignore`.
- Atomic writes via sibling temporary file + `fs.renameSync` (matching `saveState` in `src/state.js`).
- All state reads/mutations serialized through an async promise lock (`serializeRecommendationsState`) so concurrent requests never clobber updates.
- Note on ephemeral hosts (e.g., Vercel `/tmp` without mounted `DATA_DIR`): behaves consistently with existing `state.json` and `sessions/`.

### `recommendations.json` Schema
```json
{
  "version": 1,
  "batchWindowStartedAt": 1764870000000,
  "lastSyncedAt": null,
  "nextCustomSeq": 1,
  "pending": [
    {
      "pendingId": "pend-a1b2c3d4",
      "title": "Past Lives",
      "year": "2023",
      "language": "English / Korean",
      "type": "movie",
      "tier": "essential",
      "subcategory": "Drama",
      "synopsis": "Two childhood sweethearts reunite in New York twenty years after drifting apart.",
      "recommendedBy": "Sam",
      "acceptedAt": 1764870000000,
      "autofillSource": "gemini"
    }
  ],
  "active": [
    {
      "id": "022",
      "source": "catalog",
      "catalogMatchId": "022",
      "title": "Cure",
      "year": "1997",
      "language": "Japanese (English Subtitles)",
      "type": "movie",
      "tier": "underrated",
      "subcategory": "2. Mystery, Neo-Noir & Psychological Thrillers",
      "part": "PART 16: FRIEND RECOMMENDATIONS",
      "synopsis": "Kiyoshi Kurosawa's hypnotic detective horror-thriller about an amnesiac drifter triggering murders.",
      "recommendedBy": "Alex",
      "acceptedAt": 1764860000000,
      "syncedAt": 1764865000000
    }
  ],
  "suppressedCatalogIds": ["022"],
  "retired": []
}
```

### Constants & Configuration (`.env.example`)
- `GEMINI_API_KEY=` — Server-side Google AI Studio / Gemini API key (optional; when empty, manual entry remains fully usable).
- `GEMINI_MODEL=gemini-4-hydrogen` — Default model (builder call; falls back to `gemini-4-hydrogen` if unset).
- `RECOMMENDATION_BATCH_QUOTA=5` — Clamped integer `5` or `6` (default `5`, matching "Max 5–6" spec).
- `RECOMMENDATION_AUTOFILL_RATE_LIMIT=20` — Max autofill calls per IP per 10-minute window (builder call to protect API key quota).
- Total stored active custom recommendations capped at `500` (sufficient alongside `MAX_SLICES = 500` in `wheel.js`).

### Duplicate Normalization & Matching Rules
- **`normalizeTitleKey(str)`**: Unicode NFKD normalize, strip combining diacritics, lowercase, replace `&` with `and`, strip non-alphanumeric characters except spaces, collapse whitespace, trim. *(Deliberately preserves leading articles like `"the"` so distinct titles such as `"The Thing"` vs `"Thing"` are not conflated.)*
- **`extractStartYear(yearStr)`**: Reuse existing 4-digit year extraction logic (`/(?<!\d)(\d{4})(?!\d)/`).
- **Match predicate `isSameTitleAndYear(a, b)`**:
  - `normalizeTitleKey(a.title) === normalizeTitleKey(b.title)` AND:
  - If both `a` and `b` have a 4-digit start year: `Math.abs(Number(yearA) - Number(yearB)) <= 1` (handles international release-year off-by-one discrepancies while keeping remakes like *Suspiria 1977* vs *Suspiria 2018* separate).
  - If either item lacks a year (`""` or `"N/A"`): matches on normalized title alone.
- **Checking against Pending / Active (`409` on Accept):**
  - If an incoming submission matches any entry in `pending` or `active`, reject Accept with HTTP `409` and a descriptive message naming where it already lives (e.g., `"Already waiting in Pending batch"` or `"Already active in Friend Recommendations"`).
- **Checking against Base Catalog (`750` titles):**
  - Evaluated both at Autofill/Check time (informational status for the reviewer) and deterministically at Sync time:
  - If a match `M` is found in `baseCatalog.items`:
    - On Sync, `M.id` is added to `suppressedCatalogIds` (idempotently), and the `active` entry gets `id: M.id`, `source: 'catalog'`, `catalogMatchId: M.id`, `num: M.num`, `isFriendRecommended: true`.
    - Reusing `M.id` guarantees any private session that already had `M.id` in `Watching` or `Watched` continues resolving cleanly.
  - If no match is found in `baseCatalog.items`:
    - On Sync, allocates `id = "rec-" + String(nextCustomSeq).padStart(3, '0')` (`rec-001`, `rec-002`, ...), increments `nextCustomSeq`, and inserts with `source: 'custom'`, `catalogMatchId: null`, `num: 750 + seq`, `isFriendRecommended: true`.

### Batch Sync & Expiry Reconciliation
- **`reconcileRecommendations(state, baseCatalog, nowMs, quota)`**:
  - Runs automatically before reading `/api/recommendations`, `/api/catalog`, `/api/spin`, `/api/sessions/spin`, and before mutating recommendations.
  - Triggers `applyBatchSync` whenever `state.pending.length > 0` AND:
    - `state.pending.length >= quota`, OR
    - `state.batchWindowStartedAt !== null && (nowMs - state.batchWindowStartedAt) >= TWENTY_FOUR_HOURS_MS`.
- **Manual Sync (`POST /api/recommendations/sync`)**:
  - Immediately runs `applyBatchSync` if `state.pending.length > 0`; returns current state cleanly (no-op if empty).
- **Removal (`POST /api/recommendations/remove`)**:
  - If removing `pendingId`: deletes from `pending`; if `pending` becomes empty, resets `batchWindowStartedAt = null`, else sets `batchWindowStartedAt = pending[0].acceptedAt`.
  - If removing active `id`:
    - Removes from `active`.
    - If `source === 'catalog'`, removes `id` from `suppressedCatalogIds` so the title cleanly re-appears in the normal catalog.
    - If `source === 'custom'`, copies the metadata object to `retired` (if not already present) so any signed-in user's existing `Watching` / `Watched` record referencing `rec-XXX` still renders title/year/Watch links without broken rows.

---

## 4. Merged Catalog & Spin Integration (`src/server.js`)

For every request that inspects catalog data (`/api/catalog`, `/api/spin`, `/api/sessions/spin`, `/api/sessions/select`, `/api/sessions/archive-now`, `/api/sessions/restore`, `/api/sessions/rate`, `/api/where-to-watch`, `/api/recommendations*`), the server computes fresh reconciled state and builds three views:

1. **`normalItems`**:
   - `(baseCatalog.items where !suppressedSet.has(item.id))` + `(active where item.source === 'custom')`
   - Used when `Recommended` mode is OFF (default). Duplicate base titles that synced into `Recommended` are absent here; brand-new friend additions are present here.
2. **`recommendedItems`**:
   - All `active` friend recommendation entries (both `catalog` duplicates and `custom` additions), flagged with `isFriendRecommended: true`.
   - Used when `Recommended` mode is ON (`filters.mode === 'recommended'`).
3. **`allItemsById` (lookup map)**:
   - Populated from `baseCatalog.items`, overlaid with `active` (preserving `recommendedBy` / verified metadata for synced catalog entries), plus `retired` custom items.
   - Ensures `/api/where-to-watch` and all `/api/sessions/*` mutations accept both base IDs (`001`–`750`) and custom IDs (`rec-001`+).

### `filterCatalog(items, filters)` Update
- Existing `types`, `tiers`, `subcategory`, `search` filters remain intact, and `search` haystack also includes `item.recommendedBy || ''` so searching a friend's name finds their picks.
- In `/api/spin` and `/api/sessions/spin`:
  - Support optional `filters.mode`: `'all'` (default) | `'recommended'`.
  - If `filters.mode === 'recommended'`, pick uniformly from `recommendedItems`; if `recommendedItems.length === 0`, return `400` (`"No active friend recommendations are unlocked yet."`).
  - If `filters.mode !== 'recommended'`, pick uniformly from `normalItems`.
  - Reject unknown `filters.mode` values (not `'all'` / `'recommended'` / undefined) with `400`.

---

## 5. Google Gemini Auto-Fill Service (`src/geminiAutofill.js`)

### Interface & Configuration
```js
export function createGeminiAutofillService({
  apiKey = '',
  model = 'gemini-4-hydrogen',
  apiBaseUrl = 'https://generativelanguage.googleapis.com',
  fetchImpl = fetch,
  timeoutMs = 10000,
  subcategories = [],
} = {})
```
- Uses Node's built-in `fetch` with `AbortSignal.timeout(timeoutMs)` (no new npm dependencies).
- Calls `POST ${apiBaseUrl}/v1/interactions` with headers:
  - `Content-Type: application/json`
  - `x-goog-api-key: cleanApiKey`
  - `Api-Revision: 2026-05-20`
- Request payload:
  ```json
  {
    "model": "gemini-4-hydrogen",
    "store": false,
    "generation_config": {
      "thinking_level": "low"
    },
    "input": "<prompt asking for verified metadata of the title + hints, picking closest subcategory from list or concise genre name>",
    "response_format": {
      "type": "text",
      "mime_type": "application/json",
      "schema": {
        "type": "object",
        "properties": {
          "found": { "type": "boolean" },
          "title": { "type": "string" },
          "year": { "type": "string" },
          "language": { "type": "string" },
          "type": { "type": "string", "enum": ["movie", "tv", "anime_series", "anime_movie", "other"] },
          "tier": { "type": "string", "enum": ["underrated", "essential"] },
          "subcategory": { "type": "string" },
          "synopsis": { "type": "string" }
        },
        "required": ["found", "title", "year", "language", "type", "tier", "subcategory", "synopsis"]
      }
    }
  }
  ```
- **Response Parsing:**
  - Find the last step in `data.steps` where `step.type === 'model_output'`, extract concatenated text parts (`part.type === 'text'`), parse JSON safely.
  - Sanitize control characters and clamp lengths (`title` ≤ 120, `year` ≤ 24, `language` ≤ 60, `subcategory` ≤ 80, `synopsis` ≤ 300).
  - If `data` returns `found: false`, return `{ available: true, found: false, draft: { title: requestedTitle, type: requestedType || 'movie', ... } }` so the user gets an explicit `"Could not find exact match — fill details manually"` message.
- **Fallback & Error Handling:**
  - If `GEMINI_API_KEY` is blank/unset: endpoint returns HTTP `200` with `{ available: false, reason: 'not_configured', draft: null, duplicateStatus }` (no server crash, UI cleanly switches to manual edit mode with an explanatory note).
  - If Gemini times out, rate-limits (`429`), or errors (`4xx`/`5xx`/bad JSON): endpoint returns HTTP `200` with `{ available: true, failed: true, reason: '...', draft: null, duplicateStatus }` so the UI preserves user input and lets them fill/edit fields manually without breaking the modal flow.

---

## 6. HTTP API Endpoints (`src/server.js`)

All `POST` endpoints enforce `Content-Type: application/json`, `MAX_BODY_BYTES = 64 * 1024`, and `Cache-Control: no-store` + existing `SECURITY_HEADERS`.

| Method & Path | Purpose | Request Body / Query | Response (`200` / `201` / Error) |
|---|---|---|---|
| `GET /api/catalog` | Effective normal catalog, active recommended items, subcategories, and batch metadata | — | `{ items, recommendedItems, parts, subcategories, recommendationsMeta }` |
| `GET /api/recommendations` | Reconciled recommendation batch & active list state | — | `{ pending, active, suppressedCatalogIds, quota, batchWindowStartedAt, nextSyncAt, lastSyncedAt, geminiConfigured, serverNow }` |
| `POST /api/recommendations/autofill` | Call Gemini to fill metadata + check duplicate status (rate-limited per IP) | `{ title, yearHint?, typeHint? }` | `{ available, found?, failed?, reason?, draft?, duplicateStatus }` (`400` if title invalid, `429` if rate limited) |
| `POST /api/recommendations/check-duplicate` | Instant duplicate check against pending, active, and base catalog | `{ title, year? }` | `{ duplicateStatus: { kind: 'none' \| 'pending' \| 'active' \| 'catalog', message, match? } }` |
| `POST /api/recommendations` | Validate, check duplicates, queue into Pending (auto-syncs if quota reached) | `{ title, year, language, type, tier, subcategory, synopsis, recommendedBy?, autofillSource? }` | `201`: `{ accepted, autoSynced, duplicateOfCatalog, state, catalogMeta, serverNow }` (`400` validation error, `409` duplicate in pending/active) |
| `POST /api/recommendations/sync` | Manually run batch check & apply pending recommendations now | `{}` | `200`: `{ syncedCount, state, catalogMeta, serverNow }` |
| `POST /api/recommendations/remove` | Remove a pending or active recommendation (restores suppressed catalog ID if applicable) | `{ pendingId }` or `{ id }` | `200`: `{ removed: true, state, catalogMeta, serverNow }` (`404` if not found) |

### Validation Rules on `POST /api/recommendations`
- `title`: required string, 1–120 chars after stripping control characters.
- `year`: required string, 1–24 chars (e.g., `"2023"` or `"2021–2024"`).
- `language`: optional string defaulting to `"English"`, max 60 chars.
- `type`: must be one of `movie`, `tv`, `anime_series`, `anime_movie`, `other` (defaults to `movie` if omitted).
- `tier`: must be `underrated` or `essential` (defaults to `underrated` if omitted).
- `subcategory`: required string (or defaults to `"Friend Recommendations"` if blank? Wait — require non-empty or default to `"Friend Recommendations"` cleanly; default to `"Friend Recommendations"` when empty so manual quick-entry stays smooth, max 80 chars).
- `synopsis`: required string, 1–300 chars.
- `recommendedBy`: optional string, max 40 chars (defaults to `"Friend"` if blank).

---

## 7. Frontend UI & Interaction Design (`public/`)

### A. Top Nav Controls (`public/index.html` & `public/styles.css`)
Inside `.navbar-actions` (alongside theme toggle, sound toggle, and session button):
1. **`#recommended-mode-btn` (`Recommended`)**:
   - Styled as a compact pill matching `.sound-btn`, with a lock icon when locked and a star/sparkle or bookmark icon when unlocked, plus a tabular count badge (`0`, `3`, etc.).
   - **Locked state (`activeCount === 0`)**: `disabled` (`aria-disabled="true"`), muted style, tooltip `"Add & sync at least 1 recommendation to unlock"`.
   - **Unlocked state (`activeCount >= 1`)**: enabled; clicking toggles `wheelScope` between `'all'` and `'recommended'` (`aria-pressed="true"` when active, highlighted using `--accent-soft` / `--accent` ink or solid `--ink` pill).
2. **`#add-movie-btn` (`+ Add Movie`)**:
   - Styled as an elevated action pill in `.navbar-actions`, showing an optional mini tabular pending pill (`2/5`) when `pending.length > 0`.
   - Clicking opens `#recommend-modal`.
   - Responsive rules at `<= 760px` & `<= 480px`: ensure `.navbar-actions` wraps or condenses labels cleanly without horizontal overflow (e.g. compact icon+short label or wrapping onto the search row neatly).

### B. Friend Recommendations Dialog (`#recommend-modal`)
Built with native `<dialog class="repertory-dialog recommend-dialog">` matching existing `#session-modal` / `#winner-modal` styling and GSAP `openDialog` / `closeDialog` choreography:

1. **Header:** Eyebrow `"Friend Recommendations"`, title `"Add & Review Recommendations"`, close button.
2. **Step 1 — Title Lookup & AI Auto-Fill:**
   - Inputs:
     - `Title` (`maxlength="100"`, required to trigger auto-fill)
     - `Recommended By` (`maxlength="40"`, placeholder `"Friend's name (optional)"`)
     - `Media Type` `<select>` defaulting to `Movie` (`movie`, `tv`, `anime_series`, `anime_movie`, `other`)
     - Optional `Year Hint` (`maxlength="12"`, placeholder `"Year (optional)"`)
   - Action row:
     - **`Auto-Fill with Gemini`** button (shows spinner/loading text `"Asking Gemini…"` while in-flight and disables duplicate clicks)
     - **`Fill Manually`** secondary button (immediately opens Step 2 editable form without waiting on Gemini)
3. **Step 2 — Verify / Edit Details & Duplicate Preview (`#rec-review-panel`):**
   - Shown automatically after Gemini responds (even if fallback/manual) or on `Fill Manually`.
   - Editable inputs for: `Title`, `Year`, `Language`, `Type`, `Tier` (`Underrated` / `Essential`), `Subcategory` (datalist/select populated with existing subcategories + free text), `Synopsis` (`textarea`, `maxlength="300"`), `Recommended By`.
   - **Live Duplicate Status Banner (`#rec-duplicate-banner`)**:
     - Re-checks via `/api/recommendations/check-duplicate` (debounced on title/year edit or before submit):
     - `pending` / `active`: warning style, `"Already in Pending/Recommended — duplicates cannot be added twice"`, disables `Accept Recommendation`.
     - `catalog`: cobalt info style, `"Matches catalog title #022 — after batch sync, it moves out of All Pools into Recommended only."`
     - `none`: neutral/success style, `"New title — after batch sync, it is added to both All Pools and Recommended."`
   - Actions: **`Accept Recommendation`** (primary accent CTA) and **`Clear`**.
4. **Batch Queue & Active List Section:**
   - **Batch Status Card:**
     - Label: `"Pending Batch Sync · X / 5"` + tabular progress bar + live `HH:MM:SS` countdown when `batchWindowStartedAt` is active (`"Auto-syncs at 5 picks or 24h"`), plus **`Sync Now`** button (`disabled` when `pending.length === 0`).
   - **Two compact sub-lists (or Pending + Active tabs inside the modal):**
     - **Pending Queue (`pending.length`)**: each item shows `Title (Year)`, `Recommended by <Name>`, status pill (`Moves from All → Recommended` vs `New → All & Recommended`), and `Remove` button.
     - **Active Recommended (`active.length`)**: each item shows `Title (Year)`, `Recommended by <Name>`, source pill (`Catalog Move` vs `Friend Addition`), `Watch` button (opens `#watch-modal`), and `Remove` button.

### C. Wheel, Pool, & Card Integration (`public/app.js`)
- Maintain client state:
  - `normalCatalogItems` (from `catalog.items`)
  - `recommendedCatalogItems` (from `catalog.recommendedItems`)
  - `recommendationsState` (`pending`, `active`, `quota`, `batchWindowStartedAt`, `lastSyncedAt`, `geminiConfigured`)
  - `wheelScope`: `'all'` | `'recommended'`
- When `wheelScope === 'recommended'`:
  - `getActiveCatalogPool()` returns `recommendedCatalogItems`.
  - `#eligible-count` reads e.g. `4 Recommended Titles` (with a subtle indicator in `.stage-eyebrow` -> `"Friend Recommendations · Recommended Only"`).
  - `handleSpin()` passes `filters: { ...activeFilters, mode: 'recommended' }` to `/api/sessions/spin` or `/api/spin`.
  - If `recommendedCatalogItems.length === 0` (e.g. user removed the last active recommendation), automatically reset `wheelScope = 'all'`, lock `#recommended-mode-btn`, and show a toast `"Recommended wheel locked — no active picks remaining"`.
- Keep `catalogById` synced with union of `normalCatalogItems`, `recommendedCatalogItems`, and any server-returned items so `Watching`, `Watched`, `Winner Modal`, `Spotlight Feature`, and `Where to Watch` work for every ID (`001`–`750` and `rec-XXX`).
- Display a small `"Rec. by <Name>"` badge on `#program-note` and `#winner-badges` whenever `item.recommendedBy` is set.
- Keep `updateLiveCountdowns()` updating the modal's 24h batch countdown every second and calling `/api/recommendations` when the 24h batch timer hits `00:00:00` so auto-sync reflects live in the UI!
- Note: **XSS safety** — all dynamic strings (titles, synopses, friend names, Gemini outputs) MUST be rendered exclusively via `.textContent` / `createElement`, never `innerHTML`.

---

## 8. Builder Calls Made (Defaults Chosen)
1. **Batch quota = `5`** (configurable via `RECOMMENDATION_BATCH_QUOTA` between `5` and `6`) to match the requested `"Max 5-6"` range.
2. **Gemini model = `gemini-4-hydrogen`** on `POST https://generativelanguage.googleapis.com/v1/interactions` (`Api-Revision: 2026-05-20`, `store: false`, `thinking_level: "low"`), using zero-dependency `fetch` so no new npm dependencies are added.
3. **Open moderation for shared list:** Any visitor can add, sync, or remove pending/active friend recommendations (with an IP rate limit on `/api/recommendations/autofill` to protect `GEMINI_API_KEY` quota).
4. **Reversible duplicate move:** Moving a 750-catalog duplicate out of All Movies uses `suppressedCatalogIds` in `recommendations.json` rather than altering `underrated_recommendations.txt`; removing it from `Recommended` restores it to All Movies.
5. **UI respects existing `styles.css` Apple Studio design system** (light & dark themes) rather than introducing Tailwind or React.

---

## 9. Testing Strategy
- **`tests/recommendations.test.js`:**
  - Title/year normalization, duplicate detection across base catalog vs. pending vs. active (including remakes with different years).
  - Batch sync triggered at `pending.length === 5`, at `24h` elapsed (`batchWindowStartedAt + 24h`), and manually via `sync`.
  - Catalog duplicate suppression (`suppressedCatalogIds`) removes title from `normalItems` and moves it to `recommendedItems`; removing from `active` restores it.
  - Brand-new custom title gets sequential `rec-001` ID and appears in both `normalItems` and `recommendedItems`; deleting retains `retired` metadata for existing sessions.
  - Atomic save/load corruption fallback.
- **`tests/geminiAutofill.test.js`:**
  - Mocked `fetchImpl` testing `POST /v1/interactions` request headers (`x-goog-api-key`, `Api-Revision`), `response_format` JSON parsing from `steps` (`model_output`), missing key fallback, `found: false`, timeout/HTTP errors, and field clamping/sanitization.
- **`tests/server.test.js`:**
  - End-to-end HTTP tests for `/api/recommendations*`, `/api/catalog` updates, `/api/spin` and `/api/sessions/spin` with `filters.mode = 'recommended'`, `409` duplicate rejection, and session `Watching`/`Watched`/`Where to Watch` compatibility with `rec-001` items.
