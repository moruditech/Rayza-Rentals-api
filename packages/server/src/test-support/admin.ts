import { generate } from 'otplib';
import { sessionCookie, STRONG_PASSWORD, type Harness } from './app-harness.js';

let counter = 0;

/** Creates an administrator and signs in through both steps. */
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
  const pending = sessionCookie(first);
  if (pending === null) throw new Error(`Admin password step failed: ${first.status}`);
  const code = await generate({
    secret: created.totpSecret,
    epoch: Math.floor(h.clock.now().getTime() / 1000),
  });
  const second = await h.post('/api/admin/auth/totp', { code }, { cookie: pending });
  const cookie = sessionCookie(second);
  if (cookie === null) throw new Error(`Admin TOTP step failed: ${second.status}`);
  const me = (await h.get('/api/admin/me', { cookie })).body as { id: string };
  return { cookie, userId: me.id };
}
