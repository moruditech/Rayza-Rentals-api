import { z } from 'zod';
import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import { AppError, waitingJoinSchema } from '../../shared/index.js';
import type { ListingsApi } from '../listings/index.js';
import type { NotificationsApi } from '../notifications/index.js';
import { createWaitingRepository, WAITING_COLLECTION } from './infra/repository.js';
import { createWaitingService } from './service.js';

const HOUR = 3_600_000;
const unsubscribeSchema = z.object({ token: z.string().min(20).max(100) });

export interface WaitingApi {
  exportFor(email: string): Promise<unknown[]>;
}

export function createWaitingModule(
  platform: Platform,
  modules: { listings: ListingsApi; notifications: NotificationsApi },
): { module: AppModule; api: WaitingApi } {
  const repository = createWaitingRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
    blindIndex: platform.crypto.blindIndex,
  });
  const service = createWaitingService({
    repository,
    listings: modules.listings,
    notifications: modules.notifications,
    limiter: platform.limiters.database('waiting:ip', { windowMs: HOUR, max: 10 }),
    siteUrl: platform.config.publicSiteUrl,
    clock: platform.clock,
  });

  const module: AppModule = {
    name: 'waiting',
    collections: [WAITING_COLLECTION],
    registerIndexes: (db) => repository.ensureIndexes(db),
    registerRoutes: (routers) => {
      routers.public.post('/listings/:slug/waiting-list', async (req, res) => {
        const { email } = waitingJoinSchema.parse(req.body ?? {});
        await service.join(String(req.params['slug'] ?? ''), email, req.clientIp);
        res.status(204).end();
      });
      routers.public.post('/waiting-list/unsubscribe', async (req, res) => {
        await service.unsubscribe(unsubscribeSchema.parse(req.body ?? {}).token);
        res.status(204).end();
      });
      // The landlord sees only how many are waiting.
      routers.landlord.get('/waiting-list', async (req, res) => {
        if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
        res.json({ items: await service.counts(req.auth.userId) });
      });
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('ListingStatusChanged', 'waiting.onStatusChanged', service.onStatusChanged);
      bus.subscribe('ListingDeleted', 'waiting.onListingDeleted', service.forgetListing);
      bus.subscribe('LandlordDataDeleted', 'waiting.onLandlordDeleted', service.forgetLandlord);
    },
  };
  return { module, api: { exportFor: (email) => repository.findByEmail(email) } };
}
