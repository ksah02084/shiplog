import { AppError, isAppError } from '@shiplog/core';
import type { ZodError } from 'zod';
import { retryAtAfterReset } from './governor';

const DEFAULT_RETRY_AFTER_SECONDS = 60;

interface GraphqlErrorItem {
  type?: string;
  message?: string;
}

// The fields Octokit's `RequestError` and `GraphqlResponseError` share, read defensively so no
// third-party type escapes this module (CONVENTIONS §4.2).
interface Failure {
  name?: string;
  message?: string;
  status?: number;
  response?: { headers?: Record<string, unknown>; data?: { errors?: unknown } };
  errors?: unknown;
}

function graphqlErrors(failure: Failure): GraphqlErrorItem[] {
  const errors = failure.errors ?? failure.response?.data?.errors;
  return Array.isArray(errors) ? errors.filter((item) => typeof item === 'object' && item) : [];
}

function headerNumber(failure: Failure, name: string): number | null {
  const value = Number(failure.response?.headers?.[name]);
  return Number.isFinite(value) && failure.response?.headers?.[name] !== undefined ? value : null;
}

function describeFailure(error: unknown): Failure {
  return typeof error === 'object' && error !== null ? (error as Failure) : {};
}

function rateLimited(message: string, retryAt: Date, error: unknown, status?: number): AppError {
  return new AppError('GITHUB_RATE_LIMITED', message, {
    cause: error,
    retryAt,
    details: { status },
  });
}

/** Retry time for an exhausted primary limit: the reset time plus slack. */
function primaryRetryAt(failure: Failure, now: Date): Date {
  const resetSeconds = headerNumber(failure, 'x-ratelimit-reset');
  return resetSeconds === null
    ? new Date(now.getTime() + DEFAULT_RETRY_AFTER_SECONDS * 1000)
    : retryAtAfterReset(new Date(resetSeconds * 1000));
}

function isPrimaryExhausted(failure: Failure, errors: GraphqlErrorItem[]): boolean {
  const message = failure.message ?? '';
  return (
    errors.some((item) => item.type === 'RATE_LIMITED') ||
    /graphql rate limit exceeded|api rate limit exceeded/i.test(message) ||
    ((failure.status === 403 || failure.status === 429) &&
      String(failure.response?.headers?.['x-ratelimit-remaining']) === '0')
  );
}

function isSecondary(failure: Failure): boolean {
  const hasRetryAfter = headerNumber(failure, 'retry-after') !== null;
  return (
    /secondary rate|abuse detection/i.test(failure.message ?? '') ||
    (hasRetryAfter && (failure.status === 403 || failure.status === 429))
  );
}

/**
 * Translates anything thrown while talking to GitHub into an `AppError` (ARCHITECTURE §9):
 * 401/403 -> `GITHUB_AUTH`, 404 -> `GITHUB_NOT_FOUND`, rate limits -> `GITHUB_RATE_LIMITED` with
 * `retryAt`, 5xx and network failures -> `GITHUB_UNAVAILABLE`. The original error is kept as
 * `cause` (Octokit redacts the authorization header on its errors); `details` hold only
 * statuses and error types.
 */
export function mapGithubError(error: unknown, now: Date, signal?: AbortSignal): AppError {
  if (isAppError(error)) return error;
  const failure = describeFailure(error);
  if (signal?.aborted || failure.name === 'AbortError') {
    return new AppError('ABORTED', 'github request aborted', { cause: error });
  }

  const errors = graphqlErrors(failure);
  const { status } = failure;
  if (isSecondary(failure)) {
    const seconds = headerNumber(failure, 'retry-after') ?? DEFAULT_RETRY_AFTER_SECONDS;
    return rateLimited(
      'github secondary rate limit',
      new Date(now.getTime() + seconds * 1000),
      error,
      status,
    );
  }
  if (isPrimaryExhausted(failure, errors)) {
    return rateLimited('github rate limit exhausted', primaryRetryAt(failure, now), error, status);
  }
  if (status === 401 || status === 403 || errors.some((item) => item.type === 'FORBIDDEN')) {
    return new AppError('GITHUB_AUTH', `github rejected the credentials (${status ?? 'graphql'})`, {
      cause: error,
      details: { status },
    });
  }
  if (status === 404 || status === 410 || status === 451) {
    return new AppError('GITHUB_NOT_FOUND', `github resource not available (${status})`, {
      cause: error,
      details: { status },
    });
  }
  if (errors.some((item) => item.type === 'NOT_FOUND')) {
    return new AppError('GITHUB_NOT_FOUND', 'github could not resolve a requested node', {
      cause: error,
    });
  }
  // Octokit reports network failures as status 500; no status at all means a transport error.
  const isTransportFailure = status === undefined && errors.length === 0;
  if (isTransportFailure || (status !== undefined && status >= 500)) {
    return new AppError('GITHUB_UNAVAILABLE', `github unavailable (${status ?? 'network'})`, {
      cause: error,
      details: { status },
    });
  }
  return new AppError('GITHUB_BAD_RESPONSE', 'github rejected the request', {
    cause: error,
    details: { status, errorTypes: errors.map((item) => item.type).filter(Boolean) },
  });
}

/** `GITHUB_BAD_RESPONSE` for a response that does not match the expected shape. */
export function badResponse(what: string, error: ZodError): AppError {
  const issues = error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  return new AppError('GITHUB_BAD_RESPONSE', `unexpected github response for ${what}`, {
    cause: error,
    details: { issues },
  });
}
