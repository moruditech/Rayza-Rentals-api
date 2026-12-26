export type { IdentityApi } from './module.js';
export { createIdentityModule } from './module.js';

declare module '../../platform/events/event-map.js' {
  interface EventMap {
    /** A landlord changed a contact number. Listings return to review (D-09). */
    ContactNumbersChanged: { userId: string };
    /** An email address was confirmed. Moderation checks it against the blocklist. Never logged. */
    AccountVerified: { userId: string; email: string };
  }
}
