import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminListingDto, ListingDto } from '../../../shared/index.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import { lastEmailTo } from '../../../test-support/app-harness.js';
import {
  body,
  listingDoc,
  readyListing,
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

/** A landlord with checked documents and a submitted room. */
async function submittedRoom() {
  const admin = await signedInAdmin(env.h);
  const landlord = await signedInLandlord(env.h);
  const { listingId } = await readyListing(env, landlord.cookie);
  await env.h.running.composition.apis?.landlords.setTier({
    userId: landlord.userId,
    tier: 'documents_checked',
    adminId: admin.userId,
  });
  const submit = await env.h.post(
    `/api/me/listings/${listingId}/submit`,
    {},
    { cookie: landlord.cookie },
  );
  expect(submit.status).toBe(200);
  const queue = async () =>
    body<{ items: AdminListingDto[] }>(
      await env.h.get('/api/admin/listings/queue', { cookie: admin.cookie }),
    ).items;
  const seen = async () => (await queue()).find((room) => room.id === listingId);
  const decide = (payload: Record<string, unknown>) =>
    env.h.post(`/api/admin/listings/${listingId}/decision`, payload, { cookie: admin.cookie });
  return { admin, landlord, listingId, queue, seen, decide };
}

describe('listing review queue (FR-A1)', () => {
  it('needs an administrator', async () => {
    const { cookie } = await signedInLandlord(env.h);
    expect((await env.h.get('/api/admin/listings/queue', { cookie })).status).toBe(403);
    expect((await env.h.get('/api/admin/listings/queue')).status).toBe(401);
  });

  it('shows the room with the landlord details the administrator needs', async () => {
    const { seen, landlord } = await submittedRoom();
    const room = await seen();
    expect(room?.status).toBe('pending_review');
    expect(room?.exactAddress).toBe('12 Main Street, Klarinet');
    expect(room?.landlordName).toContain('Test Landlord');
    expect(room?.mobile).toMatch(/^\+27/);
    expect(room?.landlordChecked).toBe(true);
    expect(room?.landlordUserId).toBe(landlord.userId);
  });
});

describe('approving (D-01, FR-S1)', () => {
  it('makes the room live with an expiry date, emails the landlord and audits it', async () => {
    const { seen, decide, listingId, landlord } = await submittedRoom();
    const room = await seen();
    const response = await decide({ decision: 'approve', seenUpdatedAt: room?.updatedAt });
    expect(response.status).toBe(204);

    const mine = body<ListingDto>(
      await env.h.get(`/api/me/listings/${listingId}`, { cookie: landlord.cookie }),
    );
    expect(mine.status).toBe('active');
    const days =
      (new Date(mine.expiresAt ?? 0).getTime() - env.h.clock.now().getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(14);

    await env.h.deliverEmails();
    const me = body<{ email: string }>(await env.h.get('/api/me', { cookie: landlord.cookie }));
    const email = lastEmailTo(env.h.emails, me.email);
    expect(email.subject).toBe('Your room is approved');
    expect(email.text).toContain('Klarinet');
    expect(email.text).toContain('http://localhost:3000/dashboard');

    const logs = await db().collection('auditLogs').find({ 'entity.id': listingId }).toArray();
    expect(logs.map((entry): unknown => entry['action'])).toContain('listing.approved');
  });

  it('refuses a landlord whose documents are not checked', async () => {
    const admin = await signedInAdmin(env.h);
    const landlord = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, landlord.cookie);
    await env.h.post(`/api/me/listings/${listingId}/submit`, {}, { cookie: landlord.cookie });
    const room = await listingDoc(env.h, listingId);
    const response = await env.h.post(
      `/api/admin/listings/${listingId}/decision`,
      { decision: 'approve', seenUpdatedAt: (room?.['updatedAt'] as Date).toISOString() },
      { cookie: admin.cookie },
    );
    expect(response.status).toBe(409);
    expect((await listingDoc(env.h, listingId))?.['status']).toBe('pending_review');
  });

  it('refuses a room edited after the administrator opened it', async () => {
    const { seen, decide, listingId, landlord } = await submittedRoom();
    const opened = await seen();
    env.h.clock.advance(1000); // the edit is saved with a later time
    await env.h.patch(
      `/api/me/listings/${listingId}`,
      { description: 'New description.' },
      { cookie: landlord.cookie },
    );
    const response = await decide({ decision: 'approve', seenUpdatedAt: opened?.updatedAt });
    expect(response.status).toBe(409);
    expect((await listingDoc(env.h, listingId))?.['status']).toBe('pending_review');
    const fresh = await seen();
    expect((await decide({ decision: 'approve', seenUpdatedAt: fresh?.updatedAt })).status).toBe(
      204,
    );
  });

  it('refuses a room that lost photos while waiting', async () => {
    const { seen, decide, listingId, landlord } = await submittedRoom();
    const opened = await seen();
    const photoId = opened?.photos[0]?.id ?? '';
    await env.h.delete(`/api/me/listings/${listingId}/photos/${photoId}`, {
      cookie: landlord.cookie,
    });
    const fresh = await seen();
    expect((await decide({ decision: 'approve', seenUpdatedAt: fresh?.updatedAt })).status).toBe(
      409,
    );
  });

  it('cannot decide twice', async () => {
    const { seen, decide } = await submittedRoom();
    const room = await seen();
    await decide({ decision: 'approve', seenUpdatedAt: room?.updatedAt });
    expect(
      (await decide({ decision: 'reject', reason: 'Too late.', seenUpdatedAt: room?.updatedAt }))
        .status,
    ).toBe(409);
  });
});

describe('rejecting and requesting changes (FR-L5)', () => {
  it.each([
    ['reject', 'rejected', 'Your room was not approved'],
    ['request_changes', 'draft', 'Please change your room listing'],
  ])(
    '%s needs a reason, shows it to the landlord and emails it',
    async (decision, status, subject) => {
      const { seen, decide, listingId, landlord } = await submittedRoom();
      const room = await seen();
      expect((await decide({ decision, seenUpdatedAt: room?.updatedAt })).status).toBe(400);
      const response = await decide({
        decision,
        reason: 'Please add a clearer photo of the bed.',
        seenUpdatedAt: room?.updatedAt,
      });
      expect(response.status).toBe(204);
      const mine = body<ListingDto>(
        await env.h.get(`/api/me/listings/${listingId}`, { cookie: landlord.cookie }),
      );
      expect(mine.status).toBe(status);
      expect(mine.reviewNote).toBe('Please add a clearer photo of the bed.');

      await env.h.deliverEmails();
      const me = body<{ email: string }>(await env.h.get('/api/me', { cookie: landlord.cookie }));
      const email = lastEmailTo(env.h.emails, me.email);
      expect(email.subject).toBe(subject);
      expect(email.text).toContain('clearer photo of the bed');
    },
  );

  it('a corrected room can be submitted again and the note is cleared', async () => {
    const { seen, decide, listingId, landlord } = await submittedRoom();
    const room = await seen();
    await decide({
      decision: 'request_changes',
      reason: 'Add detail.',
      seenUpdatedAt: room?.updatedAt,
    });
    await env.h.post(`/api/me/listings/${listingId}/submit`, {}, { cookie: landlord.cookie });
    const mine = body<ListingDto>(
      await env.h.get(`/api/me/listings/${listingId}`, { cookie: landlord.cookie }),
    );
    expect(mine.status).toBe('pending_review');
    expect(mine.reviewNote).toBeNull();
  });
});

describe('administrator transitions over HTTP (SDD 6.2)', () => {
  it('only a room waiting for review can be decided', async () => {
    const { admin, listingId, seen } = await submittedRoom();
    const room = await seen();
    await setStatusDirectly(env.h, listingId, 'paused');
    const response = await env.h.post(
      `/api/admin/listings/${listingId}/decision`,
      { decision: 'approve', seenUpdatedAt: room?.updatedAt },
      { cookie: admin.cookie },
    );
    expect(response.status).toBe(409);
  });
});
