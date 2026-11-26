import { AppError, toAppError, userMessage } from '@shiplog/core';
import { mapDbError } from '@shiplog/db';
import { getRepoRecord, getRunRecord, type RunRecord } from '@shiplog/db/worker';
import {
  addRunWarnings,
  failRun,
  markStageFinished,
  markStageStarted,
  setRunProgress,
  setRunWaiting,
  touchHeartbeat,
  writeRunEvent,
} from '@shiplog/db/write';
import type { WorkerDeps } from '../deps';
import type { JobPayload } from '../queue';
import { finishRun } from './complete-run';
import { createProgressReporter } from './progress';
import { nextStage, STAGE_FNS, STAGE_ORDER } from './stages';
import type { StageFn, StageName, StageOutcome } from './types';

/** Keeps a long stage that reports no progress (a big clone) from looking stuck. */
const HEARTBEAT_INTERVAL_MS = 30_000;
/** A job interrupted by shutdown comes back shortly after the next start. */
const RESUME_DELAY_MS = 1000;
const MIN_RATE_LIMIT_DELAY_MS = 1000;
/** `CLONE_TIMEOUT` is retryable once: the second attempt is the last. */
export const CLONE_TIMEOUT_ATTEMPTS = 2;

/** What the stage wrapper needs from the job queue. BullMQ implements it in `processor.ts`. */
export interface JobControl {
  /** 1-based attempt of this execution; rate-limit delays do not consume attempts. */
  attempt: number;
  maxAttempts: number;
  /** Moves this job to the delayed set until `at`; throws the queue's control-flow signal. */
  delayUntil(at: Date): Promise<never>;
  /** Enqueues the job of a later stage of the same run. */
  enqueueNext(stage: StageName): Promise<void>;
  /** Wraps an error so the queue does not retry the job. */
  unrecoverable(error: Error): Error;
}

const FINISHED = new Set(['done', 'skipped', 'degraded']);
const isFinished = (run: RunRecord, stage: StageName): boolean =>
  FINISHED.has(run.stages[stage]?.status ?? 'pending');

/**
 * Runs one stage job (ARCHITECTURE §4.3). Stage functions hold only domain work; this wrapper:
 * ignores jobs that no longer apply, records stage start and end (`runs.stages`, `run_events`),
 * keeps progress and the heartbeat, maps errors (rate limit becomes a delayed job; retryable
 * errors are retried by the queue; anything else fails the run with a safe message), enqueues
 * the next stage and, after the last, completes the run with the atomic flip.
 *
 * Postgres is the record: a job re-delivered after a crash finds its stage finished and only
 * moves on, so the chain survives a crash between "stage done" and "next job enqueued".
 */
export async function runStage(
  deps: WorkerDeps,
  payload: JobPayload,
  control: JobControl,
  signal: AbortSignal,
  stages: Readonly<Record<StageName, StageFn>> = STAGE_FNS,
): Promise<void> {
  const { db, clock } = deps;
  const { runId, stage } = payload;
  const run = await getRunRecord(db, runId);
  if (run?.status !== 'running') {
    deps.logger.info(
      { runId, stage, status: run?.status },
      'ignoring job for a run that is not running',
    );
    return;
  }
  if (!STAGE_ORDER.slice(0, STAGE_ORDER.indexOf(stage)).every((prior) => isFinished(run, prior))) {
    deps.logger.warn({ runId, stage }, 'ignoring job whose earlier stages are not finished');
    return;
  }
  if (isFinished(run, stage)) {
    // Re-delivered after the stage ended: only continue the chain, and only from the latest stage.
    if (run.stage === stage) await advance(deps, control, runId, stage);
    return;
  }

  await markStageStarted(db, { runId, stage, now: clock.now() });
  const current = (await getRunRecord(db, runId)) ?? run;
  const repo = current.repoId === null ? null : await getRepoRecord(db, current.repoId);
  const log = deps.logger.child({ runId, repoId: current.repoId, stage, attempt: control.attempt });
  await writeRunEvent(db, {
    runId,
    level: 'info',
    stage,
    code: 'stage_started',
    message: `Started ${stage}.`,
    data: { attempt: control.attempt },
    at: clock.now(),
  });

  const reporter = createProgressReporter(
    (p) => setRunProgress(db, { runId, progress: p, now: clock.now() }),
    (error) => log.warn({ err: error }, 'progress write failed'),
  );
  const progress = reporter.report;
  const heartbeat = setInterval(() => {
    touchHeartbeat(db, runId, clock.now()).catch((error: unknown) =>
      log.warn({ err: error }, 'heartbeat failed'),
    );
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  let outcome: StageOutcome | undefined;
  let failure: { error: unknown } | undefined;
  try {
    outcome = await stages[stage]({
      run: current,
      repo,
      deps,
      log,
      progress,
      signal,
      attempt: control.attempt,
      maxAttempts: control.maxAttempts,
    });
  } catch (error) {
    failure = { error };
  } finally {
    clearInterval(heartbeat);
    // The newest throttled value is written even when the stage ends in a delay or failure.
    await reporter
      .flush()
      .catch((error: unknown) => log.warn({ err: error }, 'progress flush failed'));
  }
  if (failure) return handleFailure(deps, control, { runId, stage, signal, log }, failure.error);
  if (!outcome) throw new AppError('INTERNAL', 'stage returned no outcome');

  if (outcome.status === 'superseded') {
    await markStageFinished(db, { runId, stage, status: 'skipped', now: clock.now() });
    await writeRunEvent(db, {
      runId,
      level: 'info',
      stage,
      code: 'run_superseded',
      message: 'Another analysis of this repository is already running.',
      data: { duplicateOfRunId: outcome.duplicateOfRunId },
      at: clock.now(),
    });
    return;
  }
  await recordOutcome(deps, { runId, stage }, outcome);
  await advance(deps, control, runId, stage);
}

async function recordOutcome(
  deps: WorkerDeps,
  at: { runId: string; stage: StageName },
  outcome: Exclude<StageOutcome, { status: 'superseded' }>,
): Promise<void> {
  const { db, clock } = deps;
  const { runId, stage } = at;
  if (outcome.status === 'degraded')
    await addRunWarnings(db, { runId, warnings: outcome.warnings });
  await markStageFinished(db, { runId, stage, status: outcome.status, now: clock.now() });
  await writeRunEvent(db, {
    runId,
    level: outcome.status === 'degraded' ? 'warn' : 'info',
    stage,
    code: `stage_${outcome.status}`,
    message:
      outcome.status === 'skipped'
        ? `Skipped ${stage}: ${outcome.reason}.`
        : `Finished ${stage}${outcome.status === 'degraded' ? ' with warnings' : ''}.`,
    data:
      outcome.status === 'degraded' ? { warnings: outcome.warnings.map((w) => w.code) } : undefined,
    at: clock.now(),
  });
}

async function advance(
  deps: WorkerDeps,
  control: JobControl,
  runId: string,
  stage: StageName,
): Promise<void> {
  const next = nextStage(stage);
  if (next !== null) {
    await control.enqueueNext(next);
    return;
  }
  const run = await getRunRecord(deps.db, runId);
  if (run) await finishRun(deps, run);
}

interface FailureScope {
  runId: string;
  stage: StageName;
  signal: AbortSignal;
  log: ReturnType<WorkerDeps['logger']['child']>;
}

// Always throws: either the queue's delay signal, the error for the queue to retry, or the
// terminal error after the run has been marked failed.
async function handleFailure(
  deps: WorkerDeps,
  control: JobControl,
  scope: FailureScope,
  error: unknown,
): Promise<never> {
  const { db, clock } = deps;
  const { runId, stage, signal, log } = scope;
  const err = toAppError(mapDbError(error));

  if (signal.aborted) {
    // Shutdown: keep the stage `running` and come back after the next start.
    log.info('stage interrupted by shutdown');
    return control.delayUntil(new Date(Date.now() + RESUME_DELAY_MS));
  }
  if (err.retryable && err.retryAt) {
    const until = new Date(Math.max(err.retryAt.getTime(), Date.now() + MIN_RATE_LIMIT_DELAY_MS));
    await setRunWaiting(db, { runId, until, now: clock.now() });
    await writeRunEvent(db, {
      runId,
      level: 'warn',
      stage,
      code: err.code.toLowerCase(),
      message: userMessage(err.code),
      data: { until: until.toISOString() },
      at: clock.now(),
    });
    log.warn({ code: err.code, until }, 'waiting for rate limit');
    return control.delayUntil(until);
  }
  // A slow clone is retried once (ARCHITECTURE §11); a second timeout is final.
  const isFinalCloneTimeout =
    err.code === 'CLONE_TIMEOUT' && control.attempt >= CLONE_TIMEOUT_ATTEMPTS;
  if (err.retryable && !isFinalCloneTimeout && control.attempt < control.maxAttempts) {
    await writeRunEvent(db, {
      runId,
      level: 'warn',
      stage,
      code: 'stage_retry',
      message: `${stage} failed temporarily and will be retried.`,
      data: { code: err.code, attempt: control.attempt },
      at: clock.now(),
    });
    log.warn({ err }, 'stage failed, will retry');
    throw err;
  }

  // Terminal. The stored message is the safe copy for the code, never the raw error text.
  log.error({ err }, 'stage failed');
  const message = userMessage(err.code);
  await markStageFinished(db, { runId, stage, status: 'failed', now: clock.now() });
  await failRun(db, { runId, code: err.code, message, now: clock.now() });
  await writeRunEvent(db, {
    runId,
    level: 'error',
    stage,
    code: err.code,
    message,
    at: clock.now(),
  });
  throw control.unrecoverable(err);
}
