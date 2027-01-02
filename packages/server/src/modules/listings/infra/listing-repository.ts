import type { SearchRow } from '../domain/search.js';
import { ObjectId, type Collection, type Db, type Filter, type UpdateFilter } from 'mongodb';
import type {
  Inclusion,
  ListingStatus,
  ListingTerms,
  RoomType,
  SharingArrangement,
  VerificationTier,
} from '../../../shared/index.js';
import type { FieldCipher } from '../../../platform/crypto/ciphers.js';

export const LISTINGS_COLLECTION = 'listings';

export interface PhotoRecord {
  id: string;
  thumbKey: string;
  displayKey: string;
  width: number;
  height: number;
  /** Perceptual hash, for the reused-photo check (FR-A6). */
  phash: string;
  addedAt: Date;
}

interface ListingDoc {
  _id: ObjectId;
  slug: string;
  landlordUserId: string;
  propertyId: ObjectId;
  areaId: ObjectId;
  /** Public, copied from the property so a card needs no lookup. */
  areaName: string;
  townName: string;
  status: ListingStatus;
  roomType?: RoomType;
  /** Money is whole cents (DR-1). */
  rentCents?: number;
  depositCents?: number;
  inclusions: Inclusion[];
  /** Absent on rooms saved before it existed. */
  otherInclusions?: string[];
  sharing?: SharingArrangement;
  occupants?: number;
  rules: string[];
  description: string;
  terms: ListingTerms;
  /** YYYY-MM-DD. */
  availableFrom?: string;
  photos: PhotoRecord[];
  /** The landlord's tier, copied here so public queries need one collection (D-01). */
  tier: VerificationTier;
  /** Encrypted landlord display name for the listing card. */
  cardName: Buffer;
  /** Encrypted { mobile, whatsappNumber } the contact buttons use. Refreshed when the landlord's numbers change (D-09). */
  contact: Buffer;
  expiresAt?: Date;
  lastConfirmedAvailableAt?: Date;
  /** When the room last went live. Search lists newest first. */
  publishedAt?: Date;
  /** Key of the 1200 by 630 share image in the public bucket (FR-T6). */
  shareImageKey?: string;
  visited?: boolean;
  /** The day of the inspection that earned the badge. */
  visitedAt?: Date;
  /** Set while the landlord is suspended: hidden from the public, whatever the status (FR-A3). */
  landlordSuspended?: boolean;
  /** The administrator's reason for a rejection or change request (FR-L5). */
  reviewNote?: string;
  /** Numbers or property details changed while rented, so relisting goes to review. */
  reviewOnRelist?: boolean;
  /** Coming soon: the date a rented room will be free, as YYYY-MM-DD. */
  freeFrom?: string;
  submittedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  /** Soft deletion (DR-4). */
  deletedAt?: Date;
  /** What tenants keep seeing while changes to a published room wait for review. */
  approved?: ApprovedDoc;
  /** Set while such changes wait. The status does not change, so the room stays live. */
  changesSubmittedAt?: Date;
  /** When the images of a removed room were deleted. Their hashes stay. */
  photosPurgedAt?: Date;
}

/** The values an administrator last approved, of the fields that need review. */
interface ApprovedDoc {
  propertyId: ObjectId;
  areaId: ObjectId;
  areaName: string;
  townName: string;
  rentCents?: number;
  photos: PhotoRecord[];
  visited: boolean;
  publicLocation: { lat: number; lng: number } | null;
  /** Encrypted ApprovedPrivate. */
  private: Buffer;
}

export interface ApprovedRecord {
  propertyId: string;
  areaId: string;
  areaName: string;
  townName: string;
  rentCents: number | null;
  photos: PhotoRecord[];
  visited: boolean;
  publicLocation: { lat: number; lng: number } | null;
}

export interface ApprovedPrivate {
  mobile: string | null;
  whatsappNumber: string | null;
  exactAddress: string;
}

export interface ListingRecord {
  id: string;
  slug: string;
  landlordUserId: string;
  propertyId: string;
  areaId: string;
  areaName: string;
  townName: string;
  status: ListingStatus;
  roomType: RoomType | null;
  rentCents: number | null;
  depositCents: number | null;
  inclusions: Inclusion[];
  otherInclusions: string[];
  sharing: SharingArrangement | null;
  occupants: number | null;
  rules: string[];
  description: string;
  terms: ListingTerms;
  availableFrom: string | null;
  photos: PhotoRecord[];
  tier: VerificationTier;
  /** True once a visit to this room is recorded (D-16). Set by verification in Phase 7. */
  visited: boolean;
  visitedAt: Date | null;
  expiresAt: Date | null;
  lastConfirmedAvailableAt: Date | null;
  publishedAt: Date | null;
  shareImageKey: string | null;
  reviewNote: string | null;
  reviewOnRelist: boolean;
  freeFrom: string | null;
  createdAt: Date;
  updatedAt: Date;
  approved: ApprovedRecord | null;
  changesSubmittedAt: Date | null;
}

export interface NewListing {
  slug: string;
  landlordUserId: string;
  propertyId: string;
  areaId: string;
  areaName: string;
  townName: string;
  tier: VerificationTier;
  cardName: string;
  contact: { mobile: string | null; whatsappNumber: string | null };
}

/** Fields a landlord can set on a draft. Undefined means "leave as it is". */
export interface ListingFields {
  propertyId?: string;
  areaId?: string;
  areaName?: string;
  townName?: string;
  roomType?: RoomType;
  rentCents?: number;
  depositCents?: number;
  inclusions?: Inclusion[];
  otherInclusions?: string[];
  sharing?: SharingArrangement;
  occupants?: number;
  rules?: string[];
  description?: string;
  terms?: ListingTerms;
  availableFrom?: string;
}

export interface StatusChange {
  status: ListingStatus;
  set?: Partial<ListingFields> & {
    reviewNote?: string | null;
    submittedAt?: Date;
    expiresAt?: Date;
    publishedAt?: Date;
    lastConfirmedAvailableAt?: Date;
    reviewOnRelist?: boolean;
  };
  unset?: Array<'reviewNote' | 'expiresAt' | 'reviewOnRelist' | 'freeFrom' | 'changesSubmittedAt'>;
}

/** A listing that went back to review, with the status it had before. */
export interface ReturnedToReview {
  record: ListingRecord;
  from: ListingStatus;
}

export interface ListingRepository {
  insert(listing: NewListing, now: Date): Promise<ListingRecord>;
  findOwned(landlordUserId: string, id: string): Promise<ListingRecord | null>;
  listOwned(landlordUserId: string): Promise<ListingRecord[]>;
  /** Saves fields and, in the same step, changes the status. Fails (null) if the status is no longer one of `from`. */
  save(
    landlordUserId: string,
    id: string,
    from: readonly ListingStatus[],
    fields: ListingFields,
    change: StatusChange | null,
    now: Date,
  ): Promise<ListingRecord | null>;
  /** Adds a photo unless the listing already has `maxPhotos`. Also applies a status change in the same step. */
  addPhoto(
    landlordUserId: string,
    id: string,
    from: readonly ListingStatus[],
    photo: PhotoRecord,
    maxPhotos: number,
    change: StatusChange | null,
    now: Date,
  ): Promise<ListingRecord | null>;
  removePhoto(
    landlordUserId: string,
    id: string,
    from: readonly ListingStatus[],
    photoId: string,
    change: StatusChange | null,
    now: Date,
  ): Promise<{ record: ListingRecord; removed: PhotoRecord } | null>;
  setPhotoOrder(
    landlordUserId: string,
    id: string,
    from: readonly ListingStatus[],
    photos: PhotoRecord[],
    now: Date,
  ): Promise<ListingRecord | null>;
  softDelete(landlordUserId: string, id: string, now: Date): Promise<ListingRecord | null>;

  // Approved versions of published rooms.
  /** Keeps the current review fields as the approved ones, unless some are kept already or the room was never published. */
  keepApproved(
    id: string,
    property: { exactAddress: string; publicLocation: { lat: number; lng: number } | null },
  ): Promise<void>;
  readApprovedPrivate(id: string): Promise<ApprovedPrivate | null>;
  /** The numbers tenants are given: the approved ones while there are any. */
  readPublicContact(
    id: string,
  ): Promise<{ mobile: string | null; whatsappNumber: string | null } | null>;
  setChangesPending(id: string, now: Date): Promise<void>;
  setApprovedRent(id: string, rentCents: number): Promise<void>;
  clearApproved(id: string): Promise<void>;
  /** Approves waiting changes, only if the room is still the version the administrator saw. */
  approveChanges(id: string, seenUpdatedAt: Date, now: Date): Promise<ListingRecord | null>;
  /**
   * Puts the approved values back and records why. Numbers belong to the account, so a refused number stays on the
   * room but tenants keep the approved one.
   */
  rejectChanges(
    id: string,
    seenUpdatedAt: Date,
    reason: string,
    now: Date,
  ): Promise<ListingRecord | null>;
  /** Removed rooms whose images are still stored. */
  findRemovedBefore(before: Date): Promise<ListingRecord[]>;
  markPhotosPurged(id: string, now: Date): Promise<void>;

  /** Administrator views: oldest submission first. */
  listPending(): Promise<ListingRecord[]>;
  findById(id: string): Promise<ListingRecord | null>;
  /** Applies a decision only if the listing is still the version the administrator saw. */
  applyReview(
    id: string,
    seenUpdatedAt: Date,
    change: StatusChange,
    now: Date,
    /** The status the room must still have. Waiting for review unless said otherwise. */
    from?: ListingStatus,
  ): Promise<ListingRecord | null>;
  /** Gives the room the visited badge from a date, or takes it away with null. */
  setVisited(id: string, visitedAt: Date | null, now: Date): Promise<boolean>;
  /** Rooms that carry the badge. */
  visitedIds(): Promise<string[]>;

  /** Public reads (FR-T1 to FR-T3). Only rooms that pass the public rule are ever returned (D-01). */
  publicRows(now: Date): Promise<SearchRow[]>;
  /** The storage keys of every room photo that still exists. */
  photoKeys(): Promise<string[]>;
  /** Public rooms by ID, in the order given. A room that stopped being public is left out. */
  findPublicByIds(ids: readonly string[], now: Date): Promise<ListingRecord[]>;
  findPublicBySlug(slug: string, now: Date): Promise<ListingRecord | null>;
  /** A rented room, whose page stays open for the waiting list. */
  findRentedBySlug(slug: string): Promise<ListingRecord | null>;
  /** False unless the room is the landlord's and rented. A null date removes Coming soon. */
  setFreeFrom(
    landlordUserId: string,
    id: string,
    freeFrom: string | null,
    now: Date,
  ): Promise<ListingRecord | null>;
  /** Stores the share image key and returns the one it replaced, if any. */
  setShareImageKey(id: string, key: string): Promise<string | null>;
  idsOwnedBy(landlordUserId: string): Promise<string[]>;
  /** The encrypted contact snapshot and card name, decrypted, for the owner's review. */
  readSnapshot(id: string): Promise<{
    cardName: string;
    contact: { mobile: string | null; whatsappNumber: string | null };
  } | null>;

  // Moderation (FR-S3, FR-A3, FR-A6).
  findForModeration(id: string): Promise<(ListingRecord & { removed: boolean }) | null>;
  /** Changes the status only if it is still one of `from`. */
  transition(
    id: string,
    from: readonly ListingStatus[],
    to: ListingStatus,
    now: Date,
  ): Promise<ReturnedToReview | null>;
  adminSoftDelete(id: string, now: Date): Promise<boolean>;
  photoHashesExcept(landlordUserId: string): Promise<Array<{ listingId: string; phash: string }>>;

  // Freshness, landlord actions and deletion (FR-S1, FR-S2, NFR-L4).
  findActiveExpiring(after: Date, until: Date): Promise<ListingRecord[]>;
  findDueToExpire(now: Date): Promise<ListingRecord[]>;
  /** Pushes the expiry out, only if the room is still active with the expiry the landlord was asked about. */
  confirm(id: string, seenExpiresAt: Date, expiresAt: Date, now: Date): Promise<boolean>;
  setSuspendedForLandlord(landlordUserId: string, suspended: boolean, now: Date): Promise<void>;
  listActive(): Promise<ListingRecord[]>;
  countByStatus(): Promise<Partial<Record<ListingStatus, number>>>;
  /** Every listing of the landlord, including soft deleted ones. */
  allForLandlord(landlordUserId: string): Promise<ListingRecord[]>;
  removeAllForLandlord(landlordUserId: string): Promise<void>;

  // Reactions to other modules' events. All are safe to repeat (Architecture 3.3, Section 7.2).
  setTierForLandlord(landlordUserId: string, tier: VerificationTier, now: Date): Promise<number>;
  setCardNameForLandlord(landlordUserId: string, cardName: string, now: Date): Promise<number>;
  /** Replaces the contact snapshot on every listing of the landlord (D-09). */
  setContactForLandlord(
    landlordUserId: string,
    contact: { mobile: string | null; whatsappNumber: string | null },
    now: Date,
  ): Promise<void>;
  /** Rented rooms of a changed property are reviewed before they are listed again. */
  reviewRentedForProperty(landlordUserId: string, propertyId: string, now: Date): Promise<void>;
  /** Copies the landlord's current name, numbers and tier onto one listing (at submission). */
  refreshSnapshot(
    landlordUserId: string,
    id: string,
    snapshot: {
      cardName: string;
      contact: { mobile: string | null; whatsappNumber: string | null };
      tier: VerificationTier;
    },
    now: Date,
  ): Promise<void>;
  /** After a property moves to another area, its listings follow. */
  syncArea(
    landlordUserId: string,
    propertyId: string,
    area: { areaId: string; areaName: string; townName: string },
    now: Date,
  ): Promise<void>;
  ensureIndexes(db: Db): Promise<void>;
}

/** Who may appear in public: checked landlords only (D-01). */
const PUBLIC_TIERS: VerificationTier[] = ['documents_checked', 'visited'];

/** The date in South Africa, as YYYY-MM-DD. */
const sastDate = (now: Date): string =>
  new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);

/** What is true of every room the public may see (D-01). */
const shown = {
  tier: { $in: PUBLIC_TIERS },
  deletedAt: { $exists: false },
  landlordSuspended: { $ne: true },
} satisfies Filter<ListingDoc>;

/** Rooms a tenant can contact: live, or rented with a free-from date that has not passed. */
const publicFilter = (now: Date): Filter<ListingDoc> => ({
  ...shown,
  $or: [
    { status: 'active', expiresAt: { $gt: now } },
    // Numbers or details that changed while rented are not public until they are reviewed.
    { status: 'rented', freeFrom: { $gte: sastDate(now) }, reviewOnRelist: { $ne: true } },
  ],
});

export function createListingRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
}): ListingRepository {
  const listings = (): Collection<ListingDoc> =>
    deps.getDb().collection<ListingDoc>(LISTINGS_COLLECTION);
  const ctx = (field: string, id: ObjectId) => ({
    collection: LISTINGS_COLLECTION,
    field,
    docId: id.toHexString(),
  });

  const toRecord = (doc: ListingDoc): ListingRecord => ({
    id: doc._id.toHexString(),
    slug: doc.slug,
    landlordUserId: doc.landlordUserId,
    propertyId: doc.propertyId.toHexString(),
    areaId: doc.areaId.toHexString(),
    areaName: doc.areaName,
    townName: doc.townName,
    status: doc.status,
    roomType: doc.roomType ?? null,
    rentCents: doc.rentCents ?? null,
    depositCents: doc.depositCents ?? null,
    inclusions: doc.inclusions,
    otherInclusions: doc.otherInclusions ?? [],
    sharing: doc.sharing ?? null,
    occupants: doc.occupants ?? null,
    // Rooms saved before rules became a list hold one piece of text.
    rules: Array.isArray(doc.rules) ? doc.rules : [doc.rules].filter(Boolean),
    description: doc.description,
    terms: doc.terms,
    availableFrom: doc.availableFrom ?? null,
    photos: doc.photos,
    tier: doc.tier,
    visited: doc.visited ?? false,
    visitedAt: doc.visitedAt ?? null,
    expiresAt: doc.expiresAt ?? null,
    lastConfirmedAvailableAt: doc.lastConfirmedAvailableAt ?? null,
    publishedAt: doc.publishedAt ?? null,
    shareImageKey: doc.shareImageKey ?? null,
    reviewNote: doc.reviewNote ?? null,
    reviewOnRelist: doc.reviewOnRelist ?? false,
    freeFrom: doc.freeFrom ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    approved:
      doc.approved === undefined
        ? null
        : {
            propertyId: doc.approved.propertyId.toHexString(),
            areaId: doc.approved.areaId.toHexString(),
            areaName: doc.approved.areaName,
            townName: doc.approved.townName,
            rentCents: doc.approved.rentCents ?? null,
            photos: doc.approved.photos,
            visited: doc.approved.visited,
            publicLocation: doc.approved.publicLocation,
          },
    changesSubmittedAt: doc.changesSubmittedAt ?? null,
  });

  /** A room as tenants see it: approved values stand in for ones that wait for review. */
  const toPublicRecord = (doc: ListingDoc): ListingRecord => {
    const record = toRecord(doc);
    const { approved } = record;
    if (approved === null) return record;
    const { publicLocation: _location, ...values } = approved;
    return { ...record, ...values };
  };

  const ownedFilter = (
    landlordUserId: string,
    id: string,
    from?: readonly ListingStatus[],
  ): Filter<ListingDoc> => ({
    _id: new ObjectId(id),
    landlordUserId,
    deletedAt: { $exists: false },
    ...(from === undefined ? {} : { status: { $in: [...from] } }),
  });

  function fieldsToSet(fields: ListingFields): Partial<ListingDoc> {
    const set: Partial<ListingDoc> = {};
    if (fields.propertyId !== undefined) {
      set.propertyId = new ObjectId(fields.propertyId);
      set.visited = false; // a visit was to the old property (D-16)
    }
    if (fields.areaId !== undefined) set.areaId = new ObjectId(fields.areaId);
    for (const key of [
      'areaName',
      'townName',
      'roomType',
      'rentCents',
      'depositCents',
      'inclusions',
      'otherInclusions',
      'sharing',
      'occupants',
      'rules',
      'description',
      'terms',
      'availableFrom',
    ] as const) {
      const value = fields[key];
      if (value !== undefined) (set as Record<string, unknown>)[key] = value;
    }
    return set;
  }

  function buildUpdate(
    fields: ListingFields,
    change: StatusChange | null,
    now: Date,
    extra: UpdateFilter<ListingDoc> = {},
  ): UpdateFilter<ListingDoc> {
    const set: Record<string, unknown> = { ...fieldsToSet(fields), updatedAt: now };
    const unset: Record<string, ''> = {};
    if (change !== null) {
      set['status'] = change.status;
      const { set: more, unset: remove } = change;
      if (more?.reviewNote !== undefined && more.reviewNote !== null)
        set['reviewNote'] = more.reviewNote;
      if (more?.submittedAt !== undefined) set['submittedAt'] = more.submittedAt;
      if (more?.expiresAt !== undefined) set['expiresAt'] = more.expiresAt;
      if (more?.publishedAt !== undefined) set['publishedAt'] = more.publishedAt;
      if (more?.lastConfirmedAvailableAt !== undefined)
        set['lastConfirmedAvailableAt'] = more.lastConfirmedAvailableAt;
      if (more?.reviewOnRelist !== undefined) set['reviewOnRelist'] = more.reviewOnRelist;
      for (const field of remove ?? []) unset[field] = '';
    }
    return {
      ...extra,
      $set: { ...(extra.$set ?? {}), ...set },
      ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
    };
  }

  const updateOne = async (
    filter: Filter<ListingDoc>,
    update: UpdateFilter<ListingDoc>,
  ): Promise<ListingRecord | null> => {
    const doc = await listings().findOneAndUpdate(filter, update, { returnDocument: 'after' });
    return doc === null ? null : toRecord(doc);
  };

  return {
    insert: async (input, now) => {
      const id = new ObjectId();
      const owner = input.landlordUserId;
      const doc: ListingDoc = {
        _id: id,
        slug: input.slug,
        landlordUserId: owner,
        propertyId: new ObjectId(input.propertyId),
        areaId: new ObjectId(input.areaId),
        areaName: input.areaName,
        townName: input.townName,
        status: 'draft',
        inclusions: [],
        otherInclusions: [],
        rules: [],
        description: '',
        terms: {
          monthToMonth: false,
          weeklyPaymentAccepted: false,
          noPayslipRequired: false,
          shortStayAccepted: false,
        },
        photos: [],
        tier: input.tier,
        cardName: await deps.cipher.encryptString(input.cardName, owner, ctx('cardName', id)),
        contact: await deps.cipher.encryptJson(input.contact, owner, ctx('contact', id)),
        createdAt: now,
        updatedAt: now,
      };
      await listings().insertOne(doc);
      return toRecord(doc);
    },

    findOwned: async (landlordUserId, id) => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await listings().findOne(ownedFilter(landlordUserId, id));
      return doc === null ? null : toRecord(doc);
    },

    listOwned: async (landlordUserId) => {
      const docs = await listings()
        .find({ landlordUserId, deletedAt: { $exists: false } })
        .sort({ createdAt: -1, _id: -1 })
        .toArray();
      return docs.map(toRecord);
    },

    save: (landlordUserId, id, from, fields, change, now) => {
      if (!ObjectId.isValid(id)) return Promise.resolve(null);
      return updateOne(ownedFilter(landlordUserId, id, from), buildUpdate(fields, change, now));
    },

    addPhoto: (landlordUserId, id, from, photo, maxPhotos, change, now) => {
      if (!ObjectId.isValid(id)) return Promise.resolve(null);
      return updateOne(
        // The cap is part of the filter, so two uploads at once cannot go past it.
        {
          ...ownedFilter(landlordUserId, id, from),
          [`photos.${maxPhotos - 1}`]: { $exists: false },
        },
        buildUpdate({}, change, now, { $push: { photos: photo } }),
      );
    },

    removePhoto: async (landlordUserId, id, from, photoId, change, now) => {
      if (!ObjectId.isValid(id)) return null;
      const before = await listings().findOne(ownedFilter(landlordUserId, id, from));
      const removed = before?.photos.find((photo) => photo.id === photoId);
      if (before === null || removed === undefined) return null;
      const record = await updateOne(
        { ...ownedFilter(landlordUserId, id, from), 'photos.id': photoId },
        buildUpdate({}, change, now, { $pull: { photos: { id: photoId } } }),
      );
      return record === null ? null : { record, removed };
    },

    setPhotoOrder: (landlordUserId, id, from, photos, now) => {
      if (!ObjectId.isValid(id)) return Promise.resolve(null);
      return updateOne(ownedFilter(landlordUserId, id, from), { $set: { photos, updatedAt: now } });
    },

    softDelete: (landlordUserId, id, now) => {
      if (!ObjectId.isValid(id)) return Promise.resolve(null);
      return updateOne(ownedFilter(landlordUserId, id), {
        $set: { deletedAt: now, updatedAt: now },
      });
    },

    listPending: async () => {
      const docs = await listings()
        .find({
          $or: [{ status: 'pending_review' }, { changesSubmittedAt: { $exists: true } }],
          deletedAt: { $exists: false },
        })
        .limit(200)
        .toArray();
      // Oldest first, whichever way the room got here.
      const since = (doc: ListingDoc) =>
        (doc.changesSubmittedAt ?? doc.submittedAt ?? doc.createdAt).getTime();
      return docs
        .sort((a, b) => since(a) - since(b))
        .slice(0, 50)
        .map(toRecord);
    },

    findById: async (id) => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await listings().findOne({
        _id: new ObjectId(id),
        deletedAt: { $exists: false },
      });
      return doc === null ? null : toRecord(doc);
    },

    findForModeration: async (id) => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await listings().findOne({ _id: new ObjectId(id) });
      return doc === null ? null : { ...toRecord(doc), removed: doc.deletedAt !== undefined };
    },

    transition: async (id, from, to, now) => {
      if (!ObjectId.isValid(id)) return null;
      const before = await listings().findOneAndUpdate(
        { _id: new ObjectId(id), status: { $in: [...from] }, deletedAt: { $exists: false } },
        { $set: { status: to, updatedAt: now } },
        { returnDocument: 'before' },
      );
      if (before === null) return null;
      return { record: toRecord({ ...before, status: to, updatedAt: now }), from: before.status };
    },

    adminSoftDelete: async (id, now) => {
      if (!ObjectId.isValid(id)) return false;
      const result = await listings().updateOne(
        { _id: new ObjectId(id), deletedAt: { $exists: false } },
        { $set: { deletedAt: now, updatedAt: now } },
      );
      return result.modifiedCount === 1;
    },

    photoHashesExcept: async (landlordUserId) => {
      const docs = await listings()
        .find({ landlordUserId: { $ne: landlordUserId } }, { projection: { 'photos.phash': 1 } })
        .toArray();
      return docs.flatMap((doc) =>
        doc.photos.map((photo) => ({ listingId: doc._id.toHexString(), phash: photo.phash })),
      );
    },

    applyReview: (id, seenUpdatedAt, change, now, from = 'pending_review') =>
      updateOne(
        {
          _id: new ObjectId(id),
          status: from,
          updatedAt: seenUpdatedAt,
          deletedAt: { $exists: false },
        },
        buildUpdate({}, change, now),
      ),

    setVisited: async (id, visitedAt, now) => {
      if (!ObjectId.isValid(id)) return false;
      const _id = new ObjectId(id);
      const result = await listings().updateOne(
        { _id, deletedAt: { $exists: false } },
        visitedAt === null
          ? { $set: { visited: false, updatedAt: now }, $unset: { visitedAt: '' } }
          : { $set: { visited: true, visitedAt, updatedAt: now } },
      );
      // The visit counts for the approved version too, if it is the same property.
      await listings().updateOne(
        visitedAt === null
          ? { _id, approved: { $exists: true } }
          : { _id, $expr: { $eq: ['$approved.propertyId', '$propertyId'] } },
        { $set: { 'approved.visited': visitedAt !== null } },
      );
      return result.matchedCount === 1;
    },

    visitedIds: async () =>
      (
        await listings()
          .find({ visited: true, deletedAt: { $exists: false } }, { projection: { _id: 1 } })
          .toArray()
      ).map((doc) => doc._id.toHexString()),

    publicRows: async (now) =>
      (
        await listings()
          .find(publicFilter(now), {
            projection: {
              slug: 1,
              areaId: 1,
              rentCents: 1,
              roomType: 1,
              terms: 1,
              inclusions: 1,
              sharing: 1,
              status: 1,
              availableFrom: 1,
              freeFrom: 1,
              visited: 1,
              tier: 1,
              lastConfirmedAvailableAt: 1,
              publishedAt: 1,
              createdAt: 1,
              updatedAt: 1,
              approved: 1,
            },
          })
          .toArray()
      ).map((doc) => ({
        id: doc._id.toHexString(),
        slug: doc.slug,
        areaId: (doc.approved?.areaId ?? doc.areaId).toHexString(),
        rentCents: (doc.approved === undefined ? doc.rentCents : doc.approved.rentCents) ?? 0,
        roomType: doc.roomType ?? null,
        terms: doc.terms,
        utilities: doc.inclusions.includes('water') && doc.inclusions.includes('electricity'),
        privateRoom: doc.sharing === undefined ? null : doc.sharing === 'private_room',
        // A rented room shown as coming soon is free from its own date.
        availableFrom: (doc.status === 'rented' ? doc.freeFrom : doc.availableFrom) ?? null,
        visited: (doc.approved?.visited ?? doc.visited) === true || doc.tier === 'visited',
        confirmedAt: (doc.lastConfirmedAvailableAt ?? doc.publishedAt ?? doc.createdAt).getTime(),
        updatedAt: doc.updatedAt,
      })),

    photoKeys: async () => {
      const docs = await listings()
        .find(
          { photosPurgedAt: { $exists: false } },
          { projection: { photos: 1, 'approved.photos': 1 } },
        )
        .toArray();
      const keys = docs.flatMap((doc) =>
        [...(doc.photos ?? []), ...(doc.approved?.photos ?? [])].flatMap((photo) => [
          photo.thumbKey,
          photo.displayKey,
        ]),
      );
      return [...new Set(keys)];
    },

    findPublicByIds: async (ids, now) => {
      const docs = await listings()
        .find({ ...publicFilter(now), _id: { $in: ids.map((id) => new ObjectId(id)) } })
        .toArray();
      const byId = new Map<string, ListingRecord>(
        docs.map((doc) => [doc._id.toHexString(), toPublicRecord(doc)]),
      );
      return ids.flatMap((id) => byId.get(id) ?? []);
    },

    findPublicBySlug: async (slug, now) => {
      const doc = await listings().findOne({ slug, ...publicFilter(now) });
      return doc === null ? null : toPublicRecord(doc);
    },

    findRentedBySlug: async (slug) => {
      const doc = await listings().findOne({ slug, ...shown, status: 'rented' });
      return doc === null ? null : toPublicRecord(doc);
    },

    setFreeFrom: async (landlordUserId, id, freeFrom, now) => {
      if (!ObjectId.isValid(id)) return null;
      return updateOne(ownedFilter(landlordUserId, id, ['rented']), {
        $set: { updatedAt: now, ...(freeFrom === null ? {} : { freeFrom }) },
        ...(freeFrom === null ? { $unset: { freeFrom: '' as const } } : {}),
      });
    },

    setShareImageKey: async (id, key) => {
      const previous = await listings().findOneAndUpdate(
        { _id: new ObjectId(id) },
        { $set: { shareImageKey: key } },
        { returnDocument: 'before', projection: { shareImageKey: 1 } },
      );
      return previous?.shareImageKey ?? null;
    },

    idsOwnedBy: async (landlordUserId) =>
      (
        await listings()
          .find({ landlordUserId, deletedAt: { $exists: false } }, { projection: { _id: 1 } })
          .toArray()
      ).map((doc) => doc._id.toHexString()),

    readSnapshot: async (id) => {
      const doc = await listings().findOne({ _id: new ObjectId(id) });
      if (doc === null) return null;
      return {
        cardName: await deps.cipher.decryptString(doc.cardName, ctx('cardName', doc._id)),
        contact: await deps.cipher.decryptJson(doc.contact, ctx('contact', doc._id)),
      };
    },

    findActiveExpiring: async (after, until) =>
      (
        await listings()
          .find({
            status: 'active',
            expiresAt: { $gt: after, $lte: until },
            deletedAt: { $exists: false },
            landlordSuspended: { $ne: true },
          })
          .toArray()
      ).map(toRecord),

    findDueToExpire: async (now) =>
      (
        await listings()
          .find({ status: 'active', expiresAt: { $lte: now }, deletedAt: { $exists: false } })
          .limit(500)
          .toArray()
      ).map(toRecord),

    confirm: async (id, seenExpiresAt, expiresAt, now) => {
      if (!ObjectId.isValid(id)) return false;
      const result = await listings().updateOne(
        {
          _id: new ObjectId(id),
          status: 'active',
          expiresAt: seenExpiresAt,
          deletedAt: { $exists: false },
        },
        { $set: { expiresAt, lastConfirmedAvailableAt: now, updatedAt: now } },
      );
      return result.modifiedCount === 1;
    },

    setSuspendedForLandlord: async (landlordUserId, suspended, now) => {
      await listings().updateMany(
        { landlordUserId },
        suspended
          ? { $set: { landlordSuspended: true, updatedAt: now } }
          : { $unset: { landlordSuspended: '' }, $set: { updatedAt: now } },
      );
    },

    listActive: async () =>
      (
        await listings()
          .find({ status: 'active', deletedAt: { $exists: false } })
          .toArray()
      ).map(toRecord),

    countByStatus: async () => {
      const rows = await listings()
        .aggregate<{ _id: ListingStatus; count: number }>([
          { $match: { deletedAt: { $exists: false } } },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        .toArray();
      const counts: Partial<Record<ListingStatus, number>> = Object.fromEntries(
        rows.map((row) => [row._id, row.count]),
      );
      const changes = await listings().countDocuments({
        status: { $ne: 'pending_review' },
        changesSubmittedAt: { $exists: true },
        deletedAt: { $exists: false },
      });
      if (changes > 0) counts.pending_review = (counts.pending_review ?? 0) + changes;
      return counts;
    },

    allForLandlord: async (landlordUserId) =>
      (await listings().find({ landlordUserId }).toArray()).map(toRecord),

    removeAllForLandlord: async (landlordUserId) => {
      await listings().deleteMany({ landlordUserId });
    },

    setTierForLandlord: async (landlordUserId, tier, now) =>
      (
        await listings().updateMany(
          { landlordUserId, tier: { $ne: tier } },
          { $set: { tier, updatedAt: now } },
        )
      ).modifiedCount,

    setCardNameForLandlord: async (landlordUserId, cardName, now) => {
      let count = 0;
      for await (const doc of listings().find(
        { landlordUserId, deletedAt: { $exists: false } },
        { projection: { _id: 1 } },
      )) {
        const encrypted = await deps.cipher.encryptString(
          cardName,
          landlordUserId,
          ctx('cardName', doc._id),
        );
        await listings().updateOne(
          { _id: doc._id },
          { $set: { cardName: encrypted, updatedAt: now } },
        );
        count += 1;
      }
      return count;
    },

    setContactForLandlord: async (landlordUserId, contact, now) => {
      for await (const doc of listings().find({ landlordUserId, deletedAt: { $exists: false } })) {
        const encrypted = await deps.cipher.encryptJson(
          contact,
          landlordUserId,
          ctx('contact', doc._id),
        );
        await listings().updateOne(
          { _id: doc._id },
          {
            $set: {
              contact: encrypted,
              updatedAt: now,
              ...(doc.status === 'rented' ? { reviewOnRelist: true } : {}),
            },
            // Coming soon would publish the new numbers before review.
            ...(doc.status === 'rented' ? { $unset: { freeFrom: '' as const } } : {}),
          },
        );
      }
    },

    reviewRentedForProperty: async (landlordUserId, propertyId, now) => {
      await listings().updateMany(
        {
          landlordUserId,
          propertyId: new ObjectId(propertyId),
          deletedAt: { $exists: false },
          status: 'rented',
        },
        { $set: { reviewOnRelist: true, updatedAt: now }, $unset: { freeFrom: '' as const } },
      );
    },

    keepApproved: async (id, property) => {
      const doc = await listings().findOne({
        _id: new ObjectId(id),
        publishedAt: { $exists: true },
        approved: { $exists: false },
      });
      if (doc === null) return;
      const contact = await deps.cipher.decryptJson<{
        mobile: string | null;
        whatsappNumber: string | null;
      }>(doc.contact, ctx('contact', doc._id));
      const approved: ApprovedDoc = {
        propertyId: doc.propertyId,
        areaId: doc.areaId,
        areaName: doc.areaName,
        townName: doc.townName,
        ...(doc.rentCents === undefined ? {} : { rentCents: doc.rentCents }),
        photos: doc.photos,
        visited: doc.visited ?? false,
        publicLocation: property.publicLocation,
        private: await deps.cipher.encryptJson(
          { ...contact, exactAddress: property.exactAddress },
          doc.landlordUserId,
          ctx('approved', doc._id),
        ),
      };
      await listings().updateOne(
        { _id: doc._id, approved: { $exists: false } },
        { $set: { approved } },
      );
    },

    readApprovedPrivate: async (id) => {
      const doc = await listings().findOne({ _id: new ObjectId(id) });
      if (doc?.approved === undefined) return null;
      return deps.cipher.decryptJson<ApprovedPrivate>(
        doc.approved.private,
        ctx('approved', doc._id),
      );
    },

    readPublicContact: async (id) => {
      const doc = await listings().findOne({ _id: new ObjectId(id) });
      if (doc === null) return null;
      const { mobile, whatsappNumber } =
        doc.approved === undefined
          ? await deps.cipher.decryptJson<ApprovedPrivate>(doc.contact, ctx('contact', doc._id))
          : await deps.cipher.decryptJson<ApprovedPrivate>(
              doc.approved.private,
              ctx('approved', doc._id),
            );
      return { mobile, whatsappNumber };
    },

    setChangesPending: async (id, now) => {
      await listings().updateOne(
        { _id: new ObjectId(id) },
        { $set: { changesSubmittedAt: now, updatedAt: now }, $unset: { reviewNote: '' } },
      );
    },

    setApprovedRent: async (id, rentCents) => {
      await listings().updateOne(
        { _id: new ObjectId(id), approved: { $exists: true } },
        { $set: { 'approved.rentCents': rentCents } },
      );
    },

    clearApproved: async (id) => {
      await listings().updateOne(
        { _id: new ObjectId(id) },
        { $unset: { approved: '', changesSubmittedAt: '' } },
      );
    },

    approveChanges: (id, seenUpdatedAt, now) =>
      updateOne(
        {
          _id: new ObjectId(id),
          changesSubmittedAt: { $exists: true },
          updatedAt: seenUpdatedAt,
          deletedAt: { $exists: false },
        },
        {
          $set: { updatedAt: now },
          $unset: { approved: '', changesSubmittedAt: '', reviewNote: '' },
        },
      ),

    rejectChanges: async (id, seenUpdatedAt, reason, now) => {
      const filter = {
        _id: new ObjectId(id),
        changesSubmittedAt: { $exists: true },
        updatedAt: seenUpdatedAt,
        deletedAt: { $exists: false },
      };
      const doc = await listings().findOne(filter);
      if (doc?.approved === undefined) return null;
      const { approved } = doc;
      const kept = await deps.cipher.decryptJson<ApprovedPrivate>(
        approved.private,
        ctx('approved', doc._id),
      );
      const current = await deps.cipher.decryptJson<ApprovedPrivate>(
        doc.contact,
        ctx('contact', doc._id),
      );
      const numbersDiffer =
        kept.mobile !== current.mobile || kept.whatsappNumber !== current.whatsappNumber;
      return updateOne(filter, {
        $set: {
          propertyId: approved.propertyId,
          areaId: approved.areaId,
          areaName: approved.areaName,
          townName: approved.townName,
          ...(approved.rentCents === undefined ? {} : { rentCents: approved.rentCents }),
          photos: approved.photos,
          visited: approved.visited,
          reviewNote: reason,
          updatedAt: now,
        },
        $unset: { changesSubmittedAt: '', ...(numbersDiffer ? {} : { approved: '' as const }) },
      });
    },

    findRemovedBefore: async (before) =>
      (
        await listings()
          .find({ deletedAt: { $lte: before }, photosPurgedAt: { $exists: false } })
          .limit(200)
          .toArray()
      ).map(toRecord),

    markPhotosPurged: async (id, now) => {
      await listings().updateOne({ _id: new ObjectId(id) }, { $set: { photosPurgedAt: now } });
    },

    refreshSnapshot: async (landlordUserId, id, snapshot, now) => {
      const objectId = new ObjectId(id);
      await listings().updateOne(
        { _id: objectId, landlordUserId },
        {
          $set: {
            cardName: await deps.cipher.encryptString(
              snapshot.cardName,
              landlordUserId,
              ctx('cardName', objectId),
            ),
            contact: await deps.cipher.encryptJson(
              snapshot.contact,
              landlordUserId,
              ctx('contact', objectId),
            ),
            tier: snapshot.tier,
            updatedAt: now,
          },
        },
      );
    },

    syncArea: async (landlordUserId, propertyId, area, now) => {
      await listings().updateMany(
        { landlordUserId, propertyId: new ObjectId(propertyId) },
        {
          $set: {
            areaId: new ObjectId(area.areaId),
            areaName: area.areaName,
            townName: area.townName,
            updatedAt: now,
          },
        },
      );
    },

    ensureIndexes: async (db) => {
      const collection = db.collection(LISTINGS_COLLECTION);
      await collection.createIndex({ slug: 1 }, { unique: true, name: 'slug_unique' });
      await collection.createIndex(
        { landlordUserId: 1, status: 1 },
        { name: 'by_landlord_status' },
      );
      await collection.createIndex({ propertyId: 1 }, { name: 'by_property' });
      await collection.createIndex({ status: 1, expiresAt: 1 }, { name: 'status_expiry' });
      // Public search: newest first, and by area and rent (SDD 9.4).
      await collection.createIndex(
        { status: 1, publishedAt: -1, _id: -1 },
        { name: 'public_feed' },
      );
      await collection.createIndex(
        { status: 1, areaId: 1, rentCents: 1 },
        { name: 'public_area_rent' },
      );
    },
  };
}
