import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lastEmailTo, tokenFromEmail } from '../../../test-support/app-harness.js';
import {
  listingDoc,
  publishRoom,
  setStatusDirectly,
  startListingEnv,
  type ListingEnv,
} from '../../listings/__tests__/listing-support.js';

let env: ListingEnv;
beforeAll(async () => {
  env = await startListingEnv();
});
afterAll(async () => {
  await env.h.stop();
});

const db = () => env.h.running.composition.platform.db.get();
const queued = (template: string) => db().collection('outbox').countDocuments({ template });

async function confirmToken(email: string): Promise<string> {
  await env.h.deliverEmails();
  return tokenFromEmail(lastEmailTo(env.h.emails, email), '/confirm');
}

describe('a waiting list address', () => {
  it('counts only after it is confirmed, and is asked once', async () => {
    const room = await publishRoom(env);
    await setStatusDirectly(env.h, room.listingId, 'rented');
    const slug = String((await listingDoc(env.h, room.listingId))?.['slug']);
    const join = () =>
      env.h.post(`/api/public/listings/${slug}/waiting-list`, { email: 'wait@example.com' });
    expect((await join()).status).toBe(204);
    expect((await join()).status).toBe(204);
    expect(await queued('waiting_confirm')).toBe(1);

    const counts = async () =>
      (
        (await env.h.get('/api/me/waiting-list', { cookie: room.landlord.cookie })).body as {
          items: unknown[];
        }
      ).items;
    expect(await counts()).toEqual([]);

    const token = await confirmToken('wait@example.com');
    expect((await env.h.post('/api/public/waiting-list/confirm', { token })).status).toBe(204);
    expect((await env.h.post('/api/public/waiting-list/confirm', { token })).status).toBe(404);
    expect(await counts()).toHaveLength(1);
  });
});

describe('an area alert', () => {
  it('emails a confirmed address about a new room within its rent, once', async () => {
    const watch = (email: string, maxRentCents?: number) =>
      env.h.post('/api/public/area-alerts', {
        email,
        areaId: env.areaId,
        ...(maxRentCents === undefined ? {} : { maxRentCents }),
      });
    expect((await watch('any@example.com')).status).toBe(204);
    expect((await watch('cheap@example.com', 100)).status).toBe(204);
    expect((await watch('silent@example.com')).status).toBe(204);
    for (const email of ['any@example.com', 'cheap@example.com']) {
      const token = await confirmToken(email);
      expect((await env.h.post('/api/public/waiting-list/confirm', { token })).status).toBe(204);
    }

    await publishRoom(env);
    expect(await queued('area_room')).toBe(1);

    await env.h.deliverEmails();
    const stop = tokenFromEmail(lastEmailTo(env.h.emails, 'any@example.com'), '/unsubscribe');
    await env.h.post('/api/public/waiting-list/unsubscribe', { token: stop });
    expect(await db().collection('areaAlerts').countDocuments()).toBe(2);
  });
});

describe('search filters', () => {
  it('filters by what is included, sharing and move-in date', async () => {
    const total = async (query: string) =>
      ((await env.h.get(`/api/public/listings?${query}`)).body as { total: number }).total;
    const room = await publishRoom(env);
    const all = await total('');
    await db()
      .collection('listings')
      .updateOne(
        { slug: String((await listingDoc(env.h, room.listingId))?.['slug']) },
        {
          $set: {
            inclusions: ['water', 'electricity'],
            sharing: 'shared_with_1',
            availableFrom: '2099-06-01',
          },
        },
      );
    expect(await total('utilitiesOnly=true')).toBeGreaterThanOrEqual(1);
    expect(await total('sharing=shared')).toBeGreaterThanOrEqual(1);
    expect(await total('availableBy=2099-01-01')).toBe(all - 1);
  });
});
