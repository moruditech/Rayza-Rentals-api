import type { JobDefinition } from '../../../platform/scheduler/index.js';
import type { VisitService } from '../application/visit-service.js';

/** Runs shortly after a start, once, so earlier requests and badges appear under Visits. */
export function createAdoptJob(service: VisitService): JobDefinition {
  let done = false;
  return {
    name: 'visits.adopt',
    schedule: { everyMs: 60_000 },
    run: async () => {
      if (done) return;
      await service.adopt();
      done = true;
    },
  };
}

export function createTidyJob(service: VisitService): JobDefinition {
  return {
    name: 'visits.tidy',
    schedule: { dailyAtSast: '03:30' },
    run: () => service.tidy(),
  };
}
