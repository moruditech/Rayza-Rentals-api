import type { Collection, Db } from 'mongodb';

export const EVENTS_COLLECTION = 'events';
/** Events are kept 90 days (DR-5). */
export const EVENT_RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;

export type EventType = 'view' | 'contact_whatsapp' | 'contact_call';

export interface AnalyticsEvent {
  listingId: string;
  landlordUserId: string;
  type: EventType;
  /** Pseudonymised visitor: never an address (Implementation Plan 8.7). */
  visitor: string;
  source: 'search' | 'link' | 'none';
  at: Date;
}

interface EventDoc extends AnalyticsEvent {
  /** TTL field: the database removes the event at this time (DR-5). */
  expiresAt: Date;
}

export const DAILY_STATS_COLLECTION = 'listingStatsDaily';

export function createEventRepository(getDb: () => Db) {
  const events = (): Collection<EventDoc> => getDb().collection<EventDoc>(EVENTS_COLLECTION);
  return {
    insertMany: async (batch: AnalyticsEvent[]): Promise<void> => {
      if (batch.length === 0) return;
      await events().insertMany(
        batch.map((event) => ({
          ...event,
          expiresAt: new Date(event.at.getTime() + EVENT_RETENTION_DAYS * DAY_MS),
        })),
        { ordered: false },
      );
    },

    /** Counts per room and type since a date, for a landlord's own rooms (FR-L9). */
    countsSince: async (
      listingIds: string[],
      since: Date,
    ): Promise<Array<{ listingId: string; type: EventType; count: number }>> => {
      if (listingIds.length === 0) return [];
      const rows = await events()
        .aggregate<{ _id: { listingId: string; type: EventType }; count: number }>([
          { $match: { listingId: { $in: listingIds }, at: { $gte: since } } },
          { $group: { _id: { listingId: '$listingId', type: '$type' }, count: { $sum: 1 } } },
        ])
        .toArray();
      return rows.map((row) => ({ ...row._id, count: row.count }));
    },

    /** Adds up one period into one row per room and day. Running it again gives the same rows. */
    rollUp: async (day: string, from: Date, to: Date): Promise<number> => {
      const rows = await events()
        .aggregate<{ _id: string; owner: string; views: number; contacts: number }>([
          { $match: { at: { $gte: from, $lt: to } } },
          {
            $group: {
              _id: '$listingId',
              owner: { $first: '$landlordUserId' },
              views: { $sum: { $cond: [{ $eq: ['$type', 'view'] }, 1, 0] } },
              contacts: { $sum: { $cond: [{ $eq: ['$type', 'view'] }, 0, 1] } },
            },
          },
        ])
        .toArray();
      for (const row of rows) {
        await getDb()
          .collection(DAILY_STATS_COLLECTION)
          .updateOne(
            { listingId: row._id, date: day },
            { $set: { landlordUserId: row.owner, views: row.views, contacts: row.contacts } },
            { upsert: true },
          );
      }
      return rows.length;
    },

    /**
     * All-time counts: the daily roll-up up to two days ago, plus the raw events since. The split is
     * before the newest day the nightly job may not have written yet, so nothing is counted twice.
     */
    lifetime: async (
      listingIds: string[],
      splitDate: string,
      splitAt: Date,
    ): Promise<Map<string, { views: number; contacts: number }>> => {
      const totals = new Map<string, { views: number; contacts: number }>();
      if (listingIds.length === 0) return totals;
      const [rolled, recent] = await Promise.all([
        getDb()
          .collection(DAILY_STATS_COLLECTION)
          .aggregate<{ _id: string; views: number; contacts: number }>([
            { $match: { listingId: { $in: listingIds }, date: { $lt: splitDate } } },
            {
              $group: {
                _id: '$listingId',
                views: { $sum: '$views' },
                contacts: { $sum: '$contacts' },
              },
            },
          ])
          .toArray(),
        events()
          .aggregate<{ _id: string; views: number; contacts: number }>([
            { $match: { listingId: { $in: listingIds }, at: { $gte: splitAt } } },
            {
              $group: {
                _id: '$listingId',
                views: { $sum: { $cond: [{ $eq: ['$type', 'view'] }, 1, 0] } },
                contacts: { $sum: { $cond: [{ $eq: ['$type', 'view'] }, 0, 1] } },
              },
            },
          ])
          .toArray(),
      ]);
      for (const row of [...rolled, ...recent]) {
        const sum = totals.get(row._id) ?? { views: 0, contacts: 0 };
        totals.set(row._id, {
          views: sum.views + row.views,
          contacts: sum.contacts + row.contacts,
        });
      }
      return totals;
    },

    dailySince: async (
      since: Date,
    ): Promise<Array<{ date: string; views: number; contacts: number }>> => {
      const rows = await events()
        .aggregate<{ _id: string; views: number; contacts: number }>([
          { $match: { at: { $gte: since } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$at', timezone: '+02:00' } },
              views: { $sum: { $cond: [{ $eq: ['$type', 'view'] }, 1, 0] } },
              contacts: { $sum: { $cond: [{ $eq: ['$type', 'view'] }, 0, 1] } },
            },
          },
        ])
        .toArray();
      return rows.map(({ _id, views, contacts }) => ({ date: _id, views, contacts }));
    },

    totalsSince: async (since: Date): Promise<{ views: number; contacts: number }> => {
      const [views, contacts] = await Promise.all([
        events().countDocuments({ type: 'view', at: { $gte: since } }),
        events().countDocuments({ type: { $ne: 'view' }, at: { $gte: since } }),
      ]);
      return { views, contacts };
    },

    removeAllForLandlord: async (landlordUserId: string): Promise<void> => {
      await events().deleteMany({ landlordUserId });
      await getDb().collection(DAILY_STATS_COLLECTION).deleteMany({ landlordUserId });
    },

    ensureIndexes: async (db: Db): Promise<void> => {
      await db
        .collection(DAILY_STATS_COLLECTION)
        .createIndex({ listingId: 1, date: 1 }, { unique: true, name: 'listing_date' });
      const collection = db.collection(EVENTS_COLLECTION);
      await collection.createIndex({ expiresAt: 1 }, { name: 'ttl', expireAfterSeconds: 0 });
      await collection.createIndex({ listingId: 1, at: -1 }, { name: 'by_listing' });
    },
  };
}

export type EventRepository = ReturnType<typeof createEventRepository>;
