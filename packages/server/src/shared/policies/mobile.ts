/**
 * South African mobile numbers (D-05, SDD 4.1).
 * Stored form is E.164: +27 followed by nine digits, the first being 6, 7 or 8.
 * Numbers are not machine-verified.
 */

export const SA_MOBILE_E164_PATTERN = /^\+27[6-8]\d{8}$/;

export function isSaMobileE164(value: string): boolean {
  return SA_MOBILE_E164_PATTERN.test(value);
}

/**
 * Converts common ways of writing a South African mobile number to E.164.
 * Accepts 0821234567, 082 123 4567, +27 82 123 4567, 27821234567 and 0027821234567.
 * Returns null when the input is not a valid South African mobile number.
 */
export function normaliseSaMobile(input: string): string | null {
  const stripped = input.replace(/[\s\-().]/g, '');
  let national: string;

  if (/^\+27\d+$/.test(stripped)) {
    national = stripped.slice(3);
  } else if (/^0027\d+$/.test(stripped)) {
    national = stripped.slice(4);
  } else if (/^27\d+$/.test(stripped)) {
    national = stripped.slice(2);
  } else if (/^0\d+$/.test(stripped)) {
    national = stripped.slice(1);
  } else {
    return null;
  }

  const e164 = `+27${national}`;
  return isSaMobileE164(e164) ? e164 : null;
}
