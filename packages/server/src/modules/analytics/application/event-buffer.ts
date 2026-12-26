import type { Logger } from '../../../platform/logging/index.js';

export interface EventBuffer<T> {
  add(event: T): void;
  /** Writes everything held. Events that cannot be written are kept for the next try. */
  flush(): Promise<void>;
  size(): number;
}

/**
 * Collects events in memory and writes them in batches, so public traffic does not cost one database
 * write per request (Detailed Design 3.2: 100 operations a second). Events are statistics only: if the
 * database stays unavailable, the oldest are dropped once 5,000 are held (Detailed Design 4.6).
 */
export function createEventBuffer<T>(options: {
  write: (batch: T[]) => Promise<void>;
  logger: Logger;
  intervalMs?: number;
  max?: number;
}): EventBuffer<T> {
  const intervalMs = options.intervalMs ?? 30_000;
  const max = options.max ?? 5000;
  let held: T[] = [];
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;

  const schedule = (): void => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, intervalMs);
    timer.unref(); // never keeps the process alive
  };

  async function flushOnce(): Promise<void> {
    const batch = held;
    held = [];
    if (batch.length === 0) return;
    try {
      await options.write(batch);
    } catch (error) {
      held = [...batch, ...held].slice(-max);
      options.logger.warn('Could not write events. They stay in memory for the next try.', {
        held: held.length,
        error,
      });
      schedule();
    }
  }

  // One write at a time, so a slow database never overlaps itself.
  function flush(): Promise<void> {
    running = (running ?? Promise.resolve()).then(flushOnce);
    return running;
  }

  return {
    add: (event) => {
      held.push(event);
      if (held.length > max) held = held.slice(-max);
      schedule();
    },
    flush,
    size: () => held.length,
  };
}
