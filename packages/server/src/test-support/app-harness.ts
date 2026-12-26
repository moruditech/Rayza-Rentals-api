import request from 'supertest';
import type { Test } from 'supertest';
import { fixedClock } from '../platform/clock/index.js';
import type { EmailMessage, EmailProvider } from '../platform/email/index.js';
import type { ObjectStorage } from '../platform/storage/index.js';
import { startServer, type RunningServer } from '../app/server.js';
import { captureLogs, type LogCapture } from './log-capture.js';
import { BLIND_KEY, KEY_1, NAME_KEY } from './crypto-env.js';
import { startTestMongo, type TestMongo } from './mongo.js';
import { waitFor } from './wait-for.js';

export const STRONG_PASSWORD = 'Kg8#vTq2xLw';
export const OTHER_PASSWORD = 'Zq#91mXr7!pk';

export interface RequestOptions {
  ip?: string;
  cookie?: string;
}

export const ORIGIN_SECRET = 'test-origin-secret-0123456789';

export interface Harness {
  readonly mongo: TestMongo;
  readonly running: RunningServer;
  readonly clock: ReturnType<typeof fixedClock>;
  readonly logs: LogCapture;
  /** Emails the outbox sender has handed to the provider. */
  readonly emails: EmailMessage[];
  /** Each call comes from a new client IP, unless `ip` is given (used to test per-address limits). */
  get(path: string, options?: RequestOptions): Test;
  post(path: string, body?: unknown, options?: RequestOptions): Test;
  patch(path: string, body?: unknown, options?: RequestOptions): Test;
  delete(path: string, options?: RequestOptions): Test;
  /** Sends a file as multipart form data under the field name "photo". */
  upload(
    path: string,
    file: Buffer,
    options?: RequestOptions & { filename?: string; contentType?: string },
  ): Test;
  /** Sends several files as multipart form data under one field name. */
  uploadFiles(
    path: string,
    field: string,
    files: Array<{ bytes: Buffer; filename: string; contentType: string }>,
    options?: RequestOptions,
  ): Test;
  /** Runs the outbox sender once, so queued emails reach `emails`. */
  deliverEmails(): Promise<void>;
  stop(): Promise<void>;
}

export interface HarnessOptions {
  env?: Record<string, string | undefined>;
  /** Object storage to use. Without it, storage is not configured (like a server with no R2 settings). */
  storage?: ObjectStorage;
  /** Skip the encryption keys, to test the "not configured" behaviour. */
  withoutKeys?: boolean;
}

/** A complete server on a real MongoDB, with email captured instead of sent. */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const mongo = await startTestMongo('app_test');
  // Starts at the real time: MongoDB's own TTL monitor deletes documents that are already expired in real time.
  const clock = fixedClock(new Date(Math.floor(Date.now() / 1000) * 1000));
  const logs = captureLogs();
  const emails: EmailMessage[] = [];
  const provider: EmailProvider = {
    name: 'mailjet',
    status: () => 'ready',
    send: (message) => {
      emails.push(message);
      return Promise.resolve({ ok: true });
    },
  };

  const keys = options.withoutKeys
    ? {}
    : {
        CRYPTO_KEK_V1: KEY_1,
        CRYPTO_KEK_CURRENT: '1',
        CRYPTO_BLIND_INDEX_KEY: BLIND_KEY,
        CRYPTO_NAME_INDEX_KEY: NAME_KEY,
      };
  const running = await startServer({
    env: {
      NODE_ENV: 'test',
      MONGODB_URI: mongo.uri,
      PUBLIC_SITE_URL: 'http://localhost:3000',
      LANDLORD_APP_URL: 'http://localhost:3000',
      ADMIN_APP_URL: 'http://localhost:3000',
      JOBS_ENABLED: 'false',
      CF_ORIGIN_SECRET: ORIGIN_SECRET,
      HASH_CONCURRENCY: '2',
      ...keys,
      ...options.env,
    },
    port: 0,
    clock,
    email: provider,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    logWrite: logs.write,
  });
  await waitFor(() => running.composition.platform.db.status() === 'ready', 20_000);
  // Index creation runs in the background after the connection: wait for the unique indexes.
  const db = running.composition.platform.db.get();
  const ready = async (): Promise<boolean> => {
    const names = (
      await db
        .collection('users')
        .indexes()
        .catch(() => [])
    ).map((index) => index.name);
    return names.includes('email_unique') && names.includes('mobile_unique');
  };
  for (let i = 0; i < 200 && !(await ready()); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 25));

  let nextIp = 1;
  /** The client IP is trusted only because the request carries the origin secret (Implementation Plan 5.3). */
  const withClient = (test: Test, options: RequestOptions = {}): Test => {
    const ip = options.ip ?? `10.${Math.floor(nextIp / 250)}.${nextIp++ % 250}.1`;
    test.set('X-Origin-Auth', ORIGIN_SECRET).set('CF-Connecting-IP', ip);
    return options.cookie === undefined ? test : test.set('Cookie', options.cookie);
  };
  const agent = () => request(running.server);
  return {
    mongo,
    running,
    clock,
    logs,
    emails,
    get: (path, options) => withClient(agent().get(path), options),
    post: (path, body, options) =>
      withClient(
        agent()
          .post(path)
          .send(body ?? {}),
        options,
      ),
    patch: (path, body, options) =>
      withClient(
        agent()
          .patch(path)
          .send(body ?? {}),
        options,
      ),
    delete: (path, options) => withClient(agent().delete(path), options),
    upload: (path, file, options) =>
      withClient(
        agent()
          .post(path)
          .attach('photo', file, {
            filename: options?.filename ?? 'room.jpg',
            contentType: options?.contentType ?? 'image/jpeg',
          }),
        options,
      ),
    uploadFiles: (path, field, files, options) => {
      const test = agent().post(path);
      for (const file of files)
        test.attach(field, file.bytes, {
          filename: file.filename,
          contentType: file.contentType,
        });
      return withClient(test, options);
    },
    deliverEmails: async () => {
      await running.composition.platform.scheduler.runNow('notifications.send-outbox');
    },
    stop: async () => {
      await running.shutdown.run('test');
      await mongo.stop();
    },
  };
}

let counter = 0;

export interface TestLandlord {
  fullName: string;
  email: string;
  mobile: string;
  password: string;
}

/** A unique, valid landlord registration. */
export function newLandlord(overrides: Partial<TestLandlord> = {}): TestLandlord {
  counter += 1;
  const suffix = String(counter).padStart(4, '0');
  return {
    fullName: `Test Landlord ${suffix}`,
    email: `landlord${suffix}@example.com`,
    mobile: `082 555 ${suffix}`,
    password: STRONG_PASSWORD,
    ...overrides,
  };
}

export const registrationBody = (landlord: TestLandlord, extra: Record<string, unknown> = {}) => ({
  fullName: landlord.fullName,
  email: landlord.email,
  mobile: landlord.mobile,
  password: landlord.password,
  acceptTerms: true,
  ...extra,
});

/** The token in the link of an email, for the given path ("/verify-email" or "/reset-password"). */
export function tokenFromEmail(message: EmailMessage, path: string): string {
  const match = new RegExp(`${path}\\?token=([A-Za-z0-9_%-]+)`).exec(message.text);
  if (match?.[1] === undefined) throw new Error(`No ${path} link in email "${message.subject}"`);
  return decodeURIComponent(match[1]);
}

export function lastEmailTo(emails: readonly EmailMessage[], address: string): EmailMessage {
  const found = [...emails].reverse().find((message) => message.to.email === address.toLowerCase());
  if (found === undefined) throw new Error(`No email sent to ${address}`);
  return found;
}

/** Either dashboard's session cookie. */
const SESSION = /^rayza(_admin)?_sid=/;

/** The Cookie header value for the session cookie set by a response. */
export function sessionCookie(response: { headers: Record<string, unknown> }): string | null {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : [];
  const cookie = list.find((value) => SESSION.test(value));
  if (cookie === undefined) return null;
  const pair = cookie.split(';')[0] ?? '';
  return pair.endsWith('=') ? null : pair;
}

/** The full Set-Cookie header of the session cookie, to check its flags. */
export function sessionCookieHeader(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? (raw as string[]) : [];
  const cookie = list.find((value) => SESSION.test(value));
  if (cookie === undefined) throw new Error('No session cookie set');
  return cookie;
}

export async function registerLandlord(
  h: Harness,
  landlord: TestLandlord = newLandlord(),
): Promise<TestLandlord> {
  const response = await h.post('/api/auth/register', registrationBody(landlord));
  if (response.status !== 201)
    throw new Error(`Registration failed: ${response.status} ${JSON.stringify(response.body)}`);
  return landlord;
}

/** Registers, delivers the email and confirms it. */
export async function registerVerified(
  h: Harness,
  landlord: TestLandlord = newLandlord(),
): Promise<TestLandlord> {
  await registerLandlord(h, landlord);
  await h.deliverEmails();
  const token = tokenFromEmail(lastEmailTo(h.emails, landlord.email), '/verify-email');
  const response = await h.post('/api/auth/verify-email', { token });
  if (response.status !== 200) throw new Error(`Verification failed: ${response.status}`);
  return landlord;
}

export async function signIn(
  h: Harness,
  landlord: TestLandlord,
  keepSignedIn = false,
): Promise<{ cookie: string; response: Awaited<ReturnType<Harness['post']>> }> {
  const response = await h.post('/api/auth/login', {
    identifier: landlord.email,
    password: landlord.password,
    keepSignedIn,
  });
  const cookie = sessionCookie(response);
  if (response.status !== 200 || cookie === null)
    throw new Error(`Sign-in failed: ${response.status}`);
  return { cookie, response };
}
