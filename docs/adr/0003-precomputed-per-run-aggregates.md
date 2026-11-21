# 0003 — Precomputed per-run aggregates with an atomic pointer flip

Status: Accepted

## Context
Every page view must be a fast database read; GitHub, git and LLMs are never called from the web app. Analyses take minutes to hours and can be refreshed while users browse. Readers must never see a mix of old and new results.

## Decision
- Split storage into **base facts** (repo-scoped, incrementally maintained: commits, file changes, PRs, reviews, issues, identities, caches) and **per-run aggregates** (`run_*` tables keyed by `run_id`, written only by the run that owns them, immutable after completion).
- Each run recomputes all aggregates from base facts; aggregates are never patched in place.
- A run becomes visible by a single `UPDATE repos SET current_run_id = …` inside the completion transaction.
- Date ranges are served from weekly rollups (`run_person_weekly`, `run_area_person_weekly`) plus small base tables joined through run-scoped tables.
- Retention keeps the newest `RUN_RETENTION` runs per repo.

## Consequences
- Reads are simple indexed lookups; pages are consistent because they resolve the run id once.
- Storage grows per run (bounded by retention); recomputation costs minutes for very large repos, which is acceptable and keeps logic deterministic and testable (golden files).
- Read queries touching base facts must join through run-scoped tables to avoid seeing data ingested by an in-progress run (ARCHITECTURE §5).
- Incremental refresh saves cost in ingestion, blame and LLM calls, not in aggregation.
