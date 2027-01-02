import type { ListingStatus } from '../../shared/index.js';

export type { DocumentsGate } from './application/listings-service.js';
export type { FreshnessActions, ExpiringRoom } from './application/freshness.js';
export type { ModerationActions, ModeratedRoom } from './application/moderation-actions.js';
export { createListingsModule, type ListingsApi } from './module.js';

declare module '../../platform/events/event-map.js' {
  interface EventMap {
    /** A landlord deleted a listing. Its waiting list and rent records go with it. */
    ListingDeleted: { listingId: string; landlordUserId: string };
    /** A listing changed status. Analytics and moderation react (Architecture 3.3, Section 7.2). */
    ListingStatusChanged: {
      listingId: string;
      landlordUserId: string;
      from: ListingStatus;
      to: ListingStatus;
    };
    /** An administrator decided on a listing. Identity emails the landlord, as it alone holds the address. */
    ListingReviewed: {
      listingId: string;
      landlordUserId: string;
      outcome:
        | 'approved'
        | 'rejected'
        | 'changes_requested'
        | 'changes_refused'
        | 'suspension_lifted';
      areaName: string;
      reason: string;
    };
    /** A published room has changes waiting. It stays live meanwhile. Moderation checks its numbers. */
    ListingChangesSubmitted: { listingId: string; landlordUserId: string };
    /** A photo was added to a listing. Moderation compares its hash with other photos (FR-A6). */
    PhotoAdded: { listingId: string; landlordUserId: string; photoId: string; phash: string };
  }
}
export { rand } from './application/wording.js';
