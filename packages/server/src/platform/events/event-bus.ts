import type { Logger } from '../logging/logger.js';
import type { EventMap, EventName } from './event-map.js';

export type EventHandler<K extends EventName> = (payload: EventMap[K]) => Promise<void> | void;

export interface EventBus {
  /** @param handlerName appears in logs and errors, for example "listings.onTierChanged" */
  subscribe<K extends EventName>(name: K, handlerName: string, handler: EventHandler<K>): void;
  /**
   * Runs every handler in subscription order and waits for each (A-02). A failing handler does not
   * stop the others. If any failed, publish rejects with EventHandlersFailedError after all ran, so
   * the failure is never silent. Handlers shall be idempotent (Architecture 3.3, 7.2).
   */
  publish<K extends EventName>(name: K, payload: EventMap[K]): Promise<void>;
}

export class EventHandlersFailedError extends Error {
  constructor(
    readonly eventName: string,
    readonly failures: ReadonlyArray<{ handler: string; error: unknown }>,
  ) {
    super(`${failures.length} handler(s) failed for event ${eventName}`, {
      cause: new AggregateError(failures.map((failure) => failure.error)),
    });
    this.name = 'EventHandlersFailedError';
  }
}

export function createEventBus(logger: Logger): EventBus {
  const handlers = new Map<
    string,
    Array<{ name: string; run: (payload: unknown) => Promise<void> | void }>
  >();

  return {
    subscribe: (eventName, handlerName, handler) => {
      const list = handlers.get(eventName) ?? [];
      list.push({
        name: handlerName,
        run: handler as unknown as (payload: unknown) => Promise<void> | void,
      });
      handlers.set(eventName, list);
    },

    publish: async (eventName, payload) => {
      const failures: Array<{ handler: string; error: unknown }> = [];
      for (const handler of handlers.get(eventName) ?? []) {
        try {
          await handler.run(payload);
        } catch (error) {
          failures.push({ handler: handler.name, error });
          logger.error('Event handler failed', { event: eventName, handler: handler.name, error });
        }
      }
      if (failures.length > 0) throw new EventHandlersFailedError(eventName, failures);
    },
  };
}
