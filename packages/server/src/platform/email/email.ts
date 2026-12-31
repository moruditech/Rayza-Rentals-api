import type { AppConfig, IntegrationStatus, MailjetConfig, NodeEnv } from '../config/types.js';
import type { Logger } from '../logging/logger.js';

export interface EmailMessage {
  readonly to: { readonly email: string; readonly name?: string };
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  /** Our own ID for this email (the outbox ID). Returned to us by Mailjet in its records. */
  readonly customId: string;
  readonly attachments?: ReadonlyArray<{
    readonly filename: string;
    readonly contentType: string;
    readonly content: Buffer;
  }>;
}

export type EmailSendResult =
  | { readonly ok: true; readonly providerMessageId?: string }
  | {
      readonly ok: false;
      /** True if sending the same email again later may work. */
      readonly retryable: boolean;
      /** A short code. Never contains the recipient, the subject or the body. */
      readonly reason: string;
    };

/** Email provider port (Architecture 3.3, platform/email). Used by the outbox and the backup. */
export interface EmailProvider {
  readonly name: 'mailjet' | 'console' | 'not_configured';
  status(): IntegrationStatus;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export const MAILJET_SEND_URL = 'https://api.mailjet.com/v3.1/send';
const REQUEST_TIMEOUT_MS = 10_000;
const ATTACHMENT_TIMEOUT_MS = 60_000;

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

interface MailjetResponse {
  Messages?: Array<{
    Status?: string;
    Errors?: Array<{ ErrorCode?: string }>;
    To?: Array<{ MessageUUID?: string }>;
  }>;
}

/**
 * Mailjet Send API v3.1 over HTTPS (Implementation Plan 7.1). One message per call.
 * A 2xx response is not enough: each message carries its own Status.
 * Retryable: network errors, timeouts, 429, 5xx, and 401 or 403 (keys can be corrected).
 * Not retryable: any other 4xx and a per-message "error" status.
 */
export function createMailjetProvider(
  config: MailjetConfig,
  logger: Logger,
  fetchFn: FetchFn = fetch,
  url: string = MAILJET_SEND_URL,
): EmailProvider {
  const authorization = `Basic ${Buffer.from(`${config.apiKey}:${config.apiSecret}`).toString('base64')}`;
  let failing = false;

  const fail = (retryable: boolean, reason: string): EmailSendResult => {
    failing = true;
    return { ok: false, retryable, reason };
  };

  return {
    name: 'mailjet',
    status: () => (failing ? 'failing' : 'ready'),

    send: async (message) => {
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authorization },
          body: JSON.stringify({
            Messages: [
              {
                From: { Email: config.fromAddress, Name: config.fromName },
                To: [
                  {
                    Email: message.to.email,
                    ...(message.to.name === undefined ? {} : { Name: message.to.name }),
                  },
                ],
                Subject: message.subject,
                TextPart: message.text,
                ...(message.html === undefined ? {} : { HTMLPart: message.html }),
                CustomID: message.customId,
                ...(message.attachments === undefined
                  ? {}
                  : {
                      Attachments: message.attachments.map((file) => ({
                        ContentType: file.contentType,
                        Filename: file.filename,
                        Base64Content: file.content.toString('base64'),
                      })),
                    }),
              },
            ],
          }),
          signal: AbortSignal.timeout(
            message.attachments === undefined ? REQUEST_TIMEOUT_MS : ATTACHMENT_TIMEOUT_MS,
          ),
        });
      } catch (error) {
        logger.warn('Mailjet request failed', { customId: message.customId, error });
        return fail(true, 'network_error');
      }

      if (!response.ok) {
        const retryable =
          response.status === 429 ||
          response.status >= 500 ||
          response.status === 401 ||
          response.status === 403;
        logger.warn('Mailjet rejected the request', {
          customId: message.customId,
          httpStatus: response.status,
        });
        return fail(retryable, `http_${response.status}`);
      }

      let body: MailjetResponse;
      try {
        body = (await response.json()) as MailjetResponse;
      } catch {
        return fail(true, 'invalid_response');
      }
      const result = body.Messages?.[0];
      if (result?.Status !== 'success') {
        const code = result?.Errors?.[0]?.ErrorCode ?? 'unknown';
        logger.warn('Mailjet rejected the message', {
          customId: message.customId,
          errorCode: code,
        });
        return fail(false, `rejected_${code}`);
      }

      failing = false;
      const id = result.To?.[0]?.MessageUUID;
      return id === undefined ? { ok: true } : { ok: true, providerMessageId: id };
    },
  };
}

/** Used when Mailjet keys are missing (D-23): emails stay held in the outbox. */
export function createNotConfiguredEmailProvider(): EmailProvider {
  return {
    name: 'not_configured',
    status: () => 'not_configured',
    send: () => Promise.resolve({ ok: false, retryable: true, reason: 'not_configured' }),
  };
}

/**
 * Development only (Implementation Plan 7.3): prints the email so links can be clicked locally.
 * The output goes straight to the console and bypasses log redaction on purpose, so it must
 * never run in production. The constructor refuses to.
 */
export function createConsoleEmailProvider(
  nodeEnv: NodeEnv,
  write: (text: string) => void = (text) => process.stdout.write(`${text}\n`),
): EmailProvider {
  if (nodeEnv !== 'development') {
    throw new Error('The console email provider can only be used when NODE_ENV=development');
  }
  return {
    name: 'console',
    status: () => 'ready',
    send: (message) => {
      write(
        [
          '---- email (development console) ----',
          `To: ${message.to.email}`,
          `Subject: ${message.subject}`,
          '',
          message.text,
          '-------------------------------------',
        ].join('\n'),
      );
      return Promise.resolve({ ok: true });
    },
  };
}

export function createEmailProvider(options: {
  config: AppConfig;
  logger: Logger;
  fetchFn?: FetchFn;
}): EmailProvider {
  const { config, logger } = options;
  if (config.mailjet !== null)
    return createMailjetProvider(config.mailjet, logger, options.fetchFn);
  if (config.nodeEnv === 'development') return createConsoleEmailProvider(config.nodeEnv);
  return createNotConfiguredEmailProvider();
}
