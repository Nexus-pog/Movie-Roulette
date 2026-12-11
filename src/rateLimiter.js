const DEFAULT_MAX_KEYS = 5000;

function normalizePositiveInt(value, fallback, minValue = 1) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < minValue) return fallback;
  return Math.floor(num);
}

/**
 * Create a bounded sliding-window in-memory rate limiter for single-instance/fs fallback mode.
 * @param {{ maxKeys?: number }} [options]
 */
export function createMemoryRateLimiter({ maxKeys = DEFAULT_MAX_KEYS } = {}) {
  const cap = normalizePositiveInt(maxKeys, DEFAULT_MAX_KEYS, 1);
  const buckets = new Map();

  function pruneBucket(key, cutoffMs) {
    const existing = buckets.get(key);
    if (!existing) return [];
    const recent = existing.filter((ts) => ts > cutoffMs);
    if (recent.length > 0) {
      buckets.delete(key);
      buckets.set(key, recent);
    } else {
      buckets.delete(key);
    }
    return recent;
  }

  function evictIfNeeded() {
    while (buckets.size >= cap) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  function consume({
    bucketKey,
    maxAttempts = 10,
    windowMs = 60_000,
    consume: shouldConsume = true,
    reset = false,
    nowMs = Date.now(),
  } = {}) {
    const key = typeof bucketKey === 'string' && bucketKey.trim() ? bucketKey.trim() : 'default';
    const limit = normalizePositiveInt(maxAttempts, 10, 1);
    const duration = normalizePositiveInt(windowMs, 60_000, 1000);
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();

    if (reset) {
      buckets.delete(key);
      return {
        allowed: true,
        count: 0,
        remaining: limit,
        retryAfterMs: 0,
      };
    }

    const cutoffMs = now - duration;
    const recent = pruneBucket(key, cutoffMs);

    if (recent.length >= limit) {
      const retryAfterMs = Math.max(1000, duration - (now - recent[0]));
      return {
        allowed: false,
        count: recent.length,
        remaining: 0,
        retryAfterMs,
      };
    }

    if (shouldConsume) {
      recent.push(now);
      if (buckets.has(key)) {
        buckets.delete(key);
      } else {
        evictIfNeeded();
      }
      buckets.set(key, recent);
    }

    return {
      allowed: true,
      count: recent.length,
      remaining: Math.max(0, limit - recent.length),
      retryAfterMs: 0,
    };
  }

  return { consume };
}

/**
 * Create a distributed rate limiter facade backed by the active storage adapter.
 * @param {{ storage?: object | null, fallbackLimiter?: { consume: Function } }} [options]
 */
export function createDistributedRateLimiter({ storage = null, fallbackLimiter = null } = {}) {
  const localFallback = fallbackLimiter || createMemoryRateLimiter();

  async function run({
    bucketKey,
    maxAttempts = 10,
    windowMs = 60_000,
    consume: shouldConsume = true,
    reset = false,
    nowMs = Date.now(),
  } = {}) {
    if (storage && typeof storage.consumeRateLimit === 'function') {
      return storage.consumeRateLimit({
        bucketKey,
        maxAttempts,
        windowMs,
        consume: shouldConsume,
        reset,
        nowMs,
      });
    }
    return localFallback.consume({
      bucketKey,
      maxAttempts,
      windowMs,
      consume: shouldConsume,
      reset,
      nowMs,
    });
  }

  return {
    check(opts = {}) {
      return run({ ...opts, consume: false, reset: false });
    },
    consume(opts = {}) {
      return run({ ...opts, consume: true, reset: false });
    },
    reset(opts = {}) {
      return run({ ...opts, consume: false, reset: true });
    },
  };
}
