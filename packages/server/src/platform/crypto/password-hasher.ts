import argon2 from 'argon2';
import { createSemaphore } from '../concurrency/index.js';

/**
 * Argon2id at the OWASP minimum: 19 MiB memory, 2 iterations, 1 degree of parallelism
 * (SDD 4.4, Implementation Plan 8.2). Proposed: tune on the real host in M1.
 */
export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** False for a wrong password and for a malformed hash. Never throws for bad input. */
  verify(hash: string, password: string): Promise<boolean>;
  /** Spends the same time as a real check, so an unknown account cannot be told apart by timing. */
  verifyDummy(password: string): Promise<void>;
  needsRehash(hash: string): boolean;
}

/** @param concurrency HASH_CONCURRENCY: each running hash needs its full memory (D-27) */
export function createPasswordHasher(concurrency: number): PasswordHasher {
  const gate = createSemaphore(concurrency);
  let dummyHash: Promise<string> | null = null;

  return {
    hash: (password) => gate.run(() => argon2.hash(password, ARGON2_OPTIONS)),

    verify: (hash, password) =>
      gate.run(async () => {
        try {
          return await argon2.verify(hash, password);
        } catch {
          return false;
        }
      }),

    verifyDummy: async (password) => {
      dummyHash ??= gate.run(() => argon2.hash('dummy-password-for-timing', ARGON2_OPTIONS));
      const hash = await dummyHash;
      await gate.run(async () => {
        await argon2.verify(hash, password).catch(() => false);
      });
    },

    needsRehash: (hash) => {
      try {
        return argon2.needsRehash(hash, ARGON2_OPTIONS);
      } catch {
        return true;
      }
    },
  };
}
