# Wave 1 Implementation Plan: UX Polish, Shortcuts, Era/Language Filters, +1 Votes & Friend Invite Link

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Wave 1 improvements across `src/` and `public/`: Unicode & synopsis polish, keyboard shortcuts (`Space`, `/`, `R`, `M`), Decade & Language quick filters, `+1 Vote` on duplicate recommendations, `?suggest=1` friend invite mode, and optional `ADMIN_PIN` moderation with failure-only throttling.

**Architecture:** Extend `src/recommendations.js` with `votes`/`voters` tracking and `voteRecommendation`, extend `src/geminiAutofill.js` with clean newline/year handling, add Decade/Language filtering, `POST /api/recommendations/vote`, `POST /api/recommendations/verify-pin`, and failure-only `ADMIN_PIN` guards in `src/server.js`, and wire all controls/shortcuts cleanly into `public/index.html`, `public/styles.css`, and `public/app.js`.

**Tech Stack:** Node.js `>=20` ESM (`node:http`, `node:crypto`, `node --test`), vanilla HTML/CSS/JS.

**Spec:** `docs/superpowers/specs/2026-12-05-wave1-ux-filters-votes-design.md`

---

### Task 1: Recommendations Voting, Unicode Keys & Gemini Polish (`src/recommendations.js`, `src/geminiAutofill.js`)

**Files:**
- Modify: `src/recommendations.js`
- Modify: `src/geminiAutofill.js`
- Modify: `.env.example`
- Test: `tests/recommendations.test.js`, `tests/geminiAutofill.test.js`

- [ ] **Step 1: Write failing tests** for Unicode `normalizeTitleKey`, newline-to-space in `validateRecommendationInput`, `voteRecommendation` on pending/active with `voters` cap (`20`) & vote carry-over in `applyBatchSync`, and empty `year` preservation in `geminiAutofill`.
- [ ] **Step 2: Run tests to verify failure:** `node --test tests/recommendations.test.js tests/geminiAutofill.test.js`
- [ ] **Step 3: Implement updates** in `src/recommendations.js`, `src/geminiAutofill.js`, and `.env.example`.
- [ ] **Step 4: Run tests to verify pass:** `node --test tests/recommendations.test.js tests/geminiAutofill.test.js`
- [ ] **Step 5: Commit Task 1.**

### Task 2: Decade/Language Filters, Vote Endpoint & Failure-Only `ADMIN_PIN` Auth (`src/server.js`)

**Files:**
- Modify: `src/server.js`
- Test: `tests/server.test.js`

- [ ] **Step 1: Write failing HTTP & filter tests** in `tests/server.test.js` covering Decade/Language filtering (`400` on invalid filter), `POST /api/recommendations/vote`, failure-only `ADMIN_PIN` protection on `/sync`, `/remove`, and `/verify-pin` (`403` + `429` after 10 failures without throttling valid PINs, while `/vote` & `POST /api/recommendations` stay open), control-char-only autofill rejection (`400`), `RECOMMENDATION_AUTOFILL_RATE_LIMIT` wiring, and stateful empty `recommended` spin message.
- [ ] **Step 2: Run tests to verify failure:** `node --test tests/server.test.js`
- [ ] **Step 3: Implement updates** in `src/server.js` (`filterCatalog`, `pickRandomEligibleTitle`, `createAdminPinLimiter`, `isAdminAuthorized`, routes `/vote` and `/verify-pin`, `createRuntimeHandler()` env wiring).
- [ ] **Step 4: Run full backend tests:** `npm test`
- [ ] **Step 5: Commit Task 2.**

### Task 3: Filter Chips, Invite Banner, Moderator Bar & CSS Polish (`public/index.html`, `public/styles.css`)

**Files:**
- Modify: `public/index.html`
- Modify: `public/styles.css`

- [ ] **Step 1: Update `public/index.html`** with `#filter-decade`, `#filter-language`, `.broadsheet-colophon` shortcut legend, `#rec-invite-banner`, `#rec-copy-invite-btn`, `#rec-admin-bar` (`#rec-admin-status`, `#rec-admin-pin-input`, `#rec-admin-unlock-btn`, `#rec-admin-lock-btn`), and `#rec-vote-dup-btn`.
- [ ] **Step 2: Update `public/styles.css`** (`textarea` in `font: inherit`, `.filter-quick-row` / Era & Language segmented pills, mobile `.filter-strip` right-edge fade mask, vote badges, invite banner, and admin bar styling in light/dark themes).
- [ ] **Step 3: Verify DOM IDs** with node hook check.
- [ ] **Step 4: Commit Task 3.**

### Task 4: Frontend Logic, Shortcuts, +1 Votes, `?suggest=1` & Admin PIN (`public/app.js`, `tests/appFrontendGuards.test.js`)

**Files:**
- Modify: `public/app.js`
- Modify: `tests/appFrontendGuards.test.js`

- [ ] **Step 1: Write failing frontend guard tests** in `tests/appFrontendGuards.test.js` covering keyboard shortcuts (`Space`, `/`, `R`, `M`, suppressed inside inputs/modals), Decade/Language filters + reset, `+1 Vote` on duplicate banner, and `?suggest=1` auto-open & moderation hiding while remaining closable.
- [ ] **Step 2: Run tests to verify failure:** `node --test tests/appFrontendGuards.test.js`
- [ ] **Step 3: Implement updates** in `public/app.js` and verify `node --check public/app.js`.
- [ ] **Step 4: Run full suite & live browser smoke check:** `npm test` + browser verification.
- [ ] **Step 5: Commit Task 4.**
