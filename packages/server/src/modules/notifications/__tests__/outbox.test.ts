import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../../shared/index.js';
import type {
  EmailMessage,
  EmailProvider,
  EmailSendResult,
} from '../../../platform/email/index.js';
import { createLogger } from '../../../platform/logging/index.js';
import { captureLogs } from '../../../test-support/log-capture.js';
import { startCryptoEnv, type CryptoEnv } from '../../../test-support/crypto-env.js';
import { createNotificationsService } from '../application/notifications-service.js';
import { sendOutbox, type SendOutboxDeps } from '../application/send-outbox.js';
import { createOutboxRepository, OUTBOX_COLLECTION } from '../infra/outbox-repository.js';
import { MAX_ATTEMPTS } from '../domain/outbox-rules.js';

let env: CryptoEnv;
beforeAll(async () => {
  env = await startCryptoEnv();
});
afterAll(async () => {
  await env.stop();
});
beforeEach(async () => {
  await env.db.collection(OUTBOX_COLLECTION).deleteMany({});
  env.clock.set('2026-12-10T08:00:00Z');
});

const APP_URL = 'https://rayza.example';

function fakeProvider(
  respond: (message: EmailMessage) => EmailSendResult = () => ({
    ok: true,
    providerMessageId: 'm1',
  }),
) {
  const sent: EmailMessage[] = [];
  let status: EmailProvider['status'] extends () => infer S ? S : never = 'ready';
  const provider: EmailProvider = {
    name: 'mailjet',
    status: () => status,
    send: (message) => {
      sent.push(message);
      return Promise.resolve(respond(message));
    },
  };
  return { provider, sent, setStatus: (next: typeof status) => (status = next) };
}

function setup(
  options: { dailyCap?: number; provider?: EmailProvider; appUrl?: string | null } = {},
) {
  const crypto = env.build();
  const repository = createOutboxRepository({
    getDb: () => env.db,
    cipher: crypto.fieldCipher,
    clock: env.clock,
  });
  const logs = captureLogs();
  const appUrl = options.appUrl === undefined ? APP_URL : options.appUrl;
  const fake = fakeProvider();
  const provider = options.provider ?? fake.provider;
  const api = createNotificationsService({ repository, clock: env.clock, appUrl, provider });
  const deps: SendOutboxDeps = {
    repository,
    provider,
    clock: env.clock,
    logger: createLogger({ level: 'debug', write: logs.write }),
    dailyCap: options.dailyCap ?? 200,
    appUrl,
  };
  return { api, repository, deps, logs, fake, crypto };
}

const verification = (userId: string, email = 'thabo@example.com', token = 'tok-verify-123') => ({
  template: 'email_verification' as const,
  to: { userId, email, name: 'Thabo Mokoena' },
  data: { token },
});

describe('enqueue', () => {
  it('stores the recipient and payload as ciphertext only', async () => {
    const { api } = setup();
    const { id } = await api.enqueue(
      verification('u-1', 'thabo.secret@example.com', 'super-secret-token'),
    );
    const doc = await env.db.collection(OUTBOX_COLLECTION).findOne({});
    expect(doc?.['status']).toBe('pending');
    expect(doc?.['priority']).toBe(1);
    expect(doc?.['ownerId']).toBe('u-1');
    const raw = JSON.stringify(doc);
    expect(raw).not.toContain('thabo.secret');
    expect(raw).not.toContain('super-secret-token');
    expect(raw).not.toContain('Thabo Mokoena');
    expect(id).toMatch(/^[0-9a-f]{24}$/);
  });

  it('refuses a template with a link when APP_URL is not set (D-31)', async () => {
    const { api } = setup({ appUrl: null });
    await expect(api.enqueue(verification('u-1'))).rejects.toMatchObject({
      code: 'FEATURE_UNAVAILABLE',
    });
    expect(await env.db.collection(OUTBOX_COLLECTION).countDocuments()).toBe(0);
  });

  it('counts waiting emails', async () => {
    const { api } = setup();
    await api.enqueue(verification('u-1'));
    await api.enqueue(verification('u-2', 'b@example.com'));
    expect(await api.pendingCount()).toBe(2);
  });
});

describe('sending', () => {
  it('sends, then keeps the recipient but removes the payload (and its link token)', async () => {
    const { api, deps, fake } = setup();
    await api.enqueue(verification('u-1', 'thabo@example.com', 'tok-abc'));
    const result = await sendOutbox(deps);

    expect(result).toMatchObject({ sent: 1, held: false, capReached: false });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.to).toEqual({ email: 'thabo@example.com', name: 'Thabo Mokoena' });
    expect(fake.sent[0]?.text).toContain(`${APP_URL}/verify-email?token=tok-abc`);
    expect(fake.sent[0]?.customId).toMatch(/^[0-9a-f]{24}$/);

    const doc = await env.db.collection(OUTBOX_COLLECTION).findOne({});
    expect(doc).toMatchObject({ status: 'sent', providerMessageId: 'm1' });
    expect(doc?.['payload']).toBeUndefined();
    expect(doc?.['recipient']).toBeDefined();
    expect((doc?.['deleteAfter'] as Date).toISOString()).toBe('2027-03-10T08:00:00.000Z');
    expect(JSON.stringify(doc)).not.toContain('tok-abc');
  });

  it('does not send the same email twice', async () => {
    const { api, deps, fake } = setup();
    await api.enqueue(verification('u-1'));
    await sendOutbox(deps);
    await sendOutbox(deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('never logs recipients, tokens or links', async () => {
    const { api, deps, logs } = setup();
    await api.enqueue(
      verification('u-1', 'private.person@example.com', 'token-that-must-not-leak'),
    );
    await sendOutbox(deps);
    expect(logs.text()).not.toContain('private.person');
    expect(logs.text()).not.toContain('token-that-must-not-leak');
  });
});

describe('daily cap and priorities (Implementation Plan 7.2)', () => {
  it('stops at the cap and sends the rest the next SAST day', async () => {
    const { api, deps, fake } = setup({ dailyCap: 2 });
    for (let i = 0; i < 3; i += 1) await api.enqueue(verification(`u-${i}`, `p${i}@example.com`));

    const first = await sendOutbox(deps);
    expect(first).toMatchObject({ sent: 2, capReached: true });
    expect((await sendOutbox(deps)).sent).toBe(0);
    expect(fake.sent).toHaveLength(2);

    env.clock.set('2026-12-10T22:00:00Z'); // 00:00 SAST on 11 December
    const next = await sendOutbox(deps);
    expect(next).toMatchObject({ sent: 1, capReached: false });
    expect(fake.sent).toHaveLength(3);
  });

  it('counts the cap per SAST day, not per UTC day', async () => {
    const { api, deps } = setup({ dailyCap: 1 });
    env.clock.set('2026-12-10T21:30:00Z'); // 23:30 SAST on the 10th
    await api.enqueue(verification('u-1'));
    expect((await sendOutbox(deps)).sent).toBe(1);
    await api.enqueue(verification('u-2', 'b@example.com'));
    env.clock.set('2026-12-10T21:59:00Z'); // still the 10th in SAST
    expect((await sendOutbox(deps)).capReached).toBe(true);
    env.clock.set('2026-12-10T22:01:00Z'); // 00:01 SAST on the 11th
    expect((await sendOutbox(deps)).sent).toBe(1);
  });

  it('sends higher priority first, then oldest first', async () => {
    const { repository, deps, fake } = setup({ dailyCap: 2 });
    const add = (priority: 1 | 2 | 3, label: string, minutes: number) =>
      repository.insert(
        {
          ownerId: 'u-1',
          template: 'password_reset',
          priority,
          recipient: { email: `${label}@example.com` },
          data: { token: label },
        },
        new Date(env.clock.now().getTime() + minutes * 60_000),
      );
    await add(3, 'reminder', 0);
    await add(2, 'listing-old', 1);
    await add(1, 'reset', 2);
    await add(2, 'listing-new', 3);
    env.clock.advance(10 * 60_000);

    await sendOutbox(deps);
    expect(fake.sent.map((message) => message.to.email)).toEqual([
      'reset@example.com',
      'listing-old@example.com',
    ]);
    env.clock.set('2026-12-10T22:00:00Z');
    await sendOutbox(deps);
    expect(fake.sent.map((message) => message.to.email).slice(2)).toEqual([
      'listing-new@example.com',
      'reminder@example.com',
    ]);
  });
});

describe('failures and retry', () => {
  it('retries a retryable failure later, with increasing delay, then gives up', async () => {
    const provider = fakeProvider(() => ({ ok: false, retryable: true, reason: 'http_503' }));
    const { api, deps, repository } = setup({ provider: provider.provider });
    await api.enqueue(verification('u-1'));

    const first = await sendOutbox(deps);
    expect(first).toMatchObject({ sent: 0, retried: 1 });
    expect(provider.sent).toHaveLength(1);
    expect((await sendOutbox(deps)).retried).toBe(0); // not due yet
    expect(provider.sent).toHaveLength(1);

    for (let attempt = 2; attempt < MAX_ATTEMPTS; attempt += 1) {
      env.clock.advance(7 * 3_600_000);
      expect((await sendOutbox(deps)).retried).toBe(1);
    }
    env.clock.advance(7 * 3_600_000);
    expect((await sendOutbox(deps)).failed).toBe(1);

    const doc = await env.db.collection(OUTBOX_COLLECTION).findOne({});
    expect(doc).toMatchObject({ status: 'failed', lastError: 'http_503', attempts: MAX_ATTEMPTS });
    expect(doc?.['payload']).toBeUndefined();
    expect(await repository.countPending()).toBe(0);
  });

  it('fails at once on a non-retryable rejection', async () => {
    const provider = fakeProvider(() => ({
      ok: false,
      retryable: false,
      reason: 'rejected_mj-0013',
    }));
    const { api, deps } = setup({ provider: provider.provider });
    await api.enqueue(verification('u-1'));
    expect((await sendOutbox(deps)).failed).toBe(1);
    expect(await env.db.collection(OUTBOX_COLLECTION).findOne({})).toMatchObject({
      status: 'failed',
      lastError: 'rejected_mj-0013',
    });
  });

  it('marks an email failed, without crashing the run, when its data key was destroyed', async () => {
    const { api, deps, fake, crypto, logs } = setup();
    await api.enqueue(verification('u-gone', 'gone@example.com'));
    await api.enqueue(verification('u-ok', 'ok@example.com'));
    await crypto.dataKeys.destroyUserKey('u-gone');
    env.build(); // a different process has no cached key either
    const result = await sendOutbox({
      ...deps,
      repository: createOutboxRepository({
        getDb: () => env.db,
        cipher: env.build().fieldCipher,
        clock: env.clock,
      }),
    });
    expect(result).toMatchObject({ sent: 1, failed: 1 });
    expect(fake.sent.map((message) => message.to.email)).toEqual(['ok@example.com']);
    expect(logs.text()).not.toContain('gone@example.com');
  });
});

describe('when Mailjet is not configured (Implementation Plan 7.3)', () => {
  it('holds emails, then sends them once the keys are added', async () => {
    const held = fakeProvider();
    held.setStatus('not_configured');
    const { api, deps } = setup({ provider: held.provider });
    await api.enqueue(verification('u-1'));
    await api.enqueue(verification('u-2', 'b@example.com'));

    expect(await sendOutbox(deps)).toMatchObject({ held: true, sent: 0 });
    expect(held.sent).toHaveLength(0);
    expect(await api.pendingCount()).toBe(2);

    held.setStatus('ready');
    expect((await sendOutbox(deps)).sent).toBe(2);
  });

  it('marks held emails expired, not sent, when their link ran out in the meantime', async () => {
    const held = fakeProvider();
    held.setStatus('not_configured');
    const { api, deps } = setup({ provider: held.provider });
    await api.enqueue({
      ...verification('u-1'),
      linkExpiresAt: new Date('2026-12-10T09:00:00Z'),
    });
    await api.enqueue({
      ...verification('u-2', 'b@example.com'),
      linkExpiresAt: new Date('2026-12-12T09:00:00Z'),
    });

    env.clock.set('2026-12-11T08:00:00Z');
    held.setStatus('ready');
    const result = await sendOutbox(deps);
    expect(result).toMatchObject({ expired: 1, sent: 1 });
    expect(held.sent.map((message) => message.to.email)).toEqual(['b@example.com']);

    const expired = await env.db.collection(OUTBOX_COLLECTION).findOne({ status: 'expired' });
    expect(expired).not.toBeNull();
    expect(expired?.['payload']).toBeUndefined();
  });

  it('keeps emails waiting if APP_URL is missing at send time', async () => {
    const { api, deps, fake } = setup();
    await api.enqueue(verification('u-1'));
    const result = await sendOutbox({ ...deps, appUrl: null });
    expect(result).toMatchObject({ held: true, sent: 0 });
    expect(fake.sent).toHaveLength(0);
    expect(await api.pendingCount()).toBe(1);
  });
});

describe('errors', () => {
  it('FEATURE_UNAVAILABLE is an AppError', async () => {
    const { api } = setup({ appUrl: null });
    await expect(api.enqueue(verification('u-1'))).rejects.toBeInstanceOf(AppError);
  });
});
