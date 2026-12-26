import type { Router } from 'express';
import { contactAdminSchema } from '../../../shared/index.js';
import type { ContactAdminService } from '../application/contact-admin-service.js';

/** POST /api/contact-admin (FR-L11). Public. The answer is the same for every number. */
export function registerContactAdminRoutes(router: Router, service: ContactAdminService): void {
  router.post('/contact-admin', async (req, res) => {
    await service.submit(contactAdminSchema.parse(req.body ?? {}), req.clientIp);
    res.status(202).json({ received: true });
  });
}
