import { describe, expect, it } from 'vitest';
import { nextDailyRun, parseDaily, previousDailyRun } from '../index.js';
import { sastDay, sastDayStart } from '../../clock/index.js';

describe('daily schedule in SAST (UTC+2, no daylight saving)', () => {
  it('parses HH:MM', () => {
    expect(parseDaily('02:00')).toBe(120);
    expect(parseDaily('23:59')).toBe(1439);
    for (const bad of ['2:00', '24:00', '02:60', '', '0200', '02:00:00'])
      expect(parseDaily(bad)).toBeNull();
  });

  it('finds the next 02:00 SAST, which is 00:00 UTC', () => {
    expect(nextDailyRun(new Date('2026-12-10T08:00:00Z'), '02:00').toISOString()).toBe(
      '2026-12-11T00:00:00.000Z',
    );
    expect(nextDailyRun(new Date('2026-12-10T23:59:59Z'), '02:00').toISOString()).toBe(
      '2026-12-11T00:00:00.000Z',
    );
  });

  it('treats the exact scheduled instant as already run, so the next one is a day later', () => {
    expect(nextDailyRun(new Date('2026-12-11T00:00:00Z'), '02:00').toISOString()).toBe(
      '2026-12-12T00:00:00.000Z',
    );
  });

  it('finds the previous scheduled run', () => {
    expect(previousDailyRun(new Date('2026-12-10T08:00:00Z'), '02:00').toISOString()).toBe(
      '2026-12-10T00:00:00.000Z',
    );
    expect(previousDailyRun(new Date('2026-12-09T23:00:00Z'), '02:00').toISOString()).toBe(
      '2026-12-09T00:00:00.000Z',
    );
  });

  it('handles 08:00 SAST (06:00 UTC) and midnight SAST (22:00 UTC the day before)', () => {
    expect(nextDailyRun(new Date('2026-12-10T05:00:00Z'), '08:00').toISOString()).toBe(
      '2026-12-10T06:00:00.000Z',
    );
    expect(nextDailyRun(new Date('2026-12-10T12:00:00Z'), '00:00').toISOString()).toBe(
      '2026-12-10T22:00:00.000Z',
    );
  });

  it('maps instants to SAST calendar days', () => {
    expect(sastDay(new Date('2026-12-10T21:59:59Z'))).toBe('2026-12-10');
    expect(sastDay(new Date('2026-12-10T22:00:00Z'))).toBe('2026-12-11');
    expect(sastDayStart('2026-12-11').toISOString()).toBe('2026-12-10T22:00:00.000Z');
  });
});
