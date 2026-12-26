import type { Request, Router } from 'express';
import { availabilityAnswerSchema } from '../../../shared/index.js';
import type { AvailabilityService } from '../application/availability-service.js';

const tokenOf = (req: Request): string => String(req.params['token'] ?? '');

export function registerAvailabilityRoutes(router: Router, service: AvailabilityService): void {
  router.get('/availability/:token', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await service.show(tokenOf(req)));
  });
  router.post('/availability/:token', async (req, res) => {
    const { answer } = availabilityAnswerSchema.parse(req.body ?? {});
    await service.answer(tokenOf(req), answer);
    res.status(204).end();
  });
}
