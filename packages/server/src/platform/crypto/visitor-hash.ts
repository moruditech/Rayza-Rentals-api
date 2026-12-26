import { createHmac } from 'node:crypto';
import type { DataKeyStore } from './data-key-store.js';

/** SAST has no daylight saving, so the day is UTC plus two hours. */
const sastDay = (now: Date): string =>
  new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);

/**
 * Pseudonymises a visitor IP with a key that is new each SAST day and kept for two days
 * (Implementation Plan 8.7). The same visitor links across one day only, and once the key
 * expires nobody can link a stored hash back to an address.
 */
export function createVisitorHasher(dataKeys: Pick<DataKeyStore, 'getDailyIpKey'>) {
  return async (ip: string, now: Date): Promise<string> => {
    const { key } = await dataKeys.getDailyIpKey(sastDay(now));
    return createHmac('sha256', key).update(ip).digest('hex').slice(0, 32);
  };
}
