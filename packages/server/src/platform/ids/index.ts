import { randomBytes, randomInt } from 'node:crypto';
import { nameWords } from '../../shared/index.js';

/** Injectable randomness for identifiers and slugs. */
export interface IdGenerator {
  /** 128 random bits, base64url (22 characters). For request IDs and record identifiers. */
  randomId(): string;
  /** A URL slug: the text in lowercase words joined by hyphens, plus a random suffix. */
  slug(text: string): string;
}

const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const SLUG_SUFFIX_LENGTH = 6;
const SLUG_MAX_WORDS = 8;

function randomSuffix(length: number): string {
  let suffix = '';
  for (let i = 0; i < length; i += 1) suffix += SLUG_ALPHABET[randomInt(SLUG_ALPHABET.length)];
  return suffix;
}

export const systemIds: IdGenerator = {
  randomId: () => randomBytes(16).toString('base64url'),
  slug: (text) => {
    const words = nameWords(text).slice(0, SLUG_MAX_WORDS);
    return [...words, randomSuffix(SLUG_SUFFIX_LENGTH)].join('-');
  },
};
