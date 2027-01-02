import type { ListingStatus } from '../../../shared/index.js';

/**
 * The listing life cycle (SDD 6.2). Every change of status goes through this table.
 *
 * Landlord actions: submit, pause, resume, markRented, renew, relist.
 * Administrator actions: approve, reject, requestChanges, suspend, clearFlag.
 * System actions: expire (scheduled job), flag (reports reach the threshold), returnToReview (edit rule, D-09).
 *
 * Two additions to the SDD table, to avoid dead ends (flagged for the owner):
 * - a rejected listing can be submitted again after the landlord has corrected it;
 * - returnToReview also applies to paused and expired listings, so a paused listing cannot be edited and
 *   then resumed without review.
 */
export type ListingAction =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'requestChanges'
  | 'pause'
  | 'resume'
  | 'markRented'
  | 'expire'
  | 'flag'
  | 'clearFlag'
  | 'suspend'
  | 'condemn'
  | 'liftSuspension'
  | 'renew'
  | 'relist'
  | 'returnToReview'
  | 'reopen';

const TRANSITIONS: Record<ListingAction, Partial<Record<ListingStatus, ListingStatus>>> = {
  submit: { draft: 'pending_review', rejected: 'pending_review' },
  approve: { pending_review: 'active' },
  reject: { pending_review: 'rejected' },
  requestChanges: { pending_review: 'draft' },
  pause: { active: 'paused' },
  resume: { paused: 'active' },
  markRented: { active: 'rented', flagged: 'rented' },
  expire: { active: 'expired' },
  flag: { active: 'flagged' },
  clearFlag: { flagged: 'active' },
  // A coming soon room is public while rented, so it can be suspended too.
  suspend: { active: 'suspended', flagged: 'suspended', rented: 'suspended' },
  // From active this is "still available": the landlord confirms from the dashboard (FR-L7).
  // Staff found the room is fake: whatever its state, it cannot go live without a reviewer.
  condemn: {
    draft: 'suspended',
    pending_review: 'suspended',
    active: 'suspended',
    flagged: 'suspended',
    paused: 'suspended',
    expired: 'suspended',
    rented: 'suspended',
    rejected: 'suspended',
  },
  // A wrong suspension is undone by sending the room to review again.
  liftSuspension: { suspended: 'pending_review' },
  renew: { active: 'active', paused: 'active', expired: 'active' },
  // The room is free again. The service sends it to review instead if it changed while rented.
  relist: { rented: 'active' },
  returnToReview: {
    active: 'pending_review',
    flagged: 'pending_review',
    paused: 'pending_review',
    expired: 'pending_review',
  },
  // A landlord correcting a rejected listing starts again from a draft.
  reopen: { rejected: 'draft' },
};

/** The status after the action, or null if the action is not allowed from this status. */
export function nextStatus(from: ListingStatus, action: ListingAction): ListingStatus | null {
  return TRANSITIONS[action][from] ?? null;
}

/** Statuses the landlord may still edit. A suspended listing is under administrator control. */
export const EDITABLE_STATUSES: readonly ListingStatus[] = [
  'draft',
  'pending_review',
  'active',
  'flagged',
  'paused',
  'expired',
  'rejected',
  // Changes to review fields are checked when the room is relisted.
  'rented',
];

/** Statuses tenants can see (before the landlord-tier check of D-01). */
export const PUBLIC_STATUSES: readonly ListingStatus[] = ['active'];

export function isEditable(status: ListingStatus): boolean {
  return EDITABLE_STATUSES.includes(status);
}

/** Every status an action can start from, for conditional database updates. */
export function statusesFor(action: ListingAction): ListingStatus[] {
  return Object.keys(TRANSITIONS[action]) as ListingStatus[];
}
