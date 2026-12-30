import { z } from 'zod';
import type { ListingDto, PhotoDto } from './listings.js';

/** Verification documents (FR-L6, NFR-S5). Proposed limits. */
export const MAX_DOCUMENTS = 4;
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

const id = z.string().regex(/^[a-f0-9]{24}$/, 'Choose one from the list.');
const note = z.string().trim().max(500, 'Use 500 characters or fewer.');

const needsReason = (value: { decision: string; reason?: string | undefined }): boolean =>
  value.decision === 'approve' || (value.reason ?? '').length >= 3;
const REASON = { message: 'Give a reason the landlord can act on.', path: ['reason'] };

export const listingDecisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject', 'request_changes']),
    reason: note.optional(),
    /** The version the administrator looked at, so unseen edits are never approved. */
    seenUpdatedAt: z.iso.datetime(),
  })
  .refine(needsReason, REASON);

export const verificationDecisionSchema = z
  .object({ decision: z.enum(['approve', 'reject']), reason: note.optional() })
  .refine(needsReason, REASON);

export const visitRequestSchema = z.object({
  listingId: id,
  note: note.optional(),
  preferredDay: z.iso.date().optional(),
});

export const landlordSearchSchema = z.object({
  q: z.string().trim().min(3, 'Type at least 3 characters.').max(254),
});

export interface VerificationDocumentDto {
  id: string;
  name: string;
  contentType: string;
  size: number;
  /** False once the file has been deleted (NFR-L3). */
  available: boolean;
}

export interface VerificationDto {
  id: string;
  kind: 'documents' | 'visit';
  status: 'submitted' | 'approved' | 'rejected';
  listingId: string | null;
  /** YYYY-MM-DD, for visit requests. */
  preferredDay: string | null;
  note: string;
  reason: string | null;
  documents: VerificationDocumentDto[];
  createdAt: string;
  decidedAt: string | null;
}

export interface AdminVerificationDto extends VerificationDto {
  landlordUserId: string;
  landlordName: string;
  tier: 'registered' | 'documents_checked' | 'visited';
}

export interface AdminLandlordDto {
  userId: string;
  fullName: string;
  email: string;
  mobile: string | null;
  whatsappNumber: string | null;
  tier: string;
  suspended: boolean;
  /** Made by staff and not confirmed by the landlord yet. */
  invited: boolean;
}

type IntegrationState = 'ready' | 'not_configured' | 'failing';

export interface SystemStatusDto {
  database: IntegrationState;
  email: IntegrationState;
  storage: IntegrationState;
  encryption: IntegrationState;
  emailLookup: IntegrationState;
  nameSearch: IntegrationState;
  publicSiteUrl: IntegrationState;
  landlordAppUrl: IntegrationState;
  adminAppUrl: IntegrationState;
  assetsUrl: IntegrationState;
  storageProvider: 'cloudinary' | 'r2' | null;
  heldEmails: number;
}

export interface NumberCheckDto {
  /** When an administrator last reached the landlord on it. */
  confirmedAt: string | null;
  otherAccount: boolean;
  blocked: boolean;
}

/** What tenants still see of a room whose changes wait. */
export interface ApprovedVersionDto {
  rentCents: number | null;
  areaName: string;
  exactAddress: string;
  mobile: string | null;
  whatsappNumber: string | null;
  photos: PhotoDto[];
}

export interface AdminListingDto extends ListingDto {
  mobileCheck: NumberCheckDto | null;
  whatsappCheck: NumberCheckDto | null;
  previous: ApprovedVersionDto | null;
  landlordUserId: string;
  landlordName: string;
  mobile: string | null;
  whatsappNumber: string | null;
  exactAddress: string;
  /** True if the landlord's documents are checked, so the room may be approved (D-01). */
  landlordChecked: boolean;
}
