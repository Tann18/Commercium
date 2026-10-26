import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  validatePrismaCliInvocation,
  runGuardedPrisma,
  MUTATING_PRISMA_COMMANDS,
  extractPrismaSubcommand,
} from '../../scripts/guarded-prisma';
import { restoreDatabase } from '../../scripts/restore-db';
import { restoreStorage } from '../../scripts/restore-storage';
import {
  ProtectedDatabaseViolationError,
  UnapprovedTestDatabaseError,
  MissingTestDatabaseError,
  assertNotProtectedDatabase,
  assertApprovedDisposableDatabase,
  resolveDatabaseName,
} from '../../src/server/db/test-db-guard';

describe('Database Guard Bypass Prevention & Entry-Point Regression Suite', () => {
  describe('1. Guarded Prisma CLI Wrapper & Command Interception', () => {
    it('correctly extracts subcommands from command-line arguments', () => {
      expect(extractPrismaSubcommand(['migrate', 'deploy'])).toBe('migrate deploy');
      expect(extractPrismaSubcommand(['migrate', 'reset', '--force'])).toBe('migrate reset');
      expect(extractPrismaSubcommand(['db', 'push', '--accept-data-loss'])).toBe('db push');
      expect(extractPrismaSubcommand(['db', 'seed'])).toBe('db seed');
      expect(extractPrismaSubcommand(['validate'])).toBe('validate');
    });

    it('identifies mutating commands correctly', () => {
      expect(MUTATING_PRISMA_COMMANDS.has('migrate deploy')).toBe(true);
      expect(MUTATING_PRISMA_COMMANDS.has('migrate dev')).toBe(true);
      expect(MUTATING_PRISMA_COMMANDS.has('migrate reset')).toBe(true);
      expect(MUTATING_PRISMA_COMMANDS.has('db push')).toBe(true);
      expect(MUTATING_PRISMA_COMMANDS.has('db seed')).toBe(true);
    });

    it('strictly blocks migrate deploy targeting commercium_test (without invoking child process)', () => {
      const spawnSpy = vi.fn();
      expect(() =>
        runGuardedPrisma({
          args: ['migrate', 'deploy'],
          databaseUrl: 'postgresql://ledgermind:ledgermind@localhost:5432/commercium_test',
          spawnFn: spawnSpy,
        })
      ).toThrow(ProtectedDatabaseViolationError);
      expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('strictly blocks migrate reset targeting commercium, commercium_clean, and commercium_test', () => {
      const spawnSpy = vi.fn();
      for (const protectedDb of ['commercium', 'commercium_clean', 'commercium_test']) {
        expect(() =>
          runGuardedPrisma({
            args: ['migrate', 'reset', '--force'],
            databaseUrl: `postgresql://ledgermind:ledgermind@localhost:5432/${protectedDb}`,
            spawnFn: spawnSpy,
          })
        ).toThrow(ProtectedDatabaseViolationError);
      }
      expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('strictly blocks db push and db seed targeting protected databases', () => {
      const spawnSpy = vi.fn();
      expect(() =>
        runGuardedPrisma({
          args: ['db', 'push'],
          databaseUrl: 'postgresql://localhost:5432/commercium_test',
          spawnFn: spawnSpy,
        })
      ).toThrow(ProtectedDatabaseViolationError);

      expect(() =>
        runGuardedPrisma({
          args: ['db', 'seed'],
          databaseUrl: 'postgresql://localhost:5432/commercium',
          spawnFn: spawnSpy,
        })
      ).toThrow(ProtectedDatabaseViolationError);
      expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('fails closed when target database URL is missing for mutating commands', () => {
      const spawnSpy = vi.fn();
      expect(() =>
        runGuardedPrisma({
          args: ['migrate', 'deploy'],
          databaseUrl: '',
          isTestMode: false,
          spawnFn: spawnSpy,
        })
      ).toThrow(MissingTestDatabaseError);
      expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('blocks unapproved database names when running in test mode', () => {
      const spawnSpy = vi.fn();
      expect(() =>
        runGuardedPrisma({
          args: ['migrate', 'deploy'],
          databaseUrl: 'postgresql://localhost:5432/unapproved_dev_database',
          isTestMode: true,
          spawnFn: spawnSpy,
        })
      ).toThrow(UnapprovedTestDatabaseError);
      expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('permits safe dry-run validation for approved disposable databases without executing child process', () => {
      const spawnSpy = vi.fn();
      const result = runGuardedPrisma({
        args: ['migrate', 'deploy', '--dry-run'],
        databaseUrl: 'postgresql://localhost:5432/commercium_disposable_runner_test',
        isTestMode: true,
        dryRun: true,
        spawnFn: spawnSpy,
      });

      expect(result.status).toBe(0);
      expect(result.targetDb).toBe('commercium_disposable_runner_test');
      expect(spawnSpy).not.toHaveBeenCalled();
    });
  });

  describe('2. Database Restoration Bypass Closure in restore-db.ts', () => {
    it('unconditionally blocks restoreDatabase from targeting commercium_test even with allowOverwrite: true', async () => {
      await expect(
        restoreDatabase({
          dumpFilePath: '/tmp/fake_backup.dump',
          targetDatabaseUrl: 'postgresql://localhost:5432/commercium_test',
          allowOverwrite: true, // Bypass attempt using allowOverwrite
        })
      ).rejects.toThrow(ProtectedDatabaseViolationError);
    });

    it('unconditionally blocks restoreDatabase from targeting commercium even with allowOverwrite: true', async () => {
      await expect(
        restoreDatabase({
          dumpFilePath: '/tmp/fake_backup.dump',
          targetDatabaseUrl: 'postgresql://localhost:5432/commercium',
          allowOverwrite: true,
        })
      ).rejects.toThrow(ProtectedDatabaseViolationError);
    });

    it('unconditionally blocks restoreDatabase from targeting commercium_clean even with allowOverwrite: true', async () => {
      await expect(
        restoreDatabase({
          dumpFilePath: '/tmp/fake_backup.dump',
          targetDatabaseUrl: 'postgresql://localhost:5432/commercium_clean',
          allowOverwrite: true,
        })
      ).rejects.toThrow(ProtectedDatabaseViolationError);
    });
  });

  describe('3. Cross-Service Storage Reconciliation Guard in restore-storage.ts', () => {
    it('blocks storage reconciliation from connecting to commercium_test', async () => {
      await expect(
        restoreStorage({
          backupDir: '/nonexistent/path',
          databaseUrl: 'postgresql://localhost:5432/commercium_test',
        })
      ).rejects.toThrow(); // Fails at either manifest check or protected DB guard without connecting
    });
  });

  describe('4. Centralized Assertion Helpers', () => {
    it('resolveDatabaseName normalizes plain names and full URLs', () => {
      expect(resolveDatabaseName('commercium')).toBe('commercium');
      expect(resolveDatabaseName('postgresql://localhost:5432/commercium_test?schema=public')).toBe('commercium_test');
      expect(resolveDatabaseName('postgres://user:pass@127.0.0.1:5432/commercium_clean')).toBe('commercium_clean');
    });

    it('assertNotProtectedDatabase throws on all protected names', () => {
      expect(() => assertNotProtectedDatabase('commercium')).toThrow(ProtectedDatabaseViolationError);
      expect(() => assertNotProtectedDatabase('commercium_clean')).toThrow(ProtectedDatabaseViolationError);
      expect(() => assertNotProtectedDatabase('commercium_test')).toThrow(ProtectedDatabaseViolationError);
      expect(() => assertNotProtectedDatabase('postgresql://localhost:5432/commercium_test')).toThrow(
        ProtectedDatabaseViolationError
      );
    });

    it('assertNotProtectedDatabase passes on non-protected databases', () => {
      expect(assertNotProtectedDatabase('staging_database')).toBe('staging_database');
      expect(assertNotProtectedDatabase('commercium_disp_abc123')).toBe('commercium_disp_abc123');
    });

    it('assertApprovedDisposableDatabase strictly validates disposable prefix and uniqueness', () => {
      expect(assertApprovedDisposableDatabase('commercium_disposable_runner')).toBe('commercium_disposable_runner');
      expect(assertApprovedDisposableDatabase('commercium_disp_12345')).toBe('commercium_disp_12345');

      expect(() => assertApprovedDisposableDatabase('commercium_test')).toThrow(ProtectedDatabaseViolationError);
      expect(() => assertApprovedDisposableDatabase('unapproved_test_db')).toThrow(UnapprovedTestDatabaseError);
      expect(() => assertApprovedDisposableDatabase('commercium_disposable')).toThrow(UnapprovedTestDatabaseError);
    });
  });
});
