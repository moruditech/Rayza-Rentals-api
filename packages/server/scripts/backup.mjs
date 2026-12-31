// Makes a backup now, the same as the daily one.
//
//   node packages/server/scripts/backup.mjs
import { runBackup } from '../dist/platform/backup/index.js';
import { connectForBackup, finish } from './lib.mjs';

const { platform, deps } = await connectForBackup();
try {
  const result = await runBackup(deps);
  console.log(
    `Backup ${result.name}: ${result.bytes} bytes. ` +
      `Stored: ${result.stored ? 'yes' : 'NO'}. Emailed: ${result.emailed ? 'yes' : 'NO'}.`,
  );
  if (!result.stored || !result.emailed) process.exitCode = 1;
} catch (error) {
  console.error(`Failed: ${error?.message ?? error}`);
  process.exitCode = 1;
}
await finish(platform);
