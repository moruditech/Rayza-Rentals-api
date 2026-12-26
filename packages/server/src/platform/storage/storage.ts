import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { AppError } from '../../shared/index.js';
import type { AppConfig, IntegrationStatus, R2Config } from '../config/types.js';
import type { Logger } from '../logging/logger.js';

export interface PutOptions {
  readonly contentType: string;
  /** For public images: long cache lifetimes (Detailed Design 3.3). */
  readonly cacheControl?: string;
}

export interface ObjectBucket {
  put(key: string, body: Buffer, options: PutOptions): Promise<void>;
  /** Throws AppError NOT_FOUND if the object does not exist. */
  get(key: string): Promise<Buffer>;
  /** Succeeds if the object is already gone. */
  delete(key: string): Promise<void>;
}

/** Object storage port (Architecture 3.3, platform/storage). Keys must be unique per upload: R2 limits repeated writes to one key. */
export interface ObjectStorage {
  status(): IntegrationStatus;
  readonly publicBucket: ObjectBucket;
  readonly privateBucket: ObjectBucket;
  /** Public URL on the assets domain, or null when ASSETS_URL is not set (placeholders are shown). */
  publicUrl(key: string): string | null;
}

export interface StorageOptions {
  config: AppConfig;
  logger: Logger;
  /** Test hooks. */
  client?: Pick<S3Client, 'send'>;
  endpoint?: string;
  forcePathStyle?: boolean;
}

function publicUrlFor(assetsUrl: string | null, key: string): string | null {
  if (assetsUrl === null) return null;
  return `${assetsUrl}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

function unavailableBucket(): ObjectBucket {
  const fail = (): never => {
    throw new AppError('FEATURE_UNAVAILABLE');
  };
  return { put: fail, get: fail, delete: fail };
}

/** Cloudflare R2 through its S3 API (Detailed Design 3.3). Or a not-configured adapter (D-23). */
export function createObjectStorage(options: StorageOptions): ObjectStorage {
  const { config, logger } = options;
  const r2 = config.r2;
  const publicUrl = (key: string): string | null => publicUrlFor(config.assetsUrl, key);

  if (r2 === null) {
    return {
      status: () => 'not_configured',
      publicBucket: unavailableBucket(),
      privateBucket: unavailableBucket(),
      publicUrl,
    };
  }

  const client = options.client ?? createS3Client(r2, options);
  let failing = false;

  /** Infrastructure failures flip the status; a missing object is not one. */
  async function track<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      const result = await work();
      failing = false;
      return result;
    } catch (error) {
      if (error instanceof AppError) throw error;
      failing = true;
      logger.error('Object storage request failed', { operation, error });
      throw new AppError('SERVICE_UNAVAILABLE', { cause: error });
    }
  }

  const bucket = (name: string): ObjectBucket => ({
    put: (key, body, putOptions) =>
      track('put', async () => {
        await client.send(
          new PutObjectCommand({
            Bucket: name,
            Key: key,
            Body: body,
            ContentType: putOptions.contentType,
            ...(putOptions.cacheControl === undefined
              ? {}
              : { CacheControl: putOptions.cacheControl }),
          }),
        );
      }),

    get: (key) =>
      track('get', async () => {
        try {
          const response = await client.send(new GetObjectCommand({ Bucket: name, Key: key }));
          if (response.Body === undefined) throw new AppError('NOT_FOUND');
          return Buffer.from(await response.Body.transformToByteArray());
        } catch (error) {
          if (error instanceof NoSuchKey || (error as { name?: string }).name === 'NoSuchKey') {
            throw new AppError('NOT_FOUND');
          }
          throw error;
        }
      }),

    delete: (key) =>
      track('delete', async () => {
        await client.send(new DeleteObjectCommand({ Bucket: name, Key: key }));
      }),
  });

  return {
    status: () => (failing ? 'failing' : 'ready'),
    publicBucket: bucket(r2.publicBucket),
    privateBucket: bucket(r2.privateBucket),
    publicUrl,
  };
}

function createS3Client(r2: R2Config, options: StorageOptions): S3Client {
  return new S3Client({
    region: 'auto', // required by the SDK, not used by R2
    endpoint: options.endpoint ?? `https://${r2.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey },
    ...(options.forcePathStyle === undefined ? {} : { forcePathStyle: options.forcePathStyle }),
  });
}
