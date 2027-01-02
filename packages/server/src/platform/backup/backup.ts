import { sastDay } from '../clock/index.js';
import type { Db } from 'mongodb';
import type { ObjectStorage } from '../storage/index.js';
import { createArchive } from './archive.js';
import { removeArchive, saveArchive } from './store.js';

export const BACKUP_KEEP_DAYS = 30;
export const SAFETY_COPIES_COLLECTION = 'safetyCopies';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface BackupDeps {
  db: Db;
  storage: ObjectStorage;
  passphrase: string;
  now: Date;
}

export interface BackupResult {
  name: string;
  bytes: number;
}

interface SafetyCopy {
  _id: string;
  at: Date;
}

/** Stores the backup file. */
export async function storeArchive(deps: BackupDeps, name: string): Promise<Buffer> {
  const archive = await createArchive(deps.db, deps.passphrase);
  await saveArchive(deps.storage.privateBucket, name, archive);
  return archive;
}

/** The copy made before data is removed or replaced. It expires like any backup. */
export async function storeSafetyCopy(
  deps: BackupDeps,
  reason: 'before-cleanup' | 'before-restore',
): Promise<string> {
  const name = `${reason}-${deps.now.getTime()}`;
  await storeArchive(deps, name);
  await deps.db
    .collection<SafetyCopy>(SAFETY_COPIES_COLLECTION)
    .insertOne({ _id: name, at: deps.now });
  return name;
}

async function removeOldSafetyCopies(deps: BackupDeps): Promise<void> {
  const copies = deps.db.collection<SafetyCopy>(SAFETY_COPIES_COLLECTION);
  const before = new Date(deps.now.getTime() - BACKUP_KEEP_DAYS * DAY_MS);
  for (const { _id } of await copies.find({ at: { $lt: before } }).toArray()) {
    await removeArchive(deps.storage.privateBucket, _id);
    await copies.deleteOne({ _id });
  }
}

/** Makes today's backup, keeps it in private storage and removes expired ones. */
export async function runBackup(deps: BackupDeps): Promise<BackupResult> {
  const day = sastDay(deps.now);
  const archive = await storeArchive(deps, day);

  // A few days back as well, in case some runs were missed.
  for (let age = BACKUP_KEEP_DAYS + 1; age <= BACKUP_KEEP_DAYS + 7; age += 1) {
    const old = sastDay(new Date(deps.now.getTime() - age * DAY_MS));
    await removeArchive(deps.storage.privateBucket, old).catch(() => undefined);
  }
  await removeOldSafetyCopies(deps);
  return { name: day, bytes: archive.length };
}
