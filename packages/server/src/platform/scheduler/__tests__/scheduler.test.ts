import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MongoClient, type Db } from 'mongodb';
import { systemClock, fixedClock } from '../../clock/index.js';
import { systemIds } from '../../ids/index.js';
import { createLogger } from '../../logging/index.js';
import { captureLogs } from '../../../test-support/log-capture.js';
import { fakeDatabase } from '../../../test-support/fake-db.js';
import { startTestMongo, type TestMongo } from '../../../test-support/mongo.js';
import { waitFor } from '../../../test-support/wait-for.js';
import type { DatabaseService } from '../../db/index.js';
import { createScheduler, JOB_LOCKS_COLLECTION, type Scheduler } from '../index.js';
import type { Clock } from '../../clock/index.js';

let mongo: TestMongo;
let client: MongoClient;
let mongoDb: Db;
beforeAll(async () => {
  mongo = await startTestMongo('scheduler_test');
  client = new MongoClient(mongo.uri);
  await client.connect();
  mongoDb = client.db();
});
afterAll(async () => {
  await client.close();
  await mongo.stop();
});

const created: Scheduler[] = [];
afterEach(async () => {
  await Promise.all(created.splice(0).map((scheduler) => scheduler.stop()));
  await mongoDb.collection(JOB_LOCKS_COLLECTION).deleteMany({});
});

/** A DatabaseService backed by the shared test MongoDB. */
function realDb(): DatabaseService {
  return { ...fakeDatabase('ready'), get: () => mongoDb };
}

function build(options: { clock?: Clock; enabled?: boolean; db?: DatabaseService } = {}) {
  const logs = captureLogs();
  const scheduler = createScheduler({
    db: options.db ?? realDb(),
    clock: options.clock ?? systemClock,
    ids: systemIds,
    logger: createLogger({ level: 'debug', write: logs.write }),
    enabled: options.enabled ?? true,
  });
  created.push(scheduler);
  return { scheduler, logs };
}

describe('job lock (D-08)', () => {
  it('lets only one of two instances run a job at a time', async () => {
    const a = build().scheduler;
    const b = build().scheduler;
    let running = 0;
    let peak = 0;
    let runs = 0;
    const job = {
      name: 'contended',
      schedule: { everyMs: 60_000 },
      run: async () => {
        running += 1;
        peak = Math.max(peak, running);
        runs += 1;
        await new Promise((resolve) => setTimeout(resolve, 100));
        running -= 1;
      },
    };
    a.register(job);
    b.register(job);

    const outcomes = await Promise.all([a.runNow('contended'), b.runNow('contended')]);
    expect(outcomes.sort()).toEqual(['ran', 'skipped_locked']);
    expect(peak).toBe(1);
    expect(runs).toBe(1);

    // After the first run finishes, the lock is free again.
    expect(await b.runNow('contended')).toBe('ran');
  });

  it('lets another instance take over after the lock expires (a crashed run)', async () => {
    const { scheduler } = build();
    let ran = false;
    scheduler.register({
      name: 'crashed',
      schedule: { everyMs: 60_000 },
      run: () => {
        ran = true;
        return Promise.resolve();
      },
    });
    await mongoDb.collection(JOB_LOCKS_COLLECTION).insertOne({
      _id: 'crashed' as never,
      lockedBy: 'dead-instance',
      lockedUntil: new Date(Date.now() + 60_000),
    });
    expect(await scheduler.runNow('crashed')).toBe('skipped_locked');
    await mongoDb
      .collection(JOB_LOCKS_COLLECTION)
      .updateOne({ _id: 'crashed' as never }, { $set: { lockedUntil: new Date(Date.now() - 1) } });
    expect(await scheduler.runNow('crashed')).toBe('ran');
    expect(ran).toBe(true);
  });

  it('records the outcome and releases the lock when a job fails, and keeps working', async () => {
    const { scheduler, logs } = build();
    let attempts = 0;
    scheduler.register({
      name: 'flaky',
      schedule: { everyMs: 60_000 },
      run: () => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new TypeError('boom a@example.com'))
          : Promise.resolve();
      },
    });
    expect(await scheduler.runNow('flaky')).toBe('failed');
    const doc = await mongoDb.collection(JOB_LOCKS_COLLECTION).findOne({ _id: 'flaky' as never });
    expect(doc).toMatchObject({ lastStatus: 'error', lastError: 'TypeError' });
    expect(JSON.stringify(doc)).not.toContain('a@example.com');
    expect(logs.text()).toContain('Job failed');
    expect(await scheduler.runNow('flaky')).toBe('ran');
    expect(
      await mongoDb.collection(JOB_LOCKS_COLLECTION).findOne({ _id: 'flaky' as never }),
    ).toMatchObject({
      lastStatus: 'ok',
    });
  });

  it('does not run a job twice at once within one process', async () => {
    const { scheduler } = build();
    let runs = 0;
    scheduler.register({
      name: 'once',
      schedule: { everyMs: 60_000 },
      run: async () => {
        runs += 1;
        await new Promise((resolve) => setTimeout(resolve, 50));
      },
    });
    await Promise.all([scheduler.runNow('once'), scheduler.runNow('once')]);
    expect(runs).toBe(1);
  });

  it('skips quietly when the database is not ready', async () => {
    const { scheduler } = build({ db: fakeDatabase('failing') });
    let ran = false;
    scheduler.register({
      name: 'nodb',
      schedule: { everyMs: 60_000 },
      run: () => ((ran = true), Promise.resolve()),
    });
    expect(await scheduler.runNow('nodb')).toBe('skipped_no_database');
    expect(ran).toBe(false);
  });
});

describe('timers', () => {
  it('runs interval jobs repeatedly once started', async () => {
    const { scheduler } = build();
    let runs = 0;
    scheduler.register({
      name: 'tick',
      schedule: { everyMs: 40 },
      run: () => ((runs += 1), Promise.resolve()),
    });
    scheduler.start();
    await waitFor(() => runs >= 3);
    expect(scheduler.jobs()[0]?.nextRunAt).toBeInstanceOf(Date);
  });

  it('does nothing when jobs are disabled (JOBS_ENABLED=false)', async () => {
    const { scheduler } = build({ enabled: false });
    let runs = 0;
    scheduler.register({
      name: 'off',
      schedule: { everyMs: 10 },
      run: () => ((runs += 1), Promise.resolve()),
    });
    scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(runs).toBe(0);
  });

  it('schedules daily jobs for the next SAST time', () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const { scheduler } = build({ clock });
    scheduler.register({
      name: 'daily',
      schedule: { dailyAtSast: '02:00' },
      run: () => Promise.resolve(),
    });
    scheduler.start();
    expect(scheduler.jobs()[0]?.nextRunAt?.toISOString()).toBe('2026-12-11T00:00:00.000Z');
  });

  it('rejects duplicate names and invalid schedules', () => {
    const { scheduler } = build();
    const job = { name: 'x', schedule: { everyMs: 1000 }, run: () => Promise.resolve() };
    scheduler.register(job);
    expect(() => scheduler.register(job)).toThrow('already registered');
    expect(() => scheduler.register({ ...job, name: 'y', schedule: { everyMs: 0 } })).toThrow(
      RangeError,
    );
    expect(() =>
      scheduler.register({ ...job, name: 'z', schedule: { dailyAtSast: '25:00' } }),
    ).toThrow(RangeError);
  });
});

describe('catch-up after downtime', () => {
  const dailyJob = (name: string, onRun: () => void) => ({
    name,
    schedule: { dailyAtSast: '02:00' },
    run: () => {
      onRun();
      return Promise.resolve();
    },
  });

  it('runs a daily job that was missed while the server was down', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z'); // 02:00 SAST today was 2026-12-10T00:00Z
    const { scheduler } = build({ clock });
    let runs = 0;
    scheduler.register(dailyJob('missed', () => (runs += 1)));
    await mongoDb.collection(JOB_LOCKS_COLLECTION).insertOne({
      _id: 'missed' as never,
      lockedBy: 'old',
      lockedUntil: new Date('2026-12-08T00:10:00Z'),
      lastStartedAt: new Date('2026-12-09T00:00:00Z'), // ran yesterday, not today
    });
    scheduler.start();
    scheduler.onDatabaseReady();
    await waitFor(() => runs === 1);
  });

  it('does not rerun a daily job that already ran for the latest schedule, or one that never ran', async () => {
    const clock = fixedClock('2026-12-10T08:00:00Z');
    const { scheduler } = build({ clock });
    let ranCurrent = 0;
    let ranNever = 0;
    scheduler.register(dailyJob('current', () => (ranCurrent += 1)));
    scheduler.register(dailyJob('never', () => (ranNever += 1)));
    await mongoDb.collection(JOB_LOCKS_COLLECTION).insertOne({
      _id: 'current' as never,
      lockedBy: 'old',
      lockedUntil: new Date('2026-12-10T00:10:00Z'),
      lastStartedAt: new Date('2026-12-10T00:00:05Z'),
    });
    scheduler.start();
    scheduler.onDatabaseReady();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(ranCurrent).toBe(0);
    expect(ranNever).toBe(0);
  });
});

describe('stop', () => {
  it('waits for a running job, releases its lock and signals abort', async () => {
    const { scheduler } = build();
    let aborted = false;
    let finished = false;
    scheduler.register({
      name: 'long',
      schedule: { everyMs: 60_000 },
      run: async ({ signal }) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        aborted = signal.aborted;
        finished = true;
      },
    });
    const run = scheduler.runNow('long');
    await waitFor(() => scheduler.jobs()[0]?.running === true);
    await scheduler.stop();
    expect(aborted).toBe(true);
    expect(finished).toBe(true);
    expect(await run).toBe('ran');
    const doc = await mongoDb.collection(JOB_LOCKS_COLLECTION).findOne({ _id: 'long' as never });
    expect((doc?.['lockedUntil'] as Date).getTime()).toBeLessThanOrEqual(Date.now());
  });
});
