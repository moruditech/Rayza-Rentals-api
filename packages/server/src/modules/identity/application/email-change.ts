import { AppError, type UserRole } from '../../../shared/index.js';
import { generateToken, hashToken } from '../../../platform/crypto/tokens.js';
import { EMAIL_VERIFICATION_TOKEN_MS } from '../domain/constants.js';
import { DuplicateUserError } from '../infra/user-repository.js';
import type { IdentityDeps } from './deps.js';

const TAKEN = 'That address belongs to another account.';
const taken = () => new AppError('CONFLICT', { fields: { email: [TAKEN] } });

/**
 * Asks for a new sign-in address. Nothing changes until the link sent to that address is used,
 * and the old address is told.
 */
export async function startEmailChange(
  deps: IdentityDeps,
  userId: string,
  role: UserRole,
  email: string,
): Promise<void> {
  const url = role === 'admin' ? deps.adminAppUrl : deps.appUrl;
  if (url === null || !deps.notifications.canSend()) throw new AppError('FEATURE_UNAVAILABLE');
  const profile = await deps.users.loadProfile(userId);
  if (email === profile.email) {
    throw new AppError('VALIDATION_FAILED', {
      fields: { email: ['This is already your email address.'] },
    });
  }
  if ((await deps.users.findByEmail(email)) !== null) throw taken();

  const now = deps.clock.now();
  const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_TOKEN_MS);
  const { token, hash } = generateToken();
  await deps.users.setPendingEmail(userId, email, now);
  await deps.emailChangeTokens.issue(userId, hash, now, expiresAt);
  await deps.notifications.enqueue({
    template: 'email_change_confirm',
    to: { userId, email, name: profile.fullName },
    data: { url: `${url}/confirm-email?token=${encodeURIComponent(token)}` },
    linkExpiresAt: expiresAt,
  });
  await deps.notifications.enqueue({
    template: 'email_change_notice',
    to: { userId, email: profile.email, name: profile.fullName },
    data: {},
  });
}

/** Uses the link. Each dashboard accepts only its own kind of account. */
export async function confirmEmailChange(
  deps: IdentityDeps,
  role: UserRole,
  token: string,
): Promise<void> {
  const tokenHash = hashToken(token);
  const userId = await deps.emailChangeTokens.peek(tokenHash, deps.clock.now());
  const user = userId === null ? null : await deps.users.findById(userId);
  if (user === null || user.role !== role || user.status !== 'active') {
    throw new AppError('LINK_INVALID');
  }
  if ((await deps.emailChangeTokens.consume(tokenHash, deps.clock.now())) === null) {
    throw new AppError('LINK_INVALID');
  }
  try {
    if (!(await deps.users.confirmPendingEmail(user.id, deps.clock.now()))) {
      throw new AppError('LINK_INVALID');
    }
  } catch (error) {
    if (error instanceof DuplicateUserError) throw taken();
    throw error;
  }
  await deps.sessions.deleteAllForUser(user.id);
  await deps.resetTokens.deleteAllForUser(user.id);
  await deps.loginCodes.deleteAllForUser(user.id);
  await deps.audit.record({
    actor: { id: user.id, role },
    action: 'account.email_changed',
    entity: { type: 'user', id: user.id },
  });
  if (role === 'landlord') {
    const { email } = await deps.users.loadProfile(user.id);
    await deps.events.publish('AccountVerified', { userId: user.id, email }).catch(() => undefined);
  }
}
