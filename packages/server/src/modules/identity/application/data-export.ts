import type { BlindIndex } from '../../../platform/crypto/ciphers.js';
import type { ContactAdminRepository } from '../infra/contact-admin-repository.js';
import type { IdentityDeps } from './deps.js';

/** What other modules hold about a person. */
export type PersonRecords = (person: {
  userId: string | null;
  email: string;
  mobile: string | null;
}) => Promise<Record<string, unknown>>;

/**
 * Everything held about one person, for a POPIA access request. The person may have no account: they may only
 * have joined a waiting list, sent a contact request or been recorded as a tenant.
 */
export async function exportPersonData(
  deps: IdentityDeps,
  extra: {
    contactAdmin: ContactAdminRepository;
    blindIndex: BlindIndex;
    records: PersonRecords;
  },
  adminId: string,
  input: { email: string; mobile?: string | undefined },
): Promise<Record<string, unknown>> {
  const user = await deps.users.findByEmail(input.email);
  const profile = user === null ? null : await deps.users.loadProfile(user.id);
  const mobile = input.mobile ?? profile?.mobile ?? null;
  const data = {
    exportedAt: deps.clock.now().toISOString(),
    askedFor: { email: input.email, mobile },
    account:
      user === null
        ? null
        : { ...profile, role: user.role, status: user.status, createdAt: user.createdAt },
    contactRequests:
      mobile === null
        ? []
        : await extra.contactAdmin.findByMobileIndex(extra.blindIndex.mobile(mobile)),
    ...(await extra.records({
      userId: user?.role === 'landlord' ? user.id : null,
      email: input.email,
      mobile,
    })),
  };
  await deps.audit.record({
    actor: { id: adminId, role: 'admin' },
    action: 'data.exported',
    entity: { type: 'user', id: user?.id ?? adminId },
  });
  return data;
}
