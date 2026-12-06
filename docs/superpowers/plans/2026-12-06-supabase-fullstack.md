# Supabase Fullstack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate Supabase PostgreSQL persistence, Supabase Email/Password accounts, and Realtime Broadcast/Presence Watch Rooms into Cinema Roulette with zero new npm runtime dependencies.

**Architecture:**
- Add a thin built-in `fetch` Supabase REST/Auth/Realtime client (`src/supabaseClient.js`) using explicit `apikey` headers (never placing opaque `sb_secret_*` / `sb_publishable_*` keys in `Authorization: Bearer ...`).
- Extend `createStorageAdapter` (`src/storage.js`) with a `'supabase'` backend storing shared catalog/secrets (`app_kv`), private sessions (`private_sessions`), RLS-protected per-user watchlists (`user_watchlists`), and ephemeral 24-hour live watch rooms (`watch_rooms`) with optimistic versioned CAS updates, plus `fs`/`upstash` `watch_rooms` parity for offline local dev and tests.
- Add `src/supabaseAuth.js` (`cr_sb_auth` AES-256-GCM HttpOnly cookie, email confirmation `#access_token=` exchange, refresh-before-expiry) and `src/rooms.js` (`cr_room_host` HMAC cookie, server-picked spin/knockout broadcasts without `realtime:` REST prefix).
- Wire routes, dynamic `connect-src` CSP, and public config (`GET /api/config`) in `src/server.js`, and build vanilla JS WebSocket Realtime (`public/realtime.js`) + dual auth modal + Watch Room bar/modal in `public/index.html`, `public/styles.css`, and `public/app.js`.

**Tech Stack:** Node.js >=20 ESM, `node:test`, `node:assert/strict`, `node:crypto`, PostgreSQL 17 (Supabase), Supabase Auth (GoTrue REST), Supabase Realtime (Phoenix `vsn=1.0.0` WebSocket + REST Broadcast), vanilla HTML/CSS/JS.

**Spec:** [2026-12-06-supabase-fullstack-design.md](file:///d:/Dev/Projects/Spin%20The%20Wheel/docs/superpowers/specs/2026-12-06-supabase-fullstack-design.md)

---

## Global Constraints

1. **Zero new runtime dependencies:** Do not add `@supabase/supabase-js` or any npm package to `package.json`. Use built-in `fetch`, `AbortSignal.timeout`, `node:crypto`, and browser `WebSocket`.
2. **Preserve baseline tests & files:** Keep all 77 existing tests passing without modifying or relaxing existing assertions. Keep `underrated_recommendations.txt` strictly read-only. Never commit `.env` or secret keys.
3. **Header & Key Safety:**
   - Never send `Authorization: Bearer sb_secret_...` or `Authorization: Bearer sb_publishable_...`. Send opaque Supabase API keys strictly in the `apikey` header; only set `Authorization: Bearer <token>` for user access tokens (or legacy JWT `eyJ...` keys if supplied).
   - Never expose `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, or internal storage keys via `GET /api/config` or error messages.
   - Do not write partial Supabase env vars (`SUPABASE_URL` without `SUPABASE_SECRET_KEY`) into the active `.env` unless both are present (or keep commented in `.env.example`), because partial config intentionally throws `500` rather than silently falling back to disk.
4. **Realtime Topic Convention:** Server REST `POST /realtime/v1/api/broadcast` sends raw `topic` (for example `cr-room-k7m9pq-ab12cd`), whereas browser Phoenix WebSocket `phx_join` subscribes to `realtime:${topic}` (`vsn=1.0.0`).
5. **Frontend & Motion Rules:** Never store auth tokens, watchlists, or room host tokens in `localStorage`. Never honor `prefers-reduced-motion: reduce` (animation stays enabled).
6. **Single Active Personal Identity:** Logging into Supabase clears `cr_session`; logging into a private Session ID clears `cr_sb_auth`. Guest Watch Room joins never overwrite the user's personal watchlist.

---

## Interfaces

Cross-module contracts that every implementation task must preserve verbatim:

- **`src/supabaseClient.js`**
  ```js
  export function createSupabaseClient({
    url = '',
    secretKey = '',
    publishableKey = '',
    fetchImpl = fetch,
    timeoutMs = 4500,
  } = {})
  ```
  Returns:
  - `url`, `hasSecretKey`, `hasPublishableKey`, `realtimeWsUrl`
  - `restSelect(table, queryParams = {}, { accessToken = '' } = {}) => Promise<Array<object>>`
  - `restInsert(table, payload, { prefer = 'return=representation', onConflict = '', accessToken = '' } = {}) => Promise<Array<object>>`
  - `restUpdate(table, matchParams = {}, patch = {}, { prefer = 'return=representation', accessToken = '' } = {}) => Promise<Array<object>>`
  - `restDelete(table, matchParams = {}, { accessToken = '' } = {}) => Promise<Array<object>>`
  - `authSignup({ email, password, emailRedirectTo = '' }) => Promise<object>`
  - `authSignInPassword({ email, password }) => Promise<object>`
  - `authRefreshToken({ refreshToken }) => Promise<object>`
  - `authGetUser({ accessToken }) => Promise<object>`
  - `authSignOut({ accessToken }) => Promise<void>`
  - `broadcast({ topic, event, payload }) => Promise<void>`

- **`src/storage.js`** (extends existing `createStorageAdapter`)
  ```js
  export function createStorageAdapter({
    statePath,
    recommendationsPath,
    sessionsDir,
    upstashUrl = '',
    upstashToken = '',
    keyPrefix = DEFAULT_KEY_PREFIX,
    supabaseUrl = '',
    supabaseSecretKey = '',
    supabaseKeyPrefix = DEFAULT_KEY_PREFIX,
    supabaseClient = null,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {})
  ```
  Existing methods stay unchanged; adds:
  - `loadUserWatchlist(userId) => Promise<{ activeQueue: Array, archived: Array, region: string, version: number }>`
  - `upsertUserWatchlist(userId, { state, region }) => Promise<{ activeQueue: Array, archived: Array, region: string, version: number }>`
  - `updateUserWatchlist(userId, mutatorFn) => Promise<{ state: object, region: string, changed: boolean }>` (`mutatorFn({ state, region }) => { state, region?, changed }`)
  - `loadRoom(code) => Promise<object|null>`
  - `createRoomIfAbsent(code, roomRecord) => Promise<boolean>`
  - `saveRoom(code, roomRecord) => Promise<object>`
  - `updateRoom(code, mutatorFn) => Promise<{ room: object|null, changed: boolean }>` (`mutatorFn(roomOrNull) => { room, changed }`)

- **`src/supabaseAuth.js`**
  ```js
  export function createSupabaseAuthManager({
    supabaseClient,
    storage,
    isSecureRequest = () => false,
    nowFn = () => Date.now(),
  })
  ```
  Returns:
  - `signUp({ email, password, redirectTo = '' }) => Promise<{ status: 'confirmation_required'|'signed_in', email: string, user: { id, email }|null, cookieHeader: string|null }>`
  - `signIn({ email, password }) => Promise<{ user: { id, email }, cookieHeader: string }>`
  - `completeFromTokens({ accessToken, refreshToken, expiresIn }) => Promise<{ user: { id, email }, cookieHeader: string }>`
  - `resolveAuthFromRequest(req) => Promise<{ authenticated: boolean, user: { id, email }|null, refreshCookieHeader: string|null, clearedCookieHeader: string|null }>`
  - `signOut(req) => Promise<{ clearedCookieHeader: string }>`
  - `buildClearCookieHeader(req) => string`
  - `loadUserState(userId) => Promise<{ state: object, region: string }>`
  - `mutateUserState(userId, mutatorFn) => Promise<{ state: object, region: string, changed: boolean }>`

- **`src/rooms.js`**
  ```js
  export function createRoomManager({
    storage,
    supabaseClient = null,
    isSecureRequest = () => false,
    nowFn = () => Date.now(),
  })
  ```
  Returns:
  - `createRoom({ hostName = 'Host', filters = {} }) => Promise<{ room: object, hostCookieHeader: string }>`
  - `getRoom(rawCode, req) => Promise<object|null>`
  - `updateRoomFilters({ rawCode, req, filters }) => Promise<object>`
  - `spinRoom({ rawCode, req, pickTitleFn, filtersOverride = null }) => Promise<{ room: object, spin: object }>`
  - `updateKnockout({ rawCode, req, action, poolTitles = [], contestantIds = null }) => Promise<object>`
  - `closeRoom({ rawCode, req }) => Promise<{ closed: boolean, clearedCookieHeader: string }>`

- **`public/realtime.js`**
  Exposes `window.CR.realtime.createRoomRealtimeClient(options)` on global `window.CR`:
  ```js
  window.CR.realtime.createRoomRealtimeClient({
    wsUrl,
    apiKey,
    topic,
    userKey,
    meta = {},
    WebSocketImpl = globalThis.WebSocket,
    onBroadcast,
    onPresence,
    onStatusChange,
  })
  ```
  Returns `{ sendBroadcast(event, payload), close(), getState() }`.

---

## Review Focus

Every review / verification pass must check these five failure modes, each verified inside its owning task:

1. **Optimistic CAS & Concurrent Write Safety (Task 3):** Concurrent `updateState`, `updateRecommendations`, `updateSessionRecord`, `updateUserWatchlist`, and `updateRoom` calls under HTTP/version contention must retry cleanly (`MAX_CAS_ATTEMPTS`) without lost updates and fail loud (`503`) if exhausted.
2. **Supabase Auth Headers & Secret/Config Isolation (Task 2 & Task 6):** Server secret calls use `apikey: secretKey` WITHOUT `Authorization: Bearer sb_secret_...`; partial env config throws `500`; upstream 5xx throws `503` without leaking secret/token strings; `GET /api/config` never returns secrets.
3. **Email Confirmation & Cookie Lifecycle (Task 4, Task 6, Task 7):** Unconfirmed signups (`session: null`) display clear verification feedback instead of false sign-in; returning via email `#access_token=` exchanges tokens server-side via `/auth/v1/user` before setting `cr_sb_auth`; tampered cookies clear cleanly; expiring tokens auto-refresh with updated cookie.
4. **Watch Room Host Authorization & Broadcast Framing (Task 5 & Task 7):** Anonymous Guests or holders of a different room's `cr_room_host` cookie receive `403` on filter/spin/knockout/close endpoints; server Broadcast strips `realtime:` while WebSocket `phx_join` uses `realtime:${topic}`; reconnecting Guests recover active spin state via `GET /api/rooms/:code`.
5. **Guest `#winner-modal` Isolation (Task 7):** When a Host spin or Knockout Championship settles in a Watch Room, Guest browsers auto-open `#winner-modal` showing `Where to Watch` + signed-in `Save to My Watching (24h)` / `Mark Watched` (or `Sign In to Save Pick` if anonymous), and **NEVER** render `Restore to Reel`.

---

### Task 1: Create and Apply Supabase PostgreSQL Schema & RLS Migration

**Files:**
- Create: `supabase/migrations/20261206000001_cinema_roulette_supabase.sql`

- [ ] **Step 1: Write the SQL migration file**

Create `supabase/migrations/20261206000001_cinema_roulette_supabase.sql`:

```sql
-- Cinema Roulette: PostgreSQL schema, explicit privileges, and RLS policies
-- Review Focus: RLS + REVOKE/GRANT least-privilege isolation

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = timezone('utc', now());
  RETURN NEW;
END;
$$;

-- 1. Shared cluster KV store (community state, recommendations, cluster HMAC secret)
CREATE TABLE IF NOT EXISTS public.app_kv (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS app_kv_set_updated_at ON public.app_kv;
CREATE TRIGGER app_kv_set_updated_at
  BEFORE UPDATE ON public.app_kv
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.app_kv ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_kv FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.app_kv TO service_role;

-- 2. Custom private session vaults (Session ID + Password compatibility)
CREATE TABLE IF NOT EXISTS public.private_sessions (
  id text PRIMARY KEY,
  record jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS private_sessions_set_updated_at ON public.private_sessions;
CREATE TRIGGER private_sessions_set_updated_at
  BEFORE UPDATE ON public.private_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.private_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.private_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.private_sessions TO service_role;

-- 3. Per-user Supabase Auth watchlists & preferences
CREATE TABLE IF NOT EXISTS public.user_watchlists (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  state jsonb NOT NULL DEFAULT '{"activeQueue":[],"archived":[]}'::jsonb,
  region text NOT NULL DEFAULT 'US',
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS user_watchlists_set_updated_at ON public.user_watchlists;
CREATE TRIGGER user_watchlists_set_updated_at
  BEFORE UPDATE ON public.user_watchlists
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_watchlists ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_watchlists FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_watchlists TO authenticated, service_role;

DROP POLICY IF EXISTS user_watchlists_select_own ON public.user_watchlists;
CREATE POLICY user_watchlists_select_own
  ON public.user_watchlists
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS user_watchlists_insert_own ON public.user_watchlists;
CREATE POLICY user_watchlists_insert_own
  ON public.user_watchlists
  FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS user_watchlists_update_own ON public.user_watchlists;
CREATE POLICY user_watchlists_update_own
  ON public.user_watchlists
  FOR UPDATE
  TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS user_watchlists_delete_own ON public.user_watchlists;
CREATE POLICY user_watchlists_delete_own
  ON public.user_watchlists
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

-- 4. Ephemeral Live Watch Rooms (24h TTL)
CREATE TABLE IF NOT EXISTS public.watch_rooms (
  code text PRIMARY KEY,
  host_token_hash text NOT NULL,
  host_name text NOT NULL,
  topic text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{"pool":"all","types":[],"mood":null,"recommendedOnly":false}'::jsonb,
  active_spin jsonb,
  knockout jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS watch_rooms_expires_at_idx
  ON public.watch_rooms (expires_at);

DROP TRIGGER IF EXISTS watch_rooms_set_updated_at ON public.watch_rooms;
CREATE TRIGGER watch_rooms_set_updated_at
  BEFORE UPDATE ON public.watch_rooms
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.watch_rooms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.watch_rooms FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.watch_rooms TO service_role;
```

- [ ] **Step 2: Apply migration to Supabase project `jyrjssongqkmdviodlpv` via MCP**

Call `supabase_mcp:apply_migration` with:
- `project_id`: `"jyrjssongqkmdviodlpv"`
- `name`: `"cinema_roulette_supabase"`
- `query`: the SQL above

Expected: Migration succeeds cleanly.

- [ ] **Step 3: Verify tables, policies, privileges, and Supabase security/performance advisors**

1. Call `supabase_mcp:list_tables` (`project_id: "jyrjssongqkmdviodlpv"`, `schemas: ["public"]`) -> confirm `app_kv`, `private_sessions`, `user_watchlists`, `watch_rooms` exist with `rls_enabled: true`.
2. Call `supabase_mcp:execute_sql` verifying `information_schema.role_table_grants` has ZERO grants for `anon` on all 4 tables, ONLY `user_watchlists` grants to `authenticated`, and `pg_policies` shows the 4 own-row policies on `user_watchlists`.
3. Call `supabase_mcp:get_advisors` (`type: "security"`) and `supabase_mcp:get_advisors` (`type: "performance"`) -> confirm empty / zero advisories (`[]`).

---

### Task 2: Implement Zero-Dependency Supabase Client (`src/supabaseClient.js`)

**Files:**
- Create: `src/supabaseClient.js`
- Create: `tests/supabaseStorage.test.js`

- [ ] **Step 1: Write failing unit tests for `src/supabaseClient.js` header rules, URL validation, Auth/REST calls, Broadcast topic framing, and secret-safe error mapping**

Create `tests/supabaseStorage.test.js` starting with `createSupabaseClient` tests covering:
- Server REST queries (`restSelect`, `restInsert`, `restUpdate`, `restDelete`) send `apikey: secretKey` and NEVER set `Authorization: Bearer sb_secret_...` (Review Focus #2).
- Legacy JWT `eyJ...` `secretKey` sets both `apikey` and `Authorization: Bearer ...` cleanly.
- User-scoped Auth calls (`authGetUser`, `authSignOut`, `authSignup` with `redirect_to` query param, `authSignInPassword`, `authRefreshToken`) use `publishableKey` on `apikey` and only put user `accessToken` in `Authorization`.
- `broadcast({ topic, event, payload })` hits `POST /realtime/v1/api/broadcast` with `apikey: secretKey` and raw `topic` (NO `realtime:` prefix).
- HTTP 5xx or network abort throws `statusCode === 503` with `secretKey` / tokens scrubbed from `err.message` (Review Focus #2).
- Invalid non-http(s) URL throws `statusCode === 500`.

- [ ] **Step 2: Run the failing client test file**

Run: `node --test tests/supabaseStorage.test.js`
Expected: FAIL (`Cannot find module '../src/supabaseClient.js'`).

- [ ] **Step 3: Implement `src/supabaseClient.js`**

Key details to implement:
- Validate `url` (must parse cleanly with `new URL(url)` and `protocol` in `['https:', 'http:']`), strip trailing `/`.
- Compute `realtimeWsUrl` by replacing `https:` -> `wss:` and `http:` -> `ws:` + `/realtime/v1/websocket`.
- Implement `scrubSecrets(text, secrets)` helper so error messages replace any non-empty `secretKey`, `publishableKey`, `accessToken`, `refreshToken` with `'[REDACTED]'`.
- Implement `buildApiHeaders({ apiKey, bearerToken = '', acceptJson = true, contentTypeJson = false, prefer = '' })`:
  - Only attach `Authorization: \`Bearer \${bearerToken}\`` when `bearerToken` is non-empty (or if `apiKey.startsWith('eyJ')` and no explicit `bearerToken`, set `Authorization: \`Bearer \${apiKey}\``). Never place `sb_secret_` or `sb_publishable_` in `Authorization`.
- Implement `restSelect`, `restInsert` (handling `on_conflict` query param and `Prefer`), `restUpdate`, `restDelete`, `authSignup`, `authSignInPassword`, `authRefreshToken`, `authGetUser`, `authSignOut`, and `broadcast`.
- Wrap all `fetchImpl` calls in `try/catch` with `AbortSignal.timeout(timeoutMs)`; map non-OK Auth 4xx (`400`, `401`, `422`) to clean error with upstream `statusCode` (and Auth message like `Invalid login credentials` / `User already registered`), while mapping `>= 500` or network aborts to `statusCode = 503`.

- [ ] **Step 4: Run `tests/supabaseStorage.test.js` and confirm PASS**

Run: `node --test tests/supabaseStorage.test.js`
Expected: All `createSupabaseClient` tests pass.

---

### Task 3: Extend `src/storage.js` for Supabase (`app_kv`, `private_sessions`, `user_watchlists`, `watch_rooms`) + Room Parity on `fs` & `upstash`

**Files:**
- Modify: `src/storage.js`
- Modify: `tests/supabaseStorage.test.js`
- Modify: `tests/storage.test.js`

- [ ] **Step 1: Write failing tests in `tests/supabaseStorage.test.js` and `tests/storage.test.js`**

Add tests to `tests/supabaseStorage.test.js` (with an in-memory PostgREST mock server/fetch simulating `version` CAS, `resolution=ignore-duplicates`, `resolution=merge-duplicates`, `on_conflict`) and `tests/storage.test.js`:
1. Partial config throws `500` (`supabaseUrl` without `supabaseSecretKey`, and vice versa) (Review Focus #2).
2. `backend === 'supabase'` reads/writes `state`, `recommendations`, and `auth-secret` via `app_kv` using `${prefix}state`, `${prefix}recommendations`, `${prefix}auth-secret`; concurrent `updateState` calls resolve CAS retries without lost updates (Review Focus #1).
3. `loadOrCreateAuthSecret()` when `ignore-duplicates` loses a race returns the existing cluster secret from `app_kv`.
4. `createSessionRecordIfAbsent`, `loadSessionRecord`, `saveSessionRecord`, and concurrent `updateSessionRecord` on `private_sessions` enforce NX uniqueness and optimistic CAS (Review Focus #1).
5. `loadUserWatchlist`, `upsertUserWatchlist`, and concurrent `updateUserWatchlist` on `user_watchlists` preserve both concurrent edits and fail loud (`503`) on upstream failure.
6. `createRoomIfAbsent`, `loadRoom`, `saveRoom`, `updateRoom` work on all 3 backends (`supabase`, `upstash` tested in `tests/storage.test.js`, and `fs` tested in `tests/storage.test.js`), enforcing atomic NX creation and CAS concurrency (Review Focus #1).

- [ ] **Step 2: Run the failing storage tests**

Run: `node --test tests/supabaseStorage.test.js tests/storage.test.js`
Expected: FAIL (`supabase` backend & `loadRoom`/`loadUserWatchlist` not implemented).

- [ ] **Step 3: Implement `createSupabaseTransport` and `room` methods across `fs`, `upstash`, and `supabase` in `src/storage.js`**

Key implementation notes:
- Keep existing `fs` and `upstash` paths and tests completely intact.
- For `fs` rooms: store under `path.join(path.dirname(sessionsDir), 'rooms', \`\${normalizedCode}.json\`)` with atomic exclusive write (`flag: 'wx'`) for `createRoomIfAbsent` and `withFileLock` serialized writes for `saveRoom`/`updateRoom`.
- For `upstash` rooms: key `${keyPrefix}room:${normalizedCode}`, `SET ... NX` for `createRoomIfAbsent`, `upstashCompareAndSwap` Lua script for `updateRoom`.
- For `supabase` backend:
  - Instantiate `createSupabaseClient({ url: supabaseUrl, secretKey: supabaseSecretKey, fetchImpl, timeoutMs })` unless pre-built `supabaseClient` is passed in.
  - Validate strict config completeness (`Boolean(supabaseUrl) === Boolean(supabaseSecretKey)` when `supabaseClient` is absent).
  - Implement generic CAS helper for `app_kv`, plus targeted CAS helpers for `private_sessions`, `user_watchlists`, and `watch_rooms` retrying up to `MAX_CAS_ATTEMPTS = 8` before throwing `503`.
  - On `fs` and `upstash`, `loadUserWatchlist`/`upsertUserWatchlist`/`updateUserWatchlist` throw a clear `501` error (`Supabase storage backend is required for user watchlists`) so misconfiguration fails loud rather than faking cloud storage.

- [ ] **Step 4: Run tests and confirm PASS**

Run: `node --test tests/supabaseStorage.test.js tests/storage.test.js`
Expected: All suites pass.

---

### Task 4: Implement Supabase Email/Password Auth & Encrypted Cookie Manager (`src/supabaseAuth.js`)

**Files:**
- Create: `src/supabaseAuth.js`
- Create: `tests/supabaseAuth.test.js`

- [ ] **Step 1: Write failing tests in `tests/supabaseAuth.test.js`**

Test all Auth & cookie edge cases (Review Focus #3):
1. `signUp` with unconfirmed email response (`session: null`) returns `{ status: 'confirmation_required', user: null, cookieHeader: null }`.
2. `signUp` with auto-confirm session AND `signIn` set encrypted `cr_sb_auth` (`HttpOnly; SameSite=Lax; Path=/`, adding `Secure` when `isSecureRequest(req)` is true).
3. `completeFromTokens({ accessToken, refreshToken, expiresIn })` queries `authGetUser({ accessToken })` to verify identity server-side (rejects invalid tokens with `401`), returning `{ user, cookieHeader }`.
4. `resolveAuthFromRequest(req)` decrypts valid cookie without unnecessary network call; auto-refreshes when within 60s of expiry and returns `refreshCookieHeader`; clears tampered/corrupted cookies cleanly (`clearedCookieHeader`); clears cookie and downgrades cleanly when refresh token is rejected (`401`/`400`), while throwing `503` on upstream outage.
5. `signOut` invokes `authSignOut({ accessToken })` best-effort and returns expired `Max-Age=0` cookie header.
6. Validation rejects malformed email or password `< 6` chars with `400`.
7. `loadUserState(userId)` & `mutateUserState(userId, mutator)` delegate cleanly to `storage.loadUserWatchlist` / `storage.updateUserWatchlist` with `parseStateObject` + `reconcileExpired` normalization.

- [ ] **Step 2: Run the failing auth tests**

Run: `node --test tests/supabaseAuth.test.js`
Expected: FAIL (`Cannot find module '../src/supabaseAuth.js'`).

- [ ] **Step 3: Implement `src/supabaseAuth.js`**

Key implementation details:
- Cookie name: `cr_sb_auth`.
- Derive deterministic 32-byte AES-256-GCM key via `crypto.createHmac('sha256', clusterSecret).update('cinema-roulette-sb-cookie-v1').digest()`.
- Token seal format: `<base64url iv>.<base64url tag>.<base64url ciphertext>` containing `{ a: accessToken, r: refreshToken, e: expiresAtMs, u: user.id, m: user.email }`.
- Reuse cookie parsing helper cleanly (`parseCookies`).
- Enforce `MAX_COOKIE_VALUE_BYTES = 3800` guard before emitting cookie header.
- Set `Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` (+ `; Secure` when `isSecureRequest(req)`).

- [ ] **Step 4: Run tests and confirm PASS**

Run: `node --test tests/supabaseAuth.test.js`
Expected: All tests pass.

---

### Task 5: Implement Live Watch Room Manager (`src/rooms.js`)

**Files:**
- Create: `src/rooms.js`
- Create: `tests/rooms.test.js`

- [ ] **Step 1: Write failing tests in `tests/rooms.test.js`**

Test all Watch Room mechanics and security invariants (Review Focus #4):
1. `createRoom` generates a normalized 6-char code from the ambiguity-free alphabet, unique random `topic` (`cr-room-<code>-<rand>`), `hostTokenHash` (raw token never saved in storage or returned in JSON), `expiresAt = now + 24h`, and returns HMAC-signed `cr_room_host` `HttpOnly` cookie.
2. `getRoom` returns `isHost: true` ONLY when `req` carries a valid `cr_room_host` cookie matching that room's `code` and `hostTokenHash` (via `timingSafeEqual`); returns `isHost: false` for Guests, missing cookie, tampered cookie, or host cookie from a *different* room!
3. Expired rooms (`expiresAt <= nowFn()`) return `null` on `getRoom` and `404` on mutations.
4. `updateRoomFilters`, `spinRoom`, `updateKnockout`, and `closeRoom` return `403` when requested by a Guest or wrong-room host cookie (Review Focus #4).
5. `spinRoom` authoritatively picks a winner via `pickTitleFn`, updates `activeSpin` via CAS `storage.updateRoom`, and calls `supabaseClient.broadcast` with raw `topic` (`cr-room-...`, NOT `realtime:...`) and event `'spin_started'`.
6. `updateKnockout` validates `'start'`, `'round'`, and `'reset'` transitions, persists `knockout` bracket/champion state, and broadcasts `'knockout_updated'`.
7. `closeRoom` marks room expired, broadcasts `'room_closed'`, and clears `cr_room_host`.

- [ ] **Step 2: Run the failing room tests**

Run: `node --test tests/rooms.test.js`
Expected: FAIL (`Cannot find module '../src/rooms.js'`).

- [ ] **Step 3: Implement `src/rooms.js`**

Key implementation details:
- Sign `cr_room_host` cookie with `HMAC-SHA256(clusterSecret, \`\${code}:\${rawToken}\`)` derived cleanly via `storage.loadOrCreateAuthSecret()`.
- Sanitize `hostName` (trimmed, 1..24 chars, default `'Host'`) and `filters` (`pool`: `'all'|'movie'|'series'`, normalized lowercase `types` array, `mood`: string|null, `recommendedOnly`: boolean).
- Best-effort Broadcast wrapper: if `supabaseClient` is configured and `broadcast` fails transiently, log warning without failing persisted room mutation (or allow caller to continue gracefully so room DB remains source of truth).
- Strip `hostTokenHash` cleanly inside `sanitizeRoomForClient(room, { isHost })`.

- [ ] **Step 4: Run tests and confirm PASS**

Run: `node --test tests/rooms.test.js`
Expected: All tests pass.

---

### Task 6: Wire Server Routes, Dynamic CSP & Config (`src/server.js`, `.env.example`, `README.md`, `tests/server.test.js`)

**Files:**
- Modify: `src/server.js`
- Modify: `.env.example`
- Modify: `README.md`
- Modify: `tests/server.test.js`

- [ ] **Step 1: Add failing integration tests in `tests/server.test.js`**

Add new tests at the end of `tests/server.test.js` covering:
1. `GET /api/config` returns public Supabase URL / WS URL / publishable key ONLY (zero `secretKey`), or `supabaseConfigured: false` when absent (Review Focus #2).
2. Response `Content-Security-Policy` keeps `'self' https://image.tmdb.org` and dynamically adds `https://<host> wss://<host>` to `connect-src` ONLY when `supabaseUrl` is configured, while leaving non-Supabase CSP untouched!
3. Full Supabase Auth HTTP lifecycle (`POST /api/supabase-auth/signup` confirmation-pending + instant, `POST /api/supabase-auth/login`, `POST /api/supabase-auth/complete`, `POST /api/supabase-auth/logout`) sets/clears `cr_sb_auth`, clears any prior `cr_session` when logging in via Supabase (and clears `cr_sb_auth` when logging into private Session ID), and routes `/api/state`, `/api/select`, `/api/archive`, `/api/restore`, `/api/rate`, `/api/region` to `user_watchlists` for Supabase users without cross-user leakage (Review Focus #3).
4. Full Watch Room HTTP lifecycle (`POST /api/rooms`, `GET /api/rooms/:code`, `PATCH /api/rooms/:code/filters`, `POST /api/rooms/:code/spin`, `POST /api/rooms/:code/knockout`, `DELETE /api/rooms/:code`), verifying Guest `403` enforcement and room expiry/close (`404` afterwards) (Review Focus #4).

- [ ] **Step 2: Run the failing server integration tests**

Run: `node --test tests/server.test.js`
Expected: FAIL on the new Supabase Auth, `/api/config`, CSP, and `/api/rooms` assertions while all existing baseline tests pass.

- [ ] **Step 3: Update `src/server.js`, `.env.example`, and `README.md`**

Key edits in `src/server.js`:
- Add `buildContentSecurityPolicy({ supabaseUrl })` preserving `STATIC_CSP` when empty and appending Supabase HTTP + WS origins to `connect-src` when configured.
- Extend `createAppHandler` & `createRuntimeHandler` options to accept `supabaseUrl`, `supabaseSecretKey`, `supabasePublishableKey`, `supabaseKeyPrefix`, `supabaseClient`, and initialize `supabaseAuthManager` (when Supabase configured) + `roomManager` (always enabled using `storage` and optional `supabaseClient`).
- Add `resolveRequestAccountContext(req, headersOut)` resolving `cr_sb_auth` first, then `cr_session`, then community/guest state, forwarding any `refreshCookieHeader` / `clearedCookieHeader` onto `Set-Cookie`.
- Ensure `/api/supabase-auth/login` & `/api/supabase-auth/complete` (and `signup` when `signed_in`) clear any stale `cr_session`, and `/api/auth/login` & `/api/auth/register` clear any stale `cr_sb_auth`.
- Add `/api/config`, `/api/supabase-auth/*`, and `/api/rooms*` route handlers cleanly reusing JSON body parsing, rate-limiting on auth endpoints, and `SECURITY_HEADERS`.
- Update `.env.example` and `README.md` documenting `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_KEY_PREFIX`, Email Confirmation setup, and Watch Rooms.

- [ ] **Step 4: Run `tests/server.test.js` and verify PASS**

Run: `node --test tests/server.test.js`
Expected: All existing and new tests in `tests/server.test.js` pass.

---

### Task 7: Build Frontend Realtime Client, Dual Auth Modal, & Live Watch Room UI (`public/realtime.js`, `public/index.html`, `public/styles.css`, `public/app.js`, `tests/appFrontendGuards.test.js`)

**Files:**
- Create: `public/realtime.js`
- Modify: `public/index.html`
- Modify: `public/styles.css`
- Modify: `public/app.js`
- Modify: `tests/appFrontendGuards.test.js`

- [ ] **Step 1: Add failing frontend tests in `tests/appFrontendGuards.test.js`**

Add tests inside `tests/appFrontendGuards.test.js` using `bootApp` + a mock `WebSocket` class:
1. Confirmation email redirect hash (`#access_token=abc&refresh_token=def&expires_in=3600&type=signup`) posts to `/api/supabase-auth/complete`, scrubs `location.hash`, and transitions UI to signed-in email state (Review Focus #3).
2. Opening `#session-modal` when `supabaseConfigured` is true exposes both `Email Account` and `Private Session ID` auth methods; signup returning `confirmation_required` shows verification guidance without setting signed-in header state (Review Focus #3).
3. Joining/receiving `spin_started` in a Watch Room as a Guest triggers `wheel.spinToIndex(...)`, keeps Host-only filter/spin controls disabled cleanly, and upon settle **auto-opens `#winner-modal`** with `Where to Watch` and `Sign In to Save Pick` (for anonymous Guest) or `Save to My Watching (24h)` + `Mark Watched` (for signed-in Guest), while **NEVER** showing `#winner-restore-btn` (`Restore to Reel`) (Review Focus #5).
4. Host WebSocket join sends `phx_join` to `realtime:${room.topic}` and sends `heartbeat` frames; incoming `knockout_updated` with a champion settles Guest `#winner-modal` with the same personal-action rules (Review Focus #4 & #5).

- [ ] **Step 2: Run the failing frontend guard tests**

Run: `node --test tests/appFrontendGuards.test.js`
Expected: FAIL on new Watch Room / Supabase Auth assertions while existing frontend guard tests pass.

- [ ] **Step 3: Implement `public/realtime.js`, `public/index.html`, `public/styles.css`, and `public/app.js`**

1. **`public/realtime.js`:**
   - Guard against duplicate creation; attach `window.CR.realtime = { createRoomRealtimeClient }`.
   - Implement Phoenix `vsn=1.0.0` protocol: connect `${wsUrl}?apikey=${encodeURIComponent(apiKey)}&vsn=1.0.0`, join `realtime:${topic}` with `{ config: { broadcast: { self: true, ack: false }, presence: { key: userKey } } }`, send `heartbeat` every 25s, track presence diffs into a deterministic member map + viewer count, expose `sendBroadcast`, `close`, `getState`, and handle exponential reconnect backoff cleanly.
2. **`public/index.html` & `public/styles.css`:**
   - Include `<script defer src="realtime.js"></script>` directly before `<script defer src="app.js"></script>`.
   - Add `#room-nav-btn` button (`Watch Room` pill) in `.navbar-actions`, `#live-room-bar` compact status pill bar above `.wheel-stage` (role badge, room code, copy invite link button, viewer count pill, connection badge, Leave/End button), and `#room-modal` dialog (`repertory-dialog` / `dialog-sheet`) with Create Room / Join Room segmented tabs (`.auth-tabs` / `.auth-tab`).
   - Add method switcher inside `#session-modal` (`Email Account` vs `Private Session ID`) + email verification status banner (`#auth-confirm-banner`), reuse existing `.auth-form`, `.dialog-input`, `.btn-vermilion`, `.btn-outline` tokens cleanly, and add `#winner-signin-btn` inside `#winner-modal` `.winner-actions`.
3. **`public/app.js`:**
   - Extract auth hash parser (`handleAuthRedirectHash`), `loadPublicConfig` (`GET /api/config`), dual-auth submit handler (`/api/supabase-auth/*` vs `/api/auth/*`), and Watch Room controller (`createRoom`, `joinRoom`, `leaveOrCloseRoom`, `syncRoomFilters`, `runSyncedRoomSpin`, `handleRoomBroadcast`).
   - Keep Host spin (`POST /api/rooms/:code/spin`) and Host knockout (`POST /api/rooms/:code/knockout`) authoritative; on `spin_started` / `knockout_updated` broadcast or reconnect state catch-up, animate wheel/bracket smoothly and open `#winner-modal` with Guest-safe personal actions (`Where to Watch` + signed-in `Save to My Watching (24h)` / `Mark Watched`, OR anonymous `Sign In to Save Pick`, hiding `#winner-restore-btn` for Guests!).
   - Keep `localStorage` restricted exclusively to `cr:prefs:v1` (theme/sound preferences only).

- [ ] **Step 4: Run `tests/appFrontendGuards.test.js` and verify PASS**

Run: `node --test tests/appFrontendGuards.test.js`
Expected: All frontend tests pass.

---

### Task 8: Full Suite, Supabase Advisor & Live Verification

**Files:**
- Modify (only if fixes are needed during verification): targeted source/test files
- Verify: `supabase/migrations/20261206000001_cinema_roulette_supabase.sql`, `.env.example`, `README.md`

- [ ] **Step 1: Run complete test suite**

Run: `npm test`
Expected: `0` failures across all test files (`tests/*.test.js`), verifying all 77 baseline tests plus all new Supabase, Auth, Rooms, CSP, and Frontend Watch Room suites pass.

- [ ] **Step 2: Verify Supabase schema & security/performance advisors**

Call `supabase_mcp:get_advisors` (`project_id: "jyrjssongqkmdviodlpv"`, `type: "security"` and `"performance"`) and verify zero warnings/errors.

- [ ] **Step 3: Live end-to-end verification (when `SUPABASE_SECRET_KEY` is configured in local `.env`)**

Check if `.env` contains `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY`:
- If `SUPABASE_SECRET_KEY` is **not yet present** in `.env`: report cleanly to the user how to copy `SUPABASE_SECRET_KEY` (`sb_secret_...`) from Supabase Dashboard -> Project Settings -> API Keys alongside `SUPABASE_URL=https://jyrjssongqkmdviodlpv.supabase.co` and `SUPABASE_PUBLISHABLE_KEY=sb_publishable_Kis07r26nzxRyH3matyMyA_hHk1Iptr` (never writing a partial config without the secret key).
- Once present: start local server, verify `GET /api/config`, test room creation + Postgres row persistence via `supabase_mcp:execute_sql`, and run multi-tab Playwright browser verification (Host creates room -> Guest joins `?room=CODE` -> Host filters & spins -> Guest `#winner-modal` auto-opens without `Restore to Reel` -> cleanup test room rows).
