# ShipLog UI Specification

Clean, minimalist, evidence-first. The UI never shows a single score, a pie, a radar, or a gauge. Every entity name is a link, every chart has a table alternative, every metric has a "How is this computed" drawer.

Stack: Next.js App Router (RSC), Tailwind v4 (CSS-first config), shadcn/ui (copied components), ECharts (ADR 0006), cmdk, `next/og`.

## 1. Design tokens

Defined once in `apps/web/styles/globals.css` as CSS variables; Tailwind theme maps to them. Theme: `<html data-theme="light|dark">`, default from `prefers-color-scheme`, toggle persisted in a cookie (no flash: read cookie in root layout).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#fafafa` | `#09090b` | Page |
| `--surface` | `#ffffff` | `#18181b` | Cards, tables, chart surface |
| `--fg` | `#18181b` | `#fafafa` | Primary text |
| `--fg-muted` | `#52525b` | `#a1a1aa` | Secondary text (≥ 6.9:1) |
| `--fg-subtle` | `#71717a` | `#a1a1aa` | Axis labels, captions (≥ 4.6:1) |
| `--border` | `#e4e4e7` | `#27272a` | Hairlines (1px) |
| `--border-strong` | `#d4d4d8` | `#3f3f46` | Inputs, chart baseline |
| `--accent` | `#256abf` | `#5598e7` | Links, focus ring, primary button, single-series charts (5.4:1 / 5.9:1) |
| `--accent-fg` | `#ffffff` | `#09090b` | Text on accent |
| `--warn` | `#fab219` | `#fab219` | Knowledge-risk marker — always with icon + label |
| `--critical` | `#d03b3b` | `#d03b3b` | Failed state — always with icon + label |

Typography: Inter (UI, 14 px base, tables 13 px, `font-variant-numeric: tabular-nums` in tables, axes and stat values) and JetBrains Mono (SHAs, paths, PR numbers, code-like values). Loaded with `next/font/local` from `apps/web/assets/fonts/` (variable WOFF2, Latin and Latin Extended subsets as separate families so ł ř ő ș render in the real face, OFL licenses alongside), so builds and pages make no requests to Google. The generated images (§4.9) use static TTF instances of the same files (Inter and JetBrains Mono at weights 400 and 600, Latin and Latin Extended; the image renderer reads TTF, OTF and WOFF but not WOFF2), cut from the variable fonts and kept beside them.

Layout: max content width 1200 px, 8 px spacing grid, cards with 1 px `--border` and 8 px radius, no shadows except popovers/dialogs, generous whitespace, one accent color only.

## 2. Charts

### 2.1 Library and wrapper
- ECharts via `echarts/core` with only: `BarChart`, `LineChart`, `TreemapChart`, `HeatmapChart`, `GridComponent`, `TooltipComponent`, `LegendComponent`, `AriaComponent`, `SVGRenderer`. No other chart dependency, no React wrapper package.
- One client component `components/charts/chart.tsx`: `<Chart option height ariaLabel />` handles init (SVG renderer), `ResizeObserver`, dispose, theme (reads CSS variables at mount and on theme change), and `prefers-reduced-motion` (animation off).
- Each ECharts chart type is a small typed builder (`weekly-bars.ts`, `ownership-bar.ts`, `areas-treemap.ts`) that turns DTOs into an ECharts option. Builders are pure and unit-tested. The activity strip and the PR kind bars are not ECharts charts: they are drawn on the server as SVG and HTML (`activity-strip.ts`, `kind-bars.ts` are the pure builders of their cells and bars), so they add no client JavaScript and the heatmap and line chart types stay uninstalled until something needs them.
- Every chart is wrapped in `<ChartCard title metricId>` with a **Chart | Table** toggle (table rendered server-side from the same DTO) and a "How is this computed" link.

### 2.2 Categorical palette (people)
Validated for adjacent-pair CVD separation and normal-vision separation in both modes against the surfaces above.

| Slot | Light | Dark |
|---|---|---|
| 1 | `#2a78d6` | `#3987e5` |
| 2 | `#eb6834` | `#d95926` |
| 3 | `#1baf7a` | `#199e70` |
| 4 | `#eda100` | `#c98500` |
| 5 | `#e87ba4` | `#d55181` |
| 6 | `#008300` | `#008300` |
| 7 | `#6250d6` | `#9085e9` |
| Others | `#a1a1aa` | `#71717a` |

Rules:
- At most 7 named people per chart, then "Others" (neutral gray, never a hue).
- **Color follows the person, not the rank in the current view.** The slot map is computed once per run (top 7 non-bot people by all-time merged PRs, ties by commits) and passed to every chart on the page; changing `range` never repaints people.
- Slots 3–5 are below 3:1 on the light surface: those charts always show a legend, direct labels for ≤ 4 series, and the table view.
- Pattern fills (ECharts `aria.decal`) on when `forced-colors` is active or the user enables "Patterns" in the theme menu.
- Charts with all-pairs comparisons (none planned in MVP) are capped at 3 series.

### 2.3 Mark rules
Thin bars with 2 px surface gaps between stacked segments; 4 px rounded data ends; 2 px lines; ≥ 8 px markers; recessive gridlines (`--border`); one y-axis only (never dual-axis); legend for ≥ 2 series; tooltips on hover and keyboard focus; selective direct labels, never a number on every mark; text in text tokens, never in series color.

### 2.4 Chart inventory

| Chart | Where | Encoding | Table alternative |
|---|---|---|---|
| Weekly activity (stacked bars) | Dashboard, area page | x = week, y = selected metric (`metric=prs|commits|lines`), stack = top 7 people + Others | week × person matrix |
| Person activity (bars) | Person overview | single series, `--accent` | week, value |
| Activity strip (server SVG) | Person sustainability card | one cell per week (per month for long histories), accent ramp | week list |
| Areas treemap | Dashboard, person areas tab | size = ownership lines, color = top owner slot (or Others gray); on a person page color = the person's share of the module's own files in three accent steps (under 15%, 15–50%, over 50%; gray for none) with a legend, and the share in the tile label and tooltip; risk mode outlines `single_owner`/`orphaned` with a heavy outline + icon label | areas table |
| Ownership bar (100% horizontal stacked) | Area page, module rows | share of surviving lines by person | owner table |
| PR kinds (horizontal bars, server HTML) | Person delivery card, dashboard | one bar per kind, neutral fill + direct labels | kind, count |

## 3. Routes

| Route | Page | Data (read functions) | Params |
|---|---|---|---|
| `/` | Landing: URL input, recently analyzed repos | `listRecentRepos` | — |
| `/r/:owner/:repo` | Repo dashboard | `getRepoDashboard` | `range`, `metric`, `sort`, `dir` |
| `/r/:owner/:repo/analyzing` | Progress | `getRunStatus` (+ polling `/api/runs/:id`) | `run` |
| `/r/:owner/:repo/people` | All people | `listRepoPeople` | `range`, `sort`, `dir` |
| `/r/:owner/:repo/people/:login` | Person in repo (`:login` or `~<personId>` for unlinked) | `getPersonInRepo` | `range`, `tab=overview|prs|reviews|areas`, `sort`, `dir` |
| `/r/:owner/:repo/areas[/...path]` | Area (`/areas` alone is the root) | `getArea` | `range`, `metric`, `sort`, `dir` (the sub-areas table), `page` (the PR list) |
| `/r/:owner/:repo/prs/:number` | Pull request | `getPullRequest` | — |
| `/u/:login` | Cross-repo profile + proof cards | `getProfile` | `range` |
| `/u/:login/r/:owner/:repo` | Shareable proof card | `getProofCard` | — |
| `/api/runs/:id` | Status JSON (GET) | `getRunStatus` | — |
| `/methodology` | Rendered METRICS content with a sticky "On this page" list on wide screens. The text is compiled into the bundle at build time, but the page is rendered per request because the root layout reads the theme cookie (and the CSP nonce) | — | — |

Common behavior:
- Unknown repo → "Not analyzed yet" page with an Analyze button (no GitHub call). Repo with an active run and no live data → redirect to `/analyzing`. Renamed repo → 308 to canonical path.
- Latest run failed but an earlier run is live → page renders the live run with a banner "Latest refresh failed: <userMessage>".
- `partial` runs → collapsible warnings banner listing each warning's copy.
- `range` default `all`; invalid params fall back to defaults. `sort`/`dir` must be in a per-table allowlist.
- Every page header shows "Data as of <date> · <short head SHA>" linking to the run's details drawer (stages, durations, ownership method/coverage, LLM provider/model or "Summaries disabled").

## 4. Pages

### 4.1 Landing `/`
Single input ("github.com/owner/repo or owner/repo"), submit → server action `requestAnalysis`. Inline errors from `userMessage(code)`. Below: recently analyzed repos (name, contributors, as-of date). No marketing copy beyond one sentence.

### 4.2 Progress `/r/:owner/:repo/analyzing`
- Vertical list of the 7 stages with state icons (pending, running with progress `done/total label`, done, skipped, degraded, failed) and durations.
- Client poller: `GET /api/runs/:id` every 2 s, backing off to 5 s after 1 minute; `aria-live="polite"` region announces stage changes.
- Waiting for rate limit → "Paused until HH:MM (GitHub rate limit)".
- `ready|partial` → `router.replace` to dashboard. `failed` → error copy + "Try again" (new request). `superseded` → follow `duplicate_of_run_id`.
- Status JSON: `{ id, status, stage, stages, progress, waitingUntil, warnings, error: { code, message } | null, redirectTo | null }`.

### 4.3 Repo dashboard `/r/:owner/:repo`
1. Header: owner/repo (external link to GitHub), description, as-of line, range picker, Refresh button (disabled with tooltip during cooldown or active run).
2. Facts row (plain labeled numbers, each with a drawer link and a weekly sparkline): Contributors · Merged PRs · Commits · Effective lines (shown as `+added / −removed`) · Modules at risk. All come from the non-bot repository series (`run_repo_weekly`), so they agree for `all` and for any range. Sparklines show weekly values (averaged into buckets when the history is long, aligned to the newest week) and stop before the week in which the run finished, because that week is incomplete.
3. Weekly activity chart: stacked bars by week; when the history spans more than 104 weeks it is drawn by month (the table alternative uses the same months), axis labels carry the year when the history crosses one, bars narrower than 4 px lose their surface gap, and the legend scrolls on one line.
4. People (top 20, link "All people"): Person · PRs merged · Substantive reviews · Commits · Effective lines · Share of current code · Active weeks · Last active. Default sort `prs_merged desc`; repos without PRs default to `commits desc`.
5. Areas: modules treemap + Knowledge risk list (module, bus factor, top owner, share, last active, risk label). Both are HEAD snapshots and carry the "as of HEAD" badge whatever the range.
6. Feature clusters (repo-level, if summaries enabled): name, module, PR count, top contributors.
7. Recent merged PRs (10): number, title, kind chip, one-line summary, authors.
8. Automated contributors (collapsed): bots with commit/PR counts.

### 4.4 People `/r/:owner/:repo/people`
Full sortable table of all non-bot people with every person-level metric column from the registry (grouped headers: Code · Delivery · Collaboration · Sustainability). Client-side text filter. Unlinked badge with tooltip "No GitHub account matched; add a .mailmap entry to merge identities". Bots in a separate collapsed table.

### 4.5 Person `/r/:owner/:repo/people/:login`
- Header: avatar, display name, @login (external link), badges, first → last contribution, active weeks, buttons: "Proof card" (linked users only: bots and unlinked identities have no `/u/` page), "Copy link".
- `tab=overview` (default):
  - Narrative block (if present; only a narrative written under the current prompt version is shown, and only claims all of whose citations are merged PRs credited to the person in the run: a claim with any other citation is dropped whole, METRICS 8.6): headline, themes with description; each claim followed by PR chips (`#123` → PR page). Label "Auto-generated from PR history" + "How is this generated" drawer (prompt version, model, dropped claims count).
  - Six impact cards (3 × 2 grid): Footprint, Knowledge concentration, Delivery, Collaboration, Durability, Sustainability. Each: 2–4 facts, up to 5 evidence links, "How is this computed". Snapshot figures (Footprint, Knowledge concentration, the areas tab and its treemap) always carry an "as of HEAD" badge, since the date range never applies to them; all-time facts show "all time" when `range ≠ all`. The sampled-ownership notice shows once on the page and as a badge on each card that rests on ownership. Knowledge concentration uses neutral styling + warn icon and the copy "Knowledge risk for the project, not a performance measure."
  - "Works most with" card (full width, below the impact cards): two columns, "They review" (the non-bot authors whose PRs the person reviewed) and "Reviewed by" (the non-bot reviewers of the person's PRs), each the top 5 by PRs with "N PRs · M substantive" per row (METRICS 5.2 Review partners, one count per PR), an avatar and a link to the person's page that keeps the range, "and N more" and, for the first column, a link to the reviews tab. The columns stack on narrow screens. Each column has its own empty text, one line replaces both when both are empty, and the card is left out for bots and unlinked people.
  - Activity chart (single series).
  - What they built: feature clusters (name, module link, PR chips, kinds).
- `tab=prs`: credited PRs — number, title, kind, role (author/co-author), merged date, areas (links), one-line summary.
- `tab=reviews`: PRs reviewed — PR, author (link), substantive/approval, first responder marker, date.
- `tab=areas`: areas table (area link, surviving lines, share of area, effective lines, last change) + treemap shading modules by this person's share of their own files. The table lists areas where the person has surviving code; a directory whose only child directory holds exactly the same lines is shown once, as that child, with its full path.

### 4.6 Area `/r/:owner/:repo/areas[/...path]`
Breadcrumb (`owner/name`, then "Areas" for the root and every ancestor, each a link; the current directory is text); header: path (mono), module badge, files by class, ownership coverage; ownership bar + owners table (subtree); for a module area, a "Module (own files)" panel with its bus factor, risk and top owner, which states its own line count (`module_ownership_lines`) because it excludes nested modules and so can differ from the subtree figures above it. this area's bus factor, risk and top owner appear only in the module panel (the sub-areas table shows each child's); the repository root page shows the module list instead of owner figures for the root module; sub-areas table (name, files, ownership lines, top owner, bus factor); weekly activity for this area (a directory without weekly rows of its own shows its module's series and says so); PRs touching this area (paginated, 25). The ownership bar is drawn on the server (flex segments with a legend); the owners table under it, which adds up to the attributed lines with the bots and the people beyond the first 25 summed into rows, is its table alternative and is always visible. Ownership and sub-areas are HEAD snapshots; the weekly chart and the PR list follow `range`.

### 4.7 Pull request `/r/:owner/:repo/prs/:number`
Title, `#number` (external link), state, kind (+ source), credited authors (links, role), merged by (labeled "merged by", not credited), created/merged dates, time to merge; summary (labeled); areas touched (links); files table (path mono → area link, class, +/−, counted or excluded reason); reviews (reviewer link, state, substantive marker, first responder); linked issues (number, title, engagement weight); landing commits (short SHA mono, external link). PR body is not rendered.

### 4.8 Cross-repo profile `/u/:login`
Header as person page (without the Proof card button); one card per analyzed public repo where the person has activity (repo link, period, PRs merged, substantive reviews, issues closed via PRs, share of current code with its "as of HEAD" badge, links to person page and proof card). Counts follow `range`, each repository's range anchored to its own run; the share is a HEAD snapshot and the period is all time. Totals are explicitly labeled "Sum across N repositories" and contain only additive counts (PRs merged, substantive reviews, issues closed): never a share or a ratio. Only linked GitHub users have a profile: bots, unlinked identities and people whose only repositories are private answer 404. Private repositories are never listed or counted. A login in another casing, or `~<id>` for a user who has a login, answers 308 to the canonical address.

### 4.9 Proof card `/u/:login/r/:owner/:repo`
A single card (screen and print styles), content in this order:
1. Person (avatar, name, @login) × repository, period (first – last contribution).
2. Role line: top 3 areas by surviving lines (links).
3. Facts: PRs merged (with kind bars), substantive reviews, issues closed via PRs, share of current code, active weeks.
4. Narrative headline + up to 3 themes with PR citations, labeled "Auto-generated from PR history". Omitted when summaries are disabled.
5. Footer: "Data as of <date>" · "How these numbers are computed" (→ `/methodology`) · deep link to the full person page.
- Actions: Copy link, Download image (the OG image URL).
- `opengraph-image.tsx` (1200 × 630, Node runtime) renders name, repo, period, 3–4 facts, top areas, ShipLog wordmark; fonts from `assets/fonts`. Also OG images for dashboard and person pages. `Cache-Control: public, max-age=3600`. The image shows no generated text, no avatar (nothing is fetched at render time) and no score; a string with any character the bundled fonts cannot draw exactly is never approximated: a name falls back to the login (or "Contributor" when there is none, with no "@" line), an area path or description is left out, and an address that names nothing gets the generic ShipLog image, never a 404 or a 500.
- Private repos: the card renders with a "Private repository" badge and the line "Visible to anyone who can reach this deployment." beside the actions, but the page and every page of the repository send `X-Robots-Tag: noindex, nofollow` (and a robots meta tag), its title and description are generic (so are the titles of the repository's other pages), its image endpoint returns the generic image (byte for byte the site's own, so no repository data can be in it) and "Download image" is not offered. Copy link copies the absolute canonical URL, `APP_BASE_URL` plus the card's path, and the same text is printed in the card's footer, so it does not depend on JavaScript. The print stylesheet prints the card on one A4 or Letter page in the light palette without the site chrome, with the methodology address written out.

## 5. Shared components

| Component | Purpose |
|---|---|
| `PersonLink`, `AreaLink`, `PrLink`, `RepoLink` | The only way to render entity names (always links, preserve `range`) |
| `MetricValue` | Formats via registry unit; tabular; tooltip with exact value |
| `HowComputed` | Drawer (shadcn `Sheet`) with registry `short` text + link to METRICS anchor |
| `RangePicker` | Presets all / 12m / 6m / 90d + custom month range; updates URL |
| `SortableTable` | Server-rendered sortable headers via `sort`/`dir` links |
| `ChartCard` | Title, Chart/Table toggle, how-computed link |
| `Badge` variants | unlinked, bot, as-of-HEAD, all-time, sampled, auto-generated |
| `WarningsBanner` | Run warnings |
| `CommandMenu` | ⌘K |
| Skeletons | `loading.tsx` per segment mirroring final layout |

## 6. ⌘K command menu
- `cmdk` dialog opened with ⌘K / Ctrl+K or the header search button.
- Inside `/r/...`: groups People, Areas, Pull requests (scoped to the live run); elsewhere: Repositories and People across repos.
- Server action `search({ scope, q })`, debounced 150 ms, top 8 per group, backed by trigram indexes; numeric query `#123` jumps to the PR. A person found outside a repository opens their cross-repository profile `/u/:login`; unlinked identities, bots and private repositories are not searched outside a repository.
- Static actions: Toggle theme, Copy link, Go to methodology.

## 7. Accessibility (WCAG 2.2 AA)
- Text contrast ≥ 4.5:1 (tokens above verified); non-text ≥ 3:1 or relief (labels/table).
- Full keyboard support; visible 2 px `--accent` focus ring; skip-to-content link; logical heading order.
- Color never the only carrier: risk and status use icon + label; series identity via legend/labels.
- `prefers-reduced-motion` disables chart and skeleton animations.
- Charts expose `aria-label` summaries (ECharts aria) plus the table alternative.
- Axe check in the Playwright smoke suite (no serious/critical violations).
