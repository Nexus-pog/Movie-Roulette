import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { reconcileExpired } from './state.js';
import { createStorageAdapter } from './storage.js';
import { createDistributedRateLimiter } from './rateLimiter.js';

const scryptAsync = promisify(crypto.scrypt);

const SESSION_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const COOKIE_NAME = 'cr_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const INVALID_CREDENTIALS_MESSAGE = 'Invalid session ID or password.';

function createHttpError(statusCode, message, retryAfterMs = 0) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (retryAfterMs > 0) {
    err.retryAfterMs = retryAfterMs;
  }
  return err;
}

/**
 * Validate and normalize a private Session ID.
 * @param {unknown} rawId
 * @returns {{ ok: true, id: string } | { ok: false, error: string }}
 */
export function validateSessionId(rawId) {
  if (typeof rawId !== 'string') {
    return { ok: false, error: 'Session ID must be a string.' };
  }
  const id = rawId.trim().toLowerCase();
  if (!SESSION_ID_REGEX.test(id)) {
    return {
      ok: false,
      error: 'Session ID must be 3–32 characters using letters, numbers, hyphens, or underscores, starting with a letter or number.',
    };
  }
  return { ok: true, id };
}

/**
 * Validate a session password without stripping meaningful outer/inner characters.
 * @param {unknown} rawPassword
 * @returns {{ ok: true, password: string } | { ok: false, error: string }}
 */
export function validatePassword(rawPassword) {
  if (typeof rawPassword !== 'string') {
    return { ok: false, error: 'Password must be a string.' };
  }
  if (rawPassword.trim().length === 0) {
    return { ok: false, error: 'Password cannot be empty or whitespace only.' };
  }
  if (rawPassword.length < 8 || rawPassword.length > 128) {
    return { ok: false, error: 'Password must be between 8 and 128 characters.' };
  }
  return { ok: true, password: rawPassword };
}

/**
 * Compute the hashed on-disk file path for a normalized Session ID.
 * @param {string} sessionsDir
 * @param {string} normalizedId
 * @returns {string}
 */
export function sessionFilePath(sessionsDir, normalizedId) {
  const hash = crypto.createHash('sha256').update(String(normalizedId)).digest('hex').slice(0, 32);
  return path.join(sessionsDir, `${hash}.json`);
}

/**
 * Strip authentication secrets and internal metadata from a session record.
 * @param {object} record
 * @returns {{ id: string, createdAt: number, activeQueue: Array<object>, archived: Array<object> }}
 */
export function sanitizeSessionForClient(record) {
  return {
    id: record.id,
    createdAt: record.createdAt,
    activeQueue: Array.isArray(record.activeQueue) ? record.activeQueue : [],
    archived: Array.isArray(record.archived) ? record.archived : [],
  };
}

async function hashPassword(password, saltHex) {
  const derived = await scryptAsync(password, saltHex, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
  return Buffer.from(derived).toString('hex');
}

async function verifyPassword(password, saltHex, expectedHashHex) {
  const derivedBuf = Buffer.from(await scryptAsync(password, saltHex, SCRYPT_KEYLEN, SCRYPT_OPTIONS));
  const expectedBuf = Buffer.from(expectedHashHex, 'hex');
  if (derivedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derivedBuf, expectedBuf);
}

function buildCookieAttributes(maxAgeSeconds, isSecure) {
  const securePart = isSecure === true ? '; Secure' : '';
  return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${securePart}`;
}

function parseSessionCookie(req) {
  const cookieHeader = req?.headers?.cookie;
  if (typeof cookieHeader !== 'string' || cookieHeader.trim().length === 0) {
    return null;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name === COOKIE_NAME) {
      return part.slice(eqIndex + 1).trim();
    }
  }
  return null;
}

/**
 * Create a private, hashed-key session store and auth manager.
 * @param {{ sessionsDir?: string, authSecret?: string, loginRateLimit?: { maxAttempts?: number, windowMs?: number }, storage?: object }} options
 */
export function createSessionManager({ sessionsDir, authSecret, loginRateLimit, storage } = {}) {
  if (!storage && (!sessionsDir || typeof sessionsDir !== 'string')) {
    throw new Error('sessionsDir must be a non-empty path string.');
  }

  const store = storage || createStorageAdapter({ sessionsDir });
  const rateLimiter = createDistributedRateLimiter({ storage: store });
  const explicitSecret =
    typeof authSecret === 'string' && authSecret.trim().length > 0 ? authSecret.trim() : null;
  if (explicitSecret && explicitSecret.length < 32) {
    throw createHttpError(500, 'SESSION_SECRET must be at least 32 characters.');
  }
  let secretPromise = explicitSecret ? Promise.resolve(explicitSecret) : null;

  function getSigningSecret() {
    if (!secretPromise) {
      secretPromise = store.loadOrCreateAuthSecret().catch((err) => {
        secretPromise = null;
        throw err;
      });
    }
    return secretPromise;
  }

  const maxAttempts = loginRateLimit?.maxAttempts ?? 10;
  const maxRegisterAttempts = loginRateLimit?.maxRegistrations ?? 5;
  const windowMs = loginRateLimit?.windowMs ?? 5 * 60 * 1000;
  const registerWindowMs = loginRateLimit?.windowMs ?? 15 * 60 * 1000;

  // Precompute dummy credentials once so missing-ID login attempts execute a real scrypt check.
  const dummySalt = crypto.randomBytes(16).toString('hex');
  const dummyHashPromise = hashPassword('__spin_the_wheel_dummy_password__', dummySalt);

  // Per-session async mutex queue.
  const sessionLocks = new Map();

  function serializeSessionMutation(sessionId, fn) {
    const prev = sessionLocks.get(sessionId) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => {
        if (sessionLocks.get(sessionId) === tail) {
          sessionLocks.delete(sessionId);
        }
      },
      () => {
        if (sessionLocks.get(sessionId) === tail) {
          sessionLocks.delete(sessionId);
        }
      },
    );
    sessionLocks.set(sessionId, tail);
    return run;
  }

  function normalizeClientKey(clientKey) {
    return typeof clientKey === 'string' && clientKey.trim().length > 0 ? clientKey.trim() : '127.0.0.1';
  }

  async function signSessionToken(record, nowMs) {
    const signingSecret = await getSigningSecret();
    const payload = {
      sid: record.id,
      ver: record.tokenVersion,
      iat: nowMs,
      exp: nowMs + SESSION_TTL_MS,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigB64 = crypto.createHmac('sha256', signingSecret).update(payloadB64).digest('base64url');
    return `${payloadB64}.${sigB64}`;
  }

  async function buildSessionCookieHeader(record, nowMs, isSecure = false) {
    const token = await signSessionToken(record, nowMs);
    return `${COOKIE_NAME}=${token}; ${buildCookieAttributes(SESSION_MAX_AGE_SECONDS, isSecure)}`;
  }

  async function verifySessionToken(token, nowMs) {
    if (typeof token !== 'string' || token.length === 0) return null;
    const dotIndex = token.indexOf('.');
    if (dotIndex <= 0 || token.indexOf('.', dotIndex + 1) !== -1) {
      return null;
    }

    const payloadB64 = token.slice(0, dotIndex);
    const sigB64 = token.slice(dotIndex + 1);
    if (!BASE64URL_REGEX.test(payloadB64) || !BASE64URL_REGEX.test(sigB64)) {
      return null;
    }

    const signingSecret = await getSigningSecret();
    const expectedSig = crypto.createHmac('sha256', signingSecret).update(payloadB64).digest();
    const providedSig = Buffer.from(sigB64, 'base64url');
    if (
      providedSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(providedSig, expectedSig) ||
      sigB64 !== expectedSig.toString('base64url')
    ) {
      return null;
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return null;
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      typeof payload.sid !== 'string' ||
      !validateSessionId(payload.sid).ok ||
      !Number.isInteger(payload.ver) ||
      payload.ver < 1 ||
      !Number.isFinite(payload.iat) ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= nowMs
    ) {
      return null;
    }

    return payload;
  }

  async function reconcileSessionIfNeeded(id, nowMs) {
    return store.updateSessionRecord(id, (record) => {
      if (!record) return { changed: false, value: null };
      const reconciled = reconcileExpired(
        { activeQueue: record.activeQueue, archived: record.archived },
        nowMs,
      );
      if (!reconciled.changed) {
        return { changed: false, value: record };
      }
      const updated = {
        ...record,
        activeQueue: reconciled.state.activeQueue,
        archived: reconciled.state.archived,
      };
      return { changed: true, next: updated, value: updated };
    });
  }

  async function registerSession(rawId, rawPassword, nowMs = Date.now(), isSecure = false, clientKey = '127.0.0.1') {
    const ipKey = `sess:reg:${normalizeClientKey(clientKey)}`;
    const regGate = await rateLimiter.check({
      bucketKey: ipKey,
      maxAttempts: maxRegisterAttempts,
      windowMs: registerWindowMs,
      nowMs,
    });
    if (!regGate.allowed) {
      throw createHttpError(
        429,
        'Too many session registrations. Please wait a few minutes.',
        regGate.retryAfterMs,
      );
    }

    const idCheck = validateSessionId(rawId);
    if (!idCheck.ok) {
      throw createHttpError(400, idCheck.error);
    }
    const pwCheck = validatePassword(rawPassword);
    if (!pwCheck.ok) {
      throw createHttpError(400, pwCheck.error);
    }

    const regConsume = await rateLimiter.consume({
      bucketKey: ipKey,
      maxAttempts: maxRegisterAttempts,
      windowMs: registerWindowMs,
      nowMs,
    });
    if (!regConsume.allowed) {
      throw createHttpError(
        429,
        'Too many session registrations. Please wait a few minutes.',
        regConsume.retryAfterMs,
      );
    }

    const id = idCheck.id;

    return serializeSessionMutation(id, async () => {
      if (await store.loadSessionRecord(id)) {
        const dummyHash = await dummyHashPromise;
        await verifyPassword(pwCheck.password, dummySalt, dummyHash);
        throw createHttpError(409, 'Session ID is unavailable.');
      }

      const passwordSalt = crypto.randomBytes(16).toString('hex');
      const passwordHash = await hashPassword(pwCheck.password, passwordSalt);
      const record = {
        version: 1,
        id,
        createdAt: nowMs,
        passwordSalt,
        passwordHash,
        tokenVersion: 1,
        activeQueue: [],
        archived: [],
      };

      const created = await store.createSessionRecordIfAbsent(id, record);
      if (!created) {
        throw createHttpError(409, 'Session ID is unavailable.');
      }
      return {
        session: sanitizeSessionForClient(record),
        cookieHeader: await buildSessionCookieHeader(record, nowMs, isSecure),
      };
    });
  }

  async function loginSession(rawId, rawPassword, clientKey = '127.0.0.1', nowMs = Date.now(), isSecure = false) {
    const ip = normalizeClientKey(clientKey);
    const ipBucketKey = `sess:ip:${ip}`;
    const ipGate = await rateLimiter.check({
      bucketKey: ipBucketKey,
      maxAttempts: maxAttempts * 3,
      windowMs,
      nowMs,
    });
    if (!ipGate.allowed) {
      throw createHttpError(429, 'Too many login attempts. Please wait a few minutes.', ipGate.retryAfterMs);
    }

    const idCheck = validateSessionId(rawId);
    if (!idCheck.ok) {
      throw createHttpError(400, idCheck.error);
    }
    if (typeof rawPassword !== 'string' || rawPassword.trim().length === 0) {
      throw createHttpError(400, 'Password is required.');
    }
    if (rawPassword.length > 128) {
      throw createHttpError(400, 'Password must be at most 128 characters.');
    }

    const id = idCheck.id;
    const pairBucketKey = `sess:pair:${ip}::${id}`;
    const pairGate = await rateLimiter.check({
      bucketKey: pairBucketKey,
      maxAttempts,
      windowMs,
      nowMs,
    });
    if (!pairGate.allowed) {
      throw createHttpError(429, 'Too many login attempts. Please wait a few minutes.', pairGate.retryAfterMs);
    }

    const record = await store.loadSessionRecord(id);

    if (!record) {
      const dummyHash = await dummyHashPromise;
      await verifyPassword(rawPassword, dummySalt, dummyHash);
      await rateLimiter.consume({ bucketKey: pairBucketKey, maxAttempts, windowMs, nowMs });
      await rateLimiter.consume({ bucketKey: ipBucketKey, maxAttempts: maxAttempts * 3, windowMs, nowMs });
      throw createHttpError(401, INVALID_CREDENTIALS_MESSAGE);
    }

    const matches = await verifyPassword(rawPassword, record.passwordSalt, record.passwordHash);
    if (!matches) {
      await rateLimiter.consume({ bucketKey: pairBucketKey, maxAttempts, windowMs, nowMs });
      await rateLimiter.consume({ bucketKey: ipBucketKey, maxAttempts: maxAttempts * 3, windowMs, nowMs });
      throw createHttpError(401, INVALID_CREDENTIALS_MESSAGE);
    }

    await rateLimiter.reset({ bucketKey: pairBucketKey });

    const activeRecord = await serializeSessionMutation(id, async () => {
      const reconciledRecord = await reconcileSessionIfNeeded(id, nowMs);
      if (!reconciledRecord) {
        throw createHttpError(401, INVALID_CREDENTIALS_MESSAGE);
      }
      return reconciledRecord;
    });

    return {
      session: sanitizeSessionForClient(activeRecord),
      cookieHeader: await buildSessionCookieHeader(activeRecord, nowMs, isSecure),
    };
  }

  async function authenticateRequest(req, nowMs = Date.now()) {
    const token = parseSessionCookie(req);
    const payload = await verifySessionToken(token, nowMs);
    if (!payload) {
      return null;
    }

    const record = await store.loadSessionRecord(payload.sid);
    if (!record || record.id !== payload.sid || record.tokenVersion !== payload.ver) {
      return null;
    }

    const preview = reconcileExpired(
      { activeQueue: record.activeQueue, archived: record.archived },
      nowMs,
    );
    if (!preview.changed) {
      return sanitizeSessionForClient(record);
    }

    return serializeSessionMutation(record.id, async () => {
      const updated = await store.updateSessionRecord(payload.sid, (latest) => {
        if (!latest || latest.id !== payload.sid || latest.tokenVersion !== payload.ver) {
          return { changed: false, value: null };
        }
        const reconciled = reconcileExpired(
          { activeQueue: latest.activeQueue, archived: latest.archived },
          nowMs,
        );
        if (!reconciled.changed) {
          return { changed: false, value: latest };
        }
        const nextRec = {
          ...latest,
          activeQueue: reconciled.state.activeQueue,
          archived: reconciled.state.archived,
        };
        return { changed: true, next: nextRec, value: nextRec };
      });
      return updated ? sanitizeSessionForClient(updated) : null;
    });
  }

  function buildLogoutCookieHeader(isSecure = false) {
    return `${COOKIE_NAME}=; ${buildCookieAttributes(0, isSecure)}`;
  }

  async function revokeSessionTokens(sessionId) {
    const idCheck = validateSessionId(sessionId);
    if (!idCheck.ok) return;
    const id = idCheck.id;

    await serializeSessionMutation(id, async () => {
      await store.updateSessionRecord(id, (record) => {
        if (!record) return { changed: false, value: null };
        return {
          changed: true,
          next: {
            ...record,
            tokenVersion: record.tokenVersion + 1,
          },
        };
      });
    });
  }

  async function mutateSessionState(sessionId, mutatorFn, nowMs = Date.now()) {
    const idCheck = validateSessionId(sessionId);
    if (!idCheck.ok) {
      throw createHttpError(400, idCheck.error);
    }
    const id = idCheck.id;

    return serializeSessionMutation(id, async () => {
      const updated = await store.updateSessionRecord(id, async (record) => {
        if (!record) {
          throw createHttpError(404, 'Session not found.');
        }

        const reconciled = reconcileExpired(
          { activeQueue: record.activeQueue, archived: record.archived },
          nowMs,
        );
        const nextState = await mutatorFn(reconciled.state);
        const updatedRecord = {
          version: record.version,
          id: record.id,
          createdAt: record.createdAt,
          passwordSalt: record.passwordSalt,
          passwordHash: record.passwordHash,
          tokenVersion: record.tokenVersion,
          activeQueue: Array.isArray(nextState?.activeQueue) ? nextState.activeQueue : reconciled.state.activeQueue,
          archived: Array.isArray(nextState?.archived) ? nextState.archived : reconciled.state.archived,
        };
        return { changed: true, next: updatedRecord, value: updatedRecord };
      });
      return sanitizeSessionForClient(updated);
    });
  }

  return {
    validateSessionId,
    validatePassword,
    registerSession,
    loginSession,
    authenticateRequest,
    buildLogoutCookieHeader,
    revokeSessionTokens,
    mutateSessionState,
  };
}
