import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId } from 'mongodb';
import { approximateLocation } from '../application/properties-service.js';
import {
  body,
  createDraft,
  createProperty,
  signedInLandlord,
  startListingEnv,
  approveDirectly,
  completeFields,
  type ListingEnv,
} from './listing-support.js';

let env: ListingEnv;
beforeAll(async () => {
  env = await startListingEnv();
});
afterAll(async () => {
  await env.h.stop();
});

type Property = {
  id: string;
  areaId: string;
  areaName: string;
  townName: string;
  exactAddress: string;
  latitude: number | null;
  longitude: number | null;
  landmarks: string | null;
  livesOnProperty: boolean;
};
const db = () => env.h.running.composition.platform.db.get();

describe('property location privacy (DR-2)', () => {
  it('rounds coordinates to about 1 km for the public', () => {
    expect(approximateLocation(-25.876543, 29.234567)).toEqual({ lat: -25.88, lng: 29.23 });
    expect(approximateLocation(-25.8749, 29.2351)).toEqual({ lat: -25.87, lng: 29.24 });
  });
});

describe('properties (FR-L8, DR-2)', () => {
  it('stores the exact address, coordinates and landmarks only as ciphertext, and shows the owner their own', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const response = await env.h.post(
      '/api/me/properties',
      {
        areaId: env.areaId,
        exactAddress: '12 Main Street, Klarinet',
        latitude: -25.876543,
        longitude: 29.234567,
        landmarks: 'Behind the red spaza shop',
        livesOnProperty: true,
      },
      { cookie },
    );
    expect(response.status).toBe(201);
    const property = body<Property>(response);
    expect(property).toMatchObject({
      areaName: 'Klarinet',
      townName: 'Witbank',
      exactAddress: '12 Main Street, Klarinet',
      latitude: -25.876543,
      longitude: 29.234567,
      landmarks: 'Behind the red spaza shop',
      livesOnProperty: true,
    });

    const doc = await db()
      .collection('properties')
      .findOne({ _id: new ObjectId(property.id) });
    const raw = JSON.stringify(doc);
    for (const secret of ['Main Street', '25.876543', '29.234567', 'red spaza'])
      expect(raw).not.toContain(secret);
    // The only location kept in the clear is the approximate one.
    expect(doc?.['publicLocation']).toEqual({ lat: -25.88, lng: 29.23 });
  });

  it('uses the area centre as the public location when no coordinates are given', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createProperty(env.h, cookie, env.areaId);
    const doc = await db()
      .collection('properties')
      .findOne({ _id: new ObjectId(id) });
    expect(doc?.['publicLocation']).toEqual({ lat: -25.88, lng: 29.18 });
  });

  it('rejects an unknown area, a bad address and half a pair of coordinates', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const unknown = await env.h.post(
      '/api/me/properties',
      { areaId: 'a'.repeat(24), exactAddress: '12 Main Street' },
      { cookie },
    );
    expect(unknown.status).toBe(400);
    expect(
      body<{ error: { fields: Record<string, string[]> } }>(unknown).error.fields['areaId'],
    ).toBeDefined();
    expect(
      (
        await env.h.post(
          '/api/me/properties',
          { areaId: env.areaId, exactAddress: 'x' },
          { cookie },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await env.h.post(
          '/api/me/properties',
          { areaId: env.areaId, exactAddress: '12 Main Street', latitude: -25.8 },
          { cookie },
        )
      ).status,
    ).toBe(400);
  });

  it('lists only the landlord\u2019s own properties, and hides other people\u2019s', async () => {
    const a = await signedInLandlord(env.h);
    const b = await signedInLandlord(env.h);
    const idA = await createProperty(env.h, a.cookie, env.areaId);
    await createProperty(env.h, b.cookie, env.areaId);
    const list = body<{ items: Property[] }>(
      await env.h.get('/api/me/properties', { cookie: a.cookie }),
    ).items;
    expect(list.map((item) => item.id)).toEqual([idA]);
    expect((await env.h.get(`/api/me/properties/${idA}`, { cookie: b.cookie })).status).toBe(404);
    expect(
      (await env.h.patch(`/api/me/properties/${idA}`, { landmarks: 'x' }, { cookie: b.cookie }))
        .status,
    ).toBe(404);
  });

  it('changes details, and an unchanged update does nothing', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createProperty(env.h, cookie, env.areaId);
    const changed = await env.h.patch(
      `/api/me/properties/${id}`,
      { landmarks: 'Near the school', livesOnProperty: true },
      { cookie },
    );
    expect(body<{ property: Property }>(changed).property).toMatchObject({
      landmarks: 'Near the school',
      livesOnProperty: true,
    });
    const same = await env.h.patch(
      `/api/me/properties/${id}`,
      { landmarks: 'Near the school' },
      { cookie },
    );
    expect(same.status).toBe(200);
    const cleared = await env.h.patch(`/api/me/properties/${id}`, { landmarks: '' }, { cookie });
    expect(body<{ property: Property }>(cleared).property.landmarks).toBeNull();
  });
});

describe('property edits and live listings (D-09)', () => {
  const status = async (listingId: string): Promise<unknown> =>
    (
      await db()
        .collection('listings')
        .findOne({ _id: new ObjectId(listingId) })
    )?.['status'];

  const waiting = async (listingId: string): Promise<boolean> =>
    (
      await db()
        .collection('listings')
        .findOne({ _id: new ObjectId(listingId) })
    )?.['changesSubmittedAt'] !== undefined;

  it('queues live listings for review when the address, area or location changes, but not for landmarks', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const propertyId = await createProperty(env.h, cookie, env.areaId);
    const listingId = await createDraft(env.h, cookie, propertyId);
    await env.h.patch(`/api/me/listings/${listingId}`, completeFields(propertyId), { cookie });
    await approveDirectly(env.h, listingId);

    await env.h.patch(
      `/api/me/properties/${propertyId}`,
      { landmarks: 'Near the church' },
      { cookie },
    );
    expect(await status(listingId)).toBe('active');

    const changed = await env.h.patch(
      `/api/me/properties/${propertyId}`,
      { exactAddress: '14 Other Street, Klarinet' },
      { cookie },
    );
    expect(body<{ listingsReturnedToReview: number }>(changed).listingsReturnedToReview).toBe(1);
    expect(await status(listingId)).toBe('active');
    expect(await waiting(listingId)).toBe(true);

    await approveDirectly(env.h, listingId);
    await env.h.patch(
      `/api/me/properties/${propertyId}`,
      { latitude: -25.9, longitude: 29.2 },
      { cookie },
    );
    expect(await waiting(listingId)).toBe(true);
  });

  it('moves the property\u2019s listings to the new area and queues them for review', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const propertyId = await createProperty(env.h, cookie, env.areaId);
    const listingId = await createDraft(env.h, cookie, propertyId);
    await env.h.patch(`/api/me/listings/${listingId}`, completeFields(propertyId), { cookie });
    await approveDirectly(env.h, listingId);

    const moved = await env.h.patch(
      `/api/me/properties/${propertyId}`,
      { areaId: env.otherAreaId },
      { cookie },
    );
    expect(moved.status).toBe(200);
    const doc = await db()
      .collection('listings')
      .findOne({ _id: new ObjectId(listingId) });
    expect(doc).toMatchObject({ status: 'active', areaName: 'Reyno Ridge' });
    expect(await waiting(listingId)).toBe(true);
    expect(String(doc?.['areaId'])).toBe(env.otherAreaId);
  });

  it('leaves drafts alone', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const propertyId = await createProperty(env.h, cookie, env.areaId);
    const listingId = await createDraft(env.h, cookie, propertyId);
    await env.h.patch(
      `/api/me/properties/${propertyId}`,
      { exactAddress: '99 New Road, Klarinet' },
      { cookie },
    );
    expect(await status(listingId)).toBe('draft');
  });
});
