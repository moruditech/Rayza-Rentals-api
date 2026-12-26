import { emailSchema } from '../../shared/index.js';

/** Result of reading one value. Parsers never throw. */
export type Parsed<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid'; readonly reason: string };

const ok = <T>(value: T): Parsed<T> => ({ kind: 'ok', value });
const invalid = (reason: string): Parsed<never> => ({ kind: 'invalid', reason });
const missing: Parsed<never> = { kind: 'missing' };

/** An unset or whitespace-only variable counts as missing. */
function read(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function parseString(raw: string | undefined): Parsed<string> {
  const value = read(raw);
  return value === null ? missing : ok(value);
}

export function parseMongoUri(raw: string | undefined): Parsed<string> {
  const value = read(raw);
  if (value === null) return missing;
  if (!/^mongodb(\+srv)?:\/\/\S+$/.test(value)) {
    return invalid('must start with mongodb:// or mongodb+srv://');
  }
  return ok(value);
}

/**
 * Returns the origin only (no path, query or hash).
 * https is required, except http on localhost for development.
 */
export function parseOrigin(raw: string | undefined): Parsed<string> {
  const value = read(raw);
  if (value === null) return missing;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid('must be an absolute URL');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return invalid('must use https (http is allowed only for localhost)');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return invalid('must be an origin only, with no path, query or fragment');
  }
  if (url.username !== '' || url.password !== '') {
    return invalid('must not contain credentials');
  }
  return ok(url.origin);
}

export function parseUrl(raw: string | undefined): Parsed<string> {
  const value = read(raw);
  if (value === null) return missing;
  try {
    return ok(new URL(value).toString());
  } catch {
    return invalid('must be an absolute URL');
  }
}

export function parseInteger(raw: string | undefined, min: number, max: number): Parsed<number> {
  const value = read(raw);
  if (value === null) return missing;
  if (!/^\d+$/.test(value)) return invalid('must be a whole number');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    return invalid(`must be between ${min} and ${max}`);
  }
  return ok(number);
}

export function parseBoolean(raw: string | undefined): Parsed<boolean> {
  const value = read(raw);
  if (value === null) return missing;
  const lower = value.toLowerCase();
  if (lower === 'true') return ok(true);
  if (lower === 'false') return ok(false);
  return invalid('must be true or false');
}

export function parseEnum<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
): Parsed<T> {
  const value = read(raw);
  if (value === null) return missing;
  const lower = value.toLowerCase();
  const match = allowed.find((candidate) => candidate === lower);
  return match === undefined ? invalid(`must be one of ${allowed.join(', ')}`) : ok(match);
}

/** A key of 32 random bytes, base64-encoded (Implementation Plan, Section 8.9). */
export function parseKey32(raw: string | undefined): Parsed<Buffer> {
  const value = read(raw);
  if (value === null) return missing;
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    return invalid('must be 32 random bytes, base64-encoded (44 characters)');
  }
  return ok(Buffer.from(value, 'base64'));
}

export function parseEmailAddress(raw: string | undefined): Parsed<string> {
  const value = read(raw);
  if (value === null) return missing;
  const result = emailSchema.safeParse(value);
  return result.success ? ok(result.data) : invalid('must be a valid email address');
}

/** A shared secret must be long enough to resist guessing (Proposed: 16 characters). */
export function parseSharedSecret(raw: string | undefined): Parsed<string> {
  const value = read(raw);
  if (value === null) return missing;
  if (value.length < 16) return invalid('must be at least 16 characters');
  return ok(value);
}
