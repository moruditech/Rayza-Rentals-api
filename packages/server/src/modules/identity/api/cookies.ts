import type { Request, Response } from 'express';
import type { UserRole } from '../../../shared/index.js';
import { ADMIN_SESSION_COOKIE, SESSION_COOKIE } from '../domain/constants.js';
import type { StartedSession } from '../application/session-service.js';

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,128}$/;

const cookieName = (role: UserRole) => (role === 'admin' ? ADMIN_SESSION_COOKIE : SESSION_COOKIE);

function valueOf(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (header === undefined) return null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) {
      const value = part.slice(separator + 1).trim();
      return TOKEN_SHAPE.test(value) ? value : null;
    }
  }
  return null;
}

/**
 * The session token for the dashboard being used, or null. The other cookie is read only when this one is
 * absent, so the guard can answer FORBIDDEN for the wrong role. The guard still checks the role.
 */
export function readSessionToken(req: Request, role: UserRole): string | null {
  return (
    valueOf(req, cookieName(role)) ??
    valueOf(req, cookieName(role === 'admin' ? 'landlord' : 'admin'))
  );
}

/**
 * httpOnly (scripts cannot read it), Secure (HTTPS only), SameSite=Strict (SDD 4.5).
 * Without "keep me signed in" it has no expiry, so the browser drops it when it closes.
 */
function baseOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: 'strict', path: '/' } as const;
}

export function setSessionCookie(
  res: Response,
  session: StartedSession,
  secure: boolean,
  nowMs: number,
  role: UserRole,
): void {
  res.cookie(cookieName(role), session.token, {
    ...baseOptions(secure),
    ...(session.persistent ? { maxAge: session.expiresAt.getTime() - nowMs } : {}),
  });
}

export function clearSessionCookie(res: Response, secure: boolean, role: UserRole): void {
  res.clearCookie(cookieName(role), baseOptions(secure));
}
