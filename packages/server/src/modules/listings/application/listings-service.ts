import { enforceLimit } from '../../../platform/rate-limit/index.js';
import {
  AppError,
  listingCompleteSchema,
  MAX_PHOTOS,
  MIN_PHOTOS_TO_SUBMIT,
  type ListingDto,
  type ListingStatus,
  type VerificationTier,
} from '../../../shared/index.js';
import type { ApprovedVersions } from './approved.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { IdGenerator } from '../../../platform/ids/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { RateLimiter } from '../../../platform/rate-limit/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { LandlordsApi } from '../../landlords/index.js';
import type { LocationsApi } from '../../locations/index.js';
import type { MediaApi } from '../../media/index.js';
import { changedFields, requiresReview, sameMembers } from '../domain/edit-rules.js';
import { isEditable, nextStatus } from '../domain/status-machine.js';
import type {
  ListingFields,
  ListingRecord,
  ListingRepository,
  StatusChange,
} from '../infra/listing-repository.js';
import type { PropertyRepository } from '../infra/property-repository.js';
import { toListingDto } from './listing-dto.js';

/**
 * Supplied by the verification module (Phase 7): has this landlord uploaded verification documents?
 * A listing cannot be submitted without them (SDD 6.2).
 */
export interface DocumentsGate {
  hasSubmitted(userId: string): Promise<boolean>;
}

export interface ListingPatch {
  propertyId?: string | undefined;
  roomType?: ListingFields['roomType'] | undefined;
  rentCents?: number | undefined;
  depositCents?: number | undefined;
  inclusions?: ListingFields['inclusions'] | undefined;
  otherInclusions?: string[] | undefined;
  sharing?: ListingFields['sharing'] | undefined;
  occupants?: number | undefined;
  rules?: string[] | undefined;
  description?: string | undefined;
  terms?: ListingFields['terms'] | undefined;
  availableFrom?: string | null | undefined;
}

export type LandlordListingAction = 'pause' | 'resume' | 'markRented' | 'renew' | 'relist';

export interface ListingsService {
  list(userId: string): Promise<ListingDto[]>;
  get(userId: string, id: string): Promise<ListingDto>;
  create(userId: string, propertyId: string): Promise<ListingDto>;
  update(userId: string, id: string, patch: ListingPatch): Promise<ListingDto>;
  /** A new draft with the same details and no photos. */
  copy(userId: string, id: string): Promise<ListingDto>;
  remove(userId: string, id: string): Promise<void>;
  /** Coming soon: sets or removes the date a rented room will be free. */
  comingSoon(userId: string, id: string, freeFrom: string | null): Promise<ListingDto>;
  addPhoto(userId: string, id: string, bytes: Buffer): Promise<ListingDto>;
  removePhoto(userId: string, id: string, photoId: string): Promise<ListingDto>;
  reorderPhotos(userId: string, id: string, photoIds: string[]): Promise<ListingDto>;
  submit(userId: string, id: string): Promise<ListingDto>;
  act(userId: string, id: string, action: LandlordListingAction): Promise<ListingDto>;

  // Reactions to events from other modules (Architecture 3.3, Section 7.2). All safe to repeat.
  onTierChanged(userId: string, tier: VerificationTier): Promise<void>;
  onNameChanged(userId: string): Promise<void>;
  onContactNumbersChanged(userId: string): Promise<void>;
}

export interface ListingsDeps {
  /** Throws when the room may not be listed again yet. */
  beforeRelist: (landlordUserId: string, id: string) => Promise<void>;
  approved: ApprovedVersions;
  listings: ListingRepository;
  properties: PropertyRepository;
  locations: LocationsApi;
  landlords: LandlordsApi;
  media: MediaApi;
  documents: DocumentsGate;
  events: EventBus;
  audit: AuditApi;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  /** Uploads per landlord per hour. */
  photoLimiter: RateLimiter;
  /** LISTING_EXPIRY_DAYS (FR-S1). */
  listingExpiryDays: number;
}

const DAY_MS = 86_400_000;
const NOT_EDITABLE = 'This listing cannot be changed now.';
const COMING_SOON_MAX_DAYS = 90;
/**
 * The status change an edit causes: a rejected listing becomes a draft again, and a live one stays live.
 * A rented room with a change to a review field is checked on relist, and stops being "coming soon".
 */
function statusChangeForEdit(status: ListingStatus, reviewable: boolean): StatusChange | null {
  if (status === 'rented' && reviewable) {
    return { status, set: { reviewOnRelist: true }, unset: ['freeFrom'] };
  }
  return status === 'rejected' ? { status: 'draft', unset: ['reviewNote'] } : null;
}

export function createListingsService(deps: ListingsDeps): ListingsService {
  const { listings } = deps;
  const dto = (record: ListingRecord): ListingDto =>
    toListingDto(record, (key) => deps.media.publicUrl(key));

  async function owned(userId: string, id: string): Promise<ListingRecord> {
    const found = await listings.findOwned(userId, id);
    if (found === null) throw new AppError('NOT_FOUND');
    return found;
  }

  /** A rented room is reviewed on relist instead of keeping an approved version. */
  async function keepApproved(record: ListingRecord): Promise<void> {
    if (record.status !== 'rented') await deps.approved.keep(record);
  }

  function assertEditable(record: ListingRecord): void {
    if (!isEditable(record.status)) throw new AppError('CONFLICT', { message: NOT_EDITABLE });
  }

  async function announce(record: ListingRecord, from: ListingStatus): Promise<void> {
    if (record.status === from) return;
    try {
      await deps.events.publish('ListingStatusChanged', {
        listingId: record.id,
        landlordUserId: record.landlordUserId,
        from,
        to: record.status,
      });
    } catch (error) {
      // The state change is saved. The daily consistency job repairs anything a handler missed (Architecture 3.3, 7.3).
      deps.logger.error('A listing status handler failed', { listingId: record.id, error });
    }
  }

  /** A visit may no longer match the room. */
  async function edited(listingId: string, landlordUserId: string): Promise<void> {
    try {
      await deps.events.publish('ListingEdited', { listingId, landlordUserId });
    } catch (error) {
      deps.logger.error('A listing edit handler failed', { listingId, error });
    }
  }

  const audit = (userId: string, action: string, id: string, fields?: string[]) =>
    deps.audit.record({
      actor: { id: userId, role: 'landlord' },
      action,
      entity: { type: 'listing', id },
      ...(fields === undefined ? {} : { fields }),
    });

  const service: ListingsService = {
    list: async (userId) => (await listings.listOwned(userId)).map(dto),

    get: async (userId, id) => dto(await owned(userId, id)),

    create: async (userId, propertyId) => {
      const property = await deps.properties.findOwned(userId, propertyId);
      if (property === null) throw new AppError('NOT_FOUND');
      const profile = await deps.landlords.getProfile(userId);
      const contact = await deps.landlords.getContact(userId);
      if (profile === null || contact === null) {
        throw new AppError('FORBIDDEN', {
          message: 'Your landlord profile is not set up yet. Please contact us.',
        });
      }

      for (let attempt = 0; ; attempt += 1) {
        try {
          const record = await listings.insert(
            {
              slug: deps.ids.slug(`room ${property.areaName}`),
              landlordUserId: userId,
              propertyId: property.id,
              areaId: property.areaId,
              areaName: property.areaName,
              townName: property.townName,
              tier: profile.tier,
              cardName: profile.displayName,
              contact,
            },
            deps.clock.now(),
          );
          await audit(userId, 'listing.created', record.id);
          return dto(record);
        } catch (error) {
          // A random suffix collided with an existing slug: try another.
          if ((error as { code?: unknown }).code !== 11000 || attempt >= 3) throw error;
        }
      }
    },

    update: async (userId, id, patch) => {
      const record = await owned(userId, id);
      assertEditable(record);

      const fields: ListingFields = {};
      let propertyChanged = false;
      if (patch.propertyId !== undefined && patch.propertyId !== record.propertyId) {
        const property = await deps.properties.findOwned(userId, patch.propertyId);
        if (property === null)
          throw new AppError('VALIDATION_FAILED', {
            fields: { propertyId: ['Choose one of your properties.'] },
          });
        fields.propertyId = property.id;
        fields.areaId = property.areaId;
        fields.areaName = property.areaName;
        fields.townName = property.townName;
        propertyChanged = true;
      }
      const simple = { ...patch } as Record<string, unknown>;
      delete simple['propertyId'];
      Object.assign(
        fields,
        Object.fromEntries(Object.entries(simple).filter(([, value]) => value !== undefined)),
      );

      const stored: Record<string, unknown> = {
        roomType: record.roomType,
        rentCents: record.rentCents,
        depositCents: record.depositCents,
        inclusions: record.inclusions,
        otherInclusions: record.otherInclusions,
        sharing: record.sharing,
        occupants: record.occupants,
        rules: record.rules,
        description: record.description,
        terms: record.terms,
        availableFrom: record.availableFrom,
      };
      const patchOnly = Object.fromEntries(
        Object.entries(simple).filter(([, value]) => value !== undefined),
      );
      const changed = changedFields(stored, patchOnly);
      if (propertyChanged) changed.push('propertyId', 'areaId');
      if (changed.length === 0) return dto(record);

      const reviewable = requiresReview(changed);
      const change = statusChangeForEdit(record.status, reviewable);
      if (reviewable) await keepApproved(record);
      const saved = await listings.save(
        userId,
        id,
        [record.status],
        fields,
        change,
        deps.clock.now(),
      );
      if (saved === null)
        throw new AppError('CONFLICT', {
          message: 'This listing changed while you were editing. Reload and try again.',
        });
      if (reviewable) await deps.approved.settle(userId, id);
      await audit(userId, 'listing.updated', id, changed);
      await edited(id, userId);
      await announce(saved, record.status);
      return dto(await owned(userId, id));
    },

    copy: async (userId, id) => {
      const source = await owned(userId, id);
      const created = await service.create(userId, source.propertyId);
      const fields: ListingFields = {
        ...(source.roomType === null ? {} : { roomType: source.roomType }),
        ...(source.rentCents === null ? {} : { rentCents: source.rentCents }),
        ...(source.depositCents === null ? {} : { depositCents: source.depositCents }),
        ...(source.sharing === null ? {} : { sharing: source.sharing }),
        ...(source.occupants === null ? {} : { occupants: source.occupants }),
        inclusions: source.inclusions,
        otherInclusions: source.otherInclusions,
        rules: source.rules,
        description: source.description,
        terms: source.terms,
      };
      const saved = await listings.save(
        userId,
        created.id,
        ['draft'],
        fields,
        null,
        deps.clock.now(),
      );
      if (saved === null)
        throw new AppError('CONFLICT', { message: 'The copy failed. Try again.' });
      await audit(userId, 'listing.copied', created.id);
      return dto(saved);
    },

    remove: async (userId, id) => {
      const record = await owned(userId, id);
      if (!(await listings.softDelete(userId, id, deps.clock.now())))
        throw new AppError('NOT_FOUND');
      await audit(userId, 'listing.deleted', id);
      await deps.events.publish('ListingDeleted', { listingId: record.id, landlordUserId: userId });
    },

    comingSoon: async (userId, id, freeFrom) => {
      const record = await owned(userId, id);
      if (record.status !== 'rented')
        throw new AppError('CONFLICT', { message: 'Only a rented room can be coming soon.' });
      if (freeFrom !== null && record.reviewOnRelist) {
        throw new AppError('CONFLICT', {
          message: 'Your numbers or property details changed. Relist this room for review first.',
        });
      }
      const now = deps.clock.now();
      if (freeFrom !== null) {
        const day = (offset: number) =>
          new Date(now.getTime() + 2 * 3_600_000 + offset * DAY_MS).toISOString().slice(0, 10);
        if (freeFrom < day(0) || freeFrom > day(COMING_SOON_MAX_DAYS)) {
          throw new AppError('VALIDATION_FAILED', {
            fields: { freeFrom: [`Choose a date in the next ${COMING_SOON_MAX_DAYS} days.`] },
          });
        }
      }
      const saved = await listings.setFreeFrom(userId, id, freeFrom, now);
      if (saved === null)
        throw new AppError('CONFLICT', { message: 'This listing changed. Reload and try again.' });
      await audit(
        userId,
        freeFrom === null ? 'listing.coming_soon_removed' : 'listing.coming_soon',
        id,
      );
      return dto(saved);
    },

    addPhoto: async (userId, id, bytes) => {
      const record = await owned(userId, id);
      assertEditable(record);
      if (record.photos.length >= MAX_PHOTOS) {
        throw new AppError('CONFLICT', { message: `You can add up to ${MAX_PHOTOS} photos.` });
      }
      await enforceLimit(deps.photoLimiter, userId);

      const stored = await deps.media.storePhoto({ listingId: id, bytes });
      const change = statusChangeForEdit(record.status, true);
      await keepApproved(record);
      const saved = await listings.addPhoto(
        userId,
        id,
        [record.status],
        { ...stored, addedAt: deps.clock.now() },
        MAX_PHOTOS,
        change,
        deps.clock.now(),
      );
      if (saved === null) {
        await deps.media.deletePhoto(stored); // no orphaned files
        throw new AppError('CONFLICT', { message: `You can add up to ${MAX_PHOTOS} photos.` });
      }
      await deps.approved.settle(userId, id);
      await audit(userId, 'listing.photo_added', id, ['photos']);
      await edited(id, userId);
      try {
        await deps.events.publish('PhotoAdded', {
          listingId: id,
          landlordUserId: userId,
          photoId: stored.id,
          phash: stored.phash,
        });
      } catch (error) {
        deps.logger.error('A photo handler failed', { listingId: id, error });
      }
      await announce(saved, record.status);
      return dto(await owned(userId, id));
    },

    removePhoto: async (userId, id, photoId) => {
      const record = await owned(userId, id);
      assertEditable(record);
      const change = statusChangeForEdit(record.status, true);
      await keepApproved(record);
      const result = await listings.removePhoto(
        userId,
        id,
        [record.status],
        photoId,
        change,
        deps.clock.now(),
      );
      if (result === null) throw new AppError('NOT_FOUND');
      // Tenants may still be seeing it: the approved version keeps its file until the change is decided.
      const kept = (await owned(userId, id)).approved?.photos ?? [];
      if (!kept.some((photo) => photo.id === photoId)) await deps.media.deletePhoto(result.removed);
      await deps.approved.settle(userId, id);
      await audit(userId, 'listing.photo_removed', id, ['photos']);
      await edited(id, userId);
      await announce(result.record, record.status);
      return dto(await owned(userId, id));
    },

    reorderPhotos: async (userId, id, photoIds) => {
      const record = await owned(userId, id);
      assertEditable(record);
      const current = record.photos.map((photo) => photo.id);
      if (!sameMembers(current, photoIds)) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { photoIds: ['Include every photo exactly once.'] },
        });
      }
      const byId = new Map(record.photos.map((photo) => [photo.id, photo]));
      const ordered = photoIds
        .map((photoId) => byId.get(photoId))
        .filter((photo) => photo !== undefined);
      const saved = await listings.setPhotoOrder(
        userId,
        id,
        [record.status],
        ordered,
        deps.clock.now(),
      );
      if (saved === null)
        throw new AppError('CONFLICT', { message: 'This listing changed. Reload and try again.' });
      return dto(saved); // the same pictures, so no review (D-09)
    },

    submit: async (userId, id) => {
      const record = await owned(userId, id);
      if (nextStatus(record.status, 'submit') === null) {
        throw new AppError('CONFLICT', {
          message: 'This listing has already been submitted, or cannot be submitted now.',
        });
      }

      // What is missing, in plain English, field by field.
      const problems: Record<string, string[]> = {};
      const candidate = {
        propertyId: record.propertyId,
        roomType: record.roomType ?? undefined,
        rentCents: record.rentCents ?? undefined,
        depositCents: record.depositCents ?? undefined,
        inclusions: record.inclusions,
        otherInclusions: record.otherInclusions,
        sharing: record.sharing ?? undefined,
        occupants: record.occupants ?? undefined,
        rules: record.rules,
        description: record.description,
        terms: record.terms,
        availableFrom: record.availableFrom ?? undefined,
      };
      const complete = listingCompleteSchema.safeParse(candidate);
      if (!complete.success) {
        for (const issue of complete.error.issues)
          (problems[String(issue.path[0] ?? '_form')] ??= []).push(issue.message);
      }
      if (record.photos.length < MIN_PHOTOS_TO_SUBMIT) {
        problems['photos'] = [`Add at least ${MIN_PHOTOS_TO_SUBMIT} photos of the room.`];
      }
      if (!(await deps.documents.hasSubmitted(userId))) {
        problems['documents'] = ['Upload your verification documents before you submit a room.'];
      }
      const property = await deps.properties.findOwned(userId, record.propertyId);
      const area = property === null ? null : await deps.locations.resolveArea(property.areaId);
      if (property === null || area === null)
        problems['areaId'] = ['The area for this room is no longer available. Choose another.'];
      if (Object.keys(problems).length > 0 || property === null || area === null) {
        throw new AppError('VALIDATION_FAILED', { fields: problems });
      }

      // Take a fresh copy of the landlord's name, numbers and tier for the administrator to review (D-09).
      const profile = await deps.landlords.getProfile(userId);
      const contact = await deps.landlords.getContact(userId);
      if (profile === null || contact === null) throw new AppError('FORBIDDEN');
      const now = deps.clock.now();
      await listings.save(
        userId,
        id,
        [record.status],
        { areaId: area.areaId, areaName: area.areaName, townName: area.townName },
        null,
        now,
      );
      await listings.refreshSnapshot(
        userId,
        id,
        { cardName: profile.displayName, contact, tier: profile.tier },
        now,
      );

      const saved = await listings.save(
        userId,
        id,
        [record.status],
        {},
        { status: 'pending_review', set: { submittedAt: now }, unset: ['reviewNote'] },
        now,
      );
      if (saved === null)
        throw new AppError('CONFLICT', { message: 'This listing changed. Reload and try again.' });
      await audit(userId, 'listing.submitted', id);
      await announce(saved, record.status);
      return dto(saved);
    },

    act: async (userId, id, action) => {
      const record = await owned(userId, id);
      const to = nextStatus(record.status, action);
      if (to === null) {
        throw new AppError('CONFLICT', {
          message: `This listing cannot be ${ACTION_WORDS[action]} while it is ${STATUS_WORDS[record.status]}.`,
        });
      }
      if (action === 'relist') await deps.beforeRelist(userId, id);
      const now = deps.clock.now();
      if (
        action === 'resume' &&
        record.expiresAt !== null &&
        record.expiresAt.getTime() <= now.getTime()
      ) {
        throw new AppError('CONFLICT', { message: 'This listing has expired. Renew it instead.' });
      }
      const fresh = {
        expiresAt: new Date(now.getTime() + deps.listingExpiryDays * DAY_MS),
        lastConfirmedAvailableAt: now,
      };
      let change: StatusChange = { status: to };
      if (action === 'markRented') change = { status: to, unset: ['freeFrom'] };
      if (action === 'renew') change = { status: to, set: fresh };
      // Numbers or property details that changed while the room was rented are reviewed first (D-09).
      if (action === 'relist') {
        change = record.reviewOnRelist
          ? {
              status: 'pending_review',
              set: { submittedAt: now },
              unset: ['reviewNote', 'reviewOnRelist', 'freeFrom'],
            }
          : { status: to, set: fresh, unset: ['freeFrom'] };
      }
      const saved = await listings.save(userId, id, [record.status], {}, change, now);
      if (saved === null)
        throw new AppError('CONFLICT', { message: 'This listing changed. Reload and try again.' });
      await audit(userId, AUDIT_ACTIONS[action], id);
      await announce(saved, record.status);
      return dto(saved);
    },

    onTierChanged: async (userId, tier) => {
      await listings.setTierForLandlord(userId, tier, deps.clock.now());
    },

    onNameChanged: async (userId) => {
      const profile = await deps.landlords.getProfile(userId);
      if (profile !== null)
        await listings.setCardNameForLandlord(userId, profile.displayName, deps.clock.now());
    },

    onContactNumbersChanged: async (userId) => {
      const contact = await deps.landlords.getContact(userId);
      if (contact === null) return;
      const rooms = await listings.listOwned(userId);
      for (const room of rooms) await deps.approved.keep(room);
      await listings.setContactForLandlord(userId, contact, deps.clock.now());
      for (const room of rooms) await deps.approved.settle(userId, room.id);
    },
  };
  return service;
}

/** Audit action names are lowercase, dotted codes (FR-A4). */
const AUDIT_ACTIONS: Record<LandlordListingAction, string> = {
  pause: 'listing.paused',
  resume: 'listing.resumed',
  markRented: 'listing.marked_rented',
  renew: 'listing.renewed',
  relist: 'listing.relisted',
};

const ACTION_WORDS: Record<LandlordListingAction, string> = {
  pause: 'paused',
  resume: 'resumed',
  markRented: 'marked as rented',
  renew: 'renewed',
  relist: 'relisted',
};

const STATUS_WORDS: Record<ListingStatus, string> = {
  draft: 'a draft',
  pending_review: 'waiting for review',
  active: 'live',
  flagged: 'under review after reports',
  paused: 'paused',
  rented: 'rented',
  expired: 'expired',
  rejected: 'rejected',
  suspended: 'suspended',
};
