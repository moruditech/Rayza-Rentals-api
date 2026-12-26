import type { Router } from 'express';
import { auditLogQuerySchema } from '../../../shared/index.js';
import type { AuditApi } from '../application/audit-service.js';

/** GET /api/admin/audit-logs (FR-A4). Mounted behind the admin guard. */
export function registerAdminRoutes(router: Router, audit: AuditApi): void {
  router.get('/audit-logs', async (req, res) => {
    const query = auditLogQuerySchema.parse(req.query);
    res.json(await audit.list(query));
  });
}
