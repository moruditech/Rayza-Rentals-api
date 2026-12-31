import type { Collection, Db } from 'mongodb';

export const EMAIL_VERIFICATION_COLLECTION = 'emailVerificationTokens';
export const EMAIL_CHANGE_COLLECTION = 'emailChangeTokens';
export const INVITE_COLLECTION = 'inviteTokens';
export const PASSWORD_RESET_COLLECTION = 'passwordResetTokens';

interface TokenDoc {
  /** SHA-256 hash of the token. The token itself is never stored (NFR-S7). */
  _id: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt?: Date;
}

/** Single-use, expiring, hashed tokens for email verification and password reset (NFR-S7). */
export interface TokenRepository {
  /** Stores a new token and invalidates every earlier token of that user (SDD 4.6, step 3). */
  issue(userId: string, tokenHash: string, now: Date, expiresAt: Date): Promise<void>;
  /** The user a valid, unused, unexpired token belongs to. Does not use it up. */
  peek(tokenHash: string, now: Date): Promise<string | null>;
  /** Uses the token up. Succeeds once: a second call, or an expired token, returns null. */
  consume(tokenHash: string, now: Date): Promise<string | null>;
  deleteAllForUser(userId: string): Promise<void>;
  ensureIndexes(db: Db): Promise<void>;
}

export function createTokenRepository(getDb: () => Db, collectionName: string): TokenRepository {
  const tokens = (): Collection<TokenDoc> => getDb().collection<TokenDoc>(collectionName);
  return {
    issue: async (userId, tokenHash, now, expiresAt) => {
      await tokens().deleteMany({ userId });
      await tokens().insertOne({ _id: tokenHash, userId, createdAt: now, expiresAt });
    },

    peek: async (tokenHash, now) => {
      const doc = await tokens().findOne({
        _id: tokenHash,
        usedAt: { $exists: false },
        expiresAt: { $gt: now },
      });
      return doc?.userId ?? null;
    },

    consume: async (tokenHash, now) => {
      // One atomic step: two requests with the same token cannot both succeed.
      const doc = await tokens().findOneAndUpdate(
        { _id: tokenHash, usedAt: { $exists: false }, expiresAt: { $gt: now } },
        { $set: { usedAt: now } },
        { returnDocument: 'after' },
      );
      return doc?.userId ?? null;
    },

    deleteAllForUser: async (userId) => {
      await tokens().deleteMany({ userId });
    },

    ensureIndexes: async (db) => {
      const collection = db.collection(collectionName);
      await collection.createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'expires_ttl' },
      );
      await collection.createIndex({ userId: 1 }, { name: 'by_user' });
    },
  };
}
