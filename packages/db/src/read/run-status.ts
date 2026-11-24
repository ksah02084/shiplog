import type { RunWarning } from '@shiplog/core';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import type { Db } from '../client';
import { requestedKey } from '../keys';
import type { RunProgress, RunStageName, StageState } from '../schema';
import { repoNames, repos, runs } from '../schema';

/** What the progress page and `/api/runs/:id` need; no internal ids beyond the run's own. */
export interface RunStatus {
  id: string;
  status: 'queued' | 'running' | 'ready' | 'partial' | 'failed' | 'superseded';
  stage: RunStageName | null;
  stages: Partial<Record<RunStageName, StageState>>;
  progress: RunProgress | null;
  warnings: RunWarning[];
  errorCode: string | null;
  errorMessage: string | null;
  duplicateOfRunId: string | null;
  waitingUntil: Date | null;
  requestedOwner: string;
  requestedName: string;
  /** Canonical names once `cloning` resolved the repository. */
  repo: { owner: string; name: string } | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

const columns = {
  id: runs.id,
  status: runs.status,
  stage: runs.stage,
  stages: runs.stages,
  progress: runs.progress,
  warnings: runs.warnings,
  errorCode: runs.errorCode,
  errorMessage: runs.errorMessage,
  duplicateOfRunId: runs.duplicateOfRunId,
  waitingUntil: runs.waitingUntil,
  requestedOwner: runs.requestedOwner,
  requestedName: runs.requestedName,
  repoOwner: repos.owner,
  repoName: repos.name,
  createdAt: runs.createdAt,
  startedAt: runs.startedAt,
  finishedAt: runs.finishedAt,
};

type Row = {
  [K in keyof typeof columns]: (typeof columns)[K]['_']['data'];
};

function toStatus({ repoOwner, repoName, ...row }: Row): RunStatus {
  return {
    ...row,
    repo: repoOwner !== null && repoName !== null ? { owner: repoOwner, name: repoName } : null,
  } as RunStatus;
}

/** Status of one run, or null when the id is unknown. */
export async function getRunStatus(db: Db, runId: string): Promise<RunStatus | null> {
  const [row] = await db
    .select(columns)
    .from(runs)
    .leftJoin(repos, eq(repos.id, runs.repoId))
    .where(eq(runs.id, runId))
    .limit(1);
  return row ? toStatus(row as Row) : null;
}

/** The newest run requested for this repository name (any status), or null. */
export async function getLatestRunFor(
  db: Db,
  key: { owner: string; name: string },
): Promise<RunStatus | null> {
  const [row] = await db
    .select(columns)
    .from(runs)
    .leftJoin(repos, eq(repos.id, runs.repoId))
    .where(eq(runs.requestedKey, requestedKey(key.owner, key.name)))
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(1);
  return row ? toStatus(row as Row) : null;
}

/**
 * The newest run for a repository name, whichever way it was reached: runs requested under that
 * name, or runs of the repository that has carried the name (`repo_names`, which keeps old names
 * after a rename). A page for the canonical name finds runs requested under the old one, and the
 * other way round. Null when nothing matches.
 */
export async function getLatestRunByName(
  db: Db,
  key: { owner: string; name: string },
): Promise<RunStatus | null> {
  const [row] = await db
    .select(columns)
    .from(runs)
    .leftJoin(repos, eq(repos.id, runs.repoId))
    .where(
      or(
        eq(runs.requestedKey, requestedKey(key.owner, key.name)),
        inArray(
          runs.repoId,
          db
            .select({ id: repoNames.repoId })
            .from(repoNames)
            .where(
              and(
                eq(repoNames.ownerLower, key.owner.toLowerCase()),
                eq(repoNames.nameLower, key.name.toLowerCase()),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(1);
  return row ? toStatus(row as Row) : null;
}
