import { ObjectId, type Collection, type Db } from 'mongodb';
import type { BlindIndex, FieldCipher, NameTokenIndex } from '../../../platform/crypto/ciphers.js';

export const CONTACT_ADMIN_COLLECTION = 'contactAdminRequests';

interface ContactRequestDoc {
  _id: ObjectId;
  /** Personal fields are stored only as ciphertext (D-24). */
  name: Buffer;
  mobile: Buffer;
  message: Buffer;
  mobileIdx: Buffer | null;
  nameIdx: Buffer[];
  status: 'open' | 'closed';
  createdAt: Date;
  closedAt?: Date;
}

/**
 * Contact Admin requests from landlords who lost access to their email (D-02, FR-L11).
 * Each request gets its own data key, so deleting the key deletes the request (NFR-L4).
 */
export function createContactAdminRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
  blindIndex: BlindIndex;
  nameIndex: NameTokenIndex;
}) {
  const requests = (): Collection<ContactRequestDoc> =>
    deps.getDb().collection<ContactRequestDoc>(CONTACT_ADMIN_COLLECTION);
  return {
    create: async (
      input: { name: string; mobile: string; message: string },
      now: Date,
    ): Promise<string> => {
      const _id = new ObjectId();
      const owner = _id.toHexString();
      const ctx = (field: string) => ({
        collection: CONTACT_ADMIN_COLLECTION,
        field,
        docId: owner,
      });
      await requests().insertOne({
        _id,
        name: await deps.cipher.encryptString(input.name, owner, ctx('name')),
        mobile: await deps.cipher.encryptString(input.mobile, owner, ctx('mobile')),
        message: await deps.cipher.encryptString(input.message, owner, ctx('message')),
        mobileIdx: deps.blindIndex.available ? deps.blindIndex.mobile(input.mobile) : null,
        nameIdx: deps.nameIndex.available ? deps.nameIndex.tokensForWrite(input.name) : [],
        status: 'open',
        createdAt: now,
      });
      return owner;
    },

    /** Open requests, oldest first, decrypted for the administrator. */
    listOpen: async () => {
      const docs = await requests()
        .find({ status: 'open' })
        .sort({ createdAt: 1 })
        .limit(50)
        .toArray();
      return Promise.all(
        docs.map(async (doc) => {
          const id = doc._id.toHexString();
          const read = (value: Buffer, field: string) =>
            deps.cipher.decryptString(value, {
              collection: CONTACT_ADMIN_COLLECTION,
              field,
              docId: id,
            });
          return {
            id,
            name: await read(doc.name, 'name'),
            mobile: await read(doc.mobile, 'mobile'),
            message: await read(doc.message, 'message'),
            createdAt: doc.createdAt.toISOString(),
          };
        }),
      );
    },

    /** Removes requests past their retention period and returns their ids. */
    removeExpired: async (closedBefore: Date, createdBefore: Date): Promise<string[]> => {
      const found = await requests()
        .find(
          {
            $or: [
              { status: 'closed', closedAt: { $lt: closedBefore } },
              // Closed before closing dates were kept.
              {
                status: 'closed',
                closedAt: { $exists: false },
                createdAt: { $lt: closedBefore },
              },
              { createdAt: { $lt: createdBefore } },
            ],
          },
          { projection: { _id: 1 } },
        )
        .toArray();
      await requests().deleteMany({ _id: { $in: found.map((doc) => doc._id) } });
      return found.map((doc) => doc._id.toHexString());
    },

    close: async (id: string, now: Date): Promise<boolean> =>
      (
        await requests().updateOne(
          { _id: new ObjectId(id), status: 'open' },
          { $set: { status: 'closed', closedAt: now } },
        )
      ).modifiedCount === 1,

    /** Removes every request made with this number and returns their ids, so their keys can be destroyed. */
    removeByMobileIndex: async (mobileIdx: Buffer): Promise<string[]> => {
      const found = await requests()
        .find({ mobileIdx }, { projection: { _id: 1 } })
        .toArray();
      await requests().deleteMany({ mobileIdx });
      return found.map((doc) => doc._id.toHexString());
    },

    /** Every request made with this number, open or closed, for a data export. */
    findByMobile: async (mobile: string) => {
      const docs = await requests()
        .find({ mobileIdx: deps.blindIndex.mobile(mobile) })
        .toArray();
      return Promise.all(
        docs.map(async (doc) => {
          const id = doc._id.toHexString();
          const read = (value: Buffer, field: string) =>
            deps.cipher.decryptString(value, {
              collection: CONTACT_ADMIN_COLLECTION,
              field,
              docId: id,
            });
          return {
            name: await read(doc.name, 'name'),
            mobile: await read(doc.mobile, 'mobile'),
            message: await read(doc.message, 'message'),
            createdAt: doc.createdAt.toISOString(),
          };
        }),
      );
    },

    reindex: async (): Promise<number> => {
      let count = 0;
      for await (const doc of requests().find({})) {
        const read = (value: Buffer, field: string) =>
          deps.cipher.decryptString(value, {
            collection: CONTACT_ADMIN_COLLECTION,
            field,
            docId: doc._id.toHexString(),
          });
        await requests().updateOne(
          { _id: doc._id },
          {
            $set: {
              mobileIdx: deps.blindIndex.mobile(await read(doc.mobile, 'mobile')),
              nameIdx: deps.nameIndex.tokensForWrite(await read(doc.name, 'name')),
            },
          },
        );
        count += 1;
      }
      return count;
    },

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(CONTACT_ADMIN_COLLECTION);
      await collection.createIndex({ status: 1, createdAt: 1 }, { name: 'status_created' });
      await collection.createIndex({ mobileIdx: 1 }, { name: 'by_mobile', sparse: true });
    },
  };
}

export type ContactAdminRepository = ReturnType<typeof createContactAdminRepository>;
