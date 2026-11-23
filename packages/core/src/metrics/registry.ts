export type MetricUnit =
  | 'count'
  | 'lines'
  | '%'
  | 'hours'
  | 'days'
  | 'weeks'
  | 'date'
  | 'people'
  | 'PRs'
  | 'weighted count';

/** How a metric responds to a date range (METRICS §9, DATA_MODEL §8). */
export type RangeBehavior = 'additive' | 'snapshot' | 'all_time';

export interface MetricDefinition {
  id: MetricId;
  label: string;
  unit: MetricUnit;
  rangeBehavior: RangeBehavior;
  /** Anchor in METRICS.md, including the leading `#`. */
  docAnchor: string;
  /** One or two sentences for the "How is this computed" drawer. */
  short: string;
}

const DEFINITIONS = [
  {
    id: 'commits',
    label: 'Commits',
    unit: 'count',
    rangeBehavior: 'additive',
    docAnchor: '#commits',
    short: 'Non-merge commits where the person is the author or a co-author.',
  },
  {
    id: 'lines_added_effective',
    label: 'Lines added (effective)',
    unit: 'lines',
    rangeBehavior: 'additive',
    docAnchor: '#effective-lines',
    short:
      'Added lines in source, test, docs and config files, excluding sweeps and outliers, split evenly between co-authors.',
  },
  {
    id: 'lines_deleted_effective',
    label: 'Lines removed (effective)',
    unit: 'lines',
    rangeBehavior: 'additive',
    docAnchor: '#effective-lines',
    short: 'Deleted lines counted the same way as effective added lines.',
  },
  {
    id: 'lines_excluded',
    label: 'Excluded lines',
    unit: 'lines',
    rangeBehavior: 'all_time',
    docAnchor: '#exclusions',
    short:
      'Lines left out of the totals, by reason: generated, vendored, lockfile, binary, sweep or outlier.',
  },
  {
    id: 'surviving_lines',
    label: 'Surviving lines',
    unit: 'lines',
    rangeBehavior: 'additive',
    docAnchor: '#survival',
    short: 'Lines in source and test files at HEAD that git blame attributes to the person.',
  },
  {
    id: 'survival_rate',
    label: 'Survival rate',
    unit: '%',
    rangeBehavior: 'additive',
    docAnchor: '#survival',
    short: 'Surviving lines divided by lines added in source and test files, capped at 100%.',
  },
  {
    id: 'churn_rate',
    label: 'Churn (21 days)',
    unit: '%',
    rangeBehavior: 'all_time',
    docAnchor: '#churn',
    short:
      'Share of newly written lines that were rewritten within 21 days; an approximation shown for context.',
  },
  {
    id: 'files_touched',
    label: 'Files touched',
    unit: 'count',
    rangeBehavior: 'all_time',
    docAnchor: '#breadth',
    short: 'Distinct files in counted classes with at least one credited non-sweep change.',
  },
  {
    id: 'modules_touched',
    label: 'Modules touched',
    unit: 'count',
    rangeBehavior: 'additive',
    docAnchor: '#breadth',
    short: 'Distinct modules containing the files the person changed.',
  },
  {
    id: 'prs_opened',
    label: 'PRs opened',
    unit: 'count',
    rangeBehavior: 'additive',
    docAnchor: '#prs',
    short: 'Pull requests the person authored, in any final state.',
  },
  {
    id: 'prs_merged',
    label: 'PRs merged',
    unit: 'count',
    rangeBehavior: 'additive',
    docAnchor: '#prs',
    short: 'Merged pull requests where the person is credited as author or co-author.',
  },
  {
    id: 'prs_by_kind',
    label: 'PRs by kind',
    unit: 'count',
    rangeBehavior: 'additive',
    docAnchor: '#pr-kind',
    short: 'Merged pull requests grouped by kind, from the title, labels or a generated summary.',
  },
  {
    id: 'pr_median_hours_to_merge',
    label: 'Median time to merge',
    unit: 'hours',
    rangeBehavior: 'all_time',
    docAnchor: '#time-to-merge',
    short: 'Median hours from opening to merging a pull request; depends heavily on team process.',
  },
  {
    id: 'issues_closed',
    label: 'Issues closed via PRs',
    unit: 'count',
    rangeBehavior: 'additive',
    docAnchor: '#issues',
    short: 'Issues closed by a merged pull request the person is credited on.',
  },
  {
    id: 'issues_closed_weighted',
    label: 'Issues closed (engagement-weighted)',
    unit: 'weighted count',
    rangeBehavior: 'additive',
    docAnchor: '#issues',
    short: 'Closed issues weighted by comments, reactions and participants, capped at 5 per issue.',
  },
  {
    id: 'reviews_substantive',
    label: 'Substantive reviews',
    unit: 'PRs',
    rangeBehavior: 'additive',
    docAnchor: '#reviews',
    short:
      'Pull requests by others where the person requested changes, commented inline or wrote a real review.',
  },
  {
    id: 'reviews_approval_only',
    label: 'Approval-only reviews',
    unit: 'PRs',
    rangeBehavior: 'additive',
    docAnchor: '#reviews',
    short: 'Pull requests the person approved without leaving a substantive review.',
  },
  {
    id: 'authors_reviewed',
    label: 'Authors reviewed',
    unit: 'people',
    rangeBehavior: 'additive',
    docAnchor: '#reach',
    short: 'Distinct other authors whose pull requests the person reviewed substantively.',
  },
  {
    id: 'review_partners',
    label: 'Review partners',
    unit: 'PRs',
    rangeBehavior: 'additive',
    docAnchor: '#reach',
    short:
      'The pull requests on which two people meet in a review, counted once per PR: a substantive review, or an approval without one. Bots and self-reviews are left out.',
  },
  {
    id: 'first_responses',
    label: 'First responses',
    unit: 'PRs',
    rangeBehavior: 'additive',
    docAnchor: '#first-responder',
    short: 'Pull requests where the person was the first non-author to review or comment.',
  },
  {
    id: 'first_contribution_at',
    label: 'First contribution',
    unit: 'date',
    rangeBehavior: 'all_time',
    docAnchor: '#tenure',
    short: 'Earliest commit, pull request, review or closed issue credited to the person.',
  },
  {
    id: 'last_contribution_at',
    label: 'Last contribution',
    unit: 'date',
    rangeBehavior: 'all_time',
    docAnchor: '#tenure',
    short: 'Latest commit, pull request, review or closed issue credited to the person.',
  },
  {
    id: 'tenure_days',
    label: 'Tenure',
    unit: 'days',
    rangeBehavior: 'all_time',
    docAnchor: '#tenure',
    short: 'Days from first to last contribution, inclusive.',
  },
  {
    id: 'active_weeks',
    label: 'Active weeks',
    unit: 'weeks',
    rangeBehavior: 'additive',
    docAnchor: '#active-weeks',
    short: 'ISO weeks (UTC, Monday start) with at least one contribution.',
  },
  {
    id: 'active_week_ratio',
    label: 'Active-week ratio',
    unit: '%',
    rangeBehavior: 'all_time',
    docAnchor: '#active-weeks',
    short: 'Active weeks divided by the weeks from first to last contribution.',
  },
  {
    id: 'surviving_share',
    label: 'Share of current code',
    unit: '%',
    rangeBehavior: 'snapshot',
    docAnchor: '#footprint',
    short: 'Surviving lines divided by all source and test lines at HEAD.',
  },
  {
    id: 'area_share',
    label: 'Share of area',
    unit: '%',
    rangeBehavior: 'snapshot',
    docAnchor: '#footprint',
    short:
      "The person's surviving lines in an area divided by all source and test lines in the area at HEAD, attributed or not.",
  },
  {
    id: 'area_last_change',
    label: 'Last change in area',
    unit: 'date',
    rangeBehavior: 'all_time',
    docAnchor: '#footprint',
    short:
      "The author date of the person's latest credited change in the area (a commit or a merged PR), whatever the range.",
  },
  {
    id: 'modules_top_owner',
    label: 'Modules as top owner',
    unit: 'count',
    rangeBehavior: 'snapshot',
    docAnchor: '#footprint',
    short: 'Modules where the person has the most surviving lines.',
  },
  {
    id: 'bus_factor',
    label: 'Bus factor',
    unit: 'people',
    rangeBehavior: 'snapshot',
    docAnchor: '#knowledge',
    short:
      "Fewest people who together own at least half of a module's surviving lines; a project risk, not an achievement.",
  },
  {
    id: 'modules_sole_knowledge',
    label: 'Single-owner modules',
    unit: 'count',
    rangeBehavior: 'snapshot',
    docAnchor: '#knowledge',
    short: 'Modules with a bus factor of 1 whose top owner is the person; a project risk.',
  },
  {
    id: 'modules_at_risk',
    label: 'Modules at risk',
    unit: 'count',
    rangeBehavior: 'snapshot',
    docAnchor: '#knowledge',
    short:
      'Modules with a single owner (bus factor 1 and at least 200 lines) or whose top owners have all been inactive for 180 days; a project risk.',
  },
  {
    id: 'top_owner_share',
    label: 'Top owner share',
    unit: '%',
    rangeBehavior: 'snapshot',
    docAnchor: '#knowledge',
    short: "The top owner's share of the module's attributed surviving lines, bots left out.",
  },
  {
    id: 'ownership_lines',
    label: 'Lines in module',
    unit: 'lines',
    rangeBehavior: 'snapshot',
    docAnchor: '#knowledge',
    short:
      "Source and test lines at HEAD in the module's own files, attributed or not; nested modules are counted separately.",
  },
  {
    id: 'ownership_coverage',
    label: 'Ownership coverage',
    unit: '%',
    rangeBehavior: 'snapshot',
    docAnchor: '#survival',
    short:
      'Share of the counted lines at HEAD that were blamed; below 100% when ownership is sampled or files timed out.',
  },
  {
    id: 'top_owner_last_active',
    label: 'Owner last active',
    unit: 'date',
    rangeBehavior: 'snapshot',
    docAnchor: '#knowledge',
    short:
      "The last credited change by the module's top owner; a module whose top owners are all older than 180 days is orphaned.",
  },
  {
    id: 'feature_clusters',
    label: 'Feature clusters',
    unit: 'PRs',
    rangeBehavior: 'snapshot',
    docAnchor: '#clusters',
    short:
      'Groups of merged PRs that share a module and scope; the count is the merged PRs in the group, and the grouping never depends on a model.',
  },
  {
    id: 'contributors',
    label: 'Contributors',
    unit: 'people',
    rangeBehavior: 'additive',
    docAnchor: '#contributors',
    short:
      'People, bots left out, with at least one credited contribution; unlinked identities count as people.',
  },
  {
    id: 'area_files',
    label: 'Files in area',
    unit: 'count',
    rangeBehavior: 'snapshot',
    docAnchor: '#areas',
    short: 'Files that exist at HEAD anywhere under the directory, split by file class.',
  },
  {
    id: 'area_prs',
    label: 'PRs touching the area',
    unit: 'PRs',
    rangeBehavior: 'additive',
    docAnchor: '#pr-to-area',
    short:
      'Merged PRs with at least one changed file under the directory, by its path when the PR was made; a PR credited only to bots is left out.',
  },
  {
    id: 'pr_time_to_merge',
    label: 'Time to merge',
    unit: 'hours',
    rangeBehavior: 'all_time',
    docAnchor: '#time-to-merge',
    short: "Hours from the PR's creation to its merge, draft time included; context only.",
  },
  {
    id: 'pr_lines_effective',
    label: 'Changed lines (effective)',
    unit: 'lines',
    rangeBehavior: 'all_time',
    docAnchor: '#pr-to-area',
    short:
      "Additions plus deletions of the PR's files in counted classes, outliers left out; files in other classes are listed with their reason.",
  },
  {
    id: 'commits_reverted',
    label: 'Commits reverted',
    unit: 'count',
    rangeBehavior: 'all_time',
    docAnchor: '#durability',
    short: 'Credited commits later undone by a revert commit that was not itself reverted.',
  },
] as const satisfies readonly (Omit<MetricDefinition, 'id'> & { id: string })[];

export type MetricId = (typeof DEFINITIONS)[number]['id'];

/** Every metric in METRICS §11, keyed by id. UI labels and drawer text come only from here. */
export const METRIC_REGISTRY = Object.fromEntries(DEFINITIONS.map((d) => [d.id, d])) as Record<
  MetricId,
  MetricDefinition
>;

export const METRIC_IDS = DEFINITIONS.map((d) => d.id) as readonly MetricId[];
