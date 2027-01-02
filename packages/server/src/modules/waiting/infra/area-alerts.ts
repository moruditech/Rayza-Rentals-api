import { Binary, ObjectId, type Collection, type Db } from 'mongodb';
import type { BlindIndex } from '../../../platform/crypto/blind-index.js';
import type { FieldCipher } from '../../../platform/crypto/field-cipher.js';

export const AREA_ALERTS_COLLECTION = 'areaAlerts';
const KEPT_SECONDS = 180 * 86_400;
/** Enough to remember which rooms someone has been told about. */
const REMEMBERED = 200;

interface AlertDoc {
  _id: ObjectId;
  areaId: string;
  areaName: string;
  maxRentCents: number | null;
  emailIdx: Binary;
  email: Buffer;
  tokenHash: string;
  token: Buffer;
  createdAt: Date;
  /** Set until the address is confirmed. The entry is deleted when this time comes. */
  expiresAt?: Date;
  told: string[];
}

export function createAreaAlertRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
  blindIndex: BlindIndex;
}) {
  const alerts = (): Collection<AlertDoc> =>
    deps.getDb().collection<AlertDoc>(AREA_ALERTS_COLLECTION);
  // Each alert has its own data key, so removing the alert removes the address for good.
  const ctx = (field: string, id: ObjectId) => ({
    collection: AREA_ALERTS_COLLECTION,
    field,
    docId: id.toHexString(),
  });
  const emailIdx = (email: string) => new Binary(deps.blindIndex.email(email));

  return {
    countFor: (email: string): Promise<number> =>
      alerts().countDocuments({ emailIdx: emailIdx(email) }),

    /** The new alert's ID, or null if this address already has one for the area. */
    add: async (
      input: {
        areaId: string;
        areaName: string;
        maxRentCents: number | null;
        email: string;
        token: string;
        tokenHash: string;
      },
      now: Date,
      expiresAt: Date,
    ): Promise<string | null> => {
      const id = new ObjectId();
      const owner = id.toHexString();
      if (
        (await alerts().countDocuments({
          areaId: input.areaId,
          emailIdx: emailIdx(input.email),
        })) > 0
      )
        return null;
      await alerts().insertOne({
        _id: id,
        areaId: input.areaId,
        areaName: input.areaName,
        maxRentCents: input.maxRentCents,
        emailIdx: emailIdx(input.email),
        email: await deps.cipher.encryptString(input.email, owner, ctx('email', id)),
        tokenHash: input.tokenHash,
        token: await deps.cipher.encryptString(input.token, owner, ctx('token', id)),
        createdAt: now,
        expiresAt,
        told: [],
      });
      return owner;
    },

    confirm: async (tokenHash: string, now: Date): Promise<boolean> =>
      (
        await alerts().updateOne(
          { tokenHash, expiresAt: { $gt: now } },
          { $unset: { expiresAt: '' } },
        )
      ).modifiedCount === 1,

    /** Takes the next confirmed alert that wants this room and has not heard of it. */
    claim: async (room: { listingId: string; areaId: string; rentCents: number }) => {
      const doc = await alerts().findOneAndUpdate(
        {
          areaId: room.areaId,
          expiresAt: { $exists: false },
          told: { $ne: room.listingId },
          $or: [{ maxRentCents: null }, { maxRentCents: { $gte: room.rentCents } }],
        },
        { $push: { told: { $each: [room.listingId], $slice: -REMEMBERED } } },
      );
      if (doc === null) return null;
      return {
        id: doc._id.toHexString(),
        email: await deps.cipher.decryptString(doc.email, ctx('email', doc._id)),
        token: await deps.cipher.decryptString(doc.token, ctx('token', doc._id)),
      };
    },

    /** The room was rented again, so it counts as new the next time it is listed. */
    reset: async (listingId: string): Promise<void> => {
      await alerts().updateMany({ told: listingId }, { $pull: { told: listingId } });
    },

    /** Returns the removed alert's ID, so its key can be destroyed. */
    removeByToken: async (tokenHash: string): Promise<string | null> =>
      (await alerts().findOneAndDelete({ tokenHash }))?._id.toHexString() ?? null,

    findByEmail: async (email: string) =>
      (
        await alerts()
          .find({ emailIdx: emailIdx(email) })
          .toArray()
      ).map((doc) => ({
        area: doc.areaName,
        maxRentCents: doc.maxRentCents,
        joinedAt: doc.createdAt.toISOString(),
      })),

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(AREA_ALERTS_COLLECTION);
      await collection.createIndex(
        { areaId: 1, emailIdx: 1 },
        { unique: true, name: 'once_per_area' },
      );
      await collection.createIndex({ tokenHash: 1 }, { name: 'by_token' });
      await collection.createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'unconfirmed_ttl' },
      );
      await collection.createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: KEPT_SECONDS, name: 'old_alerts_ttl' },
      );
    },
  };
}

export type AreaAlertRepository = ReturnType<typeof createAreaAlertRepository>;
