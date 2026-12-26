import type { Request, Router } from 'express';
import {
  AppError,
  blocklistEntrySchema,
  objectIdSchema,
  reportActionSchema,
  reportSchema,
} from '../../../shared/index.js';
import type { ModerationService } from '../application/moderation-service.js';

const slugOf = (req: Request): string => String(req.params['slug'] ?? '');

function adminId(req: Request): string {
  if (req.auth?.role !== 'admin') throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
}

export function registerModerationRoutes(
  routers: { public: Router; admin: Router },
  service: ModerationService,
): void {
  routers.public.post('/listings/:slug/reports', async (req, res) => {
    await service.report(slugOf(req), reportSchema.parse(req.body ?? {}), req.clientIp);
    res.status(204).end();
  });
  routers.public.post('/listings/:slug/unavailable', async (req, res) => {
    await service.flagUnavailable(slugOf(req), req.clientIp);
    res.status(204).end();
  });

  routers.admin.get('/reports', async (_req, res) => {
    res.json({ items: await service.queue() });
  });
  routers.admin.post('/reports/:id/action', async (req, res) => {
    const input = reportActionSchema.parse(req.body ?? {});
    const id = objectIdSchema.parse(req.params['id']);
    await service.act(adminId(req), id, input.action, input.reason ?? '');
    res.status(204).end();
  });
  routers.admin.get('/report-summary', async (_req, res) => {
    res.json(await service.summary());
  });
  routers.admin.get('/blocklist', async (_req, res) => {
    res.json({ items: await service.blocklist() });
  });
  routers.admin.post('/blocklist', async (req, res) => {
    await service.block(adminId(req), blocklistEntrySchema.parse(req.body ?? {}));
    res.status(204).end();
  });
  routers.admin.delete('/blocklist/:id', async (req, res) => {
    await service.unblock(adminId(req), objectIdSchema.parse(req.params['id']));
    res.status(204).end();
  });
}
