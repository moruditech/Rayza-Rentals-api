import { MS_PER_DAY, sastDayStart } from '../../../platform/clock/index.js';
import type { JobDefinition } from '../../../platform/scheduler/index.js';
import type { EventBuffer } from '../application/event-buffer.js';
import type { AnalyticsEvent, EventRepository } from '../infra/event-repository.js';

const SAST_MS = 2 * 3_600_000;

/** Daily at 01:00 SAST (DR-5). The last three days are redone, which covers a missed run. */
export function createRollupJob(deps: {
  events: EventRepository;
  buffer: EventBuffer<AnalyticsEvent>;
}): JobDefinition {
  return {
    name: 'analytics.rollup',
    schedule: { dailyAtSast: '01:00' },
    run: async ({ now }) => {
      await deps.buffer.flush();
      for (let back = 1; back <= 3; back += 1) {
        const day = new Date(now.getTime() + SAST_MS - back * MS_PER_DAY)
          .toISOString()
          .slice(0, 10);
        const start = sastDayStart(day);
        await deps.events.rollUp(day, start, new Date(start.getTime() + MS_PER_DAY));
      }
    },
  };
}
