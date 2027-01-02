import { z } from 'zod';
import { ROOM_TYPES, TERM_KEYS, type RoomType, type VerificationTier } from '../enums/index.js';
import { normaliseSaMobile } from '../policies/mobile.js';
import { objectIdSchema, type ListingTerms } from './listings.js';

export { TERM_KEYS };

/** Cards per page (Detailed Design: search, 12 cards per page). */
export const SEARCH_PAGE_SIZE = 12;

const cents = z.coerce.number().int().min(0).max(100_000_000);

/** Search filters, read from the query string (FR-T2, FR-T7, D-17). Unknown filters are ignored. */
export const listingSearchSchema = z.object({
  areaId: objectIdSchema.optional(),
  minRentCents: cents.optional(),
  maxRentCents: cents.optional(),
  roomType: z.enum(ROOM_TYPES).optional(),
  /** Comma separated. A room must have every term listed. */
  terms: z
    .string()
    .max(200)
    .optional()
    .transform((value) =>
      (value ?? '')
        .split(',')
        .filter((term): term is (typeof TERM_KEYS)[number] =>
          (TERM_KEYS as readonly string[]).includes(term),
        ),
    ),
  visitedOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  utilitiesOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  sharing: z.enum(['private', 'shared']).optional(),
  availableBy: z.iso.date().optional(),
  sort: z.enum(['recent', 'rent_asc', 'rent_desc', 'verification']).default('recent'),
  cursor: z.string().max(200).optional(),
});
export type ListingSearch = z.output<typeof listingSearchSchema>;

export const contactChannelSchema = z.enum(['whatsapp', 'call']);
export type ContactChannel = z.infer<typeof contactChannelSchema>;

export const contactRequestSchema = z.object({ channel: contactChannelSchema });

export const viewRequestSchema = z.object({ source: z.enum(['search', 'link']).optional() });

/** Contact Admin, for a landlord who has lost access to their email (D-02, FR-L11). */
export const contactAdminSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(100),
  mobile: z
    .string()
    .trim()
    .transform((value, ctx) => {
      const mobile = normaliseSaMobile(value);
      if (mobile === null) {
        ctx.addIssue({ code: 'custom', message: 'Enter a South African mobile number.' });
        return z.NEVER;
      }
      return mobile;
    }),
  message: z.string().trim().min(10, 'Tell us what happened.').max(1000),
});

/** Public listing card (SDD 13.2). Nothing private: no address, no landlord details. */
export interface ListingCardDto {
  slug: string;
  roomType: RoomType | null;
  rentCents: number;
  area: { name: string; townName: string };
  /** At most three of the terms the landlord accepts. */
  terms: Array<(typeof TERM_KEYS)[number]>;
  /** At most three of what the rent includes. The room page lists them all. */
  inclusions: string[];
  otherInclusions: string[];
  tier: Exclude<VerificationTier, 'registered'>;
  lastConfirmedAvailableAt: string | null;
  /** Set on a rented room that is coming soon: the date it will be free. */
  freeFrom: string | null;
  thumbUrl: string | null;
  thumbWidth: number | null;
  thumbHeight: number | null;
}

export interface ListingSearchPageDto {
  items: ListingCardDto[];
  nextCursor: string | null;
  /** Rooms matching every filter, across all pages. */
  total: number;
  facets: {
    areas: Record<string, number>;
    roomTypes: Record<string, number>;
    terms: Record<string, number>;
    utilities: number;
    sharing: { private: number; shared: number };
    visited: number;
    rentHistogram: number[];
    withoutMaxRent: number;
  };
}

/** GET /api/sitemap: every public room and every active area (NFR-P1, SEO). */
export interface SitemapDto {
  rooms: Array<{ slug: string; updatedAt: string }>;
  areas: Array<{ id: string; slug: string; name: string; rooms: number }>;
}

/** Public listing page (SDD 13.3). Decrypted display fields only. The numbers are never included (FR-S4). */
export interface PublicListingDto extends Omit<ListingCardDto, 'terms'> {
  /** The day staff inspected the room, while it carries the badge. */
  visitedAt: string | null;
  /** Rented. The page stays open for the waiting list, and the landlord cannot be contacted. */
  taken: boolean;
  depositCents: number | null;
  inclusions: string[];
  otherInclusions: string[];
  sharing: string | null;
  occupants: number | null;
  rules: string[];
  description: string;
  terms: ListingTerms;
  availableFrom: string | null;
  photos: Array<{
    thumbUrl: string | null;
    displayUrl: string | null;
    width: number;
    height: number;
  }>;
  landlordName: string;
  shareImageUrl: string | null;
  /** The landlord's public hint, such as "Near the clinic". Never the address. */
  landmarks: string | null;
  /** Rounded to about 1 km, or the area centre. Null if neither is known. */
  approximateLocation: { lat: number; lng: number } | null;
}

export interface ListingStatsDto {
  days: number;
  items: Array<{
    listingId: string;
    views: number;
    whatsapp: number;
    calls: number;
    /** Since the room was first listed, whatever `days` says. Contacts are WhatsApp and calls. */
    totalViews: number;
    totalContacts: number;
  }>;
}
