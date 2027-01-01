import { enforceLimit } from '../../../platform/rate-limit/index.js';
import {
  AppError,
  type AdminReportDto,
  type ListingStatus,
  type ReportAction,
  type ReportReason,
} from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { RateLimiter } from '../../../platform/rate-limit/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { ListingsApi } from '../../listings/index.js';
import { hammingDistance, SAME_PHOTO_MAX_DISTANCE } from '../../media/index.js';
import type { BlocklistRepository, BlocklistType } from '../infra/blocklist-repository.js';
import type { ReportRepository } from '../infra/report-repository.js';

const REVIEW_TARGET_MS = 48 * 3_600_000;

export interface ModerationDeps {
  reports: ReportRepository;
  blocklist: BlocklistRepository;
  listings: ListingsApi;
  audit: AuditApi;
  events: EventBus;
  clock: Clock;
  hashVisitor: (ip: string, now: Date) => Promise<string>;
  reportLimiter: RateLimiter;
  flagLimiter: RateLimiter;
  /** FLAG_THRESHOLD (FR-S3). */
  flagThreshold: number;
}

export function createModerationService(deps: ModerationDeps) {
  const { reports, listings } = deps;
  const rooms = listings.moderation;

  async function publicRoom(slug: string, limiter: RateLimiter, ip: string) {
    await enforceLimit(limiter, ip);
    const room = await listings.resolvePublic(slug);
    if (room === null) throw new AppError('NOT_FOUND');
    return room;
  }

  async function tell(
    listingId: string,
    outcome: 'restored' | 'suspended' | 'removed',
    reason: string,
  ): Promise<void> {
    const room = await rooms.find(listingId);
    if (room === null) return;
    await deps.events.publish('ListingModerated', {
      listingId,
      landlordUserId: room.landlordUserId,
      outcome,
      areaName: room.areaName,
      reason,
    });
  }

  /** A blocked number on a room that is about to be reviewed is reported to the reviewer. */
  async function reportBlockedNumber(event: {
    listingId: string;
    landlordUserId: string;
  }): Promise<void> {
    for (const number of await rooms.contactNumbers(event.listingId)) {
      if (!(await deps.blocklist.has('mobile', number))) continue;
      await reports.add(
        { kind: 'blocklist', listingId: event.listingId, landlordUserId: event.landlordUserId },
        deps.clock.now(),
      );
      return;
    }
  }

  return {
    report: async (
      slug: string,
      input: { reason: ReportReason; details?: string | undefined },
      ip: string,
    ): Promise<void> => {
      const room = await publicRoom(slug, deps.reportLimiter, ip);
      const now = deps.clock.now();
      await reports.add(
        {
          kind: 'report',
          listingId: room.id,
          landlordUserId: room.landlordUserId,
          reason: input.reason,
          details: input.details,
          visitorHash: await deps.hashVisitor(ip, now),
        },
        now,
      );
      if (input.reason !== 'suspected_scam') return;
      // One email for a room, however many people report it while it is open.
      if ((await reports.countOpenScams(room.id)) !== 1) return;
      const found = await rooms.find(room.id);
      if (found === null) return;
      await deps.events.publish('ScamReported', { listingId: room.id, areaName: found.areaName });
    },

    countOpen: async (): Promise<number> => (await reports.listOpen()).length,

    flagUnavailable: async (slug: string, ip: string): Promise<void> => {
      const room = await publicRoom(slug, deps.flagLimiter, ip);
      // A coming soon room is rented already, so there is nothing to flag.
      if (room.comingSoon === true) return;
      const now = deps.clock.now();
      await reports.add(
        {
          kind: 'unavailable',
          listingId: room.id,
          landlordUserId: room.landlordUserId,
          visitorHash: await deps.hashVisitor(ip, now),
        },
        now,
      );
      const flags = await reports.countOpenFlags(room.id);
      if (flags < deps.flagThreshold) return;
      // The room stays public. Flags can be faked, so an administrator checks before anything changes.
      // False if the administrators were already told about these flags.
      if (!(await reports.markFlagsNotified(room.id))) return;
      await deps.audit.record({
        actor: { id: null, role: 'system' },
        action: 'listing.flag_threshold',
        entity: { type: 'listing', id: room.id },
      });
      const found = await rooms.find(room.id);
      if (found === null) return;
      await deps.events.publish('ListingFlagThresholdReached', {
        listingId: room.id,
        areaName: found.areaName,
        flags,
      });
    },

    queue: async (): Promise<AdminReportDto[]> => {
      const open = await reports.listOpen();
      const now = deps.clock.now().getTime();
      return Promise.all(
        open.map(async (item) => {
          const room = item.listingId === null ? null : await rooms.find(item.listingId);
          const flagCount =
            item.listingId === null ? 0 : await reports.countOpenFlags(item.listingId);
          return {
            id: item.id,
            flagCount,
            flagThreshold: deps.flagThreshold,
            photoHash:
              item.kind === 'reused_photo' && item.listingId !== null
                ? ((await rooms.photoHash(item.listingId, item.photoId)) ?? null)
                : null,
            kind: item.kind,
            reason: item.reason,
            details: item.details,
            createdAt: item.createdAt.toISOString(),
            overdue: now - item.createdAt.getTime() > REVIEW_TARGET_MS,
            landlordUserId: item.landlordUserId,
            room:
              room === null
                ? null
                : {
                    id: room.id,
                    slug: room.slug,
                    status: room.status,
                    areaName: room.areaName,
                    roomType: room.roomType,
                    rentCents: room.rentCents,
                    removed: room.removed,
                  },
            relatedRoomId: item.relatedListingId,
          };
        }),
      );
    },

    act: async (
      adminId: string,
      reportId: string,
      action: ReportAction,
      reason: string,
    ): Promise<void> => {
      const item = await reports.findOpen(reportId);
      if (item === null) throw new AppError('NOT_FOUND');
      const now = deps.clock.now();
      const outcome = { resolution: action, adminId, note: reason };
      const listingId = item.listingId;

      // A flagged room that is still public is restored by clearing its flags. Nothing changes for
      // the landlord, so no email is sent.
      let flagsOnly = false;

      if (action === 'dismiss') {
        await reports.resolveOne(reportId, outcome, now);
      } else {
        if (listingId === null) {
          throw new AppError('CONFLICT', { message: 'This item is not about a room.' });
        }
        const done = await {
          restore: async () => {
            if (await rooms.clearFlag(listingId)) return true;
            const room = await rooms.find(listingId);
            flagsOnly = room?.status === 'active' && (await reports.countOpenFlags(listingId)) > 0;
            return flagsOnly;
          },
          suspend: () => rooms.suspend(listingId),
          remove: () => rooms.remove(listingId),
        }[action]();
        if (!done) {
          throw new AppError('CONFLICT', { message: 'The room cannot be changed that way now.' });
        }
        // Restoring answers the flags only. A report about a scam stays open.
        await reports.resolveForListing(
          listingId,
          action === 'restore' ? 'unavailable' : null,
          outcome,
          now,
        );
      }
      await deps.audit.record({
        actor: { id: adminId, role: 'admin' },
        action: `report.${action}`,
        entity: { type: 'report', id: reportId },
        ...(listingId === null ? {} : { meta: { listingId } }),
      });
      if (action !== 'dismiss' && !flagsOnly && listingId !== null) {
        const told = { restore: 'restored', suspend: 'suspended', remove: 'removed' } as const;
        await tell(listingId, told[action], action === 'restore' ? '' : reason);
      }
    },

    // Reactions to events. All are safe to repeat.
    onStatusChanged: async (event: {
      listingId: string;
      landlordUserId: string;
      from: ListingStatus;
      to: ListingStatus;
    }): Promise<void> => {
      const now = deps.clock.now();
      const approved = event.from === 'pending_review' && event.to === 'active';
      if (event.to === 'rented' || approved) {
        await reports.resolveForListing(
          event.listingId,
          'unavailable',
          { resolution: event.to === 'rented' ? 'rented' : 'reviewed', adminId: null, note: '' },
          now,
        );
      }
      if (event.to === 'pending_review') await reportBlockedNumber(event);
    },

    onChangesSubmitted: (event: { listingId: string; landlordUserId: string }): Promise<void> =>
      reportBlockedNumber(event),

    onAccountVerified: async (event: { userId: string; email: string }): Promise<void> => {
      if (!(await deps.blocklist.has('email', event.email))) return;
      await reports.add(
        { kind: 'blocklist', listingId: null, landlordUserId: event.userId },
        deps.clock.now(),
      );
    },

    onPhotoAdded: async (event: {
      listingId: string;
      landlordUserId: string;
      photoId: string;
      phash: string;
    }): Promise<void> => {
      const near = (hash: string) => hammingDistance(event.phash, hash) <= SAME_PHOTO_MAX_DISTANCE;
      if ((await deps.blocklist.photoHashes()).some(near)) {
        await reports.add(
          {
            kind: 'blocklist',
            listingId: event.listingId,
            landlordUserId: event.landlordUserId,
          },
          deps.clock.now(),
        );
      }
      const others = await rooms.photoHashesExcept(event.landlordUserId);
      const match = others.find((other) => near(other.phash));
      if (match === undefined) return;
      await reports.add(
        {
          kind: 'reused_photo',
          listingId: event.listingId,
          landlordUserId: event.landlordUserId,
          photoId: event.photoId,
          relatedListingId: match.listingId,
        },
        deps.clock.now(),
      );
    },

    summary: () => reports.summary(new Date(deps.clock.now().getTime() - REVIEW_TARGET_MS)),
    onLandlordDeleted: (event: { landlordUserId: string }) =>
      reports.removeAllForLandlord(event.landlordUserId),

    blocklist: () => deps.blocklist.list(),
    block: async (
      adminId: string,
      input: { type: BlocklistType; value: string; reason: string },
    ): Promise<void> => {
      const id = await deps.blocklist.add({ ...input, adminId }, deps.clock.now());
      await deps.audit.record({
        actor: { id: adminId, role: 'admin' },
        action: 'blocklist.added',
        entity: { type: 'blocklist', id },
        meta: { type: input.type },
      });
    },
    unblock: async (adminId: string, id: string): Promise<void> => {
      if (!(await deps.blocklist.remove(id))) throw new AppError('NOT_FOUND');
      await deps.audit.record({
        actor: { id: adminId, role: 'admin' },
        action: 'blocklist.removed',
        entity: { type: 'blocklist', id },
      });
    },
  };
}

export type ModerationService = ReturnType<typeof createModerationService>;
