import type { Clock } from '../../../platform/clock/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { JobDefinition } from '../../../platform/scheduler/index.js';
import type { VerificationRepository } from '../infra/verification-repository.js';

/** Daily at 03:00 SAST (Architecture 3.3, Section 9; NFR-L3). */
export function createDeleteDocumentsJob(deps: {
  repository: VerificationRepository;
  clock: Clock;
  logger: Logger;
}): JobDefinition {
  return {
    name: 'verification.delete-documents',
    schedule: { dailyAtSast: '03:00' },
    run: async () => {
      const removed = await deps.repository.deleteExpired(deps.clock.now());
      if (removed > 0) deps.logger.info('Verification documents deleted', { count: removed });
    },
  };
}
