import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../config/index.js';
import { createLogger } from '../../logging/index.js';
import { captureLogs } from '../../../test-support/log-capture.js';
import {
  createConsoleEmailProvider,
  createEmailProvider,
  createMailjetProvider,
  createNotConfiguredEmailProvider,
  type EmailMessage,
} from '../index.js';

const MAIL_ENV = {
  MAILJET_API_KEY: 'mj-public-key-value',
  MAILJET_API_SECRET: 'mj-private-key-value',
  MAIL_FROM_ADDRESS: 'hello@rayza.example',
  MAIL_FROM_NAME: 'Rayza Rentals',
};
const message: EmailMessage = {
  to: { email: 'thabo@example.com', name: 'Thabo' },
  subject: 'Verify your email',
  text: 'Open https://rayza.example/verify?token=abc',
  html: '<p>Open the link</p>',
  customId: 'outbox-1',
};

function mailjet(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const logs = captureLogs();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const config = loadConfig(MAIL_ENV).mailjet;
  if (config === null) throw new Error('test config');
  const provider = createMailjetProvider(
    config,
    createLogger({ level: 'debug', write: logs.write }),
    (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(respond(url, init));
    },
  );
  return { provider, calls, logs };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('Mailjet provider (Send API v3.1)', () => {
  it('posts one message with Basic auth and the documented fields', async () => {
    const { provider, calls } = mailjet(() =>
      json({
        Messages: [
          { Status: 'success', To: [{ Email: 'thabo@example.com', MessageUUID: 'uuid-1' }] },
        ],
      }),
    );
    const result = await provider.send(message);
    expect(result).toEqual({ ok: true, providerMessageId: 'uuid-1' });

    const call = calls[0];
    expect(call?.url).toBe('https://api.mailjet.com/v3.1/send');
    const headers = call?.init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe(
      `Basic ${Buffer.from('mj-public-key-value:mj-private-key-value').toString('base64')}`,
    );
    expect(JSON.parse(call?.init.body as string)).toEqual({
      Messages: [
        {
          From: { Email: 'hello@rayza.example', Name: 'Rayza Rentals' },
          To: [{ Email: 'thabo@example.com', Name: 'Thabo' }],
          Subject: 'Verify your email',
          TextPart: 'Open https://rayza.example/verify?token=abc',
          HTMLPart: '<p>Open the link</p>',
          CustomID: 'outbox-1',
        },
      ],
    });
    expect(provider.status()).toBe('ready');
  });

  it('treats a 2xx response with an error status as a rejected, non-retryable message', async () => {
    const { provider } = mailjet(() =>
      json({ Messages: [{ Status: 'error', Errors: [{ ErrorCode: 'mj-0013' }] }] }),
    );
    expect(await provider.send(message)).toEqual({
      ok: false,
      retryable: false,
      reason: 'rejected_mj-0013',
    });
    expect(provider.status()).toBe('failing');
  });

  it.each([
    [429, true],
    [500, true],
    [503, true],
    [401, true],
    [403, true],
    [400, false],
    [404, false],
  ])('classifies HTTP %i as retryable=%s', async (status, retryable) => {
    const { provider } = mailjet(() => json({ ErrorMessage: 'x' }, status));
    expect(await provider.send(message)).toEqual({
      ok: false,
      retryable,
      reason: `http_${status}`,
    });
  });

  it('treats network errors and unreadable responses as retryable', async () => {
    const down = mailjet(() => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    expect(await down.provider.send(message)).toEqual({
      ok: false,
      retryable: true,
      reason: 'network_error',
    });

    const garbled = mailjet(() => new Response('<html>', { status: 200 }));
    expect(await garbled.provider.send(message)).toEqual({
      ok: false,
      retryable: true,
      reason: 'invalid_response',
    });
  });

  it('recovers to ready after a success', async () => {
    let fail = true;
    const { provider } = mailjet(() =>
      fail ? json({}, 500) : json({ Messages: [{ Status: 'success' }] }),
    );
    await provider.send(message);
    expect(provider.status()).toBe('failing');
    fail = false;
    expect(await provider.send(message)).toEqual({ ok: true });
    expect(provider.status()).toBe('ready');
  });

  it('never logs the recipient, subject, body or credentials', async () => {
    const failing = mailjet(() => json({}, 500));
    await failing.provider.send(message);
    const rejected = mailjet(() =>
      json({ Messages: [{ Status: 'error', Errors: [{ ErrorCode: 'mj-1' }] }] }),
    );
    await rejected.provider.send(message);
    for (const text of [failing.logs.text(), rejected.logs.text()]) {
      expect(text).not.toContain('thabo');
      expect(text).not.toContain('Verify your email');
      expect(text).not.toContain('token=abc');
      expect(text).not.toContain('mj-private-key-value');
      expect(text).toContain('outbox-1');
    }
  });
});

describe('provider selection (Implementation Plan 7.3)', () => {
  const logger = createLogger({ level: 'error', write: () => undefined });

  it('uses Mailjet when configured', () => {
    expect(createEmailProvider({ config: loadConfig(MAIL_ENV), logger }).name).toBe('mailjet');
  });

  it('holds emails in production when Mailjet is not configured', async () => {
    const provider = createEmailProvider({ config: loadConfig({}), logger });
    expect(provider.name).toBe('not_configured');
    expect(provider.status()).toBe('not_configured');
    expect(await provider.send(message)).toEqual({
      ok: false,
      retryable: true,
      reason: 'not_configured',
    });
  });

  it('uses the console adapter only in development without Mailjet keys', () => {
    expect(
      createEmailProvider({ config: loadConfig({ NODE_ENV: 'development' }), logger }).name,
    ).toBe('console');
    expect(createEmailProvider({ config: loadConfig({ NODE_ENV: 'test' }), logger }).name).toBe(
      'not_configured',
    );
    expect(
      createEmailProvider({ config: loadConfig({ NODE_ENV: 'development', ...MAIL_ENV }), logger })
        .name,
    ).toBe('mailjet');
  });

  it('refuses to create the console adapter outside development', () => {
    expect(() => createConsoleEmailProvider('production')).toThrow('NODE_ENV=development');
    expect(() => createConsoleEmailProvider('test')).toThrow();
  });

  it('prints the email, including its link, in development', async () => {
    const printed: string[] = [];
    const provider = createConsoleEmailProvider('development', (text) => void printed.push(text));
    expect(await provider.send(message)).toEqual({ ok: true });
    expect(printed.join('\n')).toContain('https://rayza.example/verify?token=abc');
    expect(createNotConfiguredEmailProvider().name).toBe('not_configured');
  });
});
