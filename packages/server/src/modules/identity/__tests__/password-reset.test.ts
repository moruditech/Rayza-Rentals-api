import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  lastEmailTo,
  newLandlord,
  OTHER_PASSWORD,
  registerLandlord,
  registerVerified,
  signIn,
  startHarness,
  tokenFromEmail,
  type Harness,
  type TestLandlord,
} from '../../../test-support/app-harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const error = (response: { body: unknown }) =>
  (response.body as { error: { code: string; fields?: Record<string, string[]> } }).error;
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 250)); // the email is queued after the answer is sent
  await h.deliverEmails();
};
const forgot = (identifier: string) => h.post('/api/auth/forgot-password', { identifier });
const resetTokenFor = (landlord: TestLandlord) =>
  tokenFromEmail(lastEmailTo(h.emails, landlord.email), '/reset-password');

describe('forgot password (FR-L10, SDD 4.6)', () => {
  it('gives the same answer whether or not the account exists', async () => {
    const landlord = await registerVerified(h);
    const known = await forgot(landlord.email);
    const unknown = await forgot('nobody.at.all@example.com');
    const badInput = await forgot('not an identifier');
    expect([known.status, unknown.status, badInput.status]).toEqual([202, 202, 202]);
    expect(known.body).toEqual(unknown.body);
    expect(unknown.body).toEqual(badInput.body);
  });

  it('emails a reset link to an active account only, built from APP_URL', async () => {
    const active = await registerVerified(h);
    const pending = await registerLandlord(h);
    await forgot(active.email);
    await forgot(pending.email);
    await forgot('ghost@example.com');
    const before = h.emails.length;
    await settle();

    const resets = h.emails
      .slice(before)
      .filter((message) => message.subject === 'Reset your password');
    expect(resets.map((message) => message.to.email)).toEqual([active.email]);
    expect(resets[0]?.text).toContain('http://localhost:3000/reset-password?token=');
  });

  it('works with a mobile number too', async () => {
    const landlord = await registerVerified(h);
    await forgot(landlord.mobile);
    await settle();
    expect(lastEmailTo(h.emails, landlord.email).subject).toBe('Reset your password');
  });

  it('limits requests per address, and per account without telling the caller', async () => {
    const landlord = await registerVerified(h);
    for (let i = 0; i < 4; i += 1) expect((await forgot(landlord.email)).status).toBe(202);
    await settle();
    const resets = h.emails.filter(
      (message) => message.to.email === landlord.email && message.subject === 'Reset your password',
    );
    expect(resets).toHaveLength(3); // the fourth request in an hour sends nothing, and looks the same

    let status = 0;
    for (let i = 0; i < 11; i += 1)
      status = (
        await h.post(
          '/api/auth/forgot-password',
          { identifier: 'x@example.com' },
          { ip: '203.0.113.50' },
        )
      ).status;
    expect(status).toBe(429);
  });

  it('invalidates an earlier link when a new one is issued', async () => {
    const landlord = await registerVerified(h);
    await forgot(landlord.email);
    await settle();
    const first = resetTokenFor(landlord);
    await forgot(landlord.email);
    await settle();
    const second = resetTokenFor(landlord);
    expect(second).not.toBe(first);
    expect(
      error(await h.post('/api/auth/reset-password', { token: first, password: OTHER_PASSWORD }))
        .code,
    ).toBe('LINK_INVALID');
    expect(
      (await h.post('/api/auth/reset-password', { token: second, password: OTHER_PASSWORD }))
        .status,
    ).toBe(200);
  });
});

describe('reset password', () => {
  it('sets the new password, ends every session, and the link works once', async () => {
    const landlord = await registerVerified(h);
    const { cookie } = await signIn(h, landlord);
    await forgot(landlord.email);
    await settle();
    const token = resetTokenFor(landlord);

    const response = await h.post('/api/auth/reset-password', { token, password: OTHER_PASSWORD });
    expect(response.status).toBe(200);

    expect((await h.get('/api/me', { cookie })).status).toBe(401); // the old session ended
    expect(
      (await h.post('/api/auth/login', { identifier: landlord.email, password: landlord.password }))
        .status,
    ).toBe(401);
    expect(
      (await h.post('/api/auth/login', { identifier: landlord.email, password: OTHER_PASSWORD }))
        .status,
    ).toBe(200);

    const reuse = await h.post('/api/auth/reset-password', { token, password: OTHER_PASSWORD });
    expect(reuse.status).toBe(400);
    expect(error(reuse).code).toBe('LINK_INVALID');
  });

  it('does not use the link up when the new password is rejected', async () => {
    const landlord = await registerVerified(h, newLandlord({ fullName: 'Sipho Zulu' }));
    await forgot(landlord.email);
    await settle();
    const token = resetTokenFor(landlord);

    const weak = await h.post('/api/auth/reset-password', { token, password: 'weak' });
    expect(weak.status).toBe(400);
    const common = await h.post('/api/auth/reset-password', { token, password: 'Welcome#2024' });
    expect(error(common).fields?.['password']?.[0]).toContain('too common');
    const personal = await h.post('/api/auth/reset-password', { token, password: 'Zulu#Kq82xzw' });
    expect(error(personal).fields?.['password']?.[0]).toContain('should not contain your name');

    expect(
      (await h.post('/api/auth/reset-password', { token, password: OTHER_PASSWORD })).status,
    ).toBe(200);
  });

  it('rejects unknown, malformed and expired links', async () => {
    expect(
      (
        await h.post('/api/auth/reset-password', {
          token: 'B'.repeat(43),
          password: OTHER_PASSWORD,
        })
      ).status,
    ).toBe(400);
    expect(
      (await h.post('/api/auth/reset-password', { token: 'x', password: OTHER_PASSWORD })).status,
    ).toBe(400);

    const landlord = await registerVerified(h);
    await forgot(landlord.email);
    await settle();
    const token = resetTokenFor(landlord);
    h.clock.advance(61 * 60_000);
    expect(
      error(await h.post('/api/auth/reset-password', { token, password: OTHER_PASSWORD })).code,
    ).toBe('LINK_INVALID');
    h.clock.advance(-61 * 60_000);
  });

  it('is not available through GET, and stores only a hash of the token', async () => {
    const landlord = await registerVerified(h);
    await forgot(landlord.email);
    await settle();
    const token = resetTokenFor(landlord);
    expect((await h.get(`/api/auth/reset-password?token=${token}`)).status).toBe(404);
    const stored = await h.running.composition.platform.db
      .get()
      .collection('passwordResetTokens')
      .find({})
      .toArray();
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('records the reset in the audit log without personal values, and clears sign-in delays', async () => {
    const landlord = await registerVerified(h);
    for (let i = 0; i < 4; i += 1)
      await h.post('/api/auth/login', { identifier: landlord.email, password: 'Wrong#Pass12' });
    expect(
      (await h.post('/api/auth/login', { identifier: landlord.email, password: landlord.password }))
        .status,
    ).toBe(429);

    await forgot(landlord.email);
    await settle();
    await h.post('/api/auth/reset-password', {
      token: resetTokenFor(landlord),
      password: OTHER_PASSWORD,
    });
    expect(
      (await h.post('/api/auth/login', { identifier: landlord.email, password: OTHER_PASSWORD }))
        .status,
    ).toBe(200);

    const logs = await h.running.composition.platform.db
      .get()
      .collection('auditLogs')
      .find({ action: 'account.password_reset' })
      .toArray();
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(landlord.email);
  });

  it('keeps tokens and links out of the logs', async () => {
    const landlord = await registerVerified(h);
    await forgot(landlord.email);
    await settle();
    const token = resetTokenFor(landlord);
    await h.post('/api/auth/reset-password', { token, password: OTHER_PASSWORD });
    expect(h.logs.text()).not.toContain(token);
    expect(h.logs.text()).not.toContain(OTHER_PASSWORD);
  });
});
