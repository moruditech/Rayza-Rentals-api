import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Env } from '../platform/config/index.js';
import type { DatabaseService } from '../platform/db/index.js';
import type { Clock } from '../platform/clock/index.js';
import type { IdGenerator } from '../platform/ids/index.js';
import { compose, type Composition } from './composition-root.js';
import type { EmailProvider } from '../platform/email/index.js';
import type { ObjectStorage } from '../platform/storage/index.js';
import type { AppModule } from './module.js';
import {
  createShutdownCoordinator,
  HTTP_DRAIN_MS,
  SHUTDOWN_ORDER,
  SHUTDOWN_TOTAL_MS,
  type ShutdownCoordinator,
} from './shutdown.js';
import { CORE_REMINDER_MS, logStartupReport, startCoreReminder } from './startup-report.js';

export interface StartOptions {
  env: Env;
  /** Overrides PORT. Use 0 in tests to get a free port. */
  port?: number;
  logWrite?: (line: string) => void;
  clock?: Clock;
  ids?: IdGenerator;
  modules?: AppModule[];
  email?: EmailProvider;
  storage?: ObjectStorage;
  db?: DatabaseService;
  shutdownTotalMs?: number;
  httpDrainMs?: number;
  coreReminderMs?: number;
}

export interface RunningServer {
  readonly composition: Composition;
  readonly server: Server;
  readonly port: number;
  readonly shutdown: ShutdownCoordinator;
}

/**
 * Startup order (Implementation Plan 6, replacing Detailed Design 4.4 steps 1 to 3):
 * 1. Read configuration and report problems. Never fail.
 * 2. Start listening, so /healthz answers at once.
 * 3. Connect to MongoDB in the background and ensure indexes after it connects.
 * 4. Start the scheduler (jobs run only while the database is ready).
 */
export async function startServer(options: StartOptions): Promise<RunningServer> {
  const composition = compose({
    env: options.env,
    ...(options.logWrite === undefined ? {} : { logWrite: options.logWrite }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.ids === undefined ? {} : { ids: options.ids }),
    ...(options.modules === undefined ? {} : { modules: options.modules }),
    ...(options.email === undefined ? {} : { email: options.email }),
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    ...(options.db === undefined ? {} : { db: options.db }),
  });
  const { config, logger, db } = composition.platform;

  logStartupReport(config, logger);
  const stopReminder = startCoreReminder(
    config,
    logger,
    options.coreReminderMs ?? CORE_REMINDER_MS,
  );

  const server = await new Promise<Server>((resolve, reject) => {
    const listening = composition.app.listen(options.port ?? config.port, () => resolve(listening));
    listening.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  logger.info('Server listening', { port, nodeEnv: config.nodeEnv });

  db.start();
  composition.platform.scheduler.start();

  const shutdown = createShutdownCoordinator({
    logger,
    totalMs: options.shutdownTotalMs ?? SHUTDOWN_TOTAL_MS,
  });
  const drainMs = options.httpDrainMs ?? HTTP_DRAIN_MS;

  shutdown.register({
    name: 'http-drain',
    order: SHUTDOWN_ORDER.httpDrain,
    run: () =>
      new Promise<void>((resolve) => {
        stopReminder();
        const forceTimer = setTimeout(() => server.closeAllConnections(), drainMs);
        forceTimer.unref();
        server.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
        server.closeIdleConnections();
      }),
  });
  for (const module of composition.modules) {
    if (module.onShutdown !== undefined) {
      const stop = module.onShutdown.bind(module);
      shutdown.register({
        name: module.name,
        order: SHUTDOWN_ORDER.flushEvents,
        run: () => stop(),
      });
    }
  }
  shutdown.register({
    name: 'scheduler',
    order: SHUTDOWN_ORDER.releaseLocks,
    run: () => composition.platform.scheduler.stop(),
  });
  shutdown.register({
    name: 'database',
    order: SHUTDOWN_ORDER.closeDatabase,
    run: () => db.close(),
  });

  return { composition, server, port, shutdown };
}
