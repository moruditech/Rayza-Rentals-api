import { z } from 'zod';
import type { Inclusion, ListingStatus, RoomType, SharingArrangement } from '../enums/index.js';

export const VISIT_STATUSES = [
  'requested',
  'scheduled',
  'in_progress',
  'needs_fixing',
  'to_confirm',
  'visited',
  'expired',
  'declined',
  'not_genuine',
  'replaced',
] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export const VISIT_TABS = [
  'requested',
  'scheduled',
  'in_progress',
  'needs_fixing',
  'to_confirm',
  'visited',
  'due',
] as const;
export type VisitTab = (typeof VISIT_TABS)[number];

export const ROOM_CONDITIONS = ['good', 'fair', 'poor'] as const;
export type RoomCondition = (typeof ROOM_CONDITIONS)[number];

export const VISIT_RESULTS = ['matches', 'differs'] as const;
export type VisitResult = (typeof VISIT_RESULTS)[number];

export const MAX_VISIT_PHOTOS = 8;
export const MAX_VISIT_PHOTO_BYTES = 10 * 1024 * 1024;

const id = z.string().regex(/^[a-f0-9]{24}$/, 'Choose one from the list.');
const note = z.string().trim().max(500, 'Use 500 characters or fewer.');
const day = z.iso.date();

export const visitAskSchema = z.object({
  listingIds: z.array(id).min(1, 'Choose a room.').max(20),
  note: note.optional(),
  preferredDay: day.optional(),
});
export const visitListSchema = z.object({ tab: z.enum(VISIT_TABS) });
export const visitStartSchema = z.object({ listingId: id });
export const visitScheduleSchema = z.object({ agentId: z.string().min(1).max(64), day });
export const visitDeclineSchema = z.object({
  reason: note.min(3, 'Give a reason the landlord can act on.'),
});
export const visitCheckSchema = z.object({
  key: z.string().min(1).max(130),
  result: z.enum(VISIT_RESULTS),
  note: note.optional(),
});
export const visitReportSchema = z.object({
  condition: z.enum(ROOM_CONDITIONS).optional(),
  notes: z.string().trim().max(1000, 'Use 1000 characters or fewer.').optional(),
});
export const visitFinishSchema = z
  .object({
    outcome: z.enum(['visited', 'needs_fixing', 'no_access', 'not_genuine']),
    newDay: day.optional(),
    note: note.optional(),
  })
  .refine((value) => value.outcome !== 'no_access' || value.newDay !== undefined, {
    message: 'Choose a new date.',
    path: ['newDay'],
  });

export type VisitItemKind =
  'address' | 'room_type' | 'sharing' | 'rent' | 'deposit' | 'included' | 'photos' | 'rules';

/** One line of the checklist: what the listing says, and what the agent found. */
export interface VisitItemDto {
  key: string;
  kind: VisitItemKind;
  /** The listed text: the address, the included item or the house rules. */
  text: string | null;
  cents: number | null;
  roomType: RoomType | null;
  sharing: SharingArrangement | null;
  inclusion: Inclusion | null;
  /** Null until checked, and again if the listing changes afterwards. */
  result: VisitResult | null;
  note: string;
  /** The listing changed after this item was checked. */
  changed: boolean;
}

export interface VisitPhotoDto {
  id: string;
  url: string | null;
}

export interface VisitSummaryDto {
  id: string;
  listingId: string;
  status: VisitStatus;
  source: 'landlord' | 'staff';
  roomName: string;
  landlordName: string;
  preferredDay: string | null;
  scheduledDay: string | null;
  agentId: string | null;
  agentName: string | null;
  visitedAt: string | null;
  expiresAt: string | null;
  /** False while documents or the listing still wait for approval: the badge does not show yet. */
  live: boolean;
  createdAt: string;
}

export interface AdminVisitDto extends VisitSummaryDto {
  address: string;
  mobile: string | null;
  whatsappNumber: string | null;
  note: string;
  items: VisitItemDto[];
  /** What the listing still lacks before it can be marked visited. */
  missing: Array<'room_type' | 'rent' | 'sharing' | 'photos'>;
  condition: RoomCondition | null;
  notes: string;
  listingPhotos: VisitPhotoDto[];
  photos: VisitPhotoDto[];
  history: Array<{
    id: string;
    status: VisitStatus;
    at: string;
    agentName: string | null;
    condition: RoomCondition | null;
  }>;
}

export interface VisitRoomDto {
  listingId: string;
  roomName: string;
  status: ListingStatus;
  badge: 'visited' | 'visited_not_live' | null;
  visitedAt: string | null;
  openVisit: { id: string; status: VisitStatus } | null;
}

export interface LandlordVisitDto {
  id: string;
  listingId: string;
  roomName: string;
  status: VisitStatus;
  preferredDay: string | null;
  scheduledDay: string | null;
  declineReason: string | null;
  visitedAt: string | null;
  expiresAt: string | null;
  /** What differs, while it needs fixing. */
  fixes: VisitItemDto[];
}
