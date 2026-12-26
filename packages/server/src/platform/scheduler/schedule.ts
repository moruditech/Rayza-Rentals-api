import { MS_PER_DAY, SAST_OFFSET_MS } from '../clock/index.js';

export type Schedule =
  /** Repeats at a fixed interval, first run one interval after start. */
  | { readonly everyMs: number }
  /** Runs every day at HH:MM South African time (SAST, UTC+2, no daylight saving). */
  | { readonly dailyAtSast: string };

const DAILY_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after SAST midnight, or null if the text is not HH:MM. */
export function parseDaily(time: string): number | null {
  const match = DAILY_PATTERN.exec(time);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** The latest scheduled instant at or before `now`. */
export function previousDailyRun(now: Date, time: string): Date {
  const minutes = parseDaily(time);
  if (minutes === null) throw new RangeError(`Invalid daily time: ${time}`);
  const sastMs = now.getTime() + SAST_OFFSET_MS;
  const sastMidnight = sastMs - (((sastMs % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY);
  let candidate = sastMidnight + minutes * 60_000;
  if (candidate > sastMs) candidate -= MS_PER_DAY;
  return new Date(candidate - SAST_OFFSET_MS);
}

/** The first scheduled instant strictly after `now`. */
export function nextDailyRun(now: Date, time: string): Date {
  return new Date(previousDailyRun(now, time).getTime() + MS_PER_DAY);
}
