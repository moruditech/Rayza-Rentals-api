import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ListingStatsDto } from '../../../shared/index.js';
import {
  body,
  publishRoom,
  signedInLandlord,
  startListingEnv,
  type ListingEnv,
  type PublishedRoom,
} from '../../listings/__tests__/listing-support.js';
import { createEventBuffer } from '../application/event-buffer.js';

let env: ListingEnv;
let room: PublishedRoom;
beforeAll(async () => {
  env = await startListingEnv();
  room = await publishRoom(env, {
    fields: { terms: { monthToMonth: true } },
  });
});
afterAll(async () => {
  await env.h.stop();
});

const db = () => env.h.running.composition.platform.db.get();
const flush = async () =>
  env.h.running.composition.modules.find((module) => module.name === 'analytics')?.onShutdown?.();
const clear = async () => {
  await flush();
  await db().collection('events').deleteMany({});
};
const events = () => db().collection('events').find().toArray();
const contact = (channel: string, ip: string, slug = room.slug) =>
  env.h.post(`/api/listings/${slug}/contact`, { channel }, { ip });
const view = (ip: string, slug = room.slug, payload: unknown = {}) =>
  env.h.post(`/api/listings/${slug}/view`, payload, { ip });

describe('contact actions (FR-T4, FR-S4)', () => {
  it('gives a WhatsApp link with a message that names the room, area, rent and link', async () => {
    const response = await contact('whatsapp', '41.0.0.1');
    expect(response.status).toBe(200);
    const url = new URL((response.body as { url: string }).url);
    expect(url.origin + url.pathname).toMatch(/^https:\/\/wa\.me\/27\d{9}$/);
    const text = url.searchParams.get('text') ?? '';
    expect(text).toContain('single room in Klarinet');
    expect(text).toContain('R900 a month');
    expect(text).toContain(`http://localhost:3000/rooms/${room.slug}`);
  });

  it('gives a tel: link for a call, with the mobile number', async () => {
    const response = await contact('call', '41.0.0.2');
    expect((response.body as { url: string }).url).toMatch(/^tel:\+27\d{9}$/);
  });

  it('uses the alternative WhatsApp number for WhatsApp and the mobile number for a call (SDD 4.2)', async () => {
    const landlord = await signedInLandlord(env.h);
    const saved = await env.h.patch(
      '/api/me',
      { whatsappNumber: '0837001234' },
      { cookie: landlord.cookie },
    );
    expect(saved.status).toBe(200);
    const other = await publishRoom(env, { landlord });
    const wa = (await contact('whatsapp', '41.0.0.3', other.slug)).body as { url: string };
    const call = (await contact('call', '41.0.0.4', other.slug)).body as { url: string };
    expect(wa.url).toContain('wa.me/27837001234');
    expect(call.url).not.toContain('837001234');
  });

  it('is limited per visitor, and only that visitor is limited (FR-S4)', async () => {
    for (let i = 0; i < 30; i += 1) expect((await contact('call', '41.0.1.1')).status).toBe(200);
    expect((await contact('call', '41.0.1.1')).status).toBe(429);
    expect((await contact('call', '41.0.1.2')).status).toBe(200);
  });

  it('refuses a room that is not public, an unknown room and a bad channel', async () => {
    expect((await contact('call', '41.0.2.1', 'no-such-room')).status).toBe(404);
    expect((await contact('sms', '41.0.2.2')).status).toBe(400);
    await env.h.post(
      `/api/me/listings/${room.listingId}/pause`,
      {},
      { cookie: room.landlord.cookie },
    );
    expect((await contact('call', '41.0.2.3')).status).toBe(404);
    await env.h.post(
      `/api/me/listings/${room.listingId}/resume`,
      {},
      { cookie: room.landlord.cookie },
    );
  });

  it('keeps numbers and addresses out of the logs', async () => {
    const response = await contact('whatsapp', '41.0.3.1');
    const number = new URL((response.body as { url: string }).url).pathname.slice(1);
    expect(env.h.logs.text()).not.toContain(number);
    expect(env.h.logs.text()).not.toContain('41.0.3.1');
  });
});

describe('events (DR-5, Implementation Plan 8.7)', () => {
  it('records a view and a contact with a pseudonym, never an IP address', async () => {
    await clear();
    await view('52.1.1.1', room.slug, { source: 'search' });
    await contact('call', '52.1.1.1');
    await flush();
    const stored = await events();
    expect(stored.map((event): unknown => event['type']).sort()).toEqual(['contact_call', 'view']);
    expect(JSON.stringify(stored)).not.toContain('52.1.1.1');
    const hashes = new Set(stored.map((event): unknown => event['visitor']));
    expect(hashes.size).toBe(1);
    expect(String([...hashes][0])).toMatch(/^[0-9a-f]{32}$/);
    expect(stored.find((event) => event['type'] === 'view')?.['source']).toBe('search');
  });

  it('gives the same visitor a different pseudonym on another day', async () => {
    await clear();
    await view('52.2.2.2');
    await flush();
    env.h.clock.advance(86_400_000);
    await view('52.2.2.2');
    await flush();
    const hashes = (await events()).map((event): unknown => event['visitor']);
    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
  });

  it('expires after 90 days through a TTL index (DR-5)', async () => {
    await view('52.3.3.3');
    await flush();
    const [event] = await db().collection('events').find({}).limit(1).toArray();
    const days =
      ((event?.['expiresAt'] as Date).getTime() - (event?.['at'] as Date).getTime()) / 86_400_000;
    expect(days).toBe(90);
    const indexes = await db().collection('events').indexes();
    expect(indexes.find((index) => index.name === 'ttl')?.expireAfterSeconds).toBe(0);
  });

  it('counts a visitor at most 3 times a hour on one room, silently', async () => {
    await clear();
    for (let i = 0; i < 6; i += 1) expect((await view('52.4.4.4')).status).toBe(204);
    await flush();
    expect(await db().collection('events').countDocuments({ type: 'view' })).toBe(3);
  });

  it('answers the same for an unknown room and records nothing', async () => {
    await clear();
    expect((await view('52.5.5.5', 'no-such-room')).status).toBe(204);
    await flush();
    expect(await db().collection('events').countDocuments()).toBe(0);
  });
});

describe('landlord stats (FR-L9, SM-4)', () => {
  it('shows a landlord the views and contacts of their own rooms only', async () => {
    const mine = await signedInLandlord(env.h);
    const own = await publishRoom(env, { landlord: mine });
    const rival = await publishRoom(env);
    for (const ip of ['61.0.0.1', '61.0.0.2']) await view(ip, own.slug);
    await view('61.0.0.3', rival.slug);
    await contact('whatsapp', '61.0.0.1', own.slug);
    await contact('call', '61.0.0.2', own.slug);
    await contact('call', '61.0.0.3', own.slug);

    const stats = body<ListingStatsDto>(await env.h.get('/api/me/stats', { cookie: mine.cookie }));
    expect(stats.days).toBe(30);
    expect(stats.items).toEqual([
      {
        listingId: own.listingId,
        views: 2,
        whatsapp: 1,
        calls: 2,
        totalViews: 2,
        totalContacts: 3,
      },
    ]);
  });

  it('counts only the days asked for', async () => {
    const mine = await signedInLandlord(env.h);
    const own = await publishRoom(env, { landlord: mine });
    await view('62.0.0.1', own.slug);
    await flush();
    // Make the view 10 days old.
    await db()
      .collection('events')
      .updateMany(
        { listingId: own.listingId },
        { $set: { at: new Date(env.h.clock.now().getTime() - 10 * 86_400_000) } },
      );
    const recent = body<ListingStatsDto>(
      await env.h.get('/api/me/stats?days=5', { cookie: mine.cookie }),
    );
    expect(recent.items[0]?.views).toBe(0);
    const wider = body<ListingStatsDto>(
      await env.h.get('/api/me/stats?days=30', { cookie: mine.cookie }),
    );
    expect(wider.items[0]?.views).toBe(1);
  });

  it('needs a landlord, and refuses a silly range', async () => {
    expect((await env.h.get('/api/me/stats')).status).toBe(401);
    const { cookie } = await signedInLandlord(env.h);
    expect((await env.h.get('/api/me/stats?days=0', { cookie })).status).toBe(400);
    expect((await env.h.get('/api/me/stats?days=500', { cookie })).status).toBe(400);
  });
});

describe('event buffer (Detailed Design 4.6)', () => {
  const quiet = { info: () => undefined, warn: () => undefined } as never;

  it('writes everything in one batch', async () => {
    const batches: number[][] = [];
    const buffer = createEventBuffer<number>({
      write: (batch) => {
        batches.push(batch);
        return Promise.resolve();
      },
      logger: quiet,
    });
    [1, 2, 3].forEach((event) => {
      buffer.add(event);
    });
    await buffer.flush();
    expect(batches).toEqual([[1, 2, 3]]);
    expect(buffer.size()).toBe(0);
  });

  it('keeps events when the database fails, and writes them on the next try', async () => {
    let failing = true;
    const written: number[] = [];
    const buffer = createEventBuffer<number>({
      write: (batch) => {
        if (failing) return Promise.reject(new Error('down'));
        written.push(...batch);
        return Promise.resolve();
      },
      logger: quiet,
      intervalMs: 1_000_000,
    });
    buffer.add(1);
    buffer.add(2);
    await buffer.flush();
    expect(buffer.size()).toBe(2);
    buffer.add(3);
    failing = false;
    await buffer.flush();
    expect(written).toEqual([1, 2, 3]);
  });

  it('drops the oldest events beyond 5,000', async () => {
    const buffer = createEventBuffer<number>({
      write: () => Promise.reject(new Error('down')),
      logger: quiet,
      intervalMs: 1_000_000,
      max: 5000,
    });
    for (let i = 0; i < 5100; i += 1) buffer.add(i);
    expect(buffer.size()).toBe(5000);
    await buffer.flush();
    expect(buffer.size()).toBe(5000);
  });
});
