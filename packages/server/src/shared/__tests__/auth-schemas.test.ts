import { describe, expect, it } from 'vitest';
import {
  adminLoginSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  codeSchema,
  updateAccountSchema,
} from '../schemas/index.js';

const valid = {
  fullName: ' Thabo Mokoena ',
  mobile: '082 123 4567',
  email: 'Thabo@Example.com',
  password: 'Abcdef#12',
  acceptTerms: true as const,
};

describe('registration (D-04, D-05, NFR-L2)', () => {
  it('normalises name, mobile and email', () => {
    expect(registerSchema.parse(valid)).toEqual({
      fullName: 'Thabo Mokoena',
      mobile: '+27821234567',
      email: 'thabo@example.com',
      password: 'Abcdef#12',
      acceptTerms: true,
    });
  });

  it('accepts a separate WhatsApp number', () => {
    expect(registerSchema.parse({ ...valid, whatsappNumber: '072 555 0199' }).whatsappNumber).toBe(
      '+27725550199',
    );
  });

  it('requires acceptance of the terms', () => {
    for (const acceptTerms of [false, undefined, 'yes']) {
      const result = registerSchema.safeParse({ ...valid, acceptTerms });
      expect(result.success).toBe(false);
    }
    const result = registerSchema.safeParse({ ...valid, acceptTerms: false });
    expect(result.error?.issues[0]?.message).toContain('accept the terms of use');
  });

  it('applies the password policy and mobile format', () => {
    expect(registerSchema.safeParse({ ...valid, password: 'weak' }).success).toBe(false);
    expect(registerSchema.safeParse({ ...valid, mobile: '12345' }).success).toBe(false);
  });
});

describe('other auth inputs', () => {
  it('login accepts any non-empty password and defaults keepSignedIn to false', () => {
    expect(loginSchema.parse({ identifier: ' thabo@example.com ', password: 'x' })).toEqual({
      identifier: 'thabo@example.com',
      password: 'x',
      keepSignedIn: false,
    });
    expect(loginSchema.safeParse({ identifier: '', password: 'x' }).success).toBe(false);
    expect(loginSchema.safeParse({ identifier: 'a', password: '' }).success).toBe(false);
  });

  it('reset requires a link-shaped token and a policy-compliant password', () => {
    const token = 'A'.repeat(43);
    expect(resetPasswordSchema.safeParse({ token, password: 'Abcdef#12' }).success).toBe(true);
    expect(resetPasswordSchema.safeParse({ token: 'short', password: 'Abcdef#12' }).success).toBe(
      false,
    );
    expect(
      resetPasswordSchema.safeParse({ token: `${token}!`, password: 'Abcdef#12' }).success,
    ).toBe(false);
    expect(resetPasswordSchema.safeParse({ token, password: 'weak' }).success).toBe(false);
  });

  it('forgot password takes one identifier', () => {
    expect(forgotPasswordSchema.safeParse({ identifier: '0821234567' }).success).toBe(true);
  });

  it('admin login normalises the email', () => {
    expect(adminLoginSchema.parse({ email: ' Admin@Example.com', password: 'x' }).email).toBe(
      'admin@example.com',
    );
  });

  it('emailed code is exactly six digits', () => {
    expect(codeSchema.parse({ challenge: 'a'.repeat(32), code: ' 123456 ' }).code).toBe('123456');
    for (const code of ['12345', '1234567', 'abcdef', '12 3456']) {
      expect(codeSchema.safeParse({ challenge: 'a'.repeat(32), code }).success, code).toBe(false);
    }
  });

  it('account update needs at least one field, and null removes the WhatsApp number', () => {
    expect(updateAccountSchema.safeParse({}).success).toBe(false);
    expect(updateAccountSchema.parse({ whatsappNumber: null })).toEqual({ whatsappNumber: null });
    expect(updateAccountSchema.parse({ mobile: '082 123 4567' })).toEqual({
      mobile: '+27821234567',
    });
    expect(updateAccountSchema.safeParse({ email: 'x@y.co' }).success).toBe(false); // an email change is not an allowed update
    expect(updateAccountSchema.parse({ fullName: 'Thabo M', email: 'x@y.co' })).toEqual({
      fullName: 'Thabo M',
    });
  });
});
