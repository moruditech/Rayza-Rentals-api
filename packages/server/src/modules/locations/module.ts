import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import type { AuditApi } from '../audit/index.js';
import { registerAdminRoutes, registerPublicRoutes } from './api/routes.js';
import { createLocationsService, type LocationsApi } from './application/locations-service.js';
import { createLocationRepository, LOCATIONS_COLLECTION } from './infra/location-repository.js';

export function createLocationsModule(
  platform: Platform,
  modules: { audit: AuditApi },
): { module: AppModule; api: LocationsApi } {
  const repository = createLocationRepository(() => platform.db.get());
  const { api, admin } = createLocationsService({
    repository,
    audit: modules.audit,
    clock: platform.clock,
  });

  const module: AppModule = {
    name: 'locations',
    collections: [LOCATIONS_COLLECTION],
    registerIndexes: (db) => repository.ensureIndexes(db),
    registerRoutes: (routers) => {
      registerPublicRoutes(routers.public, api);
      registerAdminRoutes(routers.admin, admin);
    },
  };
  return { module, api };
}
