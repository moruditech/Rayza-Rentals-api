import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../config/index.js';
import { createLogger } from '../../logging/index.js';
import { createObjectStorage } from '../index.js';

const logger = createLogger({ level: 'error', write: () => undefined });
const ENV = {
  CLOUDINARY_CLOUD_NAME: 'demo',
  CLOUDINARY_API_KEY: 'key123',
  CLOUDINARY_API_SECRET: 'secret456',
};

function setup(reply: () => Response = () => new Response('bytes')) {
  const calls: { url: string; init: RequestInit }[] = [];
  const storage = createObjectStorage({
    config: loadConfig(ENV),
    logger,
    fetch: (url, init) => {
      calls.push({ url: url instanceof Request ? url.url : String(url), init: init ?? {} });
      return Promise.resolve(reply());
    },
  });
  return { storage, calls };
}

describe('Cloudinary storage', () => {
  it('gives public images a delivery address', () => {
    expect(setup().storage.publicUrl('listings/a/b-480.webp')).toBe(
      'https://res.cloudinary.com/demo/image/upload/listings/a/b-480.webp',
    );
  });

  it('uploads an image without its extension, signed, and never sends the secret', async () => {
    const { storage, calls } = setup();
    await storage.publicBucket.put('listings/a/b.webp', Buffer.from('x'), {
      contentType: 'image/webp',
    });
    const form = calls[0]?.init.body as FormData;
    expect(calls[0]?.url).toBe('https://api.cloudinary.com/v1_1/demo/image/upload');
    expect(form.get('public_id')).toBe('listings/a/b');
    expect(form.get('type')).toBe('upload');
    expect(form.get('signature')).toMatch(/^[0-9a-f]{40}$/);
    expect([...form.values()].map(String)).not.toContain('secret456');
  });

  it('keeps documents as authenticated raw files', async () => {
    const { storage, calls } = setup();
    expect((await storage.privateBucket.get('verification/u/d')).toString()).toBe('bytes');
    const url = new URL(calls[0]?.url ?? '');
    expect(url.pathname).toBe('/v1_1/demo/raw/download');
    expect(url.searchParams.get('type')).toBe('authenticated');
  });

  it('reports a missing file and a failing service', async () => {
    const missing = setup(() => new Response('', { status: 404 }));
    await expect(missing.storage.privateBucket.get('x')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const down = setup(() => new Response('', { status: 500 }));
    await expect(down.storage.publicBucket.delete('x.jpg')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(down.storage.status()).toBe('failing');
  });
});
