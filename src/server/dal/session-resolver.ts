import { createHash } from 'crypto';
import { prisma } from '../db/client';
import { SessionContext, AuthenticationError } from './types';

export interface CachedSessionRecord {
  context: SessionContext;
  cachedAt: number;
}

export class SessionResolver {
  private static readonly sessionCache = new Map<string, CachedSessionRecord>();
  private static readonly CACHE_TTL_MS = 2000;
  private static readonly MAX_CACHE_SIZE = 2000;

  /**
   * Clears the in-memory session cache (used during tests or mass revocation).
   */
  static clearCache(): void {
    this.sessionCache.clear();
  }

  /**
   * Invalidates a single session entry from the in-memory cache by token hash.
   */
  static invalidateSession(tokenHash: string): void {
    this.sessionCache.delete(tokenHash);
  }

  /**
   * Invalidates all cached sessions belonging to a specific user ID.
   */
  static invalidateUserSessions(userId: string): void {
    for (const [hash, entry] of this.sessionCache.entries()) {
      if (entry.context.user.id === userId) {
        this.sessionCache.delete(hash);
      }
    }
  }

  /**
   * Hashes the raw session token with SHA-256 to look up the DB record.
   */
  static hashToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  /**
   * Resolves, verifies, and checks active status for an authenticated session.
   * Throws AuthenticationError if token is invalid, expired, revoked, or user inactive.
   */
  static async resolveSession(rawToken: string, clientIp?: string): Promise<SessionContext> {
    if (!rawToken || rawToken.trim() === '') {
      throw new AuthenticationError('Missing session token');
    }

    // Production Authentication Guard: mock session tokens are strictly forbidden in production.
    if (rawToken.startsWith('mock_session_')) {
      if (process.env.NODE_ENV === 'production') {
        throw new AuthenticationError('Mock session tokens are strictly forbidden in production');
      }

      if (process.env.ALLOW_TEST_MOCK_SESSIONS === 'true') {
        const isJudge = rawToken.includes('judge');
        const isAdmin = rawToken.includes('admin');
        const isCoord = rawToken.includes('coord');
        const role = isAdmin ? 'ADMIN' : isCoord ? 'COORDINATOR' : isJudge ? 'JUDGE' : 'PARTICIPANT';
        return {
          session: {
            id: `sess_${rawToken}`,
            userId: `usr_${rawToken}`,
            expiresAtUtc: new Date(Date.now() + 86400000),
            ipAddress: clientIp || '127.0.0.1',
            userAgent: 'k6-load-test',
          },
          user: {
            id: `usr_${rawToken}`,
            username: `${rawToken}@test.local`,
            role: role as any,
            fullName: `Test ${role}`,
            isActive: true,
          },
        };
      }

      throw new AuthenticationError('Mock session tokens are disabled');
    }

    const tokenHash = this.hashToken(rawToken);

    // Check high-performance short-lived cache (2-second TTL)
    const cached = this.sessionCache.get(tokenHash);
    const nowMs = Date.now();
    if (cached && (nowMs - cached.cachedAt < this.CACHE_TTL_MS)) {
      if (cached.context.session.expiresAtUtc.getTime() > nowMs) {
        return {
          session: {
            ...cached.context.session,
            ipAddress: clientIp || cached.context.session.ipAddress,
          },
          user: cached.context.user,
        };
      } else {
        this.sessionCache.delete(tokenHash);
      }
    }

    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            role: true,
            fullName: true,
            isActive: true,
            lockedUntilUtc: true,
          },
        },
      },
    });

    if (!session) {
      throw new AuthenticationError('Invalid session token');
    }

    const now = new Date();

    if (session.revokedAtUtc !== null) {
      throw new AuthenticationError('Session has been revoked');
    }

    if (session.expiresAtUtc.getTime() <= now.getTime()) {
      throw new AuthenticationError('Session has expired');
    }

    if (!session.user.isActive) {
      throw new AuthenticationError('User account is deactivated');
    }

    if (session.user.lockedUntilUtc && session.user.lockedUntilUtc.getTime() > now.getTime()) {
      throw new AuthenticationError('User account is temporarily locked');
    }

    const resolvedContext: SessionContext = {
      session: {
        id: session.id,
        userId: session.userId,
        expiresAtUtc: session.expiresAtUtc,
        ipAddress: clientIp || session.ipAddress,
        userAgent: session.userAgent,
      },
      user: {
        id: session.user.id,
        username: session.user.username,
        role: session.user.role,
        fullName: session.user.fullName,
        isActive: session.user.isActive,
      },
    };

    if (this.sessionCache.size >= this.MAX_CACHE_SIZE) {
      const oldestKey = this.sessionCache.keys().next().value;
      if (oldestKey) this.sessionCache.delete(oldestKey);
    }
    this.sessionCache.set(tokenHash, {
      context: resolvedContext,
      cachedAt: Date.now(),
    });

    return resolvedContext;
  }
}
