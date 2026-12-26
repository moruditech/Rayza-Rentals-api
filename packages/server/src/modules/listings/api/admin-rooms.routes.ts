import type { Router } from 'express';
import { AppError, objectIdSchema } from '../../../shared/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { FreshnessActions } from '../application/freshness.js';

/** A landlord's rooms with addresses, used to check who is asking for an email change. */
export function registerAdminRoomRoutes(
  router: Router,
  freshness: FreshnessActions,
  audit: AuditApi,
): void {
  router.get('/landlords/:id/rooms', async (req, res) => {
    if (req.auth?.role !== 'admin') throw new AppError('UNAUTHENTICATED');
    const id = objectIdSchema.parse(req.params['id']);
    const items = await freshness.adminRooms(id);
    await audit.record({
      actor: { id: req.auth.userId, role: 'admin' },
      action: 'admin.rooms.viewed',
      entity: { type: 'landlord', id },
    });
    res.json({ items });
  });
}
