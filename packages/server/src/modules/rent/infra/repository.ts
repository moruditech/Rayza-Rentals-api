import { ObjectId, type Collection, type Db } from 'mongodb';
import type { FieldCipher } from '../../../platform/crypto/field-cipher.js';
import type { PaymentDto, TenantCreate } from '../../../shared/index.js';

export const TENANCIES_COLLECTION = 'tenancies';

/** Everything about the tenant is sealed together with the landlord's key. */
export interface TenancyData extends TenantCreate {
  addedOn: string;
  /** Rent before each change, oldest first: months before `before` were charged `rentCents`. */
  earlierRents: Array<{ before: string; rentCents: number }>;
  /** How many receipt numbers have been used. A deleted payment's number is not used again. */
  issued: number;
  payments: StoredPayment[];
}

/** Payments recorded before receipts could be checked have no code or printed names yet. */
export type StoredPayment = Omit<PaymentDto, 'code' | 'landlord' | 'room' | 'changedOn'> &
  Partial<Pick<PaymentDto, 'code' | 'landlord' | 'room'>> & { changedOn?: string | null };

export interface Tenancy {
  id: string;
  listingId: string;
  version: number;
  data: TenancyData;
}

interface TenancyDoc {
  _id: ObjectId;
  listingId: string;
  landlordUserId: string;
  data: Buffer;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export function createTenancyRepository(deps: { getDb: () => Db; cipher: FieldCipher }) {
  const tenancies = (): Collection<TenancyDoc> =>
    deps.getDb().collection<TenancyDoc>(TENANCIES_COLLECTION);
  const ctx = (id: ObjectId) => ({
    collection: TENANCIES_COLLECTION,
    field: 'data',
    docId: id.toHexString(),
  });
  const open = async (doc: TenancyDoc): Promise<Tenancy> => ({
    id: doc._id.toHexString(),
    listingId: doc.listingId,
    version: doc.version,
    data: await deps.cipher.decryptJson<TenancyData>(doc.data, ctx(doc._id)),
  });

  return {
    find: async (landlordUserId: string, listingId: string): Promise<Tenancy | null> => {
      const doc = await tenancies().findOne({ landlordUserId, listingId });
      return doc === null ? null : open(doc);
    },

    list: async (landlordUserId: string): Promise<Tenancy[]> =>
      Promise.all((await tenancies().find({ landlordUserId }).toArray()).map(open)),

    /** False if the room already has a tenant. */
    insert: async (
      landlordUserId: string,
      listingId: string,
      data: TenancyData,
      now: Date,
    ): Promise<boolean> => {
      const id = new ObjectId();
      try {
        await tenancies().insertOne({
          _id: id,
          listingId,
          landlordUserId,
          data: await deps.cipher.encryptJson(data, landlordUserId, ctx(id)),
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
        return true;
      } catch (error) {
        if ((error as { code?: unknown }).code === 11000) return false;
        throw error;
      }
    },

    /** False if the record changed since it was read. */
    save: async (
      landlordUserId: string,
      tenancy: Tenancy,
      data: TenancyData,
      now: Date,
    ): Promise<boolean> => {
      const id = new ObjectId(tenancy.id);
      const result = await tenancies().updateOne(
        { _id: id, landlordUserId, version: tenancy.version },
        {
          $set: {
            data: await deps.cipher.encryptJson(data, landlordUserId, ctx(id)),
            version: tenancy.version + 1,
            updatedAt: now,
          },
        },
      );
      return result.modifiedCount === 1;
    },

    remove: async (landlordUserId: string, listingId: string): Promise<boolean> =>
      (await tenancies().deleteOne({ landlordUserId, listingId })).deletedCount === 1,

    removeForLandlord: async (landlordUserId: string): Promise<void> => {
      await tenancies().deleteMany({ landlordUserId });
    },

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(TENANCIES_COLLECTION);
      await collection.createIndex({ listingId: 1 }, { unique: true, name: 'one_tenant_per_room' });
      await collection.createIndex({ landlordUserId: 1 }, { name: 'by_landlord' });
    },
  };
}

export type TenancyRepository = ReturnType<typeof createTenancyRepository>;
