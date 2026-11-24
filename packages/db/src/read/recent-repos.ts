import { desc, eq } from 'drizzle-orm';
import type { Db } from '../client';
import { repos, runRepoStats, runs } from '../schema';

/** One row of the landing page's "recently analyzed" list. */
export interface RecentRepo {
  owner: string;
  name: string;
  contributors: number;
  /** When the repository's live run finished. */
  asOf: Date;
}

/**
 * Public repositories with live data, most recently analyzed first. Private repositories are never
 * listed, so the landing page cannot leak their names.
 */
export async function listRecentRepos(db: Db, limit: number): Promise<RecentRepo[]> {
  const rows = await db
    .select({
      owner: repos.owner,
      name: repos.name,
      contributors: runRepoStats.contributors,
      finishedAt: runs.finishedAt,
    })
    .from(repos)
    .innerJoin(runs, eq(runs.id, repos.currentRunId))
    .innerJoin(runRepoStats, eq(runRepoStats.runId, runs.id))
    .where(eq(repos.isPrivate, false))
    .orderBy(desc(runs.finishedAt), desc(repos.id))
    .limit(limit);
  return rows.flatMap(({ finishedAt, ...row }) =>
    finishedAt ? [{ ...row, asOf: finishedAt }] : [],
  );
}
