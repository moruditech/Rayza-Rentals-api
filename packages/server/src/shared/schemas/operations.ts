import { z } from 'zod';
import { emailSchema, personNameSchema, saMobileSchema } from './common.js';
import type { ListingStatus, RoomType } from '../enums/index.js';

/** Availability, account actions and statistics (FR-L7, FR-A3, FR-A7, FR-A8, NFR-L4). */
export const availabilityAnswerSchema = z.object({ answer: z.enum(['available', 'rented']) });

const reason = z.string().trim().min(3, 'Give a reason.').max(500, 'Use 500 characters or fewer.');

export const changeEmailSchema = z.object({
  email: emailSchema,
  reason,
  /** How the administrator checked who was asking. */
  identityCheck: z.enum(['video_call', 'known_account_details', 'in_person']),
});
export const adminEditLandlordSchema = z
  .object({
    fullName: personNameSchema.optional(),
    mobile: saMobileSchema.optional(),
    /** null removes the separate WhatsApp number. */
    whatsappNumber: saMobileSchema.nullable().optional(),
    reason,
  })
  .refine(
    (value) =>
      value.fullName !== undefined ||
      value.mobile !== undefined ||
      value.whatsappNumber !== undefined,
    'Nothing to change.',
  );
export const suspendSchema = z.object({ reason });
export const deleteLandlordSchema = z.object({ confirm: z.literal('DELETE') });
export const contactOutcomeSchema = z.object({ outcome: z.enum(['resolved', 'rejected']) });

export interface AvailabilityDto {
  areaName: string;
  roomType: RoomType | null;
  rentCents: number | null;
  expiresAt: string;
}
export interface ContactRequestDto {
  id: string;
  name: string;
  mobile: string;
  message: string;
  /** The account registered with that mobile number, if there is one. */
  landlordUserId: string | null;
  createdAt: string;
}
export interface AdminRoomDto {
  id: string;
  status: ListingStatus;
  areaName: string;
  exactAddress: string;
}
export interface AdminStatsDto {
  days: number;
  listings: Partial<Record<ListingStatus, number>>;
  views: number;
  contacts: number;
  /** The last seven days in South African time, oldest first. */
  daily: Array<{ date: string; views: number; contacts: number }>;
}
export interface ReportSummaryDto {
  open: number;
  overdue: number;
  total: number;
}
