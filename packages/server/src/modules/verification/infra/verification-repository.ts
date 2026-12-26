import { randomUUID } from 'node:crypto';
import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type { VerificationDto } from '../../../shared/index.js';
import type { BlobCipher, FieldCipher } from '../../../platform/crypto/ciphers.js';
import { generateToken, hashToken } from '../../../platform/crypto/index.js';
import type { ObjectStorage } from '../../../platform/storage/index.js';

export const VERIFICATIONS_COLLECTION = 'verifications';

interface DocumentEntry {
  id: string;
  key?: string;
  name?: Buffer;
  contentType: string;
  size: number;
  deletedAt?: Date;
}

interface VerificationDoc {
  _id: ObjectId;
  landlordUserId: string;
  kind: VerificationDto['kind'];
  status: VerificationDto['status'];
  listingId?: string;
  preferredDay?: string;
  /** Free text is stored only as ciphertext (D-24). */
  note?: Buffer;
  reason?: Buffer;
  documents: DocumentEntry[];
  /** Single-use viewing links, hashed. */
  links: Array<{ hash: string; documentId: string; adminId: string; expiresAt: Date }>;
  reviewerId?: string;
  createdAt: Date;
  decidedAt?: Date;
  deleteAfter?: Date;
}

export type Verification = VerificationDto & { landlordUserId: string };

export interface NewDocument {
  name: string;
  contentType: string;
  bytes: Buffer;
}

export function createVerificationRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
  blobs: BlobCipher;
  storage: ObjectStorage;
}) {
  const all = (): Collection<VerificationDoc> =>
    deps.getDb().collection<VerificationDoc>(VERIFICATIONS_COLLECTION);
  const ctx = (field: string, docId: string) => ({
    collection: VERIFICATIONS_COLLECTION,
    field,
    docId,
  });

  async function toRecord(doc: VerificationDoc): Promise<Verification> {
    const id = doc._id.toHexString();
    const text = (value: Buffer | undefined, field: string) =>
      value === undefined
        ? Promise.resolve(null)
        : deps.cipher.decryptString(value, ctx(field, id));
    return {
      id,
      landlordUserId: doc.landlordUserId,
      kind: doc.kind,
      status: doc.status,
      listingId: doc.listingId ?? null,
      preferredDay: doc.preferredDay ?? null,
      note: (await text(doc.note, 'note')) ?? '',
      reason: await text(doc.reason, 'reason'),
      documents: await Promise.all(
        doc.documents.map(async (file) => ({
          id: file.id,
          name:
            file.name === undefined
              ? 'Deleted document'
              : await deps.cipher.decryptString(file.name, ctx('fileName', file.id)),
          contentType: file.contentType,
          size: file.size,
          available: file.key !== undefined,
        })),
      ),
      createdAt: doc.createdAt.toISOString(),
      decidedAt: doc.decidedAt?.toISOString() ?? null,
    };
  }

  const list = async (filter: Filter<VerificationDoc>): Promise<Verification[]> => {
    const docs = await all().find(filter).sort({ createdAt: 1, _id: 1 }).limit(100).toArray();
    return Promise.all(docs.map(toRecord));
  };

  return {
    list: (query: { landlordUserId?: string; status?: VerificationDto['status'] }) =>
      list({ ...query }),

    find: async (id: string): Promise<Verification | null> => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await all().findOne({ _id: new ObjectId(id) });
      return doc === null ? null : toRecord(doc);
    },

    /** Removes the files and records of a deleted landlord (NFR-L4). */
    removeAll: async (landlordUserId: string): Promise<void> => {
      for (const doc of await all().find({ landlordUserId }).toArray()) {
        for (const { key } of doc.documents) {
          if (key !== undefined) await deps.storage.privateBucket.delete(key);
        }
      }
      await all().deleteMany({ landlordUserId });
    },

    hasDocuments: async (landlordUserId: string): Promise<boolean> =>
      (await all().countDocuments(
        { landlordUserId, kind: 'documents', status: { $in: ['submitted', 'approved'] } },
        { limit: 1 },
      )) > 0,

    hasPending: async (landlordUserId: string, kind: VerificationDto['kind']) =>
      (await all().countDocuments({ landlordUserId, kind, status: 'submitted' }, { limit: 1 })) > 0,

    /** Encrypts each file with the landlord's key before it leaves the server (Implementation Plan 8.6). */
    createDocuments: async (
      landlordUserId: string,
      files: NewDocument[],
      now: Date,
    ): Promise<Verification> => {
      const documents: DocumentEntry[] = [];
      const bucket = deps.storage.privateBucket;
      try {
        for (const file of files) {
          const id = randomUUID();
          const key = `verification/${landlordUserId}/${id}`;
          const sealed = await deps.blobs.encrypt(file.bytes, landlordUserId, ctx('document', id));
          await bucket.put(key, sealed, { contentType: 'application/octet-stream' });
          documents.push({
            id,
            key,
            name: await deps.cipher.encryptString(file.name, landlordUserId, ctx('fileName', id)),
            contentType: file.contentType,
            size: file.bytes.length,
          });
        }
      } catch (error) {
        for (const { key } of documents) if (key !== undefined) await bucket.delete(key);
        throw error;
      }
      const doc: VerificationDoc = {
        _id: new ObjectId(),
        landlordUserId,
        kind: 'documents',
        status: 'submitted',
        documents,
        links: [],
        createdAt: now,
      };
      await all().insertOne(doc);
      return toRecord(doc);
    },

    createVisitRequest: async (
      landlordUserId: string,
      listingId: string,
      note: string,
      now: Date,
      preferredDay?: string,
    ): Promise<Verification> => {
      const _id = new ObjectId();
      const doc: VerificationDoc = {
        _id,
        landlordUserId,
        kind: 'visit',
        status: 'submitted',
        listingId,
        ...(preferredDay === undefined ? {} : { preferredDay }),
        note: await deps.cipher.encryptString(note, landlordUserId, ctx('note', _id.toHexString())),
        documents: [],
        links: [],
        createdAt: now,
      };
      await all().insertOne(doc);
      return toRecord(doc);
    },

    /** Records a decision once. Returns false if it was already decided. */
    decide: async (
      record: Verification,
      decision: {
        status: 'approved' | 'rejected';
        reason: string | undefined;
        reviewerId: string;
        now: Date;
        deleteAfter: Date;
      },
    ): Promise<boolean> => {
      const reason =
        decision.reason === undefined
          ? {}
          : {
              reason: await deps.cipher.encryptString(
                decision.reason,
                record.landlordUserId,
                ctx('reason', record.id),
              ),
            };
      const result = await all().updateOne(
        { _id: new ObjectId(record.id), status: 'submitted' },
        {
          $set: {
            status: decision.status,
            reviewerId: decision.reviewerId,
            decidedAt: decision.now,
            deleteAfter: decision.deleteAfter,
            ...reason,
          },
        },
      );
      return result.modifiedCount === 1;
    },

    createLink: async (
      id: string,
      documentId: string,
      adminId: string,
      now: Date,
      expiresAt: Date,
    ): Promise<string | null> => {
      if (!ObjectId.isValid(id)) return null;
      const _id = new ObjectId(id);
      const { token, hash } = generateToken();
      await all().updateOne({ _id }, { $pull: { links: { expiresAt: { $lte: now } } } });
      const result = await all().updateOne(
        { _id, documents: { $elemMatch: { id: documentId, key: { $exists: true } } } },
        { $push: { links: { hash, documentId, adminId, expiresAt } } },
      );
      return result.modifiedCount === 1 ? token : null;
    },

    /** Uses up the link in the same step as checking it, then decrypts the file. */
    openLink: async (
      id: string,
      documentId: string,
      adminId: string,
      token: string,
      now: Date,
    ): Promise<{ bytes: Buffer; contentType: string } | null> => {
      if (!ObjectId.isValid(id)) return null;
      const match = { hash: hashToken(token), documentId, adminId, expiresAt: { $gt: now } };
      const doc = await all().findOneAndUpdate(
        { _id: new ObjectId(id), links: { $elemMatch: match } },
        { $pull: { links: { hash: match.hash } } },
      );
      const file = doc?.documents.find((entry) => entry.id === documentId);
      if (file?.key === undefined) return null;
      const sealed = await deps.storage.privateBucket.get(file.key);
      return {
        bytes: await deps.blobs.decrypt(sealed, ctx('document', file.id)),
        contentType: file.contentType,
      };
    },

    /** Deletes files whose time is up (NFR-L3). Returns how many were removed. */
    deleteExpired: async (now: Date): Promise<number> => {
      let count = 0;
      const due = all().find({
        deleteAfter: { $lte: now },
        'documents.key': { $exists: true },
      });
      for await (const doc of due) {
        for (const file of doc.documents) {
          if (file.key === undefined) continue;
          await deps.storage.privateBucket.delete(file.key);
          await all().updateOne(
            { _id: doc._id, 'documents.id': file.id },
            {
              $set: { 'documents.$.deletedAt': now, links: [] },
              $unset: { 'documents.$.key': '', 'documents.$.name': '' },
            },
          );
          count += 1;
        }
      }
      return count;
    },

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(VERIFICATIONS_COLLECTION);
      await collection.createIndex({ status: 1, createdAt: 1 }, { name: 'status_created' });
      await collection.createIndex({ landlordUserId: 1, kind: 1 }, { name: 'by_landlord' });
      await collection.createIndex({ deleteAfter: 1 }, { name: 'delete_after' });
    },
  };
}

export type VerificationRepository = ReturnType<typeof createVerificationRepository>;
