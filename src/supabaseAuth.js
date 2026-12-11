import crypto from 'node:crypto';
import { parseStateObject, reconcileExpired } from './state.js';
import { normalizeRegion } from './watchProviders.js';

export const COOKIE_NAME = 'cr_sb_auth';
export const PKCE_COOKIE_NAME = 'cr_sb_pkce';
export const COOKIE_MAX_AGE_SECONDS = 2_592_000;
export const PKCE_COOKIE_MAX_AGE_SECONDS = 600;
export const MAX_COOKIE_VALUE_BYTES = 3800;

const REFRESH_WINDOW_MS = 60_000;
const DEFAULT_EXPIRES_IN_SECONDS = 3600;
export const MAX_ACCESS_TOKEN_TTL_SECONDS = 86_400;
const COOKIE_KEY_CONTEXT = 'cinema-roulette-sb-cookie-v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const EMAIL_RE = /^[^\s@]+@([^\s@.]+\.)+[^\s@.]{2,}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 6;
const MIN_SIGNUP_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/**
 * Parse a Cookie header string or Node IncomingMessage into a key/value map.
 * @param {string | { headers?: { cookie?: string } } | null | undefined} reqOrHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(reqOrHeader) {
  const cookieHeader =
    typeof reqOrHeader === 'string' ? reqOrHeader : reqOrHeader?.headers?.cookie;
  const cookies = {};
  if (typeof cookieHeader !== 'string' || cookieHeader.trim().length === 0) {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const name = part.slice(0, eqIndex).trim();
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(cookies, name)) {
      continue;
    }
    const rawValue = part.slice(eqIndex + 1).trim();
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

function validateEmail(rawEmail) {
  if (typeof rawEmail !== 'string' || CONTROL_CHAR_RE.test(rawEmail)) {
    throw createHttpError(400, 'Please enter a valid email address.');
  }
  const normalized = rawEmail.trim().toLowerCase();
  if (
    !normalized ||
    normalized.length > MAX_EMAIL_LENGTH ||
    !EMAIL_RE.test(normalized)
  ) {
    throw createHttpError(400, 'Please enter a valid email address.');
  }
  return normalized;
}

function validatePassword(rawPassword, minLength = MIN_PASSWORD_LENGTH) {
  if (typeof rawPassword !== 'string') {
    throw createHttpError(400, 'Password must be a string.');
  }
  if (rawPassword.trim().length === 0) {
    throw createHttpError(400, 'Password cannot be empty or whitespace only.');
  }
  if (rawPassword.length < minLength || rawPassword.length > MAX_PASSWORD_LENGTH) {
    throw createHttpError(
      400,
      `Password must be between ${minLength} and ${MAX_PASSWORD_LENGTH} characters.`,
    );
  }
  return rawPassword;
}

function validateRedirectTo(rawRedirect, req, allowedOrigins = [], deriveRequestOrigin = null) {
  if (rawRedirect === undefined || rawRedirect === null) {
    return '';
  }
  if (typeof rawRedirect !== 'string' || CONTROL_CHAR_RE.test(rawRedirect)) {
    throw createHttpError(400, 'Invalid redirect URL.');
  }
  const clean = rawRedirect.trim();
  if (!clean) {
    return '';
  }

  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw createHttpError(400, 'Invalid redirect URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw createHttpError(400, 'Invalid redirect URL protocol.');
  }
  if (parsed.username || parsed.password) {
    throw createHttpError(400, 'Invalid redirect URL.');
  }

  const allowedSet = new Set();
  for (const origin of Array.isArray(allowedOrigins) ? allowedOrigins : []) {
    if (typeof origin === 'string' && origin.trim()) {
      try {
        allowedSet.add(new URL(origin.trim()).origin);
      } catch {
        // Ignore malformed configured origin
      }
    }
  }
  if (allowedSet.size === 0 && req) {
    let reqOrigin = '';
    if (typeof deriveRequestOrigin === 'function') {
      reqOrigin = deriveRequestOrigin(req);
    } else if (req?.headers?.host) {
      const host = String(req.headers.host).trim();
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https'
        ? 'https'
        : 'http';
      if (host) {
        try {
          reqOrigin = new URL(`${proto}://${host}`).origin;
        } catch {
          reqOrigin = '';
        }
      }
    }
    if (!reqOrigin) {
      throw createHttpError(400, 'Redirect URL origin could not be verified.');
    }
    allowedSet.add(reqOrigin);
  }

  if (allowedSet.size > 0 && !allowedSet.has(parsed.origin)) {
    throw createHttpError(400, 'Redirect URL origin is not allowed.');
  }
  if (
    allowedSet.size === 0 &&
    parsed.protocol === 'http:' &&
    !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  ) {
    throw createHttpError(400, 'Redirect URL must use https.');
  }

  return parsed.toString();
}

function normalizeUserId(rawUserId) {
  if (typeof rawUserId !== 'string' || !rawUserId.trim()) {
    throw createHttpError(400, 'User ID is required.');
  }
  return rawUserId.trim();
}

function normalizeAuthUser(payload, fallbackEmail = '') {
  const candidate =
    payload?.user && typeof payload.user === 'object' ? payload.user : payload;
  const id = typeof candidate?.id === 'string' ? candidate.id.trim() : '';
  const rawEmail = typeof candidate?.email === 'string' ? candidate.email.trim().toLowerCase() : '';
  const email = rawEmail || fallbackEmail;
  if (!id || !email) {
    return null;
  }
  return { id, email };
}

function parsePositiveFiniteNumber(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) && num > 0 ? num : null;
  }
  return null;
}

function readJwtExpMs(accessToken) {
  if (typeof accessToken !== 'string') return null;
  const parts = accessToken.split('.');
  if (parts.length !== 3) return null;
  if (!parts.every((part) => part.length > 0 && BASE64URL_RE.test(part))) {
    return null;
  }
  try {
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson);
    if (
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      typeof payload.exp === 'number' &&
      Number.isFinite(payload.exp)
    ) {
      return payload.exp * 1000;
    }
  } catch {
    return null;
  }
  return null;
}

function resolveExpiresAtMs({ expiresIn, expiresAt, nowMs }) {
  const parsedExpiresIn = parsePositiveFiniteNumber(expiresIn);
  if (parsedExpiresIn !== null) {
    const boundedSeconds = Math.min(parsedExpiresIn, MAX_ACCESS_TOKEN_TTL_SECONDS);
    return nowMs + boundedSeconds * 1000;
  }
  const parsedExpiresAt = parsePositiveFiniteNumber(expiresAt);
  if (parsedExpiresAt !== null) {
    const rawExpiresAtMs = parsedExpiresAt > 1e12 ? parsedExpiresAt : parsedExpiresAt * 1000;
    return Math.min(rawExpiresAtMs, nowMs + MAX_ACCESS_TOKEN_TTL_SECONDS * 1000);
  }
  return nowMs + DEFAULT_EXPIRES_IN_SECONDS * 1000;
}

function extractAuthSession(payload, nowMs, fallbackEmail = '') {
  const sessionObj =
    payload?.session && typeof payload.session === 'object' ? payload.session : payload;
  const accessToken =
    typeof sessionObj?.access_token === 'string' ? sessionObj.access_token.trim() : '';
  const refreshToken =
    typeof sessionObj?.refresh_token === 'string' ? sessionObj.refresh_token.trim() : '';
  const user =
    normalizeAuthUser(sessionObj, fallbackEmail) ||
    normalizeAuthUser(payload, fallbackEmail);
  let expiresAtMs = resolveExpiresAtMs({
    expiresIn: sessionObj?.expires_in,
    expiresAt: sessionObj?.expires_at,
    nowMs,
  });
  const jwtExpMs = readJwtExpMs(accessToken);
  if (jwtExpMs !== null) {
    expiresAtMs = Math.min(expiresAtMs, jwtExpMs);
  }

  return {
    accessToken,
    refreshToken,
    expiresAtMs,
    user,
  };
}

function buildCookieAttributes(maxAgeSeconds, isSecure) {
  const securePart = isSecure === true ? '; Secure' : '';
  return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${securePart}`;
}

function deriveCookieKey(clusterSecret) {
  return crypto
    .createHmac('sha256', clusterSecret)
    .update(COOKIE_KEY_CONTEXT)
    .digest();
}

function sealEncryptedJson(key, value) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(value);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const sealed = `${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
  if (Buffer.byteLength(sealed, 'utf8') > MAX_COOKIE_VALUE_BYTES) {
    throw createHttpError(500, 'Auth cookie exceeds maximum allowed byte size.');
  }
  return sealed;
}

function unsealEncryptedJson(key, rawToken) {
  if (typeof rawToken !== 'string' || rawToken.length === 0) {
    return null;
  }
  if (Buffer.byteLength(rawToken, 'utf8') > MAX_COOKIE_VALUE_BYTES) {
    return null;
  }

  const parts = rawToken.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [ivB64, tagB64, ctB64] = parts;
  if (!BASE64URL_RE.test(ivB64) || !BASE64URL_RE.test(tagB64) || !BASE64URL_RE.test(ctB64)) {
    return null;
  }

  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(ctB64, 'base64url');

  if (
    iv.length !== IV_BYTES ||
    tag.length !== AUTH_TAG_BYTES ||
    ciphertext.length === 0 ||
    iv.toString('base64url') !== ivB64 ||
    tag.toString('base64url') !== tagB64 ||
    ciphertext.toString('base64url') !== ctB64
  ) {
    return null;
  }

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sealAuthPayload(key, payload) {
  return sealEncryptedJson(key, {
    a: payload.accessToken,
    r: payload.refreshToken,
    e: payload.expiresAtMs,
    u: payload.user.id,
    m: payload.user.email,
  });
}

function unsealAuthPayload(key, rawToken) {
  const parsed = unsealEncryptedJson(key, rawToken);
  if (
    !parsed ||
    parsed.k === 'pkce' ||
    typeof parsed.a !== 'string' ||
    parsed.a.length === 0 ||
    typeof parsed.r !== 'string' ||
    !Number.isFinite(parsed.e) ||
    typeof parsed.u !== 'string' ||
    parsed.u.length === 0 ||
    typeof parsed.m !== 'string' ||
    parsed.m.length === 0
  ) {
    return null;
  }

  return {
    accessToken: parsed.a,
    refreshToken: parsed.r,
    expiresAtMs: parsed.e,
    user: { id: parsed.u, email: parsed.m },
  };
}

function sealPkcePayload(key, payload) {
  return sealEncryptedJson(key, {
    k: 'pkce',
    v: payload.codeVerifier,
    e: payload.expiresAtMs,
  });
}

function unsealPkcePayload(key, rawToken) {
  const parsed = unsealEncryptedJson(key, rawToken);
  if (
    !parsed ||
    parsed.k !== 'pkce' ||
    typeof parsed.v !== 'string' ||
    parsed.v.length < 32 ||
    !Number.isFinite(parsed.e)
  ) {
    return null;
  }
  return {
    codeVerifier: parsed.v,
    expiresAtMs: parsed.e,
  };
}

function normalizeUpstreamServiceError(err, fallbackMessage) {
  if (err && Number.isInteger(err.statusCode) && err.statusCode >= 500) {
    return err;
  }
  return createHttpError(503, err?.message || fallbackMessage);
}

/**
 * Create a Supabase Email/Password Auth, encrypted cookie, and per-user watchlist manager.
 * @param {{
 *   supabaseClient?: object,
 *   storage?: object,
 *   isSecureRequest?: (req: any) => boolean,
 *   nowFn?: () => number,
 * }} [options]
 */
export function createSupabaseAuthManager({
  supabaseClient,
  storage,
  isSecureRequest = () => false,
  allowedRedirectOrigins = [],
  deriveRequestOrigin = null,
  nowFn = () => Date.now(),
} = {}) {
  let keyPromise = null;

  function requireSupabaseClient() {
    if (!supabaseClient) {
      throw createHttpError(500, 'Supabase client is not configured.');
    }
    return supabaseClient;
  }

  function requireStorage() {
    if (!storage) {
      throw createHttpError(500, 'Storage adapter is not configured.');
    }
    return storage;
  }

  function checkSecure(req) {
    return Boolean(isSecureRequest(req ?? { headers: {} }));
  }

  function getCookieKey() {
    if (!keyPromise) {
      keyPromise = Promise.resolve()
        .then(async () => {
          const store = requireStorage();
          if (typeof store.loadOrCreateAuthSecret !== 'function') {
            throw createHttpError(500, 'Auth secret provider is not configured.');
          }
          const secret = await store.loadOrCreateAuthSecret();
          if (typeof secret !== 'string' || !secret.trim()) {
            throw createHttpError(503, 'Cluster auth secret is unavailable.');
          }
          return deriveCookieKey(secret);
        })
        .catch((err) => {
          keyPromise = null;
          throw err;
        });
    }
    return keyPromise;
  }

  function buildClearCookieHeader(req) {
    return `${COOKIE_NAME}=; ${buildCookieAttributes(0, checkSecure(req))}`;
  }

  function buildClearPkceCookieHeader(req) {
    return `${PKCE_COOKIE_NAME}=; ${buildCookieAttributes(0, checkSecure(req))}`;
  }

  async function issueCookieHeader(sessionPayload, req) {
    const key = await getCookieKey();
    const sealed = sealAuthPayload(key, sessionPayload);
    return `${COOKIE_NAME}=${sealed}; ${buildCookieAttributes(COOKIE_MAX_AGE_SECONDS, checkSecure(req))}`;
  }

  async function issuePkceCookieHeader(pkcePayload, req) {
    const key = await getCookieKey();
    const sealed = sealPkcePayload(key, pkcePayload);
    return `${PKCE_COOKIE_NAME}=${sealed}; ${buildCookieAttributes(PKCE_COOKIE_MAX_AGE_SECONDS, checkSecure(req))}`;
  }

  async function resolveUserIdentity(client, session, fallbackEmail = '') {
    if (session.user) {
      return session.user;
    }
    const userRes = await client.authGetUser({ accessToken: session.accessToken });
    const verified = normalizeAuthUser(userRes, fallbackEmail);
    if (!verified) {
      throw createHttpError(503, 'Supabase auth did not return a valid user.');
    }
    return verified;
  }

  async function signUp({ email, password, redirectTo = '', req } = {}, reqArg) {
    const validEmail = validateEmail(email);
    const validPassword = validatePassword(password, MIN_SIGNUP_PASSWORD_LENGTH);
    const client = requireSupabaseClient();
    const resolvedReq = reqArg ?? req ?? null;
    const emailRedirectTo = validateRedirectTo(
      redirectTo,
      resolvedReq,
      allowedRedirectOrigins,
      deriveRequestOrigin,
    );

    const response = await client.authSignup({
      email: validEmail,
      password: validPassword,
      emailRedirectTo,
    });
    const session = extractAuthSession(response, nowFn(), validEmail);

    if (!session.accessToken) {
      const resolvedEmail = session.user?.email || validEmail;
      return {
        status: 'confirmation_required',
        email: resolvedEmail,
        user: null,
        cookieHeader: null,
      };
    }

    const user = await resolveUserIdentity(client, session, validEmail);
    const cookieHeader = await issueCookieHeader(
      {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        expiresAtMs: session.expiresAtMs,
        user,
      },
      resolvedReq,
    );

    return {
      status: 'signed_in',
      email: user.email,
      user,
      cookieHeader,
    };
  }

  async function signIn({ email, password, req } = {}, reqArg) {
    const validEmail = validateEmail(email);
    const validPassword = validatePassword(password);
    const client = requireSupabaseClient();
    const resolvedReq = reqArg ?? req ?? null;

    const response = await client.authSignInPassword({
      email: validEmail,
      password: validPassword,
    });
    const session = extractAuthSession(response, nowFn(), validEmail);
    if (!session.accessToken) {
      throw createHttpError(503, 'Supabase sign-in did not return an access token.');
    }

    const user = await resolveUserIdentity(client, session, validEmail);
    const cookieHeader = await issueCookieHeader(
      {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        expiresAtMs: session.expiresAtMs,
        user,
      },
      resolvedReq,
    );

    return { user, cookieHeader };
  }

  async function completeFromTokens({ accessToken, refreshToken = '', expiresIn, req } = {}, reqArg) {
    const cleanAccess = typeof accessToken === 'string' ? accessToken.trim() : '';
    const cleanRefresh = typeof refreshToken === 'string' ? refreshToken.trim() : '';
    if (!cleanAccess) {
      throw createHttpError(401, 'Missing access token.');
    }

    const jwtExpMs = readJwtExpMs(cleanAccess);
    if (jwtExpMs !== null && jwtExpMs <= nowFn()) {
      throw createHttpError(401, 'Access token has expired.');
    }

    const client = requireSupabaseClient();
    const resolvedReq = reqArg ?? req ?? null;

    let userPayload;
    try {
      userPayload = await client.authGetUser({ accessToken: cleanAccess });
    } catch (err) {
      if (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
        throw createHttpError(401, err.message || 'Invalid or expired access token.');
      }
      throw normalizeUpstreamServiceError(err, 'Unable to verify Supabase access token.');
    }

    const user = normalizeAuthUser(userPayload);
    if (!user) {
      throw createHttpError(401, 'Invalid access token user.');
    }

    const nowMs = nowFn();
    let expiresAtMs = resolveExpiresAtMs({
      expiresIn,
      expiresAt: undefined,
      nowMs,
    });
    if (jwtExpMs !== null) {
      if (jwtExpMs <= nowMs) {
        throw createHttpError(401, 'Access token has expired.');
      }
      expiresAtMs = Math.min(expiresAtMs, jwtExpMs);
    }
    const cookieHeader = await issueCookieHeader(
      {
        accessToken: cleanAccess,
        refreshToken: cleanRefresh,
        expiresAtMs,
        user,
      },
      resolvedReq,
    );

    return { user, cookieHeader };
  }

  async function refreshUnsealedSession(req, unsealed, nowMs) {
    if (!unsealed.refreshToken) {
      return {
        authenticated: false,
        user: null,
        accessToken: '',
        refreshToken: '',
        expiresAtMs: 0,
        refreshCookieHeader: null,
        clearedCookieHeader: buildClearCookieHeader(req),
      };
    }

    const client = requireSupabaseClient();
    let refreshedPayload;
    try {
      refreshedPayload = await client.authRefreshToken({
        refreshToken: unsealed.refreshToken,
      });
    } catch (err) {
      if (err && (err.statusCode === 400 || err.statusCode === 401)) {
        return {
          authenticated: false,
          user: null,
          accessToken: '',
          refreshToken: '',
          expiresAtMs: 0,
          refreshCookieHeader: null,
          clearedCookieHeader: buildClearCookieHeader(req),
        };
      }
      throw normalizeUpstreamServiceError(err, 'Supabase auth refresh failed.');
    }

    const refreshedSession = extractAuthSession(refreshedPayload, nowMs, unsealed.user.email);
    if (!refreshedSession.accessToken) {
      throw createHttpError(503, 'Supabase refresh did not return an access token.');
    }

    const nextUser = refreshedSession.user || unsealed.user;
    const nextRefreshToken = refreshedSession.refreshToken || unsealed.refreshToken;
    const refreshCookieHeader = await issueCookieHeader(
      {
        accessToken: refreshedSession.accessToken,
        refreshToken: nextRefreshToken,
        expiresAtMs: refreshedSession.expiresAtMs,
        user: nextUser,
      },
      req,
    );

    return {
      authenticated: true,
      user: nextUser,
      accessToken: refreshedSession.accessToken,
      refreshToken: nextRefreshToken,
      expiresAtMs: refreshedSession.expiresAtMs,
      refreshCookieHeader,
      clearedCookieHeader: null,
    };
  }

  async function resolveAuthSession(req) {
    const cookies = parseCookies(req);
    const rawCookie = cookies[COOKIE_NAME];
    if (typeof rawCookie !== 'string' || rawCookie.length === 0) {
      return {
        authenticated: false,
        user: null,
        accessToken: '',
        refreshToken: '',
        expiresAtMs: 0,
        refreshCookieHeader: null,
        clearedCookieHeader: null,
        unsealed: null,
      };
    }

    const key = await getCookieKey();
    const unsealed = unsealAuthPayload(key, rawCookie);
    if (!unsealed) {
      return {
        authenticated: false,
        user: null,
        accessToken: '',
        refreshToken: '',
        expiresAtMs: 0,
        refreshCookieHeader: null,
        clearedCookieHeader: buildClearCookieHeader(req),
        unsealed: null,
      };
    }

    const nowMs = nowFn();
    if (nowMs < unsealed.expiresAtMs - REFRESH_WINDOW_MS) {
      return {
        authenticated: true,
        user: unsealed.user,
        accessToken: unsealed.accessToken,
        refreshToken: unsealed.refreshToken,
        expiresAtMs: unsealed.expiresAtMs,
        refreshCookieHeader: null,
        clearedCookieHeader: null,
        unsealed,
      };
    }

    const refreshed = await refreshUnsealedSession(req, unsealed, nowMs);
    return { ...refreshed, unsealed: refreshed.authenticated ? unsealed : null };
  }

  async function resolveAuthFromRequest(req) {
    const session = await resolveAuthSession(req);
    return {
      authenticated: session.authenticated,
      user: session.user,
      refreshCookieHeader: session.refreshCookieHeader,
      clearedCookieHeader: session.clearedCookieHeader,
    };
  }

  async function updateEmail({ email, redirectTo = '', req } = {}, reqArg) {
    const validEmail = validateEmail(email);
    const resolvedReq = reqArg ?? req ?? { headers: {} };
    const emailRedirectTo = validateRedirectTo(
      redirectTo,
      resolvedReq,
      allowedRedirectOrigins,
      deriveRequestOrigin,
    );
    const client = requireSupabaseClient();

    let active = await resolveAuthSession(resolvedReq);
    if (!active.authenticated || !active.accessToken) {
      const err = createHttpError(401, 'Sign in with your email account to update your email.');
      if (active.clearedCookieHeader) err.clearedCookieHeader = active.clearedCookieHeader;
      throw err;
    }

    if (validEmail === String(active.user?.email || '').toLowerCase()) {
      throw createHttpError(400, 'New email must be different from your current email.');
    }

    const didInitialRefresh = Boolean(active.refreshCookieHeader);
    let updatedPayload;
    try {
      updatedPayload = await client.authUpdateUser({
        accessToken: active.accessToken,
        email: validEmail,
        emailRedirectTo,
      });
    } catch (err) {
      if (err && err.statusCode === 401 && !didInitialRefresh && active.refreshToken) {
        const refreshed = await refreshUnsealedSession(
          resolvedReq,
          {
            accessToken: active.accessToken,
            refreshToken: active.refreshToken,
            expiresAtMs: active.expiresAtMs,
            user: active.user,
          },
          nowFn(),
        );
        if (!refreshed.authenticated) {
          const authErr = createHttpError(401, 'Session expired. Please sign in again.');
          if (refreshed.clearedCookieHeader) authErr.clearedCookieHeader = refreshed.clearedCookieHeader;
          throw authErr;
        }
        active = refreshed;
        try {
          updatedPayload = await client.authUpdateUser({
            accessToken: active.accessToken,
            email: validEmail,
            emailRedirectTo,
          });
        } catch (retryErr) {
          if (retryErr && Number.isInteger(retryErr.statusCode) && retryErr.statusCode >= 400 && retryErr.statusCode < 500) {
            throw createHttpError(retryErr.statusCode, retryErr.message || 'Unable to update email.');
          }
          throw normalizeUpstreamServiceError(retryErr, 'Unable to update email.');
        }
      } else if (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
        throw createHttpError(err.statusCode, err.message || 'Unable to update email.');
      } else {
        throw normalizeUpstreamServiceError(err, 'Unable to update email.');
      }
    }

    const userObj =
      updatedPayload?.user && typeof updatedPayload.user === 'object' ? updatedPayload.user : updatedPayload;
    const pendingEmail =
      typeof userObj?.new_email === 'string' ? userObj.new_email.trim().toLowerCase() : '';
    const confirmedEmail =
      typeof userObj?.email === 'string' ? userObj.email.trim().toLowerCase() : '';

    if (pendingEmail || (confirmedEmail && confirmedEmail !== validEmail)) {
      return {
        status: 'confirmation_required',
        email: active.user.email,
        pendingEmail: pendingEmail || validEmail,
        user: active.user,
        cookieHeader: active.refreshCookieHeader || null,
        message: `Confirmation sent to ${pendingEmail || validEmail}. Check your email inbox(es) to finish updating.`,
      };
    }

    const nextUser = {
      id: active.user.id,
      email: confirmedEmail || validEmail,
    };
    const nextCookieHeader = await issueCookieHeader(
      {
        accessToken: active.accessToken,
        refreshToken: active.refreshToken,
        expiresAtMs: active.expiresAtMs,
        user: nextUser,
      },
      resolvedReq,
    );

    return {
      status: 'updated',
      email: nextUser.email,
      pendingEmail: '',
      user: nextUser,
      cookieHeader: nextCookieHeader,
      message: `Account email updated to ${nextUser.email}.`,
    };
  }

  async function signOut(req) {
    const clearedCookieHeader = buildClearCookieHeader(req);
    const cookies = parseCookies(req);
    const rawCookie = cookies[COOKIE_NAME];
    if (typeof rawCookie === 'string' && rawCookie.length > 0) {
      try {
        const key = await getCookieKey();
        const unsealed = unsealAuthPayload(key, rawCookie);
        if (unsealed?.accessToken && supabaseClient && typeof supabaseClient.authSignOut === 'function') {
          await supabaseClient.authSignOut({ accessToken: unsealed.accessToken });
        }
      } catch {
        // Best-effort server-side revocation; always return expired cookie header.
      }
    }
    return { clearedCookieHeader };
  }

  async function startGoogleOAuth({ redirectTo = '', req } = {}, reqArg) {
    const client = requireSupabaseClient();
    const baseUrl = typeof client.url === 'string' ? client.url.trim() : '';
    if (!baseUrl) {
      throw createHttpError(500, 'Supabase URL is not configured.');
    }
    const resolvedReq = reqArg ?? req ?? { headers: {} };
    const cleanRedirect = validateRedirectTo(
      redirectTo,
      resolvedReq,
      allowedRedirectOrigins,
      deriveRequestOrigin,
    );
    const fallbackOrigin =
      typeof deriveRequestOrigin === 'function' ? deriveRequestOrigin(resolvedReq) : '';
    const finalRedirect = cleanRedirect || (fallbackOrigin ? `${fallbackOrigin}/` : '');
    if (!finalRedirect) {
      throw createHttpError(400, 'Unable to determine a safe OAuth redirect URL.');
    }

    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const pkceCookieHeader = await issuePkceCookieHeader(
      {
        codeVerifier,
        expiresAtMs: nowFn() + PKCE_COOKIE_MAX_AGE_SECONDS * 1000,
      },
      resolvedReq,
    );

    const authorizeUrl = new URL(`${baseUrl}/auth/v1/authorize`);
    authorizeUrl.searchParams.set('provider', 'google');
    authorizeUrl.searchParams.set('redirect_to', finalRedirect);
    authorizeUrl.searchParams.set('code_challenge', codeChallenge);
    authorizeUrl.searchParams.set('code_challenge_method', 's256');
    authorizeUrl.searchParams.set('prompt', 'select_account');

    return {
      authorizeUrl: authorizeUrl.toString(),
      pkceCookieHeader,
    };
  }

  async function completeOAuthCode({ code = '', req } = {}, reqArg) {
    const cleanCode = typeof code === 'string' ? code.trim() : '';
    if (!cleanCode) {
      throw createHttpError(400, 'Missing OAuth authorization code.');
    }
    const resolvedReq = reqArg ?? req ?? { headers: {} };
    const clearPkceCookieHeader = buildClearPkceCookieHeader(resolvedReq);
    const cookies = parseCookies(resolvedReq);
    const rawPkce = cookies[PKCE_COOKIE_NAME];
    if (typeof rawPkce !== 'string' || rawPkce.length === 0) {
      const err = createHttpError(400, 'Google sign-in session expired or missing. Please try again.');
      err.clearPkceCookieHeader = clearPkceCookieHeader;
      throw err;
    }

    const key = await getCookieKey();
    const unsealedPkce = unsealPkcePayload(key, rawPkce);
    if (!unsealedPkce || unsealedPkce.expiresAtMs <= nowFn()) {
      const err = createHttpError(400, 'Google sign-in session expired. Please try again.');
      err.clearPkceCookieHeader = clearPkceCookieHeader;
      throw err;
    }

    const client = requireSupabaseClient();
    let payload;
    try {
      payload = await client.authExchangePkce({
        authCode: cleanCode,
        codeVerifier: unsealedPkce.codeVerifier,
      });
    } catch (err) {
      if (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
        const authErr = createHttpError(401, err.message || 'Invalid or expired Google sign-in code.');
        authErr.clearPkceCookieHeader = clearPkceCookieHeader;
        throw authErr;
      }
      const svcErr = normalizeUpstreamServiceError(err, 'Unable to complete Google sign-in.');
      svcErr.clearPkceCookieHeader = clearPkceCookieHeader;
      throw svcErr;
    }

    const session = extractAuthSession(payload, nowFn());
    if (!session.accessToken) {
      const err = createHttpError(503, 'Supabase OAuth exchange did not return an access token.');
      err.clearPkceCookieHeader = clearPkceCookieHeader;
      throw err;
    }

    const user = await resolveUserIdentity(client, session);
    const cookieHeader = await issueCookieHeader(
      {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        expiresAtMs: session.expiresAtMs,
        user,
      },
      resolvedReq,
    );

    return {
      user,
      cookieHeader,
      clearPkceCookieHeader,
    };
  }

  async function loadUserState(userId) {
    const cleanUserId = normalizeUserId(userId);
    const store = requireStorage();
    const loaded = await store.loadUserWatchlist(cleanUserId);
    const parsedState = parseStateObject(loaded?.state ?? loaded);
    const region = normalizeRegion(loaded?.region, 'US');
    const reconciled = reconcileExpired(parsedState, nowFn());

    if (reconciled.changed && typeof store.updateUserWatchlist === 'function') {
      const persisted = await store.updateUserWatchlist(
        cleanUserId,
        ({ state: latestState, region: latestRegion }) => {
          const latestParsed = parseStateObject(latestState);
          const latestReconciled = reconcileExpired(latestParsed, nowFn());
          const resolvedRegion = normalizeRegion(latestRegion, region);
          return {
            state: latestReconciled.state,
            region: resolvedRegion,
            changed: latestReconciled.changed,
          };
        },
      );
      return {
        state: persisted?.state ? parseStateObject(persisted.state) : reconciled.state,
        region: persisted?.region !== undefined ? normalizeRegion(persisted.region, region) : region,
      };
    }

    return {
      state: reconciled.state,
      region,
    };
  }

  async function mutateUserState(userId, mutatorFn) {
    const cleanUserId = normalizeUserId(userId);
    if (typeof mutatorFn !== 'function') {
      throw createHttpError(500, 'State mutator function is required.');
    }
    const store = requireStorage();

    const updated = await store.updateUserWatchlist(
      cleanUserId,
      async ({ state: rawState, region: rawRegion }) => {
        const currentState = parseStateObject(rawState);
        const currentRegion = normalizeRegion(rawRegion, 'US');
        const reconciled = reconcileExpired(currentState, nowFn());
        const outcome = await mutatorFn({
          state: reconciled.state,
          region: currentRegion,
        });

        const mutatorChanged = Boolean(outcome && outcome.changed !== false);
        const directStateShape =
          outcome &&
          !('state' in outcome) &&
          !('next' in outcome) &&
          (Array.isArray(outcome.activeQueue) || Array.isArray(outcome.archived));
        const nextState = mutatorChanged
          ? parseStateObject(
              outcome.state ?? outcome.next ?? (directStateShape ? outcome : reconciled.state),
            )
          : reconciled.state;
        const nextRegion =
          mutatorChanged && outcome?.region !== undefined
            ? normalizeRegion(outcome.region, currentRegion)
            : currentRegion;

        return {
          state: nextState,
          region: nextRegion,
          changed: reconciled.changed || mutatorChanged,
        };
      },
    );

    return {
      state: parseStateObject(updated?.state ?? updated),
      region: normalizeRegion(updated?.region, 'US'),
      changed: Boolean(updated?.changed),
    };
  }

  return {
    signUp,
    signIn,
    completeFromTokens,
    resolveAuthFromRequest,
    updateEmail,
    startGoogleOAuth,
    completeOAuthCode,
    signOut,
    buildClearCookieHeader,
    buildClearPkceCookieHeader,
    loadUserState,
    mutateUserState,
  };
}
