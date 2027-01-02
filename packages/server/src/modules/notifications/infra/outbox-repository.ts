import { ObjectId, type Collection, type Db } from 'mongodb';
import type { Clock } from '../../../platform/clock/index.js';
import { MS_PER_DAY, sastDayStart } from '../../../platform/clock/index.js';
import type { FieldCipher } from '../../../platform/crypto/ciphers.js';
import { FINISHED_RETENTION_MS } from '../domain/outbox-rules.js';
import type { EmailPriority, TemplateName } from '../domain/templates.js';

export const OUTBOX_COLLECTION = 'outbox';

export type OutboxStatus = 'pending' | 'sent' | 'failed' | 'expired';

interface OutboxDoc {
  _id: ObjectId;
  /** The user whose data key protects this record. Not personal data. */
  ownerId: string;
  template: TemplateName;
  priority: EmailPriority;
  status: OutboxStatus;
  /** Encrypted { email, name }. Kept after sending, for delivery questions. */
  recipient: Buffer;
  /** Encrypted template data, including link tokens. Removed once the email is sent or abandoned. */
  payload?: Buffer;
  linkExpiresAt?: Date;
  attempts: number;
  nextAttemptAt: Date;
  createdAt: Date;
  sentAt?: Date;
  failedAt?: Date;
  lastError?: string;
  providerMessageId?: string;
  /** TTL: finished records are deleted after the retention period. */
  deleteAfter?: Date;
}

export interface NewOutboxEmail {
  ownerId: string;
  template: TemplateName;
  priority: EmailPriority;
  recipient: { email: string; name?: string | undefined };
  data: Record<string, string>;
  linkExpiresAt?: Date | undefined;
}

/** An email ready to send, with its personal data decrypted. Never log this. */
export interface DueEmail {
  id: string;
  template: TemplateName;
  attempts: number;
  linkExpiresAt: Date | undefined;
  recipient: { email: string; name?: string | undefined };
  data: Record<string, string>;
}

export interface OutboxRepository {
  insert(email: NewOutboxEmail, now: Date): Promise<string>;
  /** Pending emails due now, highest priority first, then oldest first. */
  countFailedSince(since: Date): Promise<number>;
  findDue(
    now: Date,
    limit: number,
  ): Promise<Array<{ id: string; ownerId: string; doc: OutboxDocView }>>;
  decrypt(id: string): Promise<DueEmail>;
  countSentOnSastDay(day: string): Promise<number>;
  countPending(): Promise<number>;
  markSent(id: string, now: Date, providerMessageId: string | undefined): Promise<void>;
  markRetry(id: string, attempts: number, nextAttemptAt: Date, reason: string): Promise<void>;
  markFailed(id: string, attempts: number, now: Date, reason: string): Promise<void>;
  markExpired(id: string, now: Date): Promise<void>;
  removeForOwner(ownerId: string): Promise<void>;
  ensureIndexes(db: Db): Promise<void>;
}

/** The non-personal fields the sender needs before it decrypts anything. */
export interface OutboxDocView {
  template: TemplateName;
  attempts: number;
  linkExpiresAt: Date | undefined;
}

export function createOutboxRepository(deps: {
  getDb: () => Db;
  cipher: FieldCipher;
  clock: Clock;
}): OutboxRepository {
  const collection = (): Collection<OutboxDoc> =>
    deps.getDb().collection<OutboxDoc>(OUTBOX_COLLECTION);
  const ctx = (field: string, id: ObjectId) => ({
    collection: OUTBOX_COLLECTION,
    field,
    docId: id.toHexString(),
  });
  const finished = (now: Date): Date => new Date(now.getTime() + FINISHED_RETENTION_MS);

  return {
    insert: async (email, now) => {
      const id = new ObjectId(); // known before encrypting: it is part of the authenticated context
      const [recipient, payload] = await Promise.all([
        deps.cipher.encryptJson(
          { email: email.recipient.email, name: email.recipient.name },
          email.ownerId,
          ctx('recipient', id),
        ),
        deps.cipher.encryptJson(email.data, email.ownerId, ctx('payload', id)),
      ]);
      await collection().insertOne({
        _id: id,
        ownerId: email.ownerId,
        template: email.template,
        priority: email.priority,
        status: 'pending',
        recipient,
        payload,
        ...(email.linkExpiresAt === undefined ? {} : { linkExpiresAt: email.linkExpiresAt }),
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
      });
      return id.toHexString();
    },

    findDue: async (now, limit) => {
      const docs = await collection()
        .find({ status: 'pending', nextAttemptAt: { $lte: now } })
        .sort({ priority: 1, createdAt: 1 })
        .limit(limit)
        .toArray();
      return docs.map((doc) => ({
        id: doc._id.toHexString(),
        ownerId: doc.ownerId,
        doc: { template: doc.template, attempts: doc.attempts, linkExpiresAt: doc.linkExpiresAt },
      }));
    },

    decrypt: async (id) => {
      const objectId = new ObjectId(id);
      const doc = await collection().findOne({ _id: objectId });
      if (doc?.payload === undefined) throw new Error('Outbox record has no payload');
      const [recipient, data] = await Promise.all([
        deps.cipher.decryptJson<{ email: string; name?: string }>(
          doc.recipient,
          ctx('recipient', objectId),
        ),
        deps.cipher.decryptJson<Record<string, string>>(doc.payload, ctx('payload', objectId)),
      ]);
      return {
        id,
        template: doc.template,
        attempts: doc.attempts,
        linkExpiresAt: doc.linkExpiresAt,
        recipient: { email: recipient.email, name: recipient.name },
        data,
      };
    },

    countSentOnSastDay: (day) => {
      const start = sastDayStart(day);
      return collection().countDocuments({
        status: 'sent',
        sentAt: { $gte: start, $lt: new Date(start.getTime() + MS_PER_DAY) },
      });
    },

    countPending: () => collection().countDocuments({ status: 'pending' }),

    countFailedSince: (since) =>
      collection().countDocuments({ status: 'failed', failedAt: { $gte: since } }),

    markSent: async (id, now, providerMessageId) => {
      await collection().updateOne(
        { _id: new ObjectId(id) },
        {
          $set: {
            status: 'sent',
            sentAt: now,
            deleteAfter: finished(now),
            ...(providerMessageId === undefined ? {} : { providerMessageId }),
          },
          $unset: { payload: '', lastError: '' },
          $inc: { attempts: 1 },
        },
      );
    },

    markRetry: async (id, attempts, nextAttemptAt, reason) => {
      await collection().updateOne(
        { _id: new ObjectId(id) },
        { $set: { attempts, nextAttemptAt, lastError: reason } },
      );
    },

    markFailed: async (id, attempts, now, reason) => {
      await collection().updateOne(
        { _id: new ObjectId(id) },
        {
          $set: {
            status: 'failed',
            attempts,
            lastError: reason,
            failedAt: now,
            deleteAfter: finished(now),
          },
          $unset: { payload: '' },
        },
      );
    },

    markExpired: async (id, now) => {
      await collection().updateOne(
        { _id: new ObjectId(id) },
        { $set: { status: 'expired', deleteAfter: finished(now) }, $unset: { payload: '' } },
      );
    },

    removeForOwner: async (ownerId) => {
      await collection().deleteMany({ ownerId });
    },

    ensureIndexes: async (db) => {
      const outbox = db.collection(OUTBOX_COLLECTION);
      await outbox.createIndex(
        { status: 1, priority: 1, createdAt: 1 },
        { name: 'due_by_priority' },
      );
      await outbox.createIndex({ status: 1, sentAt: 1 }, { name: 'sent_per_day' });
      await outbox.createIndex({ deleteAfter: 1 }, { expireAfterSeconds: 0, name: 'finished_ttl' });
    },
  };
}
