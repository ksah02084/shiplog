import { setTimeout as sleep } from 'node:timers/promises';
import { userMessage } from '@shiplog/core';
import {
  claimQueuedRuns,
  failRun,
  findStaleRuns,
  markStageFinished,
  touchHeartbeat,
  writeRunEvent,
} from '@shiplog/db/write';
import type { WorkerDeps } from './deps';
import type { PipelineQueue, StageName } from './queue';

export interface DispatcherOptions {
  /** Time between ticks. ARCHITECTURE §4.1: 2 s. */
  intervalMs?: number;
  /** A running run with an older heartbeat and no live job is re-enqueued. ARCHITECTURE: 10 min. */
  staleMs?: number;
  /** Runs claimed per tick. */
  claimLimit?: number;
}

export interface Dispatcher {
  /** One claim-and-recover pass; the loop calls it, tests call it directly. */
  tick(): Promise<void>;
  start(): void;
  /** Stops the loop and waits for the pass in flight. */
  stop(): Promise<void>;
}

const RECOVER_LIMIT = 50;

/**
 * A stage that already started this many times and is still stalled is a poison run (it keeps
 * crashing the process, for example by running out of memory): it is failed instead of
 * re-enqueued forever. Rate-limit resumes count as starts.
 */
export const MAX_STAGE_ATTEMPTS = 8;

/**
 * The hand-off from Postgres to the queue (ADR 0008). Each tick claims queued runs
 * (`FOR UPDATE SKIP LOCKED`) and enqueues their first stage, then recovers runs that look stuck:
 * `running`, heartbeat older than `staleMs`, and no live job. That covers a flushed Redis and a
 * crash between claiming and enqueueing, so Postgres alone is the source of truth for runs.
 */
export function createDispatcher(
  deps: Pick<WorkerDeps, 'db' | 'clock' | 'logger'>,
  queue: PipelineQueue,
  opts: DispatcherOptions = {},
): Dispatcher {
  const { db, clock, logger } = deps;
  const intervalMs = opts.intervalMs ?? 2000;
  const staleMs = opts.staleMs ?? 10 * 60_000;
  const claimLimit = opts.claimLimit ?? 10;
  const stopSignal = new AbortController();
  let loop: Promise<void> | null = null;

  async function dispatchQueued(): Promise<void> {
    const claimed = await claimQueuedRuns(db, { limit: claimLimit, now: clock.now() });
    for (const run of claimed) {
      logger.info({ runId: run.id }, 'run dispatched');
      // A failed enqueue leaves the run `running` with a fresh heartbeat; recovery retries it.
      await queue
        .enqueue({ runId: run.id, stage: run.stage })
        .catch((error: unknown) => logger.error({ runId: run.id, err: error }, 'enqueue failed'));
    }
  }

  async function recoverStuck(): Promise<void> {
    const now = clock.now();
    const stale = await findStaleRuns(db, {
      staleBefore: new Date(now.getTime() - staleMs),
      limit: RECOVER_LIMIT,
    });
    for (const run of stale) {
      const payload = { runId: run.id, stage: run.stage };
      if (await queue.isLive(payload)) continue;
      if ((run.stages[run.stage]?.attempts ?? 0) >= MAX_STAGE_ATTEMPTS) {
        await failPoisonRun(run.id, run.stage);
        continue;
      }
      await queue.enqueue(payload);
      await touchHeartbeat(db, run.id, now);
      logger.warn({ runId: run.id, stage: run.stage }, 'stuck run re-enqueued');
    }
  }

  async function failPoisonRun(runId: string, stage: StageName): Promise<void> {
    const now = clock.now();
    const message = userMessage('INTERNAL');
    await markStageFinished(db, { runId, stage, status: 'failed', now });
    await failRun(db, { runId, code: 'INTERNAL', message, now });
    await writeRunEvent(db, {
      runId,
      level: 'error',
      stage,
      code: 'INTERNAL',
      message,
      data: { reason: 'stage_attempts_exhausted', attempts: MAX_STAGE_ATTEMPTS },
      at: now,
    });
    logger.error({ runId, stage }, 'poison run failed after repeated stalls');
  }

  async function tick(): Promise<void> {
    await dispatchQueued();
    await recoverStuck();
  }

  async function run(): Promise<void> {
    while (!stopSignal.signal.aborted) {
      await tick().catch((error: unknown) =>
        logger.error({ err: error }, 'dispatcher tick failed'),
      );
      // Aborting ends the sleep with an AbortError, which is the loop's exit.
      await sleep(intervalMs, undefined, { signal: stopSignal.signal }).catch(() => undefined);
    }
  }

  return {
    tick,
    start() {
      loop ??= run();
    },
    async stop() {
      stopSignal.abort();
      await loop;
    },
  };
}
