import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

const emptyState = () => ({ activeQueue: [], archived: [] });

function createValidationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function sanitizeNoteText(value) {
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 240);
}

function normalizeRatingPayload(payload = {}) {
  if (payload !== undefined && (!payload || typeof payload !== 'object' || Array.isArray(payload))) {
    throw createValidationError('Rating payload must be an object.');
  }
  const { rating, note } = payload ?? {};
  const isValidRating =
    rating === undefined || rating === null || (Number.isInteger(rating) && rating >= 1 && rating <= 5);
  if (!isValidRating) {
    throw createValidationError('Rating must be null or an integer between 1 and 5.');
  }

  let normalizedNote = '';
  if (note !== undefined && note !== null) {
    if (typeof note !== 'string') {
      throw createValidationError('Rating note must be a string.');
    }
    normalizedNote = sanitizeNoteText(note);
  }

  return {
    rating: rating ?? null,
    note: normalizedNote,
  };
}

function applyRatingFields(entry, { rating, note }, nowMs) {
  const { rating: _r, ratingNote: _n, ratedAt: _t, ...base } = entry;
  if (rating != null || note) {
    if (rating != null) base.rating = rating;
    if (note) base.ratingNote = note;
    base.ratedAt = nowMs;
  }
  return base;
}

function sanitizeArchivedEntry(entry) {
  const { rating, ratingNote, ratedAt, ...rest } = entry;
  const cleaned = { ...rest };
  const hasValidRating = Number.isInteger(rating) && rating >= 1 && rating <= 5;
  const sanitizedNote = typeof ratingNote === 'string' ? sanitizeNoteText(ratingNote) : '';

  if (hasValidRating) cleaned.rating = rating;
  if (sanitizedNote) cleaned.ratingNote = sanitizedNote;
  if ((hasValidRating || sanitizedNote) && Number.isFinite(ratedAt)) {
    cleaned.ratedAt = ratedAt;
  }
  return cleaned;
}

/**
 * Normalize parsed queue/archive state object, falling back cleanly on corrupt fields.
 * @param {unknown} parsed
 * @returns {{ activeQueue: Array<object>, archived: Array<object> }}
 */
export function parseStateObject(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyState();
  const activeQueue = Array.isArray(parsed.activeQueue)
    ? parsed.activeQueue.filter(
        (e) =>
          e &&
          typeof e === 'object' &&
          typeof e.id === 'string' &&
          Number.isFinite(e.selectedAt) &&
          Number.isFinite(e.expiresAt),
      )
    : [];
  const archived = Array.isArray(parsed.archived)
    ? parsed.archived
        .filter((e) => e && typeof e === 'object' && typeof e.id === 'string')
        .map(sanitizeArchivedEntry)
    : [];
  return { activeQueue, archived };
}

/**
 * Load persisted 24h queue and archive state from disk, falling back cleanly if missing or corrupt.
 * @param {string} stateFilePath
 * @returns {{ activeQueue: Array<object>, archived: Array<object> }}
 */
export function loadState(stateFilePath) {
  try {
    const raw = fs.readFileSync(stateFilePath, 'utf8');
    return parseStateObject(JSON.parse(raw));
  } catch {
    return emptyState();
  }
}

/**
 * Atomically persist state to disk via a temporary sibling file and rename.
 * @param {string} stateFilePath
 * @param {{ activeQueue: Array<object>, archived: Array<object> }} state
 */
export function saveState(stateFilePath, state) {
  const dir = path.dirname(stateFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${stateFilePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, stateFilePath);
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
 * Move any activeQueue items whose 24h timer has elapsed into archived.
 * @param {{ activeQueue: Array<object>, archived: Array<object> }} state
 * @param {number} [nowMs]
 */
export function reconcileExpired(state, nowMs = Date.now()) {
  const stillActive = [];
  const newlyArchived = [];
  const archivedIds = new Set(state.archived.map((item) => item.id));

  for (const entry of state.activeQueue) {
    if (entry.expiresAt <= nowMs) {
      if (!archivedIds.has(entry.id)) {
        archivedIds.add(entry.id);
        newlyArchived.push({
          id: entry.id,
          selectedAt: entry.selectedAt,
          expiredAt: nowMs,
          archivedReason: 'expired_24h',
        });
      }
    } else {
      stillActive.push(entry);
    }
  }

  if (newlyArchived.length === 0 && stillActive.length === state.activeQueue.length) {
    return { state, changed: false };
  }

  return {
    state: {
      activeQueue: stillActive,
      archived: [...newlyArchived, ...state.archived],
    },
    changed: true,
  };
}

/**
 * Add a selected title ID to the 24h activeQueue (idempotent if already active or archived).
 * @param {{ activeQueue: Array<object>, archived: Array<object> }} state
 * @param {string} id
 * @param {number} [nowMs]
 */
export function addSelection(state, id, nowMs = Date.now()) {
  if (state.activeQueue.some((item) => item.id === id) || state.archived.some((item) => item.id === id)) {
    return state;
  }

  return {
    activeQueue: [
      { id, selectedAt: nowMs, expiresAt: nowMs + TWENTY_FOUR_HOURS_MS },
      ...state.activeQueue,
    ],
    archived: state.archived,
  };
}

/**
 * Restore an item from activeQueue or archived back to the eligible wheel pool.
 * @param {{ activeQueue: Array<object>, archived: Array<object> }} state
 * @param {string} id
 */
export function restoreItem(state, id) {
  return {
    activeQueue: state.activeQueue.filter((item) => item.id !== id),
    archived: state.archived.filter((item) => item.id !== id),
  };
}

/**
 * Immediately move an item into archived (idempotent if already archived), optionally applying a rating/note.
 * @param {{ activeQueue: Array<object>, archived: Array<object> }} state
 * @param {string} id
 * @param {number} [nowMs]
 * @param {{ rating?: number|null, note?: string }|null} [ratingPayload]
 */
export function archiveNow(state, id, nowMs = Date.now(), ratingPayload = null) {
  const normalizedRating = ratingPayload != null ? normalizeRatingPayload(ratingPayload) : null;
  const existingQueue = state.activeQueue.find((item) => item.id === id);
  const nextActive = state.activeQueue.filter((item) => item.id !== id);
  const existingArchivedIndex = state.archived.findIndex((item) => item.id === id);

  if (existingArchivedIndex !== -1) {
    if (normalizedRating === null) {
      return { activeQueue: nextActive, archived: state.archived };
    }
    const nextArchived = state.archived.map((item, idx) =>
      idx === existingArchivedIndex ? applyRatingFields(item, normalizedRating, nowMs) : item,
    );
    return { activeQueue: nextActive, archived: nextArchived };
  }

  const baseEntry = {
    id,
    selectedAt: existingQueue?.selectedAt ?? nowMs,
    expiredAt: nowMs,
    archivedReason: 'manual',
  };
  const newEntry = normalizedRating !== null ? applyRatingFields(baseEntry, normalizedRating, nowMs) : baseEntry;

  return {
    activeQueue: nextActive,
    archived: [newEntry, ...state.archived],
  };
}

/**
 * Set or clear a rating and note on an already-archived item immutably.
 * @param {{ activeQueue: Array<object>, archived: Array<object> }} state
 * @param {string} id
 * @param {{ rating?: number|null, note?: string }} payload
 * @param {number} [nowMs]
 */
export function rateArchivedItem(state, id, payload, nowMs = Date.now()) {
  const targetIndex = state.archived.findIndex((item) => item.id === id);
  if (targetIndex === -1) {
    throw createValidationError('Title must be in Watched before rating.');
  }

  const normalized = normalizeRatingPayload(payload);
  const nextArchived = state.archived.map((item, idx) =>
    idx === targetIndex ? applyRatingFields(item, normalized, nowMs) : item,
  );

  return {
    activeQueue: state.activeQueue,
    archived: nextArchived,
  };
}
