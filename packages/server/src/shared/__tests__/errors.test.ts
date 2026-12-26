import { describe, expect, it } from 'vitest';
import { AppError, ERROR_CATALOGUE, ERROR_CODES, isErrorCode } from '../errors/index.js';

describe('error code catalogue', () => {
  it('defines the 503 codes required by the Implementation Plan', () => {
    expect(ERROR_CATALOGUE.SERVICE_UNAVAILABLE.status).toBe(503);
    expect(ERROR_CATALOGUE.FEATURE_UNAVAILABLE.status).toBe(503);
  });

  it('gives every code an HTTP error status and a message', () => {
    for (const code of ERROR_CODES) {
      const entry = ERROR_CATALOGUE[code];
      expect(entry.status).toBeGreaterThanOrEqual(400);
      expect(entry.status).toBeLessThan(600);
      expect(entry.message.length).toBeGreaterThan(0);
    }
  });

  it('recognises catalogue codes only', () => {
    expect(isErrorCode('NOT_FOUND')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
    expect(isErrorCode(404)).toBe(false);
  });
});

describe('AppError', () => {
  it('takes status and default message from the catalogue', () => {
    const error = new AppError('NOT_FOUND');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
    expect(error.status).toBe(404);
    expect(error.message).toBe(ERROR_CATALOGUE.NOT_FOUND.message);
  });

  it('keeps field problems, a custom message and the cause', () => {
    const cause = new Error('root');
    const error = new AppError('VALIDATION_FAILED', {
      message: 'Fix the highlighted fields.',
      fields: { email: ['Enter a valid email address.'] },
      cause,
    });
    expect(error.message).toBe('Fix the highlighted fields.');
    expect(error.fields).toEqual({ email: ['Enter a valid email address.'] });
    expect(error.cause).toBe(cause);
  });
});
