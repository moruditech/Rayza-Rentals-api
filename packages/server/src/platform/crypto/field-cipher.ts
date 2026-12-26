import type { DataKeyStore } from './data-key-store.js';
import { openSealed, sealForUser, type SealContext } from './sealing.js';

export type { SealContext } from './sealing.js';

/**
 * Encrypts one personal field with the owner's data key (AES-256-GCM).
 * Only a module's infra/ repository may use this class (Architecture 3.3, principle P8).
 */
export class FieldCipher {
  constructor(private readonly dataKeys: DataKeyStore) {}

  /** @param ownerId the user whose data key protects the value */
  async encryptString(plaintext: string, ownerId: string, ctx: SealContext): Promise<Buffer> {
    return sealForUser(this.dataKeys, ownerId, Buffer.from(plaintext, 'utf8'), ctx);
  }

  async decryptString(stored: unknown, ctx: SealContext): Promise<string> {
    return (await openSealed(this.dataKeys, stored, ctx)).toString('utf8');
  }

  async encryptBytes(plaintext: Uint8Array, ownerId: string, ctx: SealContext): Promise<Buffer> {
    return sealForUser(this.dataKeys, ownerId, plaintext, ctx);
  }

  async decryptBytes(stored: unknown, ctx: SealContext): Promise<Buffer> {
    return openSealed(this.dataKeys, stored, ctx);
  }

  /** Encrypts JSON-serialisable data, for example an email outbox payload. */
  async encryptJson(value: unknown, ownerId: string, ctx: SealContext): Promise<Buffer> {
    return this.encryptString(JSON.stringify(value), ownerId, ctx);
  }

  async decryptJson<T>(stored: unknown, ctx: SealContext): Promise<T> {
    return JSON.parse(await this.decryptString(stored, ctx)) as T;
  }
}
