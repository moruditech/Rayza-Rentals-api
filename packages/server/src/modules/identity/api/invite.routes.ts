import type { Router } from 'express';
import {
  acceptInviteSchema,
  landlordCreateSchema,
  objectIdSchema,
  staffInviteSchema,
  staffUpdateSchema,
  type UserRole,
} from '../../../shared/index.js';
import type { InviteService } from '../application/invites.js';
import { requireAuth } from './guards.js';

/** Under /api/auth for landlords, /api/admin/auth for staff. No session: the token is the proof. */
export function registerAcceptRoute(
  router: Router,
  path: string,
  role: UserRole,
  invites: InviteService,
): void {
  router.post(path, async (req, res) => {
    await invites.accept(role, acceptInviteSchema.parse(req.body ?? {}));
    res.status(204).end();
  });
}

/** Behind the admin guard, which also checks the role. */
export function registerInviteAdminRoutes(router: Router, invites: InviteService): void {
  router.get('/team', async (_req, res) => {
    res.json({ items: await invites.listStaff() });
  });

  router.post('/team', async (req, res) => {
    const input = staffInviteSchema.parse(req.body ?? {});
    res.status(201).json(await invites.inviteStaff(requireAuth(req).userId, input));
  });

  router.patch('/team/:id', async (req, res) => {
    const id = objectIdSchema.parse(req.params['id']);
    const change = staffUpdateSchema.parse(req.body ?? {});
    res.json(await invites.updateStaff(requireAuth(req).userId, id, change));
  });

  router.post('/team/:id/invite', async (req, res) => {
    const id = objectIdSchema.parse(req.params['id']);
    await invites.resendStaffInvite(requireAuth(req).userId, id);
    res.status(204).end();
  });

  router.post('/landlords', async (req, res) => {
    const input = landlordCreateSchema.parse(req.body ?? {});
    res.status(201).json(await invites.createLandlord(requireAuth(req).userId, input));
  });

  router.post('/landlords/:id/invite', async (req, res) => {
    const id = objectIdSchema.parse(req.params['id']);
    await invites.resendLandlordInvite(requireAuth(req).userId, id);
    res.status(204).end();
  });
}
