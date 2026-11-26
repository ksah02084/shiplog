import type { RunRecord } from '@shiplog/db/worker';
import { completeRun, writeRunEvent } from '@shiplog/db/write';
import type { WorkerDeps } from '../deps';
import { gcMergedPeople } from '../maintenance/gc-people';
import { gcRuns } from '../maintenance/gc-runs';

/**
 * Flips the run live (`repos.current_run_id`) and records the outcome. A second call, for
 * example after a crash between the flip and the job's end, does nothing.
 */
export async function finishRun(deps: WorkerDeps, run: RunRecord): Promise<void> {
  const now = deps.clock.now();
  const { status } = await completeRun(deps.db, { runId: run.id, now });
  if (status === 'noop') return;
  await writeRunEvent(deps.db, {
    runId: run.id,
    level: 'info',
    stage: null,
    code: 'run_completed',
    message: status === 'ready' ? 'Analysis complete.' : 'Analysis complete with warnings.',
    at: now,
  });
  deps.logger.info({ runId: run.id, status }, 'run completed');
  if (run.repoId !== null) await gcRuns(deps, run.repoId);
  await gcMergedPeople(deps);
}
