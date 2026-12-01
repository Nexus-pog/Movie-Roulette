# Private Sessions, Where to Watch & Watched Ratings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add private server-persisted Session ID + password authentication, region-aware "Where to Watch" streaming lookups (movies, series, anime), and inline SVG 1–5 star ratings with optional notes on watched titles while keeping every session invisible to other users.

**Architecture:** Preserve the zero-dependency Node.js (`node:http`, `node:crypto`, `node:fs`) and vanilla ES/IIFE (`window.CR`) frontend stack alongside all legacy `/api/catalog`, `/api/state`, `/api/spin`, `/api/restore`, and `/api/archive-now` routes tested by `npm test`. Introduce an isolated hashed-filename server session store (`src/sessions.js`) with `scrypt` password hashing, HMAC-SHA256 `HttpOnly` session cookies, per-session write mutexes, and zero session directory enumeration; add a cached TMDB + zero-key curated link resolver (`src/watchProviders.js`); extend `src/state.js` with idempotent optional ratings; and integrate the new UI into `public/` using `DESIGN.md` broadsheet tokens without altering the locked desktop `1376x768` hero height or violating motion rules.

**Tech Stack:** Node.js (`type: "module"`, zero external npm packages), `node:crypto` (`scrypt`, `timingSafeEqual`, `createHmac`, `createHash`, `randomBytes`, `randomInt`), built-in `fetch` + `AbortSignal.timeout`, `node:test`, vanilla HTML/CSS/JS + GSAP (`public/vendor/gsap.min.js`).

**Design & Product Docs:** `DESIGN.md`, `.impeccable/design.json`, `PRODUCT.md`

---

## Global Constraints

- **Strictly read-only catalog:** Never modify `underrated_recommendations.txt`.
- **Zero external npm dependencies:** Do not add third-party packages to `package.json`; rely exclusively on Node.js built-ins and bundled `public/vendor/` scripts.
- **Backward API compatibility:** Existing routes (`GET /api/catalog`, `GET /api/state`, `POST /api/spin` including `stateless` and `excludeIds`, `POST /api/restore`, `POST /api/archive-now`) and all 16 existing tests in `npm test` must remain passing without weakening assertions.
- **Strict privacy invariant:** Never expose a session directory/list endpoint, never read/leak `state.json` or other sessions' IDs to signed-out browser clients, never store private watchlists or session rosters in `localStorage`, and purge any legacy `cinema-roulette:sessions:v1` key cleanly on boot.
- **Cinematheque Repertory Program aesthetic (`DESIGN.md`):** Use `#f6ebe3` warm bone, `#ede3cc` warm linen, `#141211` ink, `#c5391e` / `#b13119` vermilion, `#182756` cobalt, `1.5px–2.25px` ink rules, `4px–6px` radii, zero box-shadows, inline SVG icons only (never Unicode star glyphs `★`/`☆` or emojis), and keep all animations active unconditionally (do NOT obey `prefers-reduced-motion`).
- **Workspace hygiene:** No `.git` repository exists in this workspace; verify tasks via `node --test` and browser checks rather than git commits.

---

## Review Focus

- **Concurrent mutation race within a single session (`saveState` & per-session updates):** Rapid clicks (e.g., `Mark Watched` + immediate rating edit, or two friends sharing one Session ID) previously risked colliding on `${stateFilePath}.${process.pid}.tmp` or losing one write via read-modify-write overwrite; `saveState` must use a unique per-write temp suffix and `src/sessions.js` must serialize mutations per `sessionId` via an in-memory promise queue.
- **Session ID & password boundary / anti-enumeration:** Submitting an unknown Session ID vs. a wrong password to `POST /api/sessions/login` must both return identical `401 { error: 'Invalid session ID or password.' }` after running a dummy `scrypt` comparison (preventing timing/existence leaks), and per-IP failed logins must throttle cleanly with `429`.
- **Unrated legacy entries & rating clearance:** Adding rating support to `src/state.js` must NOT attach empty `rating`/`ratingNote`/`ratedAt` properties onto unrated entries (preserving exact `assert.deepEqual` parity in `tests/state.test.js`), and passing `rating: null` must cleanly remove ratings while leaving `id`, `selectedAt`, `expiredAt`, and `archivedReason` intact.
- **Series/multi-year strings & TMDB/API failure degradation:** Catalog entries with multi-year spans (`2014–2017`, `2007–present`), `'other'` documentary types, network timeouts, HTTP errors, or missing `TMDB_API_KEY` must gracefully extract the first 4-digit year, retry yearless if needed, cache misses briefly, and always return valid zero-key curated watch links without delaying or failing the caller.
- **Cookie revocation & Sign-Out cleanup across shared browsers:** Signing out (`POST /api/sessions/logout`) or calling an expired/stale `tokenVersion` cookie must immediately clear `cr_session`, return `{ authenticated: false, session: null }`, and wipe in-memory `Currently Watching` / `Watched` / `Rating` DOM & JS state on the client so the next person opening that browser sees only the locked private prompt.

---

## Planned File Map

- Modify: `src/state.js` — Unique atomic `.tmp` naming, safe optional rating persistence in `loadState`, optional rating payload in `archiveNow`, new pure `rateArchivedItem` helper.
- Create: `src/sessions.js` — Validated session ID/password checks, hashed disk paths (`sessions/<sha256>.json`), persistent `.auth-secret`, `scrypt` hashing + constant-time verify, HMAC-SHA256 cookie sign/verify with `tokenVersion`, per-IP failed-login rate limiter, per-session write mutex, private session store API.
- Create: `src/watchProviders.js` — Curated zero-key region-aware search links for `movie`, `tv`, `anime_series`, `anime_movie`, `other`, plus optional TTL-cached TMDB Watch Providers resolver with 4.5s timeout fallback.
- Modify: `src/server.js` — Wire `sessionsDir`, `authSecret`, `tmdbApiKey`, `defaultWatchRegion`, `loginRateLimit` options into `createAppServer`, add `/api/sessions/*` and `GET /api/where-to-watch` routes.
- Modify: `tests/state.test.js` — Unit tests for `rateArchivedItem`, `archiveNow` with initial rating/note, `rating: null` clearance, corrupt rating sanitization on `loadState`, and existing unrated deep-equality preservation.
- Create: `tests/sessions.test.js` — Unit & concurrency tests for registration/duplicate conflict, `scrypt` verify, constant-time/anti-enumeration login error parity, signed cookie tamper/expiry/`tokenVersion` checks, login rate limiting, per-session mutex serialization, and zero public enumeration.
- Create: `tests/watchProviders.test.js` — Unit tests for movie/TV/anime/other curated links, multi-year extraction (`2014–2017`), mocked TMDB search+provider resolution, yearless retry fallback, TTL caching, and timeout/`TMDB_API_KEY` missing degradation.
- Modify: `tests/server.test.js` — Integration tests for full private session cookie lifecycle (`me`, `register`, `login`, `spin`, `archive-now` with rating, `rate`, `restore`, `logout`), unauthenticated `401` enforcement, cross-session isolation, and `/api/where-to-watch`.
- Modify: `public/index.html` — Update `#session-modal` (Sign In / Create Session / Signed-In Region & Sign Out — remove `#session-list`), add `#watch-modal` reusable Where-to-Watch sheet, add `.where-to-watch-panel` + initial rating strip in `#winner-modal`, add compact Where-to-Watch trigger in `#program-note`.
- Modify: `public/styles.css` — Style private auth tabs/forms, locked ledger card, `#watch-modal` & `.where-to-watch-panel` provider pills/links, inline SVG 5-star rating strip & compact note editor, watched sort/filter toggle, keeping `1376x768` desktop hero and `390x844` mobile broadsheet crisp and zero-shadow.
- Modify: `public/app.js` — Replace `localStorage` session store with `GET/POST /api/sessions/*` state sync, purge legacy `cinema-roulette:sessions:v1`, wire guest stateless fallback vs signed-in private ledger, integrate reusable SVG star control & debounced/explicit note editor, region-aware `/api/where-to-watch` fetching & modal caching.
- Modify: `public/animations.js` — Add GSAP animations for star fill pop/stagger, `#watch-modal` open/close, and private ledger unlock/lock state transitions.
- Modify: `PRODUCT.md` — Update product documentation to match server-persisted private sessions, Where-to-Watch links/TMDB integration, and Watched title ratings.

---

### Task 1: State Layer Extensions for Ratings & Concurrent Atomic Saves

**Files:**
- Modify: `src/state.js` (`saveState`, `loadState`, `archiveNow`, add `rateArchivedItem`)
- Test: `tests/state.test.js`

**Interfaces:**
- Preserves existing exports: `TWENTY_FOUR_HOURS_MS`, `loadState(stateFilePath)`, `saveState(stateFilePath, state)`, `reconcileExpired(state, nowMs)`, `addSelection(state, id, nowMs)`, `restoreItem(state, id)`, `archiveNow(state, id, nowMs, ratingOptions?)`
- Produces: `rateArchivedItem(state, id, { rating, note }, nowMs = Date.now()) -> { activeQueue, archived }` and throws an Error with `.statusCode = 400` on invalid `rating` (not `null` and not integer `1..5`) or if `id` is not in `archived`.

- [ ] **Step 1: Write failing tests in `tests/state.test.js`**

Add tests covering:
1. `rateArchivedItem` sets `rating` (`1..5`), trimmed `ratingNote` (clamped at 240 chars, stripped control chars), and `ratedAt` on an archived entry; passing `rating: null` + empty note clears `rating`, `ratingNote`, and `ratedAt` keys cleanly.
2. `rateArchivedItem` throws validation error (`statusCode === 400`) when rating is `0`, `6`, `3.5`, `'5'`, or when `id` is not in `state.archived`.
3. `archiveNow(state, id, nowMs, { rating: 4, note: 'Sharp thriller' })` records both archive fields and valid initial rating atomically, and updates rating if the item is already archived.
4. `loadState` drops corrupted rating values (`rating: 9`, `rating: 2.5`, non-string `ratingNote`) while preserving valid ones and keeping unrated entries free of extra keys.
5. Parallel `saveState` calls in the same process do not fail with sibling `.tmp` collision errors.

- [ ] **Step 2: Run state tests to verify failure**

Run: `node --test tests/state.test.js`
Expected: FAIL (`rateArchivedItem` is not exported / initial rating test fails).

- [ ] **Step 3: Implement `saveState`, `loadState` sanitization, `archiveNow` options, and `rateArchivedItem` in `src/state.js`**

1. Import `crypto` from `node:crypto`. In `saveState`, use `${stateFilePath}.${process.pid}.${crypto.randomUUID()}.tmp`.
2. Add helper `normalizeRatingPayload({ rating, note }, nowMs)`:
   - Validate `rating === undefined || rating === null || (Number.isInteger(rating) && rating >= 1 && rating <= 5)`; throw Error with `err.statusCode = 400` otherwise.
   - Normalize `note`: accept `undefined`, `null`, or `string` (throw `400` if non-string truthy value); strip ASCII control chars `[\u0000-\u001f\u007f]`, trim, slice `0..240`.
   - Return `{ rating: rating ?? null, note: cleanNote }` plus helper to apply/omit keys cleanly so unrated items carry no `rating`/`ratingNote`/`ratedAt` keys.
3. Update `loadState`: sanitize any existing `e.rating` (must be integer `1..5`), `e.ratingNote` (string <= 240 chars), `e.ratedAt` (finite number) cleanly without adding undefined/null keys when absent.
4. Update `archiveNow(state, id, nowMs = Date.now(), ratingPayload = null)`: archive as before; if `ratingPayload` is provided (`rating != null` or non-empty `note`), apply normalized rating fields both on newly archived items and existing archived matches.
5. Export `rateArchivedItem(state, id, payload, nowMs = Date.now())`: verify `id` exists in `state.archived` (else throw `400` Error `'Title must be in Watched before rating.'`), validate payload, return updated immutable `{ activeQueue: state.activeQueue, archived }` list.

- [ ] **Step 4: Run state tests to verify pass**

Run: `node --test tests/state.test.js`
Expected: PASS (all existing + new state tests green).

---

### Task 2: Private Session Store, Scrypt Auth, Signed Cookies & Anti-Enumeration

**Files:**
- Create: `src/sessions.js`
- Create: `tests/sessions.test.js`

**Interfaces:**
- Consumes: `loadState`, `saveState`, `reconcileExpired`, `addSelection`, `restoreItem`, `archiveNow`, `rateArchivedItem` from `./state.js`
- Produces: `createSessionManager({ sessionsDir, authSecret?, loginRateLimit? })` returning:
  - `validateSessionId(rawId) -> { ok, id?, error? }` (`/^[a-z0-9][a-z0-9_-]{2,31}$/` after trim+lowercase)
  - `validatePassword(rawPassword) -> { ok, password?, error? }` (`typeof === 'string'`, trimmed non-empty, length `8..128`)
  - `registerSession(rawId, rawPassword, nowMs?, isSecure?) -> Promise<{ session, cookieHeader }>` (throws `400` invalid input, `409` `{ error: 'Session ID is unavailable.' }` on existing ID)
  - `loginSession(rawId, rawPassword, clientKey, nowMs?, isSecure?) -> Promise<{ session, cookieHeader }>` (throws `429` if rate-limited, `401` `'Invalid session ID or password.'` identically on missing ID or bad password after running dummy `scrypt`)
  - `authenticateRequest(req, nowMs?) -> Promise<PublicSession | null>` (parses `cr_session` cookie, checks HMAC via `timingSafeEqual`, expiry, and `tokenVersion === record.tokenVersion`)
  - `buildLogoutCookieHeader(req?) -> string` (`cr_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`)
  - `mutateSessionState(sessionId, mutatorFn, nowMs?) -> Promise<PublicSession>` (runs inside per-`sessionId` async mutex, loads + reconciles 24h expiry, applies `mutatorFn`, saves atomically, returns sanitized `{ id, createdAt, activeQueue, archived }`)
  - Helper `sanitizeSessionForClient(record)` omitting `passwordHash`, `passwordSalt`, and `tokenVersion`.

- [ ] **Step 1: Write failing tests in `tests/sessions.test.js`**

Test suite covering:
1. Session ID and password validation rules (rejects `../etc`, spaces, `<3` chars, `>32` chars, short `<8` passwords, whitespace-only passwords; normalizes uppercase IDs consistently).
2. `registerSession` writes hashed filename (`sha256(id).slice(0, 32).json`, verifying `sessionId` does not appear as filename on disk), hashes password with `scrypt` + per-session salt, issues signed `HttpOnly; SameSite=Lax` cookie, returns sanitized session (never exposing `passwordHash` or `passwordSalt`).
3. Duplicate `registerSession` fails with `statusCode === 409`.
4. `loginSession` verifies valid password, returns identical `401` `'Invalid session ID or password.'` for both unknown Session ID and wrong password, and throttles after threshold failed attempts (`statusCode === 429`).
5. `authenticateRequest` validates valid cookie across fresh `createSessionManager` instances (persisted `.auth-secret`), rejects tampered signature, rejects expired `exp`, rejects cookie with stale `tokenVersion`.
6. Concurrent `mutateSessionState` calls (e.g., 5 parallel `addSelection`/`rateArchivedItem` calls for the same session) preserve all updates cleanly via per-session mutex serialization.

- [ ] **Step 2: Run session tests to verify failure**

Run: `node --test tests/sessions.test.js`
Expected: FAIL (`Cannot find module '../src/sessions.js'`).

- [ ] **Step 3: Implement `src/sessions.js`**

1. Persist/load 32-byte hex `.auth-secret` inside `sessionsDir` (`fs.writeFileSync(..., { mode: 0o600 })` on creation) when `authSecret` is omitted.
2. Hash passwords via `promisify(crypto.scrypt)(password, saltHex, 64, { N: 16384, r: 8, p: 1 })` and precompute a dummy hash at startup so `loginSession` runs a full `scrypt` comparison even when the session file doesn't exist.
3. Implement `serializeSessionMutation(id, fn)` chaining promises in a `Map<string, Promise>` cleaned up on settlement.
4. Keep no listing/index method exposed over HTTP; map `cookieHeader` with `; Secure` only when `req.headers['x-forwarded-proto'] === 'https'` or `req.socket?.encrypted`.

- [ ] **Step 4: Run session tests to verify pass**

Run: `node --test tests/sessions.test.js`
Expected: PASS.

---

### Task 3: Region-Aware Where-to-Watch Links & Cached TMDB Watch Providers Service

**Files:**
- Create: `src/watchProviders.js`
- Create: `tests/watchProviders.test.js`

**Interfaces:**
- Consumes: Catalog item `{ id, title, year, type, language, subcategory }`
- Produces:
  - `validateRegion(region) -> string` (uppercases valid `/^[A-Z]{2}$/` code, defaults `null` on invalid, fallback `'US'`)
  - `extractStartYear(yearStr) -> string` (first 4-digit year e.g. `'2014–2017'` -> `'2014'`)
  - `buildCuratedWatchLinks(item, region = 'US') -> Array<{ label: string, kind: string, url: string }>`
  - `createWatchProviderService({ apiKey = '', fetchImpl = fetch, cacheTtlMs = 86400000, missCacheTtlMs = 3600000, timeoutMs = 4500 })` exposing `resolveWhereToWatch(item, region = 'US') -> Promise<{ id, region, mode, tmdb, links }>`

- [ ] **Step 1: Write failing tests in `tests/watchProviders.test.js`**

Test suite covering:
1. `buildCuratedWatchLinks` returns region-specific `JustWatch` + `IMDb` + `TMDB` + `Letterboxd`/`Watch Search` for movies/TV/other, and replaces `Letterboxd` with `Crunchyroll` + `AniList` for `anime_series` / `anime_movie`.
2. `extractStartYear('2014–2017')` returns `'2014'`, and `extractStartYear('2007–present')` returns `'2007'`.
3. When `apiKey` is empty, `resolveWhereToWatch` makes zero `fetch` calls and returns `mode: 'links_only'`, `tmdb: null`, and valid `links`.
4. With mocked `fetchImpl` + `apiKey`, `resolveWhereToWatch`:
   - searches TMDB `/3/search/movie` or `/3/search/tv` (and retries without year when initial year-filtered query returns `results: []`),
   - handles `type: 'other'` via `/3/search/multi`,
   - fetches `/3/{media}/{id}/watch/providers` and extracts regional `flatrate`, `free`, `ads`, `rent`, `buy` arrays (`provider_name`, `provider_id`) + attribution string + TMDB JustWatch link,
   - serves repeated calls for `(id, region)` from in-memory cache without re-invoking `fetchImpl`.
5. When `fetchImpl` rejects or times out or returns HTTP `500`, `resolveWhereToWatch` resolves gracefully with `mode: 'links_only'`, `tmdb: null`, and full curated `links` (never throwing).

- [ ] **Step 2: Run watch providers tests to verify failure**

Run: `node --test tests/watchProviders.test.js`
Expected: FAIL (`Cannot find module '../src/watchProviders.js'`).

- [ ] **Step 3: Implement `src/watchProviders.js`**

1. Build clean HTTPS URLs with `encodeURIComponent`, lowercasing `region` for JustWatch path segment (`/us/search?q=...`, `/in/search?q=...`, etc.).
2. Implement bounded LRU/FIFO cache (`Map`, evict oldest entry once `size > 1000`) keyed by `${item.id}:${region}`.
3. Enforce `AbortSignal.timeout(timeoutMs)` on TMDB requests with `Accept: application/json` header and `api_key` query parameter on `https://api.themoviedb.org/3/...` (strictly keeping `apiKey` out of returned payloads and error logs).

- [ ] **Step 4: Run watch providers tests to verify pass**

Run: `node --test tests/watchProviders.test.js`
Expected: PASS.

---

### Task 4: Server API Routes for Private Sessions, Ratings & Where to Watch

**Files:**
- Modify: `src/server.js` (extend `createAppServer` options, add `/api/sessions/*` and `GET /api/where-to-watch`, pass runtime env options in CLI entrypoint)
- Modify: `tests/server.test.js` (add full HTTP integration tests alongside existing tests)

**Interfaces:**
- Extends `createAppServer({ catalogPath, statePath, sessionsDir?, authSecret?, publicDir, tmdbApiKey?, defaultWatchRegion?, loginRateLimit?, watchProviderService? })`
- Routes added:
  - `GET /api/sessions/me` -> `200 { authenticated, session, serverNow }`
  - `POST /api/sessions/register` -> `201 { authenticated: true, session, serverNow }` + `Set-Cookie: cr_session=...`
  - `POST /api/sessions/login` -> `200 { authenticated: true, session, serverNow }` + `Set-Cookie: cr_session=...` | `401` | `429`
  - `POST /api/sessions/logout` -> `200 { authenticated: false, session: null }` + clearing `Set-Cookie`
  - `POST /api/sessions/spin` (requires valid cookie; `401` if unauthenticated) -> excludes session's `activeQueue` + `archived`, returns `200 { selected, session, serverNow }`
  - `POST /api/sessions/select` (requires valid cookie; `{ id }`) -> idempotently adds a catalog title ID (such as a guest spin kept after sign-in) to session's `activeQueue`, returns `200 { session, serverNow }`
  - `POST /api/sessions/archive-now` (requires valid cookie; accepts `{ id, rating?, note? }`) -> `200 { session, serverNow }`
  - `POST /api/sessions/restore` (requires valid cookie; `{ id }`) -> `200 { session, serverNow }`
  - `POST /api/sessions/rate` (requires valid cookie; `{ id, rating, note? }`) -> `200 { session, serverNow }`
  - `GET /api/where-to-watch?id=<id>&region=<CC>` -> `200 { id, region, mode, tmdb, links }` (`400` if missing/invalid `id` or malformed `region`)

- [ ] **Step 1: Add failing HTTP integration tests in `tests/server.test.js`**

Add tests checking:
1. Unauthenticated `GET /api/sessions/me` returns `200 { authenticated: false, session: null }` and unauthenticated `POST /api/sessions/spin` / `archive-now` / `restore` / `rate` all return `401`.
2. `POST /api/sessions/register` returns `201` with `Set-Cookie` `HttpOnly` + `SameSite=Lax`, and JSON never contains `passwordHash` or `passwordSalt`; `POST /api/sessions/login` rejects missing ID and wrong password with matching `401`.
3. Two separate sessions (`session-alpha` and `session-beta`) maintain strictly isolated `activeQueue`, `archived`, and `rating` / `ratingNote` values; spins in `session-alpha` do not exclude items from `session-beta`, and `logout` clears cookie + `GET /api/sessions/me` returns `{ authenticated: false, session: null }`.
4. `POST /api/sessions/archive-now` with `{ id, rating: 5, note: 'Masterpiece' }` and subsequent `POST /api/sessions/rate` (`{ id, rating: 3, note: 'Updated' }` and `rating: null`) persist across server re-reads (`GET /api/sessions/me`), returning `400` if `rating: 6` or `id` is not watched.
5. Non-JSON POST without `Content-Type: application/json` (e.g. `application/x-www-form-urlencoded`) to `/api/sessions/*` returns `415` CSRF guard.
6. `GET /api/where-to-watch?id=001&region=US` returns `200` with links (and optional TMDB data via injected `watchProviderService`); unknown `id` or invalid `region=USA` returns `400`.
7. No `/api/sessions` directory listing endpoint exists (returns `404`).

- [ ] **Step 2: Run full test suite to verify new tests fail**

Run: `npm test`
Expected: Existing 16 tests PASS, newly added `tests/server.test.js` assertions FAIL.

- [ ] **Step 3: Wire routes cleanly into `src/server.js`**

1. Default `sessionsDir = rawSessionsDir || path.join(path.dirname(path.resolve(statePath)), 'sessions')` so isolated test temp dirs never touch repo root.
2. Add small `requireJsonContentType(req)` helper returning `415` on non-JSON `POST /api/sessions/*` requests.
3. Add `requireAuthSession(req, res)` helper using `sessionManager.authenticateRequest(req)`.
4. Expose optional `setCookieHeaders` support in `sendJson(res, status, payload, extraHeaders = {})` (keep `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`).
5. Update CLI startup block (`src/server.js:266-276`) to pass `sessionsDir: path.resolve('sessions')`, `tmdbApiKey: process.env.TMDB_API_KEY || ''`, `defaultWatchRegion: process.env.WATCH_REGION || 'US'`.

- [ ] **Step 4: Run full backend test suite**

Run: `npm test`
Expected: All unit & integration tests across `parser.test.js`, `state.test.js`, `sessions.test.js`, `watchProviders.test.js`, and `server.test.js` PASS with 0 skipped tests.

---

### Task 5: Private Session Auth Modal, Locked Ledgers & Client State Cleanup

**Files:**
- Modify: `public/index.html` (`#session-modal`, masthead session pill)
- Modify: `public/styles.css` (auth mode tabs, password field + eye icon toggle, locked ledger card, signed-in session summary & region control)
- Modify: `public/app.js` (remove `SESSIONS_STORAGE_KEY` & purge legacy `cinema-roulette:sessions:v1`, implement `/api/sessions/me|register|login|logout|spin|archive-now|restore`, guest stateless spin fallback, Sign In prompt inside empty ledgers & `#winner-modal`)
- Modify: `public/animations.js` (GSAP modal transitions & private ledger unlock/lock animation)

**Interfaces:**
- Consumes server endpoints: `GET /api/sessions/me`, `POST /api/sessions/register`, `POST /api/sessions/login`, `POST /api/sessions/logout`, `POST /api/sessions/spin`, `POST /api/sessions/select`, `POST /api/sessions/archive-now`, `POST /api/sessions/restore`, plus fallback stateless `POST /api/spin` for signed-out guests.
- Exposes on client `app.js`: `sessionState = { authenticated: boolean, session: { id, createdAt, activeQueue, archived } | null }`, `clearPrivateViewState()`, `openSessionModal(defaultTab?, pendingPickId?)`.

- [ ] **Step 1: Update `#session-modal` and masthead button defaults in `public/index.html`**

1. Set default signed-out masthead session button text to `"Private · Sign In"` so initial paint never flashes a fake session name before `GET /api/sessions/me` resolves.
2. Replace `#session-list` and `.new-session-form` inside `<dialog id="session-modal">` with two clean panels:
   - Signed-Out Auth View: segmented tab bar (`Sign In` / `Create Private Session`), `Session ID` input (`pattern="[a-z0-9][a-z0-9_-]{2,31}"`), optional `"Generate ID"` button on Create tab, `Password` input (`minlength="8"`) with an inline SVG eye show/hide toggle button, `Confirm Password` on Create tab, and `#session-feedback` status line.
   - Signed-In View: active `Session ID` plate, compact ledger tallies (`Watching`, `Watched`, `Avg Rating`), **Watch Region** `<select>` (`US`, `IN`, `GB`, `CA`, `AU`, `DE`, `JP`), `"Switch Session"` toggle, and `"Sign Out & Lock View"` action button.

- [ ] **Step 2: Style private auth modal and locked ledger states in `public/styles.css`**

Style with `DESIGN.md` tokens (`--bg-paper`, `--bg-linen`, `--ink`, `--cobalt`, `--vermilion`, `1.75px` ink rules, `5px–6px` radii, zero shadows):
- `.auth-tabs`, `.auth-tab.is-active` (`background: var(--ink)`, `color: var(--bg-paper)`), `.password-field-wrap` with accessible focus ring and SVG eye button.
- `.ledger-locked-card` inside `#panel-queue` / `#panel-archive` featuring an inline SVG repertory lock mark (`viewBox="0 0 24 24"`), `"Private Ledger Locked"` heading, short explanation, and `"Sign In / Create Session"` cobalt/vermilion CTA button.
- `.dossier-stats` additions below the fold showing signed-in session rating summary cleanly (`0` layout impact above the fold at `1376x768`).

- [ ] **Step 3: Refactor `public/app.js` & `public/animations.js` for strict private session sync**

1. Remove `SESSIONS_STORAGE_KEY`, `loadSessions()`, `saveSessions()`, and delete `localStorage.removeItem('cinema-roulette:sessions:v1')` inside `init()` so legacy plaintext friend sessions are scrubbed. Keep only non-private UI prefs (`cinema-roulette:prefs:v1` storing `{ muted, watchRegion }`).
2. Add `apiJson(url, options)` helper (`credentials: 'same-origin'`, `headers: { 'Content-Type': 'application/json' }`, explicit `401` handling that resets UI safely to signed-out locked state if cookie expired or was revoked).
3. On `init()` (HTTP/HTTPS mode): fetch `/api/catalog` + `/api/sessions/me` in parallel.
   - If authenticated: hydrate `Currently Watching` & `Watched`, sync active exclusions for wheel draws.
   - If unauthenticated: render locked prompt in `Currently Watching` / `Watched`, allow stateless wheel spins via `POST /api/spin` (`{ stateless: true, filters, excludeIds: guestExcluded }`), and keep `#winner-modal` clearly labeled `"Guest Spin (Unlisted)"` with `"Sign In to Save"` button (remembering `pendingSaveId` in memory only until signed in, then calling `POST /api/sessions/select` `{ id: pendingSaveId }` to add it to `activeQueue`).
   - In offline `file://` preview (`setupOfflinePreview()`): clearly mark `"Offline Preview · Server required for Private Sessions"`.
4. Implement `"Generate ID"` (`reel-` / cinema-word + 4 random hex chars from `crypto.getRandomValues`) inside Create tab.
5. Implement `"Sign Out & Lock View"`: call `POST /api/sessions/logout`, clear `sessionState` and `pendingSaveId`, close modal, re-render locked ledgers immediately, and preserve guest/catalog browse view cleanly.
6. Update `public/animations.js` with `animateLedgerUnlock(panelEl)` and modal enter/leave tweens (no `prefers-reduced-motion` guard).

- [ ] **Step 4: Run backend tests and verify signed-out / signed-in isolation in browser**

Run: `npm test`
Manual / Playwright check: Open `http://127.0.0.1:3000/`, verify zero sessions listed, confirm `localStorage` has no watchlist data, register session `noir-club-01`, spin & save, open an incognito/clean context to confirm `Currently Watching` / `Watched` show locked state with zero visibility into `noir-club-01`, sign in with wrong password -> `401` message, sign in with correct password -> ledger restores, click Sign Out -> client state clears immediately.

---

### Task 6: "Where to Watch" Modal, Provider Badges & Hero Program Note Integration

**Files:**
- Modify: `public/index.html` (add `<dialog id="watch-modal">`, add `.where-to-watch-panel` inside `#winner-modal`, add compact `"Where to Watch"` button inside `#program-note`)
- Modify: `public/styles.css` (style `.where-to-watch-panel`, `.watch-provider-groups`, `.watch-provider-pill`, `.watch-link-grid`, `.watch-trigger-btn` preserving `1376x768` hero bounds)
- Modify: `public/app.js` (client cache for `/api/where-to-watch`, `renderWhereToWatchPanel(container, data, item)`, open `#watch-modal` from `#program-note` and any ledger/browse row, region selector synchronization)
- Modify: `public/animations.js` (stagger entrance for provider badges / watch links and `#watch-modal` reveal)

**Interfaces:**
- Consumes: `GET /api/where-to-watch?id=<id>&region=<CC>` (plus static fallback `buildClientWatchLinks(item, region)` for offline `file://` preview)
- Produces: `openWatchModal(item)` wired across `#program-note`, `#panel-queue`, `#panel-archive`, and `#panel-browse`, plus inline rendering inside `#winner-modal`.

- [ ] **Step 1: Add markup for `.where-to-watch-panel`, `#watch-modal`, and `#program-note` trigger in `public/index.html`**

1. Inside `#program-note` action bar: add a single compact inline button `id="program-watch-btn"` (`"Where to Watch"` + crisp SVG external/play-reel icon) so desktop first-viewport height stays locked within `768 * var(--px)`.
2. Inside `#winner-modal` between `#winner-synopsis` and `.winner-countdown-box`: add `.where-to-watch-panel` (`id="winner-watch-panel"`) with header `"WHERE TO WATCH"`, compact region `<select id="winner-watch-region">`, loading skeleton line, provider pills container, and fallback links strip.
3. Add `<dialog id="watch-modal" class="repertory-dialog" aria-labelledby="watch-modal-title">` with `.dialog-sheet`, item header (`#watch-modal-title`, `#watch-modal-meta`), region selector (`#watch-modal-region`), `#watch-modal-body` (reusing `.where-to-watch-panel` renderer), and close button.

- [ ] **Step 2: Style Where-to-Watch panels & buttons in `public/styles.css`**

- `.watch-group-row`: uppercase condensed micro-label (`Stream`, `Free`, `Ads`, `Rent / Buy`) paired with flex-wrapped `.watch-provider-pill` tokens (`1.5px solid var(--ink)`, `--bg-linen` fill for flatrate/free, outline for rent/buy — strictly typographic/crisp without third-party PNG hotlinks).
- `.watch-link-grid`: crisp bordered lookup links (`JustWatch`, `IMDb`, `Crunchyroll`, `AniList`, `TMDB`, `Letterboxd`, `Watch Search`) with small inline SVG arrow (`↗`), focus rings, hover invert (`var(--ink)` / `var(--bg-paper)`), and attribution note (`Data via TMDB & JustWatch` when TMDB data is active).
- Check desktop `1376x768` `#program-note` clipping and mobile `<= 960px` card actions so watch buttons never wrap awkwardly or cause horizontal overflow.

- [ ] **Step 3: Wire Where-to-Watch fetching, region state, and ledger row buttons in `public/app.js` & `public/animations.js`**

1. Store selected `watchRegion` (`US`, `IN`, `GB`, `CA`, `AU`, `DE`, `JP`) in client prefs and keep `#session-watch-region`, `#winner-watch-region`, and `#watch-modal-region` synced; changing region invalidates client panel view and re-fetches `/api/where-to-watch`.
2. Add bounded client-side response cache (`Map` keyed by `${item.id}:${region}`) with offline `file://` JS fallback generating identical JustWatch/IMDb/Anime links if offline.
3. Attach `"Watch"` button (`class="btn-row-watch"`) inside `renderQueueList()`, `renderArchiveList()`, and `renderBrowseList()`, delegating cleanly to `openWatchModal(item)`.
4. Animate provider pills & link buttons in `public/animations.js` (`animateWatchPanel(container)`).

- [ ] **Step 4: Verify across Movies, Series, and Anime in Desktop & Mobile Browser**

Check live in browser at `1280x720`, `1440x900`, and `390x844`:
- Clicking `"Where to Watch"` on a `movie`, `tv`, `anime_series`, `anime_movie`, and `other` entry opens `#watch-modal` with the appropriate medium-specific links (`Crunchyroll` / `AniList` appearing for anime, `Letterboxd` for movies, `JustWatch` using selected region), zero console errors, zero hero overflow at `1376x768`.

---

### Task 7: Watched Ratings UI (1–5 Inline SVG Stars + Optional Note)

**Files:**
- Modify: `public/index.html` (`#winner-modal` pre-archive rating row, `#panel-archive` sort/filter controls if needed)
- Modify: `public/styles.css` (inline SVG star radiogroup styling, hover preview highlight, inline watched note editor, archive filter/sort controls)
- Modify: `public/app.js` (SVG star widget builder, rating + note API sync via `POST /api/sessions/rate` & `POST /api/sessions/archive-now`, archive sorting by `Recent` vs `Top Rated`, dossier stats update)
- Modify: `public/animations.js` (`animateStarSelection(starWrap, score)` GSAP micro-pop/stagger)

**Interfaces:**
- Consumes: `POST /api/sessions/archive-now` (`{ id, rating?, note? }`), `POST /api/sessions/rate` (`{ id, rating, note? }`)
- Produces: Reusable accessible `createStarRatingControl({ currentRating, label, compact, disabled, onRate })` building 5 `<button>` elements containing crisp `<svg viewBox="0 0 24 24">` star geometry (`aria-pressed`, hover preview class `.is-preview`, `.is-filled`).

- [ ] **Step 1: Add initial rating section to `#winner-modal` and archive filter/sort header in `public/index.html`**

1. Inside `#winner-modal` (only shown when `sessionState.authenticated === true`), add `.winner-rating-box` with inline SVG star placeholder container `#winner-rating-stars` and compact input `#winner-rating-note` (`maxlength="240"`, placeholder `"Optional quick note when marking watched..."`). Clicking `"Mark Watched"` sends `{ id, rating, note }` atomically to `/api/sessions/archive-now`.
2. Inside `#panel-archive` (Watched tab header), add a sleek `.archive-toolbar` visible when signed in with watched items: toggle between `Recent` and `Top Rated` order + concise count pill (`Rated · X/Y · Avg` paired with the inline SVG star icon).

- [ ] **Step 2: Style inline SVG star rating strip & row note editor in `public/styles.css`**

- `.star-rating`: inline-flex button row (`gap: 3px`); `.star-btn` resets default button chrome, sets crisp `22px x 22px` hit area (`.star-btn--compact` `18px x 18px` inside ledger rows, accessible spacing on mobile `<= 960px` >= 28px tap box!), `.star-svg` stroke `#141211` (`stroke-width: 1.75`), unfilled fill transparent, filled/preview fill `#c5391e` (`var(--vermilion)`), subtle `#182756` hover/focus outline.
- `.watched-rating-row` & `.watched-note-form`: crisp bordered inline note drawer inside `.ledger-row` matching existing warm linen/bone surface without breaking column scrolling.

- [ ] **Step 3: Implement star interaction, note persistence, sort toggle, and animations in `public/app.js` & `public/animations.js`**

1. Implement `createStarRatingControl({ currentRating, label, compact, disabled, onRate })`:
   - Hovering star `k` highlights `1..k` via `.is-preview`.
   - Clicking `k`: if `k === currentRating`, toggle cleanly to `null` (clear rating); otherwise set `k`, trigger `window.CR.animations?.animateStarSelection(wrap, k)`, and call `onRate(k)`.
   - Keyboard accessible: Left/Right/Arrow keys or Tab + Enter/Space cleanly work on `<button>`s.
2. Inside `renderArchiveList()` when signed in:
   - Render `createStarRatingControl` in each watched row alongside an `"Add Note"` / `"Edit Note"` inline toggle button (showing any saved `entry.ratingNote` cleanly in quotes below the star strip).
   - Submitting the note form or clicking `"Clear"` invokes `POST /api/sessions/rate` with `{ id: entry.id, rating: entry.rating ?? null, note }`, updates `sessionState.session`, re-renders row & dossier stats (`updateDossierStats()`).
   - Disable concurrent edits per row while saving and show inline status feedback cleanly if the request fails.
3. Implement `archiveSortMode` (`'recent' | 'top_rated'`): sorts `Top Rated` with rated titles first (`rating` descending, tie-broken by `expiredAt` descending), keeping unrated items cleanly at bottom.

- [ ] **Step 4: Run automated & live browser verification for ratings persistence**

Run: `npm test`
Playwright check: Mark a film watched from `#winner-modal` with 4 stars + note, inspect `#panel-archive` showing 4 filled vermilion SVG stars + note, reload page (`F5`) -> confirm same private session cookie reloads with 4 stars + note persisted, click star 4 again to clear or star 5 + update note -> verify update sticks and `"Top Rated"` sorts properly!

---

### Task 8: Final Polish, Documentation Sync & Full Verification Gate

**Files:**
- Modify: `PRODUCT.md` (document server-backed private sessions, Where-to-Watch links/TMDB integration, and 1–5 SVG star ratings while preserving existing compatibility guarantees)
- Verify: `tests/*.test.js`, live Playwright UI audit across desktop (`1280x720`, `1440x900`) and mobile (`390x844`)

- [ ] **Step 1: Update `PRODUCT.md`**

Replace outdated "Browser-local friend sessions stored in localStorage" bullets with accurate description of server-stored password-protected private sessions (`Session ID` + `Password`, no directory listing, Sign Out lock), Where-to-Watch links + optional `TMDB_API_KEY` providers, and 1–5 watched ratings + screening notes.

- [ ] **Step 2: Run full Node test suite**

Run: `npm test`
Expected: 100% PASS, 0 failures, 0 skipped assertions.

- [ ] **Step 3: Full Browser & Privacy End-to-End QA**

Verify with Playwright / browser subagent against live `node src/server.js`:
1. Anonymous landing (`1280x720` & `1440x900` desktop + `390x844` mobile): no private sessions exposed, `localStorage` has no legacy `cinema-roulette:sessions:v1`, guest wheel spin works, desktop hero keeps `768 * var(--px)` clean framing without clipping.
2. Create Private Session (`Session ID` + `Password`), verify `Currently Watching`, `Watched`, spin, Winner Modal Watch Links + Star Rating, Mark Watched -> persisted across page reload.
3. Wrong password login check (`401`), second private session (`session-b`) complete isolation from first session, and Sign Out wiping UI immediately back to locked state.
4. No console errors, no broken SVGs, crisp WCAG contrast on all new forms/badges/stars.
