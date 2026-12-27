import { randomInt } from 'node:crypto';
import { AppError, type UserRole } from '../../../shared/index.js';
import { generateToken, hashToken } from '../../../platform/crypto/index.js';
import { CODE_MINUTES, CODE_MS, CODE_RESEND_MS, MAX_CODE_ATTEMPTS } from '../domain/constants.js';
import type { CodePurpose, CodeRecord } from '../infra/code-repository.js';
import type { IdentityDeps } from './deps.js';
import { ThrottledError } from './errors.js';
import type { AuthContext } from './session-service.js';
import {
  assertNotThrottled,
  clearAccountThrottle,
  recordFailedAttempt,
} from './throttle-service.js';

/*
 * Two-step sign-in: optional, a 6-digit code by email. The code is asked for only when the person
 * turned it on and the email and password were right. Codes are never stored or logged as they are.
 */

const newCode = (): string => String(randomInt(1_000_000)).padStart(6, '0');
/** Tied to the challenge, so equal codes do not have equal hashes. */
const codeHash = (challengeId: string, code: string): string => hashToken(`${challengeId}.${code}`);

async function emailCode(deps: IdentityDeps, userId: string, id: string, code: string) {
  const allowed = await deps.limiters.codeEmail.consume(userId);
  if (!allowed.allowed) throw new AppError('RATE_LIMITED');
  const profile = await deps.users.loadProfile(userId);
  await deps.notifications.sendNow({
    id,
    template: 'login_code',
    to: { userId, email: profile.email, name: profile.fullName },
    data: { code, minutes: String(CODE_MINUTES) },
  });
}

/** Emails a code and returns the challenge the browser sends back with it. */
export async function sendChallenge(
  deps: IdentityDeps,
  userId: string,
  purpose: CodePurpose,
  persistent: boolean,
): Promise<string> {
  const user = await deps.users.findById(userId);
  if (user === null) throw new AppError('UNAUTHENTICATED');
  const { token, hash } = generateToken();
  const code = newCode();
  const now = deps.clock.now();
  await deps.loginCodes.create({
    id: hash,
    userId,
    role: user.role,
    purpose,
    codeHash: codeHash(hash, code),
    persistent,
    sentAt: now,
    expiresAt: new Date(now.getTime() + CODE_MS),
    attempts: 0,
  });
  try {
    await emailCode(deps, userId, hash, code);
  } catch (error) {
    await deps.loginCodes.delete(hash);
    throw error;
  }
  return token;
}

async function openChallenge(
  deps: IdentityDeps,
  challenge: string,
  purpose: CodePurpose,
): Promise<CodeRecord> {
  const record = await deps.loginCodes.find(hashToken(challenge));
  if (
    record === null ||
    record.purpose !== purpose ||
    record.expiresAt.getTime() <= deps.clock.now().getTime()
  ) {
    throw new AppError('UNAUTHENTICATED');
  }
  return record;
}

export async function resendChallenge(
  deps: IdentityDeps,
  challenge: string,
  purpose: CodePurpose,
  userId?: string,
): Promise<void> {
  const record = await openChallenge(deps, challenge, purpose);
  if (userId !== undefined && record.userId !== userId) throw new AppError('UNAUTHENTICATED');
  const now = deps.clock.now();
  const wait = record.sentAt.getTime() + CODE_RESEND_MS - now.getTime();
  if (wait > 0) throw new ThrottledError(Math.ceil(wait / 1000));
  const code = newCode();
  await deps.loginCodes.replaceCode(
    record.id,
    codeHash(record.id, code),
    now,
    new Date(now.getTime() + CODE_MS),
  );
  await emailCode(deps, record.userId, record.id, code);
}

/** Checks a code and uses it up. After 5 wrong codes the challenge ends. */
export async function verifyChallenge(
  deps: IdentityDeps,
  input: { challenge: string; code: string },
  purpose: CodePurpose,
  role: UserRole,
): Promise<{ userId: string; persistent: boolean }> {
  const record = await openChallenge(deps, input.challenge, purpose);
  if (record.role !== role) throw new AppError('UNAUTHENTICATED');
  const key = `code:${record.userId}`;
  await assertNotThrottled(deps, key, null);
  const user = await deps.users.findById(record.userId);
  if (user === null || user.status !== 'active') throw new AppError('UNAUTHENTICATED');

  if (!(await deps.loginCodes.consume(record.id, codeHash(record.id, input.code)))) {
    await recordFailedAttempt(deps, key, null);
    const attempts = await deps.loginCodes.addAttempt(record.id);
    if (attempts >= MAX_CODE_ATTEMPTS) await deps.loginCodes.delete(record.id);
    await deps.audit.record({
      actor: { id: user.id, role: user.role },
      action: 'account.code_failed',
      entity: { type: 'user', id: user.id },
    });
    throw new AppError('INVALID_CODE');
  }
  await clearAccountThrottle(deps, key);
  return { userId: record.userId, persistent: record.persistent };
}

/** A signed-in person proves the password again before two-step is turned on or off. */
async function checkPassword(deps: IdentityDeps, auth: AuthContext, password: string) {
  const user = await deps.users.findById(auth.userId);
  if (user === null) throw new AppError('UNAUTHENTICATED');
  const key = `u:${user.id}`;
  await assertNotThrottled(deps, key, null);
  if (!(await deps.hasher.verify(user.passwordHash, password))) {
    await recordFailedAttempt(deps, key, null);
    throw new AppError('VALIDATION_FAILED', {
      fields: { password: ['Your password is not correct.'] },
    });
  }
  await clearAccountThrottle(deps, key);
}

/** Step one of turning it on: the code proves that email arrives. */
export async function startTwoStep(
  deps: IdentityDeps,
  auth: AuthContext,
  password: string,
): Promise<string> {
  if (!deps.notifications.canSend()) throw new AppError('FEATURE_UNAVAILABLE');
  await checkPassword(deps, auth, password);
  return sendChallenge(deps, auth.userId, 'enable', false);
}

async function record(deps: IdentityDeps, auth: AuthContext, action: string) {
  await deps.audit.record({
    actor: { id: auth.userId, role: auth.role },
    action,
    entity: { type: 'user', id: auth.userId },
  });
}

/** For a signed-in person, a bad code is a field error: a 401 would sign the dashboard out. */
async function asFieldError(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const message =
      error.code === 'INVALID_CODE'
        ? 'That code is not correct.'
        : error.code === 'UNAUTHENTICATED'
          ? 'That code has expired. Start again.'
          : null;
    if (message === null) throw error;
    throw new AppError('VALIDATION_FAILED', { fields: { code: [message] } });
  }
}

export async function resendEnableCode(
  deps: IdentityDeps,
  auth: AuthContext,
  challenge: string,
): Promise<void> {
  await asFieldError(() => resendChallenge(deps, challenge, 'enable', auth.userId));
}

export async function confirmTwoStep(
  deps: IdentityDeps,
  auth: AuthContext,
  input: { challenge: string; code: string },
): Promise<void> {
  await asFieldError(async () => {
    const open = await openChallenge(deps, input.challenge, 'enable');
    if (open.userId !== auth.userId) throw new AppError('UNAUTHENTICATED');
    await verifyChallenge(deps, input, 'enable', auth.role);
  });
  await deps.users.setTwoStep(auth.userId, true, deps.clock.now());
  await record(deps, auth, 'account.two_step_enabled');
}

export async function disableTwoStep(
  deps: IdentityDeps,
  auth: AuthContext,
  password: string,
): Promise<void> {
  await checkPassword(deps, auth, password);
  await deps.users.setTwoStep(auth.userId, false, deps.clock.now());
  await deps.loginCodes.deleteAllForUser(auth.userId);
  await record(deps, auth, 'account.two_step_disabled');
}
