import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPasswordHasher, ARGON2_OPTIONS } from '../password-hasher.js';
import { generateToken, hashToken, tokenMatchesHash } from '../tokens.js';
import argon2 from 'argon2';

describe('tokens', () => {
  it('are random, at least 128 bits, and stored only as a hash', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a.token).not.toBe(b.token);
    expect(Buffer.from(a.token, 'base64url').length).toBeGreaterThanOrEqual(16);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).not.toContain(a.token);
  });

  it('match only their own hash', () => {
    const a = generateToken();
    expect(tokenMatchesHash(a.token, a.hash)).toBe(true);
    expect(tokenMatchesHash(a.token + 'x', a.hash)).toBe(false);
    expect(tokenMatchesHash(a.token, generateToken().hash)).toBe(false);
    expect(tokenMatchesHash(a.token, 'not-hex')).toBe(false);
  });

  it('refuses fewer than 128 bits', () => {
    expect(() => generateToken(8)).toThrow(RangeError);
  });
});

describe('password hasher (Argon2id)', () => {
  const hasher = createPasswordHasher(1);

  it('uses the Argon2id parameters from the design', async () => {
    const hash = await hasher.hash('Abcdef#12');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(hasher.needsRehash(hash)).toBe(false);
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hasher.hash('Abcdef#12');
    expect(await hasher.verify(hash, 'Abcdef#12')).toBe(true);
    expect(await hasher.verify(hash, 'Abcdef#13')).toBe(false);
  });

  it('uses a unique salt per password', async () => {
    expect(await hasher.hash('Abcdef#12')).not.toBe(await hasher.hash('Abcdef#12'));
  });

  it('returns false, not an error, for a malformed hash', async () => {
    expect(await hasher.verify('not-a-hash', 'x')).toBe(false);
    expect(await hasher.verify('', 'x')).toBe(false);
  });

  it('flags hashes made with weaker parameters', async () => {
    const weak = await argon2.hash('x', { ...ARGON2_OPTIONS, memoryCost: 4096 });
    expect(hasher.needsRehash(weak)).toBe(true);
    expect(hasher.needsRehash('garbage')).toBe(true);
  });

  it('does a full-cost check for an unknown account', async () => {
    await expect(hasher.verifyDummy('anything')).resolves.toBeUndefined();
  });

  it('allows non-ASCII passwords and spaces', async () => {
    const password = 'Pässwörd with spaces #99 🏠';
    expect(await hasher.verify(await hasher.hash(password), password)).toBe(true);
  });
});
