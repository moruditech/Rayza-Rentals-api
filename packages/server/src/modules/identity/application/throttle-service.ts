import { ipFailuresToAccountEquivalent, remainingDelayMs } from '../domain/login-throttle.js';
import { ThrottledError } from './errors.js';
import type { IdentityDeps } from './deps.js';

type ThrottleDeps = Pick<IdentityDeps, 'throttles' | 'clock'>;

/**
 * Increasing delays after failed attempts, per account and per network address (SDD 4.5).
 * Keys are plain strings here; the repository hashes them before storing.
 */
export async function assertNotThrottled(
  deps: ThrottleDeps,
  accountKey: string,
  ip: string | null,
): Promise<void> {
  const now = deps.clock.now();
  const [account, address] = await Promise.all([
    deps.throttles.get(accountKey),
    ip === null ? Promise.resolve(null) : deps.throttles.get(`ip:${ip}`),
  ]);
  const wait = Math.max(
    remainingDelayMs(account, now),
    address === null
      ? 0
      : remainingDelayMs(address, now, ipFailuresToAccountEquivalent(address.failures)),
  );
  if (wait > 0) throw new ThrottledError(Math.max(1, Math.ceil(wait / 1000)));
}

export async function recordFailedAttempt(
  deps: ThrottleDeps,
  accountKey: string,
  ip: string | null,
): Promise<void> {
  const now = deps.clock.now();
  await Promise.all([
    deps.throttles.recordFailure(accountKey, now),
    ip === null ? Promise.resolve() : deps.throttles.recordFailure(`ip:${ip}`, now),
  ]);
}

/** A correct password clears the account's counter. The address counter fades by itself. */
export async function clearAccountThrottle(deps: ThrottleDeps, accountKey: string): Promise<void> {
  await deps.throttles.clear(accountKey);
}
