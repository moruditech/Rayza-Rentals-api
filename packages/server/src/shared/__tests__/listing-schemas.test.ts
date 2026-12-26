import { describe, expect, it } from 'vitest';
import {
  listingCompleteSchema,
  listingCreateSchema,
  listingUpdateSchema,
  locationCreateSchema,
  propertyCreateSchema,
  propertyUpdateSchema,
} from '../schemas/index.js';

const id = 'a'.repeat(24);
const complete = {
  propertyId: id,
  roomType: 'single_room',
  rentCents: 90_000,
  depositCents: 90_000,
  sharing: 'private_room',
  availableFrom: '2027-01-01',
};

describe('property schemas (DR-2)', () => {
  it('needs an area and a street address, and both coordinates or neither', () => {
    expect(
      propertyCreateSchema.safeParse({ areaId: id, exactAddress: '12 Main Street' }).success,
    ).toBe(true);
    expect(propertyCreateSchema.safeParse({ areaId: id, exactAddress: '12' }).success).toBe(false);
    expect(
      propertyCreateSchema.safeParse({ areaId: 'x', exactAddress: '12 Main Street' }).success,
    ).toBe(false);
    expect(
      propertyCreateSchema.safeParse({
        areaId: id,
        exactAddress: '12 Main Street',
        latitude: -25.87,
      }).success,
    ).toBe(false);
    expect(
      propertyCreateSchema.safeParse({
        areaId: id,
        exactAddress: '12 Main Street',
        latitude: -25.87,
        longitude: 29.23,
      }).success,
    ).toBe(true);
  });

  it('keeps coordinates inside South Africa', () => {
    const base = { areaId: id, exactAddress: '12 Main Street' };
    expect(
      propertyCreateSchema.safeParse({ ...base, latitude: 51.5, longitude: -0.12 }).success,
    ).toBe(false);
  });

  it('allows a partial update, but not an empty one', () => {
    expect(propertyUpdateSchema.safeParse({ landmarks: 'Next to the spaza shop' }).success).toBe(
      true,
    );
    expect(propertyUpdateSchema.safeParse({}).success).toBe(false);
  });
});

describe('listing schemas (FR-L3, DR-1)', () => {
  it('starts a draft from a property only', () => {
    expect(listingCreateSchema.safeParse({ propertyId: id }).success).toBe(true);
    expect(listingCreateSchema.safeParse({}).success).toBe(false);
  });

  it('saves any single step as a draft', () => {
    expect(listingUpdateSchema.safeParse({ rentCents: 90_000 }).success).toBe(true);
    expect(
      listingUpdateSchema.safeParse({ terms: { noPayslipRequired: true } }).data?.terms,
    ).toEqual({
      monthToMonth: false,
      weeklyPaymentAccepted: false,
      noPayslipRequired: true,
      shortStayAccepted: false,
    });
    expect(listingUpdateSchema.safeParse({}).success).toBe(false);
  });

  it('keeps money as whole cents within sensible limits', () => {
    for (const rentCents of [900.5, 5_000, 99_999_999, -1, '900']) {
      expect(listingUpdateSchema.safeParse({ rentCents }).success, String(rentCents)).toBe(false);
    }
    expect(listingUpdateSchema.safeParse({ depositCents: 0 }).success).toBe(true);
    expect(listingUpdateSchema.safeParse({ depositCents: -5 }).success).toBe(false);
  });

  it('checks the lists and lengths', () => {
    expect(listingUpdateSchema.safeParse({ inclusions: ['water', 'wifi'] }).success).toBe(true);
    expect(listingUpdateSchema.safeParse({ inclusions: ['jacuzzi'] }).success).toBe(false);
    expect(listingUpdateSchema.safeParse({ rules: ['No pets'] }).success).toBe(true);
    for (const rules of ['No pets', [''], ['x'.repeat(101)], Array(11).fill('No pets')]) {
      expect(listingUpdateSchema.safeParse({ rules }).success).toBe(false);
    }
    expect(listingUpdateSchema.safeParse({ availableFrom: 'next week' }).success).toBe(false);
  });

  it('is complete once the essentials are given, and fills in the optional parts', () => {
    const result = listingCompleteSchema.parse(complete);
    expect(result.inclusions).toEqual([]);
    expect(result.terms.monthToMonth).toBe(false);
    expect(result.rules).toEqual([]);
  });

  it('says what is missing, in plain English, when it is not complete', () => {
    const result = listingCompleteSchema.safeParse({ propertyId: id });
    expect(result.success).toBe(false);
    const messages = Object.fromEntries(
      (result.error?.issues ?? []).map((issue) => [String(issue.path[0]), issue.message]),
    );
    expect(messages['roomType']).toBe('Choose the type of room.');
    expect(messages['rentCents']).toBe('Enter the monthly rent.');
    expect(messages['sharing']).toBe('Say whether the room is shared.');
  });
});

describe('location schemas (FR-A5)', () => {
  it('creates a town or area under a parent', () => {
    expect(
      locationCreateSchema.parse({ type: 'area', name: ' Klarinet ', parentId: id }).name,
    ).toBe('Klarinet');
    expect(locationCreateSchema.safeParse({ type: 'planet', name: 'Mars' }).success).toBe(false);
    expect(
      locationCreateSchema.parse({ type: 'province', name: 'Mpumalanga' }).parentId,
    ).toBeNull();
  });
});
