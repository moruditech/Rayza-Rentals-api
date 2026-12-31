import { sastDay } from '../clock/index.js';
import type { Db } from 'mongodb';
import type { EmailProvider } from '../email/index.js';
import type { ObjectStorage } from '../storage/index.js';
import { createArchive } from './archive.js';

export const BACKUP_KEEP_DAYS = 30;
/** Mailjet accepts 15 MB per email, and an attachment grows by a third when encoded. */
const LARGEST_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

export const backupKey = (name: string): string => `backups/rayza-${name}.rzb`;

export interface BackupDeps {
  db: Db;
  storage: ObjectStorage;
  email: EmailProvider;
  passphrase: string;
  recipient: string;
  now: Date;
}

export interface BackupResult {
  name: string;
  bytes: number;
  stored: boolean;
  emailed: boolean;
}

/** Stores the backup file. Also used on its own before data is removed. */
export async function storeArchive(deps: BackupDeps, name: string): Promise<Buffer> {
  const archive = await createArchive(deps.db, deps.passphrase);
  await deps.storage.privateBucket.put(backupKey(name), archive, {
    contentType: 'application/octet-stream',
  });
  return archive;
}

/**
 * Makes today's backup, keeps it in private storage and emails a copy. The two copies are
 * independent: one failing does not stop the other.
 */
export async function runBackup(deps: BackupDeps): Promise<BackupResult> {
  const day = sastDay(deps.now);
  const archive = await createArchive(deps.db, deps.passphrase);

  let stored = false;
  try {
    await deps.storage.privateBucket.put(backupKey(day), archive, {
      contentType: 'application/octet-stream',
    });
    stored = true;
  } catch {
    // Reported in the result.
  }

  let emailed = false;
  if (archive.length <= LARGEST_ATTACHMENT_BYTES) {
    const sent = await deps.email.send({
      to: { email: deps.recipient },
      subject: `Rayza backup ${day}`,
      text: `The database backup of ${day} is attached. It opens only with your backup passphrase.`,
      customId: `backup-${day}`,
      attachments: [
        {
          filename: `rayza-${day}.rzb`,
          contentType: 'application/octet-stream',
          content: archive,
        },
      ],
    });
    emailed = sent.ok;
  }

  // A few days back as well, in case some runs were missed.
  if (stored) {
    for (let age = BACKUP_KEEP_DAYS + 1; age <= BACKUP_KEEP_DAYS + 7; age += 1) {
      const old = sastDay(new Date(deps.now.getTime() - age * DAY_MS));
      await deps.storage.privateBucket.delete(backupKey(old)).catch(() => undefined);
    }
  }
  return { name: day, bytes: archive.length, stored, emailed };
}
