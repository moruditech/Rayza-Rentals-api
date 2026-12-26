import { AppError, MIN_PHOTOS_TO_SUBMIT, type AdminListingDto } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { LandlordsApi } from '../../landlords/index.js';
import type { MediaApi } from '../../media/index.js';
import { nextStatus } from '../domain/status-machine.js';
import type {
  ListingRecord,
  ListingRepository,
  StatusChange,
} from '../infra/listing-repository.js';
import type { PropertyRepository } from '../infra/property-repository.js';
import { toListingDto } from './listing-dto.js';

const DAY_MS = 86_400_000;

const DECISIONS = {
  approve: { action: 'approve', audit: 'listing.approved', outcome: 'approved' },
  reject: { action: 'reject', audit: 'listing.rejected', outcome: 'rejected' },
  request_changes: {
    action: 'requestChanges',
    audit: 'listing.changes_requested',
    outcome: 'changes_requested',
  },
} as const;

/** The administrator's side of listings (FR-A1, D-01, D-16). */
export function createReviewService(deps: {
  listings: ListingRepository;
  properties: PropertyRepository;
  landlords: LandlordsApi;
  media: MediaApi;
  events: EventBus;
  audit: AuditApi;
  clock: Clock;
  logger: Logger;
  listingExpiryDays: number;
}) {
  const { listings } = deps;

  async function toAdmin(record: ListingRecord): Promise<AdminListingDto> {
    const property = await deps.properties.findOwned(record.landlordUserId, record.propertyId);
    const snapshot = await listings.readSnapshot(record.id);
    return {
      ...toListingDto(record, (key) => deps.media.publicUrl(key)),
      landlordUserId: record.landlordUserId,
      landlordName: snapshot?.cardName ?? 'Unknown',
      mobile: snapshot?.contact.mobile ?? null,
      whatsappNumber: snapshot?.contact.whatsappNumber ?? null,
      exactAddress: property?.exactAddress ?? '',
      landlordChecked: await deps.landlords.canPublish(record.landlordUserId),
    };
  }

  const audit = (adminId: string, action: string, id: string) =>
    deps.audit.record({
      actor: { id: adminId, role: 'admin' },
      action,
      entity: { type: 'listing', id },
    });

  /** The change is already saved, so a failed reaction is logged, not returned. */
  const publish = async (listingId: string, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      deps.logger.error('A listing review handler failed', { listingId, error });
    }
  };

  /** Best effort: if it fails, the page shows the cover photo instead. */
  async function makeShareImage(record: ListingRecord): Promise<void> {
    const cover = record.photos[0];
    if (cover === undefined) return;
    const key = await deps.media.createShareImage({
      listingId: record.id,
      coverKey: cover.displayKey,
    });
    if (key === null) return;
    const previous = await listings.setShareImageKey(record.id, key);
    if (previous !== null) await deps.media.deleteKey(previous);
  }

  return {
    queue: async () => Promise.all((await listings.listPending()).map(toAdmin)),

    decide: async (
      adminId: string,
      id: string,
      decision: keyof typeof DECISIONS,
      reason: string,
      seenUpdatedAt: Date,
    ): Promise<void> => {
      const record = await listings.findById(id);
      if (record === null) throw new AppError('NOT_FOUND');
      const { action, audit: auditAction, outcome } = DECISIONS[decision];
      const status = nextStatus(record.status, action);
      if (status === null) {
        throw new AppError('CONFLICT', { message: 'This listing is not waiting for review.' });
      }
      const now = deps.clock.now();
      let change: StatusChange;
      if (decision === 'approve') {
        if (!(await deps.landlords.canPublish(record.landlordUserId))) {
          throw new AppError('CONFLICT', { message: "Check the landlord's documents first." });
        }
        // Photos can be removed while a listing waits.
        if (record.photos.length < MIN_PHOTOS_TO_SUBMIT) {
          throw new AppError('CONFLICT', {
            message: `This room has fewer than ${MIN_PHOTOS_TO_SUBMIT} photos.`,
          });
        }
        change = {
          status,
          set: {
            expiresAt: new Date(now.getTime() + deps.listingExpiryDays * DAY_MS),
            publishedAt: now,
            // The landlord has just submitted this room, and an administrator has just checked it.
            lastConfirmedAvailableAt: now,
          },
          unset: ['reviewNote'],
        };
      } else {
        change = { status, set: { reviewNote: reason } };
      }
      const saved = await listings.applyReview(id, seenUpdatedAt, change, now);
      if (saved === null) {
        throw new AppError('CONFLICT', {
          message: 'This listing changed since you opened it. Reload and check it again.',
        });
      }
      await audit(adminId, auditAction, id);
      if (decision === 'approve') await publish(id, () => makeShareImage(saved));
      await publish(id, () =>
        deps.events.publish('ListingStatusChanged', {
          listingId: id,
          landlordUserId: saved.landlordUserId,
          from: record.status,
          to: saved.status,
        }),
      );
      await publish(id, () =>
        deps.events.publish('ListingReviewed', {
          listingId: id,
          landlordUserId: saved.landlordUserId,
          outcome,
          areaName: saved.areaName,
          reason: decision === 'approve' ? '' : reason,
        }),
      );
    },

    recordVisit: async (adminId: string, id: string): Promise<void> => {
      const record = await listings.findById(id);
      if (record === null) throw new AppError('NOT_FOUND');
      if (!(await deps.landlords.canPublish(record.landlordUserId))) {
        throw new AppError('CONFLICT', { message: "Check the landlord's documents first." });
      }
      await listings.setVisited(id, deps.clock.now());
      await audit(adminId, 'listing.visit_recorded', id);
    },
  };
}

export type ReviewService = ReturnType<typeof createReviewService>;
