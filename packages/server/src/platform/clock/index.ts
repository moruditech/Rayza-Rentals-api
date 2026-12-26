/** Injectable time. All stored times are UTC; display and scheduling use SAST. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** A clock for tests that only moves when told to. */
export function fixedClock(
  start: Date | string,
): Clock & { set(date: Date | string): void; advance(ms: number): void } {
  let current = new Date(start);
  return {
    now: () => new Date(current),
    set: (date) => {
      current = new Date(date);
    },
    advance: (ms) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

export const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar day in South Africa (SAST, UTC+2, no daylight saving), as YYYY-MM-DD. */
export function sastDay(date: Date): string {
  return new Date(date.getTime() + SAST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant a SAST calendar day (YYYY-MM-DD) begins. */
export function sastDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - SAST_OFFSET_MS);
}

export const MS_PER_DAY = DAY_MS;
