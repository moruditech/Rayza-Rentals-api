export { createModerationModule, type ModerationApi } from './module.js';

declare module '../../platform/events/event-map.js' {
  interface EventMap {
    /** A report or flag changed a room. Identity emails the landlord, as it alone holds the address. */
    ScamReported: { listingId: string; areaName: string };
    ListingModerated: {
      listingId: string;
      landlordUserId: string;
      outcome: 'restored' | 'suspended' | 'removed';
      areaName: string;
      reason: string;
    };
    /** Enough visitors say a room is taken. Identity emails the administrators. */
    ListingFlagThresholdReached: { listingId: string; areaName: string; flags: number };
  }
}
