import { enforceLimit } from '../../../platform/rate-limit/index.js';
import { AppError, LEGAL_VERSIONS, type RegisterData } from '../../../shared/index.js';
import { generateToken } from '../../../platform/crypto/index.js';
import { EMAIL_VERIFICATION_TOKEN_MS } from '../domain/constants.js';
import {
  checkPasswordAgainstBlocklist,
  passwordProblemMessage,
} from '../domain/password-blocklist.js';
import { DuplicateUserError } from '../infra/user-repository.js';
import type { IdentityDeps } from './deps.js';

const TAKEN = {
  email: 'That email address is already registered. Try signing in, or reset your password.',
  mobile: 'That mobile number is already registered. Try signing in, or reset your password.',
} as const;

/**
 * Registers a landlord account (FR-L1, NFR-L2). The account is inactive until the email address is confirmed.
 * Assumption: a taken email or mobile number is reported plainly, for a clear form. Sign-in and password reset,
 * which the design says must not reveal accounts, still answer uniformly.
 */
export async function register(
  deps: IdentityDeps,
  input: RegisterData,
  ip: string,
): Promise<{ userId: string }> {
  await enforceLimit(deps.limiters.register, ip);
  if (deps.appUrl === null) throw new AppError('FEATURE_UNAVAILABLE'); // the confirmation email needs a link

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

  // Report both taken fields at once. A race with another registration is caught below.
  const [byEmail, byMobile] = await Promise.all([
    deps.users.findByEmail(input.email),
    deps.users.findByMobile(input.mobile),
  ]);
  const taken: Record<string, string[]> = {};
  if (byEmail !== null) taken['email'] = [TAKEN.email];
  if (byMobile !== null) taken['mobile'] = [TAKEN.mobile];
  if (Object.keys(taken).length > 0) throw new AppError('CONFLICT', { fields: taken });

  const now = deps.clock.now();
  const passwordHash = await deps.hasher.hash(input.password);

  let userId: string;
  try {
    userId = await deps.users.create(
      {
        role: 'landlord',
        fullName: input.fullName,
        email: input.email,
        mobile: input.mobile,
        // Only if different from the mobile number (D-05).
        ...(input.whatsappNumber === undefined || input.whatsappNumber === input.mobile
          ? {}
          : { whatsappNumber: input.whatsappNumber }),
        passwordHash,
        consents: {
          termsVersion: LEGAL_VERSIONS.terms,
          privacyVersion: LEGAL_VERSIONS.privacy,
          acceptedAt: now,
        },
        emailVerified: false,
      },
      now,
    );
  } catch (error) {
    if (error instanceof DuplicateUserError) {
      throw new AppError('CONFLICT', { fields: { [error.field]: [TAKEN[error.field]] } });
    }
    throw error;
  }

  await deps.landlords.ensureProfile({
    userId,
    displayName: input.fullName,
    mobile: input.mobile,
    whatsappNumber:
      input.whatsappNumber === undefined || input.whatsappNumber === input.mobile
        ? undefined
        : input.whatsappNumber,
  });
  await sendVerificationEmail(deps, { userId, email: input.email, name: input.fullName });
  return { userId };
}

/** Issues a new confirmation link (invalidating earlier ones) and queues the email. */
export async function sendVerificationEmail(
  deps: Pick<IdentityDeps, 'verificationTokens' | 'notifications' | 'clock'>,
  recipient: { userId: string; email: string; name: string },
): Promise<void> {
  const now = deps.clock.now();
  const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_TOKEN_MS);
  const { token, hash } = generateToken();
  await deps.verificationTokens.issue(recipient.userId, hash, now, expiresAt);
  await deps.notifications.enqueue({
    template: 'email_verification',
    to: { userId: recipient.userId, email: recipient.email, name: recipient.name },
    data: { token },
    linkExpiresAt: expiresAt,
  });
}
