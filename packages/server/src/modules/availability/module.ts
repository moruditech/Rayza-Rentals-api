import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import type { ListingsApi } from '../listings/index.js';
import { registerAvailabilityRoutes } from './api/routes.js';
import { createAvailabilityService } from './application/availability-service.js';
import { CHECKS_COLLECTION, createCheckRepository } from './infra/check-repository.js';

export function createAvailabilityModule(
  platform: Platform,
  modules: { listings: ListingsApi },
): { module: AppModule } {
  const checks = createCheckRepository(() => platform.db.get());
  const service = createAvailabilityService({
    checks,
    listings: modules.listings,
    events: platform.events,
    clock: platform.clock,
    logger: platform.logger.child({ module: 'availability' }),
  });
  const module: AppModule = {
    name: 'availability',
    collections: [CHECKS_COLLECTION],
    registerIndexes: (db) => checks.ensureIndexes(db),
    registerRoutes: (routers) => {
      registerAvailabilityRoutes(routers.public, service);
    },
    registerJobs: (scheduler) => {
      scheduler.register({
        name: 'availability.reminders',
        schedule: { dailyAtSast: '08:00' },
        run: async () => {
          await service.sendReminders();
        },
      });
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('LandlordDataDeleted', 'availability.onDeleted', service.forget);
    },
  };
  return { module };
}
