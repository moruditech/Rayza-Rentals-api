/** After this many failed attempts an email is marked failed. Proposed. */
export const MAX_ATTEMPTS = 6;

/** Increasing delays between retries (Detailed Design 4.6: "retry with increasing delay"). Proposed. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];

/** Delay before the next attempt, after `attempts` failed attempts (1 for the first failure). */
export function retryDelayMs(attempts: number): number {
  const index = Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1;
  return RETRY_DELAYS_MS[index] ?? 6 * 3_600_000;
}

/** Finished outbox records are deleted after this long (data minimisation, POPIA). Proposed. */
export const FINISHED_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** The most emails one sender run will attempt, so one run stays short. */
export const MAX_PER_RUN = 50;

/** A link that has expired must not be sent: the landlord uses "Resend" instead (Implementation Plan 7.3). */
export function isLinkExpired(linkExpiresAt: Date | undefined, now: Date): boolean {
  return linkExpiresAt !== undefined && linkExpiresAt.getTime() <= now.getTime();
}

/** How many more emails may be sent today under the daily cap. */
export function remainingToday(cap: number, sentToday: number): number {
  return Math.max(0, cap - sentToday);
}
