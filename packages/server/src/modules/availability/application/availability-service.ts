import { AppError, type AvailabilityDto } from '../../../shared/index.js';
import { MS_PER_DAY, type Clock } from '../../../platform/clock/index.js';
import { generateToken, hashToken } from '../../../platform/crypto/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { ListingsApi } from '../../listings/index.js';
import type { CheckRepository } from '../infra/check-repository.js';

/** Reminders 3 days and 1 day before expiry (SDD 6.4, Proposed). */
const WINDOWS = [
  { daysBefore: 3, afterDays: 1 },
  { daysBefore: 1, afterDays: 0 },
] as const;

export function createAvailabilityService(deps: {
  checks: CheckRepository;
  listings: ListingsApi;
  events: EventBus;
  clock: Clock;
  logger: Logger;
}) {
  const { checks } = deps;
  const rooms = deps.listings.freshness;

  async function asked(token: string) {
    const hash = hashToken(token);
    const check = await checks.findUnanswered(hash, deps.clock.now());
    const room =
      check === null ? null : await rooms.findAsked(check.listingId, check.listingExpiresAt);
    if (check === null || room === null) throw new AppError('LINK_INVALID');
    return { hash, check, room };
  }

  return {
    sendReminders: async (): Promise<number> => {
      const now = deps.clock.now();
      const later = (days: number) => new Date(now.getTime() + days * MS_PER_DAY);
      let sent = 0;
      for (const window of WINDOWS) {
        const due = await rooms.findExpiring(later(window.afterDays), later(window.daysBefore));
        for (const room of due) {
          const { token, hash } = generateToken();
          const claimed = await checks.claim({
            _id: hash,
            listingId: room.listingId,
            landlordUserId: room.landlordUserId,
            listingExpiresAt: room.expiresAt,
            daysBefore: window.daysBefore,
            sentAt: now,
          });
          if (!claimed) continue;
          try {
            await deps.events.publish('AvailabilityReminderDue', {
              landlordUserId: room.landlordUserId,
              areaName: room.areaName,
              token,
              expiresAt: room.expiresAt,
              days: window.daysBefore,
            });
            sent += 1;
          } catch (error) {
            await checks.release(hash); // tried again at the next run
            deps.logger.error('A reminder could not be queued', {
              listingId: room.listingId,
              error,
            });
          }
        }
      }
      return sent;
    },

    /** Shows the question. Changes nothing, because mail scanners open links (SDD 7). */
    show: async (token: string): Promise<AvailabilityDto> => {
      const { room } = await asked(token);
      const { areaName, roomType, rentCents, expiresAt } = room;
      return { areaName, roomType, rentCents, expiresAt: expiresAt.toISOString() };
    },

    answer: async (token: string, answer: 'available' | 'rented'): Promise<void> => {
      const { hash, check } = await asked(token);
      if (!(await checks.answer(hash, answer, deps.clock.now())))
        throw new AppError('LINK_INVALID');
      const done =
        answer === 'available'
          ? await rooms.confirmAvailable(check.listingId, check.listingExpiresAt)
          : await rooms.markRented(check.listingId);
      if (!done) throw new AppError('LINK_INVALID');
    },

    forget: (event: { landlordUserId: string }) =>
      checks.removeAllForLandlord(event.landlordUserId),
  };
}

export type AvailabilityService = ReturnType<typeof createAvailabilityService>;
