import type { Db } from 'mongodb';
import { dataCollectionNames } from '../platform/backup/index.js';

/** Areas, the encryption data keys, and the users, of which one is kept. */
const KEPT = new Set(['locations', 'dataKeys', 'users']);

/**
 * Removes test data before the first real landlord. Everything goes except areas, data keys and
 * the one super administrator whose email index is given. With remove false it only counts.
 */
export async function removeTestData(
  db: Db,
  keepEmailIdx: Buffer,
  remove: boolean,
): Promise<Record<string, number>> {
  const users = db.collection('users');
  const keep = await users.findOne({
    emailIdx: keepEmailIdx,
    role: 'admin',
    staffRole: { $in: [null, 'super_admin'] },
  });
  if (keep === null) {
    throw new Error('No super administrator has that email. Nothing was changed.');
  }

  const counts: Record<string, number> = {};
  for (const name of await dataCollectionNames(db)) {
    if (KEPT.has(name)) continue;
    const collection = db.collection(name);
    counts[name] = remove
      ? (await collection.deleteMany({})).deletedCount
      : await collection.countDocuments();
  }
  const others = { _id: { $ne: keep._id } };
  counts['users'] = remove
    ? (await users.deleteMany(others)).deletedCount
    : await users.countDocuments(others);
  return counts;
}
