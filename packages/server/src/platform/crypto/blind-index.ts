import { createHmac } from 'node:crypto';
import { AppError, isSaMobileE164, normaliseEmail } from '../../shared/index.js';

/**
 * Exact-match lookup values (Implementation Plan 8.4):
 * HMAC-SHA256 of the normalised value under CRYPTO_BLIND_INDEX_KEY. The result can be stored,
 * indexed and compared, but does not reveal the value without the key.
 */
export class BlindIndex {
  /** @param key 32 bytes, or null when CRYPTO_BLIND_INDEX_KEY is not configured */
  constructor(private readonly key: Buffer | null) {}

  get available(): boolean {
    return this.key !== null;
  }

  /** The email is normalised first (SDD 4.1). */
  email(email: string): Buffer {
    return this.hmac(normaliseEmail(email));
  }

  /** @param e164 a mobile number already in E.164 form, as produced by the shared schema */
  mobile(e164: string): Buffer {
    if (!isSaMobileE164(e164)) throw new RangeError('Expected a mobile number in E.164 form');
    return this.hmac(e164);
  }

  private hmac(value: string): Buffer {
    if (this.key === null) throw new AppError('FEATURE_UNAVAILABLE');
    return createHmac('sha256', this.key).update(value, 'utf8').digest();
  }
}
