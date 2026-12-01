# Spin The Wheel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local cinema-dark "Spin The Wheel" web application that loads all 500 curated entries from `underrated_recommendations.txt`, picks uniformly at random with readable wheel sampling, and tracks selected items with a live 24-hour real-time countdown before permanently archiving them.

**Architecture:** A zero-dependency Node.js HTTP server (`src/server.js`) parses `underrated_recommendations.txt` (read-only) via `src/parser.js`, persists 24-hour queue and archive state to `state.json` via `src/state.js`, and serves a vanilla HTML/CSS/JS frontend (`public/`) featuring a Canvas physics wheel, Web Audio API sound effects, confetti, and live `HH:MM:SS` countdowns.

**Tech Stack:** Node.js v24 (ES Modules, `node:http`, `node:fs`, `node:crypto`, `node:test`, `node:assert/strict`), Vanilla HTML5 Canvas, CSS3, ES2022+ JavaScript, Web Audio API.

**Spec:** Agreed design from `/grill-me` session (read-only `underrated_recommendations.txt`, local Node.js server + `state.json`, 24h immediate removal to Active Queue with auto-archive after 24h, dynamic 20–24 slice sampling for pools >24, cinema-dark UI + Web Audio + Winner Modal).

## Global Constraints

- Node.js v24+ with zero external npm dependencies (built-in modules only).
- `underrated_recommendations.txt` MUST remain strictly read-only; never modify or overwrite it.
- All 24-hour timers and archived state MUST persist on disk in `state.json` (with atomic writes) so state survives server restarts and browser reloads.
- Randomness MUST use `crypto.randomInt` on the server (or `crypto.getRandomValues` on client) uniformly across the entire eligible filtered pool, regardless of how many slices are displayed on the wheel.
- All automated tests use `node --test` and `node:assert/strict`.

## Review Focus

- Titles containing nested parentheses and `YYYY-present` year spans (e.g. `443. Delicious in Dungeon (Dungeon Meshi) (2024-present) | Japanese (English Subtitles / Dub)`) must parse into exact `title`, `year`, and `language` without truncation (tested in Task 1).
- Server/app offline across the 24h boundary: if `state.json` contains an entry whose `expiresAt <= now`, `reconcileExpired` must move it to `archived` immediately on load/API call (tested in Task 2).
- Corrupt or missing `state.json` on startup must recover cleanly to `{ activeQueue: [], archived: [] }` without crashing the server (tested in Task 2).
- Spinning when the eligible filtered pool is empty (0 items left) must return HTTP `400` from `/api/spin` and disable the Spin button in the UI (tested in Task 3).
- Rapid/duplicate restore or archive calls for the same `id` must be idempotent and never create duplicate entries in `activeQueue` or `archived` (tested in Task 2 & Task 3).

---

### Task 1: Project Scaffolding & `underrated_recommendations.txt` Parser

**Files:**
- Create: `package.json`
- Create: `src/parser.js`
- Test: `tests/parser.test.js`

**Interfaces:**
- Consumes: `underrated_recommendations.txt` (read-only file path)
- Produces: `parseRecommendations(filePath: string) -> { items: MediaItem[], parts: string[], subcategories: string[] }` where `MediaItem` is `{ id: string, num: number, title: string, year: string, language: string, synopsis: string, tier: 'underrated' | 'essential', type: 'movie' | 'tv' | 'anime_series' | 'anime_movie' | 'other', part: string, subcategory: string }`

- [ ] **Step 1: Create `package.json` with ESM and test script**

Create `package.json` with `"name": "spin-the-wheel"`, `"type": "module"`, `"private": true`, and `"scripts": { "start": "node src/server.js", "test": "node --test tests/*.test.js" }`.

- [ ] **Step 2: Write the failing parser tests in `tests/parser.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseRecommendations } from '../src/parser.js';

const FILE_PATH = path.resolve('underrated_recommendations.txt');

describe('parseRecommendations', () => {
  it('parses all 500 entries with complete metadata', () => {
    const { items, parts, subcategories } = parseRecommendations(FILE_PATH);
    assert.equal(items.length, 500);
    assert.equal(parts.length, 9);
    assert.equal(subcategories.length, 40);

    for (const item of items) {
      assert.ok(item.id, 'id missing');
      assert.ok(item.title, `title missing for ${item.id}`);
      assert.ok(item.year, `year missing for ${item.id}`);
      assert.ok(item.language, `language missing for ${item.id}`);
      assert.ok(item.synopsis, `synopsis missing for ${item.id}`);
      assert.ok(['underrated', 'essential'].includes(item.tier));
      assert.ok(['movie', 'tv', 'anime_series', 'anime_movie', 'other'].includes(item.type));
    }
  });

  it('handles nested parentheses and YYYY-present year spans', () => {
    const { items } = parseRecommendations(FILE_PATH);
    const dungeon = items.find((i) => i.id === '443');
    assert.ok(dungeon);
    assert.equal(dungeon.title, 'Delicious in Dungeon (Dungeon Meshi)');
    assert.equal(dungeon.year, '2024-present');
    assert.equal(dungeon.language, 'Japanese (English Subtitles / Dub)');
    assert.equal(dungeon.tier, 'essential');
    assert.equal(dungeon.type, 'anime_series');
  });

  it('assigns tiers and types accurately across parts', () => {
    const { items } = parseRecommendations(FILE_PATH);
    assert.equal(items.find((i) => i.id === '001').type, 'movie');
    assert.equal(items.find((i) => i.id === '001').tier, 'underrated');
    assert.equal(items.find((i) => i.id === '111').type, 'tv');
    assert.equal(items.find((i) => i.id === '186').type, 'anime_series');
    assert.equal(items.find((i) => i.id === '241').type, 'anime_movie');
    assert.equal(items.find((i) => i.id === '271').type, 'other');
    assert.equal(items.find((i) => i.id === '301').tier, 'essential');
    assert.equal(items.find((i) => i.id === '476').type, 'anime_movie');
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test`
Expected: FAIL with module not found (`../src/parser.js`).

- [ ] **Step 4: Implement `parseRecommendations(filePath)` in `src/parser.js`**

Read the file synchronously with `fs.readFileSync(filePath, 'utf8')`, split on `\r?\n`, track `currentPart` (lines matching `^PART\s+(\d+):\s+(.+)$`), map Part numbers `1,6 -> 'movie'`, `2,7 -> 'tv'`, `3,8 -> 'anime_series'`, `4,9 -> 'anime_movie'`, `5 -> 'other'`, map Part numbers `1..5 -> 'underrated'` and `6..9 -> 'essential'`, track `currentSubcategory` (lines matching `^\[(.+)\]$`), and match entry headers with `^(\d{3})\.\s+(.+?)\s+\(([^()]+)\)\s+\|\s+(.+)$` followed by the next trimmed non-empty line as `synopsis`.

- [ ] **Step 5: Run test to verify it passes and commit**

Run: `npm test`
Expected: PASS (3/3 tests).
Commit: `git add package.json src/parser.js tests/parser.test.js && git commit -m "feat: add recommendations parser with full metadata extraction"`

---

### Task 2: 24-Hour Persistence & Real-Time Reconciliation (`src/state.js`)

**Files:**
- Create: `src/state.js`
- Test: `tests/state.test.js`

**Interfaces:**
- Consumes: `stateFilePath: string`, `nowMs: number`
- Produces:
  - `TWENTY_FOUR_HOURS_MS` (`86_400_000`)
  - `loadState(stateFilePath: string) -> { activeQueue: QueueEntry[], archived: ArchiveEntry[] }`
  - `saveState(stateFilePath: string, state: AppState) -> void` (atomic write via temp file + rename)
  - `reconcileExpired(state: AppState, nowMs?: number) -> { state: AppState, changed: boolean }`
  - `addSelection(state: AppState, id: string, nowMs?: number) -> AppState`
  - `restoreItem(state: AppState, id: string) -> AppState`
  - `archiveNow(state: AppState, id: string, nowMs?: number) -> AppState`

- [ ] **Step 1: Write the failing state tests in `tests/state.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TWENTY_FOUR_HOURS_MS,
  loadState,
  saveState,
  reconcileExpired,
  addSelection,
  restoreItem,
  archiveNow,
} from '../src/state.js';

describe('state management & 24h reconciliation', () => {
  it('returns empty state when file is missing or corrupt', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-'));
    const missing = path.join(tmpDir, 'missing.json');
    assert.deepEqual(loadState(missing), { activeQueue: [], archived: [] });

    const corrupt = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(corrupt, '{not-valid-json', 'utf8');
    assert.deepEqual(loadState(corrupt), { activeQueue: [], archived: [] });
  });

  it('adds selection with 24h expiry and prevents duplicates', () => {
    const now = 1_700_000_000_000;
    let state = { activeQueue: [], archived: [] };
    state = addSelection(state, '001', now);
    state = addSelection(state, '001', now + 1000);
    assert.equal(state.activeQueue.length, 1);
    assert.equal(state.activeQueue[0].expiresAt, now + TWENTY_FOUR_HOURS_MS);
  });

  it('reconciles expired entries into archived after 24h', () => {
    const now = 1_700_000_000_000;
    let state = { activeQueue: [], archived: [] };
    state = addSelection(state, '001', now);
    state = addSelection(state, '002', now + 5000);

    const before = reconcileExpired(state, now + TWENTY_FOUR_HOURS_MS - 1);
    assert.equal(before.changed, false);
    assert.equal(before.state.activeQueue.length, 2);

    const atExpiry = reconcileExpired(state, now + TWENTY_FOUR_HOURS_MS);
    assert.equal(atExpiry.changed, true);
    assert.equal(atExpiry.state.activeQueue.length, 1);
    assert.equal(atExpiry.state.activeQueue[0].id, '002');
    assert.equal(atExpiry.state.archived.length, 1);
    assert.equal(atExpiry.state.archived[0].id, '001');
  });

  it('supports restoreItem and archiveNow idempotently', () => {
    const now = 1_700_000_000_000;
    let state = { activeQueue: [], archived: [] };
    state = addSelection(state, '010', now);
    state = archiveNow(state, '010', now + 100);
    assert.equal(state.activeQueue.length, 0);
    assert.equal(state.archived.length, 1);

    state = restoreItem(state, '010');
    state = restoreItem(state, '010');
    assert.equal(state.activeQueue.length, 0);
    assert.equal(state.archived.length, 0);
  });

  it('saves and reloads state atomically', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-save-'));
    const file = path.join(tmpDir, 'state.json');
    const state = addSelection({ activeQueue: [], archived: [] }, '042', 123456);
    saveState(file, state);
    assert.deepEqual(loadState(file), state);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL with module not found (`../src/state.js`).

- [ ] **Step 3: Implement `src/state.js`**

Implement `TWENTY_FOUR_HOURS_MS`, `loadState`, `saveState` (write to `${stateFilePath}.tmp` then `fs.renameSync`), `reconcileExpired`, `addSelection`, `restoreItem`, and `archiveNow` as pure state-transition functions (except `loadState`/`saveState`).

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `npm test`
Expected: PASS.
Commit: `git add src/state.js tests/state.test.js && git commit -m "feat: add 24h queue state persistence and expiration reconciliation"`

---

### Task 3: Local HTTP Server & REST API (`src/server.js`)

**Files:**
- Create: `src/server.js`
- Test: `tests/server.test.js`

**Interfaces:**
- Consumes: `parseRecommendations` (`src/parser.js`), `loadState`, `saveState`, `reconcileExpired`, `addSelection`, `restoreItem`, `archiveNow` (`src/state.js`)
- Produces: `createAppServer({ catalogPath, statePath, publicDir }) -> http.Server` and `filterCatalog(items, filters)`

- [ ] **Step 1: Write the failing server API tests in `tests/server.test.js`**

```js
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.js';

describe('HTTP API', () => {
  let server;
  afterEach(() => new Promise((resolve) => (server ? server.close(resolve) : resolve())));

  async function startTestServer() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-api-'));
    const statePath = path.join(tmpDir, 'state.json');
    server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath,
      publicDir: path.resolve('public'),
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return `http://127.0.0.1:${port}`;
  }

  it('serves catalog and initial empty state', async () => {
    const base = await startTestServer();
    const catRes = await fetch(`${base}/api/catalog`);
    assert.equal(catRes.status, 200);
    const cat = await catRes.json();
    assert.equal(cat.items.length, 500);

    const stateRes = await fetch(`${base}/api/state`);
    assert.equal(stateRes.status, 200);
    const st = await stateRes.json();
    assert.deepEqual(st.activeQueue, []);
    assert.deepEqual(st.archived, []);
  });

  it('spins uniformly from filtered pool, tracks 24h queue, and supports restore/archive', async () => {
    const base = await startTestServer();
    const spinRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: { type: 'anime_movie', tier: 'essential' } }),
    });
    assert.equal(spinRes.status, 200);
    const spinData = await spinRes.json();
    assert.equal(spinData.selected.type, 'anime_movie');
    assert.equal(spinData.selected.tier, 'essential');
    assert.equal(spinData.state.activeQueue.length, 1);

    const archRes = await fetch(`${base}/api/archive-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: spinData.selected.id }),
    });
    assert.equal(archRes.status, 200);
    const archData = await archRes.json();
    assert.equal(archData.activeQueue.length, 0);
    assert.equal(archData.archived.length, 1);

    const restRes = await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: spinData.selected.id }),
    });
    assert.equal(restRes.status, 200);
    const restData = await restRes.json();
    assert.equal(restData.archived.length, 0);
  });

  it('returns 400 when eligible pool is empty', async () => {
    const base = await startTestServer();
    const res = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: { search: 'zzz_nonexistent_title_999' } }),
    });
    assert.equal(res.status, 400);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL with module not found (`../src/server.js`).

- [ ] **Step 3: Implement `src/server.js`**

Implement `filterCatalog(items, filters)` and `createAppServer({ catalogPath, statePath, publicDir })` using `node:http` and `crypto.randomInt`, serving `GET /api/catalog`, `GET /api/state`, `POST /api/spin`, `POST /api/restore`, `POST /api/archive-now`, and static files under `public/` (with path-traversal protection). When `src/server.js` is executed directly (`import.meta.url === pathToFileURL(process.argv[1]).href`), listen on `process.env.PORT || 3000` on `127.0.0.1` and log the URL.

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `npm test`
Expected: PASS.
Commit: `git add src/server.js tests/server.test.js && git commit -m "feat: add zero-dependency Node HTTP server and spin/queue API"`

---

### Task 4: Frontend Shell & Cinema-Dark Styles (`public/index.html`, `public/styles.css`)

**Files:**
- Create: `public/index.html`
- Create: `public/styles.css`

**Interfaces:**
- Produces DOM IDs consumed by `public/app.js`:
  - Filters: `#filter-type`, `#filter-tier`, `#filter-subcategory`, `#filter-search`, `#eligible-count`
  - Wheel controls: `#wheel-canvas`, `#spin-btn`, `#reshuffle-btn`, `#mute-btn`, `#slice-note`
  - Tabs & Lists: `#tab-queue`, `#tab-archive`, `#tab-browse`, `#queue-count`, `#archive-count`, `#queue-list`, `#archive-list`, `#browse-list`
  - Winner Modal: `#winner-modal`, `#winner-title`, `#winner-meta`, `#winner-synopsis`, `#winner-countdown`, `#modal-close-btn`, `#modal-restore-btn`, `#confetti-canvas`

- [ ] **Step 1: Create `public/index.html`**

Build the semantic HTML layout with:
- Header bar (title, remaining pool badge, Mute/Unmute toggle)
- Left/Center stage: Filter bar (Type pills/select, Tier select, Subcategory select, Search input) + HTML5 `<canvas id="wheel-canvas">` with a fixed top pointer + **SPIN** & **Reshuffle Slices** buttons + slice-sampling indicator
- Right sidebar: Tabbed panel for **24h Active Queue** (default), **Archived / Removed**, and **Browse Pool**
- Winner Reveal Modal + Confetti overlay canvas

- [ ] **Step 2: Create `public/styles.css`**

Style with a cinema-dark palette (`#0b0d14` background, `#141824` cards, `#f5b942` gold & `#ff4d6d` / `#00e5ff` neon accents, clean system/display typography, responsive 2-column desktop / 1-column mobile layout, crisp modal & countdown badge styling).

- [ ] **Step 3: Verify static files are served cleanly**

Start server briefly or verify via `node -e` / `tests/server.test.js` that `GET /` returns `200` with `text/html`.
Commit: `git add public/index.html public/styles.css && git commit -m "feat: add cinema-dark HTML layout and CSS styling"`

---

### Task 5: Wheel Physics Renderer & Web Audio Synthesizer (`public/wheel.js`, `public/audio.js`)

**Files:**
- Create: `public/audio.js`
- Create: `public/wheel.js`

**Interfaces:**
- `public/audio.js` exports: `createSoundEngine() -> { playTick(): void, playWin(): void, setMuted(muted: boolean): void, isMuted(): boolean }`
- `public/wheel.js` exports: `createWheel(canvas: HTMLCanvasElement, options: { onTick?: () => void }) -> { setSlices(items: MediaItem[]): void, spinToIndex(targetIndex: number): Promise<void>, isSpinning(): boolean }`

- [ ] **Step 1: Implement `public/audio.js`**

Use `AudioContext` (lazy-initialized on first user gesture) to synthesize a crisp mechanical peg tick (`playTick`) and a warm chord arpeggio chime (`playWin`), with `localStorage` persistence for mute state.

- [ ] **Step 2: Implement `public/wheel.js`**

Render slices on a HiDPI-scaled `<canvas>` with alternating cinema-dark/jewel-tone colors, readable truncated titles along each wedge, outer rim pegs, and center hub. `spinToIndex(targetIndex)` animates `requestAnimationFrame` with cubic/quintic ease-out over ~4.5 seconds, rotating 6–8 full turns plus the exact offset so `targetIndex` lands squarely under the top pointer (`-Math.PI / 2`), firing `onTick` whenever a slice boundary crosses the pointer.

- [ ] **Step 3: Commit**

Commit: `git add public/audio.js public/wheel.js && git commit -m "feat: add physics wheel renderer and Web Audio sound engine"`

---

### Task 6: Frontend Application Logic, Live 24h Timers & End-to-End Verification (`public/app.js`)

**Files:**
- Create: `public/app.js`
- Modify: `tests/server.test.js` (add static `/` serving assertion if not already covered)

**Interfaces:**
- Consumes: `createWheel` (`public/wheel.js`), `createSoundEngine` (`public/audio.js`), REST endpoints (`/api/catalog`, `/api/state`, `/api/spin`, `/api/restore`, `/api/archive-now`)

- [ ] **Step 1: Implement `public/app.js`**

- On load, fetch `/api/catalog` and `/api/state` in parallel.
- Compute eligible pool = catalog items matching active filters (`type`, `tier`, `subcategory`, `search`) minus items in `activeQueue` or `archived`.
- Sample up to 24 random slices from the eligible pool onto the wheel (using `crypto.getRandomValues`), updating whenever filters change or **Reshuffle** is clicked.
- On **SPIN**: lock UI, `POST /api/spin` with active filters, ensure `selected` is in the displayed wheel slices (replacing one slice if needed before spinning), call `wheel.spinToIndex(...)`, play win chime + launch confetti, open Winner Reveal Modal with Title, Year, Language, Category, Tier, Synopsis, and live 24h countdown, and refresh the **24h Active Queue**.
- Run a `1000ms` interval updating all `HH:MM:SS` countdowns in real time; when any timer reaches `00:00:00`, call `GET /api/state` to reconcile and move it to **Archived / Removed**.
- Wire **Restore** and **Remove Now** buttons to `/api/restore` and `/api/archive-now`.

- [ ] **Step 2: Run full test suite and start-up smoke check**

Run: `npm test`
Expected: All tests PASS.
Verify server starts cleanly and serves `http://127.0.0.1:3000/`.

- [ ] **Step 3: Commit**

Commit: `git add public/app.js tests/server.test.js && git commit -m "feat: wire frontend app, live 24h timers, confetti, and queue controls"`

---

## Self-Review Checklist
- Spec coverage: All 500 entries read-only from `underrated_recommendations.txt` (Task 1), disk persistence in `state.json` (Task 2), Node server + uniform random spin + API (Task 3), cinema-dark UI + Winner Modal + Queue/Archive tabs (Task 4), physics wheel + Web Audio ticks/chime (Task 5), live 24h `HH:MM:SS` countdowns + confetti + 24-slice sampling (Task 6).
- Type consistency: `MediaItem`, `activeQueue`, `archived`, `filters`, and endpoint paths match across Tasks 1–6.
- Review Focus: All 5 edge cases have explicit tests or UI/API guards.
