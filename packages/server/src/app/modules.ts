import type { RequestHandler } from 'express';
import { createAvailabilityModule } from '../modules/availability/index.js';
import { createAuditModule } from '../modules/audit/index.js';
import { createAnalyticsModule } from '../modules/analytics/index.js';
import { createIdentityModule, type IdentityApi } from '../modules/identity/index.js';
import { createLandlordsModule, type LandlordsApi } from '../modules/landlords/index.js';
import { createListingsModule } from '../modules/listings/index.js';
import { createLocationsModule, type LocationsApi } from '../modules/locations/index.js';
import { createMediaModule, type MediaApi } from '../modules/media/index.js';
import { createModerationModule } from '../modules/moderation/index.js';
import { createNotificationsModule } from '../modules/notifications/index.js';
import { createVerificationModule } from '../modules/verification/index.js';
import { createVisitsModule } from '../modules/visits/index.js';
import { createWaitingModule } from '../modules/waiting/index.js';
import { createRentModule } from '../modules/rent/index.js';
import type { AppModule } from './module.js';
import { createSystemModule } from './system-module.js';
import type { Platform } from './platform.js';

export interface ModuleSet {
  readonly modules: AppModule[];
  /** Authentication guards for /api/me and /api/admin. Supplied by the identity module. */
  readonly guards: { landlord: RequestHandler; admin: RequestHandler } | undefined;
  /** Public APIs of modules that scripts need. */
  readonly apis:
    | { identity: IdentityApi; locations: LocationsApi; landlords: LandlordsApi; media: MediaApi }
    | undefined;
}

/**
 * The ordered list of business modules, built after the modules each one may call
 * (Architecture 3.3, Section 4). Phase 5: audit, notifications, identity.
 * Later phases add locations, landlords, listings, media, verification, availability, moderation and analytics.
 */
export function createModules(platform: Platform): ModuleSet {
  const audit = createAuditModule(platform);
  const notifications = createNotificationsModule(platform);
  const locations = createLocationsModule(platform, { audit: audit.api });
  const media = createMediaModule(platform);
  const landlords = createLandlordsModule(platform, { audit: audit.api });
  const verification = createVerificationModule(platform, {
    audit: audit.api,
    landlords: landlords.api,
  });
  const listings = createListingsModule(platform, {
    audit: audit.api,
    landlords: landlords.api,
    locations: locations.api,
    media: media.api,
    documents: { hasSubmitted: (userId) => verification.api.hasSubmittedDocuments(userId) },
    // Identity and moderation are built below, and asked only when a request arrives.
    numbers: {
      usedByAnotherAccount: async (userId, number) => {
        const owner = await identity.api.mobileOwner(number);
        if (owner !== null && owner !== userId) return true;
        return landlords.api.hasWhatsappNumber(number, userId);
      },
      isBlocked: (number) => moderation.api.isBlockedNumber(number),
    },
  });
  const analytics = createAnalyticsModule(platform, { listings: listings.api });
  const moderation = createModerationModule(platform, {
    audit: audit.api,
    listings: listings.api,
  });
  const availability = createAvailabilityModule(platform, { listings: listings.api });
  const waiting = createWaitingModule(platform, {
    listings: listings.api,
    locations: locations.api,
    notifications: notifications.api,
  });
  const rent = createRentModule(platform, {
    listings: listings.api,
    landlords: landlords.api,
    audit: audit.api,
  });
  // Identity is built below, and asked only when a request arrives.
  const visits = createVisitsModule(platform, {
    audit: audit.api,
    landlords: landlords.api,
    listings: listings.api,
    staff: () => identity.api.activeStaff(),
    legacy: {
      pending: () => verification.api.pendingVisitRequests(),
      remove: (id) => verification.api.removeVisitRequest(id),
    },
  });
  const yesterday = () => new Date(platform.clock.now().getTime() - 24 * 60 * 60 * 1000);
  const identity = createIdentityModule(platform, {
    audit: audit.api,
    notifications: notifications.api,
    landlords: landlords.api,
    staffWork: async () => ({
      rooms: await listings.api.countPending(),
      documents: await verification.api.countPending(),
      visits: await visits.api.countPending(),
      reports: await moderation.api.countOpen(),
      failedEmails: await notifications.api.failedSince(yesterday()),
      failedJobs: await platform.scheduler.failedSince(yesterday()),
    }),
    personRecords: async ({ userId, email, mobile }) => ({
      ...(userId === null
        ? {}
        : {
            ...(await listings.api.exportFor(userId)),
            verifications: await verification.api.exportFor(userId),
            visits: await visits.api.exportFor(userId),
          }),
      rent: await rent.api.exportFor({ userId, mobile }),
      waitingList: await waiting.api.exportFor(email),
    }),
  });

  return {
    modules: [
      audit.module,
      notifications.module,
      locations.module,
      media.module,
      landlords.module,
      verification.module,
      listings.module,
      analytics.module,
      moderation.module,
      availability.module,
      waiting.module,
      rent.module,
      visits.module,
      identity.module,
      createSystemModule(platform, { notifications: notifications.api }),
    ],
    guards: identity.api.guards,
    apis: {
      identity: identity.api,
      locations: locations.api,
      landlords: landlords.api,
      media: media.api,
    },
  };
}
