export type { VerificationApi } from './module.js';
export { createVerificationModule } from './module.js';

declare module '../../platform/events/event-map.js' {
  interface EventMap {
    /** Identity emails the landlord, as it alone holds the address. */
    VerificationDecided: {
      landlordUserId: string;
      kind: 'documents' | 'visit';
      approved: boolean;
      reason: string;
    };
  }
}
