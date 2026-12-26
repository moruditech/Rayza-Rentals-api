import type { Router } from 'express';
import type { AdminStatsDto } from '../../../shared/index.js';

/** Counts of listings, views and contacts (FR-A7). Report counts come from moderation. */
export function registerAdminStatsRoutes(router: Router, read: () => Promise<AdminStatsDto>): void {
  router.get('/stats', async (_req, res) => {
    res.json(await read());
  });
}
