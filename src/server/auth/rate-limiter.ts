import { prisma } from '../db/client';
import { createHash } from 'crypto';

export interface RateLimitStatus {
  allowed: boolean;
  attempts: number;
  remaining: number;
  resetAt: Date;
  serviceUnavailable?: boolean;
}

const DEFAULT_MFA_IP_MAX_ATTEMPTS = 10;
const DEFAULT_MFA_WINDOW_SECONDS = 900; // 15 minutes

/**
 * Shared PostgreSQL Fixed-Window Rate Limiter
 * 
 * Storage is provisioned via canonical migration `20261014000000_security_rate_limits`
 * under table `_security_rate_limits`. No runtime DDL is performed.
 *
 * Rate Limiting Algorithm: Fixed-Window Counter
 * - On the first failed attempt for a given key, a fixed window of duration `windowSeconds` is established (`resetAt = NOW() + window`).
 * - All subsequent attempts during the active window atomically increment the counter.
 * - When `attempts >= maxAttempts` within the window, further attempts are blocked until `resetAt`.
 * - Once `resetAt <= NOW()`, a subsequent attempt resets the counter to 1 and starts a new fixed window.
 * - Concurrent updates are strictly serialized via PostgreSQL row locks in `INSERT ... ON CONFLICT DO UPDATE`.
 */
export class RateLimiter {
  /**
   * Deterministically sanitizes rate limit keys to strictly fit within the VARCHAR(255)
   * storage constraint in _security_rate_limits, preventing database length exceptions.
   */
  private static sanitizeKey(rawKey: string): string {
    const trimmed = rawKey.trim();
    if (trimmed.length <= 200) {
      return trimmed;
    }
    const prefix = trimmed.substring(0, 130);
    const hash = createHash('sha256').update(trimmed).digest('hex');
    return `${prefix}:${hash}`;
  }

  /**
   * Checks whether the given key is currently within rate limits
   */
  static async checkLimit(
    key: string,
    maxAttempts: number = DEFAULT_MFA_IP_MAX_ATTEMPTS,
    windowSeconds: number = DEFAULT_MFA_WINDOW_SECONDS
  ): Promise<RateLimitStatus> {
    const safeKey = this.sanitizeKey(key);
    try {
      const rows = await prisma.$queryRaw<Array<{ attempts: number; resetAt: Date }>>`
        SELECT "attempts", "resetAt"
        FROM "_security_rate_limits"
        WHERE "key" = ${safeKey}
      `;

      if (rows.length === 0) {
        return {
          allowed: true,
          attempts: 0,
          remaining: maxAttempts,
          resetAt: new Date(Date.now() + windowSeconds * 1000),
        };
      }

      const row = rows[0];
      const now = Date.now();
      const resetTime = new Date(row.resetAt).getTime();

      // Fixed window has expired; key is considered reset
      if (resetTime <= now) {
        return {
          allowed: true,
          attempts: 0,
          remaining: maxAttempts,
          resetAt: new Date(now + windowSeconds * 1000),
        };
      }

      const allowed = row.attempts < maxAttempts;
      return {
        allowed,
        attempts: row.attempts,
        remaining: Math.max(0, maxAttempts - row.attempts),
        resetAt: new Date(row.resetAt),
      };
    } catch (err: any) {
      console.error('[RateLimiter] Database query failure during checkLimit:', err?.message || err);
      return {
        allowed: false,
        attempts: maxAttempts,
        remaining: 0,
        resetAt: new Date(Date.now() + windowSeconds * 1000),
        serviceUnavailable: true,
      };
    }
  }

  /**
   * Atomically records a failed attempt for the given key in the shared database
   * and returns the exact post-increment limit status using RETURNING clause.
   */
  static async recordFailure(
    key: string,
    maxAttempts: number = DEFAULT_MFA_IP_MAX_ATTEMPTS,
    windowSeconds: number = DEFAULT_MFA_WINDOW_SECONDS
  ): Promise<RateLimitStatus> {
    const safeKey = this.sanitizeKey(key);
    const newResetAt = new Date(Date.now() + windowSeconds * 1000);

    try {
      const rows = await prisma.$queryRaw<Array<{ attempts: number; resetAt: Date }>>`
        INSERT INTO "_security_rate_limits" ("key", "attempts", "resetAt", "updatedAt")
        VALUES (${safeKey}, 1, ${newResetAt}, NOW())
        ON CONFLICT ("key") DO UPDATE
        SET "attempts" = CASE 
          WHEN "_security_rate_limits"."resetAt" <= NOW() THEN 1 
          ELSE "_security_rate_limits"."attempts" + 1 
        END,
        "resetAt" = CASE 
          WHEN "_security_rate_limits"."resetAt" <= NOW() THEN ${newResetAt} 
          ELSE "_security_rate_limits"."resetAt" 
        END,
        "updatedAt" = NOW()
        RETURNING "attempts", "resetAt"
      `;

      if (rows && rows.length > 0) {
        const row = rows[0];
        const allowed = row.attempts <= maxAttempts;
        return {
          allowed,
          attempts: row.attempts,
          remaining: Math.max(0, maxAttempts - row.attempts),
          resetAt: new Date(row.resetAt),
        };
      }

      return await this.checkLimit(safeKey, maxAttempts, windowSeconds);
    } catch (err: any) {
      console.error('[RateLimiter] Database failure in recordFailure:', err?.message || err);
      return {
        allowed: false,
        attempts: maxAttempts,
        remaining: 0,
        resetAt: newResetAt,
        serviceUnavailable: true,
      };
    }
  }

  /**
   * Resets rate-limit counter for the given key (e.g. after successful verification)
   */
  static async resetKey(key: string): Promise<void> {
    const safeKey = this.sanitizeKey(key);
    try {
      await prisma.$executeRaw`
        DELETE FROM "_security_rate_limits" WHERE "key" = ${safeKey}
      `;
    } catch {
      // Ignore
    }
  }

  /**
   * Configurable threshold & window helpers for MFA client IP rate limiting
   */
  static getMfaIpMaxAttempts(): number {
    if (process.env.MFA_IP_MAX_ATTEMPTS) {
      const parsed = parseInt(process.env.MFA_IP_MAX_ATTEMPTS, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return DEFAULT_MFA_IP_MAX_ATTEMPTS;
  }

  static getMfaWindowSeconds(): number {
    if (process.env.MFA_WINDOW_SECONDS) {
      const parsed = parseInt(process.env.MFA_WINDOW_SECONDS, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return DEFAULT_MFA_WINDOW_SECONDS;
  }

  static async checkMfaIpLimit(ipAddress: string): Promise<RateLimitStatus> {
    const key = `mfa:ip:${ipAddress.trim()}`;
    return this.checkLimit(key, this.getMfaIpMaxAttempts(), this.getMfaWindowSeconds());
  }

  /**
   * Atomically acquires an admission slot for an MFA attempt from a client IP.
   * Increments the counter atomically via PostgreSQL UPSERT and returns whether
   * the request is admitted (within the configured threshold) or throttled.
   * Prevents race conditions where concurrent requests all pass on stale counts.
   */
  static async acquireMfaAdmission(ipAddress: string): Promise<RateLimitStatus> {
    const key = `mfa:ip:${ipAddress.trim()}`;
    return this.recordFailure(key, this.getMfaIpMaxAttempts(), this.getMfaWindowSeconds());
  }

  static async recordMfaIpFailure(ipAddress: string): Promise<RateLimitStatus> {
    const key = `mfa:ip:${ipAddress.trim()}`;
    return this.recordFailure(key, this.getMfaIpMaxAttempts(), this.getMfaWindowSeconds());
  }

  static async resetMfaIp(ipAddress: string): Promise<void> {
    const key = `mfa:ip:${ipAddress.trim()}`;
    return this.resetKey(key);
  }

  /**
   * Configurable threshold & window helpers for primary login client IP rate limiting.
   * Employs two-tiered defense:
   * 1. Per-(user, IP) limit: Throttles targeted brute-force against a specific user from this IP
   *    without blocking legitimate users sharing the same campus/NAT IP.
   * 2. Global IP limit: Throttles high-volume distributed credential-stuffing / password spraying
   *    across multiple accounts from a single IP.
   */
  static getLoginUserIpMaxAttempts(): number {
    if (process.env.LOGIN_USER_IP_MAX_ATTEMPTS) {
      const parsed = parseInt(process.env.LOGIN_USER_IP_MAX_ATTEMPTS, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 10; // 10 attempts per 15 minutes per user per IP
  }

  static getLoginIpMaxAttempts(): number {
    if (process.env.LOGIN_IP_MAX_ATTEMPTS) {
      const parsed = parseInt(process.env.LOGIN_IP_MAX_ATTEMPTS, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 30; // 30 global failed attempts per 15 minutes per IP
  }

  static getLoginWindowSeconds(): number {
    if (process.env.LOGIN_WINDOW_SECONDS) {
      const parsed = parseInt(process.env.LOGIN_WINDOW_SECONDS, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 900; // 15 minutes
  }

  static async checkLoginUserIpLimit(ipAddress: string, username: string): Promise<RateLimitStatus> {
    const key = `login:user_ip:${ipAddress.trim()}:${username.trim().toLowerCase()}`;
    return this.checkLimit(key, this.getLoginUserIpMaxAttempts(), this.getLoginWindowSeconds());
  }

  static async checkLoginIpLimit(ipAddress: string): Promise<RateLimitStatus> {
    const trimmed = ipAddress.trim();
    // Prevent avoidable shared lockout: loopback address (127.0.0.1 / ::1 / localhost)
    // is used for internal operations and unverified proxy fallback. It is protected by
    // per-user rate limits (checkLoginUserIpLimit) and account lockout, rather than
    // a single shared global IP lockout that would deny access to all legitimate users.
    if (trimmed === '127.0.0.1' || trimmed === '::1' || trimmed === 'localhost') {
      return {
        allowed: true,
        attempts: 0,
        remaining: this.getLoginIpMaxAttempts(),
        resetAt: new Date(Date.now() + this.getLoginWindowSeconds() * 1000),
      };
    }
    const key = `login:ip:${trimmed}`;
    return this.checkLimit(key, this.getLoginIpMaxAttempts(), this.getLoginWindowSeconds());
  }

  static async recordLoginIpFailure(ipAddress: string): Promise<RateLimitStatus> {
    const trimmed = ipAddress.trim();
    if (trimmed === '127.0.0.1' || trimmed === '::1' || trimmed === 'localhost') {
      return {
        allowed: true,
        attempts: 0,
        remaining: this.getLoginIpMaxAttempts(),
        resetAt: new Date(Date.now() + this.getLoginWindowSeconds() * 1000),
      };
    }
    const key = `login:ip:${trimmed}`;
    return this.recordFailure(key, this.getLoginIpMaxAttempts(), this.getLoginWindowSeconds());
  }

  static async recordLoginFailure(
    ipAddress: string,
    username: string
  ): Promise<{ userIpStatus: RateLimitStatus; ipStatus: RateLimitStatus }> {
    const trimmedIp = ipAddress.trim();
    const userIpKey = `login:user_ip:${trimmedIp}:${username.trim().toLowerCase()}`;
    const ipKey = `login:ip:${trimmedIp}`;
    const maxUserIp = this.getLoginUserIpMaxAttempts();
    const maxIp = this.getLoginIpMaxAttempts();
    const windowSec = this.getLoginWindowSeconds();

    const isLoopback = trimmedIp === '127.0.0.1' || trimmedIp === '::1' || trimmedIp === 'localhost';

    const [userIpStatus, ipStatus] = await Promise.all([
      this.recordFailure(userIpKey, maxUserIp, windowSec),
      isLoopback
        ? Promise.resolve({
            allowed: true,
            attempts: 0,
            remaining: maxIp,
            resetAt: new Date(Date.now() + windowSec * 1000),
          })
        : this.recordFailure(ipKey, maxIp, windowSec),
    ]);

    return { userIpStatus, ipStatus };
  }

  static async resetLoginUserIp(ipAddress: string, username: string): Promise<void> {
    const key = `login:user_ip:${ipAddress.trim()}:${username.trim().toLowerCase()}`;
    return this.resetKey(key);
  }

  static async resetLoginIp(ipAddress: string): Promise<void> {
    const key = `login:ip:${ipAddress.trim()}`;
    return this.resetKey(key);
  }
}
