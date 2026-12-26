import type { Request, Router } from 'express';
import { AppError, contactRequestSchema, viewRequestSchema } from '../../../shared/index.js';
import { z } from 'zod';
import type { AnalyticsService } from '../application/analytics-service.js';

const statsQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });

const slugOf = (req: Request): string => String(req.params['slug'] ?? '');

/** View and contact routes are owned here so the module graph stays one way (Architecture 3.3, A-03). */
export function registerAnalyticsRoutes(
  routers: { public: Router; landlord: Router },
  service: AnalyticsService,
): void {
  routers.public.post('/listings/:slug/view', async (req, res) => {
    const { source } = viewRequestSchema.parse(req.body ?? {});
    await service.view(slugOf(req), req.clientIp, source);
    res.status(204).end();
  });

  routers.public.post('/listings/:slug/contact', async (req, res) => {
    const { channel } = contactRequestSchema.parse(req.body ?? {});
    res.json({ url: await service.contact(slugOf(req), channel, req.clientIp) });
  });

  routers.landlord.get('/stats', async (req, res) => {
    if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
    res.json(await service.stats(req.auth.userId, statsQuery.parse(req.query).days));
  });
}
