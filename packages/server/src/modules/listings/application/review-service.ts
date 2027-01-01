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

/** What the reviewer is told about a number. Supplied by other modules. */
export interface NumberChecks {
  usedByAnotherAccount(landlordUserId: string, number: string): Promise<boolean>;
  isBlocked(number: string): Promise<boolean>;
}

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
  numbers: NumberChecks;
}) {
  const { listings } = deps;

  /** The approved version, to compare the waiting one with. */
  async function previousOf(record: ListingRecord): Promise<AdminListingDto['previous']> {
    const { approved } = record;
    if (approved === null) return null;
    const kept = await listings.readApprovedPrivate(record.id);
    return {
      rentCents: approved.rentCents,
      areaName: approved.areaName,
      exactAddress: kept?.exactAddress ?? '',
      mobile: kept?.mobile ?? null,
      whatsappNumber: kept?.whatsappNumber ?? null,
      photos: toListingDto({ ...record, photos: approved.photos }, (key) =>
        deps.media.publicUrl(key),
      ).photos,
    };
  }

  async function toAdmin(record: ListingRecord): Promise<AdminListingDto> {
    const property = await deps.properties.findOwned(record.landlordUserId, record.propertyId);
    const snapshot = await listings.readSnapshot(record.id);
    const mobile = snapshot?.contact.mobile ?? null;
    const whatsappNumber = snapshot?.contact.whatsappNumber ?? null;
    const confirmed = await deps.landlords.confirmedNumbers(record.landlordUserId);
    const check = async (number: string | null, channel: 'mobile' | 'whatsapp') =>
      number === null
        ? null
        : {
            confirmedAt:
              confirmed[channel]?.number === number ? confirmed[channel].at.toISOString() : null,
            otherAccount: await deps.numbers.usedByAnotherAccount(record.landlordUserId, number),
            blocked: await deps.numbers.isBlocked(number),
          };
    return {
      ...toListingDto(record, (key) => deps.media.publicUrl(key)),
      landlordUserId: record.landlordUserId,
      landlordName: snapshot?.cardName ?? 'Unknown',
      mobile,
      whatsappNumber,
      mobileCheck: await check(mobile, 'mobile'),
      whatsappCheck: await check(whatsappNumber, 'whatsapp'),
      previous: await previousOf(record),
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

  /** After a decision, images that only the dropped version used are deleted. */
  async function deleteUnused(before: ListingRecord, after: ListingRecord): Promise<void> {
    const kept = new Set([...after.photos, ...(after.approved?.photos ?? [])].map((p) => p.id));
    for (const photo of [...before.photos, ...(before.approved?.photos ?? [])]) {
      if (!kept.has(photo.id)) await deps.media.deletePhoto(photo);
    }
  }

  function assertPublishable(photos: number, checked: boolean): void {
    if (!checked) {
      throw new AppError('CONFLICT', { message: "Check the landlord's documents first." });
    }
    // Photos can be removed while a listing waits.
    if (photos < MIN_PHOTOS_TO_SUBMIT) {
      throw new AppError('CONFLICT', {
        message: `This room has fewer than ${MIN_PHOTOS_TO_SUBMIT} photos.`,
      });
    }
  }

  const stale = () =>
    new AppError('CONFLICT', {
      message: 'This listing changed since you opened it. Reload and check it again.',
    });

  /**
   * A published room whose changes wait: its status stays as it is. Rejecting, or asking for changes, puts the
   * approved values back.
   */
  async function decideChanges(
    adminId: string,
    record: ListingRecord,
    decision: keyof typeof DECISIONS,
    reason: string,
    seenUpdatedAt: Date,
  ): Promise<void> {
    const { id, landlordUserId } = record;
    const now = deps.clock.now();
    const approve = decision === 'approve';
    if (approve) {
      assertPublishable(record.photos.length, await deps.landlords.canPublish(landlordUserId));
    }
    const saved = approve
      ? await listings.approveChanges(id, seenUpdatedAt, now)
      : await listings.rejectChanges(id, seenUpdatedAt, reason, now);
    if (saved === null) throw stale();
    await audit(adminId, approve ? 'listing.changes_approved' : 'listing.changes_refused', id);
    await publish(id, () => deleteUnused(record, saved));
    if (approve) await publish(id, () => makeShareImage(saved));
    await publish(id, () =>
      deps.events.publish('ListingReviewed', {
        listingId: id,
        landlordUserId,
        outcome: approve ? 'approved' : 'changes_refused',
        areaName: saved.areaName,
        reason: approve ? '' : reason,
      }),
    );
  }

  return {
    queue: async () => Promise.all((await listings.listPending()).map(toAdmin)),

    confirmNumber: async (
      adminId: string,
      id: string,
      channel: 'mobile' | 'whatsapp',
      number: string,
    ): Promise<void> => {
      const record = await listings.findById(id);
      if (record === null) throw new AppError('NOT_FOUND');
      const done = await deps.landlords.confirmNumber(record.landlordUserId, channel, number);
      if (!done) {
        throw new AppError('CONFLICT', {
          message: 'The landlord has changed this number. Reload and check it again.',
        });
      }
      await audit(adminId, 'listing.number_confirmed', id);
    },

    decide: async (
      adminId: string,
      id: string,
      decision: keyof typeof DECISIONS,
      reason: string,
      seenUpdatedAt: Date,
    ): Promise<void> => {
      const record = await listings.findById(id);
      if (record === null) throw new AppError('NOT_FOUND');
      if (record.changesSubmittedAt !== null && record.status !== 'pending_review') {
        return decideChanges(adminId, record, decision, reason, seenUpdatedAt);
      }
      const { action, audit: auditAction, outcome } = DECISIONS[decision];
      const status = nextStatus(record.status, action);
      if (status === null) {
        throw new AppError('CONFLICT', { message: 'This listing is not waiting for review.' });
      }
      const now = deps.clock.now();
      let change: StatusChange;
      if (decision === 'approve') {
        assertPublishable(
          record.photos.length,
          await deps.landlords.canPublish(record.landlordUserId),
        );
        change = {
          status,
          set: {
            expiresAt: new Date(now.getTime() + deps.listingExpiryDays * DAY_MS),
            publishedAt: now,
            // The landlord has just submitted this room, and an administrator has just checked it.
            lastConfirmedAvailableAt: now,
          },
          unset: ['reviewNote', 'changesSubmittedAt'],
        };
      } else {
        change = { status, set: { reviewNote: reason }, unset: ['changesSubmittedAt'] };
      }
      const saved = await listings.applyReview(id, seenUpdatedAt, change, now);
      if (saved === null) throw stale();
      await audit(adminId, auditAction, id);
      if (decision === 'approve' && record.approved !== null) {
        await listings.clearApproved(id);
        await publish(id, () => deleteUnused(record, { ...saved, approved: null }));
      }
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

    /** Undoes a suspension. The room waits for review like a new one. */
    liftSuspension: async (adminId: string, id: string): Promise<void> => {
      const record = await listings.findById(id);
      if (record === null) throw new AppError('NOT_FOUND');
      const status = nextStatus(record.status, 'liftSuspension');
      if (status === null) {
        throw new AppError('CONFLICT', { message: 'This listing is not suspended.' });
      }
      const now = deps.clock.now();
      const saved = await listings.applyReview(
        id,
        record.updatedAt,
        {
          status,
          set: { submittedAt: now },
          unset: ['reviewNote', 'reviewOnRelist', 'freeFrom', 'changesSubmittedAt'],
        },
        now,
        record.status,
      );
      if (saved === null) throw stale();
      if (record.approved !== null) {
        await listings.clearApproved(id);
        await publish(id, () => deleteUnused(record, { ...saved, approved: null }));
      }
      await audit(adminId, 'listing.suspension_lifted', id);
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
          outcome: 'suspension_lifted',
          areaName: saved.areaName,
          reason: '',
        }),
      );
    },

    /** Rooms waiting for a reviewer, for the daily staff summary. */
    countPending: async (): Promise<number> => (await listings.listPending()).length,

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
