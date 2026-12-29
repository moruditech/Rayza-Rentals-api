import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ListingDto } from '../../../shared/index.js';
import { STRONG_PASSWORD } from '../../../test-support/app-harness.js';
import {
  addPhotos,
  approveDirectly,
  body,
  completeFields,
  createDraft,
  createProperty,
  listingDoc,
  readyListing,
  setStatusDirectly,
  signedInLandlord,
  startListingEnv,
  type ListingEnv,
  markDocumentsSubmitted,
} from './listing-support.js';

let env: ListingEnv;
beforeAll(async () => {
  env = await startListingEnv();
});
afterAll(async () => {
  await env.h.stop();
});

type Problems = { error: { code: string; message: string; fields?: Record<string, string[]> } };
const problems = (response: { body: unknown }) => body<Problems>(response).error;
const get = (cookie: string, id: string) => env.h.get(`/api/me/listings/${id}`, { cookie });
const patch = (cookie: string, id: string, change: unknown) =>
  env.h.patch(`/api/me/listings/${id}`, change, { cookie });
const act = (cookie: string, id: string, action: string) =>
  env.h.post(`/api/me/listings/${id}/${action}`, {}, { cookie });
const statusOf = async (id: string): Promise<unknown> => (await listingDoc(env.h, id))?.['status'];

describe('creating and saving a draft (FR-L2, FR-L3)', () => {
  it('starts a draft from a property, with a public slug and the landlord\u2019s details held as ciphertext', async () => {
    const { cookie } = await signedInLandlord(env.h, {
      fullName: 'Slug Person',
      mobile: '082 910 0001',
    });
    const propertyId = await createProperty(env.h, cookie, env.areaId);
    const response = await env.h.post('/api/me/listings', { propertyId }, { cookie });
    expect(response.status).toBe(201);
    const listing = body<ListingDto>(response);
    expect(listing).toMatchObject({
      status: 'draft',
      propertyId,
      area: { name: 'Klarinet', townName: 'Witbank' },
      tier: 'registered',
      photos: [],
      rentCents: null,
      inclusions: [],
    });
    expect(listing.slug).toMatch(/^room-klarinet-[a-z2-9]{6}$/);

    const raw = JSON.stringify(await listingDoc(env.h, listing.id));
    for (const secret of ['Slug', 'Person', '+27829100001', 'Main Street'])
      expect(raw).not.toContain(secret);
  });

  it('saves any step on its own, and keeps what was saved', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const propertyId = await createProperty(env.h, cookie, env.areaId);
    const id = await createDraft(env.h, cookie, propertyId);

    await patch(cookie, id, { roomType: 'bachelor_flat', rentCents: 120_000 });
    await patch(cookie, id, {
      inclusions: ['water', 'electricity'],
      otherInclusions: ['Gym'],
      sharing: 'private_room',
    });
    const saved = body<ListingDto>(
      await patch(cookie, id, { terms: { noPayslipRequired: true }, rules: ['Quiet after 22:00'] }),
    );
    expect(saved).toMatchObject({
      roomType: 'bachelor_flat',
      rentCents: 120_000,
      inclusions: ['water', 'electricity'],
      sharing: 'private_room',
      otherInclusions: ['Gym'],
      rules: ['Quiet after 22:00'],
      terms: {
        monthToMonth: false,
        weeklyPaymentAccepted: false,
        noPayslipRequired: true,
        shortStayAccepted: false,
      },
    });
    expect(body<ListingDto>(await get(cookie, id))).toMatchObject({
      rentCents: 120_000,
      roomType: 'bachelor_flat',
    });
  });

  it('keeps money as whole cents and rejects typos and unknown choices, in plain English', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    const lowRent = await patch(cookie, id, { rentCents: 5_000 });
    expect(lowRent.status).toBe(400);
    expect(problems(lowRent).fields?.['rentCents']).toEqual([
      'The rent is too low. Check the amount.',
    ]);
    expect((await patch(cookie, id, { rentCents: 900.5 })).status).toBe(400);
    expect((await patch(cookie, id, { roomType: 'castle' })).status).toBe(400);
    expect((await patch(cookie, id, { availableFrom: 'soon' })).status).toBe(400);
    expect((await patch(cookie, id, {})).status).toBe(400);
  });

  it('only lets a landlord use their own property, and only their own listings', async () => {
    const a = await signedInLandlord(env.h);
    const b = await signedInLandlord(env.h);
    const propertyA = await createProperty(env.h, a.cookie, env.areaId);
    expect(
      (await env.h.post('/api/me/listings', { propertyId: propertyA }, { cookie: b.cookie }))
        .status,
    ).toBe(404);

    const listingA = await createDraft(env.h, a.cookie, propertyA);
    expect((await get(b.cookie, listingA)).status).toBe(404);
    expect((await patch(b.cookie, listingA, { rentCents: 90_000 })).status).toBe(404);
    expect((await act(b.cookie, listingA, 'pause')).status).toBe(404);
    expect((await env.h.delete(`/api/me/listings/${listingA}`, { cookie: b.cookie })).status).toBe(
      404,
    );
    const propertyB = await createProperty(env.h, b.cookie, env.areaId);
    expect((await patch(a.cookie, listingA, { propertyId: propertyB })).status).toBe(400);
    expect(
      body<{ items: unknown[] }>(await env.h.get('/api/me/listings', { cookie: b.cookie })).items,
    ).toHaveLength(0);
  });

  it('deletes a listing softly: gone for the landlord, kept in the database (DR-4)', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    expect((await env.h.delete(`/api/me/listings/${id}`, { cookie })).status).toBe(204);
    expect((await get(cookie, id)).status).toBe(404);
    expect(
      body<{ items: unknown[] }>(await env.h.get('/api/me/listings', { cookie })).items,
    ).toHaveLength(0);
    expect((await listingDoc(env.h, id))?.['deletedAt']).toBeInstanceOf(Date);
  });

  it('is for signed-in landlords only', async () => {
    expect((await env.h.get('/api/me/listings')).status).toBe(401);
    expect((await env.h.post('/api/me/properties', {})).status).toBe(401);
    const identity = env.h.running.composition.apis?.identity;
    await identity?.createAdmin({
      fullName: 'Listing Admin',
      email: 'listing.admin@example.com',
      password: STRONG_PASSWORD,
    });
    const first = await env.h.post('/api/admin/auth/login', {
      email: 'listing.admin@example.com',
      password: STRONG_PASSWORD,
    });
    const adminCookie = String(first.headers['set-cookie']).split(';')[0] ?? '';
    expect((await env.h.get('/api/me/listings', { cookie: adminCookie })).status).toBe(403);
  });
});

describe('photos (FR-L4, FR-S5, NFR-S5)', () => {
  it('stores two WebP images per photo and returns addresses on the assets domain', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    const before = env.storage.publicObjects.size;
    await addPhotos(env.h, cookie, id, 1);
    expect(env.storage.publicObjects.size).toBe(before + 2);

    const photo = body<ListingDto>(await get(cookie, id)).photos[0];
    expect(photo?.thumbUrl).toMatch(
      /^https:\/\/assets\.rayza\.example\/listings\/[0-9a-f]{24}\/[A-Za-z0-9_-]{22}-480\.webp$/,
    );
    expect(photo?.displayUrl).toMatch(/-1200\.webp$/);
    expect(photo).toMatchObject({ width: 640, height: 480 });
  });

  it('rejects a file that is not a photo, a file that is too big, and a request with no file', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    const path = `/api/me/listings/${id}/photos`;

    const notPhoto = await env.h.upload(path, Buffer.from('%PDF-1.4 not a photo'), {
      cookie,
      filename: 'room.jpg',
      contentType: 'image/jpeg',
    });
    expect(notPhoto.status).toBe(400);
    expect(problems(notPhoto).fields?.['photo']?.[0]).toContain('JPEG, PNG or WebP');

    const huge = await env.h.upload(path, Buffer.alloc(7 * 1024 * 1024, 1), { cookie });
    expect(huge.status).toBe(413);
    expect(problems(huge).code).toBe('PAYLOAD_TOO_LARGE');

    const none = await env.h.post(path, {}, { cookie });
    expect(none.status).toBe(400);
    expect(body<ListingDto>(await get(cookie, id)).photos).toHaveLength(0);
  });

  it('allows twelve photos, no more, and leaves no stray files for the refused one', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    await addPhotos(env.h, cookie, id, 12);
    const filesBefore = env.storage.publicObjects.size;
    const over = await addPhotos(env.h, cookie, id, 1).catch((error: Error) => error);
    expect((over as Error).message).toContain('409');
    expect(env.storage.publicObjects.size).toBe(filesBefore);
  }, 60_000);

  it('removes a photo and its files, and reorders photos without review', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    await addPhotos(env.h, cookie, id, 3);
    const photos = body<ListingDto>(await get(cookie, id)).photos;
    const [first, second, third] = photos.map((photo) => photo.id);

    const reordered = await env.h.patch(
      `/api/me/listings/${id}/photos`,
      { photoIds: [third, first, second] },
      { cookie },
    );
    expect(body<ListingDto>(reordered).photos.map((photo) => photo.id)).toEqual([
      third,
      first,
      second,
    ]);
    expect(
      (
        await env.h.patch(
          `/api/me/listings/${id}/photos`,
          { photoIds: [first, second] },
          { cookie },
        )
      ).status,
    ).toBe(400);

    const files = env.storage.publicObjects.size;
    const removed = await env.h.delete(`/api/me/listings/${id}/photos/${third}`, { cookie });
    expect(body<ListingDto>(removed).photos.map((photo) => photo.id)).toEqual([first, second]);
    expect(env.storage.publicObjects.size).toBe(files - 2);
    expect((await env.h.delete(`/api/me/listings/${id}/photos/${third}`, { cookie })).status).toBe(
      404,
    );
  });

  it('announces each new photo with its hash, for the reused-photo check (FR-A6)', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    const heard: Array<{ listingId: string; phash: string }> = [];
    env.h.running.composition.platform.events.subscribe('PhotoAdded', 'test.photos', (event) => {
      heard.push({ listingId: event.listingId, phash: event.phash });
    });
    await addPhotos(env.h, cookie, id, 1);
    expect(heard).toHaveLength(1);
    expect(heard[0]?.listingId).toBe(id);
    expect(heard[0]?.phash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('refuses uploads for someone else\u2019s listing', async () => {
    const a = await signedInLandlord(env.h);
    const b = await signedInLandlord(env.h);
    const id = await createDraft(
      env.h,
      a.cookie,
      await createProperty(env.h, a.cookie, env.areaId),
    );
    const response = await env.h.upload(`/api/me/listings/${id}/photos`, Buffer.from('x'), {
      cookie: b.cookie,
    });
    expect(response.status).toBe(404);
  });
});

describe('submitting for review (FR-L4, FR-L5, SDD 6.2)', () => {
  it('says exactly what is missing, in plain English', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    const response = await act(cookie, id, 'submit');
    expect(response.status).toBe(400);
    const fields = problems(response).fields ?? {};
    expect(fields['roomType']).toEqual(['Choose the type of room.']);
    expect(fields['rentCents']).toEqual(['Enter the monthly rent.']);
    expect(fields['sharing']).toEqual(['Say whether the room is shared.']);
    expect(fields['photos']).toEqual(['Add at least 3 photos of the room.']);
    expect(await statusOf(id)).toBe('draft');
  });

  it('needs three photos, not two', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const propertyId = await createProperty(env.h, cookie, env.areaId);
    const id = await createDraft(env.h, cookie, propertyId);
    await markDocumentsSubmitted(env.h, cookie);
    await patch(cookie, id, completeFields(propertyId));
    await addPhotos(env.h, cookie, id, 2);
    expect(problems(await act(cookie, id, 'submit')).fields?.['photos']).toBeDefined();
    await addPhotos(env.h, cookie, id, 1);
    expect((await act(cookie, id, 'submit')).status).toBe(200);
  });

  it('moves a complete listing to review, records the time, and refuses a second submission', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    const heard: Array<{ from: string; to: string }> = [];
    env.h.running.composition.platform.events.subscribe(
      'ListingStatusChanged',
      'test.status',
      (event) => {
        heard.push({ from: event.from, to: event.to });
      },
    );

    const submitted = await act(cookie, listingId, 'submit');
    expect(submitted.status).toBe(200);
    expect(body<ListingDto>(submitted).status).toBe('pending_review');
    expect((await listingDoc(env.h, listingId))?.['submittedAt']).toBeInstanceOf(Date);
    expect(heard).toContainEqual({ from: 'draft', to: 'pending_review' });

    const again = await act(cookie, listingId, 'submit');
    expect(again.status).toBe(409);
    expect(problems(again).code).toBe('CONFLICT');
  });

  it('refuses when the area has been switched off', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    const locations = env.h.running.composition.platform.db.get().collection('locations');
    await locations.updateOne({ slug: 'klarinet' }, { $set: { active: false } });
    const response = await act(cookie, listingId, 'submit');
    await locations.updateOne({ slug: 'klarinet' }, { $set: { active: true } });
    expect(response.status).toBe(400);
    expect(problems(response).fields?.['areaId']).toBeDefined();
  });

  it('lets a rejected listing be corrected and submitted again, and shows the reason (FR-L5)', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    await act(cookie, listingId, 'submit');
    await setStatusDirectly(env.h, listingId, 'rejected', {
      reviewNote: 'The photos are too dark.',
    });
    expect(body<ListingDto>(await get(cookie, listingId))).toMatchObject({
      status: 'rejected',
      reviewNote: 'The photos are too dark.',
    });

    const edited = await patch(cookie, listingId, { description: 'Bright room with a window.' });
    expect(body<ListingDto>(edited)).toMatchObject({ status: 'draft', reviewNote: null });
    expect((await act(cookie, listingId, 'submit')).status).toBe(200);
  });
});

describe('landlord status actions (FR-L2)', () => {
  it('pauses, resumes and marks a live listing as rented', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    await approveDirectly(env.h, listingId);

    expect(body<ListingDto>(await act(cookie, listingId, 'pause')).status).toBe('paused');
    expect(body<ListingDto>(await act(cookie, listingId, 'resume')).status).toBe('active');
    expect(body<ListingDto>(await act(cookie, listingId, 'rented')).status).toBe('rented');
  });

  it('refuses actions that make no sense, with a plain message', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    const draftPause = await act(cookie, listingId, 'pause');
    expect(draftPause.status).toBe(409);
    expect(problems(draftPause).message).toBe('This listing cannot be paused while it is a draft.');
    expect(problems(await act(cookie, listingId, 'rented')).message).toContain(
      'marked as rented while it is a draft',
    );
    expect((await act(cookie, listingId, 'resume')).status).toBe(409);
    expect((await act(cookie, listingId, 'renew')).status).toBe(409);
  });

  it('renews an expired or paused listing with a new expiry (FR-S1)', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    await setStatusDirectly(env.h, listingId, 'expired', {
      expiresAt: new Date(env.h.clock.now().getTime() - 1000),
    });
    const renewed = body<ListingDto>(await act(cookie, listingId, 'renew'));
    expect(renewed.status).toBe('active');
    expect(new Date(renewed.expiresAt ?? '').getTime()).toBe(
      env.h.clock.now().getTime() + 14 * 86_400_000,
    );
  });

  it('does not resume a paused listing whose time ran out, and says to renew instead', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    await setStatusDirectly(env.h, listingId, 'paused', {
      expiresAt: new Date(env.h.clock.now().getTime() - 1000),
    });
    const response = await act(cookie, listingId, 'resume');
    expect(response.status).toBe(409);
    expect(problems(response).message).toBe('This listing has expired. Renew it instead.');
    expect(body<ListingDto>(await act(cookie, listingId, 'renew')).status).toBe('active');
  });

  it('relists a rented room with a new expiry', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    await setStatusDirectly(env.h, listingId, 'rented');
    const relisted = body<ListingDto>(await act(cookie, listingId, 'relist'));
    expect(relisted.status).toBe('active');
    expect(new Date(relisted.expiresAt ?? '').getTime()).toBe(
      env.h.clock.now().getTime() + 14 * 86_400_000,
    );
  });

  it('reviews a relisted room that changed while rented (D-09)', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    await setStatusDirectly(env.h, listingId, 'rented', { reviewOnRelist: true });
    expect(body<ListingDto>(await act(cookie, listingId, 'relist')).status).toBe('pending_review');
    expect((await listingDoc(env.h, listingId))?.['reviewOnRelist']).toBeUndefined();
  });

  it('leaves rented and suspended listings alone', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    for (const status of ['rented', 'suspended']) {
      await setStatusDirectly(env.h, listingId, status);
      for (const action of ['pause', 'resume', 'rented', 'renew', 'submit']) {
        expect((await act(cookie, listingId, action)).status, `${status}/${action}`).toBe(409);
      }
      expect(
        (await patch(cookie, listingId, { description: 'Changed' })).status,
        `${status} edit`,
      ).toBe(409);
      expect(
        (await env.h.upload(`/api/me/listings/${listingId}/photos`, Buffer.from('x'), { cookie }))
          .status,
        `${status} photo`,
      ).toBe(409);
    }
  });
});

describe('edit-to-review rule (D-09, SDD 6.3)', () => {
  async function liveListing(cookie: string) {
    const { listingId, propertyId } = await readyListing(env, cookie);
    await approveDirectly(env.h, listingId);
    return { listingId, propertyId };
  }

  it('keeps a live listing up while a higher rent waits for review', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await liveListing(cookie);
    const response = body<ListingDto>(await patch(cookie, listingId, { rentCents: 95_000 }));
    expect(response).toMatchObject({ status: 'active', changesPending: true });
  });

  it('shows a lower rent at once', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await liveListing(cookie);
    const response = body<ListingDto>(await patch(cookie, listingId, { rentCents: 85_000 }));
    expect(response).toMatchObject({ status: 'active', changesPending: false });
  });

  it('applies other edits straight away, and an edit that changes nothing does nothing', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await liveListing(cookie);
    for (const change of [
      { depositCents: 50_000 },
      { description: 'New text' },
      { rules: ['New rule'] },
      { inclusions: ['water'] },
      { terms: { monthToMonth: false } },
      { availableFrom: '2027-02-01' },
      { rentCents: 90_000 },
    ]) {
      const response = await patch(cookie, listingId, change);
      expect(body<ListingDto>(response).changesPending, JSON.stringify(change)).toBe(false);
    }
  });

  it('queues a live listing for review when a photo is added or removed, but not when photos are reordered', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const first = await liveListing(cookie);
    const photos = body<ListingDto>(await get(cookie, first.listingId)).photos.map(
      (photo) => photo.id,
    );
    const reorder = await env.h.patch(
      `/api/me/listings/${first.listingId}/photos`,
      { photoIds: [...photos].reverse() },
      { cookie },
    );
    expect(body<ListingDto>(reorder).status).toBe('active');

    await addPhotos(env.h, cookie, first.listingId, 1);
    expect(body<ListingDto>(await get(cookie, first.listingId)).changesPending).toBe(true);

    const second = await liveListing(cookie);
    const firstPhoto = body<ListingDto>(await get(cookie, second.listingId)).photos[0]?.id ?? '';
    await env.h.delete(`/api/me/listings/${second.listingId}/photos/${firstPhoto}`, { cookie });
    expect(body<ListingDto>(await get(cookie, second.listingId)).changesPending).toBe(true);
  });

  it('applies the rule to paused listings too, so a paused listing cannot be changed and quietly resumed', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await liveListing(cookie);
    await act(cookie, listingId, 'pause');
    expect(body<ListingDto>(await patch(cookie, listingId, { rentCents: 99_000 }))).toMatchObject({
      status: 'paused',
      changesPending: true,
    });
  });

  it('queues a live listing for review when it moves to another property', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await liveListing(cookie);
    const other = await createProperty(env.h, cookie, env.otherAreaId);
    const response = body<ListingDto>(await patch(cookie, listingId, { propertyId: other }));
    expect(response).toMatchObject({ status: 'active', changesPending: true });
    expect(response.area).toMatchObject({ name: 'Reyno Ridge' });
  });

  it('does not change a draft or a listing already in review', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    expect(body<ListingDto>(await patch(cookie, listingId, { rentCents: 99_000 })).status).toBe(
      'draft',
    );
    await act(cookie, listingId, 'submit');
    expect(body<ListingDto>(await patch(cookie, listingId, { rentCents: 98_000 })).status).toBe(
      'pending_review',
    );
  });
});

describe('reacting to other modules (Architecture 3.3, 7.2)', () => {
  it('queues live listings for review when the landlord changes a phone number (D-09)', async () => {
    const { cookie } = await signedInLandlord(env.h, { mobile: '082 920 0001' });
    const { listingId } = await readyListing(env, cookie);
    await approveDirectly(env.h, listingId);
    const before = JSON.stringify((await listingDoc(env.h, listingId))?.['contact']);

    await env.h.patch('/api/me', { mobile: '083 920 0002' }, { cookie });

    expect(await statusOf(listingId)).toBe('active');
    expect((await listingDoc(env.h, listingId))?.['changesSubmittedAt']).toBeInstanceOf(Date);
    expect(JSON.stringify((await listingDoc(env.h, listingId))?.['contact'])).not.toBe(before);
  });

  it('leaves drafts as drafts when numbers change, but still refreshes their snapshot', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    const before = JSON.stringify((await listingDoc(env.h, listingId))?.['contact']);
    await env.h.patch('/api/me', { whatsappNumber: '072 920 0003' }, { cookie });
    expect(await statusOf(listingId)).toBe('draft');
    expect(JSON.stringify((await listingDoc(env.h, listingId))?.['contact'])).not.toBe(before);
  });

  it('follows the landlord\u2019s tier (D-01) and display name', async () => {
    const { cookie, userId } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    await approveDirectly(env.h, listingId);
    const landlords = env.h.running.composition.apis?.landlords;

    await landlords?.setTier({ userId, tier: 'documents_checked', adminId: 'admin-1' });
    expect((await listingDoc(env.h, listingId))?.['tier']).toBe('documents_checked');
    await landlords?.setTier({ userId, tier: 'registered', adminId: 'admin-1' });
    expect((await listingDoc(env.h, listingId))?.['tier']).toBe('registered');

    const nameBefore = JSON.stringify((await listingDoc(env.h, listingId))?.['cardName']);
    await env.h.patch('/api/me', { fullName: 'Brand New Name' }, { cookie });
    expect(JSON.stringify((await listingDoc(env.h, listingId))?.['cardName'])).not.toBe(nameBefore);
    expect(JSON.stringify(await listingDoc(env.h, listingId))).not.toContain('Brand');
  });
});

describe('audit and storage', () => {
  it('records changes by field name, never by value', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const propertyId = await createProperty(env.h, cookie, env.areaId);
    const id = await createDraft(env.h, cookie, propertyId);
    await patch(cookie, id, { rentCents: 123_456, description: 'Secret description text' });
    const logs = await env.h.running.composition.platform.db
      .get()
      .collection('auditLogs')
      .find({ 'entity.id': id })
      .toArray();
    expect(logs.map((entry): unknown => entry['action'])).toEqual(
      expect.arrayContaining(['listing.created', 'listing.updated']),
    );
    expect(logs.find((entry) => entry['action'] === 'listing.updated')?.['fields']).toEqual([
      'rentCents',
      'description',
    ]);
    const raw = JSON.stringify(logs);
    expect(raw).not.toContain('123456');
    expect(raw).not.toContain('Secret description');
  });

  it('returns 503 FEATURE_UNAVAILABLE for uploads when storage is not configured (D-23)', async () => {
    const { startHarness } = await import('../../../test-support/app-harness.js');
    const bare = await startHarness();
    try {
      const { registerVerified, signIn, newLandlord } =
        await import('../../../test-support/app-harness.js');
      const landlord = await registerVerified(bare, newLandlord());
      const { cookie } = await signIn(bare, landlord);
      const locations = bare.running.composition.apis?.locations;
      const province = await locations?.ensure({
        type: 'province',
        name: 'Mpumalanga',
        parentId: null,
      });
      const town = await locations?.ensure({
        type: 'town',
        name: 'Witbank',
        parentId: province?.id ?? null,
      });
      const area = await locations?.ensure({
        type: 'area',
        name: 'Klarinet',
        parentId: town?.id ?? null,
      });
      const propertyId = await createProperty(bare, cookie, area?.id ?? '');
      const id = await createDraft(bare, cookie, propertyId);
      const response = await bare.upload(`/api/me/listings/${id}/photos`, Buffer.from('x'), {
        cookie,
      });
      expect(response.status).toBe(503);
      expect(problems(response).code).toBe('FEATURE_UNAVAILABLE');
    } finally {
      await bare.stop();
    }
  });
});
