import type { Collection, Db } from 'mongodb';

export const CHECKS_COLLECTION = 'availabilityChecks';

export interface Check {
  /** SHA-256 hash of the token (NFR-S7). */
  _id: string;
  listingId: string;
  landlordUserId: string;
  /** The expiry date the landlord was asked about. A link for an older date no longer works. */
  listingExpiresAt: Date;
  daysBefore: number;
  sentAt: Date;
  response?: 'available' | 'rented';
  respondedAt?: Date;
}

export function createCheckRepository(getDb: () => Db) {
  const checks = (): Collection<Check> => getDb().collection<Check>(CHECKS_COLLECTION);
  return {
    /** False if this reminder was already claimed for this expiry date. */
    claim: async (check: Check): Promise<boolean> => {
      try {
        await checks().insertOne(check);
        return true;
      } catch (error) {
        if ((error as { code?: unknown }).code === 11000) return false;
        throw error;
      }
    },
    release: async (hash: string): Promise<void> => {
      await checks().deleteOne({ _id: hash });
    },
    findUnanswered: (hash: string, now: Date): Promise<Check | null> =>
      checks().findOne({
        _id: hash,
        respondedAt: { $exists: false },
        listingExpiresAt: { $gt: now },
      }),
    /** Uses the link up. Succeeds once. */
    answer: async (hash: string, response: 'available' | 'rented', now: Date): Promise<boolean> =>
      (
        await checks().updateOne(
          { _id: hash, respondedAt: { $exists: false } },
          { $set: { response, respondedAt: now } },
        )
      ).modifiedCount === 1,
    removeAllForLandlord: async (landlordUserId: string): Promise<void> => {
      await checks().deleteMany({ landlordUserId });
    },
    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(CHECKS_COLLECTION);
      await collection.createIndex(
        { listingId: 1, listingExpiresAt: 1, daysBefore: 1 },
        { unique: true, name: 'one_reminder' },
      );
      // Kept 30 days after the room's expiry, for SM-2 questions.
      await collection.createIndex(
        { listingExpiresAt: 1 },
        { expireAfterSeconds: 30 * 86_400, name: 'old_checks_ttl' },
      );
    },
  };
}

export type CheckRepository = ReturnType<typeof createCheckRepository>;
