import { type Job, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';

export const PIPELINE_QUEUE = 'pipeline';
/** BullMQ key prefix; tests use a unique one per file. */
export const DEFAULT_QUEUE_PREFIX = 'shiplog';
/** Each stage retries independently: 5 attempts, exponential backoff from 10 s (ARCHITECTURE §4.2). */
export const STAGE_ATTEMPTS = 5;

export interface RetryBackoff {
  /** Base of the exponential backoff between attempts. */
  defaultMs: number;
  /** Longer base for `GITHUB_UNAVAILABLE`, so a short GitHub incident is survived (ADR 0012). */
  unavailableMs: number;
}

export const DEFAULT_BACKOFF: RetryBackoff = { defaultMs: 10_000, unavailableMs: 60_000 };

/** Delay before attempt `attemptsMade + 1`: `base * 2^(attemptsMade - 1)`, base chosen by error. */
export function retryDelayMs(
  attemptsMade: number,
  error: Error | undefined,
  backoff: RetryBackoff,
) {
  const isUnavailable = (error as { code?: unknown } | undefined)?.code === 'GITHUB_UNAVAILABLE';
  const base = isUnavailable ? backoff.unavailableMs : backoff.defaultMs;
  return base * 2 ** Math.max(0, attemptsMade - 1);
}

export const STAGE_NAMES = [
  'cloning',
  'scanning_history',
  'resolving_identities',
  'fetching_github',
  'aggregating',
  'analyzing_ownership',
  'summarizing',
] as const;
export type StageName = (typeof STAGE_NAMES)[number];

/** Job payload: everything else lives in Postgres (ADR 0008). */
export const JobPayloadSchema = z.object({
  runId: z.uuid(),
  stage: z.enum(STAGE_NAMES),
});
export type JobPayload = z.infer<typeof JobPayloadSchema>;

/**
 * BullMQ rejects ids containing `:`, so `<runId>:<stage>` of ARCHITECTURE §4.2 is spelled with
 * a double underscore.
 */
export function jobIdFor(payload: JobPayload): string {
  return `${payload.runId}__${payload.stage}`;
}

/** The queue as the dispatcher and stage wrapper use it; the BullMQ queue stays behind it. */
export interface PipelineQueue {
  /** Adds the job for this stage; a no-op while a job with the same id exists. */
  enqueue(payload: JobPayload): Promise<void>;
  /** True while a job for this stage is waiting, delayed or running. */
  isLive(payload: JobPayload): Promise<boolean>;
  /** The underlying BullMQ queue (worker wiring, tests). */
  readonly bull: Queue<JobPayload>;
  close(): Promise<void>;
}

const LIVE_STATES = new Set(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children']);

export function createPipelineQueue(
  connection: Redis,
  opts: { prefix?: string } = {},
): PipelineQueue {
  const bull = new Queue<JobPayload>(PIPELINE_QUEUE, {
    connection,
    prefix: opts.prefix ?? DEFAULT_QUEUE_PREFIX,
  });
  return {
    bull,
    async enqueue(payload) {
      await bull.add(`pipeline:${payload.runId}:${payload.stage}`, payload, {
        jobId: jobIdFor(payload),
        attempts: STAGE_ATTEMPTS,
        // The delay comes from the worker's `backoffStrategy` (`retryDelayMs`).
        backoff: { type: 'custom' },
        // Postgres is the record of a run; a finished job must not block re-enqueueing its id.
        removeOnComplete: true,
        removeOnFail: true,
      });
    },
    async isLive(payload) {
      const job: Job<JobPayload> | undefined = await bull.getJob(jobIdFor(payload));
      return job !== undefined && LIVE_STATES.has(await job.getState());
    },
    close: () => bull.close(),
  };
}
