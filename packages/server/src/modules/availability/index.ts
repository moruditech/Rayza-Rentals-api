export { createAvailabilityModule } from './module.js';

declare module '../../platform/events/event-map.js' {
  interface EventMap {
    /** A room is about to expire. Identity emails the landlord. The token is never logged. */
    AvailabilityReminderDue: {
      landlordUserId: string;
      areaName: string;
      token: string;
      expiresAt: Date;
      days: number;
    };
  }
}
