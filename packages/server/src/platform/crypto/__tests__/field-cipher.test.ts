import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../config/index.js';
import { CryptoError } from '../index.js';
import {
  cryptoConfig,
  KEY_2,
  startCryptoEnv,
  type CryptoEnv,
} from '../../../test-support/crypto-env.js';

let env: CryptoEnv;
beforeAll(async () => {
  env = await startCryptoEnv();
});
afterAll(async () => {
  await env.stop();
});

const ctx = { collection: 'users', field: 'email', docId: '665f1c2e8b3a4d0012345678' };

describe('FieldCipher: round trip', () => {
  it('encrypts and decrypts text, including Unicode', async () => {
    const { fieldCipher } = env.build();
    for (const text of ['thabo@example.com', '', 'Nomsa Dlamini-Zulu', 'Zoë 🏠 住所']) {
      const stored = await fieldCipher.encryptString(text, 'user-1', ctx);
      expect(await fieldCipher.decryptString(stored, ctx)).toBe(text);
    }
  });

  it('encrypts bytes and JSON', async () => {
    const { fieldCipher } = env.build();
    const bytes = Buffer.from([0, 1, 2, 255, 254]);
    expect(
      await fieldCipher.decryptBytes(await fieldCipher.encryptBytes(bytes, 'user-1', ctx), ctx),
    ).toEqual(bytes);
    const payload = { to: 'a@example.com', link: 'https://x.example/verify' };
    const stored = await fieldCipher.encryptJson(payload, 'user-1', ctx);
    expect(await fieldCipher.decryptJson(stored, ctx)).toEqual(payload);
  });

  it('stores only ciphertext in the documented layout', async () => {
    const { fieldCipher } = env.build();
    const plaintext = 'thabo@example.com';
    const stored = await fieldCipher.encryptString(plaintext, 'user-1', ctx);
    // 1 version byte + 16 key ID + 12 nonce + ciphertext (same length as plaintext) + 16 tag
    expect(stored.length).toBe(1 + 16 + 12 + Buffer.byteLength(plaintext) + 16);
    expect(stored[0]).toBe(1);
    expect(stored.includes(Buffer.from(plaintext))).toBe(false);
  });

  it('uses a new nonce every time, so equal values give different ciphertext', async () => {
    const { fieldCipher } = env.build();
    const a = await fieldCipher.encryptString('same', 'user-1', ctx);
    const b = await fieldCipher.encryptString('same', 'user-1', ctx);
    expect(a.equals(b)).toBe(false);
    expect(a.subarray(17, 29).equals(b.subarray(17, 29))).toBe(false);
  });

  it('reads a value that the database returns as BSON Binary', async () => {
    const { fieldCipher } = env.build();
    const collection = env.db.collection('roundtrip');
    await collection.insertOne({
      _id: 'doc1' as never,
      value: await fieldCipher.encryptString('hello', 'user-1', ctx),
    });
    const doc = await collection.findOne({ _id: 'doc1' as never });
    expect(await fieldCipher.decryptString(doc?.['value'], ctx)).toBe('hello');
  });
});

describe('FieldCipher: tamper detection', () => {
  it('rejects a change to any single byte of the stored value', async () => {
    const { fieldCipher } = env.build();
    const stored = await fieldCipher.encryptString('thabo@example.com', 'user-1', ctx);
    for (let position = 0; position < stored.length; position += 1) {
      const changed = Buffer.from(stored);
      changed[position] = (changed[position] ?? 0) ^ 0x01;
      await expect(
        fieldCipher.decryptString(changed, ctx),
        `byte ${position}`,
      ).rejects.toBeInstanceOf(CryptoError);
    }
  });

  it('rejects truncated and empty values', async () => {
    const { fieldCipher } = env.build();
    const stored = await fieldCipher.encryptString('abc', 'user-1', ctx);
    await expect(fieldCipher.decryptString(stored.subarray(0, 20), ctx)).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    });
    await expect(fieldCipher.decryptString(Buffer.alloc(0), ctx)).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    });
  });

  it('rejects wrong associated data: another collection, field or record', async () => {
    const { fieldCipher } = env.build();
    const stored = await fieldCipher.encryptString('thabo@example.com', 'user-1', ctx);
    for (const wrong of [
      { ...ctx, collection: 'landlordProfiles' },
      { ...ctx, field: 'mobile' },
      { ...ctx, docId: '665f1c2e8b3a4d0012345679' },
    ]) {
      await expect(fieldCipher.decryptString(stored, wrong)).rejects.toMatchObject({
        code: 'TAMPERED',
      });
    }
  });

  it('gives each user a different data key', async () => {
    const { dataKeys } = env.build();
    const a = await dataKeys.getOrCreateUserKey('user-a');
    const b = await dataKeys.getOrCreateUserKey('user-b');
    expect(a.id).not.toBe(b.id);
    expect(a.key.equals(b.key)).toBe(false);
    expect((await dataKeys.getOrCreateUserKey('user-a')).id).toBe(a.id);
  });
});

describe('data keys', () => {
  it('stores keys wrapped, never in clear', async () => {
    const crypto = env.build();
    const { id, key } = await crypto.dataKeys.getOrCreateUserKey('user-wrap');
    const doc = await env.db.collection('dataKeys').findOne({ _id: id as never });
    expect(doc).not.toBeNull();
    expect(JSON.stringify(doc)).not.toContain(key.toString('base64'));
    const stored = Buffer.from((doc?.['wrapped'] as { buffer: Uint8Array }).buffer);
    expect(stored.equals(key)).toBe(false);
    expect(doc?.['kekVersion']).toBe(1);
  });

  it('creates exactly one key when many requests race', async () => {
    const crypto = env.build();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => crypto.dataKeys.getOrCreateUserKey('user-race')),
    );
    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    expect(await env.db.collection('dataKeys').countDocuments({ ownerId: 'user-race' })).toBe(1);
  });

  it('makes a deleted user unreadable (POPIA deletion by destroying keys, NFR-L4)', async () => {
    const crypto = env.build();
    const stored = await crypto.fieldCipher.encryptString('Nomsa', 'user-delete', ctx);
    expect(await crypto.fieldCipher.decryptString(stored, ctx)).toBe('Nomsa');

    expect(await crypto.dataKeys.destroyUserKey('user-delete')).toBe(true);
    expect(await crypto.dataKeys.destroyUserKey('user-delete')).toBe(false);

    await expect(crypto.fieldCipher.decryptString(stored, ctx)).rejects.toMatchObject({
      code: 'KEY_NOT_FOUND',
    });
    // A different server process has no cached key either.
    await expect(env.build().fieldCipher.decryptString(stored, ctx)).rejects.toMatchObject({
      code: 'KEY_NOT_FOUND',
    });
  });

  it('issues one daily IP key per SAST day, with a two-day expiry and a TTL index', async () => {
    const { dataKeys } = env.build();
    const first = await dataKeys.getDailyIpKey('2026-12-10');
    const again = await dataKeys.getDailyIpKey('2026-12-10');
    const next = await dataKeys.getDailyIpKey('2026-12-11');
    expect(again.id).toBe(first.id);
    expect(next.id).not.toBe(first.id);
    const doc = await env.db.collection('dataKeys').findOne({ _id: first.id as never });
    expect((doc?.['expiresAt'] as Date).toISOString()).toBe('2026-12-12T08:00:00.000Z');
    const indexes = await env.db.collection('dataKeys').indexes();
    expect(indexes.find((index) => index.name === 'expires_ttl')?.expireAfterSeconds).toBe(0);
  });
});

describe('master key (KEK) handling', () => {
  it('rotates: re-wraps data keys under a new KEK without touching the data', async () => {
    const v1 = env.build(cryptoConfig());
    const stored = await v1.fieldCipher.encryptString('rotate me', 'user-rotate', ctx);
    const { id } = await v1.dataKeys.getOrCreateUserKey('user-rotate');

    // Add version 2 and make it current. Version 1 stays until nothing uses it.
    const both = env.build(cryptoConfig({ CRYPTO_KEK_V2: KEY_2, CRYPTO_KEK_CURRENT: '2' }));
    expect(await both.fieldCipher.decryptString(stored, ctx)).toBe('rotate me');
    const result = await both.dataKeys.rewrapAll();
    expect(result.rewrapped).toBeGreaterThan(0);
    expect((await both.dataKeys.rewrapAll()).rewrapped).toBe(0);

    const doc = await env.db.collection('dataKeys').findOne({ _id: id as never });
    expect(doc?.['kekVersion']).toBe(2);

    // Version 1 can now be removed.
    const onlyV2 = env.build(loadConfigWithOnly2());
    expect(await onlyV2.fieldCipher.decryptString(stored, ctx)).toBe('rotate me');
  });

  it('reports a missing KEK version instead of guessing', async () => {
    const withV2 = env.build(cryptoConfig({ CRYPTO_KEK_V2: KEY_2, CRYPTO_KEK_CURRENT: '2' }));
    const stored = await withV2.fieldCipher.encryptString('x', 'user-v2-only', {
      ...ctx,
      docId: 'v2',
    });
    await env.db
      .collection('dataKeys')
      .updateMany({ ownerId: 'user-v2-only' }, { $set: { kekVersion: 2 } });
    const onlyV1 = env.build(cryptoConfig());
    await expect(
      onlyV1.fieldCipher.decryptString(stored, { ...ctx, docId: 'v2' }),
    ).rejects.toMatchObject({
      code: 'KEK_VERSION_MISSING',
    });
  });

  it('refuses a wrong KEK with the same version number', async () => {
    const good = env.build();
    const stored = await good.fieldCipher.encryptString('x', 'user-wrong-kek', {
      ...ctx,
      docId: 'w',
    });
    const wrong = env.build(cryptoConfig({ CRYPTO_KEK_V1: KEY_2 }));
    await expect(
      wrong.fieldCipher.decryptString(stored, { ...ctx, docId: 'w' }),
    ).rejects.toMatchObject({
      code: 'TAMPERED',
    });
  });

  it('returns 503 FEATURE_UNAVAILABLE when no KEK is configured (D-23)', async () => {
    const none = env.build(loadConfig({}));
    await expect(none.fieldCipher.encryptString('x', 'user-none', ctx)).rejects.toMatchObject({
      code: 'FEATURE_UNAVAILABLE',
    });
    expect(none.keyProvider.available).toBe(false);
  });
});

function loadConfigWithOnly2() {
  return loadConfig({
    CRYPTO_KEK_V2: KEY_2,
    CRYPTO_KEK_CURRENT: '2',
    CRYPTO_BLIND_INDEX_KEY: Buffer.alloc(32, 33).toString('base64'),
  });
}
