import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // Standard 96-bit IV for GCM
const AUTH_TAG_LENGTH = 16;

function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

/**
 * Resolves the primary encryption secret from environment variables.
 * Precedence:
 * 1. MFA_ENCRYPTION_KEY (dedicated secret for MFA encryption)
 * 2. SESSION_SECRET (legacy configured secret)
 * Fails safely with an error if no configured key is available.
 */
function getPrimarySecret(): string {
  const mfaKey = process.env.MFA_ENCRYPTION_KEY;
  if (mfaKey && mfaKey.trim().length > 0) {
    return mfaKey.trim();
  }

  const sessionSecret = process.env.SESSION_SECRET;
  if (sessionSecret && sessionSecret.trim().length > 0) {
    return sessionSecret.trim();
  }

  throw new Error('MFA key configuration missing: MFA_ENCRYPTION_KEY or SESSION_SECRET must be configured');
}

export class MfaService {
  /**
   * Helper to perform AES-256-GCM decryption with a derived key
   */
  private static decryptWithKey(encryptedPayload: string, key: Buffer): string {
    const parts = encryptedPayload.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted MFA payload format');
    }

    const [ivHex, authTagHex, cipherHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }

  /**
   * Encrypts a TOTP secret using AES-256-GCM using the primary configured key
   */
  static encryptSecret(plainSecret: string): string {
    const secret = getPrimarySecret();
    const key = deriveKey(secret);
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

    let encrypted = cipher.update(plainSecret, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');

    return `${iv.toString('hex')}:${authTag}:${encrypted}`;
  }

  /**
   * Decrypts an AES-256-GCM encrypted TOTP secret.
   * Attempts primary key first, and falls back to legacy SESSION_SECRET if available
   * to ensure existing encrypted secrets remain decryptable without silent failure.
   */
  static decryptSecret(encryptedPayload: string): string {
    const primarySecret = getPrimarySecret();
    const primaryKey = deriveKey(primarySecret);

    // 1. Attempt decryption with primary configured key
    try {
      return this.decryptWithKey(encryptedPayload, primaryKey);
    } catch (primaryErr) {
      // 2. Compatibility fallback: If primary key was MFA_ENCRYPTION_KEY and SESSION_SECRET
      // is also configured, attempt decryption with legacy SESSION_SECRET
      const legacySecret = process.env.SESSION_SECRET;
      if (
        process.env.MFA_ENCRYPTION_KEY &&
        legacySecret &&
        legacySecret.trim().length > 0 &&
        legacySecret.trim() !== primarySecret
      ) {
        try {
          return this.decryptWithKey(encryptedPayload, deriveKey(legacySecret.trim()));
        } catch {
          // Fall through to throw invalid key / corrupted payload error
        }
      }

      throw new Error('Failed to decrypt MFA secret: invalid key or corrupted payload');
    }
  }

  /**
   * Generates a 6-digit TOTP code for a given timestamp and 30-second window (RFC 6238)
   */
  static generateTotp(secret: string, timestampMs: number = Date.now()): string {
    const timeStep = Math.floor(timestampMs / 1000 / 30);
    const timeBuffer = Buffer.alloc(8);
    timeBuffer.writeBigInt64BE(BigInt(timeStep), 0);

    const hmac = crypto.createHmac('sha1', Buffer.from(secret, 'utf8'));
    hmac.update(timeBuffer);
    const hmacResult = hmac.digest();

    const offset = hmacResult[hmacResult.length - 1] & 0x0f;
    const binary =
      ((hmacResult[offset] & 0x7f) << 24) |
      ((hmacResult[offset + 1] & 0xff) << 16) |
      ((hmacResult[offset + 2] & 0xff) << 8) |
      (hmacResult[offset + 3] & 0xff);

    const otp = binary % 1000000;
    return otp.toString().padStart(6, '0');
  }

  /**
   * Verifies an OTP code with +/- 1 time-step window tolerance (90-second validity)
   */
  static verifyTotp(secret: string, code: string): boolean {
    if (!code || code.length !== 6) return false;
    const now = Date.now();
    const windows = [-1, 0, 1];

    for (const w of windows) {
      const generated = this.generateTotp(secret, now + w * 30000);
      if (crypto.timingSafeEqual(Buffer.from(generated), Buffer.from(code))) {
        return true;
      }
    }
    return false;
  }
}
