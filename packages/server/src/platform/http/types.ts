import type { StaffRole } from '../../shared/index.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- the only way to extend Express's Request type
  namespace Express {
    interface Request {
      /** Server-generated request ID, also returned in the X-Request-Id header. */
      id: string;
      /** Client IP as resolved by resolveClientIp (Architecture 3.3, platform/http). */
      clientIp: string;
      /** Set by the session middleware of the identity module when the request carries a valid session. */
      auth?: {
        userId: string;
        role: 'landlord' | 'admin';
        /** Administrators only; null for landlords. */
        staffRole: StaffRole | null;
        sessionId: string;
        /** Admins only: the second factor has been checked for this session (NFR-S3). */
        mfaVerified: boolean;
      };
    }
  }
}
