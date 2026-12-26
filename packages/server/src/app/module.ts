import type { Db } from 'mongodb';
import type { EventBus } from '../platform/events/index.js';
import type { ApiRouters } from '../platform/http/index.js';
import type { Scheduler } from '../platform/scheduler/index.js';

/**
 * Contract every business module implements (Architecture 3.3, Section 5.2).
 *
 * Deviation from the document, additive: `collections` is required. It lets startup report
 * when two modules claim the same collection (Architecture 3.3, Section 11, "Collection ownership").
 */
export interface AppModule {
  readonly name: string;
  /** Every collection this module owns. */
  readonly collections: readonly string[];
  registerIndexes(db: Db): Promise<void>;
  registerRoutes(routers: ApiRouters): void;
  registerJobs?(scheduler: Scheduler): void;
  registerSubscriptions?(bus: EventBus): void;
  /** Runs during shutdown, after requests have drained and before the database closes (for example, flushing a buffer). */
  onShutdown?(): Promise<void>;
}
