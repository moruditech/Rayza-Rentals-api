import sharp from 'sharp';

/** A JPEG with stripes, so different seeds give clearly different pictures. */
export async function stripedJpeg(
  options: {
    width?: number;
    height?: number;
    seed?: number;
    orientation?: number;
    gps?: boolean;
  } = {},
): Promise<Buffer> {
  const { width = 800, height = 600, seed = 0 } = options;
  const stripes = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const band = Math.floor((seed % 2 === 0 ? x : y) / (40 + seed * 17)) % 2;
      const i = (y * width + x) * 3;
      stripes[i] = band === 0 ? 220 : 30 + seed * 20;
      stripes[i + 1] = band === 0 ? 200 - seed * 10 : 60;
      stripes[i + 2] = (x + y + seed * 40) % 255;
    }
  }
  let image = sharp(stripes, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 });
  if (options.gps === true) {
    image = image.withExif({
      IFD0: { Orientation: String(options.orientation ?? 1), Make: 'TestPhone' },
      IFD3: {
        GPSLatitudeRef: 'S',
        GPSLatitude: '25/1 52/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '29/1 14/1 0/1',
      },
    });
  } else if (options.orientation !== undefined) {
    image = image.withMetadata({ orientation: options.orientation });
  }
  return image.toBuffer();
}

export const solidPng = (width: number, height: number): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: 10, g: 120, b: 200 } } })
    .png()
    .toBuffer();

export const solidWebp = (width: number, height: number): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 10 } } })
    .webp()
    .toBuffer();

/** A smooth, photo-like picture: seeded random colour blobs, scaled up. Different seeds give different pictures. */
export async function blobJpeg(seed: number, width = 1600, height = 1200): Promise<Buffer> {
  let state = seed * 2654435761 + 12345;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const small = Buffer.alloc(12 * 9 * 3);
  for (let i = 0; i < small.length; i += 1) small[i] = Math.floor(next() * 256);
  return sharp(small, { raw: { width: 12, height: 9, channels: 3 } })
    .resize(width, height, { kernel: 'cubic' })
    .jpeg({ quality: 90 })
    .toBuffer();
}
