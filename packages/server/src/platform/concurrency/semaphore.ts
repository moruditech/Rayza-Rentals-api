/** Limits how many async tasks run at once. Used for password hashing and image processing (D-27). */
export interface Semaphore {
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Tasks currently running. */
  readonly active: number;
  /** Tasks waiting for a free slot. */
  readonly waiting: number;
}

export function createSemaphore(limit: number): Semaphore {
  if (!Number.isInteger(limit) || limit < 1)
    throw new RangeError('Semaphore limit must be a whole number of at least 1');
  let active = 0;
  const queue: Array<() => void> = [];

  const release = (): void => {
    active -= 1;
    queue.shift()?.();
  };

  return {
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    run: async <T>(task: () => Promise<T>): Promise<T> => {
      if (active >= limit) {
        await new Promise<void>((resolve) => queue.push(resolve));
      }
      active += 1;
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}
