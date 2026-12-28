import { LISTING_STATUSES, type ListingStatus } from '../../../shared/index.js';
import { describe, expect, it } from 'vitest';
import { changedFields, requiresReview, sameMembers } from '../domain/edit-rules.js';
import {
  isEditable,
  nextStatus,
  statusesFor,
  type ListingAction,
} from '../domain/status-machine.js';

describe('listing status machine (SDD 6.2)', () => {
  // The allowed transitions of SDD 6.2, one row each.
  const allowed: Array<[ListingStatus, ListingAction, ListingStatus]> = [
    ['draft', 'submit', 'pending_review'],
    ['pending_review', 'approve', 'active'],
    ['pending_review', 'reject', 'rejected'],
    ['pending_review', 'requestChanges', 'draft'],
    ['active', 'pause', 'paused'],
    ['active', 'markRented', 'rented'],
    ['active', 'expire', 'expired'],
    ['active', 'flag', 'flagged'],
    ['active', 'suspend', 'suspended'],
    ['flagged', 'clearFlag', 'active'],
    ['flagged', 'markRented', 'rented'],
    ['flagged', 'suspend', 'suspended'],
    ['active', 'renew', 'active'],
    ['paused', 'renew', 'active'],
    ['expired', 'renew', 'active'],
    ['rented', 'relist', 'active'],
    ['rented', 'suspend', 'suspended'],
    ['paused', 'resume', 'active'],
    // additions flagged in the design notes
    ['rejected', 'submit', 'pending_review'],
    ['rejected', 'reopen', 'draft'],
    ['active', 'returnToReview', 'pending_review'],
    ['flagged', 'returnToReview', 'pending_review'],
    ['paused', 'returnToReview', 'pending_review'],
    ['expired', 'returnToReview', 'pending_review'],
  ];

  it.each(allowed)('%s + %s gives %s', (from, action, to) => {
    expect(nextStatus(from, action)).toBe(to);
  });

  it('refuses every other combination', () => {
    const allowedKeys = new Set(allowed.map(([from, action]) => `${from}/${action}`));
    const actions = new Set(allowed.map(([, action]) => action));
    for (const from of LISTING_STATUSES) {
      for (const action of actions) {
        if (!allowedKeys.has(`${from}/${action}`))
          expect(nextStatus(from, action), `${from}/${action}`).toBeNull();
      }
    }
  });

  it('never leaves a finished listing: rented and suspended have no landlord way out', () => {
    for (const action of ['submit', 'pause', 'resume', 'markRented', 'renew', 'reopen'] as const) {
      expect(nextStatus('rented', action)).toBeNull();
      expect(nextStatus('suspended', action)).toBeNull();
    }
  });

  it('lets the landlord edit everything except rented and suspended listings', () => {
    expect(LISTING_STATUSES.filter((status) => !isEditable(status))).toEqual([
      'rented',
      'suspended',
    ]);
  });

  it('lists where an action can start, for conditional updates', () => {
    expect(statusesFor('renew').sort()).toEqual(['active', 'expired', 'paused']);
    expect(statusesFor('submit').sort()).toEqual(['draft', 'rejected']);
  });
});

describe('edit-to-review rule (D-09)', () => {
  it('needs review for rent, photos, area, property and contact numbers', () => {
    for (const field of ['rentCents', 'photos', 'areaId', 'propertyId', 'contactNumbers']) {
      expect(requiresReview([field]), field).toBe(true);
    }
  });

  it('does not for the other fields', () => {
    for (const field of [
      'depositCents',
      'description',
      'rules',
      'inclusions',
      'terms',
      'availableFrom',
      'occupants',
      'sharing',
      'roomType',
    ]) {
      expect(requiresReview([field]), field).toBe(false);
    }
    expect(requiresReview([])).toBe(false);
  });

  it('needs review when any one of several changes is a review field', () => {
    expect(requiresReview(['description', 'rentCents'])).toBe(true);
  });

  it('finds the fields that really changed', () => {
    const stored = {
      rentCents: 90_000,
      description: 'A room',
      inclusions: ['water'],
      terms: { monthToMonth: true },
    };
    expect(changedFields(stored, { rentCents: 90_000, description: 'A room' })).toEqual([]);
    expect(changedFields(stored, { rentCents: 95_000, inclusions: ['water'] })).toEqual([
      'rentCents',
    ]);
    expect(changedFields(stored, { terms: { monthToMonth: false } })).toEqual(['terms']);
    expect(changedFields(stored, { occupants: 2 })).toEqual(['occupants']);
  });

  it('treats a re-ordering of the same photos as no change', () => {
    expect(sameMembers(['a', 'b', 'c'], ['c', 'a', 'b'])).toBe(true);
    expect(sameMembers(['a', 'b'], ['a', 'c'])).toBe(false);
    expect(sameMembers(['a'], ['a', 'a'])).toBe(false);
  });
});
