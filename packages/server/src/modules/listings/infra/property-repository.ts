import { ObjectId, type Collection, type Db } from 'mongodb';
import type { FieldCipher } from '../../../platform/crypto/ciphers.js';

export const PROPERTIES_COLLECTION = 'properties';

interface PropertyDoc {
  _id: ObjectId;
  landlordUserId: string;
  areaId: ObjectId;
  /** Public. The area and town names are copied here so a property can be shown without a lookup. */
  areaName: string;
  townName: string;
  /** Exact address, exact coordinates and landmarks are stored only as ciphertext (DR-2, D-24). */
  address: Buffer;
  coordinates?: Buffer;
  landmarks?: Buffer;
  /** The only location the public ever sees: rounded to about 1 km, or the area centre (DR-2). */
  publicLocation?: { lat: number; lng: number };
  livesOnProperty: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Soft deletion (DR-4). */
  deletedAt?: Date;
}

export interface PropertyRecord {
  id: string;
  landlordUserId: string;
  areaId: string;
  areaName: string;
  townName: string;
  exactAddress: string;
  latitude: number | null;
  longitude: number | null;
  landmarks: string | null;
  livesOnProperty: boolean;
  publicLocation: { lat: number; lng: number } | null;
}

export interface NewProperty {
  landlordUserId: string;
  areaId: string;
  areaName: string;
  townName: string;
  exactAddress: string;
  latitude?: number | undefined;
  longitude?: number | undefined;
  landmarks?: string | undefined;
  livesOnProperty: boolean;
  publicLocation: { lat: number; lng: number } | null;
}

export interface PropertyChanges {
  areaId?: string;
  areaName?: string;
  townName?: string;
  exactAddress?: string;
  /** null removes the coordinates. */
  coordinates?: { latitude: number; longitude: number } | null;
  landmarks?: string | null;
  livesOnProperty?: boolean;
  publicLocation?: { lat: number; lng: number } | null;
}

export interface PropertyRepository {
  insert(property: NewProperty, now: Date): Promise<PropertyRecord>;
  findOwned(landlordUserId: string, id: string): Promise<PropertyRecord | null>;
  listOwned(landlordUserId: string): Promise<PropertyRecord[]>;
  update(
    landlordUserId: string,
    id: string,
    changes: PropertyChanges,
    now: Date,
  ): Promise<PropertyRecord | null>;
  removeAllForLandlord(landlordUserId: string): Promise<void>;
  ensureIndexes(db: Db): Promise<void>;
}

export function createPropertyRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
}): PropertyRepository {
  const properties = (): Collection<PropertyDoc> =>
    deps.getDb().collection<PropertyDoc>(PROPERTIES_COLLECTION);
  const ctx = (field: string, id: ObjectId) => ({
    collection: PROPERTIES_COLLECTION,
    field,
    docId: id.toHexString(),
  });

  async function toRecord(doc: PropertyDoc): Promise<PropertyRecord> {
    const coordinates =
      doc.coordinates === undefined
        ? null
        : await deps.cipher.decryptJson<{ latitude: number; longitude: number }>(
            doc.coordinates,
            ctx('coordinates', doc._id),
          );
    return {
      id: doc._id.toHexString(),
      landlordUserId: doc.landlordUserId,
      areaId: doc.areaId.toHexString(),
      areaName: doc.areaName,
      townName: doc.townName,
      exactAddress: await deps.cipher.decryptString(doc.address, ctx('address', doc._id)),
      latitude: coordinates?.latitude ?? null,
      longitude: coordinates?.longitude ?? null,
      landmarks:
        doc.landmarks === undefined
          ? null
          : await deps.cipher.decryptString(doc.landmarks, ctx('landmarks', doc._id)),
      livesOnProperty: doc.livesOnProperty,
      publicLocation: doc.publicLocation ?? null,
    };
  }

  const owned = (landlordUserId: string, id: string) => ({
    _id: new ObjectId(id),
    landlordUserId,
    deletedAt: { $exists: false },
  });

  return {
    insert: async (input, now) => {
      const id = new ObjectId(); // known before encrypting: part of the authenticated context
      const owner = input.landlordUserId;
      const doc: PropertyDoc = {
        _id: id,
        landlordUserId: owner,
        areaId: new ObjectId(input.areaId),
        areaName: input.areaName,
        townName: input.townName,
        address: await deps.cipher.encryptString(input.exactAddress, owner, ctx('address', id)),
        ...(input.latitude === undefined || input.longitude === undefined
          ? {}
          : {
              coordinates: await deps.cipher.encryptJson(
                { latitude: input.latitude, longitude: input.longitude },
                owner,
                ctx('coordinates', id),
              ),
            }),
        ...(input.landmarks === undefined
          ? {}
          : {
              landmarks: await deps.cipher.encryptString(
                input.landmarks,
                owner,
                ctx('landmarks', id),
              ),
            }),
        ...(input.publicLocation === null ? {} : { publicLocation: input.publicLocation }),
        livesOnProperty: input.livesOnProperty,
        createdAt: now,
        updatedAt: now,
      };
      await properties().insertOne(doc);
      return toRecord(doc);
    },

    findOwned: async (landlordUserId, id) => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await properties().findOne(owned(landlordUserId, id));
      return doc === null ? null : toRecord(doc);
    },

    listOwned: async (landlordUserId) => {
      const docs = await properties()
        .find({ landlordUserId, deletedAt: { $exists: false } })
        .sort({ createdAt: 1, _id: 1 })
        .toArray();
      return Promise.all(docs.map(toRecord));
    },

    update: async (landlordUserId, id, changes, now) => {
      if (!ObjectId.isValid(id)) return null;
      const objectId = new ObjectId(id);
      const set: Partial<PropertyDoc> = { updatedAt: now };
      const unset: Record<string, ''> = {};

      if (changes.areaId !== undefined) set.areaId = new ObjectId(changes.areaId);
      if (changes.areaName !== undefined) set.areaName = changes.areaName;
      if (changes.townName !== undefined) set.townName = changes.townName;
      if (changes.exactAddress !== undefined) {
        set.address = await deps.cipher.encryptString(
          changes.exactAddress,
          landlordUserId,
          ctx('address', objectId),
        );
      }
      if (changes.coordinates === null) unset['coordinates'] = '';
      else if (changes.coordinates !== undefined) {
        set.coordinates = await deps.cipher.encryptJson(
          changes.coordinates,
          landlordUserId,
          ctx('coordinates', objectId),
        );
      }
      if (changes.landmarks === null) unset['landmarks'] = '';
      else if (changes.landmarks !== undefined) {
        set.landmarks = await deps.cipher.encryptString(
          changes.landmarks,
          landlordUserId,
          ctx('landmarks', objectId),
        );
      }
      if (changes.livesOnProperty !== undefined) set.livesOnProperty = changes.livesOnProperty;
      if (changes.publicLocation === null) unset['publicLocation'] = '';
      else if (changes.publicLocation !== undefined) set.publicLocation = changes.publicLocation;

      const doc = await properties().findOneAndUpdate(
        owned(landlordUserId, id),
        { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
        { returnDocument: 'after' },
      );
      return doc === null ? null : toRecord(doc);
    },

    removeAllForLandlord: async (landlordUserId) => {
      await deps.getDb().collection(PROPERTIES_COLLECTION).deleteMany({ landlordUserId });
    },

    ensureIndexes: async (db) => {
      await db
        .collection(PROPERTIES_COLLECTION)
        .createIndex({ landlordUserId: 1, createdAt: 1 }, { name: 'by_landlord' });
    },
  };
}
