/**
 * Enumerations shared by server and web.
 * Each enumeration is a readonly tuple (usable by zod) plus a union type.
 *
 * Source: SDD 1.0 (statuses, tiers, terms), SRS 1.0 (FR-L3).
 * Proposed: ROOM_TYPES and REPORT_REASONS are not defined in the documents supplied to this
 * phase. Values below are Proposed and must be confirmed by the owner before Phase 6 and 9.
 */

export const USER_ROLES = ['landlord', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** What an administrator account may do. The permissions are in identity/domain/staff-policy. */
export const STAFF_ROLES = ['super_admin', 'reviewer', 'field_agent'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Listing lifecycle (SDD 6.1). */
export const LISTING_STATUSES = [
  'draft',
  'pending_review',
  'active',
  'flagged',
  'paused',
  'rented',
  'expired',
  'rejected',
  'suspended',
] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

/** Verification tiers (SDD 5.1). "Phone verified" is withdrawn. */
export const VERIFICATION_TIERS = ['registered', 'documents_checked', 'visited'] as const;
export type VerificationTier = (typeof VERIFICATION_TIERS)[number];

/** Tiers whose listings may be public (D-01). */
export const PUBLIC_TIERS = [
  'documents_checked',
  'visited',
] as const satisfies readonly VerificationTier[];

/** Room types, as the design prototypes list them. */
export const ROOM_TYPES = [
  'single_room',
  'bachelor_flat',
  'shared_room',
  'room_with_bathroom',
] as const;
export type RoomType = (typeof ROOM_TYPES)[number];

/** Landlord-stated flexible terms (FR-L3, SDD 9.3). */
export const LISTING_TERMS = [
  'monthToMonth',
  'weeklyPaymentAccepted',
  'noPayslipRequired',
  'shortStayAccepted',
] as const;
export type ListingTerm = (typeof LISTING_TERMS)[number];

/** Report reasons. Proposed, to be confirmed by the owner. */
export const REPORT_REASONS = [
  'suspected_scam',
  'already_rented',
  'wrong_information',
  'asked_to_pay_before_viewing',
  'fake_or_reused_photos',
  'inappropriate_content',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/**
 * What the rent includes. Proposed: the documents do not list the options (FR-L3 says "utilities").
 * To be confirmed by the owner. Adding a value later needs no data change.
 */
export const INCLUSIONS = [
  'water',
  'electricity',
  'own_entrance',
  'kitchen_access',
  'parking',
  'wifi',
  'security',
  'private_bathroom',
  'laundry',
] as const;
export type Inclusion = (typeof INCLUSIONS)[number];

/** Sharing arrangements (FR-L3), as the design prototypes list them. */
export const SHARING_ARRANGEMENTS = [
  'private_room',
  'shared_with_1',
  'shared_with_2_plus',
] as const;
export type SharingArrangement = (typeof SHARING_ARRANGEMENTS)[number];

export const LOCATION_TYPES = ['province', 'town', 'area'] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

/**
 * The landlord-stated terms (FR-L3). Kept here, without the validation library, so the public pages
 * can use it without downloading zod (NFR-P1).
 */
export const TERM_KEYS = [
  'monthToMonth',
  'weeklyPaymentAccepted',
  'noPayslipRequired',
  'shortStayAccepted',
] as const;
export type TermKey = (typeof TERM_KEYS)[number];

/** What can be blocklisted. A match raises an item for review and never refuses anyone automatically. */
export const BLOCKLIST_TYPES = ['mobile', 'email', 'photo_hash'] as const;
