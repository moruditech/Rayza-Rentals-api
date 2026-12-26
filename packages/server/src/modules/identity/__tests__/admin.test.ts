import { generate } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newLandlord,
  registerVerified,
  sessionCookie,
  sessionCookieHeader,
  signIn,
  startHarness,
  STRONG_PASSWORD,
  type Harness,
} from '../../../test-support/app-harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const db = () => h.running.composition.platform.db.get();
const identity = () => {
  const api = h.running.composition.apis?.identity;
  if (api === undefined) throw new Error('identity API missing');
  return api;
};
const error = (response: { body: unknown }) => (response.body as { error: { code: string } }).error;
const codeNow = (secret: string) =>
  generate({ secret, epoch: Math.floor(h.clock.now().getTime() / 1000) });

let counter = 0;
async function newAdmin() {
  counter += 1;
  const email = `admin${counter}@example.com`;
  const created = await identity().createAdmin({
    fullName: `Admin Number${counter}`,
    email,
    password: STRONG_PASSWORD,
  });
  return { ...created, email, password: STRONG_PASSWORD };
}

/** Both steps of the sign-in. */
async function adminSignIn(admin: { email: string; password: string; totpSecret: string }) {
  const first = await h.post('/api/admin/auth/login', {
    email: admin.email,
    password: admin.password,
  });
  const pending = sessionCookie(first);
  if (first.status !== 200 || pending === null)
    throw new Error(`Admin password step failed: ${first.status}`);
  const second = await h.post(
    '/api/admin/auth/totp',
    { code: await codeNow(admin.totpSecret) },
    { cookie: pending },
  );
  const cookie = sessionCookie(second);
  if (second.status !== 200 || cookie === null)
    throw new Error(`Admin TOTP step failed: ${second.status}`);
  return { cookie, pending, second };
}

describe('create-admin (no sign-up for administrators)', () => {
  it('creates an active administrator with an encrypted authenticator secret, and returns it once', async () => {
    const admin = await newAdmin();
    expect(admin.totpSecret).toMatch(/^[A-Z2-7]+$/);
    expect(admin.otpauthUri).toContain('otpauth://totp/');
    expect(admin.otpauthUri).toContain('issuer=Rayza');

    const doc = await db()
      .collection('users')
      .findOne({ role: 'admin', createdAt: { $exists: true } }, { sort: { createdAt: -1 } });
    expect(doc).toMatchObject({ role: 'admin', status: 'active' });
    expect(doc?.['mobileIdx']).toBeUndefined();
    const raw = JSON.stringify(doc);
    expect(raw).not.toContain(admin.totpSecret);
    expect(raw).not.toContain(admin.email);
    const audit = await db()
      .collection('auditLogs')
      .findOne({ action: 'admin.created', 'entity.id': admin.userId });
    expect(audit).not.toBeNull();
  });

  it('applies the password rules, and refuses a taken email', async () => {
    await expect(
      identity().createAdmin({
        fullName: 'Weak Admin',
        email: 'weak.admin@example.com',
        password: 'Welcome#2024',
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    const admin = await newAdmin();
    await expect(
      identity().createAdmin({
        fullName: 'Second Admin',
        email: admin.email,
        password: STRONG_PASSWORD,
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

describe('administrator sign-in needs a second factor (NFR-S3)', () => {
  it('after the password alone the session cannot use the admin API', async () => {
    const admin = await newAdmin();
    const first = await h.post('/api/admin/auth/login', {
      email: admin.email,
      password: admin.password,
    });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ mfaRequired: true });
    const pending = sessionCookie(first) ?? '';
    expect(sessionCookieHeader(first)).not.toMatch(/Max-Age|Expires/i);

    for (const path of ['/api/admin/me', '/api/admin/audit-logs']) {
      const response = await h.get(path, { cookie: pending });
      expect(response.status, path).toBe(401);
    }
  });

  it('signs in with the right code, with a new session and a non-persistent 8 hour cookie', async () => {
    const admin = await newAdmin();
    const { cookie, pending, second } = await adminSignIn(admin);
    expect(cookie).not.toBe(pending);
    expect(sessionCookieHeader(second)).not.toMatch(/Max-Age|Expires/i);

    const meResponse = await h.get('/api/admin/me', { cookie });
    expect(meResponse.body).toMatchObject({ role: 'admin', email: admin.email });
    expect((meResponse.body as { fullName: string }).fullName).toContain('Admin Number');
    // The password-step session is gone.
    expect((await h.get('/api/admin/me', { cookie: pending })).status).toBe(401);
    const session = await db()
      .collection('sessions')
      .findOne({ userId: admin.userId, mfaVerified: true });
    expect((session?.['expiresAt'] as Date).getTime()).toBe(
      h.clock.now().getTime() + 8 * 3_600_000,
    );
  });

  it('refuses a wrong code, a badly formed code and a repeated code', async () => {
    const admin = await newAdmin();
    const first = await h.post('/api/admin/auth/login', {
      email: admin.email,
      password: admin.password,
    });
    const pending = sessionCookie(first) ?? '';
    const good = await codeNow(admin.totpSecret);
    const wrong = good === '000000' ? '000001' : '000000';

    expect(
      error(await h.post('/api/admin/auth/totp', { code: wrong }, { cookie: pending })).code,
    ).toBe('INVALID_CODE');
    expect(
      (await h.post('/api/admin/auth/totp', { code: 'abc' }, { cookie: pending })).status,
    ).toBe(400);
    expect((await h.post('/api/admin/auth/totp', { code: good }, { cookie: pending })).status).toBe(
      200,
    );

    // The same code cannot be used again, even in a fresh sign-in.
    const again = await h.post('/api/admin/auth/login', {
      email: admin.email,
      password: admin.password,
    });
    const replay = await h.post(
      '/api/admin/auth/totp',
      { code: good },
      { cookie: sessionCookie(again) ?? '' },
    );
    expect(replay.status).toBe(401);
    expect(error(replay).code).toBe('INVALID_CODE');

    // The next 30-second code works.
    h.clock.advance(30_000);
    const fresh = await h.post('/api/admin/auth/login', {
      email: admin.email,
      password: admin.password,
    });
    const next = await h.post(
      '/api/admin/auth/totp',
      { code: await codeNow(admin.totpSecret) },
      { cookie: sessionCookie(fresh) ?? '' },
    );
    expect(next.status).toBe(200);
  });

  it('ends the password-step session after five wrong codes', async () => {
    const admin = await newAdmin();
    const first = await h.post('/api/admin/auth/login', {
      email: admin.email,
      password: admin.password,
    });
    const pending = sessionCookie(first) ?? '';
    const good = await codeNow(admin.totpSecret);
    const wrong = good === '000000' ? '000001' : '000000';
    for (let i = 0; i < 4; i += 1) {
      const response = await h.post('/api/admin/auth/totp', { code: wrong }, { cookie: pending });
      expect(response.status).toBe(i < 4 ? 401 : 429);
      h.clock.advance(20 * 60_000); // wait out the delay between guesses, as a patient attacker would
    }
    expect(
      (await h.post('/api/admin/auth/totp', { code: wrong }, { cookie: pending })).status,
    ).toBeGreaterThanOrEqual(401);
    // The session is gone: even the right code no longer works without the password step.
    expect((await h.post('/api/admin/auth/totp', { code: good }, { cookie: pending })).status).toBe(
      401,
    );
  });

  it('gives the pending session only five minutes', async () => {
    const admin = await newAdmin();
    const first = await h.post('/api/admin/auth/login', {
      email: admin.email,
      password: admin.password,
    });
    const pending = sessionCookie(first) ?? '';
    h.clock.advance(6 * 60_000);
    const response = await h.post(
      '/api/admin/auth/totp',
      { code: await codeNow(admin.totpSecret) },
      { cookie: pending },
    );
    expect(response.status).toBe(401);
    expect(error(response).code).toBe('UNAUTHENTICATED');
  });

  it('requires the password step first', async () => {
    const admin = await newAdmin();
    expect(
      (await h.post('/api/admin/auth/totp', { code: await codeNow(admin.totpSecret) })).status,
    ).toBe(401);
  });

  it('does not accept a landlord, and answers all failures alike', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const admin = await newAdmin();
    const asLandlord = await h.post('/api/admin/auth/login', {
      email: landlord.email,
      password: landlord.password,
    });
    const wrong = await h.post('/api/admin/auth/login', {
      email: admin.email,
      password: 'Wrong#Pass12',
    });
    const unknown = await h.post('/api/admin/auth/login', {
      email: 'no.admin@example.com',
      password: 'Wrong#Pass12',
    });
    for (const response of [asLandlord, wrong, unknown]) {
      expect(response.status).toBe(401);
      expect(error(response).code).toBe('INVALID_CREDENTIALS');
      expect(sessionCookie(response)).toBeNull();
    }
  });

  it('slows repeated wrong passwords like the landlord sign-in', async () => {
    const admin = await newAdmin();
    const attempt = () =>
      h.post('/api/admin/auth/login', { email: admin.email, password: 'Wrong#Pass12' });
    for (let i = 0; i < 4; i += 1) expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
  });

  it('signs out', async () => {
    const admin = await newAdmin();
    const { cookie } = await adminSignIn(admin);
    expect((await h.post('/api/admin/auth/logout', {}, { cookie })).status).toBe(204);
    expect((await h.get('/api/admin/me', { cookie })).status).toBe(401);
  });
});

describe('admin API and audit log (FR-A4)', () => {
  it('keeps the audit log for administrators only', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const { cookie: landlordCookie } = await signIn(h, landlord);
    expect((await h.get('/api/admin/audit-logs')).status).toBe(401);
    expect((await h.get('/api/admin/audit-logs', { cookie: landlordCookie })).status).toBe(403);
  });

  it('records sign-ins and failures, showing no personal values', async () => {
    const admin = await newAdmin();
    await h.post('/api/admin/auth/login', { email: admin.email, password: 'Wrong#Pass12' });
    const { cookie } = await adminSignIn(admin);

    const response = await h.get('/api/admin/audit-logs?limit=100', { cookie });
    expect(response.status).toBe(200);
    const items = (
      response.body as {
        items: Array<{ action: string; actorRole: string; entity: { id: string | null } }>;
      }
    ).items;
    const actions = items.map((item) => item.action);
    expect(actions).toEqual(
      expect.arrayContaining(['admin.login.failed', 'admin.login.succeeded', 'admin.created']),
    );
    expect(items.find((item) => item.action === 'admin.login.succeeded')).toMatchObject({
      actorRole: 'admin',
      entity: { id: admin.userId },
    });

    const raw = JSON.stringify(response.body);
    expect(raw).not.toContain(admin.email);
    expect(raw).not.toContain('Admin Number');
  });

  it('pages and filters the audit log', async () => {
    const admin = await newAdmin();
    const { cookie } = await adminSignIn(admin);
    const page = await h.get('/api/admin/audit-logs?limit=1', { cookie });
    expect((page.body as { items: unknown[]; nextCursor: string | null }).items).toHaveLength(1);
    expect((page.body as { nextCursor: string | null }).nextCursor).not.toBeNull();
    const filtered = await h.get(
      `/api/admin/audit-logs?action=admin.login.succeeded&actorId=${admin.userId}`,
      { cookie },
    );
    expect((filtered.body as { items: unknown[] }).items).toHaveLength(1);
  });
});

describe('idle administrator sessions', () => {
  const MINUTE = 60_000;
  const me = (cookie: string) => h.get('/api/admin/me', { cookie });

  it('stays signed in while requests keep arriving', async () => {
    const { cookie } = await adminSignIn(await newAdmin());
    for (let step = 0; step < 3; step += 1) {
      h.clock.advance(14 * MINUTE);
      expect((await me(cookie)).status).toBe(200);
    }
  });

  it('ends after 15 minutes without a request', async () => {
    const { cookie } = await adminSignIn(await newAdmin());
    h.clock.advance(15 * MINUTE);
    expect((await me(cookie)).status).toBe(401);
  });
});
