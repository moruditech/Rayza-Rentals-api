import { ObjectId, type Collection, type Db } from 'mongodb';
import type { AuditActorRole, AuditLogDto } from '../../../shared/index.js';
import type { AuditEntryInput } from '../domain/audit-entry.js';

export const AUDIT_COLLECTION = 'auditLogs';

interface AuditDoc {
  _id: ObjectId;
  at: Date;
  actorId: string | null;
  actorRole: AuditActorRole;
  action: string;
  entity: { type: string; id: string | null };
  fields: string[];
  meta: Record<string, string | number | boolean>;
}

export interface AuditQuery {
  limit: number;
  cursor?: string | undefined;
  action?: string | undefined;
  actorId?: string | undefined;
  entityType?: string | undefined;
  entityId?: string | undefined;
}

/**
 * Append-only (FR-A4): this repository can insert and read. It has no update or delete method,
 * and nothing else in the application touches the collection. The database removes entries after
 * two years.
 */
export interface AuditRepository {
  append(entry: AuditEntryInput, at: Date): Promise<void>;
  find(query: AuditQuery): Promise<{ items: AuditLogDto[]; nextCursor: string | null }>;
  ensureIndexes(db: Db): Promise<void>;
}

const toDto = (doc: AuditDoc): AuditLogDto => ({
  id: doc._id.toHexString(),
  at: doc.at.toISOString(),
  actorId: doc.actorId,
  actorRole: doc.actorRole,
  action: doc.action,
  entity: doc.entity,
  fields: doc.fields,
  meta: doc.meta,
});

export function createAuditRepository(getDb: () => Db): AuditRepository {
  const collection = (): Collection<AuditDoc> => getDb().collection<AuditDoc>(AUDIT_COLLECTION);

  return {
    append: async (entry, at) => {
      await collection().insertOne({
        _id: new ObjectId(),
        at,
        actorId: entry.actor.id,
        actorRole: entry.actor.role,
        action: entry.action,
        entity: { type: entry.entity.type, id: entry.entity.id },
        fields: [...(entry.fields ?? [])],
        meta: { ...(entry.meta ?? {}) },
      });
    },

    find: async (query) => {
      const filter: Record<string, unknown> = {};
      if (query.cursor !== undefined) filter['_id'] = { $lt: new ObjectId(query.cursor) };
      if (query.action !== undefined) filter['action'] = query.action;
      if (query.actorId !== undefined) filter['actorId'] = query.actorId;
      if (query.entityType !== undefined) filter['entity.type'] = query.entityType;
      if (query.entityId !== undefined) filter['entity.id'] = query.entityId;

      // Newest first. ObjectIds grow with time, so _id is a stable cursor.
      const docs = await collection()
        .find(filter)
        .sort({ _id: -1 })
        .limit(query.limit + 1)
        .toArray();
      const page = docs.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(toDto),
        nextCursor: docs.length > query.limit && last !== undefined ? last._id.toHexString() : null,
      };
    },

    ensureIndexes: async (db) => {
      const logs = db.collection(AUDIT_COLLECTION);
      await logs.createIndex(
        { 'entity.type': 1, 'entity.id': 1, _id: -1 },
        { name: 'entity_time' },
      );
      await logs.createIndex({ actorId: 1, _id: -1 }, { name: 'actor_time' });
      await logs.createIndex({ action: 1, _id: -1 }, { name: 'action_time' });
      await logs.createIndex({ at: 1 }, { expireAfterSeconds: 2 * 365 * 86_400, name: 'old_ttl' });
    },
  };
}
