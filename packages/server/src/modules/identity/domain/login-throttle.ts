import { THROTTLE_WINDOW_MS } from './constants.js';

/**
 * Increasing delays between failed sign-in attempts. There is no lockout, because lockouts let
 * a third party deny access to a known account (SDD 4.5, OWASP). Proposed schedule.
 */
const DELAY_SECONDS = [0, 0, 0, 0, 5, 15, 60, 300, 900];

/** Seconds that must pass after the last failure before the next attempt, given the failures so far. */
export function delaySecondsFor(failures: number): number {
  const index = Math.min(Math.max(failures, 0), DELAY_SECONDS.length - 1);
  return DELAY_SECONDS[index] ?? 900;
}

/**
 * A network address can be a whole mobile network behind one shared IP, so its counter grows
 * four times more slowly than an account's.
 */
export function ipFailuresToAccountEquivalent(failures: number): number {
  return Math.floor(failures / 4);
}

export interface ThrottleState {
  readonly failures: number;
  readonly lastFailureAt: Date;
}

/** Milliseconds still to wait before the next attempt. 0 when an attempt is allowed now. */
export function remainingDelayMs(
  state: ThrottleState | null,
  now: Date,
  failures: number = state?.failures ?? 0,
): number {
  if (state === null) return 0;
  const elapsed = now.getTime() - state.lastFailureAt.getTime();
  if (elapsed >= THROTTLE_WINDOW_MS) return 0; // old failures are forgotten
  return Math.max(0, delaySecondsFor(failures) * 1000 - elapsed);
}
