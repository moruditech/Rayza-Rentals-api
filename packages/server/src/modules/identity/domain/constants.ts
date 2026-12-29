const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** One cookie per dashboard, so signing in to one does not replace the other. */
export const SESSION_COOKIE = 'rayza_sid';
export const ADMIN_SESSION_COOKIE = 'rayza_admin_sid';

/** "Keep me signed in" (SDD 4.5, Open Decision 1: 30 days). */
export const PERSISTENT_SESSION_MS = 30 * DAY;
/** Without "keep me signed in" the cookie ends with the browser; the server also ends it after this long. Proposed. */
export const SESSION_MS = 12 * HOUR;
/** Administrator sessions are never persistent. Proposed. */
export const ADMIN_SESSION_MS = 8 * HOUR;
/** Two-step sign-in: how long an emailed code works. */
export const CODE_MINUTES = 10;
export const CODE_MS = CODE_MINUTES * MINUTE;
/** Wrong codes allowed before the person must sign in again. */
export const MAX_CODE_ATTEMPTS = 5;
export const CODE_RESEND_MS = MINUTE;

/** Proposed. */
export const EMAIL_VERIFICATION_TOKEN_MS = 24 * HOUR;
/** An emailed invitation to set a password. */
export const INVITE_TOKEN_MS = 7 * DAY;
/** A landlord account made by staff and never accepted is deleted after this long. */
export const INVITED_ACCOUNT_DAYS = 30;
/** Proposed. */
export const PASSWORD_RESET_TOKEN_MS = HOUR;

/** Failed-attempt counters are forgotten this long after the last failure. */
export const THROTTLE_WINDOW_MS = HOUR;
