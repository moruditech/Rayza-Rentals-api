// Removes test data before the first real landlord. A backup is taken before anything is deleted.
//
//   node packages/server/scripts/cleanup.mjs preview you@example.com
//   node packages/server/scripts/cleanup.mjs delete you@example.com 2026-12-31
//
// "delete" needs today's date, so a command left behind in a build cannot delete data later.
import { removeTestData } from '../dist/app/maintenance.js';
import { storeArchive } from '../dist/platform/backup/index.js';
import { sastDay } from '../dist/platform/clock/index.js';
import { connectForBackup, finish } from './lib.mjs';

const [mode, email, date] = process.argv.slice(2);
const today = sastDay(new Date());
if ((mode !== 'preview' && mode !== 'delete') || !email) {
  console.error('Use: cleanup.mjs preview|delete <super admin email> [today, for delete]');
  process.exit(1);
}
// Not an error: a command left in the build command must not stop later deploys.
if (mode === 'delete' && date !== today) {
  console.log(`Cleanup skipped: the date in the command is not today (${today}).`);
  process.exit(0);
}

const { platform, deps } = await connectForBackup();
try {
  const emailIdx = platform.crypto.blindIndex.email(email);
  // Stops here if the email is not a super administrator.
  const preview = await removeTestData(deps.db, emailIdx, false);
  let counts = preview;
  if (mode === 'delete') {
    const name = `before-cleanup-${Date.now()}`;
    await storeArchive(deps, name);
    console.log(`Backup stored first: ${name}`);
    counts = await removeTestData(deps.db, emailIdx, true);
  }
  console.log(mode === 'delete' ? 'DELETED' : 'PREVIEW: nothing was changed. Would delete:');
  for (const [name, count] of Object.entries(counts)) console.log(`  ${name}: ${count}`);
} catch (error) {
  console.error(`Failed: ${error?.message ?? error}`);
  process.exitCode = 1;
}
await finish(platform);
