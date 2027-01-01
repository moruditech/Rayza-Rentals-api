import { Binary, ObjectId, type Collection, type Db } from 'mongodb';
import type { BlindIndex } from '../../../platform/crypto/blind-index.js';
import type { FieldCipher } from '../../../platform/crypto/field-cipher.js';

export const WAITING_COLLECTION = 'waitingList';
const KEPT_SECONDS = 90 * 86_400;

interface WaitingDoc {
  _id: ObjectId;
  listingId: string;
  landlordUserId: string;
  emailIdx: Binary;
  email: Buffer;
  /** Unsubscribe link: the hash finds the entry, the sealed copy goes into the next email. */
  tokenHash: string;
  token: Buffer;
  createdAt: Date;
  notifiedAt?: Date;
}

export function createWaitingRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
  blindIndex: BlindIndex;
}) {
  const entries = (): Collection<WaitingDoc> =>
    deps.getDb().collection<WaitingDoc>(WAITING_COLLECTION);
  const ctx = (field: string, id: ObjectId) => ({
    collection: WAITING_COLLECTION,
    field,
    docId: id.toHexString(),
  });

  return {
    count: (listingId: string): Promise<number> => entries().countDocuments({ listingId }),

    /** Does nothing if this email is already on the room's list. */
    add: async (
      input: {
        listingId: string;
        landlordUserId: string;
        email: string;
        token: string;
        tokenHash: string;
      },
      now: Date,
    ): Promise<void> => {
      const id = new ObjectId();
      const owner = input.landlordUserId;
      try {
        await entries().insertOne({
          _id: id,
          listingId: input.listingId,
          landlordUserId: owner,
          emailIdx: new Binary(deps.blindIndex.email(input.email)),
          email: await deps.cipher.encryptString(input.email, owner, ctx('email', id)),
          tokenHash: input.tokenHash,
          token: await deps.cipher.encryptString(input.token, owner, ctx('token', id)),
          createdAt: now,
        });
      } catch (error) {
        if ((error as { code?: unknown }).code !== 11000) throw error;
      }
    },

    /** Takes the next person not yet told, so two events cannot email them twice. */
    claim: async (listingId: string, now: Date) => {
      const doc = await entries().findOneAndUpdate(
        { listingId, notifiedAt: { $exists: false } },
        { $set: { notifiedAt: now } },
      );
      if (doc === null) return null;
      return {
        landlordUserId: doc.landlordUserId,
        email: await deps.cipher.decryptString(doc.email, ctx('email', doc._id)),
        token: await deps.cipher.decryptString(doc.token, ctx('token', doc._id)),
      };
    },

    /** The room was rented again, so everyone waiting is told next time. */
    reset: async (listingId: string): Promise<void> => {
      await entries().updateMany({ listingId }, { $unset: { notifiedAt: '' } });
    },

    /** The rooms this address waits for, for a data export. */
    findByEmail: async (email: string) =>
      (
        await entries()
          .find({ emailIdx: new Binary(deps.blindIndex.email(email)) })
          .toArray()
      ).map((doc) => ({ listingId: doc.listingId, joinedAt: doc.createdAt.toISOString() })),

    removeByToken: async (tokenHash: string): Promise<void> => {
      await entries().deleteOne({ tokenHash });
    },
    removeForListing: async (listingId: string): Promise<void> => {
      await entries().deleteMany({ listingId });
    },
    removeForLandlord: async (landlordUserId: string): Promise<void> => {
      await entries().deleteMany({ landlordUserId });
    },

    countsFor: async (
      landlordUserId: string,
    ): Promise<Array<{ listingId: string; count: number }>> =>
      (
        await entries()
          .aggregate<{ _id: string; count: number }>([
            { $match: { landlordUserId } },
            { $group: { _id: '$listingId', count: { $sum: 1 } } },
          ])
          .toArray()
      ).map((row) => ({ listingId: row._id, count: row.count })),

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(WAITING_COLLECTION);
      await collection.createIndex(
        { listingId: 1, emailIdx: 1 },
        { unique: true, name: 'once_per_room' },
      );
      await collection.createIndex({ tokenHash: 1 }, { name: 'by_token' });
      await collection.createIndex({ landlordUserId: 1 }, { name: 'by_landlord' });
      await collection.createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: KEPT_SECONDS, name: 'old_entries_ttl' },
      );
    },
  };
}

export type WaitingRepository = ReturnType<typeof createWaitingRepository>;
