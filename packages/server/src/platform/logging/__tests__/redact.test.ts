import { describe, expect, it } from 'vitest';
import { captureLogs } from '../../../test-support/log-capture.js';
import { createLogger, createRedactor, maskEmail, REDACTED, safePath } from '../index.js';

describe('redactor', () => {
  const redactor = createRedactor([
    'S3cretPassw0rd',
    'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG=',
  ]);

  it('masks email addresses in text', () => {
    expect(redactor.text('Sent to thabo.mokoena@example.com today')).toBe(
      'Sent to t***@example.com today',
    );
  });

  it('removes known secret values wherever they appear', () => {
    expect(redactor.text('connect mongodb://app:S3cretPassw0rd@host failed')).toBe(
      `connect mongodb://app:${REDACTED}@host failed`,
    );
  });

  it('removes token query parameters', () => {
    expect(redactor.text('GET /reset?token=abc123XYZ&x=1')).toBe(
      `GET /reset?token=${REDACTED}&x=1`,
    );
  });

  it('redacts sensitive keys and personal keys, and masks email keys', () => {
    const result = redactor.value({
      password: 'Abcdef#12',
      resetToken: 'x',
      resetLink: 'https://x/y',
      authorization: 'Bearer abc',
      mongodbUri: 'mongodb://x',
      fullName: 'Thabo Mokoena',
      mobile: '+27821234567',
      exactAddress: '12 Main Street',
      email: 'thabo@example.com',
      listingId: 'abc',
      nested: { sessionId: 's', count: 3 },
    });
    expect(result).toEqual({
      password: REDACTED,
      resetToken: REDACTED,
      resetLink: REDACTED,
      authorization: REDACTED,
      mongodbUri: REDACTED,
      fullName: REDACTED,
      mobile: REDACTED,
      exactAddress: REDACTED,
      email: 't***@example.com',
      listingId: 'abc',
      nested: { sessionId: REDACTED, count: 3 },
    });
  });

  it('serialises errors with redacted text and keeps the cause', () => {
    const error = new Error('Login failed for thabo@example.com using S3cretPassw0rd', {
      cause: new Error('inner S3cretPassw0rd'),
    });
    const result = JSON.stringify(redactor.value({ error }));
    expect(result).not.toContain('S3cretPassw0rd');
    expect(result).not.toContain('thabo@example.com');
    expect(result).toContain('t***@example.com');
    expect(result).toContain('inner');
  });

  it('handles circular structures, binary data and deep nesting', () => {
    const circular: Record<string, unknown> = { id: 1 };
    circular['self'] = circular;
    expect(redactor.value(circular)).toEqual({ id: 1, self: '[circular]' });
    expect(redactor.value({ data: Buffer.alloc(16) })).toEqual({ data: '[binary 16 bytes]' });
    let deep: unknown = 'end';
    for (let i = 0; i < 10; i += 1) deep = { level: deep };
    expect(JSON.stringify(redactor.value(deep))).toContain('[max depth]');
  });
});

describe('maskEmail and safePath', () => {
  it('masks the local part and keeps the domain', () => {
    expect(maskEmail('a@b.co')).toBe('a***@b.co');
    expect(maskEmail('not-an-email')).toBe(REDACTED);
  });

  it('removes the query string and token-like path segments', () => {
    expect(safePath('/api/availability/Abcdefghijklmnopqrstuv_-12345?x=1')).toBe(
      '/api/availability/:redacted',
    );
    expect(safePath('/rooms/small-room-12345?utm=1')).toBe('/rooms/small-room-12345');
  });
});

describe('logger', () => {
  it('writes JSON lines and respects the level', () => {
    const capture = captureLogs();
    const logger = createLogger({
      level: 'warn',
      write: capture.write,
      now: () => new Date('2026-12-10T08:00:00.000Z'),
    });
    logger.info('hidden');
    logger.warn('shown', { setting: 'APP_URL' });
    expect(capture.lines()).toEqual([
      { time: '2026-12-10T08:00:00.000Z', level: 'warn', msg: 'shown', setting: 'APP_URL' },
    ]);
  });

  it('adds child bindings and redacts messages and fields', () => {
    const capture = captureLogs();
    const logger = createLogger({
      level: 'debug',
      write: capture.write,
      redactor: createRedactor(['S3cretPassw0rd']),
    });
    logger.child({ module: 'identity' }).error('Failed for a@example.com with S3cretPassw0rd', {
      password: 'S3cretPassw0rd',
      email: 'a@example.com',
    });
    const [line] = capture.lines();
    expect(line).toMatchObject({
      module: 'identity',
      password: REDACTED,
      email: 'a***@example.com',
    });
    expect(capture.text()).not.toContain('S3cretPassw0rd');
    expect(capture.text()).not.toContain('a@example.com');
  });
});
