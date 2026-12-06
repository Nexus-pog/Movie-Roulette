# Design Spec: Supabase Full-Stack Integration (Postgres, Auth & Realtime Watch Rooms)

**Date:** 2026-12-06  
**Status:** Ready for Approval  
**Supabase Project:** `Cinema Roulette` (`ref: jyrjssongqkmdviodlpv`, `region: ap-south-1`, `https://jyrjssongqkmdviodlpv.supabase.co`)

## 1. Intent & Scope

Upgrade Cinema Roulette from local-file / Upstash-only storage to a full-stack **Supabase** backend while preserving every core product invariant:

1. **PostgreSQL Persistence (`supabase` storage backend):** Persist global state, Friend Recommendations (pending batch, votes, active & retired pools, suppressed catalog IDs), HMAC auth secrets, private `Session ID + Password` accounts, Email/Password user watchlists, and Live Watch Rooms in Supabase Postgres with optimistic concurrency control.
2. **Supabase Email/Password Authentication (`#session-modal`):** Add Supabase Email/Password sign-up and sign-in inside the Private Screening Session modal **alongside** the existing `Session ID + Password` flow and stateless anonymous Guest Mode. All auth tokens live in AES-256-GCM encrypted `HttpOnly` cookies on the backend—never in `localStorage`.
3. **Realtime Live Watch Rooms (`Broadcast` + `Presence`):** Enable a Host to start a synchronized Live Room and share a room code / `?room=CODE` invite link. Guests join passwordlessly without logging in, appear in live Presence chips, and watch the Host's 35mm Filmstrip spins, Darkroom Contact Sheet Knockout eliminations, AI Mood Reels, and catalog filter changes animate synchronously in real time. Guests cannot trigger spins or change Host filters.

### Non-Goals & Anti-Goals
- Do **not** add `@supabase/supabase-js`, Express, or any new npm runtime dependencies (`PRODUCT.md` zero-dependency commitment; server uses Node built-in `fetch` and `node:crypto`, frontend uses vanilla JS + native browser `WebSocket`).
- Do **not** store watchlists, ratings, room state, or Supabase JWTs in `localStorage` (`PREFS_STORAGE_KEY` remains strictly `muted`, `watchRegion`, and `theme`).
- Do **not** break or remove Upstash Redis REST fallback, local filesystem fallback (`DATA_DIR`), `Session ID + Password` auth, legacy routes (`/api/catalog`, `/api/state`, `/api/spin`, `/api/restore`, `/api/archive-now`), or the read-only 750-title catalog (`underrated_recommendations.txt`).
- Do **not** honor `prefers-reduced-motion: reduce`; selector physics and Live Room animations always run.
- Do **not** expose `SUPABASE_SECRET_KEY`, `service_role`, password hashes, or `auth-secret` to browser JS or public Data APIs.

---

## 2. Configuration & Key Handling

| Env Variable | Public? | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Yes | Project base URL (`https://<ref>.supabase.co`) |
| `SUPABASE_PUBLISHABLE_KEY` | Yes | Client key (`sb_publishable_...` or fallback `SUPABASE_ANON_KEY`) sent to browser `/api/config` for Realtime WebSockets and to Supabase Auth REST endpoints |
| `SUPABASE_SECRET_KEY` | **Server Only** | Secret key (`sb_secret_...` or fallback `SUPABASE_SERVICE_ROLE_KEY`) used only by Node/Vercel backend for PostgREST writes and Realtime REST Broadcast |
| `SUPABASE_KEY_PREFIX` | Server Only | Optional key prefix (default `cinema-roulette:`) scoping `app_kv` keys across environments |

### Strict Rules
- **Partial Config Fail-Loud:** If `SUPABASE_URL` or `SUPABASE_SECRET_KEY` is provided without the other (or if `SUPABASE_URL` is non-HTTPS outside `127.0.0.1`/`localhost`), `createStorageAdapter()` throws a `500` configuration error rather than silently falling back to ephemeral storage.
- **Storage Precedence:** `supabase` (when `SUPABASE_URL` + `SUPABASE_SECRET_KEY` set) -> `upstash` (when Upstash URL + token set) -> `fs` (local disk). `/healthz` and `/api/health` report `storageBackend: 'supabase' | 'upstash' | 'fs'`.
- **Supabase Header Discipline:** New opaque keys (`sb_publishable_*`, `sb_secret_*`) are **not** JWTs and are rejected by Supabase if placed in `Authorization: Bearer ...`. Server calls with `sb_secret_*` send ONLY `apikey: <secretKey>` (plus `Authorization: Bearer <secretKey>` only for legacy JWT keys). Calls acting on behalf of a logged-in Supabase Auth user send `apikey: <publishableKey>` + `Authorization: Bearer <userAccessToken>`.

---

## 3. PostgreSQL Schema, Grants & RLS (`supabase/migrations/`)

Migration file `supabase/migrations/20261206000001_cinema_roulette_supabase.sql` applied via `supabase_mcp:apply_migration` and verified with `supabase_mcp:get_advisors`:

### 3.1 `public.app_kv` (Global shared docs & signing secret)
- Columns:
  - `key text primary key` (e.g. `cinema-roulette:state`, `cinema-roulette:recommendations`, `cinema-roulette:auth-secret`)
  - `value jsonb not null`
  - `cas_version bigint not null default 1`
  - `updated_at timestamptz not null default now()`
- Access: `ENABLE ROW LEVEL SECURITY`; `REVOKE ALL FROM PUBLIC, anon, authenticated`; `GRANT SELECT, INSERT, UPDATE, DELETE TO service_role`. Zero client policies (backend-only via `SUPABASE_SECRET_KEY`).

### 3.2 `public.private_sessions` (Legacy `Session ID + Password` accounts)
- Columns:
  - `id_hash text primary key` (`sha256(normalized_id).slice(0, 32)`)
  - `id text unique not null`
  - `version integer not null default 1`
  - `password_salt text not null`
  - `password_hash text not null`
  - `token_version integer not null default 1`
  - `active_queue jsonb not null default '[]'::jsonb`
  - `archived jsonb not null default '[]'::jsonb`
  - `cas_version bigint not null default 1`
  - `created_at bigint not null`
  - `updated_at timestamptz not null default now()`
- Access: `ENABLE ROW LEVEL SECURITY`; `REVOKE ALL FROM PUBLIC, anon, authenticated`; `GRANT SELECT, INSERT, UPDATE, DELETE TO service_role`. Zero client policies so `password_hash` / `password_salt` never touch Data APIs.

### 3.3 `public.user_watchlists` (Supabase Email/Password users)
- Columns:
  - `user_id uuid primary key references auth.users(id) on delete cascade`
  - `email text not null`
  - `active_queue jsonb not null default '[]'::jsonb`
  - `archived jsonb not null default '[]'::jsonb`
  - `cas_version bigint not null default 1`
  - `created_at bigint not null`
  - `updated_at timestamptz not null default now()`
- Access & RLS (`TO authenticated` + cached `(select auth.uid())`, primary-key indexed):
  - `ENABLE ROW LEVEL SECURITY`
  - `REVOKE ALL FROM PUBLIC, anon`; `GRANT SELECT, INSERT, UPDATE, DELETE TO authenticated, service_role`
  - Policies for `authenticated`:
    - `SELECT`: `using ((select auth.uid()) = user_id)`
    - `INSERT`: `with check ((select auth.uid()) = user_id)`
    - `UPDATE`: `using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)`
    - `DELETE`: `using ((select auth.uid()) = user_id)`

### 3.4 `public.watch_rooms` (Synchronized Live Screening Rooms)
- Columns:
  - `code text primary key` (6-char uppercase code from unambiguous alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`)
  - `channel_topic text unique not null` (`cr-room-<lower_code>-<16hex>`)
  - `broadcast_token text not null` (`32hex` secret per room sent to verified room joiners to reject forged WebSocket frames)
  - `host_key_hash text not null` (`sha256(hostSecret)` matching host `HttpOnly` cookie)
  - `host_owner_key text` (optional `supabase:<user_id>` or `session:<session_id>`)
  - `host_name text not null default 'Host'`
  - `status text not null default 'active'` (`'active' | 'closed'`)
  - `wheel_mode text not null default 'sample'` (`'sample' | 'full' | 'knockout' | 'mood'`)
  - `wheel_scope text not null default 'all'` (`'all' | 'recommended'`)
  - `filters jsonb not null default '{}'::jsonb`
  - `slice_ids jsonb not null default '[]'::jsonb`
  - `knockout_state jsonb`
  - `mood_state jsonb`
  - `excluded_ids jsonb not null default '[]'::jsonb`
  - `last_event jsonb`
  - `state_version bigint not null default 1`
  - `created_at bigint not null`
  - `updated_at bigint not null`
  - `expires_at bigint not null` (rolling 24h TTL from host updates)
- Index: `watch_rooms_expires_at_idx on public.watch_rooms (expires_at)`
- Access: `ENABLE ROW LEVEL SECURITY`; `REVOKE ALL FROM PUBLIC, anon, authenticated`; `GRANT SELECT, INSERT, UPDATE, DELETE TO service_role`. Prevents room enumeration; joins happen solely through `/api/rooms/:code`.

---

## 4. Backend Architecture (`src/`)

### 4.1 `src/supabaseClient.js`
Zero-dependency HTTP wrapper around Supabase endpoints using `fetchImpl` and `AbortSignal.timeout(timeoutMs)` (default `8000ms`):
- **PostgREST (`/rest/v1/...`):** `selectRows`, `insertRow` (supports duplicate conflict `409` detection), `patchRows` (with `Prefer: return=representation` for atomic CAS), `upsertRow`.
- **Auth (`/auth/v1/...`):** `signUpWithEmail({ email, password })`, `signInWithEmail({ email, password })`, `refreshSession({ refreshToken })`, `getUser({ accessToken })`, `signOut({ accessToken })` using `publishableKey` (`sb_publishable_...` or `anon`).
- **Realtime Broadcast (`/realtime/v1/api/broadcast`):** `broadcast({ topic, event, payload, isPrivate = false })` using `secretKey` (`sb_secret_...`). Note: REST Broadcast uses raw `topic` (`cr-room-...`), while WebSocket `phx_join` subscribes to `realtime:${topic}`.

### 4.2 `src/storage.js`
Add `createSupabaseTransport(...)` alongside `upstash` and `fs` transports so **all three backends** implement the complete storage contract:
- Legacy / Global / Session methods (unchanged signatures): `backend`, `loadState`, `saveState`, `updateState`, `loadRecommendations`, `saveRecommendations`, `updateRecommendations`, `loadOrCreateAuthSecret`, `loadSessionRecord`, `createSessionRecordIfAbsent`, `saveSessionRecord`, `updateSessionRecord`.
- New User Watchlist & Watch Room methods:
  - `loadUserWatchlist(userId)` / `upsertUserWatchlist(record)` / `updateUserWatchlist(userId, mutatorFn)` (implemented on `supabase` backed by `user_watchlists`, plus in-memory/fs test parity on `fs`/`upstash` only if needed—primarily exercised cleanly via `supabase` or mocked `supabaseClient`).
  - `loadRoom(code)` / `createRoomIfAbsent(code, record)` / `saveRoom(code, record)` / `updateRoom(code, mutatorFn)` implemented across **`supabase`**, **`upstash`**, and **`fs`** so Watch Rooms work cleanly across local dev, Upstash, and Supabase Postgres!
- **Postgres Optimistic CAS:** `updateKV`, `updateSessionRecord`, `updateUserWatchlist`, `updateRoom` read current row (`cas_version`), compute next payload via `mutatorFn`, then `PATCH ...?pk=eq.<id>&cas_version=eq.<n>` setting `cas_version = n + 1` with `Prefer: return=representation`. Empty array response retries up to `MAX_CAS_ATTEMPTS = 8` before throwing `503`.

### 4.3 `src/supabaseAuth.js` & Unified Session Resolution
- Cookie `cr_supa_auth` (`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`, `; Secure` on HTTPS):
  - Encrypted via AES-256-GCM (`v1.<iv_b64u>.<tag_b64u>.<cipher_b64u>`) using a 32-byte key derived from `sha256("cr_supa_auth:" + authSecret)` so any serverless instance can decrypt/verify without extra secrets.
  - Stores `{ accessToken, refreshToken, expiresAt, userId, email }`.
- Request resolution flow (`authenticateSupabaseRequest(req, nowMs)`):
  1. Decrypt `cr_supa_auth`; if missing/invalid -> `null`.
  2. Call `supabase.auth.getUser(accessToken)`. If near expiry (`nowMs >= expiresAt - 60_000`) or `401`, attempt `refreshSession(refreshToken)` and prepare refreshed `Set-Cookie` header.
  3. Load row in `user_watchlists` for `user.id` (initializing an empty record lazily on first access), run `reconcileExpired` (`24h` auto-archive), save if changed, and return:
     `{ session: { authProvider: 'supabase', id: user.email, email: user.email, userId: user.id, createdAt, activeQueue, archived }, refreshedCookieHeader }`.
- **Auth Endpoints (all POSTs enforce `application/json` CSRF guard & rate limiting):**
  - `POST /api/auth/supabase/signup` -> `{ email, password }`
    - Validates email & password (`8–128` chars, non-whitespace).
    - Calls GoTrue `/auth/v1/signup` (Email Confirmation stays **ON** by default). Handles both confirmation-on (`session: null` / no `access_token` -> returns `200` `{ authenticated: false, pendingEmailConfirmation: true, email, message: 'Check your email to confirm your account, then sign in.' }` — returning neutral message if `identities: []` to avoid account enumeration) and confirmation-off (`access_token` returned -> initializes watchlist, sets `cr_supa_auth`, clears `cr_session`, returns `201` `{ authenticated: true, pendingEmailConfirmation: false, session }`).
  - `POST /api/auth/supabase/login` -> `{ email, password }`
    - Calls GoTrue `/auth/v1/token?grant_type=password`. Loads/initializes watchlist, reconciles 24h queue, sets `cr_supa_auth`, clears `cr_session`, returns `200` `{ authenticated: true, session }`.
  - `POST /api/auth/supabase/session` -> `{ accessToken, refreshToken }`
    - Used once on load when user returns from Supabase email confirmation link (`/#access_token=...`). Server verifies `accessToken` directly via GoTrue `GET /auth/v1/user`, sets `cr_supa_auth`, clears `cr_session`, returns `{ authenticated: true, session }`.
  - `POST /api/auth/supabase/logout` -> revokes token via `/auth/v1/logout`, clears both `cr_supa_auth` and `cr_session`.
- **Unified Ledger Mutations (`/api/sessions/*` + `/api/mood-wheel`):**
  - `/api/sessions/me` checks Supabase Auth first (`cr_supa_auth`), then legacy Session ID (`cr_session`), returning `{ authenticated, session, serverNow }`.
  - `/api/sessions/spin|select|archive-now|restore|rate` operate seamlessly on `user_watchlists` when `authProvider === 'supabase'` or `private_sessions` when `authProvider === 'session'`.
  - `/api/sessions/register` and `/api/sessions/login` clear `cr_supa_auth` on login; `/api/sessions/logout` revokes active Supabase or Session ID session and clears both cookies.

### 4.4 `src/rooms.js` & Watch Room HTTP Endpoints
- **Room Auth:**
  - `POST /api/rooms` creates room row, generates `hostSecret` (32-hex) stored hashed as `host_key_hash`, sets HMAC-signed `cr_room_host` `HttpOnly; SameSite=Lax` cookie mapping up to last 6 hosted room codes to their secrets, and binds `host_owner_key` if signed in.
  - `isHost(room, req, authSession)` returns `true` only if `cr_room_host` verifies via `timingSafeEqual` against `host_key_hash` OR signed-in user matches `host_owner_key`.
- **Endpoints:**
  - `GET /api/config`: `{ supabaseConfigured, supabaseAuthEnabled, realtimeEnabled, supabaseUrl, supabasePublishableKey }` (public keys only; `realtimeEnabled: true` when `supabaseUrl` & `supabasePublishableKey` & `supabaseSecretKey` are present).
  - `POST /api/rooms`: `{ hostName?, wheelMode?, wheelScope?, filters?, sliceIds?, knockoutState?, moodState? }` -> `201` `{ room, shareUrl, realtime, serverNow }`. Initializes `room.excludedIds = []` so Watch Room draws start fresh and never expose a signed-in Host's personal `Watching` / `Watched` history to Guests. For `wheelMode === 'full'`, `sliceIds` is stored as `[]` (not 750 IDs); Host and Guests derive identical slices deterministically from `effectiveCatalog + room.filters + room.excludedIds`.
  - `GET /api/rooms/:code`: Validates `[A-Z0-9]{4,12}`, checks `status === 'active'` and `expiresAt > now` (`404` otherwise), returns `{ room, realtime, serverNow }`.
  - `POST /api/rooms/:code/sync`: Host only (`403` for guests). Updates `wheelMode`, `wheelScope`, `filters`, `sliceIds` (`[]` for `full` mode), `knockoutState`, `moodState`, `excludedIds`, increments `stateVersion`, sets `lastEvent`, extends `expiresAt`, broadcasts `{ broadcastToken, seq: stateVersion, event: { type: 'state_update', ... }, room }`.
  - `POST /api/rooms/:code/spin`: Host only (`403` for guests). Draws uniformly via server `crypto.randomInt` from `effectiveCatalog + room.filters - room.excludedIds` (or `moodState.itemIds - room.excludedIds` when `wheelMode === 'mood'`). Appends `selected.id` to `room.excludedIds`, and if Host is signed in (`cr_supa_auth` or `cr_session`), also idempotently adds `selected.id` to Host's personal 24h `activeQueue` (`addSelection`). Updates `lastEvent` (`type: 'spin'`, `selectedId`, `sliceIds`, `winnerIndex`, `seq`), broadcasts `room_event`, returns `{ selected, winnerIndex, session, room, serverNow }`.
  - `POST /api/rooms/:code/knockout-spin`: Host only (`403` for guests). Picks eliminated contender from active bracket `pool`, updates `knockoutState` (moving eliminated ID and setting `championId`; on champion, appends `championId` to `room.excludedIds` and idempotently records to signed-in Host's `activeQueue`), updates `lastEvent` (`type: 'knockout_spin'`, `eliminatedId`, `eliminatedIndex`, `championId`, `knockoutState`, `seq`), broadcasts `room_event`, returns `{ eliminatedId, eliminatedIndex, championId, session, room, serverNow }`.
  - `POST /api/rooms/:code/restore`: Host only (`403` for guests). Removes `{ id }` from `room.excludedIds` (and restores from signed-in Host's personal queue/archive if present), increments `stateVersion`, broadcasts `state_update`, and returns `{ room, session, serverNow }` so Host `"Restore to Reel"` re-opens a title in the live room cleanly.
  - `POST /api/rooms/:code/leave`: If Host requests close (`close: true`), marks `status: 'closed'` and broadcasts `{ type: 'room_closed' }`. (Guests disconnect client-side via WS leave.)

### 4.5 Dynamic Content Security Policy (`src/server.js`)
- Compute `Content-Security-Policy` cleanly from configured `SUPABASE_URL`:
  - Unconfigured: `connect-src 'self'` (preserves existing CSP tests verbatim).
  - Configured (`https://<host>`): `connect-src 'self' https://<host> wss://<host>`.

---

## 5. Frontend Architecture (`public/`)

### 5.1 `public/realtime.js` (`CR.createRealtimeRoomClient`)
Zero-dependency Phoenix Channels v1.0.0 WebSocket client (`vsn=1.0.0`):
- Connects to `wss://<host>/realtime/v1/websocket?apikey=<publishableKey>&vsn=1.0.0`.
- Joins `realtime:${channelTopic}` with `{ config: { broadcast: { ack: false, self: false }, presence: { enabled: true, key: presenceKey }, private: false } }`.
- Maintains 25s `phoenix` `heartbeat` timer, exponential reconnect backoff `[1000, 2000, 5000, 10000]`, clean disconnect on leave/close, and calls HTTP reconcile (`GET /api/rooms/:code`) on reconnect.
- Tracks `presence_state` & `presence_diff` into a sorted array of `{ key, name, role }` viewers.
- Dispatches verified `broadcast` events (`event === 'room_event'` and `payload.broadcastToken === room.broadcastToken` with `payload.seq > lastSeenSeq`).

### 5.2 Private Screening Modal Auth Tabs (`public/index.html`, `public/styles.css`, `public/app.js`)
Inside `#session-auth-view`:
- Compact provider segmented pill matching existing `.auth-tabs` / `.mode-toggle` aesthetic:
  - **`Email Account`** (Supabase Auth) vs **`Session ID`** (Legacy private ID).
- When `Email Account` is selected:
  - `Sign In` / `Create Account` toggle, email input (`type="email"`, `autocomplete="email"`), password input (`8–128` chars) + confirm password in Create Account mode.
  - Handles instant login OR confirmation-email-sent feedback banner cleanly.
  - On page load, if `#access_token=...` hash is present from Supabase email verification redirect, trades it cleanly with `POST /api/auth/supabase/session` and removes hash from URL.
  - If `/api/config` reports `supabaseAuthEnabled: false` (e.g. offline/local FS mode without Supabase), `Email Account` shows a clean inline notice and defaults cleanly to `Session ID`.

### 5.3 Live Watch Room UI & Controls (`public/index.html`, `public/styles.css`, `public/app.js`)
- **Navbar Trigger:** Compact **`Watch Room`** pill button (`#watch-room-btn`) in `.navbar-actions` with live status indicator dot and active code/count badge when connected.
- **Stage Live Room HUD (`#live-room-bar`):** Shown above selector stage only while inside a Live Room:
  - Displays `LIVE ROOM · <CODE>`, role badge (`Host Controlling` vs `Guest View · Host Controls`), live viewer pills from Realtime Presence (`Alex (Host)`, `Maya`, `Sam`), `Copy Link`, and `Room Info / Leave`.
- **Watch Room Modal (`#room-modal`):**
  - When not in a room: Two clean sections — **Host a Live Room** (display name + `Create Live Room`) and **Join by Code** (room code input + display name + `Join Room`).
  - When inside a room: Shows large copyable Room Code + `?room=CODE` invite link (`Copy Invite Link`), live viewer roster, and `End Room for Everyone` (Host) or `Leave Watch Room` (Guest).
- **URL Auto-Join:** Visiting `/?room=K7M9PQ` automatically calls `GET /api/rooms/K7M9PQ`, switches cleanly into that Watch Room, connects Realtime WebSocket + Presence, and shows a welcoming toast (or clear not-found toast if expired/invalid).
- **Host Control Locking & Stage Isolation for Rooms:**
  - While inside **any** Watch Room (`activeRoom !== null`), `getFilteredEligible()` excludes `activeRoom.excludedIds` instead of the local viewer's personal `activeQueue`/`archived` so Host and every Guest (even Guests signed into their own private account) compute the exact same reel slices and `Full Pool` indices.
  - While connected as a Guest (`!room.isHost`), all spin triggers (`#spin-btn`, `Space` shortcut), reshuffle (`#reshuffle-btn`, `R` shortcut), mode switches (`24 Sample`, `Full Pool`, `Knockout 5`), `AI Mood Reel`, `Draw 5 New`, and catalog filter controls are disabled cleanly; Guests retain Theme toggle, Mute Sound, `Where to Watch`, `Add Movie`, Pool title inspection, and closing their own modals.
  - For a Guest Host (`isHost && !sessionState.authenticated`), `#winner-restore-btn` in `#winner-modal` remains visible for un-excluding a title via `POST /api/rooms/:code/restore`.
- **Host Actions in Room:** When Host changes filters, switches mode/scope, reshuffles 24, builds Mood Reel, spins standard/mood wheel, or clicks Knockout Scan, the Host executes via `/api/rooms/:code/*` (showing authoritative animations locally AND broadcasting synced updates to all Guests).
- **Guest Winner Modal & Personal Saving (`#winner-modal` in Watch Rooms):**
  - When a Host spin or Knockout Championship finishes on a Guest browser, `#winner-modal` **auto-opens** synchronously alongside the Host, displaying title metadata, TMDB poster/runtime/trailer, regional `Where to Watch`, and Guest-appropriate actions:
    - **Signed-in Guest** (`sessionState.authenticated`): shows **`Save to My Watching (24h)`** and **`Mark Watched`** (saving to *their own* personal watchlist via `/api/sessions/select` / `/api/sessions/archive-now` without modifying `activeRoom.excludedIds`) + `Close`. Hides `Restore to Reel`.
    - **Anonymous Guest** (`!sessionState.authenticated`): shows `Sign In to Save Pick` (opening `#session-modal`, which saves the pick after login if desired) + `Close`. Hides `Mark Watched` and `Restore to Reel`.
  - When a Host opens or interacts with `#winner-modal` (`activeRoom.isHost`), `Restore to Reel` triggers `POST /api/rooms/:code/restore` to un-exclude the title from `room.excludedIds` and broadcast to all viewers.

---

## 6. Verification Plan
- **Database Advisors:** Run `supabase_mcp:get_advisors` (`security` and `performance`) after applying `20261206000001_cinema_roulette_supabase.sql`.
- **Unit & Integration Suites (`npm test`):**
  - All existing `77` tests remain passing cleanly.
  - Add `tests/supabaseStorage.test.js` (mocked HTTP PostgREST/Auth/Broadcast server testing `supabaseClient`, `supabase` storage CAS, partial-config error, Auth cookie encryption/refresh/login/signup/email-confirmation exchange, and cross-instance persistence).
  - Add `tests/rooms.test.js` (HTTP Room create/join/host-only `403` guard for guests/spin/knockout-spin/close/broadcast dispatch/CSP header verification).
  - Extend `tests/appFrontendGuards.test.js` (mocked `WebSocket` verifying Dual Auth UI switching, Guest control locking on `?room=CODE`, live Broadcast spin/filter/knockout replay, and Presence roster rendering).
- **Live Verification:** Test live against `jyrjssongqkmdviodlpv` (`https://jyrjssongqkmdviodlpv.supabase.co`) and headless two-tab browser sync (Host tab + Guest tab watching simultaneous Filmstrip Spin + Knockout + Presence).

---

## 7. Open Implementation Calls (Marked Clearly)
- **Builder Calls (Sensible Defaults Chosen Above):**
  - AES-256-GCM encryption for `cr_supa_auth` derives its key via HKDF/SHA-256 from `authSecret` so no second cookie secret env var is needed (`SESSION_SECRET` / `app_kv` covers everything).
  - Room TTL is rolling 24 hours from last host update (`expires_at`), matching Cinema Roulette's 24h screening motif.
  - Watch Room eligibility uses `room.excludedIds` (starting empty) rather than mixing Host's or Guests' personal `activeQueue`/`archived` into room draws, keeping private watchlists private while keeping `Full Pool` (`sliceIds: []`) and `winnerIndex` 100% deterministic across all clients.
  - Signed-in Hosts still save spun winners into their personal 24h `activeQueue`, and `Restore to Reel` inside a room broadcasts `room.excludedIds` removal via `POST /api/rooms/:code/restore` (available even for Guest Hosts).
  - Guests falling back when Supabase Realtime is disabled in local-only mode use 2-second lightweight polling on `GET /api/rooms/:code` so `?room=` remains testable locally without cloud keys.
