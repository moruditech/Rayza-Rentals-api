import { updateAccount, type AccountUpdate } from './account.js';
import { sendResetLink } from './password-reset.js';
import { AppError, type ContactRequestDto } from '../../../shared/index.js';
import { generateToken } from '../../../platform/crypto/index.js';
import { EMAIL_VERIFICATION_TOKEN_MS } from '../domain/constants.js';
import type { ContactAdminRepository } from '../infra/contact-admin-repository.js';
import { DuplicateUserError } from '../infra/user-repository.js';
import type { IdentityDeps } from './deps.js';

/** Administrator actions on landlord accounts (FR-A3, FR-A8, FR-L11, NFR-L4). */
export function createAccountAdminService(
  deps: IdentityDeps,
  extra: {
    contactAdmin: ContactAdminRepository;
    destroyKey: (ownerId: string) => Promise<boolean>;
  },
) {
  async function landlord(userId: string) {
    const user = await deps.users.findById(userId);
    if (user === null || user.role !== 'landlord') throw new AppError('NOT_FOUND');
    return user;
  }

  async function recipient(userId: string) {
    const profile = await deps.users.loadProfile(userId);
    return { userId, email: profile.email, name: profile.fullName };
  }

  const audit = (adminId: string, action: string, id: string, meta?: Record<string, string>) =>
    deps.audit.record({
      actor: { id: adminId, role: 'admin' },
      action,
      entity: { type: 'landlord', id },
      ...(meta === undefined ? {} : { meta }),
    });

  return {
    contactRequests: async (): Promise<ContactRequestDto[]> =>
      Promise.all(
        (await extra.contactAdmin.listOpen()).map(async (request) => {
          const user = await deps.users.findByMobile(request.mobile);
          return { ...request, landlordUserId: user?.role === 'landlord' ? user.id : null };
        }),
      ),

    closeContactRequest: async (adminId: string, id: string, outcome: string): Promise<void> => {
      if (!(await extra.contactAdmin.close(id, deps.clock.now()))) throw new AppError('NOT_FOUND');
      await deps.audit.record({
        actor: { id: adminId, role: 'admin' },
        action: 'contact_request.closed',
        entity: { type: 'contact_request', id },
        meta: { outcome },
      });
    },

    /** Staff never see or set a password: the landlord gets the usual reset link. */
    sendPasswordReset: async (adminId: string, userId: string): Promise<void> => {
      const user = await landlord(userId);
      if (user.status !== 'active') {
        throw new AppError('CONFLICT', { message: 'This account is not confirmed yet.' });
      }
      if (!deps.notifications.canSend()) throw new AppError('FEATURE_UNAVAILABLE');
      await sendResetLink(deps, user);
      await audit(adminId, 'account.reset_link_sent', userId);
    },

    /** Corrects a landlord's name or numbers. The landlord is told why. */
    editDetails: async (
      adminId: string,
      userId: string,
      { reason, ...update }: AccountUpdate & { reason: string },
    ): Promise<void> => {
      await landlord(userId);
      const before = await deps.users.loadProfile(userId);
      const after = await updateAccount(deps, userId, 'landlord', update, {
        id: adminId,
        role: 'admin',
      });
      const changed = (['fullName', 'mobile', 'whatsappNumber'] as const).some(
        (field) => before[field] !== after[field],
      );
      if (!changed) return;
      await deps.notifications.enqueue({
        template: 'account_details_changed',
        to: await recipient(userId),
        data: { reason },
      });
    },

    /** Never shows or sets a password: the landlord uses the reset flow afterwards (SDD 4.7). */
    changeEmail: async (
      adminId: string,
      userId: string,
      input: { email: string; reason: string; identityCheck: string },
    ): Promise<void> => {
      if (deps.appUrl === null) throw new AppError('FEATURE_UNAVAILABLE');
      if ((await landlord(userId)).status === 'invited') {
        throw new AppError('CONFLICT', {
          message: 'This account is not confirmed yet. Delete it and create it again.',
        });
      }
      const old = await recipient(userId);
      const now = deps.clock.now();
      try {
        await deps.users.changeEmail(
          userId,
          input.email,
          { adminId, method: input.identityCheck, reason: input.reason },
          now,
        );
      } catch (error) {
        if (error instanceof DuplicateUserError) {
          throw new AppError('CONFLICT', {
            fields: { email: ['That address belongs to another account.'] },
          });
        }
        throw error;
      }
      await deps.sessions.deleteAllForUser(userId);
      await deps.resetTokens.deleteAllForUser(userId);
      await audit(adminId, 'account.email_changed', userId, { method: input.identityCheck });
      const { token, hash } = generateToken();
      const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_TOKEN_MS);
      await deps.verificationTokens.issue(userId, hash, now, expiresAt);
      await deps.notifications.enqueue({
        template: 'admin_email_change',
        to: { ...old, email: input.email },
        data: { token },
        linkExpiresAt: expiresAt,
      });
      await deps.notifications.enqueue({ template: 'email_changed_notice', to: old, data: {} });
    },

    suspend: async (adminId: string, userId: string, reason: string): Promise<void> => {
      await landlord(userId);
      await deps.landlords.suspend({ userId, reason, adminId });
      await deps.notifications.enqueue({
        template: 'account_suspended',
        to: await recipient(userId),
        data: { reason },
      });
    },

    reinstate: async (adminId: string, userId: string): Promise<void> => {
      await landlord(userId);
      await deps.landlords.reinstate({ userId, adminId });
      await deps.notifications.enqueue({
        template: 'account_reinstated',
        to: await recipient(userId),
        data: {},
      });
    },

    deleteLandlord: async (adminId: string, userId: string): Promise<void> => {
      await landlord(userId);
      await deps.landlords.deleteData({ userId, adminId });
    },

    /** Runs as part of deletion, after the data key is destroyed: nothing here needs decrypting. */
    removeAccount: async (userId: string): Promise<void> => {
      for (const id of await deps.users.contactRequestsOf(userId, extra.contactAdmin)) {
        await extra.destroyKey(id);
      }
      await deps.sessions.deleteAllForUser(userId);
      await deps.verificationTokens.deleteAllForUser(userId);
      await deps.resetTokens.deleteAllForUser(userId);
      await deps.users.remove(userId);
    },

    emailReminder: async (event: {
      landlordUserId: string;
      areaName: string;
      token: string;
      expiresAt: Date;
      days: number;
    }): Promise<void> => {
      await deps.notifications.enqueue({
        template: 'availability_reminder',
        to: await recipient(event.landlordUserId),
        data: { token: event.token, areaName: event.areaName, days: String(event.days) },
        linkExpiresAt: event.expiresAt,
      });
    },
  };
}

export type AccountAdminService = ReturnType<typeof createAccountAdminService>;
