import { z } from 'zod';
import { INCLUSIONS, LOCATION_TYPES, ROOM_TYPES, SHARING_ARRANGEMENTS } from '../enums/index.js';
import type { ListingStatus, LocationType, VerificationTier } from '../enums/index.js';

/** Money is stored as integer cents (DR-1). Limits are Proposed and keep typos out (R9000 instead of R900). */
export const MIN_RENT_CENTS = 10_000;
export const MAX_RENT_CENTS = 2_000_000;
export const MAX_DEPOSIT_CENTS = 2_000_000;
/** A listing needs at least three photos before it can be submitted (FR-L4). */
export const MIN_PHOTOS_TO_SUBMIT = 3;
export const MAX_PHOTOS = 12;

export const objectIdSchema = z.string().regex(/^[0-9a-f]{24}$/, 'Invalid ID.');
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date.');

/* ---------- Locations (FR-A5, DR-3) ---------- */

export interface LocationDto {
  id: string;
  type: LocationType;
  name: string;
  slug: string;
  parentId: string | null;
  active: boolean;
}

export const locationCreateSchema = z.object({
  type: z.enum(LOCATION_TYPES),
  name: z.string().trim().min(2, 'Enter a name.').max(80, 'Use no more than 80 characters.'),
  parentId: objectIdSchema.nullable().default(null),
  latitude: z.number().min(-35).max(-22).optional(),
  longitude: z.number().min(16).max(33).optional(),
});

export const locationUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    active: z.boolean().optional(),
    latitude: z.number().min(-35).max(-22).optional(),
    longitude: z.number().min(16).max(33).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

/* ---------- Properties (FR-L8, DR-2) ---------- */

const propertyFields = z.object({
  areaId: objectIdSchema,
  exactAddress: z
    .string()
    .trim()
    .min(5, 'Enter the street address.')
    .max(200, 'Use no more than 200 characters.'),
  latitude: z
    .number()
    .min(-35, 'Enter a valid location.')
    .max(-22, 'Enter a valid location.')
    .optional(),
  longitude: z
    .number()
    .min(16, 'Enter a valid location.')
    .max(33, 'Enter a valid location.')
    .optional(),
  landmarks: z.string().trim().max(300, 'Use no more than 300 characters.').optional(),
  livesOnProperty: z.boolean().optional(),
});

const coordinatesTogether = (value: {
  latitude?: number | undefined;
  longitude?: number | undefined;
}) => (value.latitude === undefined) === (value.longitude === undefined);
const coordinatesMessage = {
  message: 'Give both the latitude and the longitude, or neither.',
  path: ['latitude'],
};

export const propertyCreateSchema = propertyFields.refine(coordinatesTogether, coordinatesMessage);
export const propertyUpdateSchema = propertyFields
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' })
  .refine(coordinatesTogether, coordinatesMessage);

/** The exact address is private. The owner sees it; the public sees only the area (DR-2). */
export interface PropertyDto {
  id: string;
  areaId: string;
  areaName: string;
  townName: string;
  exactAddress: string;
  latitude: number | null;
  longitude: number | null;
  landmarks: string | null;
  livesOnProperty: boolean;
}

/* ---------- Listings (FR-L2, FR-L3) ---------- */

export const listingTermsSchema = z.object({
  monthToMonth: z.boolean().default(false),
  weeklyPaymentAccepted: z.boolean().default(false),
  noPayslipRequired: z.boolean().default(false),
  shortStayAccepted: z.boolean().default(false),
});
export type ListingTerms = z.output<typeof listingTermsSchema>;

const listingFields = z.object({
  propertyId: objectIdSchema,
  roomType: z.enum(ROOM_TYPES, { error: 'Choose the type of room.' }),
  rentCents: z
    .number({ error: 'Enter the monthly rent.' })
    .int('Enter the rent in whole cents.')
    .min(MIN_RENT_CENTS, 'The rent is too low. Check the amount.')
    .max(MAX_RENT_CENTS, 'The rent is too high. Check the amount.'),
  depositCents: z
    .number({ error: 'Enter the deposit, or 0 if there is none.' })
    .int()
    .min(0, 'The deposit cannot be negative.')
    .max(MAX_DEPOSIT_CENTS, 'The deposit is too high. Check the amount.'),
  inclusions: z.array(z.enum(INCLUSIONS)).max(INCLUSIONS.length),
  /** Anything else included in the rent, in the landlord's words. */
  otherInclusions: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'Write the item, or remove it.')
        .max(100, 'Use no more than 100 characters for an item.'),
    )
    .max(10, 'Add no more than 10 items.'),
  sharing: z.enum(SHARING_ARRANGEMENTS, { error: 'Say whether the room is shared.' }),
  occupants: z.number().int().min(1).max(20).optional(),
  /** One entry per house rule. */
  rules: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'Write the rule, or remove it.')
        .max(100, 'Use no more than 100 characters for a rule.'),
    )
    .max(10, 'Add no more than 10 rules.'),
  description: z.string().trim().max(1000, 'Use no more than 1000 characters.'),
  terms: listingTermsSchema,
  /** Null or absent means no date given yet. */
  availableFrom: dateOnly.nullish(),
});

/** Starting a draft needs only the property. The rest is saved step by step. */
export const listingCreateSchema = z.object({ propertyId: objectIdSchema });

/** A draft can be saved with any of the fields. */
export const listingUpdateSchema = listingFields
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

/** What must be filled in before a listing is submitted for review. */
export const listingCompleteSchema = listingFields.extend({
  inclusions: listingFields.shape.inclusions.default([]),
  otherInclusions: listingFields.shape.otherInclusions.default([]),
  rules: listingFields.shape.rules.default([]),
  description: listingFields.shape.description.default(''),
  terms: listingFields.shape.terms.default({
    monthToMonth: false,
    weeklyPaymentAccepted: false,
    noPayslipRequired: false,
    shortStayAccepted: false,
  }),
});

export const MAX_SAVED_LOOKUP = 50;

/** `?slugs=a,b,c` */
export const savedListingsSchema = z.object({
  slugs: z
    .string()
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(z.string().max(120)).min(1).max(MAX_SAVED_LOOKUP)),
});

export const numberConfirmSchema = z.object({
  channel: z.enum(['mobile', 'whatsapp']),
  number: z.string().min(1).max(20),
});

export const photoOrderSchema = z.object({
  photoIds: z.array(z.string().min(1).max(64)).min(1).max(MAX_PHOTOS),
});

export interface PhotoDto {
  id: string;
  /** 480 px WebP. Null when ASSETS_URL is not set: the app shows a placeholder. */
  thumbUrl: string | null;
  /** 1200 px WebP. */
  displayUrl: string | null;
  width: number;
  height: number;
}

export interface ListingDto {
  id: string;
  slug: string;
  status: ListingStatus;
  propertyId: string;
  area: { id: string; name: string; townName: string } | null;
  roomType: (typeof ROOM_TYPES)[number] | null;
  rentCents: number | null;
  depositCents: number | null;
  inclusions: Array<(typeof INCLUSIONS)[number]>;
  otherInclusions: string[];
  sharing: (typeof SHARING_ARRANGEMENTS)[number] | null;
  occupants: number | null;
  rules: string[];
  description: string;
  terms: ListingTerms;
  availableFrom: string | null;
  photos: PhotoDto[];
  /** Changes to a published room wait for review. Tenants still see the approved version. */
  changesPending: boolean;
  expiresAt: string | null;
  /** Shown to the landlord after a rejection or a request for changes (FR-L5). */
  reviewNote: string | null;
  /** Coming soon: when a rented room will be free. */
  freeFrom: string | null;
  tier: VerificationTier;
  /** The day staff inspected the room. Null without the visited badge. */
  visitedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Coming soon (rented rooms). Null removes it. */
export const comingSoonSchema = z.object({ freeFrom: z.iso.date().nullable() });
