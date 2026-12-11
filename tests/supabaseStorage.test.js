import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseClient } from '../src/supabaseClient.js';
import { createStorageAdapter } from '../src/storage.js';

function createMockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = init.headers || {};
    const bodyText = typeof init.body === 'string' ? init.body : null;
    let bodyJson = null;
    if (bodyText) {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = null;
      }
    }
    calls.push({
      url: String(url),
      method: init.method || 'GET',
      headers,
      bodyText,
      bodyJson,
      signal: init.signal,
    });
    return handler(calls[calls.length - 1]);
  };
  return { calls, fetchImpl };
}

describe('createSupabaseClient', () => {
  it('validates url, normalizes trailing slashes, and computes realtimeWsUrl', () => {
    const httpsClient = createSupabaseClient({
      url: 'https://demo-project.supabase.co///',
      secretKey: 'sb_secret_test_123',
      publishableKey: 'sb_publishable_test_456',
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }),
    });

    assert.equal(httpsClient.url, 'https://demo-project.supabase.co');
    assert.equal(httpsClient.hasSecretKey, true);
    assert.equal(httpsClient.hasPublishableKey, true);
    assert.equal(httpsClient.realtimeWsUrl, 'wss://demo-project.supabase.co/realtime/v1/websocket');

    const upperHttpsClient = createSupabaseClient({
      url: 'HTTPS://DEMO-PROJECT.SUPABASE.CO///',
      secretKey: 'sb_secret_test_123',
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }),
    });
    assert.equal(upperHttpsClient.url, 'https://demo-project.supabase.co');
    assert.equal(upperHttpsClient.realtimeWsUrl, 'wss://demo-project.supabase.co/realtime/v1/websocket');

    for (const localUrl of [
      'http://127.0.0.1:54321/',
      'http://localhost:54321/',
      'http://[::1]:54321/',
    ]) {
      const httpClient = createSupabaseClient({
        url: localUrl,
        secretKey: 'sb_secret_local',
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }),
      });

      assert.equal(httpClient.url, localUrl.replace(/\/+$/, ''));
      assert.equal(httpClient.hasSecretKey, true);
      assert.equal(httpClient.hasPublishableKey, false);
      assert.equal(
        httpClient.realtimeWsUrl,
        `${localUrl.replace(/\/+$/, '').replace(/^http:/, 'ws:')}/realtime/v1/websocket`,
      );
    }
  });

  it('throws statusCode 500 for invalid, non-http(s), or remote plaintext http url', () => {
    for (const badUrl of [
      '',
      '   ',
      'not-a-url',
      'ftp://demo.supabase.co',
      'ws://demo.supabase.co',
      'javascript:alert(1)',
      'http://demo.supabase.co',
      'http://example.com:8080',
      'http://10.0.0.1:54321',
    ]) {
      assert.throws(
        () => createSupabaseClient({ url: badUrl, secretKey: 'sb_secret_123' }),
        (err) => err && err.statusCode === 500,
      );
    }
  });

  it('rejects auth endpoints and user-scoped REST with 500 when publishableKey is missing instead of falling back to secretKey', async () => {
    const { calls, fetchImpl } = createMockFetch(async () => ({
      ok: true,
      status: 200,
      text: async () => '{}',
    }));

    const secretOnlyClient = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_never_use_for_user_auth',
      fetchImpl,
    });

    await assert.rejects(
      () => secretOnlyClient.authSignup({ email: 'a@b.com', password: 'password123' }),
      (err) => err && err.statusCode === 500,
    );
    await assert.rejects(
      () => secretOnlyClient.authSignInPassword({ email: 'a@b.com', password: 'password123' }),
      (err) => err && err.statusCode === 500,
    );
    await assert.rejects(
      () => secretOnlyClient.authRefreshToken({ refreshToken: 'ref-1' }),
      (err) => err && err.statusCode === 500,
    );
    await assert.rejects(
      () => secretOnlyClient.authGetUser({ accessToken: 'acc-1' }),
      (err) => err && err.statusCode === 500,
    );
    await assert.rejects(
      () => secretOnlyClient.authSignOut({ accessToken: 'acc-1' }),
      (err) => err && err.statusCode === 500,
    );
    await assert.rejects(
      () => secretOnlyClient.restSelect('user_watchlists', { select: '*' }, { accessToken: 'acc-1' }),
      (err) => err && err.statusCode === 500,
    );

    assert.equal(calls.length, 0);

    // Calling option helpers with omitted args fails cleanly with supabaseError, never TypeError
    const pubOnly = createSupabaseClient({
      url: 'https://proj.supabase.co',
      publishableKey: 'sb_publishable_only',
      fetchImpl,
    });
    await assert.rejects(() => pubOnly.authRefreshToken(), (err) => err && err.statusCode === 400);
    await assert.rejects(() => pubOnly.authGetUser(), (err) => err && err.statusCode === 401);
    await assert.rejects(() => pubOnly.authSignOut(), (err) => err && err.statusCode === 401);
    await assert.rejects(() => pubOnly.broadcast(), (err) => err && err.statusCode === 500);
  });

  it('sends apikey: secretKey and NEVER sets Authorization: Bearer sb_secret_* for server REST queries', async () => {
    const { calls, fetchImpl } = createMockFetch(async (call) => {
      if (call.method === 'DELETE') {
        return { ok: true, status: 200, text: async () => JSON.stringify([{ key: 'k1' }]) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify([{ key: 'k1', value: { ok: true } }]) };
    });

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_super_secret',
      publishableKey: 'sb_publishable_pub_key',
      fetchImpl,
    });

    const selected = await client.restSelect('app_kv', { key: 'eq.k1', select: 'key,value' });
    assert.deepEqual(selected, [{ key: 'k1', value: { ok: true } }]);

    const inserted = await client.restInsert(
      'app_kv',
      { key: 'k1', value: { ok: true } },
      { prefer: 'resolution=merge-duplicates,return=representation', onConflict: 'key' },
    );
    assert.deepEqual(inserted, [{ key: 'k1', value: { ok: true } }]);

    const updated = await client.restUpdate('app_kv', { key: 'eq.k1' }, { value: { ok: false } });
    assert.deepEqual(updated, [{ key: 'k1', value: { ok: true } }]);

    const deleted = await client.restDelete('app_kv', { key: 'eq.k1' });
    assert.deepEqual(deleted, [{ key: 'k1' }]);

    assert.equal(calls.length, 4);
    for (const call of calls) {
      assert.equal(call.headers.apikey, 'sb_secret_super_secret');
      assert.equal(call.headers.Authorization, undefined);
      assert.equal(call.headers.authorization, undefined);
      assert.ok(call.signal instanceof AbortSignal);
    }

    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, 'https://proj.supabase.co/rest/v1/app_kv?key=eq.k1&select=key%2Cvalue');

    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].url, 'https://proj.supabase.co/rest/v1/app_kv?on_conflict=key');
    assert.equal(calls[1].headers.Prefer, 'resolution=merge-duplicates,return=representation');
    assert.deepEqual(calls[1].bodyJson, { key: 'k1', value: { ok: true } });

    assert.equal(calls[2].method, 'PATCH');
    assert.equal(calls[2].url, 'https://proj.supabase.co/rest/v1/app_kv?key=eq.k1');
    assert.equal(calls[2].headers.Prefer, 'return=representation');
    assert.deepEqual(calls[2].bodyJson, { value: { ok: false } });

    assert.equal(calls[3].method, 'DELETE');
    assert.equal(calls[3].url, 'https://proj.supabase.co/rest/v1/app_kv?key=eq.k1');
    assert.equal(calls[3].headers.Prefer, 'return=representation');
  });

  it('sets both apikey and Authorization Bearer for legacy eyJ... JWT secretKey', async () => {
    const legacyJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig';
    const { calls, fetchImpl } = createMockFetch(async () => ({
      ok: true,
      status: 200,
      text: async () => '[]',
    }));

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: legacyJwt,
      fetchImpl,
    });

    await client.restSelect('app_kv', { select: 'key' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.apikey, legacyJwt);
    assert.equal(calls[0].headers.Authorization, `Bearer ${legacyJwt}`);
  });

  it('uses publishableKey on apikey and only sets user accessToken in Authorization for Auth calls and user-scoped REST', async () => {
    const { calls, fetchImpl } = createMockFetch(async (call) => {
      if (call.url.includes('/auth/v1/logout')) {
        return { ok: true, status: 204, text: async () => '' };
      }
      if (call.url.includes('/rest/v1/')) {
        return { ok: true, status: 200, text: async () => JSON.stringify([{ id: 'm1' }]) };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ user: { id: 'u1', email: 'a@b.com' }, access_token: 'tok-1' }),
      };
    });

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_should_not_be_used_for_auth',
      publishableKey: 'sb_publishable_client_key',
      fetchImpl,
    });

    const signupRes = await client.authSignup({
      email: 'a@b.com',
      password: 'password123',
      emailRedirectTo: 'https://app.example.com/auth/callback',
    });
    assert.equal(signupRes.user.id, 'u1');

    await client.authSignup({ email: 'b@b.com', password: 'password123' });
    await client.authSignInPassword({ email: 'a@b.com', password: 'password123' });
    await client.authRefreshToken({ refreshToken: 'refresh-xyz' });
    const userRes = await client.authGetUser({ accessToken: 'user-jwt-1' });
    assert.equal(userRes.user.id, 'u1');

    const signOutRes = await client.authSignOut({ accessToken: 'user-jwt-1' });
    assert.equal(signOutRes, undefined);

    const rows = await client.restSelect('user_watchlists', { user_id: 'eq.u1' }, { accessToken: 'user-jwt-1' });
    assert.deepEqual(rows, [{ id: 'm1' }]);

    assert.equal(calls.length, 7);

    // authSignup (with emailRedirectTo)
    assert.equal(calls[0].method, 'POST');
    assert.equal(
      calls[0].url,
      'https://proj.supabase.co/auth/v1/signup?redirect_to=https%3A%2F%2Fapp.example.com%2Fauth%2Fcallback',
    );
    assert.equal(calls[0].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.deepEqual(calls[0].bodyJson, { email: 'a@b.com', password: 'password123' });

    // authSignup (without emailRedirectTo)
    assert.equal(calls[1].url, 'https://proj.supabase.co/auth/v1/signup');

    // authSignInPassword
    assert.equal(calls[2].method, 'POST');
    assert.equal(calls[2].url, 'https://proj.supabase.co/auth/v1/token?grant_type=password');
    assert.equal(calls[2].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[2].headers.Authorization, undefined);
    assert.deepEqual(calls[2].bodyJson, { email: 'a@b.com', password: 'password123' });

    // authRefreshToken
    assert.equal(calls[3].method, 'POST');
    assert.equal(calls[3].url, 'https://proj.supabase.co/auth/v1/token?grant_type=refresh_token');
    assert.equal(calls[3].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[3].headers.Authorization, undefined);
    assert.deepEqual(calls[3].bodyJson, { refresh_token: 'refresh-xyz' });

    // authGetUser
    assert.equal(calls[4].method, 'GET');
    assert.equal(calls[4].url, 'https://proj.supabase.co/auth/v1/user');
    assert.equal(calls[4].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[4].headers.Authorization, 'Bearer user-jwt-1');

    // authSignOut
    assert.equal(calls[5].method, 'POST');
    assert.equal(calls[5].url, 'https://proj.supabase.co/auth/v1/logout');
    assert.equal(calls[5].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[5].headers.Authorization, 'Bearer user-jwt-1');

    // user-scoped restSelect
    assert.equal(calls[6].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[6].headers.Authorization, 'Bearer user-jwt-1');
  });

  it('updates user email via authUpdateUser (PUT /auth/v1/user) with redirect_to, Bearer auth, and secret scrubbing', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const parsed = new URL(url);
      calls.push({
        url,
        pathname: parsed.pathname,
        searchParams: parsed.searchParams,
        method: init?.method || 'GET',
        headers: init?.headers || {},
        bodyJson: init?.body ? JSON.parse(init.body) : null,
      });
      if (parsed.pathname === '/auth/v1/user' && init?.method === 'PUT') {
        if (calls.length === 3) {
          return {
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ msg: 'upstream leaked sb_publishable_client_key and user-jwt-1' }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ id: 'u1', email: 'old@example.com', new_email: 'new@example.com' }),
        };
      }
      return { ok: false, status: 404, text: async () => JSON.stringify({ msg: 'not found' }) };
    };

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_never_used_here',
      publishableKey: 'sb_publishable_client_key',
      fetchImpl,
    });

    const resWithRedirect = await client.authUpdateUser({
      accessToken: 'user-jwt-1',
      email: 'new@example.com',
      emailRedirectTo: 'https://app.example.com/',
    });
    assert.equal(resWithRedirect.new_email, 'new@example.com');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(
      calls[0].url,
      'https://proj.supabase.co/auth/v1/user?redirect_to=https%3A%2F%2Fapp.example.com%2F',
    );
    assert.equal(calls[0].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[0].headers.Authorization, 'Bearer user-jwt-1');
    assert.deepEqual(calls[0].bodyJson, { email: 'new@example.com' });

    await client.authUpdateUser({
      accessToken: 'user-jwt-1',
      email: 'other@example.com',
    });
    assert.equal(calls[1].url, 'https://proj.supabase.co/auth/v1/user');

    await assert.rejects(
      () => client.authUpdateUser({ accessToken: '', email: 'new@example.com' }),
      (err) => err && err.statusCode === 401,
    );

    await assert.rejects(
      () => client.authUpdateUser({ accessToken: 'user-jwt-1', email: 'fail@example.com' }),
      (err) =>
        err &&
        err.statusCode === 503 &&
        !err.message.includes('sb_publishable_client_key') &&
        !err.message.includes('user-jwt-1'),
    );

    const secretOnlyClient = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_only',
      fetchImpl,
    });
    await assert.rejects(
      () => secretOnlyClient.authUpdateUser({ accessToken: 'user-jwt-1', email: 'new@example.com' }),
      (err) => err && err.statusCode === 500,
    );
  });

  it('exchanges OAuth PKCE codes via authExchangePkce (POST /auth/v1/token?grant_type=pkce) cleanly', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const parsed = new URL(url);
      calls.push({
        url,
        method: init?.method || 'GET',
        headers: init?.headers || {},
        bodyJson: init?.body ? JSON.parse(init.body) : null,
      });
      if (parsed.pathname === '/auth/v1/token' && parsed.searchParams.get('grant_type') === 'pkce') {
        if (calls.length === 2) {
          return {
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ msg: 'oops sb_publishable_client_key pkce-ver-1 pkce-code-1' }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              access_token: 'pkce-acc-1',
              refresh_token: 'pkce-ref-1',
              expires_in: 3600,
              user: { id: 'u-google-1', email: 'viewer@gmail.com' },
            }),
        };
      }
      return { ok: false, status: 404, text: async () => JSON.stringify({ msg: 'not found' }) };
    };

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_never_used',
      publishableKey: 'sb_publishable_client_key',
      fetchImpl,
    });

    const data = await client.authExchangePkce({ authCode: 'pkce-code-1', codeVerifier: 'pkce-ver-1' });
    assert.equal(data.user.email, 'viewer@gmail.com');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, 'https://proj.supabase.co/auth/v1/token?grant_type=pkce');
    assert.equal(calls[0].headers.apikey, 'sb_publishable_client_key');
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.deepEqual(calls[0].bodyJson, { auth_code: 'pkce-code-1', code_verifier: 'pkce-ver-1' });

    await assert.rejects(
      () => client.authExchangePkce({ authCode: '', codeVerifier: 'pkce-ver-1' }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => client.authExchangePkce({ authCode: 'pkce-code-1', codeVerifier: '' }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => client.authExchangePkce({ authCode: 'pkce-code-1', codeVerifier: 'pkce-ver-1' }),
      (err) =>
        err &&
        err.statusCode === 503 &&
        !err.message.includes('sb_publishable_client_key') &&
        !err.message.includes('pkce-ver-1') &&
        !err.message.includes('pkce-code-1'),
    );

    const secretOnly = createSupabaseClient({ url: 'https://proj.supabase.co', secretKey: 'sb_secret_only', fetchImpl });
    await assert.rejects(
      () => secretOnly.authExchangePkce({ authCode: 'c', codeVerifier: 'v' }),
      (err) => err && err.statusCode === 500,
    );
  });

  it('maps Auth 4xx responses to matching statusCode and clean Auth message', async () => {
    let mode = '400';
    const { fetchImpl } = createMockFetch(async () => {
      if (mode === '422') {
        return {
          ok: false,
          status: 422,
          text: async () => JSON.stringify({ msg: 'User already registered', error_code: 'user_already_exists' }),
        };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid login credentials' }),
      };
    });

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      publishableKey: 'sb_publishable_client_key',
      fetchImpl,
    });

    await assert.rejects(
      () => client.authSignInPassword({ email: 'a@b.com', password: 'wrong' }),
      (err) => err && err.statusCode === 400 && err.message.includes('Invalid login credentials'),
    );

    mode = '422';
    await assert.rejects(
      () => client.authSignup({ email: 'a@b.com', password: 'password123' }),
      (err) => err && err.statusCode === 422 && err.message.includes('User already registered'),
    );
  });

  it('maps invalid JSON on 200 OK upstream responses to statusCode 503', async () => {
    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_test',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => '<html>unexpected html</html>',
      }),
    });

    await assert.rejects(
      () => client.restSelect('app_kv', { select: 'key' }),
      (err) => err && err.statusCode === 503,
    );
  });

  it('sends Realtime REST broadcast to /realtime/v1/api/broadcast with secretKey and raw topic', async () => {
    const { calls, fetchImpl } = createMockFetch(async () => ({
      ok: true,
      status: 202,
      text: async () => '',
    }));

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_rt_key',
      fetchImpl,
    });

    const result = await client.broadcast({
      topic: 'room:ABC123',
      event: 'room_state',
      payload: { seq: 4, status: 'spinning' },
    });
    assert.equal(result, undefined);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, 'https://proj.supabase.co/realtime/v1/api/broadcast');
    assert.equal(calls[0].headers.apikey, 'sb_secret_rt_key');
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.deepEqual(calls[0].bodyJson, {
      messages: [
        {
          topic: 'room:ABC123',
          event: 'room_state',
          payload: { seq: 4, status: 'spinning' },
        },
      ],
    });
  });

  it('maps 5xx and network aborts to statusCode 503 and scrubs secretKey and tokens from error messages', async () => {
    const secretKey = 'sb_secret_very_sensitive_123';
    const publishableKey = 'sb_publishable_sensitive_456';
    const accessToken = 'eyJ.user.access.token.secret';
    const refreshToken = 'refresh-secret-token-789';

    const client500 = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey,
      publishableKey,
      fetchImpl: async () => ({
        ok: false,
        status: 502,
        text: async () => `Upstream failure using ${secretKey} and ${accessToken}`,
      }),
    });

    await assert.rejects(
      () => client500.restSelect('app_kv', { select: 'key' }, { accessToken }),
      (err) => {
        assert.equal(err.statusCode, 503);
        assert.equal(err.message.includes(secretKey), false);
        assert.equal(err.message.includes(publishableKey), false);
        assert.equal(err.message.includes(accessToken), false);
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      },
    );

    const clientAbort = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey,
      publishableKey,
      fetchImpl: async () => {
        const err = new Error(`Fetch aborted with ${publishableKey} and ${refreshToken}`);
        err.name = 'AbortError';
        throw err;
      },
    });

    await assert.rejects(
      () => clientAbort.authRefreshToken({ refreshToken }),
      (err) => {
        assert.equal(err.statusCode, 503);
        assert.equal(err.message.includes(secretKey), false);
        assert.equal(err.message.includes(publishableKey), false);
        assert.equal(err.message.includes(refreshToken), false);
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      },
    );
  });

  it('calls PostgREST RPC endpoints via restRpc with secretKey and scrubs errors', async () => {
    const secretKey = 'sb_secret_rpc_key';
    const { calls, fetchImpl } = createMockFetch(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{ allowed: true, current_count: 1, remaining: 4, retry_after_ms: 0 }]),
    }));

    const client = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey,
      fetchImpl,
    });

    const out = await client.restRpc('consume_rate_limit', {
      p_bucket_key: 'cinema-roulette:rl:test',
      p_max_attempts: 5,
      p_window_ms: 60000,
      p_consume: true,
      p_reset: false,
    });
    assert.equal(Array.isArray(out), true);
    assert.equal(out[0].allowed, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, 'https://proj.supabase.co/rest/v1/rpc/consume_rate_limit');
    assert.equal(calls[0].headers.apikey, secretKey);
    assert.equal(calls[0].headers.Authorization, undefined);
  });
});

function createMockPostgrestFetch({
  initial = {},
  failHttp = false,
  alwaysConflictPatch = false,
  onSelect = null,
  onInsert = null,
} = {}) {
  const tables = {
    app_kv: new Map(Object.entries(initial.app_kv || {})),
    private_sessions: new Map(Object.entries(initial.private_sessions || {})),
    user_watchlists: new Map(Object.entries(initial.user_watchlists || {})),
    watch_rooms: new Map(Object.entries(initial.watch_rooms || {})),
  };
  const primaryKeys = {
    app_kv: 'key',
    private_sessions: 'id',
    user_watchlists: 'user_id',
    watch_rooms: 'code',
  };
  const calls = [];

  function cloneRow(row) {
    return JSON.parse(JSON.stringify(row));
  }

  function applyDefaults(table, payload) {
    const nowIso = new Date().toISOString();
    if (table === 'app_kv') {
      return {
        key: payload.key,
        value: payload.value,
        version: Number.isInteger(payload.version) ? payload.version : 1,
        updated_at: payload.updated_at || nowIso,
      };
    }
    if (table === 'private_sessions') {
      return {
        id: payload.id,
        record: payload.record,
        version: Number.isInteger(payload.version) ? payload.version : 1,
        created_at: payload.created_at || nowIso,
        updated_at: payload.updated_at || nowIso,
      };
    }
    if (table === 'user_watchlists') {
      return {
        user_id: payload.user_id,
        state: payload.state ?? { activeQueue: [], archived: [] },
        region: payload.region ?? 'US',
        version: Number.isInteger(payload.version) ? payload.version : 1,
        updated_at: payload.updated_at || nowIso,
      };
    }
    if (table === 'watch_rooms') {
      return {
        code: payload.code,
        host_token_hash: payload.host_token_hash,
        host_name: payload.host_name,
        topic: payload.topic,
        filters: payload.filters ?? { pool: 'all', types: [], mood: null, recommendedOnly: false },
        active_spin: payload.active_spin ?? null,
        knockout: payload.knockout ?? null,
        version: Number.isInteger(payload.version) ? payload.version : 1,
        created_at: payload.created_at || nowIso,
        expires_at: payload.expires_at,
        updated_at: payload.updated_at || nowIso,
      };
    }
    return { ...payload };
  }

  function matchesFilters(row, searchParams) {
    for (const [col, rawFilter] of searchParams.entries()) {
      if (col === 'select' || col === 'limit' || col === 'on_conflict' || col === 'order') continue;
      if (rawFilter.startsWith('eq.')) {
        const target = rawFilter.slice(3);
        if (String(row[col]) !== target) {
          return false;
        }
      }
    }
    return true;
  }

  const fetchImpl = async (rawUrl, init = {}) => {
    const parsedUrl = new URL(String(rawUrl));
    const method = (init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const bodyJson = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : null;
    const call = {
      url: String(rawUrl),
      pathname: parsedUrl.pathname,
      searchParams: parsedUrl.searchParams,
      method,
      headers,
      bodyJson,
    };
    calls.push(call);

    if (failHttp) {
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ message: `upstream failure key=${headers.apikey || ''}` }),
      };
    }

    const restPrefix = '/rest/v1/';
    if (!parsedUrl.pathname.startsWith(restPrefix)) {
      return { ok: false, status: 404, text: async () => JSON.stringify({ message: 'not found' }) };
    }

    const table = decodeURIComponent(parsedUrl.pathname.slice(restPrefix.length));
    const store = tables[table];
    const pk = primaryKeys[table];
    if (!store || !pk) {
      return { ok: false, status: 404, text: async () => JSON.stringify({ message: `unknown table ${table}` }) };
    }

    if (method === 'GET') {
      if (onSelect) {
        await onSelect({ table, store, searchParams: parsedUrl.searchParams, calls });
      }
      let rows = [];
      for (const row of store.values()) {
        if (matchesFilters(row, parsedUrl.searchParams)) {
          rows.push(cloneRow(row));
        }
      }
      const limitParam = Number.parseInt(parsedUrl.searchParams.get('limit') || '', 10);
      if (Number.isInteger(limitParam) && limitParam >= 0) {
        rows = rows.slice(0, limitParam);
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(rows) };
    }

    if (method === 'POST') {
      if (onInsert) {
        await onInsert({ table, store, bodyJson, searchParams: parsedUrl.searchParams, calls });
      }
      const prefer = String(headers.Prefer || headers.prefer || '');
      const ignoreDuplicates = prefer.includes('resolution=ignore-duplicates');
      const mergeDuplicates = prefer.includes('resolution=merge-duplicates');
      const returnRep = prefer.includes('return=representation');
      const items = Array.isArray(bodyJson) ? bodyJson : [bodyJson];
      const out = [];

      for (const item of items) {
        const keyVal = String(item[pk]);
        const exists = store.has(keyVal);
        if (exists) {
          if (ignoreDuplicates) {
            continue;
          }
          if (mergeDuplicates) {
            const existing = store.get(keyVal);
            const merged = applyDefaults(table, {
              ...existing,
              ...item,
              updated_at: new Date().toISOString(),
            });
            store.set(keyVal, merged);
            out.push(cloneRow(merged));
            continue;
          }
          return {
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ code: '23505', message: 'duplicate key value violates unique constraint' }),
          };
        }

        const inserted = applyDefaults(table, item);
        store.set(keyVal, inserted);
        out.push(cloneRow(inserted));
      }

      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify(returnRep ? out : []),
      };
    }

    if (method === 'PATCH') {
      if (alwaysConflictPatch) {
        return { ok: true, status: 200, text: async () => JSON.stringify([]) };
      }
      const updated = [];
      for (const [keyVal, row] of store.entries()) {
        if (matchesFilters(row, parsedUrl.searchParams)) {
          const next = applyDefaults(table, {
            ...row,
            ...bodyJson,
            updated_at: new Date().toISOString(),
          });
          store.set(keyVal, next);
          updated.push(cloneRow(next));
        }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(updated) };
    }

    if (method === 'DELETE') {
      const deleted = [];
      for (const [keyVal, row] of store.entries()) {
        if (matchesFilters(row, parsedUrl.searchParams)) {
          store.delete(keyVal);
          deleted.push(cloneRow(row));
        }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(deleted) };
    }

    return { ok: false, status: 405, text: async () => JSON.stringify({ message: 'method not allowed' }) };
  };

  return { tables, calls, fetchImpl };
}

describe('storage adapter (supabase backend)', () => {
  it('validates partial Supabase config, secret-less injected client, and backend precedence', () => {
    assert.throws(
      () => createStorageAdapter({ supabaseUrl: 'https://proj.supabase.co', supabaseSecretKey: '' }),
      (err) => err && err.statusCode === 500,
    );
    assert.throws(
      () => createStorageAdapter({ supabaseUrl: '', supabaseSecretKey: 'sb_secret_only' }),
      (err) => err && err.statusCode === 500,
    );
    assert.throws(
      () => createStorageAdapter({ supabaseUrl: 'ftp://invalid.supabase.co', supabaseSecretKey: 'sb_secret_123' }),
      (err) => err && err.statusCode === 500,
    );

    const publishableOnlyClient = createSupabaseClient({
      url: 'https://proj.supabase.co',
      publishableKey: 'sb_publishable_only',
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }),
    });
    assert.throws(
      () => createStorageAdapter({ supabaseClient: publishableOnlyClient }),
      (err) => err && err.statusCode === 500,
    );

    const mock = createMockPostgrestFetch();
    const adapter = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_test',
      supabaseKeyPrefix: 'cr-pref:',
      upstashUrl: 'https://example.upstash.io',
      upstashToken: 'upstash-tok',
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(adapter.backend, 'supabase');

    const fullClient = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_injected',
      fetchImpl: mock.fetchImpl,
    });
    const injectedAdapter = createStorageAdapter({
      supabaseClient: fullClient,
      supabaseKeyPrefix: 'cr-injected:',
    });
    assert.equal(injectedAdapter.backend, 'supabase');

    const upstashFallbackAdapter = createStorageAdapter({
      supabaseClient: publishableOnlyClient,
      upstashUrl: 'https://example.upstash.io',
      upstashToken: 'upstash-tok',
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(upstashFallbackAdapter.backend, 'upstash');
  });

  it('persists state and recommendations in app_kv and resolves concurrent CAS updates without lost updates', async () => {
    const mock = createMockPostgrestFetch();
    const secretKey = 'sb_secret_app_kv_secret';
    const storage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: secretKey,
      supabaseKeyPrefix: 'cr-test:',
      fetchImpl: mock.fetchImpl,
    });

    assert.deepEqual(await storage.loadState(), { activeQueue: [], archived: [] });
    await storage.saveState({ activeQueue: [{ id: '011', selectedAt: 10, expiresAt: 20 }], archived: [] });
    assert.equal(mock.tables.app_kv.has('cr-test:state'), true);
    assert.equal((await storage.loadState()).activeQueue[0].id, '011');

    const recEmpty = await storage.loadRecommendations();
    assert.deepEqual(recEmpty.pending, []);
    await storage.saveRecommendations({ ...recEmpty, nextCustomSeq: 4 });
    assert.equal(mock.tables.app_kv.has('cr-test:recommendations'), true);
    assert.equal((await storage.loadRecommendations()).nextCustomSeq, 4);

    // Concurrent updateState starting from a fresh key (tests ignore-duplicates insert race + version CAS retry)
    const casMock = createMockPostgrestFetch();
    const casStorage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: secretKey,
      supabaseKeyPrefix: 'cr-cas:',
      fetchImpl: casMock.fetchImpl,
    });

    let firstDelayed = false;
    const p1 = casStorage.updateState(async (st) => {
      if (!firstDelayed) {
        firstDelayed = true;
        await new Promise((r) => setTimeout(r, 15));
      }
      if (st.activeQueue.some((e) => e.id === '001')) return { state: st, changed: false };
      return {
        state: { ...st, activeQueue: [...st.activeQueue, { id: '001', selectedAt: 1, expiresAt: 2 }] },
        changed: true,
      };
    });
    const p2 = casStorage.updateState(async (st) => {
      if (st.activeQueue.some((e) => e.id === '002')) return { state: st, changed: false };
      return {
        state: { ...st, activeQueue: [...st.activeQueue, { id: '002', selectedAt: 3, expiresAt: 4 }] },
        changed: true,
      };
    });
    await Promise.all([p1, p2]);
    const finalState = await casStorage.loadState();
    assert.deepEqual(finalState.activeQueue.map((e) => e.id).sort(), ['001', '002']);

    // Concurrent updateRecommendations preserves both pending items
    let recDelayed = false;
    const rp1 = casStorage.updateRecommendations(async (rec) => {
      if (!recDelayed) {
        recDelayed = true;
        await new Promise((r) => setTimeout(r, 15));
      }
      return {
        next: {
          ...rec,
          suppressedCatalogIds: [...rec.suppressedCatalogIds, '101'],
        },
        changed: true,
      };
    });
    const rp2 = casStorage.updateRecommendations(async (rec) => ({
      next: {
        ...rec,
        suppressedCatalogIds: [...rec.suppressedCatalogIds, '202'],
      },
      changed: true,
    }));
    await Promise.all([rp1, rp2]);
    const finalRec = await casStorage.loadRecommendations();
    assert.deepEqual(finalRec.suppressedCatalogIds.sort(), ['101', '202']);

    // Exhausted CAS conflicts throw 503
    const conflictMock = createMockPostgrestFetch({
      initial: {
        app_kv: {
          'cr-conflict:state': { key: 'cr-conflict:state', value: { activeQueue: [], archived: [] }, version: 1 },
        },
      },
      alwaysConflictPatch: true,
    });
    const conflictStorage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: secretKey,
      supabaseKeyPrefix: 'cr-conflict:',
      fetchImpl: conflictMock.fetchImpl,
    });
    await assert.rejects(
      () => conflictStorage.updateState((st) => ({ state: { ...st, activeQueue: [{ id: '999', selectedAt: 1, expiresAt: 2 }] }, changed: true })),
      (err) => err && err.statusCode === 503,
    );

    // Upstream 5xx fails loud with 503 and scrubs secretKey
    const failingStorage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: secretKey,
      fetchImpl: createMockPostgrestFetch({ failHttp: true }).fetchImpl,
    });
    await assert.rejects(
      () => failingStorage.loadState(),
      (err) => err && err.statusCode === 503 && !err.message.includes(secretKey),
    );
  });

  it('resolves loadOrCreateAuthSecret races via ignore-duplicates by returning the existing cluster secret', async () => {
    const mock = createMockPostgrestFetch({
      onInsert: ({ table, store }) => {
        if (table === 'app_kv' && !store.has('cr-race:auth-secret')) {
          // Simulate another instance winning the insert race right before our ignore-duplicates insert executes
          store.set('cr-race:auth-secret', {
            key: 'cr-race:auth-secret',
            value: 'winning-cluster-secret-abcd',
            version: 1,
            updated_at: new Date().toISOString(),
          });
        }
      },
    });
    const storage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_race',
      supabaseKeyPrefix: 'cr-race:',
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(storage.backend, 'supabase');

    const secret = await storage.loadOrCreateAuthSecret();
    assert.equal(secret, 'winning-cluster-secret-abcd');
    assert.equal(await storage.loadOrCreateAuthSecret(), 'winning-cluster-secret-abcd');
  });

  it('enforces NX uniqueness and optimistic CAS on private_sessions', async () => {
    const mock = createMockPostgrestFetch();
    const storage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_sessions',
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(storage.backend, 'supabase');

    const record = {
      version: 1,
      id: 'noir-07',
      createdAt: 1700000000000,
      passwordSalt: 'aa'.repeat(16),
      passwordHash: 'bb'.repeat(64),
      tokenVersion: 1,
      activeQueue: [],
      archived: [],
    };
    assert.equal(await storage.createSessionRecordIfAbsent('noir-07', record), true);
    assert.equal(await storage.createSessionRecordIfAbsent('noir-07', record), false);
    assert.equal(mock.tables.private_sessions.has('noir-07'), false);

    const loaded = await storage.loadSessionRecord('noir-07');
    assert.equal(loaded.id, 'noir-07');

    let firstDelayed = false;
    const s1 = storage.updateSessionRecord('noir-07', async (rec) => {
      if (!firstDelayed) {
        firstDelayed = true;
        await new Promise((r) => setTimeout(r, 15));
      }
      return {
        changed: true,
        next: {
          ...rec,
          activeQueue: [...rec.activeQueue, { id: '010', selectedAt: 100, expiresAt: 200 }],
        },
      };
    });
    const s2 = storage.updateSessionRecord('noir-07', async (rec) => ({
      changed: true,
      next: {
        ...rec,
        activeQueue: [...rec.activeQueue, { id: '020', selectedAt: 300, expiresAt: 400 }],
      },
    }));
    await Promise.all([s1, s2]);

    const finalRec = await storage.loadSessionRecord('noir-07');
    assert.deepEqual(finalRec.activeQueue.map((x) => x.id).sort(), ['010', '020']);

    await storage.saveSessionRecord('noir-07', { ...finalRec, tokenVersion: 2 });
    assert.equal((await storage.loadSessionRecord('noir-07')).tokenVersion, 2);
  });

  it('supports loadUserWatchlist, upsertUserWatchlist, and concurrent CAS updateUserWatchlist on user_watchlists', async () => {
    const mock = createMockPostgrestFetch();
    const storage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_wl',
      fetchImpl: mock.fetchImpl,
    });
    const userId = '11111111-1111-4111-8111-111111111111';

    const emptyWl = await storage.loadUserWatchlist(userId);
    assert.deepEqual(emptyWl, { activeQueue: [], archived: [], region: 'US', version: 0 });

    const noop = await storage.updateUserWatchlist(userId, ({ state, region }) => ({
      state,
      region,
      changed: false,
    }));
    assert.deepEqual(noop, { state: { activeQueue: [], archived: [] }, region: 'US', changed: false });
    assert.equal(mock.tables.user_watchlists.size, 0);

    // Concurrent updates starting from empty row preserve both queue item and region change
    let firstDelayed = false;
    const w1 = storage.updateUserWatchlist(userId, async ({ state, region }) => {
      if (!firstDelayed) {
        firstDelayed = true;
        await new Promise((r) => setTimeout(r, 15));
      }
      return {
        state: {
          ...state,
          activeQueue: [...state.activeQueue, { id: '042', selectedAt: 50, expiresAt: 60 }],
        },
        region,
        changed: true,
      };
    });
    const w2 = storage.updateUserWatchlist(userId, async ({ state }) => ({
      state,
      region: 'gb',
      changed: true,
    }));
    const [res1, res2] = await Promise.all([w1, w2]);
    assert.equal(res1.changed, true);
    assert.equal(res2.changed, true);

    const loaded = await storage.loadUserWatchlist(userId);
    assert.deepEqual(loaded.activeQueue.map((x) => x.id), ['042']);
    assert.equal(loaded.region, 'GB');
    assert.equal(loaded.version, 2);

    const upserted = await storage.upsertUserWatchlist(userId, {
      state: { activeQueue: [], archived: [{ id: '055', selectedAt: 1, expiredAt: 2 }] },
      region: 'ca',
    });
    assert.equal(upserted.region, 'CA');
    assert.equal(upserted.archived[0].id, '055');

    const failStorage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_wl',
      fetchImpl: createMockPostgrestFetch({ failHttp: true }).fetchImpl,
    });
    await assert.rejects(
      () => failStorage.loadUserWatchlist(userId),
      (err) => err && err.statusCode === 503,
    );
  });

  it('supports watch_rooms snake_case/camelCase mapping, NX creation, and CAS updates on supabase', async () => {
    const mock = createMockPostgrestFetch();
    const storage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_rooms',
      fetchImpl: mock.fetchImpl,
    });

    const createdAt = 1_700_000_000_000;
    const expiresAt = createdAt + 86_400_000;
    const roomRecord = {
      code: 'k7m9pq',
      hostTokenHash: 'hash_abc',
      hostName: 'Alex',
      topic: 'cr-room-k7m9pq-1234',
      filters: { pool: 'all', types: ['movie'], mood: null, recommendedOnly: false },
      activeSpin: null,
      knockout: null,
      version: 1,
      createdAt,
      expiresAt,
    };

    assert.equal(await storage.createRoomIfAbsent('k7m9pq', roomRecord), true);
    assert.equal(await storage.createRoomIfAbsent('K7M9PQ', roomRecord), false);

    // Verify underlying DB row uses snake_case columns and ISO timestamps
    const dbRow = mock.tables.watch_rooms.get('K7M9PQ');
    assert.equal(dbRow.host_token_hash, 'hash_abc');
    assert.equal(dbRow.host_name, 'Alex');
    assert.equal(typeof dbRow.created_at, 'string');
    assert.equal(typeof dbRow.expires_at, 'string');

    const loaded = await storage.loadRoom('k7m9pq');
    assert.deepEqual(loaded, {
      ...roomRecord,
      code: 'K7M9PQ',
    });

    // Concurrent updateRoom calls preserve both filters and activeSpin mutations via CAS
    let firstDelayed = false;
    const r1 = storage.updateRoom('K7M9PQ', async (room) => {
      if (!firstDelayed) {
        firstDelayed = true;
        await new Promise((r) => setTimeout(r, 15));
      }
      return {
        changed: true,
        room: {
          ...room,
          filters: { ...room.filters, recommendedOnly: true },
        },
      };
    });
    const r2 = storage.updateRoom('K7M9PQ', async (room) => ({
      changed: true,
      room: {
        ...room,
        activeSpin: { id: '099', winnerIndex: 3 },
      },
    }));
    const [u1, u2] = await Promise.all([r1, r2]);
    assert.equal(u1.changed, true);
    assert.equal(u2.changed, true);

    const updated = await storage.loadRoom('K7M9PQ');
    assert.equal(updated.filters.recommendedOnly, true);
    assert.deepEqual(updated.activeSpin, { id: '099', winnerIndex: 3 });
    assert.equal(updated.version, 3);

    const unchanged = await storage.updateRoom('K7M9PQ', (room) => ({ room, changed: false }));
    assert.equal(unchanged.changed, false);
    assert.equal(unchanged.room.version, 3);

    const missing = await storage.updateRoom('MISSING', (room) => ({ room, changed: false }));
    assert.deepEqual(missing, { room: null, changed: false });

    const saved = await storage.saveRoom('K7M9PQ', { ...updated, hostName: 'Maya' });
    assert.equal(saved.hostName, 'Maya');
    assert.equal((await storage.loadRoom('K7M9PQ')).hostName, 'Maya');

    // Exhausted CAS retries fail loud with 503 across watch_rooms & user_watchlists
    const conflictMock = createMockPostgrestFetch({
      initial: {
        watch_rooms: {
          K7M9PQ: mock.tables.watch_rooms.get('K7M9PQ'),
        },
        user_watchlists: {
          '11111111-1111-4111-8111-111111111111': {
            user_id: '11111111-1111-4111-8111-111111111111',
            state: { activeQueue: [], archived: [] },
            region: 'US',
            version: 1,
          },
        },
      },
      alwaysConflictPatch: true,
    });
    const conflictStorage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_rooms_conflict',
      fetchImpl: conflictMock.fetchImpl,
    });
    await assert.rejects(
      () => conflictStorage.updateRoom('K7M9PQ', (room) => ({ changed: true, room: { ...room, hostName: 'X' } })),
      (err) => err && err.statusCode === 503,
    );
    await assert.rejects(
      () =>
        conflictStorage.updateUserWatchlist('11111111-1111-4111-8111-111111111111', ({ state }) => ({
          changed: true,
          state,
          region: 'JP',
        })),
      (err) => err && err.statusCode === 503,
    );
  });

  it('supports atomic consumeRateLimit via Supabase RPC and falls back cleanly only when RPC is missing (PGRST202)', async () => {
    const rpcCalls = [];
    const buckets = new Map();
    let mode = 'rpc';

    const storage = createStorageAdapter({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseSecretKey: 'sb_secret_rl',
      supabaseKeyPrefix: 'cr-rl:',
      fetchImpl: async (rawUrl, init = {}) => {
        const parsed = new URL(String(rawUrl));
        const body = init.body ? JSON.parse(init.body) : {};
        if (parsed.pathname === '/rest/v1/rpc/consume_rate_limit') {
          rpcCalls.push(body);
          if (mode === 'missing') {
            return {
              ok: false,
              status: 404,
              text: async () => JSON.stringify({ code: 'PGRST202', message: 'Could not find function consume_rate_limit' }),
            };
          }
          if (mode === '500') {
            return {
              ok: false,
              status: 500,
              text: async () => JSON.stringify({ message: 'db down' }),
            };
          }
          const key = body.p_bucket_key;
          if (body.p_reset) {
            buckets.delete(key);
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify([{ allowed: true, current_count: 0, remaining: body.p_max_attempts, retry_after_ms: 0 }]),
            };
          }
          const cur = buckets.get(key) || 0;
          if (cur >= body.p_max_attempts) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify([{ allowed: false, current_count: cur, remaining: 0, retry_after_ms: 12000 }]),
            };
          }
          const next = body.p_consume ? cur + 1 : cur;
          buckets.set(key, next);
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{ allowed: true, current_count: next, remaining: body.p_max_attempts - next, retry_after_ms: 0 }]),
          };
        }
        return { ok: false, status: 404, text: async () => '{}' };
      },
    });

    const a1 = await storage.consumeRateLimit({ bucketKey: 'auth:ip:1', maxAttempts: 2, windowMs: 60_000 });
    assert.deepEqual(a1, { allowed: true, count: 1, remaining: 1, retryAfterMs: 0 });
    assert.equal(rpcCalls[0].p_bucket_key, 'cr-rl:rl:auth:ip:1');

    const a2 = await storage.consumeRateLimit({ bucketKey: 'auth:ip:1', maxAttempts: 2, windowMs: 60_000 });
    assert.deepEqual(a2, { allowed: true, count: 2, remaining: 0, retryAfterMs: 0 });

    const a3 = await storage.consumeRateLimit({ bucketKey: 'auth:ip:1', maxAttempts: 2, windowMs: 60_000 });
    assert.deepEqual(a3, { allowed: false, count: 2, remaining: 0, retryAfterMs: 12000 });

    await storage.consumeRateLimit({ bucketKey: 'auth:ip:1', maxAttempts: 2, windowMs: 60_000, reset: true });
    const a4 = await storage.consumeRateLimit({ bucketKey: 'auth:ip:1', maxAttempts: 2, windowMs: 60_000, consume: false });
    assert.equal(a4.allowed, true);
    assert.equal(a4.count, 0);

    // Missing RPC (PGRST202 before migration applied) falls back to bounded in-memory limiter
    mode = 'missing';
    const fb1 = await storage.consumeRateLimit({ bucketKey: 'fb:1', maxAttempts: 1, windowMs: 60_000 });
    assert.equal(fb1.allowed, true);
    const fb2 = await storage.consumeRateLimit({ bucketKey: 'fb:1', maxAttempts: 1, windowMs: 60_000 });
    assert.equal(fb2.allowed, false);

    // Real 5xx failure still propagates (never silently ignores DB outage)
    mode = '500';
    await assert.rejects(
      () => storage.consumeRateLimit({ bucketKey: 'err:1', maxAttempts: 5, windowMs: 60_000 }),
      (err) => err && err.statusCode === 503,
    );
  });
});
