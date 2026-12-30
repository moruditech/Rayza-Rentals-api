// The fakes below answer at once, so they have nothing to await.
/* eslint-disable @typescript-eslint/require-await */
import { describe, expect, it } from 'vitest';
import { createReceiptRepository } from '../infra/receipts.js';
import type { Tenancy, TenancyData, TenancyRepository } from '../infra/repository.js';
import { createRentService, initials } from '../service.js';

/** Just enough of a collection for the receipt records. */
function fakeDb() {
  const docs: Array<Record<string, unknown>> = [];
  const matches = (doc: Record<string, unknown>, filter: Record<string, unknown>) =>
    Object.entries(filter).every(([key, value]) => doc[key] === value);
  const collection = {
    updateOne: async (
      filter: Record<string, unknown>,
      update: { $set: object },
      options?: { upsert: boolean },
    ) => {
      const doc = docs.find((item) => matches(item, filter));
      if (doc) Object.assign(doc, update.$set);
      else if (options?.upsert) docs.push({ ...filter, ...update.$set });
    },
    updateMany: async (filter: Record<string, unknown>, update: { $set: object }) => {
      docs
        .filter((item) => matches(item, filter))
        .forEach((doc) => Object.assign(doc, update.$set));
    },
    findOne: async (filter: Record<string, unknown>) =>
      docs.find((item) => matches(item, filter)) ?? null,
  };
  return { docs, getDb: () => ({ collection: () => collection }) as never };
}

const cipher = {
  encryptJson: async (value: unknown) => Buffer.from(JSON.stringify(value)),
  decryptJson: async (value: Buffer) => JSON.parse(value.toString()) as unknown,
} as never;

function setup() {
  let stored: Tenancy | null = null;
  const tenancies = {
    find: async () => stored && structuredClone(stored),
    insert: async (_user: string, listingId: string, data: TenancyData) => {
      stored = { id: '0123456789abcdef01234567', listingId, version: 1, data };
      return true;
    },
    save: async (_user: string, tenancy: Tenancy, data: TenancyData) => {
      stored = { ...tenancy, version: tenancy.version + 1, data };
      return true;
    },
    remove: async () => {
      const had = stored !== null;
      stored = null;
      return had;
    },
  } as unknown as TenancyRepository;
  const db = fakeDb();
  let now = new Date('2026-12-10T10:00:00Z');
  const service = createRentService({
    tenancies,
    receipts: createReceiptRepository({ getDb: db.getDb, cipher }),
    landlordName: async () => 'Sipho Dlamini',
    listings: {
      ownedRoom: async () => ({ id: 'room', status: 'rented' }),
      roomName: async () => 'Single room in Klarinet',
    } as never,
    audit: { record: async () => undefined } as never,
    clock: { now: () => now },
  });
  const later = (date: string) => {
    now = new Date(date);
  };
  return { service, db, later };
}

const tenant = {
  name: 'Thandi Mokoena',
  mobile: '+27821234567',
  rentCents: 180_000,
  dueDay: 1,
  moveInDate: '2026-11-01',
};
const payment = {
  month: '2026-12',
  amountCents: 180_000,
  paidOn: '2026-12-01',
  method: 'cash' as const,
};

async function withPayment() {
  const context = setup();
  await context.service.addTenant('landlord', 'room', tenant);
  const tenancy = await context.service.addPayment('landlord', 'room', payment);
  return { ...context, paid: tenancy!.payments[0]! };
}

describe('checking a rent receipt', () => {
  it('shows the record with initials only', async () => {
    const { service, paid, db } = await withPayment();
    expect(paid.code).toMatch(/^[2-9A-HJ-NP-TV-Z]{12}$/);
    const spaced = `${paid.code.slice(0, 4)}-${paid.code.slice(4).toLowerCase()}`;
    const found = await service.check(spaced);
    expect(found).toMatchObject({
      status: 'recorded',
      amountCents: 180_000,
      tenantInitials: 'T. M.',
      landlord: 'Sipho Dlamini',
      room: 'Single room in Klarinet',
      changedOn: null,
    });
    expect(JSON.stringify(found)).not.toMatch(/Thandi|27821234567/);
    expect(JSON.stringify(db.docs.map((doc) => doc['_id']))).not.toContain(paid.code);
    expect(await service.check('AAAAAAAAAAAA')).toBeNull();
  });

  it('shows a change to the payment', async () => {
    const { service, paid } = await withPayment();
    await service.editPayment('landlord', 'room', paid.id, { ...payment, amountCents: 100_000 });
    expect(await service.check(paid.code)).toMatchObject({
      amountCents: 100_000,
      changedOn: '2026-12-10',
    });
  });

  it('keeps a deleted payment as cancelled', async () => {
    const { service, paid } = await withPayment();
    await service.deletePayment('landlord', 'room', paid.id);
    expect(await service.check(paid.code)).toMatchObject({ status: 'cancelled' });
  });

  it('keeps receipts for 12 months after the tenant moves out', async () => {
    const { service, paid, later } = await withPayment();
    await service.movedOut('landlord', 'room');
    later('2027-12-01T00:00:00Z');
    expect(await service.check(paid.code)).not.toBeNull();
    later('2027-12-11T00:00:00Z');
    expect(await service.check(paid.code)).toBeNull();
  });

  it('makes initials', () => {
    expect(initials('  thandi  van wyk ')).toBe('T. V. W.');
  });
});
