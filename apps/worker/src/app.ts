import { setTimeout as sleep } from 'node:timers/promises';
import type { Redis } from 'ioredis';
import type { WorkerDeps } from './deps';
import { createDispatcher, type Dispatcher, type DispatcherOptions } from './dispatcher';
import { createRateLimitedWarn } from './logger';
import { createScheduledRefresh, type ScheduledRefresh } from './maintenance/scheduled-refresh';
import { createPipelineWorker } from './processor';
import {
  createPipelineQueue,
  DEFAULT_BACKOFF,
  type PipelineQueue,
  type RetryBackoff,
} from './queue';

export interface WorkerAppOptions {
  /** Shared by the queue and the BullMQ worker; the caller closes it after `stop()`. */
  redis: Redis;
  /** BullMQ key prefix; tests use a unique one per file. */
  queuePrefix?: string;
  dispatcher?: DispatcherOptions;
  /** Time between looks for repositories that are due for a scheduled refresh. */
  refreshTickMs?: number;
  /** Bases of the exponential retry backoff between attempts of a stage. */
  backoff?: RetryBackoff;
  /** How long `stop()` waits for in-flight jobs before closing without them (ARCHITECTURE §13). */
  shutdownGraceMs?: number;
}

export interface WorkerApp {
  queue: PipelineQueue;
  dispatcher: Dispatcher;
  /** Requests refreshes of repositories older than `REFRESH_INTERVAL_HOURS` (idle when 0). */
  refresh: ScheduledRefresh;
  /** Starts taking jobs and dispatching queued runs. */
  start(): void;
  /**
   * Graceful shutdown: stops the dispatcher, aborts in-flight stage work (its jobs are delayed
   * and resume after the next start), waits for the worker up to the grace period, closes the
   * queue. Idempotent. Redis and the database are closed by the caller.
   */
  stop(): Promise<void>;
}

/** Wires the dispatcher, the queue and the stage processor over one set of deps. */
export function createWorkerApp(deps: WorkerDeps, opts: WorkerAppOptions): WorkerApp {
  const shutdown = new AbortController();
  const queue = createPipelineQueue(opts.redis, { prefix: opts.queuePrefix });
  // A Redis outage makes the queue emit an error per reconnect attempt; log them sparingly.
  const warnOften = createRateLimitedWarn(deps.logger);
  queue.bull.on('error', (error) => warnOften({ err: error }, 'queue error'));
  const dispatcher = createDispatcher(deps, queue, opts.dispatcher);
  const refresh = createScheduledRefresh(deps, { tickMs: opts.refreshTickMs });
  const worker = createPipelineWorker(deps, {
    connection: opts.redis,
    queue,
    signal: shutdown.signal,
    prefix: opts.queuePrefix,
    backoff: opts.backoff ?? DEFAULT_BACKOFF,
  });
  const grace = opts.shutdownGraceMs ?? 30_000;
  let stopping: Promise<void> | null = null;

  async function doStop(): Promise<void> {
    await Promise.all([dispatcher.stop(), refresh.stop()]);
    // Closing first stops the worker from taking jobs; then in-flight stage work is aborted so
    // the close can finish within the grace period.
    const closing = worker.close();
    shutdown.abort();
    const closed = await Promise.race([closing.then(() => true), sleep(grace).then(() => false)]);
    if (!closed) {
      deps.logger.warn({ graceMs: grace }, 'jobs did not finish in time, closing the worker');
      await worker.close(true);
    }
    await queue.close();
  }

  return {
    queue,
    dispatcher,
    refresh,
    start() {
      // `run()` resolves when the worker is closed; failures surface as `error` events too.
      worker.run().catch((error: unknown) => deps.logger.error({ err: error }, 'worker stopped'));
      dispatcher.start();
      refresh.start();
    },
    stop: () => {
      stopping ??= doStop();
      return stopping;
    },
  };
}
