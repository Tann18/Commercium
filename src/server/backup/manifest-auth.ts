import { createHmac, timingSafeEqual } from 'crypto';

export interface SignedManifestMetadata {
  signature: string;
  signatureAlgorithm: 'HMAC-SHA256';
}

/**
 * Deterministically canonicalizes a JavaScript value for HMAC calculation.
 * Objects have their keys sorted lexicographically.
 * Arrays preserve their element order with each element canonicalized.
 * Primitives, null, and dates are serialized deterministically.
 */
export function canonicalizeJson(val: any): string {
  if (val === null || val === undefined) {
    return 'null';
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return JSON.stringify(val);
  }
  if (typeof val === 'string') {
    return JSON.stringify(val);
  }
  if (val instanceof Date) {
    return JSON.stringify(val.toISOString());
  }
  if (Array.isArray(val)) {
    const elements = val.map((item) => canonicalizeJson(item));
    return `[${elements.join(',')}]`;
  }
  if (typeof val === 'object') {
    const keys = Object.keys(val).sort();
    const entries: string[] = [];
    for (const key of keys) {
      // Exclude signature fields from the payload being signed
      if (key === 'signature' || key === 'signatureAlgorithm') {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(val[key])}`);
    }
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(String(val));
}

/**
 * Signs a manifest using HMAC-SHA-256 over its canonical payload.
 * The authentication key must be supplied via BACKUP_MANIFEST_SIGNING_KEY or explicit parameter.
 */
export function signManifest<T extends Record<string, any>>(
  manifest: T,
  signingKey?: string
): T & SignedManifestMetadata {
  const key = signingKey || process.env.BACKUP_MANIFEST_SIGNING_KEY;
  if (!key || key.trim() === '') {
    throw new Error(
      'BACKUP_MANIFEST_SIGNING_KEY environment variable is required to authenticate backup manifests. ' +
        'Refusing to create an unsigned manifest.'
    );
  }

  const canonicalPayload = canonicalizeJson(manifest);
  const signature = createHmac('sha256', key.trim()).update(canonicalPayload, 'utf8').digest('hex');

  return {
    ...manifest,
    signature,
    signatureAlgorithm: 'HMAC-SHA256',
  };
}

export interface ManifestVerificationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Authenticates a manifest by verifying its HMAC-SHA-256 signature against the canonical payload.
 * Fails closed if the key is missing, signature is absent, or HMAC does not match.
 */
export function verifyManifestSignature(
  manifest: any,
  signingKey?: string
): ManifestVerificationResult {
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, reason: 'Manifest is not a valid JSON object' };
  }

  const key = signingKey || process.env.BACKUP_MANIFEST_SIGNING_KEY;
  if (!key || key.trim() === '') {
    throw new Error(
      'SAFETY VIOLATION: BACKUP_MANIFEST_SIGNING_KEY environment variable is required to verify manifest authenticity. ' +
        'Refusing to process backup with an unverified manifest.'
    );
  }

  if (!manifest.signature || typeof manifest.signature !== 'string') {
    return { valid: false, reason: 'Manifest is unsigned: missing required signature property' };
  }

  if (manifest.signatureAlgorithm !== 'HMAC-SHA256') {
    return {
      valid: false,
      reason: `Unsupported signature algorithm: ${manifest.signatureAlgorithm || 'none'} (expected HMAC-SHA256)`,
    };
  }

  const canonicalPayload = canonicalizeJson(manifest);
  const expectedSigHex = createHmac('sha256', key.trim()).update(canonicalPayload, 'utf8').digest('hex');

  try {
    const actualBuf = Buffer.from(manifest.signature, 'hex');
    const expectedBuf = Buffer.from(expectedSigHex, 'hex');

    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      return {
        valid: false,
        reason: 'Signature mismatch: manifest payload or metadata has been altered or signed with a different key',
      };
    }
  } catch (err: any) {
    return { valid: false, reason: `Malformed signature encoding: ${err.message}` };
  }

  return { valid: true };
}
