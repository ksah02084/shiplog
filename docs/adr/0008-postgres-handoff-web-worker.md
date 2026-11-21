# 0008 — Postgres `runs` table as the web → worker hand-off

Status: Accepted

## Context
The web app must start analyses but should stay read-mostly, free of GitHub/git/LLM access and of queue infrastructure. Enqueuing a BullMQ job directly from the web after inserting a run row risks lost jobs (DB commit succeeds, Redis enqueue fails) or orphan jobs.

## Decision
- The web inserts a `runs` row with `status = 'queued'` through `@shiplog/db/commands.requestAnalysis` and never talks to Redis.
- A dispatcher loop in the worker claims queued runs with `FOR UPDATE SKIP LOCKED` every 2 s and enqueues BullMQ stage jobs. The same loop re-enqueues `running` runs whose heartbeat is stale.
- Repository metadata (GitHub id, canonical name, size, visibility) is resolved by the worker at the `cloning` stage; duplicate requests for the same repo resolve to `superseded`.

## Consequences
- Postgres is the source of truth for run state; Redis can be flushed without losing runs.
- Up to ~2 s extra latency before a run starts; invisible next to analysis time.
- Validation errors such as "repo not found" or "too large" surface on the progress page within seconds rather than on the form. URL syntax errors are still reported inline by the web.
- The web app's dependency surface stays minimal (Postgres only).
