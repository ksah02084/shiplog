# 0009 — Throw a typed `AppError`; no internal Result type

Status: Accepted

## Context
Implementers need one consistent error style. Options: return `Result<T, E>` values everywhere, or throw typed exceptions. The runtimes we sit on (BullMQ retries, Next.js error boundaries and `notFound()`, Octokit, LLM SDKs, Drizzle) are exception-based.

## Decision
- Throw a single class, `AppError`, with a `code` from a closed union, a `retryable` flag (default per code), optional `retryAt`, `details` and `cause` (CONVENTIONS §4).
- Absence is `null`, not an error. Expected non-error variants are discriminated unions in return types.
- Third-party errors are wrapped at adapter boundaries; nothing else escapes a package.
- Result-shaped objects appear only at serialization boundaries (server action responses, status JSON).

## Consequences
- Less wrapping code and natural integration with BullMQ retry/`UnrecoverableError` and Next.js boundaries.
- Error handling paths are visible through codes; tests assert on `code`, not messages.
- Callers must not swallow errors; lint and review enforce explicit `catch` purposes.
