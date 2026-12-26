import { ObjectId, type Collection, type Db } from 'mongodb';
import type { VerificationTier } from '../../../shared/index.js';
import type { FieldCipher, NameTokenIndex } from '../../../platform/crypto/ciphers.js';

export const PROFILES_COLLECTION = 'landlordProfiles';

export type LandlordStatus = 'active' | 'suspended';

interface ProfileDoc {
  _id: ObjectId;
  userId: string;
  /** Personal fields are stored only as ciphertext (D-24). */
  displayName: Buffer;
  nameIdx: Buffer[];
  mobile?: Buffer;
  whatsappNumber?: Buffer;
  tier: VerificationTier;
  status: LandlordStatus;
  suspensionReason?: Buffer;
  createdAt: Date;
  updatedAt: Date;
}

export interface LandlordProfile {
  id: string;
  userId: string;
  displayName: string;
  tier: VerificationTier;
  status: LandlordStatus;
}

export interface LandlordContact {
  mobile: string | null;
  whatsappNumber: string | null;
}

export interface NewProfile {
  userId: string;
  displayName: string;
  mobile?: string | undefined;
  whatsappNumber?: string | undefined;
}

export interface ProfileRepository {
  /** Creates the profile if the user has none. Returns the existing one otherwise. */
  ensure(profile: NewProfile, now: Date): Promise<LandlordProfile>;
  find(userId: string): Promise<LandlordProfile | null>;
  /** Only the tier, without decrypting anything. */
  findTier(userId: string): Promise<{ tier: VerificationTier; status: LandlordStatus } | null>;
  getContact(userId: string): Promise<LandlordContact | null>;
  setDisplayName(userId: string, displayName: string, now: Date): Promise<boolean>;
  setContact(
    userId: string,
    contact: { mobile?: string | undefined; whatsappNumber?: string | null | undefined },
    now: Date,
  ): Promise<boolean>;
  /** Returns the previous tier, or null if there is no profile. */
  setTier(userId: string, tier: VerificationTier, now: Date): Promise<VerificationTier | null>;
  setStatus(
    userId: string,
    status: LandlordStatus,
    reason: string | null,
    now: Date,
  ): Promise<boolean>;
  remove(userId: string): Promise<void>;
  reindex(): Promise<number>;
  ensureIndexes(db: Db): Promise<void>;
}

const isDuplicateKey = (error: unknown): boolean => (error as { code?: unknown }).code === 11000;

export function createProfileRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
  nameIndex: NameTokenIndex;
}): ProfileRepository {
  const profiles = (): Collection<ProfileDoc> =>
    deps.getDb().collection<ProfileDoc>(PROFILES_COLLECTION);
  const ctx = (field: string, id: ObjectId) => ({
    collection: PROFILES_COLLECTION,
    field,
    docId: id.toHexString(),
  });

  async function toProfile(doc: ProfileDoc): Promise<LandlordProfile> {
    return {
      id: doc._id.toHexString(),
      userId: doc.userId,
      displayName: await deps.cipher.decryptString(doc.displayName, ctx('displayName', doc._id)),
      tier: doc.tier,
      status: doc.status,
    };
  }

  const find = async (userId: string): Promise<LandlordProfile | null> => {
    const doc = await profiles().findOne({ userId });
    return doc === null ? null : toProfile(doc);
  };

  return {
    ensure: async (input, now) => {
      const existing = await find(input.userId);
      if (existing !== null) return existing;

      const id = new ObjectId();
      const encrypt = (value: string, field: string) =>
        deps.cipher.encryptString(value, input.userId, ctx(field, id));
      const doc: ProfileDoc = {
        _id: id,
        userId: input.userId,
        displayName: await encrypt(input.displayName, 'displayName'),
        nameIdx: deps.nameIndex.available ? deps.nameIndex.tokensForWrite(input.displayName) : [],
        ...(input.mobile === undefined ? {} : { mobile: await encrypt(input.mobile, 'mobile') }),
        ...(input.whatsappNumber === undefined
          ? {}
          : { whatsappNumber: await encrypt(input.whatsappNumber, 'whatsappNumber') }),
        tier: 'registered',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      try {
        await profiles().insertOne(doc);
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        const winner = await find(input.userId); // created by a concurrent request
        if (winner === null) throw error;
        return winner;
      }
      return toProfile(doc);
    },

    find,

    findTier: async (userId) => {
      const doc = await profiles().findOne({ userId }, { projection: { tier: 1, status: 1 } });
      return doc === null ? null : { tier: doc.tier, status: doc.status };
    },

    getContact: async (userId) => {
      const doc = await profiles().findOne({ userId });
      if (doc === null) return null;
      return {
        mobile:
          doc.mobile === undefined
            ? null
            : await deps.cipher.decryptString(doc.mobile, ctx('mobile', doc._id)),
        whatsappNumber:
          doc.whatsappNumber === undefined
            ? null
            : await deps.cipher.decryptString(doc.whatsappNumber, ctx('whatsappNumber', doc._id)),
      };
    },

    setDisplayName: async (userId, displayName, now) => {
      const doc = await profiles().findOne({ userId }, { projection: { _id: 1 } });
      if (doc === null) return false;
      await profiles().updateOne(
        { _id: doc._id },
        {
          $set: {
            displayName: await deps.cipher.encryptString(
              displayName,
              userId,
              ctx('displayName', doc._id),
            ),
            nameIdx: deps.nameIndex.available ? deps.nameIndex.tokensForWrite(displayName) : [],
            updatedAt: now,
          },
        },
      );
      return true;
    },

    setContact: async (userId, contact, now) => {
      const doc = await profiles().findOne({ userId }, { projection: { _id: 1 } });
      if (doc === null) return false;
      const set: Partial<ProfileDoc> = { updatedAt: now };
      const unset: Record<string, ''> = {};
      if (contact.mobile !== undefined)
        set.mobile = await deps.cipher.encryptString(
          contact.mobile,
          userId,
          ctx('mobile', doc._id),
        );
      if (contact.whatsappNumber === null) unset['whatsappNumber'] = '';
      else if (contact.whatsappNumber !== undefined) {
        set.whatsappNumber = await deps.cipher.encryptString(
          contact.whatsappNumber,
          userId,
          ctx('whatsappNumber', doc._id),
        );
      }
      await profiles().updateOne(
        { _id: doc._id },
        { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
      );
      return true;
    },

    setTier: async (userId, tier, now) => {
      const before = await profiles().findOneAndUpdate(
        { userId },
        { $set: { tier, updatedAt: now } },
        { returnDocument: 'before' },
      );
      return before === null ? null : before.tier;
    },

    setStatus: async (userId, status, reason, now) => {
      const doc = await profiles().findOne({ userId }, { projection: { _id: 1 } });
      if (doc === null) return false;
      await profiles().updateOne(
        { _id: doc._id },
        reason === null
          ? { $set: { status, updatedAt: now }, $unset: { suspensionReason: '' } }
          : {
              $set: {
                status,
                updatedAt: now,
                suspensionReason: await deps.cipher.encryptString(
                  reason,
                  userId,
                  ctx('suspensionReason', doc._id),
                ),
              },
            },
      );
      return true;
    },

    reindex: async () => {
      let count = 0;
      for await (const doc of profiles().find({})) {
        const name = await deps.cipher.decryptString(doc.displayName, ctx('displayName', doc._id));
        await profiles().updateOne(
          { _id: doc._id },
          { $set: { nameIdx: deps.nameIndex.tokensForWrite(name) } },
        );
        count += 1;
      }
      return count;
    },

    remove: async (userId) => {
      await profiles().deleteOne({ userId });
    },

    ensureIndexes: async (db) => {
      const collection = db.collection(PROFILES_COLLECTION);
      await collection.createIndex({ userId: 1 }, { unique: true, name: 'user_unique' });
      await collection.createIndex({ nameIdx: 1 }, { name: 'name_tokens' });
      await collection.createIndex({ tier: 1, status: 1 }, { name: 'tier_status' });
    },
  };
}
