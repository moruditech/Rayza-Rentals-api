import { enforceLimit } from '../../../platform/rate-limit/index.js';
import {
  AppError,
  type AdminStatsDto,
  type ContactChannel,
  type ListingStatsDto,
} from '../../../shared/index.js';
import { sastDayStart, type Clock } from '../../../platform/clock/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { RateLimiter } from '../../../platform/rate-limit/index.js';
import type { ListingsApi } from '../../listings/index.js';
import type { AnalyticsEvent, EventRepository } from '../infra/event-repository.js';
import type { EventBuffer } from './event-buffer.js';

const DAY_MS = 86_400_000;
const SAST_MS = 2 * 3_600_000;

/** The South African calendar date, `back` days ago. */
const sastDate = (now: Date, back: number): string =>
  new Date(now.getTime() + SAST_MS - back * DAY_MS).toISOString().slice(0, 10);

/** View and contact actions, and the numbers landlords see (FR-T4, FR-S4, FR-L9, SM-4). */
export function createAnalyticsService(deps: {
  listings: ListingsApi;
  events: EventRepository;
  buffer: EventBuffer<AnalyticsEvent>;
  hashVisitor: (ip: string, now: Date) => Promise<string>;
  clock: Clock;
  logger: Logger;
  /** Public and cheap, so kept in memory (D-18). */
  viewLimiter: RateLimiter;
  viewPerRoomLimiter: RateLimiter;
  /** Reveals a number, so shared between instances (FR-S4). */
  contactLimiter: RateLimiter;
}) {
  /** Statistics must never break the page: a failure here is logged and ignored. */
  async function record(event: Omit<AnalyticsEvent, 'visitor' | 'at'>, ip: string): Promise<void> {
    try {
      const at = deps.clock.now();
      deps.buffer.add({ ...event, visitor: await deps.hashVisitor(ip, at), at });
    } catch (error) {
      deps.logger.warn('Could not record an event', { error });
    }
  }

  return {
    view: async (
      slug: string,
      ip: string,
      source: 'search' | 'link' | undefined,
    ): Promise<void> => {
      // Over the limit is not an error for the visitor: the view is simply not counted.
      if (!(await deps.viewLimiter.consume(ip)).allowed) return;
      if (!(await deps.viewPerRoomLimiter.consume(`${ip}:${slug}`)).allowed) return;
      const room = await deps.listings.resolvePublic(slug);
      if (room === null) return;
      await record(
        {
          listingId: room.id,
          landlordUserId: room.landlordUserId,
          type: 'view',
          source: source ?? 'none',
        },
        ip,
      );
    },

    /** Returns the link with the landlord's number. Rate limited per visitor (FR-S4). */
    contact: async (slug: string, channel: ContactChannel, ip: string): Promise<string> => {
      await enforceLimit(deps.contactLimiter, ip);
      const room = await deps.listings.resolvePublic(slug);
      const link = await deps.listings.getPublicContact(slug, channel);
      if (room === null || link === null) throw new AppError('NOT_FOUND');
      await record(
        {
          listingId: link.listingId,
          landlordUserId: room.landlordUserId,
          type: channel === 'call' ? 'contact_call' : 'contact_whatsapp',
          source: 'none',
        },
        ip,
      );
      return link.url;
    },

    /** Platform counts for the last 30 days (FR-A7). */
    adminStats: async (): Promise<AdminStatsDto> => {
      await deps.buffer.flush();
      const since = new Date(deps.clock.now().getTime() - 30 * DAY_MS);
      const dates = [6, 5, 4, 3, 2, 1, 0].map((back) => sastDate(deps.clock.now(), back));
      const counted = await deps.events.dailySince(sastDayStart(dates[0] ?? ''));
      return {
        daily: dates.map(
          (date) => counted.find((row) => row.date === date) ?? { date, views: 0, contacts: 0 },
        ),
        days: 30,
        listings: await deps.listings.freshness.countByStatus(),
        ...(await deps.events.totalsSince(since)),
      };
    },

    stats: async (landlordUserId: string, days: number): Promise<ListingStatsDto> => {
      await deps.buffer.flush(); // so the numbers include the last few minutes
      const ids = await deps.listings.idsOwnedBy(landlordUserId);
      const since = new Date(deps.clock.now().getTime() - days * DAY_MS);
      const rows = await deps.events.countsSince(ids, since);
      const split = sastDate(deps.clock.now(), 2);
      const allTime = await deps.events.lifetime(ids, split, sastDayStart(split));
      return {
        days,
        items: ids.map((listingId) => {
          const count = (type: string) =>
            rows.find((row) => row.listingId === listingId && row.type === type)?.count ?? 0;
          return {
            listingId,
            views: count('view'),
            whatsapp: count('contact_whatsapp'),
            calls: count('contact_call'),
            totalViews: allTime.get(listingId)?.views ?? 0,
            totalContacts: allTime.get(listingId)?.contacts ?? 0,
          };
        }),
      };
    },
  };
}

export type AnalyticsService = ReturnType<typeof createAnalyticsService>;
