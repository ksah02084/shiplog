# ShipLog Methodology and Metric Definitions

This document is the single source of truth for every number ShipLog shows. It is also the user-facing methodology: each "How is this computed" drawer in the UI links to an anchor here, and the short text in the drawer is taken from the metric registry (§11) in `@shiplog/core`.

If code and this document disagree, the code is wrong. Changing a definition requires updating this file, bumping the relevant version constant (`CLASSIFIER_VERSION`, `SWEEP_VERSION`, `METRICS_VERSION`), and adding fixture tests. `METRICS_VERSION` (exported from `@shiplog/core`, currently 1) covers the aggregation formulas; no table stores it yet.

## 1. Principles

1. **No single score.** People are described along six independent dimensions (§7). ShipLog never adds, weights, or ranks across dimensions. Tables can be sorted by one column at a time.
2. **Lines are context, not credit.** Line counts are cleaned (§2.5–§3.3) and always shown next to durability and delivery evidence.
3. **Credit the author, not the committer or merger.**
4. **Show the evidence.** Every aggregate links to the PRs, areas, or commits it came from.
5. **Admit uncertainty.** Sampling, truncation, unlinked identities and approximations are labeled in the UI where the affected number appears.

## 2. Inputs and attribution

### 2.1 History scope
- Commits: every **non-merge** commit reachable from the default branch HEAD at analysis time (`git log --no-merges -M -C --numstat`). Merge commits are excluded; the work inside merged branches is counted through the branch's own commits. (See ADR 0010 for why this is not first-parent-only.)
- Dates: author date (`authored_at`), UTC.
- Commits beyond `MAX_COMMITS` (oldest first) are not scanned; affected first-contribution dates are shown as "on or before".

### 2.2 Identity
A **person** is a GitHub account (keyed by numeric user id, never login) or, when no account can be determined, an **unlinked** identity.

Resolution order for each raw commit email (normalized: trimmed, lowercased):

| Step | Evidence | Result |
|---|---|---|
| 1 | `.mailmap` at HEAD (all four line forms) | Emails mapped to the same canonical email form one identity group |
| 2 | `<id>+<login>@users.noreply.github.com` | GitHub user id = `<id>` (strong) |
| 3 | `<login>@users.noreply.github.com` (legacy) | Login looked up to a user id at resolution time |
| 4 | Global cache (`email_resolutions`) from earlier analyses | Reuse user id |
| 5 | GitHub API: one lookup per unique email group, batched, via the most recent commit's git author (`Commit.author`) | User id or not found |
| 6 | None | Group becomes an unlinked person (display name = most frequent git name) |

Conflicts: a GitHub user id always wins over `.mailmap`. If emails in one mailmap group resolve to different GitHub ids, the group is split by id; unresolved emails in the group join the id with the most commits.

### 2.3 Bots
Excluded from all lists, totals, shares and bus factor by default; listed separately under "Automated contributors". A person is a bot when any of:
- GitHub actor `__typename = Bot`, or login ends with `[bot]`;
- login or git name in the known list: `dependabot`, `dependabot-preview`, `renovate`, `renovate-bot`, `github-actions`, `pre-commit-ci`, `allcontributors`, `all-contributors`, `semantic-release-bot`, `codecov`, `codecov-commenter` (case-insensitive, with or without `[bot]`);
- unlinked and git name matches `/\[bot\]$|^bot$|-bot$/i`.

Bot-authored lines remain in the denominators of repo-level line totals (`run_repo_stats`) so shares of humans sum to ≤ 100%. Headline figures, however, always leave bots out: the dashboard's commits, merged PRs, effective lines, issues, reviews and contributors, for all time and for every range, come from the non-bot repository series (`run_repo_weekly`, DATA_MODEL §7), where a commit or PR counts when at least one credited person is not a bot and lines are the non-bot share. Bot activity is shown only in the "Automated contributors" section.

#### Contributors <a id="contributors"></a>
The contributors of a repository are the non-bot people with at least one credited contribution (a commit, merged PR, review, first response or closed issue); unlinked identities count as people. In a date range, the count is the people with weekly activity in that range.

### 2.4 Credit

| Activity | Credited persons | Weight |
|---|---|---|
| Non-merge commit (default) | git author + distinct `Co-authored-by:` trailer identities | Line metrics: `1/n` each (n = distinct credited persons). Participation metrics (commits, active weeks): 1 each |
| Squash-landing commit (commit = PR `merge_commit_sha` and subject ends with `(#N)`) | The PR's credited set (below) | Same as above |
| Merged PR | PR author (role `author`) ∪ GitHub users who are the git author of one of the PR's commits (`Commit.author.user`) ∪ `Co-authored-by` trailer identities on the PR's commits and its landing commit (role `coauthor`) | Full credit to each (participation) |
| Review / first response | The reviewer / commenter | Full |
| Issue closed via PR | The PR's credited set | Full |

The committer and the merger (`merged_by`) are never credited for authorship.

### 2.5 File classification
Every path gets exactly one class. Rules are evaluated in order; first match wins. Version: `CLASSIFIER_VERSION = 1`.

| # | Rule | Class |
|---|---|---|
| 1 | HEAD `.gitattributes`: `linguist-vendored` / `linguist-generated` / `linguist-documentation` set (true) | vendored / generated / docs |
| 1b | Same attributes explicitly unset (`-linguist-vendored`, `linguist-generated=false`, `-linguist-documentation`), applied per attribute: unset `linguist-vendored` skips only rule 3 (vendored), unset `linguist-generated` skips only rule 4 (generated, including the HEAD-blob marker), unset `linguist-documentation` skips only rule 7 (docs). `!attr` resets an attribute to unspecified and overrides earlier matches | skip that attribute's rule for the path |
| 2 | Lockfile names: `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`, `deno.lock`, `Cargo.lock`, `Gemfile.lock`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `pdm.lock`, `composer.lock`, `go.sum`, `mix.lock`, `pubspec.lock`, `Podfile.lock`, `Package.resolved`, `packages.lock.json`, `gradle.lockfile`, `flake.lock`, `conan.lock` | lockfile |
| 3 | Vendored path segments: `node_modules/`, `vendor/`, `vendors/`, `third_party/`, `third-party/`, `thirdparty/`, `external/`, `bower_components/`, `Pods/`, `Carthage/`, `.yarn/releases/`, `.yarn/plugins/`; files `*.min.js`, `*.min.css`, `*-min.js` | vendored |
| 4 | Generated: `dist/`, `build/`, `out/`, `target/`, `.next/`, `__generated__/`, `generated/`, `gen/` (as a segment), `*.pb.go`, `*_pb2.py`, `*_pb2_grpc.py`, `*.pb.cc`, `*.pb.h`, `*.g.dart`, `*.freezed.dart`, `*.designer.cs`, `*.generated.*`, `*.gen.*`, `*.map`, `*.snap`, `__snapshots__/`. Also: HEAD blob contains a generated marker in its first 1 KB (`@generated`, `Code generated .* DO NOT EDIT`, `<auto-generated`) — applied to that path for all history | generated |
| 5 | Binary: numstat reports `-\t-`, or NUL byte in the first 8 KB at HEAD, or extension in the binary/data list (images, fonts, audio/video, archives, `.pdf`, `.wasm`, `.jar`, `.class`, `.so`, `.dll`, `.exe`, `.bin`, `.parquet`, `.avro`, `.sqlite`, `.db`, `.npy`, `.onnx`, `.pt`, `.h5`, `.svg`, `.csv`, `.tsv`) | binary |
| 6 | Test: segments `test/`, `tests/`, `__tests__/`, `spec/`, `specs/`, `e2e/`, `testing/`, `testdata/`, `fixtures/`, `__mocks__/`; names `*.test.*`, `*.spec.*`, `*_test.go`, `test_*.py`, `*_test.py`, `*Test.java`, `*Tests.java`, `*Test.kt`, `*Tests.cs`, `*_spec.rb` | test |
| 7 | Docs: `docs/`, `doc/`, `documentation/` segments; `*.md`, `*.mdx`, `*.rst`, `*.adoc`, `*.txt` (outside test dirs; except `CMakeLists.txt` and `requirements.txt`, which are config); `README*`, `CHANGELOG*`, `CONTRIBUTING*`, `LICENSE*`, `NOTICE*` (case-insensitive) | docs |
| 8 | Config: dotfiles and dot-directories (`.github/`, `.vscode/`, `.eslintrc*` …), `*.json`, `*.jsonc`, `*.yaml`, `*.yml`, `*.toml`, `*.ini`, `*.cfg`, `*.conf`, `*.properties`, `*.xml` (every XML file; there is no source/non-source split), `*.env.example`, `Dockerfile*`, `docker-compose*`, `Makefile`, `CMakeLists.txt`, `requirements.txt`, `*.config.*`, `tsconfig*.json`, `package.json`, `pyproject.toml`, `setup.cfg`, `go.mod`, `Cargo.toml`, `*.gradle`, `*.gradle.kts`, `*.csproj`, `*.sln`, `*.tf`, `*.nix` | config |
| 9 | Everything else | source |

| Class | Counted in effective lines | Counted in ownership (blame) |
|---|---|---|
| source | yes | yes |
| test | yes | yes |
| docs | yes (shown separately) | no |
| config | yes (shown separately) | no |
| generated, vendored, lockfile, binary | no — kept and shown as "excluded" | no |

### 2.6 Sweep commits
Mass mechanical changes (formatting, codemods, header updates) are flagged as sweeps. Version: `SWEEP_VERSION = 1`. A commit is a sweep when **any** holds:

| Rule | Condition |
|---|---|
| S1 `blame_ignore_revs` | SHA listed in HEAD `.git-blame-ignore-revs` |
| S2 `message` | Subject matches `/\b(format(ting|ted)?|re-?format|prettier|black|gofmt|rustfmt|clang-format|isort|ruff format|lint[- ]?fix|eslint --fix|autofix|codemod|license headers?|copyright headers?|whitespace|trailing spaces|line endings|crlf)\b/i` **and** ≥ 20 counted files changed |
| S3 `shape` | ≥ 50 counted files changed **and** ≥ 2,000 counted lines changed (added + deleted) **and** ≥ 80% of those files are *balanced*: `a > 0 ∧ d > 0 ∧ |a − d| ≤ max(2, 0.1·max(a, d))` |

Sweeps are excluded from all line metrics, churn, and survival denominators, and are passed to blame as ignored revisions (so surviving lines are attributed to the previous author). They still count as commits and toward active weeks.

## 3. Code metrics

### 3.1 Commits <a id="commits"></a>
`commits(p)` = number of non-merge commits where `p` is credited (author or co-author), full credit each.

### 3.2 Effective lines <a id="effective-lines"></a>
For person `p`, over credited commits `c` (excluding sweeps) and their file changes `f` in counted classes, excluding outliers:

```
lines_added_effective(p)   = Σ_c [¬sweep(c)] · (1 / n_c) · Σ_f∈c counted(f) ∧ ¬outlier(f) · additions(f)
lines_deleted_effective(p) = same with deletions(f)
```

- `-M -C` rename/copy detection means moved or copied files contribute only their actual edits.
- `lines_by_class` splits `lines_added_effective` into source / test / docs / config.
- `lines_*_raw` = the same sums over **all** classes, sweeps and outliers included (shown only in the "excluded" breakdown for transparency).

### 3.3 Exclusions and outliers <a id="exclusions"></a>
`lines_excluded` reports, per reason, the credit-weighted added + deleted lines that were not counted: `generated`, `vendored`, `lockfile`, `binary` (binary files count 0 lines but the file change is listed), `sweep`, `outlier`.

Outlier: a single file change in a counted class with `additions > 5,000` or `deletions > 5,000` (typically undetected generated or data files). Outliers are excluded and listed so users can verify.

Each excluded line is reported under exactly one reason, in this precedence: its file's class (`generated`, `vendored`, `lockfile`, `binary`), then `sweep` (a counted file in a sweep commit), then `outlier`. So `lines_added_raw + lines_deleted_raw = lines_added_effective + lines_deleted_effective + Σ lines_excluded`.

### 3.4 Surviving lines and survival rate <a id="survival"></a>
At HEAD, every ownership-class file (source, test) is blamed with `git blame --incremental -w -M -C --ignore-revs-file <sweeps ∪ .git-blame-ignore-revs>`:
- whitespace-only changes are ignored (`-w`);
- lines moved or copied within/between files modified in the same commit keep their original author (`-M -C`).

Each blamed segment of `k` lines from commit `c` gives `k / n_c` surviving lines to each credited person of `c` (the credit of §2.4, so a squash-landing commit credits the PR's set). Lines attributed to a sweep commit (a commit in HEAD's `.git-blame-ignore-revs` counts as one), a merge commit, a commit outside scanned history, or a commit without any credited person are **unattributed**. Surviving lines are bucketed by the author week of the blamed commit. A file whose blame times out or fails, or whose path is not valid UTF-8, is left out of the figures and lowers coverage; only sampling (ARCHITECTURE §11) extrapolates.

```
surviving_lines(p)  = Σ segments credited to p
survival_rate(p)    = min(1, surviving_lines(p) / lines_added_ownership(p))     -- null if denominator < 50
lines_added_ownership(p) = lines_added_effective(p) restricted to source + test
```

Caveats: older code naturally decays; refactoring-heavy roles show lower survival for good reasons; read alongside tenure (§6) and delivery (§4). When ownership is sampled (ARCHITECTURE §11), values are extrapolated per module and labeled with coverage.

### 3.5 Churn (context only) <a id="churn"></a>
Approximate measure of how much newly written code is rewritten within **21 days**. Computed per file lineage (§8.3), in chronological order:

1. Keep a list of recent addition chunks `{credit shares, lines, at}` for the file.
2. For each non-sweep change at time `t`: drop chunks with `t − at > 21d`; consume `deletions` lines from chunks **newest first**; consumed lines become churn of the chunk's credited persons — `self` if that person is also credited on the deleting commit, otherwise `others`.
3. Push a new chunk with the change's `additions`.

```
churn_rate(p) = (churn_lines_self(p) + churn_lines_others(p)) / lines_added_effective(p)    -- null if denominator < 50
```

Numstat does not identify which lines were deleted; "newest first" is an assumption. Churn is shown as context in Durability and never sorted by default.

### 3.6 Breadth <a id="breadth"></a>
- `files_touched(p)`: distinct file lineages (HEAD path, or historical path if deleted) in counted classes with ≥ 1 credited non-sweep change.
- `modules_touched(p)`: distinct modules (§8.2) containing those files.

## 4. Delivery metrics

### 4.1 Pull requests <a id="prs"></a>
- `prs_opened(p)`: PRs whose GitHub author is `p` (any final state).
- `prs_merged(p)`: merged PRs where `p` is credited (§2.4).
- Weekly bucket: `created_at` week for opened, `merged_at` week for merged.

### 4.2 PR kind <a id="pr-kind"></a>
Each PR gets one kind from `feat | fix | refactor | perf | test | docs | chore | other`, first source that yields a value:

1. **Conventional title** `^(\w+)(\([^)]*\))?!?:` → `feat`, `fix`, `refactor`, `perf`, `test|tests → test`, `docs`, `chore|build|ci|style|revert → chore`.
2. **Labels** (lowercased; prefixes `type:`, `type/`, `kind/`, `kind:` stripped), checked in this order: fix (`bug`, `bugfix`, `fix`, `regression`, `hotfix`) · feat (`feature`, `enhancement`, `feat`, `new feature`) · perf (`performance`, `perf`, `optimization`) · refactor (`refactor`, `refactoring`, `cleanup`, `tech debt`, `tech-debt`) · docs (`documentation`, `docs`) · test (`test`, `tests`, `testing`) · chore (`chore`, `dependencies`, `deps`, `ci`, `build`, `maintenance`, `release`, `infrastructure`).
3. **LLM summary** `kind` (only if summaries are enabled).
4. `other`.

`kind_source` is stored and shown on hover. Deterministic sources always win over the LLM.

### 4.3 Time to merge (context only) <a id="time-to-merge"></a>
`pr_median_hours_to_merge(p)` = median of `merged_at − created_at` over PRs authored by `p`. Includes draft time; depends heavily on team process. Never sorted by default.

### 4.4 Issues closed via PRs <a id="issues"></a>
An issue counts for each credited person of a merged PR when: the PR lists it in `closingIssuesReferences` (same repo), the issue is `closed` with `state_reason ≠ not_planned` (GitHub's `DUPLICATE` is stored as `not_planned`), and `closed_at ≥ merged_at − 1 day`. Each issue counts once per person even if several PRs close it (earliest PR wins for bucketing).

```
engagement(i) = comments + reactions + max(0, participants − 1)
weight(i)     = min(5, 1 + log2(1 + engagement(i)))
issues_closed_weighted(p) = Σ weight(i)
```

## 5. Collaboration metrics

### 5.1 Reviews <a id="reviews"></a>
Only reviews on PRs authored by someone else, by non-bot reviewers. A review submission is **substantive** if any of:
- `state = changes_requested`;
- `inline_comment_count ≥ 1`;
- body (trimmed, quoted `>` lines removed) has ≥ 20 characters and is not a trivial approval (`/^(lgtm|looks good( to me)?|ship ?it|approved?|nice|thanks!?|👍|:\+1:)[.! ]*$/i`).

Counted per **PR**, not per submission (single-comment replies create many submissions):
- `reviews_substantive(p)`: distinct PRs where `p` left ≥ 1 substantive review.
- `reviews_approval_only(p)`: distinct PRs where `p` approved and left no substantive review.
- `reviews_total(p)`: raw review submissions (context).
- Weekly bucket: week of the first substantive (or approval) review on that PR.

### 5.2 Reach <a id="reach"></a>
- `prs_reviewed(p)`: distinct PRs with any review by `p`.
- `authors_reviewed(p)`: distinct non-bot PR authors (≠ p) whom `p` reviewed substantively.
- **Review partners** `review_partners(p, q)`: the PRs on which `p` and another non-bot person `q` meet in a review, counted once per PR as in §5.1 (a PR where `p` left a substantive review, or approved without one, and `q` is its author). The person profile lists, in two directions, the people `p` reviews (`q` is the author, `p` the reviewer) and the people who review `p` (`p` is the author, `q` the reviewer); bots and self-reviews are left out. Each partner shows `prs` (distinct counted PRs) and how many of them had a substantive review; ordered by `prs`, then substantive PRs, then name. A date range filters on the time §5.1 buckets the PR by.

### 5.3 First responder <a id="first-responder"></a>
For each PR, the first response is the earliest submitted review or PR conversation comment by a non-bot account other than the author. `first_responses(p)` = PRs where `p` gave it. `median_first_response_hours(p)` = median of `first_response_at − created_at` over those PRs (context).

## 6. Sustainability metrics

### 6.1 Tenure <a id="tenure"></a>
Contribution events: credited commits (`authored_at`), PRs opened, PRs merged (credited), first substantive/approval review per PR, PR first responses (§5.3, time of the response), issues closed (PR merge time).
- `first_contribution_at` / `last_contribution_at` = min / max event time.
- `tenure_days = floor((last − first) / 1 day) + 1`.

### 6.2 Active weeks <a id="active-weeks"></a>
- `active_weeks(p)` = ISO weeks (UTC, Monday start) containing ≥ 1 contribution event.
- `active_week_ratio(p)` = `active_weeks / weeks spanned from first to last contribution (inclusive)`.

## 7. Impact dimensions (no composite score)

Six independent cards per person. Each card shows 2–4 facts, an evidence list (every item a link), and a "How is this computed" drawer linking to the sections below. Cards are never combined, weighted, or turned into a rank.

### 7.1 Footprint <a id="footprint"></a>
What part of today's code this person wrote. HEAD snapshot (not range-filtered).
- `surviving_share(p) = surviving_lines(p) / ownership_lines_total` (all source+test lines at HEAD, including unattributed).
- `modules_top_owner(p)`: modules where `p` has the largest surviving lines.
- `area_share(p, a) = surviving_lines(p, a) / ownership_lines(a)`: the denominator is all source and test lines in the area's subtree at HEAD, attributed or not (the same denominator as `surviving_share`, which is the root's `area_share`), so a share is never inflated by unattributed lines. `area_last_change(p, a)` is the author date of `p`'s latest credited change in the area's subtree, a commit or a merged PR, whatever the range. Both are the per-area figures shown beside the evidence and in the person's areas tab (HEAD snapshot for the share, all time for the date).
- On the person's module treemap a tile shows `own_share(p, m) = (surviving_lines(p, m) − Σ surviving_lines(p, n) over the modules n nested directly in m) / module_ownership_lines(m)`: the share of the module's own files, so a parent module is not credited with the code of its nested modules.
- Evidence: top 5 areas by `p`'s surviving lines, with share of each area. The list is of modules (the root, which holds everything, only when the repository has no other module), so one stretch of code is not listed again under each of its parent directories.
- Later (not MVP): weighting by import-graph centrality.

### 7.2 Knowledge concentration — a project risk <a id="knowledge"></a>
Where knowledge depends on very few people. Framed as risk to the project, never as an achievement; styled neutrally/with warning icon, never sorted as a leaderboard.

Per module `m` with attributed non-bot surviving lines `L_m`, owners sorted by surviving lines `s_1 ≥ s_2 ≥ …`:

```
bus_factor(m) = min k such that s_1 + … + s_k ≥ 0.5 · L_m
risk(m) = orphaned      if all top-k owners (k = bus_factor) have last_contribution_at < as_of − 180 days
        = single_owner  else if bus_factor = 1 and ownership_lines(m) ≥ 200
        = none          otherwise
```

- Module figures are computed over the files that belong to the module (deepest module, §8.2), so every file counts for exactly one module and the root module `(root)` holds only the files outside all other modules. Bots are left out of `L_m`, owner ranking and top owner; ties go to the lower person id. `top_owner_share = s_1 / L_m`. `ownership_lines(m)` is all source and test lines of those files, attributed or not. Plain (non-module) directories get surviving lines, top owner and coverage over their whole subtree, but no bus factor or risk.
- Person card: `modules_sole_knowledge(p)` = modules with `bus_factor = 1` and `ownership_lines(m) ≥ 200` whose top owner is `p` (the size rule of `single_owner`, so a tiny module is not counted as a knowledge risk); evidence lists them with share and last activity.
- Repo dashboard: list of `single_owner` and `orphaned` modules; `modules_at_risk` counts them.

### 7.3 Delivery <a id="delivery"></a>
`prs_merged` with breakdown by kind (§4.2), `issues_closed` and `issues_closed_weighted` (§4.4); context: median time to merge. Evidence: merged PRs grouped by kind; closed issues.

### 7.4 Collaboration <a id="collaboration"></a>
`reviews_substantive` vs `reviews_approval_only` (§5.1), `authors_reviewed` (§5.2), `first_responses` (§5.3). Evidence: PRs reviewed, with substantive marker.

### 7.5 Durability <a id="durability"></a>
How well code holds up. `survival_rate` (§3.4), `churn_rate` with self/others split (§3.5), `commits_reverted`.
- A commit is reverted when a later commit's message contains `This reverts commit <sha>` resolving to it, and that revert is not itself reverted. A PR is reverted when any of its landing commits is reverted.
- Caveat shown in the card: reverts and rewrites are normal engineering; this dimension describes code, not people.

### 7.6 Sustainability <a id="sustainability"></a>
`tenure_days`, `active_weeks`, `active_week_ratio`, `last_contribution_at` (§6), and a weekly activity strip.

## 8. Structure and "what they built"

### 8.1 Areas <a id="areas"></a>
An **area** is any directory that exists at HEAD (root = the repository). Every HEAD file belongs to its parent directory's area; areas aggregate their whole subtree.

### 8.2 Modules <a id="modules"></a>
A **module** is an area designated as a unit for ownership and bus factor:
1. **Manifest rule**: directories at depth 1–4 containing `package.json`, `Cargo.toml`, `go.mod`, `pyproject.toml`, `setup.py`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `*.csproj`, `mix.exs`, `Gemfile`/`*.gemspec`, `composer.json`, `pubspec.yaml` — excluding vendored and generated paths and manifests inside test-fixture trees (`fixtures/`, `testdata/`, `__mocks__/`); workspace packages in `tests/`, `e2e/` or `testing/` are modules. Used when it yields ≥ 2 modules.
2. **Top-level rule** (otherwise): each depth-1 directory is a module; container directories (`src`, `lib`, `libs`, `packages`, `apps`, `services`, `cmd`, `internal`, `pkg`, `modules`, `crates`, `plugins`) are replaced by their children.
3. Files not under any module belong to the root module `(root)`. The root is always a module (`module_kind = root`); a container directory without child directories stays a module itself, and files directly inside a replaced container belong to the root module.

Nested modules: a file belongs to its deepest module.

### 8.3 Path lineage <a id="lineage"></a>
Renames are ordered by commit order (`committed_at`, then sha), so a rebased rename still precedes the commits built on it; weekly buckets and churn use the author date. Historical paths are mapped to HEAD paths by following renames detected with `-M` (copies `-C` do not transfer lineage). Processing commits newest → oldest with a map seeded `headPath → headPath`: a rename `old → new` maps `old` to whatever `new` maps to, for older commits. Paths with no HEAD lineage (deleted files) are attributed to the deepest HEAD directory that is a prefix of the historical path, else root. A change whose source path is also changed in the same commit is a copy (`-C` only detects copies of files the commit modifies) and is not a rename. A file's identity for breadth (§3.6) and churn (§3.5) is its last path after following renames (its HEAD path, or its last historical path when deleted).

### 8.4 PR to area <a id="pr-to-area"></a>
PR files (`pr_files`) map to areas by path at PR time. `primary_area` = module with the most counted changed lines in the PR; `module_area_ids` = all modules touched. Changed lines are additions + deletions of counted-class files that are not outliers; `run_prs.lines_effective` is that sum.

The PRs touching an area (the area page's list, `area_prs`) are the merged PRs with at least one `pr_files` path under the directory (`<area path>/…`; the root has every PR), within the date range by merge date, leaving out PRs credited only to bots (as the repository counts do). The list counts a PR when any of its files is under the directory, whatever the file's class, while the weekly series (`run_area_person_weekly.prs_merged`) and the per-person area figures count a PR only when it has a counted-class file there (§2.5), so the list can be longer than the chart's total for the same range. A PR page lists each file with its class and, when the file's lines are not in `lines_effective`, the reason, in the precedence of §3.3: `generated`, `vendored`, `lockfile`, `binary` (the file's class) or `outlier`. A path that exists at HEAD uses the run's own class for it; a path that is gone is classified by its name alone, so a rule that needs `.gitattributes` or the file's content may not apply to it.

### 8.5 Feature clusters <a id="clusters"></a>
Deterministic grouping of a person's (or the repo's) credited merged PRs:
- `scope` = Conventional Commit scope of the PR title, else the first label that is not a kind label (§4.2), else none.
- `key = <primary module path> | <scope or '*'>`.
- A cluster needs ≥ 2 PRs; the singletons of a module are pooled into one "Other work in <module>" bucket (key `<module path>|~`, any size). Max 12 clusters per person, ordered by PR count, then most recent merge.
- Names: written by the smart-tier model from the cluster's PR one-liners (≤ 6 words); fallback `"<module name> · <scope>"`. The grouping itself never depends on the LLM.

### 8.6 PR summaries and narratives <a id="summaries"></a>
- **PR summary** (fast model, one per merged PR): `{ one_line (≤ 120 chars), kind, areas[] (≤ 5 short tags) }`. Input: title, body excerpt (≤ 4,000 chars), labels, top 50 changed paths with class, first 20 commit subjects, linked issue titles, line counts. No source code is sent.
- **Person narrative** (smart model, people with ≥ `LLM_NARRATIVE_MIN_PRS` summarized merged PRs): `{ headline {text, prs[]}, themes[≤5] {title, description, prs[]}, notable[≤5] {claim, prs[]} }`, built only from that person's credited PR summaries (newest 150) and their stats.
- **Citation validator**: a claim is dropped if `prs` is empty, if any cited number is not a merged PR credited to the person in this run, or if its text mentions `#N` not in its own `prs`. If the headline is dropped, the narrative shows themes only; if everything is dropped, no narrative is shown.
- Labeled in the UI: "Auto-generated from PR history". Cached by `(subject, prompt_version, model, input_hash)`.

## 9. Date ranges <a id="ranges"></a>
`range = all | 12m | 6m | 90d | YYYY-MM..YYYY-MM`, anchored to the run's completion time and snapped to whole ISO weeks (DATA_MODEL §8). Additive metrics, active weeks, and survival-of-code-written-in-range are range-filtered. HEAD snapshots (footprint, ownership, bus factor) and all-time context metrics (tenure, churn rate, time to merge) show an "all time" / "as of HEAD" badge instead.

Weekly area series (`run_area_person_weekly`) exist for the root, areas at depth ≤ 2 and module areas with their ancestors; for any deeper non-module area the module's series is shown instead (DATA_MODEL §7).

## 10. Known limitations
- Work done outside the default branch, in unmerged branches, or in other repositories is not counted.
- Squash merges by tools other than GitHub may lose co-author information.
- Unlinked identities may split one human into several people (fix: `.mailmap`).
- PR file paths are as of the PR; areas renamed later may under-count historic PRs for the new path.
- Pair/mob programming without `Co-authored-by` trailers is credited to the committer's author field only.
- Weeks are UTC; contributors far from UTC may see weekend work in adjacent weeks.
- Sampled ownership is an estimate; coverage is shown.

## 11. Metric registry

`@shiplog/core/metrics/registry.ts` exports one entry per id: `{ id, label, unit, rangeBehavior: 'additive'|'snapshot'|'all_time', docAnchor, short }`. UI labels and drawer text come only from this registry.

| id | label | unit | range | doc |
|---|---|---|---|---|
| `commits` | Commits | count | additive | #commits |
| `lines_added_effective` | Lines added (effective) | lines | additive | #effective-lines |
| `lines_deleted_effective` | Lines removed (effective) | lines | additive | #effective-lines |
| `lines_excluded` | Excluded lines | lines | all_time | #exclusions |
| `surviving_lines` | Surviving lines | lines | additive (by authoring week) | #survival |
| `survival_rate` | Survival rate | % | additive (ratio of sums) | #survival |
| `churn_rate` | Churn (21 days) | % | all_time | #churn |
| `files_touched` | Files touched | count | all_time | #breadth |
| `modules_touched` | Modules touched | count | additive (distinct) | #breadth |
| `prs_opened` | PRs opened | count | additive | #prs |
| `prs_merged` | PRs merged | count | additive | #prs |
| `prs_by_kind` | PRs by kind | count | additive | #pr-kind |
| `pr_median_hours_to_merge` | Median time to merge | hours | all_time | #time-to-merge |
| `issues_closed` | Issues closed via PRs | count | additive | #issues |
| `issues_closed_weighted` | Issues closed (engagement-weighted) | weighted count | additive | #issues |
| `reviews_substantive` | Substantive reviews | PRs | additive | #reviews |
| `reviews_approval_only` | Approval-only reviews | PRs | additive | #reviews |
| `authors_reviewed` | Authors reviewed | people | additive (distinct) | #reach |
| `review_partners` | Review partners | PRs | additive | #reach |
| `first_responses` | First responses | PRs | additive | #first-responder |
| `first_contribution_at` / `last_contribution_at` | First / last contribution | date | all_time | #tenure |
| `tenure_days` | Tenure | days | all_time | #tenure |
| `active_weeks` | Active weeks | weeks | additive | #active-weeks |
| `active_week_ratio` | Active-week ratio | % | all_time | #active-weeks |
| `surviving_share` | Share of current code | % | snapshot | #footprint |
| `area_share` | Share of area | % | snapshot | #footprint |
| `area_last_change` | Last change in area | date | all_time | #footprint |
| `modules_top_owner` | Modules as top owner | count | snapshot | #footprint |
| `bus_factor` | Bus factor | people | snapshot | #knowledge |
| `modules_sole_knowledge` | Single-owner modules | count | snapshot | #knowledge |
| `modules_at_risk` | Modules at risk | count | snapshot | #knowledge |
| `top_owner_share` | Top owner share | % | snapshot | #knowledge |
| `ownership_lines` | Lines in module | lines | snapshot | #knowledge |
| `ownership_coverage` | Ownership coverage | % | snapshot | #survival |
| `top_owner_last_active` | Owner last active | date | snapshot | #knowledge |
| `feature_clusters` | Feature clusters | PRs | snapshot | #clusters |
| `contributors` | Contributors | people | additive (distinct) | #contributors |
| `commits_reverted` | Commits reverted | count | all_time | #durability |
| `area_files` | Files in area | count | snapshot | #areas |
| `area_prs` | PRs touching the area | PRs | additive | #pr-to-area |
| `pr_time_to_merge` | Time to merge | hours | all_time | #time-to-merge |
| `pr_lines_effective` | Changed lines (effective) | lines | all_time | #pr-to-area |
