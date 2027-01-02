import type { ListingStatus, RoomType } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import { nextStatus, statusesFor, type ListingAction } from '../domain/status-machine.js';
import type { ListingRepository } from '../infra/listing-repository.js';

export interface ModeratedRoom {
  id: string;
  slug: string;
  landlordUserId: string;
  status: ListingStatus;
  areaName: string;
  roomType: RoomType | null;
  rentCents: number | null;
  removed: boolean;
}

/** What the moderation module may do to a room. Listings stays the only writer of its collection (P2). */
export interface ModerationActions {
  find(listingId: string): Promise<ModeratedRoom | null>;
  /** Each returns false if the room's status does not allow it. */
  clearFlag(listingId: string): Promise<boolean>;
  suspend(listingId: string): Promise<boolean>;
  /** Suspends from any state, for a room found to be fake on a visit. */
  condemn(listingId: string): Promise<boolean>;
  remove(listingId: string): Promise<boolean>;
  contactNumbers(listingId: string): Promise<string[]>;
  photoHash(listingId: string, photoId: string | null): Promise<string | undefined>;
  photoHashesExcept(landlordUserId: string): Promise<Array<{ listingId: string; phash: string }>>;
}

export function createModerationActions(deps: {
  listings: ListingRepository;
  events: EventBus;
  clock: Clock;
  logger: Logger;
}): ModerationActions {
  const { listings } = deps;

  async function apply(listingId: string, action: ListingAction): Promise<boolean> {
    const from = statusesFor(action);
    const to = from[0] === undefined ? null : nextStatus(from[0], action);
    if (to === null) return false;
    const changed = await listings.transition(listingId, from, to, deps.clock.now());
    if (changed === null) return false;
    try {
      await deps.events.publish('ListingStatusChanged', {
        listingId,
        landlordUserId: changed.record.landlordUserId,
        from: changed.from,
        to,
      });
    } catch (error) {
      deps.logger.error('A listing status handler failed', { listingId, error });
    }
    return true;
  }

  return {
    find: async (listingId) => {
      const found = await listings.findForModeration(listingId);
      if (found === null) return null;
      const { id, slug, landlordUserId, status, areaName, roomType, rentCents, removed } = found;
      return { id, slug, landlordUserId, status, areaName, roomType, rentCents, removed };
    },
    clearFlag: (id) => apply(id, 'clearFlag'),
    suspend: (id) => apply(id, 'suspend'),
    condemn: async (id) => {
      const found = await listings.findForModeration(id);
      if (found === null || found.removed) return false;
      return found.status === 'suspended' ? true : apply(id, 'condemn');
    },
    remove: (id) => listings.adminSoftDelete(id, deps.clock.now()),
    photoHash: async (listingId, photoId) =>
      (await deps.listings.findForModeration(listingId))?.photos.find(
        (photo) => photo.id === photoId,
      )?.phash,
    contactNumbers: async (id) => {
      const snapshot = await listings.readSnapshot(id);
      if (snapshot === null) return [];
      const { mobile, whatsappNumber } = snapshot.contact;
      return [mobile, whatsappNumber].filter((value): value is string => value !== null);
    },
    photoHashesExcept: (userId) => listings.photoHashesExcept(userId),
  };
}
