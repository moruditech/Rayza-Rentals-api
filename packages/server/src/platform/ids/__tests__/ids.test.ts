import { describe, expect, it } from 'vitest';
import { fixedClock } from '../../clock/index.js';
import { systemIds } from '../index.js';

describe('ids', () => {
  it('creates distinct 128-bit base64url ids', () => {
    const a = systemIds.randomId();
    const b = systemIds.randomId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a).not.toBe(b);
  });

  it('builds a URL-safe slug with a random suffix', () => {
    const slug = systemIds.slug('Sunny Room, Klarinet (R900)!');
    expect(slug).toMatch(/^sunny-room-klarinet-r900-[a-z2-9]{6}$/);
    expect(systemIds.slug('Sunny Room, Klarinet (R900)!')).not.toBe(slug);
  });

  it('limits the number of words and handles empty text', () => {
    expect(systemIds.slug('a b c d e f g h i j k l').split('-')).toHaveLength(9);
    expect(systemIds.slug('')).toMatch(/^[a-z2-9]{6}$/);
  });
});

describe('fixedClock', () => {
  it('only moves when told to', () => {
    const clock = fixedClock('2026-12-10T08:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-12-10T08:00:00.000Z');
    clock.advance(60_000);
    expect(clock.now().toISOString()).toBe('2026-12-10T08:01:00.000Z');
    clock.set('2027-01-01T00:00:00.000Z');
    expect(clock.now().getUTCFullYear()).toBe(2027);
  });
});
