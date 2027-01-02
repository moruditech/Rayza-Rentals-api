import { MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { startTestMongo, type TestMongo } from '../../../test-support/mongo.js';
import { removeTestData } from '../../../app/maintenance.js';
import {
  backupKey,
  copyPhotos,
  createArchive,
  deletedAccountIds,
  loadArchive,
  readArchive,
  recordDeletedAccount,
  removeArchive,
  restoreArchive,
  runBackup,
  saveArchive,
  storeSafetyCopy,
} from '../index.js';

const passphrase = 'a long passphrase for tests';
const superIdx = Buffer.alloc(32, 1);
const testIdx = Buffer.alloc(32, 2);

let mongo: TestMongo;
let client: MongoClient;
let db: Db;

beforeAll(async () => {
  mongo = await startTestMongo('rayza_backup');
  client = await MongoClient.connect(mongo.uri);
  db = client.db('rayza_backup');
}, 120_000);

afterAll(async () => {
  await client.close();
  await mongo.stop();
});

beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('users').insertMany([
    { emailIdx: superIdx, role: 'admin' },
    { emailIdx: testIdx, role: 'landlord', createdAt: new Date('2026-12-01T00:00:00Z') },
  ]);
  await db.collection('listings').insertOne({ landlordUserId: new ObjectId(), rent: 2500 });
  await db.collection('locations').insertOne({ name: 'Witbank' });
  await db.collection('jobLocks').insertOne({ lockedBy: 'a server' });
});

describe('backup', () => {
  it('restores what was backed up, with the same types', async () => {
    const before = await db.collection('users').find().sort({ _id: 1 }).toArray();
    const archive = await createArchive(db, passphrase);
    await db.collection('users').deleteMany({});
    await db.collection('reports').insertOne({ made: 'after the backup' });

    const restored = await restoreArchive(db, archive, passphrase);

    expect(restored).toMatchObject({ users: 2, listings: 1, locations: 1 });
    expect(await db.collection('users').find().sort({ _id: 1 }).toArray()).toEqual(before);
    expect(await db.collection('reports').countDocuments()).toBe(0);
    expect(await db.collection('jobLocks').countDocuments()).toBe(1);
  });

  it('changes nothing when the passphrase is wrong', async () => {
    const archive = await createArchive(db, passphrase);
    await expect(restoreArchive(db, archive, 'another long passphrase')).rejects.toThrow(
      /BACKUP_PASSPHRASE/,
    );
    expect(await db.collection('users').countDocuments()).toBe(2);
  });

  it('stores the encrypted file and removes the expired one', async () => {
    const storage = memoryStorage();
    storage.privateObjects.set(backupKey('2026-11-29'), {
      body: Buffer.from('old'),
      contentType: 'application/octet-stream',
      cacheControl: undefined,
    });

    const result = await runBackup({
      db,
      storage,
      passphrase,
      now: new Date('2026-12-31T00:00:00Z'),
    });

    expect(result.name).toBe('2026-12-31');
    expect([...storage.privateObjects.keys()]).toEqual([backupKey('2026-12-31')]);
    const file = storage.privateObjects.get(backupKey('2026-12-31'))?.body ?? Buffer.alloc(0);
    expect((await readArchive(file, passphrase))['users']).toHaveLength(2);
    expect(file.toString('latin1')).not.toContain('Witbank');
  });
});

describe('removing test data', () => {
  it('only counts in preview', async () => {
    const counts = await removeTestData(db, superIdx, false);
    expect(counts).toMatchObject({ listings: 1, users: 1 });
    expect(await db.collection('listings').countDocuments()).toBe(1);
  });

  it('keeps the super administrator and the areas', async () => {
    await removeTestData(db, superIdx, true);
    expect(await db.collection('users').countDocuments()).toBe(1);
    expect(await db.collection('listings').countDocuments()).toBe(0);
    expect(await db.collection('locations').countDocuments()).toBe(1);
  });

  it('refuses when the email is not a super administrator', async () => {
    await expect(removeTestData(db, testIdx, true)).rejects.toThrow(/Nothing was changed/);
    expect(await db.collection('users').countDocuments()).toBe(2);
  });
});

describe('what a restore and expiry must not lose or keep', () => {
  const now = new Date('2026-12-01T00:00:00Z');

  it('stores a big backup in parts and removes all of them', async () => {
    const storage = memoryStorage();
    const big = Buffer.from('0123456789');
    await saveArchive(storage.privateBucket, 'big', big, 4);
    expect(storage.privateObjects.size).toBe(4);
    expect(await loadArchive(storage.privateBucket, 'big')).toEqual(big);
    await removeArchive(storage.privateBucket, 'big');
    expect(storage.privateObjects.size).toBe(0);
  });

  it('remembers deleted accounts through a restore and a lost database', async () => {
    const storage = memoryStorage();
    const archive = await createArchive(db, passphrase);
    await recordDeletedAccount(db, storage, 'a'.repeat(24), now);
    await restoreArchive(db, archive, passphrase);
    expect(await deletedAccountIds(db, storage)).toEqual(['a'.repeat(24)]);
    await db.dropDatabase();
    expect(await deletedAccountIds(db, storage)).toEqual(['a'.repeat(24)]);
  });

  it('expires safety copies after 30 days', async () => {
    const storage = memoryStorage();
    const name = await storeSafetyCopy({ db, storage, passphrase, now }, 'before-restore');
    await runBackup({ db, storage, passphrase, now: new Date('2026-12-20T00:00:00Z') });
    expect(storage.privateObjects.has(backupKey(name))).toBe(true);
    await runBackup({ db, storage, passphrase, now: new Date('2027-01-05T00:00:00Z') });
    expect(storage.privateObjects.has(backupKey(name))).toBe(false);
  });

  it('copies photos, and drops a copy 30 days after the photo goes', async () => {
    const source = memoryStorage();
    const target = memoryStorage();
    await source.publicBucket.put('a.webp', Buffer.from('a'), { contentType: 'image/webp' });
    const run = (keys: string[], at: string) =>
      copyPhotos({
        db,
        source: source.publicBucket,
        target: target.publicBucket,
        keys,
        now: new Date(at),
      });
    expect(await run(['a.webp', 'gone.webp'], '2026-12-01')).toMatchObject({
      copied: 1,
      failed: 1,
    });
    expect(await run([], '2026-12-02')).toMatchObject({ removed: 0 });
    expect(await run([], '2027-01-02')).toMatchObject({ removed: 1 });
    expect(target.publicObjects.size).toBe(0);
  });
});
