import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../config/index.js';
import { BlindIndex, MIN_QUERY_LETTERS, NameTokenIndex, nameMatchesQuery } from '../ciphers.js';
import { BLIND_KEY, NAME_KEY } from '../../../test-support/crypto-env.js';

const blind = new BlindIndex(Buffer.from(BLIND_KEY, 'base64'));
const names = new NameTokenIndex(Buffer.from(NAME_KEY, 'base64'));

describe('BlindIndex (exact email and mobile lookups)', () => {
  it('is stable: the same value always gives the same index', () => {
    expect(blind.email('thabo@example.com').equals(blind.email('thabo@example.com'))).toBe(true);
    expect(blind.mobile('+27821234567').equals(blind.mobile('+27821234567'))).toBe(true);
    expect(blind.email('thabo@example.com')).toHaveLength(32);
  });

  it('normalises email before hashing (SDD 4.1)', () => {
    expect(blind.email('  Thabo@Example.COM ').equals(blind.email('thabo@example.com'))).toBe(true);
  });

  it('separates different values', () => {
    expect(blind.email('a@example.com').equals(blind.email('b@example.com'))).toBe(false);
    expect(blind.mobile('+27821234567').equals(blind.mobile('+27821234568'))).toBe(false);
  });

  it('depends on the key', () => {
    const other = new BlindIndex(Buffer.alloc(32, 99));
    expect(other.email('a@example.com').equals(blind.email('a@example.com'))).toBe(false);
  });

  it('is HMAC-SHA256 of the normalised value (known answer, computed independently)', () => {
    const key = Buffer.alloc(32, 1);
    const fixed = new BlindIndex(key);
    expect(fixed.email('A@Example.com ').toString('hex')).toBe(
      createHmac('sha256', key).update('a@example.com').digest('hex'),
    );
    expect(fixed.mobile('+27821234567').toString('hex')).toBe(
      createHmac('sha256', key).update('+27821234567').digest('hex'),
    );
  });

  it('requires E.164 for mobile numbers', () => {
    expect(() => blind.mobile('0821234567')).toThrow(RangeError);
  });

  it('returns 503 FEATURE_UNAVAILABLE without a key (D-23)', () => {
    const none = new BlindIndex(loadConfig({}).blindIndexKey);
    expect(none.available).toBe(false);
    expect(() => none.email('a@example.com')).toThrowError(
      expect.objectContaining({ code: 'FEATURE_UNAVAILABLE' }) as Error,
    );
  });
});

describe('NameTokenIndex (admin partial name search)', () => {
  const hex = (tokens: Buffer[]) => new Set(tokens.map((token) => token.toString('hex')));

  it('creates the full word and 3 to 6 letter prefixes for each word', () => {
    const tokens = names.tokensForWrite('Thabo Mokoena');
    // thabo: tha, thab, thabo (3 tokens). mokoena: mok, moko, mokoe, mokoen, mokoena (5 tokens).
    expect(tokens).toHaveLength(8);
    for (const token of tokens) expect(token).toHaveLength(8);
  });

  it('is not case or accent sensitive', () => {
    expect(hex(names.tokensForWrite('JOSÉ  Müller'))).toEqual(
      hex(names.tokensForWrite('jose muller')),
    );
  });

  it('finds a record from a prefix, a full word, or several words', () => {
    const stored = hex(names.tokensForWrite('Thabo Mokoena'));
    for (const query of ['tha', 'thabo', 'moko', 'mokoena', 'thabo moko', 'moko thab']) {
      const q = names.queryFor(query);
      expect(q, query).not.toBeNull();
      expect(
        q?.tokens.every((token) => stored.has(token.toString('hex'))),
        query,
      ).toBe(true);
    }
  });

  it('does not match a different name', () => {
    const stored = hex(names.tokensForWrite('Thabo Mokoena'));
    const q = names.queryFor('lerato');
    expect(q?.tokens.some((token) => stored.has(token.toString('hex')))).toBe(false);
  });

  it('uses the 6-letter prefix plus the full word for long query words', () => {
    expect(names.queryFor('mokoena')?.tokens).toHaveLength(2);
    expect(names.queryFor('mokoen')?.tokens).toHaveLength(1);
  });

  it('refuses queries that are too short to search', () => {
    expect(MIN_QUERY_LETTERS).toBe(3);
    expect(names.queryFor('ab')).toBeNull();
    expect(names.queryFor('a b')).toBeNull();
    expect(names.queryFor('  ')).toBeNull();
  });

  it('keeps short words for the filter step only', () => {
    const q = names.queryFor('li mokoena');
    expect(q?.words).toEqual(['li', 'mokoena']);
    expect(q?.tokens).toHaveLength(2);
  });

  it('depends on its own key', () => {
    const other = new NameTokenIndex(Buffer.alloc(32, 5));
    expect(hex(other.tokensForWrite('Thabo'))).not.toEqual(hex(names.tokensForWrite('Thabo')));
  });

  it('returns 503 FEATURE_UNAVAILABLE without a key (D-23)', () => {
    const none = new NameTokenIndex(null);
    expect(() => none.tokensForWrite('Thabo')).toThrowError(
      expect.objectContaining({ code: 'FEATURE_UNAVAILABLE' }) as Error,
    );
  });
});

describe('nameMatchesQuery (removes false matches caused by truncation)', () => {
  it('requires every query word to start a word in the real name', () => {
    expect(nameMatchesQuery('Thabo Mokoena', ['tha'])).toBe(true);
    expect(nameMatchesQuery('Thabo Mokoena', ['moko', 'thab'])).toBe(true);
    expect(nameMatchesQuery('José Müller', ['jos', 'mul'])).toBe(true);
  });

  it('rejects a record whose tokens collided but whose real name does not match', () => {
    expect(nameMatchesQuery('Zanele Khumalo', ['tha'])).toBe(false);
    expect(nameMatchesQuery('Thabo Mokoena', ['tha', 'xyz'])).toBe(false);
    expect(nameMatchesQuery('Thabo Mokoena', ['abo'])).toBe(false);
  });
});
