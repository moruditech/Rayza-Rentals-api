import { randomInt } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import type { FieldCipher } from '../../../platform/crypto/field-cipher.js';
import { hashToken } from '../../../platform/crypto/tokens.js';
import {
  RECEIPT_CODE_ALPHABET,
  RECEIPT_CODE_LENGTH,
  type ReceiptCheckDto,
} from '../../../shared/index.js';

export const RECEIPTS_COLLECTION = 'rentReceipts';

/** How long a receipt can still be checked after the tenant moves out or the room is deleted. */
export const RECEIPT_KEEP_MONTHS = 12;

export type ReceiptDetails = Omit<ReceiptCheckDto, 'status' | 'changedOn'>;

interface ReceiptDoc {
  /** SHA-256 of the code. The code itself is only inside sealed records. */
  _id: string;
  landlordUserId: string;
  listingId: string;
  data: Buffer;
  status: ReceiptCheckDto['status'];
  changedOn: string | null;
  /** Null while the tenancy exists. The database deletes the record after this time. */
  purgeAt: Date | null;
}

export function newReceiptCode(): string {
  return Array.from(
    { length: RECEIPT_CODE_LENGTH },
    () => RECEIPT_CODE_ALPHABET[randomInt(RECEIPT_CODE_ALPHABET.length)],
  ).join('');
}

/** Spaces, dashes and small letters are how people type a code from paper. */
export const cleanReceiptCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase();

export function createReceiptRepository(deps: { getDb: () => Db; cipher: FieldCipher }) {
  const receipts = (): Collection<ReceiptDoc> =>
    deps.getDb().collection<ReceiptDoc>(RECEIPTS_COLLECTION);
  const ctx = (docId: string) => ({ collection: RECEIPTS_COLLECTION, field: 'data', docId });

  return {
    /** Writes the receipt as it reads now. */
    put: async (input: {
      code: string;
      landlordUserId: string;
      listingId: string;
      details: ReceiptDetails;
      changedOn: string | null;
    }): Promise<void> => {
      const id = hashToken(input.code);
      await receipts().updateOne(
        { _id: id },
        {
          $set: {
            landlordUserId: input.landlordUserId,
            listingId: input.listingId,
            data: await deps.cipher.encryptJson(input.details, input.landlordUserId, ctx(id)),
            status: 'recorded',
            changedOn: input.changedOn,
            purgeAt: null,
          },
        },
        { upsert: true },
      );
    },

    cancel: async (code: string, today: string): Promise<void> => {
      await receipts().updateOne(
        { _id: hashToken(code) },
        { $set: { status: 'cancelled', changedOn: today } },
      );
    },

    find: async (code: string, now: Date): Promise<ReceiptCheckDto | null> => {
      const doc = await receipts().findOne({ _id: hashToken(cleanReceiptCode(code)) });
      // The database removes expired records a little late, so the date is checked here too.
      if (doc === null || (doc.purgeAt !== null && doc.purgeAt <= now)) return null;
      const details = await deps.cipher.decryptJson<ReceiptDetails>(doc.data, ctx(doc._id));
      // Receipts published before these were kept.
      const { kind = 'rent', balanceCents = null } = details as Partial<ReceiptDetails>;
      return { ...details, kind, balanceCents, status: doc.status, changedOn: doc.changedOn };
    },

    /** Starts the countdown for a room's receipts. Ones already counting down keep their date. */
    expire: async (landlordUserId: string, listingId: string, now: Date): Promise<void> => {
      const purgeAt = new Date(now);
      purgeAt.setUTCMonth(purgeAt.getUTCMonth() + RECEIPT_KEEP_MONTHS);
      await receipts().updateMany(
        { landlordUserId, listingId, purgeAt: null },
        { $set: { purgeAt } },
      );
    },

    /** The same countdown for one tenant's receipts, when others stay in the room. */
    expireCodes: async (landlordUserId: string, codes: string[], now: Date): Promise<void> => {
      const purgeAt = new Date(now);
      purgeAt.setUTCMonth(purgeAt.getUTCMonth() + RECEIPT_KEEP_MONTHS);
      for (const code of codes) {
        await receipts().updateOne(
          { _id: hashToken(code), landlordUserId, purgeAt: null },
          { $set: { purgeAt } },
        );
      }
    },

    removeForLandlord: async (landlordUserId: string): Promise<void> => {
      await receipts().deleteMany({ landlordUserId });
    },

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(RECEIPTS_COLLECTION);
      await collection.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'purge' });
      await collection.createIndex({ landlordUserId: 1, listingId: 1 }, { name: 'by_room' });
    },
  };
}

export type ReceiptRepository = ReturnType<typeof createReceiptRepository>;
