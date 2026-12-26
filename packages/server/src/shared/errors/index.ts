/**
 * Error code catalogue. Every API error uses one of these codes (Implementation Plan, Section 12).
 * `SERVICE_UNAVAILABLE` and `FEATURE_UNAVAILABLE` are defined by Implementation Plan 6.2 and 8.10.
 * The remaining codes are Proposed and are extended as modules need them.
 */

export interface ErrorDefinition {
  readonly status: number;
  /** Plain-English message that is safe to show to a user. */
  readonly message: string;
}

export const ERROR_CATALOGUE = {
  VALIDATION_FAILED: { status: 400, message: 'Some of the information you entered is not valid.' },
  UNAUTHENTICATED: { status: 401, message: 'Please sign in to continue.' },
  INVALID_CREDENTIALS: { status: 401, message: 'Your sign-in details are not correct.' },
  INVALID_CODE: {
    status: 401,
    message: 'That code is not correct. Check your authenticator app and try again.',
  },
  EMAIL_NOT_VERIFIED: {
    status: 403,
    message: 'Please confirm your email address first. Check your inbox for the link.',
  },
  LINK_INVALID: { status: 400, message: 'This link is not valid or has expired.' },
  FORBIDDEN: { status: 403, message: 'You do not have permission to do this.' },
  NOT_FOUND: { status: 404, message: 'We could not find what you were looking for.' },
  CONFLICT: { status: 409, message: 'This action conflicts with the current state.' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'The data you sent is too large.' },
  RATE_LIMITED: { status: 429, message: 'Too many attempts. Please wait a while and try again.' },
  INTERNAL_ERROR: { status: 500, message: 'Something went wrong on our side. Please try again.' },
  SERVICE_UNAVAILABLE: {
    status: 503,
    message: 'The service is temporarily unavailable. Please try again soon.',
  },
  FEATURE_UNAVAILABLE: {
    status: 503,
    message: 'This feature is not available right now. Please try again later.',
  },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERROR_CATALOGUE;

export const ERROR_CODES = Object.keys(ERROR_CATALOGUE) as ErrorCode[];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_CATALOGUE, value);
}

/** Shape of every API error body. */
export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Field-level problems for VALIDATION_FAILED. */
    fields?: Record<string, string[]>;
    /** Request ID for support and log correlation. */
    requestId?: string;
  };
}

/**
 * Error thrown by application code. The HTTP layer maps it to the catalogue entry.
 * Messages are plain English and safe to show to a user: never put personal data,
 * tokens or internal details in them.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fields: Record<string, string[]> | undefined;
  /** Seconds to wait, sent as Retry-After. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    code: ErrorCode,
    options: {
      message?: string;
      fields?: Record<string, string[]>;
      cause?: unknown;
      retryAfterSeconds?: number;
    } = {},
  ) {
    const entry: ErrorDefinition = ERROR_CATALOGUE[code];
    super(
      options.message ?? entry.message,
      options.cause === undefined ? {} : { cause: options.cause },
    );
    this.name = 'AppError';
    this.code = code;
    this.status = entry.status;
    this.fields = options.fields;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}
