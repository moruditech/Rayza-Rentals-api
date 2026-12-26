import type { AuditActorRole } from '../../../shared/index.js';

/** What a module hands to audit.record(). The audit log never stores personal values (FR-A4, NFR-M2). */
export interface AuditEntryInput {
  readonly actor: { readonly id: string | null; readonly role: AuditActorRole };
  /** Dotted lowercase name, for example "admin.login.succeeded" or "listing.approved". */
  readonly action: string;
  readonly entity: { readonly type: string; readonly id: string | null };
  /** Names of the fields that changed, for example ["mobile"]. Never their values. */
  readonly fields?: readonly string[];
  /** Codes, counts and flags only, for example { tier: "documents_checked" }. No names, emails, numbers or free text. */
  readonly meta?: Readonly<Record<string, string | number | boolean>>;
}

const ACTION = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
const IDENTIFIER = /^[A-Za-z0-9_.-]{1,64}$/;
const META_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
export const MAX_FIELDS = 30;
export const MAX_META_KEYS = 10;

/**
 * Rejects entries that could carry personal values. A violation is a programming error, so it throws:
 * the caller's test fails, rather than a personal value reaching the log.
 */
export function assertSafeAuditEntry(entry: AuditEntryInput): void {
  if (!ACTION.test(entry.action)) throw new RangeError(`Invalid audit action: ${entry.action}`);
  if (!IDENTIFIER.test(entry.entity.type)) throw new RangeError('Invalid audit entity type');
  if (entry.entity.id !== null && !IDENTIFIER.test(entry.entity.id))
    throw new RangeError('Invalid audit entity id');
  if (entry.actor.id !== null && !IDENTIFIER.test(entry.actor.id))
    throw new RangeError('Invalid audit actor id');

  const fields = entry.fields ?? [];
  if (fields.length > MAX_FIELDS) throw new RangeError('Too many audit fields');
  for (const field of fields) {
    if (!IDENTIFIER.test(field)) throw new RangeError(`Invalid audit field name: ${field}`);
  }

  const meta = Object.entries(entry.meta ?? {});
  if (meta.length > MAX_META_KEYS) throw new RangeError('Too many audit meta values');
  for (const [key, value] of meta) {
    if (!IDENTIFIER.test(key)) throw new RangeError(`Invalid audit meta key: ${key}`);
    if (typeof value === 'string' && !META_CODE.test(value)) {
      throw new RangeError(`Audit meta "${key}" must be a short code, not free text`);
    }
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new RangeError(`Audit meta "${key}" is not finite`);
  }
}
