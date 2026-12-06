import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createRoomManager,
  ROOM_CODE_ALPHABET,
  ROOM_TTL_MS,
  ROOM_HOST_COOKIE_NAME,
  normalizeRoomCode,
  sanitizeRoomForClient,
} from '../src/rooms.js';
import { createStorageAdapter } from '../src/storage.js';
import { createSupabaseClient } from '../src/supabaseClient.js';

const CLUSTER_SECRET = 'room-cluster-secret-0123456789abcdef0123456789abcdef';

function createMockStorage(initialSecret = CLUSTER_SECRET, overrides = {}) {
  const rooms = new Map();
  const calls = [];

  const storage = {
    async loadOrCreateAuthSecret() {
      calls.push({ method: 'loadOrCreateAuthSecret' });
      if (overrides.loadOrCreateAuthSecret) return overrides.loadOrCreateAuthSecret();
      return initialSecret;
    },
    async loadRoom(code) {
      const normalized = code.trim().toUpperCase();
      calls.push({ method: 'loadRoom', code: normalized });
      if (overrides.loadRoom) return overrides.loadRoom(normalized);
      const stored = rooms.get(normalized);
      return stored ? structuredClone(stored) : null;
    },
    async createRoomIfAbsent(code, roomRecord) {
      const normalized = code.trim().toUpperCase();
      calls.push({ method: 'createRoomIfAbsent', code: normalized });
      if (overrides.createRoomIfAbsent) {
        return overrides.createRoomIfAbsent(normalized, roomRecord, rooms);
      }
      if (rooms.has(normalized)) return false;
      rooms.set(normalized, structuredClone({ ...roomRecord, code: normalized, version: 1 }));
      return true;
    },
    async saveRoom(code, roomRecord) {
      const normalized = code.trim().toUpperCase();
      calls.push({ method: 'saveRoom', code: normalized });
      const next = structuredClone({ ...roomRecord, code: normalized });
      rooms.set(normalized, next);
      return structuredClone(next);
    },
    async updateRoom(code, mutatorFn) {
      const normalized = code.trim().toUpperCase();
      calls.push({ method: 'updateRoom', code: normalized });
      if (overrides.updateRoom) return overrides.updateRoom(normalized, mutatorFn, rooms);
      const current = rooms.has(normalized) ? structuredClone(rooms.get(normalized)) : null;
      const outcome = await mutatorFn(current);
      if (!outcome || outcome.changed === false) {
        return { changed: false, room: outcome?.room ? structuredClone(outcome.room) : current };
      }
      const nextVersion = current ? current.version + 1 : 1;
      const nextRoom = structuredClone({
        ...(outcome.room ?? outcome.next),
        code: normalized,
        version: nextVersion,
      });
      rooms.set(normalized, nextRoom);
      return { changed: true, room: structuredClone(nextRoom) };
    },
  };

  return { storage, rooms, calls };
}

function createMockSupabaseBroadcast(overrides = {}) {
  const broadcasts = [];
  const client = {
    hasSecretKey: true,
    async broadcast(message) {
      if (overrides.broadcast) {
        return overrides.broadcast(message, broadcasts);
      }
      broadcasts.push(structuredClone(message));
    },
  };
  return { client, broadcasts };
}

function cookieHeaderFromSetCookie(setCookieHeader) {
  return String(setCookieHeader || '').split(';')[0];
}

function makeTitles(count = 8) {
  return Array.from({ length: count }, (_, idx) => ({
    id: String(idx + 1).padStart(3, '0'),
    title: `Film ${idx + 1}`,
    year: String(1995 + idx),
    type: idx % 2 === 0 ? 'movie' : 'tv',
    tier: 'underrated',
    language: 'English',
    subcategory: 'Thriller',
  }));
}

describe('Watch Room Manager (src/rooms.js)', () => {
  it('createRoom generates alphabet-safe 6-char code, raw topic, hashed token, 24h TTL, and HMAC HttpOnly cookie', async () => {
    const nowMs = 1_700_000_000_000;
    const { storage, rooms } = createMockStorage();
    const { client } = createMockSupabaseBroadcast();
    const manager = createRoomManager({
      storage,
      supabaseClient: client,
      isSecureRequest: (req) => Boolean(req?.headers?.['x-forwarded-proto'] === 'https'),
      nowFn: () => nowMs,
    });

    assert.equal(ROOM_TTL_MS, 24 * 60 * 60 * 1000);
    assert.equal(ROOM_CODE_ALPHABET, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    assert.equal(ROOM_HOST_COOKIE_NAME, 'cr_room_host');

    const { room, hostCookieHeader } = await manager.createRoom(
      {
        hostName: '  Alex\u0000  Mercer  With Very Long Host Name  ',
        filters: {
          pool: 'SERIES',
          types: ['TV', 'Anime_Series', 'tv'],
          mood: '  Rainy\nNoir  ',
          recommendedOnly: 1,
        },
      },
      { headers: { 'x-forwarded-proto': 'https' } },
    );

    assert.equal(room.code.length, 6);
    for (const ch of room.code) {
      assert.equal(ROOM_CODE_ALPHABET.includes(ch), true, `Unexpected char ${ch} in code ${room.code}`);
    }
    assert.match(room.topic, new RegExp(`^cr-room-${room.code.toLowerCase()}-[a-f0-9]{8,}$`));
    assert.equal(room.topic.startsWith('realtime:'), false);
    assert.equal(room.hostName, 'Alex Mercer With Very Lo');
    assert.equal(room.hostName.length, 24);
    assert.deepEqual(room.filters, {
      pool: 'series',
      types: ['tv', 'anime_series'],
      mood: 'Rainy Noir',
      recommendedOnly: true,
    });
    assert.equal(room.activeSpin, null);
    assert.equal(room.knockout, null);
    assert.equal(room.version, 1);
    assert.equal(room.createdAt, nowMs);
    assert.equal(room.expiresAt, nowMs + ROOM_TTL_MS);
    assert.equal(room.isHost, true);
    assert.equal('hostTokenHash' in room, false);
    assert.equal('hostToken' in room, false);

    // Storage record contains SHA-256 hostTokenHash and NEVER raw hostToken
    const stored = rooms.get(room.code);
    assert.ok(stored);
    assert.match(stored.hostTokenHash, /^[a-f0-9]{64}$/);
    assert.equal('hostToken' in stored, false);

    // Cookie attributes and domain-separated HMAC verification
    assert.match(
      hostCookieHeader,
      /^cr_room_host=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=86400; Secure$/,
    );
    const rawCookieVal = cookieHeaderFromSetCookie(hostCookieHeader).split('=')[1];
    const [cookieCode, rawToken, sigB64] = rawCookieVal.split('.');
    assert.equal(cookieCode, room.code);
    assert.match(rawToken, /^[a-f0-9]{48}$/);
    assert.equal(
      crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex'),
      stored.hostTokenHash,
    );
    const derivedKey = crypto
      .createHmac('sha256', CLUSTER_SECRET)
      .update('cinema-roulette-room-host-v1')
      .digest();
    const expectedSig = crypto
      .createHmac('sha256', derivedKey)
      .update(`${cookieCode}:${rawToken}`, 'utf8')
      .digest('base64url');
    assert.equal(sigB64, expectedSig);

    // Non-secure request omits ; Secure and defaults hostName / filters cleanly
    const plainRes = await manager.createRoom({ hostName: '   ' });
    assert.equal(plainRes.room.hostName, 'Host');
    assert.deepEqual(plainRes.room.filters, {
      pool: 'all',
      types: [],
      mood: null,
      recommendedOnly: false,
    });
    assert.match(
      plainRes.hostCookieHeader,
      /^cr_room_host=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=86400$/,
    );
  });

  it('retries code allocation on collision and throws 503 if all attempts collide', async () => {
    let attempts = 0;
    const { storage } = createMockStorage(CLUSTER_SECRET, {
      async createRoomIfAbsent(code, record, rooms) {
        attempts += 1;
        if (attempts === 1) return false;
        rooms.set(code, structuredClone(record));
        return true;
      },
    });
    const manager = createRoomManager({ storage });
    const created = await manager.createRoom({ hostName: 'Sam' });
    assert.equal(attempts, 2);
    assert.equal(created.room.hostName, 'Sam');

    const alwaysCollide = createMockStorage(CLUSTER_SECRET, {
      async createRoomIfAbsent() {
        return false;
      },
    });
    const failingManager = createRoomManager({ storage: alwaysCollide.storage });
    await assert.rejects(
      () => failingManager.createRoom({ hostName: 'Sam' }),
      (err) => err && err.statusCode === 503,
    );
  });

  it('normalizes room codes (lowercase/hyphens) and verifies host cookie strictly against room code & hostTokenHash', async () => {
    const nowMs = 1_700_000_000_000;
    const { storage } = createMockStorage();
    const manager = createRoomManager({ storage, nowFn: () => nowMs });

    assert.equal(normalizeRoomCode('  k7m-9pq '), 'K7M9PQ');
    assert.throws(() => normalizeRoomCode(''), (err) => err && err.statusCode === 400);
    assert.throws(() => normalizeRoomCode('BAD!'), (err) => err && err.statusCode === 400);
    assert.throws(() => normalizeRoomCode('ABC12'), (err) => err && err.statusCode === 400);

    const roomA = await manager.createRoom({ hostName: 'HostA' });
    const roomB = await manager.createRoom({ hostName: 'HostB' });

    const hostACookie = cookieHeaderFromSetCookie(roomA.hostCookieHeader);
    const hostBCookie = cookieHeaderFromSetCookie(roomB.hostCookieHeader);

    // Valid host cookie with lowercase + hyphenated code -> isHost: true
    const hyphenatedLower = `${roomA.room.code.slice(0, 3).toLowerCase()}-${roomA.room.code.slice(3).toLowerCase()}`;
    const asHostA = await manager.getRoom(hyphenatedLower, { headers: { cookie: hostACookie } });
    assert.equal(asHostA.code, roomA.room.code);
    assert.equal(asHostA.isHost, true);
    assert.equal('hostTokenHash' in asHostA, false);

    // Missing cookie (Guest) -> isHost: false
    const asGuest = await manager.getRoom(roomA.room.code, { headers: {} });
    assert.equal(asGuest.isHost, false);
    assert.equal('hostTokenHash' in asGuest, false);

    // Wrong room host cookie -> isHost: false
    const wrongRoom = await manager.getRoom(roomA.room.code, { headers: { cookie: hostBCookie } });
    assert.equal(wrongRoom.isHost, false);

    // Tampered signature -> isHost: false
    const tamperedSig = hostACookie.slice(0, -2) + (hostACookie.endsWith('AA') ? 'BB' : 'AA');
    assert.equal((await manager.getRoom(roomA.room.code, { headers: { cookie: tamperedSig } })).isHost, false);

    // Tampered code prefix inside cookie -> isHost: false
    const tamperedPrefix = `cr_room_host=${roomB.room.code}.${hostACookie.split('.').slice(1).join('.')}`;
    assert.equal((await manager.getRoom(roomA.room.code, { headers: { cookie: tamperedPrefix } })).isHost, false);

    // Valid HMAC signature for roomA's code, but mismatched hostTokenHash -> isHost: false
    const derivedKey = crypto
      .createHmac('sha256', CLUSTER_SECRET)
      .update('cinema-roulette-room-host-v1')
      .digest();
    const mismatchedToken = 'a'.repeat(48);
    const mismatchedSig = crypto
      .createHmac('sha256', derivedKey)
      .update(`${roomA.room.code}:${mismatchedToken}`, 'utf8')
      .digest('base64url');
    const mismatchedHashReq = {
      headers: { cookie: `cr_room_host=${roomA.room.code}.${mismatchedToken}.${mismatchedSig}` },
    };
    assert.equal((await manager.getRoom(roomA.room.code, mismatchedHashReq)).isHost, false);

    // sanitizeRoomForClient always strips secrets
    const sanitized = sanitizeRoomForClient(
      {
        code: 'K7M9PQ',
        hostTokenHash: 'secret-hash',
        hostToken: 'raw-secret',
        hostName: 'Alex',
        topic: 'cr-room-k7m9pq-abc123',
        filters: { pool: 'all', types: [], mood: null, recommendedOnly: false },
        activeSpin: null,
        knockout: null,
        version: 1,
        createdAt: 1,
        expiresAt: 2,
      },
      { isHost: false },
    );
    assert.equal('hostTokenHash' in sanitized, false);
    assert.equal('hostToken' in sanitized, false);
    assert.equal(sanitized.isHost, false);
  });

  it('returns null on getRoom and 404 on all mutations when missing or expired', async () => {
    let nowMs = 1_700_000_000_000;
    const { storage } = createMockStorage();
    const manager = createRoomManager({ storage, nowFn: () => nowMs });

    assert.equal(await manager.getRoom('AAAAAA', { headers: {} }), null);
    await assert.rejects(
      () => manager.updateRoomFilters({ rawCode: 'AAAAAA', req: { headers: {} }, filters: { pool: 'movie' } }),
      (err) => err && err.statusCode === 404,
    );

    const { room, hostCookieHeader } = await manager.createRoom({ hostName: 'Host' });
    const hostReq = { headers: { cookie: cookieHeaderFromSetCookie(hostCookieHeader) } };

    // Advance exactly to expiresAt boundary
    nowMs = room.expiresAt;
    assert.equal(await manager.getRoom(room.code, hostReq), null);

    await assert.rejects(
      () => manager.updateRoomFilters({ rawCode: room.code, req: hostReq, filters: { pool: 'movie' } }),
      (err) => err && err.statusCode === 404,
    );
    await assert.rejects(
      () => manager.spinRoom({ rawCode: room.code, req: hostReq, pickTitleFn: () => makeTitles(1)[0] }),
      (err) => err && err.statusCode === 404,
    );
    await assert.rejects(
      () => manager.updateKnockout({ rawCode: room.code, req: hostReq, action: 'start', poolTitles: makeTitles(3) }),
      (err) => err && err.statusCode === 404,
    );
    await assert.rejects(
      () => manager.closeRoom({ rawCode: room.code, req: hostReq }),
      (err) => err && err.statusCode === 404,
    );
  });

  it('enforces 403 on all room mutations for Guests and wrong-room hosts (Review Focus #4)', async () => {
    const { storage } = createMockStorage();
    const { client, broadcasts } = createMockSupabaseBroadcast();
    const manager = createRoomManager({ storage, supabaseClient: client, nowFn: () => 1_700_000_000_000 });

    const roomA = await manager.createRoom({ hostName: 'HostA' });
    const roomB = await manager.createRoom({ hostName: 'HostB' });

    const guestReq = { headers: {} };
    const wrongHostReq = { headers: { cookie: cookieHeaderFromSetCookie(roomB.hostCookieHeader) } };
    const derivedKey = crypto
      .createHmac('sha256', CLUSTER_SECRET)
      .update('cinema-roulette-room-host-v1')
      .digest();
    const mismatchedToken = 'b'.repeat(48);
    const mismatchedSig = crypto
      .createHmac('sha256', derivedKey)
      .update(`${roomA.room.code}:${mismatchedToken}`, 'utf8')
      .digest('base64url');
    const mismatchedHashReq = {
      headers: { cookie: `cr_room_host=${roomA.room.code}.${mismatchedToken}.${mismatchedSig}` },
    };

    for (const req of [guestReq, wrongHostReq, mismatchedHashReq]) {
      await assert.rejects(
        () => manager.updateRoomFilters({ rawCode: roomA.room.code, req, filters: { pool: 'movie' } }),
        (err) => err && err.statusCode === 403,
      );
      await assert.rejects(
        () => manager.spinRoom({ rawCode: roomA.room.code, req, pickTitleFn: () => makeTitles(1)[0] }),
        (err) => err && err.statusCode === 403,
      );
      await assert.rejects(
        () => manager.updateKnockout({ rawCode: roomA.room.code, req, action: 'start', poolTitles: [] }),
        (err) => err && err.statusCode === 403,
      );
      await assert.rejects(
        () => manager.closeRoom({ rawCode: roomA.room.code, req }),
        (err) => err && err.statusCode === 403,
      );
    }

    assert.equal(broadcasts.length, 0);
  });

  it('updateRoomFilters and spinRoom persist via CAS, broadcast raw topic, and survive transient broadcast errors', async () => {
    let nowMs = 1_700_000_000_000;
    let failBroadcast = false;
    const { storage } = createMockStorage();
    const { client, broadcasts } = createMockSupabaseBroadcast({
      async broadcast(msg, list) {
        if (failBroadcast) {
          throw new Error('realtime broadcast 503');
        }
        list.push(structuredClone(msg));
      },
    });
    const manager = createRoomManager({ storage, supabaseClient: client, nowFn: () => nowMs });

    const { room, hostCookieHeader } = await manager.createRoom({ hostName: 'Host' });
    const hostReq = { headers: { cookie: cookieHeaderFromSetCookie(hostCookieHeader) } };

    nowMs += 5000;
    const filtered = await manager.updateRoomFilters({
      rawCode: room.code,
      req: hostReq,
      filters: {
        pool: 'MOVIE',
        types: ['Movie', 'anime_movie', 'MOVIE'],
        mood: ' Late Night Mystery ',
        recommendedOnly: true,
      },
    });
    assert.equal(filtered.version, 2);
    assert.equal(filtered.isHost, true);
    assert.deepEqual(filtered.filters, {
      pool: 'movie',
      types: ['movie', 'anime_movie'],
      mood: 'Late Night Mystery',
      recommendedOnly: true,
    });
    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0].topic, room.topic);
    assert.equal(broadcasts[0].topic.startsWith('realtime:'), false);
    assert.equal(broadcasts[0].event, 'filters_updated');
    assert.equal(broadcasts[0].payload.room.isHost, false);
    assert.equal('hostTokenHash' in broadcasts[0].payload.room, false);

    // Long catalog language (34+ chars), long subcategory, and control chars in wheelMode/wheelScope
    const longLangRes = await manager.updateRoomFilters({
      rawCode: room.code,
      req: hostReq,
      filters: {
        pool: 'MOVIE',
        types: ['Movie', 'anime_movie', 'MOVIE'],
        mood: ' Late Night Mystery ',
        recommendedOnly: true,
        language: 'Dutch / French (English Subtitles)',
        subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers',
        wheelMode: ' KNOCKOUT\n ',
        wheelScope: ' Recommended\t ',
      },
    });
    assert.equal(longLangRes.filters.language, 'dutch / french (english subtitles)');
    assert.equal(longLangRes.filters.subcategory, '2. Mystery, Neo-Noir & Psychological Thrillers');
    assert.equal(longLangRes.filters.wheelMode, 'knockout');
    assert.equal(longLangRes.filters.wheelScope, 'recommended');
    assert.equal(longLangRes.version, 3);
    assert.equal(broadcasts.length, 2);
    assert.equal(broadcasts[1].payload.filters.language, 'dutch / french (english subtitles)');

    // spinRoom with filtersOverride and structured pickTitleFn response
    nowMs += 5000;
    const pickedTitle = makeTitles(3)[1];
    let capturedFilterArg = null;
    const spinRes = await manager.spinRoom({
      rawCode: room.code,
      req: hostReq,
      filtersOverride: { pool: 'all', types: ['tv'], mood: null, recommendedOnly: false },
      pickTitleFn: async ({ filters }) => {
        capturedFilterArg = filters;
        return { selected: pickedTitle, winnerIndex: 1, sliceIds: ['001', '002', '003'] };
      },
    });

    assert.deepEqual(capturedFilterArg, {
      pool: 'all',
      types: ['tv'],
      mood: null,
      recommendedOnly: false,
    });
    assert.equal(spinRes.room.version, 4);
    assert.equal(spinRes.room.isHost, true);
    assert.deepEqual(spinRes.room.filters, longLangRes.filters);
    assert.equal(spinRes.spin.id, pickedTitle.id);
    assert.deepEqual(spinRes.spin.selected, pickedTitle);
    assert.deepEqual(spinRes.spin.filters, {
      pool: 'all',
      types: ['tv'],
      mood: null,
      recommendedOnly: false,
    });
    assert.equal(spinRes.spin.winnerIndex, 1);
    assert.deepEqual(spinRes.spin.sliceIds, ['001', '002', '003']);
    assert.equal(spinRes.spin.startedAt, nowMs);
    assert.equal(spinRes.spin.version, 4);
    assert.deepEqual(spinRes.room.activeSpin, spinRes.spin);

    assert.equal(broadcasts.length, 3);
    assert.equal(broadcasts[2].topic, room.topic);
    assert.equal(broadcasts[2].topic.startsWith('realtime:'), false);
    assert.equal(broadcasts[2].event, 'spin_started');
    assert.equal(broadcasts[2].payload.spin.id, pickedTitle.id);
    assert.equal(broadcasts[2].payload.room.isHost, false);
    assert.equal('hostTokenHash' in broadcasts[2].payload.room, false);

    // Reconnecting Guest recovers activeSpin via getRoom
    const guestRoom = await manager.getRoom(room.code, { headers: {} });
    assert.equal(guestRoom.isHost, false);
    assert.deepEqual(guestRoom.activeSpin, spinRes.spin);

    // Transient broadcast outage must not fail persisted room spin
    failBroadcast = true;
    nowMs += 5000;
    const directPick = makeTitles(4)[3];
    const resilientSpin = await manager.spinRoom({
      rawCode: room.code,
      req: hostReq,
      pickTitleFn: () => directPick,
    });
    assert.equal(resilientSpin.room.version, 5);
    assert.equal(resilientSpin.spin.id, directPick.id);
    assert.equal((await manager.getRoom(room.code, { headers: {} })).activeSpin.id, directPick.id);

    // Null pickTitleFn result fails with 400 without mutating room
    await assert.rejects(
      () => manager.spinRoom({ rawCode: room.code, req: hostReq, pickTitleFn: () => null }),
      (err) => err && err.statusCode === 400,
    );
    assert.equal((await manager.getRoom(room.code, hostReq)).version, 5);
  });

  it('updateKnockout manages start -> rounds -> champion -> reset transitions and broadcasts knockout_updated', async () => {
    let nowMs = 1_700_000_000_000;
    const { storage } = createMockStorage();
    const { client, broadcasts } = createMockSupabaseBroadcast();
    const manager = createRoomManager({ storage, supabaseClient: client, nowFn: () => nowMs });

    const { room, hostCookieHeader } = await manager.createRoom({ hostName: 'Host' });
    const hostReq = { headers: { cookie: cookieHeaderFromSetCookie(hostCookieHeader) } };

    // Reject round before start and invalid action
    await assert.rejects(
      () => manager.updateKnockout({ rawCode: room.code, req: hostReq, action: 'round' }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => manager.updateKnockout({ rawCode: room.code, req: hostReq, action: 'bogus' }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => manager.updateKnockout({ rawCode: room.code, req: hostReq, action: 'start', poolTitles: [] }),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () =>
        manager.updateKnockout({
          rawCode: room.code,
          req: hostReq,
          action: 'start',
          poolTitles: [],
          contestantIds: ['001', '002'],
        }),
      (err) => err && err.statusCode === 400,
    );

    // Start with 8 titles -> selects 5 unique finalists
    const titles8 = makeTitles(8);
    const started = await manager.updateKnockout({
      rawCode: room.code,
      req: hostReq,
      action: 'start',
      poolTitles: titles8,
    });
    assert.equal(started.knockout.status, 'active');
    assert.equal(started.knockout.round, 0);
    assert.equal(started.knockout.order.length, 5);
    assert.equal(started.knockout.pool.length, 5);
    assert.deepEqual(started.knockout.eliminated, []);
    assert.equal(started.knockout.champion, null);
    assert.equal(new Set(started.knockout.order.map((t) => t.id)).size, 5);

    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0].topic, room.topic);
    assert.equal(broadcasts[0].event, 'knockout_updated');
    assert.equal(broadcasts[0].payload.room.isHost, false);

    // Play 4 elimination rounds until 1 champion remains
    let latest = started;
    for (let round = 1; round <= 4; round += 1) {
      nowMs += 1000;
      const prevPoolIds = latest.knockout.pool.map((t) => t.id);
      latest = await manager.updateKnockout({
        rawCode: room.code,
        req: hostReq,
        action: 'round',
      });
      assert.equal(latest.knockout.round, round);
      assert.equal(latest.knockout.eliminated.length, round);
      assert.equal(latest.knockout.pool.length, 5 - round);
      assert.ok(latest.knockout.lastEliminated);
      assert.equal(prevPoolIds[latest.knockout.lastEliminatedIndex], latest.knockout.lastEliminated.id);
      assert.equal(broadcasts[round].event, 'knockout_updated');
    }

    assert.equal(latest.knockout.status, 'completed');
    assert.ok(latest.knockout.champion);
    assert.equal(latest.knockout.championId, latest.knockout.pool[0].id);

    // Cannot play another round once champion is crowned
    await assert.rejects(
      () => manager.updateKnockout({ rawCode: room.code, req: hostReq, action: 'round' }),
      (err) => err && err.statusCode === 400,
    );

    // Start with explicit contestantIds subset
    const subset = await manager.updateKnockout({
      rawCode: room.code,
      req: hostReq,
      action: 'start',
      poolTitles: titles8,
      contestantIds: ['002', '005', '007'],
    });
    assert.deepEqual(
      subset.knockout.order.map((t) => t.id),
      ['002', '005', '007'],
    );
    assert.equal(subset.knockout.status, 'active');

    // Unit tests omitting poolTitles (null) with explicit contestantIds still work cleanly
    const noPoolUnit = await manager.updateKnockout({
      rawCode: room.code,
      req: hostReq,
      action: 'start',
      contestantIds: ['001', '002'],
    });
    assert.deepEqual(
      noPoolUnit.knockout.order.map((t) => t.id),
      ['001', '002'],
    );

    // Reset clears knockout bracket cleanly
    const resetRes = await manager.updateKnockout({
      rawCode: room.code,
      req: hostReq,
      action: 'reset',
    });
    assert.equal(resetRes.knockout, null);
    assert.equal(broadcasts.at(-1).event, 'knockout_updated');
    assert.equal(broadcasts.at(-1).payload.knockout, null);
  });

  it('closeRoom expires the room, broadcasts room_closed, clears cr_room_host, and works end-to-end with fs storage', async () => {
    let nowMs = 1_700_000_000_000;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-rooms-test-'));
    try {
      const storage = createStorageAdapter({
        statePath: path.join(tmpDir, 'state.json'),
        recommendationsPath: path.join(tmpDir, 'recommendations.json'),
        sessionsDir: path.join(tmpDir, 'sessions'),
      });
      const { client, broadcasts } = createMockSupabaseBroadcast();
      const manager = createRoomManager({
        storage,
        supabaseClient: client,
        isSecureRequest: (req) => Boolean(req?.socket?.encrypted),
        nowFn: () => nowMs,
      });

      const created = await manager.createRoom(
        { hostName: 'Maya', filters: { pool: 'movie', types: ['movie'] } },
        { socket: { encrypted: true }, headers: {} },
      );
      const hostReq = {
        socket: { encrypted: true },
        headers: { cookie: cookieHeaderFromSetCookie(created.hostCookieHeader) },
      };

      const fetched = await manager.getRoom(created.room.code, hostReq);
      assert.equal(fetched.isHost, true);
      assert.equal(fetched.hostName, 'Maya');

      nowMs += 10_000;
      const closed = await manager.closeRoom({ rawCode: created.room.code, req: hostReq });
      assert.equal(closed.closed, true);
      assert.match(
        closed.clearedCookieHeader,
        /^cr_room_host=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0; Secure$/,
      );

      assert.equal(broadcasts.length, 1);
      assert.equal(broadcasts[0].topic, created.room.topic);
      assert.equal(broadcasts[0].topic.startsWith('realtime:'), false);
      assert.equal(broadcasts[0].event, 'room_closed');
      assert.equal(broadcasts[0].payload.code, created.room.code);

      assert.equal(await manager.getRoom(created.room.code, hostReq), null);
      await assert.rejects(
        () => manager.closeRoom({ rawCode: created.room.code, req: hostReq }),
        (err) => err && err.statusCode === 404,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('recovers from transient loadOrCreateAuthSecret 503 and integrates with real createSupabaseClient + supabase storage', async () => {
    let failSecret = true;
    const { storage: mockStore } = createMockStorage(CLUSTER_SECRET, {
      async loadOrCreateAuthSecret() {
        if (failSecret) {
          const err = new Error('temporary secret outage');
          err.statusCode = 503;
          throw err;
        }
        return CLUSTER_SECRET;
      },
    });
    const recoveringManager = createRoomManager({ storage: mockStore });
    await assert.rejects(
      () => recoveringManager.createRoom({ hostName: 'Host' }),
      (err) => err && err.statusCode === 503,
    );
    failSecret = false;
    const recovered = await recoveringManager.createRoom({ hostName: 'Host' });
    const multiCookieHeader = `cr_sb_auth=sealed; ${cookieHeaderFromSetCookie(recovered.hostCookieHeader)}; cr_session=other`;
    assert.equal((await recoveringManager.getRoom(recovered.room.code, { headers: { cookie: multiCookieHeader } })).isHost, true);

    // End-to-end with createSupabaseClient + createStorageAdapter over mock PostgREST & Broadcast fetch
    const watchRooms = new Map();
    const appKv = new Map([['cinema-roulette:auth-secret', { key: 'cinema-roulette:auth-secret', value: CLUSTER_SECRET, version: 1 }]]);
    const broadcastCalls = [];

    const fetchImpl = async (rawUrl, init = {}) => {
      const url = new URL(String(rawUrl));
      const method = (init.method || 'GET').toUpperCase();
      const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : null;

      if (url.pathname === '/realtime/v1/api/broadcast' && method === 'POST') {
        broadcastCalls.push({ headers: init.headers, body });
        return { ok: true, status: 202, text: async () => '' };
      }
      if (url.pathname === '/rest/v1/app_kv' && method === 'GET') {
        const keyFilter = url.searchParams.get('key') || '';
        const key = keyFilter.replace(/^eq\./, '');
        const row = appKv.get(key);
        return { ok: true, status: 200, text: async () => JSON.stringify(row ? [row] : []) };
      }
      if (url.pathname === '/rest/v1/watch_rooms') {
        if (method === 'GET') {
          const code = (url.searchParams.get('code') || '').replace(/^eq\./, '');
          const row = watchRooms.get(code);
          return { ok: true, status: 200, text: async () => JSON.stringify(row ? [row] : []) };
        }
        if (method === 'POST') {
          const code = body.code;
          if (watchRooms.has(code)) {
            return { ok: true, status: 201, text: async () => JSON.stringify([]) };
          }
          const stored = { ...body, version: 1 };
          watchRooms.set(code, stored);
          return { ok: true, status: 201, text: async () => JSON.stringify([stored]) };
        }
        if (method === 'PATCH') {
          const code = (url.searchParams.get('code') || '').replace(/^eq\./, '');
          const version = Number((url.searchParams.get('version') || '').replace(/^eq\./, ''));
          const existing = watchRooms.get(code);
          if (!existing || existing.version !== version) {
            return { ok: true, status: 200, text: async () => JSON.stringify([]) };
          }
          const updated = { ...existing, ...body };
          watchRooms.set(code, updated);
          return { ok: true, status: 200, text: async () => JSON.stringify([updated]) };
        }
      }
      return { ok: false, status: 404, text: async () => JSON.stringify({ message: 'not found' }) };
    };

    const sbClient = createSupabaseClient({
      url: 'https://proj.supabase.co',
      secretKey: 'sb_secret_live_rooms_key',
      fetchImpl,
    });
    const sbStorage = createStorageAdapter({ supabaseClient: sbClient });
    const sbRooms = createRoomManager({
      storage: sbStorage,
      supabaseClient: sbClient,
      nowFn: () => 1_700_000_000_000,
    });

    const created = await sbRooms.createRoom({ hostName: 'Alex' });
    const hostReq = { headers: { cookie: cookieHeaderFromSetCookie(created.hostCookieHeader) } };
    const spin = await sbRooms.spinRoom({
      rawCode: created.room.code,
      req: hostReq,
      pickTitleFn: () => ({ id: '042', title: 'Cure', year: '1997', type: 'movie' }),
    });
    assert.equal(spin.spin.id, '042');
    assert.equal(broadcastCalls.length, 1);
    assert.equal(broadcastCalls[0].headers.apikey, 'sb_secret_live_rooms_key');
    assert.equal(broadcastCalls[0].headers.Authorization, undefined);
    assert.equal(broadcastCalls[0].body.messages[0].topic, created.room.topic);
    assert.equal(broadcastCalls[0].body.messages[0].topic.startsWith('realtime:'), false);
    assert.equal(broadcastCalls[0].body.messages[0].event, 'spin_started');
  });
});
