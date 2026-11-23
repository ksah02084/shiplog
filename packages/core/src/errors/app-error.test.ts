import { describe, expect, test } from 'vitest';
import { AppError, isAppError, toAppError, userMessage } from './app-error';
import { ERROR_DEFAULTS, USER_MESSAGES } from './codes';
import { isInformationalWarning, RUN_WARNING_CODES, warningCopy } from './warnings';

describe('AppError', () => {
  test('carries code, message and per-code retryable default', () => {
    const err = new AppError('GITHUB_UNAVAILABLE', 'graphql 502');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('AppError');
    expect(err.code).toBe('GITHUB_UNAVAILABLE');
    expect(err.message).toBe('graphql 502');
    expect(err.retryable).toBe(true);
    expect(new AppError('REPO_NOT_FOUND', 'x').retryable).toBe(false);
  });

  test('retryable can be overridden', () => {
    expect(new AppError('GITHUB_UNAVAILABLE', 'x', { retryable: false }).retryable).toBe(false);
    expect(new AppError('REPO_NOT_FOUND', 'x', { retryable: true }).retryable).toBe(true);
  });

  test('carries retryAt, cause and frozen details', () => {
    const cause = new Error('boom');
    const retryAt = new Date('2026-01-01T00:00:00Z');
    const err = new AppError('GITHUB_RATE_LIMITED', 'limited', {
      cause,
      retryAt,
      details: { remaining: 0 },
    });
    expect(err.cause).toBe(cause);
    expect(err.retryAt).toBe(retryAt);
    expect(err.details).toEqual({ remaining: 0 });
    expect(Object.isFrozen(err.details)).toBe(true);
  });

  test('optional fields are undefined when not given', () => {
    const err = new AppError('INTERNAL', 'x');
    expect(err.cause).toBeUndefined();
    expect(err.retryAt).toBeUndefined();
    expect(err.details).toBeUndefined();
  });
});

describe('request limit codes', () => {
  test('a rate limit is retryable and has its own copy; invalid input is not retryable', () => {
    expect(new AppError('RATE_LIMITED', 'x').retryable).toBe(true);
    expect(new AppError('INVALID_INPUT', 'x').retryable).toBe(false);
    expect(userMessage('RATE_LIMITED')).toBe(
      'Too many requests. Please wait a moment and try again.',
    );
    expect(userMessage('INVALID_INPUT')).toBe('That input is not valid.');
  });
});

describe('isAppError', () => {
  test('matches AppError instances, optionally by code', () => {
    const err = new AppError('GIT_FAILED', 'x');
    expect(isAppError(err)).toBe(true);
    expect(isAppError(err, 'GIT_FAILED')).toBe(true);
    expect(isAppError(err, 'GIT_TIMEOUT')).toBe(false);
  });

  test('rejects other values', () => {
    expect(isAppError(new Error('x'))).toBe(false);
    expect(isAppError({ code: 'INTERNAL' })).toBe(false);
    expect(isAppError(null)).toBe(false);
  });
});

describe('toAppError', () => {
  test('returns AppError unchanged', () => {
    const err = new AppError('GIT_FAILED', 'x');
    expect(toAppError(err)).toBe(err);
  });

  test('wraps an Error as INTERNAL and keeps it as the cause', () => {
    const original = new TypeError('bad');
    const err = toAppError(original);
    expect(err.code).toBe('INTERNAL');
    expect(err.message).toBe('bad');
    expect(err.cause).toBe(original);
    expect(err.retryable).toBe(false);
  });

  test('wraps non-Error values as INTERNAL', () => {
    const err = toAppError('oops');
    expect(err.code).toBe('INTERNAL');
    expect(err.cause).toBe('oops');
  });
});

describe('summary provider codes', () => {
  test('request-level failures and a missing model are not retryable and have copy', () => {
    for (const code of ['LLM_BAD_REQUEST', 'LLM_MODEL_UNAVAILABLE'] as const) {
      expect(new AppError(code, 'x').retryable).toBe(false);
      expect(userMessage(code).length).toBeGreaterThan(0);
    }
    expect(userMessage('LLM_BAD_REQUEST')).not.toBe(userMessage('LLM_INVALID_OUTPUT'));
  });
});

describe('copy', () => {
  test('every error code has a retryable default and user message', () => {
    for (const code of Object.keys(ERROR_DEFAULTS) as (keyof typeof ERROR_DEFAULTS)[]) {
      expect(userMessage(code)).toBe(USER_MESSAGES[code]);
      expect(userMessage(code).length).toBeGreaterThan(0);
    }
  });

  test('every run warning code has copy', () => {
    expect(RUN_WARNING_CODES).toHaveLength(16);
    for (const code of RUN_WARNING_CODES) {
      expect(warningCopy(code).length).toBeGreaterThan(0);
    }
  });

  test('only summaries_disabled is informational', () => {
    expect(RUN_WARNING_CODES.filter(isInformationalWarning)).toEqual(['summaries_disabled']);
  });
});
