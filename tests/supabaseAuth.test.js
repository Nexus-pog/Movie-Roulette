import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSupabaseAuthManager, MAX_COOKIE_VALUE_BYTES, parseCookies } from '../src/supabaseAuth.js';
import { createSupabaseClient } from '../src/supabaseClient.js';
import { createStorageAdapter } from '../src/storage.js';
import { addSelection, archiveNow, TWENTY_FOUR_HOURS_MS } from '../src/state.js';

const CLUSTER_SECRET = 'cluster-secret-hex-0123456789abcdef0123456789abcdef';

function createMockSupabaseClient(overrides = {}) {
  const calls = [];
  const client = {
    async authSignup(args) {
      calls.push({ method: 'authSignup', args });
      if (overrides.authSignup) return overrides.authSignup(args);
      return { user: { id: 'u-1', email: args.email }, session: null };
    },
    async authSignInPassword(args) {
      calls.push({ method: 'authSignInPassword', args });
      if (overrides.authSignInPassword) return overrides.authSignInPassword(args);
      return {
        access_token: 'access-tok-1',
        refresh_token: 'refresh-tok-1',
        expires_in: 3600,
        user: { id: 'u-1', email: args.email },
      };
    },
    async authRefreshToken(args) {
      calls.push({ method: 'authRefreshToken', args });
      if (overrides.authRefreshToken) return overrides.authRefreshToken(args);
      return {
        access_token: 'access-tok-2',
        refresh_token: 'refresh-tok-2',
        expires_in: 3600,
        user: { id: 'u-1', email: 'alice@example.com' },
      };
    },
    async authGetUser(args) {
      calls.push({ method: 'authGetUser', args });
      if (overrides.authGetUser) return overrides.authGetUser(args);
      return { id: 'u-1', email: 'alice@example.com' };
    },
    async authSignOut(args) {
      calls.push({ method: 'authSignOut', args });
      if (overrides.authSignOut) return overrides.authSignOut(args);
      return undefined;
    },
    async authUpdateUser(args) {
      calls.push({ method: 'authUpdateUser', args });
      if (overrides.authUpdateUser) return overrides.authUpdateUser(args);
      return { id: 'u-1', email: 'alice@example.com', new_email: args.email };
    },
    async authExchangePkce(args) {
      calls.push({ method: 'authExchangePkce', args });
      if (overrides.authExchangePkce) return overrides.authExchangePkce(args);
      return {
        access_token: 'oauth-acc-1',
        refresh_token: 'oauth-ref-1',
        expires_in: 3600,
        user: { id: 'u-google-1', email: 'cinema@gmail.com' },
      };
    },
    url: overrides.url || 'https://proj.supabase.co',
  };
  return { client, calls };
}

function createMockStorage(initialSecret = CLUSTER_SECRET, overrides = {}) {
  const watchlists = new Map();
  const calls = [];
  const storage = {
    async loadOrCreateAuthSecret() {
      calls.push({ method: 'loadOrCreateAuthSecret' });
      if (overrides.loadOrCreateAuthSecret) return overrides.loadOrCreateAuthSecret();
      return initialSecret;
    },
    async loadUserWatchlist(userId) {
      calls.push({ method: 'loadUserWatchlist', userId });
      if (overrides.loadUserWatchlist) return overrides.loadUserWatchlist(userId);
      const row = watchlists.get(userId);
      return row
        ? {
            activeQueue: row.state.activeQueue,
            archived: row.state.archived,
            region: row.region,
            version: row.version,
          }
        : { activeQueue: [], archived: [], region: 'US', version: 0 };
    },
    async updateUserWatchlist(userId, mutatorFn) {
      calls.push({ method: 'updateUserWatchlist', userId });
      if (overrides.updateUserWatchlist) return overrides.updateUserWatchlist(userId, mutatorFn);
      const current = watchlists.get(userId) || {
        state: { activeQueue: [], archived: [] },
        region: 'US',
        version: 0,
      };
      const outcome = await mutatorFn({
        state: structuredClone(current.state),
        region: current.region,
      });
      if (!outcome || outcome.changed === false) {
        return {
          state: outcome?.state || current.state,
          region: outcome?.region || current.region,
          changed: false,
        };
      }
      const next = {
        state: outcome.state,
        region: outcome.region || current.region,
        version: current.version + 1,
      };
      watchlists.set(userId, next);
      return {
        state: structuredClone(next.state),
        region: next.region,
        changed: true,
      };
    },
  };
  return { storage, watchlists, calls };
}

function extractCookiePair(setCookieHeader) {
  return setCookieHeader.split(';')[0];
}

function extractCookieValue(setCookieHeader) {
  const pair = extractCookiePair(setCookieHeader);
  const eqIdx = pair.indexOf('=');
  return pair.slice(eqIdx + 1);
}

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

describe('supabaseAuth manager & encrypted cr_sb_auth cookies', () => {
  it('signUp handles confirmation-required (session: null) and auto-confirm responses cleanly', async () => {
    let nowMs = 1_700_000_000_000;
    let mode = 'confirm';
    const { client, calls } = createMockSupabaseClient({
      async authSignup(args) {
        if (mode === 'confirm') {
          return { user: { id: 'u-confirm', email: args.email }, session: null };
        }
        return {
          access_token: 'signup-access-1',
          refresh_token: 'signup-refresh-1',
          expires_in: 3600,
          user: { id: 'u-auto', email: args.email },
        };
      },
    });
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      isSecureRequest: (req) => Boolean(req?.headers?.['x-forwarded-proto'] === 'https'),
      nowFn: () => nowMs,
    });

    const pending = await auth.signUp({
      email: '  Alice@Example.COM  ',
      password: 'password123',
      redirectTo: 'https://app.example.com/',
    });
    assert.deepEqual(pending, {
      status: 'confirmation_required',
      email: 'alice@example.com',
      user: null,
      cookieHeader: null,
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, {
      email: 'alice@example.com',
      password: 'password123',
      emailRedirectTo: 'https://app.example.com/',
    });

    mode = 'autoconfirm';
    const httpsReq = { headers: { 'x-forwarded-proto': 'https' } };
    const signedIn = await auth.signUp({
      email: 'bob@example.com',
      password: 'password123',
      req: httpsReq,
    });
    assert.equal(signedIn.status, 'signed_in');
    assert.equal(signedIn.email, 'bob@example.com');
    assert.deepEqual(signedIn.user, { id: 'u-auto', email: 'bob@example.com' });
    assert.match(
      signedIn.cookieHeader,
      /^cr_sb_auth=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000; Secure$/,
    );
  });

  it('signIn seals AES-256-GCM cookie with exact HMAC-derived key & payload and enforces MAX_COOKIE_VALUE_BYTES', async () => {
    const nowMs = 1_700_000_000_000;
    let oversized = false;
    const { client } = createMockSupabaseClient({
      async authSignInPassword({ email }) {
        return {
          access_token: oversized ? 'a'.repeat(MAX_COOKIE_VALUE_BYTES + 200) : 'acc-login-1',
          refresh_token: 'ref-login-1',
          expires_in: 1800,
          user: { id: 'user-42', email },
        };
      },
    });
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      isSecureRequest: () => false,
      nowFn: () => nowMs,
    });

    const res = await auth.signIn({ email: 'Cinephile@Example.com', password: 'secret' });
    assert.deepEqual(res.user, { id: 'user-42', email: 'cinephile@example.com' });
    assert.match(
      res.cookieHeader,
      /^cr_sb_auth=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/,
    );

    // Independently decrypt the sealed cookie using the exact specified key derivation & payload format
    const sealedValue = extractCookieValue(res.cookieHeader);
    const [ivB64, tagB64, ctB64] = sealedValue.split('.');
    const expectedKey = crypto
      .createHmac('sha256', CLUSTER_SECRET)
      .update('cinema-roulette-sb-cookie-v1')
      .digest();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      expectedKey,
      Buffer.from(ivB64, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ctB64, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    assert.deepEqual(JSON.parse(plaintext), {
      a: 'acc-login-1',
      r: 'ref-login-1',
      e: nowMs + 1800 * 1000,
      u: 'user-42',
      m: 'cinephile@example.com',
    });

    oversized = true;
    await assert.rejects(
      () => auth.signIn({ email: 'cinephile@example.com', password: 'secret' }),
      (err) => err instanceof Error && err.statusCode >= 400,
    );
  });

  it('completeFromTokens verifies accessToken server-side via authGetUser and rejects invalid tokens with 401', async () => {
    const nowMs = 1_700_000_000_000;
    let mode = 'valid-direct';
    const { client, calls } = createMockSupabaseClient({
      async authGetUser({ accessToken }) {
        if (mode === 'valid-direct') {
          return { id: 'u-99', email: 'Verified@Example.com' };
        }
        if (mode === 'valid-nested') {
          return { user: { id: 'u-100', email: 'nested@example.com' } };
        }
        if (mode === 'invalid-400') {
          throw makeHttpError(400, `Bad JWT: ${accessToken}`);
        }
        if (mode === 'invalid-401') {
          throw makeHttpError(401, 'Invalid token');
        }
        if (mode === 'outage-503') {
          throw makeHttpError(503, 'Supabase upstream error');
        }
        return {};
      },
    });
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      isSecureRequest: (req) => Boolean(req?.secure),
      nowFn: () => nowMs,
    });

    const completed = await auth.completeFromTokens({
      accessToken: 'hash-access-1',
      refreshToken: 'hash-refresh-1',
      expiresIn: 3600,
      req: { secure: true },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'authGetUser');
    assert.deepEqual(calls[0].args, { accessToken: 'hash-access-1' });
    assert.deepEqual(completed.user, { id: 'u-99', email: 'verified@example.com' });
    assert.match(completed.cookieHeader, /; Secure$/);

    mode = 'valid-nested';
    const nested = await auth.completeFromTokens({
      accessToken: 'hash-access-2',
      refreshToken: 'hash-refresh-2',
      expiresIn: '7200',
    });
    assert.deepEqual(nested.user, { id: 'u-100', email: 'nested@example.com' });

    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: '', refreshToken: 'r', expiresIn: 3600 }),
      (err) => err && err.statusCode === 401,
    );

    mode = 'invalid-400';
    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: 'bad-jwt', refreshToken: 'r', expiresIn: 3600 }),
      (err) => err && err.statusCode === 401,
    );

    mode = 'invalid-401';
    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: 'expired-jwt', refreshToken: 'r', expiresIn: 3600 }),
      (err) => err && err.statusCode === 401,
    );

    mode = 'empty';
    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: 'weird-jwt', refreshToken: 'r', expiresIn: 3600 }),
      (err) => err && err.statusCode === 401,
    );

    mode = 'outage-503';
    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: 'valid-jwt', refreshToken: 'r', expiresIn: 3600 }),
      (err) => err && err.statusCode === 503,
    );
  });

  it('resolveAuthFromRequest decrypts without network calls, auto-refreshes within 60s, clears tampered/rejected cookies, and propagates 503', async () => {
    let nowMs = 1_700_000_000_000;
    let refreshMode = 'ok';
    const { client, calls } = createMockSupabaseClient({
      async authSignInPassword({ email }) {
        return {
          access_token: 'acc-initial',
          refresh_token: 'ref-initial',
          expires_in: 120,
          user: { id: 'u-7', email },
        };
      },
      async authRefreshToken({ refreshToken }) {
        if (refreshMode === 'rejected-401') {
          throw makeHttpError(401, 'Invalid Refresh Token');
        }
        if (refreshMode === 'rejected-400') {
          throw makeHttpError(400, `Refresh Token Not Found: ${refreshToken}`);
        }
        if (refreshMode === 'outage-503') {
          throw makeHttpError(503, 'Supabase timeout');
        }
        return {
          access_token: 'acc-refreshed',
          refresh_token: 'ref-refreshed',
          expires_in: 3600,
          user: { id: 'u-7', email: 'maya@example.com' },
        };
      },
    });
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      isSecureRequest: (req) => Boolean(req?.headers?.['x-forwarded-proto'] === 'https'),
      nowFn: () => nowMs,
    });

    // Missing cookie -> unauthenticated, no clear header, no network calls
    const noCookieRes = await auth.resolveAuthFromRequest({ headers: {} });
    assert.deepEqual(noCookieRes, {
      authenticated: false,
      user: null,
      refreshCookieHeader: null,
      clearedCookieHeader: null,
    });
    assert.equal(calls.length, 0);

    const { cookieHeader } = await auth.signIn({ email: 'maya@example.com', password: 'password123' });
    const cookiePair = extractCookiePair(cookieHeader);
    const callCountAfterLogin = calls.length;

    // Outside 60s refresh window (60_001ms remaining) -> zero network calls
    nowMs = 1_700_000_000_000 + 59_999;
    const validRes = await auth.resolveAuthFromRequest({
      headers: { cookie: `other=1; ${cookiePair}` },
    });
    assert.deepEqual(validRes, {
      authenticated: true,
      user: { id: 'u-7', email: 'maya@example.com' },
      refreshCookieHeader: null,
      clearedCookieHeader: null,
    });
    assert.equal(calls.length, callCountAfterLogin);

    // Tampered cookie -> clears cleanly with zero network calls
    const tamperedPair = `${cookiePair.slice(0, -4)}AAAA`;
    const tamperedRes = await auth.resolveAuthFromRequest({
      headers: { cookie: tamperedPair, 'x-forwarded-proto': 'https' },
    });
    assert.equal(tamperedRes.authenticated, false);
    assert.equal(tamperedRes.user, null);
    assert.equal(tamperedRes.refreshCookieHeader, null);
    assert.equal(
      tamperedRes.clearedCookieHeader,
      'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure',
    );
    assert.equal(calls.length, callCountAfterLogin);

    // Corrupted malformed cookie -> clears cleanly
    const corruptRes = await auth.resolveAuthFromRequest({
      headers: { cookie: 'cr_sb_auth=not-a-valid-token' },
    });
    assert.equal(corruptRes.authenticated, false);
    assert.equal(corruptRes.user, null);
    assert.equal(
      corruptRes.clearedCookieHeader,
      'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    );

    // Exactly at 60s before expiry (nowMs === expiresAtMs - 60_000) -> auto-refreshes!
    nowMs = 1_700_000_000_000 + 60_000;
    const refreshedRes = await auth.resolveAuthFromRequest({
      headers: { cookie: cookiePair },
    });
    assert.equal(refreshedRes.authenticated, true);
    assert.deepEqual(refreshedRes.user, { id: 'u-7', email: 'maya@example.com' });
    assert.equal(refreshedRes.clearedCookieHeader, null);
    assert.match(refreshedRes.refreshCookieHeader, /^cr_sb_auth=.+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/);
    assert.equal(calls.length, callCountAfterLogin + 1);
    assert.equal(calls[calls.length - 1].method, 'authRefreshToken');
    assert.deepEqual(calls[calls.length - 1].args, { refreshToken: 'ref-initial' });

    // Refreshed cookie works immediately with zero further network calls
    const refreshedPair = extractCookiePair(refreshedRes.refreshCookieHeader);
    const afterRefreshRes = await auth.resolveAuthFromRequest({
      headers: { cookie: refreshedPair },
    });
    assert.equal(afterRefreshRes.authenticated, true);
    assert.equal(afterRefreshRes.refreshCookieHeader, null);
    assert.equal(calls.length, callCountAfterLogin + 1);

    // Rejected refresh token (401 and 400) -> clears cookie and downgrades cleanly
    refreshMode = 'rejected-401';
    const rejected401 = await auth.resolveAuthFromRequest({ headers: { cookie: cookiePair } });
    assert.deepEqual(rejected401, {
      authenticated: false,
      user: null,
      refreshCookieHeader: null,
      clearedCookieHeader: 'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    });

    refreshMode = 'rejected-400';
    const rejected400 = await auth.resolveAuthFromRequest({ headers: { cookie: cookiePair } });
    assert.deepEqual(rejected400, {
      authenticated: false,
      user: null,
      refreshCookieHeader: null,
      clearedCookieHeader: 'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    });

    // Upstream 503 outage -> propagates 503 rather than clearing cookie
    refreshMode = 'outage-503';
    await assert.rejects(
      () => auth.resolveAuthFromRequest({ headers: { cookie: cookiePair } }),
      (err) => err && err.statusCode === 503,
    );
  });

  it('signOut invokes authSignOut best-effort and returns Max-Age=0 cookie header', async () => {
    let failSignOut = false;
    const { client, calls } = createMockSupabaseClient({
      async authSignOut() {
        if (failSignOut) {
          throw makeHttpError(503, 'Supabase logout down');
        }
      },
    });
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      isSecureRequest: (req) => Boolean(req?.headers?.['x-forwarded-proto'] === 'https'),
    });

    const { cookieHeader } = await auth.signIn({ email: 'a@b.com', password: 'password123' });
    const cookiePair = extractCookiePair(cookieHeader);

    const out1 = await auth.signOut({ headers: { cookie: cookiePair } });
    assert.equal(out1.clearedCookieHeader, 'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    const signOutCalls = calls.filter((c) => c.method === 'authSignOut');
    assert.equal(signOutCalls.length, 1);
    assert.deepEqual(signOutCalls[0].args, { accessToken: 'access-tok-1' });

    // Best-effort even if upstream logout errors or request is HTTPS with tampered cookie
    failSignOut = true;
    const out2 = await auth.signOut({
      headers: { cookie: cookiePair, 'x-forwarded-proto': 'https' },
    });
    assert.equal(
      out2.clearedCookieHeader,
      'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure',
    );

    const out3 = await auth.signOut({ headers: { cookie: 'cr_sb_auth=tampered' } });
    assert.equal(out3.clearedCookieHeader, 'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  });

  it('validates email format and password length >= 6 with 400 errors before calling Supabase', async () => {
    const { client, calls } = createMockSupabaseClient();
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({ supabaseClient: client, storage });

    for (const badEmail of ['', '   ', 'plainaddress', '@missing-user.com', 'user@', 'user@nodot', 'a b@c.com', null, 42]) {
      await assert.rejects(
        () => auth.signUp({ email: badEmail, password: 'password123' }),
        (err) => err && err.statusCode === 400,
        `Expected 400 on signUp for email: ${String(badEmail)}`,
      );
      await assert.rejects(
        () => auth.signIn({ email: badEmail, password: 'password123' }),
        (err) => err && err.statusCode === 400,
        `Expected 400 on signIn for email: ${String(badEmail)}`,
      );
    }

    for (const badPassword of ['', '12345', '      ', '   \t\n ', 'x'.repeat(129), null, 123456]) {
      await assert.rejects(
        () => auth.signUp({ email: 'valid@example.com', password: badPassword }),
        (err) => err && err.statusCode === 400,
        `Expected 400 on signUp for password: ${String(badPassword)}`,
      );
      await assert.rejects(
        () => auth.signIn({ email: 'valid@example.com', password: badPassword }),
        (err) => err && err.statusCode === 400,
        `Expected 400 on signIn for password: ${String(badPassword)}`,
      );
    }

    // Signup enforces >= 8 chars while signIn still supports legacy 6-7 char accounts
    for (const shortSignupPw of ['123456', '1234567']) {
      await assert.rejects(
        () => auth.signUp({ email: 'valid@example.com', password: shortSignupPw }),
        (err) => err && err.statusCode === 400,
      );
    }

    // Signup rejects external, credentialed, or non-http(s) redirectTo URLs
    for (const badRedirect of [
      'javascript:alert(1)',
      'https://user:pass@app.example.com/',
      'https://evil.example/steal',
    ]) {
      await assert.rejects(
        () =>
          auth.signUp({
            email: 'valid@example.com',
            password: 'password123',
            redirectTo: badRedirect,
            req: { headers: { host: 'app.example.com', 'x-forwarded-proto': 'https' } },
          }),
        (err) => err && err.statusCode === 400,
      );
    }

    assert.equal(calls.length, 0);

    // Exactly 6 chars (including meaningful outer whitespace around non-whitespace) passes on signIn
    const valid6 = await auth.signIn({ email: 'valid@example.com', password: ' abc1 ' });
    assert.equal(valid6.user.email, 'valid@example.com');
    assert.equal(calls.length, 1);
  });

  it('loadUserState and mutateUserState delegate to storage with parseStateObject and reconcileExpired', async () => {
    let nowMs = 1_700_000_000_000;
    const { client } = createMockSupabaseClient();
    const { storage, watchlists, calls } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      nowFn: () => nowMs,
    });

    const userId = '11111111-1111-4111-8111-111111111111';

    // Fresh user returns normalized empty state and US region without writing
    const initial = await auth.loadUserState(userId);
    assert.deepEqual(initial, {
      state: { activeQueue: [], archived: [] },
      region: 'US',
    });
    assert.equal(calls.some((c) => c.method === 'updateUserWatchlist'), false);

    // Mutate state + region
    const added = await auth.mutateUserState(userId, ({ state }) => ({
      state: addSelection(state, '042', nowMs),
      region: 'gb',
      changed: true,
    }));
    assert.equal(added.changed, true);
    assert.equal(added.region, 'GB');
    assert.equal(added.state.activeQueue.length, 1);
    assert.equal(added.state.activeQueue[0].id, '042');
    assert.equal(added.state.activeQueue[0].expiresAt, nowMs + TWENTY_FOUR_HOURS_MS);

    // No-op mutation returns changed: false
    const noop = await auth.mutateUserState(userId, ({ state, region }) => ({
      state,
      region,
      changed: false,
    }));
    assert.equal(noop.changed, false);
    assert.equal(noop.state.activeQueue.length, 1);

    // Advance past 24h -> loadUserState reconciles expired items via reconcileExpired
    nowMs += TWENTY_FOUR_HOURS_MS + 1000;
    const reconciledOnLoad = await auth.loadUserState(userId);
    assert.equal(reconciledOnLoad.region, 'GB');
    assert.equal(reconciledOnLoad.state.activeQueue.length, 0);
    assert.equal(reconciledOnLoad.state.archived.length, 1);
    assert.equal(reconciledOnLoad.state.archived[0].id, '042');
    assert.equal(reconciledOnLoad.state.archived[0].archivedReason, 'expired_24h');
    assert.equal(watchlists.get(userId).state.archived[0].id, '042');

    // Corrupt stored entry + region is normalized cleanly and another selection archived manually
    watchlists.set(userId, {
      state: {
        activeQueue: [
          { id: '099', selectedAt: nowMs - TWENTY_FOUR_HOURS_MS - 1, expiresAt: nowMs - 1 },
          { bad: true },
        ],
        archived: [{ id: '042', selectedAt: 1, expiredAt: 2, rating: 99 }],
      },
      region: 'invalid',
      version: 5,
    });

    const mutatedAfterCorrupt = await auth.mutateUserState(userId, ({ state, region }) => ({
      state: archiveNow(state, '105', nowMs, { rating: 5, note: 'Masterpiece' }),
      region,
      changed: true,
    }));
    assert.equal(mutatedAfterCorrupt.changed, true);
    assert.equal(mutatedAfterCorrupt.region, 'US');
    assert.deepEqual(mutatedAfterCorrupt.state.activeQueue, []);
    assert.equal(
      mutatedAfterCorrupt.state.archived.some((x) => x.id === '099' && x.archivedReason === 'expired_24h'),
      true,
    );
    assert.equal(
      mutatedAfterCorrupt.state.archived.some((x) => x.id === '105' && x.rating === 5),
      true,
    );
    const old042 = mutatedAfterCorrupt.state.archived.find((x) => x.id === '042');
    assert.equal(old042.rating, undefined);

    await assert.rejects(
      () => auth.loadUserState('  '),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => auth.mutateUserState('', ({ state, region }) => ({ state, region, changed: false })),
      (err) => err && err.statusCode === 400,
    );
  });

  it('parseCookies extracts cookie key/value pairs safely', () => {
    assert.deepEqual(parseCookies('foo=bar; cr_sb_auth=iv.tag.ct; empty='), {
      foo: 'bar',
      cr_sb_auth: 'iv.tag.ct',
      empty: '',
    });
    assert.deepEqual(parseCookies({ headers: { cookie: 'cr_sb_auth=a.b.c; foo=1=2' } }), {
      cr_sb_auth: 'a.b.c',
      foo: '1=2',
    });
    assert.deepEqual(parseCookies({ headers: {} }), {});
  });

  it('recovers from transient loadOrCreateAuthSecret 503 and clears cookies missing refreshToken on expiry', async () => {
    let nowMs = 1_700_000_000_000;
    let failSecret = true;
    const { client, calls } = createMockSupabaseClient();
    const { storage } = createMockStorage(CLUSTER_SECRET, {
      async loadOrCreateAuthSecret() {
        if (failSecret) {
          throw makeHttpError(503, 'Temporary KV outage');
        }
        return CLUSTER_SECRET;
      },
    });
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      nowFn: () => nowMs,
    });

    assert.equal(
      auth.buildClearCookieHeader({ headers: {} }),
      'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    );

    // Transient secret outage propagates 503 during completeFromTokens and recovers on retry
    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: 'tok-1', refreshToken: '', expiresIn: 120 }),
      (err) => err && err.statusCode === 503,
    );
    failSecret = false;
    const { cookieHeader } = await auth.completeFromTokens({
      accessToken: 'tok-1',
      refreshToken: '',
      expiresIn: 120,
    });
    const cookiePair = extractCookiePair(cookieHeader);

    // Once inside 60s refresh window with empty refreshToken, downgrades cleanly without network call
    nowMs += 60_000;
    const countBefore = calls.length;
    const expiredNoRefresh = await auth.resolveAuthFromRequest({ headers: { cookie: cookiePair } });
    assert.deepEqual(expiredNoRefresh, {
      authenticated: false,
      user: null,
      refreshCookieHeader: null,
      clearedCookieHeader: 'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    });
    assert.equal(calls.length, countBefore);
  });

  it('clamps completeFromTokens expiresIn to 24h, rejects invalid/non-positive TTLs safely, and enforces JWT exp', async () => {
    let nowMs = 1_700_000_000_000;
    function makeJwt(payload) {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      return `${header}.${body}.sig`;
    }
    function decryptCookiePayload(cookieHeader) {
      const sealedValue = extractCookieValue(cookieHeader);
      const [ivB64, tagB64, ctB64] = sealedValue.split('.');
      const expectedKey = crypto
        .createHmac('sha256', CLUSTER_SECRET)
        .update('cinema-roulette-sb-cookie-v1')
        .digest();
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        expectedKey,
        Buffer.from(ivB64, 'base64url'),
      );
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(ctB64, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
      return JSON.parse(plaintext);
    }

    const { client } = createMockSupabaseClient();
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      nowFn: () => nowMs,
    });

    // Oversized expiresIn (30 days) clamps down to 86_400s (24h)
    const clamped = await auth.completeFromTokens({
      accessToken: 'hash-access-oversized',
      refreshToken: 'ref-1',
      expiresIn: 2_592_000,
    });
    assert.equal(decryptCookiePayload(clamped.cookieHeader).e, nowMs + 86_400 * 1000);

    // Whitespace / <= 0 / non-finite values fall back safely to DEFAULT_EXPIRES_IN_SECONDS (3600s)
    for (const badExpiresIn of ['   ', '-5', -5, 0, '0', NaN, Infinity]) {
      const res = await auth.completeFromTokens({
        accessToken: 'hash-access-fallback',
        refreshToken: 'ref-1',
        expiresIn: badExpiresIn,
      });
      assert.equal(
        decryptCookiePayload(res.cookieHeader).e,
        nowMs + 3600 * 1000,
        `Expected fallback TTL for expiresIn=${String(badExpiresIn)}`,
      );
    }

    // Valid 3-part JWT with shorter exp clamps expiresAtMs downward
    const jwtShortExpSec = Math.floor(nowMs / 1000) + 900;
    const jwtShort = makeJwt({ sub: 'u-1', exp: jwtShortExpSec });
    const jwtClamped = await auth.completeFromTokens({
      accessToken: jwtShort,
      refreshToken: 'ref-jwt',
      expiresIn: 7200,
    });
    assert.equal(decryptCookiePayload(jwtClamped.cookieHeader).e, jwtShortExpSec * 1000);

    // 3-part JWT with exp <= nowFn() throws 401
    const jwtExpiredNow = makeJwt({ sub: 'u-1', exp: Math.floor(nowMs / 1000) });
    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: jwtExpiredNow, refreshToken: 'ref-jwt', expiresIn: 3600 }),
      (err) => err && err.statusCode === 401,
    );
    const jwtExpiredPast = makeJwt({ sub: 'u-1', exp: Math.floor(nowMs / 1000) - 30 });
    await assert.rejects(
      () => auth.completeFromTokens({ accessToken: jwtExpiredPast, refreshToken: 'ref-jwt', expiresIn: 3600 }),
      (err) => err && err.statusCode === 401,
    );
  });

  it('integrates end-to-end with real createSupabaseClient and createStorageAdapter (and propagates 501 on fs)', async () => {
    let nowMs = 1_700_000_000_000;
    const kvRows = new Map();
    const watchlistRows = new Map();

    const fetchImpl = async (rawUrl, init = {}) => {
      const url = new URL(String(rawUrl));
      const method = (init.method || 'GET').toUpperCase();
      const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : null;

      if (url.pathname === '/auth/v1/signup') {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              user: { id: 'sb-user-1', email: body.email },
              session: {
                access_token: 'sb-acc-1',
                refresh_token: 'sb-ref-1',
                expires_in: 90,
                user: { id: 'sb-user-1', email: body.email },
              },
            }),
        };
      }
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              access_token: 'sb-acc-2',
              refresh_token: 'sb-ref-2',
              expires_in: 3600,
              user: { id: 'sb-user-1', email: 'director@example.com' },
            }),
        };
      }
      if (url.pathname === '/auth/v1/logout') {
        return { ok: true, status: 204, text: async () => '' };
      }
      if (url.pathname === '/rest/v1/app_kv') {
        if (method === 'GET') {
          const key = (url.searchParams.get('key') || '').replace(/^eq\./, '');
          const row = kvRows.get(key);
          return { ok: true, status: 200, text: async () => JSON.stringify(row ? [row] : []) };
        }
        if (method === 'POST') {
          const row = { key: body.key, value: body.value, version: body.version ?? 1 };
          if (!kvRows.has(row.key)) {
            kvRows.set(row.key, row);
            return { ok: true, status: 201, text: async () => JSON.stringify([row]) };
          }
          return { ok: true, status: 201, text: async () => JSON.stringify([]) };
        }
      }
      if (url.pathname === '/rest/v1/user_watchlists') {
        if (method === 'GET') {
          const uid = (url.searchParams.get('user_id') || '').replace(/^eq\./, '');
          const row = watchlistRows.get(uid);
          return { ok: true, status: 200, text: async () => JSON.stringify(row ? [row] : []) };
        }
        if (method === 'POST') {
          const row = {
            user_id: body.user_id,
            state: body.state,
            region: body.region,
            version: body.version ?? 1,
          };
          watchlistRows.set(row.user_id, row);
          return { ok: true, status: 201, text: async () => JSON.stringify([row]) };
        }
        if (method === 'PATCH') {
          const uid = (url.searchParams.get('user_id') || '').replace(/^eq\./, '');
          const existing = watchlistRows.get(uid);
          if (!existing) {
            return { ok: true, status: 200, text: async () => JSON.stringify([]) };
          }
          const next = {
            user_id: uid,
            state: body.state,
            region: body.region,
            version: body.version,
          };
          watchlistRows.set(uid, next);
          return { ok: true, status: 200, text: async () => JSON.stringify([next]) };
        }
      }
      return { ok: false, status: 404, text: async () => JSON.stringify({ message: 'not found' }) };
    };

    const supabaseClient = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_int',
      publishableKey: 'sb_publishable_int',
      fetchImpl,
    });
    const storage = createStorageAdapter({ supabaseClient, supabaseKeyPrefix: 'int:' });
    const auth = createSupabaseAuthManager({
      supabaseClient,
      storage,
      nowFn: () => nowMs,
    });

    const signed = await auth.signUp({ email: 'director@example.com', password: 'password123' });
    assert.equal(signed.status, 'signed_in');
    assert.equal(kvRows.has('int:auth-secret'), true);

    nowMs += 40_000; // 50s remaining -> triggers refresh
    const resolved = await auth.resolveAuthFromRequest({
      headers: { cookie: extractCookiePair(signed.cookieHeader) },
    });
    assert.equal(resolved.authenticated, true);
    assert.match(resolved.refreshCookieHeader, /^cr_sb_auth=/);

    const mutated = await auth.mutateUserState(signed.user.id, ({ state }) => ({
      state: addSelection(state, '007', nowMs),
      region: 'jp',
      changed: true,
    }));
    assert.equal(mutated.region, 'JP');
    assert.equal(mutated.state.activeQueue[0].id, '007');
    assert.deepEqual(await auth.loadUserState(signed.user.id), {
      state: mutated.state,
      region: 'JP',
    });

    const signedOut = await auth.signOut({
      headers: { cookie: extractCookiePair(resolved.refreshCookieHeader) },
    });
    assert.equal(
      signedOut.clearedCookieHeader,
      'cr_sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-sb-auth-fs-'));
    try {
      const fsStorage = createStorageAdapter({
        statePath: path.join(tmpDir, 'state.json'),
        recommendationsPath: path.join(tmpDir, 'recs.json'),
        sessionsDir: path.join(tmpDir, 'sessions'),
      });
      const fsAuth = createSupabaseAuthManager({ supabaseClient, storage: fsStorage });
      await assert.rejects(
        () => fsAuth.loadUserState('sb-user-1'),
        (err) => err && err.statusCode === 501,
      );
      await assert.rejects(
        () => fsAuth.mutateUserState('sb-user-1', ({ state, region }) => ({ state, region, changed: false })),
        (err) => err && err.statusCode === 501,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('locks redirectTo to configured ALLOWED_ORIGINS even with forged X-Forwarded-Host and fails closed on hostless requests', async () => {
    const { client } = createMockSupabaseClient();
    const { storage } = createMockStorage();
    const strictAuth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      allowedRedirectOrigins: ['https://app.example.com'],
      deriveRequestOrigin: (req) => {
        const h = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
        return h ? `https://${h}` : '';
      },
    });

    await assert.rejects(
      () =>
        strictAuth.signUp({
          email: 'user@example.com',
          password: 'password123',
          redirectTo: 'https://attacker.example/steal',
          req: { headers: { 'x-forwarded-host': 'attacker.example', host: 'attacker.example' } },
        }),
      (err) => err && err.statusCode === 400,
    );

    // Without allowedRedirectOrigins, a hostless HTTP/1.0 request cannot authorize an external https:// redirectTo
    const unconfiguredAuth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      deriveRequestOrigin: () => '',
    });
    await assert.rejects(
      () =>
        unconfiguredAuth.signUp({
          email: 'user@example.com',
          password: 'password123',
          redirectTo: 'https://attacker.example/steal',
          req: { headers: {} },
        }),
      (err) => err && err.statusCode === 400,
    );
  });

  it('supports updateEmail confirmation_required, immediate email update, refresh retry, and guards', async () => {
    let nowMs = 1_700_000_000_000;
    const updateCalls = [];
    let refreshCalls = 0;
    let upstreamMode = 'pending';
    const { client, calls } = createMockSupabaseClient({
      authSignInPassword: async ({ email }) => ({
        access_token: 'access-tok-1',
        refresh_token: 'refresh-tok-1',
        expires_in: 3600,
        user: { id: 'user-1', email },
      }),
      authUpdateUser: async (payload) => {
        updateCalls.push(payload);
        if (upstreamMode === 'unauthorized_once') {
          upstreamMode = 'immediate';
          const err = new Error('JWT expired');
          err.statusCode = 401;
          throw err;
        }
        if (upstreamMode === 'pending') {
          return {
            id: 'user-1',
            email: 'old@example.com',
            new_email: payload.email,
          };
        }
        return {
          id: 'user-1',
          email: payload.email,
        };
      },
      authRefreshToken: async () => {
        refreshCalls += 1;
        return {
          access_token: 'fresh-access-after-401',
          refresh_token: 'fresh-refresh-after-401',
          expires_in: 3600,
          user: { id: 'user-1', email: 'old@example.com' },
        };
      },
    });
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      allowedRedirectOrigins: ['https://app.example.com'],
      nowFn: () => nowMs,
    });

    // Unauthenticated rejected cleanly with 401
    await assert.rejects(
      () => auth.updateEmail({ req: { headers: {} }, email: 'new@example.com' }),
      (err) => err && err.statusCode === 401,
    );

    const signed = await auth.signIn({ email: 'old@example.com', password: 'password123' });
    const reqWithCookie = { headers: { cookie: extractCookiePair(signed.cookieHeader) } };

    // Invalid email / unchanged email / disallowed redirect rejected with 400
    await assert.rejects(
      () => auth.updateEmail({ req: reqWithCookie, email: 'not-an-email' }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => auth.updateEmail({ req: reqWithCookie, email: 'OLD@example.com' }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () =>
        auth.updateEmail({
          req: reqWithCookie,
          email: 'new@example.com',
          redirectTo: 'https://evil.example/phish',
        }),
      (err) => err && err.statusCode === 400,
    );

    // 1. Confirmation-required response keeps current user email until confirmed
    const pendingRes = await auth.updateEmail({
      req: reqWithCookie,
      email: 'Next@Example.com',
      redirectTo: 'https://app.example.com/',
    });
    assert.equal(pendingRes.status, 'confirmation_required');
    assert.equal(pendingRes.email, 'old@example.com');
    assert.equal(pendingRes.pendingEmail, 'next@example.com');
    assert.equal(updateCalls[0].emailRedirectTo, 'https://app.example.com/');

    // 2. Upstream 401 refreshes once and retries immediate update -> returns re-sealed cr_sb_auth cookie with new email
    upstreamMode = 'unauthorized_once';
    const updatedRes = await auth.updateEmail({
      req: reqWithCookie,
      email: 'updated@example.com',
      redirectTo: 'https://app.example.com/',
    });
    assert.equal(refreshCalls, 1);
    assert.equal(updatedRes.status, 'updated');
    assert.equal(updatedRes.email, 'updated@example.com');
    assert.equal(updatedRes.user.email, 'updated@example.com');
    assert.match(updatedRes.cookieHeader, /^cr_sb_auth=/);
    assert.ok(calls.some((c) => c.method === 'authUpdateUser' && c.args?.accessToken === 'fresh-access-after-401'));

    const resolvedAfterUpdate = await auth.resolveAuthFromRequest({
      headers: { cookie: extractCookiePair(updatedRes.cookieHeader) },
    });
    assert.equal(resolvedAfterUpdate.authenticated, true);
    assert.equal(resolvedAfterUpdate.user.email, 'updated@example.com');
  });

  it('starts and completes Google OAuth PKCE flow with encrypted HttpOnly cr_sb_pkce cookie', async () => {
    let nowMs = 1_700_000_000_000;
    const { client, calls } = createMockSupabaseClient({ url: 'https://proj.supabase.co' });
    const { storage } = createMockStorage();
    const auth = createSupabaseAuthManager({
      supabaseClient: client,
      storage,
      allowedRedirectOrigins: ['https://app.example.com'],
      nowFn: () => nowMs,
    });

    await assert.rejects(
      () => auth.startGoogleOAuth({ redirectTo: 'https://evil.example/steal', req: { headers: {} } }),
      (err) => err && err.statusCode === 400,
    );

    const started = await auth.startGoogleOAuth({
      redirectTo: 'https://app.example.com/',
      req: { headers: {} },
    });
    const authorizeUrl = new URL(started.authorizeUrl);
    assert.equal(authorizeUrl.origin, 'https://proj.supabase.co');
    assert.equal(authorizeUrl.pathname, '/auth/v1/authorize');
    assert.equal(authorizeUrl.searchParams.get('provider'), 'google');
    assert.equal(authorizeUrl.searchParams.get('redirect_to'), 'https://app.example.com/');
    assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 's256');
    assert.equal(authorizeUrl.searchParams.get('prompt'), 'select_account');
    const codeChallenge = authorizeUrl.searchParams.get('code_challenge');
    assert.ok(codeChallenge && codeChallenge.length >= 43);
    assert.match(started.pkceCookieHeader, /^cr_sb_pkce=.*; HttpOnly; SameSite=Lax; Path=\/; Max-Age=600/);

    const pkceCookiePair = extractCookiePair(started.pkceCookieHeader);

    await assert.rejects(
      () => auth.completeOAuthCode({ code: 'auth-code-1', req: { headers: {} } }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => auth.completeOAuthCode({ code: 'auth-code-1', req: { headers: { cookie: 'cr_sb_pkce=bad.tampered.cookie' } } }),
      (err) => err && err.statusCode === 400 && /Max-Age=0/.test(err.clearPkceCookieHeader || ''),
    );

    const completed = await auth.completeOAuthCode({
      code: 'auth-code-1',
      req: { headers: { cookie: pkceCookiePair } },
    });
    assert.equal(completed.user.email, 'cinema@gmail.com');
    assert.match(completed.cookieHeader, /^cr_sb_auth=/);
    assert.match(completed.clearPkceCookieHeader, /^cr_sb_pkce=; .*Max-Age=0/);
    const exchangeCall = calls.find((c) => c.method === 'authExchangePkce');
    assert.ok(exchangeCall);
    assert.equal(exchangeCall.args.authCode, 'auth-code-1');
    const recomputedChallenge = crypto
      .createHash('sha256')
      .update(exchangeCall.args.codeVerifier)
      .digest('base64url');
    assert.equal(recomputedChallenge, codeChallenge);

    nowMs += 601_000;
    await assert.rejects(
      () => auth.completeOAuthCode({ code: 'auth-code-2', req: { headers: { cookie: pkceCookiePair } } }),
      (err) => err && err.statusCode === 400 && /Max-Age=0/.test(err.clearPkceCookieHeader || ''),
    );
  });
});
