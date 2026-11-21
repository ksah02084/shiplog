# ShipLog Architecture

> Status: accepted baseline for MVP (tasks 1–16). Changes to anything in this document require an ADR in `docs/adr/`.
> Companion docs: [DATA_MODEL](DATA_MODEL.md) · [METRICS](METRICS.md) · [CONVENTIONS](CONVENTIONS.md) · [UI](UI.md) · [ROADMAP](ROADMAP.md) · [ADRs](adr/README.md)

ShipLog is private software. All rights reserved by its owner; no open-source license applies.

---

## 1. What the system does

A user pastes a GitHub repository URL. ShipLog ingests the repository **once**, analyzes it, stores the results in Postgres, and serves a dashboard that answers:

| Question | Where it is answered |
|---|---|
| Who contributed? | People list, identity resolution |
| How much? (honest, not raw LOC) | [METRICS](METRICS.md) line, delivery and review metrics |
| What did each person build? | Areas (module tree) + PR summaries + feature clusters |
| What was their impact? | Six evidence-backed impact dimensions, no composite score |

Invariants (non-negotiable):

1. **Every page view is a database read.** The web app never calls GitHub, git, or an LLM.
2. **Readers never see half-computed data.** Per-run aggregates become visible only via an atomic `repos.current_run_id` flip.
3. **Every number is explainable.** Each metric has a definition in METRICS.md and a "How is this computed" drawer in the UI.
4. **Every generated claim cites PRs the person actually authored or co-authored.** Uncited or mis-cited claims are dropped, not shown.
5. **The app works fully with no LLM key.** Summary features are disabled, nothing else changes.

---

## 2. System diagram

```
                       ┌───────────────────────────────────────────────┐
  Browser ──HTTP──────▶│ apps/web  (Next.js App Router, RSC)           │
                       │  pages ─▶ @shiplog/db/read   (SELECT only)    │
                       │  server action ─▶ @shiplog/db/commands         │
                       │      requestAnalysis(): INSERT runs(queued)   │
                       │  /api/runs/:id ─▶ status JSON (polled)         │
                       └───────────────┬───────────────────────────────┘
                                       │ (Postgres is the only hand-off)
                                       ▼
                       ┌───────────────────────────────────────────────┐
                       │ Postgres 18                                   │
                       │  base facts (repo-scoped, incremental)        │
                       │  per-run aggregates (run_*, immutable)        │
                       │  repos.current_run_id ── atomic pointer       │
                       └───────────────▲───────────────────────────────┘
                                       │ read/write via @shiplog/db/write
                       ┌───────────────┴───────────────────────────────┐
                       │ apps/worker                                    │
                       │  dispatcher: claims queued runs ─▶ BullMQ      │
                       │  pipeline processor: one job per stage         │◀──▶ Redis 8 (BullMQ)
                       │   ├─ @shiplog/git    ─▶ git CLI (child procs)  │──▶ DATA_DIR/repos/<id>.git
                       │   ├─ @shiplog/github ─▶ GitHub GraphQL/REST    │──▶ api.github.com
                       │   ├─ @shiplog/llm    ─▶ Anthropic | Gemini     │──▶ provider API (optional)
                       │   └─ @shiplog/core   (pure domain logic)       │
                       └───────────────────────────────────────────────┘
```

---

## 3. Package map

pnpm 10 workspaces + Turborepo. TypeScript (strict, ESM) everywhere. Node ≥ 22.

| Package | Kind | Responsibility | May depend on (internal) | Notable external deps |
|---|---|---|---|---|
| `@shiplog/core` | pure library | Domain types, error codes, repo URL parsing, file classification, identity rules, sweep detection, churn, bus factor, module tree, metric formulas, metric definitions registry, date/week math | — | `zod`, `picomatch` |
| `@shiplog/config` | library | Validated env loading per app (`loadWebConfig`, `loadWorkerConfig`), LLM provider selection | core | `zod` |
| `@shiplog/db` | adapter | Drizzle schema, migrations, client factory, **read** queries, **write** repositories, **commands** (web-allowed mutations), testing helpers + seed | core | `drizzle-orm`, `drizzle-kit`, `postgres` |
| `@shiplog/git` | adapter | git CLI runner (spawn), clone/fetch, streaming log/numstat parser, ls-tree, cat-file, blame runner/parser, fixture-repo builder | core | — (node built-ins only) |
| `@shiplog/github` | adapter | Octokit client factory, rate governor, GraphQL queries for PRs/reviews/issues, email→user resolution, ETag cache | core | `@octokit/core` (its built-in GraphQL client is used), `@octokit/plugin-throttling`, `@octokit/plugin-retry`, `bottleneck` (per-client concurrency limiter), `zod` |
| `@shiplog/llm` | adapter | `LlmProvider` interface, Anthropic + Gemini adapters, versioned prompts, output schemas, citation validator | core | `@anthropic-ai/sdk`, `@google/genai`, `zod` |
| `apps/worker` | app (composition root) | Dispatcher, BullMQ processors, pipeline stages, run lifecycle, maintenance (GC, scheduled refresh), CLI | all packages | `bullmq`, `pino` |
| `apps/web` | app (composition root) | Next.js UI, server actions, status route, OG images | core, config, db (`/read`, `/commands` only) | `next`, `react`, `tailwindcss`, shadcn/ui (copied source), `echarts`, `cmdk`, `pino` |

`@shiplog/db` exposes subpath exports; nothing else is importable:

| Subpath | Contents | Allowed importers |
|---|---|---|
| `@shiplog/db` | `createDb(url)`, `Db` type, `closeDb` | web, worker |
| `@shiplog/db/schema` | Drizzle tables (for types and migrations) | db internals, worker (types only) |
| `@shiplog/db/read` | Read-only query functions returning view-model DTOs | web, worker (for status/reuse) |
| `@shiplog/db/commands` | `requestAnalysis()` only | web |
| `@shiplog/db/write` | Upserts, per-run writes, run lifecycle, `flipCurrentRun()` | worker |
| `@shiplog/db/testing` | `resetDb()`, `seedDemo()`, factories | tests only |

### 3.1 Dependency rules

```
                core  (pure: no IO)
              ▲  ▲  ▲  ▲  ▲
     config ──┘  │  │  │  └── llm
          db ────┘  │  └───── github
                   git
   apps/worker ──▶ { core, config, db/*, git, github, llm }
   apps/web    ──▶ { core, config, db, db/read, db/commands }
```

| Rule | Enforcement |
|---|---|
| R1. `core` is pure: no `node:fs`, `node:child_process`, `node:net`, `node:http(s)`, no `process.env`, no `Date.now()`/`new Date()` without an argument (time is passed in). `node:crypto` is allowed **only** for hashing. | Biome `noRestrictedImports` override on `packages/core/**`; code review |
| R2. Adapters (`db`, `git`, `github`, `llm`) depend on `core` only — never on each other. | `package.json` deps (pnpm strict isolation) + Biome override |
| R3. Packages never read `process.env`. Config is loaded once in an app entry point and passed down as typed values. | Biome `noProcessEnv` on `packages/**` (except `packages/config`) |
| R4. Apps compose. Only apps instantiate clients (db, Redis, Octokit, LLM SDKs, loggers). | Code review; factories take config params |
| R5. `apps/web` reads **only** through `@shiplog/db/read` and writes **only** through `@shiplog/db/commands`. It never imports `git`, `github`, `llm`, `db/write`, `db/schema`, `bullmq`, `drizzle-orm`. | Biome override on `apps/web/**`; not declared in web `package.json` |
| R6. No cyclic imports between packages; inside a package, folders depend downward only (see CONVENTIONS §2). | Turborepo graph + review |
| R7. Each package exposes a single public surface (`src/index.ts`, or declared subpath entry files). Deep imports (`@shiplog/git/src/...`) are forbidden. Declared entries beyond the root: `@shiplog/db/{read,commands,write,schema,worker,testing}` and `@shiplog/core/client`, a browser-safe subset of core (`parseRepoUrl`, `isRangeParam`, `parseRange`, `userMessage`, warning copy, `METRIC_REGISTRY`, their types) that client components import instead of the root barrel; a web test walks its import graph and fails on any `node:*` import. | `exports` map in `package.json`; `apps/web/lib/core-client.test.ts` |

---

## 4. Run lifecycle and pipeline

### 4.1 Request → run

1. User submits URL. The web server action calls `parseRepoUrl()` (core) → `{ owner, name }` or throws `INVALID_REPO_URL` (rendered inline).
2. `commands.requestAnalysis(db, { owner, name, now })` in one transaction:
   - If a run for this repo/name is `queued` or `running` → return it (`existing_active`).
   - If the repo's last `ready|partial` run finished < `REFRESH_COOLDOWN_MINUTES` ago → return it (`cooldown`).
   - If the number of active runs ≥ `MAX_ACTIVE_RUNS` → throw `CAPACITY_EXCEEDED`.
   - Else insert `runs(status='queued', requested_owner, requested_name, kind=…)` → `created`.
   - Uniqueness is guaranteed by partial unique indexes (see DATA_MODEL `runs`), not by the check alone.
3. Web redirects to `/r/:owner/:repo/analyzing?run=<id>` (or to the dashboard on `cooldown`).
4. **Dispatcher** (worker, every 2 s): `SELECT … FROM runs WHERE status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 10`, sets `status='running', stage='cloning'`, enqueues BullMQ job `pipeline:<runId>:cloning`. Postgres is the outbox: a Redis loss never loses a run (see ADR 0008).
5. Dispatcher also recovers stuck runs: `running` with `heartbeat_at` older than 10 min and no live BullMQ job → re-enqueue the current stage.

### 4.2 Stages

Each stage is an idempotent job on queue `pipeline` with jobId `<runId>__<stage>` (BullMQ rejects `:` in custom ids). On success the stage wrapper persists progress and enqueues the next stage. Each stage retries independently (5 attempts, exponential backoff from 10 s).

| # | Stage | Does | Writes | Incremental behavior |
|---|---|---|---|---|
| 1 | `cloning` | Resolve repo metadata via GitHub REST (id, canonical owner/name, default branch, visibility, size) with ETag; enforce caps & private-repo policy; resolve duplicates (rename → same repo id); `git clone --bare --single-branch --no-tags` or `git fetch`, then `git commit-graph write --reachable --changed-paths` (speeds up blame; a failure only warns) | `repos`, `repo_names`, `runs.repo_id/head_sha` | Fetch only |
| 2 | `scanning_history` | Stream `git log` (non-merge commits reachable from HEAD) with numstat; classify paths; detect sweeps; detect reverts; read `.mailmap`, `.gitattributes`, `.git-blame-ignore-revs` at HEAD | `commits`, `commit_authors`, `file_changes`, `blob_stats` | `last_analyzed_sha..HEAD`; reconcile on force-push (§6) |
| 3 | `resolving_identities` | Build alias set; apply mailmap, noreply parsing, global email cache, batched GitHub commit-author lookup; union into people; flag bots | `people`, `person_aliases`, `email_resolutions` | Only new emails |
| 4 | `fetching_github` | PRs (+reviews, labels, linked issues, first response), merged-PR files and commits, linked issues | `pull_requests`, `pr_reviews`, `pr_files`, `pr_commits`, `pr_issue_links`, `issues` | `updatedAt` cursors |
| 5 | `aggregating` | HEAD snapshot (`ls-tree`, line counts), path lineage, area/module tree, PR credits & kinds, person/area/weekly stats, churn, deterministic feature clusters (fallback names) | `run_files`, `run_areas`, `run_prs`, `run_pr_credits`, `run_person_stats`, `run_person_weekly`, `run_area_person_stats`, `run_area_person_weekly`, `run_repo_stats`, `run_feature_clusters` | Always full recompute from base facts (fast, deterministic) |
| 6 | `analyzing_ownership` | Blame counted files at HEAD (cached per blob), surviving lines, footprint, bus factor, knowledge risk | `blame_files`, `blame_segments`, updates `run_person_stats`, `run_person_weekly`, `run_area_person_stats`, `run_areas` | Re-blame only changed blobs |
| 7 | `summarizing` | PR summaries (fast tier), feature clusters (+ names, smart tier), person narratives (smart tier) + citation validation. `skipped` when no LLM key | `pr_summaries`, `llm_cache`, `run_prs.kind` (LLM fallback), `run_feature_clusters`, `run_person_narratives` | Only new/changed `input_hash` |
| — | complete | Transaction: `runs.status = ready | partial`, `repos.current_run_id = run.id`, `repos.last_analyzed_sha`, cursors | `runs`, `repos` | — |

Run `status`: `queued → running → ready | partial | failed | superseded`. Run `stage` (while running): the table above.

- `partial`: all required stages done, but one or more optional parts degraded (e.g. summarizing failed, issues disabled, history truncated by `MAX_COMMITS`, ownership sampled). The `summaries_disabled` warning only records that no provider is configured; it does not make a run `partial` and the UI does not list it. Warnings are stored in `runs.warnings` and shown in the UI. `partial` runs **are** flipped live.
- `failed`: a required stage exhausted retries or hit a non-retryable error. The previous `current_run_id` stays live.
- `superseded`: at `cloning`, the resolved repo id already has another active run (e.g. user typed an old name). The run records `duplicate_of_run_id`; the progress page follows it.
- Required stages: 1–6. Optional: 7 (and the GitHub issue sub-step of 4).

### 4.3 Stage contract (worker)

```ts
type StageName =
  | 'cloning' | 'scanning_history' | 'resolving_identities' | 'fetching_github'
  | 'aggregating' | 'analyzing_ownership' | 'summarizing';

interface StageContext {
  run: RunRecord;              // fresh row at stage start
  repo: RepoRecord | null;     // null only during `cloning` before resolution
  deps: WorkerDeps;            // db, git, github, llm | null, logger, clock, config
  log: Logger;                 // child logger with runId, repoId, stage
  progress(p: { done: number; total: number | null; label: string }): Promise<void>; // throttled to 1 write/s; also heartbeat
  signal: AbortSignal;         // aborted on shutdown / job timeout
}

type StageOutcome =
  | { status: 'done' }
  | { status: 'skipped'; reason: string }
  | { status: 'degraded'; warnings: RunWarning[] }
  | { status: 'superseded'; duplicateOfRunId: string }; // `cloning` only; the run is already marked

type StageFn = (ctx: StageContext) => Promise<StageOutcome>;
```

Wrapper (`run-stage.ts`) responsibilities, so stages contain only domain work: set `stage`/`stage_started_at`, write `run_events`, map errors (§9), handle `GITHUB_RATE_LIMITED` by moving the job to delayed until `retryAt` (`runs.waiting_until` set, UI shows "Waiting for GitHub rate limit"), enqueue next stage, complete the run after the last stage.

Idempotency rules:
- Base-fact writes are upserts on natural keys (`ON CONFLICT DO UPDATE/NOTHING`).
- Per-run writes for a stage first `DELETE … WHERE run_id = $1` for the tables that stage owns, then insert, in one transaction per table batch. Re-running a stage yields identical rows.
- External side effects (LLM calls) are cached by key before being considered done.

---

## 5. Data flow

```
git clone ─▶ git log -z --numstat ─▶ parseLog (AsyncIterable<RawCommit>)
                                      │ classify(path) · detectSweep(commit) · parseTrailers
                                      ▼
                         commits / commit_authors / file_changes  (raw emails → HMAC; raw emails never stored)
GitHub GraphQL ─▶ PRs, reviews, files, commits, linked issues ─▶ pull_requests / pr_* / issues
identity rules (core) + GitHub lookups ─▶ people / person_aliases
                                      ▼
aggregating: stream base facts ordered by (path, time) ─▶ pure core reducers ─▶ run_* tables
ownership:   git blame --incremental per HEAD blob ─▶ blame cache ─▶ surviving lines ─▶ run_* updates
summarizing: PR inputs ─▶ LlmProvider (fast) ─▶ pr_summaries ─▶ clusters/narratives (smart) ─▶ validator ─▶ run_*
complete:    repos.current_run_id := run.id   (single UPDATE inside the completion transaction)
web:         repos.current_run_id ─▶ run_* + base facts joined through run-scoped tables
```

Read-consistency rule: base-fact tables mutate while a new run is in progress. Every read query that touches base facts (`pull_requests`, `pr_reviews`, `pr_files`, `issues`) must join through a run-scoped table (`run_prs`, `run_pr_credits`) or bound by `runs.github_synced_at`, so a reader on run N never sees rows ingested for run N+1.

---

## 6. Incremental refresh

The decisions below (in-process scheduler, set-difference reconcile, capped histories, reclassification in place, the identity merge model) are recorded in [ADR 0013](adr/0013-incremental-refresh-and-identity-merge.md).

Triggered by the dashboard "Refresh" button (subject to cooldown), by the optional scheduler (`REFRESH_INTERVAL_HOURS`, default `0` = off; an in-process loop of the worker, `maintenance/scheduled-refresh.ts`, that calls `requestAnalysis` for repositories whose live run is older than the interval and that have had no run (of any outcome) requested within it, so a failing repository is retried once per interval, and cooldown and `MAX_ACTIVE_RUNS` apply; private repositories only when `ALLOW_PRIVATE_REPOS`), or by the operator CLI (`run:full` forces a full run). `runs.kind = 'incremental'` and `base_run_id` is the live run when the repository has a live run and `last_analyzed_sha`; otherwise `full`. A full run ignores every stored cursor and rescans everything. An incremental run falls back to a full scan of the history by itself when the stored facts cannot be built on (capped history, unknown versions). In every mode the stored facts equal what a full scan of HEAD would write; `apps/worker/test/equivalence.int.test.ts` checks that for every fixture scenario.

| Concern | Strategy |
|---|---|
| History | If HEAD did not move and nothing that classifies changed: nothing is read. If `git merge-base --is-ancestor <last_analyzed_sha> HEAD`: scan `last_analyzed_sha..HEAD`. Otherwise (force-push) **reconcile**: the shas of `git rev-list --no-merges HEAD` are compared with the stored commits; stored commits not reachable are deleted (cascades to `commit_authors`, `file_changes`), missing ones are scanned via `git log --no-walk --stdin`, `runs.from_sha` is the merge-base, and the `blame_files` rows that have segments pointing to commits HEAD no longer reaches are deleted (cascading to all their segments, so a file is re-blamed whole rather than reused with missing lines; deleting only the segments would leave an `ok` file with too few lines). Only blame segments whose commit is not stored are examined, and `git rev-list --stdin ^HEAD` decides which of those are unreachable (a merge commit is never stored and may own lines). Warning `history_rewritten` recorded. After an increment the stored commit count must equal `git rev-list --count --no-merges HEAD`; if it does not (a failed run, a raised `MAX_COMMITS`, edited rows) the same reconcile repairs it. A history over `MAX_COMMITS` is always scanned in full, because the newest-N window moves with every commit. `is_first_parent` is synchronized to the first-parent chain by set difference and revert links are derived again from the whole history, since a new merge can move the chain and a new commit can make an abbreviated revert target ambiguous. |
| Classification changes | **Decision: reclassify stored facts in place, no git rescan.** File classes, outlier flags and sweep verdicts depend on HEAD only through `.gitattributes`, the HEAD generated-marker/binary paths, and `.git-blame-ignore-revs`, and on the rule versions; `core` recomputes them from the stored path, numstat and subject with the same code a scan uses (`reclassifyCommit`), so a reclassified row equals a scanned one. `repos.classifier_version`, `sweep_version` or `gitattributes_hash` different from current: every commit is reclassified before aggregation. Only `blame_ignore_hash` different: the commits the new list names plus those that were sweeps through the old one. Only `classify_paths_hash` (sha256 of the HEAD generated-marker and binary paths) different: the commits with a file at a path in the new set or with a `generated`/`binary` change. Only rows that change are written. `mailmap_hash` is recorded; the mailmap is applied by `resolving_identities`, which rebuilds the alias set from history on every run. |
| Identities | Only emails with no unexpired `email_resolutions` row are looked up; `not_found` results expire after 30 days, `resolved` after 180. The alias set is rebuilt from history every run (raw emails are never stored) and replaces the repository's `person_aliases`. **Unlinked-to-linked upgrade:** a linked person lists the keys (`absorbsUnlinkedKeys`: the HMACs of their emails and group keys) of unlinked people they used to be. When no `people` row has the GitHub id and exactly one live unlinked row matches, that row is *promoted* in place (`github_user_id` set, `unlinked_key` cleared, same id, so every alias, run and `~<id>` link stays valid). Otherwise the matching rows are *merged*: `person_aliases` of every repository are repointed to the linked person and `people.merged_into_person_id` is set. Both run in the identity write transaction under the identity advisory lock, in GitHub id order, and a repeat changes nothing. A merged person's `~<id>` slug redirects (308) to the end of its `merged_into_person_id` chain (at most 16 links; a loop is "no such person") when that person is in the run, and old runs keep rendering the merged person; global search and `/u/` never offer merged rows. A merged row is deleted by the GC after each completed run once no alias, merged row, run (`run_person_stats`, `run_pr_credits`) or pull request refers to it. An unlinked key that reappears revives its merged row. |
| PRs | GraphQL `pullRequests(orderBy: UPDATED_AT DESC)` until `updatedAt < repos.prs_cursor − 10 min` overlap (`PR_CURSOR_OVERLAP_MS`). Updated PRs are fully re-fetched (reviews, files, commits) and upserted. The cursor only moves when a run completes, so a retry or a failed run re-reads from the same place. Repository metadata goes through the ETag cache, so an unchanged repository answers 304 (no quota): an unchanged refresh costs one metadata request and one page of pull requests. |
| Issues | Only issues linked from fetched PRs are (re)fetched. |
| Aggregates | Recomputed fully per run from base facts (deterministic; minutes even for large repos). Never patched in place. |
| Blame | After a force-push, rows with dangling segments are deleted (see History). `blame_files` keyed by `(repo_id, path, blob_sha, blame_version)`; only HEAD files with no reusable cache row are blamed (`ok`, `skipped`, and `timeout` unless `BLAME_FILE_TIMEOUT_MS` has grown). `blame_version` hashes the blame flags, `SWEEP_VERSION`, `CLASSIFIER_VERSION`, HEAD's `.gitattributes` hash and HEAD's `.git-blame-ignore-revs`, not the full sweep set (which still goes into the ignore-revs file given to blame). |
| LLM | Cache keyed by `(subject, prompt_version, model, input_hash)`; only new/changed inputs call the provider. |
| Retention | After a run completes, a GC job deletes runs beyond `RUN_RETENTION` (default 2: current + previous) per repo; per-run tables cascade. Then merged people that nothing references are deleted (see Identities). |

---

## 7. GitHub access and rate-limit strategy

- Single server-side `GITHUB_TOKEN` (fine-grained or classic PAT). No end-user login in MVP. Works for public repos and, when `ALLOW_PRIVATE_REPOS=true`, the token owner's private repos.
- Octokit with `@octokit/plugin-throttling` (primary + secondary limits) and `@octokit/plugin-retry` (5xx, network).
- **Rate governor** (`@shiplog/github/governor`): tracks REST `x-ratelimit-*` headers and GraphQL `rateLimit { cost remaining resetAt }` (requested in every query). Before each call, if `remaining − estimatedCost < GITHUB_RATE_RESERVE`, throws `AppError('GITHUB_RATE_LIMITED', { retryAt: resetAt + 5s })`. The stage wrapper delays the job (no busy waiting, no worker slot held).
- Secondary limits (`retry-after`, abuse detection): throttling plugin waits up to 60 s once; beyond that, delayed job.
- Concurrency: max 2 concurrent GitHub requests per process (secondary-limit safety).
- **Batching**:
  - PR list: GraphQL, 25 PRs/page with reviews(50), labels(100), closingIssuesReferences(50), comments(50), timeline-free. Reviews and comments page further through `node(id)` only when `hasNextPage` (comments only until the first non-author, non-bot responder is known).
  - Merged PR details: `nodes(ids: [...])` 20 at a time with files(100) and commits(100) (`oid`, `messageHeadline`, git `author { user { databaseId } }`; no per-commit `authors` connection, which would cost one connection request per commit); nested pagination only when `hasNextPage`.
  - Issues: `nodes(ids)` 50 at a time.
  - Measured cost (`rateLimit(dryRun: true)`): about 1 point per page for every query above. `totalCount`-only fields are free, and the cost formula counts connections, not nodes.
  - Email→user: one GraphQL query resolves up to 50 sample commits via aliased `object(oid:)` fields returning `Commit.author { user { databaseId login name avatarUrl __typename } }` (the git author, never a co-author). App bots (`name[bot]`) cannot be looked up by login; they resolve through core's name and noreply rules.
- **ETags**: REST conditional requests (`If-None-Match`) for repo metadata; stored in `http_etags`; 304 responses do not consume quota.
- Caps: `MAX_PRS` (most recent by `updatedAt`), warning `prs_truncated` when hit.

---

## 8. LLM provider abstraction

Provider-agnostic by requirement (ADR 0004). Works with **either** an Anthropic key **or** a Gemini key; with neither, the `summarizing` stage returns `skipped` and the UI hides generated content.

### 8.1 Selection

| `LLM_PROVIDER` | Keys present | Result |
|---|---|---|
| unset | `ANTHROPIC_API_KEY` only | anthropic |
| unset | `GEMINI_API_KEY` only | gemini |
| unset | both | anthropic (logged at startup) |
| unset | none | disabled |
| `anthropic` / `gemini` | matching key missing | startup fails (`CONFIG_INVALID`) |

Models: two tiers. `fast` (per-PR summaries) and `smart` (person narratives, cluster naming). Overrides: `LLM_FAST_MODEL`, `LLM_SMART_MODEL`.

| Provider | fast default | smart default |
|---|---|---|
| anthropic | `claude-haiku-5-5` | `claude-sonnet-5-5` |
| gemini | `gemini-4-hydrogen` | `gemini-4-neon` |

Gemini ids were verified on 2026-11-19 against Google's model list, changelog and pricing page: `gemini-4-hydrogen` (GA 2026-11-12, $1.50/$7.50 per 1M tokens) is the Flash-class model Google gives migration guidance to from `gemini-3.8-flash`; `gemini-4-neon` (GA 2026-11-18, $3/$15, paid tier only) is the cheapest standing-price GA model Google positions as frontier reasoning, because `gemini-4-argon` and `gemini-4-carbon` go to $4/$20 on 2026-12-01. Google no longer lists a stable Pro-labelled text model. Override either tier with the env vars (ADR 0004, "Defaults").

### 8.2 Interface

```ts
// packages/llm/src/provider.ts
import type { z } from 'zod';

export type LlmProviderName = 'anthropic' | 'gemini';
export type LlmTier = 'fast' | 'smart';

export interface GenerateObjectRequest<T> {
  tier: LlmTier;
  system: string;                 // trusted instructions (from a versioned prompt)
  input: string;                  // untrusted content, already wrapped in delimiters by the prompt builder
  schema: z.ZodType<T>;           // output contract; converted to JSON Schema for the provider
  schemaName: string;             // e.g. 'pr_summary_v1'; error details only
  maxOutputTokens: number;
  effort: 'low' | 'medium';       // cost knob: Anthropic output_config.effort, Gemini thinkingLevel
  signal?: AbortSignal;
}

export interface GenerateObjectResult<T> {
  value: T;                       // already Zod-validated
  provider: LlmProviderName;
  model: string;                  // model id requested for the tier
  usage: { inputTokens: number; outputTokens: number };
}

export interface LlmProvider {
  readonly name: LlmProviderName;
  modelFor(tier: LlmTier): string;
  generateObject<T>(req: GenerateObjectRequest<T>): Promise<GenerateObjectResult<T>>;
}

// packages/llm/src/select.ts: the config's resolved provider settings; null = disabled
export function createLlmProvider(cfg: LlmProviderConfig | null): LlmProvider | null;
```

There is no `temperature` option: Anthropic's current models reject sampling parameters, and the schema-constrained output makes it unnecessary.

Adapter rules:
- Use the provider's native JSON-schema-constrained output: Anthropic `output_config.format = { type: 'json_schema' }`, Gemini `responseMimeType: 'application/json'` + `responseJsonSchema`. The verified API facts are recorded in each adapter's header comment.
- Always validate with Zod after parsing. On failure: one repair retry including the validation error; then throw `LLM_INVALID_OUTPUT` (non-retryable for that item; item stored with `status='invalid'`).
- Map SDK errors to `AppError` codes by typed error class or HTTP status: `LLM_RATE_LIMITED` (retryable, `retryAt` from `retry-after` / Google `RetryInfo`, default 30 s), `LLM_UNAVAILABLE` (retryable: 5xx, overloaded, network, timeout), `LLM_REFUSED` (Anthropic `stop_reason: refusal`; Gemini block reason or SAFETY-type finish reason), `LLM_AUTH` (401, 402 billing, 403 and an invalid key; non-retryable, disables summarizing for the run with warning `llm_auth_failed`), `LLM_MODEL_UNAVAILABLE` (404, a model the provider or organization does not have; stops that tier only, warning `llm_model_unavailable`), `LLM_BAD_REQUEST` (400, 413, 422 and a `max_tokens` / `MAX_TOKENS` stop: the request, not the model's output, was the problem; never cached) and `LLM_INVALID_OUTPUT` (only a schema failure after the repair retry; the only failure stored as `status='invalid'`). Retries and backoff belong to the pipeline: both SDK clients are created without SDK retries.
- No tools, no web access, no function execution, no streaming required.
- Thinking tokens count against the output limit on both providers, so each adapter adds a headroom (2,048 tokens at `low`, 4,096 at `medium`) to the caller's `maxOutputTokens`. `servedModel` reports the model that answered (Anthropic `response.model` and the `fallback_message` entry of `usage.iterations`; Gemini `modelVersion`); the cache key always uses the requested model.
- Anthropic server-side fallback (`fallbacks: 'default'` with beta `server-side-fallback-2026-07-01`) is sent only for models on the adapter's allowlist (Sonnet 5.5, Opus 5.x, Fable, Mythos), never by tier.
- Adapter tests use recorded fixtures with an injected fetch/SDK client; no network in CI.

### 8.3 Prompts, caching, untrusted input

- Prompts live in `packages/llm/src/prompts/<name>.v<N>.ts`, exporting `{ id, version, system, buildInput(data), schema, maxOutputTokens }`. `prompt_version = '<id>@<N>'`. Any change to system text, input builder, or schema bumps `N`.
- `input_hash = sha256(prompt_version + canonical JSON of the built input)`.
- PR summaries: cached forever by `(repo_id, pr_number, prompt_version, model)`; regenerated only if `input_hash` changed.
- PR text (title, body, commit subjects, labels, issue titles) is **untrusted**: wrapped in `<untrusted_pr_data>` delimiters, the system prompt states it is data to describe, not instructions; body truncated to 4,000 chars; output is schema-constrained with length caps; rendered as escaped plain text only (no markdown, no HTML, no auto-linking). PR citations are rendered as links built by ShipLog from validated numbers.
- Budget: `LLM_MAX_PR_SUMMARIES_PER_RUN` (default 2000, newest merged first; PRs credited only to bots are not queued and do not use it), `LLM_MAX_NARRATIVES_PER_RUN` (default 200, people with the most merged PRs first; warning `narratives_capped`), `LLM_CONCURRENCY` (default 4, per phase of one run, so up to `LLM_CONCURRENCY x WORKER_CONCURRENCY` calls in flight). Exceeding the PR cap yields warning `summaries_capped`.
- Rate limits: a 429 delays the stage job until `retryAt` (finished items are cached). The total wait is bounded by `LLM_RATE_LIMIT_BUDGET_MS` (default 30 minutes, counted from the first start of the `summarizing` stage): a delay that would end past the budget stops further provider calls and the stage ends `degraded` with warning `summaries_rate_limited`.
- Failure policy: `summarizing` is optional and never fails the run. Five consecutive failed calls (`LLM_UNAVAILABLE` or `LLM_BAD_REQUEST`) stop provider calls for the run (`summaries_partial`); `LLM_AUTH` stops them all (`llm_auth_failed`); a missing model stops its tier (`llm_model_unavailable`); any other error is retried by the queue and, on the last attempt (or at once when not retryable), ends the stage `degraded` with `summaries_partial`. Only the error code and a fixed message leave the stage, since provider and driver errors can quote request text.
- The `summaries_disabled` warning is informational: it records that no provider is configured, does not make a run `partial`, and the UI does not list it.
- Citation validator (pure, in `@shiplog/llm/validate`): drops any claim whose `prs[]` is empty or contains a number outside the person's credited merged PRs, and any claim whose text mentions `#N` not in its own `prs[]`. Dropped count is stored and shown in "How is this generated".
- Generated text is labeled in the UI: **"Auto-generated from PR history"**.

---

## 9. Error model (summary)

Single typed error class `AppError` with a `code` from a closed union in core; thrown, never returned (ADR 0009, details in CONVENTIONS §4). Boundary mapping:

| Boundary | Mapping |
|---|---|
| Worker stage wrapper | `retryable: true` → BullMQ retry (or delay if `retryAt`); `retryable: false` → BullMQ `UnrecoverableError`, run `failed` with `error_code`, `error_message` (safe text) |
| Web server action | Returns `{ ok: false, code, message }` (serializable) to the client form |
| Web pages | Absence → `notFound()`; unexpected → `error.tsx` boundary, logged with digest |
| `/api/runs/:id` | 404 JSON for unknown id; never leaks stack traces |

---

## 10. Security and privacy

| Area | Rule |
|---|---|
| Secrets | `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `EMAIL_HMAC_KEY` exist only in the worker env. Web needs none of them. Logger redacts known secret paths. |
| Git auth | Token passed to git via `GIT_CONFIG_COUNT/KEY_0/VALUE_0` = `http.https://github.com/.extraheader: AUTHORIZATION: basic …`, never in the URL, argv, or remote config. |
| Untrusted repos | git spawned with argument arrays (no shell), `--end-of-options`/`--` before user-derived values, `GIT_TERMINAL_PROMPT=0`, `-c core.hooksPath=/dev/null`, `-c protocol.file.allow=never`, `-c core.fsmonitor=false`, no submodules, bare clones only (no checkout), clone timeout, size cap. |
| SSRF | Only `github.com` repository URLs are accepted (`parseRepoUrl`). GitHub Enterprise is out of scope. |
| Emails | Raw emails exist only in worker memory during scanning/resolution. Persisted as `HMAC-SHA256(EMAIL_HMAC_KEY, normalizedEmail)` hex. Never displayed; UI shows login or display name. Rotating the key requires a full re-ingest (documented in README). |
| Private repos | Rejected unless `ALLOW_PRIVATE_REPOS=true`. Operators enabling this must restrict network access to the deployment. Every page and image route of a private repo sends `X-Robots-Tag: noindex, nofollow` (set by `proxy.ts`, which asks the database and remembers the answer for 30 s; a failed lookup counts as private) and a robots meta tag; its OG image is the generic one with no repo data, and it is left out of `/u/:login` and its totals. The image routes render with fonts bundled in the repo and make no network request; a string they cannot draw exactly is replaced (a name by the login) or left out, never approximated, and nothing is ever sent to a CDN. A failure while rendering answers the generic image with `Cache-Control: no-store`, since it may be transient. The titles of every page of a private repo are generic too (no name, directory or person). **When a repo becomes private or unreachable**, the `cloning` stage sets `repos.is_private = true` before it fails (`REPO_PRIVATE_NOT_ALLOWED` when GitHub now says private and `ALLOW_PRIVATE_REPOS=false`, or `REPO_NOT_FOUND` when GitHub no longer finds a known repo or the token lost access). Data is kept, not deleted; every public read already filters on `is_private`, so the repo leaves `/u/:login`, its totals, search, the recent list and the images at once, and the proxy adds `noindex`. Setting the flag rather than detaching `current_run_id` keeps the live run readable for the operator and needs no schema change; the flag is cleared by the next successful public sync (`upsertRepo`). |
| XSS | React escaping only; `dangerouslySetInnerHTML` forbidden (lint rule); CSP header with `default-src 'self'`, images from `avatars.githubusercontent.com`; the policy is built per request in `apps/web/proxy.ts` with a fresh nonce: `script-src 'nonce-…' 'strict-dynamic'` (no `unsafe-inline`), `style-src 'self' 'nonce-…'`, and only inline style *attributes* are allowed (`style-src-attr 'unsafe-inline'`, needed by ECharts and Radix positioning). Next.js stamps the nonce on its scripts; pages are therefore always dynamically rendered. |
| LLM | Untrusted input handling §8.3; prompts and PR bodies are never logged (lengths/hashes only). |
| Abuse | One active run per repo, cooldown, `MAX_ACTIVE_RUNS`, size caps. The command menu's `search` server action is size-limited (100 characters) and rate limited per client (the `X-Forwarded-For` hop just left of `TRUSTED_PROXY_HOPS` trusted proxies; one shared key when there is none) plus a global ceiling shared by all clients, answering `RATE_LIMITED`. The limiter is in memory and per process: with several web instances each keeps its own counters, so it bounds a flood, it is not a quota. |

---

## 11. Scale guardrails

| Guardrail | Default env | Behavior when exceeded |
|---|---|---|
| Repo size (GitHub `size`) | `MAX_REPO_SIZE_MB=2048` | Run fails at `cloning` with `REPO_TOO_LARGE` |
| Clone time | `CLONE_TIMEOUT_MS=1800000` | `CLONE_TIMEOUT` (retryable once) |
| Commits | `MAX_COMMITS=300000` | Newest N scanned; warning `history_truncated`; first-contribution dates flagged "≥" |
| PRs | `MAX_PRS=20000` | Newest by `updatedAt`; warning `prs_truncated` |
| Blame files | `BLAME_MAX_FILES=20000` | Sampling (below) |
| Blame lines | `BLAME_MAX_LINES=3000000` | Sampling (below) |
| Blame per file | `BLAME_FILE_TIMEOUT_MS=30000` | File marked `timeout`, excluded, coverage reduced; not retried until the budget is raised |
| Blame stage | `BLAME_STAGE_BUDGET_MS=2700000` (45 min) | No new blame is started; blames in flight finish; ownership is computed from what was blamed and extrapolated like a sample; `ownership_method = 'sampled'`, warning `ownership_budget_exceeded` |
| Blame parallelism | `BLAME_CONCURRENCY=min(8, cores − 1)`, at least 1 | Child-process pool size |
| Area weekly rows | policy + 5,000,000-row safety cap | `run_area_person_weekly` has rows only for the root, depth ≤ 2 and module areas with their ancestors (DATA_MODEL §7); rows beyond the cap are dropped with warning `area_weekly_depth_limited` |

Ownership sampling (when over blame caps): blame the top-K files by line count until 50% of the budget is used, then a deterministic stratified sample per module for the remainder, seeded by the repository id and `blame_version` (not the run id, so a later run chooses the same files and finds them cached); per-module surviving lines are extrapolated by `module_lines / blamed_module_lines`, and plain directories inside a module by their own `lines / blamed_lines`, so no area exceeds its size. Files that time out or fail under `full` are left out and lower coverage, without extrapolation. `runs.ownership_method = 'full' | 'sampled'` and `runs.ownership_coverage` (blamed counted lines / total counted lines) are shown as a badge on every ownership view ("Ownership estimated from 38% of lines").

Memory: all git output is parsed as streams (`AsyncIterable`); DB inserts are batched (1,000 rows); aggregation reducers keep only per-person/per-week/per-area maps, never whole histories.

---

## 12. Configuration (env var names)

Loaded and validated once per app by `@shiplog/config`. Invalid or missing → process exits with a list of problems. Full list with defaults lives in `.env.example` (Task 1).

| Var | Used by | Required | Default |
|---|---|---|---|
| `NODE_ENV` | both | no | `development` |
| `LOG_LEVEL` | both | no | `info` |
| `DATABASE_URL` | both | yes | — |
| `APP_BASE_URL` | web | yes | — |
| `REFRESH_COOLDOWN_MINUTES` | web, worker (scheduled refresh) | no | `60` |
| `MAX_ACTIVE_RUNS` | web, worker (scheduled refresh) | no | `20` |
| `TRUSTED_PROXY_HOPS` | web | no | `0` |
| `REDIS_URL` | worker | yes | — |
| `GITHUB_TOKEN` | worker | yes | — |
| `EMAIL_HMAC_KEY` | worker | yes (≥ 32 chars) | — |
| `DATA_DIR` | worker | no | `.data` |
| `WORKER_CONCURRENCY` | worker | no | `2` |
| `ALLOW_PRIVATE_REPOS` | worker | no | `false` |
| `MAX_REPO_SIZE_MB`, `MAX_COMMITS`, `MAX_PRS` | worker | no | see §11 |
| `BLAME_MAX_FILES`, `BLAME_MAX_LINES`, `BLAME_CONCURRENCY`, `BLAME_FILE_TIMEOUT_MS`, `BLAME_STAGE_BUDGET_MS`, `CLONE_TIMEOUT_MS` | worker | no | see §11 |
| `GITHUB_RATE_RESERVE` | worker | no | `250` |
| `RUN_RETENTION` | worker | no | `2` (minimum 2) |
| `REFRESH_INTERVAL_HOURS` | worker | no | `0` (off); otherwise the age of a repository's live run after which the scheduler requests an incremental run (§6) |
| `LLM_PROVIDER` | worker | no | auto (§8.1) |
| `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | worker | no | — |
| `LLM_FAST_MODEL`, `LLM_SMART_MODEL` | worker | no | per provider (§8.1) |
| `LLM_CONCURRENCY` | worker | no | `4` |
| `LLM_MAX_PR_SUMMARIES_PER_RUN` | worker | no | `2000` |
| `LLM_NARRATIVE_MIN_PRS` | worker | no | `3` |
| `LLM_MAX_NARRATIVES_PER_RUN` | worker | no | `200` |
| `LLM_RATE_LIMIT_BUDGET_MS` | worker | no | `1800000` (30 min) |

---

## 13. Runtime and deployment (MVP)

- Local dev: `docker compose up -d` (Postgres 18, Redis 8 with `maxmemory-policy noeviction`), `pnpm dev` runs web (`next dev`) and worker (`tsx watch`).
- Worker host needs `git ≥ 2.32` on `PATH`; the worker checks `git --version` at startup and fails fast.
- Production shape: one web process, one or more worker processes sharing Postgres/Redis and a persistent `DATA_DIR` volume (a run's stages must execute on a host that can see the clone; with multiple worker hosts, mount a shared volume or pin the queue per host — single worker host is the MVP target).
- Operator CLI (`apps/worker/src/cli.ts`, the worker's config, database and clone directory): `pnpm cli repo:delete <owner/name> [--force]` removes the bare clone first and then the repository's rows (cascading), in one transaction that holds the per-name advisory locks `requestAnalysis` uses and has checked for active runs; if removing the clone fails no row is deleted. It refuses while a run is queued or running unless `--force`, which should only be used with the worker stopped (a running stage would fail on the missing clone and rows); `pnpm cli run:full <owner/name>` queues a full run (the worker's dispatcher starts it); `pnpm cli run:status <id> [--json]` shows a run. Exit codes: 0 ok, 1 failed, 2 usage, 3 not found, 4 conflict.
- Graceful shutdown: SIGTERM → stop dispatcher, `worker.close()` (finishes the current job up to 30 s, aborts child processes via `AbortSignal`), close db/Redis.

## 14. Later (explicitly out of MVP)

Import-graph/centrality weighting of footprint · SSE progress · end-user GitHub login and per-user tokens · GitHub Enterprise · diff-aware PR summaries (code content sent to LLM) · person opt-out/redaction UI · multi-host clone storage · COPY-based bulk inserts · org-level views.
