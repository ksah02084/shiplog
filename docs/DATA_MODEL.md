# ShipLog Data Model

Postgres 18, Drizzle ORM, migrations via `drizzle-kit generate` (SQL files committed under `packages/db/migrations/`). Schema source: `packages/db/src/schema/*.ts`, one file per group below.

## 0. Conventions

| Topic | Rule |
|---|---|
| Naming | `snake_case` tables (plural) and columns; Drizzle TS names are camelCase (`casing: 'snake_case'` in drizzle config) |
| Time | `timestamptz` everywhere, stored UTC. Weeks are `date` = Monday of the ISO week (UTC) |
| GitHub ids | `bigint` (`mode: 'number'`; GitHub ids are < 2^53) |
| SHAs | `text`, lowercase hex, `CHECK (length(x) IN (40, 64))` |
| Internal ids | `people.id`: `bigint generated always as identity`. `runs.id`: `uuid DEFAULT uuidv7()` (PG 18 built-in) |
| Line metrics in `run_*` | `double precision` (co-author splits produce fractions); UI rounds |
| Enums | Postgres enums (`pgEnum`) for the closed sets listed in §1 |
| Deletion | Every repo-scoped table has a `repo_id` (or `run_id`) FK with `ON DELETE CASCADE`: to `repos` for all base facts, `runs`, `repo_names`, `pr_*` tables, `pr_summaries` and `llm_cache`; to `runs` for all `run_*` tables. Child tables with a composite parent (`commit_authors`, `file_changes`, `blame_segments`) cascade from that parent. `pr_*` tables reference `repos`, not `pull_requests`; other person/PR references are plain columns unless a table states an FK |
| Extensions | `pg_trgm` (first migration) for search indexes |
| Migrations | Never edit an applied migration. Every schema change = new migration + DATA_MODEL.md update in the same PR |
| Emails | Only `*_email_hmac` columns (`HMAC-SHA256(EMAIL_HMAC_KEY, lower(trim(email)))`, hex). No raw email column exists anywhere |

Table categories:

- **Base facts** (repo-scoped, incrementally maintained, mutable across runs): §2–§5.
- **Global caches** (cross-repo): `people`, `email_resolutions`, `http_etags`. `llm_cache` is a worker-only cache but repo-scoped (FK to `repos`, cascade).
- **Per-run precomputed** (`run_*`, immutable once the run is `ready|partial`, keyed by `run_id`): §7.

## 1. Enums

| Enum | Values |
|---|---|
| `run_status` | `queued`, `running`, `ready`, `partial`, `failed`, `superseded` |
| `run_stage` | `cloning`, `scanning_history`, `resolving_identities`, `fetching_github`, `aggregating`, `analyzing_ownership`, `summarizing` |
| `run_kind` | `full`, `incremental` |
| `file_class` | `source`, `test`, `docs`, `config`, `generated`, `vendored`, `lockfile`, `binary` |
| `person_kind` | `user`, `bot`, `unlinked` |
| `alias_source` | `noreply`, `noreply_legacy`, `mailmap`, `api`, `email_cache`, `unresolved` |
| `credit_role` | `author`, `coauthor` |
| `pr_state` | `open`, `closed`, `merged` |
| `review_state` | `approved`, `changes_requested`, `commented`, `dismissed` |
| `pr_kind` | `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`, `other` |
| `kind_source` | `conventional_title`, `label`, `llm`, `none` |
| `llm_status` | `ok`, `invalid`, `refused`, `error` |
| `blame_status` | `ok`, `timeout`, `skipped`, `error` |
| `module_kind` | `root`, `manifest`, `top_level` |
| `area_risk` | `none`, `single_owner`, `orphaned` |

## 2. Repos and runs

### `repos` (base)
| Column | Type | Notes |
|---|---|---|
| `id` | bigint PK | GitHub repository `databaseId` (canonical key) |
| `node_id` | text not null | GraphQL node id |
| `owner`, `name` | text not null | Current canonical casing |
| `owner_lower`, `name_lower` | text generated (`lower()`) stored | |
| `default_branch` | text not null | |
| `is_private`, `is_fork`, `is_archived` | boolean not null | |
| `description` | text null | |
| `size_kb` | integer not null | From GitHub |
| `primary_language` | text null | |
| `gh_created_at`, `gh_pushed_at` | timestamptz | |
| `current_run_id` | uuid null FK `runs(id)` ON DELETE SET NULL | **The atomic read pointer** |
| `last_analyzed_sha` | text null | HEAD of the last completed run |
| `prs_cursor` | timestamptz null | Max stored PR `updated_at_gh`; set when a run completes, also when `MAX_PRS` truncated the list |
| `classifier_version`, `sweep_version` | smallint null | Versions used for stored `file_changes`/`commits` |
| `gitattributes_hash`, `mailmap_hash`, `blame_ignore_hash` | text null | sha256 of the HEAD files used |
| `classify_paths_hash` | text null | sha256 of the sorted HEAD paths with a generated marker or binary content that classified the stored `file_changes`; a change reclassifies the rows that can be affected (ARCHITECTURE §6) |
| `created_at`, `updated_at` | timestamptz not null | |

Indexes: unique (`owner_lower`, `name_lower`); GIN trigram on `owner_lower || '/' || name_lower` (the command menu's repository search).

### `repo_names` (base)
| Column | Type | Notes |
|---|---|---|
| `owner_lower`, `name_lower` | text, PK together | Every name ever seen for the repo (renames, transfers) |
| `repo_id` | bigint FK `repos` | |
| `last_seen_at` | timestamptz | |

URL resolution: `repo_names` → `repo_id` → `repos`; if the requested name ≠ canonical, the web app issues a 308 redirect.

### `runs`
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK default `uuidv7()` | |
| `repo_id` | bigint null FK `repos` | Null until `cloning` resolves metadata |
| `requested_owner`, `requested_name` | text not null | As typed (normalized by `parseRepoUrl`) |
| `requested_key` | text not null | `lower(owner)/lower(name)` |
| `kind` | `run_kind` not null | |
| `status` | `run_status` not null default `queued` | |
| `stage` | `run_stage` null | Current stage while `running` |
| `stages` | jsonb not null default `{}` | `{ [stage]: { status: 'pending'|'running'|'done'|'skipped'|'degraded'|'failed', startedAt, finishedAt, attempts } }` |
| `progress` | jsonb null | `{ done, total, label }` of the current stage; `total` is null when unknown |
| `warnings` | jsonb not null default `[]` | `[{ code, message, data? }]`; codes in CONVENTIONS §4.3 |
| `error_code`, `error_message` | text null | Safe, user-displayable |
| `base_run_id` | uuid null | Previous live run for incremental runs |
| `duplicate_of_run_id` | uuid null | Set when `superseded` |
| `head_sha`, `from_sha` | text null | Scanned range: `from_sha` is the last analyzed commit of an incremental run, the merge-base after a force-push, null for a full scan |
| `github_synced_at` | timestamptz null | Start of `fetching_github`; upper bound for base-fact reads |
| `ownership_method` | text null | `full` \| `sampled` |
| `ownership_coverage` | double null | Blamed counted lines / total counted lines at HEAD |
| `llm_provider`, `llm_fast_model`, `llm_smart_model` | text null | Null when summaries disabled |
| `waiting_until` | timestamptz null | Rate-limit delay shown on progress page |
| `heartbeat_at` | timestamptz null | Updated by `progress()` |
| `created_at`, `started_at`, `finished_at` | timestamptz | `finished_at` anchors relative date ranges |

Indexes:
- unique (`requested_key`) WHERE `status IN ('queued','running')` — one active run per requested name.
- unique (`repo_id`) WHERE `status IN ('queued','running') AND repo_id IS NOT NULL` — one active run per repo. A violation during `cloning` marks the run `superseded`.
- (`status`, `created_at`) — dispatcher.
- (`repo_id`, `created_at` DESC).
- (`requested_key`, `created_at` DESC) — latest run for a requested name.

### `run_events`
`id` bigint identity PK · `run_id` uuid FK cascade · `at` timestamptz · `level` text (`info|warn|error`) · `stage` `run_stage` null · `code` text · `message` text · `data` jsonb null. Index (`run_id`, `at`).

## 3. Identity

### `people` (global)
| Column | Type | Notes |
|---|---|---|
| `id` | bigint identity PK | Internal; used in unlinked slugs `~<id>` |
| `kind` | `person_kind` not null | |
| `github_user_id` | bigint null, unique | Canonical key for linked people (never login) |
| `login` | text null | Current login; refreshed on every resolution |
| `login_lower` | text generated stored, unique null | On login reuse by another id, the old row's login is set null |
| `display_name` | text not null | GitHub name → else login → else most frequent git name |
| `avatar_url` | text null | |
| `unlinked_key` | text null, unique | HMAC of the canonical email for unlinked people/bots; cleared when the row is promoted to a linked person |
| `merged_into_person_id` | bigint null FK `people(id)` | Set when this unlinked person was found to be the linked person it points to (identity upgrade, ARCHITECTURE §6). Check: not itself. Merged rows are never listed, their slugs redirect to the end of the chain, and a GC deletes them once no alias, merged row, run or pull request references them. Partial index where not null |
| `created_at`, `updated_at` | timestamptz | |

Check: `github_user_id IS NOT NULL OR unlinked_key IS NOT NULL`. Indexes: GIN trigram on `login`, `display_name`.

### `email_resolutions` (global cache)
| Column | Type | Notes |
|---|---|---|
| `email_hmac` | text PK | |
| `github_user_id` | bigint null | |
| `status` | text not null | `resolved` \| `not_found` |
| `source` | `alias_source` not null | |
| `checked_at` | timestamptz not null | |
| `expires_at` | timestamptz null | `not_found`: +30 days; `resolved`: +180 days |

### `person_aliases` (base, repo-scoped)
| Column | Type | Notes |
|---|---|---|
| `repo_id`, `email_hmac` | PK | |
| `person_id` | bigint FK `people` | |
| `group_key` | text not null | HMAC of the mailmap-canonical email (identity group) |
| `source` | `alias_source` not null | Strongest evidence used |
| `display_name` | text not null | Most frequent raw git name for this email |
| `commit_count` | integer not null | |
| `sample_commit_sha` | text not null | Most recent commit, used for API lookup |
| `first_seen_at`, `last_seen_at` | timestamptz | |

Index (`repo_id`, `person_id`).

## 4. Git facts (base)

### `commits`
| Column | Type | Notes |
|---|---|---|
| `repo_id`, `sha` | PK | Non-merge commits reachable from HEAD |
| `author_email_hmac` | text not null | Raw git author (before mailmap) |
| `author_name` | text not null | |
| `committer_email_hmac` | text not null | Never credited |
| `authored_at`, `committed_at` | timestamptz not null | Metrics use `authored_at` |
| `subject` | text not null | First line, truncated to 300 chars |
| `conv_type`, `conv_scope` | text null | Conventional Commit parse of subject |
| `is_first_parent` | boolean not null | On the default branch's first-parent chain |
| `files_changed`, `additions_raw`, `deletions_raw` | integer not null | All classes, before exclusions |
| `is_sweep` | boolean not null | |
| `sweep_reason` | text null | `blame_ignore_revs` \| `message` \| `shape` |
| `reverts_sha` | text null | From "This reverts commit <sha>" |
| `pr_number` | integer null | Linked PR (merge commit oid, PR commit oid, or `(#N)` subject suffix) |
| `ingested_run_id` | uuid not null | |

Indexes: (`repo_id`, `authored_at`), (`repo_id`, `pr_number`), (`repo_id`, `reverts_sha`) WHERE not null.

### `commit_authors`
`repo_id`, `sha`, `email_hmac` (PK together) · `role` `credit_role` · `name` text. FK (`repo_id`, `sha`) → `commits` cascade. One `author` row + one row per distinct `Co-authored-by` trailer. Index (`repo_id`, `email_hmac`).

### `file_changes`
| Column | Type | Notes |
|---|---|---|
| `repo_id`, `sha`, `path` | PK | Path after the change. A path that is not valid UTF-8 is stored git-style C-quoted (e.g. `caf\351.txt`, bytes ≥ 0x80 as octal) so distinct raw paths stay distinct; the git layer flags such entries (`pathEncoding: "escaped"`) and blame skips them, since argv cannot carry raw bytes |
| `old_path` | text null | Rename/copy source (`-M -C`) |
| `additions`, `deletions` | integer null | Null for binary (`-\t-`) |
| `file_class` | `file_class` not null | Classified with HEAD `.gitattributes` |
| `is_outlier` | boolean not null | See METRICS §3.3 |
| `classifier_version` | smallint not null | |

FK (`repo_id`, `sha`) → `commits` cascade. No secondary indexes (read only by aggregation, streamed by PK).

### `blob_stats`
Written by `scanning_history` for HEAD blobs of counted classes (needed for generated markers and binary detection): blobs up to 1 MiB are read whole, bigger ones are streamed (first 8 KB for markers and NUL, newlines counted on the way), and above 50 MiB lines are not counted. `aggregating` reuses it.

`repo_id`, `blob_sha` (PK) · `line_count` integer null (null above 50 MiB) · `byte_size` integer · `is_binary` boolean · `has_generated_marker` boolean (`@generated`, `Code generated … DO NOT EDIT`, `<auto-generated` in the first 1 KB).

### `blame_files` / `blame_segments` (cache)
`blame_files`: `repo_id`, `path`, `blob_sha`, `blame_version` (PK) · `status` `blame_status` · `total_lines` integer · `duration_ms` integer · `computed_at`.

`blame_segments`: `repo_id`, `path`, `blob_sha`, `blame_version`, `commit_sha` (PK) · `line_count` integer. FK → `blame_files` cascade. Index (`repo_id`, `commit_sha`) for force-push cleanup. `blame_version` = hash of (blame flags, sweep set version, ignore-revs file hash). The ignore-revs file passed to blame is the union of all sweep commits and HEAD's `.git-blame-ignore-revs` (full shas of the repository's hash length only). `blame_version` hashes the blame flags, `SWEEP_VERSION`, `CLASSIFIER_VERSION`, the hash of HEAD's `.gitattributes` and the filtered commits of HEAD's `.git-blame-ignore-revs`; it does not hash the full sweep set, which grows with every formatting commit and would discard the whole cache. Only `ok` and `skipped` (non-UTF-8 paths) rows are always reused. A `timeout` row stores the per-file budget it hit in `duration_ms` and is reused until `BLAME_FILE_TIMEOUT_MS` exceeds that value; `error` rows are blamed again on the next run. A file is written as `error`, then its segments are loaded, then it is promoted to `ok`, so an interrupted write is never mistaken for a complete result. After each run, rows of other versions and of blobs no longer at HEAD are deleted.

## 5. GitHub facts (base)

All tables below except `http_etags` carry `repo_id` with an `ON DELETE CASCADE` FK to `repos`. The `pr_*` child tables reference `repos` only (not `pull_requests`), so ingestion order within a stage does not matter.

### `pull_requests`
| Column | Type | Notes |
|---|---|---|
| `repo_id`, `number` | PK | |
| `gh_id` | bigint unique | |
| `node_id` | text not null | |
| `title` | text not null | |
| `body_excerpt` | text null | First 16 KB; LLM input only, never rendered |
| `state` | `pr_state` not null | |
| `is_draft` | boolean | |
| `author_person_id` | bigint null FK `people` | Null = deleted account |
| `merged_by_person_id` | bigint null | Display only, never credited |
| `created_at`, `updated_at_gh`, `merged_at`, `closed_at` | timestamptz | |
| `merge_commit_sha` | text null | |
| `base_ref` | text | |
| `additions`, `deletions`, `changed_files` | integer | GitHub's raw numbers (context only) |
| `labels` | text[] not null default `{}` | Lowercased |
| `conv_type`, `conv_scope` | text null | Parsed from title |
| `first_response_at` | timestamptz null | Earliest non-author, non-bot review or comment |
| `first_responder_person_id` | bigint null | |
| `details_fetched_at` | timestamptz null | Files/commits fetched (merged PRs only) |

Indexes: (`repo_id`, `merged_at`), (`repo_id`, `author_person_id`), (`repo_id`, `updated_at_gh`), GIN trigram on `title`.

### `pr_reviews`
`gh_id` bigint PK · `repo_id`, `pr_number` · `reviewer_person_id` bigint null · `state` `review_state` · `submitted_at` timestamptz · `inline_comment_count` integer · `body_length` integer (trimmed, quotes stripped) · `is_substantive` boolean (METRICS §5.1). Pending reviews are not stored. Indexes: (`repo_id`, `reviewer_person_id`, `submitted_at`), (`repo_id`, `pr_number`).

### `pr_files`
`repo_id`, `pr_number`, `path` (PK) · `additions`, `deletions` integer. Index (`repo_id`, `path` `text_pattern_ops`) for area-prefix queries.

### `pr_commits`
`repo_id`, `pr_number`, `sha` (PK) · `author_user_ids` bigint[] not null default `{}` (the GitHub user id of the commit's git author, `Commit.author.user`: one element, or empty when the author has no account; co-authors are not included, they come from `Co-authored-by` trailers; used for PR credit, METRICS §2.4) · `message_headline` text null (first line of the commit message). Index (`repo_id`, `sha`).

### `pr_issue_links`
`repo_id`, `pr_number`, `issue_number` (PK). Same-repo `closingIssuesReferences` only. Index (`repo_id`, `issue_number`).

### `issues`
`repo_id`, `number` (PK) · `gh_id` bigint · `title` text · `author_person_id` bigint null · `state` text (`open|closed`) · `state_reason` text null (`completed|not_planned|reopened`) · `created_at`, `closed_at`, `updated_at_gh` · `comment_count`, `reaction_count`, `participant_count` integer · `labels` text[]. Only issues linked from PRs are stored.

### `http_etags` (global)
`key` text PK (method + URL) · `etag` text · `last_modified` text null · `body` jsonb · `updated_at`.

## 6. LLM outputs

### `pr_summaries` (base cache, read by web)
| Column | Type | Notes |
|---|---|---|
| `id` | bigint identity PK | |
| `repo_id`, `pr_number` | not null | `repo_id` FK `repos` ON DELETE CASCADE |
| `prompt_version` | text not null | e.g. `pr-summary@1` |
| `provider`, `model` | text not null | `model` is the model requested (it keys the cache) |
| `served_model` | text null | The model that answered (differs after a provider-side fallback) |
| `input_hash` | text not null | |
| `status` | `llm_status` not null | |
| `output` | jsonb null | `{ one_line, kind, areas[] }` (schema in `@shiplog/llm`) |
| `input_tokens`, `output_tokens` | integer | |
| `created_at` | timestamptz | |

Unique (`repo_id`, `pr_number`, `prompt_version`, `model`). Readers select the latest `status='ok'` row for the current `prompt_version` (`PR_SUMMARY_PROMPT_VERSION`, exported from `@shiplog/core`), whichever model wrote it; rows of older prompt versions are never shown.

### `llm_cache` (worker only)
`cache_key` text PK (`sha256(purpose|prompt_version|model|input_hash)`) · `purpose` text (`person_narrative|cluster_name`) · `repo_id` bigint FK `repos` ON DELETE CASCADE · `subject` text (`person:<id>`, `cluster:<key>`) · `prompt_version`, `provider`, `model`, `input_hash` text · `served_model` text null · `status` `llm_status` · `output` jsonb null · `input_tokens`, `output_tokens` integer · `created_at`.

## 7. Per-run precomputed tables

All: `run_id uuid` FK `runs` ON DELETE CASCADE, first PK column. Written only by the worker during the owning stage; immutable after completion.

### `run_repo_stats`
`run_id` PK · `contributors` integer (non-bot people with ≥1 credited contribution) · `bots_excluded` integer · `unlinked_people` integer · `commits` integer · `lines_added_effective`, `lines_deleted_effective` double · `lines_excluded` jsonb (`{ generated, vendored, lockfile, binary, sweep, outlier }` added+deleted) · `lines_by_class` jsonb (effective added per counted class) · `ownership_lines_total` integer (HEAD source+test lines) · `surviving_lines_attributed` double · `prs_merged` integer · `prs_by_kind` jsonb · `reviews_substantive` integer · `issues_closed` integer · `first_commit_at`, `last_commit_at` timestamptz · `modules_count`, `modules_at_risk` integer · `head_files_by_class` jsonb. Counts of people, commits, PRs, reviews and issues leave bots out (a commit, PR or issue counts when at least one credited person is not a bot); line totals keep bot lines so human shares sum to at most 100% (METRICS §2.3). `modules_count` = modules that own at least one HEAD file.

### `run_repo_weekly`
`run_id`, `week` (PK, `week` = ISO Monday) · `commits` integer (commits with at least one non-bot credited person) · `prs_merged` integer (merged PRs with at least one non-bot credit, by `merged_at` week) · `lines_added_effective`, `lines_deleted_effective` double (the non-bot share of effective lines) · `issues_closed` integer (issues closed through PRs with a non-bot credit, each once, in the week of its earliest such PR) · `reviews_substantive` integer (by non-bot reviewers) · `contributors` integer (distinct non-bot people with a `run_person_weekly` row that week). A row exists only for weeks with a non-zero value. Written by `aggregating`, bucketed with `isoWeekStartMs`. Unlike `run_person_weekly`, nothing is counted once per credited person: a commit or PR shared by two people is one row increment. Invariant: summed over all weeks, each column equals the all-time non-bot figure (`commits`, `prs_merged`, `issues_closed` and `reviews_substantive` equal their `run_repo_stats` columns; lines equal the sum of the non-bot `run_person_stats` lines, whereas `run_repo_stats` keeps bot lines in its line totals).

### `run_files` (HEAD snapshot)
`run_id`, `path` (PK) · `blob_sha` text · `file_class` · `line_count` integer (from `blob_stats`; 0 for files that were not inspected, i.e. whose path class is not counted) · `byte_size` integer · `area_id` integer (deepest directory) · `module_area_id` integer. Index (`run_id`, `area_id`).

### `run_areas` (directory tree + area stats)
| Column | Type | Notes |
|---|---|---|
| `run_id`, `id` | PK | `id` assigned in path sort order; root = 0 with path `''` |
| `path` | text not null | Unique per run; no leading/trailing slash |
| `parent_id` | integer null | |
| `depth` | smallint | root = 0 |
| `name` | text | Last path segment (root = repo name) |
| `is_module` | boolean | METRICS §8.2 |
| `module_kind` | `module_kind` null | |
| `manifest` | text null | e.g. `package.json` |
| `file_count` | integer | Subtree, HEAD |
| `files_by_class` | jsonb | Subtree counts |
| `ownership_lines` | integer | Subtree source+test lines at HEAD |
| `module_ownership_lines` | integer null | Modules only: source and test lines of the module's own files (not nested modules); the figure behind `bus_factor`, `risk` and the module's `top_owner_*` |
| `surviving_attributed_lines` | double | Lines attributed to people (excludes sweep/unattributable) |
| `contributors` | integer | Distinct non-bot people with credited changes in subtree (all time) |
| `commits` | integer | Distinct commits touching subtree |
| `lines_added_effective`, `lines_deleted_effective` | double | |
| `first_activity_at`, `last_activity_at` | timestamptz null | |
| `bus_factor` | smallint null | Modules only (METRICS §7.2) |
| `top_owner_person_id` | bigint null | |
| `top_owner_share` | double null | Top owner's share of the area's attributed non-bot lines (METRICS §7.2) |
| `top_owner_last_active_at` | timestamptz null | Last credited change by top owner in subtree |
| `risk` | `area_risk` not null default `none` | Modules only |
| `ownership_coverage` | double | Blamed / total lines in subtree |

Unique (`run_id`, `path`). Indexes: (`run_id`, `parent_id`), GIN trigram on `path`.

Ownership columns: `surviving_attributed_lines` and `ownership_coverage` are subtree figures; `bus_factor`, `risk` and, for module areas, `top_owner_*` are computed over the module's own files (METRICS §7.2) and stated by `module_ownership_lines`, `top_owner_*` of other areas over their subtree. When ownership is sampled, a plain directory is extrapolated by its own `lines / blamed lines`, a module and the person totals by the module factor, so no area exceeds its `ownership_lines`. `ownership_coverage` is 1 for an area without source or test lines.

Area figures are subtree totals. `commits`, `first_activity_at` and `last_activity_at` use commits with at least one non-bot credited person that change a counted-class file in the subtree (sweeps included); `lines_*` include bot lines. The same subtree rule applies to `run_area_person_stats` and `run_area_person_weekly`; `run_area_person_stats.prs_merged` counts merged PRs credited to the person with a counted file in the subtree, and `first_at`/`last_at` span their commits and those PRs.

### `run_area_person_stats`
`run_id`, `area_id`, `person_id` (PK) · `surviving_lines` double · `surviving_share` double · `lines_added_effective`, `lines_deleted_effective` double · `commits` integer · `prs_merged` integer · `first_at`, `last_at` timestamptz. Sparse (only non-zero). Index (`run_id`, `person_id`).

### `run_area_person_weekly`
`run_id`, `person_id`, `area_id`, `week` (PK) · `commits` integer · `prs_merged` integer (merged PRs credited to the person with a counted file in the area subtree, bucketed by `merged_at` week) · `lines_added_effective`, `lines_deleted_effective` double. Sparse (a row exists for a non-zero value). Index (`run_id`, `area_id`, `week`).

**Row-volume policy.** Rows exist only for the root, areas at depth ≤ 2, and module areas together with all their ancestors. A deeper non-module area has no weekly rows; the UI shows its module's series (totals for every area stay in `run_area_person_stats`). The policy bounds the table by structure rather than by a data-dependent cut. A hard safety cap of 5,000,000 rows remains as a final guard: rows beyond it are dropped and the run gets warning `area_weekly_depth_limited`.

**Bots.** The area tables do not denormalize bot flags. Readers exclude bots by joining `run_person_stats.is_bot`.

### `run_person_stats`
One row per person with any credited activity (bots included, flagged).

| Column | Type | Metric (METRICS §) |
|---|---|---|
| `run_id`, `person_id` | PK | |
| `is_bot` | boolean | Denormalized filter |
| `commits` | integer | 3.1 |
| `lines_added_effective`, `lines_deleted_effective` | double | 3.2 |
| `lines_added_raw`, `lines_deleted_raw` | double | 3.2 |
| `lines_excluded` | jsonb | 3.3 |
| `lines_by_class` | jsonb | 3.2 |
| `lines_added_ownership` | double | 3.4 denominator |
| `surviving_lines` | double | 3.4 |
| `survival_rate` | double null | 3.4 |
| `surviving_share` | double | 7.1 |
| `churn_lines_self`, `churn_lines_others` | double | 3.5 |
| `churn_rate` | real null | 3.5 |
| `commits_reverted` | integer | 7.5 |
| `files_touched`, `modules_touched` | integer | 3.6 |
| `modules_top_owner` | integer | 7.1 |
| `modules_sole_knowledge` | integer | 7.2 |
| `prs_opened`, `prs_merged` | integer | 4.1 |
| `prs_by_kind` | jsonb | 4.2 |
| `pr_median_hours_to_merge` | real null | 4.3 |
| `issues_closed` | integer | 4.4 |
| `issues_closed_weighted` | real | 4.4 |
| `reviews_substantive`, `reviews_approval_only`, `reviews_total` | integer | 5.1 |
| `prs_reviewed`, `authors_reviewed` | integer | 5.2 |
| `first_responses` | integer | 5.3 |
| `median_first_response_hours` | real null | 5.3 |
| `first_contribution_at`, `last_contribution_at` | timestamptz | 6.1 |
| `tenure_days` | integer | 6.1 |
| `active_weeks` | integer | 6.2 |
| `active_week_ratio` | real | 6.2 |

### `run_person_weekly`
`run_id`, `person_id`, `week` (PK) · additive columns: `commits`, `lines_added_effective`, `lines_deleted_effective`, `surviving_lines` (alive at HEAD, bucketed by the authoring week), `lines_added_ownership`, `churn_lines`, `prs_opened`, `prs_merged`, `prs_merged_feat|fix|refactor|perf|test|docs|chore|other` (8 integer columns), `reviews_substantive`, `reviews_approval_only`, `first_responses`, `issues_closed`, `issues_closed_weighted`. A row exists only for weeks with ≥1 non-zero value, so `count(*)` = active weeks. Index (`run_id`, `week`).

### `run_prs`
`run_id`, `pr_number` (PK) · `kind` `pr_kind` · `kind_source` `kind_source` · `primary_area_id` integer null (module with most effective lines in `pr_files`) · `module_area_ids` integer[] · `lines_effective` double (from `pr_files`, counted classes) · `is_reverted` boolean. Contains every PR in `pull_requests` with `updated_at_gh <= runs.github_synced_at`.

### `run_pr_credits`
`run_id`, `pr_number`, `person_id` (PK) · `role` `credit_role`. Merged PRs: author + co-authors (METRICS §2.4). Index (`run_id`, `person_id`).

### `run_feature_clusters`
`run_id`, `id` (PK) · `person_id` bigint null (null = repo-level) · `area_id` integer · `key` text (deterministic grouping key) · `name` text · `name_source` text (`llm|fallback`) · `pr_numbers` integer[] · `kind_counts` jsonb · `first_merged_at`, `last_merged_at`. Index (`run_id`, `person_id`).

### `run_person_narratives`
`run_id`, `person_id` (PK) · `llm_cache_key` text · `prompt_version`, `provider`, `model` text · `served_model` text null · `narrative` jsonb (validated `{ headline, themes[{ title, description, prs[] }], notable[{ claim, prs[] }] }`) · `claims_total`, `claims_dropped` integer · `generated_at`.

## 8. Serving date ranges

`range` = `all | 12m | 6m | 90d | YYYY-MM..YYYY-MM`. Relative ranges are anchored to `runs.finished_at` (not "now"), so a shared link shows the same numbers for the life of a run. Bounds snap to whole ISO weeks (start week inclusive, end week inclusive). Explicit months: first Monday ≥ first day of start month … last week starting ≤ last day of end month.

| Metric type | Source when `range ≠ all` | Example |
|---|---|---|
| Additive per person | `SUM` over `run_person_weekly WHERE week BETWEEN $a AND $b` | commits, effective lines, PRs merged (by kind), reviews, issues closed |
| Active weeks | `COUNT(*)` of `run_person_weekly` rows in range | |
| Survival in range | `SUM(surviving_lines)/SUM(lines_added_ownership)` over weeks in range | "Of code written in range, % still alive" |
| Distinct counts | Base tables via run-scoped joins: `pr_reviews ⋈ run_prs` for authors reviewed; `run_area_person_weekly` for modules touched | Reviews/PRs tables are small (≤ 10^5 rows/repo) |
| Area pages | `run_area_person_weekly` (+ `pr_files` prefix ⋈ `run_prs` for PR lists) | |
| HEAD snapshots | Not range-filterable; UI shows an "as of HEAD" badge | surviving share, bus factor, top owner, modules owned |
| All-time only | `range` ignored with badge | tenure, first/last contribution, churn rate, median time to merge |

Repo-level series (headline figures, sparklines, and the totals of any range) come from `run_repo_weekly`, never from summing `run_person_weekly` over people, which counts a commit or PR once per credited person. Per-person series (the stacked activity chart, the people table) still use `run_person_weekly`.

## 9. Query patterns (read package)

Every read function takes `(db, params)` and returns plain DTOs (no Drizzle types leak). Each resolves the live run first:

```sql
SELECT r.*, run.* FROM repo_names n JOIN repos r ON r.id = n.repo_id
JOIN runs run ON run.id = r.current_run_id
WHERE n.owner_lower = $1 AND n.name_lower = $2;
```

All subsequent queries filter by `run_id = $current`. A page resolves the run id once and passes it to every query it makes, so a page is internally consistent even if a flip happens mid-render.

## 10. Size expectations (planning)

| Table | Large repo (300k commits, 2k people) |
|---|---|
| `commits` | 300k |
| `file_changes` | 1.5–3M |
| `blame_segments` | 0.5–2M |
| `run_person_weekly` | ≤ 200k per run |
| `run_area_person_weekly` | ≤ 5M per run (policy-bounded, hard cap) |
| `pull_requests` / `pr_files` | 20k / 400k |

Retention keeps at most `RUN_RETENTION` runs per repo.
