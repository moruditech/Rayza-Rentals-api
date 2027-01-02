import type { Db } from 'mongodb';
import type { ObjectStorage } from '../storage/index.js';

/**
 * The accounts that were deleted, by ID only. A backup still holds them, so after a restore they
 * are deleted again. A copy is kept in storage in case the whole database is lost.
 * Neither place is part of a backup, and a restore does not touch them.
 */
export const DELETED_ACCOUNTS_COLLECTION = 'deletedAccounts';
const LEDGER_KEY = 'backups/deleted-accounts.json';

interface Entry {
  _id: string;
  at: Date;
}

const entries = (db: Db) => db.collection<Entry>(DELETED_ACCOUNTS_COLLECTION);

async function storedIds(storage: ObjectStorage): Promise<string[]> {
  try {
    const file = await storage.privateBucket.get(LEDGER_KEY);
    const ids: unknown = JSON.parse(file.toString('utf8'));
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch (error) {
    if ((error as { code?: unknown }).code === 'NOT_FOUND') return [];
    throw error;
  }
}

/** Every deleted account the database or storage knows of. */
export async function deletedAccountIds(db: Db, storage: ObjectStorage): Promise<string[]> {
  const local = (await entries(db).find().toArray()).map((entry) => entry._id);
  return [...new Set([...local, ...(await storedIds(storage))])];
}

export async function recordDeletedAccount(
  db: Db,
  storage: ObjectStorage,
  userId: string,
  now: Date,
): Promise<void> {
  await entries(db).updateOne({ _id: userId }, { $setOnInsert: { at: now } }, { upsert: true });
  const ids = await deletedAccountIds(db, storage);
  await storage.privateBucket.put(LEDGER_KEY, Buffer.from(JSON.stringify(ids)), {
    contentType: 'application/json',
  });
}
