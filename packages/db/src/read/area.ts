import { PR_SUMMARY_PROMPT_VERSION } from '@shiplog/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../client';
import {
  buildSeries,
  type DashboardModule,
  readModules,
  type WeekGroupRow,
  type WeeklyMetric,
  type WeeklySeriesData,
  weekAxis,
} from './dashboard';
import { getPersonSlots, type PersonSlot, type SortDir } from './people';
import { epochMs, syncedBefore, withinRange } from './person-scope';
import { type RangeWeeks, resolveRange } from './range';
import { getRunInfo, type RunInfo } from './run-info';

// The area page (UI 4.6): one directory of the live run, its ownership, sub-areas, weekly
// activity and the PRs that touched it. Every read is scoped to the run; PRs come through
// `pr_files` joined to `run_prs` (ARCHITECTURE 5) with the `github_synced_at` cutoff.

export const AREA_SORTS = ['lines', 'name', 'files', 'bus_factor'] as const;
export type AreaSort = (typeof AREA_SORTS)[number];

/** PRs per page of the area's PR list (UI 4.6). */
export const AREA_PRS_PAGE_SIZE = 25;
/** Owners listed one by one; the rest of the people are summed into one row so the table still adds up. */
export const AREA_OWNERS_LIMIT = 25;
/** Sub-areas listed at most; `childrenTotal` says how many there are. */
export const AREA_CHILDREN_LIMIT = 200;

/** The direction a column starts in: names A-Z, bus factor lowest first, sizes largest first. */
export function defaultAreaSortDir(sort: AreaSort): SortDir {
  return sort === 'name' || sort === 'bus_factor' ? 'asc' : 'desc';
}

export interface AreaParams {
  runId: string;
  /** Directory path inside the repository, no leading or trailing slash; `''` is the root. */
  path: string;
  /** A `range` param (`all`, `12m`, ...): follows the weekly chart and the PR list only. */
  range: string;
  metric: WeeklyMetric;
  /** Sub-areas table sort; absent means `lines`. */
  sort?: string | undefined;
  dir?: SortDir | undefined;
  /** Page of the PR list, from 1. */
  page?: number | undefined;
}

export interface AreaPerson {
  personId: number;
  /** URL identity: the GitHub login, or `~<personId>`. */
  identity: string;
  displayName: string;
}

export interface AreaCrumb {
  path: string;
  /** The repository name for the root, otherwise the directory name. */
  name: string;
}

export interface AreaOwnerRow extends AreaPerson {
  isUnlinked: boolean;
  survivingLines: number;
  /** Surviving lines over all the area's source and test lines at HEAD (METRICS 7.1). */
  share: number;
  lastAt: Date;
}

export interface AreaOwnership {
  /** Source and test lines of the whole subtree at HEAD: the denominator of every share. */
  totalLines: number;
  /** Lines blame attributes to people (bots included), `run_areas.surviving_attributed_lines`. */
  attributedLines: number;
  /** Lines nobody is credited with: sweeps, unattributable lines and files not analyzed. */
  unattributedLines: number;
  /** Blamed share of the area's lines, in [0, 1]. */
  coverage: number;
  /** People (bots excluded) with the most surviving lines, at most `AREA_OWNERS_LIMIT`. */
  owners: AreaOwnerRow[];
  /** The people beyond `owners`, summed. */
  otherPeople: { count: number; lines: number } | null;
  /** Automated contributors, summed: they hold lines but are never ranked as owners. */
  bots: { count: number; lines: number } | null;
}

/** Module figures (METRICS 7.2): over the module's own files, nested modules excluded. */
export interface AreaModulePanel {
  /** Source and test lines of the module's own files: the basis of every figure below. */
  ownLines: number;
  busFactor: number | null;
  risk: 'none' | 'single_owner' | 'orphaned';
  topOwner: AreaPerson | null;
  topOwnerShare: number | null;
  topOwnerLastActiveAt: Date | null;
}

export interface AreaChild {
  path: string;
  name: string;
  isModule: boolean;
  fileCount: number;
  /** Subtree source and test lines. */
  ownershipLines: number;
  /** Modules only: the lines of the module's own files. */
  moduleOwnershipLines: number | null;
  topOwner: AreaPerson | null;
  topOwnerShare: number | null;
  /** Modules only. */
  busFactor: number | null;
}

export interface AreaPr {
  number: number;
  title: string;
  kind: string;
  mergedAt: Date;
  /** One-line summary when summaries exist; null otherwise. */
  summary: string | null;
  authors: AreaPerson[];
}

export interface AreaActivity {
  /** Dense week Mondays of the chart. */
  weeks: string[];
  metric: WeeklyMetric;
  series: WeeklySeriesData[];
  /**
   * Where the series comes from: the area itself, or its module when the area is a plain directory
   * deeper than two levels (no weekly rows exist for it, DATA_MODEL 7), or nothing.
   */
  source: { kind: 'area' } | { kind: 'module'; path: string; name: string };
}

export interface AreaDetail {
  run: RunInfo;
  /** The snapped weeks of a range; null for `all`. */
  range: (RangeWeeks & { param: string }) | null;
  area: {
    path: string;
    /** The repository name for the root. */
    name: string;
    depth: number;
    isRoot: boolean;
    isModule: boolean;
    moduleKind: string | null;
    manifest: string | null;
    /** HEAD file counts of the subtree. */
    fileCount: number;
    filesByClass: Record<string, number>;
    /** All-time figures of the subtree (non-bot commits and contributors). */
    contributors: number;
    commits: number;
    linesAdded: number;
    linesDeleted: number;
    firstActivityAt: Date | null;
    lastActivityAt: Date | null;
  };
  /** Root first, the area last; each is an area of this run, so every crumb resolves. */
  breadcrumbs: AreaCrumb[];
  ownership: AreaOwnership;
  /** Set for a module other than the root; the root shows `modules` instead. */
  modulePanel: AreaModulePanel | null;
  /** Set for the root: the repository's modules, as on the dashboard. */
  modules: DashboardModule[] | null;
  children: { rows: AreaChild[]; total: number; sort: { key: AreaSort; dir: SortDir } };
  activity: AreaActivity;
  slots: PersonSlot[];
  prs: { rows: AreaPr[]; total: number; page: number; pageSize: number };
}

type AreaRow = {
  id: number;
  path: string;
  name: string;
  depth: number;
  parent_id: number | null;
  is_module: boolean;
  module_kind: string | null;
  manifest: string | null;
  file_count: number;
  files_by_class: Record<string, number>;
  ownership_lines: number;
  module_ownership_lines: number | null;
  surviving_attributed_lines: number;
  contributors: number;
  commits: number;
  lines_added: number;
  lines_deleted: number;
  first_ms: number | null;
  last_ms: number | null;
  bus_factor: number | null;
  top_owner_id: number | null;
  top_owner_login: string | null;
  top_owner_name: string | null;
  top_owner_share: number | null;
  top_owner_last_ms: number | null;
  risk: 'none' | 'single_owner' | 'orphaned';
  coverage: number;
};

/** Paths longer than this cannot be directories of a real repository. */
const MAX_PATH_LENGTH = 4096;

/** A path the database can answer for: no NUL (Postgres text cannot hold one), not absurdly long. */
function isLookupPath(path: string): boolean {
  return path.length <= MAX_PATH_LENGTH && !path.includes('\u0000');
}

async function readAreaRow(db: Db, runId: string, path: string): Promise<AreaRow | null> {
  if (!isLookupPath(path)) return null;
  const result = await db.execute<AreaRow>(sql`
    SELECT a.id::int AS id, a.path, a.name, a.depth::int AS depth, a.parent_id::int AS parent_id,
           a.is_module, a.module_kind::text AS module_kind, a.manifest, a.file_count::int AS file_count,
           a.files_by_class, a.ownership_lines::int AS ownership_lines,
           a.module_ownership_lines::int AS module_ownership_lines,
           a.surviving_attributed_lines::float8 AS surviving_attributed_lines,
           a.contributors::int AS contributors, a.commits::int AS commits,
           a.lines_added_effective::float8 AS lines_added,
           a.lines_deleted_effective::float8 AS lines_deleted,
           ${epochMs('a.first_activity_at')} AS first_ms, ${epochMs('a.last_activity_at')} AS last_ms,
           a.bus_factor::int AS bus_factor, a.top_owner_person_id::int AS top_owner_id,
           p.login AS top_owner_login, p.display_name AS top_owner_name,
           a.top_owner_share::float8 AS top_owner_share,
           ${epochMs('a.top_owner_last_active_at')} AS top_owner_last_ms,
           a.risk::text AS risk, a.ownership_coverage::float8 AS coverage
    FROM run_areas a
    LEFT JOIN people p ON p.id = a.top_owner_person_id
    WHERE a.run_id = ${runId} AND a.path = ${path}
    LIMIT 1
  `);
  return result[0] ?? null;
}

/**
 * Whether `path` is an area of the run, by the unique `(run_id, path)` index. The route guard asks
 * this before anything streams, so an unknown directory is a real 404.
 */
export async function hasAreaInRun(db: Db, runId: string, path: string): Promise<boolean> {
  if (!isLookupPath(path)) return false;
  const result = await db.execute<{ found: number }>(sql`
    SELECT 1 AS found FROM run_areas WHERE run_id = ${runId} AND path = ${path} LIMIT 1
  `);
  return result.length > 0;
}

const toPerson = (
  id: number | null,
  login: string | null,
  name: string | null,
): AreaPerson | null =>
  id !== null && name !== null
    ? { personId: id, identity: login ?? `~${id}`, displayName: name }
    : null;

async function readBreadcrumbs(db: Db, runId: string, area: AreaRow): Promise<AreaCrumb[]> {
  const result = await db.execute<{ path: string; name: string; depth: number }>(sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, path, name, depth FROM run_areas
      WHERE run_id = ${runId} AND id = ${area.id}
      UNION ALL
      SELECT a.id, a.parent_id, a.path, a.name, a.depth
      FROM run_areas a JOIN up ON a.id = up.parent_id
      WHERE a.run_id = ${runId}
    )
    SELECT path, name, depth::int AS depth FROM up ORDER BY depth
  `);
  return [...result].map((row) => ({ path: row.path, name: row.name }));
}

async function readOwnership(db: Db, runId: string, area: AreaRow): Promise<AreaOwnership> {
  const [top, totals] = await Promise.all([
    db.execute<{
      person_id: number;
      login: string | null;
      display_name: string;
      kind: string;
      lines: number;
      share: number;
      last_ms: number;
    }>(sql`
      SELECT s.person_id::int AS person_id, p.login, p.display_name, p.kind::text AS kind,
             s.surviving_lines::float8 AS lines, s.surviving_share::float8 AS share,
             ${epochMs('s.last_at')} AS last_ms
      FROM run_area_person_stats s
      JOIN people p ON p.id = s.person_id
      JOIN run_person_stats st ON st.run_id = s.run_id AND st.person_id = s.person_id AND NOT st.is_bot
      WHERE s.run_id = ${runId} AND s.area_id = ${area.id} AND s.surviving_lines > 0
      ORDER BY s.surviving_lines DESC, s.person_id
      LIMIT ${AREA_OWNERS_LIMIT}
    `),
    db.execute<{ is_bot: boolean; n: number; lines: number }>(sql`
      SELECT st.is_bot, count(*)::int AS n, sum(s.surviving_lines)::float8 AS lines
      FROM run_area_person_stats s
      JOIN run_person_stats st ON st.run_id = s.run_id AND st.person_id = s.person_id
      WHERE s.run_id = ${runId} AND s.area_id = ${area.id} AND s.surviving_lines > 0
      GROUP BY st.is_bot
    `),
  ]);
  const humans = totals.find((row) => !row.is_bot);
  const bots = totals.find((row) => row.is_bot);
  const owners = [...top].map(
    (row): AreaOwnerRow => ({
      personId: row.person_id,
      identity: row.login ?? `~${row.person_id}`,
      displayName: row.display_name,
      isUnlinked: row.kind === 'unlinked',
      survivingLines: row.lines,
      share: row.share,
      lastAt: new Date(row.last_ms),
    }),
  );
  const shown = owners.reduce((total, owner) => total + owner.survivingLines, 0);
  const humanCount = humans?.n ?? 0;
  return {
    totalLines: area.ownership_lines,
    attributedLines: area.surviving_attributed_lines,
    unattributedLines: Math.max(0, area.ownership_lines - area.surviving_attributed_lines),
    coverage: area.coverage,
    owners,
    otherPeople:
      humanCount > owners.length
        ? { count: humanCount - owners.length, lines: Math.max(0, (humans?.lines ?? 0) - shown) }
        : null,
    bots: bots ? { count: bots.n, lines: bots.lines } : null,
  };
}

// ORDER BY fragments per sort key; only these fixed strings reach the query, so an unknown `sort`
// can never become SQL (it falls back to the size).
const CHILD_ORDER: Record<AreaSort, string> = {
  lines: 'a.ownership_lines',
  name: 'lower(a.name)',
  files: 'a.file_count',
  bus_factor: 'a.bus_factor',
};

function resolveSort(sort: string | undefined): AreaSort {
  return sort !== undefined && Object.hasOwn(CHILD_ORDER, sort) ? (sort as AreaSort) : 'lines';
}

async function readChildren(
  db: Db,
  runId: string,
  area: AreaRow,
  sort: AreaSort,
  dir: SortDir,
): Promise<AreaDetail['children']> {
  const order = sql.raw(CHILD_ORDER[sort]);
  const direction = sql.raw(dir === 'asc' ? 'ASC' : 'DESC');
  const result = await db.execute<{
    path: string;
    name: string;
    is_module: boolean;
    file_count: number;
    ownership_lines: number;
    module_ownership_lines: number | null;
    bus_factor: number | null;
    top_owner_id: number | null;
    top_owner_login: string | null;
    top_owner_name: string | null;
    top_owner_share: number | null;
    total: number;
  }>(sql`
    SELECT a.path, a.name, a.is_module, a.file_count::int AS file_count,
           a.ownership_lines::int AS ownership_lines,
           a.module_ownership_lines::int AS module_ownership_lines, a.bus_factor::int AS bus_factor,
           a.top_owner_person_id::int AS top_owner_id, p.login AS top_owner_login,
           p.display_name AS top_owner_name, a.top_owner_share::float8 AS top_owner_share,
           (count(*) OVER ())::int AS total
    FROM run_areas a
    LEFT JOIN people p ON p.id = a.top_owner_person_id
    WHERE a.run_id = ${runId} AND a.parent_id = ${area.id}
    ORDER BY ${order} ${direction} NULLS LAST, a.path
    LIMIT ${AREA_CHILDREN_LIMIT}
  `);
  const rows = [...result];
  return {
    total: rows[0]?.total ?? 0,
    sort: { key: sort, dir },
    rows: rows.map(
      (row): AreaChild => ({
        path: row.path,
        name: row.name,
        isModule: row.is_module,
        fileCount: row.file_count,
        ownershipLines: row.ownership_lines,
        moduleOwnershipLines: row.is_module ? row.module_ownership_lines : null,
        topOwner: toPerson(row.top_owner_id, row.top_owner_login, row.top_owner_name),
        topOwnerShare: row.top_owner_share,
        busFactor: row.is_module ? row.bus_factor : null,
      }),
    ),
  };
}

/** The module an area belongs to: the deepest module whose path is a prefix of it (METRICS 8.2). */
async function readOwningModule(
  db: Db,
  runId: string,
  area: AreaRow,
): Promise<{ id: number; path: string; name: string } | null> {
  const result = await db.execute<{ id: number; path: string; name: string }>(sql`
    SELECT id::int AS id, path, name FROM run_areas
    WHERE run_id = ${runId} AND is_module
      AND (path = '' OR left(${area.path}, length(path) + 1) = path || '/')
    ORDER BY length(path) DESC
    LIMIT 1
  `);
  return result[0] ?? null;
}

async function hasWeeklyRows(db: Db, runId: string, areaId: number): Promise<boolean> {
  const result = await db.execute<{ found: number }>(sql`
    SELECT 1 AS found FROM run_area_person_weekly
    WHERE run_id = ${runId} AND area_id = ${areaId} LIMIT 1
  `);
  return result.length > 0;
}

// The weekly column each measure sums: one sum per query, not all three.
const METRIC_COLUMN: Record<WeeklyMetric, string> = {
  prs: 'prs_merged',
  commits: 'commits',
  lines: 'lines_added_effective',
};

/** Weekly sums of one measure for one area, per week and colour-slot person (null = the rest). */
async function readWeeklyGroups(
  db: Db,
  runId: string,
  areaId: number,
  range: RangeWeeks | null,
  metric: WeeklyMetric,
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
  const column = sql.raw(METRIC_COLUMN[metric]);
  // `buildSeries` reads the field of the measure; the other two stay zero.
  const fields = {
    prs: sql`sum(w.${column})::float8 AS prs, 0::float8 AS commits, 0::float8 AS lines`,
    commits: sql`0::float8 AS prs, sum(w.${column})::float8 AS commits, 0::float8 AS lines`,
    lines: sql`0::float8 AS prs, 0::float8 AS commits, sum(w.${column})::float8 AS lines`,
  }[metric];
  const result = await db.execute<WeekGroupRow>(sql`
    SELECT w.week::text AS week, ${slotted} AS person_id, ${fields}
    FROM run_area_person_weekly w
    WHERE w.run_id = ${runId} AND w.area_id = ${areaId} ${bounds}
      AND w.person_id NOT IN (
        SELECT s.person_id FROM run_person_stats s WHERE s.run_id = ${runId} AND s.is_bot)
    GROUP BY w.week, 2
    ORDER BY w.week
  `);
  return [...result];
}

/**
 * Weekly activity of the area, non-bot people only, stacked by the run's colour-slot people and
 * Others. Reads `run_area_person_weekly` through its `(run_id, area_id, week)` index. Weekly rows
 * exist only for the root, areas up to two levels deep and modules with their ancestors; a
 * directory without any shows its module's series and says so (DATA_MODEL 7).
 */
async function readActivity(
  db: Db,
  runId: string,
  area: AreaRow,
  range: RangeWeeks | null,
  metric: WeeklyMetric,
  slots: readonly PersonSlot[],
  finishedAt: Date,
): Promise<AreaActivity> {
  let source: AreaActivity['source'] = { kind: 'area' };
  let groups = await readWeeklyGroups(db, runId, area.id, range, metric, slots);
  // Nothing in this range: either a quiet area, or one without weekly rows at all.
  if (groups.length === 0 && area.path !== '' && !(await hasWeeklyRows(db, runId, area.id))) {
    const owning = area.is_module ? null : await readOwningModule(db, runId, area);
    if (owning && owning.id !== area.id) {
      groups = await readWeeklyGroups(db, runId, owning.id, range, metric, slots);
      source = { kind: 'module', path: owning.path, name: owning.name };
    }
  }
  const weeks = weekAxis(
    groups.map((group) => group.week),
    range,
    area.first_ms === null ? null : new Date(area.first_ms),
    finishedAt,
  );
  return { weeks, metric, series: buildSeries(groups, weeks, slots, metric), source };
}

/** `\`, `%` and `_` are LIKE's own characters: a directory called `100%` must match only itself. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}

/**
 * (Performance note: for a container such as `packages` the prefix matches nearly every row of
 * `pr_files`, so the planner reads the table sequentially, which is the right plan for that many
 * rows; a selective prefix is an index range scan on `pr_files_repo_id_path_idx`. Both stay well
 * under the 150 ms budget on `seedLarge`, see `dashboard-perf.int.test.ts`.)
 *
 * The merged PRs that touched files under the area, newest first, within the range. The path
 * prefix goes through `pr_files_repo_id_path_idx` (`text_pattern_ops`): a `LIKE 'prefix/%'` with
 * the prefix's own wildcard characters escaped, which the planner turns into an index range. The
 * result joins `run_prs`, so a PR that a newer, unfinished run ingested never shows up. A PR
 * credited only to bots is left out, as in the dashboard's counts. The root touches every PR, so
 * it skips `pr_files`.
 */
async function readPrs(
  db: Db,
  run: RunInfo & { repoId: number },
  area: AreaRow,
  range: RangeWeeks | null,
  page: number,
): Promise<AreaDetail['prs']> {
  const touched =
    area.path === ''
      ? sql``
      : sql`JOIN (
          SELECT DISTINCT f.pr_number FROM pr_files f
          WHERE f.repo_id = ${run.repoId} AND f.path LIKE ${`${escapeLike(area.path)}/%`} ESCAPE '\\'
        ) t ON t.pr_number = rp.pr_number`;
  const query = (offset: number) => sql`
    SELECT pr.number::int AS number, pr.title, rp.kind::text AS kind,
           ${epochMs('pr.merged_at')} AS merged_ms, (count(*) OVER ())::int AS total
    FROM run_prs rp
    ${touched}
    JOIN pull_requests pr ON pr.repo_id = ${run.repoId} AND pr.number = rp.pr_number
    WHERE rp.run_id = ${run.id} AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
      ${syncedBefore(run, 'pr.merged_at')} ${withinRange(range, 'pr.merged_at')}
      AND EXISTS (
        SELECT 1 FROM run_pr_credits cr
        JOIN run_person_stats s ON s.run_id = cr.run_id AND s.person_id = cr.person_id
        WHERE cr.run_id = rp.run_id AND cr.pr_number = rp.pr_number AND NOT s.is_bot)
    ORDER BY pr.merged_at DESC, pr.number DESC
    LIMIT ${AREA_PRS_PAGE_SIZE} OFFSET ${offset}
  `;
  type PrRow = { number: number; title: string; kind: string; merged_ms: number; total: number };
  let current = page;
  let found = [...(await db.execute<PrRow>(query((current - 1) * AREA_PRS_PAGE_SIZE)))];
  if (found.length === 0 && current > 1) {
    // A page past the end: the first page tells how many there are, then the last one is read.
    const first = [...(await db.execute<PrRow>(query(0)))];
    current = Math.max(1, Math.ceil((first[0]?.total ?? 0) / AREA_PRS_PAGE_SIZE));
    found =
      current === 1
        ? first
        : [...(await db.execute<PrRow>(query((current - 1) * AREA_PRS_PAGE_SIZE)))];
  }
  if (found.length === 0) return { rows: [], total: 0, page: 1, pageSize: AREA_PRS_PAGE_SIZE };

  const numbers = sql.join(
    found.map((pr) => sql`${pr.number}`),
    sql`, `,
  );
  const [authors, summaries] = await Promise.all([
    db.execute<{
      pr_number: number;
      person_id: number;
      login: string | null;
      display_name: string;
    }>(sql`
      SELECT cr.pr_number::int AS pr_number, p.id::int AS person_id, p.login, p.display_name
      FROM run_pr_credits cr
      JOIN run_person_stats s ON s.run_id = cr.run_id AND s.person_id = cr.person_id AND NOT s.is_bot
      JOIN people p ON p.id = cr.person_id
      WHERE cr.run_id = ${run.id} AND cr.pr_number IN (${numbers})
      ORDER BY cr.pr_number, (cr.role = 'author') DESC, p.id
    `),
    db.execute<{ pr_number: number; one_line: string | null }>(sql`
      SELECT DISTINCT ON (pr_number) pr_number::int AS pr_number, output->>'one_line' AS one_line
      FROM pr_summaries
      WHERE repo_id = ${run.repoId} AND status = 'ok' AND prompt_version = ${PR_SUMMARY_PROMPT_VERSION}
        AND pr_number IN (${numbers})
      ORDER BY pr_number, created_at DESC
    `),
  ]);
  const summaryOf = new Map([...summaries].map((row) => [row.pr_number, row.one_line]));
  return {
    total: found[0]?.total ?? 0,
    page: current,
    pageSize: AREA_PRS_PAGE_SIZE,
    rows: found.map(
      (pr): AreaPr => ({
        number: pr.number,
        title: pr.title,
        kind: pr.kind,
        mergedAt: new Date(pr.merged_ms),
        summary: summaryOf.get(pr.number) ?? null,
        authors: [...authors]
          .filter((row) => row.pr_number === pr.number)
          .map((row) => ({
            personId: row.person_id,
            identity: row.login ?? `~${row.person_id}`,
            displayName: row.display_name,
          })),
      }),
    ),
  };
}

/**
 * Everything the area page shows for one directory of a run (UI 4.6), in one DTO. Ownership,
 * sub-areas and module figures are HEAD snapshots; the weekly chart and the PR list follow
 * `range`. The ownership rows add up to the area's attributed lines: the people listed, the
 * people beyond the limit and the bots are three sums of the same `run_area_person_stats` rows.
 * Bus factor, risk and top owner are the module's own (a module's files, nested modules left out)
 * and only a module has them; the root shows the module list instead. Null when the run is
 * unknown or unfinished, or the path is not an area of it.
 */
export async function getArea(db: Db, params: AreaParams): Promise<AreaDetail | null> {
  const info = await getRunInfo(db, params.runId);
  if (!info || info.repoId === null) return null;
  const run = { ...info, repoId: info.repoId };
  const area = await readAreaRow(db, run.id, params.path);
  if (!area) return null;

  const range = resolveRange(params.range, run.finishedAt);
  const sort = resolveSort(params.sort);
  const dir = params.dir ?? defaultAreaSortDir(sort);
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const isRoot = area.path === '';

  const slots = await getPersonSlots(db, run.id);
  const [breadcrumbs, ownership, children, activity, prs, modules] = await Promise.all([
    readBreadcrumbs(db, run.id, area),
    readOwnership(db, run.id, area),
    readChildren(db, run.id, area, sort, dir),
    readActivity(db, run.id, area, range, params.metric, slots, run.finishedAt),
    readPrs(db, run, area, range, page),
    isRoot ? readModules(db, run.id) : Promise.resolve(null),
  ]);

  return {
    run,
    range: range ? { param: params.range, ...range } : null,
    area: {
      path: area.path,
      name: area.name,
      depth: area.depth,
      isRoot,
      isModule: area.is_module,
      moduleKind: area.module_kind,
      manifest: area.manifest,
      fileCount: area.file_count,
      filesByClass: area.files_by_class,
      contributors: area.contributors,
      commits: area.commits,
      linesAdded: area.lines_added,
      linesDeleted: area.lines_deleted,
      firstActivityAt: area.first_ms === null ? null : new Date(area.first_ms),
      lastActivityAt: area.last_ms === null ? null : new Date(area.last_ms),
    },
    breadcrumbs,
    ownership,
    modulePanel:
      area.is_module && !isRoot
        ? {
            ownLines: area.module_ownership_lines ?? 0,
            busFactor: area.bus_factor,
            risk: area.risk,
            topOwner: toPerson(area.top_owner_id, area.top_owner_login, area.top_owner_name),
            topOwnerShare: area.top_owner_share,
            topOwnerLastActiveAt:
              area.top_owner_last_ms === null ? null : new Date(area.top_owner_last_ms),
          }
        : null,
    modules,
    children,
    activity,
    slots,
    prs,
  };
}
