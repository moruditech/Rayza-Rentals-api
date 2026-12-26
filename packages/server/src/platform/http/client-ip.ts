import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request, RequestHandler } from 'express';

const ORIGIN_HEADER = 'x-origin-auth';
const CLIENT_IP_HEADER = 'cf-connecting-ip';
const SERVER_HEADER = 'x-server-auth';
const SERVER_CLIENT_IP_HEADER = 'x-client-ip';

function safeEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}

function headerValue(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Implementation Plan 5.3: CF-Connecting-IP is trusted only when the request carries
 * X-Origin-Auth equal to CF_ORIGIN_SECRET (added by a Cloudflare request-header rule).
 * Without the secret configured, or without a match, the socket address is used.
 */
export function resolveClientIp(
  req: Request,
  originSecret: string | null,
  tenantServerSecret: string | null = null,
): string {
  const socketIp = req.socket.remoteAddress ?? 'unknown';

  // The tenant web server calls on behalf of a visitor and says who, proved by its own secret.
  const server = headerValue(req, SERVER_HEADER);
  if (
    tenantServerSecret !== null &&
    server !== undefined &&
    safeEqual(server, tenantServerSecret)
  ) {
    const visitor = headerValue(req, SERVER_CLIENT_IP_HEADER)?.trim();
    if (visitor !== undefined && isIP(visitor) !== 0) return visitor;
  }
  if (originSecret === null) return socketIp;

  const presented = headerValue(req, ORIGIN_HEADER);
  if (presented === undefined || !safeEqual(presented, originSecret)) return socketIp;

  const forwarded = headerValue(req, CLIENT_IP_HEADER)?.trim();
  return forwarded !== undefined && isIP(forwarded) !== 0 ? forwarded : socketIp;
}

export function clientIpMiddleware(
  originSecret: string | null,
  tenantServerSecret: string | null = null,
): RequestHandler {
  return (req, _res, next) => {
    req.clientIp = resolveClientIp(req, originSecret, tenantServerSecret);
    next();
  };
}
