import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoClient, type Db } from 'mongodb';
import { fixedClock } from '../../../platform/clock/index.js';
import { errorHandler } from '../../../platform/http/index.js';
import { createLogger } from '../../../platform/logging/index.js';
import { startTestMongo, type TestMongo } from '../../../test-support/mongo.js';
import type { Platform } from '../../../app/platform.js';
import { assertSafeAuditEntry } from '../domain/audit-entry.js';
import { AUDIT_COLLECTION } from '../infra/audit-repository.js';
import { createAuditModule } from '../module.js';

let mongo: TestMongo;
let client: MongoClient;
let db: Db;
beforeAll(async () => {
  mongo = await startTestMongo('audit_test');
  client = new MongoClient(mongo.uri);
  await client.connect();
  db = client.db();
});
afterAll(async () => {
  await client.close();
  await mongo.stop();
});

const clock = fixedClock('2026-12-10T08:00:00Z');
const build = () => {
  const { module, api } = createAuditModule({
    db: { get: () => db },
    clock,
  } as unknown as Platform);
  return { module, api };
};

const entry = (action = 'admin.login.succeeded', actorId: string | null = 'admin-1') => ({
  actor: { id: actorId, role: 'admin' as const },
  action,
  entity: { type: 'user', id: actorId },
});

describe('audit entry safety (no personal values)', () => {
  it('accepts codes, field names and flags', () => {
    expect(() =>
      assertSafeAuditEntry({
        ...entry('landlord.contact_numbers.changed'),
        fields: ['mobile', 'whatsappNumber'],
        meta: { tier: 'documents_checked', count: 3, reviewed: true },
      }),
    ).not.toThrow();
  });

  it.each([
    ['an email in meta', { meta: { who: 'thabo@example.com' } }],
    ['a name with a space in meta', { meta: { who: 'Thabo Mokoena' } }],
    ['free text in meta', { meta: { reason: 'The landlord could not be reached by phone' } }],
    ['a value in a field name', { fields: ['mobile=+27821234567'] }],
    ['a bad action name', { action: 'Admin Logged In' }],
    [
      'too many meta keys',
      { meta: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, 1])) },
    ],
    ['a non-finite number', { meta: { n: Number.POSITIVE_INFINITY } }],
  ])('rejects %s', (_label, change) => {
    expect(() => assertSafeAuditEntry({ ...entry(), ...change })).toThrow(RangeError);
  });
});

describe('audit service', () => {
  it('stores names of changed fields and codes, with the time and actor', async () => {
    const { api } = build();
    await api.record({
      ...entry('landlord.profile.updated', 'user-9'),
      actor: { id: 'user-9', role: 'landlord' },
      fields: ['fullName'],
      meta: { source: 'account_page' },
    });
    const doc = await db
      .collection(AUDIT_COLLECTION)
      .findOne({ action: 'landlord.profile.updated' });
    expect(doc).toMatchObject({
      at: new Date('2026-12-10T08:00:00Z'),
      actorId: 'user-9',
      actorRole: 'landlord',
      fields: ['fullName'],
      meta: { source: 'account_page' },
    });
  });

  it('is append-only: the public API has no way to change or delete', () => {
    const { api } = build();
    expect(Object.keys(api).sort()).toEqual(['list', 'record']);
  });

  it('lists newest first, with a cursor that pages without gaps or repeats', async () => {
    const { api } = build();
    await db.collection(AUDIT_COLLECTION).deleteMany({});
    for (let i = 0; i < 5; i += 1) {
      clock.advance(1000);
      await api.record(entry(`test.event_${i}`));
    }
    const first = await api.list({ limit: 2 });
    expect(first.items.map((item) => item.action)).toEqual(['test.event_4', 'test.event_3']);
    expect(first.nextCursor).not.toBeNull();
    const second = await api.list({ limit: 2, cursor: first.nextCursor ?? '' });
    expect(second.items.map((item) => item.action)).toEqual(['test.event_2', 'test.event_1']);
    const third = await api.list({ limit: 2, cursor: second.nextCursor ?? '' });
    expect(third.items.map((item) => item.action)).toEqual(['test.event_0']);
    expect(third.nextCursor).toBeNull();
  });

  it('filters by action, actor and entity', async () => {
    const { api } = build();
    await api.record({
      ...entry('filter.target', 'admin-77'),
      entity: { type: 'listing', id: 'l-1' },
    });
    expect((await api.list({ limit: 10, action: 'filter.target' })).items).toHaveLength(1);
    expect((await api.list({ limit: 10, actorId: 'admin-77' })).items).toHaveLength(1);
    expect(
      (await api.list({ limit: 10, entityType: 'listing', entityId: 'l-1' })).items,
    ).toHaveLength(1);
    expect(
      (await api.list({ limit: 10, entityType: 'listing', entityId: 'nope' })).items,
    ).toHaveLength(0);
  });
});

describe('GET /api/admin/audit-logs', () => {
  function app() {
    const { module, api } = build();
    const routers = { admin: express.Router() } as unknown as Parameters<
      typeof module.registerRoutes
    >[0];
    module.registerRoutes(routers);
    const server = express();
    server.use('/api/admin', routers.admin);
    server.use(errorHandler(createLogger({ level: 'error', write: () => undefined })));
    return { server, api };
  }

  it('returns a page of entries', async () => {
    const { server, api } = app();
    await api.record(entry('route.check'));
    const response = await request(server).get('/api/admin/audit-logs?limit=1');
    expect(response.status).toBe(200);
    const body = response.body as { items: Array<{ action: string }>; nextCursor: string | null };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.action).toBe('route.check');
  });

  it('rejects an invalid cursor or limit with VALIDATION_FAILED', async () => {
    const { server } = app();
    for (const query of ['cursor=nope', 'limit=0', 'limit=1000']) {
      const response = await request(server).get(`/api/admin/audit-logs?${query}`);
      expect(response.status, query).toBe(400);
    }
  });
});

describe('module', () => {
  it('owns the auditLogs collection and creates its indexes', async () => {
    const { module } = build();
    expect(module.collections).toEqual(['auditLogs']);
    await module.registerIndexes(db);
    const names = (await db.collection(AUDIT_COLLECTION).indexes()).map((index) => index.name);
    expect(names).toEqual(expect.arrayContaining(['entity_time', 'actor_time', 'action_time']));
  });
});
