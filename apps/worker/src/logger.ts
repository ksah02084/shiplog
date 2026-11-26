import type { Logger } from '@shiplog/core';
import { pino } from 'pino';

/** Root logger (CONVENTIONS §7): JSON lines, secrets and emails redacted. */
export function createLogger(
  config: { logLevel: string },
  destination?: pino.DestinationStream,
): Logger {
  return pino(
    {
      level: config.logLevel,
      redact: REDACTED_PATHS,
      serializers: { err: pino.stdSerializers.err },
    },
    destination,
  );
}

/**
 * Paths whose values never reach a log line: tokens and API keys (also the resolved
 * `config.llm.apiKey` and keys nested a few levels deep), authorization and provider key headers
 * (`x-api-key` for Anthropic, `x-goog-api-key` for Gemini) and emails.
 */
export const REDACTED_PATHS = [
  '*.token',
  '*.apiKey',
  '*.*.apiKey',
  '*.*.*.apiKey',
  'config.llm.apiKey',
  '*.authorization',
  'headers.authorization',
  '*.email',
  '*["x-api-key"]',
  '*["x-goog-api-key"]',
  '*.*["x-api-key"]',
  '*.*["x-goog-api-key"]',
  '*.*.*["x-api-key"]',
  '*.*.*["x-goog-api-key"]',
];

/**
 * A warn-level logger for events that repeat in bursts (a Redis outage emits an error per
 * reconnect attempt). At most one line per `intervalMs`; the line says how many were suppressed.
 */
export function createRateLimitedWarn(
  logger: Logger,
  intervalMs = 30_000,
  now: () => number = Date.now,
): (fields: Record<string, unknown>, message: string) => void {
  let lastAt = Number.NEGATIVE_INFINITY;
  let suppressed = 0;
  return (fields, message) => {
    if (now() - lastAt < intervalMs) {
      suppressed += 1;
      return;
    }
    lastAt = now();
    logger.warn(suppressed > 0 ? { ...fields, suppressed } : fields, message);
    suppressed = 0;
  };
}
