import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import type { ListingDto, ListingStatus } from '../../../shared/index.js';
import {
  body,
  createDraft,
  createProperty,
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

const act = (cookie: string, id: string, action: string) =>
  env.h.post(`/api/me/listings/${id}/${action}`, {}, { cookie });

const ALLOWED: Array<[action: string, from: ListingStatus, to: ListingStatus]> = [
  ['submit', 'draft', 'pending_review'],
  ['submit', 'rejected', 'pending_review'],
  ['pause', 'active', 'paused'],
  ['resume', 'paused', 'active'],
  ['rented', 'active', 'rented'],
  ['rented', 'flagged', 'rented'],
  ['renew', 'paused', 'active'],
  ['renew', 'expired', 'active'],
  ['relist', 'rented', 'active'],
];

const REFUSED: Array<[action: string, from: ListingStatus]> = [
  ['submit', 'active'],
  ['pause', 'draft'],
  ['resume', 'expired'],
  ['rented', 'paused'],
  ['renew', 'rented'],
  ['relist', 'active'],
  ['relist', 'suspended'],
  ['renew', 'suspended'],
];

describe('every landlord status transition over HTTP (SDD 6.2, FR-L2)', () => {
  let cookie: string;
  let listingId: string;
  beforeAll(async () => {
    ({ cookie } = await signedInLandlord(env.h));
    ({ listingId } = await readyListing(env, cookie));
  });

  it.each(ALLOWED)('%s moves %s to %s', async (action, from, to) => {
    await setStatusDirectly(env.h, listingId, from);
    const response = await act(cookie, listingId, action);
    expect(response.status).toBe(200);
    expect(body<ListingDto>(response).status).toBe(to);
  });

  it.each(REFUSED)('refuses %s on a %s listing', async (action, from) => {
    await setStatusDirectly(env.h, listingId, from);
    expect((await act(cookie, listingId, action)).status).toBe(409);
    expect((await listingDoc(env.h, listingId))?.['status']).toBe(from);
  });

  it('shows Visited only for a checked landlord with a recorded visit (D-16)', async () => {
    const read = async () =>
      body<ListingDto>(await env.h.get(`/api/me/listings/${listingId}`, { cookie })).tier;
    await setStatusDirectly(env.h, listingId, 'draft', { visited: true });
    expect(await read()).toBe('registered');
    await setStatusDirectly(env.h, listingId, 'draft', { tier: 'documents_checked' });
    expect(await read()).toBe('visited');
  });
});

describe('upload abuse over HTTP (NFR-S5)', () => {
  it('refuses a decompression bomb and stores nothing', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const id = await createDraft(env.h, cookie, await createProperty(env.h, cookie, env.areaId));
    const bomb = await sharp({
      create: { width: 5000, height: 5000, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    const response = await env.h.upload(`/api/me/listings/${id}/photos`, bomb, {
      cookie,
      filename: 'room.png',
      contentType: 'image/png',
    });
    expect(response.status).toBe(400);
    expect((await listingDoc(env.h, id))?.['photos']).toEqual([]);
  }, 30_000);
});
