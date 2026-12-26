import { AppError } from '../../../shared/index.js';

/** Too many failed sign-in attempts: the caller must wait (increasing delays, no lockout). */
export class ThrottledError extends AppError {
  override readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('RATE_LIMITED', { retryAfterSeconds });
    this.retryAfterSeconds = retryAfterSeconds;
    this.name = 'ThrottledError';
  }
}
