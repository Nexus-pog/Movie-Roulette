# Wave 2 Design: TMDB Rich Media, Knockout Elimination Mode & AI Mood Wheel

**Date:** 2026-12-05
**Status:** Approved (autonomous multi-wave execution)

## Scope

Wave 2 delivers three high-impact viewer and group-play upgrades while preserving all `PRODUCT.md` invariants (`Cinema Roulette` branding, read-only `underrated_recommendations.txt`, zero new npm runtime dependencies, unconditional wheel physics, and prefs-only `localStorage`):

1. **TMDB Posters, Runtime & Trailer Link** in `#winner-modal`, `#watch-modal`, and Spotlight `#program-note` (gracefully hidden when `TMDB_API_KEY` is unset or TMDB lacks media).
2. **Knockout 5 Elimination Spin Mode** on the wheel stage (draw up to 5 finalists onto the wheel, eliminate landed slices round-by-round until 1 champion remains and opens the winner modal).
3. **AI "Pick for Our Mood" Wheel Builder** powered by Google Gemini Interactions API (`src/geminiClient.js` shared with `src/geminiAutofill.js`) and `POST /api/mood-wheel`.

---

## 1. TMDB Rich Media (`src/watchProviders.js`, `src/server.js`, `public/`)

- **Server (`src/watchProviders.js`)**:
  - When `findTmdbMatch(item)` resolves `{ id, mediaType }`, fetch `/${mediaType}/${id}?append_to_response=videos` alongside `/${mediaType}/${id}/watch/providers`.
  - Sanitize and attach `media`:
    - `posterUrl`: `https://image.tmdb.org/t/p/w342${poster_path}` when `poster_path` matches `/^\/[A-Za-z0-9._-]+$/`.
    - `runtimeMinutes`: positive integer from `details.runtime` (movies) or first element of `details.episode_run_time` (series).
    - `trailerUrl`: `https://www.youtube.com/watch?v=${v.key}` preferring official YouTube `Trailer`, then `Trailer`, then `Teaser`, with `v.key` validated against `/^[A-Za-z0-9_-]{6,20}$/`.
  - Keep `mode: 'links_only' | 'tmdb_plus_links'` and `tmdb` watch provider fields backwards-compatible (`media: null` when unavailable; failed details fetch never discards watch providers).
- **Security (`src/server.js`)**:
  - Update `STATIC_CSP` `img-src 'self' data:` -> `img-src 'self' data: https://image.tmdb.org;`.
- **Frontend**:
  - Validate `posterUrl` prefix (`https://image.tmdb.org/t/p/`) and `trailerUrl` prefix (`https://www.youtube.com/`).
  - Render poster thumbnail (with `onerror` auto-hide), runtime badge (`118m`), and `"Watch Trailer"` button inside `#winner-modal` and `#watch-modal`, plus runtime/poster preview on `#program-note` when cached.

---

## 2. Knockout 5 Elimination Mode (`public/index.html`, `public/styles.css`, `public/app.js`)

- Add `Knockout 5` (`data-mode="knockout"`) inside `#wheel-mode-group` and a `#knockout-hud` panel inside `.wheel-stage`.
- Draw up to 5 distinct eligible titles from the active pool (`2..5` titles -> elimination rounds; if only 1 eligible title exists, immediately crown/offer standard spin).
- Each spin in Knockout mode uses `cryptoRandomInt` over remaining contenders, animates the wheel to the landed slice, marks that contender eliminated in `#knockout-hud`, shrinks remaining contenders on the wheel, and repeats until 1 survivor remains.
- When 1 survivor remains, automatically crown it Champion, record selection on server if signed in (`POST /api/sessions/select`) or `guestExcludedIds` if guest, update Spotlight, and open `#winner-modal` with `"KNOCKOUT CHAMPION"` kicker.
- Changing filters, changing mode, clicking `"Reset Bracket"`, or starting Mood Wheel cleanly clears Knockout state.

---

## 3. AI "Pick for Our Mood" Wheel Builder (`src/geminiClient.js`, `src/geminiMood.js`, `src/server.js`, `public/`)

- **Shared Gemini Client (`src/geminiClient.js`)**:
  - Consolidate `DEFAULT_GEMINI_MODEL`, `DEFAULT_FALLBACK_MODELS`, Interactions API `v1` request + transient retry fallback (`429/502/503/504`), `sanitizeField`, `stripMarkdownCodeFence`, and `extractInteractionOutputText` for both `geminiAutofill` and `geminiMood`.
- **Mood Service (`src/geminiMood.js`)**:
  - `POST /api/mood-wheel` accepts `{ mood, count = 8, filters = {} }`, validates `mood` (3–240 chars after control-char strip, `400` on invalid), shares IP rate limiter (`autofillLimiter`), pre-filters eligible catalog items by `filters`, and sends compact candidate summaries (`<= 120` stratified/keyword-scored items) to Gemini with strict JSON schema `{ rationale, selectedIds }`.
  - Validates every returned ID strictly against eligible catalog items (deduplicated, capped at `count`, clamped `4..24`).
- **Frontend (`#mood-modal`, `#mood-banner`)**:
  - Modal with preset mood chips + prompt input + wheel slice count (`6`, `8`, `12`).
  - Builds a live custom Mood Wheel (`wheelMode = 'mood'`) displaying Gemini's short rationale in `#mood-banner` with an `"Exit Mood Wheel"` button. Spins select cryptographically from the mood slices and log authenticated picks via `/api/sessions/select`.
