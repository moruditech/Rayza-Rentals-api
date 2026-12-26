// Re-encrypts every data key with the current master key (Implementation Plan 8.9).
//
//   1. Add CRYPTO_KEK_V<n+1>, keep the old one, set CRYPTO_KEK_CURRENT to n+1, redeploy.
//   2. npm run build && npm run rewrap-keys -w @rayza/server
//   3. Remove the old key only after this reports no errors.
import { connect } from './lib.mjs';

const { platform } = await connect(['mongodbUri', 'kek']);
try {
  const { rewrapped, alreadyCurrent } = await platform.crypto.dataKeys.rewrapAll();
  console.log(`Rewrapped: ${rewrapped}. Already on the current key: ${alreadyCurrent}.`);
} catch (error) {
  console.error(`Rewrap failed: ${error?.message ?? error}. Keep the old key and run it again.`);
  process.exitCode = 1;
} finally {
  await platform.db.close();
}
