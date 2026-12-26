import { createHash } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { THROTTLE_WINDOW_MS } from '../domain/constants.js';
import type { ThrottleState } from '../domain/login-throttle.js';

export const THROTTLES_COLLECTION = 'loginThrottles';

interface ThrottleDoc {
  _id: string;
  failures: number;
  lastFailureAt: Date;
  expiresAt: Date;
}

/** Failed-attempt counters for the increasing sign-in delays. Keys are hashed: no account or address is stored. */
export interface ThrottleRepository {
  get(key: string): Promise<ThrottleState | null>;
  /** Adds one failure. Starts again at 1 if the last failure is older than the window. */
  recordFailure(key: string, now: Date): Promise<void>;
  clear(key: string): Promise<void>;
  ensureIndexes(db: Db): Promise<void>;
}

const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex');

export function createThrottleRepository(getDb: () => Db): ThrottleRepository {
  const throttles = (): Collection<ThrottleDoc> =>
    getDb().collection<ThrottleDoc>(THROTTLES_COLLECTION);

  return {
    get: async (key) => {
      const doc = await throttles().findOne({ _id: hashKey(key) });
      return doc === null ? null : { failures: doc.failures, lastFailureAt: doc.lastFailureAt };
    },

    recordFailure: async (key, now) => {
      const stale = {
        $lte: [{ $add: [{ $ifNull: ['$lastFailureAt', new Date(0)] }, THROTTLE_WINDOW_MS] }, now],
      };
      const update = [
        {
          $set: {
            failures: { $cond: [stale, 1, { $add: [{ $ifNull: ['$failures', 0] }, 1] }] },
            lastFailureAt: now,
            expiresAt: new Date(now.getTime() + THROTTLE_WINDOW_MS),
          },
        },
      ];
      try {
        await throttles().updateOne({ _id: hashKey(key) }, update, { upsert: true });
      } catch (error) {
        if ((error as { code?: unknown }).code !== 11000) throw error;
        await throttles().updateOne({ _id: hashKey(key) }, update, { upsert: true }); // lost a race to create it
      }
    },

    clear: async (key) => {
      await throttles().deleteOne({ _id: hashKey(key) });
    },

    ensureIndexes: async (db) => {
      await db
        .collection(THROTTLES_COLLECTION)
        .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expires_ttl' });
    },
  };
}
