import type { DataKeyStore } from './data-key-store.js';
import { openSealed, sealForUser, type SealContext } from './sealing.js';

/**
 * Encrypts whole files (verification documents) with the landlord's data key before upload
 * (Implementation Plan 8.6). Files are held in memory, so the upload route limits their size.
 * Only a module's infra/ repository may use this class.
 */
export class BlobCipher {
  constructor(private readonly dataKeys: DataKeyStore) {}

  async encrypt(file: Uint8Array, ownerId: string, ctx: SealContext): Promise<Buffer> {
    return sealForUser(this.dataKeys, ownerId, file, ctx);
  }

  async decrypt(stored: unknown, ctx: SealContext): Promise<Buffer> {
    return openSealed(this.dataKeys, stored, ctx);
  }
}
