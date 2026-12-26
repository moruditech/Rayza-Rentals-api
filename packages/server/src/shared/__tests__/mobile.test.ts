import { describe, expect, it } from 'vitest';
import { isSaMobileE164, normaliseSaMobile, SA_MOBILE_E164_PATTERN } from '../policies/mobile.js';

describe('South African mobile numbers', () => {
  it.each([
    ['0821234567', '+27821234567'],
    ['082 123 4567', '+27821234567'],
    ['082-123-4567', '+27821234567'],
    ['+27 82 123 4567', '+27821234567'],
    ['+27821234567', '+27821234567'],
    ['27821234567', '+27821234567'],
    ['0027821234567', '+27821234567'],
    ['(072) 555 0199', '+27725550199'],
    ['0611234567', '+27611234567'],
  ])('normalises %s', (input, expected) => {
    expect(normaliseSaMobile(input)).toBe(expected);
  });

  it.each([
    '',
    '0121234567',
    '0511234567',
    '082123456',
    '08212345678',
    '+2782123456',
    '+44 7700 900123',
    'abc',
    '082 123 45a7',
    '+270821234567',
  ])('rejects %s', (input) => {
    expect(normaliseSaMobile(input)).toBeNull();
  });

  it('matches the E.164 pattern from the design', () => {
    expect(SA_MOBILE_E164_PATTERN.source).toBe('^\\+27[6-8]\\d{8}$');
    expect(isSaMobileE164('+27821234567')).toBe(true);
    expect(isSaMobileE164('+27121234567')).toBe(false);
    expect(isSaMobileE164('0821234567')).toBe(false);
  });
});
