# Cinema Roulette

A zero-dependency Node.js web app for spinning a curated 750-title repertory roulette wheel across underrated picks, essential classics, TV series, anime, and documentaries.

## Features

- **750-title read-only catalog** (`underrated_recommendations.txt`) with uniform cryptographic selection (`crypto.randomInt`) across media pools, tiers, subcategories, and search queries.
- **Private Session ID + Password auth** (`scrypt` + per-session salt, `timingSafeEqual`, HMAC-SHA256 `HttpOnly` cookies, hashed disk storage under `sessions/`, login rate limiting, zero directory listing, and stateless anonymous guest mode).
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

## Deployment

### Docker

```bash
docker build -t cinema-roulette .
docker run -d -p 3000:3000 -v cinema_data:/app/data -e SESSION_SECRET="your-random-hex" cinema-roulette
```

### Vercel

Includes [`vercel.json`](vercel.json) and [`api/index.js`](api/index.js) serving static assets from `public/` and routing `/api/*` + `/healthz` to the Node serverless function. To persist Friend Recommendations and Private Sessions across serverless cold starts, configure `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (no extra dependencies required), otherwise Vercel falls back to ephemeral `/tmp` storage.

### Render (1-Click Blueprint)

Includes [`render.yaml`](render.yaml) configured with `/healthz`, auto-generated `SESSION_SECRET`, and a persistent disk at `/var/data` (`DATA_DIR=/var/data`).

### Railway / Fly.io / VPS

- Start command: `npm start`
- Health check path: `/healthz` (or `/api/health`)
- Mount a persistent volume and point `DATA_DIR` to it so private sessions persist across redeploys.
