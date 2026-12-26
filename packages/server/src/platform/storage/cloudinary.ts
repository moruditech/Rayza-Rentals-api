import { createHash } from 'node:crypto';
import { AppError } from '../../shared/index.js';
import type { CloudinaryConfig } from '../config/types.js';
import type { ObjectBucket } from './storage.js';

const API = 'https://api.cloudinary.com/v1_1';
const DELIVERY = 'https://res.cloudinary.com';
const TIMEOUT_MS = 30_000;

/** Public files are images anyone may view. Private files are encrypted bytes that only we can fetch. */
type Visibility = 'public' | 'private';

export type Fetch = typeof fetch;

/** An image's public ID has no extension: Cloudinary adds the format to the delivery URL. */
const publicIdFor = (visibility: Visibility, key: string): string =>
  visibility === 'public' ? key.replace(/\.[a-z0-9]+$/i, '') : key;

export function cloudinaryPublicUrl(config: CloudinaryConfig, key: string): string {
  const path = key.split('/').map(encodeURIComponent).join('/');
  return `${DELIVERY}/${config.cloudName}/image/upload/${path}`;
}

/** SHA-1 of the sorted parameters followed by the API secret, as Cloudinary's API expects. */
function signed(config: CloudinaryConfig, params: Record<string, string>): Record<string, string> {
  const all = { ...params, timestamp: String(Math.floor(Date.now() / 1000)) };
  const text = Object.entries(all)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  const signature = createHash('sha1')
    .update(text + config.apiSecret)
    .digest('hex');
  return { ...all, api_key: config.apiKey, signature };
}

export function cloudinaryBucket(
  config: CloudinaryConfig,
  visibility: Visibility,
  send: Fetch,
): ObjectBucket {
  const resource = visibility === 'public' ? 'image' : 'raw';
  const type = visibility === 'public' ? 'upload' : 'authenticated';
  const endpoint = (action: string) => `${API}/${config.cloudName}/${resource}/${action}`;

  async function request(url: string, init: RequestInit = {}): Promise<Response> {
    const response = await send(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) throw new AppError('NOT_FOUND');
    if (!response.ok) {
      // Cloudinary explains a refusal in this header. The URL is left out: it holds a signature.
      const reason = response.headers.get('x-cld-error') ?? '';
      throw new Error(`Cloudinary answered ${response.status} ${reason}`.trim());
    }
    return response;
  }

  return {
    async put(key, body, options) {
      const form = new FormData();
      const fields = signed(config, {
        public_id: publicIdFor(visibility, key),
        type,
        overwrite: 'true',
      });
      for (const [name, value] of Object.entries(fields)) form.set(name, value);
      form.set('file', new Blob([new Uint8Array(body)], { type: options.contentType }), 'file');
      await request(endpoint('upload'), { method: 'POST', body: form });
    },

    async get(key) {
      const url =
        visibility === 'public'
          ? cloudinaryPublicUrl(config, key)
          : `${endpoint('download')}?${new URLSearchParams(
              signed(config, { public_id: publicIdFor(visibility, key), type }),
            ).toString()}`;
      return Buffer.from(await (await request(url)).arrayBuffer());
    },

    /** Cloudinary answers "not found" with 200, so deleting twice succeeds. */
    async delete(key) {
      const body = new URLSearchParams(
        signed(config, { public_id: publicIdFor(visibility, key), type, invalidate: 'true' }),
      );
      await request(endpoint('destroy'), { method: 'POST', body });
    },
  };
}
