import { AppError } from '../shared/index.js';
import type { IntegrationStatus } from '../platform/config/index.js';
import type { ObjectBucket, ObjectStorage } from '../platform/storage/index.js';

export interface StoredObject {
  body: Buffer;
  contentType: string;
  cacheControl: string | undefined;
}

export interface MemoryStorage extends ObjectStorage {
  readonly publicObjects: Map<string, StoredObject>;
  readonly privateObjects: Map<string, StoredObject>;
  /** Make the next put calls fail, to test clean-up. */
  failPutsAfter(count: number): void;
  setStatus(status: IntegrationStatus): void;
}

function bucket(objects: Map<string, StoredObject>, shouldFail: () => boolean): ObjectBucket {
  return {
    put: (key, body, options) => {
      if (shouldFail()) return Promise.reject(new AppError('SERVICE_UNAVAILABLE'));
      objects.set(key, {
        body,
        contentType: options.contentType,
        cacheControl: options.cacheControl,
      });
      return Promise.resolve();
    },
    get: (key) => {
      const found = objects.get(key);
      return found === undefined
        ? Promise.reject(new AppError('NOT_FOUND'))
        : Promise.resolve(found.body);
    },
    delete: (key) => {
      objects.delete(key);
      return Promise.resolve();
    },
  };
}

/** An in-memory ObjectStorage for tests. */
export function memoryStorage(
  assetsUrl: string | null = 'https://assets.rayza.example',
): MemoryStorage {
  const publicObjects = new Map<string, StoredObject>();
  const privateObjects = new Map<string, StoredObject>();
  let status: IntegrationStatus = 'ready';
  let puts = 0;
  let failAfter = Number.POSITIVE_INFINITY;
  const shouldFail = () => {
    puts += 1;
    return puts > failAfter;
  };
  return {
    publicObjects,
    privateObjects,
    status: () => status,
    setStatus: (next) => {
      status = next;
    },
    failPutsAfter: (count) => {
      puts = 0;
      failAfter = count;
    },
    publicBucket: bucket(publicObjects, shouldFail),
    privateBucket: bucket(privateObjects, shouldFail),
    publicUrl: (key) => (assetsUrl === null ? null : `${assetsUrl}/${key}`),
  };
}
