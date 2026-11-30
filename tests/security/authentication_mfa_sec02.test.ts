import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { MfaService } from '../../src/server/auth/mfa';
import { RateLimiter } from '../../src/server/auth/rate-limiter';
import { AuthDAL } from '../../src/server/dal/auth';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { CredentialService } from '../../src/server/auth/credentials';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import { POST as loginRoute } from '../../src/app/api/auth/login/route';
import { loginAction, logoutAction } from '../../src/app/actions/auth';

const TEST_MFA_KEY_PRIMARY = 'f4b2e8d0a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a4c6e8b0';
const TEST_SESSION_SECRET_LEGACY = 'e9a2f7c4b1d6e8a0c3b5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1d3e5f7a9';

describe('SEC-02: Authentication and MFA Hardening Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.MFA_ENCRYPTION_KEY = TEST_MFA_KEY_PRIMARY;
    process.env.SESSION_SECRET = TEST_SESSION_SECRET_LEGACY;
    process.env.MFA_IP_MAX_ATTEMPTS = '5';
    process.env.MFA_WINDOW_SECONDS = '900';
    process.env.TRUSTED_PROXY_TYPE = 'reverse_proxy';
    process.env.TRUSTED_PROXY_SECRET = 'mfa-proxy-test';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  // ============================================================================
  // SEC-02B: MFA Encryption Key Precedence & Safe Failure Tests
  // ============================================================================
  describe('SEC-02B: Insecure MFA Key Fallback Elimination & Legacy Compatibility', () => {
    it('fails safely when both MFA_ENCRYPTION_KEY and SESSION_SECRET are absent', () => {
      delete process.env.MFA_ENCRYPTION_KEY;
      delete process.env.SESSION_SECRET;

      expect(() => MfaService.encryptSecret('MY_TOTP_SECRET')).toThrow(
        /MFA key configuration missing/i
      );

      expect(() => MfaService.decryptSecret('deadbeef:1234:5678')).toThrow(
        /MFA key configuration missing/i
      );
    });

    it('fails safely when configuration contains only empty or whitespace strings', () => {
      process.env.MFA_ENCRYPTION_KEY = '   ';
      process.env.SESSION_SECRET = '';

      expect(() => MfaService.encryptSecret('MY_TOTP_SECRET')).toThrow(
        /MFA key configuration missing/i
      );
    });

    it('successfully encrypts and decrypts with valid MFA_ENCRYPTION_KEY', () => {
      process.env.MFA_ENCRYPTION_KEY = TEST_MFA_KEY_PRIMARY;
      delete process.env.SESSION_SECRET;

      const plain = 'JBSWY3DPEHPK3PXP';
      const encrypted = MfaService.encryptSecret(plain);
      expect(encrypted).not.toContain(plain);
      expect(encrypted.split(':').length).toBe(3);

      const decrypted = MfaService.decryptSecret(encrypted);
      expect(decrypted).toBe(plain);
    });

    it('supports configured legacy SESSION_SECRET when MFA_ENCRYPTION_KEY is absent', () => {
      delete process.env.MFA_ENCRYPTION_KEY;
      process.env.SESSION_SECRET = TEST_SESSION_SECRET_LEGACY;

      const plain = 'LEGACY_TOTP_SECRET_2026';
      const encrypted = MfaService.encryptSecret(plain);
      const decrypted = MfaService.decryptSecret(encrypted);
      expect(decrypted).toBe(plain);
    });

    it('preserves backward compatibility: decrypts legacy ciphertext encrypted under SESSION_SECRET even when MFA_ENCRYPTION_KEY is now active', () => {
      // 1. Encrypt secret under legacy SESSION_SECRET
      delete process.env.MFA_ENCRYPTION_KEY;
      process.env.SESSION_SECRET = TEST_SESSION_SECRET_LEGACY;
      const plain = 'LEGACY_PREVIOUSLY_ENCRYPTED_SECRET';
      const legacyEncrypted = MfaService.encryptSecret(plain);

      // 2. Deployment sets new dedicated MFA_ENCRYPTION_KEY while keeping SESSION_SECRET
      process.env.MFA_ENCRYPTION_KEY = TEST_MFA_KEY_PRIMARY;
      process.env.SESSION_SECRET = TEST_SESSION_SECRET_LEGACY;

      // 3. Decrypting the legacy ciphertext must succeed via fallback
      const decrypted = MfaService.decryptSecret(legacyEncrypted);
      expect(decrypted).toBe(plain);
    });

    it('rejects corrupted ciphertext or mismatched keys without exposing secrets or stack traces', () => {
      process.env.MFA_ENCRYPTION_KEY = TEST_MFA_KEY_PRIMARY;
      delete process.env.SESSION_SECRET;

      const plain = 'TEST_CORRUPTION_SECRET';
      const encrypted = MfaService.encryptSecret(plain);
      const parts = encrypted.split(':');
      const corruptedCipher = parts[0] + ':' + parts[1] + ':' + 'ffff' + parts[2].slice(4);

      expect(() => MfaService.decryptSecret(corruptedCipher)).toThrow(
        /Failed to decrypt MFA secret/i
      );
    });

    it('verifies TOTP code within valid window and rejects invalid/expired codes', () => {
      const secret = 'KVKFKRCPNZQUYMLX';
      const validCode = MfaService.generateTotp(secret);
      expect(validCode).toMatch(/^\d{6}$/);

      expect(MfaService.verifyTotp(secret, validCode)).toBe(true);
      expect(MfaService.verifyTotp(secret, '000000')).toBe(false);
      expect(MfaService.verifyTotp(secret, '')).toBe(false);
      expect(MfaService.verifyTotp(secret, '12345')).toBe(false);
    });
  });

  // ============================================================================
  // SEC-02A & SEC-02C: Database-Backed Login & MFA Hardening Tests
  // ============================================================================
  describe('SEC-02A & SEC-02C: Route & Action Authentication, Token Safety & MFA Brute-Force Defense', () => {
    let passwordOnlyUserId: string;
    let mfaUserId: string;
    const passwordOnlyUserEmail = 'password_only@test.com';
    const mfaUserEmail = 'mfa_user@test.com';
    const userPassword = 'TestPassword123!';
    const rawTotpSecret = 'MZXW633PN5XW6MZX';
    let encryptedMfaKey: string;

    beforeAll(async () => {
      process.env.MFA_ENCRYPTION_KEY = TEST_MFA_KEY_PRIMARY;
      process.env.SESSION_SECRET = TEST_SESSION_SECRET_LEGACY;
      encryptedMfaKey = MfaService.encryptSecret(rawTotpSecret);

      await truncateDatabase();

      const passHash = await CredentialService.hashPassword(userPassword);

      // User 1: Password only
      const u1 = await prisma.user.create({
        data: {
          username: passwordOnlyUserEmail,
          passwordHash: passHash,
          role: Role.PARTICIPANT,
          fullName: 'Password Only User',
          isActive: true,
        },
      });
      passwordOnlyUserId = u1.id;

      // User 2: Password + MFA
      const u2 = await prisma.user.create({
        data: {
          username: mfaUserEmail,
          passwordHash: passHash,
          role: Role.JUDGE,
          fullName: 'MFA User',
          isActive: true,
          encryptedMfaKey,
        },
      });
      mfaUserId = u2.id;
    });

    beforeEach(async () => {
      // Reset user counters and rate limits between tests
      await prisma.user.updateMany({
        where: { id: { in: [passwordOnlyUserId, mfaUserId] } },
        data: { failedLoginCount: 0, lockedUntilUtc: null },
      });
      await RateLimiter.resetKey('mfa:ip:127.0.0.1');
      await RateLimiter.resetKey('mfa:ip:192.168.1.100');
    });

    // --------------------------------------------------------------------------
    // Test 1: Password authentication does NOT expose session token in JSON
    // --------------------------------------------------------------------------
    it('Case 1: Successful password auth does NOT return sessionToken in JSON and sets HttpOnly cookie', async () => {
      const req = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: passwordOnlyUserEmail, password: userPassword }),
      });

      const res = await loginRoute(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.status).toBe('AUTHENTICATED');
      expect(json.userId).toBe(passwordOnlyUserId);
      expect(json.role).toBe(Role.PARTICIPANT);
      expect(json.sessionToken).toBeUndefined(); // MUST NOT leak token
      expect(json.token).toBeUndefined();

      // Verify secure session cookie is set
      const sessionCookie = res.cookies.get('session_token');
      expect(sessionCookie).toBeDefined();
      expect(sessionCookie?.httpOnly).toBe(true);
      expect(sessionCookie?.value).toBeDefined();

      // Verify the cookie value resolves successfully in SessionResolver
      const ctx = await SessionResolver.resolveSession(sessionCookie!.value);
      expect(ctx.user.id).toBe(passwordOnlyUserId);
    });

    // --------------------------------------------------------------------------
    // Test 2 & 3: MFA authentication does NOT expose session token in JSON
    // --------------------------------------------------------------------------
    it('Case 2 & 3: Successful MFA auth returns non-sensitive fields in JSON and sets HttpOnly cookie', async () => {
      const validCode = MfaService.generateTotp(rawTotpSecret);

      const req = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '127.0.0.1',
        },
        body: JSON.stringify({
          username: mfaUserEmail,
          password: userPassword,
          mfaCode: validCode,
        }),
      });

      const res = await loginRoute(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.status).toBe('AUTHENTICATED');
      expect(json.userId).toBe(mfaUserId);
      expect(json.role).toBe(Role.JUDGE);
      expect(json.sessionToken).toBeUndefined(); // MUST NOT leak token

      const sessionCookie = res.cookies.get('session_token');
      expect(sessionCookie).toBeDefined();
      expect(sessionCookie?.httpOnly).toBe(true);

      const ctx = await SessionResolver.resolveSession(sessionCookie!.value);
      expect(ctx.user.id).toBe(mfaUserId);
      expect(ctx.user.role).toBe(Role.JUDGE);
    });

    // --------------------------------------------------------------------------
    // Test 8: Repeated failed MFA attempts lock user account
    // --------------------------------------------------------------------------
    it('Case 8: 8 consecutive failed MFA attempts locks the user account', async () => {
      // Send 7 wrong attempts
      for (let i = 1; i <= 7; i++) {
        const req = new NextRequest('http://localhost:3000/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
          body: JSON.stringify({
            username: mfaUserEmail,
            password: userPassword,
            mfaCode: '000000',
          }),
        });

        const res = await loginRoute(req);
        expect(res.status).toBe(401);
        const data = await res.json();
        expect(data.status).toBe('MFA_REQUIRED');
        expect(data.sessionToken).toBeUndefined();

        const user = await prisma.user.findUnique({ where: { id: mfaUserId } });
        expect(user?.failedLoginCount).toBe(i);
        expect(user?.lockedUntilUtc).toBeNull();
      }

      // 8th wrong attempt triggers lockout
      const req5 = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
        body: JSON.stringify({
          username: mfaUserEmail,
          password: userPassword,
          mfaCode: '000000',
        }),
      });

      const res5 = await loginRoute(req5);
      expect(res5.status).toBe(423); // Locked
      const data5 = await res5.json();
      expect(data5.status).toBe('LOCKED');

      const lockedUser = await prisma.user.findUnique({ where: { id: mfaUserId } });
      expect(lockedUser?.failedLoginCount).toBe(8);
      expect(lockedUser?.lockedUntilUtc).not.toBeNull();
      expect(new Date(lockedUser!.lockedUntilUtc!).getTime()).toBeGreaterThan(Date.now());
    });

    // --------------------------------------------------------------------------
    // Test 9: Attempts through Server Action cannot bypass the shared limit
    // --------------------------------------------------------------------------
    it('Case 9: Locked user cannot authenticate through Server Action or API route even with correct code', async () => {
      // Lock the account in DB
      await prisma.user.update({
        where: { id: mfaUserId },
        data: {
          failedLoginCount: 5,
          lockedUntilUtc: new Date(Date.now() + 15 * 60 * 1000),
        },
      });

      const validCode = MfaService.generateTotp(rawTotpSecret);

      // Attempt via Server Action
      const actionRes = await loginAction(mfaUserEmail, userPassword, validCode);
      expect(actionRes.status).toBe('LOCKED');
      expect(actionRes.message).toMatch(/locked/i);

      // Attempt via API route
      const req = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: mfaUserEmail,
          password: userPassword,
          mfaCode: validCode,
        }),
      });
      const routeRes = await loginRoute(req);
      expect(routeRes.status).toBe(423);
      const routeJson = await routeRes.json();
      expect(routeJson.status).toBe('LOCKED');
    });

    // --------------------------------------------------------------------------
    // Test 10: Rate-limited or invalid MFA attempt never creates a session
    // --------------------------------------------------------------------------
    it('Case 10: Invalid or locked MFA attempts NEVER create an entry in Session table', async () => {
      const initialSessionCount = await prisma.session.count({ where: { userId: mfaUserId } });

      const req = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: mfaUserEmail,
          password: userPassword,
          mfaCode: '999999',
        }),
      });

      const res = await loginRoute(req);
      expect(res.status).toBe(401);

      const afterSessionCount = await prisma.session.count({ where: { userId: mfaUserId } });
      expect(afterSessionCount).toBe(initialSessionCount);
    });

    // --------------------------------------------------------------------------
    // Client IP Dimension Rate Limiting
    // --------------------------------------------------------------------------
    it('Case 8b: Client IP rate limiter throttles excessive failed MFA attempts from a single network', async () => {
      const testIp = '198.51.100.42';
      await RateLimiter.resetMfaIp(testIp);

      // Record 5 failures from this IP (configured MFA_IP_MAX_ATTEMPTS = 5 in test setup)
      for (let i = 0; i < 5; i++) {
        await RateLimiter.recordMfaIpFailure(testIp);
      }

      // 6th attempt should be blocked at the IP level before checking TOTP
      await expect(
        AuthDAL.verifyMfaAndEstablishSession(mfaUserId, '000000', testIp, 'Test Agent')
      ).rejects.toThrow(/Too many failed authentication attempts from this network/i);

      // Route returns 429 RATE_LIMITED
      const req = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': testIp,
          'x-origin-verify': 'mfa-proxy-test',
        },
        body: JSON.stringify({
          username: mfaUserEmail,
          password: userPassword,
          mfaCode: '000000',
        }),
      });

      const res = await loginRoute(req);
      expect(res.status).toBe(429);
      const json = await res.json();
      expect(json.status).toBe('RATE_LIMITED');
    });

    it('Case 8c: Concurrency & Atomicity: Concurrent failed MFA attempts are strictly serialized without race conditions', async () => {
      const concurrentIp = '203.0.113.99';
      await RateLimiter.resetMfaIp(concurrentIp);

      // Fire 10 parallel failed attempts simultaneously
      const parallelAttempts = Array.from({ length: 10 }).map(() =>
        RateLimiter.recordMfaIpFailure(concurrentIp)
      );
      const results = await Promise.all(parallelAttempts);

      // All 10 updates must be recorded without lost updates
      const finalStatus = await RateLimiter.checkMfaIpLimit(concurrentIp);
      expect(finalStatus.attempts).toBe(10);
      expect(finalStatus.allowed).toBe(false);
      expect(finalStatus.remaining).toBe(0);

      // Inspect DB row directly
      const rows = await prisma.$queryRaw<Array<{ attempts: number }>>`
        SELECT "attempts" FROM "_security_rate_limits" WHERE "key" = ${`mfa:ip:${concurrentIp}`}
      `;
      expect(rows[0].attempts).toBe(10);
    });

    it('Case 8d: Fixed-Window Counter Reset: Expired window resets counter to 1 on subsequent attempt', async () => {
      const windowIp = '203.0.113.150';
      await RateLimiter.resetMfaIp(windowIp);

      // Record failures
      await RateLimiter.recordMfaIpFailure(windowIp);
      await RateLimiter.recordMfaIpFailure(windowIp);

      // Manually set resetAt to 1 minute in the past to simulate window expiry
      await prisma.$executeRaw`
        UPDATE "_security_rate_limits"
        SET "resetAt" = NOW() - INTERVAL '1 minute'
        WHERE "key" = ${`mfa:ip:${windowIp}`}
      `;

      // Next failure should reset counter to 1 and establish a new fixed window
      const resetResult = await RateLimiter.recordMfaIpFailure(windowIp);
      expect(resetResult.attempts).toBe(1);
      expect(resetResult.allowed).toBe(true);
      expect(new Date(resetResult.resetAt).getTime()).toBeGreaterThan(Date.now());
    });

    it('Case 8e: Table Provisioning: _security_rate_limits table exists from canonical migrations without runtime DDL', async () => {
      const tableCheck = await prisma.$queryRaw<Array<{ tablename: string }>>`
        SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = '_security_rate_limits'
      `;
      expect(tableCheck.length).toBe(1);
      expect(tableCheck[0].tablename).toBe('_security_rate_limits');
    });

    it('Case 8f: End-to-End Concurrent MFA Admission: Burst beyond IP limit admits exactly permitted count and throttles remainder', async () => {
      const burstIp = '198.51.100.77';
      await RateLimiter.resetMfaIp(burstIp);

      // Create 10 distinct users with MFA to test pure IP-level concurrency
      const passHash = await CredentialService.hashPassword(userPassword);
      const userIds: string[] = [];

      for (let i = 0; i < 10; i++) {
        const u = await prisma.user.create({
          data: {
            username: `burst_user_${i}_${Date.now()}@test.com`,
            passwordHash: passHash,
            role: Role.PARTICIPANT,
            fullName: `Burst User ${i}`,
            isActive: true,
            encryptedMfaKey,
          },
        });
        userIds.push(u.id);
      }

      // Send 10 parallel requests concurrently from burstIp (MFA_IP_MAX_ATTEMPTS = 5 in test setup)
      const burstRequests = userIds.map(async (uId, idx) => {
        const user = await prisma.user.findUniqueOrThrow({ where: { id: uId } });
        const req = new NextRequest('http://localhost:3000/api/auth/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': burstIp,
            'x-origin-verify': 'mfa-proxy-test',
          },
          body: JSON.stringify({
            username: user.username,
            password: userPassword,
            mfaCode: '000000',
          }),
        });

        const res = await loginRoute(req);
        const data = await res.json();
        return { status: res.status, data };
      });

      const results = await Promise.all(burstRequests);

      // Separate admitted vs rate-limited results
      const rateLimitedResponses = results.filter((r) => r.status === 429);
      const admittedResponses = results.filter((r) => r.status === 401);

      // Exactly 5 attempts must be admitted; exactly 5 must be throttled with 429
      expect(admittedResponses.length).toBe(5);
      expect(rateLimitedResponses.length).toBe(5);

      // Verify that all 10 attempts were atomically accounted for in DB
      const rateLimitRow = await prisma.$queryRaw<Array<{ attempts: number }>>`
        SELECT "attempts" FROM "_security_rate_limits" WHERE "key" = ${`mfa:ip:${burstIp}`}
      `;
      expect(rateLimitRow[0].attempts).toBe(10);

      // Verify that zero sessions were created across all users
      const totalSessions = await prisma.session.count({ where: { userId: { in: userIds } } });
      expect(totalSessions).toBe(0);
    });

    it('Case 8g: Single-User Concurrent Lockout: Concurrent failed MFA attempts atomically lock account and create zero sessions', async () => {
      const lockIp = '198.51.100.88';
      await RateLimiter.resetMfaIp(lockIp);

      await prisma.user.update({
        where: { id: mfaUserId },
        data: { failedLoginCount: 0, lockedUntilUtc: null },
      });

      const initialSessionCount = await prisma.session.count({ where: { userId: mfaUserId } });

      // Fire 10 parallel failed attempts for the same user
      const parallelCalls = Array.from({ length: 10 }).map(() =>
        loginRoute(
          new NextRequest('http://localhost:3000/api/auth/login', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': lockIp,
              'x-origin-verify': 'mfa-proxy-test',
            },
            body: JSON.stringify({
              username: mfaUserEmail,
              password: userPassword,
              mfaCode: '000000',
            }),
          })
        )
      );

      const responses = await Promise.all(parallelCalls);
      const statuses = responses.map((r) => r.status);

      // Account must be locked
      const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: mfaUserId } });
      expect(updatedUser.failedLoginCount).toBeGreaterThanOrEqual(5);
      expect(updatedUser.lockedUntilUtc).not.toBeNull();

      // Zero sessions created
      const finalSessionCount = await prisma.session.count({ where: { userId: mfaUserId } });
      expect(finalSessionCount).toBe(initialSessionCount);

      // Subsequent attempt must be locked
      const nextAttempt = await loginRoute(
        new NextRequest('http://localhost:3000/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: mfaUserEmail,
            password: userPassword,
            mfaCode: '123456',
          }),
        })
      );
      expect(nextAttempt.status).toBe(423);
    });

    // --------------------------------------------------------------------------
    // Test 11: Error responses never expose sensitive internals or secrets
    // --------------------------------------------------------------------------
    it('Case 11: Error responses contain sanitized messages without internal stack traces or secrets', async () => {
      const req = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: mfaUserEmail,
          password: 'WrongPassword!',
        }),
      });

      const res = await loginRoute(req);
      expect(res.status).toBe(401);
      const text = await res.text();
      expect(text).not.toContain('passwordHash');
      expect(text).not.toContain('encryptedMfaKey');
      expect(text).not.toContain('SESSION_SECRET');
      expect(text).not.toContain('MFA_ENCRYPTION_KEY');
      expect(text).not.toContain('at async');
    });

    // --------------------------------------------------------------------------
    // Test 12: Session revocation workflow
    // --------------------------------------------------------------------------
    it('Case 12: Valid authentication succeeds and session revocation immediately invalidates access', async () => {
      // 1. Authenticate with MFA
      const validCode = MfaService.generateTotp(rawTotpSecret);
      const { sessionToken } = await AuthDAL.verifyMfaAndEstablishSession(
        mfaUserId,
        validCode,
        '127.0.0.1',
        'Vitest Session Agent'
      );

      expect(sessionToken).toBeDefined();

      // 2. Resolve session context
      const ctx = await SessionResolver.resolveSession(sessionToken!);
      expect(ctx.user.id).toBe(mfaUserId);
      expect(ctx.session.id).toBeDefined();

      // 3. Revoke session
      await AuthDAL.revokeSession(ctx.session.id, mfaUserId);

      // 4. Resolving revoked session must reject
      await expect(SessionResolver.resolveSession(sessionToken!)).rejects.toThrow(
        /Session has been revoked/i
      );
    });
  });
});
