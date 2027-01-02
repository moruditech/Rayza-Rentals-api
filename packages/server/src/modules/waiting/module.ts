import { z } from 'zod';
import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import { AppError, areaAlertSchema, waitingJoinSchema } from '../../shared/index.js';
import type { ListingsApi } from '../listings/index.js';
import type { LocationsApi } from '../locations/index.js';
import type { NotificationsApi } from '../notifications/index.js';
import { AREA_ALERTS_COLLECTION, createAreaAlertRepository } from './infra/area-alerts.js';
import { createWaitingRepository, WAITING_COLLECTION } from './infra/repository.js';
import { createWaitingService } from './service.js';

const HOUR = 3_600_000;
const tokenSchema = z.object({ token: z.string().min(20).max(100) });

export interface WaitingApi {
  exportFor(email: string): Promise<unknown[]>;
}

export function createWaitingModule(
  platform: Platform,
  modules: { listings: ListingsApi; locations: LocationsApi; notifications: NotificationsApi },
): { module: AppModule; api: WaitingApi } {
  const repository = createWaitingRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
    blindIndex: platform.crypto.blindIndex,
  });
  const alerts = createAreaAlertRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
    blindIndex: platform.crypto.blindIndex,
  });
  const service = createWaitingService({
    repository,
    alerts,
    locations: modules.locations,
    destroyKey: (ownerId) => platform.crypto.dataKeys.destroyUserKey(ownerId),
    listings: modules.listings,
    notifications: modules.notifications,
    limiter: platform.limiters.database('waiting:ip', { windowMs: HOUR, max: 10 }),
    siteUrl: platform.config.publicSiteUrl,
    clock: platform.clock,
  });

  const module: AppModule = {
    name: 'waiting',
    collections: [WAITING_COLLECTION, AREA_ALERTS_COLLECTION],
    registerIndexes: async (db) => {
      await repository.ensureIndexes(db);
      await alerts.ensureIndexes(db);
    },
    registerRoutes: (routers) => {
      routers.public.post('/listings/:slug/waiting-list', async (req, res) => {
        const { email } = waitingJoinSchema.parse(req.body ?? {});
        await service.join(String(req.params['slug'] ?? ''), email, req.clientIp);
        res.status(204).end();
      });
      routers.public.post('/waiting-list/unsubscribe', async (req, res) => {
        await service.unsubscribe(tokenSchema.parse(req.body ?? {}).token);
        res.status(204).end();
      });
      // A button on the tenant site posts here, so email scanners cannot confirm.
      routers.public.post('/waiting-list/confirm', async (req, res) => {
        if (!(await service.confirm(tokenSchema.parse(req.body ?? {}).token)))
          throw new AppError('NOT_FOUND');
        res.status(204).end();
      });
      routers.public.post('/area-alerts', async (req, res) => {
        await service.watchArea(areaAlertSchema.parse(req.body ?? {}), req.clientIp);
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
  const api: WaitingApi = {
    exportFor: async (email) => [
      ...(await repository.findByEmail(email)),
      ...(await alerts.findByEmail(email)),
    ],
  };
  return { module, api };
}
