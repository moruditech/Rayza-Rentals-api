import { createTestLandlord, type TestLandlordInput } from './application/test-accounts.js';
import type { RequestHandler } from 'express';
import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import { MS_PER_DAY } from '../../platform/clock/index.js';
import type { AuditApi } from '../audit/index.js';
import type { LandlordsApi } from '../landlords/index.js';
import type { NotificationsApi } from '../notifications/index.js';
import { createAdmin, type CreateAdminInput } from './application/admin-auth.js';
import type { IdentityDeps } from './application/deps.js';
import { registerContactAdminRoutes } from './api/contact-admin.routes.js';
import { registerAcceptRoute, registerInviteAdminRoutes } from './api/invite.routes.js';
import { createInviteService } from './application/invites.js';
import { createContactAdminService } from './application/contact-admin-service.js';
import {
  CONTACT_ADMIN_COLLECTION,
  createContactAdminRepository,
} from './infra/contact-admin-repository.js';
import { registerAdminSearchRoutes } from './api/admin-search.routes.js';
import { requireAdmin, requireLandlord } from './api/guards.js';
import { registerAccountAdminRoutes } from './api/account-admin.routes.js';
import { createAccountAdminService } from './application/account-admin.js';
import {
  emailListingDecision,
  emailListingModerated,
  emailRoomFlagged,
} from './application/listing-emails.js';
import { exportPersonData, type PersonRecords } from './application/data-export.js';
import {
  emailDailySummary,
  emailScamReport,
  emailVerificationDecision,
  activeStaff,
  emailVisitUpdate,
  type StaffWork,
} from './application/staff-emails.js';
import {
  registerAdminAuthRoutes,
  registerAdminRoutes,
  registerLandlordRoutes,
  registerPublicRoutes,
  registerRecoveryRoutes,
} from './api/routes.js';
import { createCodeRepository, LOGIN_CODES_COLLECTION } from './infra/code-repository.js';
import { createSessionRepository, SESSIONS_COLLECTION } from './infra/session-repository.js';
import { createThrottleRepository, THROTTLES_COLLECTION } from './infra/throttle-repository.js';
import {
  createTokenRepository,
  EMAIL_CHANGE_COLLECTION,
  EMAIL_VERIFICATION_COLLECTION,
  INVITE_COLLECTION,
  PASSWORD_RESET_COLLECTION,
} from './infra/token-repository.js';
import { createUserRepository, USERS_COLLECTION } from './infra/user-repository.js';

/** Public API of the identity module (Architecture 3.3, Section 3.1). */
export interface IdentityApi {
  /** For staging only: see scripts/seed-staging.mjs. */
  createTestLandlord(input: TestLandlordInput): Promise<{ userId: string } | null>;
  /** The account registered with this mobile number, if any. */
  mobileOwner(e164: string): Promise<string | null>;
  /** Staff who can be given a visit. */
  activeStaff(): Promise<Array<{ id: string; name: string }>>;
  /** Authentication guards for /api/me and /api/admin. */
  readonly guards: { landlord: RequestHandler; admin: RequestHandler };
  /** Creates an administrator. Used by the create-admin script. */
  createAdmin(input: CreateAdminInput): Promise<{ userId: string }>;
  /** Recomputes the search indexes after a blind or name index key is replaced. */
  reindex(): Promise<{ users: number; contactRequests: number }>;
}

const HOUR = 3_600_000;

export function createIdentityModule(
  platform: Platform,
  modules: {
    audit: AuditApi;
    notifications: NotificationsApi;
    landlords: LandlordsApi;
    /** Counts from the modules that hold work for staff. */
    staffWork: () => Promise<Omit<StaffWork, 'contactRequests'>>;
    personRecords: PersonRecords;
  },
): { module: AppModule; api: IdentityApi } {
  const getDb = () => platform.db.get();
  const { crypto, config } = platform;

  const users = createUserRepository({
    getDb,
    cipher: crypto.fieldCipher,
    blindIndex: crypto.blindIndex,
    nameIndex: crypto.nameTokens,
  });
  const contactAdmin = createContactAdminRepository({
    getDb,
    cipher: crypto.fieldCipher,
    blindIndex: crypto.blindIndex,
    nameIndex: crypto.nameTokens,
  });
  const sessions = createSessionRepository(getDb);
  const verificationTokens = createTokenRepository(getDb, EMAIL_VERIFICATION_COLLECTION);
  const resetTokens = createTokenRepository(getDb, PASSWORD_RESET_COLLECTION);
  const emailChangeTokens = createTokenRepository(getDb, EMAIL_CHANGE_COLLECTION);
  const throttles = createThrottleRepository(getDb);
  const loginCodes = createCodeRepository(getDb);
  const inviteTokens = createTokenRepository(getDb, INVITE_COLLECTION);

  // Limits per hour. Proposed values, tuned in Phase 10.
  const hourly = (name: string, max: number) =>
    platform.limiters.database(name, { windowMs: HOUR, max });
  const deps: IdentityDeps = {
    users,
    sessions,
    verificationTokens,
    resetTokens,
    emailChangeTokens,
    loginCodes,
    throttles,
    clock: platform.clock,
    hasher: crypto.passwordHasher,
    notifications: modules.notifications,
    audit: modules.audit,
    landlords: modules.landlords,
    events: platform.events,
    limiters: {
      register: hourly('register:ip', 10),
      forgotIp: hourly('forgot:ip', 10),
      forgotAccount: hourly('forgot:account', 3),
      resendIp: hourly('resend:ip', 10),
      resendAccount: hourly('resend:account', 3),
      codeEmail: hourly('code:account', 10),
      adminSearch: platform.limiters.database('admin:search', { windowMs: 60_000, max: 30 }),
    },
    // Every emailed link opens the landlord dashboard.
    adminAppUrl: config.adminAppUrl,
    adminIdleMs: config.adminIdleMinutes * 60_000,
    appUrl: config.landlordAppUrl,
  };

  const secureCookies =
    config.nodeEnv === 'production' || (config.landlordAppUrl?.startsWith('https:') ?? false);
  const routeContext = {
    deps,
    logger: platform.logger.child({ module: 'identity' }),
    secureCookies,
  };

  const accountAdmin = createAccountAdminService(deps, {
    contactAdmin,
    destroyKey: (ownerId) => crypto.dataKeys.destroyUserKey(ownerId),
  });

  const invites = createInviteService(deps, { inviteTokens });

  const module: AppModule = {
    name: 'identity',
    collections: [
      USERS_COLLECTION,
      SESSIONS_COLLECTION,
      PASSWORD_RESET_COLLECTION,
      LOGIN_CODES_COLLECTION,
      EMAIL_VERIFICATION_COLLECTION,
      THROTTLES_COLLECTION,
      CONTACT_ADMIN_COLLECTION,
      INVITE_COLLECTION,
      EMAIL_CHANGE_COLLECTION,
    ],
    registerIndexes: async (db) => {
      await users.ensureIndexes(db);
      await sessions.ensureIndexes(db);
      await verificationTokens.ensureIndexes(db);
      await resetTokens.ensureIndexes(db);
      await loginCodes.ensureIndexes(db);
      await throttles.ensureIndexes(db);
      await contactAdmin.ensureIndexes(db);
      await inviteTokens.ensureIndexes(db);
      await emailChangeTokens.ensureIndexes(db);
    },
    registerJobs: (scheduler) => {
      scheduler.register({
        name: 'identity.dailyStaffSummary',
        schedule: { dailyAtSast: '07:00' },
        run: async () => {
          await emailDailySummary(deps, {
            ...(await modules.staffWork()),
            contactRequests: (await contactAdmin.listOpen()).length,
          });
        },
      });
      // Contact requests are kept 90 days after they are closed, and never more than a year.
      scheduler.register({
        name: 'identity.purgeContactRequests',
        schedule: { dailyAtSast: '03:30' },
        run: async ({ now }) => {
          const before = (days: number) => new Date(now.getTime() - days * MS_PER_DAY);
          for (const id of await contactAdmin.removeExpired(before(90), before(365))) {
            await crypto.dataKeys.destroyUserKey(id);
          }
        },
      });
      scheduler.register({
        name: 'identity.purgeInvites',
        schedule: { dailyAtSast: '03:15' },
        run: async () => {
          await invites.purgeUnaccepted();
        },
      });
    },
    registerRoutes: (routers) => {
      registerPublicRoutes(routers.public, routeContext);
      registerContactAdminRoutes(
        routers.public,
        createContactAdminService({
          repository: contactAdmin,
          now: () => platform.clock.now(),
          limiters: {
            ip: hourly('contact-admin:ip', 5),
            mobile: platform.limiters.database('contact-admin:mobile', {
              windowMs: 24 * HOUR,
              max: 3,
            }),
          },
        }),
      );
      registerLandlordRoutes(routers.landlord, routeContext);
      registerAdminAuthRoutes(routers.adminAuth, routeContext);
      registerAdminRoutes(routers.admin, routeContext);
      registerAdminSearchRoutes(routers.admin, routeContext);
      registerAccountAdminRoutes(routers.admin, accountAdmin, (adminId, input) =>
        exportPersonData(deps, { contactAdmin, records: modules.personRecords }, adminId, input),
      );
      registerInviteAdminRoutes(routers.admin, invites);
      registerAcceptRoute(routers.public, '/auth/accept-invite', 'landlord', invites);
      registerAcceptRoute(routers.adminAuth, '/accept-invite', 'admin', invites);
      registerRecoveryRoutes(routers.public, '/auth', 'landlord', routeContext);
      registerRecoveryRoutes(routers.adminAuth, '', 'admin', routeContext);
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('LandlordDataDeleted', 'identity.onDeleted', async (event) => {
        await inviteTokens.deleteAllForUser(event.landlordUserId);
        await accountAdmin.removeAccount(event.landlordUserId);
      });
      bus.subscribe(
        'AvailabilityReminderDue',
        'identity.emailReminder',
        accountAdmin.emailReminder,
      );
      bus.subscribe('ListingReviewed', 'identity.emailListingDecision', (event) =>
        emailListingDecision(deps, event),
      );
      bus.subscribe('ListingFlagThresholdReached', 'identity.emailRoomFlagged', (event) =>
        emailRoomFlagged(deps, event),
      );
      bus.subscribe('VerificationDecided', 'identity.emailVerification', (event) =>
        emailVerificationDecision(deps, event),
      );
      bus.subscribe('VisitUpdated', 'identity.emailVisit', (event) =>
        emailVisitUpdate(deps, event),
      );
      bus.subscribe('ScamReported', 'identity.emailScamReport', (event) =>
        emailScamReport(deps, event),
      );
      bus.subscribe('ListingModerated', 'identity.emailListingModerated', (event) =>
        emailListingModerated(deps, event),
      );
    },
  };

  const api: IdentityApi = {
    guards: { landlord: requireLandlord(deps), admin: requireAdmin(deps) },
    mobileOwner: async (e164) => (await users.findByMobile(e164))?.id ?? null,
    activeStaff: async () =>
      (await activeStaff(deps)).map(({ userId, name }) => ({ id: userId, name })),
    createAdmin: (input) => createAdmin(deps, input),
    createTestLandlord: (input) => createTestLandlord(deps, input),
    reindex: async () => ({
      users: await users.reindex(),
      contactRequests: await contactAdmin.reindex(),
    }),
  };
  return { module, api };
}
