# Architecture Decision Records

Format: Context / Decision / Consequences. Status is one of `Accepted`, `Superseded by NNNN`, `Deprecated`. New ADRs take the next number; superseded ADRs are marked, never deleted.

| # | Title | Status |
|---|---|---|
| [0001](0001-typescript-monorepo.md) | TypeScript monorepo with pnpm workspaces and Turborepo | Accepted |
| [0002](0002-git-cli-over-libraries.md) | git CLI with streaming parsers instead of a git library | Accepted |
| [0003](0003-precomputed-per-run-aggregates.md) | Precomputed per-run aggregates with an atomic pointer flip | Accepted |
| [0004](0004-provider-agnostic-llm-layer.md) | Provider-agnostic LLM layer (Anthropic or Gemini, optional) | Accepted |
| [0005](0005-no-composite-impact-score.md) | No composite impact score; six evidence-backed dimensions | Accepted |
| [0006](0006-chart-library-echarts.md) | ECharts as the single chart library | Accepted |
| [0007](0007-biome-lint-format.md) | Biome for linting and formatting | Accepted |
| [0008](0008-postgres-handoff-web-worker.md) | Postgres `runs` table as the web → worker hand-off | Accepted |
| [0009](0009-typed-errors-throw.md) | Throw a typed `AppError`; no internal Result type | Accepted |
| [0010](0010-history-scope-non-merge-commits.md) | Analyze all non-merge commits reachable from HEAD; incremental blame | Accepted |
| [0011](0011-keyed-email-hashing.md) | Keyed (HMAC) email hashing | Accepted |
| [0012](0012-pipeline-jobs-and-retries.md) | Pipeline job ids, the `superseded` outcome and retry semantics | Accepted |
| [0013](0013-incremental-refresh-and-identity-merge.md) | Incremental refresh, reclassification in place and the unlinked-to-linked identity merge | Accepted |
