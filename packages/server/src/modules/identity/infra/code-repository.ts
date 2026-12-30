import type { Collection, Db } from 'mongodb';
import type { UserRole } from '../../../shared/index.js';

export const LOGIN_CODES_COLLECTION = 'loginCodes';

export type CodePurpose = 'login' | 'enable';

/** A sign-in, or a change, waiting for its emailed code. Only hashes are stored. */
export interface CodeRecord {
  /** SHA-256 hash of the challenge the browser holds. */
  id: string;
  userId: string;
  role: UserRole;
  purpose: CodePurpose;
  codeHash: string;
  /** "Keep me signed in", remembered for after the code. */
  persistent: boolean;
  sentAt: Date;
  expiresAt: Date;
  attempts: number;
}

interface CodeDoc extends Omit<CodeRecord, 'id'> {
  _id: string;
}

export interface CodeRepository {
  /** Replaces any earlier challenge of the same user and purpose. */
  create(record: CodeRecord): Promise<void>;
  find(id: string): Promise<CodeRecord | null>;
  /** A new code; the old one stops working. The wrong-code count carries over. */
  replaceCode(id: string, codeHash: string, sentAt: Date, expiresAt: Date): Promise<void>;
  /** Returns the number of wrong codes so far. */
  addAttempt(id: string): Promise<number>;
  /** Uses the code up. True once only, and only for the right code. */
  consume(id: string, codeHash: string): Promise<boolean>;
  delete(id: string): Promise<void>;
  deleteAllForUser(userId: string): Promise<void>;
  ensureIndexes(db: Db): Promise<void>;
}

export function createCodeRepository(getDb: () => Db): CodeRepository {
  const codes = (): Collection<CodeDoc> => getDb().collection<CodeDoc>(LOGIN_CODES_COLLECTION);
  return {
    create: async ({ id, ...rest }) => {
      await codes().deleteMany({ userId: rest.userId, purpose: rest.purpose });
      await codes().insertOne({ _id: id, ...rest });
    },
    find: async (id) => {
      const doc = await codes().findOne({ _id: id });
      if (doc === null) return null;
      const { _id, ...rest } = doc;
      return { id: _id, ...rest };
    },
    replaceCode: async (id, codeHash, sentAt, expiresAt) => {
      await codes().updateOne({ _id: id }, { $set: { codeHash, sentAt, expiresAt } });
    },
    addAttempt: async (id) => {
      const doc = await codes().findOneAndUpdate(
        { _id: id },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' },
      );
      return doc?.attempts ?? Number.MAX_SAFE_INTEGER;
    },
    consume: async (id, codeHash) =>
      (await codes().deleteOne({ _id: id, codeHash })).deletedCount === 1,
    delete: async (id) => {
      await codes().deleteOne({ _id: id });
    },
    deleteAllForUser: async (userId) => {
      await codes().deleteMany({ userId });
    },
    ensureIndexes: async (db) => {
      const collection = db.collection(LOGIN_CODES_COLLECTION);
      await collection.createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'expires_ttl' },
      );
      await collection.createIndex({ userId: 1 }, { name: 'by_user' });
    },
  };
}
