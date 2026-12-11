import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildContentSecurityPolicy,
  createAppServer,
  loadLocalEnvFile,
  resolveRuntimeDataDir,
} from '../src/server.js';
import { createStorageAdapter } from '../src/storage.js';

function rawGetStatus(baseUrl, rawPath) {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: rawPath, method: 'GET' },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function registerSessionCookie(base, sessionId = 'test-session-1', password = 'strong-password-1') {
  const reg = await fetch(`${base}/api/sessions/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, password }),
  });
  assert.equal(reg.status, 201);
  return reg.headers.get('set-cookie').split(';')[0];
}

async function startTestSupabaseAuth(baseOrEnvTarget) {
  const mock = createMockSupabaseHttpServer();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${mock.server.address().port}`;
  return {
    ...mock,
    url,
    async close() {
      mock.server.closeAllConnections?.();
      await new Promise((resolve) => mock.server.close(resolve));
    },
    async signInUser(targetBase, email = 'rec-tester@example.com', password = 'strong-password-1') {
      const user = mock.seedUser({ email, password });
      const res = await fetch(`${targetBase}/api/supabase-auth/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accessToken: user.accessToken,
          refreshToken: user.refreshToken,
          expiresIn: 3600,
        }),
      });
      assert.equal(res.status, 200);
      return extractCookiePair(res.headers.getSetCookie(), 'cr_sb_auth');
    },
  };
}

describe('HTTP API', () => {
  let server;
  afterEach(
    () =>
      new Promise((resolve) => {
        if (!server) return resolve();
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  );

  async function startTestServer(extraOptions = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-api-'));
    const statePath = path.join(tmpDir, 'state.json');
    const sessionsDir = path.join(tmpDir, 'sessions');
    const publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Test</title>', 'utf8');

    server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath,
      sessionsDir,
      publicDir,
      ...extraOptions,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return { base: `http://127.0.0.1:${port}`, statePath, sessionsDir, tmpDir };
  }

  it('serves catalog, static index, and initial empty state', async () => {
    const { base } = await startTestServer();
    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers.get('content-type'), /text\/html/);

    const catRes = await fetch(`${base}/api/catalog`);
    assert.equal(catRes.status, 200);
    const cat = await catRes.json();
    assert.equal(cat.items.length, 750);

    const stateRes = await fetch(`${base}/api/state`);
    assert.equal(stateRes.status, 200);
    const st = await stateRes.json();
    assert.deepEqual(st.activeQueue, []);
    assert.deepEqual(st.archived, []);
    assert.equal(typeof st.serverNow, 'number');
  });

  it('spins uniformly from filtered pool, tracks 24h queue, and supports archive/restore', async () => {
    const { base } = await startTestServer();
    const sessCookie = await registerSessionCookie(base, 'spin-archive-1');
    const spinRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ filters: { type: 'anime_movie', tier: 'essential' } }),
    });
    assert.equal(spinRes.status, 200);
    const spinData = await spinRes.json();
    assert.equal(spinData.selected.type, 'anime_movie');
    assert.equal(spinData.selected.tier, 'essential');
    assert.equal(spinData.state.activeQueue.length, 1);
    assert.equal(spinData.state.activeQueue[0].id, spinData.selected.id);

    const archRes = await fetch(`${base}/api/archive-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ id: spinData.selected.id }),
    });
    assert.equal(archRes.status, 200);
    const archData = await archRes.json();
    assert.equal(archData.activeQueue.length, 0);
    assert.equal(archData.archived.length, 1);

    const restRes = await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ id: spinData.selected.id }),
    });
    assert.equal(restRes.status, 200);
    const restData = await restRes.json();
    assert.equal(restData.archived.length, 0);
  });

  it('supports multi-pool filtering via types and tiers arrays', async () => {
    const { base } = await startTestServer();
    const spinRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stateless: true,
        filters: { types: ['anime_movie', 'other'], tiers: ['underrated'] },
      }),
    });
    assert.equal(spinRes.status, 200);
    const { selected } = await spinRes.json();
    assert.ok(['anime_movie', 'other'].includes(selected.type));
    assert.equal(selected.tier, 'underrated');

    const emptyTypesRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stateless: true, filters: { types: [], tiers: ['underrated', 'essential'] } }),
    });
    assert.equal(emptyTypesRes.status, 400);
  });

  it('returns 400 when eligible pool is empty, body is null/invalid, or filters invalid', async () => {
    const { base } = await startTestServer();
    const sessCookie = await registerSessionCookie(base, 'validation-sess-1');
    const emptyRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ filters: { search: 'zzz_nonexistent_title_999' } }),
    });
    assert.equal(emptyRes.status, 400);

    const badJsonRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: '{invalid',
    });
    assert.equal(badJsonRes.status, 400);

    const nullBodyRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: 'null',
    });
    assert.equal(nullBodyRes.status, 400);

    const badFiltersRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ filters: 'not-an-object' }),
    });
    assert.equal(badFiltersRes.status, 400);

    const badRestoreRes = await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ id: '999' }),
    });
    assert.equal(badRestoreRes.status, 400);
  });

  it('excludes spun item until restored and reconciles expired 24h entries via HTTP', async () => {
    const { base, sessionsDir } = await startTestServer();
    const sessCookie = await registerSessionCookie(base, 'reconcile-sess-1');
    // Single-title filter
    const spin1 = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spin1.status, 200);
    const { selected } = await spin1.json();

    const spin2 = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spin2.status, 400);

    await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ id: selected.id }),
    });

    const spin3 = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spin3.status, 200);

    // Pre-seed expired entry directly on the session file and verify GET /api/state reconciles it
    const past = Date.now() - 1000;
    const sessionFile = fs
      .readdirSync(sessionsDir)
      .find((name) => name.endsWith('.json') && !name.startsWith('.'));
    assert.ok(sessionFile);
    const sessionFullPath = path.join(sessionsDir, sessionFile);
    const savedSession = JSON.parse(fs.readFileSync(sessionFullPath, 'utf8'));
    savedSession.activeQueue = [{ id: '002', selectedAt: past - 86400000, expiresAt: past }];
    savedSession.archived = [];
    fs.writeFileSync(sessionFullPath, JSON.stringify(savedSession), 'utf8');

    const stateRes = await fetch(`${base}/api/state`, { headers: { Cookie: sessCookie } });
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.equal(state.activeQueue.length, 0);
    assert.equal(state.archived.length, 1);
    assert.equal(state.archived[0].id, '002');
  });

  it('blocks raw path traversal, malformed percent-encoding, and null bytes', async () => {
    const { base } = await startTestServer();
    assert.equal(await rawGetStatus(base, '/../underrated_recommendations.txt'), 404);
    assert.equal(await rawGetStatus(base, '/%2e%2e/underrated_recommendations.txt'), 404);
    assert.equal(await rawGetStatus(base, '/%5c..%5cunderrated_recommendations.txt'), 404);
    assert.equal(await rawGetStatus(base, '/%E0%A4%A'), 400);
    assert.equal(await rawGetStatus(base, '/%00'), 404);
  });

  it('serves all real frontend assets cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-real-'));
    server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(tmpDir, 'state.json'),
      publicDir: path.resolve('public'),
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    for (const [route, expectedMime] of [
      ['/', 'text/html'],
      ['/styles.css', 'text/css'],
      ['/app.js', 'application/javascript'],
      ['/animations.js', 'application/javascript'],
      ['/wheel.js', 'application/javascript'],
      ['/audio.js', 'application/javascript'],
    ]) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}`);
      assert.match(res.headers.get('content-type'), new RegExp(expectedMime));
    }
  });

  it('supports stateless session spins with excludeIds without mutating server state', async () => {
    const { base } = await startTestServer();
    const spinRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stateless: true,
        excludeIds: ['002'],
        filters: { search: 'Beyond the Infinite Two Minutes' },
      }),
    });
    assert.equal(spinRes.status, 200);
    const spinData = await spinRes.json();
    assert.equal(spinData.stateless, true);
    assert.equal(spinData.selected.id, '001');

    // Global state.json must remain untouched
    const stateRes = await fetch(`${base}/api/state`);
    const stateData = await stateRes.json();
    assert.equal(stateData.activeQueue.length, 0);
    assert.equal(stateData.archived.length, 0);

    // Exhausted stateless pool returns 400
    const emptyRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stateless: true,
        excludeIds: ['001'],
        filters: { search: 'Beyond the Infinite Two Minutes' },
      }),
    });
    assert.equal(emptyRes.status, 400);

    // Invalid excludeIds or stateless flag returns 400
    const badRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stateless: 'yes', excludeIds: [123] }),
    });
    assert.equal(badRes.status, 400);
  });

  it('requires auth on private session routes, hides directory listings, and enforces JSON CSRF guard', async () => {
    const { base } = await startTestServer();

    const listRes = await fetch(`${base}/api/sessions`);
    assert.equal(listRes.status, 404);

    const meRes = await fetch(`${base}/api/sessions/me`);
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.authenticated, false);
    assert.equal(meData.session, null);
    assert.equal(typeof meData.serverNow, 'number');

    for (const route of ['spin', 'select', 'archive-now', 'restore', 'rate']) {
      const res = await fetch(`${base}/api/sessions/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: '001' }),
      });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated POST /api/sessions/${route}`);
    }

    const csrfRes = await fetch(`${base}/api/sessions/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'sessionId=alpha&password=password123',
    });
    assert.equal(csrfRes.status, 415);

    const csrfSpinRes = await fetch(`${base}/api/sessions/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    });
    assert.equal(csrfSpinRes.status, 415);
  });

  it('registers private sessions with HttpOnly cookies and enforces anti-enumeration login parity', async () => {
    const { base } = await startTestServer({
      loginRateLimit: { maxAttempts: 3, windowMs: 60_000 },
    });

    const regRes = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'Session-Alpha', password: 'correct-horse-battery' }),
    });
    assert.equal(regRes.status, 201);
    const setCookie = regRes.headers.get('set-cookie');
    assert.ok(setCookie, 'Expected Set-Cookie header on register');
    assert.match(setCookie, /^cr_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);

    const regBody = await regRes.json();
    assert.equal(regBody.authenticated, true);
    assert.equal(regBody.session.id, 'session-alpha');
    assert.equal(regBody.session.passwordHash, undefined);
    assert.equal(regBody.session.passwordSalt, undefined);
    assert.equal(regBody.session.tokenVersion, undefined);
    assert.equal(typeof regBody.serverNow, 'number');

    const cookiePair = setCookie.split(';')[0];
    const meAuthRes = await fetch(`${base}/api/sessions/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meAuthRes.status, 200);
    const meAuth = await meAuthRes.json();
    assert.equal(meAuth.authenticated, true);
    assert.equal(meAuth.session.id, 'session-alpha');
    assert.equal(meAuth.session.passwordHash, undefined);

    const missingUserRes = await fetch(`${base}/api/sessions/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'unknown-session', password: 'wrong-password-123' }),
    });
    assert.equal(missingUserRes.status, 401);
    const missingUserBody = await missingUserRes.json();

    const badPassRes = await fetch(`${base}/api/sessions/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-alpha', password: 'wrong-password-123' }),
    });
    assert.equal(badPassRes.status, 401);
    const badPassBody = await badPassRes.json();
    assert.deepEqual(missingUserBody, badPassBody);

    // 2nd & 3rd failures against session-alpha hit threshold (maxAttempts=3); 4th returns 429
    await fetch(`${base}/api/sessions/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-alpha', password: 'wrong-password-123' }),
    });
    await fetch(`${base}/api/sessions/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-alpha', password: 'wrong-password-123' }),
    });
    const throttledRes = await fetch(`${base}/api/sessions/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-alpha', password: 'correct-horse-battery' }),
    });
    assert.equal(throttledRes.status, 429);
  });

  it('isolates state across private sessions, supports select/spin/archive/rate/restore, and clears cookie on logout', async () => {
    const { base } = await startTestServer();

    const regAlpha = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-alpha', password: 'alpha-password-123' }),
    });
    assert.equal(regAlpha.status, 201);
    const cookieAlpha = regAlpha.headers.get('set-cookie').split(';')[0];

    const regBeta = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-beta', password: 'beta-password-123' }),
    });
    assert.equal(regBeta.status, 201);
    const cookieBeta = regBeta.headers.get('set-cookie').split(';')[0];

    // Alpha spins the single matching title
    const spinAlpha = await fetch(`${base}/api/sessions/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spinAlpha.status, 200);
    const spinAlphaData = await spinAlpha.json();
    assert.equal(spinAlphaData.selected.id, '001');
    assert.equal(spinAlphaData.session.activeQueue.length, 1);

    // Alpha cannot spin that same title again while active
    const emptyAlphaSpin = await fetch(`${base}/api/sessions/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(emptyAlphaSpin.status, 400);

    // Beta is completely isolated and can still spin '001'
    const spinBeta = await fetch(`${base}/api/sessions/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieBeta },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spinBeta.status, 200);
    const spinBetaData = await spinBeta.json();
    assert.equal(spinBetaData.selected.id, '001');

    // Alpha selects '002', archives '001' with initial rating + note, then updates and clears rating
    const selectAlpha = await fetch(`${base}/api/sessions/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ id: '002' }),
    });
    assert.equal(selectAlpha.status, 200);
    const selectAlphaData = await selectAlpha.json();
    assert.equal(selectAlphaData.session.activeQueue.length, 2);

    const archAlpha = await fetch(`${base}/api/sessions/archive-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ id: '001', rating: 5, note: 'Masterpiece' }),
    });
    assert.equal(archAlpha.status, 200);
    const archAlphaData = await archAlpha.json();
    assert.equal(archAlphaData.session.archived[0].rating, 5);
    assert.equal(archAlphaData.session.archived[0].ratingNote, 'Masterpiece');

    const rateUpdate = await fetch(`${base}/api/sessions/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ id: '001', rating: 3, note: 'Updated' }),
    });
    assert.equal(rateUpdate.status, 200);
    const rateUpdateData = await rateUpdate.json();
    assert.equal(rateUpdateData.session.archived[0].rating, 3);
    assert.equal(rateUpdateData.session.archived[0].ratingNote, 'Updated');

    // Invalid rating or unarchived id returns 400 without mutating state
    const badRating = await fetch(`${base}/api/sessions/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ id: '001', rating: 6 }),
    });
    assert.equal(badRating.status, 400);

    const unarchivedRate = await fetch(`${base}/api/sessions/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ id: '002', rating: 4 }),
    });
    assert.equal(unarchivedRate.status, 400);

    const clearRating = await fetch(`${base}/api/sessions/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ id: '001', rating: null, note: '' }),
    });
    assert.equal(clearRating.status, 200);
    const clearRatingData = await clearRating.json();
    assert.equal(clearRatingData.session.archived[0].rating, undefined);
    assert.equal(clearRatingData.session.archived[0].ratingNote, undefined);

    // Beta still has only '001' in activeQueue and empty archived
    const meBeta = await fetch(`${base}/api/sessions/me`, {
      headers: { Cookie: cookieBeta },
    });
    const meBetaData = await meBeta.json();
    assert.equal(meBetaData.session.activeQueue.length, 1);
    assert.equal(meBetaData.session.archived.length, 0);

    // Restore '001' in Alpha
    const restoreAlpha = await fetch(`${base}/api/sessions/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: JSON.stringify({ id: '001' }),
    });
    assert.equal(restoreAlpha.status, 200);
    const restoreAlphaData = await restoreAlpha.json();
    assert.equal(restoreAlphaData.session.archived.length, 0);

    // Logout clears cookie
    const logoutRes = await fetch(`${base}/api/sessions/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieAlpha },
      body: '{}',
    });
    assert.equal(logoutRes.status, 200);
    const logoutBody = await logoutRes.json();
    assert.equal(logoutBody.authenticated, false);
    assert.equal(logoutBody.session, null);
    const logoutSetCookie = logoutRes.headers.get('set-cookie');
    assert.match(logoutSetCookie, /^cr_session=;/);
    assert.match(logoutSetCookie, /Max-Age=0/);

    const clearedPair = logoutSetCookie.split(';')[0];
    const meAfterLogout = await fetch(`${base}/api/sessions/me`, {
      headers: { Cookie: clearedPair },
    });
    const meAfterLogoutData = await meAfterLogout.json();
    assert.equal(meAfterLogoutData.authenticated, false);
    assert.equal(meAfterLogoutData.session, null);
  });

  it('serves region-aware where-to-watch results and validates id and region params', async () => {
    const calls = [];
    const mockService = {
      async resolveWhereToWatch(item, region) {
        calls.push({ id: item.id, region });
        return {
          id: item.id,
          region,
          mode: 'tmdb_plus_links',
          tmdb: {
            justWatchUrl: `https://www.themoviedb.org/movie/1/watch?locale=${region}`,
            attribution: 'Streaming data by TMDB & JustWatch',
            flatrate: [{ id: 8, name: 'Netflix' }],
            free: [],
            ads: [],
            rent: [],
            buy: [],
          },
          links: [
            {
              label: 'JustWatch',
              kind: 'aggregator',
              url: `https://www.justwatch.com/${region.toLowerCase()}/search?q=test`,
            },
          ],
        };
      },
    };

    const { base } = await startTestServer({
      defaultWatchRegion: 'GB',
      watchProviderService: mockService,
    });

    const inRes = await fetch(`${base}/api/where-to-watch?id=001&region=in`);
    assert.equal(inRes.status, 200);
    const inData = await inRes.json();
    assert.equal(inData.id, '001');
    assert.equal(inData.region, 'IN');
    assert.equal(inData.mode, 'tmdb_plus_links');
    assert.equal(inData.tmdb.flatrate[0].name, 'Netflix');

    const defaultRes = await fetch(`${base}/api/where-to-watch?id=001`);
    assert.equal(defaultRes.status, 200);
    const defaultData = await defaultRes.json();
    assert.equal(defaultData.region, 'GB');
    assert.deepEqual(calls, [
      { id: '001', region: 'IN' },
      { id: '001', region: 'GB' },
    ]);

    const missingIdRes = await fetch(`${base}/api/where-to-watch?region=US`);
    assert.equal(missingIdRes.status, 400);

    const unknownIdRes = await fetch(`${base}/api/where-to-watch?id=9999&region=US`);
    assert.equal(unknownIdRes.status, 400);

    const badRegionRes = await fetch(`${base}/api/where-to-watch?id=001&region=USA`);
    assert.equal(badRegionRes.status, 400);
  });

  it('serves health check probes at /healthz and /api/health', async () => {
    const { base } = await startTestServer();
    const hzRes = await fetch(`${base}/healthz`);
    assert.equal(hzRes.status, 200);
    const hzData = await hzRes.json();
    assert.equal(hzData.ok, true);
    assert.equal('catalogCount' in hzData, false);
    assert.equal(typeof hzData.serverNow, 'number');

    const apiRes = await fetch(`${base}/api/health`);
    assert.equal(apiRes.status, 200);
    const apiData = await apiRes.json();
    assert.equal(apiData.ok, true);
    assert.equal(apiData.catalogCount, 750);
    assert.equal(typeof apiData.serverNow, 'number');
  });

  it('supports Vercel serverless api/index.js with VERCEL=1 and pre-parsed req.body', async () => {
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      const { default: vercelHandler } = await import('../api/index.js');
      const invoke = (req) =>
        new Promise((resolve) => {
          let status = 200;
          let headers = {};
          const res = {
            headersSent: false,
            writeHead(code, hdrs = {}) {
              status = code;
              headers = hdrs;
              res.headersSent = true;
            },
            end(body = '') {
              resolve({ status, headers, body: String(body) });
            },
          };
          vercelHandler(req, res);
        });

      const healthRes = await invoke({ method: 'GET', url: '/healthz', headers: {} });
      assert.equal(healthRes.status, 200);
      assert.equal(JSON.parse(healthRes.body).ok, true);

      const spinRes = await invoke({
        method: 'POST',
        url: '/api/spin',
        headers: { 'content-type': 'application/json' },
        readableEnded: true,
        body: { stateless: true, filters: { type: 'movie' } },
      });
      assert.equal(spinRes.status, 200);
      const spinData = JSON.parse(spinRes.body);
      assert.equal(spinData.stateless, true);
      assert.equal(spinData.selected.type, 'movie');
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });

  it('enforces security headers, legacy POST CSRF guards, and server-side logout token revocation', async () => {
    const { base } = await startTestServer();

    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(indexRes.headers.get('referrer-policy'), 'no-referrer');
    assert.match(indexRes.headers.get('content-security-policy'), /default-src 'self'/);

    const legacyCsrfRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'stateless=true',
    });
    assert.equal(legacyCsrfRes.status, 415);

    const regRes = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'revoke-check', password: 'strong-password-1' }),
    });
    assert.equal(regRes.status, 201);
    const cookie = regRes.headers.get('set-cookie').split(';')[0];

    const logoutRes = await fetch(`${base}/api/sessions/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: '{}',
    });
    assert.equal(logoutRes.status, 200);

    // Replaying the old cookie after logout must fail because tokenVersion was incremented
    const replayMeRes = await fetch(`${base}/api/sessions/me`, {
      headers: { Cookie: cookie },
    });
    assert.equal((await replayMeRes.json()).authenticated, false);

    const replaySpinRes = await fetch(`${base}/api/sessions/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: '{}',
    });
    assert.equal(replaySpinRes.status, 401);
  });
});

describe('Friend Recommendations HTTP API', () => {
  let server;
  let sbAuth;
  afterEach(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
    if (sbAuth) {
      await sbAuth.close();
      sbAuth = null;
    }
  });

  async function startRecServer(extraOptions = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-rec-api-'));
    const statePath = path.join(tmpDir, 'state.json');
    const recommendationsPath = path.join(tmpDir, 'recommendations.json');
    const publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Test</title>', 'utf8');

    sbAuth = await startTestSupabaseAuth();
    const localStorage = createStorageAdapter({
      statePath,
      recommendationsPath,
      sessionsDir: path.join(tmpDir, 'sessions'),
    });

    server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath,
      recommendationsPath,
      publicDir,
      adminPin: 'rec-admin-pin-1',
      supabaseUrl: sbAuth.url,
      supabaseSecretKey: sbAuth.secretKey,
      supabasePublishableKey: sbAuth.publishableKey,
      storage: localStorage,
      ...extraOptions,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const sbCookie = await sbAuth.signInUser(base, 'alice@example.com', 'strong-password-1');
    return { base, recommendationsPath, tmpDir, sbCookie, sbAuth };
  }

  it('supports autofill with rate limiting, duplicate checking, batch sync, and Recommended wheel spins', async () => {
    const mockGemini = {
      isConfigured: () => true,
      autofillTitle: async ({ title }) => ({
        available: true,
        found: true,
        failed: false,
        reason: null,
        draft: {
          title,
          year: title === 'Cure' ? '1997' : '2026',
          language: title === 'Cure' ? 'Japanese' : 'English',
          type: 'movie',
          tier: 'underrated',
          subcategory: 'Mystery',
          synopsis: `Verified synopsis for ${title}.`,
        },
      }),
    };

    const { base, recommendationsPath, sbCookie } = await startRecServer({
      geminiAutofillService: mockGemini,
      autofillRateLimit: { maxAttempts: 2, windowMs: 60_000 },
    });

    const initialRecRes = await fetch(`${base}/api/recommendations`, {
      headers: { Cookie: sbCookie },
    });
    assert.equal(initialRecRes.status, 200);
    const initialRec = await initialRecRes.json();
    assert.equal(initialRec.pending.length, 0);
    assert.equal(initialRec.active.length, 0);
    assert.equal(initialRec.quota, 5);
    assert.equal(initialRec.geminiConfigured, true);

    // Spinning recommended mode while locked/empty fails cleanly with 400
    const emptyRecSpin = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stateless: true, filters: { mode: 'recommended' } }),
    });
    assert.equal(emptyRecSpin.status, 400);

    // Autofill returns draft + catalog duplicate detection and honors rate limit
    const af1 = await fetch(`${base}/api/recommendations/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({ title: 'Cure' }),
    });
    assert.equal(af1.status, 200);
    const af1Data = await af1.json();
    assert.equal(af1Data.duplicateStatus.kind, 'catalog');
    assert.equal(af1Data.duplicateStatus.match.id, '022');

    const af2 = await fetch(`${base}/api/recommendations/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({ title: 'Skyfall Midnight Test' }),
    });
    assert.equal(af2.status, 200);
    assert.equal((await af2.json()).duplicateStatus.kind, 'none');

    const af3 = await fetch(`${base}/api/recommendations/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({ title: 'Another' }),
    });
    assert.equal(af3.status, 429);

    // Accept #022 Cure + brand-new film into Pending
    const post1 = await fetch(`${base}/api/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({
        title: 'Cure',
        year: '1997',
        language: 'Japanese',
        type: 'movie',
        tier: 'underrated',
        subcategory: 'Mystery',
        synopsis: 'Hypnotic detective thriller.',
        recommendedBy: 'Maya',
        autofillSource: 'gemini',
      }),
    });
    assert.equal(post1.status, 201);
    const p1Data = await post1.json();
    assert.equal(p1Data.duplicateOfCatalog, true);
    assert.equal(p1Data.autoSynced, false);

    // Duplicate in Pending returns 409
    const dupRes = await fetch(`${base}/api/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({ title: 'Cure', year: '1997', synopsis: 'Duplicate' }),
    });
    assert.equal(dupRes.status, 409);

    const post2 = await fetch(`${base}/api/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({
        title: 'Skyfall Midnight Test',
        year: '2026',
        synopsis: 'Original friend pick.',
        recommendedBy: 'Leo',
      }),
    });
    assert.equal(post2.status, 201);

    // Manual Sync Now processes both
    const syncRes = await fetch(`${base}/api/recommendations/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sbCookie,
        'x-admin-pin': 'rec-admin-pin-1',
      },
      body: '{}',
    });
    assert.equal(syncRes.status, 200);
    const syncData = await syncRes.json();
    assert.equal(syncData.syncedCount, 2);

    // Catalog reflects suppression of #022 and dual inclusion of rec-001
    const catData = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(catData.items.some((i) => i.id === '022'), false);
    assert.equal(catData.items.some((i) => i.id === 'rec-001'), true);
    assert.equal(catData.recommendedItems.length, 2);
    assert.equal(catData.recommendedItems.some((i) => i.id === '022'), true);
    assert.equal(catData.recommendedItems.some((i) => i.id === 'rec-001'), true);

    // Spin in recommended mode picks only from recommendedItems
    const recSpinRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stateless: true,
        filters: { mode: 'recommended' },
        excludeIds: ['022'],
      }),
    });
    assert.equal(recSpinRes.status, 200);
    assert.equal((await recSpinRes.json()).selected.id, 'rec-001');

    // Private session spin + archive + rate + where-to-watch work with rec-001
    const reg = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'friend-picks', password: 'strong-password-1' }),
    });
    const cookie = reg.headers.get('set-cookie').split(';')[0];

    const sessSpin = await fetch(`${base}/api/sessions/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ filters: { mode: 'recommended', search: 'Leo' } }),
    });
    assert.equal(sessSpin.status, 200);
    assert.equal((await sessSpin.json()).selected.id, 'rec-001');

    const wtwRes = await fetch(`${base}/api/where-to-watch?id=rec-001&region=US`);
    assert.equal(wtwRes.status, 200);
    assert.equal((await wtwRes.json()).id, 'rec-001');

    // Remove #022 restores it to normal catalog; removing rec-001 retires it cleanly
    const remCatRes = await fetch(`${base}/api/recommendations/remove`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sbCookie,
        'x-admin-pin': 'rec-admin-pin-1',
      },
      body: JSON.stringify({ id: '022' }),
    });
    assert.equal(remCatRes.status, 200);

    const remCustomRes = await fetch(`${base}/api/recommendations/remove`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sbCookie,
        'x-admin-pin': 'rec-admin-pin-1',
      },
      body: JSON.stringify({ id: 'rec-001' }),
    });
    assert.equal(remCustomRes.status, 200);

    const catAfterRem = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(catAfterRem.items.some((i) => i.id === '022'), true);
    assert.equal(catAfterRem.items.some((i) => i.id === 'rec-001'), false);
    assert.equal(catAfterRem.recommendedItems.length, 0);

    // Retired rec-001 still resolves for existing session archive/watch lookup
    const archRes = await fetch(`${base}/api/sessions/archive-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ id: 'rec-001', rating: 5, note: 'Great rec!' }),
    });
    assert.equal(archRes.status, 200);

    // Verify stale 24h pending batch reconciles automatically on catalog read
    const oldTs = Date.now() - (25 * 60 * 60 * 1000);
    const savedRaw = JSON.parse(fs.readFileSync(recommendationsPath, 'utf8'));
    savedRaw.pending = [
      {
        pendingId: 'pend-old',
        title: 'Delayed 24h Indie',
        year: '2025',
        language: 'English',
        type: 'movie',
        tier: 'underrated',
        subcategory: 'Drama',
        synopsis: 'Waited 24 hours.',
        recommendedBy: 'Sam',
        acceptedAt: oldTs,
        autofillSource: 'manual',
      },
    ];
    savedRaw.batchWindowStartedAt = oldTs;
    fs.writeFileSync(recommendationsPath, JSON.stringify(savedRaw), 'utf8');

    const catAfter24h = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(catAfter24h.recommendedItems.some((i) => i.title === 'Delayed 24h Indie'), true);
    assert.equal(catAfter24h.recommendationsMeta.pendingCount, 0);
  });

  it('reports accurate syncedCount on manual sync after 24h expiry and auto-syncs during POST /api/spin', async () => {
    const { base, recommendationsPath, sbCookie } = await startRecServer();
    const oldTs = Date.now() - (25 * 60 * 60 * 1000);
    const seedPending = (title) => ({
      version: 1,
      batchWindowStartedAt: oldTs,
      lastSyncedAt: null,
      nextCustomSeq: 1,
      pending: [
        {
          pendingId: 'pend-expired-1',
          title,
          year: '2026',
          language: 'English',
          type: 'movie',
          tier: 'underrated',
          subcategory: 'Drama',
          synopsis: 'Expired batch entry.',
          recommendedBy: 'Alex',
          acceptedAt: oldTs,
          autofillSource: 'manual',
        },
      ],
      active: [],
      suppressedCatalogIds: [],
      retired: [],
    });

    // Manual sync on already-expired 24h queue must report syncedCount === 1 (not 0)
    fs.writeFileSync(recommendationsPath, JSON.stringify(seedPending('Expired Sync Count Test')), 'utf8');
    const syncRes = await fetch(`${base}/api/recommendations/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sbCookie,
        'x-admin-pin': 'rec-admin-pin-1',
      },
      body: '{}',
    });
    assert.equal(syncRes.status, 200);
    const syncData = await syncRes.json();
    assert.equal(syncData.syncedCount, 1);
    assert.equal(syncData.state.active.length, 1);

    // Late 24h expiry triggered directly by POST /api/spin in recommended mode
    const freshSeed = {
      ...seedPending('Spin Triggered Sync Film'),
      active: [],
    };
    fs.writeFileSync(recommendationsPath, JSON.stringify(freshSeed), 'utf8');
    const spinRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stateless: true, filters: { mode: 'recommended' } }),
    });
    assert.equal(spinRes.status, 200);
    const spinData = await spinRes.json();
    assert.equal(spinData.selected.title, 'Spin Triggered Sync Film');
  });

  it('loads local .env key/value pairs without overwriting existing environment variables', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-env-'));
    const missingPath = path.join(tmpDir, 'missing.env');
    assert.equal(loadLocalEnvFile(missingPath, {}), false);

    const envPath = path.join(tmpDir, '.env');
    fs.writeFileSync(
      envPath,
      [
        '# Comment line',
        '',
        'GEMINI_API_KEY="my-secret-key"',
        "GEMINI_MODEL='gemini-4-hydrogen'",
        'export WATCH_REGION=IN',
        'EXISTING_KEY=from_file',
        'EMPTY_KEY=',
      ].join('\n'),
      'utf8',
    );

    const targetEnv = { EXISTING_KEY: 'from_shell' };
    assert.equal(loadLocalEnvFile(envPath, targetEnv), true);
    assert.equal(targetEnv.GEMINI_API_KEY, 'my-secret-key');
    assert.equal(targetEnv.GEMINI_MODEL, 'gemini-4-hydrogen');
    assert.equal(targetEnv.WATCH_REGION, 'IN');
    assert.equal(targetEnv.EXISTING_KEY, 'from_shell');
    assert.equal(targetEnv.EMPTY_KEY, '');
  });

  it('falls back to os.tmpdir() on serverless when DATA_DIR is "." and logs/handles runtime POST /api/recommendations', async () => {
    assert.equal(
      resolveRuntimeDataDir({ VERCEL: '1', DATA_DIR: '.' }),
      path.join(os.tmpdir(), 'cinema-roulette'),
    );
    assert.equal(
      resolveRuntimeDataDir({ DATA_DIR: '.' }),
      path.resolve('.'),
    );

    const prevVercel = process.env.VERCEL;
    const prevDataDir = process.env.DATA_DIR;
    const prevRecPath = process.env.RECOMMENDATIONS_PATH;
    const prevSbUrl = process.env.SUPABASE_URL;
    const prevSbSecret = process.env.SUPABASE_SECRET_KEY;
    const prevSbPub = process.env.SUPABASE_PUBLISHABLE_KEY;
    const tmpRec = path.join(os.tmpdir(), `stw-vercel-rec-${Date.now()}.json`);
    const localSb = await startTestSupabaseAuth();
    const seededUser = localSb.seedUser({ email: 'runtime-rec@example.com', password: 'strong-password-1' });
    process.env.VERCEL = '1';
    process.env.DATA_DIR = '.';
    process.env.RECOMMENDATIONS_PATH = tmpRec;
    process.env.SUPABASE_URL = localSb.url;
    process.env.SUPABASE_SECRET_KEY = localSb.secretKey;
    process.env.SUPABASE_PUBLISHABLE_KEY = localSb.publishableKey;
    try {
      const { createRuntimeHandler } = await import('../src/server.js');
      const handler = createRuntimeHandler();
      const invoke = (req) =>
        new Promise((resolve) => {
          let status = 200;
          let headers = {};
          const res = {
            headersSent: false,
            writeHead(code, hdrs = {}) {
              status = code;
              headers = hdrs;
              res.headersSent = true;
            },
            end(body = '') {
              resolve({ status, headers, body: String(body) });
            },
          };
          handler(req, res);
        });

      const completeRes = await invoke({
        method: 'POST',
        url: '/api/supabase-auth/complete',
        headers: { 'content-type': 'application/json' },
        readableEnded: true,
        body: {
          accessToken: seededUser.accessToken,
          refreshToken: seededUser.refreshToken,
          expiresIn: 3600,
        },
      });
      assert.equal(completeRes.status, 200);
      const sbCookie = extractCookiePair(completeRes.headers['Set-Cookie'], 'cr_sb_auth');

      const postRes = await invoke({
        method: 'POST',
        url: '/api/recommendations',
        headers: { 'content-type': 'application/json', cookie: sbCookie },
        readableEnded: true,
        body: {
          title: 'Serverless Accept Test',
          year: '2026',
          synopsis: 'Verifies Vercel DATA_DIR=. fallback.',
        },
      });
      assert.equal(postRes.status, 201);
    } finally {
      await localSb.close();
      fs.rmSync(tmpRec, { force: true });
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      if (prevRecPath === undefined) delete process.env.RECOMMENDATIONS_PATH;
      else process.env.RECOMMENDATIONS_PATH = prevRecPath;
      if (prevSbUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevSbUrl;
      if (prevSbSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
      else process.env.SUPABASE_SECRET_KEY = prevSbSecret;
      if (prevSbPub === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
      else process.env.SUPABASE_PUBLISHABLE_KEY = prevSbPub;
    }
  });

  it('supports Wave 1 decade/language filters, control-char autofill rejection, voting, unified recommended empty error, and ADMIN_PIN rate limiting', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-wave1-'));
    const localSb = await startTestSupabaseAuth();
    const waveServer = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(tmpDir, 'state.json'),
      recommendationsPath: path.join(tmpDir, 'recommendations.json'),
      sessionsDir: path.join(tmpDir, 'sessions'),
      publicDir: path.resolve('public'),
      adminPin: 'secret-pin-42',
      supabaseUrl: localSb.url,
      supabaseSecretKey: localSb.secretKey,
      supabasePublishableKey: localSb.publishableKey,
    });

    await new Promise((resolve) => waveServer.listen(0, '127.0.0.1', resolve));
    const port = waveServer.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const aliceCookie = await localSb.signInUser(base, 'alice@example.com', 'strong-password-1');
      const jordanCookie = await localSb.signInUser(base, 'jordan@example.com', 'strong-password-1');

      // Unified empty-recommended error on stateful (non-stateless) /api/spin
      const statefulEmptyRecSpin = await fetch(`${base}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
        body: JSON.stringify({ filters: { mode: 'recommended' } }),
      });
      assert.equal(statefulEmptyRecSpin.status, 400);
      assert.equal(
        (await statefulEmptyRecSpin.json()).error,
        'No active friend recommendations are unlocked yet.',
      );

      // Invalid decade or language filters return 400
      const badDecade = await fetch(`${base}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stateless: true, filters: { decade: '80s' } }),
      });
      assert.equal(badDecade.status, 400);

      const badLang = await fetch(`${base}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stateless: true, filters: { language: 'french' } }),
      });
      assert.equal(badLang.status, 400);

      // Valid decade & language filters return matching items
      const ninetiesEngSpin = await fetch(`${base}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stateless: true,
          filters: { decade: '90s', language: 'english' },
        }),
      });
      assert.equal(ninetiesEngSpin.status, 200);
      const picked90s = (await ninetiesEngSpin.json()).selected;
      assert.match(picked90s.year, /^199\d/);
      assert.doesNotMatch(picked90s.language, /subtitles/i);
      assert.match(picked90s.language, /english/i);

      const subtitledSpin = await fetch(`${base}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stateless: true,
          filters: { language: 'subtitled' },
        }),
      });
      assert.equal(subtitledSpin.status, 200);
      const pickedSub = (await subtitledSpin.json()).selected;
      assert.ok(
        /subtitles/i.test(pickedSub.language) || !/english/i.test(pickedSub.language),
      );

      // Control-char-only title on /api/recommendations/autofill returns 400
      const ctrlAutofill = await fetch(`${base}/api/recommendations/autofill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
        body: JSON.stringify({ title: '\u0007\n\t' }),
      });
      assert.equal(ctrlAutofill.status, 400);

      // Submit a pending recommendation and vote on it with verified voter accounts
      const postRec = await fetch(`${base}/api/recommendations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
        body: JSON.stringify({
          title: 'Wave 1 Original Film',
          year: '2021',
          language: 'English',
          type: 'movie',
          tier: 'underrated',
          synopsis: 'Original indie film for vote testing.',
          recommendedBy: 'Alex',
        }),
      });
      assert.equal(postRec.status, 201);
      const created = await postRec.json();
      assert.equal(created.accepted.votes, 1);

      const vote1 = await fetch(`${base}/api/recommendations/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: jordanCookie },
        body: JSON.stringify({ pendingId: created.accepted.pendingId, voterName: 'Jordan' }),
      });
      assert.equal(vote1.status, 200);
      const vote1Data = await vote1.json();
      assert.equal(vote1Data.alreadyVoted, false);
      assert.equal(vote1Data.entry.votes, 2);

      const voteDup = await fetch(`${base}/api/recommendations/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: jordanCookie },
        body: JSON.stringify({ pendingId: created.accepted.pendingId, voterName: 'DifferentName' }),
      });
      assert.equal(voteDup.status, 200);
      assert.equal((await voteDup.json()).alreadyVoted, true);

      // ADMIN_PIN metadata + verify-pin + sync/remove gating
      const getRecs = await fetch(`${base}/api/recommendations`, {
        headers: { Cookie: aliceCookie },
      });
      assert.equal((await getRecs.json()).adminPinRequired, true);

      // Valid PIN resets failure limiter across repeated checks
      for (let i = 0; i < 12; i += 1) {
        const verifyGoodLoop = await fetch(`${base}/api/recommendations/verify-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
          body: JSON.stringify({ pin: 'secret-pin-42' }),
        });
        assert.equal(verifyGoodLoop.status, 200);
      }

      const verifyGood = await fetch(`${base}/api/recommendations/verify-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
        body: JSON.stringify({ pin: 'secret-pin-42' }),
      });
      assert.equal(verifyGood.status, 200);
      assert.equal((await verifyGood.json()).ok, true);

      const syncNoPin = await fetch(`${base}/api/recommendations/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
        body: '{}',
      });
      assert.equal(syncNoPin.status, 403);

      const syncWithPin = await fetch(`${base}/api/recommendations/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: aliceCookie,
          'x-admin-pin': 'secret-pin-42',
        },
        body: '{}',
      });
      assert.equal(syncWithPin.status, 200);
      const syncedData = await syncWithPin.json();
      const activeId = syncedData.state.active[0].id;

      // Remove requires PIN and triggers 429 after 10 failures (11th returns 429 with Retry-After)
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        const badVerify = await fetch(`${base}/api/recommendations/verify-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
          body: JSON.stringify({ pin: `wrong-${attempt}` }),
        });
        assert.equal(badVerify.status, 403);
      }
      const lockedOut = await fetch(`${base}/api/recommendations/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
        body: JSON.stringify({ id: activeId, pin: 'secret-pin-42' }),
      });
      assert.equal(lockedOut.status, 429);
      assert.ok(Number(lockedOut.headers.get('retry-after')) >= 1);
    } finally {
      waveServer.closeAllConnections?.();
      await new Promise((resolve) => waveServer.close(resolve));
      await localSb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('honors RECOMMENDATION_AUTOFILL_RATE_LIMIT env var in createRuntimeHandler', async () => {
    const prevRateLimit = process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT;
    const prevRecPath = process.env.RECOMMENDATIONS_PATH;
    const prevSbUrl = process.env.SUPABASE_URL;
    const prevSbSecret = process.env.SUPABASE_SECRET_KEY;
    const prevSbPub = process.env.SUPABASE_PUBLISHABLE_KEY;
    const tmpRec = path.join(os.tmpdir(), `stw-autofill-rl-${Date.now()}.json`);
    const localSb = await startTestSupabaseAuth();
    const seededUser = localSb.seedUser({ email: 'rl-user@example.com', password: 'strong-password-1' });
    process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT = '1';
    process.env.RECOMMENDATIONS_PATH = tmpRec;
    process.env.SUPABASE_URL = localSb.url;
    process.env.SUPABASE_SECRET_KEY = localSb.secretKey;
    process.env.SUPABASE_PUBLISHABLE_KEY = localSb.publishableKey;
    try {
      const { createRuntimeHandler } = await import('../src/server.js');
      const handler = createRuntimeHandler();
      const invoke = (req) =>
        new Promise((resolve) => {
          let status = 200;
          let headers = {};
          const res = {
            headersSent: false,
            writeHead(code, hdrs = {}) {
              status = code;
              headers = hdrs;
              res.headersSent = true;
            },
            end(body = '') {
              resolve({ status, headers, body: String(body) });
            },
          };
          handler(req, res);
        });

      const completeRes = await invoke({
        method: 'POST',
        url: '/api/supabase-auth/complete',
        headers: { 'content-type': 'application/json' },
        readableEnded: true,
        body: {
          accessToken: seededUser.accessToken,
          refreshToken: seededUser.refreshToken,
          expiresIn: 3600,
        },
      });
      assert.equal(completeRes.status, 200);
      const sbCookie = extractCookiePair(completeRes.headers['Set-Cookie'], 'cr_sb_auth');

      const first = await invoke({
        method: 'POST',
        url: '/api/recommendations/autofill',
        headers: { 'content-type': 'application/json', cookie: sbCookie },
        readableEnded: true,
        body: { title: 'Cure' },
      });
      assert.equal(first.status, 200);

      const second = await invoke({
        method: 'POST',
        url: '/api/recommendations/autofill',
        headers: { 'content-type': 'application/json', cookie: sbCookie },
        readableEnded: true,
        body: { title: 'Pulse' },
      });
      assert.equal(second.status, 429);
    } finally {
      await localSb.close();
      fs.rmSync(tmpRec, { force: true });
      if (prevRateLimit === undefined) delete process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT;
      else process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT = prevRateLimit;
      if (prevRecPath === undefined) delete process.env.RECOMMENDATIONS_PATH;
      else process.env.RECOMMENDATIONS_PATH = prevRecPath;
      if (prevSbUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevSbUrl;
      if (prevSbSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
      else process.env.SUPABASE_SECRET_KEY = prevSbSecret;
      if (prevSbPub === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
      else process.env.SUPABASE_PUBLISHABLE_KEY = prevSbPub;
    }
  });

  it('serves TMDB poster CSP origin and supports POST /api/mood-wheel validation and curation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-wave2-srv-'));
    let capturedMoodInput = null;
    const localSb = await startTestSupabaseAuth();
    const moodServer = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(tmpDir, 'state.json'),
      recommendationsPath: path.join(tmpDir, 'recommendations.json'),
      sessionsDir: path.join(tmpDir, 'sessions'),
      publicDir: path.resolve('public'),
      supabaseUrl: localSb.url,
      supabaseSecretKey: localSb.secretKey,
      supabasePublishableKey: localSb.publishableKey,
      geminiMoodService: {
        isConfigured: () => true,
        async recommendMoodWheel(opts) {
          capturedMoodInput = opts;
          const picks = opts.candidates.slice(0, 6);
          return {
            available: true,
            failed: false,
            reason: null,
            rationale: 'Atmospheric sci-fi mysteries.',
            items: picks,
          };
        },
      },
    });

    await new Promise((resolve) => moodServer.listen(0, '127.0.0.1', resolve));
    const port = moodServer.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const sbCookie = await localSb.signInUser(base, 'mood@example.com', 'strong-password-1');
      const indexRes = await fetch(`${base}/`);
      assert.equal(indexRes.status, 200);
      const csp = indexRes.headers.get('content-security-policy') || '';
      assert.match(csp, /img-src 'self' data: https:\/\/image\.tmdb\.org\b/);

      const shortMood = await fetch(`${base}/api/mood-wheel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
        body: JSON.stringify({ mood: '\u0007hi' }),
      });
      assert.equal(shortMood.status, 400);

      const goodMood = await fetch(`${base}/api/mood-wheel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
        body: JSON.stringify({
          mood: 'mind-bending nineties cyberpunk',
          count: 6,
          filters: { decade: '90s', language: 'english' },
          excludeIds: [],
        }),
      });
      assert.equal(goodMood.status, 200);
      const data = await goodMood.json();
      assert.equal(data.available, true);
      assert.equal(data.failed, false);
      assert.equal(data.rationale, 'Atmospheric sci-fi mysteries.');
      assert.ok(data.items.length >= 1 && data.items.length <= 6);
      assert.ok(capturedMoodInput.candidates.every((c) => /^199\d/.test(c.year)));
    } finally {
      moodServer.closeAllConnections?.();
      await new Promise((resolve) => moodServer.close(resolve));
      await localSb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists state, recommendations, votes, and private sessions across instances via Upstash REST backend', async () => {
    const redisStore = new Map();
    const rateCounters = new Map();
    const httpModule = await import('node:http');
    const upstashServer = httpModule.default.createServer(async (req, res) => {
      if (req.headers.authorization !== 'Bearer test-upstash-token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const args = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const cmd = String(args[0] || '').toUpperCase();
      const key = String(args[1] || '');
      let result = null;
      if (cmd === 'GET') {
        result = redisStore.has(key) ? redisStore.get(key) : null;
      } else if (cmd === 'SET') {
        const nx = String(args[3] || '').toUpperCase() === 'NX';
        if (!(nx && redisStore.has(key))) {
          redisStore.set(key, String(args[2] ?? ''));
          result = 'OK';
        }
      } else if (cmd === 'EVAL') {
        const evalKey = String(args[3] || '');
        if (evalKey.includes(':rl:')) {
          const limit = Number(args[4]) || 10;
          const shouldConsume = Number(args[6]) === 1;
          const shouldReset = Number(args[7]) === 1;
          let count = rateCounters.get(evalKey) || 0;
          if (shouldReset) {
            rateCounters.delete(evalKey);
            result = [1, 0, limit, 0];
          } else if (count >= limit) {
            result = [0, count, 0, 1000];
          } else {
            if (shouldConsume) {
              count += 1;
              rateCounters.set(evalKey, count);
            }
            result = [1, count, Math.max(0, limit - count), 0];
          }
        } else {
          const expected = String(args[4] ?? '');
          const next = String(args[5] ?? '');
          const cur = redisStore.has(evalKey) ? redisStore.get(evalKey) : null;
          if ((cur === null && expected === '') || cur === expected) {
            redisStore.set(evalKey, next);
            result = 1;
          } else {
            result = 0;
          }
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result }));
    });

    await new Promise((resolve) => upstashServer.listen(0, '127.0.0.1', resolve));
    const upstashUrl = `http://127.0.0.1:${upstashServer.address().port}`;
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-upstash-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-upstash-b-'));
    const localSb = await startTestSupabaseAuth();
    const storeA = createStorageAdapter({
      upstashUrl,
      upstashToken: 'test-upstash-token',
      keyPrefix: 'stw-e2e:',
    });
    const storeB = createStorageAdapter({
      upstashUrl,
      upstashToken: 'test-upstash-token',
      keyPrefix: 'stw-e2e:',
    });

    const serverA = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(dirA, 'state.json'),
      recommendationsPath: path.join(dirA, 'recommendations.json'),
      sessionsDir: path.join(dirA, 'sessions'),
      publicDir: path.resolve('public'),
      storage: storeA,
      supabaseUrl: localSb.url,
      supabaseSecretKey: localSb.secretKey,
      supabasePublishableKey: localSb.publishableKey,
    });
    const serverB = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(dirB, 'state.json'),
      recommendationsPath: path.join(dirB, 'recommendations.json'),
      sessionsDir: path.join(dirB, 'sessions'),
      publicDir: path.resolve('public'),
      storage: storeB,
      supabaseUrl: localSb.url,
      supabaseSecretKey: localSb.secretKey,
      supabasePublishableKey: localSb.publishableKey,
    });

    await new Promise((resolve) => serverA.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => serverB.listen(0, '127.0.0.1', resolve));
    const baseA = `http://127.0.0.1:${serverA.address().port}`;
    const baseB = `http://127.0.0.1:${serverB.address().port}`;

    try {
      const healthA = await (await fetch(`${baseA}/api/health`)).json();
      assert.equal(healthA.storageBackend, 'upstash');

      const regA = await fetch(`${baseA}/api/sessions/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'cloud-club-1', password: 'password1234' }),
      });
      assert.equal(regA.status, 201);
      const cookieHeader = regA.headers.get('set-cookie').split(';')[0];
      const sbCookie = await localSb.signInUser(baseA, 'upstash-rec@example.com', 'strong-password-1');

      // Instance A mutates private session, recommendations, and rate-limit state in Upstash
      const spinA = await fetch(`${baseA}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({}),
      });
      assert.equal(spinA.status, 200);
      const spunTitleId = (await spinA.json()).selected.id;

      const recA = await fetch(`${baseA}/api/recommendations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
        body: JSON.stringify({
          title: 'Upstash Synced Gem',
          year: '2025',
          synopsis: 'Persists across serverless instances.',
          recommendedBy: 'Sam',
        }),
      });
      assert.equal(recA.status, 201);

      // Instance B (separate empty local disk!) sees session state, recommendations, and keeps guest /api/state empty
      const guestStateB = await (await fetch(`${baseB}/api/state`)).json();
      assert.deepEqual(guestStateB.activeQueue, []);

      const stateB = await (await fetch(`${baseB}/api/state`, { headers: { Cookie: cookieHeader } })).json();
      assert.equal(stateB.activeQueue[0].id, spunTitleId);

      const recsB = await (await fetch(`${baseB}/api/recommendations`)).json();
      assert.equal(recsB.pending.length, 1);
      assert.equal(recsB.pending[0].title, 'Upstash Synced Gem');

      const meB = await fetch(`${baseB}/api/sessions/me`, {
        headers: { Cookie: cookieHeader },
      });
      assert.equal(meB.status, 200);
      const meBData = await meB.json();
      assert.equal(meBData.authenticated, true);
      assert.equal(meBData.session.id, 'cloud-club-1');
    } finally {
      serverA.closeAllConnections?.();
      serverB.closeAllConnections?.();
      upstashServer.closeAllConnections?.();
      await new Promise((resolve) => serverA.close(resolve));
      await new Promise((resolve) => serverB.close(resolve));
      await new Promise((resolve) => upstashServer.close(resolve));
      await localSb.close();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });
});

function extractCookiePair(setCookieHeader, cookieName) {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const item of list) {
    const firstPart = String(item).split(';')[0].trim();
    if (firstPart.startsWith(`${cookieName}=`)) {
      return firstPart;
    }
  }
  return '';
}

function findSetCookie(setCookieList, cookieName) {
  return (setCookieList || []).find((hdr) => String(hdr).startsWith(`${cookieName}=`)) || '';
}

function createMockSupabaseHttpServer({
  secretKey = 'sb_secret_test_only_123',
  publishableKey = 'sb_publishable_test_only_456',
} = {}) {
  const kvRows = new Map();
  const sessionRows = new Map();
  const watchlistRows = new Map();
  const roomRows = new Map();
  const rateLimitRows = new Map();
  const broadcasts = [];
  const signOutCalls = [];
  const usersByEmail = new Map();
  const usersByAccessToken = new Map();
  const usersByRefreshToken = new Map();
  const pkceCodes = new Map();
  let userSeq = 1;
  let tokenSeq = 1;
  let autoConfirm = false;

  function parseBody(raw) {
    if (!raw || !raw.trim()) return {};
    return JSON.parse(raw);
  }

  function applyFilter(rows, url) {
    let result = [...rows];
    for (const [col, expr] of url.searchParams.entries()) {
      if (col === 'select' || col === 'limit' || col === 'on_conflict') continue;
      if (expr.startsWith('eq.')) {
        const expected = expr.slice(3);
        result = result.filter((row) => String(row[col]) === expected);
      }
    }
    const limitParam = url.searchParams.get('limit');
    if (limitParam) {
      result = result.slice(0, Number(limitParam));
    }
    return result;
  }

  function getTableStore(table) {
    if (table === 'app_kv') return { map: kvRows, pk: 'key' };
    if (table === 'private_sessions') return { map: sessionRows, pk: 'id' };
    if (table === 'user_watchlists') return { map: watchlistRows, pk: 'user_id' };
    if (table === 'watch_rooms') return { map: roomRows, pk: 'code' };
    return null;
  }

  function issueTokensForUser(user) {
    const accessToken = `access-tok-${tokenSeq++}-${user.id}`;
    const refreshToken = `refresh-tok-${tokenSeq++}-${user.id}`;
    usersByAccessToken.set(accessToken, user);
    usersByRefreshToken.set(refreshToken, user);
    return { accessToken, refreshToken };
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = parseBody(Buffer.concat(chunks).toString('utf8'));
    const apiKey = req.headers.apikey;
    const authHeader = req.headers.authorization || '';
    const prefer = String(req.headers.prefer || '');

    const send = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(payload === null ? '' : JSON.stringify(payload));
    };

    if (reqUrl.pathname === '/auth/v1/signup' && req.method === 'POST') {
      if (apiKey !== publishableKey) return send(401, { msg: 'Invalid API key' });
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (usersByEmail.has(email)) {
        return send(422, { msg: 'User already registered' });
      }
      const user = { id: `00000000-0000-4000-8000-${String(userSeq++).padStart(12, '0')}`, email };
      usersByEmail.set(email, { user, password });
      if (!autoConfirm) {
        return send(200, { user, session: null });
      }
      const { accessToken, refreshToken } = issueTokensForUser(user);
      return send(200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 3600,
        user,
      });
    }

    if (reqUrl.pathname === '/auth/v1/token' && req.method === 'POST') {
      if (apiKey !== publishableKey) return send(401, { msg: 'Invalid API key' });
      const grantType = reqUrl.searchParams.get('grant_type');
      if (grantType === 'password') {
        const email = String(body.email || '').trim().toLowerCase();
        const entry = usersByEmail.get(email);
        if (!entry || entry.password !== body.password) {
          return send(400, { msg: 'Invalid login credentials' });
        }
        const { accessToken, refreshToken } = issueTokensForUser(entry.user);
        return send(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 3600,
          user: entry.user,
        });
      }
      if (grantType === 'refresh_token') {
        const user = usersByRefreshToken.get(body.refresh_token);
        if (!user) return send(401, { msg: 'Invalid Refresh Token' });
        const { accessToken, refreshToken } = issueTokensForUser(user);
        return send(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 3600,
          user,
        });
      }
      if (grantType === 'pkce') {
        const entry = pkceCodes.get(String(body.auth_code || ''));
        if (!entry) return send(400, { msg: 'Invalid auth code' });
        const expectedChallenge = crypto
          .createHash('sha256')
          .update(String(body.code_verifier || ''))
          .digest('base64url');
        if (expectedChallenge !== entry.codeChallenge) {
          return send(400, { msg: 'code challenge does not match previously saved code verifier' });
        }
        pkceCodes.delete(String(body.auth_code || ''));
        const { accessToken, refreshToken } = issueTokensForUser(entry.user);
        return send(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 3600,
          user: entry.user,
        });
      }
      return send(400, { msg: 'Unsupported grant_type' });
    }

    if (reqUrl.pathname === '/auth/v1/user' && req.method === 'GET') {
      if (apiKey !== publishableKey) return send(401, { msg: 'Invalid API key' });
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const user = usersByAccessToken.get(token);
      if (!user) return send(401, { msg: 'Invalid JWT' });
      return send(200, user);
    }

    if (reqUrl.pathname === '/auth/v1/user' && req.method === 'PUT') {
      if (apiKey !== publishableKey) return send(401, { msg: 'Invalid API key' });
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const user = usersByAccessToken.get(token);
      if (!user) return send(401, { msg: 'Invalid JWT' });
      const nextEmail = String(body.email || '').trim().toLowerCase();
      if (!nextEmail) return send(400, { msg: 'Valid email is required.' });
      if (!autoConfirm) {
        return send(200, { id: user.id, email: user.email, new_email: nextEmail });
      }
      const prevEntry = usersByEmail.get(user.email.toLowerCase());
      if (prevEntry) {
        usersByEmail.delete(user.email.toLowerCase());
        prevEntry.user = { ...prevEntry.user, email: nextEmail };
        usersByEmail.set(nextEmail, prevEntry);
      }
      user.email = nextEmail;
      return send(200, { id: user.id, email: nextEmail });
    }

    if (reqUrl.pathname === '/auth/v1/logout' && req.method === 'POST') {
      if (apiKey !== publishableKey) return send(401, { msg: 'Invalid API key' });
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      signOutCalls.push(token);
      usersByAccessToken.delete(token);
      res.writeHead(204);
      return res.end();
    }

    if (reqUrl.pathname === '/realtime/v1/api/broadcast' && req.method === 'POST') {
      if (apiKey !== secretKey || authHeader) {
        return send(401, { error: 'Must use apikey secretKey without Bearer' });
      }
      for (const msg of body.messages || []) {
        broadcasts.push(msg);
      }
      res.writeHead(202);
      return res.end();
    }

    if (reqUrl.pathname === '/rest/v1/rpc/consume_rate_limit' && req.method === 'POST') {
      if (apiKey !== secretKey || authHeader) {
        return send(401, { message: 'Server RPC calls require apikey secretKey without Bearer' });
      }
      const key = String(body.p_bucket_key || 'default');
      const maxAttempts = Math.max(1, Number(body.p_max_attempts || 10));
      const windowMs = Math.max(1000, Number(body.p_window_ms || 60000));
      const consume = body.p_consume !== false;
      const reset = body.p_reset === true;
      const now = Date.now();
      if (reset) {
        rateLimitRows.delete(key);
        return send(200, [{ allowed: true, current_count: 0, remaining: maxAttempts, retry_after_ms: 0 }]);
      }
      let entry = rateLimitRows.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
      }
      if (entry.count >= maxAttempts) {
        return send(200, [{
          allowed: false,
          current_count: entry.count,
          remaining: 0,
          retry_after_ms: Math.max(1000, entry.resetAt - now),
        }]);
      }
      if (consume) {
        entry.count += 1;
        rateLimitRows.set(key, entry);
      }
      return send(200, [{
        allowed: true,
        current_count: entry.count,
        remaining: Math.max(0, maxAttempts - entry.count),
        retry_after_ms: 0,
      }]);
    }

    if (reqUrl.pathname.startsWith('/rest/v1/')) {
      if (apiKey !== secretKey || authHeader) {
        return send(401, { message: 'Server REST calls require apikey secretKey without Bearer' });
      }
      const table = reqUrl.pathname.slice('/rest/v1/'.length);
      const store = getTableStore(table);
      if (!store) return send(404, { message: 'Table not found' });

      if (req.method === 'GET') {
        const matched = applyFilter(store.map.values(), reqUrl);
        return send(200, matched);
      }

      if (req.method === 'POST') {
        const items = Array.isArray(body) ? body : [body];
        const inserted = [];
        for (const rawRow of items) {
          const pkVal = rawRow[store.pk];
          const exists = store.map.has(pkVal);
          if (exists && prefer.includes('resolution=ignore-duplicates')) {
            continue;
          }
          if (exists && !prefer.includes('resolution=merge-duplicates')) {
            return send(409, { code: '23505', message: 'duplicate key value' });
          }
          const nextRow = {
            version: 1,
            ...(exists ? store.map.get(pkVal) : {}),
            ...rawRow,
          };
          store.map.set(pkVal, nextRow);
          inserted.push(nextRow);
        }
        return send(201, inserted);
      }

      if (req.method === 'PATCH') {
        const matched = applyFilter(store.map.values(), reqUrl);
        const updated = [];
        for (const row of matched) {
          const next = { ...row, ...body };
          store.map.set(row[store.pk], next);
          updated.push(next);
        }
        return send(200, updated);
      }

      if (req.method === 'DELETE') {
        const matched = applyFilter(store.map.values(), reqUrl);
        for (const row of matched) {
          store.map.delete(row[store.pk]);
        }
        return send(200, matched);
      }
    }

    return send(404, { error: 'Not found' });
  });

  return {
    server,
    secretKey,
    publishableKey,
    kvRows,
    sessionRows,
    watchlistRows,
    roomRows,
    broadcasts,
    signOutCalls,
    setAutoConfirm(val) {
      autoConfirm = Boolean(val);
    },
    seedUser({ email, password }) {
      const user = { id: `00000000-0000-4000-8000-${String(userSeq++).padStart(12, '0')}`, email };
      usersByEmail.set(email.toLowerCase(), { user, password });
      const { accessToken, refreshToken } = issueTokensForUser(user);
      return { user, accessToken, refreshToken };
    },
    issuePkceCode({ email, codeChallenge }) {
      const lower = email.toLowerCase();
      let entry = usersByEmail.get(lower);
      if (!entry) {
        const user = { id: `00000000-0000-4000-8000-${String(userSeq++).padStart(12, '0')}`, email: lower };
        entry = { user, password: '' };
        usersByEmail.set(lower, entry);
      }
      const code = `google-pkce-code-${tokenSeq++}`;
      pkceCodes.set(code, { user: entry.user, codeChallenge });
      return { code, user: entry.user };
    },
  };
}

describe('Supabase Config, CSP, Auth & Watch Rooms HTTP Integration', () => {
  const closers = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      await fn();
    }
  });

  async function startMockedServer(extraOptions = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-sb-int-'));
    const statePath = path.join(tmpDir, 'state.json');
    const recommendationsPath = path.join(tmpDir, 'recommendations.json');
    const sessionsDir = path.join(tmpDir, 'sessions');
    const publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Test</title>', 'utf8');

    const srv = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath,
      recommendationsPath,
      sessionsDir,
      publicDir,
      ...extraOptions,
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const { port } = srv.address();
    closers.push(async () => {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
    return { base: `http://127.0.0.1:${port}`, tmpDir };
  }

  async function startSupabaseMock() {
    const mock = createMockSupabaseHttpServer();
    await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
    const { port } = mock.server.address();
    const url = `http://127.0.0.1:${port}`;
    closers.push(async () => {
      mock.server.closeAllConnections?.();
      await new Promise((resolve) => mock.server.close(resolve));
    });
    return { ...mock, url };
  }

  it('serves GET /api/config without secrets, enforces dynamic connect-src CSP, and rejects partial Supabase config', async () => {
    const plain = await startMockedServer();
    const offConfigRes = await fetch(`${plain.base}/api/config`);
    assert.equal(offConfigRes.status, 200);
    const offConfig = await offConfigRes.json();
    assert.deepEqual(offConfig, {
      supabaseConfigured: false,
      supabaseUrl: '',
      realtimeWsUrl: '',
      supabasePublishableKey: '',
    });

    const offIndex = await fetch(`${plain.base}/`);
    const offCsp = offIndex.headers.get('content-security-policy') || '';
    assert.match(offCsp, /^default-src 'self';/);
    assert.match(offCsp, /img-src 'self' data: https:\/\/image\.tmdb\.org;/);
    assert.match(offCsp, /connect-src 'self';/);

    assert.equal(buildContentSecurityPolicy({ supabaseUrl: '' }), offCsp);
    const httpsCsp = buildContentSecurityPolicy({
      supabaseUrl: 'https://jyrjssongqkmdviodlpv.supabase.co/rest/v1',
    });
    assert.match(httpsCsp, /default-src 'self';/);
    assert.match(httpsCsp, /img-src 'self' data: https:\/\/image\.tmdb\.org;/);
    assert.match(
      httpsCsp,
      /connect-src 'self' https:\/\/jyrjssongqkmdviodlpv\.supabase\.co wss:\/\/jyrjssongqkmdviodlpv\.supabase\.co;/,
    );

    const mock = await startSupabaseMock();
    const sb = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
    });

    const onConfigRes = await fetch(`${sb.base}/api/config`);
    assert.equal(onConfigRes.status, 200);
    const onConfigText = await onConfigRes.text();
    assert.equal(onConfigText.includes(mock.secretKey), false);
    const onConfig = JSON.parse(onConfigText);
    assert.deepEqual(onConfig, {
      supabaseConfigured: true,
      supabaseUrl: mock.url,
      realtimeWsUrl: `${mock.url.replace(/^http:/, 'ws:')}/realtime/v1/websocket`,
      supabasePublishableKey: mock.publishableKey,
    });

    const onIndex = await fetch(`${sb.base}/`);
    const onCsp = onIndex.headers.get('content-security-policy') || '';
    const expectedWsOrigin = mock.url.replace(/^http:/, 'ws:');
    assert.match(onCsp, /default-src 'self';/);
    assert.match(onCsp, /img-src 'self' data: https:\/\/image\.tmdb\.org;/);
    assert.match(
      onCsp,
      new RegExp(`connect-src 'self' ${mock.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ${expectedWsOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};`),
    );

    assert.throws(
      () =>
        createAppServer({
          catalogPath: path.resolve('underrated_recommendations.txt'),
          statePath: path.join(os.tmpdir(), 'unused-partial-state.json'),
          publicDir: path.resolve('public'),
          supabaseUrl: 'https://example.supabase.co',
        }),
      (err) => err.statusCode === 500,
    );
    assert.throws(
      () =>
        createAppServer({
          catalogPath: path.resolve('underrated_recommendations.txt'),
          statePath: path.join(os.tmpdir(), 'unused-http-state.json'),
          publicDir: path.resolve('public'),
          supabaseUrl: 'http://example.supabase.co',
          supabaseSecretKey: 'sb_secret_test',
          supabasePublishableKey: 'sb_publishable_test',
        }),
      (err) => err.statusCode === 500,
    );

    const noPubServer = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
    });
    const noPubCfg = await (await fetch(`${noPubServer.base}/api/config`)).json();
    assert.equal(noPubCfg.supabaseConfigured, false);
    const noPubAuth = await fetch(`${noPubServer.base}/api/supabase-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.com', password: 'password123' }),
    });
    assert.equal(noPubAuth.status, 501);
  });

  it('supports Supabase Auth lifecycle, mutual-exclusion cookies, rate limits, and isolated user_watchlists routing', async () => {
    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
      loginRateLimit: { maxAttempts: 2, windowMs: 60_000 },
    });

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.storageBackend, 'supabase');

    // CSRF non-JSON check
    const nonJson = await fetch(`${base}/api/supabase-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    });
    assert.equal(nonJson.status, 415);

    // 1. Signup confirmation-required (no cookie set)
    const signupPending = await fetch(`${base}/api/supabase-auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password123' }),
    });
    assert.equal(signupPending.status, 200);
    const pendingData = await signupPending.json();
    assert.equal(pendingData.status, 'confirmation_required');
    assert.equal(pendingData.authenticated, false);
    assert.equal(signupPending.headers.getSetCookie().length, 0);

    // 2. Complete email confirmation token flow (invalid -> 401; valid -> sets cr_sb_auth & clears cr_session)
    const badComplete = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: 'invalid-jwt-token' }),
    });
    assert.equal(badComplete.status, 401);

    // First register a private session so cr_session exists, then switch to Supabase
    const regSess = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'switch-test-sess', password: 'strong-password-1' }),
    });
    assert.equal(regSess.status, 201);
    const sessCookies = regSess.headers.getSetCookie();
    const sessCookiePair = extractCookiePair(sessCookies, 'cr_session');
    assert.ok(sessCookiePair);
    assert.match(findSetCookie(sessCookies, 'cr_sb_auth'), /Max-Age=0/);

    const seededAlice = mock.seedUser({ email: 'alice-confirmed@example.com', password: 'password123' });
    const completeRes = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookiePair },
      body: JSON.stringify({
        accessToken: seededAlice.accessToken,
        refreshToken: seededAlice.refreshToken,
        expiresIn: 3600,
      }),
    });
    assert.equal(completeRes.status, 200);
    const completeSetCookies = completeRes.headers.getSetCookie();
    const aliceSbCookie = extractCookiePair(completeSetCookies, 'cr_sb_auth');
    assert.ok(aliceSbCookie);
    assert.match(findSetCookie(completeSetCookies, 'cr_sb_auth'), /HttpOnly/i);
    assert.match(findSetCookie(completeSetCookies, 'cr_session'), /Max-Age=0/);

    // 3. Auto-confirm signup for Bob sets cr_sb_auth & clears cr_session
    mock.setAutoConfirm(true);
    const signupBob = await fetch(`${base}/api/supabase-auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookiePair },
      body: JSON.stringify({ email: 'bob@example.com', password: 'password123' }),
    });
    assert.equal(signupBob.status, 201);
    const bobData = await signupBob.json();
    assert.equal(bobData.status, 'signed_in');
    const bobCookies = signupBob.headers.getSetCookie();
    const bobSbCookie = extractCookiePair(bobCookies, 'cr_sb_auth');
    assert.ok(bobSbCookie);
    assert.match(findSetCookie(bobCookies, 'cr_session'), /Max-Age=0/);

    // 4. Rate limit on /api/supabase-auth/login (maxAttempts = 2)
    for (let i = 0; i < 2; i += 1) {
      const badLogin = await fetch(`${base}/api/supabase-auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'wrong-password' }),
      });
      assert.equal(badLogin.status, 400);
    }
    const throttledLogin = await fetch(`${base}/api/supabase-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'password123' }),
    });
    assert.equal(throttledLogin.status, 429);
    assert.ok(Number(throttledLogin.headers.get('retry-after')) >= 1);

    // 5. Alice login succeeds and clears cr_session; Session login clears cr_sb_auth
    const aliceLogin = await fetch(`${base}/api/supabase-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessCookiePair },
      body: JSON.stringify({ email: 'alice-confirmed@example.com', password: 'password123' }),
    });
    assert.equal(aliceLogin.status, 200);
    const aliceLoginCookies = aliceLogin.headers.getSetCookie();
    const aliceFreshCookie = extractCookiePair(aliceLoginCookies, 'cr_sb_auth');
    assert.ok(aliceFreshCookie);
    assert.match(findSetCookie(aliceLoginCookies, 'cr_session'), /Max-Age=0/);

    const sessLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceFreshCookie },
      body: JSON.stringify({ sessionId: 'switch-test-sess', password: 'strong-password-1' }),
    });
    assert.equal(sessLogin.status, 200);
    assert.match(findSetCookie(sessLogin.headers.getSetCookie(), 'cr_sb_auth'), /Max-Age=0/);

    // 6. Auth precedence (cr_sb_auth wins over cr_session) & user_watchlists mutations isolated across Alice vs Bob
    const authMe = await (
      await fetch(`${base}/api/auth/session`, {
        headers: { Cookie: `${aliceFreshCookie}; ${sessCookiePair}` },
      })
    ).json();
    assert.equal(authMe.authenticated, true);
    assert.equal(authMe.authMode, 'supabase');
    assert.equal(authMe.supabaseUser.email, 'alice-confirmed@example.com');

    const aliceSpin = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceFreshCookie },
      body: JSON.stringify({
        filters: { search: 'Beyond the Infinite Two Minutes' },
        excludeIds: ['999'],
      }),
    });
    assert.equal(aliceSpin.status, 200);
    assert.equal((await aliceSpin.json()).selected.id, '001');

    const aliceSelect = await fetch(`${base}/api/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceFreshCookie },
      body: JSON.stringify({ id: '002' }),
    });
    assert.equal(aliceSelect.status, 200);
    assert.equal((await aliceSelect.json()).activeQueue.length, 2);

    const aliceArchive = await fetch(`${base}/api/archive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceFreshCookie },
      body: JSON.stringify({ id: '002', rating: 4, note: 'Sharp thriller' }),
    });
    assert.equal(aliceArchive.status, 200);
    assert.equal((await aliceArchive.json()).archived[0].rating, 4);

    const aliceRate = await fetch(`${base}/api/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceFreshCookie },
      body: JSON.stringify({ id: '002', rating: 5, note: 'Masterclass' }),
    });
    assert.equal(aliceRate.status, 200);
    assert.equal((await aliceRate.json()).archived[0].rating, 5);

    const aliceRegion = await fetch(`${base}/api/region`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceFreshCookie },
      body: JSON.stringify({ region: 'in' }),
    });
    assert.equal(aliceRegion.status, 200);
    assert.equal((await aliceRegion.json()).region, 'IN');

    const aliceState = await (
      await fetch(`${base}/api/state`, { headers: { Cookie: aliceFreshCookie } })
    ).json();
    assert.equal(aliceState.authMode, 'supabase');
    assert.equal(aliceState.region, 'IN');
    assert.equal(aliceState.activeQueue.length, 1);
    assert.equal(aliceState.archived.length, 1);

    const aliceRestore = await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceFreshCookie },
      body: JSON.stringify({ id: '002' }),
    });
    assert.equal(aliceRestore.status, 200);
    assert.equal((await aliceRestore.json()).archived.length, 0);

    // Bob's watchlist remains completely isolated
    const bobState = await (
      await fetch(`${base}/api/state`, { headers: { Cookie: bobSbCookie } })
    ).json();
    assert.equal(bobState.authMode, 'supabase');
    assert.equal(bobState.supabaseUser.email, 'bob@example.com');
    assert.deepEqual(bobState.activeQueue, []);
    assert.deepEqual(bobState.archived, []);
    assert.equal(bobState.region, 'US');

    // Guest cannot persist /api/region
    const guestRegion = await fetch(`${base}/api/region`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'GB' }),
    });
    assert.equal(guestRegion.status, 401);

    // 7. Logout revokes & clears cr_sb_auth AND clears/revokes any lingering cr_session
    const lingeringSessLogin = await fetch(`${base}/api/sessions/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'switch-test-sess', password: 'strong-password-1' }),
    });
    assert.equal(lingeringSessLogin.status, 200);
    const lingeringSessCookie = extractCookiePair(lingeringSessLogin.headers.getSetCookie(), 'cr_session');
    assert.ok(lingeringSessCookie);

    const logoutRes = await fetch(`${base}/api/supabase-auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${aliceFreshCookie}; ${lingeringSessCookie}`,
      },
      body: '{}',
    });
    assert.equal(logoutRes.status, 200);
    assert.match(findSetCookie(logoutRes.headers.getSetCookie(), 'cr_sb_auth'), /Max-Age=0/);
    assert.match(findSetCookie(logoutRes.headers.getSetCookie(), 'cr_session'), /Max-Age=0/);
    assert.equal(mock.signOutCalls.length, 1);

    const guestAfterLogout = await (await fetch(`${base}/api/auth/session`)).json();
    assert.equal(guestAfterLogout.authenticated, false);
    assert.equal(guestAfterLogout.authMode, 'guest');
    assert.equal(guestAfterLogout.supabaseUser, null);

    // Replaying the old cr_session cookie on /api/sessions/me must also stay guest (token revoked)
    const replaySessMe = await (
      await fetch(`${base}/api/sessions/me`, { headers: { Cookie: lingeringSessCookie } })
    ).json();
    assert.equal(replaySessMe.authenticated, false);
    assert.equal(replaySessMe.authMode, 'guest');
    assert.equal(replaySessMe.session, null);
  });

  it('supports POST /api/supabase-auth/update-email for confirmation-pending, immediate update, errors, and email_change completion', async () => {
    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
      authMaxAttempts: 5,
    });

    // Requires authenticated Supabase account
    const guestUpdate = await fetch(`${base}/api/supabase-auth/update-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'new@example.com' }),
    });
    assert.equal(guestUpdate.status, 401);

    // Seed user & sign in
    const alice = mock.seedUser({ email: 'alice@example.com', password: 'password123' });
    const loginRes = await fetch(`${base}/api/supabase-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password123' }),
    });
    assert.equal(loginRes.status, 200);
    const aliceCookie = extractCookiePair(loginRes.headers.getSetCookie(), 'cr_sb_auth');
    assert.ok(aliceCookie);

    // Same email fails cleanly with 400
    const sameRes = await fetch(`${base}/api/supabase-auth/update-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    assert.equal(sameRes.status, 400);

    // 1. Confirmation-required flow (autoConfirm = false in mock)
    mock.setAutoConfirm(false);
    const pendingRes = await fetch(`${base}/api/supabase-auth/update-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ email: 'alice-pending@example.com', redirectTo: `${base}/` }),
    });
    assert.equal(pendingRes.status, 200);
    const pendingData = await pendingRes.json();
    assert.equal(pendingData.status, 'confirmation_required');
    assert.equal(pendingData.email, 'alice@example.com');
    assert.equal(pendingData.pendingEmail, 'alice-pending@example.com');

    // Simulating email_change redirect #access_token=... -> /api/supabase-auth/complete adopts new email from GoTrue
    const confirmedTokens = mock.seedUser({ email: 'alice-confirmed2@example.com', password: 'password123' });
    confirmedTokens.user.id = alice.user.id;
    const completeRes = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessToken: confirmedTokens.accessToken,
        refreshToken: confirmedTokens.refreshToken,
        expiresIn: 3600,
      }),
    });
    assert.equal(completeRes.status, 200);
    const completedCookie = extractCookiePair(completeRes.headers.getSetCookie(), 'cr_sb_auth');
    const meAfterConfirm = await (await fetch(`${base}/api/sessions/me`, { headers: { Cookie: completedCookie } })).json();
    assert.equal(meAfterConfirm.supabaseUser.email, 'alice-confirmed2@example.com');

    // 2. Immediate email update flow (autoConfirm = true) updates cr_sb_auth cookie immediately
    mock.setAutoConfirm(true);
    const immediateRes = await fetch(`${base}/api/supabase-auth/update-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ email: 'alice-instant@example.com', redirectTo: `${base}/` }),
    });
    assert.equal(immediateRes.status, 200);
    const immediateData = await immediateRes.json();
    assert.equal(immediateData.status, 'updated');
    assert.equal(immediateData.email, 'alice-instant@example.com');
    assert.equal(immediateData.supabaseUser.email, 'alice-instant@example.com');
    const updatedCookie = extractCookiePair(immediateRes.headers.getSetCookie(), 'cr_sb_auth');
    assert.ok(updatedCookie);

    const meAfterImmediate = await (
      await fetch(`${base}/api/sessions/me`, { headers: { Cookie: updatedCookie } })
    ).json();
    assert.equal(meAfterImmediate.supabaseUser.email, 'alice-instant@example.com');
  });

  it('supports GET /api/supabase-auth/oauth/google and POST /api/supabase-auth/oauth/callback PKCE handshake', async () => {
    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
      authMaxAttempts: 5,
    });

    const badStart = await fetch(
      `${base}/api/supabase-auth/oauth/google?redirectTo=${encodeURIComponent('https://evil.example/')}`,
      { redirect: 'manual' },
    );
    assert.equal(badStart.status, 400);

    const startRes = await fetch(
      `${base}/api/supabase-auth/oauth/google?redirectTo=${encodeURIComponent(`${base}/`)}`,
      { redirect: 'manual' },
    );
    assert.equal(startRes.status, 302);
    const loc = new URL(startRes.headers.get('location'));
    assert.equal(loc.origin, mock.url);
    assert.equal(loc.pathname, '/auth/v1/authorize');
    assert.equal(loc.searchParams.get('provider'), 'google');
    assert.equal(loc.searchParams.get('code_challenge_method'), 's256');
    const codeChallenge = loc.searchParams.get('code_challenge');
    assert.ok(codeChallenge);
    const pkceCookie = extractCookiePair(startRes.headers.getSetCookie(), 'cr_sb_pkce');
    assert.ok(pkceCookie);

    const sessReg = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'google-switch-test', password: 'strong-password-1' }),
    });
    const sessCookie = extractCookiePair(sessReg.headers.getSetCookie(), 'cr_session');

    const issued = mock.issuePkceCode({ email: 'cinema.lover@gmail.com', codeChallenge });
    const cbRes = await fetch(`${base}/api/supabase-auth/oauth/callback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${pkceCookie}; ${sessCookie}`,
      },
      body: JSON.stringify({ code: issued.code }),
    });
    assert.equal(cbRes.status, 200);
    const cbData = await cbRes.json();
    assert.equal(cbData.authenticated, true);
    assert.equal(cbData.authMode, 'supabase');
    assert.equal(cbData.supabaseUser.email, 'cinema.lover@gmail.com');

    const cbCookies = cbRes.headers.getSetCookie();
    const sbCookie = extractCookiePair(cbCookies, 'cr_sb_auth');
    assert.ok(sbCookie);
    assert.match(findSetCookie(cbCookies, 'cr_sb_pkce'), /Max-Age=0/);
    assert.match(findSetCookie(cbCookies, 'cr_session'), /Max-Age=0/);

    const me = await (await fetch(`${base}/api/sessions/me`, { headers: { Cookie: sbCookie } })).json();
    assert.equal(me.authenticated, true);
    assert.equal(me.authMode, 'supabase');
    assert.equal(me.supabaseUser.email, 'cinema.lover@gmail.com');
  });

  it('supports Watch Room HTTP lifecycle, Host-only 403 enforcement, Broadcasts, and room close 404', async () => {
    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
    });

    const userA = mock.seedUser({ email: 'room-host-a@example.com', password: 'strong-password-1' });
    const compA = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: userA.accessToken, refreshToken: userA.refreshToken, expiresIn: 3600 }),
    });
    const sbCookieA = extractCookiePair(compA.headers.getSetCookie(), 'cr_sb_auth');

    const userB = mock.seedUser({ email: 'room-host-b@example.com', password: 'strong-password-1' });
    const compB = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: userB.accessToken, refreshToken: userB.refreshToken, expiresIn: 3600 }),
    });
    const sbCookieB = extractCookiePair(compB.headers.getSetCookie(), 'cr_sb_auth');

    // Create Room A & Room B
    const createA = await fetch(`${base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookieA },
      body: JSON.stringify({ hostName: 'Director' }),
    });
    assert.equal(createA.status, 201);
    const hostCookieA = extractCookiePair(createA.headers.getSetCookie(), 'cr_room_host');
    assert.ok(hostCookieA);
    const roomA = (await createA.json()).room;
    assert.match(roomA.code, /^[A-Z0-9]{6}$/);
    assert.equal(roomA.isHost, true);
    assert.equal(roomA.hostTokenHash, undefined);

    const createB = await fetch(`${base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookieB },
      body: JSON.stringify({ hostName: 'OtherHost' }),
    });
    const hostCookieB = extractCookiePair(createB.headers.getSetCookie(), 'cr_room_host');

    // GET room as Host vs Guest vs Missing
    const getHost = await (
      await fetch(`${base}/api/rooms/${roomA.code}`, { headers: { Cookie: hostCookieA } })
    ).json();
    assert.equal(getHost.room.isHost, true);

    const getGuest = await (await fetch(`${base}/api/rooms/${roomA.code}`)).json();
    assert.equal(getGuest.room.isHost, false);

    const getMissing = await fetch(`${base}/api/rooms/ZZZZ99`);
    assert.equal(getMissing.status, 404);

    // Guest & wrong-room host get 403 on every mutation
    for (const cookieHdr of ['', hostCookieB]) {
      const headers = {
        'Content-Type': 'application/json',
        ...(cookieHdr ? { Cookie: cookieHdr } : {}),
      };
      assert.equal(
        (
          await fetch(`${base}/api/rooms/${roomA.code}/filters`, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ filters: { pool: 'movie', types: ['movie'] } }),
          })
        ).status,
        403,
      );
      assert.equal(
        (await fetch(`${base}/api/rooms/${roomA.code}/spin`, { method: 'POST', headers, body: '{}' }))
          .status,
        403,
      );
      assert.equal(
        (
          await fetch(`${base}/api/rooms/${roomA.code}/knockout`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action: 'start' }),
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${base}/api/rooms/${roomA.code}`, {
            method: 'DELETE',
            headers: cookieHdr ? { Cookie: cookieHdr } : {},
          })
        ).status,
        403,
      );
    }

    // Host updates filters
    const patchFilters = await fetch(`${base}/api/rooms/${roomA.code}/filters`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: JSON.stringify({
        filters: { pool: 'movie', types: ['anime_movie'], tiers: ['essential'] },
      }),
    });
    assert.equal(patchFilters.status, 200);
    const patchedRoom = (await patchFilters.json()).room;
    assert.deepEqual(patchedRoom.filters.types, ['anime_movie']);

    // Host spins room -> authoritative pick + spin_started broadcast; empty filter -> 400
    const spinRes = await fetch(`${base}/api/rooms/${roomA.code}/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: '{}',
    });
    assert.equal(spinRes.status, 200);
    const spinData = await spinRes.json();
    assert.equal(spinData.spin.selected.type, 'anime_movie');
    assert.equal(spinData.spin.selected.tier, 'essential');
    assert.ok(
      mock.broadcasts.some(
        (b) => b.topic === roomA.topic && b.event === 'spin_started' && b.payload.spin.id === spinData.spin.id,
      ),
    );

    const emptySpin = await fetch(`${base}/api/rooms/${roomA.code}/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: JSON.stringify({ filters: { pool: 'all', types: [], search: 'zzz_missing_room_999' } }),
    });
    assert.equal(emptySpin.status, 400);

    // Host knockout bracket: empty filter pool rejects with 400 (even with contestantIds); unsanitized filters sanitize cleanly; start -> rounds to champion -> reset
    const emptyKoStart = await fetch(`${base}/api/rooms/${roomA.code}/knockout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: JSON.stringify({
        action: 'start',
        filters: { pool: 'all', types: [], search: 'zzz_missing_knockout_999' },
        contestantIds: ['001', '002'],
      }),
    });
    assert.equal(emptyKoStart.status, 400);

    const sanitizedKoStart = await fetch(`${base}/api/rooms/${roomA.code}/knockout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: JSON.stringify({
        action: 'start',
        filters: {
          pool: 'MOVIE',
          types: ['ANIME_MOVIE'],
          tiers: ['ESSENTIAL\u0007'],
          decade: 'ALL\n',
          language: 'ALL\t',
        },
      }),
    });
    assert.equal(sanitizedKoStart.status, 200);
    const sanitizedKoState = (await sanitizedKoStart.json()).knockout;
    assert.equal(sanitizedKoState.status, 'active');
    assert.ok(sanitizedKoState.pool.length >= 1);
    assert.ok(sanitizedKoState.pool.every((c) => c.type === 'anime_movie' && c.tier === 'essential'));

    const koStart = await fetch(`${base}/api/rooms/${roomA.code}/knockout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(koStart.status, 200);
    let koState = (await koStart.json()).knockout;
    assert.equal(koState.status, 'active');
    assert.ok(koState.pool.length >= 1 && koState.pool.length <= 5);
    assert.ok(koState.pool.every((c) => c.type === 'anime_movie' && c.tier === 'essential'));

    while (koState.status === 'active') {
      const roundRes = await fetch(`${base}/api/rooms/${roomA.code}/knockout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
        body: JSON.stringify({ action: 'round' }),
      });
      assert.equal(roundRes.status, 200);
      koState = (await roundRes.json()).knockout;
    }
    assert.equal(koState.status, 'completed');
    assert.ok(koState.champion?.id);

    const koReset = await fetch(`${base}/api/rooms/${roomA.code}/knockout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: JSON.stringify({ action: 'reset' }),
    });
    assert.equal(koReset.status, 200);
    assert.equal((await koReset.json()).knockout, null);

    // Host closes room -> clears cookie, broadcasts room_closed, subsequent GET/POST return 404
    const closeRes = await fetch(`${base}/api/rooms/${roomA.code}`, {
      method: 'DELETE',
      headers: { Cookie: hostCookieA },
    });
    assert.equal(closeRes.status, 200);
    assert.match(findSetCookie(closeRes.headers.getSetCookie(), 'cr_room_host'), /Max-Age=0/);
    assert.ok(mock.broadcasts.some((b) => b.topic === roomA.topic && b.event === 'room_closed'));

    const afterCloseGet = await fetch(`${base}/api/rooms/${roomA.code}`);
    assert.equal(afterCloseGet.status, 404);
    const afterCloseSpin = await fetch(`${base}/api/rooms/${roomA.code}/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookieA },
      body: '{}',
    });
    assert.equal(afterCloseSpin.status, 404);
  });

  it('forwards refresh/clear cookies, routes /api/sessions/* for Supabase users, and supports fs-backed Watch Rooms', async () => {
    const plain = await startMockedServer();
    // Unconfigured /api/supabase-auth/* returns 501
    const unconfiguredSignup = await fetch(`${plain.base}/api/supabase-auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.com', password: 'password123' }),
    });
    assert.equal(unconfiguredSignup.status, 501);

    // Watch Rooms block guests (401) and work cleanly on fs storage when Supabase Auth is configured
    const unauthRoomCreate = await fetch(`${plain.base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName: 'GuestHost', filters: { pool: 'series' } }),
    });
    assert.equal(unauthRoomCreate.status, 401);

    const fsMock = await startSupabaseMock();
    const fsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-fs-rooms-'));
    closers.push(async () => fs.rmSync(fsDir, { recursive: true, force: true }));
    const fsStore = createStorageAdapter({
      statePath: path.join(fsDir, 'state.json'),
      recommendationsPath: path.join(fsDir, 'recommendations.json'),
      sessionsDir: path.join(fsDir, 'sessions'),
    });
    const fsBacked = await startMockedServer({
      storage: fsStore,
      supabaseUrl: fsMock.url,
      supabaseSecretKey: fsMock.secretKey,
      supabasePublishableKey: fsMock.publishableKey,
    });
    const fsHostUser = fsMock.seedUser({ email: 'fs-host@example.com', password: 'strong-password-1' });
    const fsComp = await fetch(`${fsBacked.base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessToken: fsHostUser.accessToken,
        refreshToken: fsHostUser.refreshToken,
        expiresIn: 3600,
      }),
    });
    const fsSbCookie = extractCookiePair(fsComp.headers.getSetCookie(), 'cr_sb_auth');

    const fsRoomCreate = await fetch(`${fsBacked.base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: fsSbCookie },
      body: JSON.stringify({ hostName: 'LocalHost', filters: { pool: 'series' } }),
    });
    assert.equal(fsRoomCreate.status, 201);
    const fsHostCookie = extractCookiePair(fsRoomCreate.headers.getSetCookie(), 'cr_room_host');
    const fsRoom = (await fsRoomCreate.json()).room;

    const fsSpin = await fetch(`${fsBacked.base}/api/rooms/${fsRoom.code}/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: fsHostCookie },
      body: JSON.stringify({ sliceIds: ['001', '200'] }),
    });
    assert.equal(fsSpin.status, 200);
    const fsSpinData = await fsSpin.json();
    assert.ok(['tv', 'anime_series'].includes(fsSpinData.spin.selected.type));
    assert.equal(fsSpinData.spin.winnerIndex, ['001', '200'].indexOf(fsSpinData.spin.selected.id));

    // Supabase cookie refresh, tampered cookie cleanup, /api/sessions/* dual routing, & complete rate limit
    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
      loginRateLimit: { maxAttempts: 2, windowMs: 60_000 },
    });

    // Tampered cr_sb_auth clears cookie while still falling back to valid cr_session
    const regSess = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'fallback-sess', password: 'strong-password-1' }),
    });
    const sessCookie = extractCookiePair(regSess.headers.getSetCookie(), 'cr_session');
    const tamperedRes = await fetch(`${base}/api/auth/session`, {
      headers: { Cookie: `cr_sb_auth=tampered.cookie.value; ${sessCookie}` },
    });
    assert.equal(tamperedRes.status, 200);
    assert.match(findSetCookie(tamperedRes.headers.getSetCookie(), 'cr_sb_auth'), /Max-Age=0/);
    assert.equal((await tamperedRes.json()).authMode, 'session');

    // Expiring cr_sb_auth (expiresIn: 10 < 60s window) auto-refreshes and forwards Set-Cookie
    const seeded = mock.seedUser({ email: 'refresh@example.com', password: 'password123' });
    const shortComplete = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessToken: seeded.accessToken,
        refreshToken: seeded.refreshToken,
        expiresIn: 10,
      }),
    });
    const shortCookie = extractCookiePair(shortComplete.headers.getSetCookie(), 'cr_sb_auth');
    const refreshedStateRes = await fetch(`${base}/api/state`, {
      headers: { Cookie: shortCookie },
    });
    assert.equal(refreshedStateRes.status, 200);
    const refreshedSbSetCookie = findSetCookie(refreshedStateRes.headers.getSetCookie(), 'cr_sb_auth');
    assert.ok(refreshedSbSetCookie);
    assert.doesNotMatch(refreshedSbSetCookie, /Max-Age=0/);
    const rotatedCookie = extractCookiePair(refreshedStateRes.headers.getSetCookie(), 'cr_sb_auth');

    // /api/sessions/* endpoints route to user_watchlists for Supabase users
    const sessSpin = await fetch(`${base}/api/sessions/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: rotatedCookie },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(sessSpin.status, 200);
    const sessSpinData = await sessSpin.json();
    assert.equal(sessSpinData.selected.id, '001');
    assert.equal(sessSpinData.session.authProvider, 'supabase');
    assert.equal(sessSpinData.session.activeQueue.length, 1);

    const sessArch = await fetch(`${base}/api/sessions/archive-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: rotatedCookie },
      body: JSON.stringify({ id: '001', rating: 5, note: 'Rewatched' }),
    });
    assert.equal(sessArch.status, 200);
    assert.equal((await sessArch.json()).session.archived[0].rating, 5);

    // /api/supabase-auth/complete rate limits repeated bad tokens
    for (let i = 0; i < 2; i += 1) {
      assert.equal(
        (
          await fetch(`${base}/api/supabase-auth/complete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessToken: 'bad-token' }),
          })
        ).status,
        401,
      );
    }
    const complete429 = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: seeded.accessToken }),
    });
    assert.equal(complete429.status, 429);
  });

  it('reads SUPABASE_* env vars in createRuntimeHandler without leaking secrets', async () => {
    const mock = await startSupabaseMock();
    const prevEnv = {
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
      SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
      SUPABASE_KEY_PREFIX: process.env.SUPABASE_KEY_PREFIX,
    };
    process.env.SUPABASE_URL = mock.url;
    process.env.SUPABASE_SECRET_KEY = mock.secretKey;
    process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;
    process.env.SUPABASE_KEY_PREFIX = 'rt-prefix:';

    try {
      const { createRuntimeHandler } = await import('../src/server.js');
      const handler = createRuntimeHandler();
      const invoke = (req) =>
        new Promise((resolve) => {
          let status = 200;
          const res = {
            headersSent: false,
            writeHead(code) {
              status = code;
              res.headersSent = true;
            },
            end(body = '') {
              resolve({ status, body: String(body) });
            },
          };
          handler(req, res);
        });

      const cfgRes = await invoke({ method: 'GET', url: '/api/config', headers: {} });
      assert.equal(cfgRes.status, 200);
      assert.equal(cfgRes.body.includes(mock.secretKey), false);
      const cfg = JSON.parse(cfgRes.body);
      assert.equal(cfg.supabaseConfigured, true);
      assert.equal(cfg.supabaseUrl, mock.url);
      assert.equal(cfg.supabasePublishableKey, mock.publishableKey);

      const healthRes = await invoke({ method: 'GET', url: '/api/health', headers: {} });
      assert.equal(healthRes.status, 200);
      assert.equal(JSON.parse(healthRes.body).storageBackend, 'supabase');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('enforces Origin/Sec-Fetch-Site CSRF guards, prototype sanitization, URL length caps, Vercel IP trust, signup redirect allowlist, and weak SESSION_SECRET rejection', async () => {
    assert.throws(
      () =>
        createAppServer({
          catalogPath: path.resolve('underrated_recommendations.txt'),
          statePath: path.join(os.tmpdir(), 'unused-weak-secret.json'),
          publicDir: path.resolve('public'),
          authSecret: 'short-secret',
        }),
      (err) => err && err.statusCode === 500,
    );

    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
      allowedOrigins: ['https://allowed.cinema.example'],
    });
    const hostHeader = new URL(base).host;

    // Cross-site Sec-Fetch-Site and mismatched/null Origin fail with 403
    const crossFetchRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ stateless: true }),
    });
    assert.equal(crossFetchRes.status, 403);

    const evilOriginRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ stateless: true }),
    });
    assert.equal(evilOriginRes.status, 403);

    const nullOriginRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'null' },
      body: JSON.stringify({ stateless: true }),
    });
    assert.equal(nullOriginRes.status, 403);

    // Matching origin and configured allowedOrigin succeed
    const sameOriginRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://${hostHeader}` },
      body: JSON.stringify({ stateless: true }),
    });
    assert.equal(sameOriginRes.status, 200);

    const allowlistOriginRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://allowed.cinema.example' },
      body: JSON.stringify({ stateless: true }),
    });
    assert.equal(allowlistOriginRes.status, 200);

    // Oversized URL returns 414; oversized excludeIds returns 400
    assert.equal(await rawGetStatus(base, `/api/where-to-watch?id=001&pad=${'a'.repeat(2100)}`), 414);

    const hugeExcludeRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stateless: true, excludeIds: Array.from({ length: 1001 }, (_, i) => String(i)) }),
    });
    assert.equal(hugeExcludeRes.status, 400);

    // Prototype pollution payload keys are stripped cleanly without mutating Object.prototype
    const protoRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"stateless":true,"__proto__":{"polluted":true},"filters":{"constructor":{"prototype":{"polluted":true}}}}',
    });
    assert.equal(protoRes.status, 200);
    assert.equal({}.polluted, undefined);

    // Signup enforces >= 8 char password and rejects external redirectTo
    const weakSignup = await fetch(`${base}/api/supabase-auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'u@example.com', password: '1234567' }),
    });
    assert.equal(weakSignup.status, 400);

    const badRedirectSignup = await fetch(`${base}/api/supabase-auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'u@example.com',
        password: 'strong-password-8',
        redirectTo: 'https://phisher.example/steal',
      }),
    });
    assert.equal(badRedirectSignup.status, 400);

    // Vercel IP extraction prefers x-vercel-forwarded-for / x-real-ip over forged X-Forwarded-For
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      const { getClientIp } = await import('../src/server.js');
      assert.equal(
        getClientIp({
          headers: {
            'x-forwarded-for': '9.9.9.9, 8.8.8.8',
            'x-vercel-forwarded-for': '203.0.113.42, 198.51.100.1',
            'x-real-ip': '203.0.113.42',
          },
          socket: { remoteAddress: '10.0.0.1' },
        }),
        '203.0.113.42',
      );
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });

  it('enforces tiered Supabase Email gates, blocks guest app_kv mutations, fails closed without ADMIN_PIN, rate-limits rooms/catalog/where-to-watch, and minimizes health/rec metadata', async () => {
    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
      geminiMoodService: { isConfigured: () => true, recommendMoodWheel: async ({ candidates }) => ({ available: true, failed: false, reason: null, rationale: 'Ok', items: candidates.slice(0, 2) }) },
      geminiAutofillService: { isConfigured: () => true, autofillTitle: async ({ title }) => ({ available: true, found: true, failed: false, reason: null, draft: { title, year: '2024', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Drama', synopsis: 'Desc.' } }) },
      publicRateLimit: { catalogMax: 2, whereToWatchMax: 2, statelessSpinMax: 2, windowMs: 60_000 },
      roomLookupRateLimit: { maxMisses: 2, maxReads: 10, windowMs: 60_000 },
    });

    // 1. Guests cannot mutate shared app_kv state, while stateless spins stay open
    for (const [route, body] of [
      ['/api/spin', { filters: { type: 'movie' } }],
      ['/api/select', { id: '001' }],
      ['/api/restore', { id: '001' }],
      ['/api/archive-now', { id: '001' }],
      ['/api/rate', { id: '001', rating: 5 }],
    ]) {
      const res = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${route}`);
    }

    // 2. Guests (401) and Legacy Session IDs (403) are blocked from AI, recommendations, and room creation
    const regSess = await fetch(`${base}/api/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'legacy-watchlist-only', password: 'strong-password-1' }),
    });
    assert.equal(regSess.status, 201);
    const sessCookie = extractCookiePair(regSess.headers.getSetCookie(), 'cr_session');

    for (const [route, body] of [
      ['/api/mood-wheel', { mood: 'rainy cyber noir' }],
      ['/api/recommendations/autofill', { title: 'Cure' }],
      ['/api/recommendations/check-duplicate', { title: 'Cure' }],
      ['/api/recommendations', { title: 'Test Film', year: '2025', synopsis: 'Plot.' }],
      ['/api/recommendations/vote', { pendingId: 'pend-1', voterName: 'Bot' }],
      ['/api/recommendations/verify-pin', { pin: 'anything' }],
      ['/api/recommendations/sync', {}],
      ['/api/recommendations/remove', { id: '001' }],
      ['/api/rooms', { hostName: 'Bot' }],
    ]) {
      const guestRes = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(guestRes.status, 401, `Expected 401 for guest on ${route}`);

      const sessRes = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
        body: JSON.stringify(body),
      });
      assert.equal(sessRes.status, 403, `Expected 403 for legacy session on ${route}`);
    }

    // 3. Verified Supabase Email user can use gated features, while unset ADMIN_PIN fails closed (403)
    const alice = mock.seedUser({ email: 'alice@example.com', password: 'strong-password-1' });
    const completeAlice = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: alice.accessToken, refreshToken: alice.refreshToken, expiresIn: 3600 }),
    });
    const aliceCookie = extractCookiePair(completeAlice.headers.getSetCookie(), 'cr_sb_auth');

    const failClosedVerify = await fetch(`${base}/api/recommendations/verify-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ pin: '' }),
    });
    assert.equal(failClosedVerify.status, 403);

    const failClosedSync = await fetch(`${base}/api/recommendations/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: '{}',
    });
    assert.equal(failClosedSync.status, 403);

    // 4. Vote dedupe ignores caller-supplied voterName and dedupes by verified user ID
    const createRec = await fetch(`${base}/api/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ title: 'Unique Title', year: '2025', synopsis: 'Synopsis.', recommendedBy: 'Alice' }),
    });
    assert.equal(createRec.status, 201);
    const createdPayload = await createRec.json();
    assert.equal(createdPayload.accepted.voters, undefined);
    assert.equal(createdPayload.accepted.voterIds, undefined);
    const pendingId = createdPayload.accepted.pendingId;

    const aliceDupVote = await fetch(`${base}/api/recommendations/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ pendingId, voterName: 'SpoofedFriendName' }),
    });
    assert.equal(aliceDupVote.status, 200);
    assert.equal((await aliceDupVote.json()).alreadyVoted, true);

    // 5. Public metadata minimization: /healthz hides storageBackend; /api/recommendations hides retired/voters/operational flags for guests
    const hz = await (await fetch(`${base}/healthz`)).json();
    assert.equal(hz.ok, true);
    assert.equal('storageBackend' in hz, false);
    assert.equal('catalogCount' in hz, false);

    const guestRecs = await (await fetch(`${base}/api/recommendations`)).json();
    assert.equal('retired' in guestRecs, false);
    assert.equal('geminiConfigured' in guestRecs, false);
    assert.equal('adminPinRequired' in guestRecs, false);
    assert.equal(guestRecs.pending[0].voters, undefined);

    const authedRecs = await (await fetch(`${base}/api/recommendations`, { headers: { Cookie: aliceCookie } })).json();
    assert.equal(authedRecs.geminiConfigured, true);
    assert.equal(authedRecs.adminPinRequired, true);

    // 6. Rate limits on room code guessing (404 misses), /api/catalog, /api/where-to-watch, and stateless /api/spin
    for (let i = 0; i < 2; i += 1) {
      assert.equal((await fetch(`${base}/api/rooms/BAD00${i}`)).status, 404);
    }
    assert.equal((await fetch(`${base}/api/rooms/BAD009`)).status, 429);

    for (let i = 0; i < 2; i += 1) {
      assert.equal((await fetch(`${base}/api/catalog`)).status, 200);
    }
    assert.equal((await fetch(`${base}/api/catalog`)).status, 429);

    for (let i = 0; i < 2; i += 1) {
      assert.equal((await fetch(`${base}/api/where-to-watch?id=001`)).status, 200);
    }
    assert.equal((await fetch(`${base}/api/where-to-watch?id=001`)).status, 429);

    for (let i = 0; i < 2; i += 1) {
      assert.equal(
        (await fetch(`${base}/api/spin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stateless: true }),
        })).status,
        200,
      );
    }
    assert.equal(
      (await fetch(`${base}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stateless: true }),
      })).status,
      429,
    );
  });

  it('serves hardened security headers (CSP object-src none, Permissions-Policy, COOP/CORP, HSTS on HTTPS), robots.txt, and mirrored vercel.json headers', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-hdrs-'));
    closers.push(async () => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const srv = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(tmpDir, 'state.json'),
      recommendationsPath: path.join(tmpDir, 'recommendations.json'),
      sessionsDir: path.join(tmpDir, 'sessions'),
      publicDir: path.resolve('public'),
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    closers.push(async () => {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    });
    const hdrBase = `http://127.0.0.1:${srv.address().port}`;

    // Real HTML + /robots.txt + /api/config headers
    const htmlRes = await fetch(`${hdrBase}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-security-policy') || '', /object-src 'none'/);
    assert.equal(
      htmlRes.headers.get('permissions-policy'),
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    );
    assert.equal(htmlRes.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(htmlRes.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(htmlRes.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.equal(htmlRes.headers.get('strict-transport-security'), null);

    // HSTS emitted when behind trusted HTTPS proxy
    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = 'true';
    try {
      const httpsRes = await fetch(`${hdrBase}/`, {
        headers: { 'x-forwarded-proto': 'https' },
      });
      assert.equal(
        httpsRes.headers.get('strict-transport-security'),
        'max-age=63072000; includeSubDomains',
      );
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }

    const apiRes = await fetch(`${hdrBase}/api/config`);
    assert.equal(apiRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(apiRes.headers.get('cross-origin-resource-policy'), 'same-origin');

    const robotsRes = await fetch(`${hdrBase}/robots.txt`);
    assert.equal(robotsRes.status, 200);
    assert.match(robotsRes.headers.get('content-type') || '', /text\/plain/);
    const robotsTxt = await robotsRes.text();
    assert.match(robotsTxt, /Disallow:\s*\/api\//);
    assert.match(robotsTxt, /Disallow:\s*\/healthz/);

    // vercel.json mirrors static headers and API noindex
    const vercelConfig = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
    assert.ok(Array.isArray(vercelConfig.headers));
    const rootRule = vercelConfig.headers.find((r) => r.source === '/(.*)');
    assert.ok(rootRule, 'expected /(.*) header rule in vercel.json');
    const hdrMap = Object.fromEntries(rootRule.headers.map((h) => [h.key.toLowerCase(), h.value]));
    assert.match(hdrMap['content-security-policy'] || '', /https:\/\/\*\.supabase\.co wss:\/\/\*\.supabase\.co/);
    assert.match(hdrMap['content-security-policy'] || '', /object-src 'none'/);
    assert.equal(hdrMap['x-frame-options'], 'DENY');
    assert.equal(hdrMap['strict-transport-security'], 'max-age=63072000; includeSubDomains');
    assert.equal(hdrMap['cross-origin-opener-policy'], 'same-origin');
    assert.equal(hdrMap['cross-origin-resource-policy'], 'same-origin');
    const apiRule = vercelConfig.headers.find((r) => r.source === '/api/(.*)');
    assert.ok(apiRule);
    assert.ok(apiRule.headers.some((h) => h.key.toLowerCase() === 'x-robots-tag' && h.value === 'noindex, nofollow'));
  });

  it('closes duplicateStatus PII leak, Watch Room oracle/rate-limits, mood excludeIds cap, pre-parsed body cap, /api/health prod minimization, and DELETE CSRF', async () => {
    const mock = await startSupabaseMock();
    const { base } = await startMockedServer({
      supabaseUrl: mock.url,
      supabaseSecretKey: mock.secretKey,
      supabasePublishableKey: mock.publishableKey,
      geminiAutofillService: {
        isConfigured: () => true,
        autofillTitle: async () => ({
          available: true,
          found: true,
          failed: false,
          reason: null,
          draft: { title: 'Duplicate Leak Check', year: '2025', language: 'English', type: 'movie', tier: 'underrated', synopsis: 'Desc.' },
        }),
      },
      publicRateLimit: { catalogMax: 20, whereToWatchMax: 20, statelessSpinMax: 20, recommendationsMax: 2, windowMs: 60_000 },
      roomLookupRateLimit: { maxMisses: 2, maxReads: 10, windowMs: 60_000 },
    });

    const alice = mock.seedUser({ email: 'audit-alice@example.com', password: 'strong-password-1' });
    const comp = await fetch(`${base}/api/supabase-auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: alice.accessToken, refreshToken: alice.refreshToken, expiresIn: 3600 }),
    });
    const sbCookie = extractCookiePair(comp.headers.getSetCookie(), 'cr_sb_auth');

    // 1. Seed a recommendation, then verify check-duplicate & autofill strip voters/voterIds/submittedByUserId
    const postRec = await fetch(`${base}/api/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({
        title: 'Duplicate Leak Check',
        year: '2025',
        synopsis: 'Testing duplicate match sanitization.',
        recommendedBy: 'Alice',
      }),
    });
    assert.equal(postRec.status, 201);

    const dupRes = await fetch(`${base}/api/recommendations/check-duplicate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({ title: 'Duplicate Leak Check', year: '2025' }),
    });
    assert.equal(dupRes.status, 200);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.duplicateStatus.kind, 'pending');
    assert.equal(dupBody.duplicateStatus.match.voters, undefined);
    assert.equal(dupBody.duplicateStatus.match.voterIds, undefined);
    assert.equal(dupBody.duplicateStatus.match.submittedByUserId, undefined);

    const afDupRes = await fetch(`${base}/api/recommendations/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({ title: 'Duplicate Leak Check' }),
    });
    assert.equal(afDupRes.status, 200);
    const afDupBody = await afDupRes.json();
    assert.equal(afDupBody.duplicateStatus.match.voters, undefined);
    assert.equal(afDupBody.duplicateStatus.match.voterIds, undefined);
    assert.equal(afDupBody.duplicateStatus.match.submittedByUserId, undefined);

    // 2. GET /api/recommendations enforces IP rate limit
    assert.equal((await fetch(`${base}/api/recommendations`)).status, 200);
    assert.equal((await fetch(`${base}/api/recommendations`)).status, 200);
    assert.equal((await fetch(`${base}/api/recommendations`)).status, 429);

    // 3. POST /api/mood-wheel rejects >1000 excludeIds with 400
    const tooManyIds = Array.from({ length: 1001 }, (_, i) => `id-${i}`);
    const moodCapRes = await fetch(`${base}/api/mood-wheel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sbCookie },
      body: JSON.stringify({ mood: 'sci-fi mystery', excludeIds: tooManyIds }),
    });
    assert.equal(moodCapRes.status, 400);

    // 4. Missing cr_room_host cookie returns 403 even on nonexistent code (closing 404/403 oracle) and rate-limits misses -> 429;
    // DELETE also blocks cross-origin CSRF
    const csrfDel = await fetch(`${base}/api/rooms/NONEX1`, {
      method: 'DELETE',
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(csrfDel.status, 403);

    const emptyOriginPost = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: '' },
      body: JSON.stringify({ stateless: true }),
    });
    assert.equal(emptyOriginPost.status, 403);

    assert.equal((await fetch(`${base}/api/rooms/NOPE01`, { method: 'DELETE' })).status, 403);
    assert.equal(
      (await fetch(`${base}/api/rooms/NOPE02/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })).status,
      403,
    );
    assert.equal((await fetch(`${base}/api/rooms/NOPE03`, { method: 'DELETE' })).status, 429);

    // 5. GET /api/health omits storageBackend in NODE_ENV=production
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const prodHealth = await (await fetch(`${base}/api/health`)).json();
      assert.equal(prodHealth.ok, true);
      assert.equal('storageBackend' in prodHealth, false);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }

    // 6. Pre-parsed string req.body exceeding 64KB returns 413 in runtime handler
    const prevEnv = {
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
      SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
    };
    process.env.SUPABASE_URL = mock.url;
    process.env.SUPABASE_SECRET_KEY = mock.secretKey;
    process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;
    try {
      const { createRuntimeHandler } = await import('../src/server.js');
      const rtHandler = createRuntimeHandler();
      const bigStringBody = JSON.stringify({ stateless: true, pad: 'a'.repeat(70 * 1024) });
      const bigRes = await new Promise((resolve) => {
        let status = 200;
        const res = {
          headersSent: false,
          writeHead(code) { status = code; res.headersSent = true; },
          end(body = '') { resolve({ status, body: String(body) }); },
        };
        rtHandler(
          {
            method: 'POST',
            url: '/api/spin',
            headers: { 'content-type': 'application/json' },
            readableEnded: true,
            body: bigStringBody,
          },
          res,
        );
      });
      assert.equal(bigRes.status, 413);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
