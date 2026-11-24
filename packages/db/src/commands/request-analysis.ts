import { AppError } from '@shiplog/core';
import { and, count, desc, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { requestedKey } from '../keys';
import { repoNames, repos, runs } from '../schema';

const MINUTE_MS = 60_000;

export interface RequestAnalysisInput {
  owner: string;
  name: string;
  now: Date;
  /** A repository analyzed more recently than this is not analyzed again. 0 disables it. */
  cooldownMinutes: number;
  /** Queued plus running runs allowed at once. */
  maxActiveRuns: number;
  /**
   * `auto` (default): an incremental run when the repository already has a live run to build on,
   * a full one otherwise. `full` forces a full run (the operator CLI's `run:full`).
   */
  kind?: 'auto' | 'full';
}

export interface RequestAnalysisResult {
  kind: 'created' | 'existing_active' | 'cooldown';
  runId: string;
  /** The kind of the run that was inserted; only set when `kind` is `created`. */
  runKind?: 'full' | 'incremental';
}

/**
 * Starts an analysis (ARCHITECTURE §4.1): returns the active run for this name, or the last live
 * run when the repository was analyzed within the cooldown, or inserts a `queued` run. Throws
 * `CAPACITY_EXCEEDED` when too many runs are active. The web app never talks to Redis; the
 * worker's dispatcher picks the queued row up (ADR 0008). Requests for the same name are
 * serialized with an advisory lock, and the partial unique indexes on `runs` back that up.
 */
export async function requestAnalysis(
  db: Db,
  input: RequestAnalysisInput,
): Promise<RequestAnalysisResult> {
  const key = requestedKey(input.owner, input.name);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);

    const [active] = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.requestedKey, key), inArray(runs.status, ['queued', 'running'])))
      .limit(1);
    if (active) return { kind: 'existing_active', runId: active.id };

    const since = new Date(input.now.getTime() - input.cooldownMinutes * MINUTE_MS);
    const [recent] = await tx
      .select({ id: runs.id })
      .from(runs)
      .innerJoin(repoNames, eq(repoNames.repoId, runs.repoId))
      .where(
        and(
          eq(repoNames.ownerLower, input.owner.toLowerCase()),
          eq(repoNames.nameLower, input.name.toLowerCase()),
          inArray(runs.status, ['ready', 'partial']),
          gt(runs.finishedAt, since),
        ),
      )
      .orderBy(desc(runs.finishedAt))
      .limit(1);
    if (recent) return { kind: 'cooldown', runId: recent.id };

    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(runs)
      .where(inArray(runs.status, ['queued', 'running']));
    if (n >= input.maxActiveRuns) {
      throw new AppError('CAPACITY_EXCEEDED', 'too many active runs', {
        details: { active: n, max: input.maxActiveRuns },
      });
    }

    // A repository with a live run is refreshed incrementally on top of it (ARCHITECTURE §6).
    // The stages still check the repository's stored state and fall back to a full scan.
    const [base] =
      input.kind === 'full'
        ? []
        : await tx
            .select({ runId: repos.currentRunId })
            .from(repoNames)
            .innerJoin(repos, eq(repos.id, repoNames.repoId))
            .where(
              and(
                eq(repoNames.ownerLower, input.owner.toLowerCase()),
                eq(repoNames.nameLower, input.name.toLowerCase()),
                isNotNull(repos.currentRunId),
                isNotNull(repos.lastAnalyzedSha),
              ),
            )
            .limit(1);
    const runKind = base?.runId ? 'incremental' : 'full';
    const [created] = await tx
      .insert(runs)
      .values({
        requestedOwner: input.owner,
        requestedName: input.name,
        requestedKey: key,
        kind: runKind,
        baseRunId: base?.runId ?? null,
        createdAt: input.now,
      })
      .returning({ id: runs.id });
    if (!created) throw new AppError('INTERNAL', 'run insert returned no row');
    return { kind: 'created', runId: created.id, runKind };
  });
}
