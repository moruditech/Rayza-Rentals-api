import type { IdentityDeps } from './deps.js';

/** Emails the result of a listing review. Identity does this because only it holds the address. */
export async function emailListingDecision(
  deps: IdentityDeps,
  event: {
    landlordUserId: string;
    outcome:
      | 'approved'
      | 'rejected'
      | 'changes_requested'
      | 'changes_refused'
      | 'suspension_lifted';
    areaName: string;
    reason: string;
  },
): Promise<void> {
  const profile = await deps.users.loadProfile(event.landlordUserId);
  const to = { userId: event.landlordUserId, email: profile.email, name: profile.fullName };
  const data = { areaName: event.areaName, reason: event.reason };
  await deps.notifications.enqueue({ template: `listing_${event.outcome}`, to, data });
}

/** Tells a landlord that a report or flag changed their room (SDD 7). */
export async function emailListingModerated(
  deps: IdentityDeps,
  event: {
    landlordUserId: string;
    outcome: 'restored' | 'suspended' | 'removed';
    areaName: string;
    reason: string;
  },
): Promise<void> {
  const profile = await deps.users.loadProfile(event.landlordUserId);
  const to = { userId: event.landlordUserId, email: profile.email, name: profile.fullName };
  const data = { areaName: event.areaName, reason: event.reason };
  await deps.notifications.enqueue({ template: `listing_${event.outcome}`, to, data });
}

/** Asks every administrator to check a room that visitors say is taken (FR-S3). */
export async function emailRoomFlagged(
  deps: IdentityDeps,
  event: { areaName: string; flags: number },
): Promise<void> {
  // Without ADMIN_APP_URL there is nothing to link to. The room is still in the reports queue.
  if (deps.adminAppUrl === null) return;
  const data = {
    areaName: event.areaName,
    flags: String(event.flags),
    url: deps.adminAppUrl,
  };
  for (const userId of await deps.users.listActiveIdsByRole('admin')) {
    // Field agents do not handle reports.
    if ((await deps.users.findById(userId))?.staffRole === 'field_agent') continue;
    const profile = await deps.users.loadProfile(userId);
    const to = { userId, email: profile.email, name: profile.fullName };
    await deps.notifications.enqueue({ template: 'admin_room_flagged', to, data });
  }
}
