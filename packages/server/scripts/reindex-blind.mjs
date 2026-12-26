// Recomputes the email, mobile and name indexes after an index key is replaced (Implementation Plan 8.9).
// Suspend the web service first, set the new key, run this, then start the service again.
//
//   npm run build && npm run reindex-blind -w @rayza/server
import { connect } from './lib.mjs';

const { platform, apis } = await connect(['mongodbUri', 'kek', 'blindIndexKey', 'nameIndexKey']);
try {
  const identity = await apis.identity.reindex();
  const profiles = await apis.landlords.reindex();
  console.log(
    `Users: ${identity.users}. Contact requests: ${identity.contactRequests}. Profiles: ${profiles}.`,
  );
  console.log(
    'Blocklist entries are stored only as hashes and cannot be recomputed. Add them again.',
  );
} catch (error) {
  console.error(`Reindex failed: ${error?.message ?? error}. It is safe to run again.`);
  process.exitCode = 1;
} finally {
  await platform.db.close();
}
