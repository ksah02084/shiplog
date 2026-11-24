import { AppError } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { isTransientDbError, mapDbError } from './errors';

const withCode = (code: string, wrap = false) => {
  const error = Object.assign(new Error('driver'), { code });
  return wrap ? new Error('drizzle failed query', { cause: error }) : error;
};

describe('mapDbError', () => {
  test.each([
    '08006',
    '08001',
    '40P01',
    '40001',
    '53300',
    '57P01',
    '57P03',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'EPIPE',
    'CONNECTION_CLOSED',
  ])('%s becomes a retryable INTERNAL error, found through wrappers too', (code) => {
    for (const wrap of [false, true]) {
      const mapped = mapDbError(withCode(code, wrap));
      expect(mapped).toBeInstanceOf(AppError);
      expect(mapped).toMatchObject({ code: 'INTERNAL', retryable: true });
      expect((mapped as AppError).cause).toBeDefined();
    }
  });

  test.each(['23505', '42P01', '22P02', '57014', 'ENOENT'])('%s is left alone', (code) => {
    const error = withCode(code);
    expect(mapDbError(error)).toBe(error);
    expect(isTransientDbError(error)).toBe(false);
  });

  test('AppErrors and non-errors pass through unchanged', () => {
    const app = new AppError('GITHUB_AUTH', 'x');
    expect(mapDbError(app)).toBe(app);
    expect(mapDbError('boom')).toBe('boom');
    expect(mapDbError(null)).toBeNull();
  });
});
