# Wave 3 Design: Persistent Cloud Storage Adapter (Upstash Redis REST + Local FS)

**Date:** 2026-12-05
**Status:** Approved (autonomous multi-wave execution)

## Problem

Vercel serverless functions execute on ephemeral `/tmp` filesystems that wipe on cold starts. Without external persistence, Friend Recommendations, the guest wheel 24-hour state, and Private Sessions reset whenever serverless instances recycle.

## Architecture

Introduce a zero-dependency asynchronous storage abstraction in `src/storage.js` using Node 20's built-in `fetch` against the Upstash Redis REST API when `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set, falling back cleanly to the existing atomic local-disk `fs` store otherwise.

### 1. Shared Payload Parsers (`src/state.js`, `src/recommendations.js`, `src/sessions.js`)
- Extract `parseStatePayload(parsed)` from `loadState` and `parseRecommendationsPayload(parsed)` from `loadRecommendationsState` so both filesystem and Redis storage enforce identical field sanitization and fallback guarantees with zero duplicated logic.
- Export `normalizeSessionRecord(parsed)` helper (reusing `parseStatePayload`) in `src/sessions.js` or `src/storage.js` for consistent validation.

### 2. Unified `createStorageAdapter` (`src/storage.js`)
- Selects `'upstash'` when both `upstashUrl` (`UPSTASH_REDIS_REST_URL`) and `upstashToken` (`UPSTASH_REDIS_REST_TOKEN`) are non-empty; otherwise defaults to `'fs'`.
- Key schema (with configurable `keyPrefix`, default `'cinema-roulette:'`):
  - `${prefix}state` -> legacy 24h queue + archive JSON
  - `${prefix}recommendations` -> friend recommendations queue, active entries, votes, and retired list JSON
  - `${prefix}auth-secret` -> HMAC cookie signing secret (`SET ... NX` + re-read guarantees multi-instance consistency when `SESSION_SECRET` is omitted)
  - `${prefix}session:${sha256(id).slice(0, 32)}` -> private session record (`SET ... NX` atomic claim during registration)
- Upstash REST transport sends `POST ${cleanUrl}` with `Authorization: Bearer ${cleanToken}` and `AbortSignal.timeout(timeoutMs)`.

### 3. Wiring (`src/sessions.js`, `src/server.js`, `.env.example`, `README.md`)
- Update `createSessionManager` and `createAppHandler` / `createRuntimeHandler` to use async storage operations inside their existing mutex queues.
- Include `storageBackend: storage.backend` (`'fs'` | `'upstash'`) on `/healthz` and `/api/health`.
- Document `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in `.env.example` and `README.md`.
