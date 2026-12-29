import type { Router } from 'express';
import { AppError, listingSearchSchema, savedListingsSchema } from '../../../shared/index.js';
import type { PublicService } from '../application/public-service.js';

/** GET /api/listings and GET /api/listings/:slug (FR-T1 to FR-T3). No sign-in. */
export function registerPublicListingRoutes(router: Router, service: PublicService): void {
  // Short shared caching: a room that is taken down disappears within a minute.
  const cached = 'public, max-age=60';

  router.get('/sitemap', async (_req, res) => {
    const sitemap = await service.sitemap();
    res.set('Cache-Control', cached).json(sitemap);
  });

  router.get('/listings', async (req, res) => {
    const page = await service.search(listingSearchSchema.parse(req.query));
    res.set('Cache-Control', cached).json(page);
  });

  router.get('/saved-listings', async (req, res) => {
    const { slugs } = savedListingsSchema.parse(req.query);
    res.set('Cache-Control', cached).json({ items: await service.saved(slugs) });
  });

  router.get('/listings/:slug', async (req, res) => {
    const listing = await service.detail(String(req.params['slug'] ?? ''));
    if (listing === null) throw new AppError('NOT_FOUND');
    res.set('Cache-Control', cached).json(listing);
  });
}
