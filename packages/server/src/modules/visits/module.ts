import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import type { AuditApi } from '../audit/index.js';
import type { LandlordsApi } from '../landlords/index.js';
import type { ListingsApi } from '../listings/index.js';
import { registerVisitRoutes } from './api/routes.js';
import {
  createVisitService,
  type LegacyRequests,
  type Staff,
} from './application/visit-service.js';
import { createVisitRepository, VISITS_COLLECTION } from './infra/visit-repository.js';
import { createAdoptJob, createTidyJob } from './jobs/visit.jobs.js';

/** Public API of the visits module: inspections and the visited badge. */
export interface VisitsApi {
  /** Requests to arrange and rooms to confirm. */
  countPending(): Promise<number>;
  /** A landlord's visits, for a data export. */
  exportFor(userId: string): Promise<unknown[]>;
}

export function createVisitsModule(
  platform: Platform,
  modules: {
    audit: AuditApi;
    landlords: LandlordsApi;
    listings: ListingsApi;
    staff: () => Promise<Staff[]>;
    legacy: LegacyRequests;
  },
): { module: AppModule; api: VisitsApi } {
  const repository = createVisitRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
    blobs: platform.crypto.blobCipher,
    storage: platform.storage,
  });
  const logger = platform.logger.child({ module: 'visits' });
  const service = createVisitService({
    repository,
    listings: modules.listings.visits,
    condemn: (listingId) => modules.listings.moderation.condemn(listingId),
    landlords: modules.landlords,
    staff: modules.staff,
    legacy: modules.legacy,
    events: platform.events,
    audit: modules.audit,
    clock: platform.clock,
    logger,
    requestLimiter: platform.limiters.database('visit:landlord', { windowMs: 3_600_000, max: 20 }),
  });
  const module: AppModule = {
    name: 'visits',
    collections: [VISITS_COLLECTION],
    registerIndexes: (db) => repository.ensureIndexes(db),
    registerRoutes: (routers) => {
      registerVisitRoutes(routers, service);
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('ListingEdited', 'visits.onEdited', (event) =>
        service.reconcile(event.listingId),
      );
      bus.subscribe('ListingDeleted', 'visits.onListingDeleted', (event) =>
        service.removeOfListing(event.listingId),
      );
      bus.subscribe('LandlordDataDeleted', 'visits.onDeleted', (event) =>
        service.removeOfLandlord(event.landlordUserId),
      );
    },
    registerJobs: (scheduler) => {
      scheduler.register(createAdoptJob(service));
      scheduler.register(createTidyJob(service));
    },
  };
  const api: VisitsApi = {
    countPending: service.countPending,
    exportFor: service.exportFor,
  };
  return { module, api };
}
