import type { AdminRoomDto, ListingStatus, RoomType } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { LandlordsApi } from '../../landlords/index.js';
import type { MediaApi } from '../../media/index.js';
import type { ListingRecord, ListingRepository } from '../infra/listing-repository.js';
import type { PropertyRepository } from '../infra/property-repository.js';
import type { ApprovedVersions } from './approved.js';

const DAY_MS = 86_400_000;
export const REMOVED_PHOTOS_KEPT_DAYS = 30;

export interface ExpiringRoom {
  listingId: string;
  landlordUserId: string;
  areaName: string;
  roomType: RoomType | null;
  rentCents: number | null;
  expiresAt: Date;
}

/** Expiry, confirmation, the consistency check and deletion (FR-S1, FR-S2, FR-L7, NFR-L4). */
export interface FreshnessActions {
  findExpiring(after: Date, until: Date): Promise<ExpiringRoom[]>;
  /** The room, if it is still active with this expiry date. */
  findAsked(listingId: string, expiresAt: Date): Promise<ExpiringRoom | null>;
  confirmAvailable(listingId: string, seenExpiresAt: Date): Promise<boolean>;
  markRented(listingId: string): Promise<boolean>;
  expireDue(): Promise<number>;
  /** Repairs anything an event handler missed (Architecture 3.3, 7.3). Returns the number fixed. */
  checkConsistency(): Promise<number>;
  countByStatus(): Promise<Partial<Record<ListingStatus, number>>>;
  adminRooms(landlordUserId: string): Promise<AdminRoomDto[]>;
  deleteForLandlord(landlordUserId: string): Promise<void>;
  /** Deletes the images of rooms removed long enough ago. Their hashes are kept. Returns the number of rooms. */
  purgeRemovedPhotos(): Promise<number>;
}

export function createFreshnessActions(deps: {
  listings: ListingRepository;
  properties: PropertyRepository;
  landlords: LandlordsApi;
  media: MediaApi;
  events: EventBus;
  clock: Clock;
  logger: Logger;
  listingExpiryDays: number;
  approved: ApprovedVersions;
}): FreshnessActions {
  const { listings } = deps;

  const toExpiring = (record: ListingRecord & { expiresAt: Date | null }): ExpiringRoom => ({
    listingId: record.id,
    landlordUserId: record.landlordUserId,
    areaName: record.areaName,
    roomType: record.roomType,
    rentCents: record.rentCents,
    expiresAt: record.expiresAt as Date,
  });

  async function announce(record: ListingRecord, from: ListingStatus, to: ListingStatus) {
    try {
      await deps.events.publish('ListingStatusChanged', {
        listingId: record.id,
        landlordUserId: record.landlordUserId,
        from,
        to,
      });
    } catch (error) {
      deps.logger.error('A listing status handler failed', { listingId: record.id, error });
    }
  }

  async function move(listingId: string, from: ListingStatus[], to: ListingStatus) {
    const changed = await listings.transition(listingId, from, to, deps.clock.now());
    if (changed === null) return false;
    await announce(changed.record, changed.from, to);
    return true;
  }

  /** Every stored image of a room, the approved version's included. False if any could not be deleted. */
  async function deleteImages(room: ListingRecord): Promise<boolean> {
    let done = true;
    for (const photo of [...room.photos, ...(room.approved?.photos ?? [])]) {
      done = (await deps.media.deletePhoto(photo)) && done;
    }
    if (room.shareImageKey !== null)
      done = (await deps.media.deleteKey(room.shareImageKey)) && done;
    return done;
  }

  return {
    findExpiring: async (after, until) =>
      (await listings.findActiveExpiring(after, until)).map(toExpiring),

    findAsked: async (listingId, expiresAt) => {
      const room = await listings.findById(listingId);
      if (room === null || room.status !== 'active') return null;
      return room.expiresAt?.getTime() === expiresAt.getTime() ? toExpiring(room) : null;
    },

    confirmAvailable: (listingId, seenExpiresAt) => {
      const now = deps.clock.now();
      const expiresAt = new Date(now.getTime() + deps.listingExpiryDays * DAY_MS);
      return listings.confirm(listingId, seenExpiresAt, expiresAt, now);
    },

    markRented: (listingId) => move(listingId, ['active', 'flagged'], 'rented'),

    expireDue: async () => {
      let count = 0;
      for (const room of await listings.findDueToExpire(deps.clock.now())) {
        if (await move(room.id, ['active'], 'expired')) count += 1;
      }
      return count;
    },

    checkConsistency: async () => {
      let fixed = 0;
      const byLandlord = new Map<string, ListingRecord[]>();
      for (const room of await listings.listActive()) {
        byLandlord.set(room.landlordUserId, [...(byLandlord.get(room.landlordUserId) ?? []), room]);
      }
      for (const [userId, rooms] of byLandlord) {
        const now = deps.clock.now();
        const profile = await deps.landlords.getProfile(userId);
        if (profile === null) continue;
        if (profile.status === 'suspended') {
          await listings.setSuspendedForLandlord(userId, true, now);
        }
        if (rooms.some((room) => room.tier !== profile.tier)) {
          fixed += await listings.setTierForLandlord(userId, profile.tier, now);
        }
        const current = await deps.landlords.getContact(userId);
        if (current === null) continue;
        let stale = false;
        for (const room of rooms) {
          const shown = (await listings.readSnapshot(room.id))?.contact;
          stale ||=
            shown !== undefined &&
            (shown.mobile !== current.mobile || shown.whatsappNumber !== current.whatsappNumber);
        }
        if (!stale) continue;
        for (const room of rooms) await deps.approved.keep(room);
        await listings.setContactForLandlord(userId, current, now);
        for (const room of rooms) {
          await deps.approved.settle(userId, room.id);
          fixed += 1;
        }
      }
      if (fixed > 0) deps.logger.warn('Consistency check fixed listings', { count: fixed });
      return fixed;
    },

    countByStatus: () => listings.countByStatus(),

    adminRooms: async (landlordUserId) => {
      const rooms = await listings.listOwned(landlordUserId);
      return Promise.all(
        rooms.map(async (room) => ({
          id: room.id,
          status: room.status,
          areaName: room.areaName,
          exactAddress:
            (await deps.properties.findOwned(landlordUserId, room.propertyId))?.exactAddress ?? '',
        })),
      );
    },

    purgeRemovedPhotos: async () => {
      const now = deps.clock.now();
      const before = new Date(now.getTime() - REMOVED_PHOTOS_KEPT_DAYS * DAY_MS);
      let count = 0;
      for (const room of await listings.findRemovedBefore(before)) {
        // A failed delete leaves the room to be tried again tomorrow.
        if (!(await deleteImages(room))) continue;
        await listings.markPhotosPurged(room.id, now);
        count += 1;
      }
      return count;
    },

    deleteForLandlord: async (landlordUserId) => {
      for (const room of await listings.allForLandlord(landlordUserId)) await deleteImages(room);
      await listings.removeAllForLandlord(landlordUserId);
      await deps.properties.removeAllForLandlord(landlordUserId);
    },
  };
}
