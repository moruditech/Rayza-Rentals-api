import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  body,
  listingDoc,
  publishRoom,
  signedInLandlord,
  startListingEnv,
  type ListingEnv,
  type PublishedRoom,
} from '../../listings/__tests__/listing-support.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import { lastEmailTo } from '../../../test-support/app-harness.js';
import type { AdminReportDto } from '../../../shared/index.js';

let env: ListingEnv;
let admin: { cookie: string };

beforeAll(async () => {
  env = await startListingEnv();
  admin = await signedInAdmin(env.h);
}, 60_000);
afterAll(async () => {
  await env.h.stop();
});

const db = () => env.h.running.composition.platform.db.get();
const statusOf = async (room: PublishedRoom) =>
  (await listingDoc(env.h, room.listingId))?.['status'] as string;

async function queueFor(room: PublishedRoom, withPhotos = false): Promise<AdminReportDto[]> {
  const response = await env.h.get('/api/admin/reports', { cookie: admin.cookie });
  expect(response.status).toBe(200);
  // Test rooms share the same photos, so photo matches are left out unless asked for.
  return body<{ items: AdminReportDto[] }>(response).items.filter(
    (item) => item.room?.id === room.listingId && (withPhotos || item.kind !== 'reused_photo'),
  );
}

const act = (id: string, action: string, reason?: string) =>
  env.h.post(
    `/api/admin/reports/${id}/action`,
    { action, ...(reason === undefined ? {} : { reason }) },
    { cookie: admin.cookie },
  );

const flag = (room: PublishedRoom, ip?: string) =>
  env.h.post(`/api/listings/${room.slug}/unavailable`, {}, ip === undefined ? {} : { ip });

describe('reports (FR-T5, FR-A3)', () => {
  it('stores the details encrypted and shows them to the administrator', async () => {
    const room = await publishRoom(env);
    const details = 'He asked for a deposit first';
    const sent = await env.h.post(`/api/listings/${room.slug}/reports`, {
      reason: 'suspected_scam',
      details,
    });
    expect(sent.status).toBe(204);
    const stored = await db().collection('reports').findOne({ listingId: room.listingId });
    expect(JSON.stringify(stored)).not.toContain('deposit');
    const [item] = await queueFor(room);
    expect(item).toMatchObject({ kind: 'report', details, overdue: false });
  });

  it('refuses an unknown reason and a room that is not public', async () => {
    const room = await publishRoom(env);
    const bad = await env.h.post(`/api/listings/${room.slug}/reports`, { reason: 'nope' });
    expect(bad.status).toBe(400);
    const missing = await env.h.post('/api/listings/no-such-room/reports', { reason: 'other' });
    expect(missing.status).toBe(404);
  });

  it('needs a reason to suspend, then suspends, emails the landlord and audits', async () => {
    const room = await publishRoom(env);
    await env.h.post(`/api/listings/${room.slug}/reports`, { reason: 'suspected_scam' });
    const [item] = await queueFor(room);
    expect((await act(item?.id ?? '', 'suspend')).status).toBe(400);
    expect((await act(item?.id ?? '', 'suspend', 'Asked for money first')).status).toBe(204);
    expect(await statusOf(room)).toBe('suspended');
    expect(await queueFor(room)).toEqual([]);
    const audit = await db().collection('auditLogs').findOne({ action: 'report.suspend' });
    expect(JSON.stringify(audit)).not.toContain('money');
    await env.h.deliverEmails();
    const me = body<{ email: string }>(
      await env.h.get('/api/me', { cookie: room.landlord.cookie }),
    );
    expect(lastEmailTo(env.h.emails, me.email).subject).toBe('Your room has been suspended');
  });

  it('removes a room', async () => {
    const room = await publishRoom(env);
    await env.h.post(`/api/listings/${room.slug}/reports`, { reason: 'inappropriate_content' });
    const [item] = await queueFor(room);
    expect((await act(item?.id ?? '', 'remove', 'Offensive photos')).status).toBe(204);
    expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(404);
  });
});

describe('unavailability flags (FR-S3)', () => {
  const toldAdmins = () =>
    db().collection('auditLogs').countDocuments({ action: 'listing.flag_threshold' });

  it('counts one flag per visitor, keeps the room public and tells the administrators once', async () => {
    const room = await publishRoom(env);
    const before = await toldAdmins();
    await flag(room, '41.0.0.1');
    await flag(room, '41.0.0.1');
    await flag(room, '41.0.0.2');
    expect(await toldAdmins()).toBe(before);
    expect((await flag(room, '41.0.0.3')).status).toBe(204);
    expect((await flag(room, '41.0.0.4')).status).toBe(204);
    expect(await toldAdmins()).toBe(before + 1);
    expect(await statusOf(room)).toBe('active');
    expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(200);
    await env.h.deliverEmails();
    const me = body<{ email: string }>(await env.h.get('/api/admin/me', { cookie: admin.cookie }));
    expect(lastEmailTo(env.h.emails, me.email).subject).toBe('A room has been flagged as taken');
  });

  it('clears the flags when an administrator restores a room that is still public', async () => {
    const room = await publishRoom(env);
    for (let i = 0; i < 3; i += 1) await flag(room);
    const items = await queueFor(room);
    expect(items).toHaveLength(3);
    expect((await act(items[0]?.id ?? '', 'restore')).status).toBe(204);
    expect(await statusOf(room)).toBe('active');
    expect(await queueFor(room)).toEqual([]);
  });

  it('lets an administrator remove a flagged room', async () => {
    const room = await publishRoom(env);
    for (let i = 0; i < 3; i += 1) await flag(room);
    const [item] = await queueFor(room);
    expect((await act(item?.id ?? '', 'remove', 'Confirmed as taken')).status).toBe(204);
    expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(404);
  });

  it('closes flags when the landlord marks the room as rented', async () => {
    const room = await publishRoom(env);
    for (let i = 0; i < 3; i += 1) await flag(room);
    const rented = await env.h.post(
      `/api/me/listings/${room.listingId}/rented`,
      {},
      { cookie: room.landlord.cookie },
    );
    expect(rented.status).toBe(200);
    expect(await queueFor(room)).toEqual([]);
  });
});

describe('reused photos and the blocklist (FR-A6)', () => {
  it('raises an item when another landlord uses the same photo', async () => {
    await publishRoom(env);
    const second = await publishRoom(env, { landlord: await signedInLandlord(env.h) });
    const matches = (await queueFor(second, true)).filter((item) => item.kind === 'reused_photo');
    expect(matches).toHaveLength(1);
  });

  it('flags a blocklisted number for review without refusing the landlord', async () => {
    const added = await env.h.post(
      '/api/admin/blocklist',
      { type: 'mobile', value: '083 111 2222', reason: 'Earlier scam' },
      { cookie: admin.cookie },
    );
    expect(added.status).toBe(204);
    const stored = await db().collection('blocklist').findOne({});
    expect(JSON.stringify(stored)).not.toContain('831112222');
    const landlord = await signedInLandlord(env.h, { mobile: '083 111 2222' });
    const room = await publishRoom(env, { landlord });
    expect((await queueFor(room)).some((item) => item.kind === 'blocklist')).toBe(true);
    expect(await statusOf(room)).toBe('active');
  });

  it('flags a blocklisted email when the address is confirmed', async () => {
    await env.h.post(
      '/api/admin/blocklist',
      { type: 'email', value: 'blocked@example.com', reason: 'Earlier scam' },
      { cookie: admin.cookie },
    );
    const landlord = await signedInLandlord(env.h, { email: 'blocked@example.com' });
    const item = await db()
      .collection('reports')
      .findOne({ kind: 'blocklist', landlordUserId: landlord.userId });
    expect(item).toMatchObject({ listingId: null, status: 'open' });
  });

  it('is closed to visitors', async () => {
    expect((await env.h.get('/api/admin/reports')).status).toBe(401);
    expect((await env.h.get('/api/admin/blocklist')).status).toBe(401);
  });
});
