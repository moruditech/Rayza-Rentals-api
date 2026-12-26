import { PUBLIC_TIERS, VERIFICATION_TIERS, type VerificationTier } from '../../../shared/index.js';

const RANK: Record<VerificationTier, number> = Object.fromEntries(
  VERIFICATION_TIERS.map((tier, index) => [tier, index]),
) as Record<VerificationTier, number>;

/** Registered < Documents checked < Visited (SDD 5.1). */
export function tierRank(tier: VerificationTier): number {
  return RANK[tier];
}

/** Only landlords at Documents checked or Visited have public listings (D-01). */
export function isPublicTier(tier: VerificationTier): boolean {
  return (PUBLIC_TIERS as readonly string[]).includes(tier);
}
