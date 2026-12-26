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
  type TestLandlord,
} from '../../../test-support/app-harness.js';

let h: Harness;
let landlord: TestLandlord;
beforeAll(async () => {
  h = await startHarness();
  landlord = await registerVerified(
    h,
    newLandlord({ fullName: 'Lerato Nkosi', mobile: '082 600 7001' }),
  );
});
afterAll(async () => {
  await h.stop();
});

const error = (response: { body: unknown }) =>
  (response.body as { error: { code: string; message: string } }).error;
const sessions = () => h.running.composition.platform.db.get().collection('sessions');

describe('sign in (FR-L1, SDD 4.5)', () => {
  it('accepts the email address in any case, or the mobile number in any common form', async () => {
    for (const identifier of [
      landlord.email,
      landlord.email.toUpperCase(),
      '0826007001',
      '082 600 7001',
      '+27826007001',
      '27826007001',
    ]) {
      const response = await h.post('/api/auth/login', { identifier, password: landlord.password });
      expect(response.status, identifier).toBe(200);
    }
  });

  it('returns the signed-in person\u2019s details', async () => {
    const { response } = await signIn(h, landlord);
    expect(response.body).toMatchObject({
      role: 'landlord',
      fullName: 'Lerato Nkosi',
      email: landlord.email,
      mobile: '+27826007001',
      whatsappNumber: null,
    });
  });

  it('sets an httpOnly, SameSite=Strict cookie that ends with the browser unless "keep me signed in" is ticked', async () => {
    const { response } = await signIn(h, landlord);
    const header = sessionCookieHeader(response);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Strict/i);
    expect(header).toMatch(/Path=\//i);
    expect(header).not.toMatch(/Max-Age|Expires/i);
    expect(header).not.toMatch(/Secure/i); // this test server uses http://localhost

    const persistent = sessionCookieHeader((await signIn(h, landlord, true)).response);
    const maxAge = Number(/Max-Age=(\d+)/i.exec(persistent)?.[1]);
    expect(maxAge).toBe(30 * 24 * 3600);
  });

  it('marks the cookie Secure when the site is served over HTTPS', async () => {
    const secure = await startHarness({
      env: {
        PUBLIC_SITE_URL: 'https://rayza.example',
        LANDLORD_APP_URL: 'https://rayza.example',
        ADMIN_APP_URL: 'https://rayza.example',
      },
    });
    try {
      const user = await registerVerified(secure);
      const response = await secure.post('/api/auth/login', {
        identifier: user.email,
        password: user.password,
      });
      expect(sessionCookieHeader(response)).toMatch(/Secure/i);
    } finally {
      await secure.stop();
    }
  });

  it('keeps only a hash of the session token, and expires it on the server', async () => {
    const { cookie } = await signIn(h, landlord);
    const token = cookie.replace('rayza_sid=', '');
    const stored = await sessions().findOne(
      { userId: { $exists: true } },
      { sort: { createdAt: -1 } },
    );
    expect(String(stored?.['_id'])).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(token);
    expect((stored?.['expiresAt'] as Date).getTime()).toBe(
      h.clock.now().getTime() + 12 * 3_600_000,
    );
  });

  it('gives a new session token each time', async () => {
    const a = (await signIn(h, landlord)).cookie;
    const b = (await signIn(h, landlord)).cookie;
    expect(a).not.toBe(b);
  });
});

describe('uniform failures', () => {
  it('answers a wrong password and an unknown account in the same way', async () => {
    const wrong = await h.post('/api/auth/login', {
      identifier: landlord.email,
      password: 'Wrong#Pass12',
    });
    const unknown = await h.post('/api/auth/login', {
      identifier: 'nobody@example.com',
      password: 'Wrong#Pass12',
    });
    const badFormat = await h.post('/api/auth/login', {
      identifier: 'not an identifier',
      password: 'Wrong#Pass12',
    });
    for (const response of [wrong, unknown, badFormat]) {
      expect(response.status).toBe(401);
      expect(error(response).code).toBe('INVALID_CREDENTIALS');
    }
    expect(error(wrong).message).toBe(error(unknown).message);
    expect(sessionCookie(wrong)).toBeNull();
  });

  it('does not accept an administrator on the landlord sign-in', async () => {
    const identity = h.running.composition.apis?.identity;
    const created = await identity?.createAdmin({
      fullName: 'Admin One',
      email: 'admin.uniform@example.com',
      password: STRONG_PASSWORD,
    });
    expect(created?.userId).toBeDefined();
    const response = await h.post('/api/auth/login', {
      identifier: 'admin.uniform@example.com',
      password: STRONG_PASSWORD,
    });
    expect(response.status).toBe(401);
    expect(error(response).code).toBe('INVALID_CREDENTIALS');
  });
});

describe('increasing delays, never a lockout (SDD 4.5)', () => {
  it('slows an account after repeated failures, then lets the right password in once the delay passes', async () => {
    const victim = await registerVerified(h, newLandlord());
    const attempt = (password: string) =>
      h.post('/api/auth/login', { identifier: victim.email, password });

    for (let i = 0; i < 4; i += 1) expect((await attempt('Wrong#Pass12')).status).toBe(401);

    // Even the correct password has to wait: the delay cannot be used to test guesses.
    const blocked = await attempt(victim.password);
    expect(blocked.status).toBe(429);
    expect(error(blocked).code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(5);

    h.clock.advance(6_000);
    // Another wrong guess makes the next delay longer...
    expect((await attempt('Wrong#Pass13')).status).toBe(401);
    const longer = await attempt(victim.password);
    expect(longer.status).toBe(429);
    expect(Number(longer.headers['retry-after'])).toBeGreaterThan(10);

    // ...but nobody is locked out: the right password works as soon as the delay is over, and clears the counter.
    h.clock.advance(16_000);
    expect((await attempt(victim.password)).status).toBe(200);
    expect((await attempt('Wrong#Pass14')).status).toBe(401);
    expect((await attempt('Wrong#Pass15')).status).toBe(401); // counter started again
  });

  it('slows an unknown account in the same way, so delays reveal nothing', async () => {
    const attempt = () =>
      h.post('/api/auth/login', {
        identifier: 'ghost.account@example.com',
        password: 'Wrong#Pass12',
      });
    for (let i = 0; i < 4; i += 1) expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
  });

  it('slows a network address that keeps failing, across many accounts', async () => {
    const ip = '198.51.100.20';
    const statuses: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const response = await h.post(
        '/api/auth/login',
        { identifier: `ip.target.${i}@example.com`, password: 'Wrong#Pass12' },
        { ip },
      );
      statuses.push(response.status);
    }
    expect(statuses[0]).toBe(401);
    expect(statuses).toContain(429);
    h.clock.advance(2 * 3_600_000); // failures are forgotten after an hour
    const again = await h.post(
      '/api/auth/login',
      { identifier: landlord.email, password: landlord.password },
      { ip },
    );
    expect(again.status).toBe(200);
  });
});

describe('sessions and /api/me', () => {
  it('rejects requests with no cookie, a made-up cookie, or a cookie after logout', async () => {
    expect((await h.get('/api/me')).status).toBe(401);
    expect((await h.get('/api/me', { cookie: `rayza_sid=${'A'.repeat(43)}` })).status).toBe(401);

    const { cookie } = await signIn(h, landlord);
    expect((await h.get('/api/me', { cookie })).status).toBe(200);

    const out = await h.post('/api/auth/logout', {}, { cookie });
    expect(out.status).toBe(204);
    expect(sessionCookieHeader(out)).toMatch(/rayza_sid=;/);
    expect((await h.get('/api/me', { cookie })).status).toBe(401);
  });

  it('ends a normal session after 12 hours, but a "keep me signed in" session lasts 30 days', async () => {
    const normal = (await signIn(h, landlord)).cookie;
    const kept = (await signIn(h, landlord, true)).cookie;
    h.clock.advance(13 * 3_600_000);
    expect((await h.get('/api/me', { cookie: normal })).status).toBe(401);
    expect((await h.get('/api/me', { cookie: kept })).status).toBe(200);
    h.clock.advance(31 * 24 * 3_600_000);
    expect((await h.get('/api/me', { cookie: kept })).status).toBe(401);
  });

  it('logout without a session is harmless', async () => {
    expect((await h.post('/api/auth/logout')).status).toBe(204);
  });

  it('keeps a landlord out of the admin API', async () => {
    const { cookie } = await signIn(h, landlord);
    const response = await h.get('/api/admin/audit-logs', { cookie });
    expect(response.status).toBe(403);
    expect(error(response).code).toBe('FORBIDDEN');
    expect((await h.get('/api/admin/audit-logs')).status).toBe(401);
  });
});
