import { describe, it, expect } from 'vitest';
import {
  PROTECTED_DATABASE_NAMES,
  APPROVED_DISPOSABLE_PATTERN,
  extractDatabaseName,
  isProtectedDatabase,
  isApprovedDisposableDatabase,
  validateTestDatabaseUrl,
  verifyLiveDatabaseConnection,
  ProtectedDatabaseViolationError,
  MissingTestDatabaseError,
  UnapprovedTestDatabaseError,
  InvalidDatabaseConfigurationError,
} from '../../src/server/db/test-db-guard';

describe('Centralized Fail-Closed Test Database Safety Guard', () => {
  describe('1. Explicit Protection of Persistent Databases', () => {
    it('identifies all 3 canonical persistent databases as protected', () => {
      expect(isProtectedDatabase('commercium')).toBe(true);
      expect(isProtectedDatabase('commercium_clean')).toBe(true);
      expect(isProtectedDatabase('commercium_test')).toBe(true);
    });

    it('identifies case-insensitive variations as protected', () => {
      expect(isProtectedDatabase('COMMERCIUM')).toBe(true);
      expect(isProtectedDatabase('Commercium_Clean')).toBe(true);
      expect(isProtectedDatabase('Commercium_Test')).toBe(true);
      expect(isProtectedDatabase('  commercium_test  ')).toBe(true);
    });

    it('strictly blocks commercium from test URLs', () => {
      const url = 'postgresql://ledgermind:secret@localhost:5432/commercium';
      expect(() => validateTestDatabaseUrl(url)).toThrow(ProtectedDatabaseViolationError);
    });

    it('strictly blocks commercium_clean from test URLs', () => {
      const url = 'postgresql://ledgermind:secret@localhost:5432/commercium_clean?schema=public';
      expect(() => validateTestDatabaseUrl(url)).toThrow(ProtectedDatabaseViolationError);
    });

    it('strictly blocks commercium_test from test URLs (regardless of query params or credentials)', () => {
      const urls = [
        'postgresql://ledgermind:secret@localhost:5432/commercium_test',
        'postgresql://ledgermind:secret@127.0.0.1:5432/commercium_test?sslmode=disable',
        'postgres://usr:pwd@db.internal:5432/COMMERCIUM_TEST',
        'postgresql://localhost:5432/commercium_test?schema=public&application_name=vitest',
      ];

      for (const url of urls) {
        expect(() => validateTestDatabaseUrl(url)).toThrow(ProtectedDatabaseViolationError);
      }
    });
  });

  describe('2. Fail-Closed on Missing, Empty, or Malformed Configuration', () => {
    it('rejects undefined URL with MissingTestDatabaseError', () => {
      expect(() => validateTestDatabaseUrl(undefined)).toThrow(MissingTestDatabaseError);
    });

    it('rejects empty or whitespace-only URL with MissingTestDatabaseError', () => {
      expect(() => validateTestDatabaseUrl('')).toThrow(MissingTestDatabaseError);
      expect(() => validateTestDatabaseUrl('   ')).toThrow(MissingTestDatabaseError);
    });

    it('rejects invalid URL structures with InvalidDatabaseConfigurationError', () => {
      expect(() => validateTestDatabaseUrl('not-a-valid-url')).toThrow(InvalidDatabaseConfigurationError);
      expect(() => validateTestDatabaseUrl('http://localhost:5432/commercium_disp_1')).toThrow(
        InvalidDatabaseConfigurationError
      );
      expect(() => validateTestDatabaseUrl('postgresql://localhost:5432/')).toThrow(
        InvalidDatabaseConfigurationError
      );
    });
  });

  describe('3. Deliberate Disposable Allowlist / Strict Pattern Verification (No Substring Bypass)', () => {
    it('rejects arbitrary non-approved database names', () => {
      const unapprovedUrls = [
        'postgresql://localhost:5432/postgres',
        'postgresql://localhost:5432/ledgermind',
        'postgresql://localhost:5432/production_data',
        'postgresql://localhost:5432/staging_db',
        'postgresql://localhost:5432/my_test_db',
      ];

      for (const url of unapprovedUrls) {
        expect(() => validateTestDatabaseUrl(url)).toThrow(UnapprovedTestDatabaseError);
      }
    });

    it('rejects substring bypass attempts (loose test/disposable substrings)', () => {
      const deceptiveNames = [
        'disposable',
        'disposable_db',
        'test_disposable',
        'my_disposable_database',
        'commercium_test_disposable', // attempts to hide protected commercium_test with disposable suffix
        'commercium_disposable',      // missing required unique identifier suffix
        'commercium_disp',            // missing suffix
      ];

      for (const name of deceptiveNames) {
        expect(isApprovedDisposableDatabase(name)).toBe(false);
      }
    });

    it('accepts strictly conforming disposable test databases', () => {
      const validApprovedUrls = [
        'postgresql://ledgermind:secret@localhost:5432/commercium_disposable_playwright_e2e',
        'postgresql://ledgermind:secret@localhost:5432/commercium_disposable_unit_test_run',
        'postgresql://ledgermind:secret@localhost:5432/commercium_disp_runner_123',
        'postgresql://ledgermind:secret@localhost:5432/commercium_disp_ops03_clean_abc?schema=public',
      ];

      for (const url of validApprovedUrls) {
        const result = validateTestDatabaseUrl(url);
        expect(result.databaseName).toMatch(APPROVED_DISPOSABLE_PATTERN);
        expect(PROTECTED_DATABASE_NAMES.has(result.databaseName)).toBe(false);
      }
    });
  });

  describe('4. Live PostgreSQL Target Connection Verification', () => {
    it('throws ProtectedDatabaseViolationError if live database returns a protected name', async () => {
      const mockQueryExecutor = async () => [{ db_name: 'commercium_test' }];

      await expect(
        verifyLiveDatabaseConnection(mockQueryExecutor, 'commercium_disposable_run1')
      ).rejects.toThrow(ProtectedDatabaseViolationError);
    });

    it('throws UnapprovedTestDatabaseError if live database is not an approved disposable pattern', async () => {
      const mockQueryExecutor = async () => [{ db_name: 'postgres' }];

      await expect(
        verifyLiveDatabaseConnection(mockQueryExecutor, 'commercium_disposable_run1')
      ).rejects.toThrow(UnapprovedTestDatabaseError);
    });

    it('succeeds when live database is an approved disposable database matching expected name', async () => {
      const mockQueryExecutor = async () => [{ db_name: 'commercium_disposable_run1' }];

      const result = await verifyLiveDatabaseConnection(
        mockQueryExecutor,
        'commercium_disposable_run1'
      );
      expect(result).toBe('commercium_disposable_run1');
    });

    it('detects and blocks mismatch between live connection and expected disposable name', async () => {
      const mockQueryExecutor = async () => [{ db_name: 'commercium_disposable_other' }];

      await expect(
        verifyLiveDatabaseConnection(mockQueryExecutor, 'commercium_disposable_run1')
      ).rejects.toThrow(/Target mismatch/);
    });
  });
});
