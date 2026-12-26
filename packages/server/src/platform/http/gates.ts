import type { Request, RequestHandler, Response } from 'express';
import { AppError } from '../../shared/index.js';
import type { DatabaseService } from '../db/index.js';

const UNAVAILABLE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Rayza Rentals is unavailable</title>
</head>
<body style="font-family: sans-serif; margin: 2rem; line-height: 1.5">
<h1>We will be right back</h1>
<p>Rayza Rentals is not available at the moment. Please try again in a few minutes.</p>
</body>
</html>
`;

/** True for a browser page request that expects HTML rather than JSON. */
function wantsHtml(req: Request): boolean {
  // baseUrl matters: the gate may be mounted under /api, which removes the prefix from req.path.
  const fullPath = `${req.baseUrl}${req.path}`;
  const isApi = fullPath === '/api' || fullPath.startsWith('/api/');
  return req.method === 'GET' && !isApi && req.accepts(['json', 'html']) === 'html';
}

export function sendServiceUnavailablePage(res: Response): void {
  res
    .status(503)
    .setHeader('Retry-After', '30')
    .setHeader('Cache-Control', 'no-store')
    .type('html')
    .send(UNAVAILABLE_PAGE);
}

/**
 * Detailed Design 4.6 and Implementation Plan 6.2: when the database is not ready, the API returns
 * 503 SERVICE_UNAVAILABLE and public pages show a short error page. The process keeps running.
 */
export function databaseGate(db: DatabaseService): RequestHandler {
  return (req, res, next) => {
    if (db.status() === 'ready') {
      next();
      return;
    }
    if (wantsHtml(req)) {
      sendServiceUnavailablePage(res);
      return;
    }
    next(new AppError('SERVICE_UNAVAILABLE'));
  };
}

/** Returns 503 FEATURE_UNAVAILABLE when a feature is not configured (D-23). */
export function requireFeature(isAvailable: () => boolean): RequestHandler {
  return (_req, _res, next) => {
    next(isAvailable() ? undefined : new AppError('FEATURE_UNAVAILABLE'));
  };
}

/** Fail-closed guard used until the identity module supplies real authentication (Phase 5). */
export const denyAll: RequestHandler = (_req, _res, next) => {
  next(new AppError('UNAUTHENTICATED'));
};
