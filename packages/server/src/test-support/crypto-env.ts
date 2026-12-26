import { MongoClient, type Db } from 'mongodb';
import { fixedClock } from '../platform/clock/index.js';
import { loadConfig, type AppConfig } from '../platform/config/index.js';
import { createCrypto, type Crypto } from '../platform/crypto/index.js';
import { startTestMongo, type TestMongo } from './mongo.js';

export const KEY_1 = Buffer.alloc(32, 11).toString('base64');
export const KEY_2 = Buffer.alloc(32, 22).toString('base64');
export const BLIND_KEY = Buffer.alloc(32, 33).toString('base64');
export const NAME_KEY = Buffer.alloc(32, 44).toString('base64');

export function cryptoConfig(extra: Record<string, string> = {}): AppConfig {
  return loadConfig({
    CRYPTO_KEK_V1: KEY_1,
    CRYPTO_KEK_CURRENT: '1',
    CRYPTO_BLIND_INDEX_KEY: BLIND_KEY,
    CRYPTO_NAME_INDEX_KEY: NAME_KEY,
    ...extra,
  });
}

export interface CryptoEnv {
  db: Db;
  clock: ReturnType<typeof fixedClock>;
  build(config?: AppConfig): Crypto;
  stop(): Promise<void>;
}

/** A real MongoDB plus helpers to build a Crypto bundle against it. */
export async function startCryptoEnv(): Promise<CryptoEnv> {
  const mongo: TestMongo = await startTestMongo('crypto_test');
  const client = new MongoClient(mongo.uri);
  await client.connect();
  const db = client.db();
  const clock = fixedClock('2026-12-10T08:00:00.000Z');
  const build = (config: AppConfig = cryptoConfig()): Crypto =>
    createCrypto({ config, clock, getDb: () => db });
  await build().dataKeys.ensureIndexes(db);
  return {
    db,
    clock,
    build,
    stop: async () => {
      await client.close();
      await mongo.stop();
    },
  };
}
