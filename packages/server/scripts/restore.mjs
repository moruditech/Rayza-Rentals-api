// Replaces the data with a stored backup. The current data is backed up first.
//
//   node packages/server/scripts/restore.mjs 2026-12-30 2026-12-31
//
// The first value is the backup's name, the second today's date.
import { ObjectId } from 'mongodb';
import {
  deletedAccountIds,
  loadArchive,
  restoreArchive,
  storeSafetyCopy,
} from '../dist/platform/backup/index.js';
import { sastDay } from '../dist/platform/clock/index.js';
import { connectForBackup, finish } from './lib.mjs';

const [name, date] = process.argv.slice(2);
const today = sastDay(new Date());
if (!name) {
  console.error('Use: restore.mjs <backup name> <today>');
  process.exit(1);
}
if (date !== today) {
  console.log(`Restore skipped: the date in the command is not today (${today}).`);
  process.exit(0);
}

const { platform, apis, deps } = await connectForBackup();
try {
  const archive = await loadArchive(deps.storage.privateBucket, name);
  const safety = await storeSafetyCopy(deps, 'before-restore');
  console.log(`Current data stored first: ${safety}`);
  const restored = await restoreArchive(deps.db, archive, deps.passphrase);
  console.log(`Restored ${name}:`);
  for (const [collection, count] of Object.entries(restored)) {
    console.log(`  ${collection}: ${count}`);
  }
  // A backup can hold accounts that were deleted after it was made.
  let again = 0;
  for (const userId of await deletedAccountIds(deps.db, deps.storage)) {
    const _id = new ObjectId(userId);
    if ((await deps.db.collection('users').countDocuments({ _id })) === 0) continue;
    await apis.landlords.deleteData({ userId });
    again += 1;
  }
  console.log(`Deleted again: ${again} account(s).`);
} catch (error) {
  console.error(`Failed: ${error?.message ?? error}`);
  process.exitCode = 1;
}
await finish(platform);
