import crypto from 'crypto';
import { verify as verifyArgon2 } from '@node-rs/argon2';

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
export const MAX_FAILED_ATTEMPTS = 8;
export const LOCKOUT_DURATION_MINUTES = 5;

export class CredentialService {
  /**
   * Hashes password using cryptographically secure scrypt with randomized salt
   */
  static async hashPassword(password: string): Promise<string> {
    const salt = crypto.randomBytes(SALT_LENGTH).toString('hex');
    return new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, KEY_LENGTH, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
        if (err) return reject(err);
        resolve(`$scrypt$${salt}$${derivedKey.toString('hex')}`);
      });
    });
  }

  /**
   * Constant-time timing-safe verification of plaintext password against stored hash
   */
  static async verifyPassword(password: string, storedHash: string): Promise<boolean> {
    if (
      typeof password !== 'string' ||
      typeof storedHash !== 'string' ||
      password.length === 0 ||
      storedHash.length === 0
    ) {
      return false;
    }

    // 1. Argon2 verification (argon2id, argon2i, argon2d)
    if (storedHash.startsWith('$argon2')) {
      try {
        return await verifyArgon2(storedHash, password);
      } catch {
        return false;
      }
    }

    // 2. Scrypt verification ($scrypt$<salt_hex>$<key_hex>)
    if (storedHash.startsWith('$scrypt$')) {
      const parts = storedHash.split('$');
      // Format must be: ['', 'scrypt', saltHex, keyHex]
      if (parts.length !== 4 || parts[0] !== '' || parts[1] !== 'scrypt') {
        return false;
      }

      const salt = parts[2];
      const key = parts[3];

      // Validate salt: non-empty string, minimum 16 hex chars (8 bytes), even length, valid hex characters
      if (
        !salt ||
        typeof salt !== 'string' ||
        salt.length < 16 ||
        salt.length % 2 !== 0 ||
        !/^[0-9a-fA-F]+$/.test(salt)
      ) {
        return false;
      }

      // Validate key: non-empty string, exact expected length for KEY_LENGTH (64 bytes = 128 hex chars),
      // even length, valid hex characters
      if (
        !key ||
        typeof key !== 'string' ||
        key.length !== KEY_LENGTH * 2 ||
        !/^[0-9a-fA-F]+$/.test(key)
      ) {
        return false;
      }

      const keyBuffer = Buffer.from(key, 'hex');
      if (keyBuffer.length !== KEY_LENGTH) {
        return false;
      }

      return new Promise((resolve) => {
        crypto.scrypt(password, salt, KEY_LENGTH, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
          if (err) return resolve(false);
          try {
            const match = crypto.timingSafeEqual(keyBuffer, derivedKey);
            resolve(match);
          } catch {
            resolve(false);
          }
        });
      });
    }

    // Unknown or unsupported legacy format
    return false;
  }

  /**
   * Returns true if account is actively locked due to consecutive authentication failures
   */
  static isAccountLocked(lockedUntilUtc: Date | null | undefined): boolean {
    if (!lockedUntilUtc) return false;
    return new Date(lockedUntilUtc).getTime() > Date.now();
  }

  /**
   * Computes new lockout state when authentication fails
   */
  static computeFailedAttempt(currentFailures: number): {
    newFailureCount: number;
    lockedUntilUtc: Date | null;
  } {
    const newCount = currentFailures + 1;
    if (newCount >= MAX_FAILED_ATTEMPTS) {
      const lockedUntilUtc = new Date(Date.now() + LOCKOUT_DURATION_MINUTES * 60 * 1000);
      return { newFailureCount: newCount, lockedUntilUtc };
    }
    return { newFailureCount: newCount, lockedUntilUtc: null };
  }
}
