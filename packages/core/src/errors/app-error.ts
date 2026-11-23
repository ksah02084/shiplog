import { ERROR_DEFAULTS, type ErrorCode, USER_MESSAGES } from './codes';

export interface AppErrorOptions {
  cause?: unknown;
  retryable?: boolean;
  retryAt?: Date;
  details?: Record<string, unknown>;
}

/** The single error type thrown across the codebase (ADR 0009). */
export class AppError extends Error {
  readonly code: ErrorCode;
  /** Defaults from `ERROR_DEFAULTS[code]`. */
  readonly retryable: boolean;
  /** Earliest time a retry makes sense (rate limits). */
  readonly retryAt?: Date;
  /** Safe to log; never secrets or emails. */
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: ErrorCode, message: string, opts: AppErrorOptions = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'AppError';
    this.code = code;
    this.retryable = opts.retryable ?? ERROR_DEFAULTS[code].retryable;
    this.retryAt = opts.retryAt;
    this.details = opts.details === undefined ? undefined : Object.freeze({ ...opts.details });
  }
}

/** True for an `AppError`, optionally with a specific code. */
export function isAppError(e: unknown, code?: ErrorCode): e is AppError {
  return e instanceof AppError && (code === undefined || e.code === code);
}

/** Returns `AppError`s untouched and wraps anything else as `INTERNAL`, keeping the cause. */
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const message = e instanceof Error ? e.message : 'unknown error';
  return new AppError('INTERNAL', message, { cause: e });
}

/** Safe, user-facing copy for an error code. */
export function userMessage(code: ErrorCode): string {
  return USER_MESSAGES[code];
}
