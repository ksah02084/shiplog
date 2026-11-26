import { type AppError, isAppError } from '@shiplog/core';
import type { WorkerDeps } from '../../src/deps';
import { type JobControl, runStage } from '../../src/pipeline/run-stage';
import { STAGE_FNS } from '../../src/pipeline/stages';
import type { StageFn, StageName } from '../../src/pipeline/types';

class Delayed extends Error {
  readonly at: Date;
  constructor(at: Date) {
    super('delayed');
    this.at = at;
  }
}

/** What BullMQ's `UnrecoverableError` does: the queue must not retry this job. */
class Unrecoverable extends Error {
  readonly original: AppError;
  constructor(original: AppError) {
    super(original.message);
    this.original = original;
  }
}

export interface DriveResult {
  /** Stages that ran to the point of enqueueing the next one, in order. */
  completed: StageName[];
  /** Delays requested through `delayUntil`. */
  delays: Date[];
  /** The error that ended the run (non-retryable, or retries exhausted); null on completion. */
  terminalError: AppError | null;
}

/**
 * Runs a run's stages one after the other through the real stage wrapper, standing in for the
 * queue: `enqueueNext` just selects the next stage, a delay is honored immediately, and a
 * retryable error is retried like BullMQ would (up to 5 attempts).
 */
export async function driveRun(
  deps: WorkerDeps,
  runId: string,
  opts: {
    from?: StageName;
    /** Stops after this stage has completed, leaving the run `running`. */
    until?: StageName;
    stages?: Partial<Record<StageName, StageFn>>;
    signal?: AbortSignal;
  } = {},
): Promise<DriveResult> {
  const stages = { ...STAGE_FNS, ...opts.stages };
  const signal = opts.signal ?? new AbortController().signal;
  const result: DriveResult = { completed: [], delays: [], terminalError: null };
  let stage: StageName | null = opts.from ?? 'cloning';
  let attempt = 1;
  while (stage !== null) {
    let next: StageName | null = null;
    const control: JobControl = {
      attempt,
      maxAttempts: 5,
      delayUntil: async (at) => {
        throw new Delayed(at);
      },
      enqueueNext: async (s) => {
        next = s;
      },
      unrecoverable: (error) => new Unrecoverable(error as AppError),
    };
    try {
      await runStage(deps, { runId, stage }, control, signal, stages);
      result.completed.push(stage);
      stage = stage === opts.until ? null : next;
      attempt = 1;
    } catch (error) {
      if (error instanceof Delayed) {
        result.delays.push(error.at);
        // After a shutdown the job comes back in a new process; the driver stops here.
        if (signal.aborted) return result;
        continue;
      }
      if (error instanceof Unrecoverable) {
        result.terminalError = error.original;
        return result;
      }
      if (isAppError(error) && error.retryable && attempt < 5) {
        attempt += 1;
        continue;
      }
      result.terminalError = isAppError(error) ? error : null;
      if (!result.terminalError) throw error;
      return result;
    }
  }
  return result;
}
