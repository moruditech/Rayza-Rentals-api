import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import type { AuditApi } from '../audit/index.js';
import type { LandlordsApi } from '../landlords/index.js';
import { registerVerificationRoutes } from './api/routes.js';
import {
  createVerificationService,
  type ListingOwnership,
} from './application/verification-service.js';
import {
  createVerificationRepository,
  VERIFICATIONS_COLLECTION,
} from './infra/verification-repository.js';
import { createDeleteDocumentsJob } from './jobs/delete-documents.job.js';

/** Public API of the verification module (Architecture 3.3, Section 3.1). */
export interface VerificationApi {
  /** A listing cannot be submitted without documents (SDD 6.2). */
  hasSubmittedDocuments(userId: string): Promise<boolean>;
}

export function createVerificationModule(
  platform: Platform,
  modules: { audit: AuditApi; landlords: LandlordsApi; listings: ListingOwnership },
): { module: AppModule; api: VerificationApi } {
  const repository = createVerificationRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
    blobs: platform.crypto.blobCipher,
    storage: platform.storage,
  });
  const service = createVerificationService({
    repository,
    landlords: modules.landlords,
    listings: modules.listings,
    audit: modules.audit,
    clock: platform.clock,
    uploadLimiter: platform.limiters.database('verification:landlord', {
      windowMs: 3_600_000,
      max: 10,
    }),
  });
  const module: AppModule = {
    name: 'verification',
    collections: [VERIFICATIONS_COLLECTION],
    registerIndexes: (db) => repository.ensureIndexes(db),
    registerRoutes: (routers) => {
      registerVerificationRoutes(routers, service);
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('LandlordDataDeleted', 'verification.onDeleted', (event) =>
        repository.removeAll(event.landlordUserId),
      );
    },
    registerJobs: (scheduler) => {
      scheduler.register(
        createDeleteDocumentsJob({
          repository,
          clock: platform.clock,
          logger: platform.logger.child({ module: 'verification' }),
        }),
      );
    },
  };
  return { module, api: { hasSubmittedDocuments: service.hasSubmittedDocuments } };
}
