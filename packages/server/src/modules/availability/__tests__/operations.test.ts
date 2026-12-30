import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  body,
  listingDoc,
  publishRoom,
  signedInLandlord,
  startListingEnv,
  type ListingEnv,
} from '../../listings/__tests__/listing-support.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import { lastEmailTo, tokenFromEmail } from '../../../test-support/app-harness.js';

const DAY = 86_400_000;
let env: ListingEnv;

beforeAll(async () => {
  env = await startListingEnv();
}, 60_000);
afterAll(async () => {
  await env.h.stop();
});

const db = () => env.h.running.composition.platform.db.get();
const run = (job: string) => env.h.running.composition.platform.scheduler.runNow(job);
const statusOf = async (id: string) => (await listingDoc(env.h, id))?.['status'] as string;
const emailOf = async (cookie: string) =>
  body<{ email: string }>(await env.h.get('/api/me', { cookie })).email;
const admin = async () => (await signedInAdmin(env.h)).cookie;

/** Moves a room's expiry to a number of days from now. */
const expiresIn = (id: string, days: number) =>
  db()
    .collection('listings')
    .updateOne(
      { _id: new ObjectId(id) },
      { $set: { expiresAt: new Date(env.h.clock.now().getTime() + days * DAY) } },
    );

async function reminderToken(cookie: string): Promise<string> {
  await env.h.deliverEmails();
  return tokenFromEmail(lastEmailTo(env.h.emails, await emailOf(cookie)), '/confirm-availability');
}

describe('availability (FR-L7, FR-S1, FR-S2)', () => {
  it('reminds once, changes nothing on opening, and extends the room on answering', async () => {
    const room = await publishRoom(env);
    await expiresIn(room.listingId, 2);
    await run('availability.reminders');
    await run('availability.reminders');
    expect(
      await db().collection('availabilityChecks').countDocuments({ listingId: room.listingId }),
    ).toBe(1);
    const token = await reminderToken(room.landlord.cookie);
    const shown = await env.h.get(`/api/availability/${token}`);
    const doc = await listingDoc(env.h, room.listingId);
    expect(shown.body).toMatchObject({
      roomType: doc?.['roomType'] as unknown,
      rentCents: doc?.['rentCents'] as unknown,
    });
    expect((await env.h.get(`/api/availability/${token}`)).status).toBe(200);
    const answer = await env.h.post(`/api/availability/${token}`, { answer: 'available' });
    expect(answer.status).toBe(204);
    const expiresAt = (await listingDoc(env.h, room.listingId))?.['expiresAt'] as Date;
    expect(expiresAt.getTime()).toBe(env.h.clock.now().getTime() + 14 * DAY);
    const again = await env.h.post(`/api/availability/${token}`, { answer: 'available' });
    expect(again.status).not.toBe(204);
  });

  it('marks a room as rented from the link', async () => {
    const room = await publishRoom(env);
    await expiresIn(room.listingId, 0.5);
    await run('availability.reminders');
    const token = await reminderToken(room.landlord.cookie);
    await env.h.post(`/api/availability/${token}`, { answer: 'rented' });
    expect(await statusOf(room.listingId)).toBe('rented');
  });

  it('expires a room that was not confirmed', async () => {
    const room = await publishRoom(env);
    await expiresIn(room.listingId, -1);
    await run('listings.expire');
    expect(await statusOf(room.listingId)).toBe('expired');
  });

  it('repairs a room whose tier a handler missed', async () => {
    const room = await publishRoom(env);
    await db()
      .collection('landlordProfiles')
      .updateOne({ userId: room.landlord.userId }, { $set: { tier: 'registered' } });
    await run('listings.consistency');
    expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(404);
  });

  it('rolls events up once per room and day', async () => {
    const room = await publishRoom(env);
    const at = new Date(env.h.clock.now().getTime() - DAY);
    await db().collection('events').insertOne({
      listingId: room.listingId,
      landlordUserId: room.landlord.userId,
      type: 'view',
      at,
    });
    await run('analytics.rollup');
    await run('analytics.rollup');
    const rows = await db()
      .collection('listingStatsDaily')
      .find({ listingId: room.listingId })
      .toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ views: 1, contacts: 0 });
  });
});

describe('account actions (FR-A3, FR-A7, FR-A8, FR-L11)', () => {
  it('hides a suspended landlord and shows the rooms again after reinstating', async () => {
    const room = await publishRoom(env);
    const cookie = await admin();
    const path = `/api/admin/landlords/${room.landlord.userId}`;
    const suspended = await env.h.post(`${path}/suspend`, { reason: 'Complaints' }, { cookie });
    expect(suspended.status).toBe(204);
    expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(404);
    await env.h.post(`${path}/reinstate`, {}, { cookie });
    expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(200);
  });

  it('changes an email address, ends sessions and asks for confirmation', async () => {
    const landlord = await signedInLandlord(env.h);
    const old = await emailOf(landlord.cookie);
    const cookie = await admin();
    const changed = await env.h.post(
      `/api/admin/landlords/${landlord.userId}/change-email`,
      { email: 'new.address@example.com', reason: 'Lost phone', identityCheck: 'video_call' },
      { cookie },
    );
    expect(changed.status).toBe(204);
    expect((await env.h.get('/api/me', { cookie: landlord.cookie })).status).toBe(401);
    await env.h.deliverEmails();
    expect(lastEmailTo(env.h.emails, old).subject).toBe('Your email address was changed');
    const token = tokenFromEmail(
      lastEmailTo(env.h.emails, 'new.address@example.com'),
      '/verify-email',
    );
    expect((await env.h.post('/api/auth/verify-email', { token })).status).toBe(200);
    const audit = await db().collection('auditLogs').findOne({ action: 'account.email_changed' });
    expect(JSON.stringify(audit)).not.toContain('example.com');
  });

  it('lists a contact request with the matching account and closes it', async () => {
    const landlord = await signedInLandlord(env.h, { mobile: '084 222 3333' });
    await env.h.post('/api/contact-admin', {
      name: 'Thabo Test',
      mobile: '084 222 3333',
      message: 'I cannot open my email any more.',
    });
    const cookie = await admin();
    const list = body<{ items: Array<{ id: string; landlordUserId: string }> }>(
      await env.h.get('/api/admin/contact-requests', { cookie }),
    );
    expect(list.items[0]?.landlordUserId).toBe(landlord.userId);
    const closed = await env.h.post(
      `/api/admin/contact-requests/${list.items[0]?.id}/outcome`,
      { outcome: 'resolved' },
      { cookie },
    );
    expect(closed.status).toBe(204);
  });

  it('gives counts', async () => {
    const cookie = await admin();
    const stats = await env.h.get('/api/admin/stats', { cookie });
    expect(stats.status).toBe(200);
    expect(body<{ listings: object }>(stats).listings).toBeTypeOf('object');
    expect((await env.h.get('/api/admin/report-summary', { cookie })).status).toBe(200);
    expect((await env.h.get('/api/admin/stats')).status).toBe(401);
  });
});

describe('deletion on request (NFR-L4)', () => {
  it('destroys the key and leaves no record of the landlord outside the audit log', async () => {
    const room = await publishRoom(env);
    const userId = room.landlord.userId;
    const cookie = await admin();
    const path = `/api/admin/landlords/${userId}/delete`;
    expect((await env.h.post(path, {}, { cookie })).status).toBe(400);
    const done = await env.h.post(path, { confirm: 'DELETE' }, { cookie });
    expect(done.status).toBe(204);
    expect(await db().collection('dataKeys').countDocuments({ ownerId: userId })).toBe(0);
    for (const { name } of await db().listCollections().toArray()) {
      if (name === 'auditLogs') continue;
      const left = await db()
        .collection(name)
        .countDocuments({
          $or: [{ userId }, { landlordUserId: userId }, { ownerId: userId }],
        });
      expect({ name, left }).toEqual({ name, left: 0 });
    }
    expect(
      await db()
        .collection('users')
        .countDocuments({ _id: new ObjectId(userId) }),
    ).toBe(0);
    expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(404);
  });
});

describe('automatic expiry of records (DR-6)', () => {
  it('has a time-to-live index on sessions and both kinds of token', async () => {
    for (const name of ['sessions', 'passwordResetTokens', 'emailVerificationTokens']) {
      const indexes = await db().collection(name).indexes();
      expect(indexes.some((index) => index.expireAfterSeconds === 0)).toBe(true);
    }
  });
});
