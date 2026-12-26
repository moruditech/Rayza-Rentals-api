import { describe, expect, it } from 'vitest';
import {
  delaySecondsFor,
  ipFailuresToAccountEquivalent,
  remainingDelayMs,
} from '../domain/login-throttle.js';
import { parseIdentifier } from '../domain/identifier.js';
import {
  BLOCKLIST_SIZE,
  checkPasswordAgainstBlocklist,
  normalisePassword,
} from '../domain/password-blocklist.js';

describe('sign-in delays (no lockout)', () => {
  it('allows the first few attempts, then slows down, up to 15 minutes', () => {
    const delays = [0, 1, 2, 3, 4, 5, 6, 7, 8, 20, 1000].map(delaySecondsFor);
    expect(delays).toEqual([0, 0, 0, 0, 5, 15, 60, 300, 900, 900, 900]);
  });

  it('never locks an account: the delay is capped and old failures are forgotten', () => {
    expect(delaySecondsFor(1_000_000)).toBe(900);
    const now = new Date('2026-12-10T08:00:00Z');
    const state = { failures: 50, lastFailureAt: new Date('2026-12-10T06:59:00Z') };
    expect(remainingDelayMs(state, now)).toBe(0);
  });

  it('counts down the remaining delay from the last failure', () => {
    const state = { failures: 5, lastFailureAt: new Date('2026-12-10T08:00:00Z') }; // 15 s after 5 failures
    expect(remainingDelayMs(state, new Date('2026-12-10T08:00:00Z'))).toBe(15_000);
    expect(remainingDelayMs(state, new Date('2026-12-10T08:00:10Z'))).toBe(5_000);
    expect(remainingDelayMs(state, new Date('2026-12-10T08:00:15Z'))).toBe(0);
    expect(remainingDelayMs(null, new Date())).toBe(0);
  });

  it('lets a shared network address fail four times as often before it slows', () => {
    expect(ipFailuresToAccountEquivalent(3)).toBe(0);
    expect(ipFailuresToAccountEquivalent(16)).toBe(4);
    const state = { failures: 16, lastFailureAt: new Date('2026-12-10T08:00:00Z') };
    expect(
      remainingDelayMs(state, new Date('2026-12-10T08:00:00Z'), ipFailuresToAccountEquivalent(16)),
    ).toBe(5_000);
  });
});

describe('identifier', () => {
  it('recognises an email address, normalised', () => {
    expect(parseIdentifier('  Thabo@Example.COM ')).toEqual({
      kind: 'email',
      value: 'thabo@example.com',
    });
  });

  it('recognises a South African mobile number in any common form', () => {
    for (const input of ['0821234567', '082 123 4567', '+27821234567', '27821234567']) {
      expect(parseIdentifier(input)).toEqual({ kind: 'mobile', value: '+27821234567' });
    }
  });

  it('rejects anything else', () => {
    for (const input of ['', 'thabo', 'not@valid', '12345', '+44 7700 900123'])
      expect(parseIdentifier(input)).toBeNull();
  });
});

describe('password blocklist (D-10)', () => {
  it('has a large list', () => {
    expect(BLOCKLIST_SIZE).toBeGreaterThan(5000);
  });

  it('normalises look-alike characters', () => {
    expect(normalisePassword('P@ssw0rd!')).toBe('passwordi');
    expect(normalisePassword('Qwerty#12')).toBe('qwertyi2');
  });

  it.each([
    'Password12!',
    'P@ssw0rd#12',
    'Welcome#2024',
    'Qwerty123!',
    'Iloveyou#12',
    'Football#99',
    'Monkey#1234',
  ])('blocks the common password %s even though it meets the composition rules', (password) => {
    expect(checkPasswordAgainstBlocklist(password)).toBe('common');
  });

  it.each(['Kg8#vTq2xLw', 'Blue-Tractor 42 Moon', 'Zq#91mXr7!pk'])('allows %s', (password) => {
    expect(checkPasswordAgainstBlocklist(password)).toBeNull();
  });

  it('blocks a password that contains the person\u2019s own details', () => {
    const context = {
      email: 'thabo.mokoena@example.com',
      mobile: '+27821234567',
      fullName: 'Thabo Mokoena',
    };
    expect(checkPasswordAgainstBlocklist('Mokoena#Zx91', context)).toBe('personal');
    expect(checkPasswordAgainstBlocklist('Zx#thabo.mokoena9', context)).toBe('personal');
    expect(checkPasswordAgainstBlocklist('Zx#821234567#Qw', context)).toBe('personal');
    expect(checkPasswordAgainstBlocklist('Kg8#vTq2xLw', context)).toBeNull();
  });

  it('ignores very short name parts and email names', () => {
    expect(
      checkPasswordAgainstBlocklist('Kg8#Li#vTq2xLw', {
        fullName: 'Li Wu',
        email: 'li@example.com',
      }),
    ).toBeNull();
  });
});
