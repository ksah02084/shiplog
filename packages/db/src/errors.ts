import { AppError } from '@shiplog/core';

// SQLSTATE classes that mean "try again": connection exceptions (08), transaction rollback such as
// deadlocks and serialization failures (40), insufficient resources (53), and operator
// intervention such as shutdown or failover (57P0x). postgres.js adds its own connection codes.
const TRANSIENT_SQLSTATE = /^(?:08|40|53|57P0)/;
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
  'CONNECT_TIMEOUT',
]);

function isTransientCode(code: unknown): boolean {
  return (
    typeof code === 'string' && (TRANSIENT_SQLSTATE.test(code) || TRANSIENT_NETWORK_CODES.has(code))
  );
}

/** True when a driver error (possibly wrapped by drizzle) is worth retrying. */
export function isTransientDbError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth++) {
    if (isTransientCode((current as { code?: unknown }).code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * The database boundary of ADR 0009: a transient driver error becomes a retryable `INTERNAL`
 * `AppError` (cause kept); anything else, including an `AppError`, is returned unchanged.
 */
export function mapDbError(error: unknown): unknown {
  if (error instanceof AppError || !isTransientDbError(error)) return error;
  return new AppError('INTERNAL', 'transient database error', { cause: error, retryable: true });
}
