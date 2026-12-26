import type { RequestHandler } from 'express';
import type { IdGenerator } from '../ids/index.js';
import type { Clock } from '../clock/index.js';
import type { Logger } from '../logging/logger.js';
import { safePath } from '../logging/redact.js';

/** Assigns a request ID and logs one line per finished request. Paths never include tokens. */
export function requestContext(deps: {
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}): RequestHandler {
  return (req, res, next) => {
    req.id = deps.ids.randomId();
    res.setHeader('X-Request-Id', req.id);
    const startedAt = deps.clock.now().getTime();

    res.on('finish', () => {
      const route = req.route as { path?: unknown } | undefined;
      const path =
        typeof route?.path === 'string' ? `${req.baseUrl}${route.path}` : safePath(req.originalUrl);
      const isHealth = path === '/healthz' || path === '/readyz';
      const fields = {
        requestId: req.id,
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: deps.clock.now().getTime() - startedAt,
      };
      if (isHealth) deps.logger.debug('Request', fields);
      else deps.logger.info('Request', fields);
    });
    next();
  };
}
