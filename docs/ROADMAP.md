# ShipLog Implementation Roadmap

Seventeen tasks (0–16), each delivered as one branch and one PR. A task is executable from this file plus ARCHITECTURE, DATA_MODEL, METRICS, CONVENTIONS and UI. Definition of done for every task: CONVENTIONS §15.

## Overview

| # | Task | Branch | Depends on |
|---|---|---|---|
| 0 | Architecture docs | `docs/00-architecture` | — |
| 1 | Repo bootstrap | `chore/01-bootstrap` | 0 |
| 2 | Database, config, error base | `feat/02-db` | 1 |
| 3 | Core domain | `feat/03-core-domain` | 2 |
| 4 | Git layer | `feat/04-git-layer` | 3 |
| 5 | Identity resolution | `feat/05-identity` | 3, 2 |
| 6 | GitHub layer | `feat/06-github-layer` | 3, 5 (port types) |
| 7 | Job pipeline | `feat/07-pipeline` | 2, 4, 5, 6 |
| 8 | Aggregation | `feat/08-aggregation` | 7 |
| 9 | Ownership via blame | `feat/09-ownership` | 8 |
| 10 | Web shell, design system, landing, progress | `feat/10-web-shell` | 2, 3, 7 |
| 11 | Repo dashboard | `feat/11-dashboard` | 9, 10 |
| 12 | Person profile | `feat/12-person` | 11 |
| 13 | Area page, PR page, ⌘K | `feat/13-area-pr-search` | 12 |
| 14 | LLM layer, summaries, citation validator | `feat/14-llm` | 8, 12 |
| 15 | Proof card, OG image, share | `feat/15-proof-card` | 12, 14 |
| 16 | Incremental refresh, final README | `feat/16-incremental-refresh` | all |

```
0 → 1 → 2 → 3 ─┬─ 4 ─────────┐
               ├─ 5 → 6 ─────┼─ 7 → 8 → 9 ─┐
               │             └─ 10 ────────┴─ 11 → 12 → 13
               │                     8,12 → 14 → 15
               └──────────────────────────────────────── 16 (last)
```

---

## Task 0 — Architecture docs <a id="task-00"></a>

**Goal:** a precise, opinionated design that later tasks implement without guessing.

- **In:** `docs/ARCHITECTURE.md`, `DATA_MODEL.md`, `METRICS.md`, `CONVENTIONS.md`, `UI.md`, `ROADMAP.md`, `docs/adr/*`.
- **Out:** any code or config.

**Acceptance criteria**
- [ ] All files above exist and cross-link.
- [ ] Every table referenced in ARCHITECTURE exists in DATA_MODEL; every metric shown in UI.md exists in the METRICS registry.
- [ ] No secrets; env vars listed by name only.

---

## Task 1 — Repo bootstrap <a id="task-01"></a>

**Goal:** a monorepo where lint, typecheck, test and build run locally and in CI on every PR.

- **In:**
  - Root: `package.json` (`private`, `license: "UNLICENSED"`, `packageManager: pnpm@10.x`, `engines.node: ">=22"`, scripts from CONVENTIONS §1), `pnpm-workspace.yaml` (`apps/*`, `packages/*`), `turbo.json`, `tsconfig.base.json`, `biome.json` (including the dependency-rule overrides of ARCHITECTURE §3.1), `vitest.config.ts` (projects `unit`, `integration`), `.nvmrc` (24), `.npmrc` (`save-exact=true`).
  - Skeletons for `packages/{core,config,db,git,github,llm}` and `apps/{web,worker}` per CONVENTIONS §2.1, each with `src/index.ts` and one trivial passing test. `apps/web`: minimal Next.js App Router app (layout + placeholder page). `apps/worker`: `src/main.ts` stub.
  - `.github/workflows/ci.yml`: triggers `pull_request` and `push` to `main`; `concurrency` cancels superseded runs; job `checks` (matrix Node 22, 24): checkout → pnpm setup → Node with pnpm cache → `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm build`; job `integration` (Node 24) with service containers `postgres:18` and `redis:8-alpine` → `pnpm test:int` (no-op until Task 2). Turborepo local cache via `actions/cache`.
  - `.github/pull_request_template.md` with the content of CONVENTIONS §13.3.
  - `.env.example`: every variable in ARCHITECTURE §12 with comment and default; secrets present as empty names only.
  - `LICENSE`: exactly `Copyright (c) 2026 Ram Yadav. All rights reserved.` followed by one sentence stating the software is proprietary and no license is granted.
- **Out:** real app code, database, Tailwind/shadcn (Task 10), README changes (Task 16).

**Acceptance criteria**
- [ ] `pnpm install && pnpm lint && pnpm typecheck && pnpm test && pnpm build` succeed from a clean clone on Node 22 and 24.
- [ ] CI runs on a PR and passes; a deliberately failing test or lint error makes it fail (verified once, noted in the PR).
- [ ] Importing `node:fs` in `packages/core` and `@shiplog/git` in `apps/web` are each reported by `pnpm lint` (verified locally, then removed; noted in the PR).
- [ ] `process.env` usage in any `packages/*` other than `config` is reported by lint.
- [ ] `.env.example` lists all ARCHITECTURE §12 names; no secret has a value.
- [ ] `LICENSE` contains the exact copyright line; every `package.json` is `private: true` and `UNLICENSED`.
- [ ] No default exports outside Next.js special files and config files.

---

## Task 2 — Database, config, error base <a id="task-02"></a>

**Goal:** local infrastructure, the full schema, migrations, validated config, and the shared error type.

- **In:**
  - `docker-compose.yml`: `postgres:18` (volume `./.data/postgres` → `/var/lib/postgresql`, healthcheck, init script `infra/postgres/init.sql` creating database `shiplog_test`), `redis:8-alpine` (`--maxmemory-policy noeviction`, healthcheck).
  - `packages/db`: Drizzle schema for **every** table, enum and index in DATA_MODEL (including partial unique indexes and GIN trigram indexes), `drizzle.config.ts` (`casing: 'snake_case'`), initial migration with `CREATE EXTENSION IF NOT EXISTS pg_trgm`, `createDb(url)`, `closeDb(db)`, `@shiplog/db/testing` (`resetDb`, row factories).
  - `packages/core/src/errors`: `AppError`, `ErrorCode`, `isAppError`, `toAppError`, `userMessage`, run warning codes + copy (CONVENTIONS §4).
  - `packages/config`: `loadWebConfig`, `loadWorkerConfig` covering every ARCHITECTURE §12 variable (LLM fields parsed but provider selection logic lands in Task 14), deep-frozen output, `CONFIG_INVALID` listing all issues.
  - CI: integration job runs migrations against the service DB; a schema-drift check runs `pnpm db:generate` and fails on `git diff --exit-code packages/db/migrations`.
- **Out:** read/write query functions (added by the tasks that need them), seed data (Task 10).

**Key interfaces**
```ts
export function createDb(url: string, opts?: { max?: number }): Db;
export function closeDb(db: Db): Promise<void>;
export function loadWorkerConfig(env: Record<string, string | undefined>): WorkerConfig;
export function loadWebConfig(env: Record<string, string | undefined>): WebConfig;
```

**Acceptance criteria**
- [ ] `pnpm infra:up` brings both services to healthy; `pnpm db:migrate` succeeds on an empty database.
- [ ] Schema-drift check passes in CI.
- [ ] Integration tests: inserting two `queued` runs with the same `requested_key` fails; two active runs with the same `repo_id` fails; a `ready` run plus a `queued` run is allowed; `runs.id` defaults to a v7 UUID; deleting a repo cascades to all repo-scoped tables; deleting a run cascades to all `run_*` tables; `resetDb()` empties every table.
- [ ] `people` check constraint rejects rows with neither `github_user_id` nor `unlinked_key`.
- [ ] Unit tests: config with missing `DATABASE_URL` and invalid `MAX_COMMITS` reports both issues in one `CONFIG_INVALID`; booleans accept only `true`/`false`; defaults match ARCHITECTURE §12.
- [ ] `AppError` carries `code`, `retryable` (defaults per code), `retryAt`, `cause`; `toAppError` wraps unknown values as `INTERNAL`.

---

## Task 3 — Core domain <a id="task-03"></a>

**Goal:** the pure building blocks used by every adapter: URL parsing, classification, sweeps, commit message parsing, time math, shared types, utilities, metric registry.

- **In** (`packages/core/src`):
  - `repo-url/`: `parseRepoUrl(input)` accepting `owner/repo`, `https://github.com/owner/repo` (with/without `www.`, `http`, `.git`, trailing slash, extra path such as `/tree/main/src`, `/pull/12`, query/hash), `git@github.com:owner/repo.git`, `ssh://git@github.com/owner/repo`. Owner: 1–39 chars `[A-Za-z0-9-]`, no leading/trailing hyphen. Repo: 1–100 chars `[A-Za-z0-9._-]`, not `.`/`..`. Other hosts → `INVALID_REPO_URL`.
  - `classify/`: `parseGitattributes(text)`, `classifyPath(path, ctx)`, `CLASSIFIER_VERSION`, `COUNTED_CLASSES`, `OWNERSHIP_CLASSES` — rules exactly as METRICS §2.5 (gitattributes pattern semantics: patterns without `/` match the basename at any depth).
  - `sweep/`: `detectSweep(commit, ctx)` → `{ isSweep, reason }`, `SWEEP_VERSION` (METRICS §2.6), `isOutlier(change)` (§3.3).
  - `history/`: `parseConventional(subject)`, `parseCoAuthorTrailer(value)`, `parseRevert(body)`, `parsePrSuffix(subject)` (`(#123)` at end).
  - `time/`: `isoWeekStart(date)`, `weeksBetween`, `parseRange(param, asOf)` → `{ from: Date; to: Date } | null` (DATA_MODEL §8).
  - `types/`: shared domain types (`RawCommit`, `RawFileChange`, `FileClass`, `PrKind`, `GithubActor`, `RunWarning`, …), minimal `Logger` and `Clock` interfaces.
  - `util/`: `batched`, `mapConcurrent`, `sha256Hex`, `hmacEmail(key, email)`.
  - `metrics/registry.ts`: every id in METRICS §11 with label, unit, range behavior, anchor, short text.
- **Out:** identity (Task 5), churn/lineage/modules/credits (Task 8), bus factor (Task 9).

**Key interfaces**
```ts
export function parseRepoUrl(input: string): { owner: string; name: string; key: string }; // throws INVALID_REPO_URL
export interface ClassifyContext { attributes: GitAttributes; generatedPaths: ReadonlySet<string>; isBinary?: boolean }
export function classifyPath(path: string, ctx: ClassifyContext): FileClass;
export function detectSweep(c: { subject: string; files: readonly RawFileChange[]; sha: string },
  ctx: { ignoreRevs: ReadonlySet<string>; classOf: (path: string) => FileClass }): { isSweep: boolean; reason: SweepReason | null };
export function parseRange(param: string | undefined, asOf: Date): { from: Date; to: Date } | null; // null = all
```

**Acceptance criteria**
- [ ] Table-driven tests for ≥ 25 URL inputs (valid and invalid) including the forms listed above; output `key` is lowercase `owner/name`.
- [ ] Every classification rule row in METRICS §2.5 has ≥ 1 positive and ≥ 1 negative test; precedence tests are explicit (`vendor/foo.test.js` → vendored, `test/fixtures/logo.png` → binary, `docs/package.json` → docs because rule 7 precedes rule 8); gitattributes set/unset overrides tested.
- [ ] Sweep rules S1–S3 tested at and around each threshold; outlier threshold tested at 5,000/5,001.
- [ ] Week math tested across year boundaries (ISO week 53, 2026-12-28 → week of 2026-12-28; 2027-01-03 → same week); all `range` forms and invalid inputs tested.
- [ ] `hmacEmail` is deterministic and differs per key; `mapConcurrent` respects the limit and aborts on signal.
- [ ] Registry contains every METRICS §11 id (test compares against a list).
- [ ] `packages/core` line coverage ≥ 90%; no forbidden imports.

---

## Task 4 — Git layer <a id="task-04"></a>

**Goal:** safe, streaming access to repositories via the git CLI, with a fixture-repo harness every later task reuses.

- **In** (`packages/git`):
  - `run-git.ts`: `runGit(args, opts)` — `spawn('git', args)` without shell; always prefixed with `-c core.hooksPath=/dev/null -c protocol.file.allow=never -c core.fsmonitor=false`; env `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`; auth via `GIT_CONFIG_COUNT/KEY_n/VALUE_n` extraheader (ARCHITECTURE §10); `AbortSignal` + timeout kill (SIGTERM, then SIGKILL after 5 s); stdout as `AsyncIterable<Buffer>`; stderr captured (max 64 KB, token-scrubbed) into `GIT_FAILED`/`GIT_TIMEOUT` details.
  - `clone.ts`: `cloneBare`, `fetchDefaultBranch` (`+refs/heads/<b>:refs/heads/<b> --prune --no-tags`), `git --version` check (≥ 2.32).
  - `refs.ts`: `headSha`, `isAncestor`, `revListNoMerges(stream)`, `mergeBase`.
  - `log/`: `logCommits(repoDir, { range | shas })` → `AsyncIterable<RawCommit>` using `git log --no-merges -M -C -z --numstat --format=<FORMAT>` where FORMAT = `%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1c)%x1f` followed by NUL-separated numstat entries (renames/copies: `add\tdel\t\0old\0new\0`, binary: `-\t-`). The parser is defined by its tests; verify the grammar against real output on fixtures. `revertedShas(repoDir)` second pass with `--grep="This reverts commit"`. `firstParentShas` (`rev-list --first-parent`).
  - `tree.ts`: `lsTree(repoDir, sha)` (`ls-tree -r -z --long`) → `{ path, blobSha, size }`.
  - `cat-file.ts`: `readBlobs(repoDir, shas)` via `cat-file --batch` streaming; `readFileAtHead(path)` (for `.mailmap`, `.gitattributes`, `.git-blame-ignore-revs`).
  - `testing/fixture-repo.ts`: builder (CONVENTIONS §11) + `packages/git/test/fixtures/scenarios.ts` with scenarios: `linear`, `renames`, `copies`, `binary`, `merge-commit-pr`, `squash-coauthors`, `rebase-merge`, `formatting-sweep`, `generated-vendored`, `mailmap-noreply`, `bots`, `weird-paths` (spaces, unicode, newline, leading dash), `empty-and-root`, `force-push`, `revert`.
- **Out:** blame (Task 9), persistence (Task 7).

**Key interfaces**
```ts
export interface GitRunner { run(args: string[], opts: RunGitOptions): AsyncIterable<Buffer>; runToString(args: string[], opts: RunGitOptions): Promise<string> }
export function createGitRunner(cfg: { token?: string; timeoutMs: number }): GitRunner;
export function logCommits(git: GitRunner, repoDir: string, sel: { range: string } | { shas: AsyncIterable<string> }, signal: AbortSignal): AsyncIterable<RawCommit>;
```

**Acceptance criteria**
- [ ] Each scenario has an integration test asserting the exact parsed commits/files (paths, old paths, additions/deletions, null for binary, co-authors, dates).
- [ ] `merge-commit-pr`: branch commits included, merge commit excluded; `rebase-merge` and `squash-coauthors` parsed correctly.
- [ ] `weird-paths`: paths with spaces, unicode, newline and leading `-` round-trip exactly.
- [ ] A generated 20k-commit fixture parses with peak RSS < 200 MB (streaming verified).
- [ ] `force-push` scenario: `isAncestor(old, new)` is false.
- [ ] Tests assert the token never appears in spawned argv, in `config` of the bare repo, or in error messages.
- [ ] Timeout test: a hung git (fake binary via `PATH`) is killed and raises `GIT_TIMEOUT`.
- [ ] Parser unit tests on recorded output strings run in `pnpm test` (no git needed).

---

## Task 5 — Identity resolution <a id="task-05"></a>

**Goal:** turn raw commit identities into canonical people per METRICS §2.2–§2.3, with GitHub lookups behind a port.

- **In:**
  - `packages/core/src/identity/`: `normalizeEmail`, `parseNoreply` (new + legacy), `parseMailmap(text)` (4 forms, comments), `buildGroups(aliases, mailmap)`, `resolveGroups(groups, lookups)` with conflict rules, `isBot(actorOrName)` (known list), `displayNameFor(group)`.
  - Ports (types in core): `ResolveEmailsFn`, `LookupLoginsFn`.
  - `packages/db/src/write/identity.ts`: upsert `people` (login reuse handling: clear `login` on the previous holder), `person_aliases`, `email_resolutions` (expiry rules).
  - `packages/db/src/read/identity.ts`: `getKnownAliases(repoId)`, `getCachedResolutions(hmacs)`.
- **Out:** the GitHub implementation of the ports (Task 6), stage wiring (Task 7).

**Key interfaces**
```ts
export interface RawAlias { email: string; name: string; sampleSha: string; commitCount: number; lastSeenAt: Date }
export type ResolveEmailsFn = (samples: { groupKey: string; sampleSha: string }[]) => Promise<Map<string, GithubActor | null>>;
export type LookupLoginsFn = (logins: string[]) => Promise<Map<string, GithubActor | null>>;
export function resolveIdentities(input: {
  aliases: RawAlias[]; mailmap: Mailmap; cached: Map<string, number | null>; hmac: (email: string) => string;
}, ports: { resolveEmails: ResolveEmailsFn; lookupLogins: LookupLoginsFn }): Promise<IdentityResolution>;
// IdentityResolution: { people: PersonDraft[]; aliases: AliasDraft[]; resolutions: ResolutionDraft[] } — no raw emails
```

**Acceptance criteria**
- [ ] Unit tests per rule: noreply new/legacy, mailmap forms, case-insensitive emails, cache reuse, API resolution, unlinked fallback, display-name choice.
- [ ] Conflict: a mailmap group with emails resolving to two GitHub ids splits by id; unresolved emails join the id with most commits.
- [ ] Bots detected by typename, `[bot]` suffix, each known name, and unlinked name patterns.
- [ ] The same email in two repos maps to one unlinked person (`unlinked_key`).
- [ ] `IdentityResolution` contains no raw emails (type-level: fields are `emailHmac` only; test serializes output and asserts no `@`).
- [ ] Integration: after writing a resolution, no text column in `people`, `person_aliases`, `email_resolutions` contains `@`.
- [ ] Port call counts: one `resolveEmails` call per batch of ≤ 50 unresolved groups; cached groups never re-queried before expiry.

---

## Task 6 — GitHub layer <a id="task-06"></a>

**Goal:** a rate-aware GitHub client that fetches everything the pipeline needs with batching, ETags and typed responses.

- **In** (`packages/github`):
  - `client.ts`: Octokit core + throttling + retry; `createGithubApi(cfg, { fetch?, logger, governor, clock?, etagCache? })` exposing the `GithubApi` port (declared in `api.ts`).
  - `governor.ts`: ARCHITECTURE §7 rules; pure decision functions + small stateful wrapper.
  - `repo-meta.ts`: `fetchRepoMeta(api, repo, { signal })` (REST, ETag via `http_etags` through an injected cache port).
  - `fetch-pull-requests.ts`: `fetchPullRequests(api, repo, since, { signal })` → `AsyncIterable<PrListItem[]>` (25/page, stop at `since − 10 min`, nested review and comment pagination).
  - `fetch-pr-details.ts`: `fetchPrDetails(api, nodeIds, { signal })`: merged PR files + commits (git author id, message headline) via `nodes(ids)` batches of 20.
  - `fetch-issues.ts`: `fetchIssues(api, nodeIds, { signal })`: linked issues via `nodes(ids)` batches of 50.
  - `resolve-emails.ts`: `createResolveEmails(api, repo, { signal })` implements `ResolveEmailsFn` (aliased `object(oid:)` queries, 50 per query) and `createLookupLogins(api, { signal })` implements `LookupLoginsFn`.
  - `map/`: API → core types, first-response computation, `isSubstantiveReview` (pure, in core `metrics/reviews.ts`, METRICS §5.1).
  - `testing/fake-github.ts`: in-memory `GithubApi` driven by JSON fixtures.
- **Out:** persistence (Task 7), REST fallbacks for GraphQL-only data.

**Key interfaces**
```ts
export interface GithubApi {
  graphql<T>(query: string, vars: Record<string, unknown>, schema: z.ZodType<T>, opts?: { signal?: AbortSignal }): Promise<T>;
  rest<T>(route: string, params: Record<string, unknown>, schema: z.ZodType<T>, opts?: { etagKey?: string; signal?: AbortSignal }): Promise<{ data: T; notModified: boolean }>;
}
export function fetchPullRequests(api: GithubApi, repo: RepoRef, since: Date | null, opts: { signal: AbortSignal }): AsyncIterable<PrListItem[]>;
```

**Acceptance criteria**
- [ ] Governor: below reserve → `GITHUB_RATE_LIMITED` with `retryAt = resetAt + 5 s`; GraphQL `rateLimit.cost` tracked; secondary limit with `retry-after ≤ 60 s` waits once, longer → `GITHUB_RATE_LIMITED`.
- [ ] Status mapping: 401/403-bad-credentials → `GITHUB_AUTH` (non-retryable); repo 404 → `REPO_NOT_FOUND`; 5xx/network → `GITHUB_UNAVAILABLE` (retryable); schema mismatch → `GITHUB_BAD_RESPONSE`.
- [ ] Pagination tests: PR with 120 reviews yields all 120; PR list stops at the cursor overlap; batch sizes (25 / 20 / 50 / 50) asserted on the fake.
- [ ] ETag: second `fetchRepoMeta` with unchanged data returns cached body with `notModified: true`.
- [ ] Deleted accounts (`author: null`) → `null` actor; `Bot` typename → bot actor; `Mannequin`/`Organization` handled without crash.
- [ ] Each GraphQL document has a comment with its estimated cost; every response is Zod-validated.
- [ ] No test performs network I/O (fetch is injected; a guard fails the test on real network).

---

## Task 7 — Job pipeline <a id="task-07"></a>

**Goal:** the run lifecycle end to end: request, dispatch, stages 1–4 for real, stages 5–7 as stubs, completion with atomic flip.

- **In:**
  - `packages/db/src/commands/request-analysis.ts` (ARCHITECTURE §4.1).
  - `packages/db/src/write/`: `runs.ts` (claim, stage transitions, progress/heartbeat, warnings, fail, supersede, `completeRun` with flip), `git-facts.ts` (commits, commit_authors, file_changes batched), `github-facts.ts`, `run-events.ts`.
  - `packages/db/src/read/run-status.ts`: `getRunStatus(db, runId)`, `getLatestRunFor(db, key)`.
  - `apps/worker`: `main.ts`, `deps.ts`, `dispatcher.ts`, `queue.ts` (job payload Zod schema `{ runId, stage }`), `pipeline/run-stage.ts` (ARCHITECTURE §4.3 wrapper incl. delayed jobs on `retryAt`), `pipeline/stages.ts`, `stages/cloning.ts`, `stages/scanning-history.ts` (classification + sweeps + HMAC at write), `stages/resolving-identities.ts`, `stages/fetching-github.ts` (incl. commit→PR linking), stub `aggregating`/`analyzing_ownership`/`summarizing`, `maintenance/gc-runs.ts`, graceful shutdown.
  - Test deps: `cloneUrlFor` override to fixture paths (with `protocol.file.allow=always` only in tests), `FakeGithubApi`.
  - Profile refresh: actors seen on PRs, reviews and issues (id, login, name, avatar) also refresh `people` profiles by GitHub id (the identity stage only fills profiles for accounts it verifies itself).
  - Attribution rule: metrics attribute people only through `person_aliases` (and GitHub ids on PR/review/issue actors), never through `people.unlinked_key` directly.
- **Out:** aggregates, blame, LLM, web pages, incremental scanning (full runs only; Task 16).

**Key interfaces**
```ts
export function requestAnalysis(db: Db, input: { owner: string; name: string; now: Date; cooldownMinutes: number; maxActiveRuns: number }):
  Promise<{ kind: 'created' | 'existing_active' | 'cooldown'; runId: string }>;
export interface WorkerDeps { db: Db; git: GitRunner; github: GithubApi; llm: LlmProvider | null; logger: Logger; clock: Clock; config: WorkerConfig; cloneUrlFor(repo: RepoRef): string }
export type StageFn = (ctx: StageContext) => Promise<StageOutcome>;
```

**Acceptance criteria**
- [ ] Integration (fixture repo + fake GitHub, real Postgres + Redis): `requestAnalysis` → dispatcher → all stages → run `ready`, `repos.current_run_id` = run, `last_analyzed_sha` = HEAD, `stages` shows all done/skipped.
- [ ] Idempotency: executing any stage twice produces identical table contents (checksum test).
- [ ] Transient failure injected in a stage retries and succeeds; non-retryable error → run `failed` with `error_code`; previous `current_run_id` unchanged.
- [ ] `GITHUB_RATE_LIMITED` moves the job to delayed, sets `waiting_until`, and resumes after the delay (fake clock / short delay).
- [ ] Concurrent `requestAnalysis` calls for the same repo create one run; a request by an old name of an already-active repo ends `superseded` with `duplicate_of_run_id`.
- [ ] Cooldown returns `cooldown`; `MAX_ACTIVE_RUNS` exceeded throws `CAPACITY_EXCEEDED`.
- [ ] Redis flushed mid-run: dispatcher recovery re-enqueues after heartbeat staleness and the run completes.
- [ ] SIGTERM during a stage: process exits within 35 s; the stage resumes on restart.
- [ ] Private repo with `ALLOW_PRIVATE_REPOS=false` → `REPO_PRIVATE_NOT_ALLOWED`; oversized → `REPO_TOO_LARGE`; empty repo → `REPO_EMPTY`.
- [ ] GC keeps the newest `RUN_RETENTION` completed runs per repo and never deletes `current_run_id`.
- [ ] No raw email is written anywhere (integration grep for `@` in commit/alias tables).

---

## Task 8 — Aggregation <a id="task-08"></a>

**Goal:** compute every non-blame metric and structure for a run, deterministically, from base facts.

- **In:**
  - `packages/core`: `areas/` (`buildAreaTree`, `detectModules` per METRICS §8.2, `buildLineage` §8.3), `metrics/` (credit computation §2.4 incl. squash landing, PR kind §4.2, issue weight §4.4, review metrics §5, first responder §5.3, tenure/active weeks §6, reverts §7.5, weekly bucketing), `churn/` (§3.5), `clusters/` (deterministic grouping §8.5 with fallback names).
  - `apps/worker/src/stages/aggregating.ts`: HEAD snapshot (`lsTree`, `blob_stats` via `readBlobs` with cache, generated markers), stream facts → reducers → writes `run_files`, `run_areas` (non-ownership columns), `run_prs`, `run_pr_credits`, `run_person_stats` (non-ownership columns), `run_person_weekly`, `run_area_person_stats`, `run_area_person_weekly` (with row cap), `run_repo_stats`, `run_feature_clusters` (fallback names).
  - `packages/db/src/write/aggregates.ts`.
  - `scripts/bench-aggregate.ts` + synthetic large-repo DB generator (manual benchmark).
- **Out:** surviving lines, bus factor (Task 9), LLM names (Task 14).

**Key interfaces**
```ts
export function computeCredits(commit: CommitFacts, prByLandingSha: ReadonlyMap<string, PrCreditSet>): CreditShare[]; // shares sum to 1
export function computeChurn(changes: Iterable<LineageChange>, windowDays = 21): Map<PersonId, { self: number; others: number }>;
export function detectModules(dirs: readonly DirInfo[]): ModuleAssignment;
export function buildLineage(renames: Iterable<RenameEvent>, headPaths: ReadonlySet<string>): (path: string, at: CommitOrder) => string | null;
```

**Acceptance criteria**
- [ ] A hand-computed fixture scenario (`acme`, ≥ 6 people, renames, sweep, co-authors, generated files, bots, PRs/reviews/issues in fake GitHub) asserts every `run_person_stats` column against an expected table written in the test.
- [ ] Golden JSON for all run tables of the `acme` run; re-running the stage yields byte-identical output.
- [ ] Invariants (property tests): co-author shares per commit sum to 1; Σ weekly = totals for every additive column; area subtree totals = own files + children; repo totals exclude bots.
- [ ] Module detection: manifest rule and top-level rule (with container expansion) each tested.
- [ ] Churn: window boundary at 21 days; newest-first consumption; self vs others; sweeps ignored.
- [ ] PR kind precedence and label normalization tested; `kind_source` recorded.
- [ ] Squash-landing commit credited to PR credit set, not the merger.
- [ ] Benchmark recorded in the PR: synthetic 300k commits / 2k people aggregates in < 10 min with < 1.5 GB RSS.

---

## Task 9 — Ownership via blame <a id="task-09"></a>

**Goal:** surviving lines, footprint, bus factor and knowledge risk from HEAD blame, cached per blob.

- **In:**
  - `packages/git/src/blame/`: `blameFile(git, repoDir, { headSha, path, ignoreRevsFile, timeoutMs, signal })` using `git blame --incremental -w -M -C --ignore-revs-file <f> <head> -- <path>`; parser summing `num_lines` per commit.
  - `packages/core/src/ownership/`: `busFactor(owners)`, `riskFor(module, asOf)`, `planBlame(files, caps, seed)` (full vs sampled, METRICS §3.4 / ARCHITECTURE §11), `extrapolate(...)`.
  - `apps/worker/src/stages/analyzing-ownership.ts`: write ignore-revs temp file (sweeps ∪ HEAD `.git-blame-ignore-revs`), compute `blame_version`, reuse cached `blame_files`, pool of `BLAME_CONCURRENCY`, per-file timeout, write cache, then update ownership columns in `run_person_stats`, `run_person_weekly.surviving_lines`, `run_area_person_stats`, `run_areas` (bus factor, top owner, risk, coverage), `run_repo_stats`, `runs.ownership_method/coverage`.
- **Out:** incremental history reconcile (Task 16; cache reuse works already).

**Acceptance criteria**
- [ ] Fixture tests: moved lines keep their author (`-M -C`); whitespace-only reformat keeps the original author (`-w`); lines touched by a sweep stay with the previous author; co-authored lines split 1/n; lines from commits outside history are unattributed.
- [ ] Second run with no blob changes performs zero blame invocations (spy); a changed blob is re-blamed alone.
- [ ] `blame_version` changes when the ignore-revs set or flags change, invalidating cache.
- [ ] Low caps in config → `ownership_method = 'sampled'`, `coverage < 1`, deterministic for the same run id; warning `ownership_sampled`.
- [ ] Per-file timeout → `blame_files.status = 'timeout'`, warning `blame_files_timed_out`, run still completes.
- [ ] Bus factor examples: shares 60/40 → 1; 25/25/25/25 → 2; 34/33/33 → 2; orphaned when top-k owners inactive > 180 days; modules < 200 lines never `single_owner`.
- [ ] `survival_rate` capped at 1 and null below 50 lines; `surviving_share` of all people + unattributed sums to 1 (± 1e-9).

---

## Task 10 — Web shell, design system, landing, progress <a id="task-10"></a>

**Goal:** the app frame, tokens, components and the first two flows: submit a repo and watch it analyze.

- **In:**
  - Tailwind v4 + shadcn/ui init; tokens, fonts, theme toggle (cookie, no flash) per UI §1; layout (header with logo, search button placeholder, theme menu; footer with methodology link).
  - `lib/`: `config.ts`, `data.ts`, `urls.ts`, `format.ts`, `view-params.ts`, `logger.ts`.
  - Components: entity links, `MetricValue`, `HowComputed`, badges, `WarningsBanner`, skeletons, `ChartCard`, `Chart` wrapper + palette + `weekly-bars` builder (UI §2).
  - Routes: `/` (form + server action → `requestAnalysis`), `/r/:owner/:repo/analyzing`, `/api/runs/[id]` (GET), not-analyzed page, `not-found.tsx`, `error.tsx`, `/methodology` (renders `docs/METRICS.md` at build time with `react-markdown` + `remark-gfm`; no raw HTML).
  - Security headers (CSP, `X-Content-Type-Options`, `Referrer-Policy`) in `next.config.ts`.
  - `@shiplog/db/testing/seed.ts`: deterministic demo dataset (`demo/shiplog-demo`, ~12 people, 2 runs, all run tables populated) + `pnpm db:seed`.
  - Playwright setup + axe check; CI job `e2e` (services + seed + `pnpm test:e2e`).
- **Out:** dashboard, person, area, PR pages (Tasks 11–13).

**Acceptance criteria**
- [ ] Invalid URL → inline error from `userMessage`, no navigation; valid URL → run row created and redirect to `/analyzing?run=<id>`; resubmitting while active returns the same run.
- [ ] Progress page reflects a stage change written to the DB within 5 s (e2e); `ready` redirects to the dashboard route; `failed` shows the error copy and a retry button; rate-limit wait shows the resume time.
- [ ] `/api/runs/<unknown>` → 404 JSON; response never includes stack traces.
- [ ] Theme: light/dark from system, toggle persists, no flash on reload (e2e screenshot check).
- [ ] axe: no serious/critical violations on `/`, progress, methodology; full keyboard path for submit.
- [ ] Chart wrapper: Chart/Table toggle works by keyboard; SVG renderer; animations off with reduced motion.
- [ ] `apps/web/package.json` contains none of the forbidden dependencies (ARCHITECTURE §3.1 R5); lint passes.
- [ ] CSP header present on every page.

---

## Task 11 — Repo dashboard <a id="task-11"></a>

**Goal:** `/r/:owner/:repo` and `/r/:owner/:repo/people` per UI §4.3–§4.4, fully range-aware.

- **In:**
  - `packages/db/src/read/dashboard.ts` (`getRepoDashboard`), `read/people.ts` (`listRepoPeople`), `read/repo.ts` (resolve name → repo → live run, rename redirect), shared range SQL helpers (DATA_MODEL §8).
  - Pages + components: header with as-of line, Refresh (server action reusing `requestAnalysis`), `RangePicker`, facts row, weekly activity (`metric` param), people table with `sort`/`dir` allowlist, modules treemap + risk list, recent PRs, automated contributors, run details drawer. Person color slot map (UI §2.2).
  - `seedLarge` (2k people, 500 weeks, 20k PRs) for query performance checks.
- **Out:** person/area/PR pages (links point to them; they may 404 until Tasks 12–13), repo-level clusters UI (rendered only if rows exist).

**Acceptance criteria**
- [ ] Integration: DTO numbers equal seeded `run_repo_stats` / `run_person_stats`; with `range=90d` they equal the weekly sums for the snapped window.
- [ ] Snapshot metrics show "as of HEAD" badge when `range ≠ all`.
- [ ] Person colors identical across `range` values (unit test on slot map + e2e).
- [ ] Every person/area/PR name on the page is a link (e2e asserts anchors); every chart has a working table view.
- [ ] Renamed repo path 308-redirects; unknown repo shows "Not analyzed yet"; active-run-without-data redirects to progress; failed latest run shows banner over the live run.
- [ ] Each dashboard query < 150 ms on `seedLarge` (logged in PR with `EXPLAIN ANALYZE` showing index use).
- [ ] No outbound network requests during page render (e2e network log contains only app and avatar hosts).

---

## Task 12 — Person profile <a id="task-12"></a>

**Goal:** `/r/:owner/:repo/people/:login` with the six impact dimensions and evidence (UI §4.5).

- **In:** `packages/db/src/read/person.ts` (`getPersonInRepo` returning header, six dimension DTOs with evidence, weekly series, clusters, narrative if present, tab data); impact card components with drawers; tabs `overview|prs|reviews|areas`; unlinked `~<id>` route; narrative block (renders `run_person_narratives` when present, labeled "Auto-generated from PR history").
- **Out:** LLM generation (Task 14), proof card (Task 15).

**Acceptance criteria**
- [ ] All six cards render for seeded people with the facts listed in METRICS §7; each evidence item links to a valid page (e2e crawl of the page's internal links returns 200 after Task 13; until then PR/area links are asserted by href shape).
- [ ] Knowledge concentration card uses the risk copy and warn icon and is never sorted as a leaderboard.
- [ ] `range` filters Delivery/Collaboration/Sustainability facts; Footprint/Knowledge show "as of HEAD".
- [ ] `~<id>` works for unlinked people; unknown login → 404; bots reachable but labeled.
- [ ] Tabs and sorts are deep-linkable and survive reload.
- [ ] Narrative block absent when no narrative row; present with label and PR chips when seeded.
- [ ] axe clean; keyboard reachable drawers.

---

## Task 13 — Area page, PR page, ⌘K <a id="task-13"></a>

**Goal:** complete deep-linking: repo → person → area → PR, plus fast navigation.

- **In:** `read/area.ts` (`getArea` incl. PRs touching area via `pr_files` prefix ⋈ `run_prs`, paginated), `read/pull-request.ts` (`getPullRequest`), `read/search.ts`; pages per UI §4.6–§4.7; ownership bar builder; `CommandMenu` (UI §6) with server action `search`.
- **Out:** proof card.

**Acceptance criteria**
- [ ] Area paths with spaces, unicode, `#`, `%` and dots round-trip through `areaPath()` and resolve; nonexistent path → 404; breadcrumbs link each ancestor.
- [ ] Area ownership table sums to the area's attributed lines; bus factor/risk shown only for modules.
- [ ] PR page lists credited authors with roles, labels the merger as not credited, shows excluded files with reasons, reviews with substantive markers, linked issues with weights; no PR body rendered.
- [ ] ⌘K: opens with ⌘K/Ctrl+K, arrow/enter navigation, `#123` jumps to PR, scoped results inside a repo; search action < 100 ms on `seedLarge`.
- [ ] e2e crawl from the dashboard (depth 3) finds no broken internal links.

---

## Task 14 — LLM layer, summaries, citation validator <a id="task-14"></a>

**Goal:** provider-agnostic summaries (Anthropic or Gemini), fully optional, with validated citations (ARCHITECTURE §8, METRICS §8.5–§8.6).

- **In:**
  - `packages/config/src/llm.ts`: selection matrix (ARCHITECTURE §8.1). Verify current Gemini Flash/Pro GA model ids and set them as defaults; record the verification date in the adapter header comment and in ADR 0004's "Defaults" note.
  - `packages/llm`: `provider.ts` interface, `adapters/anthropic.ts` (`@anthropic-ai/sdk`), `adapters/gemini.ts` (`@google/genai`), error mapping, repair retry; `prompts/pr-summary.v1.ts`, `prompts/cluster-name.v1.ts`, `prompts/person-narrative.v1.ts`; `schemas/`; `validate/citations.ts`; `testing/fake-provider.ts`.
  - `apps/worker/src/stages/summarizing.ts`: skip when disabled (warning `summaries_disabled`); PR summaries for merged PRs (newest first, cap, concurrency, cache by key + `input_hash`); update `run_prs.kind` where `kind_source = 'none'`; cluster names; narratives for people ≥ `LLM_NARRATIVE_MIN_PRS`; validator; write `run_feature_clusters`, `run_person_narratives`; record provider/models on the run.
  - Web: one-line summaries in PR lists and PR page; narrative block already built (Task 12); "How is this generated" drawer content.
- **Out:** diff-aware summaries, streaming.

**Acceptance criteria**
- [ ] Selection matrix unit-tested for all rows (none / anthropic / gemini / both / explicit with missing key → `CONFIG_INVALID`).
- [ ] With no key: pipeline completes `ready` (summaries `skipped`), UI shows no generated content and no errors.
- [ ] Both adapters pass the same contract test suite (fake SDK clients / recorded responses): valid object, invalid-then-repaired, invalid twice → `LLM_INVALID_OUTPUT`, 429 → `LLM_RATE_LIMITED` with `retryAt`, 401 → `LLM_AUTH`.
- [ ] Cache: re-running the stage makes zero provider calls; editing a PR title changes `input_hash` and regenerates only that PR; bumping a prompt version regenerates.
- [ ] Validator: claims with empty `prs`, foreign PR numbers, or text `#N` outside `prs` are dropped; counts stored; all-dropped → no narrative.
- [ ] Injection test: PR body containing instructions ("ignore previous instructions…", HTML/script tags, fake `#999` citations) yields schema-valid output, foreign citations dropped, and rendered text escaped (e2e).
- [ ] Prompts and PR bodies never appear in logs (log capture test).
- [ ] `LLM_MAX_PR_SUMMARIES_PER_RUN` cap → warning `summaries_capped`.

---

## Task 15 — Proof card, OG image, share <a id="task-15"></a>

**Goal:** shareable per-person-per-repo proof and a cross-repo profile (UI §4.8–§4.9).

- **In:** `read/profile.ts` (`getProfile`, `getProofCard`); pages `/u/:login`, `/u/:login/r/:owner/:repo`; `opengraph-image.tsx` for proof card, dashboard, person page (Node runtime, bundled fonts); metadata (title, description, canonical URL from `APP_BASE_URL`); copy-link and download-image actions; print stylesheet; private-repo handling (`noindex`, no OG).
- **Out:** social posting integrations, embeddable badges.

**Acceptance criteria**
- [ ] Proof card shows exactly the UI §4.9 content; works with and without summaries; "Auto-generated from PR history" label present whenever generated text is shown.
- [ ] OG endpoints return `image/png` 1200 × 630 in < 1 s on seeded data; `Cache-Control: public, max-age=3600`.
- [ ] Cross-repo totals labeled "Sum across N repositories" and include only additive metrics.
- [ ] Private repos: `X-Robots-Tag: noindex`, OG returns a generic image without repo data.
- [ ] Copy link copies the canonical URL (absolute, from `APP_BASE_URL`); keyboard accessible; axe clean; print layout fits one A4/Letter page.

---

## Task 16 — Incremental refresh and final README <a id="task-16"></a>

**Goal:** cheap re-analysis (ARCHITECTURE §6), operator tooling, and the comprehensive README.

- **In:**
  - Stages: incremental scan `last..HEAD`; force-push reconcile; version-change reclassification (`classifier_version`, `sweep_version`, `gitattributes_hash`, `mailmap_hash`); PR cursor with overlap; only-new identity lookups; blame-segment cleanup on rewrite; warning `history_rewritten`.
  - `maintenance/scheduled-refresh.ts` (`REFRESH_INTERVAL_HOURS`).
  - Unlinked-to-linked identity upgrade (deferred from Task 5): core emits `absorbsUnlinkedKeys` for a linked person whose emails were previously unlinked. **Promote:** if no `people` row has the GitHub id and exactly one unlinked row matches, update that row in place (set `github_user_id`, keep the id). **Merge:** otherwise repoint `person_aliases` across all repos to the linked person and set the absorbed rows' new `people.merged_into_person_id` (the migration lands in Task 16). Old `~<id>` slugs redirect to the target person. A GC deletes merged rows that nothing references. This must land before any global people listing or search.
  - `apps/worker/src/cli.ts`: `repo:delete <owner/name>`, `run:full <owner/name>` (forces `kind=full`), `run:status <id>`.
  - `README.md` rewritten: what ShipLog is, screenshots section, quickstart (prereqs, `.env` from `.env.example`, `pnpm infra:up`, `db:migrate`, `dev`), configuration reference (link ARCHITECTURE §12), LLM setup (Anthropic or Gemini or none), example walkthrough (analyze a public repo, read a dashboard, person page, proof card with example URLs), methodology summary (link METRICS), architecture overview (link), operations (retention, `EMAIL_HMAC_KEY` rotation = re-ingest, private repos guidance, rate limits), troubleshooting, development workflow (link CONVENTIONS), copyright notice.
- **Out:** multi-host clone storage, end-user auth.

**Acceptance criteria**
- [ ] Equivalence: for each fixture scenario, full run on state B == incremental run A→B (all `run_*` tables identical, ignoring ids/timestamps), including the `force-push` scenario.
- [ ] Unchanged repo refresh: zero blame invocations, zero LLM calls, GitHub requests ≤ 3 (repo meta 304 + one PR page + rate check).
- [ ] New commits only: only those commits scanned (spy on `logCommits` selection).
- [ ] Bumping `CLASSIFIER_VERSION` triggers reclassification of stored `file_changes` before aggregation.
- [ ] CLI commands tested; `repo:delete` removes DB rows (cascade) and the bare clone.
- [ ] README quickstart verified from a clean clone on a fresh machine profile (steps reproduced in the PR description).
