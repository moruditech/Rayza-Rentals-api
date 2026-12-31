import { ObjectId, type Collection, type Db } from 'mongodb';
import { AppError, type UserRole } from '../../../shared/index.js';
import type { StaffRole } from '../../../shared/index.js';
import {
  nameMatchesQuery,
  type BlindIndex,
  type FieldCipher,
  type NameTokenIndex,
} from '../../../platform/crypto/ciphers.js';

export const USERS_COLLECTION = 'users';

export type UserStatus = 'pending_email' | 'active' | 'deleted' | 'invited' | 'disabled';

interface UserDoc {
  _id: ObjectId;
  role: UserRole;
  status: UserStatus;
  /** Administrators only. Absent on accounts made before roles: those are super administrators. */
  staffRole?: StaffRole;
  /** Personal fields are stored only as ciphertext (D-24). */
  fullName: Buffer;
  email: Buffer;
  mobile?: Buffer;
  whatsappNumber?: Buffer;
  /** Blind indexes: exact lookup and one account per email and per mobile (Implementation Plan 8.4). */
  emailIdx: Buffer;
  mobileIdx?: Buffer;
  /** Name tokens for admin partial search (Implementation Plan 8.5). */
  nameIdx: Buffer[];
  /** A new address waiting to be confirmed. */
  pendingEmail?: Buffer;
  passwordHash: string;
  passwordChangedAt?: Date;
  emailVerifiedAt?: Date;
  /** The person turned on a code by email at sign-in. */
  twoStep?: boolean;
  /** Absent until an invited person accepts. */
  consents?: { termsVersion: string; privacyVersion: string; acceptedAt: Date };
  /** Recovery email changes made by an administrator (FR-A8). */
  emailChanges?: Array<{ at: Date; adminId: string; method: string; reason: Buffer }>;
  createdAt: Date;
  updatedAt: Date;
}

/** The non-personal view of a user, used for sign-in decisions. */
export interface UserRecord {
  id: string;
  role: UserRole;
  status: UserStatus;
  /** Null for landlords. */
  staffRole: StaffRole | null;
  passwordHash: string;
  emailVerifiedAt: Date | undefined;
  twoStep: boolean;
}

export interface UserProfile {
  fullName: string;
  email: string;
  mobile: string | null;
  whatsappNumber: string | null;
}

export interface NewUser {
  role: UserRole;
  fullName: string;
  email: string;
  mobile?: string | undefined;
  whatsappNumber?: string | undefined;
  passwordHash: string;
  consents?: { termsVersion: string; privacyVersion: string; acceptedAt: Date };
  emailVerified: boolean;
  /** Made by someone else: the person still has to set a password from the emailed link. */
  invited?: boolean;
  staffRole?: StaffRole;
}

export interface ProfileChanges {
  fullName?: string | undefined;
  mobile?: string | undefined;
  /** null removes it. */
  whatsappNumber?: string | null | undefined;
}

export class DuplicateUserError extends Error {
  constructor(readonly field: 'email' | 'mobile') {
    super(`A user with this ${field} already exists`);
    this.name = 'DuplicateUserError';
  }
}

export interface UserRepository {
  create(user: NewUser, now: Date): Promise<string>;
  findByEmail(email: string): Promise<UserRecord | null>;
  findByMobile(e164: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  listStaff(): Promise<UserRecord[]>;
  setStaff(
    id: string,
    changes: { staffRole?: StaffRole | undefined; status?: UserStatus | undefined },
    now: Date,
  ): Promise<void>;
  /** An invited person set a password: the address is theirs and the account works. */
  acceptInvite(
    id: string,
    passwordHash: string,
    consents: NewUser['consents'],
    now: Date,
  ): Promise<void>;
  /** Landlord accounts made by staff before this time and still not accepted. */
  listInvitedLandlords(createdBefore: Date): Promise<string[]>;
  listActiveIdsByRole(role: UserRole): Promise<string[]>;
  /** Landlords whose name matches, at most 20 (Implementation Plan 8.5). */
  searchByName(query: string): Promise<string[]>;
  /** Decrypts the personal fields. Fails if the user's data key was destroyed. */
  loadProfile(id: string): Promise<UserProfile>;
  markEmailVerified(id: string, now: Date): Promise<void>;
  setPassword(id: string, passwordHash: string, now: Date): Promise<void>;
  updateProfile(id: string, changes: ProfileChanges, now: Date): Promise<void>;
  setTwoStep(id: string, on: boolean, now: Date): Promise<void>;
  /** The account waits for the new address to be confirmed. */
  changeEmail(
    id: string,
    email: string,
    change: { adminId: string; method: string; reason: string },
    now: Date,
  ): Promise<void>;
  setPendingEmail(id: string, email: string, now: Date): Promise<void>;
  /** Makes the waiting address the account's address. False if none is waiting. */
  confirmPendingEmail(id: string, now: Date): Promise<boolean>;
  /** For an account nobody has signed in to yet. */
  setEmail(id: string, email: string, now: Date): Promise<void>;
  remove(id: string): Promise<void>;
  reindex(): Promise<number>;
  /** Removes Contact Admin requests made with this account's number. Returns their ids. */
  contactRequestsOf(
    id: string,
    requests: { removeByMobileIndex(mobileIdx: Buffer): Promise<string[]> },
  ): Promise<string[]>;
  ensureIndexes(db: Db): Promise<void>;
}

interface Deps {
  getDb: () => Db;
  cipher: FieldCipher;
  blindIndex: BlindIndex;
  nameIndex: NameTokenIndex;
}

function duplicateField(error: unknown): 'email' | 'mobile' | null {
  const err = error as { code?: unknown; keyPattern?: Record<string, unknown> };
  if (err.code !== 11000) return null;
  if (err.keyPattern?.['emailIdx'] !== undefined) return 'email';
  if (err.keyPattern?.['mobileIdx'] !== undefined) return 'mobile';
  return null;
}

export function createUserRepository(deps: Deps): UserRepository {
  const users = (): Collection<UserDoc> => deps.getDb().collection<UserDoc>(USERS_COLLECTION);
  const ctx = (field: string, id: ObjectId) => ({
    collection: USERS_COLLECTION,
    field,
    docId: id.toHexString(),
  });
  const encrypt = (value: string, id: ObjectId, field: string): Promise<Buffer> =>
    deps.cipher.encryptString(value, id.toHexString(), ctx(field, id));

  const toRecord = (doc: UserDoc): UserRecord => ({
    id: doc._id.toHexString(),
    role: doc.role,
    status: doc.status,
    staffRole: doc.role === 'admin' ? (doc.staffRole ?? 'super_admin') : null,
    passwordHash: doc.passwordHash,
    emailVerifiedAt: doc.emailVerifiedAt,
    twoStep: doc.twoStep === true,
  });

  const findOneByIdx = async (
    filter: Partial<Pick<UserDoc, 'emailIdx' | 'mobileIdx'>>,
  ): Promise<UserRecord | null> => {
    const doc = await users().findOne(filter);
    return doc === null ? null : toRecord(doc);
  };

  return {
    create: async (user, now) => {
      const id = new ObjectId(); // known before encrypting: part of the authenticated context
      const [fullName, email, mobile, whatsapp] = await Promise.all([
        encrypt(user.fullName, id, 'fullName'),
        encrypt(user.email, id, 'email'),
        user.mobile === undefined ? Promise.resolve(undefined) : encrypt(user.mobile, id, 'mobile'),
        user.whatsappNumber === undefined
          ? Promise.resolve(undefined)
          : encrypt(user.whatsappNumber, id, 'whatsappNumber'),
      ]);
      const doc: UserDoc = {
        _id: id,
        role: user.role,
        status: user.invited ? 'invited' : user.emailVerified ? 'active' : 'pending_email',
        ...(user.staffRole === undefined ? {} : { staffRole: user.staffRole }),
        fullName,
        email,
        ...(mobile === undefined ? {} : { mobile }),
        ...(whatsapp === undefined ? {} : { whatsappNumber: whatsapp }),
        emailIdx: deps.blindIndex.email(user.email),
        ...(user.mobile === undefined ? {} : { mobileIdx: deps.blindIndex.mobile(user.mobile) }),
        nameIdx: deps.nameIndex.available ? deps.nameIndex.tokensForWrite(user.fullName) : [],
        passwordHash: user.passwordHash,
        passwordChangedAt: now,
        ...(user.emailVerified ? { emailVerifiedAt: now } : {}),
        ...(user.consents === undefined ? {} : { consents: user.consents }),
        createdAt: now,
        updatedAt: now,
      };
      try {
        await users().insertOne(doc);
      } catch (error) {
        const field = duplicateField(error);
        if (field !== null) throw new DuplicateUserError(field);
        throw error;
      }
      return id.toHexString();
    },

    findByEmail: (email) => findOneByIdx({ emailIdx: deps.blindIndex.email(email) }),
    findByMobile: (e164) => findOneByIdx({ mobileIdx: deps.blindIndex.mobile(e164) }),

    listStaff: async () => (await users().find({ role: 'admin' }).toArray()).map(toRecord),

    setStaff: async (id, changes, now) => {
      await users().updateOne(
        { _id: new ObjectId(id), role: 'admin' },
        {
          $set: {
            updatedAt: now,
            ...(changes.staffRole === undefined ? {} : { staffRole: changes.staffRole }),
            ...(changes.status === undefined ? {} : { status: changes.status }),
          },
        },
      );
    },

    acceptInvite: async (id, passwordHash, consents, now) => {
      await users().updateOne(
        { _id: new ObjectId(id), status: 'invited' },
        {
          $set: {
            status: 'active',
            passwordHash,
            passwordChangedAt: now,
            emailVerifiedAt: now,
            updatedAt: now,
            ...(consents === undefined ? {} : { consents }),
          },
        },
      );
    },

    listInvitedLandlords: async (createdBefore) =>
      (
        await users()
          .find(
            { role: 'landlord', status: 'invited', createdAt: { $lte: createdBefore } },
            { projection: { _id: 1 } },
          )
          .limit(200)
          .toArray()
      ).map((doc) => doc._id.toHexString()),

    listActiveIdsByRole: async (role) => {
      const docs = await users()
        .find({ role, status: 'active' }, { projection: { _id: 1 } })
        .toArray();
      return docs.map((doc) => doc._id.toHexString());
    },

    searchByName: async (query) => {
      if (!deps.nameIndex.available) throw new AppError('FEATURE_UNAVAILABLE');
      const search = deps.nameIndex.queryFor(query);
      if (search === null) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { q: ['Type at least 3 letters of one name.'] },
        });
      }
      const candidates = await users()
        .find(
          { role: 'landlord', nameIdx: { $all: search.tokens } },
          { projection: { fullName: 1 } },
        )
        .limit(50)
        .toArray();
      const matches: string[] = [];
      for (const doc of candidates) {
        const name = await deps.cipher.decryptString(doc.fullName, ctx('fullName', doc._id));
        // Removes the false matches that token truncation allows.
        if (nameMatchesQuery(name, search.words)) matches.push(doc._id.toHexString());
      }
      return matches.slice(0, 20);
    },

    findById: async (id) => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await users().findOne({ _id: new ObjectId(id) });
      return doc === null ? null : toRecord(doc);
    },

    loadProfile: async (id) => {
      const objectId = new ObjectId(id);
      const doc = await users().findOne({ _id: objectId });
      if (doc === null) throw new Error('User not found');
      const [fullName, email, mobile, whatsappNumber] = await Promise.all([
        deps.cipher.decryptString(doc.fullName, ctx('fullName', objectId)),
        deps.cipher.decryptString(doc.email, ctx('email', objectId)),
        doc.mobile === undefined
          ? Promise.resolve(null)
          : deps.cipher.decryptString(doc.mobile, ctx('mobile', objectId)),
        doc.whatsappNumber === undefined
          ? Promise.resolve(null)
          : deps.cipher.decryptString(doc.whatsappNumber, ctx('whatsappNumber', objectId)),
      ]);
      return { fullName, email, mobile, whatsappNumber };
    },

    markEmailVerified: async (id, now) => {
      await users().updateOne(
        { _id: new ObjectId(id), status: { $ne: 'deleted' } },
        { $set: { status: 'active', emailVerifiedAt: now, updatedAt: now } },
      );
    },

    setPassword: async (id, passwordHash, now) => {
      await users().updateOne(
        { _id: new ObjectId(id) },
        { $set: { passwordHash, passwordChangedAt: now, updatedAt: now } },
      );
    },

    updateProfile: async (id, changes, now) => {
      const objectId = new ObjectId(id);
      const set: Partial<UserDoc> = { updatedAt: now };
      const unset: Record<string, ''> = {};

      if (changes.fullName !== undefined) {
        set.fullName = await encrypt(changes.fullName, objectId, 'fullName');
        set.nameIdx = deps.nameIndex.available
          ? deps.nameIndex.tokensForWrite(changes.fullName)
          : [];
      }
      if (changes.mobile !== undefined) {
        set.mobile = await encrypt(changes.mobile, objectId, 'mobile');
        set.mobileIdx = deps.blindIndex.mobile(changes.mobile);
      }
      if (changes.whatsappNumber === null) unset['whatsappNumber'] = '';
      else if (changes.whatsappNumber !== undefined) {
        set.whatsappNumber = await encrypt(changes.whatsappNumber, objectId, 'whatsappNumber');
      }

      try {
        await users().updateOne(
          { _id: objectId },
          { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
        );
      } catch (error) {
        const field = duplicateField(error);
        if (field !== null) throw new DuplicateUserError(field);
        throw error;
      }
    },

    setTwoStep: async (id, on, now) => {
      await users().updateOne({ _id: new ObjectId(id) }, { $set: { twoStep: on, updatedAt: now } });
    },

    changeEmail: async (id, email, change, now) => {
      const objectId = new ObjectId(id);
      const entry = {
        at: now,
        adminId: change.adminId,
        method: change.method,
        reason: await encrypt(change.reason, objectId, 'emailChangeReason'),
      };
      try {
        await users().updateOne(
          { _id: objectId },
          {
            $set: {
              email: await encrypt(email, objectId, 'email'),
              emailIdx: deps.blindIndex.email(email),
              status: 'pending_email',
              updatedAt: now,
            },
            $unset: { pendingEmail: '' },
            $push: { emailChanges: entry },
          },
        );
      } catch (error) {
        const field = duplicateField(error);
        if (field !== null) throw new DuplicateUserError(field);
        throw error;
      }
    },

    setPendingEmail: async (id, email, now) => {
      const objectId = new ObjectId(id);
      await users().updateOne(
        { _id: objectId },
        { $set: { pendingEmail: await encrypt(email, objectId, 'pendingEmail'), updatedAt: now } },
      );
    },

    confirmPendingEmail: async (id, now) => {
      const objectId = new ObjectId(id);
      const doc = await users().findOne({ _id: objectId });
      if (doc?.pendingEmail === undefined) return false;
      const email = await deps.cipher.decryptString(
        doc.pendingEmail,
        ctx('pendingEmail', objectId),
      );
      try {
        await users().updateOne(
          { _id: objectId },
          {
            $set: {
              email: await encrypt(email, objectId, 'email'),
              emailIdx: deps.blindIndex.email(email),
              emailVerifiedAt: now,
              updatedAt: now,
            },
            $unset: { pendingEmail: '' },
          },
        );
      } catch (error) {
        const field = duplicateField(error);
        if (field !== null) throw new DuplicateUserError(field);
        throw error;
      }
      return true;
    },

    setEmail: async (id, email, now) => {
      const objectId = new ObjectId(id);
      try {
        await users().updateOne(
          { _id: objectId },
          {
            $set: {
              email: await encrypt(email, objectId, 'email'),
              emailIdx: deps.blindIndex.email(email),
              updatedAt: now,
            },
            $unset: { pendingEmail: '' },
          },
        );
      } catch (error) {
        const field = duplicateField(error);
        if (field !== null) throw new DuplicateUserError(field);
        throw error;
      }
    },

    contactRequestsOf: async (id, requests) => {
      const doc = await users().findOne({ _id: new ObjectId(id) });
      // The stored index works even though the number itself can no longer be read.
      return doc?.mobileIdx === undefined ? [] : requests.removeByMobileIndex(doc.mobileIdx);
    },

    reindex: async () => {
      let count = 0;
      for await (const doc of users().find({})) {
        const read = (value: Buffer, field: string) =>
          deps.cipher.decryptString(value, ctx(field, doc._id));
        const [email, fullName] = await Promise.all([
          read(doc.email, 'email'),
          read(doc.fullName, 'fullName'),
        ]);
        await users().updateOne(
          { _id: doc._id },
          {
            $set: {
              emailIdx: deps.blindIndex.email(email),
              nameIdx: deps.nameIndex.tokensForWrite(fullName),
              ...(doc.mobile === undefined
                ? {}
                : { mobileIdx: deps.blindIndex.mobile(await read(doc.mobile, 'mobile')) }),
            },
          },
        );
        count += 1;
      }
      return count;
    },

    remove: async (id) => {
      await users().deleteOne({ _id: new ObjectId(id) });
    },

    ensureIndexes: async (db) => {
      const collection = db.collection(USERS_COLLECTION);
      // One account per email and per mobile. Partial, so users without a mobile (admins) do not collide.
      await collection.createIndex(
        { emailIdx: 1 },
        {
          unique: true,
          partialFilterExpression: { emailIdx: { $exists: true } },
          name: 'email_unique',
        },
      );
      await collection.createIndex(
        { mobileIdx: 1 },
        {
          unique: true,
          partialFilterExpression: { mobileIdx: { $exists: true } },
          name: 'mobile_unique',
        },
      );
      await collection.createIndex({ nameIdx: 1 }, { name: 'name_tokens' });
      await collection.createIndex({ role: 1, status: 1 }, { name: 'role_status' });
    },
  };
}
