import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAppServer, loadLocalEnvFile, resolveRuntimeDataDir } from '../src/server.js';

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
    const publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Test</title>', 'utf8');

    server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath,
      publicDir,
      ...extraOptions,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return { base: `http://127.0.0.1:${port}`, statePath, tmpDir };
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
    assert.equal(spinData.state.activeQueue[0].id, spinData.selected.id);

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

  it('supports multi-pool filtering via types and tiers arrays', async () => {
    const { base } = await startTestServer();
    const spinRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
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
      body: JSON.stringify({ filters: { types: [], tiers: ['underrated', 'essential'] } }),
    });
    assert.equal(emptyTypesRes.status, 400);
  });

  it('returns 400 when eligible pool is empty, body is null/invalid, or filters invalid', async () => {
    const { base } = await startTestServer();
    const emptyRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: { search: 'zzz_nonexistent_title_999' } }),
    });
    assert.equal(emptyRes.status, 400);

    const badJsonRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid',
    });
    assert.equal(badJsonRes.status, 400);

    const nullBodyRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    });
    assert.equal(nullBodyRes.status, 400);

    const badFiltersRes = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: 'not-an-object' }),
    });
    assert.equal(badFiltersRes.status, 400);

    const badRestoreRes = await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '999' }),
    });
    assert.equal(badRestoreRes.status, 400);
  });

  it('excludes spun item until restored and reconciles expired 24h entries via HTTP', async () => {
    const { base, statePath } = await startTestServer();
    // Single-title filter
    const spin1 = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spin1.status, 200);
    const { selected } = await spin1.json();

    const spin2 = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spin2.status, 400);

    await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: selected.id }),
    });

    const spin3 = await fetch(`${base}/api/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: { search: 'Beyond the Infinite Two Minutes' } }),
    });
    assert.equal(spin3.status, 200);

    // Pre-seed expired entry directly on disk and verify GET /api/state reconciles it
    const past = Date.now() - 1000;
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        activeQueue: [{ id: '002', selectedAt: past - 86400000, expiresAt: past }],
        archived: [],
      }),
      'utf8',
    );
    const stateRes = await fetch(`${base}/api/state`);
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
    for (const route of ['/healthz', '/api/health']) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.catalogCount, 750);
      assert.equal(typeof data.serverNow, 'number');
    }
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
  afterEach(
    () =>
      new Promise((resolve) => {
        if (!server) return resolve();
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  );

  async function startRecServer(extraOptions = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-rec-api-'));
    const statePath = path.join(tmpDir, 'state.json');
    const recommendationsPath = path.join(tmpDir, 'recommendations.json');
    const publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Test</title>', 'utf8');

    server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath,
      recommendationsPath,
      publicDir,
      ...extraOptions,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return { base: `http://127.0.0.1:${port}`, recommendationsPath, tmpDir };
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

    const { base, recommendationsPath } = await startRecServer({
      geminiAutofillService: mockGemini,
      autofillRateLimit: { maxAttempts: 2, windowMs: 60_000 },
    });

    const initialRecRes = await fetch(`${base}/api/recommendations`);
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

    // Autofill returns draft + catalog duplicate detection and honors IP rate limit
    const af1 = await fetch(`${base}/api/recommendations/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Cure' }),
    });
    assert.equal(af1.status, 200);
    const af1Data = await af1.json();
    assert.equal(af1Data.duplicateStatus.kind, 'catalog');
    assert.equal(af1Data.duplicateStatus.match.id, '022');

    const af2 = await fetch(`${base}/api/recommendations/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Skyfall Midnight Test' }),
    });
    assert.equal(af2.status, 200);
    assert.equal((await af2.json()).duplicateStatus.kind, 'none');

    const af3 = await fetch(`${base}/api/recommendations/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Another' }),
    });
    assert.equal(af3.status, 429);

    // Accept #022 Cure + brand-new film into Pending
    const post1 = await fetch(`${base}/api/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Cure', year: '1997', synopsis: 'Duplicate' }),
    });
    assert.equal(dupRes.status, 409);

    const post2 = await fetch(`${base}/api/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      headers: { 'Content-Type': 'application/json' },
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '022' }),
    });
    assert.equal(remCatRes.status, 200);

    const remCustomRes = await fetch(`${base}/api/recommendations/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    const { base, recommendationsPath } = await startRecServer();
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
      headers: { 'Content-Type': 'application/json' },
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
    const tmpRec = path.join(os.tmpdir(), `stw-vercel-rec-${Date.now()}.json`);
    process.env.VERCEL = '1';
    process.env.DATA_DIR = '.';
    process.env.RECOMMENDATIONS_PATH = tmpRec;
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

      const postRes = await invoke({
        method: 'POST',
        url: '/api/recommendations',
        headers: { 'content-type': 'application/json' },
        readableEnded: true,
        body: {
          title: 'Serverless Accept Test',
          year: '2026',
          synopsis: 'Verifies Vercel DATA_DIR=. fallback.',
        },
      });
      assert.equal(postRes.status, 201);
    } finally {
      fs.rmSync(tmpRec, { force: true });
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      if (prevRecPath === undefined) delete process.env.RECOMMENDATIONS_PATH;
      else process.env.RECOMMENDATIONS_PATH = prevRecPath;
    }
  });

  it('supports Wave 1 decade/language filters, control-char autofill rejection, voting, unified recommended empty error, and ADMIN_PIN rate limiting', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-wave1-'));
    const server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(tmpDir, 'state.json'),
      recommendationsPath: path.join(tmpDir, 'recommendations.json'),
      sessionsDir: path.join(tmpDir, 'sessions'),
      publicDir: path.resolve('public'),
      adminPin: 'secret-pin-42',
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Unified empty-recommended error on stateful (non-stateless) /api/spin
      const statefulEmptyRecSpin = await fetch(`${base}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '\u0007\n\t' }),
      });
      assert.equal(ctrlAutofill.status, 400);

      // Submit a pending recommendation and vote on it
      const postRec = await fetch(`${base}/api/recommendations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingId: created.accepted.pendingId, voterName: 'Jordan' }),
      });
      assert.equal(vote1.status, 200);
      const vote1Data = await vote1.json();
      assert.equal(vote1Data.alreadyVoted, false);
      assert.equal(vote1Data.entry.votes, 2);

      const voteDup = await fetch(`${base}/api/recommendations/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingId: created.accepted.pendingId, voterName: 'jordan' }),
      });
      assert.equal(voteDup.status, 200);
      assert.equal((await voteDup.json()).alreadyVoted, true);

      // ADMIN_PIN metadata + verify-pin + sync/remove gating
      const getRecs = await fetch(`${base}/api/recommendations`);
      assert.equal((await getRecs.json()).adminPinRequired, true);

      // Valid PIN never increments failure limiter even across 12+ requests
      for (let i = 0; i < 12; i += 1) {
        const verifyGoodLoop = await fetch(`${base}/api/recommendations/verify-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: 'secret-pin-42' }),
        });
        assert.equal(verifyGoodLoop.status, 200);
      }

      const verifyGood = await fetch(`${base}/api/recommendations/verify-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: 'secret-pin-42' }),
      });
      assert.equal(verifyGood.status, 200);
      assert.equal((await verifyGood.json()).ok, true);

      const syncNoPin = await fetch(`${base}/api/recommendations/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(syncNoPin.status, 403);

      const syncWithPin = await fetch(`${base}/api/recommendations/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pin': 'secret-pin-42',
        },
        body: '{}',
      });
      assert.equal(syncWithPin.status, 200);
      const syncedData = await syncWithPin.json();
      const activeId = syncedData.state.active[0].id;

      // Remove requires PIN and triggers 429 after 10 failures across admin endpoints (1 used above + 9 more = 10 -> 11th returns 429)
      for (let attempt = 2; attempt <= 10; attempt += 1) {
        const badVerify = await fetch(`${base}/api/recommendations/verify-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: `wrong-${attempt}` }),
        });
        assert.equal(badVerify.status, 403);
      }
      const lockedOut = await fetch(`${base}/api/recommendations/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: activeId, pin: 'secret-pin-42' }),
      });
      assert.equal(lockedOut.status, 429);
      assert.ok(Number(lockedOut.headers.get('retry-after')) >= 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('honors RECOMMENDATION_AUTOFILL_RATE_LIMIT env var in createRuntimeHandler', async () => {
    const prevRateLimit = process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT;
    const prevRecPath = process.env.RECOMMENDATIONS_PATH;
    const tmpRec = path.join(os.tmpdir(), `stw-autofill-rl-${Date.now()}.json`);
    process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT = '1';
    process.env.RECOMMENDATIONS_PATH = tmpRec;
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

      const first = await invoke({
        method: 'POST',
        url: '/api/recommendations/autofill',
        headers: { 'content-type': 'application/json' },
        readableEnded: true,
        body: { title: 'Cure' },
      });
      assert.equal(first.status, 200);

      const second = await invoke({
        method: 'POST',
        url: '/api/recommendations/autofill',
        headers: { 'content-type': 'application/json' },
        readableEnded: true,
        body: { title: 'Pulse' },
      });
      assert.equal(second.status, 429);
    } finally {
      fs.rmSync(tmpRec, { force: true });
      if (prevRateLimit === undefined) delete process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT;
      else process.env.RECOMMENDATION_AUTOFILL_RATE_LIMIT = prevRateLimit;
      if (prevRecPath === undefined) delete process.env.RECOMMENDATIONS_PATH;
      else process.env.RECOMMENDATIONS_PATH = prevRecPath;
    }
  });

  it('serves TMDB poster CSP origin and supports POST /api/mood-wheel validation and curation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-wave2-srv-'));
    let capturedMoodInput = null;
    const server = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(tmpDir, 'state.json'),
      recommendationsPath: path.join(tmpDir, 'recommendations.json'),
      sessionsDir: path.join(tmpDir, 'sessions'),
      publicDir: path.resolve('public'),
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

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const indexRes = await fetch(`${base}/`);
      assert.equal(indexRes.status, 200);
      const csp = indexRes.headers.get('content-security-policy') || '';
      assert.match(csp, /img-src 'self' data: https:\/\/image\.tmdb\.org\b/);

      const shortMood = await fetch(`${base}/api/mood-wheel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mood: '\u0007hi' }),
      });
      assert.equal(shortMood.status, 400);

      const goodMood = await fetch(`${base}/api/mood-wheel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists state, recommendations, votes, and private sessions across instances via Upstash REST backend', async () => {
    const redisStore = new Map();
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
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result }));
    });

    await new Promise((resolve) => upstashServer.listen(0, '127.0.0.1', resolve));
    const upstashUrl = `http://127.0.0.1:${upstashServer.address().port}`;
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-upstash-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-upstash-b-'));

    const serverA = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(dirA, 'state.json'),
      recommendationsPath: path.join(dirA, 'recommendations.json'),
      sessionsDir: path.join(dirA, 'sessions'),
      publicDir: path.resolve('public'),
      upstashUrl,
      upstashToken: 'test-upstash-token',
      keyPrefix: 'stw-e2e:',
    });
    const serverB = createAppServer({
      catalogPath: path.resolve('underrated_recommendations.txt'),
      statePath: path.join(dirB, 'state.json'),
      recommendationsPath: path.join(dirB, 'recommendations.json'),
      sessionsDir: path.join(dirB, 'sessions'),
      publicDir: path.resolve('public'),
      upstashUrl,
      upstashToken: 'test-upstash-token',
      keyPrefix: 'stw-e2e:',
    });

    await new Promise((resolve) => serverA.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => serverB.listen(0, '127.0.0.1', resolve));
    const baseA = `http://127.0.0.1:${serverA.address().port}`;
    const baseB = `http://127.0.0.1:${serverB.address().port}`;

    try {
      const healthA = await (await fetch(`${baseA}/api/health`)).json();
      assert.equal(healthA.storageBackend, 'upstash');

      // Instance A mutates legacy state, recommendations, and private session
      const spinA = await fetch(`${baseA}/api/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(spinA.status, 200);
      const spunTitleId = (await spinA.json()).selected.id;

      const recA = await fetch(`${baseA}/api/recommendations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Upstash Synced Gem',
          year: '2025',
          synopsis: 'Persists across serverless instances.',
          recommendedBy: 'Sam',
        }),
      });
      assert.equal(recA.status, 201);

      const regA = await fetch(`${baseA}/api/sessions/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'cloud-club-1', password: 'password1234' }),
      });
      assert.equal(regA.status, 201);
      const cookieHeader = regA.headers.get('set-cookie').split(';')[0];

      // Instance B (separate empty local disk!) sees all persisted state AND authenticates cookie
      const stateB = await (await fetch(`${baseB}/api/state`)).json();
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
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });
});
