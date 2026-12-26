import { randomBytes } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { MS_PER_DAY, type Clock } from '../clock/index.js';
import { KEY_LENGTH } from './aead.js';
import { toBuffer } from './bytes.js';
import { CryptoError } from './errors.js';
import type { KeyProvider, WrappedKey } from './key-provider.js';

export const DATA_KEYS_COLLECTION = 'dataKeys';
/** Daily IP keys live for two days so both instances share one during a deploy overlap (8.7). */
export const DAILY_KEY_LIFETIME_MS = 2 * MS_PER_DAY;
/** Unwrapped keys are cached briefly so a field read does not unwrap a key each time. Proposed. */
export const KEY_CACHE_TTL_MS = 60_000;
const KEY_CACHE_MAX = 500;
const DEK_ID_BYTES = 16;

export interface UnwrappedKey {
  /** 32 hex characters; the stored form is the 16 raw bytes (Implementation Plan 8.2). */
  readonly id: string;
  readonly key: Buffer;
}

interface DataKeyDoc {
  _id: string;
  purpose: 'user' | 'daily-ip';
  ownerId?: string;
  day?: string;
  kekVersion: number;
  nonce: Buffer;
  wrapped: Buffer;
  tag: Buffer;
  createdAt: Date;
  expiresAt?: Date;
}

export interface DataKeyStore {
  /** The key that encrypts this user's data. Created on first use. One per user, never shared. */
  getOrCreateUserKey(ownerId: string): Promise<UnwrappedKey>;
  /** Any key by ID. Throws CryptoError KEY_NOT_FOUND if it was destroyed. */
  getKeyById(id: string): Promise<Buffer>;
  /** POPIA deletion by destroying the key (NFR-L4). Returns false if the user had none. */
  destroyUserKey(ownerId: string): Promise<boolean>;
  /** The HMAC key used to pseudonymise visitor IPs for one SAST day (YYYY-MM-DD). */
  getDailyIpKey(day: string): Promise<UnwrappedKey>;
  /** Re-wraps every data key under the current KEK version. Run after adding a new KEK. */
  rewrapAll(): Promise<{ rewrapped: number; alreadyCurrent: number }>;
  ensureIndexes(db: Db): Promise<void>;
}

export interface DataKeyStoreOptions {
  getDb: () => Db;
  keyProvider: KeyProvider;
  clock: Clock;
}

const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

export function createDataKeyStore(options: DataKeyStoreOptions): DataKeyStore {
  const { getDb, keyProvider, clock } = options;
  const cache = new Map<string, { key: Buffer; expiresAt: number }>();

  const collection = (): Collection<DataKeyDoc> =>
    getDb().collection<DataKeyDoc>(DATA_KEYS_COLLECTION);

  const wrappedFrom = (doc: DataKeyDoc): WrappedKey => ({
    kekVersion: doc.kekVersion,
    nonce: toBuffer(doc.nonce),
    ciphertext: toBuffer(doc.wrapped),
    tag: toBuffer(doc.tag),
  });

  function remember(id: string, key: Buffer): void {
    if (cache.size >= KEY_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(id, { key, expiresAt: clock.now().getTime() + KEY_CACHE_TTL_MS });
  }

  function unwrapDoc(doc: DataKeyDoc): UnwrappedKey {
    const key = keyProvider.unwrap(wrappedFrom(doc), doc._id);
    remember(doc._id, key);
    return { id: doc._id, key };
  }

  function newDoc(base: Pick<DataKeyDoc, 'purpose'> & Partial<DataKeyDoc>): {
    doc: DataKeyDoc;
    key: Buffer;
  } {
    const id = randomBytes(DEK_ID_BYTES).toString('hex');
    const key = randomBytes(KEY_LENGTH);
    const wrapped = keyProvider.wrap(key, id);
    const doc: DataKeyDoc = {
      ...base,
      _id: id,
      kekVersion: wrapped.kekVersion,
      nonce: wrapped.nonce,
      wrapped: wrapped.ciphertext,
      tag: wrapped.tag,
      createdAt: clock.now(),
    };
    return { doc, key };
  }

  async function getOrCreate(
    filter: Partial<DataKeyDoc> & Pick<DataKeyDoc, 'purpose'>,
    extra: Partial<DataKeyDoc>,
  ): Promise<UnwrappedKey> {
    const existing = await collection().findOne(filter);
    if (existing !== null) return unwrapDoc(existing);

    const { doc, key } = newDoc({ ...filter, ...extra });
    try {
      await collection().insertOne(doc);
      remember(doc._id, key);
      return { id: doc._id, key };
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      // Another request or instance created it first: use theirs.
      const winner = await collection().findOne(filter);
      if (winner === null) throw error;
      return unwrapDoc(winner);
    }
  }

  return {
    getOrCreateUserKey: (ownerId) => getOrCreate({ purpose: 'user', ownerId }, {}),

    getKeyById: async (id) => {
      const cached = cache.get(id);
      if (cached !== undefined && cached.expiresAt > clock.now().getTime()) return cached.key;
      cache.delete(id);
      const doc = await collection().findOne({ _id: id });
      if (doc === null) throw new CryptoError('KEY_NOT_FOUND', 'Data key not found');
      return unwrapDoc(doc).key;
    },

    destroyUserKey: async (ownerId) => {
      const doc = await collection().findOneAndDelete({ purpose: 'user', ownerId });
      if (doc === null) return false;
      cache.delete(doc._id);
      return true;
    },

    getDailyIpKey: (day) =>
      getOrCreate(
        { purpose: 'daily-ip', day },
        { expiresAt: new Date(clock.now().getTime() + DAILY_KEY_LIFETIME_MS) },
      ),

    rewrapAll: async () => {
      let rewrapped = 0;
      let alreadyCurrent = 0;
      for await (const doc of collection().find({})) {
        if (doc.kekVersion === keyProvider.currentVersion) {
          alreadyCurrent += 1;
          continue;
        }
        const key = keyProvider.unwrap(wrappedFrom(doc), doc._id);
        const wrapped = keyProvider.wrap(key, doc._id);
        // Only replace if nobody else changed it meanwhile.
        const result = await collection().updateOne(
          { _id: doc._id, kekVersion: doc.kekVersion },
          {
            $set: {
              kekVersion: wrapped.kekVersion,
              nonce: wrapped.nonce,
              wrapped: wrapped.ciphertext,
              tag: wrapped.tag,
            },
          },
        );
        if (result.modifiedCount === 1) rewrapped += 1;
        cache.delete(doc._id);
      }
      return { rewrapped, alreadyCurrent };
    },

    ensureIndexes: async (db) => {
      const keys = db.collection(DATA_KEYS_COLLECTION);
      await keys.createIndex(
        { ownerId: 1 },
        { unique: true, partialFilterExpression: { purpose: 'user' }, name: 'user_owner_unique' },
      );
      await keys.createIndex(
        { day: 1 },
        {
          unique: true,
          partialFilterExpression: { purpose: 'daily-ip' },
          name: 'daily_ip_day_unique',
        },
      );
      await keys.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expires_ttl' });
      await keys.createIndex({ kekVersion: 1 }, { name: 'kek_version' });
    },
  };
}
