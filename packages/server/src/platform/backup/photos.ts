import type { Db } from 'mongodb';
import type { ObjectBucket } from '../storage/index.js';

/** Which photos have a copy in the second account, and when a photo stopped being used. */
export const PHOTO_COPIES_COLLECTION = 'photoCopies';
const KEEP_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;

interface Copy {
  _id: string;
  unusedSince?: Date;
}

export interface PhotoCopyDeps {
  db: Db;
  source: ObjectBucket;
  target: ObjectBucket;
  /** Every photo the rooms use now. */
  keys: readonly string[];
  now: Date;
  /** The most to copy in one run. The rest follow the next night. */
  limit?: number;
}

const contentType = (key: string) => (key.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

/** Copies new photos, and removes copies 30 days after the photo was deleted. */
export async function copyPhotos(deps: PhotoCopyDeps) {
  const copies = deps.db.collection<Copy>(PHOTO_COPIES_COLLECTION);
  const known = new Map((await copies.find().toArray()).map((copy) => [copy._id, copy]));
  const wanted = new Set(deps.keys);
  const result = { copied: 0, removed: 0, failed: 0 };

  for (const key of wanted) {
    const copy = known.get(key);
    if (copy !== undefined) {
      if (copy.unusedSince !== undefined) {
        await copies.updateOne({ _id: key }, { $unset: { unusedSince: '' } });
      }
      continue;
    }
    if (result.copied >= (deps.limit ?? 300)) continue;
    try {
      const photo = await deps.source.get(key);
      await deps.target.put(key, photo, { contentType: contentType(key) });
      await copies.insertOne({ _id: key });
      result.copied += 1;
    } catch {
      result.failed += 1;
    }
  }

  for (const [key, copy] of known) {
    if (wanted.has(key)) continue;
    if (copy.unusedSince === undefined) {
      await copies.updateOne({ _id: key }, { $set: { unusedSince: deps.now } });
    } else if (deps.now.getTime() - copy.unusedSince.getTime() >= KEEP_UNUSED_MS) {
      await deps.target.delete(key);
      await copies.deleteOne({ _id: key });
      result.removed += 1;
    }
  }
  return result;
}

/** Puts every copied photo back. Returns how many could not be restored. */
export async function restorePhotos(deps: {
  db: Db;
  source: ObjectBucket;
  target: ObjectBucket;
}): Promise<{ restored: number; failed: number }> {
  const result = { restored: 0, failed: 0 };
  for (const { _id: key } of await deps.db
    .collection<Copy>(PHOTO_COPIES_COLLECTION)
    .find()
    .toArray()) {
    try {
      const photo = await deps.source.get(key);
      await deps.target.put(key, photo, { contentType: contentType(key) });
      result.restored += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}
