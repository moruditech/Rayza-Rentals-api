import type { ObjectBucket } from '../storage/index.js';

/** Cloudinary's free plan refuses a file over 10 MB, so bigger backups are stored in parts. */
export const PART_BYTES = 9 * 1024 * 1024;
const PARTS_MAGIC = Buffer.from('RZBP');

export const backupKey = (name: string): string => `backups/rayza-${name}.rzb`;
const partKey = (name: string, part: number): string => `${backupKey(name)}.part${part}`;

/** The number of parts, or 0 if the file is a whole backup. */
function partsIn(file: Buffer): number {
  if (file.length !== PARTS_MAGIC.length + 2) return 0;
  return file.subarray(0, PARTS_MAGIC.length).equals(PARTS_MAGIC)
    ? file.readUInt16BE(PARTS_MAGIC.length)
    : 0;
}

const put = (bucket: ObjectBucket, key: string, body: Buffer) =>
  bucket.put(key, body, { contentType: 'application/octet-stream' });

export async function saveArchive(
  bucket: ObjectBucket,
  name: string,
  archive: Buffer,
  partBytes: number = PART_BYTES,
): Promise<void> {
  if (archive.length <= partBytes) return put(bucket, backupKey(name), archive);
  const parts = Math.ceil(archive.length / partBytes);
  for (let part = 0; part < parts; part += 1) {
    await put(
      bucket,
      partKey(name, part + 1),
      archive.subarray(part * partBytes, (part + 1) * partBytes),
    );
  }
  // Written last, so a backup that was cut short is never taken for a whole one.
  const index = Buffer.alloc(PARTS_MAGIC.length + 2);
  PARTS_MAGIC.copy(index);
  index.writeUInt16BE(parts, PARTS_MAGIC.length);
  await put(bucket, backupKey(name), index);
}

export async function loadArchive(bucket: ObjectBucket, name: string): Promise<Buffer> {
  const file = await bucket.get(backupKey(name));
  const parts = partsIn(file);
  if (parts === 0) return file;
  const pieces: Buffer[] = [];
  for (let part = 1; part <= parts; part += 1) {
    pieces.push(await bucket.get(partKey(name, part)));
  }
  return Buffer.concat(pieces);
}

/** Removing a backup that does not exist does nothing. */
export async function removeArchive(bucket: ObjectBucket, name: string): Promise<void> {
  const file = await bucket.get(backupKey(name)).catch(() => null);
  if (file === null) return;
  for (let part = 1; part <= partsIn(file); part += 1) {
    await bucket.delete(partKey(name, part));
  }
  await bucket.delete(backupKey(name));
}
