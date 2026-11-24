import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { bigintNumber, shaCheck, timestamptz } from './columns';
import { areaRisk, creditRole, fileClass, kindSource, moduleKind, prKind } from './enums';
import { runs } from './repos';

/** Counts keyed by file class, PR kind or exclusion reason. */
export type CountMap = Record<string, number>;

// All `run_*` tables are keyed by run, written only by the owning run and immutable after
// completion (ADR 0003). Deleting a run deletes its rows.
const runIdColumn = () =>
  uuid()
    .notNull()
    .references(() => runs.id, { onDelete: 'cascade' });

export const runRepoStats = pgTable('run_repo_stats', {
  runId: runIdColumn().primaryKey(),
  // Non-bot people with at least one credited contribution.
  contributors: integer().notNull(),
  botsExcluded: integer().notNull(),
  unlinkedPeople: integer().notNull(),
  commits: integer().notNull(),
  linesAddedEffective: doublePrecision().notNull(),
  linesDeletedEffective: doublePrecision().notNull(),
  // `{ generated, vendored, lockfile, binary, sweep, outlier }`, added + deleted.
  linesExcluded: jsonb().$type<CountMap>().notNull(),
  linesByClass: jsonb().$type<CountMap>().notNull(),
  // HEAD source + test lines.
  ownershipLinesTotal: integer().notNull(),
  survivingLinesAttributed: doublePrecision().notNull(),
  prsMerged: integer().notNull(),
  prsByKind: jsonb().$type<CountMap>().notNull(),
  reviewsSubstantive: integer().notNull(),
  issuesClosed: integer().notNull(),
  firstCommitAt: timestamptz(),
  lastCommitAt: timestamptz(),
  modulesCount: integer().notNull(),
  modulesAtRisk: integer().notNull(),
  headFilesByClass: jsonb().$type<CountMap>().notNull(),
});

/**
 * Repository-level weekly series, non-bot only (DATA_MODEL 8): what the dashboard's headline
 * figures and sparklines read, for `all` and for every range, so they always agree. A row exists
 * only for weeks with a non-zero value.
 */
export const runRepoWeekly = pgTable(
  'run_repo_weekly',
  {
    runId: runIdColumn(),
    week: date({ mode: 'string' }).notNull(),
    // Commits with at least one non-bot credited person.
    commits: integer().notNull().default(0),
    // Merged PRs with at least one non-bot credited person, bucketed by merge week.
    prsMerged: integer().notNull().default(0),
    // Non-bot share of effective lines.
    linesAddedEffective: doublePrecision().notNull().default(0),
    linesDeletedEffective: doublePrecision().notNull().default(0),
    // Issues closed through PRs with a non-bot credit, each once.
    issuesClosed: integer().notNull().default(0),
    reviewsSubstantive: integer().notNull().default(0),
    // Distinct non-bot people active in the week.
    contributors: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.runId, t.week] })],
);

/** HEAD snapshot. */
export const runFiles = pgTable(
  'run_files',
  {
    runId: runIdColumn(),
    path: text().notNull(),
    blobSha: text().notNull(),
    fileClass: fileClass().notNull(),
    lineCount: integer().notNull(),
    byteSize: integer().notNull(),
    // Deepest directory.
    areaId: integer().notNull(),
    moduleAreaId: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.path] }),
    index('run_files_run_id_area_id_idx').on(t.runId, t.areaId),
    shaCheck('run_files_blob_sha_check', t.blobSha),
  ],
);

/** Directory tree plus area stats. Root has id 0 and path ''. */
export const runAreas = pgTable(
  'run_areas',
  {
    runId: runIdColumn(),
    // Assigned in path sort order.
    id: integer().notNull(),
    // No leading or trailing slash.
    path: text().notNull(),
    parentId: integer(),
    depth: smallint().notNull(),
    // Last path segment (root = repo name).
    name: text().notNull(),
    isModule: boolean().notNull(),
    moduleKind: moduleKind(),
    // e.g. `package.json`
    manifest: text(),
    // Subtree, HEAD.
    fileCount: integer().notNull(),
    filesByClass: jsonb().$type<CountMap>().notNull(),
    // Subtree source + test lines at HEAD.
    ownershipLines: integer().notNull(),
    // Modules only: source + test lines of the module's own files (not nested modules).
    moduleOwnershipLines: integer(),
    // Excludes sweep and unattributable lines.
    survivingAttributedLines: doublePrecision().notNull(),
    // Distinct non-bot people with credited changes in the subtree, all time.
    contributors: integer().notNull(),
    commits: integer().notNull(),
    linesAddedEffective: doublePrecision().notNull(),
    linesDeletedEffective: doublePrecision().notNull(),
    firstActivityAt: timestamptz(),
    lastActivityAt: timestamptz(),
    // Modules only.
    busFactor: smallint(),
    topOwnerPersonId: bigintNumber(),
    topOwnerShare: doublePrecision(),
    topOwnerLastActiveAt: timestamptz(),
    // Modules only.
    risk: areaRisk().notNull().default('none'),
    ownershipCoverage: doublePrecision().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.id] }),
    uniqueIndex('run_areas_run_id_path_uq').on(t.runId, t.path),
    index('run_areas_run_id_parent_id_idx').on(t.runId, t.parentId),
    index('run_areas_path_trgm_idx').using('gin', t.path.op('gin_trgm_ops')),
  ],
);

/** Sparse: only non-zero rows. */
export const runAreaPersonStats = pgTable(
  'run_area_person_stats',
  {
    runId: runIdColumn(),
    areaId: integer().notNull(),
    personId: bigintNumber().notNull(),
    survivingLines: doublePrecision().notNull(),
    survivingShare: doublePrecision().notNull(),
    linesAddedEffective: doublePrecision().notNull(),
    linesDeletedEffective: doublePrecision().notNull(),
    commits: integer().notNull(),
    prsMerged: integer().notNull(),
    firstAt: timestamptz().notNull(),
    lastAt: timestamptz().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.areaId, t.personId] }),
    index('run_area_person_stats_run_id_person_id_idx').on(t.runId, t.personId),
  ],
);

/**
 * Sparse. Only for the root, areas at depth <= 2, and module areas with their ancestors (DATA_MODEL
 * 7). `week` is the ISO week Monday.
 */
export const runAreaPersonWeekly = pgTable(
  'run_area_person_weekly',
  {
    runId: runIdColumn(),
    areaId: integer().notNull(),
    personId: bigintNumber().notNull(),
    week: date({ mode: 'string' }).notNull(),
    commits: integer().notNull().default(0),
    prsMerged: integer().notNull().default(0),
    linesAddedEffective: doublePrecision().notNull().default(0),
    linesDeletedEffective: doublePrecision().notNull().default(0),
  },
  (t) => [
    // Person first: a person's series is read as one range, and rows are written in this order.
    primaryKey({ columns: [t.runId, t.personId, t.areaId, t.week] }),
    index('run_area_person_weekly_run_id_area_id_week_idx').on(t.runId, t.areaId, t.week),
  ],
);

/** One row per person with any credited activity, bots included and flagged. Columns map to METRICS. */
export const runPersonStats = pgTable(
  'run_person_stats',
  {
    runId: runIdColumn(),
    personId: bigintNumber().notNull(),
    isBot: boolean().notNull(),
    commits: integer().notNull(),
    linesAddedEffective: doublePrecision().notNull(),
    linesDeletedEffective: doublePrecision().notNull(),
    linesAddedRaw: doublePrecision().notNull(),
    linesDeletedRaw: doublePrecision().notNull(),
    linesExcluded: jsonb().$type<CountMap>().notNull(),
    linesByClass: jsonb().$type<CountMap>().notNull(),
    linesAddedOwnership: doublePrecision().notNull(),
    survivingLines: doublePrecision().notNull(),
    survivalRate: doublePrecision(),
    survivingShare: doublePrecision().notNull(),
    churnLinesSelf: doublePrecision().notNull(),
    churnLinesOthers: doublePrecision().notNull(),
    churnRate: real(),
    commitsReverted: integer().notNull(),
    filesTouched: integer().notNull(),
    modulesTouched: integer().notNull(),
    modulesTopOwner: integer().notNull(),
    modulesSoleKnowledge: integer().notNull(),
    prsOpened: integer().notNull(),
    prsMerged: integer().notNull(),
    prsByKind: jsonb().$type<CountMap>().notNull(),
    prMedianHoursToMerge: real(),
    issuesClosed: integer().notNull(),
    issuesClosedWeighted: real().notNull(),
    reviewsSubstantive: integer().notNull(),
    reviewsApprovalOnly: integer().notNull(),
    reviewsTotal: integer().notNull(),
    prsReviewed: integer().notNull(),
    authorsReviewed: integer().notNull(),
    firstResponses: integer().notNull(),
    medianFirstResponseHours: real(),
    firstContributionAt: timestamptz().notNull(),
    lastContributionAt: timestamptz().notNull(),
    tenureDays: integer().notNull(),
    activeWeeks: integer().notNull(),
    activeWeekRatio: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.personId] })],
);

/** A row exists only for weeks with at least one non-zero value, so `count(*)` = active weeks. */
export const runPersonWeekly = pgTable(
  'run_person_weekly',
  {
    runId: runIdColumn(),
    personId: bigintNumber().notNull(),
    week: date({ mode: 'string' }).notNull(),
    commits: integer().notNull().default(0),
    linesAddedEffective: doublePrecision().notNull().default(0),
    linesDeletedEffective: doublePrecision().notNull().default(0),
    // Alive at HEAD, bucketed by the authoring week.
    survivingLines: doublePrecision().notNull().default(0),
    linesAddedOwnership: doublePrecision().notNull().default(0),
    churnLines: doublePrecision().notNull().default(0),
    prsOpened: integer().notNull().default(0),
    prsMerged: integer().notNull().default(0),
    prsMergedFeat: integer().notNull().default(0),
    prsMergedFix: integer().notNull().default(0),
    prsMergedRefactor: integer().notNull().default(0),
    prsMergedPerf: integer().notNull().default(0),
    prsMergedTest: integer().notNull().default(0),
    prsMergedDocs: integer().notNull().default(0),
    prsMergedChore: integer().notNull().default(0),
    prsMergedOther: integer().notNull().default(0),
    reviewsSubstantive: integer().notNull().default(0),
    reviewsApprovalOnly: integer().notNull().default(0),
    firstResponses: integer().notNull().default(0),
    issuesClosed: integer().notNull().default(0),
    issuesClosedWeighted: real().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.personId, t.week] }),
    index('run_person_weekly_run_id_week_idx').on(t.runId, t.week),
  ],
);

/** Every PR in `pull_requests` with `updated_at_gh <= runs.github_synced_at`. */
export const runPrs = pgTable(
  'run_prs',
  {
    runId: runIdColumn(),
    prNumber: integer().notNull(),
    kind: prKind().notNull(),
    kindSource: kindSource().notNull(),
    // Module with the most effective lines in `pr_files`.
    primaryAreaId: integer(),
    moduleAreaIds: integer().array().notNull().default([]),
    // From `pr_files`, counted classes.
    linesEffective: doublePrecision().notNull(),
    isReverted: boolean().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.prNumber] })],
);

/** Merged PRs: author plus co-authors (METRICS 2.4). */
export const runPrCredits = pgTable(
  'run_pr_credits',
  {
    runId: runIdColumn(),
    prNumber: integer().notNull(),
    personId: bigintNumber().notNull(),
    role: creditRole().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.prNumber, t.personId] }),
    index('run_pr_credits_run_id_person_id_idx').on(t.runId, t.personId),
  ],
);

export const runFeatureClusters = pgTable(
  'run_feature_clusters',
  {
    runId: runIdColumn(),
    id: integer().notNull(),
    // Null = repo-level.
    personId: bigintNumber(),
    areaId: integer().notNull(),
    // Deterministic grouping key.
    key: text().notNull(),
    name: text().notNull(),
    // `llm` | `fallback`
    nameSource: text().notNull(),
    prNumbers: integer().array().notNull().default([]),
    kindCounts: jsonb().$type<CountMap>().notNull(),
    firstMergedAt: timestamptz().notNull(),
    lastMergedAt: timestamptz().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.id] }),
    index('run_feature_clusters_run_id_person_id_idx').on(t.runId, t.personId),
  ],
);

export const runPersonNarratives = pgTable(
  'run_person_narratives',
  {
    runId: runIdColumn(),
    personId: bigintNumber().notNull(),
    llmCacheKey: text().notNull(),
    promptVersion: text().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    // The model that answered; differs from `model` after a server-side fallback.
    servedModel: text(),
    // Validated `{ headline, themes[{ title, description, prs[] }], notable[{ claim, prs[] }] }`.
    narrative: jsonb().notNull(),
    claimsTotal: integer().notNull(),
    claimsDropped: integer().notNull(),
    generatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.personId] })],
);
