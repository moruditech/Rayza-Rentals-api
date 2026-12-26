import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Db } from 'mongodb';
import { startServer, type RunningServer } from '../server.js';
import type { AppModule } from '../module.js';
import { captureLogs } from '../../test-support/log-capture.js';
import { startTestMongo, type TestMongo } from '../../test-support/mongo.js';
import { waitFor } from '../../test-support/wait-for.js';

const body = (response: { body: unknown }) => response.body as { error: { code: string } };

describe('server with no environment variables at all (Coding Plan, Phase 2 "done when")', () => {
  let running: RunningServer;
  const logs = captureLogs();

  beforeAll(async () => {
    running = await startServer({ env: {}, port: 0, logWrite: logs.write });
  });
  afterAll(async () => {
    await running.shutdown.run('test');
  });

  it('starts, answers /healthz, and reports /readyz as unavailable', async () => {
    const base = `http://127.0.0.1:${running.port}`;
    const health = await request(base).get('/healthz');
    expect(health.status).toBe(200);
    const ready = await request(base).get('/readyz');
    expect(ready.status).toBe(503);
    const api = await request(base).get('/api/listings');
    expect(api.status).toBe(503);
    expect(body(api).error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('reports every missing Core setting clearly', () => {
    const coreLines = logs
      .lines()
      .filter((line) => line['msg'] === 'Setting needs attention' && line['class'] === 'core');
    expect(coreLines.map((line) => line['setting'])).toEqual([
      'MONGODB_URI',
      'PUBLIC_SITE_URL',
      'LANDLORD_APP_URL',
      'ADMIN_APP_URL',
    ]);
    const hints = logs
      .lines()
      .filter((line) => line['msg'] === 'Setting needs attention')
      .map((line) => line['hint']);
    expect(hints.length).toBeGreaterThan(5);
    expect(hints).not.toContain('[REDACTED]');
    expect(hints[0]).toContain('503 SERVICE_UNAVAILABLE');
    expect(logs.text()).toContain('Core settings are missing or invalid');
    expect(logs.text()).toContain('CF_ORIGIN_SECRET is not set');
  });

  it('repeats the Core warning on a timer', async () => {
    const repeatLogs = captureLogs();
    const second = await startServer({
      env: {},
      port: 0,
      logWrite: repeatLogs.write,
      coreReminderMs: 20,
    });
    await waitFor(
      () =>
        repeatLogs.lines().filter((line) => line['msg'] === 'Core settings are missing or invalid')
          .length >= 3,
    );
    await second.shutdown.run('test');
  });
});

describe('server with a database', () => {
  let mongo: TestMongo;
  beforeAll(async () => {
    mongo = await startTestMongo();
  });
  afterAll(async () => {
    await mongo.stop();
  });

  it('connects in the background, ensures module indexes and then serves requests', async () => {
    const indexed: string[] = [];
    const module: AppModule = {
      name: 'probe',
      collections: ['probes'],
      registerIndexes: async (db: Db) => {
        await db.collection('probes').createIndex({ key: 1 }, { unique: true });
        indexed.push('probes');
      },
      registerRoutes: (routers) => {
        routers.public.get('/probe', (_req, res) => {
          res.json({ ok: true });
        });
      },
    };
    const logs = captureLogs();
    const running = await startServer({
      env: {
        MONGODB_URI: mongo.uri,
        PUBLIC_SITE_URL: 'https://rayza.example',
        LANDLORD_APP_URL: 'https://rayza.example',
        ADMIN_APP_URL: 'https://rayza.example',
      },
      port: 0,
      logWrite: logs.write,
      modules: [module],
    });
    const base = `http://127.0.0.1:${running.port}`;

    await waitFor(() => running.composition.platform.db.status() === 'ready', 20_000);
    await waitFor(() => indexed.length === 1);

    expect((await request(base).get('/readyz')).status).toBe(200);
    expect((await request(base).get('/api/probe')).body).toEqual({ ok: true });
    expect(logs.text()).not.toContain(mongo.uri);

    const result = await running.shutdown.run('test');
    expect(result.clean).toBe(true);
    await expect(request(base).get('/healthz')).rejects.toThrow();
  });

  it('wires the platform services: indexes, daily IP key job, module jobs and subscriptions', async () => {
    const calls: string[] = [];
    const module: AppModule = {
      name: 'wired',
      collections: [],
      registerIndexes: () => Promise.resolve(),
      registerRoutes: () => undefined,
      registerJobs: (scheduler) => {
        calls.push('jobs');
        scheduler.register({
          name: 'wired.job',
          schedule: { everyMs: 60_000 },
          run: () => Promise.resolve(),
        });
      },
      registerSubscriptions: () => {
        calls.push('subscriptions');
      },
    };
    const kek = Buffer.alloc(32, 7).toString('base64');
    const running = await startServer({
      env: { MONGODB_URI: mongo.uri, CRYPTO_KEK_V1: kek, CRYPTO_KEK_CURRENT: '1' },
      port: 0,
      logWrite: () => undefined,
      modules: [module],
    });
    const { platform } = running.composition;
    await waitFor(() => platform.db.status() === 'ready', 20_000);
    expect(calls).toEqual(['jobs', 'subscriptions']);
    expect(platform.scheduler.jobs().map((job) => job.name)).toEqual([
      'platform.daily-ip-key',
      'wired.job',
    ]);

    expect(await platform.scheduler.runNow('platform.daily-ip-key')).toBe('ran');
    const keys = platform.db.get().collection('dataKeys');
    expect(await keys.countDocuments({ purpose: 'daily-ip' })).toBe(1);
    const indexes = await keys.indexes();
    expect(indexes.map((index) => index.name)).toContain('expires_ttl');

    expect((await running.shutdown.run('test')).clean).toBe(true);
  });

  it('starts and reports two modules that claim the same collection, without stopping', async () => {
    const make = (name: string): AppModule => ({
      name,
      collections: ['users'],
      registerIndexes: () => Promise.resolve(),
      registerRoutes: () => undefined,
    });
    const logs = captureLogs();
    const running = await startServer({
      env: {},
      port: 0,
      logWrite: logs.write,
      modules: [make('a'), make('b')],
    });
    expect(logs.text()).toContain('Two modules claim the same collection');
    expect((await request(`http://127.0.0.1:${running.port}`).get('/healthz')).status).toBe(200);
    await running.shutdown.run('test');
  });

  it('shuts down within the time limit even with a connection held open', async () => {
    const running = await startServer({
      env: {},
      port: 0,
      httpDrainMs: 100,
      logWrite: () => undefined,
    });
    const net = await import('node:net');
    const socket = net.connect(running.port, '127.0.0.1');
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write('GET /healthz HTTP/1.1\r\nHost: x\r\n'); // incomplete request keeps the socket busy
    socket.on('error', () => undefined);
    const started = Date.now();
    const result = await running.shutdown.run('test');
    expect(result.clean).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
    socket.destroy();
  });
});
