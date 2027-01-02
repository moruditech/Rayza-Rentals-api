import type {
  Inclusion,
  ListingStatus,
  RoomType,
  SharingArrangement,
} from '../../../shared/index.js';
import type { MediaApi } from '../../media/index.js';
import type { ListingRecord, ListingRepository } from '../infra/listing-repository.js';
import type { PropertyRepository } from '../infra/property-repository.js';
import { roomName } from './wording.js';

/** What an inspection compares with the room, and where its badge stands. */
export interface VisitFacts {
  id: string;
  landlordUserId: string;
  status: ListingStatus;
  roomName: string;
  propertyId: string;
  areaName: string;
  /** The exact street address. For staff and the owner only (DR-2). */
  address: string;
  roomType: RoomType | null;
  rentCents: number | null;
  depositCents: number | null;
  inclusions: Inclusion[];
  otherInclusions: string[];
  sharing: SharingArrangement | null;
  rules: string[];
  photos: Array<{ id: string; url: string | null }>;
  /** True once an administrator has approved it and it has not been taken down since. */
  approved: boolean;
  /** Null when the room does not carry the badge. */
  visitedAt: Date | null;
  visited: boolean;
  updatedAt: Date;
}

const NOT_APPROVED: readonly ListingStatus[] = ['draft', 'pending_review', 'rejected', 'suspended'];

export function createVisitFacts(deps: {
  listings: ListingRepository;
  properties: PropertyRepository;
  media: MediaApi;
}) {
  async function facts(record: ListingRecord): Promise<VisitFacts> {
    const property = await deps.properties.findOwned(record.landlordUserId, record.propertyId);
    return {
      id: record.id,
      landlordUserId: record.landlordUserId,
      status: record.status,
      roomName: roomName(record.roomType, record.areaName),
      propertyId: record.propertyId,
      areaName: record.areaName,
      address: property?.exactAddress ?? '',
      roomType: record.roomType,
      rentCents: record.rentCents,
      depositCents: record.depositCents,
      inclusions: record.inclusions,
      otherInclusions: record.otherInclusions,
      sharing: record.sharing,
      rules: record.rules,
      photos: record.photos.map((photo) => ({
        id: photo.id,
        url: deps.media.publicUrl(photo.displayKey),
      })),
      approved: record.publishedAt !== null && !NOT_APPROVED.includes(record.status),
      visited: record.visited,
      visitedAt: record.visitedAt,
      updatedAt: record.updatedAt,
    };
  }

  return {
    /** Null once the room is removed. */
    one: async (id: string): Promise<VisitFacts | null> => {
      const record = await deps.listings.findById(id);
      return record === null ? null : facts(record);
    },
    ofLandlord: async (landlordUserId: string): Promise<VisitFacts[]> =>
      Promise.all((await deps.listings.listOwned(landlordUserId)).map(facts)),
  };
}
