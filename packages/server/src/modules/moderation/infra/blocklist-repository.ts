import { ObjectId, type Collection, type Db } from 'mongodb';
import { AppError, isSaMobileE164, type BLOCKLIST_TYPES } from '../../../shared/index.js';
import type { BlindIndex } from '../../../platform/crypto/blind-index.js';

export const BLOCKLIST_COLLECTION = 'blocklist';
export type BlocklistType = (typeof BLOCKLIST_TYPES)[number];

interface BlocklistDoc {
  _id: ObjectId;
  type: BlocklistType;
  /**
   * HMAC of a mobile or email: the value itself is never stored (Architecture 3.3, Section 10).
   * A photo hash is stored as it is: it identifies a picture, not a person.
   */
  hash: Buffer;
  reason: string;
  createdBy: string;
  createdAt: Date;
}

/** Turns "082 123 4567" into "+27821234567". Returns null if it is not a South African mobile. */
export function toE164(value: string): string | null {
  const digits = value.replace(/[\s()-]/g, '');
  const e164 = digits.startsWith('0') ? `+27${digits.slice(1)}` : digits;
  return isSaMobileE164(e164) ? e164 : null;
}

/** Enough to tell two entries apart on screen. */
const maskHash = (hex: string): string => `${hex.slice(0, 4)}…${hex.slice(-4)}`;

export function createBlocklistRepository(deps: { getDb: () => Db; blindIndex: BlindIndex }) {
  const entries = (): Collection<BlocklistDoc> =>
    deps.getDb().collection<BlocklistDoc>(BLOCKLIST_COLLECTION);

  function hashOf(type: BlocklistType, value: string): Buffer {
    if (type === 'photo_hash') {
      if (!/^[0-9a-f]{16}$/i.test(value)) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { value: ['Enter the 16-character photo hash.'] },
        });
      }
      return Buffer.from(value.toLowerCase(), 'hex');
    }
    if (type === 'email') return deps.blindIndex.email(value);
    const e164 = toE164(value);
    if (e164 === null) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'Enter a South African mobile number.',
      });
    }
    return deps.blindIndex.mobile(e164);
  }

  return {
    add: async (
      input: { type: BlocklistType; value: string; reason: string; adminId: string },
      now: Date,
    ): Promise<string> => {
      const hash = hashOf(input.type, input.value);
      const result = await entries().findOneAndUpdate(
        { type: input.type, hash },
        {
          $setOnInsert: { reason: input.reason, createdBy: input.adminId, createdAt: now },
        },
        { upsert: true, returnDocument: 'after' },
      );
      return result?._id.toHexString() ?? '';
    },
    has: async (type: BlocklistType, value: string): Promise<boolean> =>
      (await entries().findOne({ type, hash: hashOf(type, value) })) !== null,
    list: async () =>
      (await entries().find({}).sort({ createdAt: -1 }).limit(200).toArray()).map((doc) => ({
        id: doc._id.toHexString(),
        type: doc.type,
        hashPreview: maskHash(Buffer.from(doc.hash.buffer).toString('hex')),
        reason: doc.reason,
        createdAt: doc.createdAt.toISOString(),
      })),
    photoHashes: async (): Promise<string[]> =>
      (await entries().find({ type: 'photo_hash' }).limit(1000).toArray()).map((doc) =>
        Buffer.from(doc.hash.buffer).toString('hex'),
      ),
    remove: async (id: string): Promise<boolean> =>
      ObjectId.isValid(id) &&
      (await entries().deleteOne({ _id: new ObjectId(id) })).deletedCount === 1,
    ensureIndexes: async (db: Db): Promise<void> => {
      await db
        .collection(BLOCKLIST_COLLECTION)
        .createIndex({ type: 1, hash: 1 }, { unique: true, name: 'type_hash' });
    },
  };
}

export type BlocklistRepository = ReturnType<typeof createBlocklistRepository>;
