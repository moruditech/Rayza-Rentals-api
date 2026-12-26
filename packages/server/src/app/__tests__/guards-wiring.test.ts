import type { RequestHandler, Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { fakeDatabase } from '../../test-support/fake-db.js';
import { compose } from '../composition-root.js';
import type { AppModule } from '../module.js';

const probe: AppModule = {
  name: 'probe',
  collections: [],
  registerIndexes: () => Promise.resolve(),
  registerRoutes: (routers: { landlord: Router; admin: Router; adminAuth: Router }) => {
    routers.landlord.get('/secret', (_req, res) => {
      res.json({ area: 'landlord' });
    });
    routers.admin.get('/secret', (_req, res) => {
      res.json({ area: 'admin' });
    });
    routers.adminAuth.get('/open', (_req, res) => {
      res.json({ area: 'admin-auth' });
    });
  },
};

const allow: RequestHandler = (_req, _res, next) => {
  next();
};

describe('authentication guards are wired into the app', () => {
  it('uses the guards given by the module set, and denies everything when there are none', async () => {
    const denied = compose({
      env: {},
      logWrite: () => undefined,
      db: fakeDatabase('ready'),
      modules: [probe],
    }).app;
    expect((await request(denied).get('/api/me/secret')).status).toBe(401);
    expect((await request(denied).get('/api/admin/secret')).status).toBe(401);

    const allowed = compose({
      env: {},
      logWrite: () => undefined,
      db: fakeDatabase('ready'),
      modules: [probe],
      guards: { landlord: allow, admin: allow },
    }).app;
    expect((await request(allowed).get('/api/me/secret')).body).toEqual({ area: 'landlord' });
    expect((await request(allowed).get('/api/admin/secret')).body).toEqual({ area: 'admin' });
  });

  it('keeps the admin sign-in routes in front of the admin guard', async () => {
    const app = compose({
      env: {},
      logWrite: () => undefined,
      db: fakeDatabase('ready'),
      modules: [probe],
    }).app;
    const response = await request(app).get('/api/admin/auth/open');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ area: 'admin-auth' });
  });
});
