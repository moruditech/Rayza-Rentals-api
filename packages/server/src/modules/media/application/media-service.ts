import { AppError } from '../../../shared/index.js';
import type { IdGenerator } from '../../../platform/ids/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { ObjectStorage } from '../../../platform/storage/index.js';
import { IMAGE_CACHE_CONTROL } from '../domain/photo-rules.js';
import type { ImageProcessor } from '../infra/image-processor.js';

export interface StoredPhoto {
  /** Identifies the photo within its listing. */
  id: string;
  thumbKey: string;
  displayKey: string;
  width: number;
  height: number;
  phash: string;
}

/** Public API of the media module (Architecture 3.3, Section 3.1). It owns no collection: results go back to `listings`. */
export interface MediaApi {
  /**
   * Validates, processes and stores an uploaded photo in the public bucket, under keys that are unique to this upload.
   * Throws FEATURE_UNAVAILABLE when storage is not configured, and VALIDATION_FAILED or PAYLOAD_TOO_LARGE for a bad file.
   */
  storePhoto(input: { listingId: string; bytes: Buffer }): Promise<StoredPhoto>;
  /** Removes stored images. Best effort: a failure is logged and returns false. */
  deletePhoto(photo: { thumbKey: string; displayKey: string }): Promise<boolean>;
  /**
   * Makes the 1200 by 630 share image from a stored photo and returns its key (FR-T6).
   * Returns null if it could not be made: the page then shows the photo itself.
   */
  createShareImage(input: { listingId: string; coverKey: string }): Promise<string | null>;
  /** Removes one stored public file. Best effort, like deletePhoto. */
  deleteKey(key: string): Promise<boolean>;
  /** URL of a stored image, or null when ASSETS_URL is not set (a placeholder is shown). */
  publicUrl(key: string): string | null;
}

export function createMediaService(deps: {
  processor: ImageProcessor;
  storage: ObjectStorage;
  ids: IdGenerator;
  logger: Logger;
}): MediaApi {
  const { storage, logger } = deps;

  return {
    storePhoto: async ({ listingId, bytes }) => {
      if (storage.status() === 'not_configured') throw new AppError('FEATURE_UNAVAILABLE');
      const processed = await deps.processor.process(bytes);

      // Every upload gets new keys: R2 limits repeated writes to one key (Detailed Design 3.3).
      const id = deps.ids.randomId();
      const thumbKey = `listings/${listingId}/${id}-480.webp`;
      const displayKey = `listings/${listingId}/${id}-1200.webp`;
      const options = { contentType: 'image/webp', cacheControl: IMAGE_CACHE_CONTROL };

      await storage.publicBucket.put(displayKey, processed.display, options);
      try {
        await storage.publicBucket.put(thumbKey, processed.thumb, options);
      } catch (error) {
        await storage.publicBucket.delete(displayKey).catch(() => undefined); // no half-stored photo
        throw error;
      }
      return {
        id,
        thumbKey,
        displayKey,
        width: processed.width,
        height: processed.height,
        phash: processed.phash,
      };
    },

    deletePhoto: async (photo) => {
      let done = true;
      for (const key of [photo.thumbKey, photo.displayKey]) {
        try {
          await storage.publicBucket.delete(key);
        } catch (error) {
          logger.warn('Could not delete a stored photo', { key, error });
          done = false;
        }
      }
      return done;
    },

    createShareImage: async ({ listingId, coverKey }) => {
      try {
        const cover = await storage.publicBucket.get(coverKey);
        const image = await deps.processor.shareImage(cover);
        const key = `listings/${listingId}/share-${deps.ids.randomId()}.jpg`;
        await storage.publicBucket.put(key, image, {
          contentType: 'image/jpeg',
          cacheControl: IMAGE_CACHE_CONTROL,
        });
        return key;
      } catch (error) {
        logger.warn('Could not make the share image', { listingId, error });
        return null;
      }
    },

    deleteKey: async (key) => {
      try {
        await storage.publicBucket.delete(key);
        return true;
      } catch (error) {
        logger.warn('Could not delete a stored file', { key, error });
        return false;
      }
    },

    publicUrl: (key) => storage.publicUrl(key),
  };
}
