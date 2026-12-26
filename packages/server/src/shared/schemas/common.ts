import { z } from 'zod';
import { checkPassword, PASSWORD_RULE_MESSAGES } from '../policies/password.js';
import { normaliseSaMobile } from '../policies/mobile.js';
import { normaliseEmail } from '../policies/normalise.js';

/** Maximum email length allowed by RFC 5321. */
export const EMAIL_MAX_LENGTH = 254;
export const NAME_MIN_LENGTH = 2;
export const NAME_MAX_LENGTH = 100;

/** Email, normalised by the documented rule (SDD 4.1). */
export const emailSchema = z
  .string()
  .max(EMAIL_MAX_LENGTH, 'Enter a valid email address.')
  .transform(normaliseEmail)
  .pipe(z.email('Enter a valid email address.'));

/** South African mobile number, output in E.164 form (D-05). */
export const saMobileSchema = z.string().transform((value, ctx) => {
  const normalised = normaliseSaMobile(value);
  if (normalised === null) {
    ctx.issues.push({
      code: 'custom',
      message: 'Enter a valid South African mobile number, for example 082 123 4567.',
      input: value,
    });
    return z.NEVER;
  }
  return normalised;
});

/** Person name. Spaces are trimmed; internal characters are kept as entered. */
export const personNameSchema = z
  .string()
  .trim()
  .min(NAME_MIN_LENGTH, 'Enter your full name.')
  .max(NAME_MAX_LENGTH, `Use no more than ${NAME_MAX_LENGTH} characters.`);

/** Password with the D-04 composition rules. The value is never trimmed or altered. */
export const passwordSchema = z.string().check((ctx) => {
  for (const rule of checkPassword(ctx.value).failed) {
    ctx.issues.push({
      code: 'custom',
      message: PASSWORD_RULE_MESSAGES[rule],
      input: ctx.value,
    });
  }
});
