import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { people, runPersonStats } from '../schema';
import { resolveCanonicalPersonId } from './merged-person';
import { parsePersonSlug } from './person';
import { readFootprintAreas, readNarrative } from './person-overview';
import { epochMs } from './person-scope';
import type { AreaEvidence, PersonNarrative, PersonRef } from './person-types';
import { resolveRange } from './range';
import { getRunInfo, type RunInfo } from './run-info';

// The cross-repository profile `/u/:login` and the shareable proof card (UI 4.8, 4.9). Both are for
// people with a GitHub account only: bots and unlinked identities have no `/u/` page, because an
// unlinked identity belongs to one repository and may be one human split in several (METRICS 10).
// Every figure comes from the live run of its repository (`repos.current_run_id`) and from `run_*`
// tables, so nothing a newer, unfinished run ingested can show, and no base-table read needs the
// `github_synced_at` cutoff.

/** Repositories a profile lists at most; `Profile.truncated` says when there were more. */
export const PROFILE_REPOS_LIMIT = 200;
/** Areas the proof card's role line names. */
export const PROOF_CARD_AREAS = 3;
/** Themes the proof card quotes from the narrative. */
export const PROOF_CARD_THEMES = 3;

/** The person a `/u/` address names, as a linked, non-bot user. `identity` is the canonical slug. */
export type ProfileUser = PersonRef & { kind: 'user'; isBot: false };

/**
 * The linked, non-bot GitHub user a `/u/:slug` address names, who has activity in the live run of
 * at least one repository. A login matches case-insensitively and `~<id>` by internal id (a user
 * whose login another account took over); the caller redirects when `identity` differs from the
 * slug, which is how a renamed login or another casing reaches the canonical address. Null for
 * bots, unlinked identities, unknown slugs and people without live data.
 */
export async function resolveProfileUser(db: Db, slug: string): Promise<ProfileUser | null> {
  const parsed = parsePersonSlug(slug);
  if (!parsed) return null;
  // A merged person's `~<id>` leads to the person they became (the caller redirects to it).
  const id = parsed.kind === 'id' ? await resolveCanonicalPersonId(db, parsed.id) : null;
  if (parsed.kind === 'id' && id === null) return null;
  const match =
    parsed.kind === 'id' ? sql`p.id = ${id}` : sql`p.login_lower = ${parsed.login.toLowerCase()}`;
  const result = await db.execute<{
    id: number;
    login: string | null;
    display_name: string;
    avatar_url: string | null;
  }>(sql`
    SELECT p.id::int AS id, p.login, p.display_name, p.avatar_url
    FROM people p
    WHERE p.kind = 'user' AND p.merged_into_person_id IS NULL AND ${match}
      AND EXISTS (
        SELECT 1 FROM repos r
        JOIN run_person_stats s ON s.run_id = r.current_run_id AND s.person_id = p.id AND NOT s.is_bot)
    LIMIT 1
  `);
  const row = result[0];
  if (!row) return null;
  return {
    personId: row.id,
    identity: row.login ?? `~${row.id}`,
    login: row.login,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    kind: 'user',
    isBot: false,
  };
}

/** One repository card of the profile (UI 4.8). */
export interface ProfileRepo {
  owner: string;
  name: string;
  description: string | null;
  /** When the repository's live run finished (the "Data as of" date). */
  asOf: Date;
  /** All time, like the period the card states. */
  firstContributionAt: Date;
  lastContributionAt: Date;
  /** Additive: follows the profile's range. */
  prsMerged: number;
  reviewsSubstantive: number;
  issuesClosed: number;
  /** A HEAD snapshot in [0, 1]: never summed, never ranged. */
  survivingShare: number;
  /** Ownership of this repository was estimated from a sample of files. */
  ownershipSampledCoverage: number | null;
}

/** The sum over the listed repositories of the additive figures only (never a ratio or a share). */
export interface ProfileTotals {
  repositories: number;
  prsMerged: number;
  reviewsSubstantive: number;
  issuesClosed: number;
}

export interface Profile {
  person: ProfileUser;
  /** The `range` param the figures follow. */
  range: string;
  /** Repositories with activity in the range, most recently active first. */
  repos: ProfileRepo[];
  totals: ProfileTotals;
  /** First and last contribution across all the person's public repositories, all time. */
  period: { first: Date; last: Date };
  /** Repositories with live data beyond the limit were not listed. */
  truncated: boolean;
}

type RepoRow = {
  run_id: string;
  owner: string;
  name: string;
  description: string | null;
  finished_ms: number;
  ownership_method: string | null;
  ownership_coverage: number | null;
  first_ms: number;
  last_ms: number;
  prs_merged: number;
  reviews: number;
  issues: number;
  share: number;
};

type RangedRow = {
  run_id: string;
  prs_merged: number;
  reviews: number;
  issues: number;
};

/**
 * The cross-repository profile of a linked user (UI 4.8): one card per public repository whose live
 * run has activity by the person, and a totals line that sums only additive counts (merged PRs,
 * substantive reviews, issues closed), each repository's own range anchored to its own run. Private
 * repositories are never listed or counted. Null when the person has no public repository with
 * live data (the page is a 404 then, so a person who only works in private repositories is not
 * revealed). `range` is a valid `range` param.
 */
export async function getProfile(
  db: Db,
  params: { person: ProfileUser; range: string },
): Promise<Profile | null> {
  const { person, range } = params;
  // One more than the limit tells whether the list was cut.
  const rows = [
    ...(await db.execute<RepoRow>(sql`
    SELECT run.id AS run_id, r.owner, r.name, r.description,
           ${epochMs('run.finished_at')} AS finished_ms,
           run.ownership_method::text AS ownership_method,
           run.ownership_coverage::float8 AS ownership_coverage,
           ${epochMs('s.first_contribution_at')} AS first_ms,
           ${epochMs('s.last_contribution_at')} AS last_ms,
           s.prs_merged::int AS prs_merged, s.reviews_substantive::int AS reviews,
           s.issues_closed::int AS issues, s.surviving_share::float8 AS share
    FROM repos r
    JOIN runs run ON run.id = r.current_run_id AND run.finished_at IS NOT NULL
    JOIN run_person_stats s ON s.run_id = run.id AND s.person_id = ${person.personId} AND NOT s.is_bot
    WHERE NOT r.is_private
    ORDER BY s.last_contribution_at DESC, r.owner_lower, r.name_lower
    LIMIT ${PROFILE_REPOS_LIMIT + 1}
  `)),
  ];
  if (rows.length === 0) return null;
  const truncated = rows.length > PROFILE_REPOS_LIMIT;
  const listed = rows.slice(0, PROFILE_REPOS_LIMIT);

  const ranged = range === 'all' ? null : await readRanged(db, person.personId, listed, range);
  const repos = listed.flatMap((row): ProfileRepo[] => {
    const figures = ranged
      ? ranged.get(row.run_id)
      : { prs_merged: row.prs_merged, reviews: row.reviews, issues: row.issues };
    if (!figures) return [];
    return [
      {
        owner: row.owner,
        name: row.name,
        description: row.description,
        asOf: new Date(row.finished_ms),
        firstContributionAt: new Date(row.first_ms),
        lastContributionAt: new Date(row.last_ms),
        prsMerged: figures.prs_merged,
        reviewsSubstantive: figures.reviews,
        issuesClosed: figures.issues,
        survivingShare: row.share,
        ownershipSampledCoverage:
          row.ownership_method === 'sampled' ? (row.ownership_coverage ?? 0) : null,
      },
    ];
  });

  return {
    person,
    range,
    repos,
    totals: {
      repositories: repos.length,
      prsMerged: repos.reduce((total, repo) => total + repo.prsMerged, 0),
      reviewsSubstantive: repos.reduce((total, repo) => total + repo.reviewsSubstantive, 0),
      issuesClosed: repos.reduce((total, repo) => total + repo.issuesClosed, 0),
    },
    period: {
      first: new Date(Math.min(...listed.map((row) => row.first_ms))),
      last: new Date(Math.max(...listed.map((row) => row.last_ms))),
    },
    truncated,
  };
}

/**
 * The additive figures of the weeks a range covers, per run (each run's relative range is
 * anchored to its own finish, DATA_MODEL 8). Runs with no weekly row in the range are absent.
 * One statement: the per-run week bounds are a VALUES list joined to the person's weekly rows,
 * which the `(run_id, person_id, week)` key serves.
 */
async function readRanged(
  db: Db,
  personId: number,
  rows: readonly RepoRow[],
  range: string,
): Promise<Map<string, Pick<RangedRow, 'prs_merged' | 'reviews' | 'issues'>>> {
  const bounds = rows.flatMap((row) => {
    const weeks = resolveRange(range, new Date(row.finished_ms));
    return weeks
      ? [sql`(${row.run_id}::uuid, ${weeks.fromWeek}::date, ${weeks.toWeek}::date)`]
      : [];
  });
  if (bounds.length === 0) return new Map();
  const result = await db.execute<RangedRow>(sql`
    SELECT w.run_id::text AS run_id, sum(w.prs_merged)::int AS prs_merged,
           sum(w.reviews_substantive)::int AS reviews, sum(w.issues_closed)::int AS issues
    FROM (VALUES ${sql.join(bounds, sql`, `)}) AS b(run_id, from_week, to_week)
    JOIN run_person_weekly w ON w.run_id = b.run_id AND w.person_id = ${personId}
                            AND w.week BETWEEN b.from_week AND b.to_week
    GROUP BY w.run_id
  `);
  return new Map([...result].map((row) => [row.run_id, row]));
}

/** What the proof card of one person in one repository shows (UI 4.9). */
export interface ProofCard {
  run: RunInfo;
  person: ProfileUser;
  /** All time. */
  period: { first: Date; last: Date };
  /** The role line: where the person's surviving code is, most lines first (a HEAD snapshot). */
  topAreas: AreaEvidence[];
  facts: {
    prsMerged: number;
    /** Merged PRs by kind, only kinds with at least one PR, most first. */
    prsByKind: { kind: string; count: number }[];
    reviewsSubstantive: number;
    issuesClosed: number;
    /** A HEAD snapshot in [0, 1]. */
    survivingShare: number;
    activeWeeks: number;
  };
  /** The headline and up to three themes, citations validated; null when there is none. */
  narrative: PersonNarrative | null;
}

const KIND_ORDER = ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'chore', 'other'] as const;

/**
 * The proof card of a linked user in the live run of a repository: the facts of UI 4.9, all time,
 * from the person's row of the run. The narrative is omitted by `withNarrative: false` (the image
 * route never shows generated text). Null when the run is unknown or unfinished, or the person is
 * a bot, not a linked user, or has no activity in it.
 */
export async function getProofCard(
  db: Db,
  params: { runId: string; personId: number; withNarrative?: boolean },
): Promise<ProofCard | null> {
  const run = await getRunInfo(db, params.runId);
  if (!run || run.repoId === null) return null;
  const [row] = await db
    .select({
      stats: runPersonStats,
      login: people.login,
      displayName: people.displayName,
      avatarUrl: people.avatarUrl,
      kind: people.kind,
    })
    .from(runPersonStats)
    .innerJoin(people, eq(people.id, runPersonStats.personId))
    .where(and(eq(runPersonStats.runId, run.id), eq(runPersonStats.personId, params.personId)))
    .limit(1);
  if (row?.kind !== 'user' || row.stats.isBot) return null;
  const { stats } = row;
  const scope = {
    run: { ...run, repoId: run.repoId },
    personId: params.personId,
    weeks: null,
    stats,
  };
  const [topAreas, narrative] = await Promise.all([
    readFootprintAreas(db, scope, PROOF_CARD_AREAS),
    params.withNarrative === false ? Promise.resolve(null) : readNarrative(db, scope),
  ]);
  return {
    run,
    person: {
      personId: params.personId,
      identity: row.login ?? `~${params.personId}`,
      login: row.login,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
      kind: 'user',
      isBot: false,
    },
    period: { first: stats.firstContributionAt, last: stats.lastContributionAt },
    topAreas,
    facts: {
      prsMerged: stats.prsMerged,
      prsByKind: KIND_ORDER.map((kind) => ({ kind, count: stats.prsByKind[kind] ?? 0 }))
        .filter((entry) => entry.count > 0)
        .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind)),
      reviewsSubstantive: stats.reviewsSubstantive,
      issuesClosed: stats.issuesClosed,
      survivingShare: stats.survivingShare,
      activeWeeks: stats.activeWeeks,
    },
    narrative: narrative
      ? { ...narrative, themes: narrative.themes.slice(0, PROOF_CARD_THEMES), notable: [] }
      : null,
  };
}
