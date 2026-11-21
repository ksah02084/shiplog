# 0002 — git CLI with streaming parsers instead of a git library

Status: Accepted

## Context
ShipLog needs full-history numstat with rename/copy detection, blame with move/copy detection and ignore-revs, trailers, mailmap-compatible data, and must handle repositories with hundreds of thousands of commits. Candidates: `isomorphic-git` (pure JS), `nodegit` (libgit2 bindings), `simple-git` (CLI wrapper), or spawning `git` directly.

## Decision
Spawn the system `git` (≥ 2.32) via `child_process.spawn` with argument arrays, and parse its machine-readable output (`-z`, custom `--format`, `blame --incremental`) with hand-written streaming parsers exposed as `AsyncIterable`s. No git library dependency.

## Consequences
- Exact git semantics (`-M -C`, `--ignore-revs-file`, `-w`, trailers) that libraries implement partially or slowly.
- Performance and memory are bounded by streaming; no native module builds.
- We own the parsers: they are specified by fixture-repo tests (Task 4) and must be robust to unusual paths (`-z` everywhere).
- Security is our responsibility: no shell, `--end-of-options`, disabled hooks/fsmonitor/file protocol, token via env-injected config (ARCHITECTURE §10).
- The worker host must provide git; startup checks the version.
