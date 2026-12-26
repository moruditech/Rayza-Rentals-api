import type { AppConfig } from '../platform/config/index.js';
import type { Clock } from '../platform/clock/index.js';
import type { Crypto } from '../platform/crypto/index.js';
import type { DatabaseService } from '../platform/db/index.js';
import type { EmailProvider } from '../platform/email/index.js';
import type { EventBus } from '../platform/events/index.js';
import type { IdGenerator } from '../platform/ids/index.js';
import type { Logger } from '../platform/logging/index.js';
import type { RateLimiter, WindowOptions } from '../platform/rate-limit/index.js';
import type { Scheduler } from '../platform/scheduler/index.js';
import type { ObjectStorage } from '../platform/storage/index.js';

/** Everything the platform layer provides, handed to each module's factory. */
export interface Platform {
  config: AppConfig;
  logger: Logger;
  clock: Clock;
  ids: IdGenerator;
  db: DatabaseService;
  crypto: Crypto;
  scheduler: Scheduler;
  events: EventBus;
  storage: ObjectStorage;
  email: EmailProvider;
  /** Rate limiters bound to this process's clock and database (D-18). */
  limiters: {
    /** Public high-volume endpoints. Resets on restart and on each deploy. */
    memory(options: Omit<WindowOptions, 'clock'>): RateLimiter;
    /** Sensitive endpoints. Shared between instances. `name` separates limits, for example "login:ip". */
    database(name: string, options: Omit<WindowOptions, 'clock'>): RateLimiter;
  };
}
