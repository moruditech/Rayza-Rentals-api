import { confirmEmailChange, startEmailChange } from '../application/email-change.js';
import type { Response, Router } from 'express';
import {
  adminLoginSchema,
  changeOwnEmailSchema,
  changePasswordSchema,
  updateStaffProfileSchema,
  type UserRole,
  codeSchema,
  passwordOnlySchema,
  resendCodeSchema,
  deleteOwnAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  updateAccountSchema,
  verifyEmailSchema,
} from '../../../shared/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import { getAccount, updateAccount } from '../application/account.js';
import { adminLogin, adminLoginWithCode } from '../application/admin-auth.js';
import {
  checkPassword,
  confirmTwoStep,
  disableTwoStep,
  resendChallenge,
  resendEnableCode,
  startTwoStep,
} from '../application/two-step.js';
import type { IdentityDeps } from '../application/deps.js';
import { changePassword } from '../application/self-service.js';
import { resendVerification, verifyEmail } from '../application/email-verification.js';
import { ThrottledError } from '../application/errors.js';
import { login, loginWithCode, logout } from '../application/login.js';
import { requestPasswordReset, resetPassword } from '../application/password-reset.js';
import { register } from '../application/register.js';
import { endSession } from '../application/session-service.js';
import { clearSessionCookie, setSessionCookie } from './cookies.js';
import { loadSession, requireAuth } from './guards.js';

interface RouteContext {
  deps: IdentityDeps;
  logger: Logger;
  /** Whether cookies get the Secure flag. */
  secureCookies: boolean;
}

/** A throttled sign-in answers 429 with how long to wait. */
async function withRetryAfter<T>(res: Response, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ThrottledError)
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    throw error;
  }
}

/** Work that runs after the answer is sent. Failures are logged, never shown. */
function runInBackground(logger: Logger, label: string, work: Promise<void>): void {
  work.catch((error: unknown) => {
    logger.error('Background task failed', { task: label, error });
  });
}

/** /api/auth/*: no session needed (SDD 10.1). */
export function registerPublicRoutes(router: Router, context: RouteContext): void {
  const { deps, logger, secureCookies } = context;
  const sessionLoader = loadSession(deps, 'landlord');

  router.post('/auth/register', async (req, res) => {
    const input = registerSchema.parse(req.body ?? {});
    await register(deps, input, req.clientIp);
    res.status(201).json({ status: 'verification_sent' });
  });

  router.post('/auth/verify-email', async (req, res) => {
    const { token } = verifyEmailSchema.parse(req.body ?? {});
    await verifyEmail(deps, token);
    res.json({ status: 'verified' });
  });

  router.post('/auth/resend-verification', async (req, res) => {
    const { identifier } = resendVerificationSchema.parse(req.body ?? {});
    const { background } = await resendVerification(deps, identifier, req.clientIp);
    res.status(202).json({ status: 'ok' });
    runInBackground(logger, 'resend-verification', background);
  });

  router.post('/auth/login', async (req, res) => {
    const input = loginSchema.parse(req.body ?? {});
    const session = await withRetryAfter(res, () => login(deps, input, req.clientIp));
    if (session.twoStep) {
      res.json({ twoStep: true, challenge: session.challenge });
      return;
    }
    setSessionCookie(res, session, secureCookies, deps.clock.now().getTime(), 'landlord');
    res.json(await getAccount(deps, session.userId, 'landlord'));
  });

  router.post('/auth/login/code', async (req, res) => {
    const input = codeSchema.parse(req.body ?? {});
    const session = await withRetryAfter(res, () => loginWithCode(deps, input));
    setSessionCookie(res, session, secureCookies, deps.clock.now().getTime(), 'landlord');
    res.json(await getAccount(deps, session.userId, 'landlord'));
  });

  router.post('/auth/login/resend', async (req, res) => {
    const { challenge } = resendCodeSchema.parse(req.body ?? {});
    await withRetryAfter(res, () => resendChallenge(deps, challenge, 'login'));
    res.json({ status: 'sent' });
  });

  router.post('/auth/logout', sessionLoader, async (req, res) => {
    if (req.auth !== undefined) await logout(deps, req.auth.sessionId);
    clearSessionCookie(res, secureCookies, 'landlord');
    res.status(204).end();
  });

  router.post('/auth/forgot-password', async (req, res) => {
    const { identifier } = forgotPasswordSchema.parse(req.body ?? {});
    const { background } = await requestPasswordReset(deps, identifier, req.clientIp);
    res.status(202).json({ status: 'ok' });
    runInBackground(logger, 'forgot-password', background);
  });

  router.post('/auth/reset-password', async (req, res) => {
    const { token, password } = resetPasswordSchema.parse(req.body ?? {});
    await resetPassword(deps, token, password);
    res.json({ status: 'password_changed' });
  });
}

/** Under /api/auth for landlords, /api/admin/auth for staff. No session: the token is the proof. */
export function registerRecoveryRoutes(
  router: Router,
  base: string,
  role: UserRole,
  context: RouteContext,
): void {
  const { deps, logger } = context;

  router.post(`${base}/confirm-email`, async (req, res) => {
    const { token } = verifyEmailSchema.parse(req.body ?? {});
    await confirmEmailChange(deps, role, token);
    res.json({ status: 'email_changed' });
  });

  // Landlords have these two among the public routes already.
  if (role !== 'admin') return;

  router.post(`${base}/forgot-password`, async (req, res) => {
    const { identifier } = forgotPasswordSchema.parse(req.body ?? {});
    const { background } = await requestPasswordReset(deps, identifier, req.clientIp);
    res.status(202).json({ status: 'ok' });
    runInBackground(logger, 'forgot-password', background);
  });

  router.post(`${base}/reset-password`, async (req, res) => {
    const { token, password } = resetPasswordSchema.parse(req.body ?? {});
    await resetPassword(deps, token, password);
    res.json({ status: 'password_changed' });
  });
}

/** Sent before the data goes. A failed email does not stop the deletion. */
async function tellAccountDeleted(
  deps: IdentityDeps,
  userId: string,
  logger: Logger,
): Promise<void> {
  try {
    const profile = await deps.users.loadProfile(userId);
    await deps.notifications.sendNow({
      id: `deleted-${userId}`,
      template: 'account_deleted',
      to: { userId, email: profile.email, name: profile.fullName },
      data: {},
    });
  } catch (error) {
    logger.warn('The deletion notice was not sent', { error });
  }
}

/** Turning the emailed code on and off, for whoever is signed in. */
function registerTwoStepRoutes(router: Router, base: string, context: RouteContext): void {
  const { deps } = context;

  router.post(`${base}/start`, async (req, res) => {
    const auth = requireAuth(req);
    const { password } = passwordOnlySchema.parse(req.body ?? {});
    const challenge = await withRetryAfter(res, () => startTwoStep(deps, auth, password));
    res.json({ challenge });
  });

  router.post(`${base}/confirm`, async (req, res) => {
    const auth = requireAuth(req);
    const input = codeSchema.parse(req.body ?? {});
    await withRetryAfter(res, () => confirmTwoStep(deps, auth, input));
    res.json(await getAccount(deps, auth.userId, auth.role));
  });

  router.post(`${base}/resend`, async (req, res) => {
    const auth = requireAuth(req);
    const { challenge } = resendCodeSchema.parse(req.body ?? {});
    await withRetryAfter(res, () => resendEnableCode(deps, auth, challenge));
    res.json({ status: 'sent' });
  });

  router.post(`${base}/disable`, async (req, res) => {
    const auth = requireAuth(req);
    const { password } = passwordOnlySchema.parse(req.body ?? {});
    await withRetryAfter(res, () => disableTwoStep(deps, auth, password));
    res.json(await getAccount(deps, auth.userId, auth.role));
  });
}

/** /api/me: the signed-in landlord (FR-L1). Mounted behind requireLandlord. */
export function registerLandlordRoutes(router: Router, context: RouteContext): void {
  const { deps } = context;

  registerTwoStepRoutes(router, '/two-step', context);

  router.get('/', async (req, res) => {
    const auth = requireAuth(req);
    res.json(await getAccount(deps, auth.userId, auth.role));
  });

  router.patch('/', async (req, res) => {
    const auth = requireAuth(req);
    const update = updateAccountSchema.parse(req.body ?? {});
    res.json(await updateAccount(deps, auth.userId, auth.role, update));
  });

  router.post('/password', async (req, res) => {
    const auth = requireAuth(req);
    const input = changePasswordSchema.parse(req.body ?? {});
    const session = await withRetryAfter(res, () =>
      changePassword(deps, auth, input, req.clientIp),
    );
    setSessionCookie(res, session, context.secureCookies, deps.clock.now().getTime(), 'landlord');
    res.json({ status: 'password_changed' });
  });

  router.post('/email', async (req, res) => {
    const auth = requireAuth(req);
    const { email, password } = changeOwnEmailSchema.parse(req.body ?? {});
    await withRetryAfter(res, () => checkPassword(deps, auth, password));
    await startEmailChange(deps, auth.userId, auth.role, email);
    res.status(202).json({ status: 'confirmation_sent' });
  });

  router.delete('/', async (req, res) => {
    const auth = requireAuth(req);
    const { password } = deleteOwnAccountSchema.parse(req.body ?? {});
    await withRetryAfter(res, () => checkPassword(deps, auth, password));
    await tellAccountDeleted(deps, auth.userId, context.logger);
    await deps.landlords.deleteData({ userId: auth.userId });
    clearSessionCookie(res, context.secureCookies, 'landlord');
    res.status(204).end();
  });
}

/** /api/admin/auth/*: administrator sign-in. In front of the admin guard. */
export function registerAdminAuthRoutes(router: Router, context: RouteContext): void {
  const { deps, secureCookies } = context;
  const sessionLoader = loadSession(deps, 'admin');

  router.post('/login', async (req, res) => {
    const input = adminLoginSchema.parse(req.body ?? {});
    const result = await withRetryAfter(res, () => adminLogin(deps, input, req.clientIp));
    if (result.twoStep) {
      res.json({ twoStep: true, challenge: result.challenge });
      return;
    }
    setSessionCookie(res, result, secureCookies, deps.clock.now().getTime(), 'admin');
    res.json({ twoStep: false });
  });

  router.post('/login/code', async (req, res) => {
    const input = codeSchema.parse(req.body ?? {});
    const session = await withRetryAfter(res, () => adminLoginWithCode(deps, input));
    setSessionCookie(res, session, secureCookies, deps.clock.now().getTime(), 'admin');
    res.json({ status: 'signed_in' });
  });

  router.post('/login/resend', async (req, res) => {
    const { challenge } = resendCodeSchema.parse(req.body ?? {});
    await withRetryAfter(res, () => resendChallenge(deps, challenge, 'login'));
    res.json({ status: 'sent' });
  });

  router.post('/logout', sessionLoader, async (req, res) => {
    if (req.auth !== undefined) await endSession(deps, req.auth.sessionId);
    clearSessionCookie(res, secureCookies, 'admin');
    res.status(204).end();
  });
}

/** /api/admin/me: the signed-in administrator. Mounted behind requireAdmin. */
export function registerAdminRoutes(router: Router, context: RouteContext): void {
  registerTwoStepRoutes(router, '/security/two-step', context);

  const { deps } = context;

  router.get('/me', async (req, res) => {
    const auth = requireAuth(req);
    res.json(await getAccount(deps, auth.userId, auth.role));
  });

  router.patch('/me', async (req, res) => {
    const auth = requireAuth(req);
    const update = updateStaffProfileSchema.parse(req.body ?? {});
    res.json(await updateAccount(deps, auth.userId, auth.role, update));
  });

  router.post('/me/password', async (req, res) => {
    const auth = requireAuth(req);
    const input = changePasswordSchema.parse(req.body ?? {});
    const session = await withRetryAfter(res, () =>
      changePassword(deps, auth, input, req.clientIp),
    );
    setSessionCookie(res, session, context.secureCookies, deps.clock.now().getTime(), 'admin');
    res.json({ status: 'password_changed' });
  });

  router.post('/me/email', async (req, res) => {
    const auth = requireAuth(req);
    const { email, password } = changeOwnEmailSchema.parse(req.body ?? {});
    await withRetryAfter(res, () => checkPassword(deps, auth, password));
    await startEmailChange(deps, auth.userId, auth.role, email);
    res.status(202).json({ status: 'confirmation_sent' });
  });
}
