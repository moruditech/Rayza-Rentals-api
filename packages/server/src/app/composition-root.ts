import { Router, type Express, type RequestHandler } from 'express';
import type { Db } from 'mongodb';
import { runBackup } from '../platform/backup/index.js';
import { loadConfig, type Env } from '../platform/config/index.js';
import { sastDay, systemClock, type Clock } from '../platform/clock/index.js';
import { createCrypto } from '../platform/crypto/index.js';
import { createDatabaseService, type DatabaseService } from '../platform/db/index.js';
import { createEmailProvider } from '../platform/email/index.js';
import { createEventBus } from '../platform/events/index.js';
import { createHttpApp, type ApiRouters } from '../platform/http/index.js';
import { systemIds, type IdGenerator } from '../platform/ids/index.js';
import { createLogger, createRedactor } from '../platform/logging/index.js';
import {
  createDatabaseRateLimiter,
  createMemoryRateLimiter,
  ensureRateLimitIndexes,
} from '../platform/rate-limit/index.js';
import { createScheduler } from '../platform/scheduler/index.js';
import { createSiteCacheRefresher } from '../platform/site-cache/index.js';
import { createObjectStorage } from '../platform/storage/index.js';
import { findCollectionConflicts, findDuplicateModuleNames } from './collections.js';
import type { EmailProvider } from '../platform/email/index.js';
import type { ObjectStorage } from '../platform/storage/index.js';
import type { AppModule } from './module.js';
import type { Platform } from './platform.js';
import { createModules, type ModuleSet } from './modules.js';

export type { Platform } from './platform.js';

export interface CompositionOptions {
  env: Env;
  /** Test hooks. */
  logWrite?: (line: string) => void;
  clock?: Clock;
  ids?: IdGenerator;
  /** Test hook: use these modules instead of the real ones. */
  modules?: AppModule[];
  /** Test hook: use this object storage instead of Cloudflare R2. */
  storage?: ObjectStorage;
  /** Test hook: send email through this provider instead of the configured one. */
  email?: EmailProvider;
  /** Test hook: authentication guards for /api/me and /api/admin. */
  guards?: { landlord: RequestHandler; admin: RequestHandler };
  db?: DatabaseService;
}

export interface Composition {
  platform: Platform;
  modules: readonly AppModule[];
  /** Public APIs of modules that scripts need (undefined when modules are supplied by a test). */
  apis: ModuleSet['apis'];
  app: Express;
}

/**
 * Builds the platform, registers the modules and returns the Express app.
 * Nothing here throws because of a missing or invalid setting (D-23).
 */
export function compose(options: CompositionOptions): Composition {
  const config = loadConfig(options.env);
  const redactor = createRedactor(config.secretValues);
  const logger = createLogger({
    level: config.logLevel,
    redactor,
    ...(options.logWrite === undefined ? {} : { write: options.logWrite }),
  });
  const clock = options.clock ?? systemClock;
  const ids = options.ids ?? systemIds;
  const db = options.db ?? createDatabaseService({ uri: config.mongodbUri, logger });
  const crypto = createCrypto({ config, clock, getDb: () => db.get() });
  const scheduler = createScheduler({ db, clock, ids, logger, enabled: config.jobsEnabled });
  const events = createEventBus(logger);
  const storage = options.storage ?? createObjectStorage({ config, logger });
  const email = options.email ?? createEmailProvider({ config, logger });
  const platform: Platform = {
    config,
    logger,
    clock,
    ids,
    db,
    crypto,
    scheduler,
    events,
    storage,
    email,
    limiters: {
      memory: (limiterOptions) => createMemoryRateLimiter({ ...limiterOptions, clock }),
      database: (name, limiterOptions) =>
        createDatabaseRateLimiter({ ...limiterOptions, name, clock, getDb: () => db.get() }),
    },
  };

  const moduleSet =
    options.modules === undefined
      ? createModules(platform)
      : { modules: options.modules, guards: options.guards, apis: undefined };
  const modules = moduleSet.modules;

  // Collection ownership (Architecture 3.3, Section 11): report, never stop (D-23).
  for (const name of findDuplicateModuleNames(modules)) {
    logger.error('Two modules share a name', { module: name });
  }
  for (const conflict of findCollectionConflicts(modules)) {
    logger.error('Two modules claim the same collection', {
      collection: conflict.collection,
      owners: conflict.owners,
    });
  }

  // Platform job (Architecture 3.3, Section 9): the daily visitor-IP pseudonym key, 00:00 SAST.
  scheduler.register({
    name: 'platform.daily-ip-key',
    schedule: { dailyAtSast: '00:00' },
    run: async () => {
      if (!crypto.keyProvider.available) return; // no KEK configured (D-23)
      await crypto.dataKeys.getDailyIpKey(sastDay(clock.now()));
    },
  });

  // The database backup, 01:00 SAST. Off until both backup settings are given.
  const { backup } = config;
  if (backup !== null) {
    scheduler.register({
      name: 'platform.backup',
      schedule: { dailyAtSast: '01:00' },
      run: async ({ now, logger: jobLogger }) => {
        const result = await runBackup({
          db: db.get(),
          storage,
          email,
          passphrase: backup.passphrase,
          recipient: backup.email,
          now,
        });
        const summary = { bytes: result.bytes, stored: result.stored, emailed: result.emailed };
        // A failed job shows in the logs and on the system status page.
        if (!result.stored || !result.emailed) {
          jobLogger.error('Backup incomplete', summary);
          throw new Error('Backup incomplete');
        }
        jobLogger.info('Backup made', summary);
      },
    });
  }

  // Indexes are ensured after every (re)connection, in the background.
  db.onConnected(async (database: Db) => {
    try {
      await crypto.dataKeys.ensureIndexes(database);
      await ensureRateLimitIndexes(database);
    } catch (error) {
      logger.error('Platform index registration failed', { error });
    }
    scheduler.onDatabaseReady();
    for (const module of modules) {
      try {
        await module.registerIndexes(database);
      } catch (error) {
        logger.error('Index registration failed', { module: module.name, error });
      }
    }
  });

  const routers: ApiRouters = {
    public: Router(),
    landlord: Router(),
    admin: Router(),
    adminAuth: Router(),
    pages: Router(),
  };

  // Tenant pages are cached by their web server. Drop that cache when something public may have
  // changed: any successful change by a landlord or administrator, and any status change (which
  // also covers jobs and one-tap email links).
  const site = createSiteCacheRefresher({
    siteUrl: config.publicSiteUrl,
    secret: config.revalidateSecret,
    logger,
  });
  const refreshAfterChange: RequestHandler = (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      res.on('finish', () => {
        if (res.statusCode < 400) site.refresh();
      });
    }
    next();
  };
  routers.landlord.use(refreshAfterChange);
  routers.admin.use(refreshAfterChange);
  for (const module of modules) {
    module.registerRoutes(routers);
    module.registerJobs?.(scheduler);
    module.registerSubscriptions?.(events);
  }
  // After the modules, so their own reactions have finished first.
  if (options.modules === undefined) {
    events.subscribe('ListingStatusChanged', 'app.refreshSite', () => {
      site.refresh();
    });
  }

  const app = createHttpApp({
    config,
    logger,
    db,
    clock,
    ids,
    routers,
    guards: moduleSet.guards,
  });
  return { platform, modules, apis: moduleSet.apis, app };
}
