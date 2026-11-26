import { resolve } from 'node:path';
import { AppError } from '@shiplog/core';
import type { RepoRecord } from '@shiplog/db/worker';
import type { StageContext } from '../pipeline/types';

/** Where the bare clone of a repository lives (`DATA_DIR/repos/<repoId>.git`). */
export function repoDirFor(dataDir: string, repoId: number): string {
  return resolve(dataDir, 'repos', `${repoId}.git`);
}

/** The repository of a stage that runs after `cloning`. */
export function requireRepo(ctx: StageContext): RepoRecord {
  if (!ctx.repo) throw new AppError('INTERNAL', `stage ${ctx.run.stage} ran before cloning`);
  return ctx.repo;
}

/** The commit this run analyzes, set by `cloning`. */
export function requireHeadSha(ctx: StageContext): string {
  if (!ctx.run.headSha) throw new AppError('INTERNAL', 'run has no head sha');
  return ctx.run.headSha;
}

/** At most `limit` items of `items`; the source iterator is closed early. */
export async function* take<T>(items: AsyncIterable<T>, limit: number): AsyncGenerator<T> {
  if (limit <= 0) return;
  let count = 0;
  for await (const item of items) {
    yield item;
    count += 1;
    if (count >= limit) return;
  }
}

/**
 * True when this run should build on the repository's stored facts (ARCHITECTURE §6): the run was
 * requested as incremental, and the repository has a completed analysis to build on. A run that
 * is `full` ignores every stored cursor and rescans everything.
 */
export function isIncrementalRun(ctx: Pick<StageContext, 'run' | 'repo'>): boolean {
  return (
    ctx.run.kind === 'incremental' &&
    ctx.repo !== null &&
    ctx.repo.lastAnalyzedSha !== null &&
    ctx.repo.classifierVersion !== null
  );
}
