import { LEGAL_VERSIONS } from '../../../shared/index.js';
import type { IdentityDeps } from './deps.js';

export interface TestLandlordInput {
  fullName: string;
  email: string;
  mobile: string;
  password: string;
}

/**
 * A landlord whose email address counts as confirmed, for a staging system (scripts/seed-staging.mjs).
 * No route reaches this. Returns null if the email or mobile number already has an account.
 */
export async function createTestLandlord(
  deps: IdentityDeps,
  input: TestLandlordInput,
): Promise<{ userId: string } | null> {
  if ((await deps.users.findByEmail(input.email)) !== null) return null;
  if ((await deps.users.findByMobile(input.mobile)) !== null) return null;
  const now = deps.clock.now();
  const userId = await deps.users.create(
    {
      role: 'landlord',
      fullName: input.fullName,
      email: input.email,
      mobile: input.mobile,
      passwordHash: await deps.hasher.hash(input.password),
      consents: {
        termsVersion: LEGAL_VERSIONS.terms,
        privacyVersion: LEGAL_VERSIONS.privacy,
        acceptedAt: now,
      },
      emailVerified: true,
    },
    now,
  );
  await deps.landlords.ensureProfile({
    userId,
    displayName: input.fullName,
    mobile: input.mobile,
  });
  return { userId };
}
