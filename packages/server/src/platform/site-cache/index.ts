import type { Logger } from '../logging/logger.js';

export interface SiteCacheRefresher {
  /** Asks the tenant web server to drop its cached listing data. Returns at once and never throws. */
  refresh(): void;
}

const TIMEOUT_MS = 5_000;

export function createSiteCacheRefresher(options: {
  /** PUBLIC_SITE_URL. */
  siteUrl: string | null;
  /** REVALIDATE_SECRET, shared with the tenant web server. */
  secret: string | null;
  logger: Logger;
  fetch?: typeof fetch;
}): SiteCacheRefresher {
  const { siteUrl, secret, logger } = options;
  const send = options.fetch ?? fetch;
  let running = false;
  let again = false;

  async function run(url: string, key: string): Promise<void> {
    running = true;
    do {
      again = false;
      try {
        const response = await send(url, {
          method: 'POST',
          headers: { 'x-revalidate-secret': key },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) {
          logger.warn('The tenant site refused a cache refresh', { status: response.status });
        }
      } catch (error) {
        // The site's own cache times out within five minutes, so this is not fatal.
        logger.warn('The tenant site cache could not be refreshed', { error });
      }
    } while (again);
    running = false;
  }

  return {
    refresh: () => {
      if (siteUrl === null || secret === null) return;
      // Changes made while a request is in flight are covered by one more request after it.
      if (running) {
        again = true;
        return;
      }
      void run(`${siteUrl}/_internal/revalidate`, secret);
    },
  };
}
