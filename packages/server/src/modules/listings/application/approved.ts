import type { ListingStatus } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { ListingRecord, ListingRepository } from '../infra/listing-repository.js';
import type { PropertyRepository } from '../infra/property-repository.js';

/** Rooms tenants can see now or soon again. Their changes wait for review while the approved version stays up. */
export const LIVE: readonly ListingStatus[] = ['active', 'flagged', 'paused', 'expired'];

/**
 * The edit-to-review rule (D-09): changes to rent, photos, area, property, address or contact numbers of a published
 * room wait for an administrator. A lower rent is shown at once.
 */
export function createApprovedVersions(deps: {
  listings: ListingRepository;
  properties: PropertyRepository;
  events: EventBus;
  clock: Clock;
  logger: Logger;
}) {
  const { listings } = deps;

  /** Call before changing a review field. */
  async function keep(record: ListingRecord): Promise<void> {
    if (record.publishedAt === null || record.approved !== null) return;
    const property = await deps.properties.findOwned(record.landlordUserId, record.propertyId);
    await listings.keepApproved(record.id, {
      exactAddress: property?.exactAddress ?? '',
      publicLocation: property?.publicLocation ?? null,
    });
  }

  async function differs(record: ListingRecord): Promise<boolean> {
    const { approved } = record;
    if (approved === null) return false;
    const before = await listings.readApprovedPrivate(record.id);
    const contact = (await listings.readSnapshot(record.id))?.contact;
    const property = await deps.properties.findOwned(record.landlordUserId, record.propertyId);
    const ids = (photos: ListingRecord['photos']) =>
      photos
        .map((photo) => photo.id)
        .sort()
        .join();
    return (
      (record.rentCents ?? 0) > (approved.rentCents ?? 0) ||
      ids(record.photos) !== ids(approved.photos) ||
      record.propertyId !== approved.propertyId ||
      record.areaId !== approved.areaId ||
      contact?.mobile !== before?.mobile ||
      contact?.whatsappNumber !== before?.whatsappNumber ||
      (property?.exactAddress ?? '') !== before?.exactAddress ||
      JSON.stringify(property?.publicLocation ?? null) !== JSON.stringify(approved.publicLocation)
    );
  }

  /** Call after changing a review field: queues the change, or forgets the approved copy if nothing is left to check. */
  async function settle(landlordUserId: string, id: string): Promise<boolean> {
    let record = await listings.findOwned(landlordUserId, id);
    if (record === null || record.approved === null || !LIVE.includes(record.status)) {
      return false;
    }
    const { rentCents, approved } = record;
    if (rentCents !== null && approved.rentCents !== null && rentCents < approved.rentCents) {
      await listings.setApprovedRent(id, rentCents);
      record = { ...record, approved: { ...approved, rentCents } };
    }
    if (!(await differs(record))) {
      await listings.clearApproved(id);
      return false;
    }
    await listings.setChangesPending(id, deps.clock.now());
    try {
      await deps.events.publish('ListingChangesSubmitted', { listingId: id, landlordUserId });
    } catch (error) {
      deps.logger.error('A listing change handler failed', { listingId: id, error });
    }
    return true;
  }

  return { keep, settle };
}

export type ApprovedVersions = ReturnType<typeof createApprovedVersions>;
