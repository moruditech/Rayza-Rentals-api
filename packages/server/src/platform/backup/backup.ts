import { sastDay } from '../clock/index.js';
import type { Db } from 'mongodb';
import type { ObjectStorage } from '../storage/index.js';
import { createArchive } from './archive.js';

export const BACKUP_KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export const backupKey = (name: string): string => `backups/rayza-${name}.rzb`;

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

/** Stores the backup file. Also used on its own before data is removed. */
export async function storeArchive(deps: BackupDeps, name: string): Promise<Buffer> {
  const archive = await createArchive(deps.db, deps.passphrase);
  await deps.storage.privateBucket.put(backupKey(name), archive, {
    contentType: 'application/octet-stream',
  });
  return archive;
}

/** Makes today's backup, keeps it in private storage and removes expired ones. */
export async function runBackup(deps: BackupDeps): Promise<BackupResult> {
  const day = sastDay(deps.now);
  const archive = await storeArchive(deps, day);

  // A few days back as well, in case some runs were missed.
  for (let age = BACKUP_KEEP_DAYS + 1; age <= BACKUP_KEEP_DAYS + 7; age += 1) {
    const old = sastDay(new Date(deps.now.getTime() - age * DAY_MS));
    await deps.storage.privateBucket.delete(backupKey(old)).catch(() => undefined);
  }
  return { name: day, bytes: archive.length };
}
