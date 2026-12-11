import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TWENTY_FOUR_HOURS_MS } from './state.js';
import { extractStartYear } from './watchProviders.js';

export const DEFAULT_BATCH_QUOTA = 5;
export const MIN_BATCH_QUOTA = 5;
export const MAX_BATCH_QUOTA = 6;
export const MAX_CUSTOM_RECOMMENDATIONS = 500;
export const VALID_TYPES = ['movie', 'tv', 'anime_series', 'anime_movie', 'other'];
export const VALID_TIERS = ['underrated', 'essential'];
export const RECOMMENDATIONS_PART = 'PART 16: FRIEND RECOMMENDATIONS';

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function emptyRecommendationsState() {
  return {
    version: 1,
    batchWindowStartedAt: null,
    lastSyncedAt: null,
    nextCustomSeq: 1,
    pending: [],
    active: [],
    suppressedCatalogIds: [],
    retired: [],
  };
}

const MAX_STORED_VOTERS = 20;
const MAX_STORED_VOTER_IDS = 500;

function sanitizeText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Clamp batch sync quota to the configured 5–6 item range.
 * @param {unknown} rawQuota
 * @returns {number}
 */
export function clampBatchQuota(rawQuota) {
  const parsed = Number.parseInt(String(rawQuota ?? ''), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_BATCH_QUOTA;
  return Math.max(MIN_BATCH_QUOTA, Math.min(MAX_BATCH_QUOTA, parsed));
}

/**
 * Normalize a media title for duplicate matching while preserving leading articles.
 * @param {unknown} title
 * @returns {string}
 */
export function normalizeTitleKey(title) {
  return String(title ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSameTitleAndYear(a, b) {
  const keyA = normalizeTitleKey(a?.title);
  const keyB = normalizeTitleKey(b?.title);
  if (!keyA || !keyB || keyA !== keyB) return false;

  const yearA = extractStartYear(a?.year);
  const yearB = extractStartYear(b?.year);
  if (yearA && yearB) {
    return Math.abs(Number(yearA) - Number(yearB)) <= 1;
  }
  return true;
}

function normalizeVotesAndVoters(entry, fallbackVoter) {
  const rawVoters = Array.isArray(entry?.voters) ? entry.voters : [];
  const voters = [];
  const seen = new Set();

  const pushVoter = (name) => {
    const clean = sanitizeText(String(name ?? ''), 40);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (voters.length < MAX_STORED_VOTERS) {
      voters.push(clean);
    }
  };

  for (const candidate of rawVoters) {
    pushVoter(candidate);
  }
  if (voters.length === 0) {
    pushVoter(fallbackVoter || 'Friend');
  }

  const rawVoterIds = Array.isArray(entry?.voterIds) ? entry.voterIds : [];
  const voterIds = [];
  const seenVoterIds = new Set();
  const pushVoterId = (idValue) => {
    const cleanId = sanitizeText(String(idValue ?? ''), 128);
    if (!cleanId) return;
    const key = cleanId.toLowerCase();
    if (seenVoterIds.has(key)) return;
    seenVoterIds.add(key);
    if (voterIds.length < MAX_STORED_VOTER_IDS) {
      voterIds.push(cleanId);
    }
  };
  for (const candidateId of rawVoterIds) {
    pushVoterId(candidateId);
  }
  const submittedByUserId = sanitizeText(String(entry?.submittedByUserId ?? ''), 128);
  if (submittedByUserId && rawVoterIds.length === 0) {
    pushVoterId(submittedByUserId);
  }

  const rawVotes = Number.isInteger(entry?.votes) && entry.votes >= 1 ? entry.votes : voters.length;
  const votes = Math.max(rawVotes, voters.length, voterIds.length, 1);
  return { votes, voters, voterIds, submittedByUserId };
}

function sanitizeStoredItem(entry, isActive = false) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const title = sanitizeText(entry.title, 120);
  const year = sanitizeText(entry.year, 24);
  const synopsis = sanitizeText(entry.synopsis, 300);
  if (!title || !year || !synopsis) return null;

  const type = VALID_TYPES.includes(entry.type) ? entry.type : 'movie';
  const tier = VALID_TIERS.includes(entry.tier) ? entry.tier : 'underrated';
  const language = sanitizeText(entry.language, 60) || 'English';
  const subcategory = sanitizeText(entry.subcategory, 80) || 'Friend Recommendations';
  const recommendedBy = sanitizeText(entry.recommendedBy, 40) || 'Friend';
  const { votes, voters, voterIds, submittedByUserId } = normalizeVotesAndVoters(entry, recommendedBy);

  if (!isActive) {
    const pendingId = sanitizeText(entry.pendingId, 64);
    if (!pendingId) return null;
    return {
      pendingId,
      title,
      year,
      language,
      type,
      tier,
      subcategory,
      synopsis,
      recommendedBy,
      votes,
      voters,
      ...(voterIds.length > 0 ? { voterIds } : {}),
      ...(submittedByUserId ? { submittedByUserId } : {}),
      acceptedAt: Number.isFinite(entry.acceptedAt) ? entry.acceptedAt : Date.now(),
      autofillSource: entry.autofillSource === 'gemini' ? 'gemini' : 'manual',
    };
  }

  const id = sanitizeText(entry.id, 64);
  if (!id) return null;
  const source = entry.source === 'catalog' ? 'catalog' : 'custom';
  return {
    id,
    num: Number.isFinite(entry.num) ? entry.num : 0,
    source,
    catalogMatchId:
      source === 'catalog'
        ? sanitizeText(entry.catalogMatchId || id, 64) || id
        : null,
    title,
    year,
    language,
    type,
    tier,
    subcategory,
    part: sanitizeText(entry.part, 120) || RECOMMENDATIONS_PART,
    synopsis,
    recommendedBy,
    votes,
    voters,
    ...(voterIds.length > 0 ? { voterIds } : {}),
    ...(submittedByUserId ? { submittedByUserId } : {}),
    acceptedAt: Number.isFinite(entry.acceptedAt) ? entry.acceptedAt : Date.now(),
    syncedAt: Number.isFinite(entry.syncedAt) ? entry.syncedAt : Date.now(),
    isFriendRecommended: true,
  };
}

/**
 * Normalize a parsed friend recommendations state object cleanly.
 * @param {unknown} parsed
 */
export function parseRecommendationsObject(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return emptyRecommendationsState();
  }

  const pending = Array.isArray(parsed.pending)
    ? parsed.pending.map((e) => sanitizeStoredItem(e, false)).filter(Boolean)
    : [];
  const active = Array.isArray(parsed.active)
    ? parsed.active.map((e) => sanitizeStoredItem(e, true)).filter(Boolean)
    : [];
  const retired = Array.isArray(parsed.retired)
    ? parsed.retired.map((e) => sanitizeStoredItem(e, true)).filter(Boolean)
    : [];
  const suppressedCatalogIds = Array.isArray(parsed.suppressedCatalogIds)
    ? Array.from(
        new Set(
          parsed.suppressedCatalogIds
            .filter((id) => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim()),
        ),
      )
    : [];

  const batchWindowStartedAt =
    pending.length > 0 && Number.isFinite(parsed.batchWindowStartedAt)
      ? parsed.batchWindowStartedAt
      : pending.length > 0
        ? pending[0].acceptedAt
        : null;

  return {
    version: 1,
    batchWindowStartedAt,
    lastSyncedAt: Number.isFinite(parsed.lastSyncedAt) ? parsed.lastSyncedAt : null,
    nextCustomSeq:
      Number.isInteger(parsed.nextCustomSeq) && parsed.nextCustomSeq >= 1
        ? parsed.nextCustomSeq
        : 1,
    pending,
    active,
    suppressedCatalogIds,
    retired,
  };
}

/**
 * Load shared friend recommendations state from disk, falling back cleanly if missing or corrupt.
 * @param {string} filePath
 */
export function loadRecommendationsState(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return parseRecommendationsObject(JSON.parse(raw));
  } catch {
    return emptyRecommendationsState();
  }
}

/**
 * Atomically persist recommendations state to disk via temporary sibling file and rename.
 * @param {string} filePath
 * @param {object} state
 */
export function saveRecommendationsState(filePath, state) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

/**
 * Validate and sanitize user/AI recommendation fields before accepting.
 * @param {unknown} payload
 */
export function validateRecommendationInput(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createHttpError(400, 'Recommendation payload must be an object.');
  }

  const title = sanitizeText(payload.title, 120);
  if (!title) {
    throw createHttpError(400, 'Title is required (1–120 characters).');
  }

  const year = sanitizeText(payload.year, 24);
  if (!year) {
    throw createHttpError(400, 'Release year is required.');
  }

  const synopsis = sanitizeText(payload.synopsis, 300);
  if (!synopsis) {
    throw createHttpError(400, 'Synopsis is required (1–300 characters).');
  }

  const rawType = payload.type === undefined ? 'movie' : payload.type;
  if (typeof rawType !== 'string' || !VALID_TYPES.includes(rawType)) {
    throw createHttpError(400, 'Invalid media type.');
  }

  const rawTier = payload.tier === undefined ? 'underrated' : payload.tier;
  if (typeof rawTier !== 'string' || !VALID_TIERS.includes(rawTier)) {
    throw createHttpError(400, 'Invalid curation tier.');
  }

  const language = sanitizeText(payload.language, 60) || 'English';
  const subcategory = sanitizeText(payload.subcategory, 80) || 'Friend Recommendations';
  const recommendedBy = sanitizeText(payload.recommendedBy, 40) || 'Friend';
  const autofillSource = payload.autofillSource === 'gemini' ? 'gemini' : 'manual';

  return {
    title,
    year,
    language,
    type: rawType,
    tier: rawTier,
    subcategory,
    synopsis,
    recommendedBy,
    autofillSource,
  };
}

/**
 * Check whether a candidate title duplicates Pending, Active Recommended, or the 750 base catalog.
 * @param {{ title?: string, year?: string }} candidate
 * @param {object} recState
 * @param {{ items: Array<object> }} baseCatalog
 */
export function checkRecommendationDuplicate(candidate, recState, baseCatalog) {
  const title = sanitizeText(candidate?.title, 120);
  const year = sanitizeText(candidate?.year, 24);
  if (!title || !normalizeTitleKey(title)) {
    return { kind: 'none', message: '', match: null };
  }

  const probe = { title, year };
  const pendingMatch = (recState?.pending || []).find((entry) => isSameTitleAndYear(probe, entry));
  if (pendingMatch) {
    return {
      kind: 'pending',
      message: `Already waiting in Pending batch (recommended by ${pendingMatch.recommendedBy}).`,
      match: sanitizeRecommendationForClient(pendingMatch, false),
    };
  }

  const activeMatch = (recState?.active || []).find((entry) => isSameTitleAndYear(probe, entry));
  if (activeMatch) {
    return {
      kind: 'active',
      message: `Already active in Friend Recommendations (recommended by ${activeMatch.recommendedBy}).`,
      match: sanitizeRecommendationForClient(activeMatch, true),
    };
  }

  const catalogMatch = (baseCatalog?.items || []).find((entry) => isSameTitleAndYear(probe, entry));
  if (catalogMatch) {
    const activeByCatalog = (recState?.active || []).find((entry) => entry.id === catalogMatch.id);
    if (activeByCatalog) {
      return {
        kind: 'active',
        message: `Already active in Friend Recommendations (recommended by ${activeByCatalog.recommendedBy}).`,
        match: sanitizeRecommendationForClient(activeByCatalog, true),
      };
    }

    const pendingByCatalog = (recState?.pending || []).find((entry) =>
      isSameTitleAndYear(entry, catalogMatch),
    );
    if (pendingByCatalog) {
      return {
        kind: 'pending',
        message: `Already waiting in Pending batch (recommended by ${pendingByCatalog.recommendedBy}).`,
        match: sanitizeRecommendationForClient(pendingByCatalog, false),
      };
    }

    return {
      kind: 'catalog',
      message: `Matches catalog #${catalogMatch.id} (${catalogMatch.title}, ${catalogMatch.year}) — on sync, it moves out of All Pools into Recommended only.`,
      match: catalogMatch,
    };
  }

  return {
    kind: 'none',
    message: 'New title — on sync, it will be added to both All Pools and Recommended.',
    match: null,
  };
}

/**
 * Process all pending recommendations: move base-catalog duplicates out of All Pools into Recommended,
 * and assign custom IDs so new titles enter both All Pools and Recommended.
 * @param {object} recState
 * @param {{ items: Array<object> }} baseCatalog
 * @param {number} [nowMs]
 */
export function applyBatchSync(recState, baseCatalog, nowMs = Date.now()) {
  if (!recState || !Array.isArray(recState.pending) || recState.pending.length === 0) {
    return { state: recState || emptyRecommendationsState(), syncedCount: 0, changed: false };
  }

  const nextActive = [...(recState.active || [])];
  const suppressedSet = new Set(recState.suppressedCatalogIds || []);
  let nextCustomSeq = Number.isInteger(recState.nextCustomSeq) && recState.nextCustomSeq >= 1
    ? recState.nextCustomSeq
    : 1;
  const baseCount = Array.isArray(baseCatalog?.items) ? baseCatalog.items.length : 750;
  let syncedCount = 0;

  const sortedPending = [...recState.pending].sort((a, b) => (a.acceptedAt || 0) - (b.acceptedAt || 0));

  for (const entry of sortedPending) {
    if (nextActive.some((existing) => isSameTitleAndYear(entry, existing))) {
      continue;
    }

    const catalogMatch = (baseCatalog?.items || []).find((item) => isSameTitleAndYear(entry, item));
    const { votes, voters, voterIds, submittedByUserId } = normalizeVotesAndVoters(entry, entry.recommendedBy);
    if (catalogMatch) {
      if (
        suppressedSet.has(catalogMatch.id) ||
        nextActive.some((existing) => existing.id === catalogMatch.id)
      ) {
        continue;
      }
      suppressedSet.add(catalogMatch.id);
      nextActive.push({
        id: catalogMatch.id,
        num: catalogMatch.num,
        source: 'catalog',
        catalogMatchId: catalogMatch.id,
        title: entry.title,
        year: entry.year,
        language: entry.language,
        type: entry.type,
        tier: entry.tier,
        subcategory: entry.subcategory,
        part: catalogMatch.part || RECOMMENDATIONS_PART,
        synopsis: entry.synopsis,
        recommendedBy: entry.recommendedBy,
        votes,
        voters,
        ...(voterIds.length > 0 ? { voterIds } : {}),
        ...(submittedByUserId ? { submittedByUserId } : {}),
        acceptedAt: entry.acceptedAt,
        syncedAt: nowMs,
        isFriendRecommended: true,
      });
      syncedCount += 1;
      continue;
    }

    const customCount = nextActive.filter((item) => item.source === 'custom').length;
    if (customCount >= MAX_CUSTOM_RECOMMENDATIONS) {
      continue;
    }

    const seq = nextCustomSeq;
    nextCustomSeq += 1;
    const customId = `rec-${String(seq).padStart(3, '0')}`;
    nextActive.push({
      id: customId,
      num: baseCount + seq,
      source: 'custom',
      catalogMatchId: null,
      title: entry.title,
      year: entry.year,
      language: entry.language,
      type: entry.type,
      tier: entry.tier,
      subcategory: entry.subcategory,
      part: RECOMMENDATIONS_PART,
      synopsis: entry.synopsis,
      recommendedBy: entry.recommendedBy,
      votes,
      voters,
      ...(voterIds.length > 0 ? { voterIds } : {}),
      ...(submittedByUserId ? { submittedByUserId } : {}),
      acceptedAt: entry.acceptedAt,
      syncedAt: nowMs,
      isFriendRecommended: true,
    });
    syncedCount += 1;
  }

  const nextState = {
    version: 1,
    batchWindowStartedAt: null,
    lastSyncedAt: nowMs,
    nextCustomSeq,
    pending: [],
    active: nextActive,
    suppressedCatalogIds: Array.from(suppressedSet),
    retired: [...(recState.retired || [])],
  };

  return { state: nextState, syncedCount, changed: true };
}

/**
 * Reconcile pending queue automatically when quota is met or the 24h batch window has elapsed.
 * @param {object} recState
 * @param {{ items: Array<object> }} baseCatalog
 * @param {number} [nowMs]
 * @param {number} [quota]
 */
export function reconcileRecommendations(
  recState,
  baseCatalog,
  nowMs = Date.now(),
  quota = DEFAULT_BATCH_QUOTA,
) {
  const safeState = recState || emptyRecommendationsState();
  const effectiveQuota = clampBatchQuota(quota);
  const hasPending = Array.isArray(safeState.pending) && safeState.pending.length > 0;
  if (!hasPending) {
    return { state: safeState, changed: false, syncedCount: 0 };
  }

  const quotaMet = safeState.pending.length >= effectiveQuota;
  const windowExpired =
    Number.isFinite(safeState.batchWindowStartedAt) &&
    nowMs - safeState.batchWindowStartedAt >= TWENTY_FOUR_HOURS_MS;

  if (!quotaMet && !windowExpired) {
    return { state: safeState, changed: false, syncedCount: 0 };
  }

  return applyBatchSync(safeState, baseCatalog, nowMs);
}

/**
 * Validate, duplicate-check, and queue a friend recommendation into Pending (auto-syncing if quota met).
 * @param {object} recState
 * @param {object} payload
 * @param {{ items: Array<object> }} baseCatalog
 * @param {number} [nowMs]
 * @param {number} [quota]
 * @param {string} [voterId]
 */
export function addPendingRecommendation(
  recState,
  payload,
  baseCatalog,
  nowMs = Date.now(),
  quota = DEFAULT_BATCH_QUOTA,
  voterId = '',
) {
  const safeState = recState || emptyRecommendationsState();
  const effectiveQuota = clampBatchQuota(quota);
  const clean = validateRecommendationInput(payload);
  const cleanVoterId = sanitizeText(typeof voterId === 'string' ? voterId : '', 128);

  const dup = checkRecommendationDuplicate(clean, safeState, baseCatalog);
  if (dup.kind === 'pending' || dup.kind === 'active') {
    throw createHttpError(409, dup.message);
  }

  const currentCustomActive = (safeState.active || []).filter((x) => x.source === 'custom').length;
  const pendingCustomEstimate = (safeState.pending || []).filter(
    (p) => !baseCatalog.items.some((item) => isSameTitleAndYear(p, item)),
  ).length;
  if (dup.kind === 'none' && currentCustomActive + pendingCustomEstimate >= MAX_CUSTOM_RECOMMENDATIONS) {
    throw createHttpError(400, `Maximum of ${MAX_CUSTOM_RECOMMENDATIONS} custom recommendations reached.`);
  }

  const pendingEntry = {
    pendingId: `pend-${crypto.randomUUID().slice(0, 8)}`,
    ...clean,
    votes: 1,
    voters: [clean.recommendedBy],
    ...(cleanVoterId ? { voterIds: [cleanVoterId], submittedByUserId: cleanVoterId } : {}),
    acceptedAt: nowMs,
  };

  const nextPending = [...(safeState.pending || []), pendingEntry];
  const queuedState = {
    ...safeState,
    pending: nextPending,
    batchWindowStartedAt:
      !Array.isArray(safeState.pending) ||
      safeState.pending.length === 0 ||
      !Number.isFinite(safeState.batchWindowStartedAt)
        ? nowMs
        : safeState.batchWindowStartedAt,
  };

  const reconciled = reconcileRecommendations(queuedState, baseCatalog, nowMs, effectiveQuota);
  return {
    state: reconciled.state,
    accepted: pendingEntry,
    autoSynced: reconciled.changed,
    duplicateOfCatalog: dup.kind === 'catalog',
  };
}

/**
 * Remove a pending or active recommendation, restoring catalog visibility or retiring custom metadata.
 * @param {object} recState
 * @param {{ pendingId?: string, id?: string }} target
 */
export function removeRecommendation(recState, target = {}) {
  const safeState = recState || emptyRecommendationsState();

  if (typeof target.pendingId === 'string' && target.pendingId.trim()) {
    const pid = target.pendingId.trim();
    const nextPending = (safeState.pending || []).filter((entry) => entry.pendingId !== pid);
    if (nextPending.length === (safeState.pending || []).length) {
      return { state: safeState, removed: false };
    }
    return {
      state: {
        ...safeState,
        pending: nextPending,
        batchWindowStartedAt: nextPending.length > 0 ? nextPending[0].acceptedAt : null,
      },
      removed: true,
    };
  }

  if (typeof target.id === 'string' && target.id.trim()) {
    const targetId = target.id.trim();
    const existing = (safeState.active || []).find((entry) => entry.id === targetId);
    if (!existing) {
      return { state: safeState, removed: false };
    }

    const nextActive = safeState.active.filter((entry) => entry.id !== targetId);
    let nextSuppressed = [...(safeState.suppressedCatalogIds || [])];
    const nextRetired = [...(safeState.retired || [])];

    if (existing.source === 'catalog') {
      nextSuppressed = nextSuppressed.filter((id) => id !== targetId);
    } else if (!nextRetired.some((entry) => entry.id === existing.id)) {
      nextRetired.push(existing);
    }

    return {
      state: {
        ...safeState,
        active: nextActive,
        suppressedCatalogIds: nextSuppressed,
        retired: nextRetired,
      },
      removed: true,
    };
  }

  return { state: safeState, removed: false };
}

function applyVoteToEntry(entry, rawVoterName, rawVoterId = '') {
  const voter =
    sanitizeText(typeof rawVoterName === 'string' ? rawVoterName : '', 40) || 'Friend';
  const cleanVoterId = sanitizeText(typeof rawVoterId === 'string' ? rawVoterId : '', 128);
  const { votes, voters, voterIds, submittedByUserId } = normalizeVotesAndVoters(entry, entry.recommendedBy);

  if (cleanVoterId) {
    const voterIdKey = cleanVoterId.toLowerCase();
    if (voterIds.some((existingId) => existingId.toLowerCase() === voterIdKey)) {
      return {
        alreadyVoted: true,
        entry: {
          ...entry,
          votes,
          voters,
          voterIds,
          ...(submittedByUserId ? { submittedByUserId } : {}),
        },
      };
    }
    const nextVoterIds =
      voterIds.length < MAX_STORED_VOTER_IDS ? [...voterIds, cleanVoterId] : [...voterIds];
    const voterKey = voter.toLowerCase();
    const hasDisplayName = voters.some((existing) => existing.toLowerCase() === voterKey);
    const nextVoters =
      !hasDisplayName && voters.length < MAX_STORED_VOTERS ? [...voters, voter] : [...voters];
    return {
      alreadyVoted: false,
      entry: {
        ...entry,
        votes: votes + 1,
        voters: nextVoters,
        voterIds: nextVoterIds,
        ...(submittedByUserId ? { submittedByUserId } : {}),
      },
    };
  }

  const voterKey = voter.toLowerCase();
  if (voters.some((existing) => existing.toLowerCase() === voterKey)) {
    return {
      alreadyVoted: true,
      entry: {
        ...entry,
        votes,
        voters,
        ...(voterIds.length > 0 ? { voterIds } : {}),
        ...(submittedByUserId ? { submittedByUserId } : {}),
      },
    };
  }
  const nextVoters = voters.length < MAX_STORED_VOTERS ? [...voters, voter] : [...voters];
  return {
    alreadyVoted: false,
    entry: {
      ...entry,
      votes: votes + 1,
      voters: nextVoters,
      ...(voterIds.length > 0 ? { voterIds } : {}),
      ...(submittedByUserId ? { submittedByUserId } : {}),
    },
  };
}

/**
 * Cast a +1 friend vote on a pending or active recommendation with verified voterId or name dedupe.
 * @param {object} recState
 * @param {{ pendingId?: string, id?: string }} target
 * @param {string} [voterName]
 * @param {string} [voterId]
 */
export function voteRecommendation(recState, target = {}, voterName = 'Friend', voterId = '') {
  const safeState = recState || emptyRecommendationsState();
  const pendingId = typeof target?.pendingId === 'string' ? target.pendingId.trim() : '';
  const activeId = typeof target?.id === 'string' ? target.id.trim() : '';

  if (!pendingId && !activeId) {
    throw createHttpError(400, 'Specify a pendingId or id to vote.');
  }

  if (pendingId) {
    const pendingList = Array.isArray(safeState.pending) ? safeState.pending : [];
    const idx = pendingList.findIndex((entry) => entry.pendingId === pendingId);
    if (idx !== -1) {
      const updated = applyVoteToEntry(pendingList[idx], voterName, voterId);
      const nextPending = pendingList.map((entry, i) => (i === idx ? updated.entry : entry));
      return {
        state: {
          ...safeState,
          pending: nextPending,
        },
        entry: updated.entry,
        kind: 'pending',
        alreadyVoted: updated.alreadyVoted,
      };
    }
  }

  if (activeId) {
    const activeList = Array.isArray(safeState.active) ? safeState.active : [];
    const idx = activeList.findIndex((entry) => entry.id === activeId);
    if (idx !== -1) {
      const updated = applyVoteToEntry(activeList[idx], voterName, voterId);
      const nextActive = activeList.map((entry, i) => (i === idx ? updated.entry : entry));
      return {
        state: {
          ...safeState,
          active: nextActive,
        },
        entry: updated.entry,
        kind: 'active',
        alreadyVoted: updated.alreadyVoted,
      };
    }
  }

  throw createHttpError(404, 'Recommendation not found.');
}

/**
 * Strip voter lists and internal submitter IDs before returning recommendation entries to clients.
 * @param {object} entry
 * @param {boolean} [isActive]
 */
export function sanitizeRecommendationForClient(entry, isActive = false) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const { voters, voterIds, submittedByUserId, retired, ...safe } = entry;
  return safe;
}

/**
 * Sanitize recommendations state for client responses by removing voter arrays, internal IDs, and retired history.
 * @param {object} recState
 */
export function sanitizeRecommendationsStateForClient(recState) {
  const safeState = recState || emptyRecommendationsState();
  const { retired, ...rest } = safeState;
  return {
    ...rest,
    pending: Array.isArray(safeState.pending)
      ? safeState.pending.map((entry) => sanitizeRecommendationForClient(entry, false)).filter(Boolean)
      : [],
    active: Array.isArray(safeState.active)
      ? safeState.active.map((entry) => sanitizeRecommendationForClient(entry, true)).filter(Boolean)
      : [],
  };
}

/**
 * Build effective normal, recommended, and lookup catalog views from base catalog + recommendations state.
 * @param {{ items: Array<object>, parts: string[], subcategories: string[] }} baseCatalog
 * @param {object} recState
 */
export function buildEffectiveCatalog(baseCatalog, recState) {
  const safeState = recState || emptyRecommendationsState();
  const suppressedSet = new Set(safeState.suppressedCatalogIds || []);
  const active = Array.isArray(safeState.active) ? safeState.active : [];
  const retired = Array.isArray(safeState.retired) ? safeState.retired : [];

  const customActive = active
    .filter((entry) => entry.source === 'custom')
    .map((entry) => ({ ...sanitizeRecommendationForClient(entry, true), isFriendRecommended: true }));

  const items = [
    ...baseCatalog.items.filter((item) => !suppressedSet.has(item.id)),
    ...customActive,
  ];
  const recommendedItems = active.map((entry) => ({
    ...sanitizeRecommendationForClient(entry, true),
    isFriendRecommended: true,
  }));

  const allItemsById = new Map();
  for (const item of baseCatalog.items) {
    allItemsById.set(item.id, item);
  }
  for (const item of retired) {
    allItemsById.set(item.id, item);
  }
  for (const item of recommendedItems) {
    allItemsById.set(item.id, item);
  }

  const subcategories = [...baseCatalog.subcategories];
  for (const entry of [...customActive, ...recommendedItems]) {
    if (entry.subcategory && !subcategories.includes(entry.subcategory)) {
      subcategories.push(entry.subcategory);
    }
  }

  const parts =
    customActive.length > 0 && !baseCatalog.parts.includes(RECOMMENDATIONS_PART)
      ? [...baseCatalog.parts, RECOMMENDATIONS_PART]
      : [...baseCatalog.parts];

  return {
    items,
    recommendedItems,
    allItemsById,
    parts,
    subcategories,
  };
}

/**
 * Summarize batch queue timing and counts for client UI badges/timers.
 * @param {object} recState
 * @param {number} [quota]
 * @param {number} [nowMs]
 */
export function buildRecommendationsMeta(
  recState,
  quota = DEFAULT_BATCH_QUOTA,
  nowMs = Date.now(),
) {
  const safeState = recState || emptyRecommendationsState();
  const effectiveQuota = clampBatchQuota(quota);
  const pendingCount = Array.isArray(safeState.pending) ? safeState.pending.length : 0;
  const batchWindowStartedAt =
    pendingCount > 0 && Number.isFinite(safeState.batchWindowStartedAt)
      ? safeState.batchWindowStartedAt
      : null;
  const nextSyncAt =
    batchWindowStartedAt !== null ? batchWindowStartedAt + TWENTY_FOUR_HOURS_MS : null;

  return {
    pendingCount,
    activeCount: Array.isArray(safeState.active) ? safeState.active.length : 0,
    suppressedCount: Array.isArray(safeState.suppressedCatalogIds)
      ? safeState.suppressedCatalogIds.length
      : 0,
    quota: effectiveQuota,
    batchWindowStartedAt,
    nextSyncAt,
    lastSyncedAt: Number.isFinite(safeState.lastSyncedAt) ? safeState.lastSyncedAt : null,
    serverNow: nowMs,
  };
}
