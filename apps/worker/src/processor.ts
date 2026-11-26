import { DelayedError, type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { WorkerDeps } from './deps';
import { createRateLimitedWarn } from './logger';
import { type JobControl, runStage } from './pipeline/run-stage';
import {
  DEFAULT_BACKOFF,
  DEFAULT_QUEUE_PREFIX,
  type JobPayload,
  JobPayloadSchema,
  PIPELINE_QUEUE,
  type PipelineQueue,
  type RetryBackoff,
  retryDelayMs,
} from './queue';

/** BullMQ renews the lock while the process is alive; stage code yields to the event loop. */
const LOCK_DURATION_MS = 60_000;

/** Creates the BullMQ worker that runs stage jobs through `runStage`. */
export function createPipelineWorker(
  deps: WorkerDeps,
  opts: {
    connection: Redis;
    queue: PipelineQueue;
    /** Aborted on shutdown; stage work stops and its job is delayed to resume later. */
    signal: AbortSignal;
    prefix?: string;
    backoff?: RetryBackoff;
  },
): Worker<JobPayload> {
  const worker = new Worker<JobPayload>(
    PIPELINE_QUEUE,
    async (job: Job<JobPayload>, token?: string) => {
      const parsed = JobPayloadSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('invalid job payload');
      const control: JobControl = {
        attempt: job.attemptsMade + 1,
        maxAttempts: job.opts.attempts ?? 1,
        async delayUntil(at) {
          await job.moveToDelayed(at.getTime(), token);
          throw new DelayedError();
        },
        enqueueNext: (stage) => opts.queue.enqueue({ runId: parsed.data.runId, stage }),
        unrecoverable: (error) => new UnrecoverableError(error.message),
      };
      await runStage(deps, parsed.data, control, opts.signal);
    },
    {
      connection: opts.connection,
      prefix: opts.prefix ?? DEFAULT_QUEUE_PREFIX,
      concurrency: deps.config.workerConcurrency,
      settings: {
        backoffStrategy: (attemptsMade, _type, error) =>
          retryDelayMs(attemptsMade, error, opts.backoff ?? DEFAULT_BACKOFF),
      },
      lockDuration: LOCK_DURATION_MS,
      // Started by `run()` so that a test can enqueue before any job is taken.
      autorun: false,
    },
  );
  const warnOften = createRateLimitedWarn(deps.logger);
  worker.on('error', (error) => warnOften({ err: error }, 'queue worker error'));
  // Retries and terminal failures are already recorded on the run; this is for operators.
  worker.on('failed', (job, error) =>
    deps.logger.warn({ jobId: job?.id, attemptsMade: job?.attemptsMade, err: error }, 'job failed'),
  );
  return worker;
}
