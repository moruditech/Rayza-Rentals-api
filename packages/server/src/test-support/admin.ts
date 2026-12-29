import { lastEmailTo, sessionCookie, STRONG_PASSWORD, type Harness } from './app-harness.js';

let counter = 0;

/** Creates an administrator and signs in. */
export async function signedInAdmin(h: Harness): Promise<{ cookie: string; userId: string }> {
  const identity = h.running.composition.apis?.identity;
  if (identity === undefined) throw new Error('identity API missing');
  counter += 1;
  const email = `reviewer${counter}@example.com`;
  const created = await identity.createAdmin({
    fullName: `Reviewer Number${counter}`,
    email,
    password: STRONG_PASSWORD,
  });
  const first = await h.post('/api/admin/auth/login', { email, password: STRONG_PASSWORD });
  const { challenge } = first.body as { challenge: string };
  const code = /\b\d{6}\b/.exec(lastEmailTo(h.emails, email).text)?.[0] ?? '';
  const response = await h.post('/api/admin/auth/login/code', { challenge, code });
  const cookie = sessionCookie(response);
  if (cookie === null) throw new Error(`Admin sign-in failed: ${response.status}`);
  return { cookie, userId: created.userId };
}
