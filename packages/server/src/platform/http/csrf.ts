import type { RequestHandler } from 'express';
import { AppError } from '../../shared/index.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defence against forged requests, on top of SameSite=Strict. SameSite treats every subdomain of one
 * domain as the same site, so it cannot tell the dashboards apart from each other.
 *
 * A browser always sends Origin on a cross-origin state change. When it is present it must be the one
 * dashboard that owns these routes, and the request must carry X-Rayza-Request, which forces a preflight.
 * A request without Origin does not come from a web page, so it has no cookie a page could abuse.
 */
export function csrfGuard(allowedOrigin: string | null): RequestHandler {
  return (req, _res, next) => {
    const origin = req.headers.origin;
    if (SAFE_METHODS.has(req.method) || origin === undefined) {
      next();
      return;
    }
    if (origin !== allowedOrigin || req.headers['x-rayza-request'] === undefined) {
      next(new AppError('FORBIDDEN'));
      return;
    }
    next();
  };
}
