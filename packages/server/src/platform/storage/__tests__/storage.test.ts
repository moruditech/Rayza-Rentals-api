import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../config/index.js';
import { createLogger } from '../../logging/index.js';
import { createObjectStorage } from '../index.js';

const logger = createLogger({ level: 'error', write: () => undefined });

const R2_ENV = {
  R2_ACCOUNT_ID: 'acct123',
  R2_ACCESS_KEY_ID: 'AKIATESTKEY',
  R2_SECRET_ACCESS_KEY: 'test-secret-access-key',
  R2_PUBLIC_BUCKET: 'pub-bucket',
  R2_PRIVATE_BUCKET: 'priv-bucket',
};

interface Stored {
  body: Buffer;
  contentType: string | undefined;
  cacheControl: string | undefined;
}

/** A tiny S3-compatible server: path-style PUT, GET and DELETE of objects. */
function startS3Stub(): Promise<{
  server: Server;
  url: string;
  objects: Map<string, Stored>;
  requests: string[];
}> {
  const objects = new Map<string, Stored>();
  const requests: string[] = [];
  const read = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks)));
    });

  const server = createServer((req, res) => {
    void (async () => {
      const path = decodeURIComponent((req.url ?? '').split('?')[0] ?? '');
      requests.push(`${req.method} ${path}`);
      if (req.method === 'PUT') {
        const raw = await read(req);
        // The SDK may frame the body in aws-chunked encoding: strip the framing.
        const body = req.headers['content-encoding']?.includes('aws-chunked') ? unchunk(raw) : raw;
        objects.set(path, {
          body,
          contentType: req.headers['content-type'],
          cacheControl: req.headers['cache-control'],
        });
        res.writeHead(200, { ETag: '"etag"' }).end();
      } else if (req.method === 'GET') {
        const found = objects.get(path);
        if (found === undefined) {
          res
            .writeHead(404, { 'Content-Type': 'application/xml' })
            .end(
              '<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>missing</Message></Error>',
            );
        } else {
          res.writeHead(200, { 'Content-Length': found.body.length }).end(found.body);
        }
      } else if (req.method === 'DELETE') {
        objects.delete(path);
        res.writeHead(204).end();
      } else {
        res.writeHead(405).end();
      }
    })();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        objects,
        requests,
      });
    });
  });
}

function unchunk(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const lineEnd = raw.indexOf('\r\n', offset);
    if (lineEnd === -1) break;
    const size = parseInt(raw.subarray(offset, lineEnd).toString().split(';')[0] ?? '0', 16);
    if (size === 0) break;
    parts.push(raw.subarray(lineEnd + 2, lineEnd + 2 + size));
    offset = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

describe('object storage against an S3-compatible server', () => {
  let stub: Awaited<ReturnType<typeof startS3Stub>>;
  beforeAll(async () => {
    stub = await startS3Stub();
  });
  afterAll(() => {
    stub.server.close();
  });

  const build = () =>
    createObjectStorage({
      config: loadConfig({ ...R2_ENV, ASSETS_URL: 'https://assets.rayza.example' }),
      logger,
      endpoint: stub.url,
      forcePathStyle: true,
    });

  it('stores, reads and deletes objects in the two buckets', async () => {
    const storage = build();
    const photo = Buffer.from('webp-bytes');
    await storage.publicBucket.put('listings/abc/1.webp', photo, {
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    });
    await storage.privateBucket.put('docs/x.bin', Buffer.from('ciphertext'), {
      contentType: 'application/octet-stream',
    });

    expect(stub.objects.get('/pub-bucket/listings/abc/1.webp')).toMatchObject({
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    });
    expect(stub.objects.has('/priv-bucket/docs/x.bin')).toBe(true);
    expect(await storage.publicBucket.get('listings/abc/1.webp')).toEqual(photo);
    expect(await storage.privateBucket.get('docs/x.bin')).toEqual(Buffer.from('ciphertext'));

    await storage.publicBucket.delete('listings/abc/1.webp');
    expect(stub.objects.has('/pub-bucket/listings/abc/1.webp')).toBe(false);
    await expect(storage.publicBucket.delete('listings/abc/1.webp')).resolves.toBeUndefined();
    expect(storage.status()).toBe('ready');
  });

  it('reports NOT_FOUND for a missing object without marking storage as failing', async () => {
    const storage = build();
    await expect(storage.privateBucket.get('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(storage.status()).toBe('ready');
  });

  it('builds public URLs on the assets domain', () => {
    const storage = build();
    expect(storage.publicUrl('listings/abc/1.webp')).toBe(
      'https://assets.rayza.example/listings/abc/1.webp',
    );
    expect(storage.publicUrl('a b/ç.webp')).toBe('https://assets.rayza.example/a%20b/%C3%A7.webp');
  });
});

describe('object storage failures', () => {
  it('returns 503 and reports failing when the service cannot be reached, then recovers', async () => {
    let healthy = false;
    const storage = createObjectStorage({
      config: loadConfig(R2_ENV),
      logger,
      client: {
        send: () => (healthy ? Promise.resolve({}) : Promise.reject(new Error('ECONNREFUSED'))),
      },
    });
    await expect(
      storage.publicBucket.put('k', Buffer.from('x'), { contentType: 'text/plain' }),
    ).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(storage.status()).toBe('failing');
    healthy = true;
    await storage.publicBucket.delete('k');
    expect(storage.status()).toBe('ready');
  });
});

describe('object storage without R2 settings (D-23)', () => {
  it('is not_configured and every operation returns 503 FEATURE_UNAVAILABLE', () => {
    const storage = createObjectStorage({ config: loadConfig({}), logger });
    expect(storage.status()).toBe('not_configured');
    expect(storage.publicUrl('x.webp')).toBeNull();
    expect(() =>
      storage.publicBucket.put('x', Buffer.from('x'), { contentType: 'text/plain' }),
    ).toThrowError(expect.objectContaining({ code: 'FEATURE_UNAVAILABLE' }) as Error);
    expect(() => storage.privateBucket.get('x')).toThrowError(
      expect.objectContaining({ code: 'FEATURE_UNAVAILABLE' }) as Error,
    );
  });

  it('still builds URLs if only ASSETS_URL is set', () => {
    const storage = createObjectStorage({
      config: loadConfig({ ASSETS_URL: 'https://assets.rayza.example' }),
      logger,
    });
    expect(storage.publicUrl('a.webp')).toBe('https://assets.rayza.example/a.webp');
  });
});
