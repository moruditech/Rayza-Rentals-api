import { createHmac } from 'node:crypto';
import { AppError, nameWords } from '../../shared/index.js';

const MIN_PREFIX = 3;
const MAX_PREFIX = 6;
/** Tokens are cut to 8 bytes on purpose, so unrelated names collide and leak less (8.5). */
const TOKEN_BYTES = 8;
/** Searches need at least three letters (Implementation Plan 8.5). */
export const MIN_QUERY_LETTERS = 3;

export interface NameQuery {
  /** Records must contain all of these tokens. */
  readonly tokens: Buffer[];
  /** The normalised query words, for the decrypt-and-filter step. */
  readonly words: string[];
}

/**
 * Partial name search without storing names in clear (Implementation Plan 8.5).
 * Only the admin search may use it. Only a module's infra/ repository may use this class.
 */
export class NameTokenIndex {
  /** @param key 32 bytes, or null when CRYPTO_NAME_INDEX_KEY is not configured */
  constructor(private readonly key: Buffer | null) {}

  get available(): boolean {
    return this.key !== null;
  }

  /**
   * Tokens stored with a record when its name is written: for every word, the full word and every
   * prefix of 3 to 6 letters ("thabo" gives tha, thab, thabo).
   */
  tokensForWrite(name: string): Buffer[] {
    const unique = new Map<string, Buffer>();
    for (const word of nameWords(name)) {
      const parts = new Set<string>([word]);
      for (let length = MIN_PREFIX; length <= Math.min(MAX_PREFIX, word.length - 1); length += 1) {
        parts.add(word.slice(0, length));
      }
      for (const part of parts) {
        const token = this.token(part);
        unique.set(token.toString('hex'), token);
      }
    }
    return [...unique.values()];
  }

  /**
   * Tokens for a search. A word of up to 6 letters becomes one token. A longer word uses its
   * 6-letter prefix plus the full-word token. Words shorter than 3 letters have no token and are
   * applied only in the filter step. Returns null if the query is too short to search.
   */
  queryFor(query: string): NameQuery | null {
    const words = nameWords(query);
    if (words.join('').length < MIN_QUERY_LETTERS) return null;

    const unique = new Map<string, Buffer>();
    for (const word of words) {
      if (word.length < MIN_PREFIX) continue;
      const parts = word.length <= MAX_PREFIX ? [word] : [word.slice(0, MAX_PREFIX), word];
      for (const part of parts) {
        const token = this.token(part);
        unique.set(token.toString('hex'), token);
      }
    }
    return unique.size === 0 ? null : { tokens: [...unique.values()], words };
  }

  private token(part: string): Buffer {
    if (this.key === null) throw new AppError('FEATURE_UNAVAILABLE');
    return createHmac('sha256', this.key)
      .update(`name:${part}`, 'utf8')
      .digest()
      .subarray(0, TOKEN_BYTES);
  }
}

/**
 * The filter step: true if every query word is the start of some word in the real name.
 * This removes the false matches that token truncation allows.
 */
export function nameMatchesQuery(name: string, queryWords: readonly string[]): boolean {
  const nameParts = nameWords(name);
  return queryWords.every((queryWord) => nameParts.some((part) => part.startsWith(queryWord)));
}
