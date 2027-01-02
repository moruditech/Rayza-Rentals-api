import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type { ReportKind, ReportReason } from '../../../shared/index.js';
import type { FieldCipher } from '../../../platform/crypto/ciphers.js';

export const REPORTS_COLLECTION = 'reports';

interface ReportDoc {
  _id: ObjectId;
  kind: ReportKind;
  listingId: string | null;
  landlordUserId: string;
  reason?: ReportReason;
  /** Free text from a visitor, encrypted with the reported landlord's key, so deletion destroys it too. */
  details?: Buffer;
  /** Daily pseudonym: one report or flag per visitor per room per day. */
  visitorHash?: string;
  photoId?: string;
  relatedListingId?: string;
  /** Set on the oldest open flag once the administrators have been told. */
  notified?: boolean;
  status: 'open' | 'resolved';
  resolution?: string;
  /** The administrator's reason, encrypted (FR-A3). */
  resolutionNote?: Buffer;
  handledBy?: string;
  createdAt: Date;
  resolvedAt?: Date;
}

export interface ReportRecord {
  id: string;
  kind: ReportKind;
  listingId: string | null;
  landlordUserId: string;
  reason: ReportReason | null;
  details: string;
  photoId: string | null;
  relatedListingId: string | null;
  createdAt: Date;
}

export interface NewReport {
  kind: ReportKind;
  listingId: string | null;
  landlordUserId: string;
  reason?: ReportReason | undefined;
  details?: string | undefined;
  visitorHash?: string | undefined;
  photoId?: string | undefined;
  relatedListingId?: string | undefined;
}

export interface Resolution {
  resolution: string;
  adminId: string | null;
  note: string;
}

const isDuplicate = (error: unknown): boolean => (error as { code?: unknown }).code === 11000;

export function createReportRepository(deps: { getDb: () => Db; cipher: FieldCipher }) {
  const reports = (): Collection<ReportDoc> =>
    deps.getDb().collection<ReportDoc>(REPORTS_COLLECTION);
  const ctx = (field: string, id: ObjectId) => ({
    collection: REPORTS_COLLECTION,
    field,
    docId: id.toHexString(),
  });

  async function toRecord(doc: ReportDoc): Promise<ReportRecord> {
    return {
      id: doc._id.toHexString(),
      kind: doc.kind,
      listingId: doc.listingId,
      landlordUserId: doc.landlordUserId,
      reason: doc.reason ?? null,
      details:
        doc.details === undefined
          ? ''
          : await deps.cipher.decryptString(doc.details, ctx('details', doc._id)),
      photoId: doc.photoId ?? null,
      relatedListingId: doc.relatedListingId ?? null,
      createdAt: doc.createdAt,
    };
  }

  async function resolve(filter: Filter<ReportDoc>, outcome: Resolution, now: Date): Promise<void> {
    const open = await reports()
      .find({ ...filter, status: 'open' })
      .toArray();
    for (const doc of open) {
      const resolutionNote =
        outcome.note === ''
          ? undefined
          : await deps.cipher.encryptString(
              outcome.note,
              doc.landlordUserId,
              ctx('resolutionNote', doc._id),
            );
      await reports().updateOne(
        { _id: doc._id, status: 'open' },
        {
          $set: {
            status: 'resolved',
            resolution: outcome.resolution,
            resolvedAt: now,
            ...(outcome.adminId === null ? {} : { handledBy: outcome.adminId }),
            ...(resolutionNote === undefined ? {} : { resolutionNote }),
          },
        },
      );
    }
  }

  return {
    /** Returns false if the same visitor, photo or open match is already recorded. */
    add: async (input: NewReport, now: Date): Promise<boolean> => {
      const id = new ObjectId();
      const { details, reason, visitorHash, photoId, relatedListingId, ...base } = input;
      // One open match per room is enough for the administrator to look at it.
      if (base.kind === 'blocklist' || base.kind === 'reused_photo') {
        const same = await reports().findOne({
          kind: base.kind,
          landlordUserId: base.landlordUserId,
          listingId: base.listingId,
          status: 'open',
        });
        if (same !== null) return false;
      }
      try {
        await reports().insertOne({
          ...base,
          _id: id,
          status: 'open',
          createdAt: now,
          ...(reason === undefined ? {} : { reason }),
          ...(visitorHash === undefined ? {} : { visitorHash }),
          ...(photoId === undefined ? {} : { photoId }),
          ...(relatedListingId === undefined ? {} : { relatedListingId }),
          ...(details === undefined || details === ''
            ? {}
            : {
                details: await deps.cipher.encryptString(
                  details,
                  base.landlordUserId,
                  ctx('details', id),
                ),
              }),
        });
        return true;
      } catch (error) {
        if (isDuplicate(error)) return false;
        throw error;
      }
    },

    countOpenFlags: (listingId: string): Promise<number> =>
      reports().countDocuments({ listingId, kind: 'unavailable', status: 'open' }),

    countOpenScams: (listingId: string): Promise<number> =>
      reports().countDocuments({ listingId, reason: 'suspected_scam', status: 'open' }),

    /**
     * Marks the oldest open flag. Returns false if it was already marked, so concurrent flags
     * produce one notification.
     */
    markFlagsNotified: async (listingId: string): Promise<boolean> => {
      const before = await reports().findOneAndUpdate(
        { listingId, kind: 'unavailable', status: 'open' },
        { $set: { notified: true } },
        { sort: { createdAt: 1, _id: 1 }, returnDocument: 'before' },
      );
      return before !== null && before.notified !== true;
    },

    /** Oldest first, so the 48 hour target is met (SM-3). */
    listOpen: async (): Promise<ReportRecord[]> => {
      const docs = await reports()
        .find({ status: 'open' })
        .sort({ createdAt: 1, _id: 1 })
        .limit(100)
        .toArray();
      return Promise.all(docs.map(toRecord));
    },

    findOpen: async (id: string): Promise<ReportRecord | null> => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await reports().findOne({ _id: new ObjectId(id), status: 'open' });
      return doc === null ? null : toRecord(doc);
    },

    resolveOne: (id: string, outcome: Resolution, now: Date) =>
      resolve({ _id: new ObjectId(id) }, outcome, now),
    resolveForListing: (
      listingId: string,
      kind: ReportKind | null,
      outcome: Resolution,
      now: Date,
    ) => resolve({ listingId, ...(kind === null ? {} : { kind }) }, outcome, now),

    summary: async (overdueBefore: Date) => {
      const [open, overdue, total] = await Promise.all([
        reports().countDocuments({ status: 'open' }),
        reports().countDocuments({ status: 'open', createdAt: { $lt: overdueBefore } }),
        reports().countDocuments({}),
      ]);
      return { open, overdue, total };
    },

    removeAllForLandlord: async (landlordUserId: string): Promise<void> => {
      await reports().deleteMany({ landlordUserId });
    },

    ensureIndexes: async (db: Db): Promise<void> => {
      const collection = db.collection(REPORTS_COLLECTION);
      // Resolved reports are deleted after a year.
      await collection.createIndex(
        { resolvedAt: 1 },
        { expireAfterSeconds: 365 * 86_400, name: 'resolved_ttl' },
      );
      await collection.createIndex({ status: 1, createdAt: 1 }, { name: 'queue' });
      await collection.createIndex({ listingId: 1, kind: 1, status: 1 }, { name: 'by_listing' });
      await collection.createIndex(
        { listingId: 1, kind: 1, visitorHash: 1 },
        {
          unique: true,
          partialFilterExpression: { visitorHash: { $exists: true } },
          name: 'one_per_visitor',
        },
      );
      await collection.createIndex(
        { listingId: 1, photoId: 1 },
        {
          unique: true,
          partialFilterExpression: { photoId: { $exists: true } },
          name: 'one_per_photo',
        },
      );
    },
  };
}

export type ReportRepository = ReturnType<typeof createReportRepository>;
