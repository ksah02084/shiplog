import { eq, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { runRepoStats } from '../schema';
import { rangeInstants, resolveRange } from './range';
import { getRunInfo, type RunInfo } from './run-info';

/** Sort keys of the dashboard's people table (UI 4.3). */
export const DASHBOARD_PEOPLE_SORTS = [
  'prs_merged',
  'reviews_substantive',
  'commits',
  'lines',
  'share',
  'active_weeks',
  'last_active',
  'name',
] as const;

/** Sort keys of the full people table (UI 4.4): the dashboard's plus the remaining columns. */
export const PEOPLE_SORTS = [
  ...DASHBOARD_PEOPLE_SORTS,
  'lines_removed',
  'survival_rate',
  'issues_closed',
  'median_hours_to_merge',
  'approvals',
  'authors_reviewed',
  'first_responses',
  'tenure_days',
] as const;

export type PeopleSort = (typeof PEOPLE_SORTS)[number];
export type SortDir = 'asc' | 'desc';

/** The direction a column starts in: names A-Z, every number highest first. */
export function defaultSortDir(sort: PeopleSort): SortDir {
  return sort === 'name' ? 'asc' : 'desc';
}

/**
 * One row of a people table. Additive fields follow the `range`; `survivingShare`, `lastActiveAt`,
 * `tenureDays` and `medianHoursToMerge` are snapshots or all-time context (METRICS 9).
 */
export interface PersonRow {
  personId: number;
  /** URL identity: the GitHub login, or `~<personId>` for an unlinked person. */
  identity: string;
  displayName: string;
  avatarUrl: string | null;
  isUnlinked: boolean;
  commits: number;
  linesAdded: number;
  linesDeleted: number;
  survivingLines: number;
  survivalRate: number | null;
  survivingShare: number;
  prsMerged: number;
  issuesClosed: number;
  medianHoursToMerge: number | null;
  reviewsSubstantive: number;
  reviewsApprovalOnly: number;
  authorsReviewed: number;
  firstResponses: number;
  activeWeeks: number;
  tenureDays: number;
  lastActiveAt: Date;
}

export interface PeopleQuery {
  runId: string;
  /** A `range` param (`all`, `12m`, ...). */
  range: string;
  /** Anchor of relative ranges: the run's `finished_at`. */
  asOf: Date;
  sort: PeopleSort;
  dir: SortDir;
  limit: number;
  offset?: number;
  /** Bots instead of people: they are listed apart and never mixed into the people tables. */
  bots?: boolean;
}

// ORDER BY expressions per sort key. Only these fixed fragments reach the query text, so a
// `sort` value that is not an allowlisted key can never become SQL.
const SORT_SQL: Record<PeopleSort, string> = {
  prs_merged: '{m}.prs_merged',
  reviews_substantive: '{m}.reviews_substantive',
  commits: '{m}.commits',
  lines: '{m}.lines_added_effective',
  lines_removed: '{m}.lines_deleted_effective',
  share: 's.surviving_share',
  active_weeks: '{m}.active_weeks',
  last_active: 's.last_contribution_at',
  name: 'lower(p.display_name)',
  survival_rate: 'survival_rate',
  issues_closed: '{m}.issues_closed',
  median_hours_to_merge: 's.pr_median_hours_to_merge',
  approvals: '{m}.reviews_approval_only',
  authors_reviewed: 'authors_reviewed',
  first_responses: '{m}.first_responses',
  tenure_days: 's.tenure_days',
};

type PersonSqlRow = {
  person_id: number;
  login: string | null;
  display_name: string;
  avatar_url: string | null;
  kind: string;
  commits: number;
  lines_added: number;
  lines_deleted: number;
  surviving_lines: number;
  survival_rate: number | null;
  surviving_share: number;
  prs_merged: number;
  issues_closed: number;
  median_hours: number | null;
  reviews_substantive: number;
  reviews_approval_only: number;
  authors_reviewed: number;
  first_responses: number;
  active_weeks: number;
  tenure_days: number;
  last_active_ms: number;
  total: number;
};

/** Survival is shown only with at least this many lines written, as in METRICS 3.4. */
const SURVIVAL_MIN_LINES = 50;

/**
 * People of a run, bots excluded (or only bots), sorted by one allowlisted column. With
 * `range = all` every figure is the run's `run_person_stats` row; with a range, additive figures
 * are sums of `run_person_weekly` over the snapped weeks and a person with no activity in the
 * range is left out (DATA_MODEL 8). Reaches `(run_id, person_id)` and `(run_id, week)` indexes.
 * `total` counts all matching people, for "showing N of M".
 */
export async function queryPeople(
  db: Db,
  query: PeopleQuery,
): Promise<{ rows: PersonRow[]; total: number }> {
  const range = resolveRange(query.range, query.asOf);
  const { runId } = query;

  // `m` holds the additive figures: the weekly sums in a range, otherwise the stats row itself.
  // Both carry the same column names, so the select list is shared.
  const weekly = range
    ? sql`JOIN (
        SELECT person_id,
               sum(commits) AS commits,
               sum(lines_added_effective) AS lines_added_effective,
               sum(lines_deleted_effective) AS lines_deleted_effective,
               sum(surviving_lines) AS surviving_lines,
               sum(lines_added_ownership) AS lines_added_ownership,
               sum(prs_merged) AS prs_merged,
               sum(issues_closed) AS issues_closed,
               sum(reviews_substantive) AS reviews_substantive,
               sum(reviews_approval_only) AS reviews_approval_only,
               sum(first_responses) AS first_responses,
               count(*) AS active_weeks
        FROM run_person_weekly
        WHERE run_id = ${runId} AND week BETWEEN ${range.fromWeek} AND ${range.toWeek}
        GROUP BY person_id
      ) m ON m.person_id = s.person_id`
    : sql``;
  const reach = range
    ? sql`LEFT JOIN (
        SELECT r.reviewer_person_id AS person_id, count(DISTINCT pr.author_person_id) AS authors
        FROM runs ru
        JOIN pr_reviews r ON r.repo_id = ru.repo_id
        JOIN run_prs rp ON rp.run_id = ru.id AND rp.pr_number = r.pr_number
        JOIN pull_requests pr ON pr.repo_id = ru.repo_id AND pr.number = r.pr_number
        JOIN run_person_stats author ON author.run_id = ru.id
                                    AND author.person_id = pr.author_person_id
                                    AND NOT author.is_bot
        WHERE ru.id = ${runId}
          AND r.is_substantive
          AND r.submitted_at >= ${rangeInstants(range).from.toISOString()}::timestamptz
          AND r.submitted_at < ${rangeInstants(range).to.toISOString()}::timestamptz
          AND r.submitted_at <= coalesce(ru.github_synced_at, 'infinity'::timestamptz)
          AND pr.author_person_id <> r.reviewer_person_id
        GROUP BY r.reviewer_person_id
      ) reach ON reach.person_id = s.person_id`
    : sql``;
  const alias = range ? 'm' : 's';
  const m = sql.raw(alias);
  const survival = range
    ? sql`CASE WHEN m.lines_added_ownership >= ${SURVIVAL_MIN_LINES}
               THEN least(1, m.surviving_lines / m.lines_added_ownership) END`
    : sql`s.survival_rate`;
  const authors = range ? sql`coalesce(reach.authors, 0)` : sql`s.authors_reviewed`;
  const direction = sql.raw(query.dir === 'asc' ? 'ASC' : 'DESC');

  const result = await db.execute<PersonSqlRow>(sql`
    SELECT p.id::int AS person_id, p.login, p.display_name, p.avatar_url, p.kind::text AS kind,
           ${m}.commits::float8 AS commits,
           ${m}.lines_added_effective::float8 AS lines_added,
           ${m}.lines_deleted_effective::float8 AS lines_deleted,
           ${m}.surviving_lines::float8 AS surviving_lines,
           (${survival})::float8 AS survival_rate,
           s.surviving_share::float8 AS surviving_share,
           ${m}.prs_merged::float8 AS prs_merged,
           ${m}.issues_closed::float8 AS issues_closed,
           s.pr_median_hours_to_merge::float8 AS median_hours,
           ${m}.reviews_substantive::float8 AS reviews_substantive,
           ${m}.reviews_approval_only::float8 AS reviews_approval_only,
           (${authors})::float8 AS authors_reviewed,
           ${m}.first_responses::float8 AS first_responses,
           ${m}.active_weeks::float8 AS active_weeks,
           s.tenure_days::float8 AS tenure_days,
           (extract(epoch FROM s.last_contribution_at) * 1000)::float8 AS last_active_ms,
           (count(*) OVER ())::int AS total
    FROM run_person_stats s
    JOIN people p ON p.id = s.person_id
    ${weekly}
    ${reach}
    WHERE s.run_id = ${runId} AND s.is_bot = ${query.bots === true}
    ORDER BY ${sql.raw(SORT_SQL[query.sort].replaceAll('{m}', alias))} ${direction} NULLS LAST, s.commits DESC, p.id
    LIMIT ${query.limit} OFFSET ${query.offset ?? 0}
  `);

  const rows = [...result].map(
    (row): PersonRow => ({
      personId: row.person_id,
      identity: row.login ?? `~${row.person_id}`,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      isUnlinked: row.kind === 'unlinked',
      commits: row.commits,
      linesAdded: row.lines_added,
      linesDeleted: row.lines_deleted,
      survivingLines: row.surviving_lines,
      survivalRate: row.survival_rate,
      survivingShare: row.surviving_share,
      prsMerged: row.prs_merged,
      issuesClosed: row.issues_closed,
      medianHoursToMerge: row.median_hours,
      reviewsSubstantive: row.reviews_substantive,
      reviewsApprovalOnly: row.reviews_approval_only,
      authorsReviewed: row.authors_reviewed,
      firstResponses: row.first_responses,
      activeWeeks: row.active_weeks,
      tenureDays: row.tenure_days,
      lastActiveAt: new Date(row.last_active_ms),
    }),
  );
  return { rows, total: result[0]?.total ?? 0 };
}

/** A person who owns one of the seven colour slots of a run (UI 2.2). */
export interface PersonSlot {
  personId: number;
  /** 1-7; the same person has the same slot on every chart, whatever the `range`. */
  slot: number;
  identity: string;
  displayName: string;
}

/** Number of named colour slots; everyone else is "Others". */
export const PERSON_SLOT_COUNT = 7;

/**
 * The run's colour slots: the top seven non-bot people by all-time merged PRs, ties by commits,
 * then person id. Computed from the all-time stats so changing `range` never repaints people.
 */
export async function getPersonSlots(db: Db, runId: string): Promise<PersonSlot[]> {
  const result = await db.execute<{
    person_id: number;
    login: string | null;
    display_name: string;
  }>(sql`
    SELECT p.id::int AS person_id, p.login, p.display_name
    FROM run_person_stats s
    JOIN people p ON p.id = s.person_id
    WHERE s.run_id = ${runId} AND NOT s.is_bot
    ORDER BY s.prs_merged DESC, s.commits DESC, p.id
    LIMIT ${PERSON_SLOT_COUNT}
  `);
  return [...result].map((row, index) => ({
    personId: row.person_id,
    slot: index + 1,
    identity: row.login ?? `~${row.person_id}`,
    displayName: row.display_name,
  }));
}

/** Upper bound for the full table; a repository with more people is cut off, never paged. */
export const PEOPLE_LIST_MAX = 5000;

export interface PeopleListing {
  /** The run the listing is of: as-of line, run details, warnings and the ownership method. */
  run: RunInfo;
  people: PersonRow[];
  /** People matching the range; more than `people.length` when the listing was cut off. */
  total: number;
  /** True when `total` exceeds the 5,000 rows a listing returns. */
  truncated: boolean;
  bots: PersonRow[];
  slots: PersonSlot[];
  /** The sort in use after defaults: merged PRs, or commits for a repository without PRs. */
  sort: { key: PeopleSort; dir: SortDir };
  range: { param: string; fromWeek: string; toWeek: string } | null;
}

/**
 * Every person of the run's repository for the full people table (UI 4.4), bots listed apart. Null
 * when the run is unknown or has not completed.
 */
export async function listRepoPeople(
  db: Db,
  params: {
    runId: string;
    range: string;
    /** Absent: merged PRs, or commits when the repository has no PRs. */
    sort?: PeopleSort | undefined;
    /** Absent: the column's natural direction. */
    dir?: SortDir | undefined;
  },
): Promise<PeopleListing | null> {
  const run = await getRunInfo(db, params.runId);
  if (!run) return null;
  const [{ merged = 0 } = {}] = await db
    .select({ merged: runRepoStats.prsMerged })
    .from(runRepoStats)
    .where(eq(runRepoStats.runId, params.runId))
    .limit(1);
  const sort = params.sort ?? (merged === 0 ? 'commits' : 'prs_merged');
  const dir = params.dir ?? defaultSortDir(sort);
  const base = { runId: params.runId, range: params.range, asOf: run.finishedAt };
  const [people, bots, slots] = await Promise.all([
    queryPeople(db, { ...base, sort, dir, limit: PEOPLE_LIST_MAX }),
    queryPeople(db, { ...base, sort: 'commits', dir: 'desc', limit: PEOPLE_LIST_MAX, bots: true }),
    getPersonSlots(db, params.runId),
  ]);
  const range = resolveRange(params.range, run.finishedAt);
  return {
    run,
    people: people.rows,
    total: people.total,
    truncated: people.total > people.rows.length,
    bots: bots.rows,
    slots,
    sort: { key: sort, dir },
    range: range ? { param: params.range, ...range } : null,
  };
}
