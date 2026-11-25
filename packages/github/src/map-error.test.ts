import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { badResponse, mapGithubError } from './map-error';

const NOW = new Date('2025-01-01T00:00:00Z');

const failure = (status: number, message: string, headers: Record<string, string> = {}) =>
  Object.assign(new Error(message), { status, response: { headers, data: {} } });

describe('mapGithubError', () => {
  test('returns an AppError untouched', () => {
    const error = mapGithubError(failure(404, 'x'), NOW);
    expect(mapGithubError(error, NOW)).toBe(error);
  });

  test('bad credentials on 401 and 403 are non-retryable auth errors', () => {
    expect(mapGithubError(failure(401, 'Bad credentials'), NOW)).toMatchObject({
      code: 'GITHUB_AUTH',
      retryable: false,
    });
    expect(mapGithubError(failure(403, 'Bad credentials'), NOW).code).toBe('GITHUB_AUTH');
  });

  test('a 403 without rate-limit signals is an auth error, not a rate limit', () => {
    const error = mapGithubError(
      failure(403, 'Resource not accessible', { 'x-ratelimit-remaining': '4000' }),
      NOW,
    );
    expect(error.code).toBe('GITHUB_AUTH');
  });

  test('missing and unavailable resources', () => {
    expect(mapGithubError(failure(404, 'Not Found'), NOW).code).toBe('GITHUB_NOT_FOUND');
    expect(mapGithubError(failure(451, 'Unavailable For Legal Reasons'), NOW).code).toBe(
      'GITHUB_NOT_FOUND',
    );
  });

  test('5xx and transport failures are retryable', () => {
    expect(mapGithubError(failure(500, 'boom'), NOW)).toMatchObject({
      code: 'GITHUB_UNAVAILABLE',
      retryable: true,
    });
    expect(mapGithubError(new TypeError('fetch failed'), NOW)).toMatchObject({
      code: 'GITHUB_UNAVAILABLE',
      retryable: true,
    });
    expect(mapGithubError('weird', NOW).code).toBe('GITHUB_UNAVAILABLE');
  });

  test('exhausted primary limit retries after the reset header + 5 s', () => {
    const error = mapGithubError(
      failure(403, 'API rate limit exceeded', {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '1735689900',
      }),
      NOW,
    );
    expect(error).toMatchObject({ code: 'GITHUB_RATE_LIMITED', retryable: true });
    expect(error.retryAt).toEqual(new Date((1735689900 + 5) * 1000));
  });

  test('a primary limit without reset information falls back to 60 s', () => {
    const error = mapGithubError(failure(429, 'API rate limit exceeded'), NOW);
    expect(error.retryAt).toEqual(new Date(NOW.getTime() + 60_000));
  });

  test('secondary limits use retry-after, defaulting to 60 s', () => {
    const withHeader = mapGithubError(
      failure(403, 'You have exceeded a secondary rate limit', { 'retry-after': '30' }),
      NOW,
    );
    expect(withHeader.retryAt).toEqual(new Date(NOW.getTime() + 30_000));
    const without = mapGithubError(failure(403, 'You have exceeded a secondary rate limit'), NOW);
    expect(without.retryAt).toEqual(new Date(NOW.getTime() + 60_000));
  });

  test('GraphQL error types', () => {
    const graphql = (type: string) =>
      Object.assign(new Error('gql'), { errors: [{ type, message: 'm' }] });
    expect(mapGithubError(graphql('NOT_FOUND'), NOW).code).toBe('GITHUB_NOT_FOUND');
    expect(mapGithubError(graphql('RATE_LIMITED'), NOW).code).toBe('GITHUB_RATE_LIMITED');
    expect(mapGithubError(graphql('OTHER'), NOW).code).toBe('GITHUB_BAD_RESPONSE');
  });

  test('aborts are ABORTED', () => {
    const controller = new AbortController();
    controller.abort();
    expect(mapGithubError(failure(500, 'x'), NOW, controller.signal).code).toBe('ABORTED');
    expect(
      mapGithubError(Object.assign(new Error('aborted'), { name: 'AbortError' }), NOW).code,
    ).toBe('ABORTED');
  });
});

describe('badResponse', () => {
  test('reports the failing paths, not the values', () => {
    const parsed = z
      .object({ a: z.object({ b: z.number() }) })
      .safeParse({ a: { b: 'secret-value' } });
    if (parsed.success) throw new Error('expected failure');
    const error = badResponse('thing', parsed.error);
    expect(error.code).toBe('GITHUB_BAD_RESPONSE');
    expect(JSON.stringify(error.details)).toContain('a.b');
    expect(JSON.stringify(error.details)).not.toContain('secret-value');
  });
});
