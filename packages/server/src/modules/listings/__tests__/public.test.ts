import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import type { ListingSearchPageDto, PublicListingDto } from '../../../shared/index.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import {
  body,
  listingDoc,
  publishRoom,
  setStatusDirectly,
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

const search = async (query = ''): Promise<ListingSearchPageDto> => {
  const response = await env.h.get(`/api/listings${query}`);
  expect(response.status).toBe(200);
  return body<ListingSearchPageDto>(response);
};
const slugs = async (query = '') => (await search(query)).items.map((item) => item.slug);

describe('only public rooms are listed (D-01, FR-T1)', () => {
  it('needs no sign-in, and lists a live room of a checked landlord', async () => {
    const room = await publishRoom(env);
    expect(await slugs()).toContain(room.slug);
  });

  it('keeps the page of a rented room, marked as taken, and leaves it out of search', async () => {
    const room = await publishRoom(env);
    await setStatusDirectly(env.h, room.listingId, 'rented');
    expect(await slugs()).not.toContain(room.slug);
    const response = await env.h.get(`/api/listings/${room.slug}`);
    expect(response.status).toBe(200);
    expect(body<PublicListingDto>(response).taken).toBe(true);
  });

  it.each(['draft', 'pending_review', 'paused', 'expired', 'suspended', 'flagged'])(
    'hides a %s room',
    async (status) => {
      const room = await publishRoom(env);
      await setStatusDirectly(env.h, room.listingId, status);
      expect(await slugs()).not.toContain(room.slug);
      expect((await env.h.get(`/api/listings/${room.slug}`)).status).toBe(404);
    },
  );

  it('hides a room whose expiry date has passed, even if the expiry job has not run', async () => {
    const room = await publishRoom(env);
    await setStatusDirectly(env.h, room.listingId, 'active', {
      expiresAt: new Date(env.h.clock.now().getTime() - 1000),
    });
    expect(await slugs()).not.toContain(room.slug);
  });

  it('hides the rooms of a landlord who is below Documents checked, and shows them again', async () => {
    const admin = await signedInAdmin(env.h);
    const room = await publishRoom(env);
    const landlords = env.h.running.composition.apis?.landlords;
    await landlords?.setTier({
      userId: room.landlord.userId,
      tier: 'registered',
      adminId: admin.userId,
    });
    expect(await slugs()).not.toContain(room.slug);
    await landlords?.setTier({
      userId: room.landlord.userId,
      tier: 'documents_checked',
      adminId: admin.userId,
    });
    expect(await slugs()).toContain(room.slug);
  });

  it('hides a deleted room', async () => {
    const room = await publishRoom(env);
    await env.h.delete(`/api/me/listings/${room.listingId}`, { cookie: room.landlord.cookie });
    expect(await slugs()).not.toContain(room.slug);
  });
});

describe('filters (FR-T2, FR-T7, D-17)', () => {
  let cheap: string;
  let dear: string;
  let ridge: string;
  let weekly: string;
  beforeAll(async () => {
    cheap = (
      await publishRoom(env, { fields: { rentCents: 70_011, roomType: 'room_with_bathroom' } })
    ).slug;
    dear = (await publishRoom(env, { fields: { rentCents: 250_011 } })).slug;
    ridge = (await publishRoom(env, { areaId: env.otherAreaId, fields: { rentCents: 80_011 } }))
      .slug;
    weekly = (
      await publishRoom(env, {
        fields: {
          rentCents: 90_011,
          terms: { weeklyPaymentAccepted: true, shortStayAccepted: true },
        },
      })
    ).slug;
  });

  it('by area', async () => {
    const found = await slugs(`?areaId=${env.otherAreaId}`);
    expect(found).toContain(ridge);
    expect(found).not.toContain(cheap);
  });

  it('by rent range, in cents', async () => {
    const found = await slugs('?minRentCents=60000&maxRentCents=100000');
    expect(found).toEqual(expect.arrayContaining([cheap, ridge, weekly]));
    expect(found).not.toContain(dear);
  });

  it('by room type', async () => {
    const found = await slugs('?roomType=room_with_bathroom');
    expect(found).toContain(cheap);
    expect(found).not.toContain(dear);
  });

  it('by terms: a room must have every term asked for', async () => {
    expect(await slugs('?terms=weeklyPaymentAccepted')).toContain(weekly);
    expect(await slugs('?terms=weeklyPaymentAccepted,shortStayAccepted')).toEqual([weekly]);
    expect(await slugs('?terms=weeklyPaymentAccepted,monthToMonth')).not.toContain(weekly);
  });

  it('visited only, using the room-level visit (D-16, D-17)', async () => {
    const before = await slugs('?visitedOnly=true');
    expect(before).not.toContain(weekly);
    const doc = await env.h.running.composition.platform.db
      .get()
      .collection('listings')
      .findOne({ slug: weekly });
    await setStatusDirectly(env.h, String(doc?._id), 'active', { visited: true });
    expect(await slugs('?visitedOnly=true')).toContain(weekly);
    const card = (await search('?visitedOnly=true')).items.find((item) => item.slug === weekly);
    expect(card?.tier).toBe('visited');
  });

  it('ignores a filter it does not know, and refuses a bad value', async () => {
    expect((await env.h.get('/api/listings?colour=red')).status).toBe(200);
    expect((await env.h.get('/api/listings?roomType=castle')).status).toBe(400);
    expect((await env.h.get('/api/listings?areaId=nope')).status).toBe(400);
    expect((await env.h.get('/api/listings?minRentCents=-5')).status).toBe(400);
  });
});

describe('paging (12 cards a page, newest first)', () => {
  it('pages with a cursor, with no repeats and no gaps', async () => {
    const paged = await startListingEnv();
    try {
      const made: string[] = [];
      for (let i = 0; i < 13; i += 1) {
        paged.h.clock.advance(1000);
        made.push((await publishRoom(paged, { fields: { rentCents: 100_000 + i } })).slug);
      }
      const first = body<ListingSearchPageDto>(await paged.h.get('/api/listings'));
      expect(first.items).toHaveLength(12);
      expect(first.nextCursor).not.toBeNull();
      const second = body<ListingSearchPageDto>(
        await paged.h.get(`/api/listings?cursor=${first.nextCursor}`),
      );
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      const all = [...first.items, ...second.items].map((item) => item.slug);
      expect(all).toEqual([...made].reverse());
      expect((await paged.h.get('/api/listings?cursor=@@@')).status).toBe(400);
    } finally {
      await paged.h.stop();
    }
  }, 120_000);
});

describe('what the public never sees (FR-S4, DR-2, D-24)', () => {
  it('has no number, address or landlord id on a card or the detail page', async () => {
    const room = await publishRoom(env);
    const card = JSON.stringify((await search()).items.find((item) => item.slug === room.slug));
    const detail = await env.h.get(`/api/listings/${room.slug}`);
    const text = card + JSON.stringify(detail.body);
    expect(text).not.toMatch(/\+27|082|0\d{9}/);
    expect(text).not.toContain('12 Main Street');
    expect(text).not.toContain(room.landlord.userId);
    expect(text).not.toMatch(/propertyId|landlordUserId|reviewNote|exactAddress|mobile/);
  });

  it('shows the landlord name only on the detail page, decrypted', async () => {
    const room = await publishRoom(env);
    const detail = body<PublicListingDto>(await env.h.get(`/api/listings/${room.slug}`));
    expect(detail.landlordName).toContain('Test Landlord');
    expect(JSON.stringify((await search()).items)).not.toContain('Test Landlord');
    expect(detail.photos).toHaveLength(3);
    expect(detail.photos[0]?.displayUrl).toMatch(/^https:\/\/assets\.rayza\.example\/listings\//);
  });

  it('keeps the first results page small (NFR-P1)', async () => {
    const response = await env.h.get('/api/listings');
    expect(Buffer.byteLength(JSON.stringify(response.body))).toBeLessThan(10_000);
  });
});

describe('share image (FR-T6, SDD 8.2)', () => {
  it('is a 1200 by 630 JPEG under 300 KB, made when the room is approved', async () => {
    const room = await publishRoom(env);
    const detail = body<PublicListingDto>(await env.h.get(`/api/listings/${room.slug}`));
    expect(detail.shareImageUrl).toMatch(/^https:\/\/assets\.rayza\.example\/listings\/.+\.jpg$/);
    const key = detail.shareImageUrl?.replace('https://assets.rayza.example/', '') ?? '';
    const stored = env.storage.publicObjects.get(key);
    expect(stored?.contentType).toBe('image/jpeg');
    const meta = await sharp(stored?.body).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1200, 630, 'jpeg']);
    expect(stored?.body.length).toBeLessThan(300 * 1024);
    expect((await listingDoc(env.h, room.listingId))?.['shareImageKey']).toBe(key);
  });

  it('is replaced, and the old one deleted, when the room is approved again', async () => {
    const admin = await signedInAdmin(env.h);
    const room = await publishRoom(env);
    const first = ((await listingDoc(env.h, room.listingId))?.['shareImageKey'] as string) ?? '';
    // An edit sends the room back to review (D-09); approving it again makes a new image.
    await env.h.patch(
      `/api/me/listings/${room.listingId}`,
      { rentCents: 91_000 },
      { cookie: room.landlord.cookie },
    );
    env.h.clock.advance(1000);
    const doc = await listingDoc(env.h, room.listingId);
    const approve = await env.h.post(
      `/api/admin/listings/${room.listingId}/decision`,
      { decision: 'approve', seenUpdatedAt: (doc?.['updatedAt'] as Date).toISOString() },
      { cookie: admin.cookie },
    );
    expect(approve.status).toBe(204);
    const second = ((await listingDoc(env.h, room.listingId))?.['shareImageKey'] as string) ?? '';
    expect(second).not.toBe(first);
    expect(env.storage.publicObjects.has(first)).toBe(false);
    expect(env.storage.publicObjects.has(second)).toBe(true);
  });

  it('does not stop an approval if the image cannot be made', async () => {
    const room = await publishRoom(env);
    const admin = await signedInAdmin(env.h);
    await env.h.patch(
      `/api/me/listings/${room.listingId}`,
      { rentCents: 92_000 },
      { cookie: room.landlord.cookie },
    );
    env.h.clock.advance(1000);
    const doc = await listingDoc(env.h, room.listingId);
    env.storage.failPutsAfter(0);
    const approve = await env.h.post(
      `/api/admin/listings/${room.listingId}/decision`,
      { decision: 'approve', seenUpdatedAt: (doc?.['updatedAt'] as Date).toISOString() },
      { cookie: admin.cookie },
    );
    env.storage.failPutsAfter(Number.POSITIVE_INFINITY);
    expect(approve.status).toBe(204);
    expect((await listingDoc(env.h, room.listingId))?.['status']).toBe('active');
  });
});
