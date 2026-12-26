import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  lastEmailTo,
  newLandlord,
  registerLandlord,
  registrationBody,
  signIn,
  startHarness,
  tokenFromEmail,
  type Harness,
} from '../../../test-support/app-harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const body = (response: { body: unknown }) =>
  response.body as { error: { code: string; fields?: Record<string, string[]> } };
const users = () => h.running.composition.platform.db.get().collection('users');

describe('registration (FR-L1, NFR-L2)', () => {
  it('creates an inactive account, stores personal data only as ciphertext, and queues a confirmation email', async () => {
    const landlord = newLandlord({
      fullName: 'Thabo Mokoena',
      email: 'Thabo.Registration@Example.com',
      mobile: '082 111 2222',
    });
    const response = await h.post(
      '/api/auth/register',
      registrationBody(landlord, { whatsappNumber: '072 333 4444' }),
    );
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ status: 'verification_sent' });

    const doc = await users().findOne(
      {
        emailIdx: { $exists: true },
        status: 'pending_email',
        role: 'landlord',
        createdAt: { $exists: true },
      },
      { sort: { createdAt: -1 } },
    );
    expect(doc).toMatchObject({ role: 'landlord', status: 'pending_email' });
    const raw = JSON.stringify(doc);
    for (const secret of [
      'Thabo',
      'Mokoena',
      'thabo.registration',
      '0821112222',
      '+27821112222',
      '+27723334444',
      landlord.password,
    ]) {
      expect(raw, secret).not.toContain(secret);
    }
    expect(doc?.['passwordHash']).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect((doc?.['emailIdx'] as { buffer: Uint8Array }).buffer).toHaveLength(32);
    expect((doc?.['mobileIdx'] as { buffer: Uint8Array }).buffer).toHaveLength(32);
    expect((doc?.['nameIdx'] as unknown[]).length).toBeGreaterThan(5);
    expect(doc?.['consents']).toMatchObject({ termsVersion: '1', privacyVersion: '1' });
    expect(doc?.['emailVerifiedAt']).toBeUndefined();
  });

  it('delivers a confirmation email whose link is built from APP_URL', async () => {
    const landlord = await registerLandlord(h);
    await h.deliverEmails();
    const email = lastEmailTo(h.emails, landlord.email);
    expect(email.subject).toBe('Confirm your email address');
    expect(email.text).toContain('http://localhost:3000/verify-email?token=');
    expect(email.to.name).toBe(landlord.fullName);
  });

  it('keeps tokens, links, emails and passwords out of the logs', async () => {
    const landlord = await registerLandlord(h);
    await h.deliverEmails();
    const token = tokenFromEmail(lastEmailTo(h.emails, landlord.email), '/verify-email');
    expect(h.logs.text()).not.toContain(token);
    expect(h.logs.text()).not.toContain(landlord.password);
    expect(h.logs.text()).not.toContain(landlord.email);
  });

  it('does not sign anyone in or set a cookie', async () => {
    const response = await h.post('/api/auth/register', registrationBody(newLandlord()));
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('reports a taken email and a taken mobile number, both at once', async () => {
    const first = await registerLandlord(h);
    const second = newLandlord({ email: first.email, mobile: first.mobile });
    const response = await h.post('/api/auth/register', registrationBody(second));
    expect(response.status).toBe(409);
    expect(body(response).error.code).toBe('CONFLICT');
    expect(Object.keys(body(response).error.fields ?? {}).sort()).toEqual(['email', 'mobile']);
  });

  it('treats a differently written email or mobile as the same account', async () => {
    const first = await registerLandlord(h);
    const response = await h.post(
      '/api/auth/register',
      registrationBody(
        newLandlord({
          email: ` ${first.email.toUpperCase()} `,
          mobile: '+27 82 555 ' + first.mobile.slice(-4),
        }),
      ),
    );
    expect(response.status).toBe(409);
  });

  it('rejects passwords that break the policy, with plain messages', async () => {
    const response = await h.post(
      '/api/auth/register',
      registrationBody(newLandlord({ password: 'abc' })),
    );
    expect(response.status).toBe(400);
    expect(body(response).error.fields?.['password']).toContain('Use at least 8 characters.');
  });

  it('rejects common passwords and passwords containing the person\u2019s details (D-10)', async () => {
    const common = await h.post(
      '/api/auth/register',
      registrationBody(newLandlord({ password: 'Password12!' })),
    );
    expect(common.status).toBe(400);
    expect(body(common).error.fields?.['password']?.[0]).toContain('too common');

    const landlord = newLandlord({ fullName: 'Nomsa Dlamini' });
    const personal = await h.post(
      '/api/auth/register',
      registrationBody({ ...landlord, password: 'Dlamini#Kq82xz' }),
    );
    expect(personal.status).toBe(400);
    expect(body(personal).error.fields?.['password']?.[0]).toContain(
      'should not contain your name',
    );
    expect(await users().countDocuments({ passwordHash: { $exists: true } })).toBeGreaterThan(0);
  });

  it('requires acceptance of the terms and privacy notice', async () => {
    const response = await h.post(
      '/api/auth/register',
      registrationBody(newLandlord(), { acceptTerms: false }),
    );
    expect(response.status).toBe(400);
    expect(body(response).error.fields?.['acceptTerms']).toBeDefined();
  });

  it('ignores a WhatsApp number that is the same as the mobile number (D-05)', async () => {
    const landlord = newLandlord({ mobile: '082 444 5555' });
    const response = await h.post(
      '/api/auth/register',
      registrationBody(landlord, { whatsappNumber: '0824445555' }),
    );
    expect(response.status).toBe(201);
  });

  it('limits registrations per network address', async () => {
    const strict = await startHarness();
    try {
      let last = 0;
      for (let i = 0; i < 11; i += 1) {
        last = (
          await strict.post('/api/auth/register', registrationBody(newLandlord()), {
            ip: '203.0.113.7',
          })
        ).status;
      }
      expect(last).toBe(429);
    } finally {
      await strict.stop();
    }
  }, 60_000);
});

describe('email confirmation (SDD 4.1, 4.6)', () => {
  it('refuses sign-in until the email is confirmed, then allows it', async () => {
    const landlord = await registerLandlord(h);
    const early = await h.post('/api/auth/login', {
      identifier: landlord.email,
      password: landlord.password,
    });
    expect(early.status).toBe(403);
    expect(body(early).error.code).toBe('EMAIL_NOT_VERIFIED');

    await h.deliverEmails();
    const token = tokenFromEmail(lastEmailTo(h.emails, landlord.email), '/verify-email');
    const verified = await h.post('/api/auth/verify-email', { token });
    expect(verified.status).toBe(200);
    expect((await signIn(h, landlord)).response.status).toBe(200);
  });

  it('uses the token up on POST only, once', async () => {
    const landlord = await registerLandlord(h);
    await h.deliverEmails();
    const token = tokenFromEmail(lastEmailTo(h.emails, landlord.email), '/verify-email');

    // Opening the link (GET) is harmless: it is the app page, and no API route consumes tokens on GET.
    expect((await h.get(`/api/auth/verify-email?token=${token}`)).status).toBe(404);
    expect((await h.post('/api/auth/verify-email', { token })).status).toBe(200);
    const again = await h.post('/api/auth/verify-email', { token });
    expect(again.status).toBe(400);
    expect(body(again).error.code).toBe('LINK_INVALID');
  });

  it('stores only a hash of the token', async () => {
    const landlord = await registerLandlord(h);
    await h.deliverEmails();
    const token = tokenFromEmail(lastEmailTo(h.emails, landlord.email), '/verify-email');
    const stored = await h.running.composition.platform.db
      .get()
      .collection('emailVerificationTokens')
      .find({})
      .toArray();
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored.every((doc) => /^[0-9a-f]{64}$/.test(String(doc['_id'])))).toBe(true);
  });

  it('rejects unknown, malformed and expired tokens', async () => {
    expect((await h.post('/api/auth/verify-email', { token: 'A'.repeat(43) })).status).toBe(400);
    expect((await h.post('/api/auth/verify-email', { token: 'short' })).status).toBe(400);

    const landlord = await registerLandlord(h);
    await h.deliverEmails();
    const token = tokenFromEmail(lastEmailTo(h.emails, landlord.email), '/verify-email');
    h.clock.advance(25 * 3_600_000);
    const expired = await h.post('/api/auth/verify-email', { token });
    expect(body(expired).error.code).toBe('LINK_INVALID');
    h.clock.advance(-25 * 3_600_000);
  });

  it('resend gives the same answer for any account, and only emails accounts that still need it', async () => {
    const pending = await registerLandlord(h);
    await h.deliverEmails();
    const oldToken = tokenFromEmail(lastEmailTo(h.emails, pending.email), '/verify-email');
    const before = h.emails.length;

    const known = await h.post('/api/auth/resend-verification', { identifier: pending.email });
    const unknown = await h.post('/api/auth/resend-verification', {
      identifier: 'nobody@example.com',
    });
    expect([known.status, unknown.status]).toEqual([202, 202]);
    expect(known.body).toEqual(unknown.body);

    await new Promise((resolve) => setTimeout(resolve, 200));
    await h.deliverEmails();
    expect(h.emails.length).toBe(before + 1);
    const newToken = tokenFromEmail(lastEmailTo(h.emails, pending.email), '/verify-email');
    expect(newToken).not.toBe(oldToken);
    expect((await h.post('/api/auth/verify-email', { token: oldToken })).status).toBe(400); // earlier links stop working
    expect((await h.post('/api/auth/verify-email', { token: newToken })).status).toBe(200);
  });
});

describe('without the encryption keys or APP_URL (D-23, D-31)', () => {
  it('returns 503 FEATURE_UNAVAILABLE for registration when keys are missing, and stores nothing', async () => {
    const bare = await startHarness({ withoutKeys: true });
    try {
      const response = await bare.post('/api/auth/register', registrationBody(newLandlord()));
      expect(response.status).toBe(503);
      expect(body(response).error.code).toBe('FEATURE_UNAVAILABLE');
      expect(
        await bare.running.composition.platform.db.get().collection('users').countDocuments(),
      ).toBe(0);
    } finally {
      await bare.stop();
    }
  });

  it('returns 503 FEATURE_UNAVAILABLE for registration when APP_URL is missing, and creates no account', async () => {
    const noUrl = await startHarness({
      env: { PUBLIC_SITE_URL: undefined, LANDLORD_APP_URL: undefined, ADMIN_APP_URL: undefined },
    });
    try {
      const response = await noUrl.post('/api/auth/register', registrationBody(newLandlord()));
      expect(response.status).toBe(503);
      expect(
        await noUrl.running.composition.platform.db.get().collection('users').countDocuments(),
      ).toBe(0);
    } finally {
      await noUrl.stop();
    }
  });
});
