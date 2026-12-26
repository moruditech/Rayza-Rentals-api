/**
 * Password policy (D-04), composition rules only.
 * The blocklist of common and leaked passwords (D-10) is applied on the server.
 *
 * Rules: minimum 8 characters, at least one uppercase letter, one lowercase letter,
 * one special character and two digits. All characters and spaces are accepted.
 * The maximum length is 128, which is above the 64 characters required by SDD 4.3.
 *
 * "Special character" means any character that is not a letter, a digit, whitespace
 * or a combining mark. Whitespace is accepted but does not count as special.
 * Assumption: this reading is not spelled out in the documents.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_MIN_DIGITS = 2;

export const PASSWORD_RULES = [
  'min_length',
  'max_length',
  'uppercase',
  'lowercase',
  'special',
  'digits',
] as const;
export type PasswordRule = (typeof PASSWORD_RULES)[number];

export const PASSWORD_RULE_MESSAGES: Record<PasswordRule, string> = {
  min_length: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
  max_length: `Use no more than ${PASSWORD_MAX_LENGTH} characters.`,
  uppercase: 'Include at least one capital letter.',
  lowercase: 'Include at least one small letter.',
  special: 'Include at least one special character, such as ! or #.',
  digits: `Include at least ${PASSWORD_MIN_DIGITS} digits.`,
};

export interface PasswordCheck {
  ok: boolean;
  failed: PasswordRule[];
}

export function checkPassword(password: string): PasswordCheck {
  const failed: PasswordRule[] = [];
  const length = [...password].length;

  if (length < PASSWORD_MIN_LENGTH) failed.push('min_length');
  if (length > PASSWORD_MAX_LENGTH) failed.push('max_length');
  if (!/\p{Lu}/u.test(password)) failed.push('uppercase');
  if (!/\p{Ll}/u.test(password)) failed.push('lowercase');
  if (!/[^\p{L}\p{N}\p{M}\s]/u.test(password)) failed.push('special');
  if ((password.match(/[0-9]/g) ?? []).length < PASSWORD_MIN_DIGITS) failed.push('digits');

  return { ok: failed.length === 0, failed };
}
