import { PERSON_NARRATIVE_PROMPT_VERSION, SINGLE_OWNER_MIN_LINES } from '@shiplog/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../client';
import { readReviewPartners } from './person-partners';
import { reviewedPrs } from './person-reviews-sql';
import { epochMs, type PersonScope, sumOf, syncedBefore, withinRange } from './person-scope';
import type {
  AreaEvidence,
  IssueEvidence,
  PersonCluster,
  PersonFacts,
  PersonNarrative,
  PersonOverview,
  PrEvidence,
  SoleKnowledgeEvidence,
} from './person-types';
import { denseWeeks, weekOf } from './range';

const EVIDENCE_LIMIT = 5;
const ISSUE_EVIDENCE_LIMIT = 3;
const CLUSTER_LIMIT = 12;
/** Survival and churn are shown only with at least this many lines written (METRICS 3.4). */
const MIN_LINES = 50;

const KINDS = ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'chore', 'other'] as const;

type WeeklyRow = {
  week: string;
  commits: number;
  lines_added: number;
  lines_deleted: number;
  surviving: number;
  owned: number;
  opened: number;
  merged: number;
  feat: number;
  fix: number;
  refactor: number;
  perf: number;
  test: number;
  docs: number;
  chore: number;
  other: number;
  reviews: number;
  approvals: number;
  first_responses: number;
  issues: number;
  issues_weighted: number;
};

/** The person's weekly rows (one index range scan of `(run_id, person_id, week)`). */
async function readWeekly(db: Db, scope: PersonScope): Promise<WeeklyRow[]> {
  const bounds = scope.weeks
    ? sql`AND week BETWEEN ${scope.weeks.fromWeek} AND ${scope.weeks.toWeek}`
    : sql``;
  const result = await db.execute<WeeklyRow>(sql`
    SELECT week::text AS week, commits::float8 AS commits,
           lines_added_effective::float8 AS lines_added,
           lines_deleted_effective::float8 AS lines_deleted,
           surviving_lines::float8 AS surviving, lines_added_ownership::float8 AS owned,
           prs_opened::float8 AS opened, prs_merged::float8 AS merged,
           prs_merged_feat::float8 AS feat, prs_merged_fix::float8 AS fix,
           prs_merged_refactor::float8 AS refactor, prs_merged_perf::float8 AS perf,
           prs_merged_test::float8 AS test, prs_merged_docs::float8 AS docs,
           prs_merged_chore::float8 AS chore, prs_merged_other::float8 AS other,
           reviews_substantive::float8 AS reviews, reviews_approval_only::float8 AS approvals,
           first_responses::float8 AS first_responses, issues_closed::float8 AS issues,
           issues_closed_weighted::float8 AS issues_weighted
    FROM run_person_weekly
    WHERE run_id = ${scope.run.id} AND person_id = ${scope.personId} ${bounds}
    ORDER BY week
  `);
  return [...result];
}

/**
 * Authors whom the person reviewed substantively in the range: distinct non-bot authors, the same
 * definition (and cutoff) as the people table, so the two pages agree.
 */
async function authorsReviewedInRange(db: Db, scope: PersonScope): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`
    SELECT count(DISTINCT pr.author_person_id)::int AS n
    FROM pr_reviews r
    JOIN run_prs rp ON rp.run_id = ${scope.run.id} AND rp.pr_number = r.pr_number
    JOIN pull_requests pr ON pr.repo_id = r.repo_id AND pr.number = r.pr_number
    JOIN run_person_stats author ON author.run_id = ${scope.run.id}
                                AND author.person_id = pr.author_person_id AND NOT author.is_bot
    WHERE r.repo_id = ${scope.run.repoId} AND r.reviewer_person_id = ${scope.personId}
      AND r.is_substantive AND pr.author_person_id <> r.reviewer_person_id
      ${syncedBefore(scope.run, 'r.submitted_at')} ${withinRange(scope.weeks, 'r.submitted_at')}
  `);
  return result[0]?.n ?? 0;
}

function factsFrom(
  scope: PersonScope,
  rows: readonly WeeklyRow[],
  authorsReviewed: number | null,
): PersonFacts {
  const { stats } = scope;
  const sum = (field: keyof WeeklyRow) => sumOf(rows.map((row) => Number(row[field])));
  const ranged = scope.weeks !== null;
  const kindCounts: Record<string, number> = ranged
    ? Object.fromEntries(KINDS.map((kind) => [kind, sum(kind)]))
    : stats.prsByKind;
  const owned = ranged ? sum('owned') : stats.linesAddedOwnership;
  const surviving = ranged ? sum('surviving') : stats.survivingLines;
  return {
    commits: ranged ? sum('commits') : stats.commits,
    linesAdded: ranged ? sum('lines_added') : stats.linesAddedEffective,
    linesDeleted: ranged ? sum('lines_deleted') : stats.linesDeletedEffective,
    filesTouched: stats.filesTouched,
    survivingShare: stats.survivingShare,
    modulesTopOwner: stats.modulesTopOwner,
    modulesSoleKnowledge: stats.modulesSoleKnowledge,
    prsMerged: ranged ? sum('merged') : stats.prsMerged,
    prsOpened: ranged ? sum('opened') : stats.prsOpened,
    prsByKind: KINDS.map((kind) => ({ kind, count: kindCounts[kind] ?? 0 }))
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind)),
    issuesClosed: ranged ? sum('issues') : stats.issuesClosed,
    issuesClosedWeighted: ranged ? sum('issues_weighted') : stats.issuesClosedWeighted,
    medianHoursToMerge: stats.prMedianHoursToMerge ?? null,
    reviewsSubstantive: ranged ? sum('reviews') : stats.reviewsSubstantive,
    reviewsApprovalOnly: ranged ? sum('approvals') : stats.reviewsApprovalOnly,
    authorsReviewed: ranged ? (authorsReviewed ?? 0) : stats.authorsReviewed,
    firstResponses: ranged ? sum('first_responses') : stats.firstResponses,
    survivalRate: ranged
      ? owned >= MIN_LINES
        ? Math.min(1, surviving / owned)
        : null
      : (stats.survivalRate ?? null),
    survivingLines: surviving,
    churnRate: stats.churnRate ?? null,
    churnLinesSelf: stats.churnLinesSelf,
    churnLinesOthers: stats.churnLinesOthers,
    commitsReverted: stats.commitsReverted,
    activeWeeks: ranged ? rows.length : stats.activeWeeks,
    activeWeekRatio: stats.activeWeekRatio,
    tenureDays: stats.tenureDays,
    firstContributionAt: stats.firstContributionAt,
    lastContributionAt: stats.lastContributionAt,
  };
}

/**
 * Where the person's code lives today: the modules (not the root, which holds everything) with the
 * most of their surviving lines. Falls back to the root for a repository whose only module is the
 * root, so a person always has evidence when they own any code.
 */
export async function readFootprintAreas(
  db: Db,
  scope: PersonScope,
  limit: number = EVIDENCE_LIMIT,
): Promise<AreaEvidence[]> {
  const query = (modulesOnly: boolean) =>
    db.execute<{
      path: string;
      name: string;
      surviving: number;
      share: number;
    }>(sql`
    SELECT a.path, a.name, s.surviving_lines::float8 AS surviving, s.surviving_share::float8 AS share
    FROM run_area_person_stats s
    JOIN run_areas a ON a.run_id = s.run_id AND a.id = s.area_id
    WHERE s.run_id = ${scope.run.id} AND s.person_id = ${scope.personId} AND s.surviving_lines > 0
      AND ${modulesOnly ? sql`a.is_module AND a.path <> ''` : sql`a.path = ''`}
    ORDER BY s.surviving_lines DESC, a.path
    LIMIT ${limit}
  `);
  let rows = [...(await query(true))];
  if (rows.length === 0) rows = [...(await query(false))];
  return rows.map((row) => ({
    path: row.path,
    name: row.path === '' ? '(root)' : row.name,
    survivingLines: row.surviving,
    share: row.share,
  }));
}

/**
 * Modules where knowledge rests on this person alone: bus factor 1, big enough to count (the
 * `single_owner` size rule) and the person is the top owner. Listed by path, never ranked.
 */
async function readSoleKnowledge(
  db: Db,
  scope: PersonScope,
): Promise<{ rows: SoleKnowledgeEvidence[]; total: number }> {
  const result = await db.execute<{
    path: string;
    name: string;
    lines: number;
    share: number | null;
    last_ms: number | null;
    risk: 'none' | 'single_owner' | 'orphaned';
    total: number;
  }>(sql`
    SELECT path, name, module_ownership_lines::float8 AS lines, top_owner_share::float8 AS share,
           ${epochMs(sql`top_owner_last_active_at`)} AS last_ms, risk::text AS risk,
           (count(*) OVER ())::int AS total
    FROM run_areas
    WHERE run_id = ${scope.run.id} AND is_module AND bus_factor = 1
      AND module_ownership_lines >= ${SINGLE_OWNER_MIN_LINES}
      AND top_owner_person_id = ${scope.personId}
    ORDER BY path
    LIMIT ${EVIDENCE_LIMIT}
  `);
  const rows = [...result];
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map((row) => ({
      path: row.path,
      name: row.path === '' ? '(root)' : row.name,
      ownershipLines: row.lines,
      share: row.share,
      lastActiveAt: row.last_ms === null ? null : new Date(row.last_ms),
      risk: row.risk,
    })),
  };
}

type PrEvidenceRow = {
  number: number;
  title: string;
  kind: string;
  merged_ms: number;
  lines: number;
};

/**
 * The person's credited merged PRs of the run, largest effective change first (in the range), or
 * only the reverted ones (all time, like `commits_reverted`, which they illustrate). Goes through `run_prs`, so a PR ingested by a newer run never shows up.
 */
async function readCreditedPrs(
  db: Db,
  scope: PersonScope,
  kind: 'largest' | 'reverted',
): Promise<PrEvidence[]> {
  const result = await db.execute<PrEvidenceRow>(sql`
    SELECT pr.number::int AS number, pr.title, rp.kind::text AS kind,
           ${epochMs('pr.merged_at')} AS merged_ms, rp.lines_effective::float8 AS lines
    FROM run_pr_credits c
    JOIN run_prs rp ON rp.run_id = c.run_id AND rp.pr_number = c.pr_number
    JOIN pull_requests pr ON pr.repo_id = ${scope.run.repoId} AND pr.number = c.pr_number
    WHERE c.run_id = ${scope.run.id} AND c.person_id = ${scope.personId}
      AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
      ${kind === 'reverted' ? sql`AND rp.is_reverted` : sql``}
      ${syncedBefore(scope.run, 'pr.merged_at')} ${kind === 'reverted' ? sql`` : withinRange(scope.weeks, 'pr.merged_at')}
    ORDER BY ${kind === 'reverted' ? sql`pr.merged_at DESC` : sql`rp.lines_effective DESC, pr.merged_at DESC`}, pr.number DESC
    LIMIT ${EVIDENCE_LIMIT}
  `);
  return [...result].map((row) => ({
    number: row.number,
    title: row.title,
    kind: row.kind,
    mergedAt: new Date(row.merged_ms),
    linesEffective: row.lines,
  }));
}

/**
 * Issues the person's merged PRs closed (METRICS 4.4): linked from a credited PR, closed as
 * completed on or after a day before the merge, weighted by engagement. Highest weight first.
 */
async function readClosedIssues(db: Db, scope: PersonScope): Promise<IssueEvidence[]> {
  const result = await db.execute<{ number: number; title: string; weight: number }>(sql`
    SELECT i.number::int AS number, i.title,
           least(5, 1 + ln(1 + i.comment_count + i.reaction_count + greatest(0, i.participant_count - 1)) / ln(2))::float8 AS weight
    FROM (
      SELECT l.issue_number, min(pr.merged_at) AS merged_at
      FROM run_pr_credits c
      JOIN run_prs rp ON rp.run_id = c.run_id AND rp.pr_number = c.pr_number
      JOIN pull_requests pr ON pr.repo_id = ${scope.run.repoId} AND pr.number = c.pr_number
      JOIN pr_issue_links l ON l.repo_id = pr.repo_id AND l.pr_number = pr.number
      WHERE c.run_id = ${scope.run.id} AND c.person_id = ${scope.personId}
        AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
        ${syncedBefore(scope.run, 'pr.merged_at')}
      GROUP BY l.issue_number
    ) first
    JOIN issues i ON i.repo_id = ${scope.run.repoId} AND i.number = first.issue_number
    WHERE i.state = 'closed' AND coalesce(i.state_reason, '') <> 'not_planned'
      AND i.closed_at >= first.merged_at - interval '1 day'
      ${syncedBefore(scope.run, 'i.closed_at')} ${withinRange(scope.weeks, 'first.merged_at')}
    ORDER BY weight DESC, i.number DESC
    LIMIT ${ISSUE_EVIDENCE_LIMIT}
  `);
  return [...result].map((row) => ({ number: row.number, title: row.title, weight: row.weight }));
}

async function readClusters(db: Db, scope: PersonScope): Promise<PersonCluster[]> {
  const result = await db.execute<{
    id: number;
    name: string;
    name_source: string;
    path: string;
    area_name: string;
    pr_numbers: number[];
    kind_counts: Record<string, number>;
    first_ms: number;
    last_ms: number;
  }>(sql`
    SELECT c.id::int AS id, c.name, c.name_source, a.path, a.name AS area_name, c.pr_numbers,
           c.kind_counts, ${epochMs('c.first_merged_at')} AS first_ms,
           ${epochMs('c.last_merged_at')} AS last_ms
    FROM run_feature_clusters c
    JOIN run_areas a ON a.run_id = c.run_id AND a.id = c.area_id
    WHERE c.run_id = ${scope.run.id} AND c.person_id = ${scope.personId}
    ORDER BY cardinality(c.pr_numbers) DESC, c.last_merged_at DESC, c.id
    LIMIT ${CLUSTER_LIMIT}
  `);
  return [...result].map((row) => ({
    id: row.id,
    name: row.name,
    nameSource: row.name_source,
    areaPath: row.path,
    areaName: row.path === '' ? '(root)' : row.area_name,
    prNumbers: [...row.pr_numbers],
    kindCounts: row.kind_counts,
    firstMergedAt: new Date(row.first_ms),
    lastMergedAt: new Date(row.last_ms),
  }));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const prNumbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((n): n is number => Number.isInteger(n) && n > 0) : [];

/**
 * Reads the stored narrative defensively: the generator (Task 14) validates it, but a row from
 * another version must never break the page, so anything malformed is skipped. Null when the
 * person has no narrative row or nothing in it is usable.
 */
export function parseNarrative(
  value: unknown,
  meta: Pick<
    PersonNarrative,
    | 'promptVersion'
    | 'provider'
    | 'model'
    | 'servedModel'
    | 'claimsTotal'
    | 'claimsDropped'
    | 'generatedAt'
  >,
): PersonNarrative | null {
  if (!isRecord(value)) return null;
  const headlineValue = value.headline;
  const headline =
    typeof headlineValue === 'string' && headlineValue.trim() !== ''
      ? { text: headlineValue, prs: [] }
      : isRecord(headlineValue) &&
          typeof headlineValue.text === 'string' &&
          headlineValue.text.trim() !== ''
        ? { text: headlineValue.text, prs: prNumbers(headlineValue.prs) }
        : null;
  const themes = (Array.isArray(value.themes) ? value.themes : []).flatMap((theme: unknown) =>
    isRecord(theme) && typeof theme.title === 'string' && typeof theme.description === 'string'
      ? [{ title: theme.title, description: theme.description, prs: prNumbers(theme.prs) }]
      : [],
  );
  const notable = (Array.isArray(value.notable) ? value.notable : []).flatMap((item: unknown) =>
    isRecord(item) && typeof item.claim === 'string'
      ? [{ claim: item.claim, prs: prNumbers(item.prs) }]
      : [],
  );
  if (!headline && themes.length === 0 && notable.length === 0) return null;
  return { headline, themes, notable, ...meta };
}

const claimCitations = (narrative: PersonNarrative): number[] => [
  ...(narrative.headline?.prs ?? []),
  ...narrative.themes.flatMap((theme) => theme.prs),
  ...narrative.notable.flatMap((item) => item.prs),
];

/**
 * Keeps only the claims all of whose citations are credited: `credited` is the set of merged PRs
 * credited to the person in the run, the set the generator's validator checked against (METRICS
 * 8.6). A claim with any citation outside it, or none, is dropped whole rather than narrowed:
 * trimming the citations would leave a claim whose support is no longer what the model wrote. The
 * page shows the result, so a link never leads to a pull request that is not the person's. Null
 * when nothing is left.
 */
export function keepCitedClaims(
  narrative: PersonNarrative,
  credited: ReadonlySet<number>,
): PersonNarrative | null {
  const supported = (prs: readonly number[]) =>
    prs.length > 0 && prs.every((number) => credited.has(number));
  const headline =
    narrative.headline && supported(narrative.headline.prs) ? narrative.headline : null;
  const themes = narrative.themes.filter((theme) => supported(theme.prs));
  const notable = narrative.notable.filter((item) => supported(item.prs));
  if (!headline && themes.length === 0 && notable.length === 0) return null;
  return { ...narrative, headline, themes, notable };
}

/**
 * The person's narrative in the run, or null: only a row written under the current prompt version
 * is shown, and only its claims whose citations are credited merged PRs of the person
 * (`keepCitedClaims`).
 */
export async function readNarrative(db: Db, scope: PersonScope): Promise<PersonNarrative | null> {
  const result = await db.execute<{
    narrative: unknown;
    prompt_version: string;
    provider: string;
    model: string;
    served_model: string | null;
    claims_total: number;
    claims_dropped: number;
    generated_ms: number;
  }>(sql`
    SELECT narrative, prompt_version, provider, model, served_model, claims_total::int AS claims_total,
           claims_dropped::int AS claims_dropped, ${epochMs('generated_at')} AS generated_ms
    FROM run_person_narratives
    WHERE run_id = ${scope.run.id} AND person_id = ${scope.personId}
      AND prompt_version = ${PERSON_NARRATIVE_PROMPT_VERSION}
  `);
  const row = result[0];
  if (!row) return null;
  const parsed = parseNarrative(row.narrative, {
    promptVersion: row.prompt_version,
    provider: row.provider,
    model: row.model,
    servedModel: row.served_model,
    claimsTotal: row.claims_total,
    claimsDropped: row.claims_dropped,
    generatedAt: new Date(row.generated_ms),
  });
  if (!parsed) return null;
  const numbers = [...new Set(claimCitations(parsed))];
  if (numbers.length === 0) return null;
  const credited = await db.execute<{ pr_number: number }>(sql`
    SELECT pr_number::int AS pr_number FROM run_pr_credits
    WHERE run_id = ${scope.run.id} AND person_id = ${scope.personId}
      AND pr_number IN (${sql.join(
        numbers.map((number) => sql`${number}`),
        sql`, `,
      )})
  `);
  return keepCitedClaims(parsed, new Set([...credited].map((entry) => entry.pr_number)));
}

/** The weeks of the activity chart: from the person's first week to the run's finish week. */
function weekAxis(scope: PersonScope, rows: readonly WeeklyRow[]): string[] {
  const finishWeek = weekOf(scope.run.finishedAt);
  const firstRow = rows[0]?.week;
  const firstWeek = weekOf(scope.stats.firstContributionAt);
  // ISO dates compare correctly as strings.
  const laterWeek = (a: string, b: string) => (a >= b ? a : b);
  const earlierWeek = (a: string, b: string) => (a <= b ? a : b);
  const start = firstRow === undefined ? firstWeek : earlierWeek(firstRow, firstWeek);
  const lastRow = rows.at(-1)?.week ?? start;
  if (!scope.weeks) return denseWeeks(start, laterWeek(lastRow, finishWeek));
  return denseWeeks(
    laterWeek(scope.weeks.fromWeek, start),
    earlierWeek(scope.weeks.toWeek, finishWeek),
  );
}

/**
 * The overview tab: the six dimensions' facts and evidence, the weekly series, feature clusters
 * and the narrative. Independent reads run together; each is an indexed lookup on the run and the
 * person (`run_person_weekly`, `run_area_person_stats`, `run_pr_credits`, `pr_reviews` by reviewer).
 */
export async function readPersonOverview(db: Db, scope: PersonScope): Promise<PersonOverview> {
  const [
    rows,
    authors,
    footprintAreas,
    soleKnowledge,
    largestPrs,
    revertedPrs,
    closedIssues,
    reviewed,
    collaborators,
    clusters,
    narrative,
  ] = await Promise.all([
    readWeekly(db, scope),
    scope.weeks ? authorsReviewedInRange(db, scope) : Promise.resolve(null),
    readFootprintAreas(db, scope),
    readSoleKnowledge(db, scope),
    readCreditedPrs(db, scope, 'largest'),
    readCreditedPrs(db, scope, 'reverted'),
    readClosedIssues(db, scope),
    reviewedPrs(db, scope, { sort: 'date', dir: 'desc', limit: EVIDENCE_LIMIT }),
    readReviewPartners(db, scope),
    readClusters(db, scope),
    readNarrative(db, scope),
  ]);

  const weeks = weekAxis(scope, rows);
  const byWeek = new Map(rows.map((row) => [row.week, row]));
  const series = (field: keyof WeeklyRow) =>
    weeks.map((week) => Number(byWeek.get(week)?.[field] ?? 0));
  const finishWeek = weekOf(scope.run.finishedAt);
  return {
    facts: factsFrom(scope, rows, authors),
    weeks,
    weekly: {
      prs: series('merged'),
      commits: series('commits'),
      reviews: series('reviews'),
      lines: series('lines_added'),
      opened: series('opened'),
    },
    activeWeek: weeks.map((week) => byWeek.has(week)),
    sparkWeekCount: weeks.filter((week) => week < finishWeek).length,
    evidence: {
      footprintAreas,
      soleKnowledge: soleKnowledge.rows,
      soleKnowledgeTotal: soleKnowledge.total,
      largestPrs,
      closedIssues,
      reviewedPrs: reviewed.rows,
      revertedPrs,
    },
    collaborators,
    clusters,
    narrative,
  };
}
