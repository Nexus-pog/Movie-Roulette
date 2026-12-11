# Cinema Roulette

A zero-dependency Node.js web app for spinning a curated 750-title repertory roulette wheel across underrated picks, essential classics, TV series, anime, and documentaries.

## Features

- **750-title read-only catalog** (`underrated_recommendations.txt`) with uniform cryptographic selection (`crypto.randomInt`) across media pools, tiers, subcategories, and search queries.
- **Dual Private Accounts & Guest Mode**: Supabase Email/Password accounts (AES-256-GCM encrypted `cr_sb_auth` `HttpOnly` cookies + per-user `user_watchlists` RLS persistence), Private Session ID + Password (`scrypt` + per-session salt, `timingSafeEqual`, HMAC-SHA256 `cr_session` `HttpOnly` cookies for isolated watchlists), and stateless anonymous guest wheel spinning.
- **Tiered Anti-Bot & Access Controls**: Verified Supabase Email accounts gate expensive/shared features (AI Mood Wheel, Gemini auto-fill, recommendation submission/voting, moderation, and `POST /api/rooms`), fail-closed moderation requires configured `ADMIN_PIN`, shared `app_kv` guest mutations are blocked (`401`), and distributed sliding-window rate limits protect public, auth, AI, moderation, and room endpoints across serverless invocations.
- **Live Watch Rooms** (`POST /api/rooms` + `?room=CODE` invite links): Verified-email hosts get 6-character rooms with `cr_room_host` HMAC verification, server-authoritative Wheel Spins & Knockout 5 brackets, and synchronized real-time updates verified against `GET /api/rooms/:code` over Supabase Realtime Broadcast & Presence (plus local/Upstash storage parity).
- **Region-aware Where to Watch** (`JustWatch`, `IMDb`, `Crunchyroll`, `AniList`, `TMDB`, `Letterboxd`) plus optional cached `TMDB_API_KEY` Watch Providers integration.
- **Watched 1–5 SVG star ratings & screening notes** with `Recent` / `Top Rated` sorting and session average stats.
- **Tactile wheel physics & synthesized Web Audio** tick/win effects.

## Local Development

Requires **Node.js >= 20**.

```bash
npm test
npm start
```

Open `http://localhost:3000` (or set `HOST=127.0.0.1` for loopback-only binding).

## Environment Variables

Copy `.env.example` or set these in your hosting provider:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port to bind |
| `HOST` | `0.0.0.0` | Network interface (`0.0.0.0` required in containers/PaaS) |
| `DATA_DIR` | `.` | Persistent directory for `sessions/`, `.auth-secret`, and `state.json` |
| `SESSION_SECRET` | Auto-generated | Optional >= 32-char secret for signing `cr_session` cookies (throws `500` if shorter than 32 chars) |
| `ALLOWED_ORIGINS` | *(empty)* | Comma-separated allowed origins (`https://...`) for same-origin CSRF guards and email `redirectTo` verification |
| `TRUST_PROXY` | *(auto on Vercel/Render)* | Set `true` behind reverse proxies to trust `X-Forwarded-Proto` (`Secure` cookies / `HSTS`) and proxy IP headers |
| `TMDB_API_KEY` | *(empty)* | Optional TMDB v3 API key for live regional provider badges |
| `WATCH_REGION` | `US` | Default ISO 3166-1 alpha-2 watch region |
| `GEMINI_API_KEY` | *(empty)* | Optional Google Gemini API key for Friend Recommendations auto-fill |
| `GEMINI_MODEL` | `gemini-4-hydrogen` | Gemini model used for metadata auto-fill |
| `RECOMMENDATION_BATCH_QUOTA` | `5` | Pending friend picks before automatic batch sync (`5` or `6`) |
| `RECOMMENDATION_AUTOFILL_RATE_LIMIT` | `12` | Max Gemini autofill / mood wheel requests per verified user (`2x` per IP) per 10 minutes |
| `ADMIN_PIN` | *(empty)* | **Fail-closed** moderation PIN required for `Sync Now` and `Remove` (moderation endpoints return `403` if unset) |
| `UPSTASH_REDIS_REST_URL` | *(empty)* | Optional Upstash Redis REST URL for serverless persistence (Vercel) |
| `UPSTASH_REDIS_REST_TOKEN` | *(empty)* | Optional Upstash Redis REST Bearer token |
| `UPSTASH_KEY_PREFIX` | `cinema-roulette:` | Optional Redis key prefix for multi-environment isolation |
| `SUPABASE_URL` | *(empty)* | Optional Supabase project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_PUBLISHABLE_KEY` | *(empty)* | Public Supabase client key (`sb_publishable_...`) exposed via `/api/config` for Realtime WebSockets & Auth |
| `SUPABASE_SECRET_KEY` | *(empty)* | **Server-only** Supabase secret key (`sb_secret_...`) for PostgREST writes and Realtime REST Broadcast |
| `SUPABASE_KEY_PREFIX` | `cinema-roulette:` | Optional key prefix scoping `app_kv` keys in Supabase Postgres |

> **Important:** Always set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` together. Setting `SUPABASE_URL` without `SUPABASE_SECRET_KEY` intentionally throws a `500` startup/storage error instead of silently falling back to local disk. Never expose `SUPABASE_SECRET_KEY` to browser code or commit `.env`.

### Supabase Setup, Email Confirmation & Watch Rooms

1. **Database Schema, RLS & Distributed Rate Limits:** Apply all migrations in [`supabase/migrations/`](supabase/migrations/) (`20261206000001_cinema_roulette_supabase.sql`, `20261206000002_revoke_user_watchlists_excess_privileges.sql`, and `20261211000001_security_hardening_rate_limits.sql`) to create `app_kv`, `private_sessions`, `user_watchlists` (RLS-protected per `auth.uid()`), `watch_rooms` (24-hour TTL), and `rate_limits` + the atomic `consume_rate_limit` RPC.
2. **Email Confirmation:** In Supabase Dashboard -> **Authentication -> Providers -> Email**, keep **Confirm email** enabled and add your app origin (for example `http://localhost:3000` or your Vercel production URL) under **Authentication -> URL Configuration -> Redirect URLs**. Signups require passwords of at least 8 characters and validate `redirectTo` against your origin / `ALLOWED_ORIGINS`; clicking the confirmation link redirects back with `#access_token=...`, which the server exchanges via `POST /api/supabase-auth/complete` (`/auth/v1/user`) before sealing the `cr_sb_auth` `HttpOnly` cookie.
3. **Live Watch Rooms (`?room=CODE`):** Verified Email users can create a room via `POST /api/rooms` (issuing a 6-character code and `HttpOnly` `cr_room_host` HMAC cookie). Guests join via code or `/?room=CODE` without logging in and verify all Realtime Broadcast events against `GET /api/rooms/:code`, while Host-only mutations enforce `403` for Guests and miss lookups are rate-limited.
4. **Hardened Edge Headers & Dynamic CSP:** [`vercel.json`](vercel.json) enforces strict static and API security headers at the CDN (`Content-Security-Policy` with `object-src 'none'`, `Strict-Transport-Security`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `X-Frame-Options: DENY`, and `X-Robots-Tag: noindex, nofollow` for `/api/*`), while `src/server.js` mirrors these headers and appends the configured `SUPABASE_URL` HTTP/WebSocket origin to `connect-src`. [`public/robots.txt`](public/robots.txt) disallows crawler indexing of `/api/` and `/healthz`.

## Deployment

### Docker

```bash
docker build -t cinema-roulette .
docker run -d -p 3000:3000 -v cinema_data:/app/data -e SESSION_SECRET="your-random-hex" cinema-roulette
```

### Vercel

Includes [`vercel.json`](vercel.json) and [`api/index.js`](api/index.js) serving static assets from `public/` and routing `/api/*` + `/healthz` to the Node serverless function. To persist Friend Recommendations, Private Sessions, User Watchlists, and Watch Rooms across serverless cold starts, configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` (or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`; no extra dependencies required), otherwise Vercel falls back to ephemeral `/tmp` storage.

### Render (1-Click Blueprint)

Includes [`render.yaml`](render.yaml) configured with `/healthz`, auto-generated `SESSION_SECRET`, and a persistent disk at `/var/data` (`DATA_DIR=/var/data`).

### Railway / Fly.io / VPS

- Start command: `npm start`
- Health check path: `/healthz` (or `/api/health`)
- Mount a persistent volume and point `DATA_DIR` to it so private sessions persist across redeploys.
