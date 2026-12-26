import { enforceLimit } from '../../../platform/rate-limit/index.js';
import { AppError } from '../../../shared/index.js';
import { hashToken } from '../../../platform/crypto/index.js';
import { parseIdentifier } from '../domain/identifier.js';
import type { IdentityDeps } from './deps.js';
import { sendVerificationEmail } from './register.js';

/**
 * Confirms an email address. This is the only step that uses the token up, and it runs on POST, because
 * mail scanners may open links before the person does (SDD 4.6).
 */
export async function verifyEmail(deps: IdentityDeps, token: string): Promise<void> {
  const userId = await deps.verificationTokens.consume(hashToken(token), deps.clock.now());
  if (userId === null) throw new AppError('LINK_INVALID');
  await deps.users.markEmailVerified(userId, deps.clock.now());
  const { email } = await deps.users.loadProfile(userId);
  // The account is confirmed either way. The event bus logs a handler that fails.
  await deps.events.publish('AccountVerified', { userId, email }).catch(() => undefined);
}

/** Looks up an account by the identifier a person typed. Null if there is none. */
export async function findUserByIdentifier(deps: Pick<IdentityDeps, 'users'>, input: string) {
  const identifier = parseIdentifier(input);
  if (identifier === null) return null;
  return identifier.kind === 'email'
    ? deps.users.findByEmail(identifier.value)
    : deps.users.findByMobile(identifier.value);
}

/**
 * Sends a new confirmation link to an account that has not confirmed yet.
 * The answer is the same whether or not an account exists. The work happens after the answer, so timing does not differ either.
 */
export function resendVerification(
  deps: IdentityDeps,
  identifier: string,
  ip: string,
): Promise<{ background: Promise<void> }> {
  return (async () => {
    await enforceLimit(deps.limiters.resendIp, ip);
    return {
      background: (async () => {
        if (deps.appUrl === null) return;
        const user = await findUserByIdentifier(deps, identifier);
        if (user === null || user.role !== 'landlord' || user.status !== 'pending_email') return;
        const account = await deps.limiters.resendAccount.consume(user.id);
        if (!account.allowed) return;
        const profile = await deps.users.loadProfile(user.id);
        await sendVerificationEmail(deps, {
          userId: user.id,
          email: profile.email,
          name: profile.fullName,
        });
      })(),
    };
  })();
}
