import type { Clock } from '../../../platform/clock/index.js';
import { sastDay } from '../../../platform/clock/index.js';
import type { EmailProvider } from '../../../platform/email/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import {
  isLinkExpired,
  MAX_ATTEMPTS,
  MAX_PER_RUN,
  remainingToday,
  retryDelayMs,
} from '../domain/outbox-rules.js';
import { renderTemplate } from '../domain/templates.js';
import type { OutboxRepository } from '../infra/outbox-repository.js';

export interface SendRunResult {
  sent: number;
  retried: number;
  failed: number;
  expired: number;
  /** The provider is not configured: every email stays in the outbox (Implementation Plan 7.3). */
  held: boolean;
  /** The daily cap was reached: the rest wait for tomorrow, in priority order (Implementation Plan 7.2). */
  capReached: boolean;
}

export interface SendOutboxDeps {
  repository: OutboxRepository;
  provider: EmailProvider;
  clock: Clock;
  logger: Logger;
  /** EMAIL_DAILY_CAP */
  dailyCap: number;
  /** LANDLORD_APP_URL */
  appUrl: string | null;
}

/**
 * One run of the outbox sender (every minute, under the database lock).
 * Order: priority 1 first, then 2, then 3, oldest first within each. Stops at the daily cap.
 * Delivery is at least once: a crash between sending and saving the result can send an email twice.
 */
export async function sendOutbox(deps: SendOutboxDeps): Promise<SendRunResult> {
  const result: SendRunResult = {
    sent: 0,
    retried: 0,
    failed: 0,
    expired: 0,
    held: false,
    capReached: false,
  };
  const { repository, provider, logger } = deps;

  if (provider.status() === 'not_configured') {
    result.held = true;
    return result;
  }

  const startedAt = deps.clock.now();
  let allowance = remainingToday(
    deps.dailyCap,
    await repository.countSentOnSastDay(sastDay(startedAt)),
  );
  const due = await repository.findDue(startedAt, MAX_PER_RUN);

  for (const item of due) {
    const now = deps.clock.now();

    if (isLinkExpired(item.doc.linkExpiresAt, now)) {
      await repository.markExpired(item.id, now);
      result.expired += 1;
      continue;
    }
    if (allowance <= 0) {
      result.capReached = true;
      break;
    }

    let outcome;
    try {
      const email = await repository.decrypt(item.id);
      if (deps.appUrl === null) {
        // Cannot build links without LANDLORD_APP_URL (D-31). Leave it waiting.
        result.held = true;
        continue;
      }
      const rendered = renderTemplate(email.template, email.data as never, {
        appUrl: deps.appUrl,
        recipientName: email.recipient.name,
      });
      outcome = await provider.send({
        to: email.recipient,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        customId: item.id,
      });
    } catch (error) {
      // For example the data key was destroyed (a deleted user) or the database dropped. Never log the email.
      logger.error('Outbox email could not be prepared', { outboxId: item.id, error });
      await repository.markFailed(item.id, item.doc.attempts + 1, now, 'prepare_failed');
      result.failed += 1;
      continue;
    }

    if (outcome.ok) {
      await repository.markSent(item.id, deps.clock.now(), outcome.providerMessageId);
      result.sent += 1;
      allowance -= 1;
    } else if (outcome.reason === 'not_configured') {
      result.held = true;
      break;
    } else if (outcome.retryable && item.doc.attempts + 1 < MAX_ATTEMPTS) {
      const attempts = item.doc.attempts + 1;
      await repository.markRetry(
        item.id,
        attempts,
        new Date(now.getTime() + retryDelayMs(attempts)),
        outcome.reason,
      );
      result.retried += 1;
    } else {
      await repository.markFailed(item.id, item.doc.attempts + 1, now, outcome.reason);
      result.failed += 1;
    }
  }

  if (result.sent + result.retried + result.failed + result.expired > 0) {
    logger.info('Outbox run finished', { ...result });
  }
  return result;
}
