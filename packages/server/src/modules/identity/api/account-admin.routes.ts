import type { Request, Router } from 'express';
import {
  adminEditLandlordSchema,
  changeEmailSchema,
  contactOutcomeSchema,
  dataExportSchema,
  deleteLandlordSchema,
  objectIdSchema,
  suspendSchema,
} from '../../../shared/index.js';
import type { AccountAdminService } from '../application/account-admin.js';
import { requireAuth } from './guards.js';

const idOf = (req: Request): string => objectIdSchema.parse(req.params['id']);

export function registerAccountAdminRoutes(
  router: Router,
  service: AccountAdminService,
  exportData: (
    adminId: string,
    input: { email: string; mobile?: string | undefined },
  ) => Promise<unknown>,
): void {
  // A route that is not in the staff policy, so only a super administrator may call it.
  router.post('/data-export', async (req, res) => {
    const input = dataExportSchema.parse(req.body ?? {});
    res.json(await exportData(requireAuth(req).userId, input));
  });

  router.get('/contact-requests', async (_req, res) => {
    res.json({ items: await service.contactRequests() });
  });
  router.post('/contact-requests/:id/outcome', async (req, res) => {
    const { outcome } = contactOutcomeSchema.parse(req.body ?? {});
    await service.closeContactRequest(requireAuth(req).userId, idOf(req), outcome);
    res.status(204).end();
  });
  router.post('/landlords/:id/change-email', async (req, res) => {
    const input = changeEmailSchema.parse(req.body ?? {});
    await service.changeEmail(requireAuth(req).userId, idOf(req), input);
    res.status(204).end();
  });
  router.post('/landlords/:id/send-reset', async (req, res) => {
    await service.sendPasswordReset(requireAuth(req).userId, idOf(req));
    res.status(204).end();
  });
  router.patch('/landlords/:id', async (req, res) => {
    const input = adminEditLandlordSchema.parse(req.body ?? {});
    await service.editDetails(requireAuth(req).userId, idOf(req), input);
    res.status(204).end();
  });
  router.post('/landlords/:id/suspend', async (req, res) => {
    const { reason } = suspendSchema.parse(req.body ?? {});
    await service.suspend(requireAuth(req).userId, idOf(req), reason);
    res.status(204).end();
  });
  router.post('/landlords/:id/reinstate', async (req, res) => {
    await service.reinstate(requireAuth(req).userId, idOf(req));
    res.status(204).end();
  });
  router.post('/landlords/:id/delete', async (req, res) => {
    deleteLandlordSchema.parse(req.body ?? {});
    await service.deleteLandlord(requireAuth(req).userId, idOf(req));
    res.status(204).end();
  });
}
