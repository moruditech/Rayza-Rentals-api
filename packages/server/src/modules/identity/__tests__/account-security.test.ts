import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  lastEmailTo,
  newLandlord,
  registerVerified,
  sessionCookie,
  signIn,
  startHarness,
  STRONG_PASSWORD,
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

const NEW_PASSWORD = 'Nw7!qRm2zPd';

async function superAdmin(email: string) {
  const api = h.running.composition.apis?.identity;
  if (api === undefined) throw new Error('identity API missing');
  const { userId } = await api.createAdmin({
    fullName: 'Super Person',
    email,
    password: STRONG_PASSWORD,
  });
  return { userId, email, cookie: await adminCookie(email, STRONG_PASSWORD) };
}

async function adminCookie(email: string, password: string): Promise<string> {
  const response = await h.post('/api/admin/auth/login', { email, password });
  const cookie = sessionCookie(response);
  if (cookie === null) throw new Error(`Admin sign-in failed: ${response.status}`);
  return cookie;
}

async function newAccount() {
  const landlord = await registerVerified(h, newLandlord());
  const { cookie } = await signIn(h, landlord);
  const me = await h.get('/api/me', { cookie });
  return { ...landlord, userId: (me.body as { id: string }).id };
}

const login = (identifier: string, password: string) =>
  h.post('/api/auth/login', { identifier, password, keepSignedIn: false });

async function mailedToken(address: string, path: string): Promise<string> {
  // A forgotten-password email is queued after the answer is sent, so it may take a moment.
  await expect
    .poll(async () => {
      await h.deliverEmails();
      return h.emails.some(
        (email) => email.to.email === address && email.text.includes(`${path}?token=`),
      );
    })
    .toBe(true);
  return tokenFromEmail(lastEmailTo(h.emails, address), path);
}

describe('an administrator’s own account', () => {
  it('changes the password', async () => {
    const admin = await superAdmin('own.password@example.com');
    const changed = await h.post(
      '/api/admin/me/password',
      { currentPassword: STRONG_PASSWORD, password: NEW_PASSWORD },
      { cookie: admin.cookie },
    );
    expect(changed.status).toBe(200);
    expect((await h.get('/api/admin/me', { cookie: admin.cookie })).status).toBe(401);
    const next = sessionCookie(changed) ?? '';
    expect((await h.get('/api/admin/me', { cookie: next })).status).toBe(200);
  });

  it('changes the email only after the new address confirms', async () => {
    const admin = await superAdmin('old.admin@example.com');
    const asked = await h.post(
      '/api/admin/me/email',
      { email: 'new.admin@example.com', password: STRONG_PASSWORD },
      { cookie: admin.cookie },
    );
    expect(asked.status).toBe(202);
    const token = await mailedToken('new.admin@example.com', '/confirm-email');
    expect(lastEmailTo(h.emails, 'old.admin@example.com').subject).toMatch(/email address/);
    // Not the landlord dashboard's link.
    expect((await h.post('/api/auth/confirm-email', { token })).status).not.toBe(200);
    expect((await h.post('/api/admin/auth/confirm-email', { token })).status).toBe(200);
    await adminCookie('new.admin@example.com', STRONG_PASSWORD);
  });

  it('resets a forgotten password from the admin site', async () => {
    const admin = await superAdmin('forgetful@example.com');
    await h.post('/api/admin/auth/forgot-password', { identifier: admin.email });
    const token = await mailedToken(admin.email, '/reset-password');
    const reset = await h.post('/api/admin/auth/reset-password', {
      token,
      password: NEW_PASSWORD,
    });
    expect(reset.status).toBe(200);
    await adminCookie(admin.email, NEW_PASSWORD);
  });
});

describe('helping a landlord', () => {
  it('sends a reset link without seeing the password', async () => {
    const admin = await superAdmin('helper@example.com');
    const landlord = await newAccount();
    const sent = await h.post(
      `/api/admin/landlords/${landlord.userId}/send-reset`,
      {},
      { cookie: admin.cookie },
    );
    expect(sent.status).toBe(204);
    const token = await mailedToken(landlord.email, '/reset-password');
    await h.post('/api/auth/reset-password', { token, password: NEW_PASSWORD });
    expect((await login(landlord.email, NEW_PASSWORD)).status).toBe(200);
  });

  it('corrects a name and says why', async () => {
    const admin = await superAdmin('editor@example.com');
    const landlord = await newAccount();
    const edited = await h.patch(
      `/api/admin/landlords/${landlord.userId}`,
      { fullName: 'Corrected Name', reason: 'Spelling on the ID' },
      { cookie: admin.cookie },
    );
    expect(edited.status).toBe(204);
    await h.deliverEmails();
    expect(lastEmailTo(h.emails, landlord.email).text).toContain('Spelling on the ID');
  });

  it('is closed to landlords', async () => {
    const landlord = await newAccount();
    const { cookie } = await signIn(h, landlord);
    const response = await h.post(
      `/api/admin/landlords/${landlord.userId}/send-reset`,
      {},
      { cookie },
    );
    expect(response.status).toBe(403);
  });
});

describe('a landlord’s own account', () => {
  it('changes the email after the password and a confirmation', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const { cookie } = await signIn(h, landlord);
    const wrong = await h.post(
      '/api/me/email',
      { email: 'moved@example.com', password: 'Wrong#Pass12' },
      { cookie },
    );
    expect(wrong.status).toBe(400);
    await h.post(
      '/api/me/email',
      { email: 'moved@example.com', password: landlord.password },
      { cookie },
    );
    const token = await mailedToken('moved@example.com', '/confirm-email');
    expect((await h.post('/api/auth/confirm-email', { token })).status).toBe(200);
    expect((await login('moved@example.com', landlord.password)).status).toBe(200);
    expect((await login(landlord.email, landlord.password)).status).toBe(401);
  });

  it('deletes the account only with the password', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const { cookie } = await signIn(h, landlord);
    const wrong = await h
      .delete('/api/me', { cookie })
      .send({ confirm: 'DELETE', password: 'Wrong#Pass12' });
    expect(wrong.status).toBe(400);
    const right = await h
      .delete('/api/me', { cookie })
      .send({ confirm: 'DELETE', password: landlord.password });
    expect(right.status).toBe(204);
    expect(lastEmailTo(h.emails, landlord.email).subject).toBe('Your account was deleted');
  });
});
