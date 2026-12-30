import type { IntegrationStatus } from '../platform/config/types.js';
import type { NotificationsApi } from '../modules/notifications/index.js';
import type { AppModule } from './module.js';
import type { Platform } from './platform.js';

/** GET /api/admin/system/status: the state of each integration, with no secrets (Implementation Plan 5.5). */
export function createSystemModule(
  platform: Platform,
  modules: { notifications: NotificationsApi },
): AppModule {
  const set = (present: boolean): IntegrationStatus => (present ? 'ready' : 'not_configured');
  return {
    name: 'system',
    collections: [],
    registerIndexes: () => Promise.resolve(),
    registerRoutes: (routers) => {
      routers.admin.get('/system/status', async (_req, res) => {
        const { crypto, config, db, email, storage } = platform;
        res.json({
          database: db.status(),
          email: email.status(),
          storage: storage.status(),
          encryption: set(crypto.keyProvider.available),
          emailLookup: set(crypto.blindIndex.available),
          nameSearch: set(crypto.nameTokens.available),
          publicSiteUrl: set(config.publicSiteUrl !== null),
          landlordAppUrl: set(config.landlordAppUrl !== null),
          adminAppUrl: set(config.adminAppUrl !== null),
          // Cloudinary builds its own photo links, so ASSETS_URL is only needed with R2.
          assetsUrl: set(config.cloudinary !== null || config.assetsUrl !== null),
          storageProvider:
            config.cloudinary !== null ? 'cloudinary' : config.r2 !== null ? 'r2' : null,
          heldEmails: await modules.notifications.pendingCount(),
        });
      });
    },
  };
}
