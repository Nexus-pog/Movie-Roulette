# Cinema Roulette

A zero-dependency Node.js web app for spinning a curated 750-title repertory roulette wheel across underrated picks, essential classics, TV series, anime, and documentaries.

## Features

- **750-title read-only catalog** (`underrated_recommendations.txt`) with uniform cryptographic selection (`crypto.randomInt`) across media pools, tiers, subcategories, and search queries.
- **Dual Private Accounts & Guest Mode**: Supabase Email/Password accounts (AES-256-GCM encrypted `cr_sb_auth` `HttpOnly` cookies + per-user `user_watchlists` RLS persistence), Private Session ID + Password (`scrypt` + per-session salt, `timingSafeEqual`, HMAC-SHA256 `cr_session` `HttpOnly` cookies), and stateless anonymous guest mode.
- **Live Watch Rooms** (`POST /api/rooms` + `?room=CODE` invite links): 6-character rooms with `cr_room_host` HMAC host verification, server-authoritative Wheel Spins & Knockout 5 brackets, and synchronized real-time updates over Supabase Realtime Broadcast & Presence (plus local/Upstash storage parity).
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
| `SESSION_SECRET` | Auto-generated | 64-char hex secret for signing `cr_session` cookies |
| `TMDB_API_KEY` | *(empty)* | Optional TMDB v3 API key for live regional provider badges |
| `WATCH_REGION` | `US` | Default ISO 3166-1 alpha-2 watch region |
| `GEMINI_API_KEY` | *(empty)* | Optional Google Gemini API key for Friend Recommendations auto-fill |
| `GEMINI_MODEL` | `gemini-4-hydrogen` | Gemini model used for metadata auto-fill |
| `RECOMMENDATION_BATCH_QUOTA` | `5` | Pending friend picks before automatic batch sync (`5` or `6`) |
| `RECOMMENDATION_AUTOFILL_RATE_LIMIT` | `20` | Max Gemini autofill / mood wheel requests per IP per 10 minutes |
| `ADMIN_PIN` | *(empty)* | Optional moderator PIN protecting Sync Now and Remove actions |
| `UPSTASH_REDIS_REST_URL` | *(empty)* | Optional Upstash Redis REST URL for serverless persistence (Vercel) |
| `UPSTASH_REDIS_REST_TOKEN` | *(empty)* | Optional Upstash Redis REST Bearer token |
| `UPSTASH_KEY_PREFIX` | `cinema-roulette:` | Optional Redis key prefix for multi-environment isolation |
| `SUPABASE_URL` | *(empty)* | Optional Supabase project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_PUBLISHABLE_KEY` | *(empty)* | Public Supabase client key (`sb_publishable_...`) exposed via `/api/config` for Realtime WebSockets & Auth |
| `SUPABASE_SECRET_KEY` | *(empty)* | **Server-only** Supabase secret key (`sb_secret_...`) for PostgREST writes and Realtime REST Broadcast |
| `SUPABASE_KEY_PREFIX` | `cinema-roulette:` | Optional key prefix scoping `app_kv` keys in Supabase Postgres |

> **Important:** Always set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` together. Setting `SUPABASE_URL` without `SUPABASE_SECRET_KEY` intentionally throws a `500` startup/storage error instead of silently falling back to local disk. Never expose `SUPABASE_SECRET_KEY` to browser code or commit `.env`.

### Supabase Setup, Email Confirmation & Watch Rooms

1. **Database Schema & RLS:** Apply the migrations in [`supabase/migrations/`](supabase/migrations/) (`20261206000001_cinema_roulette_supabase.sql` and `20261206000002_revoke_user_watchlists_excess_privileges.sql`) to create `app_kv`, `private_sessions`, `user_watchlists` (RLS-protected per `auth.uid()`), and `watch_rooms` (24-hour TTL).
2. **Email Confirmation:** In Supabase Dashboard -> **Authentication -> Providers -> Email**, keep **Confirm email** enabled and add your app origin (for example `http://localhost:3000` or your Vercel production URL) under **Authentication -> URL Configuration -> Redirect URLs**. Unconfirmed signups prompt the user to verify their email; clicking the confirmation link redirects back with `#access_token=...`, which the server exchanges via `POST /api/supabase-auth/complete` (`/auth/v1/user`) before sealing the `cr_sb_auth` `HttpOnly` cookie.
3. **Live Watch Rooms (`?room=CODE`):** Any user can create a room via `POST /api/rooms` (issuing a 6-character code and `HttpOnly` `cr_room_host` HMAC cookie). Guests join via code or `/?room=CODE` without logging in and receive live filter updates, spins, and Knockout bracket eliminations via Supabase Realtime (`Broadcast` + `Presence`), while Host-only mutations enforce `403` for Guests.
4. **Dynamic CSP:** When `SUPABASE_URL` is configured, `Content-Security-Policy` dynamically appends the Supabase HTTP and WebSocket (`wss://` / `ws://`) origins to `connect-src` while keeping `default-src 'self'` and `img-src 'self' data: https://image.tmdb.org` strict.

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
