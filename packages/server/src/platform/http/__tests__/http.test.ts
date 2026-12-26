import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppError, z } from '../../../shared/index.js';
import { compose } from '../../../app/composition-root.js';
import type { AppModule } from '../../../app/module.js';
import { captureLogs } from '../../../test-support/log-capture.js';
import { fakeDatabase } from '../../../test-support/fake-db.js';
import { databaseGate, requireFeature } from '../index.js';

interface TestBody {
  error: { code: string; message: string; fields?: Record<string, string[]>; requestId?: string };
  ip: string;
  leaked?: boolean;
}
const body = (response: { body: unknown }): TestBody => response.body as TestBody;

/** A module with routes that exercise the error handler. */
const probeModule: AppModule = {
  name: 'probe',
  collections: [],
  registerIndexes: () => Promise.resolve(),
  registerRoutes: (routers) => {
    routers.public.get('/probe/ok', (_req, res) => {
      res.json({ ok: true });
    });
    routers.public.get('/probe/app-error', () => {
      throw new AppError('CONFLICT');
    });
    routers.public.get('/probe/async-error', async () => {
      await Promise.resolve();
      throw new AppError('FORBIDDEN', { message: 'Not yours.' });
    });
    routers.public.post('/probe/validate', (req) => {
      z.object({ email: z.email('Enter a valid email address.') }).parse(req.body);
    });
    routers.public.get('/probe/boom', () => {
      throw new Error('database password is S3cretPassw0rd for a@example.com');
    });
    routers.public.get(
      '/probe/feature',
      requireFeature(() => false),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
    routers.public.get('/probe/ip', (req, res) => {
      res.json({ ip: req.clientIp });
    });
    routers.public.get('/probe/token/:token', (_req, res) => {
      res.json({ ok: true });
    });
    routers.landlord.get('/secret', (_req, res) => {
      res.json({ leaked: true });
    });
    routers.admin.get('/secret', (_req, res) => {
      res.json({ leaked: true });
    });
  },
};

function build(
  env: Record<string, string> = {},
  status: 'ready' | 'not_configured' | 'failing' = 'ready',
) {
  const logs = captureLogs();
  const db = fakeDatabase(status);
  const { app } = compose({ env, logWrite: logs.write, db, modules: [probeModule] });
  return { app, db, logs };
}

describe('health endpoints (Implementation Plan 5.5)', () => {
  it('/healthz returns 200 even when the database is down and nothing is configured', async () => {
    const { app } = build({}, 'not_configured');
    const response = await request(app).get('/healthz');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('/readyz returns 200 when the database is reachable and 503 otherwise', async () => {
    const ready = await request(build().app).get('/readyz');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({ status: 'ready', database: 'ready' });

    const down = await request(build({}, 'failing').app).get('/readyz');
    expect(down.status).toBe(503);
    expect(down.body).toEqual({ status: 'unavailable', database: 'failing' });
  });
});

describe('database gate (D-31)', () => {
  it('returns 503 SERVICE_UNAVAILABLE as JSON for API requests when the database is not ready', async () => {
    const response = await request(build({}, 'not_configured').app).get('/api/probe/ok');
    expect(response.status).toBe(503);
    expect(body(response).error.code).toBe('SERVICE_UNAVAILABLE');
    expect(body(response).error.requestId).toEqual(expect.any(String));
  });

  it('shows a short HTML error page to browsers on pages that need the database', async () => {
    const app = express();
    app.use('/rooms', databaseGate(fakeDatabase('failing')));
    app.get('/rooms/:slug', (_req, res) => {
      res.send('room');
    });
    const response = await request(app).get('/rooms/anything').set('Accept', 'text/html');
    expect(response.status).toBe(503);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.headers['retry-after']).toBe('30');
    expect(response.text).toContain('Please try again in a few minutes');
    expect(response.text).toContain('noindex');
  });

  it('answers API requests with JSON even when the browser asks for HTML', async () => {
    const response = await request(build({}, 'failing').app)
      .get('/api/probe/ok')
      .set('Accept', 'text/html');
    expect(response.status).toBe(503);
    expect(body(response).error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('lets requests through when the database is ready', async () => {
    const response = await request(build().app).get('/api/probe/ok');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
  });
});

describe('error handler', () => {
  it('maps AppError to its catalogue entry, for sync and async handlers', async () => {
    const { app } = build();
    const conflict = await request(app).get('/api/probe/app-error');
    expect(conflict.status).toBe(409);
    expect(body(conflict).error.code).toBe('CONFLICT');

    const forbidden = await request(app).get('/api/probe/async-error');
    expect(forbidden.status).toBe(403);
    expect(body(forbidden).error).toMatchObject({ code: 'FORBIDDEN', message: 'Not yours.' });
  });

  it('maps validation failures to VALIDATION_FAILED with field messages', async () => {
    const response = await request(build().app).post('/api/probe/validate').send({ email: 'nope' });
    expect(response.status).toBe(400);
    expect(body(response).error.code).toBe('VALIDATION_FAILED');
    expect(body(response).error.fields).toEqual({ email: ['Enter a valid email address.'] });
  });

  it('maps malformed JSON to VALIDATION_FAILED and oversized bodies to PAYLOAD_TOO_LARGE', async () => {
    const { app } = build();
    const malformed = await request(app)
      .post('/api/probe/validate')
      .set('Content-Type', 'application/json')
      .send('{"email": ');
    expect(malformed.status).toBe(400);
    expect(body(malformed).error.code).toBe('VALIDATION_FAILED');

    const large = await request(app)
      .post('/api/probe/validate')
      .send({ email: 'a@example.com', padding: 'x'.repeat(200_000) });
    expect(large.status).toBe(413);
    expect(body(large).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('hides unexpected errors from the caller and logs them without secrets', async () => {
    const { app, logs } = build({
      MONGODB_URI: 'mongodb://app:S3cretPassw0rd@localhost/rayza',
    });
    const response = await request(app).get('/api/probe/boom');
    expect(response.status).toBe(500);
    expect(body(response).error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(response.body)).not.toContain('S3cretPassw0rd');
    expect(JSON.stringify(response.body)).not.toContain('a@example.com');

    const errorLine = logs.lines().find((line) => line['msg'] === 'Unhandled error');
    expect(errorLine).toBeDefined();
    expect(logs.text()).not.toContain('S3cretPassw0rd');
    expect(logs.text()).not.toContain('a@example.com');
  });

  it('returns NOT_FOUND JSON for unknown API paths', async () => {
    const response = await request(build().app).get('/api/does-not-exist');
    expect(response.status).toBe(404);
    expect(body(response).error.code).toBe('NOT_FOUND');
  });

  it('returns FEATURE_UNAVAILABLE for a feature that is not configured', async () => {
    const response = await request(build().app).get('/api/probe/feature');
    expect(response.status).toBe(503);
    expect(body(response).error.code).toBe('FEATURE_UNAVAILABLE');
  });
});

describe('guards fail closed', () => {
  it('denies landlord and admin routes until authentication is installed', async () => {
    const { app } = build();
    for (const path of ['/api/me/secret', '/api/admin/secret']) {
      const response = await request(app).get(path);
      expect(response.status).toBe(401);
      expect(body(response).error.code).toBe('UNAUTHENTICATED');
      expect(body(response).leaked).toBeUndefined();
    }
  });
});

describe('headers and request context', () => {
  it('sets security headers, hides the framework and disables caching for the API', async () => {
    const response = await request(build().app).get('/api/probe/ok');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['strict-transport-security']).toBeDefined();
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('allows images from the assets domain in the CSP', async () => {
    const response = await request(build({ ASSETS_URL: 'https://assets.rayza.example' }).app).get(
      '/api/probe/ok',
    );
    expect(response.headers['content-security-policy']).toContain('https://assets.rayza.example');
  });

  it('gives every response a fresh request ID and ignores one sent by the client', async () => {
    const { app } = build();
    const first = await request(app).get('/api/probe/ok').set('X-Request-Id', 'client-chosen');
    const second = await request(app).get('/api/probe/ok');
    expect(first.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first.headers['x-request-id']).not.toBe('client-chosen');
    expect(first.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
  });

  it('logs requests without query strings or tokens in the path', async () => {
    const { app, logs } = build();
    await request(app).get('/api/probe/token/Abcdefghijklmnopqrstuv_-12345?secret=1');
    const line = logs.lines().find((entry) => entry['msg'] === 'Request');
    expect(line).toMatchObject({ method: 'GET', status: 200, path: '/api/probe/token/:token' });
    expect(logs.text()).not.toContain('Abcdefghijklmnopqrstuv_-12345');
    expect(logs.text()).not.toContain('secret=1');
  });
});

describe('client IP (Implementation Plan 5.3)', () => {
  const secret = 'origin-secret-value-123';

  it('uses the socket address when no origin secret is configured, even if a header is sent', async () => {
    const response = await request(build().app)
      .get('/api/probe/ip')
      .set('CF-Connecting-IP', '203.0.113.9');
    expect(body(response).ip).not.toBe('203.0.113.9');
  });

  it('trusts CF-Connecting-IP only with the matching X-Origin-Auth header', async () => {
    const { app } = build({ CF_ORIGIN_SECRET: secret });

    const trusted = await request(app)
      .get('/api/probe/ip')
      .set('X-Origin-Auth', secret)
      .set('CF-Connecting-IP', '203.0.113.9');
    expect(body(trusted).ip).toBe('203.0.113.9');

    const wrongSecret = await request(app)
      .get('/api/probe/ip')
      .set('X-Origin-Auth', 'wrong-secret-value-123')
      .set('CF-Connecting-IP', '203.0.113.9');
    expect(body(wrongSecret).ip).not.toBe('203.0.113.9');

    const noSecret = await request(app).get('/api/probe/ip').set('CF-Connecting-IP', '203.0.113.9');
    expect(body(noSecret).ip).not.toBe('203.0.113.9');
  });

  it('ignores a CF-Connecting-IP that is not an IP address', async () => {
    const response = await request(build({ CF_ORIGIN_SECRET: secret }).app)
      .get('/api/probe/ip')
      .set('X-Origin-Auth', secret)
      .set('CF-Connecting-IP', 'not-an-ip');
    expect(body(response).ip).not.toBe('not-an-ip');
  });
});
