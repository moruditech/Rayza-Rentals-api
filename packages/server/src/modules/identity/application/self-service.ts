import { AppError } from '../../../shared/index.js';
import { ADMIN_SESSION_MS, PERSISTENT_SESSION_MS, SESSION_MS } from '../domain/constants.js';
import {
  checkPasswordAgainstBlocklist,
  passwordProblemMessage,
} from '../domain/password-blocklist.js';
import type { IdentityDeps } from './deps.js';
import { startSession, type AuthContext, type StartedSession } from './session-service.js';
import {
  assertNotThrottled,
  clearAccountThrottle,
  recordFailedAttempt,
} from './throttle-service.js';

/**
 * A signed-in person changes their password. Wrong guesses are slowed like sign-in, every other session
 * ends, and this one is replaced.
 */
export async function changePassword(
  deps: IdentityDeps,
  auth: AuthContext,
  input: { currentPassword: string; password: string },
  ip: string,
): Promise<StartedSession> {
  const user = await deps.users.findById(auth.userId);
  if (user === null) throw new AppError('UNAUTHENTICATED');
  const accountKey = `u:${user.id}`;
  await assertNotThrottled(deps, accountKey, ip);
  if (!(await deps.hasher.verify(user.passwordHash, input.currentPassword))) {
    await recordFailedAttempt(deps, accountKey, ip);
    throw new AppError('VALIDATION_FAILED', {
      fields: { currentPassword: ['Your current password is not correct.'] },
    });
  }
  const profile = await deps.users.loadProfile(user.id);
  const problem = checkPasswordAgainstBlocklist(input.password, {
    email: profile.email,
    mobile: profile.mobile ?? undefined,
    fullName: profile.fullName,
  });
  if (problem !== null) {
    throw new AppError('VALIDATION_FAILED', {
      fields: { password: [passwordProblemMessage(problem)] },
    });
  }
  const current = await deps.sessions.find(auth.sessionId);
  const persistent = current?.persistent ?? false;
  await deps.users.setPassword(user.id, await deps.hasher.hash(input.password), deps.clock.now());
  await deps.sessions.deleteAllForUser(user.id);
  await deps.loginCodes.deleteAllForUser(user.id);
  await deps.resetTokens.deleteAllForUser(user.id);
  await clearAccountThrottle(deps, accountKey);
  await deps.audit.record({
    actor: { id: user.id, role: auth.role },
    action: 'account.password_changed',
    entity: { type: 'user', id: user.id },
  });
  const admin = auth.role === 'admin';
  return startSession(deps, {
    userId: user.id,
    role: auth.role,
    persistent,
    mfaVerified: admin && (current?.mfaVerified ?? auth.mfaVerified),
    lifetimeMs: admin ? ADMIN_SESSION_MS : persistent ? PERSISTENT_SESSION_MS : SESSION_MS,
  });
}
