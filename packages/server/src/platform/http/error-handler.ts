import type { ErrorRequestHandler, RequestHandler } from 'express';
import {
  AppError,
  ERROR_CATALOGUE,
  z,
  type ApiErrorBody,
  type ErrorCode,
} from '../../shared/index.js';
import type { Logger } from '../logging/logger.js';

interface HttpLikeError {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
}

function asHttpError(error: unknown): HttpLikeError | null {
  return typeof error === 'object' && error !== null ? error : null;
}

/** Maps body-parser and other framework errors to catalogue codes. */
function codeForFrameworkError(error: unknown): ErrorCode | null {
  const http = asHttpError(error);
  if (http === null) return null;
  if (http.type === 'entity.too.large') return 'PAYLOAD_TOO_LARGE';
  if (http.type === 'entity.parse.failed' || http.type === 'encoding.unsupported') {
    return 'VALIDATION_FAILED';
  }
  return null;
}

function fieldsFromZod(error: z.ZodError): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_';
    (fields[key] ??= []).push(issue.message);
  }
  return fields;
}

/** Unknown API paths return a catalogue error, never an HTML page. */
export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND'));
};

/**
 * Last middleware. Every error becomes a catalogue body. Unexpected errors are logged
 * (redacted) and shown to the caller as INTERNAL_ERROR with no detail.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    let code: ErrorCode;
    let message: string;
    let fields: Record<string, string[]> | undefined;

    if (error instanceof AppError) {
      code = error.code;
      message = error.message;
      fields = error.fields;
      if (error.retryAfterSeconds !== undefined)
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
    } else if (error instanceof z.ZodError) {
      code = 'VALIDATION_FAILED';
      message = ERROR_CATALOGUE.VALIDATION_FAILED.message;
      fields = fieldsFromZod(error);
    } else {
      const mapped = codeForFrameworkError(error);
      if (mapped !== null) {
        code = mapped;
        message = ERROR_CATALOGUE[mapped].message;
      } else {
        code = 'INTERNAL_ERROR';
        message = ERROR_CATALOGUE.INTERNAL_ERROR.message;
        logger.error('Unhandled error', { requestId: req.id, error });
      }
    }

    const status = ERROR_CATALOGUE[code].status;
    const body: ApiErrorBody = {
      error: { code, message, ...(fields === undefined ? {} : { fields }), requestId: req.id },
    };
    res.status(status).json(body);
  };
}
