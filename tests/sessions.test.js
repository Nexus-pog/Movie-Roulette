import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TWENTY_FOUR_HOURS_MS,
  addSelection,
  archiveNow,
  rateArchivedItem,
} from '../src/state.js';
import {
  createSessionManager,
  sanitizeSessionForClient,
  sessionFilePath,
  validateSessionId,
  validatePassword,
} from '../src/sessions.js';

function makeTempSessionsDir(prefix = 'stw-sessions-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractCookiePair(setCookieHeader) {
  return setCookieHeader.split(';')[0];
}

describe('private session store, scrypt auth & signed cookies', () => {
  it('validates and normalizes session IDs and passwords cleanly', () => {
    for (const badId of ['../etc', 'has spaces', 'ab', 'a'.repeat(33), '-leading', '_leading', 'user.name', '', 123, null]) {
      const res = validateSessionId(badId);
      assert.equal(res.ok, false, `Expected invalid ID: ${String(badId)}`);
    }

    const normalized = validateSessionId('  Noir_Club-01  ');
    assert.deepEqual(normalized, { ok: true, id: 'noir_club-01' });

    for (const badPw of ['short77', '        ', '\t\n  \r  ', 'x'.repeat(129), '', 12345678, null]) {
      const res = validatePassword(badPw);
      assert.equal(res.ok, false, `Expected invalid password: ${String(badPw)}`);
    }

    // Preserves outer/inner characters on valid non-whitespace passwords
    const pwRes = validatePassword('  pass word!  ');
    assert.deepEqual(pwRes, { ok: true, password: '  pass word!  ' });
  });

  it('registers a private session with hashed filename, scrypt hash, and sanitized payload', async () => {
    const sessionsDir = makeTempSessionsDir();
    const manager = createSessionManager({ sessionsDir });
    const now = 1_700_000_000_000;

    const { session, cookieHeader } = await manager.registerSession('Noir-Club-01', 'velvet-cinema-9', now, false);

    assert.equal(session.id, 'noir-club-01');
    assert.equal(session.createdAt, now);
    assert.deepEqual(session.activeQueue, []);
    assert.deepEqual(session.archived, []);
    assert.equal('passwordHash' in session, false);
    assert.equal('passwordSalt' in session, false);
    assert.equal('tokenVersion' in session, false);
    assert.equal('version' in session, false);

    assert.match(cookieHeader, /^cr_session=[^;]+\.[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=604800$/);

    const secureRes = await manager.registerSession('noir-club-02', 'velvet-cinema-9', now, true);
    assert.match(secureRes.cookieHeader, /; Secure$/);

    // Ensure raw session ID never appears in directory filenames
    const entries = fs.readdirSync(sessionsDir);
    assert.equal(entries.some((name) => name.includes('noir-club-01')), false);

    const expectedHashPrefix = crypto.createHash('sha256').update('noir-club-01').digest('hex').slice(0, 32);
    const expectedPath = sessionFilePath(sessionsDir, 'noir-club-01');
    assert.equal(path.basename(expectedPath), `${expectedHashPrefix}.json`);
    assert.equal(fs.existsSync(expectedPath), true);

    const diskRecord = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
    assert.equal(diskRecord.version, 1);
    assert.equal(diskRecord.id, 'noir-club-01');
    assert.equal(diskRecord.tokenVersion, 1);
    assert.equal(typeof diskRecord.passwordSalt, 'string');
    assert.equal(diskRecord.passwordSalt.length, 32);
    assert.equal(typeof diskRecord.passwordHash, 'string');
    assert.equal(diskRecord.passwordHash.length, 128);
    assert.notEqual(diskRecord.passwordHash, 'velvet-cinema-9');

    const sanitized = sanitizeSessionForClient(diskRecord);
    assert.deepEqual(sanitized, {
      id: 'noir-club-01',
      createdAt: now,
      activeQueue: [],
      archived: [],
    });
  });

  it('rejects duplicate session registration with 409 and invalid inputs with 400', async () => {
    const sessionsDir = makeTempSessionsDir();
    const manager = createSessionManager({ sessionsDir });

    await assert.rejects(
      () => manager.registerSession('../bad', 'valid-password'),
      (err) => err instanceof Error && err.statusCode === 400,
    );
    await assert.rejects(
      () => manager.registerSession('valid-id', 'short'),
      (err) => err instanceof Error && err.statusCode === 400,
    );

    await manager.registerSession('midnight-reel', 'correct-horse-battery');

    await assert.rejects(
      () => manager.registerSession('MIDNIGHT-REEL', 'another-password'),
      (err) => err instanceof Error && err.statusCode === 409 && err.message === 'Session ID is unavailable.',
    );
  });

  it('enforces anti-enumeration 401 parity and sliding-window login rate limits', async () => {
    const sessionsDir = makeTempSessionsDir();
    const manager = createSessionManager({
      sessionsDir,
      loginRateLimit: { maxAttempts: 3, windowMs: 60_000 },
    });
    const now = 1_700_000_000_000;

    await manager.registerSession('cinema-buff', 'right-password-123', now);

    let missingErr;
    await assert.rejects(
      () => manager.loginSession('nonexistent-id', 'right-password-123', '10.0.0.1', now + 100),
      (err) => {
        missingErr = err;
        return err instanceof Error && err.statusCode === 401;
      },
    );

    let wrongPwErr;
    await assert.rejects(
      () => manager.loginSession('cinema-buff', 'wrong-password-123', '10.0.0.2', now + 200),
      (err) => {
        wrongPwErr = err;
        return err instanceof Error && err.statusCode === 401;
      },
    );

    assert.equal(missingErr.message, 'Invalid session ID or password.');
    assert.equal(wrongPwErr.message, missingErr.message);
    assert.equal(wrongPwErr.statusCode, missingErr.statusCode);

    // Exhaust rate limit for client 10.0.0.3 (maxAttempts = 3)
    for (let i = 0; i < 3; i += 1) {
      await assert.rejects(
        () => manager.loginSession('cinema-buff', 'wrong-password-123', '10.0.0.3', now + 1000 + i),
        (err) => err.statusCode === 401,
      );
    }

    await assert.rejects(
      () => manager.loginSession('cinema-buff', 'right-password-123', '10.0.0.3', now + 2000),
      (err) => err instanceof Error && err.statusCode === 429,
    );

    // Separate client key is unaffected, and after windowMs elapses 10.0.0.3 recovers
    const okOther = await manager.loginSession('cinema-buff', 'right-password-123', '10.0.0.4', now + 2000, true);
    assert.equal(okOther.session.id, 'cinema-buff');
    assert.match(okOther.cookieHeader, /; Secure$/);

    const okRecovered = await manager.loginSession('cinema-buff', 'right-password-123', '10.0.0.3', now + 62_000);
    assert.equal(okRecovered.session.id, 'cinema-buff');
  });

  it('authenticates cookies across restarts and rejects tampered, expired, or stale-version cookies', async () => {
    const sessionsDir = makeTempSessionsDir();
    const manager1 = createSessionManager({ sessionsDir });
    const now = 1_700_000_000_000;

    const { cookieHeader } = await manager1.registerSession('late-show', 'projection-booth-9', now);
    const cookiePair = extractCookiePair(cookieHeader);

    // Fresh manager instance reloads persisted .auth-secret from disk
    const manager2 = createSessionManager({ sessionsDir });
    const authed = await manager2.authenticateRequest({ headers: { cookie: `foo=bar; ${cookiePair}` } }, now + 5000);
    assert.equal(authed?.id, 'late-show');
    assert.equal('passwordHash' in authed, false);

    // Tampered signature (leading char and trailing non-canonical padding bits)
    const [payloadB64, sigB64] = cookiePair.replace(/^cr_session=/, '').split('.');
    const tamperedSig = `${sigB64[0] === 'A' ? 'B' : 'A'}${sigB64.slice(1)}`;
    assert.equal(
      await manager2.authenticateRequest({ headers: { cookie: `cr_session=${payloadB64}.${tamperedSig}` } }, now + 5000),
      null,
    );
    const b64urlAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const lastIdx = b64urlAlphabet.indexOf(sigB64.at(-1));
    assert.ok(lastIdx >= 0);
    // Flip bit 0 (an unused trailing padding bit of a 256-bit digest) deterministically
    const trailingTamperedSig = `${sigB64.slice(0, -1)}${b64urlAlphabet[lastIdx ^ 1]}`;
    assert.equal(
      Buffer.from(trailingTamperedSig, 'base64url').equals(Buffer.from(sigB64, 'base64url')),
      true,
    );
    assert.equal(
      await manager2.authenticateRequest(
        { headers: { cookie: `cr_session=${payloadB64}.${trailingTamperedSig}` } },
        now + 5000,
      ),
      null,
    );

    // Expired cookie (7 days + 1ms)
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    assert.equal(
      await manager2.authenticateRequest({ headers: { cookie: cookiePair } }, now + sevenDaysMs + 1),
      null,
    );

    // Missing cookie
    assert.equal(await manager2.authenticateRequest({ headers: {} }, now + 5000), null);

    // Stale tokenVersion on disk
    const diskPath = sessionFilePath(sessionsDir, 'late-show');
    const diskRecord = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    diskRecord.tokenVersion = 2;
    fs.writeFileSync(diskPath, JSON.stringify(diskRecord, null, 2), 'utf8');

    assert.equal(
      await manager2.authenticateRequest({ headers: { cookie: cookiePair } }, now + 5000),
      null,
    );

    assert.equal(
      manager2.buildLogoutCookieHeader(false),
      'cr_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    );
    assert.equal(
      manager2.buildLogoutCookieHeader(true),
      'cr_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure',
    );
  });

  it('serializes concurrent mutateSessionState updates and reconciles 24h queue', async () => {
    const sessionsDir = makeTempSessionsDir();
    const manager = createSessionManager({ sessionsDir });
    const now = 1_700_000_000_000;

    await manager.registerSession('shared-club', 'projector-1999', now);

    // 5 parallel additions to the same session must all survive
    const ids = ['001', '002', '003', '004', '005'];
    await Promise.all(
      ids.map((id, idx) =>
        manager.mutateSessionState(
          'shared-club',
          async (state) => {
            await new Promise((resolve) => setTimeout(resolve, (5 - idx) * 5));
            return addSelection(state, id, now + idx);
          },
          now + idx,
        ),
      ),
    );

    const afterAdds = await manager.mutateSessionState(
      'shared-club',
      (state) => rateArchivedItem(archiveNow(state, '001', now + 100), '001', { rating: 5, note: 'Essential' }, now + 200),
      now + 200,
    );

    assert.equal(afterAdds.activeQueue.length, 4);
    assert.deepEqual(afterAdds.activeQueue.map((item) => item.id).sort(), ['002', '003', '004', '005']);
    assert.equal(afterAdds.archived.length, 1);
    assert.equal(afterAdds.archived[0].id, '001');
    assert.equal(afterAdds.archived[0].rating, 5);
    assert.equal(afterAdds.archived[0].ratingNote, 'Essential');

    // Reconcile expired items after 24h via mutateSessionState
    const afterExpiry = await manager.mutateSessionState(
      'shared-club',
      (state) => state,
      now + TWENTY_FOUR_HOURS_MS + 1000,
    );
    assert.equal(afterExpiry.activeQueue.length, 0);
    assert.equal(afterExpiry.archived.length, 5);
  });

  it('supports explicit authSecret, authenticateRequest 24h reconciliation, and mutex recovery after errors', async () => {
    const sessionsDir = makeTempSessionsDir('stw-explicit-secret-');
    const manager = createSessionManager({
      sessionsDir,
      authSecret: 'explicit-test-secret-key-0123456789',
    });
    const now = 1_700_000_000_000;

    const { cookieHeader } = await manager.registerSession('reconcile-club', 'reel-secret-88', now);
    assert.equal(fs.existsSync(path.join(sessionsDir, '.auth-secret')), false);

    await manager.mutateSessionState('reconcile-club', (state) => addSelection(state, '007', now), now);

    // Mutator error must propagate without poisoning subsequent mutex calls
    await assert.rejects(
      () =>
        manager.mutateSessionState(
          'reconcile-club',
          (state) => rateArchivedItem(state, '007', { rating: 4, note: 'Not archived yet' }, now + 10),
          now + 10,
        ),
      (err) => err instanceof Error && err.statusCode === 400,
    );

    await manager.mutateSessionState('reconcile-club', (state) => addSelection(state, '008', now + 500), now + 500);

    // authenticateRequest reconciles expired 007 while keeping 008 active
    const cookiePair = extractCookiePair(cookieHeader);
    const authedAfterExpiry = await manager.authenticateRequest(
      { headers: { cookie: cookiePair } },
      now + TWENTY_FOUR_HOURS_MS + 100,
    );
    assert.equal(authedAfterExpiry?.activeQueue.length, 1);
    assert.equal(authedAfterExpiry?.activeQueue[0].id, '008');
    assert.equal(authedAfterExpiry?.archived.length, 1);
    assert.equal(authedAfterExpiry?.archived[0].id, '007');
    assert.equal(authedAfterExpiry?.archived[0].archivedReason, 'expired_24h');
  });

  it('prevents cross-session rate-limit reset bypass, throttles registrations, and revokes tokens', async () => {
    const sessionsDir = makeTempSessionsDir();
    const manager = createSessionManager({
      sessionsDir,
      loginRateLimit: { maxAttempts: 2, maxRegistrations: 3, windowMs: 60_000 },
    });
    const now = 1_700_000_000_000;

    await manager.registerSession('victim-acct', 'victim-secret-11', now, false, '10.0.0.1');
    const { cookieHeader } = await manager.registerSession('attacker-acct', 'attacker-secret-22', now, false, '10.0.0.1');
    const attackerCookie = extractCookiePair(cookieHeader);

    // 1st failed attempt against victim
    await assert.rejects(
      () => manager.loginSession('victim-acct', 'wrong-1', '10.0.0.1', now + 10),
      (err) => err.statusCode === 401,
    );

    // Attacker logs into their own account successfully; MUST NOT reset victim's pair bucket
    await manager.loginSession('attacker-acct', 'attacker-secret-22', '10.0.0.1', now + 20);

    // 2nd failed attempt against victim -> 3rd attempt hits 429
    await assert.rejects(
      () => manager.loginSession('victim-acct', 'wrong-2', '10.0.0.1', now + 30),
      (err) => err.statusCode === 401,
    );
    await assert.rejects(
      () => manager.loginSession('victim-acct', 'victim-secret-11', '10.0.0.1', now + 40),
      (err) => err.statusCode === 429,
    );

    // Revoking tokens invalidates previously issued cookie immediately
    assert.equal((await manager.authenticateRequest({ headers: { cookie: attackerCookie } }, now + 50))?.id, 'attacker-acct');
    await manager.revokeSessionTokens('attacker-acct');
    assert.equal(await manager.authenticateRequest({ headers: { cookie: attackerCookie } }, now + 60), null);

    // Registration rate limit (3rd registration from same IP succeeds, 4th hits 429)
    await manager.registerSession('third-acct', 'third-secret-33', now + 70, false, '10.0.0.1');
    await assert.rejects(
      () => manager.registerSession('fourth-acct', 'fourth-secret-44', now + 80, false, '10.0.0.1'),
      (err) => err.statusCode === 429,
    );
  });

  it('persists session login/registration rate limits via shared storage.consumeRateLimit across manager instances', async () => {
    const sharedBuckets = new Map();
    const sessions = new Map();
    const sharedStorage = {
      async loadOrCreateAuthSecret() {
        return 'shared-session-secret-0123456789abcdef0123456789abcdef';
      },
      async loadSessionRecord(id) {
        return sessions.get(id) || null;
      },
      async createSessionRecordIfAbsent(id, rec) {
        if (sessions.has(id)) return false;
        sessions.set(id, rec);
        return true;
      },
      async updateSessionRecord(id, fn) {
        const cur = sessions.get(id) || null;
        const out = await fn(cur);
        if (out?.changed) sessions.set(id, out.next);
        return out?.value ?? cur;
      },
      async consumeRateLimit({ bucketKey, maxAttempts, consume = true, reset = false }) {
        if (reset) {
          sharedBuckets.delete(bucketKey);
          return { allowed: true, count: 0, remaining: maxAttempts, retryAfterMs: 0 };
        }
        const cur = sharedBuckets.get(bucketKey) || 0;
        if (cur >= maxAttempts) {
          return { allowed: false, count: cur, remaining: 0, retryAfterMs: 60_000 };
        }
        const next = consume ? cur + 1 : cur;
        sharedBuckets.set(bucketKey, next);
        return { allowed: true, count: next, remaining: maxAttempts - next, retryAfterMs: 0 };
      },
    };

    const instanceA = createSessionManager({
      storage: sharedStorage,
      loginRateLimit: { maxAttempts: 2, maxRegistrations: 2, windowMs: 60_000 },
    });
    const instanceB = createSessionManager({
      storage: sharedStorage,
      loginRateLimit: { maxAttempts: 2, maxRegistrations: 2, windowMs: 60_000 },
    });

    await instanceA.registerSession('club-shared-1', 'valid-pass-1', 1000, false, '203.0.113.9');
    await instanceB.registerSession('club-shared-2', 'valid-pass-2', 1010, false, '203.0.113.9');

    // 3rd registration from same IP on Instance A hits shared 429 limit
    await assert.rejects(
      () => instanceA.registerSession('club-shared-3', 'valid-pass-3', 1020, false, '203.0.113.9'),
      (err) => err.statusCode === 429,
    );

    // Failed logins on Instance A accumulate against Instance B
    await assert.rejects(
      () => instanceA.loginSession('club-shared-1', 'bad-pass-1', '203.0.113.9', 1030),
      (err) => err.statusCode === 401,
    );
    await assert.rejects(
      () => instanceB.loginSession('club-shared-1', 'bad-pass-2', '203.0.113.9', 1040),
      (err) => err.statusCode === 401,
    );
    await assert.rejects(
      () => instanceA.loginSession('club-shared-1', 'valid-pass-1', '203.0.113.9', 1050),
      (err) => err.statusCode === 429,
    );
  });
});
