import type { Db } from 'mongodb';
import { AppError } from '../shared/index.js';
import type { IntegrationStatus } from '../platform/config/index.js';
import type { DatabaseService } from '../platform/db/index.js';

export interface FakeDatabase extends DatabaseService {
  setStatus(status: IntegrationStatus): void;
  readonly connectedHandlers: Array<(db: Db) => Promise<void>>;
}

/** A DatabaseService whose status is controlled by the test. */
export function fakeDatabase(initial: IntegrationStatus = 'ready'): FakeDatabase {
  let status = initial;
  const connectedHandlers: Array<(db: Db) => Promise<void>> = [];
  return {
    connectedHandlers,
    setStatus: (next) => {
      status = next;
    },
    status: () => status,
    start: () => undefined,
    get: () => {
      throw new AppError('SERVICE_UNAVAILABLE');
    },
    ping: () => Promise.resolve(status === 'ready'),
    onConnected: (handler) => {
      connectedHandlers.push(handler);
    },
    close: () => Promise.resolve(),
  };
}
