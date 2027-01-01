import { describe, expect, it } from 'vitest';
import {
  isLinkExpired,
  MAX_ATTEMPTS,
  remainingToday,
  retryDelayMs,
} from '../domain/outbox-rules.js';
import {
  renderTemplate,
  TEMPLATE_NAMES,
  templateNeedsLink,
  templatePriority,
} from '../domain/templates.js';

const context = { appUrl: 'https://rayza.example', recipientName: 'Thabo' as string | undefined };

describe('email templates', () => {
  it('builds each link from APP_URL, with the token encoded', () => {
    const verify = renderTemplate('email_verification', { token: 'abc_DEF-123' }, context);
    expect(verify.text).toContain('https://rayza.example/verify-email?token=abc_DEF-123');
    expect(verify.html).toContain('href="https://rayza.example/verify-email?token=abc_DEF-123"');

    const reset = renderTemplate('password_reset', { token: 'a b&c' }, context);
    expect(reset.text).toContain('https://rayza.example/reset-password?token=a%20b%26c');

    const change = renderTemplate('admin_email_change', { token: 'tok' }, context);
    expect(change.text).toContain('https://rayza.example/verify-email?token=tok');
  });

  it('gives each email a plain subject, a greeting and a text and HTML body', () => {
    for (const name of TEMPLATE_NAMES) {
      const url = 'https://rayza.example/page';
      const data = { token: 'tok', code: '123456', url, unsubscribeUrl: url };
      const email = renderTemplate(name, data, context);
      expect(email.subject.length).toBeGreaterThan(5);
      expect(email.text).toContain('Hello Thabo,');
      if (name === 'login_code') expect(email.text).toContain('123456');
      else expect(email.html).toContain('<a href=');
    }
  });

  it('greets without a name when none is known', () => {
    expect(
      renderTemplate('password_reset', { token: 't' }, { ...context, recipientName: undefined })
        .text,
    ).toMatch(/^Hello,/);
  });

  it('escapes HTML in names', () => {
    const email = renderTemplate(
      'password_reset',
      { token: 't' },
      { ...context, recipientName: '<script>x</script> & "Co"' },
    );
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
    expect(email.html).toContain('&amp;');
  });

  it('puts account emails in priority 1 and needs a link for each', () => {
    for (const name of ['email_verification', 'password_reset', 'admin_email_change'] as const) {
      expect(templatePriority(name)).toBe(1);
      expect(templateNeedsLink(name)).toBe(true);
    }
  });

  it('puts listing decisions in priority 2, with a link to the dashboard', () => {
    const decisions = TEMPLATE_NAMES.filter((name) => name.startsWith('listing_'));
    expect(decisions).toHaveLength(8); // four review outcomes, three moderation outcomes, a lifted suspension
    for (const name of decisions) {
      expect(templatePriority(name)).toBe(2);
      expect(templateNeedsLink(name)).toBe(true);
    }
  });
});

describe('outbox rules', () => {
  it('retries with increasing delays that stop growing', () => {
    const delays = [1, 2, 3, 4, 5, 6, 10].map(retryDelayMs);
    expect(delays[0]).toBe(60_000);
    for (let i = 1; i < 5; i += 1) expect(delays[i]).toBeGreaterThan(delays[i - 1] ?? 0);
    expect(delays[5]).toBe(delays[4]);
    expect(MAX_ATTEMPTS).toBeGreaterThan(1);
  });

  it('treats a link as expired at its expiry time, and no expiry as never', () => {
    const now = new Date('2026-12-10T08:00:00Z');
    expect(isLinkExpired(undefined, now)).toBe(false);
    expect(isLinkExpired(new Date('2026-12-10T08:00:01Z'), now)).toBe(false);
    expect(isLinkExpired(new Date('2026-12-10T08:00:00Z'), now)).toBe(true);
  });

  it('works out the remaining daily allowance', () => {
    expect(remainingToday(200, 150)).toBe(50);
    expect(remainingToday(200, 200)).toBe(0);
    expect(remainingToday(200, 250)).toBe(0);
  });
});
