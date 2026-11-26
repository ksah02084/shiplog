import { deleteExpiredRuns } from '@shiplog/db/write';
import type { WorkerDeps } from '../deps';

/**
 * Applies `RUN_RETENTION` to one repository after a run completes (ARCHITECTURE §6). A failure
 * here never fails the run; the next completion retries.
 */
export async function gcRuns(
  deps: Pick<WorkerDeps, 'db' | 'config' | 'logger'>,
  repoId: number,
): Promise<number> {
  try {
    const removed = await deleteExpiredRuns(deps.db, {
      repoId,
      retention: deps.config.runRetention,
    });
    if (removed > 0) deps.logger.info({ repoId, removed }, 'old runs deleted');
    return removed;
  } catch (error) {
    deps.logger.warn({ repoId, err: error }, 'run retention failed');
    return 0;
  }
}
