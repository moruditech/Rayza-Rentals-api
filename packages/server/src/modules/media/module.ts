import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import { createMediaService, type MediaApi } from './application/media-service.js';
import { createImageProcessor } from './infra/image-processor.js';

export function createMediaModule(platform: Platform): { module: AppModule; api: MediaApi } {
  const api = createMediaService({
    processor: createImageProcessor(platform.config.imageConcurrency),
    storage: platform.storage,
    ids: platform.ids,
    logger: platform.logger.child({ module: 'media' }),
  });
  const module: AppModule = {
    name: 'media',
    collections: [],
    registerIndexes: () => Promise.resolve(),
    registerRoutes: () => undefined,
  };
  return { module, api };
}
