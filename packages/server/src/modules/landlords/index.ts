import type { VerificationTier } from '../../shared/index.js';

export type {
  LandlordContact,
  LandlordProfile,
  LandlordsApi,
} from './application/landlords-service.js';
export { isPublicTier, tierRank } from './domain/tiers.js';
export { createLandlordsModule } from './module.js';

declare module '../../platform/events/event-map.js' {
  interface EventMap {
    /** An administrator changed a landlord's verification tier. Listings update their tier and may be hidden (D-01). */
    LandlordTierChanged: { userId: string; tier: VerificationTier; previousTier: VerificationTier };
    /** A landlord's display name changed. Listings refresh the name on their cards. */
    LandlordNameChanged: { userId: string };
    LandlordSuspended: { userId: string };
    LandlordReinstated: { userId: string };
    /** The data key is destroyed. Every module removes its records for this landlord (NFR-L4). */
    LandlordDataDeleted: { landlordUserId: string };
  }
}
