import type { AuditLogPageDto } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import { assertSafeAuditEntry, type AuditEntryInput } from '../domain/audit-entry.js';
import type { AuditQuery, AuditRepository } from '../infra/audit-repository.js';

/** Public API of the audit module (Architecture 3.3, Section 3.1). */
export interface AuditApi {
  /** Appends one entry. Throws if the entry could hold a personal value, or if it cannot be saved. */
  record(entry: AuditEntryInput): Promise<void>;
  list(query: AuditQuery): Promise<AuditLogPageDto>;
}

export function createAuditService(deps: { repository: AuditRepository; clock: Clock }): AuditApi {
  return {
    record: async (entry) => {
      assertSafeAuditEntry(entry);
      await deps.repository.append(entry, deps.clock.now());
    },
    list: (query) => deps.repository.find(query),
  };
}
