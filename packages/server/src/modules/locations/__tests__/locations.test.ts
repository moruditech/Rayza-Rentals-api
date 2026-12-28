import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newLandlord,
  registerVerified,
  signIn,
  startHarness,
  STRONG_PASSWORD,
  type Harness,
} from '../../../test-support/app-harness.js';
import { slugFromName, requiredParentType } from '../domain/location-rules.js';

let h: Harness;
let adminCookie: string;
beforeAll(async () => {
  h = await startHarness();
  const identity = h.running.composition.apis?.identity;
  await identity?.createAdmin({
    fullName: 'Locations Admin',
    email: 'locations.admin@example.com',
    password: STRONG_PASSWORD,
  });
  const first = await h.post('/api/admin/auth/login', {
    email: 'locations.admin@example.com',
    password: STRONG_PASSWORD,
  });
  adminCookie = String(first.headers['set-cookie']).split(';')[0] ?? '';
});
afterAll(async () => {
  await h.stop();
});

type Item = {
  id: string;
  type: string;
  name: string;
  slug: string;
  parentId: string | null;
  active: boolean;
};
const items = (response: { body: unknown }) => (response.body as { items: Item[] }).items;
const admin = (path: string, body?: unknown, method: 'post' | 'patch' = 'post') =>
  method === 'post'
    ? h.post(path, body, { cookie: adminCookie })
    : h.patch(path, body, { cookie: adminCookie });

describe('location rules', () => {
  it('makes slugs from names, and knows the hierarchy', () => {
    expect(slugFromName('  Reyno Ridge ')).toBe('reyno-ridge');
    expect(slugFromName('KwaGuqa Ext. 4')).toBe('kwaguqa-ext-4');
    expect(requiredParentType('province')).toBeNull();
    expect(requiredParentType('town')).toBe('province');
    expect(requiredParentType('area')).toBe('town');
  });
});

describe('admin management (FR-A5)', () => {
  let provinceId = '';
  let townId = '';

  it('builds province, town and area, and audits each change', async () => {
    const province = await admin('/api/admin/locations', { type: 'province', name: 'Mpumalanga' });
    expect(province.status).toBe(201);
    provinceId = (province.body as Item).id;
    const town = await admin('/api/admin/locations', {
      type: 'town',
      name: 'Witbank (eMalahleni)',
      parentId: provinceId,
    });
    townId = (town.body as Item).id;
    expect(town.status).toBe(201);
    expect((town.body as Item).active).toBe(false);
    expect((town.body as Item).slug).toBe('witbank-emalahleni');
    const area = await admin('/api/admin/locations', {
      type: 'area',
      name: 'Klarinet',
      parentId: townId,
      latitude: -25.88,
      longitude: 29.18,
    });
    expect(area.status).toBe(201);

    const audit = await h.get('/api/admin/audit-logs?action=location.created', {
      cookie: adminCookie,
    });
    expect((audit.body as { items: unknown[] }).items).toHaveLength(3);
  });

  it('rejects a wrong parent type and a missing parent', async () => {
    const wrongParent = await admin('/api/admin/locations', {
      type: 'area',
      name: 'Nowhere',
      parentId: provinceId,
    });
    expect(wrongParent.status).toBe(400);
    const noParent = await admin('/api/admin/locations', { type: 'area', name: 'Nowhere' });
    expect(noParent.status).toBe(400);
    const provinceWithParent = await admin('/api/admin/locations', {
      type: 'province',
      name: 'Gauteng',
      parentId: townId,
    });
    expect(provinceWithParent.status).toBe(400);
  });

  it('refuses a duplicate name under the same parent, but allows it under another', async () => {
    expect(
      (await admin('/api/admin/locations', { type: 'area', name: 'KLARINET', parentId: townId }))
        .status,
    ).toBe(409);
    const other = await admin('/api/admin/locations', {
      type: 'town',
      name: 'Middelburg',
      parentId: provinceId,
    });
    expect(
      (
        await admin('/api/admin/locations', {
          type: 'area',
          name: 'Klarinet',
          parentId: (other.body as Item).id,
        })
      ).status,
    ).toBe(201);
  });

  it('renames and switches a place off, and 404s for an unknown one', async () => {
    const list = items(await h.get('/api/admin/locations', { cookie: adminCookie }));
    const klarinet = list.find((item) => item.name === 'Klarinet' && item.parentId === townId);
    const renamed = await admin(
      `/api/admin/locations/${klarinet?.id}`,
      { name: 'Klarinet Ext' },
      'patch',
    );
    expect((renamed.body as Item).slug).toBe('klarinet-ext');
    const off = await admin(`/api/admin/locations/${klarinet?.id}`, { active: false }, 'patch');
    expect((off.body as Item).active).toBe(false);
    expect(
      (await admin(`/api/admin/locations/${'a'.repeat(24)}`, { active: false }, 'patch')).status,
    ).toBe(404);
    expect((await admin(`/api/admin/locations/${klarinet?.id}`, {}, 'patch')).status).toBe(400);
  });

  it('is for administrators only', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const { cookie } = await signIn(h, landlord);
    expect(
      (await h.post('/api/admin/locations', { type: 'province', name: 'X Province' })).status,
    ).toBe(401);
    expect(
      (await h.post('/api/admin/locations', { type: 'province', name: 'X Province' }, { cookie }))
        .status,
    ).toBe(403);
  });
});

describe('public list (FR-T2)', () => {
  it('hides a new town and its areas until it is switched on', async () => {
    const list = items(await h.get('/api/admin/locations', { cookie: adminCookie }));
    const town = list.find((item) => item.name === 'Middelburg');
    const names = async () => items(await h.get('/api/locations')).map((item) => item.parentId);
    expect(await names()).not.toContain(town?.id);
    await admin(`/api/admin/locations/${town?.id}`, { active: true }, 'patch');
    expect(await names()).toContain(town?.id);
  });

  it('shows active places only, without a session, and allows short caching', async () => {
    const list = items(await h.get('/api/admin/locations', { cookie: adminCookie }));
    const witbank = list.find((item) => item.name === 'Witbank (eMalahleni)');
    await admin(`/api/admin/locations/${witbank?.id}`, { active: true }, 'patch');
    const response = await h.get('/api/locations');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=300');
    const names = items(response).map((item) => item.name);
    expect(names).toContain('Mpumalanga');
    expect(names).toContain('Witbank (eMalahleni)');
    expect(names).not.toContain('Klarinet Ext'); // switched off above
  });
});
