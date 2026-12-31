import { AppError, type AccountDto } from '../../../shared/index.js';
import type { UserRole } from '../../../shared/index.js';
import { DuplicateUserError, type ProfileChanges } from '../infra/user-repository.js';
import type { IdentityDeps } from './deps.js';

/** The signed-in person's own details (GET /api/me). */
export async function getAccount(
  deps: Pick<IdentityDeps, 'users'>,
  userId: string,
  role: UserRole,
): Promise<AccountDto> {
  const [profile, user] = await Promise.all([
    deps.users.loadProfile(userId),
    deps.users.findById(userId),
  ]);
  return {
    id: userId,
    role,
    staffRole: user?.staffRole ?? null,
    ...profile,
    // Staff other than super administrators are always asked for the code.
    twoStep:
      user?.twoStep === true ||
      ((user?.staffRole ?? 'super_admin') !== 'super_admin' && role === 'admin'),
  };
}

export interface AccountUpdate {
  fullName?: string | undefined;
  mobile?: string | undefined;
  whatsappNumber?: string | null | undefined;
}

/**
 * Changes a landlord's own name or contact numbers (PATCH /api/me). The email address is changed only by an
 * administrator (SDD 4.7). A change to either number returns the landlord's active listings to review (D-09),
 * which the listings module does when it hears ContactNumbersChanged.
 */
export async function updateAccount(
  deps: IdentityDeps,
  userId: string,
  role: UserRole,
  update: AccountUpdate,
  /** Set when staff make the change for the person. */
  changedBy?: { id: string; role: 'admin' },
): Promise<AccountDto> {
  const before = await deps.users.loadProfile(userId);

  const mobile = update.mobile ?? before.mobile;
  let whatsapp =
    update.whatsappNumber === undefined ? before.whatsappNumber : update.whatsappNumber;
  if (whatsapp !== null && whatsapp === mobile) whatsapp = null; // only if different (D-05)

  const changes: ProfileChanges = {};
  const fields: string[] = [];
  if (update.fullName !== undefined && update.fullName !== before.fullName) {
    changes.fullName = update.fullName;
    fields.push('fullName');
  }
  if (update.mobile !== undefined && update.mobile !== before.mobile) {
    changes.mobile = update.mobile;
    fields.push('mobile');
  }
  if (whatsapp !== before.whatsappNumber) {
    changes.whatsappNumber = whatsapp;
    fields.push('whatsappNumber');
  }
  if (fields.length === 0) return getAccount(deps, userId, role);

  try {
    await deps.users.updateProfile(userId, changes, deps.clock.now());
  } catch (error) {
    if (error instanceof DuplicateUserError) {
      throw new AppError('CONFLICT', {
        fields: { mobile: ['That mobile number is already registered to another account.'] },
      });
    }
    throw error;
  }

  // The landlords module keeps the public-facing copy: the name for listing cards, the numbers for the contact buttons.
  if (role === 'landlord') {
    if (changes.fullName !== undefined)
      await deps.landlords.updateDisplayName(userId, changes.fullName);
    if (changes.mobile !== undefined || changes.whatsappNumber !== undefined) {
      await deps.landlords.updateContact(userId, {
        ...(changes.mobile === undefined ? {} : { mobile: changes.mobile }),
        ...(changes.whatsappNumber === undefined ? {} : { whatsappNumber: changes.whatsappNumber }),
      });
    }
  }
  await deps.audit.record({
    actor: changedBy ?? { id: userId, role },
    action: 'account.updated',
    entity: { type: 'user', id: userId },
    fields,
  });
  if (fields.includes('mobile') || fields.includes('whatsappNumber')) {
    await deps.events.publish('ContactNumbersChanged', { userId });
  }
  return getAccount(deps, userId, role);
}
