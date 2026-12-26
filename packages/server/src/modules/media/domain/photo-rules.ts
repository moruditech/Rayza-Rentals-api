/**
 * Photo rules (SDD 8.1, FR-S5, NFR-S5).
 * Sizes and quality are Proposed and can be tuned in Phase 10.
 */

/** The browser shrinks photos to about 1600 px before upload (SDD 8.1), so a real upload is far smaller than this. */
export const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
/** Decoded size limit: protects against decompression bombs (a tiny file that unpacks to gigabytes). */
export const MAX_INPUT_PIXELS = 24_000_000;

export const THUMB_WIDTH = 480;
export const DISPLAY_WIDTH = 1200;
export const THUMB_QUALITY = 70;
export const DISPLAY_QUALITY = 78;

/** Share image (SDD 8.2): WhatsApp previews fail more often above 300 KB. */
export const SHARE_WIDTH = 1200;
export const SHARE_HEIGHT = 630;
export const SHARE_MAX_BYTES = 300 * 1024;

/** Types are judged by content, never by file name or declared type (NFR-S5). */
export const ALLOWED_FORMATS = ['jpeg', 'png', 'webp'] as const;
export type AllowedFormat = (typeof ALLOWED_FORMATS)[number];

export function isAllowedFormat(format: string | undefined): format is AllowedFormat {
  return (ALLOWED_FORMATS as readonly string[]).includes(format ?? '');
}

/** Cache lifetime for public images: they never change under the same key (Detailed Design 3.3). */
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** Number of differing bits between two 64-bit hashes written as 16 hex characters. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) throw new RangeError('Hashes must be the same length');
  let bits = 0;
  for (let i = 0; i < a.length; i += 1) {
    let diff = Number.parseInt(a[i] ?? '0', 16) ^ Number.parseInt(b[i] ?? '0', 16);
    while (diff > 0) {
      bits += diff & 1;
      diff >>= 1;
    }
  }
  return bits;
}

/**
 * Two photos this close (of 64 bits) are the same picture, even after resizing or recompression.
 * Used by the reused-photo check (FR-A6). Proposed.
 */
export const SAME_PHOTO_MAX_DISTANCE = 6;
