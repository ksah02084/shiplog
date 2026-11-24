import { type SQL, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { type PersonScope, syncedBefore, withinRange } from './person-scope';
import type { PersonCollaborators, ReviewPartner } from './person-types';

/** Partners listed in each direction. */
export const PARTNER_LIMIT = 5;

type Side = 'reviews' | 'reviewedBy';

/**
 * Per PR and partner, the reviews that METRICS 5.1 counts: `substantive` when the reviewer left a
 * substantive review, and the time of the first substantive review (else the first approval), the
 * same instant `reviewedPrs` dates a PR by. `reviews`: the person is the reviewer and the partner
 * the PR's author; `reviewedBy`: the person is the author and the partner the reviewer. PRs of the
 * run only, reviews submitted before the run's sync, never the person's own PRs.
 */
function pairsOf(scope: PersonScope, side: Side): SQL {
  const partner = side === 'reviews' ? sql`pr.author_person_id` : sql`r.reviewer_person_id`;
  const own =
    side === 'reviews'
      ? sql`r.reviewer_person_id = ${scope.personId} AND pr.author_person_id IS NOT NULL
            AND pr.author_person_id <> ${scope.personId}`
      : sql`pr.author_person_id = ${scope.personId} AND r.reviewer_person_id <> ${scope.personId}`;
  const from =
    side === 'reviews'
      ? sql`FROM pr_reviews r
            JOIN run_prs rp ON rp.run_id = ${scope.run.id} AND rp.pr_number = r.pr_number
            JOIN pull_requests pr ON pr.repo_id = r.repo_id AND pr.number = r.pr_number`
      : sql`FROM pull_requests pr
            JOIN run_prs rp ON rp.run_id = ${scope.run.id} AND rp.pr_number = pr.number
            JOIN pr_reviews r ON r.repo_id = pr.repo_id AND r.pr_number = pr.number`;
  return sql`
    SELECT r.pr_number, ${partner} AS partner_id,
           bool_or(r.is_substantive) AS substantive,
           min(r.submitted_at) FILTER (WHERE r.is_substantive) AS first_substantive,
           min(r.submitted_at) FILTER (WHERE r.state = 'approved') AS first_approval
    ${from}
    WHERE pr.repo_id = ${scope.run.repoId} AND ${own}
      ${syncedBefore(scope.run, 'r.submitted_at')}
    GROUP BY r.pr_number, ${partner}`;
}

async function readSide(
  db: Db,
  scope: PersonScope,
  side: Side,
): Promise<{ partners: ReviewPartner[]; total: number }> {
  const result = await db.execute<{
    person_id: number;
    login: string | null;
    display_name: string;
    avatar_url: string | null;
    prs: number;
    substantive: number;
    total: number;
  }>(sql`
    WITH counted AS (
      SELECT partner_id, substantive, coalesce(first_substantive, first_approval) AS counted_at
      FROM (${pairsOf(scope, side)}) pairs
      WHERE first_substantive IS NOT NULL OR first_approval IS NOT NULL
    ),
    agg AS (
      SELECT partner_id, count(*) AS prs, count(*) FILTER (WHERE substantive) AS substantive
      FROM counted
      WHERE true ${withinRange(scope.weeks, 'counted_at')}
      GROUP BY partner_id
    )
    SELECT p.id::int AS person_id, p.login, p.display_name, p.avatar_url, a.prs::int AS prs,
           a.substantive::int AS substantive, (count(*) OVER ())::int AS total
    FROM agg a
    JOIN people p ON p.id = a.partner_id
    JOIN run_person_stats ps
      ON ps.run_id = ${scope.run.id} AND ps.person_id = a.partner_id AND NOT ps.is_bot
    ORDER BY a.prs DESC, a.substantive DESC, lower(p.display_name), p.id
    LIMIT ${PARTNER_LIMIT}
  `);
  const rows = [...result];
  return {
    total: rows[0]?.total ?? 0,
    partners: rows.map((row) => ({
      personId: row.person_id,
      identity: row.login ?? `~${row.person_id}`,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      prs: row.prs,
      substantive: row.substantive,
    })),
  };
}

/**
 * "Works most with" (METRICS 5.2, review partners): the people whose PRs the person reviewed, and
 * the people who reviewed theirs, counted once per PR as in 5.1, top 5 each way by PRs, then
 * substantive PRs, then name. Bots (as partners, and as the person: their reviews are ignored) and
 * self-reviews are left out. A range filters on the time 5.1 buckets a PR by.
 */
export async function readReviewPartners(db: Db, scope: PersonScope): Promise<PersonCollaborators> {
  if (scope.stats.isBot) {
    return { reviews: [], reviewedBy: [], reviewsTotal: 0, reviewedByTotal: 0 };
  }
  const [reviews, reviewedBy] = await Promise.all([
    readSide(db, scope, 'reviews'),
    readSide(db, scope, 'reviewedBy'),
  ]);
  return {
    reviews: reviews.partners,
    reviewedBy: reviewedBy.partners,
    reviewsTotal: reviews.total,
    reviewedByTotal: reviewedBy.total,
  };
}
