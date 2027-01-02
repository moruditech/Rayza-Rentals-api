import type { ContactChannel, ListingStatus } from '../../shared/index.js';
import { copyPhotos, PHOTO_COPIES_COLLECTION } from '../../platform/backup/index.js';
import { createPhotoCopyBucket } from '../../platform/storage/index.js';
import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import type { AuditApi } from '../audit/index.js';
import type { LandlordsApi } from '../landlords/index.js';
import type { LocationsApi } from '../locations/index.js';
import type { MediaApi } from '../media/index.js';
import { registerLandlordRoutes } from './api/landlord.routes.js';
import {
  createModerationActions,
  type ModerationActions,
} from './application/moderation-actions.js';
import { createFreshnessActions, type FreshnessActions } from './application/freshness.js';
import {
  createExpireJob,
  createConsistencyJob,
  createPhotoPurgeJob,
} from './jobs/freshness.jobs.js';
import { createListingsService, type DocumentsGate } from './application/listings-service.js';
import { registerPublicListingRoutes } from './api/public.routes.js';
import { createPublicService } from './application/public-service.js';
import { registerAdminRoomRoutes } from './api/admin-rooms.routes.js';
import { registerAdminListingRoutes } from './api/admin.routes.js';
import { createReviewService, type NumberChecks } from './application/review-service.js';
import { createApprovedVersions } from './application/approved.js';
import { createPropertiesService } from './application/properties-service.js';
import { roomName } from './application/wording.js';
import { createVisitFacts, type VisitFacts } from './application/visit-facts.js';
import { createListingRepository, LISTINGS_COLLECTION } from './infra/listing-repository.js';
import { createPropertyRepository, PROPERTIES_COLLECTION } from './infra/property-repository.js';

const HOUR = 3_600_000;

/** Public API of the listings module (Architecture 3.3, Section 3.1). Read only for other modules. */
export interface ListingsApi {
  /** A room that is public right now, or null. Decrypts nothing. */
  resolvePublic(
    slug: string,
  ): Promise<{ id: string; landlordUserId: string; comingSoon?: boolean } | null>;
  /** A rented or coming soon room that people may wait for. */
  resolveWaitable(
    slug: string,
  ): Promise<{ id: string; landlordUserId: string; areaName: string } | null>;
  /** The area, rent and address of a live room, for an email. */
  liveRoom(
    id: string,
  ): Promise<{ areaId: string; areaName: string; rentCents: number; url: string } | null>;
  /** The landlord's own room, or null. */
  ownedRoom(
    landlordUserId: string,
    id: string,
  ): Promise<{ id: string; status: ListingStatus } | null>;
  /** "Single room in Klarinet", for a room the landlord owns. */
  roomName(landlordUserId: string, id: string): Promise<string>;
  /** The WhatsApp or call link for a public room. The only place a number leaves the server (FR-S4). */
  getPublicContact(
    slug: string,
    channel: ContactChannel,
  ): Promise<{ listingId: string; url: string } | null>;
  /** Run before a rented room is listed again. It throws to stop it. */
  /** Rooms waiting for a reviewer. */
  countPending(): Promise<number>;
  /** A landlord's properties and rooms, for a data export. */
  exportFor(userId: string): Promise<{ properties: unknown[]; rooms: unknown[] }>;
  beforeRelist(check: (landlordUserId: string, id: string) => Promise<void>): void;
  idsOwnedBy(landlordUserId: string): Promise<string[]>;
  /** What an inspection checks a room against. */
  readonly visits: {
    one(id: string): Promise<VisitFacts | null>;
    ofLandlord(landlordUserId: string): Promise<VisitFacts[]>;
    setVisited(id: string, visitedAt: Date | null): Promise<void>;
    visitedIds(): Promise<string[]>;
  };
  readonly moderation: ModerationActions;
  readonly freshness: FreshnessActions;
}

export function createListingsModule(
  platform: Platform,
  modules: {
    audit: AuditApi;
    landlords: LandlordsApi;
    locations: LocationsApi;
    media: MediaApi;
    documents: DocumentsGate;
    numbers: NumberChecks;
  },
): { module: AppModule; api: ListingsApi } {
  const getDb = () => platform.db.get();
  const cipher = platform.crypto.fieldCipher;
  const listingsRepo = createListingRepository({ getDb, cipher });
  const propertiesRepo = createPropertyRepository({ getDb, cipher });

  const approved = createApprovedVersions({
    listings: listingsRepo,
    properties: propertiesRepo,
    events: platform.events,
    clock: platform.clock,
    logger: platform.logger.child({ module: 'listings' }),
  });
  const properties = createPropertiesService({
    approved,
    events: platform.events,
    logger: platform.logger.child({ module: 'listings' }),
    properties: propertiesRepo,
    listings: listingsRepo,
    locations: modules.locations,
    audit: modules.audit,
    clock: platform.clock,
  });
  const relistChecks: Array<(landlordUserId: string, id: string) => Promise<void>> = [];
  const listings = createListingsService({
    beforeRelist: async (userId, id) => {
      for (const check of relistChecks) await check(userId, id);
    },
    approved,
    listings: listingsRepo,
    properties: propertiesRepo,
    locations: modules.locations,
    landlords: modules.landlords,
    media: modules.media,
    documents: modules.documents,
    events: platform.events,
    audit: modules.audit,
    clock: platform.clock,
    ids: platform.ids,
    logger: platform.logger.child({ module: 'listings' }),
    photoLimiter: platform.limiters.database('photo:landlord', { windowMs: HOUR, max: 60 }),
    listingExpiryDays: platform.config.listingExpiryDays,
  });

  const review = createReviewService({
    numbers: modules.numbers,
    listings: listingsRepo,
    properties: propertiesRepo,
    landlords: modules.landlords,
    media: modules.media,
    events: platform.events,
    audit: modules.audit,
    clock: platform.clock,
    logger: platform.logger.child({ module: 'listings' }),
    listingExpiryDays: platform.config.listingExpiryDays,
  });

  const publicReads = createPublicService({
    listings: listingsRepo,
    properties: propertiesRepo,
    locations: modules.locations,
    media: modules.media,
    clock: platform.clock,
    appUrl: platform.config.publicSiteUrl,
  });

  const freshness = createFreshnessActions({
    approved,
    listings: listingsRepo,
    properties: propertiesRepo,
    landlords: modules.landlords,
    media: modules.media,
    events: platform.events,
    clock: platform.clock,
    logger: platform.logger.child({ module: 'listings' }),
    listingExpiryDays: platform.config.listingExpiryDays,
  });

  const module: AppModule = {
    name: 'listings',
    collections: [PROPERTIES_COLLECTION, LISTINGS_COLLECTION, PHOTO_COPIES_COLLECTION],
    registerIndexes: async (db) => {
      await listingsRepo.ensureIndexes(db);
      await propertiesRepo.ensureIndexes(db);
    },
    registerRoutes: (routers) => {
      registerLandlordRoutes(routers.landlord, { properties, listings });
      registerAdminListingRoutes(routers.admin, review);
      registerAdminRoomRoutes(routers.admin, freshness, modules.audit);
      registerPublicListingRoutes(routers.public, publicReads);
    },
    registerJobs: (scheduler) => {
      scheduler.register(createExpireJob(freshness));
      scheduler.register(createConsistencyJob(freshness));
      scheduler.register(createPhotoPurgeJob(freshness));
      const { photoBackup } = platform.config;
      if (photoBackup === null) return;
      const target = createPhotoCopyBucket(photoBackup);
      scheduler.register({
        name: 'listings.photoCopy',
        schedule: { dailyAtSast: '02:00' },
        lockMs: 30 * 60 * 1000,
        run: async ({ now, logger: jobLogger }) => {
          const result = await copyPhotos({
            db: getDb(),
            source: platform.storage.publicBucket,
            target,
            keys: await listingsRepo.photoKeys(),
            now,
          });
          jobLogger.info('Photos copied', result);
          // Fails the job, so the daily staff summary says so.
          if (result.failed > 0) throw new Error(`${result.failed} photos could not be copied`);
        },
      });
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('LandlordSuspended', 'listings.onSuspended', (event) =>
        listingsRepo.setSuspendedForLandlord(event.userId, true, platform.clock.now()),
      );
      bus.subscribe('LandlordReinstated', 'listings.onReinstated', (event) =>
        listingsRepo.setSuspendedForLandlord(event.userId, false, platform.clock.now()),
      );
      bus.subscribe('LandlordDataDeleted', 'listings.onDeleted', (event) =>
        freshness.deleteForLandlord(event.landlordUserId),
      );
      bus.subscribe('LandlordTierChanged', 'listings.onTierChanged', (event) =>
        listings.onTierChanged(event.userId, event.tier),
      );
      bus.subscribe('LandlordNameChanged', 'listings.onNameChanged', (event) =>
        listings.onNameChanged(event.userId),
      );
      bus.subscribe('ContactNumbersChanged', 'listings.onContactNumbersChanged', (event) =>
        listings.onContactNumbersChanged(event.userId),
      );
    },
  };
  const api: ListingsApi = {
    beforeRelist: (check) => {
      relistChecks.push(check);
    },
    countPending: review.countPending,
    exportFor: async (userId) => ({
      properties: await properties.list(userId),
      rooms: await listings.list(userId),
    }),
    resolvePublic: publicReads.resolve,
    resolveWaitable: publicReads.resolveWaitable,
    liveRoom: publicReads.liveRoom,
    ownedRoom: async (userId, id) => {
      const record = await listingsRepo.findOwned(userId, id);
      return record === null ? null : { id: record.id, status: record.status };
    },
    roomName: async (userId, id) => {
      const record = await listingsRepo.findOwned(userId, id);
      return record === null ? 'Room' : roomName(record.roomType, record.areaName);
    },
    getPublicContact: publicReads.contactLink,
    idsOwnedBy: (userId) => listingsRepo.idsOwnedBy(userId),
    visits: {
      ...createVisitFacts({
        listings: listingsRepo,
        properties: propertiesRepo,
        media: modules.media,
      }),
      setVisited: async (id, visitedAt) => {
        await listingsRepo.setVisited(id, visitedAt, platform.clock.now());
      },
      visitedIds: () => listingsRepo.visitedIds(),
    },
    freshness,
    moderation: createModerationActions({
      listings: listingsRepo,
      events: platform.events,
      clock: platform.clock,
      logger: platform.logger.child({ module: 'listings' }),
    }),
  };
  return { module, api };
}
