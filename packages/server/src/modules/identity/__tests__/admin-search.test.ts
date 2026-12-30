import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminLandlordDto, SystemStatusDto } from '../../../shared/index.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import {
  newLandlord,
  registerVerified,
  startHarness,
  type Harness,
  type TestLandlord,
} from '../../../test-support/app-harness.js';

let h: Harness;
let admin: { cookie: string; userId: string };
let thabo: TestLandlord;
let theresa: TestLandlord;
beforeAll(async () => {
  h = await startHarness();
  admin = await signedInAdmin(h);
  thabo = await registerVerified(h, newLandlord({ fullName: 'Thabo Mokoena' }));
  theresa = await registerVerified(h, newLandlord({ fullName: 'Theresa Dlamini' }));
});
afterAll(async () => {
  await h.stop();
});

const db = () => h.running.composition.platform.db.get();
const search = (q: string, cookie = admin.cookie) =>
  h.get(`/api/admin/landlords/search?q=${encodeURIComponent(q)}`, { cookie });
const items = (response: { body: unknown }) =>
  (response.body as { items: AdminLandlordDto[] }).items;

describe('admin landlord search (FR-A9, D-26)', () => {
  it('finds a landlord by part of a name, and only the matching one', async () => {
    const found = items(await search('thab'));
    expect(found.map((item) => item.fullName)).toEqual(['Thabo Mokoena']);
    expect(found[0]?.email).toBe(thabo.email);
    expect(found[0]?.tier).toBe('registered');
    expect(items(await search('mokoe dla'))).toEqual([]);
    expect(items(await search('the')).map((item) => item.fullName)).toEqual(['Theresa Dlamini']);
  });

  it('finds by exact email and by mobile in any usual format', async () => {
    expect(items(await search(theresa.email.toUpperCase())).map((item) => item.fullName)).toEqual([
      'Theresa Dlamini',
    ]);
    expect(items(await search(thabo.mobile)).map((item) => item.fullName)).toEqual([
      'Thabo Mokoena',
    ]);
    expect(items(await search('nobody@example.com'))).toEqual([]);
  });

  it('checks the real name, not only the stored tokens', async () => {
    // Two names can share a stored token. The filter step checks the real text.
    const response = await search('thabox');
    expect(items(response)).toEqual([]);
  });

  it('refuses a query under 3 characters', async () => {
    expect((await search('ab')).status).toBe(400);
  });

  it('needs an administrator', async () => {
    expect((await h.get('/api/admin/landlords/search?q=thabo')).status).toBe(401);
  });

  it('is limited to 30 a minute per administrator', async () => {
    const limited = await signedInAdmin(h);
    for (let i = 0; i < 30; i += 1)
      expect((await search('thabo', limited.cookie)).status).toBe(200);
    expect((await search('thabo', limited.cookie)).status).toBe(429);
  });

  it('audits each search without the search text', async () => {
    const before = await db().collection('auditLogs').countDocuments({
      action: 'admin.landlords.searched',
    });
    await search('Mokoena');
    const logs = await db()
      .collection('auditLogs')
      .find({ action: 'admin.landlords.searched' })
      .toArray();
    expect(logs.length).toBe(before + 1);
    expect(JSON.stringify(logs)).not.toMatch(/mokoena|thabo/i);
    expect(logs.at(-1)?.['meta']).toEqual({ type: 'name', results: 1 });
  });

  it('opens one landlord, and audits the view', async () => {
    const [found] = items(await search('thabo'));
    const detail = await h.get(`/api/admin/landlords/${found?.userId}`, { cookie: admin.cookie });
    expect(detail.status).toBe(200);
    expect((detail.body as AdminLandlordDto).email).toBe(thabo.email);
    expect(
      await db().collection('auditLogs').countDocuments({ action: 'admin.landlords.viewed' }),
    ).toBeGreaterThan(0);
    expect(
      (await h.get(`/api/admin/landlords/${admin.userId}`, { cookie: admin.cookie })).status,
    ).toBe(404);
  });
});

describe('admin name search without its key (D-23)', () => {
  it('returns 503 for names only, while email search works', async () => {
    const without = await startHarness({ env: { CRYPTO_NAME_INDEX_KEY: undefined } });
    try {
      const other = await signedInAdmin(without);
      const landlord = await registerVerified(without, newLandlord({ fullName: 'Sipho Nkosi' }));
      const byName = await without.get('/api/admin/landlords/search?q=sipho', {
        cookie: other.cookie,
      });
      expect(byName.status).toBe(503);
      const byEmail = await without.get(
        `/api/admin/landlords/search?q=${encodeURIComponent(landlord.email)}`,
        { cookie: other.cookie },
      );
      expect(byEmail.status).toBe(200);
      expect(items(byEmail)).toHaveLength(1);
    } finally {
      await without.stop();
    }
  });
});

describe('system status (Implementation Plan 5.5)', () => {
  it('reports each integration with no secrets', async () => {
    const response = await h.get('/api/admin/system/status', { cookie: admin.cookie });
    expect(response.status).toBe(200);
    const status = response.body as SystemStatusDto;
    expect(status).toMatchObject({
      database: 'ready',
      email: 'ready',
      storage: 'not_configured',
      storageProvider: null,
      encryption: 'ready',
      emailLookup: 'ready',
      nameSearch: 'ready',
      publicSiteUrl: 'ready',
      landlordAppUrl: 'ready',
      adminAppUrl: 'ready',
    });
    expect(typeof status.heldEmails).toBe('number');
    expect(JSON.stringify(response.body)).not.toMatch(/key|secret|mongodb/i);
  });

  it('needs an administrator', async () => {
    expect((await h.get('/api/admin/system/status')).status).toBe(401);
  });
});
