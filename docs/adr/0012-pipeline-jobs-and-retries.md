# 0012 — Pipeline job ids, the `superseded` outcome and retry semantics

Status: Accepted (refines ADR 0008 and ARCHITECTURE §4.2-§4.3)

## Context
Implementing the stage pipeline on BullMQ showed three places where the first design needs fixing: BullMQ rejects `:` in custom job ids, `cloning` can end a run without failing it, and "retries with backoff" needs exact rules so a flaky dependency neither fails runs early nor retries them forever.

## Decision
- **Job ids** are `<runId>__<stage>` (double underscore). Job names keep the `pipeline:<runId>:<stage>` form. Jobs are removed on completion and failure, because Postgres is the record of a run and a finished job must not block re-enqueueing its id.
- **`superseded` outcome**: a stage may return `{ status: 'superseded', duplicateOfRunId }`. Only `cloning` does: the run is already marked `superseded` (with `duplicate_of_run_id`), its running stage is recorded as `skipped`, and no next stage is enqueued.
- **Retries**, decided by the stage wrapper:
  - Each stage has 5 attempts with exponential backoff; the base is 10 s, and 60 s for `GITHUB_UNAVAILABLE` so a short GitHub incident is survived.
  - A retryable error with `retryAt` (rate limits) moves the job to delayed until `retryAt`. It does not consume an attempt and does not count against the 5.
  - `CLONE_TIMEOUT` is retryable once: the second attempt is final (ARCHITECTURE §11).
  - Transient database errors (SQLSTATE classes 08, 40, 53 and 57P0x, connection resets and timeouts) are mapped at the `@shiplog/db` boundary to a retryable `INTERNAL` error; every other `INTERNAL` error is final.
  - A shutdown aborts the stage and delays its job by 1 s; the stage stays `running` and resumes after the next start.
- **Poison runs**: when the dispatcher finds a stalled run (stale heartbeat, no live job) whose current stage already started 8 times, it fails the run with `INTERNAL` and the safe message instead of re-enqueueing it. Rate-limit resumes count as starts.

## Consequences
- Operators see queue ids that differ from the earlier docs, and tooling must not parse them for `:`.
- A run that crashes the process in a loop ends `failed` instead of consuming the worker forever, at the cost of failing a run that legitimately waited through more than 8 rate-limit windows in one stage.
- The retry rules live in one place (`apps/worker/src/pipeline/run-stage.ts` and `queue.ts`) and are covered by pipeline tests.
