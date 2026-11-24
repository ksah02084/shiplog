import { sql } from 'drizzle-orm';
import type { Db } from '../client';
import { resolveRepo } from './repo';
import { getRunInfo } from './run-info';

// The command menu's search (UI 6): people, areas and pull requests inside one repository's live
// run, or repositories and people across public repositories elsewhere. Substring matches go
// through the trigram indexes (`people.login`, `people.display_name`, `run_areas.path`,
// `pull_requests.title`, `repos` full name); `#123` also finds the PR by number. At most
// `SEARCH_GROUP_LIMIT` rows per group, ranked exact, then prefix, then substring.

export const SEARCH_GROUP_LIMIT = 8;
/** Queries shorter than this (a number excepted) find nothing: a substring of one letter is noise. */
export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 100;

export interface SearchPerson {
  personId: number;
  /** URL identity: the GitHub login, or `~<personId>`. */
  identity: string;
  displayName: string;
  isBot: boolean;
  isUnlinked: boolean;
}

export interface SearchArea {
  path: string;
  name: string;
  isModule: boolean;
}

export interface SearchPr {
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  /** The query named this PR by its number. */
  isExact: boolean;
}

export interface SearchRepo {
  owner: string;
  name: string;
  description: string | null;
}

/** A linked user with activity in a public repository's live run, found outside any repository. */
export interface SearchGlobalPerson {
  /** The GitHub login: the address is `/u/<identity>`. */
  identity: string;
  displayName: string;
}

export type CommandSearchResult =
  | {
      scope: 'repo';
      /** The repository's canonical name, which may differ from the scope the caller used. */
      repo: { owner: string; name: string };
      people: SearchPerson[];
      areas: SearchArea[];
      prs: SearchPr[];
    }
  | { scope: 'global'; repos: SearchRepo[]; people: SearchGlobalPerson[] };

/** `\`, `%` and `_` are LIKE's own characters: they match themselves. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}

/** The PR number of a `#123` or `123` query, or null. */
export function parsePrNumber(q: string): number | null {
  const match = /^#?(\d{1,9})$/.exec(q.trim());
  const number = match?.[1] ? Number(match[1]) : Number.NaN;
  return Number.isSafeInteger(number) && number > 0 && number <= 2_147_483_647 ? number : null;
}

/** The query as searched: trimmed, no NUL, capped. */
export function normalizeQuery(q: string): string {
  return q.replaceAll('\u0000', '').trim().slice(0, SEARCH_MAX_LENGTH);
}

type Patterns = { contains: string; prefix: string; lower: string };

const patternsOf = (q: string): Patterns => ({
  contains: `%${escapeLike(q)}%`,
  prefix: `${escapeLike(q)}%`,
  lower: q.toLowerCase(),
});

async function searchPeople(db: Db, runId: string, p: Patterns): Promise<SearchPerson[]> {
  const result = await db.execute<{
    id: number;
    login: string | null;
    display_name: string;
    kind: string;
    is_bot: boolean;
  }>(sql`
    SELECT p.id::int AS id, p.login, p.display_name, p.kind::text AS kind, s.is_bot
    FROM run_person_stats s
    JOIN people p ON p.id = s.person_id
    WHERE s.run_id = ${runId}
      AND (p.login ILIKE ${p.contains} ESCAPE '\\' OR p.display_name ILIKE ${p.contains} ESCAPE '\\')
    ORDER BY s.is_bot,
             CASE WHEN lower(p.login) = ${p.lower} OR lower(p.display_name) = ${p.lower} THEN 0
                  WHEN p.login ILIKE ${p.prefix} ESCAPE '\\' OR p.display_name ILIKE ${p.prefix} ESCAPE '\\' THEN 1
                  ELSE 2 END,
             s.prs_merged DESC, p.id
    LIMIT ${SEARCH_GROUP_LIMIT}
  `);
  return [...result].map((row) => ({
    personId: row.id,
    identity: row.login ?? `~${row.id}`,
    displayName: row.display_name,
    isBot: row.is_bot,
    isUnlinked: row.kind === 'unlinked',
  }));
}

async function searchAreas(db: Db, runId: string, p: Patterns): Promise<SearchArea[]> {
  const result = await db.execute<{ path: string; name: string; is_module: boolean }>(sql`
    SELECT path, name, is_module FROM run_areas
    WHERE run_id = ${runId} AND path <> '' AND path ILIKE ${p.contains} ESCAPE '\\'
    ORDER BY CASE WHEN lower(name) = ${p.lower} THEN 0
                  WHEN name ILIKE ${p.prefix} ESCAPE '\\' THEN 1
                  WHEN path ILIKE ${p.prefix} ESCAPE '\\' THEN 2
                  ELSE 3 END,
             depth, ownership_lines DESC, path
    LIMIT ${SEARCH_GROUP_LIMIT}
  `);
  return [...result].map((row) => ({
    path: row.path,
    name: row.name,
    isModule: row.is_module,
  }));
}

/**
 * PRs of the run whose title contains the query, newest first, preceded by the one the query
 * names by number. Joined through `run_prs` and bounded by the run's sync, so a PR a newer run
 * ingested is not offered.
 */
async function searchPrs(
  db: Db,
  run: { id: string; repoId: number; githubSyncedAt: Date | null },
  q: string,
  p: Patterns,
): Promise<SearchPr[]> {
  const number = parsePrNumber(q);
  const syncedAt = (run.githubSyncedAt ?? new Date('9999-01-01T00:00:00Z')).toISOString();
  const row = (state: string) => state as SearchPr['state'];
  const byNumber =
    number === null
      ? []
      : [
          ...(await db.execute<{ number: number; title: string; state: string }>(sql`
            SELECT pr.number::int AS number, pr.title, pr.state::text AS state
            FROM run_prs rp
            JOIN pull_requests pr ON pr.repo_id = ${run.repoId} AND pr.number = rp.pr_number
            WHERE rp.run_id = ${run.id} AND rp.pr_number = ${number}
              AND (pr.merged_at IS NULL OR pr.merged_at <= ${syncedAt}::timestamptz)
          `)),
        ];
  const byTitle = [
    ...(await db.execute<{ number: number; title: string; state: string }>(sql`
      SELECT pr.number::int AS number, pr.title, pr.state::text AS state
      FROM pull_requests pr
      JOIN run_prs rp ON rp.run_id = ${run.id} AND rp.pr_number = pr.number
      WHERE pr.repo_id = ${run.repoId} AND pr.title ILIKE ${p.contains} ESCAPE '\\'
        AND (pr.merged_at IS NULL OR pr.merged_at <= ${syncedAt}::timestamptz)
      ORDER BY pr.merged_at DESC NULLS LAST, pr.number DESC
      LIMIT ${SEARCH_GROUP_LIMIT}
    `)),
  ];
  const seen = new Set<number>();
  return [
    ...byNumber.map((pr) => ({ ...pr, isExact: true })),
    ...byTitle.map((pr) => ({ ...pr, isExact: false })),
  ]
    .filter((pr) => !seen.has(pr.number) && seen.add(pr.number))
    .slice(0, SEARCH_GROUP_LIMIT)
    .map((pr) => ({
      number: pr.number,
      title: pr.title,
      state: row(pr.state),
      isExact: pr.isExact,
    }));
}

async function searchRepositories(db: Db, p: Patterns): Promise<SearchRepo[]> {
  // The expression is the one `repos_full_name_trgm_idx` indexes.
  const result = await db.execute<{ owner: string; name: string; description: string | null }>(sql`
    SELECT owner, name, description FROM repos
    WHERE (owner_lower || '/' || name_lower) LIKE ${`%${escapeLike(p.lower)}%`} ESCAPE '\\'
      AND NOT is_private AND current_run_id IS NOT NULL
    ORDER BY CASE WHEN (owner_lower || '/' || name_lower) = ${p.lower} OR name_lower = ${p.lower} THEN 0
                  WHEN name_lower LIKE ${`${escapeLike(p.lower)}%`} ESCAPE '\\' THEN 1
                  ELSE 2 END,
             gh_pushed_at DESC NULLS LAST, id
    LIMIT ${SEARCH_GROUP_LIMIT}
  `);
  return [...result];
}

/**
 * People with a GitHub account who have activity in the live run of a public repository, each
 * once; they open their cross-repository profile `/u/:login`. Unlinked identities are left out:
 * they belong to one repository and may be one human split in several (METRICS 10).
 */
async function searchPeopleEverywhere(db: Db, p: Patterns): Promise<SearchGlobalPerson[]> {
  // Only people who have a page to open count: a match that exists only in a private repository,
  // or only as a bot, takes no slot from one that does. Candidates are ranked (exact, prefix,
  // then trigram similarity) and capped at 50.
  const result = await db.execute<{ login: string; display_name: string }>(sql`
    WITH matched AS (
      SELECT p.id, p.login, p.display_name,
             CASE WHEN lower(p.login) = ${p.lower} OR lower(p.display_name) = ${p.lower} THEN 0
                  WHEN p.login ILIKE ${p.prefix} ESCAPE '\\' OR p.display_name ILIKE ${p.prefix} ESCAPE '\\' THEN 1
                  ELSE 2 END AS rank,
             greatest(similarity(p.login, ${p.lower}), similarity(p.display_name, ${p.lower})) AS sim
      FROM people p
      WHERE p.kind = 'user' AND p.login IS NOT NULL AND p.merged_into_person_id IS NULL
        AND (p.login ILIKE ${p.contains} ESCAPE '\\' OR p.display_name ILIKE ${p.contains} ESCAPE '\\')
        AND EXISTS (
          SELECT 1 FROM repos r
          JOIN run_person_stats s ON s.run_id = r.current_run_id AND s.person_id = p.id
          WHERE NOT r.is_private AND NOT s.is_bot)
      ORDER BY rank, sim DESC, p.id
      LIMIT 50
    )
    SELECT m.login, m.display_name
    FROM matched m
    ORDER BY m.rank, m.sim DESC, m.id
    LIMIT ${SEARCH_GROUP_LIMIT}
  `);
  return [...result].map((row) => ({ identity: row.login, displayName: row.display_name }));
}

/**
 * The command menu's results for `q`. With a `scope` (an `owner/name` the page is inside) the
 * groups are People, Areas and Pull requests of that repository's live run; without one, public
 * Repositories and People across them. Null when the scope names no repository with live data.
 * A query below the minimum length (a PR number excepted) returns empty groups.
 */
export async function searchCommandMenu(
  db: Db,
  params: { scope: { owner: string; name: string } | null; q: string },
): Promise<CommandSearchResult | null> {
  const q = normalizeQuery(params.q);
  const enough = q.length >= SEARCH_MIN_LENGTH || parsePrNumber(q) !== null;

  if (params.scope === null) {
    if (q.length < SEARCH_MIN_LENGTH) return { scope: 'global', repos: [], people: [] };
    const p = patternsOf(q);
    const [repos, people] = await Promise.all([
      searchRepositories(db, p),
      searchPeopleEverywhere(db, p),
    ]);
    return { scope: 'global', repos, people };
  }

  const repo = await resolveRepo(db, params.scope);
  if (!repo?.liveRunId) return null;
  const canonical = { owner: repo.owner, name: repo.name };
  if (!enough) return { scope: 'repo', repo: canonical, people: [], areas: [], prs: [] };
  const run = await getRunInfo(db, repo.liveRunId);
  if (!run || run.repoId === null) return null;
  const p = patternsOf(q);
  // `#123` names a PR; a person or a directory is never called that.
  const names = !q.startsWith('#') && q.length >= SEARCH_MIN_LENGTH;
  const [people, areas, prs] = await Promise.all([
    names ? searchPeople(db, run.id, p) : Promise.resolve([]),
    names ? searchAreas(db, run.id, p) : Promise.resolve([]),
    searchPrs(db, { id: run.id, repoId: run.repoId, githubSyncedAt: run.githubSyncedAt }, q, p),
  ]);
  return { scope: 'repo', repo: canonical, people, areas, prs };
}
