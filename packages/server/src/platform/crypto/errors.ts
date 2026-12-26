export type CryptoErrorCode =
  /** The data key for this record does not exist (for example, the user was deleted under NFR-L4). */
  | 'KEY_NOT_FOUND'
  /** The ciphertext failed authentication: it was changed, or moved to another record or field. */
  | 'TAMPERED'
  /** The stored format is not one this code can read. */
  | 'UNSUPPORTED_FORMAT'
  /** The KEK version needed is not in the environment. */
  | 'KEK_VERSION_MISSING';

/** Raised by decryption. Messages never contain plaintext or key material. */
export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CryptoError';
    this.code = code;
  }
}
