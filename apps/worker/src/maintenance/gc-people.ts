import { deleteUnreferencedMergedPeople } from '@shiplog/db/write';
import type { WorkerDeps } from '../deps';

/**
 * Deletes people that an identity upgrade merged into another person once no alias, run or pull
 * request refers to them any more (ARCHITECTURE §6). Runs after run retention, so a merged person
 * disappears when the last run that listed them is deleted. A failure never fails a run; the next
 * completion retries.
 */
export async function gcMergedPeople(deps: Pick<WorkerDeps, 'db' | 'logger'>): Promise<number> {
  try {
    const removed = await deleteUnreferencedMergedPeople(deps.db);
    if (removed > 0) deps.logger.info({ removed }, 'merged people deleted');
    return removed;
  } catch (error) {
    deps.logger.warn({ err: error }, 'merged people cleanup failed');
    return 0;
  }
}
