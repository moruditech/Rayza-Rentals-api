/**
 * Event catalogue. Each module that publishes an event adds it here from its own index.ts:
 *
 *   declare module '../../platform/events/event-map.js' {
 *     interface EventMap { LandlordTierChanged: { landlordId: string; tier: VerificationTier } }
 *   }
 *
 * The bus is then fully typed without the platform importing any module (Architecture 3.3, 7.2).
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- extended by declaration merging
export interface EventMap {}

export type EventName = Extract<keyof EventMap, string>;
