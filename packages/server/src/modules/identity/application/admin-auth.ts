import { AppError, LEGAL_VERSIONS } from '../../../shared/index.js';
import { generateTotpSecret, totpUri, verifyTotp } from '../../../platform/crypto/index.js';
import { ADMIN_PENDING_MS, ADMIN_SESSION_MS, MAX_TOTP_ATTEMPTS } from '../domain/constants.js';
import {
  checkPasswordAgainstBlocklist,
  passwordProblemMessage,
} from '../domain/password-blocklist.js';
import { DuplicateUserError } from '../infra/user-repository.js';
import type { IdentityDeps } from './deps.js';
import { startSession, type AuthContext, type StartedSession } from './session-service.js';
import {
  assertNotThrottled,
  clearAccountThrottle,
  recordFailedAttempt,
} from './throttle-service.js';

const ISSUER = 'Rayza Rentals';

/**
 * Administrator sign-in, step 1: email and password (NFR-S3, SDD 4.8).
 * The result is a short-lived session that is not yet an administrator session. It becomes one
 * only after the second factor in adminVerifyTotp.
 */
export async function adminLogin(
  deps: IdentityDeps,
  input: { email: string; password: string },
  ip: string,
): Promise<StartedSession> {
  const user = await deps.users.findByEmail(input.email);
  const accountKey = user === null ? `x:${input.email}` : `u:${user.id}`;
  await assertNotThrottled(deps, accountKey, ip);

  const usable = user !== null && user.role === 'admin' && user.status === 'active' && user.hasTotp;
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
  return startSession(deps, {
    userId: user.id,
    role: 'admin',
    persistent: false,
    mfaVerified: false,
    lifetimeMs: ADMIN_PENDING_MS,
  });
}

/**
 * Administrator sign-in, step 2: the code from the authenticator app (NFR-S3).
 * A code that was already used is refused (replay protection). After 5 wrong codes the pending
 * session is ended and the administrator starts again.
 */
export async function adminVerifyTotp(
  deps: IdentityDeps,
  auth: AuthContext,
  code: string,
  nowMs: number = deps.clock.now().getTime(),
): Promise<StartedSession> {
  if (auth.role !== 'admin' || auth.mfaVerified) throw new AppError('UNAUTHENTICATED');
  const key = `totp:${auth.userId}`;
  await assertNotThrottled(deps, key, null);

  const user = await deps.users.findById(auth.userId);
  if (user === null || !user.hasTotp) throw new AppError('UNAUTHENTICATED');
  const secret = await deps.users.getTotpSecret(auth.userId);
  const result = await verifyTotp(secret, code, {
    epochMs: nowMs,
    ...(user.lastTotpTimeStep === undefined ? {} : { afterTimeStep: user.lastTotpTimeStep }),
  });

  if (!result.valid || result.timeStep === undefined) {
    await recordFailedAttempt(deps, key, null);
    const state = await deps.throttles.get(key);
    if ((state?.failures ?? 0) >= MAX_TOTP_ATTEMPTS) await deps.sessions.delete(auth.sessionId);
    await deps.audit.record({
      actor: { id: auth.userId, role: 'admin' },
      action: 'admin.totp.failed',
      entity: { type: 'user', id: auth.userId },
    });
    throw new AppError('INVALID_CODE');
  }

  await deps.users.recordTotpStep(auth.userId, result.timeStep);
  await clearAccountThrottle(deps, key);
  // A new session ID after the second factor, so the earlier one cannot be reused.
  await deps.sessions.delete(auth.sessionId);
  const session = await startSession(deps, {
    userId: auth.userId,
    role: 'admin',
    persistent: false,
    mfaVerified: true,
    lifetimeMs: ADMIN_SESSION_MS,
  });
  await deps.audit.record({
    actor: { id: auth.userId, role: 'admin' },
    action: 'admin.login.succeeded',
    entity: { type: 'user', id: auth.userId },
  });
  return session;
}

export interface CreateAdminInput {
  fullName: string;
  email: string;
  mobile?: string | undefined;
  password: string;
}

/**
 * Creates an administrator. Used by the create-admin script only: there is no sign-up for administrators.
 * Returns the authenticator secret, which is shown once so it can be added to the authenticator app.
 */
export async function createAdmin(
  deps: IdentityDeps,
  input: CreateAdminInput,
): Promise<{ userId: string; totpSecret: string; otpauthUri: string }> {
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
  const totpSecret = generateTotpSecret();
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
        totpSecret,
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
  return {
    userId,
    totpSecret,
    otpauthUri: totpUri({ issuer: ISSUER, label: input.email, secret: totpSecret }),
  };
}
