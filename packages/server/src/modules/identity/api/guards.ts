import type { Request, RequestHandler } from 'express';
import { AppError, type UserRole } from '../../../shared/index.js';
import { authenticate, type AuthContext } from '../application/session-service.js';
import type { IdentityDeps } from '../application/deps.js';
import { readSessionToken } from './cookies.js';
import { staffMayCall } from '../domain/staff-policy.js';

type AuthDeps = Pick<IdentityDeps, 'sessions' | 'users' | 'clock' | 'adminIdleMs'>;

/** Reads the session cookie and sets req.auth. A missing or invalid session is not an error here. */
export function loadSession(deps: AuthDeps, role: UserRole): RequestHandler {
  return async (req, _res, next) => {
    const token = readSessionToken(req, role);
    if (token !== null) {
      const context = await authenticate(deps, token);
      if (context !== null) req.auth = context;
    }
    next();
  };
}

/** The signed-in person, or UNAUTHENTICATED. */
export function requireAuth(req: Request): AuthContext {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth;
}

/** Guard for /api/me: a signed-in landlord. */
export function requireLandlord(deps: AuthDeps): RequestHandler {
  const load = loadSession(deps, 'landlord');
  return async (req, res, next) => {
    await load(req, res, () => undefined);
    if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
    if (req.auth.role !== 'landlord') throw new AppError('FORBIDDEN');
    next();
  };
}

/** Guard for /api/admin: an administrator who has passed the second factor (NFR-S3). */
export function requireAdmin(deps: AuthDeps): RequestHandler {
  const load = loadSession(deps, 'admin');
  return async (req, res, next) => {
    await load(req, res, () => undefined);
    if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
    if (req.auth.role !== 'admin') throw new AppError('FORBIDDEN');
    if (!req.auth.mfaVerified) throw new AppError('UNAUTHENTICATED'); // password step only: the second factor is still missing
    if (req.auth.staffRole === null) throw new AppError('FORBIDDEN');
    if (!staffMayCall(req.auth.staffRole, req.method, req.path)) {
      throw new AppError('FORBIDDEN', { message: 'Your role does not allow this.' });
    }
    next();
  };
}
