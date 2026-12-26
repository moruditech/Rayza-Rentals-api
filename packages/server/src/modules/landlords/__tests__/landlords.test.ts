import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  newLandlord,
  registerVerified,
  signIn,
  startHarness,
  STRONG_PASSWORD,
  type Harness,
} from '../../../test-support/app-harness.js';
import { isPublicTier, tierRank } from '../domain/tiers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const landlordsApi = () => {
  const api = h.running.composition.apis?.landlords;
  if (api === undefined) throw new Error('landlords API missing');
  return api;
};
const db = () => h.running.composition.platform.db.get();
const userIdOf = async (cookie: string) =>
  ((await h.get('/api/me', { cookie })).body as { id: string }).id;

describe('tiers (D-01, SDD 5.1)', () => {
  it('orders registered, documents checked, visited, and publishes the top two only', () => {
    expect(tierRank('registered')).toBeLessThan(tierRank('documents_checked'));
    expect(tierRank('documents_checked')).toBeLessThan(tierRank('visited'));
    expect(isPublicTier('registered')).toBe(false);
    expect(isPublicTier('documents_checked')).toBe(true);
    expect(isPublicTier('visited')).toBe(true);
  });
});

describe('profile created at registration', () => {
  it('has a registered tier, and holds the name and numbers only as ciphertext', async () => {
    const landlord = await registerVerified(
      h,
      newLandlord({ fullName: 'Profile Person', mobile: '082 800 1001' }),
    );
    const { cookie } = await signIn(h, landlord);
    const userId = await userIdOf(cookie);

    const profile = await landlordsApi().getProfile(userId);
    expect(profile).toMatchObject({
      userId,
      displayName: 'Profile Person',
      tier: 'registered',
      status: 'active',
    });
    expect(await landlordsApi().getContact(userId)).toEqual({
      mobile: '+27828001001',
      whatsappNumber: null,
    });

    const doc = await db().collection('landlordProfiles').findOne({ userId });
    const raw = JSON.stringify(doc);
    for (const value of ['Profile', 'Person', '+27828001001']) expect(raw).not.toContain(value);
    expect((doc?.['nameIdx'] as unknown[]).length).toBeGreaterThan(3);
  });

  it('is created once, even if asked again', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const userId = await userIdOf((await signIn(h, landlord)).cookie);
    const again = await landlordsApi().ensureProfile({ userId, displayName: 'Someone Else' });
    expect(again.displayName).toBe(landlord.fullName);
    expect(await db().collection('landlordProfiles').countDocuments({ userId })).toBe(1);
  });

  it('keeps the public-facing copy up to date when the landlord changes their details', async () => {
    const landlord = await registerVerified(h, newLandlord({ mobile: '082 800 2001' }));
    const { cookie } = await signIn(h, landlord);
    const userId = await userIdOf(cookie);
    const heard: string[] = [];
    h.running.composition.platform.events.subscribe('LandlordNameChanged', 'test.name', (event) => {
      heard.push(event.userId);
    });

    await h.patch(
      '/api/me',
      { fullName: 'Renamed Person', mobile: '083 800 2002', whatsappNumber: '072 800 2003' },
      { cookie },
    );
    expect((await landlordsApi().getProfile(userId))?.displayName).toBe('Renamed Person');
    expect(await landlordsApi().getContact(userId)).toEqual({
      mobile: '+27838002002',
      whatsappNumber: '+27728002003',
    });
    expect(heard).toEqual([userId]);

    await h.patch('/api/me', { whatsappNumber: null }, { cookie });
    expect((await landlordsApi().getContact(userId))?.whatsappNumber).toBeNull();
  });

  it('does not create a profile for an administrator', async () => {
    const created = await h.running.composition.apis?.identity.createAdmin({
      fullName: 'No Profile Admin',
      email: 'no.profile.admin@example.com',
      password: STRONG_PASSWORD,
    });
    expect(await landlordsApi().getProfile(created?.userId ?? '')).toBeNull();
    expect(await landlordsApi().getTier(created?.userId ?? '')).toBe('registered');
  });
});

describe('verification tier changes (FR-A2)', () => {
  it('sets the tier, audits it, announces it, and says when the landlord may publish', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const userId = await userIdOf((await signIn(h, landlord)).cookie);
    const heard: Array<{ tier: string; previousTier: string }> = [];
    h.running.composition.platform.events.subscribe('LandlordTierChanged', 'test.tier', (event) => {
      heard.push({ tier: event.tier, previousTier: event.previousTier });
    });

    expect(await landlordsApi().canPublish(userId)).toBe(false);
    await landlordsApi().setTier({ userId, tier: 'documents_checked', adminId: 'admin-1' });
    expect(await landlordsApi().canPublish(userId)).toBe(true);
    expect(await landlordsApi().getTier(userId)).toBe('documents_checked');
    await landlordsApi().setTier({ userId, tier: 'visited', adminId: 'admin-1' });
    await landlordsApi().setTier({ userId, tier: 'registered', adminId: 'admin-1' });
    expect(await landlordsApi().canPublish(userId)).toBe(false);

    expect(heard).toEqual([
      { tier: 'documents_checked', previousTier: 'registered' },
      { tier: 'visited', previousTier: 'documents_checked' },
      { tier: 'registered', previousTier: 'visited' },
    ]);
    const audit = await db()
      .collection('auditLogs')
      .find({ action: 'landlord.tier.changed', 'entity.id': userId })
      .toArray();
    expect(audit).toHaveLength(3);
    expect(
      audit.find(
        (entry) => (entry['meta'] as { to?: string } | undefined)?.to === 'documents_checked',
      ),
    ).toMatchObject({
      actorId: 'admin-1',
      actorRole: 'admin',
      meta: { from: 'registered', to: 'documents_checked' },
    });
  });

  it('announces nothing when the tier does not change, and refuses an unknown landlord', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const userId = await userIdOf((await signIn(h, landlord)).cookie);
    let count = 0;
    h.running.composition.platform.events.subscribe('LandlordTierChanged', 'test.count', () => {
      count += 1;
    });
    await landlordsApi().setTier({ userId, tier: 'registered', adminId: 'admin-1' });
    expect(count).toBe(0);
    await expect(
      landlordsApi().setTier({
        userId: new ObjectId().toHexString(),
        tier: 'visited',
        adminId: 'a',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
