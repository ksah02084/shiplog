import type { Logger } from '@shiplog/core';
import { describe, expect, test, vi } from 'vitest';
import { createLogger, createRateLimitedWarn } from './logger';

test('logs at most once per interval and reports how many were suppressed', () => {
  const warn = vi.fn();
  const logger = { warn } as unknown as Logger;
  let now = 0;
  const log = createRateLimitedWarn(logger, 1000, () => now);

  log({ err: 'a' }, 'redis error');
  log({ err: 'b' }, 'redis error');
  now = 500;
  log({ err: 'c' }, 'redis error');
  expect(warn).toHaveBeenCalledTimes(1);

  now = 1500;
  log({ err: 'd' }, 'redis error');
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenLastCalledWith({ err: 'd', suppressed: 2 }, 'redis error');

  now = 3000;
  log({ err: 'e' }, 'redis error');
  expect(warn).toHaveBeenLastCalledWith({ err: 'e' }, 'redis error');
});

describe('createLogger redaction', () => {
  function capture(): { lines: () => string; logger: Logger } {
    const chunks: string[] = [];
    const logger = createLogger(
      { logLevel: 'info' },
      { write: (chunk: string) => void chunks.push(chunk) },
    );
    return { lines: () => chunks.join(''), logger };
  }

  test('keys, key headers and tokens never reach the output, at any listed depth', () => {
    const { lines, logger } = capture();
    logger.info(
      {
        config: { llm: { apiKey: 'KEY-config', provider: 'gemini' } },
        deps: { llm: { apiKey: 'KEY-nested' } },
        a: { b: { apiKey: 'KEY-deep' } },
        headers: {
          'x-api-key': 'KEY-header',
          'x-goog-api-key': 'KEY-goog',
          authorization: 'KEY-auth',
        },
        request: { headers: { 'x-api-key': 'KEY-req', 'x-goog-api-key': 'KEY-req-goog' } },
        github: { token: 'KEY-token' },
        user: { email: 'KEY-email@example.test' },
      },
      'event',
    );
    for (const secret of [
      'KEY-config',
      'KEY-nested',
      'KEY-deep',
      'KEY-header',
      'KEY-goog',
      'KEY-auth',
      'KEY-req',
      'KEY-token',
      'KEY-email',
    ]) {
      expect(lines(), secret).not.toContain(secret);
    }
    expect(lines()).toContain('gemini');
  });
});
