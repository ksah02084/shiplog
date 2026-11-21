# ShipLog Engineering Conventions

Every task follows these rules. When a rule blocks you, propose a change in a PR to this file — do not silently diverge.

Guiding style: **simple, readable, small functions; plain functions and factories; dependency injection through parameters; no premature abstraction.**

---

## 1. Toolchain

| Tool | Choice | Notes |
|---|---|---|
| Runtime | Node ≥ 22 (`engines`), `.nvmrc` = 24 | CI runs 22 and 24 |
| Package manager | pnpm 10 (`packageManager` field, Corepack) | `pnpm install --frozen-lockfile` in CI |
| Monorepo | pnpm workspaces + Turborepo 2 | Tasks: `build`, `dev`, `lint`, `typecheck`, `test`, `test:int` |
| Language | TypeScript (latest stable at Task 1), strict, ESM only (`"type": "module"`) | |
| Lint + format | Biome 2 (ADR 0007) | Single `biome.json` at root |
| Tests | Vitest (projects: `unit`, `integration`), Playwright (web smoke) | |
| Dev runner | `tsx watch` (worker), `next dev` (web) | |
| Worker build | `tsdown` → single ESM bundle in `apps/worker/dist` | |
| Versions | Exact pins (`save-exact=true` in `.npmrc`); upgrades in dedicated `chore/` PRs | |

Root scripts (all via Turborepo where per-package):

| Script | Does |
|---|---|
| `pnpm dev` | web + worker in watch mode |
| `pnpm build` | build all |
| `pnpm lint` | `biome ci .` |
| `pnpm format` | `biome check --write .` |
| `pnpm typecheck` | `tsc --noEmit` per package |
| `pnpm test` | unit tests (no services needed) |
| `pnpm test:int` | integration tests (needs `pnpm infra:up`) |
| `pnpm test:e2e` | Playwright smoke against seeded DB |
| `pnpm infra:up` / `infra:down` | `docker compose up -d --wait` (returns once both services are healthy) / `docker compose down` |
| `pnpm db:generate` / `db:migrate` / `db:seed` | drizzle-kit generate, migrate, demo seed (`db:seed:large` loads the 2k-person, 500-week performance dataset) |

## 2. Repository and package layout

```
.
├── apps/
│   ├── web/                     Next.js App Router
│   └── worker/                  BullMQ worker + CLI
├── packages/
│   ├── core/  config/  db/  git/  github/  llm/
├── docs/                        ARCHITECTURE, DATA_MODEL, METRICS, CONVENTIONS, UI, ROADMAP, adr/
├── .github/workflows/ci.yml
├── .github/pull_request_template.md
├── biome.json  turbo.json  pnpm-workspace.yaml  package.json  tsconfig.base.json  vitest.config.ts
├── docker-compose.yml  .env.example  .nvmrc  .npmrc  LICENSE
```

### 2.1 Package skeleton

```
packages/<name>/
├── package.json        name "@shiplog/<name>", "private": true, "type": "module", "license": "UNLICENSED", exports map
├── tsconfig.json       extends ../../tsconfig.base.json
├── src/
│   ├── index.ts        public surface: explicit named re-exports only (no `export *`)
│   ├── <feature>/      one folder per concept
│   │   ├── <thing>.ts
│   │   └── <thing>.test.ts      co-located unit tests
│   └── testing/        test helpers exported via "./testing" subpath (never imported by prod code)
└── test/               *.int.test.ts, fixtures/
```

Packages export **TypeScript source** (`"exports": { ".": "./src/index.ts" }`), consumed by Next (`transpilePackages`), `tsx`, `tsdown` and Vitest. No per-package build step.

### 2.2 Per-package layout

| Package | `src/` folders |
|---|---|
| core | `errors/`, `types/`, `repo-url/`, `classify/`, `identity/`, `history/` (trailers, conventional commits, reverts), `sweep/`, `churn/`, `areas/` (modules, lineage, tree), `ownership/` (bus factor, sampling), `metrics/` (formulas, `registry.ts`), `time/` (weeks, ranges), `util/` (`batched`, `mapConcurrent`, `sha256`, `hmacEmail`) |
| config | `shared.ts`, `web.ts`, `worker.ts`, `llm.ts`, `index.ts` |
| db | `client.ts`, `schema/` (one file per DATA_MODEL group), `read/` (one file per page/feature), `write/` (one file per stage), `commands/`, `testing/` (`reset.ts`, `seed.ts`, `factories.ts`); `migrations/` and `drizzle.config.ts` at package root |
| git | `run-git.ts`, `clone.ts`, `refs.ts`, `log/` (`format.ts`, `parse-log.ts`), `tree.ts`, `cat-file.ts`, `blame/` (`run-blame.ts`, `parse-incremental.ts`), `testing/fixture-repo.ts` |
| github | `client.ts`, `governor.ts`, `api.ts` (the `GithubApi` port), `queries/` (GraphQL documents as tagged strings + Zod response schemas), `repo-meta.ts`, `fetch-pull-requests.ts`, `fetch-pr-details.ts`, `fetch-issues.ts`, `resolve-emails.ts`, `map/` (API → core types), `testing/fake-github.ts` |
| llm | `provider.ts`, `select.ts`, `adapters/anthropic.ts`, `adapters/gemini.ts`, `prompts/*.v<N>.ts`, `schemas/`, `validate/citations.ts`, `testing/fake-provider.ts` |
| worker | `main.ts`, `deps.ts`, `dispatcher.ts`, `queue.ts`, `pipeline/` (`stages.ts`, `run-stage.ts`, `complete-run.ts`), `stages/<stage-name>.ts`, `maintenance/` (`gc-runs.ts`, `scheduled-refresh.ts`), `cli.ts` |
| web | `app/` (routes), `components/ui/` (shadcn), `components/charts/`, `components/data/` (tables, metric cells), `components/layout/`, `lib/` (`data.ts`, `urls.ts`, `format.ts`, `view-params.ts`, `config.ts`, `logger.ts`), `styles/globals.css` |

Inside a package, dependencies point downward: `index.ts` → feature folders → `util/`/`types/`. Feature folders may import each other only through their own exported functions, never in cycles.

## 3. Naming

| Thing | Style | Example |
|---|---|---|
| Files, folders | kebab-case | `parse-log.ts`, `fetch-pr-details.ts` |
| Unit / integration tests | `*.test.ts` / `*.int.test.ts` | `classify.test.ts` |
| Types, interfaces, React components | PascalCase, no `I` prefix | `RawCommit`, `PersonCard` |
| Functions, variables | camelCase, verbs for functions | `classifyPath`, `parseRepoUrl` |
| Booleans | `is/has/can/should` prefix | `isSweep` |
| Constants | SCREAMING_SNAKE | `CLASSIFIER_VERSION` |
| Zod schemas | `<Name>Schema`, inferred type `<Name>` | `PrSummarySchema` / `PrSummary` |
| DB tables/columns | snake_case (DATA_MODEL) | `run_person_stats.active_weeks` |
| Env vars | SCREAMING_SNAKE | `GITHUB_TOKEN` |
| Error / warning codes | SCREAMING_SNAKE / snake_case | `REPO_TOO_LARGE` / `history_truncated` |
| Branches | `<type>/<NN>-<slug>` | `feat/04-git-layer` |

Other rules: named exports only (default exports only where Next.js requires: `page.tsx`, `layout.tsx`, `opengraph-image.tsx`, `route.ts` handlers are named). Prefer union string literals over TS `enum` (`erasableSyntaxOnly`). No abbreviations except `pr`, `id`, `url`, `sha`, `db`, `llm`.

## 4. Error handling — throw typed errors

Decision (ADR 0009): **throw `AppError`; do not return Result objects internally.** Absence is not an error: return `null`/`undefined`.

### 4.1 The error type (`@shiplog/core`)

```ts
export type ErrorCode =
  | 'INVALID_REPO_URL' | 'REPO_NOT_FOUND' | 'REPO_PRIVATE_NOT_ALLOWED' | 'REPO_TOO_LARGE' | 'REPO_EMPTY'
  | 'CAPACITY_EXCEEDED' | 'RATE_LIMITED' | 'INVALID_INPUT' | 'CONFIG_INVALID'
  | 'GIT_FAILED' | 'GIT_TIMEOUT' | 'GIT_PARSE_ERROR' | 'CLONE_TIMEOUT'
  | 'GITHUB_RATE_LIMITED' | 'GITHUB_UNAVAILABLE' | 'GITHUB_AUTH' | 'GITHUB_NOT_FOUND' | 'GITHUB_BAD_RESPONSE'
  | 'LLM_RATE_LIMITED' | 'LLM_UNAVAILABLE' | 'LLM_INVALID_OUTPUT' | 'LLM_REFUSED' | 'LLM_AUTH'
  | 'LLM_BAD_REQUEST' | 'LLM_MODEL_UNAVAILABLE'
  | 'ABORTED' | 'INTERNAL';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;          // default from ERROR_DEFAULTS[code]
  readonly retryAt?: Date;              // rate limits
  readonly details?: Readonly<Record<string, unknown>>; // safe to log; never secrets/emails
  constructor(code: ErrorCode, message: string, opts?: {
    cause?: unknown; retryable?: boolean; retryAt?: Date; details?: Record<string, unknown>;
  });
}

export function isAppError(e: unknown, code?: ErrorCode): e is AppError;
export function toAppError(e: unknown): AppError;     // unknown → INTERNAL (keeps cause)
export function userMessage(code: ErrorCode): string; // safe, user-facing copy
```

### 4.2 Rules
1. Throw `AppError` for every failure a caller or boundary might act on. Never throw strings or plain objects.
2. Adapters wrap third-party errors at their boundary with `cause` (`new AppError('GITHUB_UNAVAILABLE', 'graphql 502', { cause: err })`). Third-party error types never escape a package.
3. `catch` only to: translate (adapter boundary), add context and rethrow, or handle at an app boundary. Never swallow; a deliberate ignore needs a comment and a `warn` log.
4. Expected non-error variants are discriminated unions in return types, e.g. `requestAnalysis` → `{ kind: 'created' | 'existing_active' | 'cooldown'; runId }`.
5. `error.message` is developer-facing; UI copy comes from `userMessage(code)`.
6. App boundaries map errors as in ARCHITECTURE §9. Server actions return `{ ok: true, … } | { ok: false, code, message }` — the only place a result object appears, because it crosses a serialization boundary.

### 4.3 Run warning codes
Degradations that do not fail a run are `RunWarning { code, message, data? }` appended to `runs.warnings`: `history_truncated`, `history_rewritten`, `prs_truncated`, `issues_unavailable`, `ownership_sampled`, `ownership_budget_exceeded`, `blame_files_timed_out`, `area_weekly_depth_limited`, `identities_partially_resolved`, `summaries_disabled`, `summaries_capped`, `summaries_partial`, `llm_auth_failed`, `llm_model_unavailable`, `summaries_rate_limited`, `narratives_capped`. The UI has copy for each (`packages/core/src/errors/warnings.ts`, exported from `@shiplog/core`).

## 5. Validation — Zod at boundaries

Validate with Zod (v4) **where data enters a trust boundary**, and nowhere else:

| Boundary | Schema location |
|---|---|
| Environment | `@shiplog/config` |
| Server action inputs, route params, search params | `apps/web/lib/view-params.ts` |
| BullMQ job payloads | `apps/worker/src/queue.ts` |
| GitHub API responses (fields we use) | `@shiplog/github/queries/*` |
| LLM outputs | `@shiplog/llm/schemas/*` |
| jsonb columns on write | `@shiplog/db/schema` (`$type<T>()` + schema parse in write functions) |

Internal function calls between typed modules are not re-validated. Types are inferred from schemas (`z.infer`), never duplicated by hand. Parse failures at a boundary become `AppError` with a code appropriate to the boundary (`CONFIG_INVALID`, `GITHUB_BAD_RESPONSE`, `LLM_INVALID_OUTPUT`) or a 400/404 in web.

## 6. Configuration

- One validated config module per app, built from `@shiplog/config`: `loadWebConfig(env)`, `loadWorkerConfig(env)`. Shared pieces composed from `shared.ts`.
- Called **once** at startup (worker `main.ts`; web `lib/config.ts` with `import 'server-only'`, memoized). Failure → print every issue, exit code 1. Fail fast; never default a required secret.
- Returns a deep-frozen, typed object. Packages receive the slices they need as parameters; **packages never read `process.env`** (lint-enforced).
- Booleans accept only `true`/`false`; numbers are coerced and range-checked; URLs validated.
- `.env.example` lists every variable (names, defaults, comments) — no values for secrets. Adding a variable = update `.env.example` + ARCHITECTURE §12 in the same PR.

## 7. Logging

- pino, JSON output; `pino-pretty` only as a dev transport.
- Apps create the root logger (`createLogger(config)`); packages accept a minimal `Logger` interface defined in core (`debug|info|warn|error|child`) — packages do not depend on pino.
- Structured fields, short lowercase messages: `log.info({ runId, commits: 1203, durationMs }, 'history scanned')`.
- Standard fields: `runId`, `repoId`, `stage`, `jobId`, `attempt`, `durationMs`, `err` (pino serializer; include `code`).
- Levels: `error` = needs human attention; `warn` = degraded but continuing; `info` = lifecycle (a few lines per stage); `debug` = details. No logging in hot loops.
- **Never log**: tokens/keys, raw emails, PR/issue bodies, prompts, LLM outputs, full GitHub responses. Log lengths, counts, hashes. pino `redact` covers `*.token`, `*.apiKey`, `*.authorization`, `headers.authorization`, `*.email`.
- `console.*` is forbidden outside `scripts/` (lint).

## 8. Code style and structure

- **Small functions**: aim for < 40 lines and one job. Extract pure computations into `core`.
- **Pure core**: core functions take everything they need as arguments — including `now`/`asOf` dates and seeds. No IO, no globals.
- **Dependency injection = parameters.** Signature pattern: `doThing(deps, input)` where `deps` is a small object of the collaborators actually used. Factories create configured clients: `createGithubApi(cfg, { fetch, logger })`. No DI containers, decorators, or service locators. The only place that wires everything is the app composition root (`apps/worker/src/deps.ts`, `apps/web/lib/data.ts`).
- **Interfaces only for real seams**: `GithubApi`, `LlmProvider`, `GitRunner`, `Clock`, `Logger` — things tests fake or that have multiple implementations. Do not create an interface for a single implementation otherwise.
- **No classes** except `AppError` and where a library requires one. Prefer modules of functions and plain objects.
- **Streams**: large sequences are `AsyncIterable<T>`; use `batched(iter, 1000)` for DB writes. Never `Array.from` a whole git log.
- **Concurrency**: `mapConcurrent(items, limit, fn, { signal })` from core; every long operation accepts an `AbortSignal`.
- **Time**: UTC everywhere; ISO strings at JSON boundaries; `Date` objects internally; week math only through `core/time`.
- **No floating promises**; `await` or explicitly `void` with a comment.
- **Comments** explain *why*, not *what*. Every non-obvious heuristic links to its METRICS.md section.
- **No dead code, no speculative options.** Add a parameter when the second caller needs it.

## 9. Data access

- Drizzle query builder by default; `sql` template for aggregates/window functions, always with typed result mapping. No string-concatenated SQL.
- Read functions (`@shiplog/db/read`): `(db, params) → Promise<Dto | null>`; return plain DTOs shaped for the page, never Drizzle row types. One file per page area (`read/dashboard.ts`, `read/person.ts`, …). Every function takes an explicit `runId` (except run/repo resolution).
- Write functions (`@shiplog/db/write`): batched upserts (`onConflictDoUpdate` / `DoNothing`), 1,000 rows per statement; per-run writes are `DELETE … WHERE run_id` + insert in a transaction (idempotency, ARCHITECTURE §4.3).
- Transactions are explicit and short; no network calls inside a transaction.
- Every new query used by a page has an integration test against seeded data and an index that supports it (check with `EXPLAIN` in review for large tables).

## 10. Web conventions

- React Server Components by default. `'use client'` only on interactive leaves (charts, ⌘K, range picker, drawers, copy button, progress poller).
- Pages fetch through `apps/web/lib/data.ts`, which wraps `@shiplog/db/read` with the shared `db` instance. Data access from client components is limited to the status route.
- Search params parsed with Zod in `lib/view-params.ts` (`range`, `tab`, `sort`, `dir`); invalid values fall back to defaults (no error page).
- All internal links built with `lib/urls.ts` (`repoPath`, `personPath`, `areaPath`, `prPath`, `proofCardPath`) preserving `range`. Never concatenate route strings in components.
- Numbers formatted only through `lib/format.ts` (`Intl.NumberFormat`, tabular figures, compact for > 10k).
- Styling via Tailwind utilities bound to CSS-variable tokens (UI.md). No raw hex values in components; no inline styles except chart dimensions.
- Accessibility: every interactive element keyboard reachable with visible focus; charts have table alternatives; `aria-label` on icon buttons.

## 11. Testing

| Layer | Kind | Runs in | Tools |
|---|---|---|---|
| core | unit, exhaustive | `pnpm test` | Vitest |
| config, llm validator, git parsers (string fixtures) | unit | `pnpm test` | Vitest |
| db | integration (real Postgres) | `pnpm test:int` | Vitest + `@shiplog/db/testing` |
| git | integration (real git, generated fixture repos in tmp dirs) | `pnpm test:int` | fixture-repo builder |
| github | unit with `FakeGithubApi` + recorded JSON fixtures; governor unit tests | `pnpm test` | |
| llm adapters | unit with injected fake SDK clients / recorded responses | `pnpm test` | |
| worker pipeline | integration: fixture repo + fake GitHub + fake LLM → golden JSON of run tables | `pnpm test:int` | |
| web | unit for `lib/*`; read-query integration tests; Playwright smoke on seeded DB | `test`, `test:int`, `test:e2e` | |

Rules:
- **No network** in any test. GitHub and LLM are always faked. git runs locally only.
- Deterministic: `TZ=UTC`, injected clock, seeded randomness, fixture commits with fixed `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE`.
- Fixture repo builder (`@shiplog/git/testing`): declarative steps (`commit`, `rename`, `delete`, `branch`, `merge`, `squash`, `forcePush`), authors with explicit emails, trailers, `.mailmap`, `.gitattributes`. Scenarios live in `packages/git/test/fixtures/scenarios.ts` and are reused by worker tests.
- **Must be tested**: each classification rule and sweep rule; identity resolution rules and conflicts; log parser edge cases (root commit, empty commit, binary, rename, copy, paths with spaces/unicode/newlines, very long subjects); every metric formula against a hand-computed fixture; bus factor and risk; churn; lineage; citation validator; provider selection; rate governor decisions; run lifecycle (retry, delay on rate limit, idempotent stage re-run, superseded, atomic flip); each read query.
- Golden files (`*.golden.json`) only for pipeline outputs; changes must be reviewed line by line in PRs.
- Coverage gate: `packages/core` ≥ 90% lines (CI-enforced). Others: no gate; reviewers check the must-test list.
- Database integration tests use `TEST_DATABASE_URL` (default: the local `shiplog_test` database; the same URL in CI) and never read `DATABASE_URL`. Each file calls `setupTestDb()` from `@shiplog/db/testing` in `beforeAll` (opens the connection and applies pending migrations), `resetDb(db)` (one `TRUNCATE … RESTART IDENTITY CASCADE`) in `beforeEach`, and `closeDb(db)` in `afterAll`. Both helpers refuse to run unless the database name ends in `_test`. The integration project runs files serially and has no global database setup, so non-DB integration tests need no Postgres.

## 12. Lint, format, TypeScript

- Biome (`biome.json`): formatter — 2 spaces, single quotes, semicolons, trailing commas `all`, line width 100, LF. Organize imports enabled.
- Lint: `recommended` plus: `noExplicitAny: error`, `noNonNullAssertion: warn`, `useImportType: error`, `noDefaultExport: error` (overridden for Next.js special files and config files), `noConsole: error` (allowed in `scripts/`), `noProcessEnv: error` in `packages/**` except `packages/config`, `noDangerouslySetInnerHtml: error`, a11y recommended, `useExhaustiveDependencies: error`, floating-promise rule if available in the pinned version.
- `noRestrictedImports` overrides implement ARCHITECTURE §3.1 (core: forbidden `node:fs|child_process|net|http|https|os`; adapters: forbidden sibling adapters; web: forbidden `@shiplog/git|github|llm`, `@shiplog/db/write|schema`, `bullmq`, `drizzle-orm`, `node:child_process`).
- `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`, `erasableSyntaxOnly`, `module: "Preserve"`, `moduleResolution: "Bundler"`, `target: "ES2023"`, `lib: ["ES2023"]` (+ `DOM` in web), `skipLibCheck: true`, `noEmit: true`. Relative imports are extensionless.
- No `// @ts-ignore`; `// @ts-expect-error` only with a reason. `biome-ignore` only with a reason.

## 13. Git workflow

### 13.1 Branches
- `main` is protected: PR + green CI required, squash-merge only, linear history.
- One branch per roadmap task: `feat/NN-slug`, `docs/NN-slug`, `chore/NN-slug`, `fix/NN-slug` (`NN` = two-digit task number; follow-up fixes reuse the task number: `fix/08-churn-window`).

### 13.2 Commits
- Conventional Commits: `type(scope): summary` — imperative, lowercase, no trailing period, ≤ 72 chars.
- Types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`, `build`, `ci`.
- Scopes: `core`, `config`, `db`, `git`, `github`, `llm`, `worker`, `web`, `ci`, `deps`, `docs`, `repo`.
- Body (optional): why, not what; wrapped at 72.
- **No trailers** of any kind (`Co-authored-by`, `Signed-off-by`, etc.).
- The PR's squash title follows the same format, e.g. `feat(git): add streaming log parser with fixture harness`.

### 13.3 Pull request description (`.github/pull_request_template.md`)

```markdown
## Summary
<!-- What and why, 2–5 lines. -->

## Roadmap task
Task NN — <title> (docs/ROADMAP.md#task-NN)

## Changes
- 

## How to test
<!-- Commands and expected results. -->

## Acceptance criteria
<!-- Paste the task's checklist from ROADMAP.md and tick each item. -->
- [ ] 

## Docs
- [ ] ARCHITECTURE / DATA_MODEL / METRICS / UI updated, or not needed
- [ ] ADR added for any new decision, or not needed

## Checklist
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass locally
- [ ] Integration tests pass (`pnpm test:int`) if db/git/worker touched
- [ ] Migration included for schema changes
- [ ] `.env.example` updated for new env vars
- [ ] No secrets, tokens, or raw emails in code, fixtures, or logs
- [ ] Screenshots (light + dark) for UI changes
```

## 14. Documentation
- Decisions that change ARCHITECTURE or contradict an ADR need a new ADR (`docs/adr/NNNN-slug.md`, Context / Decision / Consequences). Superseded ADRs are marked, not deleted.
- Schema changes update DATA_MODEL.md; metric changes update METRICS.md and the registry — in the same PR.
- Public functions in package `index.ts` get a one-line TSDoc summary.

## 15. Definition of done (every task)
1. All acceptance criteria in ROADMAP for the task are checked.
2. CI green (lint, typecheck, unit, integration, build; e2e when web is touched).
3. Docs updated per §14.
4. No TODOs without a linked roadmap task number (`// TODO(task-16): …`).
5. Reviewed against ARCHITECTURE §3.1 dependency rules.
