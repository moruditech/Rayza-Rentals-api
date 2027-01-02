import sharp from 'sharp';
import { AppError } from '../../../shared/index.js';

/** Turns a photo upright and re-encodes it, which removes EXIF data such as GPS position. */
export async function cleanVisitPhoto(input: Buffer): Promise<Buffer> {
  try {
    const image = sharp(input, { limitInputPixels: 50_000_000 });
    const { format } = await image.metadata();
    if (format !== 'jpeg' && format !== 'png' && format !== 'webp') throw new Error('type');
    return await image
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
  } catch {
    throw new AppError('VALIDATION_FAILED', {
      fields: { photo: ['Upload a JPEG, PNG or WebP photo.'] },
    });
  }
}
