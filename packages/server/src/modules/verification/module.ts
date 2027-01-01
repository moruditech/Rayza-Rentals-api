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
  /** Requests waiting for staff. */
  countPending(): Promise<{ documents: number; visits: number }>;
  /** A landlord's requests without the files, for a data export. */
  exportFor(userId: string): Promise<unknown[]>;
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
    events: platform.events,
    logger: platform.logger.child({ module: 'verification' }),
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
  const api: VerificationApi = {
    hasSubmittedDocuments: service.hasSubmittedDocuments,
    countPending: async () => {
      const waiting = await repository.list({ status: 'submitted' });
      const documents = waiting.filter((item) => item.kind === 'documents').length;
      return { documents, visits: waiting.length - documents };
    },
    exportFor: async (userId) => (await service.listOwn(userId)).items,
  };
  return { module, api };
}
