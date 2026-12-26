import { z } from 'zod';
import { BLOCKLIST_TYPES, REPORT_REASONS, type ReportReason } from '../enums/index.js';
import type { ListingStatus, RoomType } from '../enums/index.js';

/** Reports, unavailability flags and the blocklist (FR-T5, FR-S3, FR-A3, FR-A6). */
export const reportSchema = z.object({
  reason: z.enum(REPORT_REASONS),
  details: z.string().trim().max(500, 'Use 500 characters or fewer.').optional(),
});

export const reportActionSchema = z
  .object({
    action: z.enum(['dismiss', 'restore', 'suspend', 'remove']),
    reason: z.string().trim().max(500, 'Use 500 characters or fewer.').optional(),
  })
  .refine((v) => !['suspend', 'remove'].includes(v.action) || (v.reason ?? '').length >= 3, {
    message: 'Give a reason. The landlord will see it.',
    path: ['reason'],
  });

export const blocklistEntrySchema = z.object({
  type: z.enum(BLOCKLIST_TYPES),
  value: z.string().trim().min(5).max(254),
  reason: z.string().trim().min(3, 'Say why this is blocked.').max(200),
});

export type ReportKind = 'report' | 'unavailable' | 'reused_photo' | 'blocklist';
export type ReportAction = z.infer<typeof reportActionSchema>['action'];

export interface AdminReportDto {
  id: string;
  kind: ReportKind;
  reason: ReportReason | null;
  details: string;
  createdAt: string;
  /** Open "no longer available" flags on the room, and how many hide it (FR-S3). */
  flagCount: number;
  flagThreshold: number;
  /** For a reused photo: its hash, so it can be blocklisted. */
  photoHash: string | null;
  /** Open for more than 48 hours (SM-3). */
  overdue: boolean;
  landlordUserId: string;
  room: {
    id: string;
    slug: string;
    status: ListingStatus;
    areaName: string;
    roomType: RoomType | null;
    rentCents: number | null;
    removed: boolean;
  } | null;
  /** The other room using the same photo. */
  relatedRoomId: string | null;
}

export interface BlocklistEntryDto {
  id: string;
  type: (typeof BLOCKLIST_TYPES)[number];
  /** A shortened hash, never the value. */
  hashPreview: string;
  reason: string;
  createdAt: string;
}
