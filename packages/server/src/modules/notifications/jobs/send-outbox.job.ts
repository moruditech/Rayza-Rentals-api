import type { JobDefinition } from '../../../platform/scheduler/index.js';
import { sendOutbox, type SendOutboxDeps } from '../application/send-outbox.js';

/** Every minute (Architecture 3.3, Section 9). */
export function createSendOutboxJob(deps: SendOutboxDeps): JobDefinition {
  return {
    name: 'notifications.send-outbox',
    schedule: { everyMs: 60_000 },
    run: async () => {
      await sendOutbox(deps);
    },
  };
}
