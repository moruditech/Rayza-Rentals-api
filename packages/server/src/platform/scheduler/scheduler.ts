import type { Collection, Db } from 'mongodb';
import type { Clock } from '../clock/index.js';
import type { DatabaseService } from '../db/index.js';
import type { IdGenerator } from '../ids/index.js';
import type { Logger } from '../logging/logger.js';
import { nextDailyRun, parseDaily, previousDailyRun, type Schedule } from './schedule.js';

export const JOB_LOCKS_COLLECTION = 'jobLocks';
/** Proposed: a job holding its lock longer than this without finishing is presumed dead. */
export const DEFAULT_LOCK_MS = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export interface JobContext {
  /** Aborted when the server shuts down. Long jobs should stop promptly. */
  readonly signal: AbortSignal;
  readonly now: Date;
  readonly logger: Logger;
}

export interface JobDefinition {
  /** Unique. Also the _id of the lock document. */
  readonly name: string;
  readonly schedule: Schedule;
  run(context: JobContext): Promise<void>;
  /** How long the lock is held before another instance may take over. */
  readonly lockMs?: number;
  /** For daily jobs: run once after a restart if the last scheduled run was missed. Default true. */
  readonly catchUp?: boolean;
}

export type RunOutcome = 'ran' | 'failed' | 'skipped_locked' | 'skipped_no_database';

export interface JobStatus {
  readonly name: string;
  readonly nextRunAt: Date | null;
  readonly running: boolean;
}

export interface Scheduler {
  register(job: JobDefinition): void;
  /** Starts the timers. A no-op when JOBS_ENABLED is false. */
  start(): void;
  /** Call when the database connects: runs daily jobs that were missed while the server was down. */
  onDatabaseReady(): void;
  /** Runs one job now, under the same lock as a scheduled run. */
  runNow(name: string): Promise<RunOutcome>;
  /** Stops the timers, waits for running jobs and releases their locks. */
  stop(): Promise<void>;
  jobs(): JobStatus[];
  /** Jobs whose latest run failed, if it was after the given time. */
  failedSince(since: Date): Promise<string[]>;
  ensureIndexes(db: Db): Promise<void>;
}

export interface SchedulerOptions {
  db: DatabaseService;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  enabled: boolean;
}

interface LockDoc {
  _id: string;
  lockedBy: string;
  lockedUntil: Date;
  lastStartedAt?: Date;
  lastFinishedAt?: Date;
  lastDurationMs?: number;
  lastStatus?: 'ok' | 'error';
  lastError?: string;
}

interface JobState {
  readonly job: JobDefinition;
  timer: NodeJS.Timeout | null;
  nextRunAt: Date | null;
  running: Promise<RunOutcome> | null;
}

const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

export function createScheduler(options: SchedulerOptions): Scheduler {
  const { db, clock, logger } = options;
  const instanceId = options.ids.randomId();
  const states = new Map<string, JobState>();
  const abort = new AbortController();
  let started = false;
  let stopped = false;

  const locks = (): Collection<LockDoc> => db.get().collection<LockDoc>(JOB_LOCKS_COLLECTION);

  async function acquire(name: string, lockMs: number): Promise<boolean> {
    const now = clock.now();
    try {
      const result = await locks().findOneAndUpdate(
        { _id: name, lockedUntil: { $lte: now } },
        {
          $set: {
            lockedBy: instanceId,
            lockedUntil: new Date(now.getTime() + lockMs),
            lastStartedAt: now,
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
      return result?.lockedBy === instanceId;
    } catch (error) {
      // Another instance holds the lock: the upsert collided with its document.
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async function release(
    name: string,
    outcome: 'ok' | 'error',
    startedAt: Date,
    error?: unknown,
  ): Promise<void> {
    const finished = clock.now();
    await locks().updateOne(
      { _id: name, lockedBy: instanceId },
      {
        $set: {
          lockedUntil: finished,
          lastFinishedAt: finished,
          lastDurationMs: finished.getTime() - startedAt.getTime(),
          lastStatus: outcome,
          ...(error === undefined
            ? {}
            : { lastError: error instanceof Error ? error.name : 'UnknownError' }),
        },
      },
    );
  }

  async function execute(state: JobState): Promise<RunOutcome> {
    const { job } = state;
    if (db.status() !== 'ready') {
      logger.debug('Job skipped: database not ready', { job: job.name });
      return 'skipped_no_database';
    }
    const lockMs = job.lockMs ?? DEFAULT_LOCK_MS;
    let acquired: boolean;
    try {
      acquired = await acquire(job.name, lockMs);
    } catch (error) {
      logger.error('Job lock failed', { job: job.name, error });
      return 'skipped_no_database';
    }
    if (!acquired) {
      logger.debug('Job skipped: another instance holds the lock', { job: job.name });
      return 'skipped_locked';
    }

    const startedAt = clock.now();
    // Keep the lock while a long job runs.
    const extender = setInterval(
      () => {
        void locks()
          .updateOne(
            { _id: job.name, lockedBy: instanceId },
            { $set: { lockedUntil: new Date(clock.now().getTime() + lockMs) } },
          )
          .catch(() => undefined);
      },
      Math.max(1000, Math.floor(lockMs / 3)),
    );
    extender.unref();

    try {
      await job.run({
        signal: abort.signal,
        now: startedAt,
        logger: logger.child({ job: job.name }),
      });
      await release(job.name, 'ok', startedAt).catch((error: unknown) => {
        logger.error('Job lock release failed', { job: job.name, error });
      });
      return 'ran';
    } catch (error) {
      logger.error('Job failed', { job: job.name, error });
      await release(job.name, 'error', startedAt, error).catch(() => undefined);
      return 'failed';
    } finally {
      clearInterval(extender);
    }
  }

  function run(state: JobState): Promise<RunOutcome> {
    // One run of a job at a time within this process.
    state.running ??= execute(state).finally(() => {
      state.running = null;
    });
    return state.running;
  }

  function computeNext(job: JobDefinition): Date {
    const now = clock.now();
    return 'everyMs' in job.schedule
      ? new Date(now.getTime() + job.schedule.everyMs)
      : nextDailyRun(now, job.schedule.dailyAtSast);
  }

  function armAt(state: JobState, at: Date): void {
    if (stopped) return;
    state.nextRunAt = at;
    const delay = Math.max(0, at.getTime() - clock.now().getTime());
    state.timer = setTimeout(
      () => {
        state.timer = null;
        if (at.getTime() > clock.now().getTime()) {
          armAt(state, at); // setTimeout caps very long waits: wait again for the rest
          return;
        }
        void run(state).finally(() => armAt(state, computeNext(state.job)));
      },
      Math.min(delay, MAX_TIMEOUT_MS),
    );
    state.timer.unref();
  }

  const arm = (state: JobState): void => armAt(state, computeNext(state.job));

  return {
    register: (job) => {
      if (states.has(job.name)) throw new Error(`Job already registered: ${job.name}`);
      if ('everyMs' in job.schedule) {
        if (!Number.isInteger(job.schedule.everyMs) || job.schedule.everyMs < 1) {
          throw new RangeError(`Invalid interval for job ${job.name}`);
        }
      } else if (parseDaily(job.schedule.dailyAtSast) === null) {
        throw new RangeError(`Invalid daily time for job ${job.name}: ${job.schedule.dailyAtSast}`);
      }
      states.set(job.name, { job, timer: null, nextRunAt: null, running: null });
    },

    start: () => {
      if (started || stopped) return;
      started = true;
      if (!options.enabled) {
        logger.info('Scheduled jobs are disabled (JOBS_ENABLED=false)');
        return;
      }
      for (const state of states.values()) arm(state);
      logger.info('Scheduler started', { jobs: states.size });
    },

    onDatabaseReady: () => {
      if (!started || stopped || !options.enabled) return;
      for (const state of states.values()) {
        const { job } = state;
        const { schedule } = job;
        if ('everyMs' in schedule || job.catchUp === false) continue;
        void (async () => {
          try {
            const last = await locks().findOne({ _id: job.name });
            if (last?.lastStartedAt === undefined) return; // never ran: wait for the first schedule
            const due = previousDailyRun(clock.now(), schedule.dailyAtSast);
            if (last.lastStartedAt < due) {
              logger.info('Running a missed daily job', { job: job.name });
              await run(state);
            }
          } catch (error) {
            logger.error('Catch-up check failed', { job: job.name, error });
          }
        })();
      }
    },

    runNow: async (name) => {
      const state = states.get(name);
      if (state === undefined) throw new Error(`Unknown job: ${name}`);
      return run(state);
    },

    stop: async () => {
      stopped = true;
      abort.abort();
      const running: Array<Promise<RunOutcome>> = [];
      for (const state of states.values()) {
        if (state.timer !== null) clearTimeout(state.timer);
        state.timer = null;
        if (state.running !== null) running.push(state.running);
      }
      await Promise.allSettled(running);
    },

    jobs: () =>
      [...states.values()].map((state) => ({
        name: state.job.name,
        nextRunAt: state.nextRunAt,
        running: state.running !== null,
      })),

    failedSince: async (since) =>
      (
        await locks()
          .find({ lastStatus: 'error', lastStartedAt: { $gte: since } })
          .toArray()
      ).map((lock) => lock._id),

    ensureIndexes: async () => {
      // _id is the only key. Nothing else to index.
    },
  };
}
