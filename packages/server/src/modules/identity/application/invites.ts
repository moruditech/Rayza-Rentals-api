import { startEmailChange } from './email-change.js';
import { AppError, LEGAL_VERSIONS, type StaffDto, type StaffRole } from '../../../shared/index.js';
import { generateToken, hashToken } from '../../../platform/crypto/index.js';
import { INVITE_TOKEN_MS, INVITED_ACCOUNT_DAYS } from '../domain/constants.js';
import {
  checkPasswordAgainstBlocklist,
  passwordProblemMessage,
} from '../domain/password-blocklist.js';
import { DuplicateUserError, type NewUser, type UserRecord } from '../infra/user-repository.js';
import type { TokenRepository } from '../infra/token-repository.js';
import type { IdentityDeps } from './deps.js';

const DAY_MS = 86_400_000;

const TAKEN = {
  email: 'That email address already has an account.',
  mobile: 'That mobile number already has an account.',
} as const;

/** Accounts made by someone else: staff, and landlords signed up by staff. */
export function createInviteService(deps: IdentityDeps, extra: { inviteTokens: TokenRepository }) {
  const { inviteTokens } = extra;

  /** An account nobody can sign in to until the invitation is accepted. */
  async function create(user: Omit<NewUser, 'passwordHash' | 'emailVerified'>): Promise<string> {
    const passwordHash = await deps.hasher.hash(generateToken().token);
    try {
      return await deps.users.create(
        { ...user, passwordHash, emailVerified: false, invited: true },
        deps.clock.now(),
      );
    } catch (error) {
      if (error instanceof DuplicateUserError) {
        throw new AppError('CONFLICT', { fields: { [error.field]: [TAKEN[error.field]] } });
      }
      throw error;
    }
  }

  /** The link that would be emailed must have somewhere to go, before anything is stored. */
  function assertCanInvite(url: string | null): asserts url is string {
    if (url === null || !deps.notifications.canSend()) throw new AppError('FEATURE_UNAVAILABLE');
  }

  async function send(userId: string, role: UserRecord['role']): Promise<void> {
    const url = role === 'admin' ? deps.adminAppUrl : deps.appUrl;
    assertCanInvite(url);
    const now = deps.clock.now();
    const expiresAt = new Date(now.getTime() + INVITE_TOKEN_MS);
    const { token, hash } = generateToken();
    // A new link ends the earlier ones.
    await inviteTokens.issue(userId, hash, now, expiresAt);
    const profile = await deps.users.loadProfile(userId);
    const to = { userId, email: profile.email, name: profile.fullName };
    await deps.notifications.enqueue(
      role === 'admin'
        ? {
            template: 'staff_invite',
            to,
            data: { url: `${url}/accept-invite?token=${encodeURIComponent(token)}` },
            linkExpiresAt: expiresAt,
          }
        : { template: 'landlord_invite', to, data: { token }, linkExpiresAt: expiresAt },
    );
  }

  const audit = (adminId: string, action: string, type: 'user' | 'landlord', id: string) =>
    deps.audit.record({
      actor: { id: adminId, role: 'admin' },
      action,
      entity: { type, id },
    });

  async function toStaff(user: UserRecord): Promise<StaffDto> {
    const profile = await deps.users.loadProfile(user.id);
    return {
      id: user.id,
      fullName: profile.fullName,
      email: profile.email,
      role: user.staffRole ?? 'super_admin',
      status:
        user.status === 'invited' ? 'invited' : user.status === 'active' ? 'active' : 'disabled',
    };
  }

  async function staffMember(id: string): Promise<UserRecord> {
    const user = await deps.users.findById(id);
    if (user === null || user.role !== 'admin') throw new AppError('NOT_FOUND');
    return user;
  }

  return {
    listStaff: async (): Promise<StaffDto[]> =>
      (await Promise.all((await deps.users.listStaff()).map(toStaff))).sort((a, b) =>
        a.fullName.localeCompare(b.fullName),
      ),

    inviteStaff: async (
      adminId: string,
      input: { fullName: string; email: string; role: StaffRole },
    ): Promise<StaffDto> => {
      assertCanInvite(deps.adminAppUrl);
      const id = await create({
        role: 'admin',
        staffRole: input.role,
        fullName: input.fullName,
        email: input.email,
      });
      await audit(adminId, 'staff.invited', 'user', id);
      await send(id, 'admin');
      return toStaff(await staffMember(id));
    },

    updateStaff: async (
      adminId: string,
      id: string,
      change: {
        role?: StaffRole | undefined;
        disabled?: boolean | undefined;
        fullName?: string | undefined;
        email?: string | undefined;
      },
    ): Promise<StaffDto> => {
      const user = await staffMember(id);
      // Also means the last super administrator cannot be lost: the one acting stays one.
      if (id === adminId) {
        throw new AppError('CONFLICT', {
          message: 'Ask another super admin to change your account.',
        });
      }
      const status =
        change.disabled === undefined
          ? undefined
          : change.disabled
            ? 'disabled'
            : user.emailVerifiedAt === undefined
              ? 'invited'
              : 'active';
      await deps.users.setStaff(id, { staffRole: change.role, status }, deps.clock.now());
      if (change.disabled) {
        await deps.sessions.deleteAllForUser(id);
        await deps.loginCodes.deleteAllForUser(id);
        await deps.resetTokens.deleteAllForUser(id);
        await inviteTokens.deleteAllForUser(id);
      }
      if (change.role !== undefined && change.role !== user.staffRole) {
        await audit(adminId, 'staff.role_changed', 'user', id);
      }
      if (change.disabled !== undefined) {
        await audit(adminId, change.disabled ? 'staff.disabled' : 'staff.enabled', 'user', id);
      }
      const profile = await deps.users.loadProfile(id);
      if (change.fullName !== undefined && change.fullName !== profile.fullName) {
        await deps.users.updateProfile(id, { fullName: change.fullName }, deps.clock.now());
        await audit(adminId, 'staff.name_changed', 'user', id);
      }
      if (change.email !== undefined && change.email !== profile.email) {
        if (user.status === 'invited') {
          // Nobody has signed in yet: correct the address and invite it again.
          try {
            await deps.users.setEmail(id, change.email, deps.clock.now());
          } catch (error) {
            if (!(error instanceof DuplicateUserError)) throw error;
            throw new AppError('CONFLICT', { fields: { email: [TAKEN.email] } });
          }
          await send(id, 'admin');
        } else {
          await startEmailChange(deps, id, 'admin', change.email);
        }
        await audit(adminId, 'staff.email_change_requested', 'user', id);
      }
      return toStaff(await staffMember(id));
    },

    resendStaffInvite: async (adminId: string, id: string): Promise<void> => {
      const user = await staffMember(id);
      if (user.status !== 'invited') {
        throw new AppError('CONFLICT', { message: 'This person has already joined.' });
      }
      await send(id, 'admin');
      await audit(adminId, 'staff.invite_sent', 'user', id);
    },

    createLandlord: async (
      adminId: string,
      input: {
        fullName: string;
        email: string;
        mobile: string;
        whatsappNumber?: string | undefined;
      },
    ): Promise<{ userId: string }> => {
      assertCanInvite(deps.appUrl);
      // Only if different from the mobile number (D-05).
      const whatsappNumber =
        input.whatsappNumber === input.mobile ? undefined : input.whatsappNumber;
      const userId = await create({
        role: 'landlord',
        fullName: input.fullName,
        email: input.email,
        mobile: input.mobile,
        ...(whatsappNumber === undefined ? {} : { whatsappNumber }),
      });
      await deps.landlords.ensureProfile({
        userId,
        displayName: input.fullName,
        mobile: input.mobile,
        whatsappNumber,
      });
      await audit(adminId, 'account.created_by_staff', 'landlord', userId);
      await send(userId, 'landlord');
      return { userId };
    },

    resendLandlordInvite: async (adminId: string, userId: string): Promise<void> => {
      const user = await deps.users.findById(userId);
      if (user === null || user.role !== 'landlord') throw new AppError('NOT_FOUND');
      if (user.status !== 'invited') {
        throw new AppError('CONFLICT', { message: 'This account is already confirmed.' });
      }
      await send(userId, 'landlord');
      await audit(adminId, 'account.invite_sent', 'landlord', userId);
    },

    /** The landlord app and the admin app each accept only their own kind of account. */
    accept: async (
      role: UserRecord['role'],
      input: { token: string; password: string; acceptTerms?: boolean | undefined },
    ): Promise<void> => {
      const tokenHash = hashToken(input.token);
      const userId = await inviteTokens.peek(tokenHash, deps.clock.now());
      const user = userId === null ? null : await deps.users.findById(userId);
      if (user === null || user.role !== role || user.status !== 'invited') {
        throw new AppError('LINK_INVALID');
      }
      if (role === 'landlord' && input.acceptTerms !== true) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { acceptTerms: ['You must accept the terms of use and privacy notice.'] },
        });
      }
      const profile = await deps.users.loadProfile(user.id);
      const problem = checkPasswordAgainstBlocklist(input.password, {
        email: profile.email,
        mobile: profile.mobile ?? undefined,
        fullName: profile.fullName,
      });
      if (problem !== null) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { password: [passwordProblemMessage(problem)] },
        });
      }
      const passwordHash = await deps.hasher.hash(input.password);
      if ((await inviteTokens.consume(tokenHash, deps.clock.now())) === null) {
        throw new AppError('LINK_INVALID');
      }
      const now = deps.clock.now();
      await deps.users.acceptInvite(
        user.id,
        passwordHash,
        role === 'landlord'
          ? {
              termsVersion: LEGAL_VERSIONS.terms,
              privacyVersion: LEGAL_VERSIONS.privacy,
              acceptedAt: now,
            }
          : undefined,
        now,
      );
      await deps.audit.record({
        actor: { id: user.id, role },
        action: 'account.invite_accepted',
        entity: { type: 'user', id: user.id },
      });
      if (role === 'landlord') {
        await deps.events
          .publish('AccountVerified', { userId: user.id, email: profile.email })
          .catch(() => undefined);
      }
    },

    /** Landlord accounts nobody confirmed are deleted, with their personal information. */
    purgeUnaccepted: async (): Promise<number> => {
      const before = new Date(deps.clock.now().getTime() - INVITED_ACCOUNT_DAYS * DAY_MS);
      const ids = await deps.users.listInvitedLandlords(before);
      for (const userId of ids) await deps.landlords.deleteData({ userId });
      return ids.length;
    },
  };
}

export type InviteService = ReturnType<typeof createInviteService>;
