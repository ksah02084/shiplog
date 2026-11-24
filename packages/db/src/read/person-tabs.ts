import { PR_SUMMARY_PROMPT_VERSION } from '@shiplog/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../client';
import { reviewedPrs } from './person-reviews-sql';
import { epochMs, type PersonScope, syncedBefore, withinRange } from './person-scope';
import {
  PERSON_TAB_LIMIT,
  type PersonAreaRow,
  type PersonAreasSort,
  type PersonAreasTab,
  type PersonPrRow,
  type PersonPrsSort,
  type PersonPrsTab,
  type PersonReviewsSort,
  type PersonReviewsTab,
  type PersonTreemapModule,
} from './person-types';

type Direction = 'asc' | 'desc';

const PRS_ORDER: Record<PersonPrsSort, string> = {
  merged: 'pr.merged_at',
  number: 'pr.number',
  kind: 'rp.kind::text',
  lines: 'rp.lines_effective',
};

/**
 * The PRs credited to the person (author or co-author) that were merged in the range, with their
 * kind, the modules they touched and the one-line summary when there is one. Credits are
 * `run_pr_credits` (index `(run_id, person_id)`); joining `run_prs` keeps out PRs that a newer run
 * ingested. The count and the rows are the same set as `prs_merged` for the same range.
 */
export async function readPersonPrs(
  db: Db,
  scope: PersonScope & { sort: PersonPrsSort; dir: Direction },
): Promise<PersonPrsTab> {
  const order = sql.raw(
    Object.hasOwn(PRS_ORDER, scope.sort) ? PRS_ORDER[scope.sort] : PRS_ORDER.merged,
  );
  const direction = sql.raw(scope.dir === 'asc' ? 'ASC' : 'DESC');
  const result = await db.execute<{
    number: number;
    title: string;
    kind: string;
    kind_source: string;
    role: 'author' | 'coauthor';
    merged_ms: number;
    lines: number;
    area_ids: number[];
    total: number;
  }>(sql`
    SELECT pr.number::int AS number, pr.title, rp.kind::text AS kind,
           rp.kind_source::text AS kind_source, c.role::text AS role,
           ${epochMs('pr.merged_at')} AS merged_ms, rp.lines_effective::float8 AS lines,
           rp.module_area_ids AS area_ids, (count(*) OVER ())::int AS total
    FROM run_pr_credits c
    JOIN run_prs rp ON rp.run_id = c.run_id AND rp.pr_number = c.pr_number
    JOIN pull_requests pr ON pr.repo_id = ${scope.run.repoId} AND pr.number = c.pr_number
    WHERE c.run_id = ${scope.run.id} AND c.person_id = ${scope.personId}
      AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
      ${syncedBefore(scope.run, 'pr.merged_at')} ${withinRange(scope.weeks, 'pr.merged_at')}
    ORDER BY ${order} ${direction}, pr.number DESC
    LIMIT ${PERSON_TAB_LIMIT}
  `);
  const prs = [...result];
  if (prs.length === 0) {
    return { rows: [], total: 0, sort: { key: scope.sort, dir: scope.dir } };
  }

  const numbers = sql.join(
    prs.map((pr) => sql`${pr.number}`),
    sql`, `,
  );
  const areaIds = [...new Set(prs.flatMap((pr) => pr.area_ids))];
  const [areas, summaries] = await Promise.all([
    areaIds.length === 0
      ? Promise.resolve([])
      : db.execute<{ id: number; path: string; name: string }>(sql`
          SELECT id::int AS id, path, name FROM run_areas
          WHERE run_id = ${scope.run.id}
            AND id IN (${sql.join(
              areaIds.map((id) => sql`${id}`),
              sql`, `,
            )})`),
    db.execute<{ pr_number: number; one_line: string | null }>(sql`
      SELECT DISTINCT ON (pr_number) pr_number::int AS pr_number, output->>'one_line' AS one_line
      FROM pr_summaries
      WHERE repo_id = ${scope.run.repoId} AND status = 'ok' AND prompt_version = ${PR_SUMMARY_PROMPT_VERSION}
        AND pr_number IN (${numbers})
      ORDER BY pr_number, created_at DESC`),
  ]);
  const areaOf = new Map([...areas].map((area) => [area.id, area]));
  const summaryOf = new Map([...summaries].map((row) => [row.pr_number, row.one_line]));
  return {
    total: prs[0]?.total ?? 0,
    sort: { key: scope.sort, dir: scope.dir },
    rows: prs.map(
      (pr): PersonPrRow => ({
        number: pr.number,
        title: pr.title,
        kind: pr.kind,
        kindSource: pr.kind_source,
        role: pr.role,
        mergedAt: new Date(pr.merged_ms),
        linesEffective: pr.lines,
        summary: summaryOf.get(pr.number) ?? null,
        areas: pr.area_ids.flatMap((id) => {
          const area = areaOf.get(id);
          return area ? [{ path: area.path, name: area.path === '' ? '(root)' : area.name }] : [];
        }),
      }),
    ),
  };
}

/** The PRs the person reviewed (METRICS 5.1), see `reviewedPrs`. */
export async function readPersonReviews(
  db: Db,
  scope: PersonScope & { sort: PersonReviewsSort; dir: Direction },
): Promise<PersonReviewsTab> {
  const { rows, total } = await reviewedPrs(db, scope, {
    sort: scope.sort,
    dir: scope.dir,
    limit: PERSON_TAB_LIMIT,
  });
  return { rows, total, sort: { key: scope.sort, dir: scope.dir } };
}

const AREAS_ORDER: Record<PersonAreasSort, string> = {
  surviving: 's.surviving_lines',
  share: 's.surviving_share',
  lines: 'lines_added',
  last: 's.last_at',
  area: 'a.path',
};

/** Areas of depth 2 and above that are not modules have no weekly series (DATA_MODEL 7). */
const WEEKLY_MAX_DEPTH = 2;

/**
 * Areas where the person has surviving code (`run_area_person_stats`, sparse): lines alive and
 * their share are HEAD snapshots, effective lines added follow the range (`run_area_person_weekly`,
 * whose primary key leads with the person), the last change is all time. The treemap data lists the
 * run's modules with the person's share of each.
 */
export async function readPersonAreas(
  db: Db,
  scope: PersonScope & { sort: PersonAreasSort; dir: Direction },
): Promise<PersonAreasTab> {
  const order = sql.raw(
    Object.hasOwn(AREAS_ORDER, scope.sort) ? AREAS_ORDER[scope.sort] : AREAS_ORDER.surviving,
  );
  const direction = sql.raw(scope.dir === 'asc' ? 'ASC' : 'DESC');
  const bounds = scope.weeks
    ? sql`AND week BETWEEN ${scope.weeks.fromWeek} AND ${scope.weeks.toWeek}`
    : sql``;
  // Without a range the all-time figure of the stats row is the answer; with one the weekly sums.
  const linesColumn = scope.weeks ? sql`w.lines` : sql`s.lines_added_effective`;
  const weeklyJoin = scope.weeks
    ? sql`LEFT JOIN (
        SELECT area_id, sum(lines_added_effective) AS lines
        FROM run_area_person_weekly
        WHERE run_id = ${scope.run.id} AND person_id = ${scope.personId} ${bounds}
        GROUP BY area_id
      ) w ON w.area_id = a.id`
    : sql``;

  const [areas, modules] = await Promise.all([
    db.execute<{
      path: string;
      name: string;
      is_module: boolean;
      depth: number;
      surviving: number;
      share: number;
      lines_added: number | null;
      last_ms: number;
      total: number;
    }>(sql`
      SELECT a.path, a.name, a.is_module, a.depth::int AS depth, s.surviving_lines::float8 AS surviving,
             s.surviving_share::float8 AS share, (${linesColumn})::float8 AS lines_added,
             ${epochMs('s.last_at')} AS last_ms, (count(*) OVER ())::int AS total
      FROM run_area_person_stats s
      JOIN run_areas a ON a.run_id = s.run_id AND a.id = s.area_id
      ${weeklyJoin}
      WHERE s.run_id = ${scope.run.id} AND s.person_id = ${scope.personId}
        AND s.surviving_lines > 0
        AND NOT EXISTS (
          -- A directory whose only child directory holds exactly the same lines is that child.
          SELECT 1 FROM run_area_person_stats cs
          WHERE cs.run_id = s.run_id AND cs.person_id = s.person_id
            AND cs.surviving_lines = s.surviving_lines
            AND cs.area_id = (
              SELECT min(c.id) FROM run_areas c WHERE c.run_id = a.run_id AND c.parent_id = a.id
              HAVING count(*) = 1)
        )
      ORDER BY ${order} ${direction} NULLS LAST, a.path
      LIMIT ${PERSON_TAB_LIMIT}
    `),
    db.execute<{
      path: string;
      name: string;
      lines: number;
      own_lines: number;
      risk: 'none' | 'single_owner' | 'orphaned';
    }>(sql`
      WITH mods AS (
        SELECT id, path FROM run_areas WHERE run_id = ${scope.run.id} AND is_module
      ),
      nested AS (
        -- Each module with its nearest module ancestor (the module that directly contains it).
        SELECT n.id AS child_id,
               (SELECT m.id FROM mods m
                WHERE m.id <> n.id AND (m.path = '' OR left(n.path, length(m.path) + 1) = m.path || '/')
                ORDER BY length(m.path) DESC LIMIT 1) AS parent_id
        FROM mods n
      ),
      inner_lines AS (
        SELECT nn.parent_id, sum(cs.surviving_lines) AS lines
        FROM nested nn
        JOIN run_area_person_stats cs
          ON cs.run_id = ${scope.run.id} AND cs.person_id = ${scope.personId} AND cs.area_id = nn.child_id
        WHERE nn.parent_id IS NOT NULL
        GROUP BY nn.parent_id
      )
      SELECT a.path, a.name, a.module_ownership_lines::float8 AS lines,
             greatest(0, coalesce(s.surviving_lines, 0) - coalesce(il.lines, 0))::float8 AS own_lines,
             a.risk::text AS risk
      FROM run_areas a
      LEFT JOIN run_area_person_stats s
             ON s.run_id = a.run_id AND s.area_id = a.id AND s.person_id = ${scope.personId}
      LEFT JOIN inner_lines il ON il.parent_id = a.id
      WHERE a.run_id = ${scope.run.id} AND a.is_module AND a.module_ownership_lines > 0
      ORDER BY a.module_ownership_lines DESC, a.path
    `),
  ]);

  const rows = [...areas];
  const ranged = scope.weeks !== null;
  return {
    total: rows[0]?.total ?? 0,
    sort: { key: scope.sort, dir: scope.dir },
    rangeLimited: ranged && rows.some((row) => !row.is_module && row.depth > WEEKLY_MAX_DEPTH),
    rows: rows.map(
      (row): PersonAreaRow => ({
        path: row.path,
        name: row.path === '' ? '(root)' : row.name,
        isModule: row.is_module,
        survivingLines: row.surviving,
        share: row.share,
        // A deep area that is not a module has no weekly rows: unknown in a range, not zero.
        linesAdded:
          ranged && !row.is_module && row.depth > WEEKLY_MAX_DEPTH && row.lines_added === null
            ? null
            : (row.lines_added ?? 0),
        lastChangeAt: new Date(row.last_ms),
      }),
    ),
    modules: [...modules].map(
      (row): PersonTreemapModule => ({
        path: row.path,
        name: row.path === '' ? '(root)' : row.name,
        lines: row.lines,
        share: Math.min(1, row.own_lines / row.lines),
        risk: row.risk,
      }),
    ),
  };
}
