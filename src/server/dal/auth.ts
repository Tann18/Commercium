import crypto from 'crypto';
import { prisma } from '../db/client';
import { CredentialService, MAX_FAILED_ATTEMPTS } from '../auth/credentials';
import { MfaService } from '../auth/mfa';
import { RateLimiter } from '../auth/rate-limiter';
import { SessionResolver } from './session-resolver';
import { SessionContext, AuthenticationError, AuthorizationError, NotFoundError } from './types';
import { LoginResult } from '../auth/types';
import { Role, Prisma, PrismaClient, User } from '@prisma/client';
import { ParticipantVerificationDAL } from './participant-verification';

const SESSION_TTL_HOURS = 24;
// Dummy Argon2id hash used to equalize timing when a username does not exist
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHR2YWx1ZQ$AAAAAAAAAAAAAAAAAAAAAA';

export class AuthDAL {
  /**
   * Authenticates username & password, handles account lockout, and checks MFA requirement
   */
  static async loginWithCredentials(
    username: string,
    password: string,
    ipAddress: string,
    userAgent: string,
    mfaCode?: string,
    verificationCode?: string,
    replaceExistingSession: boolean = false
  ): Promise<LoginResult> {
    if (
      !username ||
      typeof username !== 'string' ||
      username.trim().length === 0 ||
      username.length > 255 ||
      !password ||
      typeof password !== 'string' ||
      password.length === 0 ||
      password.length > 1024
    ) {
      if (ipAddress) {
        await RateLimiter.recordLoginFailure(ipAddress, typeof username === 'string' ? username.slice(0, 100) : 'unknown');
      }
      return { status: 'INVALID_CREDENTIALS', message: 'Invalid username or password' };
    }

    // Check client IP rate limits before expensive password verification
    // 1. Check if this specific username is being hammered from this IP (targeted brute force)
    const userIpLimit = await RateLimiter.checkLoginUserIpLimit(ipAddress, username);
    if (!userIpLimit.allowed) {
      if (userIpLimit.serviceUnavailable) {
        return {
          status: 'SERVICE_UNAVAILABLE',
          message: 'Authentication service temporarily unavailable. Please try again shortly.',
        };
      }
      return {
        status: 'LOCKED',
        lockoutExpiresAt: userIpLimit.resetAt,
        message: 'Too many failed login attempts for this user from your network. Please try again later.',
      };
    }

    // 2. Check global IP limit to stop high-speed password spraying across accounts
    const ipLimit = await RateLimiter.checkLoginIpLimit(ipAddress);
    if (!ipLimit.allowed) {
      if (ipLimit.serviceUnavailable) {
        return {
          status: 'SERVICE_UNAVAILABLE',
          message: 'Authentication service temporarily unavailable. Please try again shortly.',
        };
      }
      return {
        status: 'LOCKED',
        lockoutExpiresAt: ipLimit.resetAt,
        message: 'Too many failed login attempts from this network. Please try again later.',
      };
    }

    const user = await prisma.user.findUnique({
      where: { username },
    });

    if (!user) {
      await CredentialService.verifyPassword(password, DUMMY_PASSWORD_HASH).catch(() => false);
      await RateLimiter.recordLoginFailure(ipAddress, username);
      return { status: 'INVALID_CREDENTIALS', message: 'Invalid username or password' };
    }

    if (!user.isActive) {
      await CredentialService.verifyPassword(password, user.passwordHash).catch(() => false);
      await RateLimiter.recordLoginFailure(ipAddress, username);
      return { status: 'INVALID_CREDENTIALS', message: 'Invalid username or password' };
    }

    // Check account lockout
    if (CredentialService.isAccountLocked(user.lockedUntilUtc)) {
      return {
        status: 'LOCKED',
        lockoutExpiresAt: user.lockedUntilUtc!,
        message: 'Too many failed login attempts. Please try again later.',
      };
    }

    // Verify password
    const passwordValid = await CredentialService.verifyPassword(password, user.passwordHash);

    if (!passwordValid) {
      await RateLimiter.recordLoginFailure(ipAddress, username);
      const { newFailureCount, lockedUntilUtc } = CredentialService.computeFailedAttempt(user.failedLoginCount);
      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: newFailureCount,
          lockedUntilUtc,
        },
      });

      if (lockedUntilUtc) {
        return {
          status: 'LOCKED',
          lockoutExpiresAt: lockedUntilUtc,
          message: 'Too many failed login attempts. Please try again later.',
        };
      }

      return {
        status: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password',
      };
    }

    // Successful credentials: reset client user-IP rate-limit tracker
    await RateLimiter.resetLoginUserIp(ipAddress, username);

    if (user.encryptedMfaKey) {
      if (typeof mfaCode !== 'string' || !/^\d{6}$/.test(mfaCode.trim())) {
        return { status: 'MFA_REQUIRED', userId: user.id, requiresMfa: true };
      }
      try {
        return await this.verifyMfaAndEstablishSession(
          user.id,
          mfaCode,
          ipAddress,
          userAgent,
          verificationCode,
          replaceExistingSession
        );
      } catch (err) {
        if (!(err instanceof AuthenticationError)) throw err;
        const message = err.message;
        if (message.includes('temporarily locked') || message.includes('locked due to')) {
          return { status: 'LOCKED', message };
        }
        if (message.includes('Too many failed')) return { status: 'RATE_LIMITED', message };
        return { status: 'MFA_FAILED', message, requiresMfa: true };
      }
    }

    return this.completeLogin(user, ipAddress, userAgent, verificationCode, replaceExistingSession);
  }

  private static async completeLogin(
    user: User,
    ipAddress: string,
    userAgent: string,
    verificationCode?: string,
    replaceExistingSession: boolean = false
  ): Promise<LoginResult> {
    if (user.role === Role.PARTICIPANT) {
      const isRoomLocked = await ParticipantVerificationDAL.isRoomLoginLockedForUser(user.id);
      if (isRoomLocked) {
        if (verificationCode !== undefined) {
          return ParticipantVerificationDAL.verifyCodeAndLogin(
            user,
            verificationCode,
            ipAddress,
            userAgent,
            replaceExistingSession
          );
        }

        try {
          const { roomName, expiresAtUtc } = await ParticipantVerificationDAL.requestDeskCode(user.id, ipAddress);
          return {
            status: 'VERIFICATION_REQUIRED',
            roomName,
            expiresAtUtc,
            message: 'Coordinator desk verification required. Please request your access code at the desk.',
          };
        } catch (err) {
          // Unassigned participants retain their existing access to the waiting page.
          if (!(err instanceof NotFoundError)) throw err;
        }
      }

      // Single-device enforcement for participants (open room / unassigned path)
      const now = new Date();
      const result = await prisma.$transaction(async (tx): Promise<LoginResult> => {
        const existingSession = await tx.session.findFirst({
          where: {
            userId: user.id,
            revokedAtUtc: null,
            expiresAtUtc: { gt: now },
          },
          orderBy: { createdAtUtc: 'desc' },
          select: { ipAddress: true, userAgent: true, createdAtUtc: true },
        });

        if (existingSession && !replaceExistingSession) {
          return {
            status: 'ACTIVE_SESSION_EXISTS',
            message: 'You are already logged in on another device. Choose where you want to stay logged in.',
            existingSession: {
              ipAddress: existingSession.ipAddress,
              userAgent: existingSession.userAgent,
              createdAtUtc: existingSession.createdAtUtc.toISOString(),
            },
          };
        }

        if (existingSession && replaceExistingSession) {
          await tx.session.updateMany({
            where: { userId: user.id, revokedAtUtc: null },
            data: { revokedAtUtc: now },
          });
        }

        if (user.failedLoginCount > 0 || user.lockedUntilUtc) {
          await tx.user.update({
            where: { id: user.id },
            data: { failedLoginCount: 0, lockedUntilUtc: null },
          });
        }

        const sessionToken = await this.createSession(user.id, ipAddress, userAgent, tx);
        return { status: 'AUTHENTICATED', sessionToken, userId: user.id };
      });

      if (result.status === 'AUTHENTICATED' && replaceExistingSession) {
        SessionResolver.invalidateUserSessions(user.id);
      }
      return result;
    }

    if (user.failedLoginCount > 0 || user.lockedUntilUtc) {
      await prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntilUtc: null },
      });
    }

    const sessionToken = await this.createSession(user.id, ipAddress, userAgent);
    return { status: 'AUTHENTICATED', sessionToken, userId: user.id };
  }

  /**
   * Completes MFA step and creates session with multi-dimension brute-force protection
   */
  static async verifyMfaAndEstablishSession(
    userId: string,
    mfaCode: string,
    ipAddress: string,
    userAgent: string,
    verificationCode?: string,
    replaceExistingSession: boolean = false
  ): Promise<LoginResult> {
    // 1. Resolve User and verify account state first
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new AuthenticationError('User not found');
    }

    if (!user.isActive) {
      throw new AuthenticationError('User account is deactivated');
    }

    if (!user.encryptedMfaKey) {
      throw new AuthenticationError('MFA is not configured for this user');
    }

    // 2. Enforce User-Account lockout status
    if (CredentialService.isAccountLocked(user.lockedUntilUtc)) {
      throw new AuthenticationError('Account is temporarily locked due to excessive failed attempts. Please try again later.');
    }

    // 3. Atomically acquire admission slot for client IP to prevent concurrent burst races
    const admission = await RateLimiter.acquireMfaAdmission(ipAddress);
    if (!admission.allowed) {
      throw new AuthenticationError('Too many failed authentication attempts from this network. Please try again later.');
    }

    // 4. Decrypt TOTP secret and verify TOTP code
    let valid = false;
    try {
      const plainSecret = MfaService.decryptSecret(user.encryptedMfaKey);
      valid = MfaService.verifyTotp(plainSecret, mfaCode);
    } catch {
      valid = false;
    }

    if (!valid) {
      // Increment user failed attempts and compute potential account lockout atomically
      const userRows = await prisma.$queryRaw<Array<{ failedLoginCount: number; lockedUntilUtc: Date | null }>>`
        UPDATE "User"
        SET "failedLoginCount" = "failedLoginCount" + 1,
            "lockedUntilUtc" = CASE 
              WHEN "failedLoginCount" + 1 >= 5 THEN NOW() + INTERVAL '15 minutes'
              ELSE "lockedUntilUtc"
            END,
            "updatedAtUtc" = NOW()
        WHERE "id" = ${user.id}
        RETURNING "failedLoginCount", "lockedUntilUtc"
      `;

      const updatedUser = userRows && userRows.length > 0 ? userRows[0] : null;
      if (updatedUser?.lockedUntilUtc) {
        throw new AuthenticationError('Account locked due to 5 consecutive failed attempts. Locked for 15 minutes.');
      }

      const remaining = updatedUser ? Math.max(0, 5 - updatedUser.failedLoginCount) : 0;
      throw new AuthenticationError(`Invalid or expired MFA code. ${remaining} attempts remaining before account lockout.`);
    }

    await RateLimiter.resetMfaIp(ipAddress);
    return this.completeLogin(user, ipAddress, userAgent, verificationCode, replaceExistingSession);
  }

  /**
   * Internal session creator
   */
  public static async createSession(
    userId: string,
    ipAddress: string,
    userAgent: string,
    db: Prisma.TransactionClient = prisma
  ): Promise<string> {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = SessionResolver.hashToken(rawToken);
    const expiresAtUtc = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000);

    await db.session.create({
      data: {
        userId,
        tokenHash,
        ipAddress: ipAddress || '127.0.0.1',
        userAgent: userAgent || 'Unknown',
        expiresAtUtc,
      },
    });

    return rawToken;
  }

  /**
   * Revokes a single session
   */
  static async revokeSession(sessionId: string, userId: string): Promise<void> {
    await prisma.session.updateMany({
      where: { id: sessionId, userId },
      data: { revokedAtUtc: new Date() },
    });
    SessionResolver.invalidateUserSessions(userId);
  }

  /**
   * Revokes all active sessions for a user
   */
  static async revokeAllUserSessions(userId: string): Promise<void> {
    await prisma.session.updateMany({
      where: { userId, revokedAtUtc: null },
      data: { revokedAtUtc: new Date() },
    });
    SessionResolver.invalidateUserSessions(userId);
  }

  /**
   * Role validation helper
   */
  static requireRole(ctx: SessionContext, allowedRoles: Role[]): void {
    if (!allowedRoles.includes(ctx.user.role)) {
      throw new AuthorizationError(
        `Access denied. Role ${ctx.user.role} does not have required permissions: [${allowedRoles.join(', ')}]`
      );
    }
  }

  /**
   * Asserts user belongs to the requested team
   */
  static async requireTeamMember(ctx: SessionContext, teamId: string, dbClient?: PrismaClient): Promise<void> {
    if (SessionResolver.isMockSession(ctx.session.id)) return;

    const db = dbClient || prisma;
    const membership = await db.teamMember.findFirst({
      where: { userId: ctx.user.id, teamId },
    });

    if (!membership) {
      throw new AuthorizationError('User is not an authorized member of this team');
    }
  }

  /**
   * Asserts coordinator is assigned to the requested room
   */
  static async requireCoordinatorRoom(ctx: SessionContext, roomId: string, dbClient?: PrismaClient): Promise<void> {
    if (ctx.user.role === Role.ADMIN) return;
    if (ctx.user.role !== Role.COORDINATOR) {
      throw new AuthorizationError('Only coordinators or admins may access room administration');
    }

    const db = dbClient || prisma;
    const assignment = await db.coordinatorAssignment.findUnique({
      where: { roomId_userId: { roomId, userId: ctx.user.id } },
    });

    if (!assignment) {
      throw new AuthorizationError('Coordinator is not assigned to this event room');
    }
  }

  /**
   * Asserts judge is assigned and active for a team
   */
  static async requireActiveJudge(ctx: SessionContext, roundId: string, teamId: string, dbClient?: PrismaClient): Promise<void> {
    if (ctx.user.role === Role.ADMIN) return;
    if (ctx.user.role !== Role.JUDGE) {
      throw new AuthorizationError('Only judges or admins may perform evaluations');
    }

    const db = dbClient || prisma;
    const assignment = await db.judgeTeamAssignment.findFirst({
      where: {
        judgeAssignment: {
          judgeId: ctx.user.id,
          roundId,
        },
        teamId,
        status: 'ACTIVE',
      },
    });

    if (!assignment) {
      throw new AuthorizationError('Judge is not actively assigned to evaluate this team in this round');
    }
  }
}
