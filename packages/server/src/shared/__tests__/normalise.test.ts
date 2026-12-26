import { describe, expect, it } from 'vitest';
import { nameWords, normaliseEmail, normaliseName } from '../policies/normalise.js';

describe('email normalisation', () => {
  it('trims and lowercases', () => {
    expect(normaliseEmail('  Thabo.Mokoena@Example.COM ')).toBe('thabo.mokoena@example.com');
  });

  it('does not rewrite dots or plus tags', () => {
    expect(normaliseEmail('a.b+tag@x.co.za')).toBe('a.b+tag@x.co.za');
  });
});

describe('name normalisation', () => {
  it('lowercases and splits into words', () => {
    expect(nameWords('Thabo Mokoena')).toEqual(['thabo', 'mokoena']);
  });

  it('strips accents', () => {
    expect(nameWords('José Müller')).toEqual(['jose', 'muller']);
  });

  it('strips punctuation and extra spaces', () => {
    expect(nameWords("  O'Neil-Smith,  Jr.  ")).toEqual(['o', 'neil', 'smith', 'jr']);
  });

  it('returns no words for empty or punctuation-only input', () => {
    expect(nameWords('')).toEqual([]);
    expect(nameWords(' -- .. ')).toEqual([]);
  });

  it('joins words with single spaces', () => {
    expect(normaliseName('  Lerato   NKOSI ')).toBe('lerato nkosi');
  });
});
