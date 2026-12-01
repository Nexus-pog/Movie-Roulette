import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TWENTY_FOUR_HOURS_MS,
  loadState,
  saveState,
  reconcileExpired,
  addSelection,
  restoreItem,
  archiveNow,
  rateArchivedItem,
} from '../src/state.js';

describe('state management & 24h reconciliation', () => {
  it('returns empty state when file is missing or corrupt', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-'));
    const missing = path.join(tmpDir, 'missing.json');
    assert.deepEqual(loadState(missing), { activeQueue: [], archived: [] });

    const corrupt = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(corrupt, '{not-valid-json', 'utf8');
    assert.deepEqual(loadState(corrupt), { activeQueue: [], archived: [] });

    const badEntries = path.join(tmpDir, 'bad-entries.json');
    fs.writeFileSync(
      badEntries,
      JSON.stringify({
        activeQueue: [null, { id: 123 }, { id: '001', selectedAt: 100, expiresAt: 500 }],
        archived: [null, 'bad', { id: '002', selectedAt: 50, expiredAt: 60, archivedReason: 'manual' }],
      }),
      'utf8',
    );
    const loaded = loadState(badEntries);
    assert.equal(loaded.activeQueue.length, 1);
    assert.equal(loaded.activeQueue[0].id, '001');
    assert.equal(loaded.archived.length, 1);
    assert.equal(loaded.archived[0].id, '002');
    assert.doesNotThrow(() => reconcileExpired(loaded, 1000));
  });

  it('adds selection with 24h expiry and prevents duplicates', () => {
    const now = 1_700_000_000_000;
    let state = { activeQueue: [], archived: [] };
    state = addSelection(state, '001', now);
    state = addSelection(state, '001', now + 1000);
    assert.equal(state.activeQueue.length, 1);
    assert.equal(state.activeQueue[0].expiresAt, now + TWENTY_FOUR_HOURS_MS);
  });

  it('reconciles expired entries into archived after 24h', () => {
    const now = 1_700_000_000_000;
    let state = { activeQueue: [], archived: [] };
    state = addSelection(state, '001', now);
    state = addSelection(state, '002', now + 5000);

    const before = reconcileExpired(state, now + TWENTY_FOUR_HOURS_MS - 1);
    assert.equal(before.changed, false);
    assert.equal(before.state.activeQueue.length, 2);

    const atExpiry = reconcileExpired(state, now + TWENTY_FOUR_HOURS_MS);
    assert.equal(atExpiry.changed, true);
    assert.equal(atExpiry.state.activeQueue.length, 1);
    assert.equal(atExpiry.state.activeQueue[0].id, '002');
    assert.equal(atExpiry.state.archived.length, 1);
    assert.equal(atExpiry.state.archived[0].id, '001');
    assert.equal(atExpiry.state.archived[0].archivedReason, 'expired_24h');
  });

  it('supports restoreItem and archiveNow idempotently', () => {
    const now = 1_700_000_000_000;
    let state = { activeQueue: [], archived: [] };
    state = addSelection(state, '010', now);
    state = archiveNow(state, '010', now + 100);
    state = archiveNow(state, '010', now + 200);
    assert.equal(state.activeQueue.length, 0);
    assert.equal(state.archived.length, 1);
    assert.equal(state.archived[0].archivedReason, 'manual');

    state = restoreItem(state, '010');
    state = restoreItem(state, '010');
    assert.equal(state.activeQueue.length, 0);
    assert.equal(state.archived.length, 0);
  });

  it('saves and reloads state atomically', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-save-'));
    const file = path.join(tmpDir, 'state.json');
    const state = addSelection({ activeQueue: [], archived: [] }, '042', 123456);
    saveState(file, state);
    assert.deepEqual(loadState(file), state);
  });

  it('rates and clears ratings on archived items immutably', () => {
    const now = 1_700_000_000_000;
    const baseState = archiveNow(addSelection({ activeQueue: [], archived: [] }, '010', now), '010', now + 100);
    const longNote = `  Sharp\u0000\u0007\u007f thriller ${'x'.repeat(250)}  `;
    const rated = rateArchivedItem(baseState, '010', { rating: 5, note: longNote }, now + 500);

    // Original state must remain unchanged
    assert.equal('rating' in baseState.archived[0], false);
    assert.equal('ratingNote' in baseState.archived[0], false);
    assert.equal('ratedAt' in baseState.archived[0], false);

    assert.equal(rated.archived[0].rating, 5);
    assert.equal(rated.archived[0].ratingNote.length, 240);
    assert.equal(rated.archived[0].ratingNote.startsWith('Sharp thriller '), true);
    assert.equal(rated.archived[0].ratedAt, now + 500);
    assert.equal(rated.archived[0].id, '010');
    assert.equal(rated.archived[0].selectedAt, now);
    assert.equal(rated.archived[0].expiredAt, now + 100);
    assert.equal(rated.archived[0].archivedReason, 'manual');

    // Clearing rating and note removes all rating keys while preserving archive metadata
    const cleared = rateArchivedItem(rated, '010', { rating: null, note: '' }, now + 900);
    assert.deepEqual(cleared.archived[0], {
      id: '010',
      selectedAt: now,
      expiredAt: now + 100,
      archivedReason: 'manual',
    });
    assert.equal('rating' in cleared.archived[0], false);
    assert.equal('ratingNote' in cleared.archived[0], false);
    assert.equal('ratedAt' in cleared.archived[0], false);
  });

  it('throws 400 error on invalid rating payloads or unarchived items', () => {
    const now = 1_700_000_000_000;
    const activeState = addSelection({ activeQueue: [], archived: [] }, '010', now);
    assert.throws(
      () => rateArchivedItem(activeState, '010', { rating: 4, note: 'Good' }, now + 100),
      (err) => err instanceof Error && err.statusCode === 400,
    );

    const archivedState = archiveNow(activeState, '010', now + 100);
    for (const badPayload of [
      { rating: 0, note: '' },
      { rating: 6, note: '' },
      { rating: 3.5, note: '' },
      { rating: '5', note: '' },
      { rating: 4, note: 123 },
      { rating: 4, note: { text: 'bad' } },
    ]) {
      assert.throws(
        () => rateArchivedItem(archivedState, '010', badPayload, now + 200),
        (err) => err instanceof Error && err.statusCode === 400,
      );
    }
  });

  it('archiveNow atomically records rating options and updates existing archived entries', () => {
    const now = 1_700_000_000_000;
    const activeState = addSelection({ activeQueue: [], archived: [] }, '010', now);
    const archivedWithRating = archiveNow(activeState, '010', now + 100, {
      rating: 4,
      note: '  Sharp thriller  ',
    });

    assert.equal(archivedWithRating.activeQueue.length, 0);
    assert.deepEqual(archivedWithRating.archived[0], {
      id: '010',
      selectedAt: now,
      expiredAt: now + 100,
      archivedReason: 'manual',
      rating: 4,
      ratingNote: 'Sharp thriller',
      ratedAt: now + 100,
    });

    const updatedArchived = archiveNow(archivedWithRating, '010', now + 500, {
      rating: 5,
      note: 'Rewatch classic',
    });
    assert.equal(updatedArchived.archived.length, 1);
    assert.equal(updatedArchived.archived[0].expiredAt, now + 100);
    assert.equal(updatedArchived.archived[0].rating, 5);
    assert.equal(updatedArchived.archived[0].ratingNote, 'Rewatch classic');
    assert.equal(updatedArchived.archived[0].ratedAt, now + 500);

    // Calling archiveNow without ratingOptions on an already rated item preserves existing rating
    const preserved = archiveNow(updatedArchived, '010', now + 700);
    assert.equal(preserved.archived[0].rating, 5);
    assert.equal(preserved.archived[0].ratingNote, 'Rewatch classic');
  });

  it('loadState strips corrupted rating fields while preserving valid ones and unrated entries', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-ratings-load-'));
    const file = path.join(tmpDir, 'state.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        activeQueue: [],
        archived: [
          {
            id: '001',
            selectedAt: 100,
            expiredAt: 200,
            archivedReason: 'manual',
            rating: 9,
            ratingNote: 42,
            ratedAt: 'not-a-number',
          },
          {
            id: '002',
            selectedAt: 100,
            expiredAt: 200,
            archivedReason: 'manual',
            rating: 2.5,
            ratingNote: '  Valid\u0000 note  ',
            ratedAt: 300,
          },
          {
            id: '003',
            selectedAt: 100,
            expiredAt: 200,
            archivedReason: 'expired_24h',
          },
          {
            id: '004',
            selectedAt: 100,
            expiredAt: 200,
            archivedReason: 'manual',
            rating: 4,
            ratingNote: 'Loved it',
            ratedAt: 400,
          },
        ],
      }),
      'utf8',
    );

    const loaded = loadState(file);
    assert.deepEqual(loaded.archived[0], {
      id: '001',
      selectedAt: 100,
      expiredAt: 200,
      archivedReason: 'manual',
    });
    assert.equal('rating' in loaded.archived[0], false);
    assert.equal('ratingNote' in loaded.archived[0], false);
    assert.equal('ratedAt' in loaded.archived[0], false);

    assert.deepEqual(loaded.archived[1], {
      id: '002',
      selectedAt: 100,
      expiredAt: 200,
      archivedReason: 'manual',
      ratingNote: 'Valid note',
      ratedAt: 300,
    });
    assert.equal('rating' in loaded.archived[1], false);

    assert.deepEqual(loaded.archived[2], {
      id: '003',
      selectedAt: 100,
      expiredAt: 200,
      archivedReason: 'expired_24h',
    });
    assert.equal('rating' in loaded.archived[2], false);
    assert.equal('ratingNote' in loaded.archived[2], false);
    assert.equal('ratedAt' in loaded.archived[2], false);

    assert.deepEqual(loaded.archived[3], {
      id: '004',
      selectedAt: 100,
      expiredAt: 200,
      archivedReason: 'manual',
      rating: 4,
      ratingNote: 'Loved it',
      ratedAt: 400,
    });
  });

  it('handles parallel saveState calls on the same target file without tmp collisions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-parallel-save-'));
    const file = path.join(tmpDir, 'state.json');

    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        Promise.resolve().then(() => {
          const state = addSelection({ activeQueue: [], archived: [] }, String(idx).padStart(3, '0'), 1000 + idx);
          saveState(file, state);
        }),
      ),
    );

    const finalLoaded = loadState(file);
    assert.equal(finalLoaded.activeQueue.length, 1);
    const leftoverTmp = fs.readdirSync(tmpDir).filter((name) => name.endsWith('.tmp'));
    assert.equal(leftoverTmp.length, 0);
  });
});
