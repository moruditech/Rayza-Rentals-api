import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoClient, type Db } from 'mongodb';
import { fixedClock } from '../../clock/index.js';
import { startTestMongo, type TestMongo } from '../../../test-support/mongo.js';
import { errorHandler } from '../../http/error-handler.js';
import { createLogger } from '../../logging/index.js';
import {
  createDatabaseRateLimiter,
  createMemoryRateLimiter,
  ensureRateLimitIndexes,
  RATE_LIMITS_COLLECTION,
  rateLimit,
} from '../index.js';

describe('in-memory limiter (D-18)', () => {
  it('allows up to max in a window, then refuses with a retry time', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const limiter = createMemoryRateLimiter({ windowMs: 60_000, max: 3, clock });
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await limiter.consume('ip-1'));
    expect(results.map((result) => result.allowed)).toEqual([true, true, true, false]);
    expect(results.map((result) => result.remaining)).toEqual([2, 1, 0, 0]);
    expect(results[3]?.retryAfterMs).toBe(60_000);
  });

  it('counts keys separately and resets after the window', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const limiter = createMemoryRateLimiter({ windowMs: 1000, max: 1, clock });
    expect((await limiter.consume('a')).allowed).toBe(true);
    expect((await limiter.consume('a')).allowed).toBe(false);
    expect((await limiter.consume('b')).allowed).toBe(true);
    clock.advance(1000);
    expect((await limiter.consume('a')).allowed).toBe(true);
  });

  it('stays within its key limit', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const limiter = createMemoryRateLimiter({ windowMs: 60_000, max: 1, clock, maxKeys: 3 });
    for (let i = 0; i < 10; i += 1) await limiter.consume(`k${i}`);
    // The oldest keys were dropped, so an early key is allowed again.
    expect((await limiter.consume('k0')).allowed).toBe(true);
  });
});

describe('database limiter (D-18)', () => {
  let mongo: TestMongo;
  let client: MongoClient;
  let db: Db;
  beforeAll(async () => {
    mongo = await startTestMongo('ratelimit_test');
    client = new MongoClient(mongo.uri);
    await client.connect();
    db = client.db();
    await ensureRateLimitIndexes(db);
  });
  afterAll(async () => {
    await client.close();
    await mongo.stop();
  });

  it('limits across instances and resets after the window', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const make = () =>
      createDatabaseRateLimiter({
        name: 'login',
        windowMs: 60_000,
        max: 3,
        clock,
        getDb: () => db,
      });
    const a = make();
    const b = make(); // a second server instance
    const results = [
      await a.consume('+27821234567'),
      await b.consume('+27821234567'),
      await a.consume('+27821234567'),
      await b.consume('+27821234567'),
    ];
    expect(results.map((result) => result.allowed)).toEqual([true, true, true, false]);
    expect(results[3]?.retryAfterMs).toBe(60_000);

    clock.advance(60_000);
    expect((await a.consume('+27821234567')).allowed).toBe(true);
  });

  it('counts correctly under concurrent first requests', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const limiter = createDatabaseRateLimiter({
      name: 'race',
      windowMs: 60_000,
      max: 5,
      clock,
      getDb: () => db,
    });
    const results = await Promise.all(Array.from({ length: 10 }, () => limiter.consume('same')));
    expect(results.filter((result) => result.allowed)).toHaveLength(5);
  });

  it('keeps names separate, and stores no readable key', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const login = createDatabaseRateLimiter({
      name: 'login',
      windowMs: 60_000,
      max: 1,
      clock,
      getDb: () => db,
    });
    const reset = createDatabaseRateLimiter({
      name: 'reset',
      windowMs: 60_000,
      max: 1,
      clock,
      getDb: () => db,
    });
    await login.consume('thabo@example.com');
    expect((await login.consume('thabo@example.com')).allowed).toBe(false);
    expect((await reset.consume('thabo@example.com')).allowed).toBe(true);
    const stored = JSON.stringify(await db.collection(RATE_LIMITS_COLLECTION).find({}).toArray());
    expect(stored).not.toContain('thabo');
    expect(stored).not.toContain('+27821234567');
  });

  it('has a TTL index so old windows disappear', async () => {
    const indexes = await db.collection(RATE_LIMITS_COLLECTION).indexes();
    expect(indexes.find((index) => index.name === 'expires_ttl')?.expireAfterSeconds).toBe(0);
  });
});

describe('rateLimit middleware', () => {
  it('answers 429 RATE_LIMITED with Retry-After once the limit is passed', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const app = express();
    app.get(
      '/x',
      rateLimit({
        limiter: createMemoryRateLimiter({ windowMs: 60_000, max: 2, clock }),
        key: () => 'client',
      }),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
    app.use(errorHandler(createLogger({ level: 'error', write: () => undefined })));

    expect((await request(app).get('/x')).status).toBe(200);
    expect((await request(app).get('/x')).status).toBe(200);
    const limited = await request(app).get('/x');
    expect(limited.status).toBe(429);
    expect((limited.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toBe('60');
  });
});
