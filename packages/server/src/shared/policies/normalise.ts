/**
 * Normalisation rules used identically on server and web.
 */

/**
 * Email rule (SDD 4.1): one documented rule, applied at registration, login and reset.
 * Trim surrounding whitespace and lowercase. No provider-specific rewriting.
 */
export function normaliseEmail(input: string): string {
  return input.trim().toLowerCase();
}

/**
 * Name rule (Implementation Plan 8.5, step 1):
 * lowercase, strip accents, strip punctuation, split into words.
 * Letters and digits are kept; every other character separates words.
 */
export function nameWords(input: string): string[] {
  return input
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((word) => word.length > 0);
}

/** The normalised words joined by single spaces. */
export function normaliseName(input: string): string {
  return nameWords(input).join(' ');
}
