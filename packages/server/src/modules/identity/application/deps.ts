import type { Clock } from '../../../platform/clock/index.js';
import type { PasswordHasher } from '../../../platform/crypto/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { RateLimiter } from '../../../platform/rate-limit/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { LandlordsApi } from '../../landlords/index.js';
import type { NotificationsApi } from '../../notifications/index.js';
import type { CodeRepository } from '../infra/code-repository.js';
import type { SessionRepository } from '../infra/session-repository.js';
import type { ThrottleRepository } from '../infra/throttle-repository.js';
import type { TokenRepository } from '../infra/token-repository.js';
import type { UserRepository } from '../infra/user-repository.js';

export interface IdentityDeps {
  users: UserRepository;
  sessions: SessionRepository;
  verificationTokens: TokenRepository;
  resetTokens: TokenRepository;
  emailChangeTokens: TokenRepository;
  loginCodes: CodeRepository;
  throttles: ThrottleRepository;
  clock: Clock;
  hasher: PasswordHasher;
  notifications: NotificationsApi;
  audit: AuditApi;
  landlords: LandlordsApi;
  events: EventBus;
  limiters: {
    /** Registrations per network address. */
    register: RateLimiter;
    /** Forgot-password requests per network address. */
    forgotIp: RateLimiter;
    /** Forgot-password requests per account. Exceeding it changes nothing the caller can see. */
    forgotAccount: RateLimiter;
    resendIp: RateLimiter;
    resendAccount: RateLimiter;
    /** Code emails per account. */
    codeEmail: RateLimiter;
    /** Administrator searches per minute (Implementation Plan 8.5). */
    adminSearch: RateLimiter;
  };
  /** ADMIN_APP_URL, for links in emails to administrators. */
  adminAppUrl: string | null;
  /** An administrator session ends after this long without a request. */
  adminIdleMs: number;
  /** LANDLORD_APP_URL. Null disables everything that sends a link (D-31). */
  appUrl: string | null;
}
