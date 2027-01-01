import type { Request, Router } from 'express';
import {
  AppError,
  listingDecisionSchema,
  numberConfirmSchema,
  objectIdSchema,
} from '../../../shared/index.js';
import type { ReviewService } from '../application/review-service.js';

function adminId(req: Request): string {
  if (req.auth?.role !== 'admin') throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
}

export function registerAdminListingRoutes(router: Router, review: ReviewService): void {
  router.get('/listings/queue', async (_req, res) => {
    res.json({ items: await review.queue() });
  });

  router.post('/listings/:id/decision', async (req, res) => {
    const input = listingDecisionSchema.parse(req.body ?? {});
    await review.decide(
      adminId(req),
      objectIdSchema.parse(req.params['id']),
      input.decision,
      input.reason ?? '',
      new Date(input.seenUpdatedAt),
    );
    res.status(204).end();
  });

  router.post('/listings/:id/number-confirmed', async (req, res) => {
    const input = numberConfirmSchema.parse(req.body ?? {});
    await review.confirmNumber(
      adminId(req),
      objectIdSchema.parse(req.params['id']),
      input.channel,
      input.number,
    );
    res.status(204).end();
  });

  router.post('/listings/:id/lift-suspension', async (req, res) => {
    await review.liftSuspension(adminId(req), objectIdSchema.parse(req.params['id']));
    res.status(204).end();
  });

  router.post('/listings/:id/visit', async (req, res) => {
    await review.recordVisit(adminId(req), objectIdSchema.parse(req.params['id']));
    res.status(204).end();
  });
}
