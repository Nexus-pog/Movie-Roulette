import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { parseStateObject } from './state.js';
import { parseRecommendationsObject } from './recommendations.js';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_KEY_PREFIX = 'cinema-roulette:';
const MAX_CAS_ATTEMPTS = 8;

const CAS_LUA_SCRIPT = [
  "local cur = redis.call('GET', KEYS[1])",
  "if (not cur and ARGV[1] == '') or (cur == ARGV[1]) then",
  "  redis.call('SET', KEYS[1], ARGV[2])",
  '  return 1',
  'end',
  'return 0',
].join('\n');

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

function extractNextValue(outcome) {
  return outcome.next ?? outcome.state ?? outcome.record;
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

  async function updateKeyWithCas(fullKey, parseFn, mutatorFn) {
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      const raw = await runCommand(['GET', fullKey]);
      const expected = typeof raw === 'string' ? raw : '';
      const current = parseFn(parseJsonSafe(raw));
      const outcome = await mutatorFn(current);
      if (!outcome || outcome.changed === false) {
        return outcome && outcome.value !== undefined ? outcome.value : current;
      }
      const nextPayload = extractNextValue(outcome);
      const nextSerialized = JSON.stringify(nextPayload);
      const swapped = await runCommand(['EVAL', CAS_LUA_SCRIPT, 1, fullKey, expected, nextSerialized]);
      if (swapped === 1 || swapped === true || swapped === '1') {
        return outcome.value !== undefined ? outcome.value : nextPayload;
      }
    }
    throw storageError('Cloud persistence conflict — please retry.', 503);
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
    updateState(mutatorFn) {
      return updateKeyWithCas(`${prefix}state`, parseStateObject, mutatorFn);
    },
    async loadRecommendations() {
      const raw = await runCommand(['GET', `${prefix}recommendations`]);
      return parseRecommendationsObject(parseJsonSafe(raw));
    },
    async saveRecommendations(recState) {
      await runCommand(['SET', `${prefix}recommendations`, JSON.stringify(recState)]);
    },
    updateRecommendations(mutatorFn) {
      return updateKeyWithCas(`${prefix}recommendations`, parseRecommendationsObject, mutatorFn);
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
    updateSessionRecord(normalizedId, mutatorFn) {
      return updateKeyWithCas(
        `${prefix}session:${sessionHashHex(normalizedId)}`,
        parseSessionRecordObject,
        mutatorFn,
      );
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
  const pathLocks = new Map();

  function withPathLock(targetPath, fn) {
    const prev = pathLocks.get(targetPath) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => {
        if (pathLocks.get(targetPath) === tail) pathLocks.delete(targetPath);
      },
      () => {
        if (pathLocks.get(targetPath) === tail) pathLocks.delete(targetPath);
      },
    );
    pathLocks.set(targetPath, tail);
    return run;
  }

  function sessionPathFor(normalizedId) {
    return path.join(resolvedSessionsDir, `${sessionHashHex(normalizedId)}.json`);
  }

  async function readJsonFileSafe(filePath) {
    try {
      const raw = await fsPromises.readFile(filePath, 'utf8');
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async function writeFileAtomic(filePath, payloadStr, mode = undefined) {
    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await fsPromises.writeFile(
        tmpPath,
        payloadStr,
        mode !== undefined ? { encoding: 'utf8', mode } : 'utf8',
      );
      await fsPromises.rename(tmpPath, filePath);
      if (mode !== undefined) {
        try {
          await fsPromises.chmod(filePath, mode);
        } catch {
          // Ignore on filesystems without POSIX chmod support
        }
      }
    } catch (err) {
      try {
        await fsPromises.unlink(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  return {
    backend: 'fs',
    async loadState() {
      return parseStateObject(await readJsonFileSafe(resolvedStatePath));
    },
    async saveState(state) {
      await withPathLock(resolvedStatePath, () =>
        writeFileAtomic(resolvedStatePath, JSON.stringify(state, null, 2)),
      );
    },
    updateState(mutatorFn) {
      return withPathLock(resolvedStatePath, async () => {
        const current = parseStateObject(await readJsonFileSafe(resolvedStatePath));
        const outcome = await mutatorFn(current);
        if (!outcome || outcome.changed === false) {
          return outcome && outcome.value !== undefined ? outcome.value : current;
        }
        const nextPayload = extractNextValue(outcome);
        await writeFileAtomic(resolvedStatePath, JSON.stringify(nextPayload, null, 2));
        return outcome.value !== undefined ? outcome.value : nextPayload;
      });
    },
    async loadRecommendations() {
      return parseRecommendationsObject(await readJsonFileSafe(resolvedRecPath));
    },
    async saveRecommendations(recState) {
      await withPathLock(resolvedRecPath, () =>
        writeFileAtomic(resolvedRecPath, JSON.stringify(recState, null, 2)),
      );
    },
    updateRecommendations(mutatorFn) {
      return withPathLock(resolvedRecPath, async () => {
        const current = parseRecommendationsObject(await readJsonFileSafe(resolvedRecPath));
        const outcome = await mutatorFn(current);
        if (!outcome || outcome.changed === false) {
          return outcome && outcome.value !== undefined ? outcome.value : current;
        }
        const nextPayload = extractNextValue(outcome);
        await writeFileAtomic(resolvedRecPath, JSON.stringify(nextPayload, null, 2));
        return outcome.value !== undefined ? outcome.value : nextPayload;
      });
    },
    async loadOrCreateAuthSecret() {
      await fsPromises.mkdir(resolvedSessionsDir, { recursive: true });
      const secretPath = path.join(resolvedSessionsDir, '.auth-secret');
      try {
        const existing = (await fsPromises.readFile(secretPath, 'utf8')).trim();
        if (existing.length > 0) return existing;
      } catch {
        // Create atomically below
      }
      const candidate = crypto.randomBytes(32).toString('hex');
      try {
        await fsPromises.writeFile(secretPath, candidate, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        return candidate;
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          const winner = (await fsPromises.readFile(secretPath, 'utf8')).trim();
          if (winner.length > 0) return winner;
        }
        await writeFileAtomic(secretPath, candidate, 0o600);
        return candidate;
      }
    },
    async loadSessionRecord(normalizedId) {
      return parseSessionRecordObject(await readJsonFileSafe(sessionPathFor(normalizedId)));
    },
    async createSessionRecordIfAbsent(normalizedId, record) {
      await fsPromises.mkdir(resolvedSessionsDir, { recursive: true });
      const filePath = sessionPathFor(normalizedId);
      try {
        await fsPromises.writeFile(filePath, JSON.stringify(record, null, 2), {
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
      const filePath = sessionPathFor(normalizedId);
      await withPathLock(filePath, () =>
        writeFileAtomic(filePath, JSON.stringify(record, null, 2), 0o600),
      );
    },
    updateSessionRecord(normalizedId, mutatorFn) {
      const filePath = sessionPathFor(normalizedId);
      return withPathLock(filePath, async () => {
        const current = parseSessionRecordObject(await readJsonFileSafe(filePath));
        const outcome = await mutatorFn(current);
        if (!outcome || outcome.changed === false) {
          return outcome && outcome.value !== undefined ? outcome.value : current;
        }
        const nextPayload = extractNextValue(outcome);
        await writeFileAtomic(filePath, JSON.stringify(nextPayload, null, 2), 0o600);
        return outcome.value !== undefined ? outcome.value : nextPayload;
      });
    },
  };
}

/**
 * Create a unified persistent storage adapter selecting Upstash Redis REST when configured,
 * or atomic local filesystem storage otherwise.
 * Rejects partial Upstash configuration to avoid silent ephemeral fallback.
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
  if (Boolean(cleanUrl) !== Boolean(cleanToken)) {
    throw storageError(
      'Both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured together.',
      500,
    );
  }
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
