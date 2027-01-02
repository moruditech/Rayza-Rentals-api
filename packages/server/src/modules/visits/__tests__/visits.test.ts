import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AdminVisitDto,
  LandlordVisitDto,
  ListingDto,
  VisitRoomDto,
  VisitSummaryDto,
} from '../../../shared/index.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import { stripedJpeg } from '../../../test-support/images.js';
import { staffMayCall } from '../../identity/domain/staff-policy.js';
import {
  approveDirectly,
  body,
  createDraft,
  createProperty,
  listingDoc,
  readyListing,
  signedInLandlord,
  startListingEnv,
  type ListingEnv,
  type SignedIn,
} from '../../listings/__tests__/listing-support.js';

let env: ListingEnv;
let admin: { cookie: string; userId: string };
beforeAll(async () => {
  env = await startListingEnv();
  admin = await signedInAdmin(env.h);
});
afterAll(async () => {
  await env.h.stop();
});

const db = () => env.h.running.composition.platform.db.get();
const run = (job: string) => env.h.running.composition.platform.scheduler.runNow(job);
const staff = () => ({ cookie: admin.cookie });

async function room(): Promise<{ landlord: SignedIn; listingId: string; propertyId: string }> {
  const landlord = await signedInLandlord(env.h);
  return { landlord, ...(await readyListing(env, landlord.cookie)) };
}

const start = async (listingId: string) => {
  const response = await env.h.post('/api/admin/visits', { listingId }, staff());
  expect(response.status).toBe(201);
  return body<AdminVisitDto>(response);
};

const read = async (id: string) =>
  body<AdminVisitDto>(await env.h.get(`/api/admin/visits/${id}`, staff()));

const check = (id: string, key: string, result = 'matches', note = '') =>
  env.h.post(`/api/admin/visits/${id}/checks`, { key, result, note }, staff());

const finish = (id: string, outcome: string, extra: Record<string, unknown> = {}) =>
  env.h.post(`/api/admin/visits/${id}/finish`, { outcome, ...extra }, staff());

async function inspect(id: string, differs: Record<string, string> = {}): Promise<void> {
  for (const item of (await read(id)).items) {
    const note = differs[item.key];
    const response = await check(
      id,
      item.key,
      note === undefined ? 'matches' : 'differs',
      note ?? '',
    );
    expect(response.status).toBe(200);
  }
  await env.h.post(`/api/admin/visits/${id}/report`, { condition: 'good' }, staff());
}

async function visitedRoom() {
  const made = await room();
  const visit = await start(made.listingId);
  await inspect(visit.id);
  expect((await finish(visit.id, 'visited')).status).toBe(204);
  return { ...made, visitId: visit.id };
}

const listing = async (cookie: string, id: string) =>
  body<ListingDto>(await env.h.get(`/api/me/listings/${id}`, { cookie }));

describe('door to door', () => {
  it('marks a room visited from an inspection nobody asked for', async () => {
    const { landlord, listingId } = await room();
    const visit = await start(listingId);
    expect(visit.status).toBe('scheduled');
    expect(visit.address).toContain('12 Main Street');
    expect(visit.items.map((item) => item.key)).toEqual([
      'address',
      'room_type',
      'sharing',
      'rent',
      'deposit',
      'included:water',
      'included:wifi',
      'photos',
      'rules',
    ]);
    // The same room gives the same visit, not a second one.
    expect((await start(listingId)).id).toBe(visit.id);

    await check(visit.id, 'rent');
    expect((await read(visit.id)).status).toBe('in_progress');
    await inspect(visit.id);
    expect((await finish(visit.id, 'visited')).status).toBe(204);

    const done = await read(visit.id);
    expect(done.status).toBe('visited');
    expect(done.agentName).toContain('Reviewer');
    // Documents and the listing still wait, so the badge does not show yet.
    expect(done.live).toBe(false);
    const own = await listing(landlord.cookie, listingId);
    expect(own.visitedAt).toBe(done.visitedAt);
    expect(own.tier).toBe('registered');
    await approveDirectly(env.h, listingId);
    const rooms = body<{ items: VisitRoomDto[] }>(
      await env.h.get(`/api/admin/visits/rooms?landlord=${landlord.userId}`, staff()),
    );
    expect(rooms.items[0]?.badge).toBe('visited_not_live');
  });

  it('needs a condition and every item matching', async () => {
    const { listingId } = await room();
    const visit = await start(listingId);
    await check(visit.id, 'address');
    expect((await finish(visit.id, 'visited')).status).toBe(400);
    await env.h.post(`/api/admin/visits/${visit.id}/report`, { condition: 'poor' }, staff());
    expect((await finish(visit.id, 'visited')).status).toBe(409);
    expect((await finish(visit.id, 'needs_fixing')).status).toBe(409);
  });

  it('voids a check when the listing changes afterwards', async () => {
    const { landlord, listingId } = await room();
    const visit = await start(listingId);
    await inspect(visit.id);
    await env.h.patch(
      `/api/me/listings/${listingId}`,
      { rentCents: 95_000 },
      { cookie: landlord.cookie },
    );
    const rent = (await read(visit.id)).items.find((item) => item.key === 'rent');
    expect(rent).toMatchObject({ result: null, changed: true, cents: 95_000 });
    expect((await finish(visit.id, 'visited')).status).toBe(409);
    await check(visit.id, 'rent');
    expect((await finish(visit.id, 'visited')).status).toBe(204);
  });

  it('keeps the visit open when nobody is there', async () => {
    const { listingId } = await room();
    const visit = await start(listingId);
    expect((await finish(visit.id, 'no_access')).status).toBe(400);
    expect((await finish(visit.id, 'no_access', { newDay: '2027-02-03' })).status).toBe(204);
    expect(await read(visit.id)).toMatchObject({
      status: 'scheduled',
      scheduledDay: '2027-02-03',
    });
  });
});

describe('something differs', () => {
  it('emails the list, moves to To confirm after the fix, and is marked on confirmation', async () => {
    const { landlord, listingId } = await room();
    const visit = await start(listingId);
    await inspect(visit.id, { 'included:wifi': 'No router in the room' });
    expect((await finish(visit.id, 'needs_fixing')).status).toBe(204);
    await env.h.deliverEmails();
    expect(JSON.stringify(env.h.emails)).toContain('No router in the room');
    const mine = body<{ items: LandlordVisitDto[] }>(
      await env.h.get('/api/me/visits', { cookie: landlord.cookie }),
    );
    expect(mine.items[0]?.fixes.map((item) => item.key)).toEqual(['included:wifi']);
    // Staff notes and the note on the room are not stored as readable text.
    expect(JSON.stringify(await db().collection('visits').find().toArray())).not.toContain(
      'router',
    );

    await env.h.patch(
      `/api/me/listings/${listingId}`,
      { inclusions: ['water'] },
      { cookie: landlord.cookie },
    );
    expect((await read(visit.id)).status).toBe('to_confirm');
    const confirmed = await env.h.post(`/api/admin/visits/${visit.id}/confirm`, {}, staff());
    expect(confirmed.status).toBe(204);
    expect((await read(visit.id)).status).toBe('visited');
    expect((await listing(landlord.cookie, listingId)).visitedAt).not.toBeNull();
  });
});

describe('losing the badge', () => {
  it('is not caused by a rent change', async () => {
    const { landlord, listingId, visitId } = await visitedRoom();
    await env.h.patch(
      `/api/me/listings/${listingId}`,
      { rentCents: 99_000, rules: ['No pets.'] },
      { cookie: landlord.cookie },
    );
    expect((await read(visitId)).status).toBe('visited');
  });

  it('follows a change to the room, and confirming keeps the visit date', async () => {
    const { landlord, listingId, visitId } = await visitedRoom();
    const before = (await read(visitId)).visitedAt;
    await env.h.patch(
      `/api/me/listings/${listingId}`,
      { otherInclusions: ['Gym'] },
      { cookie: landlord.cookie },
    );
    expect((await read(visitId)).status).toBe('to_confirm');
    expect((await listing(landlord.cookie, listingId)).visitedAt).toBeNull();
    await env.h.post(`/api/admin/visits/${visitId}/confirm`, {}, staff());
    expect((await read(visitId)).visitedAt).toBe(before);
  });

  it('follows a move to another property', async () => {
    const { landlord, listingId, visitId } = await visitedRoom();
    const other = await createProperty(env.h, landlord.cookie, env.otherAreaId);
    await env.h.patch(
      `/api/me/listings/${listingId}`,
      { propertyId: other },
      { cookie: landlord.cookie },
    );
    expect((await read(visitId)).status).toBe('to_confirm');
  });

  it('comes after 12 months, and the room is due again', async () => {
    const { listingId, visitId } = await visitedRoom();
    await db()
      .collection('visits')
      .updateOne({ _id: new ObjectId(visitId) }, { $set: { expiresAt: env.h.clock.now() } });
    await run('visits.tidy');
    expect((await read(visitId)).status).toBe('expired');
    expect((await listingDoc(env.h, listingId))?.['visited']).toBe(false);
    const due = body<{ items: VisitSummaryDto[] }>(
      await env.h.get('/api/admin/visits?tab=due', staff()),
    );
    expect(due.items.map((item) => item.id)).toContain(visitId);
  });
});

describe('requested visits', () => {
  it('takes drafts and several rooms, once each, for the owner only', async () => {
    const { landlord, listingId, propertyId } = await room();
    const draft = await createDraft(env.h, landlord.cookie, propertyId);
    const ask = (cookie: string, listingIds: string[]) =>
      env.h.post('/api/me/visits', { listingIds, note: 'Come after 4pm' }, { cookie });
    const other = await signedInLandlord(env.h);
    expect((await ask(other.cookie, [listingId])).status).toBe(404);
    expect((await ask(landlord.cookie, [listingId, draft])).status).toBe(201);
    expect((await ask(landlord.cookie, [listingId])).status).toBe(409);

    const waiting = body<{ items: VisitSummaryDto[] }>(
      await env.h.get('/api/admin/visits?tab=requested', staff()),
    ).items;
    const first = waiting.find((item) => item.listingId === listingId);
    const second = waiting.find((item) => item.listingId === draft);
    const booked = await env.h.post(
      `/api/admin/visits/${first?.id}/schedule`,
      { agentId: admin.userId, day: '2027-03-04' },
      staff(),
    );
    expect(booked.status).toBe(204);
    const refused = await env.h.post(
      `/api/admin/visits/${second?.id}/decline`,
      { reason: 'Finish the listing first.' },
      staff(),
    );
    expect(refused.status).toBe(204);
    await env.h.deliverEmails();
    const sent = JSON.stringify(env.h.emails);
    expect(sent).toContain('2027-03-04');
    expect(sent).toContain('Finish the listing first.');
  });
});

describe('a room that is not genuine', () => {
  it('is suspended at once, even as a draft', async () => {
    const { listingId } = await room();
    const visit = await start(listingId);
    expect((await finish(visit.id, 'not_genuine')).status).toBe(204);
    expect((await listingDoc(env.h, listingId))?.['status']).toBe('suspended');
    expect((await read(visit.id)).status).toBe('not_genuine');
  });
});

describe('agent photos', () => {
  it('are stored encrypted and shown to staff only', async () => {
    const { landlord, listingId } = await room();
    const visit = await start(listingId);
    const photo = await stripedJpeg({ seed: 3, width: 640, height: 480 });
    const added = await env.h.upload(`/api/admin/visits/${visit.id}/photos`, photo, staff());
    expect(added.status).toBe(201);
    const [stored] = [...env.storage.privateObjects.entries()].filter(([key]) =>
      key.startsWith('visits/'),
    );
    expect(stored?.[1].body.subarray(0, 2)).not.toEqual(Buffer.from([0xff, 0xd8]));
    const url = body<AdminVisitDto>(added).photos[0]?.url ?? '';
    expect((await env.h.get(url, staff())).headers['content-type']).toBe('image/jpeg');
    expect((await env.h.get(url, { cookie: landlord.cookie })).status).toBe(403);
  });
});

describe('records from before', () => {
  it('turns a waiting request and an earlier badge into visits', async () => {
    const asked = await room();
    const marked = await room();
    await db().collection('verifications').insertOne({
      landlordUserId: asked.landlord.userId,
      kind: 'visit',
      status: 'submitted',
      listingId: asked.listingId,
      documents: [],
      links: [],
      createdAt: env.h.clock.now(),
    });
    await db()
      .collection('listings')
      .updateOne({ _id: new ObjectId(marked.listingId) }, { $set: { visited: true } });

    await run('visits.adopt');

    const rows = async (listingId: string) =>
      db().collection('visits').find({ listingId }).toArray();
    expect(await rows(asked.listingId)).toMatchObject([{ status: 'requested' }]);
    expect(await rows(marked.listingId)).toMatchObject([{ status: 'visited' }]);
    expect(await db().collection('verifications').countDocuments({ kind: 'visit' })).toBe(0);
  });
});

describe('who may use it', () => {
  it('lets field agents and reviewers inspect, and keeps documents from agents', () => {
    for (const role of ['field_agent', 'reviewer'] as const) {
      expect(staffMayCall(role, 'GET', '/visits')).toBe(true);
      expect(staffMayCall(role, 'POST', '/visits/abc/finish')).toBe(true);
    }
    expect(staffMayCall('field_agent', 'GET', '/verifications')).toBe(false);
  });
});
