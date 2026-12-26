import { describe, expect, it } from 'vitest';
import { emailSchema, passwordSchema, personNameSchema, saMobileSchema } from '../schemas/index.js';
import {
  LISTING_STATUSES,
  LISTING_TERMS,
  PUBLIC_TIERS,
  VERIFICATION_TIERS,
} from '../enums/index.js';

describe('shared zod schemas', () => {
  it('normalises a valid email', () => {
    expect(emailSchema.parse('  Lerato@Example.com ')).toBe('lerato@example.com');
  });

  it('rejects an invalid email', () => {
    expect(emailSchema.safeParse('not-an-email').success).toBe(false);
    expect(emailSchema.safeParse(`${'a'.repeat(250)}@x.co`).success).toBe(false);
  });

  it('converts a mobile number to E.164', () => {
    expect(saMobileSchema.parse('082 123 4567')).toBe('+27821234567');
  });

  it('rejects an invalid mobile number with a plain-English message', () => {
    const result = saMobileSchema.safeParse('12345');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('South African mobile number');
  });

  it('trims names and enforces length', () => {
    expect(personNameSchema.parse('  Thabo Mokoena ')).toBe('Thabo Mokoena');
    expect(personNameSchema.safeParse('A').success).toBe(false);
    expect(personNameSchema.safeParse('x'.repeat(101)).success).toBe(false);
  });

  it('reports one issue per failed password rule and never alters the value', () => {
    expect(passwordSchema.parse(' Abcdef#12 ')).toBe(' Abcdef#12 ');
    const result = passwordSchema.safeParse('abc');
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toHaveLength(4);
  });
});

describe('enumerations', () => {
  it('has the nine listing statuses from SDD 6.1', () => {
    expect(LISTING_STATUSES).toHaveLength(9);
  });

  it('allows only Documents checked and Visited tiers to be public (D-01)', () => {
    expect(VERIFICATION_TIERS).toContain('registered');
    expect(PUBLIC_TIERS).toEqual(['documents_checked', 'visited']);
  });

  it('has the four flexible terms from FR-L3', () => {
    expect([...LISTING_TERMS]).toEqual([
      'monthToMonth',
      'weeklyPaymentAccepted',
      'noPayslipRequired',
      'shortStayAccepted',
    ]);
  });
});
