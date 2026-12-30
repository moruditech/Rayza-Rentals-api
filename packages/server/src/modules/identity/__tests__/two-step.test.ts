import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  lastEmailTo,
  newLandlord,
  registerVerified,
  sessionCookie,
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

const error = (response: { body: unknown }) => (response.body as { error: { code: string } }).error;
const challengeOf = (response: { body: unknown }) =>
  (response.body as { challenge: string }).challenge;
const codeFor = (email: string): string => {
  const match = /\b\d{6}\b/.exec(lastEmailTo(h.emails, email).text);
  if (match === null) throw new Error('No code in the email');
  return match[0];
};
const wrongFor = (code: string) => (code === '000000' ? '000001' : '000000');

/** A verified landlord who turned two-step on. */
async function protectedLandlord() {
  const landlord = await registerVerified(h, newLandlord());
  const { cookie } = await signIn(h, landlord);
  const started = await h.post(
    '/api/me/two-step/start',
    { password: landlord.password },
    { cookie },
  );
  const confirmed = await h.post(
    '/api/me/two-step/confirm',
    { challenge: challengeOf(started), code: codeFor(landlord.email) },
    { cookie },
  );
  expect(confirmed.body).toMatchObject({ twoStep: true });
  return { ...landlord, cookie };
}

const login = (user: { email: string; password: string }) =>
  h.post('/api/auth/login', {
    identifier: user.email,
    password: user.password,
    keepSignedIn: false,
  });

describe('two-step sign-in', () => {
  it('is off until turned on', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const response = await login(landlord);
    expect(response.status).toBe(200);
    expect(sessionCookie(response)).not.toBeNull();
  });

  it('asks for the emailed code only after the right password', async () => {
    const user = await protectedLandlord();
    const sent = h.emails.length;
    expect((await login({ ...user, password: 'Wrong#Pass12' })).status).toBe(401);
    expect(h.emails).toHaveLength(sent);

    const first = await login(user);
    expect(first.body).toMatchObject({ twoStep: true });
    expect(sessionCookie(first)).toBeNull();

    const challenge = challengeOf(first);
    const code = codeFor(user.email);
    const second = await h.post('/api/auth/login/code', { challenge, code });
    expect(second.status).toBe(200);
    expect(sessionCookie(second)).not.toBeNull();
    expect((await h.post('/api/auth/login/code', { challenge, code })).status).toBe(401);
  });

  it('ends after five wrong codes', async () => {
    const user = await protectedLandlord();
    const challenge = challengeOf(await login(user));
    const code = codeFor(user.email);
    for (let i = 0; i < 5; i += 1) {
      h.clock.advance(20_000);
      const response = await h.post('/api/auth/login/code', { challenge, code: wrongFor(code) });
      expect(error(response).code).toBe('INVALID_CODE');
    }
    h.clock.advance(20_000);
    expect((await h.post('/api/auth/login/code', { challenge, code })).status).toBe(401);
  });

  it('expires the code after ten minutes', async () => {
    const user = await protectedLandlord();
    const challenge = challengeOf(await login(user));
    const code = codeFor(user.email);
    h.clock.advance(10 * 60_000 + 1);
    expect((await h.post('/api/auth/login/code', { challenge, code })).status).toBe(401);
  });

  it('resends after a minute, and the old code stops working', async () => {
    const user = await protectedLandlord();
    const challenge = challengeOf(await login(user));
    const old = codeFor(user.email);
    expect((await h.post('/api/auth/login/resend', { challenge })).status).toBe(429);
    h.clock.advance(61_000);
    expect((await h.post('/api/auth/login/resend', { challenge })).status).toBe(200);
    const next = codeFor(user.email);
    if (next !== old) {
      expect((await h.post('/api/auth/login/code', { challenge, code: old })).status).toBe(401);
    }
    expect((await h.post('/api/auth/login/code', { challenge, code: next })).status).toBe(200);
  });

  it('is turned off with the password', async () => {
    const user = await protectedLandlord();
    const off = await h.post(
      '/api/me/two-step/disable',
      { password: user.password },
      { cookie: user.cookie },
    );
    expect(off.body).toMatchObject({ twoStep: false });
    expect(sessionCookie(await login(user))).not.toBeNull();
  });

  it('works for administrators', async () => {
    const email = 'two.step.admin@example.com';
    await h.running.composition.apis?.identity.createAdmin({
      fullName: 'Two Step Admin',
      email,
      password: STRONG_PASSWORD,
    });
    const password = STRONG_PASSWORD;
    const cookie = sessionCookie(await h.post('/api/admin/auth/login', { email, password })) ?? '';
    const started = await h.post('/api/admin/security/two-step/start', { password }, { cookie });
    const confirmed = await h.post(
      '/api/admin/security/two-step/confirm',
      { challenge: challengeOf(started), code: codeFor(email) },
      { cookie },
    );
    expect(confirmed.body).toMatchObject({ twoStep: true });

    const first = await h.post('/api/admin/auth/login', { email, password });
    expect(first.body).toMatchObject({ twoStep: true });
    expect(sessionCookie(first)).toBeNull();
    const second = await h.post('/api/admin/auth/login/code', {
      challenge: challengeOf(first),
      code: codeFor(email),
    });
    const signedIn = sessionCookie(second) ?? '';
    expect((await h.get('/api/admin/me', { cookie: signedIn })).status).toBe(200);
  });
});
