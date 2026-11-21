# 0010 — Analyze all non-merge commits reachable from HEAD; incremental blame

Status: Accepted (refines the initial design, which used `git log --first-parent --no-merges` and `git blame --line-porcelain`)

## Context
`--first-parent --no-merges` walks only the default branch's first-parent chain and skips merge commits. In repositories that merge PRs with merge commits, every PR's work lives on second parents, so this walk would credit almost nothing to PR authors. It only works for squash- or rebase-merge repositories.

Blame with `--line-porcelain` emits full commit metadata for every line, which is large for big files when only per-commit line counts are needed.

## Decision
- Walk **all non-merge commits reachable from HEAD**: `git log --no-merges -M -C -z --numstat`. Each commit is counted once regardless of merge strategy. `is_first_parent` is recorded (from `git rev-list --first-parent`) for display and diagnostics.
- Incremental scans use `last_analyzed_sha..HEAD`, which is correct for an all-parents walk; force-pushes trigger reconciliation (ARCHITECTURE §6; the reconcile, the capped-history rule and the stored-count repair are decided in [ADR 0013](0013-incremental-refresh-and-identity-merge.md)).
- Blame with `git blame --incremental -w -M -C --ignore-revs-file <sweeps>` and sum line counts per commit. Same attribution semantics as `--line-porcelain`, much smaller output.
- Squash-landing commits are credited to the PR's credited set (METRICS §2.4), so squash merges by a maintainer still credit the PR author.

## Consequences
- Correct credit under merge-commit, squash, and rebase strategies.
- Intermediate commits inside merged branches count toward line metrics; their churn is captured by the churn metric and blame survival, which is why survival and churn are shown next to effective lines.
- Evil-merge content (conflict resolutions in merge commits) is excluded from line metrics and appears as unattributed in blame.
