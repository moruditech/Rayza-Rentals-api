import type { AppConfig } from '../platform/config/index.js';
import { missingCoreSettings, problemSettings } from '../platform/config/index.js';
import type { Logger } from '../platform/logging/index.js';

/** Missing Core settings are logged at startup and every 5 minutes (Implementation Plan 6.1, rule 4). */
export const CORE_REMINDER_MS = 5 * 60 * 1000;

/** Logs every setting problem once, at startup. Values are never logged. */
export function logStartupReport(config: AppConfig, logger: Logger): void {
  for (const setting of problemSettings(config)) {
    const fields = {
      setting: setting.name,
      class: setting.class,
      state: setting.state,
      hint: setting.note,
    };
    if (setting.class === 'core') logger.error('Setting needs attention', fields);
    else logger.warn('Setting needs attention', fields);
  }
  if (config.originSecret === null) {
    logger.warn('CF_ORIGIN_SECRET is not set. The socket IP address is used for rate limits.');
  }
  if (config.nodeEnv !== 'production') {
    logger.warn('NODE_ENV is not production', { nodeEnv: config.nodeEnv });
  }
}

/** Repeats the Core warning on a timer. Returns a function that stops it. */
export function startCoreReminder(
  config: AppConfig,
  logger: Logger,
  intervalMs: number = CORE_REMINDER_MS,
): () => void {
  const remind = (): void => {
    const missing = missingCoreSettings(config);
    if (missing.length > 0)
      logger.error('Core settings are missing or invalid', { settings: missing });
  };
  remind();
  const timer = setInterval(remind, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
