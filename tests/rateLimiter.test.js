import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createMemoryRateLimiter,
  createDistributedRateLimiter,
} from '../src/rateLimiter.js';
import { createStorageAdapter } from '../src/storage.js';

describe('distributed and in-memory rate limiters', () => {
  it('enforces sliding-window caps, non-consuming peeks, resets, and bounded LRU key eviction in createMemoryRateLimiter', () => {
    const limiter = createMemoryRateLimiter({ maxKeys: 3 });
    const t0 = 1_700_000_000_000;

    // Peek does not consume quota
    const peek0 = limiter.consume({ bucketKey: 'ip:1.1.1.1', maxAttempts: 2, windowMs: 10_000, consume: false, nowMs: t0 });
    assert.deepEqual(peek0, { allowed: true, count: 0, remaining: 2, retryAfterMs: 0 });

    const r1 = limiter.consume({ bucketKey: 'ip:1.1.1.1', maxAttempts: 2, windowMs: 10_000, consume: true, nowMs: t0 });
    assert.deepEqual(r1, { allowed: true, count: 1, remaining: 1, retryAfterMs: 0 });

    const r2 = limiter.consume({ bucketKey: 'ip:1.1.1.1', maxAttempts: 2, windowMs: 10_000, consume: true, nowMs: t0 + 1000 });
    assert.deepEqual(r2, { allowed: true, count: 2, remaining: 0, retryAfterMs: 0 });

    const r3 = limiter.consume({ bucketKey: 'ip:1.1.1.1', maxAttempts: 2, windowMs: 10_000, consume: true, nowMs: t0 + 2000 });
    assert.equal(r3.allowed, false);
    assert.equal(r3.count, 2);
    assert.equal(r3.remaining, 0);
    assert.equal(r3.retryAfterMs, 8000);

    // Peek while blocked still shows blocked
    const peekBlocked = limiter.consume({ bucketKey: 'ip:1.1.1.1', maxAttempts: 2, windowMs: 10_000, consume: false, nowMs: t0 + 3000 });
    assert.equal(peekBlocked.allowed, false);
    assert.equal(peekBlocked.retryAfterMs, 7000);

    // Window expiry allows new requests
    const rAfter = limiter.consume({ bucketKey: 'ip:1.1.1.1', maxAttempts: 2, windowMs: 10_000, consume: true, nowMs: t0 + 10_001 });
    assert.equal(rAfter.allowed, true);
    assert.equal(rAfter.count, 2); // second old hit (t0+1000) still in window, t0 expired

    // Reset clears bucket immediately
    const resetRes = limiter.consume({ bucketKey: 'ip:1.1.1.1', maxAttempts: 2, windowMs: 10_000, reset: true, nowMs: t0 + 10_002 });
    assert.deepEqual(resetRes, { allowed: true, count: 0, remaining: 2, retryAfterMs: 0 });

    // LRU bounded capacity (maxKeys = 3)
    limiter.consume({ bucketKey: 'k1', maxAttempts: 2, windowMs: 10_000, nowMs: t0 });
    limiter.consume({ bucketKey: 'k2', maxAttempts: 2, windowMs: 10_000, nowMs: t0 });
    limiter.consume({ bucketKey: 'k3', maxAttempts: 2, windowMs: 10_000, nowMs: t0 });
    limiter.consume({ bucketKey: 'k4', maxAttempts: 2, windowMs: 10_000, nowMs: t0 });
    // 'ip:1.1.1.1' was reset/deleted, k1 was oldest among k1/k2/k3 so k1 gets evicted
    const k1Reloaded = limiter.consume({ bucketKey: 'k1', maxAttempts: 2, windowMs: 10_000, consume: false, nowMs: t0 + 10 });
    assert.equal(k1Reloaded.count, 0);
  });

  it('delegates check/consume/reset cleanly through createDistributedRateLimiter with fs and upstash backends', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-rl-fs-'));
    try {
      const fsStorage = createStorageAdapter({
        statePath: path.join(tmpDir, 'state.json'),
        recommendationsPath: path.join(tmpDir, 'recommendations.json'),
        sessionsDir: path.join(tmpDir, 'sessions'),
      });
      const limiter = createDistributedRateLimiter({ storage: fsStorage });

      const c1 = await limiter.consume({ bucketKey: 'catalog:10.0.0.1', maxAttempts: 2, windowMs: 60_000 });
      assert.equal(c1.allowed, true);
      assert.equal(c1.remaining, 1);

      const c2 = await limiter.consume({ bucketKey: 'catalog:10.0.0.1', maxAttempts: 2, windowMs: 60_000 });
      assert.equal(c2.allowed, true);
      assert.equal(c2.remaining, 0);

      const chk = await limiter.check({ bucketKey: 'catalog:10.0.0.1', maxAttempts: 2, windowMs: 60_000 });
      assert.equal(chk.allowed, false);
      assert.ok(chk.retryAfterMs >= 1000);

      await limiter.reset({ bucketKey: 'catalog:10.0.0.1' });
      const chkAfter = await limiter.check({ bucketKey: 'catalog:10.0.0.1', maxAttempts: 2, windowMs: 60_000 });
      assert.equal(chkAfter.allowed, true);
      assert.equal(chkAfter.count, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Upstash backend atomic Lua rate limit parity
    const counters = new Map();
    const upstashStorage = createStorageAdapter({
      upstashUrl: 'https://demo.upstash.io',
      upstashToken: 'tok-rl',
      keyPrefix: 'test-rl:',
      fetchImpl: async (_url, init) => {
        const args = JSON.parse(init.body);
        const cmd = String(args[0] || '').toUpperCase();
        assert.equal(cmd, 'EVAL');
        const key = String(args[3]);
        const maxAttempts = Number(args[4]);
        const windowMs = Number(args[5]);
        const consume = Number(args[6]) === 1;
        const reset = Number(args[7]) === 1;
        const now = Date.now();
        let entry = counters.get(key);
        if (!entry || entry.expiresAt <= now) {
          entry = { count: 0, expiresAt: now + windowMs };
        }
        if (reset) {
          counters.delete(key);
          return {
            ok: true,
            status: 200,
            json: async () => ({ result: [1, 0, maxAttempts, 0] }),
          };
        }
        if (entry.count >= maxAttempts) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ result: [0, entry.count, 0, Math.max(1000, entry.expiresAt - now)] }),
          };
        }
        if (consume) {
          entry.count += 1;
          counters.set(key, entry);
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: [1, entry.count, Math.max(0, maxAttempts - entry.count), 0] }),
        };
      },
    });
    const upLimiter = createDistributedRateLimiter({ storage: upstashStorage });
    const u1 = await upLimiter.consume({ bucketKey: 'mood:u1', maxAttempts: 1, windowMs: 30_000 });
    assert.equal(u1.allowed, true);
    const u2 = await upLimiter.consume({ bucketKey: 'mood:u1', maxAttempts: 1, windowMs: 30_000 });
    assert.equal(u2.allowed, false);
    await upLimiter.reset({ bucketKey: 'mood:u1' });
    const u3 = await upLimiter.check({ bucketKey: 'mood:u1', maxAttempts: 1, windowMs: 30_000 });
    assert.equal(u3.allowed, true);
  });
});
