import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStorageAdapter } from '../src/storage.js';

function createMockUpstashFetch({ initial = {}, failHttp = false } = {}) {
  const store = new Map(Object.entries(initial));
  const calls = [];

  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init?.headers || {}, body: JSON.parse(init?.body || '[]') });
    if (failHttp) {
      return { ok: false, status: 500, json: async () => ({ error: 'upstream error' }) };
    }

    const args = JSON.parse(init.body);
    const cmd = String(args[0] || '').toUpperCase();
    const key = String(args[1] || '');

    if (cmd === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ result: store.has(key) ? store.get(key) : null }),
      };
    }

    if (cmd === 'SET') {
      const value = String(args[2] ?? '');
      const nx = String(args[3] || '').toUpperCase() === 'NX';
      if (nx && store.has(key)) {
        return { ok: true, status: 200, json: async () => ({ result: null }) };
      }
      store.set(key, value);
      return { ok: true, status: 200, json: async () => ({ result: 'OK' }) };
    }

    if (cmd === 'EVAL') {
      const evalKey = String(args[3] || '');
      const expected = String(args[4] ?? '');
      const next = String(args[5] ?? '');
      const cur = store.has(evalKey) ? store.get(evalKey) : null;
      if ((cur === null && expected === '') || cur === expected) {
        store.set(evalKey, next);
        return { ok: true, status: 200, json: async () => ({ result: 1 }) };
      }
      return { ok: true, status: 200, json: async () => ({ result: 0 }) };
    }

    return { ok: false, status: 400, json: async () => ({ error: 'unsupported command' }) };
  };

  return { store, calls, fetchImpl };
}

describe('storage adapter (fs and Upstash Redis REST)', () => {
  it('supports atomic fs backend for state, recommendations, auth secret, and session NX registration', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-fs-storage-'));
    try {
      const storage = createStorageAdapter({
        statePath: path.join(tmpDir, 'state.json'),
        recommendationsPath: path.join(tmpDir, 'recommendations.json'),
        sessionsDir: path.join(tmpDir, 'sessions'),
      });
      assert.equal(storage.backend, 'fs');

      assert.deepEqual(await storage.loadState(), { activeQueue: [], archived: [] });
      await storage.saveState({ activeQueue: [{ id: '001', selectedAt: 100, expiresAt: 200 }], archived: [] });
      assert.equal((await storage.loadState()).activeQueue[0].id, '001');

      const recEmpty = await storage.loadRecommendations();
      assert.deepEqual(recEmpty.pending, []);
      await storage.saveRecommendations({ ...recEmpty, pending: [], nextCustomSeq: 3 });
      assert.equal((await storage.loadRecommendations()).nextCustomSeq, 3);

      const s1 = await storage.loadOrCreateAuthSecret();
      const s2 = await storage.loadOrCreateAuthSecret();
      assert.match(s1, /^[a-f0-9]{64}$/);
      assert.equal(s1, s2);

      const rec = {
        version: 1,
        id: 'noir-01',
        createdAt: 1000,
        passwordSalt: 'aa'.repeat(16),
        passwordHash: 'bb'.repeat(64),
        tokenVersion: 1,
        activeQueue: [],
        archived: [],
      };
      assert.equal(await storage.createSessionRecordIfAbsent('noir-01', rec), true);
      assert.equal(await storage.createSessionRecordIfAbsent('noir-01', rec), false);
      const loadedSession = await storage.loadSessionRecord('noir-01');
      assert.equal(loadedSession.id, 'noir-01');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('uses Upstash Redis REST backend with Bearer auth, NX claims, secret race resolution, and fail-loud errors', async () => {
    const mock = createMockUpstashFetch();
    const token = 'upstash-secret-token-xyz';
    const storage = createStorageAdapter({
      statePath: './state.json',
      recommendationsPath: './recommendations.json',
      sessionsDir: './sessions',
      upstashUrl: 'https://example-redis.upstash.io/',
      upstashToken: token,
      keyPrefix: 'cr-test:',
      fetchImpl: mock.fetchImpl,
    });

    assert.equal(storage.backend, 'upstash');

    await storage.saveState({ activeQueue: [{ id: '022', selectedAt: 10, expiresAt: 20 }], archived: [] });
    assert.equal(mock.calls[0].headers.Authorization, `Bearer ${token}`);
    assert.equal(mock.calls[0].body[0], 'SET');
    assert.equal(mock.calls[0].body[1], 'cr-test:state');

    const loadedState = await storage.loadState();
    assert.equal(loadedState.activeQueue[0].id, '022');

    // Secret NX race returns pre-existing cluster secret when NX loses
    mock.store.set('cr-test:auth-secret', 'cluster-winner-secret-99');
    const resolvedSecret = await storage.loadOrCreateAuthSecret();
    assert.equal(resolvedSecret, 'cluster-winner-secret-99');

    // Session NX claim enforces uniqueness atomically
    const sessionRecord = {
      version: 1,
      id: 'kino-42',
      createdAt: 2000,
      passwordSalt: 'cc'.repeat(16),
      passwordHash: 'dd'.repeat(64),
      tokenVersion: 1,
      activeQueue: [],
      archived: [],
    };
    assert.equal(await storage.createSessionRecordIfAbsent('kino-42', sessionRecord), true);
    assert.equal(await storage.createSessionRecordIfAbsent('kino-42', sessionRecord), false);
    assert.equal((await storage.loadSessionRecord('kino-42')).id, 'kino-42');

    // Upstream HTTP 500 fails loud instead of masking outage as empty state
    const failingStorage = createStorageAdapter({
      upstashUrl: 'https://example-redis.upstash.io',
      upstashToken: token,
      fetchImpl: createMockUpstashFetch({ failHttp: true }).fetchImpl,
    });
    await assert.rejects(
      () => failingStorage.loadState(),
      (err) => err.statusCode === 503 && !err.message.includes(token),
    );

    // Partial Upstash env config throws 500 instead of silently falling back to ephemeral disk
    assert.throws(
      () => createStorageAdapter({ upstashUrl: 'https://example-redis.upstash.io', upstashToken: '' }),
      (err) => err.statusCode === 500,
    );
    assert.throws(
      () => createStorageAdapter({ upstashUrl: '', upstashToken: 'only-token' }),
      (err) => err.statusCode === 500,
    );

    // Concurrent optimistic CAS updates preserve both mutations instead of lost-update overwrite
    const casMock = createMockUpstashFetch();
    const casStorage = createStorageAdapter({
      upstashUrl: 'https://example-redis.upstash.io',
      upstashToken: token,
      keyPrefix: 'cr-cas:',
      fetchImpl: async (u, i) => casMock.fetchImpl(u, i),
    });
    let firstSawInitial = false;
    const p1 = casStorage.updateState(async (st) => {
      if (!firstSawInitial) {
        firstSawInitial = true;
        await new Promise((r) => setTimeout(r, 15));
      }
      if (st.activeQueue.some((e) => e.id === '001')) return { state: st, changed: false };
      return {
        state: { ...st, activeQueue: [...st.activeQueue, { id: '001', selectedAt: 1, expiresAt: 2 }] },
        changed: true,
      };
    });
    const p2 = casStorage.updateState(async (st) => {
      if (st.activeQueue.some((e) => e.id === '002')) return { state: st, changed: false };
      return {
        state: { ...st, activeQueue: [...st.activeQueue, { id: '002', selectedAt: 3, expiresAt: 4 }] },
        changed: true,
      };
    });
    await Promise.all([p1, p2]);
    const finalCas = await casStorage.loadState();
    assert.deepEqual(finalCas.activeQueue.map((x) => x.id).sort(), ['001', '002']);
  });

  it('supports watch room parity (NX creation, load, save, concurrent updateRoom) on fs and throws 501 for user watchlists', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-fs-rooms-'));
    try {
      const sessionsDir = path.join(tmpDir, 'sessions');
      const storage = createStorageAdapter({
        statePath: path.join(tmpDir, 'state.json'),
        recommendationsPath: path.join(tmpDir, 'recommendations.json'),
        sessionsDir,
      });

      await assert.rejects(
        () => storage.loadUserWatchlist('11111111-1111-4111-8111-111111111111'),
        (err) => err && err.statusCode === 501,
      );
      await assert.rejects(
        () => storage.upsertUserWatchlist('11111111-1111-4111-8111-111111111111', { state: { activeQueue: [], archived: [] }, region: 'US' }),
        (err) => err && err.statusCode === 501,
      );
      await assert.rejects(
        () => storage.updateUserWatchlist('11111111-1111-4111-8111-111111111111', () => ({ changed: false })),
        (err) => err && err.statusCode === 501,
      );

      assert.equal(await storage.loadRoom('ROOM01'), null);
      const createdAt = 1_700_000_000_000;
      const expiresAt = createdAt + 86_400_000;
      const roomRecord = {
        code: 'room01',
        hostTokenHash: 'fs_hash_123',
        hostName: 'Host',
        topic: 'cr-room-room01-abcd',
        filters: { pool: 'all', types: [], mood: null, recommendedOnly: false },
        activeSpin: null,
        knockout: null,
        version: 1,
        createdAt,
        expiresAt,
      };

      assert.equal(await storage.createRoomIfAbsent('room01', roomRecord), true);
      assert.equal(await storage.createRoomIfAbsent('ROOM01', roomRecord), false);
      assert.equal(fs.existsSync(path.join(tmpDir, 'rooms', 'ROOM01.json')), true);

      const loaded = await storage.loadRoom('ROOM01');
      assert.equal(loaded.code, 'ROOM01');
      assert.equal(loaded.hostTokenHash, 'fs_hash_123');

      let delayed = false;
      const u1 = storage.updateRoom('ROOM01', async (room) => {
        if (!delayed) {
          delayed = true;
          await new Promise((r) => setTimeout(r, 15));
        }
        return {
          changed: true,
          room: { ...room, filters: { ...room.filters, pool: 'movie' } },
        };
      });
      const u2 = storage.updateRoom('ROOM01', async (room) => ({
        changed: true,
        room: { ...room, knockout: { round: 1, contenders: ['001', '002'] } },
      }));
      await Promise.all([u1, u2]);

      const finalRoom = await storage.loadRoom('ROOM01');
      assert.equal(finalRoom.filters.pool, 'movie');
      assert.deepEqual(finalRoom.knockout, { round: 1, contenders: ['001', '002'] });
      assert.equal(finalRoom.version, 3);

      await storage.saveRoom('ROOM01', { ...finalRoom, hostName: 'UpdatedHost' });
      assert.equal((await storage.loadRoom('ROOM01')).hostName, 'UpdatedHost');

      await assert.rejects(
        () => storage.loadRoom('../etc'),
        (err) => err && err.statusCode === 400,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports watch room parity (NX creation, load, save, concurrent CAS updateRoom) on Upstash and throws 501 for user watchlists', async () => {
    const mock = createMockUpstashFetch();
    const storage = createStorageAdapter({
      upstashUrl: 'https://example-redis.upstash.io',
      upstashToken: 'upstash-rooms-token',
      keyPrefix: 'cr-rooms:',
      fetchImpl: mock.fetchImpl,
    });

    await assert.rejects(
      () => storage.loadUserWatchlist('11111111-1111-4111-8111-111111111111'),
      (err) => err && err.statusCode === 501,
    );
    await assert.rejects(
      () => storage.upsertUserWatchlist('11111111-1111-4111-8111-111111111111', { state: { activeQueue: [], archived: [] }, region: 'US' }),
      (err) => err && err.statusCode === 501,
    );
    await assert.rejects(
      () => storage.updateUserWatchlist('11111111-1111-4111-8111-111111111111', () => ({ changed: false })),
      (err) => err && err.statusCode === 501,
    );

    const createdAt = 1_700_000_000_000;
    const expiresAt = createdAt + 86_400_000;
    const roomRecord = {
      code: 'up0001',
      hostTokenHash: 'up_hash_456',
      hostName: 'Sam',
      topic: 'cr-room-up0001-efgh',
      filters: { pool: 'all', types: [], mood: null, recommendedOnly: false },
      activeSpin: null,
      knockout: null,
      version: 1,
      createdAt,
      expiresAt,
    };

    assert.equal(await storage.createRoomIfAbsent('up0001', roomRecord), true);
    assert.equal(await storage.createRoomIfAbsent('UP0001', roomRecord), false);
    assert.equal(mock.store.has('cr-rooms:room:UP0001'), true);

    let delayed = false;
    const r1 = storage.updateRoom('UP0001', async (room) => {
      if (!delayed) {
        delayed = true;
        await new Promise((r) => setTimeout(r, 15));
      }
      return {
        changed: true,
        room: { ...room, filters: { ...room.filters, types: ['tv'] } },
      };
    });
    const r2 = storage.updateRoom('UP0001', async (room) => ({
      changed: true,
      room: { ...room, activeSpin: { id: '777', winnerIndex: 0 } },
    }));
    await Promise.all([r1, r2]);

    const finalRoom = await storage.loadRoom('UP0001');
    assert.deepEqual(finalRoom.filters.types, ['tv']);
    assert.deepEqual(finalRoom.activeSpin, { id: '777', winnerIndex: 0 });
    assert.equal(finalRoom.version, 3);

    const saved = await storage.saveRoom('UP0001', { ...finalRoom, hostName: 'Sam2' });
    assert.equal(saved.hostName, 'Sam2');
    assert.equal((await storage.loadRoom('UP0001')).hostName, 'Sam2');

    // Exhausted CAS conflicts on Upstash updateRoom throw 503
    const conflictStorage = createStorageAdapter({
      upstashUrl: 'https://example-redis.upstash.io',
      upstashToken: 'upstash-rooms-token',
      keyPrefix: 'cr-rooms:',
      fetchImpl: async (u, init) => {
        const args = JSON.parse(init.body);
        if (String(args[0]).toUpperCase() === 'EVAL') {
          return { ok: true, status: 200, json: async () => ({ result: 0 }) };
        }
        return mock.fetchImpl(u, init);
      },
    });
    await assert.rejects(
      () => conflictStorage.updateRoom('UP0001', (room) => ({ changed: true, room: { ...room, hostName: 'Nope' } })),
      (err) => err && err.statusCode === 503,
    );
  });
});
