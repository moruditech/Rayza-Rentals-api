import { createHash } from 'node:crypto';
import type { Db } from 'mongodb';
import { AppError } from '../../shared/index.js';
import type { Request, RequestHandler } from 'express';
import type { Clock } from '../clock/index.js';

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  /** When not allowed: how long until the window resets. */
  readonly retryAfterMs: number;
}

export interface RateLimiter {
  /** Counts one attempt for the key and says whether it is within the limit. */
  consume(key: string): Promise<RateLimitResult>;
}

export interface WindowOptions {
  windowMs: number;
  max: number;
  clock: Clock;
}

/** Public high-volume endpoints (D-18). Per process: it resets on restart and on each deploy. */
export function createMemoryRateLimiter(
  options: WindowOptions & { maxKeys?: number },
): RateLimiter {
  const { windowMs, max, clock } = options;
  const maxKeys = options.maxKeys ?? 10_000;
  const windows = new Map<string, { start: number; count: number }>();

  return {
    consume: (key) => {
      const now = clock.now().getTime();
      let window = windows.get(key);
      if (window === undefined || window.start + windowMs <= now) {
        window = { start: now, count: 0 };
        if (windows.size >= maxKeys) {
          for (const [candidate, value] of windows) {
            if (value.start + windowMs <= now) windows.delete(candidate);
          }
          // Still full of live windows: drop the oldest so memory stays bounded.
          if (windows.size >= maxKeys) {
            const oldest = windows.keys().next().value;
            if (oldest !== undefined) windows.delete(oldest);
          }
        }
        windows.delete(key);
        windows.set(key, window);
      }
      window.count += 1;
      const allowed = window.count <= max;
      return Promise.resolve({
        allowed,
        remaining: Math.max(0, max - window.count),
        retryAfterMs: allowed ? 0 : window.start + windowMs - now,
      });
    },
  };
}

export const RATE_LIMITS_COLLECTION = 'rateLimits';

interface RateLimitDoc {
  _id: string;
  windowStart: Date;
  count: number;
  expiresAt: Date;
}

const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

/**
 * Sensitive endpoints: login, reset, contact reveal, admin search (D-18).
 * Shared between instances. Keys are hashed, so no mobile number, email or IP is stored.
 * @param name separates limits: "login:ip", "reset:email" and so on
 */
export function createDatabaseRateLimiter(
  options: WindowOptions & { name: string; getDb: () => Db },
): RateLimiter {
  const { windowMs, max, clock, name } = options;

  const attempt = async (id: string): Promise<RateLimitDoc | null> => {
    const now = clock.now();
    const expired = {
      $lte: [{ $add: [{ $ifNull: ['$windowStart', new Date(0)] }, windowMs] }, now],
    };
    return options
      .getDb()
      .collection<RateLimitDoc>(RATE_LIMITS_COLLECTION)
      .findOneAndUpdate(
        { _id: id },
        [
          {
            $set: {
              count: { $cond: [expired, 1, { $add: [{ $ifNull: ['$count', 0] }, 1] }] },
              windowStart: { $cond: [expired, now, '$windowStart'] },
              expiresAt: { $cond: [expired, new Date(now.getTime() + windowMs), '$expiresAt'] },
            },
          },
        ],
        { upsert: true, returnDocument: 'after' },
      );
  };

  return {
    consume: async (key) => {
      const id = createHash('sha256').update(`${name}\u0000${key}`).digest('hex');
      let doc: RateLimitDoc | null;
      try {
        doc = await attempt(id);
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        doc = await attempt(id); // two first requests raced to create the document
      }
      if (doc === null) throw new Error('Rate limit update returned no document');
      const allowed = doc.count <= max;
      return {
        allowed,
        remaining: Math.max(0, max - doc.count),
        retryAfterMs: allowed
          ? 0
          : Math.max(0, doc.windowStart.getTime() + windowMs - clock.now().getTime()),
      };
    },
  };
}

export async function ensureRateLimitIndexes(db: Db): Promise<void> {
  await db
    .collection(RATE_LIMITS_COLLECTION)
    .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expires_ttl' });
}

/** Counts one use and throws 429 RATE_LIMITED, with how long to wait, when the limit is passed. */
export async function enforceLimit(limiter: RateLimiter, key: string): Promise<void> {
  const result = await limiter.consume(key);
  if (!result.allowed) {
    throw new AppError('RATE_LIMITED', {
      retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfterMs / 1000)),
    });
  }
}

/**
 * Express middleware. When the limit is passed it answers 429 RATE_LIMITED with Retry-After.
 * @param key what to count: usually the client IP, or a normalised identifier
 */
export function rateLimit(options: {
  limiter: RateLimiter;
  key: (req: Request) => string;
}): RequestHandler {
  return async (req, res, next) => {
    const result = await options.limiter.consume(options.key(req));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
      next(new AppError('RATE_LIMITED'));
      return;
    }
    next();
  };
}
