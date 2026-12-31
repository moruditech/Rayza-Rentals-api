// Shared start-up for the maintenance scripts.
import { compose } from '../dist/app/composition-root.js';

export async function connect(required) {
  const composed = compose({ env: process.env });
  const { db, config } = composed.platform;
  const names = {
    mongodbUri: 'MONGODB_URI',
    kek: 'CRYPTO_KEK_CURRENT and CRYPTO_KEK_V<n>',
    blindIndexKey: 'CRYPTO_BLIND_INDEX_KEY',
    nameIndexKey: 'CRYPTO_NAME_INDEX_KEY',
    backup: 'BACKUP_PASSPHRASE and BACKUP_EMAIL',
  };
  const missing = required.filter((key) => config[key] === null).map((key) => names[key]);
  if (missing.length > 0) {
    console.error(`Missing or invalid settings: ${missing.join(', ')}`);
    process.exit(1);
  }
  db.start();
  const started = Date.now();
  while (db.status() !== 'ready') {
    if (Date.now() - started > 30_000) {
      console.error('Could not connect to the database within 30 seconds.');
      await db.close();
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return composed;
}

/** For the backup, cleanup and restore scripts. */
export async function connectForBackup() {
  const composed = await connect(['mongodbUri', 'blindIndexKey', 'backup']);
  const { platform } = composed;
  const deps = {
    db: platform.db.get(),
    storage: platform.storage,
    email: platform.email,
    passphrase: platform.config.backup.passphrase,
    recipient: platform.config.backup.email,
    now: new Date(),
  };
  return { platform, deps };
}

export async function finish(platform) {
  await platform.db.close();
  process.exit(process.exitCode ?? 0);
}
