import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.js';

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
