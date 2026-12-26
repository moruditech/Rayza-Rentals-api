import type { LogLevel } from '../config/types.js';
import { createRedactor, type Redactor } from './redact.js';

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger that adds the given fields to every line. */
  child(bindings: LogFields): Logger;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LoggerOptions {
  level: LogLevel;
  redactor?: Redactor;
  /** Receives one JSON line, without a trailing newline. Defaults to standard output. */
  write?: (line: string) => void;
  now?: () => Date;
}

/** Structured JSON logger. Every message and field passes through the redactor. */
export function createLogger(options: LoggerOptions): Logger {
  const redactor = options.redactor ?? createRedactor();
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());
  const threshold = LEVEL_ORDER[options.level];

  const build = (bindings: LogFields): Logger => {
    const log = (level: LogLevel, message: string, fields?: LogFields): void => {
      if (LEVEL_ORDER[level] < threshold) return;
      const entry = {
        time: now().toISOString(),
        level,
        msg: redactor.text(message),
        ...(redactor.value({ ...bindings, ...fields }) as LogFields),
      };
      write(JSON.stringify(entry));
    };
    return {
      debug: (message, fields) => log('debug', message, fields),
      info: (message, fields) => log('info', message, fields),
      warn: (message, fields) => log('warn', message, fields),
      error: (message, fields) => log('error', message, fields),
      child: (extra) => build({ ...bindings, ...extra }),
    };
  };

  return build({});
}
