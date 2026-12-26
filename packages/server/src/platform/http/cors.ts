import type { RequestHandler } from 'express';

const METHODS = 'GET, POST, PATCH, DELETE';
const PREFLIGHT_MAX_AGE_SECONDS = '600';
/** Headers the front end reads: how long to wait after a 429, and the request ID in an error. */
const EXPOSED_HEADERS = 'Retry-After, X-Request-Id';
const ALLOWED_HEADERS = 'Content-Type, X-Rayza-Request';
/** Paths that use the session cookie. An anonymous origin gets no access to them. */
const SIGNED_IN_PATH = /^\/api\/(me|admin|auth)(\/|$)/i;

/**
 * Lets the front end, which is hosted separately, call the API from the browser.
 *
 * Only exact origins are accepted, never `*`. `credentialed` origins (the dashboards) may send the
 * session cookie. `anonymous` origins (the tenant site) may only call public routes, without it. Any other origin gets no CORS headers, so its browser
 * refuses to hand the response to the page. CORS protects the response; it does not stop the
 * request from arriving: the SameSite=Strict cookie and the CSRF guard do that.
 *
 * Answers the preflight (OPTIONS) request itself, ahead of the database gate and body parsing,
 * so a preflight never depends on the database being up.
 */
export function cors(
  credentialed: readonly string[],
  anonymous: readonly string[] = [],
): RequestHandler {
  const withCookie = new Set(credentialed);
  const withoutCookie = new Set(anonymous);
  return (req, res, next) => {
    // Always, so a cached public response is never reused for a different origin.
    res.vary('Origin');
    const origin = req.headers.origin;
    if (origin === undefined) {
      next();
      return;
    }
    const trusted = withCookie.has(origin);
    const accepted = trusted || (withoutCookie.has(origin) && !SIGNED_IN_PATH.test(req.path));
    if (accepted) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      if (trusted) res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Expose-Headers', EXPOSED_HEADERS);
    }
    const preflight = req.method === 'OPTIONS' && req.headers['access-control-request-method'];
    if (preflight === undefined || preflight === '') {
      next();
      return;
    }
    if (accepted) {
      res.setHeader('Access-Control-Allow-Methods', METHODS);
      res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS);
      res.setHeader('Access-Control-Max-Age', PREFLIGHT_MAX_AGE_SECONDS);
      res.vary('Access-Control-Request-Headers');
    }
    res.status(204).end();
  };
}
