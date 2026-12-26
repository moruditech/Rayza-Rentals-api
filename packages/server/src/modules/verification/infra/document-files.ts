import sharp from 'sharp';
import { AppError } from '../../../shared/index.js';

export interface CleanFile {
  bytes: Buffer;
  contentType: 'image/jpeg' | 'application/pdf';
}

const reject = (message: string): AppError =>
  new AppError('VALIDATION_FAILED', { fields: { documents: [message] } });

/**
 * Judges a document by its content, not its name (NFR-S5). Photos are turned upright and re-encoded,
 * which removes EXIF data such as GPS position. PDFs are stored as received.
 */
export async function cleanDocument(input: Buffer): Promise<CleanFile> {
  if (input.subarray(0, 5).toString('latin1') === '%PDF-') {
    return { bytes: input, contentType: 'application/pdf' };
  }
  try {
    const image = sharp(input, { limitInputPixels: 24_000_000 });
    const { format } = await image.metadata();
    if (format !== 'jpeg' && format !== 'png' && format !== 'webp') throw new Error('type');
    const bytes = await image
      .rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    return { bytes, contentType: 'image/jpeg' };
  } catch {
    throw reject('Upload a photo (JPEG, PNG or WebP) or a PDF.');
  }
}
