# ShipLog

> ShipLog — see who shipped what.

Paste a GitHub repository URL and ShipLog shows who contributed, which parts of the codebase each person built, and the honest impact of their work. Each person gets an evidence-backed profile and a shareable proof card. There is no single score: impact is shown along six separate dimensions, and every number links back to the pull requests, files, or commits it came from.

**Contents:** [Features](#features) · [Screenshots](#screenshots) · [Quickstart](#quickstart) · [AI summaries](#ai-summaries-optional) · [Example walkthrough](#example-walkthrough) · [How the numbers work](#how-the-numbers-work) · [Architecture](#architecture) · [Configuration](#configuration) · [Operations](#operations) · [Troubleshooting](#troubleshooting) · [Development](#development) · [License](#license)

---

## Features

- **Contributors, not just commit counts.** Authors and `Co-authored-by` credits, with bots listed separately.
- **Code that survives.** Shares of current code come from `git blame` at HEAD. Generated, vendored, lockfile, binary, and mass-formatting changes are excluded from line counts.
- **Areas and modules.** A treemap and a module tree show what each part of the codebase is, who owns it, and where knowledge is concentrated (bus factor).
- **Delivery and collaboration.** Merged PRs by kind, substantive reviews, first responses, issues closed via PRs, and who reviews whom.
- **Six impact dimensions.** Footprint, knowledge concentration, delivery, collaboration, durability, and sustainability. They are never combined, weighted, or ranked.
- **A "how is this computed" drawer** on every metric, linked to the [methodology](docs/METRICS.md).
- **Fast re-analysis.** Incremental refresh processes only new commits, changed PRs, and changed files. A force-push triggers a reconcile.
- **Scheduled refresh.** Opt-in with `REFRESH_INTERVAL_HOURS`.
- **Identity merge.** When a person's unlinked emails later resolve to a GitHub account, the records are merged automatically and old links redirect.
- **Optional AI summaries.** PR one-liners, feature names, and person narratives. Every claim cites the person's own PRs. The app works fully without a key.
- **Proof cards.** Per-repository cards with print styles and a downloadable image.
- **⌘K** (Ctrl+K) to jump to people, areas, PRs, and repositories.
- **Private repositories**, opt-in, with `noindex` and generic titles.
- **Operator CLI** to delete a repository, queue a full re-analysis, and check run status.

---

## Screenshots

Screenshots are captured from the demo seed (`pnpm db:seed`, then open `/r/demo/shiplog-demo`). They are not checked in yet; uncomment the lines below once the files exist.

- Dashboard: `docs/screenshots/dashboard.png`
- Person page: `docs/screenshots/person.png`
- Proof card: `docs/screenshots/proof-card.png`
- Area page: `docs/screenshots/area.png`

<!--
![Repository dashboard](docs/screenshots/dashboard.png)
![Person page](docs/screenshots/person.png)
![Proof card](docs/screenshots/proof-card.png)
![Area page](docs/screenshots/area.png)
-->

---

## Quickstart

### Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 24 (`.nvmrc`); 22.18 or newer also works (`engines`) | CI runs both 22 and 24 |
| pnpm | 10.34.9 (`packageManager` in `package.json`) | Provided by Corepack |
| Docker | Docker Desktop or Docker Engine with Compose v2 | Runs Postgres 18 and Redis 8 |
| git | 2.32 or newer | The worker checks this at startup and refuses to start if it is older |

### Steps

1. **Clone the repository.**

   ```bash
   git clone https://github.com/lazyengineer-eth/shiplog.git shiplog
   cd shiplog
   ```

2. **Enable pnpm and install dependencies.** Corepack reads the pinned pnpm version from `package.json`.

   ```bash
   corepack enable
   pnpm install
   ```

3. **Create your environment file** at the repository root.

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set these values. Never commit this file.

   - **`GITHUB_TOKEN`** (required). See [Creating a GitHub token](#creating-a-github-token).
   - **`EMAIL_HMAC_KEY`** (required, at least 32 characters). Generate one and paste the output:

     ```bash
     openssl rand -hex 32
     ```

     ```dotenv
     EMAIL_HMAC_KEY=<output of openssl rand -hex 32>
     ```

   - **`DATABASE_URL`**, **`REDIS_URL`**, and **`APP_BASE_URL`** already have working local defaults:

     ```dotenv
     DATABASE_URL=postgres://shiplog:shiplog@localhost:5432/shiplog
     REDIS_URL=redis://localhost:6379
     APP_BASE_URL=http://localhost:3000
     ```

     Change them only if you change ports or hosts. `APP_BASE_URL` is used for every absolute link, including proof-card links you copy.

4. **Start Postgres and Redis.** The command returns once both services are healthy.

   ```bash
   pnpm infra:up
   ```

5. **Apply the database migrations.**

   ```bash
   pnpm db:migrate
   ```

6. **Start the web app and the worker.**

   ```bash
   pnpm dev
   ```

7. **Open** [http://localhost:3000](http://localhost:3000), paste `https://github.com/sindresorhus/is-plain-obj` (or `sindresorhus/is-plain-obj`), and submit.

**Optional: look at a demo first.** This loads a fixed dataset without analyzing anything and needs no GitHub access:

```bash
pnpm db:seed
```

Then open [http://localhost:3000/r/demo/shiplog-demo](http://localhost:3000/r/demo/shiplog-demo).

To stop the containers later, run `pnpm infra:down`.

### Creating a GitHub token

Create the token at **GitHub → Settings → Developer settings → Personal access tokens**.

- **Fine-grained token (recommended).** Set the resource owner to yourself or your organization.
  - Public repositories only: choose **Public Repositories (read-only)** under repository access. That is enough for public repos.
  - Private repositories (also needs `ALLOW_PRIVATE_REPOS=true`): choose the specific repositories and grant read-only access to **Metadata**, **Contents**, **Pull requests**, and **Issues**.
- **Classic token.** Use the `public_repo` scope for public repositories. Private repositories need the `repo` scope, which is broader; prefer a fine-grained token.

Put the token in `.env`:

```dotenv
GITHUB_TOKEN=github_pat_xxx
```

Classic tokens start with `ghp_`; the value above is a placeholder.

---

## AI summaries (optional)

Summaries are optional. Without a provider key, everything else works and only the generated text is skipped. Pick one provider:

**Anthropic**

```dotenv
ANTHROPIC_API_KEY=sk-ant-xxx
# Optional overrides. Defaults: fast = claude-haiku-5-5, smart = claude-sonnet-5-5
# LLM_FAST_MODEL=claude-haiku-5-5
# LLM_SMART_MODEL=claude-sonnet-5-5
```

**Gemini, paid tier (defaults)**

```dotenv
GEMINI_API_KEY=AIza-xxx
# Defaults: fast = gemini-4-hydrogen, smart = gemini-4-neon (paid tier only)
```

**Gemini, free tier**

```dotenv
GEMINI_API_KEY=AIza-xxx
# gemini-4-neon needs a paid tier, so use the fast model for the smart tier too
LLM_SMART_MODEL=gemini-4-hydrogen
```

**No provider (default).** Leave both keys empty. The summarizing stage is skipped, and the UI hides generated text.

### Provider selection

| `LLM_PROVIDER` | Keys present | Result |
|---|---|---|
| unset | one key | that provider |
| unset | both keys | `anthropic` (logged at startup) |
| unset | none | disabled |
| `anthropic` or `gemini` | matching key missing | startup fails with `CONFIG_INVALID` |

Two tiers are used. The **fast** tier writes per-PR one-liners. The **smart** tier names feature clusters and writes person narratives. Override a tier with `LLM_FAST_MODEL` or `LLM_SMART_MODEL`.

### Cost controls

| Variable | Default | Effect |
|---|---|---|
| `LLM_CONCURRENCY` | `4` | Provider calls in flight per phase of one run |
| `LLM_MAX_PR_SUMMARIES_PER_RUN` | `2000` | Newest merged PRs summarized per run; the rest are skipped with a warning |
| `LLM_NARRATIVE_MIN_PRS` | `3` | Summarized merged PRs a person needs before getting a narrative |
| `LLM_MAX_NARRATIVES_PER_RUN` | `200` | People given a narrative per run, most merged PRs first |
| `LLM_RATE_LIMIT_BUDGET_MS` | `1800000` (30 min) | How long a run may wait out provider rate limits before it stops calling the provider |

### How the output is checked

- Every narrative claim must cite PRs that the person authored or co-authored in this run. Claims with missing or foreign citations are dropped, and the person's "How is this generated" drawer shows how many were dropped.
- PR text is treated as untrusted data and rendered as plain text.
- Generated text is labeled **"Auto-generated from PR history"** wherever it appears.
- Results are cached, so a refresh only calls the provider for new or changed inputs.

---

## Example walkthrough

This walkthrough uses the public repository `sindresorhus/is-plain-obj`. Replace `<login>` and other placeholders with values from the pages you see.

### 1. Paste the URL

On the landing page at `http://localhost:3000/`, paste `https://github.com/sindresorhus/is-plain-obj` and submit. ShipLog starts a run and redirects to the progress page.

### 2. Watch the progress page

`/r/sindresorhus/is-plain-obj/analyzing?run=<id>` lists the stages in order. Each one shows its state, progress, and duration.

| Stage | What it does |
|---|---|
| `cloning` | Reads repository metadata from GitHub, checks size and visibility, and makes a bare clone (or fetches an existing one) |
| `scanning_history` | Reads every non-merge commit and its file changes; classifies files; flags sweep commits and reverts |
| `resolving_identities` | Links commit emails to GitHub accounts using `.mailmap`, noreply addresses, and GitHub lookups |
| `fetching_github` | Fetches pull requests, reviews, changed files, commits, and linked issues |
| `aggregating` | Computes all counts, the area tree, PR credit, and feature clusters |
| `analyzing_ownership` | Runs `git blame` on files at HEAD to measure surviving code and bus factor |
| `summarizing` | Writes AI summaries if a provider is configured; otherwise shows "skipped" |

If GitHub's rate limit is reached, the stage shows **Paused until HH:MM (GitHub rate limit)** and resumes by itself. When the run finishes, the page moves to the dashboard. A failed run shows the error and a **Try again** button.

### 3. Read the dashboard

`/r/sindresorhus/is-plain-obj` is the main view. Top to bottom:

1. **Header.** Repository, description, a **Data as of** line with the analyzed commit, a range picker, and a **Refresh** button. Refresh is disabled, with a tooltip, during the cooldown or while a run is active.
2. **Facts row.** Contributors, merged PRs, commits, effective lines (`+added / −removed`), and modules at risk. Each has a sparkline and a drawer link.
3. **Weekly activity.** Stacked bars by week. Switch to **Table** for the exact numbers. Use `?metric=prs`, `?metric=commits`, or `?metric=lines` to change the measure.
4. **People.** The top 20 people by merged PRs, with reviews, commits, effective lines, share of current code, and last activity. Sort any column.
5. **Areas.** A treemap of modules and a knowledge-risk list. Each tile's size is its surviving lines, and its color is the top owner. Outlined tiles are modules with a single owner or no active owner. The dashboard's ownership figures are HEAD snapshots, so they stay the same whatever range you pick.
6. **Feature clusters.** Groups of related PRs, named by AI summaries when a provider is configured.
7. **Recent merged PRs.** The last ten, with kind and authors.
8. **Automated contributors.** Bots, collapsed by default, with their counts.

Use `?range=12m` or `?range=YYYY-MM..YYYY-MM` to narrow the time window. Additive counts follow the range. Snapshot figures, such as current code and bus factor, do not.

### 4. Open a person

`/r/sindresorhus/is-plain-obj/people/<login>` shows one contributor in this repository.

- **Header.** Name, `@login`, first and last contribution, active weeks, and a **Proof card** button for linked accounts.
- **Overview tab.**
  - An optional narrative with themes and PR chips. Each chip links to its PR.
  - Six impact cards: Footprint, Knowledge concentration, Delivery, Collaboration, Durability, and Sustainability. Each has two to four facts, up to five evidence links, and a "How is this computed" drawer.
  - **Works most with**: who they review and who reviews them.
  - An activity chart and a list of feature clusters.
- **PRs tab** (`?tab=prs`). Credited PRs, with role (author or co-author), kind, and merge date.
- **Reviews tab** (`?tab=reviews`). PRs reviewed, with substantive and approval markers.
- **Areas tab** (`?tab=areas`). Where the person has surviving code. The treemap shades each module by the person's share of that module's own files.

Unlinked identities use `~<id>` in place of the login, for example `/r/sindresorhus/is-plain-obj/people/~123`.

### 5. Open an area

`/r/sindresorhus/is-plain-obj/areas` is the root. Deeper paths follow the directory tree, for example `/r/sindresorhus/is-plain-obj/areas/<path>`.

- **Breadcrumb** back to the root.
- **Ownership bar and owners table.** Who owns the lines in this subtree. The table is always visible and is the text alternative to the bar.
- **Module panel** (module areas only). Bus factor, risk level, and top owner for this module's own files.
- **Sub-areas table.** Files, ownership lines, top owner, and bus factor for each child.
- **Weekly activity and PR list.** The PR list is paginated at 25 and follows the range.

### 6. Open a PR

`/r/sindresorhus/is-plain-obj/prs/<number>` shows the title, kind, state, credited authors (with role), who merged it (labeled "merged by" and not credited), time to merge, a summary if one exists, the areas it touched, and a file table. Each file shows its class and, if its lines were excluded, the reason. The page also lists reviews, linked issues, and landing commits. The PR body is not rendered.

### 7. Use ⌘K

Press ⌘K (Ctrl+K on Windows and Linux), or click the search button. Inside a repository, it searches that repository's people, areas, and PRs. Type `#123` to jump to a PR. Outside a repository, it searches repositories and people across all analyzed repositories. It also offers **Toggle theme**, **Copy link**, and **Go to methodology**.

### 8. View a cross-repository profile and proof card

- **Profile:** `/u/<login>` lists one card per analyzed public repository where the person has activity. Totals are labeled "Sum across N repositories" and contain only additive counts, never shares or ratios.
- **Proof card:** `/u/<login>/r/sindresorhus/is-plain-obj` shows one page for one repository: role (top areas), facts, an optional narrative, the period, and links to the methodology and the full person page.
- **Share:** **Copy link** copies an absolute URL built from `APP_BASE_URL`, so set it to your public address before sharing. **Download image** gets the 1200 × 630 image for social previews.
- **Print:** use the browser's print command (⌘P or Ctrl+P). The card prints on one A4 or Letter page without the site header.

Proof cards for private repositories show a "Private repository" badge, have no image download, and are not indexed.

---

## How the numbers work

ShipLog follows the full methodology in [docs/METRICS.md](docs/METRICS.md). The in-app copy is at `/methodology`. In short:

- **Surviving code.** Lines are counted from `git blame` at HEAD, so "share of current code" is what the person wrote that is still in the repository. Moved and copied lines keep their original author. Whitespace-only changes are ignored.
- **Effective lines.** Only source, test, docs, and config changes count. Generated, vendored, lockfile, and binary files are excluded. So are sweep commits (mass formatting or codemods) and single file changes with more than 5,000 added or deleted lines. Excluded lines are reported, not hidden.
- **Credit.** The commit author and `Co-authored-by` trailers share credit. Line counts are split `1/n` among the n credited people. A squash merge credits the PR's authors and co-authors. Committers and the person who clicked merge are not credited for authorship.
- **Reviews.** A review is *substantive* if it requests changes, has inline comments, or has a real body. Reviews are counted per PR, not per comment.
- **Bus factor.** The smallest number of people who together own at least half of a module's surviving lines. A module with a single owner (and at least 200 lines) is flagged as a knowledge risk. A module is flagged as *orphaned* when all of its top owners have been inactive for more than 180 days. These flags describe risk to the project, not performance.
- **Bots** are excluded from headline numbers.
- **No composite score.** The six impact dimensions are never added, weighted, or ranked.

---

## Architecture

```
Browser ──▶ apps/web (Next.js) ──▶ Postgres 18 ◀── apps/worker ◀──▶ Redis 8 (BullMQ)
                                                       │
                                                       ├──▶ git CLI ──▶ bare clones (DATA_DIR)
                                                       ├──▶ api.github.com
                                                       └──▶ Anthropic / Gemini (optional)
```

- **`apps/web`** renders pages from the database. It never calls GitHub, git, or an LLM. Its only writes are the "analyze" request, which inserts a queued run.
- **`apps/worker`** claims queued runs, executes the stages through BullMQ, and writes results. Postgres is the hand-off: a Redis outage does not lose a run.
- **Postgres** holds the base facts (repository-scoped and incremental) and immutable per-run aggregates. A repository's `current_run_id` pointer flips atomically, so readers never see half-computed data.

### Packages

| Package | Role |
|---|---|
| `@shiplog/core` | Pure domain logic: error codes, URL parsing, file classification, identity rules, sweeps, churn, bus factor, module tree, metric formulas |
| `@shiplog/config` | Validated environment loading for each app |
| `@shiplog/db` | Drizzle schema, migrations, read queries, write repositories, and the `requestAnalysis` command |
| `@shiplog/git` | git CLI runner, clone and fetch, streaming log and blame parsers |
| `@shiplog/github` | Octokit client, rate governor, GraphQL queries, email-to-user resolution |
| `@shiplog/llm` | `LlmProvider` interface, Anthropic and Gemini adapters, prompts, citation validator |
| `apps/web` | Next.js UI, server actions, status route, image routes |
| `apps/worker` | Dispatcher, pipeline stages, maintenance jobs, operator CLI |

The dependency rules are enforced by lint: `core` has no I/O, packages never read `process.env`, and `apps/web` never imports git, GitHub, LLM, or write code.

Full design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Data model: [docs/DATA_MODEL.md](docs/DATA_MODEL.md). UI spec: [docs/UI.md](docs/UI.md). Decisions: [docs/adr/](docs/adr/README.md).

---

## Configuration

The most important variables are below. Required means the app will not start without them. The complete list, with every default, is in [ARCHITECTURE §12](docs/ARCHITECTURE.md#12-configuration-env-var-names), and [`.env.example`](.env.example) lists them all with comments.

| Variable | Used by | Required | Default | Purpose |
|---|---|---|---|---|
| `DATABASE_URL` | both | yes | none (local value in `.env.example`) | Postgres connection string |
| `APP_BASE_URL` | web | yes | none (`http://localhost:3000` locally) | Public base URL for absolute links |
| `REDIS_URL` | worker | yes | none (local value in `.env.example`) | BullMQ connection string |
| `GITHUB_TOKEN` | worker | yes | none | GitHub API and clone access (secret) |
| `EMAIL_HMAC_KEY` | worker | yes | none; at least 32 characters | Keyed hashing of commit emails (secret) |
| `ALLOW_PRIVATE_REPOS` | worker | no | `false` | Allow analysis of private repos the token can read |
| `DATA_DIR` | worker | no | `.data` | Where bare clones are stored |
| `WORKER_CONCURRENCY` | worker | no | `2` | Concurrent worker jobs |
| `REFRESH_COOLDOWN_MINUTES` | web | no | `60` | Minimum wait between refreshes of one repo |
| `MAX_ACTIVE_RUNS` | web | no | `20` | Runs allowed to be queued or running at once |
| `REFRESH_INTERVAL_HOURS` | worker | no | `0` (off) | Scheduled refresh interval |
| `RUN_RETENTION` | worker | no | `2` (minimum 2) | Completed runs kept per repo |
| `GITHUB_RATE_RESERVE` | worker | no | `250` | Requests kept in reserve before pausing for the GitHub rate limit |
| `TRUSTED_PROXY_HOPS` | web | no | `0` | Reverse proxies in front of the web app (for search rate limiting) |
| `MAX_REPO_SIZE_MB`, `MAX_COMMITS`, `MAX_PRS` | worker | no | `2048`, `300000`, `20000` | Scale guardrails ([Operations](#large-repository-guardrails)) |
| `LLM_PROVIDER` | worker | no | auto | `anthropic` or `gemini`; see [provider selection](#provider-selection) |
| `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | worker | no | none | Provider keys (secrets) |
| `LLM_FAST_MODEL`, `LLM_SMART_MODEL` | worker | no | per provider | Model overrides |
| `LLM_CONCURRENCY`, `LLM_MAX_PR_SUMMARIES_PER_RUN`, `LLM_MAX_NARRATIVES_PER_RUN`, `LLM_RATE_LIMIT_BUDGET_MS` | worker | no | see [cost controls](#cost-controls) | Summary budgets |
| `NODE_ENV`, `LOG_LEVEL` | both | no | `development`, `info` | Environment and log verbosity |

Secrets (`GITHUB_TOKEN`, `EMAIL_HMAC_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) exist only in the worker's environment. The web app needs none of them.

---

## Operations

### Refreshing data

| Trigger | When it happens |
|---|---|
| **Analyze** (landing page) | A URL is submitted on the landing page; a repository that is already active or inside the cooldown returns its existing run or dashboard |
| **Refresh** (dashboard) | Manually, subject to `REFRESH_COOLDOWN_MINUTES` and to no run being active |
| **Scheduled** | Every `REFRESH_INTERVAL_HOURS`, when that is set above `0` |
| **CLI** | `pnpm cli run:full <owner/name>` queues a full re-analysis |

A refresh is **incremental** when the repository already has a live run. It then processes only:

- new commits since the last analyzed commit,
- PRs updated since the last refresh (with a 10-minute overlap),
- files whose content changed, which are the only ones blamed again,
- identities for emails not seen before.

Aggregates are recomputed from base facts on every run, so the results are the same as a full run. If the history was rewritten by a force-push, ShipLog reconciles the stored commits and records the `history_rewritten` warning. When a version of the classifier or sweep rules changes, stored file changes are reclassified before aggregation.

Readers keep seeing the last good run until a new run is ready. A failed refresh shows a banner with the error, and the live data stays visible.

### Run retention

After each completed run, ShipLog deletes older completed runs for that repository beyond `RUN_RETENTION` (default 2: the current run and the previous one). The current run is never deleted.

### Operator CLI

Run commands from the repository root with `pnpm cli <command>`:

```bash
pnpm cli run:full sindresorhus/is-plain-obj          # queue a full re-analysis
pnpm cli run:status <run-id>                         # show a run's status
pnpm cli run:status <run-id> --json                  # same, as JSON
pnpm cli repo:delete sindresorhus/is-plain-obj       # delete the repo's data and clone
pnpm cli repo:delete sindresorhus/is-plain-obj --force
```

- `repo:delete` removes the repository's database rows and its clone. It cannot be undone; re-analyze the repository to get it back.
- Use `--force` only when the worker is stopped.
- Exit codes: `0` success, `1` failed, `2` usage error, `3` not found, `4` conflict.

### Rotating `EMAIL_HMAC_KEY`

Commit emails are stored as keyed hashes. Changing `EMAIL_HMAC_KEY` changes every hash, so existing data no longer matches new analyses. After a rotation, every repository needs a full re-ingest: run `pnpm cli run:full <owner/name>` for each one, or delete it with `repo:delete` and analyze it again. Do not rotate the key casually.

### Private repositories

Private repositories are off by default. To allow them:

1. Set `ALLOW_PRIVATE_REPOS=true` in `.env` and restart `pnpm dev`.
2. Make sure the token has read access to the repository (see [Creating a GitHub token](#creating-a-github-token)).

Read these points before you enable it:

- **There is no end-user login.** Anyone who can reach the deployment can see private repository data. Restrict network access to the deployment (for example, a VPN, localhost only, or a reverse proxy with authentication).
- Every page and image of a private repository sends `X-Robots-Tag: noindex, nofollow` and a robots meta tag. Titles and the image are generic, so no repository name or person appears in them.
- Private repositories are not listed on `/u/:login`, in search outside the repository, or in the recent list.
- If a repository becomes private or unreachable, its run fails with `REPO_PRIVATE_NOT_ALLOWED` or `REPO_NOT_FOUND`. Its data is kept, but it is hidden from public pages until a later sync clears the flag.

### GitHub rate limits

ShipLog reads GitHub's rate-limit headers and each GraphQL query's cost before every call. When the remaining quota minus the next call's cost would fall below `GITHUB_RATE_RESERVE` (default 250), the job is delayed until the quota resets, plus five seconds. The worker does not sit idle while it waits, and it holds no slot.

The progress page shows **Paused until HH:MM (GitHub rate limit)**. Nothing needs to be restarted; the run resumes on its own. Secondary limits (abuse detection) produce short waits first, then a delay. One token is shared by every run on the deployment, so a busy token slows all of them.

### Large-repository guardrails

Each limit has a default that is safe for a single worker host. When a limit is hit, the run continues with a warning where possible.

| Variable | Default | When exceeded |
|---|---|---|
| `MAX_REPO_SIZE_MB` | `2048` | Run fails with `REPO_TOO_LARGE` |
| `CLONE_TIMEOUT_MS` | `1800000` | Clone fails with `CLONE_TIMEOUT` (retried once) |
| `MAX_COMMITS` | `300000` | Newest commits are scanned; warning `history_truncated` |
| `MAX_PRS` | `20000` | Newest PRs by `updatedAt` are fetched; warning `prs_truncated` |
| `BLAME_MAX_FILES`, `BLAME_MAX_LINES` | `20000`, `3000000` | Ownership is estimated from a sample; the UI shows the coverage |
| `BLAME_FILE_TIMEOUT_MS` | `30000` | File is left out of ownership; warning `blame_files_timed_out` |
| `BLAME_STAGE_BUDGET_MS` | `2700000` (45 min) | No new blame starts; ownership is estimated; warning `ownership_budget_exceeded` |
| `BLAME_CONCURRENCY` | `min(8, cores − 1)`, at least 1 | Parallel `git blame` processes |

A sampled ownership result is labeled on every ownership view, for example "Ownership estimated from 38% of lines".

### Deployment shape

Run one web process and one or more worker processes. They share Postgres and Redis, and the workers share a persistent `DATA_DIR` that holds the clones. A single worker host is the supported setup today. On `SIGTERM`, the worker stops taking jobs, lets the current job finish for up to 30 seconds, and stops child git processes.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `address already in use` for port 5432, 6379, or 3000 | Another process holds the port. Find it with `lsof -nP -iTCP:<port> -sTCP:LISTEN` and stop it. For a local Postgres or Redis, you can stop that service instead. To keep both, change the host port in `docker-compose.yml` and the matching URL in `.env`. |
| `Cannot connect to the Docker daemon`, or `pnpm infra:up` fails | Start Docker Desktop (or the Docker service) and check it with `docker info`. If the containers stay unhealthy, run `docker compose logs postgres` or `docker compose logs redis`. |
| `CONFIG_INVALID` at startup | The process lists every problem. Common causes: `GITHUB_TOKEN` or `EMAIL_HMAC_KEY` is empty; `EMAIL_HMAC_KEY` is shorter than 32 characters; `LLM_PROVIDER` is set without its key; a boolean is not `true` or `false`; a number is out of range. Fix every listed line in `.env` and restart `pnpm dev`. |
| Worker exits saying git is too old | Install git 2.32 or newer. Check with `git --version` in the same shell that runs `pnpm dev`. |
| Progress page says **Paused until HH:MM (GitHub rate limit)** | This is expected. The run resumes automatically after the reset. Wait; do not start a new run. |
| `REPO_TOO_LARGE` | The repository's size is above `MAX_REPO_SIZE_MB`. Raise it only if the host has the disk and time for the clone and the blame stage. |
| `REPO_PRIVATE_NOT_ALLOWED` | Set `ALLOW_PRIVATE_REPOS=true`, restart, and read [Private repositories](#private-repositories) first. |
| `REPO_NOT_FOUND` for a repository that exists | The token cannot see it. Check the spelling, the token's repository access, and its expiry date. |
| A run stays `queued` | The worker is not running, or it cannot reach Redis or Postgres. `pnpm dev` starts the worker; check its log output. |
| Summaries never appear | No provider key is set, or the key was added while the worker was running. Set one key, restart `pnpm dev`, and click **Refresh**. Check the run's warnings for `summaries_disabled`, `llm_auth_failed`, or `summaries_partial`. |
| Gemini free tier: no narratives | `gemini-4-neon` needs a paid tier. Set `LLM_SMART_MODEL=gemini-4-hydrogen` in `.env`, restart, and refresh. The run's warnings say why narratives were skipped. |
| `pnpm dev` seems to ignore `.env` | The file must be `.env` at the repository root, not in `apps/web` or `apps/worker`. The web app, the worker, and the database scripts all read the root file. A variable already exported in your shell overrides the file, so `unset` it or open a new shell. |
| `relation "…" does not exist` | Migrations have not been applied. Run `pnpm db:migrate`. |
| **Refresh** is disabled | A run is active, or the last run finished less than `REFRESH_COOLDOWN_MINUTES` ago. The button's tooltip explains which. |
| One person appears twice, one of them unlinked | Their commits use an email that GitHub could not link. Add a `.mailmap` entry at HEAD that maps the extra email to the GitHub author, then refresh. |
| "Ownership estimated from …%" badge | The repository is over a blame cap, so ownership is sampled. Raise `BLAME_MAX_FILES` or `BLAME_MAX_LINES` only if the host can handle the extra work. |
| `pnpm: command not found` | Run `corepack enable`, or install pnpm 10.34.9. |

---

## Development

### Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Runs the web app and the worker in watch mode |
| `pnpm lint` | Biome check of the whole repository (CI runs this) |
| `pnpm format` | Applies Biome formatting |
| `pnpm typecheck` | TypeScript check of all packages |
| `pnpm test` | Unit tests; no services needed |
| `pnpm test:coverage` | Unit tests with coverage (`packages/core` must stay at or above 90% lines) |
| `pnpm test:int` | Integration tests against real Postgres; needs `pnpm infra:up` |
| `pnpm test:e2e` | Playwright smoke tests; seeds the test database itself |
| `pnpm db:generate` | Generates a migration from schema changes |
| `pnpm db:migrate` | Applies migrations to `DATABASE_URL` |
| `pnpm db:seed` | Loads the demo dataset (`/r/demo/shiplog-demo`) |
| `pnpm build` | Builds all apps and packages |

### Branches and commits

- **Branches:** one per roadmap task, named `<type>/<NN>-<slug>`, for example `feat/04-git-layer` or `docs/16-readme`.
- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, imperative, lowercase, no trailing period, 72 characters or fewer. Types are `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`, `build`, and `ci`. Scopes are `core`, `config`, `db`, `git`, `github`, `llm`, `worker`, `web`, `ci`, `deps`, `docs`, and `repo`. For example: `feat(git): add streaming log parser`.
- **No trailers** such as `Co-authored-by` or `Signed-off-by` in commit messages.
- **`main`** is protected. Changes arrive through a pull request with green CI, and are squash-merged. The squash title follows the same format as commits.

### Where to look next

- [docs/CONVENTIONS.md](docs/CONVENTIONS.md): coding rules, testing, and the pull request template.
- [docs/ROADMAP.md](docs/ROADMAP.md): tasks, acceptance criteria, and what is out of scope.
- [docs/adr/](docs/adr/README.md): architecture decisions. Changes that contradict an ADR need a new one.

---

## License

Copyright (c) 2026 Ram Yadav. All rights reserved.

ShipLog is proprietary software. No license is granted to use, copy, modify, or distribute it. See [LICENSE](LICENSE).
