import {
  AppError,
  SEARCH_PAGE_SIZE,
  TERM_KEYS,
  type ContactChannel,
  type ListingCardDto,
  type ListingSearch,
  type ListingSearchPageDto,
  type PublicListingDto,
  type SitemapDto,
} from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { MediaApi } from '../../media/index.js';
import type { ListingRecord, ListingRepository } from '../infra/listing-repository.js';
import type { LocationsApi } from '../../locations/index.js';
import { decodeCursor, encodeCursor, facetsOf, matches, pageOf } from '../domain/search.js';
import type { PropertyRepository } from '../infra/property-repository.js';
import { rand, roomLabel } from './wording.js';

/** What the public sees as the tier: a recorded visit shows as Visited (D-16). */
const publicTier = (record: ListingRecord): 'documents_checked' | 'visited' =>
  record.visited || record.tier === 'visited' ? 'visited' : 'documents_checked';

/** Public reads: search, detail and the contact links (FR-T1 to FR-T4, FR-S4, D-01). */
export function createPublicService(deps: {
  listings: ListingRepository;
  properties: PropertyRepository;
  locations: LocationsApi;
  media: MediaApi;
  clock: Clock;
  appUrl: string | null;
}) {
  const url = (key: string) => deps.media.publicUrl(key);

  const toCard = (record: ListingRecord): ListingCardDto => {
    const cover = record.photos[0];
    return {
      slug: record.slug,
      roomType: record.roomType,
      rentCents: record.rentCents ?? 0,
      area: { name: record.areaName, townName: record.townName },
      terms: TERM_KEYS.filter((term) => record.terms[term]).slice(0, 3),
      inclusions: record.inclusions.slice(0, 3),
      // A card shows three items in all.
      otherInclusions: record.otherInclusions.slice(0, Math.max(0, 3 - record.inclusions.length)),
      tier: publicTier(record),
      lastConfirmedAvailableAt: record.lastConfirmedAvailableAt?.toISOString() ?? null,
      freeFrom: record.status === 'rented' ? record.freeFrom : null,
      thumbUrl: cover === undefined ? null : url(cover.thumbKey),
      thumbWidth: cover === undefined ? null : Math.min(cover.width, 480),
      thumbHeight:
        cover === undefined
          ? null
          : Math.round((Math.min(cover.width, 480) * cover.height) / cover.width),
    };
  };

  async function detail(slug: string): Promise<PublicListingDto | null> {
    const open = await deps.listings.findPublicBySlug(slug, deps.clock.now());
    const record = open ?? (await deps.listings.findRentedBySlug(slug));
    if (record === null) return null;
    const snapshot = await deps.listings.readSnapshot(record.id);
    const property = await deps.properties.findOwned(record.landlordUserId, record.propertyId);
    return {
      ...toCard(record),
      // A past or unreviewed date is not shown.
      freeFrom: open === null || record.status !== 'rented' ? null : record.freeFrom,
      taken: open === null,
      visitedAt: record.visited ? (record.visitedAt?.toISOString() ?? null) : null,
      terms: record.terms,
      depositCents: record.depositCents,
      inclusions: record.inclusions,
      otherInclusions: record.otherInclusions,
      sharing: record.sharing,
      occupants: record.occupants,
      rules: record.rules,
      description: record.description,
      availableFrom: record.availableFrom,
      photos: record.photos.map((photo) => ({
        thumbUrl: url(photo.thumbKey),
        displayUrl: url(photo.displayKey),
        width: photo.width,
        height: photo.height,
      })),
      // Never the numbers. They are revealed only by a contact action (FR-S4).
      landlordName: snapshot?.cardName ?? 'Landlord',
      shareImageUrl: record.shareImageKey === null ? null : url(record.shareImageKey),
      landmarks: property?.landmarks ?? null,
      approximateLocation:
        record.approved === null
          ? (property?.publicLocation ?? null)
          : record.approved.publicLocation,
    };
  }

  return {
    search: async (query: ListingSearch): Promise<ListingSearchPageDto> => {
      const now = deps.clock.now();
      let after = null;
      if (query.cursor !== undefined) {
        after = decodeCursor(query.cursor, query.sort);
        if (after === null)
          throw new AppError('VALIDATION_FAILED', { fields: { cursor: ['Invalid page.'] } });
      }
      const rows = await deps.listings.publicRows(now);
      const found = rows.filter((row) => matches(row, query));
      const page = pageOf(found, query.sort, after, SEARCH_PAGE_SIZE);
      const records = await deps.listings.findPublicByIds(page.ids, now);
      return {
        items: records.map(toCard),
        nextCursor: page.next === null ? null : encodeCursor(query.sort, page.next),
        total: found.length,
        facets: facetsOf(rows, query, TERM_KEYS),
      };
    },

    sitemap: async (): Promise<SitemapDto> => {
      const rows = await deps.listings.publicRows(deps.clock.now());
      const places = await deps.locations.listActive();
      return {
        rooms: rows.map((row) => ({ slug: row.slug, updatedAt: row.updatedAt.toISOString() })),
        areas: places
          .filter((place) => place.type === 'area')
          .map(({ id, slug, name }) => ({
            id,
            slug,
            name,
            rooms: rows.filter((row) => row.areaId === id).length,
          })),
      };
    },

    detail,

    /** The saved rooms of one visitor in one request. Rooms that no longer exist are left out. */
    saved: async (slugs: string[]): Promise<PublicListingDto[]> =>
      (await Promise.all([...new Set(slugs)].map(detail))).filter((room) => room !== null),

    /** Resolves a public room for the analytics module, without decrypting anything. */
    resolve: async (slug: string) => {
      const record = await deps.listings.findPublicBySlug(slug, deps.clock.now());
      return record === null
        ? null
        : {
            id: record.id,
            landlordUserId: record.landlordUserId,
            comingSoon: record.status === 'rented',
          };
    },

    /** A rented or coming soon room that people may wait for. */
    resolveWaitable: async (slug: string) => {
      const record = await deps.listings.findRentedBySlug(slug);
      return record === null
        ? null
        : { id: record.id, landlordUserId: record.landlordUserId, areaName: record.areaName };
    },

    /** What an email about a room needs, or null if the room is not live. */
    liveRoom: async (id: string) => {
      const record = await deps.listings.findById(id);
      if (record === null || record.status !== 'active') return null;
      const open = await deps.listings.findPublicBySlug(record.slug, deps.clock.now());
      if (open === null || deps.appUrl === null) return null;
      return {
        areaId: open.areaId,
        areaName: open.areaName,
        rentCents: open.rentCents ?? 0,
        url: `${deps.appUrl}/rooms/${record.slug}`,
      };
    },

    /**
     * The WhatsApp or call link. This is the only place a landlord's number leaves the server (FR-S4).
     * WhatsApp uses the alternative number if there is one, and Call always the mobile number (SDD 4.2).
     */
    contactLink: async (slug: string, channel: ContactChannel) => {
      const record = await deps.listings.findPublicBySlug(slug, deps.clock.now());
      if (record === null) return null;
      const contact = (await deps.listings.readPublicContact(record.id)) ?? {
        mobile: null,
        whatsappNumber: null,
      };
      const number =
        channel === 'call' ? contact.mobile : (contact.whatsappNumber ?? contact.mobile);
      if (number === null) return null;
      if (channel === 'call') return { listingId: record.id, url: `tel:${number}` };
      const link = deps.appUrl === null ? '' : ` ${deps.appUrl}/rooms/${record.slug}`;
      const question =
        record.status === 'rented' && record.freeFrom !== null
          ? `It shows as free from ${record.freeFrom}. Can I view it?`
          : 'Is it still available?';
      const text =
        `Hi, I saw your ${roomLabel(record.roomType)} in ${record.areaName} ` +
        `for ${rand(record.rentCents ?? 0)} a month on Rayza Rentals. ${question}${link}`;
      return {
        listingId: record.id,
        url: `https://wa.me/${number.replace(/^\+/, '')}?text=${encodeURIComponent(text)}`,
      };
    },
  };
}

export type PublicService = ReturnType<typeof createPublicService>;
