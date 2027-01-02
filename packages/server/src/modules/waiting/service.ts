import { AppError } from '../../shared/index.js';
import type { Clock } from '../../platform/clock/index.js';
import { generateToken, hashToken } from '../../platform/crypto/index.js';
import { enforceLimit, type RateLimiter } from '../../platform/rate-limit/index.js';
import { rand, type ListingsApi } from '../listings/index.js';
import type { LocationsApi } from '../locations/index.js';
import type { NotificationsApi } from '../notifications/index.js';
import type { AreaAlertRepository } from './infra/area-alerts.js';
import type { WaitingRepository } from './infra/repository.js';

/** A limit per room, so the list cannot be used to flood mailboxes. */
const MAX_PER_ROOM = 200;
const MAX_ALERTS_PER_EMAIL = 5;
/** How long a confirmation link works. */
const CONFIRM_MS = 48 * 60 * 60 * 1000;

export function createWaitingService(deps: {
  repository: WaitingRepository;
  alerts: AreaAlertRepository;
  listings: ListingsApi;
  locations: LocationsApi;
  notifications: NotificationsApi;
  limiter: RateLimiter;
  siteUrl: string | null;
  clock: Clock;
  destroyKey: (ownerId: string) => Promise<boolean>;
}) {
  const link = (path: string, token: string) =>
    `${deps.siteUrl ?? ''}${path}?token=${encodeURIComponent(token)}`;

  /** Without these the email could never be sent, so the address is not taken. */
  const requireEmail = () => {
    if (deps.siteUrl === null || !deps.notifications.canSend())
      throw new AppError('FEATURE_UNAVAILABLE');
  };

  const expiry = () => new Date(deps.clock.now().getTime() + CONFIRM_MS);

  return {
    join: async (slug: string, email: string, ip: string): Promise<void> => {
      await enforceLimit(deps.limiter, ip);
      const room = await deps.listings.resolveWaitable(slug);
      if (room === null) throw new AppError('NOT_FOUND');
      requireEmail();
      if ((await deps.repository.count(room.id)) >= MAX_PER_ROOM)
        throw new AppError('CONFLICT', { message: 'This waiting list is full.' });
      const { token, hash } = generateToken();
      const added = await deps.repository.add(
        {
          listingId: room.id,
          landlordUserId: room.landlordUserId,
          email,
          token,
          tokenHash: hash,
        },
        deps.clock.now(),
        expiry(),
      );
      // One confirmation per address and room, so the form cannot be used to send many.
      if (!added) return;
      await deps.notifications.enqueue({
        template: 'waiting_confirm',
        to: { userId: room.landlordUserId, email },
        data: { areaName: room.areaName, url: link('/confirm', token) },
      });
    },

    watchArea: async (
      input: { email: string; areaId: string; maxRentCents?: number | undefined },
      ip: string,
    ): Promise<void> => {
      await enforceLimit(deps.limiter, ip);
      const area = await deps.locations.resolveArea(input.areaId);
      if (area === null) throw new AppError('NOT_FOUND');
      requireEmail();
      if ((await deps.alerts.countFor(input.email)) >= MAX_ALERTS_PER_EMAIL) return;
      const { token, hash } = generateToken();
      const maxRentCents = input.maxRentCents ?? null;
      const id = await deps.alerts.add(
        {
          areaId: area.areaId,
          areaName: area.areaName,
          maxRentCents,
          email: input.email,
          token,
          tokenHash: hash,
        },
        deps.clock.now(),
        expiry(),
      );
      if (id === null) return;
      await deps.notifications.enqueue({
        template: 'area_alert_confirm',
        to: { userId: id, email: input.email },
        data: {
          areaName: area.areaName,
          upTo: maxRentCents === null ? '' : ` up to ${rand(maxRentCents)} a month`,
          url: link('/confirm', token),
        },
      });
    },

    /** False if the link is unknown, already used or too old. */
    confirm: async (token: string): Promise<boolean> => {
      const hash = hashToken(token);
      const now = deps.clock.now();
      return (await deps.repository.confirm(hash, now)) || (await deps.alerts.confirm(hash, now));
    },

    /** Answers the same whether or not the link matched, so it reveals nothing. */
    unsubscribe: async (token: string): Promise<void> => {
      const hash = hashToken(token);
      await deps.repository.removeByToken(hash);
      const alertId = await deps.alerts.removeByToken(hash);
      if (alertId !== null) await deps.destroyKey(alertId);
    },

    counts: (landlordUserId: string) => deps.repository.countsFor(landlordUserId),

    onStatusChanged: async (event: { listingId: string; to: string }): Promise<void> => {
      if (event.to === 'rented') {
        await deps.alerts.reset(event.listingId);
        return deps.repository.reset(event.listingId);
      }
      if (event.to !== 'active') return;
      const room = await deps.listings.liveRoom(event.listingId);
      if (room === null || deps.siteUrl === null) return;
      for (;;) {
        const person = await deps.repository.claim(event.listingId, deps.clock.now());
        if (person === null) break;
        await deps.notifications.enqueue({
          template: 'room_available',
          to: { userId: person.landlordUserId, email: person.email },
          data: {
            areaName: room.areaName,
            url: room.url,
            unsubscribeUrl: link('/unsubscribe', person.token),
          },
        });
      }
      for (;;) {
        const person = await deps.alerts.claim({ listingId: event.listingId, ...room });
        if (person === null) return;
        await deps.notifications.enqueue({
          template: 'area_room',
          to: { userId: person.id, email: person.email },
          data: {
            areaName: room.areaName,
            rent: rand(room.rentCents),
            url: room.url,
            unsubscribeUrl: link('/unsubscribe', person.token),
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
