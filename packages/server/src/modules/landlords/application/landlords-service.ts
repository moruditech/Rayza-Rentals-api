import { AppError, type VerificationTier } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { AuditApi } from '../../audit/index.js';
import { isPublicTier } from '../domain/tiers.js';
import type {
  ConfirmedNumbers,
  LandlordContact,
  LandlordProfile,
  NumberChannel,
  ProfileRepository,
} from '../infra/profile-repository.js';

export type { LandlordContact, LandlordProfile } from '../infra/profile-repository.js';

/** Public API of the landlords module (Architecture 3.3, Section 3.1). */
export interface LandlordsApi {
  /** Called when an account is registered. Safe to call again. */
  ensureProfile(input: {
    userId: string;
    displayName: string;
    mobile?: string | undefined;
    whatsappNumber?: string | undefined;
  }): Promise<LandlordProfile>;
  getProfile(userId: string): Promise<LandlordProfile | null>;
  /** The landlord's tier. A landlord with no profile is "registered". */
  getTier(userId: string): Promise<VerificationTier>;
  /** True if this landlord's listings may be public: Documents checked or Visited, and not suspended (D-01). */
  canPublish(userId: string): Promise<boolean>;
  /** The numbers shown to tenants through the WhatsApp and Call buttons. */
  getContact(userId: string): Promise<LandlordContact | null>;
  updateDisplayName(userId: string, displayName: string): Promise<void>;
  confirmedNumbers(userId: string): Promise<ConfirmedNumbers>;
  /** Records that the landlord was reached on this number. False if it is no longer theirs. */
  confirmNumber(userId: string, channel: NumberChannel, number: string): Promise<boolean>;
  /** Whether another landlord uses this as a WhatsApp number. */
  hasWhatsappNumber(number: string, exceptUserId: string): Promise<boolean>;
  updateContact(
    userId: string,
    contact: { mobile?: string | undefined; whatsappNumber?: string | null | undefined },
  ): Promise<void>;
  /** An administrator's verification decision (FR-A2). Publishes LandlordTierChanged. */
  setTier(input: { userId: string; tier: VerificationTier; adminId: string }): Promise<void>;
  /** Hides every room of the landlord (FR-A3). The reason is stored encrypted. */
  suspend(input: { userId: string; reason: string; adminId: string }): Promise<void>;
  reinstate(input: { userId: string; adminId: string }): Promise<void>;
  /** POPIA deletion: destroys the data key, then removes the records (NFR-L4). Safe to run again. */
  deleteData(input: { userId: string; adminId?: string }): Promise<void>;
  /** Recomputes the name index after its key is replaced. */
  reindex(): Promise<number>;
}

export function createLandlordsService(deps: {
  repository: ProfileRepository;
  events: EventBus;
  audit: AuditApi;
  clock: Clock;
  destroyUserKey: (userId: string) => Promise<boolean>;
  /** Remembers the ID, so a restore can delete the account again. */
  recordDeletion: (userId: string) => Promise<void>;
}): LandlordsApi {
  const { repository } = deps;
  return {
    ensureProfile: (input) => repository.ensure(input, deps.clock.now()),

    getProfile: (userId) => repository.find(userId),

    getTier: async (userId) => (await repository.findTier(userId))?.tier ?? 'registered',

    canPublish: async (userId) => {
      const found = await repository.findTier(userId);
      return found !== null && found.status === 'active' && isPublicTier(found.tier);
    },

    getContact: (userId) => repository.getContact(userId),

    confirmedNumbers: (userId) => repository.confirmedNumbers(userId),
    confirmNumber: (userId, channel, number) =>
      repository.confirmNumber(userId, channel, number, deps.clock.now()),
    hasWhatsappNumber: (number, exceptUserId) => repository.hasWhatsappNumber(number, exceptUserId),

    updateDisplayName: async (userId, displayName) => {
      if (!(await repository.setDisplayName(userId, displayName, deps.clock.now()))) return;
      await deps.events.publish('LandlordNameChanged', { userId });
    },

    updateContact: async (userId, contact) => {
      await repository.setContact(userId, contact, deps.clock.now());
    },

    suspend: async ({ userId, reason, adminId }) => {
      if (!(await repository.setStatus(userId, 'suspended', reason, deps.clock.now())))
        throw new AppError('NOT_FOUND');
      await deps.audit.record({
        actor: { id: adminId, role: 'admin' },
        action: 'landlord.suspended',
        entity: { type: 'landlord', id: userId },
      });
      await deps.events.publish('LandlordSuspended', { userId });
    },

    reinstate: async ({ userId, adminId }) => {
      if (!(await repository.setStatus(userId, 'active', null, deps.clock.now())))
        throw new AppError('NOT_FOUND');
      await deps.audit.record({
        actor: { id: adminId, role: 'admin' },
        action: 'landlord.reinstated',
        entity: { type: 'landlord', id: userId },
      });
      await deps.events.publish('LandlordReinstated', { userId });
    },

    deleteData: async ({ userId, adminId }) => {
      // First, so that a restored backup can never bring the account back unnoticed.
      await deps.recordDeletion(userId);
      await deps.destroyUserKey(userId);
      // The profile goes last, so a failed step can simply be run again.
      await deps.events.publish('LandlordDataDeleted', { landlordUserId: userId });
      await repository.remove(userId);
      await deps.audit.record({
        // Without an administrator, the landlord asked for it themselves.
        actor:
          adminId === undefined ? { id: userId, role: 'landlord' } : { id: adminId, role: 'admin' },
        action: 'landlord.deleted',
        entity: { type: 'landlord', id: userId },
      });
    },

    reindex: () => repository.reindex(),

    setTier: async ({ userId, tier, adminId }) => {
      const previous = await repository.setTier(userId, tier, deps.clock.now());
      if (previous === null) throw new AppError('NOT_FOUND');
      await deps.audit.record({
        actor: { id: adminId, role: 'admin' },
        action: 'landlord.tier.changed',
        entity: { type: 'landlord', id: userId },
        meta: { from: previous, to: tier },
      });
      if (previous !== tier)
        await deps.events.publish('LandlordTierChanged', { userId, tier, previousTier: previous });
    },
  };
}
