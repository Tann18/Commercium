/**
 * Commercium v2.0 — RR-02 Release-Blocker Remediation Test Suite
 *
 * Verifies:
 * 1. Health check endpoints (liveness, readiness, response sanitization)
 * 2. Production authentication guard (mock session token lockdown in production)
 * 3. Scheduler topology configuration (in-process vs dedicated worker isolation)
 * 4. Backup manifest signing key fail-closed behavior
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GET as getLiveness } from '@/app/api/health/live/route';
import { GET as getReadiness } from '@/app/api/health/ready/route';
import { GET as getGeneralHealth } from '@/app/api/health/route';
import { SessionResolver } from '@/server/dal/session-resolver';
import { AuthenticationError } from '@/server/dal/types';
import { shouldStartInProcessScheduler } from '@/instrumentation';
import { signManifest, verifyManifestSignature } from '@/server/backup/manifest-auth';
import { NextRequest } from 'next/server';

describe('RR-02: Local Release-Blocker Remediation', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('Scope B: Health Check Endpoints', () => {
    it('liveness endpoint returns HTTP 200 without checking external dependencies', async () => {
      const response = await getLiveness();
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.status).toBe('ok');
      expect(typeof data.timestamp).toBe('string');
      // Must not expose internal services or connection info
      expect(data.services).toBeUndefined();
      expect(data.database).toBeUndefined();
    });

    it('readiness endpoint returns sanitized status without credentials or internal errors', async () => {
      const response = await getReadiness();
      const data = await response.json();

      // Status must be either 200 (healthy) or 503 (service unavailable)
      expect([200, 503]).toContain(response.status);
      expect(['ready', 'not_ready']).toContain(data.status);
      expect(typeof data.timestamp).toBe('string');

      // Services block must only contain 'healthy' or 'unhealthy'
      expect(data.services).toBeDefined();
      expect(['healthy', 'unhealthy']).toContain(data.services.database);
      expect(['healthy', 'unhealthy']).toContain(data.services.storage);

      // Strict sanitization: ensure no internal connection strings or stack traces are present
      const jsonString = JSON.stringify(data);
      expect(jsonString).not.toContain('postgres');
      expect(jsonString).not.toContain('5432');
      expect(jsonString).not.toContain('password');
      expect(jsonString).not.toContain('minioadmin');
      expect(jsonString).not.toContain('localhost');
      expect(jsonString).not.toContain('Error:');
    });

    it('general health endpoint handles ?type=live parameter for liveness probe', async () => {
      const liveReq = new NextRequest('http://localhost:3000/api/health?type=live');
      const liveRes = await getGeneralHealth(liveReq);
      expect(liveRes.status).toBe(200);

      const liveData = await liveRes.json();
      expect(liveData.status).toBe('ok');
    });

    it('general health endpoint defaults to readiness check', async () => {
      const readyReq = new NextRequest('http://localhost:3000/api/health');
      const readyRes = await getGeneralHealth(readyReq);
      expect([200, 503]).toContain(readyRes.status);

      const readyData = await readyRes.json();
      expect(['ready', 'not_ready']).toContain(readyData.status);
      expect(readyData.services).toBeDefined();
    });
  });

  describe('Scope D: Production Authentication Guard', () => {
    it('strictly forbids mock session tokens in production, even if ALLOW_TEST_MOCK_SESSIONS=true', async () => {
      (process.env as any).NODE_ENV = 'production';
      process.env.ALLOW_TEST_MOCK_SESSIONS = 'true';
      process.env.VERCEL = '1';
      process.env.IS_VERCEL_RUNTIME = 'true';

      await expect(
        SessionResolver.resolveSession('mock_session_admin')
      ).rejects.toThrow(AuthenticationError);

      await expect(
        SessionResolver.resolveSession('mock_session_admin')
      ).rejects.toThrow('Mock session tokens are strictly forbidden in production');
    });

    it('strictly forbids mock session tokens in production when ALLOW_TEST_MOCK_SESSIONS is false', async () => {
      (process.env as any).NODE_ENV = 'production';
      process.env.ALLOW_TEST_MOCK_SESSIONS = 'false';

      await expect(
        SessionResolver.resolveSession('mock_session_judge')
      ).rejects.toThrow('Mock session tokens are strictly forbidden in production');
    });

    it('rejects mock session tokens in non-production when ALLOW_TEST_MOCK_SESSIONS is not true', async () => {
      (process.env as any).NODE_ENV = 'development';
      delete process.env.ALLOW_TEST_MOCK_SESSIONS;

      await expect(
        SessionResolver.resolveSession('mock_session_admin')
      ).rejects.toThrow('Mock session tokens are disabled');

      process.env.ALLOW_TEST_MOCK_SESSIONS = 'false';
      await expect(
        SessionResolver.resolveSession('mock_session_admin')
      ).rejects.toThrow('Mock session tokens are disabled');
    });

    it('allows mock session tokens in non-production only when ALLOW_TEST_MOCK_SESSIONS=true', async () => {
      (process.env as any).NODE_ENV = 'development';
      process.env.ALLOW_TEST_MOCK_SESSIONS = 'true';

      const adminContext = await SessionResolver.resolveSession('mock_session_admin');
      expect(adminContext.user.role).toBe('ADMIN');
      expect(adminContext.user.username).toBe('mock_session_admin@test.local');

      const judgeContext = await SessionResolver.resolveSession('mock_session_judge');
      expect(judgeContext.user.role).toBe('JUDGE');

      const coordContext = await SessionResolver.resolveSession('mock_session_coord');
      expect(coordContext.user.role).toBe('COORDINATOR');

      const participantContext = await SessionResolver.resolveSession('mock_session_team_1');
      expect(participantContext.user.role).toBe('PARTICIPANT');
    });
  });

  describe('Scope C: Scheduler Topology Configuration', () => {
    it('disables in-process scheduler by default in production', () => {
      const enabled = shouldStartInProcessScheduler({
        NODE_ENV: 'production',
      });
      expect(enabled).toBe(false);
    });

    it('respects explicit ENABLE_IN_PROCESS_SCHEDULER=false in production', () => {
      const enabled = shouldStartInProcessScheduler({
        NODE_ENV: 'production',
        ENABLE_IN_PROCESS_SCHEDULER: 'false',
      });
      expect(enabled).toBe(false);
    });

    it('permits explicit ENABLE_IN_PROCESS_SCHEDULER=true in production for standalone instances', () => {
      const enabled = shouldStartInProcessScheduler({
        NODE_ENV: 'production',
        ENABLE_IN_PROCESS_SCHEDULER: 'true',
      });
      expect(enabled).toBe(true);
    });

    it('enables in-process scheduler by default in development', () => {
      const enabled = shouldStartInProcessScheduler({
        NODE_ENV: 'development',
      });
      expect(enabled).toBe(true);
    });

    it('respects explicit ENABLE_IN_PROCESS_SCHEDULER=false in development', () => {
      const enabled = shouldStartInProcessScheduler({
        NODE_ENV: 'development',
        ENABLE_IN_PROCESS_SCHEDULER: 'false',
      });
      expect(enabled).toBe(false);
    });

    it('always disables in-process scheduler in test environment', () => {
      expect(shouldStartInProcessScheduler({ NODE_ENV: 'test' })).toBe(false);
      expect(
        shouldStartInProcessScheduler({
          NODE_ENV: 'test',
          ENABLE_IN_PROCESS_SCHEDULER: 'true',
        })
      ).toBe(false);
    });
  });

  describe('Scope A: Backup Manifest Signing Key Fail-Closed Invariant', () => {
    it('signManifest throws safe error when signing key is missing or empty', () => {
      delete process.env.BACKUP_MANIFEST_SIGNING_KEY;
      expect(() => signManifest({ test: 'payload' })).toThrow(
        'BACKUP_MANIFEST_SIGNING_KEY environment variable is required to authenticate backup manifests'
      );

      process.env.BACKUP_MANIFEST_SIGNING_KEY = '   ';
      expect(() => signManifest({ test: 'payload' })).toThrow(
        'BACKUP_MANIFEST_SIGNING_KEY environment variable is required to authenticate backup manifests'
      );
    });

    it('verifyManifestSignature throws safe error when signing key is missing or empty', () => {
      delete process.env.BACKUP_MANIFEST_SIGNING_KEY;
      expect(() => verifyManifestSignature({ signature: 'abc' })).toThrow(
        'SAFETY VIOLATION: BACKUP_MANIFEST_SIGNING_KEY environment variable is required'
      );
    });

    it('successfully signs and verifies manifest when valid signing key is configured', () => {
      const testKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.BACKUP_MANIFEST_SIGNING_KEY = testKey;

      const manifest = {
        manifestVersion: '2.0.0',
        timestamp: new Date().toISOString(),
        entries: [{ key: 'file1', size: 100 }],
      };

      const signed = signManifest(manifest);
      expect(signed.signature).toBeDefined();
      expect(signed.signatureAlgorithm).toBe('HMAC-SHA256');

      const verification = verifyManifestSignature(signed);
      expect(verification.valid).toBe(true);
    });
  });
});
