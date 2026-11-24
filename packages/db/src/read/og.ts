import { eq } from 'drizzle-orm';
import type { Db } from '../client';
import { runRepoStats } from '../schema';
import { getRunInfo } from './run-info';

/** The few repository figures the dashboard's generated image shows (all from `run_repo_stats`). */
export interface RepoOgFacts {
  asOf: Date;
  contributors: number;
  prsMerged: number;
  commits: number;
  firstCommitAt: Date | null;
  lastCommitAt: Date | null;
}

/**
 * Headline figures of a repository's run for its generated image: one primary-key lookup of
 * `run_repo_stats` and the run's finish time. Null when the run is unknown or unfinished.
 */
export async function getRepoOgFacts(db: Db, runId: string): Promise<RepoOgFacts | null> {
  const run = await getRunInfo(db, runId);
  if (!run) return null;
  const [row] = await db
    .select({
      contributors: runRepoStats.contributors,
      prsMerged: runRepoStats.prsMerged,
      commits: runRepoStats.commits,
      firstCommitAt: runRepoStats.firstCommitAt,
      lastCommitAt: runRepoStats.lastCommitAt,
    })
    .from(runRepoStats)
    .where(eq(runRepoStats.runId, run.id))
    .limit(1);
  return row ? { asOf: run.finishedAt, ...row } : null;
}
