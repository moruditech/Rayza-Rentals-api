import type { JobDefinition } from '../../../platform/scheduler/index.js';
import type { FreshnessActions } from '../application/freshness.js';

/** Schedules from Architecture 3.3, Section 9. */
export const createExpireJob = (freshness: FreshnessActions): JobDefinition => ({
  name: 'listings.expire',
  schedule: { everyMs: 3_600_000 },
  run: async () => {
    await freshness.expireDue();
  },
});

export const createConsistencyJob = (freshness: FreshnessActions): JobDefinition => ({
  name: 'listings.consistency',
  schedule: { dailyAtSast: '02:00' },
  run: async () => {
    await freshness.checkConsistency();
  },
});

export const createPhotoPurgeJob = (freshness: FreshnessActions): JobDefinition => ({
  name: 'listings.purgePhotos',
  schedule: { dailyAtSast: '03:00' },
  run: async () => {
    await freshness.purgeRemovedPhotos();
  },
});
