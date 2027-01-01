import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ListingDto } from '../../../shared/index.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import {
  body,
  listingDoc,
  publishRoom,
  setStatusDirectly,
  signedInLandlord,
  startListingEnv,
  type ListingEnv,
} from './listing-support.js';

let env: ListingEnv;
beforeAll(async () => {
  env = await startListingEnv();
});
afterAll(async () => {
  await env.h.stop();
});

const db = () => env.h.running.composition.platform.db.get();
const queued = (template: string) => db().collection('outbox').countDocuments({ template });

describe('copying a room', () => {
  it('makes a draft with the same details and no photos', async () => {
    const landlord = await signedInLandlord(env.h);
    const room = await publishRoom(env, { landlord });
    const response = await env.h.post(
      `/api/me/listings/${room.listingId}/copy`,
      {},
      { cookie: landlord.cookie },
    );
    expect(response.status).toBe(201);
    const copy = body<ListingDto>(response);
    const source = await listingDoc(env.h, room.listingId);
    expect(copy).toMatchObject({ status: 'draft', photos: [] });
    expect(copy.rentCents).toBe(source?.['rentCents']);
    expect(copy.id).not.toBe(room.listingId);
  });

  it('refuses another landlord’s room', async () => {
    const room = await publishRoom(env);
    const other = await signedInLandlord(env.h);
    const response = await env.h.post(
      `/api/me/listings/${room.listingId}/copy`,
      {},
      { cookie: other.cookie },
    );
    expect(response.status).toBe(404);
  });
});

describe('editing a rented room', () => {
  it('saves a new rent and holds it for review on relist', async () => {
    const landlord = await signedInLandlord(env.h);
    const room = await publishRoom(env, { landlord });
    await setStatusDirectly(env.h, room.listingId, 'rented', { freeFrom: '2099-01-01' });
    const response = await env.h.patch(
      `/api/me/listings/${room.listingId}`,
      { rentCents: 999_900 },
      { cookie: landlord.cookie },
    );
    expect(response.status).toBe(200);
    const saved = await listingDoc(env.h, room.listingId);
    expect(saved).toMatchObject({ status: 'rented', rentCents: 999_900, reviewOnRelist: true });
    expect(saved?.['freeFrom']).toBeUndefined();
  });
});

describe('lifting a suspension', () => {
  it('sends the room back to review', async () => {
    const admin = await signedInAdmin(env.h);
    const room = await publishRoom(env);
    await setStatusDirectly(env.h, room.listingId, 'suspended');
    const path = `/api/admin/listings/${room.listingId}/lift-suspension`;
    expect((await env.h.post(path, {}, { cookie: admin.cookie })).status).toBe(204);
    expect((await listingDoc(env.h, room.listingId))?.['status']).toBe('pending_review');
    expect(await queued('listing_suspension_lifted')).toBe(1);
    expect((await env.h.post(path, {}, { cookie: admin.cookie })).status).toBe(409);
  });
});

describe('telling people about work', () => {
  it('emails the landlord the result of a document check', async () => {
    const admin = await signedInAdmin(env.h);
    const landlord = await signedInLandlord(env.h);
    const sent = await env.h.uploadFiles(
      '/api/me/verifications',
      'documents',
      [
        {
          bytes: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF'),
          filename: 'id.pdf',
          contentType: 'application/pdf',
        },
      ],
      { cookie: landlord.cookie },
    );
    const { id } = body<{ id: string }>(sent);
    const decided = await env.h.post(
      `/api/admin/verifications/${id}/decision`,
      { decision: 'approve' },
      { cookie: admin.cookie },
    );
    expect(decided.status).toBe(204);
    expect(await queued('verification_approved')).toBe(1);
  });

  it('emails staff once when a room is reported as a scam', async () => {
    await signedInAdmin(env.h);
    const room = await publishRoom(env);
    const report = () =>
      env.h.post(`/api/listings/${room.slug}/reports`, { reason: 'suspected_scam' });
    await report();
    const first = await queued('admin_scam_report');
    expect(first).toBeGreaterThan(0);
    await report();
    expect(await queued('admin_scam_report')).toBe(first);
  });
});

describe('exporting a person’s data', () => {
  it('gives a super administrator the account, rooms and waiting list', async () => {
    const admin = await signedInAdmin(env.h);
    const landlord = await signedInLandlord(env.h, {
      fullName: 'Export Person',
      email: 'export.person@example.com',
    });
    await publishRoom(env, { landlord });
    const response = await env.h.post(
      '/api/admin/data-export',
      { email: 'export.person@example.com' },
      { cookie: admin.cookie },
    );
    expect(response.status).toBe(200);
    const data = body<{ account: { fullName: string }; rooms: unknown[] }>(response);
    expect(data.account.fullName).toBe('Export Person');
    expect(data.rooms).toHaveLength(1);
  });

  it('is closed to visitors', async () => {
    const response = await env.h.post('/api/admin/data-export', { email: 'a@example.com' });
    expect(response.status).toBe(401);
  });
});
