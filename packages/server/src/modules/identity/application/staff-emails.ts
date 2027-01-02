import type { StaffRole } from '../../../shared/index.js';
import type { IdentityDeps } from './deps.js';

/** What is waiting for staff. */
export interface StaffWork {
  rooms: number;
  documents: number;
  visits: number;
  reports: number;
  contactRequests: number;
  /** Since the last summary. */
  failedEmails: number;
  failedJobs: readonly string[];
}

export async function activeStaff(deps: IdentityDeps) {
  const out: Array<{ role: StaffRole; userId: string; email: string; name: string }> = [];
  for (const userId of await deps.users.listActiveIdsByRole('admin')) {
    const role = (await deps.users.findById(userId))?.staffRole ?? 'super_admin';
    const profile = await deps.users.loadProfile(userId);
    out.push({ role, userId, email: profile.email, name: profile.fullName });
  }
  return out;
}

const plural = (count: number, one: string, many: string) =>
  count === 0 ? '' : `${count} ${count === 1 ? one : many}`;

/** Each person is told only about what their role lets them do. */
function lines(role: StaffRole, work: StaffWork): string {
  const visits = plural(work.visits, 'visit to arrange or confirm', 'visits to arrange or confirm');
  if (role === 'field_agent') return visits;
  return [
    plural(work.rooms, 'room to review', 'rooms to review'),
    plural(work.documents, 'set of documents', 'sets of documents'),
    visits,
    plural(work.reports, 'open report', 'open reports'),
    // Only super administrators handle account requests.
    role === 'super_admin'
      ? plural(work.contactRequests, 'contact request', 'contact requests')
      : '',
    role === 'super_admin' ? plural(work.failedEmails, 'email not sent', 'emails not sent') : '',
    role === 'super_admin' && work.failedJobs.length > 0
      ? `failed jobs: ${work.failedJobs.join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export async function emailDailySummary(deps: IdentityDeps, work: StaffWork): Promise<void> {
  if (deps.adminAppUrl === null) return;
  for (const { role, ...to } of await activeStaff(deps)) {
    const waiting = lines(role, work);
    if (waiting === '') continue;
    await deps.notifications.enqueue({
      template: 'admin_daily_summary',
      to,
      data: { lines: waiting, url: deps.adminAppUrl },
    });
  }
}

export async function emailScamReport(
  deps: IdentityDeps,
  event: { areaName: string },
): Promise<void> {
  if (deps.adminAppUrl === null) return;
  for (const { role, ...to } of await activeStaff(deps)) {
    if (role === 'field_agent') continue;
    await deps.notifications.enqueue({
      template: 'admin_scam_report',
      to,
      data: { areaName: event.areaName, url: deps.adminAppUrl },
    });
  }
}

export async function emailVerificationDecision(
  deps: IdentityDeps,
  event: {
    landlordUserId: string;
    kind: 'documents' | 'visit';
    approved: boolean;
    reason: string;
  },
): Promise<void> {
  const profile = await deps.users.loadProfile(event.landlordUserId);
  const to = { userId: event.landlordUserId, email: profile.email, name: profile.fullName };
  const what = event.kind === 'documents' ? 'document check' : 'visit request';
  await deps.notifications.enqueue(
    event.approved
      ? { template: 'verification_approved', to, data: { what } }
      : { template: 'verification_rejected', to, data: { what, reason: event.reason } },
  );
}

export async function emailVisitUpdate(
  deps: IdentityDeps,
  event: {
    landlordUserId: string;
    areaName: string;
    kind: 'scheduled' | 'declined' | 'needs_fixing' | 'not_genuine';
    detail: string;
  },
): Promise<void> {
  const profile = await deps.users.loadProfile(event.landlordUserId);
  const to = { userId: event.landlordUserId, email: profile.email, name: profile.fullName };
  const { areaName, detail } = event;
  switch (event.kind) {
    case 'scheduled':
      await deps.notifications.enqueue({
        template: 'visit_scheduled',
        to,
        data: { areaName, day: detail },
      });
      return;
    case 'declined':
      await deps.notifications.enqueue({
        template: 'visit_declined',
        to,
        data: { areaName, reason: detail },
      });
      return;
    case 'needs_fixing':
      await deps.notifications.enqueue({
        template: 'visit_needs_fixing',
        to,
        data: { areaName, list: detail },
      });
      return;
    case 'not_genuine':
      await deps.notifications.enqueue({
        template: 'listing_suspended',
        to,
        data: { areaName, reason: 'Our visit found it is not as advertised.' },
      });
  }
}
