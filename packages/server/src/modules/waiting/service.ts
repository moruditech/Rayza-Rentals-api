import { AppError } from '../../shared/index.js';
import type { Clock } from '../../platform/clock/index.js';
import { generateToken, hashToken } from '../../platform/crypto/index.js';
import { enforceLimit, type RateLimiter } from '../../platform/rate-limit/index.js';
import type { ListingsApi } from '../listings/index.js';
import type { NotificationsApi } from '../notifications/index.js';
import type { WaitingRepository } from './repository.js';

/** A limit per room, so the list cannot be used to flood mailboxes. */
const MAX_PER_ROOM = 200;

export function createWaitingService(deps: {
  repository: WaitingRepository;
  listings: ListingsApi;
  notifications: NotificationsApi;
  limiter: RateLimiter;
  siteUrl: string | null;
  clock: Clock;
}) {
  return {
    join: async (slug: string, email: string, ip: string): Promise<void> => {
      await enforceLimit(deps.limiter, ip);
      const room = await deps.listings.resolveWaitable(slug);
      if (room === null) throw new AppError('NOT_FOUND');
      // Without these the email could never be sent, so do not take the address.
      if (deps.siteUrl === null || !deps.notifications.canSend())
        throw new AppError('FEATURE_UNAVAILABLE');
      if ((await deps.repository.count(room.id)) >= MAX_PER_ROOM)
        throw new AppError('CONFLICT', { message: 'This waiting list is full.' });
      const { token, hash } = generateToken();
      await deps.repository.add(
        {
          listingId: room.id,
          landlordUserId: room.landlordUserId,
          email,
          token,
          tokenHash: hash,
        },
        deps.clock.now(),
      );
    },

    /** Answers the same whether or not the link matched, so it reveals nothing. */
    unsubscribe: (token: string): Promise<void> =>
      deps.repository.removeByToken(hashToken(token)),

    counts: (landlordUserId: string) => deps.repository.countsFor(landlordUserId),

    onStatusChanged: async (event: { listingId: string; to: string }): Promise<void> => {
      if (event.to === 'rented') return deps.repository.reset(event.listingId);
      if (event.to !== 'active') return;
      const room = await deps.listings.liveRoom(event.listingId);
      if (room === null || deps.siteUrl === null) return;
      for (;;) {
        const person = await deps.repository.claim(event.listingId, deps.clock.now());
        if (person === null) return;
        await deps.notifications.enqueue({
          template: 'room_available',
          to: { userId: person.landlordUserId, email: person.email },
          data: {
            areaName: room.areaName,
            url: room.url,
            unsubscribeUrl: `${deps.siteUrl}/unsubscribe?token=${encodeURIComponent(person.token)}`,
          },
        });
      }
    },

    forgetListing: (event: { listingId: string }) =>
      deps.repository.removeForListing(event.listingId),
    forgetLandlord: (event: { landlordUserId: string }) =>
      deps.repository.removeForLandlord(event.landlordUserId),
  };
}

export type WaitingService = ReturnType<typeof createWaitingService>;
