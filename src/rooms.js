import crypto from 'node:crypto';
import { parseCookies } from './supabaseAuth.js';

export const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_HOST_COOKIE_NAME = 'cr_room_host';

const ROOM_HOST_KEY_CONTEXT = 'cinema-roulette-room-host-v1';
const ROOM_HOST_COOKIE_MAX_AGE_SECONDS = 86_400;
const MAX_CODE_ALLOCATION_ATTEMPTS = 12;
const MAX_KNOCKOUT_CONTENDERS = 5;
const ROOM_CODE_INPUT_RE = /^[A-Z0-9]{6}$/;
const HEX_TOKEN_RE = /^[a-f0-9]{48}$/i;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const VALID_POOLS = new Set(['all', 'movie', 'series']);
const VALID_KNOCKOUT_ACTIONS = new Set(['start', 'round', 'reset']);

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(CONTROL_CHAR_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

/**
 * Normalize and validate a 6-character watch room code (allowing lowercase and hyphens on input).
 * @param {unknown} rawCode
 * @returns {string}
 */
export function normalizeRoomCode(rawCode) {
  if (typeof rawCode !== 'string') {
    throw createHttpError(400, 'Invalid watch room code.');
  }
  const normalized = rawCode.trim().toUpperCase().replace(/-/g, '');
  if (!ROOM_CODE_INPUT_RE.test(normalized)) {
    throw createHttpError(400, 'Invalid watch room code.');
  }
  return normalized;
}

function generateRoomCode() {
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
  }
  return out;
}

function sanitizeHostName(rawHostName) {
  const cleaned = cleanText(rawHostName, 24);
  return cleaned || 'Host';
}

function sanitizeStringArray(rawArray, { lowercase = false, maxItems = 20, maxItemLength = 32 } = {}) {
  if (!Array.isArray(rawArray)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawArray) {
    if (typeof item !== 'string') continue;
    let cleaned = cleanText(item, maxItemLength);
    if (lowercase) cleaned = cleaned.toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeRoomFilters(rawFilters, { allowNullish = false } = {}) {
  if (rawFilters === undefined || rawFilters === null) {
    if (!allowNullish) {
      throw createHttpError(400, 'Invalid filters object.');
    }
    return { pool: 'all', types: [], mood: null, recommendedOnly: false };
  }
  if (!isPlainObject(rawFilters)) {
    throw createHttpError(400, 'Invalid filters object.');
  }

  const rawPool = typeof rawFilters.pool === 'string' ? rawFilters.pool.trim().toLowerCase() : 'all';
  const pool = VALID_POOLS.has(rawPool) ? rawPool : 'all';
  const types = sanitizeStringArray(rawFilters.types, { lowercase: true });
  const cleanedMood = cleanText(rawFilters.mood, 240);
  const mood = cleanedMood || null;
  const recommendedOnly = Boolean(rawFilters.recommendedOnly);

  const sanitized = {
    pool,
    types,
    mood,
    recommendedOnly,
  };

  if (Array.isArray(rawFilters.tiers)) {
    sanitized.tiers = sanitizeStringArray(rawFilters.tiers, { lowercase: true, maxItems: 10 });
  }
  if (typeof rawFilters.subcategory === 'string') {
    sanitized.subcategory = cleanText(rawFilters.subcategory, 80) || 'all';
  }
  if (typeof rawFilters.decade === 'string') {
    sanitized.decade = cleanText(rawFilters.decade, 24).toLowerCase() || 'all';
  }
  if (typeof rawFilters.language === 'string') {
    sanitized.language = cleanText(rawFilters.language, 80).toLowerCase() || 'all';
  }
  if (typeof rawFilters.search === 'string') {
    sanitized.search = cleanText(rawFilters.search, 120);
  }
  if (typeof rawFilters.wheelMode === 'string') {
    const mode = cleanText(rawFilters.wheelMode, 24).toLowerCase();
    if (mode) sanitized.wheelMode = mode;
  }
  if (typeof rawFilters.wheelScope === 'string') {
    const scope = cleanText(rawFilters.wheelScope, 24).toLowerCase();
    if (scope) sanitized.wheelScope = scope;
  }

  return sanitized;
}

/**
 * Strip host token secrets from a room record before sending it to clients or broadcasts.
 * @param {object | null} room
 * @param {{ isHost?: boolean }} [options]
 * @returns {object | null}
 */
export function sanitizeRoomForClient(room, { isHost = false } = {}) {
  if (!room || typeof room !== 'object') {
    return null;
  }
  return {
    code: room.code,
    hostName: room.hostName,
    topic: room.topic,
    filters: room.filters,
    activeSpin: room.activeSpin ?? null,
    knockout: room.knockout ?? null,
    version: room.version,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    isHost: Boolean(isHost),
  };
}

function deriveHostCookieKey(clusterSecret) {
  return crypto
    .createHmac('sha256', clusterSecret)
    .update(ROOM_HOST_KEY_CONTEXT)
    .digest();
}

function buildCookieAttributes(maxAgeSeconds, isSecure) {
  const securePart = isSecure === true ? '; Secure' : '';
  return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${securePart}`;
}

function signHostCookieValue(signingKey, code, hostToken) {
  const sigB64 = crypto
    .createHmac('sha256', signingKey)
    .update(`${code}:${hostToken}`, 'utf8')
    .digest('base64url');
  return `${code}.${hostToken}.${sigB64}`;
}

function parseHostCookieParts(rawCookie) {
  if (typeof rawCookie !== 'string' || rawCookie.length === 0 || rawCookie.length > 256) {
    return null;
  }
  const parts = rawCookie.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [cookieCode, rawToken, sigB64] = parts;
  if (
    !ROOM_CODE_INPUT_RE.test(cookieCode) ||
    !HEX_TOKEN_RE.test(rawToken) ||
    !BASE64URL_RE.test(sigB64)
  ) {
    return null;
  }
  return { cookieCode, rawToken, sigB64 };
}

function verifyParsedHostCookie(signingKey, parsedCookie, room) {
  if (!parsedCookie || !room || parsedCookie.cookieCode !== room.code) {
    return false;
  }
  if (typeof room.hostTokenHash !== 'string' || !/^[a-f0-9]{64}$/i.test(room.hostTokenHash)) {
    return false;
  }

  const expectedSig = crypto
    .createHmac('sha256', signingKey)
    .update(`${parsedCookie.cookieCode}:${parsedCookie.rawToken}`, 'utf8')
    .digest();
  const providedSig = Buffer.from(parsedCookie.sigB64, 'base64url');
  if (
    providedSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(providedSig, expectedSig) ||
    parsedCookie.sigB64 !== expectedSig.toString('base64url')
  ) {
    return false;
  }

  const tokenHashBuf = crypto
    .createHash('sha256')
    .update(parsedCookie.rawToken, 'utf8')
    .digest();
  const expectedHashBuf = Buffer.from(room.hostTokenHash, 'hex');
  return (
    tokenHashBuf.length === expectedHashBuf.length &&
    crypto.timingSafeEqual(tokenHashBuf, expectedHashBuf)
  );
}

function sampleUniformCrypto(items, count) {
  const pool = [...items];
  const limit = Math.min(count, pool.length);
  for (let i = 0; i < limit; i += 1) {
    const j = i + crypto.randomInt(0, pool.length - i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, limit);
}

function normalizeTitleId(rawId) {
  if (typeof rawId === 'string') {
    const trimmed = rawId.trim();
    return trimmed || null;
  }
  if (typeof rawId === 'number' && Number.isFinite(rawId)) {
    return String(rawId);
  }
  return null;
}

function normalizeContender(item) {
  if (!isPlainObject(item)) return null;
  const id = normalizeTitleId(item.id);
  if (!id) return null;
  return {
    ...item,
    id,
  };
}

function resolveKnockoutFinalists({ poolTitles, contestantIds }) {
  if (poolTitles !== undefined && poolTitles !== null && !Array.isArray(poolTitles)) {
    throw createHttpError(400, 'poolTitles must be an array.');
  }
  if (contestantIds !== undefined && contestantIds !== null && !Array.isArray(contestantIds)) {
    throw createHttpError(400, 'contestantIds must be an array.');
  }

  const dedupedPool = [];
  const byId = new Map();
  for (const rawItem of Array.isArray(poolTitles) ? poolTitles : []) {
    const item = normalizeContender(rawItem);
    if (!item || byId.has(item.id)) continue;
    byId.set(item.id, item);
    dedupedPool.push(item);
  }

  let candidates;
  if (Array.isArray(contestantIds)) {
    const cleanIds = [];
    const seenIds = new Set();
    for (const rawId of contestantIds) {
      const id = normalizeTitleId(rawId);
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      cleanIds.push(id);
    }
    if (cleanIds.length === 0) {
      throw createHttpError(400, 'At least one contender is required to start knockout.');
    }
    if (poolTitles != null) {
      candidates = cleanIds.map((id) => byId.get(id)).filter(Boolean);
    } else {
      candidates = cleanIds.map((id) => ({ id, title: id }));
    }
  } else {
    candidates = dedupedPool;
  }

  if (candidates.length === 0) {
    throw createHttpError(400, 'At least one eligible title is required to start knockout.');
  }

  return candidates.length <= MAX_KNOCKOUT_CONTENDERS
    ? [...candidates]
    : sampleUniformCrypto(candidates, MAX_KNOCKOUT_CONTENDERS);
}

function buildStartedKnockout(finalists, nowMs) {
  const champion = finalists.length === 1 ? finalists[0] : null;
  return {
    status: champion ? 'completed' : 'active',
    round: 0,
    order: finalists,
    pool: [...finalists],
    eliminated: [],
    eliminatedIds: [],
    champion,
    championId: champion ? champion.id : null,
    lastEliminated: null,
    lastEliminatedIndex: null,
    updatedAt: nowMs,
  };
}

function advanceKnockoutRound(currentKnockout, nowMs) {
  if (!currentKnockout || !Array.isArray(currentKnockout.pool) || currentKnockout.pool.length === 0) {
    throw createHttpError(400, 'Knockout bracket has not been started.');
  }
  if (currentKnockout.champion) {
    throw createHttpError(400, 'Knockout championship is already complete.');
  }

  const existingEliminated = Array.isArray(currentKnockout.eliminated)
    ? [...currentKnockout.eliminated]
    : [];

  if (currentKnockout.pool.length === 1) {
    const solo = currentKnockout.pool[0];
    return {
      status: 'completed',
      round: existingEliminated.length,
      order: Array.isArray(currentKnockout.order) ? currentKnockout.order : [solo, ...existingEliminated],
      pool: [solo],
      eliminated: existingEliminated,
      eliminatedIds: existingEliminated.map((item) => item.id),
      champion: solo,
      championId: solo.id,
      lastEliminated: currentKnockout.lastEliminated ?? null,
      lastEliminatedIndex: currentKnockout.lastEliminatedIndex ?? null,
      updatedAt: nowMs,
    };
  }

  const elimIdx = crypto.randomInt(0, currentKnockout.pool.length);
  const eliminatedItem = currentKnockout.pool[elimIdx];
  const nextPool = currentKnockout.pool.filter((_, idx) => idx !== elimIdx);
  const nextEliminated = [...existingEliminated, eliminatedItem];
  const champion = nextPool.length === 1 ? nextPool[0] : null;

  return {
    status: champion ? 'completed' : 'active',
    round: nextEliminated.length,
    order: Array.isArray(currentKnockout.order)
      ? currentKnockout.order
      : [...currentKnockout.pool, ...existingEliminated],
    pool: nextPool,
    eliminated: nextEliminated,
    eliminatedIds: nextEliminated.map((item) => item.id),
    champion,
    championId: champion ? champion.id : null,
    lastEliminated: eliminatedItem,
    lastEliminatedIndex: elimIdx,
    updatedAt: nowMs,
  };
}

function normalizeSpinPick(picked) {
  if (!picked || typeof picked !== 'object') {
    throw createHttpError(400, 'No eligible titles match the current filters.');
  }
  const hasWrapper = isPlainObject(picked.selected);
  const selected = hasWrapper ? picked.selected : picked;
  const id = normalizeTitleId(selected?.id);
  if (!id) {
    throw createHttpError(400, 'No eligible titles match the current filters.');
  }
  const normalizedSelected = { ...selected, id };
  const winnerIndex =
    Number.isInteger(picked.winnerIndex) && picked.winnerIndex >= 0 ? picked.winnerIndex : null;
  const sliceIds = Array.isArray(picked.sliceIds)
    ? picked.sliceIds.map(normalizeTitleId).filter(Boolean)
    : null;

  return {
    selected: normalizedSelected,
    winnerIndex,
    sliceIds,
  };
}

/**
 * Create a Live Watch Room manager backed by optimistic CAS storage and Supabase Broadcast.
 * @param {{
 *   storage: object,
 *   supabaseClient?: object | null,
 *   isSecureRequest?: (req: any) => boolean,
 *   nowFn?: () => number,
 * }} [options]
 */
export function createRoomManager({
  storage,
  supabaseClient = null,
  isSecureRequest = () => false,
  nowFn = () => Date.now(),
} = {}) {
  let keyPromise = null;

  function requireStorage() {
    if (!storage) {
      throw createHttpError(500, 'Storage adapter is not configured.');
    }
    return storage;
  }

  function checkSecure(req) {
    return Boolean(isSecureRequest(req ?? { headers: {} }));
  }

  function getHostSigningKey() {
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
          return deriveHostCookieKey(secret);
        })
        .catch((err) => {
          keyPromise = null;
          throw err;
        });
    }
    return keyPromise;
  }

  function buildClearHostCookieHeader(req) {
    return `${ROOM_HOST_COOKIE_NAME}=; ${buildCookieAttributes(0, checkSecure(req))}`;
  }

  async function isRequestRoomHost(req, room) {
    const cookies = parseCookies(req);
    const parsed = parseHostCookieParts(cookies[ROOM_HOST_COOKIE_NAME]);
    if (!parsed || !room || parsed.cookieCode !== room.code) {
      return false;
    }
    const signingKey = await getHostSigningKey();
    return verifyParsedHostCookie(signingKey, parsed, room);
  }

  async function safeBroadcast(topic, event, payload) {
    if (
      !supabaseClient ||
      typeof supabaseClient.broadcast !== 'function' ||
      supabaseClient.hasSecretKey === false
    ) {
      return;
    }
    try {
      await supabaseClient.broadcast({ topic, event, payload });
    } catch (err) {
      console.warn('[rooms] broadcast failed:', err?.message || 'unknown error');
    }
  }

  async function mutateActiveHostRoom({ rawCode, req, unauthorizedMessage, mutatorFn }) {
    const code = normalizeRoomCode(rawCode);
    const store = requireStorage();
    const result = await store.updateRoom(code, async (current) => {
      const nowMs = nowFn();
      if (!current || current.expiresAt <= nowMs) {
        throw createHttpError(404, 'Watch room not found or expired.');
      }
      if (!(await isRequestRoomHost(req, current))) {
        throw createHttpError(403, unauthorizedMessage);
      }
      return mutatorFn(current, nowMs);
    });
    if (!result?.room) {
      throw createHttpError(404, 'Watch room not found or expired.');
    }
    return result.room;
  }

  async function createRoom({ hostName = 'Host', filters = {}, req } = {}, reqArg) {
    const store = requireStorage();
    const resolvedReq = reqArg ?? req ?? null;
    const cleanHostName = sanitizeHostName(hostName);
    const cleanFilters = sanitizeRoomFilters(filters, { allowNullish: true });
    const signingKey = await getHostSigningKey();

    for (let attempt = 0; attempt < MAX_CODE_ALLOCATION_ATTEMPTS; attempt += 1) {
      const nowMs = nowFn();
      const code = generateRoomCode();
      const hostToken = crypto.randomBytes(24).toString('hex');
      const hostTokenHash = crypto.createHash('sha256').update(hostToken, 'utf8').digest('hex');
      const topic = `cr-room-${code.toLowerCase()}-${crypto.randomBytes(6).toString('hex')}`;
      const record = {
        code,
        hostTokenHash,
        hostName: cleanHostName,
        topic,
        filters: cleanFilters,
        activeSpin: null,
        knockout: null,
        version: 1,
        createdAt: nowMs,
        expiresAt: nowMs + ROOM_TTL_MS,
      };

      const created = await store.createRoomIfAbsent(code, record);
      if (!created) continue;

      const cookieValue = signHostCookieValue(signingKey, code, hostToken);
      const hostCookieHeader = `${ROOM_HOST_COOKIE_NAME}=${cookieValue}; ${buildCookieAttributes(
        ROOM_HOST_COOKIE_MAX_AGE_SECONDS,
        checkSecure(resolvedReq),
      )}`;

      return {
        room: sanitizeRoomForClient(record, { isHost: true }),
        hostCookieHeader,
      };
    }

    throw createHttpError(503, 'Unable to allocate a watch room code. Please retry.');
  }

  async function getRoom(rawCode, req) {
    const code = normalizeRoomCode(rawCode);
    const store = requireStorage();
    const room = await store.loadRoom(code);
    if (!room || room.expiresAt <= nowFn()) {
      return null;
    }
    const isHost = await isRequestRoomHost(req, room);
    return sanitizeRoomForClient(room, { isHost });
  }

  async function updateRoomFilters({ rawCode, req, filters } = {}) {
    const cleanFilters = sanitizeRoomFilters(filters, { allowNullish: false });
    const persisted = await mutateActiveHostRoom({
      rawCode,
      req,
      unauthorizedMessage: 'Only the room host can update filters.',
      mutatorFn: (current) => ({
        changed: true,
        room: {
          ...current,
          filters: cleanFilters,
        },
      }),
    });

    const guestView = sanitizeRoomForClient(persisted, { isHost: false });
    await safeBroadcast(persisted.topic, 'filters_updated', {
      code: guestView.code,
      version: guestView.version,
      filters: guestView.filters,
      room: guestView,
    });

    return sanitizeRoomForClient(persisted, { isHost: true });
  }

  async function spinRoom({ rawCode, req, pickTitleFn, filtersOverride = null } = {}) {
    if (typeof pickTitleFn !== 'function') {
      throw createHttpError(500, 'Spin title selector is required.');
    }
    const overrideFilters =
      filtersOverride !== null && filtersOverride !== undefined
        ? sanitizeRoomFilters(filtersOverride, { allowNullish: false })
        : null;

    const spinId = crypto.randomUUID();
    const pickedCache = new Map();

    const persisted = await mutateActiveHostRoom({
      rawCode,
      req,
      unauthorizedMessage: 'Only the room host can spin the room.',
      mutatorFn: async (current, nowMs) => {
        const effectiveFilters = overrideFilters || current.filters;
        const cacheKey = JSON.stringify(effectiveFilters);
        let normalizedPick = pickedCache.get(cacheKey);
        if (!normalizedPick) {
          const picked = await pickTitleFn({
            filters: effectiveFilters,
            room: sanitizeRoomForClient(current, { isHost: true }),
          });
          normalizedPick = normalizeSpinPick(picked);
          pickedCache.set(cacheKey, normalizedPick);
        }

        const nextVersion = current.version + 1;
        const spin = {
          spinId,
          id: normalizedPick.selected.id,
          selected: normalizedPick.selected,
          winnerIndex: normalizedPick.winnerIndex,
          ...(normalizedPick.sliceIds ? { sliceIds: normalizedPick.sliceIds } : {}),
          filters: effectiveFilters,
          startedAt: nowMs,
          version: nextVersion,
        };

        return {
          changed: true,
          room: {
            ...current,
            activeSpin: spin,
          },
        };
      },
    });

    const guestView = sanitizeRoomForClient(persisted, { isHost: false });
    const spin = persisted.activeSpin;
    await safeBroadcast(persisted.topic, 'spin_started', {
      code: guestView.code,
      version: guestView.version,
      spin,
      room: guestView,
    });

    return {
      room: sanitizeRoomForClient(persisted, { isHost: true }),
      spin,
    };
  }

  async function updateKnockout({ rawCode, req, action, poolTitles = null, contestantIds = null } = {}) {
    if (typeof action !== 'string' || !VALID_KNOCKOUT_ACTIONS.has(action)) {
      throw createHttpError(400, 'Invalid knockout action.');
    }

    const persisted = await mutateActiveHostRoom({
      rawCode,
      req,
      unauthorizedMessage: 'Only the room host can update knockout.',
      mutatorFn: (current, nowMs) => {
        let nextKnockout;
        if (action === 'start') {
          const finalists = resolveKnockoutFinalists({ poolTitles, contestantIds });
          nextKnockout = buildStartedKnockout(finalists, nowMs);
        } else if (action === 'round') {
          nextKnockout = advanceKnockoutRound(current.knockout, nowMs);
        } else {
          nextKnockout = null;
        }

        return {
          changed: true,
          room: {
            ...current,
            knockout: nextKnockout,
          },
        };
      },
    });

    const guestView = sanitizeRoomForClient(persisted, { isHost: false });
    await safeBroadcast(persisted.topic, 'knockout_updated', {
      code: guestView.code,
      version: guestView.version,
      action,
      knockout: guestView.knockout,
      room: guestView,
    });

    return sanitizeRoomForClient(persisted, { isHost: true });
  }

  async function closeRoom({ rawCode, req } = {}) {
    const persisted = await mutateActiveHostRoom({
      rawCode,
      req,
      unauthorizedMessage: 'Only the room host can close this room.',
      mutatorFn: (current, nowMs) => ({
        changed: true,
        room: {
          ...current,
          expiresAt: nowMs,
        },
      }),
    });

    await safeBroadcast(persisted.topic, 'room_closed', {
      code: persisted.code,
      version: persisted.version,
      closedAt: persisted.expiresAt,
    });

    return {
      closed: true,
      clearedCookieHeader: buildClearHostCookieHeader(req),
    };
  }

  return {
    createRoom,
    getRoom,
    updateRoomFilters,
    spinRoom,
    updateKnockout,
    closeRoom,
  };
}
