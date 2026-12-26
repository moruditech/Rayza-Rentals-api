import { NONCE_LENGTH, open, seal, TAG_LENGTH } from './aead.js';
import { toBuffer } from './bytes.js';
import type { DataKeyStore } from './data-key-store.js';
import { CryptoError } from './errors.js';

/**
 * Stored format (Implementation Plan 8.2), one byte array:
 *   [1 byte format version][16 bytes data key ID][12 bytes nonce][ciphertext][16 bytes tag]
 * Associated data: collection + field + document _id, so a ciphertext cannot be moved to another
 * record or field.
 */
export const FORMAT_VERSION = 1;
const DEK_ID_LENGTH = 16;
const HEADER_LENGTH = 1 + DEK_ID_LENGTH + NONCE_LENGTH;

/** Where a value lives. All three parts are authenticated. */
export interface SealContext {
  readonly collection: string;
  readonly field: string;
  /** The document _id as a string. Generate the _id before encrypting. */
  readonly docId: string;
}

const aadFor = (ctx: SealContext): Buffer =>
  Buffer.from(`${ctx.collection}\u0000${ctx.field}\u0000${ctx.docId}`, 'utf8');

export async function sealForUser(
  dataKeys: DataKeyStore,
  ownerId: string,
  plaintext: Uint8Array,
  ctx: SealContext,
): Promise<Buffer> {
  const { id, key } = await dataKeys.getOrCreateUserKey(ownerId);
  const sealed = seal(key, plaintext, aadFor(ctx));
  return Buffer.concat([
    Buffer.from([FORMAT_VERSION]),
    Buffer.from(id, 'hex'),
    sealed.nonce,
    sealed.ciphertext,
    sealed.tag,
  ]);
}

export async function openSealed(
  dataKeys: DataKeyStore,
  stored: unknown,
  ctx: SealContext,
): Promise<Buffer> {
  const bytes = toBuffer(stored);
  if (bytes.length < HEADER_LENGTH + TAG_LENGTH || bytes[0] !== FORMAT_VERSION) {
    throw new CryptoError('UNSUPPORTED_FORMAT', 'Unsupported or truncated ciphertext');
  }
  const dekId = bytes.subarray(1, 1 + DEK_ID_LENGTH).toString('hex');
  const nonce = bytes.subarray(1 + DEK_ID_LENGTH, HEADER_LENGTH);
  const ciphertext = bytes.subarray(HEADER_LENGTH, bytes.length - TAG_LENGTH);
  const tag = bytes.subarray(bytes.length - TAG_LENGTH);

  const key = await dataKeys.getKeyById(dekId);
  return open(key, { nonce, ciphertext, tag }, aadFor(ctx));
}
