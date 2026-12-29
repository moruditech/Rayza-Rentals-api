import { enforceLimit } from '../../../platform/rate-limit/index.js';
import type { Router } from 'express';
import {
  AppError,
  landlordSearchSchema,
  normaliseEmail,
  normaliseSaMobile,
  objectIdSchema,
  type AdminLandlordDto,
} from '../../../shared/index.js';
import type { IdentityDeps } from '../application/deps.js';
import { requireAuth } from './guards.js';

/** Admin search by name, email or mobile (FR-A9, D-26). Behind the admin guard. */
export function registerAdminSearchRoutes(router: Router, context: { deps: IdentityDeps }): void {
  const { deps } = context;

  const load = async (userId: string): Promise<AdminLandlordDto> => ({
    userId,
    ...(await deps.users.loadProfile(userId)),
    tier: await deps.landlords.getTier(userId),
    suspended: (await deps.landlords.getProfile(userId))?.status === 'suspended',
    invited: (await deps.users.findById(userId))?.status === 'invited',
  });

  router.get('/landlords/search', async (req, res) => {
    const adminId = requireAuth(req).userId;
    const { q } = landlordSearchSchema.parse(req.query);
    await enforceLimit(deps.limiters.adminSearch, adminId);
    const mobile = normaliseSaMobile(q);
    const type = q.includes('@') ? 'email' : mobile !== null ? 'mobile' : 'name';
    let ids: string[];
    if (type === 'name') {
      ids = await deps.users.searchByName(q);
    } else {
      const found =
        mobile !== null
          ? await deps.users.findByMobile(mobile)
          : await deps.users.findByEmail(normaliseEmail(q));
      ids = found?.role === 'landlord' ? [found.id] : [];
    }
    // The search text is never recorded.
    await deps.audit.record({
      actor: { id: adminId, role: 'admin' },
      action: 'admin.landlords.searched',
      entity: { type: 'landlord', id: null },
      meta: { type, results: ids.length },
    });
    res.json({ items: await Promise.all(ids.map(load)) });
  });

  router.get('/landlords/:id', async (req, res) => {
    const adminId = requireAuth(req).userId;
    const id = objectIdSchema.parse(req.params['id']);
    if ((await deps.users.findById(id))?.role !== 'landlord') throw new AppError('NOT_FOUND');
    await deps.audit.record({
      actor: { id: adminId, role: 'admin' },
      action: 'admin.landlords.viewed',
      entity: { type: 'landlord', id },
    });
    res.json(await load(id));
  });
}
