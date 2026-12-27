import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import {
  createNotificationsService,
  type NotificationsApi,
} from './application/notifications-service.js';
import { createOutboxRepository, OUTBOX_COLLECTION } from './infra/outbox-repository.js';
import { createSendOutboxJob } from './jobs/send-outbox.job.js';

export function createNotificationsModule(platform: Platform): {
  module: AppModule;
  api: NotificationsApi;
} {
  const repository = createOutboxRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
    clock: platform.clock,
  });
  const api = createNotificationsService({
    repository,
    clock: platform.clock,
    appUrl: platform.config.landlordAppUrl,
    provider: platform.email,
  });

  const module: AppModule = {
    name: 'notifications',
    collections: [OUTBOX_COLLECTION],
    registerIndexes: (db) => repository.ensureIndexes(db),
    registerRoutes: () => undefined,
    registerSubscriptions: (bus) => {
      bus.subscribe('LandlordDataDeleted', 'notifications.onDeleted', (event) =>
        repository.removeForOwner(event.landlordUserId),
      );
    },
    registerJobs: (scheduler) => {
      scheduler.register(
        createSendOutboxJob({
          repository,
          provider: platform.email,
          clock: platform.clock,
          logger: platform.logger.child({ module: 'notifications' }),
          dailyCap: platform.config.emailDailyCap,
          appUrl: platform.config.landlordAppUrl,
        }),
      );
    },
  };
  return { module, api };
}
