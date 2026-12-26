import { emailSchema, normaliseSaMobile } from '../../../shared/index.js';

export type Identifier =
  | { readonly kind: 'email'; readonly value: string }
  | { readonly kind: 'mobile'; readonly value: string };

/** A person signs in with an email address or a mobile number (SDD 4.5). Returns null if it is neither. */
export function parseIdentifier(input: string): Identifier | null {
  const trimmed = input.trim();
  if (trimmed.includes('@')) {
    const parsed = emailSchema.safeParse(trimmed);
    return parsed.success ? { kind: 'email', value: parsed.data } : null;
  }
  const mobile = normaliseSaMobile(trimmed);
  return mobile === null ? null : { kind: 'mobile', value: mobile };
}
