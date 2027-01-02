import { AppError } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EmailProvider } from '../../../platform/email/index.js';
import {
  templateNeedsLink,
  renderTemplate,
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
  /**
   * Sends an email at once, without the outbox, for a code the person is waiting for. Nothing is stored.
   * Only for templates without links. Throws FEATURE_UNAVAILABLE if email is not configured and
   * SERVICE_UNAVAILABLE if the provider refuses it.
   */
  sendNow(request: EnqueueRequest & { id: string }): Promise<void>;
  /** False when email is not configured. */
  canSend(): boolean;
  /** Emails waiting to be sent. The admin console shows a banner when email is not configured and this is above zero. */
  pendingCount(): Promise<number>;
  /** Emails given up on after the given time. */
  failedSince(since: Date): Promise<number>;
}

export function createNotificationsService(deps: {
  repository: OutboxRepository;
  clock: Clock;
  appUrl: string | null;
  provider: EmailProvider;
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
    canSend: () => deps.provider.status() !== 'not_configured',
    sendNow: async (request) => {
      if (deps.provider.status() === 'not_configured') throw new AppError('FEATURE_UNAVAILABLE');
      const email = renderTemplate(request.template, request.data as never, {
        appUrl: deps.appUrl ?? '',
        recipientName: request.to.name,
      });
      const outcome = await deps.provider.send({
        to: {
          email: request.to.email,
          ...(request.to.name === undefined ? {} : { name: request.to.name }),
        },
        ...email,
        customId: request.id,
      });
      if (!outcome.ok) throw new AppError('SERVICE_UNAVAILABLE');
    },
    pendingCount: () => deps.repository.countPending(),
    failedSince: (since) => deps.repository.countFailedSince(since),
  };
}
