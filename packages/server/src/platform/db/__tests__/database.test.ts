import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureLogs } from '../../../test-support/log-capture.js';
import { startTestMongo, type TestMongo } from '../../../test-support/mongo.js';
import { waitFor } from '../../../test-support/wait-for.js';
import { createLogger } from '../../logging/index.js';
import {
  createDatabaseService,
  databaseNameFrom,
  DEFAULT_DATABASE_NAME,
  type MongoClientLike,
} from '../index.js';

function quietLogger() {
  const capture = captureLogs();
  return { capture, logger: createLogger({ level: 'debug', write: capture.write }) };
}

/** A client whose connect fails a set number of times, then works. */
function flakyClientFactory(failures: number) {
  const calls = { created: 0, closed: 0 };
  let remaining = failures;
  const fakeDb = { command: () => Promise.resolve({ ok: 1 }) } as unknown as Db;
  return {
    calls,
    create: (): MongoClientLike => {
      calls.created += 1;
      return {
        connect: () => {
          if (remaining > 0) {
            remaining -= 1;
            return Promise.reject(new Error('connect ECONNREFUSED'));
          }
          return Promise.resolve();
        },
        db: () => fakeDb,
        close: () => {
          calls.closed += 1;
          return Promise.resolve();
        },
      };
    },
  };
}

const instantSleep = () => Promise.resolve();

describe('database service without a URI', () => {
  it('is not_configured, never throws, and get() raises SERVICE_UNAVAILABLE', async () => {
    const { logger } = quietLogger();
    const service = createDatabaseService({ uri: null, logger });
    expect(() => {
      service.start();
    }).not.toThrow();
    expect(service.status()).toBe('not_configured');
    expect(await service.ping()).toBe(false);
    expect(() => service.get()).toThrowError(
      expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }) as Error,
    );
    await service.close();
  });
});

describe('database service with a fake client', () => {
  it('retries until the connection works, then reports ready', async () => {
    const { logger, capture } = quietLogger();
    const flaky = flakyClientFactory(2);
    const sleeps: number[] = [];
    const service = createDatabaseService({
      uri: 'mongodb://localhost/rayza',
      logger,
      createClient: flaky.create,
      retry: { initialMs: 100, maxMs: 250 },
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });
    const connected: string[] = [];
    service.onConnected(() => {
      connected.push('index');
      return Promise.resolve();
    });

    expect(service.status()).toBe('failing');
    service.start();
    await waitFor(() => service.status() === 'ready');

    expect(flaky.calls.created).toBe(3);
    expect(flaky.calls.closed).toBe(2);
    expect(sleeps).toEqual([100, 200]);
    expect(connected).toEqual(['index']);
    expect(capture.text()).toContain('Database connection failed');
    await service.close();
  });

  it('caps the retry delay', async () => {
    const { logger } = quietLogger();
    const flaky = flakyClientFactory(4);
    const sleeps: number[] = [];
    const service = createDatabaseService({
      uri: 'mongodb://localhost/rayza',
      logger,
      createClient: flaky.create,
      retry: { initialMs: 100, maxMs: 250 },
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });
    service.start();
    await waitFor(() => service.status() === 'ready');
    expect(sleeps).toEqual([100, 200, 250, 250]);
    await service.close();
  });

  it('runs handlers registered after the connection straight away, and survives a failing handler', async () => {
    const { logger, capture } = quietLogger();
    const service = createDatabaseService({
      uri: 'mongodb://localhost/rayza',
      logger,
      createClient: flakyClientFactory(0).create,
      sleep: instantSleep,
    });
    service.start();
    await waitFor(() => service.status() === 'ready');
    let ran = false;
    service.onConnected(() => {
      ran = true;
      return Promise.reject(new Error('index build failed'));
    });
    await waitFor(() => ran);
    expect(service.status()).toBe('ready');
    expect(capture.text()).toContain('Database connection handler failed');
    await service.close();
  });

  it('stops retrying when closed', async () => {
    const { logger } = quietLogger();
    const flaky = flakyClientFactory(1_000_000);
    const service = createDatabaseService({
      uri: 'mongodb://localhost/rayza',
      logger,
      createClient: flaky.create,
      retry: { initialMs: 1, maxMs: 1 },
    });
    service.start();
    await waitFor(() => flaky.calls.created >= 2);
    await service.close();
    const created = flaky.calls.created;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(flaky.calls.created).toBe(created);
    expect(service.status()).toBe('failing');
  });
});

describe('databaseNameFrom', () => {
  it('reads the database name from the connection string', () => {
    expect(databaseNameFrom('mongodb+srv://u:p@cluster.example.net/rayza?retryWrites=true')).toBe(
      'rayza',
    );
    expect(databaseNameFrom('mongodb://localhost:27017/my%20db')).toBe('my db');
  });

  it('falls back to the default name', () => {
    expect(databaseNameFrom('mongodb+srv://u:p@cluster.example.net/?retryWrites=true')).toBe(
      DEFAULT_DATABASE_NAME,
    );
    expect(databaseNameFrom('mongodb://localhost:27017')).toBe(DEFAULT_DATABASE_NAME);
  });
});

describe('database service against a real MongoDB', () => {
  let mongo: TestMongo;
  beforeAll(async () => {
    mongo = await startTestMongo();
  });
  afterAll(async () => {
    await mongo.stop();
  });

  it('connects, pings, runs index handlers and closes', async () => {
    const { logger } = quietLogger();
    const service = createDatabaseService({ uri: mongo.uri, logger });
    const indexed: string[] = [];
    service.onConnected(async (db) => {
      await db.collection('probe').createIndex({ slug: 1 }, { unique: true });
      indexed.push(db.databaseName);
    });
    service.start();
    await waitFor(() => service.status() === 'ready', 20_000);

    expect(await service.ping()).toBe(true);
    expect(service.get().databaseName).toBe('rayza_test');
    await waitFor(() => indexed.length === 1);
    expect(indexed).toEqual(['rayza_test']);
    const indexes = await service.get().collection('probe').indexes();
    expect(indexes.map((index) => index.name)).toContain('slug_1');

    await service.close();
    expect(service.status()).toBe('failing');
    expect(() => service.get()).toThrowError(
      expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }) as Error,
    );
  });

  it('keeps retrying when MongoDB is not reachable, without throwing', async () => {
    const { logger, capture } = quietLogger();
    const service = createDatabaseService({
      uri: 'mongodb://127.0.0.1:1/rayza?serverSelectionTimeoutMS=300&connectTimeoutMS=300',
      logger,
      retry: { initialMs: 50, maxMs: 100 },
    });
    service.start();
    await waitFor(() => capture.text().includes('Database connection failed'), 10_000);
    expect(service.status()).toBe('failing');
    await service.close();
  });
});
