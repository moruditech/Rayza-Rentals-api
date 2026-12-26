import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { compose } from '../../../app/composition-root.js';
import type { AppModule } from '../../../app/module.js';
import { fakeDatabase } from '../../../test-support/fake-db.js';
import { captureLogs } from '../../../test-support/log-capture.js';

const FRONT_END = 'https://app.rayza.example';

const probe: AppModule = {
  name: 'probe',
  collections: [],
  registerIndexes: () => Promise.resolve(),
  registerRoutes: (routers) => {
    routers.public.get('/probe/ok', (_req, res) => {
      res.json({ ok: true });
    });
  },
};

function build(env: Record<string, string>, database: 'ready' | 'failing' = 'ready') {
  return compose({
    env,
    logWrite: captureLogs().write,
    db: fakeDatabase(database),
    modules: [probe],
  }).app;
}

describe('CORS for the separately hosted front end', () => {
  it('lets the front end read the response and send its cookie', async () => {
    const response = await request(
      build({ PUBLIC_SITE_URL: FRONT_END, LANDLORD_APP_URL: FRONT_END, ADMIN_APP_URL: FRONT_END }),
    )
      .get('/api/probe/ok')
      .set('Origin', FRONT_END);
    expect(response.headers['access-control-allow-origin']).toBe(FRONT_END);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-expose-headers']).toContain('Retry-After');
    expect(response.headers['vary']).toContain('Origin');
  });

  it('answers a preflight with the allowed methods and headers', async () => {
    const response = await request(
      build({ PUBLIC_SITE_URL: FRONT_END, LANDLORD_APP_URL: FRONT_END, ADMIN_APP_URL: FRONT_END }),
    )
      .options('/api/auth/login')
      .set('Origin', FRONT_END)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(FRONT_END);
    expect(response.headers['access-control-allow-methods']).toBe('GET, POST, PATCH, DELETE');
    expect(response.headers['access-control-allow-headers']).toBe('Content-Type, X-Rayza-Request');
  });

  it('answers a preflight even when the database is down', async () => {
    const response = await request(
      build(
        { PUBLIC_SITE_URL: FRONT_END, LANDLORD_APP_URL: FRONT_END, ADMIN_APP_URL: FRONT_END },
        'failing',
      ),
    )
      .options('/api/auth/login')
      .set('Origin', FRONT_END)
      .set('Access-Control-Request-Method', 'POST');
    expect(response.status).toBe(204);
  });

  it('gives no CORS headers to any other origin, and never uses a wildcard', async () => {
    const app = build({
      PUBLIC_SITE_URL: FRONT_END,
      LANDLORD_APP_URL: FRONT_END,
      ADMIN_APP_URL: FRONT_END,
    });
    for (const origin of ['https://evil.example', 'http://app.rayza.example', 'null']) {
      const get = await request(app).get('/api/probe/ok').set('Origin', origin);
      expect(get.headers['access-control-allow-origin']).toBeUndefined();
      expect(get.headers['access-control-allow-credentials']).toBeUndefined();
      const preflight = await request(app)
        .options('/api/auth/login')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST');
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      expect(preflight.headers['access-control-allow-methods']).toBeUndefined();
    }
  });

  it('allows no origin at all when APP_URL is not set', async () => {
    const response = await request(build({})).get('/api/probe/ok').set('Origin', FRONT_END);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('adds nothing for a request without an Origin header', async () => {
    const response = await request(
      build({ PUBLIC_SITE_URL: FRONT_END, LANDLORD_APP_URL: FRONT_END, ADMIN_APP_URL: FRONT_END }),
    ).get('/api/probe/ok');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.status).toBe(200);
  });
});
