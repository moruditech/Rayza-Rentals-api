import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Random tokens carry 256 bits, above the 128-bit minimum (NFR-S7). */
const TOKEN_BYTES = 32;

export interface GeneratedToken {
  /** Sent to the user (in a link). Never stored, never logged. */
  readonly token: string;
  /** Stored in the database. */
  readonly hash: string;
}

export function generateToken(bytes: number = TOKEN_BYTES): GeneratedToken {
  if (bytes < 16) throw new RangeError('Tokens need at least 128 bits');
  const token = randomBytes(bytes).toString('base64url');
  return { token, hash: hashToken(token) };
}

/** SHA-256, hex. Used for session, reset, verification and availability tokens. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function tokenMatchesHash(token: string, hash: string): boolean {
  const left = Buffer.from(hashToken(token), 'hex');
  const right = Buffer.from(hash, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
