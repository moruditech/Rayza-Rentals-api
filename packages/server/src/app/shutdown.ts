import type { Logger } from '../platform/logging/logger.js';

export interface ShutdownStep {
  readonly name: string;
  /** Lower numbers run first. */
  readonly order: number;
  run(): Promise<void>;
}

export interface ShutdownOptions {
  logger: Logger;
  /** Hard limit for the whole sequence. Implementation Plan 5.4: 25 seconds. */
  totalMs?: number;
}

export interface ShutdownCoordinator {
  register(step: ShutdownStep): void;
  /** Runs every step once, in order. Later calls return the first result. */
  run(reason: string): Promise<{ clean: boolean }>;
}

/** Orders for the steps defined by the design (Detailed Design 4.4, step 5, as amended). */
export const SHUTDOWN_ORDER = {
  httpDrain: 10,
  flushEvents: 20,
  releaseLocks: 30,
  closeDatabase: 90,
} as const;

export const SHUTDOWN_TOTAL_MS = 25_000;
/** Time given to in-flight requests before connections are closed (Detailed Design 4.4: 10 seconds). */
export const HTTP_DRAIN_MS = 10_000;

/**
 * Runs the steps in order. A step that fails is logged and the sequence continues.
 * If the total time is exceeded the sequence stops and reports an unclean shutdown.
 */
export function createShutdownCoordinator(options: ShutdownOptions): ShutdownCoordinator {
  const totalMs = options.totalMs ?? SHUTDOWN_TOTAL_MS;
  const steps: ShutdownStep[] = [];
  let result: Promise<{ clean: boolean }> | null = null;

  async function execute(reason: string): Promise<{ clean: boolean }> {
    const { logger } = options;
    logger.info('Shutting down', { reason });
    let clean = true;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;

    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, totalMs);
      timer.unref();
    });

    const sequence = (async () => {
      for (const step of [...steps].sort((a, b) => a.order - b.order)) {
        if (timedOut) return;
        try {
          await step.run();
          logger.info('Shutdown step finished', { step: step.name });
        } catch (error) {
          clean = false;
          logger.error('Shutdown step failed', { step: step.name, error });
        }
      }
    })();

    await Promise.race([sequence, deadline]);
    if (timer !== undefined) clearTimeout(timer);
    if (timedOut) {
      logger.error('Shutdown exceeded its time limit', { limitMs: totalMs });
      return { clean: false };
    }
    return { clean };
  }

  return {
    register: (step) => {
      steps.push(step);
    },
    run: (reason) => {
      result ??= execute(reason);
      return result;
    },
  };
}
