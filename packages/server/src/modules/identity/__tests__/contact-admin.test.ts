import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newLandlord,
  registerVerified,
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
const send = (payload: unknown, ip?: string) =>
  h.post('/api/contact-admin', payload, ip === undefined ? undefined : { ip });
const valid = {
  name: 'Lerato Nkosi',
  mobile: '082 600 7123',
  message: 'I lost access to my old email address.',
};

describe('Contact Admin (D-02, FR-L11)', () => {
  it('stores the request as ciphertext, with a lookup for the number', async () => {
    const response = await send(valid);
    expect(response.status).toBe(202);
    const [stored] = await db().collection('contactAdminRequests').find().toArray();
    const text = JSON.stringify(stored);
    expect(text).not.toContain('Lerato');
    expect(text).not.toContain('600 7123');
    expect(text).not.toContain('old email');
    expect(stored?.['status']).toBe('open');
    expect(
      Buffer.isBuffer(stored?.['mobileIdx']) || typeof stored?.['mobileIdx'] === 'object',
    ).toBe(true);
  });

  it('answers the same for a number that has an account and one that has not', async () => {
    const landlord = await registerVerified(h, newLandlord());
    const known = await send({ ...valid, mobile: landlord.mobile }, '70.0.0.1');
    const unknown = await send({ ...valid, mobile: '0716009999' }, '70.0.0.2');
    expect([known.status, unknown.status]).toEqual([202, 202]);
    expect(known.body).toEqual(unknown.body);
  });

  it.each([
    ['a short name', { ...valid, name: 'A' }],
    ['a number that is not South African', { ...valid, mobile: '12345' }],
    ['a message that says too little', { ...valid, message: 'Help' }],
    ['no body', {}],
  ])('refuses %s', async (_label, payload) => {
    expect((await send(payload, '70.1.0.1')).status).toBe(400);
  });

  it('is limited to 5 an hour for one address, and 3 a day for one number', async () => {
    for (let i = 0; i < 5; i += 1) {
      expect((await send({ ...valid, mobile: `07160010${i}0` }, '70.2.0.1')).status).toBe(202);
    }
    expect((await send({ ...valid, mobile: '0716009998' }, '70.2.0.1')).status).toBe(429);
    const same = { ...valid, mobile: '0716007777' };
    for (let i = 0; i < 3; i += 1) expect((await send(same, `70.3.0.${i + 1}`)).status).toBe(202);
    expect((await send(same, '70.3.0.9')).status).toBe(429);
  });

  it('is not available without the encryption keys (D-23)', async () => {
    const bare = await startHarness({ withoutKeys: true });
    try {
      expect((await bare.post('/api/contact-admin', valid)).status).toBe(503);
    } finally {
      await bare.stop();
    }
  });
});
