export type { LegacyRequests, Staff } from './application/visit-service.js';
export { createVisitsModule, type VisitsApi } from './module.js';

declare module '../../platform/events/event-map.js' {
  interface EventMap {
    /** Identity emails the landlord, as it alone holds the address. */
    VisitUpdated: {
      landlordUserId: string;
      areaName: string;
      kind: 'scheduled' | 'declined' | 'needs_fixing' | 'not_genuine';
      /** The day, the reason, or the list of what differs. */
      detail: string;
    };
  }
}
