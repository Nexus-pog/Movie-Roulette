import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseClient } from '../src/supabaseClient.js';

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

    const httpClient = createSupabaseClient({
      url: 'http://127.0.0.1:54321/',
      secretKey: 'sb_secret_local',
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }),
    });

    assert.equal(httpClient.url, 'http://127.0.0.1:54321');
    assert.equal(httpClient.hasSecretKey, true);
    assert.equal(httpClient.hasPublishableKey, false);
    assert.equal(httpClient.realtimeWsUrl, 'ws://127.0.0.1:54321/realtime/v1/websocket');
  });

  it('throws statusCode 500 for invalid or non-http(s) url', () => {
    for (const badUrl of ['', '   ', 'not-a-url', 'ftp://demo.supabase.co', 'ws://demo.supabase.co', 'javascript:alert(1)']) {
      assert.throws(
        () => createSupabaseClient({ url: badUrl, secretKey: 'sb_secret_123' }),
        (err) => err && err.statusCode === 500,
      );
    }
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
});
