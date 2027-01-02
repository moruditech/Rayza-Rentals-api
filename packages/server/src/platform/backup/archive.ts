import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { BSON, type Db, type Document } from 'mongodb';

/** File layout: magic, salt, IV, authentication tag, then the gzipped EJSON, encrypted. */
const MAGIC = Buffer.from('RZB1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES + TAG_BYTES;

/**
 * Not part of a backup, and left alone by a restore: job locks belong to the running servers, and
 * the other two record what has happened to backups and accounts since.
 */
const NOT_DATA = new Set(['jobLocks', 'deletedAccounts', 'safetyCopies']);

const compress = promisify(gzip);
const expand = promisify(gunzip);

export async function dataCollectionNames(db: Db): Promise<string[]> {
  const found = await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray();
  return found
    .map((collection) => collection.name)
    .filter((name) => !name.startsWith('system.') && !NOT_DATA.has(name))
    .sort();
}

/** Every document of every collection, compressed and encrypted. Indexes are not included. */
export async function createArchive(db: Db, passphrase: string): Promise<Buffer> {
  const collections: Record<string, Document[]> = {};
  for (const name of await dataCollectionNames(db)) {
    collections[name] = await db.collection(name).find().toArray();
  }
  const json = BSON.EJSON.stringify({ version: 1, collections }, { relaxed: false });
  const plain = await compress(Buffer.from(json, 'utf8'));

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), iv);
  const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), sealed]);
}

/** Throws if the passphrase is wrong or the file was changed. */
export async function readArchive(
  archive: Buffer,
  passphrase: string,
): Promise<Record<string, Document[]>> {
  if (archive.length < HEADER_BYTES || !archive.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('This is not a Rayza backup file.');
  }
  let at = MAGIC.length;
  const next = (length: number) => archive.subarray(at, (at += length));
  const salt = next(SALT_BYTES);
  const iv = next(IV_BYTES);
  const tag = next(TAG_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), iv);
  decipher.setAuthTag(tag);
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(archive.subarray(at)), decipher.final()]);
  } catch {
    throw new Error('Wrong BACKUP_PASSPHRASE, or the file is damaged.');
  }
  const parsed = BSON.EJSON.parse((await expand(plain)).toString('utf8')) as {
    version: number;
    collections: Record<string, Document[]>;
  };
  if (parsed.version !== 1) throw new Error('This backup was made by a newer version.');
  return parsed.collections;
}

/** Replaces the data with the backup. Collections keep their indexes. */
export async function restoreArchive(
  db: Db,
  archive: Buffer,
  passphrase: string,
): Promise<Record<string, number>> {
  // Read and check the whole file before anything is removed.
  const collections = await readArchive(archive, passphrase);
  for (const name of await dataCollectionNames(db)) await db.collection(name).deleteMany({});
  const restored: Record<string, number> = {};
  for (const [name, documents] of Object.entries(collections)) {
    if (documents.length > 0) await db.collection(name).insertMany(documents);
    restored[name] = documents.length;
  }
  return restored;
}
