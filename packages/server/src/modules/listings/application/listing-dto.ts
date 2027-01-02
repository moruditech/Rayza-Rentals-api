import type { ListingDto, PropertyDto } from '../../../shared/index.js';
import type { ListingRecord } from '../infra/listing-repository.js';
import type { PropertyRecord } from '../infra/property-repository.js';

/** How a stored listing is shown to its owner. `publicUrl` builds image addresses on the assets domain. */
export function toListingDto(
  record: ListingRecord,
  publicUrl: (key: string) => string | null,
): ListingDto {
  return {
    id: record.id,
    slug: record.slug,
    status: record.status,
    propertyId: record.propertyId,
    area: { id: record.areaId, name: record.areaName, townName: record.townName },
    roomType: record.roomType,
    rentCents: record.rentCents,
    depositCents: record.depositCents,
    inclusions: record.inclusions,
    otherInclusions: record.otherInclusions,
    sharing: record.sharing,
    occupants: record.occupants,
    rules: record.rules,
    description: record.description,
    terms: record.terms,
    availableFrom: record.availableFrom,
    photos: record.photos.map((photo) => ({
      id: photo.id,
      thumbUrl: publicUrl(photo.thumbKey),
      displayUrl: publicUrl(photo.displayKey),
      width: photo.width,
      height: photo.height,
    })),
    changesPending: record.changesSubmittedAt !== null,
    expiresAt: record.expiresAt?.toISOString() ?? null,
    reviewNote: record.reviewNote,
    freeFrom: record.status === 'rented' ? record.freeFrom : null,
    // D-16: a recorded visit shows as Visited, but never lifts a landlord who is not yet checked.
    tier: record.visited && record.tier !== 'registered' ? 'visited' : record.tier,
    visitedAt: record.visited ? (record.visitedAt?.toISOString() ?? null) : null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/** The owner sees the exact address. The public never does (DR-2). */
export function toPropertyDto(record: PropertyRecord): PropertyDto {
  return {
    id: record.id,
    areaId: record.areaId,
    areaName: record.areaName,
    townName: record.townName,
    exactAddress: record.exactAddress,
    latitude: record.latitude,
    longitude: record.longitude,
    landmarks: record.landmarks,
    livesOnProperty: record.livesOnProperty,
  };
}
