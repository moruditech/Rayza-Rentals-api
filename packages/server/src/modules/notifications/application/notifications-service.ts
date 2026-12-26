import { AppError } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import {
  templateNeedsLink,
  templatePriority,
  type TemplateDataMap,
  type TemplateName,
} from '../domain/templates.js';
import type { OutboxRepository } from '../infra/outbox-repository.js';

export type EnqueueRequest = {
  [T in TemplateName]: {
    template: T;
    to: {
      /** The user the email is about. Their data key protects the stored copy. */
      userId: string;
      email: string;
      name?: string | undefined;
    };
    data: TemplateDataMap[T];
    /** When the link in the email stops working. An email still waiting after this time is marked expired, not sent. */
    linkExpiresAt?: Date | undefined;
  };
}[TemplateName];

/** Public API of the notifications module (Architecture 3.3, Section 3.1). */
export interface NotificationsApi {
  /**
   * Adds an email to the outbox. The email is sent by the sender job, with retry, the daily cap and priorities.
   * Throws FEATURE_UNAVAILABLE if the template needs a link and LANDLORD_APP_URL is not set.
   */
  enqueue(request: EnqueueRequest): Promise<{ id: string }>;
  /** Emails waiting to be sent. The admin console shows a banner when email is not configured and this is above zero. */
  pendingCount(): Promise<number>;
}

export function createNotificationsService(deps: {
  repository: OutboxRepository;
  clock: Clock;
  appUrl: string | null;
}): NotificationsApi {
  return {
    enqueue: async (request) => {
      if (templateNeedsLink(request.template) && deps.appUrl === null) {
        throw new AppError('FEATURE_UNAVAILABLE');
      }
      const id = await deps.repository.insert(
        {
          ownerId: request.to.userId,
          template: request.template,
          priority: templatePriority(request.template),
          recipient: { email: request.to.email, name: request.to.name },
          data: request.data,
          linkExpiresAt: request.linkExpiresAt,
        },
        deps.clock.now(),
      );
      return { id };
    },
    pendingCount: () => deps.repository.countPending(),
  };
}
