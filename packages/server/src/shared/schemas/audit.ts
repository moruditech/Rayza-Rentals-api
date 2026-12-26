import { z } from 'zod';

export const AUDIT_ACTOR_ROLES = ['admin', 'landlord', 'system'] as const;
export type AuditActorRole = (typeof AUDIT_ACTOR_ROLES)[number];

/** Query for GET /api/admin/audit-logs. Paging uses a cursor: the `nextCursor` of the previous page. */
export const auditLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z
    .string()
    .regex(/^[0-9a-f]{24}$/, 'Invalid cursor.')
    .optional(),
  action: z.string().max(100).optional(),
  actorId: z.string().max(64).optional(),
  entityType: z.string().max(64).optional(),
  entityId: z.string().max(64).optional(),
});

/** One audit entry as the admin console sees it. It never holds a personal value (FR-A4, NFR-M2). */
export interface AuditLogDto {
  id: string;
  at: string;
  actorId: string | null;
  actorRole: AuditActorRole;
  action: string;
  entity: { type: string; id: string | null };
  /** Names of the fields that changed, never their values. */
  fields: string[];
  /** Codes and counts only. */
  meta: Record<string, string | number | boolean>;
}

export interface AuditLogPageDto {
  items: AuditLogDto[];
  nextCursor: string | null;
}
