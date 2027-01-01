import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import { createVisitorHasher } from '../../platform/crypto/visitor-hash.js';
import type { AuditApi } from '../audit/index.js';
import type { ListingsApi } from '../listings/index.js';
import { registerModerationRoutes } from './api/routes.js';
import { createModerationService } from './application/moderation-service.js';
import { BLOCKLIST_COLLECTION, createBlocklistRepository } from './infra/blocklist-repository.js';
import { createReportRepository, REPORTS_COLLECTION } from './infra/report-repository.js';

const HOUR = 3_600_000;

export interface ModerationApi {
  isBlockedNumber(number: string): Promise<boolean>;
  /** Reports waiting for a reviewer. */
  countOpen(): Promise<number>;
}

export function createModerationModule(
  platform: Platform,
  modules: { audit: AuditApi; listings: ListingsApi },
): { module: AppModule; api: ModerationApi } {
  const getDb = () => platform.db.get();
  const reports = createReportRepository({ getDb, cipher: platform.crypto.fieldCipher });
  const blocklist = createBlocklistRepository({ getDb, blindIndex: platform.crypto.blindIndex });
  const service = createModerationService({
    reports,
    blocklist,
    listings: modules.listings,
    audit: modules.audit,
    events: platform.events,
    clock: platform.clock,
    hashVisitor: createVisitorHasher(platform.crypto.dataKeys),
    // Proposed values.
    reportLimiter: platform.limiters.database('report:ip', { windowMs: HOUR, max: 5 }),
    flagLimiter: platform.limiters.database('flag:ip', { windowMs: HOUR, max: 5 }),
    flagThreshold: platform.config.flagThreshold,
  });

  const module: AppModule = {
    name: 'moderation',
    collections: [REPORTS_COLLECTION, BLOCKLIST_COLLECTION],
    registerIndexes: async (db) => {
      await reports.ensureIndexes(db);
      await blocklist.ensureIndexes(db);
    },
    registerRoutes: (routers) => {
      registerModerationRoutes(routers, service);
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('LandlordDataDeleted', 'moderation.onDeleted', service.onLandlordDeleted);
      bus.subscribe('ListingStatusChanged', 'moderation.onStatusChanged', service.onStatusChanged);
      bus.subscribe(
        'ListingChangesSubmitted',
        'moderation.onChangesSubmitted',
        service.onChangesSubmitted,
      );
      bus.subscribe('PhotoAdded', 'moderation.onPhotoAdded', service.onPhotoAdded);
      bus.subscribe('AccountVerified', 'moderation.onAccountVerified', service.onAccountVerified);
    },
  };
  const api: ModerationApi = {
    isBlockedNumber: (number) => blocklist.has('mobile', number),
    countOpen: service.countOpen,
  };
  return { module, api };
}
