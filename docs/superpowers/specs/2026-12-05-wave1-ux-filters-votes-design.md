# Wave 1 Design: UX Polish, Shortcuts, Era/Language Filters, +1 Votes & Friend Invite Link

**Date:** 2026-12-05
**Project:** Cinema Roulette (`Spin The Wheel`)
**Scope:** Wave 1 of 3 (followed by Wave 2: TMDB Posters/Runtime + Knockout Mode + AI Mood Wheel, and Wave 3: Upstash Redis Cloud Storage)
**Status:** Draft (pending builder check & user approval)

---

## 1. Goals & Scope

Wave 1 elevates everyday usability, filtering, and social friend-recommendation ergonomics while keeping zero new npm dependencies and preserving all existing `Cinema Roulette` functionality:

1. **Quick UX, Input & Unicode Polish:** Fix `textarea` font inheritance, preserve line breaks as spaces in multi-line synopses, support Unicode letters/numbers in title duplicate keys, avoid fabricating `'2024'` when Gemini omits a year, strip control chars before autofill length checks, wire `RECOMMENDATION_AUTOFILL_RATE_LIMIT` in `.env`, show inline removal feedback inside `#recommend-modal`, add mobile Media Pools horizontal-scroll cue, and unify empty `recommended` spin error messages.
2. **Keyboard Shortcuts:** Add `Space` (Spin), `/` (Focus Search), `R` (Reshuffle 24), and `M` (Toggle Mute) when no dialog/input is focused.
3. **Decade & Language Quick Filters:** Add Era (`All Eras`, `Pre-90s`, `90s`, `00s`, `10s`, `20s`) and Language (`All`, `English`, `Subtitled`) filters across client filtering, `filterCatalog`, `/api/spin`, and `/api/sessions/spin`.
4. **"+1 Vote" on Duplicate Recommendations (Uniform Wheel Odds):** Allow friends to upvote existing Pending or Active recommendations (`POST /api/recommendations/vote`) with vote counts & voter attribution shown as badges while keeping uniform cryptographic wheel odds.
5. **Submit-Only Friend Link (`?suggest=1`) + Optional `ADMIN_PIN` Moderation:** Allow sharing `/?suggest=1` for distraction-free friend submissions/votes, plus optional server-side `ADMIN_PIN` protection on `Sync Now` and `Remove` endpoints (`POST /api/recommendations/sync`, `POST /api/recommendations/remove`) with rate-limited verification.

### Non-Goals (Deferred to Waves 2 & 3)
- TMDB posters/runtime/trailers, Knockout/Elimination wheel mode, AI "Pick for Our Mood" wheel builder (Wave 2).
- Upstash Redis cloud persistence adapter for Vercel (Wave 3).
- Weighted spin odds by vote count (explicitly kept uniform per user decision).

---

## 2. Quick Polish & Bug Fixes

| Item | File(s) | Exact Behavior |
|---|---|---|
| `textarea` font inheritance | `public/styles.css` | Update `button, input, select, textarea, a` so `#rec-edit-synopsis` inherits `--font-sans`. |
| Multi-line synopsis spacing | `src/recommendations.js`, `src/geminiAutofill.js` | In `sanitizeText` / `sanitizeField`, replace `/[\r\n\t]+/g` with `' '` before stripping remaining `[\u0000-\u001f\u007f]`, then collapse `/\s+/g` to `' '`. |
| Unicode title normalization | `src/recommendations.js` | Change `normalizeTitleKey` regex from `/[^a-z0-9\s]/g` to `/[^\p{L}\p{N}\s]/gu` (keep NFKD + diacritic strip + `&` → ` and `). |
| No fake `'2024'` year | `src/geminiAutofill.js` | Return `year: resolvedYear` (`''` if Gemini omitted year) so `#rec-edit-year` stays blank for human entry rather than masquerading as `'2024'`. |
| Autofill title pre-strip & env rate limit | `src/server.js`, `.env.example` | Sanitize control characters before checking `rawTitle.length` in `POST /api/recommendations/autofill`; wire `RECOMMENDATION_AUTOFILL_RATE_LIMIT` in `createRuntimeHandler()` and document in `.env.example`. |
| Inline modal remove feedback | `public/app.js` | Set `els.recLookupStatus.textContent = 'Removed recommendation.'` inside `handleRemoveRecommendation` alongside `showToast`. |
| Unified empty recommended error | `src/server.js` | In stateful legacy `POST /api/spin`, return `'No active friend recommendations are unlocked yet.'` when `filters.mode === 'recommended'` and `recommendedItems.length === 0`. |
| Mobile scroll cue | `public/styles.css` | On `@media (max-width: 760px)`, apply subtle right-edge CSS mask gradient on `.filter-strip` (`mask-image: linear-gradient(to right, #000 90%, transparent 100%)`) so horizontal overflow reads clearly. |

---

## 3. Keyboard Shortcuts (`public/app.js`, `public/index.html`)

- Global `keydown` listener inspects event:
  - Skip if `e.ctrlKey || e.metaKey || e.altKey` or `e.isComposing`.
  - Skip if any `<dialog>` (`sessionModal`, `winnerModal`, `watchModal`, `recommendModal`) has `.open === true`.
  - Skip if `els.subcategoryPopover && !els.subcategoryPopover.hidden`.
  - Skip if `document.activeElement` matches `input, textarea, select, [contenteditable="true"]` (except `Escape` already handled for popover).
- Active shortcuts:
  - **`Space` (`e.code === 'Space'`):** `e.preventDefault()`, trigger `handleSpin()` if `!els.spinBtn?.disabled`.
  - **`/` (`e.key === '/'`):** `e.preventDefault()`, focus `els.filterSearch` and call `.select()`.
  - **`r` / `R`:** if `!els.reshuffleBtn?.disabled && !spinInFlight && !wheel.isSpinning()`, reshuffle 24 slices (`renderPoolAndWheel(false); wheel.nudgeSettle()`).
  - **`m` / `M`:** trigger `els.muteBtn?.click()`.
- Expose shortcut hints in `.broadsheet-colophon` (`Space Spin · / Search · R Reshuffle · M Mute`) and button `title` attributes (`Spin Wheel (Space)`, `Reshuffle 24 (R)`, `Mute / Unmute (M)`).

---

## 4. Decade & Language Quick Filters

### Server Filter Logic (`src/server.js`)
Extend `filterCatalog(items, filters = {})`:
- **`filters.decade`**: `'all'` (default) | `'pre1990'` | `'1990s'` | `'2000s'` | `'2010s'` | `'2020s'`.
  - Extract 4-digit start year via `extractStartYear(item.year)` (reusing helper from `src/watchProviders.js`); if `decade !== 'all'`, items without a valid 4-digit year do not match; otherwise match:
    - `'pre1990'`: `y < 1990`
    - `'1990s'`: `y >= 1990 && y <= 1999`
    - `'2000s'`: `y >= 2000 && y <= 2009`
    - `'2010s'`: `y >= 2010 && y <= 2019`
    - `'2020s'`: `y >= 2020`
- **`filters.language`**: `'all'` (default) | `'english'` | `'subtitled'`.
  - Inspect `String(item.language || '').trim()`:
    - `'english'`: `/english/i.test(lang) && !/subtitles/i.test(lang)`
    - `'subtitled'`: `/subtitles/i.test(lang) || !/english/i.test(lang)`
- In `pickRandomEligibleTitle`, validate `filters?.decade` and `filters?.language` against the allowed enums (throw `400` on invalid string/non-string values).

### UI Controls (`public/index.html`, `public/styles.css`, `public/app.js`)
- Inside `.filter-toolbar`, add a compact `.filter-quick-row`:
  - **Era group (`#filter-decade`):** segmented pill (`All Eras`, `Pre-90s`, `90s`, `00s`, `10s`, `20s`) using `data-decade`.
  - **Language group (`#filter-language`):** segmented pill (`All Langs`, `English`, `Subtitled`) using `data-language`.
- Update `activeFilters` in `public/app.js`: `{ types, tiers, subcategory, search, decade: 'all', language: 'all' }`.
- Update `getFilteredEligible()`, `#reset-filters-btn`, `#pool-summary-readout`, and `handleSpin()` (`spinFilters`) to include `decade` and `language`.

---

## 5. "+1 Vote" on Duplicate Friend Recommendations

### Store Changes (`src/recommendations.js`)
- `sanitizeStoredItem` preserves:
  - `votes`: positive integer (`Number.isInteger(entry.votes) && entry.votes >= 1 ? entry.votes : 1`).
  - `voters`: array of sanitized unique names (`<= 40` chars each, max `20` stored names), defaulting to `[recommendedBy]`.
- `addPendingRecommendation` initializes `votes: 1`, `voters: [clean.recommendedBy]`.
- `applyBatchSync` carries `votes` and `voters` from `pending` into `active` (and if a within-batch duplicate occurs in a crafted file, merges its vote).
- **New `voteRecommendation(recState, target, voterName)`:**
  - `target`: `{ pendingId?: string, id?: string }` (validated non-empty).
  - `cleanVoter = sanitizeText(voterName, 40)`.
  - Finds matching item in `recState.pending` (by `pendingId`) or `recState.active` (by `id`).
  - Returns `{ state: recState, found: false }` if not found.
  - Otherwise increments `votes = (item.votes || 1) + 1`; if `cleanVoter` is non-empty and not already present case-insensitively in `voters` (and `voters.length < 20`), appends `cleanVoter`.
  - Returns `{ state: nextState, found: true, location: 'pending' | 'active', entry: updatedEntry }`.

### HTTP Endpoint (`src/server.js`)
- **`POST /api/recommendations/vote`**:
  - Body: `{ pendingId?, id?, voterName? }` (`400` if neither `pendingId` nor `id` is non-empty string).
  - Runs inside `serializeRecommendationsState` (reconciles 24h expiry first, then calls `voteRecommendation`, saves if found; returns `404` if not found).
  - Returns `200`: `{ voted: true, location, entry, state, catalogMeta, serverNow }`.

### Frontend UI (`public/index.html`, `public/app.js`, `public/styles.css`)
- When `#rec-duplicate-banner` shows `kind === 'pending' || kind === 'active'`:
  - Reveal an inline **`+1 Vote (N)`** button (`#rec-vote-dup-btn`) right beside `#rec-accept-btn` using the Friend Name from `#rec-edit-friend` / `#rec-friend-input`.
  - Clicking `#rec-vote-dup-btn` posts to `/api/recommendations/vote`, updates state, displays `"Added +1 vote for <Title> (Total: N)!"` in `#rec-lookup-status` & `#rec-submit-feedback`, and refreshes modal/wheel metadata.
- Each Pending & Active row in `#recommend-modal` displays a compact `N vote(s)` badge and a `+1` mini-button (`rec-mini-btn`) to upvote in one click.
- `#program-note`, `#winner-badges`, and `#panel-browse` display vote counts when `item.votes > 1` (e.g., `· 3 votes` / badge `3 Votes`), while wheel selection remains strictly uniform (`A3`).

---

## 6. Submit-Only Friend Link (`?suggest=1`) & Optional `ADMIN_PIN`

### Server Configuration & Auth (`src/server.js`, `.env.example`, `README.md`)
- Env var `ADMIN_PIN=` (empty by default in `.env.example`; wired via `adminPin` option in `createAppHandler` and `process.env.ADMIN_PIN || ''` in `createRuntimeHandler()`).
- **`isAdminAuthorized(req, body, adminPin)`**:
  - If `!cleanAdminPin`, returns `true` (open moderation when unset).
  - Reads candidate from `req.headers['x-admin-pin']` (string) or `body?.adminPin` (string).
  - Compares SHA-256 hashes of `candidate` and `cleanAdminPin` with `crypto.timingSafeEqual`.
- Enforce on `POST /api/recommendations/sync` and `POST /api/recommendations/remove`:
  - Check failure-only `adminPinLimiter.isAllowed(ip, now)` first (`429` with `Retry-After` if blocked).
  - Verify PIN via `isAdminAuthorized`: on mismatch/missing, call `adminPinLimiter.recordFailure(ip, now)` and return `403` `{ error: 'Moderator PIN required.' }`; on match, call `adminPinLimiter.clearFailures(ip)`.
- **`POST /api/recommendations/verify-pin`**:
  - Shares the same failure-only `adminPinLimiter` (10 failed attempts / 10 min per IP, returning `429` with `Retry-After`—valid moderators are never throttled).
  - Body `{ adminPin }`: returns `200 { valid: true }` (clears failures) or `403 { valid: false, error: 'Invalid Moderator PIN.' }` (records failure).
- `GET /api/recommendations` and `GET /api/catalog` (`recommendationsMeta`) include `adminPinRequired: Boolean(cleanAdminPin)` (never exposes the PIN itself).

### Frontend UI (`public/index.html`, `public/app.js`, `public/styles.css`)
- **Friend Invite Link (`?suggest=1`):**
  - On startup, `isSuggestOnlyMode = new URLSearchParams(global.location.search).get('suggest') === '1'`.
  - When `isSuggestOnlyMode === true`:
    - Automatically opens `#recommend-modal` after initial catalog load completes (`openRecommendModal()`).
    - Keeps `#recommend-close-btn`, `Escape`, and backdrop dismissal enabled so friends can close the modal and browse/spin the wheel normally if they wish.
    - Whenever `#recommend-modal` is open under `?suggest=1`, hides moderation controls (`#rec-sync-now-btn`, `Remove` buttons, Moderator PIN unlock row, and Copy Invite button) and displays a banner `"Friend Invite Mode · Add a recommendation or +1 vote an existing pick"`.
  - When `isSuggestOnlyMode === false`:
    - Add **"Copy Friend Invite Link"** button (`#rec-copy-invite-btn`) in `#recommend-modal` header/batch bar that copies `${location.origin}${location.pathname}?suggest=1` via `navigator.clipboard.writeText` (with fallback prompt/status message) and shows `"Friend invite link copied!"` in `#rec-lookup-status`.
- **Moderator PIN Unlock Bar (`#rec-admin-bar`):**
  - Hidden when `adminPinRequired === false` or `isSuggestOnlyMode === true`.
  - When `adminPinRequired === true` and not yet unlocked in memory (`sessionAdminPin === ''`):
    - Displays `#rec-admin-pin-input` + `#rec-admin-unlock-btn`.
    - Disables `#rec-sync-now-btn` and `Remove` buttons until unlocked via `POST /api/recommendations/verify-pin`.
    - Once verified, stores `sessionAdminPin` in memory only (cleared on reload/lock button; sent via `X-Admin-Pin` header on `/sync` and `/remove`), shows `"Moderator Unlocked"` + `Lock` button. If a server call ever returns `403`, clears `sessionAdminPin` and prompts again.

---

## 7. Builder Calls Made (Defaults Chosen)
1. **Language classification rule:** Treat titles containing `subtitles` OR lacking `english` as `'subtitled'`, and titles containing `english` without `subtitles` as `'english'`—matching all 750 entries plus custom recommendations.
2. **Duplicate vote target:** Keep `POST /api/recommendations` returning `409` for programmatic API duplicate prevention while offering `+1 Vote` via `POST /api/recommendations/vote` and an inline `+1 Vote` UI button.
3. **Moderator PIN storage:** Stored in memory per tab only (`sessionAdminPin`) rather than `localStorage` so `localStorage` remains strictly limited to UI preferences (`cinema-roulette:prefs:v1`).
4. **Vote array cap:** Store up to `20` unique voter names in `voters[]` while allowing `votes` to increment unboundedly.
5. **Failure-only `ADMIN_PIN` throttling:** Use a failure-only sliding-window limiter (10 failed PIN attempts / 10 min per IP) shared across `/verify-pin`, `/sync`, and `/remove` so brute-force guesses hit `429` while valid moderators are never locked out.

---

## 8. Testing Strategy
- **`tests/recommendations.test.js`:** Unicode title keys (`千と千尋の神隠し`), multi-line newline-to-space sanitization, `voteRecommendation` on both pending and active items (case-insensitive voter deduplication, `voters` cap), and vote preservation across `applyBatchSync`.
- **`tests/geminiAutofill.test.js`:** Empty `year` stays `''` (no `'2024'` fabrication).
- **`tests/server.test.js`:** `filterCatalog` decade/language filters (including `400` validation on `/api/spin`), `POST /api/recommendations/vote` (`200`, `400`, `404`), `ADMIN_PIN` enforcement (`403` on `/sync` & `/remove`, `200` with `X-Admin-Pin`, `POST /api/recommendations/verify-pin` + shared failure-only `429` rate limiting on `/verify-pin`, `/sync`, and `/remove`, while `/vote` and `POST /api/recommendations` remain open), `RECOMMENDATION_AUTOFILL_RATE_LIMIT` env wiring, and control-char-only autofill rejection.
- **`tests/appFrontendGuards.test.js`:** Keyboard shortcuts (`Space`, `/`, `R`, `M`, ignored when modal open or input focused), `?suggest=1` auto-open & moderation hiding, Decade/Language filter reset, `+1 Vote` duplicate banner action, and Moderator PIN unlock state.
