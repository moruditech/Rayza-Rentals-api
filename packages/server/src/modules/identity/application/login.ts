import { AppError } from '../../../shared/index.js';
import { PERSISTENT_SESSION_MS, SESSION_MS } from '../domain/constants.js';
import { parseIdentifier } from '../domain/identifier.js';
import type { IdentityDeps } from './deps.js';
import { findUserByIdentifier } from './email-verification.js';
import { endSession, startSession, type StartedSession } from './session-service.js';
import { sendChallenge, verifyChallenge } from './two-step.js';
import {
  assertNotThrottled,
  clearAccountThrottle,
  recordFailedAttempt,
} from './throttle-service.js';

export interface LoginInput {
  identifier: string;
  password: string;
  keepSignedIn: boolean;
}

export type LoginResult =
  | (StartedSession & { twoStep: false; userId: string })
  | { twoStep: true; challenge: string };

/**
 * Signs a landlord in with an email address or mobile number and a password (FR-L1, SDD 4.5).
 * A wrong identifier and a wrong password give the same answer in about the same time.
 * Failed attempts are slowed with increasing delays, never locked out.
 */
export async function login(
  deps: IdentityDeps,
  input: LoginInput,
  ip: string,
): Promise<LoginResult> {
  const user = await findUserByIdentifier(deps, input.identifier);
  // Accounts are throttled by ID once known; unknown identifiers by what was typed, so they are slowed the same way.
  const accountKey =
    user === null
      ? `x:${parseIdentifier(input.identifier)?.value ?? input.identifier.trim().toLowerCase()}`
      : `u:${user.id}`;
  await assertNotThrottled(deps, accountKey, ip);

  const usable = user !== null && user.role === 'landlord' && user.status !== 'deleted';
  let passwordOk = false;
  if (usable) passwordOk = await deps.hasher.verify(user.passwordHash, input.password);
  else await deps.hasher.verifyDummy(input.password); // same time as a real check

  if (!usable || !passwordOk) {
    await recordFailedAttempt(deps, accountKey, ip);
    throw new AppError('INVALID_CREDENTIALS');
  }
  // The password is right, so saying why sign-in is refused leaks nothing.
  if (user.status === 'pending_email') throw new AppError('EMAIL_NOT_VERIFIED');

  await clearAccountThrottle(deps, accountKey);
  if (deps.hasher.needsRehash(user.passwordHash)) {
    await deps.users.setPassword(user.id, await deps.hasher.hash(input.password), deps.clock.now());
  }
  if (user.twoStep) {
    const challenge = await sendChallenge(deps, user.id, 'login', input.keepSignedIn);
    return { twoStep: true, challenge };
  }
  return { twoStep: false, ...(await landlordSession(deps, user.id, input.keepSignedIn)) };
}

async function landlordSession(
  deps: IdentityDeps,
  userId: string,
  keepSignedIn: boolean,
): Promise<StartedSession & { userId: string }> {
  const session = await startSession(deps, {
    userId,
    role: 'landlord',
    persistent: keepSignedIn,
    mfaVerified: false,
    lifetimeMs: keepSignedIn ? PERSISTENT_SESSION_MS : SESSION_MS,
  });
  return { ...session, userId };
}

/** The second step, for a landlord who turned it on. */
export async function loginWithCode(
  deps: IdentityDeps,
  input: { challenge: string; code: string },
): Promise<StartedSession & { userId: string }> {
  const { userId, persistent } = await verifyChallenge(deps, input, 'login', 'landlord');
  return landlordSession(deps, userId, persistent);
}

export async function logout(deps: IdentityDeps, sessionId: string): Promise<void> {
  await endSession(deps, sessionId);
}
