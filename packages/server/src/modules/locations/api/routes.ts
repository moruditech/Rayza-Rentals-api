import type { Request, Router } from 'express';
import {
  AppError,
  locationCreateSchema,
  locationUpdateSchema,
  objectIdSchema,
} from '../../../shared/index.js';
import type { AdminLocations, LocationsApi } from '../application/locations-service.js';

/** The signed-in administrator. The admin guard has already checked this, so it is a safety net only. */
function adminId(req: Request): string {
  if (req.auth?.role !== 'admin') throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
}

/** GET /api/locations: towns and areas for the filters and the editor (FR-T2). The list changes rarely. */
export function registerPublicRoutes(router: Router, api: LocationsApi): void {
  router.get('/locations', async (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ items: await api.listActive() });
  });
}

/** /api/admin/locations (FR-A5). Mounted behind the admin guard. */
export function registerAdminRoutes(router: Router, admin: AdminLocations): void {
  router.get('/locations', async (_req, res) => {
    res.json({ items: await admin.list() });
  });

  router.post('/locations', async (req, res) => {
    const input = locationCreateSchema.parse(req.body ?? {});
    res.status(201).json(await admin.create({ id: adminId(req) }, input));
  });

  router.patch('/locations/:id', async (req, res) => {
    const id = objectIdSchema.parse(req.params['id']);
    const changes = locationUpdateSchema.parse(req.body ?? {});
    res.json(await admin.update({ id: adminId(req) }, id, changes));
  });
}
