import { PR_SUMMARY_PROMPT_VERSION } from '@shiplog/core';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { people, runAreas, runRepoStats } from '../schema';
import {
  type DASHBOARD_PEOPLE_SORTS,
  defaultSortDir,
  getPersonSlots,
  type PeopleSort,
  type PersonRow,
  type PersonSlot,
  queryPeople,
  type SortDir,
} from './people';
import { denseWeeks, type RangeWeeks, rangeInstants, resolveRange, weekOf } from './range';
import { getRunInfo, type RunInfo } from './run-info';

export type WeeklyMetric = 'prs' | 'commits' | 'lines';

export type DashboardSort = Extract<PeopleSort, (typeof DASHBOARD_PEOPLE_SORTS)[number]>;

export interface DashboardParams {
  runId: string;
  /** A `range` param (`all`, `12m`, `6m`, `90d`, `YYYY-MM..YYYY-MM`). */
  range: string;
  metric: WeeklyMetric;
  /** Absent: merged PRs, or commits for a repository without PRs (UI 4.3). */
  sort?: DashboardSort | undefined;
  /** Absent: the column's natural direction (`defaultSortDir`). */
  dir?: SortDir | undefined;
}

/** Facts row (UI 4.3). Everything but `modulesAtRisk` follows the range. */
export interface DashboardFacts {
  contributors: number;
  prsMerged: number;
  commits: number;
  linesAdded: number;
  linesDeleted: number;
  /** HEAD snapshot, not affected by the range. */
  modulesAtRisk: number;
  modulesCount: number;
}

export interface WeeklySeriesData {
  /** The person id, or null for the "Others" series. */
  personId: number | null;
  name: string;
  /** Colour slot 1-7, or null for "Others". */
  slot: number | null;
  /** One value per entry of `weeks`. */
  values: number[];
}

export interface DashboardModule {
  areaId: number;
  path: string;
  name: string;
  isRoot: boolean;
  /** Source and test lines of the module's own files (nested modules excluded). */
  ownershipLines: number;
  topOwner: { personId: number; identity: string; displayName: string } | null;
  topOwnerShare: number | null;
  topOwnerLastActiveAt: Date | null;
  busFactor: number | null;
  risk: 'none' | 'single_owner' | 'orphaned';
  /** Blamed share of the module's lines, in [0, 1]. */
  coverage: number;
}

export interface DashboardCluster {
  id: number;
  name: string;
  areaPath: string;
  areaName: string;
  prCount: number;
  lastMergedAt: Date;
  contributors: { personId: number; identity: string; displayName: string; prs: number }[];
}

export interface DashboardPr {
  number: number;
  title: string;
  mergedAt: Date;
  kind: string;
  /** One-line summary when summaries exist; null otherwise. */
  summary: string | null;
  authors: { personId: number; identity: string; displayName: string }[];
}

export interface RepoDashboard {
  run: RunInfo;
  /** The snapped weeks of a range; null for `all`. */
  range: (RangeWeeks & { param: string }) | null;
  facts: DashboardFacts;
  /** Week Mondays of the activity chart and sparklines, ascending, gaps filled with zeros. */
  weeks: string[];
  /**
   * Weekly series behind the facts' sparklines (non-bot, from `run_repo_weekly`): one value per
   * entry of `weeks` before the week the run finished, which is incomplete and left out.
   */
  sparklines: { contributors: number[]; prs: number[]; commits: number[]; lines: number[] };
  activity: { metric: WeeklyMetric; series: WeeklySeriesData[] };
  slots: PersonSlot[];
  /** The sort the people table used, after defaults. */
  sort: { key: DashboardSort; dir: SortDir };
  people: { rows: PersonRow[]; total: number };
  bots: { rows: PersonRow[]; total: number };
  modules: DashboardModule[];
  clusters: DashboardCluster[];
  recentPrs: DashboardPr[];
}

/** People shown in the dashboard table (UI 4.3: top 20, then a link to all people). */
export const DASHBOARD_PEOPLE_LIMIT = 20;
const RECENT_PR_LIMIT = 10;
const CLUSTER_LIMIT = 6;
const CLUSTER_CONTRIBUTORS = 3;

export type WeekGroupRow = {
  week: string;
  person_id: number | null;
  commits: number;
  prs: number;
  lines: number;
};

/**
 * One pass over the per-person weekly rollup, grouped by week and by colour-slot person (everyone
 * else is one group, null): non-bot people only. The groups give the stacked activity chart, whose
 * segments are per credited person. The headline figures do not come from here but from
 * `run_repo_weekly` (`readRepoWeekly`). Uses the `(run_id, week)` index.
 */
async function weeklyGroups(
  db: Db,
  runId: string,
  range: RangeWeeks | null,
  slots: readonly PersonSlot[],
): Promise<WeekGroupRow[]> {
  const slotted =
    slots.length > 0
      ? sql`CASE WHEN w.person_id IN (${sql.join(
          slots.map((slot) => sql`${slot.personId}`),
          sql`, `,
        )}) THEN w.person_id::int END`
      : sql`NULL::int`;
  const bounds = range ? sql`AND w.week BETWEEN ${range.fromWeek} AND ${range.toWeek}` : sql``;
  const result = await db.execute<WeekGroupRow>(sql`
    SELECT w.week::text AS week,
           ${slotted} AS person_id,
           sum(w.commits)::float8 AS commits,
           sum(w.prs_merged)::float8 AS prs,
           sum(w.lines_added_effective)::float8 AS lines
    FROM run_person_weekly w
    JOIN run_person_stats s ON s.run_id = w.run_id AND s.person_id = w.person_id
    WHERE w.run_id = ${runId} AND NOT s.is_bot ${bounds}
    GROUP BY w.week, 2
    ORDER BY w.week
  `);
  return [...result];
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

// ISO dates compare correctly as strings.
const laterWeek = (a: string, b: string) => (a >= b ? a : b);
const earlierWeek = (a: string, b: string) => (a <= b ? a : b);

/** The weekly axis of the chart: continuous weeks, so quiet weeks show as empty bars. */
export function weekAxis(
  activeWeeks: readonly string[],
  range: RangeWeeks | null,
  firstCommitAt: Date | null,
  finishedAt: Date,
): string[] {
  const finishWeek = weekOf(finishedAt);
  if (!range) {
    const first = activeWeeks[0];
    const last = activeWeeks.at(-1);
    if (!first || !last) return [];
    return denseWeeks(first, laterWeek(last, finishWeek));
  }
  const firstWeek = firstCommitAt ? weekOf(firstCommitAt) : range.fromWeek;
  return denseWeeks(laterWeek(range.fromWeek, firstWeek), earlierWeek(range.toWeek, finishWeek));
}

const METRIC_FIELD = { prs: 'prs', commits: 'commits', lines: 'lines' } as const;

/** Stacked series for the chosen metric: one per colour-slot person with activity, then Others. */
export function buildSeries(
  groups: readonly WeekGroupRow[],
  weeks: readonly string[],
  slots: readonly PersonSlot[],
  metric: WeeklyMetric,
): WeeklySeriesData[] {
  const index = new Map(weeks.map((week, position) => [week, position]));
  const field = METRIC_FIELD[metric];
  const byPerson = new Map<number | null, number[]>();
  for (const group of groups) {
    const position = index.get(group.week);
    if (position === undefined) continue;
    const values = byPerson.get(group.person_id) ?? new Array<number>(weeks.length).fill(0);
    values[position] = (values[position] ?? 0) + group[field];
    byPerson.set(group.person_id, values);
  }
  const named = slots.flatMap((slot) => {
    const values = byPerson.get(slot.personId);
    return values && sum(values) > 0
      ? [{ personId: slot.personId, name: slot.displayName, slot: slot.slot, values }]
      : [];
  });
  const others = byPerson.get(null);
  return others && sum(others) > 0
    ? [...named, { personId: null, name: 'Others', slot: null, values: others }]
    : named;
}

interface RepoWeekRow {
  week: string;
  commits: number;
  prs: number;
  lines: number;
  linesDeleted: number;
  contributors: number;
}

/**
 * The repository-level weekly series of the run, non-bot only, for the range (or all weeks): the
 * source of every headline figure and sparkline, so they agree for `all` and for any range
 * (DATA_MODEL 8). One indexed range scan of `run_repo_weekly`'s primary key.
 */
async function readRepoWeekly(
  db: Db,
  runId: string,
  range: RangeWeeks | null,
): Promise<RepoWeekRow[]> {
  const bounds = range ? sql`AND week BETWEEN ${range.fromWeek} AND ${range.toWeek}` : sql``;
  const result = await db.execute<{
    week: string;
    commits: number;
    prs: number;
    lines: number;
    lines_deleted: number;
    contributors: number;
  }>(sql`
    SELECT week::text AS week, commits::float8 AS commits, prs_merged::float8 AS prs,
           lines_added_effective::float8 AS lines, lines_deleted_effective::float8 AS lines_deleted,
           contributors::float8 AS contributors
    FROM run_repo_weekly
    WHERE run_id = ${runId} ${bounds}
    ORDER BY week
  `);
  return [...result].map((row) => ({
    week: row.week,
    commits: row.commits,
    prs: row.prs,
    lines: row.lines,
    linesDeleted: row.lines_deleted,
    contributors: row.contributors,
  }));
}

/** Values of one field per axis week, zero where the series has no row. */
function alignToAxis(
  rows: readonly RepoWeekRow[],
  weeks: readonly string[],
  field: 'commits' | 'prs' | 'lines' | 'contributors',
): number[] {
  const byWeek = new Map(rows.map((row) => [row.week, row[field]]));
  return weeks.map((week) => byWeek.get(week) ?? 0);
}

async function readRepoStats(db: Db, runId: string) {
  const [row] = await db.select().from(runRepoStats).where(eq(runRepoStats.runId, runId)).limit(1);
  return row ?? null;
}

async function contributorsInRange(db: Db, runId: string, range: RangeWeeks): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`
    SELECT count(DISTINCT w.person_id)::int AS n
    FROM run_person_weekly w
    JOIN run_person_stats s ON s.run_id = w.run_id AND s.person_id = w.person_id
    WHERE w.run_id = ${runId} AND NOT s.is_bot
      AND w.week BETWEEN ${range.fromWeek} AND ${range.toWeek}
  `);
  return result[0]?.n ?? 0;
}

export async function readModules(db: Db, runId: string): Promise<DashboardModule[]> {
  const rows = await db
    .select({
      areaId: runAreas.id,
      path: runAreas.path,
      name: runAreas.name,
      depth: runAreas.depth,
      moduleOwnershipLines: runAreas.moduleOwnershipLines,
      topOwnerId: runAreas.topOwnerPersonId,
      topOwnerLogin: people.login,
      topOwnerName: people.displayName,
      topOwnerShare: runAreas.topOwnerShare,
      topOwnerLastActiveAt: runAreas.topOwnerLastActiveAt,
      busFactor: runAreas.busFactor,
      risk: runAreas.risk,
      coverage: runAreas.ownershipCoverage,
    })
    .from(runAreas)
    .leftJoin(people, eq(people.id, runAreas.topOwnerPersonId))
    .where(and(eq(runAreas.runId, runId), eq(runAreas.isModule, true)))
    .orderBy(desc(runAreas.moduleOwnershipLines), runAreas.path);
  return rows.map((row) => ({
    areaId: row.areaId,
    path: row.path,
    name: row.path === '' ? '(root)' : row.name,
    isRoot: row.path === '',
    ownershipLines: row.moduleOwnershipLines ?? 0,
    topOwner:
      row.topOwnerId !== null && row.topOwnerName !== null
        ? {
            personId: row.topOwnerId,
            identity: row.topOwnerLogin ?? `~${row.topOwnerId}`,
            displayName: row.topOwnerName,
          }
        : null,
    topOwnerShare: row.topOwnerShare,
    topOwnerLastActiveAt: row.topOwnerLastActiveAt,
    busFactor: row.busFactor,
    risk: row.risk,
    coverage: row.coverage,
  }));
}

async function readClusters(db: Db, runId: string): Promise<DashboardCluster[]> {
  const result = await db.execute<{
    id: number;
    name: string;
    area_path: string;
    area_name: string;
    pr_count: number;
    last_merged_ms: number;
  }>(sql`
    SELECT c.id::int AS id, c.name, a.path AS area_path, a.name AS area_name,
           cardinality(c.pr_numbers)::int AS pr_count,
           (extract(epoch FROM c.last_merged_at) * 1000)::float8 AS last_merged_ms
    FROM run_feature_clusters c
    JOIN run_areas a ON a.run_id = c.run_id AND a.id = c.area_id
    WHERE c.run_id = ${runId} AND c.person_id IS NULL
    ORDER BY pr_count DESC, c.last_merged_at DESC, c.id
    LIMIT ${CLUSTER_LIMIT}
  `);
  const clusters = [...result];
  if (clusters.length === 0) return [];

  const ids = sql.join(
    clusters.map((cluster) => sql`${cluster.id}`),
    sql`, `,
  );
  const credited = await db.execute<{
    cluster_id: number;
    person_id: number;
    login: string | null;
    display_name: string;
    prs: number;
  }>(sql`
    SELECT c.id::int AS cluster_id, p.id::int AS person_id, p.login, p.display_name,
           count(*)::int AS prs
    FROM run_feature_clusters c
    CROSS JOIN LATERAL unnest(c.pr_numbers) AS n(number)
    JOIN run_pr_credits cr ON cr.run_id = c.run_id AND cr.pr_number = n.number
    JOIN run_person_stats s ON s.run_id = c.run_id AND s.person_id = cr.person_id AND NOT s.is_bot
    JOIN people p ON p.id = cr.person_id
    WHERE c.run_id = ${runId} AND c.person_id IS NULL AND c.id IN (${ids})
    GROUP BY c.id, p.id
    ORDER BY c.id, prs DESC, p.id
  `);
  return clusters.map((cluster) => ({
    id: cluster.id,
    name: cluster.name,
    areaPath: cluster.area_path,
    areaName: cluster.area_path === '' ? '(root)' : cluster.area_name,
    prCount: cluster.pr_count,
    lastMergedAt: new Date(cluster.last_merged_ms),
    contributors: [...credited]
      .filter((row) => row.cluster_id === cluster.id)
      .slice(0, CLUSTER_CONTRIBUTORS)
      .map((row) => ({
        personId: row.person_id,
        identity: row.login ?? `~${row.person_id}`,
        displayName: row.display_name,
        prs: row.prs,
      })),
  }));
}

/**
 * The newest merged PRs of the run (within the range), with credited non-bot authors and the
 * latest summary when one exists. Goes through `run_prs`, so a PR ingested by a newer, unfinished
 * run never shows up (ARCHITECTURE 5). A PR credited only to bots is left out, as in the counts.
 */
async function readRecentPrs(
  db: Db,
  run: RunInfo & { repoId: number },
  range: RangeWeeks | null,
): Promise<DashboardPr[]> {
  const bounds = range
    ? (() => {
        const { from, to } = rangeInstants(range);
        return sql`AND pr.merged_at >= ${from.toISOString()}::timestamptz
                   AND pr.merged_at < ${to.toISOString()}::timestamptz`;
      })()
    : sql``;
  // Nothing merged after the run's sync belongs to it, even if a newer run touched the same PR.
  const synced = sql`AND pr.merged_at <= ${(run.githubSyncedAt ?? new Date('9999-01-01T00:00:00Z')).toISOString()}::timestamptz`;
  const result = await db.execute<{
    number: number;
    title: string;
    merged_ms: number;
    kind: string;
  }>(sql`
    SELECT pr.number::int AS number, pr.title,
           (extract(epoch FROM pr.merged_at) * 1000)::float8 AS merged_ms, rp.kind::text AS kind
    FROM pull_requests pr
    JOIN run_prs rp ON rp.run_id = ${run.id} AND rp.pr_number = pr.number
    WHERE pr.repo_id = ${run.repoId} AND pr.state = 'merged' AND pr.merged_at IS NOT NULL ${bounds}
      ${synced}
      AND EXISTS (
        SELECT 1 FROM run_pr_credits cr
        JOIN run_person_stats s ON s.run_id = cr.run_id AND s.person_id = cr.person_id
        WHERE cr.run_id = ${run.id} AND cr.pr_number = pr.number AND NOT s.is_bot)
    ORDER BY pr.merged_at DESC, pr.number DESC
    LIMIT ${RECENT_PR_LIMIT}
  `);
  const prs = [...result];
  if (prs.length === 0) return [];

  const numbers = sql.join(
    prs.map((pr) => sql`${pr.number}`),
    sql`, `,
  );
  const [authors, summaries] = await Promise.all([
    db.execute<{
      pr_number: number;
      person_id: number;
      login: string | null;
      display_name: string;
    }>(
      sql`
        SELECT cr.pr_number::int AS pr_number, p.id::int AS person_id, p.login, p.display_name
        FROM run_pr_credits cr
        JOIN run_person_stats s ON s.run_id = cr.run_id AND s.person_id = cr.person_id AND NOT s.is_bot
        JOIN people p ON p.id = cr.person_id
        WHERE cr.run_id = ${run.id} AND cr.pr_number IN (${numbers})
        ORDER BY cr.pr_number, (cr.role = 'author') DESC, p.id`,
    ),
    db.execute<{ pr_number: number; one_line: string | null }>(sql`
      SELECT DISTINCT ON (pr_number) pr_number::int AS pr_number, output->>'one_line' AS one_line
      FROM pr_summaries
      WHERE repo_id = ${run.repoId} AND status = 'ok' AND prompt_version = ${PR_SUMMARY_PROMPT_VERSION}
        AND pr_number IN (${numbers})
      ORDER BY pr_number, created_at DESC`),
  ]);
  const summaryOf = new Map([...summaries].map((row) => [row.pr_number, row.one_line]));
  return prs.map((pr) => ({
    number: pr.number,
    title: pr.title,
    mergedAt: new Date(pr.merged_ms),
    kind: pr.kind,
    summary: summaryOf.get(pr.number) ?? null,
    authors: [...authors]
      .filter((row) => row.pr_number === pr.number)
      .map((row) => ({
        personId: row.person_id,
        identity: row.login ?? `~${row.person_id}`,
        displayName: row.display_name,
      })),
  }));
}

/**
 * Everything the repository dashboard shows for one run (UI 4.3), in one DTO. Facts, people and the
 * activity chart follow `range` (the all-time figures are the run's `run_repo_stats` and
 * `run_person_stats`; a range sums `run_person_weekly`); modules and risk are HEAD snapshots.
 * Bots are filtered out of every list and count, people without a GitHub account are included.
 * Null when the run is unknown or has not completed.
 */
export async function getRepoDashboard(
  db: Db,
  params: DashboardParams,
): Promise<RepoDashboard | null> {
  const info = await getRunInfo(db, params.runId);
  if (!info || info.repoId === null) return null;
  const run = { ...info, repoId: info.repoId };
  const range = resolveRange(params.range, run.finishedAt);
  const base = { runId: run.id, range: params.range, asOf: run.finishedAt };

  const stats = await readRepoStats(db, run.id);
  if (!stats) return null;
  const sort = params.sort ?? (stats.prsMerged === 0 ? 'commits' : 'prs_merged');
  const dir = params.dir ?? defaultSortDir(sort);

  const slotsPending = getPersonSlots(db, run.id);
  const [
    groups,
    repoWeekly,
    contributors,
    peopleRows,
    botRows,
    modules,
    clusters,
    recentPrs,
    slots,
  ] = await Promise.all([
    slotsPending.then((found) => weeklyGroups(db, run.id, range, found)),
    readRepoWeekly(db, run.id, range),
    range ? contributorsInRange(db, run.id, range) : Promise.resolve(null),
    queryPeople(db, { ...base, sort, dir, limit: DASHBOARD_PEOPLE_LIMIT }),
    queryPeople(db, {
      ...base,
      sort: 'commits',
      dir: 'desc',
      limit: DASHBOARD_PEOPLE_LIMIT,
      bots: true,
    }),
    readModules(db, run.id),
    readClusters(db, run.id),
    readRecentPrs(db, run, range),
    slotsPending,
  ]);

  const weeks = weekAxis(
    repoWeekly.map((row) => row.week),
    range,
    stats.firstCommitAt,
    run.finishedAt,
  );
  // Headline figures: sums of the non-bot repository series, for all time and for any range. The
  // contributors of a range are distinct people, so they are counted, not summed.
  const facts: DashboardFacts = {
    contributors: contributors ?? stats.contributors,
    prsMerged: sum(repoWeekly.map((row) => row.prs)),
    commits: sum(repoWeekly.map((row) => row.commits)),
    linesAdded: sum(repoWeekly.map((row) => row.lines)),
    linesDeleted: sum(repoWeekly.map((row) => row.linesDeleted)),
    modulesAtRisk: stats.modulesAtRisk,
    modulesCount: stats.modulesCount,
  };
  // The week in which the run finished is incomplete, so sparklines stop before it.
  const finishWeek = weekOf(run.finishedAt);
  const sparkWeeks = weeks.filter((week) => week < finishWeek);

  return {
    run,
    range: range ? { param: params.range, ...range } : null,
    facts,
    weeks,
    sparklines: {
      contributors: alignToAxis(repoWeekly, sparkWeeks, 'contributors'),
      prs: alignToAxis(repoWeekly, sparkWeeks, 'prs'),
      commits: alignToAxis(repoWeekly, sparkWeeks, 'commits'),
      lines: alignToAxis(repoWeekly, sparkWeeks, 'lines'),
    },
    activity: { metric: params.metric, series: buildSeries(groups, weeks, slots, params.metric) },
    slots,
    sort: { key: sort, dir },
    people: peopleRows,
    bots: botRows,
    modules,
    clusters,
    recentPrs,
  };
}
