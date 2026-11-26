import { setTimeout as sleep } from 'node:timers/promises';
import { isAppError } from '@shiplog/core';
import { requestAnalysis } from '@shiplog/db/commands';
import { countActiveRuns, listReposDueForRefresh } from '@shiplog/db/worker';
import type { WorkerDeps } from '../deps';

const HOUR_MS = 3_600_000;
/** Repositories looked at per pass. */
const PASS_LIMIT = 50;
/** Runs one pass may request, so a backlog is worked off a few at a time. */
export const MAX_REQUESTS_PER_PASS = 5;
const MINUTE_MS = 60_000;

/**
 * Active runs (queued plus running) at which the scheduler stops requesting: half of
 * `MAX_ACTIVE_RUNS`, rounded up, so interactive requests from the web app always have room.
 */
export function schedulerCapacity(maxActiveRuns: number): number {
  return Math.ceil(maxActiveRuns / 2);
}
/** How often the loop looks for repositories that are due. */
export const DEFAULT_REFRESH_TICK_MS = 5 * 60_000;

export interface RefreshPass {
  /** Runs inserted. */
  requested: number;
  /** Repositories that already had an active run or were inside the cooldown. */
  skipped: number;
  /** The pass stopped because the scheduler's share of `MAX_ACTIVE_RUNS` is in use. */
  capacityReached: boolean;
}

/**
 * One pass of the scheduled refresh (ARCHITECTURE §6, §12): requests an incremental analysis for
 * every repository whose live run is older than `REFRESH_INTERVAL_HOURS`, through the same
 * `requestAnalysis` the web app uses, so the cooldown (`REFRESH_COOLDOWN_MINUTES`) and capacity
 * (`MAX_ACTIVE_RUNS`) rules apply unchanged. Does nothing when the interval is 0. The dispatcher
 * picks the queued runs up like any other.
 */
export async function refreshDueRepos(
  deps: Pick<WorkerDeps, 'db' | 'clock' | 'config' | 'logger'>,
): Promise<RefreshPass> {
  const { db, clock, config, logger } = deps;
  const pass: RefreshPass = { requested: 0, skipped: 0, capacityReached: false };
  if (config.refreshIntervalHours <= 0) return pass;
  const now = clock.now();
  const due = await listReposDueForRefresh(db, {
    olderThan: new Date(now.getTime() - config.refreshIntervalHours * HOUR_MS),
    cooldownBefore: new Date(now.getTime() - config.refreshCooldownMinutes * MINUTE_MS),
    includePrivate: config.allowPrivateRepos,
    limit: PASS_LIMIT,
  });
  const share = schedulerCapacity(config.maxActiveRuns);
  for (const repo of due) {
    if (pass.requested >= MAX_REQUESTS_PER_PASS) break;
    if ((await countActiveRuns(db)) >= share) {
      pass.capacityReached = true;
      break;
    }
    try {
      const result = await requestAnalysis(db, {
        owner: repo.owner,
        name: repo.name,
        now,
        cooldownMinutes: config.refreshCooldownMinutes,
        maxActiveRuns: config.maxActiveRuns,
      });
      if (result.kind === 'created') {
        pass.requested += 1;
        logger.info(
          { repoId: repo.id, runId: result.runId, runKind: result.runKind },
          'scheduled refresh requested',
        );
      } else {
        pass.skipped += 1;
      }
    } catch (error) {
      if (isAppError(error, 'CAPACITY_EXCEEDED')) {
        pass.capacityReached = true;
        break;
      }
      // One repository's failure must not stop the others.
      logger.warn({ repoId: repo.id, err: error }, 'scheduled refresh request failed');
    }
  }
  return pass;
}

export interface ScheduledRefresh {
  /** Runs one pass now; the loop calls it, tests call it directly. */
  tick(): Promise<RefreshPass>;
  /** Starts the loop. A no-op when `REFRESH_INTERVAL_HOURS` is 0. */
  start(): void;
  /** Stops the loop and waits for the pass in flight. */
  stop(): Promise<void>;
}

/** The maintenance loop that calls `refreshDueRepos` (disabled when the interval is 0). */
export function createScheduledRefresh(
  deps: Pick<WorkerDeps, 'db' | 'clock' | 'config' | 'logger'>,
  opts: { tickMs?: number } = {},
): ScheduledRefresh {
  const tickMs = opts.tickMs ?? DEFAULT_REFRESH_TICK_MS;
  const stopSignal = new AbortController();
  let loop: Promise<void> | null = null;

  async function run(): Promise<void> {
    while (!stopSignal.signal.aborted) {
      await refreshDueRepos(deps).catch((error: unknown) =>
        deps.logger.error({ err: error }, 'scheduled refresh pass failed'),
      );
      await sleep(tickMs, undefined, { signal: stopSignal.signal }).catch(() => undefined);
    }
  }

  return {
    tick: () => refreshDueRepos(deps),
    start() {
      if (deps.config.refreshIntervalHours <= 0) return;
      deps.logger.info(
        { everyHours: deps.config.refreshIntervalHours },
        'scheduled refresh enabled',
      );
      loop ??= run();
    },
    async stop() {
      stopSignal.abort();
      await loop;
    },
  };
}
