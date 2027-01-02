import { recordDeletedAccount } from '../../platform/backup/index.js';
import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import type { AuditApi } from '../audit/index.js';
import { createLandlordsService, type LandlordsApi } from './application/landlords-service.js';
import { createProfileRepository, PROFILES_COLLECTION } from './infra/profile-repository.js';

export function createLandlordsModule(
  platform: Platform,
  modules: { audit: AuditApi },
): { module: AppModule; api: LandlordsApi } {
  const repository = createProfileRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
    nameIndex: platform.crypto.nameTokens,
  });
  const api = createLandlordsService({
    repository,
    events: platform.events,
    audit: modules.audit,
    clock: platform.clock,
    destroyUserKey: (userId) => platform.crypto.dataKeys.destroyUserKey(userId),
    recordDeletion: async (userId) => {
      try {
        await recordDeletedAccount(
          platform.db.get(),
          platform.storage,
          userId,
          platform.clock.now(),
        );
      } catch (error) {
        // The database copy is written first. Deleting must not wait for storage.
        platform.logger.error('The list of deleted accounts was not copied to storage', { error });
      }
    },
  });
  const module: AppModule = {
    name: 'landlords',
    collections: [PROFILES_COLLECTION],
    registerIndexes: (db) => repository.ensureIndexes(db),
    registerRoutes: () => undefined,
  };
  return { module, api };
}
