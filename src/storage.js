import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { parseStateObject } from './state.js';
import { parseRecommendationsObject } from './recommendations.js';
import { createSupabaseClient } from './supabaseClient.js';
import { normalizeRegion } from './watchProviders.js';
import { createMemoryRateLimiter } from './rateLimiter.js';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_KEY_PREFIX = 'cinema-roulette:';
const MAX_CAS_ATTEMPTS = 8;
const ROOM_CODE_REGEX = /^[A-Z0-9_-]{2,32}$/;
const DEFAULT_ROOM_FILTERS = Object.freeze({
  pool: 'all',
  types: [],
  mood: null,
  recommendedOnly: false,
});

const CAS_LUA_SCRIPT = [
  "local cur = redis.call('GET', KEYS[1])",
  "if (not cur and ARGV[1] == '') or (cur == ARGV[1]) then",
  "  redis.call('SET', KEYS[1], ARGV[2])",
  '  return 1',
  'end',
  'return 0',
].join('\n');

const RATE_LIMIT_LUA_SCRIPT = [
  "local key = KEYS[1]",
  "local maxAttempts = tonumber(ARGV[1])",
  "local windowMs = tonumber(ARGV[2])",
  "local consume = tonumber(ARGV[3])",
  "local reset = tonumber(ARGV[4])",
  "if reset == 1 then",
  "  redis.call('DEL', key)",
  "  return { 1, 0, maxAttempts, 0 }",
  "end",
  "local current = tonumber(redis.call('GET', key) or '0')",
  "local ttl = redis.call('PTTL', key)",
  "if ttl < 0 then",
  "  current = 0",
  "end",
  "if current >= maxAttempts then",
  "  local retryMs = ttl > 0 and ttl or windowMs",
  "  if retryMs < 1000 then retryMs = 1000 end",
  "  return { 0, current, 0, retryMs }",
  "end",
  "if consume == 1 then",
  "  if current == 0 or ttl < 0 then",
  "    redis.call('SET', key, '1', 'PX', windowMs)",
  "    current = 1",
  "  else",
  "    current = redis.call('INCR', key)",
  "  end",
  "end",
  "local remaining = maxAttempts - current",
  "if remaining < 0 then remaining = 0 end",
  "return { 1, current, remaining, 0 }",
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

function extractSecretString(value) {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (value && typeof value === 'object' && typeof value.secret === 'string' && value.secret.trim().length > 0) {
    return value.secret.trim();
  }
  return '';
}

function normalizeRoomCode(rawCode) {
  if (typeof rawCode !== 'string') {
    throw storageError('Invalid room code.', 400);
  }
  const normalized = rawCode.trim().toUpperCase();
  if (!ROOM_CODE_REGEX.test(normalized)) {
    throw storageError('Invalid room code.', 400);
  }
  return normalized;
}

function normalizeUserId(rawUserId) {
  if (typeof rawUserId !== 'string' || !rawUserId.trim()) {
    throw storageError('User ID is required.', 400);
  }
  return rawUserId.trim();
}

function toEpochMs(value, fallback = null) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : fallback;
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const asNum = Number(trimmed);
      if (Number.isFinite(asNum)) return asNum;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : fallback;
  }
  return fallback;
}

function toIsoTimestamp(value, fallbackMs = Date.now()) {
  const ms = toEpochMs(value, fallbackMs);
  return new Date(ms).toISOString();
}

function normalizeRoomFilters(filters) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) {
    return { ...DEFAULT_ROOM_FILTERS, types: [] };
  }
  return {
    ...filters,
    pool: typeof filters.pool === 'string' && filters.pool.trim() ? filters.pool.trim() : 'all',
    types: Array.isArray(filters.types) ? [...filters.types] : [],
    mood: filters.mood ?? null,
    recommendedOnly: Boolean(filters.recommendedOnly),
  };
}

/**
 * Parse and normalize a watch room record from SQL snake_case or JS camelCase into canonical camelCase shape.
 * @param {unknown} raw
 * @param {string} [fallbackCode]
 */
export function parseRoomObject(raw, fallbackCode = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rawCode = raw.code ?? fallbackCode;
  if (typeof rawCode !== 'string' || !rawCode.trim()) {
    return null;
  }
  const code = rawCode.trim().toUpperCase();
  if (!ROOM_CODE_REGEX.test(code)) {
    return null;
  }

  const hostTokenHash = raw.hostTokenHash ?? raw.host_token_hash;
  const hostName = raw.hostName ?? raw.host_name;
  const topic = raw.topic;
  const createdAt = toEpochMs(raw.createdAt ?? raw.created_at);
  const expiresAt = toEpochMs(raw.expiresAt ?? raw.expires_at);

  if (
    typeof hostTokenHash !== 'string' ||
    !hostTokenHash ||
    typeof hostName !== 'string' ||
    !hostName ||
    typeof topic !== 'string' ||
    !topic ||
    !Number.isFinite(createdAt) ||
    !Number.isFinite(expiresAt)
  ) {
    return null;
  }

  return {
    code,
    hostTokenHash,
    hostName,
    topic,
    filters: normalizeRoomFilters(raw.filters),
    activeSpin: raw.activeSpin !== undefined ? raw.activeSpin : (raw.active_spin ?? null),
    knockout: raw.knockout ?? null,
    version: Number.isInteger(raw.version) && raw.version >= 1 ? raw.version : 1,
    createdAt,
    expiresAt,
  };
}

function requireValidRoomRecord(code, roomRecord) {
  const normalizedCode = normalizeRoomCode(code);
  const candidate =
    roomRecord && typeof roomRecord === 'object' && !Array.isArray(roomRecord)
      ? { ...roomRecord, code: normalizedCode }
      : null;
  const room = parseRoomObject(candidate, normalizedCode);
  if (!room) {
    throw storageError('Invalid watch room record.', 400);
  }
  return { code: normalizedCode, room };
}

function toWatchRoomPatch(room, versionOverride = null) {
  return {
    host_token_hash: room.hostTokenHash,
    host_name: room.hostName,
    topic: room.topic,
    filters: room.filters,
    active_spin: room.activeSpin,
    knockout: room.knockout,
    version: versionOverride !== null ? versionOverride : room.version,
    created_at: toIsoTimestamp(room.createdAt),
    expires_at: toIsoTimestamp(room.expiresAt),
  };
}

async function resolveRoomMutation(current, normalizedCode, mutatorFn) {
  const outcome = await mutatorFn(current);
  if (!outcome || outcome.changed === false) {
    const resolvedRoom = outcome && 'room' in outcome ? outcome.room : current;
    return { changed: false, room: resolvedRoom ?? null };
  }
  const candidate = outcome.room ?? outcome.next;
  const nextVersion = current ? current.version + 1 : 1;
  const nextRoom = parseRoomObject(
    candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      ? { ...candidate, code: normalizedCode, version: nextVersion }
      : null,
    normalizedCode,
  );
  if (!nextRoom) {
    throw storageError('Invalid watch room record.', 400);
  }
  return { changed: true, room: nextRoom };
}

function normalizeWatchlistRow(row) {
  const state = parseStateObject(row?.state ?? null);
  return {
    activeQueue: state.activeQueue,
    archived: state.archived,
    region: normalizeRegion(row?.region, 'US'),
    version: Number.isInteger(row?.version) ? row.version : 0,
  };
}

function unsupportedWatchlistError() {
  return storageError('Supabase storage backend is required for user watchlists.', 501);
}

const unsupportedWatchlistMethods = {
  async loadUserWatchlist() {
    throw unsupportedWatchlistError();
  },
  async upsertUserWatchlist() {
    throw unsupportedWatchlistError();
  },
  async updateUserWatchlist() {
    throw unsupportedWatchlistError();
  },
};

function createSupabaseTransport({ client, keyPrefix }) {
  const prefix = typeof keyPrefix === 'string' && keyPrefix.trim() ? keyPrefix.trim() : DEFAULT_KEY_PREFIX;
  const fallbackLimiter = createMemoryRateLimiter();
  let missingRpcWarned = false;

  async function insertIgnoreDuplicates(table, payload, onConflict) {
    try {
      const inserted = await client.restInsert(table, payload, {
        prefer: 'resolution=ignore-duplicates,return=representation',
        onConflict,
      });
      return inserted[0] || null;
    } catch (err) {
      if (err && err.statusCode === 409) {
        return null;
      }
      throw err;
    }
  }

  async function runCasLoop({ loadRow, attemptWrite }) {
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      const row = await loadRow();
      const result = await attemptWrite(row);
      if (result.done) {
        return result.value;
      }
    }
    throw storageError('Cloud persistence conflict — please retry.', 503);
  }

  async function loadSingleRow(table, pkCol, pkVal, select) {
    const rows = await client.restSelect(table, {
      [pkCol]: `eq.${pkVal}`,
      select,
      limit: 1,
    });
    return rows[0] || null;
  }

  function updateJsonColumnWithCas({ table, pkCol, pkVal, valueCol, parseFn, mutatorFn }) {
    return runCasLoop({
      loadRow: () => loadSingleRow(table, pkCol, pkVal, `${pkCol},${valueCol},version`),
      attemptWrite: async (row) => {
        const current = parseFn(row?.[valueCol] ?? null);
        const outcome = await mutatorFn(current);
        if (!outcome || outcome.changed === false) {
          return {
            done: true,
            value: outcome && outcome.value !== undefined ? outcome.value : current,
          };
        }
        const nextPayload = extractNextValue(outcome);
        if (!row) {
          const inserted = await insertIgnoreDuplicates(
            table,
            { [pkCol]: pkVal, [valueCol]: nextPayload, version: 1 },
            pkCol,
          );
          if (!inserted) return { done: false };
          return {
            done: true,
            value: outcome.value !== undefined ? outcome.value : nextPayload,
          };
        }
        const currentVersion = Number.isInteger(row.version) ? row.version : 1;
        const updated = await client.restUpdate(
          table,
          { [pkCol]: `eq.${pkVal}`, version: `eq.${currentVersion}` },
          { [valueCol]: nextPayload, version: currentVersion + 1 },
          { prefer: 'return=representation' },
        );
        if (updated.length === 0) return { done: false };
        return {
          done: true,
          value: outcome.value !== undefined ? outcome.value : nextPayload,
        };
      },
    });
  }

  return {
    backend: 'supabase',
    async loadState() {
      const row = await loadSingleRow('app_kv', 'key', `${prefix}state`, 'key,value,version');
      return parseStateObject(row?.value ?? null);
    },
    async saveState(state) {
      await client.restInsert(
        'app_kv',
        { key: `${prefix}state`, value: state },
        { prefer: 'resolution=merge-duplicates,return=representation', onConflict: 'key' },
      );
    },
    updateState(mutatorFn) {
      return updateJsonColumnWithCas({
        table: 'app_kv',
        pkCol: 'key',
        pkVal: `${prefix}state`,
        valueCol: 'value',
        parseFn: parseStateObject,
        mutatorFn,
      });
    },
    async loadRecommendations() {
      const row = await loadSingleRow('app_kv', 'key', `${prefix}recommendations`, 'key,value,version');
      return parseRecommendationsObject(row?.value ?? null);
    },
    async saveRecommendations(recState) {
      await client.restInsert(
        'app_kv',
        { key: `${prefix}recommendations`, value: recState },
        { prefer: 'resolution=merge-duplicates,return=representation', onConflict: 'key' },
      );
    },
    updateRecommendations(mutatorFn) {
      return updateJsonColumnWithCas({
        table: 'app_kv',
        pkCol: 'key',
        pkVal: `${prefix}recommendations`,
        valueCol: 'value',
        parseFn: parseRecommendationsObject,
        mutatorFn,
      });
    },
    async loadOrCreateAuthSecret() {
      const key = `${prefix}auth-secret`;
      const existingRow = await loadSingleRow('app_kv', 'key', key, 'key,value,version');
      const existing = extractSecretString(existingRow?.value);
      if (existing) {
        return existing;
      }

      const candidate = crypto.randomBytes(32).toString('hex');
      const inserted = await insertIgnoreDuplicates(
        'app_kv',
        { key, value: candidate, version: 1 },
        'key',
      );
      if (inserted) {
        const created = extractSecretString(inserted.value);
        return created || candidate;
      }

      const winnerRow = await loadSingleRow('app_kv', 'key', key, 'key,value,version');
      const winner = extractSecretString(winnerRow?.value);
      if (winner) {
        return winner;
      }
      throw storageError('Failed to resolve cluster auth secret.', 503);
    },
    async loadSessionRecord(normalizedId) {
      const idKey = sessionHashHex(normalizedId);
      const row = await loadSingleRow('private_sessions', 'id', idKey, 'id,record,version');
      return parseSessionRecordObject(row?.record ?? null);
    },
    async createSessionRecordIfAbsent(normalizedId, record) {
      const idKey = sessionHashHex(normalizedId);
      const inserted = await insertIgnoreDuplicates(
        'private_sessions',
        { id: idKey, record, version: 1 },
        'id',
      );
      return Boolean(inserted);
    },
    async saveSessionRecord(normalizedId, record) {
      const idKey = sessionHashHex(normalizedId);
      await client.restInsert(
        'private_sessions',
        { id: idKey, record },
        { prefer: 'resolution=merge-duplicates,return=representation', onConflict: 'id' },
      );
    },
    updateSessionRecord(normalizedId, mutatorFn) {
      return updateJsonColumnWithCas({
        table: 'private_sessions',
        pkCol: 'id',
        pkVal: sessionHashHex(normalizedId),
        valueCol: 'record',
        parseFn: parseSessionRecordObject,
        mutatorFn,
      });
    },
    async loadUserWatchlist(userId) {
      const cleanUserId = normalizeUserId(userId);
      const row = await loadSingleRow('user_watchlists', 'user_id', cleanUserId, 'user_id,state,region,version');
      return normalizeWatchlistRow(row);
    },
    async upsertUserWatchlist(userId, { state, region } = {}) {
      const cleanUserId = normalizeUserId(userId);
      const normalizedState = parseStateObject(state);
      const normalizedRegion = normalizeRegion(region, 'US');
      const rows = await client.restInsert(
        'user_watchlists',
        { user_id: cleanUserId, state: normalizedState, region: normalizedRegion },
        { prefer: 'resolution=merge-duplicates,return=representation', onConflict: 'user_id' },
      );
      return normalizeWatchlistRow(
        rows[0] || { state: normalizedState, region: normalizedRegion, version: 1 },
      );
    },
    updateUserWatchlist(userId, mutatorFn) {
      const cleanUserId = normalizeUserId(userId);
      return runCasLoop({
        loadRow: () =>
          loadSingleRow('user_watchlists', 'user_id', cleanUserId, 'user_id,state,region,version'),
        attemptWrite: async (row) => {
          const currentState = parseStateObject(row?.state ?? null);
          const currentRegion = normalizeRegion(row?.region, 'US');
          const outcome = await mutatorFn({ state: currentState, region: currentRegion });
          if (!outcome || outcome.changed === false) {
            return {
              done: true,
              value: {
                state: outcome?.state ? parseStateObject(outcome.state) : currentState,
                region:
                  outcome?.region !== undefined
                    ? normalizeRegion(outcome.region, currentRegion)
                    : currentRegion,
                changed: false,
              },
            };
          }

          const nextState = parseStateObject(outcome.state ?? outcome.next ?? currentState);
          const nextRegion =
            outcome.region !== undefined ? normalizeRegion(outcome.region, currentRegion) : currentRegion;

          if (!row) {
            const inserted = await insertIgnoreDuplicates(
              'user_watchlists',
              { user_id: cleanUserId, state: nextState, region: nextRegion, version: 1 },
              'user_id',
            );
            if (!inserted) return { done: false };
            const saved = normalizeWatchlistRow(inserted);
            return {
              done: true,
              value: {
                state: { activeQueue: saved.activeQueue, archived: saved.archived },
                region: saved.region,
                changed: true,
              },
            };
          }

          const currentVersion = Number.isInteger(row.version) ? row.version : 1;
          const updated = await client.restUpdate(
            'user_watchlists',
            { user_id: `eq.${cleanUserId}`, version: `eq.${currentVersion}` },
            { state: nextState, region: nextRegion, version: currentVersion + 1 },
            { prefer: 'return=representation' },
          );
          if (updated.length === 0) return { done: false };
          const saved = normalizeWatchlistRow(updated[0]);
          return {
            done: true,
            value: {
              state: { activeQueue: saved.activeQueue, archived: saved.archived },
              region: saved.region,
              changed: true,
            },
          };
        },
      });
    },
    async loadRoom(code) {
      const normalizedCode = normalizeRoomCode(code);
      const row = await loadSingleRow(
        'watch_rooms',
        'code',
        normalizedCode,
        'code,host_token_hash,host_name,topic,filters,active_spin,knockout,version,created_at,expires_at',
      );
      return parseRoomObject(row, normalizedCode);
    },
    async createRoomIfAbsent(code, roomRecord) {
      const { code: normalizedCode, room } = requireValidRoomRecord(code, roomRecord);
      const inserted = await insertIgnoreDuplicates(
        'watch_rooms',
        { code: normalizedCode, ...toWatchRoomPatch(room, 1) },
        'code',
      );
      return Boolean(inserted);
    },
    async saveRoom(code, roomRecord) {
      const { code: normalizedCode, room } = requireValidRoomRecord(code, roomRecord);
      const rows = await client.restInsert(
        'watch_rooms',
        { code: normalizedCode, ...toWatchRoomPatch(room) },
        { prefer: 'resolution=merge-duplicates,return=representation', onConflict: 'code' },
      );
      return parseRoomObject(rows[0] || room, normalizedCode);
    },
    updateRoom(code, mutatorFn) {
      const normalizedCode = normalizeRoomCode(code);
      return runCasLoop({
        loadRow: () =>
          loadSingleRow(
            'watch_rooms',
            'code',
            normalizedCode,
            'code,host_token_hash,host_name,topic,filters,active_spin,knockout,version,created_at,expires_at',
          ),
        attemptWrite: async (row) => {
          const current = parseRoomObject(row, normalizedCode);
          const result = await resolveRoomMutation(current, normalizedCode, mutatorFn);
          if (!result.changed) {
            return { done: true, value: result };
          }
          if (!row) {
            const inserted = await insertIgnoreDuplicates(
              'watch_rooms',
              { code: normalizedCode, ...toWatchRoomPatch(result.room, 1) },
              'code',
            );
            if (!inserted) return { done: false };
            return {
              done: true,
              value: { room: parseRoomObject(inserted, normalizedCode), changed: true },
            };
          }
          const currentVersion = Number.isInteger(row.version) ? row.version : 1;
          const updated = await client.restUpdate(
            'watch_rooms',
            { code: `eq.${normalizedCode}`, version: `eq.${currentVersion}` },
            toWatchRoomPatch(result.room, currentVersion + 1),
            { prefer: 'return=representation' },
          );
          if (updated.length === 0) return { done: false };
          return {
            done: true,
            value: { room: parseRoomObject(updated[0], normalizedCode), changed: true },
          };
        },
      });
    },
    async consumeRateLimit({
      bucketKey,
      maxAttempts = 10,
      windowMs = 60_000,
      consume = true,
      reset = false,
      nowMs = Date.now(),
    } = {}) {
      const cleanKey = typeof bucketKey === 'string' && bucketKey.trim() ? bucketKey.trim() : 'default';
      const limit = Number.isFinite(maxAttempts) && maxAttempts >= 1 ? Math.floor(maxAttempts) : 10;
      const duration = Number.isFinite(windowMs) && windowMs >= 1000 ? Math.floor(windowMs) : 60_000;
      try {
        const rows = await client.restRpc('consume_rate_limit', {
          p_bucket_key: `${prefix}rl:${cleanKey}`,
          p_max_attempts: limit,
          p_window_ms: duration,
          p_consume: Boolean(consume),
          p_reset: Boolean(reset),
        });
        const row = Array.isArray(rows) ? rows[0] : rows;
        if (!row || typeof row !== 'object') {
          throw storageError('Invalid Supabase rate-limit response.', 503);
        }
        return {
          allowed: Boolean(row.allowed),
          count: Number.isFinite(Number(row.current_count)) ? Number(row.current_count) : 0,
          remaining: Number.isFinite(Number(row.remaining)) ? Number(row.remaining) : 0,
          retryAfterMs: Number.isFinite(Number(row.retry_after_ms)) ? Number(row.retry_after_ms) : 0,
        };
      } catch (err) {
        const isMissingRpc =
          err &&
          (err.code === 'PGRST202' ||
            (err.statusCode === 404 && /consume_rate_limit|function/i.test(err.message || '')));
        if (isMissingRpc) {
          if (!missingRpcWarned) {
            missingRpcWarned = true;
            console.error(
              '[rate-limit] Supabase consume_rate_limit RPC is missing; apply migration 20261211000001_security_hardening_rate_limits.sql. Falling back to process-local rate limit.',
            );
          }
          return fallbackLimiter.consume({
            bucketKey: cleanKey,
            maxAttempts: limit,
            windowMs: duration,
            consume,
            reset,
            nowMs,
          });
        }
        throw err;
      }
    },
  };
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
    ...unsupportedWatchlistMethods,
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
    async loadRoom(code) {
      const normalizedCode = normalizeRoomCode(code);
      const raw = await runCommand(['GET', `${prefix}room:${normalizedCode}`]);
      return parseRoomObject(parseJsonSafe(raw), normalizedCode);
    },
    async createRoomIfAbsent(code, roomRecord) {
      const { code: normalizedCode, room } = requireValidRoomRecord(code, roomRecord);
      const res = await runCommand([
        'SET',
        `${prefix}room:${normalizedCode}`,
        JSON.stringify({ ...room, version: 1 }),
        'NX',
      ]);
      return res === 'OK';
    },
    async saveRoom(code, roomRecord) {
      const { code: normalizedCode, room } = requireValidRoomRecord(code, roomRecord);
      await runCommand([
        'SET',
        `${prefix}room:${normalizedCode}`,
        JSON.stringify(room),
      ]);
      return room;
    },
    async updateRoom(code, mutatorFn) {
      const normalizedCode = normalizeRoomCode(code);
      const fullKey = `${prefix}room:${normalizedCode}`;
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
        const raw = await runCommand(['GET', fullKey]);
        const expected = typeof raw === 'string' ? raw : '';
        const current = parseRoomObject(parseJsonSafe(raw), normalizedCode);
        const result = await resolveRoomMutation(current, normalizedCode, mutatorFn);
        if (!result.changed) {
          return result;
        }
        const swapped = await runCommand([
          'EVAL',
          CAS_LUA_SCRIPT,
          1,
          fullKey,
          expected,
          JSON.stringify(result.room),
        ]);
        if (swapped === 1 || swapped === true || swapped === '1') {
          return result;
        }
      }
      throw storageError('Cloud persistence conflict — please retry.', 503);
    },
    async consumeRateLimit({
      bucketKey,
      maxAttempts = 10,
      windowMs = 60_000,
      consume = true,
      reset = false,
    } = {}) {
      const cleanKey = typeof bucketKey === 'string' && bucketKey.trim() ? bucketKey.trim() : 'default';
      const limit = Number.isFinite(maxAttempts) && maxAttempts >= 1 ? Math.floor(maxAttempts) : 10;
      const duration = Number.isFinite(windowMs) && windowMs >= 1000 ? Math.floor(windowMs) : 60_000;
      const res = await runCommand([
        'EVAL',
        RATE_LIMIT_LUA_SCRIPT,
        1,
        `${prefix}rl:${cleanKey}`,
        limit,
        duration,
        consume ? 1 : 0,
        reset ? 1 : 0,
      ]);
      const arr = Array.isArray(res) ? res : [1, 0, limit, 0];
      return {
        allowed: Number(arr[0]) === 1 || arr[0] === true,
        count: Number(arr[1]) || 0,
        remaining: Number(arr[2]) || 0,
        retryAfterMs: Number(arr[3]) || 0,
      };
    },
  };
}

function createFsTransport({ statePath, recommendationsPath, sessionsDir }) {
  const memoryLimiter = createMemoryRateLimiter();
  const resolvedStatePath = statePath ? path.resolve(statePath) : path.resolve('state.json');
  const resolvedRecPath = recommendationsPath
    ? path.resolve(recommendationsPath)
    : path.join(path.dirname(resolvedStatePath), 'recommendations.json');
  const resolvedSessionsDir = sessionsDir
    ? path.resolve(sessionsDir)
    : path.join(path.dirname(resolvedStatePath), 'sessions');
  const resolvedRoomsDir = path.join(path.dirname(resolvedSessionsDir), 'rooms');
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

  function roomPathFor(normalizedCode) {
    return path.join(resolvedRoomsDir, `${normalizedCode}.json`);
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
    ...unsupportedWatchlistMethods,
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
    async loadRoom(code) {
      const normalizedCode = normalizeRoomCode(code);
      return parseRoomObject(await readJsonFileSafe(roomPathFor(normalizedCode)), normalizedCode);
    },
    async createRoomIfAbsent(code, roomRecord) {
      const { code: normalizedCode, room } = requireValidRoomRecord(code, roomRecord);
      const filePath = roomPathFor(normalizedCode);
      return withPathLock(filePath, async () => {
        await fsPromises.mkdir(resolvedRoomsDir, { recursive: true });
        try {
          await fsPromises.writeFile(filePath, JSON.stringify({ ...room, version: 1 }, null, 2), {
            encoding: 'utf8',
            mode: 0o600,
            flag: 'wx',
          });
          return true;
        } catch (err) {
          if (err && err.code === 'EEXIST') return false;
          throw err;
        }
      });
    },
    async saveRoom(code, roomRecord) {
      const { code: normalizedCode, room } = requireValidRoomRecord(code, roomRecord);
      const filePath = roomPathFor(normalizedCode);
      await withPathLock(filePath, () =>
        writeFileAtomic(filePath, JSON.stringify(room, null, 2), 0o600),
      );
      return room;
    },
    updateRoom(code, mutatorFn) {
      const normalizedCode = normalizeRoomCode(code);
      const filePath = roomPathFor(normalizedCode);
      return withPathLock(filePath, async () => {
        const current = parseRoomObject(await readJsonFileSafe(filePath), normalizedCode);
        const result = await resolveRoomMutation(current, normalizedCode, mutatorFn);
        if (!result.changed) {
          return result;
        }
        await writeFileAtomic(filePath, JSON.stringify(result.room, null, 2), 0o600);
        return result;
      });
    },
    async consumeRateLimit(opts = {}) {
      return memoryLimiter.consume(opts);
    },
  };
}

/**
 * Create a unified persistent storage adapter selecting Supabase PostgREST, Upstash Redis REST,
 * or atomic local filesystem storage. Rejects partial cloud configuration to avoid silent fallback.
 * @param {object} [options]
 */
export function createStorageAdapter({
  statePath,
  recommendationsPath,
  sessionsDir,
  upstashUrl = '',
  upstashToken = '',
  keyPrefix = DEFAULT_KEY_PREFIX,
  supabaseUrl = '',
  supabaseSecretKey = '',
  supabaseKeyPrefix = DEFAULT_KEY_PREFIX,
  supabaseClient = null,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const cleanUpstashUrl = typeof upstashUrl === 'string' ? upstashUrl.trim() : '';
  const cleanUpstashToken = typeof upstashToken === 'string' ? upstashToken.trim() : '';
  const cleanSupabaseUrl = typeof supabaseUrl === 'string' ? supabaseUrl.trim() : '';
  const cleanSupabaseSecret = typeof supabaseSecretKey === 'string' ? supabaseSecretKey.trim() : '';

  if (!supabaseClient && Boolean(cleanSupabaseUrl) !== Boolean(cleanSupabaseSecret)) {
    throw storageError(
      'Both SUPABASE_URL and SUPABASE_SECRET_KEY must be configured together.',
      500,
    );
  }
  if (Boolean(cleanUpstashUrl) !== Boolean(cleanUpstashToken)) {
    throw storageError(
      'Both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured together.',
      500,
    );
  }

  const hasCompleteSupabaseClient = Boolean(supabaseClient && supabaseClient.hasSecretKey === true);
  const hasCompleteSupabaseConfig = Boolean(cleanSupabaseUrl && cleanSupabaseSecret);
  const hasCompleteUpstashConfig = Boolean(cleanUpstashUrl && cleanUpstashToken);

  if (
    supabaseClient &&
    !hasCompleteSupabaseClient &&
    !hasCompleteSupabaseConfig &&
    !hasCompleteUpstashConfig
  ) {
    throw storageError(
      'Supabase storage backend requires a Supabase client configured with SUPABASE_SECRET_KEY.',
      500,
    );
  }

  if (hasCompleteSupabaseClient) {
    return createSupabaseTransport({
      client: supabaseClient,
      keyPrefix: supabaseKeyPrefix,
    });
  }

  if (hasCompleteSupabaseConfig) {
    const client = createSupabaseClient({
      url: cleanSupabaseUrl,
      secretKey: cleanSupabaseSecret,
      fetchImpl,
      timeoutMs,
    });
    return createSupabaseTransport({
      client,
      keyPrefix: supabaseKeyPrefix,
    });
  }

  if (hasCompleteUpstashConfig) {
    return createUpstashTransport({
      url: cleanUpstashUrl,
      token: cleanUpstashToken,
      keyPrefix,
      fetchImpl,
      timeoutMs,
    });
  }

  return createFsTransport({ statePath, recommendationsPath, sessionsDir });
}
