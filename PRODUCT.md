# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Solo viewers and friend groups deciding what to watch on desktop and mobile browsers. Authenticated users maintain private server-persisted sessions (`Currently Watching`, `Watched`, star ratings, and screening notes), while unauthenticated visitors can spin the wheel in stateless anonymous guest mode without exposing or storing watchlist state.

## Product Purpose

Help indecisive viewers choose a movie, TV show, anime series, anime movie, or documentary from a curated 750-title library using an interactive roulette wheel, look up region-aware streaming/watch options, and track picks, 1–5 star ratings, and screening notes in private server-persisted watchlists so repeated spins do not resurface already-picked titles until restored.

## Positioning

Uniform cryptographic random selection across 750 curated recommendations (300 Underrated, 200 Essentials, 50 Marvel/DC, 200 Expansion) paired with physical-feeling roulette wheel mechanics, synthesized audio feedback, region-aware "Where to Watch" lookups, private password-protected watchlists, and a 24-hour active watchlist queue that automatically archives picks into rated `Watched` history unless restored.

## Operating Context

Web application served by a zero-dependency Node.js HTTP server (`node src/server.js`) using `underrated_recommendations.txt` as a strictly read-only catalog, hashed private session files under `sessions/`, optional `TMDB_API_KEY` / `WATCH_REGION` environment configuration for Watch Providers lookup, `state.json` for legacy compatibility routes, and UI-preference-only `localStorage` across desktop and mobile viewports.

## Capabilities and Constraints

- Keep the `Cinema Roulette` brand name.
- Keep the read-only 750-title catalog (`underrated_recommendations.txt`) with all metadata: title, release year, language/subtitle notes, part, subcategory, tier (`underrated` / `essential`), and synopsis.
- Preserve filtering by media pools (Movies, TV Shows, Anime Series, Anime Movies, Docs & More), curation tiers (Underrated, Essentials), subcategory dropdown, text search, and wheel mode (`Full pool` vs `24 sample` with Reshuffle while keeping uniform selection across all matching titles).
- Preserve synthesized Web Audio tick and win sound effects with mute state persistence (storing only non-watchlist UI preferences—mute state and watch region—in `localStorage` under `cinema-roulette:prefs:v1`, with zero watchlist or session state stored in `localStorage`).
- Preserve the zero-dependency Node.js + vanilla HTML/CSS/JS stack, static assets (`/`, `/styles.css`, `/app.js`, `/animations.js`, `/wheel.js`, `/audio.js`), and legacy compatibility routes (`/api/catalog`, `/api/state`, `/api/spin`, `/api/restore`, `/api/archive-now`).
- **Private server-persisted sessions:** Support private sessions authenticated by `Session ID` + `Password` (`scrypt` password hashing with timing-safe verification + HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookie `cr_session` via `/api/sessions/me`, `/api/sessions/register`, `/api/sessions/login`, `/api/sessions/logout`, `/api/sessions/spin`, `/api/sessions/select`, `/api/sessions/restore`), hashed per-session disk storage under `sessions/` (`sha256` filename with zero directory enumeration and per-client login rate limiting), Sign Out view lock (`Currently Watching` and `Watched` locked until signed in), and stateless anonymous guest spins (`POST /api/spin` with `stateless: true`) with zero watchlist data persisted in `localStorage`.
- **Region-aware "Where to Watch" lookup:** Provide region-aware watch links (`JustWatch`, `IMDb`, `Crunchyroll` / `AniList` for anime, `TMDB` / `Letterboxd` / `Watch Search` for movies/TV/docs) plus optional cached `TMDB_API_KEY` Watch Providers API data via `GET /api/where-to-watch`, accessible from the active program note, Winner Modal, and Queue/Watched rows (`#watch-modal`).
- **Watched 1–5 star ratings & screening notes:** Support inline SVG 1–5 star ratings and optional 240-character screening notes on `Watched` titles via `POST /api/sessions/rate` and atomic `POST /api/sessions/archive-now` (from the Winner Modal or `Watched` ledger), with `Recent` / `Top Rated` archive sorting and session average rating statistics.
- **Explicit motion constraint:** Do NOT follow `prefers-reduced-motion: reduce`; full visual animations, wheel physics, and transitions must always run.

## Brand Commitments

- Brand name: `Cinema Roulette`

## Evidence on Hand

- `underrated_recommendations.txt`: 750 curated entries spanning 15 parts and 40+ subcategories with synopses.
- Zero-dependency Node.js backend (`src/server.js`, `src/parser.js`, `src/state.js`, `src/sessions.js`, `src/watchProviders.js`) and vanilla frontend (`public/`) verified by `npm test` (`tests/*.test.js`).

## Product Principles

- Fair selection: visual wheel sampling (24 slices) never biases uniform cryptographic draws across the full eligible pool.
- Tactile, unthrottled motion: spinning, needle clapper feedback, star pops, and title reveals carry rich kinetic feedback regardless of OS reduced-motion settings.
- Private server-owned watchlists & stateless guest browsing: signed-in viewers keep independent server-persisted `Currently Watching` / `Watched` histories, ratings, and notes behind password-protected `HttpOnly` cookie auth, while anonymous visitors spin freely with zero local watchlist persistence.
- Zero-dependency simplicity: fast, self-contained local Node server with read-only catalog safety.
