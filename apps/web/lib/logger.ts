import 'server-only';
import pino from 'pino';
import { getWebConfig } from './config';

let logger: pino.Logger | undefined;

/**
 * The process-wide JSON logger (CONVENTIONS 7). Known secret paths are redacted; callers log ids,
 * counts and codes, never request bodies or raw user input.
 */
export function getLogger(): pino.Logger {
  logger ??= pino({
    level: getWebConfig().logLevel,
    base: { app: 'web' },
    redact: ['*.token', '*.apiKey', '*.authorization', 'headers.authorization', '*.email'],
  });
  return logger;
}
