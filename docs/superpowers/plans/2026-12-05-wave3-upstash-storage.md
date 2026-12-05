# Wave 3 Implementation Plan

> Strict RED -> GREEN -> Commit TDD per task.

### Task 1: Reusable Payload Parsers & Storage Adapter (`src/state.js`, `src/recommendations.js`, `src/storage.js`, `tests/storage.test.js`)
- Write failing tests in `tests/storage.test.js` covering FS adapter parity (`state`, `recommendations`, `sessions`, atomic `createSessionRecordIfAbsent`, `loadOrCreateAuthSecret`) and mocked-`fetch` Upstash Redis REST adapter (`GET`, `SET`, `SET NX` race handling, corruption fallback, network/HTTP error propagation).
- Export `parseStateObject` in `src/state.js` and `parseRecommendationsObject` in `src/recommendations.js`.
- Implement `src/storage.js` (`createStorageAdapter`) and confirm `npm test` passes.

### Task 2: Wire Async Storage into Sessions & Server (`src/sessions.js`, `src/server.js`, `tests/server.test.js`, `.env.example`, `README.md`)
- Write failing HTTP server integration tests in `tests/server.test.js` running a full `createAppServer` against a mocked Upstash REST endpoint (persisting `/api/spin`, `/api/recommendations`, `/api/recommendations/vote`, `/api/sessions/register` + `/api/sessions/login` across separate server instances sharing Redis!) and `storageBackend` on `/api/health`.
- Wire `storage` into `src/sessions.js` and `src/server.js`, document Wave 1–3 env vars in `.env.example` & `README.md`, verify `npm test` passes, and commit.
