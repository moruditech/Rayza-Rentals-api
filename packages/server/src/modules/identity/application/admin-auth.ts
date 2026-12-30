import { AppError, LEGAL_VERSIONS } from '../../../shared/index.js';
import { ADMIN_SESSION_MS } from '../domain/constants.js';
import {
  checkPasswordAgainstBlocklist,
  passwordProblemMessage,
} from '../domain/password-blocklist.js';
import { DuplicateUserError } from '../infra/user-repository.js';
import type { IdentityDeps } from './deps.js';
import { startSession, type StartedSession } from './session-service.js';
import {
  assertNotThrottled,
  clearAccountThrottle,
  recordFailedAttempt,
} from './throttle-service.js';
import { sendChallenge, verifyChallenge } from './two-step.js';

export type AdminLoginResult =
  | (StartedSession & { twoStep: false })
  | { twoStep: true; challenge: string };

/** A full administrator session. Never persistent. */
async function adminSession(deps: IdentityDeps, userId: string): Promise<StartedSession> {
  const session = await startSession(deps, {
    userId,
    role: 'admin',
    persistent: false,
    // Every step this account asks for has been passed.
    mfaVerified: true,
    lifetimeMs: ADMIN_SESSION_MS,
  });
  await deps.audit.record({
    actor: { id: userId, role: 'admin' },
    action: 'admin.login.succeeded',
    entity: { type: 'user', id: userId },
  });
  return session;
}

/**
 * Administrator sign-in: email and password, then an emailed code. Staff are always asked for the code.
 * A super administrator is asked only after turning two-step on.
 */
export async function adminLogin(
  deps: IdentityDeps,
  input: { email: string; password: string },
  ip: string,
): Promise<AdminLoginResult> {
  const user = await deps.users.findByEmail(input.email);
  const accountKey = user === null ? `x:${input.email}` : `u:${user.id}`;
  await assertNotThrottled(deps, accountKey, ip);

  const usable = user !== null && user.role === 'admin' && user.status === 'active';
  let passwordOk = false;
  if (usable) passwordOk = await deps.hasher.verify(user.passwordHash, input.password);
  else await deps.hasher.verifyDummy(input.password);

  if (!usable || !passwordOk) {
    await recordFailedAttempt(deps, accountKey, ip);
    await deps.audit.record({
      actor: { id: null, role: 'system' },
      action: 'admin.login.failed',
      entity: { type: 'user', id: user?.id ?? null },
    });
    throw new AppError('INVALID_CREDENTIALS');
  }

  await clearAccountThrottle(deps, accountKey);
  if (user.staffRole !== 'super_admin' || user.twoStep) {
    return { twoStep: true, challenge: await sendChallenge(deps, user.id, 'login', false) };
  }
  return { twoStep: false, ...(await adminSession(deps, user.id)) };
}

export async function adminLoginWithCode(
  deps: IdentityDeps,
  input: { challenge: string; code: string },
): Promise<StartedSession> {
  const { userId } = await verifyChallenge(deps, input, 'login', 'admin');
  return adminSession(deps, userId);
}

export interface CreateAdminInput {
  fullName: string;
  email: string;
  mobile?: string | undefined;
  password: string;
}

/** Creates an administrator. Used by scripts only: there is no sign-up for administrators. */
export async function createAdmin(
  deps: IdentityDeps,
  input: CreateAdminInput,
): Promise<{ userId: string }> {
  const problem = checkPasswordAgainstBlocklist(input.password, {
    email: input.email,
    mobile: input.mobile,
    fullName: input.fullName,
  });
  if (problem !== null) {
    throw new AppError('VALIDATION_FAILED', {
      fields: { password: [passwordProblemMessage(problem)] },
    });
  }
  const now = deps.clock.now();
  let userId: string;
  try {
    userId = await deps.users.create(
      {
        role: 'admin',
        fullName: input.fullName,
        email: input.email,
        ...(input.mobile === undefined ? {} : { mobile: input.mobile }),
        passwordHash: await deps.hasher.hash(input.password),
        consents: {
          termsVersion: LEGAL_VERSIONS.terms,
          privacyVersion: LEGAL_VERSIONS.privacy,
          acceptedAt: now,
        },
        emailVerified: true,
      },
      now,
    );
  } catch (error) {
    if (error instanceof DuplicateUserError) {
      throw new AppError('CONFLICT', {
        fields: { [error.field]: [`That ${error.field} is already registered.`] },
      });
    }
    throw error;
  }
  await deps.audit.record({
    actor: { id: null, role: 'system' },
    action: 'admin.created',
    entity: { type: 'user', id: userId },
  });
  return { userId };
}
