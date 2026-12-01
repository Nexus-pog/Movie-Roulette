import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadState, saveState, reconcileExpired } from './state.js';

const scryptAsync = promisify(crypto.scrypt);

const SESSION_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const COOKIE_NAME = 'cr_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const INVALID_CREDENTIALS_MESSAGE = 'Invalid session ID or password.';

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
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

function loadOrCreateAuthSecret(sessionsDir, explicitSecret) {
  if (typeof explicitSecret === 'string' && explicitSecret.trim().length > 0) {
    return explicitSecret;
  }

  fs.mkdirSync(sessionsDir, { recursive: true });
  const secretPath = path.join(sessionsDir, '.auth-secret');
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length > 0) {
      return existing;
    }
  } catch {
    // Secret does not exist yet; create atomically below.
  }

  const secret = crypto.randomBytes(32).toString('hex');
  const tmpPath = `${secretPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, secret, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, secretPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
  return secret;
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

function loadSessionRecord(filePath) {
  if (!fs.existsSync(filePath)) return null;
  let parsed;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  if (
    typeof parsed.id !== 'string' ||
    typeof parsed.passwordSalt !== 'string' ||
    typeof parsed.passwordHash !== 'string' ||
    !Number.isInteger(parsed.tokenVersion) ||
    !Number.isFinite(parsed.createdAt)
  ) {
    return null;
  }

  const { activeQueue, archived } = loadState(filePath);
  return {
    version: Number.isInteger(parsed.version) ? parsed.version : 1,
    id: parsed.id,
    createdAt: parsed.createdAt,
    passwordSalt: parsed.passwordSalt,
    passwordHash: parsed.passwordHash,
    tokenVersion: parsed.tokenVersion,
    activeQueue,
    archived,
  };
}

function saveSessionRecord(filePath, record) {
  saveState(filePath, record);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms/filesystems without POSIX chmod support
  }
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
 * Create a private, hashed-filename session store and auth manager.
 * @param {{ sessionsDir: string, authSecret?: string, loginRateLimit?: { maxAttempts?: number, windowMs?: number } }} options
 */
export function createSessionManager({ sessionsDir, authSecret, loginRateLimit } = {}) {
  if (!sessionsDir || typeof sessionsDir !== 'string') {
    throw new Error('sessionsDir must be a non-empty path string.');
  }

  const signingSecret = loadOrCreateAuthSecret(sessionsDir, authSecret);
  const maxAttempts = loginRateLimit?.maxAttempts ?? 10;
  const maxRegisterAttempts = loginRateLimit?.maxRegistrations ?? 15;
  const windowMs = loginRateLimit?.windowMs ?? 5 * 60 * 1000;

  // Precompute dummy credentials once so missing-ID login attempts execute a real scrypt check.
  const dummySalt = crypto.randomBytes(16).toString('hex');
  const dummyHashPromise = hashPassword('__spin_the_wheel_dummy_password__', dummySalt);

  // Per-session async mutex queue & per-client sliding-window trackers.
  const sessionLocks = new Map();
  const failedAttempts = new Map();
  const registerAttempts = new Map();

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

  function pruneAttemptsIn(store, key, nowMs) {
    const timestamps = store.get(key);
    if (!timestamps) return [];
    const active = timestamps.filter((ts) => (nowMs - ts) < windowMs);
    if (active.length === 0) {
      store.delete(key);
    } else {
      store.set(key, active);
    }
    return active;
  }

  function recordAttemptIn(store, key, nowMs) {
    if (store.size > 1000) {
      for (const existingKey of store.keys()) {
        pruneAttemptsIn(store, existingKey, nowMs);
      }
    }
    const active = pruneAttemptsIn(store, key, nowMs);
    active.push(nowMs);
    store.set(key, active);
  }

  function signSessionToken(record, nowMs) {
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

  function buildSessionCookieHeader(record, nowMs, isSecure = false) {
    const token = signSessionToken(record, nowMs);
    return `${COOKIE_NAME}=${token}; ${buildCookieAttributes(SESSION_MAX_AGE_SECONDS, isSecure)}`;
  }

  function verifySessionToken(token, nowMs) {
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

  function reconcileRecordIfNeeded(record, filePath, nowMs) {
    const reconciled = reconcileExpired(
      { activeQueue: record.activeQueue, archived: record.archived },
      nowMs,
    );
    if (!reconciled.changed) {
      return { record, changed: false };
    }
    const updated = {
      ...record,
      activeQueue: reconciled.state.activeQueue,
      archived: reconciled.state.archived,
    };
    saveSessionRecord(filePath, updated);
    return { record: updated, changed: true };
  }

  async function registerSession(rawId, rawPassword, nowMs = Date.now(), isSecure = false, clientKey = '127.0.0.1') {
    const ipKey = `reg:${normalizeClientKey(clientKey)}`;
    const recentRegs = pruneAttemptsIn(registerAttempts, ipKey, nowMs);
    if (recentRegs.length >= maxRegisterAttempts) {
      throw createHttpError(429, 'Too many session registrations. Please wait a few minutes.');
    }

    const idCheck = validateSessionId(rawId);
    if (!idCheck.ok) {
      throw createHttpError(400, idCheck.error);
    }
    const pwCheck = validatePassword(rawPassword);
    if (!pwCheck.ok) {
      throw createHttpError(400, pwCheck.error);
    }

    recordAttemptIn(registerAttempts, ipKey, nowMs);

    const id = idCheck.id;
    const filePath = sessionFilePath(sessionsDir, id);

    return serializeSessionMutation(id, async () => {
      if (fs.existsSync(filePath)) {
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

      saveSessionRecord(filePath, record);
      return {
        session: sanitizeSessionForClient(record),
        cookieHeader: buildSessionCookieHeader(record, nowMs, isSecure),
      };
    });
  }

  async function loginSession(rawId, rawPassword, clientKey = '127.0.0.1', nowMs = Date.now(), isSecure = false) {
    const ip = normalizeClientKey(clientKey);
    const ipBucketKey = `ip:${ip}`;
    const recentIpFailures = pruneAttemptsIn(failedAttempts, ipBucketKey, nowMs);
    if (recentIpFailures.length >= maxAttempts * 3) {
      throw createHttpError(429, 'Too many login attempts. Please wait a few minutes.');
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
    const pairBucketKey = `pair:${ip}::${id}`;
    const recentPairFailures = pruneAttemptsIn(failedAttempts, pairBucketKey, nowMs);
    if (recentPairFailures.length >= maxAttempts) {
      throw createHttpError(429, 'Too many login attempts. Please wait a few minutes.');
    }

    const filePath = sessionFilePath(sessionsDir, id);
    const record = loadSessionRecord(filePath);

    if (!record) {
      const dummyHash = await dummyHashPromise;
      await verifyPassword(rawPassword, dummySalt, dummyHash);
      recordAttemptIn(failedAttempts, pairBucketKey, nowMs);
      recordAttemptIn(failedAttempts, ipBucketKey, nowMs);
      throw createHttpError(401, INVALID_CREDENTIALS_MESSAGE);
    }

    const matches = await verifyPassword(rawPassword, record.passwordSalt, record.passwordHash);
    if (!matches) {
      recordAttemptIn(failedAttempts, pairBucketKey, nowMs);
      recordAttemptIn(failedAttempts, ipBucketKey, nowMs);
      throw createHttpError(401, INVALID_CREDENTIALS_MESSAGE);
    }

    failedAttempts.delete(pairBucketKey);

    const activeRecord = await serializeSessionMutation(id, async () => {
      const latest = loadSessionRecord(filePath);
      if (!latest) {
        throw createHttpError(401, INVALID_CREDENTIALS_MESSAGE);
      }
      const { record: reconciledRecord } = reconcileRecordIfNeeded(latest, filePath, nowMs);
      return reconciledRecord;
    });

    return {
      session: sanitizeSessionForClient(activeRecord),
      cookieHeader: buildSessionCookieHeader(activeRecord, nowMs, isSecure),
    };
  }

  async function authenticateRequest(req, nowMs = Date.now()) {
    const token = parseSessionCookie(req);
    const payload = verifySessionToken(token, nowMs);
    if (!payload) {
      return null;
    }

    const filePath = sessionFilePath(sessionsDir, payload.sid);
    const record = loadSessionRecord(filePath);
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
      const latest = loadSessionRecord(filePath);
      if (!latest || latest.id !== payload.sid || latest.tokenVersion !== payload.ver) {
        return null;
      }
      const { record: updated } = reconcileRecordIfNeeded(latest, filePath, nowMs);
      return sanitizeSessionForClient(updated);
    });
  }

  function buildLogoutCookieHeader(isSecure = false) {
    return `${COOKIE_NAME}=; ${buildCookieAttributes(0, isSecure)}`;
  }

  async function revokeSessionTokens(sessionId) {
    const idCheck = validateSessionId(sessionId);
    if (!idCheck.ok) return;
    const id = idCheck.id;
    const filePath = sessionFilePath(sessionsDir, id);

    await serializeSessionMutation(id, async () => {
      const record = loadSessionRecord(filePath);
      if (!record) return;
      saveSessionRecord(filePath, {
        ...record,
        tokenVersion: record.tokenVersion + 1,
      });
    });
  }

  async function mutateSessionState(sessionId, mutatorFn, nowMs = Date.now()) {
    const idCheck = validateSessionId(sessionId);
    if (!idCheck.ok) {
      throw createHttpError(400, idCheck.error);
    }
    const id = idCheck.id;
    const filePath = sessionFilePath(sessionsDir, id);

    return serializeSessionMutation(id, async () => {
      const record = loadSessionRecord(filePath);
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

      saveSessionRecord(filePath, updatedRecord);
      return sanitizeSessionForClient(updatedRecord);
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
