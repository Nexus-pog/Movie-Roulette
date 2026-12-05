# Wave 2 Implementation Plan

> Strict RED -> GREEN -> Commit TDD per task.

### Task 1: Shared Gemini Client (`src/geminiClient.js`) & AI Mood Service (`src/geminiMood.js`)
- Extract shared Interactions API request/fallback & text sanitization from `src/geminiAutofill.js` into `src/geminiClient.js` without altering `geminiAutofill` behavior.
- Create `src/geminiMood.js` (`createGeminiMoodService`) selecting validated candidate IDs (`4..24`) for a mood prompt.
- Verify all `tests/geminiAutofill.test.js` tests + new `tests/geminiMood.test.js` tests pass.

### Task 2: TMDB Rich Media (`src/watchProviders.js`) & Server Routes (`src/server.js`)
- Add TMDB details + videos lookup (`posterUrl`, `runtimeMinutes`, `trailerUrl`) to `createWatchProviderService`.
- Update `STATIC_CSP` (`img-src 'self' data: https://image.tmdb.org;`) and add `POST /api/mood-wheel` in `src/server.js`.
- Verify via RED -> GREEN tests in `tests/watchProviders.test.js` and `tests/server.test.js`.

### Task 3: Wave 2 UI Markup & Styles (`public/index.html`, `public/styles.css`)
- Add `#mode-knockout-btn`, `#mood-builder-btn`, `#knockout-hud`, `#mood-banner`, `#winner-media-card` (`#winner-poster-img`, `#winner-runtime-pill`, `#winner-trailer-link`), `#watch-modal-media-row`, `#note-media-row`, and `#mood-modal`.
- Style poster framing, knockout contender chips, and mood builder modal matching Apple Studio design.

### Task 4: Wave 2 Frontend Logic & Guard Tests (`public/app.js`, `tests/appFrontendGuards.test.js`)
- Render TMDB poster/runtime/trailer safely when present; auto-hide on load failure.
- Implement `Knockout 5` elimination loop -> Champion crown & selection persistence.
- Implement `Mood Wheel` modal workflow -> custom wheel slices + crypto spin selection.
- Verify via RED -> GREEN tests in `tests/appFrontendGuards.test.js` and full `npm test`.
