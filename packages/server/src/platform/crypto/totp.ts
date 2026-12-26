import { generateSecret, generateURI, verify } from 'otplib';

/** Standard authenticator app settings: SHA-1, 6 digits, 30-second period. */
const PERIOD_SECONDS = 30;

export function generateTotpSecret(): string {
  return generateSecret();
}

/** otpauth:// URI for a QR code. The label is shown in the authenticator app. */
export function totpUri(options: { issuer: string; label: string; secret: string }): string {
  return generateURI({ ...options, period: PERIOD_SECONDS });
}

export interface TotpResult {
  readonly valid: boolean;
  /** The 30-second step the code belongs to. Store it, and pass it back as afterTimeStep to stop replays. */
  readonly timeStep?: number;
}

/**
 * Accepts the current code and one step either side (clock drift).
 * @param afterTimeStep the last accepted step: codes for this step or earlier are refused (replay protection)
 */
export async function verifyTotp(
  secret: string,
  token: string,
  options: { afterTimeStep?: number; epochMs?: number } = {},
): Promise<TotpResult> {
  if (!/^\d{6}$/.test(token)) return { valid: false };
  try {
    const result = await verify({
      secret,
      token,
      epochTolerance: PERIOD_SECONDS,
      ...(options.afterTimeStep === undefined ? {} : { afterTimeStep: options.afterTimeStep }),
      ...(options.epochMs === undefined ? {} : { epoch: Math.floor(options.epochMs / 1000) }),
    });
    return result.valid
      ? {
          valid: true,
          ...('timeStep' in result && typeof result.timeStep === 'number'
            ? { timeStep: result.timeStep }
            : {}),
        }
      : { valid: false };
  } catch {
    return { valid: false };
  }
}
