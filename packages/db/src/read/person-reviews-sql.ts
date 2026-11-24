import { sql } from 'drizzle-orm';
import type { Db } from '../client';
import { epochMs, type PersonScope, syncedBefore, withinRange } from './person-scope';
import type { PersonReviewRow, PersonReviewsSort } from './person-types';

// ORDER BY fragments per sort key; only these fixed strings reach the query, so an unknown `sort`
// can never become SQL (it falls back to the date).
const ORDER: Record<PersonReviewsSort, string> = {
  date: 'counted_at',
  number: 'number',
  author: "lower(coalesce(a.display_name, ''))",
};

export interface ReviewedPrsQuery {
  sort: PersonReviewsSort;
  dir: 'asc' | 'desc';
  limit: number;
}

/**
 * The PRs the person reviewed in a way METRICS 5.1 counts: a substantive review, or an approval
 * without one. One row per PR, dated by the first such review (the week bucket of the counts), so
 * the number of `substantive` rows equals `reviews_substantive` and the `approval` rows equal
 * `reviews_approval_only` for the same range. Only PRs of someone else, only PRs of the run, only
 * reviews submitted before the run's sync (`github_synced_at`). Reaches the
 * `(repo_id, reviewer_person_id, submitted_at)` index. A bot reviewer has no rows.
 */
export async function reviewedPrs(
  db: Db,
  scope: PersonScope,
  query: ReviewedPrsQuery,
): Promise<{ rows: PersonReviewRow[]; total: number }> {
  // Reviews by bots are ignored (METRICS 5.1, as the worker does): a bot has none to list.
  if (scope.stats.isBot) return { rows: [], total: 0 };
  const order = sql.raw(Object.hasOwn(ORDER, query.sort) ? ORDER[query.sort] : ORDER.date);
  const direction = sql.raw(query.dir === 'asc' ? 'ASC' : 'DESC');
  const result = await db.execute<{
    number: number;
    title: string;
    author_id: number | null;
    author_login: string | null;
    author_name: string | null;
    author_linked: boolean;
    substantive: boolean;
    first_responder: boolean;
    submissions: number;
    counted_ms: number;
    total: number;
  }>(sql`
    WITH reviewed AS (
      SELECT r.pr_number,
             bool_or(r.is_substantive) AS substantive,
             min(r.submitted_at) FILTER (WHERE r.is_substantive) AS first_substantive,
             min(r.submitted_at) FILTER (WHERE r.state = 'approved') AS first_approval,
             count(*) AS submissions
      FROM pr_reviews r
      JOIN run_prs rp ON rp.run_id = ${scope.run.id} AND rp.pr_number = r.pr_number
      JOIN pull_requests pr ON pr.repo_id = r.repo_id AND pr.number = r.pr_number
      WHERE r.repo_id = ${scope.run.repoId} AND r.reviewer_person_id = ${scope.personId}
        AND pr.author_person_id IS DISTINCT FROM r.reviewer_person_id
        ${syncedBefore(scope.run, 'r.submitted_at')}
      GROUP BY r.pr_number
    ),
    counted AS (
      SELECT pr_number, substantive, submissions,
             coalesce(first_substantive, first_approval) AS counted_at
      FROM reviewed
      WHERE first_substantive IS NOT NULL OR first_approval IS NOT NULL
    )
    SELECT pr.number::int AS number, pr.title, a.id::int AS author_id, a.login AS author_login,
           a.display_name AS author_name, (author_stats.person_id IS NOT NULL) AS author_linked,
           c.substantive, coalesce(pr.first_responder_person_id = ${scope.personId}, false) AS first_responder,
           c.submissions::int AS submissions, ${epochMs('c.counted_at')} AS counted_ms,
           (count(*) OVER ())::int AS total
    FROM counted c
    JOIN pull_requests pr ON pr.repo_id = ${scope.run.repoId} AND pr.number = c.pr_number
    LEFT JOIN people a ON a.id = pr.author_person_id
    LEFT JOIN run_person_stats author_stats
           ON author_stats.run_id = ${scope.run.id} AND author_stats.person_id = pr.author_person_id
    WHERE true ${withinRange(scope.weeks, 'c.counted_at')}
    ORDER BY ${order} ${direction}, pr.number DESC
    LIMIT ${query.limit}
  `);
  const rows = [...result];
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map(
      (row): PersonReviewRow => ({
        number: row.number,
        title: row.title,
        author:
          row.author_id === null || row.author_name === null
            ? null
            : {
                personId: row.author_id,
                identity: row.author_login ?? `~${row.author_id}`,
                displayName: row.author_name,
                linked: row.author_linked,
              },
        marker: row.substantive ? 'substantive' : 'approval',
        firstResponder: row.first_responder,
        reviewedAt: new Date(row.counted_ms),
        submissions: row.submissions,
      }),
    ),
  };
}
