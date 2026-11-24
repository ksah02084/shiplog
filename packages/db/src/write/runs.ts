import type { RunWarning } from '@shiplog/core';
import { AppError, isInformationalWarning } from '@shiplog/core';
import { and, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../client';
import type { RunProgress, RunStageName, StageState, StageStatus } from '../schema';
import { pullRequests, repos, runs } from '../schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const ACTIVE = ['queued', 'running'] as const;
const UNIQUE_VIOLATION = '23505';

/** Stage statuses a stage can end in. */
export type StageEndStatus = Exclude<StageStatus, 'pending' | 'running'>;

/** True when a Postgres error (possibly wrapped by the driver or drizzle) has this SQLSTATE. */
function hasPgCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  while (typeof current === 'object' && current !== null) {
    if ((current as { code?: unknown }).code === code) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Claims up to `limit` queued runs for the dispatcher (ARCHITECTURE §4.1): `FOR UPDATE SKIP
 * LOCKED`, oldest first, flipped to `running` at `cloning`. Concurrent dispatchers never claim the
 * same run.
 */
export async function claimQueuedRuns(
  db: Db,
  input: { limit: number; now: Date },
): Promise<{ id: string; stage: RunStageName }[]> {
  return db.transaction(async (tx) => {
    const queued = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(eq(runs.status, 'queued'))
      .orderBy(runs.createdAt)
      .limit(input.limit)
      .for('update', { skipLocked: true });
    if (queued.length === 0) return [];
    const claimed = await tx
      .update(runs)
      .set({
        status: 'running',
        stage: 'cloning',
        startedAt: input.now,
        heartbeatAt: input.now,
      })
      .where(
        and(
          inArray(
            runs.id,
            queued.map((row) => row.id),
          ),
          eq(runs.status, 'queued'),
        ),
      )
      .returning({ id: runs.id, stage: runs.stage });
    return claimed.map((row) => ({ id: row.id, stage: row.stage ?? 'cloning' }));
  });
}

export interface StaleRun {
  id: string;
  stage: RunStageName;
  /** Per-stage state, so recovery can see how often the stalled stage already started. */
  stages: Partial<Record<RunStageName, StageState>>;
}

/** Running runs whose heartbeat is older than `staleBefore`, for dispatcher recovery. */
export async function findStaleRuns(
  db: Db,
  input: { staleBefore: Date; limit: number },
): Promise<StaleRun[]> {
  const rows = await db
    .select({ id: runs.id, stage: runs.stage, stages: runs.stages })
    .from(runs)
    .where(
      and(
        eq(runs.status, 'running'),
        or(isNull(runs.heartbeatAt), lt(runs.heartbeatAt, input.staleBefore)),
      ),
    )
    .orderBy(runs.createdAt)
    .limit(input.limit);
  return rows.map((row) => ({ id: row.id, stage: row.stage ?? 'cloning', stages: row.stages }));
}

/** Records that the run is alive. */
export async function touchHeartbeat(db: Db, runId: string, now: Date): Promise<void> {
  await db.update(runs).set({ heartbeatAt: now }).where(eq(runs.id, runId));
}

// Reads the stage map under a row lock so concurrent writers (heartbeat vs. stage transition)
// cannot lose updates.
async function lockStages(tx: Tx, runId: string) {
  const [row] = await tx
    .select({ stages: runs.stages, warnings: runs.warnings })
    .from(runs)
    .where(eq(runs.id, runId))
    .for('update');
  return row ?? null;
}

/**
 * Marks `stage` as the current, running stage: increments `attempts`, clears progress and any
 * rate-limit wait. The original `startedAt` is kept while the stage stays running (retries,
 * delayed jobs).
 */
export async function markStageStarted(
  db: Db,
  input: { runId: string; stage: RunStageName; now: Date },
): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await lockStages(tx, input.runId);
    if (!row) return;
    const previous = row.stages[input.stage];
    const state: StageState = {
      status: 'running',
      startedAt:
        previous?.status === 'running' && previous.startedAt
          ? previous.startedAt
          : input.now.toISOString(),
      finishedAt: null,
      attempts: (previous?.attempts ?? 0) + 1,
    };
    await tx
      .update(runs)
      .set({
        stage: input.stage,
        stages: { ...row.stages, [input.stage]: state },
        progress: null,
        waitingUntil: null,
        heartbeatAt: input.now,
      })
      .where(eq(runs.id, input.runId));
  });
}

/** Records how a stage ended. */
export async function markStageFinished(
  db: Db,
  input: { runId: string; stage: RunStageName; status: StageEndStatus; now: Date },
): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await lockStages(tx, input.runId);
    if (!row) return;
    const previous = row.stages[input.stage];
    const state: StageState = {
      status: input.status,
      startedAt: previous?.startedAt ?? input.now.toISOString(),
      finishedAt: input.now.toISOString(),
      attempts: previous?.attempts ?? 0,
    };
    await tx
      .update(runs)
      .set({
        stages: { ...row.stages, [input.stage]: state },
        progress: null,
        waitingUntil: null,
        heartbeatAt: input.now,
      })
      .where(eq(runs.id, input.runId));
  });
}

/** Writes the current stage's progress and doubles as a heartbeat. */
export async function setRunProgress(
  db: Db,
  input: { runId: string; progress: RunProgress; now: Date },
): Promise<void> {
  await db
    .update(runs)
    .set({ progress: input.progress, heartbeatAt: input.now })
    .where(eq(runs.id, input.runId));
}

/** Sets (or clears, with `null`) the rate-limit wait shown on the progress page. */
export async function setRunWaiting(
  db: Db,
  input: { runId: string; until: Date | null; now: Date },
): Promise<void> {
  await db
    .update(runs)
    .set({ waitingUntil: input.until, heartbeatAt: input.now })
    .where(eq(runs.id, input.runId));
}

/**
 * Appends run warnings. A warning with a code already present replaces it, so a retried stage
 * never duplicates its warnings.
 */
export async function addRunWarnings(
  db: Db,
  input: { runId: string; warnings: readonly RunWarning[] },
): Promise<void> {
  if (input.warnings.length === 0) return;
  await db.transaction(async (tx) => {
    const row = await lockStages(tx, input.runId);
    if (!row) return;
    const incoming = new Set(input.warnings.map((warning) => warning.code));
    const merged = [...row.warnings.filter((w) => !incoming.has(w.code)), ...input.warnings];
    await tx.update(runs).set({ warnings: merged }).where(eq(runs.id, input.runId));
  });
}

/** Fields a stage may set on its run. */
export interface RunFieldsPatch {
  headSha?: string | null;
  fromSha?: string | null;
  githubSyncedAt?: Date | null;
  /** The provider and models summaries were generated with; null when disabled (DATA_MODEL). */
  llmProvider?: string | null;
  llmFastModel?: string | null;
  llmSmartModel?: string | null;
}

export async function updateRunFields(db: Db, runId: string, patch: RunFieldsPatch): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await db.update(runs).set(patch).where(eq(runs.id, runId));
}

/** Marks a running run as failed. `message` must be safe to show to users. */
export async function failRun(
  db: Db,
  input: { runId: string; code: string; message: string; now: Date },
): Promise<void> {
  await db
    .update(runs)
    .set({
      status: 'failed',
      errorCode: input.code,
      errorMessage: input.message,
      finishedAt: input.now,
      progress: null,
      waitingUntil: null,
    })
    .where(and(eq(runs.id, input.runId), inArray(runs.status, ACTIVE)));
}

export type AttachRepoResult =
  | { kind: 'attached' }
  | { kind: 'duplicate'; duplicateOfRunId: string };

/**
 * Binds the run to the repository resolved at `cloning`. When another run is already active for
 * that repository (for example, the user typed an old name), this run becomes `superseded` with
 * `duplicate_of_run_id` instead. The partial unique index on `runs.repo_id` decides races.
 */
export async function attachRepoToRun(
  db: Db,
  input: { runId: string; repoId: number; now: Date },
): Promise<AttachRepoResult> {
  const supersede = async (duplicateOfRunId: string): Promise<AttachRepoResult> => {
    await db
      .update(runs)
      .set({
        status: 'superseded',
        repoId: input.repoId,
        duplicateOfRunId,
        finishedAt: input.now,
        progress: null,
        waitingUntil: null,
      })
      .where(eq(runs.id, input.runId));
    return { kind: 'duplicate', duplicateOfRunId };
  };

  const activeOther = (tx: Pick<Db, 'select'>) =>
    tx
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(eq(runs.repoId, input.repoId), inArray(runs.status, ACTIVE), ne(runs.id, input.runId)),
      )
      .limit(1);

  const [existing] = await activeOther(db);
  if (existing) return supersede(existing.id);
  try {
    await db.update(runs).set({ repoId: input.repoId }).where(eq(runs.id, input.runId));
    return { kind: 'attached' };
  } catch (error) {
    if (!hasPgCode(error, UNIQUE_VIOLATION)) throw error;
    const [winner] = await activeOther(db);
    if (!winner) throw error;
    return supersede(winner.id);
  }
}

/**
 * Finishes a running run in one transaction and makes it live (ADR 0003): status `ready` (or
 * `partial` when warnings exist), `finished_at`, and `repos.current_run_id`, `last_analyzed_sha`
 * and the PR cursor (the newest stored `updated_at_gh`; with truncated PRs it is still the newest
 * one ingested, so an incremental run re-reads from there). A run that is no longer `running` is
 * left alone, so a repeated call is harmless.
 */
export async function completeRun(
  db: Db,
  input: { runId: string; now: Date },
): Promise<{ status: 'ready' | 'partial' | 'noop' }> {
  return db.transaction(async (tx) => {
    const [run] = await tx
      .select({
        status: runs.status,
        repoId: runs.repoId,
        headSha: runs.headSha,
        warnings: runs.warnings,
      })
      .from(runs)
      .where(eq(runs.id, input.runId))
      .for('update');
    if (run?.status !== 'running') return { status: 'noop' };
    if (run.repoId === null) throw new AppError('INTERNAL', 'cannot complete a run without a repo');

    // Informational warnings (summaries disabled by configuration) do not make a run partial.
    const status = run.warnings.some((w) => !isInformationalWarning(w.code)) ? 'partial' : 'ready';
    await tx
      .update(runs)
      .set({
        status,
        stage: null,
        progress: null,
        waitingUntil: null,
        finishedAt: input.now,
      })
      .where(eq(runs.id, input.runId));

    const cursor = sql`(select max(${pullRequests.updatedAtGh}) from ${pullRequests} where ${pullRequests.repoId} = ${run.repoId})`;
    await tx
      .update(repos)
      .set({
        currentRunId: input.runId,
        lastAnalyzedSha: run.headSha,
        prsCursor: cursor,
        updatedAt: input.now,
      })
      .where(eq(repos.id, run.repoId));
    return { status };
  });
}
