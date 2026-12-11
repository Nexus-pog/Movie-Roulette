import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRecommendations } from '../src/parser.js';
import {
  DEFAULT_BATCH_QUOTA,
  clampBatchQuota,
  normalizeTitleKey,
  loadRecommendationsState,
  saveRecommendationsState,
  checkRecommendationDuplicate,
  validateRecommendationInput,
  addPendingRecommendation,
  applyBatchSync,
  reconcileRecommendations,
  removeRecommendation,
  voteRecommendation,
  sanitizeRecommendationForClient,
  sanitizeRecommendationsStateForClient,
  buildEffectiveCatalog,
  buildRecommendationsMeta,
} from '../src/recommendations.js';
import { TWENTY_FOUR_HOURS_MS } from '../src/state.js';

const baseCatalog = parseRecommendations(path.resolve('underrated_recommendations.txt'));

describe('recommendations store & batch sync', () => {
  it('normalizes titles without stripping leading articles and distinguishes remakes by year', () => {
    assert.equal(normalizeTitleKey('The Vast of Night!'), 'the vast of night');
    assert.equal(normalizeTitleKey('Save & Protect'), 'save and protect');

    const empty = loadRecommendationsState(path.join(os.tmpdir(), 'missing-rec.json'));
    const noOpSync = applyBatchSync(empty, baseCatalog, 1_700_000_000_000);
    assert.equal(noOpSync.changed, false);
    assert.equal(noOpSync.syncedCount, 0);

    const offByOne = checkRecommendationDuplicate(
      { title: 'Beyond the Infinite Two Minutes', year: '2021' },
      empty,
      baseCatalog,
    );
    assert.equal(offByOne.kind, 'catalog');
    assert.equal(offByOne.match.id, '001');

    const remake = checkRecommendationDuplicate(
      { title: 'Timecrimes', year: '2025' },
      empty,
      baseCatalog,
    );
    assert.equal(remake.kind, 'none');
  });

  it('validates and strips control characters from input payloads', () => {
    const cleaned = validateRecommendationInput({
      title: 'Past\u0007 Lives\n',
      year: '2023',
      language: 'English / Korean',
      type: 'movie',
      tier: 'essential',
      subcategory: 'Drama',
      synopsis: 'Childhood\u0000 sweethearts reunite.',
      recommendedBy: 'Sam\u001b',
    });
    assert.equal(cleaned.title, 'Past Lives');
    assert.equal(cleaned.synopsis, 'Childhood sweethearts reunite.');
    assert.equal(cleaned.recommendedBy, 'Sam');

    assert.throws(
      () => validateRecommendationInput({ title: '   ', year: '2023', synopsis: 'Ok' }),
      (err) => err.statusCode === 400,
    );
    assert.throws(
      () => validateRecommendationInput({ title: 'Ok', year: '2023', type: 'podcast', synopsis: 'Ok' }),
      (err) => err.statusCode === 400,
    );
  });

  it('queues pending picks, rejects 409 duplicates in pending/active, and auto-syncs at quota=5', () => {
    let state = loadRecommendationsState(path.join(os.tmpdir(), 'missing-rec-2.json'));
    const t0 = 1_700_000_000_000;

    // 1st pick matches catalog #022 Cure
    const r1 = addPendingRecommendation(
      state,
      {
        title: 'Cure',
        year: '1997',
        language: 'Japanese',
        type: 'movie',
        tier: 'underrated',
        subcategory: 'Mystery',
        synopsis: 'Detective investigates murders.',
        recommendedBy: 'Alex',
      },
      baseCatalog,
      t0,
      DEFAULT_BATCH_QUOTA,
    );
    state = r1.state;
    assert.equal(r1.autoSynced, false);
    assert.equal(r1.duplicateOfCatalog, true);
    assert.equal(state.pending.length, 1);
    assert.equal(state.batchWindowStartedAt, t0);

    // Duplicate in pending throws 409
    assert.throws(
      () => addPendingRecommendation(state, { title: 'Cure', year: '1997', synopsis: 'Dup' }, baseCatalog, t0 + 1000, 5),
      (err) => err.statusCode === 409,
    );

    // Add 4 more distinct custom picks -> 5th triggers auto-sync
    for (let i = 2; i <= 5; i += 1) {
      const res = addPendingRecommendation(
        state,
        { title: `Custom Film ${i}`, year: '2023', synopsis: `Synopsis ${i}`, recommendedBy: 'Sam' },
        baseCatalog,
        t0 + i * 1000,
        5,
      );
      state = res.state;
      assert.equal(res.autoSynced, i === 5);
    }

    assert.equal(state.pending.length, 0);
    assert.equal(state.active.length, 5);
    assert.deepEqual(state.suppressedCatalogIds, ['022']);

    // Duplicate in active throws 409
    assert.throws(
      () => addPendingRecommendation(state, { title: 'Custom Film 2', year: '2023', synopsis: 'Dup' }, baseCatalog, t0 + 9000, 5),
      (err) => err.statusCode === 409,
    );

    const effective = buildEffectiveCatalog(baseCatalog, state);
    assert.equal(effective.recommendedItems.length, 5);
    assert.equal(effective.items.some((item) => item.id === '022'), false);
    assert.equal(effective.items.some((item) => item.title === 'Custom Film 2'), true);
    assert.equal(effective.allItemsById.has('022'), true);
  });

  it('auto-syncs when 24h elapses, recovers corrupt JSON, and restores/retires cleanly on removal', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-store-'));
    const filePath = path.join(tmpDir, 'recommendations.json');
    fs.writeFileSync(filePath, '{corrupt json', 'utf8');
    let state = loadRecommendationsState(filePath);
    assert.deepEqual(state.pending, []);
    assert.deepEqual(state.active, []);

    const t0 = 1_700_000_000_000;
    state = addPendingRecommendation(
      state,
      { title: 'Cure', year: '1997', synopsis: 'Catalog duplicate.' },
      baseCatalog,
      t0,
      5,
    ).state;
    state = addPendingRecommendation(
      state,
      { title: 'Brand New Indie Gem', year: '2026', synopsis: 'New indie drama.' },
      baseCatalog,
      t0 + 5000,
      5,
    ).state;

    const metaPending = buildRecommendationsMeta(state, 5, t0 + 5000);
    assert.equal(metaPending.pendingCount, 2);
    assert.equal(metaPending.nextSyncAt, t0 + TWENTY_FOUR_HOURS_MS);

    const before24h = reconcileRecommendations(state, baseCatalog, t0 + TWENTY_FOUR_HOURS_MS - 1, 5);
    assert.equal(before24h.changed, false);

    const after24h = reconcileRecommendations(state, baseCatalog, t0 + TWENTY_FOUR_HOURS_MS, 5);
    assert.equal(after24h.changed, true);
    assert.equal(after24h.syncedCount, 2);
    saveRecommendationsState(filePath, after24h.state);

    const reloaded = loadRecommendationsState(filePath);
    assert.equal(reloaded.active.length, 2);
    const customItem = reloaded.active.find((x) => x.source === 'custom');
    assert.match(customItem.id, /^rec-001$/);

    // Removing catalog-backed duplicate un-suppresses #022
    const remCat = removeRecommendation(reloaded, { id: '022' });
    assert.equal(remCat.removed, true);
    assert.deepEqual(remCat.state.suppressedCatalogIds, []);

    // Removing custom item retains it in retired for session history lookup
    const remCustom = removeRecommendation(remCat.state, { id: customItem.id });
    assert.equal(remCustom.removed, true);
    assert.equal(remCustom.state.retired.some((x) => x.id === customItem.id), true);
    const effective = buildEffectiveCatalog(baseCatalog, remCustom.state);
    assert.equal(effective.allItemsById.has(customItem.id), true);
    assert.equal(effective.items.some((x) => x.id === customItem.id), false);
    assert.equal(clampBatchQuota(99), 6);
    assert.equal(clampBatchQuota(2), 5);
  });

  it('prevents non-transitive ±1 year matches from duplicating catalog IDs in pending or active', () => {
    const t0 = 1_700_000_000_000;
    let state = loadRecommendationsState(path.join(os.tmpdir(), 'missing-transitive.json'));

    // Cure is #022 (1997). Submitting Cure (1996) matches #022 via ±1 year.
    state = addPendingRecommendation(
      state,
      { title: 'Cure', year: '1996', synopsis: 'Off by minus one year.' },
      baseCatalog,
      t0,
      5,
    ).state;

    // Cure (1998) also matches #022 (1997) even though |1998 - 1996| = 2.
    const dupPending = checkRecommendationDuplicate(
      { title: 'Cure', year: '1998' },
      state,
      baseCatalog,
    );
    assert.equal(dupPending.kind, 'pending');
    assert.throws(
      () =>
        addPendingRecommendation(
          state,
          { title: 'Cure', year: '1998', synopsis: 'Off by plus one year.' },
          baseCatalog,
          t0 + 1000,
          5,
        ),
      (err) => err.statusCode === 409,
    );

    // Even if two pending items matched the same catalog ID in a batch file, sync only keeps one active entry
    const craftedBatch = {
      ...state,
      pending: [
        ...state.pending,
        {
          pendingId: 'pend-crafted',
          title: 'Cure',
          year: '1998',
          language: 'Japanese',
          type: 'movie',
          tier: 'underrated',
          subcategory: 'Mystery',
          synopsis: 'Crafted duplicate.',
          recommendedBy: 'Sam',
          acceptedAt: t0 + 2000,
          autofillSource: 'manual',
        },
      ],
    };
    const synced = applyBatchSync(craftedBatch, baseCatalog, t0 + 5000);
    assert.equal(synced.state.active.filter((x) => x.id === '022').length, 1);

    // After #022 is active, Cure (1998) is still blocked as an active duplicate
    const dupActive = checkRecommendationDuplicate(
      { title: 'Cure', year: '1998' },
      synced.state,
      baseCatalog,
    );
    assert.equal(dupActive.kind, 'active');
    assert.throws(
      () =>
        addPendingRecommendation(
          synced.state,
          { title: 'Cure', year: '1998', synopsis: 'After sync duplicate.' },
          baseCatalog,
          t0 + 6000,
          5,
        ),
      (err) => err.statusCode === 409,
    );
  });
});

describe('Wave 1 recommendations polish and voting', () => {
  it('preserves Unicode letters/digits in normalizeTitleKey and converts newlines to spaces in synopsis', () => {
    assert.equal(normalizeTitleKey('千と千尋の神隠し'), '千と千尋の神隠し');
    assert.equal(normalizeTitleKey('Café & 2046!'), 'cafe and 2046');

    const added = addPendingRecommendation(
      {},
      {
        title: 'Spirited Away',
        year: '2001',
        language: 'Japanese (with subtitles)',
        type: 'movie',
        tier: 'underrated',
        subcategory: 'Fantasy',
        synopsis: 'First line.\nSecond line.\tIndented.',
        recommendedBy: 'Sora',
      },
      baseCatalog,
      1_700_000_000_000,
      5,
    );
    assert.equal(added.accepted.synopsis, 'First line. Second line. Indented.');
    assert.equal(added.accepted.votes, 1);
    assert.deepEqual(added.accepted.voters, ['Sora']);
  });

  it('supports voteRecommendation on pending and active entries with case-insensitive dedupe, 20-voter cap, and sync carry-over', () => {
    const t0 = 1_700_000_000_000;
    const added = addPendingRecommendation(
      {},
      {
        title: 'Obscure Festival Gem',
        year: '2016',
        language: 'English',
        type: 'movie',
        tier: 'underrated',
        synopsis: 'A hidden festival film.',
        recommendedBy: 'Maya',
      },
      baseCatalog,
      t0,
      5,
    );
    const pendingId = added.accepted.pendingId;

    // Case-insensitive duplicate voter does not increment votes
    const dupVote = voteRecommendation(added.state, { pendingId }, 'maya');
    assert.equal(dupVote.alreadyVoted, true);
    assert.equal(dupVote.entry.votes, 1);
    assert.deepEqual(dupVote.entry.voters, ['Maya']);

    // Unique votes increment both votes and voters, capping voters list at 20
    let currentState = dupVote.state;
    for (let i = 1; i <= 22; i += 1) {
      const voted = voteRecommendation(currentState, { pendingId }, `Friend ${i}`);
      assert.equal(voted.alreadyVoted, false);
      currentState = voted.state;
    }
    const pendingAfter = currentState.pending.find((item) => item.pendingId === pendingId);
    assert.equal(pendingAfter.votes, 23);
    assert.equal(pendingAfter.voters.length, 20);
    assert.equal(pendingAfter.voters[0], 'Maya');

    // Votes and voters carry over to active when batch-synced, and active entries can still receive votes
    const synced = applyBatchSync(currentState, baseCatalog, t0 + 1000, 5);
    const activeEntry = synced.state.active.find((item) => item.title === 'Obscure Festival Gem');
    assert.ok(activeEntry);
    assert.equal(activeEntry.votes, 23);
    assert.equal(activeEntry.voters.length, 20);

    const activeVote = voteRecommendation(synced.state, { id: activeEntry.id }, 'Latecomer');
    assert.equal(activeVote.kind, 'active');
    assert.equal(activeVote.alreadyVoted, false);
    assert.equal(activeVote.entry.votes, 24);
    assert.equal(activeVote.entry.voters.length, 20);

    assert.throws(
      () => voteRecommendation(activeVote.state, { id: 'missing-id' }, 'Maya'),
      (err) => err.statusCode === 404,
    );
  });

  it('deduplicates votes by verified voterId even past 20 voters or changed display names, and strips PII in client sanitizers', () => {
    const t0 = 1_700_000_000_000;
    const added = addPendingRecommendation(
      {},
      {
        title: 'Verified Dedupe Film',
        year: '2024',
        language: 'English',
        type: 'movie',
        tier: 'underrated',
        synopsis: 'Tests user-ID vote deduplication.',
        recommendedBy: 'Alice',
      },
      baseCatalog,
      t0,
      5,
      'user-alice',
    );
    const pendingId = added.accepted.pendingId;

    // Same user ID cannot vote again even by spoofing a different voterName
    const selfDup = voteRecommendation(added.state, { pendingId }, 'DifferentName', 'user-alice');
    assert.equal(selfDup.alreadyVoted, true);
    assert.equal(selfDup.entry.votes, 1);

    // Fill 22 distinct verified voter IDs (past MAX_STORED_VOTERS = 20)
    let state = selfDup.state;
    for (let i = 1; i <= 22; i += 1) {
      const res = voteRecommendation(state, { pendingId }, 'Friend', `user-${i}`);
      assert.equal(res.alreadyVoted, false);
      state = res.state;
    }
    assert.equal(state.pending[0].votes, 23);

    // User #22 (past the 20-voter display cap!) is STILL blocked from double-voting
    const dupPastCap = voteRecommendation(state, { pendingId }, 'SpoofedName', 'user-22');
    assert.equal(dupPastCap.alreadyVoted, true);
    assert.equal(dupPastCap.entry.votes, 23);

    // Sync carries voterIds over to active, and client sanitizers strip voters, voterIds, submittedByUserId, and retired
    const synced = applyBatchSync(dupPastCap.state, baseCatalog, t0 + 1000, 5);
    const activeEntry = synced.state.active[0];
    const dupActive = voteRecommendation(synced.state, { id: activeEntry.id }, 'Spoofed', 'user-22');
    assert.equal(dupActive.alreadyVoted, true);

    const removed = removeRecommendation(dupActive.state, { id: activeEntry.id });
    assert.equal(removed.state.retired.length, 1);

    const sanitizedPending = sanitizeRecommendationForClient(dupPastCap.state.pending[0], false);
    assert.equal(sanitizedPending.votes, 23);
    assert.equal(sanitizedPending.voters, undefined);
    assert.equal(sanitizedPending.voterIds, undefined);
    assert.equal(sanitizedPending.submittedByUserId, undefined);

    const sanitizedState = sanitizeRecommendationsStateForClient({
      ...dupActive.state,
      retired: removed.state.retired,
    });
    assert.equal(sanitizedState.retired, undefined);
    assert.equal(sanitizedState.active[0].voters, undefined);
    assert.equal(sanitizedState.active[0].voterIds, undefined);

    // checkRecommendationDuplicate strips voters, voterIds, and submittedByUserId from pending & active match
    const pendingDup = checkRecommendationDuplicate(
      { title: 'Verified Dedupe Film', year: '2024' },
      dupPastCap.state,
      baseCatalog,
    );
    assert.equal(pendingDup.kind, 'pending');
    assert.equal(pendingDup.match.votes, 23);
    assert.equal(pendingDup.match.voters, undefined);
    assert.equal(pendingDup.match.voterIds, undefined);
    assert.equal(pendingDup.match.submittedByUserId, undefined);

    const activeDup = checkRecommendationDuplicate(
      { title: 'Verified Dedupe Film', year: '2024' },
      dupActive.state,
      baseCatalog,
    );
    assert.equal(activeDup.kind, 'active');
    assert.equal(activeDup.match.voters, undefined);
    assert.equal(activeDup.match.voterIds, undefined);
    assert.equal(activeDup.match.submittedByUserId, undefined);
  });
});
