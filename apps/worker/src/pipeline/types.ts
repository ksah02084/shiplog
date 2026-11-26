import type { Logger, RunWarning } from '@shiplog/core';
import type { RepoRecord, RunRecord } from '@shiplog/db/worker';
import type { WorkerDeps } from '../deps';

export type { StageName } from '../queue';

export interface StageProgress {
  done: number;
  total: number | null;
  label: string;
}

export interface StageContext {
  /** Fresh row at stage start. */
  run: RunRecord;
  /** Null only during `cloning`, before the repository is resolved. */
  repo: RepoRecord | null;
  deps: WorkerDeps;
  /** Child logger with runId, repoId and stage. */
  log: Logger;
  /** Throttled to one write per second; also a heartbeat. */
  progress(p: StageProgress): Promise<void>;
  /** Aborted on shutdown. */
  signal: AbortSignal;
  /** 1-based attempt of this execution and the queue's limit, for stages that must not fail on the last one. */
  attempt: number;
  maxAttempts: number;
}

export type StageOutcome =
  | { status: 'done' }
  | { status: 'skipped'; reason: string }
  | { status: 'degraded'; warnings: RunWarning[] }
  /** `cloning` found another active run for the same repository; this run is already marked. */
  | { status: 'superseded'; duplicateOfRunId: string };

export type StageFn = (ctx: StageContext) => Promise<StageOutcome>;
