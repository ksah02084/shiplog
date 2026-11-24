import { and, eq, type SQL } from 'drizzle-orm';
import type { Db } from '../client';
import { people, runPersonStats } from '../schema';
import { resolveCanonicalPersonId } from './merged-person';
import { readPersonOverview } from './person-overview';
import { readPersonAreas, readPersonPrs, readPersonReviews } from './person-tabs';
import type {
  PersonAreasSort,
  PersonInRepo,
  PersonPrsSort,
  PersonRange,
  PersonRef,
  PersonReviewsSort,
  PersonTab,
} from './person-types';
import { type RangeWeeks, resolveRange } from './range';
import { getRunInfo, type RunInfo } from './run-info';

type Direction = 'asc' | 'desc';

/** A person slug from the URL: a numeric id (`~123`) or a GitHub login. Null when it is neither. */
export function parsePersonSlug(
  slug: string,
): { kind: 'id'; id: number } | { kind: 'login'; login: string } | null {
  if (slug.startsWith('~')) {
    const digits = slug.slice(1);
    const id = /^[0-9]{1,15}$/.test(digits) ? Number(digits) : Number.NaN;
    return Number.isSafeInteger(id) && id > 0 ? { kind: 'id', id } : null;
  }
  // GitHub logins are letters, digits and hyphens; bots end in `[bot]`.
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,98}(\[bot\])?$/.test(slug)
    ? { kind: 'login', login: slug }
    : null;
}

type PersonRow = {
  person_id: number;
  login: string | null;
  display_name: string;
  avatar_url: string | null;
  kind: 'user' | 'bot' | 'unlinked';
  is_bot: boolean;
};

function toPersonRef(row: PersonRow): PersonRef {
  return {
    personId: row.person_id,
    identity: row.login ?? `~${row.person_id}`,
    login: row.login,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    kind: row.kind,
    isBot: row.is_bot,
  };
}

/**
 * The person a profile URL names, among the people of one run (bots included: they are reachable
 * and labeled). A login matches case-insensitively and by the person's current login, and `~<id>`
 * matches by internal id, which is how people without a login (unlinked identities, or a person
 * whose login another account took over) are addressed. The caller compares `identity` with the
 * requested slug and redirects when they differ (a `~id` for someone who has a login, or another
 * casing). Null for a person who is not in the run.
 */
export async function resolvePersonInRun(
  db: Db,
  params: { runId: string; slug: string },
): Promise<PersonRef | null> {
  const parsed = parsePersonSlug(params.slug);
  if (!parsed) return null;
  // The slug of a person who was merged into another (an unlinked identity that turned out to
  // have a GitHub account) names the person they became, when that person is in this run; the
  // caller redirects to the canonical address. Otherwise the run still knows the merged person.
  if (parsed.kind === 'id') {
    const canonical = await resolveCanonicalPersonId(db, parsed.id);
    if (canonical !== null && canonical !== parsed.id) {
      const target = await selectPersonInRun(db, params.runId, eq(people.id, canonical));
      if (target) return target;
    }
  }
  const match =
    parsed.kind === 'id'
      ? eq(people.id, parsed.id)
      : eq(people.loginLower, parsed.login.toLowerCase());
  return selectPersonInRun(db, params.runId, match);
}

async function selectPersonInRun(db: Db, runId: string, match: SQL): Promise<PersonRef | null> {
  const [row] = await db
    .select({
      person_id: people.id,
      login: people.login,
      display_name: people.displayName,
      avatar_url: people.avatarUrl,
      kind: people.kind,
      is_bot: runPersonStats.isBot,
    })
    .from(people)
    .innerJoin(
      runPersonStats,
      and(eq(runPersonStats.personId, people.id), eq(runPersonStats.runId, runId)),
    )
    .where(match)
    .limit(1);
  return row ? toPersonRef(row) : null;
}

export interface PersonInRepoParams {
  runId: string;
  personId: number;
  /** A `range` param (`all`, `12m`, ...). */
  range: string;
  tab: PersonTab;
  /** Sort of the prs / reviews / areas tab; absent means the tab's default. */
  sort?: string | undefined;
  dir?: Direction | undefined;
}

export interface ResolvedRange {
  range: PersonRange | null;
  weeks: RangeWeeks | null;
}

function toPersonRange(param: string, run: RunInfo): ResolvedRange {
  const weeks = resolveRange(param, run.finishedAt);
  return { weeks, range: weeks ? { param, ...weeks } : null };
}

/** The direction a column starts in: names, numbers and kinds A-Z or lowest first, the rest newest or largest first. */
export function defaultPersonSortDir(sort: string): Direction {
  return sort === 'area' || sort === 'author' || sort === 'kind' ? 'asc' : 'desc';
}

/**
 * Everything the person profile shows for one person of a run (UI 4.5): the header facts and the
 * data of the requested tab. `overview` carries the six impact dimensions with their evidence, the
 * weekly series, feature clusters and the narrative when one exists; `prs`, `reviews` and `areas`
 * carry their table. Figures follow the `range` where METRICS 9 says so; snapshots and all-time
 * figures are labeled as such in the DTO. Every read is scoped to the run (the `github_synced_at`
 * cutoff applies to base-table PRs, reviews and issues), and bots are filtered where the profile
 * shows other people. Null when the run is unknown or unfinished, or the person has no activity in it.
 */
export async function getPersonInRepo(
  db: Db,
  params: PersonInRepoParams,
): Promise<PersonInRepo | null> {
  const run = await getRunInfo(db, params.runId);
  if (!run || run.repoId === null) return null;
  const repoRun = { ...run, repoId: run.repoId };
  const { range, weeks } = toPersonRange(params.range, run);

  const [stats] = await db
    .select()
    .from(runPersonStats)
    .where(and(eq(runPersonStats.runId, run.id), eq(runPersonStats.personId, params.personId)))
    .limit(1);
  const [row] = await db
    .select({
      person_id: people.id,
      login: people.login,
      display_name: people.displayName,
      avatar_url: people.avatarUrl,
      kind: people.kind,
    })
    .from(people)
    .where(eq(people.id, params.personId))
    .limit(1);
  if (!stats || !row) return null;
  const person = toPersonRef({ ...row, is_bot: stats.isBot });

  const base = {
    run,
    person,
    range,
    header: {
      firstContributionAt: stats.firstContributionAt,
      lastContributionAt: stats.lastContributionAt,
      activeWeeks: stats.activeWeeks,
      prsMerged: stats.prsMerged,
      reviewsSubstantive: stats.reviewsSubstantive,
    },
  };
  const scope = { run: repoRun, personId: person.personId, weeks, stats };

  switch (params.tab) {
    case 'overview':
      return {
        ...base,
        tab: 'overview',
        overview: await readPersonOverview(db, scope),
      };
    case 'prs': {
      const sort = (params.sort ?? 'merged') as PersonPrsSort;
      return {
        ...base,
        tab: 'prs',
        prs: await readPersonPrs(db, {
          ...scope,
          sort,
          dir: params.dir ?? defaultPersonSortDir(sort),
        }),
      };
    }
    case 'reviews': {
      const sort = (params.sort ?? 'date') as PersonReviewsSort;
      return {
        ...base,
        tab: 'reviews',
        reviews: await readPersonReviews(db, {
          ...scope,
          sort,
          dir: params.dir ?? defaultPersonSortDir(sort),
        }),
      };
    }
    case 'areas': {
      const sort = (params.sort ?? 'surviving') as PersonAreasSort;
      return {
        ...base,
        tab: 'areas',
        areas: await readPersonAreas(db, {
          ...scope,
          sort,
          dir: params.dir ?? defaultPersonSortDir(sort),
        }),
      };
    }
  }
}
