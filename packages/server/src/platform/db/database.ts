import { MongoClient, type Db } from 'mongodb';
import { AppError } from '../../shared/index.js';
import type { IntegrationStatus } from '../config/types.js';
import type { Logger } from '../logging/logger.js';

/** Atlas Free allows 500 connections; the design caps the pool at 10 (Detailed Design 3.2). */
export const MAX_POOL_SIZE = 10;
/** Proposed: fail fast so requests return 503 instead of hanging. */
export const SERVER_SELECTION_TIMEOUT_MS = 5000;
const PING_TIMEOUT_MS = 3000;

/** Database name used when the connection string names none. Assumption. */
export const DEFAULT_DATABASE_NAME = 'rayza';

export interface DatabaseService {
  /** ready, not_configured (no valid URI) or failing (connecting, or the last ping failed). */
  status(): IntegrationStatus;
  /** Starts connecting in the background. Never throws and never blocks startup. */
  start(): void;
  /** The connected database, or an AppError SERVICE_UNAVAILABLE. */
  get(): Db;
  /** True if the database answers a ping. Updates status(). */
  ping(): Promise<boolean>;
  /** Runs now if already connected, and again after every later (re)connection. */
  onConnected(handler: (db: Db) => Promise<void>): void;
  close(): Promise<void>;
}

/** The part of MongoClient this service uses, so tests can substitute a fake. */
export interface MongoClientLike {
  connect(): Promise<unknown>;
  db(name?: string): Db;
  close(): Promise<void>;
}

export interface DatabaseServiceOptions {
  uri: string | null;
  logger: Logger;
  /** Retry delays in milliseconds: starts at initial, doubles up to max. */
  retry?: { initialMs: number; maxMs: number };
  /** How often to check the connection once it is up. */
  heartbeatMs?: number;
  createClient?: (uri: string) => MongoClientLike;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const defaultCreateClient = (uri: string): MongoClientLike =>
  new MongoClient(uri, {
    maxPoolSize: MAX_POOL_SIZE,
    serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
    appName: 'rayza-rentals',
  });

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

type State = 'not_configured' | 'connecting' | 'ready' | 'failing';

export function createDatabaseService(options: DatabaseServiceOptions): DatabaseService {
  const { uri, logger } = options;
  const retry = options.retry ?? { initialMs: 1000, maxMs: 30_000 };
  const heartbeatMs = options.heartbeatMs ?? 30_000;
  const createClient = options.createClient ?? defaultCreateClient;
  const sleep = options.sleep ?? defaultSleep;

  const handlers: Array<(db: Db) => Promise<void>> = [];
  const abort = new AbortController();
  let state: State = uri === null ? 'not_configured' : 'connecting';
  let client: MongoClientLike | null = null;
  let db: Db | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let started = false;
  let connectLoop: Promise<void> = Promise.resolve();

  const setState = (next: State, extra?: Record<string, unknown>): void => {
    if (state === next) return;
    const previous = state;
    state = next;
    logger.info('Database status changed', { from: previous, to: next, ...extra });
  };

  async function runHandler(handler: (database: Db) => Promise<void>, database: Db): Promise<void> {
    try {
      await handler(database);
    } catch (error) {
      // A failed handler (for example index creation) is reported but never stops the server.
      logger.error('Database connection handler failed', { error });
    }
  }

  async function ping(): Promise<boolean> {
    if (db === null) return false;
    try {
      await Promise.race([
        db.command({ ping: 1 }),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('Database ping timed out')), PING_TIMEOUT_MS).unref();
        }),
      ]);
      setState('ready');
      return true;
    } catch (error) {
      setState('failing', { error });
      return false;
    }
  }

  async function connectWithRetry(connectionUri: string): Promise<void> {
    let delay = retry.initialMs;
    while (!abort.signal.aborted) {
      const candidate = createClient(connectionUri);
      try {
        await candidate.connect();
        const database = candidate.db(databaseNameFrom(connectionUri));
        await database.command({ ping: 1 });
        client = candidate;
        db = database;
        setState('ready');
        for (const handler of handlers) await runHandler(handler, database);
        heartbeat = setInterval(() => void ping(), heartbeatMs);
        heartbeat.unref();
        return;
      } catch (error) {
        logger.warn('Database connection failed. Retrying.', { error, retryInMs: delay });
        await candidate.close().catch(() => undefined);
        setState('connecting');
        await sleep(delay, abort.signal);
        delay = Math.min(delay * 2, retry.maxMs);
      }
    }
  }

  return {
    status: () => {
      if (state === 'ready') return 'ready';
      if (state === 'not_configured') return 'not_configured';
      return 'failing';
    },

    start: () => {
      if (started) return;
      started = true;
      if (uri === null) {
        logger.warn('MONGODB_URI is not set. The database is not configured.');
        return;
      }
      connectLoop = connectWithRetry(uri);
    },

    get: () => {
      if (state !== 'ready' || db === null) {
        throw new AppError('SERVICE_UNAVAILABLE');
      }
      return db;
    },

    ping,

    onConnected: (handler) => {
      handlers.push(handler);
      if (state === 'ready' && db !== null) void runHandler(handler, db);
    },

    close: async () => {
      abort.abort();
      if (heartbeat !== null) clearInterval(heartbeat);
      await connectLoop;
      if (client !== null) await client.close();
      client = null;
      db = null;
      if (uri !== null) state = 'failing';
    },
  };
}

/** The database name in the connection string path, or the default. */
export function databaseNameFrom(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/.exec(uri);
  const name = match?.[1] === undefined ? '' : decodeURIComponent(match[1]);
  return name.length > 0 ? name : DEFAULT_DATABASE_NAME;
}
