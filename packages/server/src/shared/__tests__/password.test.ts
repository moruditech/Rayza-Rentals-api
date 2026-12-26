import { describe, expect, it } from 'vitest';
import { checkPassword, PASSWORD_MAX_LENGTH } from '../policies/password.js';

describe('password policy (D-04)', () => {
  it('accepts a password that meets every rule', () => {
    expect(checkPassword('Abcdef#12')).toEqual({ ok: true, failed: [] });
  });

  it('accepts spaces and other characters', () => {
    expect(checkPassword('My room 12 is #1').ok).toBe(true);
    expect(checkPassword('Pässwörd!99').ok).toBe(true);
  });

  it('rejects fewer than 8 characters', () => {
    expect(checkPassword('Ab#12xy').failed).toEqual(['min_length']);
  });

  it('rejects a missing uppercase letter', () => {
    expect(checkPassword('abcdef#12').failed).toEqual(['uppercase']);
  });

  it('rejects a missing lowercase letter', () => {
    expect(checkPassword('ABCDEF#12').failed).toEqual(['lowercase']);
  });

  it('rejects a missing special character', () => {
    expect(checkPassword('Abcdefg12').failed).toEqual(['special']);
  });

  it('does not count a space as a special character', () => {
    expect(checkPassword('Abcdef 12').failed).toEqual(['special']);
  });

  it('requires two digits, not one', () => {
    expect(checkPassword('Abcdef#1x').failed).toEqual(['digits']);
    expect(checkPassword('Abcdef#xx').failed).toEqual(['digits']);
  });

  it('reports every failed rule', () => {
    expect(checkPassword('abc').failed).toEqual(['min_length', 'uppercase', 'special', 'digits']);
  });

  it('allows at least 64 characters and rejects above the maximum', () => {
    const base = 'Ab#12';
    expect(checkPassword(base + 'x'.repeat(64 - base.length)).ok).toBe(true);
    expect(checkPassword(base + 'x'.repeat(PASSWORD_MAX_LENGTH - base.length)).ok).toBe(true);
    expect(checkPassword(base + 'x'.repeat(PASSWORD_MAX_LENGTH - base.length + 1)).failed).toEqual([
      'max_length',
    ]);
  });
});
