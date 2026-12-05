import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadState, saveState, parseStateObject } from './state.js';
import {
  loadRecommendationsState,
  saveRecommendationsState,
  parseRecommendationsObject,
} from './recommendations.js';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_KEY_PREFIX = 'cinema-roulette:';

function storageError(message, statusCode = 503) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function sessionHashHex(normalizedId) {
  return crypto.createHash('sha256').update(String(normalizedId)).digest('hex').slice(0, 32);
}

/**
 * Parse and sanitize a raw session record object consistently across storage backends.
 * @param {unknown} parsed
 */
export function parseSessionRecordObject(parsed) {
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

  const { activeQueue, archived } = parseStateObject(parsed);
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

function parseJsonSafe(rawText) {
  if (typeof rawText !== 'string' || rawText.trim() === '') return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

function validateUpstashUrl(rawUrl) {
  const clean = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : '';
  if (!clean) return '';
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw storageError('Invalid UPSTASH_REDIS_REST_URL configuration.', 500);
  }
  const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw storageError('UPSTASH_REDIS_REST_URL must use https.', 500);
  }
  return clean;
}

function createUpstashTransport({ url, token, keyPrefix, fetchImpl, timeoutMs }) {
  const cleanUrl = validateUpstashUrl(url);
  const cleanToken = String(token || '').trim();
  const prefix = typeof keyPrefix === 'string' && keyPrefix.trim() ? keyPrefix.trim() : DEFAULT_KEY_PREFIX;

  async function runCommand(args) {
    let res;
    try {
      res = await fetchImpl(cleanUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw storageError('Cloud persistence temporarily unreachable.', 503);
    }

    if (!res || !res.ok) {
      throw storageError('Cloud persistence request failed.', 503);
    }

    let payload;
    try {
      payload = await res.json();
    } catch {
      throw storageError('Invalid cloud persistence response.', 503);
    }
    if (payload && payload.error) {
      throw storageError('Cloud persistence command failed.', 503);
    }
    return payload?.result ?? null;
  }

  return {
    backend: 'upstash',
    async loadState() {
      const raw = await runCommand(['GET', `${prefix}state`]);
      return parseStateObject(parseJsonSafe(raw));
    },
    async saveState(state) {
      await runCommand(['SET', `${prefix}state`, JSON.stringify(state)]);
    },
    async loadRecommendations() {
      const raw = await runCommand(['GET', `${prefix}recommendations`]);
      return parseRecommendationsObject(parseJsonSafe(raw));
    },
    async saveRecommendations(recState) {
      await runCommand(['SET', `${prefix}recommendations`, JSON.stringify(recState)]);
    },
    async loadOrCreateAuthSecret() {
      const key = `${prefix}auth-secret`;
      const existing = await runCommand(['GET', key]);
      if (typeof existing === 'string' && existing.trim().length > 0) {
        return existing.trim();
      }
      const candidate = crypto.randomBytes(32).toString('hex');
      const setRes = await runCommand(['SET', key, candidate, 'NX']);
      if (setRes === 'OK') {
        return candidate;
      }
      const winner = await runCommand(['GET', key]);
      return typeof winner === 'string' && winner.trim().length > 0 ? winner.trim() : candidate;
    },
    async loadSessionRecord(normalizedId) {
      const raw = await runCommand(['GET', `${prefix}session:${sessionHashHex(normalizedId)}`]);
      return parseSessionRecordObject(parseJsonSafe(raw));
    },
    async createSessionRecordIfAbsent(normalizedId, record) {
      const res = await runCommand([
        'SET',
        `${prefix}session:${sessionHashHex(normalizedId)}`,
        JSON.stringify(record),
        'NX',
      ]);
      return res === 'OK';
    },
    async saveSessionRecord(normalizedId, record) {
      await runCommand([
        'SET',
        `${prefix}session:${sessionHashHex(normalizedId)}`,
        JSON.stringify(record),
      ]);
    },
  };
}

function createFsTransport({ statePath, recommendationsPath, sessionsDir }) {
  const resolvedStatePath = statePath ? path.resolve(statePath) : path.resolve('state.json');
  const resolvedRecPath = recommendationsPath
    ? path.resolve(recommendationsPath)
    : path.join(path.dirname(resolvedStatePath), 'recommendations.json');
  const resolvedSessionsDir = sessionsDir
    ? path.resolve(sessionsDir)
    : path.join(path.dirname(resolvedStatePath), 'sessions');

  function sessionPathFor(normalizedId) {
    return path.join(resolvedSessionsDir, `${sessionHashHex(normalizedId)}.json`);
  }

  function writeFileMode600Atomic(filePath, payloadStr) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, payloadStr, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, filePath);
      try {
        fs.chmodSync(filePath, 0o600);
      } catch {
        // Ignore on filesystems without POSIX chmod support
      }
    } catch (err) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  return {
    backend: 'fs',
    async loadState() {
      return loadState(resolvedStatePath);
    },
    async saveState(state) {
      saveState(resolvedStatePath, state);
    },
    async loadRecommendations() {
      return loadRecommendationsState(resolvedRecPath);
    },
    async saveRecommendations(recState) {
      saveRecommendationsState(resolvedRecPath, recState);
    },
    async loadOrCreateAuthSecret() {
      fs.mkdirSync(resolvedSessionsDir, { recursive: true });
      const secretPath = path.join(resolvedSessionsDir, '.auth-secret');
      try {
        const existing = fs.readFileSync(secretPath, 'utf8').trim();
        if (existing.length > 0) return existing;
      } catch {
        // Create atomically below
      }
      const candidate = crypto.randomBytes(32).toString('hex');
      try {
        fs.writeFileSync(secretPath, candidate, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        return candidate;
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          const winner = fs.readFileSync(secretPath, 'utf8').trim();
          if (winner.length > 0) return winner;
        }
        writeFileMode600Atomic(secretPath, candidate);
        return candidate;
      }
    },
    async loadSessionRecord(normalizedId) {
      const filePath = sessionPathFor(normalizedId);
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        return parseSessionRecordObject(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    async createSessionRecordIfAbsent(normalizedId, record) {
      fs.mkdirSync(resolvedSessionsDir, { recursive: true });
      const filePath = sessionPathFor(normalizedId);
      try {
        fs.writeFileSync(filePath, JSON.stringify(record, null, 2), {
          encoding: 'utf8',
          mode: 0o600,
          flag: 'wx',
        });
        return true;
      } catch (err) {
        if (err && err.code === 'EEXIST') return false;
        throw err;
      }
    },
    async saveSessionRecord(normalizedId, record) {
      writeFileMode600Atomic(sessionPathFor(normalizedId), JSON.stringify(record, null, 2));
    },
  };
}

/**
 * Create a unified persistent storage adapter selecting Upstash Redis REST when configured,
 * or atomic local filesystem storage otherwise.
 * @param {object} [options]
 */
export function createStorageAdapter({
  statePath,
  recommendationsPath,
  sessionsDir,
  upstashUrl = '',
  upstashToken = '',
  keyPrefix = DEFAULT_KEY_PREFIX,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const cleanUrl = typeof upstashUrl === 'string' ? upstashUrl.trim() : '';
  const cleanToken = typeof upstashToken === 'string' ? upstashToken.trim() : '';
  if (cleanUrl && cleanToken) {
    return createUpstashTransport({
      url: cleanUrl,
      token: cleanToken,
      keyPrefix,
      fetchImpl,
      timeoutMs,
    });
  }
  return createFsTransport({ statePath, recommendationsPath, sessionsDir });
}
