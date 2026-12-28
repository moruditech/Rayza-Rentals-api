import { ObjectId, type Collection, type Db } from 'mongodb';
import type { LocationDto, LocationType } from '../../../shared/index.js';

export const LOCATIONS_COLLECTION = 'locations';

interface LocationDoc {
  _id: ObjectId;
  type: LocationType;
  name: string;
  slug: string;
  parentId: ObjectId | null;
  active: boolean;
  /** Area centre, used for the approximate public location (DR-2). */
  centroid?: { lat: number; lng: number };
  createdAt: Date;
  updatedAt: Date;
}

export interface LocationRecord extends LocationDto {
  centroid: { lat: number; lng: number } | null;
}

export class DuplicateLocationError extends Error {
  constructor() {
    super('A location with this name already exists here');
    this.name = 'DuplicateLocationError';
  }
}

export interface LocationRepository {
  insert(
    input: {
      type: LocationType;
      name: string;
      slug: string;
      parentId: string | null;
      centroid?: { lat: number; lng: number };
      /** False creates the place hidden. */
      active?: boolean;
    },
    now: Date,
  ): Promise<LocationRecord>;
  findById(id: string): Promise<LocationRecord | null>;
  findBySlug(parentId: string | null, slug: string): Promise<LocationRecord | null>;
  list(options: { activeOnly: boolean }): Promise<LocationRecord[]>;
  update(
    id: string,
    changes: {
      name?: string;
      slug?: string;
      active?: boolean;
      centroid?: { lat: number; lng: number };
    },
    now: Date,
  ): Promise<LocationRecord | null>;
  ensureIndexes(db: Db): Promise<void>;
}

const toRecord = (doc: LocationDoc): LocationRecord => ({
  id: doc._id.toHexString(),
  type: doc.type,
  name: doc.name,
  slug: doc.slug,
  parentId: doc.parentId?.toHexString() ?? null,
  active: doc.active,
  centroid: doc.centroid ?? null,
});

const isDuplicateKey = (error: unknown): boolean => (error as { code?: unknown }).code === 11000;

export function createLocationRepository(getDb: () => Db): LocationRepository {
  const locations = (): Collection<LocationDoc> =>
    getDb().collection<LocationDoc>(LOCATIONS_COLLECTION);

  return {
    insert: async (input, now) => {
      const doc: LocationDoc = {
        _id: new ObjectId(),
        type: input.type,
        name: input.name,
        slug: input.slug,
        parentId: input.parentId === null ? null : new ObjectId(input.parentId),
        active: input.active ?? true,
        ...(input.centroid === undefined ? {} : { centroid: input.centroid }),
        createdAt: now,
        updatedAt: now,
      };
      try {
        await locations().insertOne(doc);
      } catch (error) {
        if (isDuplicateKey(error)) throw new DuplicateLocationError();
        throw error;
      }
      return toRecord(doc);
    },

    findById: async (id) => {
      if (!ObjectId.isValid(id)) return null;
      const doc = await locations().findOne({ _id: new ObjectId(id) });
      return doc === null ? null : toRecord(doc);
    },

    findBySlug: async (parentId, slug) => {
      const doc = await locations().findOne({
        parentId: parentId === null ? null : new ObjectId(parentId),
        slug,
      });
      return doc === null ? null : toRecord(doc);
    },

    list: async ({ activeOnly }) => {
      const docs = await locations()
        .find(activeOnly ? { active: true } : {})
        .sort({ type: 1, name: 1 })
        .toArray();
      return docs.map(toRecord);
    },

    update: async (id, changes, now) => {
      if (!ObjectId.isValid(id)) return null;
      try {
        const doc = await locations().findOneAndUpdate(
          { _id: new ObjectId(id) },
          { $set: { ...changes, updatedAt: now } },
          { returnDocument: 'after' },
        );
        return doc === null ? null : toRecord(doc);
      } catch (error) {
        if (isDuplicateKey(error)) throw new DuplicateLocationError();
        throw error;
      }
    },

    ensureIndexes: async (db) => {
      const collection = db.collection(LOCATIONS_COLLECTION);
      // Two places under the same parent cannot share a slug.
      await collection.createIndex(
        { parentId: 1, slug: 1 },
        { unique: true, name: 'parent_slug_unique' },
      );
      await collection.createIndex({ type: 1, active: 1 }, { name: 'type_active' });
    },
  };
}
