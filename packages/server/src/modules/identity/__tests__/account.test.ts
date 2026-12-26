import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newLandlord,
  registerVerified,
  signIn,
  startHarness,
  type Harness,
} from '../../../test-support/app-harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const db = () => h.running.composition.platform.db.get();
const error = (response: { body: unknown }) =>
  (response.body as { error: { code: string; fields?: Record<string, string[]> } }).error;
const me = (cookie: string) => h.get('/api/me', { cookie });
const patch = (cookie: string, body: unknown) => h.patch('/api/me', body, { cookie });

async function signedInLandlord(overrides = {}) {
  const landlord = await registerVerified(h, newLandlord(overrides));
  const { cookie } = await signIn(h, landlord);
  return { landlord, cookie };
}

describe('GET and PATCH /api/me', () => {
  it('shows the landlord their own details, decrypted', async () => {
    const { landlord, cookie } = await signedInLandlord({
      fullName: 'Nomvula Sithole',
      mobile: '082 700 1111',
    });
    const response = await me(cookie);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      role: 'landlord',
      fullName: 'Nomvula Sithole',
      email: landlord.email,
      mobile: '+27827001111',
      whatsappNumber: null,
    });
  });

  it('changes the name, refreshes the name search tokens, and audits the field name only', async () => {
    const { cookie } = await signedInLandlord({ fullName: 'Old Name' });
    const id = (await me(cookie)).body as { id: string };
    const users = db().collection('users');
    const before = await users.findOne({ _id: new ObjectId(id.id) });

    const response = await patch(cookie, { fullName: 'Brand New Name' });
    expect(response.status).toBe(200);
    expect((response.body as { fullName: string }).fullName).toBe('Brand New Name');

    const after = await users.findOne({ _id: new ObjectId(id.id) });
    expect(after?.['nameIdx']).not.toEqual(before?.['nameIdx']);
    expect(JSON.stringify(after)).not.toContain('Brand');

    const audit = await db()
      .collection('auditLogs')
      .findOne({ action: 'account.updated', 'entity.id': id.id });
    expect(audit).toMatchObject({ actorRole: 'landlord', fields: ['fullName'] });
    expect(JSON.stringify(audit)).not.toContain('Brand');
  });

  it('announces a changed mobile number, so listings go back to review (D-09)', async () => {
    const { cookie } = await signedInLandlord({ mobile: '082 700 2001' });
    const heard: string[] = [];
    h.running.composition.platform.events.subscribe(
      'ContactNumbersChanged',
      'test.listener',
      (event) => {
        heard.push(event.userId);
      },
    );
    const response = await patch(cookie, { mobile: '083 700 2002' });
    expect(response.status).toBe(200);
    expect((response.body as { mobile: string }).mobile).toBe('+27837002002');
    expect(heard).toHaveLength(1);

    // Signing in with the new number works, and with the old one it does not.
    const landlordEmail = (response.body as { email: string }).email;
    expect(
      (await h.post('/api/auth/login', { identifier: '0837002002', password: 'Kg8#vTq2xLw' }))
        .status,
    ).toBe(200);
    expect(
      (await h.post('/api/auth/login', { identifier: '0827002001', password: 'Kg8#vTq2xLw' }))
        .status,
    ).toBe(401);
    expect(landlordEmail).toContain('@');
  });

  it('announces a changed WhatsApp number, and removes it when it matches the mobile number (D-05)', async () => {
    const { cookie } = await signedInLandlord({ mobile: '082 700 3001' });
    let heard = 0;
    h.running.composition.platform.events.subscribe(
      'ContactNumbersChanged',
      'test.listener2',
      () => {
        heard += 1;
      },
    );
    const added = await patch(cookie, { whatsappNumber: '072 700 3002' });
    expect((added.body as { whatsappNumber: string }).whatsappNumber).toBe('+27727003002');
    expect(heard).toBe(1);

    const same = await patch(cookie, { whatsappNumber: '0827003001' });
    expect((same.body as { whatsappNumber: string | null }).whatsappNumber).toBeNull();
    expect(heard).toBe(2);

    await patch(cookie, { whatsappNumber: '072 700 3002' });
    const removed = await patch(cookie, { whatsappNumber: null });
    expect((removed.body as { whatsappNumber: string | null }).whatsappNumber).toBeNull();
  });

  it('does nothing, and records nothing, when nothing changes', async () => {
    const { landlord, cookie } = await signedInLandlord();
    const auditBefore = await db().collection('auditLogs').countDocuments();
    const response = await patch(cookie, { fullName: landlord.fullName });
    expect(response.status).toBe(200);
    expect(await db().collection('auditLogs').countDocuments()).toBe(auditBefore);
  });

  it('refuses a mobile number that belongs to another account', async () => {
    const other = await registerVerified(h, newLandlord({ mobile: '082 700 4001' }));
    const { cookie } = await signedInLandlord();
    const response = await patch(cookie, { mobile: '0827004001' });
    expect(response.status).toBe(409);
    expect(error(response).fields?.['mobile']).toBeDefined();
    expect(other.mobile).toBeDefined();
  });

  it('validates input and never lets the email, role or password be changed here', async () => {
    const { cookie } = await signedInLandlord();
    expect((await patch(cookie, {})).status).toBe(400);
    expect((await patch(cookie, { mobile: '12345' })).status).toBe(400);
    expect((await patch(cookie, { fullName: 'A' })).status).toBe(400);
    expect((await patch(cookie, { email: 'new@example.com' })).status).toBe(400);
    expect((await patch(cookie, { role: 'admin', fullName: 'Valid Name' })).status).toBe(200);
    expect((await me(cookie)).body).toMatchObject({ role: 'landlord' });
  });

  it('requires a signed-in landlord', async () => {
    expect((await h.get('/api/me')).status).toBe(401);
    expect((await h.patch('/api/me', { fullName: 'Someone' })).status).toBe(401);
  });

  it('keeps every personal field encrypted after updates, and out of the audit log', async () => {
    const { landlord, cookie } = await signedInLandlord({
      fullName: 'Plain Check',
      mobile: '082 700 5001',
    });
    await patch(cookie, { fullName: 'Plain Check Updated', whatsappNumber: '072 700 5002' });
    const raw = JSON.stringify(await db().collection('users').find({}).toArray());
    for (const value of ['Plain Check', landlord.email, '+27827005001', '+27727005002'])
      expect(raw).not.toContain(value);
    const auditRaw = JSON.stringify(await db().collection('auditLogs').find({}).toArray());
    for (const value of ['Plain Check', landlord.email, '27827005001', '27727005002'])
      expect(auditRaw).not.toContain(value);
  });
});
