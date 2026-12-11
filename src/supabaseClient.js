const DEFAULT_TIMEOUT_MS = 4_500;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function supabaseError(message, statusCode = 503, code = '') {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function isOpaqueSupabaseKey(token) {
  return token.startsWith('sb_secret_') || token.startsWith('sb_publishable_');
}

function validateSupabaseUrl(rawUrl) {
  const clean = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : '';
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw supabaseError('Invalid SUPABASE_URL configuration.', 500);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw supabaseError('SUPABASE_URL must use http or https.', 500);
  }
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw supabaseError('SUPABASE_URL must use https for non-local hosts.', 500);
  }
  const cleanPathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPathname}`;
}

/**
 * Scrub any sensitive keys or tokens from error messages before surfacing them.
 * @param {unknown} text
 * @param {Array<string>} [secrets]
 */
export function scrubSecrets(text, secrets = []) {
  let out = text == null ? '' : String(text);
  const uniqueSecrets = Array.from(
    new Set(
      (Array.isArray(secrets) ? secrets : [])
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .filter(Boolean),
    ),
  ).sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

/**
 * Build Supabase HTTP headers without ever placing opaque sb_* keys in Authorization.
 * @param {object} options
 */
export function buildApiHeaders({
  apiKey = '',
  bearerToken = '',
  acceptJson = true,
  contentTypeJson = false,
  prefer = '',
} = {}) {
  const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const cleanBearer = typeof bearerToken === 'string' ? bearerToken.trim() : '';
  const headers = {};

  if (cleanKey) {
    headers.apikey = cleanKey;
  }
  if (acceptJson) {
    headers.Accept = 'application/json';
  }
  if (contentTypeJson) {
    headers['Content-Type'] = 'application/json';
  }
  if (typeof prefer === 'string' && prefer.trim()) {
    headers.Prefer = prefer.trim();
  }

  if (cleanBearer && !isOpaqueSupabaseKey(cleanBearer)) {
    headers.Authorization = `Bearer ${cleanBearer}`;
  } else if (!cleanBearer && cleanKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }

  return headers;
}

function appendQueryParams(searchParams, params) {
  if (!params || typeof params !== 'object') return;
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) {
          searchParams.append(key, String(item));
        }
      }
      continue;
    }
    searchParams.append(key, String(value));
  }
}

async function readResponsePayload(res, { requireJson = false } = {}) {
  if (!res || res.status === 204) return null;
  if (typeof res.text === 'function') {
    const raw = await res.text();
    if (!raw || !raw.trim()) return null;
    try {
      return JSON.parse(raw);
    } catch {
      if (requireJson) {
        throw new Error('invalid JSON response');
      }
      return raw;
    }
  }
  if (typeof res.json === 'function') {
    return res.json();
  }
  return null;
}

function extractUpstreamMessage(payload) {
  if (!payload) return '';
  if (typeof payload === 'string') return payload;
  if (typeof payload === 'object') {
    return String(
      payload.msg ||
        payload.error_description ||
        payload.message ||
        payload.error ||
        '',
    );
  }
  return '';
}

function normalizeRestRows(data) {
  if (Array.isArray(data)) return data;
  if (data === null || data === undefined) return [];
  return [data];
}

/**
 * Create a zero-dependency Supabase HTTP client for PostgREST, GoTrue Auth, and Realtime Broadcast.
 * @param {object} [options]
 */
export function createSupabaseClient({
  url = '',
  secretKey = '',
  publishableKey = '',
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const cleanUrl = validateSupabaseUrl(url);
  const cleanSecretKey = typeof secretKey === 'string' ? secretKey.trim() : '';
  const cleanPublishableKey = typeof publishableKey === 'string' ? publishableKey.trim() : '';
  const cleanTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  const realtimeWsUrl = `${cleanUrl.replace(/^http(s?):/i, 'ws$1:')}/realtime/v1/websocket`;

  function resolveRestApiKey(accessToken) {
    if (accessToken) {
      if (!cleanPublishableKey) {
        throw supabaseError('Supabase publishable key is not configured.', 500);
      }
      return cleanPublishableKey;
    }
    const key = cleanSecretKey || cleanPublishableKey;
    if (!key) {
      throw supabaseError('Supabase API key is not configured.', 500);
    }
    return key;
  }

  function resolveAuthApiKey() {
    if (!cleanPublishableKey) {
      throw supabaseError('Supabase publishable key is not configured.', 500);
    }
    return cleanPublishableKey;
  }

  function buildRestUrl(table, queryParams = {}, extraParams = {}) {
    const cleanTable = typeof table === 'string' ? table.trim() : '';
    if (!cleanTable) {
      throw supabaseError('Supabase table name is required.', 500);
    }
    const endpoint = new URL(`${cleanUrl}/rest/v1/${encodeURIComponent(cleanTable)}`);
    appendQueryParams(endpoint.searchParams, queryParams);
    appendQueryParams(endpoint.searchParams, extraParams);
    return endpoint.toString();
  }

  async function executeRequest(endpoint, { method, headers, body, extraSecrets = [], expectBody = true }) {
    const secrets = [cleanSecretKey, cleanPublishableKey, ...extraSecrets];
    let res;
    let payload = null;

    try {
      res = await fetchImpl(endpoint, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(cleanTimeoutMs),
      });
      if (!res) {
        throw new Error('empty response');
      }
      if (expectBody || !res.ok) {
        payload = await readResponsePayload(res, { requireJson: res.ok && expectBody });
      }
    } catch (err) {
      const detail = scrubSecrets(err?.message || 'request failed', secrets);
      throw supabaseError(`Supabase request failed: ${detail}`, 503);
    }

    if (!res.ok) {
      const rawMessage = extractUpstreamMessage(payload);
      const scrubbed = scrubSecrets(rawMessage, secrets).trim();
      if (res.status >= 500) {
        throw supabaseError(
          scrubbed
            ? `Supabase upstream error (${res.status}): ${scrubbed}`
            : `Supabase upstream error (${res.status}).`,
          503,
        );
      }
      const code =
        payload && typeof payload === 'object' && (payload.error_code || payload.code)
          ? String(payload.error_code || payload.code)
          : '';
      throw supabaseError(scrubbed || `Supabase request failed (${res.status}).`, res.status, code);
    }

    return expectBody ? payload : undefined;
  }

  async function restSelect(table, queryParams = {}, { accessToken = '' } = {}) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    const apiKey = resolveRestApiKey(cleanAccess);
    const data = await executeRequest(buildRestUrl(table, queryParams), {
      method: 'GET',
      headers: buildApiHeaders({ apiKey, bearerToken: cleanAccess, acceptJson: true }),
      extraSecrets: [cleanAccess],
    });
    return normalizeRestRows(data);
  }

  async function restInsert(
    table,
    payload,
    { prefer = 'return=representation', onConflict = '', accessToken = '' } = {},
  ) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    const cleanConflict = typeof onConflict === 'string' ? onConflict.trim() : '';
    const apiKey = resolveRestApiKey(cleanAccess);
    const endpoint = buildRestUrl(table, {}, cleanConflict ? { on_conflict: cleanConflict } : {});
    const data = await executeRequest(endpoint, {
      method: 'POST',
      headers: buildApiHeaders({
        apiKey,
        bearerToken: cleanAccess,
        acceptJson: true,
        contentTypeJson: true,
        prefer,
      }),
      body: payload,
      extraSecrets: [cleanAccess],
    });
    return normalizeRestRows(data);
  }

  async function restUpdate(
    table,
    matchParams = {},
    patch = {},
    { prefer = 'return=representation', accessToken = '' } = {},
  ) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    const apiKey = resolveRestApiKey(cleanAccess);
    const data = await executeRequest(buildRestUrl(table, matchParams), {
      method: 'PATCH',
      headers: buildApiHeaders({
        apiKey,
        bearerToken: cleanAccess,
        acceptJson: true,
        contentTypeJson: true,
        prefer,
      }),
      body: patch,
      extraSecrets: [cleanAccess],
    });
    return normalizeRestRows(data);
  }

  async function restDelete(table, matchParams = {}, { accessToken = '' } = {}) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    const apiKey = resolveRestApiKey(cleanAccess);
    const data = await executeRequest(buildRestUrl(table, matchParams), {
      method: 'DELETE',
      headers: buildApiHeaders({
        apiKey,
        bearerToken: cleanAccess,
        acceptJson: true,
        prefer: 'return=representation',
      }),
      extraSecrets: [cleanAccess],
    });
    return normalizeRestRows(data);
  }

  async function restRpc(fnName, params = {}, { accessToken = '' } = {}) {
    const cleanFn = typeof fnName === 'string' ? fnName.trim() : '';
    if (!cleanFn) {
      throw supabaseError('Supabase RPC function name is required.', 500);
    }
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    const apiKey = resolveRestApiKey(cleanAccess);
    const endpoint = `${cleanUrl}/rest/v1/rpc/${encodeURIComponent(cleanFn)}`;
    return executeRequest(endpoint, {
      method: 'POST',
      headers: buildApiHeaders({
        apiKey,
        bearerToken: cleanAccess,
        acceptJson: true,
        contentTypeJson: true,
      }),
      body: params && typeof params === 'object' ? params : {},
      extraSecrets: [cleanAccess],
    });
  }

  async function authSignup({ email, password, emailRedirectTo = '' } = {}) {
    const apiKey = resolveAuthApiKey();
    const endpoint = new URL(`${cleanUrl}/auth/v1/signup`);
    const cleanRedirect = typeof emailRedirectTo === 'string' ? emailRedirectTo.trim() : '';
    if (cleanRedirect) {
      endpoint.searchParams.set('redirect_to', cleanRedirect);
    }
    const data = await executeRequest(endpoint.toString(), {
      method: 'POST',
      headers: buildApiHeaders({ apiKey, acceptJson: true, contentTypeJson: true }),
      body: { email, password },
    });
    return data && typeof data === 'object' ? data : {};
  }

  async function authSignInPassword({ email, password } = {}) {
    const apiKey = resolveAuthApiKey();
    const endpoint = `${cleanUrl}/auth/v1/token?grant_type=password`;
    const data = await executeRequest(endpoint, {
      method: 'POST',
      headers: buildApiHeaders({ apiKey, acceptJson: true, contentTypeJson: true }),
      body: { email, password },
    });
    return data && typeof data === 'object' ? data : {};
  }

  async function authRefreshToken({ refreshToken } = {}) {
    const cleanRefresh = typeof refreshToken === 'string' ? refreshToken.trim() : '';
    if (!cleanRefresh) {
      throw supabaseError('Missing refresh token.', 400);
    }
    const apiKey = resolveAuthApiKey();
    const endpoint = `${cleanUrl}/auth/v1/token?grant_type=refresh_token`;
    const data = await executeRequest(endpoint, {
      method: 'POST',
      headers: buildApiHeaders({ apiKey, acceptJson: true, contentTypeJson: true }),
      body: { refresh_token: cleanRefresh },
      extraSecrets: [cleanRefresh],
    });
    return data && typeof data === 'object' ? data : {};
  }

  async function authGetUser({ accessToken } = {}) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    if (!cleanAccess) {
      throw supabaseError('Missing access token.', 401);
    }
    const apiKey = resolveAuthApiKey();
    const endpoint = `${cleanUrl}/auth/v1/user`;
    const data = await executeRequest(endpoint, {
      method: 'GET',
      headers: buildApiHeaders({ apiKey, bearerToken: cleanAccess, acceptJson: true }),
      extraSecrets: [cleanAccess],
    });
    return data && typeof data === 'object' ? data : {};
  }

  async function authSignOut({ accessToken } = {}) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    if (!cleanAccess) {
      throw supabaseError('Missing access token.', 401);
    }
    const apiKey = resolveAuthApiKey();
    const endpoint = `${cleanUrl}/auth/v1/logout`;
    await executeRequest(endpoint, {
      method: 'POST',
      headers: buildApiHeaders({ apiKey, bearerToken: cleanAccess, acceptJson: true }),
      extraSecrets: [cleanAccess],
      expectBody: false,
    });
  }

  async function authUpdateUser({ accessToken, email, emailRedirectTo = '' } = {}) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    if (!cleanAccess) {
      throw supabaseError('Missing access token.', 401);
    }
    const apiKey = resolveAuthApiKey();
    const endpoint = new URL(`${cleanUrl}/auth/v1/user`);
    const cleanRedirect = typeof emailRedirectTo === 'string' ? emailRedirectTo.trim() : '';
    if (cleanRedirect) {
      endpoint.searchParams.set('redirect_to', cleanRedirect);
    }
    const cleanEmail = typeof email === 'string' ? email.trim() : '';
    const data = await executeRequest(endpoint.toString(), {
      method: 'PUT',
      headers: buildApiHeaders({
        apiKey,
        bearerToken: cleanAccess,
        acceptJson: true,
        contentTypeJson: true,
      }),
      body: { email: cleanEmail },
      extraSecrets: [cleanAccess],
    });
    return data && typeof data === 'object' ? data : {};
  }

  async function authExchangePkce({ authCode, codeVerifier } = {}) {
    const cleanCode = typeof authCode === 'string' ? authCode.trim() : '';
    const cleanVerifier = typeof codeVerifier === 'string' ? codeVerifier.trim() : '';
    if (!cleanCode || !cleanVerifier) {
      throw supabaseError('Missing OAuth authorization code or verifier.', 400);
    }
    const apiKey = resolveAuthApiKey();
    const endpoint = `${cleanUrl}/auth/v1/token?grant_type=pkce`;
    const data = await executeRequest(endpoint, {
      method: 'POST',
      headers: buildApiHeaders({ apiKey, acceptJson: true, contentTypeJson: true }),
      body: {
        auth_code: cleanCode,
        code_verifier: cleanVerifier,
      },
      extraSecrets: [cleanCode, cleanVerifier],
    });
    return data && typeof data === 'object' ? data : {};
  }

  async function broadcast({ topic, event, payload } = {}) {
    if (!cleanSecretKey) {
      throw supabaseError('Supabase secret key is required for broadcast.', 500);
    }
    const endpoint = `${cleanUrl}/realtime/v1/api/broadcast`;
    await executeRequest(endpoint, {
      method: 'POST',
      headers: buildApiHeaders({ apiKey: cleanSecretKey, acceptJson: true, contentTypeJson: true }),
      body: {
        messages: [{ topic, event, payload }],
      },
      expectBody: false,
    });
  }

  return {
    url: cleanUrl,
    hasSecretKey: cleanSecretKey.length > 0,
    hasPublishableKey: cleanPublishableKey.length > 0,
    realtimeWsUrl,
    restSelect,
    restInsert,
    restUpdate,
    restDelete,
    restRpc,
    authSignup,
    authSignInPassword,
    authRefreshToken,
    authGetUser,
    authSignOut,
    authUpdateUser,
    authExchangePkce,
    broadcast,
  };
}
