import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import { registerAdminRoutes } from './api/admin.routes.js';
import { createAuditService, type AuditApi } from './application/audit-service.js';
import { AUDIT_COLLECTION, createAuditRepository } from './infra/audit-repository.js';

export function createAuditModule(platform: Platform): { module: AppModule; api: AuditApi } {
  const repository = createAuditRepository(() => platform.db.get());
  const api = createAuditService({ repository, clock: platform.clock });

  const module: AppModule = {
    name: 'audit',
    collections: [AUDIT_COLLECTION],
    registerIndexes: (db) => repository.ensureIndexes(db),
    registerRoutes: (routers) => {
      registerAdminRoutes(routers.admin, api);
    },
  };
  return { module, api };
}
