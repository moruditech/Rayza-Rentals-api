import type { UserRole } from '../../../shared/index.js';
import { enforceLimit } from '../../../platform/rate-limit/index.js';
import { AppError } from '../../../shared/index.js';
import { generateToken, hashToken } from '../../../platform/crypto/index.js';
import { PASSWORD_RESET_TOKEN_MS } from '../domain/constants.js';
import {
  checkPasswordAgainstBlocklist,
  passwordProblemMessage,
} from '../domain/password-blocklist.js';
import type { IdentityDeps } from './deps.js';
import { findUserByIdentifier } from './email-verification.js';

/**
 * Starts a password reset (FR-L10, SDD 4.6). The caller always gets the same answer, in the same time,
 * whether or not an account exists. The email is queued after the answer is sent.
 * Only the per-address limit can show (as 429): it reveals nothing about accounts.
 */
export async function requestPasswordReset(
  deps: IdentityDeps,
  identifier: string,
  ip: string,
): Promise<{ background: Promise<void> }> {
  await enforceLimit(deps.limiters.forgotIp, ip);

  return {
    background: (async () => {
      const user = await findUserByIdentifier(deps, identifier);
      if (user === null || user.status !== 'active') return;
      if ((user.role === 'admin' ? deps.adminAppUrl : deps.appUrl) === null) return;
      // Per-account limit, applied silently so it cannot be used to find accounts.
      if (!(await deps.limiters.forgotAccount.consume(user.id)).allowed) return;
      await sendResetLink(deps, user);
    })(),
  };
}

/** A new link, sent to the account's address. It ends the earlier ones. */
export async function sendResetLink(
  deps: IdentityDeps,
  user: { id: string; role: UserRole },
): Promise<void> {
  const url = user.role === 'admin' ? deps.adminAppUrl : deps.appUrl;
  if (url === null) throw new AppError('FEATURE_UNAVAILABLE');
  const now = deps.clock.now();
  const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TOKEN_MS);
  const { token, hash } = generateToken();
  await deps.resetTokens.issue(user.id, hash, now, expiresAt);
  const profile = await deps.users.loadProfile(user.id);
  const to = { userId: user.id, email: profile.email, name: profile.fullName };
  await deps.notifications.enqueue(
    user.role === 'admin'
      ? {
          template: 'staff_password_reset',
          to,
          data: { url: `${url}/reset-password?token=${encodeURIComponent(token)}` },
          linkExpiresAt: expiresAt,
        }
      : { template: 'password_reset', to, data: { token }, linkExpiresAt: expiresAt },
  );
}

/**
 * Sets a new password. The token is used up only here, on POST (SDD 4.6, step 4).
 * Every session of the account ends (step 5).
 */
export async function resetPassword(
  deps: IdentityDeps,
  token: string,
  newPassword: string,
): Promise<void> {
  const tokenHash = hashToken(token);
  const userId = await deps.resetTokens.peek(tokenHash, deps.clock.now());
  if (userId === null) throw new AppError('LINK_INVALID');

  // Check the new password before the token is used up, so a rejected password does not waste the link.
  const profile = await deps.users.loadProfile(userId);
  const problem = checkPasswordAgainstBlocklist(newPassword, {
    email: profile.email,
    mobile: profile.mobile ?? undefined,
    fullName: profile.fullName,
  });
  if (problem !== null) {
    throw new AppError('VALIDATION_FAILED', {
      fields: { password: [passwordProblemMessage(problem)] },
    });
  }

  const passwordHash = await deps.hasher.hash(newPassword);
  const consumedFor = await deps.resetTokens.consume(tokenHash, deps.clock.now());
  if (consumedFor === null) throw new AppError('LINK_INVALID'); // used by another request in the meantime

  await deps.users.setPassword(consumedFor, passwordHash, deps.clock.now());
  await deps.sessions.deleteAllForUser(consumedFor);
  await deps.loginCodes.deleteAllForUser(consumedFor);
  await deps.throttles.clear(`u:${consumedFor}`);
  await deps.audit.record({
    actor: {
      id: consumedFor,
      role: (await deps.users.findById(consumedFor))?.role ?? 'landlord',
    },
    action: 'account.password_reset',
    entity: { type: 'user', id: consumedFor },
  });
}
