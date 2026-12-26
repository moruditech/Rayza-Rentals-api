import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import type { ListingsApi } from '../listings/index.js';
import { registerAnalyticsRoutes } from './api/routes.js';
import { registerAdminStatsRoutes } from './api/admin-stats.routes.js';
import { createRollupJob } from './jobs/rollup.job.js';
import { createAnalyticsService } from './application/analytics-service.js';
import { createEventBuffer } from './application/event-buffer.js';
import {
  createEventRepository,
  DAILY_STATS_COLLECTION,
  EVENTS_COLLECTION,
  type AnalyticsEvent,
} from './infra/event-repository.js';
import { createVisitorHasher } from '../../platform/crypto/visitor-hash.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function createAnalyticsModule(
  platform: Platform,
  modules: { listings: ListingsApi },
): { module: AppModule } {
  const logger = platform.logger.child({ module: 'analytics' });
  const events = createEventRepository(() => platform.db.get());
  const buffer = createEventBuffer<AnalyticsEvent>({
    write: (batch) => events.insertMany(batch),
    logger,
  });
  const service = createAnalyticsService({
    listings: modules.listings,
    events,
    buffer,
    hashVisitor: createVisitorHasher(platform.crypto.dataKeys),
    clock: platform.clock,
    logger,
    // Proposed values, tuned in Phase 10. Mobile networks share addresses between many people,
    // so the contact limit is generous enough for a tenant who compares several rooms.
    viewLimiter: platform.limiters.memory({ windowMs: MINUTE, max: 120 }),
    viewPerRoomLimiter: platform.limiters.memory({ windowMs: HOUR, max: 3 }),
    contactLimiter: platform.limiters.database('contact:ip', { windowMs: HOUR, max: 30 }),
  });

  const module: AppModule = {
    name: 'analytics',
    collections: [EVENTS_COLLECTION, DAILY_STATS_COLLECTION],
    registerIndexes: (db) => events.ensureIndexes(db),
    registerRoutes: (routers) => {
      registerAnalyticsRoutes(routers, service);
      registerAdminStatsRoutes(routers.admin, service.adminStats);
    },
    registerJobs: (scheduler) => {
      scheduler.register(createRollupJob({ events, buffer }));
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('LandlordDataDeleted', 'analytics.onDeleted', async (event) => {
        await buffer.flush();
        await events.removeAllForLandlord(event.landlordUserId);
      });
    },
    onShutdown: () => buffer.flush(),
  };
  return { module };
}
