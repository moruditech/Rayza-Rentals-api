import type { Collection, Db } from 'mongodb';
import type { UserRole } from '../../../shared/index.js';

export const SESSIONS_COLLECTION = 'sessions';

/** Sessions are server-side. The token is only in the cookie; the database holds its SHA-256 hash (SDD 4.5). */
export interface SessionRecord {
  /** SHA-256 hash of the session token. */
  id: string;
  userId: string;
  role: UserRole;
  persistent: boolean;
  /** Admins: true after the second factor. */
  mfaVerified: boolean;
  createdAt: Date;
  expiresAt: Date;
  /** Time of the latest request. Kept for administrator sessions only. */
  lastSeenAt?: Date;
}

interface SessionDoc extends Omit<SessionRecord, 'id'> {
  _id: string;
}

export interface SessionRepository {
  create(session: SessionRecord): Promise<void>;
  find(id: string): Promise<SessionRecord | null>;
  delete(id: string): Promise<void>;
  touch(id: string, at: Date): Promise<void>;
  /** Ends every session of a user, for example after a password reset. */
  deleteAllForUser(userId: string): Promise<number>;
  ensureIndexes(db: Db): Promise<void>;
}

export function createSessionRepository(getDb: () => Db): SessionRepository {
  const sessions = (): Collection<SessionDoc> =>
    getDb().collection<SessionDoc>(SESSIONS_COLLECTION);
  return {
    create: async ({ id, ...rest }) => {
      await sessions().insertOne({ _id: id, ...rest });
    },
    find: async (id) => {
      const doc = await sessions().findOne({ _id: id });
      if (doc === null) return null;
      const { _id, ...rest } = doc;
      return { id: _id, ...rest };
    },
    delete: async (id) => {
      await sessions().deleteOne({ _id: id });
    },
    touch: async (id, at) => {
      await sessions().updateOne({ _id: id }, { $set: { lastSeenAt: at } });
    },
    deleteAllForUser: async (userId) => (await sessions().deleteMany({ userId })).deletedCount,
    ensureIndexes: async (db) => {
      const collection = db.collection(SESSIONS_COLLECTION);
      // Sessions disappear by themselves at expiry (DR-6).
      await collection.createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'expires_ttl' },
      );
      await collection.createIndex({ userId: 1 }, { name: 'by_user' });
    },
  };
}
