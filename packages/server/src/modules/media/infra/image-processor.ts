import sharp, { type Sharp } from 'sharp';
import { AppError } from '../../../shared/index.js';
import { createSemaphore } from '../../../platform/concurrency/index.js';
import {
  DISPLAY_QUALITY,
  DISPLAY_WIDTH,
  isAllowedFormat,
  MAX_INPUT_PIXELS,
  MAX_UPLOAD_BYTES,
  SHARE_HEIGHT,
  SHARE_MAX_BYTES,
  SHARE_WIDTH,
  THUMB_QUALITY,
  THUMB_WIDTH,
} from '../domain/photo-rules.js';

export interface ProcessedPhoto {
  thumb: Buffer;
  display: Buffer;
  /** Size of the display image. */
  width: number;
  height: number;
  /** 64-bit perceptual hash, 16 hex characters (FR-A6). */
  phash: string;
}

export interface ImageProcessor {
  process(input: Buffer): Promise<ProcessedPhoto>;
  /** A 1200 by 630 JPEG of the cover photo, under 300 KB. */
  shareImage(cover: Buffer): Promise<Buffer>;
}

const NOT_A_PHOTO = 'That file is not a photo we can use. Choose a JPEG, PNG or WebP picture.';
const rejectPhoto = (message: string): never => {
  throw new AppError('VALIDATION_FAILED', { message, fields: { photo: [message] } });
};

/** Difference hash: compares neighbouring brightness in a 9 by 8 grey picture. Similar pictures give similar bits. */
async function perceptualHash(oriented: Sharp): Promise<string> {
  const pixels = await oriented.clone().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let bits = '';
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const left = pixels[row * 9 + col] ?? 0;
      const right = pixels[row * 9 + col + 1] ?? 0;
      bits += left < right ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += Number.parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

/**
 * Turns an upload into two WebP images (480 px and 1200 px on the longest side) and a hash.
 * - the type is judged by content, and only JPEG, PNG and WebP are accepted;
 * - rotate() applies the phone's orientation, because dropping metadata would otherwise leave photos sideways;
 * - output carries no metadata at all, so GPS coordinates in the original never reach the public bucket (DR-2);
 * - the pixel limit stops decompression bombs;
 * - IMAGE_CONCURRENCY limits how many run at once on a small host (D-27).
 */
export function createImageProcessor(concurrency: number): ImageProcessor {
  // One libvips thread and a small cache: the host has 0.5 CPU and 512 MB (D-27).
  sharp.concurrency(1);
  sharp.cache({ memory: 50, files: 0, items: 20 });
  const gate = createSemaphore(concurrency);

  return {
    shareImage: (cover) =>
      gate.run(async () => {
        // The cover is one of our own cleaned images, so it is already upright and has no metadata.
        let best = Buffer.alloc(0);
        for (const quality of [82, 72, 62, 52, 42]) {
          best = await sharp(cover, { limitInputPixels: MAX_INPUT_PIXELS })
            .resize(SHARE_WIDTH, SHARE_HEIGHT, { fit: 'cover', position: 'attention' })
            .jpeg({ quality, mozjpeg: true })
            .toBuffer();
          if (best.length <= SHARE_MAX_BYTES) break;
        }
        return best;
      }),

    process: (input) =>
      gate.run(async () => {
        if (input.length === 0) return rejectPhoto(NOT_A_PHOTO);
        if (input.length > MAX_UPLOAD_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');

        const options = { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' as const };
        try {
          const metadata = await sharp(input, options).metadata();
          if (!isAllowedFormat(metadata.format)) return rejectPhoto(NOT_A_PHOTO);
          if ((metadata.pages ?? 1) > 1) return rejectPhoto(NOT_A_PHOTO); // no animations

          const oriented = sharp(input, options).rotate();
          const resize = (width: number) => ({
            width,
            height: width,
            fit: 'inside' as const,
            withoutEnlargement: true,
          });
          const [thumb, display] = await Promise.all([
            oriented
              .clone()
              .resize(resize(THUMB_WIDTH))
              .webp({ quality: THUMB_QUALITY })
              .toBuffer(),
            oriented
              .clone()
              .resize(resize(DISPLAY_WIDTH))
              .webp({ quality: DISPLAY_QUALITY })
              .toBuffer({ resolveWithObject: true }),
          ]);
          return {
            thumb,
            display: display.data,
            width: display.info.width,
            height: display.info.height,
            phash: await perceptualHash(oriented),
          };
        } catch (error) {
          if (error instanceof AppError) throw error;
          const message = error instanceof Error ? error.message : '';
          if (/pixel limit|exceeds/i.test(message)) {
            return rejectPhoto(
              'That photo is too large. Take it again at a lower quality, or choose a smaller one.',
            );
          }
          return rejectPhoto(NOT_A_PHOTO); // corrupt, truncated or unsupported
        }
      }),
  };
}
