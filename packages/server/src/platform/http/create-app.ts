import express, { type Express, type RequestHandler, type Router } from 'express';
import helmet from 'helmet';
import type { AppConfig } from '../config/types.js';
import type { Clock } from '../clock/index.js';
import type { DatabaseService } from '../db/index.js';
import type { IdGenerator } from '../ids/index.js';
import type { Logger } from '../logging/logger.js';
import { clientIpMiddleware } from './client-ip.js';
import { cors } from './cors.js';
import { csrfGuard } from './csrf.js';
import { errorHandler, notFoundHandler } from './error-handler.js';
import { databaseGate, denyAll } from './gates.js';
import { healthRouter } from './health.js';
import { requestContext } from './request-context.js';
import './types.js';

/** JSON bodies are small. Photos and documents use multipart on their own routes. */
export const JSON_BODY_LIMIT = '100kb';

export interface ApiRouters {
  public: Router;
  landlord: Router;
  admin: Router;
  /** Admin sign-in routes at /api/admin/auth. They sit in front of the admin guard. */
  adminAuth: Router;
  /** Server-rendered pages outside /api, such as /rooms/:slug. Mounted before the single-page fallback. */
  pages?: Router;
}

export interface HttpAppDeps {
  config: AppConfig;
  logger: Logger;
  db: DatabaseService;
  clock: Clock;
  ids: IdGenerator;
  routers: ApiRouters;
  /**
   * Authentication guards for /api/me and /api/admin (requireLandlord, requireAdmin).
   * They default to denying every request, so a route can never be exposed by accident.
   */
  guards?: { landlord: RequestHandler; admin: RequestHandler } | undefined;
}

export function createHttpApp(deps: HttpAppDeps): Express {
  const { config, logger, db } = deps;
  const guards = deps.guards ?? { landlord: denyAll, admin: denyAll };

  const app = express();
  app.disable('x-powered-by');

  app.use(requestContext({ ids: deps.ids, clock: deps.clock, logger }));
  app.use(clientIpMiddleware(config.originSecret, config.tenantServerSecret));

  // The three front ends are hosted separately, each on its own origin.
  const known = (...urls: Array<string | null>) =>
    urls.filter((url): url is string => url !== null);
  app.use(cors(known(config.landlordAppUrl, config.adminAppUrl), known(config.publicSiteUrl)));

  // Security headers. Phase 10 reviews them again. Images may come from the assets domain.
  const imageSources = [
    "'self'",
    'data:',
    ...(config.assetsUrl === null ? [] : [config.assetsUrl]),
  ];
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: { 'img-src': imageSources },
      },
    }),
  );

  // Health endpoints answer before any gate, so they work with no configuration.
  app.use(healthRouter(db));

  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  // API responses can hold personal data and are never cached unless a route says otherwise.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use('/api', databaseGate(db));

  app.use(['/api/auth', '/api/me'], csrfGuard(config.landlordAppUrl));
  app.use('/api/admin', csrfGuard(config.adminAppUrl));

  app.use('/api/admin/auth', deps.routers.adminAuth);
  app.use('/api/admin', guards.admin, deps.routers.admin);
  app.use('/api/me', guards.landlord, deps.routers.landlord);
  app.use('/api', deps.routers.public);

  if (deps.routers.pages !== undefined) app.use(deps.routers.pages);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
