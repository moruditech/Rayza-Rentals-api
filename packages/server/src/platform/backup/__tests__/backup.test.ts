import { MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { startTestMongo, type TestMongo } from '../../../test-support/mongo.js';
import { removeTestData } from '../../../app/maintenance.js';
import type { EmailMessage, EmailProvider } from '../../email/index.js';
import { backupKey, createArchive, readArchive, restoreArchive, runBackup } from '../index.js';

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

  it('stores and emails the encrypted file, and removes the old one', async () => {
    const storage = memoryStorage();
    const sent: EmailMessage[] = [];
    const email: EmailProvider = {
      name: 'mailjet',
      status: () => 'ready',
      send: (message) => {
        sent.push(message);
        return Promise.resolve({ ok: true });
      },
    };
    storage.privateObjects.set(backupKey('2026-11-29'), {
      body: Buffer.from('old'),
      contentType: 'application/octet-stream',
      cacheControl: undefined,
    });

    const result = await runBackup({
      db,
      storage,
      email,
      passphrase,
      recipient: 'owner@example.com',
      now: new Date('2026-12-31T00:00:00Z'),
    });

    expect(result).toMatchObject({ name: '2026-12-31', stored: true, emailed: true });
    expect([...storage.privateObjects.keys()]).toEqual([backupKey('2026-12-31')]);
    const attached = sent[0]?.attachments?.[0]?.content ?? Buffer.alloc(0);
    expect((await readArchive(attached, passphrase))['users']).toHaveLength(2);
    expect(attached.toString('latin1')).not.toContain('Witbank');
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
