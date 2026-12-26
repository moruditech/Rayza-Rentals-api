import { Router } from 'express';
import type { DatabaseService } from '../db/index.js';

/**
 * Implementation Plan 5.5.
 * /healthz: 200 whenever the process runs. It checks no dependency, so a dependency problem never blocks a deploy.
 * /readyz: 200 if the database is reachable, otherwise 503.
 */
export function healthRouter(db: DatabaseService): Router {
  const router = Router();

  router.get('/healthz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store').json({ status: 'ok' });
  });

  router.get('/readyz', async (_req, res) => {
    const ready = await db.ping();
    res
      .setHeader('Cache-Control', 'no-store')
      .status(ready ? 200 : 503)
      .json({ status: ready ? 'ready' : 'unavailable', database: db.status() });
  });

  return router;
}
