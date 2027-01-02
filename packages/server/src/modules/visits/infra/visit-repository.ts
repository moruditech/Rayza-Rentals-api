import { randomUUID } from 'node:crypto';
import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type { RoomCondition, VisitStatus } from '../../../shared/index.js';
import type { BlobCipher, FieldCipher } from '../../../platform/crypto/ciphers.js';
import type { ObjectStorage } from '../../../platform/storage/index.js';
import type { Check } from '../domain/checklist.js';

export const VISITS_COLLECTION = 'visits';

/** Everything written about the room and the landlord, stored only as ciphertext (D-24). */
export interface VisitDetails {
  /** The landlord's note on a request. */
  note: string;
  checks: Record<string, Check>;
  condition: RoomCondition | null;
  /** Staff notes. Never shown to tenants or the landlord. */
  notes: string;
  declineReason: string | null;
  /** The agent's name as it was on the day. */
  agentName: string | null;
  /** The listing as it was when the badge was given. */
  badgeKeys: string | null;
}

export interface Visit extends VisitDetails {
  id: string;
  listingId: string;
  landlordUserId: string;
  status: VisitStatus;
  source: 'landlord' | 'staff';
  preferredDay: string | null;
  scheduledDay: string | null;
  agentId: string | null;
  photos: Array<{ id: string; key: string }>;
  createdAt: Date;
  updatedAt: Date;
  /** When the room was last inspected. */
  inspectedAt: Date | null;
  visitedAt: Date | null;
  expiresAt: Date | null;
  /** Counts saves, so two taps at once cannot overwrite each other. */
  revision: number;
}

type Plain = Omit<Visit, 'id' | keyof VisitDetails>;
type VisitDoc = Plain & { _id: ObjectId; details: Buffer };

export const emptyDetails = (): VisitDetails => ({
  note: '',
  checks: {},
  condition: null,
  notes: '',
  declineReason: null,
  agentName: null,
  badgeKeys: null,
});

export function createVisitRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
  blobs: BlobCipher;
  storage: ObjectStorage;
}) {
  const all = (): Collection<VisitDoc> => deps.getDb().collection<VisitDoc>(VISITS_COLLECTION);
  const ctx = (field: string, docId: string) => ({
    collection: VISITS_COLLECTION,
    field,
    docId,
  });

  async function toVisit({ _id, details, ...plain }: VisitDoc): Promise<Visit> {
    const id = _id.toHexString();
    return {
      ...plain,
      ...(await deps.cipher.decryptJson<VisitDetails>(details, ctx('details', id))),
      id,
    };
  }

  async function toDoc(visit: Visit): Promise<VisitDoc> {
    const { id, note, checks, condition, notes, declineReason, agentName, badgeKeys, ...plain } =
      visit;
    return {
      ...plain,
      _id: new ObjectId(id),
      details: await deps.cipher.encryptJson(
        { note, checks, condition, notes, declineReason, agentName, badgeKeys },
        visit.landlordUserId,
        ctx('details', id),
      ),
    };
  }

  const list = async (filter: Filter<VisitDoc>, newestFirst = false): Promise<Visit[]> => {
    const order = newestFirst ? -1 : 1;
    const docs = await all()
      .find(filter)
      .sort({ createdAt: order, _id: order })
      .limit(500)
      .toArray();
    return Promise.all(docs.map(toVisit));
  };

  async function removeWhere(filter: Filter<VisitDoc>): Promise<void> {
    for (const doc of await all().find(filter).toArray()) {
      for (const { key } of doc.photos) await deps.storage.privateBucket.delete(key);
      await all().deleteOne({ _id: doc._id });
    }
  }

  return {
    newId: (): string => new ObjectId().toHexString(),

    insert: async (visit: Visit): Promise<void> => {
      await all().insertOne(await toDoc(visit));
    },

    /** False if it was saved by someone else since it was read. */
    save: async (visit: Visit, now: Date): Promise<boolean> => {
      const doc = await toDoc({ ...visit, updatedAt: now, revision: visit.revision + 1 });
      const result = await all().replaceOne({ _id: doc._id, revision: visit.revision }, doc);
      return result.modifiedCount === 1;
    },

    find: async (id: string): Promise<Visit | null> => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await all().findOne({ _id: new ObjectId(id) });
      return doc === null ? null : toVisit(doc);
    },

    byStatus: (statuses: readonly VisitStatus[]) => list({ status: { $in: [...statuses] } }),
    ofLandlord: (landlordUserId: string) => list({ landlordUserId }, true),
    ofListing: (listingId: string) => list({ listingId }, true),

    count: (statuses: readonly VisitStatus[]) =>
      all().countDocuments({ status: { $in: [...statuses] } }),

    /** Encrypts the photo with the landlord's key before it leaves the server. */
    putPhoto: async (landlordUserId: string, bytes: Buffer) => {
      const id = randomUUID();
      const key = `visits/${landlordUserId}/${id}`;
      const sealed = await deps.blobs.encrypt(bytes, landlordUserId, ctx('photo', id));
      await deps.storage.privateBucket.put(key, sealed, {
        contentType: 'application/octet-stream',
      });
      return { id, key };
    },

    getPhoto: async (photo: { id: string; key: string }): Promise<Buffer> =>
      deps.blobs.decrypt(await deps.storage.privateBucket.get(photo.key), ctx('photo', photo.id)),

    removePhotoFile: (key: string) => deps.storage.privateBucket.delete(key),

    removeOfLandlord: (landlordUserId: string) => removeWhere({ landlordUserId }),
    removeOfListing: (listingId: string) => removeWhere({ listingId }),
    /** Records not touched since this time. */
    removeUntouchedSince: (time: Date) => removeWhere({ updatedAt: { $lt: time } }),

    /** Deletes the photos of inspections made before this time, and keeps the record. */
    removePhotosBefore: async (time: Date): Promise<void> => {
      const due = all().find({ inspectedAt: { $lt: time }, 'photos.0': { $exists: true } });
      for await (const doc of due) {
        for (const { key } of doc.photos) await deps.storage.privateBucket.delete(key);
        await all().updateOne({ _id: doc._id }, { $set: { photos: [] }, $inc: { revision: 1 } });
      }
    },

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(VISITS_COLLECTION);
      await collection.createIndex({ status: 1, createdAt: 1 }, { name: 'status_created' });
      await collection.createIndex({ listingId: 1, createdAt: -1 }, { name: 'by_listing' });
      await collection.createIndex({ landlordUserId: 1 }, { name: 'by_landlord' });
    },
  };
}

export type VisitRepository = ReturnType<typeof createVisitRepository>;
