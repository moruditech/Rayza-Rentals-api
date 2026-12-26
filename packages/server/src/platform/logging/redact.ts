/**
 * Redaction for logs (Project instructions, Section 7).
 * Nothing sensitive may reach the logs: passwords, tokens, links, keys, decrypted personal data.
 * Email addresses are masked, not removed.
 */

export const REDACTED = '[REDACTED]';

/** Field names whose values are never logged. */
const SENSITIVE_KEY =
  /pass(word|phrase)?|secret|token|authorization|cookie|api[-_]?key|credential|private|^kek|dsn|uri|link|otp|totp|signature|session/i;

/** Field names that hold personal data. Email is masked, the rest are removed. */
const PERSONAL_KEY =
  /^(full[-_]?name|display[-_]?name|name|first[-_]?name|last[-_]?name|mobile|whatsapp(number)?|phone|address|exact[-_]?address|coordinates?|lat|lng|latitude|longitude|landmarks?|message|details|notes?|ip|client[-_]?ip|id[-_]?number|filename|file[-_]?name)$/i;

const EMAIL_KEY = /e[-_]?mail/i;
const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const TOKEN_IN_QUERY = /([?&](?:token|t|code|key|secret|sig|signature)=)[^&#\s]+/gi;
const TOKEN_PATH_SEGMENT = /^[A-Za-z0-9_-]{22,}$/;

const MAX_DEPTH = 6;
const MAX_STRING_LENGTH = 2000;

/** t***@example.com */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return REDACTED;
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/**
 * A request path that is safe to log: no query string, and long random-looking
 * segments (tokens) replaced.
 */
export function safePath(url: string): string {
  const pathOnly = url.split(/[?#]/, 1)[0] ?? '';
  return pathOnly
    .split('/')
    .map((segment) => (TOKEN_PATH_SEGMENT.test(segment) ? ':redacted' : segment))
    .join('/');
}

export interface Redactor {
  /** Scrubs one string: known secret values, token query parameters, email addresses. */
  text(value: string): string;
  /** Returns a deep, redacted copy of any value, safe to serialise. */
  value(value: unknown): unknown;
}

/** @param secretValues exact secret strings (keys, passwords) to remove wherever they appear */
export function createRedactor(secretValues: readonly string[] = []): Redactor {
  // Longest first, so a secret that contains a shorter one is removed as a whole.
  const secrets = [...secretValues]
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length);

  const text = (input: string): string => {
    let output = input;
    for (const secret of secrets) output = output.split(secret).join(REDACTED);
    output = output.replace(TOKEN_IN_QUERY, `$1${REDACTED}`);
    output = output.replace(EMAIL_IN_TEXT, (match) => maskEmail(match));
    return output.length > MAX_STRING_LENGTH ? `${output.slice(0, MAX_STRING_LENGTH)}…` : output;
  };

  const walk = (input: unknown, depth: number, seen: WeakSet<object>): unknown => {
    if (input === null || input === undefined) return input;
    switch (typeof input) {
      case 'string':
        return text(input);
      case 'number':
      case 'boolean':
        return input;
      case 'bigint':
        return input.toString();
      case 'symbol':
      case 'function':
        return undefined;
      default:
        break;
    }

    const object = input;
    if (input instanceof Date) return input.toISOString();
    if (Buffer.isBuffer(input) || input instanceof Uint8Array)
      return `[binary ${input.length} bytes]`;
    if (depth >= MAX_DEPTH) return '[max depth]';
    if (seen.has(object)) return '[circular]';
    seen.add(object);

    if (input instanceof Error) {
      return {
        name: input.name,
        message: text(input.message),
        stack: input.stack === undefined ? undefined : text(input.stack),
        ...(input.cause === undefined ? {} : { cause: walk(input.cause, depth + 1, seen) }),
      };
    }
    if (Array.isArray(input)) return input.map((item) => walk(item, depth + 1, seen));

    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key) || PERSONAL_KEY.test(key)) {
        result[key] = REDACTED;
      } else if (EMAIL_KEY.test(key)) {
        result[key] = typeof item === 'string' ? maskEmail(item) : REDACTED;
      } else {
        result[key] = walk(item, depth + 1, seen);
      }
    }
    return result;
  };

  return {
    text,
    value: (value) => walk(value, 0, new WeakSet()),
  };
}
