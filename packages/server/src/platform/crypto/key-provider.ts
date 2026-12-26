import { AppError } from '../../shared/index.js';
import type { KekConfig } from '../config/types.js';
import { open, seal } from './aead.js';
import { CryptoError } from './errors.js';

/** A data key wrapped (encrypted) by a KEK version. */
export interface WrappedKey {
  readonly kekVersion: number;
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
  readonly tag: Buffer;
}

/**
 * Holds the master keys (KEKs). Data keys never leave this module unwrapped except in memory.
 * `context` binds a wrapped key to its record (the data key ID), so it cannot be swapped.
 */
export interface KeyProvider {
  readonly available: boolean;
  readonly currentVersion: number;
  wrap(dek: Buffer, context: string): WrappedKey;
  unwrap(wrapped: WrappedKey, context: string): Buffer;
}

const aadFor = (context: string, version: number): Buffer =>
  Buffer.from(`dek\u0000${context}\u0000${version}`);

export function createKeyProvider(kek: KekConfig | null): KeyProvider {
  if (kek === null) return createUnavailableKeyProvider();
  const { currentVersion, keys } = kek;

  return {
    available: true,
    currentVersion,
    wrap: (dek, context) => {
      const key = keys.get(currentVersion);
      if (key === undefined)
        throw new CryptoError('KEK_VERSION_MISSING', 'Current KEK version is missing');
      const sealed = seal(key, dek, aadFor(context, currentVersion));
      return { kekVersion: currentVersion, ...sealed };
    },
    unwrap: (wrapped, context) => {
      const key = keys.get(wrapped.kekVersion);
      if (key === undefined) {
        throw new CryptoError(
          'KEK_VERSION_MISSING',
          `KEK version ${wrapped.kekVersion} is not configured`,
        );
      }
      return open(key, wrapped, aadFor(context, wrapped.kekVersion));
    },
  };
}

/** Used when no KEK is configured (D-23). Every use returns 503 FEATURE_UNAVAILABLE. */
export function createUnavailableKeyProvider(): KeyProvider {
  const fail = (): never => {
    throw new AppError('FEATURE_UNAVAILABLE');
  };
  return { available: false, currentVersion: 0, wrap: fail, unwrap: fail };
}
