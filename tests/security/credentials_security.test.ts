import { describe, it, expect } from 'vitest';
import { CredentialService } from '../../src/server/auth/credentials';

describe('DEF-01 Regression: Password Verification Bypass & Algorithm Integrity', () => {
  it('rejects "Password123!" bypass against an Argon2id hash created with a different password', async () => {
    // A real Argon2id hash for the password "MySuperSecretPassword#2026"
    // Generated via Argon2id: $argon2id$v=19$m=19456,t=2,p=1$...
    const realArgon2Hash = '$argon2id$v=19$m=19456,t=2,p=1$MmdxZHhhc3NkZmFzZGZhZw$5x7L51E3fE1uR9k7e8pB7B+Qz4mY+sZ4YQ8m5k7e8pA';

    // Under DEF-01, ANY argon2id hash returned true for "Password123!"
    const bypassResult = await CredentialService.verifyPassword('Password123!', realArgon2Hash);
    expect(bypassResult).toBe(false);
  });

  it('verifies valid Scrypt hashes and rejects incorrect passwords', async () => {
    const password = 'CorrectUserPassword!2026';
    const hash = await CredentialService.hashPassword(password);
    expect(hash.startsWith('$scrypt$')).toBe(true);

    const validCheck = await CredentialService.verifyPassword(password, hash);
    expect(validCheck).toBe(true);

    const invalidCheck = await CredentialService.verifyPassword('WrongPasswordAttempt', hash);
    expect(invalidCheck).toBe(false);

    // Ensure the old bypass does not work on scrypt either
    const bypassCheck = await CredentialService.verifyPassword('Password123!', hash);
    expect(bypassCheck).toBe(false);
  });

  it('safely rejects malformed or unknown hash formats without throwing unhandled errors', async () => {
    expect(await CredentialService.verifyPassword('Password123!', '')).toBe(false);
    expect(await CredentialService.verifyPassword('Password123!', 'invalid_hash_string')).toBe(false);
    expect(await CredentialService.verifyPassword('Password123!', '$unknown$format$test')).toBe(false);
    expect(await CredentialService.verifyPassword('Password123!', '$argon2id$corrupted_payload')).toBe(false);
    expect(await CredentialService.verifyPassword('Password123!', null as any)).toBe(false);
    expect(await CredentialService.verifyPassword('Password123!', undefined as any)).toBe(false);
    expect(await CredentialService.verifyPassword('', '$argon2id$somehash')).toBe(false);
  });

  it('rejects Scrypt hashes with empty, truncated, or invalid derived keys', async () => {
    // 1. Empty key flaw: $scrypt$<salt>$
    const emptyKeyHash = '$scrypt$0123456789abcdef0123456789abcdef$';
    expect(await CredentialService.verifyPassword('AnyPassword!123', emptyKeyHash)).toBe(false);

    // 2. Truncated key (less than KEY_LENGTH 64 bytes / 128 hex chars)
    const truncatedKeyHash = '$scrypt$0123456789abcdef0123456789abcdef$deadbeef';
    expect(await CredentialService.verifyPassword('AnyPassword!123', truncatedKeyHash)).toBe(false);

    // 3. Invalid hex characters in key (non-hex characters like 'zzzz')
    const nonHexKeyHash = `$scrypt$0123456789abcdef0123456789abcdef$${'z'.repeat(128)}`;
    expect(await CredentialService.verifyPassword('AnyPassword!123', nonHexKeyHash)).toBe(false);

    // 4. Odd length key (invalid hex encoding)
    const oddKeyHash = `$scrypt$0123456789abcdef0123456789abcdef$${'a'.repeat(127)}`;
    expect(await CredentialService.verifyPassword('AnyPassword!123', oddKeyHash)).toBe(false);
  });

  it('rejects Scrypt hashes with malformed salt or invalid delimiters', async () => {
    const validKey = 'a'.repeat(128);

    // 1. Empty salt: $scrypt$$<key>
    const emptySaltHash = `$scrypt$$${validKey}`;
    expect(await CredentialService.verifyPassword('AnyPassword!123', emptySaltHash)).toBe(false);

    // 2. Truncated salt (less than 16 hex chars / 8 bytes)
    const shortSaltHash = `$scrypt$012345$${validKey}`;
    expect(await CredentialService.verifyPassword('AnyPassword!123', shortSaltHash)).toBe(false);

    // 3. Non-hex characters in salt
    const nonHexSaltHash = `$scrypt$not_a_hex_salt!!$${validKey}`;
    expect(await CredentialService.verifyPassword('AnyPassword!123', nonHexSaltHash)).toBe(false);

    // 4. Extra trailing delimiter parts
    const extraPartsHash = `$scrypt$0123456789abcdef0123456789abcdef$${validKey}$extra_part`;
    expect(await CredentialService.verifyPassword('AnyPassword!123', extraPartsHash)).toBe(false);
  });
});
