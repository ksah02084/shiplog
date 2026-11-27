import 'server-only';
import { createDb, type Db } from '@shiplog/db';
import {
  type RequestAnalysisResult,
  requestAnalysis as requestAnalysisCommand,
} from '@shiplog/db/commands';
import {
  type AreaDetail,
  type AreaParams,
  type CommandSearchResult,
  type DashboardParams,
  getArea as getAreaRead,
  getLatestRunByName,
  getPersonInRepo as getPersonInRepoRead,
  getProfile as getProfileRead,
  getProofCard as getProofCardRead,
  getPullRequest as getPullRequestRead,
  getRepoDashboard as getRepoDashboardRead,
  getRepoOgFacts as getRepoOgFactsRead,
  getRunInfo,
  getRunStatus as getRunStatusRead,
  hasAreaInRun,
  hasPullRequestInRun,
  listRecentRepos as listRecentReposRead,
  listRepoPeople as listRepoPeopleRead,
  type PeopleListing,
  type PeopleSort,
  type PersonInRepo,
  type PersonInRepoParams,
  type PersonRef,
  type Profile,
  type ProfileUser,
  type ProofCard,
  type PullRequestDetail,
  type RecentRepo,
  type RepoDashboard,
  type RepoOgFacts,
  type RepoRef,
  type RunStatus,
  resolvePersonInRun,
  resolveProfileUser,
  resolveRepo,
  type SortDir,
  searchCommandMenu,
} from '@shiplog/db/read';
import { cache } from 'react';
import { getWebConfig } from './config';

// Composition root of the web app's data access (CONVENTIONS 8): one Postgres pool per process,
// reads through `@shiplog/db/read` and the single write through `@shiplog/db/commands`
// (ARCHITECTURE 3.1 R5). Pages and route handlers import from here, never from the packages.

const globalForDb = globalThis as typeof globalThis & { __shiplogDb?: Db };

/** The shared database client, created on first use (also across dev-server module reloads). */
export function getDb(): Db {
  globalForDb.__shiplogDb ??= createDb(getWebConfig().databaseUrl, { max: 5 });
  return globalForDb.__shiplogDb;
}

/** Status of one run, or null for an unknown id. */
export function getRunStatus(runId: string): Promise<RunStatus | null> {
  return getRunStatusRead(getDb(), runId);
}

/**
 * The newest run for a repository name: runs requested under it, or runs of the repository that
 * has carried it (a renamed repository answers to both names). Null when there is none.
 */
export function getLatestRunFor(owner: string, name: string): Promise<RunStatus | null> {
  return getLatestRunByName(getDb(), { owner, name });
}

/**
 * The repository a name resolves to (any name it has carried), or null. Memoized per request: the
 * layout (rename redirect) and the page both ask.
 */
export const getRepoByName = cache(
  (owner: string, name: string): Promise<RepoRef | null> => resolveRepo(getDb(), { owner, name }),
);

/** The dashboard DTO of one run (UI 4.3); null when the run is unknown or unfinished. */
export function getRepoDashboard(params: DashboardParams): Promise<RepoDashboard | null> {
  return getRepoDashboardRead(getDb(), params);
}

/** The people of one run for the full people table (UI 4.4); null for an unknown run. */
export function listRepoPeople(params: {
  runId: string;
  range: string;
  sort?: PeopleSort | undefined;
  dir?: SortDir | undefined;
}): Promise<PeopleListing | null> {
  return listRepoPeopleRead(getDb(), params);
}

/** Public repositories with live data, most recently analyzed first. */
export function listRecentRepos(limit: number): Promise<RecentRepo[]> {
  return listRecentReposRead(getDb(), limit);
}

/** Starts (or reuses) an analysis for a repository name, using the configured limits. */
export function requestAnalysis(owner: string, name: string): Promise<RequestAnalysisResult> {
  const config = getWebConfig();
  return requestAnalysisCommand(getDb(), {
    owner,
    name,
    now: new Date(),
    cooldownMinutes: config.refreshCooldownMinutes,
    maxActiveRuns: config.maxActiveRuns,
  });
}

/**
 * The person a profile URL names in a run, or null. Memoized per request: the person layout (404
 * and redirect before anything streams) and the page both ask.
 */
export const getPersonRef = cache(
  (runId: string, slug: string): Promise<PersonRef | null> =>
    resolvePersonInRun(getDb(), { runId, slug }),
);

/** The profile of one person of a run (UI 4.5): header facts plus the data of one tab. */
export function getPersonInRepo(params: PersonInRepoParams): Promise<PersonInRepo | null> {
  return getPersonInRepoRead(getDb(), params);
}

/**
 * Whether a directory is an area of the run. Memoized per request: the repository layout (404
 * before anything streams) is the only caller, but pages may ask too.
 */
export const hasArea = cache(
  (runId: string, path: string): Promise<boolean> => hasAreaInRun(getDb(), runId, path),
);

const readAreaDetail = cache((key: string): Promise<AreaDetail | null> => {
  const [runId = '', path = '', range = 'all', metric = 'prs', sort = '', dir = '', page = '1'] =
    key.split('\u0000');
  return getAreaRead(getDb(), {
    runId,
    path,
    range,
    metric: metric as AreaParams['metric'],
    sort: sort === '' ? undefined : sort,
    dir: dir === '' ? undefined : (dir as AreaParams['dir']),
    page: Number(page),
  });
});

/**
 * The area page's data (UI 4.6); null when the run is unknown or the path is not an area.
 * Memoized per request: the repository layout (a page past the end is a 308) and the page ask the
 * same question and share one read.
 */
export function getAreaDetail(params: AreaParams): Promise<AreaDetail | null> {
  return readAreaDetail(
    [
      params.runId,
      params.path,
      params.range,
      params.metric,
      params.sort ?? '',
      params.dir ?? '',
      params.page ?? 1,
    ].join('\u0000'),
  );
}

/**
 * Whether the run contains a pull request number: the layout's cheap check, so an unknown number
 * is a real 404 before the page streams. Memoized per request.
 */
export const hasPullRequest = cache(async (runId: string, number: number): Promise<boolean> => {
  const run = await getRunInfo(getDb(), runId);
  return (
    run?.repoId != null && hasPullRequestInRun(getDb(), { ...run, repoId: run.repoId }, number)
  );
});

/** The pull request page's data (UI 4.7); null when the run does not contain the PR. */
export function getPullRequestDetail(params: {
  runId: string;
  number: number;
}): Promise<PullRequestDetail | null> {
  return getPullRequestRead(getDb(), params);
}

/** The command menu's results (UI 6); null when the scope names no repository with live data. */
export function searchMenu(params: {
  scope: { owner: string; name: string } | null;
  q: string;
}): Promise<CommandSearchResult | null> {
  return searchCommandMenu(getDb(), params);
}

/**
 * The linked, non-bot GitHub user a `/u/:slug` address names, or null. Memoized per request: the
 * profile layout (404 and redirect before anything streams), the metadata and the page all ask.
 */
export const getProfileUser = cache(
  (slug: string): Promise<ProfileUser | null> => resolveProfileUser(getDb(), slug),
);

/**
 * The cross-repository profile of the user a slug names (UI 4.8); null for an unknown slug or a
 * person with no public repository. Memoized per request: the profile layout (a real 404 before
 * anything streams) and the page ask the same question.
 */
export const getProfile = cache(async (slug: string, range: string): Promise<Profile | null> => {
  const person = await getProfileUser(slug);
  return person ? getProfileRead(getDb(), { person, range }) : null;
});

/**
 * The proof card of one person in the live run of one repository (UI 4.9), narrative included;
 * null when absent. Memoized per request: the layout (404 before anything streams) and the page.
 */
export const getProofCardOfRun = cache(
  (runId: string, personId: number): Promise<ProofCard | null> =>
    getProofCardRead(getDb(), { runId, personId }),
);

/** The proof card without its narrative, for the image routes, which never show generated text. */
export function getProofCardFacts(runId: string, personId: number): Promise<ProofCard | null> {
  return getProofCardRead(getDb(), { runId, personId, withNarrative: false });
}

/** The headline figures of a repository run for its generated image; null when unknown. */
export function getRepoOgFacts(runId: string): Promise<RepoOgFacts | null> {
  return getRepoOgFactsRead(getDb(), runId);
}
