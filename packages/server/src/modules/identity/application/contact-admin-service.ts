import { enforceLimit } from '../../../platform/rate-limit/index.js';
import { AppError, type contactAdminSchema } from '../../../shared/index.js';
import type { z } from 'zod';
import type { RateLimiter } from '../../../platform/rate-limit/index.js';
import type { ContactAdminRepository } from '../infra/contact-admin-repository.js';

/** Contact Admin requests from landlords who lost access to their email (D-02, FR-L11). */
export function createContactAdminService(deps: {
  repository: ContactAdminRepository;
  now: () => Date;
  limiters: { ip: RateLimiter; mobile: RateLimiter };
}) {
  return {
    /** Limited per address and per number. It never says whether the number has an account (SDD 4.6). */
    submit: async (input: z.output<typeof contactAdminSchema>, ip: string): Promise<void> => {
      await enforceLimit(deps.limiters.ip, ip);
      await enforceLimit(deps.limiters.mobile, input.mobile);
      await deps.repository.create(input, deps.now());
    },
  };
}

export type ContactAdminService = ReturnType<typeof createContactAdminService>;
