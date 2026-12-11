# Cinema Roulette Security & Anti-Bot Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or superpowers:subagent-driven-development) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden Cinema Roulette on Vercel Serverless + Supabase + Node.js against hackers and bots by adding distributed Postgres-backed rate limiting, verified Supabase Email gates for expensive/community writes, fail-closed moderation, Watch Room broadcast anti-spoofing, strict Origin/CSRF/redirect/header controls, and comprehensive automated regression tests.

**Architecture:**
- Persist distributed rate limits in Supabase PostgreSQL (`public.rate_limits` + atomic `public.consume_rate_limit` RPC) with parity on Upstash Redis (`EVAL` Lua) and local `fs` fallback (`src/rateLimiter.js`, `src/storage.js`, `src/supabaseClient.js`).
- Enforce `Origin`/`Sec-Fetch-Site` CSRF validation, trusted Vercel proxy IP extraction, signup `redirectTo` allowlisting, uniform Session ID timing/rate-limits, and fail-closed `ADMIN_PIN` moderation inside `src/server.js`, `src/sessions.js`, `src/supabaseAuth.js`, and `src/recommendations.js`.
- Harden static/edge headers in `vercel.json` + `public/robots.txt`, and make Watch Room Realtime sync in `public/app.js` verify every broadcast authoritatively via `GET /api/rooms/:code` while guiding guests cleanly to Email sign-in for gated features.

**Tech Stack:** Node.js >=20 ESM, `node:test`, `node:assert/strict`, `node:crypto`, PostgreSQL 17 (Supabase PostgREST RPC + RLS), Vercel static/serverless config, vanilla HTML/CSS/JS.

## Global Constraints

1. **Zero new runtime dependencies:** Do not add packages to `package.json`. Use Node built-ins (`node:crypto`, `fetch`, `AbortSignal.timeout`) and browser APIs.
2. **Preserve guest stateless wheel spinning & room viewing:** Anonymous guests can browse `GET /api/catalog`, spin with `POST /api/spin` (`stateless: true`), view `GET /api/where-to-watch`, and join/watch `GET /api/rooms/:code` (`?room=CODE`).
3. **Block unauthenticated shared-state mutations:** Guests cannot mutate shared `app_kv` watchlist state (`POST /api/spin` without `stateless: true`, `/api/select`, `/api/restore`, `/api/archive-now`, `/api/archive`, `/api/rate`).
4. **Tiered Supabase Email gating:** `POST /api/mood-wheel`, `POST /api/recommendations/autofill`, `POST /api/recommendations/check-duplicate`, `POST /api/recommendations`, `POST /api/recommendations/vote`, and `POST /api/rooms` require verified Supabase Email (`authMode === 'supabase'`). Legacy `Session ID` remains watchlist-only (`/api/sessions/*`).
5. **Fail-closed moderation:** `/api/recommendations/verify-pin`, `/sync`, and `/remove` require BOTH verified Supabase Email auth AND a configured `ADMIN_PIN` (returning `403` when `ADMIN_PIN` is unset).
6. **Never expose secrets or PII:** Never expose `SUPABASE_SECRET_KEY`, `SESSION_SECRET`, `GEMINI_API_KEY`, `TMDB_API_KEY`, `voterIds`, `voters`, or `storageBackend` (in production `/api/health` and all `/healthz`).

## Review Focus

1. **Vercel IP header spoofing:** Client-forged `X-Forwarded-For` must not bypass rate limits when `x-vercel-forwarded-for` or `x-real-ip` is supplied by Vercel's edge.
2. **Double-voting beyond 20 voters:** A verified user voting with a different `voterName` or after 20 voters exist must still be deduplicated by verified user ID (`voterIds`).
3. **Spoofed Watch Room broadcasts:** A rogue WebSocket participant sending forged `spin_started`, `filters_updated`, `knockout_updated`, or `room_closed` frames must never alter guest UI or close an active room when the server state disagrees.
4. **Cross-origin / null-origin mutations:** Browser requests with `Sec-Fetch-Site: cross-site`, `Origin: null`, or mismatched `Origin` must fail with `403` even on `DELETE /api/rooms/:code` (which sends no JSON body).
5. **Open signup redirect & prototype pollution:** `redirectTo` pointing to an external origin and JSON keys named `__proto__` / `constructor` / `prototype` must be rejected/stripped safely.

---

### Task 1: Distributed Rate Limiting Migration, Client RPC & Storage Parity

**Files:**
- Create: `supabase/migrations/20261211000001_security_hardening_rate_limits.sql`
- Create: `src/rateLimiter.js`
- Modify: `src/supabaseClient.js`
- Modify: `src/storage.js`
- Test: `tests/rateLimiter.test.js`
- Test: `tests/supabaseStorage.test.js`

**Interfaces:**
- `src/supabaseClient.js`: adds `restRpc(fnName, params = {}, { accessToken = '' } = {}) => Promise<unknown>`
- `src/rateLimiter.js`: exports `createMemoryRateLimiter({ maxKeys = 5000 } = {})`, `createDistributedRateLimiter({ storage })`
  - `check({ bucketKey, maxAttempts, windowMs, nowMs })`
  - `consume({ bucketKey, maxAttempts, windowMs, nowMs })`
  - `reset({ bucketKey })`
  - Return shape: `Promise<{ allowed: boolean, count: number, remaining: number, retryAfterMs: number }>`
- `src/storage.js`: adds `consumeRateLimit({ bucketKey, maxAttempts, windowMs, consume = true, reset = false, nowMs = Date.now() })` on `supabase`, `upstash`, and `fs` backends.

- [ ] **Step 1: Write failing tests in `tests/rateLimiter.test.js` and `tests/supabaseStorage.test.js`**
  - Test `memoryRateLimiter` sliding/fixed window enforcement, `consume: false` peek, `reset: true`, LRU eviction at `maxKeys`.
  - Test `supabaseClient.restRpc` header safety (`apikey: secretKey`, no `Bearer sb_secret_*`), error scrubbing.
  - Test `storage.consumeRateLimit` on `supabase` (calling `/rest/v1/rpc/consume_rate_limit` + graceful `PGRST202` fallback), `upstash` (`EVAL` script), and `fs`.
- [ ] **Step 2: Run tests to verify failure**
  - Run: `node --test tests/rateLimiter.test.js tests/supabaseStorage.test.js`
- [ ] **Step 3: Create SQL migration `supabase/migrations/20261211000001_security_hardening_rate_limits.sql`, `src/rateLimiter.js`, and update `src/supabaseClient.js` + `src/storage.js`**
- [ ] **Step 4: Run tests to verify pass**
  - Run: `node --test tests/rateLimiter.test.js tests/supabaseStorage.test.js`
- [ ] **Step 5: Commit Task 1**

---

### Task 2: Trusted IP, Origin/CSRF, Signup Redirect, Prototype Sanitization & Session Rate Limiting

**Files:**
- Modify: `src/server.js`
- Modify: `src/supabaseAuth.js`
- Modify: `src/sessions.js`
- Test: `tests/supabaseAuth.test.js`
- Test: `tests/sessions.test.js`
- Test: `tests/server.test.js`

**Interfaces:**
- `src/server.js`:
  - `getClientIp(req)`: prefers `x-vercel-forwarded-for` (first valid entry) / `x-real-ip` when `VERCEL`/`VERCEL_ENV` is set, falling back to `x-forwarded-for` rightmost when `shouldTrustProxy()`, else `req.socket?.remoteAddress`.
  - `verifySameOrigin(req, { allowedOrigins })`: rejects `Sec-Fetch-Site: cross-site`, `Origin: null`, or mismatched `Origin` with `403` on `POST`/`PUT`/`PATCH`/`DELETE`.
  - `readJsonBody(req)`: recursively strips `__proto__`, `constructor`, `prototype` keys; rejects URLs `> 2048` chars (`414`) and ID arrays `> 1000` (`400`).
  - `createAppServer`: sets `requestTimeout = 15000`, `headersTimeout = 10000`, `keepAliveTimeout = 5000`.
- `src/supabaseAuth.js`:
  - `signUp`: enforces `MIN_SIGNUP_PASSWORD_LENGTH = 8`; validates `redirectTo` against allowed origin(s) (`400` on external host or non-http(s)).
  - `signIn`: preserves `>= 6` for legacy compatibility.
- `src/sessions.js`:
  - Uses `store.consumeRateLimit` (when present) for login (`10` failures / `5 min` pair, `30` / `5 min` IP) and registration (`5` / `15 min` default unless overridden by `loginRateLimit.maxRegistrations`).
  - Runs dummy `scrypt` check on duplicate `409` registration to equalize response timing.

- [ ] **Step 1: Write failing tests in `tests/supabaseAuth.test.js`, `tests/sessions.test.js`, `tests/server.test.js`**
- [ ] **Step 2: Run tests to verify failure**
- [ ] **Step 3: Implement changes in `src/server.js`, `src/supabaseAuth.js`, `src/sessions.js`**
- [ ] **Step 4: Run tests to verify pass**
- [ ] **Step 5: Commit Task 2**

---

### Task 3: Tiered Auth Gating, Distributed Rate Limits, Vote Dedupe, Fail-Closed PIN & Metadata Minimization

**Files:**
- Modify: `src/recommendations.js`
- Modify: `src/server.js`
- Test: `tests/recommendations.test.js`
- Test: `tests/server.test.js`

**Interfaces:**
- `src/recommendations.js`:
  - `voteRecommendation(recState, target, voterName, voterId = '')`: deduplicates by normalized `voterId` inside `voterIds` when provided (without 20-entry bypass), preserving `voters` display array for compatibility.
  - `sanitizeRecommendationForClient(entry, isActive)` and `sanitizeRecommendationsStateForClient(recState)`: strips `voters`, `voterIds`, `submittedByUserId`, `retired`.
- `src/server.js`:
  - Shared `app_kv` guest mutations blocked (`401` on `/api/spin` without `stateless: true`, `/api/select`, `/api/restore`, `/api/archive-now`, `/api/archive`, `/api/rate`). `GET /api/state` returns empty guest state without querying `app_kv`.
  - `requireSupabaseAccount`: enforces `authMode === 'supabase'` (`401` guest, `403` legacy session) on `/api/mood-wheel`, `/api/recommendations/autofill`, `/api/recommendations/check-duplicate`, `/api/recommendations`, `/api/recommendations/vote`, `/api/rooms` (`POST`), `/api/recommendations/verify-pin`, `/api/recommendations/sync`, `/api/recommendations/remove`.
  - `requireAdminPin`: fails closed (`403`) whenever `cleanAdminPin` is empty; rate-limits failed PIN attempts via `storage.consumeRateLimit`.
  - Distributed `consumeRateLimit` wired onto Supabase auth, AI, recommendations, room creation (`10 / 15m` user, `20 / 15m` IP), room lookup (`15` `404` misses / `10m` IP, `180` reads / `10m` IP), `where-to-watch` (`60 / 5m`), `catalog` (`30 / 5m`), and stateless `/api/spin` (`120 / 5m`).
  - `/healthz` returns `{ ok: true, serverNow }`; `/api/health` omits `storageBackend` when `NODE_ENV === 'production'` or `VERCEL_ENV === 'production'`; `GET /api/recommendations` omits operational flags (`geminiConfigured`, `adminPinRequired`) when not Supabase-authenticated.

- [ ] **Step 1: Write failing tests in `tests/recommendations.test.js` and `tests/server.test.js`**
- [ ] **Step 2: Run tests to verify failure**
- [ ] **Step 3: Implement updates in `src/recommendations.js` and `src/server.js`**
- [ ] **Step 4: Run tests to verify pass**
- [ ] **Step 5: Commit Task 3**

---

### Task 4: Edge Headers, `vercel.json`, `robots.txt` & CSP Hardening

**Files:**
- Modify: `src/server.js`
- Modify: `vercel.json`
- Create: `public/robots.txt`
- Test: `tests/server.test.js`

- [ ] **Step 1: Write failing tests in `tests/server.test.js` verifying `object-src 'none'`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `X-Robots-Tag`, `Strict-Transport-Security`, `/robots.txt`, and `vercel.json` headers**
- [ ] **Step 2: Run tests to verify failure**
- [ ] **Step 3: Update `src/server.js`, `vercel.json`, and create `public/robots.txt`**
- [ ] **Step 4: Run tests to verify pass**
- [ ] **Step 5: Commit Task 4**

---

### Task 5: Watch Room Broadcast Anti-Spoofing & Frontend Gating UX (`public/`)

**Files:**
- Modify: `public/realtime.js`
- Modify: `public/app.js`
- Modify: `public/index.html`
- Test: `tests/appFrontendGuards.test.js`

- [ ] **Step 1: Write failing tests in `tests/appFrontendGuards.test.js` verifying:**
  - Spoofed `spin_started`, `knockout_updated`, `filters_updated`, and `room_closed` WebSocket broadcasts are rejected/ignored when `GET /api/rooms/:code` disagrees.
  - Guest and legacy `Session ID` users attempting AI Mood Wheel, Recommendations submit/autofill/vote, or Create Watch Room are directed cleanly to Email sign-in (`#session-modal`).
  - Email signup rejects `< 8` char passwords client-side.
- [ ] **Step 2: Run tests to verify failure**
- [ ] **Step 3: Implement broadcast verification via authoritative `reconcileRoomStateFromServer`, presence name clamping in `public/realtime.js`, and Email-auth gating UX in `public/app.js` + `public/index.html`**
- [ ] **Step 4: Run `npm test` to verify all frontend and backend tests pass**
- [ ] **Step 5: Commit Task 5**

---

### Task 6: Documentation & Config Hygiene (`README.md`, `.env.example`)

**Files:**
- Modify: `README.md`
- Modify: `.env.example`

- [ ] **Step 1: Update `.env.example` and `README.md` with `ALLOWED_ORIGINS`, `TRUST_PROXY`, mandatory `ADMIN_PIN` fail-closed moderation, strong `SESSION_SECRET`, rate-limit migration SQL, and tiered auth behavior.**
- [ ] **Step 2: Commit Task 6**

---

### Task 7: Final Whole-Branch Review, Audit & Verification

- [ ] **Step 1: Run `npm test` and `npm audit` and verify `git diff main..HEAD` has no secrets**
- [ ] **Step 2: Dispatch fresh `code-reviewer` and `security-auditor` subagents over the branch diff**
- [ ] **Step 3: Address any Critical/Important findings via TDD, re-run full `npm test` + `npm audit`, and attempt Supabase migration/advisors if reachable**
