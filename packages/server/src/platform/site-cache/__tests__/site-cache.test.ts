import { describe, expect, it } from 'vitest';
import { createSiteCacheRefresher } from '../index.js';

const logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => logger };
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

function recorder(fail = false) {
  const calls: Array<{ url: string; secret: string | undefined }> = [];
  const send = ((url: string, init?: RequestInit) => {
    calls.push({ url, secret: (init?.headers as Record<string, string>)['x-revalidate-secret'] });
    return fail ? Promise.reject(new Error('down')) : Promise.resolve(new Response(null));
  }) as typeof fetch;
  return { calls, send };
}

const options = { siteUrl: 'https://rayza.example', secret: 'a-secret-of-16-chars' };

describe('tenant site cache refresh', () => {
  it('posts to the site with the shared secret', async () => {
    const { calls, send } = recorder();
    createSiteCacheRefresher({ ...options, logger, fetch: send }).refresh();
    await settle();
    expect(calls).toEqual([
      { url: 'https://rayza.example/_internal/revalidate', secret: options.secret },
    ]);
  });

  it('combines changes made while a request is in flight', async () => {
    const { calls, send } = recorder();
    const site = createSiteCacheRefresher({ ...options, logger, fetch: send });
    for (let i = 0; i < 5; i += 1) site.refresh();
    await settle();
    expect(calls).toHaveLength(2);
  });

  it('does nothing without a secret, and survives a site that is down', async () => {
    const { calls, send } = recorder(true);
    createSiteCacheRefresher({ ...options, secret: null, logger, fetch: send }).refresh();
    expect(calls).toHaveLength(0);
    const site = createSiteCacheRefresher({ ...options, logger, fetch: send });
    site.refresh();
    await settle();
    site.refresh();
    await settle();
    expect(calls).toHaveLength(2);
  });
});
