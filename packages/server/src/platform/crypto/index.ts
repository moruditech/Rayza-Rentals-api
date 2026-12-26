import type { Db } from 'mongodb';
import type { AppConfig } from '../config/types.js';
import type { Clock } from '../clock/index.js';
import { BlindIndex } from './blind-index.js';
import { BlobCipher } from './blob-cipher.js';
import { createDataKeyStore, type DataKeyStore } from './data-key-store.js';
import { FieldCipher } from './field-cipher.js';
import { createKeyProvider, type KeyProvider } from './key-provider.js';
import { NameTokenIndex } from './name-token-index.js';
import { createPasswordHasher, type PasswordHasher } from './password-hasher.js';

/**
 * Everything encryption-related, built once in the composition root and passed to repositories.
 * Import the cipher classes themselves from './ciphers.js' (infra layers only).
 */
export interface Crypto {
  readonly keyProvider: KeyProvider;
  readonly dataKeys: DataKeyStore;
  readonly fieldCipher: FieldCipher;
  readonly blobCipher: BlobCipher;
  readonly blindIndex: BlindIndex;
  readonly nameTokens: NameTokenIndex;
  readonly passwordHasher: PasswordHasher;
}

export function createCrypto(deps: { config: AppConfig; clock: Clock; getDb: () => Db }): Crypto {
  const { config } = deps;
  const keyProvider = createKeyProvider(config.kek);
  const dataKeys = createDataKeyStore({ getDb: deps.getDb, keyProvider, clock: deps.clock });
  return {
    keyProvider,
    dataKeys,
    fieldCipher: new FieldCipher(dataKeys),
    blobCipher: new BlobCipher(dataKeys),
    blindIndex: new BlindIndex(config.blindIndexKey),
    nameTokens: new NameTokenIndex(config.nameIndexKey),
    passwordHasher: createPasswordHasher(config.hashConcurrency),
  };
}

export { CryptoError, type CryptoErrorCode } from './errors.js';
export { generateToken, hashToken, tokenMatchesHash, type GeneratedToken } from './tokens.js';
export { generateTotpSecret, totpUri, verifyTotp, type TotpResult } from './totp.js';
export { createPasswordHasher, ARGON2_OPTIONS, type PasswordHasher } from './password-hasher.js';
export {
  createKeyProvider,
  createUnavailableKeyProvider,
  type KeyProvider,
} from './key-provider.js';
export { createDataKeyStore, DATA_KEYS_COLLECTION, type DataKeyStore } from './data-key-store.js';
