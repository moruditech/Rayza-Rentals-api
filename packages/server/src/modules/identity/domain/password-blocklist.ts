import { nameWords } from '../../../shared/index.js';
import { COMMON_PASSWORDS_TEXT } from './password-blocklist-data.js';

/**
 * Blocklist of common and leaked passwords (D-10), applied in addition to the composition rules of D-04.
 * Candidates are normalised so that "P@ssw0rd!2024" is recognised as "password".
 */

const LEET: Record<string, string> = {
  '@': 'a',
  '4': 'a',
  '0': 'o',
  '1': 'i',
  '!': 'i',
  '3': 'e',
  $: 's',
  '5': 's',
  '7': 't',
};

/** Lowercase, swap common look-alike characters for letters, drop everything that is not a letter or digit. */
export function normalisePassword(password: string): string {
  return password
    .toLowerCase()
    .replace(/[@4013$57!]/g, (char) => LEET[char] ?? char)
    .replace(/[^a-z0-9]/g, '');
}

const blocked = new Set(
  COMMON_PASSWORDS_TEXT.split('\n')
    .map(normalisePassword)
    .filter((entry) => entry.length >= 6),
);

/** Personal details the password must not contain (NIST SP 800-63B: context-specific words). */
export interface PasswordContext {
  readonly email?: string | undefined;
  readonly mobile?: string | undefined;
  readonly fullName?: string | undefined;
}

export type PasswordProblem = 'common' | 'personal';

const PROBLEM_MESSAGES: Record<PasswordProblem, string> = {
  common: 'That password is too common. Choose a different one.',
  personal: 'Your password should not contain your name, email address or phone number.',
};

export function passwordProblemMessage(problem: PasswordProblem): string {
  return PROBLEM_MESSAGES[problem];
}

function isCommon(password: string): boolean {
  if (blocked.has(normalisePassword(password))) return true;
  // A common word with digits or symbols added at the end ("welcome#2024", "password12!") is just as weak.
  const withoutTrailing = normalisePassword(password.toLowerCase().replace(/[^a-z]+$/, ''));
  return withoutTrailing.length >= 6 && blocked.has(withoutTrailing);
}

function containsPersonalDetail(password: string, context: PasswordContext): boolean {
  const normalised = password.toLowerCase().replace(/[^a-z0-9]/g, '');
  const needles: string[] = [];
  const local = context.email
    ?.split('@')[0]
    ?.toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (local !== undefined && local.length >= 4) needles.push(local);
  const digits = context.mobile?.replace(/\D/g, '');
  if (digits !== undefined && digits.length >= 9) needles.push(digits.slice(-9));
  for (const word of nameWords(context.fullName ?? '')) {
    if (word.length >= 4) needles.push(word);
  }
  return needles.some((needle) => normalised.includes(needle));
}

/** Returns what is wrong with the password, or null if it passes. Composition rules are checked separately (shared). */
export function checkPasswordAgainstBlocklist(
  password: string,
  context: PasswordContext = {},
): PasswordProblem | null {
  if (isCommon(password)) return 'common';
  if (containsPersonalDetail(password, context)) return 'personal';
  return null;
}

/** Number of normalised entries, for tests. */
export const BLOCKLIST_SIZE = blocked.size;
