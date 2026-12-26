import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { blobJpeg, solidPng, solidWebp, stripedJpeg } from '../../../test-support/images.js';
import { systemIds } from '../../../platform/ids/index.js';
import { createLogger } from '../../../platform/logging/index.js';
import { createMediaService } from '../application/media-service.js';
import {
  hammingDistance,
  MAX_UPLOAD_BYTES,
  SAME_PHOTO_MAX_DISTANCE,
} from '../domain/photo-rules.js';
import { createImageProcessor } from '../infra/image-processor.js';

const processor = createImageProcessor(1);
const build = (storage = memoryStorage()) => ({
  storage,
  media: createMediaService({
    processor,
    storage,
    ids: systemIds,
    logger: createLogger({ level: 'error', write: () => undefined }),
  }),
});
const meta = (buffer: Buffer) => sharp(buffer).metadata();

describe('photo processing (FR-S5, DR-2)', () => {
  it('makes a 480 px thumbnail and a 1200 px display image, both WebP', async () => {
    const processed = await processor.process(await stripedJpeg({ width: 2400, height: 1600 }));
    const thumb = await meta(processed.thumb);
    const display = await meta(processed.display);
    expect([thumb.format, display.format]).toEqual(['webp', 'webp']);
    expect(Math.max(thumb.width ?? 0, thumb.height ?? 0)).toBe(480);
    expect(Math.max(display.width ?? 0, display.height ?? 0)).toBe(1200);
    expect([processed.width, processed.height]).toEqual([display.width, display.height]);
    expect(processed.thumb.length).toBeLessThan(processed.display.length);
    expect(processed.display.length).toBeLessThan(300_000);
  });

  it('never enlarges a small photo', async () => {
    const processed = await processor.process(await stripedJpeg({ width: 300, height: 200 }));
    expect([processed.width, processed.height]).toEqual([300, 200]);
    expect(await meta(processed.thumb)).toMatchObject({ width: 300, height: 200 });
  });

  it('applies the phone\u2019s rotation, so photos are not sideways', async () => {
    // A landscape picture with orientation 6 (rotate 90 degrees) is portrait when shown.
    const processed = await processor.process(
      await stripedJpeg({ width: 1600, height: 1200, orientation: 6 }),
    );
    expect(processed.width).toBeLessThan(processed.height);
    expect([processed.width, processed.height]).toEqual([900, 1200]);
    const display = await meta(processed.display);
    expect(display.orientation).toBeUndefined();
  });

  it('removes all metadata, including the GPS position of the exact address', async () => {
    const original = await stripedJpeg({ gps: true, orientation: 6 });
    const originalMeta = await meta(original);
    expect(originalMeta.exif).toBeDefined(); // the test image really does carry EXIF

    const processed = await processor.process(original);
    for (const image of [processed.thumb, processed.display]) {
      const m = await meta(image);
      expect(m.exif).toBeUndefined();
      expect(m.icc).toBeUndefined();
      expect(m.xmp).toBeUndefined();
      expect(image.includes(Buffer.from('TestPhone'))).toBe(false);
      expect(image.includes(Buffer.from('GPS'))).toBe(false);
    }
  });

  it('accepts JPEG, PNG and WebP, judged by content', async () => {
    for (const photo of [
      await stripedJpeg(),
      await solidPng(640, 480),
      await solidWebp(640, 480),
    ]) {
      expect((await processor.process(photo)).width).toBe((await meta(photo)).width);
    }
  });

  it.each([
    [
      'a GIF',
      () =>
        sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
          .gif()
          .toBuffer(),
    ],
    [
      'an SVG',
      () =>
        Promise.resolve(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
          ),
        ),
    ],
    [
      'a PDF',
      () => Promise.resolve(Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF')),
    ],
    ['plain text', () => Promise.resolve(Buffer.from('this is not a photo'))],
    ['a script renamed .jpg', () => Promise.resolve(Buffer.from('<script>alert(1)</script>'))],
    ['an empty file', () => Promise.resolve(Buffer.alloc(0))],
    [
      'a TIFF',
      () =>
        sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
          .tiff()
          .toBuffer(),
    ],
  ])('rejects %s with a plain message', async (_name, make) => {
    await expect(processor.process(await make())).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fields: { photo: [expect.stringContaining('JPEG, PNG or WebP') as unknown as string] },
    });
  });

  it('rejects a damaged photo', async () => {
    const photo = await stripedJpeg();
    await expect(
      processor.process(photo.subarray(0, Math.floor(photo.length / 2))),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const garbled = Buffer.concat([photo.subarray(0, 100), Buffer.alloc(2000, 7)]);
    await expect(processor.process(garbled)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('rejects a file over the size limit before decoding it', async () => {
    const big = Buffer.concat([await stripedJpeg(), Buffer.alloc(MAX_UPLOAD_BYTES)]);
    await expect(processor.process(big)).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('rejects a decompression bomb: a small file that unpacks to a huge picture', async () => {
    const bomb = await solidPng(5000, 5000); // 25 million pixels, a few KB on disk
    expect(bomb.length).toBeLessThan(1_000_000); // under 1 MB on disk, 75 MB once decoded
    await expect(processor.process(bomb)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fields: { photo: [expect.stringContaining('too large') as unknown as string] },
    });
  }, 30_000);
});

describe('perceptual hash (FR-A6)', () => {
  it('is 16 hex characters, and the same picture stays close after resizing and recompression', async () => {
    const original = await blobJpeg(3);
    const smaller = await sharp(original).resize(500).jpeg({ quality: 40 }).toBuffer();
    const a = (await processor.process(original)).phash;
    const b = (await processor.process(smaller)).phash;
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(hammingDistance(a, b)).toBeLessThanOrEqual(SAME_PHOTO_MAX_DISTANCE);
  });

  it('keeps different pictures far apart', async () => {
    const one = (await processor.process(await blobJpeg(1))).phash;
    const two = (await processor.process(await blobJpeg(2))).phash;
    expect(hammingDistance(one, two)).toBeGreaterThan(SAME_PHOTO_MAX_DISTANCE);
  });

  it('counts differing bits', () => {
    expect(hammingDistance('0000000000000000', '0000000000000000')).toBe(0);
    expect(hammingDistance('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hammingDistance('000000000000000f', '0000000000000007')).toBe(1);
    expect(() => hammingDistance('00', '0')).toThrow(RangeError);
  });
});

describe('media service', () => {
  it('stores both images in the public bucket under unique keys, with long cache lifetimes', async () => {
    const { media, storage } = build();
    const bytes = await stripedJpeg();
    const first = await media.storePhoto({ listingId: 'listing1', bytes });
    const second = await media.storePhoto({ listingId: 'listing1', bytes });

    expect(first.thumbKey).toMatch(/^listings\/listing1\/[A-Za-z0-9_-]{22}-480\.webp$/);
    expect(first.displayKey).toMatch(/^listings\/listing1\/[A-Za-z0-9_-]{22}-1200\.webp$/);
    expect(
      new Set([first.thumbKey, first.displayKey, second.thumbKey, second.displayKey]).size,
    ).toBe(4);
    expect(storage.publicObjects.size).toBe(4);
    expect(storage.privateObjects.size).toBe(0);
    const stored = storage.publicObjects.get(first.displayKey);
    expect(stored).toMatchObject({
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    });
    expect((await meta(stored?.body ?? Buffer.alloc(0))).format).toBe('webp');
  });

  it('leaves nothing behind when the second image cannot be stored', async () => {
    const { media, storage } = build();
    storage.failPutsAfter(1);
    await expect(
      media.storePhoto({ listingId: 'l', bytes: await stripedJpeg() }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(storage.publicObjects.size).toBe(0);
  });

  it('stores nothing for a bad file', async () => {
    const { media, storage } = build();
    await expect(
      media.storePhoto({ listingId: 'l', bytes: Buffer.from('nope') }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(storage.publicObjects.size).toBe(0);
  });

  it('returns FEATURE_UNAVAILABLE without touching the file when storage is not configured (D-23)', async () => {
    const { media, storage } = build();
    storage.setStatus('not_configured');
    await expect(
      media.storePhoto({ listingId: 'l', bytes: Buffer.from('nope') }),
    ).rejects.toMatchObject({ code: 'FEATURE_UNAVAILABLE' });
  });

  it('deletes both images, and builds public URLs on the assets domain', async () => {
    const { media, storage } = build();
    const photo = await media.storePhoto({ listingId: 'l', bytes: await stripedJpeg() });
    expect(media.publicUrl(photo.thumbKey)).toBe(`https://assets.rayza.example/${photo.thumbKey}`);
    await media.deletePhoto(photo);
    expect(storage.publicObjects.size).toBe(0);
    expect(build(memoryStorage(null)).media.publicUrl('x.webp')).toBeNull();
  });
});
